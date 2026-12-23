import {
  requestBrowserTab,
  verifyBrowserTab,
  captureFullTabFrame
} from "./capture.mjs";
import {
  matchInstrument,
  normalizeInstrument,
  normalizeTimeframe,
  parseSymbolParts,
  inferInstrumentProfile,
  formatPrice,
  calculateRiskAndPositionSize,
  analyzeTradePatterns,
  TICK_HISTORY_LIMIT,
  TICK_HISTORY_MAX_AGE_MS
} from "../shared/core.mjs";
import { DEFAULT_STALE_THRESHOLD_MS } from "../shared/quote-decoder.mjs";
import { getTradingModeTimeframes } from "../shared/trading-modes.mjs";
import { CandleSeriesStore, MAX_CANDLES_PER_SERIES } from "../shared/candles.mjs";
import { formatLocalIndicatorSummary, isNoChartIndicatorText } from "../shared/technical-analysis.mjs";
import {
  setHtmlWithIcon,
  LUCIDE_SVGS
} from "./icons.js";

const $ = (id) =>
  typeof document !== "undefined" &&
  typeof document.getElementById === "function"
    ? document.getElementById(id)
    : null;

const ids = [
  "settings",
  "header-connection",
  "share",
  "stop",
  "direction",
  "ai-card",
  "signal-status-tag",
  "signal-detail",
  "signal-invalidation",
  "instruction",
  "live-pill",
  "instrument",
  "timeframe",
  "asset-class",
  "pattern",
  "trend",
  "fact-price",
  "ai-message",
  "signal-detail-label",
  "signal-why-section",
  "signal-why-detail",
  "connection",
  "health",
  "freshness",
  "message",
  "dashboard-view",
  "settings-view",
  "theme-select",
  "api-key",
  "key-state",
  "key-message",
  "save-key",
  "remove-key",
  "reveal-key",
  "thought-section",
  "thought-header",
  "toggle-thought",
  "thought-content",
  "news-section",
  "news-status-badge",
  "news-content",
  "news-sources",
  "web-market-quote",
  "toggle-sound",
  "debug-section",
  "debug-header",
  "toggle-debug",
  "debug-log",
  "clear-debug",
  "toggle-fps",
  "fps-select",
  "refresh-analysis",
  "trading-mode-select",
  "toggle-automation",
  "toggle-continuous-analysis",
  "toggle-auto-reanalysis",
  "toggle-news-context",
  "toggle-mtf",
  "automation-status",
  "automation-log",
  "mtf-summary",
  "context-freshness-chip",
  "remove-signal",
  "indicator-box",
  "indicator-status-badge",
  "indicator-detail",
  "smc-box",
  "smc-status-badge",
  "smc-order-block",
  "smc-liquidity",
  "smc-zone",
  "smc-detail",
  "smc-pill",
  "strategy-radar-count",
  "strategy-radar-list",
  "confidence-pill",
  "sig-market",
  "sig-timeframe",
  "sig-market-analysis",
  "sig-signal",
  "sig-entry",
  "sig-sl",
  "sig-tp",
  "sig-rr",
  "sig-cash-target",
  "sig-position-size",
  "sig-potential",
  "account-currency",
  "account-balance",
  "risk-amount",
  "risk-percent",
  "risk-meter-value",
  "risk-meter-label",
  "risk-meter",
  "risk-meter-fill",
  "risk-meter-note",
  "open-risk-settings",
  "risk-settings-panel",
  "conversion-rate-row",
  "conversion-rate-label",
  "conversion-rate",
  "position-size",
  "max-risk-amount",
  "risk-stop-info",
  "risk-explanation",
  "stat-total",
  "stat-buys",
  "stat-sells",
  "stat-wins",
  "stat-losses",
  "stat-rate",
  "stat-avg-rr",
  "history-list",
  "clear-history",
  "analyse-trades",
  "pattern-analysis",
  "trend-badge",
  "live-feed-card",
  "live-feed-instrument",
  "live-feed-exchange",
  "live-feed-timeframe",
  "live-feed-status-pill",
  "live-feed-price",
  "live-feed-status-text",
  "live-feed-updated",
  "live-feed-change",
  "live-feed-analysis",
  "market-bias",
  "market-pattern",
  "market-structure-summary",
  "market-momentum",
  "market-volume",
  "market-htf",
  "market-quality",
  "mtf-grid",
  "mtf-alignment",
  "confluence-grid",
  "stale-threshold-select",
  "toggle-theme",
  "settings-done",
  "toggle-controls-drawer",
  "controls-drawer",
  "controls-active-count",
  "journal-tab-count",
  "live-market-direction",
  "live-htf-bias",
  "live-candle-mode",
  "sig-tp-multi",
  "signal-smc-reasons",
  "smc-setup-stage",
  "smc-bos-choch",
  "smc-last-sweep",
  "smc-checklist",
  "smc-zones-detail",
  "smc-strict-select",
  "smc-min-rr-select",
  "smc-interval-select",
  "smc-candle-mode-select",
  "smc-session-select",
  "smc-timeframes-input",
  "smc-overlay-toggle",
  "smc-countertrend-toggle"
];

const elements = Object.fromEntries(ids.map((id) => [id, $(id)]));
const video = typeof document !== "undefined" ? $("tab-video") : null;
const canvas = typeof document !== "undefined" ? $("work-canvas") : null;

let state = {
  monitoring: "STOPPED",
  connection: "DISCONNECTED",
  phase: "IDLE",
  direction: "WAIT",
  marketAnalysis: "NEUTRAL",
  tradingMode: "INTRADAY",
  observedInstrument: "UNKNOWN",
  observedExchange: "",
  observedTimeframe: "UNKNOWN",
  continuousAnalysisEnabled: true,
  autoReanalysisEnabled: true,
  newsContextEnabled: true,
  multiTimeframeEnabled: true,
  multiTimeframe: null,
  assetClass: "UNKNOWN",
  signal: null,
  quoteFeed: new Map(),
  tickHistory: new Map(),
  candleStore: new CandleSeriesStore({ maxCandles: MAX_CANDLES_PER_SERIES }),
  candles: [],
  candleMeta: {
    symbol: "UNKNOWN",
    exchange: "",
    timeframe: "UNKNOWN",
    count: 0,
    oldestTimestamp: null,
    newestTimestamp: null,
    updatedAt: 0,
    source: "websocket"
  },
  staleThresholdMs: DEFAULT_STALE_THRESHOLD_MS,
  lastPrice: null,
  lastPriceInstrument: null
};

let working = false;
let statusLoading = false;
let statusFailures = 0;
let capture = null;
let captureGeneration = 0;
let closed = false;
let settingsOpen = false;
let panelTheme = "dark";
try {
  const savedTheme = localStorage.getItem("panelTheme");
  if (savedTheme === "dark" || savedTheme === "light") panelTheme = savedTheme;
} catch {}
if (typeof document !== "undefined" && document.body) {
  document.body.dataset.theme = panelTheme;
}
let audioCtx = null;
let soundEnabled = true;
let targetFps = 2;
let aiChartControlEnabled = true;
let tradingMode = "INTRADAY";
let analysisOptions = {
  continuousAnalysis: true,
  autoReanalysis: true,
  newsContext: true,
  multiTimeframe: true,
  strictSmc: false
};
let smcSettings = {
  strictSmcOnly: false,
  signalModeCustomized: false,
  minRiskReward: 2,
  analysisIntervalMs: 30000,
  userCustomizedInterval: false,
  useClosedCandles: true,
  provisionalLiveCandle: false,
  sessionFilter: "ALL",
  chartOverlayEnabled: true,
  allowCountertrend: false,
  timeframes: ["1D", "4h", "1h", "15m", "5m", "1m"]
};
try {
  const savedSmc = JSON.parse(localStorage.getItem("smcSettings") || "null");
  if (savedSmc && typeof savedSmc === "object") {
    smcSettings = { ...smcSettings, ...savedSmc };
    if (savedSmc.strictSmcOnly === true && savedSmc.signalModeCustomized !== true) {
      smcSettings.strictSmcOnly = false;
    }
    if (!savedSmc.userCustomizedInterval && savedSmc.analysisIntervalMs === 2000) {
      smcSettings.analysisIntervalMs = 30000;
    }
    analysisOptions.strictSmc = smcSettings.strictSmcOnly !== false;
  }
} catch {}
function saveSmcSettings() {
  try { localStorage.setItem("smcSettings", JSON.stringify(smcSettings)); } catch {}
}
const preferredModel = "gemini-3.8-live";
let lastPlayedSignalId = null;
let lastLoggedConnection = null;
let lastLoggedFrameAt = 0;
let lastLoggedNewsSummary = null;
let lastLoggedIndicator = null;
let lastLoggedMarketKey = "";
let lastLoggedCandleSnapshotKey = null;

function canonicalMarketKey(inst, exchange = "") {
  const parts = parseSymbolParts(inst || "");
  const ex = (exchange || parts.exchange || "").trim().toUpperCase();
  const norm = parts.normalizedTicker || "";
  if (!norm || norm === "UNKNOWN") return "";
  return ex ? `${ex}:${norm}` : norm;
}
let signalHistory = [];
let tradeJournal = [];
let lastPatternAnalysis = null;

const TRADE_JOURNAL_KEY = "tradeJournal";
const TRADE_JOURNAL_LIMIT = 300;
const RISK_CONFIG_KEY = "tvRiskConfig";

let riskConfig = {
  accountBalance: "",
  accountCurrency: "INR",
  riskAmount: 100,
  riskPercent: 1,
  conversionRates: {}
};

try {
  const savedRisk = localStorage.getItem(RISK_CONFIG_KEY);
  if (savedRisk) {
    const parsed = JSON.parse(savedRisk);
    if (parsed && typeof parsed === "object") {
      riskConfig = {
        accountBalance: parsed.accountBalance ?? "",
        accountCurrency: parsed.accountCurrency || "INR",
        riskAmount: Number.isFinite(Number(parsed.riskAmount)) && Number(parsed.riskAmount) > 0
          ? Number(parsed.riskAmount)
          : 100,
        riskPercent: Number.isFinite(Number(parsed.riskPercent)) && Number(parsed.riskPercent) > 0 && Number(parsed.riskPercent) <= 100
          ? Number(parsed.riskPercent)
          : 1,
        conversionRates: parsed.conversionRates && typeof parsed.conversionRates === "object"
          ? parsed.conversionRates
          : {}
      };
    }
  }
} catch {}

function saveRiskConfig() {
  try {
    localStorage.setItem(RISK_CONFIG_KEY, JSON.stringify(riskConfig));
  } catch {}
}

try {
  const savedHistory = localStorage.getItem("signalHistory");
  if (savedHistory) {
    const parsed = JSON.parse(savedHistory);
    if (Array.isArray(parsed)) {
      signalHistory = parsed.filter((item) => item && ["BUY", "SELL"].includes(item.direction));
      if (signalHistory.length !== parsed.length) {
        try { localStorage.setItem("signalHistory", JSON.stringify(signalHistory.slice(0, 100))); } catch {}
      }
    }
  }
} catch {}

try {
  const savedJournal = localStorage.getItem(TRADE_JOURNAL_KEY);
  if (savedJournal) {
    const parsedJournal = JSON.parse(savedJournal);
    if (Array.isArray(parsedJournal)) tradeJournal = parsedJournal;
  }
} catch {}

try {
  const savedFps = localStorage.getItem("preferredFps");
  if (savedFps) {
    const n = parseInt(savedFps, 10);
    if ([1, 2, 3].includes(n)) targetFps = n;
  }
} catch {}

try {
  const savedAuto = localStorage.getItem("tvAutomationEnabled");
  if (savedAuto !== null) aiChartControlEnabled = savedAuto !== "false";
} catch {}

try {
  const savedMode = localStorage.getItem("tradingMode");
  tradingMode = savedMode === "SCALPING" ? "SCALPING" : "INTRADAY";
} catch {}

try {
  const savedOptions = JSON.parse(localStorage.getItem("analysisOptions") || "null");
  if (savedOptions && typeof savedOptions === "object") {
    analysisOptions = Object.fromEntries(Object.keys(analysisOptions).map((key) => [
      key,
      savedOptions[key] !== false
    ]));
  }
} catch {}

try {
  const savedSound = localStorage.getItem("signalSoundEnabled");
  if (savedSound !== null) soundEnabled = savedSound === "true";
} catch {}

function saveTradeJournal() {
  try {
    localStorage.setItem(
      TRADE_JOURNAL_KEY,
      JSON.stringify(tradeJournal.slice(-TRADE_JOURNAL_LIMIT))
    );
  } catch {}
}

function saveSignalHistory() {
  try {
    localStorage.setItem("signalHistory", JSON.stringify(signalHistory.slice(0, 100)));
  } catch {}
}

function recordSignalHistoryEntry(sig) {
  if (!sig || !sig.id || !["BUY", "SELL"].includes(sig.direction)) return;
  const existing = signalHistory.find((item) => item.id === sig.id);
  const nowTime = new Date(sig.issuedAt || Date.now()).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
  if (existing) {
    if (sig.status === "HIT_TP" && existing.result === "PENDING") {
      existing.result = "WIN";
      existing.note = sig.closedReason || existing.note;
      syncJournalFromHistory(existing);
    } else if (sig.status === "HIT_SL" && existing.result === "PENDING") {
      existing.result = "LOSS";
      existing.note = sig.closedReason || existing.note;
      syncJournalFromHistory(existing);
    } else if (sig.status === "INVALIDATED" && existing.result === "PENDING") {
      existing.result = "CANCELED";
      existing.note = sig.closedReason || existing.note;
      syncJournalFromHistory(existing);
    } else if (sig.status === "EXPIRED" && existing.result === "PENDING") {
      existing.result = "EXPIRED";
      existing.note = sig.closedReason || existing.note;
    }
    saveSignalHistory();
    renderHistoryList();
    return;
  }

  const item = {
    id: sig.id,
    key: sig.id,
    timestamp: sig.issuedAt || Date.now(),
    time: nowTime,
    instrument: sig.exchange ? `${sig.exchange}:${sig.instrument}` : sig.instrument,
    timeframe: sig.timeframe || "—",
    direction: sig.direction,
    entryPrice: sig.entryPrice,
    entryZoneMin: sig.entryZoneMin,
    entryZoneMax: sig.entryZoneMax,
    stopLoss: sig.stopLoss,
    takeProfit: sig.takeProfit,
    riskReward: sig.riskReward,
    riskRewardText: sig.riskRewardText,
    confidence: sig.confidencePercent,
    pattern: sig.pattern || "",
    indicatorConfirmation: sig.indicatorConfirmation || "NONE",
    smcConfluence: sig.smcConfluence || "",
    note: sig.reasoning || "",
    result: "PENDING"
  };

  signalHistory.unshift(item);
  saveSignalHistory();
  renderHistoryList();
}

function syncJournalFromHistory(histItem) {
  if (!histItem) return;
  if (!["WIN", "LOSS", "CANCELED"].includes(histItem.result)) return;
  const entry = {
    id: histItem.id,
    key: histItem.key || histItem.id,
    timestamp: histItem.timestamp || Date.now(),
    instrument: histItem.instrument || "UNKNOWN",
    timeframe: histItem.timeframe || "15m",
    direction: histItem.direction,
    result: histItem.result,
    riskReward: histItem.riskReward ?? null,
    confidence: Number.isFinite(histItem.confidence) ? histItem.confidence : null
  };
  const idx = tradeJournal.findIndex(
    (e) => (entry.id && e.id === entry.id) || (entry.key && e.key === entry.key)
  );
  if (idx >= 0) tradeJournal[idx] = entry;
  else tradeJournal.push(entry);
  saveTradeJournal();
  if (elements["pattern-analysis"] && !elements["pattern-analysis"].hidden) {
    runPatternAnalysis();
  }
}

function syncJournalResult(id, key, result) {
  let changed = false;
  for (const entry of tradeJournal) {
    if ((id && entry.id === id) || (!id && key && entry.key === key)) {
      entry.result = result;
      changed = true;
    }
  }
  if (!changed && (result === "WIN" || result === "LOSS")) {
    const hist = signalHistory.find((h) => (id && h.id === id) || (key && h.key === key));
    if (hist) {
      syncJournalFromHistory(hist);
      return;
    }
  }
  if (changed) {
    saveTradeJournal();
    if (elements["pattern-analysis"] && !elements["pattern-analysis"].hidden) {
      runPatternAnalysis();
    }
  }
}

function updateHistoryStats() {
  const tradeSignals = signalHistory.filter((s) => ["BUY", "SELL"].includes(s?.direction));
  const total = tradeSignals.length;
  const buys = tradeSignals.filter((s) => s.direction === "BUY").length;
  const sells = tradeSignals.filter((s) => s.direction === "SELL").length;
  const wins = tradeSignals.filter((s) => s.result === "WIN").length;
  const losses = tradeSignals.filter((s) => s.result === "LOSS").length;
  const rate = wins + losses > 0 ? Math.round((wins / (wins + losses)) * 100) + "%" : "—";
  const rrValues = tradeSignals.filter((s) => Number.isFinite(Number(s.riskReward)) && Number(s.riskReward) > 0)
    .map((s) => Number(s.riskReward));
  const avgRr = rrValues.length ? `1:${(rrValues.reduce((sum, value) => sum + value, 0) / rrValues.length).toFixed(2)}` : "—";
  if (elements["stat-total"]) elements["stat-total"].textContent = String(total);
  if (elements["stat-buys"]) elements["stat-buys"].textContent = String(buys);
  if (elements["stat-sells"]) elements["stat-sells"].textContent = String(sells);
  if (elements["stat-wins"]) elements["stat-wins"].textContent = String(wins);
  if (elements["stat-losses"]) elements["stat-losses"].textContent = String(losses);
  if (elements["stat-rate"]) elements["stat-rate"].textContent = rate;
  if (elements["stat-avg-rr"]) elements["stat-avg-rr"].textContent = avgRr;
  if (elements["journal-tab-count"]) {
    elements["journal-tab-count"].hidden = total === 0;
    elements["journal-tab-count"].textContent = String(total);
  }
}

function renderHistoryList() {
  const container = elements["history-list"];
  if (!container || typeof document.createElement !== "function") return;
  while (container.firstChild) container.removeChild(container.firstChild);

  const tradeSignals = signalHistory.filter((item) => ["BUY", "SELL"].includes(item?.direction));
  if (tradeSignals.length !== signalHistory.length) {
    signalHistory = tradeSignals;
    saveSignalHistory();
  }

  if (!signalHistory.length) {
    const empty = document.createElement("div");
    empty.className = "history-empty";
    empty.textContent = "No signals recorded yet. Verified BUY/SELL setups will appear here.";
    container.appendChild(empty);
    updateHistoryStats();
    return;
  }

  for (const item of signalHistory) {
    const row = document.createElement("div");
    row.className = "history-item";

    const left = document.createElement("div");
    left.className = "history-item-left";

    const primary = document.createElement("div");
    primary.className = "history-item-primary";

    const dirNorm = item.direction === "UP" ? "BUY" : item.direction === "DOWN" ? "SELL" : (item.direction || "WAIT");
    const dirClass = dirNorm === "BUY" ? "up" : dirNorm === "SELL" ? "down" : "wait";
    const dirIcon = dirNorm === "BUY" ? "trending-up" : dirNorm === "SELL" ? "trending-down" : "minus-circle";

    const dirBadge = document.createElement("span");
    dirBadge.className = "history-dir " + dirClass;
    setHtmlWithIcon(dirBadge, dirIcon, `${dirNorm}${item.timeframe ? " " + item.timeframe : ""}`);
    primary.appendChild(dirBadge);

    if (item.entryPrice) {
      const priceSpan = document.createElement("span");
      priceSpan.className = "history-price";
      priceSpan.textContent = "@ " + item.entryPrice;
      primary.appendChild(priceSpan);
    }

    if (item.riskRewardText) {
      const rrSpan = document.createElement("span");
      rrSpan.className = "history-conf";
      rrSpan.textContent = "R:R " + item.riskRewardText;
      primary.appendChild(rrSpan);
    }

    if (item.confidence) {
      const confSpan = document.createElement("span");
      confSpan.className = "history-conf";
      confSpan.textContent = `(${item.confidence}%)`;
      primary.appendChild(confSpan);
    }
    left.appendChild(primary);

    const sec = document.createElement("div");
    sec.className = "history-item-secondary";
    const slTp = item.stopLoss && item.takeProfit
      ? `SL ${item.stopLoss} / TP ${item.takeProfit}`
      : "";
    sec.textContent = [item.time, item.instrument, slTp, item.note].filter(Boolean).join(" • ");
    left.appendChild(sec);
    row.appendChild(left);

    const right = document.createElement("div");
    right.className = "history-item-right";

    const badge = document.createElement(item.direction === "WAIT" ? "span" : "button");
    if (item.direction !== "WAIT") badge.type = "button";
    badge.className = "status-badge " + (item.result ? item.result.toLowerCase().replaceAll(" ", "-") : "pending");
    const resIcon = item.result === "WIN" ? "trophy"
      : item.result === "LOSS" ? "circle-x"
      : item.result === "CANCELED" ? "ban"
      : "clock";
    setHtmlWithIcon(badge, resIcon, item.result || "PENDING");
    if (item.direction !== "WAIT") {
      badge.title = "Click to toggle WIN / LOSS / PENDING";
      badge.addEventListener("click", () => {
        item.result = item.result === "PENDING" ? "WIN"
          : item.result === "WIN" ? "LOSS" : "PENDING";
        saveSignalHistory();
        syncJournalResult(item.id, item.key, item.result);
        renderHistoryList();
      });
    }
    right.appendChild(badge);
    row.appendChild(right);

    container.appendChild(row);
  }
  updateHistoryStats();
}

function runPatternAnalysis() {
  const container = elements["pattern-analysis"];
  if (!container) return null;
  lastPatternAnalysis = analyzeTradePatterns(tradeJournal, { minTrades: 5 });
  renderPatternAnalysis(lastPatternAnalysis);
  return lastPatternAnalysis;
}

function renderPatternAnalysis(analysis) {
  const container = elements["pattern-analysis"];
  if (!container || typeof document.createElement !== "function") return;
  while (container.firstChild) container.removeChild(container.firstChild);
  container.hidden = false;

  const header = document.createElement("div");
  header.className = "pattern-header";
  const title = document.createElement("div");
  title.className = "pattern-title";
  setHtmlWithIcon(title, "sparkles", "Signal Performance Analysis");
  header.appendChild(title);

  const meta = document.createElement("div");
  meta.className = "pattern-meta";
  meta.textContent = analysis.hasEnough
    ? `${analysis.settled} user trades - ${analysis.wins}W/${analysis.losses}L${analysis.winRate != null ? ` (${analysis.winRate}% win rate)` : ""}`
    : `${analysis.settled}/${analysis.minTrades} trades collected`;
  header.appendChild(meta);
  container.appendChild(header);

  const chips = document.createElement("div");
  chips.className = "pattern-chips";
  const chipData = [];
  if (analysis.winRate != null) chipData.push(["Win rate", analysis.winRate + "%"]);
  if (analysis.avgRR != null) chipData.push(["Avg R:R", "1:" + analysis.avgRR]);
  const buy = analysis.byDirection.find((b) => b.name === "BUY");
  const sell = analysis.byDirection.find((b) => b.name === "SELL");
  if (buy && buy.sample) chipData.push(["BUY", buy.wins + "W/" + buy.losses + "L"]);
  if (sell && sell.sample) chipData.push(["SELL", sell.wins + "W/" + sell.losses + "L"]);
  for (const tf of analysis.byTimeframe.slice(0, 3)) {
    if (tf.sample) chipData.push([tf.name, tf.winRate + "%"]);
  }

  for (const [label, value] of chipData) {
    const chip = document.createElement("span");
    chip.className = "pattern-chip";
    chip.textContent = label + ": " + value;
    chips.appendChild(chip);
  }
  container.appendChild(chips);

  const list = document.createElement("div");
  list.className = "pattern-insights";
  for (const insight of analysis.insights) {
    const row = document.createElement("div");
    row.className = "pattern-insight " + insight.level;
    const iconWrap = document.createElement("span");
    iconWrap.className = "pattern-insight-icon";
    const iconName = insight.level === "positive" ? "trophy"
      : insight.level === "critical" ? "circle-x"
      : insight.level === "warning" ? "alert-triangle"
      : "sparkles";
    setHtmlWithIcon(iconWrap, iconName, "");
    row.appendChild(iconWrap);
    const body = document.createElement("div");
    body.className = "pattern-insight-body";
    const titleEl = document.createElement("strong");
    titleEl.className = "pattern-insight-title";
    titleEl.textContent = insight.title;
    const detailEl = document.createElement("span");
    detailEl.className = "pattern-insight-detail";
    detailEl.textContent = insight.detail;
    body.appendChild(titleEl);
    body.appendChild(detailEl);
    row.appendChild(body);
    list.appendChild(row);
  }
  container.appendChild(list);
}

function addDebugLog(type, text, iconName = null) {
  if (!elements["debug-log"]) return;
  const now = new Date();
  const timeStr =
    String(now.getHours()).padStart(2, "0") + ":" +
    String(now.getMinutes()).padStart(2, "0") + ":" +
    String(now.getSeconds()).padStart(2, "0");
  if (typeof document.createElement === "function") {
    const entry = document.createElement("div");
    entry.className = "debug-entry " + type;
    const timeSpan = document.createElement("span");
    timeSpan.className = "debug-time";
    timeSpan.textContent = `[${timeStr}]`;
    entry.appendChild(timeSpan);
    if (iconName && LUCIDE_SVGS[iconName]) {
      const iconSpan = document.createElement("span");
      iconSpan.className = "debug-icon";
      iconSpan.innerHTML = LUCIDE_SVGS[iconName];
      entry.appendChild(iconSpan);
    }
    entry.appendChild(document.createTextNode(" " + text));
    elements["debug-log"].appendChild(entry);
    while (elements["debug-log"].childNodes.length > 150) {
      elements["debug-log"].removeChild(elements["debug-log"].firstChild);
    }
    if (elements["debug-log"].scrollHeight) {
      elements["debug-log"].scrollTop = elements["debug-log"].scrollHeight;
    }
  }
}

function getAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!audioCtx) {
    try { audioCtx = new AudioCtx(); }
    catch { return null; }
  }
  if (audioCtx && audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playSignalTone(freq, startTime, duration, ctx) {
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, startTime);
    gain.gain.setValueAtTime(0.2, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration);
  } catch {}
}

function playSignalSound(direction) {
  if (!soundEnabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (direction === "BUY") {
      playSignalTone(587.33, t, 0.12, ctx);
      playSignalTone(880.0, t + 0.11, 0.22, ctx);
    } else if (direction === "SELL") {
      playSignalTone(880.0, t, 0.12, ctx);
      playSignalTone(440.0, t + 0.11, 0.22, ctx);
    }
  } catch {}
}

function showError(error) {
  const msg = error?.message || String(error);
  if (elements.message) elements.message.textContent = msg;
  addDebugLog("err", "Error: " + msg);
}

async function command(type, data = {}) {
  const result = await chrome.runtime.sendMessage({
    target: "worker",
    type,
    ...data
  });
  if (!result?.ok) throw new Error(result?.error || type + " failed.");
  if (result.status) updateState(result.status);
  return result;
}

async function perform(action) {
  if (working) return;
  working = true;
  if (elements.message) elements.message.textContent = "";
  render();
  try {
    await action();
  } catch (error) {
    showError(error);
  } finally {
    working = false;
    render();
  }
}

function stopLocalCapture() {
  captureGeneration++;
  const previous = capture;
  capture = null;
  if (previous) {
    clearInterval(previous.interval);
    previous.stream.getTracks().forEach((track) => track.stop());
    addDebugLog("warn", "Tab capture stopped.");
  }
  if (video) {
    video.pause();
    video.srcObject = null;
  }
  if (canvas) {
    canvas.width = canvas.height = 0;
  }
  stopCaptureLoop();
}

function recordTick(q) {
  if (!q || typeof q.instrument !== "string" || !Number.isFinite(q.price) || q.price <= 0) return;
  const key = q.instrument.trim().toUpperCase();
  if (!key) return;
  if (!(state.tickHistory instanceof Map)) state.tickHistory = new Map();
  let rows = state.tickHistory.get(key);
  if (!rows) {
    rows = [];
    state.tickHistory.set(key, rows);
  }
  const ts = Number.isFinite(q.timestampMs) ? q.timestampMs : Date.now();
  const last = rows[rows.length - 1];
  if (last && ts < last.timestampMs) return;
  if (last && last.timestampMs === ts && last.price === q.price) return;
  rows.push({ price: q.price, timestampMs: ts, receivedAt: Date.now() });
  const cutoff = ts - TICK_HISTORY_MAX_AGE_MS;
  while (rows.length > TICK_HISTORY_LIMIT || (rows.length && rows[0].timestampMs < cutoff)) {
    rows.shift();
  }
}

function findMatchingFeedQuote(instrument) {
  if (!instrument || instrument === "UNKNOWN" || !state.quoteFeed) return null;
  let matched = null;
  for (const quote of state.quoteFeed.values()) {
    if (matchInstrument(instrument, quote.instrument)) {
      const qTime = quote.timestampMs || (quote.timestamp < 1e11 ? quote.timestamp * 1000 : quote.timestamp);
      const mTime = matched ? (matched.timestampMs || (matched.timestamp < 1e11 ? matched.timestamp * 1000 : matched.timestamp)) : 0;
      if (!matched || qTime > mTime) {
        matched = quote;
      }
    }
  }
  return matched;
}

function getVerifiedQuote() {
  if (!state.observedInstrument || state.observedInstrument === "UNKNOWN") return null;
  const now = Date.now();
  const threshold = state.staleThresholdMs || DEFAULT_STALE_THRESHOLD_MS;

  const currentFull = state.observedExchange && state.observedInstrument !== "UNKNOWN"
    ? `${state.observedExchange}:${state.observedInstrument}`
    : state.observedInstrument;

  const wsMatched = findMatchingFeedQuote(currentFull);
  const wsIsFresh = Boolean(wsMatched && wsMatched.price > 0 && (now - (wsMatched.receivedAt || 0)) <= threshold);

  const md = state.marketData;
  const mdCandidate = (md && md.price > 0 && md.dataStatus === "live" && matchInstrument(currentFull, md.symbol))
    ? {
        instrument: md.symbol,
        price: Number(md.price),
        timestamp: md.timestamp,
        timestampMs: md.timestamp < 1e11 ? md.timestamp * 1000 : md.timestamp,
        receivedAt: md.receivedAt || state.lastFrameAt || now,
        source: "marketData"
      }
    : null;
  const mdIsFresh = Boolean(mdCandidate && (now - (mdCandidate.receivedAt || 0)) <= threshold);

  const sameChartInst = !state.lastPriceInstrument || matchInstrument(currentFull, state.lastPriceInstrument);
  const chartAt = state.lastPriceUpdatedAt || state.lastFrameAt || 0;
  const chartCandidate = (state.lastPrice && Number(state.lastPrice) > 0 && sameChartInst)
    ? {
        instrument: state.observedInstrument,
        price: Number(state.lastPrice),
        timestamp: chartAt || now,
        timestampMs: chartAt || now,
        receivedAt: chartAt || now,
        source: "chart"
      }
    : null;
  const chartIsFresh = Boolean(chartCandidate && chartAt > 0 && (now - chartAt) <= threshold);

  if (wsIsFresh && mdIsFresh) {
    return (wsMatched.receivedAt || 0) >= (mdCandidate.receivedAt || 0) ? wsMatched : mdCandidate;
  }
  if (wsIsFresh) return wsMatched;
  if (mdIsFresh) return mdCandidate;
  if (chartIsFresh) return chartCandidate;
  return wsMatched || mdCandidate || chartCandidate;
}

function updateState(next) {
  const now = Date.now();
  const preservedFeed = state.quoteFeed || new Map();
  const preservedTicks = state.tickHistory || new Map();
  const preservedCandleStore = state.candleStore || new CandleSeriesStore({ maxCandles: MAX_CANDLES_PER_SERIES });
  const preservedThreshold = state.staleThresholdMs || DEFAULT_STALE_THRESHOLD_MS;

  const rawPrevParts = state.observedInstrument && state.observedInstrument !== "UNKNOWN"
    ? parseSymbolParts(state.observedInstrument)
    : { exchange: "", ticker: "" };
  const prevTicker = rawPrevParts.ticker || (state.observedInstrument || "UNKNOWN");
  const prevEx = (state.observedExchange || rawPrevParts.exchange || "").trim().toUpperCase();
  const prevFull = prevEx && prevTicker !== "UNKNOWN" ? `${prevEx}:${prevTicker}` : prevTicker;

  const hasNextInst = Boolean(next.observedInstrument && next.observedInstrument !== "UNKNOWN");
  const rawNextParts = hasNextInst ? parseSymbolParts(next.observedInstrument) : { exchange: "", ticker: "" };
  const nextTicker = hasNextInst ? (rawNextParts.ticker || next.observedInstrument) : prevTicker;
  const isSameNormTicker = Boolean(
    prevTicker && nextTicker && prevTicker !== "UNKNOWN" && nextTicker !== "UNKNOWN" &&
    normalizeInstrument(prevTicker) === normalizeInstrument(nextTicker)
  );
  const candidateEx = (next.verifiedTvExchange || next.observedExchange || rawNextParts.exchange || "").trim().toUpperCase();
  const nextEx = candidateEx
    ? (state.verifiedTvExchange && isSameNormTicker && !next.verifiedTvExchange ? state.verifiedTvExchange : candidateEx)
    : ((isSameNormTicker || !hasNextInst) ? prevEx : "");
  const nextFull = nextEx && nextTicker !== "UNKNOWN" ? `${nextEx}:${nextTicker}` : nextTicker;

  const rawIncomingTf = next.observedTimeframe && next.observedTimeframe !== "UNKNOWN"
    ? normalizeTimeframe(next.observedTimeframe, { tradingViewContext: true })
    : "UNKNOWN";
  const nextTf = (next.verifiedTvTimeframe && next.verifiedTvTimeframe !== "UNKNOWN")
    ? next.verifiedTvTimeframe
    : (state.verifiedTvTimeframe && state.verifiedTvTimeframe !== "UNKNOWN" && isSameNormTicker && rawIncomingTf === "UNKNOWN"
        ? state.verifiedTvTimeframe
        : (rawIncomingTf !== "UNKNOWN" ? rawIncomingTf : (state.observedTimeframe || "UNKNOWN")));

  const isPairChanged = Boolean(
    prevTicker &&
    nextTicker &&
    prevTicker !== "UNKNOWN" &&
    nextTicker !== "UNKNOWN" &&
    !matchInstrument(prevFull, nextFull)
  );

  const wsMatched = !isPairChanged ? findMatchingFeedQuote(nextFull) : null;
  const wsIsFresh = Boolean(wsMatched && wsMatched.price > 0 && (now - (wsMatched.receivedAt || 0)) <= preservedThreshold);

  const mdLive = (!isPairChanged && next.marketData && next.marketData.price > 0 && next.marketData.dataStatus === "live" &&
    matchInstrument(nextFull, next.marketData.symbol)) ? next.marketData : null;

  let resolvedPrice = null;
  let resolvedPriceInst = null;
  let resolvedPriceAt = 0;

  if (isPairChanged) {
    resolvedPrice = next.lastPrice ?? mdLive?.price ?? null;
    resolvedPriceInst = resolvedPrice ? (next.lastPriceInstrument ?? mdLive?.symbol ?? nextFull) : null;
    resolvedPriceAt = resolvedPrice ? now : 0;
  } else if (wsIsFresh && mdLive) {
    if ((wsMatched.receivedAt || 0) >= (mdLive.receivedAt || 0)) {
      resolvedPrice = wsMatched.price;
      resolvedPriceInst = wsMatched.instrument;
      resolvedPriceAt = wsMatched.receivedAt || now;
    } else {
      resolvedPrice = mdLive.price;
      resolvedPriceInst = mdLive.symbol;
      resolvedPriceAt = mdLive.receivedAt || now;
    }
  } else if (wsIsFresh) {
    resolvedPrice = wsMatched.price;
    resolvedPriceInst = wsMatched.instrument;
    resolvedPriceAt = wsMatched.receivedAt || now;
  } else if (next.lastPrice != null && Number(next.lastPrice) > 0) {
    resolvedPrice = Number(next.lastPrice);
    resolvedPriceInst = next.lastPriceInstrument ?? nextFull;
    resolvedPriceAt = next.marketData?.receivedAt || next.lastFrameAt || (resolvedPrice !== state.lastPrice ? now : (state.lastPriceUpdatedAt || now));
  } else if (mdLive) {
    resolvedPrice = Number(mdLive.price);
    resolvedPriceInst = mdLive.symbol;
    resolvedPriceAt = mdLive.receivedAt || now;
  } else {
    resolvedPrice = state.lastPrice ?? null;
    resolvedPriceInst = state.lastPriceInstrument ?? null;
    resolvedPriceAt = state.lastPriceUpdatedAt || 0;
  }

  preservedCandleStore.setContext({
    symbol: nextTicker,
    exchange: nextEx,
    timeframe: nextTf
  });
  if (Array.isArray(next.candles) && next.candles.length > 0 && nextTicker !== "UNKNOWN") {
    const curMeta = preservedCandleStore.getMeta(nextTicker, nextTf, nextEx);
    const nextUpdated = Number(next.candleMeta?.updatedAt) || 0;
    if (curMeta.count === 0 || nextUpdated > curMeta.updatedAt) {
      preservedCandleStore.ingestSeries({
        symbol: nextTicker,
        exchange: nextEx,
        timeframe: nextTf,
        mode: "snapshot",
        candles: next.candles
      });
    }
  }
  const nextCandles = nextTicker !== "UNKNOWN"
    ? preservedCandleStore.getCandles(nextTicker, nextTf, nextEx)
    : [];
  const nextCandleMeta = preservedCandleStore.getMeta(nextTicker, nextTf, nextEx);

  state = {
    ...next,
    observedInstrument: nextTicker,
    observedExchange: nextEx,
    observedTimeframe: nextTf,
    verifiedTvExchange: next.verifiedTvExchange || (isPairChanged ? nextEx : (state.verifiedTvExchange || "")),
    verifiedTvTimeframe: next.verifiedTvTimeframe || (isPairChanged ? (nextTf !== "UNKNOWN" ? nextTf : "") : (state.verifiedTvTimeframe || "")),
    lastPrice: resolvedPrice,
    lastPriceInstrument: resolvedPriceInst,
    lastPriceUpdatedAt: resolvedPriceAt,
    quoteFeed: preservedFeed,
    tickHistory: preservedTicks,
    candleStore: preservedCandleStore,
    candles: nextCandles,
    candleMeta: nextCandleMeta,
    staleThresholdMs: preservedThreshold
  };

  if (capture && next.phase !== "MONITORING") stopLocalCapture();

  if (next.signal && ["BUY", "SELL"].includes(next.signal.direction)) {
    recordSignalHistoryEntry(next.signal);
    if (next.signal.status === "ACTIVE" && next.signal.id !== lastPlayedSignalId) {
      lastPlayedSignalId = next.signal.id;
      playSignalSound(next.signal.direction);
      addDebugLog(
        next.signal.direction === "BUY" ? "signal-up" : "signal-down",
        `SIGNAL: ${next.signal.direction} ${next.signal.instrument} (${next.signal.timeframe}) @ ${next.signal.entryPrice} | SL ${next.signal.stopLoss} | TP ${next.signal.takeProfit} | R:R ${next.signal.riskRewardText}`,
        next.signal.direction === "BUY" ? "trending-up" : "trending-down"
      );
    }
  }

  if (next.connection && next.connection !== lastLoggedConnection) {
    lastLoggedConnection = next.connection;
    addDebugLog(
      next.connection === "CONNECTED" ? "info" : "warn",
      "Gemini Live: " + next.connection
    );
  }
  if (next.lastFrameAt && next.lastFrameAt !== lastLoggedFrameAt) {
    lastLoggedFrameAt = next.lastFrameAt;
    addDebugLog(
      "info",
      `Analyzed: ${next.observedInstrument || "Chart"} (${next.observedTimeframe || "?"}) | Trend: ${next.marketAnalysis || "NEUTRAL"}`
    );
  }
  if (next.newsSummary && next.newsSummary !== lastLoggedNewsSummary) {
    lastLoggedNewsSummary = next.newsSummary;
    addDebugLog("info", `Market News [${next.newsStatus || "INFO"}]: ${next.newsSummary}`, "globe");
  }
  const nextIndStatus = String(next.indicatorConfirmation || "NONE").toUpperCase();
  const nextIndText = (next.indicatorsObserved || "").trim();
  const nextIndKey = `${nextIndStatus}::${nextIndText}`;
  const hasDetectedInds = Boolean(
    (Array.isArray(next.detectedIndicators) && next.detectedIndicators.length > 0) ||
    (Array.isArray(next.visibleIndicators) && next.visibleIndicators.length > 0) ||
    (nextIndText && !/^(NONE|UNAVAILABLE|N\/A)$/i.test(nextIndText))
  );
  if (nextIndStatus === "LOADING" && nextIndKey !== lastLoggedIndicator) {
    lastLoggedIndicator = nextIndKey;
    addDebugLog("info", `Indicators loading${nextIndText ? " (" + nextIndText + ")" : ""}…`, "clock");
  } else if (
    nextIndStatus !== "NONE" &&
    nextIndStatus !== "LOADING" &&
    !(nextIndStatus === "NEUTRAL" && !hasDetectedInds) &&
    nextIndKey !== lastLoggedIndicator
  ) {
    lastLoggedIndicator = nextIndKey;
    addDebugLog("info", `Indicators: ${nextIndStatus}${nextIndText ? " (" + nextIndText + ")" : ""}`, "bar-chart-2");
  }

  render();
}

async function waitForVideoFrame() {
  if (video.readyState >= 2 && video.videoWidth && video.videoHeight) return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      video.removeEventListener("loadeddata", ready);
      reject(new Error("The selected tab did not provide video frames. Try sharing it again."));
    }, 5_000);
    function ready() {
      clearTimeout(timeout);
      resolve();
    }
    video.addEventListener("loadeddata", ready, { once: true });
  });
}

async function sendFrame(selected, { force = false } = {}) {
  if (capture !== selected || selected.sending || !selected.sessionId) return;
  const track = selected.stream.getVideoTracks()[0];
  if (track.readyState === "ended") throw new Error("Chrome stopped sharing the tab.");
  if (track.muted) return;
  const frame = captureFullTabFrame(video, canvas);
  if (!frame) return;
  const now = Date.now();
  const elapsed = now - (selected.lastSentTime || 0);
  if (!force && frame.data === selected.lastFrameData && elapsed < 5_000) return;
  selected.lastFrameData = frame.data;
  selected.lastSentTime = now;
  selected.sending = true;
  try {
    const sendPromise = chrome.runtime.sendMessage({
      target: "offscreen",
      type: "FRAME",
      sessionId: selected.sessionId,
      ...frame
    });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Frame delivery timeout")), 4_000)
    );
    const response = await Promise.race([sendPromise, timeoutPromise]);
    if (!response?.ok) throw new Error(response?.error || "The chart analysis session ended.");
  } finally {
    selected.sending = false;
  }
}

async function frameFailure(error, selected) {
  if (capture !== selected) return;
  stopLocalCapture();
  await command("STOP").catch(() => {});
  showError(new Error("Tab frames stopped: " + error.message + " Press Share tab to try again."));
}

function restartCaptureInterval(selected) {
  if (!selected) return;
  if (selected.interval) clearInterval(selected.interval);
  const intervalMs = targetFps === 3 ? 333 : targetFps === 2 ? 500 : 1_000;
  selected.interval = setInterval(() => {
    void sendFrame(selected).catch((error) => frameFailure(error, selected));
  }, intervalMs);
}

function shareTab() {
  if (working) return;
  let selection;
  try {
    selection = requestBrowserTab();
  } catch (error) {
    showError(error);
    return;
  }
  const attempt = ++captureGeneration;
  void perform(async () => {
    updateState({
      monitoring: "STOPPED",
      connection: "CHOOSING",
      phase: "PICKER",
      direction: "WAIT",
      instruction: "Choose Chrome Tab and select your TradingView tab."
    });
    let stream;
    let started = false;
    try {
      stream = await selection;
      if (closed || attempt !== captureGeneration) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = verifyBrowserTab(stream);
      const selected = { stream, sessionId: null, interval: null, sending: false };
      capture = selected;
      track.addEventListener("ended", () => {
        if (capture !== selected) return;
        stopLocalCapture();
        void command("STOP").catch(showError);
      }, { once: true });
      video.srcObject = stream;
      await video.play();
      await waitForVideoFrame();
      if (capture !== selected) return;
      const response = await command("START_CAPTURE", {
        sourceLabel: track.label?.slice(0, 100),
        preferredModel,
        automationEnabled: aiChartControlEnabled,
        tradingMode,
        analysisOptions: {
          ...analysisOptions,
          strictSmc: smcSettings.strictSmcOnly !== false,
          analysisIntervalMs: smcSettings.analysisIntervalMs,
          minRiskReward: smcSettings.minRiskReward,
          provisionalLiveCandle: smcSettings.provisionalLiveCandle,
          sessionFilter: smcSettings.sessionFilter,
          chartOverlayEnabled: smcSettings.chartOverlayEnabled,
          allowCountertrend: smcSettings.allowCountertrend,
          smcTimeframes: smcSettings.timeframes,
          smcConfig: smcSettings
        }
      });
      started = true;
      if (capture !== selected) {
        await command("STOP");
        return;
      }
      selected.sessionId = response.sessionId;
      await sendFrame(selected);
      await command("REFRESH_ANALYSIS");
      await sendFrame(selected, { force: true });
      restartCaptureInterval(selected);
      startCaptureLoop();
    } catch (error) {
      if (capture) stopLocalCapture();
      else if (stream) stream.getTracks().forEach((track) => track.stop());
      if (started) await command("STOP").catch(() => {});
      updateState({
        monitoring: "STOPPED",
        connection: "DISCONNECTED",
        phase: "IDLE",
        direction: "WAIT",
        instruction: "Press Share tab, choose Chrome Tab, then select your TradingView tab."
      });
      if (error?.name === "NotAllowedError" || error?.name === "AbortError") {
        throw new Error("No tab was shared. Press Share tab, choose Chrome Tab, then select your TradingView tab.");
      }
      throw error;
    }
  });
}

function timeLabel(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatQuoteTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour12: false });
}

function showKeySaved(saved) {
  if (!elements["key-state"]) return;
  elements["key-state"].textContent = saved ? "Saved in this browser profile" : "No key saved";
  elements["key-state"].classList.toggle("saved", saved);
  if (elements["remove-key"]) elements["remove-key"].disabled = !saved;
}

async function initializeKey() {
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    const { geminiKey } = await chrome.storage.local.get("geminiKey");
    showKeySaved(typeof geminiKey === "string" && geminiKey.length >= 12);
  } catch (error) {
    if (elements["key-message"]) elements["key-message"].textContent = error.message;
  }
}

function activeProfile() {
  if (state.instrumentProfile) return state.instrumentProfile;
  return inferInstrumentProfile({
    symbol: state.observedInstrument !== "UNKNOWN" ? state.observedInstrument : "",
    exchange: state.observedExchange || "",
    price: state.lastPrice || null
  });
}

function renderLiveFeedCard() {
  if (!elements["live-feed-card"]) return;
  const now = Date.now();
  const inst = state.observedInstrument;
  const bar = state.ohlc || state.candles?.[state.candles.length - 1] || null;
  if (elements["live-feed-change"]) {
    const open = Number(bar?.open);
    const close = Number(bar?.close);
    const change = Number.isFinite(open) && open > 0 && Number.isFinite(close)
      ? `${close >= open ? "+" : ""}${((close - open) / open * 100).toFixed(2)}%`
      : "—";
    elements["live-feed-change"].textContent = change;
    elements["live-feed-change"].className = change.startsWith("+") ? "positive" : change.startsWith("-") ? "negative" : "";
  }
  if (elements["live-feed-analysis"]) {
    elements["live-feed-analysis"].textContent = state.lastFrameAt ? timeLabel(state.lastFrameAt) : "Waiting";
  }

  if (!inst || inst === "UNKNOWN") {
    if (elements["live-feed-instrument"]) elements["live-feed-instrument"].textContent = "IDENTIFYING MARKET";
    if (elements["live-feed-exchange"]) elements["live-feed-exchange"].hidden = true;
    if (elements["live-feed-timeframe"]) elements["live-feed-timeframe"].hidden = true;
    if (elements["live-feed-price"]) {
      elements["live-feed-price"].textContent = "PRICE UNAVAILABLE";
      elements["live-feed-price"].className = "live-feed-price unavailable";
    }
    if (elements["live-feed-status-text"]) {
      elements["live-feed-status-text"].textContent = "Feed Status: WAITING";
      elements["live-feed-status-text"].className = "live-feed-status-text";
    }
    if (elements["live-feed-status-pill"]) {
      elements["live-feed-status-pill"].textContent = "WAITING";
      elements["live-feed-status-pill"].className = "live-feed-pill waiting";
    }
    if (elements["live-feed-updated"]) elements["live-feed-updated"].textContent = "Updated: —";
    return;
  }

  if (elements["live-feed-instrument"]) elements["live-feed-instrument"].textContent = inst;
  if (elements["live-feed-exchange"]) {
    const ex = state.observedExchange || state.instrumentProfile?.exchange || "";
    elements["live-feed-exchange"].hidden = !ex;
    if (ex) elements["live-feed-exchange"].textContent = ex;
  }
  if (elements["live-feed-timeframe"]) {
    const modeCfg = getTradingModeTimeframes(state.tradingMode);
    const analysisTf = state.analysisTimeframe && state.analysisTimeframe !== "UNKNOWN"
      ? state.analysisTimeframe
      : modeCfg.primary;
    const chartTf = state.chartTimeframe && state.chartTimeframe !== "UNKNOWN"
      ? state.chartTimeframe
      : (state.observedTimeframe && state.observedTimeframe !== "UNKNOWN" ? state.observedTimeframe : "");
    const modeName = state.tradingMode === "SCALPING" ? "Scalping" : "Intraday";
    const strategyHint = `${modeName}: ${modeCfg.bias} trend/bias, ${modeCfg.context} setup, ${modeCfg.entry} entry (${modeCfg.primary} main). Higher timeframe gives direction; lower timeframe gives entry trigger.`;
    elements["live-feed-timeframe"].hidden = !analysisTf;
    if (analysisTf) {
      elements["live-feed-timeframe"].textContent = analysisTf;
      elements["live-feed-timeframe"].title = chartTf && chartTf !== analysisTf
        ? `TradingView chart: ${chartTf}. ${strategyHint}`
        : strategyHint;
    }
  }

  const quote = getVerifiedQuote();
  if (!quote) {
    if (elements["live-feed-price"]) {
      elements["live-feed-price"].textContent = "PRICE UNAVAILABLE";
      elements["live-feed-price"].className = "live-feed-price unavailable";
    }
    if (elements["live-feed-status-text"]) {
      elements["live-feed-status-text"].textContent = "Feed Status: PRICE UNAVAILABLE";
      elements["live-feed-status-text"].className = "live-feed-status-text";
    }
    if (elements["live-feed-status-pill"]) {
      elements["live-feed-status-pill"].textContent = "UNAVAILABLE";
      elements["live-feed-status-pill"].className = "live-feed-pill unavailable";
    }
    if (elements["live-feed-updated"]) elements["live-feed-updated"].textContent = "Updated: —";
    return;
  }

  const age = now - (quote.receivedAt || 0);
  const isStale = age > state.staleThresholdMs;
  const priceStr = formatPrice(quote.price, activeProfile());
  const statusStr = "Feed Status: " + (isStale ? "STALE PRICE" : (quote.source === "chart" ? "LIVE (CHART)" : "LIVE"));
  const pillStr = isStale ? "STALE" : "LIVE";
  const updatedStr = "Updated: " + formatQuoteTime(quote.timestampMs || quote.receivedAt);

  if (elements["live-feed-price"]) {
    elements["live-feed-price"].textContent = priceStr;
    elements["live-feed-price"].className = "live-feed-price" + (isStale ? " stale" : "");
  }
  if (elements["live-feed-status-text"]) {
    elements["live-feed-status-text"].textContent = statusStr;
    elements["live-feed-status-text"].className = "live-feed-status-text " + (isStale ? "stale" : "live");
  }
  if (elements["live-feed-status-pill"]) {
    elements["live-feed-status-pill"].textContent = pillStr;
    elements["live-feed-status-pill"].className = "live-feed-pill " + (isStale ? "stale" : "live");
  }
  if (elements["live-feed-updated"]) elements["live-feed-updated"].textContent = updatedStr;

  if (!isStale) {
    state.lastPrice = quote.price;
    state.lastPriceInstrument = quote.instrument;
  }
}

function renderRiskManagement() {
  const sig = state.signal && ["BUY", "SELL"].includes(state.signal.direction) ? state.signal : null;
  const profile = activeProfile();
  const bal = parseFloat(riskConfig.accountBalance);
  const riskAmount = parseFloat(riskConfig.riskAmount) || 100;
  const riskPercent = parseFloat(riskConfig.riskPercent) || 1;
  const quoteCcy = (profile?.quoteCurrency || "").toUpperCase();
  const rateKey = quoteCcy ? `${quoteCcy}_${riskConfig.accountCurrency}` : "";
  const storedRate = rateKey ? parseFloat(riskConfig.conversionRates?.[rateKey]) : null;

  const calc = calculateRiskAndPositionSize({
    accountBalance: Number.isFinite(bal) ? bal : null,
    accountCurrency: riskConfig.accountCurrency,
    riskAmount,
    riskPercent,
    entryPrice: sig?.entryPrice ?? null,
    stopLoss: sig?.stopLoss ?? null,
    takeProfit: sig?.takeProfit ?? null,
    profile,
    conversionRate: Number.isFinite(storedRate) ? storedRate : null
  });

  const meter = elements["risk-meter"];
  const meterFill = elements["risk-meter-fill"];
  const meterLabel = elements["risk-meter-label"];
  const meterValue = elements["risk-meter-value"];
  const meterNote = elements["risk-meter-note"];
  const hasMeterBalance = Number.isFinite(bal) && bal > 0;
  const effectiveRisk = hasMeterBalance && Number.isFinite(Number(calc.maxRiskAmount))
    ? (Number(calc.maxRiskAmount) / bal) * 100
    : Number(calc.riskPercent);
  const effectiveRiskLabel = Number.isFinite(effectiveRisk)
    ? effectiveRisk > 0 && effectiveRisk < 0.01 ? "<0.01" : effectiveRisk.toFixed(2)
    : "—";
  if (meter && meterFill && meterLabel && meterValue && meterNote) {
    const level = !hasMeterBalance
      ? "unrated"
      : effectiveRisk <= 1
        ? "low"
        : effectiveRisk <= 2
          ? "moderate"
          : "high";
    const meterWidth = hasMeterBalance && Number.isFinite(effectiveRisk)
      ? Math.max(0, Math.min(100, (effectiveRisk / 5) * 100))
      : 0;
    meter.className = `risk-meter ${level}`;
    meter.setAttribute("aria-valuenow", hasMeterBalance && Number.isFinite(effectiveRisk)
      ? String(Math.min(5, Math.max(0, effectiveRisk)))
      : "0");
    meter.setAttribute("aria-valuetext", hasMeterBalance && Number.isFinite(effectiveRisk)
      ? `${effectiveRiskLabel} percent of account balance; ${level} risk`
      : "Set an account balance to measure risk percentage");
    if (meterFill.style) meterFill.style.width = `${meterWidth}%`;
    meterLabel.className = `risk-meter-label ${level}`;
    meterLabel.textContent = hasMeterBalance
      ? level === "low" ? "Low" : level === "moderate" ? "Moderate" : "High"
      : "Set a balance";
    meterValue.textContent = hasMeterBalance && Number.isFinite(effectiveRisk)
      ? `${effectiveRiskLabel}%`
      : "Cash cap";
    meterNote.textContent = hasMeterBalance && Number.isFinite(effectiveRisk)
      ? `${effectiveRiskLabel}% of balance · maximum loss ${calc.maxRiskText}`
      : `${calc.maxRiskText} maximum loss · add a balance to see the percentage`;
  }

  if (elements["conversion-rate-row"]) {
    elements["conversion-rate-row"].hidden = !calc.needsConversionRate;
    if (calc.needsConversionRate && elements["conversion-rate-label"]) {
      elements["conversion-rate-label"].textContent = `Conversion Rate (1 ${calc.quoteCurrency} in ${calc.accountCurrency})`;
    }
    if (calc.needsConversionRate && elements["conversion-rate"] &&
        (typeof document === "undefined" || document.activeElement !== elements["conversion-rate"])) {
      const currentVal = riskConfig.conversionRates?.[rateKey] || "";
      if (elements["conversion-rate"].value !== String(currentVal)) {
        elements["conversion-rate"].value = String(currentVal);
      }
    }
  }

  if (elements["max-risk-amount"]) {
    elements["max-risk-amount"].textContent = calc.maxRiskText && calc.maxRiskText !== "—" && calc.plannedProfitText && calc.plannedProfitText !== "—"
      ? `${calc.maxRiskText} / ${calc.plannedProfitText}`
      : calc.maxRiskText || "—";
  }
  if (elements["sig-cash-target"]) {
    elements["sig-cash-target"].textContent = sig && calc.plannedProfitText !== "—"
      ? `${calc.maxRiskText} / ${calc.plannedProfitText}`
      : `${calc.maxRiskText} max risk`;
  }
  if (elements["sig-position-size"]) {
    elements["sig-position-size"].textContent = sig ? calc.positionSizeText || "—" : "—";
  }
  if (elements["position-size"]) {
    elements["position-size"].textContent = calc.positionSizeText || "—";
  }
  if (elements["risk-stop-info"]) {
    elements["risk-stop-info"].textContent = sig
      ? `${formatPrice(Math.abs(sig.entryPrice - sig.stopLoss), profile)} • ${sig.riskRewardText}`
      : "—";
  }
  if (elements["risk-explanation"]) {
    const planNote = sig && calc.plannedProfitText !== "—"
      ? ` Potential profit uses the signal's structural target (${sig.riskRewardText}); fees, slippage, and size rounding can change realized results.`
      : "";
    elements["risk-explanation"].textContent = (calc.positionSubtext || "") + planNote;
  }
}

function renderNewsSection(monitoring) {
  const status = (state.newsStatus || "IDLE").toUpperCase();
  const highEventRisk = state.newsImpact === "HIGH_EVENT_RISK" || state.visibleEventRisk === "HIGH";
  const chartEventLine = state.visibleEventContext && !/^(NONE|UNKNOWN|UNAVAILABLE)$/i.test(state.visibleEventContext)
    ? ` Chart event marker: ${state.visibleEventContext}.`
    : "";
  const badge = elements["news-status-badge"];
  if (badge) {
    const labelMap = {
      FOUND: highEventRisk ? "HIGH EVENT RISK" : state.newsImpact === "CONFLICTING" ? "CONFLICTING NEWS" : `NEWS (${state.newsBias || "NEUTRAL"})`,
      CHECKING: "CHECKING WEB…",
      NONE_FOUND: highEventRisk ? "HIGH EVENT RISK" : "NO MAJOR NEWS",
      UNAVAILABLE: "UNAVAILABLE",
      IDLE: state.newsContextEnabled === false ? "DISABLED" : "WAITING"
    };
    const cls = state.newsContextEnabled === false
      ? "unavailable"
      : highEventRisk
      ? "high_event_risk"
      : status === "FOUND" && state.newsImpact === "CONFLICTING"
        ? "conflicting"
        : status.toLowerCase();
    badge.textContent = labelMap[status] || status;
    badge.className = "news-status-pill " + cls;
  }

  if (elements["news-content"]) {
    if (state.newsContextEnabled === false) {
      elements["news-content"].textContent = "Web market research is disabled in Analysis controls." + chartEventLine;
    } else if (state.newsSummary) {
      const warn = state.newsEventWarning ? ` Warning: ${state.newsEventWarning}` : "";
      const events = (Array.isArray(state.upcomingEvents) ? state.upcomingEvents : []).slice(0, 4)
        .map((event) => `${event.name} — ${event.scheduledAt} ${event.timeZone} (${String(event.impact || "unknown").toLowerCase()} impact; ${event.scope || "market event"})`)
        .join("; ");
      const eventLine = events ? ` Upcoming events: ${events}.` : "";
      const catalysts = (Array.isArray(state.newsCatalysts) ? state.newsCatalysts : []).slice(0, 3).join("; ");
      const catalystLine = catalysts ? ` Relevant news: ${catalysts}.` : "";
      elements["news-content"].textContent = state.newsSummary + warn + chartEventLine + eventLine + catalystLine;
    } else if (monitoring) {
      elements["news-content"].textContent = "Searching for a current sourced quote, relevant news, and scheduled events…" + chartEventLine;
    } else {
      elements["news-content"].textContent = "Share a TradingView tab to search for a sourced market quote and relevant news.";
    }
  }

  const quoteEl = elements["web-market-quote"];
  if (quoteEl && typeof document !== "undefined" && typeof document.createElement === "function") {
    while (quoteEl.firstChild) quoteEl.removeChild(quoteEl.firstChild);
    const quote = state.webMarketQuote;
    const quoteMatchesMarket = state.newsContextEnabled !== false && quote && state.observedInstrument
      && state.observedInstrument !== "UNKNOWN" && matchInstrument(quote.instrument, state.observedInstrument);
    const quoteResearchFinished = state.newsContextEnabled !== false
      && ["FOUND", "NONE_FOUND", "UNAVAILABLE"].includes(String(state.newsStatus || "").toUpperCase());
    const hideNoWebQuoteInFreeMode = state.newsSourceMode === "FREE_RSS_CALENDAR" && state.newsStatus !== "UNAVAILABLE";
    quoteEl.hidden = !quoteMatchesMarket && (!quoteResearchFinished || hideNoWebQuoteInFreeMode);
    if (quoteMatchesMarket) {
      const heading = document.createElement("strong");
      const value = Number(quote.price);
      const profile = activeProfile();
      const currency = quote.currency ? ` ${quote.currency}` : "";
      const unit = quote.unit ? ` / ${quote.unit}` : "";
      heading.textContent = `Web quote: ${formatPrice(value, profile)}${currency}${unit}`;
      const meta = document.createElement("span");
      const absoluteChange = quote.change !== null && quote.change !== undefined && Number.isFinite(Number(quote.change))
        ? ` · Δ ${Number(quote.change) > 0 ? "+" : ""}${formatPrice(Number(quote.change), profile)}${currency}`
        : "";
      const move = Number.isFinite(quote.changePercent)
        ? ` · ${quote.changePercent > 0 ? "+" : ""}${Number(quote.changePercent).toFixed(2)}%`
        : "";
      const asOf = quote.asOf ? ` · as of ${quote.asOf}` : " · time unavailable";
      const status = quote.status ? ` · ${String(quote.status).replaceAll("_", " ")}` : "";
      meta.textContent = `${quote.instrument}${absoluteChange}${move}${asOf}${status}. Context only; chart price drives trade levels.`;
      quoteEl.appendChild(heading);
      quoteEl.appendChild(meta);
      if (quote.sourceUrl) {
        try {
          const sourceUrl = new URL(quote.sourceUrl);
          if (sourceUrl.protocol === "https:") {
            const source = document.createElement("a");
            source.href = sourceUrl.href;
            source.target = "_blank";
            source.rel = "noopener noreferrer";
            source.textContent = quote.sourceName || sourceUrl.hostname;
            source.setAttribute("aria-label", `Open quote source ${source.textContent}`);
            quoteEl.appendChild(source);
          }
        } catch {}
      }
    } else if (quoteResearchFinished) {
      const note = document.createElement("span");
      note.textContent = state.newsStatus === "UNAVAILABLE"
        ? "Web quote unavailable; use the verified TradingView chart price."
        : "No exact, source-verified web quote found for this symbol; use the TradingView chart price.";
      quoteEl.appendChild(note);
    }
  }

  const sourcesEl = elements["news-sources"];
  if (sourcesEl && typeof document !== "undefined" && typeof document.createElement === "function") {
    while (sourcesEl.firstChild) sourcesEl.removeChild(sourcesEl.firstChild);
    const sources = Array.isArray(state.newsSources) ? state.newsSources : [];
    sourcesEl.hidden = sources.length === 0;
    for (const src of sources) {
      const chip = document.createElement("span");
      chip.className = "news-source-chip";
      chip.textContent = src;
      sourcesEl.appendChild(chip);
    }
  }
}

function renderStrategyRadar() {
  const list = elements["strategy-radar-list"];
  if (!list || typeof document === "undefined" || typeof document.createElement !== "function") return;
  while (list.firstChild) list.removeChild(list.firstChild);

  const methods = Array.isArray(state.strategyRadar?.methods) ? state.strategyRadar.methods : [];
  const activeCount = methods.filter((method) =>
    ["CONFIRMED", "FORMING", "CONTEXT"].includes(String(method.status || "").toUpperCase())
  ).length;
  if (elements["strategy-radar-count"]) {
    elements["strategy-radar-count"].textContent = methods.length
      ? `${activeCount} active`
      : "Waiting";
  }

  for (const method of methods) {
    const status = ["CONFIRMED", "FORMING", "CONTEXT", "NOT_DETECTED", "UNAVAILABLE"]
      .includes(String(method.status || "").toUpperCase())
      ? String(method.status).toUpperCase()
      : "UNAVAILABLE";
    const direction = ["BUY", "SELL"].includes(String(method.direction || "").toUpperCase())
      ? ` · ${String(method.direction).toUpperCase()}`
      : "";
    const row = document.createElement("div");
    row.className = `strategy-radar-row ${status.toLowerCase()}`;
    row.setAttribute("role", "listitem");

    const heading = document.createElement("div");
    heading.className = "strategy-radar-row-heading";
    const name = document.createElement("span");
    name.className = "strategy-radar-name";
    name.textContent = String(method.name || "Strategy");
    const stateLabel = document.createElement("span");
    stateLabel.className = "strategy-radar-status";
    stateLabel.textContent = `${status}${direction}`;
    heading.appendChild(name);
    heading.appendChild(stateLabel);
    row.appendChild(heading);

    const detail = document.createElement("p");
    detail.className = "strategy-radar-detail";
    detail.textContent = String(method.detail || "No supporting context available.");
    row.appendChild(detail);
    list.appendChild(row);
  }
}

let lastRenderSnapshot = null;

function stateChangedSinceLastRender() {
  const now = Date.now();
  const snapshot = {
    phase: state.phase,
    connection: state.connection,
    connectionHealth: state.connectionHealth,
    retryAt: state.retryAt,
    instruction: state.instruction,
    observedInstrument: state.observedInstrument,
    observedExchange: state.observedExchange,
    observedTimeframe: state.observedTimeframe,
    verifiedTvTimeframe: state.verifiedTvTimeframe,
    marketAnalysis: state.marketAnalysis,
    marketTrend: state.marketTrend,
    direction: state.direction,
    thoughtProcess: state.thoughtProcess || "",
    signal: state.signal ? JSON.stringify(state.signal) : null,
    lastPrice: state.lastPrice,
    lastPriceInstrument: state.lastPriceInstrument,
    lastPriceUpdatedAt: state.lastPriceUpdatedAt,
    lastFrameAt: state.lastFrameAt,
    ohlc: state.ohlc ? JSON.stringify(state.ohlc) : null,
    candles: state.candles ? state.candles.length : 0,
    candleMeta: state.candleMeta ? JSON.stringify(state.candleMeta) : null,
    indicatorConfirmation: state.indicatorConfirmation,
    visibleIndicators: state.visibleIndicators ? state.visibleIndicators.join("|") : "",
    detectedIndicators: state.detectedIndicators ? state.detectedIndicators.join("|") : "",
    indicatorLoadState: state.indicatorLoadState,
    smc: state.smc ? JSON.stringify(state.smc) : null,
    strategyRadar: state.strategyRadar ? JSON.stringify(state.strategyRadar) : null,
    orderBlock: state.orderBlock,
    liquidityState: state.liquidityState,
    supplyDemandZone: state.supplyDemandZone,
    marketData: state.marketData ? JSON.stringify(state.marketData) : null,
    multiTimeframe: state.multiTimeframe ? JSON.stringify(state.multiTimeframe) : null,
    tradingMode: state.tradingMode,
    automationStatus: state.automationStatus ? JSON.stringify(state.automationStatus) : null,
    settingsOpen,
    working,
    panelTheme,
    soundEnabled,
    targetFps,
    aiChartControlEnabled,
    staleThresholdMs: state.staleThresholdMs,
    contextUpdatedAt: state.contextUpdatedAt,
  };
  const changed = lastRenderSnapshot === null || JSON.stringify(snapshot) !== JSON.stringify(lastRenderSnapshot);
  if (changed) lastRenderSnapshot = snapshot;
  return changed;
}

function removeRepeatedThought(value) {
  const seen = new Set();
  return String(value || "")
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const key = part.toLowerCase().replace(/\s+/g, " ");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(" ");
}

function describeWaitForSetup(smc, profile) {
  if (!smc?.available) {
    return `WAIT — ${smc?.reason || "Waiting for enough chart candles to assess a setup."}`;
  }
  if (smc.candidateReason) return `WAIT — ${smc.candidateReason}`;

  const buyChecks = smc.buyChecklist;
  const sellChecks = smc.sellChecklist;
  const countMet = (checks) => Object.values(checks || {}).filter(Boolean).length;
  const buyCount = countMet(buyChecks);
  const sellCount = countMet(sellChecks);
  const marketDirection = String(smc.marketDirection || "").toUpperCase();
  const side = smc.candidateSide === "BUY"
    ? "BUY"
    : smc.candidateSide === "SELL"
      ? "SELL"
      : marketDirection.includes("BULLISH")
        ? "BUY"
        : marketDirection.includes("BEARISH")
          ? "SELL"
          : buyCount > sellCount
            ? "BUY"
            : sellCount > buyCount
              ? "SELL"
              : "";

  if (!side) {
    return "WAIT — Waiting for a liquidity sweep and confirmed BOS/CHoCH to establish a directional setup.";
  }

  const key = side === "BUY" ? "buy" : "sell";
  const checks = side === "BUY" ? buyChecks : sellChecks;
  if (!checks) return "WAIT — Waiting for the next confirmed SMC structure update.";
  const missing = Array.isArray(smc[`${key}Missing`])
    ? smc[`${key}Missing`]
    : Object.entries(checks).filter(([, met]) => !met).map(([name]) => name);
  const bullish = side === "BUY";
  const direction = bullish ? "bullish" : "bearish";
  const zoneName = bullish ? "demand" : "supply";
  const waitText = {
    liquiditySweep: `a ${bullish ? "sell-side" : "buy-side"} liquidity sweep`,
    structureShift: `a confirmed ${direction} BOS/CHoCH${checks.liquiditySweep ? " after the sweep" : ""}`,
    displacement: `clear ${direction} displacement`,
    validZone: `a valid ${zoneName} zone formed by the displacement`,
    zoneRetest: `price to retest the ${zoneName} zone`,
    entryConfirmation: `a ${direction} rejection wick, engulfing candle, or strong close at the ${zoneName} zone`
  };
  const nextMissing = missing.find((name) => waitText[name]);
  if (nextMissing === "liquiditySweep") {
    const levels = bullish ? smc.liquidity?.sslLevels : smc.liquidity?.bslLevels;
    const level = levels?.[0]?.price;
    const atLevel = Number.isFinite(level) ? ` near ${formatPrice(level, profile)}` : "";
    return `WAIT — Next: wait for ${waitText[nextMissing]}${atLevel}.`;
  }
  const zones = bullish ? smc.activeDemandZones : smc.activeSupplyZones;
  const zone = zones?.at(-1);
  const hasRange = Number.isFinite(zone?.lower) && Number.isFinite(zone?.upper);
  const range = hasRange
    ? ` (${formatPrice(zone.lower, profile)}-${formatPrice(zone.upper, profile)})`
    : "";
  if (nextMissing === "zoneRetest") return `WAIT — Next: ${waitText[nextMissing]}${range}.`;
  if (nextMissing === "entryConfirmation") return `WAIT — Next: wait for ${waitText[nextMissing]}${range}.`;
  if (nextMissing) return `WAIT — Next: wait for ${waitText[nextMissing]}.`;
  return "WAIT — SMC confirmation is complete; checking timeframe alignment, news risk, and risk/reward before a signal.";
}

function describeSetupWhy(smc) {
  const methodWait = String(state.instruction || "");
  if (methodWait.startsWith("WAIT — Need 2 of 3 confirmation groups")) return methodWait;
  if (!smc?.available) {
    return smc?.reason || "Not enough confirmed chart data is available to explain a setup yet.";
  }

  const buyChecks = smc.buyChecklist;
  const sellChecks = smc.sellChecklist;
  const countMet = (checks) => Object.values(checks || {}).filter(Boolean).length;
  const buyCount = countMet(buyChecks);
  const sellCount = countMet(sellChecks);
  const marketDirection = String(smc.marketDirection || "").toUpperCase();
  const side = smc.candidateSide === "BUY"
    ? "BUY"
    : smc.candidateSide === "SELL"
      ? "SELL"
      : marketDirection.includes("BULLISH")
        ? "BUY"
        : marketDirection.includes("BEARISH")
          ? "SELL"
          : buyCount > sellCount
            ? "BUY"
            : sellCount > buyCount
              ? "SELL"
              : "";

  if (!side) {
    return "No direction is favored yet; neither bullish nor bearish structure has established a clear SMC edge.";
  }

  const checks = side === "BUY" ? buyChecks : sellChecks;
  const confirmed = Object.entries({
    liquiditySweep: "liquidity sweep",
    structureShift: "BOS/CHoCH structure shift",
    displacement: "displacement",
    validZone: "valid zone",
    zoneRetest: "zone retest",
    entryConfirmation: "entry confirmation"
  })
    .filter(([name]) => checks?.[name])
    .map(([, label]) => label);
  const direction = side === "BUY" ? "bullish" : "bearish";

  if (!confirmed.length) {
    return `A ${direction} market bias is being watched, but no ${direction} SMC confirmations are recorded yet. This is not a signal.`;
  }

  const confirmationText = confirmed.length === 1
    ? confirmed[0]
    : `${confirmed.slice(0, -1).join(", ")} and ${confirmed.at(-1)}`;
  return `The ${direction} setup is being watched because ${confirmationText} ${confirmed.length === 1 ? "is" : "are"} confirmed (${confirmed.length} of 6 SMC checks). This is not a signal until the required confirmation and other safeguards pass.`;
}

function render() {
  if (!stateChangedSinceLastRender()) return;
  const now = Date.now();
  renderTradingModePicker();
  renderLiveFeedCard();
  renderAnalysisControls();
  renderStrategyRadar();

  const monitoring = state.phase === "MONITORING";
  const choosing = state.phase === "PICKER";
  const connected = state.connection === "CONNECTED";

  if (elements["dashboard-view"]) elements["dashboard-view"].hidden = settingsOpen;
  if (elements["settings-view"]) elements["settings-view"].hidden = !settingsOpen;
  setHtmlWithIcon(elements.settings, settingsOpen ? "arrow-left" : "settings", "");
  if (elements.settings) {
    elements.settings.setAttribute("aria-expanded", String(settingsOpen));
    elements.settings.setAttribute("aria-label", settingsOpen ? "Back to dashboard" : "Settings");
    elements.settings.title = settingsOpen ? "Back to dashboard" : "Settings";
  }

  if (elements.share) {
    elements.share.disabled = monitoring || choosing || working;
    const shareLabel = choosing ? "Choose a tab in Chrome…" : monitoring ? "Tab shared" : "Share tab";
    setHtmlWithIcon(elements.share, "monitor", shareLabel);
  }
  if (elements.stop) {
    elements.stop.hidden = !monitoring && !choosing;
    elements.stop.disabled = working;
    setHtmlWithIcon(elements.stop, "square", "Stop sharing");
  }

  if (elements.instruction) {
    elements.instruction.textContent =
      state.connection === "RECONNECTING" || (state.retryAt && now < state.retryAt)
        ? "Retrying automatically." + (state.retryAt && now < state.retryAt ? " Next attempt in " + Math.ceil((state.retryAt - now) / 1_000) + "s." : "")
        : state.connection === "CONNECTING"
          ? "Connecting to Gemini…"
          : monitoring
            ? (state.instruction || "Monitoring TradingView chart")
            : choosing
              ? "Choose Chrome Tab and select your TradingView tab."
              : "Choose your TradingView tab in Chrome's sharing window.";
  }

  if (elements.connection) elements.connection.textContent = state.connection || "DISCONNECTED";
  if (elements["header-connection"]) {
    const health = String(state.connectionHealth || "").toUpperCase();
    const connectionLabel = health === "DELAYED" && connected
      ? "DELAYED"
      : connected ? "CONNECTED" : state.connection === "RECONNECTING" ? "RETRYING" : state.connection === "CONNECTING" ? "CONNECTING" : "OFFLINE";
    elements["header-connection"].textContent = connectionLabel;
    elements["header-connection"].className = "connection-badge " + connectionLabel.toLowerCase();
  }
  if (elements["live-pill"]) {
    elements["live-pill"].textContent = connected ? "OBSERVING" : choosing ? "CHOOSING" : monitoring ? (state.connection === "RECONNECTING" ? "RETRYING" : "CONNECTING") : "IDLE";
    elements["live-pill"].classList.toggle("active", connected);
  }
  if (elements["live-market-direction"]) {
    const dir5 = String(state.smc?.marketDirection || (state.marketAnalysis === "BULLISH" ? "WEAK_BULLISH" : state.marketAnalysis === "BEARISH" ? "WEAK_BEARISH" : "SIDEWAYS"));
    elements["live-market-direction"].textContent = dir5.replaceAll("_", " ");
  }
  if (elements["live-htf-bias"]) {
    const htfTf = state.smc?.higherTimeframe || state.multiTimeframe?.combination?.higherTimeframe || "";
    const htfDir = state.smc?.higherTimeframeBias || state.multiTimeframe?.combination?.higherTimeframeBias5 || "";
    elements["live-htf-bias"].textContent = htfTf && htfDir ? `${htfTf} ${String(htfDir).replaceAll("_", " ")}` : "Unavailable";
  }
  if (elements["live-candle-mode"]) {
    const isProv = Boolean(state.smc?.provisional || smcSettings.provisionalLiveCandle);
    elements["live-candle-mode"].textContent = isProv ? "Provisional (live bar)" : "Closed candles";
    elements["live-candle-mode"].className = "live-candle-mode" + (isProv ? " provisional" : "");
  }

  const rawTrend = String(state.marketAnalysis || state.marketTrend || "NEUTRAL").toUpperCase();
  const trendClean = rawTrend === "BULLISH" ? "BULLISH" : rawTrend === "BEARISH" ? "BEARISH" : "NEUTRAL";
  const trendLabel = trendClean === "BULLISH" ? "Bullish" : trendClean === "BEARISH" ? "Bearish" : "Neutral";
  const trendIcon = trendClean === "BULLISH" ? "trending-up" : trendClean === "BEARISH" ? "trending-down" : "minus-circle";

  if (elements["trend-badge"]) {
    if (connected || (state.observedInstrument && state.observedInstrument !== "UNKNOWN")) {
      setHtmlWithIcon(elements["trend-badge"], trendIcon, trendLabel);
    } else {
      elements["trend-badge"].textContent = "Neutral";
    }
    elements["trend-badge"].className = "trend-badge " + trendClean.toLowerCase();
  }
  if (elements.trend) {
    setHtmlWithIcon(elements.trend, trendIcon, "Trend: " + trendLabel);
    elements.trend.className = "fact-trend " + trendClean.toLowerCase();
  }

  const profile = activeProfile();
  const marketText = state.observedInstrument && state.observedInstrument !== "UNKNOWN"
    ? (state.observedExchange ? `${state.observedExchange}:${state.observedInstrument}` : state.observedInstrument)
    : "—";
  const tfText = state.observedTimeframe && state.observedTimeframe !== "UNKNOWN" ? state.observedTimeframe : "—";

  if (elements.instrument) elements.instrument.textContent = "Market: " + marketText;
  if (elements["fact-price"]) {
    const vQuote = getVerifiedQuote();
    const displayPrice = vQuote?.price ? formatPrice(vQuote.price, profile) : "—";
    elements["fact-price"].textContent = "Price: " + displayPrice;
  }
  if (elements.timeframe) elements.timeframe.textContent = "Timeframe: " + tfText;
  if (elements["asset-class"]) {
    const ac = profile?.assetClass && profile.assetClass !== "UNKNOWN" ? profile.assetClass.replace("_", " ") : "—";
    elements["asset-class"].textContent = "Class: " + ac;
  }
  if (elements.pattern) {
    elements.pattern.textContent = "Pattern: " +
      (connected && state.observedPattern && !["NONE", "UNCLEAR", "UNKNOWN"].includes(state.observedPattern.toUpperCase())
        ? state.observedPattern
        : "—");
  }

  const reportedSignal = state.signal && ["BUY", "SELL"].includes(state.signal.direction) ? state.signal : null;
  const openStatuses = new Set(["ACTIVE", "ENTRY_TRIGGERED", "TARGET_1_HIT", "TARGET_2_HIT"]);
  const sig = reportedSignal && openStatuses.has(String(reportedSignal.status || "ACTIVE").toUpperCase()) ? reportedSignal : null;
  const sigActive = Boolean(sig);
  const sigExitAlert = Boolean(reportedSignal && reportedSignal.exitAlert && !sigActive);
  if (elements["ai-card"]) {
    elements["ai-card"].classList.toggle("signal-buy", sig?.direction === "BUY");
    elements["ai-card"].classList.toggle("signal-sell", sig?.direction === "SELL");
    elements["ai-card"].classList.toggle("signal-wait", !sig);
  }

  if (elements["remove-signal"]) elements["remove-signal"].disabled = !sig;

  if (elements["automation-status"]) {
    const autoState = state.automationStatus;
    const statusKey = String(autoState?.status || "IDLE").toUpperCase();
    const showAuto = Boolean(autoState && ["RUNNING", "VERIFIED", "FAILED"].includes(statusKey));
    elements["automation-status"].hidden = !showAuto;
    if (showAuto) {
      elements["automation-status"].textContent = autoState.summary || autoState.error || `Auto Switch TF: ${statusKey}`;
      elements["automation-status"].className = "automation-status " + statusKey.toLowerCase();
    }
    const logEl = elements["automation-log"];
    if (logEl && typeof document?.createElement === "function") {
      const actionRows = Array.isArray(autoState?.actionLog) ? autoState.actionLog.slice(-6) : [];
      logEl.hidden = !showAuto || actionRows.length === 0;
      while (logEl.firstChild) logEl.removeChild(logEl.firstChild);
      for (const entry of actionRows) {
        const row = document.createElement("div");
        row.className = "automation-log-row";
        const label = document.createElement("span");
        const timeStr = entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString([], { hour12: false }) : "";
        label.textContent = `${timeStr ? "[" + timeStr + "] " : ""}${entry.actionName || entry.stepType || "Action"}${entry.targetElement ? " (" + entry.targetElement + ")" : ""}`;
        const pill = document.createElement("span");
        const vStat = String(entry.verificationStatus || entry.executionStatus || "PENDING").toUpperCase();
        pill.className = "automation-log-pill " + (
          vStat === "VERIFIED" ? "verified"
            : vStat === "FAILED" ? "failed"
              : (vStat === "PREMIUM_BLOCKED" || vStat === "FALLBACK") ? "fallback"
                : "running"
        );
        pill.textContent = vStat === "PREMIUM_BLOCKED" ? "FALLBACK" : vStat;
        row.appendChild(label);
        row.appendChild(pill);
        logEl.appendChild(row);
      }
    }
  }

  if (elements["mtf-summary"]) {
    const mtf = state.multiTimeframe;
    const coverage = Array.isArray(mtf?.coverage) ? mtf.coverage : [];
    const analyzed = coverage.filter((c) => c.status === "ANALYZED").map((c) => c.timeframe);
    const unavailable = coverage.filter((c) => c.status !== "ANALYZED" && c.status !== "NOT_REQUESTED");
    const showMtf = coverage.length > 0;
    elements["mtf-summary"].hidden = !showMtf;
    if (showMtf) {
      const parts = [
        `Multi-timeframe: ${analyzed.length}/${coverage.length} analyzed` + (analyzed.length ? ` (${analyzed.join(" ")})` : ""),
        mtf?.combination?.alignment ? `Alignment: ${mtf.combination.alignment}` : "",
        unavailable.length ? `Unavailable: ${unavailable.map((c) => c.timeframe).join(" ")}` : ""
      ].filter(Boolean);
      elements["mtf-summary"].textContent = parts.join(" | ");
    }
  }

  if (elements.direction) {
    if (sig) {
      const icon = sig.direction === "BUY" ? "trending-up" : "trending-down";
      setHtmlWithIcon(elements.direction, icon, sig.direction);
      elements.direction.className = sig.direction.toLowerCase();
    } else {
      elements.direction.textContent = "WAIT";
      elements.direction.className = "wait";
    }
  }

  if (elements["signal-status-tag"]) {
    const smcStage = state.smc?.setupStage ? state.smc.setupStage.replaceAll("_", " ") : "";
    elements["signal-status-tag"].textContent = sigExitAlert
      ? "QUIT TRADE"
      : sig
        ? `${sig.status === "ACTIVE" ? `${tfText} Setup Active` : sig.status.replaceAll("_", " ")}${sig.isCountertrend ? " (Countertrend)" : ""}${sig.provisional ? " (Provisional)" : ""}`
        : reportedSignal
          ? reportedSignal.status.replaceAll("_", " ")
        : (monitoring ? (smcStage && smcStage !== "WATCHING" ? smcStage : "Scanning SMC & confluence") : "No active setup");
  }

  if (elements["confidence-pill"]) {
    elements["confidence-pill"].hidden = !sig?.confidencePercent;
    if (sig?.confidencePercent) {
      elements["confidence-pill"].textContent = `${sig.confidencePercent}% Confidence`;
    }
  }

  if (elements["smc-pill"]) {
    const smcLabel = sig?.orderBlock && sig.orderBlock !== "NONE"
      ? sig.orderBlock.replace("_", " ")
      : (sig?.liquidityState && sig.liquidityState !== "NONE" ? sig.liquidityState.replace("_", " ") : "");
    elements["smc-pill"].hidden = !smcLabel;
    if (smcLabel) elements["smc-pill"].textContent = "SMC: " + smcLabel;
  }

  // Signal Plan Grid
  if (elements["sig-market"]) elements["sig-market"].textContent = marketText;
  if (elements["sig-timeframe"]) elements["sig-timeframe"].textContent = tfText;
  if (elements["sig-market-analysis"]) elements["sig-market-analysis"].textContent = trendLabel;
  if (elements["sig-signal"]) elements["sig-signal"].textContent = sig ? sig.direction : "WAIT";

  if (elements["sig-entry"]) {
    if (sig) {
      const hasZone = sig.entryZoneMin && sig.entryZoneMax && sig.entryZoneMin !== sig.entryZoneMax;
      elements["sig-entry"].textContent = hasZone
        ? `${formatPrice(sig.entryZoneMin, profile)}–${formatPrice(sig.entryZoneMax, profile)}`
        : formatPrice(sig.entryPrice, profile);
    } else {
      elements["sig-entry"].textContent = "—";
    }
  }
  if (elements["sig-sl"]) elements["sig-sl"].textContent = sig?.stopLoss ? formatPrice(sig.stopLoss, profile) : "—";
  if (elements["sig-tp"]) elements["sig-tp"].textContent = (sig?.takeProfit1 ?? sig?.takeProfit) ? formatPrice(sig.takeProfit1 ?? sig.takeProfit, profile) : "—";
  if (elements["sig-tp-multi"]) {
    const extras = [];
    if (sig?.takeProfit2) extras.push(`TP2 ${formatPrice(sig.takeProfit2, profile)}`);
    if (sig?.takeProfit3) extras.push(`TP3 ${formatPrice(sig.takeProfit3, profile)}`);
    elements["sig-tp-multi"].hidden = extras.length === 0;
    elements["sig-tp-multi"].textContent = extras.join(" / ");
  }
  if (elements["sig-rr"]) elements["sig-rr"].textContent = sig?.riskRewardText || "—";
  if (elements["signal-smc-reasons"] && typeof document?.createElement === "function") {
    const listEl = elements["signal-smc-reasons"];
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
    const items = sig
      ? [
          sig.liquiditySweepExplanation ? `Sweep: ${sig.liquiditySweepExplanation}` : "",
          sig.bosChochConfirmation ? `Structure: ${sig.bosChochConfirmation}` : "",
          sig.zoneDetails ? `Zone: ${sig.zoneDetails}` : "",
          sig.entryConfirmationDetails ? `Trigger: ${sig.entryConfirmationDetails}` : ""
        ].filter(Boolean)
      : [];
    listEl.hidden = items.length === 0;
    for (const txt of items) {
      const li = document.createElement("li");
      li.textContent = txt;
      listEl.appendChild(li);
    }
  }
  if (elements["signal-detail"]) {
    const waitingForSetup = monitoring && !sigActive && !sigExitAlert && !reportedSignal;
    if (elements["signal-why-section"]) {
      elements["signal-why-section"].hidden = !waitingForSetup;
    }
    if (elements["signal-why-detail"] && waitingForSetup) {
      elements["signal-why-detail"].textContent = describeSetupWhy(state.smc);
    }
    if (elements["signal-detail-label"]) {
      elements["signal-detail-label"].textContent = sigActive
        ? "WHY THIS SETUP"
        : monitoring && !sigExitAlert && !reportedSignal
          ? "WHAT I'M WAITING FOR"
          : "SETUP STATUS";
    }
    if (sigActive) {
      elements["signal-detail"].textContent = sig.reasoning || state.lastReason || "Multi-factor technical setup confirmed.";
    } else if (sigExitAlert) {
      elements["signal-detail"].textContent = `QUIT TRADE — ${sig.exitReason || sig.closedReason || "Abnormal behaviour detected against the active signal."}`;
    } else if (reportedSignal && reportedSignal.closedReason) {
      elements["signal-detail"].textContent = `${reportedSignal.status.replaceAll("_", " ")}: ${reportedSignal.closedReason}`;
    } else if (monitoring) {
      elements["signal-detail"].textContent = describeWaitForSetup(state.smc, state.instrumentProfile);
    } else {
      elements["signal-detail"].textContent = "WAIT — No high-quality setup currently. Share a TradingView tab to begin analysis.";
    }
  }
  if (elements["signal-invalidation"]) {
    elements["signal-invalidation"].hidden = !sig;
    elements["signal-invalidation"].textContent = sig
      ? `Invalidation: ${sig.invalidationCondition || "Setup invalid if price breaches the structural Stop Loss."}`
      : "";
  }

  if (elements["ai-message"]) {
    elements["ai-message"].textContent = monitoring && !connected
      ? "Gemini is reconnecting. Your TradingView tab remains shared."
      : (state.aiMessage || "Share your TradingView tab and I will read the active symbol, timeframe, technical indicators, and market structure.");
  }

  const technical = state.technicalSnapshot;
  const mtf = state.multiTimeframe;
  const localAvailable = Boolean(technical?.available && technical.indicatorSource === "local_ohlcv");
  if (elements["context-freshness-chip"]) {
    const updatedMs = state.contextUpdatedAt || state.lastFrameAt || null;
    if (!monitoring) {
      elements["context-freshness-chip"].textContent = "WAITING";
    } else if (updatedMs) {
      const ageMs = Date.now() - updatedMs;
      const staleLimitMs = Math.max(15_000, (state.smcConfig?.analysisIntervalMs || 30_000) * 2);
      const timeTxt = formatQuoteTime(updatedMs);
      elements["context-freshness-chip"].textContent = ageMs > staleLimitMs
        ? `STALE · ${timeTxt}`
        : `LIVE · ${timeTxt}`;
    } else {
      elements["context-freshness-chip"].textContent = "SYNCING";
    }
  }
  if (elements["market-bias"]) elements["market-bias"].textContent = trendLabel;
  if (elements["market-pattern"]) {
    const pattern = String(state.observedPattern || "NONE").trim();
    const patternBias = String(state.patternBias || "UNKNOWN").replaceAll("_", " ");
    elements["market-pattern"].textContent = pattern && pattern.toUpperCase() !== "NONE"
      ? `${pattern}${patternBias !== "UNKNOWN" ? ` · ${patternBias}` : ""}`
      : (monitoring ? "No confirmed pattern" : "Waiting for chart");
  }
  if (elements["market-structure-summary"]) {
    const structure = technical?.structure && technical.structure !== "UNAVAILABLE"
      ? technical.structure
      : state.marketStructure;
    elements["market-structure-summary"].textContent = structure || (monitoring ? "Reading chart" : "Awaiting chart");
  }
  if (elements["market-momentum"]) {
    const rsi = Number(technical?.indicators?.rsi14);
    elements["market-momentum"].textContent = localAvailable && Number.isFinite(rsi)
      ? `RSI ${rsi.toFixed(1)} · local OHLCV`
      : state.indicatorConfirmation && state.indicatorConfirmation !== "NONE"
        ? state.indicatorConfirmation.replaceAll("_", " ")
        : "Unavailable";
  }
  if (elements["market-volume"]) {
    const volumeState = localAvailable ? technical.indicators?.volumeConfirmation : state.volumeConfirmation;
    elements["market-volume"].textContent = volumeState && volumeState !== "UNAVAILABLE"
      ? `${volumeState.replaceAll("_", " ")}${localAvailable ? " · local OHLCV" : ""}`
      : "Unavailable";
  }
  if (elements["market-htf"]) {
    const biasTf = tradingMode === "SCALPING" ? "1h" : "4h";
    const fallbackSetupTf = tradingMode === "SCALPING" ? "15m" : "1h";
    const htf = mtf?.analyses?.[biasTf]?.available ? mtf.analyses[biasTf] : (mtf?.analyses?.[fallbackSetupTf] || null);
    const labelTf = mtf?.analyses?.[biasTf]?.available ? biasTf : fallbackSetupTf;
    elements["market-htf"].textContent = htf?.available
      ? `${labelTf} ${String(htf.bias || htf.structureBias || "NEUTRAL").replace("CONFIRMED_", "")}`
      : `${biasTf} unavailable`;
  }
  if (elements["market-quality"]) {
    elements["market-quality"].textContent = sig
      ? `${sig.confidencePercent || "—"}% · ${sig.riskRewardText || "R:R unavailable"}`
      : "WAIT · no qualified setup";
  }

  const setList = (element, items, emptyText) => {
    if (!element || typeof document === "undefined" || typeof document.createElement !== "function") return;
    while (element.firstChild) element.removeChild(element.firstChild);
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "list-empty";
      empty.textContent = emptyText;
      element.appendChild(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "analysis-factor" + (item.kind ? ` ${item.kind}` : "");
      row.setAttribute("role", "listitem");
      const label = document.createElement("span");
      label.textContent = item.label;
      const value = document.createElement("strong");
      value.textContent = item.value;
      row.appendChild(label);
      row.appendChild(value);
      element.appendChild(row);
    }
  };

  if (elements["mtf-alignment"]) {
    const alignment = state.multiTimeframeEnabled === false ? "DISABLED" : mtf?.combination?.alignment || "WAITING";
    elements["mtf-alignment"].textContent = alignment;
    elements["mtf-alignment"].className = "section-state " + alignment.toLowerCase();
  }
  const coverage = Array.isArray(mtf?.coverage) ? mtf.coverage : [];
  const preferredTf = tradingMode === "SCALPING" ? ["1h", "15m", "5m"] : ["4h", "1h", "15m", "5m"];
  const orderedCoverage = [...coverage].sort((a, b) => {
    const ai = preferredTf.indexOf(a.timeframe);
    const bi = preferredTf.indexOf(b.timeframe);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  }).slice(0, 5);
  setList(elements["mtf-grid"], orderedCoverage.map((item) => ({
    label: item.timeframe,
    value: item.status === "ANALYZED"
      ? `${String(item.bias || "NEUTRAL").replace("CONFIRMED_", "")} · ${item.barCount || 0} bars`
      : item.status === "NOT_REQUESTED" ? "Not requested" : "Unavailable"
  })), state.multiTimeframeEnabled === false ? "Multi-timeframe analysis is disabled." : "Waiting for captured timeframe data.");
  if (elements["mtf-grid"] && state.multiTimeframeEnabled === false) {
    const row = elements["mtf-grid"].firstElementChild;
    if (row) row.classList.add("muted");
  }

  const technicalEvidence = localAvailable
    ? [...(technical.supporting || []).map((text) => ({ label: "Supports", value: text, kind: "positive" })),
       ...(technical.contradicting || []).map((text) => ({ label: "Conflicts", value: text, kind: "negative" }))]
    : [];
  const signalEvidence = (sig?.confirmingFactors || []).map((text) => ({ label: "Confirmed", value: text, kind: "positive" }));
  const evidence = (signalEvidence.length ? signalEvidence : technicalEvidence).slice(0, 6);
  setList(elements["confluence-grid"], evidence, localAvailable ? "No directional technical factors confirmed." : "Chart-grounded factor analysis is waiting for candle data.");

  if (elements["mtf-summary"]) elements["mtf-summary"].hidden = true;

  const hasChartStudies = (Array.isArray(state.visibleIndicators) && state.visibleIndicators.length > 0)
    || !isNoChartIndicatorText(state.indicatorsObserved);
  const localIndSummary = localAvailable ? formatLocalIndicatorSummary(technical) : "";

  if (elements["indicator-status-badge"]) {
    let conf = state.indicatorConfirmation || (state.indicatorLoadState === "LOADING" ? "LOADING" : "NONE");
    if (!hasChartStudies && (conf === "NONE" || conf === "IDLE") && localAvailable) {
      conf = technical.bias && technical.bias !== "UNAVAILABLE" ? technical.bias : "NEUTRAL";
    }
    const confMap = {
      CONFIRMED_BUY: { icon: "trending-up", text: "CONFIRMED BUY" },
      CONFIRMED_SELL: { icon: "trending-down", text: "CONFIRMED SELL" },
      DIVERGENT: { icon: "alert-triangle", text: "DIVERGENT" },
      NEUTRAL: { icon: "minus-circle", text: "NEUTRAL" },
      LOADING: { icon: "clock", text: "LOADING" },
      NONE: { icon: "bar-chart-2", text: "PURE PRICE ACTION" }
    };
    const item = confMap[conf] || { icon: "bar-chart-2", text: conf };
    setHtmlWithIcon(elements["indicator-status-badge"], item.icon, item.text);
    const cssSuffix = conf === "CONFIRMED_BUY" ? "confirmed_up" : conf === "CONFIRMED_SELL" ? "confirmed_down" : conf.toLowerCase();
    elements["indicator-status-badge"].className = "indicator-status-badge " + cssSuffix;
  }

  if (elements["indicator-detail"]) {
    const domInd = Array.isArray(state.visibleIndicators) && state.visibleIndicators.length
      ? state.visibleIndicators.join(" | ")
      : "";
    const cleanStateDetail = isNoChartIndicatorText(state.indicatorDetails) ? "" : String(state.indicatorDetails || "").trim();
    const cleanObserved = isNoChartIndicatorText(state.indicatorsObserved) ? "" : String(state.indicatorsObserved || "").trim();
    let detail = "";
    if (hasChartStudies) {
      detail = cleanStateDetail || cleanObserved || domInd;
      if (localIndSummary && !detail.includes("Local OHLCV")) {
        detail = detail ? `${detail} | ${localIndSummary}` : localIndSummary;
      }
    } else if (localIndSummary) {
      detail = cleanStateDetail && !cleanStateDetail.startsWith("Local OHLCV")
        ? `${localIndSummary} — ${cleanStateDetail}`
        : (cleanStateDetail || localIndSummary);
    } else {
      detail = cleanStateDetail || cleanObserved || domInd;
    }
    elements["indicator-detail"].textContent = detail
      || (monitoring ? "Computing local OHLCV indicators (EMA, RSI, MACD, ATR, VWAP, BB) and reading visible chart studies…" : "Share a TradingView tab to compute local OHLCV & chart indicators.");
  }

  if (elements["smc-box"]) {
    const smc = state.smc || null;
    const ob = state.orderBlock || "NONE";
    const liq = state.liquidityState || "NONE";
    const sd = state.supplyDemandZone || "NONE";
    const stage = smc?.setupStage || "WATCHING";
    const lastEvt = smc?.lastMss || smc?.lastChoch || smc?.lastBos || null;
    const lastSweep = smc?.lastSweep || null;
    const activeDz = smc?.activeDemandZones?.at(-1) || null;
    const activeSz = smc?.activeSupplyZones?.at(-1) || null;

    if (elements["smc-status-badge"]) {
      let badgeIcon = "layers", badgeText = stage.replaceAll("_", " "), badgeClass = "neutral";
      if (smc?.marketDirection?.includes("BULLISH") || ob === "BULLISH_OB" || liq === "SSL_SWEPT" || sd === "DEMAND_ZONE") {
        badgeIcon = "trending-up";
        badgeText = smc?.marketDirection ? smc.marketDirection.replaceAll("_", " ") : (ob === "BULLISH_OB" ? "BULLISH OB" : liq === "SSL_SWEPT" ? "SSL SWEPT" : "DEMAND ZONE");
        badgeClass = "bullish_ob";
      } else if (smc?.marketDirection?.includes("BEARISH") || ob === "BEARISH_OB" || liq === "BSL_SWEPT" || sd === "SUPPLY_ZONE") {
        badgeIcon = "trending-down";
        badgeText = smc?.marketDirection ? smc.marketDirection.replaceAll("_", " ") : (ob === "BEARISH_OB" ? "BEARISH OB" : liq === "BSL_SWEPT" ? "BSL SWEPT" : "SUPPLY ZONE");
        badgeClass = "bearish_ob";
      } else if (liq === "BUILDING") {
        badgeIcon = "clock";
        badgeText = "BUILDING LIQ";
        badgeClass = "building";
      }
      setHtmlWithIcon(elements["smc-status-badge"], badgeIcon, badgeText);
      elements["smc-status-badge"].className = "smc-status-badge " + badgeClass;
    }
    if (elements["smc-setup-stage"]) {
      elements["smc-setup-stage"].textContent = stage.replaceAll("_", " ");
    }
    if (elements["smc-bos-choch"]) {
      elements["smc-bos-choch"].textContent = lastEvt
        ? `${lastEvt.direction} ${lastEvt.type} @ ${formatPrice(lastEvt.price, profile)}`
        : "NONE";
      elements["smc-bos-choch"].className = "smc-item-value" + (lastEvt?.direction === "BULLISH" ? " bullish" : lastEvt?.direction === "BEARISH" ? " bearish" : "");
    }
    if (elements["smc-last-sweep"]) {
      elements["smc-last-sweep"].textContent = lastSweep
        ? `${lastSweep.poolType} @ ${formatPrice(lastSweep.level, profile)}`
        : "NONE";
      elements["smc-last-sweep"].className = "smc-item-value" + (lastSweep?.type === "BULLISH_SWEEP" ? " bullish" : lastSweep?.type === "BEARISH_SWEEP" ? " bearish" : "");
    }
    if (elements["smc-order-block"]) {
      const obText = ob !== "NONE"
        ? (ob.replace("_", " ") + (state.orderBlockZone ? ` (${state.orderBlockZone})` : ""))
        : (activeDz ? `BULL OB (${formatPrice(activeDz.lower, profile)}-${formatPrice(activeDz.upper, profile)})` : activeSz ? `BEAR OB (${formatPrice(activeSz.lower, profile)}-${formatPrice(activeSz.upper, profile)})` : "NONE");
      elements["smc-order-block"].textContent = obText;
      elements["smc-order-block"].className = "smc-item-value" + (ob === "BULLISH_OB" || (ob === "NONE" && activeDz) ? " bullish" : ob === "BEARISH_OB" || (ob === "NONE" && activeSz) ? " bearish" : "");
    }
    if (elements["smc-liquidity"]) {
      const bsl = smc?.liquidity?.bslLevels?.[0]?.price;
      const ssl = smc?.liquidity?.sslLevels?.[0]?.price;
      const liqParts = [];
      if (bsl) liqParts.push(`BSL ${formatPrice(bsl, profile)}`);
      if (ssl) liqParts.push(`SSL ${formatPrice(ssl, profile)}`);
      elements["smc-liquidity"].textContent = liqParts.length ? liqParts.join(" / ") : (liq === "NONE" ? "NONE" : liq.replace("_", " "));
      elements["smc-liquidity"].className = "smc-item-value" + (liq === "SSL_SWEPT" ? " bullish" : liq === "BSL_SWEPT" ? " bearish" : liq === "BUILDING" ? " warning" : "");
    }
    if (elements["smc-zone"]) {
      const zoneSummary = [];
      if (activeDz) zoneSummary.push(`Dem ${formatPrice(activeDz.lower, profile)}-${formatPrice(activeDz.upper, profile)} [${activeDz.status}]`);
      if (activeSz) zoneSummary.push(`Sup ${formatPrice(activeSz.lower, profile)}-${formatPrice(activeSz.upper, profile)} [${activeSz.status}]`);
      elements["smc-zone"].textContent = zoneSummary.length ? zoneSummary.join(" | ") : (sd === "NONE" ? "NONE" : sd.replace("_", " "));
      elements["smc-zone"].className = "smc-item-value" + (sd === "DEMAND_ZONE" || activeDz ? " bullish" : sd === "SUPPLY_ZONE" || activeSz ? " bearish" : "");
    }
    if (elements["smc-checklist"] && typeof document?.createElement === "function") {
      const clEl = elements["smc-checklist"];
      while (clEl.firstChild) clEl.removeChild(clEl.firstChild);
      const activeChecks = smc?.marketDirection?.includes("BEARISH") ? smc?.sellChecklist : smc?.buyChecklist;
      if (activeChecks) {
        const items = [
          ["Sweep", activeChecks.liquiditySweep],
          ["BOS/CHoCH", activeChecks.structureShift],
          ["Displacement", activeChecks.displacement],
          ["Zone", activeChecks.validZone],
          ["Retest", activeChecks.zoneRetest],
          ["Confirm", activeChecks.entryConfirmation]
        ];
        for (const [lbl, met] of items) {
          const pill = document.createElement("span");
          pill.className = "smc-check-pill" + (met ? " met" : "");
          pill.textContent = (met ? "[OK] " : "") + lbl;
          clEl.appendChild(pill);
        }
      }
    }
    if (elements["smc-zones-detail"] && typeof document?.createElement === "function") {
      const zdEl = elements["smc-zones-detail"];
      while (zdEl.firstChild) zdEl.removeChild(zdEl.firstChild);
      const lines = [];
      if (smc?.liquidity?.pdh || smc?.liquidity?.pdl) {
        lines.push(`PDH: ${smc.liquidity.pdh ? formatPrice(smc.liquidity.pdh, profile) : "—"} | PDL: ${smc.liquidity.pdl ? formatPrice(smc.liquidity.pdl, profile) : "—"}`);
      }
      if (smc?.liquidity?.equalHighs?.length) {
        lines.push(`EQH: ${smc.liquidity.equalHighs.map((e) => formatPrice(e.price, profile)).join(", ")}`);
      }
      if (smc?.liquidity?.equalLows?.length) {
        lines.push(`EQL: ${smc.liquidity.equalLows.map((e) => formatPrice(e.price, profile)).join(", ")}`);
      }
      zdEl.hidden = lines.length === 0;
      for (const l of lines) {
        const row = document.createElement("span");
        row.textContent = l;
        zdEl.appendChild(row);
      }
    }
    if (elements["smc-detail"]) {
      const counts = smc?.structureCounts;
      const countTxt = counts ? `HH:${counts.hh} HL:${counts.hl} LH:${counts.lh} LL:${counts.ll}` : "";
      elements["smc-detail"].textContent = state.smcConfluence || countTxt || state.marketStructure ||
        (monitoring ? "Scanning chart structure, Liquidity Pools, Sweeps, and Supply/Demand zones…" : "Share a TradingView tab to detect structure & key levels.");
    }
  }

  renderNewsSection(monitoring);
  renderRiskManagement();

  if (elements["thought-content"]) {
    elements["thought-content"].textContent = removeRepeatedThought(state.thoughtProcess)
      || (monitoring ? "Analyzing TradingView chart structure and indicators…" : "Share your TradingView tab to see live AI reasoning.");
  }

  if (elements.health) {
    elements.health.textContent = state.lastReason || (monitoring ? "Waiting for a fresh TradingView chart observation." : "");
  }
  if (elements.freshness) {
    elements.freshness.textContent = state.lastFrameAt
      ? "Last analyzed frame: " + timeLabel(state.lastFrameAt) + " (" + Math.max(0, Math.floor((now - state.lastFrameAt) / 1000)) + "s ago)"
      : "Last analyzed frame: —";
  }

}

const reqAnim = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame : null;
const cancelAnim = typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function" ? window.cancelAnimationFrame : null;
let captureLoopId = null;

function startCaptureLoop() {
  if (captureLoopId || !reqAnim) return;
  function loop() {
    if (capture && capture.sessionId && !capture.sending && Date.now() - (capture.lastSentTime || 0) >= 2_000) {
      void sendFrame(capture);
    }
    if (capture && reqAnim) captureLoopId = reqAnim(loop);
    else captureLoopId = null;
  }
  captureLoopId = reqAnim(loop);
}

function stopCaptureLoop() {
  if (captureLoopId && cancelAnim) {
    cancelAnim(captureLoopId);
    captureLoopId = null;
  }
}

// Event bindings
const toggleSettings = () => {
  settingsOpen = !settingsOpen;
  if (elements.message) elements.message.textContent = "";
  render();
};
if (elements.settings) elements.settings.addEventListener("click", toggleSettings);
if (elements["settings-done"]) {
  elements["settings-done"].addEventListener("click", () => {
    settingsOpen = false;
    if (elements.message) elements.message.textContent = "";
    render();
  });
}

function applyTheme(selectedTheme) {
  if (selectedTheme !== "dark" && selectedTheme !== "light") return;
  panelTheme = selectedTheme;
  if (typeof document !== "undefined" && document.body) {
    document.body.dataset.theme = panelTheme;
  }
  try { localStorage.setItem("panelTheme", panelTheme); } catch {}
  if (elements["theme-select"]) elements["theme-select"].value = panelTheme;
  if (elements["toggle-theme"]) {
    const nextLabel = panelTheme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    setHtmlWithIcon(elements["toggle-theme"], panelTheme === "dark" ? "sun" : "moon", "");
    elements["toggle-theme"].setAttribute("aria-label", nextLabel);
    elements["toggle-theme"].title = nextLabel;
  }
}
applyTheme(panelTheme);
if (elements["theme-select"]) {
  elements["theme-select"].addEventListener("change", (event) => applyTheme(event.target.value));
}
if (elements["toggle-theme"]) {
  elements["toggle-theme"].addEventListener("click", () => {
    applyTheme(panelTheme === "dark" ? "light" : "dark");
  });
}

let debugOpen = false;
try { debugOpen = localStorage.getItem("debugLogExpanded") === "true"; } catch {}
function setDebugOpen(open) {
  debugOpen = open;
  try { localStorage.setItem("debugLogExpanded", String(open)); } catch {}
  if (elements["debug-log"]) elements["debug-log"].hidden = !open;
  if (elements["debug-section"]) elements["debug-section"].classList.toggle("collapsed", !open);
  if (elements["toggle-debug"]) {
    elements["toggle-debug"].textContent = open ? "Hide" : "Show";
    elements["toggle-debug"].setAttribute("aria-expanded", String(open));
  }
}
setDebugOpen(debugOpen);

let activeWorkspaceTab = "context";
try {
  const savedTab = localStorage.getItem("activeWorkspaceTab");
  if (["context", "sizing", "journal", "logs"].includes(savedTab)) activeWorkspaceTab = savedTab;
} catch {}

function setActiveWorkspaceTab(tabName) {
  if (!["context", "sizing", "journal", "logs"].includes(tabName)) return;
  activeWorkspaceTab = tabName;
  try { localStorage.setItem("activeWorkspaceTab", activeWorkspaceTab); } catch {}
  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    for (const tabBtn of document.querySelectorAll(".workspace-tab")) {
      const isMatch = tabBtn?.dataset?.tab === activeWorkspaceTab;
      tabBtn.classList?.toggle("active", isMatch);
      tabBtn.setAttribute?.("aria-selected", String(isMatch));
    }
    for (const panelEl of document.querySelectorAll(".workspace-panel")) {
      const isMatch = panelEl.id === `tab-panel-${activeWorkspaceTab}`;
      panelEl.hidden = !isMatch;
    }
  }
  if (activeWorkspaceTab === "logs") {
    setDebugOpen(true);
  }
}

if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
  const workspaceTabs = [...document.querySelectorAll(".workspace-tab")];
  for (const tabBtn of workspaceTabs) {
    tabBtn.addEventListener("click", () => {
      const targetTab = tabBtn?.dataset?.tab;
      if (targetTab) setActiveWorkspaceTab(targetTab);
    });
  }
  setActiveWorkspaceTab(activeWorkspaceTab);
}

if (elements["open-risk-settings"]) {
  const panel = elements["risk-settings-panel"];
  const updateRiskSettingsExpanded = () => {
    elements["open-risk-settings"].setAttribute("aria-expanded", String(Boolean(panel?.open)));
  };
  if (typeof panel?.addEventListener === "function") panel.addEventListener("toggle", updateRiskSettingsExpanded);
  elements["open-risk-settings"].addEventListener("click", () => {
    setActiveWorkspaceTab("sizing");
    if (!panel) return;
    panel.open = true;
    updateRiskSettingsExpanded();
    panel.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    elements["account-balance"]?.focus?.();
  });
}
if (elements["reveal-key"]) {
  elements["reveal-key"].addEventListener("click", () => {
    const visible = elements["api-key"].type === "text";
    elements["api-key"].type = visible ? "password" : "text";
    elements["reveal-key"].textContent = visible ? "Show" : "Hide";
    elements["reveal-key"].setAttribute("aria-label", (visible ? "Show" : "Hide") + " entered key");
  });
}
if (elements["save-key"]) {
  elements["save-key"].addEventListener("click", async () => {
    const key = elements["api-key"].value.trim();
    elements["key-message"].textContent = "";
    if (key.length < 12) {
      elements["key-message"].textContent = "Enter a valid Gemini API key before saving.";
      return;
    }
    elements["save-key"].disabled = true;
    try {
      await chrome.storage.local.set({ geminiKey: key });
      elements["api-key"].value = "";
      elements["api-key"].type = "password";
      elements["reveal-key"].textContent = "Show";
      elements["reveal-key"].setAttribute("aria-label", "Show entered key");
      showKeySaved(true);
    } catch (error) {
      elements["key-message"].textContent = error.message;
    } finally {
      elements["save-key"].disabled = false;
    }
  });
}
if (elements["remove-key"]) {
  elements["remove-key"].addEventListener("click", async () => {
    elements["key-message"].textContent = "";
    elements["remove-key"].disabled = true;
    try {
      await chrome.storage.local.remove("geminiKey");
      elements["api-key"].value = "";
      showKeySaved(false);
    } catch (error) {
      elements["key-message"].textContent = error.message;
      elements["remove-key"].disabled = false;
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.geminiKey) {
    showKeySaved(typeof changes.geminiKey.newValue === "string" && changes.geminiKey.newValue.length >= 12);
  }
});

if (elements.share) elements.share.addEventListener("click", shareTab);
if (elements.stop) {
  elements.stop.addEventListener("click", () =>
    perform(async () => {
      stopLocalCapture();
      await command("STOP");
    })
  );
}

let thoughtOpen = false;
if (elements["toggle-thought"]) {
  elements["toggle-thought"].addEventListener("click", (e) => {
    e.stopPropagation();
    thoughtOpen = !thoughtOpen;
    elements["thought-content"].hidden = !thoughtOpen;
    elements["toggle-thought"].textContent = thoughtOpen ? "Hide" : "Show";
    elements["toggle-thought"].setAttribute("aria-expanded", String(thoughtOpen));
  });
}
if (elements["thought-header"]) {
  elements["thought-header"].addEventListener("click", () => {
    thoughtOpen = !thoughtOpen;
    elements["thought-content"].hidden = !thoughtOpen;
    elements["toggle-thought"].textContent = thoughtOpen ? "Hide" : "Show";
    elements["toggle-thought"].setAttribute("aria-expanded", String(thoughtOpen));
  });
}

if (elements["toggle-sound"]) {
  const updateSoundUI = () => {
    setHtmlWithIcon(
      elements["toggle-sound"],
      soundEnabled ? "bell" : "bell-off",
      ""
    );
    const label = soundEnabled ? "Signal sound ON (click to mute)" : "Signal sound muted (click to enable)";
    elements["toggle-sound"].classList.toggle("muted", !soundEnabled);
    elements["toggle-sound"].setAttribute("aria-label", label);
    elements["toggle-sound"].setAttribute("aria-pressed", String(soundEnabled));
    elements["toggle-sound"].title = label;
  };
  updateSoundUI();
  elements["toggle-sound"].addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    try { localStorage.setItem("signalSoundEnabled", String(soundEnabled)); } catch {}
    updateSoundUI();
    if (soundEnabled) playSignalSound("BUY");
  });
}

const updateFpsUI = () => {
  if (elements["toggle-fps"]) setHtmlWithIcon(elements["toggle-fps"], "zap", targetFps + " FPS");
  if (elements["fps-select"]) elements["fps-select"].value = String(targetFps);
};
updateFpsUI();

if (elements["toggle-fps"]) {
  elements["toggle-fps"].addEventListener("click", () => {
    targetFps = targetFps === 1 ? 2 : targetFps === 2 ? 3 : 1;
    try { localStorage.setItem("preferredFps", String(targetFps)); } catch {}
    updateFpsUI();
    if (capture) restartCaptureInterval(capture);
    addDebugLog("info", "Frame rate changed to " + targetFps + " FPS");
  });
}
if (elements["fps-select"]) {
  elements["fps-select"].addEventListener("change", (e) => {
    targetFps = parseInt(e.target.value, 10) || 2;
    try { localStorage.setItem("preferredFps", String(targetFps)); } catch {}
    updateFpsUI();
    if (capture) restartCaptureInterval(capture);
    addDebugLog("info", "Frame rate set to " + targetFps + " FPS");
  });
}

let controlsDrawerOpen = false;
if (elements["toggle-controls-drawer"] && elements["controls-drawer"]) {
  elements["toggle-controls-drawer"].addEventListener("click", () => {
    controlsDrawerOpen = !controlsDrawerOpen;
    elements["controls-drawer"].hidden = !controlsDrawerOpen;
    elements["toggle-controls-drawer"].classList.toggle("active", controlsDrawerOpen);
    elements["toggle-controls-drawer"].setAttribute("aria-expanded", String(controlsDrawerOpen));
  });
}

function hasSwitchMarkup(button) {
  return Boolean(button && typeof button.querySelector === "function" && button.querySelector(".switch-pill"));
}

function updateControlsActiveCount() {
  if (!elements["controls-active-count"]) return;
  const keys = ["continuousAnalysis", "autoReanalysis", "newsContext", "multiTimeframe"];
  let count = aiChartControlEnabled ? 1 : 0;
  for (const key of keys) {
    const enabled = state.phase === "MONITORING"
      ? state[`${key}Enabled`] !== false
      : analysisOptions[key] !== false;
    if (enabled) count += 1;
  }
  elements["controls-active-count"].textContent = `${count}/5`;
}

if (elements["toggle-automation"]) {
  const updateAutoUI = () => {
    const btn = elements["toggle-automation"];
    if (!hasSwitchMarkup(btn)) {
      setHtmlWithIcon(
        btn,
        "sparkles",
        aiChartControlEnabled ? "Auto TF ON" : "Auto TF OFF"
      );
    }
    btn.classList.toggle("active", aiChartControlEnabled);
    btn.setAttribute("aria-pressed", String(aiChartControlEnabled));
    btn.setAttribute("aria-checked", String(aiChartControlEnabled));
    updateControlsActiveCount();
  };
  updateAutoUI();
  elements["toggle-automation"].addEventListener("click", async () => {
    aiChartControlEnabled = !aiChartControlEnabled;
    try { localStorage.setItem("tvAutomationEnabled", String(aiChartControlEnabled)); } catch {}
    updateAutoUI();
    try { await command("SET_AUTOMATION_ENABLED", { enabled: aiChartControlEnabled }); } catch {}
    addDebugLog("info", "Auto Switch TF " + (aiChartControlEnabled ? "enabled" : "disabled"), "sparkles");
    render();
  });
}

const ANALYSIS_OPTION_LABELS = {
  continuousAnalysis: ["Continuous analysis", "toggle-continuous-analysis"],
  autoReanalysis: ["Auto re-analysis", "toggle-auto-reanalysis"],
  newsContext: ["Web research", "toggle-news-context"],
  multiTimeframe: ["Multi-timeframe", "toggle-mtf"]
};

function renderAnalysisControls() {
  for (const [key, [label, id]] of Object.entries(ANALYSIS_OPTION_LABELS)) {
    const button = elements[id];
    if (!button) continue;
    const enabled = state.phase === "MONITORING"
      ? state[`${key}Enabled`] !== false
      : analysisOptions[key] !== false;
    if (!hasSwitchMarkup(button)) {
      button.textContent = `${label} ${enabled ? "ON" : "OFF"}`;
    }
    button.classList.toggle("active", enabled);
    button.setAttribute("aria-pressed", String(enabled));
    button.setAttribute("aria-checked", String(enabled));
  }
  updateControlsActiveCount();
}

function renderTradingModePicker() {
  if (state.tradingMode === "SCALPING" || state.tradingMode === "INTRADAY") {
    tradingMode = state.tradingMode;
  }
  if (elements["trading-mode-select"]) elements["trading-mode-select"].value = tradingMode;
  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    for (const seg of document.querySelectorAll(".mode-segment")) {
      const isMatch = seg?.dataset?.mode === tradingMode;
      seg.classList?.toggle("active", isMatch);
      seg.setAttribute?.("aria-pressed", String(isMatch));
    }
  }
}

for (const [key, [, id]] of Object.entries(ANALYSIS_OPTION_LABELS)) {
  const button = elements[id];
  if (!button) continue;
  button.addEventListener("click", async () => {
    const current = state.phase === "MONITORING"
      ? state[`${key}Enabled`] !== false
      : analysisOptions[key] !== false;
    analysisOptions[key] = !current;
    state[`${key}Enabled`] = !current;
    try { localStorage.setItem("analysisOptions", JSON.stringify(analysisOptions)); } catch {}
    renderAnalysisControls();
    try {
      await command("SET_ANALYSIS_OPTIONS", { options: analysisOptions });
    } catch (error) {
      showError(error);
    }
    render();
  });
}

async function applyTradingMode(nextMode) {
  tradingMode = nextMode === "SCALPING" ? "SCALPING" : "INTRADAY";
  state.tradingMode = tradingMode;
  try { localStorage.setItem("tradingMode", tradingMode); } catch {}
  renderTradingModePicker();
  if (state.phase === "MONITORING") {
    try {
      await command("SET_TRADING_MODE", { mode: tradingMode });
      if (capture) await sendFrame(capture, { force: true });
    } catch (error) {
      showError(error);
    }
  }
  addDebugLog("info", tradingMode === "SCALPING"
    ? "Scalping selected: 1h direction, 15m setup, and 5m entry confirmation (main)."
    : "Intraday selected: 4h context, 1h trend, 15m setup, and 5m entry confirmation.");
  render();
}

if (elements["trading-mode-select"]) {
  elements["trading-mode-select"].value = tradingMode;
  elements["trading-mode-select"].addEventListener("change", (event) => {
    void applyTradingMode(event.target.value);
  });
}
if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
  for (const seg of document.querySelectorAll(".mode-segment")) {
    seg.addEventListener("click", () => {
      const nextMode = seg?.dataset?.mode;
      if (nextMode && nextMode !== tradingMode) {
        void applyTradingMode(nextMode);
      }
    });
  }
}

if (elements["remove-signal"]) {
  elements["remove-signal"].addEventListener("click", async () => {
    state.signal = null;
    state.direction = "WAIT";
    try { await command("CLEAR_SIGNAL"); } catch {}
    addDebugLog("info", "Active signal cleared by user.", "x");
    render();
  });
}

if (elements["refresh-analysis"]) {
  elements["refresh-analysis"].addEventListener("click", async () => {
    if (working) return;
    addDebugLog("info", "Refreshing Chart Context, MTF timeframes & market news…", "refresh-cw");
    try {
      await command("REFRESH_ANALYSIS");
      if (capture) await sendFrame(capture, { force: true });
    } catch (err) {
      showError(err);
    }
    render();
  });
}

// Risk Management input bindings
if (elements["account-currency"]) {
  elements["account-currency"].value = riskConfig.accountCurrency || "INR";
  elements["account-currency"].addEventListener("change", (e) => {
    riskConfig.accountCurrency = e.target.value || "INR";
    saveRiskConfig();
    renderRiskManagement();
  });
}
if (elements["account-balance"]) {
  elements["account-balance"].value = riskConfig.accountBalance ?? "";
  elements["account-balance"].addEventListener("input", (e) => {
    riskConfig.accountBalance = e.target.value;
    saveRiskConfig();
    renderRiskManagement();
  });
}
if (elements["risk-amount"]) {
  elements["risk-amount"].value = String(riskConfig.riskAmount ?? 100);
  elements["risk-amount"].addEventListener("input", (e) => {
    const val = parseFloat(e.target.value);
    if (Number.isFinite(val) && val > 0) {
      riskConfig.riskAmount = val;
      saveRiskConfig();
      renderRiskManagement();
      render();
    }
  });
}
if (elements["risk-percent"]) {
  elements["risk-percent"].value = String(riskConfig.riskPercent ?? 1);
  elements["risk-percent"].addEventListener("input", (e) => {
    const value = parseFloat(e.target.value);
    if (Number.isFinite(value) && value > 0 && value <= 100) {
      riskConfig.riskPercent = value;
      saveRiskConfig();
      renderRiskManagement();
      render();
    }
  });
}
if (elements["conversion-rate"]) {
  elements["conversion-rate"].addEventListener("input", (e) => {
    const profile = activeProfile();
    const quoteCcy = (profile?.quoteCurrency || "").toUpperCase();
    if (!quoteCcy) return;
    const rateKey = `${quoteCcy}_${riskConfig.accountCurrency}`;
    riskConfig.conversionRates[rateKey] = e.target.value;
    saveRiskConfig();
    renderRiskManagement();
  });
}

if (elements["toggle-debug"]) {
  elements["toggle-debug"].addEventListener("click", (e) => {
    e.stopPropagation();
    setDebugOpen(!debugOpen);
  });
}
if (elements["debug-header"]) {
  elements["debug-header"].addEventListener("click", () => setDebugOpen(!debugOpen));
}
if (elements["clear-debug"]) {
  elements["clear-debug"].addEventListener("click", (e) => {
    e.stopPropagation();
    if (elements["debug-log"]) elements["debug-log"].innerHTML = "";
    addDebugLog("info", "Console cleared.");
  });
}

if (elements["clear-history"]) {
  elements["clear-history"].addEventListener("click", () => {
    signalHistory = [];
    saveSignalHistory();
    renderHistoryList();
    addDebugLog("info", "Signal history cleared. Signal journal kept for pattern analysis.");
  });
}
if (elements["analyse-trades"]) {
  elements["analyse-trades"].addEventListener("click", () => {
    const analysis = runPatternAnalysis();
    if (!analysis) return;
    const rateText = analysis.winRate != null ? analysis.winRate + "% win rate" : "no decided trades yet";
    const needText = analysis.hasEnough
      ? analysis.insights.length + " findings"
      : Math.max(0, analysis.minTrades - analysis.settled) + " more trades needed";
    addDebugLog("info", `Pattern analysis: ${analysis.settled} user trades, ${rateText} (${needText}).`, "bar-chart-2");
  });
}

if (elements["stale-threshold-select"]) {
  try {
    const savedStale = localStorage.getItem("staleThresholdSec") || "10";
    elements["stale-threshold-select"].value = savedStale;
    state.staleThresholdMs = parseInt(savedStale, 10) * 1000;
  } catch {}
  elements["stale-threshold-select"].addEventListener("change", () => {
    const val = elements["stale-threshold-select"].value;
    state.staleThresholdMs = parseInt(val, 10) * 1000;
    try { localStorage.setItem("staleThresholdSec", val); } catch {}
    renderLiveFeedCard();
  });
}

async function syncSmcConfigToWorker() {
  saveSmcSettings();
  if (state.phase === "MONITORING") {
    try {
      await command("SET_SMC_CONFIG", { smcConfig: smcSettings });
    } catch {}
  }
}

if (elements["smc-strict-select"]) {
  elements["smc-strict-select"].value = smcSettings.strictSmcOnly !== false ? "strict" : "hybrid";
  elements["smc-strict-select"].addEventListener("change", (e) => {
    smcSettings.strictSmcOnly = e.target.value !== "hybrid";
    smcSettings.signalModeCustomized = true;
    analysisOptions.strictSmc = smcSettings.strictSmcOnly;
    void syncSmcConfigToWorker();
  });
}
if (elements["smc-min-rr-select"]) {
  elements["smc-min-rr-select"].value = String(smcSettings.minRiskReward || 2);
  elements["smc-min-rr-select"].addEventListener("change", (e) => {
    const val = parseFloat(e.target.value);
    if (Number.isFinite(val) && val >= 1.2) {
      smcSettings.minRiskReward = val;
      void syncSmcConfigToWorker();
    }
  });
}
if (elements["smc-interval-select"]) {
  elements["smc-interval-select"].value = String(smcSettings.analysisIntervalMs || 30000);
  elements["smc-interval-select"].addEventListener("change", (e) => {
    const val = parseInt(e.target.value, 10);
    if (Number.isFinite(val) && val >= 500) {
      smcSettings.analysisIntervalMs = val;
      smcSettings.userCustomizedInterval = true;
      void syncSmcConfigToWorker();
    }
  });
}
if (elements["smc-candle-mode-select"]) {
  elements["smc-candle-mode-select"].value = smcSettings.provisionalLiveCandle ? "provisional" : "closed";
  elements["smc-candle-mode-select"].addEventListener("change", (e) => {
    smcSettings.provisionalLiveCandle = e.target.value === "provisional";
    smcSettings.useClosedCandles = !smcSettings.provisionalLiveCandle;
    void syncSmcConfigToWorker();
    render();
  });
}
if (elements["smc-session-select"]) {
  elements["smc-session-select"].value = smcSettings.sessionFilter || "ALL";
  elements["smc-session-select"].addEventListener("change", (e) => {
    smcSettings.sessionFilter = e.target.value || "ALL";
    void syncSmcConfigToWorker();
  });
}
if (elements["smc-timeframes-input"]) {
  elements["smc-timeframes-input"].value = (smcSettings.timeframes || ["1D", "4h", "1h", "15m", "5m", "1m"]).join(", ");
  elements["smc-timeframes-input"].addEventListener("change", (e) => {
    const tfs = String(e.target.value || "")
      .split(",")
      .map((s) => normalizeTimeframe(s.trim(), { tradingViewContext: true }))
      .filter((tf) => tf !== "UNKNOWN" && tf !== "OTHER");
    if (tfs.length > 0) {
      smcSettings.timeframes = Array.from(new Set(tfs));
      void syncSmcConfigToWorker();
    }
  });
}
if (elements["smc-overlay-toggle"]) {
  elements["smc-overlay-toggle"].checked = smcSettings.chartOverlayEnabled !== false;
  elements["smc-overlay-toggle"].addEventListener("change", (e) => {
    smcSettings.chartOverlayEnabled = Boolean(e.target.checked);
    void syncSmcConfigToWorker();
  });
}
if (elements["smc-countertrend-toggle"]) {
  elements["smc-countertrend-toggle"].checked = smcSettings.allowCountertrend === true;
  elements["smc-countertrend-toggle"].addEventListener("change", (e) => {
    smcSettings.allowCountertrend = Boolean(e.target.checked);
    void syncSmcConfigToWorker();
  });
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("tvcc:status", (event) => {
    if (event?.detail && typeof event.detail === "object") {
      updateState(event.detail);
    }
  });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.target === "panel" && message.type === "STATUS") {
    updateState(message.status);
  }
  if (message?.target === "panel" && message.type === "SYNC_OVERLAY_SETTING") {
    const enabled = Boolean(message.chartOverlayEnabled);
    smcSettings.chartOverlayEnabled = enabled;
    if (elements["smc-overlay-toggle"]) elements["smc-overlay-toggle"].checked = enabled;
    try { localStorage.setItem("tvSmcSettings", JSON.stringify(smcSettings)); } catch {}
    addDebugLog("info", enabled ? "SMC chart stats overlay shown." : "SMC chart stats overlay hidden from popup.");
  }
  if (message?.type === "TV_AUTOMATION_PROGRESS") {
    const st = String(message.status || "RUNNING").toUpperCase();
    const prevLog = Array.isArray(state.automationStatus?.actionLog) ? state.automationStatus.actionLog.slice() : [];
    if (Array.isArray(message.actionLog)) {
      prevLog.splice(0, prevLog.length, ...message.actionLog.slice(-20));
    } else if (message.actionEntry) {
      prevLog.push(message.actionEntry);
    }
    state.automationStatus = {
      status: st === "COMPLETED" ? "VERIFIED" : st,
      totalSteps: message.totalSteps || 1,
      completedSteps: (message.stepIndex || 0) + (st === "COMPLETED" ? 1 : 0),
      currentAction: message.stepType || "",
      actionLog: prevLog.slice(-20),
      summary: message.actionEntry?.actionName
        ? `${message.actionEntry.actionName}: ${message.actionEntry.verificationStatus || message.actionEntry.executionStatus || st}`
        : (st === "COMPLETED"
            ? `Verified ${message.totalSteps || 1} chart step(s).`
            : `Step ${(message.stepIndex || 0) + 1}/${message.totalSteps || 1}: ${message.stepType || "ACTION"}…`),
      updatedAt: Date.now()
    };
    if (message.latestState?.candleSeries) {
      if (!state.candleStore) state.candleStore = new CandleSeriesStore({ maxCandles: MAX_CANDLES_PER_SERIES });
      state.candleStore.ingestSeries(message.latestState.candleSeries);
      state.candles = state.candleStore.getCandles(state.observedInstrument, state.observedTimeframe, state.observedExchange);
      state.candleMeta = state.candleStore.getMeta(state.observedInstrument, state.observedTimeframe, state.observedExchange);
    }
    render();
  }
  if (message?.type === "LIVE_CHART_UPDATE" || message?.type === "LIVE_QUOTE_UPDATE") {
    if (state.phase !== "MONITORING") return;
    let changed = false;
    const now = Date.now();
    if (message.activeInstrument && typeof message.activeInstrument === "string") {
      const newInst = message.activeInstrument.trim();
      if (newInst && newInst !== "UNKNOWN") {
        const parts = parseSymbolParts(newInst);
        const cleanTicker = parts.ticker || newInst;
        const cleanExchange = (message.activeExchange || parts.exchange || "").trim().toUpperCase();
        const prevFull = state.observedExchange && state.observedInstrument !== "UNKNOWN"
          ? `${state.observedExchange}:${state.observedInstrument}`
          : state.observedInstrument;
        const nextFull = cleanExchange ? `${cleanExchange}:${cleanTicker}` : cleanTicker;
        const nextCanon = canonicalMarketKey(cleanTicker, cleanExchange);
        const isPairChanged = Boolean(
          state.observedInstrument &&
          state.observedInstrument !== "UNKNOWN" &&
          !matchInstrument(prevFull, nextFull)
        );
        if (isPairChanged) {
          state.observedInstrument = cleanTicker;
          state.observedExchange = cleanExchange;
          state.verifiedTvExchange = cleanExchange;
          state.lastPrice = null;
          state.lastPriceInstrument = null;
          state.lastPriceUpdatedAt = 0;
          state.signal = null;
          state.direction = "WAIT";
          changed = true;
          if (nextCanon && nextCanon !== lastLoggedMarketKey) {
            lastLoggedMarketKey = nextCanon;
            addDebugLog("info", "TradingView market changed -> " + nextFull, "arrow-right");
          }
        } else {
          if (!state.observedInstrument || state.observedInstrument === "UNKNOWN") {
            state.observedInstrument = cleanTicker;
            if (cleanExchange) {
              state.observedExchange = cleanExchange;
              state.verifiedTvExchange = cleanExchange;
            }
            if (nextCanon) lastLoggedMarketKey = nextCanon;
            changed = true;
          } else if (cleanExchange && cleanExchange !== state.observedExchange) {
            state.observedExchange = cleanExchange;
            state.verifiedTvExchange = cleanExchange;
            if (nextCanon) lastLoggedMarketKey = nextCanon;
            changed = true;
          }
        }
      }
    }
    if (message.activeExchange && typeof message.activeExchange === "string") {
      const cleanEx = message.activeExchange.trim().toUpperCase();
      if (cleanEx) {
        state.verifiedTvExchange = cleanEx;
        if (cleanEx !== state.observedExchange) {
          state.observedExchange = cleanEx;
          const canon = canonicalMarketKey(state.observedInstrument, cleanEx);
          if (canon) lastLoggedMarketKey = canon;
          changed = true;
        }
      }
    }
    if (Array.isArray(message.quotes)) {
      const currentFull = state.observedExchange && state.observedInstrument !== "UNKNOWN"
        ? `${state.observedExchange}:${state.observedInstrument}`
        : state.observedInstrument;
      for (const q of message.quotes) {
        if (!q || !q.instrument) continue;
        recordTick(q);
        const existing = state.quoteFeed.get(q.instrument);
        const qTime = q.timestampMs || (q.timestamp < 1e11 ? q.timestamp * 1000 : q.timestamp);
        const existTime = existing ? (existing.timestampMs || (existing.timestamp < 1e11 ? existing.timestamp * 1000 : existing.timestamp)) : 0;
        if (existing && qTime < existTime) continue;
        state.quoteFeed.set(q.instrument, q);
        changed = true;
        if (currentFull && currentFull !== "UNKNOWN" && matchInstrument(currentFull, q.instrument)) {
          state.lastPrice = q.price;
          state.lastPriceInstrument = q.instrument;
          state.lastPriceUpdatedAt = q.receivedAt || now;
        }
      }
    }
    if (message.activeTimeframe && typeof message.activeTimeframe === "string") {
      const normTf = normalizeTimeframe(message.activeTimeframe, { tradingViewContext: true });
      if (normTf !== "UNKNOWN") {
        // Always record the raw chart timeframe as verifiedTvTimeframe.
        state.verifiedTvTimeframe = normTf;
        const modeCfg = getTradingModeTimeframes(state.tradingMode);
        // Adopt the chart timeframe as observedTimeframe only when (a) no lock is
        // in effect yet (observedTimeframe is UNKNOWN, e.g. initial setup) or
        // (b) the chart timeframe matches the mode's primary (e.g. 5m for Intraday).
        // For non-primary chart timeframes (e.g. 30m) after a STATUS-based lock,
        // observedTimeframe is left for the STATUS/updateState flow (offscreen.js)
        // to manage with mode-primary locking. This prevents rapid 5m <-> 30m UI
        // flickering caused by LIVE_CHART_UPDATE and STATUS racing against each
        // other on observedTimeframe.
        if ((state.observedTimeframe === "UNKNOWN" || normTf === modeCfg.primary) &&
            normTf !== state.observedTimeframe) {
          state.observedTimeframe = normTf;
          changed = true;
        }
      }
    }
    if (Array.isArray(message.visibleIndicators)) {
      state.visibleIndicators = message.visibleIndicators;
    }
    if (Array.isArray(message.indicatorStates) && message.indicatorStates.length > 0) {
      const anyLoaded = message.indicatorStates.some((st) => st.status === "LOADED");
      const anyLoading = message.indicatorStates.some((st) => st.status === "LOADING");
      state.detectedIndicators = message.indicatorStates.map((st) => st.name);
      if (!anyLoaded && anyLoading) {
        state.indicatorLoadState = "LOADING";
        state.indicatorConfirmation = "LOADING";
        changed = true;
      }
    }
    if (!state.candleStore) {
      state.candleStore = new CandleSeriesStore({ maxCandles: MAX_CANDLES_PER_SERIES });
    }
    state.candleStore.setContext({
      symbol: state.observedInstrument,
      exchange: state.observedExchange,
      timeframe: state.observedTimeframe
    });
    if (message.candleSeries && typeof message.candleSeries === "object" && Array.isArray(message.candleSeries.candles)) {
      const ingestRes = state.candleStore.ingestSeries(message.candleSeries);
      if (ingestRes.stored) {
        if (message.candleSeries.mode === "snapshot" && ingestRes.count > 1 && lastLoggedCandleSnapshotKey !== `${ingestRes.key}:${ingestRes.count}`) {
          lastLoggedCandleSnapshotKey = `${ingestRes.key}:${ingestRes.count}`;
          addDebugLog(
            "info",
            `Captured ${ingestRes.count} OHLCV candles (${message.candleSeries.symbol || state.observedInstrument} ${message.candleSeries.timeframe || state.observedTimeframe})`,
            "bar-chart-2"
          );
        }
        changed = true;
      }
    }
    if (state.observedInstrument && state.observedInstrument !== "UNKNOWN") {
      state.candles = state.candleStore.getCandles(state.observedInstrument, state.observedTimeframe, state.observedExchange);
      state.candleMeta = state.candleStore.getMeta(state.observedInstrument, state.observedTimeframe, state.observedExchange);
    }
    if (changed) render();
  }
});

export function getActiveCandles() {
  if (!state.candleStore || !state.observedInstrument || state.observedInstrument === "UNKNOWN") {
    return Array.isArray(state.candles) ? state.candles.slice() : [];
  }
  return state.candleStore.getCandles(state.observedInstrument, state.observedTimeframe, state.observedExchange);
}

export async function executeChartAutomation(steps, { continueOnError = false } = {}) {
  return command("EXECUTE_TV_AUTOMATION", { steps, continueOnError });
}

window.addEventListener("pagehide", () => {
  closed = true;
  stopLocalCapture();
  void chrome.runtime.sendMessage({ target: "worker", type: "STOP" }).catch(() => {});
});

async function refreshStatus() {
  if (statusLoading || working) return;
  statusLoading = true;
  try {
    await command("GET_STATUS");
    statusFailures = 0;
  } catch {
    statusFailures++;
    if (statusFailures >= 3 && elements.message) {
      elements.message.textContent = "The capture service is not responding. Reload the extension and try Share tab again.";
    }
  } finally {
    statusLoading = false;
  }
}

renderHistoryList();
renderRiskManagement();
addDebugLog("info", "TradingView Chart Companion initialized. Ready to share tab.");
setInterval(() => { void refreshStatus(); }, 30_000);
function cleanupVisualHUD() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  // Hide any visual AI/HUD elements that may be on screen
  const hudElements = document.querySelectorAll(
    '[id^="tv-ai-"], [class*="tv-ai-"], [class*="ai-cursor"], [class*="ai-highlight"]'
  );
  hudElements.forEach((el) => {
    try { el.remove(); } catch (_) {}
  });
  // Remove any remaining ripple elements
  const ripples = document.querySelectorAll('.tv-ai-click-ripple');
  ripples.forEach((el) => {
    try { el.remove(); } catch (_) {}
  });
}
void initializeKey();
void refreshStatus();
cleanupVisualHUD();
