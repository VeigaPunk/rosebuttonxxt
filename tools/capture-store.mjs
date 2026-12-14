#!/usr/bin/env node
// Takes the store screenshots from the real extension in a real Chromium.
//
//   node tools/capture-store.mjs
//
// It builds the Chrome target with tools/build.mjs into
// /fast/scratch/rosebuttonxxt-surface/capture/dist (never the shared dist/), loads that
// unpacked build with CDP Extensions.loadUnpacked, opens the offline demo page served from
// tools/demo on a loopback-only HTTP server, and drives the real toolbar action
// (Extensions.triggerAction). The pixel and font reports are then produced by real trusted
// mouse input on the page: a click on a solid swatch, and a drag-selected field note
// followed by one click inside the selection. The real side panel document is captured from
// its own CDP target; its content is the rbx:last written by that very click, read back and
// checked, never injected.
//
// The two 1280x800 screenshots are the untouched page and panel captures under a marketing
// bar rendered in Chromium with the bundled interface font; the promo tiles are rendered the
// same way from crops of those same captures. Every final PNG is checked against the exact
// size its listing.json entry asks for by reading the IHDR bytes. Raw page and panel captures,
// the Result objects, the confirmation texts, the browser build and the request log are kept
// in /fast/scratch/rosebuttonxxt-surface/capture/ as evidence.
//
// Node 24 stdlib only. No network: Chromium resolves every host to NOTFOUND, and the only
// server is bound to 127.0.0.1.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { barHtml, marqueeHtml, smallTileHtml } from "./demo/store-art.mjs";
import { encodePng, pngSize, readPng } from "./png.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const CHROMIUM = "/usr/bin/chromium";
const CAPTURE = path.resolve(process.env.CAPTURE_SCRATCH ?? "/fast/scratch/rosebuttonxxt-surface/capture");
const DIST = path.join(CAPTURE, "dist");
const RAW = path.join(CAPTURE, "raw");
const EVIDENCE = path.join(CAPTURE, "evidence");
const PROFILE = path.join(CAPTURE, "profile");
const TMP = path.join(CAPTURE, "tmp");
const DEMO = path.join(REPO, "tools", "demo");
const FONTS = path.join(REPO, "src", "assets", "fonts");
const BAR_HEIGHT = 64;
const PANEL_WIDTH = 400;
const PANEL_URL = "src/panel.html";
const OUTPUT_FILE = path.join(EVIDENCE, "capture.json");

const log = (message) => process.stdout.write(`[capture] ${message}\n`);
const tail = (text, chars = 4000) => (text.length > chars ? text.slice(-chars) : text);

// ── Listing ───────────────────────────────────────────────────────────────────────────────

/**
 * The media this script owns, by listing role. Listing.json is the source of truth for every
 * file name and every pixel size; nothing here is hard-coded.
 */
async function readMedia() {
  const listing = JSON.parse(await readFile(path.join(REPO, "store", "listing.json"), "utf8"));
  const media = Array.isArray(listing.media) ? listing.media : [];
  const byRole = new Map(media.map((entry) => [entry.role, entry]));
  const required = (role, kind) => {
    const entry = byRole.get(role);
    if (!entry) throw new Error(`store/listing.json has no "${role}" media entry`);
    if (entry.kind !== kind) throw new Error(`${role} is a ${entry.kind}, expected ${kind}`);
    for (const key of ["file", "width", "height"]) {
      if (entry[key] === undefined) throw new Error(`${role} has no ${key}`);
    }
    if (!Number.isInteger(entry.width) || !Number.isInteger(entry.height) || entry.width <= 0 || entry.height <= 0) {
      throw new Error(`${role} has an invalid size: ${entry.width}x${entry.height}`);
    }
    if (!entry.file.startsWith("store/")) throw new Error(`${role} points outside store/: ${entry.file}`);
    return { ...entry, path: path.join(REPO, entry.file) };
  };
  return {
    font: required("screenshot-font", "screenshot"),
    pixel: required("screenshot-pixel", "screenshot"),
    small: required("small-promo-tile", "promo"),
    marquee: required("marquee", "promo"),
    others: media.filter((entry) => !["screenshot-font", "screenshot-pixel", "small-promo-tile", "marquee"].includes(entry.role)),
  };
}

// ── Build ─────────────────────────────────────────────────────────────────────────────────

/** Builds the Chrome target into the private capture dist, never the shared dist/. */
async function buildExtension() {
  await mkdir(DIST, { recursive: true });
  await mkdir(TMP, { recursive: true });
  const child = spawn(
    process.execPath,
    [path.join(REPO, "tools", "build.mjs"), "--target", "chrome", "--out", DIST, "--no-zip"],
    { cwd: REPO, env: { ...process.env, TMPDIR: TMP }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const [code] = await once(child, "exit");
  for (const line of output.trim().split("\n")) if (line) log(`build: ${line}`);
  if (code !== 0) throw new Error(`tools/build.mjs exited ${code}\n${tail(output, 8000)}`);
  const extension = path.join(DIST, "chrome");
  for (const file of ["manifest.json", PANEL_URL, "src/background.js", "src/content/picker.js"]) {
    if (!existsSync(path.join(extension, file))) throw new Error(`built extension is missing ${file}`);
  }
  return extension;
}

// ── Loopback demo and art server ──────────────────────────────────────────────────────────

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

/** Serves tools/demo and the bundled interface font; art pages are registered after capture. */
async function startServer() {
  const art = new Map();
  const requests = [];
  const server = createServer((request, response) => {
    const started = Date.now();
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    const record = (status, bytes) => requests.push({
      method: request.method,
      path: pathname,
      host: request.headers.host ?? "",
      status,
      bytes,
      ms: Date.now() - started,
    });
    const send = (status, type, body) => {
      response.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*",
      });
      response.end(body);
      record(status, Buffer.byteLength(body));
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "Cache-Control": "no-store" });
      response.end("method not allowed");
      record(405, 0);
      return;
    }
    if (pathname === "/favicon.ico") {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      record(204, 0);
      return;
    }
    if (pathname === "/" || pathname === "/index.html") {
      readFile(path.join(DEMO, "index.html")).then(
        (body) => send(200, CONTENT_TYPES[".html"], body),
        () => send(404, "text/plain", "not found"),
      );
      return;
    }
    if (pathname.startsWith("/fonts/")) {
      const name = pathname.slice("/fonts/".length);
      if (!/^[A-Za-z0-9._-]+\.woff2$/.test(name)) {
        send(404, "text/plain", "not found");
        return;
      }
      readFile(path.join(FONTS, name)).then(
        (body) => send(200, CONTENT_TYPES[".woff2"], body),
        () => send(404, "text/plain", "not found"),
      );
      return;
    }
    if (pathname.startsWith("/art/")) {
      const html = art.get(pathname.slice("/art/".length));
      if (html === undefined) send(404, "text/plain", "not found");
      else send(200, CONTENT_TYPES[".html"], html);
      return;
    }
    send(404, "text/plain", "not found");
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      resolveListen({
        server,
        requests,
        art,
        origin: `http://127.0.0.1:${server.address().port}`,
      });
    });
  });
}

// ── CDP over --remote-debugging-pipe ──────────────────────────────────────────────────────

class Cdp {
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
        const raw = buffer.subarray(0, end).toString("utf8");
        buffer = buffer.subarray(end + 1);
        let message;
        try {
          message = JSON.parse(raw);
        } catch {
          continue;
        }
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
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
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

async function waitFor(fn, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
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
  static async launch(extensionPath) {
    await rm(PROFILE, { recursive: true, force: true });
    await mkdir(PROFILE, { recursive: true });
    const args = [
      "--headless=new",
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--user-data-dir=${PROFILE}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--no-pings",
      // Every name resolves nowhere; the loopback demo is the only origin in the browser.
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--window-size=1400,1000",
      "--force-device-scale-factor=1",
      "--hide-scrollbars",
      "--font-render-hinting=none",
      "about:blank",
    ];
    const child = spawn(CHROMIUM, args, {
      env: { ...process.env, TMPDIR: TMP },
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      detached: true,
    });
    const stderr = { text: "" };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data) => {
      stderr.text = tail(stderr.text + data);
    });
    const browser = new Browser(child, new Cdp(child.stdio[3], child.stdio[4]), stderr);
    try {
      const version = await browser.cdp.send("Browser.getVersion", {}, undefined, 20_000);
      browser.product = version.product;
      browser.userAgent = version.userAgent;
      const loaded = await browser.cdp.send("Extensions.loadUnpacked", { path: extensionPath }, undefined, 30_000);
      browser.extensionId = loaded.id;
      return browser;
    } catch (error) {
      await browser.close();
      throw new Error(`Chromium could not load ${extensionPath}: ${error.message}\n${stderr.text}`);
    }
  }

  constructor(child, cdp, stderr) {
    this.child = child;
    this.cdp = cdp;
    this.stderr = stderr;
    this.product = "";
    this.userAgent = "";
    this.extensionId = "";
    this.sessions = new Map();
    this.requests = [];
    this.failures = [];
    this.consoleErrors = [];
    this.exceptions = [];
    this.cdp.on((message) => {
      const session = this.sessions.get(message.sessionId);
      if (!session) return;
      const params = message.params ?? {};
      if (message.method === "Network.requestWillBeSent") {
        this.requests.push({
          label: session.label,
          targetId: session.targetId,
          url: params.request?.url ?? "",
          type: params.type ?? "",
          method: params.request?.method ?? "",
        });
        return;
      }
      if (message.method === "Network.loadingFailed") {
        this.failures.push({
          label: session.label,
          targetId: session.targetId,
          requestId: params.requestId,
          errorText: params.errorText ?? "",
          blockedReason: params.blockedReason ?? null,
        });
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = params.exceptionDetails ?? {};
        this.exceptions.push({
          label: session.label,
          text: details.exception?.description ?? details.text ?? "unknown exception",
        });
        return;
      }
      if (message.method === "Runtime.consoleAPICalled" && params.type === "error") {
        this.consoleErrors.push({
          label: session.label,
          text: (params.args ?? []).map((arg) => arg.value ?? arg.description ?? arg.type ?? "").join(" "),
        });
        return;
      }
      if (message.method === "Log.entryAdded") {
        const entry = params.entry ?? {};
        if (entry.level === "error") {
          this.consoleErrors.push({ label: session.label, text: `${entry.text ?? ""} ${entry.url ?? ""}`.trim() });
        }
      }
    });
  }

  async attach(targetId, label) {
    const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
    this.sessions.set(sessionId, { targetId, label });
    await this.cdp.send("Runtime.enable", {}, sessionId);
    await this.cdp.send("Log.enable", {}, sessionId).catch(() => undefined);
    await this.cdp.send("Page.enable", {}, sessionId);
    await this.cdp.send("Network.enable", {}, sessionId);
    return sessionId;
  }

  async targets() {
    return (await this.cdp.send("Target.getTargets", { filter: [{}] })).targetInfos;
  }

  async evaluate(session, expression, timeoutMs = 20_000) {
    const result = await this.cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture: false },
      session,
      timeoutMs,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "evaluation failed");
    }
    return result.result?.value;
  }

  async createPage(url, label) {
    const { targetId } = await this.cdp.send("Target.createTarget", { url: "about:blank" });
    const session = await this.attach(targetId, label);
    await this.cdp.send("Page.navigate", { url }, session);
    await this.waitDocument(session, label);
    return { targetId, session };
  }

  async waitDocument(session, label, timeoutMs = 20_000) {
    await waitFor(
      async () => (await this.evaluate(session, "document.readyState")) === "complete",
      `${label} to finish loading`,
      timeoutMs,
    );
  }

  async settle(session) {
    await this.evaluate(session, `(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return true;
    })()`);
  }

  async move(session, x, y) {
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, session);
  }

  async click(session, x, y) {
    await this.move(session, x, y);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 }, session);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 }, session);
  }

  /** A real drag: it creates the selection and the picker leaves it alone. */
  async drag(session, from, to, steps = 18) {
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y, buttons: 0 }, session);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", buttons: 1, clickCount: 1 }, session);
    for (let index = 1; index <= steps; index += 1) {
      const x = Math.round(from.x + ((to.x - from.x) * index) / steps);
      const y = Math.round(from.y + ((to.y - from.y) * index) / steps);
      await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 }, session);
      await sleep(16);
    }
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", buttons: 0, clickCount: 1 }, session);
  }

  /** The picker's confirmation, read through CDP's DOM domain (its shadow root is closed). */
  async confirmation(session) {
    const { root } = await this.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, session);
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

  async screenshot(session, clip) {
    const params = { format: "png", fromSurface: true, captureBeyondViewport: false };
    if (clip) params.clip = { ...clip, scale: 1 };
    const { data } = await this.cdp.send("Page.captureScreenshot", params, session, 30_000);
    return Buffer.from(data, "base64");
  }

  async reduceMotion(session) {
    await this.cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    }, session).catch(() => undefined);
  }

  async setViewport(session, width, height) {
    await this.cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: width,
      screenHeight: height,
    }, session);
  }

  async close() {
    try { process.kill(-this.child.pid, "SIGTERM"); } catch { /* already gone */ }
    await Promise.race([once(this.child, "exit"), sleep(4000)]).catch(() => undefined);
    try { process.kill(-this.child.pid, "SIGKILL"); } catch { /* already gone */ }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────────────────

function hexOf(rgba) {
  return `#${rgba.slice(0, 3).map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function parseCssColor(text) {
  const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(String(text).trim());
  if (!match) throw new Error(`could not parse computed color ${JSON.stringify(text)}`);
  return [Math.round(Number(match[1])), Math.round(Number(match[2])), Math.round(Number(match[3])), match[4] === undefined ? 255 : Math.round(Number(match[4]) * 255)];
}

function assertPngSize(file, width, height, label) {
  const bytes = readFileSync(file);
  const size = pngSize(bytes);
  if (size.width !== width || size.height !== height) {
    throw new Error(`${label} is ${size.width}x${size.height}, expected ${width}x${height}: ${file}`);
  }
  return bytes.length;
}

/** Crops RGBA pixels out of a PNG, without resampling, and encodes a new PNG. */
function cropPng(buffer, { x, y, width, height }) {
  const image = readPng(buffer);
  const left = Math.max(0, Math.round(x));
  const top = Math.max(0, Math.round(y));
  const right = Math.min(image.width, left + Math.round(width));
  const bottom = Math.min(image.height, top + Math.round(height));
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  if (cropWidth <= 0 || cropHeight <= 0) throw new Error(`empty crop ${JSON.stringify({ x, y, width, height })}`);
  const rgba = Buffer.alloc(cropWidth * cropHeight * 4);
  for (let row = 0; row < cropHeight; row += 1) {
    const from = ((top + row) * image.width + left) * 4;
    image.rgba.copy(rgba, row * cropWidth * 4, from, from + cropWidth * 4);
  }
  return { width: cropWidth, height: cropHeight, rgba, png: encodePng({ width: cropWidth, height: cropHeight, rgba }) };
}

function dataUrl(png) {
  return `data:image/png;base64,${png.toString("base64")}`;
}

// ── Main ──────────────────────────────────────────────────────────────────────────────────

const media = await readMedia();
const shotWidth = media.pixel.width;
const shotHeight = media.pixel.height;
if (media.font.width !== shotWidth || media.font.height !== shotHeight) {
  throw new Error(`the two screenshots disagree: ${shotWidth}x${shotHeight} and ${media.font.width}x${media.font.height}`);
}
if (shotHeight <= BAR_HEIGHT + 240) throw new Error(`the ${shotWidth}x${shotHeight} screenshot leaves no room for the page under a ${BAR_HEIGHT}px bar`);
const pageWidth = shotWidth - PANEL_WIDTH;
const contentHeight = shotHeight - BAR_HEIGHT;
if (pageWidth < 640) throw new Error(`the ${shotWidth}px store width leaves only ${pageWidth}px for the page`);
log(`listing media: ${shotWidth}x${shotHeight} screenshots (${pageWidth}px page + ${PANEL_WIDTH}px panel), ${media.small.width}x${media.small.height} small tile, ${media.marquee.width}x${media.marquee.height} marquee`);

await mkdir(CAPTURE, { recursive: true });
await rm(RAW, { recursive: true, force: true });
await rm(EVIDENCE, { recursive: true, force: true });
await mkdir(RAW, { recursive: true });
await mkdir(EVIDENCE, { recursive: true });
for (const entry of [media.font, media.pixel, media.small, media.marquee]) {
  await mkdir(path.dirname(entry.path), { recursive: true });
  // A failed run must not leave a previous run's media looking like this run's output.
  await rm(entry.path, { force: true });
}

const extensionPath = await buildExtension();
log(`built target: ${extensionPath}`);

const server = await startServer();
const origin = server.origin;
log(`demo and art origin: ${origin}`);

const evidence = {
  chromium: CHROMIUM,
  origin,
  demo: `${origin}/`,
  extensionPath,
  extensionId: null,
  product: null,
  userAgent: null,
  viewport: null,
  panelViewport: null,
  picks: {},
  media: {},
  requests: null,
  failures: null,
  consoleErrors: null,
  exceptions: null,
};
let browser = null;
let failure = null;

try {
  browser = await Browser.launch(extensionPath);
  evidence.product = browser.product;
  evidence.userAgent = browser.userAgent;
  evidence.extensionId = browser.extensionId;
  log(`${browser.product}; extension ${browser.extensionId}`);

  // ---------------------------------------------------------------- demo page + toolbar
  const demoUrl = `${origin}/`;
  const page = await browser.createPage(demoUrl, "demo");
  // The disposable profile starts with its own about:blank page. Close it so the demo is the
  // only tab and therefore the active tab the toolbar action and activeTab grant see.
  for (const target of await browser.targets()) {
    if (target.type === "page" && target.targetId !== page.targetId && target.url === "about:blank") {
      await browser.cdp.send("Target.closeTarget", { targetId: target.targetId }).catch(() => undefined);
    }
  }
  await browser.cdp.send("Target.activateTarget", { targetId: page.targetId }).catch(() => undefined);
  await browser.settle(page.session);
  const demoProbe = await browser.evaluate(page.session, `({
    href: location.href,
    title: document.title,
    swatch: Boolean(document.querySelector("#pixel-target")),
    note: Boolean(document.querySelector("#font-target")),
    body: document.body.innerText.slice(0, 80),
  })`);
  if (!demoProbe.swatch || !demoProbe.note || demoProbe.href !== demoUrl) {
    throw new Error(`the demo did not load: ${JSON.stringify(demoProbe)}`);
  }
  log(`demo content: ${JSON.stringify(demoProbe.title)}`);
  const fontLoaded = await browser.evaluate(page.session, `document.fonts.check('17px "Studio Mono"')`);
  if (fontLoaded !== true) throw new Error("the demo's @font-face did not load");
  const viewport = await browser.evaluate(page.session, "({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })");
  evidence.initialViewport = viewport;
  evidence.viewport = viewport;
  log(`demo loaded at ${viewport.width}x${viewport.height} @${viewport.dpr}x; Studio Mono loaded`);
  if (viewport.width < pageWidth) throw new Error(`the page viewport is ${viewport.width}px, narrower than the ${pageWidth}px screenshot`);
  if (viewport.height < contentHeight) throw new Error(`the page viewport is ${viewport.height}px, shorter than the ${contentHeight}px screenshot`);
  if (viewport.dpr !== 1) throw new Error(`devicePixelRatio is ${viewport.dpr}; the capture expects 1`);

  const tab = await waitFor(async () => {
    const tabs = (await browser.targets()).filter((entry) => entry.type === "tab");
    return tabs.find((entry) => entry.url === demoUrl || entry.url.startsWith(demoUrl)) ?? null;
  }, "the demo tab target", 10_000);
  await browser.cdp.send("Extensions.triggerAction", { id: browser.extensionId, targetId: tab.targetId });
  evidence.toolbar = { method: "Extensions.triggerAction", extensionId: browser.extensionId, tabTargetId: tab.targetId };
  log(`toolbar action triggered on tab ${tab.targetId} (Extensions.triggerAction, real activeTab grant)`);

  const panelTarget = await waitFor(async () => {
    return (await browser.targets()).find((entry) => entry.type === "page" && entry.url === `chrome-extension://${browser.extensionId}/${PANEL_URL}`) ?? null;
  }, "the real side panel page target", 25_000);
  const panel = { targetId: panelTarget.targetId, session: await browser.attach(panelTarget.targetId, "panel") };
  await browser.waitDocument(panel.session, "the side panel");
  await browser.reduceMotion(panel.session);
  await browser.settle(panel.session);
  evidence.panelTargetId = panelTarget.targetId;
  log(`real side panel target ${panelTarget.targetId} attached`);

  let lastState = null;
  const state = await waitFor(async () => {
    try {
      lastState = await browser.evaluate(panel.session, `chrome.runtime.sendMessage({ type: "rbx:get-state" })`);
      return lastState && lastState.on === true ? lastState : null;
    } catch {
      return null;
    }
  }, "rbx:get-state to report the picker on", 15_000).catch((error) => {
    throw new Error(`${error.message}; last get-state was ${JSON.stringify(lastState)}`);
  });
  if (state.surface !== "sidePanel") throw new Error(`surface is ${JSON.stringify(state.surface)}, expected sidePanel`);
  const tabsState = await browser.evaluate(panel.session, `chrome.storage.session.get("rbx:state").then((value) => value["rbx:state"] ?? null)`);
  const tabKeys = Object.keys(tabsState?.tabs ?? {});
  if (tabKeys.length !== 1) throw new Error(`rbx:state marks ${tabKeys.length} tabs on: ${JSON.stringify(tabsState)}`);
  const tabId = Number(tabKeys[0]);
  if (!Number.isInteger(tabId)) throw new Error(`rbx:state has a non-numeric tab id: ${tabKeys[0]}`);
  if (state.tabId !== tabId) throw new Error(`get-state tabId ${state.tabId} != rbx:state tab ${tabId}`);
  const badge = await browser.evaluate(panel.session, `chrome.action.getBadgeText({ tabId: ${tabId} })`);
  if (badge !== "ON") throw new Error(`badge is ${JSON.stringify(badge)}, expected "ON"`);
  evidence.state = { state, tabsState, badge, tabId };
  log(`picker on for tab ${tabId}; badge ${badge}`);

  // The side panel takes its width from the page only after it has opened; a pick during the
  // resize would be refused, so wait for the layout to stop changing.
  let lastWidth = -1;
  let stable = 0;
  await waitFor(async () => {
    const width = await browser.evaluate(page.session, "innerWidth");
    stable = width === lastWidth ? stable + 1 : 0;
    lastWidth = width;
    return stable >= 4;
  }, "the page width to settle after the side panel opened", 10_000);
  const settledViewport = await browser.evaluate(page.session, "({ width: innerWidth, height: innerHeight })");
  evidence.viewport = settledViewport;
  log(`page settled at ${settledViewport.width}x${settledViewport.height} beside the side panel`);
  if (settledViewport.width < pageWidth) throw new Error(`the settled page viewport is ${settledViewport.width}px, narrower than ${pageWidth}px`);
  if (settledViewport.height < contentHeight) throw new Error(`the settled page viewport is ${settledViewport.height}px, shorter than ${contentHeight}px`);

  // The panel is photographed at the store's panel width: the real panel document, laid out at
  // the width it is shown at in the composition.
  await browser.setViewport(panel.session, PANEL_WIDTH, contentHeight);
  await browser.evaluate(panel.session, "window.scrollTo(0, 0)");
  await browser.settle(panel.session);
  const panelViewport = await browser.evaluate(panel.session, "({ width: innerWidth, height: innerHeight })");
  evidence.panelViewport = panelViewport;
  if (panelViewport.width !== PANEL_WIDTH || panelViewport.height !== contentHeight) {
    throw new Error(`the side panel viewport is ${panelViewport.width}x${panelViewport.height}, expected ${PANEL_WIDTH}x${contentHeight}`);
  }
  log(`side panel laid out at ${panelViewport.width}x${panelViewport.height}`);
  const panelFontLoaded = await browser.evaluate(panel.session, `document.fonts.check('13px "JetBrainsMonoNL Nerd Font Mono"')`);
  const panelFaces = await browser.evaluate(panel.session, `[...document.fonts].filter((face) => face.family.includes("JetBrainsMonoNL")).map((face) => face.status)`);
  if (panelFontLoaded !== true || !panelFaces.includes("loaded")) {
    throw new Error(`the side panel's interface font did not load: check=${panelFontLoaded}, faces=${JSON.stringify(panelFaces)}`);
  }
  evidence.pageRects = await browser.evaluate(page.session, `(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height, left: rect.left, right: rect.right };
    };
    return {
      sheet: pick(".sheet"),
      masthead: pick(".masthead"),
      hero: pick(".hero"),
      plates: pick(".plates"),
      palette: pick(".palette"),
      footnote: pick(".footnote"),
    };
  })()`);
  if (evidence.pageRects.footnote && evidence.pageRects.footnote.bottom > contentHeight) {
    throw new Error(`the demo page's footnote ends at ${evidence.pageRects.footnote.bottom}, below the ${contentHeight}px capture`);
  }
  log(`page sections: ${JSON.stringify(evidence.pageRects)}`);

  await browser.evaluate(page.session, "window.scrollTo(0, 0)");

  const clipX = Math.max(0, Math.floor((settledViewport.width - pageWidth) / 2));
  const clip = { x: clipX, y: 0, width: pageWidth, height: contentHeight };
  evidence.clip = clip;
  evidence.capture = {
    width: shotWidth,
    height: shotHeight,
    barHeight: BAR_HEIGHT,
    pageWidth,
    panelWidth: PANEL_WIDTH,
    contentHeight,
  };
  log(`page capture clip ${JSON.stringify(clip)}`);

  const readLast = async () => {
    const raw = await browser.evaluate(panel.session, `chrome.storage.session.get("rbx:last").then((value) => JSON.stringify(value["rbx:last"] ?? null))`);
    return raw ? JSON.parse(raw) : null;
  };
  const readPanelRects = async () => browser.evaluate(panel.session, `(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom };
    };
    return {
      top: pick(".top"),
      status: pick("[data-panel-status]"),
      hero: pick(".hero"),
      quick: pick(".quick-answers"),
      families: pick(".families"),
      selection: pick(".selection-sample"),
      rendered: pick(".rendered-headline"),
      sample: pick(".run-sample"),
      fields: pick(".fields"),
      definitions: pick(".definitions-heading"),
    };
  })()`);
  const panelText = async () => browser.evaluate(panel.session, "document.body.innerText");
  const waitConfirmation = async (label) => waitFor(async () => {
    const confirmation = await browser.confirmation(page.session);
    return confirmation && confirmation.text ? confirmation : null;
  }, `the confirmation after ${label}`, 5000);
  /** The visible confirmation host's viewport rect, so the final picture can prove it is there. */
  const confirmationRect = () => browser.evaluate(page.session, `(() => {
    for (const host of document.querySelectorAll("[popover]")) {
      const rect = host.getBoundingClientRect();
      if (rect.width > 20 && rect.height > 10) {
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
      }
    }
    return null;
  })()`);
  const requireConfirmationInClip = (rect, label) => {
    if (!rect) throw new Error(`${label}: the confirmation has no visible rect`);
    if (rect.left < clip.x || rect.right > clip.x + pageWidth || rect.top < 0 || rect.bottom > contentHeight) {
      throw new Error(`${label}: the confirmation ${JSON.stringify(rect)} is outside the page clip ${JSON.stringify(clip)}`);
    }
  };

  // ---------------------------------------------------------------- pixel pick
  const pixelTarget = await browser.evaluate(page.session, `(() => {
    const element = document.querySelector("#pixel-target");
    const rect = element.getBoundingClientRect();
    const computed = getComputedStyle(element).backgroundColor;
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, computed };
  })()`);
  if (!pixelTarget || pixelTarget.width < 40 || pixelTarget.height < 40) throw new Error(`#pixel-target is not a real swatch: ${JSON.stringify(pixelTarget)}`);
  const pixelPoint = {
    x: Math.round(pixelTarget.x + pixelTarget.width * 0.58),
    y: Math.round(pixelTarget.y + pixelTarget.height * 0.44),
  };
  const expectedRgba = parseCssColor(pixelTarget.computed);
  const beforePixel = await readLast();
  await browser.click(page.session, pixelPoint.x, pixelPoint.y);
  const pixelResult = await waitFor(async () => {
    const last = await readLast();
    if (!last || last.kind !== "pixel" || last === beforePixel) return null;
    return last;
  }, "the pixel Result in rbx:last", 5000);
  const pixelConfirmation = await waitConfirmation("the pixel pick");
  const pixelConfirmationRect = await confirmationRect();
  requireConfirmationInClip(pixelConfirmationRect, "pixel pick");
  const pixelHex = hexOf(pixelResult.rgba);
  if (pixelConfirmation.text !== pixelHex) throw new Error(`pixel confirmation is ${JSON.stringify(pixelConfirmation.text)}, expected ${pixelHex}`);
  if (pixelConfirmation.shadow.join() !== "closed") throw new Error(`pixel confirmation shadow is ${JSON.stringify(pixelConfirmation.shadow)}, expected closed`);
  await waitFor(async () => (await panelText()).includes(pixelHex), "the side panel to show the picked hex", 5000);
  const pixelPanelHeadline = await browser.evaluate(panel.session, `document.querySelector(".hero-value")?.textContent ?? ""`);
  if (pixelPanelHeadline !== pixelHex) throw new Error(`the side panel hero shows ${JSON.stringify(pixelPanelHeadline)}, expected ${pixelHex}`);
  for (let index = 0; index < 3; index += 1) {
    if (pixelResult.rgba[index] !== expectedRgba[index]) {
      throw new Error(`picked rgba ${JSON.stringify(pixelResult.rgba)} does not match the swatch ${JSON.stringify(expectedRgba)}`);
    }
  }
  if (pixelResult.point.x !== pixelPoint.x || pixelResult.point.y !== pixelPoint.y) {
    throw new Error(`picked point ${JSON.stringify(pixelResult.point)} != click ${JSON.stringify(pixelPoint)}`);
  }
  if (pixelResult.scale !== 1 || pixelResult.device.x !== pixelPoint.x || pixelResult.device.y !== pixelPoint.y) {
    throw new Error(`picked device ${JSON.stringify(pixelResult.device)} scale ${pixelResult.scale}, expected ${pixelPoint.x},${pixelPoint.y} at 1x`);
  }
  if (pixelResult.rgba[3] !== 255) throw new Error(`picked alpha ${pixelResult.rgba[3]}, expected an opaque pixel`);
  const pixelPanelText = await panelText();
  const pixelAtCapture = await readLast();
  if (pixelAtCapture?.at !== pixelResult.at) throw new Error("rbx:last changed while the pixel panel was being captured");
  const pixelPagePng = await browser.screenshot(page.session, clip);
  const pixelPanelPng = await browser.screenshot(panel.session);
  const pixelPageSize = pngSize(pixelPagePng);
  const pixelPanelSize = pngSize(pixelPanelPng);
  if (pixelPageSize.width !== pageWidth || pixelPageSize.height !== contentHeight) throw new Error(`raw pixel page is ${pixelPageSize.width}x${pixelPageSize.height}`);
  if (pixelPanelSize.width !== PANEL_WIDTH || pixelPanelSize.height !== contentHeight) throw new Error(`raw pixel panel is ${pixelPanelSize.width}x${pixelPanelSize.height}`);
  await writeFile(path.join(RAW, "pixel-page.png"), pixelPagePng);
  await writeFile(path.join(RAW, "pixel-panel.png"), pixelPanelPng);
  evidence.picks.pixel = {
    result: pixelResult,
    expectedRgba,
    click: pixelPoint,
    confirmation: pixelConfirmation.text,
    confirmationRect: pixelConfirmationRect,
    panelHeadline: pixelPanelHeadline,
    panelText: pixelPanelText,
    panelRects: await readPanelRects(),
  };
  log(`pixel pick: ${pixelHex} at ${pixelPoint.x},${pixelPoint.y}; confirmation ${JSON.stringify(pixelConfirmation.text)}; raw captures ${pixelPageSize.width}x${pixelPageSize.height} + ${pixelPanelSize.width}x${pixelPanelSize.height}`);

  // ---------------------------------------------------------------- font pick
  const lines = await browser.evaluate(page.session, `(() => {
    const element = document.querySelector("#font-target");
    if (!element) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = [...range.getClientRects()]
      .filter((rect) => rect.width > 4 && rect.height > 4)
      .map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }));
    return { rects, text: element.textContent };
  })()`);
  if (!lines || lines.rects.length < 2) throw new Error(`#font-target did not produce selectable lines: ${JSON.stringify(lines)}`);
  const firstLine = lines.rects[0];
  const lastLine = lines.rects[lines.rects.length - 1];
  const dragFrom = { x: Math.round(firstLine.left + 4), y: Math.round(firstLine.top + firstLine.height / 2) };
  const dragTo = { x: Math.round(lastLine.right - 4), y: Math.round(lastLine.top + lastLine.height / 2) };
  await browser.drag(page.session, dragFrom, dragTo);
  await sleep(120);
  const selection = await browser.evaluate(page.session, "window.getSelection()?.toString() ?? ''");
  if (selection.trim().length < 20) throw new Error(`the drag selected only ${selection.trim().length} characters: ${JSON.stringify(selection)}`);
  if (!selection.startsWith("A rose is a rose")) throw new Error(`the drag selected the wrong text: ${JSON.stringify(selection)}`);
  // Click on the second line at the x where the shorter last line ends, so the confirmation
  // opens over the empty right side of the note instead of covering the selected words.
  const fontClickLine = lines.rects[Math.min(lines.rects.length - 1, 1)];
  const fontPoint = {
    x: Math.round(Math.max(fontClickLine.left + 6, Math.min(fontClickLine.right - 6, lastLine.right + 12))),
    y: Math.round(fontClickLine.top + fontClickLine.height / 2),
  };
  const beforeFont = await readLast();
  await browser.click(page.session, fontPoint.x, fontPoint.y);
  const fontResult = await waitFor(async () => {
    const last = await readLast();
    if (!last || last.kind !== "font" || last === beforeFont) return null;
    return last;
  }, "the font Result in rbx:last", 5000);
  const fontConfirmation = await waitConfirmation("the font pick");
  const fontConfirmationRect = await confirmationRect();
  requireConfirmationInClip(fontConfirmationRect, "font pick");
  if (fontConfirmation.shadow.join() !== "closed") throw new Error(`font confirmation shadow is ${JSON.stringify(fontConfirmation.shadow)}, expected closed`);
  const run = fontResult.report?.runs?.[0];
  if (!run) throw new Error(`font Result has no runs: ${JSON.stringify(fontResult).slice(0, 800)}`);
  const renderedFamily = run.rendered?.family ?? "";
  if (fontConfirmation.text !== renderedFamily) {
    throw new Error(`font confirmation is ${JSON.stringify(fontConfirmation.text)}, expected ${JSON.stringify(renderedFamily)}`);
  }
  if (run.rendered?.method !== "font-face") throw new Error(`rendered.method is ${JSON.stringify(run.rendered?.method)}, expected font-face`);
  const face = (run.faces ?? []).find((entry) => entry.family === renderedFamily);
  if (!face) throw new Error(`no @font-face entry for ${JSON.stringify(renderedFamily)}: ${JSON.stringify(run.faces)}`);
  if (face.status !== "loaded") throw new Error(`@font-face status is ${JSON.stringify(face.status)}, expected loaded`);
  if (fontResult.report.text !== selection) throw new Error(`the report text ${JSON.stringify(fontResult.report.text)} != the selection ${JSON.stringify(selection)}`);
  if (fontResult.report.chars !== selection.length) throw new Error(`the report measured ${fontResult.report.chars} characters, the selection has ${selection.length}`);
  if (face.src !== `url("${origin}/fonts/JetBrainsMonoNLNerdFontMono-Regular.woff2") format("woff2")`) {
    throw new Error(`the @font-face src is ${JSON.stringify(face.src)}, not the demo's local font`);
  }
  if (face.sheet !== "inline" || face.display !== "block") throw new Error(`the @font-face sheet/display is ${JSON.stringify([face.sheet, face.display])}`);
  const selectionAfter = await browser.evaluate(page.session, "window.getSelection()?.toString() ?? ''");
  if (selectionAfter !== selection) throw new Error("the selection did not survive the font click unchanged");
  await waitFor(async () => (await panelText()).includes(renderedFamily), "the side panel to show the rendered family", 5000);
  const fontPanelHeadline = await browser.evaluate(panel.session, `document.querySelector(".rendered-family")?.textContent ?? ""`);
  if (fontPanelHeadline !== renderedFamily) throw new Error(`the side panel headline shows ${JSON.stringify(fontPanelHeadline)}, expected ${JSON.stringify(renderedFamily)}`);
  const fontPanelText = await panelText();
  const fontAtCapture = await readLast();
  if (fontAtCapture?.at !== fontResult.at) throw new Error("rbx:last changed while the font panel was being captured");
  const fontPagePng = await browser.screenshot(page.session, clip);
  const fontPanelPng = await browser.screenshot(panel.session);
  const fontPageSize = pngSize(fontPagePng);
  const fontPanelSize = pngSize(fontPanelPng);
  if (fontPageSize.width !== pageWidth || fontPageSize.height !== contentHeight) throw new Error(`raw font page is ${fontPageSize.width}x${fontPageSize.height}`);
  if (fontPanelSize.width !== PANEL_WIDTH || fontPanelSize.height !== contentHeight) throw new Error(`raw font panel is ${fontPanelSize.width}x${fontPanelSize.height}`);
  await writeFile(path.join(RAW, "font-page.png"), fontPagePng);
  await writeFile(path.join(RAW, "font-panel.png"), fontPanelPng);
  evidence.picks.font = {
    result: fontResult,
    click: fontPoint,
    drag: { from: dragFrom, to: dragTo },
    selection,
    selectionAfter,
    confirmation: fontConfirmation.text,
    confirmationRect: fontConfirmationRect,
    lines: lines.rects,
    face,
    panelHeadline: fontPanelHeadline,
    panelText: fontPanelText,
    panelRects: await readPanelRects(),
  };
  log(`font pick: "${renderedFamily}" (${run.rendered.method}, ${face.status}) from ${run.chars} chars; selection survived ${selectionAfter.length} chars; confirmation ${JSON.stringify(fontConfirmation.text)}`);

  // ---------------------------------------------------------------- composition and promo
  const art = await browser.createPage("about:blank", "art");
  await browser.reduceMotion(art.session);
  const renderArt = async (name, html, width, height, file) => {
    server.art.set(name, html);
    await browser.setViewport(art.session, width, height);
    await browser.cdp.send("Page.navigate", { url: `${origin}/art/${name}` }, art.session);
    await browser.waitDocument(art.session, `art ${name}`);
    await waitFor(
      () => browser.evaluate(art.session, `document.images.length === 0 || [...document.images].every((image) => image.complete && image.naturalWidth > 0)`),
      `art ${name} images`,
      10_000,
    );
    await browser.settle(art.session);
    const artFontLoaded = await browser.evaluate(art.session, `document.fonts.check('16px "JetBrainsMonoNL Nerd Font Mono"')`);
    const artFaces = await browser.evaluate(art.session, `[...document.fonts].filter((face) => face.family.includes("JetBrainsMonoNL")).map((face) => face.status)`);
    if (artFontLoaded !== true || !artFaces.includes("loaded")) {
      throw new Error(`art ${name} did not load the interface font: check=${artFontLoaded}, faces=${JSON.stringify(artFaces)}`);
    }
    const artImages = await browser.evaluate(art.session, `[...document.images].map((image) => ({ width: image.naturalWidth, height: image.naturalHeight }))`);
    if (artImages.some((image) => image.width <= 0 || image.height <= 0)) throw new Error(`art ${name} has an undecoded image: ${JSON.stringify(artImages)}`);
    const png = await browser.screenshot(art.session);
    const size = pngSize(png);
    if (size.width !== width || size.height !== height) throw new Error(`art ${name} rendered ${size.width}x${size.height}, expected ${width}x${height}`);
    await writeFile(file, png);
    const bytes = statSync(file).size;
    log(`rendered ${path.relative(REPO, file)} (${bytes} bytes, ${size.width}x${size.height})`);
    return png;
  };

  const pixelPanel = readPng(pixelPanelPng);
  const fontPanel = readPng(fontPanelPng);
  const pixelRects = evidence.picks.pixel.panelRects;
  const fontRects = evidence.picks.font.panelRects;
  const bar = (caption) => barHtml({ width: shotWidth, height: BAR_HEIGHT, caption });
  const pixelBar = pngSize(await renderArt("bar-pixel", bar("Color of the clicked pixel · every notation"), shotWidth, BAR_HEIGHT, path.join(RAW, "bar-pixel.png")));
  const fontBar = pngSize(await renderArt("bar-font", bar("Font of the selected text · every definition"), shotWidth, BAR_HEIGHT, path.join(RAW, "bar-font.png")));
  log(`bars: ${pixelBar.width}x${pixelBar.height}, ${fontBar.width}x${fontBar.height}`);

  // The final screenshots are pixel copies: the rendered bar on top, then the untouched page
  // and side panel captures below it. No scaling, no re-encoding of the evidence.
  const composeScreenshot = async (barFile, pagePng, panelPng, outFile) => {
    const barImage = readPng(await readFile(barFile));
    const pageImage = readPng(pagePng);
    const panelImage = readPng(panelPng);
    if (barImage.width !== shotWidth || barImage.height !== BAR_HEIGHT) throw new Error(`bar is ${barImage.width}x${barImage.height}`);
    if (pageImage.width !== pageWidth || pageImage.height !== contentHeight) throw new Error(`page capture is ${pageImage.width}x${pageImage.height}`);
    if (panelImage.width !== PANEL_WIDTH || panelImage.height !== contentHeight) throw new Error(`panel capture is ${panelImage.width}x${panelImage.height}`);
    const rgba = Buffer.alloc(shotWidth * shotHeight * 4);
    const copy = (image, left, top) => {
      for (let row = 0; row < image.height; row += 1) {
        const from = row * image.width * 4;
        image.rgba.copy(rgba, ((top + row) * shotWidth + left) * 4, from, from + image.width * 4);
      }
    };
    copy(barImage, 0, 0);
    copy(pageImage, 0, BAR_HEIGHT);
    copy(panelImage, pageWidth, BAR_HEIGHT);
    const png = encodePng({ width: shotWidth, height: shotHeight, rgba });
    await writeFile(outFile, png);
    const size = pngSize(png);
    if (size.width !== shotWidth || size.height !== shotHeight) throw new Error(`composed ${outFile} is ${size.width}x${size.height}`);
    return png;
  };

  const pixelShot = await composeScreenshot(path.join(RAW, "bar-pixel.png"), pixelPagePng, pixelPanelPng, media.pixel.path);
  const fontShot = await composeScreenshot(path.join(RAW, "bar-font.png"), fontPagePng, fontPanelPng, media.font.path);
  evidence.media[media.pixel.path] = { width: shotWidth, height: shotHeight, bytes: pixelShot.length };
  evidence.media[media.font.path] = { width: shotWidth, height: shotHeight, bytes: fontShot.length };

  // The composed screenshot must still contain the picked pixel and the panel's real pixels.
  const pixelShotImage = readPng(pixelShot);
  const expectedPoint = { x: pixelResult.point.x - clip.x, y: BAR_HEIGHT + pixelResult.point.y };
  const expectedOffset = (expectedPoint.y * shotWidth + expectedPoint.x) * 4;
  for (let channel = 0; channel < 4; channel += 1) {
    if (pixelShotImage.rgba[expectedOffset + channel] !== pixelResult.rgba[channel]) {
      throw new Error(`composed screenshot pixel at ${expectedPoint.x},${expectedPoint.y} is ${pixelShotImage.rgba[expectedOffset + channel]}, expected ${pixelResult.rgba[channel]}`);
    }
  }
  const panelProbe = { x: Math.floor(PANEL_WIDTH * 0.5), y: Math.floor(contentHeight * 0.5) };
  const composedPanelOffset = ((BAR_HEIGHT + panelProbe.y) * shotWidth + pageWidth + panelProbe.x) * 4;
  const rawPanelOffset = (panelProbe.y * PANEL_WIDTH + panelProbe.x) * 4;
  if (!pixelPanel.rgba.subarray(rawPanelOffset, rawPanelOffset + 4).equals(pixelShotImage.rgba.subarray(composedPanelOffset, composedPanelOffset + 4))) {
    throw new Error("the composed screenshot's panel pixels were not copied from the real side panel capture");
  }
  log(`screenshots composed; picked pixel and panel pixels verified 1:1`);

  // Crops for the promo tiles: the real panel hero and the real font headline + sample.
  const pixelHeroRect = pixelRects.hero;
  const pixelMetaRect = pixelRects.quick;
  if (!pixelHeroRect || !pixelMetaRect) throw new Error(`pixel panel rects missing: ${JSON.stringify(pixelRects)}`);
  // Small tile: hero + the sample-point line, ending just before "Most used" so nothing is cut.
  const pixelSmallTop = Math.max(0, Math.round(pixelHeroRect.y - 10));
  const pixelSmallBottom = Math.max(pixelSmallTop + 80, Math.round(pixelMetaRect.y - 2));
  const pixelSmallCrop = cropPng(pixelPanelPng, {
    x: 0,
    y: pixelSmallTop,
    width: PANEL_WIDTH,
    height: pixelSmallBottom - pixelSmallTop,
  });
  await writeFile(path.join(RAW, "promo-pixel-small.png"), pixelSmallCrop.png);
  // Marquee: hero + the complete "Most used" block, so the card ends on a section edge.
  const pixelCropBottom = Math.min(pixelPanel.height, Math.round(pixelMetaRect.bottom + 8));
  const pixelCrop = cropPng(pixelPanelPng, {
    x: 0,
    y: pixelSmallTop,
    width: PANEL_WIDTH,
    height: pixelCropBottom - pixelSmallTop,
  });
  await writeFile(path.join(RAW, "promo-pixel-crop.png"), pixelCrop.png);
  const fontHeadRect = fontRects.rendered;
  const fontSampleRect = fontRects.sample;
  if (!fontHeadRect || !fontSampleRect) throw new Error(`font panel rects missing: ${JSON.stringify(fontRects)}`);
  const fontCropTop = Math.max(0, Math.round((fontRects.selection?.y ?? fontHeadRect.y) - 10));
  const fontCropBottom = Math.min(fontPanel.height, Math.round(fontSampleRect.bottom + 8));
  if (fontCropBottom - fontCropTop < 80) throw new Error(`the font promo crop is only ${fontCropBottom - fontCropTop}px tall`);
  const fontCrop = cropPng(fontPanelPng, {
    x: 0,
    y: fontCropTop,
    width: PANEL_WIDTH,
    height: fontCropBottom - fontCropTop,
  });
  await writeFile(path.join(RAW, "promo-font-crop.png"), fontCrop.png);
  log(`promo crops: pixel ${pixelCrop.width}x${pixelCrop.height}, small ${pixelSmallCrop.width}x${pixelSmallCrop.height}, font ${fontCrop.width}x${fontCrop.height}`);

  await renderArt("small-tile", smallTileHtml({
    width: media.small.width,
    height: media.small.height,
    pixel: { src: dataUrl(pixelSmallCrop.png), width: pixelSmallCrop.width, height: pixelSmallCrop.height },
    hex: hexOf(pixelResult.rgba),
  }), media.small.width, media.small.height, media.small.path);

  await renderArt("marquee", marqueeHtml({
    width: media.marquee.width,
    height: media.marquee.height,
    font: { src: dataUrl(fontCrop.png), width: fontCrop.width, height: fontCrop.height },
    pixel: { src: dataUrl(pixelCrop.png), width: pixelCrop.width, height: pixelCrop.height },
    hex: hexOf(pixelResult.rgba),
    family: renderedFamily,
  }), media.marquee.width, media.marquee.height, media.marquee.path);

  // ---------------------------------------------------------------- verification
  const outputs = [
    { media: media.font, label: "font screenshot" },
    { media: media.pixel, label: "pixel screenshot" },
    { media: media.small, label: "small promo tile" },
    { media: media.marquee, label: "marquee" },
  ];
  for (const { media: entry, label } of outputs) {
    const bytes = assertPngSize(entry.path, entry.width, entry.height, label);
    evidence.media[entry.path] = { width: entry.width, height: entry.height, bytes };
    log(`${path.relative(REPO, entry.path)}  ${bytes} bytes  ${entry.width}x${entry.height}`);
  }
  for (const entry of media.others) {
    const file = path.join(REPO, entry.file);
    if (!existsSync(file)) {
      log(`note: ${entry.file} is not produced by this script (${entry.kind}) and does not exist yet`);
      continue;
    }
    const size = pngSize(await readFile(file));
    log(`existing ${entry.file}: ${size.width}x${size.height} (expected ${entry.width}x${entry.height}, ${entry.kind}, ${entry.role})`);
    if (size.width !== entry.width || size.height !== entry.height) {
      log(`note: ${entry.file} does not match its listing size; a different slice owns it`);
    }
  }

  const nonLoopbackRequests = browser.requests.filter((request) => {
    const url = request.url;
    return !(url.startsWith(origin) || url.startsWith("data:") || url.startsWith("blob:") || url.startsWith(`chrome-extension://${browser.extensionId}/`) || url === "about:blank");
  });
  const pageRequests = browser.requests.filter((request) => request.label === "demo");
  const panelRequests = browser.requests.filter((request) => request.label === "panel");
  evidence.requests = browser.requests;
  evidence.failures = browser.failures;
  evidence.consoleErrors = browser.consoleErrors;
  evidence.exceptions = browser.exceptions;
  if (nonLoopbackRequests.length > 0) {
    throw new Error(`the browser requested something outside the loopback origin: ${JSON.stringify(nonLoopbackRequests.slice(0, 8))}`);
  }
  const panelExternal = panelRequests.filter((request) => !request.url.startsWith(`chrome-extension://${browser.extensionId}/`) && !request.url.startsWith("data:"));
  if (panelExternal.length > 0) throw new Error(`the side panel requested outside its own package: ${JSON.stringify(panelExternal.slice(0, 8))}`);
  if (browser.exceptions.length > 0) throw new Error(`uncaught exception in the captured pages: ${browser.exceptions[0].text}`);
  const severeConsole = browser.consoleErrors.filter((entry) => !/favicon/i.test(entry.text));
  if (severeConsole.length > 0) throw new Error(`console error in the captured pages: ${JSON.stringify(severeConsole.slice(0, 4))}`);
  if (browser.failures.length > 0) throw new Error(`a captured page failed to load a resource: ${JSON.stringify(browser.failures.slice(0, 4))}`);
  const badServerResponses = server.requests.filter((entry) => entry.status !== 200 && entry.status !== 204);
  if (badServerResponses.length > 0) throw new Error(`the loopback server answered with errors: ${JSON.stringify(badServerResponses.slice(0, 6))}`);
  log(`requests: ${browser.requests.length} total (${pageRequests.length} demo, ${panelRequests.length} panel), ${nonLoopbackRequests.length} outside loopback, ${browser.failures.length} failed; ${server.requests.length} loopback responses`);

  evidence.raw = {
    pixelPage: "raw/pixel-page.png",
    pixelPanel: "raw/pixel-panel.png",
    fontPage: "raw/font-page.png",
    fontPanel: "raw/font-panel.png",
    barPixel: "raw/bar-pixel.png",
    barFont: "raw/bar-font.png",
    promoPixel: "raw/promo-pixel-crop.png",
    promoPixelSmall: "raw/promo-pixel-small.png",
    promoFont: "raw/promo-font-crop.png",
  };
  evidence.build = extensionPath;
  evidence.server = { origin, requests: server.requests };
  await writeFile(OUTPUT_FILE, `${JSON.stringify(evidence, null, 2)}\n`);
  log(`evidence: ${OUTPUT_FILE}`);
} catch (error) {
  failure = error;
  console.error(`[capture] FAILED: ${error.stack ?? error.message}`);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch((error) => console.error(`[capture] browser close: ${error.message}`));
  server.server.closeAllConnections?.();
  await new Promise((resolveClose) => server.server.close(resolveClose));
  evidence.server = { origin, requests: server.requests };
  if (failure) {
    await writeFile(path.join(EVIDENCE, "failure.json"), `${JSON.stringify({
      error: failure.stack ?? failure.message,
      evidence,
      browserStderr: browser?.stderr.text ?? "",
    }, null, 2)}\n`).catch(() => undefined);
  }
}

if (failure) process.exit(1);
