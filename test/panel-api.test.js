import assert from "node:assert/strict";
import test from "node:test";
import { KEY, MSG } from "../src/lib/messages.js";
import { createPanelApi, resolveNamespace } from "../src/ui/extension-api.js";

function event() {
  const listeners = new Set();
  return {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    emit: (...args) => [...listeners].forEach((listener) => listener(...args)),
    get size() { return listeners.size; },
  };
}

test("the Firefox namespace wins and state messages use the shared contract", async () => {
  const sent = [];
  const browser = {
    runtime: { sendMessage: (message) => { sent.push(message); return { on: true }; } },
    storage: { session: { get: async () => ({}) }, onChanged: event() },
  };
  const chrome = { runtime: { sendMessage: () => { throw new Error("wrong namespace"); } } };
  const api = createPanelApi({ browser, chrome });
  assert.equal(resolveNamespace({ browser, chrome }), browser);
  assert.deepEqual(await api.getState(), { on: true });
  await api.setOn(false);
  assert.deepEqual(sent, [{ type: MSG.GET_STATE }, { type: MSG.SET_ON, on: false }]);
});

test("session reads include last result and per-tab state, and changes filter other areas", async () => {
  const changed = event();
  let requested;
  const api = createPanelApi({
    browser: {
      storage: {
        session: { get: async (keys) => { requested = keys; return { [KEY.LAST]: { kind: "error" } }; } },
        onChanged: changed,
      },
    },
  });
  assert.deepEqual(await api.readSession(), { [KEY.LAST]: { kind: "error" } });
  assert.deepEqual(requested, [KEY.LAST, KEY.STATE]);
  const seen = [];
  const disconnect = api.onSessionChanged((changes) => seen.push(changes));
  changed.emit({ other: {} }, "local");
  changed.emit({ [KEY.LAST]: { newValue: null } }, "session");
  assert.equal(seen.length, 1);
  assert.equal(seen[0][KEY.LAST].newValue, null);
  disconnect();
  assert.equal(changed.size, 0);
});

test("the toolbar shortcut is discovered without making Android commands mandatory", async () => {
  const withCommands = createPanelApi({
    browser: {
      commands: { getAll: async () => [{ name: "other", shortcut: "Alt+X" }, { name: "toggle-picker", shortcut: "Alt+Shift+R" }] },
    },
  });
  assert.equal(await withCommands.toggleShortcut(), "Alt+Shift+R");
  const withoutCommands = createPanelApi({ browser: {} });
  assert.equal(await withoutCommands.toggleShortcut(), "");
});

test("tab activation and window focus request the front tab state again", async () => {
  const activated = event();
  const focused = event();
  const sent = [];
  const namespace = {
    runtime: { sendMessage: (message) => { sent.push(message); return { on: false, tabId: 7 }; } },
    tabs: { onActivated: activated },
    windows: { onFocusChanged: focused, WINDOW_ID_NONE: -1 },
  };
  const api = createPanelApi({ browser: namespace });
  const seen = [];
  const disconnect = api.onFrontTabChanged(() => {
    seen.push(api.getState());
  });

  activated.emit({ tabId: 8, windowId: 1 });
  focused.emit(1);
  focused.emit(-1);
  assert.deepEqual(await Promise.all(seen), [{ on: false, tabId: 7 }, { on: false, tabId: 7 }]);
  assert.deepEqual(sent, [{ type: MSG.GET_STATE }, { type: MSG.GET_STATE }]);

  disconnect();
  activated.emit({ tabId: 9, windowId: 1 });
  focused.emit(1);
  assert.equal(sent.length, 2, "the returned cleanup removes both browser listeners");
  assert.equal(activated.size, 0);
  assert.equal(focused.size, 0);
});

test("front-tab tracking also works without optional tabs or windows events", () => {
  const api = createPanelApi({ browser: {} });
  assert.doesNotThrow(() => api.onFrontTabChanged(() => {})());
});

test("a page outside the extension gets a clear namespace failure", () => {
  assert.equal(resolveNamespace({}), null);
  assert.throws(() => createPanelApi({}), /WebExtension namespace is unavailable/);
});
