import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

let uiModuleCounter = 0;

function makeNode(tagName = "div", id = "") {
  const classes = new Set();
  const node = {
    tagName,
    id,
    value: "",
    type: "",
    title: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    open: false,
    dataset: {},
    style: {},
    children: [],
    handlers: {},
    attributes: {},
    focused: false,
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
          return classes.has(name);
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains: (name) => classes.has(name)
    },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name]; },
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
    },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children; },
    querySelector: () => null,
    focus() { this.focused = true; },
    scrollIntoView() {}
  };
  return node;
}

test("modern sidebar controls: theme toggle, workspace tabs, segmented trading style, and controls drawer", async () => {
  const originals = {
    chrome: globalThis.chrome,
    document: globalThis.document,
    window: globalThis.window,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  };

  const store = new Map();
  const nodes = new Map();
  const removedIds = new Set();
  const getEl = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode("div", id));
    return nodes.get(id);
  };
  const signalCard = getEl("ai-card");
  signalCard.remove = () => removedIds.add(signalCard.id);
  const tvHud = Object.assign(makeNode("div", "tv-ai-overlay"), {
    remove() { removedIds.add(this.id); }
  });

  const tabContext = Object.assign(makeNode("button", "tab-btn-context"), { dataset: { tab: "context" } });
  const tabSizing = Object.assign(makeNode("button", "tab-btn-sizing"), { dataset: { tab: "sizing" } });
  const tabJournal = Object.assign(makeNode("button", "tab-btn-journal"), { dataset: { tab: "journal" } });
  const tabLogs = Object.assign(makeNode("button", "tab-btn-logs"), { dataset: { tab: "logs" } });
  const tabs = [tabContext, tabSizing, tabJournal, tabLogs];

  const panelContext = getEl("tab-panel-context");
  const panelSizing = getEl("tab-panel-sizing");
  const panelJournal = getEl("tab-panel-journal");
  const panelLogs = getEl("tab-panel-logs");
  const panels = [panelContext, panelSizing, panelJournal, panelLogs];

  const modeScalp = Object.assign(makeNode("button"), { dataset: { mode: "SCALPING" } });
  const modeIntraday = Object.assign(makeNode("button"), { dataset: { mode: "INTRADAY" } });
  const modeSegments = [modeScalp, modeIntraday];

  for (const id of [
    "toggle-automation",
    "toggle-continuous-analysis",
    "toggle-auto-reanalysis",
    "toggle-news-context",
    "toggle-mtf"
  ]) {
    const btn = getEl(id);
    btn.querySelector = (sel) => (sel === ".switch-pill" ? {} : null);
  }
  getEl("controls-drawer").hidden = true;

  const sentMessages = [];
  const body = { dataset: { theme: "dark" } };

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    }
  });
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  globalThis.window = { addEventListener: () => {} };
  globalThis.document = {
    body,
    getElementById: getEl,
    createElement: (tag) => makeNode(tag),
    createTextNode: (text) => ({ textContent: text }),
    querySelectorAll: (sel) => {
      if (sel === ".workspace-tab") return tabs;
      if (sel === ".workspace-panel") return panels;
      if (sel === ".mode-segment") return modeSegments;
      if (sel.includes('[id^="tv-ai-"]')) return [tvHud];
      if (sel.includes('[id*="ai-"]')) return [signalCard, tvHud];
      return [];
    }
  };
  globalThis.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        sentMessages.push(msg);
        if (msg.type === "GET_STATUS") {
          return { ok: true, status: { phase: "IDLE", connection: "DISCONNECTED", direction: "WAIT" } };
        }
        return { ok: true };
      },
      onMessage: { addListener: () => {} }
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async () => ({}),
        set: async () => {}
      },
      onChanged: { addListener: () => {} }
    }
  };

  try {
    uiModuleCounter += 1;
    await import(`../sidepanel/panel.js?ui-controls=${uiModuleCounter}`);
    await new Promise((r) => setImmediate(r));
    assert.equal(removedIds.has("ai-card"), false, "HUD cleanup must preserve the signal card");
    assert.equal(removedIds.has("tv-ai-overlay"), true, "HUD cleanup should remove TradingView HUD nodes");

    // 1. Quick theme toggle syncs body dataset, localStorage, and theme-select
    assert.equal(body.dataset.theme, "dark");
    getEl("toggle-theme").handlers.click();
    assert.equal(body.dataset.theme, "light");
    assert.equal(getEl("theme-select").value, "light");
    assert.equal(store.get("panelTheme"), "light");
    getEl("toggle-theme").handlers.click();
    assert.equal(body.dataset.theme, "dark");

    // 2. Workspace tabs switch panels and auto-open logs
    assert.equal(panelContext.hidden, false);
    assert.equal(panelSizing.hidden, true);
    tabLogs.handlers.click();
    assert.equal(panelLogs.hidden, false);
    assert.equal(panelContext.hidden, true);
    assert.equal(getEl("debug-log").hidden, false);

    // 3. Risk Meter Edit jumps to Sizing tab and opens panel
    getEl("open-risk-settings").handlers.click();
    assert.equal(panelSizing.hidden, false);
    assert.equal(getEl("risk-settings-panel").open, true);
    assert.equal(getEl("account-balance").focused, true);

    // 4. Segmented Trading Style toggles mode and updates select + storage
    modeScalp.handlers.click();
    await new Promise((r) => setImmediate(r));
    assert.equal(getEl("trading-mode-select").value, "SCALPING");
    assert.equal(modeScalp.classList.contains("active"), true);
    assert.equal(modeIntraday.classList.contains("active"), false);
    assert.equal(store.get("tradingMode"), "SCALPING");

    // 5. Controls drawer opens and active switch count updates
    assert.equal(getEl("controls-drawer").hidden, true);
    assert.equal(getEl("controls-active-count").textContent, "5/5");
    getEl("toggle-controls-drawer").handlers.click();
    assert.equal(getEl("controls-drawer").hidden, false);
    await getEl("toggle-automation").handlers.click();
    assert.equal(getEl("controls-active-count").textContent, "4/5");
    assert.equal(sentMessages.some((m) => m.type === "SET_AUTOMATION_ENABLED" && m.enabled === false), true);

    // 6. Settings Done button closes settings view
    getEl("settings").handlers.click();
    assert.equal(getEl("settings-view").hidden, false);
    getEl("settings-done").handlers.click();
    assert.equal(getEl("settings-view").hidden, true);
    assert.equal(getEl("dashboard-view").hidden, false);
  } finally {
    for (const k of ["chrome", "document", "window", "setInterval", "clearInterval"]) {
      if (originals[k] === undefined) delete globalThis[k];
      else globalThis[k] = originals[k];
    }
    if (originals.localStorage) Object.defineProperty(globalThis, "localStorage", originals.localStorage);
    else delete globalThis.localStorage;
  }
});

test("panel.css and icons.js contain zero emojis", async () => {
  const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}\u{2300}-\u{23FF}\u{2B50}\u{25B6}\u{25C0}\u{2714}\u{2716}\u{2705}\u{274C}\u{274E}\u{2728}\u{1F504}\u{1F50D}\u{1F514}\u{2699}\u{26A1}\u{1F9E0}\u{1F50E}\u{1F4CA}]/gu;
  const css = await fs.readFile(new URL("../sidepanel/panel.css", import.meta.url), "utf-8");
  const icons = await fs.readFile(new URL("../sidepanel/icons.js", import.meta.url), "utf-8");
  assert.equal(css.match(emojiRegex), null, "panel.css must not contain any emojis");
  assert.equal(icons.match(emojiRegex), null, "icons.js must not contain any emojis");
});
