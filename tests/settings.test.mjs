import test from "node:test";
import assert from "node:assert/strict";

function panelDocument() {
  const nodes = new Map();
  const getElementById = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", textContent: "", type: "password", hidden: false, disabled: false,
      handlers: {}, classList: { toggle() {} },
      addEventListener(event, callback) { this.handlers[event] = callback; }, setAttribute(name, value) { this[name] = value; }
    });
    return nodes.get(id);
  };
  const video = getElementById("tab-video");
  video.pause = () => {};
  const canvas = getElementById("work-canvas");
  canvas.width = canvas.height = 0;
  return { nodes, getElementById };
}

test("API key is saved, reopened, and removed inside the sidebar", async () => {
  const original = {
    chrome: globalThis.chrome, document: globalThis.document, window: globalThis.window,
    setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval
  };
  const local = {};
  let openedOtherTab = false;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  globalThis.window = { addEventListener: () => {} };
  globalThis.chrome = {
    runtime: {
      sendMessage: async () => ({ ok: true, status: { phase: "IDLE", direction: "WAIT" } }),
      onMessage: { addListener: () => {} },
      openOptionsPage: () => { openedOtherTab = true; }
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async () => ({ geminiKey: local.geminiKey }),
        set: async ({ geminiKey }) => { local.geminiKey = geminiKey; },
        remove: async () => { delete local.geminiKey; }
      },
      onChanged: { addListener: () => {} }
    }
  };
  try {
    globalThis.document = panelDocument();
    await import("../sidepanel/panel.js?key-first-open");
    await new Promise((resolve) => setImmediate(resolve));
    const first = document.getElementById;
    first("settings").handlers.click();
    assert.equal(first("settings-view").hidden, false);
    assert.equal(first("settings")["aria-label"], "Back to dashboard");
    assert.equal(openedOtherTab, false);
    assert.equal(first("key-state").textContent, "No key saved");
    first("api-key").value = "sample-test-key-123456";
    await first("save-key").handlers.click();
    assert.equal(local.geminiKey, "sample-test-key-123456");
    assert.equal(first("api-key").value, "");
    assert.match(first("key-state").textContent, /Saved/);

    globalThis.document = panelDocument();
    await import("../sidepanel/panel.js?key-second-open");
    await new Promise((resolve) => setImmediate(resolve));
    const second = document.getElementById;
    second("settings").handlers.click();
    assert.match(second("key-state").textContent, /Saved/);
    await second("remove-key").handlers.click();
    assert.equal(local.geminiKey, undefined);
    assert.equal(second("key-state").textContent, "No key saved");
    assert.equal(openedOtherTab, false);
  } finally {
    globalThis.chrome = original.chrome;
    globalThis.document = original.document;
    globalThis.window = original.window;
    globalThis.setInterval = original.setInterval;
    globalThis.clearInterval = original.clearInterval;
  }
});

test("manifest CSP and host permissions allow both REST and WebSocket Google Gemini connections", async () => {
  const fs = await import("node:fs/promises");
  const manifestRaw = await fs.readFile(new URL("../manifest.json", import.meta.url), "utf-8");
  const manifest = JSON.parse(manifestRaw);

  const csp = manifest?.content_security_policy?.extension_pages || "";
  assert.ok(csp.includes("connect-src"), "CSP must declare connect-src");
  assert.ok(csp.includes("https://generativelanguage.googleapis.com"), "CSP connect-src must permit https://generativelanguage.googleapis.com for REST calls");
  assert.ok(csp.includes("wss://generativelanguage.googleapis.com"), "CSP connect-src must permit wss://generativelanguage.googleapis.com for WebSocket live stream");
  assert.ok(manifest?.host_permissions?.includes("https://generativelanguage.googleapis.com/*"), "host_permissions must permit generativelanguage");
});

test("UI exclusively uses Lucide icons and contains zero emojis", async () => {
  const fs = await import("node:fs/promises");
  const { LUCIDE_SVGS, getLucideSvg } = await import("../sidepanel/icons.js");

  const requiredIcons = [
    "zap", "bell", "bell-off", "settings", "arrow-left",
    "refresh-cw", "x", "brain", "trending-up", "trending-down",
    "trophy", "circle-x", "ban", "clock", "check-circle",
    "flag", "alert-triangle", "minus-circle", "sparkles", "bar-chart-2"
  ];

  for (const name of requiredIcons) {
    assert.ok(LUCIDE_SVGS[name], `Lucide SVG for "${name}" must be defined`);
    const svg = getLucideSvg(name);
    assert.ok(svg.includes("<svg"), `getLucideSvg("${name}") must return SVG tag`);
    assert.ok(svg.includes(`lucide-${name}`), `SVG must contain lucide-${name} class`);
    assert.ok(svg.includes('viewBox="0 0 24 24"'), "SVG must have standard 24x24 viewBox");
  }

  // Regex matching emojis and emoji pictographs
  const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}\u{2300}-\u{23FF}\u{2B50}\u{25B6}\u{25C0}\u{2714}\u{2716}\u{2705}\u{274C}\u{274E}\u{2728}\u{1F504}\u{1F50D}\u{1F514}\u{2699}\u{26A1}\u{1F9E0}\u{1F50E}\u{1F4CA}]/gu;

  const html = await fs.readFile(new URL("../sidepanel/panel.html", import.meta.url), "utf-8");
  const js = await fs.readFile(new URL("../sidepanel/panel.js", import.meta.url), "utf-8");
  const offscreen = await fs.readFile(new URL("../offscreen/offscreen.js", import.meta.url), "utf-8");
  const core = await fs.readFile(new URL("../shared/core.mjs", import.meta.url), "utf-8");
  const decoder = await fs.readFile(new URL("../shared/quote-decoder.mjs", import.meta.url), "utf-8");
  const hook = await fs.readFile(new URL("../content/page-hook.js", import.meta.url), "utf-8");

  assert.equal(html.match(emojiRegex), null, "panel.html must not contain any emojis");
  assert.match(html, /id="settings" class="settings-button" aria-label="Settings"/);
  assert.doesNotMatch(html, /class="bottom-nav"|>Market<|>Signals<|>Risk<|id="nav-settings"/);
  assert.equal((html.match(/id="freshness"/g) || []).length, 1);
  assert.ok(html.indexOf("id=\"stop\"") < html.indexOf("id=\"freshness\"") &&
    html.indexOf("id=\"freshness\"") < html.indexOf("id=\"live-feed-card\""),
  "Last analyzed frame belongs directly below Stop sharing.");
  assert.doesNotMatch(html, /id="instruction"/);
  const diagnostics = html.slice(html.indexOf('<details class="diagnostics">'), html.indexOf("</details>", html.indexOf('<details class="diagnostics">')));
  assert.doesNotMatch(diagnostics, /id="freshness"/);
  assert.equal(js.match(emojiRegex), null, "panel.js must not contain any emojis");
  assert.equal(offscreen.match(emojiRegex), null, "offscreen.js must not contain any emojis");
  assert.equal(core.match(emojiRegex), null, "core.mjs must not contain any emojis");
  assert.equal(decoder.match(emojiRegex), null, "quote-decoder.mjs must not contain any emojis");
  assert.equal(hook.match(emojiRegex), null, "page-hook.js must not contain any emojis");
});


