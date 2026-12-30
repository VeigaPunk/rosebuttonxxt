import assert from "node:assert/strict";
import test from "node:test";
import { createBackground } from "../src/background.js";
import { KEY, MSG, PICKER_SCRIPT } from "../src/lib/messages.js";

function event() {
  let listener = null;
  return { addListener(value) { listener = value; }, get listener() { return listener; } };
}

function fixture() {
  const session = {};
  const calls = [];
  const events = { action: event(), command: event(), updated: event(), removed: event(), message: event() };
  const api = {
    surface: "sidePanel",
    storage: { session: {
      async get(key) { return { [key]: session[key] }; },
      async set(values) { Object.assign(session, structuredClone(values)); },
    } },
    action: { onClicked: events.action, async setBadgeText() {} },
    commands: { onCommand: events.command },
    scripting: { async executeScript(options) {
      assert.deepEqual(options, { target: { tabId: 1, allFrames: true }, files: [PICKER_SCRIPT] });
    } },
    tabs: {
      onUpdated: events.updated, onRemoved: events.removed,
      async query() { return [{ id: 1, windowId: 3, active: true, url: "https://one.test/" }]; },
      async get() { return { id: 1, windowId: 3, active: true, url: "https://one.test/" }; },
      async sendMessage() {},
      async captureVisibleTab(windowId, options) {
        calls.push(["capture", windowId, options]);
        return "data:image/png;base64,Zml4dHVyZQ==";
      },
    },
    runtime: { onMessage: events.message, getURL: (path) => `chrome-extension://id/${path}` },
    openPanel() { return Promise.resolve(); },
  };
  const sender = { tab: { id: 1, windowId: 3, url: "https://one.test/" } };
  const request = (value, from = sender) => new Promise((resolve) => {
    assert.equal(events.message.listener(value, from, resolve), true);
  });
  return { api, session, calls, request, sender };
}

const point = { x: 12, y: 20 };
const viewport = { width: 800, height: 600 };
const pick = { type: MSG.PICK, kind: "pixel", point, viewport, dpr: 2, visualScale: 1 };

test("pixel picks capture, sample, store PixelResult and reply with it", async () => {
  const { api, session, calls, request } = fixture();
  let observed;
  const background = createBackground(api, {
    now: () => 123456,
    async samplePixel(dataUrl, message) {
      observed = { dataUrl, message };
      return { rgba: [1, 2, 3, 255], point, device: { x: 24, y: 40 }, scale: 2 };
    },
  });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const reply = await request(pick);
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.result, { kind: "pixel", at: 123456, rgba: [1, 2, 3, 255], point, device: { x: 24, y: 40 }, scale: 2 });
  assert.deepEqual(session[KEY.LAST], reply.result);
  assert.deepEqual(calls, [["capture", 3, { format: "png" }]]);
  assert.equal(observed.dataUrl, "data:image/png;base64,Zml4dHVyZQ==");
  assert.equal(observed.message, pick);
});

test("font picks store FontResult without taking a screenshot", async () => {
  const { api, session, calls, request } = fixture();
  const background = createBackground(api, { now: () => 99 });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const report = { text: "Rose", chars: 4, truncated: false, runs: [], notes: [] };
  const reply = await request({ type: MSG.PICK, kind: "font", report });
  assert.deepEqual(reply, { ok: true, result: { kind: "font", at: 99, report } });
  assert.deepEqual(session[KEY.LAST], reply.result);
  assert.equal(calls.length, 0);
});

test("mapping or capture failure stores ErrorResult and replies ok false", async () => {
  const { api, session, request } = fixture();
  const background = createBackground(api, {
    now: () => 456,
    async samplePixel() { throw new Error("Cannot determine: the screenshot size does not match the viewport. Try again."); },
  });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const reply = await request(pick);
  assert.equal(reply.ok, false);
  assert.match(reply.message, /screenshot size/);
  assert.deepEqual(session[KEY.LAST], { kind: "error", at: 456, tool: "pixel", message: reply.message });
});

test("an unmappable sub-frame point fails before capture instead of guessing", async () => {
  const { api, session, calls, request } = fixture();
  const background = createBackground(api, { now: () => 789 });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const reply = await request({ ...pick, error: "The frame boundary is cross-origin; the pixel cannot be mapped." });
  assert.equal(reply.ok, false);
  assert.equal(calls.length, 0);
  assert.deepEqual(session[KEY.LAST], { kind: "error", at: 789, tool: "pixel", message: reply.message });
});

test("a pixel pick from a tab that is no longer in front fails without capturing", async () => {
  const { api, session, calls, request } = fixture();
  const background = createBackground(api, { now: () => 321 });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const reply = await request(
    pick,
    { tab: { id: 1, windowId: 3, active: false, url: "https://one.test/" } },
  );
  assert.equal(reply.ok, false);
  assert.match(reply.message, /not in front/);
  assert.equal(calls.length, 0);
  assert.deepEqual(session[KEY.LAST], {
    kind: "error",
    at: 321,
    tool: "pixel",
    message: reply.message,
  });
});

test("a font pick without a usable report stores a font error and captures nothing", async () => {
  for (const report of [undefined, {}, { runs: "not an array" }]) {
    const { api, session, calls, request } = fixture();
    const background = createBackground(api, { now: () => 77 });
    await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
    const reply = await request({ type: MSG.PICK, kind: "font", report });
    assert.equal(reply.ok, false);
    assert.match(reply.message, /no font report/i);
    assert.equal(calls.length, 0);
    assert.deepEqual(session[KEY.LAST], {
      kind: "error",
      at: 77,
      tool: "font",
      message: reply.message,
    });
  }
});

test("a pick from an off tab is refused and cannot overwrite rbx:last", async () => {
  const { api, session, calls, request } = fixture();
  createBackground(api);
  const reply = await request(pick);
  assert.equal(reply.ok, false);
  assert.match(reply.message, /off/);
  assert.equal(session[KEY.LAST], undefined);
  assert.equal(calls.length, 0);
});

test("oversized font reports fail with a readable reason instead of a storage quota error", async () => {
  const { api, session, request } = fixture();
  let lastWrites = 0;
  api.storage.session.set = async (values) => {
    if (values[KEY.LAST]) {
      lastWrites += 1;
      // Any real quota error is only acceptable if it happens on a tiny error record, never here.
      assert.ok(JSON.stringify(values[KEY.LAST]).length < 1024);
      session[KEY.LAST] = values[KEY.LAST];
    }
  };
  const background = createBackground(api, { now: () => 10 });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const report = { text: "x".repeat(1024 * 1024 + 100), chars: 1024 * 1024 + 100, truncated: false, runs: [], notes: [] };
  const reply = await request({ type: MSG.PICK, kind: "font", report });
  assert.equal(reply.ok, false);
  assert.equal(reply.message, "The font report is too large to save. Select less text and click again.");
  assert.equal(lastWrites, 1);
  assert.equal(session[KEY.LAST].message, reply.message);
});

test("a pixel pick re-checks the live tab before and after capture", async () => {
  // Not in front at the live read: no capture at all.
  const before = fixture();
  let active = false;
  before.api.tabs.get = async () => ({ id: 1, windowId: 3, active });
  const bgBefore = createBackground(before.api, { now: () => 1 });
  await bgBefore.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const replyBefore = await before.request(pick);
  assert.equal(replyBefore.ok, false);
  assert.match(replyBefore.message, /not in front/);
  assert.equal(before.calls.length, 0);

  // Active when queued, switches away while captureVisibleTab encodes: never sampled.
  const during = fixture();
  active = true;
  let sampled = false;
  during.api.tabs.get = async () => ({ id: 1, windowId: 3, active });
  during.api.tabs.captureVisibleTab = async () => {
    active = false;
    return "data:image/png;base64,Zml4dHVyZQ==";
  };
  const bgDuring = createBackground(during.api, {
    async samplePixel() { sampled = true; return { rgba: [1, 2, 3, 255], point, device: { x: 0, y: 0 }, scale: 2 }; },
  });
  await bgDuring.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const replyDuring = await during.request(pick);
  assert.equal(replyDuring.ok, false);
  assert.match(replyDuring.message, /this tab is not in front any more/);
  assert.equal(sampled, false);
  assert.equal(during.session[KEY.LAST].message, replyDuring.message);
});

test("turning the picker off is not queued behind an in-flight pixel capture", async () => {
  const { api, session, request } = fixture();
  let releaseCapture;
  const gate = new Promise((resolve) => { releaseCapture = resolve; });
  let captures = 0;
  api.tabs.captureVisibleTab = async () => {
    captures += 1;
    if (captures === 1) await gate;
    return "data:image/png;base64,Zml4dHVyZQ==";
  };
  const background = createBackground(api, {
    async samplePixel(_data, message) {
      return { rgba: [1, 2, 3, 255], point: message.point, device: { x: 0, y: 0 }, scale: 2 };
    },
  });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const first = request(pick);
  // Let the first pick reach captureVisibleTab.
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(captures, 1);

  const off = await Promise.race([
    request({ type: MSG.PICKER_OFF }),
    new Promise((resolve) => setTimeout(() => resolve("timed out"), 200)),
  ]);
  assert.deepEqual(off, { ok: true });
  assert.equal((await background.stateForTab(1)).on, false);

  // Picker turned back on for another tab (or re-enabled): keep second pick on tab 1 off state.
  releaseCapture();
  const firstReply = await first;
  assert.equal(firstReply.ok, true, "the click was accepted while the tab was on");
  assert.equal(session[KEY.LAST].kind, "pixel");
});

test("an older slow pixel pick never replaces a newer result", async () => {
  const { api, session, request } = fixture();
  let releaseCapture;
  const gate = new Promise((resolve) => { releaseCapture = resolve; });
  api.tabs.captureVisibleTab = async () => {
    await gate;
    return "data:image/png;base64,Zml4dHVyZQ==";
  };
  const background = createBackground(api, {
    now: () => 555,
    async samplePixel(_data, message) {
      return { rgba: [1, 2, 3, 255], point: message.point, device: { x: 0, y: 0 }, scale: 2 };
    },
  });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const slowPixel = request(pick);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const fontReply = await request({ type: MSG.PICK, kind: "font", report: { text: "Rose", chars: 4, truncated: false, runs: [], notes: [] } });
  assert.equal(fontReply.ok, true);
  releaseCapture();
  const pixelReply = await slowPixel;
  assert.equal(pixelReply.ok, true, "the older pick still replies to its caller");
  assert.equal(session[KEY.LAST].kind, "font");
  assert.equal(session[KEY.LAST].report.text, "Rose");
});

test("two pixel picks of one tab keep click order even if the first decodes slowly", async () => {
  const { api, session, request } = fixture();
  let releaseFirstSample;
  const gate = new Promise((resolve) => { releaseFirstSample = resolve; });
  let samples = 0;
  api.tabs.captureVisibleTab = async () => "data:image/png;base64,Zml4dHVyZQ==";
  const background = createBackground(api, {
    now: () => 600,
    async samplePixel(_data, message) {
      samples += 1;
      if (samples === 1) await gate;
      return { rgba: [1, 2, 3, 255], point: message.point, device: { x: 0, y: 0 }, scale: 2 };
    },
  });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const first = request(pick);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const secondPick = { ...pick, point: { x: 40, y: 50 } };
  const second = request(secondPick);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(samples, 1, "the second capture waits for the first tab pick");
  releaseFirstSample();
  await Promise.all([first, second]);
  assert.deepEqual(session[KEY.LAST].point, secondPick.point);
});

test("a pick whose page is left while its pixels are captured reports nothing", async () => {
  const { api, session, request } = fixture();
  let sampled = false;
  let loading;
  api.tabs.onUpdated = { addListener(listener) { loading = () => listener(1, { status: "loading" }, { id: 1, windowId: 3 }); } };
  api.tabs.captureVisibleTab = async () => {
    loading();
    return "data:image/png;base64,Zml4dHVyZQ==";
  };
  const background = createBackground(api, {
    async samplePixel() { sampled = true; return { rgba: [1, 2, 3, 255], point: pick.point, device: { x: 0, y: 0 }, scale: 2 }; },
  });
  await background.toggle({ id: 1, windowId: 3, url: "https://one.test/" });
  const reply = await request(pick);
  assert.equal(reply.ok, false);
  assert.match(reply.message, /the page changed/);
  assert.equal(sampled, false);
  assert.equal(session[KEY.LAST], undefined);
});
