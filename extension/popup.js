const els = {
  tokenBadge: document.getElementById("tokenBadge"),
  userName: document.getElementById("userName"),
  heartsXp: document.getElementById("heartsXp"),
  kbCount: document.getElementById("kbCount"),
  planPercent: document.getElementById("planPercent"),
  progressFill: document.getElementById("progressFill"),
  planDetails: document.getElementById("planDetails"),
  batchInfo: document.getElementById("batchInfo"),
  batchProgress: document.getElementById("batchProgress"),
  batchStats: document.getElementById("batchStats"),
  statusLine: document.getElementById("statusLine"),
  startBtn: document.getElementById("startBtn"),
  batchListSelect: document.getElementById("batchListSelect"),
  batchBtn: document.getElementById("batchBtn"),
  stopBtn: document.getElementById("stopBtn"),
  refreshBtn: document.getElementById("refreshBtn"),
  reloadExtBtn: document.getElementById("reloadExtBtn"),
  exportBtn: document.getElementById("exportBtn"),
  geminiKeyInput: document.getElementById("geminiKeyInput"),
  saveGeminiBtn: document.getElementById("saveGeminiBtn"),
  logsList: document.getElementById("logsList")
};

function renderState(state) {
  if (!state) return;

  if (state.hasToken) {
    els.tokenBadge.textContent = "Ulangan";
    els.tokenBadge.className = "badge badge-ok";
  } else {
    els.tokenBadge.textContent = "Token yo'q";
    els.tokenBadge.className = "badge badge-warn";
  }

  els.userName.textContent = state.user ? state.user.name : "—";

  if (state.hearts) {
    els.heartsXp.textContent = `❤️ ${state.hearts.count}/${state.hearts.max}  |  ⚡ ${state.hearts.totalXp} XP`;
  } else {
    els.heartsXp.textContent = "—";
  }

  els.kbCount.textContent = `${state.kbCount || 0} ta savol`;

  if (state.plan) {
    if (!state.plan.isPlanDay && state.plan.bonus) {
      const b = state.plan.bonus;
      const max = b.max || 10;
      const pct = Math.min(100, Math.round(((b.streak || 0) / max) * 100));
      els.planPercent.textContent = `${pct}%`;
      els.progressFill.style.width = `${pct}%`;
      if (b.ended || b.brokenByWrong || b.streak >= max) {
        els.planDetails.textContent = `Dam olish kuni bonusi: ${b.streak}/${max} (+${b.xpEarned || 0} XP)`;
      } else {
        els.planDetails.textContent = `Bonus XP tayyor: ${b.streak}/${max} (+${b.xpEarned || 0} XP)`;
      }
    } else {
      const pct = Math.min(100, Math.max(0, state.plan.completionPercent || 0));
      els.planPercent.textContent = `${pct}%`;
      els.progressFill.style.width = `${pct}%`;

      if (!state.plan.isPlanDay) {
        els.planDetails.textContent = "Bugun dam olish kuni (kunlik reja belgilanmagan).";
      } else if (state.plan.completed) {
        els.planDetails.textContent = `Bajarildi: ${state.plan.correctCount}/${state.plan.targetQuestions} to'g'ri (+100 XP)`;
      } else {
        els.planDetails.textContent = `To'g'ri: ${state.plan.correctCount}/${state.plan.targetQuestions} (Jami urinish: ${state.plan.answeredCount})`;
      }
    }
  } else {
    els.planPercent.textContent = "0%";
    els.progressFill.style.width = "0%";
    els.planDetails.textContent = state.hasToken
      ? "Kunlik reja ma'lumoti olinmadi."
      : "ElektroLearn saytiga kiring va yangilang.";
  }

  els.statusLine.textContent = state.statusText || "Tayyor";

  if (state.batch && state.batch.total > 0 && (state.isBatch || state.batch.current > 0)) {
    els.batchInfo.style.display = "flex";
    els.batchProgress.textContent = `Xodim: ${state.batch.current}/${state.batch.total}`;
    els.batchStats.textContent = `✓ ${state.batch.solved} | • ${state.batch.alreadyCompleted} | ✗ ${state.batch.failed}`;
  } else {
    els.batchInfo.style.display = "none";
  }

  if (state.isRunning) {
    els.startBtn.style.display = "none";
    els.batchListSelect.style.display = "none";
    els.batchBtn.style.display = "none";
    els.stopBtn.style.display = "block";
    els.refreshBtn.disabled = true;
  } else {
    els.startBtn.style.display = "block";
    els.batchListSelect.style.display = "block";
    els.batchBtn.style.display = "block";
    els.stopBtn.style.display = "none";
    els.refreshBtn.disabled = false;
    const bonusAvailable = Boolean(
      state.plan &&
      !state.plan.isPlanDay &&
      state.plan.bonus &&
      !state.plan.bonus.ended &&
      !state.plan.bonus.brokenByWrong &&
      state.plan.bonus.streak < (state.plan.bonus.max || 10)
    );
    const planAvailable = Boolean(state.plan && state.plan.isPlanDay && !state.plan.completed);
    const canStart = state.hasToken && (!state.plan || planAvailable || bonusAvailable);
    els.startBtn.disabled = !canStart;

    const allCnt = state.employeesCount || 0;
    const sarCnt = state.saralanganCount || 0;
    els.batchListSelect.options[0].text = `Saralangan (${sarCnt})`;
    els.batchListSelect.options[1].text = `Barchasi (${allCnt})`;
    const selectedCnt = els.batchListSelect.value === "saralangan" ? sarCnt : allCnt;
    els.batchBtn.disabled = !(selectedCnt > 0);
  }

  const logs = state.logs || [];
  if (!logs.length) {
    els.logsList.innerHTML = '<div class="log-empty">Hali yozuvlar yo\'q.</div>';
  } else {
    els.logsList.innerHTML = "";
    for (const item of logs) {
      const div = document.createElement("div");
      div.className = `log-item log-${item.level || "info"}`;
      const timeSpan = document.createElement("span");
      timeSpan.className = "log-time";
      timeSpan.textContent = `[${item.time}]`;
      div.appendChild(timeSpan);
      div.appendChild(document.createTextNode(item.text));
      els.logsList.appendChild(div);
    }
  }
}

async function askActiveTabToScanToken() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab && tab.id && tab.url && tab.url.startsWith("https://elektrolearn-mobile.uzbekistonmet.uz")) {
      await chrome.tabs.sendMessage(tab.id, { type: "SCAN_PAGE_TOKEN" }).catch(() => {});
    }
  } catch (_) {}
}

async function refreshState() {
  await askActiveTabToScanToken();
  chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
    if (res) renderState(res);
  });
}

els.startBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "START_DAILY_PLAN" });
});

els.batchBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({
    type: "START_BATCH",
    listType: els.batchListSelect.value
  });
});

els.batchListSelect.addEventListener("change", () => {
  chrome.storage.local.set({ selected_list_type: els.batchListSelect.value }).catch(() => {});
});

chrome.storage.local.get(["selected_list_type"]).then((res) => {
  if (res && res.selected_list_type) {
    els.batchListSelect.value = res.selected_list_type;
  }
});

els.stopBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_DAILY_PLAN" });
});

els.refreshBtn.addEventListener("click", () => {
  refreshState();
});

els.reloadExtBtn.addEventListener("click", () => {
  chrome.runtime.reload();
});

els.exportBtn.addEventListener("click", async () => {
  try {
    const resp = await fetch(chrome.runtime.getURL("data/knowledge_base.json"));
    const baseKb = resp.ok ? await resp.json() : { questions: {}, theories: {} };
    const stored = await chrome.storage.local.get(["learned_questions"]);
    const learned = (stored && stored.learned_questions) || {};
    const learnedCount = Object.keys(learned).length;

    const merged = {
      questions: Object.assign({}, baseKb.questions || {}, learned),
      theories: baseKb.theories || {}
    };

    const blob = new Blob([JSON.stringify(merged, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "knowledge_base.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    const total = Object.keys(merged.questions).length;
    els.statusLine.textContent = `Eksport qilindi: ${total} ta savol (+${learnedCount} yangi)`;
  } catch (err) {
    els.statusLine.textContent = `Eksport xatosi: ${err.message}`;
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "STATE_UPDATE" && msg.state) {
    renderState(msg.state);
  }
});

chrome.storage.local.get(["gemini_api_key"]).then((res) => {
  if (res && res.gemini_api_key && els.geminiKeyInput) {
    els.geminiKeyInput.value = res.gemini_api_key;
  }
});

els.saveGeminiBtn.addEventListener("click", () => {
  const key = (els.geminiKeyInput.value || "").trim();
  chrome.runtime.sendMessage({ type: "SET_GEMINI_KEY", key }, () => {
    els.statusLine.textContent = key
      ? "Gemini API kaliti saqlandi (yangi savollarda faol)"
      : "Gemini API kaliti o'chirildi";
  });
});

refreshState();
