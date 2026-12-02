// MultiTimeframeManager — keeps candle series and analysis separate per
// symbol/exchange/timeframe and combines higher-timeframe context with lower-timeframe entries.

import { matchInstrument, normalizeTimeframe, parseSymbolParts } from "./core.mjs";
import { CandleSeriesStore } from "./candles.mjs";
import { analyzeTimeframe } from "./technical-analysis.mjs";
import { analyzeSmcCandles } from "./smc-engine.mjs";

export const ANALYSIS_TIMEFRAMES = Object.freeze(["1m", "5m", "15m", "30m", "1h", "4h", "1D"]);
export const DEFAULT_SMC_TIMEFRAMES = Object.freeze(["1m", "5m", "15m", "1h", "4h", "1D"]);
export const SMC_TIMEFRAME_ROLES = Object.freeze({
  "1D": "Major market direction",
  "4h": "Higher-timeframe structure",
  "1h": "Intermediate structure",
  "15m": "Setup identification",
  "5m": "Entry confirmation",
  "1m": "Precision entry",
  "30m": "Intraday structure"
});
export const TIMEFRAME_HIERARCHY = Object.freeze([...ANALYSIS_TIMEFRAMES, "1W", "1MO"]);

const rank = (tf) => TIMEFRAME_HIERARCHY.indexOf(tf);

function directionOf(analysis) {
  const smcDir = String(analysis?.smc?.marketDirection || "").toUpperCase();
  if (smcDir === "STRONG_BULLISH") return "BULLISH";
  if (smcDir === "STRONG_BEARISH") return "BEARISH";
  const bias = analysis?.bias || "";
  if (bias === "CONFIRMED_BUY" || analysis?.structureBias === "BULLISH") return "BULLISH";
  if (bias === "CONFIRMED_SELL" || analysis?.structureBias === "BEARISH") return "BEARISH";
  if (smcDir === "WEAK_BULLISH") return "BULLISH";
  if (smcDir === "WEAK_BEARISH") return "BEARISH";
  return "NEUTRAL";
}

function roundLevel(n) {
  return Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : null;
}

export class MultiTimeframeManager {
  constructor({ timeframes = ANALYSIS_TIMEFRAMES, minimumBars = 15, smcConfig = {} } = {}) {
    this.timeframes = Array.from(new Set(
      (Array.isArray(timeframes) ? timeframes : ANALYSIS_TIMEFRAMES)
        .map((tf) => normalizeTimeframe(String(tf || ""), { tradingViewContext: true }))
        .filter((tf) => rank(tf) >= 0)
    )).sort((a, b) => rank(a) - rank(b));
    if (this.timeframes.length === 0) this.timeframes = [...ANALYSIS_TIMEFRAMES];
    this.minimumBars = Number.isFinite(minimumBars) && minimumBars > 0 ? Math.floor(minimumBars) : 15;
    this.smcConfig = smcConfig && typeof smcConfig === "object" ? { ...smcConfig } : {};
    this.store = new CandleSeriesStore();
    this.analyses = new Map();
    this.requested = new Set();
    this.unavailable = new Map();
    this.context = { symbol: "", exchange: "", timeframe: "" };
  }

  setTimeframes(timeframes) {
    const next = Array.from(new Set(
      (Array.isArray(timeframes) ? timeframes : ANALYSIS_TIMEFRAMES)
        .map((tf) => normalizeTimeframe(String(tf || ""), { tradingViewContext: true }))
        .filter((tf) => rank(tf) >= 0)
    )).sort((a, b) => rank(a) - rank(b));
    if (next.length > 0) this.timeframes = next;
    return this.timeframes.slice();
  }

  setSmcConfig(smcConfig = {}) {
    if (smcConfig && typeof smcConfig === "object") {
      this.smcConfig = { ...this.smcConfig, ...smcConfig };
    }
  }

  setContext({ symbol = "", exchange = "", timeframe = "" } = {}) {
    const nextSymbol = symbol || this.context.symbol;
    const currentFull = this.context.exchange && this.context.symbol && !String(this.context.symbol).includes(":")
      ? `${this.context.exchange}:${this.context.symbol}`
      : this.context.symbol;
    const suppliedTickerMatches = Boolean(nextSymbol && this.context.symbol && matchInstrument(currentFull, nextSymbol));
    const nextExchange = String(exchange || parseSymbolParts(nextSymbol).exchange || (suppliedTickerMatches ? this.context.exchange : ""))
      .trim().toUpperCase();
    const nextFull = nextExchange && nextSymbol && !String(nextSymbol).includes(":")
      ? `${nextExchange}:${nextSymbol}`
      : nextSymbol;
    const marketChanged = Boolean(
      this.context.symbol && nextSymbol && !matchInstrument(currentFull, nextFull)
    );
    if (marketChanged) {
      this.store.clear();
      this.analyses.clear();
      this.requested.clear();
      this.unavailable.clear();
      this.lastCombination = null;
    }
    if (nextSymbol) this.context.symbol = nextSymbol;
    if (nextExchange) this.context.exchange = nextExchange;
    if (timeframe) {
      const tf = normalizeTimeframe(String(timeframe), { tradingViewContext: true });
      if (rank(tf) >= 0) this.context.timeframe = tf;
    }
    this.store.setContext(this.context);
  }

  requestTimeframes(timeframes = this.timeframes) {
    for (const tf of timeframes) {
      const norm = normalizeTimeframe(String(tf || ""), { tradingViewContext: true });
      if (rank(norm) >= 0) {
        this.requested.add(norm);
        this.unavailable.delete(norm);
      }
    }
  }

  ingestSeries({ symbol = "", exchange = "", timeframe = "", candles = [], seriesId = "", mode = "update" } = {}) {
    const tf = normalizeTimeframe(String(timeframe || ""), { tradingViewContext: true });
    if (rank(tf) < 0) return { stored: false, reason: `Unsupported timeframe: ${timeframe}`, timeframe: tf };
    const sym = symbol || this.context.symbol;
    const ex = exchange || this.context.exchange;
    if (!sym) return { stored: false, reason: "Symbol is required before storing candles", timeframe: tf };
    if (!Array.isArray(candles) || candles.length === 0) {
      return { stored: false, reason: "No candles supplied", timeframe: tf };
    }
    this.setContext({ symbol: sym, exchange: ex, timeframe: tf });
    const result = this.store.ingestSeries({ symbol: sym, exchange: ex, timeframe: tf, seriesId, mode, candles });
    this.unavailable.delete(tf);
    this.analyses.delete(tf);
    return { ...result, timeframe: tf, symbol: sym, exchange: ex };
  }

  markUnavailable(timeframe, reason = "Data unavailable") {
    const tf = normalizeTimeframe(String(timeframe || ""), { tradingViewContext: true });
    if (rank(tf) < 0) return false;
    this.unavailable.set(tf, String(reason).slice(0, 160));
    this.analyses.delete(tf);
    return true;
  }

  getCandles(timeframe) {
    const tf = normalizeTimeframe(String(timeframe || ""), { tradingViewContext: true });
    if (rank(tf) < 0) return [];
    const meta = this.store.getMeta(this.context.symbol, tf, this.context.exchange);
    if (meta.count === 0 && this.context.symbol) {
      const fallback = this.store.getMeta(this.context.symbol, tf, "");
      if (fallback.count > 0) return this.store.getCandles(this.context.symbol, tf, "");
    }
    return this.store.getCandles(this.context.symbol, tf, this.context.exchange);
  }

  analyzeOne(timeframe) {
    const tf = normalizeTimeframe(String(timeframe || ""), { tradingViewContext: true });
    if (rank(tf) < 0) {
      return { timeframe: String(timeframe || "UNKNOWN"), available: false, reason: "Unsupported timeframe" };
    }
    const candles = this.getCandles(tf);
    if (candles.length < this.minimumBars) {
      const reason = this.unavailable.get(tf) || `Only ${candles.length} candle(s) captured on ${tf}; need at least ${this.minimumBars}`;
      const analysis = analyzeTimeframe(candles, { timeframe: tf, symbol: this.context.symbol, exchange: this.context.exchange });
      const result = { ...analysis, available: false, reason };
      this.analyses.set(tf, result);
      return result;
    }
    const analysis = analyzeTimeframe(candles, {
      timeframe: tf,
      symbol: this.context.symbol,
      exchange: this.context.exchange
    });
    const smc = analyzeSmcCandles(candles, {
      ...this.smcConfig,
      timeframe: tf,
      symbol: this.context.symbol,
      exchange: this.context.exchange
    });
    const enriched = { ...analysis, smc, role: SMC_TIMEFRAME_ROLES[tf] || "Chart analysis" };
    this.analyses.set(tf, enriched);
    return enriched;
  }

  analyzeAll() {
    const analyses = {};
    for (const tf of this.timeframes) analyses[tf] = this.analyzeOne(tf);
    this.lastCombination = this.combine(analyses);
    return analyses;
  }

  combine(analyses = Object.fromEntries(this.analyses)) {
    const available = this.timeframes.filter((tf) => analyses[tf]?.available);
    const unavailable = this.timeframes
      .filter((tf) => !analyses[tf]?.available)
      .map((tf) => ({ timeframe: tf, reason: analyses[tf]?.reason || "Not analyzed" }));

    const highTf = available.length ? available[available.length - 1] : null;
    const lowTf = available.length ? available[0] : null;
    const highDirection = highTf ? directionOf(analyses[highTf]) : "NEUTRAL";
    const higherTimeframeBias5 = highTf ? (analyses[highTf]?.smc?.marketDirection || "SIDEWAYS") : "SIDEWAYS";
    const lowDirection = lowTf ? directionOf(analyses[lowTf]) : "NEUTRAL";
    const conflicts = available
      .filter((tf) => tf !== highTf)
      .map((tf) => ({ timeframe: tf, direction: directionOf(analyses[tf]) }))
      .filter((x) => x.direction !== "NEUTRAL" && highDirection !== "NEUTRAL" && x.direction !== highDirection);
    const alignedCount = available.filter((tf) => directionOf(analyses[tf]) === highDirection && highDirection !== "NEUTRAL").length;
    const alignment = available.length < 2 || highDirection === "NEUTRAL"
      ? "INSUFFICIENT"
      : conflicts.length > 0 ? "CONFLICTING" : "ALIGNED";

    const levelMap = new Map();
    for (const tf of available) {
      const a = analyses[tf];
      for (const level of a.marketStructure?.supportLevels || []) {
        const k = roundLevel(level);
        if (k !== null && !levelMap.has(k)) levelMap.set(k, { price: k, type: "SUPPORT", timeframes: [tf] });
        else if (levelMap.has(k) && !levelMap.get(k).timeframes.includes(tf)) levelMap.get(k).timeframes.push(tf);
      }
      for (const level of a.marketStructure?.resistanceLevels || []) {
        const k = roundLevel(level);
        if (k !== null && !levelMap.has(k)) levelMap.set(k, { price: k, type: "RESISTANCE", timeframes: [tf] });
        else if (levelMap.has(k) && !levelMap.get(k).timeframes.includes(tf)) levelMap.get(k).timeframes.push(tf);
      }
    }
    const keyLevels = Array.from(levelMap.values())
      .sort((a, b) => b.timeframes.length - a.timeframes.length || a.price - b.price)
      .slice(0, 10);

    let confidenceBoost = 0;
    if (alignment === "ALIGNED") confidenceBoost = Math.min(12, 4 * Math.max(0, alignedCount - 1));
    if (alignment === "CONFLICTING") confidenceBoost = -Math.min(12, 4 * conflicts.length);

    const summary = available.length === 0
      ? "No timeframe has enough captured candles for multi-timeframe analysis."
      : `${available.length}/${this.timeframes.length} timeframe(s) analyzed. Higher ${highTf} is ${highDirection.toLowerCase()}; lower ${lowTf} is ${lowDirection.toLowerCase()}; ${alignment.toLowerCase()}.`;

    return {
      availableTimeframes: available,
      unavailableTimeframes: unavailable,
      higherTimeframe: highTf,
      higherTimeframeDirection: highDirection,
      higherTimeframeBias5,
      lowerTimeframe: lowTf,
      lowerTimeframeDirection: lowDirection,
      alignment,
      conflicts,
      alignedCount,
      keyLevels,
      confidenceBoost,
      summary,
      generatedAt: Date.now()
    };
  }

  getCoverage() {
    return this.timeframes.map((tf) => {
      const analysis = this.analyses.get(tf);
      if (analysis?.available) {
        return { timeframe: tf, status: "ANALYZED", barCount: analysis.barCount, bias: directionOf(analysis) };
      }
      const reason = this.unavailable.get(tf) || analysis?.reason || (this.requested.has(tf) ? "Awaiting candle capture" : "Not requested");
      return {
        timeframe: tf,
        status: this.requested.has(tf) ? "UNAVAILABLE" : "NOT_REQUESTED",
        barCount: this.getCandles(tf).length,
        bias: "UNAVAILABLE",
        reason
      };
    });
  }

  snapshot() {
    const analyses = Object.fromEntries(this.analyses);
    return {
      context: { ...this.context },
      analyzedTimeframes: Object.keys(analyses),
      analyses,
      coverage: this.getCoverage(),
      combination: this.combine(analyses)
    };
  }

  reset() {
    this.store.clear();
    this.analyses.clear();
    this.unavailable.clear();
    this.requested.clear();
    this.lastCombination = null;
    this.context = { symbol: "", exchange: "", timeframe: "" };
  }
}
