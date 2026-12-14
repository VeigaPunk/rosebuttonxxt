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

test("a page outside the extension gets a clear namespace failure", () => {
  assert.equal(resolveNamespace({}), null);
  assert.throws(() => createPanelApi({}), /WebExtension namespace is unavailable/);
});
