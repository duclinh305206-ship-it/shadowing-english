(function () {
  const DATA = window.SHADOWING_DATA;
  const STORAGE_KEY = "shadowing_english_clone_v1";

  const defaultState = {
    theme: "light",
    lang: "vi",
    accent: "en-US",
    isLoggedIn: true,
    userName: "Học viên Demo",
    xp: 2450,
    streak: 7,
    currentView: "vocabulary",
    vocabList: JSON.parse(JSON.stringify(DATA.DEFAULT_VOCABULARY)),
    sentencesList: JSON.parse(JSON.stringify(DATA.DEFAULT_SENTENCES)),
    customLessons: [],
    activeLessonId: DATA.VIDEO_LESSONS[0].id,
    activeSentenceIdx: 0,
    lessonMode: "shadowing",
    vocabFilter: { search: "", status: "all", level: "all", topic: "all" },
    practiceFilter: { search: "", level: "all", topic: "all", channel: "all" },
    flashcardState: { deckFilter: "all", index: 0, flipped: false, reviewedCount: 0 }
  };

  let state = loadState();
  let isPlayingLesson = false;
  let playerViewMode = "video";
  let popoverTargetWord = null;
  let popoverContext = null;
  let popoverFetchPromise = null;
  const quickDictCache = {};
  let ytPlayer = null;
  let ytPlayerReady = false;
  let ytSyncTimer = null;
  let ytPlaybackRate = 1.0;
  let isLoopingSentence = false;
  let segmentStopEnd = null;
  let pendingAutoFetchTranscript = null;
  let reviewState = {
    stage: "preview",
    deckFilter: "all",
    batchOffset: 0,
    words: [],
    mode: "meaning",
    qIdx: 0,
    score: 0,
    totalQ: 0,
    rainTimer: null
  };
  const recordedClips = {};
  let activeRec = {
    key: null,
    mediaRecorder: null,
    stream: null,
    chunks: [],
    timerId: null,
    startTime: 0,
    audioCtx: null,
    rafId: null,
    speechRec: null,
    recognizedText: "",
    speechFrames: 0,
    totalFrames: 0,
    errorMsg: ""
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(defaultState));
      const parsed = JSON.parse(raw);
      const cleanCustom = (parsed.customLessons || []).filter(
        (l) => !(l.transcript && l.transcript[0] && l.transcript[0].en === "Welcome to your custom YouTube Shadowing lesson!")
      );
      return {
        ...JSON.parse(JSON.stringify(defaultState)),
        ...parsed,
        customLessons: cleanCustom,
        vocabFilter: { ...defaultState.vocabFilter, ...(parsed.vocabFilter || {}) },
        practiceFilter: { ...defaultState.practiceFilter, ...(parsed.practiceFilter || {}) },
        flashcardState: { ...defaultState.flashcardState, ...(parsed.flashcardState || {}) }
      };
    } catch (e) {
      return JSON.parse(JSON.stringify(defaultState));
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // Ignore storage quota errors
    }
    updateHeaderBadges();
  }

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg) {
    const container = document.getElementById("toastContainer");
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.textContent = msg;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 2800);
  }

  function addXP(points) {
    state.xp += points;
    saveState();
  }

  // =====================================================
  // TEXT-TO-SPEECH (US / UK ACCENT)
  // =====================================================
  function speakText(text, rate = 1.0, onEnd = null) {
    if (!("speechSynthesis" in window)) {
      showToast("Trình duyệt không hỗ trợ đọc âm thanh TTS.");
      if (onEnd) onEnd();
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = state.accent;
    utter.rate = rate;

    const voices = window.speechSynthesis.getVoices();
    const exactVoice = voices.find((v) => v.lang === state.accent);
    const fallbackVoice = voices.find((v) => v.lang && v.lang.startsWith("en"));
    if (exactVoice) utter.voice = exactVoice;
    else if (fallbackVoice) utter.voice = fallbackVoice;

    if (onEnd) utter.onend = onEnd;
    window.speechSynthesis.speak(utter);
  }

  function getAllLessons() {
    return [...state.customLessons, ...DATA.VIDEO_LESSONS];
  }

  // =====================================================
  // THEME, LANGUAGE, ACCENT & AUTH HEADER SYNC
  // =====================================================
  function applyTheme() {
    document.documentElement.classList.toggle("dark", state.theme === "dark");
  }

  function applyLanguageLabels() {
    const dict = DATA.I18N[state.lang] || DATA.I18N.vi;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (dict[key]) el.textContent = dict[key];
    });
    document.getElementById("langBadge").textContent = state.lang.toUpperCase();
  }

  const US_FLAG_SVG = `<span class="flag-badge"><svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#fff"/><path d="M0 0h24v2.3H0zm0 4.6h24v2.3H0zm0 4.6h24v2.3H0zm0 4.5h24V16H0z" fill="#dc2626"/><rect width="11" height="9.2" fill="#1d4ed8"/><circle cx="3" cy="2.5" r=".8" fill="#fff"/><circle cx="6" cy="2.5" r=".8" fill="#fff"/><circle cx="8.5" cy="2.5" r=".8" fill="#fff"/><circle cx="4.5" cy="4.8" r=".8" fill="#fff"/><circle cx="7.5" cy="4.8" r=".8" fill="#fff"/><circle cx="3" cy="7" r=".8" fill="#fff"/><circle cx="6" cy="7" r=".8" fill="#fff"/><circle cx="8.5" cy="7" r=".8" fill="#fff"/></svg></span>`;
  const GB_FLAG_SVG = `<span class="flag-badge"><svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#1e3a8a"/><path d="M0 0l24 16M24 0L0 16" stroke="#fff" stroke-width="3"/><path d="M0 0l24 16M24 0L0 16" stroke="#dc2626" stroke-width="1.4"/><path d="M12 0v16M0 8h24" stroke="#fff" stroke-width="4.5"/><path d="M12 0v16M0 8h24" stroke="#dc2626" stroke-width="2.5"/></svg></span>`;

  function applyAccentUI() {
    const isUS = state.accent === "en-US";
    document.getElementById("accentFlag").innerHTML = isUS ? US_FLAG_SVG : GB_FLAG_SVG;
    document.getElementById("accentLabel").textContent = isUS ? "US" : "GB";
    document.querySelectorAll(".rail-accent-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.accent === state.accent);
    });
  }

  function renderAuthArea() {
    const authArea = document.getElementById("authArea");
    if (state.isLoggedIn) {
      authArea.innerHTML = `
        <button id="userMenuBtn" class="user-chip" title="Nhấn để chuyển sang chế độ Khách (chưa đăng nhập)">
          <span class="user-avatar">HV</span>
          <span class="hide-mobile">${esc(state.userName)}</span>
        </button>
      `;
      document.getElementById("userMenuBtn").addEventListener("click", () => {
        state.isLoggedIn = false;
        saveState();
        renderAuthArea();
        renderCurrentView();
        showToast("Đã chuyển sang chế độ Khách (chưa đăng nhập).");
      });
    } else {
      authArea.innerHTML = `
        <button id="loginDemoBtn" class="mo-btn btn-sm">Đăng nhập</button>
      `;
      document.getElementById("loginDemoBtn").addEventListener("click", () => {
        state.isLoggedIn = true;
        saveState();
        renderAuthArea();
        renderCurrentView();
        showToast("Đăng nhập tài khoản học viên thành công!");
      });
    }
  }

  function updateHeaderBadges() {
    document.getElementById("vocabCountBadge").textContent = state.vocabList.length;
    document.getElementById("sentenceCountBadge").textContent = state.sentencesList.length;
    document.getElementById("headerStreakCount").textContent = `${state.streak} ngày`;
  }

  function stopReviewRain() {
    if (reviewState.rainTimer) {
      clearInterval(reviewState.rainTimer);
      reviewState.rainTimer = null;
    }
  }

  function setActiveNav(viewName) {
    stopActiveRecording(false);
    stopReviewRain();
    if (viewName !== "lesson") destroyYtPlayer();
    state.currentView = viewName;
    document.querySelectorAll(".rail-item[data-nav]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.nav === viewName);
    });
    saveState();
    renderCurrentView();
    closeMobileSidebar();
    document.getElementById("scrollPane")?.scrollTo({ top: 0, behavior: "smooth" });
  }

  // =====================================================
  // VOICE RECORDER ENGINE (MediaRecorder + A/B Compare)
  // =====================================================
  function formatRecTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  }

  function stopActiveRecording(saveResult = true) {
    if (activeRec.timerId) {
      clearInterval(activeRec.timerId);
      activeRec.timerId = null;
    }
    if (activeRec.rafId) {
      cancelAnimationFrame(activeRec.rafId);
      activeRec.rafId = null;
    }
    if (activeRec.audioCtx) {
      try { activeRec.audioCtx.close(); } catch (e) {}
      activeRec.audioCtx = null;
    }
    if (activeRec.speechRec) {
      try { activeRec.speechRec.stop(); } catch (e) {}
      activeRec.speechRec = null;
    }
    const mr = activeRec.mediaRecorder;
    if (!saveResult && mr && mr.state !== "inactive") {
      mr.onstop = null;
      try { mr.stop(); } catch (e) {}
    } else if (mr && mr.state !== "inactive") {
      try { mr.stop(); } catch (e) {}
    }
    if (activeRec.stream) {
      activeRec.stream.getTracks().forEach((t) => t.stop());
      activeRec.stream = null;
    }
    if (!saveResult) {
      activeRec.key = null;
      activeRec.mediaRecorder = null;
      activeRec.chunks = [];
    }
  }

  function levenshteinStr(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
    return dp[m][n];
  }

  function formatIpaWithHighlight(ipaStr, status) {
    if (!ipaStr) return "";
    if (status === "good" || status === "mid") {
      return esc(ipaStr);
    }
    // For "bad" words, highlight vowel/ending clusters with wavy red underline like the reference UI
    if (ipaStr.length <= 2) {
      return `<span class="pa-bad-phoneme">${esc(ipaStr)}</span>`;
    }
    const midStart = 1;
    const midEnd = Math.max(2, ipaStr.length - 1);
    return (
      esc(ipaStr.slice(0, midStart)) +
      `<span class="pa-bad-phoneme">${esc(ipaStr.slice(midStart, midEnd))}</span>` +
      esc(ipaStr.slice(midEnd))
    );
  }

  async function analyzeRecordedPronunciation(targetSentence, spokenText, durationSec, activeRatio) {
    let ipaWords = [];
    try {
      const resp = await fetch(`/api/sentence-ipa?text=${encodeURIComponent(targetSentence)}`);
      const d = await resp.json();
      if (d && d.ok && Array.isArray(d.words)) ipaWords = d.words;
    } catch (e) {}

    if (!ipaWords.length) {
      ipaWords = (targetSentence || "")
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => ({
          word: w,
          clean: w.toLowerCase().replace(/[^a-z0-9']/g, ""),
          ipa: w.toLowerCase().replace(/[^a-z0-9']/g, "")
        }));
    }

    const spokenTokens = (spokenText || "")
      .toLowerCase()
      .replace(/[^a-z0-9'\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);

    const hasSpeechText = spokenTokens.length > 0;
    const expectedDur = Math.max(1.2, ipaWords.length * 0.42);
    const durRatio = Math.min(1.4, Math.max(0.15, (durationSec || 0.5) / expectedDur));

    let passedCount = 0;
    let totalAccuracySum = 0;
    let matchedCount = 0;

    // Track consumed spoken tokens with simple forward window matching
    let cursor = 0;
    const wordResults = ipaWords.map((item) => {
      const target = item.clean;
      if (!target) {
        passedCount++;
        totalAccuracySum += 100;
        matchedCount++;
        return { ...item, status: "good", score: 100 };
      }

      if (hasSpeechText) {
        let bestScore = 0;
        let bestIdx = -1;
        for (let k = Math.max(0, cursor - 1); k < Math.min(spokenTokens.length, cursor + 4); k++) {
          const cand = spokenTokens[k];
          const maxLen = Math.max(target.length, cand.length, 1);
          const sim = 1 - levenshteinStr(target, cand) / maxLen;
          if (sim > bestScore) {
            bestScore = sim;
            bestIdx = k;
          }
        }
        if (bestIdx !== -1 && bestScore >= 0.5) {
          cursor = bestIdx + 1;
        }
        const pct = Math.round(bestScore * 100);
        let status = "bad";
        if (pct >= 85) {
          status = "good";
          passedCount++;
          matchedCount++;
        } else if (pct >= 55) {
          status = "mid";
          matchedCount++;
        }
        totalAccuracySum += pct;
        return { ...item, status, score: pct };
      } else {
        // Fallback when browser SpeechRecognition isn't available: combine voice energy + duration
        const base = activeRatio > 0.08 ? Math.min(92, Math.round(62 + activeRatio * 35 + Math.min(1, durRatio) * 15)) : 35;
        const penalty = target.length >= 6 || /(th|rl|tr|st|ed|ing)$/i.test(target) ? 18 : target.length >= 4 ? 8 : 0;
        const pct = Math.max(25, Math.min(98, base - penalty));
        let status = "bad";
        if (pct >= 78) {
          status = "good";
          passedCount++;
          matchedCount++;
        } else if (pct >= 58) {
          status = "mid";
          matchedCount++;
        }
        totalAccuracySum += pct;
        return { ...item, status, score: pct };
      }
    });

    const totalWords = Math.max(1, ipaWords.length);
    const accuracy = Math.round(totalAccuracySum / totalWords);
    const completeness = hasSpeechText
      ? Math.min(100, Math.round((matchedCount / totalWords) * 100))
      : Math.min(100, Math.round(Math.min(1, durRatio) * (activeRatio > 0.08 ? 100 : 40)));
    const fluencyBase = hasSpeechText
      ? Math.round(70 + Math.min(30, activeRatio * 45) - Math.abs(1 - durRatio) * 20)
      : Math.round(55 + Math.min(40, activeRatio * 50) - Math.abs(1 - durRatio) * 15);
    const fluency = Math.max(20, Math.min(100, fluencyBase));

    return {
      accuracy,
      fluency,
      completeness,
      passedCount,
      totalWords: ipaWords.length,
      words: wordResults
    };
  }

  function renderPhonemeAnalysisHTML(analysis) {
    if (!analysis) {
      return `
        <div class="phoneme-analysis-card">
          <div class="pa-header">
            <span class="pa-title">📊 Phân tích từng âm</span>
            <span class="pa-passed-count">⏳ Đang phân tích...</span>
          </div>
        </div>
      `;
    }

    const scoreClass = (v) => (v >= 80 ? "pa-good" : v >= 60 ? "pa-mid" : "pa-bad");
    return `
      <div class="phoneme-analysis-card">
        <div class="pa-header">
          <span class="pa-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#6366f1" stroke-width="2.2" stroke-linecap="round"><path d="M4 12v3M8 7v10M12 4v16M16 9v6M20 11v2"/></svg>
            Phân tích từng âm
          </span>
          <span class="pa-passed-count">${analysis.passedCount}/${analysis.totalWords} từ đạt</span>
        </div>

        <div class="pa-metrics-grid">
          <div class="pa-metric-box">
            <div class="pa-metric-label">CHÍNH XÁC</div>
            <div class="pa-metric-val ${scoreClass(analysis.accuracy)}">${analysis.accuracy}</div>
          </div>
          <div class="pa-metric-box">
            <div class="pa-metric-label">TRÔI CHẢY</div>
            <div class="pa-metric-val ${scoreClass(analysis.fluency)}">${analysis.fluency}</div>
          </div>
          <div class="pa-metric-box">
            <div class="pa-metric-label">ĐẦY ĐỦ</div>
            <div class="pa-metric-val ${scoreClass(analysis.completeness)}">${analysis.completeness}</div>
          </div>
        </div>

        <div class="pa-words-wrap">
          ${analysis.words
            .map(
              (w) => `
            <span class="pa-word-col" data-speak-word="${esc(w.clean || w.word)}" title="Nhấn để nghe phát âm chuẩn từ '${esc(w.word)}'">
              <span class="pa-word-text pa-${w.status}">${esc(w.word)}</span>
              <span class="pa-word-ipa pa-${w.status}">${formatIpaWithHighlight(w.ipa, w.status)}</span>
            </span>
          `
            )
            .join("")}
        </div>

        <div class="pa-legend">
          Xanh = rõ, vàng = chưa rõ, đỏ (gạch chân lượn sóng) = âm cần sửa.
        </div>
      </div>
    `;
  }

  function renderRecorderInnerHTML(clipKey, targetSentence) {
    const isThisRecording = activeRec.key === clipKey && activeRec.mediaRecorder && activeRec.mediaRecorder.state === "recording";
    const clip = recordedClips[clipKey];
    const safeKey = esc(clipKey);

    return `
      <div class="recorder-header">
        <div>
          <strong style="font-size:0.94rem">🎙️ Ghi âm giọng nói của bạn</strong>
          <div style="font-size:0.78rem; color:var(--text-muted)">Thu âm khi đọc câu này để nghe lại và so sánh với giọng mẫu</div>
        </div>
        <div style="display:flex; gap:8px; align-items:center">
          ${
            isThisRecording
              ? `<button class="rec-btn-stop rec-stop-trigger" data-rec-key="${safeKey}" type="button">⏹ Dừng ghi âm</button>`
              : `<button class="rec-btn-start rec-start-trigger" data-rec-key="${safeKey}" type="button">${clip ? "🔴 Ghi lại mới" : "🔴 Bắt đầu ghi âm"}</button>`
          }
        </div>
      </div>

      ${
        isThisRecording
          ? `<div class="rec-live-bar">
              <span class="rec-pulse-dot"></span>
              <span>Đang ghi âm</span>
              <span class="rec-timer-label">00:00</span>
              <div class="rec-meter-track"><div class="rec-meter-fill"></div></div>
            </div>`
          : ""
      }

      ${
        activeRec.errorMsg && activeRec.key === clipKey
          ? `<div class="rec-error-msg">${esc(activeRec.errorMsg)}</div>`
          : ""
      }

      ${
        clip && !isThisRecording
          ? `<div class="rec-playback-panel">
              <audio class="rec-audio-el" controls src="${esc(clip.url)}"></audio>
              <div class="rec-playback-actions">
                <button class="mo-btn btn-sm rec-compare-btn" data-rec-key="${safeKey}" data-sentence="${esc(targetSentence)}" type="button">🔁 So sánh: Mẫu → Giọng bạn</button>
                <a class="btn-outline" href="${esc(clip.url)}" download="shadowing-recording.webm" style="padding:6px 12px; font-size:0.82rem">⬇️ Tải file</a>
                <button class="btn-ghost rec-clear-btn" data-rec-key="${safeKey}" style="padding:6px 10px; font-size:0.82rem" type="button">🗑️ Xóa</button>
              </div>
            </div>
            ${renderPhonemeAnalysisHTML(clip.analysis)}`
          : ""
      }
    `;
  }

  function renderRecorderBoxHTML(clipKey, targetSentence) {
    return `<div class="recorder-box" data-rec-box="${esc(clipKey)}" data-rec-sentence="${esc(targetSentence)}">${renderRecorderInnerHTML(clipKey, targetSentence)}</div>`;
  }

  function refreshRecorderBox(boxEl) {
    if (!boxEl) return;
    const clipKey = boxEl.dataset.recBox;
    const sentence = boxEl.dataset.recSentence;
    boxEl.innerHTML = renderRecorderInnerHTML(clipKey, sentence);
    bindRecorderBoxEvents(boxEl);
  }

  function bindRecorderBoxEvents(boxEl) {
    if (!boxEl) return;
    const clipKey = boxEl.dataset.recBox;
    const sentence = boxEl.dataset.recSentence;

    const startBtn = boxEl.querySelector(".rec-start-trigger");
    if (startBtn) {
      startBtn.addEventListener("click", async () => {
        stopActiveRecording(false);
        activeRec.errorMsg = "";
        activeRec.key = clipKey;

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
          activeRec.errorMsg = "⚠️ Trình duyệt của bạn chưa hỗ trợ ghi âm MediaRecorder. Hãy dùng Chrome, Edge hoặc Firefox mới nhất.";
          refreshRecorderBox(boxEl);
          return;
        }

        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
          const mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

          activeRec.stream = stream;
          activeRec.mediaRecorder = mr;
          activeRec.chunks = [];
          activeRec.startTime = Date.now();
          activeRec.recognizedText = "";
          activeRec.speechFrames = 0;
          activeRec.totalFrames = 0;

          // Run SpeechRecognition in parallel if supported for real word-by-word pronunciation check
          const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
          if (SpeechRec) {
            try {
              const sr = new SpeechRec();
              sr.lang = state.accent || "en-US";
              sr.continuous = true;
              sr.interimResults = true;
              sr.onresult = (ev) => {
                let txt = "";
                for (let i = 0; i < ev.results.length; i++) {
                  txt += " " + ev.results[i][0].transcript;
                }
                activeRec.recognizedText = txt.trim();
              };
              sr.onerror = () => {};
              sr.start();
              activeRec.speechRec = sr;
            } catch (e) {}
          }

          mr.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) activeRec.chunks.push(ev.data);
          };

          mr.onstop = () => {
            const blob = new Blob(activeRec.chunks, { type: mr.mimeType || "audio/webm" });
            const durSec = Math.max(0.4, (Date.now() - activeRec.startTime) / 1000);
            const spokenSnap = activeRec.recognizedText || "";
            const activeRatio = activeRec.totalFrames > 0 ? activeRec.speechFrames / activeRec.totalFrames : 0.4;

            if (recordedClips[clipKey]?.url) {
              try { URL.revokeObjectURL(recordedClips[clipKey].url); } catch (e) {}
            }
            recordedClips[clipKey] = {
              url: URL.createObjectURL(blob),
              blob,
              durationSec: Math.round(durSec),
              analysis: null
            };
            activeRec.key = null;
            activeRec.mediaRecorder = null;
            activeRec.chunks = [];
            addXP(10);
            refreshRecorderBox(boxEl);
            showToast("Đã lưu bản ghi âm của bạn! (+10 XP)");

            analyzeRecordedPronunciation(sentence, spokenSnap, durSec, activeRatio).then((analysis) => {
              if (!recordedClips[clipKey]) return;
              recordedClips[clipKey].analysis = analysis;
              const liveBox = document.querySelector(`.recorder-box[data-rec-box="${CSS.escape(clipKey)}"]`);
              if (liveBox) refreshRecorderBox(liveBox);
            });
          };

          mr.start(120);
          refreshRecorderBox(boxEl);

          // Live elapsed timer
          activeRec.timerId = setInterval(() => {
            const lbl = boxEl.querySelector(".rec-timer-label");
            if (lbl) lbl.textContent = formatRecTime((Date.now() - activeRec.startTime) / 1000);
          }, 250);

          // Live volume meter via Web Audio AnalyserNode
          try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
              const ctx = new AudioCtx();
              const src = ctx.createMediaStreamSource(stream);
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 64;
              src.connect(analyser);
              activeRec.audioCtx = ctx;
              const dataArr = new Uint8Array(analyser.frequencyBinCount);
              const updateMeter = () => {
                if (!activeRec.mediaRecorder || activeRec.mediaRecorder.state !== "recording") return;
                analyser.getByteFrequencyData(dataArr);
                const avg = dataArr.reduce((a, b) => a + b, 0) / dataArr.length;
                activeRec.totalFrames++;
                if (avg > 10) activeRec.speechFrames++;
                const fill = boxEl.querySelector(".rec-meter-fill");
                if (fill) fill.style.width = `${Math.min(100, Math.max(8, Math.round(avg * 1.6)))}%`;
                activeRec.rafId = requestAnimationFrame(updateMeter);
              };
              activeRec.rafId = requestAnimationFrame(updateMeter);
            }
          } catch (e) {}
        } catch (err) {
          activeRec.errorMsg = "⚠️ Không thể truy cập Micro. Hãy kiểm tra thiết bị thu âm hoặc cấp quyền Micro trên trình duyệt.";
          activeRec.mediaRecorder = null;
          refreshRecorderBox(boxEl);
        }
      });
    }

    const stopBtn = boxEl.querySelector(".rec-stop-trigger");
    if (stopBtn) {
      stopBtn.addEventListener("click", () => {
        stopActiveRecording(true);
      });
    }

    const compareBtn = boxEl.querySelector(".rec-compare-btn");
    if (compareBtn) {
      compareBtn.addEventListener("click", () => {
        const audioEl = boxEl.querySelector(".rec-audio-el");
        if (!audioEl) return;
        showToast("🔊 Đang phát câu mẫu → tiếp theo sẽ phát giọng của bạn...");
        speakText(sentence, 0.95, () => {
          setTimeout(() => {
            audioEl.currentTime = 0;
            audioEl.play().catch(() => {});
          }, 350);
        });
      });
    }

    const clearBtn = boxEl.querySelector(".rec-clear-btn");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        if (recordedClips[clipKey]?.url) {
          try { URL.revokeObjectURL(recordedClips[clipKey].url); } catch (e) {}
        }
        delete recordedClips[clipKey];
        refreshRecorderBox(boxEl);
      });
    }

    boxEl.querySelectorAll(".pa-word-col").forEach((col) => {
      col.addEventListener("click", () => {
        const w = col.dataset.speakWord;
        if (w) speakText(w, 0.85);
      });
    });
  }

  function bindAllRecorders(rootEl) {
    rootEl.querySelectorAll(".recorder-box").forEach((box) => bindRecorderBoxEvents(box));
  }

  // =====================================================
  // VIEW 1: MY VOCABULARY (/vi/training/vocabulary)
  // =====================================================
  function renderVocabularyView(container) {
    document.title = "My Vocabulary – ShadowingEnglish";

    if (!state.isLoggedIn) {
      container.innerHTML = `
        <div class="breadcrumb">
          <button data-goto="home">Home</button> › <span>Luyện tập</span> › <strong>Từ vựng của tôi</strong>
        </div>
        <div class="login-gate-card">
          <div class="login-gate-icon">📖</div>
          <h2>Vui lòng đăng nhập để xem từ vựng</h2>
          <p class="page-subtitle" style="margin: 8px 0 22px">
            Lưu từ khi luyện tập và ôn lại tại đây. (Chế độ mô phỏng màn hình khi chưa đăng nhập)
          </p>
          <button id="gateLoginBtn" class="mo-btn">Đăng nhập ngay (Tài khoản Demo)</button>
        </div>
      `;
      container.querySelector("[data-goto='home']").addEventListener("click", () => setActiveNav("home"));
      document.getElementById("gateLoginBtn").addEventListener("click", () => {
        state.isLoggedIn = true;
        saveState();
        renderAuthArea();
        renderCurrentView();
        showToast("Đã đăng nhập! Đang hiển thị sổ từ vựng của bạn.");
      });
      return;
    }

    const total = state.vocabList.length;
    const mastered = state.vocabList.filter((w) => w.status === "mastered").length;
    const learning = state.vocabList.filter((w) => w.status === "learning").length;
    const newWords = state.vocabList.filter((w) => w.status === "new").length;

    const { search, status, level, topic } = state.vocabFilter;
    const filtered = state.vocabList.filter((item) => {
      const q = search.trim().toLowerCase();
      const matchSearch =
        !q ||
        item.word.toLowerCase().includes(q) ||
        item.meaning.toLowerCase().includes(q) ||
        (item.example || "").toLowerCase().includes(q);
      const matchStatus = status === "all" || item.status === status;
      const matchLevel = level === "all" || item.level === level;
      const matchTopic = topic === "all" || item.topic === topic;
      return matchSearch && matchStatus && matchLevel && matchTopic;
    });

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Home</button> › <button data-goto="practice">Luyện tập</button> › <strong>Từ vựng của tôi</strong>
      </div>

      <div class="page-header-row">
        <div>
          <h1 class="page-title"><span class="sun-highlight">Từ vựng của tôi</span></h1>
          <p class="page-subtitle">Lưu từ khi luyện Shadowing, nghe phát âm chuẩn ${state.accent === "en-US" ? "Anh-Mỹ (US)" : "Anh-Anh (GB)"} và ôn tập bằng Flashcard.</p>
        </div>
        <div class="header-actions">
          <button id="startReviewFromVocab" class="mo-btn" style="background:linear-gradient(135deg,#7c3aed,#4f46e5)">🎯 Ôn luyện ngay</button>
          <button id="startFlashcardFromVocab" class="mo-btn-sun">⚡ Flashcard</button>
          <button id="openAddVocabBtn" class="mo-btn">+ Thêm từ mới</button>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">Tổng số từ đã lưu</div>
          <div class="stat-value">${total}</div>
          <div class="stat-sub">Đồng bộ tự động trên trình duyệt</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đã thuộc lòng</div>
          <div class="stat-value" style="color: var(--success)">${mastered}</div>
          <div class="stat-sub">${total ? Math.round((mastered / total) * 100) : 0}% hoàn thành</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đang ôn tập</div>
          <div class="stat-value" style="color: var(--warning)">${learning}</div>
          <div class="stat-sub">Cần lặp lại theo chu kỳ</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Từ mới chưa thuộc</div>
          <div class="stat-value" style="color: var(--error)">${newWords}</div>
          <div class="stat-sub">Ưu tiên đưa vào Flashcard</div>
        </div>
      </div>

      <div class="filter-toolbar">
        <div class="filter-top-row">
          <div class="search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input id="vocabSearchInput" type="text" value="${esc(search)}" placeholder="Tìm từ tiếng Anh, nghĩa tiếng Việt hoặc ví dụ..." />
          </div>
          <select id="vocabLevelSelect" class="select-pill">
            <option value="all" ${level === "all" ? "selected" : ""}>Tất cả cấp độ (A1–C2)</option>
            <option value="A1" ${level === "A1" ? "selected" : ""}>A1 - Sơ cấp</option>
            <option value="A2" ${level === "A2" ? "selected" : ""}>A2 - Cơ bản</option>
            <option value="B1" ${level === "B1" ? "selected" : ""}>B1 - Trung cấp</option>
            <option value="B2" ${level === "B2" ? "selected" : ""}>B2 - Trung cao cấp</option>
            <option value="C1" ${level === "C1" ? "selected" : ""}>C1 - Cao cấp</option>
          </select>
          <select id="vocabTopicSelect" class="select-pill">
            <option value="all" ${topic === "all" ? "selected" : ""}>Tất cả chủ đề</option>
            <option value="Daily Conversation" ${topic === "Daily Conversation" ? "selected" : ""}>Daily Conversation</option>
            <option value="IELTS Prep" ${topic === "IELTS Prep" ? "selected" : ""}>IELTS Prep</option>
            <option value="Business English" ${topic === "Business English" ? "selected" : ""}>Business English</option>
            <option value="TOEIC" ${topic === "TOEIC" ? "selected" : ""}>TOEIC</option>
            <option value="Travel" ${topic === "Travel" ? "selected" : ""}>Travel</option>
          </select>
        </div>

        <div class="filter-pills-row">
          ${[
            { id: "all", label: `Tất cả (${total})` },
            { id: "new", label: `Chưa thuộc (${newWords})` },
            { id: "learning", label: `Đang học (${learning})` },
            { id: "mastered", label: `Đã thuộc (${mastered})` }
          ]
            .map(
              (p) =>
                `<button class="filter-pill vocab-status-pill ${status === p.id ? "active" : ""}" data-status="${p.id}">${p.label}</button>`
            )
            .join("")}
        </div>
      </div>

      ${
        filtered.length === 0
          ? `<div class="login-gate-card" style="margin:24px auto">
              <div class="login-gate-icon">🔍</div>
              <h3>${total === 0 ? "Chưa có từ vựng nào" : "Không tìm thấy từ vựng phù hợp với bộ lọc"}</h3>
              <p class="page-subtitle">${total === 0 ? "Hãy nhấn vào bất kỳ từ nào khi xem video để lưu, hoặc nhấn '+ Thêm từ mới'." : `Bạn đang có ${total} từ đã lưu nhưng đang bị ẩn bởi bộ lọc hiện tại.`}</p>
              ${total > 0 ? `<div style="display:flex; gap:10px; justify-content:center; margin-top:12px"><button id="clearVocabFilterBtn" class="mo-btn">↺ Hiện tất cả ${total} từ</button></div>` : ""}
            </div>`
          : `<div class="vocab-grid">
              ${filtered.map((item) => renderVocabCardHTML(item)).join("")}
            </div>`
      }
    `;

    // Bind events
    container.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => setActiveNav(b.dataset.goto))
    );
    document.getElementById("openAddVocabBtn").addEventListener("click", () => openVocabModal());
    document.getElementById("startReviewFromVocab").addEventListener("click", () => {
      reviewState.stage = "preview";
      setActiveNav("review");
    });
    document.getElementById("startFlashcardFromVocab").addEventListener("click", () => setActiveNav("flashcards"));

    document.getElementById("vocabSearchInput").addEventListener("input", (e) => {
      state.vocabFilter.search = e.target.value;
      saveState();
      renderVocabularyView(container);
      const inp = document.getElementById("vocabSearchInput");
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    });

    document.getElementById("vocabLevelSelect").addEventListener("change", (e) => {
      state.vocabFilter.level = e.target.value;
      saveState();
      renderVocabularyView(container);
    });

    document.getElementById("vocabTopicSelect").addEventListener("change", (e) => {
      state.vocabFilter.topic = e.target.value;
      saveState();
      renderVocabularyView(container);
    });

    container.querySelectorAll(".vocab-status-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        state.vocabFilter.status = pill.dataset.status;
        saveState();
        renderVocabularyView(container);
      });
    });

    document.getElementById("clearVocabFilterBtn")?.addEventListener("click", () => {
      state.vocabFilter = { search: "", status: "all", level: "all", topic: "all" };
      saveState();
      renderVocabularyView(container);
    });

    container.querySelectorAll(".speak-word-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rate = parseFloat(btn.dataset.rate || "1.0");
        speakText(btn.dataset.text, rate);
      });
    });

    container.querySelectorAll(".vocab-status-select").forEach((sel) => {
      sel.addEventListener("change", () => {
        const item = state.vocabList.find((w) => w.id === sel.dataset.id);
        if (item) {
          item.status = sel.value;
          if (sel.value === "mastered") addXP(15);
          saveState();
          renderVocabularyView(container);
          showToast(`Đã cập nhật trạng thái từ "${item.word}"`);
        }
      });
    });

    container.querySelectorAll(".edit-vocab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = state.vocabList.find((w) => w.id === btn.dataset.id);
        if (item) openVocabModal(item);
      });
    });

    container.querySelectorAll(".delete-vocab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.id;
        state.vocabList = state.vocabList.filter((w) => w.id !== id);
        saveState();
        renderVocabularyView(container);
        showToast("Đã xóa từ khỏi danh sách.");
      });
    });
  }

  function renderVocabCardHTML(item) {
    const statusClass =
      item.status === "mastered" ? "status-mastered" : item.status === "learning" ? "status-learning" : "status-new";
    return `
      <article class="vocab-card">
        <div class="vocab-card-top">
          <div class="vocab-word-block">
            <div class="vocab-word-row">
              <span class="vocab-word">${esc(item.word)}</span>
              <span class="pos-tag">${esc(item.pos)}</span>
              <span class="cefr-pill level-${esc(item.level)}">${esc(item.level)}</span>
            </div>
            <div class="vocab-ipa">${esc(item.ipa || "/.../")}</div>
          </div>
          <div class="audio-controls">
            <button class="speak-btn speak-word-btn" data-text="${esc(item.word)}" data-rate="1.0" title="Nghe phát âm chuẩn">
              🔊 Nghe
            </button>
            <button class="icon-btn-sm speak-word-btn" data-text="${esc(item.word)}" data-rate="0.7" title="Nghe chậm 0.7x">
              🐢
            </button>
          </div>
        </div>

        <div class="vocab-meaning">${esc(item.meaning)}</div>

        ${
          item.example
            ? `<div class="vocab-example-box">
                <div>
                  <div class="vocab-example-en">${esc(item.example)}</div>
                  ${item.exampleVi ? `<div class="vocab-example-vi">${esc(item.exampleVi)}</div>` : ""}
                </div>
                <button class="icon-btn-sm speak-word-btn" data-text="${esc(item.example)}" data-rate="0.95" title="Nghe câu ví dụ">🔊</button>
              </div>`
            : ""
        }

        <div class="vocab-card-footer">
          <span class="topic-chip">🏷️ ${esc(item.topic)}</span>
          <div class="vocab-actions">
            <select class="status-select vocab-status-select ${statusClass}" data-id="${esc(item.id)}">
              <option value="new" ${item.status === "new" ? "selected" : ""}>🔴 Chưa thuộc</option>
              <option value="learning" ${item.status === "learning" ? "selected" : ""}>🟡 Đang học</option>
              <option value="mastered" ${item.status === "mastered" ? "selected" : ""}>🟢 Đã thuộc</option>
            </select>
            <button class="icon-btn-sm edit-vocab-btn" data-id="${esc(item.id)}" title="Chỉnh sửa">✏️</button>
            <button class="icon-btn-sm delete-vocab-btn" data-id="${esc(item.id)}" title="Xóa">🗑️</button>
          </div>
        </div>
      </article>
    `;
  }

  // =====================================================
  // VIEW 2: FLASHCARDS (/vi/training/flashcards)
  // =====================================================
  function renderFlashcardsView(container) {
    document.title = "Vocabulary Flashcards – ShadowingEnglish";

    if (!state.isLoggedIn) {
      renderVocabularyView(container);
      return;
    }

    const deckFilter = state.flashcardState.deckFilter;
    let deck = state.vocabList.filter((w) => {
      if (deckFilter === "unmastered") return w.status !== "mastered";
      if (deckFilter === "new") return w.status === "new";
      if (deckFilter === "IELTS Prep") return w.topic === "IELTS Prep";
      return true;
    });

    if (deck.length === 0) deck = state.vocabList;
    if (state.flashcardState.index >= deck.length) {
      state.flashcardState.index = 0;
    }

    const current = deck[state.flashcardState.index];
    const progressPct = deck.length ? Math.round(((state.flashcardState.index + 1) / deck.length) * 100) : 0;

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Home</button> › <button data-goto="vocabulary">Từ vựng</button> › <strong>Flashcard</strong>
      </div>

      <div class="page-header-row">
        <div>
          <h1 class="page-title">🗂️ <span class="sun-highlight">Flashcard</span> ôn tập</h1>
          <p class="page-subtitle">Nhấn vào thẻ (hoặc phím Space) để lật xem nghĩa. Đánh giá mức độ ghi nhớ của bạn.</p>
        </div>
        <div class="header-actions">
          <select id="fcDeckSelect" class="select-pill">
            <option value="all" ${deckFilter === "all" ? "selected" : ""}>Tất cả từ (${state.vocabList.length})</option>
            <option value="unmastered" ${deckFilter === "unmastered" ? "selected" : ""}>Từ chưa thuộc & đang học</option>
            <option value="new" ${deckFilter === "new" ? "selected" : ""}>Chỉ từ mới</option>
            <option value="IELTS Prep" ${deckFilter === "IELTS Prep" ? "selected" : ""}>Chủ đề IELTS Prep</option>
          </select>
        </div>
      </div>

      ${
        !current
          ? `<div class="login-gate-card"><p>Bạn chưa có từ vựng nào. Hãy thêm từ mới trước nhé!</p></div>`
          : `
        <div class="flashcard-shell">
          <div style="display:flex; justify-content:space-between; font-size:0.86rem; font-weight:800; margin-bottom:6px;">
            <span>Thẻ ${state.flashcardState.index + 1} / ${deck.length}</span>
            <span>Đã ôn phiên này: ${state.flashcardState.reviewedCount} thẻ</span>
          </div>
          <div class="flashcard-progress-bar">
            <div class="flashcard-progress-fill" style="width:${progressPct}%"></div>
          </div>

          <div class="flashcard-stage">
            <div id="fcCardInner" class="flashcard-inner ${state.flashcardState.flipped ? "flipped" : ""}">
              <div class="flashcard-face">
                <div style="display:flex; gap:8px; align-items:center;">
                  <span class="pos-tag">${esc(current.pos)}</span>
                  <span class="cefr-pill level-${esc(current.level)}">${esc(current.level)}</span>
                </div>
                <div class="fc-word">${esc(current.word)}</div>
                <div class="fc-ipa">${esc(current.ipa || "")}</div>
                <button id="fcSpeakWordBtn" class="mo-btn btn-sm" type="button">🔊 Nghe phát âm (${state.accent === "en-US" ? "US" : "GB"})</button>
                <div class="fc-hint">👆 Nhấn vào thẻ hoặc phím Space để lật xem nghĩa</div>
              </div>

              <div class="flashcard-face flashcard-back">
                <span class="topic-chip" style="margin-bottom:10px">${esc(current.topic)}</span>
                <div class="fc-meaning">${esc(current.meaning)}</div>
                ${
                  current.example
                    ? `<div class="fc-example">
                        <div style="font-weight:800; margin-bottom:4px">${esc(current.example)}</div>
                        <div style="font-size:0.86rem; color:var(--text-secondary)">${esc(current.exampleVi || "")}</div>
                        <button id="fcSpeakExBtn" class="speak-btn" style="margin-top:8px" type="button">🔊 Nghe câu ví dụ</button>
                      </div>`
                    : ""
                }
                <div class="fc-hint">Chọn mức độ ghi nhớ bên dưới để chuyển thẻ tiếp theo</div>
              </div>
            </div>
          </div>

          <div class="flashcard-controls">
            <button class="rate-btn hard" data-rate="new">
              <span>🔴 Quên rồi</span>
              <span class="rate-sub">Ôn lại ngay (Phím 1)</span>
            </button>
            <button class="rate-btn good" data-rate="learning">
              <span>🟡 Hơi phân vân</span>
              <span class="rate-sub">Đang học (Phím 2)</span>
            </button>
            <button class="rate-btn easy" data-rate="mastered">
              <span>🟢 Thuộc lòng</span>
              <span class="rate-sub">+20 XP (Phím 3)</span>
            </button>
          </div>
        </div>
      `
      }
    `;

    container.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => setActiveNav(b.dataset.goto))
    );

    const deckSel = document.getElementById("fcDeckSelect");
    if (deckSel) {
      deckSel.addEventListener("change", (e) => {
        state.flashcardState.deckFilter = e.target.value;
        state.flashcardState.index = 0;
        state.flashcardState.flipped = false;
        saveState();
        renderFlashcardsView(container);
      });
    }

    const cardInner = document.getElementById("fcCardInner");
    if (cardInner) {
      cardInner.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        state.flashcardState.flipped = !state.flashcardState.flipped;
        cardInner.classList.toggle("flipped", state.flashcardState.flipped);
      });
    }

    const speakWordBtn = document.getElementById("fcSpeakWordBtn");
    if (speakWordBtn) {
      speakWordBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        speakText(current.word, 0.95);
      });
    }

    const speakExBtn = document.getElementById("fcSpeakExBtn");
    if (speakExBtn) {
      speakExBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        speakText(current.example, 0.95);
      });
    }

    container.querySelectorAll(".rate-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        current.status = btn.dataset.rate;
        if (btn.dataset.rate === "mastered") addXP(20);
        else addXP(5);
        state.flashcardState.reviewedCount += 1;
        state.flashcardState.flipped = false;
        state.flashcardState.index = (state.flashcardState.index + 1) % deck.length;
        saveState();
        renderFlashcardsView(container);
      });
    });
  }

  // =====================================================
  // VIEW 3: SENTENCE BANK (/vi/training/sentences)
  // =====================================================
  function renderSentencesView(container) {
    document.title = "Kho câu – ShadowingEnglish";

    if (!state.isLoggedIn) {
      container.innerHTML = `
        <div class="breadcrumb">
          <button data-goto="home">Home</button> › <span>Luyện tập</span> › <strong>Kho câu</strong>
        </div>
        <div class="login-gate-card">
          <div class="login-gate-icon">🔖</div>
          <h2>Đăng nhập để xem Kho câu</h2>
          <p class="page-subtitle" style="margin:8px 0 22px">
            Lưu câu khi luyện tập rồi shadowing lại ở đây, mỗi câu kèm đoạn audio và ghi chú nối âm.
          </p>
          <button id="gateLoginSentBtn" class="mo-btn">Đăng nhập</button>
        </div>
      `;
      container.querySelector("[data-goto='home']").addEventListener("click", () => setActiveNav("home"));
      document.getElementById("gateLoginSentBtn").addEventListener("click", () => {
        state.isLoggedIn = true;
        saveState();
        renderAuthArea();
        renderCurrentView();
      });
      return;
    }

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Home</button> › <button data-goto="vocabulary">Luyện tập</button> › <strong>Kho câu</strong>
      </div>
      <div class="page-header-row">
        <div>
          <h1 class="page-title">🔖 <span class="sun-highlight">Kho câu</span> Shadowing</h1>
          <p class="page-subtitle">Luyện nhại theo từng câu kèm mẹo nối âm, nhấn trọng âm và chấm điểm bằng Micro.</p>
        </div>
        <button id="goLessonFromSent" class="mo-btn">🎬 Mở bài học để lưu thêm câu</button>
      </div>

      <div class="sentences-list">
        ${state.sentencesList
          .map(
            (s) => `
          <div class="sentence-bank-card" data-sid="${esc(s.id)}">
            <div class="sentence-meta">
              <span class="topic-chip">🎬 ${esc(s.lessonTitle)}</span>
              <span class="cefr-pill level-${esc(s.level)}">${esc(s.level)}</span>
            </div>
            <div class="sentence-en">${esc(s.en)}</div>
            <div class="sentence-vi">${esc(s.vi)}</div>
            ${s.note ? `<div class="sentence-note">💡 ${esc(s.note)}</div>` : ""}
            <div class="sentence-actions">
              <button class="speak-btn sent-play-btn" data-text="${esc(s.en)}" data-rate="1.0">🔊 Nghe chuẩn</button>
              <button class="btn-outline sent-play-btn" data-text="${esc(s.en)}" data-rate="0.72">🐢 Chậm 0.7x</button>
              <button class="mo-btn-sun btn-sm sent-mic-btn" data-id="${esc(s.id)}" data-text="${esc(s.en)}">🤖 Chấm phát âm</button>
              <button class="icon-btn-sm sent-del-btn" data-id="${esc(s.id)}" title="Xóa câu">🗑️</button>
            </div>
            <div class="mic-result-box hidden" id="micRes-${esc(s.id)}"></div>
            ${renderRecorderBoxHTML("sent:" + s.id, s.en)}
          </div>
        `
          )
          .join("")}
      </div>
    `;

    bindAllRecorders(container);

    container.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => setActiveNav(b.dataset.goto))
    );
    document.getElementById("goLessonFromSent").addEventListener("click", () => setActiveNav("practice"));

    container.querySelectorAll(".sent-play-btn").forEach((b) => {
      b.addEventListener("click", () => speakText(b.dataset.text, parseFloat(b.dataset.rate)));
    });

    container.querySelectorAll(".sent-mic-btn").forEach((b) => {
      b.addEventListener("click", () => runSpeechCheck(b.dataset.text, `micRes-${b.dataset.id}`, b));
    });

    container.querySelectorAll(".sent-del-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.sentencesList = state.sentencesList.filter((s) => s.id !== b.dataset.id);
        saveState();
        renderSentencesView(container);
        showToast("Đã xóa câu khỏi Kho câu.");
      });
    });
  }

  function runSpeechCheck(targetSentence, resultBoxId, btnEl) {
    const box = document.getElementById(resultBoxId);
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRec) {
      box.classList.remove("hidden");
      box.innerHTML = `🎙️ Trình duyệt hiện tại không bật Web Speech Recognition (hãy dùng Chrome/Edge để thu âm so sánh từng từ). Hãy nghe mẫu và tự lặp lại to thành tiếng nhé!`;
      speakText(targetSentence, 0.9);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = state.accent;
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    const origText = btnEl.innerHTML;
    btnEl.innerHTML = "🔴 Đang nghe bạn nói...";
    btnEl.disabled = true;

    rec.onresult = (e) => {
      const spoken = e.results[0][0].transcript;
      const targetWords = targetSentence.toLowerCase().replace(/[^a-z0-9\s']/g, "").split(/\s+/).filter(Boolean);
      const spokenWords = spoken.toLowerCase().replace(/[^a-z0-9\s']/g, "").split(/\s+/).filter(Boolean);
      const matches = targetWords.filter((w) => spokenWords.includes(w)).length;
      const pct = targetWords.length ? Math.round((matches / targetWords.length) * 100) : 0;

      box.classList.remove("hidden");
      box.innerHTML = `
        <div>🗣️ Bạn vừa nói: <em>"${esc(spoken)}"</em></div>
        <div style="margin-top:4px; color:${pct >= 75 ? "var(--success)" : "var(--warning)"}">
          🎯 Độ khớp từ khóa: <strong>${pct}%</strong> (${matches}/${targetWords.length} từ) ${pct >= 75 ? "— Tuyệt vời! (+15 XP)" : "— Thử nghe lại chậm 0.7x và đọc lại nhé!"}
        </div>
      `;
      if (pct >= 75) addXP(15);
    };

    rec.onerror = () => {
      box.classList.remove("hidden");
      box.textContent = "⚠️ Không thu được giọng nói (hãy kiểm tra quyền Micro trên trình duyệt).";
    };

    rec.onend = () => {
      btnEl.innerHTML = origText;
      btnEl.disabled = false;
    };

    try {
      rec.start();
    } catch (err) {
      btnEl.innerHTML = origText;
      btnEl.disabled = false;
    }
  }

  // =====================================================
  // VIEW 4: IPA PRONUNCIATION (/vi/training/ipa)
  // =====================================================
  function renderIPAView(container) {
    document.title = "Khoá Phát Âm IPA — ShadowingEnglish";

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Home</button> › <button data-goto="practice">Luyện tập</button> › <strong>Phát âm IPA</strong>
      </div>

      <div class="page-header-row">
        <div>
          <h1 class="page-title">🗣️ <span class="sun-highlight">Phát âm IPA</span></h1>
          <p class="page-subtitle">Làm chủ 44 âm tiếng Anh chuẩn bản xứ với hướng dẫn khẩu hình miệng & nghe đối chiếu từng cặp từ.</p>
        </div>
        <select class="select-pill" id="ipaExplainLang">
          <option value="vi" selected>Ngôn ngữ giải thích: Tiếng Việt</option>
          <option value="en">Explanation Language: English</option>
        </select>
      </div>

      <div class="ipa-layout">
        <aside class="ipa-roadmap-rail">
          <div class="ipa-rail-title">LỘ TRÌNH</div>
          ${DATA.IPA_CURRICULUM.map(
            (st, idx) => `
            <button class="ipa-stage-link ${idx === 0 ? "active" : ""}" data-stage="${st.stageId}">
              <span>${esc(st.stageName.split(":")[0])}</span>
              <span>${st.units.length} unit</span>
            </button>
          `
          ).join("")}
        </aside>

        <div>
          <div class="ipa-banner">
            <div>
              <strong style="font-size:1.02rem">✨ Mở khóa toàn bộ bài luyện phát âm tương tác</strong>
              <p class="page-subtitle" style="margin-top:2px">Nhấn vào bất kỳ Unit nào bên dưới để thực hành khẩu hình & nghe phát âm trực tiếp.</p>
            </div>
            <button id="ipaQuickStartBtn" class="mo-btn">Bắt đầu từ Unit 1 →</button>
          </div>

          ${DATA.IPA_CURRICULUM.map(
            (stage) => `
            <section class="ipa-stage-section" id="${stage.stageId}">
              <h2 class="ipa-stage-heading">${esc(stage.stageName)}</h2>
              <div class="ipa-units-list">
                ${stage.units
                  .map(
                    (u) => `
                  <button class="ipa-unit-card" data-unit="${u.num}">
                    <div class="ipa-unit-left">
                      <span class="ipa-unit-num">${u.num}</span>
                      <div>
                        <div class="ipa-unit-title">
                          Unit ${u.num}: ${esc(u.title)}
                          ${u.free ? `<span class="free-pill" style="margin-left:6px">Miễn phí</span>` : `<span class="meta-pill" style="margin-left:6px">Mở khóa Demo</span>`}
                        </div>
                        <div class="ipa-unit-desc">${esc(u.desc)} · ${esc(u.lessonsCount)}</div>
                      </div>
                    </div>
                    <span style="font-weight:800; color:var(--accent-primary)">→</span>
                  </button>
                `
                  )
                  .join("")}
              </div>
            </section>
          `
          ).join("")}
        </div>
      </div>
    `;

    container.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => setActiveNav(b.dataset.goto))
    );

    container.querySelectorAll(".ipa-stage-link").forEach((link) => {
      link.addEventListener("click", () => {
        container.querySelectorAll(".ipa-stage-link").forEach((l) => l.classList.remove("active"));
        link.classList.add("active");
        const target = document.getElementById(link.dataset.stage);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    const allUnits = DATA.IPA_CURRICULUM.flatMap((s) => s.units);
    document.getElementById("ipaQuickStartBtn").addEventListener("click", () => openIPAModal(allUnits[0]));
    container.querySelectorAll(".ipa-unit-card").forEach((card) => {
      card.addEventListener("click", () => {
        const u = allUnits.find((x) => String(x.num) === card.dataset.unit);
        if (u) openIPAModal(u);
      });
    });
  }

  function openIPAModal(unit) {
    document.getElementById("ipaModalBadge").textContent = `Unit ${unit.num} · ${unit.lessonsCount}`;
    document.getElementById("ipaModalTitle").textContent = unit.title;
    const body = document.getElementById("ipaModalBody");

    body.innerHTML = unit.phonemes
      .map(
        (ph) => `
      <div class="phoneme-row">
        <div class="phoneme-top">
          <span class="phoneme-symbol">${esc(ph.symbol)}</span>
          <span class="topic-chip">Mẹo đặt khẩu hình</span>
        </div>
        <p style="font-size:0.93rem; color:var(--text-secondary)">${esc(ph.tip)}</p>
        <div class="minimal-pairs">
          ${ph.pairs
            .map(
              (p) => `
            <button class="btn-outline ipa-pair-btn" data-word="${esc(p.word)}">
              🔊 <strong>${esc(p.word)}</strong>
              <span style="color:var(--accent-primary)">${esc(p.ipa)}</span>
              <span style="color:var(--text-muted)">(${esc(p.vi)})</span>
            </button>
          `
            )
            .join("")}
        </div>
      </div>
    `
      )
      .join("");

    body.querySelectorAll(".ipa-pair-btn").forEach((btn) => {
      btn.addEventListener("click", () => speakText(btn.dataset.word, 0.85));
    });

    document.getElementById("ipaModal").classList.remove("hidden");
  }

  // =====================================================
  // VIEW 5: PRACTICE / ALL VIDEOS (/vi/practice)
  // =====================================================
  function renderPracticeView(container, modeTitle = "Luyện Nói Tiếng Anh") {
    document.title = "Practice – ShadowingEnglish";
    const allLessons = getAllLessons();
    const { search, level, topic, channel } = state.practiceFilter;

    const channels = [...new Set(allLessons.map((v) => v.channel))];
    const topics = [...new Set(allLessons.map((v) => v.topic))];

    const filtered = allLessons.filter((v) => {
      const q = search.trim().toLowerCase();
      const matchQ = !q || v.title.toLowerCase().includes(q) || v.topic.toLowerCase().includes(q);
      const matchL = level === "all" || v.level === level;
      const matchT = topic === "all" || v.topic === topic;
      const matchC = channel === "all" || v.channel === channel;
      return matchQ && matchL && matchT && matchC;
    });

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Trang chủ</button> › <strong>Luyện tập</strong>
      </div>

      <div class="page-header-row">
        <div>
          <h1 class="page-title"><span class="sun-highlight">${esc(modeTitle)}</span></h1>
          <p class="page-subtitle">Chọn video theo trình độ A1–C1 hoặc dán trực tiếp link YouTube để tự tạo bài học Shadowing.</p>
        </div>
      </div>

      <div class="youtube-import-bar">
        <span style="font-size:1.3rem">🎬</span>
        <input id="ytImportInput" type="text" placeholder="Dán link YouTube (vd: https://www.youtube.com/watch?v=...) rồi nhấn Tạo bài học..." />
        <button id="ytImportBtn" class="mo-btn">▶ Tạo bài học + Phụ đề</button>
      </div>

      <div class="filter-toolbar">
        <div class="filter-top-row">
          <div class="search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input id="practiceSearchInput" type="text" value="${esc(search)}" placeholder="Tìm trong ${allLessons.length} video theo tiêu đề hoặc chủ đề..." />
          </div>
          <select id="practiceTopicSel" class="select-pill">
            <option value="all">Tất cả Topics</option>
            ${topics.map((t) => `<option value="${esc(t)}" ${topic === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
          </select>
          <select id="practiceChannelSel" class="select-pill">
            <option value="all">Tất cả Channel</option>
            ${channels.map((c) => `<option value="${esc(c)}" ${channel === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>
        </div>

        <div class="filter-pills-row">
          <button class="filter-pill prac-lvl-pill ${level === "all" ? "active" : ""}" data-lvl="all">Tất cả (${allLessons.length})</button>
          ${["A1", "A2", "B1", "B2", "C1"]
            .map((lv) => {
              const dotClass = lv.startsWith("A") ? "dot-green" : lv.startsWith("B") ? "dot-amber" : "dot-red";
              return `<button class="filter-pill prac-lvl-pill ${level === lv ? "active" : ""}" data-lvl="${lv}"><span class="dot ${dotClass}"></span> ${lv}</button>`;
            })
            .join("")}
        </div>
      </div>

      <div class="topics-grid">
        ${filtered.map((v) => renderVideoCardHTML(v)).join("")}
      </div>
    `;

    container.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => setActiveNav(b.dataset.goto))
    );

    document.getElementById("ytImportBtn").addEventListener("click", () => {
      const url = document.getElementById("ytImportInput").value.trim();
      openYouTubeCreatorModal(url);
    });

    document.getElementById("practiceSearchInput").addEventListener("input", (e) => {
      state.practiceFilter.search = e.target.value;
      saveState();
      renderPracticeView(container, modeTitle);
      const inp = document.getElementById("practiceSearchInput");
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    });

    document.getElementById("practiceTopicSel").addEventListener("change", (e) => {
      state.practiceFilter.topic = e.target.value;
      saveState();
      renderPracticeView(container, modeTitle);
    });

    document.getElementById("practiceChannelSel").addEventListener("change", (e) => {
      state.practiceFilter.channel = e.target.value;
      saveState();
      renderPracticeView(container, modeTitle);
    });

    container.querySelectorAll(".prac-lvl-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        state.practiceFilter.level = pill.dataset.lvl;
        saveState();
        renderPracticeView(container, modeTitle);
      });
    });

    container.querySelectorAll(".thumb-delete-btn").forEach((delBtn) => {
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const lid = delBtn.dataset.delLid;
        state.customLessons = state.customLessons.filter((l) => l.id !== lid);
        saveState();
        renderPracticeView(container, modeTitle);
        showToast("Đã xóa bài học tự tạo.");
      });
    });

    container.querySelectorAll(".popular-video-item").forEach((card) => {
      card.addEventListener("click", () => {
        state.activeLessonId = card.dataset.lid;
        state.activeSentenceIdx = 0;
        playerViewMode = "video";
        setActiveNav("lesson");
      });
    });
  }

  function renderVideoCardHTML(v) {
    const flag = v.accent === "en-GB" ? GB_FLAG_SVG : US_FLAG_SVG;
    const thumbImg = v.youtubeId
      ? `<img class="video-thumb-img" src="https://i.ytimg.com/vi/${esc(v.youtubeId)}/hqdefault.jpg" alt="${esc(v.title)}" loading="lazy" onerror="this.style.display='none'" /><div class="video-thumb-scrim"></div>`
      : "";
    return `
      <button class="popular-video-item" data-lid="${esc(v.id)}">
        <div class="video-thumb">
          <div class="video-thumb-art" style="background:${v.gradient}">
            ${thumbImg}
            <span class="thumb-badge-tl cefr-pill level-${esc(v.level)}">${esc(v.level)}</span>
            <span class="thumb-badge-tr">${v.isCustom ? "⭐ Tự tạo" : "🔥 " + esc(v.learners)}</span>
            <span class="thumb-badge-bl">≡ ${v.transcript.length} câu</span>
            ${v.isCustom ? `<span class="thumb-delete-btn" data-del-lid="${esc(v.id)}" title="Xóa bài học này">✕</span>` : ""}
            <div class="thumb-play-circle">▶</div>
          </div>
        </div>
        <div class="video-card-body">
          <div class="video-card-title" title="${esc(v.title)}">${esc(v.title)}</div>
          <div class="video-card-meta">
            ${flag}
            <span class="meta-pill">${esc(v.topic)}</span>
            <span style="color:var(--text-muted); font-size:0.74rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis">${esc(v.channel)}</span>
          </div>
        </div>
      </button>
    `;
  }

  function extractYouTubeId(url) {
    const match = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return match ? match[1] : null;
  }

  function parseTimestampSec(ts) {
    if (!ts) return undefined;
    const clean = ts.replace(",", ".").trim();
    const parts = clean.split(":").map((n) => parseFloat(n));
    if (parts.some((n) => Number.isNaN(n))) return undefined;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return undefined;
  }

  function parseTimestampedTranscript(raw) {
    if (!raw || !raw.trim()) return [];
    const rawLines = raw.replace(/\r\n/g, "\n").split("\n");
    const results = [];
    let pendingStart = undefined;
    let pendingEnd = undefined;

    for (let i = 0; i < rawLines.length; i++) {
      const l = rawLines[i].trim();
      if (!l || /^WEBVTT/i.test(l) || /^\d+$/.test(l)) continue;

      const srtMatch = l.match(/^(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)/);
      if (srtMatch) {
        pendingStart = parseTimestampSec(srtMatch[1]);
        pendingEnd = parseTimestampSec(srtMatch[2]);
        continue;
      }

      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(l)) {
        pendingStart = parseTimestampSec(l);
        pendingEnd = undefined;
        continue;
      }

      let lineStart = pendingStart;
      let lineEnd = pendingEnd;
      let text = l;
      const inlineTs = l.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$/);
      if (inlineTs) {
        lineStart = parseTimestampSec(inlineTs[1]);
        text = inlineTs[2];
      }

      text = text
        .replace(/\[(Music|Applause|Laughter|Sound).*?\]/gi, "")
        .replace(/<[^>]+>/g, "")
        .trim();

      if (text) {
        results.push({ en: text, start: lineStart, end: lineEnd });
        pendingStart = undefined;
        pendingEnd = undefined;
      }
    }

    // Fill missing end timestamps using next line's start
    for (let i = 0; i < results.length; i++) {
      if (results[i].start !== undefined && results[i].end === undefined) {
        results[i].end = i + 1 < results.length && results[i + 1].start !== undefined
          ? results[i + 1].start
          : results[i].start + 5;
      }
    }

    if (results.length === 1 && results[0].en.length > 110) {
      return results[0].en
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((en) => ({ en }));
    }
    return results;
  }

  function parseTranscriptText(raw) {
    return parseTimestampedTranscript(raw).map((r) => r.en);
  }

  async function autoFetchYouTubeTranscript(url) {
    const ytId = extractYouTubeId(url || "");
    const statusEl = document.getElementById("ytAutoFetchStatus");
    const fetchBtn = document.getElementById("ytAutoFetchBtn");
    if (!ytId) {
      showToast("Link YouTube chưa hợp lệ.");
      return;
    }

    if (statusEl) {
      statusEl.classList.remove("hidden");
      statusEl.style.color = "var(--accent-primary)";
      statusEl.textContent = "⏳ Đang kết nối YouTube để lấy phụ đề thật & dịch tiếng Việt...";
    }
    if (fetchBtn) {
      fetchBtn.disabled = true;
      fetchBtn.textContent = "⏳ Đang tải...";
    }

    try {
      const resp = await fetch(`/api/youtube-transcript?url=${encodeURIComponent(url)}`);
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Không thể lấy phụ đề từ video này.");
      }

      pendingAutoFetchTranscript = data.transcript || [];
      const titleField = document.getElementById("ytTitleField");
      if (titleField && !titleField.value.trim()) {
        titleField.value = data.title || "";
      }
      document.getElementById("ytEnTranscriptField").value = pendingAutoFetchTranscript
        .map((row) => `${formatRecTime(row.start || 0)} ${row.en}`)
        .join("\n");
      document.getElementById("ytViTranscriptField").value = pendingAutoFetchTranscript
        .map((row) => row.vi || "")
        .join("\n");
      updateYtParsedCount();

      if (statusEl) {
        statusEl.style.color = "var(--success)";
        statusEl.textContent = `✅ Đã lấy thành công ${pendingAutoFetchTranscript.length} câu phụ đề thật từ "${data.title}"!`;
      }
      showToast(`Đã tải ${pendingAutoFetchTranscript.length} câu phụ đề từ YouTube!`);
    } catch (err) {
      pendingAutoFetchTranscript = null;
      if (statusEl) {
        statusEl.style.color = "var(--danger)";
        statusEl.textContent = `⚠️ ${err.message} (Bạn vẫn có thể tự dán phụ đề .SRT bên dưới)`;
      }
    } finally {
      if (fetchBtn) {
        fetchBtn.disabled = false;
        fetchBtn.textContent = "⚡ Tự động lấy phụ đề";
      }
    }
  }

  function openYouTubeCreatorModal(prefillUrl = "") {
    const modal = document.getElementById("ytCreatorModal");
    const urlInput = document.getElementById("ytUrlField");
    pendingAutoFetchTranscript = null;
    urlInput.value = prefillUrl;
    document.getElementById("ytTitleField").value = "";
    document.getElementById("ytEnTranscriptField").value = "";
    document.getElementById("ytViTranscriptField").value = "";
    const statusEl = document.getElementById("ytAutoFetchStatus");
    if (statusEl) {
      statusEl.classList.add("hidden");
      statusEl.textContent = "";
    }
    updateYtPreviewUI(prefillUrl);
    updateYtParsedCount();
    modal.classList.remove("hidden");
    urlInput.focus();

    if (extractYouTubeId(prefillUrl)) {
      autoFetchYouTubeTranscript(prefillUrl);
    }
  }

  function updateYtPreviewUI(url) {
    const ytId = extractYouTubeId(url || "");
    const box = document.getElementById("ytPreviewBox");
    if (ytId) {
      document.getElementById("ytPreviewImg").src = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
      document.getElementById("ytPreviewId").textContent = `Video ID: ${ytId}`;
      box.classList.remove("hidden");
    } else {
      box.classList.add("hidden");
    }
  }

  function updateYtParsedCount() {
    const raw = document.getElementById("ytEnTranscriptField").value;
    const count = parseTranscriptText(raw).length;
    document.getElementById("ytParsedCount").textContent = `${count} câu`;
  }

  function createCustomYouTubeLesson({ url, title, level, topic, accent, enRaw, viRaw }) {
    const ytId = extractYouTubeId(url);
    if (!ytId) {
      showToast("Link YouTube chưa hợp lệ (hãy dán link dạng youtube.com/watch?v=...).");
      return;
    }

    const parsedItems = parseTimestampedTranscript(enRaw);
    const viLines = (viRaw || "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((s) => s.trim());

    let transcript;
    if (pendingAutoFetchTranscript && pendingAutoFetchTranscript.length > 0 && parsedItems.length === pendingAutoFetchTranscript.length) {
      transcript = pendingAutoFetchTranscript.map((item, i) => ({
        start: item.start,
        end: item.end,
        en: parsedItems[i].en || item.en,
        vi: viLines[i] || item.vi || "(Nhấn vào từng từ tiếng Anh phía trên để tra nghĩa nhanh)"
      }));
    } else if (parsedItems.length > 0) {
      transcript = parsedItems.map((item, i) => ({
        start: item.start,
        end: item.end,
        en: item.en,
        vi: viLines[i] || "(Nhấn vào từng từ tiếng Anh phía trên để tra nghĩa nhanh)"
      }));
    } else {
      showToast("Chưa có phụ đề. Hãy bấm '⚡ Tự động lấy phụ đề' hoặc dán file .SRT!");
      return;
    }

    pendingAutoFetchTranscript = null;

    const newLesson = {
      id: "yt-" + Date.now(),
      title: title || `YouTube Shadowing (${ytId})`,
      channel: "Tự tạo (YouTube)",
      level: level || "B1",
      accent: accent || state.accent,
      topic: topic || "Daily Conversation",
      learners: "Cá nhân",
      isCustom: true,
      gradient: "linear-gradient(135deg, #ef4444, #f97316)",
      youtubeId: ytId,
      transcript
    };
    state.customLessons.unshift(newLesson);
    state.activeLessonId = newLesson.id;
    state.activeSentenceIdx = 0;
    playerViewMode = "video";
    addXP(20);
    saveState();
    setActiveNav("lesson");
    showToast(`Đã tạo bài học "${newLesson.title}" (${transcript.length} câu)! (+20 XP)`);
  }

  // =====================================================
  // VIEW 6: SHADOWING LESSON STUDIO (2-COLUMN + YT SYNC)
  // =====================================================
  function destroyYtPlayer() {
    if (ytSyncTimer) {
      clearInterval(ytSyncTimer);
      ytSyncTimer = null;
    }
    if (ytPlayer && typeof ytPlayer.destroy === "function") {
      try { ytPlayer.destroy(); } catch (e) {}
    }
    ytPlayer = null;
    ytPlayerReady = false;
    segmentStopEnd = null;
  }

  function selectSentenceInPlace(lesson, idx, container, shouldScroll = true) {
    if (!lesson || idx < 0 || idx >= lesson.transcript.length) return;
    state.activeSentenceIdx = idx;
    const activeSent = lesson.transcript[idx];

    const counterEl = document.getElementById("sentenceCounterPill");
    if (counterEl) counterEl.textContent = `${idx + 1}/${lesson.transcript.length} câu`;

    const subEn = document.getElementById("stageSubEn");
    const subVi = document.getElementById("stageSubVi");
    if (subEn) subEn.textContent = activeSent.en;
    if (subVi) subVi.textContent = activeSent.vi;

    document.querySelectorAll(".transcript-row").forEach((r) => {
      const match = parseInt(r.dataset.sidx, 10) === idx;
      r.classList.toggle("active", match);
      if (match && shouldScroll) {
        r.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });

    // Only refresh mode workspace if not actively recording right now
    const isRecording = activeRec.mediaRecorder && activeRec.mediaRecorder.state === "recording";
    const workspace = document.getElementById("modeWorkspaceArea");
    if (workspace && !isRecording) {
      workspace.innerHTML = renderLessonModePanel(lesson, activeSent);
      bindLessonModeHandlers(activeSent);
      bindAllRecorders(container);
    }
  }

  function playSentenceAudioOrVideo(lesson, idx, rate = 1.0, stopAtEnd = true) {
    const row = lesson.transcript[idx];
    if (!row) return;
    if (lesson.youtubeId && playerViewMode === "video" && row.start !== undefined && ytPlayer && ytPlayerReady && typeof ytPlayer.seekTo === "function") {
      ytPlaybackRate = rate;
      try { ytPlayer.setPlaybackRate(rate); } catch (e) {}
      segmentStopEnd = stopAtEnd ? (row.end !== undefined ? row.end : row.start + 5) : null;
      ytPlayer.seekTo(row.start, true);
      ytPlayer.playVideo();
      return;
    }
    speakText(row.en, rate);
  }

  function initYtPlayer(youtubeId, lesson, container) {
    destroyYtPlayer();
    const mountEl = document.getElementById("ytStudioPlayer");
    if (!mountEl) return;

    const createPlayer = () => {
      if (!document.getElementById("ytStudioPlayer")) return;
      ytPlayer = new YT.Player("ytStudioPlayer", {
        videoId: youtubeId,
        playerVars: {
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          cc_load_policy: 0,
          iv_load_policy: 3
        },
        events: {
          onReady: () => {
            ytPlayerReady = true;
            try { ytPlayer.setPlaybackRate(ytPlaybackRate); } catch (e) {}
            try {
              ytPlayer.unloadModule("captions");
              ytPlayer.unloadModule("cc");
            } catch (e) {}
          },
          onStateChange: (ev) => {
            if (ev.data === 1) {
              isPlayingLesson = true;
              try {
                ytPlayer.unloadModule("captions");
                ytPlayer.unloadModule("cc");
              } catch (e) {}
              const playAllBtn = document.getElementById("studioPlayAllBtn");
              if (playAllBtn) playAllBtn.textContent = "⏹ Tạm dừng";
            } else if (ev.data === 2 || ev.data === 0) {
              isPlayingLesson = false;
              const playAllBtn = document.getElementById("studioPlayAllBtn");
              if (playAllBtn) playAllBtn.textContent = "🔊 Toàn bài";
            }
          }
        }
      });

      ytSyncTimer = setInterval(() => {
        if (!ytPlayerReady || !ytPlayer || typeof ytPlayer.getPlayerState !== "function") return;
        if (ytPlayer.getPlayerState() !== 1) return;
        const curTime = ytPlayer.getCurrentTime();
        const curSent = lesson.transcript[state.activeSentenceIdx];

        if (segmentStopEnd !== null && curTime >= segmentStopEnd - 0.08) {
          if (isLoopingSentence && curSent && curSent.start !== undefined) {
            ytPlayer.seekTo(curSent.start, true);
          } else {
            ytPlayer.pauseVideo();
            segmentStopEnd = null;
          }
          return;
        }

        // Continuous playback: highlight matching sentence
        let matchIdx = -1;
        for (let i = 0; i < lesson.transcript.length; i++) {
          const r = lesson.transcript[i];
          if (r.start === undefined) continue;
          const endT = r.end !== undefined ? r.end : r.start + 6;
          if (curTime >= r.start - 0.15 && curTime < endT) {
            matchIdx = i;
            break;
          }
        }
        if (matchIdx === -1) {
          for (let i = lesson.transcript.length - 1; i >= 0; i--) {
            if (lesson.transcript[i].start !== undefined && curTime >= lesson.transcript[i].start) {
              matchIdx = i;
              break;
            }
          }
        }
        if (matchIdx !== -1 && matchIdx !== state.activeSentenceIdx) {
          selectSentenceInPlace(lesson, matchIdx, container, true);
        }
      }, 150);
    };

    if (window.YT && window.YT.Player) {
      createPlayer();
    } else {
      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prevReady === "function") prevReady();
        createPlayer();
      };
    }
  }

  function renderLessonStudioView(container) {
    destroyYtPlayer();
    const allLessons = getAllLessons();
    const lesson = allLessons.find((l) => l.id === state.activeLessonId) || allLessons[0];
    if (!lesson) return;
    document.title = `${lesson.title} – ShadowingEnglish`;

    if (state.activeSentenceIdx >= lesson.transcript.length) state.activeSentenceIdx = 0;
    const activeSent = lesson.transcript[state.activeSentenceIdx];

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Home</button> › <button data-goto="practice">Luyện tập</button> › <strong>${esc(lesson.title)}</strong>
      </div>

      <div class="lesson-studio-grid">
        <!-- Left Column: Video / Audio Stage + 6 Learning Modes -->
        <div class="lesson-left-col">
          <div class="player-card">
            ${
              lesson.youtubeId
                ? `<div class="stage-mode-switch">
                    <span>📺 ${esc(lesson.channel)}</span>
                    <div class="stage-tab-group">
                      <button id="tabPlayerVideo" class="stage-tab-btn ${playerViewMode === "video" ? "active" : ""}">🎬 Video YouTube</button>
                      <button id="tabPlayerKaraoke" class="stage-tab-btn ${playerViewMode === "karaoke" ? "active" : ""}">🎙️ Karaoke</button>
                    </div>
                  </div>`
                : ""
            }
            <div class="video-stage">
              ${
                lesson.youtubeId && playerViewMode === "video"
                  ? `<div id="ytStudioPlayer" style="width:100%; height:100%"></div>`
                  : `
                  <span class="cefr-pill level-${esc(lesson.level)}" style="margin-bottom:12px">${esc(lesson.level)} · ${esc(lesson.channel)}</span>
                  <div class="stage-subtitle-en" id="stageSubEn">${esc(activeSent.en)}</div>
                  <div class="stage-subtitle-vi" id="stageSubVi">${esc(activeSent.vi)}</div>
                  <div class="waveform" style="margin-top:16px">
                    ${[18, 28, 36, 22, 34, 16, 30, 24].map((h, i) => `<span class="wave-bar" style="animation-delay:${i * 0.1}s; height:${h}px"></span>`).join("")}
                  </div>
                `
              }
            </div>

            <div class="player-controls-bar">
              <div style="display:flex; gap:6px; flex-wrap:wrap">
                <button id="studioPlaySentBtn" class="mo-btn btn-xs">▶ Nghe câu</button>
                <button id="studioSlowBtn" class="btn-outline ${ytPlaybackRate === 0.75 ? "active" : ""}" style="padding:5px 10px; font-size:0.8rem">🐢 0.75x</button>
                <button id="loopSentBtn" class="btn-outline ${isLoopingSentence ? "active" : ""}" style="padding:5px 10px; font-size:0.8rem">🔁 Lặp câu</button>
                <button id="studioPlayAllBtn" class="mo-btn-sun btn-xs">${isPlayingLesson ? "⏹ Tạm dừng" : "🔊 Toàn bài"}</button>
              </div>
              <div style="display:flex; gap:6px">
                <button id="prevSentBtn" class="icon-btn" title="Câu trước">◀</button>
                <button id="nextSentBtn" class="icon-btn" title="Câu tiếp">▶</button>
              </div>
            </div>
          </div>

          <div class="mode-grid-card">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px">
              <strong style="font-size:0.9rem">Chế độ luyện tập</strong>
              <span id="sentenceCounterPill" class="meta-pill">${state.activeSentenceIdx + 1}/${lesson.transcript.length} câu</span>
            </div>
            <div class="mode-grid">
              ${[
                { id: "shadowing", icon: "🎙️", title: "Shadowing" },
                { id: "dictation", icon: "✍️", title: "Chính tả" },
                { id: "ai", icon: "🤖", title: "Nói với AI" },
                { id: "vocab", icon: "📖", title: "Từ vựng" },
                { id: "grammar", icon: "🧩", title: "Ngữ pháp" },
                { id: "write", icon: "📝", title: "Viết câu" }
              ]
                .map(
                  (m) => `
                <button class="mode-tile ${state.lessonMode === m.id ? "active" : ""}" data-mode="${m.id}">
                  <span>${m.icon}</span>
                  <span>${m.title}</span>
                </button>
              `
                )
                .join("")}
            </div>

            <div id="modeWorkspaceArea">
              ${renderLessonModePanel(lesson, activeSent)}
            </div>
          </div>
        </div>

        <!-- Right Column: Scrollable Bilingual Transcript -->
        <div class="transcript-panel">
          <div class="transcript-header">
            <div>
              <strong>Bản thoại song ngữ</strong>
              <span class="meta-pill" style="margin-left:6px">${lesson.transcript.length} câu</span>
            </div>
            <button id="switchLessonBtn" class="btn-outline" style="padding:5px 10px; font-size:0.78rem">Đổi video khác</button>
          </div>
          <div class="transcript-tip">
            💡 Mẹo: Nhấn vào <strong>từng từ tiếng Anh</strong> để tra nhanh & lưu vào Từ vựng của tôi!
          </div>
          <div class="transcript-list" id="transcriptList">
            ${lesson.transcript
              .map(
                (row, idx) => `
              <div class="transcript-row ${idx === state.activeSentenceIdx ? "active" : ""}" data-sidx="${idx}">
                <div class="tr-row-top">
                  <div style="display:flex; flex-direction:column; align-items:center; gap:3px">
                    <span class="tr-num">${idx + 1}</span>
                    ${row.start !== undefined ? `<span style="font-size:0.68rem; color:var(--text-muted); font-weight:700">${formatRecTime(row.start)}</span>` : ""}
                  </div>
                  <div style="flex:1">
                    <div style="font-weight:800; line-height:1.55">
                      ${row.en
                        .split(/(\s+)/)
                        .map((tok) =>
                          /\s+/.test(tok)
                            ? tok
                            : `<span class="tr-word" data-raw="${esc(tok)}">${esc(tok)}</span>`
                        )
                        .join("")}
                    </div>
                    <div class="tr-vi">${esc(row.vi)}</div>
                  </div>
                </div>
                <div class="tr-actions">
                  <button class="btn-ghost row-speak-btn" data-sidx="${idx}" style="padding:3px 9px; font-size:0.78rem">🔊 Nghe câu</button>
                  <button class="btn-ghost row-save-sent-btn" data-sidx="${idx}" style="padding:3px 9px; font-size:0.78rem">🔖 Lưu câu</button>
                </div>
              </div>
            `
              )
              .join("")}
          </div>
        </div>
      </div>
    `;

    if (lesson.youtubeId && playerViewMode === "video") {
      initYtPlayer(lesson.youtubeId, lesson, container);
    }

    container.querySelectorAll("[data-goto]").forEach((b) =>
      b.addEventListener("click", () => setActiveNav(b.dataset.goto))
    );
    document.getElementById("switchLessonBtn").addEventListener("click", () => setActiveNav("practice"));

    const tabVideo = document.getElementById("tabPlayerVideo");
    const tabKaraoke = document.getElementById("tabPlayerKaraoke");
    if (tabVideo && tabKaraoke) {
      tabVideo.addEventListener("click", () => {
        playerViewMode = "video";
        renderLessonStudioView(container);
      });
      tabKaraoke.addEventListener("click", () => {
        playerViewMode = "karaoke";
        renderLessonStudioView(container);
      });
    }

    document.getElementById("studioPlaySentBtn").addEventListener("click", () => {
      playSentenceAudioOrVideo(lesson, state.activeSentenceIdx, ytPlaybackRate, true);
    });
    document.getElementById("studioSlowBtn").addEventListener("click", () => {
      ytPlaybackRate = ytPlaybackRate === 0.75 ? 1.0 : 0.75;
      const slowBtn = document.getElementById("studioSlowBtn");
      if (slowBtn) slowBtn.classList.toggle("active", ytPlaybackRate === 0.75);
      if (ytPlayer && ytPlayerReady && typeof ytPlayer.setPlaybackRate === "function") {
        try { ytPlayer.setPlaybackRate(ytPlaybackRate); } catch (e) {}
      }
      playSentenceAudioOrVideo(lesson, state.activeSentenceIdx, ytPlaybackRate, true);
      showToast(`Tốc độ phát: ${ytPlaybackRate}x`);
    });
    document.getElementById("loopSentBtn").addEventListener("click", () => {
      isLoopingSentence = !isLoopingSentence;
      const loopBtn = document.getElementById("loopSentBtn");
      if (loopBtn) loopBtn.classList.toggle("active", isLoopingSentence);
      showToast(isLoopingSentence ? "Đã bật lặp lại 1 câu (Shadowing Loop)" : "Đã tắt lặp lại 1 câu");
    });

    document.getElementById("prevSentBtn").addEventListener("click", () => {
      stopActiveRecording(false);
      const nextIdx = Math.max(0, state.activeSentenceIdx - 1);
      selectSentenceInPlace(lesson, nextIdx, container, true);
      playSentenceAudioOrVideo(lesson, nextIdx, ytPlaybackRate, true);
    });
    document.getElementById("nextSentBtn").addEventListener("click", () => {
      stopActiveRecording(false);
      const nextIdx = Math.min(lesson.transcript.length - 1, state.activeSentenceIdx + 1);
      selectSentenceInPlace(lesson, nextIdx, container, true);
      playSentenceAudioOrVideo(lesson, nextIdx, ytPlaybackRate, true);
    });

    document.getElementById("studioPlayAllBtn").addEventListener("click", () => {
      if (lesson.youtubeId && playerViewMode === "video" && ytPlayer && ytPlayerReady) {
        segmentStopEnd = null;
        if (ytPlayer.getPlayerState() === 1) {
          ytPlayer.pauseVideo();
        } else {
          const curRow = lesson.transcript[state.activeSentenceIdx];
          if (curRow && curRow.start !== undefined) {
            ytPlayer.seekTo(curRow.start, true);
          }
          ytPlayer.playVideo();
        }
        return;
      }
      if (isPlayingLesson) {
        isPlayingLesson = false;
        window.speechSynthesis.cancel();
        renderLessonStudioView(container);
        return;
      }
      isPlayingLesson = true;
      renderLessonStudioView(container);
      playSequentialSentence(lesson, state.activeSentenceIdx, container);
    });

    container.querySelectorAll(".mode-tile").forEach((tile) => {
      tile.addEventListener("click", () => {
        state.lessonMode = tile.dataset.mode;
        const workspace = document.getElementById("modeWorkspaceArea");
        container.querySelectorAll(".mode-tile").forEach((t) => t.classList.toggle("active", t.dataset.mode === state.lessonMode));
        if (workspace) {
          const curSent = lesson.transcript[state.activeSentenceIdx];
          workspace.innerHTML = renderLessonModePanel(lesson, curSent);
          bindLessonModeHandlers(curSent);
          bindAllRecorders(container);
        }
      });
    });

    container.querySelectorAll(".transcript-row").forEach((rowEl) => {
      rowEl.addEventListener("click", (e) => {
        if (e.target.closest(".tr-word") || e.target.closest(".row-save-sent-btn")) return;
        stopActiveRecording(false);
        const idx = parseInt(rowEl.dataset.sidx, 10);
        selectSentenceInPlace(lesson, idx, container, false);
        playSentenceAudioOrVideo(lesson, idx, ytPlaybackRate, true);
      });
    });

    container.querySelectorAll(".row-speak-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        stopActiveRecording(false);
        const idx = parseInt(btn.dataset.sidx, 10);
        selectSentenceInPlace(lesson, idx, container, false);
        playSentenceAudioOrVideo(lesson, idx, ytPlaybackRate, true);
      });
    });

    container.querySelectorAll(".row-save-sent-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.sidx, 10);
        const row = lesson.transcript[idx];
        const exists = state.sentencesList.some((s) => s.en === row.en);
        if (exists) {
          showToast("Câu này đã có sẵn trong Kho câu của bạn!");
          return;
        }
        state.sentencesList.unshift({
          id: "s-" + Date.now(),
          lessonTitle: lesson.title,
          level: lesson.level,
          accent: lesson.accent,
          en: row.en,
          vi: row.vi,
          note: "Lưu từ bài luyện Shadowing Studio."
        });
        addXP(10);
        saveState();
        showToast("Đã lưu câu vào Kho câu! (+10 XP)");
      });
    });

    container.querySelectorAll(".tr-word").forEach((wordEl) => {
      wordEl.addEventListener("click", (e) => {
        e.stopPropagation();
        const rowEl = wordEl.closest(".transcript-row");
        const sidx = rowEl ? parseInt(rowEl.dataset.sidx, 10) : state.activeSentenceIdx;
        const sent = lesson.transcript[sidx] || activeSent;
        openWordPopover(wordEl, wordEl.dataset.raw, {
          example: sent?.en || "",
          exampleVi: sent?.vi || "",
          lessonId: lesson.id,
          lessonTitle: lesson.title,
          level: lesson.level || "B1",
          topic: lesson.topic || "Daily Conversation",
          start: sent?.start
        });
      });
    });

    bindLessonModeHandlers(activeSent);
    bindAllRecorders(container);
  }

  function playSequentialSentence(lesson, idx, container) {
    if (!isPlayingLesson || state.currentView !== "lesson") return;
    if (idx >= lesson.transcript.length) {
      isPlayingLesson = false;
      renderLessonStudioView(container);
      showToast("Hoàn thành nghe toàn bộ bài học! (+25 XP)");
      addXP(25);
      return;
    }
    state.activeSentenceIdx = idx;
    const subEn = document.getElementById("stageSubEn");
    const subVi = document.getElementById("stageSubVi");
    if (subEn) subEn.textContent = lesson.transcript[idx].en;
    if (subVi) subVi.textContent = lesson.transcript[idx].vi;

    document.querySelectorAll(".transcript-row").forEach((r) => {
      r.classList.toggle("active", parseInt(r.dataset.sidx, 10) === idx);
    });

    speakText(lesson.transcript[idx].en, 0.96, () => {
      if (isPlayingLesson) playSequentialSentence(lesson, idx + 1, container);
    });
  }

  function renderLessonModePanel(lesson, activeSent) {
    if (state.lessonMode === "dictation") {
      return `
        <div class="dictation-box">
          <strong>✍️ Chế độ Chép chính tả (Dictation)</strong>
          <p style="font-size:0.84rem; color:var(--text-secondary); margin-top:4px">
            Nhấn "Nghe câu" rồi gõ lại chính xác những gì bạn nghe được:
          </p>
          <input id="dictationInput" class="dictation-input" type="text" placeholder="Gõ lại câu tiếng Anh bạn nghe được..." />
          <div style="display:flex; gap:8px; margin-top:10px">
            <button id="dictationCheckBtn" class="mo-btn btn-sm">Kiểm tra đáp án</button>
            <button id="dictationPlayBtn" class="btn-outline">🔊 Nghe lại</button>
          </div>
          <div id="dictationFeedback" style="margin-top:10px; font-size:0.88rem; font-weight:700"></div>
        </div>
      `;
    }
    if (state.lessonMode === "ai") {
      return `
        <div class="dictation-box">
          <strong>🎙️ Nói với AI & Chấm độ khớp câu</strong>
          <p style="font-size:0.86rem; color:var(--text-secondary); margin:6px 0 10px">
            Đọc to câu: <em>"${esc(activeSent.en)}"</em>
          </p>
          <button id="studioMicBtn" class="mo-btn-sun btn-sm">🎙️ Bấm để nói & kiểm tra</button>
          <div id="studioMicRes" class="mic-result-box hidden"></div>
        </div>
      `;
    }
    if (state.lessonMode === "write") {
      return `
        <div class="dictation-box">
          <strong>📝 Luyện dịch ngược (Việt → Anh)</strong>
          <p style="font-size:0.88rem; margin-top:6px">Nghĩa tiếng Việt: <strong>"${esc(activeSent.vi)}"</strong></p>
          <input id="writeBackInput" class="dictation-input" type="text" placeholder="Viết lại bằng tiếng Anh..." />
          <div style="display:flex; gap:8px; margin-top:10px">
            <button id="writeCheckBtn" class="mo-btn btn-sm">So sánh với câu gốc</button>
          </div>
          <div id="writeFeedback" style="margin-top:10px; font-size:0.88rem; font-weight:700"></div>
        </div>
      `;
    }
    if (state.lessonMode === "grammar") {
      return `
        <div class="dictation-box">
          <strong>🧩 Gợi ý cấu trúc & Phát âm</strong>
          <p style="font-size:0.88rem; margin-top:6px">Câu đang chọn: <strong>${esc(activeSent.en)}</strong></p>
          <p style="font-size:0.84rem; color:var(--text-secondary); margin-top:4px">
            • Chú ý trọng âm vào các từ mang nghĩa chính (danh từ, động từ, tính từ).<br/>
            • Nối âm phụ âm cuối với nguyên âm đầu của từ kế tiếp để giữ nhịp nói mượt mà.
          </p>
        </div>
      `;
    }
    return renderRecorderBoxHTML(`lesson:${lesson.id}:${state.activeSentenceIdx}`, activeSent.en);
  }

  function bindLessonModeHandlers(activeSent) {
    const dicBtn = document.getElementById("dictationCheckBtn");
    if (dicBtn) {
      document.getElementById("dictationPlayBtn").addEventListener("click", () => speakText(activeSent.en, 0.9));
      dicBtn.addEventListener("click", () => {
        const userVal = document.getElementById("dictationInput").value.trim();
        const norm = (s) => s.toLowerCase().replace(/[^a-z0-9\s']/g, "").replace(/\s+/g, " ").trim();
        const fb = document.getElementById("dictationFeedback");
        if (norm(userVal) === norm(activeSent.en)) {
          fb.innerHTML = `<span style="color:var(--success)">✅ Chính xác tuyệt đối! (+15 XP)</span>`;
          addXP(15);
        } else {
          fb.innerHTML = `<span style="color:var(--warning)">💡 Câu chuẩn là: <u>${esc(activeSent.en)}</u></span>`;
        }
      });
    }

    const micBtn = document.getElementById("studioMicBtn");
    if (micBtn) {
      micBtn.addEventListener("click", () => runSpeechCheck(activeSent.en, "studioMicRes", micBtn));
    }

    const writeBtn = document.getElementById("writeCheckBtn");
    if (writeBtn) {
      writeBtn.addEventListener("click", () => {
        const fb = document.getElementById("writeFeedback");
        fb.innerHTML = `<span style="color:var(--accent-primary)">📖 Câu mẫu: <strong>${esc(activeSent.en)}</strong></span>`;
      });
    }
  }

  // =====================================================
  // VIEW 7: HOME & LEADERBOARD
  // =====================================================
  function renderHomeView(container) {
    document.title = "ShadowingEnglish — Nói tiếng Anh như video bạn yêu thích";
    container.innerHTML = `
      <section class="hero-grid">
        <div>
          <span class="hero-badge">🎧 Kỹ thuật Shadowing chuẩn khoa học</span>
          <h1 class="hero-h1">Nói tiếng Anh như những <span class="sun-highlight">video</span> bạn yêu thích.</h1>
          <p class="page-subtitle" style="margin-bottom:20px; font-size:1.02rem">
            Luyện phản xạ nghe nói qua hàng trăm video song ngữ, lưu từ vựng cá nhân, ôn Flashcard thông minh và chỉnh phát âm 44 âm IPA.
          </p>
          <div style="display:flex; gap:12px; flex-wrap:wrap">
            <button id="heroVocabBtn" class="mo-btn">📖 Mở Sổ Từ Vựng của tôi</button>
            <button id="heroPracticeBtn" class="mo-btn-sun">🎬 Khám phá Video</button>
          </div>
        </div>

        <div class="hero-preview-card">
          <div style="display:flex; justify-content:space-between; align-items:center">
            <span class="cefr-pill level-A2">A2 · Daily English</span>
            <span class="topic-chip" style="display:inline-flex; align-items:center; gap:6px">${US_FLAG_SVG} US Accent</span>
          </div>
          <h3 style="margin-top:12px; font-size:1.2rem">"She drinks a cup of coffee every morning."</h3>
          <p style="font-size:0.88rem; color:var(--text-secondary)">Cô ấy uống một tách cà phê mỗi sáng.</p>
          <div class="waveform">
            ${[14, 26, 36, 20, 32, 18, 28, 34, 16, 24].map((h, i) => `<span class="wave-bar" style="animation-delay:${i * 0.08}s; height:${h}px"></span>`).join("")}
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap">
            <button id="heroPlaySampleBtn" class="mo-btn btn-sm">🔊 Nghe phát âm mẫu</button>
            <button id="heroOpenStudioBtn" class="btn-outline">Mở Shadowing Studio →</button>
          </div>
        </div>
      </section>

      <div class="youtube-import-bar">
        <span style="font-size:1.2rem">✨</span>
        <input id="homeYtInput" type="text" placeholder="Dán video YouTube để shadowing ngay (vd: youtube.com/watch?v=...)" />
        <button id="homeYtBtn" class="mo-btn">▶ Tạo bài học</button>
      </div>

      <h2 style="margin:24px 0 14px">🔥 Video luyện tập phổ biến</h2>
      <div class="topics-grid">
        ${getAllLessons().slice(0, 4).map((v) => renderVideoCardHTML(v)).join("")}
      </div>
    `;

    document.getElementById("heroVocabBtn").addEventListener("click", () => setActiveNav("vocabulary"));
    document.getElementById("heroPracticeBtn").addEventListener("click", () => setActiveNav("practice"));
    document.getElementById("heroOpenStudioBtn").addEventListener("click", () => setActiveNav("lesson"));
    document.getElementById("heroPlaySampleBtn").addEventListener("click", () =>
      speakText("She drinks a cup of coffee every morning.", 0.95)
    );
    document.getElementById("homeYtBtn").addEventListener("click", () => {
      openYouTubeCreatorModal(document.getElementById("homeYtInput").value.trim());
    });
    container.querySelectorAll(".popular-video-item").forEach((card) => {
      card.addEventListener("click", () => {
        state.activeLessonId = card.dataset.lid;
        state.activeSentenceIdx = 0;
        setActiveNav("lesson");
      });
    });
  }

  function renderLeaderboardView(container) {
    document.title = "Bảng xếp hạng – ShadowingEnglish";
    const rows = DATA.LEADERBOARD.map((item) =>
      item.isMe ? { ...item, xp: `${state.xp.toLocaleString()} XP`, streak: `${state.streak} ngày` } : item
    );

    container.innerHTML = `
      <div class="breadcrumb">
        <button data-goto="home">Home</button> › <strong>Bảng xếp hạng</strong>
      </div>
      <div class="page-header-row">
        <div>
          <h1 class="page-title">🏆 <span class="sun-highlight">Bảng xếp hạng</span> tuần</h1>
          <p class="page-subtitle">Tích lũy XP khi thuộc từ mới, lưu câu hay hoàn thành bài Shadowing.</p>
        </div>
      </div>

      <div class="leaderboard-table">
        <div class="lb-row lb-head">
          <span>Hạng</span>
          <span>Học viên</span>
          <span>Chuỗi ngày</span>
          <span>Điểm XP</span>
        </div>
        ${rows
          .map(
            (r) => `
          <div class="lb-row ${r.isMe ? "lb-me" : ""}">
            <span>${r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : `#${r.rank}`}</span>
            <span>${esc(r.name)}</span>
            <span>🔥 ${esc(r.streak)}</span>
            <span style="color:var(--accent-primary)">${esc(r.xp)}</span>
          </div>
        `
          )
          .join("")}
      </div>
    `;
    container.querySelector("[data-goto='home']").addEventListener("click", () => setActiveNav("home"));
  }

  // =====================================================
  // WORD POPOVER & ADD/EDIT VOCAB MODAL
  // =====================================================
  function openWordPopover(targetEl, rawToken, ctx = null) {
    const clean = rawToken.replace(/[^a-zA-Z'-]/g, "").toLowerCase();
    if (!clean) return;
    popoverTargetWord = clean;
    popoverContext = ctx;
    popoverFetchPromise = null;

    const existingVocab = state.vocabList.find((w) => w.word.toLowerCase() === clean);
    const dictHit = DATA.QUICK_DICT[clean] || quickDictCache[clean];

    const ipaEl = document.getElementById("popIpa");
    const meaningEl = document.getElementById("popMeaning");
    document.getElementById("popWord").textContent = clean;
    ipaEl.textContent = existingVocab?.ipa || dictHit?.ipa || "...";
    meaningEl.textContent =
      existingVocab?.meaning || dictHit?.meaning || "Đang tra nghĩa tiếng Việt...";

    const pop = document.getElementById("wordPopover");
    const rect = targetEl.getBoundingClientRect();
    pop.style.top = `${Math.min(window.innerHeight - 170, rect.bottom + 8)}px`;
    pop.style.left = `${Math.min(window.innerWidth - 255, Math.max(12, rect.left))}px`;
    pop.classList.remove("hidden");

    speakText(clean, 0.95);

    if (!existingVocab && !dictHit) {
      popoverFetchPromise = fetch(`/api/dict?word=${encodeURIComponent(clean)}`)
        .then((r) => r.json())
        .then((d) => {
          if (d && d.ok && d.meaning) quickDictCache[clean] = d;
          if (popoverTargetWord === clean) {
            ipaEl.textContent = d.ipa || "/ˈɪŋ.ɡlɪʃ/";
            meaningEl.textContent = d.meaning || "Nhấn 'Lưu' để tự thêm nghĩa tiếng Việt.";
          }
          return d;
        })
        .catch(() => {
          if (popoverTargetWord === clean) {
            ipaEl.textContent = "/ˈɪŋ.ɡlɪʃ/";
            meaningEl.textContent = "Nhấn 'Lưu' để tự thêm nghĩa tiếng Việt.";
          }
          return null;
        });
    }
  }

  function openVocabModal(editItem = null) {
    const modal = document.getElementById("vocabModal");
    document.getElementById("vocabModalTitle").textContent = editItem ? "Chỉnh sửa từ vựng" : "Thêm từ vựng mới";
    document.getElementById("vocabIdInput").value = editItem ? editItem.id : "";
    document.getElementById("vocabWordInput").value = editItem ? editItem.word : "";
    document.getElementById("vocabIpaInput").value = editItem ? editItem.ipa : "";
    document.getElementById("vocabPosInput").value = editItem ? editItem.pos : "noun";
    document.getElementById("vocabLevelInput").value = editItem ? editItem.level : "B1";
    document.getElementById("vocabTopicInput").value = editItem ? editItem.topic : "Daily Conversation";
    document.getElementById("vocabMeaningInput").value = editItem ? editItem.meaning : "";
    document.getElementById("vocabExampleInput").value = editItem ? editItem.example || "" : "";
    document.getElementById("vocabExampleViInput").value = editItem ? editItem.exampleVi || "" : "";
    modal.classList.remove("hidden");
    document.getElementById("vocabWordInput").focus();
  }

  // =====================================================
  // VIEW 8: VOCABULARY REVIEW (/vi/training/vocabulary/review)
  // =====================================================
  const REVIEW_MODES = [
    { id: "meaning", label: "1. Chọn nghĩa" },
    { id: "word", label: "2. Chọn từ" },
    { id: "match", label: "3. Nối nghĩa" },
    { id: "pronounce", label: "4. Phát âm" },
    { id: "spelling", label: "5. Chính tả" },
    { id: "rain", label: "6. Mưa từ" }
  ];

  function highlightTargetWordInSentence(sentence, targetWord) {
    if (!sentence || !targetWord) return esc(sentence || "");
    const safeWord = targetWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b(${safeWord}[a-z']*)\\b`, "gi");
    return esc(sentence).replace(re, `<span class="review-hl-word">$1</span>`);
  }

  function shuffleArr(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function getReviewPool(filter) {
    const all = state.vocabList.length ? state.vocabList : DATA.DEFAULT_VOCABULARY;
    let source = all;
    if (filter === "new") {
      const nw = all.filter((w) => w.status === "new");
      if (nw.length) source = nw;
    } else if (filter === "learning") {
      const lr = all.filter((w) => w.status === "learning");
      if (lr.length) source = lr;
    }
    const limit = 4;
    if (source.length <= limit) return [...source];
    const start = reviewState.batchOffset % source.length;
    const picked = [];
    for (let i = 0; i < limit; i++) {
      picked.push(source[(start + i) % source.length]);
    }
    return picked;
  }

  function renderVocabularyReviewView(container) {
    stopReviewRain();
    document.title = "Vocabulary Review – ShadowingEnglish";

    if (!state.isLoggedIn) {
      container.innerHTML = `
        <div class="auth-gate-card">
          <div class="auth-gate-icon">📖</div>
          <h2 class="auth-gate-title">Vui lòng đăng nhập để ôn luyện từ vựng</h2>
          <p class="auth-gate-sub">Lưu từ khi luyện tập và ôn lại tại đây không giới hạn lượt.</p>
          <button id="gateLoginBtn2" class="mo-btn">Đăng nhập ngay</button>
        </div>
      `;
      document.getElementById("gateLoginBtn2").addEventListener("click", () => {
        state.isLoggedIn = true;
        saveState();
        renderAuthArea();
        renderCurrentView();
      });
      return;
    }

    const pool = getReviewPool(reviewState.deckFilter);
    if (!reviewState.words.length || reviewState.stage === "preview") {
      reviewState.words = pool;
    }

    if (reviewState.stage === "preview") {
      container.innerHTML = `
        <div class="breadcrumb">
          <button id="revBackToVocab">‹ Từ vựng của tôi</button>
        </div>

        <div class="page-header-row">
          <div>
            <h1 class="page-title">📚 <span class="sun-highlight">Ôn luyện</span></h1>
            <p class="page-subtitle">Luyện mỗi từ qua 6 dạng: chọn nghĩa, chọn từ, nối nghĩa, phát âm, chính tả và mưa từ (không giới hạn lượt).</p>
          </div>
          <div class="filter-chips">
            ${[
              { id: "all", label: "4 từ / lượt" },
              { id: "new", label: "Từ mới (4)" },
              { id: "learning", label: "Đang học (4)" }
            ]
              .map((f) => `<button class="filter-chip rev-deck-btn ${reviewState.deckFilter === f.id ? "active" : ""}" data-deck="${f.id}">${f.label}</button>`)
              .join("")}
          </div>
        </div>

        <div class="review-preview-card">
          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px">
            <div>
              <span class="review-ready-badge">✨ ${reviewState.words.length} TỪ SẴN SÀNG</span>
              <h3 style="margin-top:8px; font-size:1.25rem">Xem trước các từ này</h3>
              <p style="font-size:0.88rem; color:var(--text-secondary); margin-top:2px">
                Mỗi lượt chỉ học 4 từ cho dễ nhớ: nối nghĩa, nhận diện, phát âm, chính tả và mưa từ.
              </p>
            </div>
            <button id="revShuffleBatchBtn" class="btn-outline" style="padding:7px 14px; font-size:0.84rem">🔀 Đổi 4 từ khác</button>
          </div>

          <div class="review-word-list">
            ${reviewState.words
              .map(
                (w, idx) => `
              <div class="review-word-item">
                <div style="display:flex; gap:12px; flex:1">
                  <span class="review-num-badge">${idx + 1}</span>
                  <div style="flex:1">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
                      <strong style="font-size:1.08rem">${esc(w.word)}</strong>
                      <span style="font-size:0.84rem; color:var(--text-muted)">${esc(w.ipa || "")}</span>
                      <span class="review-pos-pill">${esc(w.pos || "word")}</span>
                    </div>
                    <div style="font-weight:700; margin-top:3px">${esc(w.meaning)}</div>
                    ${
                      w.example
                        ? `<div style="font-size:0.86rem; margin-top:6px; color:var(--text-secondary)">
                            <div>"${highlightTargetWordInSentence(w.example, w.word)}"</div>
                            ${w.exampleVi ? `<div style="color:var(--text-muted)">${esc(w.exampleVi)}</div>` : ""}
                          </div>`
                        : ""
                    }
                    ${
                      w.videoSource
                        ? `<button class="review-video-chip" data-vid="${esc(w.videoSource.lessonId)}" data-start="${w.videoSource.start || 0}">
                            🎬 Xem trong video: ${esc(w.videoSource.title || "Bài học")} ${w.videoSource.start !== undefined ? `(${formatRecTime(w.videoSource.start)})` : ""}
                          </button>`
                        : ""
                    }
                  </div>
                </div>
                <button class="icon-btn rev-speak-word" data-word="${esc(w.word)}" title="Nghe phát âm">🔊</button>
              </div>
            `
              )
              .join("")}
          </div>

          <button id="startReviewSessionBtn" class="mo-btn" style="width:100%; padding:14px; font-size:1rem">
            Luyện ngay →
          </button>
        </div>
      `;

      document.getElementById("revBackToVocab").addEventListener("click", () => setActiveNav("vocabulary"));
      document.getElementById("revShuffleBatchBtn")?.addEventListener("click", () => {
        reviewState.batchOffset += 4;
        reviewState.words = getReviewPool(reviewState.deckFilter);
        renderVocabularyReviewView(container);
      });
      container.querySelectorAll(".rev-deck-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          reviewState.deckFilter = btn.dataset.deck;
          reviewState.batchOffset = 0;
          reviewState.words = getReviewPool(reviewState.deckFilter);
          renderVocabularyReviewView(container);
        });
      });
      container.querySelectorAll(".rev-speak-word").forEach((btn) => {
        btn.addEventListener("click", () => speakText(btn.dataset.word, 0.92));
      });
      container.querySelectorAll(".review-video-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.activeLessonId = btn.dataset.vid;
          state.activeSentenceIdx = 0;
          saveState();
          setActiveNav("lesson");
        });
      });
      document.getElementById("startReviewSessionBtn").addEventListener("click", () => {
        reviewState.stage = "session";
        reviewState.mode = "meaning";
        reviewState.qIdx = 0;
        reviewState.score = 0;
        reviewState.totalQ = 0;
        renderVocabularyReviewView(container);
      });
      return;
    }

    if (reviewState.stage === "summary") {
      const pct = reviewState.totalQ ? Math.round((reviewState.score / reviewState.totalQ) * 100) : 100;
      container.innerHTML = `
        <div class="review-stage-card" style="text-align:center; max-width:560px; margin:20px auto">
          <div style="font-size:3rem">🎉</div>
          <h2 style="margin-top:8px">Hoàn thành phiên ôn luyện!</h2>
          <p style="color:var(--text-secondary); margin-top:6px">Bạn đã ôn tập <strong>${reviewState.words.length} từ</strong> với độ chính xác <strong>${pct}%</strong>.</p>
          <div class="pa-metrics-grid" style="margin:20px 0">
            <div class="pa-metric-box"><div class="pa-metric-label">CHÍNH XÁC</div><div class="pa-metric-val pa-good">${pct}%</div></div>
            <div class="pa-metric-box"><div class="pa-metric-label">SỐ CÂU ĐÚNG</div><div class="pa-metric-val pa-good">${reviewState.score}/${reviewState.totalQ || reviewState.words.length}</div></div>
            <div class="pa-metric-box"><div class="pa-metric-label">THƯỞNG</div><div class="pa-metric-val" style="color:var(--accent-primary)">+30 XP</div></div>
          </div>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap">
            <button id="revAgainBtn" class="mo-btn">🔄 Ôn 4 từ tiếp theo</button>
            <button id="revDoneBtn" class="btn-outline">📖 Về Từ vựng của tôi</button>
          </div>
        </div>
      `;
      addXP(30);
      document.getElementById("revAgainBtn").addEventListener("click", () => {
        reviewState.batchOffset += 4;
        reviewState.stage = "preview";
        renderVocabularyReviewView(container);
      });
      document.getElementById("revDoneBtn").addEventListener("click", () => setActiveNav("vocabulary"));
      return;
    }

    // STAGE: SESSION (6 INTERACTIVE MODES)
    const words = reviewState.words;
    const curWord = words[reviewState.qIdx % words.length];
    const allVocab = state.vocabList.length >= 4 ? state.vocabList : DATA.DEFAULT_VOCABULARY;

    const advanceModeOrNext = () => {
      if (reviewState.qIdx + 1 < words.length) {
        reviewState.qIdx++;
      } else {
        const curModePos = REVIEW_MODES.findIndex((m) => m.id === reviewState.mode);
        if (curModePos + 1 < REVIEW_MODES.length) {
          reviewState.mode = REVIEW_MODES[curModePos + 1].id;
          reviewState.qIdx = 0;
        } else {
          reviewState.stage = "summary";
        }
      }
      renderVocabularyReviewView(container);
    };

    const modeTabsHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px; flex-wrap:wrap">
        <button id="revExitBtn" class="btn-ghost" style="padding:6px 10px">‹ Quay lại xem trước</button>
        <span class="meta-pill">Câu ${reviewState.qIdx + 1}/${words.length} · Điểm: ${reviewState.score}</span>
      </div>
      <div class="review-mode-tabs">
        ${REVIEW_MODES.map(
          (m) => `<button class="review-mode-tab ${reviewState.mode === m.id ? "active" : ""}" data-rmode="${m.id}">${m.label}</button>`
        ).join("")}
      </div>
    `;

    let bodyHTML = "";
    if (reviewState.mode === "meaning" || reviewState.mode === "word") {
      const isMeaning = reviewState.mode === "meaning";
      const distractors = shuffleArr(allVocab.filter((x) => x.word.toLowerCase() !== curWord.word.toLowerCase())).slice(0, 3);
      const options = shuffleArr([curWord, ...distractors]);

      bodyHTML = `
        <div class="review-stage-card">
          <div style="display:flex; align-items:center; justify-content:space-between">
            <span class="review-ready-badge">${isMeaning ? "CHỌN NGHĨA ĐÚNG" : "CHỌN TỪ TIẾNG ANH"}</span>
            <button id="revPlayPromptAudio" class="icon-btn" title="Nghe phát âm">🔊</button>
          </div>
          <div style="margin-top:16px; text-align:center">
            ${
              isMeaning
                ? `<div style="font-size:2rem; font-weight:800">${esc(curWord.word)}</div>
                   <div style="color:var(--text-muted); margin-top:4px">${esc(curWord.ipa || "")}</div>`
                : `<div style="font-size:1.5rem; font-weight:800">"${esc(curWord.meaning)}"</div>
                   <div style="color:var(--text-muted); margin-top:6px; font-size:0.9rem">${curWord.example ? esc(curWord.example.replace(new RegExp(curWord.word, "gi"), "_____")) : ""}</div>`
            }
          </div>
          <div class="review-choices-grid">
            ${options
              .map(
                (opt) => `
              <button class="review-choice-btn" data-ans="${esc(opt.word)}">
                ${isMeaning ? esc(opt.meaning) : esc(opt.word)}
              </button>
            `
              )
              .join("")}
          </div>
          <div id="revChoiceFeedback" style="margin-top:14px; font-weight:700"></div>
        </div>
      `;
      container.innerHTML = modeTabsHTML + bodyHTML;
      if (isMeaning) speakText(curWord.word, 0.92);
      document.getElementById("revPlayPromptAudio").addEventListener("click", () => speakText(curWord.word, 0.92));

      let answered = false;
      container.querySelectorAll(".review-choice-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (answered) return;
          answered = true;
          reviewState.totalQ++;
          const ok = btn.dataset.ans === curWord.word;
          if (ok) {
            reviewState.score++;
            addXP(5);
            btn.classList.add("correct");
            document.getElementById("revChoiceFeedback").innerHTML = `<span style="color:var(--success)">✅ Chính xác! (+5 XP)</span>`;
          } else {
            btn.classList.add("wrong");
            container.querySelectorAll(".review-choice-btn").forEach((b) => {
              if (b.dataset.ans === curWord.word) b.classList.add("correct");
            });
            document.getElementById("revChoiceFeedback").innerHTML = `<span style="color:var(--danger)">❌ Đáp án đúng: ${esc(isMeaning ? curWord.meaning : curWord.word)}</span>`;
          }
          setTimeout(advanceModeOrNext, 850);
        });
      });
    } else if (reviewState.mode === "match") {
      const roundWords = words.slice(0, Math.min(5, words.length));
      const leftList = shuffleArr(roundWords);
      const rightList = shuffleArr(roundWords);
      bodyHTML = `
        <div class="review-stage-card">
          <span class="review-ready-badge">NỐI TỪ VỚI NGHĨA ĐÚNG</span>
          <p style="font-size:0.86rem; color:var(--text-secondary); margin-top:6px">Chọn 1 từ tiếng Anh ở cột trái rồi chọn nghĩa tương ứng ở cột phải.</p>
          <div class="review-match-grid">
            <div class="review-match-col">
              ${leftList.map((w) => `<button class="review-match-btn rev-m-left" data-word="${esc(w.word)}">${esc(w.word)}</button>`).join("")}
            </div>
            <div class="review-match-col">
              ${rightList.map((w) => `<button class="review-match-btn rev-m-right" data-word="${esc(w.word)}">${esc(w.meaning)}</button>`).join("")}
            </div>
          </div>
        </div>
      `;
      container.innerHTML = modeTabsHTML + bodyHTML;
      let selLeft = null;
      let matchedCount = 0;

      container.querySelectorAll(".rev-m-left").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (btn.classList.contains("matched")) return;
          container.querySelectorAll(".rev-m-left").forEach((b) => b.classList.remove("selected"));
          btn.classList.add("selected");
          selLeft = btn;
          speakText(btn.dataset.word, 0.95);
        });
      });
      container.querySelectorAll(".rev-m-right").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!selLeft || btn.classList.contains("matched")) return;
          reviewState.totalQ++;
          if (selLeft.dataset.word === btn.dataset.word) {
            selLeft.classList.remove("selected");
            selLeft.classList.add("matched");
            btn.classList.add("matched");
            selLeft = null;
            matchedCount++;
            reviewState.score++;
            addXP(5);
            if (matchedCount >= roundWords.length) {
              showToast("🎉 Đã nối xong toàn bộ cặp từ! (+15 XP)");
              addXP(15);
              setTimeout(() => {
                reviewState.mode = "pronounce";
                reviewState.qIdx = 0;
                renderVocabularyReviewView(container);
              }, 700);
            }
          } else {
            showToast("Chưa khớp rồi, thử lại nhé!");
            selLeft.classList.remove("selected");
            selLeft = null;
          }
        });
      });
    } else if (reviewState.mode === "pronounce") {
      bodyHTML = `
        <div class="review-stage-card">
          <div style="display:flex; align-items:center; justify-content:space-between">
            <span class="review-ready-badge">LUYỆN PHÁT ÂM & PHÂN TÍCH ÂM</span>
            <button id="revPronouncePlay" class="mo-btn btn-xs">🔊 Nghe mẫu</button>
          </div>
          <div style="text-align:center; margin:16px 0">
            <div style="font-size:2rem; font-weight:800">${esc(curWord.word)}</div>
            <div style="color:var(--text-muted); margin-top:4px">${esc(curWord.ipa || "")} · ${esc(curWord.meaning)}</div>
          </div>
          ${renderRecorderBoxHTML(`review:${curWord.id}:${curWord.word}`, curWord.word)}
          <div style="display:flex; justify-content:flex-end; margin-top:14px">
            <button id="revNextWordBtn" class="mo-btn">Từ tiếp theo →</button>
          </div>
        </div>
      `;
      container.innerHTML = modeTabsHTML + bodyHTML;
      bindAllRecorders(container);
      document.getElementById("revPronouncePlay").addEventListener("click", () => speakText(curWord.word, 0.88));
      document.getElementById("revNextWordBtn").addEventListener("click", () => {
        reviewState.totalQ++;
        reviewState.score++;
        advanceModeOrNext();
      });
    } else if (reviewState.mode === "spelling") {
      bodyHTML = `
        <div class="review-stage-card">
          <div style="display:flex; align-items:center; justify-content:space-between">
            <span class="review-ready-badge">CHÍNH TẢ / ĐÁNH VẦN</span>
            <button id="revSpellAudio" class="mo-btn btn-xs">🔊 Nghe từ</button>
          </div>
          <div style="margin-top:14px">
            <div style="font-size:1.3rem; font-weight:800">${esc(curWord.meaning)}</div>
            <div style="font-size:0.84rem; color:var(--text-muted); margin-top:4px">Gợi ý: ${curWord.word.length} ký tự (${esc(curWord.word[0])}...)</div>
          </div>
          <input id="revSpellInput" class="dictation-input" type="text" placeholder="Gõ lại từ tiếng Anh chính xác..." autocomplete="off" />
          <div style="display:flex; gap:8px; margin-top:12px">
            <button id="revSpellCheckBtn" class="mo-btn">Kiểm tra</button>
            <button id="revSpellSkipBtn" class="btn-outline">Bỏ qua →</button>
          </div>
          <div id="revSpellFeedback" style="margin-top:10px; font-weight:700"></div>
        </div>
      `;
      container.innerHTML = modeTabsHTML + bodyHTML;
      speakText(curWord.word, 0.9);
      document.getElementById("revSpellAudio").addEventListener("click", () => speakText(curWord.word, 0.88));
      document.getElementById("revSpellSkipBtn").addEventListener("click", advanceModeOrNext);
      const checkSpelling = () => {
        const val = document.getElementById("revSpellInput").value.trim().toLowerCase();
        const fb = document.getElementById("revSpellFeedback");
        reviewState.totalQ++;
        if (val === curWord.word.toLowerCase()) {
          reviewState.score++;
          addXP(10);
          fb.innerHTML = `<span style="color:var(--success)">✅ Chính xác tuyệt đối! (+10 XP)</span>`;
          setTimeout(advanceModeOrNext, 750);
        } else {
          fb.innerHTML = `<span style="color:var(--danger)">❌ Đáp án đúng: <u>${esc(curWord.word)}</u></span>`;
        }
      };
      document.getElementById("revSpellCheckBtn").addEventListener("click", checkSpelling);
      document.getElementById("revSpellInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") checkSpelling();
      });
    } else if (reviewState.mode === "rain") {
      bodyHTML = `
        <div class="review-stage-card">
          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px">
            <span class="review-ready-badge">🌧️ MƯA TỪ (WORD RAIN)</span>
            <button id="revFinishRainBtn" class="btn-outline" style="padding:5px 12px; font-size:0.82rem">Hoàn thành →</button>
          </div>
          <div style="text-align:center; margin-top:10px">
            <div style="font-size:0.84rem; color:var(--text-muted)">Bấm vào từ tiếng Anh đang rơi khớp với nghĩa:</div>
            <div id="rainTargetMeaning" style="font-size:1.35rem; font-weight:800; color:var(--accent-primary); margin-top:4px">${esc(curWord.meaning)}</div>
          </div>
          <div id="wordRainArena" class="word-rain-arena"></div>
        </div>
      `;
      container.innerHTML = modeTabsHTML + bodyHTML;
      document.getElementById("revFinishRainBtn").addEventListener("click", () => {
        stopReviewRain();
        reviewState.stage = "summary";
        renderVocabularyReviewView(container);
      });

      const arena = document.getElementById("wordRainArena");
      let rainIdx = 0;
      const activeDrops = [];
      const spawnWave = () => {
        if (!document.getElementById("wordRainArena")) return;
        arena.innerHTML = "";
        activeDrops.length = 0;
        const target = words[rainIdx % words.length];
        document.getElementById("rainTargetMeaning").textContent = target.meaning;
        const decoys = shuffleArr(allVocab.filter((x) => x.word !== target.word)).slice(0, 3);
        const wave = shuffleArr([target, ...decoys]);
        wave.forEach((item, wi) => {
          const btn = document.createElement("button");
          btn.className = "rain-drop-btn";
          btn.textContent = item.word;
          btn.style.left = `${8 + wi * 23}%`;
          btn.style.top = `${-30 - wi * 22}px`;
          btn.addEventListener("click", () => {
            reviewState.totalQ++;
            if (item.word === target.word) {
              reviewState.score++;
              addXP(10);
              speakText(target.word, 0.95);
              showToast(`🌧️ Chuẩn! ${target.word} (+10 XP)`);
              rainIdx++;
              if (rainIdx >= words.length) {
                stopReviewRain();
                reviewState.stage = "summary";
                renderVocabularyReviewView(container);
              } else {
                spawnWave();
              }
            } else {
              btn.style.borderColor = "#ef4444";
              btn.style.color = "#ef4444";
            }
          });
          arena.appendChild(btn);
          activeDrops.push({ el: btn, y: -30 - wi * 22, speed: 1.4 + Math.random() * 0.6 });
        });
      };
      spawnWave();
      reviewState.rainTimer = setInterval(() => {
        if (!document.getElementById("wordRainArena")) {
          stopReviewRain();
          return;
        }
        let missed = false;
        activeDrops.forEach((d) => {
          d.y += d.speed;
          d.el.style.top = `${d.y}px`;
          if (d.y > 280) missed = true;
        });
        if (missed) {
          rainIdx++;
          if (rainIdx >= words.length) {
            stopReviewRain();
            reviewState.stage = "summary";
            renderVocabularyReviewView(container);
          } else {
            spawnWave();
          }
        }
      }, 45);
    }

    document.getElementById("revExitBtn")?.addEventListener("click", () => {
      stopReviewRain();
      reviewState.stage = "preview";
      renderVocabularyReviewView(container);
    });
    container.querySelectorAll(".review-mode-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        stopReviewRain();
        reviewState.mode = tab.dataset.rmode;
        reviewState.qIdx = 0;
        renderVocabularyReviewView(container);
      });
    });
  }

  // =====================================================
  // MAIN ROUTER & INITIALIZATION
  // =====================================================
  function renderCurrentView() {
    const main = document.getElementById("mainContent");
    switch (state.currentView) {
      case "home":
        renderHomeView(main);
        break;
      case "review":
        renderVocabularyReviewView(main);
        break;
      case "practice":
        renderPracticeView(main, "Luyện Nói Tiếng Anh");
        break;
      case "practice-level":
        renderPracticeView(main, "Luyện tập theo Cấp độ CEFR");
        break;
      case "practice-topic":
        renderPracticeView(main, "Luyện tập theo Chủ đề");
        break;
      case "flashcards":
        renderFlashcardsView(main);
        break;
      case "sentences":
        renderSentencesView(main);
        break;
      case "ipa":
        renderIPAView(main);
        break;
      case "lesson":
        renderLessonStudioView(main);
        break;
      case "leaderboard":
        renderLeaderboardView(main);
        break;
      case "vocabulary":
      default:
        renderVocabularyView(main);
        break;
    }
  }

  function closeMobileSidebar() {
    document.getElementById("siteRail").classList.remove("mobile-open");
    document.getElementById("sidebarOverlay").classList.remove("active");
  }

  function initEventListeners() {
    document.getElementById("themeToggleBtn").addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme();
      saveState();
    });

    document.getElementById("langToggleBtn").addEventListener("click", () => {
      state.lang = state.lang === "vi" ? "en" : "vi";
      applyLanguageLabels();
      saveState();
    });

    document.getElementById("accentToggleBtn").addEventListener("click", () => {
      state.accent = state.accent === "en-US" ? "en-GB" : "en-US";
      applyAccentUI();
      saveState();
      if (state.currentView === "vocabulary" || state.currentView === "flashcards") renderCurrentView();
      showToast(`Đã chuyển giọng đọc sang ${state.accent === "en-US" ? "US Anh-Mỹ" : "GB Anh-Anh"}`);
    });

    document.querySelectorAll(".rail-accent-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.accent = btn.dataset.accent;
        applyAccentUI();
        saveState();
        if (state.currentView === "vocabulary" || state.currentView === "flashcards") renderCurrentView();
        showToast(`Đã chọn giọng đọc ${state.accent === "en-US" ? "US Anh-Mỹ" : "GB Anh-Anh"}`);
      });
    });

    document.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        setActiveNav(btn.dataset.nav);
      });
    });

    document.getElementById("collapseRailBtn").addEventListener("click", () => {
      document.getElementById("siteRail").classList.toggle("site-rail-collapsed");
    });

    document.getElementById("mobileMenuBtn").addEventListener("click", () => {
      document.getElementById("siteRail").classList.toggle("mobile-open");
      document.getElementById("sidebarOverlay").classList.toggle("active");
    });
    document.getElementById("sidebarOverlay").addEventListener("click", closeMobileSidebar);

    // Header Global Search
    document.getElementById("globalSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const val = e.target.value.trim();
        if (!val) return;
        if (extractYouTubeId(val)) {
          openYouTubeCreatorModal(val);
        } else {
          state.vocabFilter.search = val;
          setActiveNav("vocabulary");
        }
      }
    });

    // YouTube Creator Modal Events
    document.getElementById("ytUrlField").addEventListener("input", (e) => {
      updateYtPreviewUI(e.target.value.trim());
    });
    document.getElementById("ytAutoFetchBtn").addEventListener("click", () => {
      const url = document.getElementById("ytUrlField").value.trim();
      autoFetchYouTubeTranscript(url);
    });
    document.getElementById("ytEnTranscriptField").addEventListener("input", updateYtParsedCount);
    document.getElementById("ytSrtFileInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        document.getElementById("ytEnTranscriptField").value = ev.target.result || "";
        if (!document.getElementById("ytTitleField").value.trim()) {
          document.getElementById("ytTitleField").value = file.name.replace(/\.(srt|vtt|txt)$/i, "");
        }
        updateYtParsedCount();
        showToast(`Đã đọc phụ đề từ file "${file.name}"`);
      };
      reader.readAsText(file);
    });
    document.getElementById("ytCreatorForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = document.getElementById("ytUrlField").value.trim();
      if (!extractYouTubeId(url)) {
        showToast("Vui lòng nhập link YouTube hợp lệ.");
        return;
      }
      if (!pendingAutoFetchTranscript && !document.getElementById("ytEnTranscriptField").value.trim()) {
        await autoFetchYouTubeTranscript(url);
      }
      if (!pendingAutoFetchTranscript && !document.getElementById("ytEnTranscriptField").value.trim()) {
        return;
      }
      document.getElementById("ytCreatorModal").classList.add("hidden");
      createCustomYouTubeLesson({
        url,
        title: document.getElementById("ytTitleField").value.trim(),
        level: document.getElementById("ytLevelField").value,
        topic: document.getElementById("ytTopicField").value,
        accent: document.getElementById("ytAccentField").value,
        enRaw: document.getElementById("ytEnTranscriptField").value,
        viRaw: document.getElementById("ytViTranscriptField").value
      });
    });

    // Modal closing
    document.querySelectorAll(".close-modal").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById(btn.dataset.close).classList.add("hidden");
      });
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) bd.classList.add("hidden");
      });
    });

    // Save Vocabulary Form
    document.getElementById("vocabForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const id = document.getElementById("vocabIdInput").value;
      const wordObj = {
        id: id || "v-" + Date.now(),
        word: document.getElementById("vocabWordInput").value.trim(),
        ipa: document.getElementById("vocabIpaInput").value.trim(),
        pos: document.getElementById("vocabPosInput").value,
        level: document.getElementById("vocabLevelInput").value,
        topic: document.getElementById("vocabTopicInput").value,
        meaning: document.getElementById("vocabMeaningInput").value.trim(),
        example: document.getElementById("vocabExampleInput").value.trim(),
        exampleVi: document.getElementById("vocabExampleViInput").value.trim(),
        status: "new"
      };

      if (id) {
        const idx = state.vocabList.findIndex((w) => w.id === id);
        if (idx !== -1) {
          wordObj.status = state.vocabList[idx].status;
          state.vocabList[idx] = wordObj;
        }
        showToast(`Đã cập nhật từ "${wordObj.word}"!`);
      } else {
        state.vocabList.unshift(wordObj);
        addXP(10);
        showToast(`Đã thêm "${wordObj.word}" vào Từ vựng của tôi! (+10 XP)`);
      }

      document.getElementById("vocabModal").classList.add("hidden");
      saveState();
      renderCurrentView();
    });

    // Word Popover actions
    document.getElementById("popSpeakBtn").addEventListener("click", () => {
      if (popoverTargetWord) speakText(popoverTargetWord, 0.9);
    });

    document.getElementById("popSaveBtn").addEventListener("click", async () => {
      if (!popoverTargetWord) return;
      const targetWord = popoverTargetWord;
      const ctx = popoverContext;
      const exists = state.vocabList.some((w) => w.word.toLowerCase() === targetWord);
      if (exists) {
        document.getElementById("wordPopover").classList.add("hidden");
        showToast(`Từ "${targetWord}" đã có trong Từ vựng của bạn!`);
        return;
      }

      const saveBtn = document.getElementById("popSaveBtn");
      const dictHit = DATA.QUICK_DICT[targetWord] || quickDictCache[targetWord];
      let liveIpa = document.getElementById("popIpa")?.textContent || "";
      let liveMeaning = document.getElementById("popMeaning")?.textContent || "";
      let resolvedMeaning = dictHit?.meaning || (liveMeaning && !liveMeaning.includes("Đang tra") && !liveMeaning.includes("Nhấn 'Lưu'") ? liveMeaning : "");
      let resolvedIpa = dictHit?.ipa || (liveIpa !== "..." ? liveIpa : "");

      if (!resolvedMeaning) {
        saveBtn.disabled = true;
        saveBtn.textContent = "⏳ Đang lưu...";
        try {
          const d = popoverFetchPromise
            ? await popoverFetchPromise
            : await fetch(`/api/dict?word=${encodeURIComponent(targetWord)}`).then((r) => r.json());
          if (d && d.ok) {
            if (d.meaning) resolvedMeaning = d.meaning;
            if (d.ipa) resolvedIpa = d.ipa;
          }
        } catch (e) {}
        saveBtn.disabled = false;
        saveBtn.textContent = "+ Lưu vào Từ vựng của tôi";
      }

      document.getElementById("wordPopover").classList.add("hidden");

      if (resolvedMeaning) {
        state.vocabList.unshift({
          id: "v-" + Date.now(),
          word: targetWord,
          ipa: resolvedIpa || "",
          pos: "word",
          level: ctx?.level || "B1",
          topic: ctx?.topic || "Daily Conversation",
          meaning: resolvedMeaning,
          example: ctx?.example || "",
          exampleVi: ctx?.exampleVi || "",
          videoSource: ctx?.lessonId
            ? { lessonId: ctx.lessonId, title: ctx.lessonTitle, start: ctx.start }
            : null,
          status: "new"
        });
        addXP(10);
        saveState();
        showToast(`✅ Đã lưu "${targetWord}" (${resolvedMeaning}) vào Từ vựng! (+10 XP)`);
      } else {
        openVocabModal({
          id: "",
          word: targetWord,
          ipa: resolvedIpa,
          pos: "noun",
          level: ctx?.level || "B1",
          topic: ctx?.topic || "Daily Conversation",
          meaning: "",
          example: ctx?.example || "",
          exampleVi: ctx?.exampleVi || ""
        });
      }
    });

    document.addEventListener("click", (e) => {
      const pop = document.getElementById("wordPopover");
      if (!pop.classList.contains("hidden") && !pop.contains(e.target) && !e.target.classList.contains("tr-word")) {
        pop.classList.add("hidden");
      }
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement.tagName !== "INPUT") {
        e.preventDefault();
        document.getElementById("globalSearchInput").focus();
      }
      if (state.currentView === "flashcards" && document.activeElement.tagName !== "INPUT") {
        if (e.code === "Space") {
          e.preventDefault();
          const card = document.getElementById("fcCardInner");
          if (card) {
            state.flashcardState.flipped = !state.flashcardState.flipped;
            card.classList.toggle("flipped", state.flashcardState.flipped);
          }
        } else if (e.key === "1") {
          document.querySelector(".rate-btn.hard")?.click();
        } else if (e.key === "2") {
          document.querySelector(".rate-btn.good")?.click();
        } else if (e.key === "3") {
          document.querySelector(".rate-btn.easy")?.click();
        }
      }
    });
  }

  // Boot app
  applyTheme();
  applyLanguageLabels();
  applyAccentUI();
  renderAuthArea();
  updateHeaderBadges();
  initEventListeners();
  setActiveNav(state.currentView);
})();
