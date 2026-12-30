#!/usr/bin/env node
// Zero-dependency, real-Chromium end-to-end check for the rosebutton font & color picker.
//
// What runs for real:
//   - the checkout is copied to <scratch>/extension as the unpacked build. In a tower worktree
//     that has no panel yet, src/panel.*, src/ui, src/assets, src/color, src/font and icons are
//     copied over it from the enclosing checkout (or RBX_PANEL_SOURCE); nothing is stubbed;
//   - a disposable Chromium per device scale loads the unpacked copy with CDP
//     Extensions.loadUnpacked, and Extensions.triggerAction drives the real toolbar-button path
//     (activeTab grant + chrome.scripting injection + the side panel);
//   - every click, drag, key and screenshot comes from CDP Input / Page domains, i.e. trusted
//     browser input; every report is read back from chrome.storage.session `rbx:last`, and the
//     State from a real `rbx:get-state` message sent from the side panel page;
//   - fixtures are static files served by a loopback-only HTTP server that records every request;
//     CDP Network.requestWillBeSent is watched on page, worker and panel sessions to prove no
//     request ever leaves loopback and that extension-origin requests stay data/blob/chrome-extension.
//
// Covered assertions (each prints PASS/FAIL):
//   DPR1 and DPR2 exact rgba / point / device pixel / scale; 150% and 90% real browser page zoom
//   (chrome.tabs.setZoom; Emulation.setPageScaleFactor is pinch and must come back as an
//   ErrorResult); fixed-PNG image pixels; hard-stop gradient endpoints and boundary pixels;
//   same-origin iframes (plain, with border and padding, rotated -> ErrorResult);
//   the confirmation shows the primary value and is never in the sampled screenshot;
//   preselected text: declared stack, rendered web font family/method/faces, generic stack, and
//   the selection surviving the click; selections in <input>, <textarea> and a shadow root;
//   drag only selects (no rbx:last); link click and double click do not navigate; hostile
//   `* { all: unset !important }` + strict style-src CSP keeps the confirmation visible;
//   same-origin navigation keeps the picker working; a stopped service worker keeps the state;
//   Esc turns the tab off; cross-origin navigation turns the tab off with a reason.
//
// Run: node tools/e2e/picker-chromium.mjs   (Node >= 24). Environment: RBX_CHROMIUM selects the
// browser binary (default /usr/bin/chromium; Microsoft Edge works too), RBX_E2E_NAME the scratch
// subdirectory (default "chromium"), RBX_PANEL_SOURCE the checkout that holds the panel.
// Writes result.json and screenshots under /fast/scratch/rosebuttonxxt-picker/<name>/ and exits 0
// only when every step passes.

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKTREE = resolve(HERE, "..", "..");
const FIXTURES = join(HERE, "fixtures");
const SCRATCH = join("/fast/scratch/rosebuttonxxt-picker", (process.env.RBX_E2E_NAME ?? "chromium").replace(/[^A-Za-z0-9._-]/g, "_"));
const EXTENSION = join(SCRATCH, "extension");
const RESULT_PATH = join(SCRATCH, "result.json");
const CHROMIUM = process.env.RBX_CHROMIUM ?? "/usr/bin/chromium";
// The panel, the cores and the icons belong to other slices. A tower worktree of this slice
// does not have them until it is merged; they are then read from the enclosing checkout.
const PANEL_PARTS = ["src/panel.html", "src/panel.css", "src/panel.js", "src/ui", "src/assets", "src/color", "src/font", "icons"];
const PANEL_SOURCE = process.env.RBX_PANEL_SOURCE
  ? resolve(process.env.RBX_PANEL_SOURCE)
  : existsSync(join(WORKTREE, "src/panel.html")) ? WORKTREE : resolve(WORKTREE, "..", "..", "..");
const FNM_BIN = join(process.env.HOME ?? "", ".local/share/fnm/aliases/default/bin");
const ENV = {
  ...process.env,
  DISPLAY: process.env.DISPLAY ?? ":0",
  PATH: `${FNM_BIN}:${process.env.PATH ?? ""}`,
};

// Literals from docs/CONTRACT.md / src/lib/messages.js; repeated here so this tool imports no
// extension module and keeps working across implementation changes.
const MSG = Object.freeze({
  PICK: "rbx:pick",
  PICKER_OFF: "rbx:picker-off",
  GET_STATE: "rbx:get-state",
  SET_ON: "rbx:set-on",
  ENABLE: "rbx:enable",
  DISABLE: "rbx:disable",
});
const KEY = Object.freeze({ LAST: "rbx:last", STATE: "rbx:state" });

const PAGE_BG = [12, 200, 34];
const RP = [102, 51, 153];
const INNER_BLOCK = [10, 120, 200];
const INNER_BG = [240, 240, 240];
const QUAD = {
  tl: [230, 40, 90],
  tr: [20, 110, 240],
  bl: [250, 210, 30],
  br: [40, 40, 40],
};
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const BLOCK = { left: 100, top: 120, width: 200, height: 150 };
const FIXTURE_FONT_FAMILY = "RoseFixture Sans";
const LOCAL_FONT_FAMILY = "DejaVu Sans";
const FAILED_FONT_FAMILY = "Rose Failed Local";
const HOSTILE_CSP = "default-src 'self'; style-src 'self'; img-src 'none'; script-src 'none'; font-src 'none'; connect-src 'none'";

const log = (message) => process.stdout.write(`[picker-e2e] ${message}\n`);
const tail = (text, chars = 4000) => (text.length > chars ? text.slice(-chars) : text);
const rgbText = (tuple) => `rgb(${tuple.join(" ")})`;
const unquote = (family) => String(family ?? "").replace(/["']/g, "");

// ── PNG decoding (fixture self-check + CDP screenshots) ────────────────────────────────────

function decodePng(bytes) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let depth = 0;
  const idat = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced PNG is not supported");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (depth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error(`unsupported PNG depth=${depth} colorType=${colorType}`);
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const value = raw[y * (stride + 1) + 1 + x];
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  return {
    width,
    height,
    at: (x, y) => {
      const index = (y * width + x) * channels;
      return [out[index], out[index + 1], out[index + 2]];
    },
  };
}

/** Device-pixel diff of two screenshots: how many pixels changed, and where. */
function diffScreenshots(before, after) {
  check(before.width === after.width && before.height === after.height,
    `screenshot size changed: ${before.width}×${before.height} -> ${after.width}×${after.height}`);
  let count = 0;
  let left = Infinity;
  let top = Infinity;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < before.height; y += 1) {
    for (let x = 0; x < before.width; x += 1) {
      const a = before.at(x, y);
      const b = after.at(x, y);
      const delta = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
      if (delta <= 12) continue;
      count += 1;
      if (x < left) left = x;
      if (y < top) top = y;
      if (x > right) right = x;
      if (y > bottom) bottom = y;
    }
  }
  if (count === 0) return { count, box: null };
  return {
    count,
    box: {
      left, top, right, bottom,
      width: right - left + 1,
      height: bottom - top + 1,
      cx: (left + right) / 2,
      cy: (top + bottom) / 2,
    },
  };
}

async function verifyFixturePng() {
  const image = decodePng(await readFile(join(FIXTURES, "quad.png")));
  check(image.width === 200 && image.height === 200, `quad.png is ${image.width}×${image.height}, expected 200×200`);
  for (const [x, y, color] of [[50, 50, QUAD.tl], [150, 50, QUAD.tr], [50, 150, QUAD.bl], [150, 150, QUAD.br]]) {
    sameRgb(image.at(x, y), color, `fixture quad.png at (${x}, ${y})`);
  }
}

// ── Scratch copy of the unpacked build ─────────────────────────────────────────────────────

async function assembleExtension() {
  await rm(SCRATCH, { recursive: true, force: true });
  await mkdir(SCRATCH, { recursive: true });
  await cp(WORKTREE, EXTENSION, {
    recursive: true,
    filter: (source) => {
      const relative = source.slice(WORKTREE.length);
      return !/(^|\/)(\.git|\.tower|node_modules)(\/|$)/.test(relative);
    },
  });
  const overlaid = [];
  if (PANEL_SOURCE !== WORKTREE) {
    for (const part of PANEL_PARTS) {
      if (!existsSync(join(PANEL_SOURCE, part))) continue;
      await cp(join(PANEL_SOURCE, part), join(EXTENSION, part), { recursive: true });
      overlaid.push(part);
    }
  }

  const manifestPath = join(EXTENSION, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const backgroundFile = manifest.background?.service_worker;
  const panelFile = manifest.side_panel?.default_path;
  check(typeof backgroundFile === "string" && backgroundFile.length > 0, "manifest.json has no background.service_worker");
  check(typeof panelFile === "string" && panelFile.length > 0, "manifest.json has no side_panel.default_path");
  await readFile(join(EXTENSION, backgroundFile));
  // docs/CONTRACT.md / src/lib/messages.js: the classic script chrome.scripting injects.
  await readFile(join(EXTENSION, "src/content/picker.js"));
  check(existsSync(join(EXTENSION, panelFile)), `the panel page ${panelFile} is neither in this checkout nor in ${PANEL_SOURCE}`);

  // The release slice owns icons/. Until they land, the scratch manifest must not point at files
  // that do not exist; strip only the icon maps in the scratch copy (never in the worktree).
  const iconPaths = new Set([
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
  ]);
  const missingIcons = [];
  for (const iconPath of iconPaths) {
    if (typeof iconPath !== "string" || iconPath.length === 0) continue;
    try {
      await readFile(join(EXTENSION, iconPath));
    } catch {
      missingIcons.push(iconPath);
    }
  }
  if (missingIcons.length > 0) {
    delete manifest.icons;
    if (manifest.action) delete manifest.action.default_icon;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return { manifest, backgroundFile, panelFile, missingIcons, overlaid };
}

// ── Loopback fixture server, recording every request ───────────────────────────────────────

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

function startFixtureServer() {
  const requests = [];
  const server = createServer(async (request, response) => {
    const started = Date.now();
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = decodeURIComponent(url.pathname);
    const record = (status, bytes) => requests.push({
      method: request.method,
      path,
      query: url.search,
      host: request.headers.host ?? "",
      status,
      bytes,
      ms: Date.now() - started,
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
    const file = resolve(FIXTURES, `.${path}`);
    if (!file.startsWith(`${FIXTURES}/`)) {
      response.writeHead(403);
      response.end("forbidden");
      record(403, 0);
      return;
    }
    let body;
    try {
      body = await readFile(file);
    } catch {
      response.writeHead(404, { "Cache-Control": "no-store" });
      response.end("not found");
      record(404, 0);
      return;
    }
    const headers = {
      "Content-Type": CONTENT_TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    // Fonts are fetched with CORS: sheets.html uses the font of the other fixture origin.
    if (path.endsWith(".woff2")) headers["Access-Control-Allow-Origin"] = "*";
    if (path === "/hostile.html") headers["Content-Security-Policy"] = HOSTILE_CSP;
    response.writeHead(200, headers);
    response.end(body);
    record(200, body.length);
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen({ server, requests, port: server.address().port });
    });
  });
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
  static async launch({ name, scaleFactor = 1 }) {
    const profile = join(SCRATCH, `profile-${name}-${Date.now()}`);
    const args = [
      // RBX_HEADED=1 renders the real window on the X display so a recorder can capture it;
      // the check steps are identical either way.
      ...(process.env.RBX_HEADED === "1" ? [] : ["--headless=new"]),
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-position=0,0",
      "--window-size=1200,900",
      `--force-device-scale-factor=${scaleFactor}`,
      "about:blank",
    ];
    const child = spawn(CHROMIUM, args, { env: ENV, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], detached: true });
    const stderr = { text: "" };
    child.stderr.on("data", (data) => { stderr.text = tail(stderr.text + data, 20_000); });
    const cdp = new PipeCdp(child.stdio[3], child.stdio[4]);
    const browser = new Browser(name, child, cdp, stderr, profile);
    try {
      const version = await cdp.send("Browser.getVersion", {}, undefined, 30_000);
      browser.product = version.product;
      const manifest = JSON.parse(await readFile(join(EXTENSION, "manifest.json"), "utf8"));
      const loaded = await cdp.send("Extensions.loadUnpacked", { path: EXTENSION }, undefined, 30_000);
      browser.extensionId = loaded.id;
      browser.workerUrl = `chrome-extension://${loaded.id}/${manifest.background.service_worker}`;
      browser.panelUrl = `chrome-extension://${loaded.id}/${manifest.side_panel.default_path}`;
      browser.worker = await browser.attachWorker();
      return browser;
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw new Error(`${error.message}\nchromium stderr:\n${tail(stderr.text)}`);
    }
  }

  constructor(name, child, cdp, stderr, profile) {
    Object.assign(this, { name, child, cdp, stderr, profile });
    this.contexts = new Map();
    this.errors = [];
    this.requests = [];
    this.sessionNames = new Map();
    this.closed = false;
    this.started = false;
    this.runId = 0;
    this.cdp.on((message) => {
      const where = this.sessionNames.get(message.sessionId);
      if (where && message.method === "Network.requestWillBeSent") {
        this.requests.push({
          where,
          url: message.params.request?.url ?? "",
          method: message.params.request?.method ?? "",
          type: message.params.type ?? "",
          initiator: message.params.initiator?.url ?? "",
        });
      }
      if (!where) return;
      if (where === "page") {
        if (message.method === "Runtime.executionContextCreated") this.contexts.set(message.params.context.id, message.params.context);
        else if (message.method === "Runtime.executionContextDestroyed") this.contexts.delete(message.params.executionContextId);
        else if (message.method === "Runtime.executionContextsCleared") this.contexts.clear();
      }
      if (message.method === "Runtime.consoleAPICalled" && process.env.RBX_E2E_TRACE) log(`console ${where}: ${message.params.args.map((arg) => arg.value ?? arg.description).join(" ")}`);
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails ?? {};
        this.errors.push({ where, text: details.exception?.description ?? details.text });
      } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        this.errors.push({ where, text: message.params.args.map((arg) => arg.value ?? arg.description).join(" ") });
      } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        this.errors.push({ where, text: `${message.params.entry.text} ${message.params.entry.url ?? ""}` });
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

  async evaluate(sessionId, expression, timeoutMs = 25_000) {
    const result = await this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId, timeoutMs);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result?.value;
  }

  async targets() {
    return (await this.cdp.send("Target.getTargets", { filter: [{}] })).targetInfos;
  }

  async attachWorker() {
    const target = await waitFor(async () => (await this.targets()).find((entry) => entry.type === "service_worker" && entry.url === this.workerUrl), "extension service worker target", 25_000);
    return this.attach(target.targetId, "service worker");
  }

  /** Worker evaluation; a stale CDP session is reattached if Chromium recycled the worker. */
  async workerEval(expression) {
    try {
      return await this.evaluate(this.worker, expression, 30_000);
    } catch (error) {
      if (!/session|target|detached|not found/i.test(error.message)) throw error;
      this.worker = await this.attachWorker();
      return this.evaluate(this.worker, expression, 30_000);
    }
  }

  async start(origin, { enable = true } = {}) {
    this.origin = origin;
    const { targetId } = await this.cdp.send("Target.createTarget", { url: "about:blank" });
    this.pageTargetId = targetId;
    this.page = await this.attach(targetId, "page");
    await this.cdp.send("Page.enable", {}, this.page);
    this.started = true;
    // Close the browser's own about:blank page target (not tab targets: a tab target id differs
    // from its page target id) so only the driven tab remains in this disposable profile.
    for (const target of await this.targets()) {
      if (target.type === "page" && target.targetId !== this.pageTargetId) {
        await this.cdp.send("Target.closeTarget", { targetId: target.targetId }).catch(() => undefined);
      }
    }
    await this.navigate("/pixel.html");
    if (enable) await this.bootstrap();
  }

  /** First enable for this tab: rbx:state is the authoritative mapping from tab to tab id. */
  async bootstrap() {
    check(!Number.isInteger(this.tabId), "bootstrap must only run before the tab id is known");
    await this.trigger();
    const tabKey = await waitFor(async () => {
      const tabs = Object.keys((await this.store())[KEY.STATE]?.tabs ?? {});
      return tabs.length === 1 ? tabs[0] : null;
    }, "rbx:state marks exactly one tab on", 20_000);
    this.tabId = Number(tabKey);
    check(Number.isInteger(this.tabId), `background published a non-numeric tab id ${JSON.stringify(tabKey)}`);
    await this.ensurePanel();
    await this.waitPanelState((state) => state.on === true, "rbx:get-state reports the first tab on");
    // The side panel narrows the page while it opens. A pick taken during that resize is
    // rightly refused (viewport and screenshot disagree), so wait for the layout to settle.
    let width = -1;
    let stable = 0;
    await waitFor(async () => {
      const next = await this.evaluate(this.page, "innerWidth");
      stable = next === width ? stable + 1 : 0;
      width = next;
      return stable >= 4;
    }, "the page width to settle after the side panel opened", 10_000);
  }

  async navigate(path) {
    const base = path.startsWith("http://") || path.startsWith("https://") ? path : `${this.origin}${path}`;
    this.runId += 1;
    const url = `${base}${base.includes("?") ? "&" : "?"}run=${this.runId}`;
    await this.cdp.send("Page.navigate", { url }, this.page);
    await waitFor(() => this.evaluate(this.page, "document.readyState === 'complete'"), `page load ${url}`, 20_000);
    await this.evaluate(this.page, "document.fonts.ready.then(() => true)").catch(() => undefined);
    await sleep(150);
    return url;
  }

  /** Toolbar-button path: chrome.action.onClicked with the real activeTab grant. */
  async trigger() {
    const url = await this.evaluate(this.page, "location.href");
    const tab = await waitFor(async () => {
      const tabs = (await this.targets()).filter((entry) => entry.type === "tab");
      return tabs.find((entry) => entry.url === url) ?? (tabs.length === 1 ? tabs[0] : null);
    }, `tab target for ${url}`, 10_000);
    await this.cdp.send("Extensions.triggerAction", { id: this.extensionId, targetId: tab.targetId });
  }

  async ensurePanel() {
    if (this.panel) return;
    const target = await waitFor(async () => (await this.targets()).find((entry) => entry.type === "page" && entry.url === this.panelUrl), "side panel page", 25_000);
    this.panel = await this.attach(target.targetId, "side panel");
    await this.cdp.send("Page.enable", {}, this.panel).catch(() => undefined);
    await waitFor(() => this.evaluate(this.panel, "document.readyState === 'complete'"), "the side panel page to load", 20_000);
  }

  /** storage.session, read from the side panel page once it exists: unlike the worker's CDP
   *  session it does not depend on the service worker being awake. */
  async store() {
    const expression = `chrome.storage.session.get(${JSON.stringify([KEY.LAST, KEY.STATE])}).then((value) => JSON.stringify(value ?? {}))`;
    const raw = this.panel ? await this.evaluate(this.panel, expression) : await this.workerEval(expression);
    return JSON.parse(raw || "{}");
  }

  async isOn() {
    const store = await this.store();
    return store[KEY.STATE]?.tabs?.[String(this.tabId)] === true;
  }

  async waitOn(expected, label, timeoutMs = 15_000) {
    return waitFor(async () => ((await this.isOn()) === expected ? true : null), label, timeoutMs);
  }

  /** Toggle off and on so the classic script is definitely re-injected into the current page and
   *  the background has delivered rbx:enable before the test clicks. */
  async restartPicker() {
    check(Number.isInteger(this.tabId), "tab id is unknown");
    if (await this.isOn()) {
      await this.trigger();
      await this.waitOn(false, "picker off before restart");
    }
    await this.trigger();
    await this.waitOn(true, "picker on after restart");
    await this.ensurePanel();
    // The reply is queued behind the toggle, so by now rbx:enable has reached every frame.
    await this.waitPanelState((state) => state.on === true, "rbx:get-state reports the tab on");
  }

  /** The State the background gives the panel: a real rbx:get-state from the side panel page. */
  async panelState() {
    if (!this.panel) return null;
    const raw = await this.evaluate(this.panel, `chrome.runtime.sendMessage({ type: ${JSON.stringify(MSG.GET_STATE)} }).then((state) => JSON.stringify(state ?? null))`);
    return raw ? JSON.parse(raw) : null;
  }

  /** How many frames of the page carry the injected picker: its marker lives in the extension's
   *  isolated world, which only CDP can evaluate in. */
  async pickerFrames() {
    let count = 0;
    for (const context of [...this.contexts.values()]) {
      if (context.auxData?.type !== "isolated") continue;
      const result = await this.cdp.send("Runtime.evaluate", {
        expression: 'typeof globalThis[Symbol.for("rosebuttonxxt.picker.v1")] === "object"',
        contextId: context.id,
        returnByValue: true,
      }, this.page).catch(() => null);
      if (result?.result?.value === true) count += 1;
    }
    return count;
  }

  /** The panel's switch as a message: a real rbx:set-on from the side panel page. */
  async setOn(on) {
    const raw = await this.evaluate(this.panel, `chrome.runtime.sendMessage({ type: ${JSON.stringify(MSG.SET_ON)}, on: ${on === true} }).then((state) => JSON.stringify(state ?? null))`);
    return raw ? JSON.parse(raw) : null;
  }

  /** What the real panel page currently shows. */
  async panelText() {
    return this.evaluate(this.panel, "document.body.innerText");
  }

  /** Stop the extension service worker the way the browser does when it is idle. */
  async stopWorker() {
    const running = async () => (await this.targets()).filter((entry) => entry.type === "service_worker" && entry.url === this.workerUrl);
    check((await running()).length === 1, "precondition: the service worker is not running");
    await this.cdp.send("ServiceWorker.enable", {}, this.panel);
    await this.cdp.send("ServiceWorker.stopAllWorkers", {}, this.panel);
    await waitFor(async () => (await running()).length === 0, "the service worker to stop", 10_000);
  }

  /** The confirmation element, read through CDP's DOM domain (the page cannot see into its
   *  closed shadow root): null when absent. */
  async confirmation() {
    const { root } = await this.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, this.page);
    const textOf = (node) => (node.nodeType === 3 ? node.nodeValue ?? "" : (node.children ?? []).map(textOf).join(""));
    const find = (node) => {
      const attributes = node.attributes ?? [];
      const popover = attributes.indexOf("popover");
      if (popover >= 0 && popover % 2 === 0 && (node.shadowRoots ?? []).length > 0) {
        return {
          tag: node.localName,
          shadow: node.shadowRoots.map((shadow) => shadow.shadowRootType),
          text: node.shadowRoots.map(textOf).join(""),
          lightText: (node.children ?? []).map(textOf).join(""),
        };
      }
      for (const child of [...(node.children ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    return find(root);
  }

  async waitPanelState(predicate, label, timeoutMs = 15_000) {
    return waitFor(async () => {
      const state = await this.panelState();
      return state && predicate(state) ? state : null;
    }, label, timeoutMs);
  }

  async clearLast() {
    await this.evaluate(this.panel, `chrome.storage.session.remove(${JSON.stringify(KEY.LAST)}).then(() => true)`);
  }

  async last() {
    return (await this.store())[KEY.LAST] ?? null;
  }

  async waitLast(label, timeoutMs = 8000) {
    return waitFor(async () => (await this.last()) ?? null, label, timeoutMs);
  }

  async move(x, y) {
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, this.page);
  }

  async click(x, y) {
    await this.move(x, y);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 }, this.page);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 }, this.page);
  }

  async doubleClick(x, y) {
    await this.move(x, y);
    for (const clickCount of [1, 2]) {
      await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount }, this.page);
      await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount }, this.page);
    }
  }

  async touchTap(x, y) {
    await this.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] }, this.page);
    await this.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, this.page);
  }

  async touchDrag(from, to, steps = 10) {
    await this.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1 }] }, this.page);
    for (let index = 1; index <= steps; index += 1) {
      await this.cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: from.x + ((to.x - from.x) * index) / steps, y: from.y + ((to.y - from.y) * index) / steps, id: 1 }],
      }, this.page);
      await sleep(16);
    }
    await this.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, this.page);
  }

  async drag(from, to, steps = 14) {
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y, buttons: 0 }, this.page);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", buttons: 1, clickCount: 1 }, this.page);
    for (let index = 1; index <= steps; index += 1) {
      const x = Math.round(from.x + ((to.x - from.x) * index) / steps);
      const y = Math.round(from.y + ((to.y - from.y) * index) / steps);
      // A move with the button held names that button, as a real mouse does.
      await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 }, this.page);
      await sleep(16);
    }
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", buttons: 0, clickCount: 1 }, this.page);
  }

  async pressEscape() {
    const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
    await this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...key }, this.page);
    await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, this.page);
  }

  async capture() {
    const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png" }, this.page, 30_000);
    const png = Buffer.from(data, "base64");
    return { png, image: decodePng(png) };
  }

  async pageRect(selector) {
    return this.evaluate(this.page, `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
    })()`);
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
      return { text: selection.toString(), x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    check(selected && selected.text.trim().length > 0, `could not preselect text in ${selector}`);
    return selected;
  }

  async selectionText() {
    return this.evaluate(this.page, "window.getSelection()?.toString() ?? ''");
  }

  /** Click once and read chrome.storage.session `rbx:last`. One click, never a retry: a click
   *  that is consumed without a report is a failure. */
  async pick(x, y) {
    await this.clearLast();
    await this.click(x, y);
    return this.waitLast(`rbx:last after click at (${x}, ${y})`, 5000);
  }

  /** chrome.tabs.setZoom is a real browser page zoom (unlike Emulation.setPageScaleFactor). */
  async setZoom(factor) {
    const outcome = await this.evaluate(this.panel, `chrome.tabs.setZoom(${this.tabId}, ${factor}).then(() => ({ ok: true }), (error) => ({ ok: false, message: String(error && error.message) }))`);
    check(outcome?.ok, `chrome.tabs.setZoom(${factor}) failed: ${outcome?.message ?? "unknown error"}`);
    await waitFor(async () => {
      const dpr = await this.evaluate(this.page, "devicePixelRatio");
      return Math.abs(dpr - factor) < 1e-6 ? true : null;
    }, `devicePixelRatio ${factor} after chrome.tabs.setZoom`, 6000);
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

// ── Step harness and assertions ───────────────────────────────────────────────────────────

const steps = [];
const unverified = [];
const evidence = { screenshots: [] };

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Harness development only: RBX_E2E_ONLY=E2E.9,E2E.11 runs just those steps and never exits 0.
const ONLY = (process.env.RBX_E2E_ONLY ?? "").split(",").map((id) => id.trim()).filter(Boolean);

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

function sameRgb(actual, expected, label) {
  check(Array.isArray(actual) && actual.length >= 3, `${label}: no rgb value (${JSON.stringify(actual)})`);
  check(actual.slice(0, 3).join() === expected.join(), `${label}: got ${rgbText(actual)}, expected ${rgbText(expected)}`);
}

function sameRgbNear(actual, expected, tolerance, label) {
  check(Array.isArray(actual) && actual.length >= 3, `${label}: no rgb value (${JSON.stringify(actual)})`);
  const delta = actual.slice(0, 3).map((value, index) => Math.abs(value - expected[index]));
  check(delta.every((value) => value <= tolerance), `${label}: got ${rgbText(actual)}, expected ${rgbText(expected)} ±${tolerance}`);
}

function checkPixel(result, expectedRgba, expectedPoint, expectedDevice, expectedScale, label = "") {
  const prefix = label ? `${label}: ` : "";
  check(result && typeof result === "object", `${prefix}no result`);
  check(result.kind === "pixel", `${prefix}expected a pixel result, got ${JSON.stringify(result).slice(0, 400)}`);
  check(Array.isArray(result.rgba) && result.rgba.length === 4, `${prefix}rgba is ${JSON.stringify(result.rgba)}`);
  sameRgb(result.rgba, expectedRgba, `${prefix}rgba`);
  check(result.rgba[3] === 255, `${prefix}alpha ${result.rgba[3]}, expected an opaque screenshot pixel`);
  // CSS px are doubles derived from a device position; the device pixel below is exact.
  check(result.point && Math.abs(result.point.x - expectedPoint.x) < 1e-3 && Math.abs(result.point.y - expectedPoint.y) < 1e-3,
    `${prefix}point ${JSON.stringify(result.point)}, expected ${JSON.stringify(expectedPoint)}`);
  check(result.device && result.device.x === expectedDevice.x && result.device.y === expectedDevice.y,
    `${prefix}device ${JSON.stringify(result.device)}, expected ${JSON.stringify(expectedDevice)}`);
  check(result.scale === expectedScale, `${prefix}scale ${result.scale}, expected ${expectedScale}`);
  check(typeof result.at === "number" && result.at > 0, `${prefix}at ${result.at} is not an epoch timestamp`);
}

/** Preselect text, click once, read the font report and prove the selection survived. */
async function pickFont(browser, selector) {
  const selected = await browser.selectParagraph(selector);
  const result = await browser.pick(selected.x, selected.y);
  check(result && result.kind === "font", `expected a font result for ${selector}, got ${JSON.stringify(result).slice(0, 400)}`);
  const selectionAfter = await browser.selectionText();
  check(selectionAfter === selected.text, `selection changed after the click: ${JSON.stringify(selectionAfter)} != ${JSON.stringify(selected.text)}`);
  const report = result.report;
  check(report && typeof report === "object", `font result has no report: ${JSON.stringify(result).slice(0, 400)}`);
  check(Array.isArray(report.runs) && report.runs.length > 0, `font report has no runs: ${JSON.stringify(report).slice(0, 400)}`);
  check(report.text === selected.text, `report.text ${JSON.stringify(report.text)} != selected text ${JSON.stringify(selected.text)}`);
  check(report.chars === selected.text.length, `report.chars ${report.chars}, selected ${selected.text.length} characters`);
  const run = report.runs[0];
  check(run && run.computed && typeof run.computed.fontFamily === "string", `run has no computed.fontFamily: ${JSON.stringify(run).slice(0, 400)}`);
  return { result, report, run, selected, selectionAfter };
}

async function pageZoomProbe(browser) {
  return browser.evaluate(browser.page, "({ dpr: devicePixelRatio, visualScale: window.visualViewport ? visualViewport.scale : 1 })");
}

/** Real browser page zoom: devicePixelRatio follows it and visualViewport.scale stays 1. */
async function browserZoom(browser, factor) {
  await browser.setZoom(factor);
  const probe = await pageZoomProbe(browser);
  check(Math.abs(probe.dpr - factor) < 1e-6, `devicePixelRatio ${probe.dpr}, expected ${factor}`);
  check(Math.abs(probe.visualScale - 1) < 1e-6, `visualViewport.scale ${probe.visualScale}; that is pinch zoom, not browser page zoom`);
  return probe;
}

/** The confirmation's text once it is up; it lives in a closed shadow root. */
async function waitConfirmation(browser, label) {
  return waitFor(async () => {
    const confirmation = await browser.confirmation();
    return confirmation && confirmation.text ? confirmation : null;
  }, `the confirmation after ${label}`, 5000);
}

// ── Main ──────────────────────────────────────────────────────────────────────────────────

const browsers = [];
const servers = [];
let fatal = null;

try {
  const { manifest, missingIcons, overlaid } = await assembleExtension();
  log(`scratch extension: ${EXTENSION}${overlaid.length > 0 ? ` (${overlaid.join(", ")} copied from ${PANEL_SOURCE})` : ""}`);
  if (missingIcons.length > 0) log(`scratch manifest: icon maps stripped because ${missingIcons.join(", ")} do not exist yet (scratch only)`);
  check(/connect-src 'none'/.test(manifest.content_security_policy?.extension_pages ?? ""), "manifest CSP lost connect-src 'none'");
  check(!("host_permissions" in manifest) && !(manifest.permissions ?? []).includes("debugger"), "manifest gained host permissions or debugger");

  const serverA = await startFixtureServer();
  servers.push(serverA);
  const serverB = await startFixtureServer();
  servers.push(serverB);
  const origin = `http://127.0.0.1:${serverA.port}`;
  const crossOrigin = `http://localhost:${serverB.port}`;
  const allowedPorts = [serverA.port, serverB.port];
  log(`fixtures at ${origin}; cross-origin at ${crossOrigin}`);

  await verifyFixturePng();

  const a = await Browser.launch({ name: "dpr1", scaleFactor: 1 });
  browsers.push(a);
  await a.start(origin);
  evidence.browser = a.product;
  evidence.binary = CHROMIUM;
  evidence.extensionId = a.extensionId;
  log(`${a.product} (${CHROMIUM}); extension ${a.extensionId}; tab ${a.tabId}`);

  // ── DPR 1: exact pixel coordinates, the confirmation and the real panel ────────────────
  await step("E2E.1", "DPR1: exact rgba, point, device pixel and scale; confirmation and panel show the hex", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    const state = await a.panelState();
    check(state.on === true && state.tabId === a.tabId && state.surface === "sidePanel" && !("reason" in state), `State ${JSON.stringify(state)}`);
    const badge = await a.evaluate(a.panel, `chrome.action.getBadgeText({ tabId: ${a.tabId} })`);
    check(badge === "ON", `badge text ${JSON.stringify(badge)}, expected "ON"`);
    const inside = await a.pick(180, 180);
    checkPixel(inside, RP, { x: 180, y: 180 }, { x: 180, y: 180 }, 1, "block centre at DPR1");
    const confirmation = await waitConfirmation(a, "the block pick");
    check(confirmation.text === "#663399", `confirmation text ${JSON.stringify(confirmation.text)}, expected "#663399"`);
    check(confirmation.shadow.join() === "closed" && confirmation.lightText === "", `confirmation host ${JSON.stringify(confirmation)} is not one closed shadow root`);
    await waitFor(async () => /#663399/i.test(await a.panelText()), "the real panel to show #663399", 5000);
    const outside = await a.pick(90, 180);
    checkPixel(outside, PAGE_BG, { x: 90, y: 180 }, { x: 90, y: 180 }, 1, "page background left of the block");
    return `State ${JSON.stringify(state)}; badge ${badge}; inside ${JSON.stringify(inside.point)} -> device ${JSON.stringify(inside.device)} @${inside.scale} = ${rgbText(inside.rgba)}; confirmation ${JSON.stringify(confirmation.text)} in a ${confirmation.shadow.join()} shadow root; the side panel shows it; outside = ${rgbText(outside.rgba)}`;
  });

  // ── 150% real browser page zoom ─────────────────────────────────────────────────────────
  await step("E2E.2", "150% browser page zoom: exact point/device mapping", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    try {
      const probe = await browserZoom(a, 1.5);
      const inside = await a.pick(180, 180);
      checkPixel(inside, RP, { x: 180, y: 180 }, { x: 270, y: 270 }, 1.5, "block centre at 150% zoom");
      const outside = await a.pick(90, 180);
      checkPixel(outside, PAGE_BG, { x: 90, y: 180 }, { x: 135, y: 270 }, 1.5, "page background at 150% zoom");
      // The block's first and last device columns: CSS 100 -> device 150, CSS 299.9 -> 449.
      const first = await a.pick(100, 180);
      checkPixel(first, RP, { x: 100, y: 180 }, { x: 150, y: 270 }, 1.5, "first block column at 150% zoom");
      const before = await a.pick(99.5, 180);
      checkPixel(before, PAGE_BG, { x: 99.5, y: 180 }, { x: 149, y: 270 }, 1.5, "last background column at 150% zoom");
      return `chrome.tabs.setZoom(1.5): devicePixelRatio=${probe.dpr}, visualViewport.scale=${probe.visualScale}; inside -> device ${JSON.stringify(inside.device)} @${inside.scale} = ${rgbText(inside.rgba)}; outside -> device ${JSON.stringify(outside.device)} = ${rgbText(outside.rgba)}; edge columns 149/150 = ${rgbText(before.rgba)} / ${rgbText(first.rgba)}`;
    } finally {
      await a.setZoom(1).catch(() => undefined);
    }
  });

  // ── 90% zoom: devicePixelRatio is single precision (0.8999999761581421) ────────────────
  await step("E2E.3", "90% browser page zoom: the hard-stop boundary pixel is exact", async () => {
    await a.navigate("/gradient.html");
    await a.restartPicker();
    try {
      const probe = await browserZoom(a, 0.9);
      const scale = Math.fround(0.9);
      // The stop sits at CSS 100 = device 90.0: the point 100 is the first blue pixel.
      const blue = await a.pick(100, 80);
      checkPixel(blue, BLUE, { x: 100, y: 80 }, { x: 90, y: 72 }, scale, "first pixel after the hard stop at 90%");
      const red = await a.pick(99, 80);
      checkPixel(red, RED, { x: 99, y: 80 }, { x: 89, y: 72 }, scale, "pixel before the hard stop at 90%");
      return `devicePixelRatio=${probe.dpr}; CSS 99 -> device ${red.device.x} = ${rgbText(red.rgba)}; CSS 100 -> device ${blue.device.x} = ${rgbText(blue.rgba)}`;
    } finally {
      await a.setZoom(1).catch(() => undefined);
    }
  });

  // ── Pinch must not be mistaken for browser zoom ─────────────────────────────────────────
  await step("E2E.4", "pinch (Emulation.setPageScaleFactor) is rejected, not read as browser zoom", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    const dprBefore = await a.evaluate(a.page, "devicePixelRatio");
    check(Math.abs(dprBefore - 1) < 1e-6, `precondition: devicePixelRatio ${dprBefore}, expected 1`);
    await a.cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.5 }, a.page);
    try {
      const probe = await pageZoomProbe(a);
      check(Math.abs(probe.dpr - 1) < 1e-6, `pinch changed devicePixelRatio to ${probe.dpr}; it must only change visualViewport.scale`);
      check(Math.abs(probe.visualScale - 1.5) < 0.05, `Emulation.setPageScaleFactor did not emulate pinch (visualViewport.scale ${probe.visualScale})`);
      const result = await a.pick(180, 180);
      check(result.kind === "error" && result.tool === "pixel" && /pinch/i.test(result.message),
        `pinch pick produced ${JSON.stringify(result).slice(0, 400)}; pinch zoom must yield an ErrorResult, never a sampled pixel report`);
      return `pinch visualViewport.scale=${probe.visualScale}, devicePixelRatio=${probe.dpr}; click -> ErrorResult "${result.message}"`;
    } finally {
      await a.cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 }, a.page).catch(() => undefined);
    }
  });

  // ── Fixed PNG image pixels ──────────────────────────────────────────────────────────────
  await step("E2E.5", "fixed PNG image: exact quadrant colors", async () => {
    await a.navigate("/image.html");
    await a.restartPicker();
    const tl = await a.pick(150, 150);
    checkPixel(tl, QUAD.tl, { x: 150, y: 150 }, { x: 150, y: 150 }, 1, "image top-left");
    const tr = await a.pick(250, 150);
    checkPixel(tr, QUAD.tr, { x: 250, y: 150 }, { x: 250, y: 150 }, 1, "image top-right");
    const bl = await a.pick(150, 250);
    checkPixel(bl, QUAD.bl, { x: 150, y: 250 }, { x: 150, y: 250 }, 1, "image bottom-left");
    const br = await a.pick(250, 250);
    checkPixel(br, QUAD.br, { x: 250, y: 250 }, { x: 250, y: 250 }, 1, "image bottom-right");
    return `quadrants ${[tl, tr, bl, br].map((result) => rgbText(result.rgba)).join(" / ")}`;
  });

  // ── Gradient endpoints and boundary ────────────────────────────────────────────────────
  await step("E2E.6", "gradient: fixed endpoints and hard-stop boundary colors", async () => {
    await a.navigate("/gradient.html");
    await a.restartPicker();
    const samples = [
      [41, 80, RED, "left endpoint"],
      [99, 80, RED, "pixel before the hard stop"],
      [100, 80, BLUE, "first pixel after the hard stop"],
      [159, 80, BLUE, "right endpoint"],
    ];
    for (const [x, y, color, label] of samples) {
      const result = await a.pick(x, y);
      checkPixel(result, color, { x, y }, { x, y }, 1, label);
    }
    const smoothLeft = await a.pick(41, 200);
    sameRgbNear(smoothLeft.rgba.slice(0, 3), RED, 4, "smooth gradient left endpoint");
    const smoothRight = await a.pick(159, 200);
    sameRgbNear(smoothRight.rgba.slice(0, 3), BLUE, 4, "smooth gradient right endpoint");
    return `hard stops: 41=${rgbText(RED)}, 99=${rgbText(RED)}, 100=${rgbText(BLUE)}, 159=${rgbText(BLUE)}; smooth endpoints ${rgbText(smoothLeft.rgba.slice(0, 3))} / ${rgbText(smoothRight.rgba.slice(0, 3))}`;
  });

  // ── Same-origin iframes ────────────────────────────────────────────────────────────────
  await step("E2E.7", "same-origin iframes: plain, with border and padding, and rotated (ErrorResult)", async () => {
    await a.navigate("/frames.html");
    await waitFor(() => a.evaluate(a.page, "[...document.querySelectorAll('iframe')].every((frame) => frame.contentDocument?.readyState === 'complete')"), "iframe load", 10_000);
    await a.restartPicker();
    const frames = await a.pickerFrames();
    check(frames === 4, `the picker is in ${frames} frame(s), expected the top frame and three sub-frames`);
    const inside = await a.pick(110, 390);
    checkPixel(inside, INNER_BLOCK, { x: 110, y: 390 }, { x: 110, y: 390 }, 1, "inside the plain iframe");
    // #framed: left 320 + border 7 + padding 5 + inner block at 50 = 382; top 20 + 12 + 50 = 82.
    const first = await a.pick(382, 82);
    checkPixel(first, INNER_BLOCK, { x: 382, y: 82 }, { x: 382, y: 82 }, 1, "first block pixel inside the bordered iframe");
    const before = await a.pick(381, 81);
    checkPixel(before, INNER_BG, { x: 381, y: 81 }, { x: 381, y: 81 }, 1, "last background pixel inside the bordered iframe");
    const rotated = await a.pick(140, 120);
    check(rotated.kind === "error" && rotated.tool === "pixel" && /rotated|skewed/i.test(rotated.message),
      `a click in the rotated iframe produced ${JSON.stringify(rotated).slice(0, 300)}; it must be an ErrorResult, never a guessed pixel`);
    await a.evaluate(a.page, `(() => {
      const frame = document.createElement("iframe");
      frame.id = "late";
      frame.title = "same-origin frame added after enable";
      frame.src = "/inner.html";
      frame.style.cssText = "position:absolute;left:650px;top:300px;width:200px;height:220px;border:0";
      document.body.appendChild(frame);
    })()`);
    await waitFor(() => a.evaluate(a.page, "document.getElementById('late')?.contentDocument?.readyState === 'complete'"), "the late same-origin iframe to load", 10_000);
    await waitFor(async () => (await a.pickerFrames()) === 5, "the picker to reach the frame added after enable", 5000);
    const late = await a.pick(750, 400);
    checkPixel(late, INNER_BLOCK, { x: 750, y: 400 }, { x: 750, y: 400 }, 1, "inside the iframe added after enable");
    await a.evaluate(a.panel, `(() => {
      window.__roseLateCount = 0;
      if (window.__roseLateListener) chrome.storage.onChanged.removeListener(window.__roseLateListener);
      window.__roseLateListener = (changes, area) => { if (area === "session" && changes[${JSON.stringify(KEY.LAST)}]?.newValue) window.__roseLateCount += 1; };
      chrome.storage.onChanged.addListener(window.__roseLateListener);
      return true;
    })()`);
    await a.restartPicker();
    const lateAgain = await a.pick(750, 400);
    checkPixel(lateAgain, INNER_BLOCK, { x: 750, y: 400 }, { x: 750, y: 400 }, 1, "late iframe after off/on");
    await sleep(400);
    check((await a.evaluate(a.panel, "window.__roseLateCount")) === 1, "one click in the re-enabled late iframe produced duplicate reports");
    return `picker initially in ${frames} frames and reached the late frame without a new toggle; after off/on one late-frame click still wrote exactly one report; plain ${JSON.stringify(inside.point)} = ${rgbText(inside.rgba)}; bordered (382,82) = ${rgbText(first.rgba)}, (381,81) = ${rgbText(before.rgba)}; late (750,400) = ${rgbText(late.rgba)}; rotated -> ErrorResult "${rotated.message}"`;
  });

  // ── The confirmation is never in the sampled screenshot ────────────────────────────────
  await step("E2E.8", "a click on top of the previous confirmation samples the page, not the confirmation", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    let point = { x: 120, y: 140 };
    const first = await a.pick(point.x, point.y);
    checkPixel(first, RP, point, point, 1, "first pick");
    const rounds = [];
    for (let round = 1; round <= 4; round += 1) {
      // The confirmation opens 12 px right of and below the click; this point is inside it.
      const next = { x: point.x + 30, y: point.y + 25 };
      await waitConfirmation(a, `pick ${round}`);
      const covered = await waitFor(async () => {
        const shot = await a.capture();
        const rgb = shot.image.at(next.x, next.y);
        return rgb.join() !== RP.join() ? rgb : null;
      }, `the confirmation to cover (${next.x}, ${next.y})`, 4000);
      const result = await a.pick(next.x, next.y);
      checkPixel(result, RP, next, next, 1, `pick ${round + 1} through the confirmation`);
      rounds.push(`(${next.x},${next.y}) showed ${rgbText(covered)} -> sampled ${rgbText(result.rgba)}`);
      point = next;
    }
    return rounds.join("; ");
  });

  // ── Preselected text: declared stack + rendered web font + font faces ──────────────────
  await step("E2E.9", "preselected text: declared stack, rendered web font, font-face, selection survives", async () => {
    await a.navigate("/text.html");
    await a.restartPicker();
    const loaded = await a.evaluate(a.page, `document.fonts.check('28px "${FIXTURE_FONT_FAMILY}"')`);
    check(loaded === true, "the fixture web font did not load");
    const fontRequests = () => serverA.requests.filter((request) => request.path === "/rose-fixture-sans.woff2").length;
    const requestsBefore = fontRequests();
    const picked = await pickFont(a, "#declared");
    const expectedFamily = await a.evaluate(a.page, "getComputedStyle(document.querySelector('#declared')).fontFamily");
    check(picked.run.computed.fontFamily === expectedFamily,
      `declared stack ${JSON.stringify(picked.run.computed.fontFamily)} != browser computed ${JSON.stringify(expectedFamily)}`);
    check(picked.run.rendered && picked.run.rendered.family === FIXTURE_FONT_FAMILY,
      `rendered.family ${JSON.stringify(picked.run.rendered?.family)}, expected ${JSON.stringify(FIXTURE_FONT_FAMILY)}`);
    check(picked.run.rendered.method === "font-face", `rendered.method ${JSON.stringify(picked.run.rendered.method)}, expected "font-face"`);
    const face = (picked.run.faces ?? []).find((info) => info.family === FIXTURE_FONT_FAMILY);
    check(face, `no @font-face entry for ${FIXTURE_FONT_FAMILY}: ${JSON.stringify(picked.run.faces)}`);
    check(face.src === `url("${origin}/rose-fixture-sans.woff2") format("woff2")`,
      `@font-face src ${JSON.stringify(face.src)}, expected the absolute fixture font URL`);
    check(face.status === "loaded", `@font-face status ${JSON.stringify(face.status)}, expected "loaded"`);
    check(face.sheet === "inline" && face.display === "block", `@font-face sheet/display ${JSON.stringify([face.sheet, face.display])}`);
    const viewport = await a.evaluate(a.page, "({ width: innerWidth, height: innerHeight })");
    check(picked.report.viewport && picked.report.viewport.width === viewport.width && picked.report.viewport.height === viewport.height,
      `report viewport ${JSON.stringify(picked.report.viewport)} != ${JSON.stringify(viewport)}`);
    const rootSize = await a.evaluate(a.page, "parseFloat(getComputedStyle(document.documentElement).fontSize)");
    check(picked.report.root?.fontSizePx === rootSize, `report root font size ${JSON.stringify(picked.report.root)} != ${rootSize}`);
    check(picked.run.element.description === "p#declared" && picked.run.parentFontSizePx === 16, `run element ${JSON.stringify([picked.run.element, picked.run.parentFontSizePx])}`);
    const confirmation = await waitConfirmation(a, "the font pick");
    check(confirmation.text === FIXTURE_FONT_FAMILY, `confirmation text ${JSON.stringify(confirmation.text)}, expected the rendered family`);
    check(fontRequests() === requestsBefore, `the font pick or its confirmation requested the font file again (${requestsBefore} -> ${fontRequests()})`);
    await waitFor(async () => (await a.panelText()).includes(FIXTURE_FONT_FAMILY), "the real panel to show the rendered family", 5000);

    const families = execFileSync("fc-list", [":", "family"], { encoding: "utf8" });
    check(families.split("\n").some((line) => line.split(",").includes(LOCAL_FONT_FAMILY)), `${LOCAL_FONT_FAMILY} is not installed according to fc-list`);
    const local = await pickFont(a, "#local");
    check(local.run.rendered.family === LOCAL_FONT_FAMILY && local.run.rendered.method === "local",
      `installed local stack rendered ${JSON.stringify(local.run.rendered)}, expected ${LOCAL_FONT_FAMILY} by measurement`);
    const fallback = await pickFont(a, "#fallback");
    check(fallback.run.rendered.family === LOCAL_FONT_FAMILY && fallback.run.rendered.method === "local",
      `missing first family did not fall through by measurement: ${JSON.stringify(fallback.run.rendered)}`);
    const failedStatus = await a.evaluate(a.page, `[...document.fonts].find((face) => face.family.replace(/["']/g, "") === "${FAILED_FONT_FAMILY}")?.status`);
    check(failedStatus === "error", `the failed page-declared face has status ${failedStatus}, expected error`);
    const failed = await pickFont(a, "#failed");
    check(failed.run.rendered.method !== "local" && failed.run.rendered.family !== FAILED_FONT_FAMILY && failed.run.rendered.method === "generic" && failed.run.rendered.generic === "serif",
      `failed @font-face was reported as a usable local font: ${JSON.stringify(failed.run.rendered)}`);
    return `declared ${JSON.stringify(picked.run.computed.fontFamily)}; rendered ${JSON.stringify(picked.run.rendered.family)} (${picked.run.rendered.method}); face ${JSON.stringify(face.src)} ${face.status}; local ${JSON.stringify(local.run.rendered)}; missing-first fallback ${JSON.stringify(fallback.run.rendered)}; failed @font-face status ${failedStatus} -> ${JSON.stringify(failed.run.rendered)}; confirmation ${JSON.stringify(confirmation.text)}; no font request; selections survived`;
  });

  // ── Preselected text: generic stack ────────────────────────────────────────────────────
  await step("E2E.10", "preselected text: generic stack rendered as generic, selection survives", async () => {
    await a.navigate("/text.html");
    await a.restartPicker();
    const picked = await pickFont(a, "#generic");
    const expectedFamily = await a.evaluate(a.page, "getComputedStyle(document.querySelector('#generic')).fontFamily");
    check(unquote(picked.run.computed.fontFamily) === unquote(expectedFamily),
      `generic stack ${JSON.stringify(picked.run.computed.fontFamily)} != browser computed ${JSON.stringify(expectedFamily)}`);
    check(picked.run.rendered && picked.run.rendered.method === "generic",
      `rendered ${JSON.stringify(picked.run.rendered)}, expected method "generic"`);
    check(picked.run.rendered.generic === "serif" && picked.run.rendered.family === "serif",
      `rendered ${JSON.stringify(picked.run.rendered)}, expected the generic keyword serif`);
    check((picked.run.faces ?? []).length === 0, `a generic match lists faces: ${JSON.stringify(picked.run.faces)}`);
    return `computed ${JSON.stringify(picked.run.computed.fontFamily)}; rendered method ${picked.run.rendered.method}, generic ${picked.run.rendered.generic}; selection survived`;
  });

  // ── Selections inside <input>, <textarea> and a shadow root ────────────────────────────
  await step("E2E.11", "selections inside <input>, <textarea> and a shadow root are reported and survive", async () => {
    await a.navigate("/fields.html");
    await a.restartPicker();
    const fieldState = (id) => a.evaluate(a.page, `(() => { const e = document.getElementById(${JSON.stringify(id)}); return { active: document.activeElement === e, start: e.selectionStart, end: e.selectionEnd }; })()`);
    const selectField = (id, end) => a.evaluate(a.page, `(() => { const e = document.getElementById(${JSON.stringify(id)}); e.focus(); e.setSelectionRange(0, ${end}); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + 200), y: Math.round(r.top + r.height / 2) }; })()`);
    const kept = { active: true, start: 0, end: 10 };

    const inField = await selectField("field", 10);
    const input = await a.pick(inField.x, inField.y);
    check(input.kind === "font" && input.report.text === "Field text" && input.report.runs.length === 1, `input pick ${JSON.stringify(input).slice(0, 300)}`);
    check(input.report.runs[0].element.description === "input#field" && /monospace/.test(input.report.runs[0].computed.fontFamily) && input.report.runs[0].rendered.generic === "monospace",
      `input run ${JSON.stringify(input.report.runs[0]).slice(0, 300)}`);
    check(JSON.stringify(await fieldState("field")) === JSON.stringify(kept), `input selection after the click: ${JSON.stringify(await fieldState("field"))}`);

    // A click elsewhere blurs the field; its selection is put back with its focus.
    const elsewhere = await a.pick(300, 420);
    check(elsewhere.kind === "font" && elsewhere.report.text === "Field text", `click beside the selected input: ${JSON.stringify(elsewhere).slice(0, 300)}`);
    check(JSON.stringify(await fieldState("field")) === JSON.stringify(kept), `input selection after a click elsewhere: ${JSON.stringify(await fieldState("field"))}`);

    const inArea = await selectField("area", 9);
    const area = await a.pick(inArea.x, inArea.y);
    check(area.kind === "font" && area.report.text === "Area text" && area.report.runs.length === 1, `textarea pick ${JSON.stringify(area).slice(0, 300)}`);
    check(area.report.runs[0].element.description === "textarea#area" && area.report.runs[0].computed.fontStyle === "italic" && area.report.runs[0].rendered.generic === "serif",
      `textarea run ${JSON.stringify(area.report.runs[0]).slice(0, 300)}`);
    check(JSON.stringify(await fieldState("area")) === JSON.stringify({ active: true, start: 0, end: 9 }), `textarea selection after the click: ${JSON.stringify(await fieldState("area"))}`);

    const shadowSelection = `(() => {
      const root = document.getElementById("host").shadowRoot;
      const selection = getSelection();
      const range = selection.getComposedRanges ? selection.getComposedRanges({ shadowRoots: [root] })[0] : root.getSelection().getRangeAt(0);
      return range && range.startContainer === range.endContainer ? range.startContainer.nodeValue.slice(range.startOffset, range.endOffset) : null;
    })()`;
    const inShadow = await a.evaluate(a.page, `(() => {
      document.activeElement.blur();
      const paragraph = document.getElementById("host").shadowRoot.getElementById("inside");
      getSelection().setBaseAndExtent(paragraph.firstChild, 0, paragraph.firstChild, 11);
      const r = paragraph.getBoundingClientRect();
      return { x: Math.round(r.left + 200), y: Math.round(r.top + r.height / 2) };
    })()`);
    check(await a.evaluate(a.page, shadowSelection) === "Shadow text", "precondition: the shadow-root selection was not created");
    const shadow = await a.pick(inShadow.x, inShadow.y);
    check(shadow.kind === "font" && shadow.report.text === "Shadow text" && shadow.report.runs.length === 1, `shadow pick ${JSON.stringify(shadow).slice(0, 300)}`);
    check(shadow.report.runs[0].element.description === "p#inside" && shadow.report.runs[0].rendered.generic === "sans-serif", `shadow run ${JSON.stringify(shadow.report.runs[0]).slice(0, 300)}`);
    check(await a.evaluate(a.page, shadowSelection) === "Shadow text", `shadow-root selection after the click: ${JSON.stringify(await a.evaluate(a.page, shadowSelection))}`);
    return `input "${input.report.text}" (${input.report.runs[0].element.description}), kept in and beside the field; textarea "${area.report.text}" (${area.report.runs[0].computed.fontStyle}); shadow root "${shadow.report.text}" (${shadow.report.runs[0].element.description}); all three selections still in place`;
  });

  // ── Drag selects, never reports ────────────────────────────────────────────────────────
  await step("E2E.12", "drag only selects text: no rbx:last update, no confirmation", async () => {
    await a.navigate("/drag.html");
    await a.restartPicker();
    await a.clearLast();
    const rect = await a.pageRect("#dragtext");
    check(rect && rect.width > 120, `#dragtext rect ${JSON.stringify(rect)}`);
    const start = { x: Math.round(rect.left) + 2, y: Math.round(rect.top) + 20 };
    const end = { x: start.x + Math.min(360, Math.round(rect.width) - 10), y: start.y };
    await a.drag(start, end);
    await sleep(700);
    const last = await a.last();
    check(!last, `a drag created rbx:last: ${JSON.stringify(last).slice(0, 400)}`);
    check((await a.confirmation()) === null, "a drag showed a confirmation");
    const selection = await a.selectionText();
    check(selection.trim().length >= 8, `the drag did not create a text selection: ${JSON.stringify(selection)}`);
    return `dragged ${start.x}->${end.x} at y=${start.y}; selected ${selection.length} characters; rbx:last stayed absent`;
  });

  // ── Link click is consumed, no navigation ─────────────────────────────────────────────
  await step("E2E.13", "every link click is consumed, including selection drags and the second click of a double click", async () => {
    await a.navigate("/link.html");
    await a.restartPicker();
    const result = await a.pick(55, 110);
    checkPixel(result, RP, { x: 55, y: 110 }, { x: 55, y: 110 }, 1, "link box background");

    const textRect = await a.evaluate(a.page, `(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById("selectlink").firstChild);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, cy: rect.top + rect.height / 2 };
    })()`);
    await a.clearLast();
    await a.drag({ x: textRect.left + 5, y: textRect.cy }, { x: textRect.left + Math.min(140, textRect.width - 2), y: textRect.cy });
    await sleep(500);
    check(!(await a.last()), "a selection drag inside the link produced a report");
    const draggedSelection = await a.selectionText();
    check(draggedSelection.length > 0, `the selection drag did not keep its selection: ${JSON.stringify(await a.evaluate(a.page, "window.selectionTrail"))}`);
    check((await a.evaluate(a.page, "location.pathname")) === "/link.html", "the click ending the selection drag followed the link");
    await a.evaluate(a.page, "getSelection().removeAllRanges()");
    await a.navigate("/link.html");
    await a.restartPicker();

    const word = await a.evaluate(a.page, `(() => {
      const text = document.getElementById("selectlink").firstChild;
      const range = document.createRange();
      range.setStart(text, 0); range.setEnd(text, 6);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await a.clearLast();
    await a.evaluate(a.panel, `(() => {
      window.__roseDoubleCount = 0;
      if (window.__roseDoubleListener) chrome.storage.onChanged.removeListener(window.__roseDoubleListener);
      window.__roseDoubleListener = (changes, area) => { if (area === "session" && changes[${JSON.stringify(KEY.LAST)}]?.newValue) window.__roseDoubleCount += 1; };
      chrome.storage.onChanged.addListener(window.__roseDoubleListener);
      return true;
    })()`);
    await a.doubleClick(word.x, word.y);
    // The first pick's capture can run after the second mousedown has highlighted the word.
    // Compare against that same rendered state, not the unselected text from before the gesture.
    const wordRgb = (await a.capture()).image.at(Math.floor(word.x), Math.floor(word.y));
    const firstOfDouble = await a.waitLast("the first click of the word double click", 5000);
    checkPixel(firstOfDouble, wordRgb, word, { x: Math.floor(word.x), y: Math.floor(word.y) }, 1, "first click of the word double click");
    await sleep(600);
    check((await a.evaluate(a.panel, "window.__roseDoubleCount")) === 1, "the selection-creating second click wrote another result");
    check((await a.selectionText()) === "Select", `the double click selection was not kept: ${JSON.stringify(await a.selectionText())}`);
    check((await a.evaluate(a.page, "location.pathname")) === "/link.html", "the second click of the word double click followed the link");
    await a.evaluate(a.page, "getSelection().removeAllRanges()");

    await a.clearLast();
    await a.doubleClick(330, 110);
    const second = await a.waitLast("pixel result for the double click on the empty link", 5000);
    checkPixel(second, INNER_BLOCK, { x: 330, y: 110 }, { x: 330, y: 110 }, 1, "empty link box");
    await sleep(400);
    const location = await a.evaluate(a.page, "location.pathname");
    check(location === "/link.html", `a link click navigated to ${location}`);
    const pageHandlers = await a.evaluate(a.page, "window.linkClicks");
    check(pageHandlers === 0, `the consumed clicks reached ${pageHandlers} page handler(s)`);
    return `click -> ${rgbText(result.rgba)}; selection drag kept ${JSON.stringify(draggedSelection)} with no report or navigation; word double click kept "Select", wrote one result for its first click only, and did not navigate; empty-link double click -> ${rgbText(second.rgba)}; page click/dblclick handlers=${pageHandlers}`;
  });

  // ── Hostile page CSS + strict CSP keeps the confirmation visible ───────────────────────
  await step("E2E.14", "hostile `* { all: unset !important }` + style-src CSP: confirmation still visible", async () => {
    await a.navigate("/hostile.html");
    await a.restartPicker();
    await waitFor(async () => (await a.confirmation()) === null, "the enable confirmation to leave before the pixel-diff baseline", 4000);
    const clickPoint = { x: BLOCK.left + BLOCK.width / 2, y: BLOCK.top + BLOCK.height / 2 };
    const probeStyle = await a.evaluate(a.page, `(() => { const s = getComputedStyle(document.getElementById("probe")); return [s.color, s.fontSize, s.fontFamily, s.display, s.position].join("|"); })()`);
    const before = await a.capture();
    await a.clearLast();
    await a.click(clickPoint.x, clickPoint.y);
    let best = null;
    for (let index = 0; index < 12; index += 1) {
      await sleep(120);
      const shot = await a.capture();
      const diff = diffScreenshots(before.image, shot.image);
      if (!best || diff.count > best.diff.count) best = { shot, diff };
      if (diff.count >= 40) break;
    }
    const result = await a.waitLast("hostile page pixel result", 6000);
    checkPixel(result, RP, clickPoint, clickPoint, 1, "hostile page block");
    const afterStyle = await a.evaluate(a.page, `(() => { const s = getComputedStyle(document.getElementById("probe")); return [s.color, s.fontSize, s.fontFamily, s.display, s.position].join("|"); })()`);
    check(afterStyle === probeStyle, `page styles changed while the picker UI was up: ${probeStyle} -> ${afterStyle}`);
    check(best && best.diff.count >= 40, `the confirmation is not visible under hostile CSS/CSP: ${best?.diff.count ?? 0} changed device pixels`);
    const box = best.diff.box;
    // 12 px right of and below the click (its soft shadow reaches a little further out), at
    // most 360 px wide and one line high.
    check(Math.abs(box.left - (clickPoint.x + 12)) <= 12 && Math.abs(box.top - (clickPoint.y + 12)) <= 12,
      `the confirmation rendered at ${JSON.stringify(box)}, not beside the click at ${JSON.stringify(clickPoint)}`);
    check(box.width >= 40 && box.width <= 390 && box.height >= 20 && box.height <= 70, `the confirmation is ${box.width}×${box.height} device pixels, not one small line`);
    const confirmation = await waitConfirmation(a, "the hostile pick");
    check(confirmation.text === "#663399" && confirmation.shadow.join() === "closed", `hostile-page confirmation ${JSON.stringify(confirmation)}`);
    sameRgb(before.image.at(10, 10), PAGE_BG, "hostile page background before the pick");
    sameRgb(best.shot.image.at(10, 10), PAGE_BG, "page background while the picker UI is up (no ::backdrop or page-wide tint)");
    const shotPath = join(SCRATCH, "hostile-confirmation.png");
    await writeFile(shotPath, best.shot.png);
    evidence.screenshots.push({ file: shotPath, diff: best.diff });
    return `pixel ${rgbText(result.rgba)} at ${JSON.stringify(result.point)}; confirmation "${confirmation.text}" changed ${best.diff.count} device pixels within ${box.width}×${box.height} at (${box.left}, ${box.top}); probe style unchanged (${probeStyle})`;
  });

  // ── Same-origin navigation keeps the picker working ────────────────────────────────────
  await step("E2E.15", "same-origin navigation: the picker is injected again and picks without a new toolbar click", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    await a.navigate("/image.html");
    await waitFor(async () => (await a.pickerFrames()) === 1, "the picker to be injected into the new document", 10_000);
    // Queued behind the re-injection, so rbx:enable has arrived when this returns.
    const state = await a.panelState();
    check(state.on === true && !("reason" in state), `State after same-origin navigation: ${JSON.stringify(state)}`);
    const result = await a.pick(150, 150);
    checkPixel(result, QUAD.tl, { x: 150, y: 150 }, { x: 150, y: 150 }, 1, "image after same-origin navigation");
    return `State ${JSON.stringify(state)}; first click on the new page -> ${rgbText(result.rgba)}`;
  });

  // ── A stopped service worker keeps the state ───────────────────────────────────────────
  await step("E2E.16", "a stopped service worker: the armed page still picks and the toolbar still turns it off", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    await a.stopWorker();
    const result = await a.pick(180, 180);
    checkPixel(result, RP, { x: 180, y: 180 }, { x: 180, y: 180 }, 1, "pick that woke the worker");
    a.worker = await a.attachWorker();
    await a.stopWorker();
    const state = await a.panelState();
    check(state.on === true && state.tabId === a.tabId, `State from a freshly started worker: ${JSON.stringify(state)}`);
    a.worker = await a.attachWorker();
    await a.stopWorker();
    // With the state lost this click would turn the picker "on" again instead of off.
    await a.trigger();
    await a.waitOn(false, "the toolbar click after a worker restart to turn the picker off");
    a.worker = await a.attachWorker();
    await a.clearLast();
    await a.click(180, 180);
    await sleep(500);
    check(!(await a.last()), "a click after the toolbar turned the picker off still reported");
    return `worker stopped three times: pick -> ${rgbText(result.rgba)}; get-state -> on=${state.on}; toolbar click -> off`;
  });

  // ── Esc turns the tab off ──────────────────────────────────────────────────────────────
  await step("E2E.17", "Esc turns the picker off; no further pick happens and the click reaches the page", async () => {
    await a.navigate("/link.html");
    await a.restartPicker();
    check(await a.isOn(), "precondition: picker is not on before Esc");
    await a.pressEscape();
    await a.waitOn(false, "picker off after Esc", 8000);
    const state = await a.panelState();
    check(state.on === false && !("reason" in state), `State after Esc: ${JSON.stringify(state)}`);
    const badge = await a.evaluate(a.panel, `chrome.action.getBadgeText({ tabId: ${a.tabId} })`);
    check(badge === "", `badge text after Esc ${JSON.stringify(badge)}`);
    await a.clearLast();
    await a.click(330, 30);
    await sleep(500);
    const last = await a.last();
    check(!last, `a click after Esc still produced rbx:last: ${JSON.stringify(last).slice(0, 400)}`);
    await a.click(55, 110);
    await waitFor(() => a.evaluate(a.page, "location.pathname === '/navigated.html'"), "the link to work again after Esc", 5000);
    return `on=false, no reason, badge cleared; a click after Esc produced no report and the link navigates again`;
  });

  // ── Cross-origin navigation turns the tab off with a reason ────────────────────────────
  await step("E2E.18", "cross-origin navigation: picker off with a user-facing reason that survives a worker restart", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    check(await a.isOn(), "precondition: picker is not on");
    await a.navigate(`${crossOrigin}/navigated.html`);
    await a.waitOn(false, "picker off after cross-origin navigation", 12_000);
    const state = await a.waitPanelState(
      (candidate) => candidate.on === false && typeof candidate.reason === "string" && candidate.reason.length > 0,
      "rbx:get-state reports off with a reason after cross-origin navigation",
      12_000,
    );
    check(/toolbar button/i.test(state.reason) && /turned off|cannot read/i.test(state.reason), `reason is not in user words: ${state.reason}`);
    const store = await a.store();
    check(store[KEY.STATE]?.tabs?.[String(a.tabId)] !== true, `rbx:state still marks tab ${a.tabId} on: ${JSON.stringify(store[KEY.STATE])}`);
    await waitFor(async () => (await a.panelText()).includes(state.reason), "the real panel to show the reason", 5000);
    await a.stopWorker();
    const restarted = await a.panelState();
    check(restarted.on === false && restarted.reason === state.reason, `State after a worker restart: ${JSON.stringify(restarted)}`);
    a.worker = await a.attachWorker();
    await a.clearLast();
    await a.click(100, 100);
    await sleep(500);
    check(!(await a.last()), "a click on the cross-origin page still reported");
    return `on=false; reason="${state.reason}"; the side panel shows it; same reason after a worker restart; a click on the new page reports nothing`;
  });

  // ── @font-face from an imported sheet and from an unreadable cross-origin sheet ────────
  await step("E2E.19", "font faces: imported sheet resolved absolute; unreadable cross-origin sheet gives a note", async () => {
    await a.navigate(`/sheets.html?cross=${encodeURIComponent(crossOrigin)}`);
    await waitFor(() => a.evaluate(a.page, `document.fonts.check('28px "RoseFixture Import"') && document.fonts.check('28px "RoseFixture Cross"') && [...document.fonts].filter((face) => face.status === "loaded").length === 2`), "both fixture web fonts to load", 10_000);
    const unreadable = await a.evaluate(a.page, `(() => { try { return [...document.styleSheets].find((sheet) => sheet.href && sheet.href.endsWith("/cross.css")).cssRules.length; } catch (error) { return error.name; } })()`);
    check(unreadable === "SecurityError", `precondition: the page can read the cross-origin sheet (${unreadable})`);
    await a.restartPicker();

    const imported = await pickFont(a, "#imported");
    check(imported.run.rendered.family === "RoseFixture Import" && imported.run.rendered.method === "font-face", `#imported rendered ${JSON.stringify(imported.run.rendered)}`);
    check(imported.run.faces.length === 1, `#imported faces ${JSON.stringify(imported.run.faces)}`);
    const importedFace = imported.run.faces[0];
    check(importedFace.src === `url("${origin}/rose-fixture-sans.woff2") format("woff2")`, `imported face src ${JSON.stringify(importedFace.src)} is not resolved against its own sheet`);
    check(importedFace.sheet === `${origin}/nested/imported.css`, `imported face sheet ${JSON.stringify(importedFace.sheet)}`);
    check(importedFace.weight === "100 900" && importedFace.unicodeRange === "U+20-7E" && importedFace.status === "loaded", `imported face ${JSON.stringify(importedFace)}`);

    const cross = await pickFont(a, "#cross");
    check(cross.run.rendered.family === "RoseFixture Cross" && cross.run.rendered.method === "font-face", `#cross rendered ${JSON.stringify(cross.run.rendered)}`);
    check(cross.run.faces.length === 1, `#cross faces ${JSON.stringify(cross.run.faces)}`);
    const crossFace = cross.run.faces[0];
    check(crossFace.status === "loaded" && !("src" in crossFace) && !("sheet" in crossFace), `cross-origin face ${JSON.stringify(crossFace)} should be known from document.fonts only`);
    const note = cross.report.notes.find((text) => text.includes(`${crossOrigin}/cross.css`));
    check(Boolean(note), `no note about the unreadable sheet: ${JSON.stringify(cross.report.notes)}`);
    return `imported face ${importedFace.src} from ${importedFace.sheet} (${importedFace.weight}, ${importedFace.unicodeRange}); cross-origin face ${JSON.stringify(crossFace)}; note "${note}"`;
  });

  // ── The panel's switch ─────────────────────────────────────────────────────────────────
  await step("E2E.20", "rbx:set-on and the real panel switch turn the picker off and on; no grant gives a reason", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    const off = await a.setOn(false);
    check(off.on === false && off.tabId === a.tabId && off.surface === "sidePanel" && !("reason" in off), `State after set-on false: ${JSON.stringify(off)}`);
    check((await a.isOn()) === false, "rbx:state still marks the tab on after set-on false");
    await a.clearLast();
    await a.click(180, 180);
    await sleep(500);
    check(!(await a.last()), "a click after set-on false still reported");
    const on = await a.setOn(true);
    check(on.on === true && on.tabId === a.tabId && !("reason" in on), `State after set-on true: ${JSON.stringify(on)}`);
    checkPixel(await a.pick(180, 180), RP, { x: 180, y: 180 }, { x: 180, y: 180 }, 1, "pick after set-on true");

    // The switch in the real panel page.
    const toggle = "document.querySelector('[data-picker-toggle]')";
    check((await a.evaluate(a.panel, `${toggle}.checked`)) === true, "the panel switch does not show the picker on");
    // The panel disables its switch until the background has answered; a click on a
    // disabled switch does nothing, for a person as for this script.
    const switchReady = () => waitFor(async () => (await a.evaluate(a.panel, `${toggle}.disabled`)) === false, "the panel switch to be enabled", 5000);
    await switchReady();
    await a.evaluate(a.panel, `${toggle}.click()`);
    await a.waitOn(false, "the panel switch to turn the picker off");
    await switchReady();
    await a.evaluate(a.panel, `${toggle}.click()`);
    await a.waitOn(true, "the panel switch to turn the picker on");
    await a.waitPanelState((state) => state.on === true, "rbx:get-state after the panel switch");
    checkPixel(await a.pick(90, 180), PAGE_BG, { x: 90, y: 180 }, { x: 90, y: 180 }, 1, "pick after the panel switch");

    // On a page the toolbar button never granted, the switch cannot start the picker.
    await a.navigate(`${crossOrigin}/navigated.html`);
    await a.waitOn(false, "picker off after cross-origin navigation", 12_000);
    const refused = await a.setOn(true);
    check(refused.on === false && /cannot read this page|loaded another page/i.test(refused.reason ?? "") && /toolbar button/i.test(refused.reason ?? ""), `State after set-on true without a grant: ${JSON.stringify(refused)}`);
    await waitFor(async () => (await a.panelText()).includes(refused.reason), "the real panel to show why it cannot turn on", 5000);
    return `set-on false -> off, no report; set-on true -> on, pick works; panel switch off/on, pick works; without a grant -> "${refused.reason}"`;
  });

  // ── Trusted touch input through CDP ──────────────────────────────────────────────────────
  await step("E2E.24", "real CDP touch: a tap picks, a touch-drag neither picks nor clicks the page", async () => {
    await a.navigate("/pixel.html");
    await a.restartPicker();
    await a.evaluate(a.page, `window.__roseTouchClicks = 0; document.addEventListener("click", () => { window.__roseTouchClicks += 1; });`);
    await a.cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, a.page);
    try {
      await a.clearLast();
      await a.touchTap(180, 180);
      const tapped = await a.waitLast("pixel result for a real touch tap", 5000);
      checkPixel(tapped, RP, { x: 180, y: 180 }, { x: 180, y: 180 }, 1, "touch tap");
      await a.clearLast();
      await a.touchDrag({ x: 110, y: 130 }, { x: 270, y: 240 });
      await sleep(600);
      check(!(await a.last()), "a touch-drag produced a pixel result");
      check((await a.evaluate(a.page, "window.__roseTouchClicks")) === 0, "a consumed touch tap or drag reached the page click handler");
      return `touch tap -> ${rgbText(tapped.rgba)} at ${JSON.stringify(tapped.point)}; 160×110 CSS px touch-drag -> no result; page click handlers=0`;
    } finally {
      await a.cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }, a.page).catch(() => undefined);
    }
  });

  // ── DPR 2: exact pixel coordinates ─────────────────────────────────────────────────────
  const b = await Browser.launch({ name: "dpr2", scaleFactor: 2 });
  browsers.push(b);
  await b.start(origin);
  await step("E2E.21", "DPR2: exact rgba, point, device pixel and scale", async () => {
    const dpr = await b.evaluate(b.page, "devicePixelRatio");
    check(dpr === 2, `devicePixelRatio ${dpr}, expected 2`);
    const visualScale = await b.evaluate(b.page, "window.visualViewport ? visualViewport.scale : 1");
    check(Math.abs(visualScale - 1) < 1e-6, `visualViewport.scale ${visualScale}, expected 1`);
    const inside = await b.pick(180, 180);
    checkPixel(inside, RP, { x: 180, y: 180 }, { x: 360, y: 360 }, 2, "block centre at DPR2");
    const outside = await b.pick(90, 180);
    checkPixel(outside, PAGE_BG, { x: 90, y: 180 }, { x: 180, y: 360 }, 2, "page background at DPR2");
    // Device column 199 is the last background column, 200 the first of the block.
    const half = await b.pick(99.5, 180);
    checkPixel(half, PAGE_BG, { x: 99.5, y: 180 }, { x: 199, y: 360 }, 2, "half CSS pixel left of the block at DPR2");
    const first = await b.pick(100, 180);
    checkPixel(first, RP, { x: 100, y: 180 }, { x: 200, y: 360 }, 2, "first block column at DPR2");
    await b.navigate("/frames.html");
    await waitFor(() => b.evaluate(b.page, "[...document.querySelectorAll('iframe')].every((frame) => frame.contentDocument?.readyState === 'complete')"), "iframe load", 10_000);
    await b.restartPicker();
    const framed = await b.pick(382, 82);
    checkPixel(framed, INNER_BLOCK, { x: 382, y: 82 }, { x: 764, y: 164 }, 2, "bordered iframe at DPR2");
    return `devicePixelRatio=${dpr}; inside -> device ${JSON.stringify(inside.device)} @${inside.scale} = ${rgbText(inside.rgba)}; outside -> device ${JSON.stringify(outside.device)} = ${rgbText(outside.rgba)}; device columns 199/200 = ${rgbText(half.rgba)} / ${rgbText(first.rgba)}; bordered iframe -> device ${JSON.stringify(framed.device)} = ${rgbText(framed.rgba)}`;
  });

  // ── Network: nothing leaves loopback, extension requests stay internal ─────────────────
  await step("E2E.22", "network: loopback only; extension requests data/blob/chrome-extension", async () => {
    check(a.requests.length > 0 && b.requests.length > 0,
      `CDP Network.requestWillBeSent captured no fixture request (dpr1=${a.requests.length}, dpr2=${b.requests.length})`);
    const requests = browsers.flatMap((browser) => browser.requests.map((request) => ({ ...request, browser: browser.name })));
    const schemes = {};
    const external = [];
    const extensionRequests = [];
    let fromExtensionCount = 0;
    for (const request of requests) {
      let url;
      try {
        url = new URL(request.url);
      } catch {
        external.push(request);
        continue;
      }
      schemes[url.protocol] = (schemes[url.protocol] ?? 0) + 1;
      const loopbackHttp = (url.protocol === "http:" || url.protocol === "https:") &&
        ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname) &&
        allowedPorts.includes(Number(url.port || (url.protocol === "https:" ? 443 : 80)));
      const internalScheme = ["data:", "blob:", "chrome-extension:", "about:", "chrome:"].includes(url.protocol);
      if (!loopbackHttp && !internalScheme) external.push({ ...request, url: request.url });
      const fromExtension = request.where === "service worker" || request.where === "side panel" ||
        String(request.initiator ?? "").startsWith("chrome-extension://");
      if (fromExtension) fromExtensionCount += 1;
      if (fromExtension && !["data:", "blob:", "chrome-extension:"].includes(url.protocol)) {
        extensionRequests.push({ ...request, url: request.url });
      }
    }
    const served = servers.flatMap((entry) => entry.requests);
    const failedFixtureRequests = served.filter((request) => request.status !== 200 && request.status !== 204);
    const nonLoopbackHosts = served.filter((request) => !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.host));
    // Everything the fixture servers were asked for is something a fixture page itself names.
    const pageAssets = new Set(["/favicon.ico", "/hostile.css", "/cross.css", "/nested/imported.css", "/quad.png", "/rose-fixture-sans.woff2"]);
    const unexpected = served.filter((request) => !request.path.endsWith(".html") && !pageAssets.has(request.path));
    check(external.length === 0, `requests left loopback: ${JSON.stringify(external.slice(0, 6))}`);
    check(extensionRequests.length === 0, `extension-origin sessions made non-internal requests: ${JSON.stringify(extensionRequests.slice(0, 6))}`);
    check(failedFixtureRequests.length === 0, `fixture server answered with errors: ${JSON.stringify(failedFixtureRequests.slice(0, 6))}`);
    check(nonLoopbackHosts.length === 0, `fixture server saw non-loopback Host headers: ${JSON.stringify(nonLoopbackHosts.slice(0, 6))}`);
    check(unexpected.length === 0, `fixture server was asked for something no fixture page names: ${JSON.stringify(unexpected.slice(0, 6))}`);
    return `${requests.length} CDP requests across ${browsers.length} browsers; schemes ${JSON.stringify(schemes)}; ${fromExtensionCount} from the worker, the panel or extension-initiated, all data/blob/chrome-extension; fixture servers served ${served.length} loopback requests, 0 errors, 0 unexpected paths`;
  });

  // ── Runtime errors ────────────────────────────────────────────────────────────────────
  await step("E2E.23", "no runtime errors in page, worker or panel", async () => {
    for (const browser of browsers) {
      check(browser.errors.length === 0, `${browser.name} runtime errors: ${JSON.stringify(browser.errors.slice(0, 8))}`);
    }
    return `errors=0 across ${browsers.map((browser) => browser.name).join(", ")}`;
  });
} catch (error) {
  fatal = error;
  log(`fatal: ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  for (const browser of browsers) await browser.close().catch(() => undefined);
  for (const entry of servers) {
    entry.server.closeAllConnections?.();
    await new Promise((resolveClose) => entry.server.close(resolveClose));
  }
}

const EXPECTED_STEPS = 24;
const ok = ONLY.length === 0 && fatal === null && steps.length === EXPECTED_STEPS && steps.every((entry) => entry.ok);
const errors = Object.fromEntries(browsers.map((browser) => [browser.name, browser.errors]));
await mkdir(SCRATCH, { recursive: true });
await writeFile(
  RESULT_PATH,
  `${JSON.stringify({
    ok,
    steps,
    errors,
    fatal: fatal ? (fatal instanceof Error ? fatal.message : String(fatal)) : null,
    evidence,
    servers: servers.map((entry) => ({ port: entry.port, requests: entry.requests })),
  }, null, 2)}\n`,
);
log(`result -> ${RESULT_PATH}`);
for (const entry of steps) log(`${entry.ok ? "PASS" : "FAIL"} ${entry.id} ${entry.title}`);
log(`overall=${ok ? "PASS" : "FAIL"} (${steps.filter((entry) => entry.ok).length}/${EXPECTED_STEPS} steps passed)`);
process.exit(ok ? 0 : 1);
