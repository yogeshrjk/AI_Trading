// TradingView Gemini Chart Companion — Page Hook (MAIN world)
// Passively observes TradingView chart DOM (symbol, exchange, timeframe, OHLC, legend indicators)
// and TradingView WebSocket frames without modifying traffic or placing trades.

(function () {
  if (typeof window === "undefined" || window.__tv_companion_hooked__) return;
  window.__tv_companion_hooked__ = true;

  const OrigWebSocket = window.WebSocket;
  const hookedSockets = new WeakSet();

  let currentActiveInstrument = "";
  let currentActiveExchange = "";
  let currentActiveTimeframe = "";
  let primarySessionId = "";
  let wsAuthoritativeTimeframe = "";
  let lastDomObservedTimeframe = "";
  let lastDomTimeframeAt = 0;
  let currentAssetClass = "";
  let currentCurrencyCode = "";
  let currentTvType = "";
  let currentTickSize = null;
  let lastDomPrice = null;
  let lastDomHeartbeatAt = 0;
  let lastBroadcastSignature = "";

  const MAX_CANDLES_LOCAL = 500;

  const symbolMetadataMap = new Map();
  const symbolIdToSymbolMap = new Map();
  const seriesIdToSymbolIdMap = new Map();
  const seriesMetaMap = new Map();
  const candleSeriesMap = new Map();
  const lastQuotesMap = new Map();

  function parseSymbolPartsLocal(raw) {
    if (typeof raw !== "string") return { exchange: "", ticker: "", norm: "" };
    let text = raw.trim().toUpperCase();
    text = text.replace(/\s+[+\-−]?\d+(?:\.\d+)?\s*%.*$/g, "").trim();
    let exchange = "";
    let ticker = text;
    const colon = text.indexOf(":");
    if (colon > 0 && colon < text.length - 1) {
      exchange = text.slice(0, colon).replace(/[^A-Z0-9_]/g, "");
      ticker = text.slice(colon + 1).trim();
    }
    return {
      exchange,
      ticker,
      norm: ticker.replace(/[^A-Z0-9]/g, "")
    };
  }

  function symbolsMatch(aRaw, bRaw) {
    if (!aRaw || !bRaw) return false;
    const a = parseSymbolPartsLocal(aRaw);
    const b = parseSymbolPartsLocal(bRaw);
    if (!a.norm || !b.norm) return false;
    if (a.exchange && b.exchange && a.exchange !== b.exchange) return false;
    return a.norm === b.norm;
  }

  function normalizeTradingViewTimeframe(raw) {
    if (!raw || typeof raw !== "string") return "";
    const t = raw.trim();
    if (!t) return "";
    const upper = t.toUpperCase();

    // Pure minute integer strings used in TV resolution codes: "1", "3", "5", "15", "30", "45", "60", "120", "180", "240"
    if (/^\d+$/.test(upper)) {
      const n = parseInt(upper, 10);
      if (n >= 60 && n % 60 === 0) return (n / 60) + "h";
      return n + "m";
    }
    // Seconds e.g. "5S", "15s", "30s"
    const secMatch = upper.match(/^(\d+)\s*(?:S|SEC|SECS|SECOND|SECONDS)$/);
    if (secMatch) return secMatch[1] + "s";

    // TradingView uses uppercase "M" or "1M" for 1 Month, lowercase "m" or "min" for minutes
    if (t === "1M" || t === "M" || /^1\s*MO(?:NTH)?$/i.test(t) || /^MONTH$/i.test(t)) {
      return "1MO";
    }
    const moMatch = t.match(/^(\d+)\s*(?:MO|MONTH|MONTHS)$/i);
    if (moMatch) return moMatch[1] + "MO";

    if (/^(?:D|1D|DAY|DAILY)$/i.test(t)) return "1D";
    const dMatch = t.match(/^(\d+)\s*(?:D|DAY|DAYS)$/i);
    if (dMatch) return dMatch[1] + "D";

    if (/^(?:W|1W|WEEK|WEEKLY)$/i.test(t)) return "1W";
    const wMatch = t.match(/^(\d+)\s*(?:W|WK|WEEK|WEEKS)$/i);
    if (wMatch) return wMatch[1] + "W";

    const hMatch = t.match(/^(\d+)\s*(?:H|HR|HRS|HOUR|HOURS)$/i);
    if (hMatch) return hMatch[1] + "h";

    const mMatch = t.match(/^(\d+)\s*(?:m|min|mins|minute|minutes)$/i);
    if (mMatch) return mMatch[1] + "m";

    return "";
  }

  function parseNumeric(raw) {
    if (raw == null) return null;
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    const cleaned = String(raw).replace(/,/g, "").replace(/[^\d.\-]/g, "");
    if (!cleaned) return null;
    const num = parseFloat(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  function extractPositivePrice(raw) {
    if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (!text || text.includes("%")) return null;
    if (/^\d+\s*(?:s|sec|secs|m|min|mins|h|hr|hrs|d|w|mo)$/i.test(text)) return null;
    const m = text.match(/^(?:[OHLC]\s*)?[₹$€£¥]?\s*([0-9][0-9,]*(?:\.[0-9]+)?)$/i);
    if (!m) return null;
    const val = parseNumeric(m[1]);
    return val && val > 0 ? val : null;
  }

  function extractSymbolFromSpec(spec) {
    if (typeof spec !== "string") return "";
    const trimmed = spec.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("=")) {
      try {
        const obj = JSON.parse(trimmed.slice(1));
        if (obj && typeof obj === "object" && typeof obj.symbol === "string") {
          return obj.symbol.trim();
        }
      } catch (_) {}
    }
    return trimmed;
  }

  function splitTvFrames(text) {
    if (typeof text !== "string" || !text.trim()) return [];
    const trimmed = text.trim();
    if (!trimmed.startsWith("~m~")) return [trimmed];
    const out = [];
    let pos = 0;
    while (pos < trimmed.length && trimmed.startsWith("~m~", pos)) {
      const lenStart = pos + 3;
      const lenEnd = trimmed.indexOf("~m~", lenStart);
      if (lenEnd === -1) break;
      const len = parseInt(trimmed.slice(lenStart, lenEnd), 10);
      if (!Number.isFinite(len) || len <= 0) break;
      const bodyStart = lenEnd + 3;
      const bodyEnd = bodyStart + len;
      if (bodyEnd > trimmed.length) break;
      const body = trimmed.slice(bodyStart, bodyEnd);
      if (body && !body.startsWith("~h~")) out.push(body);
      pos = bodyEnd;
    }
    return out;
  }

  function broadcastChartUpdate(payload = {}) {
    const quotes = Array.isArray(payload.quotes) ? payload.quotes : [];
    const candleSeries = payload.candleSeries && Array.isArray(payload.candleSeries.candles)
      ? payload.candleSeries
      : null;
    const candleSeriesList = Array.isArray(payload.candleSeriesList)
      ? payload.candleSeriesList.filter((s) => s && Array.isArray(s.candles) && s.candles.length > 0)
      : (candleSeries ? [candleSeries] : []);
    const clearCandleSeries = payload.clearCandleSeries === true;
    const indicatorStates = Array.isArray(payload.indicatorStates) ? payload.indicatorStates : null;
    const inst = payload.activeInstrument ?? currentActiveInstrument;
    const ex = payload.activeExchange ?? currentActiveExchange;
    const tf = payload.activeTimeframe ?? currentActiveTimeframe;
    if (!inst && !tf && quotes.length === 0 && !candleSeries && candleSeriesList.length === 0 && !(indicatorStates && indicatorStates.length)) return;

    const sig = JSON.stringify({
      inst,
      ex,
      tf,
      p: quotes[0]?.price || null,
      clearCandleSeries,
      indCount: payload.visibleIndicators?.length || 0,
      indStates: indicatorStates ? indicatorStates.map((s) => `${s.name}:${s.status}`).join(",") : ""
    });
    if (sig === lastBroadcastSignature && quotes.length === 0 && !candleSeries && candleSeriesList.length === 0 && !clearCandleSeries) return;
    lastBroadcastSignature = sig;

    try {
      window.postMessage({
        source: "tradingview-live-feed",
        activeInstrument: inst || null,
        activeExchange: ex || null,
        activeTimeframe: tf || null,
        timeframeSource: wsAuthoritativeTimeframe ? "websocket" : "dom",
        assetClass: payload.assetClass || currentAssetClass || null,
        currencyCode: payload.currencyCode || currentCurrencyCode || null,
        tvType: payload.tvType || currentTvType || null,
        tickSize: payload.tickSize || currentTickSize || null,
        ohlc: payload.ohlc || null,
        visibleIndicators: Array.isArray(payload.visibleIndicators) ? payload.visibleIndicators : [],
        indicatorStates: indicatorStates || [],
        clearCandleSeries,
        quotes,
        candleSeries,
        candleSeriesList
      }, "*");
    } catch (_) {}
  }

  function normalizeLocalCandle(bar) {
    if (!bar || typeof bar !== "object") return null;
    const v = Array.isArray(bar.v) ? bar.v : (Array.isArray(bar) ? bar : null);
    if (!v || v.length < 5) return null;
    const ts = parseNumeric(v[0]);
    const open = parseNumeric(v[1]);
    const high = parseNumeric(v[2]);
    const low = parseNumeric(v[3]);
    const close = parseNumeric(v[4]);
    if (!ts || ts <= 0) return null;
    if (!open || open <= 0 || open > 1e12) return null;
    if (!high || high <= 0 || high > 1e12) return null;
    if (!low || low <= 0 || low > 1e12) return null;
    if (!close || close <= 0 || close > 1e12) return null;
    if (high < low) return null;
    const rawVol = v.length >= 6 && v[5] !== null && v[5] !== undefined && v[5] !== ""
      ? parseNumeric(v[5])
      : null;
    const volume = rawVol !== null && rawVol >= 0 && rawVol <= 1e15 ? rawVol : null;
    return { timestamp: ts, open, high, low, close, volume };
  }

  function buildLocalSeriesKey(symbol, tf, exchange) {
    const parts = parseSymbolPartsLocal(symbol || "");
    const ex = (exchange || parts.exchange || "").trim().toUpperCase();
    const norm = parts.norm || "UNKNOWN";
    const cleanTf = String(tf || "UNKNOWN").trim() || "UNKNOWN";
    const market = ex && norm !== "UNKNOWN" ? `${ex}:${norm}` : norm;
    return `${market}::${cleanTf}`;
  }

  function recordSymbolIdMapping(sessionId, symbolId, fullSym) {
    if (!symbolId || !fullSym) return;
    if (sessionId) symbolIdToSymbolMap.set(`${sessionId}:${symbolId}`, fullSym);
    symbolIdToSymbolMap.set(symbolId, fullSym);
    for (const meta of seriesMetaMap.values()) {
      if (meta.symbolId === symbolId && (!sessionId || !meta.sessionId || meta.sessionId === sessionId)) {
        const parts = parseSymbolPartsLocal(fullSym);
        meta.symbol = fullSym;
        meta.exchange = parts.exchange || meta.exchange || "";
      }
    }
  }

  function resolveMappedSymbol(sessionId, symbolId) {
    if (!symbolId) return "";
    return (sessionId ? symbolIdToSymbolMap.get(`${sessionId}:${symbolId}`) : "") ||
      symbolIdToSymbolMap.get(symbolId) || "";
  }

  function hasDifferentMappedSeriesSymbol(seriesId, currentSym) {
    for (const meta of seriesMetaMap.values()) {
      if (!meta || meta.seriesId === seriesId || !meta.symbol) continue;
      if (!currentSym || !symbolsMatch(meta.symbol, currentSym)) return true;
    }
    return false;
  }

  function recordSeriesBinding(sessionId, seriesId, symbolId, resStr) {
    if (!seriesId) return null;
    const sym = resolveMappedSymbol(sessionId, symbolId);
    const normTf = resStr ? normalizeTradingViewTimeframe(resStr) : "";
    if (seriesId && symbolId && /^sds_/.test(seriesId)) {
      seriesIdToSymbolIdMap.set(seriesId, symbolId);
    }
    const existing = (sessionId ? seriesMetaMap.get(`${sessionId}:${seriesId}`) : null) ||
      seriesMetaMap.get(seriesId) ||
      null;
    const fallbackActiveSym = (!sym && !existing?.symbol && currentActiveInstrument &&
        (seriesId === "sds_1" || (/^sds_\d+$/i.test(seriesId) && !symbolId)))
      ? currentActiveInstrument
      : "";
    const resolvedSym = sym || existing?.symbol || fallbackActiveSym || "";
    const parts = resolvedSym ? parseSymbolPartsLocal(resolvedSym) : { exchange: "", ticker: "" };
    const symMeta = parts.norm ? symbolMetadataMap.get(parts.norm) : null;
    const resolvedEx = (symMeta?.exchange || parts.exchange || existing?.exchange || "").trim().toUpperCase();
    const resolvedTf = normTf || existing?.timeframe || "";

    const meta = {
      sessionId: sessionId || existing?.sessionId || "",
      seriesId,
      symbolId: symbolId || existing?.symbolId || "",
      symbol: resolvedSym,
      exchange: resolvedEx,
      timeframe: resolvedTf
    };
    if (sessionId) seriesMetaMap.set(`${sessionId}:${seriesId}`, meta);
    seriesMetaMap.set(seriesId, meta);

    let contextUpdated = false;
    let isPrimarySeries = seriesId === "sds_1";
    if (isPrimarySeries && sessionId) {
      const domTf = normalizeTradingViewTimeframe(lastDomObservedTimeframe);
      const matchesDomTf = !domTf || !resolvedTf || resolvedTf === domTf;
      const matchesActiveSym = !currentActiveInstrument || !resolvedSym || symbolsMatch(currentActiveInstrument, resolvedSym);
      if (!primarySessionId) {
        if (matchesActiveSym && matchesDomTf) {
          primarySessionId = sessionId;
        } else if (domTf && resolvedTf && resolvedTf !== domTf) {
          isPrimarySeries = false;
        }
      } else if (sessionId !== primarySessionId) {
        if (domTf && resolvedTf === domTf && matchesActiveSym) {
          primarySessionId = sessionId;
        } else {
          isPrimarySeries = false;
        }
      }
    }
    if (isPrimarySeries) {
      if (resolvedSym && (!currentActiveInstrument || !symbolsMatch(currentActiveInstrument, resolvedSym))) {
        currentActiveInstrument = resolvedSym;
        currentActiveExchange = resolvedEx;
        lastDomPrice = null;
        lastDomHeartbeatAt = 0;
        contextUpdated = true;
      } else if (resolvedEx && resolvedEx !== currentActiveExchange) {
        currentActiveExchange = resolvedEx;
        contextUpdated = true;
      }
      if (resolvedTf) {
        wsAuthoritativeTimeframe = resolvedTf;
        const domIsCurrent = Boolean(
          lastDomObservedTimeframe &&
          (Date.now() - lastDomTimeframeAt) <= 2500
        );
        if (!domIsCurrent && resolvedTf !== currentActiveTimeframe) {
          currentActiveTimeframe = resolvedTf;
          contextUpdated = true;
        }
      }
    }
    return { meta, contextUpdated };
  }

  function upsertLocalCandles(symbol, exchange, timeframe, seriesId, incomingCandles, now) {
    if (!symbol || !Array.isArray(incomingCandles) || incomingCandles.length === 0) return null;
    const tf = String(timeframe || "UNKNOWN").trim() || "UNKNOWN";
    const key = buildLocalSeriesKey(symbol, tf, exchange);
    let entry = candleSeriesMap.get(key);
    if (!entry) {
      entry = {
        key,
        symbol,
        exchange: (exchange || "").trim().toUpperCase(),
        timeframe: tf,
        seriesId: seriesId || "",
        candles: [],
        updatedAt: now
      };
      candleSeriesMap.set(key, entry);
    }

    const base = entry.candles;
    if (incomingCandles.length <= 2 && base.length > 0 && incomingCandles[0].timestamp >= base[base.length - 1].timestamp) {
      for (const c of incomingCandles) {
        const tail = base[base.length - 1];
        if (tail && c.timestamp === tail.timestamp) {
          base[base.length - 1] = c;
        } else {
          base.push(c);
        }
      }
      if (base.length > MAX_CANDLES_LOCAL) {
        entry.candles = base.slice(base.length - MAX_CANDLES_LOCAL);
      }
    } else {
      const byTs = new Map();
      for (const c of base) byTs.set(c.timestamp, c);
      for (const c of incomingCandles) byTs.set(c.timestamp, c);
      const sorted = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
      entry.candles = sorted.length > MAX_CANDLES_LOCAL ? sorted.slice(sorted.length - MAX_CANDLES_LOCAL) : sorted;
    }

    entry.seriesId = seriesId || entry.seriesId;
    entry.updatedAt = now;
    if (candleSeriesMap.size > 24) {
      let oldestKey = null;
      let oldestAt = Infinity;
      for (const [k, v] of candleSeriesMap) {
        if (k !== key && v.updatedAt < oldestAt) {
          oldestAt = v.updatedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) candleSeriesMap.delete(oldestKey);
    }
    return entry;
  }

  function handleWsText(text) {
    if (!text || text.length < 4) return;
    const now = Date.now();
    const frames = splitTvFrames(text);
    const matchedQuotes = [];
    let latestCandleSeries = null;
    const candleSeriesByKey = new Map();
    let contextChanged = false;

    for (const frame of frames) {
      if (!frame || (!frame.startsWith("{") && !frame.startsWith("["))) continue;
      let parsed;
      try {
        parsed = JSON.parse(frame);
      } catch {
        continue;
      }

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.m === "resolve_symbol" && Array.isArray(parsed.p) && parsed.p.length >= 3) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const symId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const sym = extractSymbolFromSpec(parsed.p[2]);
          recordSymbolIdMapping(sessionId, symId, sym);
          continue;
        }

        if (parsed.m === "symbol_resolved" && Array.isArray(parsed.p) && parsed.p.length >= 3) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const symId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const info = parsed.p[2];
          if (info && typeof info === "object") {
            const fullSym = info.pro_name || info.full_name || info.name || "";
            recordSymbolIdMapping(sessionId, symId, fullSym);
            const norm = parseSymbolPartsLocal(fullSym).norm;
            if (norm) {
              const meta = {
                symbol: fullSym,
                exchange: info.exchange || info.listed_exchange || "",
                tvType: info.type || "",
                currencyCode: info.currency_code || "",
                tickSize: (Number(info.minmov) > 0 && Number(info.pricescale) > 0)
                  ? Number(info.minmov) / Number(info.pricescale)
                  : null
              };
              symbolMetadataMap.set(norm, meta);
              if (!currentActiveInstrument || symbolsMatch(currentActiveInstrument, fullSym)) {
                if (!currentActiveInstrument) {
                  currentActiveInstrument = fullSym;
                  contextChanged = true;
                }
                if (meta.exchange && meta.exchange !== currentActiveExchange) {
                  currentActiveExchange = meta.exchange;
                  contextChanged = true;
                }
                currentTvType = meta.tvType || currentTvType;
                currentCurrencyCode = meta.currencyCode || currentCurrencyCode;
                currentTickSize = meta.tickSize || currentTickSize;
              }
            }
          }
          continue;
        }

        if ((parsed.m === "create_series" || parsed.m === "modify_series") && Array.isArray(parsed.p)) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const seriesId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const symbolId = typeof parsed.p[3] === "string" ? parsed.p[3] : "";
          const rawRes = typeof parsed.p[4] === "string" ? parsed.p[4].trim() : "";
          const res = /^(\d+[SMHDW]?|D|W|M)$/i.test(rawRes) ? rawRes : "";
          const binding = recordSeriesBinding(sessionId, seriesId, symbolId, res);
          if (binding?.contextUpdated) contextChanged = true;
          continue;
        }

        if ((parsed.m === "du" || parsed.m === "timescale_update") && Array.isArray(parsed.p) && parsed.p.length >= 2) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          for (let idx = 1; idx < parsed.p.length; idx++) {
            const seriesContainer = parsed.p[idx];
            if (!seriesContainer || typeof seriesContainer !== "object" || Array.isArray(seriesContainer)) continue;
            for (const [seriesId, seriesObj] of Object.entries(seriesContainer)) {
              if (/^(?:st|study)/i.test(seriesId)) continue;
              const meta = (sessionId ? seriesMetaMap.get(`${sessionId}:${seriesId}`) : null) ||
                seriesMetaMap.get(seriesId) ||
                null;
              let sym = meta?.symbol || "";
              let tf = meta?.timeframe || "";
              const mappedSym = meta?.symbolId ? resolveMappedSymbol(sessionId, meta.symbolId) : "";
              if (!sym && mappedSym) {
                sym = mappedSym;
              }
              if (!sym && currentActiveInstrument && (
                seriesId === "sds_1" ||
                (/^sds_\d+$/i.test(seriesId) && !mappedSym && !hasDifferentMappedSeriesSymbol(seriesId, currentActiveInstrument))
              )) {
                sym = currentActiveInstrument;
                tf = tf || currentActiveTimeframe;
              }
              if (!sym) continue;
              if (!tf) tf = currentActiveTimeframe || "UNKNOWN";

              const bars = Array.isArray(seriesObj?.s) ? seriesObj.s
                : Array.isArray(seriesObj?.st) ? seriesObj.st
                : null;
              if (!bars || bars.length === 0) continue;

              const candleByTs = new Map();
              for (const b of bars) {
                const normalized = normalizeLocalCandle(b);
                if (normalized) candleByTs.set(normalized.timestamp, normalized);
              }
              if (candleByTs.size === 0) continue;

              const extractedCandles = Array.from(candleByTs.values()).sort((a, b) => a.timestamp - b.timestamp);
              const parts = parseSymbolPartsLocal(sym);
              const symEx = (meta?.exchange || parts.exchange || (currentActiveInstrument && symbolsMatch(currentActiveInstrument, sym) ? currentActiveExchange : "") || "").trim().toUpperCase();
              const entry = upsertLocalCandles(sym, symEx, tf, seriesId, extractedCandles, now);

              const lastCandle = extractedCandles[extractedCandles.length - 1];
              const quote = {
                instrument: sym,
                exchange: symEx,
                ticker: parts.ticker,
                price: lastCandle.close,
                open: lastCandle.open,
                high: lastCandle.high,
                low: lastCandle.low,
                volume: lastCandle.volume,
                timestamp: lastCandle.timestamp,
                timestampMs: lastCandle.timestamp < 1e11 ? Math.round(lastCandle.timestamp * 1000) : Math.round(lastCandle.timestamp),
                receivedAt: now
              };
              lastQuotesMap.set(sym, quote);

              const isTargetActive = (!currentActiveInstrument && seriesId === "sds_1") ||
                (currentActiveInstrument && symbolsMatch(currentActiveInstrument, sym));
              if (isTargetActive) {
                if (!currentActiveInstrument) {
                  currentActiveInstrument = sym;
                  if (symEx) currentActiveExchange = symEx;
                  contextChanged = true;
                }
                if (tf !== "UNKNOWN" && !currentActiveTimeframe) {
                  currentActiveTimeframe = tf;
                  contextChanged = true;
                }
                matchedQuotes.push(quote);
                const isSnapshot = parsed.m === "timescale_update" || extractedCandles.length > 5;
                latestCandleSeries = {
                  symbol: sym,
                  exchange: symEx,
                  timeframe: tf,
                  seriesId,
                  mode: isSnapshot ? "snapshot" : "update",
                  candles: isSnapshot && entry ? entry.candles.slice() : extractedCandles,
                  totalCount: entry ? entry.candles.length : extractedCandles.length,
                  updatedAt: now
                };
                candleSeriesByKey.set(`${seriesId}::${tf}`, latestCandleSeries);
              }
            }
          }
          continue;
        }

        if (parsed.m === "qsd" && Array.isArray(parsed.p) && parsed.p.length >= 2) {
          const qb = parsed.p[1];
          if (qb && qb.s === "ok" && qb.n && qb.v) {
            const lp = parseNumeric(qb.v.lp ?? qb.v.ask ?? qb.v.bid ?? qb.v.prev_close_price);
            if (lp && lp > 0) {
              const parts = parseSymbolPartsLocal(qb.n);
              const quote = {
                instrument: qb.n,
                exchange: parts.exchange || "",
                ticker: parts.ticker,
                price: lp,
                open: parseNumeric(qb.v.open_price),
                high: parseNumeric(qb.v.high_price),
                low: parseNumeric(qb.v.low_price),
                prevClose: parseNumeric(qb.v.prev_close_price),
                volume: parseNumeric(qb.v.volume),
                change: parseNumeric(qb.v.ch),
                changePercent: parseNumeric(qb.v.chp),
                timestamp: Number(qb.v.lp_time) > 0 ? Number(qb.v.lp_time) : (now / 1000),
                timestampMs: Number(qb.v.lp_time) > 0
                  ? (Number(qb.v.lp_time) < 1e11 ? Math.round(Number(qb.v.lp_time) * 1000) : Math.round(Number(qb.v.lp_time)))
                  : now,
                receivedAt: now
              };
              lastQuotesMap.set(qb.n, quote);
              if (currentActiveInstrument && symbolsMatch(currentActiveInstrument, qb.n)) {
                matchedQuotes.push(quote);
              }
            }
          }
        }
      }
    }

    if (matchedQuotes.length > 0 || latestCandleSeries || candleSeriesByKey.size > 0 || contextChanged) {
      broadcastChartUpdate({
        quotes: matchedQuotes,
        candleSeries: latestCandleSeries,
        candleSeriesList: Array.from(candleSeriesByKey.values())
      });
    }
  }

  function handleRawWsMessage(data) {
    if (!data) return;
    if (typeof data === "string") {
      handleWsText(data);
    } else if (data instanceof ArrayBuffer) {
      handleWsText(new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(data)));
    } else if (ArrayBuffer.isView(data)) {
      handleWsText(new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      data.text().then(handleWsText).catch(() => {});
    }
  }

  function inspectOutgoingWsText(data) {
    if (typeof data !== "string" || data.length < 6) return;
    const frames = splitTvFrames(data);
    let contextUpdated = false;
    for (const frame of frames) {
      if (!frame.startsWith("{")) continue;
      try {
        const parsed = JSON.parse(frame);
        if (parsed.m === "resolve_symbol" && Array.isArray(parsed.p) && parsed.p.length >= 3) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const symId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const sym = extractSymbolFromSpec(parsed.p[2]);
          recordSymbolIdMapping(sessionId, symId, sym);
        } else if ((parsed.m === "create_series" || parsed.m === "modify_series") && Array.isArray(parsed.p)) {
          const sessionId = typeof parsed.p[0] === "string" ? parsed.p[0] : "";
          const seriesId = typeof parsed.p[1] === "string" ? parsed.p[1] : "";
          const symbolId = typeof parsed.p[3] === "string" ? parsed.p[3] : "";
          const rawRes = typeof parsed.p[4] === "string" ? parsed.p[4].trim() : "";
          const res = /^(\d+[SMHDW]?|D|W|M)$/i.test(rawRes) ? rawRes : "";
          const binding = recordSeriesBinding(sessionId, seriesId, symbolId, res);
          if (binding?.contextUpdated) contextUpdated = true;
        }
      } catch (_) {}
    }
    if (contextUpdated) {
      broadcastChartUpdate();
    }
  }

  function inspectOutgoingWsData(data) {
    if (!data) return;
    if (typeof data === "string") {
      inspectOutgoingWsText(data);
    } else if (data instanceof ArrayBuffer) {
      inspectOutgoingWsText(new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(data)));
    } else if (ArrayBuffer.isView(data)) {
      inspectOutgoingWsText(new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      data.text().then(inspectOutgoingWsText).catch(() => {});
    }
  }

  function hookSocket(ws) {
    if (!ws || typeof ws.addEventListener !== "function" || hookedSockets.has(ws)) return;
    hookedSockets.add(ws);
    try {
      ws.addEventListener("message", function (event) {
        handleRawWsMessage(event.data);
      });
    } catch (_) {}
  }

  if (OrigWebSocket) {
    try {
      const WrappedWebSocket = new Proxy(OrigWebSocket, {
        construct(target, args, newTarget) {
          const instance = newTarget === WrappedWebSocket
            ? new target(...args)
            : Reflect.construct(target, args, newTarget);
          hookSocket(instance);
          return instance;
        }
      });
      window.WebSocket = WrappedWebSocket;
    } catch (_) {
      window.WebSocket = class extends OrigWebSocket {
        constructor(...args) {
          super(...args);
          hookSocket(this);
        }
      };
    }

    try {
      const origSend = OrigWebSocket.prototype.send;
      OrigWebSocket.prototype.send = function (...args) {
        hookSocket(this);
        inspectOutgoingWsData(args[0]);
        return origSend.apply(this, args);
      };
    } catch (_) {}

    try {
      const origAdd = OrigWebSocket.prototype.addEventListener;
      OrigWebSocket.prototype.addEventListener = function (type, listener, options) {
        hookSocket(this);
        return origAdd.apply(this, [type, listener, options]);
      };
    } catch (_) {}

    try {
      const desc = Object.getOwnPropertyDescriptor(OrigWebSocket.prototype, "onmessage");
      if (desc && desc.configurable && typeof desc.set === "function") {
        const origSet = desc.set;
        const origGet = desc.get;
        Object.defineProperty(OrigWebSocket.prototype, "onmessage", {
          configurable: true,
          enumerable: desc.enumerable,
          get() {
            return origGet ? origGet.call(this) : undefined;
          },
          set(fn) {
            hookSocket(this);
            return origSet.call(this, fn);
          }
        });
      }
    } catch (_) {}
  }

  function detectSymbolFromUrl() {
    try {
      const url = new URL(window.location.href);
      const symParam = url.searchParams.get("symbol");
      if (symParam && symParam.trim().length >= 1) {
        return symParam.trim();
      }
      const pathMatch = url.pathname.match(/\/symbols\/([A-Za-z0-9_]+)-([A-Za-z0-9._-]+)\/?/);
      if (pathMatch) {
        return `${pathMatch[1]}:${pathMatch[2]}`;
      }
      const simpleMatch = url.pathname.match(/\/symbols\/([A-Za-z0-9._-]+)\/?/);
      if (simpleMatch) {
        return simpleMatch[1];
      }
    } catch (_) {}
    return "";
  }

  function detectSymbolFromTitle() {
    try {
      const title = (document.title || "").trim();
      if (!title || /^tradingview\b/i.test(title)) {
        return { symbol: "", price: null };
      }
      const head = title.split(/\s+[—–|]\s+|\s+-\s+TradingView/i)[0].trim();

      // Pattern A: Price first! e.g. "103.452 ▲ AUDJPY", "₹2,450.25 RELIANCE", "$94,123.45 BTCUSD"
      const priceFirst = head.match(/^[₹$€£¥]?\s*([0-9][0-9,]*(?:\.[0-9]+)?)(?![%A-Za-z0-9])\s*(?:[▲▼△▽↑↓•·|]|\s|[+\-−]?\d+(?:\.\d+)?%)+\s*([A-Z][A-Z0-9_:\/.\-!]{0,23})/i);
      if (priceFirst && !/^(TRADINGVIEW|CHARTS?|MARKETS?)$/i.test(priceFirst[2])) {
        const price = parseNumeric(priceFirst[1]);
        if (price && price > 0) {
          return { symbol: priceFirst[2].trim(), price };
        }
      }

      // Pattern B: Symbol first, skipping timeframe tokens (15m/1h/1D) and percentage changes (+0.12%)
      const symFirst = head.match(/^([A-Z0-9_:\/.\-!]{1,24})\b(.*)$/i);
      if (symFirst && !/^(TRADINGVIEW|CHARTS?|MARKETS?)$/i.test(symFirst[1]) && !normalizeTradingViewTimeframe(symFirst[1])) {
        const sym = symFirst[1].trim();
        const rest = symFirst[2] || "";
        const cleanedRest = rest
          .replace(/[+\-−]?\d+(?:\.\d+)?\s*%/g, " ")
          .replace(/\b\d+\s*(?:s|sec|secs|m|min|mins|h|hr|hrs|d|w|mo)\b/gi, " ");
        const priceToken = cleanedRest.match(/(?:^|[\s₹$€£¥▲▼△▽↑↓•·|])([0-9][0-9,]*(?:\.[0-9]+)?)(?=$|[\s▲▼△▽↑↓•·|])/);
        const price = priceToken ? parseNumeric(priceToken[1]) : null;
        return { symbol: sym, price: price && price > 0 ? price : null };
      }
    } catch (_) {}
    return { symbol: "", price: null };
  }

  function extractToolbarTimeframeText(el) {
    if (!el || typeof el !== "object") return "";
    const valAttr = el.getAttribute?.("data-value");
    if (valAttr) return valAttr.trim();
    const valNode = el.querySelector?.("[class*='value-']");
    if (valNode && valNode.textContent) return valNode.textContent.trim();
    return (el.textContent || "").trim();
  }

  function findActiveIntervalButton() {
    const container = document.querySelector("#header-toolbar-intervals");
    if (!container) return document.querySelector("[data-name='time-interval-menu-button']");
    const explicit = container.querySelector(
      "button[aria-checked='true'], button[aria-pressed='true'], button[data-active='true'], [aria-checked='true'], [aria-pressed='true'], [data-active='true']"
    );
    if (explicit) return explicit;
    const buttons = Array.from(container.querySelectorAll("button, [role='button'], [data-value]"));
    for (const btn of buttons) {
      const cls = typeof btn.className === "string" ? btn.className : (btn.getAttribute?.("class") || "");
      const tokens = cls.split(/\s+/).filter(Boolean);
      if (tokens.some((tok) => /^(?:isActive|active|isSelected|selected|isChecked|checked)(?:[-_]|$)/i.test(tok) && !/interactive/i.test(tok))) {
        return btn;
      }
    }
    const namedBtn = container.querySelector("[data-name='time-interval-menu-button']");
    if (namedBtn) return namedBtn;

    // Support modern TradingView DOM where selected TF renders inside <div class="value-...">1m</div>
    const valueNodes = Array.from(container.querySelectorAll("[class*='value-']") || []);
    const tfValueNodes = valueNodes.filter((v) => Boolean(normalizeTradingViewTimeframe((v.textContent || "").trim())));
    if (tfValueNodes.length === 1) {
      return tfValueNodes[0].closest?.("button, [role='button'], [data-role='button'], [tabindex], [class*='button-']") || tfValueNodes[0];
    }
    for (const v of tfValueNodes) {
      const btn = v.closest?.("button, [role='button'], [data-role='button'], [class*='button-']") || v.parentElement;
      const cls = typeof btn?.className === "string" ? btn.className : (btn?.getAttribute?.("class") || "");
      if (/\bmenu[-_]/i.test(cls) || btn?.querySelector?.("[class*='arrow-']")) {
        return btn;
      }
    }

    const tfButtons = buttons.filter((b) => Boolean(normalizeTradingViewTimeframe(extractToolbarTimeframeText(b))));
    if (tfButtons.length === 1) return tfButtons[0];

    return document.querySelector("[data-name='time-interval-menu-button']");
  }

  function detectDomLegendState() {
    const info = {
      symbol: "",
      exchange: "",
      timeframe: "",
      ohlc: null,
      price: null,
      visibleIndicators: [],
      indicatorStates: []
    };

    try {
      // 1. Primary chart legend series item
      const legendSeries = document.querySelector("[data-name='legend-series-item']");
      if (legendSeries) {
        const titleEl = legendSeries.querySelector("[data-name='legend-source-title']");
        const exEl = legendSeries.querySelector("[data-name='legend-source-exchange']");
        const intEl = legendSeries.querySelector("[data-name='legend-source-interval']");
        const titleText = (titleEl?.textContent || "").trim();
        const exText = (exEl?.textContent || "").trim();
        const intText = (intEl?.textContent || "").replace(/^[·•|,;\s]+|[·•|,;\s]+$/g, "").trim();

        if (titleText) info.symbol = titleText;
        if (exText) info.exchange = exText.replace(/^[·•\s]+|[·•\s]+$/g, "");
        if (intText) info.timeframe = normalizeTradingViewTimeframe(intText);
        if (!info.timeframe) {
          const titleWrapText = (legendSeries.querySelector("[class*='titleWrapper']")?.textContent || "").trim();
          const dotMatch = titleWrapText.match(/[·•|]\s*(\d+\s*[smhdw]?|1\s*mo|D|W|M)\b/i);
          if (dotMatch) info.timeframe = normalizeTradingViewTimeframe(dotMatch[1]);
        }

        // Read OHLC values from legend (labeled O/H/L/C or positional numeric items)
        let valEls = legendSeries.querySelectorAll("[data-name='legend-value-item']");
        if (valEls.length === 0) {
          valEls = legendSeries.querySelectorAll("[class*='valueItem'], [class*='valueValue']");
        }
        if (valEls.length > 0) {
          const values = {};
          const positionalPrices = [];
          for (const vEl of valEls) {
            const raw = (vEl.textContent || "").trim();
            if (!raw || raw.includes("%")) continue;
            const labeled = raw.match(/^([OHLC])\s*[₹$€£¥]?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
            if (labeled) {
              const key = labeled[1].toUpperCase();
              const val = parseNumeric(labeled[2]);
              if (val && val > 0) values[key] = val;
            } else {
              const posVal = extractPositivePrice(raw);
              if (posVal && posVal > 0) positionalPrices.push(posVal);
            }
          }
          if (values.C || values.O) {
            info.ohlc = {
              open: values.O ?? null,
              high: values.H ?? null,
              low: values.L ?? null,
              close: values.C ?? null
            };
            if (values.C && values.C > 0) info.price = values.C;
          } else if (positionalPrices.length >= 4) {
            info.ohlc = {
              open: positionalPrices[0],
              high: positionalPrices[1],
              low: positionalPrices[2],
              close: positionalPrices[3]
            };
            info.price = positionalPrices[3];
          } else if (positionalPrices.length === 1) {
            info.ohlc = { open: null, high: null, low: null, close: positionalPrices[0] };
            info.price = positionalPrices[0];
          }
        }
      }

      // 2. Fallback to Buy/Sell floating chart buttons if legend OHLC is hidden
      if (!info.price) {
        const orderPriceEl = document.querySelector(
          "[data-name='buy-order-button'] [class*='price'], " +
          "[data-name='sell-order-button'] [class*='price']"
        );
        if (orderPriceEl) {
          const p = extractPositivePrice(orderPriceEl.textContent || "");
          if (p && p > 0) info.price = p;
        }
      }

      // 3. Fallback to header symbol search button
      if (!info.symbol) {
        const headerSym = document.querySelector("#header-toolbar-symbol-search");
        if (headerSym) {
          const text = (headerSym.textContent || headerSym.getAttribute("aria-label") || "").trim();
          const cleaned = text.replace(/Symbol Search/i, "").trim();
          if (cleaned && cleaned.length >= 1 && cleaned.length <= 30) {
            info.symbol = cleaned.split(/\s+/)[0];
          }
        }
      }

      // 4. Fallback to Details widget or Watchlist ONLY when its symbol matches active chart symbol
      if (!info.price) {
        const refSym = info.symbol || currentActiveInstrument || "";
        if (refSym) {
          const detailsWidget = document.querySelector("[data-name='details-widget']");
          if (detailsWidget) {
            const detSymEl = detailsWidget.querySelector("[data-name='details-symbol'], [class*='symbolName']");
            const detSym = (detSymEl?.textContent || "").trim();
            if (detSym && symbolsMatch(refSym, detSym)) {
              const detPriceEl = detailsWidget.querySelector("[class*='last-'], [class*='lastPrice'], [data-name='last-price']");
              if (detPriceEl) {
                const p = extractPositivePrice(detPriceEl.textContent || "");
                if (p && p > 0) info.price = p;
              }
            }
          }
        }
      }

      // 5. Header interval toolbar (strictly avoiding 'interactive-*' CSS false matches on 1m button)
      const activeIntBtn = findActiveIntervalButton();
      if (activeIntBtn) {
        const val = extractToolbarTimeframeText(activeIntBtn);
        const normTf = normalizeTradingViewTimeframe(val);
        if (normTf) info.timeframe = normTf;
      }

      // 6. Legend study indicators with separate LOADING vs LOADED tracking.
      // Query each known legend container separately: a single comma-separated selector is
      // brittle (older/mocked DOM implementations only recognize one arm of the list) and
      // makes verification depend on one selector shape. Multiple independent signals are
      // merged and de-duplicated below.
      const seenStudyNodes = new Set();
      const candidateStudyNodes = [];
      const studySelectors = ["[data-name='legend-studies-item']", "[data-name='legend-source-item']"];
      for (const selector of studySelectors) {
        let nodes = [];
        try { nodes = Array.from(document.querySelectorAll(selector) || []); } catch (_) { nodes = []; }
        for (const node of nodes) {
          if (!node || seenStudyNodes.has(node)) continue;
          seenStudyNodes.add(node);
          candidateStudyNodes.push(node);
        }
      }
      for (const item of candidateStudyNodes) {
        if (!item) continue;
        if (item.getAttribute?.("data-name") === "legend-series-item" || item.closest?.("[data-name='legend-series-item']")) continue;
        if (item.querySelector?.("[data-name='legend-source-interval']") || item.querySelector?.("[data-name='legend-source-exchange']")) continue;

        const nameEl = item.querySelector("[data-name='legend-source-title']");
        const name = (nameEl?.textContent || "").trim();
        if (!name || (info.symbol && symbolsMatch(name, info.symbol))) continue;
        const valEls = [];
        for (const valueSelector of ["[data-name='legend-value-item']", "[class*='valueValue']"]) {
          try {
            for (const valEl of Array.from(item.querySelectorAll(valueSelector) || [])) {
              if (!valEls.includes(valEl)) valEls.push(valEl);
            }
          } catch (_) {}
        }
        const vals = [];
        for (const v of valEls) {
          const txt = (v.textContent || "").trim();
          if (!txt) continue;
          if (txt !== "∅" && !/^n\/a$/i.test(txt) && !/^\.\.\.$|^…$/.test(txt) && !/loading/i.test(txt)) {
            vals.push(txt);
          }
        }
        const status = vals.length > 0 ? "LOADED" : "LOADING";
        info.indicatorStates.push({ name, values: vals.slice(0, 6), status });
        info.visibleIndicators.push(vals.length ? `${name}: ${vals.slice(0, 4).join(", ")}` : `${name} (loading)`);
        if (info.visibleIndicators.length >= 10) break;
      }
    } catch (_) {}

    return info;
  }

  function sniffChartState() {
    try {
      const dom = detectDomLegendState();
      const titleInfo = detectSymbolFromTitle();
      const urlSymbol = detectSymbolFromUrl();

      let rawSymbol = dom.symbol || urlSymbol || titleInfo.symbol || "";
      let exchange = dom.exchange || "";

      if (rawSymbol.includes(":")) {
        const parts = parseSymbolPartsLocal(rawSymbol);
        if (!exchange && parts.exchange) exchange = parts.exchange;
        rawSymbol = parts.ticker;
      }

      // TradingView legend title sometimes renders full description ("Australian Dollar / Japanese Yen"
      // or single-word "Gold" / "Bitcoin") while header button or title has the ticker ("AUDJPY" / "XAUUSD" / "BTCUSDT").
      const headerSymEl = document.querySelector("#header-toolbar-symbol-search");
      const headerRaw = (headerSymEl?.textContent || "").replace(/Symbol Search/i, "").trim();
      const headerTicker = headerRaw.split(/\s+/)[0] || "";
      const wsKnownActive = Boolean(currentActiveInstrument && (
        symbolMetadataMap.has(parseSymbolPartsLocal(currentActiveInstrument).norm) ||
        seriesMetaMap.get("sds_1")?.symbol
      ));
      const headerMatchesWs = Boolean(wsKnownActive && headerTicker && symbolsMatch(currentActiveInstrument, headerTicker) &&
        !symbolsMatch(currentActiveInstrument, rawSymbol));
      const legendLooksDescriptive = Boolean(rawSymbol && (
        rawSymbol.includes(" ") ||
        rawSymbol.length > 20 ||
        (headerTicker && /^[A-Z0-9._\-!]{2,15}$/.test(headerTicker) && /[a-z]/.test(rawSymbol) && !symbolsMatch(rawSymbol, headerTicker))
      ));
      if (headerTicker && headerTicker.length >= 1 && headerTicker.length <= 20 && (!rawSymbol || legendLooksDescriptive || headerMatchesWs)) {
        rawSymbol = headerTicker;
      } else if (titleInfo.symbol && (!rawSymbol || rawSymbol.includes(" ") || rawSymbol.length > 20)) {
        const tParts = parseSymbolPartsLocal(titleInfo.symbol);
        if (!exchange && tParts.exchange) exchange = tParts.exchange;
        rawSymbol = tParts.ticker;
      }

      const fullInstrument = rawSymbol
        ? (exchange ? `${exchange}:${rawSymbol}` : rawSymbol)
        : "";

      const isSymbolChanged = Boolean(
        fullInstrument &&
        (!currentActiveInstrument || !symbolsMatch(currentActiveInstrument, fullInstrument))
      );

      if (isSymbolChanged) {
        currentActiveInstrument = fullInstrument;
        currentActiveExchange = exchange;
        primarySessionId = "";
        wsAuthoritativeTimeframe = "";
        currentAssetClass = "";
        currentCurrencyCode = "";
        currentTvType = "";
        currentTickSize = null;
        lastDomPrice = null;
        lastDomHeartbeatAt = 0;
      } else {
        if (fullInstrument && !currentActiveInstrument) currentActiveInstrument = fullInstrument;
        if (exchange && !currentActiveExchange) currentActiveExchange = exchange;
      }

      if (dom.timeframe) {
        lastDomObservedTimeframe = dom.timeframe;
        lastDomTimeframeAt = Date.now();
        if (dom.timeframe !== currentActiveTimeframe) {
          currentActiveTimeframe = dom.timeframe;
        }
      }

      const norm = currentActiveInstrument ? parseSymbolPartsLocal(currentActiveInstrument).norm : "";
      const meta = norm ? symbolMetadataMap.get(norm) : null;
      if (meta) {
        currentActiveExchange = meta.exchange || currentActiveExchange;
        currentTvType = meta.tvType || currentTvType;
        currentCurrencyCode = meta.currencyCode || currentCurrencyCode;
        currentTickSize = meta.tickSize || currentTickSize;
      }

      const now = Date.now();
      const price = dom.price || (titleInfo.symbol && currentActiveInstrument && symbolsMatch(currentActiveInstrument, titleInfo.symbol) ? titleInfo.price : (!titleInfo.symbol ? titleInfo.price : null)) || null;
      const quotes = [];
      if (currentActiveInstrument && price && price > 0) {
        if (isSymbolChanged || price !== lastDomPrice || (now - lastDomHeartbeatAt >= 2000)) {
          lastDomPrice = price;
          lastDomHeartbeatAt = now;
          quotes.push({
            instrument: currentActiveInstrument,
            exchange: currentActiveExchange || "",
            ticker: parseSymbolPartsLocal(currentActiveInstrument).ticker,
            price,
            open: dom.ohlc?.open || null,
            high: dom.ohlc?.high || null,
            low: dom.ohlc?.low || null,
            timestamp: now / 1000,
            timestampMs: now,
            receivedAt: now
          });
        }
      } else if (isSymbolChanged && currentActiveInstrument) {
        for (const cachedQuote of lastQuotesMap.values()) {
          if (symbolsMatch(currentActiveInstrument, cachedQuote.instrument) && (now - cachedQuote.receivedAt) <= 10_000) {
            quotes.push(cachedQuote);
            break;
          }
        }
      }

      if (currentActiveInstrument || currentActiveTimeframe || quotes.length > 0) {
        broadcastChartUpdate({
          activeInstrument: currentActiveInstrument,
          activeExchange: currentActiveExchange,
          activeTimeframe: currentActiveTimeframe,
          assetClass: currentAssetClass,
          currencyCode: currentCurrencyCode,
          tvType: currentTvType,
          tickSize: currentTickSize,
          ohlc: dom.ohlc,
          visibleIndicators: dom.visibleIndicators,
          indicatorStates: dom.indicatorStates,
          quotes
        });
      }
    } catch (_) {}
  }

  function findActiveCandleEntry(requestedTimeframe = "") {
    if (!currentActiveInstrument || candleSeriesMap.size === 0) return null;
    const tf = normalizeTradingViewTimeframe(requestedTimeframe) || currentActiveTimeframe || "UNKNOWN";
    const key = buildLocalSeriesKey(currentActiveInstrument, tf, currentActiveExchange);
    if (candleSeriesMap.has(key)) return candleSeriesMap.get(key);
    for (const entry of candleSeriesMap.values()) {
      const entryFull = (entry.exchange && !String(entry.symbol).includes(":")) ? `${entry.exchange}:${entry.symbol}` : entry.symbol;
      if (entry.timeframe === tf && symbolsMatch(currentActiveInstrument, entryFull)) {
        return entry;
      }
    }
    if (tf === "UNKNOWN") {
      let best = null;
      for (const entry of candleSeriesMap.values()) {
        const entryFull = (entry.exchange && !String(entry.symbol).includes(":")) ? `${entry.exchange}:${entry.symbol}` : entry.symbol;
        if (symbolsMatch(currentActiveInstrument, entryFull)) {
          if (!best || entry.updatedAt > best.updatedAt) best = entry;
        }
      }
      return best;
    }
    return null;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "tradingview-live-feed-control") {
      return;
    }
    if (event.data.action === "SYNC") {
      // Timeframe exploration may query the just-visited series while the DOM
      // and TradingView's primary series are still reporting the previous one.
      // Resolve the requested interval from our per-symbol series cache instead
      // of returning a stale active-series snapshot.
      const requestedTimeframe = normalizeTradingViewTimeframe(event.data.timeframe || "");
      const entry = findActiveCandleEntry(requestedTimeframe);
      const allActiveSeries = [];
      if (!requestedTimeframe && currentActiveInstrument) {
        for (const cached of candleSeriesMap.values()) {
          if (!cached || !Array.isArray(cached.candles) || cached.candles.length === 0) continue;
          const entryFull = (cached.exchange && !String(cached.symbol).includes(":"))
            ? `${cached.exchange}:${cached.symbol}`
            : cached.symbol;
          if (symbolsMatch(currentActiveInstrument, entryFull)) {
            allActiveSeries.push({
              symbol: cached.symbol,
              exchange: cached.exchange,
              timeframe: cached.timeframe,
              seriesId: cached.seriesId,
              mode: "snapshot",
              candles: cached.candles.slice(),
              totalCount: cached.candles.length,
              updatedAt: cached.updatedAt
            });
          }
        }
      }
      const primarySeries = entry && entry.candles.length > 0
        ? {
            symbol: entry.symbol,
            exchange: entry.exchange,
            timeframe: entry.timeframe,
            seriesId: entry.seriesId,
            mode: "snapshot",
            candles: entry.candles.slice(),
            totalCount: entry.candles.length,
            updatedAt: entry.updatedAt
          }
        : null;
      const cachedQuote = currentActiveInstrument
        ? Array.from(lastQuotesMap.values()).find((q) => symbolsMatch(currentActiveInstrument, q.instrument))
        : null;
      broadcastChartUpdate({
        activeInstrument: currentActiveInstrument,
        activeExchange: currentActiveExchange,
        activeTimeframe: currentActiveTimeframe,
        quotes: cachedQuote ? [cachedQuote] : [],
        clearCandleSeries: Boolean(requestedTimeframe && !entry),
        candleSeries: primarySeries,
        candleSeriesList: allActiveSeries.length > 0 ? allActiveSeries : (primarySeries ? [primarySeries] : [])
      });
    }
  });

  sniffChartState();
  setInterval(sniffChartState, 400);
  window.addEventListener("focus", sniffChartState);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) sniffChartState();
  });
  window.addEventListener("click", () => {
    setTimeout(sniffChartState, 100);
    setTimeout(sniffChartState, 400);
  }, true);

  try {
    const observer = new MutationObserver(() => {
      sniffChartState();
    });
    if (document.documentElement) {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-checked", "aria-pressed", "class"]
      });
    }
  } catch (_) {}
})();
