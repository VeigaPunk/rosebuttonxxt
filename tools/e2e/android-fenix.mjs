#!/usr/bin/env node
// Real Firefox for Android verification: emulator, temporary add-on, RDP and touch only.
// No npm packages are imported. Evidence always lands in /fast/scratch/rosebuttonxxt-engine/fenix.

import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Rdp } from "./android-rdp.mjs";

const DEVICE = process.env.ANDROID_DEVICE ?? "emulator-5594";
const SDK = process.env.ANDROID_SDK ?? path.join(homedir(), "Android/Sdk");
const ADB = process.env.ADB ?? path.join(SDK, "platform-tools/adb");
const EMULATOR = path.join(SDK, "emulator/emulator");
const REPO = path.resolve(import.meta.dirname, "../..");
const FIXTURES = path.join(import.meta.dirname, "fixtures");
const SCRATCH = process.env.SCRATCH ?? "/fast/scratch/rosebuttonxxt-engine";
const EVIDENCE = process.env.EVIDENCE ?? path.join(SCRATCH, "fenix");
const TMP = path.join(SCRATCH, "tmp");
const AVD_HOME = process.env.ANDROID_AVD_HOME ?? path.join(SCRATCH, "avd");
const AVD_NAME = process.env.ANDROID_AVD ?? "rosebutton_engine";
const DIST_ROOT = path.join(SCRATCH, "build");
const DIST = path.join(DIST_ROOT, "firefox");
const APK = process.env.FIREFOX_APK ?? path.join(SCRATCH, "dl/fenix-162.0.multi.android-x86_64.apk");
const APK_URL = process.env.FIREFOX_APK_URL ?? "https://ftp.mozilla.org/pub/fenix/releases/162.0/android/fenix-162.0-android-x86_64/fenix-162.0.multi.android-x86_64.apk";
const WEB_EXT = process.env.WEB_EXT ?? "web-ext";
const GECKO_ID = "rosebutton@rosebuttonxxt";
const PANEL_PAGE = "src/panel.html";
const PURPLE = [102, 51, 153, 255];
const results = [];
const screenshots = [];
const helpers = { webExt: null, rdp: null, server: null, fixturePort: null };
let profile = "";
let extensionUuid = "";
let fenixVersion = "";
let androidVersion = "";
let abi = "";
let imageFingerprint = "";

function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return ok;
}
function requireCheck(name, condition, detail = "") {
  if (!check(name, condition, detail)) throw new Error(`prerequisite failed: ${name}`);
}
function note(detail) {
  results.push({ name: "note", ok: true, detail, note: true });
  console.log(`NOTE  ${detail}`);
}
function adb(args, options = {}) {
  return execFileSync(ADB, ["-s", DEVICE, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, TMPDIR: TMP },
    ...options,
  });
}
function adbTrim(args) { return adb(args).trim(); }
function screenshot(name) {
  const bytes = adb(["exec-out", "screencap", "-p"], { encoding: "buffer" });
  writeFileSync(path.join(EVIDENCE, name), bytes);
  screenshots.push(name);
  console.log(`    screenshot: ${name} (${bytes.length} bytes)`);
}
function deviceOnline() {
  try {
    return execFileSync(ADB, ["devices"], { encoding: "utf8" }).includes(`${DEVICE}\tdevice`);
  } catch {
    return false;
  }
}
async function until(fn, { timeout = 15_000, interval = 300, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)?.slice(0, 500)}`);
}

async function ensureDevice() {
  if (!existsSync(ADB)) throw new Error(`adb not found at ${ADB}`);
  if (!deviceOnline()) {
    const avdConfig = path.join(AVD_HOME, `${AVD_NAME}.ini`);
    if (!existsSync(avdConfig)) {
      throw new Error(`${DEVICE} is not running and ${avdConfig} does not exist; create the AVD as documented in tools/e2e/README.md`);
    }
    mkdirSync(TMP, { recursive: true });
    const log = path.join(TMP, `${DEVICE}-emulator.log`);
    // The emulator outlives this script. It writes straight to the log file: a pipe back
    // to this process would keep the script from exiting after its last check.
    const logFd = openSync(log, "a");
    const child = spawn(EMULATOR, [
      "-avd", AVD_NAME,
      "-port", DEVICE.replace("emulator-", ""),
      "-no-window", "-no-audio", "-no-boot-anim", "-no-snapshot-save", "-no-metrics",
      "-gpu", "host", "-memory", "2048", "-cores", "4",
      "-selinux", "permissive", "-writable-system",
    ], {
      env: { ...process.env, ANDROID_AVD_HOME: AVD_HOME, ANDROID_EMULATOR_HOME: path.join(SCRATCH, "emuhome"), TMPDIR: TMP },
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    closeSync(logFd);
    child.unref();
    await until(() => deviceOnline(), { timeout: 180_000, interval: 1000, label: `${DEVICE} to come online (log ${log})` });
  }
  adb(["wait-for-device"]);
  const isRoot = () => {
    try { return adbTrim(["shell", "id", "-u"]) === "0"; } catch { return false; }
  };
  if (!isRoot()) {
    try { adb(["root"]); } catch { /* already root on some images */ }
    await until(() => {
      try { adb(["wait-for-device"]); } catch { return false; }
      return isRoot();
    }, { timeout: 30_000, interval: 1000, label: "root adbd" });
  }
  await until(() => adbTrim(["shell", "getprop", "sys.boot_completed"]) === "1", {
    timeout: 120_000, interval: 1000, label: "Android boot completion",
  });
}

function installedFirefoxVersion() {
  try {
    return adbTrim(["shell", "dumpsys", "package", "org.mozilla.firefox"])
      .split("\n").find((line) => line.includes("versionName="))?.split("versionName=")[1]?.trim() ?? "";
  } catch {
    return "";
  }
}
async function ensureFirefox() {
  if (!installedFirefoxVersion()) {
    if (!existsSync(APK)) {
      console.log(`downloading ${APK_URL}`);
      mkdirSync(path.dirname(APK), { recursive: true });
      const response = await fetch(APK_URL);
      if (!response.ok) throw new Error(`APK download failed: HTTP ${response.status}`);
      writeFileSync(APK, Buffer.from(await response.arrayBuffer()));
    }
    adb(["install", "-r", APK], { stdio: ["ignore", "pipe", "pipe"] });
  }
  fenixVersion = installedFirefoxVersion();
  requireCheck("Firefox for Android is installed", Boolean(fenixVersion), fenixVersion);
  requireCheck("Firefox for Android is version 142 or newer", Number(fenixVersion.split(".")[0]) >= 142, fenixVersion);
}

function findProfile() {
  try {
    return adbTrim(["shell", "ls", "-dt", "/data/data/org.mozilla.firefox/files/mozilla/*.default"]).split("\n")[0].trim();
  } catch {
    return "";
  }
}
async function prepareProfile() {
  if (!findProfile()) {
    adb(["shell", "monkey", "-p", "org.mozilla.firefox", "-c", "android.intent.category.LAUNCHER", "1"], { stdio: ["ignore", "pipe", "pipe"] });
    await until(() => findProfile() && adbTrim(["shell", `ls ${findProfile()}/prefs.js 2>/dev/null || true`]), {
      timeout: 60_000, interval: 1000, label: "Fenix's first profile",
    });
    await sleep(3000);
  }
  adb(["shell", "am", "force-stop", "org.mozilla.firefox"]);
  profile = findProfile();
  if (!profile) throw new Error("no Fenix profile");
  const prefs = "/data/data/org.mozilla.firefox/shared_prefs/fenix_preferences.xml";
  for (const key of ["pref_key_remote_debugging", "pref_key_terms_accepted"]) {
    adb(["shell", `sed -i '/name="${key}"/d' ${prefs} && sed -i 's#</map>#    <boolean name="${key}" value="true" />\n</map>#' ${prefs}`]);
  }
  requireCheck(
    "Fenix remote debugging is enabled in its real preference",
    adb(["shell", `cat ${prefs}`]).includes('name="pref_key_remote_debugging" value="true"'),
  );
}

function buildFirefoxTarget() {
  execFileSync(process.execPath, [path.join(REPO, "tools/build.mjs"), "--target", "firefox", "--out", DIST_ROOT, "--no-zip"], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, TMPDIR: TMP },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const manifest = JSON.parse(readFileSync(path.join(DIST, "manifest.json"), "utf8"));
  requireCheck("the real Firefox build carries sidebar_action and commands", Boolean(manifest.sidebar_action) && Boolean(manifest.commands), JSON.stringify({ sidebar_action: manifest.sidebar_action, commands: manifest.commands }));
  requireCheck("the Firefox build supports Android 142+", manifest.browser_specific_settings?.gecko_android?.strict_min_version === "142.0");
  return manifest;
}

function startFixtureServer() {
  const types = { ".html": "text/html; charset=utf-8", ".woff2": "font/woff2", ".png": "image/png", ".css": "text/css" };
  const requests = [];
  const server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    const file = path.resolve(FIXTURES, `.${pathname}`);
    if (!file.startsWith(`${FIXTURES}/`)) {
      response.writeHead(403); response.end(); return;
    }
    let body;
    try { body = readFileSync(file); } catch {
      response.writeHead(pathname === "/favicon.ico" ? 204 : 404); response.end();
      requests.push({ pathname, status: pathname === "/favicon.ico" ? 204 : 404 });
      return;
    }
    response.writeHead(200, {
      "Content-Type": types[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    });
    response.end(body);
    requests.push({ pathname, status: 200, bytes: body.length });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      helpers.server = server;
      helpers.fixturePort = port;
      resolve({ port, requests, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function startWebExt() {
  return new Promise((resolve, reject) => {
    const logFile = path.join(EVIDENCE, "web-ext.log");
    const child = spawn(WEB_EXT, [
      "run", "--target=firefox-android", `--android-device=${DEVICE}`,
      "--firefox-apk=org.mozilla.firefox", `--source-dir=${DIST}`, "--no-reload",
    ], {
      env: { ...process.env, PATH: `${path.join(homedir(), ".local/share/fnm/aliases/default/bin")}:${process.env.PATH ?? ""}`, TMPDIR: TMP },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    let port = null;
    let installed = false;
    const timer = setTimeout(() => reject(new Error(`web-ext install timed out:\n${log.slice(-3000)}`)), 120_000);
    const onData = (chunk) => {
      log += chunk.toString("utf8");
      writeFileSync(logFile, log);
      const match = log.match(/TCP port (\d+)/);
      if (match) port = Number(match[1]);
      if (/Installed .* as a temporary add-on/.test(log)) installed = true;
      if (port && installed) {
        clearTimeout(timer);
        resolve({ child, port, log: () => log, logFile });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`web-ext exited early (${code}):\n${log.slice(-3000)}`));
    });
  });
}

function extensionUuidFromProfile() {
  const prefs = adb(["exec-out", "cat", `${profile}/prefs.js`], { encoding: "buffer" }).toString("utf8");
  return prefs.match(/rosebutton@rosebuttonxxt\\?":\\?"([0-9a-f-]{36})/)?.[1] ?? "";
}
function uiDump() {
  try {
    adb(["shell", "rm", "-f", "/sdcard/rbx-ui.xml"]);
    const report = adb(["shell", "uiautomator", "dump", "/sdcard/rbx-ui.xml"], { stdio: ["ignore", "pipe", "pipe"] });
    if (!report.includes("dumped to")) return "";
    return adb(["exec-out", "cat", "/sdcard/rbx-ui.xml"]);
  } catch {
    return "";
  }
}
function decodeXml(text) {
  return text.replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}
function uiNodes(xml = uiDump()) {
  return [...xml.matchAll(/<node\b[^>]*>/g)].map((match) => {
    const attributes = {};
    for (const attr of match[0].matchAll(/([\w-]+)="([^"]*)"/g)) attributes[attr[1]] = decodeXml(attr[2]);
    const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attributes.bounds ?? "");
    if (!bounds) return null;
    return {
      ...attributes,
      x: Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
      y: Math.round((Number(bounds[2]) + Number(bounds[4])) / 2),
    };
  }).filter(Boolean);
}
function tapNode(node, label) {
  if (!node) return false;
  console.log(`    tap ${label} at (${node.x},${node.y})`);
  adb(["shell", "input", "tap", String(node.x), String(node.y)]);
  return true;
}
function findUiNode({ id, text, contains = false, last = false }) {
  const matches = uiNodes().filter((entry) => {
    if (id && entry["resource-id"] !== id) return false;
    const value = entry.text || entry["content-desc"] || "";
    if (text && (contains ? !value.includes(text) : value !== text)) return false;
    return true;
  });
  return last ? matches.at(-1) : matches[0];
}
async function tapUi(label, { id, text, contains = false, last = false, timeout = 10_000, scroll = null } = {}) {
  let node = null;
  if (scroll) {
    // Some Android builds add menu rows above the target (andypip's Fenix carries a
    // VPN promo), pushing it below the fold where uiautomator cannot see it.
    node = findUiNode({ id, text, contains, last });
    for (let attempts = 0; !node && attempts < scroll; attempts += 1) {
      adb(["shell", "input", "swipe", "270", "700", "270", "400", "300"]);
      await sleep(600);
      node = findUiNode({ id, text, contains, last });
    }
  }
  node ??= await until(() => findUiNode({ id, text, contains, last }), { timeout, interval: 400, label: `UI ${label}` });
  return tapNode(node, label);
}
function dismissFirefoxDialog() {
  const node = uiNodes().find((entry) => entry["resource-id"] === "org.mozilla.firefox:id/confirm_button");
  if (node) tapNode(node, "extension confirmation");
}
async function completeOnboarding() {
  const steps = [
    ["Welcome to Firefox", "Continue"],
    ["Set Firefox as your default browser app?", "Cancel"],
    ["Set as default browser", "Not now"],
  ];
  for (const [screen, action] of steps) {
    const xml = uiDump();
    if (!xml.includes(`text="${screen}"`)) continue;
    await tapUi(action, { text: action });
    await sleep(700);
  }
}

async function toggleFromExtensionsMenu() {
  await tapUi("browser menu", { text: "More options" });
  await sleep(350);
  await tapUi("Extensions", { text: "Extensions", scroll: 3 });
  await sleep(350);
  // The collapsed menu's subtitle and the expanded action have the same text; the
  // action is the later row in the accessibility tree.
  await tapUi("rosebutton extension action", { text: "rosebutton", contains: true, last: true });
  await sleep(500);
}

async function evaluateJson(actor, expression, timeout) {
  return rdp.evaluateJson(actor, `JSON.stringify((${expression}))`, timeout);
}
async function readSession(actor) {
  await rdp.evaluate(actor, `(function(){
    window.__rbxSessionRead = null;
    browser.storage.session.get(["rbx:last", "rbx:state"]).then((value) => { window.__rbxSessionRead = value; });
    return "reading";
  })()`);
  return until(async () => evaluateJson(actor, "window.__rbxSessionRead ?? null"), { label: "storage.session" });
}
async function getState(actor) {
  await rdp.evaluate(actor, `(function(){
    window.__rbxStateRead = null;
    browser.runtime.sendMessage({ type: "rbx:get-state" }).then((value) => { window.__rbxStateRead = value; });
    return "reading";
  })()`);
  return until(async () => evaluateJson(actor, "window.__rbxStateRead ?? null"), { label: "rbx:get-state" });
}
async function visibility(actor) {
  return rdp.evaluate(actor, "document.visibilityState");
}
async function findPanelTab() {
  const tabs = await rdp.listTabs();
  return tabs.find((tab) => tab.url?.startsWith(`moz-extension://${extensionUuid}/`) && tab.url.endsWith(`/${PANEL_PAGE}`)) ?? null;
}
async function findPageTab() {
  const tabs = await rdp.listTabs();
  return tabs.find((tab) => tab.url?.startsWith(`http://127.0.0.1:${helpers.fixturePort}/`)) ?? null;
}
async function waitResult(panelActor, predicate, label) {
  return until(async () => {
    const stored = await readSession(panelActor);
    const last = stored["rbx:last"];
    return last && predicate(last) ? { last, state: stored["rbx:state"] } : null;
  }, { timeout: 20_000, interval: 350, label });
}
function readConfirmationText(imageName) {
  // The RDP content principal cannot open the extension's closed shadow root. Read the
  // actual Android pixels instead; the confirmation's fixed top-left position is known.
  const image = path.join(EVIDENCE, imageName);
  const crop = path.join(EVIDENCE, imageName.replace(".png", "-crop.png"));
  execFileSync("magick", [image, "-crop", "240x80+20+150", "-resize", "300%", "-colorspace", "Gray", "-sharpen", "0x1", crop], { stdio: "ignore" });
  return execFileSync("tesseract", [crop, "stdout", "--psm", "6"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
async function pointIn(actor, selector, start = null, end = null) {
  return evaluateJson(actor, `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    let rect;
    if (${start === null ? "false" : "true"}) {
      const range = document.createRange();
      range.setStart(element.firstChild, ${start ?? 0});
      range.setEnd(element.firstChild, ${end ?? start ?? 0});
      rect = range.getBoundingClientRect();
    } else {
      rect = element.getBoundingClientRect();
    }
    return {
      x: Math.round((window.mozInnerScreenX + rect.left + rect.width / 2) * devicePixelRatio),
      y: Math.round((window.mozInnerScreenY + rect.top + rect.height / 2) * devicePixelRatio),
      css: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      dpr: devicePixelRatio,
    };
  })()`);
}
async function backToPage(pageActor) {
  // Switch through Fenix's real tab tray rather than Android Back, which can close the
  // panel tab. Keeping it open lets the next pick exercise update-and-raise reuse.
  await tapUi("tab counter", { id: "ADDRESSBAR_TABS_COUNTER" });
  await sleep(400);
  await tapUi("fixture page tab", { text: "rosebutton Android fixture", contains: true });
  await until(async () => (await visibility(pageActor)) === "visible", { label: "the fixture page to return to the front" });
  await sleep(400);
}

let rdp;
async function run() {
  mkdirSync(EVIDENCE, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  await ensureDevice();
  androidVersion = adbTrim(["shell", "getprop", "ro.build.version.release"]);
  abi = adbTrim(["shell", "getprop", "ro.product.cpu.abi"]);
  imageFingerprint = adbTrim(["shell", "getprop", "ro.system.build.fingerprint"]);
  check("the guest is Android 16 on x86_64", androidVersion === "16" && abi === "x86_64", `${androidVersion} ${abi}`);
  note(`emulator image: ${imageFingerprint}`);
  await ensureFirefox();
  buildFirefoxTarget();
  await prepareProfile();
  const fixture = await startFixtureServer();
  adb(["reverse", `tcp:${fixture.port}`, `tcp:${fixture.port}`]);
  requireCheck("adb reverse exposes the fixture server to Fenix", adbTrim(["reverse", "--list"]).includes(`tcp:${fixture.port}`), fixture.origin);
  try { adb(["logcat", "-c"]); } catch { /* log capture is best effort */ }

  const webExt = await startWebExt();
  helpers.webExt = webExt;
  requireCheck("web-ext installs the real Firefox package as a temporary add-on", /Installed .* as a temporary add-on/.test(webExt.log()), webExt.logFile);
  extensionUuid = await until(() => extensionUuidFromProfile(), { label: "the extension UUID" });
  rdp = new Rdp(webExt.port);
  helpers.rdp = rdp;
  await rdp.ready;
  await rdp.root();
  let tabs = await rdp.listTabs();
  if (!tabs.length) {
    dismissFirefoxDialog();
    adb(["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `${fixture.origin}/android.html`, "org.mozilla.firefox"]);
    tabs = await until(async () => (await rdp.listTabs()).length ? rdp.listTabs() : null, { timeout: 30_000, interval: 1000, label: "a Fenix content tab" });
  }
  await completeOnboarding();
  dismissFirefoxDialog();
  let page = await findPageTab();
  if (!page) {
    page = tabs.find((tab) => !tab.url?.startsWith("moz-extension://")) ?? tabs[0];
    await rdp.navigate(page.actor, `${fixture.origin}/android.html`);
  }
  page = await until(() => findPageTab(), { label: "the Android fixture tab" });
  await until(async () => (await rdp.evaluate(page.actor, "document.readyState")) === "complete", { label: "fixture load" });
  await rdp.evaluate(page.actor, "document.fonts.ready.then(() => true)");
  screenshot("01-installed-page.png");

  const addonList = await rdp.addons(40_000).catch((error) => { note(`listAddons: ${error.message}`); return []; });
  const addon = addonList.find((entry) => entry.id === GECKO_ID);
  check("Fenix lists the installed extension with a running background", addon?.backgroundScriptStatus === "RUNNING", JSON.stringify(addon ?? null));
  if (addon?.warnings?.length) note(`Fenix add-on warnings: ${addon.warnings.join(" | ")}`);

  const initialPanel = await findPanelTab();
  requireCheck("turning on has not opened a panel before the Extensions action", !initialPanel);
  await toggleFromExtensionsMenu();
  await sleep(400);
  check("the page remains in front after turning on", (await visibility(page.actor)) === "visible");
  check("turning on opens no panel tab", !(await findPanelTab()));
  screenshot("02-picker-on.png");
  const onText = readConfirmationText("02-picker-on.png");
  check("the page confirmation says the picker is on (OCR of the real screen)", onText.includes("Rosebutton on"), onText);

  const block = await pointIn(page.actor, "#block");
  adb(["shell", "input", "tap", String(block.x), String(block.y)]);
  let panel = await until(() => findPanelTab(), { timeout: 20_000, label: "a tap to open the panel tab" });
  await until(async () => (await visibility(panel.actor)) === "visible", { label: "the pixel panel to come to the front" });
  const pixel = await waitResult(panel.actor, (last) => Boolean(last), "the pixel pick to finish");
  requireCheck("the flat-block tap reports exact rgba", pixel.last.kind === "pixel" && JSON.stringify(pixel.last.rgba) === JSON.stringify(PURPLE), JSON.stringify(pixel.last));
  const panelText = await until(async () => {
    const text = await rdp.evaluate(panel.actor, "document.body.innerText");
    return text.includes("#663399") && text.includes("rgb(102 51 153)") && text.includes("hsl(270 50% 40%)") ? text : null;
  }, { label: "the panel's color rows" });
  check("the panel tab shows hex, rgb and hsl rows for the tapped color", Boolean(panelText), panelText.slice(0, 500).replaceAll("\n", " | "));
  screenshot("03-pixel-panel.png");

  await backToPage(page.actor);
  const word = await pointIn(page.actor, "#select", 0, 7);
  adb(["shell", "input", "swipe", String(word.x), String(word.y), String(word.x), String(word.y), "1100"]);
  const selected = await until(async () => {
    const text = await rdp.evaluate(page.actor, "getSelection().toString()");
    return text.length > 0 ? text : null;
  }, { timeout: 10_000, label: "a real long-press selection" });
  check("long press creates a selection on the page", selected.length > 0, selected);
  screenshot("04-long-press-selection.png");
  const fontTap = await pointIn(page.actor, "#block");
  adb(["shell", "input", "tap", String(fontTap.x), String(fontTap.y)]);
  panel = await until(() => findPanelTab(), { timeout: 20_000, label: "the font pick panel" });
  const font = await waitResult(panel.actor, (last) => last.kind === "font", "the FontResult after long press and tap");
  const run = font.last.report.runs[0];
  check("the font result is for the real long-press selection", font.last.report.text === selected, JSON.stringify({ selected, report: font.last.report.text }));
  check("the font result keeps the declared stack", run?.computed.fontFamily.includes("RoseFixture Sans") && run.computed.fontFamily.includes("monospace"), run?.computed.fontFamily);
  check("the rendered family is the loaded fixture web font", run?.rendered.family === "RoseFixture Sans" && run.rendered.method === "font-face", JSON.stringify(run?.rendered));
  check("the rendered face is loaded", run?.faces.some((face) => face.family === "RoseFixture Sans" && face.status === "loaded"), JSON.stringify(run?.faces));
  const selectionAfter = await rdp.evaluate(page.actor, "getSelection().toString()");
  check("the selection survives the font pick", selectionAfter === selected, JSON.stringify({ before: selected, after: selectionAfter }));
  const fontPanelText = await until(async () => (await rdp.evaluate(panel.actor, "document.body.innerText")).includes("RoseFixture Sans") ? true : null, { label: "the font panel rows" });
  check("the panel tab shows the rendered fixture family", fontPanelText === true);
  screenshot("05-font-panel.png");

  await backToPage(page.actor);
  await rdp.evaluate(page.actor, "getSelection().removeAllRanges(); true");
  const link = await pointIn(page.actor, "#link");
  adb(["shell", "input", "tap", String(link.x), String(link.y)]);
  await sleep(1000);
  check("a real tap on the link does not navigate", (await rdp.evaluate(page.actor, "location.pathname")) === "/android.html", await rdp.evaluate(page.actor, "location.href"));
  check("the consumed link tap runs no page click handler", (await rdp.evaluate(page.actor, "window.androidLinkClicks")) === 0);
  panel = await until(() => findPanelTab(), { label: "the panel after the consumed link tap" });
  screenshot("06-link-not-followed.png");

  await backToPage(page.actor);
  const panelCountBeforeOff = (await rdp.listTabs()).filter((tab) => tab.url?.includes(`/${PANEL_PAGE}`)).length;
  await toggleFromExtensionsMenu();
  await sleep(400);
  check("turning off leaves the page in front", (await visibility(page.actor)) === "visible");
  check("turning off opens or raises no panel tab", (await rdp.listTabs()).filter((tab) => tab.url?.includes(`/${PANEL_PAGE}`)).length === panelCountBeforeOff && (await visibility(panel.actor)) !== "visible");
  screenshot("07-picker-off.png");
  const offText = readConfirmationText("07-picker-off.png");
  check("the page confirmation says the picker is off (OCR of the real screen)", offText.includes("Rosebutton off"), offText);

  await toggleFromExtensionsMenu();
  await sleep(500);
  await rdp.navigate(page.actor, `${fixture.origin}/navigated.html`);
  const navigated = await until(async () => {
    const state = await getState(panel.actor);
    return state.on === false && typeof state.reason === "string" ? state : null;
  }, { timeout: 20_000, label: "navigation to end Firefox's activeTab grant" });
  check("after a navigation the tab is off with the grant-ended reason", navigated.tabId !== null && /loaded another page/.test(navigated.reason) && /Extensions/.test(navigated.reason), JSON.stringify(navigated));
  screenshot("08-navigation-off.png");

  const apiSurface = await evaluateJson(panel.actor, `({ commands: typeof browser.commands, sidebarAction: typeof browser.sidebarAction, sidePanel: typeof browser.sidePanel, tabs: typeof browser.tabs, storage: typeof browser.storage })`);
  check("Fenix has no commands/sidebar/sidePanel API but has tabs and storage", apiSurface.commands === "undefined" && apiSurface.sidebarAction === "undefined" && apiSurface.sidePanel === "undefined" && apiSurface.tabs === "object" && apiSurface.storage === "object", JSON.stringify(apiSurface));

  const pid = adbTrim(["shell", "pidof", "org.mozilla.firefox"]);
  const logcat = pid ? adb(["shell", `logcat -d --pid=${pid} -t 8000`]) : "";
  writeFileSync(path.join(EVIDENCE, "fenix-logcat.txt"), logcat);
  const manifestLines = logcat.split("\n").filter((line) => /sidebar_action|commands|manifest|rosebutton@rosebuttonxxt/i.test(line));
  writeFileSync(path.join(EVIDENCE, "manifest-log-lines.txt"), `${manifestLines.join("\n")}\n`);
  note(`Fenix manifest/API log lines (${manifestLines.length}): ${manifestLines.join(" | ") || "none"}`);
  const manifestErrors = manifestLines.filter((line) => /error|exception|failed/i.test(line) && !/telemetry|socket|gpu|ipc/i.test(line));
  check("Fenix logs no manifest or extension runtime error", manifestErrors.length === 0, manifestErrors.slice(0, 5).join(" | "));

  writeFileSync(path.join(EVIDENCE, "android-results.json"), JSON.stringify({
    device: DEVICE,
    androidVersion,
    abi,
    imageFingerprint,
    firefoxVersion: fenixVersion,
    apk: { url: APK_URL, sha256: existsSync(APK) ? createHash("sha256").update(readFileSync(APK)).digest("hex") : null },
    extensionUuid,
    manifest: JSON.parse(readFileSync(path.join(DIST, "manifest.json"), "utf8")),
    results,
    screenshots,
    fixtureRequests: fixture.requests,
  }, null, 2));

  const failed = results.filter((entry) => !entry.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) console.log(`failed: ${failed.map((entry) => entry.name).join(" | ")}`);
  console.log(`evidence: ${path.join(EVIDENCE, "android-results.json")}`);
  if (failed.length) throw new Error(`${failed.length} assertions failed`);
}

run().catch((error) => {
  console.error(`\nandroid verification failed: ${error.stack ?? error.message}`);
  try {
    if (rdp) screenshot("99-failure.png");
    const pid = adbTrim(["shell", "pidof", "org.mozilla.firefox"]);
    if (pid) writeFileSync(path.join(EVIDENCE, "fenix-logcat.txt"), adb(["shell", `logcat -d --pid=${pid} -t 8000`]));
  } catch { /* preserve the original error */ }
  process.exitCode = 1;
}).finally(async () => {
  try { helpers.webExt?.child.kill("SIGTERM"); } catch { /* already gone */ }
  try { helpers.rdp?.close(); } catch { /* already gone */ }
  if (helpers.fixturePort) {
    try { adb(["reverse", "--remove", `tcp:${helpers.fixturePort}`]); } catch { /* already gone */ }
  }
  if (helpers.server) {
    helpers.server.closeAllConnections?.();
    await new Promise((resolve) => helpers.server.close(resolve));
  }
});
