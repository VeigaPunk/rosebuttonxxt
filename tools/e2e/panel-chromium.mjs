#!/usr/bin/env node
// End-to-end check for the rosebutton panel (src/panel.html) in a real Chromium.
//
// Assembles a disposable unpacked extension in /fast/scratch/rosebuttonxxt-panel/extension:
// the panel worktree's panel.html/panel.css/panel.js, src/ui, src/assets and src/lib/messages.js,
// plus contract-shaped core stubs (src/color, src/font) and a tiny background stub that answers
// rbx:get-state / rbx:set-on. It never edits the worktree and never commits the stubs.
//
// Launches headless Chromium over --remote-debugging-pipe, loads the unpacked extension with
// CDP Extensions.loadUnpacked, opens chrome-extension://<id>/src/panel.html directly (no HTTP
// server, no network) and injects Result values through chrome.storage.session from the panel
// itself. It then asserts the rendered DOM, the bundled interface font (including a real
// extension-origin .woff2 request), the real clipboard through trusted mouse clicks, the
// responsive layout at 280/360/420/phone widths, and the complete absence of requests outside
// the extension origin, CSP violations, console errors and uncaught exceptions.
//
// Node 24 stdlib only. Run:
//   node tools/e2e/panel-chromium.mjs
// Optional (harness development only): --source <dir> selects another panel source root.
// Writes screenshots and result.json under /fast/scratch/rosebuttonxxt-panel/; exit 0 only when
// every required assertion passed.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const WORKTREE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sourceIndex = process.argv.indexOf("--source");
const SOURCE = sourceIndex >= 0 && process.argv[sourceIndex + 1] ? resolve(process.argv[sourceIndex + 1]) : WORKTREE;
const SCRATCH = "/fast/scratch/rosebuttonxxt-panel";
const TMP = join(SCRATCH, "tmp");
const EXTENSION = join(SCRATCH, "extension");
const SHOTS = join(SCRATCH, "shots");
const PROFILE_ROOT = join(SCRATCH, "profiles");
const RESULT_PATH = join(SCRATCH, "result.json");
const CHROMIUM = "/usr/bin/chromium";
const FONT_FAMILY = "JetBrainsMonoNL Nerd Font Mono";
const PANEL_PAGE = "src/panel.html";
const OFF_REASON = "Access to this page was withdrawn after it navigated to a site the extension cannot reach.";
const AT = Date.UTC(2026, 11, 13, 12, 0, 0);

const log = (message) => process.stdout.write(`[panel-e2e] ${message}\n`);
const tail = (text, chars = 6000) => (text.length > chars ? text.slice(-chars) : text);
const unquote = (value) => String(value ?? "").trim().replace(/^["']|["']$/g, "");

const PIXEL_RESULT = {
  kind: "pixel",
  at: AT,
  rgba: [170, 34, 51, 255],
  point: { x: 240, y: 180 },
  device: { x: 480, y: 360 },
  scale: 2,
};

const FONT_RESULT = {
  kind: "font",
  at: AT + 1,
  report: {
    text: "Rosebutton reads the selected text.\nA second run uses a different face.",
    chars: 66,
    truncated: false,
    root: { fontSizePx: 16 },
    viewport: { width: 420, height: 900 },
    runs: [
      {
        chars: 36,
        sample: "Rosebutton reads the selected text.",
        element: { description: "p.lead" },
        parentFontSizePx: 16,
        computed: {
          fontFamily: '"JetBrainsMonoNL Nerd Font Mono", monospace',
          fontSize: "18px",
          fontWeight: "600",
          fontStyle: "normal",
          fontStretch: "100%",
          fontVariantCaps: "normal",
          fontVariantLigatures: "none",
          fontVariantNumeric: "tabular-nums",
          fontVariantEastAsian: "normal",
          fontVariantAlternates: "normal",
          fontVariantPosition: "normal",
          fontKerning: "auto",
          fontOpticalSizing: "auto",
          fontSizeAdjust: "none",
          fontSynthesis: "weight style",
          fontFeatureSettings: "",
          fontVariationSettings: '"wght" 600\n"opsz" 12',
          lineHeight: "27px",
          letterSpacing: "0.5px",
          wordSpacing: "0px",
          textTransform: "none",
          color: "rgb(238 240 246)",
        },
        rendered: { family: FONT_FAMILY, method: "font-face" },
        faces: [
          {
            family: FONT_FAMILY,
            style: "normal",
            weight: "400",
            stretch: "100%",
            status: "loaded",
            src: 'url("https://fonts.invalid/a/very/long/path/that/must/never/be/requested/JetBrainsMonoNLNerdFontMono-Regular-with-an-unbroken-segment-that-wraps-without-overflow.woff2?version=2026-12-13&another=parameter") format("woff2"), local("JetBrainsMonoNLNerdFontMono-Regular-With-An-Exceptionally-Long-Fallback-Name")',
          },
        ],
      },
      {
        chars: 30,
        sample: "A second run uses a different face.",
        element: { description: "span.caption" },
        parentFontSizePx: 16,
        computed: {
          fontFamily: '"Georgia", "A Very Long Locally Installed Display Family With An UnbrokenSegmentThatMustWrap", "Another Extremely Long Fallback Family Name", serif',
          fontSize: "14px",
          fontWeight: "400",
          fontStyle: "italic",
          fontStretch: "100%",
          fontVariantCaps: "normal",
          fontVariantLigatures: "normal",
          fontVariantNumeric: "normal",
          fontVariantEastAsian: "normal",
          fontVariantAlternates: "normal",
          fontVariantPosition: "normal",
          fontKerning: "auto",
          fontOpticalSizing: "auto",
          fontSizeAdjust: "none",
          fontSynthesis: "weight style",
          fontFeatureSettings: "",
          fontVariationSettings: '"wght" 400',
          lineHeight: "21px",
          letterSpacing: "0px",
          wordSpacing: "0px",
          textTransform: "none",
          color: "rgb(243 197 98)",
        },
        rendered: {
          family: "Georgia",
          method: "local",
          note: "Matched a locally installed font against the generic baselines.",
        },
        faces: [],
      },
    ],
    notes: ["The selection crosses a block boundary; each run is reported separately."],
  },
};

const ERROR_CANNOT_DETERMINE = {
  kind: "error",
  at: AT + 2,
  tool: "font",
  message: "Cannot determine the rendered font for this selection.",
};

const ERROR_FAULT = {
  kind: "error",
  at: AT + 3,
  tool: "pixel",
  message: "The page refused access to the sampled screenshot.",
};

// ── Scratch extension ────────────────────────────────────────────────────────────────────

const COLOR_STUB = `// Generated by tools/e2e/panel-chromium.mjs at run time. Never committed.
const clamp = (value) => Math.max(0, Math.min(255, Math.round(Number.isFinite(value) ? value : 0)));
const hex2 = (value) => clamp(value).toString(16).padStart(2, "0");

function makeColor(r, g, b, a) {
  return Object.freeze({ r: clamp(r), g: clamp(g), b: clamp(b), a: clamp(a) });
}

export function fromRgba8(r, g, b, a = 255) {
  return makeColor(r, g, b, a);
}

export function parseColor(text) {
  if (typeof text !== "string") {
    return { ok: false, error: { kind: "type", message: "Expected a color string." } };
  }
  const value = text.trim();
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
  if (hex) {
    const rgb = hex[1];
    return {
      ok: true,
      color: makeColor(
        parseInt(rgb.slice(0, 2), 16),
        parseInt(rgb.slice(2, 4), 16),
        parseInt(rgb.slice(4, 6), 16),
        hex[2] ? parseInt(hex[2], 16) : 255,
      ),
      notation: hex[2] ? "hex8" : "hex6",
    };
  }
  const rgb = /^rgba?\\(([^)]+)\\)$/i.exec(value);
  if (rgb) {
    const parts = rgb[1].split(/[\\s,/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      const alpha = parts.length > 3 && Number.isFinite(parts[3])
        ? (parts[3] <= 1 ? parts[3] * 255 : parts[3])
        : 255;
      return { ok: true, color: makeColor(parts[0], parts[1], parts[2], alpha), notation: "rgb" };
    }
  }
  return { ok: false, error: { kind: "parse", message: "Unknown color notation: " + value } };
}

function hslOf(color) {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2;
  const delta = max - min;
  let hue = 0;
  let sat = 0;
  if (delta !== 0) {
    sat = delta / (1 - Math.abs(2 * light - 1));
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return { hue: Math.round(hue), sat: Math.round(sat * 100), light: Math.round(light * 100) };
}

function rowsFor(color) {
  const { hue, sat, light } = hslOf(color);
  const alpha = (color.a / 255).toFixed(2);
  return [
    {
      id: "hex6", label: "HEX", family: "Hex notation", familyId: "hex",
      text: "#" + hex2(color.r) + hex2(color.g) + hex2(color.b), inGamut: true, mapped: false,
    },
    {
      id: "hex8", label: "HEX with alpha", family: "Hex notation", familyId: "hex",
      text: "#" + hex2(color.r) + hex2(color.g) + hex2(color.b) + hex2(color.a),
      inGamut: true, mapped: false,
    },
    {
      id: "rgb", label: "rgb()", family: "sRGB", familyId: "rgb",
      text: "rgb(" + color.r + " " + color.g + " " + color.b + ")", inGamut: true, mapped: false,
    },
    {
      id: "hsl", label: "hsl()", family: "HSL", familyId: "hsl",
      text: "hsl(" + hue + " " + sat + "% " + light + "%)\\nhsla(" + hue + ", " + sat + "%, " + light + "%, " + alpha + ")",
      inGamut: true, mapped: false,
    },
    {
      id: "oklch", label: "oklch()", family: "OKLCH", familyId: "oklch",
      text: "oklch(0.55 0.19 20.5)", inGamut: false, mapped: true,
    },
    {
      id: "display-p3", label: "color(display-p3)", family: "Wide gamut", familyId: "wide",
      text: "color(display-p3 0.6667 0.1333 0.2)", inGamut: false, mapped: false,
    },
  ];
}

export function formatAll(color) {
  return rowsFor(color && typeof color === "object" ? color : makeColor(0, 0, 0, 255));
}

export const registry = rowsFor(makeColor(0, 0, 0, 255)).map((row) => ({
  id: row.id, label: row.label, family: row.family, familyId: row.familyId,
}));
`;

const FONT_STUB = `// Generated by tools/e2e/panel-chromium.mjs at run time. Never committed.
function text(value) {
  return typeof value === "string" ? value : "";
}

function rowsFor(run) {
  const computed = run && run.computed && typeof run.computed === "object" ? run.computed : {};
  return [
    { id: "font-family", label: "font-family", family: "Declared stack", familyId: "declared", text: text(computed.fontFamily) },
    { id: "font-face-src", label: "@font-face src", family: "Font faces", familyId: "font-faces", text: Array.isArray(run.faces) ? run.faces.map((face) => text(face.src)).filter(Boolean).join("\\n") : "" },
    { id: "font-style", label: "font-style", family: "Declared style", familyId: "declared", text: text(computed.fontStyle) },
    { id: "font-weight", label: "font-weight", family: "Declared style", familyId: "declared", text: text(computed.fontWeight) },
    { id: "font-stretch", label: "font-stretch", family: "Declared style", familyId: "declared", text: text(computed.fontStretch) },
    { id: "font-size", label: "font-size", family: "Metrics", familyId: "metrics", text: text(computed.fontSize) },
    { id: "line-height", label: "line-height", family: "Metrics", familyId: "metrics", text: text(computed.lineHeight) },
    { id: "letter-spacing", label: "letter-spacing", family: "Metrics", familyId: "metrics", text: text(computed.letterSpacing) },
    { id: "word-spacing", label: "word-spacing", family: "Metrics", familyId: "metrics", text: text(computed.wordSpacing) },
    { id: "font-feature-settings", label: "font-feature-settings", family: "Features", familyId: "features", text: text(computed.fontFeatureSettings) },
    { id: "font-variation-settings", label: "font-variation-settings", family: "Features", familyId: "features", text: text(computed.fontVariationSettings) },
    { id: "font-synthesis", label: "font-synthesis", family: "Features", familyId: "features", text: "<b data-html-probe>weight style</b>" },
    { id: "color", label: "color", family: "Paint", familyId: "paint", text: text(computed.color) },
  ];
}

export function formatFontAll(run, context) {
  void context;
  return rowsFor(run);
}

export const fontRegistry = rowsFor({ computed: {} }).map((row) => ({
  id: row.id, label: row.label, family: row.family, familyId: row.familyId,
}));
`;

const BACKGROUND_STUB = `// Generated by tools/e2e/panel-chromium.mjs at run time. Never committed.
// Contract-shaped state service: rbx:get-state / rbx:set-on + storage.session, no picker.
const STUB_KEY = "rbx:stub";
const STATE_KEY = "rbx:state";

async function readStub() {
  const got = await chrome.storage.session.get(STUB_KEY);
  return got[STUB_KEY] ?? { on: false, everOn: false };
}

function stateFor(stub, tabId) {
  if (stub.on) return { on: true, tabId, surface: "tab" };
  const state = { on: false, tabId, surface: "tab" };
  if (stub.reason) state.reason = stub.reason;
  return state;
}

async function writeTabs(on, tabId) {
  await chrome.storage.session.set({ [STATE_KEY]: { tabs: on ? { [String(tabId)]: true } : {} } });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message && message.type;
  if (type !== "rbx:get-state" && type !== "rbx:set-on") return undefined;
  const tabId = sender && sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : 1;
  (async () => {
    const stub = await readStub();
    if (type === "rbx:set-on") {
      const on = message.on === true;
      stub.everOn = stub.everOn === true || on;
      stub.on = on;
      stub.tabId = tabId;
      if (on) delete stub.reason;
      else stub.reason = ${JSON.stringify(OFF_REASON)};
      await chrome.storage.session.set({ [STUB_KEY]: stub });
      await writeTabs(on, tabId);
    }
    sendResponse(stateFor(stub, tabId));
  })().catch((error) => {
    sendResponse({
      on: false,
      tabId,
      surface: "tab",
      reason: "The panel state stub failed: " + (error instanceof Error ? error.message : String(error)),
    });
  });
  return true;
});
`;

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findFiles(dir, predicate, output = []) {
  if (!(await exists(dir))) return output;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await findFiles(path, predicate, output);
    else if (predicate(path)) output.push(path);
  }
  return output;
}

async function copyInto(sourceRelative) {
  const from = join(SOURCE, sourceRelative);
  const to = join(EXTENSION, sourceRelative);
  if (!(await exists(from))) return false;
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
  return true;
}

async function stripMissingManifestReferences(manifest, extensionPath) {
  const stripped = [];
  const missing = async (relativePath) => !(await exists(join(extensionPath, relativePath)));

  if (manifest.icons) {
    const absent = [];
    for (const [size, path] of Object.entries(manifest.icons)) if (await missing(path)) absent.push(size);
    if (absent.length > 0) {
      delete manifest.icons;
      stripped.push(`icons (${absent.join(",")})`);
    }
  }
  if (manifest.action?.default_icon) {
    const absent = [];
    for (const [size, path] of Object.entries(manifest.action.default_icon)) if (await missing(path)) absent.push(size);
    if (absent.length > 0) {
      delete manifest.action.default_icon;
      stripped.push(`action.default_icon (${absent.join(",")})`);
    }
  }
  if (Array.isArray(manifest.content_scripts)) {
    const kept = [];
    for (const entry of manifest.content_scripts) {
      const files = [...(entry.js ?? []), ...(entry.css ?? [])];
      const absent = [];
      for (const path of files) if (await missing(path)) absent.push(path);
      if (absent.length > 0) stripped.push(`content_scripts (${absent.join(",")})`);
      else kept.push(entry);
    }
    if (kept.length > 0) manifest.content_scripts = kept;
    else delete manifest.content_scripts;
  }
  if (manifest.action?.default_popup && (await missing(manifest.action.default_popup))) {
    delete manifest.action.default_popup;
    stripped.push("action.default_popup");
  }
  return stripped;
}

async function assembleExtension(canonicalManifest) {
  await rm(EXTENSION, { recursive: true, force: true });
  await mkdir(join(EXTENSION, "src/lib"), { recursive: true });

  const required = [PANEL_PAGE, "src/panel.css", "src/panel.js", "src/lib/messages.js"];
  for (const path of required) {
    if (!(await exists(join(SOURCE, path)))) {
      throw new Error(`panel source ${SOURCE} is missing ${path}; nothing was launched.`);
    }
    await copyInto(path);
  }
  const copied = [...required];
  for (const directory of ["src/ui", "src/assets"]) {
    if (await copyInto(directory)) copied.push(`${directory}/**`);
  }
  if (await copyInto("src/lib")) copied.push("src/lib/**");
  if (await copyInto("icons")) copied.push("icons/**");

  await mkdir(join(EXTENSION, "src/color"), { recursive: true });
  await mkdir(join(EXTENSION, "src/font"), { recursive: true });
  await writeFile(join(EXTENSION, "src/color/index.js"), COLOR_STUB);
  await writeFile(join(EXTENSION, "src/font/index.js"), FONT_STUB);
  await writeFile(join(EXTENSION, "src/background.js"), BACKGROUND_STUB);

  const manifest = structuredClone(canonicalManifest);
  const stripped = await stripMissingManifestReferences(manifest, EXTENSION);
  await writeFile(join(EXTENSION, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const canonicalCsp = canonicalManifest.content_security_policy?.extension_pages ?? "";
  const csp = manifest.content_security_policy?.extension_pages ?? "";
  if (!canonicalCsp.includes("default-src 'none'") || !canonicalCsp.includes("connect-src 'none'")) {
    throw new Error(`canonical manifest CSP is not the offline panel CSP: ${JSON.stringify(canonicalCsp)}`);
  }
  if (csp !== canonicalCsp) throw new Error("scratch manifest changed the canonical extension_pages CSP");
  if (!manifest.permissions?.includes("storage")) throw new Error("scratch manifest lost the storage permission");
  if (!manifest.commands?.["toggle-picker"]) throw new Error("scratch manifest lost the toggle-picker command");
  if (manifest.side_panel?.default_path !== PANEL_PAGE) throw new Error("scratch manifest lost the panel page");

  const woff2 = await findFiles(EXTENSION, (path) => /\.woff2$/i.test(path));
  if (woff2.length === 0) {
    throw new Error(`the panel sources ship no .woff2 file (looked under ${join(SOURCE, "src/assets")})`);
  }

  return {
    source: SOURCE,
    copied,
    stripped,
    csp,
    permissions: manifest.permissions,
    commands: Object.keys(manifest.commands ?? {}),
    woff2: woff2.map((path) => relative(EXTENSION, path)).sort(),
  };
}

// ── CDP over --remote-debugging-pipe ─────────────────────────────────────────────────────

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

  send(method, params = {}, sessionId, timeoutMs = 20_000) {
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

async function waitFor(fn, label, timeoutMs = 12_000) {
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
    await mkdir(PROFILE_ROOT, { recursive: true });
    const profile = join(PROFILE_ROOT, `profile-${process.pid}-${Date.now()}`);
    await mkdir(profile, { recursive: true });
    const args = [
      "--headless=new",
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--no-pings",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--window-size=1200,900",
      "--force-device-scale-factor=1",
      "about:blank",
    ];
    const child = spawn(CHROMIUM, args, {
      env: { ...process.env, TMPDIR: TMP },
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      detached: true,
    });
    const stderr = { text: "" };
    child.stderr.on("data", (data) => {
      stderr.text = tail(stderr.text + data);
    });
    const cdp = new PipeCdp(child.stdio[3], child.stdio[4]);
    const browser = new Browser(child, cdp, stderr, profile);
    try {
      const version = await cdp.send("Browser.getVersion", {}, undefined, 20_000);
      browser.product = version.product;
      const loaded = await cdp.send("Extensions.loadUnpacked", { path: extensionPath }, undefined, 30_000);
      browser.extensionId = loaded.id;
      return browser;
    } catch (error) {
      await browser.close();
      throw new Error(
        `Chromium could not load ${extensionPath}: ${error instanceof Error ? error.message : String(error)}\n${stderr.text}`,
      );
    }
  }

  constructor(child, cdp, stderr, profile) {
    this.child = child;
    this.cdp = cdp;
    this.stderr = stderr;
    this.profile = profile;
    this.product = "";
    this.extensionId = "";
    this.panel = null;
    this.requests = [];
    this.responses = new Map();
    this.failures = [];
    this.consoleErrors = [];
    this.exceptions = [];
    this.cspViolations = [];
    this.cdp.on((message) => {
      if (message.sessionId !== this.panel) return;
      const params = message.params ?? {};
      if (message.method === "Network.requestWillBeSent") {
        this.requests.push({
          requestId: params.requestId,
          url: params.request?.url ?? "",
          type: params.type ?? "",
          method: params.request?.method ?? "",
        });
        return;
      }
      if (message.method === "Network.responseReceived") {
        this.responses.set(params.requestId, params.response?.status ?? null);
        return;
      }
      if (message.method === "Network.loadingFailed") {
        this.failures.push({
          requestId: params.requestId,
          errorText: params.errorText ?? "",
          blockedReason: params.blockedReason ?? null,
          csp: params.blockedReason === "csp" || /content security policy/i.test(params.errorText ?? ""),
        });
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = params.exceptionDetails ?? {};
        this.exceptions.push(details.exception?.description ?? details.text ?? "unknown exception");
        return;
      }
      if (message.method === "Runtime.consoleAPICalled" && params.type === "error") {
        const text = (params.args ?? [])
          .map((arg) => arg.value ?? arg.description ?? arg.type ?? "")
          .join(" ");
        this.consoleErrors.push(text);
        if (/content security policy|refused to (load|execute|apply)/i.test(text)) this.cspViolations.push(text);
        return;
      }
      if (message.method === "Log.entryAdded") {
        const entry = params.entry ?? {};
        const text = `${entry.text ?? ""} ${entry.url ?? ""}`.trim();
        if (/content security policy/i.test(text)) this.cspViolations.push(text);
        if (entry.level === "error") this.consoleErrors.push(text);
      }
    });
  }

  async attach(targetId, where) {
    const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await this.cdp.send("Runtime.enable", {}, sessionId);
    await this.cdp.send("Log.enable", {}, sessionId).catch(() => undefined);
    return sessionId;
  }

  async targets() {
    return (await this.cdp.send("Target.getTargets", { filter: [{}] })).targetInfos;
  }

  async openPanel() {
    const url = `chrome-extension://${this.extensionId}/${PANEL_PAGE}`;
    const { targetId } = await this.cdp.send("Target.createTarget", { url: "about:blank" });
    this.panelTargetId = targetId;
    this.panel = await this.attach(targetId, "panel");
    await this.cdp.send("Page.enable", {}, this.panel);
    await this.cdp.send("Network.enable", {}, this.panel);
    await this.cdp.send("Page.navigate", { url }, this.panel);
    return url;
  }

  async evaluate(expression, timeoutMs = 20_000) {
    const result = await this.cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      this.panel,
      timeoutMs,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "evaluation failed");
    }
    return result.result?.value;
  }

  waitForPanel(expression, label, timeoutMs = 12_000) {
    return waitFor(() => this.evaluate(expression), label, timeoutMs);
  }

  async setViewport(width, height, { touch = false, mobile = false } = {}) {
    await this.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width,
        height,
        deviceScaleFactor: 1,
        mobile,
        screenWidth: width,
        screenHeight: height,
      },
      this.panel,
    );
    await this.cdp.send(
      "Emulation.setTouchEmulationEnabled",
      touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
      this.panel,
    );
    await sleep(150);
    await this.evaluate("document.fonts.ready.then(() => true)", 20_000);
    await this.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  }

  async screenshot(file) {
    const metrics = await this.cdp.send("Page.getLayoutMetrics", {}, this.panel);
    const size = metrics.cssContentSize ?? metrics.contentSize ?? { width: 0, height: 0 };
    const width = Math.max(1, Math.min(2000, Math.ceil(size.width)));
    const height = Math.max(1, Math.min(6000, Math.ceil(size.height)));
    const { data } = await this.cdp.send(
      "Page.captureScreenshot",
      {
        format: "png",
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: 1 },
      },
      this.panel,
    );
    const png = Buffer.from(data, "base64");
    check(
      png.length > 100 && png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      `screenshot ${file} is not a non-empty PNG (${png.length} bytes)`,
    );
    await writeFile(file, png);
    return file;
  }

  async trustedClick(point) {
    const x = Math.round(point.x);
    const y = Math.round(point.y);
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, this.panel);
    await this.cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x, y, button: "left", clickCount: 1 },
      this.panel,
    );
    await this.cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x, y, button: "left", clickCount: 1 },
      this.panel,
    );
  }

  async close() {
    try {
      process.kill(-this.child.pid, "SIGTERM");
    } catch {
      // already gone
    }
    await Promise.race([once(this.child, "exit").catch(() => undefined), sleep(4000)]);
    try {
      process.kill(-this.child.pid, "SIGKILL");
    } catch {
      // already gone
    }
    await rm(this.profile, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ── Assertions ───────────────────────────────────────────────────────────────────────────

const steps = [];
const screenshots = [];
const limitations = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function step(id, title, fn) {
  try {
    const detail = await fn();
    steps.push({ id, title, ok: true, detail: detail ?? "" });
    log(`PASS ${id} ${title}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    steps.push({ id, title, ok: false, detail });
    log(`FAIL ${id} ${title}: ${detail}`);
  }
}

function rgbOf(css) {
  const match = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(String(css));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function samePixel(actual, expected, label) {
  const a = actual ?? [];
  check(
    a.length >= 3 && a[0] === expected[0] && a[1] === expected[1] && a[2] === expected[2],
    `${label}: canvas holds ${JSON.stringify(actual)}, expected ${JSON.stringify([...expected, 255])}`,
  );
  check(a.length === 4 && a[3] === 255, `${label}: canvas alpha ${a[3]}, expected 255`);
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────

let fatal = null;
let browser = null;
let panelUrl = "";
let assembled = null;
const canonicalManifest = JSON.parse(await readFile(join(WORKTREE, "manifest.json"), "utf8"));

try {
  await mkdir(TMP, { recursive: true });
  await rm(SHOTS, { recursive: true, force: true });
  await mkdir(SHOTS, { recursive: true });
  await mkdir(PROFILE_ROOT, { recursive: true });
  await rm(RESULT_PATH, { force: true });
  assembled = await assembleExtension(canonicalManifest);
  log(`scratch extension assembled from ${SOURCE}`);
  log(`stubs: src/color/index.js, src/font/index.js, src/background.js; fonts: ${assembled.woff2.join(", ")}`);

  browser = await Browser.launch(EXTENSION);
  log(`${browser.product}; extension ${browser.extensionId}`);
  panelUrl = await browser.openPanel();
  await browser.setViewport(420, 900);
  await browser.waitForPanel(
    'document.readyState === "complete" && Boolean(document.querySelector("[data-result]"))',
    "panel document",
    20_000,
  );
  await browser.waitForPanel('document.body.dataset.pickerState !== undefined', "panel first render");
  await browser.waitForPanel("document.fonts.ready.then(() => true)", "interface font ready", 20_000);

  // A short wait for the extension service worker target; the panel works even if the worker
  // is not listed yet, because its first message wakes it.
  await waitFor(
    async () =>
      (await browser.targets()).some(
        (target) => target.type === "service_worker" && target.url.startsWith(`chrome-extension://${browser.extensionId}/`),
      ),
    "extension service worker",
    10_000,
  ).then(
    () => log("service worker target is up"),
    () => log("service worker target not listed yet; continuing (panel messages wake it)"),
  );

  const origin = `chrome-extension://${browser.extensionId}`;
  await browser.cdp.send("Browser.grantPermissions", {
    origin,
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  await browser.cdp.send("Page.bringToFront", {}, browser.panel);

  const state = () =>
    browser.evaluate(`(() => ({
      bodyState: document.body.dataset.pickerState ?? null,
      checked: document.querySelector("[data-picker-toggle]")?.checked === true,
      switchWord: document.querySelector("[data-switch-word]")?.textContent?.trim() ?? "",
      status: document.querySelector("[data-panel-status]")?.textContent?.trim() ?? "",
      off: Boolean(document.querySelector(".off-state")),
      empty: Boolean(document.querySelector(".empty")),
      pixel: Boolean(document.querySelector(".pixel-result")),
      font: Boolean(document.querySelector(".font-result")),
      error: Boolean(document.querySelector(".error-result")),
      offReason: document.querySelector(".off-reason")?.textContent?.trim() ?? null,
      offInstructions: document.querySelector(".off-instructions")?.textContent?.trim() ?? null,
    }))()`);

  async function setLast(result, label) {
    await browser.evaluate(
      `chrome.storage.session.set({ "rbx:last": ${JSON.stringify(result)} }).then(() => true)`,
    );
    await browser.waitForPanel(
      `document.querySelector(".pixel-result, .font-result, .error-result") !== null`,
      label,
    );
  }

  async function clearLast() {
    await browser.evaluate('chrome.storage.session.remove("rbx:last").then(() => true)');
    await browser.waitForPanel(
      '!document.querySelector(".pixel-result, .font-result, .error-result")',
      "cleared last result",
    );
  }

  async function openAllDetails() {
    await browser.evaluate(
      '(() => { for (const details of document.querySelectorAll("details")) details.open = true; return true; })()',
    );
    await sleep(100);
  }

  async function clickToggle() {
    await browser.evaluate('document.querySelector("[data-picker-toggle]").click(), true');
  }

  async function copyRow(expected) {
    const locator = `(() => {
      const row = [...document.querySelectorAll("li.row")].find(
        (item) => item.querySelector("code.value, pre.value")?.textContent === ${JSON.stringify(expected)},
      );
      if (!row) return null;
      const button = row.querySelector("button.copy");
      if (!button || button.disabled) return null;
      button.scrollIntoView({ block: "center", inline: "nearest" });
      const rect = button.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    })()`;
    await browser.waitForPanel(locator, `copy button for ${JSON.stringify(expected).slice(0, 40)}`);
    await sleep(120);
    const rect = await browser.evaluate(locator);
    check(rect.width > 0 && rect.height > 0, `copy button collapsed: ${JSON.stringify(rect)}`);
    check(
      rect.y >= 0 && rect.y + rect.height <= (await browser.evaluate("innerHeight")),
      `copy button ${JSON.stringify(rect)} is outside the ${await browser.evaluate("innerHeight")} px viewport`,
    );
    await browser.trustedClick({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    const indicator = await browser.waitForPanel(
      `(() => {
        const row = [...document.querySelectorAll("li.row")].find(
          (item) => item.querySelector("code.value, pre.value")?.textContent === ${JSON.stringify(expected)},
        );
        if (!row) return null;
        const button = row.querySelector("button.copy");
        const text = row.querySelector(".copy-text")?.textContent?.trim() ?? "";
        if (!/copied/i.test(text)) return null;
        return {
          text,
          state: button?.dataset.copyState ?? null,
          visible: (button?.getClientRects()?.length ?? 0) > 0,
          ariaLabel: button?.getAttribute("aria-label") ?? null,
        };
      })()`,
      "visible Copied feedback",
    );
    const clipboard = await browser.evaluate(
      "navigator.clipboard.readText().then((value) => ({ ok: true, value }), (error) => ({ ok: false, message: String(error && error.message || error) }))",
    );
    check(clipboard.ok, `navigator.clipboard.readText() failed: ${clipboard.message}`);
    return { clipboard: clipboard.value, expected, indicator, rect };
  }

  // ── S1: shell and initial off state ───────────────────────────────────────────────────
  await step("S1", "panel shell renders the off state and local-only assets", async () => {
    const shell = await browser.evaluate(`(() => {
      const toggle = document.querySelector("input[data-picker-toggle]");
      const announce = document.querySelector("[data-announce]");
      const scripts = [...document.scripts];
      const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
      return {
        brand: document.body.innerText.slice(0, 600),
        toggle: toggle ? {
          type: toggle.type,
          checked: toggle.checked,
          label: toggle.labels?.[0]?.innerText?.trim() ?? "",
          labelRect: toggle.labels?.[0]
            ? (() => { const rect = toggle.labels[0].getBoundingClientRect(); return { width: rect.width, height: rect.height }; })()
            : null,
        } : null,
        announce: announce ? {
          live: announce.getAttribute("aria-live"),
          atomic: announce.getAttribute("aria-atomic"),
          cls: announce.className,
        } : null,
        resultTag: document.querySelector("[data-result]")?.tagName ?? null,
        offText: document.querySelector(".off-state")?.innerText ?? "",
        offReason: document.querySelector(".off-reason")?.textContent?.trim() ?? null,
        offInstructions: document.querySelector(".off-instructions")?.textContent?.trim() ?? null,
        inlineScripts: scripts.filter((script) => !script.src).length,
        styleTags: document.querySelectorAll("style").length,
        styleAttrs: document.querySelectorAll("[style]").length,
        scripts: scripts.map((script) => ({ src: script.src, type: script.type })),
        links: links.map((link) => link.href),
        rose: getComputedStyle(document.documentElement).getPropertyValue("--rose").trim(),
        bodyFamily: getComputedStyle(document.body).fontFamily,
        background: getComputedStyle(document.documentElement).backgroundColor,
        width: innerWidth,
      };
    })()`);
    const now = await state();
    check(now.bodyState === "off", `body data-picker-state is ${JSON.stringify(now.bodyState)}`);
    check(now.checked === false, "the picker switch is checked while off");
    check(shell.toggle?.type === "checkbox", `switch type is ${shell.toggle?.type}`);
    check(/picker/i.test(shell.toggle?.label ?? ""), `switch has no visible label: ${JSON.stringify(shell.toggle?.label)}`);
    check(
      (shell.toggle?.labelRect?.width ?? 0) > 0 && (shell.toggle?.labelRect?.height ?? 0) > 0,
      `the switch label has no visible box: ${JSON.stringify(shell.toggle?.labelRect)}`,
    );
    check(/off/i.test(now.switchWord), `switch word is ${JSON.stringify(now.switchWord)}`);
    check(/off/i.test(now.status), `status is ${JSON.stringify(now.status)}`);
    check(now.off === true, "no .off-state rendered on load");
    check(/turn it on|turn on|switch/i.test(shell.offText), `off instructions missing: ${JSON.stringify(shell.offText.slice(0, 160))}`);
    check(/switch above|toolbar/i.test(shell.offInstructions ?? ""), `off-instructions text: ${JSON.stringify(shell.offInstructions)}`);
    check(shell.resultTag === "MAIN", `[data-result] is <${shell.resultTag}>, expected <main>`);
    check(/rosebutton/i.test(shell.brand) && /fonts & colors/i.test(shell.brand), "header brand is incomplete");
    check(shell.announce?.live === "polite" && shell.announce?.atomic === "true", `announcer attributes: ${JSON.stringify(shell.announce)}`);
    check(shell.inlineScripts === 0, `${shell.inlineScripts} inline script element(s)`);
    check(shell.styleTags === 0, `${shell.styleTags} <style> element(s)`);
    check(shell.styleAttrs === 0, `${shell.styleAttrs} style attribute(s)`);
    check(shell.scripts.length === 1 && /\/src\/panel\.js$/.test(shell.scripts[0].src), `scripts: ${JSON.stringify(shell.scripts)}`);
    check(shell.scripts[0].type === "module", "panel.js is not a module script");
    check(shell.links.length === 1 && /\/src\/panel\.css$/.test(shell.links[0]), `stylesheets: ${JSON.stringify(shell.links)}`);
    check(shell.rose.length > 0, "the rosebutton --rose token is missing (panel.css did not load)");
    const file = await browser.screenshot(join(SHOTS, "state-off-420x900.png"));
    screenshots.push(file);
    return `off at ${shell.width}px, brand/announcer/link/script checks pass, rose=${shell.rose}, background=${shell.background}, screenshot ${file}`;
  });

  // ── S2: interface font is bundled and loaded ──────────────────────────────────────────
  await step("S2", "interface font is the bundled JetBrainsMonoNL Nerd Font Mono", async () => {
    const fontInfo = await browser.evaluate(`(() => {
      const faces = [...document.fonts].map((face) => ({
        family: face.family,
        style: face.style,
        weight: face.weight,
        status: face.status,
        unicodeRange: face.unicodeRange,
      }));
      return {
        bodyFamily: getComputedStyle(document.body).fontFamily,
        htmlFamily: getComputedStyle(document.documentElement).fontFamily,
        check: document.fonts.check('16px "JetBrainsMonoNL Nerd Font Mono"'),
        status: document.fonts.status,
        faces,
        resources: performance.getEntriesByType("resource")
          .filter((entry) => /\\.woff2(?:\\?|$)/i.test(entry.name))
          .map((entry) => entry.name),
      };
    })()`);
    await browser.waitForPanel("document.fonts.ready.then(() => true)", "document.fonts.ready", 20_000);

    const first = unquote(fontInfo.bodyFamily.split(",")[0]);
    check(first === FONT_FAMILY, `body font-family starts with ${JSON.stringify(first)}, expected ${JSON.stringify(FONT_FAMILY)}`);
    check(fontInfo.check === true, "document.fonts.check() is false for the interface font");
    check(fontInfo.status === "loaded", `document.fonts.status is ${JSON.stringify(fontInfo.status)}`);
    const faces = fontInfo.faces.filter((face) => unquote(face.family) === FONT_FAMILY);
    check(faces.length > 0, `no FontFace for ${FONT_FAMILY}: ${JSON.stringify(fontInfo.faces)}`);
    const errored = faces.filter((face) => face.status === "error");
    check(errored.length === 0, `FontFace status error: ${JSON.stringify(errored)}`);
    const loaded = faces.filter((face) => face.status === "loaded");
    check(loaded.length > 0, `no loaded FontFace for ${FONT_FAMILY}: ${JSON.stringify(faces)}`);

    const woff2 = browser.requests.filter(
      (request) => request.url.startsWith(`${origin}/`) && /\.woff2(?:$|\?)/i.test(request.url),
    );
    check(
      woff2.length > 0,
      `no chrome-extension-origin .woff2 request was observed (required: the bundled url() must win over local()); requests: ${JSON.stringify(
        browser.requests.map((request) => request.url),
      )}`,
    );
    for (const request of woff2) {
      const status = browser.responses.get(request.requestId);
      check(
        status === undefined || (status >= 200 && status < 400),
        `font request ${request.url} returned HTTP ${status}`,
      );
    }

    const faceRules = await browser.evaluate(`(() => {
      const rules = [];
      const walk = (list) => {
        for (const rule of list) {
          if (rule.type === CSSRule.FONT_FACE_RULE) rules.push(rule.cssText);
          else if (rule.cssRules) walk(rule.cssRules);
          else if (rule.styleSheet) {
            try { walk(rule.styleSheet.cssRules); } catch (error) { rules.push("UNREADABLE " + String(error)); }
          }
        }
      };
      for (const sheet of document.styleSheets) {
        try { walk(sheet.cssRules); } catch (error) { rules.push("UNREADABLE " + String(error)); }
      }
      return rules;
    })()`);
    const interfaceFaces = faceRules.filter((rule) => rule.includes(FONT_FAMILY));
    check(interfaceFaces.length > 0, "the panel stylesheet has no @font-face for the interface font");
    check(
      interfaceFaces.every((rule) => !/local\(/i.test(rule) || rule.indexOf("url(") < rule.indexOf("local(")),
      `an interface @font-face prefers local() over the bundled url(): ${JSON.stringify(interfaceFaces[0].slice(0, 220))}`,
    );

    return `body=${JSON.stringify(fontInfo.bodyFamily)}; check=${fontInfo.check}; statuses=${JSON.stringify(
      faces.map((face) => `${face.weight}:${face.status}`),
    )}; ${woff2.length} extension-origin .woff2 request(s): ${woff2.map((request) => request.url.split("/src/")[1] ?? request.url).join(", ")}`;
  });

  // ── S3: switch on → empty gesture instructions ───────────────────────────────────────
  await step("S3", "turning the picker on shows the empty gesture instructions", async () => {
    await clearLast();
    await clickToggle();
    await browser.waitForPanel('document.body.dataset.pickerState === "on"', "picker on state");
    await browser.waitForPanel('document.querySelector(".empty") !== null', "empty state");
    const now = await state();
    const empty = await browser.evaluate(`(() => {
      const node = document.querySelector(".empty");
      return node ? { text: node.innerText, cls: node.className } : null;
    })()`);
    check(now.checked === true, "the switch is not checked while on");
    check(/on/i.test(now.switchWord), `switch word is ${JSON.stringify(now.switchWord)}`);
    check(/on for this tab/i.test(now.status), `status is ${JSON.stringify(now.status)}`);
    check(empty !== null, "no .empty rendered when on with no result");
    check(/select text|select/i.test(empty.text), `empty state does not explain selecting text: ${JSON.stringify(empty.text)}`);
    check(/click/i.test(empty.text), `empty state does not explain clicking: ${JSON.stringify(empty.text)}`);
    check(!/pixel-result|font-result|error-result/.test(empty.cls), `empty state has a result class: ${empty.cls}`);
    const file = await browser.screenshot(join(SHOTS, "state-empty-420x900.png"));
    screenshots.push(file);
    return `on, empty="${empty.text.split("\n")[0]}", screenshot ${file}`;
  });

  // ── S4: pixel result ──────────────────────────────────────────────────────────────────
  await step("S4", "pixel result renders every stub row, gamut badges and a painted swatch", async () => {
    await setLast(PIXEL_RESULT, "pixel result");
    await browser.waitForPanel('document.querySelector(".pixel-result") !== null', "pixel result section");
    await openAllDetails();
    const pixel = await browser.evaluate(`(() => {
      const root = document.querySelector(".pixel-result");
      const swatch = root?.querySelector(".hero canvas.swatch-fill");
      let swatchPixel = null;
      if (swatch) {
        const context = swatch.getContext("2d");
        if (context) swatchPixel = [...context.getImageData(Math.floor(swatch.width / 2), Math.floor(swatch.height / 2), 1, 1).data];
      }
      const values = [...root.querySelectorAll("code.value, pre.value")];
      return {
        classes: root ? [...root.classList] : [],
        hero: root.querySelector(".hero-value")?.textContent?.trim() ?? null,
        heroSub: root.querySelector(".hero-sub")?.textContent?.trim() ?? null,
        point: root.querySelector(".sample-point")?.textContent?.trim() ?? null,
        rows: [...root.querySelectorAll("li.row")].map((row) => {
          const value = row.querySelector("code.value, pre.value");
          return {
            id: row.dataset.rowId ?? null,
            label: row.querySelector(".row-label")?.textContent?.trim() ?? null,
            tag: value?.tagName?.toLowerCase() ?? null,
            value: value?.textContent ?? null,
            copy: Boolean(row.querySelector("button.copy")),
            children: value ? value.children.length : null,
          };
        }),
        families: [...root.querySelectorAll("details.family[data-family-id]")].map((details) => details.dataset.familyId),
        badges: [...root.querySelectorAll(".badge.gamut")].map((badge) => badge.textContent.trim()),
        callouts: [...root.querySelectorAll(".callout")].map((callout) => callout.className),
        swatch: swatch ? { width: swatch.width, height: swatch.height, pixel: swatchPixel } : null,
        styleAttrs: document.querySelectorAll("[style]").length,
        htmlProbe: document.querySelector("[data-html-probe]") !== null,
        valuesWithChildren: values.filter((value) => value.children.length > 0).length,
        details: [...root.querySelectorAll("details.family")].map((details) => details.open),
      };
    })()`);
    check(pixel.classes.includes("result") && pixel.classes.includes("pixel-result"), `root classes: ${JSON.stringify(pixel.classes)}`);
    check(pixel.hero === "#aa2233", `hero value is ${JSON.stringify(pixel.hero)}`);
    check(pixel.heroSub === "rgb(170 34 51)", `hero sub is ${JSON.stringify(pixel.heroSub)}`);
    check(
      /\b240\b/.test(pixel.point ?? "") && /\b180\b/.test(pixel.point ?? "") &&
        /\b480\b/.test(pixel.point ?? "") && /\b360\b/.test(pixel.point ?? "") && /2\s*×/.test(pixel.point ?? ""),
      `sample point line: ${JSON.stringify(pixel.point)}`,
    );
    check(pixel.rows.length === 6, `rendered ${pixel.rows.length} rows, expected 6`);
    const ids = pixel.rows.map((row) => row.id);
    for (const id of ["hex6", "hex8", "rgb", "hsl", "oklch", "display-p3"]) {
      check(ids.includes(id), `row ${id} missing; rows: ${JSON.stringify(pixel.rows.map((row) => row.id))}`);
    }
    for (const row of pixel.rows) {
      check(row.label && row.label.length > 0, `row ${row.id} has no .row-label`);
      check(row.value !== null, `row ${row.id} has no code/pre .value`);
      check(row.children === 0, `row ${row.id} .value contains element children (not plain text)`);
    }
    const hex6 = pixel.rows.find((row) => row.id === "hex6");
    check(hex6.tag === "code", `hex6 uses <${hex6.tag}>, expected <code>`);
    check(hex6.value === "#aa2233", `hex6 value is ${JSON.stringify(hex6.value)}`);
    const hsl = pixel.rows.find((row) => row.id === "hsl");
    check(hsl.tag === "pre", `multiline hsl uses <${hsl.tag}>, expected <pre>`);
    check(hsl.value.includes("\n"), `hsl value is not multiline: ${JSON.stringify(hsl.value)}`);
    const p3 = pixel.rows.find((row) => row.id === "display-p3");
    check(p3.value === "color(display-p3 0.6667 0.1333 0.2)", `display-p3 value is ${JSON.stringify(p3.value)}`);
    check(pixel.rows.filter((row) => row.value !== "").every((row) => row.copy), "a non-empty row has no copy button");
    const familyIds = new Set(pixel.families);
    check(familyIds.size >= 2, `only ${familyIds.size} familyId group(s): ${JSON.stringify([...familyIds])}`);
    check(pixel.badges.includes("out of gamut"), `no out-of-gamut badge: ${JSON.stringify(pixel.badges)}`);
    check(pixel.badges.includes("gamut-mapped"), `no gamut-mapped badge: ${JSON.stringify(pixel.badges)}`);
    check(pixel.swatch !== null, "no .hero canvas.swatch-fill");
    check(pixel.swatch.width > 0 && pixel.swatch.height > 0, `swatch is empty: ${JSON.stringify(pixel.swatch)}`);
    samePixel(pixel.swatch.pixel, [170, 34, 51], "pixel hero swatch");
    check(pixel.styleAttrs === 0, `${pixel.styleAttrs} style attribute(s) after painting the pixel result`);
    check(pixel.valuesWithChildren === 0, `${pixel.valuesWithChildren} .value element(s) contain child elements`);
    check(pixel.htmlProbe === false, "the pixel result injected HTML");
    check(pixel.details.every(Boolean), `closed family details prevent the screenshot: ${JSON.stringify(pixel.details)}`);
    const file = await browser.screenshot(join(SHOTS, "state-pixel-420x900.png"));
    screenshots.push(file);
    return `hero=${pixel.hero}, point="${pixel.point}", ${pixel.rows.length} rows in families ${JSON.stringify([...familyIds])}, badges ${JSON.stringify(pixel.badges)}, swatch ${JSON.stringify(pixel.swatch.pixel)}, screenshot ${file}`;
  });

  // ── S5: real clipboard for a single-line row ──────────────────────────────────────────
  await step("S5", "trusted copy click puts the exact single-line row text on the clipboard", async () => {
    const copied = await copyRow("#aa2233");
    check(/copied/i.test(copied.indicator.text), `button feedback is ${JSON.stringify(copied.indicator.text)}`);
    check(copied.indicator.visible, "the Copied label is not visible");
    const normalized = copied.clipboard.replace(/\r\n/g, "\n");
    check(normalized === "#aa2233", `clipboard holds ${JSON.stringify(copied.clipboard)}, expected "#aa2233"`);
    const file = await browser.screenshot(join(SHOTS, "state-pixel-copied-420x900.png"));
    screenshots.push(file);
    return `clipboard=${JSON.stringify(copied.clipboard)}, feedback=${JSON.stringify(copied.indicator.text)}/${copied.indicator.state}, aria=${JSON.stringify(copied.indicator.ariaLabel)}, screenshot ${file}`;
  });

  // ── S6: real clipboard for the multiline row ─────────────────────────────────────────
  await step("S6", "trusted copy click puts the exact multi-line row text on the clipboard", async () => {
    const expected = await browser.evaluate(
      'document.querySelector(".pixel-result li.row pre.value")?.textContent ?? null',
    );
    check(typeof expected === "string" && expected.includes("\n"), `multi-line candidate is ${JSON.stringify(expected)}`);
    const copied = await copyRow(expected);
    check(
      copied.clipboard === expected,
      `clipboard holds ${JSON.stringify(copied.clipboard)}, expected ${JSON.stringify(expected)}`,
    );
    check(/copied/i.test(copied.indicator.text) && copied.indicator.visible, `feedback: ${JSON.stringify(copied.indicator)}`);
    return `clipboard matches the ${expected.split("\n").length}-line row exactly (${JSON.stringify(expected)}), feedback=${JSON.stringify(copied.indicator.text)}`;
  });

  // ── S7: two-run font result ──────────────────────────────────────────────────────────
  await step("S7", "two-run font result renders both runs, declared stacks, notes and run colors", async () => {
    await setLast(FONT_RESULT, "font result");
    await browser.waitForPanel('document.querySelector(".font-result") !== null', "font result section");
    await openAllDetails();
    const fontUi = await browser.evaluate(`(() => {
      const root = document.querySelector(".font-result");
      const runs = [...root.querySelectorAll("section.font-run")].map((run) => {
        const canvas = run.querySelector(".run-color canvas.swatch-fill");
        let colorPixel = null;
        if (canvas) {
          const context = canvas.getContext("2d");
          if (context) colorPixel = [...context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data];
        }
        return {
          heading: run.querySelector(".run-heading")?.textContent?.trim() ?? null,
          rendered: run.querySelector(".rendered-family")?.textContent?.trim() ?? null,
          declared: run.querySelector(".declared-stack")?.textContent?.trim() ?? null,
          sample: run.querySelector(".run-sample")?.textContent?.trim() ?? null,
          note: run.querySelector(".run-note")?.textContent?.trim() ?? null,
          colorValue: run.querySelector(".run-color code.value, .run-color pre.value")?.textContent?.trim() ?? null,
          colorCanvas: canvas ? { width: canvas.width, height: canvas.height, pixel: colorPixel } : null,
          rows: run.querySelectorAll("li.row").length,
        };
      });
      return {
        classes: [...root.classList],
        sample: root.querySelector(".selection-sample")?.textContent ?? null,
        reportNotes: root.querySelector(".report-notes")?.innerText ?? null,
        runs,
        families: [...root.querySelectorAll("details.family[data-family-id]")].map((details) => details.dataset.familyId),
        styleAttrs: document.querySelectorAll("[style]").length,
      };
    })()`);
    check(fontUi.classes.includes("result") && fontUi.classes.includes("font-result"), `root classes: ${JSON.stringify(fontUi.classes)}`);
    check((fontUi.sample ?? "").includes("Rosebutton reads the selected text."), `selection sample is ${JSON.stringify(fontUi.sample)}`);
    check(fontUi.runs.length === 2, `rendered ${fontUi.runs.length} font runs, expected 2`);
    const [first, second] = fontUi.runs;
    check(/run 1/i.test(first.heading ?? ""), `first run heading: ${JSON.stringify(first.heading)}`);
    check(/run 2/i.test(second.heading ?? ""), `second run heading: ${JSON.stringify(second.heading)}`);
    check(first.rendered === FONT_FAMILY, `run 1 rendered family is ${JSON.stringify(first.rendered)}`);
    check(second.rendered === "Georgia", `run 2 rendered family is ${JSON.stringify(second.rendered)}`);
    check(first.declared.includes(FONT_FAMILY), `run 1 declared stack is ${JSON.stringify(first.declared)}`);
    check(second.declared.includes("Georgia"), `run 2 declared stack is ${JSON.stringify(second.declared)}`);
    check(first.sample.includes("Rosebutton"), `run 1 sample is ${JSON.stringify(first.sample)}`);
    check((second.note ?? "").toLowerCase().includes("locally installed"), `run 2 note is ${JSON.stringify(second.note)}`);
    check((fontUi.reportNotes ?? "").includes("block boundary"), `report notes are ${JSON.stringify(fontUi.reportNotes)}`);
    check(first.colorValue === "rgb(238 240 246)", `run 1 color value is ${JSON.stringify(first.colorValue)}`);
    check(second.colorValue === "rgb(243 197 98)", `run 2 color value is ${JSON.stringify(second.colorValue)}`);
    check(first.colorCanvas !== null && second.colorCanvas !== null, "a run has no .run-color canvas.swatch-fill");
    samePixel(first.colorCanvas.pixel, rgbOf(first.colorValue), "run 1 color swatch");
    samePixel(second.colorCanvas.pixel, rgbOf(second.colorValue), "run 2 color swatch");
    check(new Set(fontUi.families).size >= 2, `font run families: ${JSON.stringify(fontUi.families)}`);
    check(first.rows > 0 && second.rows > 0, `font runs have no definition rows: ${first.rows}/${second.rows}`);
    check(fontUi.styleAttrs === 0, `${fontUi.styleAttrs} style attribute(s) after the font result`);
    const file = await browser.screenshot(join(SHOTS, "state-font-two-runs-420x900.png"));
    screenshots.push(file);
    return `runs: ${JSON.stringify(fontUi.runs.map((run) => ({ rendered: run.rendered, declared: run.declared, color: run.colorValue, rows: run.rows })))}, swatches ${JSON.stringify(first.colorCanvas.pixel)}/${JSON.stringify(second.colorCanvas.pixel)}, screenshot ${file}`;
  });

  // ── S8: values are text, empty values are explicit ───────────────────────────────────
  await step("S8", "empty values and HTML-shaped values are rendered as text", async () => {
    const safety = await browser.evaluate(`(() => {
      const root = document.querySelector(".font-result");
      const rows = [...root.querySelectorAll("li.row")];
      const empty = rows.filter((row) => row.dataset.empty === "true").map((row) => ({
        id: row.dataset.rowId,
        value: row.querySelector("code.value, pre.value")?.textContent ?? null,
        disabledCopy: Boolean(row.querySelector("button.copy")?.disabled),
        copyText: row.querySelector(".copy-text")?.textContent?.trim() ?? null,
      }));
      const probeRow = rows.find((row) => row.dataset.rowId === "font-synthesis");
      const multiline = [...root.querySelectorAll("li.row pre.value")].map((value) => value.textContent ?? "");
      return {
        multiline,
        empty,
        probesInDom: document.querySelectorAll("[data-html-probe]").length,
        probeLiteral: probeRow?.querySelector("code.value, pre.value")?.textContent ?? null,
        probeChildren: probeRow?.querySelector("code.value, pre.value")?.children?.length ?? null,
        valueChildren: [...root.querySelectorAll("code.value, pre.value")].filter((value) => value.children.length > 0).length,
        rowCount: rows.length,
      };
    })()`);
    check(safety.empty.length >= 1, `no row with data-empty=true among ${safety.rowCount} rows`);
    for (const row of safety.empty) {
      check(
        row.value === "Not applicable" || row.value === "" || row.value === "\u2014",
        `empty row ${row.id} shows ${JSON.stringify(row.value)}`,
      );
      check(row.disabledCopy === true, `empty row ${row.id} has an enabled copy button`);
    }
    check(safety.probesInDom === 0, `${safety.probesInDom} element(s) were created from HTML-shaped values`);
    check(
      typeof safety.probeLiteral === "string" && safety.probeLiteral.includes("<b data-html-probe>weight style</b>"),
      `HTML-shaped value was not kept literal: ${JSON.stringify(safety.probeLiteral)}`,
    );
    check(safety.probeChildren === 0, `HTML-shaped value has ${safety.probeChildren} child element(s)`);
    check(safety.valueChildren === 0, `${safety.valueChildren} .value element(s) have child elements`);
    check(
      safety.multiline.some((value) => value.includes('"wght" 600') && value.includes("\n")),
      `no multi-line font row rendered as <pre>: ${JSON.stringify(safety.multiline)}`,
    );
    return `empty rows=${JSON.stringify(safety.empty)}, ${safety.multiline.length} multi-line <pre> value(s) including font-variation-settings, probe kept literal and inert, rowCount=${safety.rowCount}`;
  });

  // ── S9: amber cannot-determine ───────────────────────────────────────────────────────
  await step("S9", "a cannot-determine error renders amber", async () => {
    await setLast(ERROR_CANNOT_DETERMINE, "cannot-determine error");
    await browser.waitForPanel('document.querySelector(".error-result .callout.tone-warn") !== null', "amber callout");
    const errorUi = await browser.evaluate(`(() => {
      const root = document.querySelector(".error-result");
      return {
        classes: root ? [...root.classList] : [],
        warn: root?.querySelector(".callout.tone-warn")?.innerText ?? null,
        bad: root?.querySelector(".callout.tone-bad")?.innerText ?? null,
      };
    })()`);
    check(errorUi.classes.includes("result") && errorUi.classes.includes("error-result"), `root classes: ${JSON.stringify(errorUi.classes)}`);
    check(errorUi.warn !== null, "no .callout.tone-warn in the error result");
    check(/cannot determine/i.test(errorUi.warn), `amber callout text is ${JSON.stringify(errorUi.warn)}`);
    check(/rendered font/i.test(errorUi.warn), `amber callout does not carry the message: ${JSON.stringify(errorUi.warn)}`);
    check(errorUi.bad === null, `a red callout is also present: ${JSON.stringify(errorUi.bad)}`);
    const file = await browser.screenshot(join(SHOTS, "state-error-cannot-determine-420x900.png"));
    screenshots.push(file);
    return `amber callout=${JSON.stringify(errorUi.warn)}, screenshot ${file}`;
  });

  // ── S10: red fault ───────────────────────────────────────────────────────────────────
  await step("S10", "a fault error renders red", async () => {
    await setLast(ERROR_FAULT, "fault error");
    await browser.waitForPanel('document.querySelector(".error-result .callout.tone-bad") !== null', "red callout");
    const errorUi = await browser.evaluate(`(() => {
      const root = document.querySelector(".error-result");
      return {
        classes: root ? [...root.classList] : [],
        bad: root?.querySelector(".callout.tone-bad")?.innerText ?? null,
        warn: root?.querySelector(".callout.tone-warn")?.innerText ?? null,
        label: root?.querySelector(".callout.tone-bad .callout-label")?.textContent ?? null,
      };
    })()`);
    check(errorUi.classes.includes("result") && errorUi.classes.includes("error-result"), `root classes: ${JSON.stringify(errorUi.classes)}`);
    check(errorUi.bad !== null, "no .callout.tone-bad in the error result");
    check(/refused access/i.test(errorUi.bad), `red callout text is ${JSON.stringify(errorUi.bad)}`);
    check(/error/i.test(errorUi.label ?? ""), `red callout label is ${JSON.stringify(errorUi.label)}`);
    check(errorUi.warn === null, `an amber callout is also present: ${JSON.stringify(errorUi.warn)}`);
    const file = await browser.screenshot(join(SHOTS, "state-error-fault-420x900.png"));
    screenshots.push(file);
    return `red callout=${JSON.stringify(errorUi.bad)}, screenshot ${file}`;
  });

  // ── S11: off with a reason ───────────────────────────────────────────────────────────
  await step("S11", "off state shows the background's reason and instructions", async () => {
    await clickToggle();
    await browser.waitForPanel('document.body.dataset.pickerState === "off"', "picker off state");
    await browser.waitForPanel('document.querySelector(".off-state") !== null', "off state section");
    const now = await state();
    const off = await browser.evaluate(`(() => {
      const node = document.querySelector(".off-state");
      return {
        reason: document.querySelector(".off-reason")?.textContent?.trim() ?? null,
        instructions: document.querySelector(".off-instructions")?.textContent?.trim() ?? null,
        text: node?.innerText ?? "",
        cls: node?.className ?? "",
      };
    })()`);
    check(now.checked === false, "the switch is still checked after turning off");
    check(/off/i.test(now.switchWord), `switch word is ${JSON.stringify(now.switchWord)}`);
    check(off.reason === OFF_REASON, `off reason is ${JSON.stringify(off.reason)}, expected ${JSON.stringify(OFF_REASON)}`);
    check(/withdrawn/i.test(off.text), `off state does not show the reason: ${JSON.stringify(off.text)}`);
    check(/switch above|toolbar/i.test(off.instructions ?? ""), `off instructions are ${JSON.stringify(off.instructions)}`);
    check(now.status.includes("withdrawn"), `panel status does not carry the reason: ${JSON.stringify(now.status)}`);
    check(off.cls.includes("off-state"), `off-state classes: ${JSON.stringify(off.cls)}`);
    const file = await browser.screenshot(join(SHOTS, "state-off-reason-420x900.png"));
    screenshots.push(file);
    return `reason=${JSON.stringify(off.reason)}, instructions=${JSON.stringify(off.instructions)}, screenshot ${file}`;
  });

  // ── S12-S15: responsive layout ───────────────────────────────────────────────────────
  await clearLast();
  await clickToggle();
  await browser.waitForPanel('document.body.dataset.pickerState === "on"', "picker on for width checks");
  await setLast(PIXEL_RESULT, "pixel result for width checks");
  await openAllDetails();

  async function overflowReport() {
    return browser.evaluate(`(() => {
      const width = innerWidth;
      const offenders = [];
      for (const element of document.querySelectorAll("body, body *")) {
        if (element.classList.contains("sr-only") || element.closest(".sr-only")) continue;
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (rect.right > width + 0.5 || rect.left < -0.5) {
          offenders.push({
            tag: element.tagName.toLowerCase(),
            cls: typeof element.className === "string" ? element.className.slice(0, 70) : "",
            text: (element.textContent || "").trim().slice(0, 50),
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
          });
        }
      }
      return {
        innerWidth: width,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        count: offenders.length,
        offenders: offenders.slice(0, 10),
      };
    })()`);
  }

  const viewports = [
    { name: "280", width: 280, height: 900, touch: false },
    { name: "360", width: 360, height: 900, touch: false },
    { name: "420", width: 420, height: 900, touch: false },
    { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  ];

  for (const viewport of viewports) {
    await step(`S${12 + viewports.indexOf(viewport)}`, `no horizontal overflow at ${viewport.width}×${viewport.height}${viewport.touch ? " (phone, touch)" : ""}`, async () => {
      await setLast(PIXEL_RESULT, "pixel result before viewport measurement");
      await browser.waitForPanel('document.querySelector(".pixel-result") !== null', "pixel result before viewport measurement");
      await browser.setViewport(viewport.width, viewport.height, { touch: viewport.touch, mobile: viewport.mobile === true });
      await browser.evaluate("window.scrollTo(0, 0), true");
      await openAllDetails();
      const overflow = await overflowReport();
      check(overflow.innerWidth === viewport.width, `viewport is ${overflow.innerWidth}px, expected ${viewport.width}px`);
      check(
        overflow.docScrollWidth <= overflow.innerWidth + 0.5,
        `documentElement.scrollWidth ${overflow.docScrollWidth} > innerWidth ${overflow.innerWidth}`,
      );
      check(
        overflow.bodyScrollWidth <= overflow.innerWidth + 0.5,
        `body.scrollWidth ${overflow.bodyScrollWidth} > innerWidth ${overflow.innerWidth}`,
      );
      check(overflow.count === 0, `${overflow.count} element(s) cross a horizontal edge: ${JSON.stringify(overflow.offenders)}`);

      let touchTargets = null;
      if (viewport.touch) {
        touchTargets = await browser.evaluate(`(() => {
          const small = [];
          const candidates = document.querySelectorAll(
            'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="switch"], [role="link"]',
          );
          for (const element of candidates) {
            if (element.closest(".sr-only")) continue;
            const style = getComputedStyle(element);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
            let rect = element.getBoundingClientRect();
            if (element.labels && element.labels[0]) {
              const labelRect = element.labels[0].getBoundingClientRect();
              if (labelRect.width > rect.width || labelRect.height > rect.height) rect = labelRect;
            }
            if (rect.width === 0 && rect.height === 0) {
              const label = element.closest("label");
              if (label) rect = label.getBoundingClientRect();
            }
            if (rect.width === 0 && rect.height === 0) continue;
            if (rect.width < 43.5 || rect.height < 43.5) {
              small.push({
                tag: element.tagName.toLowerCase(),
                cls: typeof element.className === "string" ? element.className.slice(0, 60) : "",
                text: (element.textContent || element.getAttribute("aria-label") || "").trim().slice(0, 40),
                width: Math.round(rect.width * 10) / 10,
                height: Math.round(rect.height * 10) / 10,
              });
            }
          }
          return { pointerFine: matchMedia("(pointer: fine)").matches, pointerCoarse: matchMedia("(pointer: coarse)").matches, small: small.slice(0, 10), count: small.length };
        })()`);
        check(
          touchTargets.count === 0,
          `${touchTargets.count} interactive target(s) below 44px at phone width: ${JSON.stringify(touchTargets.small)}`,
        );
        check(touchTargets.pointerCoarse === true, "touch emulation did not make pointer: coarse match");
      }

      const file = await browser.screenshot(join(SHOTS, `width-${viewport.name}-pixel.png`));
      screenshots.push(file);

      await setLast(FONT_RESULT, "font result for viewport measurement");
      await browser.waitForPanel('document.querySelector(".font-result") !== null', "font result for viewport measurement");
      await openAllDetails();
      const fontOverflow = await overflowReport();
      check(fontOverflow.innerWidth === viewport.width, `font viewport is ${fontOverflow.innerWidth}px, expected ${viewport.width}px`);
      check(
        fontOverflow.docScrollWidth <= fontOverflow.innerWidth + 0.5 && fontOverflow.bodyScrollWidth <= fontOverflow.innerWidth + 0.5,
        `font result scroll widths ${fontOverflow.docScrollWidth}/${fontOverflow.bodyScrollWidth} exceed ${fontOverflow.innerWidth}`,
      );
      check(fontOverflow.count === 0, `${fontOverflow.count} font element(s) cross a horizontal edge: ${JSON.stringify(fontOverflow.offenders)}`);
      const longFont = await browser.evaluate(`(() => {
        const rows = [...document.querySelectorAll(".font-result li.row")];
        const sourceRow = rows.find((row) => row.dataset.rowId === "font-face-src");
        return {
          longSource: sourceRow?.querySelector("code.value, pre.value")?.textContent.includes("https://fonts.invalid/") === true,
          longStack: [...document.querySelectorAll(".font-result .declared-stack")]
            .some((value) => value.textContent.includes("UnbrokenSegmentThatMustWrap")),
        };
      })()`);
      check(longFont.longSource && longFont.longStack, `long font fixtures missing: ${JSON.stringify(longFont)}`);
      const fontFile = await browser.screenshot(join(SHOTS, `width-${viewport.name}-font.png`));
      screenshots.push(fontFile);
      return `innerWidth=${overflow.innerWidth}, pixel/font scrollWidth=${overflow.docScrollWidth}/${fontOverflow.docScrollWidth}, offenders=0/0${touchTargets ? `, pointer=coarse, touch targets >=44px (${touchTargets.count} small)` : ""}, screenshots ${file}, ${fontFile}`;
    });
  }

  // ── S16: request/runtime audit ───────────────────────────────────────────────────────
  await step("S16", "no external request, CSP violation, console error or uncaught exception", async () => {
    const allowed = (url) =>
      url.startsWith(`${origin}/`) || url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank";
    const external = browser.requests.filter((request) => !allowed(request.url));
    const dataOrBlob = browser.requests.filter((request) => /^(data|blob):/.test(request.url));
    check(browser.panel !== null, "the panel session was never attached");
    check(browser.requests.length > 0, "Network.enable saw no panel request at all");
    check(external.length === 0, `${external.length} request(s) left the extension origin: ${JSON.stringify(external.slice(0, 8))}`);
    const paths = browser.requests.map((request) => request.url.replace(`${origin}/`, ""));
    for (const required of ["src/panel.html", "src/panel.css", "src/panel.js"]) {
      check(paths.includes(required), `no request for ${required}; requests: ${JSON.stringify(paths.slice(0, 20))}`);
    }
    const cspFailures = browser.failures.filter((failure) => failure.csp);
    check(browser.cspViolations.length === 0, `CSP violation log entries: ${JSON.stringify(browser.cspViolations)}`);
    check(cspFailures.length === 0, `CSP-blocked requests: ${JSON.stringify(cspFailures)}`);
    check(browser.consoleErrors.length === 0, `console errors: ${JSON.stringify(browser.consoleErrors.slice(0, 8))}`);
    check(browser.exceptions.length === 0, `uncaught exceptions: ${JSON.stringify(browser.exceptions.slice(0, 8))}`);
    const woff2 = browser.requests.filter((request) => /\.woff2(?:$|\?)/i.test(request.url));
    check(woff2.length > 0, "the panel never requested a .woff2 file");
    return `requests=${browser.requests.length} (all ${origin}/), data/blob=${dataOrBlob.length}, woff2=${woff2.length}, CSP violations=0, console errors=0, exceptions=0, network failures=${browser.failures.length}`;
  });

  if (browser.stderr.text.trim()) {
    limitations.push(`Chromium stderr (tail): ${tail(browser.stderr.text.trim(), 2000)}`);
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  log(`fatal: ${fatal}`);
} finally {
  if (browser) await browser.close().catch(() => undefined);
}

const ok = fatal === null && steps.length > 0 && steps.every((entry) => entry.ok);
const evidence = {
  ok,
  generatedAt: new Date().toISOString(),
  chromium: browser?.product ?? null,
  extensionId: browser?.extensionId ?? null,
  panelUrl,
  source: SOURCE,
  assembled,
  steps,
  screenshots,
  limitations,
  requests: browser
    ? {
        count: browser.requests.length,
        urls: browser.requests.map((request) => request.url),
        failures: browser.failures,
      }
    : null,
  runtime: browser
    ? {
        consoleErrors: browser.consoleErrors,
        exceptions: browser.exceptions,
        cspViolations: browser.cspViolations,
      }
    : null,
  fatal,
};
await mkdir(SCRATCH, { recursive: true });
await writeFile(RESULT_PATH, `${JSON.stringify(evidence, null, 2)}\n`);

log(`result -> ${RESULT_PATH}`);
for (const entry of steps) log(`${entry.ok ? "PASS" : "FAIL"} ${entry.id} ${entry.title}`);
if (fatal) log(`FATAL: ${fatal.split("\n")[0]}`);
log(`overall=${ok ? "PASS" : "FAIL"} (${steps.filter((entry) => entry.ok).length}/${steps.length} steps, ${screenshots.length} screenshots)`);
process.exit(ok ? 0 : 1);
