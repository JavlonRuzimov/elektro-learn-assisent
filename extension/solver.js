// Standalone Knowledge Base & Question Solver for ElektroLearn Extension

const CYRILLIC_MAP = {
  "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo",
  "ж": "j", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
  "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
  "ф": "f", "х": "x", "ц": "s", "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "'",
  "ы": "i", "э": "e", "ю": "yu", "я": "ya", "ў": "o'", "ғ": "g'", "қ": "q",
  "ҳ": "h"
};

export function transliterateToLatin(text) {
  if (!text) return "";
  let out = "";
  const lower = text.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    out += CYRILLIC_MAP[ch] !== undefined ? CYRILLIC_MAP[ch] : ch;
  }
  return out;
}

export function normalizeText(text) {
  let t = transliterateToLatin(text || "");
  t = t.replace(/['’`ʼ"]/g, "");
  t = t.replace(/[^\p{L}\p{N}\s]/gu, " ");
  return t.replace(/\s+/g, " ").trim().toLowerCase();
}

function jaccardSimilarity(a, b) {
  const w1 = new Set(a.split(" ").filter(Boolean));
  const w2 = new Set(b.split(" ").filter(Boolean));
  if (w1.size === 0 || w2.size === 0) return 0;
  let intersection = 0;
  for (const w of w1) {
    if (w2.has(w)) intersection++;
  }
  const union = w1.size + w2.size - intersection;
  return union > 0 ? intersection / union : 0;
}

const COLLECTIVE_PATTERNS = [
  "barcha javoblar",
  "hamma javoblar",
  "barchasi to",
  "yuqoridagilarning barchasi",
  "a b va v",
  "a b va g",
  "a b va d",
  "a va b javoblar",
  "a va v javoblar"
];

export class SolverEngine {
  constructor() {
    this.questions = {};
    this.wrongOptions = {};
    this.geminiApiKey = "";
    this.loaded = false;
  }

  async init() {
    if (this.loaded) return;
    try {
      const url = chrome.runtime.getURL("data/knowledge_base.json");
      const resp = await fetch(url);
      if (resp.ok) {
        const kb = await resp.json();
        this.questions = kb.questions || {};
      }
    } catch (e) {
      console.warn("Bundled KB load error:", e);
    }

    try {
      const stored = await chrome.storage.local.get(["learned_questions", "wrong_options", "gemini_api_key"]);
      if (stored && stored.learned_questions) {
        Object.assign(this.questions, stored.learned_questions);
      }
      if (stored && stored.wrong_options) {
        this.wrongOptions = stored.wrong_options;
      }
      if (stored && stored.gemini_api_key) {
        this.geminiApiKey = String(stored.gemini_api_key).trim();
      }
    } catch (e) {
      console.warn("Learned KB load error:", e);
    }

    this.loaded = true;
  }

  async recordAnswer(questionId, prompt, correctOptionId, optionText = "") {
    if (!questionId || !correctOptionId) return;
    const prev = this.questions[questionId];
    if (
      prev &&
      (prev.correct_option_id || prev.correctOptionId) === correctOptionId &&
      prev.prompt === (prompt || "") &&
      prev.option_text === (optionText || "")
    ) {
      return;
    }
    const entry = {
      correct_option_id: correctOptionId,
      prompt: prompt || "",
      option_text: optionText || ""
    };
    this.questions[questionId] = entry;
    const pKey = prompt ? `p:${normalizeText(prompt)}` : "";
    const hadWrong = Boolean(this.wrongOptions[questionId] || (pKey && this.wrongOptions[pKey]));
    if (hadWrong) {
      delete this.wrongOptions[questionId];
      if (pKey) delete this.wrongOptions[pKey];
    }
    try {
      const stored = await chrome.storage.local.get(["learned_questions"]);
      const learned = (stored && stored.learned_questions) || {};
      learned[questionId] = entry;
      const payload = { learned_questions: learned };
      if (hadWrong) payload.wrong_options = this.wrongOptions;
      await chrome.storage.local.set(payload);
    } catch (e) {
      console.warn("Failed to persist learned answer:", e);
    }
  }

  async recordWrongAnswer(questionId, prompt, wrongOptionId, wrongOptionText = "") {
    if (!wrongOptionId && !wrongOptionText) return;
    const keys = [];
    if (questionId) keys.push(questionId);
    const normP = normalizeText(prompt || "");
    if (normP) keys.push(`p:${normP}`);
    if (!keys.length) return;

    const normText = normalizeText(wrongOptionText || "");
    let changed = false;
    for (const k of keys) {
      const entry = this.wrongOptions[k] || { ids: [], texts: [] };
      if (wrongOptionId && !entry.ids.includes(wrongOptionId)) {
        entry.ids.push(wrongOptionId);
        changed = true;
      }
      if (normText && !entry.texts.includes(normText)) {
        entry.texts.push(normText);
        changed = true;
      }
      this.wrongOptions[k] = entry;
    }

    if (!changed) return;
    try {
      await chrome.storage.local.set({ wrong_options: this.wrongOptions });
    } catch (e) {
      console.warn("Failed to persist wrong option:", e);
    }
  }

  isOptionExcluded(questionId, prompt, opt) {
    if (!opt) return false;
    const normText = normalizeText(opt.optionText || "");
    const keys = [];
    if (questionId) keys.push(questionId);
    const normP = normalizeText(prompt || "");
    if (normP) keys.push(`p:${normP}`);

    for (const k of keys) {
      const entry = this.wrongOptions[k];
      if (!entry) continue;
      if (opt.id && Array.isArray(entry.ids) && entry.ids.includes(opt.id)) return true;
      if (normText && Array.isArray(entry.texts) && entry.texts.includes(normText)) return true;
    }
    return false;
  }

  async setGeminiApiKey(key) {
    this.geminiApiKey = String(key || "").trim();
    try {
      await chrome.storage.local.set({ gemini_api_key: this.geminiApiKey });
    } catch (e) {
      console.warn("Failed to persist Gemini API key:", e);
    }
  }

  getKnownCount() {
    return Object.keys(this.questions).length;
  }

  findByPrompt(prompt, options) {
    const normP = normalizeText(prompt);
    if (!normP) return null;

    let bestQ = null;
    let bestPromptScore = 0;

    for (const q of Object.values(this.questions)) {
      const qp = q.prompt || "";
      if (!qp) continue;
      const normQp = normalizeText(qp);
      if (normP === normQp) {
        bestQ = q;
        bestPromptScore = 1.0;
        break;
      }
      const score = jaccardSimilarity(normP, normQp);
      if (score > bestPromptScore) {
        bestPromptScore = score;
        bestQ = q;
      }
    }

    if (!bestQ || bestPromptScore < 0.72) return null;

    const targetText = normalizeText(bestQ.option_text || "");
    if (!targetText) return null;

    let bestOpt = null;
    let bestOptScore = 0;
    for (const opt of options) {
      const normOpt = normalizeText(opt.optionText || "");
      if (!normOpt) continue;
      if (normOpt === targetText) {
        return {
          optionId: opt.id,
          reason: `KB matn mosligi (${Math.round(bestPromptScore * 100)}%)`,
          isKnown: true
        };
      }
      const optScore = jaccardSimilarity(targetText, normOpt);
      if (optScore > bestOptScore) {
        bestOptScore = optScore;
        bestOpt = opt;
      }
    }

    if (bestOpt && bestOptScore >= 0.75) {
      return {
        optionId: bestOpt.id,
        reason: `KB semantik moslik (${Math.round(bestOptScore * 100)}%)`,
        isKnown: true
      };
    }

    return null;
  }

  findBestAnswer(question) {
    const options = question.options || [];
    if (!options.length) {
      return { optionId: "", reason: "Variantlar mavjud emas", isKnown: false };
    }

    // 1. Exact question ID lookup
    const known = this.questions[question.id];
    const knownId = known && (known.correct_option_id || known.correctOptionId);
    if (knownId) {
      const match = options.find((o) => o.id === knownId);
      if (match) {
        return {
          optionId: match.id,
          reason: "Bilimlar bazasidan tasdiqlangan ID (100%)",
          isKnown: true
        };
      }
    }

    // 2. Prompt + option text match in KB
    const kbMatch = this.findByPrompt(question.prompt || "", options);
    if (kbMatch) return kbMatch;

    // 3. Filter out previously wrong options
    const filtered = options.filter((o) => !this.isOptionExcluded(question.id, question.prompt, o));
    const candidates = filtered.length > 0 ? filtered : options;

    if (filtered.length === 1 && options.length > 1) {
      return {
        optionId: filtered[0].id,
        reason: "Qolgan yagona variant",
        isKnown: false
      };
    }

    // 4. Collective pattern heuristic
    for (const opt of candidates) {
      const clean = normalizeText(opt.optionText || "");
      if (COLLECTIVE_PATTERNS.some((p) => clean.includes(p))) {
        return {
          optionId: opt.id,
          reason: `Umumlashtiruvchi variant: "${(opt.optionText || "").slice(0, 35)}"`,
          isKnown: false
        };
      }
    }

    // 5. Fallback: longest option text among non-excluded candidates
    const sorted = [...candidates].sort(
      (a, b) => (b.optionText || "").trim().length - (a.optionText || "").trim().length
    );
    return {
      optionId: sorted[0].id,
      reason: filtered.length < options.length
        ? `Hevristik tahlil (${options.length - filtered.length} ta xato chiqarildi)`
        : "Hevristik tahlil (eng batafsil variant)",
      isKnown: false
    };
  }

  async findBestAnswerWithAI(question) {
    const localPick = this.findBestAnswer(question);
    if (localPick.isKnown || localPick.reason === "Qolgan yagona variant" || !this.geminiApiKey) {
      return localPick;
    }

    const options = question.options || [];
    const filtered = options.filter((o) => !this.isOptionExcluded(question.id, question.prompt, o));
    const candidates = filtered.length > 0 ? filtered : options;
    if (candidates.length <= 1) return localPick;

    const optionsList = candidates
      .map((o, idx) => `${idx + 1}. ${(o.optionText || "").trim()}`)
      .join("\n");
    const promptText =
      `Siz elektroenergetika va mehnat muhofazasi bo'yicha ekspertsiz. Quyidagi test savoliga faqat bitta to'g'ri javob raqamini (1 dan ${candidates.length} gacha) yozing, boshqa hech narsa yozmang.\n\n` +
      `Savol: ${(question.prompt || "").trim()}\n\nVariantlar:\n${optionsList}\n\nJavob raqami:`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(this.geminiApiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 16 }
        })
      });
      if (!resp.ok) {
        console.warn("Gemini API error:", resp.status);
        return localPick;
      }
      const data = await resp.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const match = text.match(/\d+/);
      if (match) {
        const idx = parseInt(match[0], 10);
        if (idx >= 1 && idx <= candidates.length) {
          return {
            optionId: candidates[idx - 1].id,
            reason: "Gemini AI",
            isKnown: false
          };
        }
      }
    } catch (e) {
      console.warn("Gemini fallback failed:", e);
    } finally {
      clearTimeout(timer);
    }

    return localPick;
  }

  solveMatching(question) {
    return (question.options || []).map((opt) => ({
      leftOptionId: opt.id,
      rightOptionId: opt.id
    }));
  }
}
