import test from "node:test";
import assert from "node:assert/strict";

test("whole-tab TradingView frames stream automatically, respect selected timeframe, and support ASK_NEXT", async () => {
  const originalInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalNow = Date.now;
  const originalChrome = globalThis.chrome;
  const originalWebSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  let now = 1_000_000, interval, listener, socket;
  const sent = [];

  class FakeSocket {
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
  const runTick = async () => {
    interval();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const sendFrame = () => request({
    target: "offscreen",
    type: "FRAME",
    sessionId: "one",
    data: "dGVzdA==",
    capturedAt: now
  });

  try {
    Date.now = () => now;
    globalThis.setInterval = (callback) => { interval = callback; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocket;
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
                summary: "No meaningful current news found; rely on technical analysis."
              })
            }]
          }
        }]
      })
    });
    globalThis.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (path) => `chrome-extension://test-extension/${path}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (message) => message.type === "CHECK_CONTEXT"
          ? { ok: true, allowed: true }
          : { ok: true }
      }
    };

    await import("../offscreen/offscreen.js?continuous-tv-test");
    const started = await request({
      target: "offscreen",
      type: "START_CAPTURE",
      sessionId: "one",
      key: "test-key-123456789",
      automationEnabled: false,
      tradingMode: "INTRADAY"
    });
    assert.equal(started.ok, true);
    assert.equal((await sendFrame()).ok, true);
    socket.onopen();
    socket.receive({ setupComplete: {} });

    const repeatedThought = "Waiting for a confirmed bullish rejection at demand.";
    socket.receive({ serverContent: { modelTurn: { parts: [{ thought: true, text: repeatedThought }] } } });
    socket.receive({ serverContent: { modelTurn: { parts: [{ thought: true, text: repeatedThought }] } } });
    const thoughtStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(thoughtStatus.thoughtProcess, repeatedThought, "Repeated live reasoning chunks should be shown only once");

    await runTick();
    const first = sent.find((m) => m.clientContent);
    assert.equal(first.clientContent.turns[0].parts[1].inlineData.data, "dGVzdA==");
    assert.match(first.clientContent.turns[0].parts[0].text, /Mode: AUTO/);

    const [, analysis_id, frame_id] = first.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    // 1. Report 15m AUD/JPY WAIT observation (conflicts/unclear)
    socket.receive({
      toolCall: {
        functionCalls: [{
          name: "submit_observation",
          id: "call-1",
          args: {
            analysis_id,
            frame_id,
            observed_instrument: "AUD/JPY",
            observed_exchange: "OANDA",
            asset_class: "FOREX",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 103.25,
            market_trend: "NEUTRAL",
            pattern_name: "Doji",
            pattern_bias: "NEUTRAL",
            action: "WAIT",
            direction: "NONE",
            reason_code: "RANGE_CHOP",
            note: "AUD/JPY 15m is consolidating in mid-range; waiting for level breakout or rejection."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const observed = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.match(observed.aiMessage, /Analyzing OANDA:AUD\/JPY on 15m timeframe/);
    assert.equal(observed.observedTimeframe, "15m");
    assert.equal(observed.direction, "WAIT");

    // 2. Ask on-demand question
    assert.equal((await request({
      target: "offscreen",
      type: "ASK_NEXT",
      sessionId: "one",
      question: "What is the 15m outlook?"
    })).ok, true);

    now += 2_500;
    await sendFrame();
    await runTick();
    const turns = sent.filter((m) => m.clientContent);
    assert.equal(turns.length, 2);
    assert.match(turns[1].clientContent.turns[0].parts[0].text, /Mode: ASK/);

    const [, nextAnalysis, nextFrame] = turns[1].clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          name: "submit_observation",
          id: "call-2",
          args: {
            analysis_id: nextAnalysis,
            frame_id: nextFrame,
            observed_instrument: "AUD/JPY",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 103.28,
            market_trend: "BULLISH",
            action: "PREDICTION",
            direction: "BUY",
            reason_code: "SUPPORT_HOLD",
            note: "15m buyers defending 103.20 support."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const askStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(askStatus.answer.direction, "BUY");
    assert.equal(askStatus.direction, "WAIT");

    const trendCandles = Array.from({ length: 45 }, (_, i) => {
      const close = 100 + i * 0.12;
      return {
        timestamp: 100_000 + i * 60,
        open: close - 0.08,
        high: close + 0.04,
        low: close - 0.10,
        close,
        volume: 100 + i
      };
    });
    for (const timeframe of ["15m", "5m", "15m"]) {
      await request({
        type: "LIVE_CHART_UPDATE",
        activeInstrument: "OANDA:AUDJPY",
        activeExchange: "OANDA",
        activeTimeframe: timeframe,
        candleSeries: {
          symbol: "OANDA:AUDJPY",
          exchange: "OANDA",
          timeframe,
          mode: "snapshot",
          candles: trendCandles
        }
      });
    }

    // 3. Emit a valid multi-factor BUY signal on 15m with SL and TP
    now += 2_500;
    await sendFrame();
    await runTick();
    const turn3 = sent.filter((m) => m.clientContent).at(-1);
    const [, a3, f3] = turn3.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          name: "submit_observation",
          id: "call-3",
          args: {
            analysis_id: a3,
            frame_id: f3,
            observed_instrument: "AUD/JPY",
            observed_exchange: "OANDA",
            asset_class: "FOREX",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 103.25,
            entry_price: 103.25,
            entry_zone_min: 103.20,
            entry_zone_max: 103.30,
            stop_loss: 102.90,
            take_profit: 104.30,
            support_level: 103.15,
            confidence_percent: 84,
            market_trend: "BULLISH",
            market_structure: "HH/HL uptrend",
            pattern_name: "Bullish Engulfing",
            pattern_bias: "BULLISH",
            indicators_observed: "RSI(14)=58.2, EMA(20)=103.10, MACD bullish",
            indicator_confirmation: "CONFIRMED_BUY",
            volume_confirmation: "CONFIRMING",
            breakout_state: "RETEST",
            action: "SIGNAL",
            direction: "BUY",
            reason_code: "SETUP_CONFIRMED",
            note: "Bullish market structure + support rejection + momentum confirmation."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const sigStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(sigStatus.direction, "BUY", sigStatus.instruction);
    assert.equal(sigStatus.observedTimeframe, "15m");
    assert.equal(sigStatus.signal.entryPrice, 103.25);
    assert.equal(sigStatus.signal.stopLoss, 102.90);
    assert.equal(sigStatus.signal.takeProfit, 104.30);
    assert.equal(sigStatus.signal.riskRewardText, "1:3");
    const firstSignalId = sigStatus.signal.id;

    // A second SIGNAL while the first is active must not create another signal.
    now += 2_500;
    await sendFrame();
    await runTick();
    const turn3b = sent.filter((m) => m.clientContent).at(-1);
    const [, a3b, f3b] = turn3b.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);
    socket.receive({
      toolCall: {
        functionCalls: [{
          name: "submit_observation",
          id: "call-3b",
          args: {
            analysis_id: a3b,
            frame_id: f3b,
            observed_instrument: "AUD/JPY",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 103.30,
            entry_price: 103.30,
            stop_loss: 102.95,
            take_profit: 104.00,
            market_trend: "BULLISH",
            action: "SIGNAL",
            direction: "BUY",
            reason_code: "SECOND_SIGNAL",
            note: "Another BUY setup while the first signal is still active."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const afterSecondSignal = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(afterSecondSignal.signal.id, firstSignalId, "Only one signal may be active at a time");
    assert.equal(afterSecondSignal.signal.entryPrice, 103.25);
    assert.equal(afterSecondSignal.signal.status, "ACTIVE");

    // 4. Server barge-in interruption must not wipe out active signal
    socket.receive({ serverContent: { interrupted: true } });
    const afterInt = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(afterInt.direction, "BUY");

    // 5. Switching timeframe in TradingView clears previous timeframe's signal cleanly
    await request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "AUD/JPY",
      activeTimeframe: "1h"
    });
    const afterTfSwitch = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(afterTfSwitch.observedTimeframe, "1h");
    assert.equal(afterTfSwitch.direction, "WAIT");

    assert.equal((await request({ target: "offscreen", type: "STOP" })).ok, true);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClearInterval;
    globalThis.chrome = originalChrome;
    globalThis.WebSocket = originalWebSocket;
    globalThis.fetch = originalFetch;
  }
});

test("consecutive visual chart observations continuously update current price and override stale WS quotes", async () => {
  const originalInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalNow = Date.now;
  const originalChrome = globalThis.chrome;
  const originalWebSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  let now = 2_000_000, interval, listener, socket;
  const sent = [];

  class FakeSocket2 {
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
  const runTick = async () => {
    interval();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const sendFrame = () => request({
    target: "offscreen",
    type: "FRAME",
    sessionId: "two",
    data: "dGVzdA==",
    capturedAt: now
  });

  try {
    Date.now = () => now;
    globalThis.setInterval = (callback) => { interval = callback; return 1; };
    globalThis.clearInterval = () => {};
    globalThis.WebSocket = FakeSocket2;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"newsFound\":false}" }] } }] })
    });
    globalThis.chrome = {
      runtime: {
        id: "test-extension",
        getURL: (path) => `chrome-extension://test-extension/${path}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: async (message) => message.type === "CHECK_CONTEXT" ? { ok: true, allowed: true } : { ok: true }
      }
    };

    await import("../offscreen/offscreen.js?continuous-price-update-test");
    assert.equal((await request({
      target: "offscreen",
      type: "START_CAPTURE",
      sessionId: "two",
      key: "test-key-123456789",
      automationEnabled: false
    })).ok, true);
    socket.onopen();
    socket.receive({ setupComplete: {} });

    // Seed an older WS quote that will go stale (>10s)
    await request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "AUD/JPY",
      quotes: [{ instrument: "AUD/JPY", price: 103.01, timestampMs: now, receivedAt: now }]
    });

    // Advance 12s so WS quote is stale, then send two visual frames updating price 103.40 -> 103.75
    now += 12_000;
    await sendFrame();
    await runTick();
    const t1 = sent.filter((m) => m.clientContent).at(-1);
    const [, a1, f1] = t1.clientContent.turns[0].parts[0].text.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          name: "submit_observation",
          id: "c1",
          args: {
            analysis_id: a1, frame_id: f1,
            observed_instrument: "AUD/JPY", observed_timeframe: "15m",
            candle_phase: "FORMING", current_price: 103.40,
            market_trend: "BULLISH", action: "WAIT", direction: "NONE",
            reason_code: "WATCH", note: "Watching price at 103.40."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const s1 = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(s1.lastPrice, 103.40);
    assert.equal(s1.marketData.dataStatus, "live");
    assert.equal(s1.marketData.price, 103.40);

    // Frame 2 must update price to 103.75 instead of freezing on 103.40
    now += 2_500;
    await sendFrame();
    await runTick();
    const t2 = sent.filter((m) => m.clientContent).at(-1);
    const [, a2, f2] = t2.clientContent.turns[0].parts[0].text.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          name: "submit_observation",
          id: "c2",
          args: {
            analysis_id: a2, frame_id: f2,
            observed_instrument: "AUD/JPY", observed_timeframe: "15m",
            candle_phase: "FORMING", entry_price: 103.75,
            market_trend: "BULLISH", action: "WAIT", direction: "NONE",
            reason_code: "WATCH", note: "Price moved to 103.75."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const s2 = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(s2.lastPrice, 103.75, "Consecutive visual observation (even via entry_price fallback) must update lastPrice");
    assert.equal(s2.marketData.dataStatus, "live");
    assert.equal(s2.marketData.price, 103.75);

    // LIVE_CHART_UPDATE stores WebSocket OHLCV candleSeries inside offscreen session
    await request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:AUDJPY",
      activeExchange: "OANDA",
      activeTimeframe: "15m",
      candleSeries: {
        symbol: "OANDA:AUDJPY",
        exchange: "OANDA",
        timeframe: "15m",
        seriesId: "sds_1",
        mode: "snapshot",
        candles: [
          { timestamp: 1792222500, open: 103.40, high: 103.60, low: 103.35, close: 103.55, volume: 120 },
          { timestamp: 1792222560, open: 103.55, high: 103.80, low: 103.50, close: 103.75, volume: 45 }
        ]
      }
    });
    const withCandles = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(withCandles.candles.length, 2);
    assert.equal(withCandles.candleMeta.count, 2);
    assert.equal(withCandles.candleMeta.timeframe, "15m");
    assert.equal(withCandles.candles[1].close, 103.75);

    // Verified TradingView timeframe (15m) & exchange (ICE) must NOT be overwritten by noisy Gemini 1m/FX visual observation
    await request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "ICE:EURUSD",
      activeExchange: "ICE",
      activeTimeframe: "15m",
      indicatorStates: [{ name: "EMA Ribbon", values: [], status: "LOADING" }],
      candleSeries: {
        symbol: "ICE:EURUSD",
        exchange: "ICE",
        timeframe: "15m",
        mode: "snapshot",
        candles: [{ timestamp: 1792222500, open: 1.084, high: 1.086, low: 1.082, close: 1.085, volume: 100 }]
      }
    });
    const eurStatusLoading = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(eurStatusLoading.indicatorConfirmation, "LOADING", "Loading DOM indicators must report LOADING, never NONE");
    assert.equal(eurStatusLoading.observedTimeframe, "15m");

    now += 2_500;
    await sendFrame();
    await runTick();
    const tInd1 = sent.filter((m) => m.clientContent).at(-1);
    const [, aInd1, fInd1] = tInd1.clientContent.turns[0].parts[0].text.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    await request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "ICE:EURUSD",
      activeExchange: "ICE",
      activeTimeframe: "15m",
      indicatorStates: [{ name: "EMA Ribbon", values: ["1.0860", "1.0855"], status: "LOADED" }]
    });

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "c_ind1",
          name: "submit_observation",
          args: {
            analysis_id: aInd1, frame_id: fInd1,
            observed_instrument: "EURUSD",
            observed_exchange: "FX",
            observed_timeframe: "1m",
            candle_phase: "FORMING",
            current_price: 1.0852,
            market_trend: "BEARISH",
            indicators_observed: "EMA Ribbon bearish alignment",
            indicator_confirmation: "CONFIRMED_SELL",
            action: "WAIT", direction: "NONE", reason_code: "WATCH", note: "Testing verified TF/exchange lock."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const lockedStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(lockedStatus.observedTimeframe, "15m", "Verified TradingView 15m timeframe must override Gemini 1m misread");
    assert.equal(lockedStatus.observedExchange, "ICE", "Verified TradingView ICE exchange must override FX misread");
    assert.equal(lockedStatus.indicatorConfirmation, "CONFIRMED_SELL");

    // Next frame Gemini temporarily says NONE/NEUTRAL while EMA Ribbon DOM study is still loaded -> must not flap to NEUTRAL (NONE)
    now += 2_500;
    await sendFrame();
    await runTick();
    const tInd2 = sent.filter((m) => m.clientContent).at(-1);
    const [, aInd2, fInd2] = tInd2.clientContent.turns[0].parts[0].text.match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "c_ind2",
          name: "submit_observation",
          args: {
            analysis_id: aInd2, frame_id: fInd2,
            observed_instrument: "EURUSD",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 1.0851,
            market_trend: "BEARISH",
            indicators_observed: "NONE",
            indicator_confirmation: "NEUTRAL",
            action: "WAIT", direction: "NONE", reason_code: "WATCH", note: "Transient empty indicator observation."
          }
        }]
      }
    });
    socket.receive({ serverContent: { turnComplete: true } });

    const stabilizedStatus = (await request({ target: "offscreen", type: "GET_STATUS" })).status;
    assert.equal(stabilizedStatus.indicatorConfirmation, "CONFIRMED_SELL", "Must not alternate back to NEUTRAL (NONE) while DOM indicator remains active");
    assert.match(stabilizedStatus.indicatorsObserved, /EMA Ribbon/);

    assert.equal((await request({ target: "offscreen", type: "STOP" })).ok, true);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClearInterval;
    globalThis.chrome = originalChrome;
    globalThis.WebSocket = originalWebSocket;
    globalThis.fetch = originalFetch;
  }
});
