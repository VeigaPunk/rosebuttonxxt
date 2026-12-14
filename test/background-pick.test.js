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
