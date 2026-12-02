// TechnicalAnalysisEngine — locally calculates indicators from captured OHLCV.
// Every value returned here is explicitly local math, never a TradingView chart study.

import { computeCandleIndicators } from "./candles.mjs";
import { analyzeMarketStructure, detectCandlestickPattern } from "./market-structure.mjs";

export const MIN_ANALYSIS_BARS = 15;

const r6 = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);

function emaSeries(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) ema += values[i];
  ema /= period;
  for (let i = period; i < values.length; i++) ema = values[i] * k + ema * (1 - k);
  return Number.isFinite(ema) ? ema : null;
}

export function calculateEmaLevels(closes) {
  return {
    ema20: emaSeries(closes, 20),
    ema50: emaSeries(closes, 50),
    ema100: emaSeries(closes, 100),
    ema200: emaSeries(closes, 200)
  };
}

export function calculateBollingerBands(closes, period = 20, multiplier = 2) {
  const window = Array.isArray(closes) ? closes.slice(-period) : [];
  if (window.length < period) return null;
  const mean = window.reduce((a, b) => a + b, 0) / period;
  const variance = window.reduce((sum, v) => sum + (v - mean) ** 2, 0) / period;
  const sd = Math.sqrt(variance);
  const upper = mean + multiplier * sd;
  const lower = mean - multiplier * sd;
  const width = upper - lower;
  return {
    upper: r6(upper),
    middle: r6(mean),
    lower: r6(lower),
    bandwidth: r6(width),
    percentB: width > 0 ? r6((closes[closes.length - 1] - lower) / width) : null,
    squeeze: width > 0 && width / mean < 0.04
  };
}

export function calculateVwap(candles) {
  const bars = Array.isArray(candles)
    ? candles.filter((c) => [c?.high, c?.low, c?.close, c?.volume].every(Number.isFinite) && c.volume > 0)
    : [];
  if (bars.length === 0) return null;
  let pv = 0;
  let volume = 0;
  for (const c of bars) {
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    volume += c.volume;
  }
  if (volume <= 0) return null;
  const vwap = pv / volume;
  const last = bars[bars.length - 1].close;
  return { value: r6(vwap), distancePct: vwap > 0 ? r6(((last - vwap) / vwap) * 100) : null, samples: bars.length };
}

export function calculateVolumeProfile(candles) {
  const bars = Array.isArray(candles) ? candles.filter((c) => Number.isFinite(c?.volume)) : [];
  if (bars.length === 0) {
    return { available: false, last: null, avg20: null, spikeRatio: null, spike: false, confirmation: "UNAVAILABLE" };
  }
  const volumes = bars.map((c) => c.volume);
  const last = volumes[volumes.length - 1];
  const avgWindow = volumes.slice(-20);
  const avg20 = avgWindow.reduce((a, b) => a + b, 0) / avgWindow.length;
  const spikeRatio = avg20 > 0 ? last / avg20 : null;
  const spike = spikeRatio !== null && spikeRatio >= 1.8;
  const c = bars[bars.length - 1];
  const bullishBar = Number.isFinite(c?.close) && Number.isFinite(c?.open) && c.close > c.open;
  const bearishBar = Number.isFinite(c?.close) && Number.isFinite(c?.open) && c.close < c.open;
  let confirmation = "UNAVAILABLE";
  if (spike && bullishBar) confirmation = "CONFIRMING";
  else if (spike && bearishBar) confirmation = "DIVERGENT";
  else if (spikeRatio !== null && spikeRatio < 0.6) confirmation = "WEAK";
  return {
    available: true,
    last: r6(last),
    avg20: r6(avg20),
    spikeRatio: r6(spikeRatio),
    spike,
    confirmation
  };
}

function collectEvidence(last, indicators, structure, pattern, bias) {
  const supporting = [];
  const contradicting = [];
  const e = indicators;
  if (e.ema20 !== null && e.ema50 !== null) {
    const aligned = last > e.ema20 && e.ema20 > e.ema50 ? "BULLISH" : last < e.ema20 && e.ema20 < e.ema50 ? "BEARISH" : null;
    if (aligned) (aligned === bias ? supporting : contradicting).push(`EMA stack ${aligned.toLowerCase()}`);
  }
  if (Number.isFinite(e.rsi14)) {
    if (e.rsi14 >= 50 && e.rsi14 <= 78) supporting.push(`RSI ${e.rsi14} in bullish range`);
    else if (e.rsi14 <= 50 && e.rsi14 >= 22) supporting.push(`RSI ${e.rsi14} in bearish range`);
    else if (e.rsi14 > 78) contradicting.push(`RSI ${e.rsi14} overbought`);
    else if (e.rsi14 < 22) contradicting.push(`RSI ${e.rsi14} oversold`);
  }
  if (e.macd && Number.isFinite(e.macd.histogram)) {
    const macdBias = e.macd.histogram >= 0 ? "BULLISH" : "BEARISH";
    (macdBias === bias ? supporting : contradicting).push(`MACD histogram ${macdBias.toLowerCase()}`);
  }
  if (e.bollinger && Number.isFinite(e.bollinger.percentB)) {
    const pb = e.bollinger.percentB;
    if (pb > 1) contradicting.push("price above upper Bollinger Band");
    else if (pb < 0) contradicting.push("price below lower Bollinger Band");
    else supporting.push(`price inside Bollinger Bands (percent B ${pb})`);
  }
  if (e.vwap && Number.isFinite(e.vwap.distancePct)) {
    const vBias = e.vwap.distancePct >= 0 ? "BULLISH" : "BEARISH";
    (vBias === bias ? supporting : contradicting).push(`price ${Math.abs(e.vwap.distancePct)}% ${vBias === "BULLISH" ? "above" : "below"} VWAP`);
  }
  if (e.volume.spike) {
    const vBias = e.volume.confirmation === "CONFIRMING" ? "BULLISH" : e.volume.confirmation === "DIVERGENT" ? "BEARISH" : null;
    if (vBias) (vBias === bias ? supporting : contradicting).push(`volume spike (${e.volume.spikeRatio}x avg)`);
  }
  if (structure.available && structure.structure !== "NEUTRAL") {
    (structure.structure === bias ? supporting : contradicting).push(`market structure ${structure.structure.toLowerCase()}`);
  }
  const lastBos = structure.breakOfStructure?.at(-1);
  if (lastBos) (lastBos.direction === bias ? supporting : contradicting).push(`${lastBos.type} ${lastBos.direction.toLowerCase()}`);
  if (pattern.bias !== "NONE" && pattern.name !== "none") {
    (pattern.bias === bias ? supporting : contradicting).push(`${pattern.name} candlestick`);
  }
  return { supporting: supporting.slice(0, 8), contradicting: contradicting.slice(0, 8) };
}

/**
 * Runs a complete local technical analysis for one timeframe.
 * `available: false` means there is not enough authentic candle data; all values
 * that cannot be computed stay null instead of being estimated.
 */
export function analyzeTimeframe(candles, { timeframe = "UNKNOWN", symbol = "", exchange = "" } = {}) {
  const bars = Array.isArray(candles) ? candles : [];
  const base = computeCandleIndicators(bars);
  const closes = bars.map((c) => Number(c?.close)).filter(Number.isFinite);
  const structure = analyzeMarketStructure(bars);
  const pattern = detectCandlestickPattern(bars);
  const ema = calculateEmaLevels(closes);
  const indicators = {
    ema20: base.ema20 ?? ema.ema20,
    ema50: base.ema50 ?? ema.ema50,
    ema100: ema.ema100,
    ema200: ema.ema200,
    rsi14: base.rsi14,
    macd: base.macd,
    atr14: base.atr14,
    bollinger: calculateBollingerBands(closes),
    vwap: calculateVwap(bars),
    volume: calculateVolumeProfile(bars)
  };
  const available = bars.length >= MIN_ANALYSIS_BARS && base.loadState === "READY";
  const bias = available ? base.bias : "UNAVAILABLE";
  const last = closes.length ? closes[closes.length - 1] : null;
  const evidence = available
    ? collectEvidence(last, indicators, structure, pattern, bias === "CONFIRMED_BUY" ? "BULLISH" : bias === "CONFIRMED_SELL" ? "BEARISH" : "NEUTRAL")
    : { supporting: [], contradicting: [] };

  return {
    timeframe,
    symbol,
    exchange,
    available,
    reason: available ? null : `Requires at least ${MIN_ANALYSIS_BARS} candles on ${timeframe}`,
    barCount: bars.length,
    lastPrice: r6(last),
    indicatorSource: "local_ohlcv",
    loadState: base.loadState,
    bias,
    structureBias: base.structureBias,
    indicators,
    marketStructure: structure,
    candlestick: pattern,
    evidence,
    supplyZone: base.supplyZone,
    demandZone: base.demandZone,
    fib382: base.fib382,
    fib500: base.fib500,
    fib618: base.fib618,
    swingHigh: base.swingHigh,
    swingLow: base.swingLow,
    isUpswing: base.isUpswing
  };
}

/**
 * Returns true when an AI or status string means no TradingView chart studies are visible.
 */
export function isNoChartIndicatorText(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  return /^(?:NONE(?:\s+DETECTED.*)?|NO\s+(?:VISIBLE\s+)?INDICATORS.*|UNAVAILABLE|N\/A)$/i.test(t);
}

function fmtIndicatorNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const abs = Math.abs(n);
  if (abs >= 100) return n.toFixed(2);
  if (abs >= 0.01) return n.toFixed(3);
  return n.toFixed(5);
}

/**
 * Formats locally computed OHLCV indicators for display and AI prompts without ever
 * claiming them as TradingView chart-applied studies.
 */
export function formatLocalIndicatorSummary(snapshot) {
  if (!snapshot || !snapshot.available) return "";
  const ind = snapshot.indicators || {};
  const parts = [];
  if (Number.isFinite(ind.ema20)) parts.push(`EMA20 ${fmtIndicatorNumber(ind.ema20)}`);
  if (Number.isFinite(ind.ema50)) parts.push(`EMA50 ${fmtIndicatorNumber(ind.ema50)}`);
  if (Number.isFinite(ind.rsi14)) parts.push(`RSI14 ${Number(ind.rsi14).toFixed(1)}`);
  const macdHist = Number.isFinite(ind.macdHistogram)
    ? ind.macdHistogram
    : Number.isFinite(ind.macd?.histogram)
      ? ind.macd.histogram
      : null;
  if (macdHist !== null) {
    parts.push(`MACD ${macdHist >= 0 ? "+" : ""}${fmtIndicatorNumber(macdHist)}`);
  }
  if (Number.isFinite(ind.atr14)) parts.push(`ATR14 ${fmtIndicatorNumber(ind.atr14)}`);
  const bb = ind.bollinger;
  if (bb && Number.isFinite(bb.lower) && Number.isFinite(bb.upper)) {
    parts.push(`BB ${fmtIndicatorNumber(bb.lower)}-${fmtIndicatorNumber(bb.upper)}${bb.squeeze ? " (squeeze)" : ""}`);
  }
  const vwapVal = Number.isFinite(ind.vwap) ? ind.vwap : Number.isFinite(ind.vwap?.value) ? ind.vwap.value : null;
  if (vwapVal !== null) parts.push(`VWAP ${fmtIndicatorNumber(vwapVal)}`);
  const volState = ind.volumeConfirmation || ind.volume?.confirmation;
  if (volState && volState !== "UNAVAILABLE") parts.push(`Vol ${volState}`);
  if (!parts.length) return "";
  const tf = snapshot.timeframe && snapshot.timeframe !== "UNKNOWN" ? snapshot.timeframe : "active";
  const bars = Number.isFinite(snapshot.barCount) && snapshot.barCount > 0 ? `, ${snapshot.barCount} bars` : "";
  return `Local OHLCV (${tf}${bars}): ${parts.join(" | ")}`;
}
