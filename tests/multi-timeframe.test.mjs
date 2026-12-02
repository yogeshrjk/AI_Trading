import test from "node:test";
import assert from "node:assert/strict";
import { MultiTimeframeManager, ANALYSIS_TIMEFRAMES } from "../shared/multi-timeframe.mjs";

function candles(n, { start = 100, step = 0.25 } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const close = start + i * step;
    out.push({ timestamp: 1700000000 + i * 60, open: close - 0.1, high: close + 0.4, low: close - 0.4, close, volume: 100 });
  }
  return out;
}

test("1. Manager keeps seven analysis timeframes and reports missing data honestly", () => {
  const m = new MultiTimeframeManager();
  assert.deepEqual(ANALYSIS_TIMEFRAMES, ["1m", "5m", "15m", "30m", "1h", "4h", "1D"]);
  assert.deepEqual(m.timeframes, [...ANALYSIS_TIMEFRAMES]);
  m.setContext({ symbol: "OANDA:AUDJPY", exchange: "OANDA" });
  m.requestTimeframes(["1m", "15m", "4h"]);
  const coverage = m.getCoverage().filter((c) => ["1m", "15m", "4h"].includes(c.timeframe));
  assert.equal(coverage.length, 3);
  assert.ok(coverage.every((c) => c.status === "UNAVAILABLE"));
  m.markUnavailable("4h", "Premium timeframe blocked");
  assert.equal(m.getCoverage().find((c) => c.timeframe === "4h").reason, "Premium timeframe blocked");
  assert.equal(m.getCoverage().find((c) => c.timeframe === "1D").status, "NOT_REQUESTED");
});

test("2. Candles and analysis are stored separately with symbol/timeframe metadata", () => {
  const m = new MultiTimeframeManager();
  m.ingestSeries({ symbol: "OANDA:AUDJPY", exchange: "OANDA", timeframe: "15m", candles: candles(60), mode: "snapshot" });
  m.ingestSeries({ symbol: "OANDA:AUDJPY", exchange: "OANDA", timeframe: "4h", candles: candles(60, { step: -0.2 }), mode: "snapshot" });
  m.setContext({ symbol: "OANDA:AUDJPY", exchange: "OANDA" });
  const a15 = m.analyzeOne("15m");
  const a4h = m.analyzeOne("4h");
  assert.equal(a15.available, true);
  assert.equal(a4h.available, true);
  assert.equal(a15.timeframe, "15m");
  assert.equal(a4h.timeframe, "4h");
  assert.equal(a15.symbol, "OANDA:AUDJPY");
  assert.notEqual(a15.lastPrice, a4h.lastPrice, "Timeframes must not share candle data");
  assert.equal(m.getCandles("1m").length, 0, "Missing timeframe must stay empty");

  m.ingestSeries({ symbol: "BINANCE:BTCUSDT", exchange: "BINANCE", timeframe: "1m", candles: candles(60, { start: 42000 }), mode: "snapshot" });
  const other = m.store.getMeta("BINANCE:BTCUSDT", "1m", "BINANCE");
  assert.equal(other.count, 60);
  assert.equal(other.symbol, "BTCUSDT");
  assert.equal(other.timeframe, "1m");
});

test("3. Combination reports alignment, conflicts, key levels and confidence adjustment", () => {
  const m = new MultiTimeframeManager();
  m.ingestSeries({ symbol: "OANDA:AUDJPY", exchange: "OANDA", timeframe: "15m", candles: candles(60), mode: "snapshot" });
  m.ingestSeries({ symbol: "OANDA:AUDJPY", exchange: "OANDA", timeframe: "1h", candles: candles(60), mode: "snapshot" });
  m.setContext({ symbol: "OANDA:AUDJPY", exchange: "OANDA" });
  const aligned = m.analyzeAll().combination ?? m.lastCombination;
  assert.deepEqual(aligned.availableTimeframes, ["15m", "1h"]);
  assert.equal(aligned.higherTimeframe, "1h");
  assert.equal(aligned.lowerTimeframe, "15m");
  assert.equal(aligned.alignment, "ALIGNED");
  assert.ok(aligned.confidenceBoost > 0);
  assert.ok(Array.isArray(aligned.keyLevels));
  assert.ok(aligned.summary.includes("15m"));

  m.ingestSeries({ symbol: "OANDA:AUDJPY", exchange: "OANDA", timeframe: "1h", candles: candles(60, { step: -0.25 }), mode: "replace" });
  m.setContext({ symbol: "OANDA:AUDJPY", exchange: "OANDA" });
  const mix = m.analyzeAll();
  const combo = mix.combination || m.lastCombination;
  assert.equal(combo.alignment, "CONFLICTING");
  assert.ok(combo.conflicts.length >= 1);
  assert.ok(combo.confidenceBoost < 0);
  assert.match(mix["1m"].reason, /1m/);
});

test("4. Changing symbol or exchange clears cached multi-timeframe analysis", () => {
  const m = new MultiTimeframeManager({ timeframes: ["5m", "15m"] });
  const data = candles(30);
  m.setContext({ symbol: "AAPL", exchange: "NASDAQ", timeframe: "15m" });
  m.ingestSeries({ symbol: "AAPL", exchange: "NASDAQ", timeframe: "15m", candles: data, mode: "snapshot" });
  m.ingestSeries({ symbol: "AAPL", exchange: "NASDAQ", timeframe: "5m", candles: data, mode: "snapshot" });
  m.analyzeAll();
  assert.deepEqual(m.snapshot().combination.availableTimeframes, ["5m", "15m"]);

  m.setContext({ symbol: "RELIANCE", exchange: "NSE", timeframe: "15m" });
  assert.deepEqual(m.snapshot().analyzedTimeframes, []);
  assert.equal(m.snapshot().coverage.find((item) => item.timeframe === "15m").barCount, 0);

  m.ingestSeries({ symbol: "RELIANCE", exchange: "NSE", timeframe: "15m", candles: data, mode: "snapshot" });
  m.analyzeOne("15m");
  m.setContext({ symbol: "RELIANCE", exchange: "BSE", timeframe: "15m" });
  assert.deepEqual(m.snapshot().analyzedTimeframes, []);
  assert.equal(m.snapshot().coverage.find((item) => item.timeframe === "15m").barCount, 0);
});
