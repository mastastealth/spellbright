import { createLocalBackend } from "./js/local-api.js";
import { IdbStore } from "./js/store.js";

// ------------------------------------------------------------------ constants
  const GRADES = [1, 2, 3, 4, 5];
  const GRADE_TITLES = { 1: "First grade", 2: "Second grade", 3: "Third grade", 4: "Fourth grade", 5: "Fifth grade" };
  const WORDS_PAGE = 48;
  const PLACEMENT_MAX_QUESTIONS = 12;
  const PLACEMENT_STOP_GAP = 8;
  const LETTER_VALUES = {
    a: 1, b: 3, c: 3, d: 2, e: 1, f: 4, g: 2, h: 4, i: 1, j: 8, k: 5, l: 1, m: 3,
    n: 1, o: 1, p: 3, q: 10, r: 1, s: 1, t: 1, u: 1, v: 4, w: 4, x: 8, y: 4, z: 10,
  };
  const SILENT_WAV = "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==";
  const CONFETTI_COLORS = ["#f2b441", "#e2694a", "#3c8a68", "#fbf4e4", "#8fc4a8", "#f9d77e", "#d99423"];
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ------------------------------------------------------------------ tiny helpers
  const $ = (id) => document.getElementById(id);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function esc(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function icon(name, extraClass = "") {
    return `<svg class="icon ${extraClass}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function displayWord(word) {
    return String(word).replaceAll("'", "’");
  }

  function todayLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function clampGrade(value) {
    return GRADES.includes(Number(value)) ? Number(value) : 1;
  }

  function pluralize(count, one, many = `${one}s`) {
    return count === 1 ? one : many;
  }

  function formatTime(ms) {
    const totalSeconds = Math.max(0, Math.round(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function relativeFuture(timestamp) {
    const diff = Number(timestamp) - Date.now();
    if (diff <= 0) return "soon";
    const mins = Math.round(diff / 60000);
    if (mins < 60) return `in ${Math.max(1, mins)} min`;
    const hours = Math.round(diff / 3600000);
    if (hours < 24) return `in ${hours} ${pluralize(hours, "hour")}`;
    const days = Math.round(diff / 86400000);
    return `in ${days} ${pluralize(days, "day")}`;
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function isInteractive(target) {
    return Boolean(target && target.closest && target.closest("button, a, input, textarea, select, [contenteditable='true']"));
  }

  // ------------------------------------------------------------------ state
  const savedGrade = clampGrade(localStorage.getItem("spellbright-grade") || 1);
  const state = {
    view: null,
    grade: savedGrade,
    sound: localStorage.getItem("spellbright-sound") !== "off",
    overview: null,
    overviewSeq: 0,
    backend: null,
    storageReady: false,
    health: null,
    audio: {
      bundled: false,
      supported: false,
      extension: "ogg",
      voice: "Phonon",
      model: "",
      wordVoices: null,
      manifestLoaded: false,
    },
    session: null,
    summary: null,
    words: {
      grade: null,
      status: "all",
      query: "",
      offset: 0,
      items: [],
      total: 0,
      hasMore: false,
      loading: false,
      loadingMore: false,
      seq: 0,
      searchTimer: null,
      initialized: false,
    },
    toastTimer: null,
    audioCtx: null,
    audioToken: 0,
    audioUnlocked: false,
    sfx: null,
  };

  // ------------------------------------------------------------------ DOM refs
  const el = {
    home: $("view-home"),
    practice: $("view-practice"),
    summary: $("view-summary"),
    words: $("view-words"),
    progress: $("view-progress"),
    toast: $("toast"),
    btnSound: $("btn-sound"),
    headerStreak: $("header-streak"),
    headerStreakCount: $("header-streak-count"),
    homeGradeTabs: $("home-grade-tabs"),
    btnStart: $("btn-start"),
    btnStartLabel: $("btn-start-label"),
    btnPlacement: $("btn-placement"),
    btnPlacementLabel: $("btn-placement-label"),
    placementSummary: $("placement-summary"),
    heroPlanNote: $("hero-plan-note"),
    voiceStatus: $("voice-status"),
    voiceStatusText: $("voice-status-text"),
    homeGradeCards: $("home-grade-cards"),
    homeTodayFill: $("home-today-fill"),
    gradePill: $("practice-grade-pill"),
    wordStatePill: $("word-state-pill"),
    progressLabel: $("practice-progress-label"),
    scoreLabel: $("practice-score-label"),
    progressTrack: $("practice-progress-track"),
    progressFill: $("practice-progress-fill"),
    boardWrap: $("board-wrap"),
    board: $("board"),
    btnSay: $("btn-say"),
    sayHint: $("say-hint"),
    worthChip: $("worth-chip"),
    worthValue: $("worth-value"),
    tilesZone: $("tiles-zone"),
    tilesRow: $("tiles-row"),
    input: $("type-input"),
    clueBox: $("clue-box"),
    clueText: $("clue-text"),
    btnClueReplay: $("btn-clue-replay"),
    feedback: $("feedback"),
    feedbackIcon: $("feedback-icon"),
    feedbackText: $("feedback-text"),
    btnCheck: $("btn-check"),
    btnCheckLabel: $("btn-check-label"),
    btnUnknown: $("btn-unknown"),
    btnClue: $("btn-clue"),
    btnHint: $("btn-hint"),
    empty: $("practice-empty"),
    emptyTitle: $("empty-title"),
    emptyText: $("empty-text"),
    btnEmptyPrimary: $("btn-empty-primary"),
    btnEmptySecondary: $("btn-empty-secondary"),
    summaryTitle: $("summary-title"),
    summarySub: $("summary-sub"),
    sumFirstTry: $("sum-first-try"),
    sumPoints: $("sum-points"),
    sumAccuracy: $("sum-accuracy"),
    sumTime: $("sum-time"),
    summaryWords: $("summary-words"),
    summaryNext: $("summary-next"),
    btnPracticeMore: $("btn-practice-more"),
    btnSummaryHome: $("btn-summary-home"),
    wordsGradeTabs: $("words-grade-tabs"),
    wordsSearch: $("words-search"),
    wordsStatusChips: $("words-status-chips"),
    wordsCount: $("words-count"),
    wordsGrid: $("words-grid"),
    wordsMore: $("words-more"),
    wordsEmpty: $("words-empty"),
    wordsEmptyText: $("words-empty-text"),
    btnWordsClear: $("btn-words-clear"),
    progressGrades: $("progress-grades"),
    activityChart: $("activity-chart"),
    activitySummary: $("activity-summary"),
    modal: $("modal"),
    btnResetOpen: $("btn-reset-open"),
    btnResetCancel: $("btn-reset-cancel"),
    btnResetConfirm: $("btn-reset-confirm"),
    btnExportBackup: $("btn-export-backup"),
    btnImportBackup: $("btn-import-backup"),
    importFile: $("import-file"),
    confettiLayer: $("confetti-layer"),
  };

  // ------------------------------------------------------------------ local backend helpers
  function requireBackend() {
    if (!state.backend) throw new Error("Spellbright is still loading. Try again in a moment.");
    return state.backend;
  }

  function showToast(message, type = "info") {
    el.toast.textContent = message;
    el.toast.classList.toggle("is-error", type === "error");
    el.toast.hidden = false;
    el.toast.style.animation = "none";
    void el.toast.offsetWidth;
    el.toast.style.animation = "";
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 4500);
  }

  // ------------------------------------------------------------------ sound effects + confetti
  function sfxContext() {
    if (!state.sound) return null;
    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;
      if (!state.sfx) state.sfx = new AudioCtor();
      if (state.sfx.state === "suspended") state.sfx.resume().catch(() => {});
      return state.sfx;
    } catch {
      return null;
    }
  }

  function sfxTone(frequency, delay, duration, type = "sine", volume = 0.05) {
    const ctx = sfxContext();
    if (!ctx) return;
    try {
      const start = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume, start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.03);
    } catch {
      /* AudioContext is an enhancement; never let it break the game. */
    }
  }

  const sfx = {
    tile() {
      sfxTone(600 + Math.random() * 110, 0, 0.05, "triangle", 0.022);
    },
    correct() {
      [523.25, 659.25, 783.99].forEach((freq, index) => sfxTone(freq, index * 0.075, 0.24, "triangle", 0.05));
    },
    wrong() {
      sfxTone(246.94, 0, 0.16, "sine", 0.045);
      sfxTone(196.0, 0.12, 0.22, "sine", 0.04);
    },
    complete() {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, index) => sfxTone(freq, index * 0.085, 0.38, "triangle", 0.05));
    },
  };

  /**
   * A tight, readable burst of confetti around a point in viewport pixels.
   * Pieces pop up, hang briefly, then flutter down nearby instead of flying
   * across the whole screen.
   */
  function launchConfetti(count = 44, origin = null, spread = 150) {
    if (prefersReducedMotion || typeof el.confettiLayer.animate !== "function") return;
    const source = origin || { x: window.innerWidth / 2, y: window.innerHeight * 0.34 };
    const safeSpread = Math.max(70, spread);
    for (let i = 0; i < count; i += 1) {
      const piece = document.createElement("i");
      const round = i % 3 === 0;
      piece.className = `confetti-piece${round ? " is-round" : ""}`;
      piece.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      const width = round ? 8 + Math.random() * 4 : 8 + Math.random() * 5;
      const height = round ? width : 12 + Math.random() * 7;
      piece.style.width = `${width}px`;
      piece.style.height = `${height}px`;
      const startX = source.x + (Math.random() - 0.5) * safeSpread * 0.72;
      const startY = source.y + (Math.random() - 0.5) * 22;
      piece.style.left = `${startX}px`;
      piece.style.top = `${startY}px`;
      el.confettiLayer.appendChild(piece);
      const drift = (Math.random() - 0.5) * safeSpread;
      const sway = (Math.random() - 0.5) * safeSpread * 0.45;
      const rise = 58 + Math.random() * 95;
      const fall = 150 + Math.random() * 190;
      const rotation = (Math.random() - 0.5) * 620;
      const animation = piece.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.35) rotate(0deg)", opacity: 0 },
          {
            offset: 0.13,
            transform: `translate(calc(-50% + ${drift * 0.25}px), calc(-50% - ${rise * 0.78}px)) scale(1.08) rotate(${rotation * 0.16}deg)`,
            opacity: 1,
          },
          {
            offset: 0.4,
            transform: `translate(calc(-50% + ${drift * 0.72}px), calc(-50% - ${rise}px)) scale(1) rotate(${rotation * 0.4}deg)`,
            opacity: 1,
          },
          {
            offset: 0.6,
            transform: `translate(calc(-50% + ${drift + sway * 0.3}px), calc(-50% + ${fall * 0.26}px)) scale(1) rotate(${rotation * 0.64}deg)`,
            opacity: 1,
          },
          {
            transform: `translate(calc(-50% + ${drift + sway}px), calc(-50% + ${fall}px)) scale(0.92) rotate(${rotation}deg)`,
            opacity: 0,
          },
        ],
        {
          duration: 1450 + Math.random() * 650,
          delay: Math.random() * 110,
          easing: "cubic-bezier(.16,.68,.3,1)",
          fill: "forwards",
        },
      );
      animation.onfinish = () => piece.remove();
    }
  }

  // ------------------------------------------------------------------ audio manager
  const audioEl = new Audio();
  audioEl.preload = "auto";
  const prefetchedUrls = new Set();

  function audioUrlForWord(wordId) {
    return `./audio/words/${encodeURIComponent(wordId)}.${state.audio.extension}`;
  }

  function audioUrlForClue(wordId) {
    return `./audio/clues/${encodeURIComponent(wordId)}.${state.audio.extension}`;
  }

  function prefetchAudio(url) {
    if (!url || !state.audio.supported || prefetchedUrls.has(url)) return;
    prefetchedUrls.add(url);
    try {
      const preload = new Audio();
      preload.preload = "auto";
      preload.src = url;
    } catch {
      /* Prefetching is only an optimization. */
    }
  }

  function browserSpeechAvailable() {
    return typeof window.speechSynthesis !== "undefined" && typeof window.SpeechSynthesisUtterance !== "undefined";
  }

  function pickBrowserVoice() {
    if (!browserSpeechAvailable()) return null;
    let voices = [];
    try {
      voices = window.speechSynthesis.getVoices() || [];
    } catch {
      voices = [];
    }
    const english = voices.filter((voice) => /^en([-_]|$)/i.test(voice.lang || ""));
    const pool = english.length ? english : voices;
    return (
      pool.find((voice) => /^en[-_]US$/i.test(voice.lang || "") && voice.default) ||
      pool.find((voice) => /^en[-_]US$/i.test(voice.lang || "")) ||
      pool.find((voice) => /^en[-_]GB$/i.test(voice.lang || "")) ||
      pool.find((voice) => voice.default) ||
      pool[0] ||
      null
    );
  }

  function clearAudioUi() {
    const ctx = state.audioCtx;
    if (ctx && ctx.btn) ctx.btn.classList.remove("is-speaking", "is-loading");
  }

  function cancelBrowserSpeech() {
    if (!browserSpeechAvailable()) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }

  function stopAudio() {
    state.audioToken += 1;
    clearAudioUi();
    state.audioCtx = null;
    try {
      audioEl.pause();
    } catch {
      /* ignore */
    }
    cancelBrowserSpeech();
    $$(".say-btn, .clue-replay, .mini-say").forEach((btn) => btn.classList.remove("is-speaking", "is-loading"));
  }

  /** Play a bundled clip. Throws on decode/load/autoplay failure. */
  async function playAudioUrl(url, ctx = {}) {
    const token = ++state.audioToken;
    clearAudioUi();
    try {
      audioEl.pause();
    } catch {
      /* ignore */
    }
    cancelBrowserSpeech();
    if (!state.audio.supported) {
      const error = new Error("This browser cannot play the bundled voice format.");
      error.code = "UNSUPPORTED_AUDIO";
      throw error;
    }
    state.audioCtx = { ...ctx, token, browser: false };
    if (ctx.btn) ctx.btn.classList.add("is-loading");
    audioEl.src = url;
    try {
      audioEl.currentTime = 0;
    } catch {
      /* ignore */
    }
    try {
      await audioEl.play();
    } catch (error) {
      if (token === state.audioToken) {
        clearAudioUi();
        state.audioCtx = null;
      }
      throw error;
    }
  }

  /** Browser speechSynthesis fallback, using an OS voice. */
  function speakBrowserText(text, ctx = {}) {
    return new Promise((resolve, reject) => {
      if (!browserSpeechAvailable()) {
        reject(new Error("Browser speech is not available in this browser."));
        return;
      }
      const token = ++state.audioToken;
      clearAudioUi();
      try {
        audioEl.pause();
      } catch {
        /* ignore */
      }
      cancelBrowserSpeech();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "en-US";
      utterance.rate = 0.86;
      utterance.pitch = 1;
      const voice = pickBrowserVoice();
      if (voice) utterance.voice = voice;
      state.audioCtx = { ...ctx, token, browser: true };
      if (ctx.btn) ctx.btn.classList.add("is-speaking");
      let settled = false;
      let safetyTimer = null;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (safetyTimer) clearTimeout(safetyTimer);
        if (state.audioCtx && state.audioCtx.token === token) {
          clearAudioUi();
          state.audioCtx = null;
        }
        if (error) reject(error);
        else resolve();
      };
      utterance.onend = () => finish();
      utterance.onerror = (event) => {
        if (event && (event.error === "canceled" || event.error === "interrupted")) finish();
        else finish(new Error("Browser speech could not play this audio."));
      };
      // Some environments never fire onend (for example with no voices installed).
      safetyTimer = setTimeout(() => finish(), Math.min(15000, 2200 + String(text).length * 90));
      try {
        window.speechSynthesis.speak(utterance);
      } catch (error) {
        finish(error);
      }
    });
  }

  /**
   * Try the bundled Phonon clip, then fall back to browser speech when the clip
   * is missing, cannot be decoded, or this browser has no bundled-audio codec.
   */
  async function speakWithFallback(text, url, ctx = {}) {
    if (state.audio.supported) {
      try {
        await playAudioUrl(url, ctx);
        return "bundled";
      } catch (error) {
        if (error && error.name === "NotAllowedError") throw error;
        if (!browserSpeechAvailable()) throw error;
      }
    }
    if (!browserSpeechAvailable()) {
      const error = new Error("No voice is available in this browser.");
      error.code = "NO_VOICE";
      throw error;
    }
    await speakBrowserText(text, ctx);
    return "browser";
  }

  audioEl.addEventListener("playing", () => {
    if (state.audioCtx && state.audioCtx.btn) {
      state.audioCtx.btn.classList.remove("is-loading");
      state.audioCtx.btn.classList.add("is-speaking");
    }
  });
  audioEl.addEventListener("ended", () => {
    if (state.audioCtx && !state.audioCtx.browser) {
      clearAudioUi();
      state.audioCtx = null;
    }
  });

  function unlockAudio() {
    if (state.audioUnlocked) return;
    state.audioUnlocked = true;
    try {
      audioEl.src = SILENT_WAV;
      const playPromise = audioEl.play();
      if (playPromise && typeof playPromise.catch === "function") playPromise.catch(() => {});
    } catch {
      /* If the browser blocks this, the speaker button is still available. */
    }
  }

  function audioErrorMessage(error) {
    if (error && error.name === "NotAllowedError") return "Tap the speaker to hear the word.";
    return error && error.message ? error.message : "Audio is unavailable right now.";
  }

  // ------------------------------------------------------------------ header + sound toggle
  function applySoundButton() {
    el.btnSound.classList.toggle("is-muted", !state.sound);
    el.btnSound.setAttribute("aria-pressed", String(!state.sound));
    el.btnSound.title = state.sound ? "Game sounds are on" : "Game sounds are off";
  }

  function bindSoundToggle() {
    el.btnSound.addEventListener("click", () => {
      state.sound = !state.sound;
      localStorage.setItem("spellbright-sound", state.sound ? "on" : "off");
      applySoundButton();
      if (state.sound) sfx.tile();
    });
  }

  function renderHeader(overview) {
    const streak = overview ? overview.streak : 0;
    el.headerStreakCount.textContent = String(streak);
    el.headerStreak.title = streak > 0 ? `${streak}-day streak — keep it going!` : "Practice today to start a streak";
  }

  function renderVoiceStatus() {
    if (!state.health) {
      el.voiceStatus.className = "voice-status is-checking";
      el.voiceStatusText.textContent = "Checking voice…";
      return;
    }
    const tts = state.health.tts || {};
    if (tts.mode === "bundled") {
      const voices = state.audio.wordVoices;
      const entry =
        (voices && voices.grades && voices.grades[String(state.grade)]) ||
        (voices && voices.default) || {
          voice: state.audio.voice,
          model: state.audio.model,
        };
      const model = entry.model || state.audio.model;
      const label = /kokoro/i.test(model) ? "Kokoro" : /phonon/i.test(model) ? "Phonon" : "Bundled";
      el.voiceStatus.className = "voice-status is-ok";
      el.voiceStatusText.textContent = `${label} voice ready · ${entry.voice || state.audio.voice}`;
    } else if (tts.mode === "browser") {
      el.voiceStatus.className = "voice-status is-checking";
      el.voiceStatusText.textContent = "Using browser voice (bundled audio is not supported here)";
    } else {
      el.voiceStatus.className = "voice-status is-offline";
      el.voiceStatusText.textContent = "No voice available in this browser";
    }
  }

  async function initAudio() {
    const probe = document.createElement("audio");
    let manifest = null;
    try {
      const response = await fetch("./audio/manifest.json", { cache: "no-cache" });
      if (response.ok) manifest = await response.json();
    } catch {
      manifest = null;
    }
    const format = manifest && manifest.format === "mp3" ? "mp3" : "opus";
    state.audio.extension = (manifest && manifest.extension) || (format === "mp3" ? "mp3" : "ogg");
    state.audio.voice = (manifest && manifest.voice) || "Phonon";
    state.audio.model = (manifest && manifest.model) || "";
    state.audio.wordVoices = manifest && manifest.wordVoices ? manifest.wordVoices : null;
    state.audio.manifestLoaded = Boolean(manifest);
    const supported =
      format === "mp3" ? probe.canPlayType("audio/mpeg") !== "" : probe.canPlayType('audio/ogg; codecs="opus"') !== "";
    state.audio.supported = supported;
    const browser = browserSpeechAvailable();
    state.health = {
      tts: {
        ok: supported,
        mode: supported ? "bundled" : browser ? "browser" : "none",
        voice: state.audio.voice,
        model: state.audio.model,
      },
    };
    renderVoiceStatus();
  }

  // ------------------------------------------------------------------ overview
  function saveGrade(grade) {
    state.grade = clampGrade(grade);
    localStorage.setItem("spellbright-grade", String(state.grade));
  }

  function updateGradeTabCounts(overview) {
    if (!overview) return;
    for (const button of $$("#words-grade-tabs button")) {
      const grade = Number(button.dataset.grade);
      const item = overview.grades.find((entry) => entry.grade === grade);
      if (!item) continue;
      let small = button.querySelector("small");
      if (!small) {
        small = document.createElement("small");
        button.appendChild(small);
      }
      small.textContent = item.words.toLocaleString();
    }
  }

  async function refreshOverview({ silent = false } = {}) {
    const grade = state.grade;
    const seq = ++state.overviewSeq;
    try {
      const data = await requireBackend().overview(grade, todayLocal());
      if (seq !== state.overviewSeq) return null;
      state.overview = data;
      renderHeader(data);
      updateGradeTabCounts(data);
      if (state.view === "home") renderHome(data);
      if (state.view === "words") syncWordsControls();
      if (state.view === "progress") renderProgress(data);
      if (state.view === "summary") updateSummaryNext(data);
      return data;
    } catch (error) {
      if (!silent) showToast(`Couldn’t load your progress: ${error.message}`, "error");
      if (state.view === "home") el.heroPlanNote.textContent = "Progress unavailable — try refreshing.";
      if (state.view === "summary") {
        el.summaryNext.textContent = "Back home to see what’s next.";
        setPracticeMoreEnabled(true);
      }
      return null;
    }
  }

  function planNoteText(overview) {
    const plan = overview.plan;
    if (plan.total > 0) {
      const parts = [];
      if (plan.due > 0) parts.push(`${plan.due} ${pluralize(plan.due, "review")}`);
      if (plan.new > 0) parts.push(`${plan.new} new`);
      return `${plan.total} ${pluralize(plan.total, "word")} ready — ${parts.join(" + ")}`;
    }
    if (overview.nextDueAt) return `All caught up — next review ${relativeFuture(overview.nextDueAt)}`;
    if (overview.totals.new === 0 && overview.totals.learning === 0) {
      return overview.totals.placed > 0 ? "Every word in this grade is placed or mastered!" : "Every word in this grade is mastered!";
    }
    return "All caught up for now";
  }

  function placementSummaryText(placement) {
    if (!placement) return "";
    if (!placement.startWordId) {
      return `Placement: all ${placement.skippedCount.toLocaleString()} words placed out — explore the Word shelf or retake anytime.`;
    }
    const skipped = placement.skippedCount > 0 ? ` · ${placement.skippedCount.toLocaleString()} earlier ${pluralize(placement.skippedCount, "word")} skipped` : "";
    return `Placement: start at Grade ${placement.startGrade} · Week ${placement.startWeek}${skipped}.`;
  }

  // ------------------------------------------------------------------ home rendering + events
  function renderHome(overview) {
    if (!overview || overview.grade !== state.grade) return;
    const { plan, totals, today } = overview;

    for (const button of $$("#home-grade-tabs button")) {
      const active = Number(button.dataset.grade) === state.grade;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }

    setText("home-mastered", totals.mastered.toLocaleString());
    setText("home-mastered-sub", `of ${totals.words.toLocaleString()} words`);
    setText("home-streak", String(overview.streak));
    setText("home-streak-sub", overview.streak > 0 ? "Keep it going today" : "Practice today to start one");
    setText("home-today", String(today.correct));
    setText("home-today-sub", today.correct >= today.goal ? "Daily goal reached — lovely!" : `${today.goal - today.correct} to reach today’s goal`);
    el.homeTodayFill.style.width = `${Math.min(100, (today.correct / today.goal) * 100)}%`;
    setText("home-accuracy", overview.accuracy === null ? "—" : `${Math.round(overview.accuracy)}%`);
    setText(
      "home-accuracy-sub",
      overview.totalAttempts > 0
        ? `${overview.totalCorrect} of ${overview.totalAttempts} answers correct`
        : "after your first answer",
    );

    el.btnStartLabel.textContent = plan.total === 0 ? "All caught up" : "Start practice";
    el.btnStart.disabled = plan.total === 0;
    el.heroPlanNote.textContent = planNoteText(overview);

    const placement = overview.placement || null;
    el.btnPlacementLabel.textContent = placement ? "Retake placement test" : "Find my level";
    el.placementSummary.hidden = !placement;
    if (placement) el.placementSummary.textContent = placementSummaryText(placement);

    for (const card of $$("#home-grade-cards .grade-card")) {
      const grade = Number(card.dataset.grade);
      const item = overview.grades.find((entry) => entry.grade === grade);
      if (!item) continue;
      card.classList.toggle("is-selected", grade === state.grade);
      const ready = item.ready ?? 0;
      card.querySelector("[data-grade-ready]").textContent = ready > 0 ? `${ready} ready` : "All caught up";
      card.querySelector("[data-grade-fill]").style.width = `${item.words ? (item.mastered / item.words) * 100 : 0}%`;
      card.querySelector("[data-grade-mastered]").textContent = item.placed > 0
        ? `${item.mastered.toLocaleString()} mastered · ${item.placed.toLocaleString()} placed`
        : `${item.mastered.toLocaleString()} / ${item.words.toLocaleString()} mastered`;
    }

    renderVoiceStatus();
  }

  function selectGrade(grade) {
    const next = clampGrade(grade);
    if (next === state.grade) return;
    saveGrade(next);
    for (const button of $$("#home-grade-tabs button")) {
      const active = Number(button.dataset.grade) === next;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    for (const card of $$("#home-grade-cards .grade-card")) {
      card.classList.toggle("is-selected", Number(card.dataset.grade) === next);
    }
    refreshOverview();
  }

  function bindHomeEvents() {
    el.homeGradeTabs.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-grade]");
      if (button) selectGrade(Number(button.dataset.grade));
    });

    el.homeGradeCards.addEventListener("click", (event) => {
      const startButton = event.target.closest("[data-grade-start]");
      if (startButton) {
        event.stopPropagation();
        startGrade(Number(startButton.dataset.grade));
        return;
      }
      const card = event.target.closest(".grade-card");
      if (card) selectGrade(Number(card.dataset.grade));
    });

    el.btnStart.addEventListener("click", () => {
      unlockAudio();
      startGrade(state.grade);
    });

    el.btnPlacement.addEventListener("click", () => {
      unlockAudio();
      if (parseHash() === "placement") startPlacementTest();
      else location.hash = "placement";
    });
  }

  function startGrade(grade) {
    saveGrade(grade);
    unlockAudio();
    if (parseHash() !== "practice") {
      location.hash = "practice";
    } else {
      startSession(state.grade);
    }
  }

  // ------------------------------------------------------------------ view routing
  function parseHash() {
    const raw = (location.hash || "").replace(/^#\/?/, "").toLowerCase();
    return ["home", "practice", "placement", "summary", "words", "progress"].includes(raw) ? raw : "home";
  }

  function showView(view) {
    state.view = view;
    document.body.dataset.view = view;
    for (const section of $$(".view")) section.hidden = section.dataset.view !== view;
    for (const link of $$(".nav-link")) {
      const active = link.dataset.nav === view || (view === "summary" && link.dataset.nav === "home");
      link.classList.toggle("is-active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    try {
      window.scrollTo({ top: 0, behavior: "auto" });
    } catch {
      window.scrollTo(0, 0);
    }
  }

  function teardownSession() {
    if (state.session && state.session.autoTimer) clearTimeout(state.session.autoTimer);
    if (state.session && state.session.nextTimer) clearTimeout(state.session.nextTimer);
    stopAudio();
    if (el.input) {
      el.input.disabled = true;
      el.input.value = "";
    }
    el.board.classList.remove("is-wrong", "is-correct");
    el.tilesRow.className = "tiles-row";
    state.session = null;
  }

  async function handleRoute() {
    let view = parseHash();
    if (view === "summary" && !state.summary) {
      history.replaceState(null, "", "#home");
      view = "home";
    }

    if (view !== "practice" && view !== "placement" && view !== "summary") {
      if (state.session) teardownSession();
      state.summary = null;
    }
    if (view !== "practice" && view !== "placement") stopAudio();

    if (view === "home") {
      showView("home");
      if (state.overview && state.overview.grade === state.grade) renderHome(state.overview);
      await refreshOverview({ silent: true });
      return;
    }

    if (view === "practice") {
      if (state.session && state.session.mode === "practice" && !state.session.finished) {
        showView("practice");
        focusInput();
      } else {
        showView("practice");
        await startSession(state.grade);
      }
      return;
    }

    if (view === "placement") {
      if (state.session && state.session.mode === "placement" && !state.session.finished) {
        showView("practice");
        focusInput();
      } else {
        showView("practice");
        await startPlacementTest();
      }
      return;
    }

    if (view === "summary") {
      showView("summary");
      renderSummary();
      refreshOverview({ silent: true });
      return;
    }

    if (view === "words") {
      showView("words");
      initWordsView();
      refreshOverview({ silent: true });
      return;
    }

    if (view === "progress") {
      showView("progress");
      if (state.overview) renderProgress(state.overview);
      await refreshOverview({ silent: true });
    }
  }

  // ------------------------------------------------------------------ practice
  function normalizeTyped(raw, target) {
    const letters = String(raw)
      .toLowerCase()
      .replaceAll("’", "'")
      .replace(/[^a-z]/g, "");
    let output = "";
    let cursor = 0;
    for (let i = 0; i < target.length; i += 1) {
      const targetChar = target[i];
      if (targetChar === "'") {
        if (cursor < letters.length) output += "'";
        else break;
      } else if (cursor < letters.length) {
        output += letters[cursor];
        cursor += 1;
      } else {
        break;
      }
    }
    return output;
  }

  function setStatePill(kind, text) {
    el.wordStatePill.className = `pill pill-state state-${kind}`;
    el.wordStatePill.textContent = text;
  }

  function setFeedback(kind, text, iconName = "") {
    el.feedback.className = `feedback${kind ? ` is-${kind}` : ""}`;
    el.feedbackIcon.innerHTML = iconName ? icon(iconName) : "";
    el.feedbackText.textContent = text;
  }

  function setSayHint(html) {
    el.sayHint.innerHTML = html;
  }

  function defaultPillForCurrent() {
    const session = state.session;
    if (!session || !session.current) return;
    const current = session.current;
    if (current.retry) {
      setStatePill("retry", "Try again");
    } else if (current.word.state === "new") {
      setStatePill("new", "New word");
    } else {
      setStatePill("review", "Review");
    }
  }

  function updatePracticeTop() {
    const session = state.session;
    if (!session) return;
    const done = session.completedIds.size;
    const total = session.totalUnique;
    const current = session.current;
    const isExtra = Boolean(current && current.retry && session.completedIds.has(current.word.id));
    let label;
    if (session.phase === "correct") {
      if (session.queue.length === 0 && done >= total) label = `All ${total} ${pluralize(total, "word")} done`;
      else if (isExtra) label = `Extra practice · ${done} of ${total} done`;
      else label = `Word ${Math.min(done, total)} of ${total}`;
    } else if (isExtra) {
      label = `Extra practice · ${done} of ${total} done`;
    } else {
      label = `Word ${Math.min(done + 1, total)} of ${total}`;
    }
    el.progressLabel.textContent = label;
    el.scoreLabel.textContent = `${session.score} pts`;
    el.progressFill.style.width = `${total ? (done / total) * 100 : 0}%`;
    el.progressTrack.setAttribute("aria-valuemax", String(total));
    el.progressTrack.setAttribute("aria-valuenow", String(done));
  }

  function renderTiles(value, { animate = false } = {}) {
    const session = state.session;
    if (!session || !session.current) return;
    const target = session.current.word.word;
    const total = target.length;
    const aposCount = Array.from(target).filter((ch) => ch === "'").length;
    const zone = el.tilesZone;
    const row = el.tilesRow;
    const available = Math.max(220, zone.clientWidth - 12);
    const compact = window.innerWidth <= 640;
    const baseGap = total > 12 ? 6 : total > 8 ? 8 : 10;
    const units = total - aposCount * 0.54;
    const singleRaw = Math.floor((available - baseGap * (total - 1)) / Math.max(units, 1));

    // On phones, long words wrap onto two balanced rows instead of shrinking
    // below a comfortable reading size or hiding letters off-screen. Desktop
    // and tablets keep the single scrabble-rack row.
    let gap = baseGap;
    let size;
    let wrap = false;
    let isOverflow = false;
    if (compact && total >= 4 && singleRaw < 36) {
      wrap = true;
      gap = 8;
      const perRow = Math.ceil(total / 2);
      const perRowUnits = perRow - aposCount * 0.27;
      size = Math.max(30, Math.min(60, Math.floor((available - gap * (perRow - 1)) / Math.max(perRowUnits, 1))));
    } else {
      size = Math.max(30, Math.min(104, singleRaw));
      isOverflow = size * units + gap * (total - 1) > available + 2;
    }

    row.style.setProperty("--tile-size", `${size}px`);
    row.style.setProperty("--tile-gap", `${gap}px`);
    row.classList.toggle("is-wrap", wrap);
    row.classList.toggle("is-centered", !wrap && !isOverflow);
    row.classList.toggle("is-overflow", !wrap && isOverflow);

    let markup = "";
    for (let i = 0; i < total; i += 1) {
      const targetChar = target[i];
      const isApos = targetChar === "'";
      const typed = value[i];
      if (typed !== undefined) {
        const isNew = animate && i === value.length - 1;
        if (isApos) {
          markup += `<span class="tile tile-apos${isNew ? " is-new" : ""}" data-index="${i}"><span class="tile-letter">’</span></span>`;
        } else {
          const points = LETTER_VALUES[typed.toLowerCase()] || 0;
          markup += `<span class="tile${isNew ? " is-new" : ""}" data-index="${i}"><span class="tile-letter">${esc(typed.toUpperCase())}</span><span class="tile-value">${points}</span></span>`;
        }
      } else {
        markup += `<span class="tile-slot${isApos ? " is-apos" : ""}" data-index="${i}">${isApos ? "’" : ""}</span>`;
      }
    }
    row.innerHTML = markup;

    if (animate && !prefersReducedMotion) {
      const newest = row.querySelector(".tile.is-new");
      if (newest && typeof newest.animate === "function") {
        newest.animate(
          [
            { transform: "translateY(12px) scale(0.8) rotate(-4deg)", opacity: 0.35 },
            { transform: "translateY(0) scale(1.05) rotate(1deg)", opacity: 1, offset: 0.65 },
            { transform: "translateY(0) scale(1) rotate(0deg)", opacity: 1 },
          ],
          { duration: 230, easing: "cubic-bezier(.2,.9,.3,1.2)" },
        );
      }
    }
    if (!wrap && isOverflow) {
      requestAnimationFrame(() => {
        row.scrollLeft = row.scrollWidth;
      });
    } else {
      row.scrollLeft = 0;
    }
  }

  function applyTypedValue(raw, { animateNew = true } = {}) {
    const session = state.session;
    if (!session || session.phase !== "typing" || !session.current) return;
    const target = session.current.word.word;
    const normalized = normalizeTyped(raw, target);
    const previous = session.typedValue || "";
    const grew = normalized.length > previous.length;
    if (el.input.value !== normalized) el.input.value = normalized;
    session.typedValue = normalized;

    if (session.wrongs > 0 && normalized !== previous) {
      el.board.classList.remove("is-wrong");
      el.tilesRow.classList.remove("is-wrong");
      el.btnClue.classList.remove("is-highlighted");
      el.btnSay.classList.remove("is-nudging");
      defaultPillForCurrent();
      if (session.current.word.clue) setFeedback("info", "Listen again, then check your letters.", "");
      else setFeedback("info", "Type the word you hear.", "");
    }

    renderTiles(normalized, { animate: Boolean(animateNew && grew) });
    if (animateNew && grew) sfx.tile();
  }

  function onTypeInput() {
    applyTypedValue(el.input.value, { animateNew: true });
  }

  function appendTypedKey(key) {
    const session = state.session;
    if (!session || session.phase !== "typing") return;
    try {
      el.input.focus({ preventScroll: true });
    } catch {
      el.input.focus();
    }
    el.input.value += key;
    applyTypedValue(el.input.value, { animateNew: true });
  }

  function focusInput() {
    if (state.view !== "practice" || !state.session || state.session.phase !== "typing") return;
    try {
      el.input.focus({ preventScroll: true });
    } catch {
      el.input.focus();
    }
  }

  function prefetchUpcoming() {
    const session = state.session;
    if (!session || !session.current) return;
    const words = session.queue.slice(0, 4);
    for (const item of words) {
      prefetchAudio(audioUrlForWord(item.word.id));
    }
    if (session.current.word.clue) prefetchAudio(audioUrlForClue(session.current.word.id));
  }

  function renderPracticeLoading(grade) {
    el.gradePill.textContent = `Grade ${grade}`;
    el.wordStatePill.hidden = false;
    el.worthChip.hidden = false;
    setStatePill("new", "New word");
    el.progressLabel.textContent = "Getting your words ready…";
    el.scoreLabel.textContent = "0 pts";
    el.progressFill.style.width = "0%";
    el.boardWrap.hidden = false;
    el.empty.hidden = true;
    el.board.classList.remove("is-wrong", "is-correct");
    el.tilesRow.className = "tiles-row is-centered";
    el.tilesRow.style.setProperty("--tile-size", "62px");
    el.tilesRow.style.setProperty("--tile-gap", "10px");
    el.tilesRow.innerHTML = Array.from({ length: 5 }, () => '<span class="tile-slot"></span>').join("");
    el.clueBox.hidden = true;
    setFeedback("info", "Getting your words ready…", "");
    setSayHint("Press <kbd>Space</kbd> to hear it again");
    el.btnSay.disabled = true;
    el.btnSay.classList.remove("is-speaking", "is-loading", "is-nudging");
    el.btnCheck.disabled = true;
    el.btnCheckLabel.textContent = "Check word";
    el.btnUnknown.hidden = true;
    el.btnHint.hidden = true;
    el.btnClue.hidden = true;
    el.input.disabled = true;
    el.input.value = "";
  }

  function beginWord({ auto = true } = {}) {
    const session = state.session;
    if (!session) return;
    const current = session.current;
    const word = current.word;
    if (session.autoTimer) clearTimeout(session.autoTimer);
    session.autoTimer = null;
    session.phase = "typing";
    session.wrongs = 0;
    session.hintUsed = false;
    session.clueShown = false;
    session.typedValue = "";
    session.audioErrorShown = false;
    session.currentStartedAt = performance.now();

    el.board.classList.remove("is-wrong", "is-correct");
    el.tilesRow.classList.remove("is-wrong", "is-correct");
    el.input.disabled = false;
    el.input.value = "";
    el.input.maxLength = Math.max(32, word.word.length + 4);
    el.btnCheck.disabled = false;
    el.btnCheck.hidden = false;
    el.btnCheckLabel.textContent = "Check word";
    el.btnUnknown.hidden = true;
    el.btnHint.hidden = false;
    el.btnHint.disabled = false;
    el.btnSay.disabled = false;
    el.btnSay.classList.remove("is-speaking", "is-loading", "is-nudging");
    setSayHint("Press <kbd>Space</kbd> to hear it again");

    if (word.clue) {
      el.btnClue.hidden = false;
      el.btnClue.disabled = false;
      el.btnClue.classList.remove("is-highlighted");
    } else {
      el.btnClue.hidden = true;
    }
    el.clueBox.hidden = true;
    el.clueText.textContent = "";
    el.btnClueReplay.classList.remove("is-speaking", "is-loading");
    el.worthValue.textContent = String(word.points);

    defaultPillForCurrent();
    setFeedback("info", current.retry ? "This one came back for another go. Type it again." : "Type the word you hear.", "");
    renderTiles("", { animate: false });
    updatePracticeTop();
    prefetchUpcoming();
    focusInput();

    if (auto) {
      const sessionRef = session;
      const currentRef = current;
      session.autoTimer = setTimeout(() => {
        if (state.session === sessionRef && state.session.current === currentRef && state.session.phase === "typing") {
          speakWord({ auto: true });
        }
      }, 300);
    }
  }

  async function startSession(grade) {
    teardownSession();
    saveGrade(grade);
    state.summary = null;
    showView("practice");
    renderPracticeLoading(state.grade);
    try {
      const data = await requireBackend().session(state.grade);
      if (state.view !== "practice") return;
      if (!data.words.length) {
        showCaughtUp(data);
        return;
      }
      const current = { word: data.words[0], retry: false };
      const queue = data.words.slice(1).map((word) => ({ word, retry: false }));
      state.session = {
        mode: "practice",
        grade: state.grade,
        totalUnique: data.words.length,
        counts: data.counts,
        current,
        queue,
        completedIds: new Set(),
        results: new Map(),
        firstTryCount: 0,
        score: 0,
        startedAt: performance.now(),
        currentStartedAt: performance.now(),
        submissions: 0,
        correctSubmissions: 0,
        phase: "typing",
        wrongs: 0,
        hintUsed: false,
        clueShown: false,
        typedValue: "",
        autoTimer: null,
        finished: false,
        savingErrorShown: false,
        audioErrorShown: false,
        nextDueAt: data.nextDueAt,
      };
      el.empty.hidden = true;
      el.boardWrap.hidden = false;
      beginWord({ auto: true });
    } catch (error) {
      if (state.view === "practice") showPracticeError(error);
    }
  }

  function showEmptyState({
    title,
    text,
    primaryLabel,
    onPrimary,
    secondaryLabel,
    onSecondary,
    pill = "All caught up",
    progressText = "Nothing to practice",
    scoreText = "0 pts",
  }) {
    state.session = null;
    stopAudio();
    el.boardWrap.hidden = true;
    el.empty.hidden = false;
    el.emptyTitle.textContent = title;
    el.emptyText.textContent = text;
    el.btnUnknown.hidden = true;
    setStatePill("review", pill);
    el.progressLabel.textContent = progressText;
    el.scoreLabel.textContent = scoreText;
    el.progressFill.style.width = "0%";
    el.btnEmptyPrimary.textContent = primaryLabel;
    el.btnEmptyPrimary.onclick = onPrimary;
    el.btnEmptySecondary.hidden = !secondaryLabel;
    if (secondaryLabel) {
      el.btnEmptySecondary.textContent = secondaryLabel;
      el.btnEmptySecondary.onclick = onSecondary;
    }
  }

  function showCaughtUp(data) {
    const grade = data.grade;
    let text = `${GRADE_TITLES[grade]} is all caught up right now.`;
    if (data.nextDueAt) {
      text += ` The next review is ${relativeFuture(data.nextDueAt)}.`;
    } else if (data.newAvailable === 0) {
      text += " Every word in this grade is mastered — amazing work!";
    }
    showEmptyState({
      title: "All caught up!",
      text,
      primaryLabel: "Back home",
      onPrimary: () => {
        location.hash = "home";
      },
      secondaryLabel: "Word shelf",
      onSecondary: () => {
        location.hash = "words";
      },
    });
  }

  function showPracticeError(error) {
    showEmptyState({
      title: "Couldn’t load your words",
      text: `${error.message} Close other Spellbright tabs if any are open, then try again.`,
      primaryLabel: "Try again",
      onPrimary: () => startSession(state.grade),
      secondaryLabel: "Back home",
      onSecondary: () => {
        location.hash = "home";
      },
      pill: "Oops",
      progressText: "Couldn’t load",
    });
  }

  async function speakWord({ auto = false } = {}) {
    const session = state.session;
    if (!session || !session.current) return;
    const current = session.current;
    el.btnSay.classList.remove("is-nudging");
    try {
      await speakWithFallback(current.word.display, audioUrlForWord(current.word.id), { kind: "word", btn: el.btnSay });
      if (state.session !== session || session.current !== current) return;
      if (session.mode === "placement" && session.phase === "placement-feedback") {
        setSayHint(session.nextIsResult ? "Press <kbd>Enter</kbd> to see your starting point" : "Press <kbd>Space</kbd> to hear it again");
      } else if (session.phase === "correct") {
        setSayHint(session.queue.length ? "Press <kbd>Enter</kbd> for the next word" : "Press <kbd>Enter</kbd> to see your results");
      } else {
        setSayHint("Press <kbd>Space</kbd> to hear it again");
        if (session.audioErrorShown) {
          session.audioErrorShown = false;
          if (session.wrongs > 0) setFeedback("info", "Listen again, then check your letters.", "");
          else if (session.mode === "placement") setFeedback("info", "Listen and type the word. No hints on this one!", "");
          else setFeedback("info", "Type the word you hear.", "");
        }
      }
    } catch (error) {
      if (error && error.name === "AbortError") return;
      if (state.session !== session || session.current !== current) return;
      if (error && error.name === "NotAllowedError") {
        el.btnSay.classList.add("is-nudging");
        setSayHint("Tap the speaker to hear the word.");
        return;
      }
      session.audioErrorShown = true;
      el.btnSay.classList.add("is-nudging");
      if (session.phase === "typing") {
        setFeedback("error", "Couldn’t play the word. Tap the speaker to try again.", "x");
      } else {
        showToast("The voice didn’t answer. Tap the speaker to try again.", "error");
      }
    }
  }

  function revealClue({ play = true } = {}) {
    const session = state.session;
    if (!session || !session.current) return;
    const word = session.current.word;
    if (!word.clue) return;
    el.clueText.textContent = word.maskedClue || word.clue;
    el.clueBox.hidden = false;
    session.clueShown = true;
    el.btnClue.classList.remove("is-highlighted");
    if (play) speakClue();
    if (session.phase === "typing") focusInput();
  }

  async function speakClue() {
    const session = state.session;
    if (!session || !session.current || !session.current.word.clue) return;
    const word = session.current.word;
    try {
      await speakWithFallback(word.clue, audioUrlForClue(word.id), { kind: "clue", btn: el.btnClueReplay });
    } catch (error) {
      if (error && error.name === "AbortError") return;
      if (error && error.name === "NotAllowedError") {
        showToast("Tap “Hear sentence” again to play the clue.", "error");
        return;
      }
      showToast(`Couldn’t play the clue: ${audioErrorMessage(error)}`, "error");
    }
  }

  function useHint() {
    const session = state.session;
    if (!session || session.mode === "placement" || session.phase !== "typing" || !session.current) return;
    const target = session.current.word.word;
    session.hintUsed = true;
    el.btnHint.hidden = true;
    if (document.activeElement === el.btnHint) el.btnHint.blur();
    const current = el.input.value;
    const next = current ? target[0] + current.slice(1) : target[0];
    el.input.value = next;
    applyTypedValue(next, { animateNew: true });
    if (!session.wrongs) setFeedback("info", "First letter is in place — you finish the rest.", "");
    try {
      el.input.focus({ preventScroll: true });
      el.input.setSelectionRange(el.input.value.length, el.input.value.length);
    } catch {
      el.input.focus();
    }
  }

  async function postAnswer(payload) {
    const session = state.session;
    try {
      return await requireBackend().answer(payload);
    } catch (error) {
      if (session && !session.savingErrorShown) {
        session.savingErrorShown = true;
        showToast(`Couldn’t save that answer: ${error.message}`, "error");
      }
      return null;
    }
  }

  async function submitAnswer() {
    const session = state.session;
    if (!session || session.phase !== "typing" || !session.current) return;
    const current = session.current;
    const target = current.word.word;
    const value = normalizeTyped(el.input.value, target);
    if (value !== el.input.value) el.input.value = value;
    session.typedValue = value;

    if (value.length !== target.length) {
      if (value.length === 0) setFeedback("info", "Type the letters you hear, then press Enter.", "");
      else setFeedback("wrong", `Not enough tiles yet — this word has ${target.length} letters.`, "x");
      focusInput();
      return;
    }

    const elapsed = Math.max(0, Math.round(performance.now() - session.currentStartedAt));
    if (value === target) {
      await acceptCorrect(current, elapsed);
    } else {
      await rejectWrong(current, elapsed);
    }
  }

  async function acceptCorrect(current, elapsed) {
    const session = state.session;
    if (!session) return;
    const word = current.word;
    session.phase = "correct";

    const firstCompletion = !session.results.has(word.id);
    let quality;
    if (current.retry || session.wrongs > 0 || session.hintUsed) quality = 3;
    else quality = elapsed <= 10000 ? 5 : 4;

    let earned = 0;
    if (firstCompletion) {
      earned = session.wrongs === 0 ? word.points : Math.max(1, Math.floor(word.points / 2));
      const result = {
        word,
        firstTry: session.wrongs === 0,
        hintsUsed: session.hintUsed,
        points: earned,
        elapsedMs: elapsed,
      };
      session.results.set(word.id, result);
      session.completedIds.add(word.id);
      if (result.firstTry) session.firstTryCount += 1;
      session.score += earned;
    }
    session.submissions += 1;
    session.correctSubmissions += 1;

    const isLast = session.queue.length === 0;
    el.input.disabled = true;
    el.input.blur();
    el.tilesRow.classList.remove("is-wrong");
    el.tilesRow.classList.add("is-correct");
    el.board.classList.remove("is-wrong");
    el.board.classList.add("is-correct");
    el.btnUnknown.hidden = true;
    el.btnHint.hidden = true;
    el.btnClue.hidden = true;
    el.clueBox.hidden = true;
    el.btnSay.classList.remove("is-speaking", "is-loading", "is-nudging");
    setStatePill("success", "Correct!");
    el.btnCheckLabel.textContent = isLast ? "See results" : "Next word";
    setSayHint(isLast ? "Press <kbd>Enter</kbd> to see your results" : "Press <kbd>Enter</kbd> for the next word");

    let message;
    if (firstCompletion) {
      message = earned > 0 ? `You got it! +${earned} ${pluralize(earned, "point")}` : "You got it!";
    } else {
      message = "Nice — that’s the one!";
    }
    setFeedback("success", message, "check");
    updatePracticeTop();

    if (!prefersReducedMotion) {
      $$(".tile", el.tilesRow).forEach((tile, index) => {
        if (typeof tile.animate !== "function") return;
        tile.animate(
          [
            { transform: "translateY(0) scale(1)" },
            { transform: "translateY(-12px) scale(1.06)", offset: 0.45 },
            { transform: "translateY(0) scale(1)" },
          ],
          { duration: 430, delay: index * 35, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
      });
    }
    const rect = el.tilesRow.getBoundingClientRect();
    launchConfetti(
      firstCompletion ? 42 : 22,
      { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.42 },
      Math.min(170, Math.max(90, window.innerWidth * 0.3)),
    );
    sfx.correct();

    await postAnswer({
      wordId: word.id,
      quality,
      responseMs: elapsed,
      localDate: todayLocal(),
    });
  }

  async function rejectWrong(current, elapsed) {
    const session = state.session;
    if (!session) return;
    session.wrongs += 1;
    session.submissions += 1;

    setStatePill("retry", "Try again");
    el.board.classList.remove("is-wrong", "is-correct");
    void el.board.offsetWidth;
    el.board.classList.add("is-wrong");
    el.tilesRow.classList.remove("is-correct");
    el.tilesRow.classList.add("is-wrong");
    const hasClue = Boolean(current.word.clue);
    if (hasClue) {
      setFeedback("wrong", "Not quite — listen again, try Use in Sentence, or press I don’t know.", "x");
      el.btnClue.classList.add("is-highlighted");
    } else {
      setFeedback("wrong", "Not quite — listen again, fix the letters, or press I don’t know.", "x");
    }
    el.btnUnknown.hidden = false;
    el.btnSay.classList.add("is-nudging");
    setSayHint("Press <kbd>Space</kbd> to hear it again");
    setTimeout(() => el.btnSay.classList.remove("is-nudging"), 1900);

    // One reinforcement per word per session: an original miss is requeued,
    // but missing the retry copy does not add another copy (no endless loop).
    if (!current.retry && !session.queue.some((item) => item.word.id === current.word.id)) {
      const retryItem = { word: current.word, retry: true };
      session.queue.splice(Math.min(3, session.queue.length), 0, retryItem);
    }
    sfx.wrong();
    focusInput();
    prefetchUpcoming();

    await postAnswer({
      wordId: current.word.id,
      quality: 1,
      responseMs: elapsed,
      localDate: todayLocal(),
    });
  }

  /**
   * After a miss the child can give up and see the spelling. This completes
   * the word with no points, keeps the retry copy queued for reinforcement,
   * and advances through the normal "correct" state.
   */
  function revealPracticeAnswer() {
    const session = state.session;
    if (!session || session.mode === "placement" || session.phase !== "typing" || !session.current) return;
    const current = session.current;
    const word = current.word;
    const firstCompletion = !session.results.has(word.id);
    if (firstCompletion) {
      session.results.set(word.id, {
        word,
        firstTry: false,
        hintsUsed: true,
        revealed: true,
        points: 0,
        elapsedMs: Math.max(0, Math.round(performance.now() - session.currentStartedAt)),
      });
      session.completedIds.add(word.id);
    }
    if (!current.retry && !session.queue.some((item) => item.word.id === word.id)) {
      session.queue.splice(Math.min(3, session.queue.length), 0, { word, retry: true });
    }
    session.phase = "correct";
    session.typedValue = word.word;
    el.input.value = word.word;
    el.input.disabled = true;
    el.input.blur();
    el.tilesRow.classList.remove("is-wrong");
    el.tilesRow.classList.add("is-correct");
    el.board.classList.remove("is-wrong");
    el.board.classList.add("is-correct");
    el.btnUnknown.hidden = true;
    if (document.activeElement === el.btnUnknown) el.btnUnknown.blur();
    el.btnHint.hidden = true;
    el.btnClue.hidden = true;
    el.btnClue.classList.remove("is-highlighted");
    el.clueBox.hidden = true;
    el.btnSay.classList.remove("is-nudging");
    renderTiles(word.word, { animate: false });
    const isLast = session.queue.length === 0;
    el.btnCheckLabel.textContent = isLast ? "See results" : "Next word";
    setSayHint(isLast ? "Press <kbd>Enter</kbd> to see your results" : "Press <kbd>Enter</kbd> for the next word");
    setStatePill("review", "Answer shown");
    setFeedback("info", `No worries — the word is “${displayWord(word.display)}”.`, "");
    updatePracticeTop();
    speakWord({ auto: false });
  }

  function advancePractice() {
    const session = state.session;
    if (!session || session.phase !== "correct") return;
    if (!session.queue.length) {
      finishSession();
      return;
    }
    session.current = session.queue.shift();
    beginWord({ auto: true });
  }

  function handlePracticePrimary() {
    const session = state.session;
    if (!session) return;
    if (session.mode === "placement") {
      if (session.phase === "typing") submitPlacementAnswer();
      else if (session.phase === "placement-feedback") advancePlacement();
      return;
    }
    if (session.phase === "typing") submitAnswer();
    else if (session.phase === "correct") advancePractice();
  }

  function finishSession() {
    const session = state.session;
    if (!session) return;
    session.finished = true;
    if (session.autoTimer) clearTimeout(session.autoTimer);
    stopAudio();
    el.input.blur();
    el.input.disabled = true;

    const results = Array.from(session.results.values());
    const total = results.length;
    const firstTry = results.filter((item) => item.firstTry).length;
    const accuracy = session.submissions ? Math.round((session.correctSubmissions / session.submissions) * 100) : 0;
    state.summary = {
      grade: session.grade,
      results: results.map((item) => ({ word: item.word, firstTry: item.firstTry, points: item.points })),
      firstTry,
      total,
      score: session.score,
      accuracy,
      submissions: session.submissions,
      correctSubmissions: session.correctSubmissions,
      timeMs: Math.max(0, performance.now() - session.startedAt),
    };

    history.replaceState(null, "", "#summary");
    showView("summary");
    renderSummary();
    sfx.complete();
    launchConfetti(
      72,
      { x: window.innerWidth / 2, y: Math.max(90, window.innerHeight * 0.22) },
      Math.min(300, Math.max(140, window.innerWidth * 0.42)),
    );
    refreshOverview({ silent: true });
  }

  // ------------------------------------------------------------------ placement test
  function updatePlacementTop() {
    const session = state.session;
    if (!session || session.mode !== "placement") return;
    el.gradePill.textContent = "Placement";
    el.wordStatePill.hidden = true;
    el.worthChip.hidden = true;
    const shownNumber = session.phase === "placement-feedback"
      ? Math.min(session.testedCount, PLACEMENT_MAX_QUESTIONS)
      : Math.min(session.testedCount + 1, PLACEMENT_MAX_QUESTIONS);
    el.progressLabel.textContent = `Question ${shownNumber} of up to ${PLACEMENT_MAX_QUESTIONS}`;
    el.scoreLabel.textContent = `${session.correctCount} correct`;
    el.progressFill.style.width = `${Math.min(100, (session.testedCount / PLACEMENT_MAX_QUESTIONS) * 100)}%`;
    el.progressTrack.setAttribute("aria-valuemax", String(PLACEMENT_MAX_QUESTIONS));
    el.progressTrack.setAttribute("aria-valuenow", String(session.testedCount));
  }

  function placementIsDone(session) {
    return (
      session.high - session.low <= PLACEMENT_STOP_GAP ||
      session.testedCount >= PLACEMENT_MAX_QUESTIONS ||
      session.high - session.low <= 1
    );
  }

  async function startPlacementTest() {
    teardownSession();
    state.summary = null;
    showView("practice");
    el.empty.hidden = true;
    el.boardWrap.hidden = false;
    const ordered = requireBackend().orderedWords;
    const firstIndex = Math.max(0, ordered.findIndex((word) => word.grade >= 3));
    state.session = {
      mode: "placement",
      grade: null,
      totalUnique: 0,
      current: null,
      queue: [],
      phase: "typing",
      wrongs: 0,
      hintUsed: false,
      clueShown: false,
      typedValue: "",
      autoTimer: null,
      nextTimer: null,
      finished: false,
      audioErrorShown: false,
      savingErrorShown: false,
      low: -1,
      high: ordered.length,
      testedCount: 0,
      correctCount: 0,
      results: [],
      nextIsResult: false,
      startedAt: performance.now(),
      currentStartedAt: performance.now(),
      firstIndex,
    };
    beginPlacementQuestion(firstIndex);
  }

  function beginPlacementQuestion(index) {
    const session = state.session;
    if (!session || session.mode !== "placement") return;
    const ordered = requireBackend().orderedWords;
    const rawWord = ordered[index];
    if (!rawWord) {
      finishPlacementTest();
      return;
    }
    if (session.autoTimer) clearTimeout(session.autoTimer);
    if (session.nextTimer) clearTimeout(session.nextTimer);
    session.current = { word: requireBackend().getWord(rawWord.id) || rawWord, index };
    session.phase = "typing";
    session.wrongs = 0;
    session.hintUsed = false;
    session.clueShown = false;
    session.typedValue = "";
    session.nextIsResult = false;
    session.audioErrorShown = false;
    session.currentStartedAt = performance.now();

    el.gradePill.textContent = "Placement";
    el.wordStatePill.hidden = true;
    el.worthChip.hidden = true;
    el.board.classList.remove("is-wrong", "is-correct");
    el.tilesRow.classList.remove("is-wrong", "is-correct");
    el.input.disabled = false;
    el.input.value = "";
    el.input.maxLength = Math.max(32, rawWord.word.length + 4);
    el.btnCheck.disabled = false;
    el.btnCheck.hidden = false;
    el.btnCheckLabel.textContent = "Check word";
    el.btnUnknown.hidden = false;
    el.btnHint.hidden = true;
    el.btnClue.hidden = true;
    el.btnClue.classList.remove("is-highlighted");
    el.btnSay.disabled = false;
    el.btnSay.classList.remove("is-speaking", "is-loading", "is-nudging");
    setSayHint("Press <kbd>Space</kbd> to hear it again");
    if (rawWord.clue && rawWord.autoClue) {
      el.clueText.textContent = rawWord.maskedClue || rawWord.clue;
      el.clueBox.hidden = false;
      session.clueShown = true;
    } else {
      el.clueBox.hidden = true;
      el.clueText.textContent = "";
    }
    el.btnClueReplay.classList.remove("is-speaking", "is-loading");
    setFeedback("info", "Listen and type the word. No hints on this one!", "");
    updatePlacementTop();
    renderTiles("", { animate: false });
    prefetchAudio(audioUrlForWord(rawWord.id));
    if (rawWord.clue && rawWord.autoClue) prefetchAudio(audioUrlForClue(rawWord.id));
    focusInput();
    const sessionRef = session;
    const currentRef = session.current;
    session.autoTimer = setTimeout(() => {
      if (state.session === sessionRef && state.session.current === currentRef && state.session.phase === "typing") {
        speakWord({ auto: true });
      }
    }, 320);
  }

  function submitPlacementAnswer() {
    const session = state.session;
    if (!session || session.mode !== "placement" || session.phase !== "typing" || !session.current) return;
    const current = session.current;
    const target = current.word.word;
    const value = normalizeTyped(el.input.value, target);
    if (value !== el.input.value) el.input.value = value;
    session.typedValue = value;
    if (value.length !== target.length) {
      if (value.length === 0) setFeedback("info", "Type the letters you hear, then press Enter.", "");
      else setFeedback("wrong", `Not enough tiles yet — this word has ${target.length} letters.`, "x");
      focusInput();
      return;
    }

    const isCorrect = value === target;
    session.testedCount += 1;
    if (isCorrect) {
      session.correctCount += 1;
      session.low = Math.max(session.low, current.index);
    } else {
      session.high = Math.min(session.high, current.index);
    }
    session.results.push({ wordId: current.word.id, index: current.index, correct: isCorrect });
    session.phase = "placement-feedback";
    session.nextIsResult = placementIsDone(session);

    el.input.disabled = true;
    el.input.blur();
    el.btnUnknown.hidden = true;
    el.tilesRow.classList.remove("is-wrong", "is-correct");
    el.tilesRow.classList.add(isCorrect ? "is-correct" : "is-wrong");
    el.board.classList.remove("is-wrong", "is-correct");
    el.board.classList.add(isCorrect ? "is-correct" : "is-wrong");
    el.btnSay.classList.remove("is-speaking", "is-loading", "is-nudging");
    setSayHint(session.nextIsResult ? "Press <kbd>Enter</kbd> to see your starting point" : "Press <kbd>Space</kbd> to hear it again");
    el.btnCheckLabel.textContent = session.nextIsResult ? "See result" : "Next";
    setFeedback(isCorrect ? "success" : "wrong", isCorrect ? "Got it!" : "Not quite — next one.", isCorrect ? "check" : "x");
    if (isCorrect) {
      if (!prefersReducedMotion) {
        $$(".tile", el.tilesRow).forEach((tile, i) => {
          if (typeof tile.animate !== "function") return;
          tile.animate(
            [
              { transform: "translateY(0) scale(1)" },
              { transform: "translateY(-10px) scale(1.05)", offset: 0.45 },
              { transform: "translateY(0) scale(1)" },
            ],
            { duration: 380, delay: i * 30, easing: "cubic-bezier(.2,.8,.2,1)" },
          );
        });
      }
      const rect = el.tilesRow.getBoundingClientRect();
      launchConfetti(20, { x: rect.left + rect.width / 2, y: rect.top + rect.height * 0.42 }, Math.min(140, Math.max(80, window.innerWidth * 0.25)));
      sfx.correct();
    } else {
      sfx.wrong();
    }
    updatePlacementTop();
    if (!session.nextIsResult) {
      const sessionRef = session;
      session.nextTimer = setTimeout(() => {
        if (state.session === sessionRef && state.session.phase === "placement-feedback") advancePlacement();
      }, 1050);
    }
  }

  /** Placement "I don't know": counts as incorrect, shows the spelling, then moves on. */
  function submitPlacementUnknown() {
    const session = state.session;
    if (!session || session.mode !== "placement" || session.phase !== "typing" || !session.current) return;
    const current = session.current;
    const target = current.word.word;
    if (session.autoTimer) clearTimeout(session.autoTimer);
    session.testedCount += 1;
    session.high = Math.min(session.high, current.index);
    session.results.push({ wordId: current.word.id, index: current.index, correct: false, unknown: true });
    session.phase = "placement-feedback";
    session.nextIsResult = placementIsDone(session);
    session.typedValue = target;
    el.input.value = target;
    el.input.disabled = true;
    el.input.blur();
    el.btnUnknown.hidden = true;
    if (document.activeElement === el.btnUnknown) el.btnUnknown.blur();
    el.btnHint.hidden = true;
    el.btnClue.hidden = true;
    el.clueBox.hidden = true;
    el.tilesRow.classList.remove("is-wrong", "is-correct");
    el.tilesRow.classList.add("is-correct");
    el.board.classList.remove("is-wrong", "is-correct");
    el.board.classList.add("is-correct");
    el.btnSay.classList.remove("is-speaking", "is-loading", "is-nudging");
    renderTiles(target, { animate: false });
    el.btnCheckLabel.textContent = session.nextIsResult ? "See result" : "Next";
    setSayHint(session.nextIsResult ? "Press <kbd>Enter</kbd> to see your starting point" : "Press <kbd>Space</kbd> to hear it again");
    setFeedback("info", `The word is “${displayWord(current.word.display)}”.`, "");
    sfx.wrong();
    updatePlacementTop();
    speakWord({ auto: false });
    if (!session.nextIsResult) {
      const sessionRef = session;
      session.nextTimer = setTimeout(() => {
        if (state.session === sessionRef && state.session.phase === "placement-feedback") advancePlacement();
      }, 1500);
    }
  }

  function advancePlacement() {
    const session = state.session;
    if (!session || session.mode !== "placement" || session.phase !== "placement-feedback") return;
    if (session.nextTimer) clearTimeout(session.nextTimer);
    session.nextTimer = null;
    if (placementIsDone(session)) {
      finishPlacementTest();
      return;
    }
    const nextIndex = Math.floor((session.low + session.high) / 2);
    beginPlacementQuestion(nextIndex);
  }

  async function applyPlacementResult(result) {
    try {
      await requireBackend().savePlacement({
        placedIds: result.placedIds,
        testedCount: result.testedCount,
        correctCount: result.correctCount,
      });
      state.overview = null;
      state.summary = null;
      if (result.startWord) startGrade(result.startWord.grade);
      else location.hash = "words";
    } catch (error) {
      showToast(`Couldn’t save placement: ${error.message}`, "error");
    }
  }

  function finishPlacementTest() {
    const session = state.session;
    if (!session || session.mode !== "placement") return;
    if (session.autoTimer) clearTimeout(session.autoTimer);
    if (session.nextTimer) clearTimeout(session.nextTimer);
    session.finished = true;
    session.phase = "placement-result";
    stopAudio();
    el.input.disabled = true;
    el.input.blur();

    const ordered = requireBackend().orderedWords;
    const startIndex = Math.min(ordered.length, session.low + 1);
    const placedIds = ordered.slice(0, startIndex).map((word) => word.id);
    const startWord = ordered[startIndex] || null;
    const result = {
      placedIds,
      testedCount: session.testedCount,
      correctCount: session.correctCount,
      startIndex,
      startWord,
    };

    let title;
    let text;
    let primaryLabel;
    if (session.correctCount === 0) {
      title = "Let’s build from the start!";
      text = "No test words were correct this time, so we’ll begin with Grade 1, Week 1 and grow from there. You can retake this anytime.";
      primaryLabel = "Start Grade 1";
    } else if (!startWord) {
      title = "Above Grade 5!";
      text = `You spelled ${session.correctCount} of ${session.testedCount} test words correctly. You’ve placed out of all ${ordered.length.toLocaleString()} words — explore the Word shelf or retake anytime.`;
      primaryLabel = "Explore word shelf";
    } else {
      title = `You’re ready for ${GRADE_TITLES[startWord.grade]}!`;
      const skipped = placedIds.length > 0
        ? `We’ll skip ${placedIds.length.toLocaleString()} earlier ${pluralize(placedIds.length, "word")} and start at Grade ${startWord.grade}, Week ${startWord.week}.`
        : `We’ll start at Grade ${startWord.grade}, Week ${startWord.week} and build from there.`;
      text = `You spelled ${session.correctCount} of ${session.testedCount} test words correctly. ${skipped}`;
      primaryLabel = `Start Grade ${startWord.grade}`;
    }

    showEmptyState({
      title,
      text,
      primaryLabel,
      onPrimary: () => applyPlacementResult(result),
      secondaryLabel: "Retake test",
      onSecondary: () => startPlacementTest(),
      pill: "Placement done",
      progressText: "Placement complete",
      scoreText: `${session.correctCount} correct`,
    });
  }

  function bindPracticeEvents() {
    $("practice-exit").addEventListener("click", () => {
      location.hash = "home";
    });

    el.btnSay.addEventListener("click", () => {
      speakWord({ auto: false });
      if (state.session && state.session.phase === "typing") setTimeout(focusInput, 0);
    });

    el.btnCheck.addEventListener("click", handlePracticePrimary);
    el.btnUnknown.addEventListener("click", () => {
      const session = state.session;
      if (!session) return;
      if (session.mode === "placement") submitPlacementUnknown();
      else revealPracticeAnswer();
    });
    el.btnClue.addEventListener("click", () => {
      if (!state.session) return;
      if (!el.clueBox.hidden) speakClue();
      else revealClue({ play: true });
      if (state.session && state.session.phase === "typing") setTimeout(focusInput, 0);
    });
    el.btnClueReplay.addEventListener("click", () => {
      speakClue();
      if (state.session && state.session.phase === "typing") setTimeout(focusInput, 0);
    });
    el.btnHint.addEventListener("click", useHint);

    el.input.addEventListener("input", onTypeInput);
    el.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        handlePracticePrimary();
      } else if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        speakWord({ auto: false });
      }
    });

    el.boardWrap.addEventListener("click", (event) => {
      if (!state.session || state.session.phase !== "typing") return;
      if (event.target.closest("button, a, input")) return;
      focusInput();
    });

    window.addEventListener("keydown", (event) => {
      if (!el.modal.hidden) {
        if (event.key === "Escape") closeResetModal();
        return;
      }
      if (state.view !== "practice" || !state.session) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target === el.input) return;
      const session = state.session;

      if (event.key === "Enter" && !isInteractive(event.target)) {
        event.preventDefault();
        handlePracticePrimary();
        return;
      }
      if ((event.key === " " || event.code === "Space") && !isInteractive(event.target)) {
        event.preventDefault();
        speakWord({ auto: false });
        return;
      }
      if (session.phase !== "typing" || isInteractive(event.target)) return;

      if (/^[a-zA-Z]$/.test(event.key)) {
        event.preventDefault();
        appendTypedKey(event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        try {
          el.input.focus({ preventScroll: true });
        } catch {
          el.input.focus();
        }
        el.input.value = el.input.value.slice(0, -1);
        applyTypedValue(el.input.value, { animateNew: false });
      }
    });

    if (typeof ResizeObserver === "function") {
      let frame = null;
      const observer = new ResizeObserver(() => {
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (state.view !== "practice" || !state.session || !state.session.current) return;
          renderTiles(el.input.value, { animate: false });
        });
      });
      observer.observe(el.tilesZone);
    }
  }

  // ------------------------------------------------------------------ summary
  function setPracticeMoreEnabled(enabled) {
    el.btnPracticeMore.disabled = !enabled;
    el.btnPracticeMore.innerHTML = enabled
      ? `Practice more ${icon("arrow-right")}`
      : "All caught up";
  }

  function updateSummaryNext(overview) {
    const summary = state.summary;
    if (!summary || state.view !== "summary" || !overview || overview.grade !== summary.grade) return;
    const plan = overview.plan;
    if (plan.total > 0) {
      const parts = [];
      if (plan.due > 0) parts.push(`${plan.due} ${pluralize(plan.due, "review")}`);
      if (plan.new > 0) parts.push(`${plan.new} new`);
      el.summaryNext.textContent = `${plan.total} more ${pluralize(plan.total, "word")} ready whenever you want ${pluralize(plan.total, "it", "them")} — ${parts.join(" + ")}.`;
      setPracticeMoreEnabled(true);
    } else if (overview.nextDueAt) {
      el.summaryNext.textContent = `You’re all caught up in ${GRADE_TITLES[summary.grade]}. The next review is ${relativeFuture(overview.nextDueAt)}.`;
      setPracticeMoreEnabled(false);
    } else {
      el.summaryNext.textContent = `You’re all caught up — every word in ${GRADE_TITLES[summary.grade]} is mastered. Amazing!`;
      setPracticeMoreEnabled(false);
    }
  }

  function renderSummary() {
    const summary = state.summary;
    if (!summary) {
      history.replaceState(null, "", "#home");
      showView("home");
      return;
    }
    const { total, firstTry } = summary;
    const ratio = total ? firstTry / total : 0;
    let title = "Brilliant spelling!";
    if (total > 0 && firstTry === total) title = "Perfect round!";
    else if (ratio < 0.5) title = "Great effort — it’s sticking!";
    el.summaryTitle.textContent = title;
    el.summarySub.textContent = `You practiced ${total} ${pluralize(total, "word")} from ${GRADE_TITLES[summary.grade]}.`;
    el.sumFirstTry.textContent = `${firstTry} / ${total}`;
    el.sumPoints.textContent = summary.score.toLocaleString();
    el.sumAccuracy.textContent = `${summary.accuracy}%`;
    el.sumTime.textContent = formatTime(summary.timeMs);

    el.summaryWords.innerHTML = summary.results
      .map((item) => {
        const tip = item.firstTry ? "First try" : "Needed help";
        return `<span class="result-pill${item.firstTry ? "" : " is-retry"}" title="${tip}">${esc(displayWord(item.word.display))}</span>`;
      })
      .join("");

    el.summaryNext.textContent = "Checking what’s next…";
    setPracticeMoreEnabled(true);
  }

  function practiceAgain() {
    if (el.btnPracticeMore.disabled) return;
    unlockAudio();
    history.replaceState(null, "", "#practice");
    startSession(state.summary ? state.summary.grade : state.grade);
  }

  // ------------------------------------------------------------------ words shelf
  function syncWordsControls() {
    const words = state.words;
    for (const button of $$("#words-grade-tabs button")) {
      const active = Number(button.dataset.grade) === state.grade;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    for (const button of $$("#words-status-chips button")) {
      const active = button.dataset.status === words.status;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  function initWordsView() {
    const words = state.words;
    if (words.grade !== state.grade) {
      words.grade = state.grade;
      words.status = "all";
      words.query = "";
      words.offset = 0;
      words.items = [];
      words.total = 0;
      words.hasMore = false;
      el.wordsSearch.value = "";
    }
    words.initialized = true;
    syncWordsControls();
    loadWords(true);
  }

  async function loadWords(reset) {
    const words = state.words;
    const seq = ++words.seq;
    const grade = state.grade;
    words.grade = grade;
    if (reset) {
      words.offset = 0;
      words.items = [];
      words.total = 0;
      words.hasMore = false;
      words.loading = true;
      words.loadingMore = false;
      renderWords();
    } else {
      words.loadingMore = true;
      renderWords();
    }
    try {
      const data = await requireBackend().words({
        grade,
        status: words.status,
        q: words.query,
        offset: words.offset,
        limit: WORDS_PAGE,
      });
      if (seq !== words.seq) return;
      words.total = data.total;
      words.items = reset ? data.items : words.items.concat(data.items);
      words.offset = words.items.length;
      words.hasMore = words.items.length < data.total;
      words.loading = false;
      words.loadingMore = false;
      renderWords();
    } catch (error) {
      if (seq !== words.seq) return;
      words.loading = false;
      words.loadingMore = false;
      words.hasMore = false;
      if (reset) {
        words.items = [];
        words.total = 0;
      }
      renderWords();
      showToast(`Couldn’t load the word shelf: ${error.message}`, "error");
    }
  }

  function wordCardHtml(item) {
    const dueNow = item.status === "learning" && item.dueAt && item.dueAt <= Date.now();
    const statusText = item.status === "mastered"
      ? "Mastered"
      : item.status === "learning"
        ? (dueNow ? "Ready to review" : "Learning")
        : item.status === "placed"
          ? "Placed out"
          : "New";
    const shown = displayWord(item.display);
    return `<article class="word-card status-${item.status}" data-word-id="${esc(item.id)}">
      <div class="word-card-top">
        <span class="word-week">Week ${item.week}</span>
        <button class="mini-say" type="button" data-say-word="${esc(item.id)}" aria-label="Hear the word ${esc(shown)}" title="Hear it">${icon("speaker")}</button>
      </div>
      <div class="word-card-word">${esc(shown)}</div>
      <div class="word-card-foot"><span class="status-dot"></span><span>${statusText}</span><span class="word-pts">${item.points} pts</span></div>
    </article>`;
  }

  function renderWords() {
    const words = state.words;
    syncWordsControls();

    if (words.loading) {
      el.wordsCount.textContent = "Loading words…";
      el.wordsEmpty.hidden = true;
      el.wordsMore.hidden = true;
      el.wordsGrid.hidden = false;
      el.wordsGrid.innerHTML = Array.from({ length: 8 }, () => '<div class="word-card is-skeleton" aria-hidden="true"></div>').join("");
      return;
    }

    if (!words.items.length) {
      el.wordsGrid.innerHTML = "";
      el.wordsGrid.hidden = true;
      el.wordsEmpty.hidden = false;
      el.wordsEmptyText.textContent = words.query
        ? `No words match “${words.query}”. Try another spelling or clear the filters.`
        : "No words match these filters yet. Try a different grade or filter.";
      el.wordsCount.textContent = "No words found";
      el.wordsMore.hidden = true;
      return;
    }

    el.wordsGrid.hidden = false;
    el.wordsEmpty.hidden = true;
    el.wordsCount.textContent = words.query
      ? `${words.total} ${pluralize(words.total, "match", "matches")} for “${words.query}”`
      : `Showing ${words.items.length} of ${words.total.toLocaleString()} ${pluralize(words.total, "word")}`;
    el.wordsGrid.innerHTML = words.items.map(wordCardHtml).join("");
    el.wordsMore.hidden = !words.hasMore;
    el.wordsMore.disabled = Boolean(words.loadingMore);
    el.wordsMore.textContent = words.loadingMore
      ? "Loading…"
      : `Show more words (${(words.total - words.items.length).toLocaleString()} left)`;
  }

  async function playPreview(button, wordId) {
    if (button.classList.contains("is-loading")) return;
    const word = state.backend ? state.backend.getWord(wordId) : null;
    try {
      await speakWithFallback(word ? word.display : wordId, audioUrlForWord(wordId), { kind: "preview", btn: button });
    } catch (error) {
      if (error && error.name === "AbortError") return;
      showToast(`Couldn’t play that word: ${audioErrorMessage(error)}`, "error");
    }
  }

  function resetWordsForGrade(grade) {
    const words = state.words;
    saveGrade(grade);
    words.grade = state.grade;
    words.status = "all";
    words.query = "";
    words.offset = 0;
    words.items = [];
    words.total = 0;
    words.hasMore = false;
    el.wordsSearch.value = "";
    syncWordsControls();
    loadWords(true);
    refreshOverview({ silent: true });
  }

  function bindWordsEvents() {
    el.wordsGradeTabs.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-grade]");
      if (!button) return;
      const grade = clampGrade(Number(button.dataset.grade));
      if (grade === state.grade) return;
      resetWordsForGrade(grade);
    });

    el.wordsStatusChips.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-status]");
      if (!button) return;
      const status = button.dataset.status;
      if (status === state.words.status) return;
      state.words.status = status;
      loadWords(true);
    });

    el.wordsSearch.addEventListener("input", () => {
      clearTimeout(state.words.searchTimer);
      state.words.searchTimer = setTimeout(() => {
        const query = el.wordsSearch.value.trim();
        if (query === state.words.query) return;
        state.words.query = query;
        loadWords(true);
      }, 220);
    });

    el.wordsGrid.addEventListener("click", (event) => {
      const button = event.target.closest("[data-say-word]");
      if (button) playPreview(button, button.dataset.sayWord);
    });

    el.wordsMore.addEventListener("click", () => {
      if (!state.words.loadingMore && state.words.hasMore) loadWords(false);
    });

    el.btnWordsClear.addEventListener("click", () => {
      state.words.status = "all";
      state.words.query = "";
      el.wordsSearch.value = "";
      loadWords(true);
    });
  }

  // ------------------------------------------------------------------ progress
  function renderProgress(overview) {
    if (!overview) return;
    setText("p-streak", String(overview.streak));
    setText("p-streak-sub", overview.streak > 0 ? "Keep it going today" : "Practice today to start one");
    setText("p-mastered", overview.totals.mastered.toLocaleString());
    setText("p-mastered-of", ` / ${overview.totals.words.toLocaleString()}`);
    setText(
      "p-mastered-sub",
      `${overview.totals.learning.toLocaleString()} learning · ${overview.totals.placed.toLocaleString()} placed · ${overview.totals.new.toLocaleString()} still new`,
    );
    setText("p-accuracy", overview.accuracy === null ? "—" : `${Math.round(overview.accuracy)}%`);
    setText(
      "p-accuracy-sub",
      overview.totalAttempts > 0
        ? `${overview.totalCorrect.toLocaleString()} of ${overview.totalAttempts.toLocaleString()} answers correct`
        : "after your first answer",
    );
    setText("p-answers", overview.totalAttempts.toLocaleString());
    setText("p-answers-sub", `${overview.totalCorrect.toLocaleString()} correct so far`);

    el.progressGrades.innerHTML = overview.grades
      .map((item) => {
        const total = Math.max(1, item.words);
        const masteredPct = (item.mastered / total) * 100;
        const learningPct = (item.learning / total) * 100;
        const placedPct = ((item.placed || 0) / total) * 100;
        const newPct = (item.new / total) * 100;
        return `<div class="grade-progress-row">
          <div class="grade-progress-head">
            <span class="grade-badge small">${item.grade}</span>
            <h3>${GRADE_TITLES[item.grade]}</h3>
            <span class="gp-total">${item.mastered.toLocaleString()} of ${item.words.toLocaleString()} mastered</span>
          </div>
          <div class="stacked-bar" aria-hidden="true">
            <span class="seg-mastered" style="width:${masteredPct}%"></span>
            <span class="seg-learning" style="width:${learningPct}%"></span>
            <span class="seg-placed" style="width:${placedPct}%"></span>
            <span class="seg-new" style="width:${newPct}%"></span>
          </div>
          <div class="grade-progress-meta">
            <span><i class="legend-dot mastered"></i>${item.mastered.toLocaleString()} mastered</span>
            <span><i class="legend-dot learning"></i>${item.learning.toLocaleString()} learning</span>
            ${item.placed > 0 ? `<span><i class="legend-dot placed"></i>${item.placed.toLocaleString()} placed</span>` : ""}
            <span><i class="legend-dot new"></i>${item.new.toLocaleString()} new</span>
            <span class="due-meta">${item.due > 0 ? `${item.due} due now` : "Nothing due"}</span>
          </div>
        </div>`;
      })
      .join("");

    const activity = overview.activity || [];
    const maxCorrect = Math.max(1, ...activity.map((day) => day.correct));
    const today = todayLocal();
    el.activityChart.innerHTML = activity
      .map((day) => {
        const date = new Date(`${day.date}T12:00:00`);
        const initial = date.toLocaleDateString("en-US", { weekday: "narrow" });
        const isToday = day.date === today;
        const height = day.correct > 0 ? Math.max(6, Math.round((day.correct / maxCorrect) * 118)) : 4;
        const classes = ["activity-col"];
        if (isToday) classes.push("is-today");
        if (!day.correct) classes.push("is-empty");
        const title = `${date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}: ${day.correct} ${pluralize(day.correct, "word")} right, ${day.attempts} ${pluralize(day.attempts, "answer")}`;
        return `<div class="${classes.join(" ")}" title="${esc(title)}">
          <div class="activity-bar-wrap">
            <span class="activity-count">${day.correct > 0 ? day.correct : ""}</span>
            <span class="activity-bar${day.correct ? "" : " is-zero"}" style="height:${height}px"></span>
          </div>
          <span class="activity-day">${initial}</span>
        </div>`;
      })
      .join("");

    const totalCorrect = activity.reduce((sum, day) => sum + day.correct, 0);
    const activeDays = activity.filter((day) => day.attempts > 0).length;
    el.activitySummary.textContent = activeDays
      ? `${totalCorrect.toLocaleString()} ${pluralize(totalCorrect, "word")} right across ${activeDays} active ${pluralize(activeDays, "day")} in the last 14 days.`
      : "No answers yet — your first session starts the chart.";
    el.activityChart.setAttribute(
      "aria-label",
      activeDays
        ? `Bar chart: ${totalCorrect} correct answers across ${activeDays} of the last 14 days.`
        : "Bar chart: no activity in the last 14 days.",
    );
  }

  // ------------------------------------------------------------------ reset modal
  let lastFocusedBeforeModal = null;

  function openResetModal() {
    lastFocusedBeforeModal = document.activeElement;
    el.modal.hidden = false;
    el.btnResetCancel.focus();
  }

  function closeResetModal() {
    if (el.modal.hidden) return;
    el.modal.hidden = true;
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {
      lastFocusedBeforeModal.focus();
    }
  }

  async function confirmReset() {
    el.btnResetConfirm.disabled = true;
    el.btnResetCancel.disabled = true;
    el.btnResetConfirm.textContent = "Resetting…";
    try {
      await requireBackend().reset();
      closeResetModal();
      state.overview = null;
      state.summary = null;
      state.session = null;
      state.words.initialized = false;
      state.words.items = [];
      state.words.total = 0;
      state.words.hasMore = false;
      state.words.query = "";
      state.words.status = "all";
      if (state.view === "progress") {
        const overview = await refreshOverview({ silent: true });
        if (overview) renderProgress(overview);
      } else {
        refreshOverview({ silent: true });
      }
      showToast("Progress reset. Fresh start!");
    } catch (error) {
      showToast(`Couldn’t reset progress: ${error.message}`, "error");
    } finally {
      el.btnResetConfirm.disabled = false;
      el.btnResetCancel.disabled = false;
      el.btnResetConfirm.textContent = "Reset everything";
    }
  }

  // ------------------------------------------------------------------ backup / restore
  async function exportBackup() {
    try {
      const data = await requireBackend().exportProgress();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `spellbright-backup-${todayLocal()}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast("Backup downloaded.");
    } catch (error) {
      showToast(`Couldn’t download a backup: ${error.message}`, "error");
    }
  }

  async function importBackupFile(file) {
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("That backup file is too large.");
      let payload;
      try {
        payload = JSON.parse(await file.text());
      } catch {
        throw new Error("That file is not valid JSON.");
      }
      const confirmed = window.confirm("Replace all Spellbright progress in this browser with this backup?");
      if (!confirmed) return;
      const result = await requireBackend().importProgress(payload);
      if (result.placement && result.placement.startGrade) saveGrade(result.placement.startGrade);
      state.overview = null;
      state.summary = null;
      state.session = null;
      state.words.initialized = false;
      state.words.items = [];
      state.words.total = 0;
      state.words.hasMore = false;
      state.words.query = "";
      state.words.status = "all";
      el.wordsSearch.value = "";
      if (state.view === "progress") {
        const overview = await refreshOverview({ silent: true });
        if (overview) renderProgress(overview);
      } else {
        refreshOverview({ silent: true });
      }
      showToast(`Backup restored: ${result.progressCount} words, ${result.attemptCount} answers.`);
    } catch (error) {
      showToast(`Couldn’t restore the backup: ${error.message}`, "error");
    } finally {
      el.importFile.value = "";
    }
  }

  function bindProgressEvents() {
    el.btnResetOpen.addEventListener("click", openResetModal);
    el.btnResetCancel.addEventListener("click", closeResetModal);
    el.btnResetConfirm.addEventListener("click", confirmReset);
    el.btnExportBackup.addEventListener("click", exportBackup);
    el.btnImportBackup.addEventListener("click", () => el.importFile.click());
    el.importFile.addEventListener("change", () => {
      const file = el.importFile.files && el.importFile.files[0];
      importBackupFile(file);
    });
    el.modal.addEventListener("click", (event) => {
      if (event.target === el.modal) closeResetModal();
    });
  }

  // ------------------------------------------------------------------ boot
  function bindStaticEvents() {
    bindSoundToggle();
    bindHomeEvents();
    bindPracticeEvents();
    bindWordsEvents();
    bindProgressEvents();
    el.btnPracticeMore.addEventListener("click", practiceAgain);
    el.btnSummaryHome.addEventListener("click", () => {
      if (state.summary) state.summary = null;
    });
    window.addEventListener("hashchange", handleRoute);
  }

  async function boot() {
    applySoundButton();
    bindStaticEvents();
    if (!location.hash) history.replaceState(null, "", "#home");
    try {
      await initAudio();
      state.backend = await createLocalBackend({
        store: new IdbStore(),
        wordbankUrl: "./wordbank.json",
      });
      state.storageReady = true;
      if (navigator.storage && typeof navigator.storage.persist === "function") {
        navigator.storage.persist().catch(() => {});
      }
      await handleRoute();
    } catch (error) {
      state.health = { tts: { mode: "none" } };
      renderVoiceStatus();
      el.btnStart.disabled = true;
      el.heroPlanNote.textContent = `Couldn’t open browser storage: ${error.message}`;
      showToast(error.message, "error");
      console.error(error);
    }
  }

  boot();
