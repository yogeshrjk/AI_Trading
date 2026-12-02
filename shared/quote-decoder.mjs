import { extractCandlesFromSeriesBars } from "./candles.mjs";

export const DEFAULT_STALE_THRESHOLD_MS = 10_000;

const FIAT_CURRENCIES = new Set([
  "USD", "EUR", "GBP", "JPY", "AUD", "NZD", "CAD", "CHF", "INR",
  "SGD", "HKD", "CNY", "CNH", "ZAR", "MXN", "SEK", "NOK", "DKK",
  "PLN", "TRY", "KRW", "THB", "IDR", "MYR", "PHP", "BRL"
]);

const INDIAN_EXCHANGES = new Set(["NSE", "BSE", "MCX", "NCDEX", "NFO", "BFO", "CDS"]);
const CRYPTO_EXCHANGES = new Set([
  "BINANCE", "BINANCEUS", "COINBASE", "BYBIT", "OKX", "KRAKEN",
  "BITSTAMP", "KUCOIN", "BITFINEX", "GATEIO", "MEXC", "CRYPTO", "BITGET"
]);
const FOREX_EXCHANGES = new Set([
  "FX", "FX_IDC", "OANDA", "PEPPERSTONE", "FOREXCOM", "ICE",
  "SAXO", "CAPITALCOM", "EIGHTCAP", "ICMARKETS", "BLACKBULL"
]);
const COMMODITY_EXCHANGES = new Set(["COMEX", "NYMEX", "CBOT", "MCX", "NCDEX", "TVC", "ICEUS"]);
const STOCK_EXCHANGES = new Set([
  "NASDAQ", "NYSE", "AMEX", "ARCA", "BATS", "LSE", "TSX", "TSXV",
  "ASX", "FWB", "XETR", "HKEX", "TSE", "KRX", "NSE", "BSE"
]);

const ASSET_ALIASES = {
  XAUUSD: "GOLD",
  GOLD: "GOLD",
  XAGUSD: "SILVER",
  SILVER: "SILVER",
  BTCUSD: "BITCOIN",
  BITCOIN: "BITCOIN",
  ETHUSD: "ETHEREUM",
  ETHEREUM: "ETHEREUM",
  USOIL: "CRUDEOIL",
  WTI: "CRUDEOIL",
  CRUDEOIL: "CRUDEOIL"
};

const EXCHANGE_DEFAULT_CURRENCY = {
  NSE: "INR",
  BSE: "INR",
  MCX: "INR",
  NCDEX: "INR",
  NFO: "INR",
  NASDAQ: "USD",
  NYSE: "USD",
  AMEX: "USD",
  ARCA: "USD",
  COMEX: "USD",
  NYMEX: "USD",
  CBOT: "USD",
  LSE: "GBP",
  TSX: "CAD",
  ASX: "AUD",
  XETR: "EUR",
  TSE: "JPY",
  HKEX: "HKD"
};

/**
 * Splits a TradingView symbol string such as "OANDA:AUDJPY", "NSE:RELIANCE",
 * or "AUD/JPY" into exchange, display ticker, and normalized ticker.
 */
export function parseSymbolParts(value) {
  if (typeof value !== "string") {
    return { exchange: "", ticker: "", normalizedTicker: "", full: "" };
  }
  let raw = value.trim().toUpperCase();
  raw = raw.replace(/\s+[+\-−]?\d+(?:\.\d+)?\s*%.*$/g, "").trim();
  let exchange = "";
  let ticker = raw;
  const colonIdx = raw.indexOf(":");
  if (colonIdx > 0 && colonIdx < raw.length - 1) {
    exchange = raw.slice(0, colonIdx).replace(/[^A-Z0-9_]/g, "");
    ticker = raw.slice(colonIdx + 1).trim();
  }
  // Strip Yahoo-style exchange suffix if present (e.g. RELIANCE.NS)
  if (!exchange && /\.(NS|BO)$/i.test(ticker)) {
    exchange = ticker.endsWith(".NS") ? "NSE" : "BSE";
    ticker = ticker.slice(0, -3);
  }
  const normalizedTicker = ticker.replace(/[^A-Z0-9]/g, "");
  return {
    exchange,
    ticker,
    normalizedTicker,
    full: exchange ? `${exchange}:${ticker}` : ticker
  };
}

export function normalizeInstrument(value) {
  const parts = parseSymbolParts(value);
  return parts.normalizedTicker;
}

/**
 * Matches a screen symbol (e.g. "AUD/JPY", "NSE:RELIANCE", "BTC/USDT")
 * against a feed symbol (e.g. "OANDA:AUDJPY", "RELIANCE", "BINANCE:BTCUSDT").
 * If both carry explicit exchanges and they differ, returns false to keep prices isolated.
 */
export function matchInstrument(screenSymbol, feedSymbol) {
  if (!screenSymbol || !feedSymbol) return false;
  const a = parseSymbolParts(screenSymbol);
  const b = parseSymbolParts(feedSymbol);
  if (!a.normalizedTicker || !b.normalizedTicker) return false;

  if (a.exchange && b.exchange && a.exchange !== b.exchange) {
    return false;
  }

  if (a.normalizedTicker === b.normalizedTicker) return true;

  const aCanon = ASSET_ALIASES[a.normalizedTicker] || a.normalizedTicker;
  const bCanon = ASSET_ALIASES[b.normalizedTicker] || b.normalizedTicker;
  if (aCanon === bCanon) return true;

  if (aCanon.length >= 5 && bCanon.length >= 5 && (aCanon.includes(bCanon) || bCanon.includes(aCanon))) {
    return true;
  }

  return false;
}

/**
 * Infers asset class, currencies, pip/tick characteristics, and unit sizing rules
 * for any TradingView instrument without fabricating missing exchange rates.
 */
export function inferInstrumentProfile({
  symbol = "",
  exchange = "",
  tvType = "",
  currencyCode = "",
  minmov = null,
  pricescale = null,
  price = null
} = {}) {
  const parts = parseSymbolParts(symbol);
  const ex = (exchange || parts.exchange || "").toUpperCase();
  const norm = parts.normalizedTicker;
  const typeLower = String(tvType || "").toLowerCase();
  const explicitCcy = typeof currencyCode === "string" && currencyCode.trim()
    ? currencyCode.trim().toUpperCase()
    : "";

  let assetClass = "UNKNOWN";
  let baseCurrency = "";
  let quoteCurrency = explicitCcy || "";

  const slashMatch = parts.ticker.match(/^([A-Z0-9]{2,10})\s*[\/\-]\s*([A-Z0-9]{2,10})$/);
  const hasCryptoQuote = /(USDT|USDC|BUSD|FDUSD|TUSD|BTC|ETH|SOL|BNB)$/.test(norm) && norm.length >= 6;
  const sixFiatMatch = norm.length === 6 && FIAT_CURRENCIES.has(norm.slice(0, 3)) && FIAT_CURRENCIES.has(norm.slice(3, 6));

  const isMetalPair = /^(XAU|XAG|XPT|XPD)(USD|EUR|GBP|JPY|AUD|CHF|INR)?$/.test(norm) ||
    ["GOLD", "SILVER", "USOIL", "UKOIL", "WTI", "BRENT", "NATURALGAS", "NGAS", "COPPER", "CRUDEOIL"].includes(norm);
  const isIndexTicker = /^(NIFTY|NIFTY50|BANKNIFTY|FINNIFTY|SENSEX|INDIAVIX|SPX|NDX|DJI|RUT|VIX|US500|US30|NAS100|UK100|GER40|DAX|NI225|JP225|HSI|DXY)/.test(norm);
  const isFuturesTicker = /\d!$/.test(parts.ticker) || /[FGHJKMNQUVXZ]\d{2,4}$/.test(norm);

  if (typeLower === "forex" || FOREX_EXCHANGES.has(ex) || sixFiatMatch) {
    if (isMetalPair || typeLower === "commodity") {
      assetClass = "COMMODITY";
    } else {
      assetClass = "FOREX";
    }
  } else if (typeLower === "crypto" || CRYPTO_EXCHANGES.has(ex) || hasCryptoQuote) {
    assetClass = "CRYPTO";
  } else if (typeLower === "index" || isIndexTicker) {
    assetClass = "INDEX";
  } else if (typeLower === "commodity" || isMetalPair || COMMODITY_EXCHANGES.has(ex)) {
    assetClass = "COMMODITY";
  } else if (typeLower === "futures" || isFuturesTicker) {
    assetClass = "FUTURES";
  } else if (INDIAN_EXCHANGES.has(ex)) {
    assetClass = isIndexTicker ? "INDEX" : "INDIAN_STOCK";
  } else if (typeLower === "stock" || typeLower === "dr" || typeLower === "fund" || STOCK_EXCHANGES.has(ex) || norm.length >= 1) {
    if (explicitCcy === "INR") assetClass = "INDIAN_STOCK";
    else assetClass = norm ? "STOCK" : "UNKNOWN";
  }

  // Resolve base and quote currency cleanly
  if (slashMatch) {
    baseCurrency = slashMatch[1];
    if (!quoteCurrency) quoteCurrency = slashMatch[2];
  } else if (assetClass === "FOREX" && norm.length === 6) {
    baseCurrency = norm.slice(0, 3);
    if (!quoteCurrency) quoteCurrency = norm.slice(3, 6);
  } else if (assetClass === "CRYPTO") {
    const qMatches = norm.match(/^([A-Z0-9]+?)(USDT|USDC|BUSD|FDUSD|USD|EUR|GBP|BTC|ETH)$/);
    if (qMatches) {
      baseCurrency = qMatches[1];
      if (!quoteCurrency) quoteCurrency = qMatches[2];
    } else {
      baseCurrency = norm;
    }
  } else if (assetClass === "COMMODITY") {
    const mMatches = norm.match(/^(XAU|XAG|XPT|XPD)([A-Z]{3})$/);
    if (mMatches) {
      baseCurrency = mMatches[1];
      if (!quoteCurrency) quoteCurrency = mMatches[2];
    } else {
      baseCurrency = norm;
      if (!quoteCurrency) quoteCurrency = EXCHANGE_DEFAULT_CURRENCY[ex] || "USD";
    }
  } else {
    baseCurrency = norm;
    if (!quoteCurrency) quoteCurrency = EXCHANGE_DEFAULT_CURRENCY[ex] || "";
  }

  if (INDIAN_EXCHANGES.has(ex) && !quoteCurrency) {
    quoteCurrency = "INR";
  }

  let tickSize = null;
  if (Number.isFinite(minmov) && minmov > 0 && Number.isFinite(pricescale) && pricescale > 0) {
    tickSize = minmov / pricescale;
  } else if (Number.isFinite(price) && price > 0) {
    if (assetClass === "FOREX") {
      tickSize = quoteCurrency === "JPY" ? 0.001 : 0.00001;
    } else if (assetClass === "INDIAN_STOCK") {
      tickSize = 0.05;
    } else if (price >= 1000) {
      tickSize = 0.01;
    } else if (price >= 1) {
      tickSize = 0.01;
    } else {
      tickSize = 0.0001;
    }
  }

  const pipSize = assetClass === "FOREX"
    ? (quoteCurrency === "JPY" ? 0.01 : 0.0001)
    : null;

  const wholeUnitsOnly = assetClass === "INDIAN_STOCK" || assetClass === "STOCK";
  const unitLabel = assetClass === "FOREX"
    ? "lots"
    : assetClass === "INDIAN_STOCK" || assetClass === "STOCK"
      ? "shares"
      : assetClass === "CRYPTO"
        ? (baseCurrency || "units")
        : assetClass === "COMMODITY"
          ? (baseCurrency === "XAU" || baseCurrency === "XAG" || baseCurrency === "GOLD" || baseCurrency === "SILVER" ? "oz" : "units")
          : "units";

  return {
    symbol: parts.full || symbol,
    ticker: parts.ticker,
    exchange: ex,
    assetClass,
    baseCurrency,
    quoteCurrency,
    pipSize,
    tickSize,
    wholeUnitsOnly,
    standardLotUnits: assetClass === "FOREX" ? 100_000 : null,
    unitLabel
  };
}

/**
 * Validates a normalized quote record object or tuple.
 */
export function validateQuoteRecord(record, receivedAt = Date.now()) {
  if (!record || typeof record !== "object") return null;

  let instrument = null;
  let timestamp = null;
  let price = null;
  let exchange = null;
  let open = null;
  let high = null;
  let low = null;
  let prevClose = null;
  let volume = null;
  let change = null;
  let changePercent = null;

  if (Array.isArray(record)) {
    if (record.length < 3) return null;
    instrument = record[0];
    timestamp = record[1];
    price = record[2];
  } else {
    instrument = record.instrument ?? record.symbol ?? record.n ?? record.id ?? null;
    timestamp = record.timestamp ?? record.time ?? record.t ?? (receivedAt / 1000);
    price = record.price ?? record.lp ?? record.close ?? record.last ?? record.rate ?? record.value ?? record.p ?? null;
    exchange = record.exchange ?? null;
    open = record.open ?? record.open_price ?? null;
    high = record.high ?? record.high_price ?? null;
    low = record.low ?? record.low_price ?? null;
    prevClose = record.prevClose ?? record.prev_close_price ?? null;
    volume = record.volume ?? null;
    change = record.change ?? record.ch ?? null;
    changePercent = record.changePercent ?? record.chp ?? null;
  }

  if (typeof instrument !== "string") return null;
  const trimmedInst = instrument.trim();
  if (trimmedInst.length < 1 || trimmedInst.length > 64) return null;

  const parsedPrice = typeof price === "string" ? parseFloat(price.replace(/,/g, "")) : price;
  if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) return null;

  const parsedTimestamp = typeof timestamp === "string" ? parseFloat(timestamp) : timestamp;
  const validTs = Number.isFinite(parsedTimestamp) && parsedTimestamp > 0 ? parsedTimestamp : receivedAt / 1000;
  const timestampMs = validTs < 1e11 ? Math.round(validTs * 1000) : Math.round(validTs);

  const numOrNull = (val) => {
    if (val == null) return null;
    const n = typeof val === "string" ? parseFloat(val.replace(/,/g, "")) : val;
    return Number.isFinite(n) ? n : null;
  };

  const parts = parseSymbolParts(trimmedInst);

  return {
    instrument: trimmedInst,
    exchange: exchange || parts.exchange || "",
    ticker: parts.ticker,
    price: parsedPrice,
    open: numOrNull(open),
    high: numOrNull(high),
    low: numOrNull(low),
    prevClose: numOrNull(prevClose),
    volume: numOrNull(volume),
    change: numOrNull(change),
    changePercent: numOrNull(changePercent),
    timestamp: validTs,
    timestampMs,
    receivedAt
  };
}

/**
 * Splits TradingView's length-prefixed ~m~<len>~m~<payload> WebSocket stream
 * into individual JSON strings. Falls back to raw JSON if not framed.
 */
export function splitTradingViewFrames(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const trimmed = text.trim();
  if (!trimmed.startsWith("~m~")) {
    return [trimmed];
  }
  const frames = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    if (!trimmed.startsWith("~m~", cursor)) break;
    const lenStart = cursor + 3;
    const lenEnd = trimmed.indexOf("~m~", lenStart);
    if (lenEnd === -1) break;
    const length = parseInt(trimmed.slice(lenStart, lenEnd), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const bodyStart = lenEnd + 3;
    const bodyEnd = bodyStart + length;
    if (bodyEnd > trimmed.length) break;
    const body = trimmed.slice(bodyStart, bodyEnd);
    if (body && !body.startsWith("~h~")) {
      frames.push(body);
    }
    cursor = bodyEnd;
  }
  return frames;
}

/**
 * Decodes TradingView WebSocket frames ("qsd", "resolve_symbol", "symbol_resolved",
 * "create_series", "modify_series", "du", "timescale_update") or generic JSON payloads.
 * Never throws; returns { quotes, metadata, timeframe, barUpdates, candleBatches, seriesBindings, symbolResolutions }.
 */
export function decodeTradingViewPacket(payload, receivedAt = Date.now()) {
  const result = {
    quotes: [],
    metadata: [],
    timeframe: null,
    barUpdates: [],
    candleBatches: [],
    seriesBindings: [],
    symbolResolutions: []
  };
  if (!payload) return result;

  try {
    let text = "";
    if (typeof payload === "string") {
      text = payload;
    } else {
      let bytes = null;
      if (payload instanceof ArrayBuffer) {
        bytes = new Uint8Array(payload);
      } else if (ArrayBuffer.isView(payload)) {
        bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
      } else {
        return result;
      }
      if (bytes.length === 0) return result;
      text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }

    const frames = splitTradingViewFrames(text);
    for (const frame of frames) {
      if (!frame || (!frame.startsWith("{") && !frame.startsWith("["))) continue;
      let parsed;
      try {
        parsed = JSON.parse(frame);
      } catch {
        continue;
      }

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        // 1. TradingView "qsd" quote session data
        if (parsed.m === "qsd" && Array.isArray(parsed.p) && parsed.p.length >= 2) {
          const quoteBlock = parsed.p[1];
          if (quoteBlock && typeof quoteBlock === "object" && quoteBlock.s === "ok" && quoteBlock.n && quoteBlock.v) {
            const v = quoteBlock.v;
            const lp = v.lp ?? v.ask ?? v.bid ?? v.prev_close_price ?? null;
            const q = validateQuoteRecord({
              instrument: quoteBlock.n,
              price: lp,
              open: v.open_price,
              high: v.high_price,
              low: v.low_price,
              prevClose: v.prev_close_price,
              volume: v.volume,
              change: v.ch,
              changePercent: v.chp,
              timestamp: v.lp_time || (receivedAt / 1000)
            }, receivedAt);
            if (q) result.quotes.push(q);
          }
          continue;
        }

        // 2. TradingView "du" / "timescale_update" real-time & historical OHLCV bars
        if ((parsed.m === "du" || parsed.m === "timescale_update") && Array.isArray(parsed.p) && parsed.p.length >= 2) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          for (let idx = 1; idx < parsed.p.length; idx++) {
            const seriesContainer = parsed.p[idx];
            if (!seriesContainer || typeof seriesContainer !== "object" || Array.isArray(seriesContainer)) continue;
            for (const [seriesId, seriesObj] of Object.entries(seriesContainer)) {
              const bars = Array.isArray(seriesObj?.s) ? seriesObj.s
                : Array.isArray(seriesObj?.st) ? seriesObj.st
                : null;
              if (!bars || bars.length === 0) continue;
              const candles = extractCandlesFromSeriesBars(bars);
              if (candles.length === 0) continue;
              result.candleBatches.push({
                messageType: parsed.m,
                sessionId,
                seriesId,
                candles
              });
              const lastCandle = candles[candles.length - 1];
              result.barUpdates.push({
                seriesId,
                timestamp: lastCandle.timestamp,
                open: lastCandle.open,
                high: lastCandle.high,
                low: lastCandle.low,
                close: lastCandle.close,
                volume: lastCandle.volume
              });
            }
          }
          continue;
        }

        // 3. TradingView "resolve_symbol" mapping
        if (parsed.m === "resolve_symbol" && Array.isArray(parsed.p) && parsed.p.length >= 3) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const symbolId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const rawSpec = typeof parsed.p[2] === "string" ? parsed.p[2].trim() : "";
          let sym = rawSpec;
          if (rawSpec.startsWith("=")) {
            try {
              const specObj = JSON.parse(rawSpec.slice(1));
              if (specObj?.symbol) sym = String(specObj.symbol).trim();
            } catch {}
          }
          if (symbolId && sym) {
            result.symbolResolutions.push({ sessionId, symbolId, symbol: sym });
          }
          continue;
        }

        // 4. TradingView "symbol_resolved" metadata
        if (parsed.m === "symbol_resolved" && Array.isArray(parsed.p) && parsed.p.length >= 3) {
          const info = parsed.p[2];
          if (info && typeof info === "object") {
            result.metadata.push({
              sessionId: typeof parsed.p[0] === "string" ? parsed.p[0] : "",
              symbolId: typeof parsed.p[1] === "string" ? parsed.p[1] : "",
              symbol: info.pro_name || info.full_name || info.name || "",
              exchange: info.exchange || info.listed_exchange || "",
              description: info.description || "",
              tvType: info.type || "",
              currencyCode: info.currency_code || "",
              pricescale: Number(info.pricescale) || null,
              minmov: Number(info.minmov) || null
            });
          }
          continue;
        }

        // 5. TradingView "create_series" or "modify_series" resolution & binding
        if ((parsed.m === "create_series" || parsed.m === "modify_series") && Array.isArray(parsed.p)) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const seriesId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const symbolId = typeof parsed.p[3] === "string" ? parsed.p[3] : "";
          const res = parsed.p.find((item, idx) => idx >= 3 && typeof item === "string" && /^(\d+[SMHDW]?|D|W|M)$/i.test(item));
          if (res) result.timeframe = res;
          if (seriesId && symbolId) {
            result.seriesBindings.push({
              sessionId,
              seriesId,
              symbolId,
              timeframe: res || null
            });
          }
          continue;
        }

        // 5. Generic quote object or wrapped array
        const list = Array.isArray(parsed.quotes) ? parsed.quotes
          : Array.isArray(parsed.data) ? parsed.data
          : null;
        if (list) {
          for (const item of list) {
            const q = validateQuoteRecord(item, receivedAt);
            if (q) result.quotes.push(q);
          }
        } else {
          const q = validateQuoteRecord(parsed, receivedAt);
          if (q) result.quotes.push(q);
        }
      } else if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const q = validateQuoteRecord(item, receivedAt);
          if (q) result.quotes.push(q);
        }
      }
    }

    return result;
  } catch {
    return result;
  }
}

export function decodeQuotePacket(payload, receivedAt = Date.now()) {
  return decodeTradingViewPacket(payload, receivedAt).quotes;
}
