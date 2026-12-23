// Browser preview shim for Chrome Extension (MV3) APIs.
// Loaded only when running the app via server.js outside Chrome's extension runtime.
(function initChromeWebShim() {
  if (typeof window === "undefined") return;
  if (window.chrome && window.chrome.runtime && window.chrome.storage && window.chrome.storage.local) {
    return;
  }

  const STORAGE_PREFIX = "tvcc_ext_local:";
  const storageListeners = new Set();
  const messageListeners = new Set();

  const state = {
    monitoring: "STOPPED",
    connection: "DISCONNECTED",
    phase: "IDLE",
    direction: "WAIT",
    instruction: "Web preview mode. Enter a symbol in Twelve Data Scalper above for fast live signals, or share a TradingView tab in Chrome MV3.",
    tradingMode: "SCALPING",
    automationEnabled: true,
    analysisOptions: {
      continuousAnalysisEnabled: true,
      autoReanalysisEnabled: true,
      newsContextEnabled: true,
      multiTimeframeEnabled: true
    },
    smcConfig: null,
    sessionId: null
  };

  function readAllLocal() {
    const out = {};
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k || !k.startsWith(STORAGE_PREFIX)) continue;
        const raw = window.localStorage.getItem(k);
        try {
          out[k.slice(STORAGE_PREFIX.length)] = JSON.parse(raw);
        } catch {
          out[k.slice(STORAGE_PREFIX.length)] = raw;
        }
      }
    } catch {}
    return out;
  }

  function emitStorageChanged(changes) {
    if (!changes || Object.keys(changes).length === 0) return;
    for (const listener of storageListeners) {
      try {
        listener(changes, "local");
      } catch {}
    }
  }

  function emitStatus() {
    const status = currentStatus();
    for (const listener of messageListeners) {
      try {
        listener({ target: "panel", type: "STATUS", status }, { id: "web-preview" }, () => {});
      } catch {}
    }
  }

  function currentStatus() {
    return {
      monitoring: state.monitoring,
      connection: state.connection,
      phase: state.phase,
      direction: state.direction,
      instruction: state.instruction,
      tradingMode: state.tradingMode,
      automationEnabled: state.automationEnabled,
      ...state.analysisOptions,
      newsStatus: "IDLE",
      newsSummary: "",
      signal: null
    };
  }

  const localStorageArea = {
    async setAccessLevel() {
      return undefined;
    },
    async get(keys, callback) {
      const all = readAllLocal();
      let result = {};
      if (keys == null) {
        result = all;
      } else if (typeof keys === "string") {
        result = keys in all ? { [keys]: all[keys] } : {};
      } else if (Array.isArray(keys)) {
        for (const k of keys) {
          if (k in all) result[k] = all[k];
        }
      } else if (typeof keys === "object") {
        for (const [k, defVal] of Object.entries(keys)) {
          result[k] = k in all ? all[k] : defVal;
        }
      }
      if (typeof callback === "function") callback(result);
      return result;
    },
    async set(items, callback) {
      if (!items || typeof items !== "object") {
        if (typeof callback === "function") callback();
        return;
      }
      const changes = {};
      const prev = readAllLocal();
      for (const [k, v] of Object.entries(items)) {
        const oldValue = prev[k];
        try {
          window.localStorage.setItem(STORAGE_PREFIX + k, JSON.stringify(v));
        } catch {}
        changes[k] = { oldValue, newValue: v };
      }
      emitStorageChanged(changes);
      if (typeof callback === "function") callback();
    },
    async remove(keys, callback) {
      const list = Array.isArray(keys) ? keys : [keys];
      const prev = readAllLocal();
      const changes = {};
      for (const k of list) {
        if (typeof k !== "string") continue;
        const hadKey = k in prev;
        try {
          window.localStorage.removeItem(STORAGE_PREFIX + k);
        } catch {}
        if (hadKey) {
          changes[k] = { oldValue: prev[k] };
        }
      }
      emitStorageChanged(changes);
      if (typeof callback === "function") callback();
    }
  };

  async function handleRuntimeMessage(message) {
    const type = message && message.type;
    switch (type) {
      case "GET_STATUS":
        return { ok: true, status: currentStatus() };

      case "START_CAPTURE": {
        const { geminiKey } = await localStorageArea.get("geminiKey");
        if (typeof geminiKey !== "string" || geminiKey.trim().length < 12) {
          return { ok: false, error: "Save a Gemini API key in Settings first." };
        }
        state.sessionId =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "preview-" + Date.now();
        state.monitoring = "RUNNING";
        state.connection = "CONNECTED";
        state.phase = "MONITORING";
        state.instruction = "Preview session active. Live TradingView WebSocket hooks and background Gemini analysis require loading the extension in Chrome MV3.";
        const status = currentStatus();
        emitStatus();
        return { ok: true, sessionId: state.sessionId, status };
      }

      case "STOP":
        state.sessionId = null;
        state.monitoring = "STOPPED";
        state.connection = "DISCONNECTED";
        state.phase = "STOPPED";
        state.instruction = "Monitoring stopped.";
        emitStatus();
        return { ok: true, status: currentStatus() };

      case "FRAME":
        return { ok: true };

      case "SET_TRADING_MODE":
        state.tradingMode = message.mode === "SCALPING" ? "SCALPING" : "INTRADAY";
        emitStatus();
        return { ok: true, status: currentStatus() };

      case "SET_AUTOMATION_ENABLED":
        state.automationEnabled = message.enabled !== false;
        emitStatus();
        return { ok: true, status: currentStatus() };

      case "SET_ANALYSIS_OPTIONS":
        if (message.options && typeof message.options === "object") {
          state.analysisOptions = { ...state.analysisOptions, ...message.options };
        }
        emitStatus();
        return { ok: true, status: currentStatus() };

      case "SET_SMC_CONFIG":
        state.smcConfig = message.smcConfig || null;
        return { ok: true, status: currentStatus() };

      case "SET_SMC_OVERLAY_ENABLED":
      case "SYNC_SMC_OVERLAY":
      case "CLEAR_SIGNAL":
      case "ASK_NEXT":
        state.direction = "WAIT";
        emitStatus();
        return { ok: true, status: currentStatus() };

      case "REFRESH_ANALYSIS":
        if (typeof window.__tvccOnRefresh === "function") {
          void window.__tvccOnRefresh();
          return { ok: true, status: lastExternalStatus || currentStatus() };
        }
        return { ok: true, status: lastExternalStatus || currentStatus() };

      case "EXECUTE_TV_AUTOMATION":
        return {
          ok: false,
          error: "TradingView tab automation is only available when loaded as a Chrome MV3 extension."
        };

      default:
        return { ok: true, status: lastExternalStatus || currentStatus() };
    }
  }

  let lastExternalStatus = null;
  window.__tvccDispatchStatus = function dispatchExternalStatus(status) {
    if (!status || typeof status !== "object") return;
    lastExternalStatus = status;
    for (const listener of messageListeners) {
      try {
        listener({ target: "panel", type: "STATUS", status }, { id: "twelve-data" }, () => {});
      } catch {}
    }
  };

  window.chrome = {
    ...(window.chrome || {}),
    runtime: {
      id: "web-preview",
      getURL: (p) => "/" + String(p || "").replace(/^\/+/, ""),
      sendMessage: handleRuntimeMessage,
      onMessage: {
        addListener(fn) {
          if (typeof fn === "function") messageListeners.add(fn);
        },
        removeListener(fn) {
          messageListeners.delete(fn);
        },
        hasListener(fn) {
          return messageListeners.has(fn);
        }
      }
    },
    storage: {
      local: localStorageArea,
      onChanged: {
        addListener(fn) {
          if (typeof fn === "function") storageListeners.add(fn);
        },
        removeListener(fn) {
          storageListeners.delete(fn);
        },
        hasListener(fn) {
          return storageListeners.has(fn);
        }
      }
    }
  };
})();
