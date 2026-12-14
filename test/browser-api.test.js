// Unit tests for the WebExtension facade: deterministic namespaces fake the
// Chrome/Edge side panel, the Firefox desktop sidebar and Firefox for Android's
// missing surfaces, so routing, promise normalization and every forwarded call
// are covered without a browser.

import assert from "node:assert/strict";
import { test } from "node:test";
import { api, createBrowserApi, resolveNamespace } from "../src/lib/browser-api.js";
import { PANEL_PAGE } from "../src/lib/messages.js";

function eventStub() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
  };
}

function areaStub(calls, name) {
  const data = {};
  const record = (method, args) => calls.push([`storage.${name}.${method}`, ...args]);
  return {
    data,
    async get(...args) {
      record("get", args);
      return { ...data };
    },
    async set(items) {
      record("set", [items]);
      Object.assign(data, items);
    },
    async remove(...args) {
      record("remove", args);
      for (const key of Array.isArray(args[0]) ? args[0] : [args[0]]) delete data[key];
    },
    async clear() {
      record("clear", []);
      for (const key of Object.keys(data)) delete data[key];
    },
    onChanged: eventStub(),
  };
}

/**
 * A namespace shaped by the surface it exposes. `firefox` adds the Firefox-only
 * `runtime.getBrowserInfo`; `sidePanel` and `sidebar` add the two surfaces.
 * Android is Firefox without either surface.
 */
function makeNamespace({ firefox = false, sidePanel = false, sidebar = false } = {}) {
  const calls = [];
  const ns = {
    calls,
    runtime: {
      id: firefox ? "rosebutton@rosebuttonxxt" : "abcdefghijklmnop",
      onMessage: eventStub(),
      getURL: (path) => `${firefox ? "moz-extension://uuid" : "chrome-extension://id"}/${path}`,
      async sendMessage(...args) {
        calls.push(["runtime.sendMessage", ...args]);
        return { ok: true };
      },
    },
    storage: {
      local: areaStub(calls, "local"),
      session: areaStub(calls, "session"),
      onChanged: eventStub(),
    },
    tabs: {
      async get(tabId) {
        calls.push(["tabs.get", tabId]);
        return { id: tabId, windowId: 4 };
      },
      async query(queryInfo) {
        calls.push(["tabs.query", queryInfo]);
        return [{ id: 1, active: true }];
      },
      async create(properties) {
        calls.push(["tabs.create", properties]);
        return { id: 9, ...properties };
      },
      async update(tabId, properties) {
        calls.push(["tabs.update", tabId, properties]);
        return { id: tabId, ...properties };
      },
      async sendMessage(...args) {
        calls.push(["tabs.sendMessage", ...args]);
        return { ok: true };
      },
      async captureVisibleTab(...args) {
        calls.push(["tabs.captureVisibleTab", ...args]);
        return "data:image/png;base64,AAAA";
      },
      onUpdated: eventStub(),
      onRemoved: eventStub(),
    },
    scripting: {
      async executeScript(injection) {
        calls.push(["scripting.executeScript", injection]);
        return [{ frameId: 0, result: 1 }];
      },
    },
    action: {
      async setBadgeText(details) {
        calls.push(["action.setBadgeText", details]);
      },
      onClicked: eventStub(),
    },
    commands: { onCommand: eventStub() },
  };
  if (firefox) {
    ns.runtime.getBrowserInfo = async () => ({ name: "Firefox", version: "140.0" });
  }
  if (sidePanel) {
    ns.sidePanel = {
      async open(options) {
        calls.push(["sidePanel.open", options]);
      },
    };
  }
  if (sidebar) {
    ns.sidebarAction = {
      async open() {
        calls.push(["sidebarAction.open"]);
      },
    };
  }
  return ns;
}

test("the namespace resolver prefers browser over chrome", () => {
  const browser = { name: "browser" };
  const chrome = { name: "chrome" };
  assert.equal(resolveNamespace({ browser, chrome }), browser);
  assert.equal(resolveNamespace({ chrome }), chrome);
  assert.equal(resolveNamespace({}), null);
  assert.throws(() => createBrowserApi(null), TypeError);
});

test("the facade identifies each engine from APIs, never the user agent", () => {
  const chromium = makeNamespace({ sidePanel: true });
  chromium.navigator = { userAgent: "Mozilla/5.0 Gecko/20100101 Firefox/140.0" };
  const chromeApi = createBrowserApi(chromium);
  assert.equal(chromeApi.isFirefox, false);
  assert.equal(chromeApi.hasSidePanel, true);
  assert.equal(chromeApi.hasSidebar, false);
  assert.equal(chromeApi.surface, "sidePanel");

  const desktop = makeNamespace({ firefox: true, sidebar: true });
  desktop.navigator = { userAgent: "Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36" };
  const firefoxApi = createBrowserApi(desktop);
  assert.equal(firefoxApi.isFirefox, true);
  assert.equal(firefoxApi.hasSidePanel, false);
  assert.equal(firefoxApi.hasSidebar, true);
  assert.equal(firefoxApi.surface, "sidebar");

  const android = makeNamespace({ firefox: true });
  const androidApi = createBrowserApi(android);
  assert.equal(androidApi.isFirefox, true);
  assert.equal(androidApi.hasSidePanel, false);
  assert.equal(androidApi.hasSidebar, false);
  assert.equal(androidApi.surface, "tab");

  // sidebarAction alone is enough to recognize Firefox desktop.
  const legacy = createBrowserApi(makeNamespace({ sidebar: true }));
  assert.equal(legacy.isFirefox, true);
  assert.equal(legacy.surface, "sidebar");
});

test("Chromium opens the side panel with the window id, inside the gesture", async () => {
  const ns = makeNamespace({ sidePanel: true });
  const facade = createBrowserApi(ns);
  const opening = facade.openPanel({ windowId: 7 });
  // The backend call has already happened before any await: sidePanel.open must
  // run inside the toolbar click's user gesture.
  assert.deepEqual(ns.calls, [["sidePanel.open", { windowId: 7 }]]);
  assert.ok(opening instanceof Promise);
  await opening;
  assert.equal(ns.calls.some(([name]) => name === "tabs.create"), false);

  await facade.openPanel();
  assert.deepEqual(ns.calls.at(-1), ["sidePanel.open", {}]);
});

test("Firefox desktop opens the sidebar and ignores the window id", async () => {
  const ns = makeNamespace({ firefox: true, sidebar: true });
  const facade = createBrowserApi(ns);
  await facade.openPanel({ windowId: 3 });
  assert.deepEqual(ns.calls, [["sidebarAction.open"]]);
});

test("Firefox for Android opens the panel page in a normal tab", async () => {
  const ns = makeNamespace({ firefox: true });
  const facade = createBrowserApi(ns);
  const tab = await facade.openPanel({ windowId: 3 });
  const expectedUrl = `moz-extension://uuid/${PANEL_PAGE}`;
  assert.deepEqual(ns.calls, [["tabs.create", { url: expectedUrl }]]);
  assert.equal(tab.url, expectedUrl);
});

test("Firefox for Android reuses its panel tab and falls back to a new one", async () => {
  const ns = makeNamespace({ firefox: true });
  const facade = createBrowserApi(ns);
  const panelUrl = `moz-extension://uuid/${PANEL_PAGE}`;

  const reused = await facade.openPanel({ tabId: 42 });
  assert.deepEqual(ns.calls, [["tabs.update", 42, { active: true }]]);
  assert.deepEqual(reused, { id: 42, active: true });
  assert.equal(ns.calls.some(([name]) => name === "tabs.create"), false);

  ns.calls.length = 0;
  ns.tabs.update = async (tabId, properties) => {
    ns.calls.push(["tabs.update", tabId, properties]);
    throw new Error("the panel tab is gone");
  };
  const created = await facade.openPanel({ tabId: 42 });
  assert.deepEqual(ns.calls, [
    ["tabs.update", 42, { active: true }],
    ["tabs.create", { url: panelUrl }],
  ]);
  assert.equal(created.url, panelUrl);

  ns.calls.length = 0;
  await facade.openPanel({ tabId: "42" });
  assert.deepEqual(ns.calls, [["tabs.create", { url: panelUrl }]]);
});

test("synchronous throws and missing APIs become rejections, never call-site throws", async () => {
  const boom = (label) => () => {
    throw new Error(`${label} exploded`);
  };
  const ns = makeNamespace({ sidePanel: true });
  ns.sidePanel.open = boom("sidePanel.open");
  ns.scripting.executeScript = boom("executeScript");
  ns.tabs.get = boom("tabs.get");
  ns.tabs.query = boom("tabs.query");
  ns.tabs.create = boom("tabs.create");
  ns.tabs.sendMessage = boom("sendMessage");
  ns.tabs.captureVisibleTab = boom("captureVisibleTab");
  ns.action.setBadgeText = boom("setBadgeText");
  ns.storage.local.set = boom("storage.set");
  ns.storage.session.get = boom("storage.get");
  ns.runtime.sendMessage = boom("runtime.sendMessage");
  const facade = createBrowserApi(ns);

  const cases = [
    ["executeScript", () => facade.scripting.executeScript({}), /executeScript exploded/],
    ["tabs.get", () => facade.tabs.get(1), /tabs\.get exploded/],
    ["tabs.query", () => facade.tabs.query({}), /tabs\.query exploded/],
    ["tabs.create", () => facade.tabs.create({}), /tabs\.create exploded/],
    ["tabs.sendMessage", () => facade.tabs.sendMessage(1, {}), /sendMessage exploded/],
    ["captureVisibleTab", () => facade.tabs.captureVisibleTab(), /captureVisibleTab exploded/],
    ["setBadgeText", () => facade.action.setBadgeText({ text: "ON" }), /setBadgeText exploded/],
    ["storage.set", () => facade.storage.local.set({ a: 1 }), /storage\.set exploded/],
    ["storage.get", () => facade.storage.session.get("a"), /storage\.get exploded/],
    ["runtime.sendMessage", () => facade.runtime.sendMessage({}), /runtime\.sendMessage exploded/],
    ["openPanel", () => facade.openPanel({ windowId: 1 }), /sidePanel\.open exploded/],
  ];
  for (const [label, call, pattern] of cases) {
    let promise;
    assert.doesNotThrow(() => {
      promise = call();
    }, label);
    assert.ok(promise instanceof Promise, label);
    await assert.rejects(promise, pattern, label);
  }

  // A missing group rejects deterministically instead of throwing a TypeError.
  delete ns.scripting;
  delete ns.action;
  const partial = createBrowserApi(ns);
  await assert.rejects(partial.scripting.executeScript({}), /no executeScript API/);
  await assert.rejects(partial.action.setBadgeText({ text: "ON" }), /no setBadgeText API/);
  assert.equal(partial.action.onClicked, null);
});

test("openPanel rejects when the tab surface cannot build the panel URL", async () => {
  const ns = makeNamespace({ firefox: true });
  ns.runtime.getURL = () => {
    throw new Error("no getURL");
  };
  const facade = createBrowserApi(ns);
  let opening;
  assert.doesNotThrow(() => {
    opening = facade.openPanel();
  });
  assert.ok(opening instanceof Promise);
  await assert.rejects(opening, /no getURL/);
});

test("synchronous return values and rejected promises keep their promise shape", async () => {
  const ns = makeNamespace();
  ns.tabs.get = (tabId) => ({ id: tabId });
  ns.storage.session.get = () => ({ "rbx:last": 1 });
  ns.runtime.sendMessage = (message) => ({ echoed: message });
  const facade = createBrowserApi(ns);
  assert.deepEqual(await facade.tabs.get(5), { id: 5 });
  assert.deepEqual(await facade.storage.session.get("rbx:last"), { "rbx:last": 1 });
  assert.deepEqual(await facade.runtime.sendMessage("ping"), { echoed: "ping" });

  ns.scripting.executeScript = async () => {
    throw new Error("blocked by policy");
  };
  await assert.rejects(facade.scripting.executeScript({}), /blocked by policy/);
});

test("storage areas forward every call and expose the browser's events", async () => {
  const ns = makeNamespace();
  const facade = createBrowserApi(ns);
  assert.equal(facade.storage.onChanged, ns.storage.onChanged);

  const items = { "rbx:last": { kind: "pixel" } };
  await facade.storage.session.set(items);
  assert.deepEqual(await facade.storage.session.get("rbx:last"), items);
  await facade.storage.session.remove("rbx:last");
  await facade.storage.local.set(items);
  await facade.storage.local.clear();
  assert.deepEqual(ns.calls, [
    ["storage.session.set", items],
    ["storage.session.get", "rbx:last"],
    ["storage.session.remove", "rbx:last"],
    ["storage.local.set", items],
    ["storage.local.clear"],
  ]);
});

test("tabs forward get, query, create, sendMessage and captureVisibleTab", async () => {
  const ns = makeNamespace();
  const facade = createBrowserApi(ns);
  assert.deepEqual(await facade.tabs.get(3), { id: 3, windowId: 4 });
  assert.deepEqual(await facade.tabs.query({ active: true, currentWindow: true }), [
    { id: 1, active: true },
  ]);
  assert.deepEqual(await facade.tabs.create({ url: "about:blank" }), {
    id: 9,
    url: "about:blank",
  });
  assert.deepEqual(await facade.tabs.sendMessage(3, { type: "rbx:enable" }), { ok: true });
  assert.deepEqual(
    await facade.tabs.sendMessage(3, { type: "rbx:enable" }, { frameId: 2 }),
    { ok: true },
  );
  assert.equal(await facade.tabs.captureVisibleTab(), "data:image/png;base64,AAAA");
  await facade.tabs.captureVisibleTab(7);
  await facade.tabs.captureVisibleTab(7, { format: "jpeg", quality: 50 });
  await facade.tabs.captureVisibleTab(null, { format: "png" });
  await facade.tabs.captureVisibleTab(undefined, { format: "png" });

  assert.deepEqual(ns.calls.slice(0, 5), [
    ["tabs.get", 3],
    ["tabs.query", { active: true, currentWindow: true }],
    ["tabs.create", { url: "about:blank" }],
    ["tabs.sendMessage", 3, { type: "rbx:enable" }],
    ["tabs.sendMessage", 3, { type: "rbx:enable" }, { frameId: 2 }],
  ]);
  assert.deepEqual(ns.calls.slice(5), [
    ["tabs.captureVisibleTab"],
    ["tabs.captureVisibleTab", 7],
    ["tabs.captureVisibleTab", 7, { format: "jpeg", quality: 50 }],
    ["tabs.captureVisibleTab", null, { format: "png" }],
    ["tabs.captureVisibleTab", null, { format: "png" }],
  ]);
  assert.equal(facade.tabs.onUpdated, ns.tabs.onUpdated);
  assert.equal(facade.tabs.onRemoved, ns.tabs.onRemoved);
});

test("scripting, action, commands and runtime forward calls and listeners", async () => {
  const ns = makeNamespace();
  const facade = createBrowserApi(ns);
  const injection = {
    target: { tabId: 3, allFrames: true },
    files: ["src/content/picker.js"],
  };
  assert.deepEqual(await facade.scripting.executeScript(injection), [
    { frameId: 0, result: 1 },
  ]);
  await facade.action.setBadgeText({ tabId: 3, text: "ON" });
  assert.deepEqual(ns.calls, [
    ["scripting.executeScript", injection],
    ["action.setBadgeText", { tabId: 3, text: "ON" }],
  ]);
  assert.equal(facade.action.onClicked, ns.action.onClicked);
  assert.equal(facade.commands.onCommand, ns.commands.onCommand);
  assert.equal(facade.runtime.onMessage, ns.runtime.onMessage);
  assert.equal(facade.storage.onChanged, ns.storage.onChanged);
});

test("runtime exposes the extension id, getURL and sendMessage", async () => {
  const ns = makeNamespace({ sidePanel: true });
  const facade = createBrowserApi(ns);
  assert.equal(facade.runtime.id, "abcdefghijklmnop");
  assert.equal(facade.runtime.getURL(PANEL_PAGE), `chrome-extension://id/${PANEL_PAGE}`);
  const message = { type: "rbx:get-state" };
  assert.deepEqual(await facade.runtime.sendMessage(message), { ok: true });
  assert.deepEqual(ns.calls, [["runtime.sendMessage", message]]);
});

test("the facade builds synchronously and the real api is null under Node", () => {
  assert.equal(api, null);
  assert.equal(resolveNamespace(), null);
  const ns = makeNamespace({ sidePanel: true });
  const facade = createBrowserApi(ns);
  assert.equal(typeof facade.openPanel, "function");
  assert.equal(facade.tabs.onUpdated, ns.tabs.onUpdated);
});
