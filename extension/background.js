import { SolverEngine } from "./solver.js";
import { EMPLOYEES, SARALANGAN_EMPLOYEES } from "./employees_data.js";

const API_BASE = "https://elektrolearn-mobile.uzbekistonmet.uz/api";
const OAUTH_LOGIN_URL = "https://cabinetid.uzbekistonmet.uz/api/oauth/login";
const OAUTH_APPROVE_URL = "https://cabinetid.uzbekistonmet.uz/api/oauth/approve";
const BATCH_DELAY_SECONDS = 15;

const solver = new SolverEngine();

const state = {
  token: "",
  isRunning: false,
  isBatch: false,
  shouldStop: false,
  statusText: "Tayyor",
  user: null,
  hearts: null,
  plan: null,
  stats: {
    answeredThisRun: 0,
    correctThisRun: 0,
    newLearned: 0,
    bonusXp: 0
  },
  batch: {
    total: 0,
    current: 0,
    currentName: "",
    solved: 0,
    alreadyCompleted: 0,
    failed: 0
  },
  employeesCount: EMPLOYEES.length,
  saralanganCount: SARALANGAN_EMPLOYEES.length,
  logs: []
};

function addLog(text, level = "info") {
  const time = new Date().toLocaleTimeString("uz-UZ", { hour12: false });
  state.logs.unshift({ time, text, level });
  if (state.logs.length > 60) state.logs.pop();
  broadcastState();
}

function broadcastState() {
  chrome.storage.local.set({
    auth_token: state.token,
    last_state: getPublicState()
  }).catch(() => {});
  chrome.runtime.sendMessage({ type: "STATE_UPDATE", state: getPublicState() }).catch(() => {});
}

function getPublicState() {
  return {
    hasToken: Boolean(state.token),
    isRunning: state.isRunning,
    isBatch: state.isBatch,
    statusText: state.statusText,
    user: state.user,
    hearts: state.hearts,
    plan: state.plan,
    stats: state.stats,
    batch: state.batch,
    employeesCount: state.employeesCount,
    saralanganCount: state.saralanganCount,
    kbCount: solver.getKnownCount(),
    logs: state.logs
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getTodayDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function getTodayCompletedMap() {
  const today = getTodayDateKey();
  const stored = await chrome.storage.local.get(["daily_done_by_date"]);
  const rec = stored && stored.daily_done_by_date;
  if (rec && rec.date === today && rec.completedLogins) {
    return rec.completedLogins;
  }
  return {};
}

async function markEmployeeDoneToday(login, status) {
  if (!login) return;
  const today = getTodayDateKey();
  const completedLogins = await getTodayCompletedMap();
  completedLogins[login] = {
    status,
    at: new Date().toLocaleTimeString("uz-UZ", { hour12: false })
  };
  await chrome.storage.local.set({
    daily_done_by_date: {
      date: today,
      completedLogins
    }
  });
}

async function sleepInterruptible(seconds) {
  for (let i = seconds; i > 0 && !state.shouldStop; i--) {
    state.statusText = `Keyingi xodimga ${i}s qoldi (${state.batch.current}/${state.batch.total})...`;
    broadcastState();
    await sleep(1000);
  }
}

async function findElektroLearnTabId() {
  const tabs = await chrome.tabs.query({ url: "https://elektrolearn-mobile.uzbekistonmet.uz/*" });
  if (!tabs || !tabs.length) return null;
  const active = tabs.find((t) => t.active) || tabs[0];
  return active.id ?? null;
}

async function ensurePageScripts(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["page_hook.js"],
    world: "MAIN"
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
    world: "ISOLATED"
  });
  await sleep(150);
}

async function apiRequest(path, method = "GET", body = null, tokenOverride = null) {
  const activeToken = tokenOverride !== null ? tokenOverride : state.token;
  const url = `${API_BASE}${path}`;
  const headers = {
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/json"
  };
  if (activeToken) {
    headers["Authorization"] = `Bearer ${activeToken}`;
  }
  const bodyStr = body !== null ? JSON.stringify(body) : null;

  let ok = false;
  let status = 0;
  let text = "";

  const omitAuth = tokenOverride === "";
  const tabId = await findElektroLearnTabId();
  if (tabId !== null) {
    const payload = {
      type: "PAGE_FETCH",
      url,
      method,
      headers,
      body: bodyStr,
      omitAuth
    };
    let pageRes = await chrome.tabs.sendMessage(tabId, payload).catch(() => null);
    if (!pageRes) {
      await ensurePageScripts(tabId).catch(() => {});
      pageRes = await chrome.tabs.sendMessage(tabId, payload).catch(() => null);
    }

    if (pageRes && !pageRes.error) {
      ok = Boolean(pageRes.ok);
      status = pageRes.status || 0;
      text = pageRes.text || "";
    } else {
      throw new Error(pageRes?.error || "Sahifa bilan aloqa uzildi. ElektroLearn sahifasini yangilang.");
    }
  } else {
    const opts = { method, headers, credentials: omitAuth ? "omit" : "include" };
    if (bodyStr !== null) opts.body = bodyStr;
    const resp = await fetch(url, opts);
    ok = resp.ok;
    status = resp.status;
    text = await resp.text();
  }

  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }

  if (!ok) {
    if (status === 401) {
      throw new Error("401: Token eskirgan yoki noto'g'ri.");
    }
    throw new Error(`API ${status} (${path}): ${data.message || text || "Xatolik"}`);
  }
  return data;
}

async function oauthPost(url, payload, maxRetries = 3) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch(url, {
        method: "POST",
        credentials: "omit",
        headers: {
          "Accept": "application/json, text/plain, */*",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });
      const text = await resp.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch (_) {
        data = { raw: text };
      }

      if ((resp.status === 429 || resp.status >= 502) && attempt < maxRetries) {
        const waitSec = 10 * Math.pow(2, attempt);
        await sleep(Math.min(waitSec, 60) * 1000);
        continue;
      }

      if (!resp.ok) {
        throw new Error(`OAuth ${resp.status}: ${data.message || text || "Kirish xatosi"}`);
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await sleep(5000 * Math.pow(2, attempt));
        continue;
      }
    }
  }
  throw lastErr || new Error("OAuth ulanish xatosi");
}

async function loginWithEnergoId(username, password) {
  // 1. Authorize URL olish
  const authInfo = await apiRequest("/auth/energo-id/authorize-url?client=web", "GET", null, "");
  const authorizeUrl = authInfo && authInfo.authorizeUrl;
  if (!authorizeUrl) {
    throw new Error("authorizeUrl olinmadi");
  }
  const parsed = new URL(authorizeUrl);
  const qs = parsed.searchParams;

  // 2. Energo ID login
  const loginPayload = {
    client_id: qs.get("client_id"),
    redirect_uri: qs.get("redirect_uri"),
    state: qs.get("state"),
    scope: qs.get("scope"),
    login: username,
    password: password,
    client_ip: qs.get("client_ip"),
    ip: qs.get("ip")
  };
  if (qs.get("code_challenge")) {
    loginPayload.code_challenge = qs.get("code_challenge");
    loginPayload.code_challenge_method = qs.get("code_challenge_method") || "S256";
  }

  const loginData = await oauthPost(OAUTH_LOGIN_URL, loginPayload);
  const consentToken = loginData && loginData.consentToken;
  if (!consentToken) {
    throw new Error("consentToken olinmadi");
  }

  // 3. Approve
  const appData = await oauthPost(OAUTH_APPROVE_URL, { consent_token: consentToken });
  const redirectUrl = appData && appData.redirectUrl;
  if (!redirectUrl) {
    throw new Error("redirectUrl olinmadi");
  }

  const redirectParsed = new URL(redirectUrl);
  const code = redirectParsed.searchParams.get("code");
  const rState = redirectParsed.searchParams.get("state");
  if (!code) {
    throw new Error("OAuth code olinmadi");
  }

  // 4. Token exchange
  const exData = await apiRequest(
    "/auth/energo-id/exchange",
    "POST",
    { code, state: rState, client: "web" },
    ""
  );
  const accessToken = exData && exData.data && exData.data.accessToken;
  if (!accessToken) {
    throw new Error("accessToken olinmadi");
  }
  return accessToken;
}

async function loadEmployees() {
  state.employeesCount = EMPLOYEES.length;
  return EMPLOYEES;
}

async function refreshDashboardInfo() {
  await solver.init();
  await loadEmployees().catch(() => []);

  if (!state.isRunning) {
    const doneMap = await getTodayCompletedMap().catch(() => ({}));
    const doneCount = Object.keys(doneMap).length;
    if (doneCount > 0) {
      state.batch = {
        total: EMPLOYEES.length,
        current: doneCount,
        currentName: "",
        solved: Object.values(doneMap).filter((v) => v.status === "SOLVED").length,
        alreadyCompleted: Object.values(doneMap).filter((v) => v.status !== "SOLVED").length,
        failed: 0
      };
    }
  }

  if (!state.token) {
    state.statusText = state.employeesCount > 0
      ? `Tayyor — ${state.employeesCount} ta xodim yuklangan`
      : "Token kutilmoqda (saytga kiring)";
    broadcastState();
    return getPublicState();
  }

  try {
    const [me, prog, plan] = await Promise.all([
      apiRequest("/auth/me").catch(() => null),
      apiRequest("/progress/me").catch(() => null),
      apiRequest("/mobile/daily-plan/today").catch(() => null)
    ]);

    if (me) {
      state.user = {
        name: `${me.firstName || ""} ${me.lastName || ""}`.trim() || me.email || "Foydalanuvchi",
        email: me.email || ""
      };
    }
    if (prog) {
      const h = prog.hearts || {};
      state.hearts = {
        count: h.heartsCount ?? 0,
        max: h.maxHearts ?? 5,
        nextRegenAt: h.nextRegenAt || null,
        totalXp: prog.totalXp ?? 0
      };
    }
    if (plan) {
      const b = plan.bonus || null;
      state.plan = {
        isPlanDay: Boolean(plan.isPlanDay),
        targetQuestions: plan.targetQuestions ?? 10,
        answeredCount: plan.answeredCount ?? 0,
        correctCount: plan.correctCount ?? 0,
        completionPercent: plan.completionPercent ?? 0,
        completed: Boolean(plan.completed),
        bonus: b
          ? {
              streak: b.streak ?? 0,
              max: b.max ?? 10,
              xpPerAnswer: b.xpPerAnswer ?? 10,
              xpEarned: b.xpEarned ?? 0,
              ended: Boolean(b.ended),
              brokenByWrong: Boolean(b.brokenByWrong)
            }
          : null
      };
    }
    if (!state.isRunning) {
      if (state.plan && !state.plan.isPlanDay && state.plan.bonus) {
        const b = state.plan.bonus;
        if (b.ended || b.brokenByWrong || b.streak >= b.max) {
          state.statusText = b.streak >= b.max
            ? `Dam olish kuni bonusi 100% bajarildi (+${b.xpEarned} XP)`
            : `Bonus tugagan (${b.streak}/${b.max}, +${b.xpEarned} XP)`;
        } else {
          state.statusText = `Dam olish kuni — Bonus tayyor (${b.streak}/${b.max})`;
        }
      } else {
        state.statusText = state.plan?.completed
          ? "Bugungi kunlik reja 100% bajarilgan"
          : "Tayyor — Start tugmasini bosing";
      }
    }
  } catch (err) {
    state.statusText = err.message;
    addLog(err.message, "error");
  }

  broadcastState();
  return getPublicState();
}

async function waitForHeartsIfEmpty(tokenOverride = null) {
  while (!state.shouldStop) {
    const prog = await apiRequest("/progress/me", "GET", null, tokenOverride);
    const h = prog.hearts || {};
    const count = h.heartsCount ?? 0;
    state.hearts = {
      count,
      max: h.maxHearts ?? 5,
      nextRegenAt: h.nextRegenAt || null,
      totalXp: prog.totalXp ?? 0
    };
    if (count > 0) {
      addLog(`Energiya tiklandi (${count}/${state.hearts.max})`, "success");
      return true;
    }

    let waitSec = 60;
    if (h.nextRegenAt) {
      const diff = Math.ceil((new Date(h.nextRegenAt).getTime() - Date.now()) / 1000) + 3;
      waitSec = Math.max(5, Math.min(diff, 300));
    }
    state.statusText = `Energiya 0/5. ${waitSec}s kutilmoqda...`;
    addLog(state.statusText, "warn");
    broadcastState();

    for (let i = 0; i < waitSec && !state.shouldStop; i++) {
      await sleep(1000);
    }
  }
  return false;
}

function mapPlanState(plan) {
  const b = plan.bonus || null;
  return {
    isPlanDay: Boolean(plan.isPlanDay),
    targetQuestions: plan.targetQuestions ?? 10,
    answeredCount: plan.answeredCount ?? 0,
    correctCount: plan.correctCount ?? 0,
    completionPercent: plan.completionPercent ?? 0,
    completed: Boolean(plan.completed),
    bonus: b
      ? {
          streak: b.streak ?? 0,
          max: b.max ?? 10,
          xpPerAnswer: b.xpPerAnswer ?? 10,
          xpEarned: b.xpEarned ?? 0,
          ended: Boolean(b.ended),
          brokenByWrong: Boolean(b.brokenByWrong)
        }
      : null
  };
}

async function solveDailyPlanWithToken(tokenOverride = null, label = "") {
  let plan = await apiRequest("/mobile/daily-plan/today", "GET", null, tokenOverride);
  state.plan = mapPlanState(plan);

  const isBonusMode = !state.plan.isPlanDay;
  if (isBonusMode) {
    const b = state.plan.bonus;
    if (!b) {
      return { status: "NO_PLAN" };
    }
    if (b.ended || b.brokenByWrong || b.streak >= b.max) {
      return {
        status: "ALREADY_COMPLETED",
        xpEarned: b.xpEarned,
        streak: b.streak,
        max: b.max
      };
    }
  } else if (plan.completed || (plan.completionPercent ?? 0) >= 100) {
    return { status: "ALREADY_COMPLETED" };
  }

  const totalTarget = isBonusMode ? (state.plan.bonus?.max || 10) : (plan.targetQuestions || 10);
  let correctCount = isBonusMode ? (state.plan.bonus?.streak || 0) : (plan.correctCount || 0);
  let attempts = 0;
  const maxAttempts = 25;

  const isFinished = () => {
    if (isBonusMode) {
      const b = state.plan.bonus;
      return !b || b.ended || b.brokenByWrong || b.streak >= totalTarget;
    }
    return correctCount >= totalTarget || Boolean(plan.completed);
  };

  while (!isFinished() && attempts < maxAttempts && !state.shouldStop) {
    attempts++;

    apiRequest("/user-activity/heartbeat", "POST", null, tokenOverride).catch(() => {});

    const prog = await apiRequest("/progress/me", "GET", null, tokenOverride);
    const h = prog.hearts || {};
    const heartsCount = h.heartsCount ?? 0;
    state.hearts = {
      count: heartsCount,
      max: h.maxHearts ?? 5,
      nextRegenAt: h.nextRegenAt || null,
      totalXp: prog.totalXp ?? 0
    };
    if (heartsCount <= 0) {
      if (state.isBatch) {
        const prefix = label ? `[${label}] ` : "";
        addLog(`${prefix}Energiya 0/5 — keyingi xodimga o'tilmoqda`, "warn");
        return {
          status: "NO_HEARTS",
          correctCount: isBonusMode ? (state.plan.bonus?.streak ?? correctCount) : (state.plan.correctCount ?? correctCount),
          target: totalTarget
        };
      }
      const ok = await waitForHeartsIfEmpty(tokenOverride);
      if (!ok || state.shouldStop) break;
    }

    const prefix = label ? `[${label}] ` : "";
    state.statusText = `${prefix}Savol olinmoqda (${correctCount}/${totalTarget})...`;
    broadcastState();

    const nextRes = await apiRequest("/mobile/daily-plan/next-question", "GET", null, tokenOverride);
    const q = nextRes && nextRes.question;
    if (!q) break;

    const isMatching = q.type === "MATCHING";
    let submitRes;
    let reason = "";
    let wrongSaved = false;
    let wrongUpdated = false;

    if (isMatching) {
      const pairs = solver.solveMatching(q);
      reason = "MATCHING juftlash";
      await sleep(1400);
      if (state.shouldStop) break;
      submitRes = await apiRequest(
        "/progress/matching",
        "POST",
        { questionId: q.id, pairs, source: "DAILY_PLAN" },
        tokenOverride
      );
    } else {
      const picked = await solver.findBestAnswerWithAI(q);
      const optId = picked.optionId || (q.options && q.options[0] && q.options[0].id);
      reason = picked.reason;
      const wasNew = !picked.isKnown;
      const optObj = (q.options || []).find((o) => o.id === optId);
      const chosenText = optObj ? optObj.optionText : optId;

      await sleep(1400);
      if (state.shouldStop) break;

      submitRes = await apiRequest(
        "/progress/answer",
        "POST",
        { questionId: q.id, selectedOptionId: optId, source: "DAILY_PLAN" },
        tokenOverride
      );

      const alreadyById = Boolean(solver.questions[q.id] && (solver.questions[q.id].correct_option_id || solver.questions[q.id].correctOptionId));
      const serverCorrectId =
        submitRes.correctOptionId ||
        submitRes.correct_option_id ||
        (submitRes.correctOption && submitRes.correctOption.id) ||
        "";
      if (submitRes.isCorrect) {
        await solver.recordAnswer(q.id, q.prompt, optId, chosenText);
        if (wasNew || !alreadyById) state.stats.newLearned++;
      } else if (serverCorrectId) {
        const correctObj = (q.options || []).find((o) => o.id === serverCorrectId);
        const correctText = correctObj ? correctObj.optionText : serverCorrectId;
        await solver.recordAnswer(q.id, q.prompt, serverCorrectId, correctText);
        wrongSaved = true;
        wrongUpdated = alreadyById;
        if (!alreadyById) state.stats.newLearned++;
      } else {
        await solver.recordWrongAnswer(q.id, q.prompt, optId, chosenText);
      }
    }

    state.stats.answeredThisRun++;
    if (submitRes.isCorrect) {
      state.stats.correctThisRun++;
      const learnedNote = !isMatching && reason && !reason.includes("Bilimlar bazasidan") ? " — bazaga qo'shildi" : "";
      addLog(`${prefix}✓ To'g'ri (${reason}${learnedNote})`, "success");
    } else if (wrongSaved) {
      const note = wrongUpdated ? "bazada yangilandi" : "o'rganildi — bazaga qo'shildi";
      addLog(`${prefix}✗ Xato (${note}): ${(q.prompt || "").slice(0, 38)}...`, "warn");
    } else {
      addLog(`${prefix}✗ Xato (variant chiqarib tashlandi): ${(q.prompt || "").slice(0, 38)}...`, "warn");
    }

    await sleep(1000);
    plan = await apiRequest("/mobile/daily-plan/today", "GET", null, tokenOverride);
    state.plan = mapPlanState(plan);
    correctCount = isBonusMode ? (state.plan.bonus?.streak ?? correctCount) : (plan.correctCount ?? correctCount);
    broadcastState();
  }

  if (isBonusMode) {
    const b = state.plan.bonus || { streak: correctCount, max: totalTarget, xpEarned: 0, ended: false, brokenByWrong: false };
    return {
      status: b.streak >= totalTarget ? "SOLVED" : (b.ended || b.brokenByWrong ? "BONUS_ENDED" : "PARTIAL"),
      correctCount: b.streak,
      target: totalTarget,
      xpEarned: b.xpEarned
    };
  }

  return {
    status: state.plan.completed ? "SOLVED" : "PARTIAL",
    correctCount: state.plan.correctCount,
    target: totalTarget
  };
}

async function runDailyPlan() {
  if (state.isRunning) return;
  await solver.init();

  state.isRunning = true;
  state.isBatch = false;
  state.shouldStop = false;
  state.stats = { answeredThisRun: 0, correctThisRun: 0, newLearned: 0, bonusXp: 0 };
  state.statusText = "Kunlik reja tekshirilmoqda...";
  addLog("Kunlik reja (Daily Plan) boshlandi", "info");
  broadcastState();

  try {
    const res = await solveDailyPlanWithToken(null, "");
    if (state.shouldStop) {
      state.statusText = "Foydalanuvchi to'xtatdi";
      addLog(state.statusText, "warn");
    } else if (res.status === "NO_PLAN") {
      state.statusText = "Bugun dam olish kuni (reja va bonus yo'q)";
      addLog(state.statusText, "warn");
    } else if (res.status === "ALREADY_COMPLETED") {
      state.statusText = "Bugungi reja/bonus allaqachon yakunlangan!";
      addLog(state.statusText, "success");
    } else if (res.status === "BONUS_ENDED") {
      state.stats.bonusXp = res.xpEarned || 0;
      state.statusText = `Bonus yakunlandi: ${res.correctCount}/${res.target} (+${res.xpEarned || 0} XP)`;
      addLog(state.statusText, "warn");
    } else if (res.status === "SOLVED") {
      state.stats.bonusXp = res.xpEarned ?? 100;
      state.statusText = `Muvaffaqiyatli bajarildi (+${state.stats.bonusXp} XP)!`;
      addLog(state.statusText, "success");
    }
  } catch (err) {
    state.statusText = `Xatolik: ${err.message}`;
    addLog(err.message, "error");
  } finally {
    state.isRunning = false;
    state.shouldStop = false;
    await refreshDashboardInfo();
  }
}

async function runBatchAllEmployees(listType = "all") {
  if (state.isRunning) return;
  await solver.init();

  const isSaralangan = listType === "saralangan";
  const listLabel = isSaralangan ? "Saralangan" : "Barchasi";
  const employees = isSaralangan ? SARALANGAN_EMPLOYEES : EMPLOYEES;
  if (!employees.length) {
    addLog(`${listLabel} ro'yxatida faol xodimlar topilmadi`, "error");
    return;
  }

  const doneMap = await getTodayCompletedMap();
  const pendingEmployees = employees.filter((e) => !doneMap[e.login]);
  const doneBefore = employees.length - pendingEmployees.length;

  if (!pendingEmployees.length) {
    state.batch = {
      total: employees.length,
      current: employees.length,
      currentName: "",
      solved: Object.values(doneMap).filter((v) => v.status === "SOLVED").length,
      alreadyCompleted: Object.values(doneMap).filter((v) => v.status !== "SOLVED").length,
      failed: 0
    };
    state.statusText = `Bugungi barcha ${employees.length} ta xodim allaqachon bajarilgan!`;
    addLog(state.statusText, "success");
    broadcastState();
    return;
  }

  state.isRunning = true;
  state.isBatch = true;
  state.shouldStop = false;
  state.stats = { answeredThisRun: 0, correctThisRun: 0, newLearned: 0, bonusXp: 0 };
  state.batch = {
    total: employees.length,
    current: doneBefore,
    currentName: "",
    solved: Object.values(doneMap).filter((v) => v.status === "SOLVED").length,
    alreadyCompleted: Object.values(doneMap).filter((v) => v.status !== "SOLVED").length,
    failed: 0
  };
  addLog(
    doneBefore > 0
      ? `[${listLabel}] Davom ettirilmoqda: ${doneBefore} ta bajarilgan, qolgan ${pendingEmployees.length} ta xodim (oraliq: ${BATCH_DELAY_SECONDS}s)`
      : `[${listLabel}] (${employees.length} ta) uchun avto-yechish boshlandi (oraliq: ${BATCH_DELAY_SECONDS}s)`,
    "info"
  );
  broadcastState();

  try {
    for (let i = 0; i < pendingEmployees.length && !state.shouldStop; i++) {
      const emp = pendingEmployees[i];
      const overallIdx = doneBefore + i + 1;
      state.batch.current = overallIdx;
      state.batch.currentName = emp.fullName;
      state.user = { name: emp.fullName, email: emp.login };
      state.statusText = `[${overallIdx}/${employees.length}] ${emp.fullName} kirilmoqda...`;
      broadcastState();

      try {
        const empToken = await loginWithEnergoId(emp.login, emp.parol);
        const res = await solveDailyPlanWithToken(empToken, emp.login);
        if (state.shouldStop) break;

        if (res.status === "ALREADY_COMPLETED") {
          state.batch.alreadyCompleted++;
          await markEmployeeDoneToday(emp.login, "ALREADY_COMPLETED");
          addLog(`[${overallIdx}/${employees.length}] ${emp.fullName}: allaqachon 100%`, "info");
        } else if (res.status === "NO_PLAN") {
          state.batch.alreadyCompleted++;
          await markEmployeeDoneToday(emp.login, "NO_PLAN");
          addLog(`[${overallIdx}/${employees.length}] ${emp.fullName}: bugun reja yo'q`, "warn");
        } else if (res.status === "SOLVED") {
          state.batch.solved++;
          await markEmployeeDoneToday(emp.login, "SOLVED");
          addLog(`[${overallIdx}/${employees.length}] ${emp.fullName}: bajarildi (+${res.xpEarned ?? 100} XP)`, "success");
        } else if (res.status === "BONUS_ENDED") {
          state.batch.solved++;
          await markEmployeeDoneToday(emp.login, "SOLVED");
          addLog(`[${overallIdx}/${employees.length}] ${emp.fullName}: bonus ${res.correctCount}/${res.target} (+${res.xpEarned || 0} XP)`, "warn");
        } else if (res.status === "NO_HEARTS") {
          state.batch.failed++;
          addLog(`[${overallIdx}/${employees.length}] ${emp.fullName}: energiya 0/5 (${res.correctCount}/${res.target})`, "warn");
        } else {
          state.batch.failed++;
          addLog(`[${overallIdx}/${employees.length}] ${emp.fullName}: to'liq tugamadi (${res.correctCount}/${res.target})`, "warn");
        }
      } catch (err) {
        state.batch.failed++;
        addLog(`[${overallIdx}/${employees.length}] ${emp.fullName} xato: ${err.message}`, "error");
      }

      if (i < pendingEmployees.length - 1 && !state.shouldStop) {
        await sleepInterruptible(BATCH_DELAY_SECONDS);
      }
    }

    if (state.shouldStop) {
      state.statusText = `To'xtatildi (${state.batch.current}/${state.batch.total})`;
      addLog(state.statusText, "warn");
    } else {
      state.statusText = `Tugadi! Bajarildi: ${state.batch.solved}, Avvaldan: ${state.batch.alreadyCompleted}, Xato: ${state.batch.failed}`;
      addLog(state.statusText, "success");
    }
  } finally {
    state.isRunning = false;
    state.isBatch = false;
    state.shouldStop = false;
    await refreshDashboardInfo();
  }
}

// Restore saved token on startup
chrome.storage.local.get(["auth_token"]).then((res) => {
  if (res && res.auth_token) {
    state.token = res.auth_token;
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "SET_TOKEN" && msg.token) {
    const changed = state.token !== msg.token;
    state.token = msg.token;
    if (changed && !state.isBatch) {
      addLog("Brauzer tokeni olindi", "info");
      refreshDashboardInfo();
    } else {
      broadcastState();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "GET_STATE") {
    refreshDashboardInfo().then((s) => sendResponse(s));
    return true;
  }

  if (msg.type === "START_DAILY_PLAN") {
    runDailyPlan();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "SET_GEMINI_KEY") {
    solver.setGeminiApiKey(msg.key || "").then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "START_BATCH") {
    runBatchAllEmployees(msg.listType || "all");
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "STOP_DAILY_PLAN") {
    state.shouldStop = true;
    state.statusText = "To'xtatilmoqda...";
    broadcastState();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
