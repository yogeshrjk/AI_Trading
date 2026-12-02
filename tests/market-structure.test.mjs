import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeMarketStructure,
  detectCandlestickPattern
} from "../shared/market-structure.mjs";

function bar(t, o, h, l, c, v = 100) {
  return { timestamp: t, open: o, high: h, low: l, close: c, volume: v };
}

test("1. Market structure is unavailable without sufficient OHLCV history", () => {
  const res = analyzeMarketStructure([bar(1, 10, 11, 9, 10.5), bar(2, 10.5, 12, 10, 11.5)]);
  assert.equal(res.available, false);
  assert.deepEqual(res.swingHighs, []);
  assert.equal(res.lastPrice, 11.5);
});

test("2. Uptrend produces higher highs, BOS events and resistance from real pivots", () => {
  const spec = [
    [100, 101], [100.5, 101.5], [101, 103], [101, 102], [101.5, 102.5],
    [102, 103], [102, 105], [102.5, 103.5], [103, 104], [103, 104.5],
    [103.5, 107], [104, 105], [104.5, 106], [105, 106], [105.5, 109],
    [106, 107], [106.5, 108], [107, 108], [107.5, 111], [108, 109],
    [108.5, 110]
  ];
  const candles = spec.map(([l, h], i) => bar(i + 1, (l + h) / 2, h, l, (l + h) / 2));
  const res = analyzeMarketStructure(candles);
  assert.equal(res.available, true);
  assert.equal(res.structure, "BULLISH");
  assert.ok(res.higherHighs >= 2, `higher highs expected, got ${res.higherHighs}`);
  assert.ok(res.swingHighs.length >= 3);
  assert.ok(res.events.some((e) => e.type === "BOS" && e.direction === "BULLISH"));
  assert.ok(res.resistanceLevels.length > 0);
  assert.equal(res.lastPrice, 109.25);
});

test("3. Fair value gaps, equal highs and liquidity pools come only from candle prices", () => {
  const candles = [];
  for (let i = 0; i < 14; i++) candles.push(bar(i + 1, 100, 101, 99.5, 100.2));
  candles[12] = bar(13, 100, 100, 99.5, 99.8);
  candles[13] = bar(14, 100, 100, 99.5, 99.8);
  candles.push(bar(15, 100.5, 102, 100.2, 101.5));
  candles.push(bar(16, 102, 102, 101, 101.8));
  candles.push(bar(17, 101.8, 103, 101.5, 102.6));
  const res = analyzeMarketStructure(candles, { swingStrength: 1 });
  assert.equal(res.available, true);
  assert.ok(res.fairValueGaps.length > 0, "Gap between candle highs/lows must be detected");
  const gap = res.fairValueGaps.find((g) => g.type === "BULLISH");
  assert.ok(gap, "Bullish FVG expected");
  assert.ok(gap.top > gap.bottom);
  assert.equal(typeof gap.filled, "boolean");
  assert.ok(Array.isArray(res.liquidityPools));
  assert.ok(Array.isArray(res.orderBlocks));
});

test("4. Candlestick patterns report direction only when candle geometry supports it", () => {
  assert.equal(detectCandlestickPattern([bar(1, 10, 10.6, 9.8, 10.4)]).name, "none");
  const hammer = detectCandlestickPattern([bar(1, 10.4, 11.2, 9, 11)]);
  assert.equal(hammer.name, "hammer");
  assert.equal(hammer.bias, "BULLISH");
  const star = detectCandlestickPattern([bar(1, 10.6, 12, 10.3, 10.4)]);
  assert.equal(star.name, "shooting star");
  assert.equal(star.bias, "BEARISH");
  const engulf = detectCandlestickPattern([
    bar(1, 10.5, 10.7, 10.3, 10.35),
    bar(2, 10.3, 10.9, 10.2, 10.85)
  ]);
  assert.equal(engulf.name, "bullish engulfing");
  assert.equal(engulf.bias, "BULLISH");
});
