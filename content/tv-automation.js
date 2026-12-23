// TradingView Gemini Chart Companion — Chart DOM Automation Engine (ISOLATED world)
// Performs verified DOM interactions (timeframes and indicators)
// using MutationObserver synchronization and WebSocket candle capture. Never places or executes trades.

(function () {
  if (typeof window === "undefined" || window.__tv_companion_automation_loaded__) return;
  window.__tv_companion_automation_loaded__ = true;

  const TIMEFRAME_CODES = {
    "1m": ["1", "1m", "1 minute", "1 min"],
    "5m": ["5", "5m", "5 minutes", "5 min"],
    "15m": ["15", "15m", "15 minutes", "15 min"],
    "30m": ["30", "30m", "30 minutes", "30 min"],
    "1h": ["60", "1h", "1 hour", "60 minutes"],
    "4h": ["240", "4h", "4 hours", "240 minutes"],
    "1D": ["1D", "D", "1 day", "Daily"],
    "1W": ["1W", "W", "1 week", "Weekly"],
    "1MO": ["1M", "M", "1 month", "Monthly"]
  };

  const INDICATOR_TERMS = {
    EMA: ["moving average exponential", "exponential moving average", "ma exp", "exp ma", "ema"],
    SMA: ["moving average simple", "moving average", "sma", "ma"],
    RSI: ["relative strength index", "rsi"],
    MACD: ["moving average convergence divergence", "macd"],
    BB: ["bollinger bands", "bb"],
    "BOLLINGER BANDS": ["bollinger bands", "bb"],
    VWAP: ["vwap", "volume weighted average price"],
    ATR: ["average true range", "atr"],
    STOCHASTIC: ["stochastic", "stoch"],
    VOLUME: ["volume", "vol"],
    SUPERTREND: ["supertrend"]
  };

  const FORBIDDEN_TRADE_SELECTOR = [
    "[data-name='buy-order-button']",
    "[data-name='sell-order-button']",
    "[data-name='buy-sell-buttons']",
    "[data-name*='order-panel']",
    "[data-name*='order-ticket']",
    "[data-name*='place-order']",
    "[data-name*='close-position']",
    "[data-name*='flatten']",
    "[data-name*='reverse']",
    "[data-name*='broker']"
  ].join(", ");

  const FORBIDDEN_TRADE_LABEL_RE = /^(buy|sell|place\s*order|submit\s*order|market\s*order|limit\s*order|close\s*position|flatten|reverse)\b/i;

  const latestFeedState = {
    activeInstrument: "",
    activeExchange: "",
    activeTimeframe: "",
    ohlc: null,
    visibleIndicators: [],
    quotes: [],
    candleSeries: null,
    updatedAt: 0
  };

  const TIMEFRAME_MIN_SWITCH_GAP_MS = 2000;
  const TIMEFRAME_SETTLE_MS = 900;
  const MIN_MODE_CAPTURE_CANDLES = 15;
  const MODE_CAPTURE_WAIT_MS = 10_000;
  const AUTOMATION_STEP_GAP_MS = 450;
  const MAX_PREMIUM_ADD_ATTEMPTS = 3;
  const MAX_FREE_PLAN_INDICATORS = 2;
  const INDICATOR_LIMIT_POPUP_RE = /\b(?:You(?:'|’| have)\s+applied\s+\d+\s+indicators?|maximum\s+(?:number\s+of\s+)?indicators?\b|maximum\s+available\s+on\s+your\s+plan|more\s+indicators?[,.\s-]+more\s+trading\s+possibilities|unlock\s+up\s+to\s+\d+\s+indicators?\s+per\s+chart|indicators?\s+per\s+chart\s+and\s+reveal|indicator\s+limit)\b/i;
  const feedListeners = new Set();
  let executionQueue = Promise.resolve();
  let automationRunToken = 0;
  let activeRunLog = null;
  let lastTimeframeSwitchAt = 0;

  // ============================================================================
  // Visible On-Page AI Cursor, Click Ripple, Keyboard HUD & Highlight
  // ============================================================================
  let hudLayer = null;
  let hudCursor = null;
  let hudKeyBadge = null;
  let switchingTimeframe = false;
  let cursorPos = { x: 240, y: 160 };
  let keyHudTimer = null;

  function canRenderVisualHud() {
    return typeof document !== "undefined" && typeof document.createElement === "function" &&
      Boolean(document.documentElement || document.body);
  }

  function visualDelay(ms) {
    return canRenderVisualHud() ? sleep(ms) : Promise.resolve();
  }

  function ensureVisualHud() {
    if (!canRenderVisualHud()) return null;
    const root = document.documentElement || document.body;
    if (!root || typeof root.appendChild !== "function") return null;

    if (!hudLayer || !hudLayer.parentNode) {
      if (!document.getElementById?.("tv-ai-automation-styles")) {
        const styleEl = document.createElement("style");
        styleEl.id = "tv-ai-automation-styles";
        styleEl.textContent = [
          "@keyframes tvAiRippleExpand { 0% { transform: translate(-50%, -50%) scale(0.25); opacity: 0.95; } 100% { transform: translate(-50%, -50%) scale(2.25); opacity: 0; } }",
          "#tv-ai-automation-layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; overflow: hidden; }",
          "#tv-ai-cursor { position: fixed; left: 0; top: 0; pointer-events: none; transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease; display: flex; align-items: flex-start; gap: 3px; opacity: 0; }",
          "#tv-ai-cursor-badge { background: #0ea5e9; color: #ffffff; font: 700 10px/1.2 system-ui, sans-serif; padding: 2px 5px; border-radius: 5px; box-shadow: 0 2px 8px rgba(14,165,233,0.45); margin-top: 10px; white-space: nowrap; }",
          ".tv-ai-click-ripple { position: fixed; width: 34px; height: 34px; border-radius: 9999px; border: 2.5px solid #38bdf8; background: rgba(56, 189, 248, 0.28); pointer-events: none; animation: tvAiRippleExpand 480ms ease-out forwards; box-shadow: 0 0 14px rgba(56, 189, 248, 0.55); }",
          ".tv-ai-highlight-box { position: fixed; border: 2px solid #38bdf8; border-radius: 6px; box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.25), 0 0 14px rgba(56, 189, 248, 0.45); pointer-events: none; transition: opacity 150ms ease; }",
          ".tv-ai-highlight-tag { position: absolute; top: -18px; left: 0; background: #0f172a; color: #e2e8f0; border: 1px solid currentColor; font: 700 10px/1.1 system-ui, sans-serif; padding: 2px 6px; border-radius: 4px; white-space: nowrap; }",
          "#tv-ai-key-hud { position: fixed; bottom: 22px; left: 50%; transform: translateX(-50%); background: rgba(15, 23, 42, 0.94); color: #f8fafc; border: 1px solid #38bdf8; border-radius: 8px; padding: 6px 12px; font: 600 12px/1.3 ui-monospace, system-ui, sans-serif; box-shadow: 0 6px 22px rgba(2, 6, 23, 0.55); pointer-events: none; opacity: 0; transition: opacity 160ms ease; white-space: nowrap; }",
          "#tv-smc-chart-overlay { position: fixed; top: 56px; right: 78px; max-width: 268px; background: rgba(10, 15, 26, 0.88); backdrop-filter: blur(8px); color: #f1f5f9; border: 1px solid rgba(148, 163, 184, 0.28); border-radius: 10px; padding: 8px 10px; font: 500 11px/1.35 system-ui, sans-serif; box-shadow: 0 8px 24px rgba(2, 6, 23, 0.45); pointer-events: auto; display: flex; flex-direction: column; gap: 4px; }",
          ".tv-smc-ov-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-weight: 700; font-size: 11px; border-bottom: 1px solid rgba(148, 163, 184, 0.16); padding-bottom: 4px; }",
          ".tv-smc-ov-head-right { display: flex; align-items: center; gap: 6px; }",
          ".tv-smc-ov-hide { background: rgba(148, 163, 184, 0.14); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.28); border-radius: 4px; padding: 1px 6px; font: 600 10px/1.3 system-ui, sans-serif; cursor: pointer; }",
          ".tv-smc-ov-hide:hover { background: rgba(244, 63, 94, 0.2); border-color: rgba(251, 113, 133, 0.45); color: #fecdd3; }",
          ".tv-smc-ov-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 10.5px; color: #cbd5e1; }",
          ".tv-smc-ov-bull { color: #34d399; font-weight: 700; }",
          ".tv-smc-ov-bear { color: #fb7185; font-weight: 700; }",
          ".tv-smc-ov-neutral { color: #f5b942; font-weight: 700; }",
          ".tv-smc-ov-sig { margin-top: 2px; padding: 4px 6px; border-radius: 6px; font-weight: 700; font-size: 10.5px; }",
          ".tv-smc-ov-sig.buy { background: rgba(16, 185, 129, 0.16); border: 1px solid rgba(45, 212, 164, 0.4); color: #34d399; }",
          ".tv-smc-ov-sig.sell { background: rgba(244, 63, 94, 0.16); border: 1px solid rgba(251, 113, 133, 0.4); color: #fb7185; }",
        ].join("\n");
        (document.head || root).appendChild(styleEl);
      }

      hudLayer = document.createElement("div");
      hudLayer.id = "tv-ai-automation-layer";
      hudLayer.setAttribute("aria-hidden", "true");

      hudCursor = document.createElement("div");
      hudCursor.id = "tv-ai-cursor";
      hudCursor.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="#0ea5e9" stroke="#ffffff" stroke-width="1.8"><path d="M4 3l15 9-6.5 1.8L9 20z"/></svg><span id="tv-ai-cursor-badge">AI</span>`;

      hudKeyBadge = document.createElement("div");
      hudKeyBadge.id = "tv-ai-key-hud";

      hudLayer.appendChild(hudCursor);
      hudLayer.appendChild(hudKeyBadge);
      root.appendChild(hudLayer);
    }
    return hudLayer;
  }

  function getSafeElementCoords(el, explicitCoords = null) {
    if (explicitCoords && Number.isFinite(explicitCoords.x) && Number.isFinite(explicitCoords.y)) {
      return { x: explicitCoords.x, y: explicitCoords.y };
    }
    const rect = typeof el?.getBoundingClientRect === "function"
      ? el.getBoundingClientRect()
      : { left: 240, top: 160, width: 80, height: 32 };
    return {
      x: Math.round((rect.left || 0) + (rect.width || 0) / 2),
      y: Math.round((rect.top || 0) + (rect.height || 0) / 2)
    };
  }

  async function moveVisualCursorTo(el, clientCoords = null) {
    const pos = getSafeElementCoords(el, clientCoords);
    cursorPos = pos;
    if (!ensureVisualHud() || !hudCursor) return pos;
    if (switchingTimeframe) {
      try { hudCursor.style.opacity = "0"; } catch (_) {}
      return pos;
    }
    try {
      hudCursor.style.opacity = "1";
      hudCursor.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    } catch (_) {}
    await visualDelay(140);
    return pos;
  }

  function showVisualClickRipple(x, y) {
    const layer = ensureVisualHud();
    if (!layer) return;
    try {
      const ripple = document.createElement("div");
      ripple.className = "tv-ai-click-ripple";
      ripple.style.left = `${x}px`;
      ripple.style.top = `${y}px`;
      layer.appendChild(ripple);
      setTimeout(() => { try { ripple.remove?.(); } catch (_) {} }, 520);
    } catch (_) {}
  }

  function highlightVisualElement(el, { color = "#38bdf8", label = "", durationMs = 850 } = {}) {
    const layer = ensureVisualHud();
    if (!layer || !el || typeof el.getBoundingClientRect !== "function") return null;
    try {
      const rect = el.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      const box = document.createElement("div");
      box.className = "tv-ai-highlight-box";
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${Math.max(12, rect.width + 6)}px`;
      box.style.height = `${Math.max(12, rect.height + 6)}px`;
      box.style.borderColor = color;
      box.style.color = color;
      if (label) {
        const tag = document.createElement("span");
        tag.className = "tv-ai-highlight-tag";
        tag.textContent = label;
        box.appendChild(tag);
      }
      layer.appendChild(box);
      setTimeout(() => { try { box.remove?.(); } catch (_) {} }, durationMs);
      return box;
    } catch (_) {
      return null;
    }
  }

  function showVisualKeyboardHud(text) {
    if (!ensureVisualHud() || !hudKeyBadge) return;
    try {
      hudKeyBadge.textContent = text;
      hudKeyBadge.style.opacity = "1";
      if (keyHudTimer) clearTimeout(keyHudTimer);
      keyHudTimer = setTimeout(() => {
        try { if (hudKeyBadge) hudKeyBadge.style.opacity = "0"; } catch (_) {}
      }, 1100);
    } catch (_) {}
  }

  function hideVisualCursorIdle() {
    try {
      if (hudCursor) hudCursor.style.opacity = "0.25";
    } catch (_) {}
  }

  function describeElement(el, fallback = "DOM element") {
    if (!el || typeof el !== "object") return fallback;
    const dn = el.getAttribute?.("data-name");
    const id = el.getAttribute?.("id");
    const aria = el.getAttribute?.("aria-label");
    const txt = (el.textContent || "").trim().slice(0, 28);
    if (id) return `#${id}`;
    if (dn) return `[data-name='${dn}']${txt ? " " + txt : ""}`;
    if (aria) return aria;
    return txt || fallback;
  }

  function recordAction(stepIndex, totalSteps, stepType, {
    actionName,
    targetElement = "TradingView chart",
    executionStatus = "EXECUTED",
    verificationStatus = "PENDING",
    detail = ""
  }) {
    const entry = {
      id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      actionName,
      stepType,
      targetElement,
      executionStatus,
      verificationStatus,
      detail,
      timestamp: Date.now()
    };
    if (Array.isArray(activeRunLog)) {
      activeRunLog.push(entry);
    }
    try {
      chrome?.runtime?.sendMessage?.({
        type: "TV_AUTOMATION_PROGRESS",
        stepIndex,
        totalSteps,
        stepType,
        status: verificationStatus === "FAILED" ? "FAILED" : "RUNNING",
        actionEntry: entry,
        actionLog: activeRunLog ? activeRunLog.slice(-20) : [entry]
      }).catch?.(() => {});
    } catch (_) {}
    return entry;
  }

  let activeOverlayData = null;
  let smcOverlayEl = null;
  let smcOverlayHidden = false;

  function normTickerOnly(sym) {
    return String(sym || "").toUpperCase().split(":").pop().replace(/[^A-Z0-9]/g, "");
  }

  function hideSmcOverlayFromUser() {
    smcOverlayHidden = true;
    if (smcOverlayEl) smcOverlayEl.style.display = "none";
    try {
      chrome?.runtime?.sendMessage?.({
        target: "worker",
        type: "SET_SMC_OVERLAY_ENABLED",
        enabled: false
      })?.catch?.(() => {});
    } catch (_) {}
  }

  function renderSmcChartOverlay(overlay, { forceShow = false } = {}) {
    if (forceShow) smcOverlayHidden = false;
    activeOverlayData = overlay || null;
    if (!canRenderVisualHud()) return;
    const layer = ensureVisualHud();
    if (!layer) return;

    if (smcOverlayHidden || !overlay || !overlay.symbol || !overlay.timeframe) {
      if (smcOverlayEl) smcOverlayEl.style.display = "none";
      return;
    }

    // Keep annotations strictly synchronized with the active TradingView symbol and timeframe
    const curSym = normTickerOnly(latestFeedState.activeInstrument);
    const ovSym = normTickerOnly(overlay.symbol);
    const curTf = normalizeTfLocal(latestFeedState.activeTimeframe);
    const ovTf = normalizeTfLocal(overlay.timeframe);
    if ((curSym && ovSym && curSym !== ovSym) || (curTf && ovTf && curTf !== ovTf)) {
      if (smcOverlayEl) smcOverlayEl.style.display = "none";
      return;
    }

    if (!smcOverlayEl || !smcOverlayEl.parentNode) {
      smcOverlayEl = document.createElement("div");
      smcOverlayEl.id = "tv-smc-chart-overlay";
      layer.appendChild(smcOverlayEl);
    }
    while (smcOverlayEl.firstChild) smcOverlayEl.removeChild(smcOverlayEl.firstChild);
    smcOverlayEl.style.display = "flex";

    const addRow = (leftText, rightText, cls = "") => {
      const row = document.createElement("div");
      row.className = "tv-smc-ov-row";
      const l = document.createElement("span");
      l.textContent = leftText;
      const r = document.createElement("span");
      r.textContent = rightText;
      if (cls) r.className = cls;
      row.appendChild(l);
      row.appendChild(r);
      smcOverlayEl.appendChild(row);
    };

    const head = document.createElement("div");
    head.className = "tv-smc-ov-head";
    const title = document.createElement("span");
    title.textContent = `SMC ${overlay.symbol} (${overlay.timeframe})`;
    const headRight = document.createElement("div");
    headRight.className = "tv-smc-ov-head-right";
    const dir = document.createElement("span");
    const dirStr = String(overlay.marketDirection || "SIDEWAYS");
    dir.textContent = dirStr.replaceAll("_", " ");
    dir.className = dirStr.includes("BULLISH") ? "tv-smc-ov-bull" : dirStr.includes("BEARISH") ? "tv-smc-ov-bear" : "tv-smc-ov-neutral";
    const hideBtn = document.createElement("button");
    hideBtn.className = "tv-smc-ov-hide";
    hideBtn.textContent = "Hide";
    hideBtn.setAttribute("type", "button");
    hideBtn.setAttribute("title", "Hide stats popup on screen");
    hideBtn.setAttribute("aria-label", "Hide stats popup");
    if (typeof hideBtn.addEventListener === "function") {
      hideBtn.addEventListener("click", (evt) => {
        evt?.stopPropagation?.();
        hideSmcOverlayFromUser();
      });
    } else {
      hideBtn.onclick = hideSmcOverlayFromUser;
    }
    headRight.appendChild(dir);
    headRight.appendChild(hideBtn);
    head.appendChild(title);
    head.appendChild(headRight);
    smcOverlayEl.appendChild(head);

    if (overlay.lastChoch) {
      addRow("CHoCH", `${overlay.lastChoch.direction} @ ${overlay.lastChoch.price}`, overlay.lastChoch.direction === "BULLISH" ? "tv-smc-ov-bull" : "tv-smc-ov-bear");
    } else if (overlay.lastBos) {
      addRow("BOS", `${overlay.lastBos.direction} @ ${overlay.lastBos.price}`, overlay.lastBos.direction === "BULLISH" ? "tv-smc-ov-bull" : "tv-smc-ov-bear");
    }
    if (overlay.lastSweep) {
      addRow("Sweep", `${overlay.lastSweep.poolType} @ ${overlay.lastSweep.level}`, overlay.lastSweep.type === "BULLISH_SWEEP" ? "tv-smc-ov-bull" : "tv-smc-ov-bear");
    }
    if (overlay.bslLevels?.[0]) addRow("BSL", String(overlay.bslLevels[0].price), "tv-smc-ov-bear");
    if (overlay.sslLevels?.[0]) addRow("SSL", String(overlay.sslLevels[0].price), "tv-smc-ov-bull");
    if (overlay.demandZones?.[0]) {
      const dz = overlay.demandZones[overlay.demandZones.length - 1];
      addRow(`Demand (${dz.status})`, `${dz.lower}-${dz.upper}`, "tv-smc-ov-bull");
    }
    if (overlay.supplyZones?.[0]) {
      const sz = overlay.supplyZones[overlay.supplyZones.length - 1];
      addRow(`Supply (${sz.status})`, `${sz.lower}-${sz.upper}`, "tv-smc-ov-bear");
    }
    if (overlay.signal) {
      const sigBox = document.createElement("div");
      sigBox.className = "tv-smc-ov-sig " + (overlay.signal.direction === "BUY" ? "buy" : "sell");
      const tps = [overlay.signal.takeProfit1, overlay.signal.takeProfit2, overlay.signal.takeProfit3].filter(Boolean).join("/");
      sigBox.textContent = `${overlay.signal.direction} @ ${overlay.signal.entryPrice} | SL ${overlay.signal.stopLoss}${tps ? ` | TP ${tps}` : ""}`;
      smcOverlayEl.appendChild(sigBox);
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "tradingview-live-feed") return;
    const d = event.data;
    const prevSym = normTickerOnly(latestFeedState.activeInstrument);
    const prevTf = normalizeTfLocal(latestFeedState.activeTimeframe);
    if (d.activeInstrument) latestFeedState.activeInstrument = d.activeInstrument;
    if (d.activeExchange) latestFeedState.activeExchange = d.activeExchange;
    if (d.activeTimeframe) latestFeedState.activeTimeframe = d.activeTimeframe;
    if ((d.activeInstrument && prevSym && normTickerOnly(d.activeInstrument) !== prevSym) ||
        (d.activeTimeframe && prevTf && normalizeTfLocal(d.activeTimeframe) !== prevTf)) {
      renderSmcChartOverlay(null);
    } else if (activeOverlayData) {
      renderSmcChartOverlay(activeOverlayData);
    }
    if (d.ohlc) latestFeedState.ohlc = d.ohlc;
    if (Array.isArray(d.visibleIndicators)) latestFeedState.visibleIndicators = d.visibleIndicators;
    if (Array.isArray(d.quotes) && d.quotes.length > 0) latestFeedState.quotes = d.quotes;
    if (d.candleSeries && Array.isArray(d.candleSeries.candles)) {
      latestFeedState.candleSeries = d.candleSeries;
    } else if (d.clearCandleSeries === true) {
      latestFeedState.candleSeries = null;
    }
    latestFeedState.updatedAt = Date.now();
    for (const cb of feedListeners) {
      try { cb(latestFeedState); } catch (_) {}
    }
  });

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function normalizeTfLocal(raw) {
    if (!raw || typeof raw !== "string") return "";
    const t = raw.trim();
    if (!t) return "";
    const upper = t.toUpperCase();
    if (/^\d+$/.test(upper)) {
      const n = parseInt(upper, 10);
      return n >= 60 && n % 60 === 0 ? `${n / 60}h` : `${n}m`;
    }
    if (t === "1M" || t === "M" || /^1\s*MO(?:NTH)?$/i.test(t) || /^MONTH$/i.test(t)) return "1MO";
    if (/^(?:D|1D|DAY|DAILY)$/i.test(t)) return "1D";
    if (/^(?:W|1W|WEEK|WEEKLY)$/i.test(t)) return "1W";
    const hMatch = t.match(/^(\d+)\s*(?:H|HR|HRS|HOUR|HOURS)$/i);
    if (hMatch) return `${hMatch[1]}h`;
    const mMatch = t.match(/^(\d+)\s*(?:M|MIN|MINS|MINUTE|MINUTES)$/i);
    if (mMatch) return `${mMatch[1]}m`;
    const dMatch = t.match(/^(\d+)\s*(?:D|DAY|DAYS)$/i);
    if (dMatch) return `${dMatch[1]}D`;
    const wMatch = t.match(/^(\d+)\s*(?:W|WK|WEEK|WEEKS)$/i);
    if (wMatch) return `${wMatch[1]}W`;
    return "";
  }

  function assertSafeTargetElement(el) {
    if (!el || typeof el !== "object") {
      throw new Error("Target DOM element is missing.");
    }
    if (typeof el.closest === "function" && el.closest(FORBIDDEN_TRADE_SELECTOR)) {
      throw new Error("Blocked unsafe interaction with TradingView order/trade execution element.");
    }
    const label = [
      el.getAttribute?.("data-name") || "",
      el.getAttribute?.("aria-label") || "",
      el.getAttribute?.("title") || "",
      (el.textContent || "").trim()
    ].join(" ").trim();
    if (FORBIDDEN_TRADE_LABEL_RE.test((el.textContent || "").trim()) ||
        /\b(buy-order|sell-order|place-order|submit-order|close-position)\b/i.test(label)) {
      throw new Error("Blocked unsafe trade button click: trade execution is strictly disabled.");
    }
  }

  async function clickElement(el, clientCoords = null, highlightOpts = null) {
    assertSafeTargetElement(el);
    try { el.scrollIntoView?.({ block: "center", inline: "center" }); } catch (_) {}
    try { el.focus?.(); } catch (_) {}
    if (highlightOpts) {
      highlightVisualElement(el, {
        color: highlightOpts.color || "#38bdf8",
        label: highlightOpts.label || "",
        durationMs: highlightOpts.durationMs || 750
      });
    } else {
      highlightVisualElement(el, { color: "#38bdf8", durationMs: 650 });
    }
    const pos = await moveVisualCursorTo(el, clientCoords);
    showVisualClickRipple(pos.x, pos.y);
    const rect = typeof el.getBoundingClientRect === "function"
      ? el.getBoundingClientRect()
      : { left: 0, top: 0, width: 100, height: 30 };
    const clientX = Number.isFinite(clientCoords?.x) ? clientCoords.x : (rect.left + rect.width / 2);
    const clientY = Number.isFinite(clientCoords?.y) ? clientCoords.y : (rect.top + rect.height / 2);
    const validView = (typeof Window !== "undefined" && window instanceof Window) ? window : undefined;
    const baseOpts = { bubbles: true, cancelable: true, clientX, clientY, button: 0 };
    if (validView) baseOpts.view = validView;

    let dispatchedClick = false;
    try {
      if (typeof PointerEvent === "function") {
        el.dispatchEvent(new PointerEvent("pointerdown", { ...baseOpts, pointerId: 1, pointerType: "mouse" }));
      }
      if (typeof MouseEvent === "function") {
        el.dispatchEvent(new MouseEvent("mousedown", baseOpts));
      }
      if (typeof PointerEvent === "function") {
        el.dispatchEvent(new PointerEvent("pointerup", { ...baseOpts, pointerId: 1, pointerType: "mouse" }));
      }
      if (typeof MouseEvent === "function") {
        el.dispatchEvent(new MouseEvent("mouseup", baseOpts));
        el.dispatchEvent(new MouseEvent("click", baseOpts));
        dispatchedClick = true;
      }
    } catch (_) {}

    if (!dispatchedClick) {
      if (typeof el.click === "function") {
        el.click();
      } else if (typeof el.dispatchEvent === "function") {
        el.dispatchEvent({ type: "click", bubbles: true, cancelable: true, clientX, clientY });
      }
    }
  }

  async function dblClickElement(el) {
    assertSafeTargetElement(el);
    highlightVisualElement(el, { color: "#38bdf8", durationMs: 650 });
    await moveVisualCursorTo(el);
    const pos = getSafeElementCoords(el);
    showVisualClickRipple(pos.x, pos.y);
    const validView = (typeof Window !== "undefined" && window instanceof Window) ? window : undefined;
    try {
      if (typeof MouseEvent === "function") {
        el.dispatchEvent(new MouseEvent("dblclick", validView ? { bubbles: true, cancelable: true, view: validView } : { bubbles: true, cancelable: true }));
        return;
      }
    } catch (_) {}
    if (typeof el.dispatchEvent === "function") {
      el.dispatchEvent({ type: "dblclick", bubbles: true, cancelable: true });
    } else {
      await clickElement(el);
    }
  }

  async function setInputValue(input, rawValue, label = "") {
    assertSafeTargetElement(input);
    const valueStr = String(rawValue ?? "");
    highlightVisualElement(input, { color: "#f59e0b", label: label || `Typing: ${valueStr}`, durationMs: 850 });
    showVisualKeyboardHud(`Keyboard: ${label ? label + " = " : ""}${valueStr}`);
    await moveVisualCursorTo(input);
    try { input.focus?.(); } catch (_) {}
    try {
      const proto = (typeof HTMLTextAreaElement !== "undefined" && input instanceof HTMLTextAreaElement)
        ? HTMLTextAreaElement.prototype
        : (typeof HTMLSelectElement !== "undefined" && input instanceof HTMLSelectElement)
          ? HTMLSelectElement.prototype
          : (typeof HTMLInputElement !== "undefined" ? HTMLInputElement.prototype : null);
      const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
      if (setter) setter.call(input, valueStr);
      else input.value = valueStr;
    } catch (_) {
      input.value = valueStr;
    }
    if (typeof InputEvent === "function") {
      input.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: valueStr, inputType: "insertText" }));
    } else if (typeof Event === "function") {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (typeof Event === "function") {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await visualDelay(90);
  }

  function pressKey(target, { key, code, keyCode, altKey = false } = {}) {
    if (!target) return;
    assertSafeTargetElement(target);
    showVisualKeyboardHud(`Key: ${altKey ? "Alt+" : ""}${key}`);
    if (typeof KeyboardEvent !== "function") return;
    const opts = {
      key,
      code: code || key,
      keyCode: keyCode || 0,
      which: keyCode || 0,
      altKey,
      bubbles: true,
      cancelable: true
    };
    target.dispatchEvent(new KeyboardEvent("keydown", opts));
    target.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  function waitForCondition(predicate, { timeoutMs = 4000, pollMs = 60 } = {}) {
    return new Promise((resolve) => {
      try {
        const immediate = predicate();
        if (immediate) {
          resolve(immediate);
          return;
        }
      } catch (_) {}

      let finished = false;
      let observer = null;
      let timer = null;
      let poller = null;

      const finish = (val) => {
        if (finished) return;
        finished = true;
        try { observer?.disconnect(); } catch (_) {}
        if (timer) clearTimeout(timer);
        if (poller) clearInterval(poller);
        resolve(val);
      };

      const check = () => {
        try {
          const val = predicate();
          if (val) finish(val);
        } catch (_) {}
      };

      try {
        const root = document.documentElement || document.body || document;
        if (typeof MutationObserver === "function" && root) {
          observer = new MutationObserver(check);
          observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
        }
      } catch (_) {}

      poller = setInterval(check, pollMs);
      timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  function extractToolbarTimeframeTextDom(el) {
    if (!el || typeof el !== "object") return "";
    const valAttr = el.getAttribute?.("data-value");
    if (valAttr) return valAttr.trim();
    const valNode = el.querySelector?.("[class*='value-']");
    if (valNode && valNode.textContent) return valNode.textContent.trim();
    return (el.textContent || "").trim();
  }

  function findActiveIntervalButtonDom() {
    const container = document.querySelector?.("#header-toolbar-intervals");
    if (!container) return document.querySelector?.("[data-name='time-interval-menu-button']") || null;
    const explicit = container.querySelector?.(
      "button[aria-checked='true'], button[aria-pressed='true'], button[data-active='true'], [aria-checked='true'], [aria-pressed='true'], [data-active='true']"
    );
    if (explicit) return explicit;
    const buttons = Array.from(container.querySelectorAll?.("button, [role='button'], [data-value]") || []);
    for (const btn of buttons) {
      const cls = typeof btn.className === "string" ? btn.className : (btn.getAttribute?.("class") || "");
      const tokens = cls.split(/\s+/).filter(Boolean);
      if (tokens.some((tok) => /^(?:isActive|active|isSelected|selected|isChecked|checked)(?:[-_]|$)/i.test(tok) && !/interactive/i.test(tok))) {
        return btn;
      }
    }
    const namedBtn = container.querySelector?.("[data-name='time-interval-menu-button']");
    if (namedBtn) return namedBtn;

    // Support modern TradingView DOM where selected TF renders inside <div class="value-...">1m</div>
    const valueNodes = Array.from(container.querySelectorAll?.("[class*='value-']") || []);
    const tfValueNodes = valueNodes.filter((v) => Boolean(normalizeTfLocal((v.textContent || "").trim())));
    if (tfValueNodes.length === 1) {
      return tfValueNodes[0].closest?.("button, [role='button'], [data-role='button'], [tabindex], [class*='button-']") || tfValueNodes[0];
    }
    for (const v of tfValueNodes) {
      const btn = v.closest?.("button, [role='button'], [data-role='button'], [class*='button-']") || v.parentElement;
      const cls = typeof btn?.className === "string" ? btn.className : (btn?.getAttribute?.("class") || "");
      if (/\bmenu[-_]/i.test(cls) || btn?.querySelector?.("[class*='arrow-']")) {
        return btn;
      }
    }

    const tfButtons = buttons.filter((b) => Boolean(normalizeTfLocal(extractToolbarTimeframeTextDom(b))));
    if (tfButtons.length === 1) return tfButtons[0];

    return document.querySelector?.("[data-name='time-interval-menu-button']") || null;
  }

  function readDomChartSummary() {
    const studies = [];
    const seenStudyNodes = new Set();
    const legendSeries = document.querySelector?.("[data-name='legend-series-item']");
    const studyNodes = Array.from(document.querySelectorAll?.("[data-name='legend-studies-item'], [data-name='legend-source-item']") || []);
    for (const node of studyNodes) {
      if (!node || seenStudyNodes.has(node)) continue;
      seenStudyNodes.add(node);
      if (node.getAttribute?.("data-name") === "legend-series-item" || node.closest?.("[data-name='legend-series-item']")) continue;
      if (node.querySelector?.("[data-name='legend-source-interval']") || node.querySelector?.("[data-name='legend-source-exchange']")) continue;

      const title = (node.querySelector?.("[data-name='legend-source-title']")?.textContent || "").trim();
      if (!title || (latestFeedState.activeInstrument && normalizeTfLocal(title) === "" && title.toUpperCase() === latestFeedState.activeInstrument.split(":").pop()?.toUpperCase())) continue;
      const vals = Array.from(node.querySelectorAll?.("[data-name='legend-value-item'], [class*='valueValue']") || [])
        .map((v) => (v.textContent || "").trim())
        .filter((txt) => txt && txt !== "∅" && !/^n\/a$/i.test(txt));
      studies.push({
        name: title,
        values: vals,
        status: vals.length > 0 ? "LOADED" : "LOADING",
        display: vals.length ? `${title}: ${vals.slice(0, 4).join(", ")}` : `${title} (loading)`,
        element: node
      });
    }

    // TradingView has changed the wrapper names across chart layouts. Fall
    // back to the visible study title nodes so EMA/RSI are still detected
    // before attempting another ADD action.
    const titleNodes = Array.from(document.querySelectorAll?.("[data-name='legend-source-title']") || []);
    for (const titleNode of titleNodes) {
      if (legendSeries && (titleNode === legendSeries || legendSeries.contains?.(titleNode))) continue;
      if (titleNode.closest?.("[data-name='legend-series-item']")) continue;
      const node = titleNode.closest?.("[data-name='legend-studies-item'], [data-name='legend-source-item']") || titleNode;
      if (seenStudyNodes.has(node)) continue;
      const title = (titleNode.textContent || "").trim();
      if (!title) continue;
      seenStudyNodes.add(node);
      const vals = Array.from(node.querySelectorAll?.("[data-name='legend-value-item'], [class*='valueValue']") || [])
        .map((v) => (v.textContent || "").trim())
        .filter((txt) => txt && txt !== "∅" && !/^n\/a$/i.test(txt));
      studies.push({
        name: title,
        values: vals,
        status: vals.length > 0 ? "LOADED" : "LOADING",
        display: vals.length ? `${title}: ${vals.slice(0, 4).join(", ")}` : `${title} (loading)`,
        element: node
      });
    }

    const legendSym = (legendSeries?.querySelector?.("[data-name='legend-source-title']")?.textContent || "").trim();
    const legendEx = (legendSeries?.querySelector?.("[data-name='legend-source-exchange']")?.textContent || "").replace(/^[·•\s]+|[·•\s]+$/g, "").trim();
    const legendIntRaw = (legendSeries?.querySelector?.("[data-name='legend-source-interval']")?.textContent || "")
      .replace(/^[·•|,;\s]+|[·•|,;\s]+$/g, "").trim();
    let legendTf = normalizeTfLocal(legendIntRaw);
    if (!legendTf && legendSeries) {
      const titleWrapText = (legendSeries.querySelector?.("[class*='titleWrapper']")?.textContent || "").trim();
      const dotMatch = titleWrapText.match(/[·•|]\s*(\d+\s*[smhdw]?|1\s*mo|D|W|M)\b/i);
      if (dotMatch) legendTf = normalizeTfLocal(dotMatch[1]);
    }

    const activeIntBtn = findActiveIntervalButtonDom();
    const toolbarTf = normalizeTfLocal(extractToolbarTimeframeTextDom(activeIntBtn));

    const headerSymEl = document.querySelector?.("#header-toolbar-symbol-search");
    const headerSym = (headerSymEl?.textContent || "").replace(/Symbol Search/i, "").trim().split(/\s+/)[0] || "";

    return {
      symbol: latestFeedState.activeInstrument || legendSym || headerSym || "",
      exchange: latestFeedState.activeExchange || legendEx || "",
      timeframe: toolbarTf || legendTf || latestFeedState.activeTimeframe || "",
      studies,
      visibleIndicators: studies.map((s) => s.display)
    };
  }

  async function syncAndCaptureChartState({ expectTimeframe = "", minSyncWaitMs = 0, timeoutMs = 1500 } = {}) {
    const startAt = Date.now();
    let syncPromise = null;
    if (timeoutMs > 0) {
      syncPromise = new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const onFeed = (feed) => {
          const activeTfMatch = normalizeTfLocal(feed.activeTimeframe) === expectTimeframe;
          const candleTfMatch = !expectTimeframe || !feed.candleSeries || normalizeTfLocal(feed.candleSeries.timeframe) === expectTimeframe;
          // An explicit cached-series SYNC can return requested candles while
          // the chart's active label is still settling. The series timeframe
          // is the relevant identity for this capture.
          if ((!expectTimeframe || activeTfMatch || normalizeTfLocal(feed.candleSeries?.timeframe) === expectTimeframe) &&
              candleTfMatch && (Date.now() - startAt) >= minSyncWaitMs) {
            cleanup(feed);
          }
        };
        const cleanup = (val) => {
          if (settled) return;
          settled = true;
          feedListeners.delete(onFeed);
          if (timer) clearTimeout(timer);
          resolve(val);
        };
        feedListeners.add(onFeed);
        timer = setTimeout(() => cleanup(latestFeedState), timeoutMs);
      });
    }

    try {
      window.postMessage({
        source: "tradingview-live-feed-control",
        action: "SYNC",
        timeframe: expectTimeframe || ""
      }, "*");
    } catch (_) {}

    if (syncPromise) await syncPromise;

    const dom = readDomChartSummary();
    const series = latestFeedState.candleSeries;
    // Strict timeframe guard: NEVER mislabel e.g. 1m candles under 15m or vice versa!
    const seriesTf = series ? normalizeTfLocal(series.timeframe) : "";
    const candlesMatchExpected = !expectTimeframe || seriesTf === expectTimeframe;
    const candles = (series && Array.isArray(series.candles) && candlesMatchExpected) ? series.candles.slice() : [];
    const lastQuote = Array.isArray(latestFeedState.quotes) && latestFeedState.quotes.length
      ? latestFeedState.quotes[latestFeedState.quotes.length - 1]
      : null;

    return {
      symbol: dom.symbol,
      exchange: dom.exchange,
      timeframe: candlesMatchExpected && expectTimeframe ? expectTimeframe : (dom.timeframe || expectTimeframe || ""),
      lastPrice: lastQuote?.price ?? (candles.length ? candles[candles.length - 1].close : null),
      ohlc: latestFeedState.ohlc,
      visibleIndicators: dom.visibleIndicators.length ? dom.visibleIndicators : latestFeedState.visibleIndicators,
      indicatorStates: dom.studies.map(({ name, values, status }) => ({ name, values, status })),
      candleCount: candles.length,
      latestCandle: candles.length ? candles[candles.length - 1] : null,
      candleSeries: candles.length > 0
        ? {
            symbol: series.symbol || dom.symbol,
            exchange: series.exchange || dom.exchange,
            timeframe: seriesTf || dom.timeframe,
            mode: "snapshot",
            candles,
            totalCount: candles.length,
            updatedAt: Date.now()
          }
        : null,
    };
  }

  async function captureTimeframeCandles(timeframe, timeoutMs = MODE_CAPTURE_WAIT_MS) {
    const expected = normalizeTfLocal(timeframe || latestFeedState.activeTimeframe);
    if (!expected) {
      const state = await syncAndCaptureChartState({ timeoutMs: 250 });
      return { ...state, candleDataReady: false, expectedTimeframe: "UNKNOWN" };
    }
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let state = null;
    do {
      const remaining = Math.max(1, deadline - Date.now());
      state = await syncAndCaptureChartState({
        expectTimeframe: expected || "",
        timeoutMs: Math.min(650, remaining)
      });
      const seriesTf = normalizeTfLocal(state.candleSeries?.timeframe || "");
      if (expected && seriesTf === expected && state.candleCount >= MIN_MODE_CAPTURE_CANDLES) {
        return { ...state, candleDataReady: true, expectedTimeframe: expected };
      }
      if (Date.now() >= deadline) break;
      await sleep(150);
    } while (Date.now() < deadline);

    return {
      ...(state || await syncAndCaptureChartState({ expectTimeframe: expected || "", timeoutMs: 250 })),
      candleDataReady: false,
      expectedTimeframe: expected || "UNKNOWN"
    };
  }

  function findIntervalMatchInContainer(container, targetTf, { toolbarOnly = false } = {}) {
    if (!container) return null;
    const accepted = TIMEFRAME_CODES[targetTf] || [targetTf];
    const acceptedLower = new Set(accepted.map((c) => c.toLowerCase()));
    const candidates = Array.from(container.querySelectorAll?.(
      "button, [role='button'], [role='menuitem'], [role='menuitemradio'], [data-role='menuitem'], [data-value], [role='option'], [class*='item-']"
    ) || []);
    if (toolbarOnly && candidates.length <= 1) return null;
    for (const el of candidates) {
      if (toolbarOnly) {
        const dn = el.getAttribute?.("data-name") || "";
        const hp = el.getAttribute?.("aria-haspopup") || "";
        if (dn === "time-interval-menu-button" || dn === "open-intervals-dialog" || hp === "menu" || hp === "listbox") {
          continue;
        }
      }
      const val = (el.getAttribute?.("data-value") || "").trim();
      const childText = (el.querySelector?.("[class*='value-'], [class*='label-']")?.textContent || "")
        .replace(/[★☆•·\s]+$/g, "").trim();
      const text = (childText || el.textContent || "").replace(/[★☆•·\s]+$/g, "").trim();
      const aria = (el.getAttribute?.("aria-label") || "").trim();
      if (val && (acceptedLower.has(val.toLowerCase()) || normalizeTfLocal(val) === targetTf)) {
        return el;
      }
      if (text && (acceptedLower.has(text.toLowerCase()) || normalizeTfLocal(text) === targetTf)) {
        return el;
      }
      if (aria && (acceptedLower.has(aria.toLowerCase()) || normalizeTfLocal(aria) === targetTf)) {
        return el;
      }
    }
    return null;
  }

  function findTimeframeMenuTrigger() {
    const container = document.querySelector?.("#header-toolbar-intervals");
    if (container) {
      const explicit = container.querySelector?.(
        "[data-name='open-intervals-dialog'], [data-name='time-interval-menu-button'], button[aria-haspopup='menu'], button[aria-haspopup='listbox']"
      );
      if (explicit) return explicit;
      const arrowChild = container.querySelector?.("[class*='arrow-'], [class*='caret-']");
      if (arrowChild) {
        const arrowBtn = arrowChild.closest?.("button, [role='button'], [data-role='button'], [tabindex], [class*='button-']") || arrowChild;
        if (arrowBtn) return arrowBtn;
      }
      const valChild = container.querySelector?.("[class*='value-']");
      if (valChild) {
        const valBtn = valChild.closest?.("button, [role='button'], [data-role='button'], [tabindex], [class*='button-']") || valChild;
        if (valBtn) return valBtn;
      }
      const btns = Array.from(container.querySelectorAll?.("button, [role='button']") || []);
      if (btns.length > 0) return btns[btns.length - 1];
      return container;
    }
    return document.querySelector?.("[data-name='time-interval-menu-button']") ||
      document.querySelector?.("[data-name='open-intervals-dialog']") ||
      null;
  }

  async function tryKeyboardIntervalDialog(targetTf, stepIndex, totalSteps) {
    const code = Object.entries(TIMEFRAME_CODES).find(([k]) => k === targetTf)?.[1]?.[0] || "";
    if (!code) return false;
    const focusTarget = document.querySelector?.("[data-name='pane-widget'] canvas, canvas") ||
      document.body ||
      document.documentElement;
    if (!focusTarget) return false;

    const firstKey = code[0];
    recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
      actionName: `Opening Change Interval dialog (${targetTf})`,
      targetElement: describeElement(focusTarget, "TradingView Chart"),
      executionStatus: "RETRYING",
      verificationStatus: "PENDING"
    });
    pressKey(focusTarget, { key: firstKey, code: `Key${firstKey.toUpperCase()}`, keyCode: firstKey.charCodeAt(0) });
    const dialog = await waitForCondition(() => document.querySelector?.(
      "[data-name='change-interval-dialog'], [role='dialog']"
    ), { timeoutMs: 450 });
    if (!dialog) return false;
    const inp = dialog.querySelector?.("input");
    if (!inp) return false;
    await setInputValue(inp, code, `Interval ${code}`);
    pressKey(inp, { key: "Enter", code: "Enter", keyCode: 13 });
    return true;
  }

  const TIMEFRAME_RANK = {
    "1m": 1,
    "5m": 5,
    "15m": 15,
    "30m": 30,
    "1h": 60,
    "4h": 240,
    "1D": 1440,
    "1W": 10080,
    "1MO": 43200
  };

  async function switchTimeframe(step, stepIndex = 0, totalSteps = 1) {
    const wasSwitchingTimeframe = switchingTimeframe;
    switchingTimeframe = true;
    try {
      if (hudCursor) hudCursor.style.opacity = "0";
      return await performTimeframeSwitch(step, stepIndex, totalSteps);
    } finally {
      switchingTimeframe = wasSwitchingTimeframe;
      if (hudCursor) hudCursor.style.opacity = "0";
    }
  }

  async function performTimeframeSwitch(step, stepIndex = 0, totalSteps = 1) {
    const targetTf = step.timeframe;
    const domBefore = readDomChartSummary();
    const feedTf = normalizeTfLocal(latestFeedState.activeTimeframe);
    const curTf = domBefore.timeframe || feedTf || "";
    const curRank = TIMEFRAME_RANK[curTf] || 0;
    const targetRank = TIMEFRAME_RANK[targetTf] || 0;
    if (step.upgradeOnly && curTf && curRank >= targetRank && targetRank > 0) {
      const verifiedBtn = findActiveIntervalButtonDom();
      if (verifiedBtn) {
        highlightVisualElement(verifiedBtn, { color: "#22c55e", label: `Higher TF: ${curTf}`, durationMs: 900 });
      }
      const state = await syncAndCaptureChartState({ expectTimeframe: curTf, timeoutMs: 250 });
      recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
        actionName: `Verify higher timeframe ${curTf} active`,
        targetElement: describeElement(verifiedBtn, "#header-toolbar-intervals"),
        executionStatus: "EXECUTED",
        verificationStatus: "VERIFIED",
        detail: `${curTf} active (${state.candleCount} candles)`
      });
      return {
        ok: true,
        type: "SWITCH_TIMEFRAME",
        timeframe: curTf,
        verified: true,
        alreadyActive: true,
        chartState: state
      };
    }
    if (domBefore.timeframe === targetTf && (!feedTf || feedTf === targetTf)) {
      const verifiedBtn = findActiveIntervalButtonDom();
      if (verifiedBtn) {
        highlightVisualElement(verifiedBtn, { color: "#22c55e", label: `Selected: ${targetTf}`, durationMs: 900 });
      }
      const state = await syncAndCaptureChartState({ expectTimeframe: targetTf, timeoutMs: 250 });
      recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
        actionName: `Verify ${targetTf} already selected`,
        targetElement: describeElement(verifiedBtn, "#header-toolbar-intervals"),
        executionStatus: "EXECUTED",
        verificationStatus: "VERIFIED",
        detail: `${targetTf} active (${state.candleCount} candles)`
      });
      return {
        ok: true,
        type: "SWITCH_TIMEFRAME",
        timeframe: targetTf,
        verified: true,
        alreadyActive: true,
        chartState: state
      };
    }

    const switchGap = Date.now() - lastTimeframeSwitchAt;
    const throttleMs = Math.max(0, TIMEFRAME_MIN_SWITCH_GAP_MS - switchGap);
    if (throttleMs > 0) {
      recordAction(stepIndex, totalSteps, "SETTLE", {
        actionName: `Waiting ${throttleMs}ms before switching to ${targetTf}`,
        targetElement: "TradingView chart",
        executionStatus: "EXECUTED",
        verificationStatus: "PENDING",
        detail: "Allowing the current timeframe chart and candles to settle"
      });
      await sleep(throttleMs);
    }
    lastTimeframeSwitchAt = Date.now();

    const toolbar = document.querySelector?.("#header-toolbar-intervals");
    let directBtn = findIntervalMatchInContainer(toolbar, targetTf, { toolbarOnly: true });
    if (directBtn) {
      recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
        actionName: `Clicking timeframe ${targetTf}`,
        targetElement: describeElement(directBtn, `#header-toolbar-intervals [${targetTf}]`),
        executionStatus: "EXECUTED",
        verificationStatus: "PENDING"
      });
      await clickElement(directBtn, null, { color: "#38bdf8", label: `Select ${targetTf}` });
    } else {
      const menuTrigger = findTimeframeMenuTrigger();
      if (!menuTrigger) {
        const kbStarted = await tryKeyboardIntervalDialog(targetTf, stepIndex, totalSteps);
        if (!kbStarted) {
          recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
            actionName: "Clicking timeframe selector",
            targetElement: "#header-toolbar-intervals",
            executionStatus: "FAILED",
            verificationStatus: "FAILED",
            detail: "Timeframe selector button not found"
          });
          throw new Error("TradingView timeframe selector (#header-toolbar-intervals) was not found.");
        }
      } else {
        const MENU_SELECTOR = "[data-name='intervals-menu'], [data-name='menu-inner'], [role='menu'], [role='listbox'], #overlap-manager-root [class*='menuWrap'], #overlap-manager-root [class*='menuBox'], [class*='menuWrap-'], [class*='menuBox-']";
        let menuEl = null;
        for (let attempt = 0; attempt < 2 && !menuEl; attempt++) {
          recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
            actionName: attempt === 0 ? "Clicking timeframe selector" : "Retrying timeframe selector",
            targetElement: describeElement(menuTrigger, "#header-toolbar-intervals"),
            executionStatus: attempt === 0 ? "EXECUTED" : "RETRYING",
            verificationStatus: "PENDING"
          });
          await clickElement(menuTrigger, null, { color: "#38bdf8", label: "Timeframe Selector" });
          menuEl = await waitForCondition(() => document.querySelector?.(MENU_SELECTOR), { timeoutMs: 2200 });
        }

        const item = findIntervalMatchInContainer(menuEl || document.querySelector?.("#overlap-manager-root") || null, targetTf);
        if (!item) {
          pressKey(document.body || document.documentElement, { key: "Escape", code: "Escape", keyCode: 27 });
          const kbStarted = !menuEl ? await tryKeyboardIntervalDialog(targetTf, stepIndex, totalSteps) : false;
          if (!kbStarted) {
            recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
              actionName: `Selecting ${targetTf}`,
              targetElement: `[data-name='intervals-menu'] -> ${targetTf}`,
              executionStatus: "FAILED",
              verificationStatus: "FAILED",
              detail: `Timeframe "${targetTf}" option missing`
            });
            throw new Error(`Timeframe option "${targetTf}" not found in TradingView interval selector.`);
          }
        } else {
          recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
            actionName: `Selecting ${targetTf}`,
            targetElement: describeElement(item, `Timeframe ${targetTf}`),
            executionStatus: "EXECUTED",
            verificationStatus: "PENDING"
          });
          await clickElement(item, null, { color: "#38bdf8", label: `Select ${targetTf}` });
        }
      }
    }

    let paywallHitTf = false;
    const verified = await waitForCondition(() => {
      if (findPremiumPaywallDialog()) {
        paywallHitTf = true;
        return true;
      }
      const domNow = readDomChartSummary();
      const wsTf = normalizeTfLocal(latestFeedState.activeTimeframe);
      return (domNow.timeframe === targetTf || wsTf === targetTf) ? true : false;
    }, { timeoutMs: 4500 });

    if (paywallHitTf) {
      await detectAndDismissPremiumModal(stepIndex, totalSteps, "SWITCH_TIMEFRAME", targetTf);
      const fallbackState = await syncAndCaptureChartState({ timeoutMs: 300 });
      return {
        ok: true,
        type: "SWITCH_TIMEFRAME",
        timeframe: fallbackState.timeframe || domBefore.timeframe || "15m",
        verified: false,
        premiumBlocked: true,
        fallbackUsed: "current_free_timeframe",
        chartState: fallbackState
      };
    }

    if (!verified) {
      recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
        actionName: `Verifying ${targetTf} is selected`,
        targetElement: "#header-toolbar-intervals",
        executionStatus: "EXECUTED",
        verificationStatus: "FAILED",
        detail: `Timed out waiting for DOM/WebSocket confirmation of ${targetTf}`
      });
      throw new Error(`Timed out verifying timeframe switch to "${targetTf}".`);
    }

    const activeBtn = findActiveIntervalButtonDom();
    if (activeBtn) {
      highlightVisualElement(activeBtn, { color: "#22c55e", label: `Verified: ${targetTf}`, durationMs: 1200 });
    }
    recordAction(stepIndex, totalSteps, "SWITCH_TIMEFRAME", {
      actionName: `Verifying ${targetTf} is selected`,
      targetElement: describeElement(activeBtn, `#header-toolbar-intervals [${targetTf}]`),
      executionStatus: "EXECUTED",
      verificationStatus: "VERIFIED",
      detail: `Confirmed active chart interval = ${targetTf}`
    });

    recordAction(stepIndex, totalSteps, "SETTLE", {
      actionName: `Letting ${targetTf} chart settle`,
      targetElement: "TradingView chart",
      executionStatus: "EXECUTED",
      verificationStatus: "VERIFIED",
      detail: `${TIMEFRAME_SETTLE_MS}ms settle before analysis`
    });
    await sleep(TIMEFRAME_SETTLE_MS);

    recordAction(stepIndex, totalSteps, "WAIT_CANDLES", {
      actionName: `Waiting for ${targetTf} candle data`,
      targetElement: "TradingView WebSocket stream",
      executionStatus: "EXECUTED",
      verificationStatus: "PENDING"
    });

    const chartState = await syncAndCaptureChartState({ expectTimeframe: targetTf, timeoutMs: 1400 });
    const candleHistoryReady = normalizeTfLocal(chartState.candleSeries?.timeframe || "") === targetTf &&
      chartState.candleCount >= MIN_MODE_CAPTURE_CANDLES;
    recordAction(stepIndex, totalSteps, "WAIT_CANDLES", {
      actionName: candleHistoryReady ? `Captured ${targetTf} candle history` : `Waiting for ${targetTf} candle history`,
      targetElement: "TradingView WebSocket candles[]",
      executionStatus: candleHistoryReady ? "EXECUTED" : "PENDING",
      verificationStatus: candleHistoryReady ? "VERIFIED" : "FAILED",
      detail: candleHistoryReady
        ? `${chartState.candleCount} matching ${targetTf} candle(s) synced`
        : `Only ${chartState.candleCount} matching ${targetTf} candle(s) synced; needs ${MIN_MODE_CAPTURE_CANDLES}. The required-mode capture will wait for more history.`
    });

    return {
      ok: true,
      type: "SWITCH_TIMEFRAME",
      timeframe: targetTf,
      verified: true,
      chartState
    };
  }

  function getMatchTerms(name, providedTerms = []) {
    const terms = new Set(Array.isArray(providedTerms) ? providedTerms.map((t) => String(t).toLowerCase()) : []);
    const upper = String(name || "").trim().toUpperCase();
    const canonical = /^EMA(?:$|[\s(\[])/.test(upper) ? "EMA" : upper;
    if (INDICATOR_TERMS[canonical]) {
      for (const t of INDICATOR_TERMS[canonical]) terms.add(t);
    }
    if (name) terms.add(String(name).trim().toLowerCase());
    return Array.from(terms);
  }

  function scoreIndicatorCandidate(text, terms) {
    const lower = String(text || "").trim().toLowerCase();
    if (!lower) return -1;
    let best = -1;
    for (const term of terms) {
      if (term === "ema" && /(?:^|[^a-z0-9])ema(?:\d+)?(?:$|[^a-z0-9])/i.test(lower)) {
        best = Math.max(best, 100);
        continue;
      }
      if (lower === term) best = Math.max(best, 100);
      else if (lower.startsWith(term)) best = Math.max(best, 75);
      else if (lower.includes(term)) best = Math.max(best, 40);
    }
    return best;
  }

  function extractCleanIndicatorTitle(el) {
    if (!el || typeof el !== "object") return "";
    const dataTitle = (el.getAttribute?.("data-title") || "").trim();
    if (dataTitle) return dataTitle;
    const titleNode = el.querySelector?.("[class*='title-'], [data-name*='title']");
    if (titleNode && titleNode.textContent) return titleNode.textContent.trim();
    return (el.textContent || "").trim();
  }

  function isElementLockedPremium(el) {
    if (!el || typeof el !== "object") return false;
    if (el.getAttribute?.("data-is-locked") === "true") return true;
    const aria = `${el.getAttribute?.("aria-label") || ""} ${el.getAttribute?.("title") || ""}`;
    if (/\b(upgrade|pro\s*plan|premium|unlock|paid)\b/i.test(aria)) return true;
    if (el.querySelector?.("[class*='lock'], [class*='crown'], [data-name*='lock'], [aria-label*='Upgrade' i]")) {
      return true;
    }
    return false;
  }

  function findCloseButton(dialog) {
    if (!dialog) return null;
    const explicit = dialog.querySelector?.(
      "[data-name='close'], button[aria-label*='Close' i], button[title*='Close' i], button[aria-label*='Dismiss' i]"
    );
    if (explicit) return explicit;
    const btns = Array.from(dialog.querySelectorAll?.("button, [role='button']") || []);
    return btns.find((b) => /^(?:close|dismiss|no thanks|maybe later|not now|cancel)$/i.test((b.textContent || "").trim())) || null;
  }

  async function closeDialogSafely(dialog) {
    const closeBtn = findCloseButton(dialog);
    if (closeBtn) {
      await clickElement(closeBtn, null, { color: "#64748b", label: "Close" });
    } else {
      pressKey(dialog || document.body || document.documentElement, { key: "Escape", code: "Escape", keyCode: 27 });
    }
    await waitForCondition(() => !document.querySelector?.("[data-name='indicators-dialog'], [data-name='indicator-properties-dialog'], [role='dialog']"), { timeoutMs: 1500 });
  }

  function isWorkingChartDialog(el) {
    if (!el || typeof el !== "object") return false;
    const dn = el.getAttribute?.("data-name") || "";
    if (["indicators-dialog", "indicator-properties-dialog", "properties-dialog", "change-interval-dialog", "intervals-menu"].includes(dn)) {
      return true;
    }
    if (el.querySelector?.("[data-role='search'], [data-name='submit-button'], [data-name='length'], [data-name='price-1']")) {
      return true;
    }
    return false;
  }

  function isIndicatorLimitPopup(dialog) {
    if (!dialog) return false;
    const text = `${dialog.getAttribute?.("data-name") || ""} ${dialog.textContent || ""}`;
    return INDICATOR_LIMIT_POPUP_RE.test(text);
  }

  function findPremiumPaywallDialog() {
    const explicit = document.querySelector?.(
      "[data-name*='upgrade'], [data-name*='paywall'], [data-name*='pricing'], [data-name*='trial'], [data-name*='gopro'], [data-name*='feature-limit'], [data-name*='indicator-limit'], [data-name*='plan-limit']"
    );
    if (explicit && !isWorkingChartDialog(explicit) && isIndicatorLimitPopup(explicit)) return explicit;

    const dialogs = Array.from(document.querySelectorAll?.(
      "[role='dialog'], #overlap-manager-root [class*='dialog']"
    ) || []);
    const PAYWALL_RE = /\b(upgrade\s*(?:now|to)|go\s*pro|start\s+(?:\d+-day\s+)?free\s+trial|unlock\s+with|more\s+indicators\s+per\s+chart|indicators?\s+per\s+chart\s+on\s+(?:basic|free)|pricing\s+plans?|paid\s+plan|essential|plus\s+plan|premium\s+plan)\b/i;
    for (const d of dialogs) {
      if (!d || isWorkingChartDialog(d)) continue;
      if (isIndicatorLimitPopup(d)) return d;
      if (PAYWALL_RE.test(d.textContent || "")) return d;
    }
    if (explicit && !isWorkingChartDialog(explicit)) return explicit;
    return null;
  }

  async function detectAndDismissPremiumModal(stepIndex, totalSteps, stepType, featureLabel = "feature") {
    const modal = findPremiumPaywallDialog();
    if (!modal) return { premiumBlocked: false, indicatorLimitReached: false };

    const indicatorLimitReached = isIndicatorLimitPopup(modal);
    const snippet = (modal.textContent || "").trim().replace(/\s+/g, " ").slice(0, 90);
    recordAction(stepIndex, totalSteps, stepType, {
      actionName: indicatorLimitReached
        ? `Closing TradingView indicator-limit prompt (${featureLabel})`
        : `Closing TradingView upgrade prompt (${featureLabel})`,
      targetElement: describeElement(modal, "TradingView Upgrade Modal"),
      executionStatus: "EXECUTED",
      verificationStatus: "PREMIUM_BLOCKED",
      detail: indicatorLimitReached
        ? `Plan indicator limit reached; closing prompt instead of retrying (${snippet || featureLabel})`
        : (snippet || "Premium feature unavailable on current TradingView plan; switching method")
    });
    highlightVisualElement(modal, { color: "#f59e0b", label: "Premium Prompt — Closing", durationMs: 900 });

    const closeBtn = findCloseButton(modal);
    if (closeBtn) {
      await clickElement(closeBtn, null, { color: "#f59e0b", label: "Dismiss Upgrade" });
    } else {
      pressKey(modal, { key: "Escape", code: "Escape", keyCode: 27 });
      pressKey(document.body || document.documentElement, { key: "Escape", code: "Escape", keyCode: 27 });
    }
    await waitForCondition(() => !findPremiumPaywallDialog(), { timeoutMs: 1200 });
    return {
      premiumBlocked: true,
      indicatorLimitReached,
      reason: snippet || "TradingView premium feature gate dismissed"
    };
  }

  async function addIndicator(step, stepIndex = 0, totalSteps = 1) {
    for (let attempt = 1; attempt <= MAX_PREMIUM_ADD_ATTEMPTS; attempt++) {
      const result = await addIndicatorOnce(step, stepIndex, totalSteps, attempt);
      if (!result?.premiumBlocked) return result;
      if (result.indicatorLimitReached) {
        recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
          actionName: `Indicator plan limit reached for ${step.name}; continuing next step`,
          targetElement: result?.targetElement || "Indicators dialog",
          executionStatus: "EXECUTED",
          verificationStatus: "PREMIUM_BLOCKED",
          detail: `${result?.reason || "Upgrade prompt dismissed"}; existing studies were left unchanged`
        });
        return {
          ...result,
          ok: true,
          verified: true,
          skipped: true,
          continueSequence: true,
          attempts: attempt,
          fallbackUsed: "websocket_candle_math"
        };
      }
      if (attempt === MAX_PREMIUM_ADD_ATTEMPTS) {
        recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
          actionName: `${step.name} blocked by plan after ${attempt} attempt(s)`,
          targetElement: result?.targetElement || "Indicators dialog",
          executionStatus: "EXECUTED",
          verificationStatus: "PREMIUM_BLOCKED",
          detail: `${result?.reason || "Upgrade prompt dismissed"}; using chart and locally calculated OHLCV evidence`
        });
        return { ...result, attempts: attempt, verified: false, fallbackUsed: "websocket_candle_math" };
      }
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: `Retrying ${step.name} after closing upgrade prompt (${attempt}/${MAX_PREMIUM_ADD_ATTEMPTS})`,
        targetElement: "Indicators dialog",
        executionStatus: "RETRYING",
        verificationStatus: "PREMIUM_BLOCKED",
        detail: "Upgrade/essential-plan prompt closed; retrying the requested free indicator"
      });
      await sleep(300);
    }
    return { ok: false, type: "ADD_INDICATOR", name: step.name, verified: false, error: "Indicator application failed." };
  }

  async function addIndicatorOnce(step, stepIndex = 0, totalSteps = 1, attempt = 1) {
    const terms = getMatchTerms(step.name, step.matchTerms);
    let beforeDom = readDomChartSummary();
    let feedIndicators = Array.isArray(latestFeedState.visibleIndicators)
      ? latestFeedState.visibleIndicators
      : [];
    const findExistingMatch = () => {
      const feedMatch = feedIndicators.find((value) => scoreIndicatorCandidate(value, terms) >= 40) || "";
      return beforeDom.studies.find((s) => scoreIndicatorCandidate(s.name, terms) >= 40)
        || (feedMatch ? { name: String(feedMatch).split(":")[0].trim() || step.name, display: String(feedMatch), element: null } : null);
    };
    let existingMatch = findExistingMatch();
    let preflightChartState = null;

    // Refresh the visible legend/feed before any indicator interaction. A single
    // existing study is enough to skip the indicator step entirely.
    if (!existingMatch) {
      preflightChartState = await syncAndCaptureChartState({ timeoutMs: 450 });
      beforeDom = readDomChartSummary();
      feedIndicators = Array.isArray(latestFeedState.visibleIndicators)
        ? latestFeedState.visibleIndicators
        : [];
      existingMatch = findExistingMatch();
    }

    const observedStudies = [...beforeDom.studies.map((study) => study.name), ...feedIndicators]
      .map((name) => String(name || "").trim()).filter(Boolean);
    const knownIndicatorCount = Math.max(beforeDom.studies.length, feedIndicators.length);
    if (observedStudies.length > 0 || knownIndicatorCount > 0) {
      const chartState = preflightChartState || await syncAndCaptureChartState({ timeoutMs: 250 });
      const existingNames = [...new Set(observedStudies)];
      const atFreePlanLimit = knownIndicatorCount >= MAX_FREE_PLAN_INDICATORS;
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: atFreePlanLimit
          ? `Skipping indicator step; free-plan limit is ${MAX_FREE_PLAN_INDICATORS}`
          : "Skipping indicator step; existing study detected",
        targetElement: "TradingView chart legend",
        executionStatus: "EXECUTED",
        verificationStatus: "VERIFIED",
        detail: `${existingNames.join(", ") || "Existing study"} already applied. The Indicators button was not clicked and existing studies were left unchanged.`
      });
      return {
        ok: true,
        type: "ADD_INDICATOR",
        name: step.name,
        alreadyPresent: Boolean(existingMatch),
        skipped: true,
        verified: true,
        continueSequence: true,
        verificationMethod: "tradingview_legend_or_feed",
        reason: "Indicator action skipped because a study is already applied.",
        chartState
      };
    }

    if (knownIndicatorCount >= MAX_FREE_PLAN_INDICATORS) {
      const chartState = preflightChartState || await syncAndCaptureChartState({ timeoutMs: 250 });
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: `Skipping indicator step; free-plan limit is ${MAX_FREE_PLAN_INDICATORS}`,
        targetElement: "TradingView chart legend",
        executionStatus: "EXECUTED",
        verificationStatus: "VERIFIED",
        detail: "No indicator control was opened."
      });
      return { ok: true, type: "ADD_INDICATOR", name: step.name, skipped: true, verified: true, continueSequence: true, chartState };
    }

    const beforeTotal = beforeDom.studies.length;
    const beforeMatches = beforeDom.studies.filter((study) => scoreIndicatorCandidate(study.name, terms) >= 40).length;

    const indContainer = document.querySelector?.("#header-toolbar-indicators");
    const indInnerBtn = indContainer?.querySelector?.("button, [role='button']");
    const indBtn = indInnerBtn || indContainer || document.querySelector?.(
      "[data-name='open-indicators-dialog'], " +
      "[data-name='indicators-dialog-button'], " +
      "button[aria-label*='Indicators' i], " +
      "button[title*='Indicators' i]"
    );

    let dialog = null;
    for (let openAttempt = 0; openAttempt < 2 && !dialog; openAttempt++) {
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: openAttempt === 0
          ? `Opening Indicators panel (attempt ${attempt})`
          : `Retrying Indicators panel (attempt ${attempt})`,
        targetElement: describeElement(indBtn, "#header-toolbar-indicators"),
        executionStatus: openAttempt === 0 ? "EXECUTED" : "RETRYING",
        verificationStatus: "PENDING",
        detail: step.patternReason ? `Pattern-based indicator rationale: ${step.patternReason}` : "Indicator requested after Gemini chart analysis."
      });
      if (indBtn) {
        await clickElement(indBtn, null, { color: "#38bdf8", label: "Indicators" });
      } else {
        pressKey(document.body || document.documentElement, { key: "/", code: "Slash", keyCode: 191 });
      }
      dialog = await waitForCondition(() => document.querySelector?.("[data-name='indicators-dialog'], [role='dialog']"), { timeoutMs: 2500 });
      const paywallOnOpen = await detectAndDismissPremiumModal(stepIndex, totalSteps, "ADD_INDICATOR", "Indicators");
      if (paywallOnOpen.premiumBlocked) {
        const chartState = await syncAndCaptureChartState({ timeoutMs: 300 });
        return {
          ok: true,
          type: "ADD_INDICATOR",
          name: step.name,
          verified: false,
          premiumBlocked: true,
          indicatorLimitReached: Boolean(paywallOnOpen.indicatorLimitReached),
          reason: paywallOnOpen.reason || "Upgrade prompt shown when opening Indicators",
          fallbackUsed: "websocket_candle_math",
          chartState
        };
      }
    }

    if (!dialog) {
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: "Opening Indicators panel",
        targetElement: "#header-toolbar-indicators",
        executionStatus: "FAILED",
        verificationStatus: "FAILED",
        detail: "Indicators dialog failed to open"
      });
      throw new Error(`Could not open TradingView Indicators dialog for "${step.name}".`);
    }

    let selectedLockedFallback = false;
    let selectedLimitReached = false;
    try {
      const searchInput = dialog.querySelector?.("[data-role='search'], input[type='search'], input[placeholder*='Search' i], input");
      if (searchInput) {
        const searchTerm = step.query || step.name;
        recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
          actionName: `Searching indicator: ${searchTerm}`,
          targetElement: describeElement(searchInput, "Indicators search box"),
          executionStatus: "EXECUTED",
          verificationStatus: "PENDING"
        });
        await setInputValue(searchInput, searchTerm, `Search: ${searchTerm}`);
        await visualDelay(180);
      }

      const targetItem = await waitForCondition(() => {
        const items = Array.from(dialog.querySelectorAll?.(
          "[data-role='list-item'], [data-name*='indicator-item'], [role='option'], [data-title], [class*='item-'], [class*='title']"
        ) || []);
        let bestEl = null;
        let bestScore = -1;
        for (const el of items) {
          if (isElementLockedPremium(el)) continue;
          const cleanTitle = extractCleanIndicatorTitle(el);
          let score = scoreIndicatorCandidate(cleanTitle, terms);
          if (score < 40) continue;
          // Strongly prefer official TradingView built-ins (no author badge & exact case match) over community scripts
          if (step.query && cleanTitle === step.query) score += 25;
          if (!el.querySelector?.("[class*='author'], [class*='Author']")) score += 10;
          if (score > bestScore) {
            bestScore = score;
            bestEl = el;
          }
        }
        return bestScore >= 40 ? bestEl : null;
      }, { timeoutMs: 3200 });

      if (!targetItem) {
        recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
          actionName: `Selecting indicator: ${step.name}`,
          targetElement: "Indicators search results",
          executionStatus: "FAILED",
          verificationStatus: "FAILED",
          detail: `"${step.name}" not found in free search results`
        });
        throw new Error(`Indicator "${step.name}" was not found in Indicators search results.`);
      }

      const cleanItemTitle = extractCleanIndicatorTitle(targetItem).slice(0, 40);
      const clickTarget = targetItem.closest?.("[data-role='list-item'], [role='option'], [class*='item-']") || targetItem;
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: `Selecting ${cleanItemTitle || step.name}`,
        targetElement: describeElement(clickTarget, cleanItemTitle || step.name),
        executionStatus: "EXECUTED",
        verificationStatus: "PENDING"
      });
      await clickElement(clickTarget, null, { color: "#38bdf8", label: `Add ${step.name}` });
      await visualDelay(150);
      const paywallAfterClick = await detectAndDismissPremiumModal(stepIndex, totalSteps, "ADD_INDICATOR", step.name);
      if (paywallAfterClick.premiumBlocked) {
        selectedLockedFallback = true;
        selectedLimitReached = Boolean(paywallAfterClick.indicatorLimitReached);
      }
    } finally {
      await closeDialogSafely(dialog);
    }

    if (selectedLockedFallback) {
      const chartState = await syncAndCaptureChartState({ timeoutMs: 300 });
      return {
        ok: true,
        type: "ADD_INDICATOR",
        name: step.name,
        verified: false,
        premiumBlocked: true,
        indicatorLimitReached: selectedLimitReached,
        reason: `Upgrade prompt shown after selecting ${step.name}`,
        fallbackUsed: "websocket_candle_math",
        chartState
      };
    }

    let paywallHitWhileWaiting = false;
    const addedStudy = await waitForCondition(() => {
      if (findPremiumPaywallDialog()) {
        paywallHitWhileWaiting = true;
        return true;
      }
      const domNow = readDomChartSummary();
      const matching = domNow.studies.filter((s) => scoreIndicatorCandidate(s.name, terms) >= 40);
      if (domNow.studies.length > beforeTotal || matching.length > beforeMatches || (matching.length >= 1 && beforeMatches === 0)) {
        return matching[matching.length - 1] || domNow.studies[domNow.studies.length - 1] || true;
      }
      return null;
    }, { timeoutMs: 5000 });

      if (paywallHitWhileWaiting) {
        const closed = await detectAndDismissPremiumModal(stepIndex, totalSteps, "ADD_INDICATOR", step.name);
        const chartState = await syncAndCaptureChartState({ timeoutMs: 300 });
        return {
          ok: true,
          type: "ADD_INDICATOR",
          name: step.name,
          verified: false,
          premiumBlocked: true,
          indicatorLimitReached: Boolean(closed.indicatorLimitReached),
          reason: closed.reason || "Upgrade prompt shown while waiting for indicator",
          fallbackUsed: "websocket_candle_math",
          chartState
        };
      }

    if (!addedStudy) {
      const chartState = await syncAndCaptureChartState({ timeoutMs: 400 });
      recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
        actionName: `Waiting for visual verification: ${step.name}`,
        targetElement: "TradingView chart pane",
        executionStatus: "EXECUTED",
        verificationStatus: "PENDING_VISUAL",
        detail: `${step.name} click completed; legend/DOM did not confirm it. Gemini Live will inspect the screen.`
      });
      return {
        ok: true,
        type: "ADD_INDICATOR",
        name: step.name,
        verified: false,
        requiresVisualVerification: true,
        continueSequence: true,
        verificationMethod: "gemini_live_visual_pending",
        chartState
      };
    }

    if (addedStudy?.element) {
      highlightVisualElement(addedStudy.element, { color: "#22c55e", label: `Added: ${addedStudy.name}`, durationMs: 1200 });
    }
    recordAction(stepIndex, totalSteps, "ADD_INDICATOR", {
      actionName: `Waiting for visual verification: ${step.name}`,
      targetElement: describeElement(addedStudy?.element, `[data-name='legend-studies-item'] ${step.name}`),
      executionStatus: "EXECUTED",
      verificationStatus: "PENDING_VISUAL",
      detail: `${addedStudy?.name || step.name} found in legend; Gemini Live must confirm it is actually visible`
    });

    let configResult = null;
    if (step.params && Object.keys(step.params).length > 0) {
      configResult = await configureIndicator({
        type: "CONFIGURE_INDICATOR",
        indicatorName: step.name,
        matchTerms: terms,
        instanceIndex: -1,
        params: step.params
      }, stepIndex, totalSteps);
    }

    const chartState = configResult?.chartState || await syncAndCaptureChartState({ timeoutMs: 500 });
    return {
      ok: true,
      type: "ADD_INDICATOR",
      name: step.name,
      paramsApplied: configResult?.params || null,
      verified: false,
      requiresVisualVerification: true,
      continueSequence: true,
      verificationMethod: "gemini_live_visual_pending",
      chartState
    };
  }

  function findMatchingInputsTab(dialog) {
    const tabs = Array.from(dialog?.querySelectorAll?.("[id='inputs'], [data-name='inputs'], [role='tab'], button") || []);
    return tabs.find((el) => /^inputs$/i.test((el.textContent || el.getAttribute?.("data-name") || "").trim())) || null;
  }

  function findSubmitButton(dialog) {
    const explicit = dialog?.querySelector?.("[data-name='submit-button'], [data-name='ok-button'], button[type='submit']");
    if (explicit) return explicit;
    const buttons = Array.from(dialog?.querySelectorAll?.("button") || []);
    return buttons.find((b) => /^(ok|apply|save)$/i.test((b.textContent || "").trim())) || null;
  }

  async function applyIndicatorParamsToDialog(dialog, params, paramAliases = {}) {
    const entries = Object.entries(params || {});
    if (entries.length === 0) return [];
    const applied = [];

    const allInputs = Array.from(dialog.querySelectorAll?.("input, select") || [])
      .filter((el) => el.type !== "hidden" && el.type !== "search" && el.getAttribute?.("data-role") !== "search");

    for (const [paramKey, paramVal] of entries) {
      const keyLower = paramKey.toLowerCase();
      const aliasTerms = Array.isArray(paramAliases[paramKey])
        ? paramAliases[paramKey].map((a) => a.toLowerCase())
        : [keyLower, keyLower.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()];

      let matchedInput = null;
      for (const inp of allInputs) {
        const attrText = [
          inp.getAttribute?.("name") || "",
          inp.getAttribute?.("data-name") || "",
          inp.getAttribute?.("aria-label") || ""
        ].join(" ").toLowerCase();
        if (aliasTerms.some((term) => attrText.includes(term))) {
          matchedInput = inp;
          break;
        }
        const row = inp.closest?.("[data-name*='row'], [class*='row'], [class*='cell'], tr, label") || inp.parentElement;
        const rowText = (row?.textContent || "").toLowerCase();
        if (rowText && aliasTerms.some((term) => rowText.includes(term))) {
          matchedInput = inp;
          break;
        }
      }

      if (!matchedInput && allInputs.length > 0) {
        matchedInput = allInputs.find((inp) => !applied.some((a) => a.input === inp)) || allInputs[0];
      }

      if (matchedInput) {
        await setInputValue(matchedInput, paramVal, paramKey);
        applied.push({ key: paramKey, value: paramVal, input: matchedInput });
      }
    }

    if (applied.length === 0) {
      throw new Error("No configurable indicator parameter inputs were found in settings dialog.");
    }
    return applied.map(({ key, value }) => ({ key, value }));
  }

  async function configureIndicator(step, stepIndex = 0, totalSteps = 1) {
    const terms = getMatchTerms(step.indicatorName, step.matchTerms);
    const domBefore = readDomChartSummary();
    const matchingStudies = domBefore.studies.filter((s) => scoreIndicatorCandidate(s.name, terms) >= 40);
    if (matchingStudies.length === 0) {
      throw new Error(`Indicator "${step.indicatorName}" is not on the TradingView chart legend.`);
    }

    const targetStudy = step.instanceIndex < 0
      ? matchingStudies[matchingStudies.length - 1]
      : (matchingStudies[step.instanceIndex] || matchingStudies[0]);

    const studyEl = targetStudy.element;
    highlightVisualElement(studyEl, { color: "#38bdf8", label: `Configure ${step.indicatorName}`, durationMs: 800 });
    if (typeof MouseEvent === "function") {
      studyEl.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      studyEl.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    }

    const settingsBtn = studyEl.querySelector?.(
      "[data-name='legend-settings-action'], button[aria-label*='Settings' i], button[title*='Settings' i]"
    );
    const btnRect = typeof settingsBtn?.getBoundingClientRect === "function" ? settingsBtn.getBoundingClientRect() : null;
    const settingsBtnVisible = Boolean(settingsBtn && (!btnRect || (btnRect.width > 0 && btnRect.height > 0)));
    recordAction(stepIndex, totalSteps, "CONFIGURE_INDICATOR", {
      actionName: `Opening settings for ${step.indicatorName}`,
      targetElement: describeElement(settingsBtnVisible ? settingsBtn : studyEl, `[data-name='legend-settings-action']`),
      executionStatus: "EXECUTED",
      verificationStatus: "PENDING"
    });

    if (settingsBtnVisible) {
      await clickElement(settingsBtn, null, { color: "#38bdf8", label: "Settings" });
    } else {
      const titleEl = studyEl.querySelector?.("[data-name='legend-source-title']") || studyEl;
      await dblClickElement(titleEl);
    }

    const dialog = await waitForCondition(() => document.querySelector?.(
      "[data-name='indicator-properties-dialog'], [data-name='properties-dialog'], [role='dialog']"
    ), { timeoutMs: 3000 });
    if (!dialog) {
      recordAction(stepIndex, totalSteps, "CONFIGURE_INDICATOR", {
        actionName: `Opening settings for ${step.indicatorName}`,
        targetElement: "[data-name='indicator-properties-dialog']",
        executionStatus: "FAILED",
        verificationStatus: "FAILED",
        detail: "Indicator settings dialog failed to open"
      });
      throw new Error(`Could not open settings dialog for "${step.indicatorName}".`);
    }

    const inputsTab = findMatchingInputsTab(dialog);
    if (inputsTab) await clickElement(inputsTab, null, { color: "#38bdf8", label: "Inputs Tab" });

    const paramSummary = Object.entries(step.params || {}).map(([k, v]) => `${k}=${v}`).join(", ");
    recordAction(stepIndex, totalSteps, "CONFIGURE_INDICATOR", {
      actionName: `Configuring ${step.indicatorName} (${paramSummary})`,
      targetElement: describeElement(dialog, "Indicator Inputs"),
      executionStatus: "EXECUTED",
      verificationStatus: "PENDING"
    });
    const applied = await applyIndicatorParamsToDialog(dialog, step.params, step.paramAliases || {});
    const submitBtn = findSubmitButton(dialog);
    if (submitBtn) {
      await clickElement(submitBtn, null, { color: "#22c55e", label: "Apply OK" });
    } else {
      pressKey(dialog, { key: "Enter", code: "Enter", keyCode: 13 });
    }

    const closed = await waitForCondition(() => !document.querySelector?.(
      "[data-name='indicator-properties-dialog'], [data-name='properties-dialog'], [role='dialog']"
    ), { timeoutMs: 2500 });

    if (!closed) {
      await closeDialogSafely(dialog);
      recordAction(stepIndex, totalSteps, "CONFIGURE_INDICATOR", {
        actionName: `Verifying ${step.indicatorName} parameters`,
        targetElement: "[data-name='indicator-properties-dialog']",
        executionStatus: "FAILED",
        verificationStatus: "FAILED",
        detail: "Settings dialog did not close after OK"
      });
      throw new Error(`Timed out verifying parameter save for "${step.indicatorName}".`);
    }

    recordAction(stepIndex, totalSteps, "CONFIGURE_INDICATOR", {
      actionName: `Verifying ${step.indicatorName} parameters`,
      targetElement: describeElement(studyEl, step.indicatorName),
      executionStatus: "EXECUTED",
      verificationStatus: "VERIFIED",
      detail: `Saved ${paramSummary}`
    });

    const chartState = await syncAndCaptureChartState({ timeoutMs: 400 });
    return {
      ok: true,
      type: "CONFIGURE_INDICATOR",
      indicatorName: step.indicatorName,
      params: applied,
      verified: true,
      chartState
    };
  }

  async function zoomChart(step, stepIndex = 0, totalSteps = 1) {
    const mode = ["zoom_in", "zoom_out", "reset", "fit"].includes(step?.mode) ? step.mode : "zoom_out";
    const count = mode === "reset" || mode === "fit"
      ? 1
      : Math.max(1, Math.min(8, Number(step?.steps) || 3));
    const canvas = document.querySelector?.(
      "[data-name='pane-widget'] canvas, .chart-markup-table canvas, [class*='chart-gui-wrapper'] canvas, canvas"
    );
    if (!canvas) {
      recordAction(stepIndex, totalSteps, "ZOOM_CHART", {
        actionName: `Zooming chart (${mode})`,
        targetElement: "Chart canvas",
        executionStatus: "FAILED",
        verificationStatus: "FAILED",
        detail: "TradingView chart canvas not found"
      });
      throw new Error("TradingView chart canvas was not found for zooming.");
    }

    const modeLabel = mode === "zoom_in" ? "Zoom In" : mode === "reset" || mode === "fit" ? "Fit Chart" : "Zoom Out";
    const selectors = mode === "zoom_in"
      ? "[data-name='zoom-in'], button[aria-label*='Zoom In' i], button[title*='Zoom In' i]"
      : mode === "zoom_out"
        ? "[data-name='zoom-out'], button[aria-label*='Zoom Out' i], button[title*='Zoom Out' i]"
        : "[data-name='reset-chart'], button[aria-label*='Reset Chart' i], button[title*='Reset Chart' i], [data-name='auto-scale']";
    const button = document.querySelector?.(selectors);
    const rect = canvas.getBoundingClientRect?.() || { left: 0, top: 0, width: 800, height: 450 };
    const x = Math.round(rect.left + rect.width * 0.55);
    const y = Math.round(rect.top + rect.height * 0.5);
    let dispatched = 0;

    highlightVisualElement(button || canvas, { color: "#38bdf8", label: `${modeLabel}${count > 1 ? ` (${count}x)` : ""}`, durationMs: 900 });
    if (button) {
      for (let i = 0; i < count; i++) {
        await clickElement(button, null, { color: "#38bdf8", label: modeLabel });
        dispatched++;
        if (i < count - 1) await visualDelay(80);
      }
    } else if (mode === "reset" || mode === "fit") {
      showVisualKeyboardHud("Fit TradingView Chart");
      pressKey(canvas, { key: "r", code: "KeyR", keyCode: 82, altKey: true });
      dispatched++;
    } else {
      for (let i = 0; i < count; i++) {
        showVisualKeyboardHud(`${modeLabel} (${i + 1}/${count})`);
        if (typeof WheelEvent === "function") {
          canvas.dispatchEvent(new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaY: mode === "zoom_in" ? -160 : 160,
            clientX: x,
            clientY: y
          }));
          dispatched++;
        } else {
          pressKey(canvas, {
            key: mode === "zoom_in" ? "ArrowUp" : "ArrowDown",
            code: mode === "zoom_in" ? "ArrowUp" : "ArrowDown",
            keyCode: mode === "zoom_in" ? 38 : 40
          });
          dispatched++;
        }
        if (i < count - 1) await visualDelay(80);
      }
    }

    await detectAndDismissPremiumModal(stepIndex, totalSteps, "ZOOM_CHART", modeLabel);
    const chartState = await syncAndCaptureChartState({ timeoutMs: 350 });
    recordAction(stepIndex, totalSteps, "ZOOM_CHART", {
      actionName: `Applied ${modeLabel}`,
      targetElement: describeElement(button || canvas, "TradingView Chart"),
      executionStatus: dispatched > 0 ? "EXECUTED" : "FAILED",
      verificationStatus: dispatched > 0 ? "VERIFIED" : "FAILED",
      detail: `${modeLabel} input sent; ${chartState.candleCount} candle(s) visible`
    });
    return { ok: dispatched > 0, type: "ZOOM_CHART", mode, steps: count, verified: dispatched > 0, chartState };
  }

  async function scrollChart(step, stepIndex = 0, totalSteps = 1) {
    const mode = ["scroll_back", "scroll_forward", "reset"].includes(step?.mode) ? step.mode : "scroll_back";
    const bars = Math.max(1, Math.min(40, Number(step?.bars) || 12));
    const canvas = document.querySelector?.(
      "[data-name='pane-widget'] canvas, .chart-markup-table canvas, [class*='chart-gui-wrapper'] canvas, canvas"
    );
    if (!canvas) {
      recordAction(stepIndex, totalSteps, "SCROLL_CHART", {
        actionName: `Scrolling chart (${mode})`,
        targetElement: "Chart canvas",
        executionStatus: "FAILED",
        verificationStatus: "FAILED",
        detail: "TradingView chart canvas not found"
      });
      throw new Error("TradingView chart canvas was not found for time-axis scrolling.");
    }

    const rect = canvas.getBoundingClientRect?.() || { left: 0, top: 0, width: 800, height: 450 };
    const x = Math.round(rect.left + rect.width * 0.5);
    const y = Math.round(rect.top + rect.height * 0.75);
    const label = mode === "scroll_back" ? "Scroll Back" : mode === "scroll_forward" ? "Scroll Forward" : "Reset Position";
    let dispatched = 0;
    highlightVisualElement(canvas, { color: "#38bdf8", label: `${label} (${bars})`, durationMs: 850 });
    await moveVisualCursorTo(canvas, { x, y });

    if (mode === "reset") {
      const resetButton = document.querySelector?.(
        "[data-name='go-to-real-time'], button[aria-label*='Go to real time' i], button[title*='Go to real time' i], [data-name='reset-chart']"
      );
      if (resetButton) {
        await clickElement(resetButton, null, { color: "#22c55e", label: "Latest Bars" });
        dispatched++;
      }
    } else if (typeof WheelEvent === "function") {
      // Shift + horizontal wheel pans the time axis without entering any chart drawing mode.
      const direction = mode === "scroll_back" ? -1 : 1;
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        shiftKey: true,
        deltaX: direction * bars * 40,
        deltaY: 0,
        clientX: x,
        clientY: y
      });
      canvas.dispatchEvent(event);
      dispatched++;
    }

    await detectAndDismissPremiumModal(stepIndex, totalSteps, "SCROLL_CHART", label);
    const chartState = await syncAndCaptureChartState({ timeoutMs: 350 });
    recordAction(stepIndex, totalSteps, "SCROLL_CHART", {
      actionName: `Applied ${label}`,
      targetElement: describeElement(canvas, "Chart time axis"),
      executionStatus: dispatched > 0 ? "EXECUTED" : "FAILED",
      verificationStatus: dispatched > 0 ? "VERIFIED" : "FAILED",
      detail: `${dispatched} time-axis input event(s) sent; visible-window shift is not directly measurable from candle updates`
    });
    return {
      ok: dispatched > 0,
      type: "SCROLL_CHART",
      mode,
      bars,
      verified: dispatched > 0,
      verificationMethod: dispatched > 0 ? "time_axis_event_dispatched" : "none",
      chartState
    };
  }

  async function executeSingleStep(step, stepIndex = 0, totalSteps = 1, executionContext = {}) {
    const type = String(step?.type || "").toUpperCase();
    if (step?.closeDialogs) {
      await detectAndDismissPremiumModal(
        stepIndex,
        totalSteps,
        type,
        step.name || step.role || step.timeframe || "visual recovery"
      );
    }
    if (type === "SWITCH_TIMEFRAME") return switchTimeframe(step, stepIndex, totalSteps);
    if (type === "ZOOM_CHART") return zoomChart(step, stepIndex, totalSteps);
    if (type === "SCROLL_CHART") return scrollChart(step, stepIndex, totalSteps);
    if (type === "ADD_INDICATOR") return addIndicator(step, stepIndex, totalSteps, executionContext);
    if (type === "CONFIGURE_INDICATOR") return configureIndicator(step, stepIndex, totalSteps);
    if (type === "DRAW_ANNOTATION") throw new Error("TradingView drawing actions are disabled.");
    if (type === "CAPTURE_STATE") {
      recordAction(stepIndex, totalSteps, "CAPTURE_STATE", {
        actionName: step.waitForCandles ? "Waiting for timeframe candle history" : "Capturing chart & WebSocket candles",
        targetElement: "TradingView WebSocket + DOM",
        executionStatus: "EXECUTED",
        verificationStatus: "PENDING"
      });
      const expectedTf = normalizeTfLocal(step.timeframe || latestFeedState.activeTimeframe || readDomChartSummary().timeframe);
      const laterSameCapture = Boolean(
        expectedTf &&
        Array.isArray(executionContext?.remainingSteps) &&
        executionContext.remainingSteps.some((rem) =>
          String(rem?.type || "").toUpperCase() === "CAPTURE_STATE" &&
          normalizeTfLocal(rem?.timeframe || "") === expectedTf
        )
      );
      let chartState = step.waitForCandles
        ? await captureTimeframeCandles(expectedTf, laterSameCapture ? 1_200 : MODE_CAPTURE_WAIT_MS)
        : await syncAndCaptureChartState({ timeoutMs: 600 });
      const candleReady = !step.waitForCandles || Boolean(chartState.candleDataReady);
      recordAction(stepIndex, totalSteps, "CAPTURE_STATE", {
        actionName: candleReady ? "Captured timeframe candle history" : "Timeframe candle history incomplete",
        targetElement: `${chartState.symbol || "Chart"} (${chartState.expectedTimeframe || chartState.timeframe || "?"})`,
        executionStatus: candleReady ? "EXECUTED" : "FAILED",
        verificationStatus: candleReady ? "VERIFIED" : "FAILED",
        detail: candleReady
          ? `${chartState.candleCount} ${chartState.expectedTimeframe || chartState.timeframe || ""} candle(s), ${chartState.visibleIndicators.length} indicator(s)`
          : `Only ${chartState.candleCount} matching candles arrived; multi-timeframe analysis needs at least ${MIN_MODE_CAPTURE_CANDLES}.`
      });
      return { ok: true, type: "CAPTURE_STATE", verified: true, chartState, candleDataReady: candleReady };
    }
    throw new Error(`Unsupported automation action: "${type}".`);
  }

  async function runSequenceInternal(steps, { continueOnError = false } = {}, runToken = automationRunToken) {
    if (!Array.isArray(steps) || steps.length === 0) {
      return { ok: false, error: "No automation steps provided.", results: [], actionLog: [] };
    }
    if (runToken !== automationRunToken) {
      return { ok: false, cancelled: true, error: "Automation cancelled.", results: [], actionLog: [] };
    }
    const results = [];
    const runLog = [];
    activeRunLog = runLog;
    let latestState = null;

    try {
      for (let i = 0; i < steps.length; i++) {
        if (runToken !== automationRunToken) {
          return {
            ok: false,
            cancelled: true,
            error: "Automation cancelled.",
            results,
            actionLog: runLog.slice(-40),
            latestState
          };
        }
        const step = steps[i];
        try {
          const res = await executeSingleStep(step, i, steps.length, { remainingSteps: steps.slice(i + 1) });
          latestState = res.chartState || latestState;
          results.push({ stepIndex: i, ok: true, ...res });
          if (!res.verified && !res.continueSequence && !continueOnError) {
            return {
              ok: false,
              failedAtStep: i,
              error: `Step ${i + 1} (${step.type}) failed verification.`,
              results,
              actionLog: runLog.slice(-40),
              latestState
            };
          }
        } catch (error) {
          const errMsg = error?.message || `Step ${i + 1} (${step.type}) failed.`;
          results.push({ stepIndex: i, ok: false, type: step.type, verified: false, error: errMsg });
          if (error?.abortSequence) {
            return {
              ok: false,
              aborted: true,
              abortedAtStep: i,
              reason: "required_indicators_not_verified",
              missingIndicators: error.missingIndicators || [],
              error: errMsg,
              results,
              actionLog: runLog.slice(-40),
              latestState
            };
          }
          if (!continueOnError) {
            return {
              ok: false,
              failedAtStep: i,
              error: errMsg,
              results,
              actionLog: runLog.slice(-40),
              latestState
            };
          }
        }
        if (i < steps.length - 1) {
          await visualDelay(AUTOMATION_STEP_GAP_MS);
        }
      }

      try {
        chrome?.runtime?.sendMessage?.({
          type: "TV_AUTOMATION_PROGRESS",
          stepIndex: steps.length - 1,
          totalSteps: steps.length,
          status: "COMPLETED",
          actionLog: runLog.slice(-40),
          latestState
        }).catch?.(() => {});
      } catch (_) {}

      return {
        ok: true,
        completedSteps: results.length,
        results,
        actionLog: runLog.slice(-40),
        latestState
      };
    } finally {
      activeRunLog = null;
      hideVisualCursorIdle();
    }
  }

  function runAutomationQueued(steps, options = {}) {
    const runToken = automationRunToken;
    const task = executionQueue.then(() => {
      if (runToken !== automationRunToken) {
        return { ok: false, cancelled: true, error: "Automation cancelled.", results: [], actionLog: [] };
      }
      return runSequenceInternal(steps, options, runToken);
    });
    executionQueue = task.catch(() => {});
    return task;
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.target !== "tv-automation") return false;
      if (message.type === "CANCEL_TV_AUTOMATION") {
        automationRunToken += 1;
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === "RUN_AUTOMATION_SEQUENCE") {
        void runAutomationQueued(message.steps, { continueOnError: Boolean(message.continueOnError) })
          .then(sendResponse)
          .catch((error) => sendResponse({ ok: false, error: error?.message || "Automation failed." }));
        return true;
      }
      if (message.type === "CAPTURE_TV_STATE") {
        void syncAndCaptureChartState({ timeoutMs: 800 })
          .then((chartState) => sendResponse({ ok: true, chartState }))
          .catch((error) => sendResponse({ ok: false, error: error?.message || "Capture failed." }));
        return true;
      }
      if (message.type === "SYNC_SMC_OVERLAY") {
        renderSmcChartOverlay(message.overlay || null, { forceShow: Boolean(message.forceShow) });
        sendResponse({ ok: true });
        return false;
      }
      return false;
    });
  }
})();
