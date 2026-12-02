import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeSmcCandles,
  validateSmcAiResponse,
  reconcileHybridSmcAnalysis
} from "../shared/smc-engine.mjs";
import {
  generateSmcSignal,
  evaluateSmcSignalLifecycle,
  TERMINAL_SIGNAL_STATUSES
} from "../shared/signal-engine.mjs";

function bar(i, o, h, l, c, v = 100, baseTs = 1700000000) {
  return { timestamp: baseTs + i * 300, open: o, high: h, low: l, close: c, volume: v };
}

/**
 * Builds a deterministic bullish 6-step SMC sequence:
 * Downtrend (LH/LL) -> SSL sweep (wick below swing low, close above) ->
 * Bullish displacement + CHoCH + Bullish OB / Demand zone ->
 * Retest into demand zone + Bullish rejection/engulfing confirmation,
 * with structural BSL / resistance targets overhead giving >= 1:2 R:R.
 */
function buildBullishSmcCandles() {
  return [
    // Bearish swing structure (LH / LL) creating overhead unbroken BSL targets + swing lows
    bar(0, 126.0, 126.5, 124.0, 124.2),
    bar(1, 124.2, 124.5, 121.8, 122.0),
    bar(2, 122.0, 122.2, 119.5, 119.8), // swing low
    bar(3, 119.8, 123.5, 119.7, 123.0),
    bar(4, 123.0, 125.0, 122.5, 124.0), // swing high 125.0 (unbroken BSL target 3)
    bar(5, 124.0, 124.1, 117.0, 117.2),
    bar(6, 117.2, 117.4, 115.5, 115.8), // swing low
    bar(7, 115.8, 119.5, 115.7, 119.2),
    bar(8, 119.2, 121.0, 118.8, 120.2), // swing high 121.0 (unbroken BSL target 2)
    bar(9, 120.2, 120.3, 112.0, 112.4),
    bar(10, 112.4, 112.6, 110.2, 110.5), // swing low 110.2 (SSL)
    bar(11, 110.5, 112.6, 110.4, 112.4),
    bar(12, 112.4, 113.8, 111.8, 112.0), // protected LH 113.8
    bar(13, 112.0, 112.1, 110.5, 110.8),
    // 1. SSL Sweep below 110.2 (low 109.4, closes back above 110.2 at 110.7)
    bar(14, 110.8, 111.0, 109.4, 110.7),
    // Origin bearish base candle for Bullish OB / Demand zone (109.8 - 110.6)
    bar(15, 110.6, 110.7, 109.8, 110.0),
    // 2 & 3. Strong Bullish Displacement breaking above 113.8 LH -> Bullish CHoCH / MSS!
    bar(16, 110.0, 114.6, 109.9, 114.4),
    bar(17, 114.4, 119.2, 113.6, 114.2), // swing high 119.2 (unbroken target 1 -> R:R >= 2.0)
    // Pullback toward demand zone
    bar(18, 114.2, 114.3, 111.4, 111.6),
    // 5 & 6. Retest into Demand Zone (low 110.2 <= 110.6) + strong bullish rejection close
    bar(19, 111.6, 112.4, 110.2, 112.0)
  ];
}

/**
 * Builds a deterministic bearish 6-step SMC sequence:
 * Uptrend (HH/HL) -> BSL sweep -> Bearish displacement + CHoCH + Supply zone ->
 * Retest into supply zone + Bearish rejection close.
 */
function buildBearishSmcCandles() {
  return [
    bar(0, 94.0, 95.0, 93.5, 94.8),
    bar(1, 94.8, 97.2, 94.5, 97.0),
    bar(2, 97.0, 99.5, 96.8, 99.2), // swing high
    bar(3, 99.2, 99.3, 95.2, 95.5),
    bar(4, 95.5, 96.0, 94.4, 95.0), // swing low 94.4 (unbroken SSL target 3)
    bar(5, 95.0, 101.0, 94.9, 100.8),
    bar(6, 100.8, 103.5, 100.6, 103.2), // swing high
    bar(7, 103.2, 103.3, 99.1, 99.4),
    bar(8, 99.4, 99.8, 98.0, 98.4), // swing low 98.0 (unbroken SSL target 2)
    bar(9, 98.4, 108.5, 98.3, 108.2),
    bar(10, 108.2, 109.8, 107.8, 109.5), // swing high 109.8 (BSL)
    bar(11, 109.5, 109.6, 107.4, 107.6),
    bar(12, 107.6, 108.2, 106.2, 108.0), // protected HL 106.2
    bar(13, 108.0, 109.5, 107.9, 109.2),
    // 1. BSL Sweep above 109.8 (high 110.6, closes back below 109.8 at 109.3)
    bar(14, 109.2, 110.6, 109.0, 109.3),
    // Origin bullish candle for Bearish OB / Supply zone (109.4 - 110.2)
    bar(15, 109.4, 110.2, 109.3, 110.0),
    // 2 & 3. Strong Bearish Displacement closing below 106.2 HL -> Bearish CHoCH / MSS!
    bar(16, 110.0, 110.1, 105.4, 105.6),
    bar(17, 105.6, 106.4, 101.5, 105.8), // swing low 101.5 (unbroken target 1 -> R:R ~2.0)
    // Pullback toward supply zone
    bar(18, 105.8, 108.6, 105.7, 108.4),
    // 5 & 6. Retest into Supply Zone (high 109.8 >= 109.4) + strong bearish rejection close
    bar(19, 108.4, 109.8, 107.6, 108.0)
  ];
}

test("Scenario 1: Bullish liquidity sweep followed by bullish CHoCH, OB retest & confirmation yields BUY signal with TP1/TP2/TP3", () => {
  const candles = buildBullishSmcCandles();
  const smc = analyzeSmcCandles(candles, {
    symbol: "XAUUSD",
    exchange: "OANDA",
    timeframe: "5m",
    minRiskReward: 2
  });

  assert.equal(smc.available, true);
  assert.ok(smc.sweeps.sweeps.some((s) => s.type === "BULLISH_SWEEP" && s.status === "CONFIRMED"), "Bullish SSL sweep expected");
  assert.ok(smc.structure.changeOfCharacter.some((e) => e.direction === "BULLISH"), "Bullish CHoCH expected");
  assert.ok(smc.zones.activeDemandZones.length >= 1, "Active demand zone / OB expected");
  assert.equal(smc.buyEvaluation.allMet, true, "All 6 BUY conditions must be met: " + JSON.stringify(smc.buyEvaluation));
  assert.equal(smc.setupStage, "ENTRY_TRIGGERED");

  const sig = generateSmcSignal({
    smc,
    instrument: "XAUUSD",
    exchange: "OANDA",
    timeframe: "5m",
    currentPrice: 112.2,
    minRiskReward: 1.2
  });
  assert.equal(sig.action, "BUY");
  assert.equal(sig.status, "ACTIVE");
  assert.ok(sig.stopLoss < sig.entryPrice);
  assert.ok(sig.takeProfit1 > sig.entryPrice);
  assert.ok(sig.takeProfit2 > sig.takeProfit1, "TP2 from higher liquidity pool expected");
  assert.ok(sig.riskReward >= 1.2);
  assert.ok(sig.confidence.score >= 70);
  assert.match(sig.liquiditySweepExplanation, /swept/i);
  assert.match(sig.bosChochConfirmation, /CHoCH|BOS/i);
});

test("Scenario 2: Bearish liquidity sweep followed by bearish CHoCH, supply retest & confirmation yields SELL signal", () => {
  const candles = buildBearishSmcCandles();
  const smc = analyzeSmcCandles(candles, {
    symbol: "EURUSD",
    exchange: "OANDA",
    timeframe: "15m",
    minRiskReward: 1.5
  });

  assert.equal(smc.available, true);
  assert.ok(smc.sweeps.sweeps.some((s) => s.type === "BEARISH_SWEEP" && s.status === "CONFIRMED"));
  assert.ok(smc.structure.changeOfCharacter.some((e) => e.direction === "BEARISH"));
  assert.ok(smc.zones.activeSupplyZones.length >= 1);
  assert.equal(smc.sellEvaluation.allMet, true, JSON.stringify(smc.sellEvaluation));

  const sig = generateSmcSignal({
    smc,
    instrument: "EURUSD",
    exchange: "OANDA",
    timeframe: "15m",
    currentPrice: 107.8,
    minRiskReward: 1.5
  });
  assert.equal(sig.action, "SELL");
  assert.ok(sig.stopLoss > sig.entryPrice);
  assert.ok(sig.takeProfit1 < sig.entryPrice);
});

test("Scenario 3: Liquidity sweep without structure confirmation returns WAIT (no BUY/SELL signal)", () => {
  // Take bars only up to the sweep candle + weak non-breaking candle (no CHoCH/BOS)
  const candles = buildBullishSmcCandles().slice(0, 16);
  candles.push(bar(16, 110.0, 111.0, 109.9, 110.5));
  candles.push(bar(17, 110.5, 111.1, 110.2, 110.6));
  const smc = analyzeSmcCandles(candles, { symbol: "XAUUSD", timeframe: "5m" });

  assert.equal(smc.available, true);
  assert.ok(smc.sweeps.sweeps.some((s) => s.type === "BULLISH_SWEEP"));
  assert.equal(smc.buyEvaluation.checks.structureShift, false);
  assert.equal(smc.buyEvaluation.allMet, false);

  const sig = generateSmcSignal({ smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 110.6 });
  assert.equal(sig.action, "WAIT");
});

test("Scenario 4: BOS without a liquidity sweep returns WAIT under default 6-step SMC rules", () => {
  // Build clean bullish BOS without sweeping swing low 110.2 first
  const candles = buildBullishSmcCandles();
  candles[14] = bar(14, 110.8, 111.2, 110.4, 110.9); // low 110.4 does NOT sweep 110.2
  candles[15] = bar(15, 110.9, 111.0, 110.3, 110.5); // origin low 110.3 also stays above 110.2
  candles[16] = bar(16, 110.5, 114.6, 110.4, 114.4);
  candles[19] = bar(19, 111.6, 112.4, 110.4, 112.0);
  const smc = analyzeSmcCandles(candles, { symbol: "XAUUSD", timeframe: "5m" });

  assert.equal(smc.available, true);
  assert.equal(smc.buyEvaluation.checks.structureShift, true);
  assert.equal(smc.buyEvaluation.checks.liquiditySweep, false);
  assert.equal(smc.buyEvaluation.allMet, false);

  const sig = generateSmcSignal({ smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.0 });
  assert.equal(sig.action, "WAIT");

  // Configurable confirmation rule allows signal when requireLiquiditySweep is disabled
  const flexSmc = analyzeSmcCandles(candles, { symbol: "XAUUSD", timeframe: "5m", requireLiquiditySweep: false, minRiskReward: 1.2 });
  assert.equal(flexSmc.buyEvaluation.allMet, true);
});

test("Scenario 5 & 6: Price entering Demand or Supply zone without confirmation stays CONFIRMATION_PENDING / WAIT", () => {
  const bull = buildBullishSmcCandles();
  // Replace last candle with weak bearish/neutral touch inside demand zone without rejection or bullish close
  bull[19] = bar(19, 111.6, 111.7, 110.4, 110.5);
  const smcBull = analyzeSmcCandles(bull, { symbol: "XAUUSD", timeframe: "5m" });
  assert.equal(smcBull.buyEvaluation.checks.zoneRetest, true);
  assert.equal(smcBull.buyEvaluation.checks.entryConfirmation, false);
  assert.equal(smcBull.setupStage, "CONFIRMATION_PENDING");
  assert.equal(generateSmcSignal({ smc: smcBull, instrument: "XAUUSD", timeframe: "5m", currentPrice: 110.5 }).action, "WAIT");

  const bear = buildBearishSmcCandles();
  // Replace last candle with weak touch inside supply zone without bearish rejection
  bear[19] = bar(19, 108.4, 109.7, 108.3, 109.5);
  const smcBear = analyzeSmcCandles(bear, { symbol: "EURUSD", timeframe: "15m" });
  assert.equal(smcBear.sellEvaluation.checks.zoneRetest, true);
  assert.equal(smcBear.sellEvaluation.checks.entryConfirmation, false);
  assert.equal(smcBear.setupStage, "CONFIRMATION_PENDING");
  assert.equal(generateSmcSignal({ smc: smcBear, instrument: "EURUSD", timeframe: "15m", currentPrice: 109.5 }).action, "WAIT");
});

test("Scenario 7: False breakout is distinguished from ordinary breakout and does not force an unconfirmed trade", () => {
  const candles = buildBullishSmcCandles().slice(0, 14);
  // Ensure bar(12) at 113.8 is a confirmed swing high (two lower highs to its right: bar 13 and bar 14)
  candles.push(bar(14, 110.8, 112.0, 110.5, 111.5));
  // Price closes above 113.8 (breakout bar 15) then slams back below 113.8 on bar 16 (false breakout / bearish sweep)
  candles.push(bar(15, 111.5, 114.2, 111.4, 114.0));
  candles.push(bar(16, 114.0, 114.1, 112.8, 113.0));
  candles.push(bar(17, 113.0, 113.2, 112.4, 112.7));
  const smc = analyzeSmcCandles(candles, { symbol: "XAUUSD", timeframe: "5m" });

  assert.equal(smc.available, true);
  assert.ok(smc.sweeps.sweeps.some((s) => s.type === "BEARISH_SWEEP" && s.multiBar === true), "Two-bar false breakout should be classified as a bearish sweep");
  assert.equal(generateSmcSignal({ smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.7 }).action, "WAIT");
});

test("Scenario 8: Sideways consolidation market is classified SIDEWAYS and returns WAIT", () => {
  const sideways = [];
  for (let i = 0; i < 24; i++) {
    const base = i % 2 === 0 ? 100.0 : 100.6;
    sideways.push(bar(i, base, 101.0, 99.6, i % 2 === 0 ? 100.5 : 100.1));
  }
  const smc = analyzeSmcCandles(sideways, { symbol: "BTCUSDT", timeframe: "15m" });
  assert.equal(smc.available, true);
  assert.equal(smc.marketDirection, "SIDEWAYS");
  assert.equal(generateSmcSignal({ smc, instrument: "BTCUSDT", timeframe: "15m", currentPrice: 100.3 }).action, "WAIT");
});

test("Scenario 9: Conflicting higher-timeframe trend blocks countertrend BUY by default and flags it when allowed", () => {
  const candles = buildBullishSmcCandles();
  const blocked = analyzeSmcCandles(candles, {
    symbol: "XAUUSD",
    timeframe: "5m",
    minRiskReward: 1.2,
    higherTimeframeBias: "STRONG_BEARISH",
    allowCountertrend: false
  });
  assert.equal(blocked.signalCandidate.eligible, false);
  assert.equal(blocked.signalCandidate.isCountertrend, true);
  assert.match(blocked.signalCandidate.reason, /conflicts with BUY/i);

  const allowed = analyzeSmcCandles(candles, {
    symbol: "XAUUSD",
    timeframe: "5m",
    minRiskReward: 1.2,
    higherTimeframeBias: "STRONG_BEARISH",
    allowCountertrend: true
  });
  assert.equal(allowed.signalCandidate.eligible, true);
  assert.equal(allowed.signalCandidate.isCountertrend, true);
  const sig = generateSmcSignal({ smc: allowed, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.2, minRiskReward: 1.2 });
  assert.equal(sig.isCountertrend, true);
});

test("Scenario 10: Signal lifecycle tracks TP1/TP2/TP3, SL hit, invalidation, and expiry cleanly", () => {
  const sig = {
    id: "smc_1",
    direction: "BUY",
    status: "ACTIVE",
    entryPrice: 112.2,
    stopLoss: 109.2,
    invalidationLevel: 109.2,
    takeProfit1: 113.8,
    takeProfit2: 115.6,
    takeProfit3: 117.6,
    candleTimestamp: 1000,
    expiresAt: 10_000
  };

  const t1 = evaluateSmcSignalLifecycle(sig, { currentPrice: 114.0, now: 2000 });
  assert.equal(t1.status, "TARGET_1_HIT");
  sig.status = t1.status;

  const t2 = evaluateSmcSignalLifecycle(sig, { currentPrice: 115.7, now: 3000 });
  assert.equal(t2.status, "TARGET_2_HIT");
  sig.status = t2.status;

  const t3 = evaluateSmcSignalLifecycle(sig, { currentPrice: 117.7, now: 4000 });
  assert.equal(t3.status, "TARGET_3_HIT");
  assert.equal(TERMINAL_SIGNAL_STATUSES.has(t3.status), true);

  const sl = evaluateSmcSignalLifecycle({ ...sig, status: "ACTIVE" }, { currentPrice: 109.0, now: 4000 });
  assert.equal(sl.status, "STOP_LOSS_HIT");
  assert.equal(TERMINAL_SIGNAL_STATUSES.has(sl.status), true);

  const invChoch = evaluateSmcSignalLifecycle(
    { ...sig, status: "ACTIVE" },
    { currentPrice: 112.5, smc: { available: true, structure: { lastEvent: { type: "CHoCH", direction: "BEARISH", timestamp: 1500 } } }, now: 4000 }
  );
  assert.equal(invChoch.status, "INVALIDATED");

  const exp = evaluateSmcSignalLifecycle({ ...sig, status: "ACTIVE" }, { currentPrice: 112.5, now: 12_000 });
  assert.equal(exp.status, "EXPIRED");
});

test("Hybrid AI cross-check, strict JSON schema validation, closed-candle vs provisional, and risk filters", () => {
  // Strict JSON schema validation
  const validJson = validateSmcAiResponse({
    symbol: "XAUUSD",
    timeframe: "5m",
    market_bias: "bullish",
    market_structure: "bullish_choch",
    liquidity: { type: "sell_side_sweep", level: 109.4, status: "confirmed" },
    displacement: "bullish",
    zone: { type: "demand", lower: 109.8, upper: 110.6, status: "tested" },
    signal: { type: "BUY", status: "active", entry: 112.2, stop_loss: 109.2, take_profit: [113.8, 115.6] },
    confidence: 85,
    reasoning: ["SSL swept", "Bullish CHoCH confirmed"],
    invalidation_level: 109.2
  });
  assert.equal(validJson.valid, true);
  assert.equal(validateSmcAiResponse({ symbol: "", timeframe: "5m" }).valid, false);

  // Hybrid cross-check blocks disagreement between deterministic math and Gemini visual observation
  const smc = analyzeSmcCandles(buildBullishSmcCandles(), { symbol: "XAUUSD", timeframe: "5m", minRiskReward: 1.2 });
  const conflict = reconcileHybridSmcAnalysis(smc, { direction: "SELL", market_trend: "BEARISH", action: "SIGNAL" });
  assert.equal(conflict.discrepancy, true);
  assert.equal(conflict.allowSignal, false);

  // Duplicate signal prevention & max simultaneous signals & session filter
  const dupCache = new Set();
  const s1 = generateSmcSignal({ smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.2, minRiskReward: 1.2, duplicateCache: dupCache });
  assert.equal(s1.action, "BUY");
  const sDup = generateSmcSignal({ smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.2, minRiskReward: 1.2, duplicateCache: dupCache });
  assert.equal(sDup.action, "WAIT");
  assert.match(sDup.reason, /Duplicate/i);

  const sMax = generateSmcSignal({ smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.2, minRiskReward: 1.2, activeSignals: [s1], maxSimultaneousSignals: 1 });
  assert.equal(sMax.action, "WAIT");

  const sSess = generateSmcSignal({
    smc, instrument: "XAUUSD", timeframe: "5m", currentPrice: 112.2, minRiskReward: 1.2,
    sessionFilter: "ASIAN", now: Date.UTC(2026, 11, 2, 14, 0, 0) // 14:00 UTC is outside Asian 00-08
  });
  assert.equal(sSess.action, "WAIT");
  assert.match(sSess.reason, /Outside configured trading session/i);

  // Closed-candle vs provisional labeling
  const closedSmc = analyzeSmcCandles(buildBullishSmcCandles(), { symbol: "XAUUSD", timeframe: "5m", excludeFormingCandle: true });
  assert.equal(closedSmc.provisional, false);
  const provSmc = analyzeSmcCandles(buildBullishSmcCandles(), { symbol: "XAUUSD", timeframe: "5m", provisionalLiveCandle: true, excludeFormingCandle: false });
  assert.equal(provSmc.provisional, true);
});
