import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createBackground } from "../src/background.js";
import { KEY, MSG } from "../src/lib/messages.js";
import { byClass, flush, makeDocument } from "./ui-render.test.js";

function panelDocument() {
  const document = makeDocument();
  const body = document.createElement("body");
  const bySelector = new Map([
    ["[data-result]", document.createElement("main")],
    ["[data-picker-toggle]", document.createElement("input")],
    ["[data-switch-word]", document.createElement("span")],
    ["[data-panel-status]", document.createElement("p")],
    ["[data-announce]", document.createElement("p")],
    ["[data-shortcut-help]", document.createElement("p")],
  ]);
  for (const element of bySelector.values()) body.appendChild(element);
  document.body = body;
  document.querySelector = (selector) => bySelector.get(selector) ?? null;
  bySelector.get("[data-result]").querySelector = () => null;
  return {
    document,
    result: bySelector.get("[data-result]"),
    toggle: bySelector.get("[data-picker-toggle]"),
    switchWord: bySelector.get("[data-switch-word]"),
    status: bySelector.get("[data-panel-status]"),
    announcer: bySelector.get("[data-announce]"),
    shortcutHelp: bySelector.get("[data-shortcut-help]"),
  };
}

function childNodes(element) {
  return element._children ?? element.childNodes ?? [];
}

let mountSeq = 0;

async function mountPanel(sendMessage, options = {}) {
  const dom = panelDocument();
  const hadDocument = Object.hasOwn(globalThis, "document");
  const hadBrowser = Object.hasOwn(globalThis, "browser");
  const previousDocument = globalThis.document;
  const previousBrowser = globalThis.browser;
  const storageListeners = new Set();
  const focusListeners = new Set();
  const restoreGlobals = () => {
    if (hadDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
    if (hadBrowser) globalThis.browser = previousBrowser;
    else delete globalThis.browser;
  };

  globalThis.document = dom.document;
  globalThis.browser = {
    runtime: { sendMessage },
    storage: {
      session: { get: options.readSession ?? (async () => ({})) },
      onChanged: {
        addListener(fn) { storageListeners.add(fn); },
        removeListener(fn) { storageListeners.delete(fn); },
      },
    },
    commands: options.commands ?? { getAll: async () => [] },
    tabs: { onActivated: { addListener() {}, removeListener() {} } },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: {
        addListener(fn) { focusListeners.add(fn); },
        removeListener(fn) { focusListeners.delete(fn); },
      },
    },
  };

  mountSeq += 1;
  try {
    await import(new URL(`../src/panel.js?mount=${mountSeq}`, import.meta.url).href);
    await flush();
    await flush();
  } catch (error) {
    restoreGlobals();
    throw error;
  }

  return {
    ...dom,
    emitStorage(changes) {
      for (const fn of [...storageListeners]) fn(changes, "session");
    },
    emitFocus(windowId = 1) {
      for (const fn of [...focusListeners]) fn(windowId);
    },
    async cleanup() {
      await flush();
      restoreGlobals();
    },
  };
}

function flipSwitch(dom, on) {
  dom.toggle.checked = on;
  dom.toggle.dispatchEvent({ type: "change" });
}

test("a get-state failure reply renders the real reason in the bad tone, not a plain Off state", async () => {
  const panel = await mountPanel(async (message) => {
    assert.equal(message.type, MSG.GET_STATE);
    return { ok: false, message: "Session storage could not be read" };
  });
  try {
    assert.equal(panel.toggle.checked, false);
    assert.match(panel.status.textContent, /Cannot read this tab's picker state: Session storage could not be read/);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.match(byClass(panel.result, "off-reason").textContent, /Session storage could not be read/);
    assert.notEqual(panel.status.textContent, "Off for this tab.");
  } finally {
    await panel.cleanup();
  }
});

test("a get-state failure reply without a message uses the fallback reason", async () => {
  const panel = await mountPanel(async () => ({ ok: false, message: "" }));
  try {
    assert.match(panel.status.textContent, /Cannot read this tab's picker state: The background could not complete the request\./);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
  } finally {
    await panel.cleanup();
  }
});

test("a failed set-on to On reports the failure and never announces Picker off", async () => {
  const panel = await mountPanel(async (message) => {
    if (message.type === MSG.GET_STATE) return { on: false, tabId: 7, surface: "sidePanel" };
    assert.deepEqual(message, { type: MSG.SET_ON, on: true });
    return { ok: false, message: "Session storage could not be written" };
  });
  try {
    assert.equal(panel.status.getAttribute("data-tone"), "off");

    flipSwitch(panel, true);
    assert.equal(panel.toggle.disabled, true);
    await flush();
    await flush();

    assert.equal(panel.toggle.disabled, false, "the switch is re-enabled after the failure");
    assert.equal(panel.toggle.checked, false);
    const reason = "Cannot turn on the picker: Session storage could not be written";
    assert.equal(panel.status.textContent, reason);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(byClass(panel.result, "off-reason").textContent, reason);
    assert.equal(panel.announcer.textContent, reason);
    assert.doesNotMatch(panel.announcer.textContent, /Picker off/);
  } finally {
    await panel.cleanup();
  }
});

test("a set-on failure reply without a message announces the fallback reason", async () => {
  const panel = await mountPanel(async (message) => {
    if (message.type === MSG.GET_STATE) return { on: true, tabId: 7, surface: "sidePanel" };
    return { ok: false };
  });
  try {
    assert.equal(panel.toggle.checked, true);

    flipSwitch(panel, false);
    await flush();
    await flush();

    const reason = "Cannot turn off the picker: The background could not complete the request.";
    assert.equal(panel.toggle.checked, true, "a failed turn-off keeps the last known On state");
    assert.equal(panel.switchWord.textContent, "On");
    assert.equal(panel.status.textContent, reason);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(panel.announcer.textContent, reason);
    assert.doesNotMatch(panel.announcer.textContent, /Picker off/);
  } finally {
    await panel.cleanup();
  }
});

test("normal State replies and rejected messages still render as before", async () => {
  let reply = { on: true, tabId: 7, surface: "sidePanel" };
  const panel = await mountPanel(async (message) => {
    if (message.type === MSG.GET_STATE) return reply;
    if (message.on) throw new Error("Background worker went away");
    return { on: false, tabId: 7, surface: "sidePanel", reason: "Turned off from the panel." };
  });
  try {
    assert.equal(panel.toggle.checked, true);
    assert.equal(panel.switchWord.textContent, "On");
    assert.equal(panel.status.getAttribute("data-tone"), "on");

    flipSwitch(panel, true);
    await flush();
    await flush();
    assert.equal(panel.status.textContent, "Cannot turn on the picker: Background worker went away");
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(panel.toggle.disabled, false);

    reply = { on: false, tabId: 7, surface: "sidePanel", reason: "Off for this tab." };
    flipSwitch(panel, false);
    await flush();
    await flush();
    assert.equal(panel.status.textContent, "Turned off from the panel.");
    assert.equal(panel.status.getAttribute("data-tone"), "off");
    assert.equal(panel.announcer.textContent, "Picker off. Turned off from the panel.");
  } finally {
    await panel.cleanup();
  }
});

test("the real background failure reply for broken session storage surfaces in the panel", async () => {
  let onMessage = null;
  const backgroundApi = {
    surface: "sidePanel",
    action: { onClicked: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      async query() { return [{ id: 7, windowId: 1, active: true }]; },
    },
    storage: {
      session: {
        async get() { throw new Error("Corrupted session storage"); },
        async set() {},
      },
    },
    runtime: {
      onMessage: {
        addListener(listener) { onMessage = listener; },
      },
    },
  };
  createBackground(backgroundApi);

  const panel = await mountPanel((message) => new Promise((resolve) => {
    onMessage(message, {}, resolve);
  }));
  try {
    assert.match(panel.status.textContent, /Cannot read this tab's picker state: Corrupted session storage/);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");

    flipSwitch(panel, true);
    await flush();
    await flush();
    assert.equal(panel.status.textContent, "Cannot turn on the picker: Corrupted session storage");
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(panel.announcer.textContent, "Cannot turn on the picker: Corrupted session storage");
    assert.equal(panel.toggle.disabled, false);
  } finally {
    await panel.cleanup();
  }
});

test("a failed turn-off (reply or rejection) never marks a still-armed picker Off", async () => {
  let failure = { ok: false, message: "Session storage is full" };
  const panel = await mountPanel(async (message) => {
    if (message.type === MSG.GET_STATE) return { on: true, tabId: 7, surface: "sidePanel" };
    if (typeof failure === "string") throw new Error(failure);
    return failure;
  });
  try {
    flipSwitch(panel, false);
    await flush();
    await flush();

    assert.equal(panel.toggle.checked, true, "picker is still armed, so the switch stays On");
    assert.equal(panel.status.textContent, "Cannot turn off the picker: Session storage is full");
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(panel.announcer.textContent, "Cannot turn off the picker: Session storage is full");
    assert.doesNotMatch(panel.announcer.textContent, /Picker off/);

    failure = "worker gone";
    flipSwitch(panel, false);
    await flush();
    await flush();

    assert.equal(panel.toggle.checked, true);
    assert.equal(panel.status.textContent, "Cannot turn off the picker: worker gone");
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(panel.announcer.textContent, "Cannot turn off the picker: worker gone");
  } finally {
    await panel.cleanup();
  }
});

test("a failed refresh preserves on, tabId and surface and announces the error", async () => {
  let fail = false;
  const panel = await mountPanel(async () => {
    if (fail) return { ok: false, message: "Background went away" };
    return { on: true, tabId: 7, surface: "tab" };
  });
  try {
    assert.equal(panel.toggle.checked, true);
    assert.match(panel.shortcutHelp.textContent, /Extensions/);

    fail = true;
    panel.emitStorage({ [KEY.STATE]: { newValue: {} } });
    await flush();
    await flush();

    assert.equal(panel.toggle.checked, true, "still armed on the last known state");
    assert.equal(panel.switchWord.textContent, "On");
    assert.match(panel.shortcutHelp.textContent, /Extensions/, "tabId/surface are preserved");
    assert.doesNotMatch(panel.shortcutHelp.textContent, /toolbar/i);
    assert.equal(panel.status.textContent, "Cannot read this tab's picker state: Background went away");
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.equal(panel.announcer.textContent, "Cannot read this tab's picker state: Background went away");
  } finally {
    await panel.cleanup();
  }
});

test("replies without a boolean on are rejected for both get-state and set-on", async () => {
  let badRefresh = false;
  const panel = await mountPanel(async (message) => {
    if (message.type === MSG.GET_STATE) {
      return badRefresh ? { ok: true } : { on: true, tabId: 7, surface: "sidePanel" };
    }
    return { ok: true, tabId: 7 };
  });
  try {
    badRefresh = true;
    panel.emitFocus(1);
    await flush();
    await flush();
    assert.equal(panel.toggle.checked, true);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.match(panel.status.textContent, /Cannot read this tab's picker state/);

    flipSwitch(panel, false);
    await flush();
    await flush();
    assert.equal(panel.toggle.checked, true);
    assert.equal(panel.status.getAttribute("data-tone"), "bad");
    assert.match(panel.status.textContent, /Cannot turn off the picker/);
    assert.doesNotMatch(panel.announcer.textContent, /Picker off/);
  } finally {
    await panel.cleanup();
  }
});

test("an unchanged state refresh keeps the result DOM (and focus) intact", async () => {
  const reply = { on: true, tabId: 7, surface: "sidePanel" };
  const panel = await mountPanel(async () => ({ ...reply }));
  try {
    const before = childNodes(panel.result);
    assert.ok(before.length > 0, "empty-state DOM is rendered initially");
    const announcerBefore = panel.announcer.textContent;

    panel.emitFocus(1);
    panel.emitStorage({ [KEY.STATE]: { newValue: { on: true, tabId: 7 } } });
    await flush();
    await flush();

    assert.equal(childNodes(panel.result).length, before.length);
    for (let index = 0; index < before.length; index += 1) {
      assert.equal(childNodes(panel.result)[index], before[index], "the very same DOM nodes are kept");
    }
    assert.equal(panel.announcer.textContent, announcerBefore);

    // An actual change in any displayed field still re-renders.
    reply.reason = "Updated reason";
    panel.emitFocus(1);
    await flush();
    await flush();
    assert.notEqual(childNodes(panel.result)[0], before[0], "changed state still re-renders");
  } finally {
    await panel.cleanup();
  }
});

test("the tab surface never advertises a toolbar button or Esc, and pre-fetch does not guess tab", async () => {
  let reply = { on: false, tabId: 7, surface: "tab", reason: "Picker is off." };
  const panel = await mountPanel(async () => reply);
  try {
    assert.doesNotMatch(panel.shortcutHelp.textContent, /toolbar/i);
    assert.doesNotMatch(panel.shortcutHelp.textContent, /Esc\b/);
    assert.match(panel.shortcutHelp.textContent, /Browser menu → Extensions → rosebutton/);

    const offInstructions = byClass(panel.result, "off-instructions").textContent;
    assert.match(offInstructions, /Browser menu → Extensions → rosebutton/);
    assert.doesNotMatch(offInstructions, /toolbar/i);

    reply = { on: true, tabId: 7, surface: "tab" };
    flipSwitch(panel, true);
    await flush();
    await flush();
    const hint = byClass(panel.result, "empty-hint").textContent;
    assert.match(hint, /Browser menu → Extensions → rosebutton/);
    assert.doesNotMatch(hint, /Esc\b/);
    assert.doesNotMatch(hint, /toolbar/i);
  } finally {
    await panel.cleanup();
  }

  const desktop = await mountPanel(async () => ({ on: false, tabId: 7, surface: "sidePanel" }), {
    commands: { getAll: async () => [{ name: "toggle-picker", shortcut: "Alt+Shift+R" }] },
  });
  try {
    assert.equal(desktop.shortcutHelp.textContent, "Toolbar or Alt+Shift+R also toggles this tab.");
    assert.match(byClass(desktop.result, "off-instructions").textContent, /toolbar button/);
  } finally {
    await desktop.cleanup();
  }
});

test("a desktop never flashes the Android wording before getState resolves", async () => {
  let resolveState;
  const pendingState = new Promise((resolve) => { resolveState = resolve; });
  const panel = await mountPanel((message) => {
    if (message.type === MSG.GET_STATE) return pendingState;
    throw new Error("unexpected message");
  });
  try {
    await flush();
    await flush();
    assert.doesNotMatch(panel.shortcutHelp.textContent, /Extensions/);
    assert.doesNotMatch(byClass(panel.result, "off-instructions").textContent, /Extensions/);

    resolveState({ on: false, tabId: 7, surface: "tab", reason: "Picker is off." });
    await flush();
    await flush();
    assert.match(panel.shortcutHelp.textContent, /Extensions/);
    assert.match(byClass(panel.result, "off-instructions").textContent, /Extensions/);
  } finally {
    await panel.cleanup();
  }
});

test("panel.html exposes the toggle as a named switch with a hidden state word", () => {
  const html = readFileSync(new URL("../src/panel.html", import.meta.url), "utf8");
  const inputTag = html.match(/<input\b[^>]*data-picker-toggle[^>]*>/)?.[0] ?? "";
  assert.match(inputTag, /\btype="checkbox"/);
  assert.match(inputTag, /\brole="switch"/);
  assert.match(inputTag, /\baria-label="Picker"/);

  const wordTag = html.match(/<span\b[^>]*data-switch-word[^>]*>/)?.[0] ?? "";
  assert.match(wordTag, /\baria-hidden="true"/);
});
