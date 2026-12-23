// Direct client controller for Twelve Data API fast scalping scans.
// Works completely standalone (Chrome extension / static browser) by saving the API key in
// chrome.storage.local (or localStorage fallback) and fetching https://api.twelvedata.com/time_series
// directly with shared/twelvedata-engine.mjs.
// When no local key is saved and a preview server with TWELVE_DATA_API_KEY is reachable,
// seamlessly uses /api/twelvedata/analyze so server env keys stay strictly server-side.

import {
  TWELVE_DATA_BASE_URL,
  TD_CACHE_TTL_MS,
  normalizeTwelveDataSymbol,
  mapTimeframeToTwelveData,
  getScalpingTimeframes,
  parseTwelveDataTimeSeries,
  analyzeScalpingSetup
} from "../shared/twelvedata-engine.mjs";

(function initTwelveDataClient() {
  if (typeof document === "undefined" || typeof window === "undefined") return;

  const $ = (id) => document.getElementById(id);

  const el = {
    card: $("td-scalp-card"),
    badge: $("td-status-badge"),
    symbolInput: $("td-symbol-input"),
    intervalSelect: $("td-interval-select"),
    autoSelect: $("td-auto-select"),
    scanBtn: $("td-scan-btn"),
    autoBtn: $("td-auto-btn"),
    statusText: $("td-status-text"),
    metrics: $("td-metrics"),
    openSettingsBtn: $("td-open-settings"),
    presets: Array.from(document.querySelectorAll(".td-preset-chip")),
    // Settings view elements
    keyState: $("td-key-state"),
    keyInput: $("td-api-key"),
    revealKey: $("td-reveal-key"),
    saveKey: $("td-save-key"),
    removeKey: $("td-remove-key"),
    keyMessage: $("td-key-message")
  };

  if (!el.card) return;

  const STORAGE_KEY = "twelveDataApiKey";
  const PREF_SYMBOL_KEY = "tdScalpSymbol";
  const PREF_INTERVAL_KEY = "tdScalpInterval";
  const PREF_AUTO_MS_KEY = "tdScalpAutoMs";
  const TD_FETCH_TIMEOUT_MS = 10_000;
  const STATUS_TIMEOUT_MS = 2_500;
  const MAX_CACHE_ENTRIES = 120;

  const tdCandleCache = new Map();

  let configured = false;
  let keySource = "none"; // "local" | "env" | "none"
  let localApiKey = "";
  let scanning = false;
  let autoTimer = null;
  let autoIntervalMs = 15_000;
  let lastScanSymbol = "";
  let countdownTimer = null;
  let nextScanAt = 0;

  const isHttpOrigin = window.location.protocol === "http:" || window.location.protocol === "https:";

  function sanitizeApiKey(raw) {
    return String(raw || "").trim().replace(/^["']|["']$/g, "").trim();
  }

  function isValidApiKey(key) {
    return key.length >= 8 && key.length <= 128 && /^[A-Za-z0-9._-]+$/.test(key);
  }

  // Storage helpers: prefer chrome.storage.local (Chrome MV3 extension), fall back to localStorage.
  function hasChromeStorage() {
    return Boolean(typeof chrome !== "undefined" && chrome?.storage?.local?.get && chrome?.storage?.local?.set);
  }

  async function readStoredApiKey() {
    if (hasChromeStorage()) {
      try {
        const result = await chrome.storage.local.get([STORAGE_KEY]);
        const key = sanitizeApiKey(result?.[STORAGE_KEY]);
        if (isValidApiKey(key)) return key;
      } catch {}
    }
    try {
      const key = sanitizeApiKey(localStorage.getItem(STORAGE_KEY));
      if (isValidApiKey(key)) return key;
    } catch {}
    return "";
  }

  async function writeStoredApiKey(key) {
    let saved = false;
    if (hasChromeStorage()) {
      try {
        await chrome.storage.local.set({ [STORAGE_KEY]: key });
        saved = true;
      } catch {}
    }
    if (!saved) {
      localStorage.setItem(STORAGE_KEY, key);
      saved = true;
    }
    return saved;
  }

  async function deleteStoredApiKey() {
    if (hasChromeStorage()) {
      try {
        await chrome.storage.local.remove([STORAGE_KEY]);
      } catch {}
    }
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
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

  async function fetchTwelveDataSeriesDirect(symbol, timeframe, apiKey, { outputsize = 90, forceRefresh = false } = {}) {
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
      return { ok: false, code: 502, error: "Unable to reach api.twelvedata.com. Check your connection.", fromCache: false };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function analyzeDirectly(params, apiKey) {
    const norm = normalizeTwelveDataSymbol(params.symbol);
    if (!norm.ok) return { ok: false, status: 400, error: norm.error };

    const mode = params.mode === "INTRADAY" ? "INTRADAY" : "SCALPING";
    const { entry: entryTf, setup: setupTf, bias: biasTf } = getScalpingTimeframes(params.interval || "1m", mode);
    const includeHtf = params.multiTimeframe !== false;
    const minRiskReward = Math.max(1.2, Math.min(5, Number(params.minRiskReward) || 1.5));
    const riskPercent = Math.max(0.1, Math.min(10, Number(params.riskPercent) || 1));
    const useClosedCandles = params.candleMode !== "provisional";
    const forceRefresh = params.forceRefresh === true;

    const startTime = Date.now();
    const tfsToFetch = includeHtf ? [entryTf, setupTf, biasTf] : [entryTf];

    const results = await Promise.all(
      tfsToFetch.map(async (tf) => ({
        tf,
        res: await fetchTwelveDataSeriesDirect(norm.symbol, tf, apiKey, {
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
      const status = entryError.code === 429 ? 429 : entryError.code === 401 ? 401 : 400;
      return { ok: false, status, code: entryError.code, error: entryError.error };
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

    if (!analysis.ok) return { ...analysis, status: 422 };
    return { ...analysis, status: 200, warnings: htfWarnings };
  }

  // Restore non-sensitive user preferences (symbol, timeframe, auto interval).
  try {
    const savedSym = localStorage.getItem(PREF_SYMBOL_KEY);
    if (savedSym && el.symbolInput) el.symbolInput.value = savedSym;
    const savedTf = localStorage.getItem(PREF_INTERVAL_KEY);
    if (savedTf && el.intervalSelect && ["1m", "5m", "15m"].includes(savedTf)) {
      el.intervalSelect.value = savedTf;
    }
    const rawAuto = localStorage.getItem(PREF_AUTO_MS_KEY);
    if (rawAuto !== null && el.autoSelect) {
      const savedAuto = Number(rawAuto);
      if ([0, 10000, 15000, 30000, 60000].includes(savedAuto)) {
        autoIntervalMs = savedAuto > 0 ? savedAuto : 15_000;
        el.autoSelect.value = String(savedAuto);
      }
    }
  } catch {}

  function setStatus(text, kind = "idle") {
    if (!el.statusText) return;
    el.statusText.textContent = text;
    el.statusText.className = "td-status-text " + kind;
  }

  function setBadge(text, kind = "idle") {
    if (!el.badge) return;
    el.badge.textContent = text;
    el.badge.className = "td-status-badge " + kind;
  }

  function showKeyMessage(text, kind = "error") {
    if (!el.keyMessage) return;
    el.keyMessage.textContent = text;
    el.keyMessage.classList.toggle("saved", kind === "saved");
  }

  function renderKeyState() {
    if (el.keyState) {
      if (configured) {
        el.keyState.textContent = keySource === "env"
          ? "Configured via server environment (TWELVE_DATA_API_KEY)"
          : "Saved locally — fetches directly from api.twelvedata.com";
        el.keyState.classList.add("saved");
      } else {
        el.keyState.textContent = "No Twelve Data key configured";
        el.keyState.classList.remove("saved");
      }
    }
    if (el.removeKey) {
      el.removeKey.disabled = keySource !== "local";
      el.removeKey.textContent = keySource === "local" ? "Remove key" : "Remove key";
    }
    if (el.openSettingsBtn) {
      el.openSettingsBtn.hidden = configured;
    }
    if (!configured && !scanning) {
      setBadge("KEY REQUIRED", "warn");
    } else if (configured && !autoTimer && !scanning && ["KEY REQUIRED", "CHECKING", "OFFLINE"].includes(el.badge?.textContent || "")) {
      setBadge("READY", "ready");
    }
  }

  function highlightActivePreset(symbol) {
    const clean = String(symbol || "").trim().toUpperCase();
    for (const chip of el.presets) {
      const target = String(chip.dataset.symbol || "").toUpperCase();
      chip.classList.toggle("active", clean === target);
      chip.setAttribute("aria-pressed", String(clean === target));
    }
  }

  function getSelectedMode() {
    const modeSelect = $("trading-mode-select");
    return modeSelect && modeSelect.value === "INTRADAY" ? "INTRADAY" : "SCALPING";
  }

  function getRiskPercent() {
    const inp = $("risk-percent");
    const val = inp ? parseFloat(inp.value) : 1;
    return Number.isFinite(val) && val > 0 ? val : 1;
  }

  function getMinRiskReward() {
    const sel = $("smc-min-rr-select");
    const val = sel ? parseFloat(sel.value) : 1.5;
    if (el.intervalSelect?.value === "1m" && (!Number.isFinite(val) || val <= 2)) return 1.5;
    return Number.isFinite(val) && val >= 1.2 ? val : 1.5;
  }

  function getCandleMode() {
    const sel = $("smc-candle-mode-select");
    return sel && sel.value === "provisional" ? "provisional" : "closed";
  }

  function isMtfEnabled() {
    const btn = $("toggle-mtf");
    return btn ? btn.getAttribute("aria-pressed") !== "false" : true;
  }

  function dispatchPanelStatus(status) {
    if (!status) return;
    if (typeof window.__tvccDispatchStatus === "function") {
      window.__tvccDispatchStatus(status);
      return;
    }
    window.dispatchEvent(new CustomEvent("tvcc:status", { detail: status }));
  }

  async function checkServerEnvStatus() {
    if (!isHttpOrigin) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
    try {
      const resp = await fetch("/api/twelvedata/status", {
        cache: "no-store",
        signal: controller.signal
      });
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshKeyStatus() {
    // 1. Always check local browser/extension key first (no server required).
    const stored = await readStoredApiKey();
    if (stored) {
      localApiKey = stored;
      configured = true;
      keySource = "local";
      renderKeyState();
      if (!lastScanSymbol) {
        setStatus("Ready for direct scalping scans. Pick a pair and click Scan Now.", "ready");
      }
      return;
    }

    localApiKey = "";

    // 2. If running on HTTP(S) with no local key, optionally check server env key.
    const serverStatus = await checkServerEnvStatus();
    if (serverStatus?.configured) {
      configured = true;
      keySource = serverStatus.source === "session" ? "env" : (serverStatus.source || "env");
      renderKeyState();
      if (!lastScanSymbol) {
        setStatus("Ready for fast scalping scans. Pick a pair and click Scan Now.", "ready");
      }
      return;
    }

    // 3. No local or server key yet — cleanly prompt user to save one directly.
    configured = false;
    keySource = "none";
    renderKeyState();
    setStatus("Add your free Twelve Data API key in Settings to scan live FX, Gold, Crypto, and stocks directly.", "warn");
  }

  function updateAutoButton() {
    if (!el.autoBtn) return;
    const running = Boolean(autoTimer);
    el.autoBtn.classList.toggle("active", running);
    el.autoBtn.setAttribute("aria-pressed", String(running));
    el.autoBtn.textContent = running ? "Stop Auto" : "Auto-Scan";
  }

  function stopAutoScan(silent = false) {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    nextScanAt = 0;
    updateAutoButton();
    if (!silent && configured) {
      setBadge("READY", "ready");
      setStatus("Auto-scan stopped. Click Scan Now or Auto-Scan to resume.", "idle");
    }
  }

  function startCountdown() {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      if (!autoTimer || scanning || !nextScanAt) return;
      const left = Math.max(0, Math.ceil((nextScanAt - Date.now()) / 1000));
      setBadge(`NEXT ${left}S`, "live");
    }, 1000);
  }

  function startAutoScan() {
    const selectedMs = Number(el.autoSelect?.value);
    const ms = Number.isFinite(selectedMs) && selectedMs >= 10_000 ? selectedMs : 15_000;
    autoIntervalMs = ms;
    if (el.autoSelect && Number(el.autoSelect.value) < 10_000) {
      el.autoSelect.value = String(ms);
    }
    try { localStorage.setItem(PREF_AUTO_MS_KEY, String(ms)); } catch {}
    stopAutoScan(true);
    nextScanAt = Date.now() + ms;
    autoTimer = setInterval(() => {
      nextScanAt = Date.now() + autoIntervalMs;
      void runScan({ forceRefresh: false, fromAuto: true });
    }, ms);
    updateAutoButton();
    startCountdown();
    void runScan({ forceRefresh: true, fromAuto: false });
  }

  async function runScan({ forceRefresh = true, fromAuto = false } = {}) {
    if (scanning) return;
    const rawSymbol = String(el.symbolInput?.value || "").trim().toUpperCase();
    if (!rawSymbol) {
      setBadge("SYMBOL", "warn");
      setStatus("Enter a market symbol first (e.g. EUR/USD, XAU/USD, BTC/USD, AAPL).", "warn");
      el.symbolInput?.focus();
      return;
    }

    if (!configured) {
      await refreshKeyStatus();
      if (!configured) {
        setBadge("KEY REQUIRED", "warn");
        setStatus("Add your Twelve Data API key in Settings first.", "warn");
        return;
      }
    }

    const interval = el.intervalSelect?.value || "1m";
    try {
      localStorage.setItem(PREF_SYMBOL_KEY, rawSymbol);
      localStorage.setItem(PREF_INTERVAL_KEY, interval);
    } catch {}
    highlightActivePreset(rawSymbol);

    scanning = true;
    if (el.scanBtn) {
      el.scanBtn.disabled = true;
      el.scanBtn.textContent = "Scanning…";
    }
    setBadge("SCANNING", "live");
    setStatus(`Fetching ${rawSymbol} (${interval}) via Twelve Data…`, "live");

    const scanParams = {
      symbol: rawSymbol,
      interval,
      mode: getSelectedMode(),
      multiTimeframe: isMtfEnabled(),
      minRiskReward: getMinRiskReward(),
      riskPercent: getRiskPercent(),
      candleMode: getCandleMode(),
      forceRefresh
    };

    try {
      let httpStatus = 200;
      let data;

      if (localApiKey) {
        data = await analyzeDirectly(scanParams, localApiKey);
        httpStatus = data.status || (data.ok ? 200 : 400);
      } else {
        const resp = await fetch("/api/twelvedata/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(scanParams)
        });
        httpStatus = resp.status;
        data = await resp.json().catch(() => ({ ok: false, error: "Invalid server response." }));
      }

      if (!data.ok) {
        if (data.code === "MISSING_API_KEY") {
          configured = false;
          keySource = "none";
          renderKeyState();
          stopAutoScan(true);
          setBadge("KEY REQUIRED", "warn");
          setStatus(data.error || "Add your Twelve Data API key in Settings.", "warn");
        } else if (httpStatus === 429 || data.code === 429) {
          setBadge("RATE LIMIT", "warn");
          setStatus("Twelve Data rate limit reached (free tier: 8 req/min). Slow down Auto-Scan to 30s–60s.", "warn");
        } else {
          setBadge("ERROR", "err");
          setStatus(data.error || "Unable to analyze symbol.", "err");
        }
        return;
      }

      lastScanSymbol = data.symbol;
      if (el.symbolInput && data.symbol) {
        el.symbolInput.value = data.symbol;
        highlightActivePreset(data.symbol);
      }

      if (data.status) {
        dispatchPanelStatus(data.status);
      }

      const dir = data.status?.direction || "WAIT";
      const badgeKind = dir === "BUY" ? "buy" : dir === "SELL" ? "sell" : "live";
      setBadge(fromAuto && autoTimer ? `${dir} · AUTO` : dir, badgeKind);

      const cacheTxt = Array.isArray(data.cacheHits) && data.cacheHits.length
        ? `cached: ${data.cacheHits.join("/")}`
        : "fresh";
      const warnTxt = Array.isArray(data.warnings) && data.warnings.length
        ? ` · HTF notice: ${data.warnings[0]}`
        : "";
      setStatus(
        `${data.symbol} ${data.entryTf} · ${dir} · Buy ${data.scores?.buy ?? 0} vs Sell ${data.scores?.sell ?? 0}${warnTxt}`,
        badgeKind === "buy" ? "buy" : badgeKind === "sell" ? "sell" : "ready"
      );
      if (el.metrics) {
        el.metrics.textContent = `${data.latencyMs}ms · ${data.creditsUsed} credit${data.creditsUsed === 1 ? "" : "s"} (${cacheTxt}) · ${data.entryTf}/${data.setupTf}/${data.biasTf}`;
        el.metrics.hidden = false;
      }

      const st = data.status || {};
      const snapshot = {
        symbol: data.symbol,
        exchange: data.exchange || "",
        entryTf: data.entryTf,
        setupTf: data.setupTf,
        biasTf: data.biasTf,
        currentPrice: st.lastPrice ?? null,
        barChangePercent: st.barChangePercent ?? null,
        direction: st.direction || "WAIT",
        scores: data.scores || null,
        fastEmas: data.fastEmas || null,
        technicalIndicators: st.technicalSnapshot?.indicators || null,
        alignment: st.multiTimeframe?.combination?.alignment || null,
        coverage: st.multiTimeframe?.coverage || null,
        marketStructure: st.marketStructure || null,
        smcStage: st.smc?.stage || null,
        lastSweep: st.smc?.lastSweep || null,
        signalLevels: st.signal || null,
        recentCandles: Array.isArray(st.candles) ? st.candles.slice(-20) : []
      };
      window.dispatchEvent(new CustomEvent("tvcc:twelvedata-result", {
        detail: {
          snapshot,
          analyzedAt: data.analyzedAt || Date.now(),
          fromAuto
        }
      }));

      if (autoTimer) {
        nextScanAt = Date.now() + autoIntervalMs;
      }
    } catch {
      setBadge("OFFLINE", "err");
      setStatus("Network error while fetching Twelve Data.", "err");
    } finally {
      scanning = false;
      if (el.scanBtn) {
        el.scanBtn.disabled = false;
        el.scanBtn.textContent = "Scan Now";
      }
    }
  }

  // Bind UI interactions
  if (el.scanBtn) {
    el.scanBtn.addEventListener("click", () => {
      void runScan({ forceRefresh: true, fromAuto: false });
    });
  }

  if (el.autoBtn) {
    el.autoBtn.addEventListener("click", () => {
      if (autoTimer) stopAutoScan(false);
      else startAutoScan();
    });
  }

  if (el.symbolInput) {
    el.symbolInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void runScan({ forceRefresh: true, fromAuto: false });
      }
    });
    el.symbolInput.addEventListener("input", () => {
      highlightActivePreset(el.symbolInput.value);
    });
    highlightActivePreset(el.symbolInput.value);
  }

  if (el.intervalSelect) {
    el.intervalSelect.addEventListener("change", () => {
      try { localStorage.setItem(PREF_INTERVAL_KEY, el.intervalSelect.value); } catch {}
      if (lastScanSymbol) void runScan({ forceRefresh: true, fromAuto: false });
    });
  }

  if (el.autoSelect) {
    el.autoSelect.addEventListener("change", () => {
      const val = Number(el.autoSelect.value);
      try { localStorage.setItem(PREF_AUTO_MS_KEY, String(val)); } catch {}
      if (val === 0) {
        stopAutoScan(false);
      } else {
        autoIntervalMs = val;
        if (autoTimer) startAutoScan();
      }
    });
  }

  for (const chip of el.presets) {
    chip.addEventListener("click", () => {
      const sym = chip.dataset.symbol || "";
      if (!sym || !el.symbolInput) return;
      el.symbolInput.value = sym;
      highlightActivePreset(sym);
      void runScan({ forceRefresh: true, fromAuto: false });
    });
  }

  if (el.openSettingsBtn) {
    el.openSettingsBtn.addEventListener("click", () => {
      const settingsBtn = $("settings");
      if (settingsBtn && settingsBtn.getAttribute("aria-expanded") !== "true") {
        settingsBtn.click();
      }
      setTimeout(() => {
        el.keyInput?.scrollIntoView({ behavior: "smooth", block: "center" });
        el.keyInput?.focus();
      }, 60);
    });
  }

  // Settings key management — saves directly in browser/extension storage (no server required).
  if (el.revealKey && el.keyInput) {
    el.revealKey.addEventListener("click", () => {
      const show = el.keyInput.type === "password";
      el.keyInput.type = show ? "text" : "password";
      el.revealKey.textContent = show ? "Hide" : "Show";
      el.revealKey.setAttribute("aria-label", (show ? "Hide" : "Show") + " entered Twelve Data key");
    });
  }

  async function handleSaveKey() {
    if (!el.keyInput || !el.saveKey) return;
    const key = sanitizeApiKey(el.keyInput.value);
    showKeyMessage("");
    if (!isValidApiKey(key)) {
      showKeyMessage("Enter a valid Twelve Data API key (8–128 letters, digits, _, -, or .).");
      el.keyInput.focus();
      return;
    }
    el.saveKey.disabled = true;
    const originalLabel = el.saveKey.textContent;
    el.saveKey.textContent = "Saving…";
    try {
      await writeStoredApiKey(key);
      localApiKey = key;
      tdCandleCache.clear();
      el.keyInput.value = "";
      el.keyInput.type = "password";
      if (el.revealKey) el.revealKey.textContent = "Show";
      configured = true;
      keySource = "local";
      renderKeyState();
      showKeyMessage("Twelve Data API key saved. Ready to fetch directly from api.twelvedata.com.", "saved");
      setBadge("READY", "ready");
      setStatus("Twelve Data API key saved. Click Scan Now for a fast scalping signal.", "ready");
    } catch {
      showKeyMessage("Could not save key in browser storage.");
    } finally {
      el.saveKey.disabled = false;
      el.saveKey.textContent = originalLabel;
    }
  }

  if (el.saveKey && el.keyInput) {
    el.saveKey.addEventListener("click", () => {
      void handleSaveKey();
    });
    el.keyInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void handleSaveKey();
      }
    });
  }

  if (el.removeKey) {
    el.removeKey.addEventListener("click", async () => {
      showKeyMessage("");
      el.removeKey.disabled = true;
      try {
        await deleteStoredApiKey();
        localApiKey = "";
        tdCandleCache.clear();
        stopAutoScan(true);
        await refreshKeyStatus();
        if (!configured) {
          showKeyMessage("Twelve Data API key removed.", "saved");
        } else {
          showKeyMessage("Saved key removed. Using server TWELVE_DATA_API_KEY.", "saved");
        }
      } catch {
        showKeyMessage("Could not remove saved key.");
      } finally {
        renderKeyState();
      }
    });
  }

  const settingsToggleBtn = $("settings");
  if (settingsToggleBtn) {
    settingsToggleBtn.addEventListener("click", () => {
      void refreshKeyStatus();
    });
  }

  // Allow Signal card Refresh button to trigger an immediate Twelve Data re-scan.
  window.__tvccOnRefresh = async () => {
    if (lastScanSymbol || configured) {
      await runScan({ forceRefresh: true, fromAuto: false });
    }
  };

  window.addEventListener("pagehide", () => stopAutoScan(true));
  void refreshKeyStatus();
})();
