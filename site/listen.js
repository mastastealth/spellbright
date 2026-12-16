(() => {
  "use strict";

  const STORAGE_GRADE = "spellbright-listen-grade";
  const STORAGE_FLAGS = "spellbright-word-audit-flags-v1";

  const el = {
    grades: document.getElementById("listen-grades"),
    source: document.getElementById("grade-source"),
    progress: document.getElementById("listen-progress"),
    progressFill: document.getElementById("listen-progress-fill"),
    week: document.getElementById("listen-week"),
    word: document.getElementById("listen-word"),
    status: document.getElementById("listen-status"),
    btnBack: document.getElementById("btn-back"),
    btnPlay: document.getElementById("btn-play"),
    btnNext: document.getElementById("btn-next"),
    btnReplay: document.getElementById("btn-replay"),
    btnFlag: document.getElementById("btn-flag"),
    gap: document.getElementById("gap-select"),
    alert: document.getElementById("audio-alert"),
    flagsSub: document.getElementById("flags-sub"),
    flagList: document.getElementById("flag-list"),
    btnCopyFlags: document.getElementById("btn-copy-flags"),
    btnClearFlags: document.getElementById("btn-clear-flags"),
  };

  const audio = new Audio();
  audio.preload = "auto";

  const state = {
    words: [],
    grade: 2,
    index: 0,
    playing: false,
    ended: false,
    gapMs: 600,
    gapTimer: null,
    extension: "ogg",
    manifest: null,
    flags: {},
    loaded: false,
  };

  function clampGrade(grade) {
    return Number.isInteger(grade) && grade >= 1 && grade <= 5 ? grade : 2;
  }

  function gradeWords(grade) {
    return state.words
      .filter((word) => word.grade === grade)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  }

  function currentList() {
    return gradeWords(state.grade);
  }

  function currentWord() {
    return currentList()[state.index] || null;
  }

  function wordUrl(word) {
    return `./audio/words/${encodeURIComponent(word.id)}.${state.extension}`;
  }

  function loadFlags() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_FLAGS) || "{}");
      state.flags = raw && typeof raw === "object" ? raw : {};
    } catch {
      state.flags = {};
    }
  }

  function saveFlags() {
    try {
      localStorage.setItem(STORAGE_FLAGS, JSON.stringify(state.flags));
    } catch {
      /* localStorage can be blocked; flags still work for this visit. */
    }
  }

  function voiceInfo(grade) {
    const voices = state.manifest && state.manifest.wordVoices;
    const fallback = {
      voice: (state.manifest && state.manifest.voice) || "Hadley",
      model: (state.manifest && state.manifest.model) || "gradium/phonon-31m-en",
    };
    const entry =
      (voices && voices.grades && voices.grades[String(grade)]) ||
      (voices && voices.default) ||
      fallback;
    const model = entry.model || fallback.model;
    const voice = entry.voice || fallback.voice;
    let label = "Bundled";
    if (/kokoro/i.test(model)) label = "Kokoro-82M";
    else if (/phonon/i.test(model)) label = "Phonon 31M";
    return { model, voice, label };
  }

  function clearGap() {
    if (state.gapTimer) {
      clearTimeout(state.gapTimer);
      state.gapTimer = null;
    }
  }

  function showAlert(message) {
    if (!message) {
      el.alert.hidden = true;
      el.alert.textContent = "";
      return;
    }
    el.alert.hidden = false;
    el.alert.textContent = message;
  }

  function updatePlayButton() {
    el.btnPlay.textContent = state.playing ? "Pause" : "Play";
    el.btnPlay.setAttribute("aria-label", state.playing ? "Pause" : "Play");
  }

  function updateFlagButton() {
    const word = currentWord();
    const flagged = Boolean(word && state.flags[word.id]);
    el.btnFlag.classList.toggle("is-flagged", flagged);
    el.btnFlag.setAttribute("aria-pressed", String(flagged));
    el.btnFlag.textContent = flagged ? "Flagged (sounds off)" : "Flag this word";
  }

  function renderFlags() {
    const flagged = currentList().filter((word) => state.flags[word.id]);
    el.flagsSub.textContent = flagged.length
      ? `${flagged.length} flagged in Grade ${state.grade}. Click a flag to jump to it.`
      : `No flags in Grade ${state.grade} yet.`;
    el.flagList.textContent = "";
    for (const word of flagged) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "flag-item-btn";
      const label = document.createElement("span");
      label.textContent = word.display || word.word;
      const id = document.createElement("span");
      id.className = "flag-id";
      id.textContent = word.id;
      button.append(label, id);
      button.addEventListener("click", () => {
        const index = currentList().findIndex((entry) => entry.id === word.id);
        if (index < 0) return;
        state.index = index;
        state.ended = false;
        clearGap();
        renderCurrent(true);
        startPlayback();
      });
      item.append(button);
      el.flagList.append(item);
    }
    el.btnCopyFlags.disabled = flagged.length === 0;
    el.btnClearFlags.disabled = flagged.length === 0;
  }

  function renderGradeButtons() {
    el.grades.textContent = "";
    for (const grade of [1, 2, 3, 4, 5]) {
      const count = gradeWords(grade).length;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "listen-grade-btn";
      button.dataset.grade = String(grade);
      button.setAttribute("aria-pressed", String(grade === state.grade));
      button.classList.toggle("is-active", grade === state.grade);
      button.textContent = `Grade ${grade}`;
      const countLabel = document.createElement("span");
      countLabel.textContent = String(count);
      button.append(countLabel);
      button.addEventListener("click", () => selectGrade(grade));
      el.grades.append(button);
    }
  }

  function renderSource() {
    const info = voiceInfo(state.grade);
    el.source.textContent = `Grade ${state.grade} · ${info.label} · ${info.voice}`;
  }

  function updateProgress() {
    const list = currentList();
    const total = list.length;
    el.progress.textContent = total ? `${state.index + 1} / ${total}` : "0 / 0";
    el.progressFill.style.width = total ? `${((state.index + 1) / total) * 100}%` : "0%";
  }

  function setStageWord(word, animate) {
    if (!word) {
      el.word.textContent = "—";
      el.week.textContent = "—";
      return;
    }
    el.word.textContent = word.display || word.word;
    el.week.textContent = `Grade ${word.grade} · Week ${word.week} · ${word.id}`;
    if (animate) {
      el.word.classList.remove("is-flash");
      // Force a reflow so repeated fast navigation restarts the flash.
      void el.word.offsetWidth;
      el.word.classList.add("is-flash");
    }
  }

  function renderCurrent(animateWord) {
    const list = currentList();
    if (list.length === 0) {
      state.index = 0;
      setStageWord(null, false);
      el.status.textContent = `No words found for Grade ${state.grade}.`;
      updateProgress();
      return;
    }
    state.index = Math.max(0, Math.min(state.index, list.length - 1));
    const word = list[state.index];
    setStageWord(word, animateWord);
    updateProgress();
    renderSource();
    updateFlagButton();
    renderFlags();
    updatePlayButton();
    el.btnBack.disabled = state.index === 0;
    el.btnNext.disabled = state.index >= list.length - 1;
    if (!state.playing) {
      if (state.ended) {
        el.status.textContent =
          state.index >= list.length - 1
            ? "End of this grade — press Play to replay the last word."
            : "Paused — press Play to continue with the next word.";
      } else {
        el.status.textContent = `Ready · word ${state.index + 1} of ${list.length}`;
      }
    }
  }

  function loadCurrentAudio() {
    const word = currentWord();
    if (!word) return false;
    clearGap();
    state.ended = false;
    audio.pause();
    audio.src = wordUrl(word);
    audio.dataset.wordId = word.id;
    try {
      audio.currentTime = 0;
    } catch {
      /* some browsers throw before metadata loads */
    }
    audio.load();
    return true;
  }

  function playCurrentFromStart() {
    const word = currentWord();
    if (!word) return;
    clearGap();
    showAlert("");
    if (audio.dataset.wordId !== word.id || !audio.src) {
      audio.src = wordUrl(word);
      audio.dataset.wordId = word.id;
      audio.load();
    }
    state.ended = false;
    audio.currentTime = 0;
    const promise = audio.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch((error) => {
        state.playing = false;
        updatePlayButton();
        el.status.textContent = "Couldn’t play this clip.";
        showAlert(`Audio could not play: ${error.message || "unknown error"}. Try another browser or check the clip URL.`);
      });
    }
  }

  function startPlayback() {
    if (currentList().length === 0) return;
    state.playing = true;
    if (state.ended) {
      const list = currentList();
      if (state.index < list.length - 1) {
        state.index += 1;
        state.ended = false;
        renderCurrent(true);
        loadCurrentAudio();
      }
    }
    updatePlayButton();
    el.status.textContent = "Playing…";
    const word = currentWord();
    if (!word) return;
    if (state.ended) {
      playCurrentFromStart();
      return;
    }
    if (audio.dataset.wordId !== word.id || !audio.src) {
      loadCurrentAudio();
    }
    const promise = audio.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch((error) => {
        state.playing = false;
        updatePlayButton();
        el.status.textContent = "Couldn’t play this clip.";
        showAlert(`Audio could not play: ${error.message || "unknown error"}.`);
      });
    }
  }

  function pausePlayback() {
    state.playing = false;
    clearGap();
    audio.pause();
    updatePlayButton();
    el.status.textContent = state.ended ? "Paused before the next word." : "Paused";
  }

  function togglePlay() {
    if (state.playing) pausePlayback();
    else startPlayback();
  }

  function moveTo(index, { autoplay = state.playing } = {}) {
    const list = currentList();
    if (list.length === 0) return;
    const next = Math.max(0, Math.min(index, list.length - 1));
    clearGap();
    audio.pause();
    const wasPlaying = autoplay;
    state.index = next;
    state.ended = false;
    state.playing = false;
    renderCurrent(true);
    loadCurrentAudio();
    if (wasPlaying) startPlayback();
    else {
      updatePlayButton();
      el.status.textContent = `Ready · word ${state.index + 1} of ${list.length}`;
    }
  }

  function goNext() {
    moveTo(state.index + 1, { autoplay: state.playing });
  }

  function goBack() {
    moveTo(state.index - 1, { autoplay: state.playing });
  }

  function replayCurrent() {
    if (!currentWord()) return;
    state.playing = true;
    updatePlayButton();
    playCurrentFromStart();
  }

  function toggleFlagCurrent() {
    const word = currentWord();
    if (!word) return;
    if (state.flags[word.id]) delete state.flags[word.id];
    else state.flags[word.id] = true;
    saveFlags();
    updateFlagButton();
    renderFlags();
  }

  function selectGrade(grade) {
    const next = clampGrade(grade);
    clearGap();
    audio.pause();
    state.playing = false;
    state.ended = false;
    state.grade = next;
    state.index = 0;
    try {
      localStorage.setItem(STORAGE_GRADE, String(next));
    } catch {
      /* ignore blocked storage */
    }
    renderGradeButtons();
    renderCurrent(true);
    loadCurrentAudio();
    el.status.textContent = `Ready · word 1 of ${currentList().length}`;
  }

  async function copyFlags() {
    const flagged = currentList().filter((word) => state.flags[word.id]);
    if (flagged.length === 0) return;
    const text = flagged.map((word) => word.display || word.word).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      const oldText = el.btnCopyFlags.textContent;
      el.btnCopyFlags.textContent = "Copied!";
      setTimeout(() => {
        el.btnCopyFlags.textContent = oldText;
      }, 1400);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      try {
        document.execCommand("copy");
        el.btnCopyFlags.textContent = "Copied!";
        setTimeout(() => {
          el.btnCopyFlags.textContent = "Copy flagged list";
        }, 1400);
      } catch {
        showAlert("Copy failed — select the flagged words manually.");
      }
      area.remove();
    }
  }

  audio.addEventListener("playing", () => {
    el.status.textContent = "Playing…";
  });

  audio.addEventListener("pause", () => {
    if (!state.ended && state.playing) {
      el.status.textContent = "Paused";
    }
  });

  audio.addEventListener("ended", () => {
    state.ended = true;
    const list = currentList();
    if (!state.playing) {
      updatePlayButton();
      el.status.textContent = "Paused";
      return;
    }
    if (state.index >= list.length - 1) {
      state.playing = false;
      updatePlayButton();
      el.status.textContent = "End of this grade — press Play to replay the last word.";
      return;
    }
    el.status.textContent = `Next word in ${(state.gapMs / 1000).toFixed(1)} s…`;
    clearGap();
    state.gapTimer = setTimeout(() => {
      state.gapTimer = null;
      if (!state.playing) return;
      state.index += 1;
      state.ended = false;
      renderCurrent(true);
      loadCurrentAudio();
      playCurrentFromStart();
    }, state.gapMs);
  });

  audio.addEventListener("error", () => {
    if (!audio.src) return;
    state.playing = false;
    updatePlayButton();
    const word = currentWord();
    el.status.textContent = "Couldn’t load this clip.";
    showAlert(
      `Couldn’t load ${word ? `the clip for “${word.display || word.word}”` : "this clip"}. Check your connection and try again.`,
    );
  });

  el.btnPlay.addEventListener("click", togglePlay);
  el.btnBack.addEventListener("click", goBack);
  el.btnNext.addEventListener("click", goNext);
  el.btnReplay.addEventListener("click", replayCurrent);
  el.btnFlag.addEventListener("click", toggleFlagCurrent);
  el.gap.addEventListener("change", () => {
    state.gapMs = Number(el.gap.value) || 600;
  });
  el.btnCopyFlags.addEventListener("click", copyFlags);
  el.btnClearFlags.addEventListener("click", () => {
    for (const word of currentList()) delete state.flags[word.id];
    saveFlags();
    updateFlagButton();
    renderFlags();
  });

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target && target.closest && target.closest("input, textarea, select, a")) return;
    if (event.key === " " || event.code === "Space") {
      // Let a focused button activate normally instead of double-toggling.
      if (target && target.closest && target.closest("button")) return;
      event.preventDefault();
      togglePlay();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      goBack();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      goNext();
    } else if (event.key.toLowerCase() === "r") {
      event.preventDefault();
      replayCurrent();
    } else if (event.key.toLowerCase() === "f") {
      event.preventDefault();
      toggleFlagCurrent();
    }
  });

  async function init() {
    loadFlags();
    try {
      const [bankResponse, manifestResponse] = await Promise.all([
        fetch("./wordbank.json", { cache: "no-cache" }),
        fetch("./audio/manifest.json", { cache: "no-cache" }),
      ]);
      if (!bankResponse.ok) throw new Error(`word bank HTTP ${bankResponse.status}`);
      if (!manifestResponse.ok) throw new Error(`audio manifest HTTP ${manifestResponse.status}`);
      const bank = await bankResponse.json();
      state.manifest = await manifestResponse.json();
      state.words = Array.isArray(bank.words) ? bank.words : [];
      state.extension = state.manifest.extension || (state.manifest.format === "mp3" ? "mp3" : "ogg");
      const params = new URLSearchParams(location.search);
      const requestedGrade = Number(params.get("grade") || localStorage.getItem(STORAGE_GRADE));
      state.grade = clampGrade(requestedGrade);
      state.gapMs = Number(el.gap.value) || 600;
      state.loaded = true;
      renderGradeButtons();
      renderCurrent(true);
      loadCurrentAudio();
      el.status.textContent = `Ready · word 1 of ${currentList().length}`;
    } catch (error) {
      el.status.textContent = "Couldn’t load the word bank or audio manifest.";
      showAlert(`Failed to load review data: ${error.message || "unknown error"}.`);
    }
  }

  init();
})();
