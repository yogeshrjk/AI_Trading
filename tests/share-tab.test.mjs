import test from "node:test";
import assert from "node:assert/strict";
import { requestBrowserTab, verifyBrowserTab, captureFullTabFrame } from "../sidepanel/capture.mjs";

test("Share tab requests Chrome's picker directly and rejects non-tab surfaces", async () => {
  const calls = [];
  const track = { getSettings: () => ({ displaySurface: "browser" }) };
  const tab = { getVideoTracks: () => [track] };
  const promise = requestBrowserTab({ getDisplayMedia(options) {
    calls.push(options);
    return Promise.resolve(tab);
  } });
  assert.deepEqual(calls, [{ audio: false, video: { displaySurface: "browser" },
    monitorTypeSurfaces: "exclude", selfBrowserSurface: "exclude", surfaceSwitching: "exclude" }]);
  assert.equal(verifyBrowserTab(await promise), track);

  let stopped = false;
  const screen = { getVideoTracks: () => [{ getSettings: () => ({ displaySurface: "monitor" }) }],
    getTracks: () => [{ stop: () => { stopped = true; } }] };
  assert.throws(() => verifyBrowserTab(screen), /Choose Chrome Tab/);
  assert.equal(stopped, true);
});

test("full visible tab is drawn to one bounded JPEG", () => {
  const draws = [];
  const video = { readyState: 2, videoWidth: 1920, videoHeight: 1080 };
  const canvas = { width: 0, height: 0, getContext: () => ({
    drawImage: (...args) => draws.push(args),
    getImageData: (x) => ({ data: x < 800 ? [10, 10, 10] : [200, 200, 200] })
  }), toDataURL: () => "data:image/jpeg;base64,dGVzdA==" };
  assert.equal(captureFullTabFrame(video, canvas).data, "dGVzdA==");
  assert.deepEqual(draws, [[video, 0, 0, 1600, 900]]);
});

test("worker starts analysis without desktopCapture IDs and recovers status during loading", async () => {
  const calls = [], stored = {}, tabMessages = [];
  let offscreenPresent = false, listener, onClosedListener;
  const event = (set) => ({ addListener(callback) { set(callback); } });
  const panel = { id: "test-extension", url: "chrome-extension://test-extension/sidepanel/panel.html" };
  const offscreen = { id: "test-extension", url: "chrome-extension://test-extension/offscreen/offscreen.html" };
  const request = (message, sender = panel) => new Promise((resolve) => listener(
    { target: "worker", ...message }, sender, resolve));
  globalThis.chrome = {
    runtime: {
      id: "test-extension", getURL: (path) => `chrome-extension://test-extension/${path}`,
      onInstalled: event(() => {}), onStartup: event(() => {}),
      onMessage: event((fn) => { listener = fn; }),
      getContexts: async () => offscreenPresent ? [{}] : [],
      sendMessage: async (message) => {
        if (message.target === "offscreen" && message.type === "GET_STATUS") {
          throw new Error("Still loading");
        }
        if (message.target === "offscreen" && message.type === "START_CAPTURE") {
          calls.push(["capture", message.sessionId, message.key, message.streamId]);
          return { ok: true, status: { phase: "MONITORING", connection: "CONNECTING" } };
        }
        return { ok: true };
      }
    },
    tabs: {
      query: async () => [{ id: 7 }],
      sendMessage: async (tabId, message) => {
        tabMessages.push([tabId, message]);
        return { ok: true };
      }
    },
    sidePanel: { setPanelBehavior: async (config) => calls.push(config),
      onClosed: event((fn) => { onClosedListener = fn; }) },
    storage: {
      onChanged: event(() => {}),
      local: { setAccessLevel: async () => {}, get: async () => ({ geminiKey: "test-key-123456789" }) },
      session: {
        get: async (keys) => Array.isArray(keys)
          ? Object.fromEntries(keys.map((key) => [key, stored[key]])) : { [keys]: stored[keys] },
        set: async (values) => { Object.assign(stored, values); },
        remove: async (keys) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key];
        }
      }
    },
    offscreen: {
      createDocument: async () => { offscreenPresent = true; },
      closeDocument: async () => { offscreenPresent = false; }
    }
  };
  try {
    await import("../background/service-worker.js?share-test");
    assert.equal((await request({ type: "GET_STATUS" })).status.phase, "IDLE");
    const sharing = await request({ type: "START_CAPTURE" });
    assert.equal(sharing.status.phase, "MONITORING");
    assert.equal(sharing.sessionId, stored.monitor.id);
    assert.equal(onClosedListener, undefined);
    assert.deepEqual(calls.find((call) => Array.isArray(call) && call[0] === "capture"),
      ["capture", stored.monitor.id, "test-key-123456789", undefined]);
    assert.equal((await request({ type: "GET_STATUS" })).status.connection, "CONNECTING");
    assert.deepEqual(await request({ type: "CHECK_CONTEXT", sessionId: stored.monitor.id }, offscreen),
      { ok: true, allowed: true });
    assert.equal((await request({ type: "STOP" })).ok, true);
    assert.equal(offscreenPresent, false);
    assert.ok(
      tabMessages.some(([, message]) => message.type === "CANCEL_TV_AUTOMATION"),
      "Stopping must cancel any in-flight chart automation"
    );
  } finally { delete globalThis.chrome; }
});
