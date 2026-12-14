import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_ROOT, repositoryRoot } from "../tools/repo-root.mjs";
import {
  GECKO_ID,
  RELEASE_TARGET_NAMES,
  TARGET_NAMES,
  manifestFor,
  manifestJsonFor,
} from "../tools/browser-targets.mjs";
import { build, makeZip, packageFiles } from "../tools/build.mjs";
import { readZip } from "../tools/zip.mjs";

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
  "font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// A 1x1 transparent PNG; build copies icons without decoding them.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const ICON_FILES = ["icon16.png", "icon32.png", "icon48.png", "icon96.png", "icon128.png"];

function canonicalManifest() {
  return {
    manifest_version: 3,
    name: "rosebutton — fonts & colors",
    version: "0.1.0",
    description: "Click a page to get the font of the selected text, or the clicked pixel's color.",
    minimum_chrome_version: "116",
    permissions: ["activeTab", "scripting", "storage", "sidePanel"],
    background: { service_worker: "src/background.js", type: "module" },
    action: {
      default_title: "rosebutton — fonts & colors",
      default_icon: Object.fromEntries(ICON_FILES.map((name) => [name.slice(4, -4), `icons/${name}`])),
    },
    side_panel: { default_path: "src/panel.html" },
    commands: {
      "toggle-picker": {
        suggested_key: { default: "Alt+Shift+R" },
        description: "Turn the picker on or off for this tab",
      },
    },
    content_security_policy: { extension_pages: CSP },
    icons: Object.fromEntries(ICON_FILES.map((name) => [name.slice(4, -4), `icons/${name}`])),
  };
}

function whitelistFiles() {
  const files = {
    "manifest.json": `${JSON.stringify(canonicalManifest(), null, 2)}\n`,
    "src/background.js": 'import { MSG } from "./lib/messages.js";\nexport { MSG };\n',
    "src/lib/messages.js": "export const MSG = Object.freeze({});\n",
    "src/panel.html": "<!doctype html><title>rosebutton</title>\n",
    "src/panel.js": "export {};\n",
    "src/content/picker.js": "(() => {})();\n",
    "src/fonts/OFL.txt": "SIL OPEN FONT LICENSE Version 1.1\n",
    "src/fonts/JetBrainsMonoNLNerdFontMono-Regular.woff2": Buffer.from([0, 1, 2, 3]),
    LICENSE: "MIT License\n",
    "PRIVACY.md": "# Privacy\n\nThe extension never sends anything.\n",
  };
  for (const name of ICON_FILES) files[`icons/${name}`] = PNG;
  return files;
}

function excludedFiles() {
  return {
    "test/dev.test.js": "throw new Error('never shipped');\n",
    "tools/dev.mjs": "throw new Error('never shipped');\n",
    "store/listing.json": "{}\n",
    "docs/CONTRACT.md": "internal\n",
    "node_modules/pkg/index.js": "throw new Error('never shipped');\n",
    ".github/workflows/ci.yml": "name: ci\n",
    "src/.hidden.js": "throw new Error('never shipped');\n",
    "src/app.js.map": "{}\n",
    "icons/.DS_Store": "junk\n",
    "dist/old.zip": "stale\n",
    ".DS_Store": "junk\n",
  };
}

function makeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function writeTree(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

/**
 * Writes a complete fixture checkout. `omit` drops one whitelisted file so tests
 * can exercise manifest-to-package validation.
 */
function makeFixture(options = {}) {
  const root = makeTempDir("rosebutton-fixture-");
  const files = { ...whitelistFiles(), ...excludedFiles() };
  if (options.omit) delete files[options.omit];
  writeTree(root, files);
  return {
    root,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function walk(root, relative = "", files = []) {
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(root, child, files);
    else files.push(child);
  }
  return files;
}

function sortNames(names) {
  return [...names].sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
}

/** Central-directory records of an archive, in write order. */
function centralEntries(buffer) {
  const eocd = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(eocd), 0x06054b50);
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    entries.push({
      name: buffer.toString("utf8", offset + 46, offset + 46 + nameLength),
      time: buffer.readUInt16LE(offset + 12),
      date: buffer.readUInt16LE(offset + 14),
      mode: buffer.readUInt32LE(offset + 38) >>> 16,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test("repositoryRoot prefers options.root, then ROSEBUTTONXXT_ROOT, then the module root", () => {
  const previous = process.env.ROSEBUTTONXXT_ROOT;
  try {
    assert.equal(repositoryRoot({ root: "relative/checkout" }), path.resolve("relative/checkout"));

    process.env.ROSEBUTTONXXT_ROOT = "/fast/scratch/rosebuttonxxt-release/fixture";
    assert.equal(repositoryRoot(), path.resolve(process.env.ROSEBUTTONXXT_ROOT));
    assert.equal(repositoryRoot({ root: "explicit" }), path.resolve("explicit"));

    process.env.ROSEBUTTONXXT_ROOT = "  ";
    assert.equal(repositoryRoot(), DEFAULT_ROOT);

    delete process.env.ROSEBUTTONXXT_ROOT;
    assert.equal(repositoryRoot(), DEFAULT_ROOT);
    assert.ok(path.isAbsolute(DEFAULT_ROOT));
  } finally {
    if (previous === undefined) delete process.env.ROSEBUTTONXXT_ROOT;
    else process.env.ROSEBUTTONXXT_ROOT = previous;
  }
});

test("four target manifests derive from the canonical manifest", () => {
  const fixture = makeFixture();
  try {
    const base = canonicalManifest();
    for (const target of ["chrome", "edge"]) {
      assert.deepEqual(manifestFor(target, { root: fixture.root }), base, target);
    }

    const firefox = manifestFor("firefox", { root: fixture.root });
    assert.deepEqual(firefox.permissions, ["activeTab", "scripting", "storage"]);
    assert.equal(firefox.side_panel, undefined);
    assert.equal(firefox.minimum_chrome_version, undefined);
    assert.deepEqual(firefox.background, { scripts: ["src/background.js"], type: "module" });
    assert.equal(firefox.background.service_worker, undefined);
    assert.equal(firefox.sidebar_action.default_panel, "src/panel.html");
    assert.equal(firefox.sidebar_action.open_at_install, false);
    assert.deepEqual(firefox.browser_specific_settings.gecko, {
      id: GECKO_ID,
      strict_min_version: "140.0",
      data_collection_permissions: { required: ["none"] },
    });
    assert.deepEqual(firefox.browser_specific_settings.gecko_android, { strict_min_version: "142.0" });
    assert.deepEqual(firefox.commands, base.commands);
    assert.deepEqual(firefox.icons, base.icons);
    assert.deepEqual(firefox.content_security_policy, base.content_security_policy);

    const android = manifestFor("firefox-android", { root: fixture.root });
    assert.equal(android.sidebar_action, undefined);
    assert.equal(android.side_panel, undefined);
    assert.deepEqual(android.background, { scripts: ["src/background.js"], type: "module" });
    assert.deepEqual(android.browser_specific_settings.gecko, firefox.browser_specific_settings.gecko);
    assert.deepEqual(android.browser_specific_settings.gecko_android, { strict_min_version: "142.0" });
    assert.equal(android.commands, undefined);
    assert.deepEqual(android.content_security_policy, base.content_security_policy);

    for (const target of TARGET_NAMES) {
      const json = manifestJsonFor(target, { root: fixture.root });
      assert.ok(json.endsWith("\n"), target);
      assert.deepEqual(JSON.parse(json), manifestFor(target, { root: fixture.root }));
      assert.equal(json.includes(GECKO_ID), target === "firefox" || target === "firefox-android");
    }
  } finally {
    fixture.cleanup();
  }
});

test("every packaged manifest keeps the offline CSP and manifest version 3", async () => {
  const fixture = makeFixture();
  const outDir = makeTempDir("rosebutton-csp-");
  try {
    const results = await build({ root: fixture.root, outDir });
    for (const result of results) {
      const manifest = JSON.parse(readFileSync(path.join(result.dir, "manifest.json"), "utf8"));
      assert.equal(manifest.manifest_version, 3, result.target);
      assert.equal(manifest.content_security_policy.extension_pages, CSP, result.target);
      assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
      assert.equal(manifest.host_permissions, undefined, result.target);
    }
  } finally {
    fixture.cleanup();
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("release builds write three loadable trees and reproducible whitelisted zips", async () => {
  const fixture = makeFixture();
  const outA = makeTempDir("rosebutton-build-a-");
  const outB = makeTempDir("rosebutton-build-b-");
  try {
    const first = await build({ root: fixture.root, outDir: outA });
    assert.deepEqual(first.map((result) => result.target), [...RELEASE_TARGET_NAMES]);
    assert.equal(first.some((result) => result.target === "firefox-android"), false);

    for (const result of first) {
      assert.ok(result.files.includes("manifest.json"), result.target);
      assert.ok(result.files.includes("src/background.js"), result.target);
      assert.ok(result.files.includes("src/panel.html"), result.target);
      assert.ok(result.files.includes("src/fonts/OFL.txt"), result.target);
      assert.ok(result.files.includes("icons/icon128.png"), result.target);
      assert.ok(result.files.includes("LICENSE"), result.target);
      assert.ok(result.files.includes("PRIVACY.md"), result.target);

      for (const file of result.files) {
        assert.match(file, /^(manifest\.json|src\/|icons\/|LICENSE$|PRIVACY\.md$)/, `${result.target}: ${file}`);
        assert.equal(file.split("/").some((part) => part.startsWith(".")), false, `${result.target}: ${file}`);
        assert.equal(file.endsWith(".map"), false, `${result.target}: ${file}`);
      }
      for (const forbidden of ["test/", "tools/", "store/", "docs/", "node_modules/", ".github/", "dist/"]) {
        assert.equal(result.files.some((file) => file.startsWith(forbidden)), false, `${result.target}: ${forbidden}`);
      }

      assert.deepEqual(walk(result.dir).sort(), [...result.files].sort(), result.target);
      assert.match(result.sha256, /^[0-9a-f]{64}$/);
      assert.ok(result.zipBytes > 1000);

      const archive = readFileSync(result.zip);
      const { names, entries } = readZip(archive);
      assert.deepEqual(names, result.files, result.target);
      assert.deepEqual(names, sortNames(names), `${result.target}: zip order`);
      assert.deepEqual(JSON.parse(entries.get("manifest.json").toString("utf8")), JSON.parse(
        readFileSync(path.join(result.dir, "manifest.json"), "utf8"),
      ));
      assert.equal(archive.readUInt16LE(10), 0, `${result.target}: DOS time`);
      assert.equal(archive.readUInt16LE(12), 0x21, `${result.target}: DOS date`);

      const central = centralEntries(archive);
      assert.deepEqual(central.map((entry) => entry.name), names);
      for (const entry of central) {
        assert.equal(entry.time, 0, `${result.target}: ${entry.name} time`);
        assert.equal(entry.date, 0x21, `${result.target}: ${entry.name} date`);
        assert.equal(entry.mode, 0o100644, `${result.target}: ${entry.name} mode`);
        assert.equal(entry.name.endsWith("/"), false, `${result.target}: directory entry`);
      }
    }

    const second = await build({ root: fixture.root, outDir: outB });
    for (let index = 0; index < first.length; index += 1) {
      assert.equal(first[index].sha256, second[index].sha256, first[index].target);
      assert.ok(
        readFileSync(first[index].zip).equals(readFileSync(second[index].zip)),
        `${first[index].target} zip bytes differ between builds`,
      );
    }
  } finally {
    fixture.cleanup();
    rmSync(outA, { recursive: true, force: true });
    rmSync(outB, { recursive: true, force: true });
  }
});

test("the explicit Android sideload build writes only an unpacked tree", async () => {
  const fixture = makeFixture();
  const outDir = makeTempDir("rosebutton-android-sideload-");
  try {
    const [result] = await build({ root: fixture.root, outDir, targets: ["firefox-android"] });
    assert.equal(result.target, "firefox-android");
    assert.equal(result.zip, null);
    assert.equal(result.sha256, null);
    assert.equal(result.zipBytes, 0);
    assert.ok(result.files.includes("src/panel.html"));
    assert.equal(readFileSync(path.join(outDir, "firefox-android", "manifest.json"), "utf8").includes("sidebar_action"), false);
    assert.equal(readdirSync(outDir).includes("firefox-android.zip"), false);
  } finally {
    fixture.cleanup();
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("packageFiles ships the whitelist and excludes development files", () => {
  const fixture = makeFixture();
  try {
    const files = packageFiles(fixture.root);
    assert.deepEqual(files, sortNames(files));
    for (const name of Object.keys(whitelistFiles())) {
      if (name === "manifest.json") continue;
      assert.ok(files.includes(name), `missing ${name}`);
    }
    for (const name of Object.keys(excludedFiles())) {
      assert.equal(files.includes(name), false, `leaked ${name}`);
    }
    assert.ok(files.includes("src/fonts/OFL.txt"));
  } finally {
    fixture.cleanup();
  }
});

test("build refuses a manifest that references an unpackaged file and unknown targets", async () => {
  const fixture = makeFixture({ omit: "src/panel.html" });
  const outDir = makeTempDir("rosebutton-invalid-");
  try {
    await assert.rejects(
      () => build({ root: fixture.root, outDir }),
      /manifest references a file that is not packaged: src\/panel\.html/,
    );
    await assert.rejects(
      () => build({ root: fixture.root, outDir, targets: ["opera"] }),
      /Unknown target: opera/,
    );
  } finally {
    fixture.cleanup();
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("makeZip sorts entries bytewise, stamps 1980 and reads back", () => {
  const entries = [
    { name: "z-last.txt", data: Buffer.from("last") },
    { name: "a-first.txt", data: Buffer.from("first") },
    { name: "src/middle.js", data: Buffer.from("export {};\n") },
  ];
  const archive = makeZip(entries);
  const reversed = makeZip([...entries].reverse());
  assert.ok(archive.equals(reversed));

  const { names, entries: read } = readZip(archive);
  assert.deepEqual(names, ["a-first.txt", "src/middle.js", "z-last.txt"]);
  assert.equal(read.get("src/middle.js").toString("utf8"), "export {};\n");
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  assert.equal(archive.readUInt16LE(10), 0);
  assert.equal(archive.readUInt16LE(12), 0x21);

  const central = centralEntries(archive);
  assert.deepEqual(central.map((entry) => entry.name), names);
  assert.ok(central.every((entry) => entry.mode === 0o100644));
});

test("build CLI accepts an explicit --root", () => {
  const fixture = makeFixture();
  const outDir = makeTempDir("rosebutton-cli-");
  try {
    const stdout = execFileSync(
      process.execPath,
      [
        path.join(DEFAULT_ROOT, "tools", "build.mjs"),
        "--root",
        fixture.root,
        "--out",
        outDir,
        "--target",
        "firefox-android",
        "--no-zip",
      ],
      { encoding: "utf8", env: { ...process.env, TMPDIR: tmpdir() } },
    );
    assert.match(stdout, /firefox-android: /);
    const manifest = JSON.parse(readFileSync(path.join(outDir, "firefox-android", "manifest.json"), "utf8"));
    assert.equal(manifest.sidebar_action, undefined);
    assert.equal(manifest.browser_specific_settings.gecko_android.strict_min_version, "142.0");
    assert.equal(readdirSync(outDir).includes("chrome"), false);
  } finally {
    fixture.cleanup();
    rmSync(outDir, { recursive: true, force: true });
  }
});
