import test from "node:test";
import assert from "node:assert/strict";

test("TradingView page-hook extracts DOM legend symbol, timeframe, OHLC, indicators, and isolates WS quotes", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  let wsInstance = null;

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "AUDJPY" };
      if (sel === "[data-name='legend-source-exchange']") return { textContent: "· OANDA" };
      if (sel === "[data-name='legend-source-interval']") return { textContent: "15" };
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "[data-name='legend-value-item']") {
        return [
          { textContent: "O103.10" },
          { textContent: "H103.40" },
          { textContent: "L103.05" },
          { textContent: "C103.25" }
        ];
      }
      return [];
    }
  };

  const studyItems = [{
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "RSI (14, close)" };
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "[data-name='legend-value-item']") return [{ textContent: "58.24" }];
      return [];
    }
  }];

  try {
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: FakeWebSocket,
      location: { href: "https://www.tradingview.com/chart/abc/?symbol=OANDA%3AAUDJPY" },
      addEventListener() {},
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "AUDJPY 103.25 — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "[data-name='legend-series-item']") return legendSeries;
        if (sel === "#header-toolbar-symbol-search") return { textContent: "AUDJPY", getAttribute: () => "" };
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "[data-name='legend-studies-item']") return studyItems;
        return [];
      }
    };

    await import("../content/page-hook.js?tv-hook-test");

    assert.ok(posted.length >= 1, "Initial DOM chart state must be posted");
    const first = posted[0];
    assert.equal(first.source, "tradingview-live-feed");
    assert.equal(first.activeInstrument, "OANDA:AUDJPY");
    assert.equal(first.activeExchange, "OANDA");
    assert.equal(first.activeTimeframe, "15m");
    assert.equal(first.ohlc.close, 103.25);
    assert.deepEqual(first.visibleIndicators, ["RSI (14, close): 58.24"]);
    assert.equal(first.quotes[0].price, 103.25);

    // Simulate WebSocket receiving watchlist AAPL + active AUDJPY qsd updates
    const ws = new globalThis.window.WebSocket("wss://data.tradingview.com/socket.io/websocket");
    const aapl = JSON.stringify({ m: "qsd", p: ["qs_1", { n: "NASDAQ:AAPL", s: "ok", v: { lp: 230.5 } }] });
    const audjpy = JSON.stringify({ m: "qsd", p: ["qs_1", { n: "OANDA:AUDJPY", s: "ok", v: { lp: 103.41 } }] });
    wsInstance.emitMessage(`~m~${aapl.length}~m~${aapl}~m~${audjpy.length}~m~${audjpy}`);

    const last = posted.at(-1);
    assert.equal(last.quotes.length, 1, "Watchlist NASDAQ:AAPL quote must be isolated and excluded");
    assert.equal(last.quotes[0].instrument, "OANDA:AUDJPY");
    assert.equal(last.quotes[0].price, 103.41);
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("content-relay forwards tradingview-live-feed messages to extension runtime", async () => {
  const originals = {
    window: globalThis.window,
    chrome: globalThis.chrome
  };
  let messageHandler = null;
  const relayed = [];

  try {
    globalThis.window = {
      addEventListener(type, fn) {
        if (type === "message") messageHandler = fn;
      }
    };
    globalThis.chrome = {
      runtime: {
        sendMessage: async (msg) => { relayed.push(msg); return { ok: true }; }
      }
    };

    await import("../content/content-relay.js?tv-relay-test");
    assert.ok(messageHandler);

    messageHandler({
      source: globalThis.window,
      data: {
        source: "tradingview-live-feed",
        activeInstrument: "NSE:RELIANCE",
        activeExchange: "NSE",
        activeTimeframe: "1h",
        quotes: [{ instrument: "NSE:RELIANCE", price: 2510.25, timestampMs: Date.now() }]
      }
    });

    assert.equal(relayed.length, 1);
    assert.equal(relayed[0].type, "LIVE_CHART_UPDATE");
    assert.equal(relayed[0].activeInstrument, "NSE:RELIANCE");
    assert.equal(relayed[0].activeTimeframe, "1h");
    assert.equal(relayed[0].quotes[0].price, 2510.25);
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook parses positional OHLC, price-first titles, du bar ticks, and DOM heartbeats", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver,
    now: Date.now
  };

  let now = 5_000_000;
  const posted = [];
  const intervals = [];
  let wsInstance = null;

  class FakeWebSocket2 {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "AUDJPY" };
      if (sel === "[data-name='legend-source-exchange']") return { textContent: "· OANDA" };
      if (sel === "[data-name='legend-source-interval']") return { textContent: "15" };
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "[data-name='legend-value-item']") {
        // Positional values without O/H/L/C letters + trailing percent change
        return [
          { textContent: "103.10" },
          { textContent: "103.62" },
          { textContent: "103.05" },
          { textContent: "103.58" },
          { textContent: "+0.32%" }
        ];
      }
      return [];
    }
  };

  try {
    Date.now = () => now;
    globalThis.setInterval = (fn) => { intervals.push(fn); return intervals.length; };
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: FakeWebSocket2,
      location: { href: "https://www.tradingview.com/chart/abc/?symbol=OANDA%3AAUDJPY" },
      addEventListener() {},
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "103.58 ▲ AUDJPY — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "[data-name='legend-series-item']") return legendSeries;
        if (sel === "#header-toolbar-symbol-search") return { textContent: "AUDJPY", getAttribute: () => "" };
        return null;
      },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-du-test");

    assert.ok(posted.length >= 1);
    assert.equal(posted[0].quotes[0].price, 103.58, "Positional close price in legend must be extracted");
    assert.equal(posted[0].ohlc.close, 103.58);

    // Heartbeat after >2s should re-emit unchanged visible DOM price to keep LIVE feed alive
    now += 2_500;
    const beforeHb = posted.length;
    intervals[0]();
    assert.equal(posted.length, beforeHb + 1, "DOM heartbeat must refresh timestamp even if price is unchanged");
    assert.equal(posted.at(-1).quotes[0].price, 103.58);

    // Outgoing resolve_symbol + create_series followed by incoming du bar update
    const ws = new globalThis.window.WebSocket("wss://data.tradingview.com/socket.io/websocket");
    const r1 = JSON.stringify({ m: "resolve_symbol", p: ["cs_1", "sds_sym_1", "={\"symbol\":\"OANDA:AUDJPY\"}"] });
    const c1 = JSON.stringify({ m: "create_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "15"] });
    const r2 = JSON.stringify({ m: "resolve_symbol", p: ["cs_1", "sds_sym_2", "={\"symbol\":\"NASDAQ:AAPL\"}"] });
    const c2 = JSON.stringify({ m: "create_series", p: ["cs_1", "sds_2", "s2", "sds_sym_2", "15"] });
    ws.send(`~m~${r1.length}~m~${r1}~m~${c1.length}~m~${c1}~m~${r2.length}~m~${r2}~m~${c2.length}~m~${c2}`);

    const du = JSON.stringify({
      m: "du",
      p: ["cs_1", {
        sds_1: { s: [{ i: 1, v: [now / 1000, 103.58, 103.75, 103.50, 103.71, 45] }] },
        sds_2: { s: [{ i: 1, v: [now / 1000, 230.0, 231.0, 229.5, 230.8, 99] }] }
      }]
    });
    wsInstance.emitMessage(`~m~${du.length}~m~${du}`);

    const duPost = posted.at(-1);
    assert.equal(duPost.quotes.length, 1, "du updates for unrelated series sds_2 must be isolated");
    assert.equal(duPost.quotes[0].instrument, "OANDA:AUDJPY");
    assert.equal(duPost.quotes[0].price, 103.71);
    assert.equal(duPost.candleSeries.mode, "update");
    assert.deepEqual(duPost.candleSeries.candles[0], {
      timestamp: now / 1000,
      open: 103.58,
      high: 103.75,
      low: 103.50,
      close: 103.71,
      volume: 45
    });
  } finally {
    Date.now = originals.now;
    for (const [k, v] of Object.entries(originals)) {
      if (k === "now") continue;
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook captures historical timescale_update and live du candles from WebSocket without DOM scraping", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  let wsInstance = null;
  let windowMessageHandler = null;

  class FakeSocketWsOnly {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  try {
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: FakeSocketWsOnly,
      location: { href: "https://www.tradingview.com/chart/" },
      addEventListener(type, fn) {
        if (type === "message") windowMessageHandler = fn;
      },
      postMessage(msg) { posted.push(msg); }
    };
    // Deliberately empty DOM & title so symbol, timeframe, and candles must come strictly from WebSocket
    globalThis.document = {
      title: "TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-ws-candles-only");

    const ws = new globalThis.window.WebSocket("wss://data.tradingview.com/socket.io/websocket");
    const resolveFrame = JSON.stringify({
      m: "resolve_symbol",
      p: ["cs_10", "sds_sym_1", "={\"symbol\":\"OANDA:AUDJPY\",\"adjustment\":\"splits\"}"]
    });
    const createFrame = JSON.stringify({
      m: "create_series",
      p: ["cs_10", "sds_1", "s1", "sds_sym_1", "15", 300]
    });
    ws.send(`~m~${resolveFrame.length}~m~${resolveFrame}~m~${createFrame.length}~m~${createFrame}`);

    const resolvedFrame = JSON.stringify({
      m: "symbol_resolved",
      p: ["cs_10", "sds_sym_1", { pro_name: "OANDA:AUDJPY", exchange: "OANDA", type: "forex", currency_code: "JPY" }]
    });
    const histFrame = JSON.stringify({
      m: "timescale_update",
      p: ["cs_10", {
        sds_1: {
          s: [
            { i: 0, v: [1792222440, 103.10, 103.22, 103.05, 103.18, 50] },
            { i: 1, v: [1792222500, 103.18, 103.30, 103.15, 103.28, 70] },
            { i: 2, v: [1792222560, 103.28, 103.35, 103.25, 103.32, 20] }
          ]
        }
      }]
    });
    wsInstance.emitMessage(`~m~${resolvedFrame.length}~m~${resolvedFrame}~m~${histFrame.length}~m~${histFrame}`);

    const snapMsg = posted.find((m) => m.candleSeries?.mode === "snapshot");
    assert.ok(snapMsg, "Historical timescale_update must emit candleSeries snapshot");
    assert.equal(snapMsg.activeInstrument, "OANDA:AUDJPY");
    assert.equal(snapMsg.activeExchange, "OANDA");
    assert.equal(snapMsg.activeTimeframe, "15m");
    assert.equal(snapMsg.candleSeries.candles.length, 3);

    // Live du tick updates candle index 2 (same timestamp) and opens candle 3
    const duFrame = JSON.stringify({
      m: "du",
      p: ["cs_10", {
        sds_1: {
          s: [
            { i: 2, v: [1792222560, 103.28, 103.42, 103.25, 103.40, 65] },
            { i: 3, v: [1792222620, 103.40, 103.45, 103.38, 103.44, 15] }
          ]
        }
      }]
    });
    wsInstance.emitMessage(`~m~${duFrame.length}~m~${duFrame}`);

    // Request SYNC snapshot (as sidepanel/offscreen does if opened after chart load)
    const beforeSync = posted.length;
    assert.ok(windowMessageHandler, "SYNC message listener must be registered");
    windowMessageHandler({
      source: globalThis.window,
      data: { source: "tradingview-live-feed-control", action: "SYNC" }
    });

    assert.equal(posted.length, beforeSync + 1);
    const fullSync = posted.at(-1);
    assert.equal(fullSync.candleSeries.mode, "snapshot");
    assert.equal(fullSync.candleSeries.candles.length, 4);
    assert.equal(fullSync.candleSeries.candles[2].close, 103.40, "In-place du update must reflect updated close");
    assert.equal(fullSync.candleSeries.candles[3].close, 103.44, "New bar from du must be appended cleanly");

    // A requested timeframe snapshot must come from that cached series even
    // when the active primary series still reports a different interval.
    const oneMinCreate = JSON.stringify({
      m: "create_series",
      p: ["cs_10", "sds_2", "s2", "sds_sym_1", "1", 300]
    });
    ws.send(`~m~${oneMinCreate.length}~m~${oneMinCreate}`);
    const oneMinCandles = Array.from({ length: 16 }, (_, index) => {
      const timestamp = 1792222500 + index * 60;
      const price = 103.2 + index * 0.01;
      return { i: index, v: [timestamp, price, price + 0.03, price - 0.02, price + 0.01, 20] };
    });
    const oneMinHistory = JSON.stringify({
      m: "timescale_update",
      p: ["cs_10", { sds_2: { s: oneMinCandles } }]
    });
    wsInstance.emitMessage(`~m~${oneMinHistory.length}~m~${oneMinHistory}`);
    const beforeOneMinSync = posted.length;
    windowMessageHandler({
      source: globalThis.window,
      data: { source: "tradingview-live-feed-control", action: "SYNC", timeframe: "1m" }
    });
    const oneMinSync = posted.at(-1);
    assert.equal(posted.length, beforeOneMinSync + 1);
    assert.equal(oneMinSync.activeTimeframe, "15m", "The active chart label can settle independently.");
    assert.equal(oneMinSync.candleSeries.timeframe, "1m", "SYNC must return the explicitly requested series.");
    assert.equal(oneMinSync.candleSeries.candles.length, 16);
    const beforeMissingSync = posted.length;
    windowMessageHandler({
      source: globalThis.window,
      data: { source: "tradingview-live-feed-control", action: "SYNC", timeframe: "2m" }
    });
    assert.equal(posted.length, beforeMissingSync + 1, "A missing requested series must still clear stale cached feed data.");
    assert.equal(posted.at(-1).clearCandleSeries, true);
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook ignores interactive CSS class on 1m button, reads 15m accurately, and separates indicator LOADING vs LOADED states", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  const btn1m = {
    className: "button-xyz isInteractive-abc",
    textContent: "1m",
    getAttribute(k) { return k === "data-value" ? "1" : k === "class" ? this.className : null; }
  };
  const btn15m = {
    className: "button-xyz isActive-abc",
    textContent: "15m",
    getAttribute(k) { return k === "data-value" ? "15" : k === "aria-checked" ? "true" : k === "class" ? this.className : null; }
  };
  const toolbarContainer = {
    querySelector(sel) {
      if (sel.includes("aria-checked='true'")) return btn15m;
      return btn1m;
    },
    querySelectorAll() {
      return [btn1m, btn15m];
    }
  };
  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "EURUSD" };
      if (sel === "[data-name='legend-source-exchange']") return { textContent: "· ICE" };
      if (sel === "[data-name='legend-source-interval']") return { textContent: "· 15" };
      return null;
    },
    querySelectorAll() { return []; }
  };
  const studyLoading = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "EMA Ribbon" };
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "[data-name='legend-value-item']") return [{ textContent: "∅" }];
      return [];
    }
  };

  try {
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: class { addEventListener() {} },
      location: { href: "https://www.tradingview.com/chart/abc/?symbol=ICE%3AEURUSD" },
      addEventListener() {},
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "EURUSD 1.0842 — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "[data-name='legend-series-item']") return legendSeries;
        if (sel === "#header-toolbar-intervals") return toolbarContainer;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "[data-name='legend-studies-item']") return [studyLoading];
        return [];
      }
    };

    await import("../content/page-hook.js?tv-hook-tf-fix-test");
    assert.ok(posted.length >= 1);
    const snap = posted[0];
    assert.equal(snap.activeInstrument, "ICE:EURUSD");
    assert.equal(snap.activeTimeframe, "15m", "Must detect 15m instead of false-matching 1m interactive CSS class");
    assert.equal(snap.indicatorStates.length, 1);
    assert.equal(snap.indicatorStates[0].name, "EMA Ribbon");
    assert.equal(snap.indicatorStates[0].status, "LOADING");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook reads single compact toolbar button <div class='value-EzLGe8ai'>15m</div> accurately", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  const valueDiv = { className: "value-EzLGe8ai", textContent: "15m", getAttribute: (k) => (k === "class" ? "value-EzLGe8ai" : null) };
  const compactBtn = {
    className: "button-abc isInteractive-xyz",
    textContent: "15m",
    getAttribute(k) { return k === "class" ? this.className : null; },
    querySelector(sel) { return sel.includes("value-") ? valueDiv : null; }
  };
  valueDiv.closest = () => compactBtn;
  const toolbarContainer = {
    querySelector(sel) {
      if (sel.includes("time-interval-menu-button") || sel.includes("aria-checked")) return null;
      if (sel.includes("value-")) return valueDiv;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("value-")) return [valueDiv];
      if (sel.includes("button")) return [compactBtn];
      return [];
    }
  };

  try {
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: class { addEventListener() {} },
      location: { href: "https://www.tradingview.com/chart/abc/?symbol=ICE%3AEURUSD" },
      addEventListener() {},
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "EURUSD — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "#header-toolbar-intervals") return toolbarContainer;
        return null;
      },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-value-div-test");
    assert.ok(posted.length >= 1);
    assert.equal(posted[0].activeTimeframe, "15m", "Must read timeframe from single .value-EzLGe8ai dropdown pill");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook retains 5m and 15m candles across modify_series when injected after resolve_symbol", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  let wsInstance = null;
  let windowMessageHandler = null;
  let activeTf = "15m";

  class ExistingWsSocket {
    constructor() {
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "Gold" };
      if (sel === "[data-name='legend-source-exchange']") return { textContent: "OANDA" };
      if (sel === "[data-name='legend-source-interval']") return { textContent: activeTf };
      return null;
    },
    querySelectorAll() { return []; }
  };

  try {
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: ExistingWsSocket,
      location: { href: "https://www.tradingview.com/chart/?symbol=OANDA%3AXAUUSD" },
      addEventListener(type, fn) {
        if (type === "message") windowMessageHandler = fn;
      },
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "XAUUSD — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "[data-name='legend-series-item']") return legendSeries;
        if (sel === "#header-toolbar-symbol-search") return { textContent: "XAUUSD", getAttribute: () => "" };
        return null;
      },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-late-modify-series");

    // Simulate page-hook injected into an existing tab whose WebSocket already existed before injection
    // (no resolve_symbol occurred after injection, so symbolIdToSymbolMap is empty when modify_series runs)
    const preExistingWs = new ExistingWsSocket();
    const m5 = JSON.stringify({ m: "modify_series", p: ["cs_live", "sds_1", "s2", "sds_sym_1", "5", ""] });
    ExistingWsSocket.prototype.send.call(preExistingWs, `~m~${m5.length}~m~${m5}`);
    activeTf = "5m";

    const makeBars = (count, stepSec, base) => Array.from({ length: count }, (_, idx) => {
      const p = base + idx * 0.4;
      return { i: idx, v: [1792222000 + idx * stepSec, p, p + 0.6, p - 0.3, p + 0.2, 100 + idx] };
    });

    const tu5 = JSON.stringify({ m: "timescale_update", p: ["cs_live", { sds_1: { s: makeBars(24, 300, 2640) } }] });
    wsInstance.emitMessage(`~m~${tu5.length}~m~${tu5}`);

    const m15 = JSON.stringify({ m: "modify_series", p: ["cs_live", "sds_1", "s3", "sds_sym_1", "15", ""] });
    ExistingWsSocket.prototype.send.call(preExistingWs, `~m~${m15.length}~m~${m15}`);
    activeTf = "15m";

    const tu15 = JSON.stringify({ m: "timescale_update", p: ["cs_live", { sds_1: { s: makeBars(26, 900, 2635) } }] });
    wsInstance.emitMessage(`~m~${tu15.length}~m~${tu15}`);

    const snap5 = posted.find((p) => p.candleSeries?.timeframe === "5m");
    const snap15 = posted.find((p) => p.candleSeries?.timeframe === "15m");
    assert.ok(snap5 && snap5.candleSeries.candles.length === 24, "5m timescale_update must not be dropped when modify_series runs without prior resolve_symbol");
    assert.ok(snap15 && snap15.candleSeries.candles.length === 26, "15m timescale_update must not be dropped when modify_series runs without prior resolve_symbol");

    windowMessageHandler({
      source: globalThis.window,
      data: { source: "tradingview-live-feed-control", action: "SYNC", timeframe: "5m" }
    });
    const sync5 = posted.at(-1);
    assert.equal(sync5.candleSeries?.timeframe, "5m");
    assert.equal(sync5.candleSeries?.candles?.length, 24);
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook captures multi-pane candleSeriesList on the same symbol simultaneously", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  let wsInstance = null;
  let windowMessageHandler = null;

  class MultiPaneSocket {
    constructor() {
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  try {
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: MultiPaneSocket,
      location: { href: "https://www.tradingview.com/chart/?symbol=OANDA%3AXAUUSD" },
      addEventListener(type, fn) {
        if (type === "message") windowMessageHandler = fn;
      },
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "XAUUSD — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "#header-toolbar-symbol-search") return { textContent: "XAUUSD", getAttribute: () => "" };
        return null;
      },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-multipane-series");
    const ws = new globalThis.window.WebSocket("wss://data.tradingview.com/socket.io/websocket");
    const r1 = JSON.stringify({ m: "resolve_symbol", p: ["cs_mp", "sds_sym_1", "={\"symbol\":\"OANDA:XAUUSD\"}"] });
    const c1 = JSON.stringify({ m: "create_series", p: ["cs_mp", "sds_1", "s1", "sds_sym_1", "15", 300] });
    const c2 = JSON.stringify({ m: "create_series", p: ["cs_mp", "sds_2", "s2", "sds_sym_1", "5", 300] });
    ws.send(`~m~${r1.length}~m~${r1}~m~${c1.length}~m~${c1}~m~${c2.length}~m~${c2}`);

    const makeBars = (count, stepSec, base) => Array.from({ length: count }, (_, idx) => {
      const p = base + idx * 0.2;
      return { i: idx, v: [1792200000 + idx * stepSec, p, p + 0.5, p - 0.3, p + 0.2, 50 + idx] };
    });

    const multiPacket = JSON.stringify({
      m: "timescale_update",
      p: ["cs_mp", {
        sds_1: { s: makeBars(18, 900, 2650) },
        sds_2: { s: makeBars(20, 300, 2651) }
      }]
    });
    wsInstance.emitMessage(`~m~${multiPacket.length}~m~${multiPacket}`);

    const multiMsg = posted.find((m) => Array.isArray(m.candleSeriesList) && m.candleSeriesList.length === 2);
    assert.ok(multiMsg, "Multi-pane WS message must broadcast both 15m and 5m series via candleSeriesList");
    assert.deepEqual(multiMsg.candleSeriesList.map((s) => s.timeframe).sort(), ["15m", "5m"]);

    windowMessageHandler({
      source: globalThis.window,
      data: { source: "tradingview-live-feed-control", action: "SYNC" }
    });
    const fullSync = posted.at(-1);
    assert.equal(fullSync.candleSeriesList.length, 2, "Unfiltered SYNC must include all cached active-symbol timeframes");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook keeps the DOM timeframe authoritative over a disagreeing WebSocket series", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver,
    now: Date.now
  };

  let now = 5_000_000;
  let domTf = "";
  const posted = [];
  const intervals = [];
  let wsInstance = null;

  class TimeframeSocket {
    constructor() {
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "AUDJPY" };
      if (sel === "[data-name='legend-source-exchange']") return { textContent: "· OANDA" };
      if (sel === "[data-name='legend-source-interval']") return domTf ? { textContent: domTf } : null;
      return null;
    },
    querySelectorAll() { return []; }
  };

  try {
    Date.now = () => now;
    globalThis.setInterval = (fn) => { intervals.push(fn); return intervals.length; };
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: TimeframeSocket,
      location: { href: "https://www.tradingview.com/chart/?symbol=OANDA%3AAUDJPY" },
      addEventListener() {},
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "AUDJPY — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "[data-name='legend-series-item']") return legendSeries;
        if (sel === "#header-toolbar-symbol-search") return { textContent: "AUDJPY", getAttribute: () => "" };
        return null;
      },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-dom-timeframe-authority");

    const ws = new globalThis.window.WebSocket("wss://data.tradingview.com/socket.io/websocket");
    const resolve = JSON.stringify({ m: "resolve_symbol", p: ["cs_1", "sds_sym_1", "={\"symbol\":\"OANDA:AUDJPY\"}"] });
    const create5m = JSON.stringify({ m: "create_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "5"] });
    ws.send(`~m~${resolve.length}~m~${resolve}~m~${create5m.length}~m~${create5m}`);
    assert.equal(posted.at(-1).activeTimeframe, "5m", "WebSocket must seed the timeframe before the DOM is readable");

    domTf = "30";
    intervals[0]();
    assert.equal(posted.at(-1).activeTimeframe, "30m", "DOM legend must become authoritative once readable");

    const modify5m = JSON.stringify({ m: "modify_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "5"] });
    ws.send(`~m~${modify5m.length}~m~${modify5m}`);
    assert.equal(posted.at(-1).activeTimeframe, "30m", "A stale 5m WebSocket series must not override the 30m DOM chart");

    now += 1_500;
    intervals[0]();
    assert.equal(posted.at(-1).activeTimeframe, "30m", "The timeframe must stay stable after the WebSocket goes stale");

    const resolve2 = JSON.stringify({ m: "resolve_symbol", p: ["cs_2", "sds_sym_2", "={\"symbol\":\"OANDA:AUDJPY\"}"] });
    const create30m = JSON.stringify({ m: "create_series", p: ["cs_2", "sds_1", "s1", "sds_sym_2", "30"] });
    ws.send(`~m~${resolve2.length}~m~${resolve2}~m~${create30m.length}~m~${create30m}`);
    ws.send(`~m~${modify5m.length}~m~${modify5m}`);
    assert.equal(posted.at(-1).activeTimeframe, "30m", "A secondary pane must not steal the active timeframe");

    domTf = "5";
    intervals[0]();
    assert.equal(posted.at(-1).activeTimeframe, "5m", "A real DOM timeframe change must still apply immediately");

    const modify30m = JSON.stringify({ m: "modify_series", p: ["cs_2", "sds_1", "s1", "sds_sym_2", "30"] });
    ws.send(`~m~${modify30m.length}~m~${modify30m}`);
    assert.equal(posted.at(-1).activeTimeframe, "5m", "A stale 30m WebSocket series must not override the 5m DOM chart");

    now += 1_500;
    intervals[0]();
    assert.equal(posted.at(-1).activeTimeframe, "5m", "The 5m timeframe must stay stable after the WebSocket goes stale");
  } finally {
    Date.now = originals.now;
    for (const [k, v] of Object.entries(originals)) {
      if (k === "now") continue;
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test("TradingView page-hook prefers the active toolbar timeframe over a secondary pane legend", async () => {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    MutationObserver: globalThis.MutationObserver
  };

  const posted = [];
  const intervals = [];
  let toolbarTf = "5";
  let legendTf = "30";
  let wsInstance = null;

  class PaneSocket {
    constructor() {
      this.listeners = {};
      wsInstance = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    send() {}
    emitMessage(data) {
      for (const fn of this.listeners.message || []) fn({ data });
    }
  }

  const activeTfBtn = {
    getAttribute(key) { return key === "data-value" ? toolbarTf : null; },
    textContent: ""
  };
  const toolbarContainer = {
    querySelector(sel) {
      if (sel.includes("aria-checked='true'")) return activeTfBtn;
      return null;
    },
    querySelectorAll() { return [activeTfBtn]; }
  };
  const legendSeries = {
    querySelector(sel) {
      if (sel === "[data-name='legend-source-title']") return { textContent: "AUDJPY" };
      if (sel === "[data-name='legend-source-exchange']") return { textContent: "· OANDA" };
      if (sel === "[data-name='legend-source-interval']") return { textContent: legendTf };
      return null;
    },
    querySelectorAll() { return []; }
  };

  try {
    globalThis.setInterval = (fn) => { intervals.push(fn); return intervals.length; };
    globalThis.clearInterval = () => {};
    globalThis.setTimeout = () => 1;
    globalThis.MutationObserver = class { observe() {} };
    globalThis.window = {
      WebSocket: PaneSocket,
      location: { href: "https://www.tradingview.com/chart/?symbol=OANDA%3AAUDJPY" },
      addEventListener() {},
      postMessage(msg) { posted.push(msg); }
    };
    globalThis.document = {
      title: "AUDJPY — TradingView",
      hidden: false,
      documentElement: null,
      addEventListener() {},
      querySelector(sel) {
        if (sel === "[data-name='legend-series-item']") return legendSeries;
        if (sel === "#header-toolbar-intervals") return toolbarContainer;
        if (sel === "#header-toolbar-symbol-search") return { textContent: "AUDJPY", getAttribute: () => "" };
        return null;
      },
      querySelectorAll() { return []; }
    };

    await import("../content/page-hook.js?tv-hook-active-toolbar-timeframe");
    assert.equal(posted.at(-1).activeTimeframe, "5m", "The active toolbar timeframe must beat a secondary pane's 30m legend");

    const ws = new globalThis.window.WebSocket("wss://data.tradingview.com/socket.io/websocket");
    const resolve = JSON.stringify({ m: "resolve_symbol", p: ["cs_1", "sds_sym_1", "={\"symbol\":\"OANDA:AUDJPY\"}"] });
    const create5m = JSON.stringify({ m: "create_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "5"] });
    ws.send(`~m~${resolve.length}~m~${resolve}~m~${create5m.length}~m~${create5m}`);

    const modify30m = JSON.stringify({ m: "modify_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "30"] });
    ws.send(`~m~${modify30m.length}~m~${modify30m}`);
    assert.equal(posted.at(-1).activeTimeframe, "5m", "A secondary 30m series must not override the active 5m toolbar");
    intervals[0]();
    assert.equal(posted.at(-1).activeTimeframe, "5m", "The active 5m timeframe must stay stable across DOM polls");

    toolbarTf = "30";
    legendTf = "30";
    intervals[0]();
    assert.equal(posted.at(-1).activeTimeframe, "30m", "A real toolbar timeframe change must apply");

    const modify5m = JSON.stringify({ m: "modify_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "5"] });
    ws.send(`~m~${modify5m.length}~m~${modify5m}`);
    assert.equal(posted.at(-1).activeTimeframe, "30m", "A stale 5m series must not override the active 30m toolbar");
  } finally {
    for (const [k, v] of Object.entries(originals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});
