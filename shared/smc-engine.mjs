// SmcEngine — Deterministic Smart Money Concepts (SMC) analysis engine.
// Computes swing structure (HH/HL/LH/LL), BOS/CHoCH/MSS, 5-state market direction,
// liquidity pools (BSL/SSL/EQH/EQL/PDH/PDL/Session), confirmed liquidity sweeps,
// displacement-backed supply/demand zones & order blocks with lifecycle states,
// retest confirmation, 6-step BUY/SELL setup validation, structural TP1/TP2/TP3 targets,
// hybrid AI cross-checking, and strict JSON schema validation.

import { analyzeMarketStructure, detectCandlestickPattern } from "./market-structure.mjs";
import { normalizeTimeframe } from "./core.mjs";

export const SMC_MIN_BARS = 16;

export const MARKET_DIRECTIONS = Object.freeze([
  "STRONG_BULLISH",
  "WEAK_BULLISH",
  "STRONG_BEARISH",
  "WEAK_BEARISH",
  "SIDEWAYS"
]);

export const ZONE_STATES = Object.freeze([
  "FRESH",
  "TESTED",
  "MITIGATED",
  "INVALIDATED"
]);

export const SIGNAL_LIFECYCLE_STATUSES = Object.freeze([
  "WATCHING",
  "SETUP_FORMING",
  "CONFIRMATION_PENDING",
  "ENTRY_TRIGGERED",
  "ACTIVE",
  "TARGET_1_HIT",
  "TARGET_2_HIT",
  "TARGET_3_HIT",
  "STOP_LOSS_HIT",
  "INVALIDATED",
  "EXPIRED"
]);

export const DEFAULT_SMC_CONFIG = Object.freeze({
  swingStrength: 2,
  minRiskReward: 2,
  preferredRiskReward: 3,
  useClosedCandles: true,
  provisionalLiveCandle: false,
  allowCountertrend: false,
  requireLiquiditySweep: true,
  requireStructureShift: true,
  requireDisplacement: true,
  requireValidZone: true,
  requireZoneRetest: true,
  requireEntryConfirmation: true,
  maxZoneAgeBars: 80,
  sweepLookbackBars: 24,
  displacementAtrMultiplier: 1.3,
  displacementBodyMultiplier: 1.6
});

const round6 = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);

function computeAtr(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = Number(candles[i]?.high);
    const l = Number(candles[i]?.low);
    const pc = Number(candles[i - 1]?.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  if (trs.length === 0) return null;
  const slice = trs.slice(-Math.min(period, trs.length));
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function toMs(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

/**
 * Labels swing highs (HH/LH) and swing lows (HL/LL), detects BOS, CHoCH, MSS,
 * and classifies overall 5-state market direction. Never decides from a single candle.
 */
export function analyzeSmcStructure(candles, { swingStrength = 2 } = {}) {
  const base = analyzeMarketStructure(candles, { swingStrength });
  if (!base.available) {
    return {
      ...base,
      marketDirection: "SIDEWAYS",
      labeledSwingHighs: [],
      labeledSwingLows: [],
      marketStructureShifts: [],
      lastEvent: null,
      displacementDirection: "NONE"
    };
  }

  const labeledSwingHighs = base.swingHighs.map((s, idx, arr) => {
    let label = "SH";
    if (idx > 0) {
      const prev = arr[idx - 1].price;
      label = s.price > prev ? "HH" : s.price < prev ? "LH" : "EQH";
    }
    return { ...s, label };
  });

  const labeledSwingLows = base.swingLows.map((s, idx, arr) => {
    let label = "SL";
    if (idx > 0) {
      const prev = arr[idx - 1].price;
      label = s.price > prev ? "HL" : s.price < prev ? "LL" : "EQL";
    }
    return { ...s, label };
  });

  const bodies = candles.map((c) => Math.abs(c.close - c.open));
  const avgBody = bodies.reduce((a, b) => a + b, 0) / Math.max(1, bodies.length);
  const atr = computeAtr(candles, 14) || avgBody;

  const events = (base.events || []).map((evt) => {
    const bar = candles[evt.index];
    const body = bar ? Math.abs(bar.close - bar.open) : 0;
    const prevBar = evt.index > 0 ? candles[evt.index - 1] : null;
    const prevBody = prevBar ? Math.abs(prevBar.close - prevBar.open) : 0;
    const hasDisplacement = body >= Math.max(atr * 1.2, avgBody * 1.5) || prevBody >= Math.max(atr * 1.2, avgBody * 1.5);
    return {
      ...evt,
      hasDisplacement,
      isMss: evt.type === "CHoCH" && hasDisplacement
    };
  });

  const marketStructureShifts = events.filter((e) => e.isMss);
  const lastEvent = events.length ? events[events.length - 1] : null;
  const confirmedEvents = events.filter((e) => !e.unconfirmed);
  const lastConfirmed = confirmedEvents.length ? confirmedEvents[confirmedEvents.length - 1] : lastEvent;

  // Determine displacement across recent 5 closed candles
  let displacementDirection = "NONE";
  for (let i = Math.max(0, candles.length - 6); i < candles.length; i++) {
    const c = candles[i];
    const body = c.close - c.open;
    const absBody = Math.abs(body);
    const range = c.high - c.low;
    if (absBody >= Math.max(atr * 1.25, avgBody * 1.55) && range > 0 && absBody / range >= 0.52) {
      displacementDirection = body > 0 ? "BULLISH" : "BEARISH";
    }
  }

  // Classify 5-state market direction from multi-swing progression and structure breaks
  const totalSwings = labeledSwingHighs.length + labeledSwingLows.length;
  let marketDirection = "SIDEWAYS";
  if (totalSwings >= 3) {
    const bullCount = base.higherHighs + base.higherLows;
    const bearCount = base.lowerHighs + base.lowerLows;
    const recentBos = confirmedEvents.filter((e) => e.type === "BOS").slice(-1)[0] || null;
    const recentChoch = confirmedEvents.filter((e) => e.type === "CHoCH").slice(-1)[0] || null;

    if (bullCount >= 2 && bullCount > bearCount) {
      const hasBearChochAfter = recentChoch && recentChoch.direction === "BEARISH" &&
        (!recentBos || recentChoch.index >= recentBos.index);
      const strongBos = recentBos && recentBos.direction === "BULLISH" && !hasBearChochAfter;
      marketDirection = strongBos && base.higherHighs >= 1 && base.higherLows >= 1
        ? "STRONG_BULLISH"
        : "WEAK_BULLISH";
    } else if (bearCount >= 2 && bearCount > bullCount) {
      const hasBullChochAfter = recentChoch && recentChoch.direction === "BULLISH" &&
        (!recentBos || recentChoch.index >= recentBos.index);
      const strongBos = recentBos && recentBos.direction === "BEARISH" && !hasBullChochAfter;
      marketDirection = strongBos && base.lowerHighs >= 1 && base.lowerLows >= 1
        ? "STRONG_BEARISH"
        : "WEAK_BEARISH";
    } else if (lastConfirmed && !lastConfirmed.unconfirmed) {
      // Transitioning market via recent confirmed CHoCH/MSS
      if (lastConfirmed.direction === "BULLISH" && lastConfirmed.hasDisplacement) {
        marketDirection = "WEAK_BULLISH";
      } else if (lastConfirmed.direction === "BEARISH" && lastConfirmed.hasDisplacement) {
        marketDirection = "WEAK_BEARISH";
      }
    }
  }

  return {
    ...base,
    events,
    marketDirection,
    labeledSwingHighs,
    labeledSwingLows,
    marketStructureShifts,
    lastEvent: lastConfirmed,
    displacementDirection,
    atr: round6(atr)
  };
}

/**
 * Computes Previous Day High/Low and Previous Session High/Low strictly from
 * candle timestamps when multiple days/sessions are present. Returns null when
 * candle history does not span prior day/session boundaries.
 */
export function computeDayAndSessionLevels(candles) {
  if (!Array.isArray(candles) || candles.length < 2) {
    return { pdh: null, pdl: null, psh: null, psl: null };
  }

  const dayBuckets = new Map();
  const sessionBuckets = new Map();

  for (const c of candles) {
    const ms = toMs(c?.timestamp);
    if (!ms || !Number.isFinite(c?.high) || !Number.isFinite(c?.low)) continue;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) continue;
    const dayKey = d.toISOString().slice(0, 10);
    const prevDay = dayBuckets.get(dayKey) || { high: -Infinity, low: Infinity, count: 0 };
    prevDay.high = Math.max(prevDay.high, c.high);
    prevDay.low = Math.min(prevDay.low, c.low);
    prevDay.count += 1;
    dayBuckets.set(dayKey, prevDay);

    // 8-hour institutional session buckets (00-08 Asian, 08-16 London, 16-24 NY/Close UTC)
    const sessionIdx = Math.floor(d.getUTCHours() / 8);
    const sessionKey = `${dayKey}_S${sessionIdx}`;
    const prevSess = sessionBuckets.get(sessionKey) || { high: -Infinity, low: Infinity, count: 0 };
    prevSess.high = Math.max(prevSess.high, c.high);
    prevSess.low = Math.min(prevSess.low, c.low);
    prevSess.count += 1;
    sessionBuckets.set(sessionKey, prevSess);
  }

  const dayKeys = Array.from(dayBuckets.keys()).sort();
  const sessionKeys = Array.from(sessionBuckets.keys()).sort();

  const prevDayBucket = dayKeys.length >= 2 ? dayBuckets.get(dayKeys[dayKeys.length - 2]) : null;
  const prevSessionBucket = sessionKeys.length >= 2 ? sessionBuckets.get(sessionKeys[sessionKeys.length - 2]) : null;

  return {
    pdh: prevDayBucket && Number.isFinite(prevDayBucket.high) ? round6(prevDayBucket.high) : null,
    pdl: prevDayBucket && Number.isFinite(prevDayBucket.low) ? round6(prevDayBucket.low) : null,
    psh: prevSessionBucket && Number.isFinite(prevSessionBucket.high) ? round6(prevSessionBucket.high) : null,
    psl: prevSessionBucket && Number.isFinite(prevSessionBucket.low) ? round6(prevSessionBucket.low) : null
  };
}

/**
 * Identifies BSL, SSL, EQH, EQL, PDH/PDL, Previous Session High/Low, and Swing High/Low pools.
 */
export function detectLiquidityPools(candles, structure) {
  if (!structure?.available || !Array.isArray(candles) || candles.length === 0) {
    return {
      pools: [],
      bslLevels: [],
      sslLevels: [],
      equalHighs: [],
      equalLows: [],
      pdh: null,
      pdl: null,
      psh: null,
      psl: null
    };
  }

  const pools = [];
  const addPool = (pool) => {
    if (!Number.isFinite(pool.price)) return;
    pools.push({ ...pool, price: round6(pool.price) });
  };

  for (const eqh of structure.equalHighs || []) {
    const idx = Array.isArray(eqh.indices) ? eqh.indices[eqh.indices.length - 1] : 0;
    addPool({
      id: `eqh_${idx}_${round6(eqh.price)}`,
      type: "EQH",
      side: "BUY_SIDE",
      price: eqh.price,
      strength: eqh.count || 2,
      source: "Equal Highs",
      index: idx,
      timestamp: candles[idx]?.timestamp ?? null
    });
  }
  for (const eql of structure.equalLows || []) {
    const idx = Array.isArray(eql.indices) ? eql.indices[eql.indices.length - 1] : 0;
    addPool({
      id: `eql_${idx}_${round6(eql.price)}`,
      type: "EQL",
      side: "SELL_SIDE",
      price: eql.price,
      strength: eql.count || 2,
      source: "Equal Lows",
      index: idx,
      timestamp: candles[idx]?.timestamp ?? null
    });
  }

  for (const sh of (structure.swingHighs || []).slice(-6)) {
    addPool({
      id: `bsl_${sh.index}_${round6(sh.price)}`,
      type: "BSL",
      side: "BUY_SIDE",
      price: sh.price,
      strength: 1,
      source: "Swing High",
      index: sh.index,
      timestamp: sh.timestamp ?? null
    });
  }
  for (const sl of (structure.swingLows || []).slice(-6)) {
    addPool({
      id: `ssl_${sl.index}_${round6(sl.price)}`,
      type: "SSL",
      side: "SELL_SIDE",
      price: sl.price,
      strength: 1,
      source: "Swing Low",
      index: sl.index,
      timestamp: sl.timestamp ?? null
    });
  }

  const { pdh, pdl, psh, psl } = computeDayAndSessionLevels(candles);
  if (Number.isFinite(pdh)) {
    addPool({ id: `pdh_${pdh}`, type: "PDH", side: "BUY_SIDE", price: pdh, strength: 3, source: "Previous Day High", index: 0, timestamp: null });
  }
  if (Number.isFinite(pdl)) {
    addPool({ id: `pdl_${pdl}`, type: "PDL", side: "SELL_SIDE", price: pdl, strength: 3, source: "Previous Day Low", index: 0, timestamp: null });
  }
  if (Number.isFinite(psh)) {
    addPool({ id: `psh_${psh}`, type: "PSH", side: "BUY_SIDE", price: psh, strength: 2, source: "Previous Session High", index: 0, timestamp: null });
  }
  if (Number.isFinite(psl)) {
    addPool({ id: `psl_${psl}`, type: "PSL", side: "SELL_SIDE", price: psl, strength: 2, source: "Previous Session Low", index: 0, timestamp: null });
  }

  return {
    pools,
    bslLevels: pools.filter((p) => p.side === "BUY_SIDE").sort((a, b) => a.price - b.price),
    sslLevels: pools.filter((p) => p.side === "SELL_SIDE").sort((a, b) => b.price - a.price),
    equalHighs: structure.equalHighs || [],
    equalLows: structure.equalLows || [],
    pdh,
    pdl,
    psh,
    psl
  };
}

/**
 * Detects confirmed liquidity sweeps vs ordinary breakouts / false breakouts.
 * A bearish sweep pierces above BSL/EQH/PDH/Swing High and closes back below it.
 * A bullish sweep pierces below SSL/EQL/PDL/Swing Low and closes back above it.
 */
export function detectLiquiditySweeps(candles, liquidityPools, { lookbackBars = 24 } = {}) {
  if (!Array.isArray(candles) || candles.length < 4 || !Array.isArray(liquidityPools?.pools)) {
    return { sweeps: [], lastSweep: null, ordinaryBreakouts: [] };
  }

  const sweeps = [];
  const ordinaryBreakouts = [];
  const startFloor = Math.max(1, candles.length - lookbackBars);

  for (const pool of liquidityPools.pools) {
    const startIdx = Math.max(startFloor, (pool.index || 0) + 1);
    for (let i = startIdx; i < candles.length; i++) {
      const bar = candles[i];
      if (!bar) continue;

      if (pool.side === "BUY_SIDE" && bar.high > pool.price) {
        if (bar.close < pool.price) {
          // Single-bar rejection sweep above BSL
          const wickRatio = bar.high > bar.low ? (bar.high - Math.max(bar.open, bar.close)) / (bar.high - bar.low) : 0;
          sweeps.push({
            type: "BEARISH_SWEEP",
            liquiditySide: "BUY_SIDE",
            poolType: pool.type,
            source: pool.source,
            level: pool.price,
            sweepExtreme: round6(bar.high),
            closePrice: round6(bar.close),
            index: i,
            timestamp: bar.timestamp ?? null,
            wickRejection: wickRatio >= 0.35,
            multiBar: false,
            status: "CONFIRMED"
          });
          break;
        } else if (i + 1 < candles.length && candles[i + 1].close < pool.price) {
          // Two-bar stop-hunt / false breakout reclaim back below swept level
          const next = candles[i + 1];
          sweeps.push({
            type: "BEARISH_SWEEP",
            liquiditySide: "BUY_SIDE",
            poolType: pool.type,
            source: pool.source,
            level: pool.price,
            sweepExtreme: round6(Math.max(bar.high, next.high)),
            closePrice: round6(next.close),
            index: i + 1,
            timestamp: next.timestamp ?? null,
            wickRejection: true,
            multiBar: true,
            status: "CONFIRMED"
          });
          break;
        } else {
          ordinaryBreakouts.push({
            type: "BULLISH_BREAKOUT",
            level: pool.price,
            index: i,
            source: pool.source
          });
          break;
        }
      }

      if (pool.side === "SELL_SIDE" && bar.low < pool.price) {
        if (bar.close > pool.price) {
          const wickRatio = bar.high > bar.low ? (Math.min(bar.open, bar.close) - bar.low) / (bar.high - bar.low) : 0;
          sweeps.push({
            type: "BULLISH_SWEEP",
            liquiditySide: "SELL_SIDE",
            poolType: pool.type,
            source: pool.source,
            level: pool.price,
            sweepExtreme: round6(bar.low),
            closePrice: round6(bar.close),
            index: i,
            timestamp: bar.timestamp ?? null,
            wickRejection: wickRatio >= 0.35,
            multiBar: false,
            status: "CONFIRMED"
          });
          break;
        } else if (i + 1 < candles.length && candles[i + 1].close > pool.price) {
          const next = candles[i + 1];
          sweeps.push({
            type: "BULLISH_SWEEP",
            liquiditySide: "SELL_SIDE",
            poolType: pool.type,
            source: pool.source,
            level: pool.price,
            sweepExtreme: round6(Math.min(bar.low, next.low)),
            closePrice: round6(next.close),
            index: i + 1,
            timestamp: next.timestamp ?? null,
            wickRejection: true,
            multiBar: true,
            status: "CONFIRMED"
          });
          break;
        } else {
          ordinaryBreakouts.push({
            type: "BEARISH_BREAKDOWN",
            level: pool.price,
            index: i,
            source: pool.source
          });
          break;
        }
      }
    }
  }

  sweeps.sort((a, b) => a.index - b.index || b.level - a.level);
  const lastSweep = sweeps.length ? sweeps[sweeps.length - 1] : null;
  return { sweeps, lastSweep, ordinaryBreakouts };
}

/**
 * Identifies Supply & Demand zones and Order Blocks strictly from displacement origins
 * and structural context, tracking FRESH / TESTED / MITIGATED / INVALIDATED lifecycle.
 */
export function detectSupplyDemandZones(candles, structure, options = {}) {
  if (!Array.isArray(candles) || candles.length < SMC_MIN_BARS) {
    return { zones: [], demandZones: [], supplyZones: [], activeDemandZones: [], activeSupplyZones: [] };
  }

  const atr = computeAtr(candles, 14);
  const bodies = candles.map((c) => Math.abs(c.close - c.open));
  const avgBody = bodies.reduce((a, b) => a + b, 0) / Math.max(1, bodies.length);
  const atrMult = options.displacementAtrMultiplier ?? DEFAULT_SMC_CONFIG.displacementAtrMultiplier;
  const bodyMult = options.displacementBodyMultiplier ?? DEFAULT_SMC_CONFIG.displacementBodyMultiplier;
  const impulseThreshold = Math.max(atr ? atr * atrMult : 0, avgBody * bodyMult, 1e-9);
  const maxAge = options.maxZoneAgeBars ?? DEFAULT_SMC_CONFIG.maxZoneAgeBars;
  const minOriginIdx = Math.max(1, candles.length - maxAge);

  const events = structure?.events || [];
  const rawZones = [];

  for (let i = minOriginIdx; i < candles.length - 2; i++) {
    const origin = candles[i];
    const disp = candles[i + 1];
    const follow = candles[i + 2];
    if (!origin || !disp || !follow) continue;

    const dispBody = disp.close - disp.open;
    const absDisp = Math.abs(dispBody);
    const dispRange = disp.high - disp.low;
    const isCleanImpulse = dispRange > 0 && absDisp / dispRange >= 0.48;

    // Bullish demand zone / OB: bearish or small base candle before strong bullish displacement
    const bullImpulse = dispBody >= impulseThreshold && isCleanImpulse && disp.close > origin.high;
    const hasBullFvg = follow.low > origin.high;
    const hasBullStructure = events.some((e) => e.direction === "BULLISH" && e.index >= i + 1 && e.index <= i + 5);
    if (bullImpulse && (origin.close <= origin.open || hasBullFvg || hasBullStructure)) {
      const lower = round6(Math.min(origin.low, disp.low));
      const upper = round6(Math.max(origin.open, origin.close));
      if (upper > lower) {
        rawZones.push({
          id: `dz_${i}_${lower}`,
          type: "DEMAND",
          kind: origin.close < origin.open ? "BULLISH_OB" : "DEMAND_ZONE",
          lower,
          upper,
          originIndex: i,
          displacementIndex: i + 1,
          timestamp: origin.timestamp ?? null,
          hasFvg: hasBullFvg,
          hasStructuralBreak: hasBullStructure,
          displacementStrength: round6(absDisp / Math.max(avgBody, 1e-9))
        });
      }
    }

    // Bearish supply zone / OB: bullish or small base candle before strong bearish displacement
    const bearImpulse = -dispBody >= impulseThreshold && isCleanImpulse && disp.close < origin.low;
    const hasBearFvg = follow.high < origin.low;
    const hasBearStructure = events.some((e) => e.direction === "BEARISH" && e.index >= i + 1 && e.index <= i + 5);
    if (bearImpulse && (origin.close >= origin.open || hasBearFvg || hasBearStructure)) {
      const lower = round6(Math.min(origin.open, origin.close));
      const upper = round6(Math.max(origin.high, disp.high));
      if (upper > lower) {
        rawZones.push({
          id: `sz_${i}_${upper}`,
          type: "SUPPLY",
          kind: origin.close > origin.open ? "BEARISH_OB" : "SUPPLY_ZONE",
          lower,
          upper,
          originIndex: i,
          displacementIndex: i + 1,
          timestamp: origin.timestamp ?? null,
          hasFvg: hasBearFvg,
          hasStructuralBreak: hasBearStructure,
          displacementStrength: round6(absDisp / Math.max(avgBody, 1e-9))
        });
      }
    }
  }

  // Track lifecycle validity state across subsequent bars
  const zones = rawZones.map((zone) => {
    let status = "FRESH";
    let touchCount = 0;
    let lastTouchIndex = null;

    for (let j = zone.displacementIndex + 1; j < candles.length; j++) {
      const bar = candles[j];
      if (!bar) continue;

      if (zone.type === "DEMAND") {
        if (bar.close < zone.lower) {
          status = "INVALIDATED";
          break;
        }
        const entered = bar.low <= zone.upper && bar.high >= zone.lower;
        if (entered) {
          touchCount += 1;
          lastTouchIndex = j;
          if (touchCount >= 2 && j < candles.length - 1) {
            status = "MITIGATED";
          } else {
            status = "TESTED";
          }
        } else if (touchCount >= 1 && bar.low > zone.upper && j > lastTouchIndex) {
          status = "MITIGATED";
        }
      } else {
        if (bar.close > zone.upper) {
          status = "INVALIDATED";
          break;
        }
        const entered = bar.high >= zone.lower && bar.low <= zone.upper;
        if (entered) {
          touchCount += 1;
          lastTouchIndex = j;
          if (touchCount >= 2 && j < candles.length - 1) {
            status = "MITIGATED";
          } else {
            status = "TESTED";
          }
        } else if (touchCount >= 1 && bar.high < zone.lower && j > lastTouchIndex) {
          status = "MITIGATED";
        }
      }
    }

    return {
      ...zone,
      status,
      touchCount,
      lastTouchIndex
    };
  });

  const demandZones = zones.filter((z) => z.type === "DEMAND");
  const supplyZones = zones.filter((z) => z.type === "SUPPLY");
  const activeDemandZones = demandZones.filter((z) => z.status === "FRESH" || z.status === "TESTED");
  const activeSupplyZones = supplyZones.filter((z) => z.status === "FRESH" || z.status === "TESTED");

  return {
    zones,
    demandZones,
    supplyZones,
    activeDemandZones,
    activeSupplyZones
  };
}

function detectRetestConfirmation(candles, zone, direction, ltfAnalysis = null) {
  if (!zone || !Array.isArray(candles) || candles.length < 2) {
    return { retested: false, confirmed: false, detail: "No active zone to retest" };
  }
  const searchStart = Math.max(zone.displacementIndex + 1, candles.length - 6);
  let retested = false;
  let confirmed = false;
  const reasons = [];

  for (let i = searchStart; i < candles.length; i++) {
    const bar = candles[i];
    const prev = i > 0 ? candles[i - 1] : null;
    const range = bar.high - bar.low;
    const body = Math.abs(bar.close - bar.open);
    const touched = direction === "BUY"
      ? bar.low <= zone.upper && bar.close >= zone.lower
      : bar.high >= zone.lower && bar.close <= zone.upper;

    if (!touched && !retested) continue;
    if (touched) retested = true;

    if (direction === "BUY") {
      const lowerWick = Math.min(bar.open, bar.close) - bar.low;
      const rejectionWick = range > 0 && lowerWick / range >= 0.35 && bar.close >= bar.open;
      const strongClose = range > 0 && bar.close > bar.open && body / range >= 0.55 && bar.close > zone.upper;
      const engulf = prev && prev.close < prev.open && bar.close > bar.open && bar.close >= prev.open && bar.open <= prev.close;
      if (rejectionWick) reasons.push("bullish rejection wick from demand zone");
      if (engulf) reasons.push("bullish engulfing confirmation");
      if (strongClose) reasons.push("strong bullish close rejecting demand zone");
      if (rejectionWick || engulf || strongClose) confirmed = true;
    } else {
      const upperWick = bar.high - Math.max(bar.open, bar.close);
      const rejectionWick = range > 0 && upperWick / range >= 0.35 && bar.close <= bar.open;
      const strongClose = range > 0 && bar.close < bar.open && body / range >= 0.55 && bar.close < zone.lower;
      const engulf = prev && prev.close > prev.open && bar.close < bar.open && bar.close <= prev.open && bar.open >= prev.close;
      if (rejectionWick) reasons.push("bearish rejection wick from supply zone");
      if (engulf) reasons.push("bearish engulfing confirmation");
      if (strongClose) reasons.push("strong bearish close rejecting supply zone");
      if (rejectionWick || engulf || strongClose) confirmed = true;
    }
  }

  // Optional lower-timeframe structure shift confirmation when available
  if (retested && ltfAnalysis?.available) {
    const ltfShift = (ltfAnalysis.events || []).slice(-2).find((e) =>
      (direction === "BUY" && e.direction === "BULLISH") ||
      (direction === "SELL" && e.direction === "BEARISH")
    );
    if (ltfShift) {
      confirmed = true;
      reasons.push(`LTF ${ltfAnalysis.timeframe || ""} ${ltfShift.type} confirmation`.trim());
    }
  }

  const lastPattern = detectCandlestickPattern(candles.slice(-3));
  if (retested && !confirmed && lastPattern.name !== "none") {
    if ((direction === "BUY" && lastPattern.bias === "BULLISH") ||
        (direction === "SELL" && lastPattern.bias === "BEARISH")) {
      confirmed = true;
      reasons.push(`${lastPattern.name} at zone`);
    }
  }

  return {
    retested,
    confirmed,
    detail: reasons.length
      ? Array.from(new Set(reasons)).join("; ")
      : (retested ? "Zone retested; awaiting bullish/bearish rejection close" : "Price has not retested the active zone")
  };
}

function buildStructuralTargets(direction, entryPrice, stopLoss, liquidityPools, structure, minRiskReward, candles = []) {
  const risk = Math.abs(entryPrice - stopLoss);
  if (!Number.isFinite(risk) || risk <= 0) {
    return { valid: false, reason: "Invalid risk distance", tp1: null, tp2: null, tp3: null };
  }

  const isLevelStillUnbroken = (price, index = 0) => {
    if (!Array.isArray(candles) || candles.length === 0) return true;
    const start = Math.max(0, Number(index) + 1);
    for (let i = start; i < candles.length; i++) {
      const c = candles[i];
      if (!c) continue;
      if (direction === "BUY" && c.close > price) return false;
      if (direction === "SELL" && c.close < price) return false;
    }
    return true;
  };

  const candidates = [];
  for (const p of liquidityPools?.pools || []) {
    if (!Number.isFinite(p.price)) continue;
    if (direction === "BUY" && p.price > entryPrice && isLevelStillUnbroken(p.price, p.index ?? 0)) {
      candidates.push(p.price);
    }
    if (direction === "SELL" && p.price < entryPrice && isLevelStillUnbroken(p.price, p.index ?? 0)) {
      candidates.push(p.price);
    }
  }
  const swings = direction === "BUY" ? (structure?.swingHighs || []) : (structure?.swingLows || []);
  for (const s of swings) {
    if (!Number.isFinite(s?.price)) continue;
    if (direction === "BUY" && s.price > entryPrice && isLevelStillUnbroken(s.price, s.index ?? 0)) {
      candidates.push(s.price);
    }
    if (direction === "SELL" && s.price < entryPrice && isLevelStillUnbroken(s.price, s.index ?? 0)) {
      candidates.push(s.price);
    }
  }

  const sorted = Array.from(new Set(candidates.map((v) => round6(v))))
    .filter((v) => v !== null)
    .sort((a, b) => (direction === "BUY" ? a - b : b - a));

  if (sorted.length === 0) {
    return { valid: false, reason: "No opposing market structure or liquidity target available", tp1: null, tp2: null, tp3: null };
  }

  // First opposing level checks whether the chart gives enough room before blocking resistance/support
  const nearest = sorted[0];
  const nearestRR = Math.abs(nearest - entryPrice) / risk;
  if (nearestRR < minRiskReward) {
    return {
      valid: false,
      reason: `Nearest opposing liquidity/structure at ${nearest} only offers 1:${Number(nearestRR.toFixed(2))} R:R (minimum 1:${minRiskReward})`,
      tp1: null,
      tp2: null,
      tp3: null
    };
  }

  // Deduplicate spaced targets
  const minStep = risk * 0.6;
  const targets = [nearest];
  for (const lvl of sorted.slice(1)) {
    const prev = targets[targets.length - 1];
    if (Math.abs(lvl - prev) >= minStep) {
      targets.push(lvl);
      if (targets.length >= 3) break;
    }
  }

  return {
    valid: true,
    reason: null,
    tp1: targets[0] ?? null,
    tp2: targets[1] ?? null,
    tp3: targets[2] ?? null,
    rr1: targets[0] ? Number((Math.abs(targets[0] - entryPrice) / risk).toFixed(2)) : null,
    rr2: targets[1] ? Number((Math.abs(targets[1] - entryPrice) / risk).toFixed(2)) : null,
    rr3: targets[2] ? Number((Math.abs(targets[2] - entryPrice) / risk).toFixed(2)) : null
  };
}

function evaluateSideChecklist(side, {
  candles,
  structure,
  sweeps,
  zones,
  ltfAnalysis,
  config
}) {
  const isBuy = side === "BUY";
  const matchingSweep = (sweeps?.sweeps || [])
    .filter((s) => s.type === (isBuy ? "BULLISH_SWEEP" : "BEARISH_SWEEP"))
    .at(-1) || null;

  const shiftSearchStart = matchingSweep ? matchingSweep.index : Math.max(0, candles.length - 16);
  const matchingShift = (structure?.events || [])
    .filter((e) => !e.unconfirmed && e.direction === (isBuy ? "BULLISH" : "BEARISH") && e.index >= shiftSearchStart)
    .at(-1) || null;

  const hasDisplacement = Boolean(
    matchingShift?.hasDisplacement ||
    structure?.displacementDirection === (isBuy ? "BULLISH" : "BEARISH") ||
    (isBuy ? zones?.activeDemandZones : zones?.activeSupplyZones)?.some((z) => z.originIndex >= shiftSearchStart - 3)
  );

  const validZones = isBuy ? (zones?.activeDemandZones || []) : (zones?.activeSupplyZones || []);
  const relevantZone = validZones
    .filter((z) => !matchingSweep || z.displacementIndex >= matchingSweep.index - 2)
    .at(-1) || validZones.at(-1) || null;

  const retest = detectRetestConfirmation(candles, relevantZone, side, ltfAnalysis);

  const checks = {
    liquiditySweep: Boolean(matchingSweep),
    structureShift: Boolean(matchingShift),
    displacement: hasDisplacement,
    validZone: Boolean(relevantZone),
    zoneRetest: retest.retested,
    entryConfirmation: retest.confirmed
  };

  const requiredFlags = {
    liquiditySweep: config.requireLiquiditySweep !== false,
    structureShift: config.requireStructureShift !== false,
    displacement: config.requireDisplacement !== false,
    validZone: config.requireValidZone !== false,
    zoneRetest: config.requireZoneRetest !== false,
    entryConfirmation: config.requireEntryConfirmation !== false
  };

  const missing = Object.entries(requiredFlags)
    .filter(([key, required]) => required && !checks[key])
    .map(([key]) => key);

  return {
    side,
    checks,
    requiredFlags,
    missing,
    allMet: missing.length === 0,
    sweep: matchingSweep,
    shift: matchingShift,
    zone: relevantZone,
    retest
  };
}

/**
 * Full deterministic SMC analysis on a candle array.
 */
export function analyzeSmcCandles(candles, options = {}) {
  const cfg = { ...DEFAULT_SMC_CONFIG, ...options };
  const rawBars = Array.isArray(candles)
    ? candles.filter((c) => [c?.open, c?.high, c?.low, c?.close].every(Number.isFinite))
    : [];

  const provisional = Boolean(cfg.provisionalLiveCandle && !cfg.excludeFormingCandle);
  const analysisBars = cfg.excludeFormingCandle && rawBars.length > SMC_MIN_BARS
    ? rawBars.slice(0, -1)
    : rawBars;

  const tf = cfg.timeframe ? normalizeTimeframe(String(cfg.timeframe), { tradingViewContext: true }) : "UNKNOWN";
  const timestamp = analysisBars.length ? (analysisBars[analysisBars.length - 1].timestamp ?? null) : null;

  if (analysisBars.length < SMC_MIN_BARS) {
    return {
      available: false,
      reason: `Insufficient candle history (${analysisBars.length}/${SMC_MIN_BARS} required)`,
      symbol: cfg.symbol || "",
      exchange: cfg.exchange || "",
      timeframe: tf,
      provisional,
      barCount: analysisBars.length,
      lastPrice: rawBars.length ? round6(rawBars[rawBars.length - 1].close) : null,
      marketDirection: "SIDEWAYS",
      structure: { available: false, marketDirection: "SIDEWAYS", events: [], breakOfStructure: [], changeOfCharacter: [], marketStructureShifts: [] },
      liquidity: { pools: [], bslLevels: [], sslLevels: [], equalHighs: [], equalLows: [], pdh: null, pdl: null, psh: null, psl: null },
      sweeps: { sweeps: [], lastSweep: null, ordinaryBreakouts: [] },
      zones: { zones: [], demandZones: [], supplyZones: [], activeDemandZones: [], activeSupplyZones: [] },
      setupStage: "WATCHING",
      signalCandidate: null,
      timestamp
    };
  }

  const structure = analyzeSmcStructure(analysisBars, { swingStrength: cfg.swingStrength });
  const liquidity = detectLiquidityPools(analysisBars, structure);
  const sweeps = detectLiquiditySweeps(analysisBars, liquidity, { lookbackBars: cfg.sweepLookbackBars });
  const zones = detectSupplyDemandZones(analysisBars, structure, cfg);

  const buyEval = evaluateSideChecklist("BUY", {
    candles: analysisBars,
    structure,
    sweeps,
    zones,
    ltfAnalysis: cfg.ltfAnalysis || null,
    config: cfg
  });
  const sellEval = evaluateSideChecklist("SELL", {
    candles: analysisBars,
    structure,
    sweeps,
    zones,
    ltfAnalysis: cfg.ltfAnalysis || null,
    config: cfg
  });

  // Determine setup stage and candidate
  let setupStage = "WATCHING";
  let candidateEval = null;
  const buyScore = Object.values(buyEval.checks).filter(Boolean).length;
  const sellScore = Object.values(sellEval.checks).filter(Boolean).length;

  if (buyEval.allMet && !sellEval.allMet) candidateEval = buyEval;
  else if (sellEval.allMet && !buyEval.allMet) candidateEval = sellEval;
  else if (buyScore > sellScore && buyScore >= 2) candidateEval = buyEval;
  else if (sellScore > buyScore && sellScore >= 2) candidateEval = sellEval;

  let signalCandidate = null;
  if (candidateEval) {
    if (candidateEval.allMet) {
      setupStage = "ENTRY_TRIGGERED";
      const lastBar = analysisBars[analysisBars.length - 1];
      const entryPrice = round6(lastBar.close);
      const atr = structure.atr || Math.abs(lastBar.high - lastBar.low) || entryPrice * 0.002;
      const pad = round6(atr * 0.15) || 0;
      const zone = candidateEval.zone;
      const sweep = candidateEval.sweep;
      const isBuy = candidateEval.side === "BUY";

      const stopLoss = isBuy
        ? round6(Math.min(zone ? zone.lower : lastBar.low, sweep ? sweep.sweepExtreme : lastBar.low) - pad)
        : round6(Math.max(zone ? zone.upper : lastBar.high, sweep ? sweep.sweepExtreme : lastBar.high) + pad);

      const targets = buildStructuralTargets(
        candidateEval.side,
        entryPrice,
        stopLoss,
        liquidity,
        structure,
        cfg.minRiskReward,
        analysisBars
      );

      // Check HTF alignment
      const htfBias = String(cfg.higherTimeframeBias || "NEUTRAL").toUpperCase();
      const isCountertrend = Boolean(
        (isBuy && (htfBias === "STRONG_BEARISH" || htfBias === "BEARISH")) ||
        (!isBuy && (htfBias === "STRONG_BULLISH" || htfBias === "BULLISH"))
      );
      const blockedCountertrend = isCountertrend && !cfg.allowCountertrend &&
        (htfBias === "STRONG_BEARISH" || htfBias === "STRONG_BULLISH" || htfBias === "BEARISH" || htfBias === "BULLISH");

      if (blockedCountertrend) {
        setupStage = "CONFIRMATION_PENDING";
        signalCandidate = {
          eligible: false,
          direction: "WAIT",
          proposedSide: candidateEval.side,
          isCountertrend: true,
          reason: `Higher-timeframe ${htfBias.toLowerCase()} bias conflicts with ${candidateEval.side} setup`,
          evaluation: candidateEval
        };
      } else if (!targets.valid) {
        setupStage = "CONFIRMATION_PENDING";
        signalCandidate = {
          eligible: false,
          direction: "WAIT",
          proposedSide: candidateEval.side,
          isCountertrend,
          reason: targets.reason,
          evaluation: candidateEval
        };
      } else {
        const confBase = 62 +
          (candidateEval.checks.liquiditySweep ? 7 : 0) +
          (candidateEval.checks.structureShift ? 7 : 0) +
          (candidateEval.checks.displacement ? 6 : 0) +
          (candidateEval.checks.validZone ? 6 : 0) +
          (candidateEval.checks.zoneRetest ? 5 : 0) +
          (candidateEval.checks.entryConfirmation ? 5 : 0) +
          (targets.rr1 >= cfg.preferredRiskReward ? 4 : 0) -
          (isCountertrend ? 14 : 0) -
          (provisional ? 6 : 0);
        const confidence = Math.max(40, Math.min(96, Math.round(confBase)));

        signalCandidate = {
          eligible: true,
          direction: candidateEval.side,
          isCountertrend,
          provisional,
          entryPrice,
          entryZoneMin: zone ? zone.lower : entryPrice,
          entryZoneMax: zone ? zone.upper : entryPrice,
          stopLoss,
          takeProfit1: targets.tp1,
          takeProfit2: targets.tp2,
          takeProfit3: targets.tp3,
          riskReward: targets.rr1,
          riskReward2: targets.rr2,
          riskReward3: targets.rr3,
          riskRewardText: [targets.rr1, targets.rr2, targets.rr3].filter(Boolean).map((v) => `1:${v}`).join(" / "),
          invalidationLevel: stopLoss,
          confidence,
          evaluation: candidateEval,
          reasons: [
            candidateEval.sweep ? `${isBuy ? "Sell-side" : "Buy-side"} liquidity swept at ${candidateEval.sweep.level}` : null,
            candidateEval.shift ? `${candidateEval.shift.direction.toLowerCase()} ${candidateEval.shift.type} confirmed at ${candidateEval.shift.price}` : null,
            candidateEval.checks.displacement ? `${isBuy ? "Bullish" : "Bearish"} displacement confirmed` : null,
            zone ? `${zone.type.toLowerCase()} zone (${zone.lower}-${zone.upper}, ${zone.status.toLowerCase()}) retested` : null,
            candidateEval.retest.detail
          ].filter(Boolean)
        };
      }
    } else if (candidateEval.checks.zoneRetest && !candidateEval.checks.entryConfirmation) {
      setupStage = "CONFIRMATION_PENDING";
    } else if ((candidateEval.checks.liquiditySweep && candidateEval.checks.structureShift) || candidateEval.checks.validZone) {
      setupStage = "SETUP_FORMING";
    }
  }

  return {
    available: true,
    reason: null,
    symbol: cfg.symbol || "",
    exchange: cfg.exchange || "",
    timeframe: tf,
    provisional,
    barCount: analysisBars.length,
    lastPrice: round6(rawBars[rawBars.length - 1].close),
    marketDirection: structure.marketDirection,
    structure,
    liquidity,
    sweeps,
    zones,
    buyEvaluation: buyEval,
    sellEvaluation: sellEval,
    setupStage,
    signalCandidate,
    timestamp
  };
}

/**
 * Validates Gemini Live AI's structured SMC JSON response against a strict schema.
 * Rejects invalid types, non-numeric prices when provided, or inconsistent states.
 */
export function validateSmcAiResponse(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { valid: false, error: "SMC AI response must be a JSON object", data: null };
  }

  const symbol = typeof payload.symbol === "string" ? payload.symbol.trim().slice(0, 48) : "";
  const timeframe = normalizeTimeframe(String(payload.timeframe || ""), { tradingViewContext: true });
  const biasRaw = String(payload.market_bias || "").toLowerCase();
  const validBiases = ["bullish", "bearish", "sideways", "neutral", "strong_bullish", "weak_bullish", "strong_bearish", "weak_bearish"];
  if (!symbol || timeframe === "UNKNOWN" || !validBiases.includes(biasRaw)) {
    return { valid: false, error: "Missing or invalid symbol, timeframe, or market_bias", data: null };
  }

  const numOrNull = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const liqRaw = payload.liquidity && typeof payload.liquidity === "object" ? payload.liquidity : {};
  const zoneRaw = payload.zone && typeof payload.zone === "object" ? payload.zone : {};
  const sigRaw = payload.signal && typeof payload.signal === "object" ? payload.signal : {};

  const sigType = String(sigRaw.type || "WAIT").toUpperCase();
  if (!["BUY", "SELL", "WAIT"].includes(sigType)) {
    return { valid: false, error: "Invalid signal.type", data: null };
  }

  const tps = Array.isArray(sigRaw.take_profit)
    ? sigRaw.take_profit.map(numOrNull).filter((v) => v !== null).slice(0, 3)
    : [];

  const confRaw = Number(payload.confidence);
  const confidence = Number.isFinite(confRaw) ? Math.max(0, Math.min(100, Math.round(confRaw))) : 0;

  return {
    valid: true,
    error: null,
    data: {
      symbol,
      timeframe,
      market_bias: biasRaw,
      market_structure: typeof payload.market_structure === "string" ? payload.market_structure.trim().slice(0, 120) : "",
      liquidity: {
        type: typeof liqRaw.type === "string" ? liqRaw.type.trim().slice(0, 60) : "none",
        level: numOrNull(liqRaw.level),
        status: typeof liqRaw.status === "string" ? liqRaw.status.trim().toLowerCase() : "none"
      },
      displacement: ["bullish", "bearish", "none"].includes(String(payload.displacement || "none").toLowerCase())
        ? String(payload.displacement || "none").toLowerCase()
        : "none",
      zone: {
        type: ["demand", "supply", "none"].includes(String(zoneRaw.type || "none").toLowerCase())
          ? String(zoneRaw.type || "none").toLowerCase()
          : "none",
        lower: numOrNull(zoneRaw.lower),
        upper: numOrNull(zoneRaw.upper),
        status: ["fresh", "tested", "mitigated", "invalidated", "none"].includes(String(zoneRaw.status || "none").toLowerCase())
          ? String(zoneRaw.status || "none").toLowerCase()
          : "none"
      },
      signal: {
        type: sigType,
        status: typeof sigRaw.status === "string" ? sigRaw.status.trim().toLowerCase() : "watching",
        entry: numOrNull(sigRaw.entry),
        stop_loss: numOrNull(sigRaw.stop_loss),
        take_profit: tps
      },
      confidence,
      reasoning: Array.isArray(payload.reasoning)
        ? payload.reasoning.map((r) => String(r).trim().slice(0, 200)).filter(Boolean).slice(0, 8)
        : [],
      invalidation_level: numOrNull(payload.invalidation_level)
    }
  };
}

/**
 * Hybrid cross-check: Deterministic engine owns numerical prices and trade math;
 * Gemini AI provides visual interpretation. If they disagree, flags discrepancy
 * and prevents issuing a confirmed signal.
 */
export function reconcileHybridSmcAnalysis(deterministic, aiObservation) {
  if (!deterministic?.available) {
    return {
      aligned: false,
      discrepancy: false,
      reason: deterministic?.reason || "Deterministic SMC candle analysis unavailable",
      allowSignal: false
    };
  }

  const cand = deterministic.signalCandidate;
  if (!cand || !cand.eligible) {
    return {
      aligned: false,
      discrepancy: false,
      reason: cand?.reason || `Setup stage ${deterministic.setupStage}; waiting for complete SMC confirmation.`,
      allowSignal: false
    };
  }

  if (!aiObservation) {
    return {
      aligned: true,
      discrepancy: false,
      reason: "Deterministic SMC setup verified",
      allowSignal: true
    };
  }

  const aiDir = String(aiObservation.direction || aiObservation.signal?.type || "NONE").toUpperCase();
  const aiTrend = String(aiObservation.market_trend || aiObservation.market_bias || "").toUpperCase();
  const detDir = cand.direction;

  if ((aiDir === "BUY" || aiDir === "SELL") && aiDir !== detDir) {
    return {
      aligned: false,
      discrepancy: true,
      reason: `Visual/numeric discrepancy: AI visual direction (${aiDir}) conflicts with deterministic SMC setup (${detDir}).`,
      allowSignal: false
    };
  }

  if ((detDir === "BUY" && aiTrend.includes("BEARISH")) ||
      (detDir === "SELL" && aiTrend.includes("BULLISH"))) {
    return {
      aligned: false,
      discrepancy: true,
      reason: `Visual/numeric discrepancy: AI visual bias (${aiTrend}) conflicts with deterministic ${detDir} SMC setup.`,
      allowSignal: false
    };
  }

  if (aiObservation.action === "WAIT" || aiObservation.signal?.status === "confirmation_pending") {
    return {
      aligned: false,
      discrepancy: true,
      reason: aiObservation.note || "Gemini visual analyst flagged incomplete setup or ambiguity.",
      allowSignal: false
    };
  }

  return {
    aligned: true,
    discrepancy: false,
    reason: "Deterministic SMC math and Gemini visual interpretation agree.",
    allowSignal: true
  };
}
