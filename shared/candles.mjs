import { matchInstrument, parseSymbolParts } from "./quote-decoder.mjs";

export const MAX_CANDLES_PER_SERIES = 500;

const MAX_SANE_PRICE = 1e12;
const MAX_SANE_VOLUME = 1e15;

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Normalizes a TradingView bar tuple ({ v: [t,o,h,l,c,vol] } or [t,o,h,l,c,vol])
 * or candle object into { timestamp, open, high, low, close, volume }.
 * Returns null for malformed records or TradingView placeholder sentinels.
 */
export function normalizeCandle(raw) {
  if (!raw || typeof raw !== "object") return null;

  let timestamp;
  let open;
  let high;
  let low;
  let close;
  let volume;

  if (Array.isArray(raw)) {
    if (raw.length < 5) return null;
    timestamp = toFiniteNumber(raw[0]);
    open = toFiniteNumber(raw[1]);
    high = toFiniteNumber(raw[2]);
    low = toFiniteNumber(raw[3]);
    close = toFiniteNumber(raw[4]);
    volume = raw.length >= 6 ? toFiniteNumber(raw[5]) : null;
  } else if (Array.isArray(raw.v)) {
    const v = raw.v;
    if (v.length < 5) return null;
    timestamp = toFiniteNumber(v[0]);
    open = toFiniteNumber(v[1]);
    high = toFiniteNumber(v[2]);
    low = toFiniteNumber(v[3]);
    close = toFiniteNumber(v[4]);
    volume = v.length >= 6 ? toFiniteNumber(v[5]) : null;
  } else {
    timestamp = toFiniteNumber(raw.timestamp ?? raw.time ?? raw.t);
    open = toFiniteNumber(raw.open ?? raw.o);
    high = toFiniteNumber(raw.high ?? raw.h);
    low = toFiniteNumber(raw.low ?? raw.l);
    close = toFiniteNumber(raw.close ?? raw.c);
    volume = toFiniteNumber(raw.volume ?? raw.vol ?? raw.v);
  }

  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  if (!Number.isFinite(open) || open <= 0 || open > MAX_SANE_PRICE) return null;
  if (!Number.isFinite(high) || high <= 0 || high > MAX_SANE_PRICE) return null;
  if (!Number.isFinite(low) || low <= 0 || low > MAX_SANE_PRICE) return null;
  if (!Number.isFinite(close) || close <= 0 || close > MAX_SANE_PRICE) return null;
  if (high < low) return null;

  const validVolume = Number.isFinite(volume) && volume >= 0 && volume <= MAX_SANE_VOLUME
    ? volume
    : null;

  return {
    timestamp,
    open,
    high,
    low,
    close,
    volume: validVolume
  };
}

/**
 * Extracts and sorts ascending normalized candles from a TradingView series bar array.
 */
export function extractCandlesFromSeriesBars(bars) {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const byTs = new Map();
  for (const bar of bars) {
    const candle = normalizeCandle(bar);
    if (candle) {
      byTs.set(candle.timestamp, candle);
    }
  }
  if (byTs.size === 0) return [];
  return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Merges incoming historical or live candles into an ascending sorted array,
 * upserting same-timestamp forming candles and capping length to maxCandles.
 */
export function upsertCandles(existingCandles = [], incomingCandles = [], maxCandles = MAX_CANDLES_PER_SERIES) {
  const base = Array.isArray(existingCandles) ? existingCandles : [];
  const cap = Number.isFinite(maxCandles) && maxCandles > 0 ? Math.floor(maxCandles) : MAX_CANDLES_PER_SERIES;
  if (!Array.isArray(incomingCandles) || incomingCandles.length === 0) {
    return {
      candles: base.slice(-cap),
      insertedCount: 0,
      updatedCount: 0,
      latestCandle: base.length ? base[base.length - 1] : null
    };
  }

  // Fast path for sequential live updates on an already sorted candle buffer
  if (incomingCandles.length <= 2 && base.length > 0) {
    const normalizedBatch = incomingCandles.map(normalizeCandle).filter(Boolean);
    if (normalizedBatch.length === 0) {
      return {
        candles: base.slice(-cap),
        insertedCount: 0,
        updatedCount: 0,
        latestCandle: base[base.length - 1] || null
      };
    }
    const lastExisting = base[base.length - 1];
    if (normalizedBatch.every((c) => c.timestamp >= lastExisting.timestamp)) {
      const next = base.slice();
      let insertedCount = 0;
      let updatedCount = 0;
      for (const candle of normalizedBatch) {
        const tail = next[next.length - 1];
        if (tail && candle.timestamp === tail.timestamp) {
          next[next.length - 1] = candle;
          updatedCount++;
        } else if (!tail || candle.timestamp > tail.timestamp) {
          next.push(candle);
          insertedCount++;
        }
      }
      const trimmed = next.length > cap ? next.slice(next.length - cap) : next;
      return {
        candles: trimmed,
        insertedCount,
        updatedCount,
        latestCandle: trimmed.length ? trimmed[trimmed.length - 1] : null
      };
    }
  }

  const byTs = new Map();
  for (const item of base) {
    const c = normalizeCandle(item);
    if (c) byTs.set(c.timestamp, c);
  }
  let insertedCount = 0;
  let updatedCount = 0;
  for (const item of incomingCandles) {
    const c = normalizeCandle(item);
    if (!c) continue;
    if (byTs.has(c.timestamp)) updatedCount++;
    else insertedCount++;
    byTs.set(c.timestamp, c);
  }

  const merged = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
  const trimmed = merged.length > cap ? merged.slice(merged.length - cap) : merged;
  return {
    candles: trimmed,
    insertedCount,
    updatedCount,
    latestCandle: trimmed.length ? trimmed[trimmed.length - 1] : null
  };
}

export function buildCandleSeriesKey(symbol, timeframe = "UNKNOWN", exchange = "") {
  const parts = parseSymbolParts(symbol || "");
  const ex = (exchange || parts.exchange || "").trim().toUpperCase();
  const norm = parts.normalizedTicker || "UNKNOWN";
  const tf = String(timeframe || "UNKNOWN").trim() || "UNKNOWN";
  const marketKey = ex && norm !== "UNKNOWN" ? `${ex}:${norm}` : norm;
  return `${marketKey}::${tf}`;
}

/**
 * Modular multi-series OHLCV store isolated by (symbol, exchange, timeframe).
 * Designed so technical indicators and AI signal generators can consume getCandles() directly.
 */
export class CandleSeriesStore {
  constructor({ maxCandles = MAX_CANDLES_PER_SERIES } = {}) {
    this.maxCandles = Number.isFinite(maxCandles) && maxCandles > 0 ? Math.floor(maxCandles) : MAX_CANDLES_PER_SERIES;
    this.series = new Map();
    this.activeSymbol = "UNKNOWN";
    this.activeExchange = "";
    this.activeTimeframe = "UNKNOWN";
  }

  setContext({ symbol = "", exchange = "", timeframe = "" } = {}) {
    if (symbol && symbol !== "UNKNOWN") {
      const parts = parseSymbolParts(symbol);
      this.activeSymbol = parts.ticker || symbol.trim();
      if (exchange || parts.exchange) {
        this.activeExchange = (exchange || parts.exchange || "").trim().toUpperCase();
      }
    } else if (exchange) {
      this.activeExchange = exchange.trim().toUpperCase();
    }
    if (timeframe && timeframe !== "UNKNOWN") {
      this.activeTimeframe = String(timeframe).trim();
    }
  }

  #findMatchingEntry(symbol, timeframe, exchange = "") {
    if (!symbol || symbol === "UNKNOWN") return null;
    const tf = String(timeframe || "UNKNOWN").trim() || "UNKNOWN";
    const exactKey = buildCandleSeriesKey(symbol, tf, exchange);
    if (this.series.has(exactKey)) return this.series.get(exactKey);

    const querySym = exchange && !String(symbol).includes(":") ? `${exchange}:${symbol}` : symbol;
    for (const entry of this.series.values()) {
      if (entry.timeframe !== tf) continue;
      const entryFull = entry.exchange && !String(entry.symbol).includes(":")
        ? `${entry.exchange}:${entry.symbol}`
        : entry.symbol;
      if (matchInstrument(querySym, entryFull)) {
        return entry;
      }
    }
    return null;
  }

  ingestSeries({
    symbol = "",
    exchange = "",
    timeframe = "",
    seriesId = "",
    mode = "update",
    candles = []
  } = {}) {
    if (!symbol || symbol === "UNKNOWN" || !Array.isArray(candles)) {
      return { stored: false, count: 0, insertedCount: 0, updatedCount: 0, latestCandle: null };
    }
    const parts = parseSymbolParts(symbol);
    const cleanExchange = (exchange || parts.exchange || "").trim().toUpperCase();
    const cleanSymbol = parts.ticker || symbol.trim();
    const cleanTf = String(timeframe || this.activeTimeframe || "UNKNOWN").trim() || "UNKNOWN";
    const key = buildCandleSeriesKey(cleanSymbol, cleanTf, cleanExchange);

    // Upgrade an un-exchanged key (e.g. "AUDJPY::15m" -> "OANDA:AUDJPY::15m") without duplication
    let existing = this.series.get(key) || null;
    if (!existing) {
      const matched = this.#findMatchingEntry(cleanSymbol, cleanTf, cleanExchange);
      if (matched) {
        if (cleanExchange && !matched.exchange) {
          this.series.delete(matched.key);
          matched.key = key;
          matched.exchange = cleanExchange;
          this.series.set(key, matched);
        }
        existing = matched;
      }
    }

    const baseCandles = (mode === "replace" || mode === "snapshot")
      ? []
      : (existing?.candles || []);

    const { candles: nextCandles, insertedCount, updatedCount, latestCandle } = upsertCandles(
      baseCandles,
      candles,
      this.maxCandles
    );

    if (nextCandles.length === 0 && !existing) {
      return { stored: false, count: 0, insertedCount: 0, updatedCount: 0, latestCandle: null };
    }

    const entry = {
      key,
      symbol: cleanSymbol,
      exchange: cleanExchange || existing?.exchange || "",
      timeframe: cleanTf,
      seriesId: seriesId || existing?.seriesId || "",
      candles: nextCandles,
      updatedAt: Date.now()
    };
    this.series.set(key, entry);

    if (this.series.size > 12) {
      let oldestKey = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.series) {
        if (k !== key && v.updatedAt < oldestTs) {
          oldestTs = v.updatedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.series.delete(oldestKey);
    }

    return {
      stored: true,
      key,
      count: nextCandles.length,
      insertedCount,
      updatedCount,
      latestCandle
    };
  }

  getCandles(symbol = this.activeSymbol, timeframe = this.activeTimeframe, exchange = this.activeExchange) {
    const entry = this.#findMatchingEntry(symbol, timeframe, exchange);
    return entry ? entry.candles.slice() : [];
  }

  getLatestCandle(symbol = this.activeSymbol, timeframe = this.activeTimeframe, exchange = this.activeExchange) {
    const entry = this.#findMatchingEntry(symbol, timeframe, exchange);
    return entry && entry.candles.length ? entry.candles[entry.candles.length - 1] : null;
  }

  getMeta(symbol = this.activeSymbol, timeframe = this.activeTimeframe, exchange = this.activeExchange) {
    const entry = this.#findMatchingEntry(symbol, timeframe, exchange);
    const cleanSymbol = symbol && symbol !== "UNKNOWN" ? symbol : "UNKNOWN";
    const cleanTf = timeframe && timeframe !== "UNKNOWN" ? timeframe : "UNKNOWN";
    if (!entry) {
      return {
        symbol: cleanSymbol,
        exchange: exchange || "",
        timeframe: cleanTf,
        count: 0,
        oldestTimestamp: null,
        newestTimestamp: null,
        updatedAt: 0,
        source: "websocket"
      };
    }
    const len = entry.candles.length;
    return {
      symbol: entry.symbol,
      exchange: entry.exchange,
      timeframe: entry.timeframe,
      seriesId: entry.seriesId,
      count: len,
      oldestTimestamp: len ? entry.candles[0].timestamp : null,
      newestTimestamp: len ? entry.candles[len - 1].timestamp : null,
      updatedAt: entry.updatedAt,
      source: "websocket"
    };
  }

  clear() {
    this.series.clear();
  }
}

function calcEma(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) ema += values[i];
  ema /= period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return Number.isFinite(ema) ? ema : null;
}

function calcRsi(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

function calcAtr(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = Number(candles[i]?.high);
    const l = Number(candles[i]?.low);
    const pc = Number(candles[i - 1]?.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return Number.isFinite(atr) ? atr : null;
}

function calcEmaSeries(values, period) {
  if (!Array.isArray(values) || values.length < period) return [];
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) ema += values[i];
  ema /= period;
  const out = [{ index: period - 1, value: ema }];
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out.push({ index: i, value: ema });
  }
  return out;
}

function calcMacd(closes) {
  if (!Array.isArray(closes) || closes.length < 35) return null;
  const fastSeries = calcEmaSeries(closes, 12);
  const slowSeries = calcEmaSeries(closes, 26);
  const fastByIdx = new Map(fastSeries.map((e) => [e.index, e.value]));
  const macdLine = [];
  for (const s of slowSeries) {
    const f = fastByIdx.get(s.index);
    if (Number.isFinite(f)) macdLine.push(f - s.value);
  }
  const signalSeries = calcEmaSeries(macdLine, 9);
  if (!macdLine.length || !signalSeries.length) return null;
  const line = macdLine[macdLine.length - 1];
  const signal = signalSeries[signalSeries.length - 1].value;
  return {
    line,
    signal,
    histogram: line - signal
  };
}

/**
 * Computes technical indicator state, Fib levels, and Supply/Demand zones
 * directly from WebSocket OHLCV candles, separating loading (<15 candles) vs ready cleanly.
 */
export function computeCandleIndicators(candles) {
  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      loadState: "IDLE",
      ema20: null,
      ema50: null,
      rsi14: null,
      macd: null,
      atr14: null,
      swingHigh: null,
      swingLow: null,
      fib382: null,
      fib500: null,
      fib618: null,
      supplyZone: null,
      demandZone: null,
      structureBias: "NEUTRAL",
      bias: "NONE"
    };
  }
  const closes = candles.map((c) => Number(c?.close)).filter((n) => Number.isFinite(n) && n > 0);
  if (closes.length < 15) {
    return {
      loadState: "LOADING",
      ema20: null,
      ema50: null,
      rsi14: null,
      macd: null,
      atr14: null,
      swingHigh: null,
      swingLow: null,
      fib382: null,
      fib500: null,
      fib618: null,
      supplyZone: null,
      demandZone: null,
      structureBias: "NEUTRAL",
      bias: "LOADING"
    };
  }
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const rsi14 = calcRsi(closes, 14);
  const macd = calcMacd(closes);
  const atr14 = calcAtr(candles, 14);
  const last = closes[closes.length - 1];

  const lookback = candles.slice(-Math.min(80, candles.length));
  let swingHigh = -Infinity;
  let swingLow = Infinity;
  let swingHighIdx = -1;
  let swingLowIdx = -1;
  for (let i = 0; i < lookback.length; i++) {
    const h = Number(lookback[i]?.high);
    const l = Number(lookback[i]?.low);
    if (Number.isFinite(h) && h > swingHigh) { swingHigh = h; swingHighIdx = i; }
    if (Number.isFinite(l) && l < swingLow) { swingLow = l; swingLowIdx = i; }
  }
  const validSwings = Number.isFinite(swingHigh) && Number.isFinite(swingLow) && swingHigh > swingLow;
  const range = validSwings ? swingHigh - swingLow : 0;
  const zonePad = validSwings ? Math.max(atr14 ? atr14 * 0.4 : 0, range * 0.08) : 0;
  const isUpswing = swingLowIdx < swingHighIdx;
  const fib382 = validSwings ? (isUpswing ? swingHigh - range * 0.382 : swingLow + range * 0.382) : null;
  const fib500 = validSwings ? (isUpswing ? swingHigh - range * 0.5 : swingLow + range * 0.5) : null;
  const fib618 = validSwings ? (isUpswing ? swingHigh - range * 0.618 : swingLow + range * 0.618) : null;
  const supplyZone = validSwings ? { high: swingHigh, low: Number((swingHigh - zonePad).toFixed(6)) } : null;
  const demandZone = validSwings ? { high: Number((swingLow + zonePad).toFixed(6)), low: swingLow } : null;

  let structureBias = "NEUTRAL";
  if (lookback.length >= 12 && validSwings) {
    const mid = Math.floor(lookback.length / 2);
    const firstHalf = lookback.slice(0, mid);
    const secondHalf = lookback.slice(mid);
    const hi1 = Math.max(...firstHalf.map((c) => Number(c?.high)).filter(Number.isFinite));
    const lo1 = Math.min(...firstHalf.map((c) => Number(c?.low)).filter(Number.isFinite));
    const hi2 = Math.max(...secondHalf.map((c) => Number(c?.high)).filter(Number.isFinite));
    const lo2 = Math.min(...secondHalf.map((c) => Number(c?.low)).filter(Number.isFinite));
    if (hi2 > hi1 && lo2 >= lo1) structureBias = "BULLISH";
    else if (lo2 < lo1 && hi2 <= hi1) structureBias = "BEARISH";
  }

  let bias = "NEUTRAL";
  if (ema20 !== null) {
    const above20 = last > ema20;
    const below20 = last < ema20;
    const emaBull = ema50 === null || ema20 >= ema50;
    const emaBear = ema50 === null || ema20 <= ema50;
    const macdBull = !macd || macd.histogram >= 0;
    const macdBear = !macd || macd.histogram <= 0;
    if (above20 && emaBull && macdBull && (rsi14 === null || (rsi14 >= 50 && rsi14 <= 78))) {
      bias = "CONFIRMED_BUY";
    } else if (below20 && emaBear && macdBear && (rsi14 === null || (rsi14 <= 50 && rsi14 >= 22))) {
      bias = "CONFIRMED_SELL";
    } else if (above20 && emaBull && (rsi14 === null || rsi14 >= 48)) {
      bias = "CONFIRMED_BUY";
    } else if (below20 && emaBear && (rsi14 === null || rsi14 <= 52)) {
      bias = "CONFIRMED_SELL";
    }
  }
  return {
    loadState: ema20 !== null ? "READY" : "LOADING",
    ema20,
    ema50,
    rsi14: rsi14 !== null ? Math.round(rsi14 * 100) / 100 : null,
    macd,
    atr14,
    swingHigh: validSwings ? swingHigh : null,
    swingLow: validSwings ? swingLow : null,
    isUpswing,
    fib382,
    fib500,
    fib618,
    supplyZone,
    demandZone,
    structureBias,
    bias
  };
}
