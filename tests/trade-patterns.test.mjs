import test from "node:test";
import assert from "node:assert/strict";
import { analyzeTradePatterns } from "../shared/core.mjs";

let seq = 0;
function trade(overrides = {}) {
  seq += 1;
  return {
    id: "tv-" + seq,
    result: "WIN",
    direction: "BUY",
    instrument: "OANDA:AUDJPY",
    timeframe: "15m",
    riskReward: 2.0,
    confidence: 84,
    timestamp: Date.now(),
    ...overrides
  };
}

function repeat(n, overrides = {}) {
  return Array.from({ length: n }, () => trade(overrides));
}

test("analyzeTradePatterns reports collection progress below minimum trades", () => {
  const result = analyzeTradePatterns([trade({ result: "WIN" }), trade({ result: "LOSS" })]);
  assert.equal(result.settled, 2);
  assert.equal(result.hasEnough, false);
  assert.match(result.insights[0].title, /Collecting data: 2\/5/);
});

test("analyzeTradePatterns handles empty and null inputs", () => {
  assert.equal(analyzeTradePatterns([]).settled, 0);
  assert.equal(analyzeTradePatterns(null).settled, 0);
});

test("analyzeTradePatterns computes win rate, average R:R, timeframe edge, and losing direction", () => {
  const result = analyzeTradePatterns([
    ...repeat(4, { timeframe: "1h", direction: "BUY", result: "WIN", riskReward: 2.4 }),
    ...repeat(3, { timeframe: "1m", direction: "SELL", result: "LOSS", riskReward: 1.5 })
  ]);
  assert.equal(result.hasEnough, true);
  assert.equal(result.wins, 4);
  assert.equal(result.losses, 3);
  assert.equal(result.winRate, 57);
  assert.ok(result.avgRR > 1.8);
  assert.ok(result.insights.some((i) => i.title.includes("Healthy win rate")));
  assert.ok(result.insights.some((i) => i.title.includes("Best timeframe: 1h")));
  assert.ok(result.insights.some((i) => i.title.includes("SELL signals underperforming")));
});
