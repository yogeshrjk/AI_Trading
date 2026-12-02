// Indicator verification with explicit, separate states and multi-signal evidence.
// A locally computed indicator must never be reported as a TradingView chart indicator.

export const INDICATOR_STATES = Object.freeze([
  "NOT_REQUESTED",
  "LOADING",
  "APPLIED",
  "VERIFIED",
  "FAILED",
  "UNAVAILABLE"
]);

export const INDICATOR_STATE = Object.freeze({
  NOT_REQUESTED: "NOT_REQUESTED",
  LOADING: "LOADING",
  APPLIED: "APPLIED",
  VERIFIED: "VERIFIED",
  FAILED: "FAILED",
  UNAVAILABLE: "UNAVAILABLE"
});

export const INDICATOR_ALIASES = Object.freeze({
  EMA: ["ema", "moving average exponential", "exponential moving average"],
  SMA: ["sma", "moving average simple", "moving average", "ma"],
  RSI: ["rsi", "relative strength index"],
  MACD: ["macd", "moving average convergence divergence"],
  BOLLINGER: ["bollinger bands", "bollinger", "bb"],
  VWAP: ["vwap", "volume weighted average price"],
  ATR: ["atr", "average true range"],
  STOCHASTIC: ["stochastic", "stoch"],
  VOLUME: ["volume", "vol"]
});

function includesAlias(haystack, alias) {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, "i").test(haystack);
}

export function indicatorMatchesName(rawName, referenceName = "") {
  const a = String(rawName || "").toLowerCase();
  const b = String(referenceName || "").toLowerCase();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  for (const aliases of Object.values(INDICATOR_ALIASES)) {
    if (aliases.some((x) => includesAlias(a, x)) && aliases.some((x) => includesAlias(b, x))) return true;
  }
  return false;
}

/**
 * Classifies one indicator from multiple independent verification signals.
 * VERIFIED requires evidence on the chart itself (study list + readable values or
 * a visible plot). Local OHLCV math is tracked separately and never upgrades the
 * chart-verification state.
 */
export function classifyIndicatorState({
  requested = true,
  selectionSucceeded = false,
  studyListed = false,
  plotVisible = false,
  valuesReadable = false,
  locallyCalculated = false,
  premiumBlocked = false,
  errorMessage = null
} = {}) {
  const evidence = [];
  let state;

  if (!requested) {
    state = INDICATOR_STATE.NOT_REQUESTED;
    evidence.push("not requested");
  } else if (premiumBlocked) {
    state = INDICATOR_STATE.UNAVAILABLE;
    evidence.push("blocked by TradingView plan or dialog");
  } else if (errorMessage) {
    state = INDICATOR_STATE.FAILED;
    evidence.push(String(errorMessage).slice(0, 160));
  } else if (studyListed && (valuesReadable || plotVisible)) {
    state = INDICATOR_STATE.VERIFIED;
    evidence.push("present in study list");
    evidence.push(valuesReadable ? "values readable" : "plot visible");
  } else if (studyListed) {
    state = INDICATOR_STATE.APPLIED;
    evidence.push("present in study list, values not yet readable");
  } else if (selectionSucceeded || plotVisible) {
    state = INDICATOR_STATE.LOADING;
    evidence.push(plotVisible ? "plot visible without legend entry" : "selection succeeded, awaiting chart study");
  } else {
    state = INDICATOR_STATE.FAILED;
    evidence.push("no chart study, plot, or selection confirmation");
  }

  if (locallyCalculated) {
    evidence.push("indicator also computed locally from OHLCV (not a chart study)");
  }

  const chartVerified = state === INDICATOR_STATE.VERIFIED;
  return {
    state,
    chartVerified,
    chartApplied: chartVerified || state === INDICATOR_STATE.APPLIED,
    locallyCalculated: Boolean(locallyCalculated),
    locallyAvailable: Boolean(locallyCalculated),
    evidence,
    reason: state === INDICATOR_STATE.VERIFIED ? null : evidence[evidence.length - 1] || null
  };
}

function hasReadableValues(entry) {
  if (Array.isArray(entry?.values)) return entry.values.some((v) => {
    const t = String(v ?? "").trim();
    return Boolean(t) && t !== "∅" && !/^(?:n\/a|\.\.\.|…)$/i.test(t) && !/loading/i.test(t);
  });
  const text = String(entry?.display ?? entry?.value ?? "");
  return Boolean(text.trim()) && !/loading|\(loading\)|∅/i.test(text);
}

/**
 * Builds a verification report for requested indicators from a captured chart state.
 * `chartState.indicatorStates` (structured study list) is preferred, with
 * `chartState.visibleIndicators` (display strings) and `chartState.indicatorEvidence`
 * (selection/plot signals from the automation engine) used as additional signals.
 */
export function buildIndicatorVerificationReport(requestedIndicators = [], chartState = {}) {
  const studies = Array.isArray(chartState.indicatorStates) ? chartState.indicatorStates : [];
  const displayed = Array.isArray(chartState.visibleIndicators) ? chartState.visibleIndicators : [];
  const evidence = Array.isArray(chartState.indicatorEvidence) ? chartState.indicatorEvidence : [];
  const reports = [];

  for (const raw of requestedIndicators) {
    const name = typeof raw === "string" ? raw : String(raw?.name || raw?.indicatorName || "");
    if (!name.trim()) continue;
    const match = (v) => indicatorMatchesName(name, v);

    const matchedStudies = studies.filter((s) => match(s?.name));
    const matchedDisplay = displayed.filter((v) => match(v));
    const matchedEvidence = evidence.filter((e) => match(e?.name));

    const studyListed = matchedStudies.length > 0 || matchedDisplay.some((v) => !/\(loading\)/i.test(v));
    const valuesReadable = matchedStudies.some(hasReadableValues) || matchedDisplay.some((v) => !/\(loading\)/i.test(v) && /[:=]/.test(v));
    const selectionSucceeded = matchedEvidence.some((e) => e?.selectionSucceeded === true) ||
      matchedStudies.some((s) => s?.status === "LOADING");
    const plotVisible = matchedEvidence.some((e) => e?.plotVisible === true);
    const premiumBlocked = matchedEvidence.some((e) => e?.premiumBlocked === true) ||
      matchedDisplay.some((v) => /unavailable|premium|upgrade/i.test(v));
    const errorMessage = matchedEvidence.find((e) => e?.errorMessage)?.errorMessage || null;
    const locallyCalculated = Boolean(raw?.locallyCalculated);

    reports.push({
      name,
      source: chartState.source || "chart",
      ...classifyIndicatorState({
        requested: raw?.requested !== false,
        selectionSucceeded,
        studyListed,
        plotVisible,
        valuesReadable,
        locallyCalculated,
        premiumBlocked,
        errorMessage
      }),
      matchedStudyNames: matchedStudies.map((s) => s?.name).filter(Boolean)
    });
  }

  const counts = {};
  for (const state of INDICATOR_STATES) counts[state] = 0;
  for (const report of reports) counts[report.state] += 1;
  return { reports, counts, verifiedCount: counts[INDICATOR_STATE.VERIFIED] };
}
