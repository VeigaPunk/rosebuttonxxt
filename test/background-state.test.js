import assert from "node:assert/strict";
import test from "node:test";
import { createBackground, injectionReason, navigationReason, turnOnHint } from "../src/background.js";
import { KEY, MSG, PANEL_PAGE, PICKER_SCRIPT } from "../src/lib/messages.js";

function event() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) { listeners.push(listener); },
    emit(...args) { return listeners.map((listener) => listener(...args)); },
  };
}

function fakeApi({ initialSession = {}, active = { id: 7, windowId: 2, active: true, url: "https://one.test/a" } } = {}) {
  const session = structuredClone(initialSession);
  const calls = [];
  const writes = [];
  const events = {
    action: event(), command: event(), updated: event(), removed: event(), message: event(),
  };
  const api = {
    surface: "sidePanel",
    session,
    calls,
    writes,
    events,
    storage: {
      session: {
        async get(key) { return { [key]: structuredClone(session[key]) }; },
        async set(values) {
          writes.push(structuredClone(values));
          Object.assign(session, structuredClone(values));
        },
      },
    },
    action: {
      onClicked: events.action,
      async setBadgeText(value) { calls.push(["badge", value]); },
    },
    commands: { onCommand: events.command },
    scripting: {
      async executeScript(value) { calls.push(["inject", value]); },
    },
    tabs: {
      onUpdated: events.updated,
      onRemoved: events.removed,
      async get(tabId) {
        if (tabId !== active.id) throw new Error("No tab");
        return { ...active };
      },
      async query() { return [{ ...active }]; },
      async sendMessage(tabId, message) { calls.push(["tell", tabId, message.type]); },
      async captureVisibleTab() { throw new Error("not used"); },
    },
    runtime: {
      onMessage: events.message,
      getURL(path) { return `chrome-extension://fixture/${path}`; },
    },
    openPanel(options) {
      calls.push(["open", options]);
      return Promise.resolve(api.surface === "tab" ? { id: 99 } : undefined);
    },
  };
  return api;
}

// Each event has one listener; invoke it directly so the callback belongs to this request.
function request(api, value, sender = {}) {
  return new Promise((resolve) => {
    const returned = api.events.message.listeners[0](value, sender, resolve);
    assert.equal(returned, true);
  });
}

test("toolbar opens inside the gesture, turns one tab on, then cleanly off", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  const tab = { id: 7, windowId: 2, active: true, url: "https://one.test/a" };
  api.events.action.emit(tab);
  assert.deepEqual(api.calls[0], ["open", { windowId: 2 }], "openPanel is called before any asynchronous injection");
  assert.deepEqual(await background.stateForTab(7), { on: true, tabId: 7, surface: "sidePanel" });
  assert.deepEqual(api.calls.find(([name]) => name === "inject"), ["inject", { target: { tabId: 7, allFrames: true }, files: [PICKER_SCRIPT] }]);
  assert.deepEqual(api.session[KEY.STATE].tabs, { "7": true });
  assert.ok(api.calls.some(([name, value]) => name === "badge" && value.text === "ON" && value.tabId === 7));
  assert.ok(api.calls.some(([name, , type]) => name === "tell" && type === MSG.ENABLE));

  api.events.action.emit(tab);
  assert.deepEqual(await background.stateForTab(7), { on: false, tabId: 7, surface: "sidePanel" });
  assert.deepEqual(api.session[KEY.STATE].tabs, {});
  assert.ok(api.calls.some(([name, value]) => name === "badge" && value.text === ""));
  assert.ok(api.calls.some(([name, , type]) => name === "tell" && type === MSG.DISABLE));
});

test("toggle-picker command follows the same action path", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  const tab = { id: 7, windowId: 2, url: "https://one.test/a" };
  api.events.command.emit("toggle-picker", tab);
  assert.deepEqual(api.calls[0], ["open", { windowId: 2 }], "the command opens the panel inside the gesture");
  assert.equal((await background.stateForTab(7)).on, true);
  api.events.command.emit("another-command", tab);
  assert.equal((await background.stateForTab(7)).on, true);
});

test("injection refusal produces an off state and a user-worded reason", async () => {
  const api = fakeApi();
  let attempts = 0;
  api.scripting.executeScript = async () => { attempts += 1; throw new Error("Cannot access a chrome:// URL"); };
  const background = createBackground(api);
  api.events.action.emit({ id: 7, windowId: 2, url: "chrome://settings" });
  const state = await background.stateForTab(7);
  assert.equal(state.on, false);
  assert.match(state.reason, /cannot read this page/i);
  assert.match(state.reason, /toolbar button/i);
  assert.deepEqual(api.session[KEY.STATE].tabs, {});
  assert.equal(attempts, 1);
  assert.equal(api.calls.some(([name, , type]) => name === "tell" && type === MSG.DISABLE), false, "a refused injection has no document to notify");
});

test("same-origin navigation re-injects; another origin turns off with a reason", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  await background.toggle({ id: 7, windowId: 2, url: "https://one.test/a" });
  api.events.updated.emit(7, { status: "complete", url: "https://one.test/b" }, { id: 7, windowId: 2, url: "https://one.test/b" });
  assert.equal((await background.stateForTab(7)).on, true);
  assert.equal(api.calls.filter(([name]) => name === "inject").length, 2);
  api.events.updated.emit(7, { url: "https://two.test/" }, { id: 7, windowId: 2, url: "https://two.test/" });
  const state = await background.stateForTab(7);
  assert.equal(state.on, false);
  assert.equal(state.reason, navigationReason());
  assert.equal(api.calls.filter(([name]) => name === "inject").length, 2);
  assert.equal(api.calls.some(([name, , type]) => name === "tell" && type === MSG.DISABLE), false, "the cross-origin document must not receive a disable message");
});

test("a loading event without a url leaves the tab on and injects nothing", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  await background.toggle({ id: 7, windowId: 2, url: "https://one.test/a" });
  const injections = api.calls.filter(([name]) => name === "inject").length;
  api.events.updated.emit(7, { status: "loading" }, { id: 7, windowId: 2, url: "https://one.test/a" });
  assert.deepEqual(await background.stateForTab(7), { on: true, tabId: 7, surface: "sidePanel" });
  assert.equal(api.calls.filter(([name]) => name === "inject").length, injections);
});

test("a refused re-injection clears badge and persisted on state", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  await background.toggle({ id: 7, windowId: 2, url: "https://one.test/a" });
  api.scripting.executeScript = async () => { throw new Error("The tab cannot be scripted"); };
  api.events.updated.emit(7, { status: "complete" }, { id: 7, windowId: 2, url: "https://one.test/b" });
  const state = await background.stateForTab(7);
  assert.equal(state.on, false);
  assert.equal(state.reason, navigationReason());
  assert.notEqual(state.reason, injectionReason(new Error("The tab cannot be scripted")));
  assert.equal(api.calls.some(([name, , type]) => name === "tell" && type === MSG.DISABLE), false, "a document whose injection failed must not receive a disable message");
  assert.deepEqual(api.calls.at(-1), ["badge", { tabId: 7, text: "" }]);
  assert.ok(api.calls.some(([name, value]) => name === "badge" && value.text === ""));
});

test("panel switch on after a navigation keeps the navigation reason when injection fails", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  const sender = { tab: { id: 7, windowId: 2, active: true, url: "https://one.test/b" } };
  await background.toggle({ id: 7, windowId: 2, url: "https://one.test/a" });
  api.scripting.executeScript = async () => { throw new Error("Missing host permission for the tab"); };
  api.events.updated.emit(7, { status: "complete" }, { id: 7, windowId: 2, url: "https://one.test/b" });
  assert.equal((await background.stateForTab(7)).reason, navigationReason());

  const refused = await request(api, { type: MSG.SET_ON, on: true }, sender);
  assert.equal(refused.on, false);
  assert.equal(refused.reason, navigationReason());
  assert.doesNotMatch(refused.reason, /cannot read this page/i);

  // Cross-origin navigation keeps its own reason (and toolbar hint) too.
  api.events.updated.emit(7, { url: "https://two.test/" }, { id: 7, windowId: 2, url: "https://two.test/" });
  const crossReason = navigationReason(turnOnHint("sidePanel"));
  assert.equal((await background.stateForTab(7)).reason, crossReason);
  const refusedCross = await request(api, { type: MSG.SET_ON, on: true }, sender);
  assert.equal(refusedCross.reason, crossReason);
  assert.match(refusedCross.reason, /toolbar button/i);
});

test("a session state restores reasons, origins, targets and the panel tab", async () => {
  const reason = "Rosebutton turned off when this tab loaded another page.";
  const initialSession = {
    [KEY.STATE]: {
      tabs: { "8": true },
      reasons: { "7": reason },
      origins: { "7": "https://one.test", "8": "https://one.test" },
      targets: { "2": 7 },
      panelTab: 99,
    },
  };
  const api = fakeApi({ initialSession });
  const background = createBackground(api);

  assert.deepEqual(
    await background.stateForTab(7),
    { on: false, tabId: 7, surface: "sidePanel", reason },
  );
  const panel = { tab: { id: 99, windowId: 2, url: "moz-extension://fixture/src/panel.html" } };
  assert.deepEqual(
    await request(api, { type: MSG.GET_STATE }, panel),
    { on: false, tabId: 7, surface: "sidePanel", reason },
  );
  // The stored panelTab matched the sender, so resolving the target rewrote nothing.
  assert.equal(api.writes.length, 0);

  const injections = api.calls.filter(([name]) => name === "inject").length;
  api.events.updated.emit(8, { url: "https://two.test/" }, { id: 8, windowId: 2, url: "https://two.test/" });
  assert.deepEqual(
    await background.stateForTab(8),
    { on: false, tabId: 8, surface: "sidePanel", reason: navigationReason() },
  );
  assert.equal(api.calls.filter(([name]) => name === "inject").length, injections);
  assert.deepEqual(api.session[KEY.STATE].tabs, {});
});

test("a failing badge does not fail turning a tab on", async () => {
  const api = fakeApi();
  api.action.setBadgeText = async () => {
    throw new Error("This browser has no badge.");
  };
  const background = createBackground(api);
  const state = await background.toggle({ id: 7, windowId: 2, url: "https://one.test/a" });
  assert.deepEqual(state, { on: true, tabId: 7, surface: "sidePanel" });
  assert.deepEqual(api.session[KEY.STATE].tabs, { "7": true });
  assert.ok(api.calls.some(([name, , type]) => name === "tell" && type === MSG.ENABLE));
});

test("Android leaves the page alone on toggles and raises the panel only for picks", async () => {
  const api = fakeApi();
  api.surface = "tab";
  const background = createBackground(api);
  const tab = { id: 7, windowId: 2, active: true, url: "https://one.test/a" };
  const opens = () => api.calls.filter(([name]) => name === "open");
  const fontPick = () => request(api, {
    type: MSG.PICK,
    kind: "font",
    report: { text: "Rose", chars: 4, truncated: false, runs: [], notes: [] },
  }, { tab });

  api.events.action.emit(tab);
  assert.deepEqual(opens(), [], "turning on never opens the panel synchronously");
  assert.deepEqual(await background.stateForTab(7), { on: true, tabId: 7, surface: "tab" });
  assert.deepEqual(opens(), [], "turning on leaves the user on the page");
  assert.equal(api.session[KEY.STATE].panelTab, undefined);

  assert.equal((await fontPick()).ok, true);
  assert.deepEqual(opens(), [["open", { tabId: null }]], "the first pick opens the panel");
  assert.equal(api.session[KEY.STATE].panelTab, 99);

  api.events.action.emit(tab);
  assert.deepEqual(await background.stateForTab(7), { on: false, tabId: 7, surface: "tab" });
  assert.deepEqual(opens(), [["open", { tabId: null }]], "turning off never opens the panel");
  api.events.action.emit(tab);
  assert.deepEqual(await background.stateForTab(7), { on: true, tabId: 7, surface: "tab" });
  assert.deepEqual(opens(), [["open", { tabId: null }]], "turning on again leaves the page alone");
  assert.equal((await fontPick()).ok, true);
  assert.deepEqual(opens(), [["open", { tabId: null }], ["open", { tabId: 99 }]], "a later pick raises the existing panel");
});

test("a panel tab sender without a tracked target answers no tab and queries nothing", async () => {
  const api = fakeApi();
  let queries = 0;
  api.tabs.query = async () => {
    queries += 1;
    return [{ id: 7, windowId: 2, active: true }];
  };
  const background = createBackground(api);
  const sender = { tab: { id: 99, windowId: 2, url: "moz-extension://fixture/src/panel.html" } };
  const state = await request(api, { type: MSG.GET_STATE }, sender);
  assert.equal(state.on, false);
  assert.equal(state.tabId, null);
  assert.equal(state.surface, "sidePanel");
  assert.match(state.reason, /no current tab/i);
  const off = await request(api, { type: MSG.SET_ON, on: true }, sender);
  assert.equal(off.tabId, null);
  assert.equal(off.on, false);
  assert.equal(queries, 0);
  assert.equal(background.onTabs.size, 0);
});

test("picker-off from a tab that is off changes nothing", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  const reply = await request(api, { type: MSG.PICKER_OFF }, { tab: { id: 7, windowId: 2 } });
  assert.deepEqual(reply, { ok: true });
  assert.equal(background.onTabs.size, 0);
  assert.equal(api.session[KEY.STATE], undefined);
  assert.equal(api.calls.length, 0);
});

test("session state is restored before a navigation event", async () => {
  const api = fakeApi({ initialSession: { [KEY.STATE]: { tabs: { "7": true } } } });
  const background = createBackground(api);
  assert.deepEqual(background.onTabs, new Set());
  api.events.updated.emit(7, { status: "complete" }, { id: 7, windowId: 2, url: "https://one.test/b" });
  assert.equal((await background.stateForTab(7)).on, true);
  assert.equal(api.calls.filter(([name]) => name === "inject").length, 1);
});

test("get-state and set-on reply with the documented State shape", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  assert.deepEqual(await request(api, { type: MSG.GET_STATE }), { on: false, tabId: 7, surface: "sidePanel" });
  assert.deepEqual(await request(api, { type: MSG.SET_ON, on: true }), { on: true, tabId: 7, surface: "sidePanel" });
  assert.deepEqual(await request(api, { type: MSG.SET_ON, on: false }), { on: false, tabId: 7, surface: "sidePanel" });
  assert.equal(background.onTabs.size, 0);
});

test("Android panel keeps its tracked target across Fenix's different tab window ids", async () => {
  const active = { id: 99, windowId: 15, active: true, url: "moz-extension://fixture/src/panel.html" };
  const api = fakeApi({ active });
  api.surface = "tab";
  api.runtime.getURL = (path) => `moz-extension://fixture/${path}`;
  const background = createBackground(api);
  const webTab = { id: 7, windowId: 2, active: false, url: "https://one.test/" };
  api.tabs.get = async (tabId) => tabId === 7 ? { ...webTab } : { ...active };
  await background.toggle(webTab);
  const sender = { tab: active };
  assert.deepEqual(await request(api, { type: MSG.GET_STATE }, sender), { on: true, tabId: 7, surface: "tab" });
  assert.equal((await request(api, { type: MSG.SET_ON, on: false }, sender)).tabId, 7);
});

test("tab removal and Esc clear per-tab state", async () => {
  const api = fakeApi();
  const background = createBackground(api);
  await background.toggle({ id: 7, windowId: 2, url: "https://one.test/" });
  const reply = await request(api, { type: MSG.PICKER_OFF }, { tab: { id: 7, windowId: 2 } });
  assert.deepEqual(reply, { ok: true });
  assert.equal((await background.stateForTab(7)).on, false);
  assert.deepEqual(api.session[KEY.STATE].tabs, {});
  await background.toggle({ id: 7, windowId: 2, url: "https://one.test/" });
  api.events.removed.emit(7);
  await background.stateForTab(7);
  assert.deepEqual(api.session[KEY.STATE].tabs, {});
});

test("a tab surface has no toolbar button or shortcut to point at", async () => {
  assert.match(turnOnHint("sidePanel"), /toolbar button/);
  assert.equal(turnOnHint("sidebar"), turnOnHint("sidePanel"));
  assert.doesNotMatch(turnOnHint("tab"), /toolbar|shortcut/i);

  const api = fakeApi();
  api.surface = "tab";
  api.scripting.executeScript = async () => { throw new Error("Missing host permission for the tab"); };
  const background = createBackground(api);
  api.events.action.emit({ id: 7, windowId: 2, url: "https://one.test/a" });
  const state = await background.stateForTab(7);
  assert.equal(state.reason, injectionReason(new Error("Missing host permission for the tab"), turnOnHint("tab")));
  assert.match(state.reason, /Extensions/);
});

test("origin and error wording helpers do not leak implementation text", () => {
  assert.match(injectionReason(new Error("Missing host permission for the tab")), /protected/);
  assert.doesNotMatch(injectionReason(new Error("Missing host permission for the tab")), /Missing host/);
  assert.ok(PANEL_PAGE.endsWith("panel.html"));
});
