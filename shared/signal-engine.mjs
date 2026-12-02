// SignalEngine — turns multi-timeframe + technical + SMC evidence into a disciplined
// BUY / SELL / WAIT outcome with TP1/TP2/TP3, risk/duplicate/session/spread filters,
// hybrid AI cross-check, and full 11-state signal lifecycle tracking.
// Missing data and weak setups always resolve to WAIT.

import { validateTradePlan, normalizeTimeframe, parseTimeframeMs } from "./core.mjs";
import { reconcileHybridSmcAnalysis, SIGNAL_LIFECYCLE_STATUSES } from "./smc-engine.mjs";

const r = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);

export const TERMINAL_SIGNAL_STATUSES = new Set([
  "TARGET_3_HIT",
  "STOP_LOSS_HIT",
  "HIT_TP",
  "HIT_SL",
  "INVALIDATED",
  "EXPIRED"
]);

export const TRADING_SESSIONS = Object.freeze({
  ALL: { label: "All Sessions", startHourUtc: 0, endHourUtc: 24 },
  ASIAN: { label: "Asian (00:00-08:00 UTC)", startHourUtc: 0, endHourUtc: 8 },
  LONDON: { label: "London (07:00-16:00 UTC)", startHourUtc: 7, endHourUtc: 16 },
  NEW_YORK: { label: "New York (13:00-22:00 UTC)", startHourUtc: 13, endHourUtc: 22 },
  OVERLAP: { label: "London/NY Overlap (13:00-16:00 UTC)", startHourUtc: 13, endHourUtc: 16 }
});

export function isWithinTradingSession(sessionFilter = "ALL", now = Date.now()) {
  const key = String(sessionFilter || "ALL").toUpperCase();
  if (key === "ALL" || !TRADING_SESSIONS[key]) return { allowed: true, session: "ALL" };
  const hour = new Date(now).getUTCHours();
  const { startHourUtc, endHourUtc, label } = TRADING_SESSIONS[key];
  const allowed = hour >= startHourUtc && hour < endHourUtc;
  return { allowed, session: key, label };
}

function waitResult(reason, context = {}) {
  return {
    action: "WAIT",
    direction: "NONE",
    status: context.setupStage || "WATCHING",
    instrument: context.instrument || "",
    exchange: context.exchange || "",
    timeframe: context.timeframe || "",
    marketDirection: context.marketDirection || "SIDEWAYS",
    higherTimeframeContext: context.higherTimeframeContext || null,
    isCountertrend: Boolean(context.isCountertrend),
    provisional: Boolean(context.provisional),
    entry: null,
    stopLoss: null,
    takeProfit1: null,
    takeProfit2: null,
    takeProfit3: null,
    riskReward: null,
    riskReward2: null,
    riskReward3: null,
    riskRewardText: null,
    marketStructureExplanation: null,
    liquiditySweepExplanation: null,
    bosChochConfirmation: null,
    zoneDetails: null,
    entryConfirmationDetails: null,
    invalidationLevel: null,
    supportingEvidence: [],
    contradictingEvidence: [],
    confidence: { score: 0, explanation: reason },
    invalidationConditions: [],
    reason,
    generatedAt: Date.now()
  };
}

function directionFrom(analysis) {
  if (analysis?.bias === "CONFIRMED_BUY") return "BUY";
  if (analysis?.bias === "CONFIRMED_SELL") return "SELL";
  return null;
}

function orderedOppositeLevels(levels, price, side, minSpacing = 0) {
  const raw = (levels || [])
    .map((l) => Number(typeof l === "number" ? l : l?.price))
    .filter((v) => Number.isFinite(v) && (side === "BUY" ? v > price : v < price));
  if (!raw.length) return [];
  const sorted = Array.from(new Set(raw.map((v) => r(v))))
    .filter((v) => v !== null)
    .sort((a, b) => (side === "BUY" ? a - b : b - a));
  if (minSpacing <= 0) return sorted;
  const spaced = [sorted[0]];
  for (const lvl of sorted.slice(1)) {
    if (Math.abs(lvl - spaced[spaced.length - 1]) >= minSpacing) {
      spaced.push(lvl);
    }
  }
  return spaced;
}

export function generateSignal({
  multiTimeframe = null,
  technical = null,
  instrument = "",
  exchange = "",
  timeframe = "",
  currentPrice = null,
  riskPercent = 1,
  minRiskReward = 3
} = {}) {
  const tf = normalizeTimeframe(String(timeframe || ""), { tradingViewContext: true });
  const context = {
    instrument,
    exchange,
    timeframe: tf === "UNKNOWN" ? String(timeframe || "") : tf,
    higherTimeframeContext: null
  };
  const combo = multiTimeframe?.combination || multiTimeframe?.lastCombination || multiTimeframe || null;
  const higher = combo?.higherTimeframe || null;
  const higherDir = combo?.higherTimeframeDirection || "NEUTRAL";
  context.higherTimeframeContext = higher
    ? { timeframe: higher, direction: higherDir, alignment: combo?.alignment || "INSUFFICIENT" }
    : null;

  if (!technical?.available) {
    return waitResult(technical?.reason || "Timeframe analysis is unavailable; no signal can be derived.", context);
  }
  const price = Number(currentPrice);
  if (!Number.isFinite(price) || price <= 0) {
    return waitResult("A verified current price is required before generating a signal.", context);
  }
  const direction = directionFrom(technical);
  if (!direction) {
    return waitResult("Technical evidence is neutral on the active timeframe; WAIT.", context);
  }
  if (combo?.alignment === "CONFLICTING" && higherDir !== "NEUTRAL") {
    const against = higherDir === "BULLISH" ? "BUY" : "SELL";
    if (direction !== against) {
      return waitResult(`Higher-timeframe ${higherDir.toLowerCase()} context conflicts with ${direction} setup; WAIT.`, context);
    }
  }

  const atr = Number.isFinite(technical.indicators?.atr14) && technical.indicators.atr14 > 0 ? technical.indicators.atr14 : null;
  const structure = technical.marketStructure || {};
  const swingLow = Number.isFinite(technical.swingLow) ? technical.swingLow : null;
  const swingHigh = Number.isFinite(technical.swingHigh) ? technical.swingHigh : null;
  let stopLoss = null;
  let zoneMin = null;
  let zoneMax = null;
  if (direction === "BUY") {
    const zone = technical.demandZone;
    if (zone && Number.isFinite(zone.low) && Number.isFinite(zone.high)) {
      zoneMin = Math.min(zone.low, zone.high);
      zoneMax = Math.max(zone.low, zone.high);
    }
    const anchor = Number.isFinite(zone?.low) && zone.low < price ? zone.low : swingLow;
    if (Number.isFinite(anchor) && anchor < price) stopLoss = anchor - (atr ? atr * 0.25 : 0);
  } else {
    const zone = technical.supplyZone;
    if (zone && Number.isFinite(zone.low) && Number.isFinite(zone.high)) {
      zoneMin = Math.min(zone.low, zone.high);
      zoneMax = Math.max(zone.low, zone.high);
    }
    const anchor = Number.isFinite(zone?.high) && zone.high > price ? zone.high : swingHigh;
    if (Number.isFinite(anchor) && anchor > price) stopLoss = anchor + (atr ? atr * 0.25 : 0);
  }
  if (!Number.isFinite(stopLoss) || (direction === "BUY" ? stopLoss >= price : stopLoss <= price)) {
    return waitResult("A valid stop-loss level cannot be derived from captured swing points; WAIT.", context);
  }

  const riskDistance = Math.abs(price - stopLoss);
  const minRR = Number.isFinite(minRiskReward) && minRiskReward >= 1.2 ? minRiskReward : 3;
  const localOpposingLevels = direction === "BUY"
    ? (structure.resistanceLevels || []).map((level) => ({ price: level }))
    : (structure.supportLevels || []).map((level) => ({ price: level }));
  const keyLevels = [...(combo?.keyLevels || []), ...localOpposingLevels];
  const targets = orderedOppositeLevels(keyLevels, price, direction, riskDistance * 0.5);
  const takeProfit1 = targets[0] ?? null;
  if (!Number.isFinite(takeProfit1)) {
    return waitResult("No verified opposing support/resistance target is available; WAIT.", context);
  }
  const attainableRR = Math.abs(takeProfit1 - price) / riskDistance;
  if (attainableRR < minRR) {
    return waitResult(`Insufficient room to the nearest opposing level (1:${r(attainableRR)} reward/risk; minimum is 1:${minRR}). WAIT.`, context);
  }

  const plan = validateTradePlan({
    direction,
    entryPrice: price,
    entryZoneMin: zoneMin,
    entryZoneMax: zoneMax,
    stopLoss,
    takeProfit: takeProfit1,
    currentPrice: price,
    suggestedRiskPercent: riskPercent,
    minRiskReward: minRR
  });
  if (!plan.valid) {
    return waitResult(`Trade plan rejected: ${plan.reason}`, context);
  }

  const takeProfit2 = targets[1] ?? null;
  const takeProfit3 = targets[2] ?? null;
  const rr2 = Number.isFinite(takeProfit2) ? r(Math.abs(takeProfit2 - price) / riskDistance) : null;
  const rr3 = Number.isFinite(takeProfit3) ? r(Math.abs(takeProfit3 - price) / riskDistance) : null;

  const supporting = [
    ...(technical.evidence?.supporting || []),
    ...(combo?.summary ? [combo.summary] : [])
  ];
  const contradicting = [
    ...(technical.evidence?.contradicting || []),
    ...(combo?.conflicts || []).map((c) => `${c.timeframe} conflicts with higher-timeframe direction`),
    ...(combo?.unavailableTimeframes || []).map((t) => `${t.timeframe} unavailable (${t.reason})`)
  ];

  let confidenceScore = 50 + Math.min(18, supporting.length * 3) - Math.min(20, contradicting.length * 4) + (combo?.confidenceBoost || 0);
  if (combo?.availableTimeframes?.length === 1) confidenceScore -= 6;
  confidenceScore = Math.max(20, Math.min(95, Math.round(confidenceScore)));
  const explanation = `Score ${confidenceScore}: ${supporting.length} supporting factor(s), ${contradicting.length} contradicting factor(s), multi-timeframe adjustment ${combo?.confidenceBoost || 0}.`;

  const lastEvent = structure.changeOfCharacter?.at(-1) || structure.breakOfStructure?.at(-1) || null;
  const marketStructureExplanation = structure.available
    ? `${structure.structure.toLowerCase()} structure on ${context.timeframe}${lastEvent ? ` with ${lastEvent.type} ${lastEvent.direction.toLowerCase()}` : ""}${higher ? `; higher ${higher} ${higherDir.toLowerCase()}` : ""}.`
    : `No reliable structure on ${context.timeframe}; signal relies only on available indicator evidence.`;

  const invalidationConditions = [
    `Stop loss breached at ${r(plan.stopLoss)}`,
    `Change of character against ${direction.toLowerCase()} on ${context.timeframe}`,
    ...(higher ? [`Higher-timeframe ${higher} flips to ${direction === "BUY" ? "bearish" : "bullish"}`] : []),
    ...(technical.indicators?.volume?.confirmation === "DIVERGENT" ? ["Volume divergence persists on the active timeframe"] : [])
  ];

  return {
    action: direction,
    direction,
    status: "ACTIVE",
    instrument,
    exchange,
    timeframe: context.timeframe,
    higherTimeframeContext: context.higherTimeframeContext,
    entry: { price: r(plan.entryPrice), min: r(plan.entryZoneMin), max: r(plan.entryZoneMax) },
    stopLoss: r(plan.stopLoss),
    takeProfit1: r(takeProfit1),
    takeProfit2: r(takeProfit2),
    takeProfit3: r(takeProfit3),
    riskReward: r(plan.riskReward),
    riskReward2: rr2,
    riskReward3: rr3,
    riskRewardText: [r(plan.riskReward), rr2, rr3].filter(Boolean).map((v) => `1:${v}`).join(" / "),
    roomToTarget: "SUFFICIENT",
    marketStructureExplanation,
    supportingEvidence: supporting,
    contradictingEvidence: contradicting,
    confidence: { score: confidenceScore, explanation },
    invalidationLevel: r(plan.stopLoss),
    invalidationConditions,
    reason: null,
    generatedAt: Date.now()
  };
}

/**
 * Generates a full Smart Money Concepts trade setup using the hybrid architecture:
 * Deterministic SMC engine is the source of truth for prices, zones, and R:R;
 * Gemini Live AI observation provides visual cross-check and contextual reasoning.
 */
export function generateSmcSignal({
  smc = null,
  multiTimeframe = null,
  aiObservation = null,
  instrument = "",
  exchange = "",
  timeframe = "",
  currentPrice = null,
  riskPercent = 1,
  minRiskReward = 2,
  maxSimultaneousSignals = 1,
  activeSignals = [],
  duplicateCache = null,
  spread = null,
  maxSpreadRatioOfStop = 0.25,
  sessionFilter = "ALL",
  newsContext = null,
  now = Date.now()
} = {}) {
  const tf = normalizeTimeframe(String(timeframe || smc?.timeframe || ""), { tradingViewContext: true });
  const combo = multiTimeframe?.combination || multiTimeframe?.lastCombination || multiTimeframe || null;
  const higher = combo?.higherTimeframe || null;
  const higherDir = combo?.higherTimeframeBias5 || combo?.higherTimeframeDirection || "NEUTRAL";
  const context = {
    instrument,
    exchange,
    timeframe: tf === "UNKNOWN" ? String(timeframe || smc?.timeframe || "") : tf,
    marketDirection: smc?.marketDirection || "SIDEWAYS",
    setupStage: smc?.setupStage || "WATCHING",
    provisional: Boolean(smc?.provisional),
    higherTimeframeContext: higher
      ? { timeframe: higher, direction: higherDir, alignment: combo?.alignment || "INSUFFICIENT" }
      : null
  };

  if (!smc?.available) {
    return waitResult(smc?.reason || "Deterministic SMC candle analysis is unavailable.", context);
  }

  // Risk & Reliability Filters
  const sessionCheck = isWithinTradingSession(sessionFilter, now);
  if (!sessionCheck.allowed) {
    return waitResult(`Outside configured trading session (${sessionCheck.label}); WAIT.`, context);
  }

  if (newsContext && newsContext.enabled !== false && newsContext.impact === "HIGH_EVENT_RISK") {
    return waitResult(newsContext.eventRiskWarning || "High-impact scheduled market event risk active; WAIT.", context);
  }

  const openActive = (Array.isArray(activeSignals) ? activeSignals : []).filter(
    (s) => s && !TERMINAL_SIGNAL_STATUSES.has(String(s.status || "").toUpperCase())
  );
  if (openActive.length >= Math.max(1, Number(maxSimultaneousSignals) || 1)) {
    return waitResult(`Maximum simultaneous signal limit (${maxSimultaneousSignals}) reached; monitoring active setup.`, context);
  }

  const hybrid = reconcileHybridSmcAnalysis(smc, aiObservation);
  if (!hybrid.allowSignal) {
    return waitResult(hybrid.reason, {
      ...context,
      isCountertrend: Boolean(smc.signalCandidate?.isCountertrend),
      setupStage: hybrid.discrepancy ? "CONFIRMATION_PENDING" : smc.setupStage
    });
  }

  const cand = smc.signalCandidate;
  const candleTs = smc.timestamp ?? 0;
  const dupKey = `${instrument}|${context.timeframe}|${cand.direction}|${candleTs}`;
  if (duplicateCache instanceof Set && duplicateCache.has(dupKey)) {
    return waitResult("Duplicate signal prevented for the same setup candle.", context);
  }

  const entryPrice = Number(currentPrice) > 0 && Number.isFinite(Number(currentPrice))
    ? r(Number(currentPrice))
    : cand.entryPrice;
  const stopLoss = cand.stopLoss;
  const stopDist = Math.abs(entryPrice - stopLoss);
  if (!Number.isFinite(stopDist) || stopDist <= 0 ||
      (cand.direction === "BUY" ? stopLoss >= entryPrice : stopLoss <= entryPrice)) {
    return waitResult("Live price has already breached structural invalidation; WAIT.", context);
  }

  if (Number.isFinite(Number(spread)) && Number(spread) > 0) {
    const spreadVal = Number(spread);
    if (spreadVal / stopDist > maxSpreadRatioOfStop) {
      return waitResult(`Spread (${spreadVal}) is too wide relative to stop distance (${r(stopDist)}); WAIT.`, context);
    }
  }

  const effectiveMinRR = Math.max(1.2, Number.isFinite(minRiskReward) ? minRiskReward : 2);
  const plan = validateTradePlan({
    direction: cand.direction,
    entryPrice,
    entryZoneMin: cand.entryZoneMin,
    entryZoneMax: cand.entryZoneMax,
    stopLoss,
    takeProfit: cand.takeProfit1,
    currentPrice: entryPrice,
    suggestedRiskPercent: riskPercent,
    minRiskReward: effectiveMinRR
  });
  if (!plan.valid) {
    return waitResult(`SMC trade plan rejected: ${plan.reason}`, context);
  }

  if (duplicateCache instanceof Set) duplicateCache.add(dupKey);

  const ev = cand.evaluation || {};
  const sweepText = ev.sweep
    ? `${ev.sweep.poolType} (${ev.sweep.source}) swept at ${ev.sweep.level} and reclaimed at ${ev.sweep.closePrice}`
    : "No liquidity sweep required under custom rules";
  const bosChochText = ev.shift
    ? `${ev.shift.direction} ${ev.shift.type}${ev.shift.isMss ? " (MSS)" : ""} confirmed at ${ev.shift.price}`
    : "No structural break required under custom rules";
  const zoneText = ev.zone
    ? `${ev.zone.type} (${ev.zone.kind}) ${ev.zone.lower}–${ev.zone.upper} [${ev.zone.status}]`
    : "No zone constraint";
  const entryConfText = ev.retest?.detail || "Confirmed";

  const rr1 = r(Math.abs(cand.takeProfit1 - entryPrice) / stopDist);
  const rr2 = Number.isFinite(cand.takeProfit2) ? r(Math.abs(cand.takeProfit2 - entryPrice) / stopDist) : null;
  const rr3 = Number.isFinite(cand.takeProfit3) ? r(Math.abs(cand.takeProfit3 - entryPrice) / stopDist) : null;
  const riskRewardText = [rr1, rr2, rr3].filter(Boolean).map((v) => `1:${v}`).join(" / ");

  const tfMs = parseTimeframeMs(context.timeframe, 900_000);
  const reasons = [...(cand.reasons || [])];
  if (cand.isCountertrend) reasons.push(`Countertrend against higher-timeframe ${higherDir}`);
  if (aiObservation?.note) reasons.push(`Visual AI: ${aiObservation.note}`);

  return {
    id: `smc_${now}_${Math.random().toString(36).slice(2, 6)}`,
    action: cand.direction,
    direction: cand.direction,
    signalType: cand.direction,
    status: "ACTIVE",
    lifecycleStatus: "ACTIVE",
    instrument,
    exchange,
    timeframe: context.timeframe,
    marketDirection: smc.marketDirection,
    higherTimeframeContext: context.higherTimeframeContext,
    isCountertrend: Boolean(cand.isCountertrend),
    provisional: Boolean(smc.provisional),
    entry: { price: entryPrice, min: r(plan.entryZoneMin), max: r(plan.entryZoneMax) },
    entryPrice,
    entryZoneMin: r(plan.entryZoneMin),
    entryZoneMax: r(plan.entryZoneMax),
    stopLoss: r(stopLoss),
    takeProfit: r(cand.takeProfit1),
    takeProfit1: r(cand.takeProfit1),
    takeProfit2: r(cand.takeProfit2),
    takeProfit3: r(cand.takeProfit3),
    riskReward: rr1,
    riskReward2: rr2,
    riskReward3: rr3,
    riskRewardText,
    suggestedRiskPercent: plan.suggestedRiskPercent,
    confidencePercent: cand.confidence,
    confidence: {
      score: cand.confidence,
      explanation: `SMC 6-step score ${cand.confidence}/100${cand.isCountertrend ? " (countertrend penalty applied)" : ""}`
    },
    marketStructureExplanation: `${smc.marketDirection.replaceAll("_", " ")} on ${context.timeframe}; ${bosChochText}`,
    liquiditySweepExplanation: sweepText,
    bosChochConfirmation: bosChochText,
    zoneDetails: zoneText,
    entryConfirmationDetails: entryConfText,
    supportingEvidence: reasons,
    contradictingEvidence: cand.isCountertrend ? [`Countertrend vs ${higher || "HTF"} ${higherDir}`] : [],
    invalidationLevel: r(cand.invalidationLevel),
    invalidationCondition: `Invalidated if price closes/breaches ${r(cand.invalidationLevel)} or opposing CHoCH forms.`,
    invalidationConditions: [
      `Stop loss / invalidation breached at ${r(cand.invalidationLevel)}`,
      `Opposing CHoCH against ${cand.direction.toLowerCase()} on ${context.timeframe}`
    ],
    reasoning: reasons.join(". "),
    candleTimestamp: candleTs,
    issuedAt: now,
    generatedAt: now,
    expiresAt: now + tfMs * 8,
    reason: null
  };
}

/**
 * Updates an active SMC signal's lifecycle status:
 * ENTRY_TRIGGERED -> ACTIVE -> TARGET_1_HIT -> TARGET_2_HIT -> TARGET_3_HIT / STOP_LOSS_HIT / INVALIDATED / EXPIRED.
 */
export function evaluateSmcSignalLifecycle(signal, { currentPrice = null, smc = null, now = Date.now() } = {}) {
  if (!signal || !["BUY", "SELL"].includes(signal.direction)) return null;
  const currentStatus = String(signal.status || "ACTIVE").toUpperCase();
  if (TERMINAL_SIGNAL_STATUSES.has(currentStatus)) return null;

  const isBuy = signal.direction === "BUY";
  const price = Number(currentPrice);
  const sl = Number(signal.stopLoss);
  const inv = Number(signal.invalidationLevel ?? signal.stopLoss);
  const tp1 = Number(signal.takeProfit1 ?? signal.takeProfit);
  const tp2 = Number(signal.takeProfit2);
  const tp3 = Number(signal.takeProfit3);

  if (Number.isFinite(signal.expiresAt) && now >= signal.expiresAt) {
    return { status: "EXPIRED", outcome: "EXPIRED", reason: "Signal expired without completing target or stop." };
  }

  if (Number.isFinite(price) && price > 0) {
    if (Number.isFinite(sl) && (isBuy ? price <= sl : price >= sl)) {
      return { status: "STOP_LOSS_HIT", outcome: "LOSS", reason: `Stop Loss (${sl}) reached at ${price}` };
    }
    if (Number.isFinite(inv) && inv !== sl && (isBuy ? price <= inv : price >= inv)) {
      return { status: "INVALIDATED", outcome: "CANCELED", reason: `Invalidation level (${inv}) breached at ${price}` };
    }
    if (Number.isFinite(tp3) && (isBuy ? price >= tp3 : price <= tp3)) {
      return { status: "TARGET_3_HIT", outcome: "WIN", reason: `Take Profit 3 (${tp3}) reached at ${price}` };
    }
    if (Number.isFinite(tp2) && (isBuy ? price >= tp2 : price <= tp2) && currentStatus !== "TARGET_2_HIT") {
      return { status: "TARGET_2_HIT", outcome: "PARTIAL_WIN", reason: `Take Profit 2 (${tp2}) reached at ${price}` };
    }
    if (Number.isFinite(tp1) && (isBuy ? price >= tp1 : price <= tp1) &&
        !["TARGET_1_HIT", "TARGET_2_HIT"].includes(currentStatus)) {
      const hasFurtherTargets = Number.isFinite(tp2) || Number.isFinite(tp3);
      return {
        status: "TARGET_1_HIT",
        outcome: hasFurtherTargets ? "PARTIAL_WIN" : "WIN",
        reason: `Take Profit 1 (${tp1}) reached at ${price}`
      };
    }
  }

  if (smc?.available) {
    const lastEvt = smc.structure?.lastEvent;
    if (lastEvt && !lastEvt.unconfirmed && lastEvt.type === "CHoCH" &&
        ((isBuy && lastEvt.direction === "BEARISH") || (!isBuy && lastEvt.direction === "BULLISH")) &&
        (!signal.candleTimestamp || (lastEvt.timestamp ?? 0) > signal.candleTimestamp)) {
      return {
        status: "INVALIDATED",
        outcome: "CANCELED",
        reason: `Opposing ${lastEvt.direction.toLowerCase()} CHoCH invalidated the ${signal.direction} setup.`
      };
    }
  }

  return null;
}

export { SIGNAL_LIFECYCLE_STATUSES };
