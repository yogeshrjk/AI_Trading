import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTwelveDataSymbol,
  mapTimeframeToTwelveData,
  getScalpingTimeframes,
  parseTwelveDataTimeSeries,
  computeFastScalpingEmas,
  analyzeScalpingSetup
} from "../shared/twelvedata-engine.mjs";

function makeTrendCandles({
  count = 60,
  startPrice = 1.085,
  step = 0.00025,
  volatility = 0.0004,
  intervalMs = 60_000,
  startMs = Date.UTC(2026, 11, 22, 10, 0, 0),
  volume = 1200
} = {}) {
  const candles = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.7) * volatility * 0.45;
    const open = price;
    const close = open + step + wave;
    const high = Math.max(open, close) + volatility * 0.55;
    const low = Math.min(open, close) - volatility * 0.4;
    const ts = startMs + i * intervalMs;
    candles.push({
      time: ts,
      timestamp: ts,
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume: volume + (i % 5 === 0 ? 900 : 0)
    });
    price = close;
  }
  return candles;
}

test("normalizeTwelveDataSymbol handles FX, crypto, equities, Indian stocks, and blocks unsafe inputs", () => {
  assert.deepEqual(normalizeTwelveDataSymbol("eur/usd"), {
    ok: true,
    symbol: "EUR/USD",
    exchange: "",
    display: "EUR/USD"
  });
  assert.equal(normalizeTwelveDataSymbol("EURUSD").symbol, "EUR/USD");
  assert.equal(normalizeTwelveDataSymbol("xauusd").symbol, "XAU/USD");
  assert.equal(normalizeTwelveDataSymbol("BINANCE:BTCUSDT").symbol, "BTC/USD");
  assert.equal(normalizeTwelveDataSymbol("NSE:RELIANCE").symbol, "RELIANCE:NSE");
  assert.equal(normalizeTwelveDataSymbol("NASDAQ:AAPL").symbol, "AAPL");
  assert.equal(normalizeTwelveDataSymbol("").ok, false);
  assert.equal(normalizeTwelveDataSymbol("EUR/USD&apikey=leak").ok, false);
  assert.equal(normalizeTwelveDataSymbol("../etc/passwd").ok, false);
  assert.equal(normalizeTwelveDataSymbol("https://evil.com").ok, false);
});

test("mapTimeframeToTwelveData and getScalpingTimeframes map intervals accurately", () => {
  assert.equal(mapTimeframeToTwelveData("1m"), "1min");
  assert.equal(mapTimeframeToTwelveData("5m"), "5min");
  assert.equal(mapTimeframeToTwelveData("15m"), "15min");
  assert.equal(mapTimeframeToTwelveData("1h"), "1h");
  assert.equal(mapTimeframeToTwelveData("4h"), "4h");
  assert.equal(mapTimeframeToTwelveData("1D"), "1day");
  assert.equal(mapTimeframeToTwelveData("99m"), null);

  assert.deepEqual(getScalpingTimeframes("1m", "SCALPING"), {
    entry: "1m",
    setup: "5m",
    bias: "15m"
  });
  assert.deepEqual(getScalpingTimeframes("5m", "SCALPING"), {
    entry: "5m",
    setup: "15m",
    bias: "1h"
  });
  assert.deepEqual(getScalpingTimeframes("5m", "INTRADAY"), {
    entry: "5m",
    setup: "15m",
    bias: "1h"
  });
});

test("parseTwelveDataTimeSeries reverses newest-first bars, handles missing volume, and reports API errors", () => {
  const errRes = parseTwelveDataTimeSeries({
    status: "error",
    code: 429,
    message: "You have run out of API credits for the current minute."
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.code, 429);

  const okRes = parseTwelveDataTimeSeries(
    {
      meta: { symbol: "EUR/USD", interval: "1min", type: "Physical Currency" },
      values: [
        { datetime: "2026-12-22 10:02:00", open: "1.0852", high: "1.0855", low: "1.0850", close: "1.0854" },
        { datetime: "2026-12-22 10:01:00", open: "1.0850", high: "1.0853", low: "1.0849", close: "1.0852" },
        { datetime: "2026-12-22 10:00:00", open: "1.0848", high: "1.0851", low: "1.0847", close: "1.0850" }
      ]
    },
    { symbol: "EUR/USD", timeframe: "1m" }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.candles.length, 3);
  assert.ok(okRes.candles[0].timestamp < okRes.candles[1].timestamp);
  assert.ok(okRes.candles[1].timestamp < okRes.candles[2].timestamp);
  assert.equal(okRes.candles[0].volume, 0);
  assert.equal(okRes.candles[2].close, 1.0854);
});

test("computeFastScalpingEmas aligns bullish and bearish stacks", () => {
  const rising = Array.from({ length: 60 }, (_, i) => 100 + i * 0.5);
  const bull = computeFastScalpingEmas(rising);
  assert.ok(bull.ema9 > bull.ema21);
  assert.ok(bull.ema21 > bull.ema50);

  const falling = Array.from({ length: 60 }, (_, i) => 150 - i * 0.5);
  const bear = computeFastScalpingEmas(falling);
  assert.ok(bear.ema9 < bear.ema21);
  assert.ok(bear.ema21 < bear.ema50);
});

test("analyzeScalpingSetup produces a valid BUY signal on aligned bullish trend", () => {
  const entry = makeTrendCandles({ count: 70, startPrice: 1.08, step: 0.00035, volatility: 0.0004, intervalMs: 60_000 });
  const setup = makeTrendCandles({ count: 60, startPrice: 1.07, step: 0.0006, volatility: 0.0007, intervalMs: 300_000 });
  const bias = makeTrendCandles({ count: 60, startPrice: 1.06, step: 0.0009, volatility: 0.001, intervalMs: 900_000 });

  const res = analyzeScalpingSetup({
    symbol: "EUR/USD",
    entryTf: "1m",
    setupTf: "5m",
    biasTf: "15m",
    seriesByTf: {
      "1m": { candles: entry, meta: { symbol: "EUR/USD", exchange: "FOREX" } },
      "5m": { candles: setup, meta: { symbol: "EUR/USD", exchange: "FOREX" } },
      "15m": { candles: bias, meta: { symbol: "EUR/USD", exchange: "FOREX" } }
    },
    minRiskReward: 1.5,
    latencyMs: 142,
    creditsUsed: 1,
    cacheHits: ["5m", "15m"]
  });

  assert.equal(res.ok, true);
  assert.equal(res.status.direction, "BUY");
  assert.ok(res.status.signal);
  assert.ok(res.status.signal.stopLoss < res.status.signal.entryPrice);
  assert.ok(res.status.signal.takeProfit1 > res.status.signal.entryPrice);
  assert.ok(res.status.signal.takeProfit2 > res.status.signal.takeProfit1);
  assert.ok(res.status.signal.takeProfit3 > res.status.signal.takeProfit2);
  assert.equal(res.status.multiTimeframe.combination.alignment, "ALIGNED_BULLISH");
  assert.equal(res.latencyMs, 142);
  assert.equal(res.creditsUsed, 1);
  assert.deepEqual(res.cacheHits, ["5m", "15m"]);
});

test("analyzeScalpingSetup produces a valid SELL signal on aligned bearish trend", () => {
  const entry = makeTrendCandles({ count: 70, startPrice: 2680, step: -0.9, volatility: 1.1, intervalMs: 60_000 });
  const setup = makeTrendCandles({ count: 60, startPrice: 2700, step: -1.4, volatility: 1.6, intervalMs: 300_000 });
  const bias = makeTrendCandles({ count: 60, startPrice: 2720, step: -2.0, volatility: 2.2, intervalMs: 900_000 });

  const res = analyzeScalpingSetup({
    symbol: "XAU/USD",
    entryTf: "1m",
    setupTf: "5m",
    biasTf: "15m",
    seriesByTf: {
      "1m": { candles: entry, meta: { symbol: "XAU/USD" } },
      "5m": { candles: setup, meta: { symbol: "XAU/USD" } },
      "15m": { candles: bias, meta: { symbol: "XAU/USD" } }
    },
    minRiskReward: 1.5
  });

  assert.equal(res.ok, true);
  assert.equal(res.status.direction, "SELL");
  assert.ok(res.status.signal);
  assert.ok(res.status.signal.stopLoss > res.status.signal.entryPrice);
  assert.ok(res.status.signal.takeProfit1 < res.status.signal.entryPrice);
  assert.equal(res.status.multiTimeframe.combination.alignment, "ALIGNED_BEARISH");
});

test("analyzeScalpingSetup returns WAIT honestly on flat tape or insufficient candles", () => {
  const tooShort = makeTrendCandles({ count: 8 });
  const shortRes = analyzeScalpingSetup({
    symbol: "EUR/USD",
    entryTf: "1m",
    seriesByTf: { "1m": { candles: tooShort } }
  });
  assert.equal(shortRes.ok, false);

  const flat = makeTrendCandles({ count: 50, startPrice: 1.08, step: 0, volatility: 0.00001 });
  const flatRes = analyzeScalpingSetup({
    symbol: "EUR/USD",
    entryTf: "1m",
    setupTf: "5m",
    biasTf: "15m",
    seriesByTf: { "1m": { candles: flat } }
  });
  assert.equal(flatRes.ok, true);
  assert.equal(flatRes.status.direction, "WAIT");
  assert.equal(flatRes.status.signal, null);
});
