import test from "node:test";
import assert from "node:assert/strict";

import { exportedUrlBindings, scanPackagedSources, scanSource } from "../tools/offline.mjs";

const REMOTE = "remote-url";
const NETWORK = "network-api";
const DYNAMIC = "dynamic-code";

function findingsFor(file, source) {
  return scanSource(file, source);
}

function expectRemote(file, source, context) {
  const findings = findingsFor(file, source).filter((finding) => finding.rule === REMOTE);
  assert.ok(
    findings.length > 0,
    `expected at least one ${REMOTE} finding in ${file} for:\n${source}\n${JSON.stringify(findingsFor(file, source))}`,
  );
  if (context) {
    assert.ok(
      findings.some((finding) => finding.message.includes(context)),
      `expected the message to mention "${context}" in:\n${findings.map((finding) => finding.message).join("\n")}`,
    );
  }
  return findings;
}

function expectClean(file, source) {
  const findings = findingsFor(file, source);
  assert.deepEqual(
    findings,
    [],
    `expected no findings for:\n${source}\nbut got:\n${findings.map((finding) => `${finding.rule}: ${finding.message}`).join("\n")}`,
  );
}

function expectNetwork(file, source, context) {
  const findings = findingsFor(file, source);
  assert.deepEqual(
    findings.map((finding) => finding.rule),
    [NETWORK],
    `expected exactly one ${NETWORK} finding for:\n${source}\n${JSON.stringify(findings)}`,
  );
  assert.ok(findings[0].message.includes(context), `expected "${context}" in: ${findings[0].message}`);
}

function expectDynamic(file, source, context) {
  const findings = findingsFor(file, source).filter((finding) => finding.rule === DYNAMIC);
  assert.ok(
    findings.length > 0,
    `expected at least one ${DYNAMIC} finding in ${file} for:\n${source}\n${JSON.stringify(findingsFor(file, source))}`,
  );
  if (context) {
    assert.ok(
      findings.some((finding) => finding.message.includes(context)),
      `expected the message to mention "${context}" in:\n${findings.map((finding) => finding.message).join("\n")}`,
    );
  }
  return findings;
}

const jsRemoteCases = [
  ["static import double quotes", 'import value from "https://example.invalid/module.js";', "JS static import"],
  ["static import single quotes", "import value from 'https://example.invalid/module.js';", "JS static import"],
  ["bare import", 'import "https://example.invalid/module.js";', "JS static import"],
  ["import with a specifier list", 'import { one, two as other } from "https://example.invalid/module.js";', "JS static import"],
  ["export from", 'export { value } from "https://example.invalid/module.js";', "JS export-from"],
  ["export star from", 'export * from "https://example.invalid/module.js";', "JS export-from"],
  ["dynamic import", 'const module = await import("https://example.invalid/module.js");', "JS dynamic import()"],
  ["dynamic import template", "const module = await import(`https://example.invalid/module.js`);", "JS dynamic import()"],
  ["fetch", 'fetch("https://example.invalid/api");', "JS fetch()"],
  ["fetch template with interpolation", "fetch(`https://example.invalid/api/${id}`);", "JS fetch()"],
  ["fetch with a nested URL value", 'fetch(new URL("https://example.invalid/api", import.meta.url));', "JS fetch()"],
  ["XMLHttpRequest.open", 'const request = new XMLHttpRequest(); request.open("GET", "https://example.invalid/data");', "JS XMLHttpRequest.open()"],
  ["XMLHttpRequest.open POST", 'request.open("POST", "https://example.invalid/data", true);', "JS XMLHttpRequest.open()"],
  ["WebSocket", 'new WebSocket("wss://example.invalid/socket");', "JS WebSocket()"],
  ["EventSource", 'new EventSource("https://example.invalid/events");', "JS EventSource()"],
  ["navigator.sendBeacon", 'navigator.sendBeacon("https://example.invalid/beacon", body);', "JS navigator.sendBeacon()"],
  ["optional navigator.sendBeacon", 'navigator?.sendBeacon("https://example.invalid/beacon");', "JS navigator.sendBeacon()"],
  ["Worker", 'new Worker("https://example.invalid/worker.js");', "JS Worker()"],
  ["SharedWorker", 'new SharedWorker("https://example.invalid/shared-worker.js");', "JS SharedWorker()"],
  ["worklet.addModule", 'audioWorklet.addModule("https://example.invalid/worklet.js");', "JS worklet.addModule()"],
  ["window.open", 'window.open("https://example.invalid/help", "_blank");', "JS window.open()"],
  ["bare open", 'open("https://example.invalid/help");', "JS window.open()"],
  ["location assignment", 'location = "https://example.invalid/redirect";', "JS location assignment"],
  ["location.href assignment", 'window.location.href = "https://example.invalid/redirect";', "JS location.href assignment"],
  ["location.assign", 'location.assign("https://example.invalid/redirect");', "JS location.assign()"],
  ["location.replace", 'document.location.replace("https://example.invalid/redirect");', "JS location.replace()"],
  ["element src assignment", 'image.src = "https://example.invalid/image.png";', "JS element src assignment"],
  ["element href assignment", 'link.href = "https://example.invalid/style.css";', "JS element href assignment"],
  ["element srcset assignment", 'image.srcset = "https://example.invalid/image.png 1x";', "JS element srcset assignment"],
  ["element poster assignment", 'video.poster = "https://example.invalid/poster.png";', "JS element poster assignment"],
  ["element action assignment", 'form.action = "https://example.invalid/submit";', "JS element action assignment"],
  ["element formAction assignment", 'button.formAction = "https://example.invalid/submit";', "JS element formAction assignment"],
  ["element compound assignment", 'image.src ||= "https://example.invalid/image.png";', "JS element src assignment"],
  ["element src from a URL expression", 'image.src = new URL("https://example.invalid/image.png", import.meta.url);', "JS element src assignment"],
  [
    "element src across lines",
    'image.src =\n  "https://example.invalid/" +\n  "image.png";',
    "JS element src assignment",
  ],
  ["setAttribute src", 'script.setAttribute("src", "https://example.invalid/script.js");', 'JS setAttribute("src")'],
  ["setAttribute href uppercase", 'link.setAttribute("HREF", "https://example.invalid/style.css");', 'JS setAttribute("HREF")'],
  ["setAttributeNS href", 'image.setAttributeNS("https://example.invalid/namespace", "xlink:href", "https://example.invalid/image.png");', 'JS setAttribute("xlink:href")'],
  ["uppercase scheme", 'fetch("HTTPS://EXAMPLE.INVALID/API");', "JS fetch()"],
  ["leading whitespace in the URL", 'fetch("  https://example.invalid/api  ");', "JS fetch()"],
  ["escaped slashes in a string", 'fetch("https:\\/\\/example.invalid/api");', "JS fetch()"],
  ["URL after a comment", 'fetch(/* remote */ "https://example.invalid/api");', "JS fetch()"],
  ["URL on the next line", 'fetch(\n  "https://example.invalid/api",\n);', "JS fetch()"],
  ["scheme and host joined at run time", 'fetch("https://" + host + "/api");', "JS fetch()"],
  ["template whose host is interpolated", "fetch(`https://${host}/api`);", "JS fetch()"],
  ["protocol-relative element source", 'image.src = "//cdn.example.invalid/image.png";', "JS element src assignment"],
  ["importScripts", 'importScripts("./local.js", "https://example.invalid/worker.js");', "JS importScripts()"],
  ["serviceWorker.register", 'navigator.serviceWorker.register("https://example.invalid/sw.js");', "JS serviceWorker.register()"],
  ["Request", 'const request = new Request("https://example.invalid/api");', "JS Request()"],
  ["Audio", 'new Audio("https://example.invalid/sound.ogg");', "JS Audio()"],
  ["WebTransport", 'new WebTransport("https://example.invalid/transport");', "JS WebTransport()"],
  ["tabs.create", 'chrome.tabs.create({ url: "https://example.invalid/welcome" });', "JS tabs.create()"],
  ["tabs.update", 'browser.tabs.update(tabId, { url: "https://example.invalid/next" });', "JS tabs.update()"],
  ["windows.create", 'chrome.windows.create({ url: ["https://example.invalid/popup"] });', "JS windows.create()"],
  ["runtime.setUninstallURL", 'chrome.runtime.setUninstallURL("https://example.invalid/bye");', "JS runtime.setUninstallURL()"],
  ["downloads.download", 'chrome.downloads.download({ url: "https://example.invalid/file" });', "JS downloads.download()"],
  ["FontFace source", 'new FontFace("Remote", "url(https://example.invalid/font.woff2)");', "JS FontFace()"],
  ["innerHTML markup", "panel.innerHTML = '<img src=\"https://example.invalid/pixel.png\">';", "JS innerHTML assignment"],
  ["outerHTML markup", "node.outerHTML = '<script src=\"https://example.invalid/a.js\"></script>';", "JS outerHTML assignment"],
  ["srcdoc markup", "frame.srcdoc = '<link rel=\"stylesheet\" href=\"https://example.invalid/a.css\">';", "JS srcdoc assignment"],
  ["insertAdjacentHTML", "node.insertAdjacentHTML('beforeend', '<img src=\"https://example.invalid/a.png\">');", "JS insertAdjacentHTML()"],
  ["document.write", "document.write('<script src=\"https://example.invalid/a.js\"></script>');", "JS document.write()"],
  ["markup template with an interpolated path", "panel.innerHTML = `<img src=\"https://example.invalid/${id}.png\">`;", "JS innerHTML assignment"],
  ["cssText", 'node.style.cssText = "background: url(https://example.invalid/a.png)";', "JS style cssText assignment"],
  ["style property", 'node.style.backgroundImage = "url(https://example.invalid/a.png)";', "JS style backgroundImage assignment"],
  ["style.setProperty", 'node.style.setProperty("background", "url(https://example.invalid/a.png)");', "JS style.setProperty()"],
  ["insertRule", 'sheet.insertRule("@import url(https://example.invalid/a.css);");', "JS insertRule()"],
  ["setAttribute style", 'node.setAttribute("style", "background: url(https://example.invalid/a.png)");', 'JS setAttribute("style")'],
  ["setAttribute srcdoc", "frame.setAttribute('srcdoc', '<img src=\"https://example.invalid/a.png\">');", 'JS setAttribute("srcdoc")'],
  ["load inside a template interpolation", 'const text = `status: ${await fetch("https://example.invalid/api")}`;', "JS fetch()"],
  ["load inside a nested interpolation", 'const text = `${`${new Image().src = "https://example.invalid/a.png"}`}`;', "JS element src assignment"],
];

// One step of indirection: a name bound to a remote URL counts as that URL in
// every load position of the file.
const jsBoundCases = [
  ["constant", 'const API = "https://example.invalid/api";\nfetch(API);', "JS fetch() through API"],
  ["let reassigned", 'let endpoint;\nendpoint = "https://example.invalid/api";\nfetch(endpoint);', "JS fetch() through endpoint"],
  ["base joined with a path", 'const BASE = "https://example.invalid";\nfetch(BASE + "/api");', "JS fetch() through BASE"],
  ["object property", 'const CONFIG = { api: "https://example.invalid/api" };\nfetch(CONFIG.api);', "JS fetch() through CONFIG"],
  ["object key used as shorthand", 'const defaults = { url: "https://example.invalid/welcome" };\nchrome.tabs.create({ url });', "JS tabs.create() through url"],
  ["property assignment", 'this.endpoint = "https://example.invalid/api";\nfetch(this.endpoint);', "JS fetch() through endpoint"],
  ["class field", 'class Client {\n  endpoint = "https://example.invalid/api";\n  load() { return fetch(this.endpoint); }\n}', "JS fetch() through endpoint"],
  ["default parameter", 'async function load(target = "https://example.invalid/api") { return fetch(target); }', "JS fetch() through target"],
  ["URL object", 'const target = new URL("https://example.invalid/api");\nfetch(target);', "JS fetch() through target"],
  ["link target", 'const HOMEPAGE = "https://example.invalid/home";\nlink.textContent = HOMEPAGE;\nlink.href = HOMEPAGE;', "JS element href assignment through HOMEPAGE"],
  ["dynamic import", 'const MODULE = "https://example.invalid/module.js";\nawait import(MODULE);', "JS dynamic import() through MODULE"],
  ["markup constant", "const BANNER = '<img src=\"https://example.invalid/banner.png\">';\npanel.innerHTML = BANNER;", "JS innerHTML assignment through BANNER"],
  ["stylesheet constant", 'const SKIN = "body { background: url(https://example.invalid/skin.png) }";\nsheet.replaceSync(SKIN);', "JS replaceSync() through SKIN"],
];

for (const [label, source, context] of jsBoundCases) {
  test(`JavaScript remote load through a bound name: ${label}`, () => {
    const findings = expectRemote("src/panel.js", source, context);
    assert.equal(findings.length, 1, findings.map((finding) => finding.message).join("\n"));
  });
}

test("a bound name reports the line of the load, not of the binding", () => {
  const [finding] = expectRemote("src/panel.js", 'const API = "https://example.invalid/api";\n\n\nfetch(API);', "through API");
  assert.match(finding.message, /\(line 4\)$/);
});

test("a name exported by one packaged file is a load in another", () => {
  const entries = [
    ["src/lib/config.js", 'export const API = "https://example.invalid/api";\nexport const LABEL = "https://example.invalid/shown";\n'],
    ["src/background.mjs", 'import { API, LABEL } from "./lib/config.js";\nconst response = await fetch(API);\nconsole.log(LABEL);\n'],
  ];
  const findings = scanPackagedSources(entries);
  assert.deepEqual(findings.map((finding) => `${finding.rule}:${finding.file}`), ["remote-url:src/background.mjs"]);
  assert.match(findings[0].message, /JS fetch\(\) through API \(exported by src\/lib\/config\.js\): remote URL https:\/\/example\.invalid\/api \(line 2\)/);

  assert.deepEqual([...exportedUrlBindings("src/lib/config.js", entries[0][1]).keys()], ["API", "LABEL"]);
  // Without the other file's exports the importing file has nothing to resolve
  // the name with: fetch() itself is still refused as a network API.
  assert.deepEqual(scanSource("src/background.mjs", entries[1][1]).map((finding) => finding.rule), [NETWORK]);
});

test("a name that is not exported stays private to its file", () => {
  const findings = scanPackagedSources([
    ["src/a.js", 'const API = "https://example.invalid/api";\nlabel.textContent = API;\n'],
    ["src/b.js", "link.href = API;\n"],
  ]);
  assert.deepEqual(findings, []);
});

for (const [label, file, source] of [
  ["an ES module file", "src/color/vendor/library.mjs", 'export default await fetch("https://example.invalid/data");'],
  ["a CommonJS file", "src/legacy.cjs", 'importScripts("https://example.invalid/legacy.js");'],
  ["an .htm page", "src/help.htm", '<script src="https://example.invalid/script.js"></script>'],
  ["an .xhtml page", "src/help.xhtml", '<link rel="stylesheet" href="https://example.invalid/style.css"/>'],
  ["an SVG image element", "src/assets/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/logo.png"/></svg>'],
  ["an SVG script", "src/assets/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("https://example.invalid/api")</script></svg>'],
  ["an SVG stylesheet instruction", "src/assets/logo.svg", '<?xml-stylesheet href="https://example.invalid/style.css" type="text/css"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'],
]) {
  test(`every packaged source type is scanned: ${label}`, () => {
    expectRemote(file, source);
  });
}

test("an SVG file may name its namespaces and its doctype", () => {
  expectClean(
    "src/assets/logo.svg",
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 32 32">',
      "  <!-- drawn for https://example.invalid/ -->",
      '  <title>https://example.invalid/display</title>',
      '  <use xlink:href="#mark"/>',
      "</svg>",
    ].join("\n"),
  );
});

const jsNetworkCases = [
  ["fetch of a variable", "const response = await fetch(url);", "JS fetch()"],
  ["fetch of a relative path", 'fetch("./local.json");', "JS fetch()"],
  ["fetch of an extension URL", 'fetch(chrome.runtime.getURL("data.json"));', "JS fetch()"],
  ["window.fetch", "window.fetch(request);", "JS fetch()"],
  ["globalThis.fetch", "globalThis.fetch(request);", "JS fetch()"],
  ["XMLHttpRequest", "const request = new XMLHttpRequest();", "JS new XMLHttpRequest()"],
  ["XMLHttpRequest through window", "const request = new window.XMLHttpRequest;", "JS new XMLHttpRequest()"],
  ["WebSocket to a variable", "const socket = new WebSocket(endpoint);", "JS new WebSocket()"],
  ["EventSource to a variable", "const events = new EventSource(endpoint);", "JS new EventSource()"],
  ["WebTransport to a variable", "const transport = new WebTransport(endpoint);", "JS new WebTransport()"],
  ["RTCPeerConnection", "const peer = new RTCPeerConnection(configuration);", "JS new RTCPeerConnection()"],
  ["sendBeacon to a variable", "navigator.sendBeacon(endpoint, payload);", "JS navigator.sendBeacon()"],
  ["import of a computed specifier", "const module = await import(name);", "the specifier is not a string literal"],
  ["import of a template with interpolation", "const module = await import(`./${name}.js`);", "the specifier is not a string literal"],
  ["importScripts of a variable", "importScripts(name);", "the specifier is not a string literal"],
];

for (const [label, source, context] of jsNetworkCases) {
  test(`JavaScript network API: ${label}`, () => {
    expectNetwork("src/background.js", source, context);
  });
}

for (const [label, source, context] of jsRemoteCases) {
  test(`JavaScript remote load: ${label}`, () => {
    expectRemote("src/panel.js", source, context);
  });
}

test("srcset reports every remote candidate", () => {
  const findings = expectRemote(
    "src/panel.js",
    'image.srcset = "https://example.invalid/one.png 1x, https://example.invalid/two.png 2x";',
    "JS element srcset assignment",
  );
  assert.equal(findings.length, 2);
  assert.ok(findings.some((finding) => finding.message.includes("https://example.invalid/one.png")));
  assert.ok(findings.some((finding) => finding.message.includes("https://example.invalid/two.png")));
});

const jsCleanCases = [
  ["line comment", '// fetch("https://example.invalid/api");\nrender("./local.json");'],
  ["block comment", '/* import "https://example.invalid/module.js"; */\nconst x = 1;'],
  ["comment with eval", '// eval("2 + 2") and new Function("return 2") are documentation\nconst x = 1;'],
  ["textContent", 'element.textContent = "https://example.invalid/display";'],
  ["title", 'element.title = "https://example.invalid/display";'],
  ["ordinary string", 'const label = "https://example.invalid/display";'],
  ["template display text", "element.textContent = `https://example.invalid/${name}`;"],
  ["regex literal", 'const pattern = /https?:\\/\\/example\\.invalid\\//;'],
  ["regex with eval text", 'const pattern = /eval\\(|new Function\\(/;'],
  ["comparison", 'if (element.href === "https://example.invalid/compare") { use(); }'],
  ["loose comparison", 'if (element.href == "https://example.invalid/compare") { use(); }'],
  ["object literal href", 'const options = { href: "https://example.invalid/not-a-load" };'],
  ["object literal src", 'const options = { src: "https://example.invalid/not-a-load" };'],
  ["data attribute in JavaScript", 'element.dataset.url = "https://example.invalid/display";'],
  ["setAttribute data-note", 'element.setAttribute("data-note", "https://example.invalid/display");'],
  ["relative import", 'import value from "./module.js";'],
  ["literal dynamic import", 'const module = await import("./module.js");'],
  ["literal importScripts", 'importScripts("./one.js", "./two.js");'],
  ["a method named fetch on an object", "const row = cache.fetch(key);"],
  ["network constructors named without being called", "const supported = typeof WebSocket === \"function\" && value instanceof XMLHttpRequest;"],
  ["display name bound but never loaded", 'const HOMEPAGE = "https://example.invalid/home";\nlabel.textContent = HOMEPAGE;\nbutton.title = `Open ${HOMEPAGE}`;'],
  ["bound name used as an object key", 'const url = "https://example.invalid/shown";\nconst row = { url: other };\nimage.src = row.local;'],
  ["markup sink with display text", "panel.innerHTML = '<p>Documentation: https://example.invalid/help</p>';"],
  ["markup sink with a data attribute", "panel.innerHTML = '<span data-url=\"https://example.invalid/shown\">link</span>';"],
  ["style sink with a CSS string", "node.style.cssText = 'content: \"https://example.invalid/shown\"';"],
  ["style property without a URL", 'node.style.color = "red";'],
  ["timer with a function", "setTimeout(() => refresh(), 250);\nsetInterval(tick, 1000);"],
  ["object key named eval", "const table = { eval: 1, other: 2 };"],
  ["method named eval on an object", "const score = model.eval;"],
  ["relative element source", 'image.src = "./image.png";'],
  ["mailto href", 'link.href = "mailto:help@example.invalid";'],
  ["fragment href", 'link.href = "#section";'],
  ["data URI", 'image.src = "data:image/png;base64,AAAA";'],
  ["URL construction", 'const parsed = new URL("https://example.invalid/display");'],
  ["location hash", 'location.hash = "#https://example.invalid/display";'],
  ["relative window.open", 'window.open("./local.html");'],
  ["eval declaration", "function eval(value) { return value; }"],
  ["eval method definition", "const helpers = { eval(value) { return value; } };"],
  ["Function declaration", "function Function(value) { return value; }"],
  ["expression statement named Function", "const value = Function;\nvalue;"],
  ["fetch function with a default URL", 'function fetch(url = "https://example.invalid/display") { return url; }'],
  ["fetch method with a default URL", 'const helpers = { fetch(url = "https://example.invalid/display") { return url; } };'],
  [
    "assignment followed by a display statement",
    'image.src = "./image.png"\nconst note = "https://example.invalid/display"',
  ],
  ["template with a dynamic prefix", "image.src = `${base}/https://example.invalid/not-the-target`;"],
  ["interpolated code that loads nothing", "label.textContent = `${count} of ${total} (${format(\"https://example.invalid/shown\")})`;"],
];

for (const [label, source] of jsCleanCases) {
  test(`JavaScript allowed: ${label}`, () => {
    expectClean("src/panel.js", source);
  });
}

test("dynamic code: eval call", () => {
  expectDynamic("src/panel.js", 'eval("2 + 2");', "JS eval()");
});

test("dynamic code: indirect eval through window", () => {
  expectDynamic("src/panel.js", 'window.eval("2 + 2");', "JS eval()");
});

test("dynamic code: new Function", () => {
  expectDynamic("src/panel.js", 'const compute = new Function("return 2");', "JS new Function()");
});

test("dynamic code: new window.Function", () => {
  expectDynamic("src/panel.js", 'const compute = new window.Function("return 2");', "JS new Function()");
});

test("dynamic code: Function constructor call", () => {
  expectDynamic("src/panel.js", 'const compute = Function("return 2");', "JS Function()");
});

for (const [label, source, context] of [
  ["indirect eval", '(0, eval)("2 + 2");', "JS eval reference"],
  ["eval alias", "const run = eval;", "JS eval reference"],
  ["eval through globalThis", "const run = globalThis.eval;", "JS eval reference"],
  ["eval inside a template interpolation", 'const text = `${eval("2 + 2")}`;', "JS eval()"],
  ["setTimeout with a string", 'setTimeout("refresh()", 250);', "JS setTimeout(string)"],
  ["setInterval with a template", "setInterval(`tick(${id})`, 1000);", "JS setInterval(string)"],
  ["window.setTimeout with a string", 'window.setTimeout("refresh()" + suffix, 250);', "JS setTimeout(string)"],
]) {
  test(`dynamic code: ${label}`, () => {
    expectDynamic("src/panel.js", source, context);
  });
}

test("dynamic code is not reported for words in strings, comments or regexes", () => {
  expectClean("src/panel.js", 'const text = \'eval("2 + 2") and new Function("return 2")\';');
  expectClean("src/panel.js", '/* eval("2 + 2") */\n<!-- new Function("return 2") -->');
  expectClean("src/panel.js", '// eval("2 + 2")\nconst regex = /new Function\\(/;');
});

const htmlRemoteCases = [
  ["script src", '<script src="https://example.invalid/script.js"></script>', "HTML <script src>"],
  ["module script src", '<script type="module" src="https://example.invalid/script.js"></script>', "HTML <script src>"],
  ["link href", '<link rel="stylesheet" href="https://example.invalid/style.css">', "HTML <link href>"],
  ["anchor href", '<a href="https://example.invalid/page">page</a>', "HTML <a href>"],
  ["image src", '<img src="https://example.invalid/image.png" alt="">', "HTML <img src>"],
  ["iframe src", '<iframe src="https://example.invalid/frame.html"></iframe>', "HTML <iframe src>"],
  ["video poster", '<video poster="https://example.invalid/poster.png"></video>', "HTML <video poster>"],
  ["form action", '<form action="https://example.invalid/submit"></form>', "HTML <form action>"],
  ["button formaction", '<button formaction="https://example.invalid/submit">send</button>', "HTML <button formaction>"],
  ["object data", '<object data="https://example.invalid/object.svg"></object>', "HTML <object data>"],
  ["unquoted value", "<img src=https://example.invalid/image.png>", "HTML <img src>"],
  ["single quoted value", "<img src='https://example.invalid/image.png'>", "HTML <img src>"],
  ["uppercase tag, attribute and scheme", '<IMG SRC="HTTPS://EXAMPLE.INVALID/IMAGE.PNG">', "HTML <IMG SRC>"],
  ["whitespace around the URL", '<img src="  https://example.invalid/image.png  ">', "HTML <img src>"],
  ["newline inside the attribute", '<img\n  src="https://example.invalid/image.png"\n>', "HTML <img src>"],
  ["xlink href", '<svg><image xlink:href="https://example.invalid/image.png"></image></svg>', "HTML <image xlink:href>"],
  ["meta refresh", '<meta http-equiv="refresh" content="0; url=https://example.invalid/page">', 'HTML <meta http-equiv="refresh">'],
  ["meta refresh reordered attributes", "<meta content='5;URL=https://example.invalid/page' http-equiv=REFRESH>", 'HTML <meta http-equiv="refresh">'],
  ["inline script", '<script>fetch("https://example.invalid/api");</script>', "HTML inline <script>"],
  ["inline module script", '<script type="module">import value from "https://example.invalid/module.js";</script>', "HTML inline <script>"],
  ["inline style", '<style>@import "https://example.invalid/style.css";</style>', "HTML inline <style>"],
  ["style attribute", '<div style="background: url(https://example.invalid/image.png)"></div>', "HTML style attribute"],
  ["event handler", '<img src="./local.png" onerror="fetch(\'https://example.invalid/api\')">', "HTML onerror attribute"],
  ["anchor ping", '<a href="./local.html" ping="https://example.invalid/track">local</a>', "HTML <a ping>"],
  ["preload imagesrcset", '<link rel="preload" as="image" imagesrcset="https://example.invalid/a.png 1x">', "HTML <link imagesrcset>"],
  ["body background", '<body background="https://example.invalid/tile.png">', "HTML <body background>"],
  ["protocol-relative script", '<script src="//cdn.example.invalid/script.js"></script>', "HTML <script src>"],
  ["iframe srcdoc", '<iframe srcdoc="<img src=\'https://example.invalid/a.png\'>"></iframe>', "HTML srcdoc attribute"],
];

for (const [label, source, context] of htmlRemoteCases) {
  test(`HTML remote load: ${label}`, () => {
    expectRemote("src/panel.html", source, context);
  });
}

test("HTML srcset reports every remote candidate", () => {
  const findings = expectRemote(
    "src/panel.html",
    '<img srcset="https://example.invalid/one.png 1x, https://example.invalid/two.png 2x">',
    "HTML <img srcset>",
  );
  assert.equal(findings.length, 2);
});

test("HTML allows document text, comments and display-only attributes", () => {
  expectClean(
    "src/panel.html",
    [
      "<!doctype html>",
      "<title>https://example.invalid/display</title>",
      "<p>Documentation: https://example.invalid/help</p>",
      "<!-- https://example.invalid/comment -->",
      '<div data-note="https://example.invalid/note"></div>',
      '<div data-src="https://example.invalid/not-a-load"></div>',
      '<a href="./local.html">local</a>',
      '<a href="mailto:help@example.invalid">mail</a>',
      '<a href="#section">fragment</a>',
      '<script type="application/json">{"url":"https://example.invalid/not-a-load"}</script>',
      '<script src="./panel.js"></script>',
      '<textarea><img src="https://example.invalid/not-a-load"></textarea>',
      '<noscript><img src="https://example.invalid/not-a-load"></noscript>',
      '<meta http-equiv="refresh" content="5">',
      '<meta http-equiv="refresh" content="0; url=./local.html">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; report-uri https://example.invalid/csp">',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle r="8"/></svg>',
      '<link rel="stylesheet" href="./panel.css">',
      '<a href="/local/path">root-relative</a>',
    ].join("\n"),
  );
});

test("HTML comments may contain markup that would otherwise load", () => {
  expectClean(
    "src/panel.html",
    '<!-- <script src="https://example.invalid/script.js"></script> -->\n<!-- <img src="https://example.invalid/image.png"> -->',
  );
});

const cssRemoteCases = [
  ["url double quotes", '.x { background: url("https://example.invalid/image.png"); }', "CSS url()"],
  ["url single quotes", ".x { background: url('https://example.invalid/image.png'); }", "CSS url()"],
  ["url unquoted", ".x { background: url(https://example.invalid/image.png); }", "CSS url()"],
  ["url with whitespace", ".x { background: url(  https://example.invalid/image.png  ); }", "CSS url()"],
  ["uppercase url and scheme", '.x { background: URL("HTTPS://EXAMPLE.INVALID/IMAGE.PNG"); }', "CSS url()"],
  ["font-face src", '@font-face { font-family: x; src: url("https://example.invalid/font.woff2"); }', "CSS url()"],
  ["import quoted", '@import "https://example.invalid/style.css";', "CSS @import"],
  ["import single quoted", "@import 'https://example.invalid/style.css';", "CSS @import"],
  ["import url", '@import url("https://example.invalid/style.css");', "CSS @import url()"],
  ["import unquoted url", "@import url(https://example.invalid/style.css);", "CSS @import url()"],
  ["import with whitespace", "@import  url(  'https://example.invalid/style.css'  ) screen;", "CSS @import url()"],
  ["import with comment", '@import /* remote */ url("https://example.invalid/style.css");', "CSS @import url()"],
  ["import with uppercase", '@IMPORT URL("HTTPS://EXAMPLE.INVALID/STYLE.CSS");', "CSS @import url()"],
  ["import before other rules", '@import url("https://example.invalid/style.css");\n.x { color: red; }', "CSS @import url()"],
  ["multiple remote urls", '.x { background: url("https://example.invalid/a.png"), url("https://example.invalid/b.png"); }', "CSS url()"],
  ["protocol-relative url", ".x { background: url(//cdn.example.invalid/a.png); }", "CSS url()"],
  ["image-set string", '.x { background: image-set("https://example.invalid/a.png" 1x, "./b.png" 2x); }', "CSS image-set()"],
  ["prefixed image-set string", ".x { background: -webkit-image-set('https://example.invalid/a.png' 1x); }", "CSS image-set()"],
  ["image-set url", ".x { background: image-set(url(https://example.invalid/a.png) 1x); }", "CSS url()"],
];

for (const [label, source, context] of cssRemoteCases) {
  test(`CSS remote load: ${label}`, () => {
    expectRemote("src/panel.css", source, context);
  });
}

test("CSS allows comments, display strings and local resources", () => {
  expectClean(
    "src/panel.css",
    [
      "/* url(https://example.invalid/comment.png) */",
      "/* @import 'https://example.invalid/comment.css'; */",
      '.x { content: "https://example.invalid/display"; }',
      '.x { content: "url(https://example.invalid/display.png)"; }',
      ".x { background: url(./local.png); }",
      ".x { background: url('/assets/local.png'); }",
      ".x { background: url(data:image/png;base64,AAAA); }",
      '@import "./local.css";',
      "@import url(./local.css);",
      "@font-face { font-family: x; src: url(./font.woff2); }",
      "@namespace url(http://www.w3.org/1999/xhtml);",
      '@namespace svg "http://www.w3.org/2000/svg";',
      '.x { background: image-set("./a.png" 1x, url(./b.png) 2x); }',
      ".x { color: red; }",
    ].join("\n"),
  );
});

test("CSS import may contain a comment before its target", () => {
  expectRemote(
    "src/panel.css",
    '@import /* documentation */ "https://example.invalid/style.css";',
    "CSS @import",
  );
});

test("CSS import reports its target once", () => {
  const findings = expectRemote(
    "src/panel.css",
    '@import url("https://example.invalid/style.css");',
    "CSS @import url()",
  );
  assert.equal(findings.length, 1);
});

test("scanSource ignores files that cannot load anything", () => {
  assert.deepEqual(scanSource("README.md", 'fetch("https://example.invalid/api")'), []);
  assert.deepEqual(scanSource("src/assets/fonts/OFL.txt", "https://example.invalid/license"), []);
  assert.deepEqual(scanSource("icons/icon16.png", Buffer.from([0x89, 0x50, 0x4e, 0x47])), []);
  assert.deepEqual(scanSource("src/data.json", '{"url":"https://example.invalid/"}'), []);
});

test("scanSource matches extensions case-insensitively", () => {
  assert.equal(scanSource("SRC/PANEL.JS", 'fetch("https://example.invalid/api")').length, 1);
  assert.equal(scanSource("SRC/PANEL.HTML", '<img src="https://example.invalid/a.png">').length, 1);
  assert.equal(scanSource("SRC/PANEL.CSS", '@import "https://example.invalid/a.css";').length, 1);
});

test("scanSource accepts Buffers and preserves non-ASCII text", () => {
  const source = Buffer.from('element.textContent = "字体 https://example.invalid/显示";\n', "utf8");
  assert.deepEqual(scanSource("src/panel.js", source), []);
  const findings = scanSource("src/panel.js", Buffer.from('fetch("https://example.invalid/api");\n', "utf8"));
  assert.equal(findings.length, 1);
});

test("remote records have the documented shape", () => {
  const [finding] = scanSource("src/panel.js", 'fetch("https://example.invalid/api");');
  assert.deepEqual(Object.keys(finding).sort(), ["file", "message", "rule"]);
  assert.equal(finding.rule, REMOTE);
  assert.equal(finding.file, "src/panel.js");
  assert.match(finding.message, /fetch/);
  assert.match(finding.message, /https:\/\/example\.invalid\/api/);
});

test("dynamic-code records have the documented shape", () => {
  const [finding] = scanSource("src/panel.js", 'eval("2 + 2");');
  assert.deepEqual(Object.keys(finding).sort(), ["file", "message", "rule"]);
  assert.equal(finding.rule, DYNAMIC);
  assert.equal(finding.file, "src/panel.js");
  assert.match(finding.message, /eval/);
});

test("scanPackagedSources scans a Map of Buffers in iteration order", () => {
  const entries = new Map([
    ["src/panel.js", Buffer.from('fetch("https://example.invalid/api");\n', "utf8")],
    ["src/assets/font.woff2", Buffer.from("not source\n")],
    ["src/PANEL.HTML", Buffer.from('<img src="https://example.invalid/image.png">\n', "utf8")],
    ["src/theme.CSS", Buffer.from('@import "https://example.invalid/style.css";\n', "utf8")],
    ["src/data.json", Buffer.from('{"url":"https://example.invalid/not-a-load"}\n', "utf8")],
    ["src/module.mjs", Buffer.from('fetch("https://example.invalid/scanned");\n', "utf8")],
  ]);

  const findings = scanPackagedSources(entries);
  assert.deepEqual(
    findings.map((finding) => `${finding.rule}:${finding.file}`),
    [
      "remote-url:src/panel.js",
      "remote-url:src/PANEL.HTML",
      "remote-url:src/theme.CSS",
      "remote-url:src/module.mjs",
    ],
  );
});

test("scanPackagedSources scans an iterable of string and Buffer entries", () => {
  function* entries() {
    yield ["src/one.js", 'import value from "https://example.invalid/one.js";'];
    yield ["src/two.css", Buffer.from(".x { background: url(https://example.invalid/two.png); }\n")];
    yield ["src/three.txt", "https://example.invalid/ignored"];
  }

  const findings = scanPackagedSources(entries());
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map((finding) => finding.file), ["src/one.js", "src/two.css"]);
  assert.ok(findings.every((finding) => finding.rule === REMOTE));
});

test("scanPackagedSources accepts an array of pairs", () => {
  const findings = scanPackagedSources([
    ["src/panel.js", 'eval("2 + 2");'],
    ["src/panel.html", '<a href="https://example.invalid/page">page</a>'],
  ]);
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map((finding) => finding.rule), [DYNAMIC, REMOTE]);
});

test("every finding names a concrete syntax context", () => {
  const cases = [
    ["src/panel.js", 'fetch("https://example.invalid/api");', /fetch/],
    ["src/panel.js", 'import value from "https://example.invalid/module.js";', /import/],
    ["src/panel.js", 'element.src = "https://example.invalid/image.png";', /element src assignment/],
    ["src/panel.js", 'eval("2 + 2");', /eval/],
    ["src/panel.html", '<img src="https://example.invalid/image.png">', /HTML <img src>/],
    ["src/panel.html", '<meta http-equiv="refresh" content="0; url=https://example.invalid/page">', /refresh/],
    ["src/panel.css", ".x { background: url(https://example.invalid/image.png); }", /url\(\)/],
    ["src/panel.css", '@import "https://example.invalid/style.css";', /@import/],
  ];
  for (const [file, source, pattern] of cases) {
    const [finding] = scanSource(file, source);
    assert.ok(finding, `expected a finding for ${source}`);
    assert.match(finding.message, pattern);
  }
});
