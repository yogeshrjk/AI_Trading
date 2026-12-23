import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TWELVE_DATA_BASE_URL,
  TD_CACHE_TTL_MS,
  normalizeTwelveDataSymbol,
  mapTimeframeToTwelveData,
  getScalpingTimeframes,
  parseTwelveDataTimeSeries,
  analyzeScalpingSetup
} from "./shared/twelvedata-engine.mjs";
import {
  DECISION_MODEL,
  LIVE_MODEL,
  isGeminiConfigured,
  evaluateScalpDecision,
  attachGeminiLiveWebSocketServer
} from "./lib/gemini-scalp-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

const ALLOWED_DIRS = [
  path.join(__dirname, "sidepanel"),
  path.join(__dirname, "shared"),
  path.join(__dirname, "assets")
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

// Server-side-only Twelve Data API key store.
// Prioritizes process.env.TWELVE_DATA_API_KEY; falls back to in-memory session key set via /api/twelvedata/key.
let sessionTwelveDataKey = "";

// Short-lived per-symbol/timeframe candle cache to deliver sub-second repeat scans
// while conserving Twelve Data API credits (free tier: 8 credits/minute).
const tdCandleCache = new Map();
const MAX_CACHE_ENTRIES = 120;
const MAX_JSON_BODY_BYTES = 8 * 1024;
const MAX_DECISION_BODY_BYTES = 1_500_000;
const TD_FETCH_TIMEOUT_MS = 10_000;

function getTwelveDataKeyInfo() {
  if (sessionTwelveDataKey.length >= 8) {
    return { key: sessionTwelveDataKey, configured: true, source: "session" };
  }
  const envKey = String(process.env.TWELVE_DATA_API_KEY || "").trim();
  if (envKey.length >= 8) return { key: envKey, configured: true, source: "env" };
  return { key: "", configured: false, source: "none" };
}

function pruneCache() {
  if (tdCandleCache.size <= MAX_CACHE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of tdCandleCache.entries()) {
    if (now - v.fetchedAt > v.ttlMs) tdCandleCache.delete(k);
  }
  while (tdCandleCache.size > MAX_CACHE_ENTRIES) {
    const firstKey = tdCandleCache.keys().next().value;
    tdCandleCache.delete(firstKey);
  }
}

async function fetchTwelveDataSeries(symbol, timeframe, apiKey, { outputsize = 90, forceRefresh = false } = {}) {
  const interval = mapTimeframeToTwelveData(timeframe);
  if (!interval) {
    return { ok: false, code: 400, error: `Unsupported interval: ${timeframe}`, fromCache: false };
  }
  const cacheKey = `${symbol}|${interval}`;
  const ttlMs = TD_CACHE_TTL_MS[timeframe] || 20_000;
  const cached = tdCandleCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < cached.ttlMs) {
    return { ok: true, data: cached.data, fromCache: true };
  }

  // Strictly allowlisted host & fixed path (prevents SSRF).
  const targetUrl = new URL("/time_series", TWELVE_DATA_BASE_URL);
  targetUrl.searchParams.set("symbol", symbol);
  targetUrl.searchParams.set("interval", interval);
  targetUrl.searchParams.set("outputsize", String(Math.max(30, Math.min(200, outputsize))));
  targetUrl.searchParams.set("timezone", "UTC");
  targetUrl.searchParams.set("apikey", apiKey);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TD_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(targetUrl, {
      method: "GET",
      signal: controller.signal,
      headers: { Accept: "application/json" }
    });
    let payload;
    try {
      payload = await resp.json();
    } catch {
      return { ok: false, code: 502, error: "Twelve Data returned an invalid response.", fromCache: false };
    }
    const parsed = parseTwelveDataTimeSeries(payload, { symbol, timeframe });
    if (!parsed.ok) {
      // Never echo query strings or API keys in errors.
      const safeMsg = String(parsed.error || "Twelve Data request failed.").replace(apiKey, "[redacted]");
      return { ok: false, code: parsed.code || resp.status || 502, error: safeMsg, fromCache: false };
    }
    tdCandleCache.set(cacheKey, { fetchedAt: Date.now(), ttlMs, data: parsed });
    pruneCache();
    return { ok: true, data: parsed, fromCache: false };
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, code: 504, error: "Twelve Data request timed out. Try again.", fromCache: false };
    }
    return { ok: false, code: 502, error: "Unable to reach Twelve Data API.", fromCache: false };
  } finally {
    clearTimeout(timeout);
  }
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    "Content-Type": MIME_TYPES[".json"],
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (contentType && !contentType.includes("application/json")) {
    throw Object.assign(new Error("Expected application/json request body."), { statusCode: 415 });
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Request payload too large."), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Body must be a JSON object.");
    }
    return parsed;
  } catch {
    throw Object.assign(new Error("Invalid JSON body."), { statusCode: 400 });
  }
}

function isAllowedPath(filePath) {
  const normalized = path.resolve(filePath);
  return ALLOWED_DIRS.some(
    (dir) => normalized === dir || normalized.startsWith(dir + path.sep)
  );
}

function injectPreviewShim(html, { addBaseHref = false } = {}) {
  let out = html;
  if (addBaseHref && !/<base\s/i.test(out)) {
    out = out.replace(/<head([^>]*)>/i, '<head$1>\n  <base href="/sidepanel/">');
  }
  const shimTag = '  <script src="/web-shim.js"></script>\n';
  const tdTag = out.includes("twelvedata-client.js")
    ? ""
    : '\n  <script src="/sidepanel/twelvedata-client.js" defer></script>';
  const geminiTag = out.includes("gemini-live-client.js")
    ? ""
    : '\n  <script src="/sidepanel/gemini-live-client.js" defer></script>';
  if (out.includes('<script type="module" src="panel.js"></script>')) {
    out = out.replace(
      '<script type="module" src="panel.js"></script>',
      shimTag + '  <script type="module" src="panel.js"></script>' + tdTag + geminiTag
    );
  } else {
    out = out.replace("</body>", shimTag + tdTag + geminiTag + "\n</body>");
  }
  return out;
}

async function servePanelHtml(res, options) {
  const panelPath = path.join(__dirname, "sidepanel", "panel.html");
  const rawHtml = await fs.readFile(panelPath, "utf-8");
  const html = injectPreviewShim(rawHtml, options);
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[".html"],
    "Cache-Control": "no-store"
  });
  res.end(html);
}

async function handleApiRequest(req, res, pathname) {
  if (pathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")) {
    const td = getTwelveDataKeyInfo();
    sendJson(res, 200, {
      ok: true,
      mode: "web-preview",
      twelveDataConfigured: td.configured,
      geminiConfigured: isGeminiConfigured()
    });
    return true;
  }

  if (pathname === "/api/gemini/status" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      configured: isGeminiConfigured(),
      decisionModel: DECISION_MODEL,
      liveModel: LIVE_MODEL
    });
    return true;
  }

  if (pathname === "/api/decision/evaluate" && req.method === "POST") {
    if (!isGeminiConfigured()) {
      sendJson(res, 400, {
        ok: false,
        code: "MISSING_GEMINI_KEY",
        error: "GEMINI_API_KEY is not configured in server environment (Settings > Secrets)."
      });
      return true;
    }
    const body = await readJsonBody(req, MAX_DECISION_BODY_BYTES);
    const snapshot = body.snapshot && typeof body.snapshot === "object" && !Array.isArray(body.snapshot)
      ? body.snapshot
      : null;
    if (!snapshot) {
      sendJson(res, 400, { ok: false, error: "Provide a market snapshot object to evaluate." });
      return true;
    }
    const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
    try {
      const result = await evaluateScalpDecision(snapshot, imageBase64);
      sendJson(res, 200, result);
    } catch (err) {
      const status = Number(err?.statusCode) || Number(err?.status) || 502;
      sendJson(res, status >= 400 && status < 600 ? status : 502, {
        ok: false,
        code: err?.code || "DECISION_FAILED",
        error: err?.message ? String(err.message) : "Gemini Decision 2 evaluation failed."
      });
    }
    return true;
  }

  if (pathname === "/api/twelvedata/status" && req.method === "GET") {
    const td = getTwelveDataKeyInfo();
    sendJson(res, 200, {
      ok: true,
      configured: td.configured,
      source: td.source
    });
    return true;
  }

  if (pathname === "/api/twelvedata/key" && req.method === "POST") {
    const body = await readJsonBody(req);
    const key = String(body.apiKey || "").trim().replace(/^["']|["']$/g, "").trim();
    if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._-]+$/.test(key)) {
      sendJson(res, 400, { ok: false, error: "Enter a valid Twelve Data API key (8–128 letters, digits, _, -, or .)." });
      return true;
    }
    sessionTwelveDataKey = key;
    tdCandleCache.clear();
    sendJson(res, 200, { ok: true, configured: true, source: "session" });
    return true;
  }

  if (pathname === "/api/twelvedata/key" && req.method === "DELETE") {
    sessionTwelveDataKey = "";
    tdCandleCache.clear();
    const td = getTwelveDataKeyInfo();
    sendJson(res, 200, { ok: true, configured: td.configured, source: td.source });
    return true;
  }

  if (pathname === "/api/twelvedata/analyze" && req.method === "POST") {
    const td = getTwelveDataKeyInfo();
    if (!td.configured) {
      sendJson(res, 400, {
        ok: false,
        code: "MISSING_API_KEY",
        error: "Add your Twelve Data API key in Settings (or TWELVE_DATA_API_KEY in secrets) to start live scalping scans."
      });
      return true;
    }

    const body = await readJsonBody(req);
    const norm = normalizeTwelveDataSymbol(body.symbol);
    if (!norm.ok) {
      sendJson(res, 400, { ok: false, error: norm.error });
      return true;
    }

    const mode = body.mode === "INTRADAY" ? "INTRADAY" : "SCALPING";
    const { entry: entryTf, setup: setupTf, bias: biasTf } = getScalpingTimeframes(body.interval || "1m", mode);
    const includeHtf = body.multiTimeframe !== false;
    const minRiskReward = Math.max(1.2, Math.min(5, Number(body.minRiskReward) || 1.5));
    const riskPercent = Math.max(0.1, Math.min(10, Number(body.riskPercent) || 1));
    const useClosedCandles = body.candleMode !== "provisional";
    const forceRefresh = body.forceRefresh === true;

    const startTime = Date.now();
    const tfsToFetch = includeHtf ? [entryTf, setupTf, biasTf] : [entryTf];

    // Fetch entry + cached higher timeframes in parallel for minimal latency.
    const results = await Promise.all(
      tfsToFetch.map(async (tf) => ({
        tf,
        res: await fetchTwelveDataSeries(norm.symbol, tf, td.key, {
          outputsize: tf === entryTf ? 100 : 75,
          forceRefresh: tf === entryTf ? forceRefresh : false
        })
      }))
    );

    const seriesByTf = {};
    const cacheHits = [];
    let creditsUsed = 0;
    let entryError = null;
    const htfWarnings = [];

    for (const { tf, res: fetchRes } of results) {
      if (fetchRes.ok) {
        seriesByTf[tf] = fetchRes.data;
        if (fetchRes.fromCache) cacheHits.push(tf);
        else creditsUsed += 1;
      } else {
        if (!fetchRes.fromCache) creditsUsed += fetchRes.code === 429 ? 0 : 1;
        if (tf === entryTf) entryError = fetchRes;
        else htfWarnings.push(`${tf}: ${fetchRes.error}`);
      }
    }

    if (entryError) {
      const httpStatus = entryError.code === 429 ? 429 : entryError.code === 401 ? 401 : 400;
      sendJson(res, httpStatus, {
        ok: false,
        code: entryError.code,
        error: entryError.error
      });
      return true;
    }

    const latencyMs = Date.now() - startTime;
    const analysis = analyzeScalpingSetup({
      symbol: norm.symbol,
      exchange: norm.exchange,
      entryTf,
      setupTf,
      biasTf,
      mode,
      seriesByTf,
      minRiskReward,
      riskPercent,
      useClosedCandles,
      latencyMs,
      cacheHits,
      creditsUsed
    });

    if (!analysis.ok) {
      sendJson(res, 422, analysis);
      return true;
    }

    const payload = {
      ...analysis,
      warnings: htfWarnings
    };

    if (body.includeDecision === true && isGeminiConfigured()) {
      try {
        const st = analysis.status || {};
        const compactSnapshot = {
          symbol: analysis.symbol,
          exchange: analysis.exchange,
          entryTf: analysis.entryTf,
          setupTf: analysis.setupTf,
          biasTf: analysis.biasTf,
          currentPrice: st.lastPrice ?? null,
          barChangePercent: st.barChangePercent ?? null,
          direction: st.direction || "WAIT",
          scores: analysis.scores || null,
          fastEmas: analysis.fastEmas || null,
          technicalIndicators: st.technicalSnapshot?.indicators || null,
          alignment: st.multiTimeframe?.combination?.alignment || null,
          coverage: st.multiTimeframe?.coverage || null,
          marketStructure: st.marketStructure || null,
          smcStage: st.smc?.stage || null,
          lastSweep: st.smc?.lastSweep || null,
          signalLevels: st.signal || null,
          recentCandles: Array.isArray(st.candles) ? st.candles.slice(-20) : []
        };
        payload.decisionResult = await evaluateScalpDecision(compactSnapshot);
      } catch (err) {
        payload.decisionError = err?.message ? String(err.message) : "Gemini Decision 2 evaluation failed.";
      }
    }

    sendJson(res, 200, payload);
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname.startsWith("/api/")) {
      const handled = await handleApiRequest(req, res, pathname);
      if (!handled) sendJson(res, 404, { ok: false, error: "API route not found." });
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      await servePanelHtml(res, { addBaseHref: true });
      return;
    }

    if (pathname === "/sidepanel/panel.html") {
      await servePanelHtml(res, { addBaseHref: false });
      return;
    }

    if (pathname === "/web-shim.js") {
      const shim = await fs.readFile(path.join(__dirname, "web-shim.js"));
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[".js"],
        "Cache-Control": "no-store"
      });
      res.end(req.method === "HEAD" ? undefined : shim);
      return;
    }

    if (pathname === "/favicon.ico") {
      const iconPath = path.join(__dirname, "assets", "icon-32.png");
      const data = await fs.readFile(iconPath);
      res.writeHead(200, { "Content-Type": MIME_TYPES[".png"] });
      res.end(req.method === "HEAD" ? undefined : data);
      return;
    }

    const relativePath = pathname.replace(/^\/+/, "");
    const resolved = path.resolve(__dirname, relativePath);
    if (!isAllowedPath(resolved)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const data = await fs.readFile(resolved);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache"
    });
    res.end(req.method === "HEAD" ? undefined : data);
  } catch (err) {
    const status = err?.statusCode || (err?.code === "ENOENT" || err instanceof URIError ? 404 : 500);
    if (String(req.url || "").startsWith("/api/")) {
      sendJson(res, status, { ok: false, error: status === 500 ? "Internal Server Error" : err.message });
      return;
    }
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(status === 404 ? "Not Found" : "Internal Server Error");
  }
});

attachGeminiLiveWebSocketServer(server);

server.listen(PORT, HOST, () => {
  const td = getTwelveDataKeyInfo();
  console.log(
    `TradingView Gemini Chart Companion preview running at http://${HOST}:${PORT} (Twelve Data: ${td.source}, Gemini: ${isGeminiConfigured() ? "configured" : "missing"}, Decision: ${DECISION_MODEL}, Live: ${LIVE_MODEL})`
  );
});
