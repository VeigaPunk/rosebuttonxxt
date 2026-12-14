// Builds the store packages, plus Android only when explicitly requested.
//
//   node tools/build.mjs                          # chrome, edge and firefox into dist/
//   node tools/build.mjs --target firefox         # one target
//   node tools/build.mjs --root /path/to/checkout --out dist --list
//
// Each store target gets an unpacked tree at `<out>/<target>/` and a zip at
// `<out>/<target>.zip`. Explicit Android sideload builds emit only the tree.
// The zips are reproducible: entries are sorted, the
// timestamp is fixed at 1980-01-01 00:00, and every entry gets mode 0644.
//
// `manifest.json` stays canonical; tools/browser-targets.mjs derives the Firefox
// desktop and Firefox for Android manifests from it. There is no fallback: a
// target whose manifest cannot be derived fails the build.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";

import {
  FIREFOX_ANDROID_MIN_VERSION,
  FIREFOX_MIN_VERSION,
  GECKO_ID,
  RELEASE_TARGET_NAMES,
  TARGET_NAMES,
  manifestFor,
  manifestJsonFor,
} from "./browser-targets.mjs";
import { repositoryRoot } from "./repo-root.mjs";

/** Files and directories copied into every package, relative to the repo root. */
export const PACKAGE_ENTRIES = Object.freeze(["manifest.json", "src", "icons", "LICENSE", "PRIVACY.md"]);

/** Directories that never ship, even when nested inside a packaged directory. */
const EXCLUDED_DIRECTORIES = new Set([".git", ".github", "node_modules", "dist"]);

/** Fixed DOS timestamp: 1980-01-01 00:00:00, the earliest a zip can represent. */
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

/**
 * Builds every target (or only `targets`) and writes the unpacked trees and zips.
 *
 * @param {{ root?: string, targets?: string[], outDir?: string, distDir?: string, zip?: boolean }} [options]
 * @returns {Promise<Array<{ target: string, dir: string, zip: string|null, files: string[], zipBytes: number, sha256: string|null }>>}
 */
export async function build(options = {}) {
  const root = repositoryRoot(options);
  const targets = options.targets ?? RELEASE_TARGET_NAMES;
  const outDir = path.resolve(options.outDir ?? options.distDir ?? path.join(root, "dist"));
  const results = [];
  mkdirSync(outDir, { recursive: true });
  rmSync(path.join(outDir, "firefox-android.zip"), { force: true });

  for (const target of targets) {
    if (!TARGET_NAMES.includes(target)) throw new Error(`Unknown target: ${target}`);
  }

  for (const target of targets) {
    const manifest = manifestFor(target, { root });
    const files = packageFiles(root);
    validateManifest(manifest, target, files);

    const dir = path.join(outDir, target);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });

    const manifestBytes = Buffer.from(manifestJsonFor(target, { root }), "utf8");
    writeFileSync(path.join(dir, "manifest.json"), manifestBytes);

    const entries = [{ name: "manifest.json", data: manifestBytes }];
    for (const file of files) {
      if (file === "manifest.json") continue;
      const data = readFileSync(path.join(root, file));
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), data);
      entries.push({ name: file, data });
    }

    let zipPath = null;
    let zipBytes = 0;
    let sha256 = null;
    // Android is an explicit sideload and end-to-end target. AMO uses firefox.zip for both
    // Firefox applications, so an Android archive is never a release artifact.
    if ((options.zip ?? true) && target !== "firefox-android") {
      const archive = makeZip(entries);
      zipPath = path.join(outDir, `${target}.zip`);
      writeFileSync(zipPath, archive);
      zipBytes = archive.length;
      sha256 = createHash("sha256").update(archive).digest("hex");
    }

    results.push({
      target,
      dir,
      zip: zipPath,
      files: entries.map((entry) => entry.name).sort(compareNames),
      zipBytes,
      sha256,
    });
  }

  return results;
}

/**
 * The repo files that belong in a package, sorted bytewise by UTF-8 name.
 *
 * @param {string} [root]
 * @returns {string[]}
 */
export function packageFiles(root = repositoryRoot()) {
  const files = [];
  for (const entry of PACKAGE_ENTRIES) {
    const absolute = path.join(root, entry);
    if (!existsSync(absolute)) continue;
    if (statSync(absolute).isDirectory()) walk(entry);
    else files.push(entry);
  }
  return files.sort(compareNames);

  function walk(relative) {
    for (const child of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (child.name.startsWith(".") || EXCLUDED_DIRECTORIES.has(child.name)) continue;
      const childRelative = `${relative}/${child.name}`;
      if (child.isDirectory()) {
        walk(childRelative);
      } else if (child.isFile()) {
        if (child.name.endsWith(".map")) continue;
        files.push(childRelative);
      }
    }
  }
}

function compareNames(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function validateManifest(manifest, target, files) {
  if (manifest.manifest_version !== 3) throw new Error(`${target}: manifest_version must be 3`);
  for (const field of ["name", "version", "description"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim() === "") {
      throw new Error(`${target}: manifest is missing "${field}"`);
    }
  }

  if (target === "firefox" || target === "firefox-android") {
    if (manifest.side_panel) throw new Error(`${target}: side_panel is a Chrome-only key`);
    if ((manifest.permissions ?? []).includes("sidePanel")) {
      throw new Error(`${target}: the sidePanel permission is Chrome-only`);
    }
    if (manifest.minimum_chrome_version) {
      throw new Error(`${target}: minimum_chrome_version is a Chrome-only key`);
    }
    if (!Array.isArray(manifest.background?.scripts) || manifest.background.scripts.length === 0) {
      throw new Error(`${target}: background.scripts is required (Firefox has no MV3 service worker)`);
    }
    if (manifest.background.service_worker) {
      throw new Error(`${target}: background.service_worker is not supported in Firefox`);
    }
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko) throw new Error(`${target}: browser_specific_settings.gecko is required for AMO`);
    if (gecko.id !== GECKO_ID) {
      throw new Error(`${target}: gecko.id must be ${GECKO_ID}, got ${gecko.id}`);
    }
    const declared = gecko.data_collection_permissions?.required;
    if (!Array.isArray(declared) || declared.length !== 1 || declared[0] !== "none") {
      throw new Error(`${target}: data_collection_permissions.required must be ["none"] for an offline extension`);
    }
    if (gecko.strict_min_version !== FIREFOX_MIN_VERSION) {
      throw new Error(`${target}: gecko.strict_min_version must be ${FIREFOX_MIN_VERSION}`);
    }
    const android = manifest.browser_specific_settings?.gecko_android;
    if (android?.strict_min_version !== FIREFOX_ANDROID_MIN_VERSION) {
      throw new Error(`${target}: gecko_android.strict_min_version must be ${FIREFOX_ANDROID_MIN_VERSION}`);
    }
    if (target === "firefox") {
      if (!manifest.sidebar_action?.default_panel) {
        throw new Error("firefox: sidebar_action.default_panel is required");
      }
    } else {
      if (manifest.sidebar_action) throw new Error("firefox-android: sidebar_action is unsupported");
      if (manifest.commands) throw new Error("firefox-android: commands is unsupported");
    }
  } else if (!manifest.background?.service_worker) {
    throw new Error(`${target}: background.service_worker is required`);
  }

  const present = new Set(files);
  for (const referenced of manifestPaths(manifest)) {
    if (!present.has(referenced)) {
      throw new Error(`${target}: manifest references a file that is not packaged: ${referenced}`);
    }
  }
}

/** Every local file path a manifest points at. */
export function manifestPaths(manifest) {
  const paths = new Set();
  const add = (value) => {
    if (typeof value === "string" && value && !value.includes("://") && !value.startsWith("/")) {
      paths.add(value.replace(/^\.\//, ""));
    }
  };
  const addIcon = (value) => {
    if (typeof value === "string") add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(add);
  };

  add(manifest.background?.service_worker);
  add(manifest.background?.page);
  for (const script of manifest.background?.scripts ?? []) add(script);
  for (const contentScript of manifest.content_scripts ?? []) {
    for (const script of contentScript.js ?? []) add(script);
    for (const style of contentScript.css ?? []) add(style);
  }
  add(manifest.options_ui?.page);
  add(manifest.devtools_page);
  add(manifest.side_panel?.default_path);
  add(manifest.sidebar_action?.default_panel);
  add(manifest.action?.default_popup);
  addIcon(manifest.action?.default_icon);
  addIcon(manifest.icons);
  addIcon(manifest.sidebar_action?.default_icon);
  for (const resourceGroup of manifest.web_accessible_resources ?? []) {
    for (const resource of resourceGroup.resources ?? []) {
      if (!resource.includes("*")) add(resource);
    }
  }
  return paths;
}

/**
 * Writes a deterministic zip: sorted entries, fixed 1980 timestamps, deflate
 * unless stored is smaller, mode 0644.
 *
 * @param {Array<{name: string, data: Buffer}>} entries
 * @returns {Buffer}
 */
export function makeZip(entries) {
  const sorted = [...entries].sort((left, right) => compareNames(left.name, right.name));
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of sorted) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const deflated = deflateRawSync(entry.data, { level: 9 });
    const stored = deflated.length >= entry.data.length;
    const payload = stored ? entry.data : deflated;
    const method = stored ? 0 : 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, name, payload);
    central.push({
      name,
      crc,
      method,
      compressedSize: payload.length,
      size: entry.data.length,
      offset,
    });
    offset += local.length + name.length + payload.length;
  }

  const centralStart = offset;
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x031e, 4); // made by Unix, version 3.0
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.compressedSize, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.name.length, 28);
    header.writeUInt16LE(0, 30); // extra
    header.writeUInt16LE(0, 32); // comment
    header.writeUInt16LE(0, 34); // disk
    header.writeUInt16LE(0, 36); // internal attributes
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attributes: regular 0644
    header.writeUInt32LE(entry.offset, 42);
    chunks.push(header, entry.name);
    offset += header.length + entry.name.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, end]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** CLI entry point. */
async function main(argv) {
  const args = { root: undefined, targets: [], outDir: undefined, zip: true, list: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--target") {
      const value = argv[++index];
      if (!value) throw new Error("--target needs a value");
      args.targets = value === "all" ? [...TARGET_NAMES] : value.split(",");
    } else if (argument === "--root") {
      args.root = argv[++index];
      if (!args.root) throw new Error("--root needs a value");
    } else if (argument === "--out") {
      args.outDir = argv[++index];
      if (!args.outDir) throw new Error("--out needs a value");
    } else if (argument === "--no-zip") {
      args.zip = false;
    } else if (argument === "--list") {
      args.list = true;
    } else if (argument === "--help" || argument === "-h") {
      console.log("Usage: node tools/build.mjs [--root DIR] [--target chrome|edge|firefox|firefox-android|all] [--out DIR] [--no-zip] [--list]");
      return;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  const root = repositoryRoot({ root: args.root });
  const results = await build({
    root,
    targets: args.targets.length > 0 ? args.targets : [...RELEASE_TARGET_NAMES],
    outDir: args.outDir,
    zip: args.zip,
  });

  for (const result of results) {
    console.log(`${result.target}: ${path.relative(root, result.dir) || result.dir} (${result.files.length} files)`);
    if (result.zip) {
      console.log(
        `${result.target}: ${path.relative(root, result.zip) || result.zip} (${formatBytes(result.zipBytes)}, sha256 ${result.sha256})`,
      );
    }
    if (args.list) {
      for (const file of result.files) console.log(`  ${file}`);
    }
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`build failed: ${error.message}`);
    process.exitCode = 1;
  });
}
