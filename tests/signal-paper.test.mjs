import test from "node:test";
import assert from "node:assert/strict";
import { generateSignal } from "../shared/signal-engine.mjs";
import { PaperTradingEngine, LIVE_EXECUTION_ENABLED } from "../shared/paper-trading.mjs";

function bullishTechnical() {
  return {
    available: true,
    bias: "CONFIRMED_BUY",
    timeframe: "15m",
    indicators: { atr14: 1, volume: { confirmation: "CONFIRMING", spike: false } },
    marketStructure: {
      available: true,
      structure: "BULLISH",
      supportLevels: [100],
      resistanceLevels: [],
      changeOfCharacter: [],
      breakOfStructure: [{ type: "BOS", direction: "BULLISH", price: 102 }]
    },
    evidence: { supporting: ["EMA stack bullish", "RSI in bullish range"], contradicting: [] },
    swingLow: 100,
    swingHigh: 105,
    demandZone: { low: 100.5, high: 101 },
    supplyZone: { high: 105, low: 104.5 }
  };
}

function combo(overrides = {}) {
  return {
    higherTimeframe: "1h",
    higherTimeframeDirection: "BULLISH",
    alignment: "ALIGNED",
    keyLevels: [{ price: 112, type: "RESISTANCE" }],
    confidenceBoost: 8,
    availableTimeframes: ["15m", "1h"],
    unavailableTimeframes: [],
    summary: "2/7 timeframe(s) analyzed; aligned.",
    ...overrides
  };
}

const baseArgs = () => ({
  multiTimeframe: combo(),
  technical: bullishTechnical(),
  instrument: "OANDA:AUDJPY",
  exchange: "OANDA",
  timeframe: "15m",
  currentPrice: 103,
  riskPercent: 1
});

test("1. Signal engine produces complete BUY plan with structure, confidence and invalidation", () => {
  const sig = generateSignal(baseArgs());
  assert.equal(sig.action, "BUY");
  assert.equal(sig.direction, "BUY");
  assert.equal(sig.instrument, "OANDA:AUDJPY");
  assert.equal(sig.higherTimeframeContext.timeframe, "1h");
  assert.equal(sig.entry.price, 103);
  assert.ok(sig.stopLoss < sig.entry.price, "SL must be below BUY entry");
  assert.ok(sig.takeProfit1 > sig.entry.price);
  assert.equal(sig.takeProfit2, null, "The engine keeps the nearest structural target instead of adding a forced farther target.");
  assert.ok(sig.riskReward >= 3);
  assert.equal(sig.roomToTarget, "SUFFICIENT");
  assert.match(sig.marketStructureExplanation, /bullish|BOS|higher 1h/);
  assert.ok(sig.supportingEvidence.length >= 2);
  assert.ok(sig.confidence.score > 50);
  assert.match(sig.confidence.explanation, /supporting|multi-timeframe/);
  assert.ok(sig.invalidationConditions.some((x) => /Stop loss/.test(x)));
});

test("2. Missing data, conflict and no room to target resolve to WAIT", () => {
  const unavailable = generateSignal({ ...baseArgs(), technical: { available: false, reason: "Only 4 candles" } });
  assert.equal(unavailable.action, "WAIT");
  assert.equal(unavailable.stopLoss, null);
  assert.match(unavailable.reason, /4 candles/);

  const conflict = generateSignal({
    ...baseArgs(),
    multiTimeframe: combo({ higherTimeframeDirection: "BEARISH", alignment: "CONFLICTING", conflicts: [{ timeframe: "1h", direction: "BEARISH" }] })
  });
  assert.equal(conflict.action, "WAIT");
  assert.match(conflict.reason, /conflicts/);

  const noRoom = generateSignal({
    ...baseArgs(),
    multiTimeframe: combo({ keyLevels: [{ price: 104, type: "RESISTANCE" }] })
  });
  assert.equal(noRoom.action, "WAIT");
  assert.match(noRoom.reason, /insufficient room/i);

  const neutral = generateSignal({ ...baseArgs(), technical: { ...bullishTechnical(), bias: "NEUTRAL" } });
  assert.equal(neutral.action, "WAIT");
});

test("3. Paper trading sizes positions, blocks duplicates and monitors SL/TP", () => {
  const engine = new PaperTradingEngine({ maxRiskPerTradePct: 1 });
  assert.equal(engine.canExecuteLiveOrders(), false);
  assert.equal(LIVE_EXECUTION_ENABLED, false);
  const signal = generateSignal(baseArgs());
  const opened = engine.openTrade({ signal, accountBalance: 10000, riskPercent: 1, timestamp: 1000 });
  assert.equal(opened.accepted, true);
  assert.equal(opened.trade.mode, "PAPER");
  assert.equal(opened.trade.liveExecutionEnabled, false);
  assert.ok(opened.trade.units > 0);
  assert.ok(opened.trade.riskAmount <= 100);

  assert.equal(engine.openTrade({ signal, accountBalance: 10000, timestamp: 1001 }).accepted, false);
  assert.equal(engine.openTrade({ signal, accountBalance: 10000, riskPercent: 2, timestamp: 1002 }).accepted, false);

  const partial = engine.monitor({ instrument: "OANDA:AUDJPY", currentPrice: 112.5, timestamp: 2000 });
  assert.equal(partial[0].event, "TAKE_PROFIT_1");
  assert.equal(engine.trades[0].tp1Hit, true);
  const stop = engine.monitor({ instrument: "OANDA:AUDJPY", currentPrice: 99.4, timestamp: 3000 });
  assert.equal(stop[0].outcome, "LOSS");
  assert.equal(engine.getState().closedTrades[0].status, "HIT_SL");
  assert.ok(engine.getState().totalRealizedPnl > 0, "The partial target profit remains realized even though the remaining paper position later hits its stop.");
});

test("4. Emergency stop halts trading and never enables live execution", () => {
  const engine = new PaperTradingEngine();
  const signal = generateSignal(baseArgs());
  engine.openTrade({ signal, accountBalance: 10000, timestamp: 1000 });
  const stopped = engine.emergencyStop({ reason: "Manual halt", currentPrice: 102, timestamp: 1500 });
  assert.equal(stopped.halted, true);
  assert.equal(engine.trades.length, 0);
  assert.equal(engine.openTrade({ signal, accountBalance: 10000, timestamp: 2000 }).accepted, false);
  assert.equal(engine.canExecuteLiveOrders(), false);
  engine.resume();
  assert.equal(engine.halted, false);
});
