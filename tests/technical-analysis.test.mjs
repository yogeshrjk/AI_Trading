import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeTimeframe,
  calculateBollingerBands,
  calculateEmaLevels,
  calculateVwap,
  calculateVolumeProfile
} from "../shared/technical-analysis.mjs";

function trendCandles(count = 80) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const close = 100 + i * 0.25 + Math.sin(i / 3) * 0.6;
    const open = close - 0.12;
    out.push({
      timestamp: 1700000000 + i * 60,
      open,
      high: close + 0.5,
      low: open - 0.5,
      close,
      volume: i === count - 1 ? 900 : 100 + (i % 5) * 10
    });
  }
  return out;
}

test("1. Local indicators are calculated with honest nulls when history is short", () => {
  const closes = trendCandles(150).map((c) => c.close);
  const ema = calculateEmaLevels(closes);
  assert.ok(ema.ema20 > 0 && ema.ema50 > 0 && ema.ema100 > 0);
  assert.equal(ema.ema200, null, "EMA200 must stay null without 200 candles");
  const bb = calculateBollingerBands(closes);
  assert.ok(bb.upper > bb.middle && bb.middle > bb.lower);
  assert.ok(bb.percentB > 0 && bb.percentB < 1.2);
  assert.equal(calculateBollingerBands(closes.slice(0, 5)), null);
});

test("2. VWAP and volume use real volume; missing volume is reported unavailable", () => {
  const bars = trendCandles(30);
  const vwap = calculateVwap(bars);
  assert.ok(vwap.value > 0);
  assert.equal(vwap.samples, 30);
  assert.ok(Number.isFinite(vwap.distancePct));
  assert.equal(calculateVwap(bars.map(({ volume: _v, ...c }) => c)), null);
  const vol = calculateVolumeProfile(bars);
  assert.equal(vol.available, true);
  assert.equal(vol.spike, true);
  assert.equal(vol.confirmation, "CONFIRMING");
  assert.equal(calculateVolumeProfile([]).confirmation, "UNAVAILABLE");
});

test("3. Timeframe analysis labels values as local and reports unavailable data honestly", () => {
  const res = analyzeTimeframe(trendCandles(80), { timeframe: "5m", symbol: "OANDA:AUDJPY", exchange: "OANDA" });
  assert.equal(res.available, true);
  assert.equal(res.indicatorSource, "local_ohlcv");
  assert.equal(res.timeframe, "5m");
  assert.equal(res.symbol, "OANDA:AUDJPY");
  assert.ok(res.indicators.ema20 > 0);
  assert.ok(res.indicators.rsi14 > 0);
  assert.ok(res.indicators.bollinger);
  assert.ok(res.indicators.vwap);
  assert.equal(res.indicators.ema200, null);
  assert.ok(Array.isArray(res.evidence.supporting));
  assert.ok(res.marketStructure.available);

  const short = analyzeTimeframe(trendCandles(5), { timeframe: "1D" });
  assert.equal(short.available, false);
  assert.equal(short.bias, "UNAVAILABLE");
  assert.equal(short.indicators.ema20, null);
  assert.match(short.reason, /1D/);
});
