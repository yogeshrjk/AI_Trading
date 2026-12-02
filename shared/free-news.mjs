// Free public financial news RSS (Google News RSS) + economic calendar JSON helpers.
// Zero paid search APIs or third-party keys required.

import { parseSymbolParts, inferBiasFromText } from "./core.mjs";

export const GOOGLE_NEWS_RSS_BASE = "https://news.google.com/rss/search";
export const FREE_ECONOMIC_CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
export const CALENDAR_CACHE_TTL_MS = 10 * 60_000;

const CURRENCY_CODES = ["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD", "CNY", "INR"];

const SYMBOL_QUERY_HINTS = {
  XAUUSD: "XAUUSD gold price news",
  GOLD: "gold price XAUUSD market news",
  XAGUSD: "silver price XAGUSD market news",
  BTCUSDT: "Bitcoin BTC crypto market news",
  BTCUSD: "Bitcoin BTC crypto market news",
  ETHUSDT: "Ethereum ETH crypto market news",
  ETHUSD: "Ethereum ETH crypto market news",
  USOIL: "WTI crude oil price news",
  UKOIL: "Brent crude oil price news",
  SPX: "S&P 500 stock market news",
  SPX500: "S&P 500 stock market news",
  NDX: "Nasdaq 100 stock market news",
  NAS100: "Nasdaq 100 stock market news",
  US30: "Dow Jones US30 market news",
  NIFTY: "Nifty 50 India stock market news",
  BANKNIFTY: "Bank Nifty India stock market news",
  RELIANCE: "Reliance Industries NSE stock news"
};

function decodeXmlEntities(text) {
  return String(text || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function getRelevantMacroScopes({ symbol = "", exchange = "", assetClass = "" } = {}) {
  const parts = parseSymbolParts(symbol);
  const ticker = String(parts.ticker || symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const scopes = new Set();
  for (const code of CURRENCY_CODES) {
    if (ticker.includes(code)) scopes.add(code);
  }
  const ac = String(assetClass || "").toUpperCase();
  const ex = String(exchange || parts.exchange || "").toUpperCase();
  if (ac === "INDIAN_STOCK" || ex === "NSE" || ex === "BSE" || ticker.includes("NIFTY")) {
    scopes.add("INR");
    scopes.add("USD");
  }
  if (ac === "CRYPTO" || ticker.startsWith("BTC") || ticker.startsWith("ETH") || ticker.endsWith("USDT")) {
    scopes.add("USD");
  }
  if (ac === "COMMODITY" || ticker.startsWith("XAU") || ticker.startsWith("XAG") || ticker.includes("OIL")) {
    scopes.add("USD");
  }
  if (scopes.size === 0) scopes.add("USD");
  return Array.from(scopes);
}

export function buildFreeNewsSearchQuery({ symbol = "", exchange = "", assetClass = "" } = {}) {
  const parts = parseSymbolParts(symbol);
  const ticker = String(parts.ticker || symbol || "").trim();
  const clean = ticker.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (SYMBOL_QUERY_HINTS[clean]) return SYMBOL_QUERY_HINTS[clean];

  const ac = String(assetClass || "").toUpperCase();
  const ex = String(exchange || parts.exchange || "").toUpperCase();
  if (ac === "FOREX" || /^[A-Z]{6}$/.test(clean)) {
    return `${clean} forex market news`;
  }
  if (ac === "INDIAN_STOCK" || ex === "NSE" || ex === "BSE") {
    return `${clean} NSE stock news`;
  }
  if (ac === "CRYPTO" || clean.endsWith("USDT") || clean.endsWith("USDC")) {
    return `${clean.replace(/USDT$|USDC$/, "")} crypto market news`;
  }
  if (ac === "INDEX") {
    return `${clean} index market news`;
  }
  return `${clean || ticker} financial market news`;
}

export function buildGoogleNewsRssUrl(params = {}) {
  const q = buildFreeNewsSearchQuery(params);
  return `${GOOGLE_NEWS_RSS_BASE}?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
}

export function parseGoogleNewsRss(xmlText, limit = 6) {
  const text = typeof xmlText === "string" ? xmlText : "";
  if (!text || (!text.includes("<item") && !text.includes("<rss"))) return [];
  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(text)) !== null && items.length < limit) {
    const block = match[1];
    const titleRaw = (block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "";
    const linkRaw = (block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || "";
    const pubDateRaw = (block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] || "";
    const sourceMatch = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
    const sourceAttrs = sourceMatch?.[1] || "";
    const sourceUrlAttr = (sourceAttrs.match(/url=["']([^"']+)["']/i) || [])[1] || "";
    const sourceName = decodeXmlEntities(sourceMatch?.[2] || "");

    const title = decodeXmlEntities(titleRaw).slice(0, 180);
    const link = decodeXmlEntities(linkRaw);
    const pubDate = decodeXmlEntities(pubDateRaw).slice(0, 60);
    if (!title) continue;

    let safeUrl = "";
    let domain = "";
    for (const candidateUrl of [sourceUrlAttr, link]) {
      try {
        const parsed = new URL(candidateUrl);
        if (parsed.protocol === "https:") {
          if (!safeUrl) safeUrl = parsed.href;
          if (!domain || !parsed.hostname.includes("news.google.com")) {
            domain = parsed.hostname.replace(/^www\./i, "");
          }
        }
      } catch {}
    }
    if (!safeUrl) safeUrl = "https://news.google.com";
    if (!domain) domain = sourceName.toLowerCase().replace(/\s+/g, "") || "news.google.com";

    items.push({
      title,
      link: safeUrl,
      pubDate,
      sourceName: sourceName || domain,
      sourceDomain: domain
    });
  }
  return items;
}

export function parseEconomicCalendarJson(jsonData, { scopes = [], now = Date.now(), windowHours = 24 } = {}) {
  const rows = Array.isArray(jsonData) ? jsonData : [];
  const scopeSet = new Set((Array.isArray(scopes) ? scopes : []).map((s) => String(s || "").toUpperCase()));
  const events = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const name = typeof row.title === "string" ? row.title.trim().slice(0, 120) : "";
    const scope = typeof row.country === "string" ? row.country.trim().toUpperCase().slice(0, 12) : "";
    const scheduledAt = typeof row.date === "string" ? row.date.trim().slice(0, 80) : "";
    const rawImpact = String(row.impact || "").trim().toUpperCase();
    const impact = rawImpact === "HIGH" ? "HIGH"
      : rawImpact === "MEDIUM" ? "MEDIUM"
      : rawImpact === "LOW" ? "LOW"
      : "UNKNOWN";
    if (!name || !scheduledAt) continue;
    const ts = Date.parse(scheduledAt);
    if (!Number.isFinite(ts) || ts < now - 60 * 60_000 || ts > now + windowHours * 60 * 60_000) continue;
    if (scopeSet.size > 0 && scope && !scopeSet.has(scope) && !(impact === "HIGH" && scope === "USD")) {
      continue;
    }
    events.push({
      name,
      scheduledAt,
      timeZone: "UTC",
      scope: scope || "GLOBAL",
      impact,
      forecast: typeof row.forecast === "string" ? row.forecast.trim().slice(0, 24) : "",
      previous: typeof row.previous === "string" ? row.previous.trim().slice(0, 24) : "",
      sourceName: "FairEconomy Calendar",
      sourceUrl: FREE_ECONOMIC_CALENDAR_URL
    });
  }
  return events
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))
    .slice(0, 4);
}

export function buildFreeNewsSummaryPrompt({
  symbol = "",
  exchange = "",
  assetClass = "UNKNOWN",
  timeframe = "15m",
  marketTrend = "NEUTRAL",
  asOfIso = "",
  timeZone = "UTC",
  headlines = [],
  upcomingEvents = [],
  chartEventContext = ""
} = {}) {
  return [
    `Analyze the fetched free financial RSS headlines and upcoming economic calendar events for ${exchange ? exchange + ":" + symbol : symbol} (${assetClass}, ${timeframe}, chart bias=${marketTrend}).`,
    `Current time: ${asOfIso} (${timeZone}).`,
    chartEventContext ? `TradingView visible chart marker (untrusted unless supported below): ${chartEventContext}` : "",
    `FETCHED HEADLINES (${headlines.length}): ${JSON.stringify(headlines.slice(0, 6))}`,
    `FETCHED UPCOMING CALENDAR EVENTS (${upcomingEvents.length}): ${JSON.stringify(upcomingEvents.slice(0, 4))}`,
    "RULES:",
    "1. Base your assessment ONLY on the fetched headlines and calendar events above. Do NOT invent headlines, events, timestamps, URLs, or quotes.",
    "2. Set impact='HIGH_EVENT_RISK' if a HIGH-impact scheduled event above is within 60 minutes of current time; otherwise classify SUPPORTIVE, CONFLICTING, NEUTRAL, or NONE_FOUND based on headlines.",
    "3. Keep summary factual and <= 260 characters.",
    'Return STRICT JSON only (no markdown): {"newsFound":true|false,"impact":"SUPPORTIVE|CONFLICTING|HIGH_EVENT_RISK|NEUTRAL|NONE_FOUND","bias":"BULLISH|BEARISH|NEUTRAL","summary":"...","catalysts":["..."],"eventRiskWarning":"..."}'
  ].filter(Boolean).join("\n");
}

export function synthesizeDeterministicFreeNews({
  symbol = "",
  headlines = [],
  upcomingEvents = [],
  now = Date.now()
} = {}) {
  const cleanHeadlines = Array.isArray(headlines) ? headlines : [];
  const cleanEvents = Array.isArray(upcomingEvents) ? upcomingEvents : [];
  const imminentHigh = cleanEvents.find((e) => {
    if (e.impact !== "HIGH") return false;
    const ts = Date.parse(e.scheduledAt);
    return Number.isFinite(ts) && ts >= now - 60 * 60_000 && ts <= now + 60 * 60_000;
  });

  if (cleanHeadlines.length === 0 && cleanEvents.length === 0) {
    return {
      newsFound: false,
      impact: "NONE_FOUND",
      bias: "NEUTRAL",
      summary: `No major recent RSS headlines or upcoming calendar events found for ${symbol}; rely on SMC & technical structure.`,
      catalysts: [],
      upcomingEvents: [],
      eventRiskWarning: "",
      sources: []
    };
  }

  const combinedText = cleanHeadlines.map((h) => h.title).join(" | ");
  const bias = inferBiasFromText(combinedText);
  const catalysts = cleanHeadlines.slice(0, 3).map((h) => h.title.slice(0, 120));
  const sources = Array.from(new Set([
    ...cleanHeadlines.map((h) => h.sourceDomain).filter(Boolean),
    ...(cleanEvents.length ? ["nfs.faireconomy.media"] : [])
  ])).slice(0, 6);

  const summary = imminentHigh
    ? `High-impact ${imminentHigh.scope} event (${imminentHigh.name}) within 60m. Wait for post-event volatility to settle.`
    : cleanHeadlines.length > 0
      ? `Free RSS (${cleanHeadlines[0].sourceName}): ${cleanHeadlines[0].title}`.slice(0, 260)
      : `Upcoming ${cleanEvents[0].scope} event: ${cleanEvents[0].name} at ${cleanEvents[0].scheduledAt}.`.slice(0, 260);

  return {
    newsFound: true,
    impact: imminentHigh ? "HIGH_EVENT_RISK" : (bias === "NEUTRAL" ? "NEUTRAL" : "SUPPORTIVE"),
    bias,
    summary,
    catalysts,
    upcomingEvents: cleanEvents.slice(0, 4),
    eventRiskWarning: imminentHigh
      ? `${imminentHigh.name} (${imminentHigh.scope}) scheduled at ${imminentHigh.scheduledAt} ${imminentHigh.timeZone}.`
      : "",
    sources
  };
}
