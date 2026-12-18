import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { makeZip } from "../tools/build.mjs";
import { encodePng } from "../tools/png.mjs";
import { loadListing } from "../tools/store-listing.mjs";
import {
  MISSING_MEDIA,
  TARGET_NAMES,
  forbiddenEntry,
  validateDist,
  validateListingImages,
  validatePackageBytes,
} from "../tools/validate-packages.mjs";

const ALL_TARGETS = ["chrome", "edge", "firefox", "firefox-android"];
const NAME = "rosebutton — fonts & colors";
const VERSION = "0.1.0";
const DESCRIPTION = "Click a page to get the font of the selected text, or the clicked pixel's color, in every notation. Works offline.";
const ICON_SIZES = [16, 32, 48, 96, 128];
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

function png(size) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let index = 0; index < size * size; index += 1) rgba[index * 4 + 3] = 255;
  return encodePng({ width: size, height: size, rgba });
}

function manifestFor(target = "chrome", version = VERSION) {
  const manifest = {
    manifest_version: 3,
    name: NAME,
    version,
    description: DESCRIPTION,
    minimum_chrome_version: "116",
    permissions: ["activeTab", "scripting", "storage", "sidePanel"],
    background: { service_worker: "src/background.js", type: "module" },
    action: {
      default_title: NAME,
      default_icon: Object.fromEntries(ICON_SIZES.map((size) => [size, `icons/icon${size}.png`])),
    },
    side_panel: { default_path: "src/panel.html" },
    commands: { "toggle-picker": { suggested_key: { default: "Alt+Shift+R" }, description: "Toggle picker" } },
    content_security_policy: { extension_pages: CSP },
    icons: Object.fromEntries(ICON_SIZES.map((size) => [size, `icons/icon${size}.png`])),
  };
  if (target === "chrome" || target === "edge") return manifest;
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;
  manifest.permissions = manifest.permissions.filter((permission) => permission !== "sidePanel");
  manifest.background = { scripts: ["src/background.js"], type: "module" };
  manifest.browser_specific_settings = {
    gecko: {
      id: "rosebutton@rosebuttonxxt",
      strict_min_version: "140.0",
      data_collection_permissions: { required: ["none"] },
    },
    gecko_android: { strict_min_version: "142.0" },
  };
  if (target === "firefox") {
    manifest.sidebar_action = { default_title: NAME, default_panel: "src/panel.html", open_at_install: false };
  }
  if (target === "firefox-android") delete manifest.commands;
  return manifest;
}

function filesFor(target = "chrome", version = VERSION) {
  const files = {
    "manifest.json": Buffer.from(`${JSON.stringify(manifestFor(target, version), null, 2)}\n`),
    "src/background.js": Buffer.from("export {};\n"),
    "src/panel.html": Buffer.from("<!doctype html><title>rosebutton</title><p>https://example.invalid/help</p><!-- https://example.invalid/comment --><script type=\"module\" src=\"./panel.js\"></script>\n"),
    "src/panel.js": Buffer.from("document.querySelector('p').textContent = 'https://example.invalid/display';\n// https://example.invalid/documentation\n/* eval('only a comment') */\n"),
    "src/panel.css": Buffer.from("p::after { content: 'https://example.invalid/display'; }\n/* url(https://example.invalid/comment) */\n"),
    "src/assets/fonts/interface.woff2": Buffer.from("wOFF2 fixture bytes\n"),
    "src/assets/fonts/OFL.txt": Buffer.from("SIL OPEN FONT LICENSE Version 1.1\nCopyright fixture\n"),
    LICENSE: Buffer.from("MIT License\n"),
    "PRIVACY.md": Buffer.from("No data collected.\n"),
  };
  for (const size of ICON_SIZES) files[`icons/icon${size}.png`] = png(size);
  return files;
}

function listingFixture() {
  const store = (dataCollection) => ({
    name: NAME,
    shortDescription: DESCRIPTION,
    description: "A sufficiently detailed offline font and color inspection extension.",
    ...(dataCollection ? { dataCollection: { required: ["none"] } } : {}),
  });
  return {
    version: VERSION,
    stores: { chrome: store(false), edge: store(false), firefox: store(true) },
    permissions: [
      { permission: "activeTab", appliesTo: TARGET_NAMES },
      { permission: "scripting", appliesTo: TARGET_NAMES },
      { permission: "storage", appliesTo: TARGET_NAMES },
      { permission: "sidePanel", appliesTo: ["chrome", "edge"] },
    ],
  };
}

function zipOf(files) {
  return makeZip(Object.entries(files).map(([name, data]) => ({ name, data })));
}

function validate(files, { target = "chrome", version = VERSION, listing = listingFixture() } = {}) {
  return validatePackageBytes({ target, buffer: zipOf(files), packageVersion: version, listing });
}

function replaceManifest(files, mutate) {
  const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  mutate(manifest);
  files["manifest.json"] = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  return files;
}

function hasRule(result, rule) {
  return result.errors.some((error) => error.includes(rule));
}

test("accepts well-formed packages for all four targets", () => {
  for (const target of ALL_TARGETS) {
    const result = validate(filesFor(target), { target });
    assert.deepEqual(result.errors, [], `${target}:\n${result.errors.join("\n")}`);
  }
});

test("allows documentation comments and display-only URLs but rejects remote loads", () => {
  const clean = validate(filesFor());
  assert.deepEqual(clean.errors, []);
  const cases = [
    ["src/panel.js", "fetch('https://example.invalid/data');\n"],
    ["src/panel.html", "<img src='https://example.invalid/pixel.png'>\n"],
    ["src/panel.css", "@import url('https://example.invalid/remote.css');\n"],
  ];
  for (const [file, source] of cases) {
    const files = filesFor();
    files[file] = Buffer.from(source);
    const result = validate(files);
    assert.ok(hasRule(result, "offline remote-url"), `${file}:\n${result.errors.join("\n")}`);
  }
});

const manifestRules = [
  ["host-permissions", "host_permissions key", (manifest) => { manifest.host_permissions = []; }],
  ["host-permissions", "optional_host_permissions key", (manifest) => { manifest.optional_host_permissions = []; }],
  ["host-permissions", "host pattern among permissions", (manifest) => { manifest.permissions.push("https://example.invalid/*"); }],
  ["host-permissions", "host pattern among optional permissions", (manifest) => { manifest.optional_permissions = ["*://*/*"]; }],
  ["debugger", "debugger permission", (manifest) => { manifest.permissions.push("debugger"); }],
  ["debugger", "optional debugger permission", (manifest) => { manifest.optional_permissions = ["debugger"]; }],
  ["all-urls", "<all_urls> permission", (manifest) => { manifest.permissions.push("<all_urls>"); }],
  ["all-urls", "<all_urls> in web_accessible_resources", (manifest) => {
    manifest.web_accessible_resources = [{ resources: ["src/panel.css"], matches: ["<all_urls>"] }];
  }],
  ["content-script-matches", "content_scripts", (manifest) => {
    manifest.content_scripts = [{ matches: ["https://example.invalid/*"], js: [] }];
  }],
  ["connect-csp", "CSP without connect-src", (manifest) => { manifest.content_security_policy.extension_pages = "script-src 'self'"; }],
  ["connect-csp", "connect-src 'self'", (manifest) => {
    manifest.content_security_policy.extension_pages = CSP.replace("connect-src 'none'", "connect-src 'self'");
  }],
  ["connect-csp", "no CSP at all", (manifest) => { delete manifest.content_security_policy; }],
  ["csp-remote-source", "remote script host", (manifest) => {
    manifest.content_security_policy.extension_pages = CSP.replace("script-src 'self'", "script-src 'self' https://cdn.example.invalid");
  }],
  ["csp-remote-source", "https: scheme source", (manifest) => {
    manifest.content_security_policy.extension_pages = CSP.replace("font-src 'self'", "font-src 'self' https:");
  }],
  ["csp-remote-source", "wildcard source", (manifest) => {
    manifest.content_security_policy.extension_pages = CSP.replace("img-src 'self' data: blob:", "img-src *");
  }],
  ["csp-dynamic-code", "'unsafe-eval'", (manifest) => {
    manifest.content_security_policy.extension_pages = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'");
  }],
  ["csp-dynamic-code", "'wasm-unsafe-eval' in the sandbox policy", (manifest) => {
    manifest.content_security_policy.sandbox = "sandbox allow-scripts; script-src 'self' 'wasm-unsafe-eval'";
  }],
];

for (const [rule, label, mutate] of manifestRules) {
  test(`rejects the offline manifest rule ${rule}: ${label}`, () => {
    const result = validate(replaceManifest(filesFor(), mutate));
    assert.ok(hasRule(result, `chrome: offline ${rule}: `), result.errors.join("\n"));
  });
}

// One failing fixture per source rule, in every file type the package can hold.
const sourceRules = [
  ["remote-url", "fetch in a .js file", "src/panel.js", "fetch('https://example.invalid/data');\n"],
  ["remote-url", "import in a vendored .mjs file", "src/color/vendor/library.mjs", "import data from 'https://example.invalid/data.js';\n"],
  ["remote-url", "URL bound to a name", "src/background.js", "const API = 'https://example.invalid/api';\nexport const load = () => new Request(API);\n"],
  ["remote-url", "image in .html", "src/panel.html", "<img src='https://example.invalid/pixel.png'>\n"],
  ["remote-url", "stylesheet link in .html", "src/panel.html", "<link rel='stylesheet' href='https://example.invalid/panel.css'>\n"],
  ["remote-url", "@import in .css", "src/panel.css", "@import url('https://example.invalid/remote.css');\n"],
  ["remote-url", "remote font in .css", "src/panel.css", "@font-face { font-family: x; src: url(https://example.invalid/x.woff2); }\n"],
  ["remote-url", "image in a packaged .svg", "src/assets/mark.svg", "<svg xmlns='http://www.w3.org/2000/svg'><image href='https://example.invalid/a.png'/></svg>\n"],
  ["network-api", "fetch of a computed URL", "src/content/picker.js", "fetch(face.src).then(report);\n"],
  ["network-api", "XMLHttpRequest", "src/panel.js", "const request = new XMLHttpRequest();\n"],
  ["network-api", "WebSocket", "src/background.js", "const socket = new WebSocket(endpoint);\n"],
  ["dynamic-code", "eval", "src/panel.js", "eval('2 + 2');\n"],
  ["dynamic-code", "new Function", "src/panel.js", "const f = new Function('return 2');\n"],
  ["dynamic-code", "string timer", "src/panel.js", "setTimeout('refresh()', 100);\n"],
];

for (const [rule, label, file, source] of sourceRules) {
  test(`rejects the offline source rule ${rule}: ${label}`, () => {
    const files = filesFor();
    files[file] = Buffer.from(source);
    const result = validate(files);
    const expected = `chrome: offline ${rule}: ${file}: `;
    assert.ok(result.errors.some((error) => error.startsWith(expected)), `${expected}\n${result.errors.join("\n")}`);
  });
}

test("a URL exported by one packaged file and loaded by another is rejected", () => {
  const files = filesFor();
  files["src/lib/config.js"] = Buffer.from("export const ENDPOINT = 'https://example.invalid/api';\n");
  files["src/panel.js"] = Buffer.from("import { ENDPOINT } from './lib/config.js';\nnew Request(ENDPOINT);\n");
  const result = validate(files);
  assert.ok(
    result.errors.some((error) => error.startsWith("chrome: offline remote-url: src/panel.js: ") && error.includes("exported by src/lib/config.js")),
    result.errors.join("\n"),
  );
});

test("a WebAssembly module must not ship", () => {
  const files = filesFor();
  files["src/color/core.wasm"] = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
  const result = validate(files);
  assert.ok(result.errors.some((error) => error.includes("src/color/core.wasm must not ship (WebAssembly module)")), result.errors.join("\n"));
});

test("requires a packaged woff2 and its OFL 1.1 license", () => {
  for (const [removed, rule] of [
    ["src/assets/fonts/interface.woff2", "offline bundled-font"],
    ["src/assets/fonts/OFL.txt", "offline font-license"],
  ]) {
    const files = filesFor();
    delete files[removed];
    const result = validate(files);
    assert.ok(hasRule(result, rule), result.errors.join("\n"));
  }
});

test("catches every manifest reference and an incorrect icon pixel size", () => {
  const missing = filesFor();
  delete missing["src/background.js"];
  assert.ok(validate(missing).errors.some((error) => error.includes("manifest references a file") && error.includes("src/background.js")));

  const wrong = filesFor();
  wrong["icons/icon128.png"] = png(96);
  assert.ok(validate(wrong).errors.some((error) => error.includes("icons/icon128.png") && error.includes("declares 128")));
});

test("checks package.json and listing version agreement", () => {
  assert.ok(validate(filesFor(), { version: "0.2.0" }).errors.some((error) => error.includes("package.json version 0.2.0")));
  const listing = listingFixture();
  listing.version = "0.2.0";
  assert.ok(validate(filesFor(), { listing }).errors.some((error) => error.includes("listing version 0.2.0")));
});

test("checks store summary and every permission justification", () => {
  const listing = listingFixture();
  listing.stores.firefox.shortDescription = "Drifted";
  listing.permissions = listing.permissions.filter((entry) => entry.permission !== "activeTab");
  const result = validate(filesFor("firefox"), { target: "firefox", listing });
  assert.ok(result.errors.some((error) => error.includes("store summary must equal")));
  assert.ok(result.errors.some((error) => error.includes("no listing justification for permission activeTab")));
});

test("enforces the exact Firefox target manifests", () => {
  const desktop = replaceManifest(filesFor("firefox"), (manifest) => {
    manifest.side_panel = { default_path: "src/panel.html" };
    manifest.permissions.push("sidePanel");
    manifest.minimum_chrome_version = "116";
    manifest.browser_specific_settings.gecko.id = "wrong@example.invalid";
    manifest.browser_specific_settings.gecko.data_collection_permissions.required = [];
  });
  const result = validate(desktop, { target: "firefox" });
  for (const text of ["side_panel is a Chromium-only key", "sidePanel permission is Chromium-only", "minimum_chrome_version", "gecko.id", "exactly [\"none\"]"]) {
    assert.ok(result.errors.some((error) => error.includes(text)), `${text}:\n${result.errors.join("\n")}`);
  }

  const android = replaceManifest(filesFor("firefox-android"), (manifest) => {
    manifest.sidebar_action = { default_panel: "src/panel.html" };
    manifest.browser_specific_settings.gecko_android.strict_min_version = "140.0";
  });
  const androidResult = validate(android, { target: "firefox-android" });
  assert.ok(androidResult.errors.some((error) => error.includes("sidebar_action is unsupported on Android")));
  assert.ok(androidResult.errors.some((error) => error.includes("gecko_android.strict_min_version must be 142.0")));
});

test("rejects development files, dotfiles, source maps and non-allowlisted roots", () => {
  for (const name of ["test/leak.js", "tools/leak.mjs", "store/listing.json", "docs/note.md", "src/.secret", "src/panel.js.map", "package.json"]) {
    const files = filesFor();
    files[name] = Buffer.from("not shipped\n");
    const result = validate(files);
    assert.ok(result.errors.some((error) => error.includes(name)), `${name}:\n${result.errors.join("\n")}`);
  }
  assert.equal(forbiddenEntry("src/../secret"), "absolute or parent-relative path");
  assert.equal(forbiddenEntry("src/"), "directory entry");
});

function temporaryRoot(listing) {
  const root = mkdtempSync(path.join(tmpdir(), "rosebutton-tools-validate-"));
  mkdirSync(path.join(root, "store"), { recursive: true });
  writeFileSync(path.join(root, "package.json"), `${JSON.stringify({ version: listing.version })}\n`);
  writeFileSync(path.join(root, "manifest.json"), `${JSON.stringify(manifestFor("chrome", listing.version), null, 2)}\n`);
  writeFileSync(path.join(root, "store", "listing.json"), `${JSON.stringify(listing, null, 2)}\n`);
  const distDir = path.join(root, "dist");
  mkdirSync(distDir);
  for (const target of TARGET_NAMES) writeFileSync(path.join(distDir, `${target}.zip`), zipOf(filesFor(target, listing.version)));
  return { root, distDir };
}

test("missing media is the sole failure class and the flag converts only that class", () => {
  const listing = loadListing();
  const { root, distDir } = temporaryRoot(listing);
  try {
    const strict = validateDist({ root, distDir, listing, runWebExt: false });
    assert.ok(strict.errors.length > 0);
    assert.ok(strict.errors.every((error) => error.startsWith(MISSING_MEDIA)), strict.errors.join("\n"));

    const allowed = validateDist({ root, distDir, listing, runWebExt: false, allowMissingMedia: true });
    assert.deepEqual(allowed.errors, []);
    assert.ok(allowed.warnings.length > 0);
    assert.ok(allowed.warnings.every((warning) => warning.startsWith(MISSING_MEDIA)), allowed.warnings.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("allow-missing-media does not hide malformed media or wrong dimensions", () => {
  const listing = loadListing();
  const { root, distDir } = temporaryRoot(listing);
  const declaredIcon = listing.media.find((item) => item.role === "store-icon");
  const image = declaredIcon
    ? { source: declaredIcon.file, width: declaredIcon.width, height: declaredIcon.height }
    : null;
  assert.ok(image, "the listing must declare its store icon");
  try {
    const file = path.join(root, image.source);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, png(64));
    const result = validateDist({ root, distDir, listing, runWebExt: false, allowMissingMedia: true });
    assert.ok(result.errors.some((error) => error.includes(image.source) && error.includes("64x64") && !error.startsWith(MISSING_MEDIA)), result.errors.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("validateDist rejects an Android archive because AMO ships only firefox.zip", () => {
  const listing = loadListing();
  const { root, distDir } = temporaryRoot(listing);
  try {
    writeFileSync(path.join(distDir, "firefox-android.zip"), zipOf(filesFor("firefox-android")));
    const result = validateDist({ root, distDir, listing, runWebExt: false, allowMissingMedia: true });
    assert.ok(result.errors.some((error) => error.includes("firefox-android.zip is not a release artifact")), result.errors.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("source media validation separates missing files from invalid PNGs", () => {
  const listing = loadListing();
  const root = mkdtempSync(path.join(tmpdir(), "rosebutton-tools-media-"));
  try {
    const missing = validateListingImages(listing, { root });
    assert.ok(missing.length > 0);
    assert.ok(missing.every((error) => error.startsWith(MISSING_MEDIA)), missing.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the committed store markdown and fixture package versions are readable", () => {
  const listing = loadListing();
  const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(listing.version, packageJson.version);
});
