import test from "node:test";
import assert from "node:assert/strict";

test("sidebar shares TradingView tab, renders BUY/WAIT signal plan, and computes risk/position size from user balance", async () => {
  const original = {
    chrome: globalThis.chrome,
    document: globalThis.document,
    window: globalThis.window,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now
  };
  const elements = new Map(), intervals = [], messages = [];
  let choose, rejectPicker, panelListener, inClick = false, pickerWasInClick = false,
    stopped = false, workerMonitoring = false;

  const makeElement = () => ({
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    className: "",
    children: [],
    classList: { toggle: () => {} },
    handlers: {},
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
    },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children; },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    setAttribute(name, value) { this[name] = value; }
  });

  const element = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };

  const video = element("tab-video");
  Object.assign(video, {
    readyState: 2, videoWidth: 1280, videoHeight: 720,
    play: async () => {}, pause: () => {}, srcObject: null
  });
  const canvas = element("work-canvas");
  Object.assign(canvas, {
    width: 0, height: 0,
    getContext: () => ({
      drawImage: () => {},
      getImageData: (x) => ({ data: x < 640 ? [10, 10, 10] : [200, 200, 200] })
    }),
    toDataURL: () => "data:image/jpeg;base64,dGVzdA=="
  });

  const track = {
    getSettings: () => ({ displaySurface: "browser" }),
    addEventListener: () => {},
    stop: () => { stopped = true; }
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };

  try {
    globalThis.document = {
      getElementById: element,
      createElement: () => makeElement(),
      createTextNode: (text) => ({ textContent: text }),
      querySelectorAll: () => []
    };
    globalThis.window = { addEventListener: () => {} };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: () => {
            pickerWasInClick = inClick;
            return new Promise((resolve, reject) => { choose = resolve; rejectPicker = reject; });
          }
        }
      }
    });
    globalThis.setInterval = (callback) => { intervals.push(callback); return intervals.length; };
    globalThis.clearInterval = () => {};
    globalThis.chrome = {
      runtime: {
        sendMessage: async (message) => {
          messages.push(message);
          if (message.type === "GET_STATUS") {
            return {
              ok: true,
              status: {
                phase: workerMonitoring ? "MONITORING" : "IDLE",
                connection: "DISCONNECTED",
                direction: "WAIT"
              }
            };
          }
          if (message.type === "START_CAPTURE") {
            workerMonitoring = true;
            return {
              ok: true,
              sessionId: "one",
              status: { phase: "MONITORING", connection: "CONNECTING", direction: "WAIT" }
            };
          }
          if (message.type === "STOP") {
            workerMonitoring = false;
            return { ok: true, status: { phase: "STOPPED", connection: "DISCONNECTED", direction: "WAIT" } };
          }
          return { ok: true };
        },
        onMessage: { addListener: (fn) => { panelListener = fn; } },
        openOptionsPage: async () => { throw new Error("Settings must remain in sidebar"); }
      },
      storage: {
        local: { setAccessLevel: async () => {}, get: async () => ({}) },
        onChanged: { addListener: () => {} }
      }
    };

    await import("../sidepanel/panel.js?tv-panel-share-test");
    inClick = true;
    element("share").handlers.click();
    inClick = false;
    assert.equal(pickerWasInClick, true);
    assert.equal(messages.some((m) => m.type === "START_CAPTURE"), false);

    choose(stream);
    for (let i = 0; i < 10 && !messages.some((m) => m.type === "FRAME"); i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(messages.some((m) => m.type === "START_CAPTURE"));
    for (let i = 0; i < 10 && !messages.some((m) => m.type === "REFRESH_ANALYSIS"); i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    for (let i = 0; i < 10 && messages.filter((m) => m.type === "FRAME").length < 2; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const frameIndex = messages.findIndex((m) => m.type === "FRAME");
    const refreshIndex = messages.findIndex((m) => m.type === "REFRESH_ANALYSIS");
    const lastFrameIndex = messages.map((m) => m.type).lastIndexOf("FRAME");
    assert.ok(refreshIndex > frameIndex && lastFrameIndex > refreshIndex, `Every newly shared chart is refreshed between fresh tab captures: ${messages.map((m) => m.type).join(",")}`);

    const observedAt = Date.now();

    // 1. Signal arrives when user has NOT entered an account balance yet
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        direction: "BUY",
        marketAnalysis: "BULLISH",
        observedInstrument: "RELIANCE",
        observedExchange: "NSE",
        observedTimeframe: "15m",
        lastFrameAt: observedAt,
        lastPrice: 2500,
        lastPriceInstrument: "RELIANCE",
        observedPattern: "Bullish Engulfing",
        newsStatus: "FOUND",
        newsImpact: "SUPPORTIVE",
        newsBias: "BULLISH",
        newsSummary: "Strong Q3 refining margins reported.",
        newsCatalysts: ["Quarterly earnings support the sector."],
        upcomingEvents: [{
          name: "RBI policy decision",
          scheduledAt: "2026-12-03T10:00:00+05:30",
          timeZone: "Asia/Kolkata",
          scope: "INR",
          impact: "HIGH"
        }],
        visibleEventContext: "NSE earnings marker near current candles",
        visibleEventRisk: "LOW",
        newsSources: ["reuters.com"],
        signal: {
          id: "tv-sig-1",
          instrument: "RELIANCE",
          exchange: "NSE",
          timeframe: "15m",
          direction: "BUY",
          marketAnalysis: "BULLISH",
          entryPrice: 2500,
          entryZoneMin: 2495,
          entryZoneMax: 2505,
          stopLoss: 2460,
          takeProfit: 2600,
          riskReward: 2.5,
          riskRewardText: "1:2.5",
          suggestedRiskPercent: 1,
          confidencePercent: 85,
          reasoning: "Bullish structure + support bounce + strong margins",
          status: "ACTIVE"
        }
      }
    });

    assert.equal(element("sig-market").textContent, "NSE:RELIANCE");
    assert.equal(element("sig-timeframe").textContent, "15m");
    assert.equal(element("sig-market-analysis").textContent, "Bullish");
    assert.equal(element("sig-signal").textContent, "BUY");
    assert.equal(element("sig-entry").textContent, "2495.00–2505.00");
    assert.equal(element("sig-sl").textContent, "2460.00");
    assert.equal(element("sig-tp").textContent, "2600.00");
    assert.equal(element("sig-rr").textContent, "1:2.5");
    assert.equal(element("position-size").textContent, "2 shares", "The configured ₹100 cash risk cap supports sizing without an account balance for INR stocks.");
    assert.match(element("news-content").textContent, /refining margins/);
    assert.match(element("news-content").textContent, /RBI policy decision/);
    assert.match(element("news-content").textContent, /NSE earnings marker/);
    assert.match(element("news-content").textContent, /Quarterly earnings support/);

    // 2. Account percentage risk is capped at ₹100 -> Position Size 2 shares
    element("account-balance").value = "100000";
    element("account-balance").handlers.input({ target: { value: "100000" } });
    assert.equal(element("max-risk-amount").textContent, "₹100.00 / ₹250.00");
    assert.equal(element("position-size").textContent, "2 shares");

    // 3. Reconnecting keeps shared tab alive
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "RECONNECTING",
        direction: "WAIT",
        retryAt: Date.now() + 3_000
      }
    });
    assert.equal(video.srcObject, stream);
    assert.equal(element("live-pill").textContent, "RETRYING");
    assert.match(element("instruction").textContent, /Next attempt in 3s/);
    assert.equal(messages.some((m) => m.type === "STOP"), false);

    // 4. Settings view keeps capture alive
    element("settings").handlers.click();
    assert.equal(element("settings-view").hidden, false);
    assert.equal(element("dashboard-view").hidden, true);
    assert.equal(element("settings")["aria-label"], "Back to dashboard");
    element("settings").handlers.click();

    // 5. Stop button ends capture
    element("stop").handlers.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, true);
    assert.equal(video.srcObject, null);

    // 6. Picker rejection surfaces error cleanly
    element("share").handlers.click();
    rejectPicker(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(element("message").textContent, /No tab was shared/);
  } finally {
    globalThis.chrome = original.chrome;
    globalThis.document = original.document;
    globalThis.window = original.window;
    if (original.navigator) Object.defineProperty(globalThis, "navigator", original.navigator);
    else delete globalThis.navigator;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
    Date.now = original.now;
  }
});

test("sidebar current price updates cleanly on consecutive ticks and never double-prefixes exchanges", async () => {
  const original = {
    chrome: globalThis.chrome,
    document: globalThis.document,
    window: globalThis.window,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now
  };
  let now = 3_000_000;
  const elements = new Map();
  let panelListener;

  const makeElement = () => ({
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    className: "",
    children: [],
    classList: { toggle: () => {} },
    handlers: {},
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
    },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children; },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    setAttribute() {}
  });
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };

  try {
    Date.now = () => now;
    globalThis.document = {
      getElementById: element,
      createElement: () => makeElement(),
      createTextNode: (text) => ({ textContent: text }),
      querySelectorAll: () => []
    };
    globalThis.window = { addEventListener: () => {} };
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.chrome = {
      runtime: {
        sendMessage: async (m) => m.type === "GET_STATUS" ? { ok: true, status: { phase: "IDLE", connection: "DISCONNECTED", direction: "WAIT" } } : { ok: true },
        onMessage: { addListener: (fn) => { panelListener = fn; } }
      },
      storage: {
        local: { get: async () => ({}) },
        onChanged: { addListener() {} }
      }
    };

    const panelMod = await import("../sidepanel/panel.js?panel-price-test");

    // Live updates from unshared TradingView tabs must not drive the panel.
    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:AUDJPY",
      activeExchange: "OANDA",
      activeTimeframe: "5m",
      quotes: [{ instrument: "OANDA:AUDJPY", price: 103.42, timestampMs: now, receivedAt: now }]
    });
    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:AUDJPY",
      activeExchange: "OANDA",
      activeTimeframe: "30m",
      quotes: [{ instrument: "OANDA:AUDJPY", price: 103.43, timestampMs: now, receivedAt: now }]
    });
    assert.equal(element("timeframe").textContent, "Timeframe: —");
    assert.equal(element("instrument").textContent, "Market: —");

    panelListener({
      target: "panel",
      type: "STATUS",
      status: { phase: "MONITORING", connection: "CONNECTED", direction: "WAIT" }
    });

    // 1. LIVE_CHART_UPDATE arrives with OANDA:AUDJPY and exchange OANDA (must not double-prefix OANDA:OANDA:AUDJPY)
    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:AUDJPY",
      activeExchange: "OANDA",
      activeTimeframe: "15m",
      quotes: [{ instrument: "OANDA:AUDJPY", price: 103.42, timestampMs: now, receivedAt: now }],
      candleSeries: {
        symbol: "OANDA:AUDJPY",
        exchange: "OANDA",
        timeframe: "15m",
        mode: "snapshot",
        candles: [
          { timestamp: 1792222500, open: 103.30, high: 103.45, low: 103.25, close: 103.42, volume: 110 }
        ]
      }
    });
    assert.equal(element("instrument").textContent, "Market: OANDA:AUDJPY");
    assert.equal(element("live-feed-price").textContent, "103.420");
    assert.equal(element("fact-price").textContent, "Price: 103.420");
    assert.equal(element("live-feed-status-pill").textContent, "LIVE");
    assert.equal(panelMod.getActiveCandles().length, 1);

    // Live du tick updates current candle close and adds new candle cleanly
    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:AUDJPY",
      activeExchange: "OANDA",
      activeTimeframe: "15m",
      candleSeries: {
        symbol: "OANDA:AUDJPY",
        exchange: "OANDA",
        timeframe: "15m",
        mode: "update",
        candles: [
          { timestamp: 1792222500, open: 103.30, high: 103.50, low: 103.25, close: 103.49, volume: 155 }
        ]
      }
    });
    assert.equal(panelMod.getActiveCandles().length, 1);
    assert.equal(panelMod.getActiveCandles()[0].close, 103.49);

    // 2. Quote feed ages out (>12s stale), then STATUS delivers newer visual marketData prices (103.58 -> 103.90)
    now += 12_000;
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "AUD/JPY",
        observedExchange: "OANDA",
        observedTimeframe: "15m",
        direction: "WAIT",
        lastPrice: 103.58,
        lastPriceInstrument: "AUD/JPY",
        lastFrameAt: now,
        marketData: { symbol: "AUD/JPY", exchange: "OANDA", price: 103.58, timestamp: now, receivedAt: now, dataStatus: "live" }
      }
    });
    assert.equal(element("instrument").textContent, "Market: OANDA:AUD/JPY");
    assert.equal(element("live-feed-price").textContent, "103.580", "Fresh marketData must override stale quoteFeed entry");
    assert.equal(element("live-feed-status-pill").textContent, "LIVE");

    now += 2_000;
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "AUD/JPY",
        observedExchange: "OANDA",
        observedTimeframe: "15m",
        direction: "WAIT",
        lastPrice: 103.90,
        lastPriceInstrument: "AUD/JPY",
        lastFrameAt: now,
        marketData: { symbol: "AUD/JPY", exchange: "OANDA", price: 103.90, timestamp: now, receivedAt: now, dataStatus: "live" }
      }
    });
    assert.equal(element("live-feed-price").textContent, "103.900", "Consecutive STATUS price update must not stick at 103.580");
    assert.equal(element("fact-price").textContent, "Price: 103.900");

    // 3. Repeated ICE:EURUSD updates + STATUS with empty exchange must deduplicate market-change logs and avoid NEUTRAL (NONE) spam
    const debugChildren = element("debug-log").children;
    const entryText = (el) => [el.textContent || "", ...(el.children || []).map((c) => c.textContent || "")].join("");
    const countMarketChanged = (sym) => debugChildren.filter((el) => entryText(el).includes(`TradingView market changed -> ${sym}`)).length;

    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "ICE:EURUSD",
      activeExchange: "ICE",
      activeTimeframe: "15m",
      quotes: [{ instrument: "ICE:EURUSD", price: 1.0852, timestampMs: now, receivedAt: now }]
    });
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "EURUSD",
        observedExchange: "",
        observedTimeframe: "15m",
        direction: "WAIT",
        indicatorConfirmation: "CONFIRMED_SELL",
        indicatorsObserved: "EMA Ribbon"
      }
    });
    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "ICE:EURUSD",
      activeExchange: "ICE",
      activeTimeframe: "15m",
      quotes: [{ instrument: "ICE:EURUSD", price: 1.0853, timestampMs: now + 500, receivedAt: now + 500 }]
    });
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "EURUSD",
        observedExchange: "",
        observedTimeframe: "15m",
        direction: "WAIT",
        indicatorConfirmation: "NEUTRAL",
        indicatorsObserved: "NONE"
      }
    });
    panelListener({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "ICE:EURUSD",
      activeExchange: "ICE",
      activeTimeframe: "15m",
      quotes: [{ instrument: "ICE:EURUSD", price: 1.0854, timestampMs: now + 1000, receivedAt: now + 1000 }]
    });

    assert.equal(countMarketChanged("ICE:EURUSD"), 1, "Must log market change -> ICE:EURUSD only once, never repeatedly");
    assert.equal(element("timeframe").textContent, "Timeframe: 15m");
    assert.equal(
      debugChildren.some((el) => entryText(el).includes("NEUTRAL (NONE)")),
      false,
      "Must never log spurious Indicators: NEUTRAL (NONE) flicker"
    );
  } finally {
    globalThis.chrome = original.chrome;
    globalThis.document = original.document;
    globalThis.window = original.window;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
    Date.now = original.now;
  }
});
