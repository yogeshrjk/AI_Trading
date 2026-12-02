// MarketStructureAnalyzer — swing pivots, HH/HL/LH/LL, BOS/CHoCH, liquidity,
// fair value gaps and order blocks derived strictly from captured OHLCV candles.

export const STRUCTURE_MIN_BARS = 12;
export const DEFAULT_SWING_STRENGTH = 2;

const finite = (n) => (Number.isFinite(n) ? n : null);

function round(value) {
  return finite(value) === null ? null : Math.round(value * 1e6) / 1e6;
}

function clusterLevels(points, tolerance) {
  const sorted = points.slice().sort((a, b) => a.price - b.price);
  const clusters = [];
  for (const point of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(point.price - last.price) <= tolerance) {
      const total = last.count + 1;
      last.price = round((last.price * last.count + point.price) / total);
      last.count = total;
      last.indices.push(point.index);
    } else {
      clusters.push({ price: round(point.price), count: 1, indices: [point.index] });
    }
  }
  return clusters;
}

function detectSwingPoints(candles, strength) {
  const highs = [];
  const lows = [];
  for (let i = strength; i < candles.length - strength; i++) {
    const h = candles[i]?.high;
    const l = candles[i]?.low;
    if (!Number.isFinite(h) || !Number.isFinite(l)) continue;
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= strength; j++) {
      if (Number.isFinite(candles[i - j]?.high) && candles[i - j].high >= h) isHigh = false;
      if (Number.isFinite(candles[i + j]?.high) && candles[i + j].high >= h) isHigh = false;
      if (Number.isFinite(candles[i - j]?.low) && candles[i - j].low <= l) isLow = false;
      if (Number.isFinite(candles[i + j]?.low) && candles[i + j].low <= l) isLow = false;
    }
    if (isHigh) highs.push({ index: i, price: h, timestamp: candles[i].timestamp ?? null });
    if (isLow) lows.push({ index: i, price: l, timestamp: candles[i].timestamp ?? null });
  }
  return { highs, lows };
}

function classifyStructure(swings) {
  const counts = { higherHighs: 0, higherLows: 0, lowerHighs: 0, lowerLows: 0 };
  for (let i = 1; i < swings.highs.length; i++) {
    if (swings.highs[i].price > swings.highs[i - 1].price) counts.higherHighs += 1;
    else if (swings.highs[i].price < swings.highs[i - 1].price) counts.lowerHighs += 1;
  }
  for (let i = 1; i < swings.lows.length; i++) {
    if (swings.lows[i].price > swings.lows[i - 1].price) counts.higherLows += 1;
    else if (swings.lows[i].price < swings.lows[i - 1].price) counts.lowerLows += 1;
  }
  const bullish = counts.higherHighs + counts.higherLows;
  const bearish = counts.lowerHighs + counts.lowerLows;
  const structure = bullish >= 2 && bullish > bearish ? "BULLISH"
    : bearish >= 2 && bearish > bullish ? "BEARISH"
      : "NEUTRAL";
  return { ...counts, structure };
}

function detectStructureEvents(candles, swings) {
  const events = [];
  const all = [
    ...swings.highs.map((s) => ({ ...s, kind: "HIGH" })),
    ...swings.lows.map((s) => ({ ...s, kind: "LOW" }))
  ].sort((a, b) => a.index - b.index);

  let trend = "NEUTRAL";
  for (const pivot of all) {
    for (let i = pivot.index + 1; i < candles.length; i++) {
      const close = candles[i]?.close;
      if (!Number.isFinite(close)) continue;
      if (pivot.kind === "HIGH" && close > pivot.price) {
        const type = trend === "BEARISH" ? "CHoCH" : "BOS";
        events.push({ type, direction: "BULLISH", price: round(pivot.price), index: i, timestamp: candles[i]?.timestamp ?? null });
        trend = "BULLISH";
        break;
      }
      if (pivot.kind === "LOW" && close < pivot.price) {
        const type = trend === "BULLISH" ? "CHoCH" : "BOS";
        events.push({ type, direction: "BEARISH", price: round(pivot.price), index: i, timestamp: candles[i]?.timestamp ?? null });
        trend = "BEARISH";
        break;
      }
    }
  }
  const lastTheoretical = all[all.length - 1];
  if (lastTheoretical) {
    const trailing = candles.slice(lastTheoretical.index + 1);
    const closes = trailing.map((c) => c?.close).filter(Number.isFinite);
    if (closes.length) {
      const last = closes[closes.length - 1];
      if (lastTheoretical.kind === "HIGH" && last > lastTheoretical.price) {
        events.push({ type: trend === "BEARISH" ? "CHoCH" : "BOS", direction: "BULLISH", price: round(lastTheoretical.price), index: candles.length - 1, timestamp: candles[candles.length - 1]?.timestamp ?? null, unconfirmed: true });
      } else if (lastTheoretical.kind === "LOW" && last < lastTheoretical.price) {
        events.push({ type: trend === "BULLISH" ? "CHoCH" : "BOS", direction: "BEARISH", price: round(lastTheoretical.price), index: candles.length - 1, timestamp: candles[candles.length - 1]?.timestamp ?? null, unconfirmed: true });
      }
    }
  }
  return events;
}

function detectFairValueGaps(candles) {
  const gaps = [];
  for (let i = 2; i < candles.length; i++) {
    const first = candles[i - 2];
    const current = candles[i];
    if (![first?.high, first?.low, current?.high, current?.low].every(Number.isFinite)) continue;
    let type = null;
    let bottom = null;
    let top = null;
    if (current.low > first.high) { type = "BULLISH"; bottom = first.high; top = current.low; }
    else if (current.high < first.low) { type = "BEARISH"; bottom = current.high; top = first.low; }
    if (!type || top <= bottom) continue;
    let filled = false;
    for (let j = i + 1; j < candles.length; j++) {
      const c = candles[j];
      if (type === "BULLISH" && Number.isFinite(c?.low) && c.low <= bottom) { filled = true; break; }
      if (type === "BEARISH" && Number.isFinite(c?.high) && c.high >= top) { filled = true; break; }
    }
    gaps.push({ type, top: round(top), bottom: round(bottom), startIndex: i - 2, endIndex: i, filled });
  }
  return gaps.slice(-12);
}

function detectOrderBlocks(candles, swings, structure) {
  if (candles.length < STRUCTURE_MIN_BARS) return [];
  const bodies = candles.map((c) => Math.abs((c?.close ?? 0) - (c?.open ?? 0)));
  const avgBody = bodies.reduce((a, b) => a + b, 0) / bodies.length;
  const impulse = Math.max(avgBody * 1.8, 1e-9);
  const blocks = [];
  for (let i = 1; i < candles.length - 1; i++) {
    const c = candles[i];
    const next = candles[i + 1];
    if (![c?.open, c?.close, c?.high, c?.low, next?.close].every(Number.isFinite)) continue;
    const bearish = c.close < c.open;
    const bullish = c.close > c.open;
    const strongUp = next.close - next.open > impulse && next.close > c.high;
    const strongDown = next.open - next.close > impulse && next.close < c.low;
    if (bearish && strongUp) {
      blocks.push({ type: "BULLISH", top: round(c.open), bottom: round(c.low), index: i, timestamp: c.timestamp ?? null, strength: round(next.close - next.open), reason: "bearish candle followed by impulse above its high" });
    } else if (bullish && strongDown) {
      blocks.push({ type: "BEARISH", top: round(c.high), bottom: round(c.open), index: i, timestamp: c.timestamp ?? null, strength: round(next.open - next.close), reason: "bullish candle followed by impulse below its low" });
    }
  }
  const preferred = structure === "BULLISH" ? "BULLISH" : structure === "BEARISH" ? "BEARISH" : null;
  const ranked = blocks.slice().sort((a, b) => {
    const aScore = (preferred && a.type === preferred ? 1 : 0) + Math.min(a.strength || 0, 1e6) / 1e6;
    const bScore = (preferred && b.type === preferred ? 1 : 0) + Math.min(b.strength || 0, 1e6) / 1e6;
    return bScore - aScore;
  });
  return ranked.slice(0, 4).map(({ strength: _strength, ...block }) => block);
}

/**
 * Analyzes market structure from OHLCV candles. Returns `available: false` when
 * there is not enough price history to make evidence-based claims.
 */
export function analyzeMarketStructure(candles, { swingStrength = DEFAULT_SWING_STRENGTH } = {}) {
  const bars = Array.isArray(candles)
    ? candles.filter((c) => [c?.open, c?.high, c?.low, c?.close].every(Number.isFinite))
    : [];
  const empty = {
    available: false,
    reason: "Insufficient OHLCV history for market structure",
    barCount: bars.length,
    structure: "NEUTRAL",
    swingHighs: [],
    swingLows: [],
    higherHighs: 0, higherLows: 0, lowerHighs: 0, lowerLows: 0,
    events: [],
    breakOfStructure: [],
    changeOfCharacter: [],
    equalHighs: [], equalLows: [],
    liquidityPools: [],
    fairValueGaps: [],
    orderBlocks: [],
    supportLevels: [],
    resistanceLevels: [],
    lastPrice: bars.length ? round(bars[bars.length - 1].close) : null
  };
  if (bars.length < STRUCTURE_MIN_BARS) return empty;

  const strength = Math.max(1, Math.min(5, Number(swingStrength) || DEFAULT_SWING_STRENGTH));
  const swings = detectSwingPoints(bars, strength);
  const counts = classifyStructure(swings);
  const events = detectStructureEvents(bars, swings);
  const atrLike = bars.slice(-14).reduce((sum, c) => sum + (c.high - c.low), 0) / Math.min(14, bars.length);
  const tolerance = Math.max((atrLike || bars[bars.length - 1].close * 0.001) * 0.12, bars[bars.length - 1].close * 0.0002);
  const equalHighs = clusterLevels(swings.highs, tolerance).filter((c) => c.count >= 2);
  const equalLows = clusterLevels(swings.lows, tolerance).filter((c) => c.count >= 2);
  const lastPrice = bars[bars.length - 1].close;

  const liquidityPools = [
    ...equalHighs.map((c) => ({ type: "SELL_SIDE", price: c.price, strength: c.count, source: "equal highs" })),
    ...equalLows.map((c) => ({ type: "BUY_SIDE", price: c.price, strength: c.count, source: "equal lows" }))
  ];

  const supportLevels = clusterLevels(
    [...swings.lows, ...equalLows.map((c) => ({ price: c.price, index: c.indices[0] }))]
      .filter((p) => p.price <= lastPrice * 1.001),
    tolerance
  ).slice(-5).map((c) => c.price);
  const resistanceLevels = clusterLevels(
    [...swings.highs, ...equalHighs.map((c) => ({ price: c.price, index: c.indices[0] }))]
      .filter((p) => p.price >= lastPrice * 0.999),
    tolerance
  ).slice(0, 5).map((c) => c.price);

  return {
    available: true,
    reason: null,
    barCount: bars.length,
    structure: counts.structure,
    swingHighs: swings.highs.slice(-8).map((s) => ({ index: s.index, price: round(s.price), timestamp: s.timestamp })),
    swingLows: swings.lows.slice(-8).map((s) => ({ index: s.index, price: round(s.price), timestamp: s.timestamp })),
    higherHighs: counts.higherHighs,
    higherLows: counts.higherLows,
    lowerHighs: counts.lowerHighs,
    lowerLows: counts.lowerLows,
    events: events.slice(-8),
    breakOfStructure: events.filter((e) => e.type === "BOS").slice(-4),
    changeOfCharacter: events.filter((e) => e.type === "CHoCH").slice(-4),
    equalHighs,
    equalLows,
    liquidityPools,
    fairValueGaps: detectFairValueGaps(bars),
    orderBlocks: detectOrderBlocks(bars, swings, counts.structure),
    supportLevels,
    resistanceLevels,
    lastPrice: round(lastPrice)
  };
}

const BULLISH_PATTERNS = new Set(["hammer", "inverted hammer", "bullish engulfing", "bullish pin bar", "marubozu bullish"]);
const BEARISH_PATTERNS = new Set(["shooting star", "hanging man", "bearish engulfing", "bearish pin bar", "marubozu bearish"]);

/** Detects the most recent candlestick pattern from captured OHLCV. */
export function detectCandlestickPattern(candles) {
  const bars = Array.isArray(candles) ? candles.filter((c) => [c?.open, c?.high, c?.low, c?.close].every(Number.isFinite)) : [];
  const unavailable = { name: "none", bias: "NONE", strength: 0, description: "Insufficient candle data" };
  if (!bars.length) return unavailable;
  const c = bars[bars.length - 1];
  const range = c.high - c.low;
  if (range <= 0) return unavailable;
  const body = Math.abs(c.close - c.open);
  const upper = c.high - Math.max(c.open, c.close);
  const lower = Math.min(c.open, c.close) - c.low;
  const bodyRatio = body / range;
  const isBull = c.close > c.open;
  const isBear = c.close < c.open;

  let name = "none";
  let strength = 0;
  if (bodyRatio <= 0.1) { name = "doji"; strength = 3; }
  else if (isBull && lower >= body * 2 && lower >= upper * 2 && bodyRatio <= 0.45) { name = "hammer"; strength = 6; }
  else if (isBear && lower >= body * 2 && lower >= upper * 2 && bodyRatio <= 0.45) { name = "hanging man"; strength = 5; }
  else if (isBull && upper >= body * 2 && upper >= lower * 2 && bodyRatio <= 0.45) { name = "inverted hammer"; strength = 5; }
  else if (isBear && upper >= body * 2 && upper >= lower * 2 && bodyRatio <= 0.45) { name = "shooting star"; strength = 6; }
  else if (bodyRatio >= 0.9) { name = isBull ? "marubozu bullish" : "marubozu bearish"; strength = 5; }
  else if (isBull && lower >= body && upper <= body * 0.5) { name = "bullish pin bar"; strength = 4; }
  else if (isBear && upper >= body && lower <= body * 0.5) { name = "bearish pin bar"; strength = 4; }

  if (bars.length >= 2) {
    const p = bars[bars.length - 2];
    const prevBull = p.close > p.open;
    const prevBear = p.close < p.open;
    const prevBody = Math.abs(p.close - p.open);
    const bullishEngulf = prevBear && isBull && body > prevBody && c.close >= p.open && c.open <= p.close;
    const bearishEngulf = prevBull && isBear && body > prevBody && c.open >= p.close && c.close <= p.open;
    if (bullishEngulf) { name = "bullish engulfing"; strength = 7; }
    else if (bearishEngulf) { name = "bearish engulfing"; strength = 7; }
    else if (c.high < p.high && c.low > p.low) { name = "inside bar"; strength = 3; }
    else if (c.high > p.high && c.low < p.low) { name = "outside bar"; strength = 3; }
  }

  const bias = BULLISH_PATTERNS.has(name) ? "BULLISH"
    : BEARISH_PATTERNS.has(name) ? "BEARISH"
      : "NEUTRAL";
  return { name, bias, strength, description: `${name} on last candle` };
}
