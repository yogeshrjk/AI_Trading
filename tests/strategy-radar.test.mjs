import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeStrategyRadar,
  getClosedCandles,
  getConfirmedStrategyVote
} from "../shared/strategy-radar.mjs";

const METHOD_NAMES = [
  "Price action trend-based", "Candlestick patterns", "QM Buy", "QM Sell", "ICT",
  "Mean reversion", "VWAP", "Head and shoulders", "Turtle Soup", "Breaker block",
  "Order block", "Mitigation block", "Fair value gap", "AMD", "Wyckoff spring",
  "Ross Hook", "ABCD pattern", "Gartley", "MSS", "QM continuation"
];

function risingCandles(count) {
  return Array.from({ length: count }, (_, index) => {
    const open = 100 + index * 0.5;
    return {
      timestamp: index * 60_000,
      open,
      high: open + 0.7,
      low: open - 0.2,
      close: open + 0.5,
      volume: 100 + index
    };
  });
}

test("strategy radar lists every requested method as context-only", () => {
  const radar = analyzeStrategyRadar(risingCandles(40));

  assert.equal(radar.contextOnly, true);
  assert.equal(radar.available, true);
  assert.deepEqual(radar.methods.map((method) => method.name), METHOD_NAMES);
  assert.ok(radar.methods.every((method) =>
    method.contextOnly === true &&
    ["CONFIRMED", "FORMING", "CONTEXT", "NOT_DETECTED", "UNAVAILABLE"].includes(method.status)
  ));
  assert.ok(radar.methods.every((method) => !("signal" in method) && !("eligible" in method)));
});

test("strategy radar reports unavailable evidence when fewer than three candles are supplied", () => {
  const radar = analyzeStrategyRadar(risingCandles(2));

  assert.equal(radar.available, false);
  assert.equal(radar.methods.length, METHOD_NAMES.length);
  assert.ok(radar.methods.every((method) => method.status === "UNAVAILABLE"));
});

test("strategy radar excludes the last candle unless its phase is confirmed completed", () => {
  const candles = risingCandles(4);

  assert.deepEqual(getClosedCandles(candles, "FORMING"), candles.slice(0, -1));
  assert.deepEqual(getClosedCandles(candles, "UNKNOWN"), candles.slice(0, -1));
  assert.deepEqual(getClosedCandles(candles, "COMPLETED"), candles);
});

test("confirmed radar detections form at most one directional strategy vote", () => {
  const methods = [
    { name: "Turtle Soup", status: "CONFIRMED", direction: "BUY", contextOnly: true },
    { name: "Wyckoff spring", status: "CONFIRMED", direction: "BUY", contextOnly: true },
    { name: "QM Sell", status: "FORMING", direction: "SELL", contextOnly: true }
  ];
  const vote = getConfirmedStrategyVote({ methods });

  assert.equal(vote.direction, "BUY");
  assert.equal(vote.methods.length, 2);
  assert.equal(vote.conflicting, false);

  const conflict = getConfirmedStrategyVote({
    methods: [...methods, { name: "MSS", status: "CONFIRMED", direction: "SELL", contextOnly: true }]
  });
  assert.equal(conflict.direction, "NONE");
  assert.equal(conflict.methods.length, 0);
  assert.equal(conflict.conflicting, true);
});

test("strategy radar reports missing volume for VWAP rather than fabricating a value", () => {
  const candles = risingCandles(40).map(({ volume: _volume, ...candle }) => candle);
  const radar = analyzeStrategyRadar(candles);
  const vwap = radar.methods.find((method) => method.name === "VWAP");

  assert.equal(vwap.status, "UNAVAILABLE");
  assert.match(vwap.detail, /volume data is missing/);
});
