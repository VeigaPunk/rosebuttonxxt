// The classic picker repeats message types from src/lib/messages.js because it cannot
// import. This test keeps the literals, the sync marker and the classic-script shape in
// agreement with the contract.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { MSG, PICKER_SCRIPT } from "../src/lib/messages.js";

const pickerUrl = new URL("../src/content/picker.js", import.meta.url);
const source = readFileSync(pickerUrl, "utf8");

function loadPicker() {
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, console };
  const before = Object.keys(sandbox).sort();
  vm.runInNewContext(source, sandbox, { filename: "src/content/picker.js" });
  return { picker: module.exports, sandbox, before };
}

test("the picker script path is the contract's classic script", () => {
  assert.equal(PICKER_SCRIPT, "src/content/picker.js");
});

test("picker message literals equal messages.js", () => {
  const { picker } = loadPicker();
  assert.deepEqual(
    { ...picker.MESSAGES },
    {
      PICK: MSG.PICK,
      PICKER_OFF: MSG.PICKER_OFF,
      ENABLE: MSG.ENABLE,
      DISABLE: MSG.DISABLE,
    },
  );
});

test("every rbx: literal in the picker is a declared message type", () => {
  const declared = new Set([MSG.PICK, MSG.PICKER_OFF, MSG.ENABLE, MSG.DISABLE]);
  const literals = new Set();
  for (const match of source.matchAll(/["'`](rbx:[^"'`\\\s]+)["'`]/g)) literals.add(match[1]);
  assert.deepEqual([...literals].sort(), [...declared].sort());
});

test("the picker is a classic IIFE with a symbol marker and no module syntax", () => {
  assert.doesNotMatch(source, /^\s*(?:import|export)\s/m);
  assert.match(source, /Symbol\.for\("rosebuttonxxt\.picker\.v1"\)/);
  // Only the symbol-keyed marker is written; no named window/global property is created.
  assert.doesNotMatch(source, /(?:window|globalThis)\.[A-Za-z_$][\w$]*\s*=/);
});

test("loading through the CommonJS branch does not install anything or add globals", () => {
  const { picker, sandbox, before } = loadPicker();
  assert.equal(typeof picker.install, "function");
  assert.deepEqual(Object.keys(sandbox).sort(), before);
  // The CJS branch is the only one that can run without a document; it must not boot.
  assert.equal(sandbox.document, undefined);
});

test("the picker never asks the browser to load a font", () => {
  assert.doesNotMatch(source, /document\.fonts\.load/);
  assert.doesNotMatch(source, /@font-face\s*\{/);
});

test("re-injection and enable/disable keep one controller and one listener set", () => {
  const added = [];
  let aborted = 0;
  let messageListener = null;
  let messageListeners = 0;

  class FakeAbortController {
    constructor() {
      this.signal = { aborted: false };
    }

    abort() {
      aborted += 1;
      this.signal.aborted = true;
    }
  }

  const sandbox = {
    document: {},
    console,
    AbortController: FakeAbortController,
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener(type) {
      added.push(type);
    },
    chrome: {
      runtime: {
        onMessage: {
          addListener(listener) {
            messageListener = listener;
            messageListeners += 1;
          },
        },
        sendMessage() {
          return Promise.resolve({ ok: true });
        },
      },
    },
  };
  const keysBefore = Object.keys(sandbox).sort();
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "src/content/picker.js" });
  const marker = 'globalThis[Symbol.for("rosebuttonxxt.picker.v1")]';
  const first = vm.runInContext(marker, sandbox);
  assert.equal(typeof first, "object");
  assert.equal(first.version, 1);
  assert.equal(messageListeners, 1);
  // Installation adds a symbol-keyed handle, not a named window/global property.
  assert.deepEqual(Object.keys(sandbox).sort(), keysBefore);

  // The background injects and sends `rbx:enable` after every navigation; a second
  // injection must only reuse the controller.
  vm.runInContext(source, sandbox, { filename: "src/content/picker.js" });
  const second = vm.runInContext(marker, sandbox);
  assert.equal(second, first);
  assert.equal(messageListeners, 1);
  assert.equal(added.length, 0);

  messageListener({ type: MSG.ENABLE });
  assert.deepEqual(added.slice().sort(), [
    "blur",
    "click",
    "dblclick",
    "keydown",
    "pagehide",
    "pointercancel",
    "pointerdown",
    "pointermove",
    "pointerup",
  ].sort());
  const count = added.length;
  messageListener({ type: MSG.ENABLE });
  assert.equal(added.length, count);
  messageListener({ type: MSG.DISABLE });
  assert.equal(aborted, 1);
  first.disable();
  assert.equal(aborted, 1);
});

test("disable removes iframe load listeners and releases frames whose removeEventListener throws", () => {
  let observerCallback = null;
  let messageListener = null;
  const listeners = {};
  const doc = {
    nodeType: 9,
    querySelectorAll(selector) {
      return selector === "iframe" ? [frameA, frameB] : [];
    },
  };
  const makeFrame = (throwOnRemove) => {
    const added = new Map();
    const removed = [];
    return {
      nodeType: 1,
      localName: "iframe",
      removed,
      added,
      addEventListener(type, fn) { added.set(type, fn); },
      removeEventListener(type, fn) {
        removed.push(fn);
        if (throwOnRemove) throw new Error("frame detached");
        added.delete(type);
      },
    };
  };
  const frameA = makeFrame(false);
  const frameB = makeFrame(true);

  const sandbox = {
    document: doc,
    console,
    AbortController,
    MutationObserver: class {
      constructor(callback) { observerCallback = callback; }
      observe() {}
      disconnect() {}
    },
    addEventListener(type, fn) { listeners[type] = fn; },
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { messageListener = fn; } },
        sendMessage() { return Promise.resolve({ ok: true }); },
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "src/content/picker.js" });
  messageListener({ type: MSG.ENABLE });
  // Iframes that appear while the picker is armed are tracked through the observer.
  observerCallback([{ removedNodes: [], addedNodes: [frameA, frameB] }]);

  assert.equal(frameA.added.get("load") !== undefined, true);
  assert.equal(frameB.added.get("load") !== undefined, true);

  // Removing a frame whose removeEventListener throws still forgets it and releases it.
  observerCallback([{ removedNodes: [frameB], addedNodes: [] }]);
  assert.equal(frameB.removed.length, 1);
  observerCallback([{ removedNodes: [frameB], addedNodes: [] }]);
  assert.equal(frameB.removed.length, 1, "frameB was removed from frameControls");

  // Re-add frameB so disable itself meets a throwing removeEventListener.
  observerCallback([{ removedNodes: [], addedNodes: [frameB] }]);
  messageListener({ type: MSG.DISABLE });
  assert.equal(frameA.removed.length, 1, "disable removes frameA's load listener");
  assert.equal(frameA.added.has("load"), false);
  assert.equal(frameB.removed.length, 2, "a throwing listener removal still releases the control");

  messageListener({ type: MSG.DISABLE });
  assert.equal(frameA.removed.length, 1, "the frame map was cleared, so a second disable is a no-op");
});
