// Twelve Data API adapter + Fast Scalping multi-timeframe analysis engine.
// Pure, zero-dependency module reusable from Node server and unit tests.
// Uses authentic OHLCV candles from Twelve Data; never fabricates prices or levels.

import {
  normalizeTimeframe,
  inferInstrumentProfile,
  validateTradePlan,
  priceTickSize
} from "./core.mjs";
import { analyzeTimeframe } from "./technical-analysis.mjs";
import { analyzeSmcCandles } from "./smc-engine.mjs";
import { analyzeStrategyRadar } from "./strategy-radar.mjs";
import { MultiTimeframeManager } from "./multi-timeframe.mjs";

export const TWELVE_DATA_BASE_URL = "https://api.twelvedata.com";

export const ALLOWED_TD_INTERVALS = Object.freeze({
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "30m": "30min",
  "1h": "1h",
  "4h": "4h",
  "1D": "1day"
});

export const TD_CACHE_TTL_MS = Object.freeze({
  "1m": 8_000,
  "5m": 25_000,
  "15m": 90_000,
  "30m": 180_000,
  "1h": 300_000,
  "4h": 600_000,
  "1D": 1_800_000
});

export const SCALP_PRESETS = Object.freeze([
  { label: "EUR/USD", symbol: "EUR/USD", assetClass: "FOREX" },
  { label: "GBP/USD", symbol: "GBP/USD", assetClass: "FOREX" },
  { label: "USD/JPY", symbol: "USD/JPY", assetClass: "FOREX" },
  { label: "XAU/USD", symbol: "XAU/USD", assetClass: "COMMODITY" },
  { label: "BTC/USD", symbol: "BTC/USD", assetClass: "CRYPTO" },
  { label: "AAPL", symbol: "AAPL", assetClass: "EQUITY" }
]);

const KNOWN_SIX_CHAR_PAIRS = new Set([
  "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD",
  "EURJPY", "GBPJPY", "AUDJPY", "EURGBP", "EURAUD", "EURCAD", "GBPAUD",
  "XAUUSD", "XAGUSD", "BTCUSD", "ETHUSD", "SOLUSD", "XRPUSD", "BNBUSD"
]);

const SYMBOL_ALLOWLIST_RE = /^[A-Za-z0-9._:/-]{1,24}$/;

/**
 * Normalizes user/TradingView symbol formats into a safe Twelve Data symbol.
 * Returns { ok: true, symbol, exchange, display } or { ok: false, error }.
 */
export function normalizeTwelveDataSymbol(raw) {
  const trimmed = String(raw || "").trim().toUpperCase();
  if (!trimmed) {
    return { ok: false, error: "Enter a market symbol (for example EUR/USD, XAU/USD, BTC/USD, or AAPL)." };
  }
  if (!SYMBOL_ALLOWLIST_RE.test(trimmed)) {
    return { ok: false, error: "Symbol contains unsupported characters. Use letters, numbers, '/', ':', '.', or '-'." };
  }

  let exchange = "";
  let body = trimmed;

  if (trimmed.includes(":")) {
    const [left, right, ...rest] = trimmed.split(":");
    if (rest.length > 0 || !left || !right) {
      return { ok: false, error: "Invalid exchange:symbol format." };
    }
    // Twelve Data expects Indian equities as SYMBOL:NSE or SYMBOL:BSE.
    if (left === "NSE" || left === "BSE") {
      return { ok: true, symbol: `${right}:${left}`, exchange: left, display: `${left}:${right}` };
    }
    if (right === "NSE" || right === "BSE") {
      return { ok: true, symbol: `${left}:${right}`, exchange: right, display: `${right}:${left}` };
    }
    // Crypto/FX exchange prefixes (e.g. BINANCE:BTCUSDT, OANDA:EURUSD)
    exchange = left;
    body = right;
  }

  // Convert trailing USDT crypto pairs to USD for Twelve Data broad support.
  if (/^[A-Z]{2,6}USDT$/.test(body)) {
    const base = body.slice(0, -4);
    const pair = `${base}/USD`;
    return { ok: true, symbol: pair, exchange: exchange || "CRYPTO", display: pair };
  }

  if (body.includes("/")) {
    const [base, quote, ...rest] = body.split("/");
    if (rest.length > 0 || !base || !quote) {
      return { ok: false, error: "Invalid pair format. Use BASE/QUOTE (for example EUR/USD)." };
    }
    const pair = `${base}/${quote}`;
    return { ok: true, symbol: pair, exchange, display: pair };
  }

  if (KNOWN_SIX_CHAR_PAIRS.has(body)) {
    const pair = `${body.slice(0, 3)}/${body.slice(3, 6)}`;
    return { ok: true, symbol: pair, exchange, display: pair };
  }

  return { ok: true, symbol: body, exchange, display: exchange ? `${exchange}:${body}` : body };
}

/**
 * Maps internal timeframe codes (1m, 5m, 15m, 1h, 4h, 1D) to Twelve Data intervals.
 */
export function mapTimeframeToTwelveData(tf) {
  const raw = String(tf || "").trim();
  if (ALLOWED_TD_INTERVALS[raw]) return ALLOWED_TD_INTERVALS[raw];
  const lower = raw.toLowerCase();
  if (lower === "1min" || lower === "1m") return "1min";
  if (lower === "5min" || lower === "5m") return "5min";
  if (lower === "15min" || lower === "15m") return "15min";
  if (lower === "30min" || lower === "30m") return "30min";
  if (lower === "1h" || lower === "60m" || lower === "60min") return "1h";
  if (lower === "4h" || lower === "240m") return "4h";
  if (lower === "1d" || lower === "1day" || lower === "d") return "1day";
  const norm = normalizeTimeframe(raw, { tradingViewContext: true });
  return ALLOWED_TD_INTERVALS[norm] || null;
}

/**
 * Returns the fast multi-timeframe triad for scalping vs intraday analysis.
 */
export function getScalpingTimeframes(entryTf = "1m", mode = "SCALPING") {
  const normalizedEntry = (() => {
    const raw = String(entryTf || "").trim().toLowerCase();
    if (raw === "1m" || raw === "1min") return "1m";
    if (raw === "5m" || raw === "5min") return "5m";
    if (raw === "15m" || raw === "15min") return "15m";
    if (raw === "30m" || raw === "30min") return "30m";
    if (raw === "1h" || raw === "60m") return "1h";
    return mode === "INTRADAY" ? "5m" : "1m";
  })();

  if (mode === "INTRADAY") {
    return {
      entry: normalizedEntry === "1m" ? "5m" : normalizedEntry,
      setup: normalizedEntry === "15m" ? "1h" : "15m",
      bias: normalizedEntry === "15m" ? "4h" : "1h"
    };
  }

  if (normalizedEntry === "1m") return { entry: "1m", setup: "5m", bias: "15m" };
  if (normalizedEntry === "5m") return { entry: "5m", setup: "15m", bias: "1h" };
  if (normalizedEntry === "15m") return { entry: "15m", setup: "1h", bias: "4h" };
  if (normalizedEntry === "30m") return { entry: "30m", setup: "1h", bias: "4h" };
  return { entry: "1h", setup: "4h", bias: "1D" };
}

function parseTimestampMs(datetimeStr) {
  if (!datetimeStr) return null;
  const s = String(datetimeStr).trim();
  if (!s) return null;
  // Twelve Data returns "YYYY-MM-DD HH:MM:SS" (UTC) or "YYYY-MM-DD".
  const iso = s.includes("T") ? s : s.includes(" ") ? s.replace(" ", "T") + "Z" : s + "T00:00:00Z";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Parses a Twelve Data /time_series JSON response into ascending chronological OHLCV bars.
 */
export function parseTwelveDataTimeSeries(payload, { symbol = "", timeframe = "1m" } = {}) {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Empty response from Twelve Data." };
  }
  if (payload.status === "error" || (payload.code && Number(payload.code) >= 400)) {
    const code = Number(payload.code) || 400;
    const msg = String(payload.message || "Twelve Data returned an error.");
    return { ok: false, code, error: msg };
  }
  const values = Array.isArray(payload.values) ? payload.values : null;
  if (!values || values.length === 0) {
    return { ok: false, code: 404, error: `No candle data returned for ${symbol || "symbol"} (${timeframe}).` };
  }

  const parsed = [];
  for (const row of values) {
    const open = Number(row?.open);
    const high = Number(row?.high);
    const low = Number(row?.low);
    const close = Number(row?.close);
    if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;
    const volumeRaw = Number(row?.volume);
    const volume = Number.isFinite(volumeRaw) && volumeRaw >= 0 ? volumeRaw : 0;
    const timestamp = parseTimestampMs(row?.datetime);
    if (timestamp === null) continue;
    parsed.push({
      time: timestamp,
      timestamp,
      open,
      high,
      low,
      close,
      volume,
      datetime: String(row.datetime)
    });
  }

  if (parsed.length === 0) {
    return { ok: false, code: 422, error: `Could not parse valid OHLC bars for ${symbol || "symbol"} (${timeframe}).` };
  }

  // Twelve Data returns newest-first; sort ascending and deduplicate timestamps.
  parsed.sort((a, b) => a.timestamp - b.timestamp);
  const deduped = [];
  for (const bar of parsed) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timestamp === bar.timestamp) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  return {
    ok: true,
    meta: {
      symbol: String(payload.meta?.symbol || symbol || ""),
      exchange: String(payload.meta?.exchange || ""),
      currency: String(payload.meta?.currency || payload.meta?.currency_quote || ""),
      type: String(payload.meta?.type || ""),
      interval: String(payload.meta?.interval || timeframe),
      timeframe
    },
    candles: deduped
  };
}

function emaLast(values, period) {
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

function emaPrevAndLast(values, period) {
  if (!Array.isArray(values) || values.length < period + 1) {
    const last = emaLast(values, period);
    return { prev: null, last };
  }
  const prev = emaLast(values.slice(0, -1), period);
  const last = emaLast(values, period);
  return { prev, last };
}

export function computeFastScalpingEmas(closes) {
  const arr = Array.isArray(closes) ? closes.filter((n) => Number.isFinite(n) && n > 0) : [];
  const e9 = emaPrevAndLast(arr, 9);
  const e21 = emaPrevAndLast(arr, 21);
  const e50 = emaPrevAndLast(arr, 50);
  const e200 = emaLast(arr, 200);
  const crossUp = e9.prev !== null && e21.prev !== null && e9.last !== null && e21.last !== null &&
    e9.prev <= e21.prev && e9.last > e21.last;
  const crossDown = e9.prev !== null && e21.prev !== null && e9.last !== null && e21.last !== null &&
    e9.prev >= e21.prev && e9.last < e21.last;
  return {
    ema9: e9.last,
    ema21: e21.last,
    ema50: e50.last,
    ema200: e200,
    ema9Slope: e9.prev !== null && e9.last !== null ? e9.last - e9.prev : null,
    ema21Slope: e21.prev !== null && e21.last !== null ? e21.last - e21.prev : null,
    crossUp,
    crossDown
  };
}

function roundToPrecision(value, profile) {
  if (!Number.isFinite(value)) return null;
  const tick = priceTickSize(value, profile);
  if (!Number.isFinite(tick) || tick <= 0) return Math.round(value * 1e5) / 1e5;
  const decimals = Math.max(0, Math.min(8, Math.round(-Math.log10(tick))));
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function directionLabel(tech, fastEmas) {
  const bias = String(tech?.bias || "").toUpperCase();
  if (bias === "CONFIRMED_BUY") return "BULLISH";
  if (bias === "CONFIRMED_SELL") return "BEARISH";
  if (tech?.structureBias === "BULLISH") return "BULLISH";
  if (tech?.structureBias === "BEARISH") return "BEARISH";
  if (fastEmas?.ema9 !== null && fastEmas?.ema21 !== null && Number.isFinite(tech?.lastPrice)) {
    if (tech.lastPrice > fastEmas.ema9 && fastEmas.ema9 > fastEmas.ema21) return "BULLISH";
    if (tech.lastPrice < fastEmas.ema9 && fastEmas.ema9 < fastEmas.ema21) return "BEARISH";
  }
  return "NEUTRAL";
}

function findRecentMicroSwing(candles, side, lookback = 8) {
  const slice = candles.slice(-lookback - 1, -1);
  if (!slice.length) return null;
  if (side === "BUY") return Math.min(...slice.map((c) => c.low));
  return Math.max(...slice.map((c) => c.high));
}

function formatNum(value, profile) {
  if (!Number.isFinite(value)) return "—";
  const rounded = roundToPrecision(value, profile);
  return String(rounded);
}

/**
 * Runs fast multi-timeframe scalping analysis on authentic Twelve Data candles
 * and returns a status payload compatible with sidepanel/panel.js updateState().
 */
export function analyzeScalpingSetup({
  symbol = "",
  exchange = "",
  entryTf = "1m",
  setupTf = "5m",
  biasTf = "15m",
  mode = "SCALPING",
  seriesByTf = {},
  minRiskReward = 1.5,
  riskPercent = 1,
  useClosedCandles = true,
  latencyMs = 0,
  cacheHits = [],
  creditsUsed = 0,
  now = Date.now()
} = {}) {
  const entrySeries = seriesByTf[entryTf];
  const entryRaw = Array.isArray(entrySeries?.candles) ? entrySeries.candles : [];
  if (entryRaw.length < 15) {
    return {
      ok: false,
      error: `Not enough ${entryTf} candles returned for ${symbol} (${entryRaw.length}/15 required).`
    };
  }

  // Use closed candles by default for reliable signals while keeping latest close as live price.
  const latestBar = entryRaw[entryRaw.length - 1];
  const prevBar = entryRaw[entryRaw.length - 2] || latestBar;
  const currentPrice = Number(latestBar.close);
  const resolvedExchange = exchange || entrySeries?.meta?.exchange || "";
  const profile = inferInstrumentProfile({
    symbol,
    exchange: resolvedExchange,
    price: currentPrice
  });

  const analysisCandles = (useClosedCandles && entryRaw.length >= 22)
    ? entryRaw.slice(0, -1)
    : entryRaw;

  const entryTech = analyzeTimeframe(analysisCandles, {
    timeframe: entryTf,
    symbol,
    exchange: resolvedExchange
  });
  const closes = analysisCandles.map((c) => c.close);
  const fastEmas = computeFastScalpingEmas(closes);

  const smc = analyzeSmcCandles(analysisCandles, {
    timeframe: entryTf,
    symbol,
    exchange: resolvedExchange,
    minRiskReward,
    provisional: !useClosedCandles
  });
  const strategyRadar = analyzeStrategyRadar(analysisCandles, { smc });

  // Multi-timeframe manager aggregates authentic higher-timeframe candles.
  const mtfManager = new MultiTimeframeManager({
    timeframes: [entryTf, setupTf, biasTf],
    minimumBars: 15
  });
  mtfManager.setContext({ symbol, exchange: resolvedExchange, timeframe: entryTf });
  for (const tf of [entryTf, setupTf, biasTf]) {
    const s = seriesByTf[tf];
    if (s && Array.isArray(s.candles) && s.candles.length >= 15) {
      mtfManager.ingestSeries({
        symbol,
        exchange: resolvedExchange,
        timeframe: tf,
        mode: "snapshot",
        candles: s.candles
      });
    } else {
      mtfManager.markUnavailable(tf, "Not fetched or insufficient candles");
    }
  }
  const mtfCombined = mtfManager.combine({ activeTimeframe: entryTf, currentPrice });

  const setupSeries = seriesByTf[setupTf];
  const setupTech = setupSeries?.candles?.length >= 15
    ? analyzeTimeframe(setupSeries.candles, { timeframe: setupTf, symbol, exchange: resolvedExchange })
    : null;
  const biasSeries = seriesByTf[biasTf];
  const biasTech = biasSeries?.candles?.length >= 15
    ? analyzeTimeframe(biasSeries.candles, { timeframe: biasTf, symbol, exchange: resolvedExchange })
    : null;

  const setupFastEmas = setupTech ? computeFastScalpingEmas(setupSeries.candles.map((c) => c.close)) : null;
  const biasFastEmas = biasTech ? computeFastScalpingEmas(biasSeries.candles.map((c) => c.close)) : null;

  const entryDir = directionLabel(entryTech, fastEmas);
  const setupDir = setupTech ? directionLabel(setupTech, setupFastEmas) : "NEUTRAL";
  const biasDir = biasTech ? directionLabel(biasTech, biasFastEmas) : "NEUTRAL";

  // Weighted fast scalping confluence scoring (-100 bearish to +100 bullish).
  let buyScore = 0;
  let sellScore = 0;
  const buyReasons = [];
  const sellReasons = [];
  const conflicts = [];

  const priceRef = analysisCandles[analysisCandles.length - 1].close;

  // 1. Fast EMA 9/21/50 micro-trend & crossover (core scalping momentum)
  if (fastEmas.ema9 !== null && fastEmas.ema21 !== null) {
    if (fastEmas.crossUp) {
      buyScore += 28;
      buyReasons.push(`Fresh EMA9/21 bullish crossover on ${entryTf}`);
    } else if (fastEmas.crossDown) {
      sellScore += 28;
      sellReasons.push(`Fresh EMA9/21 bearish crossover on ${entryTf}`);
    } else if (priceRef > fastEmas.ema9 && fastEmas.ema9 > fastEmas.ema21) {
      buyScore += 22;
      buyReasons.push(`Price above stacked EMA9 > EMA21 on ${entryTf}`);
    } else if (priceRef < fastEmas.ema9 && fastEmas.ema9 < fastEmas.ema21) {
      sellScore += 22;
      sellReasons.push(`Price below stacked EMA9 < EMA21 on ${entryTf}`);
    } else if (fastEmas.ema9 > fastEmas.ema21) {
      buyScore += 10;
    } else if (fastEmas.ema9 < fastEmas.ema21) {
      sellScore += 10;
    }
  }

  if (fastEmas.ema50 !== null) {
    if (priceRef > fastEmas.ema50) {
      buyScore += 12;
      buyReasons.push(`Holding above EMA50 (${formatNum(fastEmas.ema50, profile)})`);
    } else if (priceRef < fastEmas.ema50) {
      sellScore += 12;
      sellReasons.push(`Holding below EMA50 (${formatNum(fastEmas.ema50, profile)})`);
    }
  }

  // 2. RSI(14) momentum band (avoid extreme overbought/oversold chasing)
  const rsi = Number(entryTech.indicators?.rsi14);
  if (Number.isFinite(rsi)) {
    if (rsi >= 52 && rsi <= 72) {
      buyScore += 16;
      buyReasons.push(`RSI ${rsi.toFixed(1)} bullish momentum zone`);
    } else if (rsi <= 48 && rsi >= 28) {
      sellScore += 16;
      sellReasons.push(`RSI ${rsi.toFixed(1)} bearish momentum zone`);
    } else if (rsi > 75) {
      conflicts.push(`RSI ${rsi.toFixed(1)} overbought on ${entryTf} (pullback risk)`);
      buyScore -= 10;
    } else if (rsi < 25) {
      conflicts.push(`RSI ${rsi.toFixed(1)} oversold on ${entryTf} (bounce risk)`);
      sellScore -= 10;
    }
  }

  // 3. MACD histogram impulse
  const macdHist = Number(entryTech.indicators?.macd?.histogram);
  if (Number.isFinite(macdHist)) {
    if (macdHist > 0) {
      buyScore += 12;
      buyReasons.push(`MACD histogram positive on ${entryTf}`);
    } else if (macdHist < 0) {
      sellScore += 12;
      sellReasons.push(`MACD histogram negative on ${entryTf}`);
    }
  }

  // 4. Market structure (BOS / CHoCH / HH-HL / LH-LL)
  const struct = entryTech.marketStructure;
  if (struct?.available) {
    if (struct.structure === "BULLISH") {
      buyScore += 14;
      buyReasons.push(`Bullish structure (${entryTf})`);
    } else if (struct.structure === "BEARISH") {
      sellScore += 14;
      sellReasons.push(`Bearish structure (${entryTf})`);
    }
    const lastEvt = struct.changeOfCharacter?.at(-1) || struct.breakOfStructure?.at(-1);
    if (lastEvt?.direction === "BULLISH") {
      buyScore += 8;
      buyReasons.push(`${lastEvt.type} bullish break`);
    } else if (lastEvt?.direction === "BEARISH") {
      sellScore += 8;
      sellReasons.push(`${lastEvt.type} bearish break`);
    }
  }

  // 5. Higher-timeframe alignment (setupTf & biasTf)
  if (setupDir === "BULLISH") {
    buyScore += 14;
    buyReasons.push(`Setup ${setupTf} aligned bullish`);
  } else if (setupDir === "BEARISH") {
    sellScore += 14;
    sellReasons.push(`Setup ${setupTf} aligned bearish`);
  }
  if (biasDir === "BULLISH") {
    buyScore += 12;
    buyReasons.push(`Bias ${biasTf} bullish`);
  } else if (biasDir === "BEARISH") {
    sellScore += 12;
    sellReasons.push(`Bias ${biasTf} bearish`);
  }

  // 6. VWAP confirmation when volume exists
  const vwapDist = Number(entryTech.indicators?.vwap?.distancePct);
  if (Number.isFinite(vwapDist)) {
    if (vwapDist > 0) {
      buyScore += 8;
      buyReasons.push(`Trading ${Math.abs(vwapDist).toFixed(2)}% above VWAP`);
    } else if (vwapDist < 0) {
      sellScore += 8;
      sellReasons.push(`Trading ${Math.abs(vwapDist).toFixed(2)}% below VWAP`);
    }
  }

  // 7. SMC liquidity sweep bonus
  const sweepDir = smc?.lastSweep?.direction || "";
  if (sweepDir === "BULLISH" || /SELL_SIDE|SSL/i.test(String(smc?.lastSweep?.poolType || ""))) {
    buyScore += 10;
    buyReasons.push("Sell-side liquidity sweep reclaimed");
  } else if (sweepDir === "BEARISH" || /BUY_SIDE|BSL/i.test(String(smc?.lastSweep?.poolType || ""))) {
    sellScore += 10;
    sellReasons.push("Buy-side liquidity sweep rejected");
  }

  // 8. Volatility filter via ATR (avoid dead flat tape)
  const atr = Number(entryTech.indicators?.atr14);
  const atrValid = Number.isFinite(atr) && atr > 0;
  const atrPct = atrValid ? (atr / currentPrice) * 100 : 0;
  const tooFlat = !atrValid || atrPct < 0.005;

  // Threshold tuned for quick, disciplined scalping setups.
  const SCALP_MIN_SCORE = 54;
  const SCALP_MIN_LEAD = 20;

  let candidateDir = "WAIT";
  let rawScore = Math.max(buyScore, sellScore);
  let reasons = [];

  if (buyScore >= SCALP_MIN_SCORE && buyScore - sellScore >= SCALP_MIN_LEAD) {
    candidateDir = "BUY";
    rawScore = buyScore;
    reasons = buyReasons;
    if (biasDir === "BEARISH") conflicts.push(`Higher ${biasTf} bias is bearish (counter-trend scalp)`);
  } else if (sellScore >= SCALP_MIN_SCORE && sellScore - buyScore >= SCALP_MIN_LEAD) {
    candidateDir = "SELL";
    rawScore = sellScore;
    reasons = sellReasons;
    if (biasDir === "BULLISH") conflicts.push(`Higher ${biasTf} bias is bullish (counter-trend scalp)`);
  }

  if (tooFlat) {
    conflicts.push(`Volatility too low on ${entryTf} (ATR ${atrValid ? atrPct.toFixed(4) + "%" : "unavailable"})`);
  }

  // Block hard opposing bias conflict only on countertrend setups when weak.
  const strongHtfConflict =
    (candidateDir === "BUY" && biasDir === "BEARISH" && setupDir === "BEARISH") ||
    (candidateDir === "SELL" && biasDir === "BULLISH" && setupDir === "BULLISH");

  let signal = null;
  let direction = "WAIT";
  let waitReason = "";

  if (candidateDir !== "WAIT" && !tooFlat && !strongHtfConflict) {
    const microSwing = findRecentMicroSwing(analysisCandles, candidateDir, 8);
    const atrStopDist = atr * 1.35;
    const minStopDist = Math.max(atr * 0.65, priceTickSize(currentPrice, profile) * 3);
    const swingDist = microSwing !== null
      ? (candidateDir === "BUY" ? currentPrice - microSwing : microSwing - currentPrice) + atr * 0.2
      : atrStopDist;
    const stopDist = Math.max(minStopDist, Math.min(atr * 2.2, swingDist > 0 ? swingDist : atrStopDist));

    const stopLoss = roundToPrecision(
      candidateDir === "BUY" ? currentPrice - stopDist : currentPrice + stopDist,
      profile
    );
    const effectiveRR = Math.max(1.2, Number(minRiskReward) || 1.5);
    const tp1RR = effectiveRR;
    const tp2RR = Math.max(tp1RR + 0.7, 2.2);
    const tp3RR = Math.max(tp2RR + 0.8, 3.0);

    const tp1 = roundToPrecision(
      candidateDir === "BUY" ? currentPrice + stopDist * tp1RR : currentPrice - stopDist * tp1RR,
      profile
    );
    const tp2 = roundToPrecision(
      candidateDir === "BUY" ? currentPrice + stopDist * tp2RR : currentPrice - stopDist * tp2RR,
      profile
    );
    const tp3 = roundToPrecision(
      candidateDir === "BUY" ? currentPrice + stopDist * tp3RR : currentPrice - stopDist * tp3RR,
      profile
    );

    const plan = validateTradePlan({
      direction: candidateDir,
      entryPrice: roundToPrecision(currentPrice, profile),
      entryZoneMin: roundToPrecision(currentPrice - atr * 0.15, profile),
      entryZoneMax: roundToPrecision(currentPrice + atr * 0.15, profile),
      stopLoss,
      takeProfit: tp1,
      currentPrice: roundToPrecision(currentPrice, profile),
      suggestedRiskPercent: riskPercent,
      minRiskReward: 1.2
    });

    if (plan.valid) {
      const confidence = Math.max(48, Math.min(92, Math.round(rawScore * 0.85)));
      direction = candidateDir;
      const rrText = `1:${tp1RR.toFixed(1)} / 1:${tp2RR.toFixed(1)} / 1:${tp3RR.toFixed(1)}`;
      signal = {
        id: `td_${symbol}_${entryTf}_${candidateDir}_${latestBar.timestamp}`,
        action: candidateDir,
        direction: candidateDir,
        signalType: candidateDir,
        status: "ACTIVE",
        lifecycleStatus: "ACTIVE",
        source: "twelve_data",
        instrument: symbol,
        exchange: resolvedExchange,
        timeframe: entryTf,
        entryPrice: roundToPrecision(currentPrice, profile),
        entryZoneMin: roundToPrecision(plan.entryZoneMin, profile),
        entryZoneMax: roundToPrecision(plan.entryZoneMax, profile),
        stopLoss,
        takeProfit: tp1,
        takeProfit1: tp1,
        takeProfit2: tp2,
        takeProfit3: tp3,
        riskReward: Number(tp1RR.toFixed(2)),
        riskReward2: Number(tp2RR.toFixed(2)),
        riskReward3: Number(tp3RR.toFixed(2)),
        riskRewardText: rrText,
        confidencePercent: confidence,
        confidence: {
          score: confidence,
          explanation: `Twelve Data fast scalp score ${confidence}% (Buy ${buyScore} vs Sell ${sellScore})`
        },
        confirmingFactors: reasons.slice(0, 6),
        supportingEvidence: reasons,
        contradictingEvidence: conflicts,
        marketStructureExplanation: `${entryDir} on ${entryTf} | ${setupTf} ${setupDir} | ${biasTf} ${biasDir}`,
        invalidationLevel: stopLoss,
        invalidationCondition: `Invalidated if ${entryTf} closes beyond ${stopLoss} or EMA9 crosses back through EMA21.`,
        reasoning: reasons.slice(0, 5).join(" · "),
        issuedAt: now,
        generatedAt: now
      };
    } else {
      waitReason = `Setup rejected by risk check: ${plan.reason}`;
    }
  } else if (tooFlat) {
    waitReason = `Low volatility on ${entryTf} (${symbol}). Waiting for ATR expansion before scalping.`;
  } else if (strongHtfConflict) {
    waitReason = `${candidateDir} scalp on ${entryTf} conflicts with both ${setupTf} and ${biasTf} trend (${biasDir}). Waiting for alignment.`;
  } else {
    waitReason = conflicts.length
      ? `Mixed momentum on ${entryTf} (Buy ${buyScore} vs Sell ${sellScore}): ${conflicts[0]}. WAIT for clear break.`
      : `Consolidating on ${entryTf} (Buy ${buyScore} vs Sell ${sellScore}). Waiting for EMA9/21 + structure confirmation.`;
  }

  const barChangePct = prevBar.close > 0 ? ((latestBar.close - prevBar.close) / prevBar.close) * 100 : 0;
  const activeDirection = entryDir === "BULLISH" ? "BULLISH" : entryDir === "BEARISH" ? "BEARISH" : "NEUTRAL";
  const barLabel = `${barChangePct >= 0 ? "+" : ""}${barChangePct.toFixed(3)}%`;

  // Coverage rows structured for panel.js #mtf-grid
  const coverage = [entryTf, setupTf, biasTf].map((tf) => {
    const s = seriesByTf[tf];
    const t = tf === entryTf ? entryTech : tf === setupTf ? setupTech : biasTech;
    const fe = tf === entryTf ? fastEmas : tf === setupTf ? setupFastEmas : biasFastEmas;
    return {
      timeframe: tf,
      status: t?.available ? "ANALYZED" : "UNAVAILABLE",
      bias: t?.available ? directionLabel(t, fe) : "UNAVAILABLE",
      barCount: s?.candles?.length || 0
    };
  });

  const analyzedDirs = coverage.filter((c) => c.status === "ANALYZED").map((c) => c.bias);
  const allBull = analyzedDirs.length >= 2 && analyzedDirs.every((d) => d === "BULLISH");
  const allBear = analyzedDirs.length >= 2 && analyzedDirs.every((d) => d === "BEARISH");
  const hasConflict = analyzedDirs.includes("BULLISH") && analyzedDirs.includes("BEARISH");
  const alignment = allBull
    ? "ALIGNED_BULLISH"
    : allBear
      ? "ALIGNED_BEARISH"
      : hasConflict
        ? "CONFLICTING"
        : mtfCombined?.alignment || "PARTIAL";

  const marketAnalysis = direction === "BUY" ? "BULLISH" : direction === "SELL" ? "BEARISH" : activeDirection;
  const summaryText = signal
    ? `${direction} ${symbol} ${entryTf} scalp (${signal.confidencePercent}%) — Entry ${signal.entryPrice}, SL ${signal.stopLoss}, TP1 ${signal.takeProfit1} (${signal.riskRewardText}).`
    : `WAIT — ${waitReason}`;

  return {
    ok: true,
    source: "twelve_data",
    latencyMs,
    creditsUsed,
    cacheHits,
    analyzedAt: now,
    symbol,
    exchange: resolvedExchange,
    entryTf,
    setupTf,
    biasTf,
    scores: { buy: buyScore, sell: sellScore },
    fastEmas: {
      ema9: roundToPrecision(fastEmas.ema9, profile),
      ema21: roundToPrecision(fastEmas.ema21, profile),
      ema50: roundToPrecision(fastEmas.ema50, profile),
      ema200: roundToPrecision(fastEmas.ema200, profile),
      crossUp: fastEmas.crossUp,
      crossDown: fastEmas.crossDown
    },
    status: {
      monitoring: "RUNNING",
      connection: "CONNECTED",
      phase: "MONITORING",
      tradingMode: mode === "INTRADAY" ? "INTRADAY" : "SCALPING",
      observedInstrument: symbol,
      observedExchange: resolvedExchange,
      observedTimeframe: entryTf,
      analysisTimeframe: entryTf,
      chartTimeframe: entryTf,
      verifiedTvExchange: resolvedExchange,
      verifiedTvTimeframe: entryTf,
      assetClass: profile?.assetClass || "UNKNOWN",
      instrumentProfile: profile,
      lastPrice: currentPrice,
      lastPriceInstrument: symbol,
      lastPriceUpdatedAt: now,
      lastFrameAt: now,
      contextUpdatedAt: now,
      barChangePercent: Number(barChangePct.toFixed(4)),
      marketData: {
        symbol,
        price: currentPrice,
        changePercent: Number(barChangePct.toFixed(4)),
        dataStatus: "live",
        receivedAt: now,
        source: "twelve_data"
      },
      direction,
      marketAnalysis,
      marketStructure: struct?.available ? struct.structure : "NEUTRAL",
      observedPattern: entryTech.candlestick?.name && entryTech.candlestick.name !== "none"
        ? entryTech.candlestick.name
        : "NONE",
      patternBias: entryTech.candlestick?.bias || "UNKNOWN",
      indicatorConfirmation: direction === "BUY" ? "CONFIRMED_BUY" : direction === "SELL" ? "CONFIRMED_SELL" : "NEUTRAL",
      indicatorsObserved: `Twelve Data OHLCV · EMA9 ${formatNum(fastEmas.ema9, profile)} / EMA21 ${formatNum(fastEmas.ema21, profile)} / RSI ${Number.isFinite(rsi) ? rsi.toFixed(1) : "—"}`,
      signal,
      instruction: summaryText,
      thoughtProcess: `Twelve Data ${entryTf}/${setupTf}/${biasTf} scan (${latencyMs}ms, ${entryRaw.length} bars, ${barLabel} bar). Buy score ${buyScore} vs Sell score ${sellScore}. ${reasons.length ? "Signals: " + reasons.slice(0, 4).join("; ") + "." : ""} ${conflicts.length ? "Risks: " + conflicts.join("; ") + "." : ""}`.trim(),
      candles: entryRaw.slice(-120),
      candleMeta: {
        symbol,
        exchange: resolvedExchange,
        timeframe: entryTf,
        count: entryRaw.length,
        oldestTimestamp: entryRaw[0]?.timestamp || null,
        newestTimestamp: latestBar?.timestamp || null,
        updatedAt: now,
        source: "twelve_data"
      },
      technicalSnapshot: {
        available: entryTech.available,
        indicatorSource: "local_ohlcv",
        timeframe: entryTf,
        barCount: entryTech.barCount,
        bias: entryTech.bias,
        structureBias: entryTech.structureBias,
        structure: struct?.structure || "NEUTRAL",
        indicators: {
          ...entryTech.indicators,
          ema9: fastEmas.ema9,
          ema21: fastEmas.ema21,
          macdHistogram: entryTech.indicators?.macd?.histogram ?? null,
          volumeConfirmation: entryTech.indicators?.volume?.confirmation || "UNAVAILABLE"
        },
        supporting: [...(direction === "SELL" ? sellReasons : buyReasons)].slice(0, 6),
        contradicting: conflicts.slice(0, 6)
      },
      multiTimeframe: {
        coverage,
        combination: {
          ...(mtfCombined || {}),
          alignment,
          higherTimeframe: biasTf,
          higherTimeframeDirection: biasDir,
          higherTimeframeBias5: biasDir
        },
        analyses: {
          [entryTf]: { available: entryTech.available, bias: entryDir, barCount: entryRaw.length },
          ...(setupTech ? { [setupTf]: { available: setupTech.available, bias: setupDir, barCount: setupSeries.candles.length } } : {}),
          ...(biasTech ? { [biasTf]: { available: biasTech.available, bias: biasDir, barCount: biasSeries.candles.length } } : {})
        }
      },
      smc: smc ? { ...smc, higherTimeframe: biasTf, higherTimeframeBias: biasDir } : null,
      smcConfig: {
        analysisIntervalMs: 10_000,
        candleMode: useClosedCandles ? "closed" : "provisional",
        minRiskReward
      },
      strategyRadar
    }
  };
}
