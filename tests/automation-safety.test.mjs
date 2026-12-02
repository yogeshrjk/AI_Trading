import test from "node:test";
import assert from "node:assert/strict";

class NodeMock {
  constructor(tag = "div", attrs = {}, text = "") {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.textContent = text;
    this.value = "";
    this.children = [];
    this.parentElement = null;
    this.listeners = {};
  }
  getAttribute(key) {
    if (key === "class") return this.attrs.className || null;
    if (key === "id") return this.attrs.id || null;
    return this.attrs[key] ?? null;
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(evt) {
    for (const fn of this.listeners[evt.type] || []) fn(evt);
    if (evt.type === "click" && typeof this.onclick === "function") this.onclick(evt);
    return true;
  }
  click() { return this.dispatchEvent({ type: "click" }); }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 400 }; }
  get firstChild() { return this.children[0] || null; }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    return child;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const parts = sel.split(",").map((s) => s.trim());
    const matches = (node, part) => {
      if (part === "button") return node.tagName === "BUTTON";
      if (part === "input") return node.tagName === "INPUT";
      const dm = part.match(/\[data-name=['"]([^'"]+)['"]\]/);
      if (dm && node.getAttribute("data-name") === dm[1]) return true;
      const vm = part.match(/\[data-value=['"]([^'"]+)['"]\]/);
      if (vm && node.getAttribute("data-value") === vm[1]) return true;
      const dr = part.match(/\[data-role=['"]([^'"]+)['"]\]/);
      if (dr && node.getAttribute("data-role") === dr[1]) return true;
      if (part === "[data-title]" && node.getAttribute("data-title")) return true;
      const rm = part.match(/\[role=['"]([^'"]+)['"]\]/);
      if (rm && node.getAttribute("role") === rm[1]) return true;
      if (part.includes("[data-name*='upgrade']")) return /upgrade/i.test(node.getAttribute("data-name") || "");
      if (part.includes("[role='dialog']")) return node.getAttribute("role") === "dialog";
      return false;
    };
    const walk = (node) => {
      for (const child of node.children) {
        if (parts.some((p) => matches(child, p))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function installGlobals() {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    MutationObserver: globalThis.MutationObserver
  };
  const runtimeListeners = [];
  const feedListeners = [];
  const feed = {
    activeInstrument: "OANDA:AUDJPY",
    activeExchange: "OANDA",
    activeTimeframe: "15m",
    visibleIndicators: [],
    candleSeries: {
      symbol: "OANDA:AUDJPY",
      exchange: "OANDA",
      timeframe: "15m",
      candles: [{ timestamp: 1, open: 1, high: 2, low: 0.9, close: 1.5, volume: 10 }]
    }
  };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    addEventListener(type, fn) { if (type === "message") feedListeners.push(fn); },
    postMessage(msg) {
      if (msg?.source !== "tradingview-live-feed-control") return;
      for (const fn of feedListeners) fn({ source: globalThis.window, data: { source: "tradingview-live-feed", ...feed } });
    }
  };
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      sendMessage: async () => ({ ok: true })
    }
  };
  return { originals, runtimeListeners, feed, feedListeners };
}

function restore(originals) {
  for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
}

test("1. Timeframe switch proceeds without an applied indicator", async () => {
  const env = installGlobals();
  let switches = 0;
  try {
    const activeBtn = new NodeMock("button", { "data-value": "15", "aria-checked": "true" }, "15m");
    const btn5 = new NodeMock("button", { "data-value": "5" }, "5m");
    btn5.onclick = () => {
      switches += 1;
      activeBtn.setAttribute("aria-checked", "false");
      btn5.setAttribute("aria-checked", "true");
      env.feed.activeTimeframe = "5m";
      env.feed.candleSeries = { ...env.feed.candleSeries, timeframe: "5m" };
    };
    const toolbar = new NodeMock("div", { id: "header-toolbar-intervals" });
    toolbar.appendChild(activeBtn);
    toolbar.appendChild(btn5);
    toolbar.querySelector = (sel) => (sel.includes("aria-checked='true'") ? (env.feed.activeTimeframe === "5m" ? btn5 : activeBtn) : null);
    toolbar.querySelectorAll = () => [activeBtn, btn5];
    globalThis.document = {
      documentElement: null,
      body: null,
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector(sel) {
        if (sel.includes("header-toolbar-intervals") && !sel.includes("button")) return toolbar;
        if (sel.includes("time-interval-menu-button")) return activeBtn;
        return null;
      },
      querySelectorAll() { return []; }
    };
    await import("../content/tv-automation.js?gate-indicators-test");
    const listener = env.runtimeListeners[0];
    const res = await new Promise((resolve) => {
      listener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [{ type: "SWITCH_TIMEFRAME", timeframe: "5m", requireIndicators: ["EMA", "RSI"] }]
      }, {}, resolve);
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(switches, 1, "Timeframe exploration must continue when indicators are absent");
    assert.equal(res.results[0].timeframe, "5m");
    assert.equal(res.actionLog.some((e) => e.stepType === "VERIFY_INDICATORS"), false);
  } finally {
    restore(env.originals);
  }
});

test("2. Premium popup is closed and indicator application is retried", async () => {
  const env = installGlobals();
  try {
    let premiumVisible = true;
    let indicatorsOpen = false;
    let studyAdded = false;
    let dialogOpens = 0;

    const closeBtn = new NodeMock("button", { "data-name": "close" }, "Close");
    closeBtn.onclick = () => { premiumVisible = false; };
    const premium = new NodeMock("div", { "data-name": "upgrade-dialog", role: "dialog" }, "Upgrade to Essential plan for this indicator");
    premium.appendChild(closeBtn);

    const search = new NodeMock("input", { "data-role": "search" });
    const emaItem = new NodeMock("div", { "data-role": "list-item", "data-title": "Moving Average Exponential" }, "Moving Average Exponential");
    emaItem.onclick = () => { studyAdded = true; };
    const dialog = new NodeMock("div", { "data-name": "indicators-dialog", role: "dialog" });
    dialog.appendChild(search);
    dialog.appendChild(emaItem);

    const indBtn = new NodeMock("button", { id: "header-toolbar-indicators" }, "Indicators");
    indBtn.onclick = () => { dialogOpens += 1; indicatorsOpen = true; };

    const studyTitle = new NodeMock("span", { "data-name": "legend-source-title" }, "EMA");
    const studyValue = new NodeMock("span", { "data-name": "legend-value-item" }, "103.4");
    const study = new NodeMock("div", { "data-name": "legend-studies-item" });
    study.appendChild(studyTitle);
    study.appendChild(studyValue);

    globalThis.document = {
      documentElement: null,
      body: null,
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector(sel) {
        if (sel.includes("upgrade") && premiumVisible) return premium;
        if (sel.includes("role='dialog'") && premiumVisible) return premium;
        if (sel.includes("open-indicators-dialog")) return indBtn;
        if (sel.includes("indicators-dialog") && indicatorsOpen) return dialog;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("legend-studies-item")) return studyAdded ? [study] : [];
        return [];
      }
    };

    await import("../content/tv-automation.js?premium-retry-test");
    const listener = env.runtimeListeners[0];
    const res = await new Promise((resolve) => {
      listener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [{ type: "ADD_INDICATOR", name: "EMA", query: "Moving Average Exponential", matchTerms: ["ema", "moving average exponential"], params: {}, skipIfPresent: false }]
      }, {}, resolve);
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.results[0].verified, false, "DOM precheck must not claim success before visual verification");
    assert.equal(res.results[0].requiresVisualVerification, true);
    assert.equal(premiumVisible, false, "Upgrade prompt must be closed");
    assert.ok(dialogOpens >= 2, "Indicator dialog must be reopened on retry");
    assert.ok(res.actionLog.some((e) => /Retrying EMA after closing upgrade prompt/.test(e.actionName)));
  } finally {
    restore(env.originals);
  }
});

test("3. Consecutive timeframe changes are spaced out and chart is allowed to settle", async () => {
  const env = installGlobals();
  const switchTimes = [];
  try {
    const buttons = new Map();
    let activeTf = "15m";
    for (const [tf, value] of [["5m", "5"], ["15m", "15"]]) {
      const btn = new NodeMock("button", { "data-value": value }, tf);
      btn.onclick = () => {
        switchTimes.push(Date.now());
        activeTf = tf;
        env.feed.activeTimeframe = tf;
        env.feed.candleSeries = { ...env.feed.candleSeries, timeframe: tf };
        for (const other of buttons.values()) {
          other.setAttribute("aria-checked", "false");
          other.attrs.className = "isInteractive-1";
        }
        btn.setAttribute("aria-checked", "true");
        btn.attrs.className = "isActive-1";
      };
      buttons.set(tf, btn);
    }
    buttons.get("15m").setAttribute("aria-checked", "true");
    buttons.get("15m").attrs.className = "isActive-1";
    const toolbar = new NodeMock("div", { id: "header-toolbar-intervals" });
    for (const btn of buttons.values()) toolbar.appendChild(btn);
    toolbar.querySelector = (sel) => (sel.includes("aria-checked='true'") ? buttons.get(activeTf) : null);
    toolbar.querySelectorAll = () => [...buttons.values()];
    globalThis.document = {
      documentElement: null,
      body: null,
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector(sel) {
        if (sel.includes("header-toolbar-intervals") && !sel.includes("button")) return toolbar;
        return null;
      },
      querySelectorAll() { return []; }
    };
    await import("../content/tv-automation.js?timeframe-throttle-test");
    const listener = env.runtimeListeners[0];
    const res = await new Promise((resolve) => {
      listener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [
          { type: "SWITCH_TIMEFRAME", timeframe: "5m" },
          { type: "SWITCH_TIMEFRAME", timeframe: "15m" }
        ]
      }, {}, resolve);
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(switchTimes.length, 2);
    assert.ok(switchTimes[1] - switchTimes[0] >= 1000, `Timeframe switches must be spaced out, got ${switchTimes[1] - switchTimes[0]}ms`);
    assert.ok(res.actionLog.some((e) => /Waiting \d+ms before switching/.test(e.actionName)));
    assert.ok(res.actionLog.some((e) => /chart settle/.test(e.actionName)));
  } finally {
    restore(env.originals);
  }
});

test("3b. Cancelling automation stops the remaining timeframe switches", async () => {
  const env = installGlobals();
  const switchTimes = [];
  let listener = null;
  try {
    const buttons = new Map();
    let activeTf = "15m";
    for (const [tf, value] of [["5m", "5"], ["30m", "30"]]) {
      const btn = new NodeMock("button", { "data-value": value }, tf);
      btn.onclick = () => {
        switchTimes.push(Date.now());
        activeTf = tf;
        env.feed.activeTimeframe = tf;
        env.feed.candleSeries = { ...env.feed.candleSeries, timeframe: tf };
        for (const other of buttons.values()) {
          other.setAttribute("aria-checked", "false");
          other.attrs.className = "isInteractive-1";
        }
        btn.setAttribute("aria-checked", "true");
        btn.attrs.className = "isActive-1";
        if (tf === "5m") {
          listener?.({ target: "tv-automation", type: "CANCEL_TV_AUTOMATION" }, {}, () => {});
        }
      };
      buttons.set(tf, btn);
    }
    const active15 = new NodeMock("button", { "data-value": "15", "aria-checked": "true" }, "15m");
    active15.attrs.className = "isActive-1";
    const toolbar = new NodeMock("div", { id: "header-toolbar-intervals" });
    toolbar.appendChild(active15);
    for (const btn of buttons.values()) toolbar.appendChild(btn);
    toolbar.querySelector = (sel) => {
      if (!sel.includes("aria-checked='true'")) return null;
      if (activeTf === "5m") return buttons.get("5m");
      if (activeTf === "30m") return buttons.get("30m");
      return active15;
    };
    toolbar.querySelectorAll = () => [active15, ...buttons.values()];
    globalThis.document = {
      documentElement: null,
      body: null,
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector(sel) {
        if (sel.includes("header-toolbar-intervals") && !sel.includes("button")) return toolbar;
        return null;
      },
      querySelectorAll() { return []; }
    };
    await import("../content/tv-automation.js?timeframe-cancel-test");
    listener = env.runtimeListeners[0];
    const res = await new Promise((resolve) => {
      listener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [
          { type: "SWITCH_TIMEFRAME", timeframe: "5m" },
          { type: "SWITCH_TIMEFRAME", timeframe: "30m" }
        ]
      }, {}, resolve);
    });
    assert.equal(res.cancelled, true, JSON.stringify(res));
    assert.equal(switchTimes.length, 1, "Cancelled automation must not switch to 30m");
    assert.equal(env.feed.activeTimeframe, "5m");
  } finally {
    restore(env.originals);
  }
});

test("4. Any existing indicator skips indicator selection without clicking or removing studies", async () => {
  const env = installGlobals();
  try {
    let limitVisible = false;
    let indicatorsOpen = false;
    let macdClicks = 0;
    let indicatorButtonClicks = 0;
    let removeClicks = 0;

    const closeBtn = new NodeMock("button", { "data-name": "close" }, "Close");
    closeBtn.onclick = () => { limitVisible = false; };
    const limitModal = new NodeMock("div", { "data-name": "indicator-limit-dialog", role: "dialog" },
      "More indicators, more trading possibilities. You've applied 2 indicators - the maximum available on your plan. EMA RSI Need more? Upgrade to unlock up to 5 indicators per chart and reveal more trading opportunities.");
    limitModal.appendChild(closeBtn);

    const legendStudies = [];
    const makeStudy = (name) => {
      const study = new NodeMock("div", { "data-name": "legend-studies-item" });
      study.appendChild(new NodeMock("span", { "data-name": "legend-source-title" }, name));
      study.appendChild(new NodeMock("span", { "data-name": "legend-value-item" }, "103.4"));
      const removeBtn = new NodeMock("button", { "data-name": "legend-delete-action" }, `Remove ${name}`);
      removeBtn.onclick = () => {
        removeClicks += 1;
        const idx = legendStudies.indexOf(study);
        if (idx >= 0) legendStudies.splice(idx, 1);
      };
      study.appendChild(removeBtn);
      return study;
    };
    legendStudies.push(makeStudy("EMA"));

    const search = new NodeMock("input", { "data-role": "search" });
    const macdItem = new NodeMock("div", { "data-role": "list-item", "data-title": "MACD" }, "MACD");
    macdItem.onclick = () => {
      macdClicks += 1;
      if (macdClicks === 1) {
        limitVisible = true;
        return;
      }
      legendStudies.push(makeStudy("MACD"));
    };
    const dialogCloseBtn = new NodeMock("button", { "data-name": "close" }, "Close");
    dialogCloseBtn.onclick = () => { indicatorsOpen = false; };
    const dialog = new NodeMock("div", { "data-name": "indicators-dialog", role: "dialog" });
    dialog.appendChild(search);
    dialog.appendChild(macdItem);
    dialog.appendChild(dialogCloseBtn);

    const indBtn = new NodeMock("button", { id: "header-toolbar-indicators", "data-name": "open-indicators-dialog" }, "Indicators");
    indBtn.onclick = () => { indicatorButtonClicks += 1; indicatorsOpen = true; };

    globalThis.document = {
      documentElement: null,
      body: null,
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector(sel) {
        if (sel.includes("indicator-limit") && limitVisible) return limitModal;
        if (sel.includes("upgrade") && limitVisible) return limitModal;
        if (sel.includes("open-indicators-dialog")) return indBtn;
        if (sel.includes("indicators-dialog") && indicatorsOpen) return dialog;
        if (sel.includes("role='dialog'") && indicatorsOpen) return dialog;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("legend-studies-item")) return legendStudies;
        if (sel.includes("role='dialog'")) return limitVisible ? [limitModal] : [];
        return [];
      }
    };

    await import("../content/tv-automation.js?existing-study-skip-test");
    const listener = env.runtimeListeners[0];
    const res = await new Promise((resolve) => {
      listener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [{
          type: "ADD_INDICATOR",
          name: "MACD",
          query: "MACD",
          matchTerms: ["macd", "moving average convergence divergence"],
          params: {},
          skipIfPresent: false
        }]
      }, {}, resolve);
    });

    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.results[0].verified, true);
    assert.equal(res.results[0].skipped, true);
    assert.equal(indicatorButtonClicks, 0, "Existing chart studies must skip the Indicators button entirely");
    assert.equal(macdClicks, 0, "No new study may be selected when any study is already visible");
    assert.equal(removeClicks, 0, "Existing studies must never be removed to make room");
    assert.equal(legendStudies.length, 1);
    assert.equal(legendStudies[0].querySelector("[data-name='legend-source-title']").textContent, "EMA");
    assert.ok(res.actionLog.some((e) => /Skipping indicator step; existing study detected/.test(e.actionName)));
  } finally {
    restore(env.originals);
  }
});

test("5. Two visible studies skip indicator selection and the next timeframe step still runs", async () => {
  const env = installGlobals();
  try {
    let limitVisible = false;
    let indicatorsOpen = false;
    let indicatorButtonClicks = 0;

    const closeBtn = new NodeMock("button", { "data-name": "close" }, "Close");
    closeBtn.onclick = () => { limitVisible = false; };
    const limitModal = new NodeMock("div", { "data-name": "upgrade-dialog", role: "dialog" },
      "You've applied 2 indicators - the maximum available on your plan. EMA RSI");
    limitModal.appendChild(closeBtn);

    const legendStudies = [];
    for (const name of ["EMA", "RSI"]) {
      const study = new NodeMock("div", { "data-name": "legend-studies-item" });
      study.appendChild(new NodeMock("span", { "data-name": "legend-source-title" }, name));
      study.appendChild(new NodeMock("span", { "data-name": "legend-value-item" }, "103.4"));
      legendStudies.push(study);
    }

    const search = new NodeMock("input", { "data-role": "search" });
    const macdItem = new NodeMock("div", { "data-role": "list-item", "data-title": "MACD" }, "MACD");
    macdItem.onclick = () => { limitVisible = true; };
    const dialogCloseBtn = new NodeMock("button", { "data-name": "close" }, "Close");
    dialogCloseBtn.onclick = () => { indicatorsOpen = false; };
    const dialog = new NodeMock("div", { "data-name": "indicators-dialog", role: "dialog" });
    dialog.appendChild(search);
    dialog.appendChild(macdItem);
    dialog.appendChild(dialogCloseBtn);

    const indBtn = new NodeMock("button", { id: "header-toolbar-indicators", "data-name": "open-indicators-dialog" }, "Indicators");
    indBtn.onclick = () => { indicatorButtonClicks += 1; indicatorsOpen = true; };

    globalThis.document = {
      documentElement: null,
      body: null,
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      querySelector(sel) {
        if (sel.includes("upgrade") && limitVisible) return limitModal;
        if (sel.includes("open-indicators-dialog")) return indBtn;
        if (sel.includes("indicators-dialog") && indicatorsOpen) return dialog;
        if (sel.includes("role='dialog'") && indicatorsOpen) return dialog;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes("legend-studies-item")) return legendStudies;
        if (sel.includes("role='dialog'")) return limitVisible ? [limitModal] : [];
        return [];
      }
    };

    await import("../content/tv-automation.js?indicator-limit-skip-test");
    const listener = env.runtimeListeners[0];
    const res = await new Promise((resolve) => {
      listener({
        target: "tv-automation",
        type: "RUN_AUTOMATION_SEQUENCE",
        steps: [
          { type: "ADD_INDICATOR", name: "MACD", query: "MACD", matchTerms: ["macd"], params: {}, skipIfPresent: false },
          { type: "CAPTURE_STATE" }
        ]
      }, {}, resolve);
    });

    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.results.length, 2, "Sequence must continue after the skipped indicator");
    assert.equal(res.results[0].skipped, true);
    assert.equal(res.results[0].verified, true);
    assert.equal(res.results[1].type, "CAPTURE_STATE");
    assert.equal(res.results[1].verified, true);
    assert.equal(indicatorButtonClicks, 0, "The two-indicator free-plan limit must be checked before opening the Indicators panel");
    assert.equal(legendStudies.length, 2, "Existing studies must be preserved");
    assert.equal(limitVisible, false);
    assert.ok(res.actionLog.some((e) => /free-plan limit is 2/.test(e.actionName)));
  } finally {
    restore(env.originals);
  }
});
