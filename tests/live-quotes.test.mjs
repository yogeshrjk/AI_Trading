import test from "node:test";
import assert from "node:assert/strict";
import {
  splitTradingViewFrames,
  decodeTradingViewPacket,
  decodeQuotePacket,
  matchInstrument,
  normalizeInstrument,
  parseSymbolParts,
  inferInstrumentProfile,
  DEFAULT_STALE_THRESHOLD_MS
} from "../shared/quote-decoder.mjs";

test("1. TradingView ~m~ framed WebSocket packets split and skip heartbeats", () => {
  const p1 = JSON.stringify({ m: "qsd", p: ["qs_1", { n: "OANDA:AUDJPY", s: "ok", v: { lp: 103.452, lp_time: 1792222504 } }] });
  const hb = "~h~12";
  const p2 = JSON.stringify({ m: "create_series", p: ["cs_1", "s1", "s1", "sds_sym_1", "15"] });
  const framed = `~m~${p1.length}~m~${p1}~m~${hb.length}~m~${hb}~m~${p2.length}~m~${p2}`;

  const frames = splitTradingViewFrames(framed);
  assert.equal(frames.length, 2);

  const decoded = decodeTradingViewPacket(framed, 2_000_000);
  assert.equal(decoded.quotes.length, 1);
  assert.equal(decoded.quotes[0].instrument, "OANDA:AUDJPY");
  assert.equal(decoded.quotes[0].exchange, "OANDA");
  assert.equal(decoded.quotes[0].ticker, "AUDJPY");
  assert.equal(decoded.quotes[0].price, 103.452);
  assert.equal(decoded.timeframe, "15");
});

test("2. TradingView symbol_resolved metadata extracts exchange, currency, type, and tick precision", () => {
  const symMsg = JSON.stringify({
    m: "symbol_resolved",
    p: ["cs_1", "sds_sym_1", {
      pro_name: "NSE:RELIANCE",
      exchange: "NSE",
      description: "Reliance Industries Ltd",
      type: "stock",
      currency_code: "INR",
      pricescale: 100,
      minmov: 5
    }]
  });
  const framed = `~m~${symMsg.length}~m~${symMsg}`;
  const decoded = decodeTradingViewPacket(framed);
  assert.equal(decoded.metadata.length, 1);
  assert.equal(decoded.metadata[0].symbol, "NSE:RELIANCE");
  assert.equal(decoded.metadata[0].exchange, "NSE");
  assert.equal(decoded.metadata[0].currencyCode, "INR");
  assert.equal(decoded.metadata[0].tvType, "stock");

  const profile = inferInstrumentProfile(decoded.metadata[0]);
  assert.equal(profile.assetClass, "INDIAN_STOCK");
  assert.equal(profile.quoteCurrency, "INR");
  assert.equal(profile.tickSize, 0.05);
  assert.equal(profile.wholeUnitsOnly, true);
});

test("3. Malformed or invalid payloads are safely rejected without crashing", () => {
  assert.deepEqual(decodeQuotePacket(null), []);
  assert.deepEqual(decodeQuotePacket(""), []);
  assert.deepEqual(decodeQuotePacket(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), []);
  assert.deepEqual(decodeQuotePacket("~m~999~m~{broken"), []);
  assert.deepEqual(decodeQuotePacket(JSON.stringify({ m: "qsd", p: ["qs_1", { n: "AUDJPY", s: "ok", v: { lp: -5 } }] })), []);
});

test("4. Symbol matching supports TradingView formats and strictly isolates exchanges", () => {
  assert.equal(matchInstrument("AUD/JPY", "OANDA:AUDJPY"), true);
  assert.equal(matchInstrument("FX:AUDJPY", "AUD/JPY"), true);
  assert.equal(matchInstrument("RELIANCE", "NSE:RELIANCE"), true);
  assert.equal(matchInstrument("NSE:RELIANCE", "BSE:RELIANCE"), false);
  assert.equal(matchInstrument("BTC/USDT", "BINANCE:BTCUSDT"), true);
  assert.equal(matchInstrument("XAU/USD", "GOLD"), true);
  assert.equal(matchInstrument("AUD/JPY", "EUR/USD"), false);

  const parts = parseSymbolParts("NSE:RELIANCE");
  assert.equal(parts.exchange, "NSE");
  assert.equal(parts.ticker, "RELIANCE");
  assert.equal(normalizeInstrument("AUD/JPY"), "AUDJPY");
});

test("5. Asset profile classifier detects Indian stocks, Forex, Crypto, Commodities, and Indices", () => {
  assert.equal(inferInstrumentProfile({ symbol: "NSE:TCS" }).assetClass, "INDIAN_STOCK");
  assert.equal(inferInstrumentProfile({ symbol: "TCS.NS" }).assetClass, "INDIAN_STOCK");
  assert.equal(inferInstrumentProfile({ symbol: "OANDA:EURUSD" }).assetClass, "FOREX");
  assert.equal(inferInstrumentProfile({ symbol: "BINANCE:ETHUSDT" }).assetClass, "CRYPTO");
  assert.equal(inferInstrumentProfile({ symbol: "COMEX:GC1!" }).assetClass, "COMMODITY");
  assert.equal(inferInstrumentProfile({ symbol: "NSE:NIFTY" }).assetClass, "INDEX");
  assert.equal(inferInstrumentProfile({ symbol: "NASDAQ:AAPL" }).assetClass, "STOCK");
  assert.ok(DEFAULT_STALE_THRESHOLD_MS > 0);
});

test("6. TradingView du and timescale_update packets extract close prices from bar arrays", () => {
  const symMsg = JSON.stringify({
    m: "symbol_resolved",
    p: ["cs_1", "sds_sym_1", { pro_name: "OANDA:AUDJPY", exchange: "OANDA", type: "forex" }]
  });
  const duMsg = JSON.stringify({
    m: "du",
    p: ["cs_1", {
      sds_1: {
        s: [
          { i: 0, v: [1792222440, 103.10, 103.30, 103.05, 103.22, 120] },
          { i: 1, v: [1792222500, 103.22, 103.50, 103.20, 103.48, 85] }
        ]
      }
    }]
  });
  const framed = `~m~${symMsg.length}~m~${symMsg}~m~${duMsg.length}~m~${duMsg}`;
  const decoded = decodeTradingViewPacket(framed, 2_000_000);
  assert.equal(decoded.metadata[0].symbolId, "sds_sym_1");
  assert.equal(decoded.barUpdates.length, 1);
  assert.equal(decoded.barUpdates[0].seriesId, "sds_1");
  assert.equal(decoded.barUpdates[0].close, 103.48);
});
