import test from "node:test";
import assert from "node:assert/strict";

function harness() {
  const original = {
    now: Date.now, setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval, chrome: globalThis.chrome,
    WebSocket: globalThis.WebSocket, random: Math.random, fetch: globalThis.fetch
  };
  let now = 1_000_000, nextTimer = 1, listener, interval;
  const timers = new Map(), sockets = [];
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeSocket.CONNECTING;
      this.sent = [];
      sockets.push(this);
    }
    open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
    send(value) { this.sent.push(JSON.parse(value)); }
    receive(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
    serverClose(event = { code: 1006, reason: "" }) {
      this.readyState = FakeSocket.CLOSED;
      this.onclose?.(event);
    }
    close(code) {
      if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
        throw new DOMException("Invalid close code", "InvalidAccessError");
      }
      this.closedWith = code;
      this.serverClose({ code: code || 1000, reason: "" });
    }
  }
  Date.now = () => now;
  Math.random = () => 0;
  globalThis.setTimeout = (fn, delay) => {
    const id = nextTimer++;
    timers.set(id, { fn, at: now + delay });
    return id;
  };
  globalThis.clearTimeout = (id) => timers.delete(id);
  globalThis.setInterval = (fn) => { interval = fn; return 1; };
  globalThis.clearInterval = () => { interval = null; };
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
  globalThis.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (path) => `chrome-extension://test-extension/${path}`,
      onMessage: { addListener: (fn) => { listener = fn; } },
      sendMessage: async (message) => message.type === "CHECK_CONTEXT"
        ? { ok: true, allowed: true } : { ok: true }
    }
  };
  const request = (message) => new Promise((resolve) => listener(
    message,
    { id: "test-extension", url: "chrome-extension://test-extension/sidepanel/panel.html" },
    resolve
  ));
  const status = async () => (await request({ target: "offscreen", type: "GET_STATUS" })).status;
  const start = async (options = {}) => request({
    target: "offscreen", type: "START_CAPTURE",
    sessionId: "one", key: "test-key-123456789", ...options
  });
  const frame = async () => request({
    target: "offscreen", type: "FRAME",
    sessionId: "one", data: "dGVzdA==", capturedAt: now
  });
  const nextTimerAt = () => Math.min(...[...timers.values()].map((timer) => timer.at));
  const fireNext = () => {
    const [id, timer] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    assert.ok(timer, "a scheduled timeout exists");
    now = timer.at;
    timers.delete(id);
    timer.fn();
  };
  const tick = async () => { interval(); await new Promise((resolve) => original.setTimeout(resolve, 0)); };
  const restore = () => {
    Date.now = original.now;
    Math.random = original.random;
    globalThis.setTimeout = original.setTimeout;
    globalThis.clearTimeout = original.clearTimeout;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
    globalThis.WebSocket = original.WebSocket;
    globalThis.chrome = original.chrome;
    globalThis.fetch = original.fetch;
  };
  return {
    sockets, timers, start, frame, request, status, fireNext,
    nextTimerAt, tick, now: () => now, advance: (ms) => { now += ms; }, restore
  };
}

test("the selected tab stays shared through more than five failed reconnects", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?many-reconnects");
    assert.equal((await h.start()).ok, true);
    for (let attempt = 0; attempt < 8; attempt++) {
      h.sockets.at(-1).serverClose();
      const waiting = await h.status();
      assert.equal(waiting.monitoring, "ACTIVE");
      assert.equal(waiting.connection, "RECONNECTING");
      assert.match(waiting.instruction, /tab remains shared/);
      assert.ok(h.nextTimerAt() - h.now() <= 60_000);
      h.fireNext();
      assert.equal(h.sockets.length, attempt + 2);
    }
    const recovered = h.sockets.at(-1);
    recovered.open();
    recovered.receive({ setupComplete: {} });
    assert.equal((await h.status()).connection, "CONNECTED");
    assert.equal((await h.frame()).ok, true);
    await h.tick();
    assert.ok(recovered.sent.some((message) => message.clientContent));
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("a stalled setup retries and a rejected resumption handle falls back to a new session", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?setup-reconnect");
    await h.start();
    const stalled = h.sockets.at(-1);
    h.fireNext();
    assert.equal(stalled.closedWith, 1000);
    assert.equal((await h.status()).connection, "RECONNECTING");
    h.fireNext();
    const first = h.sockets.at(-1);
    first.open();
    first.receive({ setupComplete: {} });
    first.receive({ sessionResumptionUpdate: { resumable: true, newHandle: "handle-1" } });
    first.serverClose();
    h.fireNext();
    const resume = h.sockets.at(-1);
    resume.open();
    assert.equal(resume.sent[0].setup.sessionResumption.handle, "handle-1");
    resume.serverClose({ code: 1008, reason: "stale handle" });
    h.fireNext();
    const fresh = h.sockets.at(-1);
    fresh.open();
    assert.deepEqual(fresh.sent[0].setup.sessionResumption, {});
    await h.request({ target: "offscreen", type: "STOP" });
    assert.equal(h.timers.size, 0);
  } finally { h.restore(); }
});

test("analysis timeout uses a valid close and a tool call completes without a spoken turn", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?analysis-reconnect");
    await h.start({ automationEnabled: false });
    const first = h.sockets.at(-1);
    first.open();
    first.receive({ setupComplete: {} });
    await h.frame();
    await h.tick();
    assert.equal(first.sent.filter((message) => message.clientContent).length, 1);
    h.advance(30_000);
    await h.tick();
    assert.equal(first.closedWith, 1000);
    assert.equal((await h.status()).connection, "RECONNECTING");
    h.fireNext();
    const recovered = h.sockets.at(-1);
    recovered.open();
    recovered.receive({ setupComplete: {} });
    await h.frame();
    await h.tick();
    const turn = recovered.sent.find((message) => message.clientContent);
    const [, analysis_id, frame_id] = turn.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);
    recovered.receive({
      toolCall: {
        functionCalls: [{
          id: "call-1",
          name: "submit_observation",
          args: {
            analysis_id,
            frame_id,
            observed_instrument: "AUD/JPY",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 103.25,
            market_trend: "NEUTRAL",
            action: "WAIT",
            direction: "NONE",
            reason_code: "CONSOLIDATION",
            note: "A 15m candle is consolidating."
          }
        }]
      }
    });
    assert.ok(recovered.sent.some((message) => message.toolResponse));
    assert.match((await h.status()).aiMessage, /Analyzing OANDA:AUD\/JPY on 15m timeframe/);
    h.advance(2_500);
    await h.frame();
    await h.tick();
    assert.equal(recovered.sent.filter((message) => message.clientContent).length, 2);
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("slow model responses keep the healthy WebSocket instead of reconnecting", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?slow-responses");
    await h.start();
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });
    for (let i = 0; i < 7; i++) {
      await h.frame();
      h.advance(400);
      await h.tick();
      socket.receive({ sessionResumptionUpdate: { resumable: true, newHandle: "h" + i } });
      h.advance(5_200);
      await h.tick();
      const st = await h.status();
      assert.equal(st.connection, "CONNECTED");
      assert.match(st.lastReason, /skipped/);
    }
    assert.equal(h.sockets.length, 1);
    assert.equal(socket.closedWith, undefined);
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("a successful resumption keeps the freshest handle for the next reconnect", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?resume-keep");
    await h.start();
    const first = h.sockets.at(-1);
    first.open();
    first.receive({ setupComplete: {} });
    first.receive({ sessionResumptionUpdate: { resumable: true, newHandle: "handle-1" } });
    first.serverClose();
    h.fireNext();
    const resume = h.sockets.at(-1);
    resume.open();
    assert.equal(resume.sent[0].setup.sessionResumption.handle, "handle-1");
    resume.receive({ setupComplete: {} });
    resume.receive({ sessionResumptionUpdate: { resumable: true, newHandle: "handle-2" } });
    resume.serverClose();
    h.fireNext();
    const again = h.sockets.at(-1);
    again.open();
    assert.equal(again.sent[0].setup.sessionResumption.handle, "handle-2");
    again.receive({ setupComplete: {} });
    again.serverClose({ code: 1008, reason: "stale handle" });
    h.fireNext();
    const fresh = h.sockets.at(-1);
    fresh.open();
    assert.deepEqual(fresh.sent[0].setup.sessionResumption, {});
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("stopping while reconnecting cancels the next attempt", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?stop-reconnect");
    await h.start();
    h.sockets[0].serverClose({ code: 1008, reason: "API key is invalid" });
    assert.match((await h.status()).lastReason, /rejected the API key/);
    assert.equal(h.timers.size, 1);
    await h.request({ target: "offscreen", type: "STOP" });
    assert.equal(h.timers.size, 0);
    assert.equal((await h.status()).monitoring, "STOPPED");
  } finally { h.restore(); }
});

test("an interrupted question is retried on a fresh frame after reconnecting", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?ask-reconnect");
    await h.start();
    const first = h.sockets.at(-1);
    first.open();
    first.receive({ setupComplete: {} });
    assert.equal((await h.request({
      target: "offscreen", type: "ASK_NEXT", sessionId: "one",
      question: "What is the 4h trend?"
    })).ok, true);
    await h.frame();
    await h.tick();
    assert.match(first.sent.find((message) => message.clientContent).clientContent.turns[0].parts[0].text, /Mode: ASK/);
    first.serverClose();
    assert.equal((await h.status()).lastFrameAt, null);
    h.fireNext();
    const recovered = h.sockets.at(-1);
    recovered.open();
    recovered.receive({ setupComplete: {} });
    await h.frame();
    await h.tick();
    const retryTurn = recovered.sent.find((message) => message.clientContent);
    assert.match(retryTurn.clientContent.turns[0].parts[0].text, /Mode: ASK/);
    assert.match(retryTurn.clientContent.turns[0].parts[0].text, /What is the 4h trend\?/);
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("gemini-3.8-live setup connects with 2048 tokens, no thinkingConfig, and rejected toolCall clears pending", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?live-reconnect");
    await h.request({
      target: "offscreen", type: "START_CAPTURE", sessionId: "one",
      key: "test-key-123456789"
    });
    const socket = h.sockets.at(-1);
    socket.open();
    const setupMsg = socket.sent.find((m) => m.setup);
    assert.ok(setupMsg);
    assert.equal(setupMsg.setup.model, "models/gemini-3.8-live");
    assert.equal(setupMsg.setup.generationConfig.maxOutputTokens, 2048);
    assert.deepEqual(setupMsg.setup.generationConfig.responseModalities, ["AUDIO"]);
    assert.equal(setupMsg.setup.generationConfig.thinkingConfig, undefined);
    assert.equal(setupMsg.setup.thinkingConfig, undefined);
    assert.equal(setupMsg.setup.tools[0].functionDeclarations[0].behavior, "NON_BLOCKING");

    socket.receive({ setupComplete: {} });
    await h.frame();
    await h.tick();

    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "call-invalid",
          name: "submit_observation",
          args: { analysis_id: "wrong_id", frame_id: "wrong_id" }
        }]
      }
    });

    const toolResp = socket.sent.find((m) => m.toolResponse);
    assert.equal(toolResp.toolResponse.functionResponses[0].response.status, "rejected");
    assert.match((await h.status()).lastReason, /did not pass validation/);

    h.advance(35_000);
    await h.tick();
    assert.equal(socket.closedWith, undefined);
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("Gemini 3.5 Flash-Lite searches market news asynchronously and injects context into gemini-3.8-live", async () => {
  const h = harness();
  let fetchCallUrl = null;
  let fetchRequestBody = null;
  globalThis.fetch = async (url, options) => {
    fetchCallUrl = url;
    fetchRequestBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                marketQuote: {
                  instrument: "AUD/JPY",
                  price: 103.42,
                  change: 0.12,
                  changePercent: 0.11,
                  currency: "JPY",
                  unit: "per AUD",
                  asOf: "2026-11-30 14:30 UTC",
                  status: "DELAYED",
                  sourceName: "Reuters",
                  sourceUrl: "https://www.reuters.com/markets/currencies/AUDJPY"
                },
                newsFound: true,
                impact: "SUPPORTIVE",
                bias: "BULLISH",
                summary: "RBA held rates steady with hawkish inflation guidance; BOJ kept yield curve loose.",
                upcomingEvents: [{
                  name: "Australian employment release",
                  scheduledAt: new Date(h.now() + 30 * 60_000).toISOString(),
                  timeZone: "UTC",
                  scope: "AUD",
                  impact: "HIGH",
                  sourceName: "Reuters",
                  sourceUrl: "https://www.reuters.com/markets/currencies/AUDJPY"
                }],
                sources: ["reuters.com"]
              })
            }]
          },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: "https://www.reuters.com/markets/currencies/AUDJPY", title: "Reuters" } }]
          }
        }]
      })
    };
  };

  try {
    await import("../offscreen/offscreen.js?news-research");
    await h.request({
      target: "offscreen", type: "START_CAPTURE", sessionId: "one",
      key: "test-key-123456789", automationEnabled: false
    });
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });

    await h.frame();
    await h.tick();

    const turn1 = socket.sent.find((m) => m.clientContent);
    const [, analysis_id, frame_id] = turn1.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      serverContent: {
        modelTurn: {
          parts: [{
            functionCall: {
              id: "call-1",
              name: "submit_observation",
              args: {
                analysis_id,
                frame_id,
                observed_instrument: "AUD/JPY",
                observed_exchange: "OANDA",
                observed_timeframe: "15m",
                visible_event_context: "TradingView AUD employment marker, upcoming",
                visible_event_risk: "UNKNOWN",
                candle_phase: "FORMING",
                current_price: 103.25,
                market_trend: "BULLISH",
                action: "WAIT",
                direction: "NONE",
                reason_code: "MONITORING",
                note: "Monitoring AUD/JPY 15m chart."
              }
            }
          }]
        }
      }
    });

    h.advance(1000);
    await h.frame();
    await h.tick();
    await Promise.resolve();
    await Promise.resolve();

    assert.ok(fetchCallUrl);
    assert.match(fetchCallUrl, /gemini-3\.5-flash-lite:generateContent/);
    assert.match(fetchRequestBody.contents[0].parts[0].text, /AUD\/JPY/);

    const st = await h.status();
    assert.equal(st.newsStatus, "FOUND");
    assert.match(st.newsSummary, /RBA held rates steady/);
    assert.equal(st.upcomingEvents[0].name, "Australian employment release");
    assert.equal(st.newsImpact, "HIGH_EVENT_RISK", "A grounded high-impact event within 60 minutes overrides a supportive headline bias.");
    assert.match(fetchRequestBody.contents[0].parts[0].text, /TradingView AUD employment marker/);
    assert.equal(st.webMarketQuote.instrument, "AUD/JPY");
    assert.equal(st.webMarketQuote.price, 103.42);
    assert.equal(st.webMarketQuote.sourceName, "Reuters");

    socket.receive({ serverContent: { turnComplete: true } });
    h.advance(1000);
    await h.frame();
    await h.tick();

    const turn2 = socket.sent.filter((m) => m.clientContent).at(-1);
    assert.match(turn2.clientContent.turns[0].parts[0].text, /CURRENT MARKET NEWS/);
    assert.match(turn2.clientContent.turns[0].parts[0].text, /RBA held rates steady/);

    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("market news research falls back to gemini-3.1-flash-lite when gemini-3.5-flash-lite fails", async () => {
  const h = harness();
  const fetchUrls = [];
  globalThis.fetch = async (url) => {
    fetchUrls.push(String(url));
    if (String(url).includes("gemini-3.5-flash-lite")) {
      return { ok: false, status: 503, json: async () => ({ error: { message: "overloaded" } }) };
    }
    return {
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
    };
  };

  try {
    await import("../offscreen/offscreen.js?news-fallback");
    await h.request({
      target: "offscreen", type: "START_CAPTURE", sessionId: "one",
      key: "test-key-123456789"
    });
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });

    await h.frame();
    await h.tick();

    const turn1 = socket.sent.find((m) => m.clientContent);
    const [, analysis_id, frame_id] = turn1.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    socket.receive({
      serverContent: {
        modelTurn: {
          parts: [{
            functionCall: {
              id: "call-1",
              name: "submit_observation",
              args: {
                analysis_id,
                frame_id,
                observed_instrument: "NSE:RELIANCE",
                observed_exchange: "NSE",
                observed_timeframe: "1h",
                candle_phase: "FORMING",
                current_price: 2500.5,
                market_trend: "BULLISH",
                action: "WAIT",
                direction: "NONE",
                reason_code: "MONITORING",
                note: "Monitoring RELIANCE 1h chart."
              }
            }
          }]
        }
      }
    });

    h.advance(1000);
    await h.frame();
    await h.tick();
    await Promise.resolve();
    await Promise.resolve();

    assert.ok(fetchUrls.some((u) => /gemini-3\.5-flash-lite:generateContent/.test(u)));
    assert.ok(fetchUrls.some((u) => /gemini-3\.1-flash-lite:generateContent/.test(u)));

    const st = await h.status();
    assert.equal(st.newsStatus, "NONE_FOUND");
    assert.match(st.newsSummary, /No meaningful current news found/);

    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("directional signal waits when current event/news research is unavailable", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?news-required-before-signal");
    await h.start();
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });
    await h.frame();
    await h.tick();

    const firstTurn = socket.sent.find((message) => message.clientContent);
    const [, analysis_id, frame_id] = firstTurn.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "signal-without-news-check",
          name: "submit_observation",
          args: {
            analysis_id,
            frame_id,
            observed_instrument: "AUD/JPY",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "COMPLETED",
            current_price: 103.25,
            entry_price: 103.25,
            stop_loss: 102.90,
            take_profit: 104.30,
            market_trend: "BULLISH",
            visible_event_context: "NONE",
            visible_event_risk: "NONE",
            action: "SIGNAL",
            direction: "BUY",
            reason_code: "SETUP",
            note: "Bullish structure and a confirmed support retest."
          }
        }]
      }
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    const status = await h.status();
    assert.equal(status.newsStatus, "UNAVAILABLE");
    assert.equal(status.signal, null);
    assert.equal(status.direction, "WAIT");
    assert.match(status.instruction, /event\/news check is unavailable/i);
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("timeframe candles keep their own resolution and market changes clear cached alignment", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?mtf-market-refresh");
    await h.start({ automationEnabled: true, analysisOptions: { newsContext: false, multiTimeframe: true } });

    const candles = Array.from({ length: 30 }, (_, index) => {
      const close = 100 + index * 0.2;
      return {
        timestamp: 1_700_000_000 + index * 60,
        open: close - 0.1,
        high: close + 0.3,
        low: close - 0.3,
        close,
        volume: 100 + index
      };
    });
    await h.request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:AUDJPY",
      activeExchange: "OANDA",
      activeTimeframe: "15m",
      candleSeries: {
        symbol: "OANDA:AUDJPY",
        exchange: "OANDA",
        timeframe: "5m",
        mode: "snapshot",
        candles
      }
    });
    const timeframeStatus = await h.status();
    assert.equal(timeframeStatus.observedTimeframe, "15m");
    assert.equal(timeframeStatus.multiTimeframe.analyses["5m"].available, true);
    assert.equal(timeframeStatus.multiTimeframe.analyses["15m"], undefined,
      "A 5m candle series must not be mislabeled as the active 15m chart.");

    await h.request({
      target: "offscreen",
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "NASDAQ:AAPL",
      activeExchange: "NASDAQ",
      activeTimeframe: "15m"
    });
    const changedMarketStatus = await h.status();
    assert.equal(changedMarketStatus.observedInstrument, "AAPL");
    assert.equal(changedMarketStatus.observedExchange, "NASDAQ");
    assert.deepEqual(Object.keys(changedMarketStatus.multiTimeframe.analyses), []);
    assert.match(changedMarketStatus.instruction, /fresh chart frame before reanalysis/i);

    await h.request({ target: "offscreen", type: "SET_TRADING_MODE", sessionId: "one", mode: "SCALPING" });
    const changedModeStatus = await h.status();
    assert.equal(changedModeStatus.tradingMode, "SCALPING");
    assert.match(changedModeStatus.instruction, /1h bias, 15m context and 5m entry/);
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("delayed submit_observation after 5s skip still updates lastFrameAt and prolonged stalls reconnect", async () => {
  const h = harness();
  try {
    await import("../offscreen/offscreen.js?delayed-obs-and-wedge");
    await h.start({ automationEnabled: false });
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });

    await h.frame();
    await h.tick();
    const firstTurn = socket.sent.find((m) => m.clientContent);
    const [, analysis_id, frame_id] = firstTurn.clientContent.turns[0].parts[0].text
      .match(/analysis_id=([^;]+); frame_id=([^\.]+)\./);

    // Advance 5.5s so tick() skips s.pending into recentPending and sends a newer frame
    h.advance(5_500);
    await h.frame();
    await h.tick();
    assert.equal(socket.sent.filter((m) => m.clientContent).length, 2);

    // Delayed observation for the first frame arrives at 5.5s -> must still be accepted
    socket.receive({
      toolCall: {
        functionCalls: [{
          id: "delayed-call-1",
          name: "submit_observation",
          args: {
            analysis_id,
            frame_id,
            observed_instrument: "EURUSD",
            observed_exchange: "OANDA",
            observed_timeframe: "15m",
            candle_phase: "FORMING",
            current_price: 1.085,
            market_trend: "BULLISH",
            action: "WAIT",
            direction: "NONE",
            reason_code: "CONSOLIDATION",
            note: "Delayed observation accepted."
          }
        }]
      }
    });
    const delayedResp = socket.sent.find((m) => m.toolResponse);
    assert.equal(delayedResp.toolResponse.functionResponses[0].response.status, "received_for_validation");
    const afterObs = await h.status();
    assert.ok(afterObs.lastFrameAt > 0, "Delayed observation must update lastFrameAt");
    const cov15 = afterObs.multiTimeframe.coverage.find((c) => c.timeframe === "15m");
    assert.notEqual(cov15.status, "NOT_REQUESTED");

    // Simulate prolonged stall (>= 45s & >= 8 skips) even with keepalives arriving -> must reconnect
    for (let i = 0; i < 9; i++) {
      h.advance(2_500);
      await h.frame();
      await h.tick();
      socket.receive({ sessionResumptionUpdate: { resumable: true, newHandle: "keep-" + i } });
      h.advance(5_200);
      await h.tick();
    }
    const wedgedStatus = await h.status();
    assert.equal(wedgedStatus.connection, "RECONNECTING");
    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("market news research handles thinking multi-parts, grounding redirect URLs, and 15s UNAVAILABLE auto-recovery", async () => {
  const h = harness();
  let calls = 0;
  globalThis.fetch = async (url) => {
    if (!String(url).includes("generativelanguage.googleapis.com")) {
      return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    }
    calls++;
    if (calls <= 2) {
      return {
        ok: false,
        status: 503,
        json: async () => ({ error: { message: "Backend temporarily unavailable" } })
      };
    }
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: "Checking latest XAUUSD news and spot quote..." },
              {
                text: "```json\n" + JSON.stringify({
                  marketQuote: {
                    instrument: "XAUUSD",
                    price: 2654.40,
                    change: 12.10,
                    changePercent: 0.46,
                    currency: "USD",
                    unit: "oz",
                    asOf: "2026-12-02 08:00 UTC",
                    status: "LIVE",
                    sourceName: "Investing.com",
                    sourceUrl: "https://www.investing.com/currencies/xau-usd"
                  },
                  newsFound: true,
                  impact: "SUPPORTIVE",
                  bias: "BULLISH",
                  summary: "Gold holds steady above 2650 on softer US yields.",
                  upcomingEvents: [],
                  sources: ["investing.com"]
                }) + "\n```"
              }
            ]
          },
          groundingMetadata: {
            groundingChunks: [{
              web: {
                uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ_TEST_TOKEN",
                title: "investing.com"
              }
            }]
          }
        }]
      })
    };
  };

  try {
    await import("../offscreen/offscreen.js?news-multipart-redirect-test");
    await h.request({
      target: "offscreen", type: "START_CAPTURE", sessionId: "one",
      key: "test-key-123456789", automationEnabled: false
    });
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });

    await h.request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:XAUUSD",
      activeExchange: "OANDA",
      activeTimeframe: "15m"
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Initial 503 failed both candidate models -> UNAVAILABLE with diagnostic message
    const unavailableSt = await h.status();
    assert.equal(unavailableSt.newsStatus, "UNAVAILABLE");
    assert.match(unavailableSt.newsSummary, /HTTP 503/);

    // Advance 16s (< 3 minutes!) -> tick must auto-retry and succeed cleanly with multi-part + redirect quote
    h.advance(16_000);
    await h.frame();
    await h.tick();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const recoveredSt = await h.status();
    assert.equal(recoveredSt.newsStatus, "FOUND");
    assert.equal(recoveredSt.webMarketQuote?.price, 2654.4);
    assert.equal(recoveredSt.webMarketQuote?.sourceName, "investing.com");
    assert.deepEqual(recoveredSt.newsSources, ["investing.com"]);

    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});

test("Option 1 free RSS + Economic Calendar works with free-tier Gemini (no google_search tool) and deterministic fallback", async () => {
  const h = harness();
  const geminiBodies = [];
  let failGemini = false;
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.startsWith("https://news.google.com/rss/search")) {
      return {
        ok: true,
        text: async () => [
          "<rss><channel>",
          "<item><title>Gold surges above 2650 on dovish Fed comments</title>",
          "<link>https://news.google.com/rss/articles/123</link>",
          "<pubDate>Wed, 02 Dec 2026 07:30:00 GMT</pubDate>",
          "<source url=\"https://www.reuters.com\">Reuters</source></item>",
          "</channel></rss>"
        ].join("")
      };
    }
    if (u.startsWith("https://nfs.faireconomy.media/")) {
      return {
        ok: true,
        json: async () => ([
          {
            title: "US CPI m/m",
            country: "USD",
            date: new Date(h.now() + 30 * 60_000).toISOString(),
            impact: "High",
            forecast: "0.2%",
            previous: "0.3%"
          }
        ])
      };
    }
    const body = JSON.parse(options.body || "{}");
    geminiBodies.push(body);
    if (failGemini) {
      return { ok: false, status: 429, json: async () => ({ error: { message: "quota exceeded" } }) };
    }
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                newsFound: true,
                impact: "HIGH_EVENT_RISK",
                bias: "BULLISH",
                summary: "Gold rallied on dovish Fed remarks; US CPI High impact due within 30m.",
                catalysts: ["Gold surges above 2650 on dovish Fed comments"],
                eventRiskWarning: "US CPI m/m in 30 minutes."
              })
            }]
          }
        }]
      })
    };
  };

  try {
    await import("../offscreen/offscreen.js?option1-free-rss-calendar-test");
    await h.request({
      target: "offscreen", type: "START_CAPTURE", sessionId: "free1",
      key: "test-key-123456789", automationEnabled: false
    });
    const socket = h.sockets.at(-1);
    socket.open();
    socket.receive({ setupComplete: {} });

    await h.request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "OANDA:XAUUSD",
      activeExchange: "OANDA",
      activeTimeframe: "15m"
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.equal(geminiBodies.length, 1, "Must call Gemini free-tier once for fetched RSS + calendar classification");
    assert.equal(geminiBodies[0].tools, undefined, "Option 1 must NOT attach paid google_search tool");

    const st1 = await h.status();
    assert.equal(st1.newsSourceMode, "FREE_RSS_CALENDAR");
    assert.equal(st1.newsStatus, "FOUND");
    assert.equal(st1.newsImpact, "HIGH_EVENT_RISK");
    assert.equal(st1.upcomingEvents[0].name, "US CPI m/m");
    assert.ok(st1.newsSources.includes("reuters.com"));

    // Now simulate Gemini free-tier quota limit on symbol change -> deterministic RSS + Calendar fallback still succeeds!
    failGemini = true;
    await h.request({
      type: "LIVE_CHART_UPDATE",
      activeInstrument: "BINANCE:BTCUSDT",
      activeExchange: "BINANCE",
      activeTimeframe: "15m"
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const st2 = await h.status();
    assert.equal(st2.newsSourceMode, "FREE_RSS_CALENDAR");
    assert.equal(st2.newsStatus, "FOUND");
    assert.equal(st2.newsImpact, "HIGH_EVENT_RISK");
    assert.match(st2.newsSummary, /US CPI|High-impact/);

    await h.request({ target: "offscreen", type: "STOP" });
  } finally { h.restore(); }
});
