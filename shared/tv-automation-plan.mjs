import { SUPPORTED_TIMEFRAMES, normalizeTimeframe } from "./core.mjs";
import { ANALYSIS_TIMEFRAMES, TIMEFRAME_HIERARCHY } from "./multi-timeframe.mjs";

export const AUTOMATION_ACTIONS = [
  "SWITCH_TIMEFRAME",
  "ZOOM_CHART",
  "SCROLL_CHART",
  "ADD_INDICATOR",
  "CONFIGURE_INDICATOR",
  "CAPTURE_STATE"
];

export const ZOOM_MODES = ["zoom_in", "zoom_out", "reset", "fit"];

export const AUTOMATION_TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1MO"];

export const TIMEFRAME_TO_TV_CODE = {
  "1m": "1",
  "5m": "5",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "4h": "240",
  "1D": "1D",
  "1W": "1W",
  "1MO": "1M"
};

export const TIMEFRAME_TO_TV_LABELS = {
  "1m": ["1", "1m", "1 minute", "1 min"],
  "5m": ["5", "5m", "5 minutes", "5 min"],
  "15m": ["15", "15m", "15 minutes", "15 min"],
  "30m": ["30", "30m", "30 minutes", "30 min"],
  "1h": ["60", "1h", "1 hour", "60 minutes"],
  "4h": ["240", "4h", "4 hours", "240 minutes"],
  "1D": ["1D", "D", "1 day", "Daily"],
  "1W": ["1W", "W", "1 week", "Weekly"],
  "1MO": ["1M", "M", "1 month", "Monthly"]
};

export const INDICATOR_CATALOG = {
  EMA: {
    canonicalName: "Moving Average Exponential",
    searchQuery: "Moving Average Exponential",
    matchTerms: ["moving average exponential", "exponential moving average", "ma exp", "exp ma", "ema"],
    paramAliases: {
      length: ["length", "period", "len"],
      source: ["source", "src"],
      offset: ["offset"]
    }
  },
  SMA: {
    canonicalName: "Moving Average Simple",
    searchQuery: "Moving Average Simple",
    matchTerms: ["moving average simple", "moving average", "sma", "ma"],
    paramAliases: {
      length: ["length", "period", "len"],
      source: ["source", "src"],
      offset: ["offset"]
    }
  },
  RSI: {
    canonicalName: "Relative Strength Index",
    searchQuery: "Relative Strength Index",
    matchTerms: ["relative strength index", "rsi"],
    paramAliases: {
      length: ["rsi length", "length", "period"],
      source: ["source", "src"]
    }
  },
  MACD: {
    canonicalName: "Moving Average Convergence Divergence",
    searchQuery: "MACD",
    matchTerms: ["moving average convergence divergence", "macd"],
    paramAliases: {
      fastLength: ["fast length", "fast"],
      slowLength: ["slow length", "slow"],
      signalLength: ["signal smoothing", "signal length", "signal"],
      source: ["source"]
    }
  },
  BOLLINGER: {
    canonicalName: "Bollinger Bands",
    searchQuery: "Bollinger Bands",
    matchTerms: ["bollinger bands", "bb"],
    paramAliases: {
      length: ["length", "period"],
      mult: ["stddev", "std dev", "multiplier", "mult"],
      source: ["source"]
    }
  },
  VWAP: {
    canonicalName: "VWAP",
    searchQuery: "VWAP",
    matchTerms: ["vwap", "volume weighted average price"],
    paramAliases: {}
  },
  ATR: {
    canonicalName: "Average True Range",
    searchQuery: "Average True Range",
    matchTerms: ["average true range", "atr"],
    paramAliases: {
      length: ["length", "period"]
    }
  },
  STOCHASTIC: {
    canonicalName: "Stochastic",
    searchQuery: "Stochastic",
    matchTerms: ["stochastic", "stoch"],
    paramAliases: {
      kLength: ["%k length", "k length", "length"],
      kSmooth: ["%k smoothing", "smoothk"],
      dSmooth: ["%d smoothing", "smoothd"]
    }
  },
  VOLUME: {
    canonicalName: "Volume",
    searchQuery: "Volume",
    matchTerms: ["volume", "vol"],
    paramAliases: {
      maLength: ["ma length", "length"]
    }
  },
  SUPERTREND: {
    canonicalName: "Supertrend",
    searchQuery: "Supertrend",
    matchTerms: ["supertrend"],
    paramAliases: {
      atrPeriod: ["atr length", "atr period", "period"],
      factor: ["factor", "multiplier"]
    }
  }
};

const FORBIDDEN_TRADE_PATTERN = /\b(place[_\s-]?order|execute[_\s-]?(trade|order)|submit[_\s-]?order|buy[_\s-]?order|sell[_\s-]?order|market[_\s-]?order|limit[_\s-]?order|close[_\s-]?position|flatten|reverse[_\s-]?position|order[_\s-]?ticket|order[_\s-]?panel|broker[_\s-]?trade|click[_\s-]?(buy|sell))\b/i;

export function containsForbiddenTradeAction(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  return FORBIDDEN_TRADE_PATTERN.test(text);
}

export function resolveIndicatorSpec(rawName) {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name) return null;
  const upper = name.toUpperCase();
  if (/^EMA(?:$|[\s(\[])/.test(upper) || upper.includes("EXPONENTIAL")) return INDICATOR_CATALOG.EMA;
  if (upper === "SMA" || upper === "MA" || upper.includes("MOVING AVERAGE SIMPLE") || upper === "MOVING AVERAGE") return INDICATOR_CATALOG.SMA;
  if (upper === "RSI" || upper.includes("RELATIVE STRENGTH")) return INDICATOR_CATALOG.RSI;
  if (upper === "MACD" || upper.includes("CONVERGENCE DIVERGENCE")) return INDICATOR_CATALOG.MACD;
  if (upper === "BB" || upper.includes("BOLLINGER")) return INDICATOR_CATALOG.BOLLINGER;
  if (upper.includes("VWAP")) return INDICATOR_CATALOG.VWAP;
  if (upper === "ATR" || upper.includes("AVERAGE TRUE RANGE")) return INDICATOR_CATALOG.ATR;
  if (upper.includes("STOCH")) return INDICATOR_CATALOG.STOCHASTIC;
  if (upper === "VOL" || upper === "VOLUME") return INDICATOR_CATALOG.VOLUME;
  if (upper.includes("SUPERTREND")) return INDICATOR_CATALOG.SUPERTREND;
  return {
    canonicalName: name,
    searchQuery: name,
    matchTerms: [name.toLowerCase()],
    paramAliases: {
      length: ["length", "period"],
      source: ["source"]
    }
  };
}

function sanitizeIndicatorParams(rawParams) {
  if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) return {};
  const cleaned = {};
  const entries = Object.entries(rawParams).slice(0, 8);
  for (const [k, v] of entries) {
    const key = String(k || "").trim().slice(0, 40);
    if (!key || containsForbiddenTradeAction(key)) continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      cleaned[key] = v;
    } else if (typeof v === "string") {
      const trimmed = v.trim().slice(0, 40);
      if (trimmed && !containsForbiddenTradeAction(trimmed)) {
        const num = Number(trimmed);
        cleaned[key] = Number.isFinite(num) && trimmed !== "" ? num : trimmed;
      }
    } else if (typeof v === "boolean") {
      cleaned[key] = v;
    }
  }
  return cleaned;
}

/**
 * Validates and normalizes a single chart automation step while strictly refusing trade-execution actions.
 */
export function validateAutomationStep(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Automation step must be an object." };
  }

  const rawType = String(raw.type || raw.action || "").trim().toUpperCase();
  if (containsForbiddenTradeAction(rawType) || !AUTOMATION_ACTIONS.includes(rawType)) {
    return { ok: false, error: `Unsupported or unsafe chart action: "${raw.type || raw.action || ""}".` };
  }

  for (const field of ["name", "indicatorName", "label", "role", "tool", "query", "target"]) {
    if (typeof raw[field] === "string" && containsForbiddenTradeAction(raw[field])) {
      return { ok: false, error: "Trade placement/order execution via automation is strictly disabled." };
    }
  }

  if (rawType === "SWITCH_TIMEFRAME") {
    const tf = normalizeTimeframe(String(raw.timeframe || ""), { tradingViewContext: true });
    if (!tf || tf === "UNKNOWN" || !SUPPORTED_TIMEFRAMES.includes(tf) || !TIMEFRAME_TO_TV_CODE[tf]) {
      return { ok: false, error: `Unsupported timeframe: "${raw.timeframe || ""}".` };
    }
    return {
      ok: true,
      step: {
        type: "SWITCH_TIMEFRAME",
        timeframe: tf,
        tvCode: TIMEFRAME_TO_TV_CODE[tf],
        upgradeOnly: Boolean(raw.upgradeOnly)
      }
    };
  }

  if (rawType === "ADD_INDICATOR") {
    const indName = typeof (raw.name || raw.indicatorName) === "string"
      ? String(raw.name || raw.indicatorName).trim().slice(0, 80)
      : "";
    if (!indName) {
      return { ok: false, error: "Indicator name is required for ADD_INDICATOR." };
    }
    const spec = resolveIndicatorSpec(indName);
    const params = sanitizeIndicatorParams(raw.params);
    return {
      ok: true,
      step: {
        type: "ADD_INDICATOR",
        name: indName,
        query: (typeof raw.query === "string" && raw.query.trim()) ? raw.query.trim().slice(0, 80) : spec.searchQuery,
        matchTerms: spec.matchTerms,
        params,
        patternReason: typeof raw.patternReason === "string" ? raw.patternReason.trim().slice(0, 200) : "",
        skipIfPresent: raw.skipIfPresent !== false
      }
    };
  }

  if (rawType === "CONFIGURE_INDICATOR") {
    const indName = typeof (raw.indicatorName || raw.name) === "string"
      ? String(raw.indicatorName || raw.name).trim().slice(0, 80)
      : "";
    if (!indName) {
      return { ok: false, error: "Indicator name is required for CONFIGURE_INDICATOR." };
    }
    const params = sanitizeIndicatorParams(raw.params);
    if (Object.keys(params).length === 0) {
      return { ok: false, error: "At least one indicator parameter is required for CONFIGURE_INDICATOR." };
    }
    const spec = resolveIndicatorSpec(indName);
    const instanceIndex = Number.isInteger(raw.instanceIndex) ? raw.instanceIndex : 0;
    return {
      ok: true,
      step: {
        type: "CONFIGURE_INDICATOR",
        indicatorName: indName,
        matchTerms: spec.matchTerms,
        paramAliases: spec.paramAliases,
        instanceIndex,
        params
      }
    };
  }

  if (rawType === "ZOOM_CHART") {
    const rawMode = String(raw.mode || raw.direction || "zoom_out").trim().toLowerCase().replace(/[\s-]+/g, "_");
    const modeMap = {
      in: "zoom_in",
      zoom_in: "zoom_in",
      out: "zoom_out",
      zoom_out: "zoom_out",
      reset: "reset",
      auto: "reset",
      fit: "fit"
    };
    const mode = modeMap[rawMode] || (ZOOM_MODES.includes(rawMode) ? rawMode : "");
    if (!mode) {
      return { ok: false, error: `Unsupported zoom mode: "${raw.mode || ""}".` };
    }
    const rawSteps = Number(raw.steps);
    const steps = Number.isFinite(rawSteps) && rawSteps >= 1 ? Math.min(8, Math.round(rawSteps)) : 3;
    return {
      ok: true,
      step: {
        type: "ZOOM_CHART",
        mode,
        steps
      }
    };
  }

  if (rawType === "SCROLL_CHART") {
    const rawMode = String(raw.mode || raw.direction || "scroll_back").trim().toLowerCase().replace(/[\s-]+/g, "_");
    const modeMap = {
      back: "scroll_back",
      scroll_back: "scroll_back",
      forward: "scroll_forward",
      scroll_forward: "scroll_forward",
      reset: "reset",
      start: "reset"
    };
    const mode = modeMap[rawMode] || "";
    if (!mode) {
      return { ok: false, error: `Unsupported scroll mode: "${raw.mode || ""}".` };
    }
    const rawBars = Number(raw.bars);
    const bars = Number.isFinite(rawBars) && rawBars >= 1 ? Math.min(40, Math.round(rawBars)) : 12;
    return {
      ok: true,
      step: { type: "SCROLL_CHART", mode, bars }
    };
  }

  if (rawType === "CAPTURE_STATE") {
    const timeframe = raw.timeframe
      ? normalizeTimeframe(String(raw.timeframe), { tradingViewContext: true })
      : "";
    if (raw.timeframe && (!timeframe || timeframe === "UNKNOWN" || !TIMEFRAME_TO_TV_CODE[timeframe])) {
      return { ok: false, error: `Unsupported capture timeframe: "${raw.timeframe || ""}".` };
    }
    return {
      ok: true,
      step: { type: "CAPTURE_STATE", waitForCandles: Boolean(raw.waitForCandles), ...(timeframe ? { timeframe } : {}) }
    };
  }

  return { ok: false, error: "Invalid automation step." };
}

/**
 * Validates a full multi-step AI TradingView automation sequence.
 */
export function validateAutomationSequence(rawSteps, { maxSteps = 16 } = {}) {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return { ok: false, error: "Automation sequence requires at least one step." };
  }
  if (rawSteps.length > maxSteps) {
    return { ok: false, error: `Automation sequence exceeds maximum allowed steps (${maxSteps}).` };
  }
  const steps = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const res = validateAutomationStep(rawSteps[i]);
    if (!res.ok) {
      return { ok: false, error: `Step ${i + 1}: ${res.error}` };
    }
    steps.push(res.step);
  }
  return { ok: true, steps };
}

/**
 * Summarizes normalized OHLCV candles for Gemini live reasoning prompts and verification payloads.
 */
export function summarizeCandlesForAi(candles, limit = 6) {
  if (!Array.isArray(candles) || candles.length === 0) {
    return { count: 0, latestClose: null, periodHigh: null, periodLow: null, recentBars: [] };
  }
  let periodHigh = -Infinity;
  let periodLow = Infinity;
  for (const c of candles) {
    if (Number.isFinite(c?.high) && c.high > periodHigh) periodHigh = c.high;
    if (Number.isFinite(c?.low) && c.low < periodLow) periodLow = c.low;
  }
  const tail = candles.slice(-Math.max(1, limit)).map((c) => ({
    t: c.timestamp,
    o: c.open,
    h: c.high,
    l: c.low,
    c: c.close,
    v: c.volume ?? null
  }));
  return {
    count: candles.length,
    latestClose: candles[candles.length - 1]?.close ?? null,
    periodHigh: Number.isFinite(periodHigh) ? periodHigh : null,
    periodLow: Number.isFinite(periodLow) ? periodLow : null,
    recentBars: tail
  };
}

/**
 * Intraday context cycle: inspect higher timeframes (4h context, 1h trend),
 * confirm the 15m setup, check 5m entry timing, then leave 5m visible.
 * The final visible timeframe is always intraday and is visually verified by the orchestrator.
 */
export function buildIntradayContextSteps({
  primaryTimeframe = "5m",
  entryTimeframe = "15m",
  higherTimeframes = ["4h", "1h", "1D"]
} = {}) {
  const primary = TIMEFRAME_TO_TV_CODE[primaryTimeframe] ? primaryTimeframe : "15m";
  const entry = TIMEFRAME_TO_TV_CODE[entryTimeframe] ? entryTimeframe : "5m";
  const higher = (Array.isArray(higherTimeframes) ? higherTimeframes : [])
    .map((tf) => normalizeTimeframe(String(tf || ""), { tradingViewContext: true }))
    .filter((tf) => TIMEFRAME_TO_TV_CODE[tf] && tf !== primary && tf !== entry);
  const orderedHigher = ANALYSIS_TIMEFRAMES
    .filter((tf) => higher.includes(tf) && TIMEFRAME_HIERARCHY.indexOf(tf) > TIMEFRAME_HIERARCHY.indexOf(primary));

  const rawSteps = [];
  for (const tf of orderedHigher) {
    rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: tf });
    rawSteps.push({ type: "ZOOM_CHART", mode: "zoom_out", steps: 2 });
    rawSteps.push({ type: "CAPTURE_STATE", timeframe: tf, waitForCandles: true });
  }
  rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: primary });
  rawSteps.push({ type: "ZOOM_CHART", mode: "reset" });
  rawSteps.push({ type: "CAPTURE_STATE", timeframe: primary, waitForCandles: true });
  rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: entry });
  rawSteps.push({ type: "CAPTURE_STATE", timeframe: entry, waitForCandles: true });
  rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: primary });
  rawSteps.push({ type: "ZOOM_CHART", mode: "reset" });
  rawSteps.push({ type: "CAPTURE_STATE", timeframe: primary, waitForCandles: true });

  const validated = validateAutomationSequence(rawSteps, { maxSteps: 32 });
  return validated.ok ? validated.steps : [];
}

/**
 * Scalping cycle: capture 1h direction, then 15m setup and 5m entry confirmation,
 * leave TradingView on 5m for signal monitoring.
 */
export function buildScalpingContextSteps({
  contextTimeframe = "15m",
  entryTimeframe = "5m"
} = {}) {
  const context = TIMEFRAME_TO_TV_CODE[contextTimeframe] ? contextTimeframe : "15m";
  const entry = TIMEFRAME_TO_TV_CODE[entryTimeframe] ? entryTimeframe : "5m";
  const rawSteps = [];
  rawSteps.push(
    { type: "SWITCH_TIMEFRAME", timeframe: context },
    { type: "ZOOM_CHART", mode: "reset" },
    { type: "CAPTURE_STATE", timeframe: context, waitForCandles: true },
    { type: "SWITCH_TIMEFRAME", timeframe: entry },
    { type: "ZOOM_CHART", mode: "reset" },
    { type: "CAPTURE_STATE", timeframe: entry, waitForCandles: true }
  );
  const validated = validateAutomationSequence(rawSteps, { maxSteps: 12 });
  return validated.ok ? validated.steps : [];
}

/**
 * Minimal multi-timeframe capture plan: visits ONLY missing timeframes in
 * top-down hierarchy order and lands cleanly on the 5m main entry timeframe,
 * avoiding unnecessary switching when data is already captured.
 */
export function buildMinimalModeSteps({
  mode = "INTRADAY",
  missingTimeframes = [],
  activeTimeframe = "5m",
  mainTimeframe = "5m"
} = {}) {
  const cleanMain = TIMEFRAME_TO_TV_CODE[normalizeTimeframe(String(mainTimeframe || "5m"), { tradingViewContext: true })]
    ? normalizeTimeframe(String(mainTimeframe || "5m"), { tradingViewContext: true })
    : "5m";
  const defaultSeq = mode === "SCALPING" ? ["1h", "15m", "5m"] : ["4h", "1h", "15m", "5m"];
  const requestedSet = new Set(
    (Array.isArray(missingTimeframes) && missingTimeframes.length ? missingTimeframes : [])
      .map((tf) => normalizeTimeframe(String(tf || ""), { tradingViewContext: true }))
      .filter((tf) => TIMEFRAME_TO_TV_CODE[tf])
  );
  if (requestedSet.size === 0) return [];

  // Visit higher/entry missing timeframes excluding mainTimeframe first, then land on mainTimeframe
  const visitOrder = defaultSeq.filter((tf) => requestedSet.has(tf) && tf !== cleanMain);
  for (const tf of requestedSet) {
    if (tf !== cleanMain && !visitOrder.includes(tf)) visitOrder.push(tf);
  }
  const normActive = normalizeTimeframe(String(activeTimeframe || ""), { tradingViewContext: true });
  const rawSteps = [];

  for (const tf of visitOrder) {
    rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: tf });
    rawSteps.push({ type: "CAPTURE_STATE", timeframe: tf, waitForCandles: true });
  }

  const needMainCapture = requestedSet.has(cleanMain);
  const lastVisited = visitOrder[visitOrder.length - 1] || normActive;
  if (lastVisited !== cleanMain || needMainCapture) {
    if (lastVisited !== cleanMain) {
      rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: cleanMain });
    }
    rawSteps.push({ type: "CAPTURE_STATE", timeframe: cleanMain, waitForCandles: true });
  }

  const validated = validateAutomationSequence(rawSteps, { maxSteps: 16 });
  return validated.ok ? validated.steps : [];
}

/**
 * Builds the autonomous multi-timeframe exploration sequence. Every requested
 * timeframe is visited, zoomed to a suitable scale, scrolled into history,
 * captured and then restored to the original working timeframe and view.
 */
export function buildMultiTimeframeExplorationSteps({
  workingTimeframe = "15m",
  timeframes = ANALYSIS_TIMEFRAMES
} = {}) {
  const normWorking = normalizeTimeframe(String(workingTimeframe || "15m"), { tradingViewContext: true });
  const activeTf = TIMEFRAME_TO_TV_CODE[normWorking] ? normWorking : "15m";
  const requested = (Array.isArray(timeframes) ? timeframes : ANALYSIS_TIMEFRAMES)
    .map((tf) => normalizeTimeframe(String(tf || ""), { tradingViewContext: true }))
    .filter((tf) => TIMEFRAME_TO_TV_CODE[tf] && tf !== activeTf);
  const ordered = ANALYSIS_TIMEFRAMES.filter((tf) => requested.includes(tf));
  const rawSteps = [];

  for (const tf of ordered) {
    const rank = TIMEFRAME_HIERARCHY.indexOf(tf) - TIMEFRAME_HIERARCHY.indexOf(activeTf);
    rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: tf });
    if (rank > 0) rawSteps.push({ type: "ZOOM_CHART", mode: "zoom_out", steps: 2 });
    else if (rank < 0) rawSteps.push({ type: "ZOOM_CHART", mode: "zoom_in", steps: 2 });
    const inspectHistory = rank > 2;
    if (inspectHistory) rawSteps.push({ type: "SCROLL_CHART", mode: "scroll_back", bars: 12 });
    rawSteps.push({ type: "CAPTURE_STATE" });
    if (inspectHistory) rawSteps.push({ type: "SCROLL_CHART", mode: "scroll_forward", bars: 12 });
  }

  rawSteps.push({ type: "SWITCH_TIMEFRAME", timeframe: activeTf });
  rawSteps.push({ type: "ZOOM_CHART", mode: "reset" });

  const validated = validateAutomationSequence(rawSteps, { maxSteps: 48 });
  return validated.ok ? validated.steps : [];
}

/**
 * Full-chart exploration across timeframes.
 */
export function buildFullChartExplorationSteps({
  workingTimeframe = "15m",
  timeframes = ANALYSIS_TIMEFRAMES
} = {}) {
  return buildMultiTimeframeExplorationSteps({
    workingTimeframe,
    timeframes
  });
}
