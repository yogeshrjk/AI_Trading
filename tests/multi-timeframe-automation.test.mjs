import test from "node:test";
import assert from "node:assert/strict";
import {
  validateAutomationStep,
  validateAutomationSequence,
  buildMultiTimeframeExplorationSteps,
  buildFullChartExplorationSteps
} from "../shared/tv-automation-plan.mjs";

test("1. Scroll action is validated and multi-timeframe exploration restores the working chart", () => {
  const scroll = validateAutomationStep({ type: "SCROLL_CHART", mode: "back", bars: 15 });
  assert.equal(scroll.ok, true);
  assert.deepEqual(scroll.step, { type: "SCROLL_CHART", mode: "scroll_back", bars: 15 });
  assert.equal(validateAutomationStep({ type: "SCROLL_CHART", mode: "teleport" }).ok, false);
  assert.equal(validateAutomationStep({ type: "PLACE_ORDER", side: "BUY" }).ok, false);

  const steps = buildMultiTimeframeExplorationSteps({ workingTimeframe: "15m" });
  const switches = steps.filter((s) => s.type === "SWITCH_TIMEFRAME").map((s) => s.timeframe);
  assert.deepEqual(switches, ["1m", "5m", "30m", "1h", "4h", "1D", "15m"]);
  assert.ok(steps.some((s) => s.type === "SCROLL_CHART" && s.mode === "scroll_back"));
  assert.ok(steps.some((s) => s.type === "SCROLL_CHART" && s.mode === "scroll_forward"));
  assert.equal(steps.at(-1).type, "ZOOM_CHART");
  assert.equal(steps.at(-1).mode, "reset");
  assert.equal(steps.some((s) => s.type === "DRAW_ANNOTATION"), false);
  assert.equal(validateAutomationSequence(steps, { maxSteps: 48 }).ok, true);
});

test("2. Exploration captures timeframe context without relying on chart drawings", () => {
  const analysis = {
    swingHigh: 105,
    swingLow: 100,
    isUpswing: true,
    structureBias: "BULLISH",
    supplyZone: { high: 105.5, low: 104.8 },
    demandZone: { high: 101.2, low: 100.4 },
    fib500: 102.5,
    ema20: 102.1,
    supportLevels: [100.4],
    resistanceLevels: [105.2],
    entry: { price: 102 },
    stopLoss: 99.8,
    takeProfits: [104, 106]
  };
  const steps = buildFullChartExplorationSteps({ workingTimeframe: "15m", timeframes: ["4h", "1h"], analysis });
  assert.ok(steps.some((step) => step.type === "CAPTURE_STATE"));
  assert.ok(steps.some((step) => step.type === "SWITCH_TIMEFRAME" && step.timeframe === "4h"));
  assert.ok(steps.some((step) => step.type === "SWITCH_TIMEFRAME" && step.timeframe === "1h"));
  assert.equal(steps.some((step) => step.type === "DRAW_ANNOTATION"), false);
  assert.equal(validateAutomationSequence(steps, { maxSteps: 48 }).ok, true);
});

test("3. content script executes SCROLL_CHART with visible time-axis input and verification", async () => {
  const originals = { window: globalThis.window, document: globalThis.document, chrome: globalThis.chrome, WheelEvent: globalThis.WheelEvent };
  const wheelEvents = [];
  let listener = null;
  try {
    globalThis.WheelEvent = class {
      constructor(type, opts) { this.type = type; Object.assign(this, opts); }
    };
    const canvas = {
      dispatchEvent(evt) { if (evt.type === "wheel") wheelEvents.push(evt); return true; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 400 }; },
      addEventListener() {},
      getAttribute() { return null; },
      focus() {},
      scrollIntoView() {}
    };
    globalThis.window = {
      addEventListener() {},
      postMessage() {}
    };
    globalThis.document = {
      documentElement: null,
      body: null,
      createElement() { return { style: {}, appendChild() {}, setAttribute() {} }; },
      querySelector(sel) {
        if (sel.includes("canvas")) return canvas;
        if (sel.includes("time-scale")) return canvas;
        return null;
      },
      addEventListener() {}
    };
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage: async () => ({ ok: true })
      }
    };
    await import("../content/tv-automation.js?scroll-chart-test");
    assert.ok(listener, "automation listener must register");
    const res = await new Promise((resolve) => {
      listener({ target: "tv-automation", type: "RUN_AUTOMATION_SEQUENCE", steps: [{ type: "SCROLL_CHART", mode: "scroll_back", bars: 12 }] }, {}, resolve);
    });
    assert.equal(res.ok, true);
    assert.equal(res.results[0].type, "SCROLL_CHART");
    assert.equal(res.results[0].verified, true);
    assert.equal(res.results[0].verificationMethod, "time_axis_event_dispatched");
    assert.ok(wheelEvents.length >= 1, "a wheel event must be dispatched on chart time axis");
    assert.ok(wheelEvents.every((e) => e.shiftKey === true), "scroll gestures must be time-axis shifts");
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
