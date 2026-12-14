#!/usr/bin/env node
// Zero-dependency, real-Chromium end-to-end check of the whole rosebutton flow:
// toolbar button -> picker injected -> page click -> background report -> real side panel.
//
// What this script does, in order:
//   1. builds the chrome (or edge) store target with `node tools/build.mjs --target ... --out
//      /fast/scratch/rosebuttonxxt-surface/flow/dist-chromium` and loads that unpacked build
//      (never the repository root) into a disposable Chromium over CDP;
//   2. serves one deterministic, self-contained fixture page from two loopback origins (no
//      external request is possible: the server is the only HTTP origin and it is local);
//   3. drives the real toolbar-button path (`Extensions.triggerAction`) so the background gets
//      the activeTab grant, injects src/content/picker.js and opens the real side panel;
//   4. clicks a known pixel and a preselected paragraph with trusted CDP input, reads the
//      result from chrome.storage.session `rbx:last`, and compares the panel DOM against the
//      real cores imported under Node:
//        - pixel: headline, all 43 `.families [data-row-id]` rows and 4 quick answers;
//        - font: all 70 rows in [data-notations-for="font-run-1"] and all 43 text-color rows
//          in the run's `run-color` scope, including every multiline row;
//   5. clicks the real copy buttons and reads the actual clipboard back;
//   6. proves the interface font: body family, document.fonts.check, the three bundled woff2
//      files loaded (document.fonts statuses + CDP font requests after a cache-disabled reload);
//   7. switches to another tab and back, checks the panel switch/status describe the front tab,
//      then navigates cross-origin and checks the off reason is visible;
//   8. monitors CDP Network/Log/Runtime on the page, the side panel and the service worker and
//      asserts no extension-originated HTTP request, no CSP violation, no console error;
//   9. saves a screenshot of every state under /fast/scratch/rosebuttonxxt-surface/flow/chromium/
//      and prints a summary with the exact comparison counts.
//
// Run (Node 24 from fnm):
//   node tools/e2e/flow-chromium.mjs
// Edge:
//   ROSEBUTTON_BROWSER=/usr/bin/microsoft-edge-stable node tools/e2e/flow-chromium.mjs
//   (RBX_BROWSER is accepted as an alias.)
// Harness development only: ROSEBUTTON_FLOW_ONLY=F2,F3 runs those steps; it never exits 0.
//
// The worktree's own dist/ is never touched; every build output lives under the scratch path
// above. Exit 0 only when every step passed and the full flow ran.

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const FLOW = "/fast/scratch/rosebuttonxxt-surface/flow";
const SHOTS = join(FLOW, "chromium");
const BUILD_OUT = join(FLOW, "dist-chromium");
const PROFILE_ROOT = join(FLOW, "profiles-chromium");
const RESULT_PATH = join(FLOW, "chromium-result.json");
const BROWSER = process.env.ROSEBUTTON_BROWSER ?? process.env.RBX_BROWSER ?? "/usr/bin/chromium";
const TARGET = /edge/i.test(BROWSER) ? "edge" : "chrome";
const EXTENSION = join(BUILD_OUT, TARGET);
const FNM_BIN = join(process.env.HOME ?? "", ".local/share/fnm/aliases/default/bin");
const ENV = { ...process.env, PATH: `${FNM_BIN}:${process.env.PATH ?? ""}` };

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

const color = await import(pathToFileURL(join(ROOT, "src/color/index.js")).href);
const font = await import(pathToFileURL(join(ROOT, "src/font/index.js")).href);

const log = (message) => process.stdout.write(`[flow-chromium] ${message}\n`);
const tail = (text, chars = 5000) => (text.length > chars ? text.slice(-chars) : text);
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
    const path = decodeURIComponent(url.pathname);
    const record = (status, bytes) => requests.push({
      method: request.method, path, query: url.search, host: request.headers.host ?? "",
      status, bytes, ms: Date.now() - started,
    });
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "Cache-Control": "no-store" });
      response.end();
      record(405, 0);
      return;
    }
    if (path === "/favicon.ico") {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      record(204, 0);
      return;
    }
    const body = PAGES.get(path);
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

// ── CDP over --remote-debugging-pipe ──────────────────────────────────────────────────────

class PipeCdp {
  constructor(write, read) {
    this.write = write;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Set();
    let buffer = Buffer.alloc(0);
    read.on("data", (data) => {
      buffer = Buffer.concat([buffer, data]);
      let end;
      while ((end = buffer.indexOf(0)) >= 0) {
        const message = JSON.parse(buffer.subarray(0, end).toString("utf8"));
        buffer = buffer.subarray(end + 1);
        if (message.id !== undefined) {
          const pending = this.pending.get(message.id);
          if (!pending) continue;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
          else pending.resolve(message.result ?? {});
        } else {
          for (const handler of this.handlers) handler(message);
        }
      }
    });
  }

  send(method, params = {}, sessionId, timeoutMs = 25_000) {
    const id = this.nextId++;
    return new Promise((resolveSend, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveSend, reject, timer, method });
      this.write.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  on(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
}

async function waitFor(fn, label, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${label}${last ? ` (${last.message})` : ""}`);
}

class Browser {
  static async launch() {
    const profile = join(PROFILE_ROOT, `profile-${Date.now()}`);
    const args = [
      "--headless=new",
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-position=0,0",
      "--window-size=1280,960",
      "--force-device-scale-factor=1",
      "about:blank",
    ];
    const child = spawn(BROWSER, args, { env: ENV, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], detached: true });
    const stderr = { text: "" };
    child.stderr.on("data", (data) => { stderr.text = tail(stderr.text + data, 20_000); });
    const cdp = new PipeCdp(child.stdio[3], child.stdio[4]);
    const browser = new Browser(child, cdp, stderr, profile);
    try {
      const version = await cdp.send("Browser.getVersion", {}, undefined, 30_000);
      browser.product = version.product;
      const manifest = JSON.parse(await readFile(join(EXTENSION, "manifest.json"), "utf8"));
      const loaded = await cdp.send("Extensions.loadUnpacked", { path: EXTENSION }, undefined, 30_000);
      browser.extensionId = loaded.id;
      browser.workerUrl = `chrome-extension://${loaded.id}/${manifest.background.service_worker}`;
      browser.panelUrl = `chrome-extension://${loaded.id}/${manifest.side_panel.default_path}`;
      return browser;
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw new Error(`${error.message}\nchromium stderr:\n${tail(stderr.text)}`);
    }
  }

  constructor(child, cdp, stderr, profile) {
    this.child = child;
    this.cdp = cdp;
    this.stderr = stderr;
    this.profile = profile;
    this.sessionNames = new Map();
    this.requests = [];
    this.errors = [];
    this.csp = [];
    this.blocked = [];
    this.workerTargets = new Set();
    this.closed = false;
    this.runId = 0;
    cdp.on((message) => {
      const where = this.sessionNames.get(message.sessionId);
      if (!where) return;
      if (message.method === "Network.requestWillBeSent") {
        this.requests.push({
          where,
          url: message.params.request?.url ?? "",
          method: message.params.request?.method ?? "",
          type: message.params.type ?? "",
          initiator: message.params.initiator?.url ?? "",
        });
      } else if (message.method === "Network.loadingFailed") {
        if (message.params.blockedReason) {
          this.blocked.push({ where, reason: message.params.blockedReason, error: message.params.errorText ?? "", type: message.params.type ?? "" });
        }
      } else if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails ?? {};
        this.errors.push({ where, kind: "exception", text: details.exception?.description ?? details.text ?? "" });
      } else if (message.method === "Runtime.consoleAPICalled") {
        if (message.params.type === "error" || message.params.type === "assert") {
          this.errors.push({ where, kind: "console", text: message.params.args.map((arg) => arg.value ?? arg.description).join(" ") });
        }
      } else if (message.method === "Log.entryAdded") {
        const entry = message.params.entry;
        if (entry.level === "error") this.errors.push({ where, kind: "log", source: entry.source, text: `${entry.text} ${entry.url ?? ""}`.trim() });
        if (/content security policy/i.test(entry.text ?? "") || /csp/i.test(entry.source ?? "")) {
          this.csp.push({ where, source: entry.source, text: entry.text });
        }
      } else if (message.method === "Target.targetCreated") {
        const info = message.params.targetInfo;
        if (info.type === "service_worker" && info.url === this.workerUrl) void this.attachWorkerTarget(info.targetId);
      }
    });
  }

  async attach(targetId, where) {
    const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
    this.sessionNames.set(sessionId, where);
    await this.cdp.send("Runtime.enable", {}, sessionId);
    await this.cdp.send("Log.enable", {}, sessionId).catch(() => undefined);
    await this.cdp.send("Network.enable", {}, sessionId).catch(() => undefined);
    return sessionId;
  }

  async attachWorkerTarget(targetId) {
    if (this.workerTargets.has(targetId)) return;
    this.workerTargets.add(targetId);
    try {
      this.worker = await this.attach(targetId, "service worker");
    } catch {
      this.workerTargets.delete(targetId);
    }
  }

  async evaluate(sessionId, expression, timeoutMs = 25_000) {
    const result = await this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId, timeoutMs);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "evaluate failed");
    return result.result?.value;
  }

  async targets() {
    return (await this.cdp.send("Target.getTargets", { filter: [{}] })).targetInfos;
  }

  async start() {
    await this.cdp.send("Target.setDiscoverTargets", { discover: true });
    const workerTarget = await waitFor(async () => (await this.targets()).find((target) => target.type === "service_worker" && target.url === this.workerUrl), "the extension service worker", 25_000);
    await this.attachWorkerTarget(workerTarget.targetId);
    const { targetId } = await this.cdp.send("Target.createTarget", { url: "about:blank" });
    this.pageTargetId = targetId;
    this.page = await this.attach(targetId, "page");
    await this.cdp.send("Page.enable", {}, this.page);
    for (const target of await this.targets()) {
      if (target.type === "page" && target.targetId !== this.pageTargetId) {
        await this.cdp.send("Target.closeTarget", { targetId: target.targetId }).catch(() => undefined);
      }
    }
    await this.navigate("/flow.html");
  }

  async navigate(path) {
    this.runId += 1;
    const base = path.startsWith("http") ? path : `${this.origin}${path}`;
    const url = `${base}${base.includes("?") ? "&" : "?"}run=${this.runId}`;
    await this.cdp.send("Page.navigate", { url }, this.page);
    await waitFor(() => this.evaluate(this.page, "document.readyState === 'complete'"), `page load ${url}`, 20_000);
    await this.evaluate(this.page, "document.fonts.ready.then(() => true)").catch(() => undefined);
    await sleep(120);
    return url;
  }

  async tabTargetFor(url) {
    return waitFor(async () => {
      const tabs = (await this.targets()).filter((target) => target.type === "tab");
      return tabs.find((target) => target.url === url) ?? (tabs.length === 1 ? tabs[0] : null);
    }, `the tab target for ${url}`, 12_000);
  }

  async ensurePanel() {
    if (this.panel) return;
    const target = await waitFor(async () => (await this.targets()).find((targetInfo) => targetInfo.type === "page" && targetInfo.url === this.panelUrl), "the side panel page", 25_000);
    this.panel = await this.attach(target.targetId, "side panel");
    await this.cdp.send("Page.enable", {}, this.panel).catch(() => undefined);
    await waitFor(() => this.evaluate(this.panel, "document.readyState === 'complete'"), "the side panel page to load", 20_000);
  }

  /** Reload with the cache disabled so the three bundled font files are requested and logged
   *  by the Network domain of this panel session (a real browser fetch, extension origin). */
  async reloadPanelForFontProof() {
    await this.cdp.send("Network.setCacheDisabled", { cacheDisabled: true }, this.panel);
    await this.cdp.send("Page.reload", { ignoreCache: true }, this.panel);
    await waitFor(() => this.evaluate(this.panel, "document.readyState === 'complete'"), "the side panel to reload", 20_000);
    await sleep(200);
  }

  async panelStore() {
    const raw = await this.evaluate(this.panel, `chrome.storage.session.get(${JSON.stringify([KEY.LAST, KEY.STATE])}).then((value) => JSON.stringify(value ?? {}))`);
    return JSON.parse(raw || "{}");
  }

  async panelState() {
    const raw = await this.evaluate(this.panel, `chrome.runtime.sendMessage({ type: ${JSON.stringify(MSG.GET_STATE)} }).then((state) => JSON.stringify(state ?? null))`);
    return raw ? JSON.parse(raw) : null;
  }

  async panelEval(expression) {
    return this.evaluate(this.panel, expression);
  }

  async panelText() {
    return this.evaluate(this.panel, "document.body.innerText");
  }

  async activeTabs() {
    const raw = await this.evaluate(this.panel, `chrome.tabs.query({ active: true, lastFocusedWindow: true }).then((tabs) => JSON.stringify(tabs.map((tab) => ({ id: tab.id }))))`);
    return JSON.parse(raw || "[]");
  }

  async isOn() {
    return (await this.panelStore())[KEY.STATE]?.tabs?.[String(this.tabId)] === true;
  }

  async waitOn(expected, label, timeoutMs = 15_000) {
    return waitFor(async () => ((await this.isOn()) === expected ? true : null), label, timeoutMs);
  }

  async waitPanelState(predicate, label, timeoutMs = 15_000) {
    return waitFor(async () => {
      const state = await this.panelState().catch(() => null);
      return state && predicate(state) ? state : null;
    }, label, timeoutMs);
  }

  async waitLayoutStable() {
    let width = -1;
    let stable = 0;
    await waitFor(async () => {
      const next = await this.evaluate(this.page, "innerWidth");
      stable = next === width ? stable + 1 : 0;
      width = next;
      return stable >= 4;
    }, "the page width to settle", 10_000);
  }

  async click(sessionId, x, y) {
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sessionId);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 }, sessionId);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 }, sessionId);
  }

  async pick(x, y) {
    const before = (await this.panelStore())[KEY.LAST]?.at ?? 0;
    await this.click(this.page, x, y);
    return waitFor(async () => {
      const last = (await this.panelStore())[KEY.LAST];
      return last && last.at > before ? last : null;
    }, `rbx:last after the click at (${x}, ${y})`, 8000);
  }

  async selectParagraph(selector) {
    const selected = await this.evaluate(this.page, `(() => {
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
    })()`);
    check(selected && selected.text.trim().length > 0, `could not preselect text in ${selector}`);
    return selected;
  }

  async selectionText() {
    return this.evaluate(this.page, "window.getSelection()?.toString() ?? ''");
  }

  async pageRect(selector) {
    return this.evaluate(this.page, `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
    })()`);
  }

  async panelRect(scopeSelector, rowAttribute, rowId, button = "button.copy") {
    return this.panelEval(`(() => {
      const scope = document.querySelector(${JSON.stringify(scopeSelector)});
      if (!scope) return null;
      const row = [...scope.querySelectorAll("[${rowAttribute}]")].find((element) => element.getAttribute(${JSON.stringify(rowAttribute)}) === ${JSON.stringify(rowId)});
      if (!row) return null;
      const target = row.querySelector(${JSON.stringify(button)});
      if (!target) return null;
      target.scrollIntoView({ block: "center", inline: "center" });
      const rect = target.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), width: rect.width, height: rect.height };
    })()`);
  }

  /** Open one of the folded families with a trusted click on its summary. */
  async openFamily(scopeSelector, familyId) {
    const rect = await this.panelEval(`(() => {
      const scope = document.querySelector(${JSON.stringify(scopeSelector)});
      const details = scope?.querySelector('details.family[data-family-id="' + ${JSON.stringify(familyId)} + '"]');
      if (!details) return null;
      const summary = details.querySelector(":scope > summary");
      if (!summary) return null;
      summary.scrollIntoView({ block: "center" });
      const box = summary.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()`);
    check(rect, `the ${familyId} family is missing from the panel`);
    await this.click(this.panel, rect.x, rect.y);
    await waitFor(() => this.panelEval(`document.querySelector(${JSON.stringify(scopeSelector)}).querySelector('details.family[data-family-id="' + ${JSON.stringify(familyId)} + '"]').open === true`), `the ${familyId} family to open`, 4000);
  }

  async readClipboard() {
    const outcome = await this.panelEval(`navigator.clipboard.readText().then((text) => ({ ok: true, text }), (error) => ({ ok: false, name: error.name, message: error.message }))`);
    check(outcome?.ok, `navigator.clipboard.readText failed: ${outcome?.name}: ${outcome?.message}`);
    return outcome.text;
  }

  async clickCopy(scopeSelector, rowAttribute, rowId, label) {
    const rect = await this.panelRect(scopeSelector, rowAttribute, rowId);
    check(rect, `${label}: the copy button for ${rowId} is not in the panel`);
    await this.click(this.panel, rect.x, rect.y);
    await waitFor(() => this.panelEval(`(() => {
      const row = [...document.querySelectorAll("[${rowAttribute}]")].find((element) => element.getAttribute(${JSON.stringify(rowAttribute)}) === ${JSON.stringify(rowId)});
      return row?.querySelector("button.copy")?.getAttribute("data-copy-state") === "copied";
    })()`), `${label}: the copy button to report "copied"`, 5000);
    return this.readClipboard();
  }

  async capture(sessionId) {
    const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png" }, sessionId, 30_000);
    return Buffer.from(data, "base64");
  }

  async saveShot(name) {
    const files = [];
    if (this.panel) {
      const file = join(SHOTS, `${name}-panel.png`);
      await writeFile(file, await this.capture(this.panel));
      files.push(file);
    }
    if (this.page) {
      const file = join(SHOTS, `${name}-page.png`);
      await writeFile(file, await this.capture(this.page));
      files.push(file);
    }
    return files;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try { process.kill(-this.child.pid, "SIGTERM"); } catch { /* already gone */ }
    await Promise.race([once(this.child, "exit"), sleep(4000)]).catch(() => undefined);
    try { process.kill(-this.child.pid, "SIGKILL"); } catch { /* already gone */ }
    await rm(this.profile, { recursive: true, force: true }).catch(() => undefined);
  }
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

/** Read one notations scope exactly as rendered: every family, every row, every quick row. */
async function readScope(browser, scopeSelector) {
  return browser.panelEval(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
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
      quickBeforeFamilies: Boolean(quickSection && familyList && (quickSection.compareDocumentPosition(familyList) & Node.DOCUMENT_POSITION_FOLLOWING)),
    };
  })()`);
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

// ── Main ─────────────────────────────────────────────────────────────────────────────────

const browsers = [];
const servers = [];
let browser = null;
let originA = null;
let originB = null;

try {
  await rm(SHOTS, { recursive: true, force: true });
  await rm(PROFILE_ROOT, { recursive: true, force: true });
  await mkdir(SHOTS, { recursive: true });
  await mkdir(PROFILE_ROOT, { recursive: true });

  log(`building target ${TARGET} into ${BUILD_OUT} (the worktree dist/ is not touched)`);
  execFileSync(process.execPath, [join(ROOT, "tools/build.mjs"), "--target", TARGET, "--out", BUILD_OUT, "--no-zip"], { env: ENV, stdio: ["ignore", "inherit", "inherit"] });
  const manifest = JSON.parse(await readFile(join(EXTENSION, "manifest.json"), "utf8"));
  check(existsSync(join(EXTENSION, "src/content/picker.js")), `the build is missing src/content/picker.js under ${EXTENSION}`);
  check(existsSync(join(EXTENSION, "src/panel.html")), `the build is missing src/panel.html under ${EXTENSION}`);
  const builtFiles = (await readdir(join(EXTENSION, "src/assets/fonts"))).filter((name) => name.endsWith(".woff2")).sort();
  check(FONT_FILES.every((name) => builtFiles.includes(name)), `the build is missing bundled fonts: ${JSON.stringify(builtFiles)}`);
  log(`made extension build: ${EXTENSION} (${builtFiles.length} woff2 files, ${manifest.name} ${manifest.version})`);

  const serverA = await startFixtureServer();
  const serverB = await startFixtureServer();
  servers.push(serverA, serverB);
  originA = `http://127.0.0.1:${serverA.port}`;
  originB = `http://127.0.0.1:${serverB.port}`;
  log(`fixtures: ${originA} and cross-origin ${originB} (loopback only)`);

  browser = await Browser.launch();
  browser.name = "chromium";
  browsers.push(browser);
  browser.origin = originA;
  log(`${browser.product} (${BROWSER}); extension ${browser.extensionId}; built tree ${EXTENSION}`);

  await browser.start();
  const tab = await browser.tabTargetFor(`${originA}/flow.html?run=1`);
  browser.tabTargetId = tab.targetId;
  await browser.cdp.send("Extensions.triggerAction", { id: browser.extensionId, targetId: tab.targetId });
  await browser.ensurePanel();

  // ── F1: real toolbar path and the side panel ───────────────────────────────────────────
  await step("F1", "toolbar action turns the picker on and opens the real side panel", async () => {
    const tabs = Object.keys((await browser.panelStore())[KEY.STATE]?.tabs ?? {});
    check(tabs.length === 1, `rbx:state marks ${tabs.length} tabs on, expected one`);
    browser.tabId = Number(tabs[0]);
    check(Number.isInteger(browser.tabId), `background published a non-numeric tab id ${JSON.stringify(tabs[0])}`);
    const state = await browser.waitPanelState((candidate) => candidate.on === true, "rbx:get-state reports the tab on");
    check(state.tabId === browser.tabId && state.surface === "sidePanel" && !("reason" in state), `State ${JSON.stringify(state)}`);
    const badge = await browser.panelEval(`chrome.action.getBadgeText({ tabId: ${browser.tabId} })`);
    check(badge === "ON", `badge text ${JSON.stringify(badge)}, expected "ON"`);
    const panel = await browser.panelEval(`({
      state: document.body.getAttribute("data-picker-state"),
      checked: document.querySelector("[data-picker-toggle]").checked,
      word: document.querySelector("[data-switch-word]").textContent,
      status: document.querySelector("[data-panel-status]").textContent,
      surface: ${JSON.stringify(state.surface)},
    })`);
    check(panel.state === "on" && panel.checked === true && /^on$/i.test(panel.word), `panel switch ${JSON.stringify(panel)}`);
    check(panel.status === "On for this tab. Select text and click for its font, or click a pixel for its color.", `panel status ${JSON.stringify(panel.status)}`);
    check(manifest.permissions.includes("sidePanel") && !("host_permissions" in manifest) && !manifest.permissions.includes("debugger"),
      `manifest permissions ${JSON.stringify(manifest.permissions)}`);
    check(/connect-src 'none'/.test(manifest.content_security_policy?.extension_pages ?? ""), "manifest CSP lost connect-src 'none'");
    check(manifest.side_panel?.default_path === "src/panel.html", `manifest side panel ${JSON.stringify(manifest.side_panel)}`);
    check(EXTENSION.startsWith(FLOW), `the unpacked extension must be the built tree under ${FLOW}, got ${EXTENSION}`);
    await browser.waitLayoutStable();
    const files = await browser.saveShot("00-picker-on");
    screenshots.push(...files);
    return `State ${JSON.stringify(state)}; badge ${badge}; extension ${browser.extensionId}; build ${EXTENSION}; panel ${panel.status}`;
  });

  // The clipboard grant is harness setup, not part of one step: the panel pages get
  // clipboard read/write for chrome-extension://<id> once the real side panel exists.
  await browser.cdp.send("Browser.grantPermissions", { origin: `chrome-extension://${browser.extensionId}`, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });

  // ── F2: pixel click through the real picker ────────────────────────────────────────────
  let pixelResult = null;
  await step("F2", "trusted page click reports the exact pixel; the panel headline is the picked hex", async () => {
    const confirmationText = () => browser.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, browser.page).then(({ root }) => {
      const textOf = (node) => (node.nodeType === 3 ? node.nodeValue ?? "" : (node.children ?? []).map(textOf).join(""));
      const find = (node) => {
        const attributes = node.attributes ?? [];
        const popover = attributes.indexOf("popover");
        if (popover >= 0 && popover % 2 === 0 && (node.shadowRoots ?? []).length > 0) return node.shadowRoots.map(textOf).join("");
        for (const child of [...(node.children ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
          const found = find(child);
          if (found) return found;
        }
        return null;
      };
      return find(root);
    });
    const result = await browser.pick(PIXEL_POINT.x, PIXEL_POINT.y);
    pixelResult = result;
    check(result.kind === "pixel", `expected a pixel result, got ${JSON.stringify(result).slice(0, 400)}`);
    check(Array.isArray(result.rgba) && result.rgba.join() === PIXEL_RGBA.join(), `rgba ${JSON.stringify(result.rgba)}, expected ${rgbText(PIXEL_RGBA)} rgba(102 51 153 / 1)`);
    check(result.point?.x === PIXEL_POINT.x && result.point?.y === PIXEL_POINT.y, `point ${JSON.stringify(result.point)}`);
    check(result.device?.x === PIXEL_POINT.x && result.device?.y === PIXEL_POINT.y, `device ${JSON.stringify(result.device)}`);
    check(result.scale === 1, `scale ${result.scale}`);
    check(typeof result.at === "number" && result.at > 0, `at ${result.at}`);
    const confirmation = await waitFor(async () => {
      const text = (await confirmationText()) ?? "";
      return /#663399/i.test(text) ? text : null;
    }, "the picker confirmation with #663399", 5000);
    check(/#663399/i.test(confirmation), `confirmation ${JSON.stringify(confirmation)}`);
    const hero = await waitFor(() => browser.panelEval(`document.querySelector(".pixel-result .hero-value")?.textContent ?? null`), "the panel pixel headline", 8000);
    check(hero === "#663399", `panel headline ${JSON.stringify(hero)}, expected "#663399"`);
    const rgb = await browser.panelEval(`document.querySelector(".pixel-result .hero-sub")?.textContent ?? ""`);
    check(rgb === "rgb(102 51 153)", `panel rgb line ${JSON.stringify(rgb)}`);
    const files = await browser.saveShot("01-pixel");
    screenshots.push(...files);
    return `click (${PIXEL_POINT.x}, ${PIXEL_POINT.y}) -> rgba ${JSON.stringify(result.rgba)}; device ${JSON.stringify(result.device)} @${result.scale}; confirmation ${JSON.stringify(confirmation)}; headline ${hero}; status ${rgb}`;
  });

  // ── F3: every pixel notation in the real panel DOM ─────────────────────────────────────
  let pixelExpected = null;
  await step("F3", "pixel panel: all 43 notation rows and every quick answer match the color core", async () => {
    check(pixelResult, "the pixel result from F2 is missing");
    const [r, g, b, a] = pixelResult.rgba;
    pixelExpected = color.formatAll(color.fromRgba8(r, g, b, a));
    check(pixelExpected.length === 43, `the color core returned ${pixelExpected.length} rows, expected 43`);
    // The panel shows the opaque hex row that applies (hex6 or hex8), then rgb/hsl/oklch.
    const hex6 = pixelExpected.find((row) => row.id === "hex6")?.text;
    const hex8 = pixelExpected.find((row) => row.id === "hex8")?.text;
    const quickIds = [hex8 === `${hex6}ff` ? "hex6" : "hex8", ...QUICK_COLOR];
    const scope = await readScope(browser, '[data-result-kind="pixel"]');
    const compared = compareRows(scope, pixelExpected, "pixel");
    counts.pixelRows = compared.rows;
    counts.pixelQuick = compareQuick(scope, pixelExpected, quickIds, "pixel");
    counts.pixelQuickExpected = quickIds.length;
    check(counts.pixelRows === 43, `compared ${counts.pixelRows} pixel rows`);
    check(counts.pixelQuick === counts.pixelQuickExpected, `compared ${counts.pixelQuick} pixel quick rows`);
    return `43/43 families rows and ${counts.pixelQuick}/${quickIds.length} quick answers match formatAll(fromRgba8(${pixelResult.rgba.join(", ")}))`;
  });

  // ── F4: clipboard through the real copy button ─────────────────────────────────────────
  await step("F4", "real copy button writes the exact pixel row text to the clipboard", async () => {
    const expected = pixelExpected.find((row) => row.id === "hex6").text;
    const text = await browser.clickCopy('[data-result-kind="pixel"]', "data-quick-row-id", "hex6", "pixel hex6");
    check(text === expected, `clipboard ${JSON.stringify(text)} != ${JSON.stringify(expected)}`);
    const feedback = await browser.panelEval(`document.querySelector('[data-result-kind="pixel"] [data-quick-row-id="hex6"] .copy-text')?.textContent ?? ""`);
    check(feedback === "Copied", `copy feedback ${JSON.stringify(feedback)}`);
    counts.clipboardCopies += 1;
    counts.clipboardLines += text.split("\n").length;
    const files = await browser.saveShot("02-pixel-copied");
    screenshots.push(...files);
    return `clicked the hex6 copy button; clipboard=${JSON.stringify(text)} (${text.length} chars, 1 line); feedback ${JSON.stringify(feedback)}`;
  });

  // ── F5: font report through a real selection and click ────────────────────────────────
  let fontResult = null;
  let fontRun = null;
  let fontExpected = null;
  await step("F5", "preselected text + real click: all 70 font rows and 43 text-color rows match the cores", async () => {
    const selected = await browser.selectParagraph("#flow-text");
    const before = await browser.selectionText();
    check(before === selected.text, `precondition: selection ${JSON.stringify(before)}`);
    const result = await browser.pick(selected.x, selected.y);
    fontResult = result;
    const after = await browser.selectionText();
    check(after === selected.text, `the selection changed after the click: ${JSON.stringify(after)}`);
    check(result.kind === "font", `expected a font result, got ${JSON.stringify(result).slice(0, 500)}`);
    const report = result.report;
    check(report?.text === selected.text, `report.text ${JSON.stringify(report?.text)} != selected ${JSON.stringify(selected.text)}`);
    check(report.chars === selected.text.length, `report.chars ${report.chars}, selected ${selected.text.length}`);
    check(report.runs?.length === 1, `report.runs ${JSON.stringify(report.runs?.map((run) => run.element))}`);
    fontRun = report.runs[0];
    const headline = await waitFor(() => browser.panelEval(`document.querySelector(".font-result .rendered-family")?.textContent ?? null`), "the panel rendered font headline", 8000);
    check(headline === (fontRun.rendered.family || "Rendered family not determined"), `headline ${JSON.stringify(headline)} != ${JSON.stringify(fontRun.rendered)}`);
    fontExpected = font.formatFontAll(fontRun, { rootFontSizePx: report.root.fontSizePx, viewport: report.viewport });
    check(fontExpected.length === 70, `the font core returned ${fontExpected.length} rows, expected 70`);
    const fontScope = await readScope(browser, '[data-result-kind="font"] [data-notations-for="font-run-1"]');
    const fontCompared = compareRows(fontScope, fontExpected, "font-run-1");
    counts.fontRows = fontCompared.rows;
    counts.fontQuick = compareQuick(fontScope, fontExpected, QUICK_FONT, "font-run-1");
    counts.fontQuickExpected = QUICK_FONT.length;
    check(counts.fontRows === 70, `compared ${counts.fontRows} font rows`);
    check(counts.fontQuick === counts.fontQuickExpected, `compared ${counts.fontQuick} font quick rows`);
    counts.multilineRows = fontCompared.multiline;
    check(counts.multilineRows === fontExpected.filter((row) => isBlock(row.text)).length && counts.multilineRows > 0, "the font run's multiline rows did not all match");

    const parsed = color.parseColor(fontRun.computed.color);
    check(parsed.ok, `the run text color ${JSON.stringify(fontRun.computed.color)} did not parse: ${JSON.stringify(parsed.error)}`);
    const colorRows = color.formatAll(parsed.color);
    check(colorRows.length === 43, `the color core returned ${colorRows.length} text-color rows, expected 43`);
    const colorScope = await readScope(browser, '[data-result-kind="font"] .run-color [data-notations-for="run-color"]');
    const colorCompared = compareRows(colorScope, colorRows, "run-color");
    counts.textColorRows = colorCompared.rows;
    check(counts.textColorRows === 43, `compared ${counts.textColorRows} text-color rows`);
    const colorLine = await browser.panelEval(`document.querySelector('[data-result-kind="font"] .run-color .color-line > .value')?.textContent ?? null`);
    check(colorLine === fontRun.computed.color, `text-color line ${JSON.stringify(colorLine)} != ${JSON.stringify(fontRun.computed.color)}`);
    const files = await browser.saveShot("03-font");
    screenshots.push(...files);
    return `selection ${selected.text.length} chars; run "${fontRun.element.description}" ${fontRun.chars} chars; rendered ${JSON.stringify(fontRun.rendered.family)}; 70/70 font rows, 4/4 quick, ${counts.multilineRows} multiline rows exact; 43/43 text-color rows from ${JSON.stringify(fontRun.computed.color)}`;
  });

  // ── F6: multiline clipboard copy ───────────────────────────────────────────────────────
  await step("F6", "the multiline declaration block copies exactly through the real copy button", async () => {
    check(fontResult && fontRun, "the font result from F5 is missing");
    const expected = fontExpected.find((row) => row.id === "declaration-block");
    check(expected && expected.text.includes("\n"), "the declaration-block row is not multiline");
    await browser.openFamily('[data-result-kind="font"] [data-notations-for="font-run-1"]', "css-block");
    const text = await browser.clickCopy('[data-result-kind="font"] [data-notations-for="font-run-1"]', "data-row-id", "declaration-block", "declaration-block");
    check(text === expected.text, `clipboard ${JSON.stringify(text.slice(0, 160))}... != ${JSON.stringify(expected.text.slice(0, 160))}...`);
    const expectedLines = expected.text.split("\n").length;
    const actualLines = text.split("\n").length;
    check(actualLines === expectedLines, `clipboard had ${actualLines} lines, expected ${expectedLines}`);
    counts.clipboardCopies += 1;
    counts.clipboardLines += actualLines;
    const files = await browser.saveShot("04-font-copied");
    screenshots.push(...files);
    return `opened the css-block family, clicked the declaration-block copy button; clipboard is ${text.length} chars in ${actualLines} lines, exact`;
  });

  // ── F7: the bundled interface font ─────────────────────────────────────────────────────
  await step("F7", "body uses JetBrainsMonoNL Nerd Font Mono; the three bundled woff2 files load", async () => {
    // Reload the real side panel with its cache disabled, so the three bundled font files are
    // requested while the Network domain of this panel session is watching.
    await browser.reloadPanelForFontProof();
    await waitFor(() => browser.evaluate(browser.panel, "document.body.getAttribute('data-picker-state') === 'on'"), "the reloaded side panel to show the tab on", 15_000);
    await browser.waitPanelState((candidate) => candidate.on === true, "the reloaded side panel to report the tab on", 15_000);
    await browser.waitLayoutStable();
    const info = await browser.panelEval(`(async () => {
      await document.fonts.ready;
      const family = "JetBrainsMonoNL Nerd Font Mono";
      const loads = [];
      for (const weight of [400, 600, 700]) {
        const faces = await document.fonts.load(weight + ' 16px "' + family + '"');
        loads.push({ weight, statuses: faces.map((face) => face.status) });
      }
      const faces = [...document.fonts]
        .filter((face) => face.family.replace(/["']/g, "") === family)
        .map((face) => ({ weight: face.weight, status: face.status }));
      const rules = [];
      for (const sheet of document.styleSheets) {
        let list = [];
        try { list = [...sheet.cssRules]; } catch { continue; }
        for (const rule of list) {
          if (rule.constructor?.name !== "CSSFontFaceRule") continue;
          rules.push({ weight: rule.style.getPropertyValue("font-weight"), src: rule.style.getPropertyValue("src") });
        }
      }
      return {
        family: getComputedStyle(document.body).fontFamily,
        check: document.fonts.check('16px "' + family + '"'),
        faces,
        loads,
        rules,
      };
    })()`);
    const first = info.family.split(",")[0].trim().replace(/^["']|["']$/g, "");
    check(first === FONT_FAMILY, `body font family starts with ${JSON.stringify(first)}, expected ${JSON.stringify(FONT_FAMILY)} (${info.family})`);
    check(info.check === true, "document.fonts.check returned false for the interface font");
    check(info.faces.length === 3, `document.fonts has ${info.faces.length} faces for the family, expected 3`);
    for (const weight of ["400", "600", "700"]) {
      const face = info.faces.find((entry) => entry.weight === weight);
      check(face?.status === "loaded", `the ${weight} face is ${JSON.stringify(face?.status)}`);
    }
    check(info.rules.length === 3, `the stylesheet declares ${info.rules.length} @font-face rules, expected 3`);
    for (const file of FONT_FILES) {
      check(info.rules.some((rule) => rule.src.includes(file)), `no @font-face rule names ${file}: ${JSON.stringify(info.rules)}`);
    }
    const requests = await waitFor(() => {
      const fontRequests = browser.requests.filter((request) => request.where === "side panel" && FONT_FILES.some((file) => request.url.endsWith(file)));
      return fontRequests.length >= 3 ? fontRequests : null;
    }, "the three bundled font requests on the panel session", 8000);
    for (const file of FONT_FILES) {
      check(requests.some((request) => request.url.endsWith(file)), `no CDP request for ${file}: ${JSON.stringify(requests.map((request) => request.url))}`);
    }
    return `body ${JSON.stringify(info.family)}; check=true; faces 400/600/700 loaded; @font-face srcs ${FONT_FILES.join(", ")}; CDP font requests ${requests.length} on ${new Set(requests.map((request) => request.where)).size} session`;
  });

  // ── F8: tab switch and back ────────────────────────────────────────────────────────────
  await step("F8", "switching tabs and back: the panel switch and status describe the front tab", async () => {
    const created = await browser.cdp.send("Target.createTarget", { url: `${originA}/flow.html?other-tab=${Date.now()}` });
    await browser.cdp.send("Target.activateTarget", { targetId: created.targetId });
    const active = await waitFor(async () => (await browser.activeTabs())[0] ?? null, "the other tab to become active", 8000);
    check(active.id !== browser.tabId, `active tab ${active.id} is still the picker tab ${browser.tabId}`);
    const offState = await browser.waitPanelState((candidate) => candidate.on === false && candidate.tabId === active.id, `rbx:get-state for the front tab ${active.id}`, 12_000);
    const offPanel = await browser.panelEval(`({
      state: document.body.getAttribute("data-picker-state"),
      checked: document.querySelector("[data-picker-toggle]").checked,
      word: document.querySelector("[data-switch-word]").textContent,
      status: document.querySelector("[data-panel-status]").textContent,
    })`);
    check(offPanel.state === "off" && offPanel.checked === false && /^off$/i.test(offPanel.word), `the panel still describes the old tab: ${JSON.stringify(offPanel)}`);
    check(offPanel.status === "Off for this tab.", `off status ${JSON.stringify(offPanel.status)}`);
    await browser.panelEval("window.scrollTo(0, 0)");
    const filesOff = await browser.saveShot("05-other-tab");
    screenshots.push(...filesOff);

    await browser.cdp.send("Target.activateTarget", { targetId: browser.tabTargetId });
    const backState = await browser.waitPanelState((candidate) => candidate.on === true && candidate.tabId === browser.tabId, "rbx:get-state for the picker tab after switching back", 12_000);
    const backPanel = await browser.panelEval(`({
      state: document.body.getAttribute("data-picker-state"),
      checked: document.querySelector("[data-picker-toggle]").checked,
      word: document.querySelector("[data-switch-word]").textContent,
      status: document.querySelector("[data-panel-status]").textContent,
    })`);
    check(backPanel.state === "on" && backPanel.checked === true && /^on$/i.test(backPanel.word), `the panel did not return to the picker tab: ${JSON.stringify(backPanel)}`);
    check(/^On for this tab\./.test(backPanel.status), `on status ${JSON.stringify(backPanel.status)}`);
    await browser.panelEval("window.scrollTo(0, 0)");
    const filesOn = await browser.saveShot("06-back-on");
    screenshots.push(...filesOn);
    return `other tab ${active.id}: ${JSON.stringify(offState)} panel ${JSON.stringify(offPanel)}; back: state ${JSON.stringify(backState)} panel ${JSON.stringify(backPanel)}`;
  });

  // ── F9: cross-origin navigation and the off reason ────────────────────────────────────
  await step("F9", "cross-origin navigation turns the picker off and the panel shows a reason", async () => {
    await browser.navigate(`${originB}/flow-other.html`);
    const state = await browser.waitPanelState((candidate) => candidate.on === false && typeof candidate.reason === "string" && candidate.reason.length > 0,
      "rbx:get-state off with a reason after the cross-origin navigation", 15_000);
    check(state.tabId === browser.tabId, `State ${JSON.stringify(state)} is about tab ${state.tabId}, expected ${browser.tabId}`);
    check(/turned off/i.test(state.reason) && /toolbar button/i.test(state.reason), `reason is not in user words: ${state.reason}`);
    check((await browser.isOn()) === false, "rbx:state still marks the tab on");
    const panel = await browser.panelEval(`({
      state: document.body.getAttribute("data-picker-state"),
      checked: document.querySelector("[data-picker-toggle]").checked,
      word: document.querySelector("[data-switch-word]").textContent,
      status: document.querySelector("[data-panel-status]").textContent,
      reason: document.querySelector(".off-reason")?.textContent ?? null,
      off: Boolean(document.querySelector(".off-state")),
    })`);
    check(panel.state === "off" && panel.checked === false && /^off$/i.test(panel.word), `panel ${JSON.stringify(panel)}`);
    check(panel.status === state.reason, `status ${JSON.stringify(panel.status)} != reason ${JSON.stringify(state.reason)}`);
    check(panel.reason === state.reason && panel.off, `the off reason is not visible: ${JSON.stringify(panel)}`);
    await browser.panelEval("window.scrollTo(0, 0)");
    const files = await browser.saveShot("07-cross-origin");
    screenshots.push(...files);
    const beforeClick = (await browser.panelStore())[KEY.LAST];
    await browser.click(browser.page, 60, 450);
    await sleep(800);
    const after = (await browser.panelStore())[KEY.LAST];
    check(JSON.stringify(after) === JSON.stringify(beforeClick), `a click on the cross-origin page still wrote rbx:last: ${JSON.stringify(after)?.slice(0, 300)}`);
    return `on=false; reason=${JSON.stringify(state.reason)}; the panel shows it in the status line and .off-reason; a later click wrote nothing`;
  });

  // ── F10: network, CSP and console ─────────────────────────────────────────────────────
  await step("F10", "no extension HTTP request, no CSP violation, no console error; loopback fixtures only", async () => {
    const requests = browser.requests;
    check(requests.length > 0, "CDP Network captured no request at all");
    const schemes = {};
    const external = [];
    const extensionRequests = [];
    for (const request of requests) {
      let url;
      try { url = new URL(request.url); } catch { external.push(request); continue; }
      schemes[url.protocol] = (schemes[url.protocol] ?? 0) + 1;
      const loopback = (url.protocol === "http:" || url.protocol === "https:") &&
        ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname) &&
        [serverA.port, serverB.port].includes(Number(url.port || (url.protocol === "https:" ? 443 : 80)));
      const internal = ["data:", "blob:", "chrome-extension:", "about:", "chrome:"].includes(url.protocol);
      if (!loopback && !internal) external.push({ where: request.where, url: request.url });
      const fromExtension = request.where === "side panel" || request.where === "service worker" || String(request.initiator ?? "").startsWith("chrome-extension://");
      if (fromExtension && !internal) extensionRequests.push({ where: request.where, url: request.url });
    }
    // The extension page's own assets are chrome-extension URLs; nothing else may come from it.
    check(external.length === 0, `requests left loopback: ${JSON.stringify(external.slice(0, 6))}`);
    check(extensionRequests.length === 0, `the extension made HTTP requests: ${JSON.stringify(extensionRequests.slice(0, 6))}`);
    const served = servers.flatMap((entry) => entry.requests);
    const unexpected = served.filter((request) => !ALLOWED_PATHS.has(request.path));
    const failed = served.filter((request) => request.status !== 200 && request.status !== 204);
    const nonLoopback = served.filter((request) => !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.host));
    check(unexpected.length === 0, `the fixture servers were asked for something no fixture names: ${JSON.stringify(unexpected.slice(0, 6))}`);
    check(failed.length === 0, `the fixture servers answered with errors: ${JSON.stringify(failed.slice(0, 6))}`);
    check(nonLoopback.length === 0, `the fixture servers saw non-loopback Host headers: ${JSON.stringify(nonLoopback.slice(0, 6))}`);
    check(browser.csp.length === 0, `CSP violations: ${JSON.stringify(browser.csp.slice(0, 6))}`);
    check(browser.blocked.length === 0, `blocked requests: ${JSON.stringify(browser.blocked.slice(0, 6))}`);
    check(browser.errors.length === 0, `runtime errors: ${JSON.stringify(browser.errors.slice(0, 8))}`);
    return `${requests.length} CDP requests ${JSON.stringify(schemes)}; ${new Set(requests.map((request) => request.where)).size} sessions; fixture servers served ${served.length} loopback requests (${[...new Set(served.map((request) => request.path))].join(", ")}), 0 failures, 0 unexpected paths; CSP=0, blocked=0, console=0`;
  });
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  log(`fatal: ${fatal}`);
} finally {
  for (const entry of browsers) await entry.close().catch(() => undefined);
  for (const entry of servers) await closeServer(entry).catch(() => undefined);
}

const expectedSteps = 10;
const passed = steps.filter((entry) => entry.ok).length;
const ok = ONLY.length === 0 && fatal === null && steps.length === expectedSteps && passed === expectedSteps;
const evidence = {
  ok,
  binary: BROWSER,
  target: TARGET,
  extension: EXTENSION,
  chromium: browsers[0]?.product ?? null,
  extensionId: browsers[0]?.extensionId ?? null,
  steps,
  counts,
  screenshots,
  errors: browsers.map((entry) => ({ name: entry.name ?? "browser", errors: entry.errors, csp: entry.csp, blocked: entry.blocked })),
  fatal,
  servers: servers.map((entry) => ({ port: entry.port, requests: entry.requests })),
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
