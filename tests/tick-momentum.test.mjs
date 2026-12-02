import test from "node:test";
import assert from "node:assert/strict";
import {
  computeTickMomentum,
  checkTradingViewSignalInvalidation,
  TICK_MOMENTUM_WINDOW_MS,
  TICK_MOMENTUM_MAX_AGE_MS,
  TICK_MOMENTUM_MIN_SAMPLES,
  TICK_HISTORY_LIMIT,
  TICK_HISTORY_MAX_AGE_MS
} from "../shared/core.mjs";

const NOW = 1_800_000_000_000;

function tape(prices, gapMs = 500) {
  return prices.map((price, idx) => ({
    price,
    timestampMs: NOW - 100 - (prices.length - 1 - idx) * gapMs
  }));
}

test("tick momentum constants are valid and exported", () => {
  assert.ok(TICK_MOMENTUM_WINDOW_MS > 0);
  assert.ok(TICK_MOMENTUM_MAX_AGE_MS > 0);
  assert.ok(TICK_MOMENTUM_MIN_SAMPLES >= 2);
  assert.ok(TICK_HISTORY_LIMIT > TICK_MOMENTUM_MIN_SAMPLES);
  assert.ok(TICK_HISTORY_MAX_AGE_MS > TICK_MOMENTUM_WINDOW_MS);
});

test("computeTickMomentum identifies confirmed, against, neutral, and stale live tapes", () => {
  const rising = computeTickMomentum(tape([103.20, 103.21, 103.22, 103.24, 103.25]), "BUY", { now: NOW });
  assert.equal(rising.available, true);
  assert.equal(rising.aligned, true);
  assert.equal(rising.verdict, "CONFIRMED");

  const falling = computeTickMomentum(tape([103.30, 103.28, 103.25, 103.22, 103.18]), "BUY", { now: NOW });
  assert.equal(falling.available, true);
  assert.equal(falling.against, true);
  assert.equal(falling.verdict, "AGAINST");

  const stale = computeTickMomentum([{ price: 103.25, timestampMs: NOW - 20_000 }], "BUY", { now: NOW });
  assert.equal(stale.available, false);
  assert.equal(stale.stale, true);

  const empty = computeTickMomentum([], "BUY", { now: NOW });
  assert.equal(empty.available, false);
  assert.equal(empty.verdict, "UNAVAILABLE");
});

test("checkTradingViewSignalInvalidation tracks SELL SL, TP, and indicator divergence", () => {
  const sellSignal = { direction: "SELL", entryPrice: 103.25, stopLoss: 103.60, takeProfit: 102.50 };
  assert.equal(checkTradingViewSignalInvalidation(sellSignal, null, 103.65).outcome, "LOSS");
  assert.equal(checkTradingViewSignalInvalidation(sellSignal, null, 102.45).outcome, "WIN");
  assert.equal(checkTradingViewSignalInvalidation(sellSignal, { indicator_confirmation: "DIVERGENT" }, 103.10).outcome, "CANCELED");
  assert.equal(checkTradingViewSignalInvalidation(sellSignal, { market_trend: "BEARISH", indicator_confirmation: "CONFIRMED_SELL" }, 103.10), null);
});
