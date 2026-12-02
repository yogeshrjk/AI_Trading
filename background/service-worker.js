import { validateAutomationSequence } from "../shared/tv-automation-plan.mjs";

const PANEL_URL = chrome.runtime.getURL("sidepanel/panel.html");
const OFFSCREEN_URL = chrome.runtime.getURL("offscreen/offscreen.html");
const IDLE_STATUS = {
  monitoring: "STOPPED",
  connection: "DISCONNECTED",
  phase: "IDLE",
  instruction: "Press Share tab, choose Chrome Tab, then select your TradingView tab.",
  direction: "WAIT"
};
let generation = 0;
let starting = false;
let creatingOffscreen = null;

const TRADINGVIEW_MATCH_PATTERNS = [
  "*://*.tradingview.com/*",
  "http://localhost/*",
  "http://127.0.0.1/*"
];

async function ensureTradingViewScriptsInjected() {
  if (!chrome.scripting || !chrome.tabs) return;
  try {
    const tabs = await chrome.tabs.query({ url: TRADINGVIEW_MATCH_PATTERNS });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content/page-hook.js"],
        world: "MAIN"
      }).catch(() => {});
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content/content-relay.js", "content/tv-automation.js"],
        world: "ISOLATED"
      }).catch(() => {});
    }
  } catch (_) {}
}

let lastSnapshotSyncAt = 0;

async function requestTradingViewSnapshots(force = false) {
  if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) return;
  const now = Date.now();
  if (!force && now - lastSnapshotSyncAt < 30_000) return;
  lastSnapshotSyncAt = now;
  try {
    const tabs = await chrome.tabs.query({ url: TRADINGVIEW_MATCH_PATTERNS });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.tabs.sendMessage(tab.id, { type: "REQUEST_TV_SNAPSHOT" }).catch(() => {});
    }
  } catch (_) {}
}

async function cancelTvAutomation() {
  if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) return;
  try {
    const tabs = await chrome.tabs.query({ url: TRADINGVIEW_MATCH_PATTERNS });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.tabs.sendMessage(tab.id, {
        target: "tv-automation",
        type: "CANCEL_TV_AUTOMATION"
      }).catch(() => {});
    }
  } catch (_) {}
}

async function protectStorage() {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
}

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
void protectStorage();
void ensureTradingViewScriptsInjected();
chrome.runtime.onInstalled.addListener(() => {
  void protectStorage();
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void ensureTradingViewScriptsInjected();
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.storage.session.remove(["monitor", "panelStatus"]);
  void protectStorage();
  void ensureTradingViewScriptsInjected();
});
if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.status === "complete" && tab?.url) {
      void ensureTradingViewScriptsInjected();
    }
  });
}

function fromPanel(sender) {
  return sender.id === chrome.runtime.id && sender.url === PANEL_URL;
}
function fromOffscreen(sender) {
  return sender.id === chrome.runtime.id && sender.url === OFFSCREEN_URL;
}

async function hasOffscreen() {
  return (await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [OFFSCREEN_URL]
  })).length > 0;
}

async function ensureOffscreen() {
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = (async () => {
    if (!(await hasOffscreen())) {
      await chrome.offscreen.createDocument({
        url: "offscreen/offscreen.html",
        reasons: ["DISPLAY_MEDIA"],
        justification: "Process frames from the TradingView browser tab explicitly shared in the sidebar"
      });
    }
  })();
  try { await creatingOffscreen; }
  finally { creatingOffscreen = null; }
}

function sendPanelStatus(status) {
  void chrome.runtime.sendMessage({ target: "panel", type: "STATUS", status }).catch(() => {});
}

async function saveStatus(status) {
  await chrome.storage.session.set({ panelStatus: status });
  sendPanelStatus(status);
}

async function currentMonitor() {
  return (await chrome.storage.session.get("monitor")).monitor ?? null;
}

async function stopSession(reason = "Monitoring stopped") {
  generation++;
  starting = false;
  await chrome.storage.session.remove("monitor");
  await cancelTvAutomation();
  if (creatingOffscreen) await creatingOffscreen.catch(() => {});
  if (await hasOffscreen()) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "STOP" }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
  }
  await saveStatus({ ...IDLE_STATUS, phase: "STOPPED", instruction: reason });
}

async function startCapture(sourceLabel, preferredModel, automationEnabled = true, tradingMode = "STANDARD", analysisOptions = {}) {
  if (starting) return { ok: false, error: "Tab sharing is already starting." };
  if (await currentMonitor()) return { ok: false, error: "Stop the current share first." };
  starting = true;
  const requestedGeneration = generation;
  try {
    await protectStorage();
    const { geminiKey } = await chrome.storage.local.get("geminiKey");
    if (typeof geminiKey !== "string" || geminiKey.trim().length < 12) {
      throw new Error("Save a Gemini API key in Settings first.");
    }
    await ensureOffscreen();
    void ensureTradingViewScriptsInjected();
    void requestTradingViewSnapshots(true);
    if (generation !== requestedGeneration) throw new Error("Sharing was stopped.");
    const monitor = { id: crypto.randomUUID() };
    const response = await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "START_CAPTURE",
      sessionId: monitor.id,
      key: geminiKey,
      sourceLabel: typeof sourceLabel === "string" ? sourceLabel.slice(0, 100) : "",
      preferredModel: typeof preferredModel === "string" ? preferredModel : "",
      automationEnabled: automationEnabled !== false,
      tradingMode: tradingMode === "SCALPING" ? "SCALPING" : "STANDARD",
      analysisOptions
    });
    if (!response?.ok) throw new Error(response?.error || "The analysis session could not start.");
    if (generation !== requestedGeneration) throw new Error("Sharing was stopped.");
    await chrome.storage.session.set({ monitor });
    await chrome.storage.session.remove("panelStatus");
    sendPanelStatus(response.status);
    return { ok: true, sessionId: monitor.id, status: response.status };
  } catch (error) {
    if (generation === requestedGeneration) await stopSession(error.message);
    return { ok: false, error: error.message };
  } finally { starting = false; }
}

async function getStatus() {
  const { monitor, panelStatus } = await chrome.storage.session.get(["monitor", "panelStatus"]);
  if (!monitor && panelStatus) return { ok: true, status: panelStatus };
  if (!(await hasOffscreen())) {
    if (monitor) await chrome.storage.session.remove("monitor");
    return { ok: true, status: panelStatus ?? IDLE_STATUS };
  }
  try {
    const response = await chrome.runtime.sendMessage({ target: "offscreen", type: "GET_STATUS" });
    if (response?.ok && response.status) return response;
  } catch { /* The offscreen document can still be loading. */ }
  return {
    ok: true,
    status: panelStatus ?? (monitor ? {
      ...IDLE_STATUS,
      phase: "MONITORING",
      connection: "CONNECTING",
      instruction: "Connecting to the selected TradingView tab…"
    } : IDLE_STATUS)
  };
}

function fromContentTab(sender) {
  return sender?.id === chrome.runtime.id && Boolean(sender?.tab && typeof sender.tab.id === "number");
}

async function handle(message, sender) {
  const panel = fromPanel(sender);
  const offscreen = fromOffscreen(sender);
  const contentTab = fromContentTab(sender);
  if (!panel && !offscreen && !(contentTab && message?.type === "SET_SMC_OVERLAY_ENABLED")) {
    throw new Error("Unauthorized extension message.");
  }
  if (panel && message.type === "GET_STATUS") {
    void requestTradingViewSnapshots(false);
    return getStatus();
  }
  if (panel && message.type === "START_CAPTURE") {
    return startCapture(message.sourceLabel, message.preferredModel, message.automationEnabled, message.tradingMode, message.analysisOptions);
  }
  if (panel && message.type === "SET_TRADING_MODE") {
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "SET_TRADING_MODE",
        sessionId: monitor.id,
        mode: message.mode
      });
    }
    return { ok: true };
  }
  if (panel && message.type === "STOP") {
    await stopSession();
    return { ok: true };
  }
  if (offscreen && message.type === "CHECK_CONTEXT") {
    const monitor = await currentMonitor();
    return { ok: true, allowed: monitor?.id === message.sessionId };
  }
  if (panel && message.type === "ASK_NEXT") {
    const monitor = await currentMonitor();
    if (!monitor) throw new Error("Share a TradingView tab first.");
    return chrome.runtime.sendMessage({
      target: "offscreen",
      type: "ASK_NEXT",
      sessionId: monitor.id,
      question: message.question
    });
  }
  if (panel && message.type === "CLEAR_SIGNAL") {
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "CLEAR_SIGNAL",
        sessionId: monitor.id
      });
    }
    return { ok: true };
  }
  if (panel && message.type === "REFRESH_ANALYSIS") {
    void requestTradingViewSnapshots(true);
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "REFRESH_ANALYSIS",
        sessionId: monitor.id
      });
    }
    return { ok: true };
  }
  if ((panel || offscreen) && message.type === "EXECUTE_TV_AUTOMATION") {
    if (offscreen) {
      const monitor = await currentMonitor();
      if (!monitor || monitor.id !== message.sessionId) {
        return { ok: false, error: "Capture session ended before automation started." };
      }
    }
    const validation = validateAutomationSequence(message.steps, { maxSteps: 48 });
    if (!validation.ok) {
      return { ok: false, error: validation.error };
    }
    if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) {
      return { ok: false, error: "Tabs API unavailable for TradingView automation." };
    }
    const tabs = await chrome.tabs.query({ url: TRADINGVIEW_MATCH_PATTERNS });
    const targetTab = (Array.isArray(tabs) && tabs.length)
      ? (tabs.find((t) => t.active && t.currentWindow) || tabs.find((t) => t.active) || tabs[0])
      : null;
    if (!targetTab?.id) {
      return { ok: false, error: "No open TradingView chart tab found." };
    }
    try {
      return await chrome.tabs.sendMessage(targetTab.id, {
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: validation.steps,
        continueOnError: Boolean(message.continueOnError)
      });
    } catch {
      await ensureTradingViewScriptsInjected();
      await new Promise((r) => setTimeout(r, 120));
      return await chrome.tabs.sendMessage(targetTab.id, {
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: validation.steps,
        continueOnError: Boolean(message.continueOnError)
      });
    }
  }
  if (panel && message.type === "SET_AUTOMATION_ENABLED") {
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "SET_AUTOMATION_ENABLED",
        sessionId: monitor.id,
        enabled: Boolean(message.enabled)
      });
    }
    return { ok: true };
  }
  if (panel && message.type === "SET_ANALYSIS_OPTIONS") {
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "SET_ANALYSIS_OPTIONS",
        sessionId: monitor.id,
        options: message.options || {}
      });
    }
    return { ok: true };
  }
  if (panel && message.type === "SET_SMC_CONFIG") {
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "SET_SMC_CONFIG",
        sessionId: monitor.id,
        smcConfig: message.smcConfig || {}
      });
    }
    return { ok: true };
  }
  if ((panel || contentTab) && message.type === "SET_SMC_OVERLAY_ENABLED") {
    const enabled = Boolean(message.enabled);
    const monitor = await currentMonitor();
    if (monitor && (await hasOffscreen())) {
      await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "SET_SMC_CONFIG",
        sessionId: monitor.id,
        smcConfig: { chartOverlayEnabled: enabled }
      }).catch(() => {});
    }
    void chrome.runtime.sendMessage({
      target: "panel",
      type: "SYNC_OVERLAY_SETTING",
      chartOverlayEnabled: enabled
    }).catch(() => {});
    return { ok: true, chartOverlayEnabled: enabled };
  }
  if ((panel || offscreen) && message.type === "SYNC_SMC_OVERLAY") {
    if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) return { ok: true };
    const tabs = await chrome.tabs.query({ url: TRADINGVIEW_MATCH_PATTERNS });
    const targetTab = (Array.isArray(tabs) && tabs.length)
      ? (tabs.find((t) => t.active && t.currentWindow) || tabs.find((t) => t.active) || tabs[0])
      : null;
    if (!targetTab?.id) return { ok: true };
    await chrome.tabs.sendMessage(targetTab.id, {
      target: "tv-automation",
      type: "SYNC_SMC_OVERLAY",
      overlay: message.overlay || null,
      forceShow: Boolean(message.forceShow)
    }).catch(() => {});
    return { ok: true };
  }
  throw new Error("Unknown or unavailable command.");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "worker") return false;
  Promise.resolve(handle(message, sender))
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.geminiKey && changes.geminiKey.oldValue &&
      changes.geminiKey.oldValue !== changes.geminiKey.newValue) {
    void stopSession("API key changed. Press Share tab to start again.");
  }
});
