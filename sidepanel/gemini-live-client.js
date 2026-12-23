// Client controller for Gemini Decision 2 (calibrated signal gating via /api/decision/evaluate)
// and Gemini Live 4 (real-time 16kHz PCM in / 24kHz PCM out voice & chart co-pilot via /api/live).
// Uses server-side GEMINI_API_KEY exclusively; never fabricates probabilities or model outputs.

(function initGeminiLiveClient() {
  if (typeof document === "undefined" || typeof window === "undefined") return;

  const $ = (id) => document.getElementById(id);

  const el = {
    // Decision 2 card
    gdCard: $("td-decision-card"),
    gdBadge: $("gd-status-badge"),
    gdBarBuy: $("gd-bar-buy"),
    gdBarSell: $("gd-bar-sell"),
    gdBarWait: $("gd-bar-wait"),
    gdValBuy: $("gd-val-buy"),
    gdValSell: $("gd-val-sell"),
    gdValWait: $("gd-val-wait"),
    gdSetupValid: $("gd-setup-valid"),
    gdHtfAlign: $("gd-htf-align"),
    gdReversalRisk: $("gd-reversal-risk"),
    gdQuality: $("gd-quality"),
    gdEvalBtn: $("gd-evaluate-btn"),
    gdMeta: $("gd-meta"),
    gdStatus: $("gd-status-text"),
    // Live 4 card
    glCard: $("gemini-live-card"),
    glBadge: $("gl-status-badge"),
    glConnectBtn: $("gl-connect-btn"),
    glMicBtn: $("gl-mic-btn"),
    glContextBtn: $("gl-context-btn"),
    glPromptInput: $("gl-prompt-input"),
    glSendBtn: $("gl-send-btn"),
    glTranscript: $("gl-transcript"),
    glStatus: $("gl-status-text")
  };

  if (!el.gdCard && !el.glCard) return;

  let geminiConfigured = false;
  let decisionModel = "gemini-decision-2";
  let liveModel = "gemini-4-live";
  let latestSnapshot = null;
  let latestDecision = null;
  let evaluating = false;

  // Live 4 WebSocket + audio state
  let ws = null;
  let connected = false;
  let micActive = false;
  let micStream = null;
  let captureCtx = null;
  let captureSource = null;
  let captureProcessor = null;
  let playbackCtx = null;
  let nextPlayTime = 0;
  let activeSources = [];
  let activeTurnRole = null;
  let activeTurnNode = null;
  let activeTurnBody = null;

  function setBadge(node, text, kind = "idle") {
    if (!node) return;
    node.textContent = text;
    node.className = "td-status-badge " + kind;
  }

  function setStatus(node, text, kind = "idle") {
    if (!node) return;
    node.textContent = text;
    node.className = "td-status-text " + kind;
  }

  function formatPct(value) {
    if (!Number.isFinite(value)) return "—";
    return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
  }

  function resetDecisionUi(message = "") {
    for (const [bar, val] of [
      [el.gdBarBuy, el.gdValBuy],
      [el.gdBarSell, el.gdValSell],
      [el.gdBarWait, el.gdValWait]
    ]) {
      if (bar) bar.style.width = "0%";
      if (val) val.textContent = "—";
    }
    if (el.gdSetupValid) {
      el.gdSetupValid.textContent = "—";
      el.gdSetupValid.className = "gd-metric-val";
    }
    if (el.gdHtfAlign) {
      el.gdHtfAlign.textContent = "—";
      el.gdHtfAlign.className = "gd-metric-val";
    }
    if (el.gdReversalRisk) {
      el.gdReversalRisk.textContent = "—";
      el.gdReversalRisk.className = "gd-metric-val";
    }
    if (el.gdQuality) {
      el.gdQuality.textContent = "—";
      el.gdQuality.className = "gd-metric-val";
    }
    if (el.gdMeta) {
      el.gdMeta.hidden = true;
      el.gdMeta.textContent = "";
    }
    if (message) setStatus(el.gdStatus, message, geminiConfigured ? "idle" : "warn");
  }

  function renderDecisionResult(payload) {
    const d = payload?.decision;
    if (!d) return;
    latestDecision = d;

    const probs = d.probabilities || { BUY: 0, SELL: 0, WAIT: 0 };
    if (el.gdBarBuy) el.gdBarBuy.style.width = formatPct(probs.BUY);
    if (el.gdValBuy) el.gdValBuy.textContent = formatPct(probs.BUY);
    if (el.gdBarSell) el.gdBarSell.style.width = formatPct(probs.SELL);
    if (el.gdValSell) el.gdValSell.textContent = formatPct(probs.SELL);
    if (el.gdBarWait) el.gdBarWait.style.width = formatPct(probs.WAIT);
    if (el.gdValWait) el.gdValWait.textContent = formatPct(probs.WAIT);

    if (el.gdSetupValid) {
      el.gdSetupValid.textContent = formatPct(d.setupValidProb);
      el.gdSetupValid.className = "gd-metric-val" + (
        Number.isFinite(d.setupValidProb)
          ? d.setupValidProb >= 0.65 ? " buy" : d.setupValidProb < 0.4 ? " sell" : " warn"
          : ""
      );
    }
    if (el.gdHtfAlign) {
      el.gdHtfAlign.textContent = formatPct(d.htfAlignedProb);
      el.gdHtfAlign.className = "gd-metric-val" + (
        Number.isFinite(d.htfAlignedProb)
          ? d.htfAlignedProb >= 0.6 ? " buy" : d.htfAlignedProb < 0.4 ? " sell" : " warn"
          : ""
      );
    }
    if (el.gdReversalRisk) {
      el.gdReversalRisk.textContent = formatPct(d.reversalRiskProb);
      el.gdReversalRisk.className = "gd-metric-val" + (
        Number.isFinite(d.reversalRiskProb)
          ? d.reversalRiskProb >= 0.6 ? " sell" : d.reversalRiskProb <= 0.35 ? " buy" : " warn"
          : ""
      );
    }
    if (el.gdQuality) {
      const scoreText = Number.isFinite(d.qualityScore)
        ? `${d.qualityScore.toFixed(1)} / ${d.qualityMax ?? 3}`
        : "—";
      el.gdQuality.textContent = d.qualityLabel ? `${scoreText} (${d.qualityLabel})` : scoreText;
      el.gdQuality.className = "gd-metric-val" + (
        Number.isFinite(d.qualityScore)
          ? d.qualityScore >= 2 ? " buy" : d.qualityScore < 1 ? " sell" : " warn"
          : ""
      );
    }

    const action = d.action || "WAIT";
    const kind = action === "BUY" ? "buy" : action === "SELL" ? "sell" : "live";
    setBadge(el.gdBadge, action, kind);

    if (el.gdMeta) {
      const outTokens = Number.isFinite(d.totalOutputTokens) ? d.totalOutputTokens : 0;
      const ms = Number.isFinite(payload.latencyMs) ? `${payload.latencyMs}ms` : "—";
      el.gdMeta.textContent = `${ms} · ${outTokens} output tokens`;
      el.gdMeta.hidden = false;
    }

    const sym = latestSnapshot?.symbol || "Snapshot";
    const conf = Number.isFinite(d.actionConfidence) ? ` (${Math.round(d.actionConfidence * 100)}% conf)` : "";
    setStatus(
      el.gdStatus,
      `${decisionModel}: ${action}${conf} on ${sym}.`,
      action === "BUY" ? "buy" : action === "SELL" ? "sell" : "ready"
    );
  }

  function buildCombinedContextSnapshot() {
    if (!latestSnapshot) return null;
    if (!latestDecision) return latestSnapshot;
    return {
      ...latestSnapshot,
      decision2: {
        action: latestDecision.action,
        probabilities: latestDecision.probabilities,
        setupValidProb: latestDecision.setupValidProb,
        htfAlignedProb: latestDecision.htfAlignedProb,
        reversalRiskProb: latestDecision.reversalRiskProb,
        qualityScore: latestDecision.qualityScore,
        qualityLabel: latestDecision.qualityLabel
      }
    };
  }

  function sendLiveJson(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(obj));
        return true;
      } catch {}
    }
    return false;
  }

  async function evaluateDecision({ manual = false } = {}) {
    if (evaluating) return;
    if (!geminiConfigured) {
      setBadge(el.gdBadge, "KEY NEEDED", "warn");
      setStatus(el.gdStatus, "Set GEMINI_API_KEY in Settings > Secrets to enable Gemini Decision 2 gating.", "warn");
      return;
    }
    if (!latestSnapshot) {
      if (manual) {
        setBadge(el.gdBadge, "NO SCAN", "warn");
        setStatus(el.gdStatus, "Run a Twelve Data scan first to evaluate the latest scalp setup.", "warn");
      }
      return;
    }

    evaluating = true;
    if (el.gdEvalBtn) {
      el.gdEvalBtn.disabled = true;
      el.gdEvalBtn.textContent = "Evaluating…";
    }
    setBadge(el.gdBadge, "SCORING", "live");
    setStatus(el.gdStatus, `Scoring ${latestSnapshot.symbol} with ${decisionModel}…`, "live");

    try {
      const resp = await fetch("/api/decision/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot: latestSnapshot })
      });
      const data = await resp.json().catch(() => ({ ok: false, error: "Invalid server response." }));
      if (!resp.ok || !data.ok) {
        if (data.code === "MISSING_GEMINI_KEY") {
          geminiConfigured = false;
          renderConfigState();
          return;
        }
        setBadge(el.gdBadge, "ERROR", "err");
        setStatus(el.gdStatus, data.error || "Gemini Decision 2 request failed.", "err");
        return;
      }
      renderDecisionResult(data);
      if (connected) {
        sendLiveJson({ type: "context", snapshot: buildCombinedContextSnapshot() });
      }
    } catch {
      setBadge(el.gdBadge, "OFFLINE", "err");
      setStatus(el.gdStatus, "Network error while calling Gemini Decision 2.", "err");
    } finally {
      evaluating = false;
      if (el.gdEvalBtn) {
        el.gdEvalBtn.disabled = !geminiConfigured;
        el.gdEvalBtn.textContent = "Evaluate Decision 2";
      }
    }
  }

  function renderConfigState() {
    if (el.gdEvalBtn) el.gdEvalBtn.disabled = !geminiConfigured || evaluating;
    if (el.glConnectBtn) {
      el.glConnectBtn.disabled = !geminiConfigured && !connected;
      el.glConnectBtn.textContent = connected ? "End Live" : "Start Live 4";
    }
    if (!geminiConfigured) {
      setBadge(el.gdBadge, "KEY NEEDED", "warn");
      setStatus(el.gdStatus, "Set GEMINI_API_KEY in Settings > Secrets to enable Gemini Decision 2 gating.", "warn");
      if (!connected) {
        setBadge(el.glBadge, "KEY NEEDED", "warn");
        setStatus(el.glStatus, "Set GEMINI_API_KEY in Settings > Secrets to enable Gemini Live 4 voice coaching.", "warn");
      }
    } else {
      if (!latestDecision && !evaluating) {
        setBadge(el.gdBadge, "READY", "ready");
        setStatus(el.gdStatus, `${decisionModel} ready. Run a Twelve Data scan to score the setup.`, "ready");
      }
      if (!connected) {
        setBadge(el.glBadge, "READY", "ready");
        setStatus(el.glStatus, `${liveModel} ready. Click Start Live 4 for voice and chart coaching.`, "ready");
      }
    }
  }

  async function refreshGeminiStatus() {
    const isHttpOrigin = window.location.protocol === "http:" || window.location.protocol === "https:";
    if (!isHttpOrigin) {
      geminiConfigured = false;
      setBadge(el.gdBadge, "SERVER ONLY", "idle");
      setStatus(el.gdStatus, "Gemini Decision 2 runs via the optional web server. Direct Twelve Data scalping works without a server.", "idle");
      setBadge(el.glBadge, "SERVER ONLY", "idle");
      setStatus(el.glStatus, "Use the Gemini API key setting below for direct extension chart analysis.", "idle");
      if (el.gdEvalBtn) el.gdEvalBtn.disabled = true;
      if (el.glConnectBtn) el.glConnectBtn.disabled = true;
      return;
    }
    try {
      const resp = await fetch("/api/gemini/status", { cache: "no-store" });
      if (!resp.ok) throw new Error("status failed");
      const data = await resp.json();
      geminiConfigured = Boolean(data.configured);
      if (data.decisionModel) decisionModel = String(data.decisionModel);
      if (data.liveModel) liveModel = String(data.liveModel);
      renderConfigState();
    } catch {
      geminiConfigured = false;
      setBadge(el.gdBadge, "OFFLINE", "idle");
      setStatus(el.gdStatus, "No local server detected. Direct Twelve Data scalping still works without a server.", "idle");
      setBadge(el.glBadge, "OFFLINE", "idle");
      setStatus(el.glStatus, "No local server detected for the Live 4 WebSocket bridge.", "idle");
      if (el.gdEvalBtn) el.gdEvalBtn.disabled = true;
      if (el.glConnectBtn) el.glConnectBtn.disabled = true;
    }
  }

  // Live 4 transcript helper (safe DOM creation only, no innerHTML).
  function appendTranscript(role, text, { append = false } = {}) {
    if (!el.glTranscript || !text) return;
    const empty = el.glTranscript.querySelector(".gl-transcript-empty");
    if (empty) empty.remove();

    if (append && activeTurnRole === role && activeTurnBody) {
      activeTurnBody.textContent += text;
      el.glTranscript.scrollTop = el.glTranscript.scrollHeight;
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "gl-msg " + (role === "user" ? "user" : "model");
    const roleLabel = document.createElement("span");
    roleLabel.className = "gl-msg-role";
    roleLabel.textContent = role === "user" ? "You" : "Gemini Live 4";
    const body = document.createElement("span");
    body.textContent = text;
    wrapper.appendChild(roleLabel);
    wrapper.appendChild(body);
    el.glTranscript.appendChild(wrapper);

    while (el.glTranscript.children.length > 40) {
      el.glTranscript.removeChild(el.glTranscript.firstChild);
    }

    activeTurnRole = role;
    activeTurnNode = wrapper;
    activeTurnBody = body;
    el.glTranscript.scrollTop = el.glTranscript.scrollHeight;
  }

  function resetActiveTurn() {
    activeTurnRole = null;
    activeTurnNode = null;
    activeTurnBody = null;
  }

  // Base64 helpers for raw 16-bit PCM little-endian audio.
  function float32ToPcm16Base64(float32) {
    const buffer = new ArrayBuffer(float32.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < float32.length; i += 1) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function decodePcm24Base64ToFloat32(base64) {
    const binary = atob(base64);
    const byteLen = binary.length - (binary.length % 2);
    const samples = new Float32Array(byteLen / 2);
    for (let i = 0; i < byteLen; i += 2) {
      let val = binary.charCodeAt(i) | (binary.charCodeAt(i + 1) << 8);
      if (val >= 0x8000) val -= 0x10000;
      samples[i / 2] = val / 0x8000;
    }
    return samples;
  }

  function ensurePlaybackContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!playbackCtx || playbackCtx.state === "closed") {
      playbackCtx = new AudioCtx({ sampleRate: 24000 });
      nextPlayTime = 0;
    }
    if (playbackCtx.state === "suspended") {
      playbackCtx.resume().catch(() => {});
    }
    return playbackCtx;
  }

  function clearPlaybackQueue() {
    for (const src of activeSources) {
      try { src.stop(); } catch {}
    }
    activeSources = [];
    if (playbackCtx && playbackCtx.state !== "closed") {
      nextPlayTime = playbackCtx.currentTime;
    } else {
      nextPlayTime = 0;
    }
  }

  function enqueuePcm24Audio(base64) {
    const ctx = ensurePlaybackContext();
    if (!ctx) return;
    let samples;
    try {
      samples = decodePcm24Base64ToFloat32(base64);
    } catch {
      return;
    }
    if (!samples.length) return;
    const audioBuffer = ctx.createBuffer(1, samples.length, 24000);
    audioBuffer.copyToChannel(samples, 0);
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime + 0.01, nextPlayTime);
    source.start(startAt);
    nextPlayTime = startAt + audioBuffer.duration;
    activeSources.push(source);
    source.onended = () => {
      activeSources = activeSources.filter((s) => s !== source);
    };
  }

  function stopMicCapture() {
    micActive = false;
    if (captureProcessor) {
      try { captureProcessor.disconnect(); } catch {}
      captureProcessor.onaudioprocess = null;
      captureProcessor = null;
    }
    if (captureSource) {
      try { captureSource.disconnect(); } catch {}
      captureSource = null;
    }
    if (micStream) {
      for (const track of micStream.getTracks()) {
        try { track.stop(); } catch {}
      }
      micStream = null;
    }
    if (captureCtx) {
      try { captureCtx.close(); } catch {}
      captureCtx = null;
    }
    if (el.glMicBtn) {
      el.glMicBtn.classList.remove("active");
      el.glMicBtn.setAttribute("aria-pressed", "false");
      el.glMicBtn.textContent = "Mic Off";
    }
  }

  async function startMicCapture() {
    if (!connected || micActive) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus(el.glStatus, "Microphone access is unavailable in this browser.", "warn");
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      setStatus(el.glStatus, "Web Audio API is unavailable in this browser.", "warn");
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      captureCtx = new AudioCtx({ sampleRate: 16000 });
      if (captureCtx.state === "suspended") await captureCtx.resume();
      captureSource = captureCtx.createMediaStreamSource(micStream);
      captureProcessor = captureCtx.createScriptProcessor(2048, 1, 1);
      captureProcessor.onaudioprocess = (event) => {
        if (!connected || !micActive) return;
        const input = event.inputBuffer.getChannelData(0);
        const encoded = float32ToPcm16Base64(input);
        sendLiveJson({ type: "audio", data: encoded });
      };
      captureSource.connect(captureProcessor);
      captureProcessor.connect(captureCtx.destination);
      micActive = true;
      if (el.glMicBtn) {
        el.glMicBtn.classList.add("active");
        el.glMicBtn.setAttribute("aria-pressed", "true");
        el.glMicBtn.textContent = "Mic Live";
      }
      setStatus(el.glStatus, "Microphone live (16 kHz PCM). Speak to Gemini Live 4.", "buy");
    } catch {
      stopMicCapture();
      setStatus(el.glStatus, "Microphone permission denied. You can still type questions below.", "warn");
    }
  }

  function setLiveControlsEnabled(enabled) {
    if (el.glMicBtn) el.glMicBtn.disabled = !enabled;
    if (el.glContextBtn) el.glContextBtn.disabled = !enabled || !latestSnapshot;
    if (el.glPromptInput) el.glPromptInput.disabled = !enabled;
    if (el.glSendBtn) el.glSendBtn.disabled = !enabled;
    if (el.glConnectBtn) {
      el.glConnectBtn.textContent = enabled ? "End Live" : "Start Live 4";
      el.glConnectBtn.disabled = !geminiConfigured && !enabled;
    }
  }

  function disconnectLive({ silent = false } = {}) {
    stopMicCapture();
    clearPlaybackQueue();
    resetActiveTurn();
    connected = false;
    const prev = ws;
    ws = null;
    if (prev && (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING)) {
      try { prev.close(); } catch {}
    }
    setLiveControlsEnabled(false);
    if (!silent) {
      if (geminiConfigured) {
        setBadge(el.glBadge, "READY", "ready");
        setStatus(el.glStatus, "Gemini Live 4 session ended.", "idle");
      } else {
        renderConfigState();
      }
    }
  }

  function connectLive() {
    if (connected || ws) {
      disconnectLive();
      return;
    }
    if (!geminiConfigured) {
      renderConfigState();
      return;
    }
    ensurePlaybackContext();
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/api/live`;

    setBadge(el.glBadge, "CONNECTING", "live");
    setStatus(el.glStatus, `Connecting to ${liveModel}…`, "live");
    if (el.glConnectBtn) {
      el.glConnectBtn.disabled = true;
      el.glConnectBtn.textContent = "Connecting…";
    }

    let socket;
    try {
      socket = new WebSocket(url);
    } catch {
      setBadge(el.glBadge, "ERROR", "err");
      setStatus(el.glStatus, "Could not open WebSocket to /api/live.", "err");
      renderConfigState();
      return;
    }
    ws = socket;

    socket.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data || ""));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "status") {
        if (msg.state === "connected") {
          connected = true;
          setLiveControlsEnabled(true);
          setBadge(el.glBadge, "LIVE", "buy");
          setStatus(el.glStatus, `${liveModel} connected. Toggle Mic Live or type a scalping question.`, "buy");
          const ctxSnap = buildCombinedContextSnapshot();
          if (ctxSnap) sendLiveJson({ type: "context", snapshot: ctxSnap });
        } else if (msg.state === "closed") {
          const hadReason = Boolean(msg.reason && String(msg.reason).trim());
          disconnectLive({ silent: hadReason });
          if (hadReason) {
            setBadge(el.glBadge, "CLOSED", "warn");
            setStatus(el.glStatus, String(msg.reason), "warn");
          }
        }
      } else if (msg.type === "audio" && typeof msg.data === "string") {
        enqueuePcm24Audio(msg.data);
      } else if (msg.type === "inputTranscript" && typeof msg.text === "string") {
        appendTranscript("user", msg.text, { append: true });
      } else if (msg.type === "outputTranscript" && typeof msg.text === "string") {
        appendTranscript("model", msg.text, { append: true });
      } else if (msg.type === "interrupted") {
        clearPlaybackQueue();
        resetActiveTurn();
      } else if (msg.type === "turnComplete") {
        resetActiveTurn();
      } else if (msg.type === "error") {
        if (msg.code === "MISSING_GEMINI_KEY") {
          geminiConfigured = false;
          disconnectLive({ silent: true });
          renderConfigState();
          return;
        }
        setBadge(el.glBadge, "ERROR", "err");
        setStatus(el.glStatus, msg.error || "Gemini Live 4 error.", "err");
      }
    });

    socket.addEventListener("close", () => {
      if (ws === socket) {
        disconnectLive();
      }
    });

    socket.addEventListener("error", () => {
      if (ws === socket) {
        setBadge(el.glBadge, "ERROR", "err");
        setStatus(el.glStatus, "Gemini Live 4 connection error.", "err");
        disconnectLive({ silent: true });
      }
    });
  }

  function sendPrompt() {
    if (!connected || !el.glPromptInput) return;
    const text = el.glPromptInput.value.trim();
    if (!text) return;
    if (sendLiveJson({ type: "text", text })) {
      appendTranscript("user", text, { append: false });
      resetActiveTurn();
      el.glPromptInput.value = "";
    }
  }

  // Bind events
  if (el.gdEvalBtn) {
    el.gdEvalBtn.addEventListener("click", () => {
      void evaluateDecision({ manual: true });
    });
  }

  if (el.glConnectBtn) {
    el.glConnectBtn.addEventListener("click", connectLive);
  }

  if (el.glMicBtn) {
    el.glMicBtn.addEventListener("click", () => {
      if (micActive) {
        stopMicCapture();
        setStatus(el.glStatus, "Microphone muted.", "ready");
      } else {
        void startMicCapture();
      }
    });
  }

  if (el.glContextBtn) {
    el.glContextBtn.addEventListener("click", () => {
      const snap = buildCombinedContextSnapshot();
      if (!snap) return;
      if (sendLiveJson({ type: "context", snapshot: snap })) {
        setStatus(el.glStatus, `Synced ${snap.symbol} ${snap.entryTf} snapshot to Live 4.`, "buy");
      }
    });
  }

  if (el.glSendBtn) {
    el.glSendBtn.addEventListener("click", sendPrompt);
  }

  if (el.glPromptInput) {
    el.glPromptInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        sendPrompt();
      }
    });
  }

  // Listen for fresh Twelve Data scans to auto-score Decision 2 & push context to Live 4.
  window.addEventListener("tvcc:twelvedata-result", (event) => {
    const snap = event?.detail?.snapshot;
    if (!snap || typeof snap !== "object") return;
    latestSnapshot = snap;
    if (el.glContextBtn) el.glContextBtn.disabled = !connected;
    if (connected) {
      sendLiveJson({ type: "context", snapshot: buildCombinedContextSnapshot() });
    }
    if (geminiConfigured) {
      void evaluateDecision({ manual: false });
    } else {
      resetDecisionUi("Set GEMINI_API_KEY in Settings > Secrets to score this Twelve Data setup with Gemini Decision 2.");
    }
  });

  window.addEventListener("pagehide", () => disconnectLive({ silent: true }));
  void refreshGeminiStatus();
})();
