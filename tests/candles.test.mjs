import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCandle,
  extractCandlesFromSeriesBars,
  upsertCandles,
  CandleSeriesStore,
  computeCandleIndicators
} from "../shared/candles.mjs";
import { decodeTradingViewPacket } from "../shared/quote-decoder.mjs";

test("1. normalizeCandle produces exact { timestamp, open, high, low, close, volume } and validates inputs", () => {
  const fromTvBar = normalizeCandle({
    i: 299,
    v: [1792222500, 103.40, 103.52, 103.38, 103.49, 85]
  });
  assert.deepEqual(fromTvBar, {
    timestamp: 1792222500,
    open: 103.40,
    high: 103.52,
    low: 103.38,
    close: 103.49,
    volume: 85
  });

  // Forex spot without volume field vs zero volume
  assert.deepEqual(normalizeCandle({ v: [1792222560, 1.085, 1.086, 1.084, 1.0855] }), {
    timestamp: 1792222560,
    open: 1.085,
    high: 1.086,
    low: 1.084,
    close: 1.0855,
    volume: null
  });
  assert.equal(normalizeCandle({ v: [1792222560, 1.085, 1.086, 1.084, 1.0855, 0] }).volume, 0);

  // Reject TradingView missing sentinels and malformed rows
  assert.equal(normalizeCandle({ v: [1792222560, 1e100, 103.5, 103.1, 103.4, 10] }), null);
  assert.equal(normalizeCandle({ v: [1792222560, 103.2, 103.1, 103.4, 103.3, 10] }), null); // high < low
  assert.equal(normalizeCandle({ v: [1792222560, 54.2] }), null); // indicator array < 5 fields
});

test("2. upsertCandles merges historical batches sorted ascending and updates forming live candles in-place", () => {
  const hist = extractCandlesFromSeriesBars([
    { i: 2, v: [1792222620, 103.20, 103.35, 103.15, 103.30, 50] },
    { i: 0, v: [1792222500, 103.00, 103.12, 102.98, 103.10, 40] },
    { i: 1, v: [1792222560, 103.10, 103.24, 103.05, 103.20, 45] }
  ]);
  assert.deepEqual(hist.map((c) => c.timestamp), [1792222500, 1792222560, 1792222620]);

  // Live du update mutates the current forming tail candle (same timestamp)
  const tick1 = upsertCandles(hist, [
    { timestamp: 1792222620, open: 103.20, high: 103.42, low: 103.15, close: 103.40, volume: 68 }
  ]);
  assert.equal(tick1.candles.length, 3);
  assert.equal(tick1.updatedCount, 1);
  assert.equal(tick1.candles[2].close, 103.40);
  assert.equal(tick1.candles[2].volume, 68);

  // Next candle opens and respects maxCandles cap
  const tick2 = upsertCandles(tick1.candles, [
    { timestamp: 1792222680, open: 103.40, high: 103.48, low: 103.39, close: 103.46, volume: 22 }
  ], 3);
  assert.equal(tick2.candles.length, 3);
  assert.equal(tick2.candles[0].timestamp, 1792222560);
  assert.equal(tick2.candles[2].timestamp, 1792222680);
});

test("3. CandleSeriesStore isolates candles by symbol, exchange, and timeframe", () => {
  const store = new CandleSeriesStore({ maxCandles: 100 });
  store.ingestSeries({
    symbol: "NSE:RELIANCE",
    exchange: "NSE",
    timeframe: "15m",
    mode: "snapshot",
    candles: [
      { timestamp: 1792200000, open: 2500, high: 2510, low: 2495, close: 2508, volume: 1000 }
    ]
  });
  store.ingestSeries({
    symbol: "BSE:RELIANCE",
    exchange: "BSE",
    timeframe: "15m",
    mode: "snapshot",
    candles: [
      { timestamp: 1792200000, open: 2501, high: 2512, low: 2497, close: 2509, volume: 300 }
    ]
  });
  store.ingestSeries({
    symbol: "OANDA:AUDJPY",
    exchange: "OANDA",
    timeframe: "1h",
    mode: "snapshot",
    candles: [
      { timestamp: 1792200000, open: 103.10, high: 103.50, low: 103.00, close: 103.40, volume: 90 }
    ]
  });

  assert.equal(store.getCandles("NSE:RELIANCE", "15m")[0].close, 2508);
  assert.equal(store.getCandles("BSE:RELIANCE", "15m")[0].close, 2509);
  assert.equal(store.getCandles("AUD/JPY", "1h")[0].close, 103.40);
  assert.deepEqual(store.getCandles("AUD/JPY", "15m"), []);
});

test("4. decodeTradingViewPacket parses ~m~ historical timescale_update and live du OHLCV batches", () => {
  const res = JSON.stringify({ m: "resolve_symbol", p: ["cs_1", "sds_sym_1", "={\"symbol\":\"OANDA:AUDJPY\"}"] });
  const cs = JSON.stringify({ m: "create_series", p: ["cs_1", "sds_1", "s1", "sds_sym_1", "15", 300] });
  const tsUpdate = JSON.stringify({
    m: "timescale_update",
    p: ["cs_1", {
      sds_1: {
        s: [
          { i: 0, v: [1792222440, 103.10, 103.25, 103.05, 103.20, 120] },
          { i: 1, v: [1792222500, 103.20, 103.32, 103.18, 103.30, 95] }
        ]
      }
    }]
  });
  const duUpdate = JSON.stringify({
    m: "du",
    p: ["cs_1", {
      sds_1: {
        s: [
          { i: 1, v: [1792222500, 103.20, 103.41, 103.18, 103.39, 140] }
        ]
      }
    }]
  });

  const packet = [res, cs, tsUpdate, duUpdate]
    .map((m) => `~m~${m.length}~m~${m}`)
    .join("");
  const decoded = decodeTradingViewPacket(packet);

  assert.equal(decoded.symbolResolutions[0].symbol, "OANDA:AUDJPY");
  assert.equal(decoded.seriesBindings[0].seriesId, "sds_1");
  assert.equal(decoded.seriesBindings[0].timeframe, "15");
  assert.equal(decoded.candleBatches.length, 2);
  assert.equal(decoded.candleBatches[0].messageType, "timescale_update");
  assert.equal(decoded.candleBatches[0].candles.length, 2);
  assert.equal(decoded.candleBatches[1].messageType, "du");
  assert.deepEqual(decoded.candleBatches[1].candles[0], {
    timestamp: 1792222500,
    open: 103.20,
    high: 103.41,
    low: 103.18,
    close: 103.39,
    volume: 140
  });
});

test("5. computeCandleIndicators tracks IDLE, LOADING, and READY indicator computation separately", () => {
  assert.equal(computeCandleIndicators([]).loadState, "IDLE");
  const fewBars = Array.from({ length: 8 }, (_, i) => ({
    timestamp: 1000 + i * 900, open: 100, high: 101, low: 99, close: 100.5, volume: 10
  }));
  const loadingRes = computeCandleIndicators(fewBars);
  assert.equal(loadingRes.loadState, "LOADING");
  assert.equal(loadingRes.bias, "LOADING");

  const downBars = Array.from({ length: 30 }, (_, i) => {
    const bounce = i % 2 === 1 ? 0.55 : 0;
    const base = 120 - i * 0.15 + bounce;
    return {
      timestamp: 1000 + i * 900,
      open: base + 0.2,
      high: base + 0.5,
      low: base - 0.3,
      close: base,
      volume: 50
    };
  });
  const readyRes = computeCandleIndicators(downBars);
  assert.equal(readyRes.loadState, "READY");
  assert.ok(Number.isFinite(readyRes.ema20));
  assert.ok(Number.isFinite(readyRes.rsi14) && readyRes.rsi14 > 22 && readyRes.rsi14 < 50);
  assert.equal(readyRes.bias, "CONFIRMED_SELL");
});
