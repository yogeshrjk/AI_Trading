import test from "node:test";
import assert from "node:assert/strict";
import { analyzeMarketStructure } from "../shared/market-structure.mjs";

function bar(i, o, h, l, c, v = 100, baseTs = 1700000000) {
  return { timestamp: baseTs + i * 300, open: o, high: h, low: l, close: c, volume: v };
}

function buildBullishSmcCandles() {
  return [
    bar(0, 126.0, 126.5, 124.0, 124.2),
    bar(1, 124.2, 124.5, 121.8, 122.0),
    bar(2, 122.0, 122.2, 119.5, 119.8),
    bar(3, 119.8, 123.5, 119.7, 123.0),
    bar(4, 123.0, 125.0, 122.5, 124.0),
    bar(5, 124.0, 124.1, 117.0, 117.2),
    bar(6, 117.2, 117.4, 115.5, 115.8),
    bar(7, 115.8, 119.5, 115.7, 119.2),
    bar(8, 119.2, 121.0, 118.8, 120.2),
    bar(9, 120.2, 120.3, 112.0, 112.4),
    bar(10, 112.4, 112.6, 110.2, 110.5),
    bar(11, 110.5, 112.6, 110.4, 112.4),
    bar(12, 112.4, 113.8, 111.8, 112.0),
    bar(13, 112.0, 112.1, 110.5, 110.8),
    bar(14, 110.8, 111.0, 109.4, 110.7),
    bar(15, 110.6, 110.7, 109.8, 110.0),
    bar(16, 110.0, 114.6, 109.9, 114.4),
    bar(17, 114.4, 119.2, 113.6, 114.2),
    bar(18, 114.2, 114.3, 111.4, 111.6),
    bar(19, 111.6, 112.4, 110.2, 112.0)
  ];
}

function buildRadarFallbackCandles() {
  const candles = Array.from({ length: 80 }, (_, index) => {
    const close = 100 + index * 0.15 + Math.sin(index / 3) * 0.6;
    return {
      timestamp: 1700000000 + index * 60,
      open: close - 0.12,
      high: close + 0.5 + (index === 70 ? 20 : 0),
      low: close - 0.6,
      close,
      volume: 100 + (index % 7) * 10
    };
  });
  const structure = analyzeMarketStructure(candles);
  const sweptLow = structure.swingLows
    .filter((pivot) => pivot.index < 77 && 79 - pivot.index <= 20)
    .at(-1);
  assert.ok(sweptLow, "Fixture must include a recent swing low to sweep");
  const last = candles.at(-1);
  candles[79] = {
    ...last,
    open: last.close - 0.25,
    high: last.close + 0.4,
    low: sweptLow.price - 0.25,
    volume: 300
  };
  return candles;
}

test("Scenario 11 & 12 + Hybrid Offscreen SMC: strict SMC signal, API disconnection, and symbol/timeframe change isolation", async () => {
  const originals = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };

  let now = 5_000_000;
  let interval = null;
  let listener = null;
  let socket = null;
  const sentToGemini = [];
  const workerMessages = [];

  class FakeSocketSmc {
    static OPEN = 1;
    static CLOSING = 2;
    constructor(url) { this.url = url; this.readyState = 1; socket = this; }
    send(val) { sentToGemini.push(JSON.parse(val)); }
    close() { this.readyState = 3; }
    receive(val) { if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(val) }); }
  }

  const request = (msg) => new Promise((resolve) => listener(
    msg,
    { id: "test-ext", url: "chrome-extension://test-ext/sidepanel/panel.html" },
    resolve
  ));
  const runTick = async () => {
    interval();
    await new Promise((r) => setImmediate(r));
  };
  const sendFrame = () => request({
    target: "offscreen",
    type: "FRAME",
    sessionId: "smc-sess",
    data: "dGVzdA==",
    capturedAt: now
  });

  try {
    Date.now = () => now;
    globalThis.setInterval = (cb) => { interval = cb; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocketSmc;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                newsFound: false,
                impact: "NONE_FOUND",
                bias: "NEUTRAL",
                summary: "No major news found."
              })
            }]
          }
        }]
      })
    });
    globalThis.chrome = {
      runtime: {
        id: "test-ext",
        getURL: (p) => `chrome-extension://test-ext/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => {
          workerMessages.push(msg);
          if (msg.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?smc-hybrid-test");
    const started = await request({
      target: "offscreen",
      type: "START_CAPTURE",
      sessionId: "smc-sess",
      key: "test-key-1234567890",
      automationEnabled: false,
      tradingMode: "INTRADAY",
      analysisOptions: {
        strictSmc: true,
        minRiskReward: 1.2,
        analysisIntervalMs: 500,
        smcTimeframes: ["1D", "4h", "1h", "15m", "5m", "1m"]
      }
    });
    assert.equal(started.ok, true);
    socket.onopen();
    socket.receive({ setupComplete: {} });

    // Seed 5m + 15m SMC candles for OANDA:XAUUSD
    const smcCandles = buildBullishSmcCandles();
    for (const tf of ["5m", "15m"]) {
      await request({
        type: "LIVE_CHART_UPDATE",
        activeInstrument: "OANDA:XAUUSD",
        activeExchange: "OANDA",
        activeTimeframe: tf,
        candleSeries: {
          symbol: "OANDA:XAUUSD",
          exchange: "OANDA",
          timeframe: tf,
          mode: "snapshot",
          candles: smcCandles
        }
      });
    }

    const preObservationStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(preObservationStatus.strategyRadar.contextOnly, true);
    assert.equal(preObservationStatus.strategyRadar.methods.length, 20);
    assert.equal(preObservationStatus.strategyRadar.closedBarCount, smcCandles.length - 1);
    assert.ok(preObservationStatus.strategyRadar.methods.every((method) => method.contextOnly));

    await sendFrame();
    await runTick();

    const turn1 = sentToGemini.filter((m) => m.clientContent).at(-1);
    const promptText = turn1.clientContent.turns[0].parts[0].text;
    assert.match(promptText, /DETERMINISTIC SMC ENGINE/, "Prompt must inject deterministic SMC engine telemetry");
    assert.match(promptText, /CLOSED-CANDLE STRATEGY RADAR/);
    assert.match(promptText, /alternatives on every frame/i);
    assert.match(promptText, /waiting exclusively for an unconfirmed method/i);
    const [, a1, f1] = promptText.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    // 1. Discrepancy check: AI returns SELL while deterministic SMC is BUY -> must stay WAIT
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "smc-call-1",
          name: "submit_observation",
          args: {
            analysis_id: a1,
            frame_id: f1,
            observed_instrument: "XAUUSD",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "COMPLETED",
            current_price: 112.2,
            market_trend: "BEARISH",
            action: "SIGNAL",
            direction: "SELL",
            reason_code: "AI_CONFLICT",
            note: "AI sees bearish resistance."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const conflictStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(conflictStatus.direction, "WAIT", "Hybrid cross-check must block conflicting AI vs deterministic setup");
    assert.equal(conflictStatus.connectionHealth, "LIVE");
    assert.equal(conflictStatus.strategyRadar.closedBarCount, smcCandles.length);

    // 2. Agreement: AI confirms bullish SMC setup -> deterministic BUY signal with TP1/TP2/TP3 emitted
    now += 1_000;
    await sendFrame();
    await runTick();
    const turn2 = sentToGemini.filter((m) => m.clientContent).at(-1);
    const [, a2, f2] = turn2.clientContent.turns[0].parts[0].text.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "smc-call-2",
          name: "submit_observation",
          args: {
            analysis_id: a2,
            frame_id: f2,
            observed_instrument: "XAUUSD",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "COMPLETED",
            current_price: 112.2,
            market_trend: "BULLISH",
            market_direction_5: "WEAK_BULLISH",
            bos_choch_type: "bullish_choch",
            liquidity_sweep_type: "sell_side_sweep",
            liquidity_sweep_level: 109.4,
            liquidity_sweep_status: "CONFIRMED",
            displacement: "BULLISH",
            zone_type: "DEMAND",
            zone_lower: 109.8,
            zone_upper: 110.6,
            zone_status: "TESTED",
            action: "SIGNAL",
            direction: "BUY",
            reason_code: "SMC_CONFIRMED",
            note: "SSL swept + bullish CHoCH + demand retest confirmed."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const buyStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(buyStatus.direction, "BUY", buyStatus.instruction);
    assert.equal(buyStatus.signal.status, "ACTIVE");
    assert.deepEqual(buyStatus.signal.methodAgreement, ["Deterministic SMC", "Visual AI"]);
    assert.ok(buyStatus.signal.takeProfit1 > buyStatus.signal.entryPrice);
    assert.ok(buyStatus.signal.takeProfit2 > buyStatus.signal.takeProfit1);
    assert.ok(workerMessages.some((m) => m.type === "SYNC_SMC_OVERLAY" && m.overlay?.symbol === "XAUUSD"));

    // 3. Scenario 11: Gemini API disconnection transitions to RECONNECTING while preserving monitoring
    socket.onclose({ code: 1006, reason: "Network dropped" });
    const discStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(discStatus.connection, "RECONNECTING");
    assert.equal(discStatus.connectionHealth, "RECONNECTING");
    assert.equal(discStatus.monitoring, "ACTIVE");

    // 4. Scenario 12: Switching TradingView symbol clears active signal and SMC cache
    await request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "BINANCE:BTCUSDT",
      activeExchange: "BINANCE",
      activeTimeframe: "15m"
    });
    const switchedStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(switchedStatus.observedInstrument, "BTCUSDT");
    assert.equal(switchedStatus.direction, "WAIT");
    assert.equal(switchedStatus.signal, null);

    assert.equal((await request({ target: "offscreen", type: "STOP" })).ok, true);
    await new Promise((r) => setTimeout(r, 80));
  } finally {
    Date.now = originals.now;
    globalThis.setInterval = originals.setInterval;
    globalThis.clearInterval = originals.clearInterval;
    globalThis.chrome = originals.chrome;
    globalThis.WebSocket = originals.WebSocket;
    globalThis.fetch = originals.fetch;
  }
});

test("confirmed strategy radar plus local technical analysis can produce a validated signal", async () => {
  const originals = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };
  let now = 9_000_000;
  let interval = null;
  let listener = null;
  let socket = null;
  const sentToGemini = [];

  class FakeSocketRadar {
    static OPEN = 1;
    constructor() { this.readyState = 1; socket = this; }
    send(value) { sentToGemini.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
    receive(value) {
      if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(value) });
    }
  }

  const request = (message) => new Promise((resolve) => listener(
    message,
    { id: "test-ext", url: "chrome-extension://test-ext/sidepanel/panel.html" },
    resolve
  ));

  try {
    Date.now = () => now;
    globalThis.setInterval = (callback) => { interval = callback; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocketRadar;
    globalThis.fetch = async () => ({ ok: false });
    globalThis.chrome = {
      runtime: {
        id: "test-ext",
        getURL: (path) => `chrome-extension://test-ext/${path}`,
        onMessage: { addListener: (callback) => { listener = callback; } },
        sendMessage: async (message) => {
          if (message.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?strategy-radar-signal-fallback-test");
    const started = await request({
      target: "offscreen",
      type: "START_CAPTURE",
      sessionId: "radar-fallback",
      key: "test-key-1234567890",
      automationEnabled: false,
      tradingMode: "INTRADAY",
      analysisOptions: {
        strictSmc: false,
        minRiskReward: 1.2,
        newsContext: false,
        analysisIntervalMs: 500
      }
    });
    assert.equal(started.ok, true);
    socket.onopen();
    socket.receive({ setupComplete: {} });

    const candles = buildRadarFallbackCandles();
    await request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:XAUUSD",
      activeExchange: "OANDA",
      activeTimeframe: "5m",
      candleSeriesList: ["5m", "4h"].map((timeframe) => ({
        symbol: "OANDA:XAUUSD",
        exchange: "OANDA",
        timeframe,
        mode: "snapshot",
        candles
      }))
    });

    await request({
      target: "offscreen",
      type: "FRAME",
      sessionId: "radar-fallback",
      data: "dGVzdA==",
      capturedAt: now
    });
    interval();
    await new Promise((resolve) => setImmediate(resolve));
    const prompt = sentToGemini.filter((message) => message.clientContent).at(-1);
    const [, analysisId, frameId] = prompt.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "radar-wait",
          name: "submit_observation",
          args: {
            analysis_id: analysisId,
            frame_id: frameId,
            observed_instrument: "XAUUSD",
            observed_exchange: "OANDA",
            observed_timeframe: "5m",
            candle_phase: "COMPLETED",
            current_price: candles.at(-1).close,
            market_trend: "BULLISH",
            market_structure: "Bullish higher-high structure; price swept support and reclaimed it with a lower-wick rejection.",
            liquidity_state: "SSL_SWEPT",
            supply_demand_zone: "DEMAND_ZONE",
            volume_confirmation: "CONFIRMING",
            action: "WAIT",
            direction: "NONE",
            reason_code: "WAITING_FOR_CONFIRMATION",
            note: "The completed candle swept recent support and closed back above it; demand retest held."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const status = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(status.strategyRadar.contextOnly, true);
    assert.ok(status.strategyRadar.methods.some((method) =>
      method.name === "Turtle Soup" && method.status === "CONFIRMED" && method.direction === "BUY"
    ));
    assert.equal(status.signal?.direction, "BUY", status.instruction);
    assert.equal(status.signal?.status, "ACTIVE");
    assert.ok(status.signal.methodAgreement.some((method) => method.startsWith("Strategy Radar:")));
    assert.ok(status.signal.methodAgreement.includes("Local OHLCV technical analysis"));
    assert.ok(!status.signal.methodAgreement.includes("Deterministic SMC"));
    assert.ok(status.signal.stopLoss < status.signal.entryPrice);
    assert.ok(status.signal.takeProfit > status.signal.entryPrice);
    assert.ok(status.signal.riskReward >= 1.2);

    await request({ target: "offscreen", type: "STOP" });
    await new Promise((resolve) => setTimeout(resolve, 80));
  } finally {
    Date.now = originals.now;
    globalThis.setInterval = originals.setInterval;
    globalThis.clearInterval = originals.clearInterval;
    globalThis.chrome = originals.chrome;
    globalThis.WebSocket = originals.WebSocket;
    globalThis.fetch = originals.fetch;
  }
});

test("Chart overlay (SYNC_SMC_OVERLAY) synchronizes with symbol/timeframe and clears on mismatch", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    MutationObserver: globalThis.MutationObserver
  };
  let runtimeListener = null;
  const windowListeners = [];
  const createdNodes = [];
  const sentRuntimeMsgs = [];
  const makeNode = (tag) => {
    const n = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      style: {},
      children: [],
      listeners: {},
      parentNode: null,
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
      get firstChild() { return this.children[0] || null; },
      setAttribute() {},
      addEventListener(type, fn) {
        this.listeners[type] = this.listeners[type] || [];
        this.listeners[type].push(fn);
      },
      click() {
        for (const fn of this.listeners.click || []) fn({});
      }
    };
    createdNodes.push(n);
    return n;
  };
  const root = makeNode("div");

  try {
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.window = { addEventListener(t, fn) { if (t === "message") windowListeners.push(fn); }, postMessage() {} };
    globalThis.document = {
      documentElement: root,
      body: root,
      getElementById: () => null,
      createElement: makeNode,
      querySelector: () => null,
      querySelectorAll: () => []
    };
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { runtimeListener = fn; } },
        sendMessage: async (m) => { sentRuntimeMsgs.push(m); return { ok: true }; }
      }
    };

    await import("../content/tv-automation.js?smc-overlay-test");
    for (const fn of windowListeners) {
      fn({
        source: globalThis.window,
        data: { source: "tradingview-live-feed", activeInstrument: "OANDA:XAUUSD", activeTimeframe: "5m" }
      });
    }

    let res = null;
    runtimeListener({
      target: "tv-automation",
      type: "SYNC_SMC_OVERLAY",
      overlay: {
        symbol: "XAUUSD",
        timeframe: "5m",
        marketDirection: "STRONG_BULLISH",
        bslLevels: [{ price: 2665 }],
        sslLevels: [{ price: 2646 }],
        signal: { direction: "BUY", entryPrice: 2651, stopLoss: 2646, takeProfit1: 2665 }
      }
    }, {}, (r) => { res = r; });
    assert.equal(res.ok, true);

    const overlayNode = createdNodes.find((n) => n.id === "tv-smc-chart-overlay");
    assert.ok(overlayNode, "Overlay container should be created");
    assert.equal(overlayNode.style.display, "flex");
    assert.ok(overlayNode.children.length >= 3);

    // Hide button on stats popup hides overlay immediately and syncs setting
    const hideBtn = createdNodes.find((n) => n.className === "tv-smc-ov-hide");
    assert.ok(hideBtn, "Stats popup must render a Hide button");
    hideBtn.click();
    assert.equal(overlayNode.style.display, "none");
    assert.ok(sentRuntimeMsgs.some((m) => m.type === "SET_SMC_OVERLAY_ENABLED" && m.enabled === false));

    // Subsequent normal SYNC_SMC_OVERLAY keeps it hidden until forceShow: true
    runtimeListener({
      target: "tv-automation",
      type: "SYNC_SMC_OVERLAY",
      overlay: { symbol: "XAUUSD", timeframe: "5m", marketDirection: "STRONG_BULLISH" }
    }, {}, () => {});
    assert.equal(overlayNode.style.display, "none");

    runtimeListener({
      target: "tv-automation",
      type: "SYNC_SMC_OVERLAY",
      forceShow: true,
      overlay: { symbol: "XAUUSD", timeframe: "5m", marketDirection: "STRONG_BULLISH" }
    }, {}, () => {});
    assert.equal(overlayNode.style.display, "flex");

    // Symbol change must hide stale overlay immediately
    for (const fn of windowListeners) {
      fn({
        source: globalThis.window,
        data: { source: "tradingview-live-feed", activeInstrument: "BINANCE:BTCUSDT", activeTimeframe: "5m" }
      });
    }
    assert.equal(overlayNode.style.display, "none");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("Option 2 passive mode analyzes active timeframe + multi-pane candleSeriesList without switching screen", async () => {
  const originals = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    now: Date.now,
    chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch
  };

  let now = 7_000_000;
  let interval = null;
  let listener = null;
  let socket = null;
  const sentToGemini = [];

  class FakeSocketPassive {
    static OPEN = 1;
    constructor() { this.readyState = 1; socket = this; }
    send(val) { sentToGemini.push(JSON.parse(val)); }
    close() { this.readyState = 3; }
    receive(val) { if (typeof this.onmessage === "function") this.onmessage({ data: JSON.stringify(val) }); }
  }

  const request = (msg) => new Promise((resolve) => listener(
    msg,
    { id: "test-ext", url: "chrome-extension://test-ext/sidepanel/panel.html" },
    resolve
  ));

  try {
    Date.now = () => now;
    globalThis.setInterval = (cb) => { interval = cb; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocketPassive;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        candidates: [{
          content: { parts: [{ text: JSON.stringify({ newsFound: false, impact: "NONE_FOUND", bias: "NEUTRAL", summary: "None" }) }] }
        }]
      })
    });
    globalThis.chrome = {
      runtime: {
        id: "test-ext",
        getURL: (p) => `chrome-extension://test-ext/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (msg) => {
          if (msg.type === "CHECK_CONTEXT") return { ok: true, allowed: true };
          return { ok: true };
        }
      }
    };

    await import("../offscreen/offscreen.js?option2-passive-mtf-test");
    await request({
      target: "offscreen",
      type: "START_CAPTURE",
      sessionId: "opt2",
      key: "test-key-1234567890",
      automationEnabled: false,
      tradingMode: "INTRADAY",
      analysisOptions: { strictSmc: true, minRiskReward: 1.2, analysisIntervalMs: 500 }
    });
    socket.onopen();
    socket.receive({ setupComplete: {} });

    // Send multi-pane 15m (active) + 4h (HTF pane) candles WITHOUT 5m -> must still analyze & generate BUY cleanly!
    const smcCandles = buildBullishSmcCandles();
    await request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:XAUUSD",
      activeExchange: "OANDA",
      activeTimeframe: "15m",
      candleSeries: { symbol: "OANDA:XAUUSD", exchange: "OANDA", timeframe: "15m", mode: "snapshot", candles: smcCandles },
      candleSeriesList: [
        { symbol: "OANDA:XAUUSD", exchange: "OANDA", timeframe: "15m", mode: "snapshot", candles: smcCandles },
        { symbol: "OANDA:XAUUSD", exchange: "OANDA", timeframe: "4h", mode: "snapshot", candles: smcCandles }
      ]
    });

    await request({ target: "offscreen", type: "FRAME", sessionId: "opt2", data: "dGVzdA==", capturedAt: now });
    interval();
    await new Promise((r) => setImmediate(r));

    const promptText = sentToGemini.filter((m) => m.clientContent).at(-1)?.clientContent?.turns?.[0]?.parts?.[0]?.text || "";
    const [, a1, f1] = promptText.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "opt2-call-1",
          name: "submit_observation",
          args: {
            analysis_id: a1,
            frame_id: f1,
            observed_instrument: "XAUUSD",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "COMPLETED",
            current_price: 112.0,
            entry_price: 112.0,
            stop_loss: 109.1,
            take_profit: 119.2,
            market_trend: "BULLISH",
            market_direction_5: "STRONG_BULLISH",
            indicators_observed: "NONE",
            indicator_confirmation: "NONE",
            indicator_details: "NONE DETECTED on chart. SMC values calculated internally.",
            visible_event_context: "NONE",
            visible_event_risk: "NONE",
            action: "SIGNAL",
            direction: "BUY",
            reason_code: "SMC_PASSIVE_ALIGNED",
            note: "15m + 4h multi-pane SMC BUY."
          }
        }]
      }
    });
    await new Promise((r) => setTimeout(r, 40));

    const status = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.ok(status.multiTimeframe.analyses["15m"].available);
    assert.ok(status.multiTimeframe.analyses["4h"].available);
    assert.equal(status.direction, "BUY", "Option 2 passive mode must allow signal when active + multi-pane HTF align even without unvisited 5m");
    assert.match(promptText, /\[LOCAL OHLCV INDICATORS/);
    assert.deepEqual(status.detectedIndicators, [], "Local OHLCV must never claim chart-applied TradingView studies");
    assert.equal(status.indicatorCalculationState, "CALCULATED");
    assert.notEqual(status.indicatorConfirmation, "NONE");
    assert.match(status.indicatorDetails, /Local OHLCV \(15m,/);
    assert.doesNotMatch(status.indicatorDetails, /NONE DETECTED/i);
    assert.ok(status.technicalSnapshot?.available);
    assert.equal(typeof status.technicalSnapshot?.indicators?.atr14, "number");
    assert.ok(Number.isFinite(status.contextUpdatedAt) && status.contextUpdatedAt > 0);

    // Subsequent candle closes on already-populated >=15 bar series must still re-hydrate MTF analyses
    const initialCount = status.multiTimeframe.analyses["15m"].barCount;
    const lastBar = smcCandles[smcCandles.length - 1];
    const extraBar = { ...lastBar, timestamp: lastBar.timestamp + 15 * 60_000, close: lastBar.close + 0.5, high: lastBar.high + 0.5 };
    await request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:XAUUSD",
      activeExchange: "OANDA",
      activeTimeframe: "15m",
      candleSeriesList: [
        { symbol: "OANDA:XAUUSD", exchange: "OANDA", timeframe: "15m", mode: "update", candles: [extraBar] },
        { symbol: "OANDA:XAUUSD", exchange: "OANDA", timeframe: "4h", mode: "update", candles: [{ ...extraBar, timestamp: lastBar.timestamp + 4 * 3600_000 }] }
      ]
    });
    const refreshedStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(refreshedStatus.multiTimeframe.analyses["15m"].barCount, initialCount + 1);
    assert.equal(refreshedStatus.multiTimeframe.analyses["4h"].barCount, initialCount + 1);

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
