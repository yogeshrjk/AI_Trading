import test from "node:test";
import assert from "node:assert/strict";
import {
  validateAutomationStep,
  validateAutomationSequence,
  summarizeCandlesForAi,
  buildIntradayContextSteps,
  buildScalpingContextSteps,
  buildMinimalModeSteps
} from "../shared/tv-automation-plan.mjs";
import { getTradingModeTimeframes } from "../shared/trading-modes.mjs";

test("1. Automation plan validator supports timeframes and indicators while blocking drawings and order execution", () => {
  for (const tf of ["1m", "5m", "15m", "30m", "1h", "4h", "1D"]) {
    const res = validateAutomationStep({ type: "SWITCH_TIMEFRAME", timeframe: tf });
    assert.equal(res.ok, true, `Timeframe ${tf} must be valid`);
  }

  const addEma = validateAutomationStep({
    type: "ADD_INDICATOR",
    name: "EMA",
    params: { length: 20 }
  });
  assert.equal(addEma.ok, true);
  assert.equal(addEma.step.query, "Moving Average Exponential");
  assert.equal(addEma.step.params.length, 20);

  const drawSl = validateAutomationStep({
    type: "DRAW_ANNOTATION",
    tool: "horizontal_line",
    role: "stop_loss",
    price: 102.9
  });
  assert.equal(drawSl.ok, false, "Chart drawing actions are disabled; the signal plan remains in the sidebar.");

  // Strictly block any order / trade placement instructions
  assert.equal(validateAutomationStep({ type: "PLACE_ORDER", side: "BUY" }).ok, false);
  assert.equal(validateAutomationStep({ type: "BUY_ORDER" }).ok, false);
  assert.equal(validateAutomationStep({ type: "DRAW_ANNOTATION", tool: "horizontal_line", role: "entry", price: 103.2, label: "place order now" }).ok, false);

  const seq = validateAutomationSequence([
    { type: "SWITCH_TIMEFRAME", timeframe: "4h" },
    { type: "ADD_INDICATOR", name: "RSI", params: { length: 14 } },
    { type: "SWITCH_TIMEFRAME", timeframe: "15m" },
    { type: "CAPTURE_STATE" }
  ]);
  assert.equal(seq.ok, true);
  assert.equal(seq.steps.length, 4);

  const summary = summarizeCandlesForAi([
    { timestamp: 100, open: 10, high: 12, low: 9, close: 11, volume: 50 },
    { timestamp: 160, open: 11, high: 15, low: 10, close: 14, volume: 75 }
  ]);
  assert.equal(summary.count, 2);
  assert.equal(summary.periodHigh, 15);
  assert.equal(summary.periodLow, 9);
  assert.equal(summary.latestClose, 14);
});

test("2. tv-automation switches timeframes, configures indicators, rejects drawings, and blocks order buttons", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    MutationObserver: globalThis.MutationObserver
  };

  let activeTfValue = "15";
  let indicatorsDialogOpen = false;
  let intervalMenuOpen = false;
  let propDialogMode = null; // null | "indicator" | "drawing"
  let legendTitleText = "AUDJPY";
  let lastConfiguredLength = null;
  let drawnPriceInput = "";
  let drawnEndPriceInput = "";
  let cursorRestored = false;
  let runtimeListener = null;
  const windowListeners = new Set();
  const observerCallbacks = new Set();

  const triggerObservers = () => {
    for (const cb of observerCallbacks) {
      try { cb(); } catch (_) {}
    }
  };

  class MockElement {
    constructor(attrs = {}, text = "") {
      this.attrs = { ...attrs };
      this.textContent = text;
      this.value = "";
      this.type = attrs.type || "text";
      this.children = [];
      this.parentElement = null;
      this.listeners = {};
    }
    getAttribute(k) { return this.attrs[k] ?? null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    closest(selector) {
      const parts = selector.split(",").map((s) => s.trim());
      let cur = this;
      while (cur) {
        for (const p of parts) {
          const m = p.match(/^\[data-name\*?=['"]([^'"]+)['"]\]$/);
          if (m) {
            const dn = cur.getAttribute("data-name") || "";
            if (p.includes("*=") ? dn.includes(m[1]) : dn === m[1]) return cur;
          }
        }
        cur = cur.parentElement;
      }
      return null;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    dispatchEvent(evt) {
      for (const fn of this.listeners[evt.type] || []) fn(evt);
      if (evt.type === "click" && typeof this.onclick === "function") this.onclick(evt);
      return true;
    }
    click() {
      return this.dispatchEvent({ type: "click" });
    }
    getBoundingClientRect() {
      return { left: 10, top: 20, width: 600, height: 400 };
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const out = [];
      const selectors = sel.split(",").map((s) => s.trim());
      const matchesOne = (el, s) => {
        if (s === "button" && el.attrs._tag === "button") return true;
        if (s === "input" && el.attrs._tag === "input") return true;
        if (s === "canvas" && el.attrs._tag === "canvas") return true;
        const dm = s.match(/\[data-name=['"]([^'"]+)['"]\]/);
        if (dm && el.getAttribute("data-name") === dm[1]) return true;
        const rm = s.match(/\[data-role=['"]([^'"]+)['"]\]/);
        if (rm && el.getAttribute("data-role") === rm[1]) return true;
        const ro = s.match(/\[role=['"]([^'"]+)['"]\]/);
        if (ro && el.getAttribute("role") === ro[1]) return true;
        const vm = s.match(/\[data-value=['"]([^'"]+)['"]\]/);
        if (vm && el.getAttribute("data-value") === vm[1]) return true;
        if (s.includes("aria-checked='true'") && el.getAttribute("aria-checked") === "true") return true;
        if (s.includes("aria-label*='Settings' i") && /settings/i.test(el.getAttribute("aria-label") || "")) return true;
        return false;
      };
      const walk = (node) => {
        for (const c of node.children) {
          if (selectors.some((s) => matchesOne(c, s))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  // Build interactive TradingView DOM nodes
  const legendStudies = [];

  const intervalDropdownBtn = new MockElement({ "data-name": "time-interval-menu-button", "aria-haspopup": "menu", _tag: "button" }, "15m");
  intervalDropdownBtn.addEventListener("click", () => {
    intervalMenuOpen = true;
    triggerObservers();
  });
  const intervalsToolbar = new MockElement({ id: "header-toolbar-intervals" });
  intervalsToolbar.appendChild(intervalDropdownBtn);

  const intOpt1h = new MockElement({ "data-value": "60", role: "menuitem", _tag: "button" }, "1 hour");
  intOpt1h.addEventListener("click", () => {
    activeTfValue = "60";
    intervalDropdownBtn.textContent = "1h";
    intervalDropdownBtn.setAttribute("data-value", "60");
    intervalMenuOpen = false;
    // Simulate WebSocket candle update arriving after timeframe switch
    for (const fn of windowListeners) {
      fn({
        source: globalThis.window,
        data: {
          source: "tradingview-live-feed",
          activeInstrument: "OANDA:AUDJPY",
          activeExchange: "OANDA",
          activeTimeframe: "1h",
          candleSeries: {
            symbol: "OANDA:AUDJPY",
            exchange: "OANDA",
            timeframe: "1h",
            mode: "snapshot",
            candles: [{ timestamp: 1792224000, open: 103.1, high: 103.6, low: 103.0, close: 103.5, volume: 220 }]
          }
        }
      });
    }
    triggerObservers();
  });
  const intervalMenu = new MockElement({ "data-name": "intervals-menu", role: "menu" });
  intervalMenu.appendChild(intOpt1h);

  const indBtn = new MockElement({ id: "header-toolbar-indicators", "data-name": "open-indicators-dialog", _tag: "button" }, "Indicators");
  indBtn.addEventListener("click", () => {
    indicatorsDialogOpen = true;
    triggerObservers();
  });

  const searchInput = new MockElement({ "data-role": "search", _tag: "input" });
  const emaListItem = new MockElement({ "data-role": "list-item", "data-title": "Moving Average Exponential" }, "Moving Average Exponential");
  emaListItem.addEventListener("click", () => {
    const studyEl = new MockElement({ "data-name": "legend-studies-item" });
    const titleEl = new MockElement({ "data-name": "legend-source-title" }, "EMA");
    const valEl = new MockElement({ "data-name": "legend-value-item" }, "103.32");
    const settingsBtn = new MockElement({ "data-name": "legend-settings-action", "aria-label": "Settings", _tag: "button" }, "Settings");
    settingsBtn.addEventListener("click", () => {
      propDialogMode = "indicator";
      triggerObservers();
    });
    studyEl.appendChild(titleEl);
    studyEl.appendChild(valEl);
    studyEl.appendChild(settingsBtn);
    legendStudies.push(studyEl);
    triggerObservers();
  });
  const closeIndBtn = new MockElement({ "data-name": "close", _tag: "button" }, "Close");
  closeIndBtn.addEventListener("click", () => {
    indicatorsDialogOpen = false;
    triggerObservers();
  });
  const indicatorsDialog = new MockElement({ "data-name": "indicators-dialog", role: "dialog" });
  indicatorsDialog.appendChild(searchInput);
  indicatorsDialog.appendChild(emaListItem);
  indicatorsDialog.appendChild(closeIndBtn);

  // Indicator properties dialog
  const lengthInput = new MockElement({ "data-name": "length", name: "Length", _tag: "input" });
  const okIndBtn = new MockElement({ "data-name": "submit-button", _tag: "button" }, "Ok");
  okIndBtn.addEventListener("click", () => {
    lastConfiguredLength = Number(lengthInput.value);
    propDialogMode = null;
    if (legendStudies[0]) {
      legendStudies[0].querySelector("[data-name='legend-source-title']").textContent = `EMA ${lastConfiguredLength} close`;
    }
    triggerObservers();
  });
  const indPropsDialog = new MockElement({ "data-name": "indicator-properties-dialog", role: "dialog" });
  indPropsDialog.appendChild(lengthInput);
  indPropsDialog.appendChild(okIndBtn);

  // Drawing tools & coordinates dialog
  let floatingToolbarOpen = false;
  const horzBtn = new MockElement({ "data-name": "LineToolHorzLine", _tag: "button" }, "Horizontal Line");
  const trendBtn = new MockElement({ "data-name": "LineToolTrendLine", _tag: "button" }, "Trend Line");
  const cursorBtn = new MockElement({ "data-name": "cursor", _tag: "button" }, "Cursor");
  cursorBtn.addEventListener("click", () => { cursorRestored = true; });
  const chartCanvas = new MockElement({ _tag: "canvas" });
  chartCanvas.addEventListener("click", () => {
    floatingToolbarOpen = true;
    triggerObservers();
  });

  const floatingSettingsBtn = new MockElement({ "data-name": "settings", _tag: "button" }, "Settings");
  floatingSettingsBtn.addEventListener("click", () => {
    floatingToolbarOpen = false;
    propDialogMode = "drawing";
    triggerObservers();
  });
  const floatingToolbar = new MockElement({ "data-name": "floating-toolbar" });
  floatingToolbar.appendChild(floatingSettingsBtn);

  const p1Input = new MockElement({ name: "price 1", "data-name": "price-1", _tag: "input" });
  const p2Input = new MockElement({ name: "price 2", "data-name": "price-2", _tag: "input" });
  const okDrawBtn = new MockElement({ "data-name": "submit-button", _tag: "button" }, "Ok");
  okDrawBtn.addEventListener("click", () => {
    drawnPriceInput = p1Input.value;
    drawnEndPriceInput = p2Input.value;
    propDialogMode = null;
    triggerObservers();
  });
  const drawingPropsDialog = new MockElement({ "data-name": "drawing-settings-dialog", role: "dialog" });
  drawingPropsDialog.appendChild(p1Input);
  drawingPropsDialog.appendChild(p2Input);
  drawingPropsDialog.appendChild(okDrawBtn);

  // Forbidden buy button that must never be clickable by automation
  let buyClicked = false;
  const buyButton = new MockElement({ "data-name": "buy-order-button", _tag: "button" }, "BUY 103.50");
  buyButton.addEventListener("click", () => { buyClicked = true; });

  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: legendTitleText };
      if (sel === "[data-name='legend-source-interval']") return { textContent: activeTfValue };
      return null;
    }
  };

  try {
    globalThis.MutationObserver = class {
      constructor(cb) { this.cb = cb; observerCallbacks.add(cb); }
      observe() {}
      disconnect() { observerCallbacks.delete(this.cb); }
    };
    globalThis.window = {
      addEventListener(type, fn) { if (type === "message") windowListeners.add(fn); },
      postMessage(msg) {
        if (msg?.source === "tradingview-live-feed-control" && msg?.action === "SYNC") {
          for (const fn of windowListeners) {
            fn({
              source: globalThis.window,
              data: {
                source: "tradingview-live-feed",
                activeInstrument: "OANDA:AUDJPY",
                activeExchange: "OANDA",
                activeTimeframe: activeTfValue === "60" ? "1h" : `${activeTfValue}m`,
                visibleIndicators: legendStudies.map((s) => s.querySelector("[data-name='legend-source-title']").textContent),
                candleSeries: {
                  symbol: "OANDA:AUDJPY",
                  exchange: "OANDA",
                  timeframe: activeTfValue === "60" ? "1h" : `${activeTfValue}m`,
                  mode: "snapshot",
                  candles: [{ timestamp: 1792224000, open: 103.1, high: 103.6, low: 103.0, close: 103.5, volume: 220 }]
                }
              }
            });
          }
        }
      }
    };
    globalThis.document = {
      documentElement: {},
      body: { getAttribute: () => null },
      querySelector(sel) {
        if (sel.includes("legend-series-item")) return legendSeries;
        if (sel.includes("header-toolbar-intervals") && !sel.includes("button")) return intervalsToolbar;
        if (sel.includes("time-interval-menu-button")) return intervalDropdownBtn;
        if (sel.includes("intervals-menu") && intervalMenuOpen) return intervalMenu;
        if (sel.includes("open-indicators-dialog") && !indicatorsDialogOpen) return indBtn;
        if (sel.includes("indicators-dialog") && indicatorsDialogOpen) return indicatorsDialog;
        if (sel.includes("indicator-properties-dialog") && propDialogMode === "indicator") return indPropsDialog;
        if (sel.includes("drawing-settings-dialog") && propDialogMode === "drawing") return drawingPropsDialog;
        if (sel.includes("floating-toolbar") && floatingToolbarOpen) return floatingToolbar;
        if (sel.includes("LineToolHorzLine")) return horzBtn;
        if (sel.includes("LineToolTrendLine")) return trendBtn;
        if (sel.includes("cursor")) return cursorBtn;
        if (sel.includes("canvas")) return chartCanvas;
        if (sel.includes("role='dialog'")) {
          if (indicatorsDialogOpen) return indicatorsDialog;
          if (propDialogMode === "indicator") return indPropsDialog;
          if (propDialogMode === "drawing") return drawingPropsDialog;
        }
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("legend-studies-item")) return legendStudies;
        return [];
      }
    };
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
        sendMessage: async () => ({ ok: true })
      }
    };

    await import("../content/tv-automation.js?tv-auto-dom-test");
    assert.ok(runtimeListener, "tv-automation must register runtime message listener");

    const runSeq = (steps) => new Promise((resolve) => {
      runtimeListener(
        { target: "tv-automation", type: "RUN_AUTOMATION_SEQUENCE", steps },
        {},
        resolve
      );
    });

    const seqRes = await runSeq([
      { type: "SWITCH_TIMEFRAME", timeframe: "1h", tvCode: "60" },
      { type: "ADD_INDICATOR", name: "EMA", query: "Moving Average Exponential", matchTerms: ["moving average exponential", "ema"], params: { length: 20 } }
    ]);

    assert.equal(seqRes.ok, true, "All verified chart automation steps must succeed: " + JSON.stringify(seqRes));
    assert.equal(seqRes.completedSteps, 2);
    assert.equal(activeTfValue, "60");
    assert.equal(lastConfiguredLength, 20, JSON.stringify(seqRes));
    assert.equal(cursorRestored, false, "Indicator and timeframe inspection must not enter chart drawing mode.");
    assert.equal(buyClicked, false);
    assert.equal(seqRes.latestState.timeframe, "1h");
    assert.equal(seqRes.latestState.candleCount, 1);
    assert.match(seqRes.latestState.visibleIndicators[0], /EMA 20 close/);

    const drawRes = await runSeq([{ type: "DRAW_ANNOTATION", tool: "horizontal_line", role: "support", price: 103.15 }]);
    assert.equal(drawRes.ok, false, "Drawing failures must not interrupt or mutate the chart");

    // Verify failure stops sequence cleanly without running later steps
    const failRes = await runSeq([
      { type: "SWITCH_TIMEFRAME", timeframe: "4h", tvCode: "240" }, // missing 4h in test menu
      { type: "ADD_INDICATOR", name: "RSI", query: "Relative Strength Index", matchTerms: ["rsi"], params: {} }
    ]);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.failedAtStep, 0);
    assert.equal(legendStudies.length, 1, "Failed step must stop sequence before adding RSI");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("3. Gemini Live can call chart automation tool, receive verified WebSocket candle state, and honor AI Control disable", async () => {
  const originals = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };
  let now = 4_000_000, interval, listener, socket;
  const sent = [];
  const workerExecs = [];
  const fallbackRequests = [];

  class FakeSocketAuto {
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 1; socket = this; }
    send(value) { sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
    receive(value) { if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(value) }); }
  }

  const request = (message) => new Promise((resolve) => listener(
    message,
    { id: "test-extension", url: "chrome-extension://test-extension/sidepanel/panel.html" },
    resolve
  ));

  try {
    Date.now = () => now;
    globalThis.setInterval = (cb) => { interval = cb; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocketAuto;
    globalThis.fetch = async (url, options = {}) => {
      const body = JSON.parse(options.body || "{}");
      const screenshot = body.contents?.[0]?.parts?.find((part) => part.inlineData);
      if (screenshot) {
        fallbackRequests.push({ url, body, screenshot });
        return {
          ok: true,
          json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
            visible: true,
            position_correct: true,
            confidence: 92,
            problem: "",
            recovery: "NONE",
            note: "The 4h timeframe is visible in the chart toolbar."
          }) }] } }] })
        };
      }
      return {
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"newsFound\":false}" }] } }] })
      };
    };
    globalThis.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (p) => `chrome-extension://test-extension/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => {
          if (msg.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          if (msg.type === "EXECUTE_TV_AUTOMATION") {
            workerExecs.push(msg.steps);
            return {
              ok: true,
              completedSteps: msg.steps.length,
              results: msg.steps.map((s, idx) => ({
                stepIndex: idx,
                ok: true,
                verified: true,
                type: s.type,
                timeframe: s.timeframe || null
              })),
              latestState: {
                symbol: "OANDA:AUDJPY",
                exchange: "OANDA",
                timeframe: "4h",
                lastPrice: 103.65,
                visibleIndicators: ["EMA 20 close: 103.40"],
                candleSeries: {
                  symbol: "OANDA:AUDJPY",
                  exchange: "OANDA",
                  timeframe: "4h",
                  mode: "snapshot",
                  candles: [
                    { timestamp: 1792210000, open: 103.10, high: 103.70, low: 103.05, close: 103.65, volume: 420 }
                  ]
                }
              }
            };
          }
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?auto-orchestrator-test");
    await request({ target: "offscreen", type: "START_CAPTURE", sessionId: "auto1", key: "test-key-123456789" });
    socket.onopen();
    const setupMsg = sent.find((m) => m.setup);
    const declNames = setupMsg.setup.tools[0].functionDeclarations.map((d) => d.name);
    assert.equal(declNames[0], "submit_observation");
    assert.ok(declNames.includes("report_action_verification"));
    assert.ok(declNames.includes("tv_execute_chart_sequence"));
    assert.ok(declNames.includes("tv_switch_timeframe"));
    assert.ok(declNames.includes("tv_manage_indicator"));
    assert.equal(declNames.includes("tv_draw_level"), false, "Signal and structure output stays in the sidebar instead of using unreliable chart drawings.");

    socket.receive({ setupComplete: {} });
    await request({ target: "offscreen", type: "FRAME", sessionId: "auto1", data: "dGVzdA==", capturedAt: now });
    interval();
    await new Promise((r) => setImmediate(r));

    // Gemini calls tv_execute_chart_sequence
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "auto-call-1",
          name: "tv_execute_chart_sequence",
          args: {
            steps: [
              { type: "SWITCH_TIMEFRAME", timeframe: "4h" },
              { type: "ADD_INDICATOR", name: "EMA", length: 20, pattern_reason: "A confirmed pullback in an uptrend makes EMA a useful trend-support check." }
            ]
          }
        }]
      }
    });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(workerExecs.length, 1, "Only the timeframe switch may execute before visual verification");
    assert.equal(workerExecs[0][0].timeframe, "4h");

    let frameSeq = 0;
    const visualPrompts = () => sent
      .filter((m) => m.clientContent)
      .map((m) => m.clientContent.turns[0].parts[0].text || "")
      .filter((text) => text.includes("ACTION VERIFICATION MODE"));
    const completeVisualCheck = async (expectedText, mode = "live") => {
      const beforeCount = visualPrompts().length;
      let prompt = "";
      for (let attempt = 0; attempt < 40; attempt++) {
        await new Promise((r) => setTimeout(r, 100));
        frameSeq += 1;
        await request({ target: "offscreen", type: "FRAME", sessionId: "auto1", data: "dGVzdA==", capturedAt: now + frameSeq });
        await new Promise((r) => setTimeout(r, 20));
        const prompts = visualPrompts();
        if (prompts.length > beforeCount) {
          prompt = prompts.at(-1);
          break;
        }
      }
      assert.match(prompt, /ACTION VERIFICATION MODE/);
      if (expectedText) assert.match(prompt, expectedText);
      const actionId = prompt.match(/action_id=(act_[^\.]+)\./)[1];
      if (mode === "rest_fallback") {
        const priorExecCount = workerExecs.length;
        socket.receive({ serverContent: { turnComplete: true } });
        for (let attempt = 0; attempt < 60 && workerExecs.length === priorExecCount; attempt++) {
          await new Promise((r) => setTimeout(r, 10));
        }
        const fallback = fallbackRequests.at(-1);
        assert.ok(fallback, "A screenshot-based Gemini fallback should run when Live ends without a tool report");
        assert.match(fallback.url, /models\/gemini-3\.5-flash-lite:generateContent/);
        assert.equal(fallback.screenshot.inlineData.data, "dGVzdA==");
        assert.match(fallback.body.contents[0].parts[0].text, new RegExp(actionId));
        return;
      }
      socket.receive({
        toolCall: {
          functionCalls: [{
            id: "visual-" + frameSeq,
            name: "report_action_verification",
            args: { action_id: actionId, visible: true, position_correct: true, confidence: 94, note: "Expected result is visible." }
          }]
        }
      });
      await new Promise((r) => setTimeout(r, 80));
    };

    await completeVisualCheck(/4h/, "rest_fallback");
    assert.equal(workerExecs.length, 2, "Indicator action must start only after the timeframe is visually confirmed");
    assert.equal(workerExecs[1][0].params.length, 20);
    await completeVisualCheck(/EMA/);

    const toolResp = sent.filter((m) => m.toolResponse).at(-1);
    assert.equal(toolResp.toolResponse.functionResponses[0].name, "tv_execute_chart_sequence");
    assert.equal(toolResp.toolResponse.functionResponses[0].response.status, "verified");
    assert.equal(toolResp.toolResponse.functionResponses[0].response.chartState.timeframe, "4h");
    assert.equal(toolResp.toolResponse.functionResponses[0].response.chartState.ohlcvSummary.count, 1);

    const statusNow = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(statusNow.observedTimeframe, "4h");
    assert.equal(statusNow.candles.length, 1);
    assert.equal(statusNow.automationStatus.status, "VERIFIED");

    // Disable AI Chart Control -> tool calls must be blocked
    await request({ target: "offscreen", type: "SET_AUTOMATION_ENABLED", sessionId: "auto1", enabled: false });
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "auto-call-2",
          name: "tv_switch_timeframe",
          args: { timeframe: "15m" }
        }]
      }
    });
    const blockedResp = sent.filter((m) => m.toolResponse).at(-1);
    assert.equal(blockedResp.toolResponse.functionResponses[0].response.status, "blocked_by_user_setting");

    await request({ target: "offscreen", type: "STOP" });
  } finally {
    Date.now = originals.now;
    globalThis.setInterval = originals.setInterval;
    globalThis.clearInterval = originals.clearInterval;
    globalThis.chrome = originals.chrome;
    globalThis.WebSocket = originals.WebSocket;
    globalThis.fetch = originals.fetch;
  }
});

test("4. tv-automation hides the AI cursor during timeframe switches while retaining click ripple and highlights", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    MutationObserver: globalThis.MutationObserver
  };

  let activeTf = "60";
  let runtimeListener = null;
  const createdNodes = [];
  const windowListeners = new Set();
  const observerCallbacks = new Set();
  const triggerObservers = () => { for (const cb of observerCallbacks) { try { cb(); } catch (_) {} } };

  class VisualMockEl {
    constructor(tag = "div", attrs = {}, text = "") {
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.id = attrs.id || "";
      this.className = attrs.className || "";
      this.style = {};
      this.textContent = text;
      this.innerHTML = "";
      this.value = "";
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.listeners = {};
    }
    getAttribute(k) {
      if (k === "id") return this.id || null;
      if (k === "class") return this.className || null;
      return this.attrs[k] ?? null;
    }
    setAttribute(k, v) {
      if (k === "id") this.id = String(v);
      else if (k === "class") this.className = String(v);
      else this.attrs[k] = String(v);
    }
    appendChild(child) {
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    closest() { return null; }
    addEventListener(t, fn) {
      this.listeners[t] = this.listeners[t] || [];
      this.listeners[t].push(fn);
    }
    dispatchEvent(evt) {
      for (const fn of this.listeners[evt.type] || []) fn(evt);
      return true;
    }
    click() { return this.dispatchEvent({ type: "click" }); }
    getBoundingClientRect() { return { left: 40, top: 60, width: 120, height: 32 }; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (sel.includes("button") && c.tagName === "BUTTON") out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const rootDocEl = new VisualMockEl("html");
  const headEl = new VisualMockEl("head");
  rootDocEl.appendChild(headEl);

  const btn1m = new VisualMockEl("button", { "data-value": "1", className: "btn isInteractive-123" }, "1m");
  const btn15m = new VisualMockEl("button", { "data-value": "15", "aria-checked": "false", className: "btn isInteractive-123" }, "15m");
  const btn1h = new VisualMockEl("button", { "data-value": "60", "aria-checked": "true", className: "btn isActive-123" }, "1h");
  let cursorOpacityAtTimeframeClick = null;
  btn15m.addEventListener("click", () => {
    cursorOpacityAtTimeframeClick = createdNodes.find((n) => n.id === "tv-ai-cursor")?.style.opacity;
    activeTf = "15";
    btn15m.setAttribute("aria-checked", "true");
    btn15m.className = "btn isActive-123";
    btn1h.setAttribute("aria-checked", "false");
    btn1h.className = "btn isInteractive-123";
    triggerObservers();
  });

  const toolbarIntervals = new VisualMockEl("div", { id: "header-toolbar-intervals" });
  toolbarIntervals.appendChild(btn1m);
  toolbarIntervals.appendChild(btn15m);
  toolbarIntervals.appendChild(btn1h);
  toolbarIntervals.querySelector = (sel) => {
    if (sel.includes("aria-checked='true'")) return activeTf === "15" ? btn15m : btn1h;
    return null;
  };
  toolbarIntervals.querySelectorAll = () => [btn1m, btn15m, btn1h];

  const horzBtn = new VisualMockEl("button", { "data-name": "LineToolHorzLine" }, "Horizontal Line");
  const chartCanvas = new VisualMockEl("canvas");
  chartCanvas.getBoundingClientRect = () => ({ left: 50, top: 80, width: 700, height: 420 });
  const cursorBtn = new VisualMockEl("button", { "data-name": "cursor" }, "Cursor");

  try {
    globalThis.MutationObserver = class {
      constructor(cb) { observerCallbacks.add(cb); }
      observe() {}
      disconnect() {}
    };
    globalThis.window = {
      addEventListener(t, fn) { if (t === "message") windowListeners.add(fn); },
      postMessage(msg) {
        if (msg?.source === "tradingview-live-feed-control" && msg?.action === "SYNC") {
          for (const fn of windowListeners) {
            fn({
              source: globalThis.window,
              data: {
                source: "tradingview-live-feed",
                activeInstrument: "ICE:EURUSD",
                activeExchange: "ICE",
                activeTimeframe: activeTf === "15" ? "15m" : "1h",
                candleSeries: {
                  symbol: "ICE:EURUSD",
                  exchange: "ICE",
                  timeframe: "15m",
                  mode: "snapshot",
                  candles: [{ timestamp: 1792222500, open: 1.084, high: 1.086, low: 1.083, close: 1.085, volume: 120 }]
                }
              }
            });
          }
        }
      }
    };
    globalThis.document = {
      documentElement: rootDocEl,
      head: headEl,
      body: rootDocEl,
      createElement(tag) {
        const el = new VisualMockEl(tag);
        createdNodes.push(el);
        return el;
      },
      getElementById(id) {
        return createdNodes.find((n) => n.id === id) || null;
      },
      querySelector(sel) {
        if (sel === "#header-toolbar-intervals" || sel.includes("#header-toolbar-intervals") && !sel.includes("open-intervals")) return toolbarIntervals;
        if (sel.includes("LineToolHorzLine")) return horzBtn;
        if (sel.includes("cursor")) return cursorBtn;
        if (sel.includes("canvas")) return chartCanvas;
        return null;
      },
      querySelectorAll() { return []; }
    };
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
        sendMessage: async () => ({ ok: true })
      }
    };

    await import("../content/tv-automation.js?tv-auto-visual-hud-test");

    const res = await new Promise((resolve) => {
      runtimeListener(
        {
          target: "tv-automation",
          type: "RUN_AUTOMATION_SEQUENCE",
          steps: [{ type: "SWITCH_TIMEFRAME", timeframe: "15m", tvCode: "15" }]
        },
        {},
        resolve
      );
    });

    assert.equal(res.ok, true);
    assert.equal(res.latestState.timeframe, "15m");
    assert.equal(res.latestState.candleCount, 1);

    // Visual overlay assertions (animated cursor, click ripple and highlights)
    assert.ok(createdNodes.some((n) => n.id === "tv-ai-automation-layer"), "Must create visible automation overlay layer");
    assert.ok(createdNodes.some((n) => n.id === "tv-ai-cursor"), "Must render animated AI mouse cursor");
    assert.equal(cursorOpacityAtTimeframeClick, "0", "AI cursor must stay hidden while the timeframe selection is clicked");
    assert.ok(createdNodes.some((n) => n.className === "tv-ai-click-ripple"), "Must render blue click ripple elements");
    assert.ok(createdNodes.some((n) => n.className === "tv-ai-highlight-box" && n.style.borderColor === "#22c55e"), "Must visibly highlight verified timeframe selection");
    assert.equal(createdNodes.some((n) => n.className === "tv-ai-drawing-preview"), false, "The extension must not add chart drawings.");

    // Observable actionLog audit trail assertions
    assert.ok(Array.isArray(res.actionLog) && res.actionLog.length >= 4, "Must record detailed verifiable actionLog entries");
    for (const entry of res.actionLog) {
      assert.ok(entry.actionName);
      assert.ok(entry.targetElement);
      assert.ok(entry.executionStatus);
      assert.ok(entry.verificationStatus);
      assert.ok(Number.isFinite(entry.timestamp));
    }
    assert.ok(res.actionLog.some((e) => e.actionName.includes("Verifying 15m is selected") && e.verificationStatus === "VERIFIED"));
    assert.ok(res.actionLog.some((e) => e.actionName.includes("Waiting for 15m candle history") && e.verificationStatus === "FAILED"),
      "A confirmed timeframe switch must not pretend a one-candle response is enough for analysis.");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("5. Initial timeframe planning does not auto-apply default indicators before Gemini inspects the chart", () => {
  const steps = buildScalpingContextSteps();
  assert.deepEqual(steps.filter((step) => step.type === "ADD_INDICATOR"), []);
  assert.deepEqual(steps.filter((step) => step.type === "SWITCH_TIMEFRAME").map((step) => step.timeframe), ["15m", "5m"]);
});

test("6. tv-automation clicks modern <div class='value-EzLGe8ai'>1m</div> toolbar button to upgrade to 15m and never re-adds a visible indicator", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    MutationObserver: globalThis.MutationObserver
  };

  let currentTf = "1m";
  let menuOpen = false;
  let runtimeListener = null;
  const observerCallbacks = new Set();
  const windowListeners = new Set();
  const trigger = () => { for (const cb of observerCallbacks) cb(); };

  class CompactNode {
    constructor(tag, attrs = {}, text = "") {
      this._tag = tag;
      this.attrs = { ...attrs };
      this.className = attrs.class || "";
      this.textContent = text;
      this.children = [];
      this.parentElement = null;
      this.listeners = {};
    }
    getAttribute(k) {
      if (k === "class") return this.className;
      return this.attrs[k] ?? null;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    dispatchEvent(evt) {
      for (const fn of this.listeners[evt.type] || []) fn(evt);
      return true;
    }
    click() { return this.dispatchEvent({ type: "click" }); }
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
    closest(sel) {
      let cur = this;
      const parts = sel.split(",").map((s) => s.trim());
      while (cur) {
        if (parts.some((p) => (p === "button" && cur._tag === "button") || (p.includes("button-") && cur.className.includes("button-")))) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }
    getBoundingClientRect() { return { left: 100, top: 12, width: 42, height: 26 }; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(",").map((s) => s.trim());
      const matches = (el) => parts.some((p) => {
        if (p === "button") return el._tag === "button";
        if (p.includes("value-")) return el.className.includes("value-");
        if (p.includes("menuBox-")) return el.className.includes("menuBox-");
        if (p.includes("item-")) return el.className.includes("item-");
        if (p.includes("label-")) return el.className.includes("label-");
        if (p.includes("[data-value]")) return el.getAttribute("data-value") !== null;
        return false;
      });
      const walk = (n) => {
        for (const c of n.children) {
          if (matches(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  // Real TradingView compact TF selector without data-name="time-interval-menu-button" or aria-haspopup!
  const toolbar = new CompactNode("div", { id: "header-toolbar-intervals" });
  const tfBtn = new CompactNode("button", { class: "button-abc isInteractive-xyz" });
  const tfValDiv = new CompactNode("div", { class: "value-EzLGe8ai" }, "1m");
  tfBtn.appendChild(tfValDiv);
  toolbar.appendChild(tfBtn);

  tfBtn.addEventListener("click", () => {
    menuOpen = true;
    trigger();
  });

  const menuPopup = new CompactNode("div", { class: "menuBox-pqr" });
  const item15 = new CompactNode("div", { class: "item-15m", "data-value": "15" });
  const label15 = new CompactNode("div", { class: "label-15m" }, "15 minutes");
  item15.appendChild(label15);
  menuPopup.appendChild(item15);

  item15.addEventListener("click", () => {
    currentTf = "15m";
    tfValDiv.textContent = "15m";
    menuOpen = false;
    for (const fn of windowListeners) {
      fn({
        source: globalThis.window,
        data: {
          source: "tradingview-live-feed",
          activeInstrument: "ICE:EURUSD",
          activeTimeframe: "15m",
          candleSeries: {
            symbol: "ICE:EURUSD",
            timeframe: "15m",
            mode: "snapshot",
            candles: [{ timestamp: 1792224000, open: 1.084, high: 1.086, low: 1.083, close: 1.085, volume: 100 }]
          }
        }
      });
    }
    trigger();
  });

  const existingEmaStudy = {
    querySelector(sel) {
      if (sel.includes("legend-source-title")) return { textContent: "EMA (20)" };
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("legend-value-item")) return [{ textContent: "1.0848" }];
      return [];
    },
    getBoundingClientRect() { return { left: 20, top: 60, width: 120, height: 18 }; }
  };

  try {
    globalThis.MutationObserver = class {
      constructor(cb) { this.cb = cb; observerCallbacks.add(cb); }
      observe() {}
      disconnect() { observerCallbacks.delete(this.cb); }
    };
    globalThis.window = {
      addEventListener(type, fn) { if (type === "message") windowListeners.add(fn); },
      postMessage(msg) {
        if (msg?.source === "tradingview-live-feed-control" && msg?.action === "SYNC") {
          for (const fn of windowListeners) {
            fn({
              source: globalThis.window,
              data: {
                source: "tradingview-live-feed",
                activeInstrument: "ICE:EURUSD",
                activeTimeframe: currentTf,
                candleSeries: {
                  symbol: "ICE:EURUSD",
                  timeframe: currentTf,
                  mode: "snapshot",
                  candles: [{ timestamp: 1792224000, open: 1.084, high: 1.086, low: 1.083, close: 1.085, volume: 100 }]
                }
              }
            });
          }
        }
      }
    };
    globalThis.document = {
      documentElement: null,
      body: { getAttribute: () => null },
      querySelector(sel) {
        if (sel === "#header-toolbar-intervals") return toolbar;
        if (sel.includes("menuBox-") && menuOpen) return menuPopup;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("legend-studies-item")) return [existingEmaStudy];
        return [];
      }
    };
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
        sendMessage: async () => ({ ok: true })
      }
    };

    await import("../content/tv-automation.js?tv-auto-value-div-test");
    const res = await new Promise((resolve) => {
      runtimeListener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [
          { type: "SWITCH_TIMEFRAME", timeframe: "15m", upgradeOnly: true },
          { type: "ADD_INDICATOR", name: "EMA", params: { length: 20 }, skipIfPresent: false }
        ]
      }, {}, resolve);
    });

    assert.equal(res.ok, true, "Must click .value-EzLGe8ai button, open menuBox popup, switch 1m->15m, and skip existing EMA cleanly even when skipIfPresent is false");
    assert.equal(currentTf, "15m");
    assert.equal(tfValDiv.textContent, "15m");
    assert.equal(res.results[1].alreadyPresent, true);
    assert.equal(res.latestState.timeframe, "15m");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("7. offscreen sends the first chart image to Gemini before any indicator or timeframe action", async () => {
  const originals = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };
  let now = 6_000_000, interval, listener, socket;
  const sent = [];
  const initExecs = [];

  class FakeSocketInit {
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 1; socket = this; }
    send(val) { sent.push(JSON.parse(val)); }
    close() { this.readyState = 3; }
    receive(val) { if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(val) }); }
  }

  const request = (msg) => new Promise((resolve) => listener(
    msg,
    { id: "test-extension", url: "chrome-extension://test-extension/sidepanel/panel.html" },
    resolve
  ));

  try {
    Date.now = () => now;
    globalThis.setInterval = (cb) => { interval = cb; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocketInit;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"newsFound\":false}" }] } }] })
    });
    globalThis.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (p) => `chrome-extension://test-extension/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => {
          if (msg.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          if (msg.type === "EXECUTE_TV_AUTOMATION") {
            initExecs.push(msg.steps);
            return {
              ok: true,
              completedSteps: msg.steps.length,
              results: msg.steps.map((s, idx) => ({
                stepIndex: idx,
                ok: true,
                verified: true,
                type: s.type,
                timeframe: s.timeframe || null
              })),
              latestState: {
                symbol: "ICE:EURUSD",
                exchange: "ICE",
                timeframe: "15m",
                lastPrice: 1.085,
                visibleIndicators: ["EMA 20: 1.0846", "RSI (14): 55.2"],
                candleSeries: {
                  symbol: "ICE:EURUSD",
                  exchange: "ICE",
                  timeframe: "15m",
                  mode: "snapshot",
                  candles: [{ timestamp: 1792224000, open: 1.084, high: 1.086, low: 1.083, close: 1.085, volume: 200 }]
                }
              }
            };
          }
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?auto-init-bootstrap-test");
    await request({ target: "offscreen", type: "START_CAPTURE", sessionId: "init1", key: "test-key-123456789" });
    socket.onopen();
    socket.receive({ setupComplete: {} });

    // Live TradingView feed starts on 1m with no indicators
    await request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "ICE:EURUSD",
      activeExchange: "ICE",
      activeTimeframe: "1m",
      visibleIndicators: []
    });
    await request({ target: "offscreen", type: "FRAME", sessionId: "init1", data: "dGVzdA==", capturedAt: now });

    interval();
    await new Promise((r) => setImmediate(r));

    assert.equal(initExecs.length, 0, "Startup must not add indicators or switch timeframes before Gemini inspects the screenshot");
    const firstChartPrompt = sent.filter((m) => m.clientContent).at(-1)?.clientContent?.turns?.[0]?.parts?.[0]?.text || "";
    const systemInstruction = sent.find((m) => m.setup)?.setup?.systemInstruction?.parts?.[0]?.text || "";
    assert.match(firstChartPrompt, /TRADINGVIEW LEGEND\/DOM INDICATORS: NONE DETECTED/);
    assert.match(firstChartPrompt, /identify the candle\/chart pattern/i);
    assert.match(systemInstruction, /do not change the chart before that inspection/i);
    assert.doesNotMatch(firstChartPrompt, /add EMA\(20\) and RSI\(14\)/i);

    await request({ target: "offscreen", type: "STOP" });
  } finally {
    Date.now = originals.now;
    globalThis.setInterval = originals.setInterval;
    globalThis.clearInterval = originals.clearInterval;
    globalThis.chrome = originals.chrome;
    globalThis.WebSocket = originals.WebSocket;
    globalThis.fetch = originals.fetch;
  }
});

test("8. Chart drawing plans stay disabled while intraday context captures 15m and 5m", () => {
  assert.equal(validateAutomationStep({ type: "DRAW_ANNOTATION", tool: "horizontal_line", role: "entry", price: 102.7 }).ok, false);
  const context = buildIntradayContextSteps();
  assert.equal(context[0].timeframe, "1h");
  assert.ok(context.some((step) => step.timeframe === "4h"));
  assert.ok(context.some((step) => step.timeframe === "1D"));
  assert.ok(context.some((step) => step.timeframe === "5m"));
  assert.equal(context.at(-2).timeframe, "15m");
  assert.equal(context.at(-1).type, "CAPTURE_STATE");
  assert.ok(!context.some((step) => step.timeframe === "1m"));
  assert.ok(!context.some((step) => step.type === "SCROLL_CHART"));
});

test("9. Scalping and intraday use separate timeframe pairs", () => {
  const scalping = buildScalpingContextSteps();
  const scalpingSwitches = scalping.filter((step) => step.type === "SWITCH_TIMEFRAME").map((step) => step.timeframe);
  assert.deepEqual(scalpingSwitches, ["15m", "5m"], "Scalping uses 15m setup context and 5m entry (finishes on 5m main)");
  assert.equal(scalping.at(-1).type, "CAPTURE_STATE");

  const intraday = buildIntradayContextSteps();
  const intradaySwitches = intraday.filter((step) => step.type === "SWITCH_TIMEFRAME").map((step) => step.timeframe);
  assert.ok(intradaySwitches.includes("15m"));
  assert.ok(intradaySwitches.includes("5m"));
  assert.equal(intradaySwitches.at(-1), "5m", "Intraday uses 15m setup with 5m confirmation and finishes on 5m primary");
  assert.equal(intradaySwitches.includes("1m"), false);
  assert.ok(intraday.filter((step) => step.type === "CAPTURE_STATE").every((step) => step.waitForCandles),
    "Intraday captures must wait for real candle history on each required timeframe.");
  assert.deepEqual(intraday.filter((step) => step.type === "CAPTURE_STATE").map((step) => step.timeframe),
    ["1h", "4h", "1D", "5m", "15m", "5m"], "Each intraday capture must name its exact target timeframe.");
  assert.ok(scalping.filter((step) => step.type === "CAPTURE_STATE").every((step) => step.waitForCandles),
    "Scalping captures must wait for real candle history on each required timeframe.");
  assert.deepEqual(scalping.filter((step) => step.type === "CAPTURE_STATE").map((step) => step.timeframe),
    ["15m", "5m"], "Scalping capture requests must target context and entry timeframes explicitly.");
});

test("10. Concurrent automation tool calls serialize visual verification without superseding pending checks", async () => {
  const originals = {
    now: Date.now,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };

  let now = 2_000_000;
  let listener = null;
  let interval = null;
  let socket = null;
  const sent = [];
  const workerExecs = [];

  class FakeSocketConcurrent {
    static OPEN = 1;
    constructor() { this.readyState = 1; socket = this; }
    send(value) { sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
    receive(value) { if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(value) }); }
  }

  const request = (message) => new Promise((resolve) => listener(
    message,
    { id: "test-extension", url: "chrome-extension://test-extension/sidepanel/panel.html" },
    resolve
  ));

  try {
    Date.now = () => now;
    globalThis.setInterval = (cb) => { interval = cb; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocketConcurrent;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"newsFound\":false}" }] } }] })
    });
    globalThis.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (p) => `chrome-extension://test-extension/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => {
          if (msg.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          if (msg.type === "EXECUTE_TV_AUTOMATION") {
            workerExecs.push(msg.steps);
            return {
              ok: true,
              completedSteps: msg.steps.length,
              results: msg.steps.map((s, idx) => ({
                stepIndex: idx,
                ok: true,
                verified: true,
                type: s.type,
                timeframe: s.timeframe || null
              })),
              latestState: {
                symbol: "OANDA:EURUSD",
                exchange: "OANDA",
                timeframe: msg.steps[0]?.timeframe || "15m",
                lastPrice: 1.085,
                visibleIndicators: []
              }
            };
          }
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?auto-concurrent-test");
    await request({ target: "offscreen", type: "START_CAPTURE", sessionId: "conc1", key: "test-key-123456789" });
    socket.onopen();
    socket.receive({ setupComplete: {} });
    await request({ target: "offscreen", type: "FRAME", sessionId: "conc1", data: "dGVzdA==", capturedAt: now });
    interval();
    await new Promise((r) => setImmediate(r));

    // Send two automation tool calls in one batch — must run sequentially without superseding each other
    socket.receive({
      toolCall: {
        functionCalls: [
          { id: "batch-1", name: "tv_switch_timeframe", args: { timeframe: "5m" } },
          { id: "batch-2", name: "tv_switch_timeframe", args: { timeframe: "5m" } }
        ]
      }
    });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(workerExecs.length, 1, "Second tool call in batch must wait until first visual verification finishes");
    assert.equal(workerExecs[0][0].timeframe, "5m");

    let frameSeq = 0;
    const visualPrompts = () => sent
      .filter((m) => m.clientContent)
      .map((m) => m.clientContent.turns[0].parts[0].text || "")
      .filter((text) => text.includes("ACTION VERIFICATION MODE"));

    const waitAndVerify = async (expectedTf) => {
      const beforeCount = visualPrompts().length;
      let prompt = "";
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        frameSeq += 1;
        await request({ target: "offscreen", type: "FRAME", sessionId: "conc1", data: "dGVzdA==", capturedAt: now + frameSeq });
        await new Promise((r) => setTimeout(r, 20));
        const prompts = visualPrompts();
        if (prompts.length > beforeCount) {
          prompt = prompts.at(-1);
          break;
        }
      }
      assert.match(prompt, new RegExp(expectedTf));
      const actionId = prompt.match(/action_id=(act_[^\.]+)\./)[1];
      return actionId;
    };

    const actionId1 = await waitAndVerify("5m");

    // While visual verification #1 is awaiting report_action_verification, another tv_* call arrives -> must return busy without superseding actionId1
    socket.receive({
      toolCall: {
        functionCalls: [
          { id: "interloper-1", name: "tv_switch_timeframe", args: { timeframe: "1h" } }
        ]
      }
    });
    const busyMsg = sent.filter((m) => m.toolResponse).at(-1);
    assert.equal(busyMsg.toolResponse.functionResponses[0].id, "interloper-1");
    assert.equal(busyMsg.toolResponse.functionResponses[0].response.status, "busy");

    // Now confirm actionId1 -> batch-2 (primary 5m) should proceed cleanly
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "visual-1",
          name: "report_action_verification",
          args: { action_id: actionId1, visible: true, position_correct: true, confidence: 95, note: "5m visible" }
        }]
      }
    });

    const actionId2 = await waitAndVerify("5m");
    assert.equal(workerExecs.length, 2, "Second batched step runs after first visual check succeeds");
    assert.equal(workerExecs[1][0].timeframe, "5m");

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "visual-2",
          name: "report_action_verification",
          args: { action_id: actionId2, visible: true, position_correct: true, confidence: 95, note: "5m visible" }
        }]
      }
    });
    await new Promise((r) => setTimeout(r, 80));

    const batchResp = sent.filter((m) => m.toolResponse).at(-1).toolResponse.functionResponses;
    assert.equal(batchResp.length, 2);
    assert.equal(batchResp[0].id, "batch-1");
    assert.equal(batchResp[0].response.status, "verified");
    assert.equal(batchResp[1].id, "batch-2");
    assert.equal(batchResp[1].response.status, "verified");

    const statusNow = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(statusNow.automationStatus.status, "VERIFIED");
    assert.equal(statusNow.automationStatus.error, "");

    await request({ target: "offscreen", type: "STOP" });
  } finally {
    Date.now = originals.now;
    globalThis.setInterval = originals.setInterval;
    globalThis.clearInterval = originals.clearInterval;
    globalThis.chrome = originals.chrome;
    globalThis.WebSocket = originals.WebSocket;
    globalThis.fetch = originals.fetch;
  }
});

test("11. tv_explore_timeframes verifies final switch via silent-stall REST grace fallback without failing on step 4", async () => {
  const origSetTimeout = globalThis.setTimeout;
  const originals = {
    now: Date.now,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: origSetTimeout,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };

  let now = 8_000_000;
  let listener = null;
  let interval = null;
  let socket = null;
  const sent = [];
  const workerExecs = [];
  const restVisualChecks = [];

  class FakeSocketSilentVisual {
    static OPEN = 1;
    constructor() { this.readyState = 1; socket = this; }
    send(value) { sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
    receive(value) { if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(value) }); }
  }

  const request = (message) => new Promise((resolve) => listener(
    message,
    { id: "test-extension", url: "chrome-extension://test-extension/sidepanel/panel.html" },
    resolve
  ));

  const makeBars = (count, stepSec, base) => Array.from({ length: count }, (_, idx) => {
    const p = base + idx * 0.2;
    return { timestamp: 1792200000 + idx * stepSec, open: p, high: p + 0.5, low: p - 0.3, close: p + 0.1, volume: 120 + idx };
  });

  try {
    Date.now = () => now;
    globalThis.setInterval = (cb) => { interval = cb; return 1; };
    globalThis.clearInterval = () => {};
    // Fast-forward only internal automation delays/grace fallback timers (not test loops)
    globalThis.setTimeout = (fn, ms, ...args) => {
      const scaled = ms === 8_000 ? 40 : ms === 1_200 ? 15 : ms;
      return origSetTimeout(fn, scaled, ...args);
    };
    globalThis.WebSocket = FakeSocketSilentVisual;
    globalThis.fetch = async (url, options = {}) => {
      const body = JSON.parse(options.body || "{}");
      const screenshot = body.contents?.[0]?.parts?.find((part) => part.inlineData);
      if (screenshot) {
        restVisualChecks.push({ url, text: body.contents[0].parts[0].text });
        return {
          ok: true,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    visible: true,
                    position_correct: true,
                    confidence: 91,
                    problem: "",
                    recovery: "NONE",
                    note: "15m chart visibly active."
                  })
                }]
              }
            }]
          })
        };
      }
      return {
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"newsFound\":false}" }] } }] })
      };
    };
    globalThis.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (p) => `chrome-extension://test-extension/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => {
          if (msg.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          if (msg.type === "EXECUTE_TV_AUTOMATION") {
            workerExecs.push(msg.steps[0]);
            const step = msg.steps[0];
            const tf = step.timeframe || "15m";
            const candles = tf === "5m" ? makeBars(24, 300, 103) : makeBars(26, 900, 102.5);
            return {
              ok: true,
              completedSteps: 1,
              results: [{
                stepIndex: 0,
                ok: true,
                verified: true,
                type: step.type,
                timeframe: tf,
                chartState: {
                  symbol: "OANDA:AUDJPY",
                  exchange: "OANDA",
                  timeframe: tf,
                  lastPrice: candles.at(-1).close,
                  candleSeries: {
                    symbol: "OANDA:AUDJPY",
                    exchange: "OANDA",
                    timeframe: tf,
                    mode: "snapshot",
                    candles
                  }
                }
              }],
              latestState: {
                symbol: "OANDA:AUDJPY",
                exchange: "OANDA",
                timeframe: tf,
                lastPrice: candles.at(-1).close,
                visibleIndicators: []
              }
            };
          }
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?explore-grace-fallback-test");
    await request({ target: "offscreen", type: "START_CAPTURE", sessionId: "exp1", key: "test-key-123456789" });
    socket.onopen();
    socket.receive({ setupComplete: {} });
    await request({ target: "offscreen", type: "FRAME", sessionId: "exp1", data: "dGVzdA==", capturedAt: now });
    interval();
    await new Promise((r) => origSetTimeout(r, 10));

    // Call tv_explore_timeframes — simulate fresh frames arriving after steps while Gemini Live never replies
    // (no report_action_verification AND no turnComplete)
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "explore-call-1",
          name: "tv_explore_timeframes",
          args: {}
        }]
      }
    });

    // Use origSetTimeout for waiting up to 2s while feeding fresh frames synchronously in the wait loop
    for (let i = 0; i < 60; i++) {
      now += 10;
      await request({ target: "offscreen", type: "FRAME", sessionId: "exp1", data: "dGVzdA==", capturedAt: now });
      await new Promise((r) => origSetTimeout(r, 30));
      if (sent.some((m) => m.toolResponse?.functionResponses?.[0]?.id === "explore-call-1")) break;
    }

    const exploreResp = sent.find((m) => m.toolResponse?.functionResponses?.[0]?.id === "explore-call-1")
      ?.toolResponse?.functionResponses?.[0]?.response;
    assert.ok(exploreResp, "tv_explore_timeframes must complete and return toolResponse");
    assert.equal(exploreResp.status, "verified", JSON.stringify(exploreResp));
    assert.equal(restVisualChecks.length, 1, "Only final SWITCH_TIMEFRAME in tv_explore_timeframes should run REST grace visual verification");

    const statusNow = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(statusNow.automationStatus.status, "VERIFIED");
    assert.ok(statusNow.multiTimeframe.analyses["15m"].available, "15m analysis must be available with 26 candles");
    assert.ok(statusNow.multiTimeframe.analyses["5m"].available, "5m analysis must be available with 24 candles");

    await request({ target: "offscreen", type: "STOP" });
  } finally {
    Date.now = originals.now;
    globalThis.setInterval = originals.setInterval;
    globalThis.clearInterval = originals.clearInterval;
    globalThis.setTimeout = originals.setTimeout;
    globalThis.chrome = originals.chrome;
    globalThis.WebSocket = originals.WebSocket;
    globalThis.fetch = originals.fetch;
  }
});

test("12. buildMinimalModeSteps skips captured timeframes, supports 4h/1h/15m/5m Intraday & 1h/15m/5m Scalping, and keeps 5m main", () => {
  const scalp = getTradingModeTimeframes("SCALPING");
  const intra = getTradingModeTimeframes("INTRADAY");
  assert.deepEqual([scalp.bias, scalp.context, scalp.entry, scalp.primary], ["1h", "15m", "5m", "5m"]);
  assert.deepEqual([intra.bias, intra.context, intra.entry, intra.primary], ["4h", "1h", "15m", "5m"]);
  assert.equal(scalp.primary, "5m", "Scalping main entry timeframe must stay 5m");
  assert.equal(intra.primary, "5m", "Intraday main entry timeframe must stay 5m");

  // Nothing missing -> 0 switches (avoids unnecessary switching)
  assert.deepEqual(buildMinimalModeSteps({ mode: "INTRADAY", missingTimeframes: [], activeTimeframe: "5m" }), []);

  // Full Intraday missing -> 4h (bias) -> 1h (trend) -> 15m (setup) -> 5m (main entry)
  const fullIntra = buildMinimalModeSteps({ mode: "INTRADAY", missingTimeframes: ["4h", "1h", "15m", "5m"], activeTimeframe: "5m" });
  assert.deepEqual(fullIntra.filter((s) => s.type === "SWITCH_TIMEFRAME").map((s) => s.timeframe), ["4h", "1h", "15m", "5m"]);

  // Partial Intraday (4h + 1h + 5m already captured, only 15m missing) -> switches to 15m then restores 5m main
  const partIntra = buildMinimalModeSteps({ mode: "INTRADAY", missingTimeframes: ["15m"], activeTimeframe: "5m" });
  assert.deepEqual(partIntra.filter((s) => s.type === "SWITCH_TIMEFRAME").map((s) => s.timeframe), ["15m", "5m"]);

  // Scalping missing 1h & 15m (with 5m entry already captured) -> visits 1h -> 15m -> returns to 5m main
  const partScalp = buildMinimalModeSteps({ mode: "SCALPING", missingTimeframes: ["1h", "15m"], activeTimeframe: "5m" });
  assert.deepEqual(partScalp.filter((s) => s.type === "SWITCH_TIMEFRAME").map((s) => s.timeframe), ["1h", "15m", "5m"]);
});
