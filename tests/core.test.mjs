import test from "node:test";
import assert from "node:assert/strict";
import {
  SUPPORTED_TIMEFRAMES,
  normalizeTimeframe,
  parseTimeframeMs,
  timeframeCategory,
  validateObservation,
  validateTradePlan,
  evaluateTradingViewConfluence,
  calculateRiskAndPositionSize,
  checkTradingViewSignalInvalidation,
  buildNewsSearchPrompt,
  parseMarketNewsResearch,
  inferInstrumentProfile
} from "../shared/core.mjs";

const expected = { analysisId: "a1", frameId: "f1", mode: "AUTO" };

const baseSetup = {
  analysis_id: "a1",
  frame_id: "f1",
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
  take_profit: 103.90,
  support_level: 103.10,
  resistance_level: 103.95,
  suggested_risk_percent: 1,
  confidence_percent: 84,
  market_trend: "BULLISH",
  market_structure: "HH/HL uptrend with higher low bounce",
  pattern_name: "Bullish Engulfing",
  pattern_bias: "BULLISH",
  indicators_observed: "RSI(14)=58.4, EMA(20)=103.12, MACD(12,26,9) bullish cross",
  indicator_confirmation: "CONFIRMED_BUY",
  indicator_details: "Price above EMA(20) and RSI rising above 50",
  volume_confirmation: "CONFIRMING",
  breakout_state: "RETEST",
  volatility_state: "NORMAL",
  thought_process: "1) AUD/JPY 15m HH/HL bullish market structure. 2) Price rejected 103.15 support with bullish engulfing. 3) RSI & MACD confirm upward momentum.",
  action: "SIGNAL",
  direction: "BUY",
  reason_code: "MULTI_FACTOR_CONFLUENCE",
  note: "Bullish market structure + support rejection + momentum confirmation."
};

test("TradingView timeframes normalize and scale accurately across all intervals", () => {
  assert.equal(normalizeTimeframe("1"), "1m");
  assert.equal(normalizeTimeframe("5"), "5m");
  assert.equal(normalizeTimeframe("15"), "15m");
  assert.equal(normalizeTimeframe("60"), "1h");
  assert.equal(normalizeTimeframe("240"), "4h");
  assert.equal(normalizeTimeframe("D"), "1D");
  assert.equal(normalizeTimeframe("W"), "1W");
  assert.equal(normalizeTimeframe("1M", { tradingViewContext: true }), "1MO");
  assert.equal(normalizeTimeframe("15 min"), "15m");
  assert.equal(normalizeTimeframe("4 hours"), "4h");
  assert.equal(normalizeTimeframe("Daily"), "1D");

  assert.equal(parseTimeframeMs("1m"), 60_000);
  assert.equal(parseTimeframeMs("15m"), 900_000);
  assert.equal(parseTimeframeMs("1h"), 3_600_000);
  assert.equal(parseTimeframeMs("4h"), 14_400_000);
  assert.equal(parseTimeframeMs("1D"), 86_400_000);

  assert.equal(timeframeCategory("1m"), "SCALP");
  assert.equal(timeframeCategory("15m"), "INTRADAY");
  assert.equal(timeframeCategory("4h"), "SWING");
  assert.equal(timeframeCategory("1W"), "POSITION");
  assert.ok(SUPPORTED_TIMEFRAMES.includes("15m"));
  assert.ok(SUPPORTED_TIMEFRAMES.includes("1D"));
});

test("validateObservation binds to frame, respects TradingView timeframe, and rejects invalid payloads", () => {
  const obs = validateObservation(baseSetup, expected);
  assert.equal(obs.verified, true);
  assert.equal(obs.observed_instrument, "AUD/JPY");
  assert.equal(obs.observed_timeframe, "15m");
  assert.equal(obs.direction, "BUY");
  assert.equal(obs.stop_loss, 102.90);
  assert.equal(obs.take_profit, 103.90);

  assert.equal(validateObservation({ ...baseSetup, frame_id: "old" }, expected), null);
  assert.equal(validateObservation({ ...baseSetup, direction: "NONE" }, expected), null);
  assert.equal(validateObservation({ ...baseSetup, action: "PREDICTION" }, expected), null);
  assert.equal(validateObservation({ ...baseSetup, observed_instrument: "TRADINGVIEW" }, expected).verified, false);

  const askObs = validateObservation({ ...baseSetup, action: "PREDICTION", direction: "SELL" }, { ...expected, mode: "ASK" });
  assert.equal(askObs.direction, "SELL");

  const exitObs = validateObservation({
    ...baseSetup,
    action: "WAIT",
    direction: "NONE",
    exit_trade: true,
    exit_reason: "Momentum failed and price lost the 103.20 support."
  }, expected);
  assert.equal(exitObs.exit_trade, true);
  assert.equal(exitObs.exit_reason, "Momentum failed and price lost the 103.20 support.");
});

test("validateTradePlan computes exact Risk/Reward and refuses to fabricate missing SL/TP", () => {
  const plan = validateTradePlan({
    direction: "BUY",
    entryPrice: 103.25,
    entryZoneMin: 103.20,
    entryZoneMax: 103.30,
    stopLoss: 102.90,
    takeProfit: 103.90
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.riskReward, 1.86);
  assert.equal(plan.riskRewardText, "1:1.86");

  const missingSl = validateTradePlan({ direction: "BUY", entryPrice: 103.25, takeProfit: 103.90 });
  assert.equal(missingSl.valid, false);
  assert.match(missingSl.reason, /Stop Loss/);

  const wrongSideSl = validateTradePlan({ direction: "BUY", entryPrice: 103.25, stopLoss: 103.50, takeProfit: 103.90 });
  assert.equal(wrongSideSl.valid, false);

  const poorRR = validateTradePlan({ direction: "BUY", entryPrice: 103.25, stopLoss: 102.25, takeProfit: 103.75 });
  assert.equal(poorRR.valid, false);
  assert.match(poorRR.reason, /Risk\/Reward/);
});

test("evaluateTradingViewConfluence validates multi-factor alignment and blocks weak or conflicting setups", () => {
  const obs = validateObservation(baseSetup, expected);
  const aligned = evaluateTradingViewConfluence(obs, {
    news: { newsFound: true, impact: "SUPPORTIVE", bias: "BULLISH", summary: "RBA hawkish hold supports AUD." }
  });
  assert.equal(aligned.eligible, true);
  assert.ok(aligned.score >= 72);
  assert.ok(aligned.confirmingFactors.length >= 3);
  assert.equal(aligned.tradePlan.valid, true);

  // Continues cleanly with technical analysis when no meaningful news is found
  const noNews = evaluateTradingViewConfluence(obs, {
    news: { newsFound: false, impact: "NONE_FOUND", bias: "NEUTRAL", summary: "No meaningful current news found." }
  });
  assert.equal(noNews.eligible, true);

  const eventRisk = evaluateTradingViewConfluence(obs, {
    news: { newsFound: true, impact: "HIGH_EVENT_RISK", eventRiskWarning: "High-impact release in 20 minutes." }
  });
  assert.equal(eventRisk.eligible, false, "A verified imminent high-impact event blocks directional signals.");

  const chartEventRisk = evaluateTradingViewConfluence(obs, {
    news: { visibleEventRisk: "HIGH", visibleEventContext: "High-impact rate decision marker" }
  });
  assert.equal(chartEventRisk.eligible, false, "A visible high-impact chart marker blocks directional signals.");

  // Rejects counter-trend setup
  const counterTrend = validateObservation({ ...baseSetup, market_trend: "BEARISH" }, expected);
  const ctResult = evaluateTradingViewConfluence(counterTrend);
  assert.equal(ctResult.eligible, false);
  assert.match(ctResult.fatalReason, /Counter-trend/);

  // Rejects indicator divergence
  const divergent = validateObservation({ ...baseSetup, indicator_confirmation: "DIVERGENT" }, expected);
  const divResult = evaluateTradingViewConfluence(divergent);
  assert.equal(divResult.eligible, false);
  assert.match(divResult.fatalReason, /divergence/);

  // Rejects single-factor setup with missing indicators/structure/S&R
  const singleFactor = validateObservation({
    ...baseSetup,
    market_trend: "NEUTRAL",
    market_structure: "",
    pattern_name: "Hammer",
    pattern_bias: "BULLISH",
    indicator_confirmation: "NONE",
    indicators_observed: "NONE",
    indicator_details: "",
    volume_confirmation: "UNAVAILABLE",
    breakout_state: "NONE",
    support_level: 0,
    resistance_level: 0,
    thought_process: "Single hammer candle.",
    note: "Hammer candle."
  }, expected);
  const sfResult = evaluateTradingViewConfluence(singleFactor);
  assert.equal(sfResult.eligible, false);
});

test("calculateRiskAndPositionSize computes asset-appropriate sizing and handles missing balance or cross-currency honestly", () => {
  // 1. Missing balance: analysis continues, position size prompts for balance
  const noBal = calculateRiskAndPositionSize({
    accountBalance: null,
    riskPercent: 1,
    entryPrice: 103.25,
    stopLoss: 102.90,
    profile: inferInstrumentProfile({ symbol: "AUD/JPY", exchange: "OANDA" })
  });
  assert.equal(noBal.status, "NO_BALANCE");
  assert.match(noBal.positionSizeText, /Enter account balance/i);

  // 2. Indian stock (NSE:RELIANCE) with ₹100,000 balance and 1% risk -> ₹1,000 max risk -> whole shares
  const relianceProfile = inferInstrumentProfile({ symbol: "NSE:RELIANCE", price: 2500 });
  assert.equal(relianceProfile.assetClass, "INDIAN_STOCK");
  assert.equal(relianceProfile.quoteCurrency, "INR");
  const stockCalc = calculateRiskAndPositionSize({
    accountBalance: 100_000,
    accountCurrency: "INR",
    riskPercent: 1,
    entryPrice: 2500,
    stopLoss: 2460,
    takeProfit: 2600,
    profile: relianceProfile
  });
  assert.equal(stockCalc.status, "CALCULATED");
  assert.equal(stockCalc.maxRiskAmount, 1000);
  assert.equal(stockCalc.maxRiskText, "₹1,000.00");
  assert.equal(stockCalc.units, 25);
  assert.equal(stockCalc.positionSizeText, "25 shares");

  // 3. Forex AUD/JPY with INR account and NO conversion rate -> asks for conversion rate instead of fabricating
  const audJpyProfile = inferInstrumentProfile({ symbol: "AUD/JPY", exchange: "OANDA", price: 103.25 });
  assert.equal(audJpyProfile.assetClass, "FOREX");
  assert.equal(audJpyProfile.pipSize, 0.01);
  const needsRate = calculateRiskAndPositionSize({
    accountBalance: 100_000,
    accountCurrency: "INR",
    riskPercent: 1,
    entryPrice: 103.25,
    stopLoss: 102.95,
    profile: audJpyProfile
  });
  assert.equal(needsRate.status, "NEEDS_CONVERSION_RATE");
  assert.equal(needsRate.needsConversionRate, true);
  assert.equal(needsRate.quoteCurrency, "JPY");

  // 4. Forex AUD/JPY with INR account and explicit conversion rate (1 JPY = 0.56 INR)
  const fxWithRate = calculateRiskAndPositionSize({
    accountBalance: 100_000,
    accountCurrency: "INR",
    riskPercent: 1,
    entryPrice: 103.25,
    stopLoss: 102.95,
    profile: audJpyProfile,
    conversionRate: 0.56
  });
  assert.equal(fxWithRate.status, "CALCULATED");
  assert.ok(fxWithRate.lots >= 0.05);
  assert.match(fxWithRate.positionSizeText, /lots/);

  // 5. Forex USD/JPY on USD account uses inverse pair rate (1 JPY = 1 / entryPrice USD) automatically
  const usdJpyProfile = inferInstrumentProfile({ symbol: "USD/JPY", exchange: "FX", price: 150.0 });
  const usdJpyCalc = calculateRiskAndPositionSize({
    accountBalance: 10_000,
    accountCurrency: "USD",
    riskPercent: 1,
    entryPrice: 150.0,
    stopLoss: 149.5,
    profile: usdJpyProfile
  });
  assert.equal(usdJpyCalc.status, "CALCULATED");
  assert.equal(usdJpyCalc.lots, 0.30);

  // 6. Crypto BTCUSDT on USD account computes fractional coins
  const btcProfile = inferInstrumentProfile({ symbol: "BINANCE:BTCUSDT", price: 90000 });
  assert.equal(btcProfile.assetClass, "CRYPTO");
  const btcCalc = calculateRiskAndPositionSize({
    accountBalance: 10_000,
    accountCurrency: "USD",
    riskPercent: 1,
    entryPrice: 90_000,
    stopLoss: 89_000,
    profile: btcProfile
  });
  assert.equal(btcCalc.status, "CALCULATED");
  assert.equal(btcCalc.units, 0.1);
  assert.match(btcCalc.positionSizeText, /0\.1 BTC/);
});

test("checkTradingViewSignalInvalidation detects SL hit, TP hit, and trend reversals", () => {
  const signal = { direction: "BUY", entryPrice: 103.25, stopLoss: 102.90, takeProfit: 103.90 };
  assert.equal(checkTradingViewSignalInvalidation(signal, null, 102.85).outcome, "LOSS");
  assert.equal(checkTradingViewSignalInvalidation(signal, null, 103.95).outcome, "WIN");
  assert.equal(checkTradingViewSignalInvalidation(signal, { market_trend: "BEARISH" }, 103.30).outcome, "CANCELED");
  assert.equal(checkTradingViewSignalInvalidation(signal, { market_trend: "BULLISH", indicator_confirmation: "CONFIRMED_BUY" }, 103.40), null);
});

test("Market news prompt and parser handle found news and NONE_FOUND cleanly", () => {
  const prompt = buildNewsSearchPrompt({
    symbol: "AUD/JPY",
    exchange: "OANDA",
    assetClass: "FOREX",
    timeframe: "15m",
    currentPrice: 103.25,
    asOfIso: "2026-12-01T10:00:00.000Z",
    timeZone: "Asia/Kolkata",
    chartEventContext: "NSE earnings marker, 15:30 IST"
  });
  assert.match(prompt, /AUD\/JPY/);
  assert.match(prompt, /central bank/i);
  assert.match(prompt, /ANTI-FABRICATION/i);
  assert.match(prompt, /marketQuote/i);
  assert.match(prompt, /asOf/);
  assert.match(prompt, /upcoming scheduled events/i);
  assert.match(prompt, /Asia\/Kolkata/);
  assert.match(prompt, /NSE earnings marker/);

  const parsedFound = parseMarketNewsResearch(JSON.stringify({
    marketQuote: {
      instrument: "OANDA:AUDJPY",
      price: 103.42,
      change: 0.12,
      changePercent: 0.11,
      currency: "JPY",
      unit: "per AUD",
      asOf: "2026-11-30 14:30 UTC",
      status: "DELAYED",
      sourceName: "Example Market Data",
      sourceUrl: "https://example.com/markets/AUDJPY"
    },
    newsFound: true,
    impact: "SUPPORTIVE",
    bias: "BULLISH",
    summary: "RBA minutes signaled patience on rate cuts while BOJ kept policy accommodative.",
    upcomingEvents: [{
      name: "Australian GDP",
      scheduledAt: "2026-12-02T11:30:00+11:00",
      timeZone: "Australia/Sydney",
      scope: "AUD",
      impact: "HIGH",
      sourceName: "ABS",
      sourceUrl: "https://www.abs.gov.au/statistics/economy/national-accounts"
    }],
    sources: ["https://www.reuters.com/markets/currencies"]
  }));
  assert.equal(parsedFound.newsFound, true);
  assert.equal(parsedFound.impact, "SUPPORTIVE");
  assert.equal(parsedFound.bias, "BULLISH");
  assert.equal(parsedFound.marketQuote.price, 103.42);
  assert.equal(parsedFound.marketQuote.asOf, "2026-11-30 14:30 UTC");
  assert.equal(parsedFound.marketQuote.sourceUrl, "https://example.com/markets/AUDJPY");
  assert.equal(parsedFound.upcomingEvents[0].name, "Australian GDP");
  assert.equal(parsedFound.upcomingEvents[0].timeZone, "Australia/Sydney");
  assert.deepEqual(parsedFound.sources, ["www.reuters.com"]);

  const invalidEvent = parseMarketNewsResearch(JSON.stringify({
    newsFound: false,
    impact: "NONE_FOUND",
    bias: "NEUTRAL",
    summary: "No current headlines.",
    upcomingEvents: [{ name: "Unverified event", scheduledAt: "tomorrow", timeZone: "UTC", sourceUrl: "javascript:alert(1)" }]
  }));
  assert.equal(invalidEvent.upcomingEvents.length, 0, "Unverifiable event timestamps and unsafe URLs are discarded.");

  const parsedNone = parseMarketNewsResearch(JSON.stringify({
    newsFound: false,
    impact: "NONE_FOUND",
    bias: "NEUTRAL",
    summary: "No meaningful current news found; rely on technical analysis."
  }));
  assert.equal(parsedNone.newsFound, false);
  assert.equal(parsedNone.impact, "NONE_FOUND");
  assert.equal(parsedNone.marketQuote, null);
});
