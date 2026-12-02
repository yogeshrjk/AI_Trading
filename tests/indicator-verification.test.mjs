import test from "node:test";
import assert from "node:assert/strict";
import {
  INDICATOR_STATES,
  INDICATOR_STATE,
  classifyIndicatorState,
  buildIndicatorVerificationReport,
  indicatorMatchesName
} from "../shared/indicator-verification.mjs";

test("1. Indicator verification separates all six states", () => {
  const base = { requested: true };
  assert.equal(classifyIndicatorState({ ...base, requested: false }).state, INDICATOR_STATE.NOT_REQUESTED);
  assert.equal(classifyIndicatorState({ ...base, selectionSucceeded: true }).state, INDICATOR_STATE.LOADING);
  assert.equal(classifyIndicatorState({ ...base, studyListed: true }).state, INDICATOR_STATE.APPLIED);
  assert.equal(classifyIndicatorState({ ...base, studyListed: true, valuesReadable: true }).state, INDICATOR_STATE.VERIFIED);
  assert.equal(classifyIndicatorState({ ...base, studyListed: true, plotVisible: true }).state, INDICATOR_STATE.VERIFIED);
  assert.equal(classifyIndicatorState({ ...base, errorMessage: "dialog failed" }).state, INDICATOR_STATE.FAILED);
  assert.equal(classifyIndicatorState({ ...base, premiumBlocked: true }).state, INDICATOR_STATE.UNAVAILABLE);
  assert.deepEqual([...INDICATOR_STATES].sort(), [...Object.values(INDICATOR_STATE)].sort());
});

test("2. Locally calculated indicator is never reported as a chart study", () => {
  const localOnly = classifyIndicatorState({ locallyCalculated: true, selectionSucceeded: false });
  assert.equal(localOnly.state, INDICATOR_STATE.FAILED);
  assert.equal(localOnly.chartVerified, false);
  assert.equal(localOnly.chartApplied, false);
  assert.equal(localOnly.locallyAvailable, true);
  assert.match(localOnly.evidence.join(" "), /locally/);

  const both = classifyIndicatorState({
    locallyCalculated: true,
    studyListed: true,
    valuesReadable: true
  });
  assert.equal(both.chartVerified, true);
  assert.equal(both.locallyCalculated, true);
});

test("3. Report uses study list, legend display and automation evidence together", () => {
  const state = {
    indicatorStates: [
      { name: "EMA (20, close)", values: ["103.32"], status: "LOADED" },
      { name: "RSI (14, close)", values: ["∅"], status: "LOADING" }
    ],
    visibleIndicators: ["EMA (20, close): 103.32", "RSI (14, close) (loading)"],
    indicatorEvidence: [
      { name: "MACD", selectionSucceeded: true, plotVisible: false },
      { name: "Supertrend", premiumBlocked: true }
    ]
  };
  const report = buildIndicatorVerificationReport([
    "EMA",
    { name: "RSI", locallyCalculated: true },
    "MACD",
    { name: "Supertrend" },
    { name: "Bollinger Bands", requested: false }
  ], state);

  assert.equal(report.reports[0].state, INDICATOR_STATE.VERIFIED);
  assert.equal(report.reports[0].chartVerified, true);
  assert.equal(report.reports[1].state, INDICATOR_STATE.APPLIED);
  assert.equal(report.reports[1].locallyAvailable, true);
  assert.equal(report.reports[1].chartVerified, false);
  assert.equal(report.reports[2].state, INDICATOR_STATE.LOADING);
  assert.equal(report.reports[3].state, INDICATOR_STATE.UNAVAILABLE);
  assert.equal(report.reports[4].state, INDICATOR_STATE.NOT_REQUESTED);
  assert.equal(report.counts.VERIFIED, 1);
  assert.equal(indicatorMatchesName("EMA (20, close)", "EMA"), true);
  assert.equal(indicatorMatchesName("EMA", "RSI"), false);
});
