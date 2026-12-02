import test from "node:test";
import assert from "node:assert/strict";

let moduleCounter = 0;

function createNode(tagName = "div") {
  return {
    tagName,
    className: "",
    id: "",
    type: "",
    title: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    value: "",
    scrollHeight: 0,
    scrollTop: 0,
    style: {},
    children: [],
    handlers: {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
      return child;
    },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children; },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    setAttribute(name, value) { this[name] = value; },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false }
  };
}

function createHarness(seed = {}) {
  const elements = new Map();
  const store = new Map(Object.entries(seed));
  const element = (id) => {
    if (!elements.has(id)) {
      const node = createNode();
      node.id = id;
      elements.set(id, node);
    }
    return elements.get(id);
  };
  const originals = {
    chrome: globalThis.chrome,
    document: globalThis.document,
    window: globalThis.window,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  };
  globalThis.document = {
    getElementById: element,
    createElement: (tagName) => createNode(tagName),
    createTextNode: (text) => ({ nodeType: 3, textContent: text }),
    addEventListener() {},
    querySelectorAll: () => []
  };
  globalThis.window = { addEventListener() {} };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: {} }
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
      removeItem: (key) => { store.delete(key); }
    }
  });
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  globalThis.chrome = {
    runtime: {
      sendMessage: async (message) => {
        if (message && message.type === "GET_STATUS") {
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
  const restore = () => {
    for (const key of ["chrome", "document", "window", "setInterval", "clearInterval"]) {
      if (originals[key] === undefined) delete globalThis[key];
      else globalThis[key] = originals[key];
    }
    if (originals.navigator) Object.defineProperty(globalThis, "navigator", originals.navigator);
    else delete globalThis.navigator;
    if (originals.localStorage) Object.defineProperty(globalThis, "localStorage", originals.localStorage);
    else delete globalThis.localStorage;
  };
  return { elements, element, store, restore };
}

function findNodes(root, predicate, found = []) {
  if (!root || !Array.isArray(root.children)) return found;
  for (const child of root.children) {
    if (predicate(child)) found.push(child);
    findNodes(child, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (!node) return "";
  let text = typeof node.textContent === "string" ? node.textContent : "";
  for (const child of node.children || []) text += " " + textOf(child);
  return text;
}

function settledTrade(id, result, overrides = {}) {
  return {
    id,
    key: id + "-key",
    timestamp: Date.now(),
    instrument: "OANDA:AUDJPY",
    timeframe: "15m",
    direction: "BUY",
    result,
    riskReward: 2.1,
    confidence: 84,
    ...overrides
  };
}

async function loadPanel() {
  moduleCounter += 1;
  await import(`../sidepanel/panel.js?tv-panel-pattern-analysis=${moduleCounter}`);
}

test("Analyse button renders the pattern analysis card from the persisted TradingView journal", async () => {
  const journal = [
    settledTrade("j1", "WIN", { timeframe: "1h" }),
    settledTrade("j2", "WIN", { timeframe: "1h" }),
    settledTrade("j3", "LOSS", { direction: "SELL", timeframe: "1m" }),
    settledTrade("j4", "LOSS", { direction: "SELL", timeframe: "1m" }),
    settledTrade("j5", "LOSS", { direction: "SELL", timeframe: "1m" })
  ];
  const harness = createHarness({ tradeJournal: JSON.stringify(journal) });
  try {
    harness.element("pattern-analysis").hidden = true;
    await loadPanel();
    const card = harness.element("pattern-analysis");
    assert.equal(card.hidden, true);
    harness.element("analyse-trades").handlers.click();
    assert.equal(card.hidden, false);

    const meta = findNodes(card, (node) => node.className === "pattern-meta")[0];
    assert.ok(meta);
    assert.match(meta.textContent, /5 user trades - 2W\/3L \(40% win rate\)/);

    const chips = findNodes(card, (node) => node.className === "pattern-chip");
    assert.ok(chips.some((chip) => chip.textContent === "Win rate: 40%"));
    assert.ok(chips.some((chip) => chip.textContent === "Avg R:R: 1:2.1"));

    const insights = findNodes(card, (node) => /^pattern-insight /.test(node.className));
    assert.ok(insights.length >= 2);
    assert.match(textOf(harness.element("debug-log")), /Pattern analysis: 5 user trades, 40% win rate/);
  } finally {
    harness.restore();
  }
});

test("Analyse card shows collection progress below the minimum settled trades", async () => {
  const journal = [settledTrade("p1", "WIN"), settledTrade("p2", "LOSS")];
  const harness = createHarness({ tradeJournal: JSON.stringify(journal) });
  try {
    harness.element("pattern-analysis").hidden = true;
    await loadPanel();
    const card = harness.element("pattern-analysis");
    harness.element("analyse-trades").handlers.click();
    assert.equal(card.hidden, false);
    const meta = findNodes(card, (node) => node.className === "pattern-meta")[0];
    assert.equal(meta.textContent, "2/5 trades collected");
  } finally {
    harness.restore();
  }
});

test("manual WIN/LOSS badge correction syncs the persisted trade journal", async () => {
  const journalEntry = settledTrade("sig-9", "WIN", { key: "sig-9-key" });
  const harness = createHarness({
    tradeJournal: JSON.stringify([journalEntry]),
    signalHistory: JSON.stringify([{
      id: "sig-9",
      key: "sig-9-key",
      direction: "BUY",
      result: "WIN",
      instrument: "OANDA:AUDJPY",
      timeframe: "15m"
    }])
  });
  try {
    await loadPanel();
    const historyList = harness.element("history-list");
    const badge = findNodes(historyList, (node) => node.tagName === "button")[0];
    assert.ok(badge);
    badge.handlers.click();
    const saved = JSON.parse(harness.store.get("tradeJournal"));
    assert.equal(saved[0].result, "LOSS");
  } finally {
    harness.restore();
  }
});
