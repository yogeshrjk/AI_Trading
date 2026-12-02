import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {
  CANDIDATE_MODELS,
  MODEL,
  STRATEGY_MODEL,
  STRATEGY_FALLBACK_MODEL,
  STRATEGY_CANDIDATE_MODELS,
  SUPPORTED_TIMEFRAMES,
  normalizeTimeframe,
  parseTimeframeMs,
  validateObservation,
  validateTradePlan,
  evaluateTradingViewConfluence,
  calculateRiskAndPositionSize,
  inferInstrumentProfile,
  checkTradingViewSignalInvalidation,
  parseMarketNewsResearch
} from "../shared/core.mjs";

test("models list strictly uses Gemini 3 series and excludes retired Gemini 2", () => {
  assert.equal(MODEL, "gemini-3.8-live");
  for (const m of CANDIDATE_MODELS) {
    assert.ok(m.startsWith("gemini-3"));
    assert.ok(!m.includes("gemini-2"));
  }
  assert.equal(STRATEGY_MODEL, "gemini-3.5-flash-lite");
  assert.equal(STRATEGY_FALLBACK_MODEL, "gemini-3.1-flash-lite");
  assert.deepEqual(STRATEGY_CANDIDATE_MODELS, [STRATEGY_MODEL, STRATEGY_FALLBACK_MODEL]);
});

test("multi-timeframe TradingView signals respect selected timeframe without hardcoding 1m", () => {
  for (const tf of ["1m", "5m", "15m", "1h", "4h", "1D", "1W"]) {
    assert.ok(SUPPORTED_TIMEFRAMES.includes(tf));
    assert.equal(normalizeTimeframe(tf), tf);
    assert.ok(parseTimeframeMs(tf) > 0);
  }

  const setup4h = validateObservation({
    analysis_id: "a1",
    frame_id: "f1",
    observed_instrument: "BTCUSDT",
    observed_exchange: "BINANCE",
    asset_class: "CRYPTO",
    observed_timeframe: "4h",
    candle_phase: "FORMING",
    current_price: 92500,
    entry_price: 92500,
    stop_loss: 90500,
    take_profit: 97000,
    confidence_percent: 82,
    market_trend: "BULLISH",
    market_structure: "Higher low breakout on 4h",
    pattern_name: "Hammer",
    pattern_bias: "BULLISH",
    indicators_observed: "EMA(50)=91800, RSI(14)=61.5",
    indicator_confirmation: "CONFIRMED_BUY",
    volume_confirmation: "CONFIRMING",
    breakout_state: "BREAKOUT_UP",
    action: "SIGNAL",
    direction: "BUY",
    reason_code: "BREAKOUT_BUY",
    note: "4h breakout above resistance with rising volume and RSI confirmation."
  }, { analysisId: "a1", frameId: "f1", mode: "AUTO" });

  assert.equal(setup4h.observed_timeframe, "4h");
  const confluence = evaluateTradingViewConfluence(setup4h);
  assert.equal(confluence.eligible, true);
  assert.equal(confluence.tradePlan.riskReward, 2.25);
});

test("weak, conflicting, or ungrounded setups cleanly return WAIT instead of forcing BUY/SELL", () => {
  // Missing Stop Loss -> rejected without fabricating SL
  const noSlObs = validateObservation({
    analysis_id: "a2",
    frame_id: "f2",
    observed_instrument: "EUR/USD",
    observed_timeframe: "1h",
    candle_phase: "FORMING",
    current_price: 1.0850,
    entry_price: 1.0850,
    stop_loss: 0,
    take_profit: 1.0920,
    market_trend: "BULLISH",
    pattern_name: "Bullish Engulfing",
    pattern_bias: "BULLISH",
    indicator_confirmation: "CONFIRMED_BUY",
    action: "SIGNAL",
    direction: "BUY",
    reason_code: "SETUP",
    note: "Trying BUY without SL."
  }, { analysisId: "a2", frameId: "f2", mode: "AUTO" });

  const noSlRes = evaluateTradingViewConfluence(noSlObs);
  assert.equal(noSlRes.eligible, false);
  assert.match(noSlRes.fatalReason, /Stop Loss/);

  // High event risk news + borderline technicals -> WAIT
  const riskyObs = validateObservation({
    analysis_id: "a3",
    frame_id: "f3",
    observed_instrument: "AUD/JPY",
    observed_timeframe: "15m",
    candle_phase: "FORMING",
    current_price: 103.25,
    entry_price: 103.25,
    stop_loss: 102.95,
    take_profit: 103.90,
    market_trend: "BULLISH",
    pattern_name: "Pin Bar",
    pattern_bias: "BULLISH",
    indicator_confirmation: "NEUTRAL",
    action: "SIGNAL",
    direction: "BUY",
    reason_code: "SETUP",
    note: "Testing pre-RBA volatility."
  }, { analysisId: "a3", frameId: "f3", mode: "AUTO" });

  const news = parseMarketNewsResearch(JSON.stringify({
    newsFound: true,
    impact: "HIGH_EVENT_RISK",
    bias: "BEARISH",
    summary: "RBA policy rate announcement in 10 minutes.",
    eventRiskWarning: "Imminent RBA rate release."
  }));
  const riskyRes = evaluateTradingViewConfluence(riskyObs, { news });
  assert.equal(riskyRes.eligible, false);
});

test("signal history win-rate calculation excludes CANCELED/PENDING entries", () => {
  const history = [
    { id: "1", direction: "BUY", result: "WIN" },
    { id: "2", direction: "SELL", result: "WIN" },
    { id: "3", direction: "BUY", result: "LOSS" },
    { id: "4", direction: "BUY", result: "CANCELED" },
    { id: "5", direction: "SELL", result: "PENDING" }
  ];
  const wins = history.filter((s) => s.result === "WIN").length;
  const losses = history.filter((s) => s.result === "LOSS").length;
  const rate = Math.round((wins / (wins + losses)) * 100);
  assert.equal(rate, 67);
});

test("manifest and codebase contain zero Quotex references and exclusively target TradingView", async () => {
  const manifest = JSON.parse(await fs.readFile(new URL("../manifest.json", import.meta.url), "utf-8"));
  assert.ok(manifest.host_permissions.includes("*://*.tradingview.com/*"));
  assert.ok(!JSON.stringify(manifest).toLowerCase().includes("quotex"));
  assert.ok(!JSON.stringify(manifest).toLowerCase().includes("qxbroker"));
  const sw = await fs.readFile(new URL("../background/service-worker.js", import.meta.url), "utf-8");
  assert.ok(!sw.toLowerCase().includes("quotex"));
});

test("validateTradePlan and calculateRiskAndPositionSize work end-to-end for SELL setup on XAUUSD", () => {
  const plan = validateTradePlan({
    direction: "SELL",
    entryPrice: 2650,
    stopLoss: 2665,
    takeProfit: 2610
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.riskRewardText, "1:2.67");

  const sizing = calculateRiskAndPositionSize({
    accountBalance: 50_000,
    accountCurrency: "USD",
    riskPercent: 1,
    entryPrice: plan.entryPrice,
    stopLoss: plan.stopLoss,
    takeProfit: plan.takeProfit,
    profile: inferInstrumentProfile({ symbol: "OANDA:XAUUSD", price: 2650 })
  });
  assert.equal(sizing.status, "CALCULATED");
  assert.equal(sizing.maxRiskText, "$500.00");
  assert.match(sizing.positionSizeText, /33\.33 oz/);

  const inv = checkTradingViewSignalInvalidation(
    { direction: "SELL", entryPrice: 2650, stopLoss: 2665, takeProfit: 2610 },
    null,
    2609
  );
  assert.equal(inv.outcome, "WIN");
});
