#!/usr/bin/env node
// Zero-dependency, real-Firefox end-to-end check for the rosebutton font & color picker.
//
// What runs for real:
//   - tools/e2e/fixtures/** is served from two loopback origins by a tiny HTTP server;
//   - a scratch copy of the checkout (never the checkout itself) gets the Firefox target
//     manifest (module event page + sidebar_action) and is packed into an XPI, then installed
//     temporarily with geckodriver. In a tower worktree that has no panel yet, src/panel.*,
//     src/ui, src/assets, src/color, src/font and icons are copied over it from the enclosing
//     checkout (or RBX_PANEL_SOURCE); nothing is stubbed;
//   - the real toolbar browser-action widget is pinned to nav-bar and clicked in the chrome
//     context (`#rosebutton_rosebuttonxxt-BAP`), which is the same action.onClicked path a
//     user takes: activeTab grant, sidebar, classic picker injection, per-tab state;
//   - every page click, drag and key uses the W3C WebDriver Actions endpoint, so the events
//     the picker sees are trusted browser input;
//   - rbx:last / rbx:state are read from the extension's storage.session in the chrome context
//     (the web tab stays in front), and the State from a real `rbx:get-state` message sent by
//     the real panel page opened in a second tab;
//   - a chrome-context http-on-modify-request observer records triggeringPrincipal.addonId /
//     principal URLs to prove the extension itself makes no http(s) request, and the manifest
//     CSP (`connect-src 'none'`) is checked by a real fetch attempt from the panel page.
//
// Covered assertions:
//   DPR1 and DPR2 exact rgba / point / device / scale (DPR2 via layout.css.devPixelsPerPx);
//   150% real browser page zoom via FullZoom (asserts devicePixelRatio 1.5 and
//   visualViewport.scale 1, so pinch is never mistaken for browser zoom);
//   fixed-PNG image quadrants, hard-stop gradient endpoint/boundary pixels, same-origin iframes
//   (plain, with border and padding, rotated -> ErrorResult); the confirmation shows the
//   primary value and is never in the sampled screenshot; preselected text: declared stack,
//   rendered web-font family/method/face, generic and measured-local stacks, a failed face
//   never becoming local, and the selection surviving the click; a same-origin frame added
//   after enable picks without another grant; selections in <input>, <textarea> and a shadow
//   root; drag selects text without touching rbx:last; link clicks, selection drags and word
//   double clicks do not navigate and no page click handler runs;
//   hostile `* { all: unset !important }` + strict CSP keeps the closed-shadow confirmation;
//   a new same-origin document (Firefox ends the activeTab grant with every document) turns the
//   tab off with a reason; a terminated event page keeps the state; Esc turns the tab off and a
//   later click reports nothing; a cross-origin navigation turns the tab off with a reason.
//
// Run (needs an X server; Xvfb is fine):
//   export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
//   xvfb-run -a -s "-screen 0 2600x1900x24" node tools/e2e/picker-firefox.mjs
// (the screen must hold the 2480×1800 window the DPR2 suite uses)
//
// A second mode, RBX_FIREFOX_SURFACE=tab, builds the Firefox for Android shape of the extension
// (no sidebar_action or commands, so the surface is a normal tab) and drives that routing on
// desktop Firefox: toggles stay on the page, a pick opens or raises the panel tab, and the
// panel speaks for the tab the toolbar acted on.
//
// Optional environment:
//   FIREFOX_BIN, GECKODRIVER, RBX_FIREFOX_SCRATCH (default /fast/scratch/rosebuttonxxt-picker/firefox),
//   RBX_PANEL_SOURCE (the checkout that holds the panel)
//
// Anything this host genuinely cannot drive is printed as UNVERIFIED and the process exits
// non-zero. Nothing unobserved is ever printed as PASS.

import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { inflateSync } from "node:zlib";

const HERE = import.meta.dirname;
const WORKTREE = path.resolve(HERE, "..", "..");
const FIXTURES = path.join(HERE, "fixtures");
const SURFACE = process.env.RBX_FIREFOX_SURFACE === "tab" ? "tab" : "sidebar";
const SCRATCH = process.env.RBX_FIREFOX_SCRATCH ?? `/fast/scratch/rosebuttonxxt-picker/firefox${SURFACE === "tab" ? "-tab" : ""}`;
const DIST = path.join(SCRATCH, "extension");
const XPI = path.join(SCRATCH, "xpi", "rosebutton-firefox.xpi");
const EVIDENCE = path.join(SCRATCH, "evidence");
const TMP = path.join(SCRATCH, "tmp");
const FIREFOX = process.env.FIREFOX_BIN ?? path.join(homedir(), ".local/bin/firefox");
const GECKODRIVER = process.env.GECKODRIVER ?? path.join(homedir(), ".local/bin/geckodriver");

// The panel, the cores and the icons belong to other slices. A tower worktree of this slice
// does not have them until it is merged; they are then read from the enclosing checkout.
const PANEL_PARTS = ["src/panel.html", "src/panel.css", "src/panel.js", "src/ui", "src/assets", "src/color", "src/font", "icons"];
const PANEL_SOURCE = process.env.RBX_PANEL_SOURCE
  ? path.resolve(process.env.RBX_PANEL_SOURCE)
  : existsSync(path.join(WORKTREE, "src/panel.html")) ? WORKTREE : path.resolve(WORKTREE, "..", "..", "..");

const GECKO_ID = "rosebutton@rosebuttonxxt";
const WIDGET_ID = "rosebutton_rosebuttonxxt-browser-action";
const BUTTON_ID = "rosebutton_rosebuttonxxt-BAP";
const PANEL_PAGE = "src/panel.html";
const PICKER_SCRIPT = "src/content/picker.js";
const MSG = Object.freeze({
  PICK: "rbx:pick",
  PICKER_OFF: "rbx:picker-off",
  GET_STATE: "rbx:get-state",
  SET_ON: "rbx:set-on",
  ENABLE: "rbx:enable",
  DISABLE: "rbx:disable",
});
const KEY = Object.freeze({ LAST: "rbx:last", STATE: "rbx:state" });

// Same fixture colors the Chromium lane pins; the files are shared under tools/e2e/fixtures.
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
const FIXTURE_FONT_FAMILY = "RoseFixture Sans";
const LOCAL_FONT_FAMILY = "DejaVu Sans";
const FAILED_FONT_FAMILY = "Rose Failed Local";
const HOSTILE_CSP = "default-src 'self'; style-src 'self'; img-src 'none'; script-src 'none'; font-src 'none'; connect-src 'none'";

const results = [];
let failures = 0;
let unverifiedCount = 0;
const ONLY = (process.env.RBX_E2E_ONLY ?? "").split(",").map((name) => name.trim()).filter(Boolean);

function check(name, condition, detail = "") {
  const status = condition ? "PASS" : "FAIL";
  if (!condition) failures += 1;
  results.push({ name, status, detail });
  console.log(`${status}  ${name}${detail ? `  — ${detail}` : ""}`);
  return Boolean(condition);
}

function unverified(name, reason) {
  unverifiedCount += 1;
  results.push({ name, status: "UNVERIFIED", detail: reason });
  console.log(`UNVERIFIED  ${name}  — ${reason}`);
}

function requireCheck(name, condition, detail = "") {
  if (!check(name, condition, detail)) {
    throw new Error(`prerequisite failed: ${name}${detail ? ` (${detail})` : ""}`);
  }
}

const rgbText = (tuple) => `rgb(${tuple.join(" ")})`;
const unquote = (family) => String(family ?? "").replace(/["']/g, "");

async function until(fn, { timeout = 15_000, interval = 250, label = "condition" } = {}) {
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

// ── Minimal WebDriver client (adapted from searchxxt tools/e2e/webdriver.mjs) ─────────────

const REQUEST_TIMEOUT = 60_000;
const CLOSE_TIMEOUT = 10_000;
const GECKODRIVER_START_TIMEOUT = 20_000;
const GECKODRIVER_STOP_TIMEOUT = 5_000;
const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 960;
const EXECUTE_SCRIPT = "execute/sync";

const liveChildren = new Set();
process.once("exit", () => {
  for (const child of liveChildren) {
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
});

function requireBinary(binary, label) {
  if (binary.includes(path.sep) && !existsSync(binary)) {
    throw new Error(`${label} not found at ${binary}`);
  }
}

async function startGeckodriver({ logPath, tmpDir } = {}) {
  requireBinary(GECKODRIVER, "geckodriver");
  let log = null;
  if (logPath) {
    mkdirSync(path.dirname(path.resolve(logPath)), { recursive: true });
    writeFileSync(logPath, "");
    log = createWriteStream(logPath, { flags: "a" });
    log.on("error", () => {});
  }

  const child = spawn(GECKODRIVER, ["--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      // Firefox 138+ refuses the chrome context unless the browser process has this; the
      // browser inherits it from geckodriver. X11 is forced because xvfb-run gives us a
      // DISPLAY and a Wayland session inherited from the desktop would ignore it.
      MOZ_ENABLE_WAYLAND: "0",
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1",
      ...(tmpDir ? { TMPDIR: tmpDir } : {}),
    },
  });
  liveChildren.add(child);

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  let buffer = "";
  let settled = false;
  let startTimer = null;
  let startResolve;
  let startReject;
  const portPromise = new Promise((resolve, reject) => {
    startResolve = resolve;
    startReject = reject;
  });
  const settle = (fn, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(startTimer);
    fn(value);
  };
  const onOutput = (chunk) => {
    const text = chunk.toString();
    buffer = (buffer + text).slice(-8192);
    if (log && !log.writableEnded) log.write(text);
    const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(buffer);
    if (match && !settled) settle(startResolve, Number(match[1]));
  };
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);
  startTimer = setTimeout(() => {
    settle(startReject, new Error(`geckodriver did not report its port within ${GECKODRIVER_START_TIMEOUT}ms\n${buffer.slice(-2000)}`));
  }, GECKODRIVER_START_TIMEOUT);
  startTimer.unref();
  child.once("error", (error) => settle(startReject, error));
  child.once("exit", (code, signal) => {
    if (!settled) settle(startReject, new Error(`geckodriver exited before reporting its port (code ${code}, signal ${signal})\n${buffer.slice(-2000)}`));
  });

  let port;
  try {
    port = await portPromise;
  } catch (error) {
    liveChildren.delete(child);
    child.kill("SIGKILL");
    if (log && !log.writableEnded) log.end();
    throw error;
  }

  const finishLog = () => {
    if (log && !log.writableEnded) log.end();
  };
  let stopPromise = null;
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      liveChildren.delete(child);
      if (child.exitCode !== null || child.signalCode !== null) {
        finishLog();
        return;
      }
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => child.kill("SIGKILL"), GECKODRIVER_STOP_TIMEOUT);
      killTimer.unref();
      await exitPromise;
      clearTimeout(killTimer);
      finishLog();
    })();
    return stopPromise;
  };
  return { port, stop, pid: child.pid ?? null };
}

async function launchFirefox({ port, binary = FIREFOX, prefs = {}, logPath } = {}) {
  if (!Number.isInteger(port) || port <= 0) throw new Error(`launchFirefox needs a positive geckodriver port, got ${port}`);
  requireBinary(binary, "Firefox");
  const capabilities = {
    browserName: "firefox",
    acceptInsecureCerts: true,
    "moz:firefoxOptions": { binary, args: [], prefs: { ...prefs } },
  };
  const base = `http://127.0.0.1:${port}`;

  let session;
  try {
    session = await request(base, "POST", "/session", { capabilities: { alwaysMatch: capabilities } });
  } catch (error) {
    throw error;
  }
  const sessionId = session?.sessionId;
  if (!sessionId) throw new Error(`geckodriver returned no session id: ${JSON.stringify(session)}`);
  const returned = session.capabilities ?? {};
  const executePath = `/session/${sessionId}/${EXECUTE_SCRIPT}`;
  let context = "content";
  let closed = false;

  const send = (method, pathname, body, options) => request(base, method, pathname, body, options);
  const setContext = async (next) => {
    await send("POST", `/session/${sessionId}/moz/context`, { context: next });
    context = next;
  };
  const ensureContent = async () => {
    if (context !== "content") await setContext("content");
  };

  try {
    await send("POST", `/session/${sessionId}/window/rect`, { width: WINDOW_WIDTH, height: WINDOW_HEIGHT });
  } catch (error) {
    await send("DELETE", `/session/${sessionId}`).catch(() => {});
    throw error;
  }

  const driver = {
    sessionId,
    port,
    version: returned.browserVersion ?? null,
    profilePath: returned["moz:profile"] ?? "",

    async setWindowSize(width, height) {
      return send("POST", `/session/${sessionId}/window/rect`, { width, height });
    },

    async installAddon(xpiPath) {
      return send("POST", `/session/${sessionId}/moz/addon/install`, { path: path.resolve(xpiPath), temporary: true });
    },

    async get(url) {
      await send("POST", `/session/${sessionId}/url`, { url });
    },

    async execute(script, args = []) {
      await ensureContent();
      return send("POST", executePath, { script, args });
    },

    async executeChrome(script, args = []) {
      await setContext("chrome");
      try {
        return await send("POST", executePath, { script, args });
      } finally {
        await setContext("content").catch(() => {});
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
      if (typeof encoded !== "string" || !encoded) throw new Error("WebDriver returned no screenshot");
      return Buffer.from(encoded, "base64");
    },

    currentWindowHandle: () => send("GET", `/session/${sessionId}/window`),

    windowHandles: () => send("GET", `/session/${sessionId}/window/handles`),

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

  if (logPath) {
    mkdirSync(path.dirname(path.resolve(logPath)), { recursive: true });
    writeFileSync(
      logPath,
      JSON.stringify(
        {
          request: { ...capabilities, "moz:firefoxOptions": { ...capabilities["moz:firefoxOptions"], prefs: capabilities["moz:firefoxOptions"].prefs } },
          sessionId,
          profilePath: returned["moz:profile"] ?? "",
          captured: { browserVersion: returned.browserVersion, platformName: returned.platformName, geckodriverVersion: returned["moz:geckodriverVersion"] },
        },
        null,
        2,
      ),
    );
  }

  return driver;
}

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
    const error = new Error(`WebDriver ${method} ${pathname} failed: ${cause?.message ?? cause}`);
    error.cause = cause;
    throw error;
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
    error.status = response.status;
    throw error;
  }
  return value;
}

// ── Fixture PNG self-check ────────────────────────────────────────────────────────────────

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

function verifyFixturePng() {
  const image = decodePng(readFileSync(path.join(FIXTURES, "quad.png")));
  check("fixture quad.png is 200×200", image.width === 200 && image.height === 200, `${image.width}×${image.height}`);
  for (const [x, y, color, label] of [
    [50, 50, QUAD.tl, "top-left"],
    [150, 50, QUAD.tr, "top-right"],
    [50, 150, QUAD.bl, "bottom-left"],
    [150, 150, QUAD.br, "bottom-right"],
  ]) {
    const actual = image.at(x, y);
    check(`fixture quad.png ${label} is ${rgbText(color)}`, actual.join(",") === color.join(","), rgbText(actual));
  }
}

// ── Scratch extension and XPI ─────────────────────────────────────────────────────────────

function assembleExtension() {
  for (const file of ["pixel.html", "image.html", "gradient.html", "frames.html", "inner.html", "text.html", "fields.html", "drag.html", "link.html", "navigated.html", "hostile.html", "hostile.css", "quad.png", "rose-fixture-sans.woff2"]) {
    if (!existsSync(path.join(FIXTURES, file))) throw new Error(`missing fixture tools/e2e/fixtures/${file}`);
  }
  for (const file of ["src/background.js", "src/lib/messages.js", "src/lib/browser-api.js", "src/lib/pixel.js", PICKER_SCRIPT]) {
    if (!existsSync(path.join(WORKTREE, file))) throw new Error(`missing ${file}; the picker slice must land before this E2E can run`);
  }

  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  cpSync(path.join(WORKTREE, "src"), path.join(DIST, "src"), { recursive: true });
  if (existsSync(path.join(WORKTREE, "icons"))) cpSync(path.join(WORKTREE, "icons"), path.join(DIST, "icons"), { recursive: true });
  const overlaid = [];
  if (PANEL_SOURCE !== WORKTREE) {
    for (const part of PANEL_PARTS) {
      if (!existsSync(path.join(PANEL_SOURCE, part))) continue;
      cpSync(path.join(PANEL_SOURCE, part), path.join(DIST, part), { recursive: true });
      overlaid.push(part);
    }
  }
  if (!existsSync(path.join(DIST, PANEL_PAGE))) throw new Error(`the panel page ${PANEL_PAGE} is neither in this checkout nor in ${PANEL_SOURCE}`);

  const base = JSON.parse(readFileSync(path.join(WORKTREE, "manifest.json"), "utf8"));
  const manifest = {
    ...base,
    permissions: (base.permissions ?? []).filter((permission) => permission !== "sidePanel"),
    background: { scripts: ["src/background.js"], type: "module" },
    action: { ...(base.action ?? {}) },
    sidebar_action: {
      default_panel: PANEL_PAGE,
      default_title: base.action?.default_title ?? base.name,
      open_at_install: false,
    },
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
    },
  };
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;

  const iconPaths = new Set([
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
    ...Object.values(manifest.sidebar_action.default_icon ?? {}),
  ]);
  const missingIcons = [];
  for (const iconPath of iconPaths) {
    if (typeof iconPath !== "string" || iconPath.length === 0) continue;
    if (!existsSync(path.join(DIST, iconPath))) missingIcons.push(iconPath);
  }
  const icon16 = manifest.icons?.["16"];
  const icon32 = manifest.icons?.["32"];
  const icon48 = manifest.icons?.["48"];
  if (missingIcons.length > 0 || !icon16 || !icon32 || !icon48) {
    delete manifest.icons;
    if (manifest.action) delete manifest.action.default_icon;
    delete manifest.sidebar_action.default_icon;
  } else {
    manifest.sidebar_action.default_icon = { 16: icon16, 32: icon32, 48: icon48 };
  }
  // Firefox for Android has no sidebar or commands API.
  if (SURFACE === "tab") {
    delete manifest.sidebar_action;
    delete manifest.commands;
    manifest.browser_specific_settings.gecko_android = { strict_min_version: "142.0" };
  }
  writeFileSync(path.join(DIST, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  rmSync(XPI, { force: true });
  mkdirSync(path.dirname(XPI), { recursive: true });
  execFileSync("zip", ["-qr", XPI, "."], { cwd: DIST, stdio: "ignore" });
  check("the scratch XPI exists", existsSync(XPI), XPI);
  check(
    "the scratch manifest uses a module event page and a sidebar, not a service worker or side panel",
    manifest.background.scripts?.[0] === "src/background.js" && !("service_worker" in manifest.background) && Boolean(manifest.sidebar_action) === (SURFACE === "sidebar") && !("side_panel" in manifest),
    JSON.stringify({ background: manifest.background, sidebar_action: manifest.sidebar_action }),
  );
  check(
    "the scratch manifest carries the gecko id, min 140 and data_collection_permissions none",
    manifest.browser_specific_settings.gecko.id === GECKO_ID &&
      manifest.browser_specific_settings.gecko.strict_min_version === "140.0" &&
      manifest.browser_specific_settings.gecko.data_collection_permissions.required.includes("none"),
    JSON.stringify(manifest.browser_specific_settings.gecko),
  );
  check(
    "the scratch manifest keeps CSP connect-src 'none' and drops sidePanel",
    /connect-src\s+'none'/.test(manifest.content_security_policy?.extension_pages ?? "") && !manifest.permissions.includes("sidePanel"),
    manifest.content_security_policy?.extension_pages ?? "",
  );
  return { manifest, missingIcons, overlaid };
}

// ── Loopback fixture servers ──────────────────────────────────────────────────────────────

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

function startFixtureServer() {
  const requests = [];
  const server = createServer((request, response) => {
    const started = Date.now();
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    const record = (status, bytes) =>
      requests.push({
        method: request.method,
        path: pathname,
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
    if (pathname === "/favicon.ico") {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      record(204, 0);
      return;
    }
    const file = path.resolve(FIXTURES, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (!file.startsWith(`${FIXTURES}${path.sep}`)) {
      response.writeHead(403);
      response.end("forbidden");
      record(403, 0);
      return;
    }
    let body;
    try {
      body = readFileSync(file);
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
    if (pathname.endsWith(".woff2")) headers["Access-Control-Allow-Origin"] = "*";
    if (pathname === "/hostile.html") headers["Content-Security-Policy"] = HOSTILE_CSP;
    response.writeHead(200, headers);
    response.end(body);
    record(200, body.length);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve({ server, requests, port: server.address().port });
    });
  });
}

async function closeServer(entry) {
  entry.server.closeAllConnections?.();
  await new Promise((resolve) => entry.server.close(resolve));
}

// ── Network observer script run in the chrome context ──────────────────────────────────────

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
          const record = { uri, addonId: null, principalURI: null, isExtension: false, isSystem: false };
          try {
            const principal = channel.loadInfo && channel.loadInfo.triggeringPrincipal;
            if (principal) {
              try { record.addonId = principal.addonId || null; } catch (e) {}
              try { record.principalURI = principal.URI ? principal.URI.spec : null; } catch (e) {}
              try { record.isExtension = principal.schemeIs("moz-extension") || principal.isAddonOrExpandedAddonPrincipal === true; } catch (e) {}
              try { record.isSystem = principal.isSystemPrincipal === true; } catch (e) {}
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

// ── Main ──────────────────────────────────────────────────────────────────────────────────

const startedAt = Date.now();
let driver = null;
let gecko = null;
let panelHandle = null;
let webHandle = null;
let webTabId = null;
let extBase = null;
let extensionInfo = null;
let networkRequests = [];
let networkCollected = false;
let fatal = null;
let userAgent = null;
let firefoxVersion = null;
const servers = [];

mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(TMP, { recursive: true });

const originA = { url: null };
const originB = { url: null };

async function collectNetwork() {
  if (networkCollected) return networkRequests;
  networkCollected = true;
  if (!driver) return networkRequests;
  try {
    const value = await driver.executeChrome("return window.__rbxStopNet ? window.__rbxStopNet() : []");
    networkRequests = Array.isArray(value) ? value : [];
  } catch (error) {
    console.error(`network observer collection failed: ${error.message}`);
  }
  return networkRequests;
}

try {
  // ── fixture servers first: the panel stub needs a loopback URL for its CSP probe ────────
  const serverA = await startFixtureServer();
  const serverB = await startFixtureServer();
  servers.push(serverA, serverB);
  originA.url = `http://127.0.0.1:${serverA.port}`;
  originB.url = `http://127.0.0.1:${serverB.port}`;
  console.log(`fixtures: origin A ${originA.url}; origin B ${originB.url}`);
  const assembled = assembleExtension();
  if (assembled.overlaid.length > 0) console.log(`scratch extension: ${assembled.overlaid.join(", ")} copied from ${PANEL_SOURCE}`);
  verifyFixturePng();
  if (assembled.missingIcons.length > 0) {
    console.log(`scratch manifest: icon maps removed because the worktree has no ${assembled.missingIcons.join(", ")} (scratch only)`);
  }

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
  };

  gecko = await startGeckodriver({ logPath: path.join(EVIDENCE, "geckodriver.log"), tmpDir: TMP });
  driver = await launchFirefox({
    port: gecko.port,
    binary: FIREFOX,
    prefs,
    logPath: path.join(EVIDENCE, "firefox-session.log"),
  });
  check("a real Firefox is being driven", Boolean(driver.version), String(driver.version));
  userAgent = await driver.execute("return navigator.userAgent");
  firefoxVersion = driver.version;
  console.log(`firefox: ${userAgent}`);

  const observerCount = await driver.executeChrome(NETWORK_OBSERVER);
  check("the chrome http-on-modify-request observer is installed", typeof observerCount === "number", `existing http(s) records: ${observerCount}`);

  webHandle = await driver.currentWindowHandle();
  await driver.get(`${originA.url}/pixel.html`);
  if (SURFACE === "sidebar") {
    panelHandle = await driver.newTab(`${originA.url}/pixel.html`);
    await driver.switchToWindow(webHandle);
  }

  const addonId = await driver.installAddon(XPI);
  check("the temporary Firefox add-on installs with the gecko id", addonId === GECKO_ID, String(addonId));

  extensionInfo = await until(
    () =>
      driver.executeChrome(`
        const policy = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)});
        if (!policy || !policy.active) return null;
        const widgetId = policy.id.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
        const m = policy.extension && policy.extension.manifest ? policy.extension.manifest : {};
        return {
          found: true,
          active: policy.active === true,
          id: policy.id,
          uuid: policy.mozExtensionHostname,
          widgetId,
          background: m.background || null,
          sidebar: m.sidebar_action || null,
          sidePanel: m.side_panel || null,
          minChrome: m.minimum_chrome_version || null,
          permissions: m.permissions || [],
          gecko: (m.browser_specific_settings && m.browser_specific_settings.gecko) || null,
          csp: m.content_security_policy || null,
        };
      `),
    { label: "the installed extension policy to become active" },
  );

  extBase = `moz-extension://${extensionInfo.uuid}`;
  const panelUrl = `${extBase}/${PANEL_PAGE}`;
  console.log(`extension ${extensionInfo.id} at ${extBase}; widget ${extensionInfo.widgetId}`);

  check("WebExtensionPolicy reports the installed gecko id", extensionInfo.id === GECKO_ID, extensionInfo.id);
  check("the Firefox target has the expected toolbar widget id", extensionInfo.widgetId === WIDGET_ID, extensionInfo.widgetId);
  check(
    "the installed manifest uses background.scripts (event page), not a service worker",
    Array.isArray(extensionInfo.background?.scripts) && extensionInfo.background.scripts.some((url) => String(url).endsWith("/src/background.js")) && !extensionInfo.background?.service_worker,
    JSON.stringify(extensionInfo.background),
  );
  check(
    "the installed manifest has sidebar_action.default_panel and no side_panel",
    (SURFACE === "tab" ? !extensionInfo.sidebar : String(extensionInfo.sidebar?.default_panel ?? "").endsWith(`/${PANEL_PAGE}`)) && !extensionInfo.sidePanel,
    JSON.stringify(extensionInfo.sidebar),
  );
  check(
    "the installed manifest drops minimum_chrome_version and sidePanel",
    extensionInfo.minChrome === null && !extensionInfo.permissions.includes("sidePanel"),
    JSON.stringify({ minChrome: extensionInfo.minChrome, permissions: extensionInfo.permissions }),
  );
  check(
    "the installed manifest declares gecko id, min 140 and data_collection_permissions none",
    extensionInfo.gecko?.id === GECKO_ID &&
      extensionInfo.gecko?.strict_min_version === "140.0" &&
      extensionInfo.gecko?.data_collection_permissions?.required?.includes("none"),
    JSON.stringify(extensionInfo.gecko),
  );
  {
    const csp = typeof extensionInfo.csp === "string" ? extensionInfo.csp : extensionInfo.csp?.extension_pages ?? "";
    check("the installed Firefox manifest carries CSP connect-src 'none'", /connect-src\s+'none'/.test(csp), csp);
  }

  // ── the real panel page in a second tab: it sends the real rbx:get-state ────────────────
  // (with the tab surface the extension opens that tab itself)
  if (SURFACE === "sidebar") {
    await driver.switchToWindow(panelHandle);
    await driver.get(panelUrl);
    await until(() => driver.execute("return document.readyState === 'complete' && typeof (window.wrappedJSObject || window).browser === 'object'"), { label: "the panel page to load in a tab" });
    await driver.switchToWindow(webHandle);
  }

  async function setOn(on) {
    return inPanel(`return (window.wrappedJSObject || window).browser.runtime.sendMessage({ type: ${JSON.stringify(MSG.SET_ON)}, on: ${on === true} }).then(function (state) { return JSON.parse(JSON.stringify(state)); })`);
  }

  /** storage.session, read in the chrome context: the web tab stays in front meanwhile. */
  async function readStore() {
    const stored = (await driver.executeChrome(`
      const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
      const extension = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)}).extension;
      return Promise.resolve(extensionStorageSession.get(extension, [${JSON.stringify(KEY.LAST)}, ${JSON.stringify(KEY.STATE)}])).then(function (stored) {
        // Values are kept as structured-clone holders; keepData leaves the stored data in place.
        const plain = {};
        for (const key of Object.keys(stored || {})) {
          const value = stored[key];
          plain[key] = value && typeof value.deserialize === "function" ? value.deserialize(globalThis, true) : value;
        }
        return JSON.parse(JSON.stringify(plain));
      });
    `)) ?? {};
    return { last: stored[KEY.LAST] ?? null, tabsState: stored[KEY.STATE] ?? null };
  }

  async function inPanel(script) {
    await driver.switchToWindow(panelHandle);
    try {
      return await driver.execute(script);
    } finally {
      await driver.switchToWindow(webHandle);
    }
  }

  /** The State the background gives the panel page: a real rbx:get-state message. */
  async function getState() {
    return inPanel(`return (window.wrappedJSObject || window).browser.runtime.sendMessage({ type: ${JSON.stringify(MSG.GET_STATE)} }).then(function (state) { return JSON.parse(JSON.stringify(state)); })`);
  }

  async function snapshot() {
    const state = await getState();
    return { ...(await readStore()), state };
  }

  async function waitState(predicate, label, timeout = 15_000) {
    return until(
      async () => {
        const current = await snapshot();
        return predicate(current) ? current : null;
      },
      { timeout, interval: 250, label },
    );
  }

  async function clickToolbar() {
    await driver.switchToWindow(webHandle);
    const clicked = await driver.executeChrome(`
      let button = document.getElementById(${JSON.stringify(BUTTON_ID)});
      if (!button) {
        const widget = CustomizableUI.getWidget(${JSON.stringify(WIDGET_ID)})?.forWindow(window);
        button = (widget && widget.node && widget.node.querySelector(".unified-extensions-item-action-button"))
          || (widget && widget.node && widget.node.querySelector("toolbarbutton"))
          || null;
      }
      if (!button) {
        return { clicked: false, node: Boolean(document.getElementById(${JSON.stringify(WIDGET_ID)})), placement: CustomizableUI.getPlacementOfWidget(${JSON.stringify(WIDGET_ID)}) };
      }
      button.click();
      return { clicked: true, tag: button.localName, id: button.id, placement: CustomizableUI.getPlacementOfWidget(${JSON.stringify(WIDGET_ID)}) };
    `);
    if (clicked?.clicked !== true) throw new Error(`the toolbar browser-action button could not be clicked: ${JSON.stringify(clicked)}`);
    return clicked;
  }

  let firstToggle = true;
  async function restartPicker() {
    const current = await snapshot();
    if (current?.state?.on === true) {
      await clickToolbar();
      await waitState((value) => value.state?.on === false, "the picker to turn off before restart");
    }
    await clickToolbar();
    // The reply is queued behind the toggle, so rbx:enable has reached every frame by now.
    const on = await waitState((value) => value.state?.on === true, "the picker to turn on");
    if (webTabId === null) {
      const keys = Object.keys(on.tabsState?.tabs ?? {});
      webTabId = keys.length === 1 ? Number(keys[0]) : null;
    }
    if (firstToggle) {
      firstToggle = false;
      check("the real toolbar button turned the picker on", on.state.on === true, JSON.stringify(on.state));
      check("the on state names the sidebar surface and has no reason", on.state.surface === "sidebar" && !("reason" in on.state), JSON.stringify(on.state));
      check("the on state belongs to the web tab that rbx:state marks on", Number.isInteger(webTabId) && on.state.tabId === webTabId, JSON.stringify({ state: on.state, tabsState: on.tabsState }));
      const sidebar = await driver.executeChrome(`
        const id = ${JSON.stringify(WIDGET_ID.replace(/-browser-action$/, "-sidebar-action"))};
        return { open: SidebarController.isOpen, command: SidebarController.currentID, expected: id };
      `);
      check("the toolbar click opened the extension's sidebar inside the user gesture", sidebar?.open === true && sidebar.command === sidebar.expected, JSON.stringify(sidebar));
      const apiBadge = await inPanel(`return (window.wrappedJSObject || window).browser.action.getBadgeText({ tabId: ${webTabId} })`);
      check("the tab's badge text is ON", apiBadge === "ON", JSON.stringify(apiBadge));
      // The toolbar button itself is repainted a moment after the tab comes back to the front.
      const buttonBadge = await until(
        async () => (await driver.executeChrome(`const button = document.getElementById(${JSON.stringify(BUTTON_ID)}); return button ? (button.getAttribute("badge") || "") : null;`)) === "ON" ? "shown" : null,
        { timeout: 3_000, interval: 100, label: "the toolbar button to show its badge" },
      ).catch((error) => error.message);
      check("the toolbar button shows the ON badge", buttonBadge === "shown", String(buttonBadge));
    } else if (on.state.tabId !== webTabId || on.tabsState?.tabs?.[String(webTabId)] !== true) {
      check("the picker turned on for the web tab", false, JSON.stringify({ state: on.state, tabsState: on.tabsState }));
    }
  }

  async function navigate(url) {
    await driver.switchToWindow(webHandle);
    await driver.get(url);
    await until(() => driver.execute("return document.readyState === 'complete'"), { label: `page load ${url}` });
    await driver.execute("return document.fonts.ready.then(function () { return true; })").catch(() => undefined);
    await sleep(120);
  }

  async function installPageHelpers() {
    await driver.execute(`
      window.__rbxE2E = window.__rbxE2E || {};
      window.__rbxE2E.pageClicks = 0;
      for (const type of ["click", "dblclick"]) document.addEventListener(type, function () { window.__rbxE2E.pageClicks += 1; }, false);
      return true;
    `);
  }

  async function pageClicks() {
    return driver.execute("return window.__rbxE2E ? window.__rbxE2E.pageClicks : null");
  }

  async function pageRect(selector) {
    return driver.execute(`
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
    `);
  }

  async function selectParagraph(selector) {
    return driver.execute(`
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const rect = element.getBoundingClientRect();
      return { text: selection.toString(), x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    `);
  }

  async function selectionText() {
    return driver.execute("return window.getSelection() ? window.getSelection().toString() : ''");
  }

  function clickActions(x, y, count = 1) {
    const actions = [{ type: "pointerMove", duration: 0, origin: "viewport", x: Math.round(x), y: Math.round(y) }];
    for (let index = 0; index < count; index += 1) {
      actions.push({ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 });
      if (index + 1 < count) actions.push({ type: "pause", duration: 80 });
    }
    return [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }];
  }

  async function pointerClick(x, y, count = 1) {
    await driver.performActions(clickActions(x, y, count));
    await driver.releaseActions().catch(() => undefined);
  }

  async function pointerDrag(from, to, steps = 14) {
    const actions = [
      { type: "pointerMove", duration: 0, origin: "viewport", x: Math.round(from.x), y: Math.round(from.y) },
      { type: "pointerDown", button: 0 },
    ];
    for (let index = 1; index <= steps; index += 1) {
      actions.push({
        type: "pointerMove",
        duration: 16,
        origin: "viewport",
        x: Math.round(from.x + ((to.x - from.x) * index) / steps),
        y: Math.round(from.y + ((to.y - from.y) * index) / steps),
      });
    }
    actions.push({ type: "pointerUp", button: 0 });
    await driver.performActions([{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }]);
    await driver.releaseActions().catch(() => undefined);
  }

  async function pressEscape() {
    await driver.performActions([
      { type: "key", id: "keyboard", actions: [{ type: "keyDown", value: "\uE00C" }, { type: "keyUp", value: "\uE00C" }] },
    ]);
    await driver.releaseActions().catch(() => undefined);
  }

  /** One click, never a retry; the report is the rbx:last written after it (a newer `at`). */
  async function pick(x, y, { label = "pick", count = 1 } = {}) {
    const previous = (await readStore()).last?.at ?? 0;
    await pointerClick(x, y, count);
    return until(
      async () => {
        const { last } = await readStore();
        return last && last.at > previous ? last : null;
      },
      { timeout: 8_000, interval: 120, label: `${label} at (${x}, ${y}) to write rbx:last` },
    );
  }

  /** Runs `action` and proves no report was written during it or shortly after. */
  async function reportsNothing(action, wait = 800) {
    const before = (await readStore()).last;
    await action();
    await sleep(wait);
    const after = (await readStore()).last;
    return { quiet: JSON.stringify(after) === JSON.stringify(before), after };
  }

  /** The confirmation, read by a privileged frame script: the page cannot see into its closed
   *  shadow root. Null when there is none. */
  const CONFIRMATION_FRAME_SCRIPT = `(${function (name) {
    function find(doc) {
      for (const host of doc.querySelectorAll("[popover]")) {
        const root = host.openOrClosedShadowRoot;
        if (!root) continue;
        const rect = host.getBoundingClientRect();
        return {
          text: root.textContent,
          mode: root.mode,
          lightText: host.textContent,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          display: doc.defaultView.getComputedStyle(host).display,
          fontFamily: doc.defaultView.getComputedStyle(host).fontFamily,
        };
      }
      for (const frame of doc.querySelectorAll("iframe")) {
        let found = null;
        try {
          found = frame.contentDocument ? find(frame.contentDocument) : null;
        } catch (error) {
          found = null;
        }
        if (found) return found;
      }
      return null;
    }
    sendAsyncMessage(name, find(content.document));
  }.toString()})`;

  async function confirmation() {
    await driver.switchToWindow(webHandle);
    return driver.executeChrome(`
      const source = arguments[0];
      const name = "rbx-e2e:confirmation:" + Date.now() + ":" + Math.random();
      const mm = gBrowser.selectedBrowser.messageManager;
      return new Promise(function (resolve) {
        mm.addMessageListener(name, function listener(message) {
          mm.removeMessageListener(name, listener);
          resolve(message.data);
        });
        mm.loadFrameScript("data:," + encodeURIComponent(source + "(" + JSON.stringify(name) + ");"), false);
      });
    `, [CONFIRMATION_FRAME_SCRIPT]);
  }

  async function waitConfirmation(label) {
    return until(async () => {
      const found = await confirmation();
      return found && found.text ? found : null;
    }, { timeout: 5_000, interval: 100, label: `the confirmation after ${label}` });
  }

  async function samplePixel(label, x, y, expectedRgba, scale) {
    try {
      const result = await pick(x, y, { label });
      expectPixel(result, expectedRgba, { x, y }, scale, label);
      return result;
    } catch (error) {
      check(`${label}: a pixel pick was reported`, false, error.message);
      return null;
    }
  }

  function expectPixel(result, expectedRgba, point, scale, label) {
    if (!check(`${label}: rbx:last is a pixel result`, result?.kind === "pixel", result ? `${result.kind}${result.message ? ` — ${result.message}` : ""}` : "no result")) return;
    const actual = result.rgba;
    check(
      `${label}: rgba is ${rgbText(expectedRgba)}`,
      Array.isArray(actual) && actual.length === 4 && actual.slice(0, 3).join(",") === expectedRgba.join(",") && actual[3] === 255,
      JSON.stringify(actual),
    );
    // WebDriver puts the pointer on a whole device pixel: the nearest one to the requested
    // CSS point. That pixel, and its CSS position, is what the picker must report.
    const device = { x: Math.round(point.x * scale), y: Math.round(point.y * scale) };
    check(
      `${label}: point is (${device.x / scale}, ${device.y / scale})`,
      result.point && Math.abs(result.point.x - device.x / scale) <= 0.001 && Math.abs(result.point.y - device.y / scale) <= 0.001,
      JSON.stringify(result.point),
    );
    check(
      `${label}: device pixel is (${device.x}, ${device.y})`,
      result.device && result.device.x === device.x && result.device.y === device.y,
      JSON.stringify(result.device),
    );
    check(`${label}: scale is ${scale}`, Math.abs(result.scale - scale) < 1e-6, String(result.scale));
    check(`${label}: at is an epoch timestamp`, typeof result.at === "number" && result.at > 0, String(result.at));
  }

  async function pickFont(selector) {
    await driver.execute("window.__rbxE2E.pageClicks = 0");
    const selected = await selectParagraph(selector);
    requireCheck(`${selector}: text could be preselected`, Boolean(selected) && selected.text.trim().length > 0, JSON.stringify(selected));
    const result = await pick(selected.x, selected.y, { label: `font pick ${selector}` });
    const after = await selectionText();
    check(`${selector}: the selection survived the click`, after === selected.text, `${JSON.stringify(after)} != ${JSON.stringify(selected.text)}`);
    check(`${selector}: the page click handler did not run`, (await pageClicks()) === 0, String(await pageClicks()));
    if (!check(`${selector}: rbx:last is a font result`, result?.kind === "font", result ? `${result.kind}${result.message ? ` — ${result.message}` : ""}` : "no result")) return null;
    return { result, selected, report: result.report };
  }

  function assertFontReport(selector, picked) {
    if (!picked) return null;
    const { report, selected, result } = picked;
    check(`${selector}: report.text is the selected text`, report?.text === selected.text, JSON.stringify(report?.text));
    check(`${selector}: report.chars is ${selected.text.length}`, report?.chars === selected.text.length, String(report?.chars));
    check(`${selector}: report has one run`, Array.isArray(report?.runs) && report.runs.length === 1, JSON.stringify(report?.runs?.[0] ?? null));
    check(`${selector}: the run names its element`, report?.runs?.[0]?.element?.description === `p${selector}`, JSON.stringify(report?.runs?.[0]?.element));
    check(`${selector}: result.at is an epoch timestamp`, typeof result.at === "number" && result.at > 0, String(result.at));
    return report?.runs?.[0] ?? null;
  }

  async function framesReady() {
    await until(() => driver.execute("return Array.from(document.querySelectorAll('iframe')).every(function (frame) { return frame.contentDocument && frame.contentDocument.readyState === 'complete'; })"), { label: "the same-origin iframes to load" });
  }

  async function pixelSuite(label, scale, { full = false } = {}) {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    await restartPicker();
    await samplePixel(`${label} pixel block centre`, 180, 180, RP, scale);
    if (full) {
      const shown = await waitConfirmation("the block pick").catch((error) => ({ error: error.message }));
      check(`${label}: the confirmation shows the hex in one closed shadow root`, shown?.text === "#663399" && shown.mode === "closed" && shown.lightText === "", JSON.stringify(shown));
      check(`${label}: the confirmation sits 12 px right of and below the click`, Math.abs((shown?.left ?? -99) - 192) <= 1 && Math.abs((shown?.top ?? -99) - 192) <= 1, JSON.stringify(shown));
      check(`${label}: the confirmation names only the generic monospace font`, shown?.fontFamily === "monospace", JSON.stringify(shown?.fontFamily));
      const panelText = await until(async () => {
        const text = await inPanel("return document.body.innerText");
        return /#663399/i.test(text) ? text : null;
      }, { timeout: 5_000, label: "the real panel page to show #663399" }).catch(() => null);
      check(`${label}: the real panel page shows the picked hex`, Boolean(panelText));
    }
    await samplePixel(`${label} pixel page background`, 90, 180, PAGE_BG, scale);
    await samplePixel(`${label} first block column`, 100, 180, RP, scale);
    await samplePixel(`${label} last background column`, 99, 180, PAGE_BG, scale);

    await navigate(`${originA.url}/image.html`);
    await installPageHelpers();
    await restartPicker();
    await samplePixel(`${label} image top-left`, 150, 150, QUAD.tl, scale);
    await samplePixel(`${label} image top-right`, 250, 150, QUAD.tr, scale);
    await samplePixel(`${label} image bottom-left`, 150, 250, QUAD.bl, scale);
    await samplePixel(`${label} image bottom-right`, 250, 250, QUAD.br, scale);

    await navigate(`${originA.url}/gradient.html`);
    await installPageHelpers();
    await restartPicker();
    await samplePixel(`${label} gradient left endpoint`, 41, 80, RED, scale);
    await samplePixel(`${label} gradient before the hard stop`, 99, 80, RED, scale);
    await samplePixel(`${label} gradient first pixel after the hard stop`, 100, 80, BLUE, scale);
    await samplePixel(`${label} gradient right endpoint`, 159, 80, BLUE, scale);

    await navigate(`${originA.url}/frames.html`);
    await framesReady();
    await installPageHelpers();
    await restartPicker();
    await samplePixel(`${label} same-origin iframe`, 110, 390, INNER_BLOCK, scale);
    // #framed: left 320 + border 7 + padding 5 + inner block at 50 = 382; top 20 + 12 + 50 = 82.
    await samplePixel(`${label} iframe with border and padding: first block pixel`, 382, 82, INNER_BLOCK, scale);
    await samplePixel(`${label} iframe with border and padding: last background pixel`, 381, 81, INNER_BG, scale);
    try {
      const rotated = await pick(140, 120, { label: `${label} rotated iframe` });
      check(`${label} rotated iframe: an ErrorResult, never a guessed pixel`, rotated.kind === "error" && rotated.tool === "pixel" && /rotated|skewed/i.test(rotated.message), JSON.stringify(rotated).slice(0, 300));
    } catch (error) {
      check(`${label} rotated iframe: a click was reported`, false, error.message);
    }
    if (full) {
      await driver.execute(`
        const frame = document.createElement("iframe");
        frame.id = "late";
        frame.title = "same-origin frame added after enable";
        frame.src = "/inner.html";
        frame.style.cssText = "position:absolute;left:650px;top:300px;width:200px;height:220px;border:0";
        document.body.appendChild(frame);
        return true;
      `);
      await until(() => driver.execute("return document.getElementById('late')?.contentDocument?.readyState === 'complete'"), { label: "the late same-origin iframe to load" });
      await samplePixel(`${label} same-origin iframe added after enable`, 750, 400, INNER_BLOCK, scale);
    }
  }

  async function confirmationSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    await restartPicker();
    let point = { x: 120, y: 140 };
    await samplePixel("confirmation chain: first pick", point.x, point.y, RP, 1);
    for (let round = 1; round <= 4; round += 1) {
      // The confirmation opens 12 px right of and below the click; this point is inside it.
      const next = { x: point.x + 30, y: point.y + 25 };
      let covered = null;
      try {
        await waitConfirmation(`pick ${round}`);
        covered = await until(async () => {
          const rgb = decodePng(await driver.screenshot()).at(next.x, next.y);
          return rgb.join() !== RP.join() ? rgb : null;
        }, { timeout: 4_000, interval: 100, label: `the confirmation to cover (${next.x}, ${next.y})` });
      } catch (error) {
        covered = null;
      }
      check(`confirmation chain ${round}: the confirmation covers (${next.x}, ${next.y}) on screen`, Boolean(covered), covered ? rgbText(covered) : "it never did");
      await samplePixel(`confirmation chain ${round}: a click through the confirmation samples the page`, next.x, next.y, RP, 1);
      point = next;
    }
  }

  async function fontSuite() {
    await navigate(`${originA.url}/text.html`);
    await installPageHelpers();
    await restartPicker();
    const loaded = await driver.execute(`return document.fonts.check('28px "${FIXTURE_FONT_FAMILY}"')`);
    check(`the fixture web font ${FIXTURE_FONT_FAMILY} is loaded`, loaded === true, String(loaded));
    const fontRequests = () => servers[0].requests.filter((request) => request.path === "/rose-fixture-sans.woff2").length;
    const requestsBefore = fontRequests();

    let declared = null;
    try {
      declared = await pickFont("#declared");
    } catch (error) {
      check("#declared: a font pick was reported", false, error.message);
    }
    const declaredRun = assertFontReport("#declared", declared);
    if (declaredRun) {
      const expectedFamily = await driver.execute("return getComputedStyle(document.querySelector('#declared')).fontFamily");
      check("#declared: computed.fontFamily is the browser's declared stack", declaredRun.computed?.fontFamily === expectedFamily, `${JSON.stringify(declaredRun.computed?.fontFamily)} != ${JSON.stringify(expectedFamily)}`);
      check("#declared: rendered.family is the fixture web font", declaredRun.rendered?.family === FIXTURE_FONT_FAMILY, JSON.stringify(declaredRun.rendered));
      check("#declared: rendered.method is font-face", declaredRun.rendered?.method === "font-face", JSON.stringify(declaredRun.rendered));
      const face = (declaredRun.faces ?? []).find((entry) => entry.family === FIXTURE_FONT_FAMILY);
      check("#declared: the @font-face entry is in faces", Boolean(face), JSON.stringify(declaredRun.faces));
      if (face) {
        check("#declared: the @font-face src is the absolute fixture font URL", face.src === `url("${originA.url}/rose-fixture-sans.woff2") format("woff2")`, JSON.stringify(face.src));
        check("#declared: the @font-face status is loaded", face.status === "loaded", JSON.stringify(face.status));
        check("#declared: the @font-face sheet and display are reported", face.sheet === "inline" && face.display === "block", JSON.stringify([face.sheet, face.display]));
      }
      const viewport = await driver.execute("return { width: innerWidth, height: innerHeight }");
      check("#declared: report.viewport is the top-level viewport", declared.report?.viewport?.width === viewport.width && declared.report?.viewport?.height === viewport.height, JSON.stringify(declared.report?.viewport));
      const rootSize = await driver.execute("return parseFloat(getComputedStyle(document.documentElement).fontSize)");
      check("#declared: report.root.fontSizePx is the root font size", declared.report?.root?.fontSizePx === rootSize, JSON.stringify(declared.report?.root));
      const shown = await waitConfirmation("the font pick").catch((error) => ({ error: error.message }));
      check("#declared: the confirmation shows the rendered family", shown?.text === FIXTURE_FONT_FAMILY && shown.mode === "closed", JSON.stringify(shown));
      check("#declared: neither the pick nor its confirmation requested the font file again", fontRequests() === requestsBefore, `${requestsBefore} -> ${fontRequests()}`);
    }

    let generic = null;
    try {
      generic = await pickFont("#generic");
    } catch (error) {
      check("#generic: a font pick was reported", false, error.message);
    }
    const genericRun = assertFontReport("#generic", generic);
    if (genericRun) {
      const expectedFamily = await driver.execute("return getComputedStyle(document.querySelector('#generic')).fontFamily");
      check("#generic: computed.fontFamily is the browser's declared stack", unquote(genericRun.computed?.fontFamily) === unquote(expectedFamily), `${JSON.stringify(genericRun.computed?.fontFamily)} != ${JSON.stringify(expectedFamily)}`);
      check("#generic: rendered is the generic keyword serif", genericRun.rendered?.method === "generic" && genericRun.rendered.generic === "serif" && genericRun.rendered.family === "serif", JSON.stringify(genericRun.rendered));
      check("#generic: a generic match lists no faces", (genericRun.faces ?? []).length === 0, JSON.stringify(genericRun.faces));
    }

    const families = execFileSync("fc-list", [":", "family"], { encoding: "utf8" });
    check("fc-list confirms the local-font fixture family is installed", families.split("\n").some((line) => line.split(",").includes(LOCAL_FONT_FAMILY)), LOCAL_FONT_FAMILY);
    const local = await pickFont("#local").catch((error) => check("#local: a font pick was reported", false, error.message) && null);
    const localRun = assertFontReport("#local", local);
    if (localRun) check("#local: measurement finds the installed family", localRun.rendered?.family === LOCAL_FONT_FAMILY && localRun.rendered?.method === "local", JSON.stringify(localRun.rendered));
    const fallback = await pickFont("#fallback").catch((error) => check("#fallback: a font pick was reported", false, error.message) && null);
    const fallbackRun = assertFontReport("#fallback", fallback);
    if (fallbackRun) check("#fallback: a missing first family is skipped by measurement", fallbackRun.rendered?.family === LOCAL_FONT_FAMILY && fallbackRun.rendered?.method === "local", JSON.stringify(fallbackRun.rendered));
    const failedStatus = await driver.execute(`return Array.from(document.fonts).find(function (face) { return face.family.replace(/["']/g, "") === ${JSON.stringify(FAILED_FONT_FAMILY)}; })?.status`);
    check("#failed: the page-declared local() face failed to load", failedStatus === "error", String(failedStatus));
    const failed = await pickFont("#failed").catch((error) => check("#failed: a font pick was reported", false, error.message) && null);
    const failedRun = assertFontReport("#failed", failed);
    if (failedRun) check("#failed: a failed @font-face is not reported as local", failedRun.rendered?.method === "generic" && failedRun.rendered?.generic === "serif" && failedRun.rendered?.family !== FAILED_FONT_FAMILY, JSON.stringify(failedRun.rendered));
  }

  async function fieldsSuite() {
    await navigate(`${originA.url}/fields.html`);
    await installPageHelpers();
    await restartPicker();
    const fieldState = (id) => driver.execute(`const e = document.getElementById(${JSON.stringify(id)}); return [document.activeElement === e, e.selectionStart, e.selectionEnd].join();`);
    const selectField = (id, end) => driver.execute(`const e = document.getElementById(${JSON.stringify(id)}); e.focus(); e.setSelectionRange(0, ${end}); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + 200), y: Math.round(r.top + r.height / 2) };`);
    const fontPick = async (label, x, y) => {
      try {
        return await pick(x, y, { label });
      } catch (error) {
        check(`${label}: a font pick was reported`, false, error.message);
        return null;
      }
    };

    const inField = await selectField("field", 10);
    const input = await fontPick("selected <input> text", inField.x, inField.y);
    check("<input>: the selected field text is reported", input?.kind === "font" && input.report.text === "Field text" && input.report.runs.length === 1, JSON.stringify(input).slice(0, 300));
    check("<input>: the run is the field with its monospace font", input?.report?.runs?.[0]?.element?.description === "input#field" && input.report.runs[0].rendered.generic === "monospace", JSON.stringify(input?.report?.runs?.[0]).slice(0, 300));
    check("<input>: the selection and focus survive the click", (await fieldState("field")) === "true,0,10", await fieldState("field"));

    const elsewhere = await fontPick("click beside the selected <input>", 300, 420);
    check("<input>: a click elsewhere still reports the field selection", elsewhere?.kind === "font" && elsewhere.report.text === "Field text", JSON.stringify(elsewhere).slice(0, 300));
    check("<input>: the selection and focus are put back after a click elsewhere", (await fieldState("field")) === "true,0,10", await fieldState("field"));

    const inArea = await selectField("area", 9);
    const area = await fontPick("selected <textarea> text", inArea.x, inArea.y);
    check("<textarea>: the selected field text is reported", area?.kind === "font" && area.report.text === "Area text" && area.report.runs.length === 1, JSON.stringify(area).slice(0, 300));
    check("<textarea>: the run is the field with its italic serif font", area?.report?.runs?.[0]?.element?.description === "textarea#area" && area.report.runs[0].computed.fontStyle === "italic" && area.report.runs[0].rendered.generic === "serif", JSON.stringify(area?.report?.runs?.[0]).slice(0, 300));
    check("<textarea>: the selection and focus survive the click", (await fieldState("area")) === "true,0,9", await fieldState("area"));

    const shadowSelection = `
      const root = document.getElementById("host").shadowRoot;
      const selection = getSelection();
      let range = null;
      if (selection.getComposedRanges) {
        try { range = selection.getComposedRanges({ shadowRoots: [root] })[0] || null; } catch (error) { range = null; }
      }
      if (!range && selection.rangeCount) range = selection.getRangeAt(0);
      return range && range.startContainer === range.endContainer && range.startContainer.nodeType === 3
        ? range.startContainer.nodeValue.slice(range.startOffset, range.endOffset) : null;
    `;
    const inShadow = await driver.execute(`
      document.activeElement.blur();
      const paragraph = document.getElementById("host").shadowRoot.getElementById("inside");
      getSelection().setBaseAndExtent(paragraph.firstChild, 0, paragraph.firstChild, 11);
      const r = paragraph.getBoundingClientRect();
      return { x: Math.round(r.left + 200), y: Math.round(r.top + r.height / 2) };
    `);
    check("shadow root: the selection inside the shadow tree exists", (await driver.execute(shadowSelection)) === "Shadow text", JSON.stringify(await driver.execute(shadowSelection)));
    const shadow = await fontPick("selected shadow-root text", inShadow.x, inShadow.y);
    check("shadow root: the selected text is reported", shadow?.kind === "font" && shadow.report.text === "Shadow text" && shadow.report.runs.length === 1, JSON.stringify(shadow).slice(0, 300));
    check("shadow root: the run is the paragraph inside the shadow tree", shadow?.report?.runs?.[0]?.element?.description === "p#inside" && shadow.report.runs[0].rendered.generic === "sans-serif", JSON.stringify(shadow?.report?.runs?.[0]).slice(0, 300));
    check("shadow root: the selection survives the click", (await driver.execute(shadowSelection)) === "Shadow text", JSON.stringify(await driver.execute(shadowSelection)));
  }

  async function dragSuite() {
    await navigate(`${originA.url}/drag.html`);
    await installPageHelpers();
    await restartPicker();
    await samplePixel("drag baseline pixel", 500, 500, [255, 255, 255], 1);
    const rect = await pageRect("#dragtext");
    requireCheck("the drag fixture text is present", Boolean(rect && rect.width > 120), JSON.stringify(rect));
    const start = { x: Math.round(rect.left) + 2, y: Math.round(rect.top) + 20 };
    const end = { x: start.x + Math.min(360, Math.round(rect.width) - 10), y: start.y };
    const outcome = await reportsNothing(() => pointerDrag(start, end));
    check("a drag does not update rbx:last", outcome.quiet, JSON.stringify(outcome.after).slice(0, 300));
    const selection = await selectionText();
    check("the drag creates a text selection", selection.trim().length >= 8, JSON.stringify(selection));
  }

  async function linkSuite() {
    await navigate(`${originA.url}/link.html`);
    await installPageHelpers();
    await restartPicker();
    try {
      const result = await pick(55, 110, { label: "link click" });
      expectPixel(result, RP, { x: 55, y: 110 }, 1, "link box background");
    } catch (error) {
      check("the link click was consumed and reported", false, error.message);
    }

    const textRect = await driver.execute(`
      const range = document.createRange();
      range.selectNodeContents(document.getElementById("selectlink").firstChild);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, cy: rect.top + rect.height / 2 };
    `);
    const dragged = await reportsNothing(() => pointerDrag(
      { x: textRect.left + 5, y: textRect.cy },
      { x: textRect.left + Math.min(140, textRect.width - 2), y: textRect.cy },
    ));
    check("a selection drag inside a link reports nothing", dragged.quiet, JSON.stringify(dragged.after).slice(0, 300));
    check("the link drag keeps its selection", (await selectionText()).length > 0, JSON.stringify(await selectionText()));
    check("the click ending the link drag does not navigate", (await driver.execute("return location.pathname")) === "/link.html");
    check("the first link click and selection drag ran no page handlers", (await pageClicks()) === 0 && (await driver.execute("return window.linkClicks")) === 0, JSON.stringify([await pageClicks(), await driver.execute("return window.linkClicks")]));
    await driver.execute("getSelection().removeAllRanges(); return true;");
    await navigate(`${originA.url}/link.html`);
    await installPageHelpers();
    await restartPicker();

    const word = await driver.execute(`
      const text = document.getElementById("selectlink").firstChild;
      const range = document.createRange();
      range.setStart(text, 0); range.setEnd(text, 6);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    `);
    const wordRgb = decodePng(await driver.screenshot()).at(Math.round(word.x), Math.round(word.y));
    let firstOfDouble = null;
    try {
      firstOfDouble = await pick(word.x, word.y, { label: "double click selecting a word in a link", count: 2 });
      expectPixel(firstOfDouble, wordRgb, word, 1, "first click selecting a word in a link");
    } catch (error) {
      check("the first click of the word double click was consumed and reported", false, error.message);
    }
    await sleep(500);
    check("the selection-creating second click writes no second result", firstOfDouble && (await readStore()).last?.at === firstOfDouble.at, JSON.stringify((await readStore()).last).slice(0, 300));
    check("the double click keeps the selected word", (await selectionText()) === "Select", JSON.stringify(await selectionText()));
    check("the word double click had native click counts one and two", JSON.stringify(await driver.execute("return window.mouseDetails.slice(-2)")) === "[1,2]", JSON.stringify(await driver.execute("return window.mouseDetails")));
    check("the second click of the word double click does not navigate", (await driver.execute("return location.pathname")) === "/link.html");
    await driver.execute("getSelection().removeAllRanges(); return true;");

    try {
      const result = await pick(330, 110, { label: "double click on the empty link", count: 2 });
      expectPixel(result, INNER_BLOCK, { x: 330, y: 110 }, 1, "empty link box (double click)");
    } catch (error) {
      check("the double click on the link was consumed and reported", false, error.message);
    }
    await sleep(400);
    const pathname = await driver.execute("return location.pathname");
    check("the link click, selection drag and double clicks did not navigate", pathname === "/link.html", pathname);
    check("no page click or dblclick handler ran", (await pageClicks()) === 0 && (await driver.execute("return window.linkClicks")) === 0, JSON.stringify([await pageClicks(), await driver.execute("return window.linkClicks")]));
  }

  async function hostileSuite() {
    await navigate(`${originA.url}/hostile.html`);
    await installPageHelpers();
    await restartPicker();
    await until(async () => (await confirmation()) === null, { timeout: 4_000, label: "the enable confirmation to leave before the pixel-diff baseline" });
    const styles = await driver.execute(`
      const block = document.querySelector("#block");
      const probe = document.querySelector("#probe");
      if (!block || !probe) return null;
      const b = getComputedStyle(block);
      const p = getComputedStyle(probe);
      return {
        block: [b.position, b.backgroundColor, b.display],
        probe: [p.fontFamily, p.color, p.display],
        bodyMargin: getComputedStyle(document.body).marginTop,
      };
    `);
    check(
      "the hostile fixture really applies * { all: unset !important } with its CSP",
      Boolean(styles) && styles.block[0] === "absolute" && styles.block[1] === "rgb(102, 51, 153)" && styles.bodyMargin === "0px",
      JSON.stringify(styles),
    );
    const before = decodePng(await driver.screenshot());
    try {
      const result = await pick(200, 195, { label: "hostile page click" });
      expectPixel(result, RP, { x: 200, y: 195 }, 1, "hostile page block");
    } catch (error) {
      check("hostile page: a pixel pick was reported", false, error.message);
    }
    const shown = await waitConfirmation("the hostile pick").catch((error) => ({ error: error.message }));
    check("hostile all:unset + CSP: the confirmation shows the hex in a closed shadow root", shown?.text === "#663399" && shown.mode === "closed", JSON.stringify(shown));
    check("hostile all:unset + CSP: the confirmation is rendered beside the click", shown?.display === "block" && Math.abs((shown?.left ?? -99) - 212) <= 1 && Math.abs((shown?.top ?? -99) - 207) <= 1 && shown.width >= 40 && shown.width <= 362 && shown.height >= 20 && shown.height <= 40, JSON.stringify(shown));
    let painted = null;
    try {
      painted = await until(async () => {
        const shot = decodePng(await driver.screenshot());
        // A point inside the confirmation, over the block: it must no longer be the block color.
        const rgb = shot.at(230, 222);
        return rgb.join() !== RP.join() ? { rgb, corner: shot.at(10, 10) } : null;
      }, { timeout: 4_000, interval: 100, label: "the confirmation to be painted" });
    } catch {
      painted = null;
    }
    check("hostile all:unset + CSP: the confirmation is painted on screen", Boolean(painted), painted ? rgbText(painted.rgb) : "the block color stayed");
    check("hostile page: no page-wide tint or backdrop while the confirmation is up", before.at(10, 10).join() === PAGE_BG.join() && painted?.corner?.join() === PAGE_BG.join(), JSON.stringify([before.at(10, 10), painted?.corner]));
    check("the hostile click was consumed before the page click handler", (await pageClicks()) === 0, String(await pageClicks()));
    try {
      writeFileSync(path.join(EVIDENCE, "hostile-page.png"), await driver.screenshot());
    } catch {
      // evidence only
    }
  }

  async function sameOriginSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await restartPicker();
    await navigate(`${originA.url}/image.html`);
    // Firefox ends the activeTab grant with every new document, same origin or not, so the
    // contract's "while the grant lasts" ends here: the tab goes off and says why.
    let settled = null;
    try {
      settled = await waitState((value) => value.state?.on === false && typeof value.state.reason === "string", "the state after a same-origin navigation", 12_000);
    } catch (error) {
      settled = await snapshot();
    }
    check("same-origin new document: Firefox ended the grant, the tab is off with a reason", settled.state?.on === false && /loaded another page/i.test(settled.state.reason ?? "") && /toolbar button/i.test(settled.state.reason ?? ""), JSON.stringify(settled.state));
    check("same-origin new document: rbx:state no longer marks the tab on", settled.tabsState?.tabs?.[String(webTabId)] !== true, JSON.stringify(settled.tabsState));
    const outcome = await reportsNothing(() => pointerClick(150, 150));
    check("same-origin new document: a click on the new page reports nothing", outcome.quiet, JSON.stringify(outcome.after).slice(0, 300));
    await restartPicker();
    await samplePixel("after the toolbar button is clicked again on the new page", 150, 150, QUAD.tl, 1);
  }

  async function terminateBackground() {
    return driver.executeChrome(`
      const extension = WebExtensionPolicy.getByID(${JSON.stringify(GECKO_ID)}).extension;
      return extension.terminateBackground({ ignoreDevToolsAttached: true }).then(function () { return extension.backgroundState; });
    `);
  }

  async function suspendSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    await restartPicker();
    const stopped = await terminateBackground();
    check("the event page was terminated", stopped === "stopped", JSON.stringify(stopped));
    await samplePixel("pick that woke the event page", 180, 180, RP, 1);
    const again = await terminateBackground();
    check("the event page was terminated again", again === "stopped", JSON.stringify(again));
    const state = await getState();
    check("a freshly started event page still reports the tab on", state?.on === true && state.tabId === webTabId, JSON.stringify(state));
    await terminateBackground();
    // With the state lost this click would turn the picker "on" again instead of off.
    await clickToolbar();
    const off = await waitState((value) => value.state?.on === false, "the toolbar click after an event-page restart to turn the picker off", 10_000).catch(() => null);
    check("after an event-page restart the toolbar button turns the picker off", off?.state?.on === false && off.tabsState?.tabs?.[String(webTabId)] !== true, JSON.stringify(off?.state ?? null));
    const outcome = await reportsNothing(() => pointerClick(180, 180));
    check("a click after the toolbar turned the picker off reports nothing", outcome.quiet, JSON.stringify(outcome.after).slice(0, 300));
  }

  async function escSuite() {
    await navigate(`${originA.url}/link.html`);
    await installPageHelpers();
    await restartPicker();
    await samplePixel("Esc focus click", 55, 110, RP, 1);
    await pressEscape();
    const off = await waitState((value) => value.state?.on === false, "the picker to turn off after Esc", 10_000);
    check("Esc turns the picker off for the tab", off.state.on === false, JSON.stringify(off.state));
    check("Esc leaves no off reason", !("reason" in off.state), JSON.stringify(off.state.reason));
    check("rbx:state no longer marks the tab on after Esc", off.tabsState?.tabs?.[String(webTabId)] !== true, JSON.stringify(off.tabsState));
    const apiBadge = await inPanel(`return (window.wrappedJSObject || window).browser.action.getBadgeText({ tabId: ${webTabId} })`);
    check("Esc clears the badge text of the tab", apiBadge === "", JSON.stringify(apiBadge));
    // The toolbar button itself is repainted a moment after the tab comes back to the front.
    const buttonBadge = await until(
      async () => (await driver.executeChrome(`const button = document.getElementById(${JSON.stringify(BUTTON_ID)}); return button ? (button.getAttribute("badge") || "") : null;`)) === "" ? "cleared" : null,
      { timeout: 3_000, interval: 100, label: "the toolbar button to lose its badge" },
    ).catch((error) => error.message);
    check("Esc clears the ON badge on the toolbar button", buttonBadge === "cleared", String(buttonBadge));
    const outcome = await reportsNothing(() => pointerClick(330, 30));
    check("a click after Esc reports nothing", outcome.quiet, JSON.stringify(outcome.after).slice(0, 300));
    await pointerClick(55, 110);
    const navigated = await until(() => driver.execute("return location.pathname === '/navigated.html'"), { timeout: 5_000, label: "the link to work again after Esc" }).catch(() => false);
    check("after Esc the link navigates again", navigated === true);
  }

  async function crossOriginSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await restartPicker();
    const before = await snapshot();
    check("the picker is on before the cross-origin navigation", before.state?.on === true, JSON.stringify(before.state));
    await navigate(`${originB.url}/navigated.html`);
    const off = await waitState((value) => value.state?.on === false, "the picker to turn off after cross-origin navigation", 15_000);
    check("cross-origin navigation turns the picker off", off.state.on === false, JSON.stringify(off.state));
    check("cross-origin off names a user-facing reason", typeof off.state.reason === "string" && /turned off|cannot read/i.test(off.state.reason), JSON.stringify(off.state.reason));
    check("cross-origin reason tells the user to use the toolbar button", /toolbar button/i.test(off.state.reason ?? ""), JSON.stringify(off.state.reason));
    check("cross-origin off removes the tab from rbx:state", off.tabsState?.tabs?.[String(webTabId)] !== true, JSON.stringify(off.tabsState));
    check("cross-origin state still reports the sidebar surface", off.state.surface === "sidebar", JSON.stringify(off.state));
    await terminateBackground();
    const restarted = await getState();
    check("the reason survives an event-page restart", restarted?.on === false && restarted.reason === off.state.reason, JSON.stringify(restarted));
    const outcome = await reportsNothing(() => pointerClick(100, 100));
    check("a click on the cross-origin page reports nothing", outcome.quiet, JSON.stringify(outcome.after).slice(0, 300));
  }

  async function zoomSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    await restartPicker();
    const set = await driver.executeChrome(`
      if (typeof FullZoom === "undefined" || typeof ZoomManager === "undefined") {
        return { ok: false, error: "FullZoom/ZoomManager is not a chrome global in this Firefox" };
      }
      FullZoom.setZoom(1.5, gBrowser.selectedBrowser);
      return { ok: true, zoom: ZoomManager.getZoomForBrowser(gBrowser.selectedBrowser) };
    `);
    if (!set?.ok) {
      unverified("150% real browser page zoom", set?.error ?? "the chrome zoom API was unavailable");
      return;
    }
    let probe;
    try {
      probe = await until(
        () => driver.execute("return Math.abs(devicePixelRatio - 1.5) < 1e-6 ? { dpr: devicePixelRatio, visualScale: window.visualViewport ? visualViewport.scale : 1 } : null"),
        { timeout: 6_000, interval: 100, label: "devicePixelRatio 1.5 after FullZoom" },
      );
    } catch (error) {
      unverified("150% real browser page zoom", error.message);
      await driver.executeChrome('if (typeof FullZoom !== "undefined") FullZoom.setZoom(1, gBrowser.selectedBrowser); return true;').catch(() => undefined);
      return;
    }
    check("150% browser zoom sets devicePixelRatio to 1.5", Math.abs(probe.dpr - 1.5) < 1e-6, String(probe.dpr));
    check("150% browser zoom is not pinch zoom (visualViewport.scale stays 1)", Math.abs(probe.visualScale - 1) < 1e-6, String(probe.visualScale));
    check("ZoomManager reports the requested 150% zoom", Math.abs(set.zoom - 1.5) < 1e-6, String(set.zoom));
    await pixelSuite("150% zoom", 1.5);
    await driver.switchToWindow(webHandle);
    const reset = await driver.executeChrome(`
      if (typeof FullZoom === "undefined") return { ok: false };
      FullZoom.setZoom(1, gBrowser.selectedBrowser);
      return { ok: true };
    `);
    if (!reset?.ok) {
      unverified("reset browser zoom to 100%", "FullZoom was unavailable after the 150% run");
      return;
    }
    const resetDpr = await until(() => driver.execute("return Math.abs(devicePixelRatio - 1) < 1e-6 ? true : null"), { timeout: 6_000, interval: 100, label: "devicePixelRatio 1 after zoom reset" });
    check("browser zoom reset returns devicePixelRatio to 1", resetDpr === true);
  }

  async function dprSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    await restartPicker();
    const before = await driver.execute("return devicePixelRatio");
    check("DPR2 precondition: browser zoom is 100% (devicePixelRatio 1)", Math.abs(before - 1) < 1e-6, String(before));
    const pref = await driver.executeChrome(`
      Services.prefs.setStringPref("layout.css.devPixelsPerPx", "2");
      return Services.prefs.getStringPref("layout.css.devPixelsPerPx");
    `);
    check("the DPR2 pref was set", pref === "2", JSON.stringify(pref));
    // Twice the device pixels for the same CSS viewport, so the fixtures still fit.
    await driver.setWindowSize(2480, 1800);
    let probe;
    try {
      probe = await until(
        () => driver.execute("return devicePixelRatio === 2 ? { dpr: devicePixelRatio, visualScale: window.visualViewport ? visualViewport.scale : 1 } : null"),
        { timeout: 6_000, interval: 100, label: "devicePixelRatio 2" },
      );
    } catch (error) {
      unverified("DPR2 devicePixelRatio", error.message);
      await driver.executeChrome('Services.prefs.setStringPref("layout.css.devPixelsPerPx", "1"); return true;').catch(() => undefined);
      return;
    }
    check("layout.css.devPixelsPerPx=2 gives devicePixelRatio 2", probe.dpr === 2, String(probe.dpr));
    check("DPR2 does not use pinch zoom (visualViewport.scale stays 1)", Math.abs(probe.visualScale - 1) < 1e-6, String(probe.visualScale));
    await pixelSuite("DPR2", 2);
    await driver.switchToWindow(webHandle);
    await driver.executeChrome('Services.prefs.setStringPref("layout.css.devPixelsPerPx", "1"); return true;');
    await driver.setWindowSize(WINDOW_WIDTH, WINDOW_HEIGHT);
    const resetDpr = await until(() => driver.execute("return Math.abs(devicePixelRatio - 1) < 1e-6 ? true : null"), { timeout: 6_000, interval: 100, label: "devicePixelRatio 1 after the DPR reset" });
    check("DPR reset returns devicePixelRatio to 1", resetDpr === true);
  }

  async function toolbarOffSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await restartPicker();
    await clickToolbar();
    const off = await waitState((value) => value.state?.on === false, "the picker to turn off from the toolbar", 10_000);
    check("the real toolbar action turns the picker off", off.state.on === false && !("reason" in off.state), JSON.stringify(off.state));
    check("toolbar-off removes the tab from rbx:state", off.tabsState?.tabs?.[String(webTabId)] !== true, JSON.stringify(off.tabsState));
  }

  async function cspSuite() {
    let probe;
    let probeError = null;
    try {
      probe = await inPanel(`
        return (window.wrappedJSObject || window).fetch(${JSON.stringify(`${originA.url}/csp-probe`)}, { mode: "no-cors" }).then(
          function (response) { return { ok: true, type: response.type }; },
          function (error) { return { ok: false, name: String(error && error.name), message: String(error && error.message ? error.message : error) }; }
        );
      `);
    } catch (error) {
      probeError = error.message;
    }
    check("the extension page's connect-src 'none' blocks a real fetch", probe?.ok === false, probeError ?? JSON.stringify(probe));
  }

  async function networkSuite() {
    const requests = await collectNetwork();
    check("the chrome network observer recorded http(s) requests", requests.length > 0, String(requests.length));
    const extensionRequests = requests.filter(
      (entry) =>
        entry.addonId === GECKO_ID ||
        entry.isExtension === true ||
        String(entry.principalURI ?? "").startsWith("moz-extension://"),
    );
    check(
      "the extension itself made no http(s) request",
      extensionRequests.length === 0,
      JSON.stringify(extensionRequests.slice(0, 6)),
    );
    const fixtureSeen = requests.filter((entry) => entry.uri.startsWith(originA.url) || entry.uri.startsWith(originB.url));
    check("the observer saw the fixture page's own loopback requests", fixtureSeen.length > 0, JSON.stringify(fixtureSeen.slice(0, 4)));
    const allServerRequests = servers.flatMap((entry) => entry.requests);
    // The CSP probe URL must never have reached the server: connect-src 'none' stopped it.
    const pageAssets = new Set(["/favicon.ico", "/hostile.css", "/cross.css", "/nested/imported.css", "/quad.png", "/rose-fixture-sans.woff2"]);
    const unexpected = allServerRequests.filter((entry) => !entry.path.endsWith(".html") && !pageAssets.has(entry.path));
    check("the fixture servers were asked only for what the fixture pages name", unexpected.length === 0, JSON.stringify(unexpected.slice(0, 6)));
    const badStatuses = allServerRequests.filter((entry) => entry.status !== 200 && entry.status !== 204);
    check("every fixture server request succeeded", badStatuses.length === 0, JSON.stringify(badStatuses.slice(0, 6)));
    const nonLoopbackHosts = allServerRequests.filter((entry) => !/^(127\.0\.0\.1)(:\d+)?$/.test(entry.host));
    check("the fixture servers only saw loopback Host headers", nonLoopbackHosts.length === 0, JSON.stringify(nonLoopbackHosts.slice(0, 6)));
  }

  // ── install + toolbar identity ──────────────────────────────────────────────────────────
  const pinned = await driver.executeChrome(`
    const widgetId = ${JSON.stringify(WIDGET_ID)};
    CustomizableUI.addWidgetToArea(widgetId, "nav-bar", 0);
    return { placement: CustomizableUI.getPlacementOfWidget(widgetId), widget: Boolean(CustomizableUI.getWidget(widgetId)) };
  `);
  check("the toolbar action widget exists and is pinned to nav-bar", pinned?.widget === true && pinned?.placement?.area === "nav-bar", JSON.stringify(pinned));
  const toolbarButton = await until(
    () =>
      driver.executeChrome(`
        const button = document.getElementById(${JSON.stringify(BUTTON_ID)});
        return button ? { found: true, id: button.id, tag: button.localName, placement: CustomizableUI.getPlacementOfWidget(${JSON.stringify(WIDGET_ID)}) } : null;
      `),
    { timeout: 5_000, interval: 100, label: "the real browser-action button in nav-bar" },
  );
  check("the toolbar item exposes the real browser-action button id", toolbarButton?.found === true && toolbarButton.id === BUTTON_ID, JSON.stringify(toolbarButton));

  async function sheetsSuite() {
    await navigate(`${originA.url}/sheets.html?cross=${encodeURIComponent(originB.url)}`);
    await until(() => driver.execute(`return document.fonts.check('28px "RoseFixture Import"') && document.fonts.check('28px "RoseFixture Cross"') && Array.from(document.fonts).filter(function (face) { return face.status === "loaded"; }).length === 2`), { label: "both fixture web fonts to load" });
    const unreadable = await driver.execute(`try { return Array.from(document.styleSheets).find(function (sheet) { return sheet.href && sheet.href.endsWith("/cross.css"); }).cssRules.length; } catch (error) { return error.name; }`);
    check("sheets: the page itself cannot read the cross-origin sheet", unreadable === "SecurityError", String(unreadable));
    await installPageHelpers();
    await restartPicker();

    const imported = await pickFont("#imported").catch((error) => check("#imported: a font pick was reported", false, error.message) && null);
    const importedRun = assertFontReport("#imported", imported);
    if (importedRun) {
      check("#imported: rendered is the imported web font", importedRun.rendered?.family === "RoseFixture Import" && importedRun.rendered.method === "font-face", JSON.stringify(importedRun.rendered));
      const face = importedRun.faces?.[0];
      check("#imported: one face, its src resolved against the imported sheet", importedRun.faces?.length === 1 && face.src === `url("${originA.url}/rose-fixture-sans.woff2") format("woff2")`, JSON.stringify(importedRun.faces));
      check("#imported: the face names its sheet, weight range, unicode-range and status", face?.sheet === `${originA.url}/nested/imported.css` && face.weight === "100 900" && face.unicodeRange === "U+20-7E" && face.status === "loaded", JSON.stringify(face));
    }

    const cross = await pickFont("#cross").catch((error) => check("#cross: a font pick was reported", false, error.message) && null);
    const crossRun = assertFontReport("#cross", cross);
    if (crossRun) {
      check("#cross: rendered is the cross-origin web font", crossRun.rendered?.family === "RoseFixture Cross" && crossRun.rendered.method === "font-face", JSON.stringify(crossRun.rendered));
      const face = crossRun.faces?.[0];
      check("#cross: the face is known from document.fonts only (loaded, no src, no sheet)", crossRun.faces?.length === 1 && face.status === "loaded" && !("src" in face) && !("sheet" in face), JSON.stringify(crossRun.faces));
      const note = (cross.report.notes ?? []).find((text) => text.includes(`${originB.url}/cross.css`));
      check("#cross: a note says the cross-origin sheet could not be read", Boolean(note), JSON.stringify(cross.report.notes));
    }
  }

  async function switchSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    await restartPicker();
    const off = await setOn(false);
    check("rbx:set-on false turns the tab off without a reason", off?.on === false && off.tabId === webTabId && !("reason" in off), JSON.stringify(off));
    check("rbx:set-on false removes the tab from rbx:state", (await readStore()).tabsState?.tabs?.[String(webTabId)] !== true);
    const quiet = await reportsNothing(() => pointerClick(180, 180));
    check("a click after rbx:set-on false reports nothing", quiet.quiet, JSON.stringify(quiet.after).slice(0, 300));
    const on = await setOn(true);
    check("rbx:set-on true turns the tab on again while the grant lasts", on?.on === true && on.tabId === webTabId && !("reason" in on), JSON.stringify(on));
    await samplePixel("pick after rbx:set-on true", 180, 180, RP, 1);
    await navigate(`${originB.url}/navigated.html`);
    await waitState((value) => value.state?.on === false, "the picker to turn off after cross-origin navigation", 15_000);
    const refused = await setOn(true);
    check("rbx:set-on true without a grant stays off and says how to turn it on", refused?.on === false && /cannot read this page|loaded another page/i.test(refused.reason ?? "") && /toolbar button/i.test(refused.reason ?? ""), JSON.stringify(refused));
  }

  async function commandSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    if ((await getState())?.on === true) {
      await clickToolbar();
      await waitState((value) => value.state?.on === false, "the picker to turn off before the command");
    }
    // The <key> element Firefox registers for the manifest command; doCommand is what the
    // keyboard accelerator calls.
    const runCommand = () => driver.executeChrome(`
      const keyset = document.getElementById("ext-keyset-id-${WIDGET_ID.replace(/-browser-action$/, "")}");
      const key = keyset ? keyset.querySelector("key") : null;
      if (!key) return { ok: false, keysets: Array.from(document.querySelectorAll("keyset")).map(function (set) { return set.id; }).filter(function (id) { return id.indexOf("ext-") === 0; }) };
      key.doCommand();
      return { ok: true, key: key.getAttribute("key"), modifiers: key.getAttribute("modifiers") };
    `);
    const first = await runCommand();
    if (!first?.ok) {
      unverified("the toggle-picker command", `Firefox exposes no <key> element for the command: ${JSON.stringify(first)}`);
      return;
    }
    check("the toggle-picker command is registered as Alt+Shift+R", String(first.key).toUpperCase() === "R" && /alt/.test(first.modifiers ?? "") && /shift/.test(first.modifiers ?? ""), JSON.stringify(first));
    const on = await waitState((value) => value.state?.on === true, "the command to turn the picker on", 10_000).catch(() => null);
    check("the toggle-picker command turns the picker on for the tab", on?.state?.on === true && on.state.tabId === webTabId, JSON.stringify(on?.state ?? null));
    await samplePixel("pick after the command", 180, 180, RP, 1);
    await runCommand();
    const off = await waitState((value) => value.state?.on === false, "the command to turn the picker off", 10_000).catch(() => null);
    check("the toggle-picker command turns the picker off again", off?.state?.on === false && !("reason" in off.state), JSON.stringify(off?.state ?? null));
  }

  /** The Firefox for Android routing (surface "tab"), driven on desktop Firefox. */
  async function tabSurfaceSuite() {
    await navigate(`${originA.url}/pixel.html`);
    await installPageHelpers();
    const tabs = () => driver.executeChrome("return { count: gBrowser.tabs.length, selected: gBrowser.selectedBrowser.currentURI.spec };");
    const webUrl = await driver.execute("return location.href");
    const storedOn = (expected) => until(async () => (((await readStore()).tabsState?.tabs ?? {})[String(webTabId)] === true) === expected ? true : null, { label: `rbx:state to mark the web tab ${expected ? "on" : "off"}` });
    const onConfirmation = async (expected) => {
      const shown = await waitConfirmation(`the tab surface turning ${expected}`);
      check(`tab surface: the page confirmation says ${expected}`, shown?.text === `Rosebutton ${expected}` && shown.mode === "closed", JSON.stringify(shown));
    };
    check("tab surface: one tab before the first toolbar click", (await tabs()).count === 1, JSON.stringify(await tabs()));

    await clickToolbar();
    const firstOn = await until(async () => {
      const state = (await readStore()).tabsState;
      const keys = Object.keys(state?.tabs ?? {});
      return keys.length === 1 ? { state, keys } : null;
    }, { label: "the web tab to turn on without opening a panel" });
    webTabId = Number(firstOn.keys[0]);
    const afterFirstOn = await tabs();
    check("tab surface: turning on opens no tab and leaves the page in front", afterFirstOn.count === 1 && afterFirstOn.selected === webUrl && Number.isInteger(webTabId), JSON.stringify({ tabs: afterFirstOn, state: firstOn.state }));
    await onConfirmation("on");

    await samplePixel("tab surface: first pick on the web tab", 180, 180, RP, 1);
    const handles = await until(async () => {
      const all = await driver.windowHandles();
      return all.length === 2 ? all : null;
    }, { label: "the first pick to open the panel tab" });
    panelHandle = handles.find((handle) => handle !== webHandle);
    const opened = await until(async () => {
      const info = await tabs();
      return info.count === 2 && info.selected === panelUrl ? info : null;
    }, { label: "the first pick to raise the panel tab" }).catch(() => tabs());
    check("tab surface: the first pick opens the panel and brings it to the front", opened.count === 2 && opened.selected === panelUrl, JSON.stringify(opened));
    const on = await waitState((value) => value.state?.on === true, "the panel to report the web tab on");
    check("tab surface: the panel tab's State is about the web tab, surface tab", on.state.surface === "tab" && on.state.tabId === webTabId && !("reason" in on.state), JSON.stringify({ state: on.state, tabsState: on.tabsState }));
    const shown = await until(async () => (/#663399/i.test(await inPanel("return document.body.innerText")) ? true : null), { timeout: 5_000, label: "the panel tab to show the hex" }).catch(() => false);
    check("tab surface: the panel tab shows the picked hex", shown === true);

    await clickToolbar();
    await storedOn(false);
    const afterOff = await tabs();
    check("tab surface: turning off opens no tab and leaves the page in front", afterOff.count === 2 && afterOff.selected === webUrl, JSON.stringify(afterOff));
    await onConfirmation("off");
    const off = await getState();
    check("tab surface: the panel tab reports the web tab off", off?.on === false && off.tabId === webTabId && !("reason" in off), JSON.stringify(off));

    await clickToolbar();
    await storedOn(true);
    const afterSecondOn = await tabs();
    check("tab surface: turning on again does not raise the existing panel", afterSecondOn.count === 2 && afterSecondOn.selected === webUrl, JSON.stringify(afterSecondOn));
    await onConfirmation("on");
    await samplePixel("tab surface: second pick on the web tab", 90, 180, PAGE_BG, 1);
    const reused = await until(async () => {
      const info = await tabs();
      return info.count === 2 && info.selected === panelUrl ? info : null;
    }, { label: "the second pick to raise the existing panel" }).catch(() => tabs());
    check("tab surface: the second pick raises and reuses the existing panel", reused.count === 2 && reused.selected === panelUrl, JSON.stringify(reused));

    const switchedOff = await setOn(false);
    check("tab surface: the panel tab's switch turns the web tab off", switchedOff?.on === false && switchedOff.tabId === webTabId, JSON.stringify(switchedOff));
    check("tab surface: the panel switch off leaves the page in front", (await tabs()).selected === webUrl, JSON.stringify(await tabs()));
    await onConfirmation("off");
    const switchedOn = await setOn(true);
    check("tab surface: the panel tab's switch turns the web tab on again", switchedOn?.on === true && switchedOn.tabId === webTabId, JSON.stringify(switchedOn));
    check("tab surface: the panel switch on leaves the page in front", (await tabs()).selected === webUrl, JSON.stringify(await tabs()));
    await onConfirmation("on");
    await samplePixel("tab surface: pick after the panel tab's switch", 180, 180, RP, 1);
    const raisedAgain = await until(async () => {
      const info = await tabs();
      return info.count === 2 && info.selected === panelUrl ? info : null;
    }, { label: "the pick after the switch to raise the panel" }).catch(() => tabs());
    check("tab surface: the pick after the switch raises the panel again", raisedAgain.count === 2 && raisedAgain.selected === panelUrl, JSON.stringify(raisedAgain));

    await navigate(`${originB.url}/navigated.html`);
    const navigated = await waitState((value) => value.state?.on === false, "the picker to turn off after cross-origin navigation", 15_000);
    check("tab surface: the off reason points at the Extensions menu, not a toolbar or a shortcut", /Extensions/.test(navigated.state.reason ?? "") && !/toolbar|shortcut/i.test(navigated.state.reason ?? ""), JSON.stringify(navigated.state.reason));
  }

  // Harness development only: RBX_E2E_ONLY=fields,link runs just those suites and never passes.
  const suites = SURFACE === "tab" ? [["tab-surface", tabSurfaceSuite], ["network", networkSuite]] : [
    ["dpr1", () => pixelSuite("DPR1", 1, { full: true })],
    ["confirmation", confirmationSuite],
    ["font", fontSuite],
    ["fields", fieldsSuite],
    ["drag", dragSuite],
    ["link", linkSuite],
    ["hostile", hostileSuite],
    ["sheets", sheetsSuite],
    ["switch", switchSuite],
    ["command", commandSuite],
    ["same-origin", sameOriginSuite],
    ["suspend", suspendSuite],
    ["esc", escSuite],
    ["cross-origin", crossOriginSuite],
    ["zoom", zoomSuite],
    ["dpr2", dprSuite],
    ["toolbar-off", toolbarOffSuite],
    ["csp", cspSuite],
    ["network", networkSuite],
  ];
  for (const [name, suite] of suites) {
    if (ONLY.length > 0 && !ONLY.includes(name)) continue;
    console.log(`\n── ${name} ──`);
    try {
      await suite();
    } catch (error) {
      // A suite that cannot continue fails by name; the remaining suites still run.
      check(`${name}: the suite ran to its end`, false, error instanceof Error ? error.message : String(error));
    }
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(`\nHARNESS ERROR: ${fatal}`);
  if (driver) {
    try {
      writeFileSync(path.join(EVIDENCE, "error-state.png"), await driver.screenshot());
    } catch {
      // no screenshot
    }
  }
  await collectNetwork().catch(() => undefined);
} finally {
  await collectNetwork().catch(() => undefined);
  if (driver) await driver.close().catch((error) => console.error(`driver close failed: ${error.message}`));
  if (gecko) await gecko.stop().catch((error) => console.error(`geckodriver stop failed: ${error.message}`));
  for (const entry of servers) await closeServer(entry).catch(() => undefined);
}

const counts = results.reduce(
  (summary, entry) => {
    summary[entry.status] = (summary[entry.status] ?? 0) + 1;
    return summary;
  },
  { PASS: 0, FAIL: 0, UNVERIFIED: 0 },
);
const ok = ONLY.length === 0 && fatal === null && failures === 0 && unverifiedCount === 0;
const report = {
  ok,
  startedAt,
  durationMs: Date.now() - startedAt,
  firefox: { version: firefoxVersion, userAgent },
  extension: extensionInfo,
  scratch: { dist: DIST, xpi: XPI, evidence: EVIDENCE },
  results,
  counts,
  fatal,
  network: { requests: networkRequests, servers: servers.map((entry) => ({ port: entry.port, requests: entry.requests })) },
};
writeFileSync(path.join(EVIDENCE, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log("\n== Summary ==");
console.log(`${counts.PASS} passed, ${counts.FAIL} failed, ${counts.UNVERIFIED} unverified`);
if (counts.FAIL > 0) console.log(`failed: ${results.filter((entry) => entry.status === "FAIL").map((entry) => entry.name).join(" | ")}`);
if (counts.UNVERIFIED > 0) console.log(`unverified: ${results.filter((entry) => entry.status === "UNVERIFIED").map((entry) => entry.name).join(" | ")}`);
console.log(`evidence: ${path.join(EVIDENCE, "results.json")}`);
console.log(`overall=${ok ? "PASS" : "FAIL"}`);
process.exit(ok ? 0 : 1);
