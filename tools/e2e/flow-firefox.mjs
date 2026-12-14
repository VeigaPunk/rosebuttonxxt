#!/usr/bin/env node
// Zero-dependency, real-Firefox end-to-end check of the whole rosebutton flow:
// toolbar button -> picker injected -> page click -> background report -> real sidebar.
//
// What this script does, in order:
//   1. re-executes itself under a private xvfb-run display (so no window appears on a desktop
//      and screenshots are deterministic), then builds the firefox target with
//      `node tools/build.mjs --target firefox --out /fast/scratch/rosebuttonxxt-surface/flow/dist-firefox`
//      and installs that built XPI temporarily with geckodriver;
//   2. serves one deterministic, self-contained fixture page from two loopback origins;
//   3. pins the real browser-action widget to the nav-bar and clicks it in the chrome context,
//      i.e. the same action.onClicked path a user takes; the extension's real sidebar must open
//      (SidebarController.isOpen + the extension's sidebar-action id) and the real panel page
//      inside it is inspected through its contentDocument (never a substitute ordinary tab);
//   4. clicks the known pixel and a preselected paragraph with trusted WebDriver pointer actions,
//      reads `rbx:last` from the extension's storage.session in the chrome context, and compares
//      the real sidebar DOM against the real cores imported under Node:
//        - pixel: headline, all 43 `.families [data-row-id]` rows and every quick answer;
//        - font: all 70 rows in [data-notations-for="font-run-1"] and all 43 text-color rows in
//          the run's `run-color` scope, including every multiline row;
//   5. clicks the real copy buttons in the sidebar DOM (WebDriver cannot send trusted pointer
//      input into browser chrome) and reads the system clipboard through nsIClipboard;
//   6. proves the interface font: body family, document.fonts.check, the three bundled woff2
//      files declared by the panel stylesheet and loaded by document.fonts;
//   7. creates a second tab and switches back, checks the sidebar switch/status describe the
//      front tab, then navigates cross-origin and checks the off reason is visible;
//   8. monitors chrome-context http-on-modify-request and Services.console and asserts no
//      extension HTTP request, no CSP violation and no page/extension console error;
//   9. saves a full-window screenshot (page + real sidebar) of every state under
//      /fast/scratch/rosebuttonxxt-surface/flow/firefox/ and prints a summary with the exact
//      comparison counts.
//
// Run (Node 24 from fnm; xvfb-run is used automatically):
//   node tools/e2e/flow-firefox.mjs
// Already inside a private Xvfb? Set ROSEBUTTON_FLOW_XVFB=1 to skip the wrapper.
// FIREFOX_BIN and GECKODRIVER override the binaries (defaults ~/.local/bin/firefox and
// ~/.local/bin/geckodriver). Harness development only: ROSEBUTTON_FLOW_ONLY=G2,G3.
//
// The worktree's own dist/ is never touched; every build output lives under the scratch path
// above. Exit 0 only when every step passed and the full flow ran.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const FLOW = "/fast/scratch/rosebuttonxxt-surface/flow";
const SHOTS = path.join(FLOW, "firefox");
const BUILD_OUT = path.join(FLOW, "dist-firefox");
const XPI = path.join(BUILD_OUT, "firefox.zip");
const TMP = path.join(FLOW, "firefox-tmp");
const RESULT_PATH = path.join(FLOW, "firefox-result.json");
const FIREFOX = process.env.FIREFOX_BIN ?? path.join(homedir(), ".local/bin/firefox");
const GECKODRIVER = process.env.GECKODRIVER ?? path.join(homedir(), ".local/bin/geckodriver");
const FNM_BIN = path.join(process.env.HOME ?? "", ".local/share/fnm/aliases/default/bin");
const ENV = { ...process.env, PATH: `${FNM_BIN}:${process.env.PATH ?? ""}`, MOZ_ENABLE_WAYLAND: "0" };
const GECKO_ID = "rosebutton@rosebuttonxxt";
const WIDGET_ID = "rosebutton_rosebuttonxxt-browser-action";
const BUTTON_ID = "rosebutton_rosebuttonxxt-BAP";
const PANEL_PAGE = "src/panel.html";
const MSG = Object.freeze({ GET_STATE: "rbx:get-state" });
const KEY = Object.freeze({ LAST: "rbx:last", STATE: "rbx:state" });
const FONT_FAMILY = "JetBrainsMonoNL Nerd Font Mono";
const FONT_FILES = Object.freeze([
  "JetBrainsMonoNLNerdFontMono-Regular.woff2",
  "JetBrainsMonoNLNerdFontMono-SemiBold.woff2",
  "JetBrainsMonoNLNerdFontMono-Bold.woff2",
]);
const QUICK_COLOR = ["rgb", "hsl", "oklch"];
const QUICK_FONT = ["font-shorthand", "longhand-font-family", "size-px", "weight-number"];
const PIXEL_POINT = { x: 130, y: 490 };
const PIXEL_RGBA = [102, 51, 153, 255];
const IMPORT = "/usr/bin/import";

// Re-exec under a private Xvfb unless the caller already did that.
if (process.env.ROSEBUTTON_FLOW_XVFB !== "1") {
  if (!existsSync("/usr/bin/xvfb-run")) {
    process.stderr.write("[flow-firefox] xvfb-run is missing; rerun with ROSEBUTTON_FLOW_XVFB=1 on a private X display\n");
    process.exit(1);
  }
  const child = spawnSync("/usr/bin/xvfb-run", ["-a", "-s", "-screen 0 1600x1200x24", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, ROSEBUTTON_FLOW_XVFB: "1", PATH: `${FNM_BIN}:${process.env.PATH ?? ""}` },
  });
  process.exit(child.status ?? 1);
}

const color = await import(pathToFileURL(path.join(ROOT, "src/color/index.js")).href);
const font = await import(pathToFileURL(path.join(ROOT, "src/font/index.js")).href);

const log = (message) => process.stdout.write(`[flow-firefox] ${message}\n`);
const rgbText = (tuple) => `rgb(${tuple.join(" ")})`;

// ── Fixture: one deterministic, self-contained page ──────────────────────────────────────

function fixtureHtml({ title, accent, swatch, other }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>
  :root { color-scheme: dark; }
  html, body { margin: 0; min-height: 100%; }
  body { background: #0d1017; color: #d9deea; font-family: system-ui, sans-serif; }
  main { max-width: 620px; padding: 24px; }
  .kicker { color: ${accent}; font-size: 11px; font-weight: 600; letter-spacing: .18em; text-transform: uppercase; }
  h1 { margin: 8px 0 16px; font-size: 26px; font-weight: 700; }
  #flow-text { width: 420px; margin: 0; font: 600 20px/30px Georgia, "Times New Roman", serif; letter-spacing: .4px; color: ${accent}; }
  .note { margin-top: 18px; color: #8d95a8; font: 13px/1.5 ui-monospace, monospace; }
  #swatch { position: fixed; left: 30px; top: 430px; width: 200px; height: 120px; background: ${swatch}; }
  .caption { position: fixed; left: 30px; top: 556px; color: #8d95a8; font: 12px/1.4 ui-monospace, monospace; }
  ${other ? "body { background: #0b1512; }" : ""}
</style></head>
<body><main>
  <span class="kicker">rosebutton flow</span>
  <h1>${title}</h1>
  <p id="flow-text">Rosebutton reports the font of selected text, or the color of the clicked pixel, in every notation it knows.</p>
  <p class="note">${other ? "This page is served by the other loopback origin." : "Select the paragraph, then click it. Click the block for its color."}</p>
</main>
<div id="swatch" role="img" aria-label="rebeccapurple block"></div>
<p class="caption">rebeccapurple ${swatch}</p>
<script>window.flowReady = true;</script>
</body></html>`;
}

const PAGES = new Map([
  ["/flow.html", fixtureHtml({ title: "rosebutton flow fixture", accent: "#ff5c8a", swatch: "#663399", other: false })],
  ["/flow-other.html", fixtureHtml({ title: "rosebutton flow · other origin", accent: "#5cffc8", swatch: "#663399", other: true })],
]);
const ALLOWED_PATHS = new Set([...PAGES.keys(), "/favicon.ico"]);

function startFixtureServer() {
  const requests = [];
  const server = createServer((request, response) => {
    const started = Date.now();
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    const record = (status, bytes) => requests.push({
      method: request.method, path: pathname, query: url.search, host: request.headers.host ?? "",
      status, bytes, ms: Date.now() - started,
    });
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "Cache-Control": "no-store" });
      response.end();
      record(405, 0);
      return;
    }
    if (pathname === "/favicon.ico") {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      record(204, 0);
      return;
    }
    const body = PAGES.get(pathname);
    if (body === undefined) {
      response.writeHead(404, { "Cache-Control": "no-store" });
      response.end("not found");
      record(404, 0);
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(body);
    record(200, Buffer.byteLength(body));
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen({ server, requests, port: server.address().port });
    });
  });
}

async function closeServer(entry) {
  entry.server.closeAllConnections?.();
  await new Promise((resolveClose) => entry.server.close(resolveClose));
}

// ── Minimal WebDriver client (W3C, geckodriver) ─────────────────────────────────────────

const REQUEST_TIMEOUT = 60_000;
const CLOSE_TIMEOUT = 10_000;

async function request(base, method, pathname, body, { timeout = REQUEST_TIMEOUT } = {}) {
  const init = { method, headers: {}, signal: AbortSignal.timeout(timeout) };
  if (body !== undefined) {
    init.headers["content-type"] = "application/json; charset=utf-8";
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(`${base}${pathname}`, init);
  } catch (cause) {
    throw new Error(`WebDriver ${method} ${pathname} failed: ${cause?.message ?? cause}`);
  }
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`WebDriver ${method} ${pathname} returned non-JSON (HTTP ${response.status}): ${text.slice(0, 500)}`);
  }
  const value = payload?.value;
  if (!response.ok || (value && typeof value === "object" && value.error)) {
    const error = new Error(`${value?.error ?? `http ${response.status}`}: ${value?.message ?? text.slice(0, 500)}`);
    error.code = value?.error ?? `http ${response.status}`;
    throw error;
  }
  return value;
}

function requireBinary(binary, label) {
  if (binary.includes(path.sep) && !existsSync(binary)) throw new Error(`${label} not found at ${binary}`);
}

async function startGeckodriver() {
  requireBinary(GECKODRIVER, "geckodriver");
  mkdirSync(TMP, { recursive: true });
  const logPath = path.join(FLOW, "geckodriver.log");
  rmSync(logPath, { force: true });
  const stream = createWriteStream(logPath, { flags: "a" });
  stream.on("error", () => {});
  const child = spawn(GECKODRIVER, ["--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...ENV,
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1",
      TMPDIR: TMP,
    },
  });
  let buffer = "";
  const port = await new Promise((resolvePort, rejectPort) => {
    const timer = setTimeout(() => rejectPort(new Error(`geckodriver did not report its port within 20s\n${buffer.slice(-2000)}`)), 20_000);
    const onOutput = (chunk) => {
      const text = chunk.toString();
      buffer = (buffer + text).slice(-8192);
      stream.write(text);
      const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolvePort(Number(match[1]));
      }
    };
    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    child.once("error", (error) => { clearTimeout(timer); rejectPort(error); });
    child.once("exit", (code) => { clearTimeout(timer); rejectPort(new Error(`geckodriver exited with ${code}\n${buffer.slice(-2000)}`)); });
  });
  let stopping = null;
  return {
    port,
    stop() {
      stopping ??= (async () => {
        if (child.exitCode !== null || child.signalCode !== null) { stream.end(); return; }
        child.kill("SIGTERM");
        await Promise.race([
          new Promise((resolveExit) => child.once("exit", resolveExit)),
          sleep(5000).then(() => child.kill("SIGKILL")),
        ]).catch(() => undefined);
        stream.end();
      })();
      return stopping;
    },
  };
}

async function launchFirefox(port) {
  requireBinary(FIREFOX, "Firefox");
  const prefs = {
    "layout.css.devPixelsPerPx": "1",
    "browser.shell.checkDefaultBrowser": false,
    "browser.aboutwelcome.enabled": false,
    "trailhead.firstrun.didSeeAboutWelcome": true,
    "browser.sessionstore.resume_from_crash": false,
    "datareporting.policy.dataSubmissionEnabled": false,
    "toolkit.telemetry.enabled": false,
    "app.update.auto": false,
    "browser.newtabpage.enabled": false,
    "browser.startup.homepage": "about:blank",
    "browser.startup.page": 0,
    "signon.rememberSignons": false,
    "network.captive-portal-service.enabled": false,
    "browser.zoom.full": true,
    // Harness only: these make the extension sidebar's content process reachable from the
    // chrome context, which is how this script inspects the real panel DOM.
    "dom.events.testing.asyncClipboard": true,
    "extensions.webextensions.remote": false,
    "fission.autostart": false,
    "browser.tabs.remote.autostart": false,
  };
  const capabilities = {
    browserName: "firefox",
    acceptInsecureCerts: true,
    "moz:firefoxOptions": { binary: FIREFOX, args: [], prefs },
  };
  const base = `http://127.0.0.1:${port}`;
  const session = await request(base, "POST", "/session", { capabilities: { alwaysMatch: capabilities } });
  const sessionId = session?.sessionId;
  if (!sessionId) throw new Error(`geckodriver returned no session id: ${JSON.stringify(session)}`);
  const executePath = `/session/${sessionId}/execute/sync`;
  let context = "content";
  let closed = false;
  const send = (method, pathname, body, options) => request(base, method, pathname, body, options);
  const setContext = async (next) => {
    await send("POST", `/session/${sessionId}/moz/context`, { context: next });
    context = next;
  };
  const driver = {
    sessionId,
    version: session.capabilities?.browserVersion ?? null,
    async installAddon(xpiPath) {
      return send("POST", `/session/${sessionId}/moz/addon/install`, { path: path.resolve(xpiPath), temporary: true });
    },
    async get(url) {
      await send("POST", `/session/${sessionId}/url`, { url });
    },
    async execute(script, args = []) {
      if (context !== "content") await setContext("content");
      return send("POST", executePath, { script, args });
    },
    async executeChrome(script, args = []) {
      await setContext("chrome");
      try {
        return await send("POST", executePath, { script, args });
      } finally {
        await setContext("content").catch(() => undefined);
      }
    },
    async performActions(actions) {
      return send("POST", `/session/${sessionId}/actions`, { actions });
    },
    async releaseActions() {
      return send("DELETE", `/session/${sessionId}/actions`);
    },
    async screenshot() {
      const encoded = await send("GET", `/session/${sessionId}/screenshot`);
      return Buffer.from(String(encoded), "base64");
    },
    currentWindowHandle: () => send("GET", `/session/${sessionId}/window`),
    async switchToWindow(handle) {
      await send("POST", `/session/${sessionId}/window`, { handle });
    },
    async newTab(url) {
      const created = await send("POST", `/session/${sessionId}/window/new`, { type: "tab" });
      const handle = typeof created === "string" ? created : created?.handle;
      if (typeof handle !== "string" || !handle) throw new Error(`geckodriver returned no window handle: ${JSON.stringify(created)}`);
      await send("POST", `/session/${sessionId}/window`, { handle });
      if (url) await send("POST", `/session/${sessionId}/url`, { url });
      return handle;
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await send("DELETE", `/session/${sessionId}`, undefined, { timeout: CLOSE_TIMEOUT });
      } catch (error) {
        if (error?.code !== "invalid session id") throw error;
      }
    },
  };
  await send("POST", `/session/${sessionId}/window/rect`, { width: 1280, height: 960 });
  writeFileSync(path.join(FLOW, "firefox-session.json"), `${JSON.stringify({
    version: driver.version,
    userAgent: await (async () => {
      await send("POST", `/session/${sessionId}/moz/context`, { context: "content" });
      const ua = await send("POST", executePath, { script: "return navigator.userAgent", args: [] });
      return ua;
    })(),
    preferences: prefs,
  }, null, 2)}\n`);
  return driver;
}

async function until(fn, { timeout = 15_000, interval = 200, label = "condition" } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
}

// ── Chrome-context helpers: the real sidebar page ───────────────────────────────────────

const PANEL_PRELUDE = `
  const sb = SidebarController.browser;
  const inner = sb && sb.contentWindow && sb.contentWindow.document.getElementById("webext-panels-browser");
  const doc = inner && inner.contentDocument;
  const win = inner && inner.contentWindow;
`;

async function panelQuery(driver, body) {
  return driver.executeChrome(`${PANEL_PRELUDE}\n${body}`);
}

async function panelInfo(driver) {
  const info = await panelQuery(driver, `
    return (async () => {
      const state = await (async () => {
        if (!doc || !win) return null;
        try {
          const reply = await win.wrappedJSObject.browser.runtime.sendMessage(Cu.cloneInto({ type: ${JSON.stringify(MSG.GET_STATE)} }, win.wrappedJSObject));
          return JSON.parse(JSON.stringify(reply));
        } catch (error) {
          return { error: String(error.name) + ": " + String(error.message).slice(0, 300) };
        }
      })();
      return {
        open: SidebarController.isOpen,
        current: SidebarController.currentID,
        innerURI: inner ? inner.currentURI.spec : null,
        ready: doc ? doc.readyState : null,
        state,
        bodyState: doc ? doc.body.getAttribute("data-picker-state") : null,
        checked: doc ? doc.querySelector("[data-picker-toggle]")?.checked : null,
        word: doc ? doc.querySelector("[data-switch-word]")?.textContent : null,
        status: doc ? doc.querySelector("[data-panel-status]")?.textContent : null,
        offReason: doc ? doc.querySelector(".off-reason")?.textContent ?? null : null,
        hero: doc ? doc.querySelector(".pixel-result .hero-value")?.textContent ?? null : null,
        rendered: doc ? doc.querySelector(".font-result .rendered-family")?.textContent ?? null : null,
        rows: doc ? doc.querySelectorAll("li.row").length : null,
        fontRuns: doc ? doc.querySelectorAll("section.font-run").length : null,
      };
    })();
  `);
  return info;
}

async function waitPanel(driver, predicate, label, timeout = 15_000) {
  return until(async () => {
    const info = await panelInfo(driver);
    return info && info.ready === "complete" && predicate(info) ? info : null;
  }, { timeout, label });
}

async function readStore(driver) {
  const stored = await driver.executeChrome(`
    return (async () => {
      const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
      const extension = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)}).extension;
      const raw = await extensionStorageSession.get(extension, [${JSON.stringify(KEY.LAST)}, ${JSON.stringify(KEY.STATE)}]);
      const plain = {};
      for (const key of Object.keys(raw || {})) {
        const value = raw[key];
        plain[key] = value && typeof value.deserialize === "function" ? value.deserialize(globalThis, true) : value;
      }
      return JSON.parse(JSON.stringify(plain));
    })();
  `);
  return { last: stored?.[KEY.LAST] ?? null, state: stored?.[KEY.STATE] ?? null };
}

async function readClipboard(driver) {
  return driver.executeChrome(`
    const board = Cc["@mozilla.org/widget/clipboard;1"].getService(Ci.nsIClipboard);
    const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
    transferable.init(null);
    transferable.addDataFlavor("text/plain");
    board.getData(transferable, board.kGlobalClipboard);
    const value = {};
    transferable.getTransferData("text/plain", value);
    return value.value ? value.value.QueryInterface(Ci.nsISupportsString).data : null;
  `);
}

async function clickPanel(driver, selector) {
  return panelQuery(driver, `
    const element = doc && doc.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.scrollIntoView({ block: "center" });
    element.click();
    return true;
  `);
}

async function scrollPanelTop(driver) {
  const position = await panelQuery(driver, `
    if (!doc) return null;
    const view = doc.defaultView;
    const root = doc.scrollingElement || doc.documentElement;
    if (view) view.scrollTo(0, 0);
    if (root) root.scrollTop = 0;
    if (doc.body) doc.body.scrollTop = 0;
    return { y: view ? view.scrollY : null, root: root ? root.scrollTop : null, body: doc.body ? doc.body.scrollTop : null };
  `);
  // The X screenshot needs a painted frame after the scroll.
  await sleep(250);
  return position;
}

async function clickCopy(driver, scopeSelector, attribute, rowId, label) {
  const clicked = await panelQuery(driver, `
    const scope = doc && doc.querySelector(${JSON.stringify(scopeSelector)});
    if (!scope) return { ok: false, reason: "scope missing" };
    const row = [...scope.querySelectorAll("[${attribute}]")].find((element) => element.getAttribute(${JSON.stringify(attribute)}) === ${JSON.stringify(rowId)});
    if (!row) return { ok: false, reason: "row missing" };
    const button = row.querySelector("button.copy");
    if (!button) return { ok: false, reason: "copy button missing" };
    button.scrollIntoView({ block: "center" });
    button.click();
    return { ok: true };
  `);
  check(clicked?.ok, `${label}: the real copy button was not found (${JSON.stringify(clicked)})`);
  await until(async () => panelQuery(driver, `
    const row = [...doc.querySelectorAll("[${attribute}]")].find((element) => element.getAttribute(${JSON.stringify(attribute)}) === ${JSON.stringify(rowId)});
    return row?.querySelector("button.copy")?.getAttribute("data-copy-state") === "copied";
  `), { timeout: 5000, label: `${label}: the copy button to report "copied"` });
  return readClipboard(driver);
}

async function openFamily(driver, scopeSelector, familyId) {
  const clicked = await panelQuery(driver, `
    const scope = doc && doc.querySelector(${JSON.stringify(scopeSelector)});
    const details = scope && scope.querySelector('details.family[data-family-id="' + ${JSON.stringify(familyId)} + '"]');
    if (!details) return false;
    const summary = details.querySelector(":scope > summary");
    if (!summary) return false;
    summary.scrollIntoView({ block: "center" });
    summary.click();
    return true;
  `);
  check(clicked, `the ${familyId} family is missing from the sidebar panel`);
  await until(async () => panelQuery(driver, `
    const scope = doc.querySelector(${JSON.stringify(scopeSelector)});
    return scope.querySelector('details.family[data-family-id="' + ${JSON.stringify(familyId)} + '"]')?.open === true;
  `), { timeout: 4000, label: `the ${familyId} family to open` });
}

/** The sidebar's own pixels (chrome drawWindow of #sidebar-box): the copy feedback lives there. */
async function sidebarScreenshot(driver, name) {
  const data = await driver.executeChrome(`
    const box = document.getElementById("sidebar-box");
    if (!box) return null;
    const rect = box.getBoundingClientRect();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(rect.width));
    canvas.height = Math.max(1, Math.round(rect.height));
    const context = canvas.getContext("2d");
    context.drawWindow(window, rect.left, rect.top, rect.width, rect.height, "rgb(0,0,0)");
    return canvas.toDataURL("image/png");
  `);
  check(data && String(data).startsWith("data:image/png"), `could not capture the sidebar for ${name}`);
  const file = path.join(SHOTS, `${name}.png`);
  await writeFile(file, Buffer.from(String(data).split(",")[1], "base64"));
  return file;
}

/** Full-window screenshot through the X server; falls back to chrome drawWindow. */
async function screenshot(driver, name) {
  mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${name}.png`);
  if (existsSync(IMPORT)) {
    try {
      execFileSync(IMPORT, ["-window", "root", "-silent", file], { env: { ...ENV, DISPLAY: process.env.DISPLAY ?? ":0" }, stdio: "ignore" });
      if (existsSync(file) && readFileSync(file).length > 1000) return file;
    } catch {
      // fall through to drawWindow
    }
  }
  const data = await driver.executeChrome(`
    const canvas = document.createElement("canvas");
    const width = window.innerWidth, height = window.innerHeight;
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    context.drawWindow(window, 0, 0, width, height, "rgb(0,0,0)");
    return canvas.toDataURL("image/png");
  `);
  await writeFile(file, Buffer.from(String(data).split(",")[1], "base64"));
  return file;
}

// ── Comparison against the real cores ────────────────────────────────────────────────────

const steps = [];
const screenshots = [];
const counts = { pixelRows: 0, pixelQuick: 0, pixelQuickExpected: 0, fontRows: 0, fontQuick: 0, fontQuickExpected: 0, textColorRows: 0, multilineRows: 0, clipboardCopies: 0, clipboardLines: 0 };
let fatal = null;
const ONLY = (process.env.ROSEBUTTON_FLOW_ONLY ?? "").split(",").map((id) => id.trim()).filter(Boolean);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function step(id, title, fn) {
  if (ONLY.length > 0 && !ONLY.includes(id)) return;
  try {
    const detail = await fn();
    steps.push({ id, title, ok: true, detail });
    log(`PASS ${id} ${title}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    steps.push({ id, title, ok: false, detail: message });
    log(`FAIL ${id} ${title}: ${message}`);
  }
}

function isBlock(text) {
  return text.includes("\n") || text.length > 120;
}

function displayText(row) {
  return row.text === "" ? "Not applicable" : row.text;
}

async function readScope(driver, scopeSelector) {
  return panelQuery(driver, `
    const scope = doc && doc.querySelector(${JSON.stringify(scopeSelector)});
    if (!scope) return null;
    const families = [];
    for (const list of scope.querySelectorAll(":scope .families")) {
      for (const details of list.querySelectorAll(":scope > li.family-item > details.family")) {
        const rows = [...details.querySelectorAll(":scope > ul.rows > li.row")].map((row) => {
          const value = row.querySelector(":scope > .value");
          return {
            id: row.getAttribute("data-row-id"),
            label: row.querySelector(":scope > .row-head > .row-label")?.textContent ?? "",
            text: value ? value.textContent : "",
            tag: value ? value.tagName : "",
            empty: row.getAttribute("data-empty") === "true",
            multiline: row.getAttribute("data-multiline") === "true",
            inGamut: row.getAttribute("data-in-gamut"),
            mapped: row.getAttribute("data-mapped"),
          };
        });
        families.push({
          id: details.getAttribute("data-family-id"),
          open: details.open === true,
          count: details.querySelector(":scope > summary > .family-count")?.textContent ?? "",
          rowIds: rows.map((row) => row.id),
          rows,
        });
      }
    }
    const quickSection = scope.querySelector(":scope .quick-answers");
    const quick = [...(quickSection?.querySelectorAll("[data-quick-row-id]") ?? [])].map((row) => {
      const value = row.querySelector(":scope > .value");
      return {
        id: row.getAttribute("data-quick-row-id"),
        text: value ? value.textContent : "",
        tag: value ? value.tagName : "",
        empty: row.getAttribute("data-empty") === "true",
      };
    });
    const familyList = scope.querySelector(":scope .families");
    return {
      found: true,
      families,
      rows: families.flatMap((family) => family.rows),
      quick,
      quickBeforeFamilies: Boolean(quickSection && familyList && (quickSection.compareDocumentPosition(familyList) & 4)),
    };
  `);
}

function compareRows(scope, expected, label) {
  check(scope && scope.found, `${label}: the notations scope is missing from the panel`);
  check(scope.families.length === new Set(expected.map((row) => row.familyId)).size,
    `${label}: ${scope.families.length} family groups, expected ${new Set(expected.map((row) => row.familyId)).size}`);
  const open = scope.families.filter((family) => family.open);
  check(open.length === 0, `${label}: ${open.length} family group(s) start open; the complete set must start folded`);
  check(scope.rows.length === expected.length, `${label}: ${scope.rows.length} rows rendered, expected ${expected.length}`);
  const expectedById = new Map(expected.map((row) => [row.id, row]));
  const seen = new Set();
  let multiline = 0;
  for (const actual of scope.rows) {
    check(!seen.has(actual.id), `${label}: duplicate row id ${actual.id}`);
    seen.add(actual.id);
    const wanted = expectedById.get(actual.id);
    check(wanted, `${label}: unexpected row id ${JSON.stringify(actual.id)}`);
    check(actual.text === displayText(wanted), `${label} ${wanted.id}: text ${JSON.stringify(actual.text)} != ${JSON.stringify(displayText(wanted))}`);
    check(actual.empty === (wanted.text === ""), `${label} ${wanted.id}: data-empty ${actual.empty}, expected ${wanted.text === ""}`);
    check(actual.multiline === isBlock(wanted.text), `${label} ${wanted.id}: data-multiline ${actual.multiline}, expected ${isBlock(wanted.text)}`);
    check(actual.tag === (isBlock(wanted.text) ? "PRE" : "CODE"), `${label} ${wanted.id}: rendered as <${actual.tag}>, expected <${isBlock(wanted.text) ? "PRE" : "CODE"}>`);
    check(actual.label === wanted.label, `${label} ${wanted.id}: label ${JSON.stringify(actual.label)} != ${JSON.stringify(wanted.label)}`);
    const expectedInGamut = typeof wanted.inGamut === "boolean" ? String(wanted.inGamut) : null;
    check(actual.inGamut === expectedInGamut, `${label} ${wanted.id}: data-in-gamut ${JSON.stringify(actual.inGamut)}, expected ${JSON.stringify(expectedInGamut)}`);
    const expectedMapped = typeof wanted.mapped === "boolean" ? String(wanted.mapped) : null;
    check(actual.mapped === expectedMapped, `${label} ${wanted.id}: data-mapped ${JSON.stringify(actual.mapped)}, expected ${JSON.stringify(expectedMapped)}`);
    if (isBlock(wanted.text)) {
      multiline += 1;
      check(actual.text.includes("\n") === wanted.text.includes("\n"), `${label} ${wanted.id}: newlines were not preserved`);
    }
  }
  for (const wanted of expected) check(seen.has(wanted.id), `${label}: row ${wanted.id} is missing`);
  for (const family of scope.families) {
    const wantedIds = expected.filter((row) => row.familyId === family.id).map((row) => row.id);
    check(family.rowIds.join() === wantedIds.join(), `${label} ${family.id}: rows ${JSON.stringify(family.rowIds)} != registry order ${JSON.stringify(wantedIds)}`);
    check(family.count === String(wantedIds.length), `${label} ${family.id}: count ${JSON.stringify(family.count)}, expected ${wantedIds.length}`);
  }
  return { rows: expected.length, multiline };
}

function compareQuick(scope, expected, ids, label) {
  check(scope && scope.found, `${label}: the notations scope is missing from the panel`);
  check(scope.quickBeforeFamilies, `${label}: the quick-answers section is not above the complete families`);
  check(scope.quick.length === ids.length, `${label}: ${scope.quick.length} quick rows, expected ${ids.length}`);
  const byId = new Map(expected.map((row) => [row.id, row]));
  ids.forEach((id, index) => {
    const actual = scope.quick[index];
    const wanted = byId.get(id);
    check(actual.id === id, `${label}: quick row ${index} is ${JSON.stringify(actual.id)}, expected ${JSON.stringify(id)}`);
    check(actual.text === displayText(wanted), `${label} quick ${id}: text ${JSON.stringify(actual.text)} != ${JSON.stringify(displayText(wanted))}`);
    check(actual.empty === (wanted.text === ""), `${label} quick ${id}: data-empty ${actual.empty}, expected ${wanted.text === ""}`);
    check(actual.tag === (isBlock(wanted.text) ? "PRE" : "CODE"), `${label} quick ${id}: rendered as <${actual.tag}>`);
  });
  return ids.length;
}

// ── Chrome-context observers ─────────────────────────────────────────────────────────────

const NETWORK_OBSERVER = `
  if (!window.__rbxNet) {
    window.__rbxNet = [];
    window.__rbxNetObserver = {
      observe(subject, topic) {
        if (topic !== "http-on-modify-request") return;
        try {
          const channel = subject.QueryInterface(Ci.nsIHttpChannel);
          const uri = channel.URI.spec;
          if (!/^https?:/i.test(uri)) return;
          const record = { uri, addonId: null, principalURI: null, isExtension: false };
          try {
            const principal = channel.loadInfo && channel.loadInfo.triggeringPrincipal;
            if (principal) {
              try { record.addonId = principal.addonId || null; } catch (e) {}
              try { record.principalURI = principal.URI ? principal.URI.spec : null; } catch (e) {}
              try { record.isExtension = principal.schemeIs("moz-extension") || principal.isAddonOrExpandedAddonPrincipal === true; } catch (e) {}
            }
          } catch (e) {}
          window.__rbxNet.push(record);
        } catch (e) {}
      },
    };
    Services.obs.addObserver(window.__rbxNetObserver, "http-on-modify-request");
  }
  window.__rbxStopNet = function () {
    if (window.__rbxNetObserver) {
      try { Services.obs.removeObserver(window.__rbxNetObserver, "http-on-modify-request"); } catch (e) {}
      window.__rbxNetObserver = null;
    }
    return window.__rbxNet;
  };
  return window.__rbxNet.length;
`;

const CONSOLE_OBSERVER = `
  if (!window.__rbxConsole) {
    window.__rbxConsole = [];
    window.__rbxConsoleObserver = {
      observe(message) {
        try {
          const entry = { message: String(message.errorMessage ?? message.message ?? ""), sourceName: "", category: "", isError: false };
          entry.at = Date.now();
          try {
            const scriptError = message.QueryInterface(Ci.nsIScriptError);
            entry.sourceName = scriptError.sourceName || "";
            entry.category = scriptError.category || "";
            entry.isError = (scriptError.flags & Ci.nsIScriptError.errorFlag) !== 0;
            entry.stack = scriptError.stack || "";
            entry.lineNumber = scriptError.lineNumber;
            entry.columnNumber = scriptError.columnNumber;
            entry.time = scriptError.time;
          } catch (e) {}
          window.__rbxConsole.push(entry);
        } catch (e) {}
      },
    };
    Services.console.registerListener(window.__rbxConsoleObserver);
  }
  window.__rbxStopConsole = function () {
    if (window.__rbxConsoleObserver) {
      try { Services.console.removeListener(window.__rbxConsoleObserver); } catch (e) {}
      window.__rbxConsoleObserver = null;
    }
    return window.__rbxConsole;
  };
  return window.__rbxConsole.length;
`;

// ── Main ─────────────────────────────────────────────────────────────────────────────────

const serversToClose = [];
let driver = null;
let gecko = null;
let webHandle = null;
let webTabId = null;
let extensionInfo = null;
let extBase = null;
let networkRequests = [];
let consoleMessages = [];
let networkCollected = false;
let consoleCollected = false;
let originA = null;
let originB = null;
let crossOriginAt = 0;

mkdirSync(SHOTS, { recursive: true });
mkdirSync(TMP, { recursive: true });

async function collectNetwork() {
  if (networkCollected) return networkRequests;
  networkCollected = true;
  if (!driver) return networkRequests;
  try {
    const value = await driver.executeChrome("return window.__rbxStopNet ? window.__rbxStopNet() : []");
    networkRequests = Array.isArray(value) ? value : [];
  } catch (error) {
    log(`network observer collection failed: ${error.message}`);
  }
  return networkRequests;
}

async function collectConsole() {
  if (consoleCollected) return consoleMessages;
  consoleCollected = true;
  if (!driver) return consoleMessages;
  try {
    const value = await driver.executeChrome("return window.__rbxStopConsole ? window.__rbxStopConsole() : []");
    consoleMessages = Array.isArray(value) ? value : [];
  } catch (error) {
    log(`console observer collection failed: ${error.message}`);
  }
  return consoleMessages;
}

async function clickToolbar() {
  const clicked = await driver.executeChrome(`
    const id = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)}).id.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
    let button = document.getElementById(${JSON.stringify(BUTTON_ID)});
    if (!button) {
      const widget = CustomizableUI.getWidget(id)?.forWindow(window);
      button = (widget && widget.node && widget.node.querySelector(".unified-extensions-item-action-button"))
        || (widget && widget.node && widget.node.querySelector("toolbarbutton"))
        || null;
    }
    if (!button) return { clicked: false, placement: CustomizableUI.getPlacementOfWidget(id) };
    button.click();
    return { clicked: true, id: button.id, tag: button.localName };
  `);
  check(clicked?.clicked === true, `the real toolbar browser-action button could not be clicked: ${JSON.stringify(clicked)}`);
  return clicked;
}

async function pick(x, y) {
  const previous = (await readStore(driver)).last?.at ?? 0;
  await driver.performActions([{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", duration: 0, origin: "viewport", x, y },
    { type: "pointerDown", button: 0 },
    { type: "pointerUp", button: 0 },
  ] }]);
  await driver.releaseActions().catch(() => undefined);
  return until(async () => {
    const { last } = await readStore(driver);
    return last && last.at > previous ? last : null;
  }, { timeout: 8000, interval: 120, label: `rbx:last after the click at (${x}, ${y})` });
}

async function selectParagraph(selector) {
  const selected = await driver.execute(`
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const rect = element.getBoundingClientRect();
    const text = selection.toString();
    return { text, chars: text.length, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  `);
  check(selected && selected.text.trim().length > 0, `could not preselect text in ${selector}`);
  return selected;
}

async function selectionText() {
  return driver.execute("return window.getSelection() ? window.getSelection().toString() : ''");
}

/** The confirmation's text through a privileged frame script (closed shadow root). */
const CONFIRMATION_FRAME_SCRIPT = `(${function (name) {
  function find(doc) {
    for (const host of doc.querySelectorAll("[popover]")) {
      const root = host.openOrClosedShadowRoot;
      if (root) return root.textContent;
    }
    for (const frame of doc.querySelectorAll("iframe")) {
      try {
        const found = frame.contentDocument ? find(frame.contentDocument) : null;
        if (found) return found;
      } catch (error) {
        // cross-origin frame
      }
    }
    return null;
  }
  sendAsyncMessage(name, find(content.document));
}.toString()})`;

async function confirmationText() {
  return driver.executeChrome(`
    const source = arguments[0];
    const name = "rbx-flow:confirmation:" + Date.now() + ":" + Math.random();
    const mm = gBrowser.selectedBrowser.messageManager;
    return new Promise(function (resolve) {
      const timer = setTimeout(function () { mm.removeMessageListener(name, listener); resolve(null); }, 3000);
      function listener(message) {
        clearTimeout(timer);
        mm.removeMessageListener(name, listener);
        resolve(message.data);
      }
      mm.addMessageListener(name, listener);
      mm.loadFrameScript("data:," + encodeURIComponent(source + "(" + JSON.stringify(name) + ");"), false);
    });
  `, [CONFIRMATION_FRAME_SCRIPT]);
}

async function navigate(url) {
  await driver.get(url);
  await until(() => driver.execute("return document.readyState === 'complete'"), { label: `page load ${url}` });
  await driver.execute("return document.fonts.ready.then(function () { return true; })").catch(() => undefined);
  await sleep(150);
}

// ── Steps ────────────────────────────────────────────────────────────────────────────────

let pixelResult = null;
let pixelExpected = null;
let fontResult = null;
let fontRun = null;
let fontExpected = null;

try {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });

  log(`building firefox into ${BUILD_OUT} (the worktree dist/ is not touched)`);
  execFileSync(process.execPath, [path.join(ROOT, "tools/build.mjs"), "--target", "firefox", "--out", BUILD_OUT], { env: ENV, stdio: ["ignore", "inherit", "inherit"] });
  check(existsSync(XPI), `the build produced no XPI at ${XPI}`);
  const builtManifest = JSON.parse(readFileSync(path.join(BUILD_OUT, "firefox", "manifest.json"), "utf8"));
  const builtFonts = readFileSync(path.join(BUILD_OUT, "firefox", "src/panel.css"), "utf8");
  check(FONT_FILES.every((name) => builtFonts.includes(name)), `the built panel.css does not name all bundled fonts: ${JSON.stringify(builtFonts.match(/JetBrains[^"]+/g))}`);
  log(`built XPI: ${XPI} (${readFileSync(XPI).length} bytes, gecko id ${builtManifest.browser_specific_settings.gecko.id})`);

  const serverA = await startFixtureServer();
  const serverB = await startFixtureServer();
  serversToClose.push(serverA, serverB);
  originA = `http://127.0.0.1:${serverA.port}`;
  originB = `http://127.0.0.1:${serverB.port}`;
  log(`fixtures: ${originA} and cross-origin ${originB} (loopback only)`);

  gecko = await startGeckodriver();
  driver = await launchFirefox(gecko.port);
  log(`Firefox ${driver.version} under DISPLAY=${process.env.DISPLAY}; geckodriver ${gecko.port}`);

  webHandle = await driver.currentWindowHandle();
  await navigate(`${originA}/flow.html`);
  const addonId = await driver.installAddon(XPI);
  check(addonId === GECKO_ID, `the temporary add-on installed as ${JSON.stringify(addonId)}, expected ${GECKO_ID}`);

  extensionInfo = await until(() => driver.executeChrome(`
    const policy = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)});
    if (!policy || !policy.active) return null;
    const widgetId = policy.id.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
    const manifest = policy.extension && policy.extension.manifest ? policy.extension.manifest : {};
    return {
      id: policy.id,
      uuid: policy.mozExtensionHostname,
      widgetId,
      background: manifest.background || null,
      sidebar: manifest.sidebar_action || null,
      sidePanel: manifest.side_panel || null,
      permissions: manifest.permissions || [],
      minChrome: manifest.minimum_chrome_version || null,
      gecko: (manifest.browser_specific_settings && manifest.browser_specific_settings.gecko) || null,
      csp: manifest.content_security_policy || null,
    };
  `), { label: "the installed extension policy to become active" });
  extBase = `moz-extension://${extensionInfo.uuid}`;
  log(`extension ${extensionInfo.id} at ${extBase}; widget ${extensionInfo.widgetId}`);

  await driver.executeChrome(NETWORK_OBSERVER);
  await driver.executeChrome(CONSOLE_OBSERVER);

  await driver.executeChrome(`
    CustomizableUI.addWidgetToArea(${JSON.stringify(WIDGET_ID)}, "nav-bar", 0);
    return { placement: CustomizableUI.getPlacementOfWidget(${JSON.stringify(WIDGET_ID)}), widget: Boolean(CustomizableUI.getWidget(${JSON.stringify(WIDGET_ID)})) };
  `);
  await until(() => driver.executeChrome(`
    const button = document.getElementById(${JSON.stringify(BUTTON_ID)});
    return button ? { found: true, id: button.id, tag: button.localName } : null;
  `), { timeout: 5000, interval: 100, label: "the real browser-action button in the nav-bar" });

  // ── G1: toolbar path and the real sidebar ─────────────────────────────────────────────
  await step("G1", "toolbar action turns the picker on and opens the extension's real sidebar", async () => {
    check(extensionInfo.id === GECKO_ID && extensionInfo.widgetId === WIDGET_ID, `extension identity ${JSON.stringify(extensionInfo)}`);
    check(Array.isArray(extensionInfo.background?.scripts) && extensionInfo.background.scripts.some((url) => String(url).endsWith("/src/background.js")) && !extensionInfo.background?.service_worker,
      `the installed manifest must use a Firefox event page: ${JSON.stringify(extensionInfo.background)}`);
    check(String(extensionInfo.sidebar?.default_panel ?? "").endsWith(`/${PANEL_PAGE}`) && !extensionInfo.sidePanel, `sidebar manifest ${JSON.stringify(extensionInfo.sidebar)}`);
    check(extensionInfo.gecko?.id === GECKO_ID && extensionInfo.gecko?.strict_min_version === "140.0" && extensionInfo.gecko?.data_collection_permissions?.required?.includes("none"),
      `gecko manifest ${JSON.stringify(extensionInfo.gecko)}`);
    check(!extensionInfo.permissions.includes("sidePanel") && extensionInfo.minChrome === null, `Firefox permissions ${JSON.stringify(extensionInfo.permissions)}`);
    const csp = typeof extensionInfo.csp === "string" ? extensionInfo.csp : extensionInfo.csp?.extension_pages ?? "";
    check(/connect-src\s+'none'/.test(csp), `installed CSP lost connect-src 'none': ${csp}`);
    check(originA !== null && /^http:\/\/127\.0\.0\.1:\d+$/.test(originA), `fixture origin ${originA}`);

    const clicked = await clickToolbar();
    // The sidebar opens inside the user gesture; its webext-panels-browser and the panel page
    // load a moment later, so wait for the real panel URI before reading the panel DOM.
    const sidebar = await until(() => driver.executeChrome(`
      const expected = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)}).id.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-sidebar-action";
      const sb = SidebarController.browser;
      const inner = sb && sb.contentWindow && sb.contentWindow.document
        ? sb.contentWindow.document.getElementById("webext-panels-browser")
        : null;
      const uri = inner?.currentURI?.spec || null;
      if (!SidebarController.isOpen || SidebarController.currentID !== expected || !String(uri ?? "").endsWith("/${PANEL_PAGE}")) return null;
      return {
        open: SidebarController.isOpen,
        current: SidebarController.currentID,
        expected,
        inner: uri,
        ready: inner.contentDocument ? inner.contentDocument.readyState : null,
      };
    `), { timeout: 10_000, interval: 200, label: "the extension sidebar to show the panel page" });
    check(sidebar.open === true && sidebar.current === sidebar.expected, `the real sidebar did not open: ${JSON.stringify(sidebar)}`);
    check(String(sidebar.inner ?? "").endsWith(`/${PANEL_PAGE}`), `the sidebar browser is not the panel page: ${JSON.stringify(sidebar)}`);
    const info = await waitPanel(driver, (candidate) => candidate.state?.on === true, "the real sidebar panel to report the tab on");
    check(info.state.surface === "sidebar" && !("reason" in info.state), `State ${JSON.stringify(info.state)}`);
    check(info.bodyState === "on" && info.checked === true && /^on$/i.test(info.word ?? ""), `panel switch ${JSON.stringify(info)}`);
    check(info.status === "On for this tab. Select text and click for its font, or click a pixel for its color.", `panel status ${JSON.stringify(info.status)}`);
    const tabs = Object.keys((await readStore(driver)).state?.tabs ?? {});
    check(tabs.length === 1, `rbx:state marks ${tabs.length} tabs on, expected one`);
    webTabId = Number(tabs[0]);
    check(Number.isInteger(webTabId) && info.state.tabId === webTabId, `tab id ${webTabId} vs state ${JSON.stringify(info.state)}`);
    const badge = await panelQuery(driver, `
      return win.wrappedJSObject.browser.action.getBadgeText(Cu.cloneInto({ tabId: ${webTabId} }, win.wrappedJSObject));
    `);
    check(badge === "ON", `badge text ${JSON.stringify(badge)}, expected "ON"`);
    const file = await screenshot(driver, "00-picker-on");
    screenshots.push(file);
    return `clicked ${JSON.stringify(clicked)}; sidebar ${JSON.stringify(sidebar)}; State ${JSON.stringify(info.state)}; badge ${badge}; panel ${info.status}`;
  });

  // ── G2: pixel click through the real picker ────────────────────────────────────────────
  await step("G2", "trusted page click reports the exact pixel; the sidebar headline is the picked hex", async () => {
    await driver.switchToWindow(webHandle);
    const result = await pick(PIXEL_POINT.x, PIXEL_POINT.y);
    pixelResult = result;
    check(result.kind === "pixel", `expected a pixel result, got ${JSON.stringify(result).slice(0, 400)}`);
    check(Array.isArray(result.rgba) && result.rgba.join() === PIXEL_RGBA.join(), `rgba ${JSON.stringify(result.rgba)}, expected ${rgbText(PIXEL_RGBA)}`);
    check(result.point?.x === PIXEL_POINT.x && result.point?.y === PIXEL_POINT.y, `point ${JSON.stringify(result.point)}`);
    check(result.device?.x === PIXEL_POINT.x && result.device?.y === PIXEL_POINT.y, `device ${JSON.stringify(result.device)}`);
    check(result.scale === 1, `scale ${result.scale}`);
    check(typeof result.at === "number" && result.at > 0, `at ${result.at}`);
    const confirmation = await until(() => confirmationText(), { timeout: 5000, interval: 200, label: "the picker confirmation with #663399" });
    check(/#663399/i.test(confirmation ?? ""), `confirmation ${JSON.stringify(confirmation)}`);
    const info = await waitPanel(driver, (candidate) => candidate.hero === "#663399", "the sidebar pixel headline", 8000);
    check(info.hero === "#663399", `headline ${JSON.stringify(info.hero)}`);
    const file = await screenshot(driver, "01-pixel");
    screenshots.push(file);
    return `click (${PIXEL_POINT.x}, ${PIXEL_POINT.y}) -> rgba ${JSON.stringify(result.rgba)}; device ${JSON.stringify(result.device)} @${result.scale}; confirmation ${JSON.stringify(confirmation)}; sidebar headline ${info.hero}`;
  });

  // ── G3: every pixel notation in the real sidebar DOM ──────────────────────────────────
  await step("G3", "pixel sidebar: all 43 notation rows and every quick answer match the color core", async () => {
    check(pixelResult, "the pixel result from G2 is missing");
    const [r, g, b, a] = pixelResult.rgba;
    pixelExpected = color.formatAll(color.fromRgba8(r, g, b, a));
    check(pixelExpected.length === 43, `the color core returned ${pixelExpected.length} rows, expected 43`);
    const hex6 = pixelExpected.find((row) => row.id === "hex6")?.text;
    const hex8 = pixelExpected.find((row) => row.id === "hex8")?.text;
    const quickIds = [hex8 === `${hex6}ff` ? "hex6" : "hex8", ...QUICK_COLOR];
    const scope = await readScope(driver, '[data-result-kind="pixel"]');
    const compared = compareRows(scope, pixelExpected, "pixel");
    counts.pixelRows = compared.rows;
    counts.pixelQuick = compareQuick(scope, pixelExpected, quickIds, "pixel");
    counts.pixelQuickExpected = quickIds.length;
    check(counts.pixelRows === 43, `compared ${counts.pixelRows} pixel rows`);
    check(counts.pixelQuick === counts.pixelQuickExpected, `compared ${counts.pixelQuick} pixel quick rows`);
    return `43/43 family rows and ${counts.pixelQuick}/${counts.pixelQuickExpected} quick answers match formatAll(fromRgba8(${pixelResult.rgba.join(", ")}))`;
  });

  // ── G4: clipboard through the real copy button ────────────────────────────────────────
  await step("G4", "the real copy button writes the exact pixel row text to the system clipboard", async () => {
    const expected = pixelExpected.find((row) => row.id === "hex6").text;
    const text = await clickCopy(driver, '[data-result-kind="pixel"]', "data-quick-row-id", "hex6", "pixel hex6");
    check(text === expected, `clipboard ${JSON.stringify(text)} != ${JSON.stringify(expected)}`);
    const feedback = await panelQuery(driver, `return doc.querySelector('[data-result-kind="pixel"] [data-quick-row-id="hex6"] .copy-text')?.textContent ?? "";`);
    check(feedback === "Copied", `copy feedback ${JSON.stringify(feedback)}`);
    counts.clipboardCopies += 1;
    counts.clipboardLines += text.split("\n").length;
    const file = await sidebarScreenshot(driver, "02-pixel-copied");
    screenshots.push(file);
    return `clicked the real hex6 copy button in the sidebar; system clipboard=${JSON.stringify(text)} (1 line); feedback ${JSON.stringify(feedback)}`;
  });

  // ── G5: font report through a real selection and click ────────────────────────────────
  await step("G5", "preselected text + real click: all 70 font rows and 43 text-color rows match the cores", async () => {
    await driver.switchToWindow(webHandle);
    const selected = await selectParagraph("#flow-text");
    const before = await selectionText();
    check(before === selected.text, `precondition: selection ${JSON.stringify(before)}`);
    const result = await pick(selected.x, selected.y);
    fontResult = result;
    const after = await selectionText();
    check(after === selected.text, `the selection changed after the click: ${JSON.stringify(after)}`);
    check(result.kind === "font", `expected a font result, got ${JSON.stringify(result).slice(0, 500)}`);
    const report = result.report;
    check(report?.text === selected.text, `report.text ${JSON.stringify(report?.text)} != selected ${JSON.stringify(selected.text)}`);
    check(report.chars === selected.text.length, `report.chars ${report.chars}, selected ${selected.text.length}`);
    check(report.runs?.length === 1, `report.runs ${JSON.stringify(report.runs?.map((run) => run.element))}`);
    fontRun = report.runs[0];
    const info = await waitPanel(driver, (candidate) => candidate.fontRuns === 1 && candidate.rendered, "the sidebar font result", 8000);
    check(info.rendered === (fontRun.rendered.family || "Rendered family not determined"), `headline ${JSON.stringify(info.rendered)} != ${JSON.stringify(fontRun.rendered)}`);
    fontExpected = font.formatFontAll(fontRun, { rootFontSizePx: report.root.fontSizePx, viewport: report.viewport });
    check(fontExpected.length === 70, `the font core returned ${fontExpected.length} rows, expected 70`);
    const fontScope = await readScope(driver, '[data-result-kind="font"] [data-notations-for="font-run-1"]');
    const fontCompared = compareRows(fontScope, fontExpected, "font-run-1");
    counts.fontRows = fontCompared.rows;
    counts.fontQuick = compareQuick(fontScope, fontExpected, QUICK_FONT, "font-run-1");
    counts.fontQuickExpected = QUICK_FONT.length;
    check(counts.fontRows === 70, `compared ${counts.fontRows} font rows`);
    check(counts.fontQuick === counts.fontQuickExpected, `compared ${counts.fontQuick} font quick rows`);
    counts.multilineRows = fontCompared.multiline;
    check(counts.multilineRows > 0 && counts.multilineRows === fontExpected.filter((row) => isBlock(row.text)).length, "the font run's multiline rows did not all match");

    const parsed = color.parseColor(fontRun.computed.color);
    check(parsed.ok, `the run text color ${JSON.stringify(fontRun.computed.color)} did not parse: ${JSON.stringify(parsed.error)}`);
    const colorRows = color.formatAll(parsed.color);
    check(colorRows.length === 43, `the color core returned ${colorRows.length} text-color rows, expected 43`);
    const colorScope = await readScope(driver, '[data-result-kind="font"] .run-color [data-notations-for="run-color"]');
    const colorCompared = compareRows(colorScope, colorRows, "run-color");
    counts.textColorRows = colorCompared.rows;
    check(counts.textColorRows === 43, `compared ${counts.textColorRows} text-color rows`);
    const colorLine = await panelQuery(driver, `return doc.querySelector('[data-result-kind="font"] .run-color .color-line > .value')?.textContent ?? null;`);
    check(colorLine === fontRun.computed.color, `text-color line ${JSON.stringify(colorLine)} != ${JSON.stringify(fontRun.computed.color)}`);
    await scrollPanelTop(driver);
    const file = await screenshot(driver, "03-font");
    screenshots.push(file);
    return `selection ${selected.text.length} chars; run "${fontRun.element.description}" ${fontRun.chars} chars; rendered ${JSON.stringify(fontRun.rendered.family)}; 70/70 font rows, 4/4 quick, ${counts.multilineRows} multiline rows exact; 43/43 text-color rows from ${JSON.stringify(fontRun.computed.color)}`;
  });

  // ── G6: multiline clipboard copy ───────────────────────────────────────────────────────
  await step("G6", "the multiline declaration block copies exactly through the real copy button", async () => {
    check(fontResult && fontRun, "the font result from G5 is missing");
    const expected = fontExpected.find((row) => row.id === "declaration-block");
    check(expected && expected.text.includes("\n"), "the declaration-block row is not multiline");
    await openFamily(driver, '[data-result-kind="font"] [data-notations-for="font-run-1"]', "css-block");
    const text = await clickCopy(driver, '[data-result-kind="font"] [data-notations-for="font-run-1"]', "data-row-id", "declaration-block", "declaration-block");
    check(text === expected.text, `clipboard ${JSON.stringify(text.slice(0, 160))}... != ${JSON.stringify(expected.text.slice(0, 160))}...`);
    const expectedLines = expected.text.split("\n").length;
    const actualLines = text.split("\n").length;
    check(actualLines === expectedLines, `clipboard had ${actualLines} lines, expected ${expectedLines}`);
    counts.clipboardCopies += 1;
    counts.clipboardLines += actualLines;
    const file = await sidebarScreenshot(driver, "04-font-copied");
    screenshots.push(file);
    return `opened the css-block family and clicked the real declaration-block copy button; system clipboard is ${text.length} chars in ${actualLines} lines, exact`;
  });

  // ── G7: the bundled interface font ─────────────────────────────────────────────────────
  await step("G7", "body uses JetBrainsMonoNL Nerd Font Mono; the three bundled woff2 files load", async () => {
    const info = await panelQuery(driver, `
      return (async () => {
        const family = ${JSON.stringify(FONT_FAMILY)};
        const loads = [];
        for (const weight of [400, 600, 700]) {
          const faces = await doc.fonts.load(weight + ' 16px "' + family + '"');
          loads.push({ weight, statuses: faces.map((face) => face.status) });
        }
        const faces = [];
        for (const face of doc.fonts) faces.push({ family: face.family, weight: face.weight, status: face.status });
        const rules = [];
        for (const sheet of doc.styleSheets) {
          let list = [];
          try { list = [...sheet.cssRules]; } catch (error) { continue; }
          for (const rule of list) {
            if (rule.type !== 5 && rule.constructor?.name !== "CSSFontFaceRule") continue;
            rules.push({ weight: rule.style.getPropertyValue("font-weight"), src: rule.style.getPropertyValue("src") });
          }
        }
        return {
          family: getComputedStyle(doc.body).fontFamily,
          check: doc.fonts.check('16px "' + family + '"'),
          faces,
          loads,
          rules,
        };
      })();
    `);
    const first = info.family.split(",")[0].trim().replace(/^["']|["']$/g, "");
    check(first === FONT_FAMILY, `body font family starts with ${JSON.stringify(first)}, expected ${JSON.stringify(FONT_FAMILY)} (${info.family})`);
    check(info.check === true, "document.fonts.check returned false for the interface font");
    const familyFaces = info.faces.filter((face) => face.family.replace(/["']/g, "") === FONT_FAMILY);
    check(familyFaces.length === 3, `document.fonts has ${familyFaces.length} faces for the family, expected 3`);
    for (const weight of ["400", "600", "700"]) {
      const face = familyFaces.find((entry) => entry.weight === weight);
      check(face?.status === "loaded", `the ${weight} face is ${JSON.stringify(face?.status)}`);
    }
    check(info.rules.length === 3, `the stylesheet declares ${info.rules.length} @font-face rules, expected 3`);
    for (const file of FONT_FILES) {
      check(info.rules.some((rule) => rule.src.includes(file)), `no @font-face rule names ${file}: ${JSON.stringify(info.rules)}`);
    }
    return `body ${JSON.stringify(info.family)}; check=true; faces 400/600/700 loaded; @font-face srcs ${FONT_FILES.join(", ")}; loads ${JSON.stringify(info.loads)}`;
  });

  // ── G8: tab switch and back ────────────────────────────────────────────────────────────
  await step("G8", "switching tabs and back: the sidebar switch and status describe the front tab", async () => {
    const second = await driver.newTab(`${originA}/flow.html?other-tab=${Date.now()}`);
    await until(() => driver.execute("return document.readyState === 'complete'"), { label: "the other tab to load" });
    const offInfo = await waitPanel(driver, (candidate) => candidate.state?.on === false && candidate.state?.tabId !== webTabId, "the sidebar to describe the other tab", 12_000);
    check(offInfo.bodyState === "off" && offInfo.checked === false && /^off$/i.test(offInfo.word ?? ""), `the sidebar still describes the old tab: ${JSON.stringify(offInfo)}`);
    check(offInfo.status === "Off for this tab.", `off status ${JSON.stringify(offInfo.status)}`);
    const offScroll = await scrollPanelTop(driver);
    check(offScroll?.y === 0, `the sidebar did not scroll to the top: ${JSON.stringify(offScroll)}`);
    screenshots.push(await screenshot(driver, "05-other-tab"));

    await driver.switchToWindow(webHandle);
    const backInfo = await waitPanel(driver, (candidate) => candidate.state?.on === true && candidate.state?.tabId === webTabId, "the sidebar to return to the picker tab", 12_000);
    check(backInfo.bodyState === "on" && backInfo.checked === true && /^on$/i.test(backInfo.word ?? ""), `the sidebar did not return to the picker tab: ${JSON.stringify(backInfo)}`);
    check(/^On for this tab\./.test(backInfo.status ?? ""), `on status ${JSON.stringify(backInfo.status)}`);
    const backScroll = await scrollPanelTop(driver);
    check(backScroll?.y === 0, `the sidebar did not scroll to the top: ${JSON.stringify(backScroll)}`);
    screenshots.push(await screenshot(driver, "06-back-on"));
    return `other tab ${second}: State ${JSON.stringify(offInfo.state)} panel ${JSON.stringify({ state: offInfo.bodyState, checked: offInfo.checked, status: offInfo.status })}; back: State ${JSON.stringify(backInfo.state)} panel ${JSON.stringify({ state: backInfo.bodyState, checked: backInfo.checked, status: backInfo.status })}`;
  });

  // ── G9: cross-origin navigation and the off reason ────────────────────────────────────
  await step("G9", "cross-origin navigation turns the picker off and the sidebar shows a reason", async () => {
    await driver.switchToWindow(webHandle);
    crossOriginAt = Date.now();
    await navigate(`${originB}/flow-other.html`);
    const info = await waitPanel(driver, (candidate) => candidate.state?.on === false && typeof candidate.state?.reason === "string" && candidate.state.reason.length > 0,
      "the sidebar to report off with a reason after the cross-origin navigation", 15_000);
    check(info.state.tabId === webTabId, `State ${JSON.stringify(info.state)} is about tab ${info.state.tabId}, expected ${webTabId}`);
    check(/turned off/i.test(info.state.reason) && /toolbar button/i.test(info.state.reason), `reason is not in user words: ${info.state.reason}`);
    check(info.bodyState === "off" && info.checked === false && /^off$/i.test(info.word ?? ""), `panel ${JSON.stringify(info)}`);
    check(info.status === info.state.reason, `status ${JSON.stringify(info.status)} != reason ${JSON.stringify(info.state.reason)}`);
    check(info.offReason === info.state.reason, `the off reason is not visible: ${JSON.stringify(info.offReason)}`);
    check((await readStore(driver)).state?.tabs?.[String(webTabId)] !== true, "rbx:state still marks the tab on");
    const offScroll = await scrollPanelTop(driver);
    check(offScroll?.y === 0, `the sidebar did not scroll to the top: ${JSON.stringify(offScroll)}`);
    screenshots.push(await screenshot(driver, "07-cross-origin"));
    const beforeClick = (await readStore(driver)).last;
    await driver.performActions([{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
      { type: "pointerMove", duration: 0, origin: "viewport", x: 60, y: 450 },
      { type: "pointerDown", button: 0 },
      { type: "pointerUp", button: 0 },
    ] }]);
    await driver.releaseActions().catch(() => undefined);
    await sleep(800);
    const afterClick = (await readStore(driver)).last;
    check(JSON.stringify(afterClick) === JSON.stringify(beforeClick), `a click on the cross-origin page still wrote rbx:last: ${JSON.stringify(afterClick)?.slice(0, 300)}`);
    return `on=false; reason=${JSON.stringify(info.state.reason)}; the sidebar shows it in the status line and .off-reason; a later click wrote nothing`;
  });

  // ── G10: network, CSP and console ─────────────────────────────────────────────────────
  await step("G10", "no extension HTTP request, no CSP violation, no page or extension console error; loopback fixtures only", async () => {
    const requests = await collectNetwork();
    const messages = await collectConsole();
    check(requests.length > 0, "the chrome http-on-modify-request observer recorded nothing");
    const extensionRequests = requests.filter((entry) => entry.addonId === GECKO_ID || entry.isExtension === true || String(entry.principalURI ?? "").startsWith("moz-extension://"));
    check(extensionRequests.length === 0, `the extension made HTTP requests: ${JSON.stringify(extensionRequests.slice(0, 6))}`);
    const fixtureSeen = requests.filter((entry) => entry.uri.startsWith(originA) || entry.uri.startsWith(originB));
    check(fixtureSeen.length > 0, `the observer saw no fixture request: ${JSON.stringify(requests.slice(0, 4))}`);
    const served = serversToClose.flatMap((entry) => entry.requests);
    const unexpected = served.filter((request) => !ALLOWED_PATHS.has(request.path));
    const failed = served.filter((request) => request.status !== 200 && request.status !== 204);
    const nonLoopback = served.filter((request) => !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.host));
    check(unexpected.length === 0, `the fixture servers were asked for something no fixture names: ${JSON.stringify(unexpected.slice(0, 6))}`);
    check(failed.length === 0, `the fixture servers answered with errors: ${JSON.stringify(failed.slice(0, 6))}`);
    check(nonLoopback.length === 0, `the fixture servers saw non-loopback Host headers: ${JSON.stringify(nonLoopback.slice(0, 6))}`);
    const cspViolations = messages.filter((entry) => entry.category === "CSP" || /content security policy/i.test(entry.message));
    check(cspViolations.length === 0, `CSP violations: ${JSON.stringify(cspViolations.slice(0, 6))}`);
    const relevantErrors = messages.filter((entry) => entry.isError && (String(entry.sourceName).startsWith(originA) || String(entry.sourceName).startsWith(originB) || String(entry.sourceName).startsWith(extBase) || /rosebutton/i.test(entry.message)));
    check(relevantErrors.length === 0, `page/extension console errors: ${JSON.stringify(relevantErrors.slice(0, 8))}`);
    // Firefox 162 reports the *caught* tabs.sendMessage rejection ("Could not establish
    // connection. Receiving end does not exist.") from the cross-origin navigation as a
    // chrome-javascript "uncaught exception: Object { message }" console entry, with no source
    // and isError false. It is not a page or extension script error; name it exactly instead of
    // dropping it. A real page/extension error has a source or isError, so it cannot hide here.
    const knownEngineReports = messages.filter((entry) =>
      entry.category === "chrome javascript" &&
      String(entry.sourceName ?? "") === "" &&
      entry.isError === false &&
      /uncaught exception: Object \{ message \}/.test(entry.message));
    for (const entry of knownEngineReports) {
      check(entry.at >= crossOriginAt, `an unexplained chrome-javascript message appeared before the cross-origin off path: ${JSON.stringify(entry)}`);
    }
    check(knownEngineReports.length <= 1, `the caught tabs.sendMessage rejection was reported ${knownEngineReports.length} times: ${JSON.stringify(knownEngineReports)}`);
    const unexplained = messages.filter((entry) => !knownEngineReports.includes(entry) && (entry.isError || entry.category === "CSP" || /content security policy/i.test(entry.message) || String(entry.sourceName ?? "").startsWith(originA) || String(entry.sourceName ?? "").startsWith(originB) || String(entry.sourceName ?? "").startsWith(extBase) || /rosebutton/i.test(entry.message)));
    check(unexplained.length === 0, `unexplained console messages: ${JSON.stringify(unexplained.slice(0, 8))}`);
    return `${requests.length} http(s) requests observed, 0 from the extension, ${fixtureSeen.length} fixture requests; servers served ${served.length} loopback requests (${[...new Set(served.map((request) => request.path))].join(", ")}), 0 failures, 0 unexpected paths; ${messages.length} console messages: 0 CSP, 0 page/extension script errors, ${knownEngineReports.length} known Firefox chrome-javascript report(s) of the caught tabs.sendMessage rejection after the cross-origin off`;
  });
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  log(`fatal: ${fatal}`);
  if (driver) {
    try { await writeFile(path.join(FLOW, "firefox-error.png"), await driver.screenshot()); } catch { /* no screenshot */ }
  }
  await collectNetwork().catch(() => undefined);
  await collectConsole().catch(() => undefined);
} finally {
  await collectNetwork().catch(() => undefined);
  await collectConsole().catch(() => undefined);
  if (driver) await driver.close().catch((error) => log(`driver close failed: ${error.message}`));
  if (gecko) await gecko.stop().catch((error) => log(`geckodriver stop failed: ${error.message}`));
  for (const entry of serversToClose) await closeServer(entry).catch(() => undefined);
}

const expectedSteps = 10;
const passed = steps.filter((entry) => entry.ok).length;
const ok = ONLY.length === 0 && fatal === null && steps.length === expectedSteps && passed === expectedSteps;
const evidence = {
  ok,
  firefox: FIREFOX,
  geckodriver: GECKODRIVER,
  display: process.env.DISPLAY ?? null,
  extension: extensionInfo,
  xpi: XPI,
  steps,
  counts,
  screenshots,
  network: { requests: networkRequests, servers: serversToClose.map((entry) => ({ port: entry.port, requests: entry.requests })) },
  console: consoleMessages,
  knownConsoleReports: consoleMessages.filter((entry) => entry.category === "chrome javascript" && String(entry.sourceName ?? "") === "" && /uncaught exception: Object \{ message \}/.test(entry.message)),
  fatal,
};
await mkdir(FLOW, { recursive: true });
await writeFile(RESULT_PATH, `${JSON.stringify(evidence, null, 2)}\n`);

log(`screenshots: ${screenshots.length} files under ${SHOTS}`);
for (const file of screenshots) log(`  ${file}`);
log(`compared: pixel ${counts.pixelRows}/43 rows + ${counts.pixelQuick}/${counts.pixelQuickExpected} quick; font ${counts.fontRows}/70 + ${counts.fontQuick}/${counts.fontQuickExpected} quick; text color ${counts.textColorRows}/43; multiline ${counts.multilineRows} exact; clipboard ${counts.clipboardCopies} copies/${counts.clipboardLines} lines`);
log(`result -> ${RESULT_PATH}`);
for (const entry of steps) log(`${entry.ok ? "PASS" : "FAIL"} ${entry.id} ${entry.title}`);
if (fatal) log(`FATAL: ${fatal.split("\n")[0]}`);
log(`overall=${ok ? "PASS" : "FAIL"} (${passed}/${expectedSteps} steps, ${screenshots.length} screenshots)`);
process.exit(ok ? 0 : 1);
