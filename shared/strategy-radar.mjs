import { analyzeMarketStructure, detectCandlestickPattern } from "./market-structure.mjs";
import {
  analyzeTimeframe,
  calculateVwap
} from "./technical-analysis.mjs";

const DIRECTIONS = new Set(["BUY", "SELL"]);
const r6 = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);

export function getClosedCandles(candles, candlePhase = "UNKNOWN") {
  if (!Array.isArray(candles)) return [];
  return candlePhase === "COMPLETED" ? candles : candles.slice(0, -1);
}

export function getConfirmedStrategyVote(radar) {
  const confirmed = Array.isArray(radar?.methods)
    ? radar.methods.filter((method) =>
        method.contextOnly === true &&
        method.status === "CONFIRMED" &&
        DIRECTIONS.has(method.direction)
      )
    : [];
  const directions = new Set(confirmed.map((method) => method.direction));
  if (directions.size !== 1) {
    return { direction: "NONE", methods: [], conflicting: directions.size > 1 };
  }
  const direction = directions.values().next().value;
  return {
    direction,
    methods: confirmed.filter((method) => method.direction === direction),
    conflicting: false
  };
}

function row(name, status, direction, detail) {
  return {
    name,
    status,
    direction: DIRECTIONS.has(direction) ? direction : "NONE",
    detail,
    contextOnly: true
  };
}

function unavailable(name, reason = "Not enough closed candles") {
  return row(name, "UNAVAILABLE", "NONE", reason);
}

function lastBars(candles, count) {
  return candles.slice(-count);
}

function isDirectional(value) {
  return DIRECTIONS.has(value);
}

function getZigzagPivots(structure) {
  const points = [
    ...(structure?.swingHighs || []).map((p) => ({ ...p, kind: "HIGH" })),
    ...(structure?.swingLows || []).map((p) => ({ ...p, kind: "LOW" }))
  ].sort((a, b) => a.index - b.index);
  const pivots = [];
  for (const point of points) {
    const previous = pivots.at(-1);
    if (previous?.index === point.index) continue;
    if (previous?.kind === point.kind) {
      const moreExtreme = point.kind === "HIGH"
        ? point.price > previous.price
        : point.price < previous.price;
      if (moreExtreme) pivots[pivots.length - 1] = point;
    } else {
      pivots.push(point);
    }
  }
  return pivots;
}

function within(value, target, tolerance) {
  return Number.isFinite(value) && Number.isFinite(target) &&
    Math.abs(value - target) <= tolerance;
}

function findHeadAndShoulders(structure, bars, atr) {
  const tolerance = Math.max((atr || bars.at(-1)?.close * 0.002) * 0.35, bars.at(-1)?.close * 0.0005 || 0);
  const highs = structure.swingHighs || [];
  const lows = structure.swingLows || [];
  for (let i = highs.length - 3; i >= 0; i--) {
    const [left, head, right] = highs.slice(i, i + 3);
    if (!left || !head || !right || head.price <= left.price || head.price <= right.price ||
        !within(left.price, right.price, tolerance)) continue;
    const neckLeft = lows.filter((p) => p.index > left.index && p.index < head.index).at(-1);
    const neckRight = lows.find((p) => p.index > head.index && p.index < right.index);
    if (!neckLeft || !neckRight) continue;
    const neckline = (neckLeft.price + neckRight.price) / 2;
    const confirmed = bars.at(-1).close < neckline;
    return {
      status: confirmed ? "CONFIRMED" : "FORMING",
      direction: "SELL",
      detail: confirmed
        ? `Three swing highs formed a head-and-shoulders shape and price closed below its neckline (${r6(neckline)}).`
        : `Head-and-shoulders shape is forming; neckline ${r6(neckline)} has not been closed below.`
    };
  }
  for (let i = lows.length - 3; i >= 0; i--) {
    const [left, head, right] = lows.slice(i, i + 3);
    if (!left || !head || !right || head.price >= left.price || head.price >= right.price ||
        !within(left.price, right.price, tolerance)) continue;
    const neckLeft = highs.filter((p) => p.index > left.index && p.index < head.index).at(-1);
    const neckRight = highs.find((p) => p.index > head.index && p.index < right.index);
    if (!neckLeft || !neckRight) continue;
    const neckline = (neckLeft.price + neckRight.price) / 2;
    const confirmed = bars.at(-1).close > neckline;
    return {
      status: confirmed ? "CONFIRMED" : "FORMING",
      direction: "BUY",
      detail: confirmed
        ? `Inverse head-and-shoulders shape formed and price closed above its neckline (${r6(neckline)}).`
        : `Inverse head-and-shoulders shape is forming; neckline ${r6(neckline)} has not been closed above.`
    };
  }
  return null;
}

function findSweepReclaim(bars, structure, lookback = 20) {
  if (bars.length < 3) return null;
  const last = bars.at(-1);
  const lastIndex = bars.length - 1;
  const recentLow = (structure.swingLows || [])
    .filter((p) => p.index < lastIndex - 1 && lastIndex - p.index <= lookback)
    .at(-1);
  const recentHigh = (structure.swingHighs || [])
    .filter((p) => p.index < lastIndex - 1 && lastIndex - p.index <= lookback)
    .at(-1);
  if (recentLow && last.low < recentLow.price && last.close > recentLow.price) {
    return { direction: "BUY", level: recentLow.price, detail: `Swept swing low ${r6(recentLow.price)} and closed back above it.` };
  }
  if (recentHigh && last.high > recentHigh.price && last.close < recentHigh.price) {
    return { direction: "SELL", level: recentHigh.price, detail: `Swept swing high ${r6(recentHigh.price)} and closed back below it.` };
  }
  return null;
}

function findQuasimodo(structure, bars, atr, direction) {
  const pivots = getZigzagPivots(structure);
  const tolerance = Math.max((atr || bars.at(-1)?.close * 0.002) * 0.25, bars.at(-1)?.close * 0.0004 || 0);
  for (let i = pivots.length - 3; i >= 0; i--) {
    const [a, b, c] = pivots.slice(i, i + 3);
    const bearishShape = a.kind === "HIGH" && b.kind === "LOW" && c.kind === "HIGH" && c.price > a.price;
    const bullishShape = a.kind === "LOW" && b.kind === "HIGH" && c.kind === "LOW" && c.price < a.price;
    if ((direction === "SELL" && !bearishShape) || (direction === "BUY" && !bullishShape)) continue;
    const level = b.price;
    const broke = direction === "SELL"
      ? bars.slice(c.index + 1).some((bar) => bar.close < level)
      : bars.slice(c.index + 1).some((bar) => bar.close > level);
    if (!broke) continue;
    const last = bars.at(-1);
    const retested = last.high >= level - tolerance && last.low <= level + tolerance;
    const held = direction === "SELL" ? last.close < level : last.close > level;
    return {
      status: retested && held ? "CONFIRMED" : "FORMING",
      direction,
      detail: retested && held
        ? `Quasimodo structure broke and retested level ${r6(level)} with a ${direction.toLowerCase()} close.`
        : `Quasimodo structure broke ${r6(level)}; waiting for a confirming retest.`
    };
  }
  return null;
}

function findContinuation(structure, bars, atr) {
  const event = (structure.events || []).filter((e) => e.type === "BOS" && !e.unconfirmed).at(-1);
  if (!event) return null;
  const tolerance = Math.max((atr || bars.at(-1)?.close * 0.002) * 0.3, bars.at(-1)?.close * 0.0005 || 0);
  const last = bars.at(-1);
  const direction = event.direction === "BULLISH" ? "BUY" : "SELL";
  const touched = last.low <= event.price + tolerance && last.high >= event.price - tolerance;
  const held = direction === "BUY" ? last.close > event.price : last.close < event.price;
  return {
    status: touched && held ? "CONFIRMED" : "FORMING",
    direction,
    detail: touched && held
      ? `${direction} structure break at ${r6(event.price)} was retested and held.`
      : `${direction} structure break at ${r6(event.price)} is present; waiting for a retest and hold.`
  };
}

function findAbcd(pivots) {
  if (pivots.length < 4) return null;
  const [a, b, c, d] = pivots.slice(-4);
  if (new Set([a.kind, b.kind, c.kind, d.kind]).size < 2 ||
      a.kind === b.kind || b.kind === c.kind || c.kind === d.kind) return null;
  const ab = Math.abs(b.price - a.price);
  const bc = Math.abs(c.price - b.price);
  const cd = Math.abs(d.price - c.price);
  if (!ab || !bc || !cd) return null;
  const retracement = bc / ab;
  const projection = cd / ab;
  if (retracement < 0.382 || retracement > 0.886 || projection < 0.85 || projection > 1.15) return null;
  const direction = d.kind === "LOW" ? "BUY" : "SELL";
  return {
    status: "CONFIRMED",
    direction,
    detail: `Alternating ABCD swings completed; BC retracement ${(retracement * 100).toFixed(0)}%, CD/AB ${(projection * 100).toFixed(0)}%.`
  };
}

function findGartley(pivots) {
  if (pivots.length < 5) return null;
  const [x, a, b, c, d] = pivots.slice(-5);
  if ([x, a, b, c, d].some((point, i, points) => i > 0 && point.kind === points[i - 1].kind)) return null;
  const xa = Math.abs(a.price - x.price);
  const ab = Math.abs(b.price - a.price);
  const bc = Math.abs(c.price - b.price);
  const cd = Math.abs(d.price - c.price);
  if (![xa, ab, bc, cd].every((v) => v > 0)) return null;

  const abXa = ab / xa;
  const bcAb = bc / ab;
  const dXa = Math.abs(a.price - d.price) / xa;
  const cdBc = cd / bc;
  const ratiosMatch = within(abXa, 0.618, 0.10) &&
    bcAb >= 0.382 && bcAb <= 0.886 &&
    within(dXa, 0.786, 0.12) &&
    cdBc >= 1.15 && cdBc <= 1.75;
  if (!ratiosMatch) return null;

  return {
    status: "CONFIRMED",
    direction: d.kind === "LOW" ? "BUY" : "SELL",
    detail: `Completed XABCD swings meet the configured Gartley ratio bands (AB/XA ${(abXa * 100).toFixed(0)}%, D/XA ${(dXa * 100).toFixed(0)}%).`
  };
}

function findAmd(bars, atr) {
  if (bars.length < 25) return null;
  const rangeBars = bars.slice(-25, -5);
  const actionBars = bars.slice(-5);
  const rangeHigh = Math.max(...rangeBars.map((bar) => bar.high));
  const rangeLow = Math.min(...rangeBars.map((bar) => bar.low));
  const rangeSize = rangeHigh - rangeLow;
  if (!(rangeSize > 0) || (atr && rangeSize > atr * 8)) return null;
  const sweptLow = actionBars.some((bar) => bar.low < rangeLow && bar.close > rangeLow);
  const sweptHigh = actionBars.some((bar) => bar.high > rangeHigh && bar.close < rangeHigh);
  const last = bars.at(-1);
  if (sweptLow && last.close > rangeHigh) {
    return { status: "CONFIRMED", direction: "BUY", detail: "Range formed, downside liquidity was reclaimed, then price closed above the range." };
  }
  if (sweptHigh && last.close < rangeLow) {
    return { status: "CONFIRMED", direction: "SELL", detail: "Range formed, upside liquidity was reclaimed, then price closed below the range." };
  }
  if (sweptLow || sweptHigh) {
    return { status: "FORMING", direction: sweptLow ? "BUY" : "SELL", detail: "A range-side manipulation/reclaim is present; opposing-range distribution is not confirmed." };
  }
  return null;
}

function findMitigationOrBreaker(structure, bars, atr) {
  const blocks = structure.orderBlocks || [];
  const last = bars.at(-1);
  const tolerance = Math.max((atr || last.close * 0.002) * 0.2, last.close * 0.0003);
  let mitigation = null;
  let breaker = null;
  for (const block of blocks) {
    const top = Math.max(block.top, block.bottom);
    const bottom = Math.min(block.top, block.bottom);
    const later = bars.slice(block.index + 1, -1);
    const touched = last.low <= top + tolerance && last.high >= bottom - tolerance;
    const bullish = block.type === "BULLISH";
    const rejected = bullish ? last.close > last.open : last.close < last.open;
    if (!mitigation && touched && rejected && (bullish ? last.close >= bottom : last.close <= top)) {
      mitigation = { direction: bullish ? "BUY" : "SELL", level: bottom };
    }
    const broken = later.some((bar) => bullish ? bar.close < bottom : bar.close > top);
    if (!breaker && broken && touched) {
      const direction = bullish ? "SELL" : "BUY";
      const held = direction === "SELL" ? last.close < bottom : last.close > top;
      if (held) breaker = { direction, level: bullish ? bottom : top };
    }
  }
  return { mitigation, breaker };
}

function findFvgContext(smc, structure, bars, atr) {
  const gaps = smc?.zones?.fairValueGaps || structure.fairValueGaps || [];
  const open = gaps.filter((gap) => !gap.filled).at(-1);
  if (!open) return null;
  const last = bars.at(-1);
  const touched = last.low <= open.top && last.high >= open.bottom;
  const direction = open.type === "BULLISH" ? "BUY" : "SELL";
  if (touched) {
    const held = direction === "BUY" ? last.close >= open.bottom : last.close <= open.top;
    return {
      status: held ? "CONFIRMED" : "FORMING",
      direction,
      detail: held
        ? `${open.type.toLowerCase()} fair-value gap was retested and held.`
        : `${open.type.toLowerCase()} fair-value gap is being tested; no directional hold yet.`
    };
  }
  const distance = last.close > open.top ? last.close - open.top : open.bottom - last.close;
  return {
    status: atr && distance <= atr ? "CONTEXT" : "FORMING",
    direction,
    detail: `${open.type.toLowerCase()} unfilled fair-value gap remains at ${r6(open.bottom)}-${r6(open.top)}.`
  };
}

function findIctContext(smc, structure) {
  const sweep = smc?.sweeps?.lastSweep;
  const shifts = structure.marketStructureShifts || [];
  const shift = shifts.filter((event) => !sweep || event.index >= sweep.index).at(-1);
  const gap = (smc?.zones?.fairValueGaps || structure.fairValueGaps || [])
    .filter((item) => !item.filled).at(-1);
  const direction = sweep?.type === "BULLISH_SWEEP" ? "BUY"
    : sweep?.type === "BEARISH_SWEEP" ? "SELL"
      : shift?.direction === "BULLISH" ? "BUY"
        : shift?.direction === "BEARISH" ? "SELL"
          : "NONE";
  if (!sweep && !shift && !gap) return null;
  const alignedShift = Boolean(shift && direction === (shift.direction === "BULLISH" ? "BUY" : "SELL"));
  const alignedGap = Boolean(gap && direction === (gap.type === "BULLISH" ? "BUY" : "SELL"));
  const complete = Boolean(sweep && alignedShift && alignedGap);
  return {
    status: complete ? "CONFIRMED" : "FORMING",
    direction,
    detail: `ICT-style context: ${sweep ? "liquidity sweep" : "no sweep"}, ${alignedShift ? "aligned MSS" : "no aligned MSS"}, ${alignedGap ? "unfilled aligned FVG" : "no aligned unfilled FVG"}.`
  };
}

function findMss(structure) {
  const event = (structure.marketStructureShifts || []).at(-1);
  if (!event) return null;
  return {
    status: "CONFIRMED",
    direction: event.direction === "BULLISH" ? "BUY" : "SELL",
    detail: `${event.direction} market structure shift with displacement was confirmed.`
  };
}

export function analyzeStrategyRadar(candles, { smc = null } = {}) {
  const bars = Array.isArray(candles)
    ? candles.filter((bar) => [bar?.open, bar?.high, bar?.low, bar?.close].every(Number.isFinite))
    : [];
  const methods = [];
  if (bars.length < 3) {
    return {
      contextOnly: true,
      available: false,
      reason: "At least 3 closed candles are required.",
      methods: [
        "Price action trend-based", "Candlestick patterns", "QM Buy", "QM Sell", "ICT",
        "Mean reversion", "VWAP", "Head and shoulders", "Turtle Soup", "Breaker block",
        "Order block", "Mitigation block", "Fair value gap", "AMD", "Wyckoff spring",
        "Ross Hook", "ABCD pattern", "Gartley", "MSS", "QM continuation"
      ].map((name) => unavailable(name, "Waiting for closed candle data"))
    };
  }

  const structure = analyzeMarketStructure(bars);
  const technical = analyzeTimeframe(bars);
  const atr = technical.indicators?.atr14;
  const candlePattern = detectCandlestickPattern(bars);
  const pivots = getZigzagPivots(structure);

  const trendDirection = structure.structure === "BULLISH" ? "BUY"
    : structure.structure === "BEARISH" ? "SELL" : "NONE";
  methods.push(row(
    "Price action trend-based",
    isDirectional(trendDirection) ? "CONTEXT" : structure.available ? "NOT_DETECTED" : "UNAVAILABLE",
    trendDirection,
    structure.available
      ? `${structure.structure} swing structure (${structure.higherHighs} HH, ${structure.higherLows} HL, ${structure.lowerHighs} LH, ${structure.lowerLows} LL).`
      : structure.reason
  ));

  methods.push(row(
    "Candlestick patterns",
    candlePattern.strength >= 4 ? "CONFIRMED" : candlePattern.name === "none" ? "NOT_DETECTED" : "CONTEXT",
    candlePattern.bias === "BULLISH" ? "BUY" : candlePattern.bias === "BEARISH" ? "SELL" : "NONE",
    candlePattern.description
  ));

  for (const direction of ["BUY", "SELL"]) {
    const qm = findQuasimodo(structure, bars, atr, direction);
    methods.push(row(
      direction === "BUY" ? "QM Buy" : "QM Sell",
      qm?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
      qm?.direction || "NONE",
      qm?.detail || "No confirmed Quasimodo structure and retest in the closed-candle data."
    ));
  }

  const ict = findIctContext(smc, smc?.structure || structure);
  methods.push(row(
    "ICT",
    ict?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    ict?.direction || "NONE",
    ict?.detail || "Waiting for aligned liquidity sweep, MSS, and fair-value-gap context."
  ));

  const bb = technical.indicators?.bollinger;
  const rsi = technical.indicators?.rsi14;
  const priorClose = bars.at(-2).close;
  const last = bars.at(-1);
  const patternDirection = candlePattern.bias === "BULLISH" ? "BUY"
    : candlePattern.bias === "BEARISH" ? "SELL" : "NONE";
  const meanDirection = bb && Number.isFinite(rsi) && bb.percentB < 0 && rsi <= 30
    ? "BUY"
    : bb && Number.isFinite(rsi) && bb.percentB > 1 && rsi >= 70
      ? "SELL"
      : "NONE";
  const meanConfirmed = meanDirection === "BUY"
    ? priorClose < bb.lower && last.close >= bb.lower && patternDirection === "BUY"
    : meanDirection === "SELL"
      ? priorClose > bb.upper && last.close <= bb.upper && patternDirection === "SELL"
      : false;
  methods.push(row(
    "Mean reversion",
    meanConfirmed ? "CONFIRMED" : meanDirection !== "NONE" ? "FORMING" : bb && Number.isFinite(rsi) ? "NOT_DETECTED" : "UNAVAILABLE",
    meanDirection,
    meanConfirmed
      ? `Price returned inside the Bollinger extreme with RSI ${rsi} and a reversal candle.`
      : meanDirection !== "NONE"
        ? `Price is extended beyond a Bollinger Band with RSI ${rsi}; reversal confirmation is pending.`
        : "No simultaneous Bollinger extreme and RSI stretch is present."
  ));

  const vwap = calculateVwap(bars);
  const priorVwap = calculateVwap(bars.slice(0, -1));
  const vwapDirection = vwap?.value && last.close > vwap.value ? "BUY"
    : vwap?.value && last.close < vwap.value ? "SELL" : "NONE";
  const vwapCross = priorVwap && vwap &&
    ((priorClose <= priorVwap.value && last.close > vwap.value && last.close > last.open) ||
     (priorClose >= priorVwap.value && last.close < vwap.value && last.close < last.open));
  methods.push(row(
    "VWAP",
    vwapCross ? "CONFIRMED" : vwap ? "CONTEXT" : "UNAVAILABLE",
    vwapCross ? (last.close > vwap.value ? "BUY" : "SELL") : vwapDirection,
    vwap
      ? `Captured-window VWAP ${r6(vwap.value)}; price ${Math.abs(vwap.distancePct).toFixed(3)}% ${vwap.distancePct >= 0 ? "above" : "below"} it${vwapCross ? " with a closed-candle cross" : ""}.`
      : "VWAP unavailable because usable volume data is missing."
  ));

  const shoulders = findHeadAndShoulders(structure, bars, atr);
  methods.push(row(
    "Head and shoulders",
    shoulders?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    shoulders?.direction || "NONE",
    shoulders?.detail || "No three-pivot head-and-shoulders shape with a defined neckline."
  ));

  const sweep = findSweepReclaim(bars, structure);
  methods.push(row(
    "Turtle Soup",
    sweep ? "CONFIRMED" : structure.available ? "NOT_DETECTED" : "UNAVAILABLE",
    sweep?.direction || "NONE",
    sweep?.detail || "No confirmed sweep-and-close-back-through a recent swing level."
  ));

  const blocks = findMitigationOrBreaker(structure, bars, atr);
  methods.push(row(
    "Breaker block",
    blocks.breaker
      ? "CONFIRMED"
      : structure.orderBlocks?.length
        ? "CONTEXT"
        : structure.available ? "NOT_DETECTED" : "UNAVAILABLE",
    blocks.breaker?.direction || "NONE",
    blocks.breaker
      ? `Broken order-block zone ${r6(blocks.breaker.level)} was retested from the opposite side.`
      : structure.orderBlocks?.length ? "Order blocks are present; no broken-block retest is confirmed." : "No order-block zones are available."
  ));

  const activeBlock = (structure.orderBlocks || []).find((block) =>
    last.close <= Math.max(block.top, block.bottom) && last.close >= Math.min(block.top, block.bottom)
  ) || structure.orderBlocks?.[0];
  methods.push(row(
    "Order block",
    activeBlock ? "CONTEXT" : structure.available ? "NOT_DETECTED" : "UNAVAILABLE",
    activeBlock?.type === "BULLISH" ? "BUY" : activeBlock?.type === "BEARISH" ? "SELL" : "NONE",
    activeBlock
      ? `${activeBlock.type.toLowerCase()} order block ${r6(Math.min(activeBlock.top, activeBlock.bottom))}-${r6(Math.max(activeBlock.top, activeBlock.bottom))}; ${activeBlock.reason}.`
      : "No displacement-origin order block detected."
  ));

  methods.push(row(
    "Mitigation block",
    blocks.mitigation ? "CONFIRMED" : activeBlock ? "FORMING" : structure.available ? "NOT_DETECTED" : "UNAVAILABLE",
    blocks.mitigation?.direction || "NONE",
    blocks.mitigation
      ? `Price retested and rejected the order-block zone near ${r6(blocks.mitigation.level)}.`
      : activeBlock ? "Order block exists; no closed-candle mitigation rejection is confirmed." : "No order block available to mitigate."
  ));

  const fvg = findFvgContext(smc, structure, bars, atr);
  methods.push(row(
    "Fair value gap",
    fvg?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    fvg?.direction || "NONE",
    fvg?.detail || "No unfilled fair-value gap is present."
  ));

  const amd = findAmd(bars, atr);
  methods.push(row(
    "AMD",
    amd?.status || (bars.length >= 25 ? "NOT_DETECTED" : "UNAVAILABLE"),
    amd?.direction || "NONE",
    amd?.detail || "No range, manipulation sweep, and opposite-boundary distribution sequence confirmed."
  ));

  const spring = sweep?.direction === "BUY"
    ? { status: "CONFIRMED", direction: "BUY", detail: `Spring-like support sweep reclaimed level ${r6(sweep.level)} on close.` }
    : null;
  methods.push(row(
    "Wyckoff spring",
    spring?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    spring?.direction || "NONE",
    spring?.detail || "No downside support sweep with a close back above the level."
  ));

  const continuation = findContinuation(structure, bars, atr);
  methods.push(row(
    "Ross Hook",
    continuation?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    continuation?.direction || "NONE",
    continuation?.detail || "No confirmed structure-break retest and continuation close."
  ));

  const abcd = findAbcd(pivots);
  methods.push(row(
    "ABCD pattern",
    abcd?.status || (pivots.length >= 4 ? "NOT_DETECTED" : "UNAVAILABLE"),
    abcd?.direction || "NONE",
    abcd?.detail || "Recent alternating swings do not meet the configured ABCD ratio bands."
  ));

  const gartley = findGartley(pivots);
  methods.push(row(
    "Gartley",
    gartley?.status || (pivots.length >= 5 ? "NOT_DETECTED" : "UNAVAILABLE"),
    gartley?.direction || "NONE",
    gartley?.detail || "Recent XABCD pivots do not meet the configured Gartley ratio bands."
  ));

  const mss = findMss(smc?.structure || structure);
  methods.push(row(
    "MSS",
    mss?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    mss?.direction || "NONE",
    mss?.detail || "No confirmed displacement-backed market structure shift."
  ));

  const qmContinuation = ["BUY", "SELL"]
    .map((direction) => {
      if (structure.structure !== (direction === "BUY" ? "BULLISH" : "BEARISH")) return null;
      const setup = findQuasimodo(structure, bars, atr, direction);
      return setup
        ? { ...setup, detail: `Trend-aligned Quasimodo continuation context: ${setup.detail}` }
        : null;
    })
    .find(Boolean) || null;
  methods.push(row(
    "QM continuation",
    qmContinuation?.status || (structure.available ? "NOT_DETECTED" : "UNAVAILABLE"),
    qmContinuation?.direction || "NONE",
    qmContinuation?.detail || "No trend-aligned structure-break retest continuation setup."
  ));

  return {
    contextOnly: true,
    available: structure.available,
    reason: structure.available ? null : structure.reason,
    closedBarCount: bars.length,
    methods
  };
}
