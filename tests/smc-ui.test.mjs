import test from "node:test";
import assert from "node:assert/strict";

function makeEl(tag = "div", id = "") {
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(),
    id,
    value: "",
    type: "",
    checked: false,
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    className: "",
    style: {},
    dataset: {},
    children: [],
    handlers: {},
    attributes: {},
    classList: {
      add: (...ns) => ns.forEach((n) => classes.add(n)),
      remove: (...ns) => ns.forEach((n) => classes.delete(n)),
      toggle: (n, force) => {
        if (force === undefined) {
          if (classes.has(n)) classes.delete(n);
          else classes.add(n);
          return classes.has(n);
        }
        if (force) classes.add(n);
        else classes.delete(n);
        return Boolean(force);
      },
      contains: (n) => classes.has(n)
    },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k]; },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children; },
    querySelector: () => null
  };
}

test("SMC Dashboard UI renders Live Overview, SMC Analysis, TP1/TP2/TP3 signal card, hides invalidated setups, and syncs SMC settings", async () => {
  const originals = {
    chrome: globalThis.chrome,
    document: globalThis.document,
    window: globalThis.window,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  };

  const nodes = new Map();
  const getEl = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeEl("div", id));
    return nodes.get(id);
  };
  const store = new Map([
    ["smcSettings", JSON.stringify({ strictSmcOnly: true, minRiskReward: 2 })],
    ["signalHistory", JSON.stringify([{
      id: "wait_old_1",
      direction: "WAIT",
      instrument: "ICE:XAUUSD",
      timeframe: "5m",
      result: "NO TRADE",
      note: "Legacy wait entry"
    }])]
  ]);
  const sent = [];
  let panelListener = null;

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    }
  });
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  globalThis.window = { addEventListener: () => {} };
  globalThis.document = {
    body: { dataset: { theme: "dark" } },
    getElementById: getEl,
    createElement: (tag) => makeEl(tag),
    createTextNode: (text) => ({ textContent: text }),
    querySelectorAll: () => []
  };
  globalThis.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.type === "GET_STATUS") {
          return { ok: true, status: { phase: "MONITORING", connection: "CONNECTED", direction: "WAIT" } };
        }
        return { ok: true };
      },
      onMessage: { addListener: (fn) => { panelListener = fn; } }
    },
    storage: {
      local: { setAccessLevel: async () => {}, get: async () => ({}) },
      onChanged: { addListener: () => {} }
    }
  };

  try {
    await import("../sidepanel/panel.js?smc-ui-test");
    await new Promise((r) => setImmediate(r));
    assert.equal(getEl("smc-strict-select").value, "hybrid", "Legacy default strict mode should migrate to balanced confirmation");

    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        connectionHealth: "DELAYED",
        observedInstrument: "XAUUSD",
        observedExchange: "OANDA",
        observedTimeframe: "5m",
        direction: "BUY",
        marketAnalysis: "BULLISH",
        lastPrice: 2651.0,
        lastFrameAt: Date.now(),
        smc: {
          available: true,
          marketDirection: "STRONG_BULLISH",
          higherTimeframe: "4h",
          higherTimeframeBias: "STRONG_BULLISH",
          setupStage: "ACTIVE",
          provisional: false,
          lastChoch: { type: "CHoCH", direction: "BULLISH", price: 2653.0 },
          lastSweep: { type: "BULLISH_SWEEP", poolType: "SSL", level: 2648.0 },
          liquidity: {
            bslLevels: [{ price: 2658.0 }],
            sslLevels: [{ price: 2648.0 }],
            equalHighs: [{ price: 2665.0 }],
            equalLows: [],
            pdh: 2672.0,
            pdl: 2642.0
          },
          activeDemandZones: [{ type: "DEMAND", lower: 2649.0, upper: 2652.0, status: "TESTED" }],
          activeSupplyZones: [],
          buyChecklist: {
            liquiditySweep: true,
            structureShift: true,
            displacement: true,
            validZone: true,
            zoneRetest: true,
            entryConfirmation: true
          },
          structureCounts: { hh: 2, hl: 2, lh: 1, ll: 1 }
        },
        strategyRadar: {
          contextOnly: true,
          available: true,
          methods: [{
            name: "VWAP",
            status: "CONFIRMED",
            direction: "BUY",
            detail: "Closed candle crossed above captured-window VWAP.",
            contextOnly: true
          }]
        },
        signal: {
          id: "smc_ui_1",
          instrument: "XAUUSD",
          exchange: "OANDA",
          timeframe: "5m",
          direction: "BUY",
          status: "ACTIVE",
          entryPrice: 2651.0,
          entryZoneMin: 2649.0,
          entryZoneMax: 2652.0,
          stopLoss: 2646.0,
          takeProfit: 2658.0,
          takeProfit1: 2658.0,
          takeProfit2: 2665.0,
          takeProfit3: 2672.0,
          riskReward: 1.4,
          riskRewardText: "1:1.4 / 1:2.8 / 1:4.2",
          confidencePercent: 88,
          liquiditySweepExplanation: "SSL swept at 2648.0",
          bosChochConfirmation: "BULLISH CHoCH confirmed at 2653.0",
          zoneDetails: "DEMAND (2649.0-2652.0) [TESTED]",
          entryConfirmationDetails: "Bullish rejection wick",
          reasoning: "Full 6-step SMC BUY setup."
        }
      }
    });

    assert.equal(getEl("header-connection").textContent, "DELAYED");
    assert.equal(getEl("live-market-direction").textContent, "STRONG BULLISH");
    assert.equal(getEl("live-htf-bias").textContent, "4h STRONG BULLISH");
    assert.equal(getEl("smc-setup-stage").textContent, "ACTIVE");
    assert.match(getEl("smc-bos-choch").textContent, /BULLISH CHoCH/);
    assert.match(getEl("smc-last-sweep").textContent, /SSL/);
    assert.equal(getEl("smc-checklist").children.length, 6);
    assert.equal(getEl("strategy-radar-count").textContent, "1 active");
    assert.equal(getEl("strategy-radar-list").children.length, 1);
    assert.equal(getEl("strategy-radar-list").children[0].children[0].children[0].textContent, "VWAP");
    assert.equal(getEl("strategy-radar-list").children[0].children[0].children[1].textContent, "CONFIRMED · BUY");
    assert.equal(getEl("sig-tp").textContent, "2658.00");
    assert.match(getEl("sig-tp-multi").textContent, /TP2 2665\.00/);
    assert.match(getEl("sig-tp-multi").textContent, /TP3 2672\.00/);
    assert.equal(getEl("signal-smc-reasons").children.length, 4);

    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        instruction: "WAIT — Need 2 of 3 confirmation groups to agree. Current results: Visual AI=WAIT, Local OHLCV=SELL, Deterministic SMC=BUY.",
        observedInstrument: "XAUUSD",
        observedExchange: "OANDA",
        observedTimeframe: "5m",
        direction: "WAIT",
        signal: null,
        thoughtProcess: "Waiting for a bullish rejection candle. Waiting for a bullish rejection candle.",
        smc: {
          available: true,
          marketDirection: "STRONG_BULLISH",
          setupStage: "CONFIRMATION_PENDING",
          buyChecklist: {
            liquiditySweep: true,
            structureShift: true,
            displacement: true,
            validZone: true,
            zoneRetest: true,
            entryConfirmation: false
          },
          sellChecklist: {
            liquiditySweep: false,
            structureShift: false,
            displacement: false,
            validZone: false,
            zoneRetest: false,
            entryConfirmation: false
          },
          buyMissing: ["entryConfirmation"],
          sellMissing: ["liquiditySweep", "structureShift", "displacement", "validZone", "zoneRetest", "entryConfirmation"],
          activeDemandZones: [{ type: "DEMAND", lower: 2649.0, upper: 2652.0, status: "TESTED" }]
        }
      }
    });
    assert.equal(getEl("signal-why-section").hidden, false);
    assert.match(getEl("signal-why-detail").textContent, /Need 2 of 3 confirmation groups to agree/);
    assert.equal(getEl("signal-detail-label").textContent, "WHAT I'M WAITING FOR");
    assert.match(getEl("signal-detail").textContent, /bullish rejection wick, engulfing candle, or strong close at the demand zone/);
    assert.equal(getEl("thought-content").textContent, "Waiting for a bullish rejection candle.");

    // Invalidated signal must not remain displayed as an active BUY opportunity
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "XAUUSD",
        observedExchange: "OANDA",
        observedTimeframe: "5m",
        direction: "WAIT",
        signal: {
          id: "smc_ui_1",
          instrument: "XAUUSD",
          timeframe: "5m",
          direction: "BUY",
          status: "INVALIDATED",
          closedReason: "Opposing bearish CHoCH invalidated setup."
        }
      }
    });
    assert.equal(getEl("direction").textContent, "WAIT");
    assert.equal(getEl("sig-entry").textContent, "—");
    assert.equal(getEl("signal-smc-reasons").hidden, true);

    // Local OHLCV indicators render cleanly when TradingView has zero chart-applied studies
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "XAUUSD",
        observedExchange: "OANDA",
        observedTimeframe: "5m",
        direction: "WAIT",
        visibleIndicators: [],
        indicatorsObserved: "NONE",
        indicatorConfirmation: "NONE",
        indicatorDetails: "NONE DETECTED on chart. SMC values calculated internally.",
        technicalSnapshot: {
          timeframe: "5m",
          available: true,
          barCount: 120,
          indicatorSource: "local_ohlcv",
          bias: "CONFIRMED_SELL",
          structureBias: "BEARISH",
          indicators: {
            ema20: 2652.4,
            ema50: 2656.8,
            rsi14: 38.4,
            macdHistogram: -0.62,
            atr14: 3.15,
            vwap: 2654.1,
            volumeConfirmation: "CONFIRMING"
          }
        }
      }
    });
    assert.match(getEl("indicator-status-badge").textContent, /CONFIRMED SELL/);
    assert.match(getEl("indicator-detail").textContent, /Local OHLCV \(5m, 120 bars\): EMA20 2652\.40 \| EMA50 2656\.80 \| RSI14 38\.4 \| MACD -0\.620 \| ATR14 3\.150 \| VWAP 2654\.10 \| Vol CONFIRMING/);
    assert.doesNotMatch(getEl("indicator-detail").textContent, /NONE DETECTED/i);

    // Chart Context & Evidence freshness chip tracks LIVE vs STALE accurately
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "XAUUSD",
        observedExchange: "OANDA",
        observedTimeframe: "5m",
        direction: "WAIT",
        contextUpdatedAt: Date.now()
      }
    });
    assert.match(getEl("context-freshness-chip").textContent, /^LIVE · \d{2}:\d{2}:\d{2}$/);
    panelListener({
      target: "panel",
      type: "STATUS",
      status: {
        phase: "MONITORING",
        connection: "CONNECTED",
        observedInstrument: "XAUUSD",
        observedExchange: "OANDA",
        observedTimeframe: "5m",
        direction: "WAIT",
        contextUpdatedAt: Date.now() - 75_000
      }
    });
    assert.match(getEl("context-freshness-chip").textContent, /^STALE · \d{2}:\d{2}:\d{2}$/);
    assert.equal(getEl("smc-interval-select").value, "30000", "Default AI Analysis Interval must be 30s");

    // Changing SMC setting sends SET_SMC_CONFIG to worker
    getEl("smc-min-rr-select").value = "3";
    await getEl("smc-min-rr-select").handlers.change({ target: { value: "3" } });
    assert.ok(sent.some((m) => m.type === "SET_SMC_CONFIG" && m.smcConfig?.minRiskReward === 3));

    // Legacy WAIT entries must be purged and WAIT updates must never be recorded into Signal History
    const persistedHistory = JSON.parse(store.get("signalHistory") || "[]");
    assert.equal(persistedHistory.some((item) => item.direction === "WAIT"), false, "Signal History must contain only BUY/SELL signals, never WAIT");
    assert.equal(persistedHistory.length, 1);
    assert.equal(persistedHistory[0].direction, "BUY");
  } finally {
    for (const k of ["chrome", "document", "window", "setInterval", "clearInterval"]) {
      if (originals[k] === undefined) delete globalThis[k];
      else globalThis[k] = originals[k];
    }
    if (originals.localStorage) Object.defineProperty(globalThis, "localStorage", originals.localStorage);
    else delete globalThis.localStorage;
  }
});
