// Validates the three store packages, their offline guarantees and the generated
// submission bundles. Missing capture artwork is deliberately a separate error
// class so a development build can proceed without weakening any other check.
//
//   node tools/validate-packages.mjs [--dir dist] [--root DIR]
//   node tools/validate-packages.mjs --allow-missing-media --no-web-ext --json

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { manifestPaths } from "./build.mjs";
import { scanPackagedSources } from "./offline.mjs";
import { pngSize } from "./png.mjs";
import { repositoryRoot } from "./repo-root.mjs";
import { PRODUCT_NAME, STORE_LIMITS, STORE_NAMES, bundleListing, loadListing, validateListing } from "./store-listing.mjs";
import { readZip } from "./zip.mjs";

export const TARGET_NAMES = ["chrome", "edge", "firefox"];
export const MISSING_MEDIA = "[missing-media]";
// The identity and version floors are written out here rather than imported
// from browser-targets.mjs: the validator checks what the builder produced, so
// a change to one of them has to be made, deliberately, in both places.
export const GECKO_ID = "rosebutton@rosebuttonxxt";

const STORE_FOR_TARGET = { chrome: "chrome", edge: "edge", firefox: "firefox", "firefox-android": "firefox" };
const FORBIDDEN_PATHS = [
  { pattern: /^(?:test|tools|store|docs|node_modules|dist)(?:\/|$)/, why: "development or release sources" },
  { pattern: /^\.github(?:\/|$)/, why: "CI configuration" },
  { pattern: /(?:^|\/)__MACOSX(?:\/|$)/, why: "macOS archive metadata" },
  { pattern: /\.map$/i, why: "source map" },
  { pattern: /\.(?:crx|pem|xpi)$/i, why: "signing artifact" },
  // The listing answers "no WebAssembly"; the CSP would refuse to compile it anyway.
  { pattern: /\.wasm$/i, why: "WebAssembly module" },
];
/** Unquoted CSP sources that cannot reach the network. */
const LOCAL_CSP_SOURCES = new Set(["data:", "blob:"]);
const ALLOWED_ROOT_FILES = new Set(["manifest.json", "LICENSE", "PRIVACY.md"]);
const LOAD_PATH_KEYS = new Set([
  "default_path",
  "default_panel",
  "default_popup",
  "page",
  "service_worker",
  "managed_schema",
]);

/** True when a zip entry name must not appear in a store package. */
export function forbiddenEntry(name) {
  if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
    return "absolute or parent-relative path";
  }
  if (name.endsWith("/")) return "directory entry";
  if (name.split("/").some((part) => part.startsWith("."))) return "dotfile";
  for (const rule of FORBIDDEN_PATHS) {
    if (rule.pattern.test(name)) return rule.why;
  }
  if (!ALLOWED_ROOT_FILES.has(name) && !name.startsWith("src/") && !name.startsWith("icons/")) {
    return "outside the package allowlist";
  }
  return null;
}

/** Declared icon paths in a manifest, with the pixel size each key promises. */
export function declaredIcons(manifest) {
  const icons = [];
  const addMap = (map, label) => {
    if (!map) return;
    if (typeof map === "string") {
      icons.push({ path: map, size: null, label });
      return;
    }
    for (const [size, file] of Object.entries(map)) {
      icons.push({ path: file, size: /^\d+$/.test(size) ? Number(size) : null, label: `${label}[${size}]` });
    }
  };
  addMap(manifest.icons, "icons");
  addMap(manifest.action?.default_icon, "action.default_icon");
  addMap(manifest.sidebar_action?.default_icon, "sidebar_action.default_icon");
  return icons;
}

function fail(errors, message) {
  errors.push(message);
}

function checkCommonManifestRules(manifest, target, errors) {
  if (manifest.manifest_version !== 3) fail(errors, `${target}: manifest_version must be 3`);
  for (const field of ["name", "version", "description"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim() === "") {
      fail(errors, `${target}: manifest is missing "${field}"`);
    }
  }
  if (manifest.name !== PRODUCT_NAME) fail(errors, `${target}: manifest name must be ${PRODUCT_NAME}`);
  if (typeof manifest.description === "string" && manifest.description.length > STORE_LIMITS.chrome.shortDescription) {
    fail(
      errors,
      `${target}: manifest description is ${manifest.description.length}/${STORE_LIMITS.chrome.shortDescription} characters`,
    );
  }
  if (!/^\d+(?:\.\d+){0,3}$/.test(manifest.version ?? "")) {
    fail(errors, `${target}: manifest version must contain one to four numeric components`);
  }

  // Offline manifest rules. The presence of a host-permission key is rejected,
  // even when its array is empty: the shipped policy is that neither key exists.
  for (const key of ["host_permissions", "optional_host_permissions"]) {
    if (Object.hasOwn(manifest, key)) fail(errors, `${target}: offline host-permissions: ${key} must not be present`);
  }
  const permissions = [...(manifest.permissions ?? []), ...(manifest.optional_permissions ?? [])];
  if (permissions.includes("debugger")) fail(errors, `${target}: offline debugger: the debugger permission is forbidden`);
  // Anywhere: permissions, content-script or web-accessible-resource matches, externally_connectable.
  if (JSON.stringify(manifest).includes("<all_urls>")) {
    fail(errors, `${target}: offline all-urls: <all_urls> must not appear anywhere in the manifest`);
  }
  for (const permission of permissions) {
    if (typeof permission === "string" && /^(?:\*|https?|wss?):\/\//i.test(permission)) {
      fail(errors, `${target}: offline host-permissions: host pattern in permissions: ${permission}`);
    }
  }
  if (Object.hasOwn(manifest, "content_scripts")) {
    fail(errors, `${target}: offline content-script-matches: content_scripts must not declare matches`);
  }

  const policies = manifest.content_security_policy;
  const directivesOf = (policy) =>
    typeof policy === "string"
      ? policy.split(";").map((part) => part.trim().split(/\s+/)).filter((part) => part.length > 1)
      : [];
  const connect = directivesOf(policies?.extension_pages).find(([name]) => name.toLowerCase() === "connect-src");
  if (!connect || connect.length !== 2 || connect[1] !== "'none'") {
    fail(errors, `${target}: offline connect-csp: extension_pages CSP must contain exactly connect-src 'none'`);
  }
  // No policy may name a network source or allow code built from strings.
  const named = typeof policies === "string" ? [["content_security_policy", policies]] : Object.entries(policies ?? {});
  for (const [policyName, policy] of named) {
    for (const [directive, ...sources] of directivesOf(policy)) {
      for (const source of sources) {
        const lower = source.toLowerCase();
        if (lower === "'unsafe-eval'" || lower === "'wasm-unsafe-eval'") {
          fail(errors, `${target}: offline csp-dynamic-code: ${policyName} ${directive} allows ${source}`);
        } else if (!lower.startsWith("'") && !LOCAL_CSP_SOURCES.has(lower)) {
          fail(errors, `${target}: offline csp-remote-source: ${policyName} ${directive} allows ${source}`);
        }
      }
    }
  }
}

function checkGecko(manifest, target, errors) {
  const settings = manifest.browser_specific_settings;
  const gecko = settings?.gecko;
  const android = settings?.gecko_android;
  if (!gecko) {
    fail(errors, `${target}: browser_specific_settings.gecko is required for AMO signing`);
    return;
  }
  if (gecko.id !== GECKO_ID) fail(errors, `${target}: gecko.id must be ${GECKO_ID}`);
  if (gecko.strict_min_version !== "140.0") fail(errors, `${target}: gecko.strict_min_version must be 140.0`);
  if (android?.strict_min_version !== "142.0") {
    fail(errors, `${target}: gecko_android.strict_min_version must be 142.0`);
  }
  const declared = gecko.data_collection_permissions?.required;
  if (!Array.isArray(declared) || declared.length !== 1 || declared[0] !== "none") {
    fail(errors, `${target}: gecko.data_collection_permissions.required must be exactly ["none"]`);
  }
}

function checkTargetManifestRules(manifest, target, errors) {
  const firefox = target === "firefox" || target === "firefox-android";
  if (target === "firefox-android" && manifest.commands) {
    fail(errors, "firefox-android: commands is unsupported on Android and must be absent");
  } else if (target !== "firefox-android" && !manifest.commands?.["toggle-picker"]) {
    fail(errors, `${target}: commands.toggle-picker must be preserved`);
  }
  if (!firefox) {
    if (manifest.browser_specific_settings) fail(errors, `${target}: browser_specific_settings is Firefox-only`);
    if (manifest.sidebar_action) fail(errors, `${target}: sidebar_action is Firefox-only`);
    if (!manifest.background?.service_worker) fail(errors, `${target}: background.service_worker is required`);
    if (manifest.side_panel?.default_path !== "src/panel.html") {
      fail(errors, `${target}: side_panel.default_path must be src/panel.html`);
    }
    if (!(manifest.permissions ?? []).includes("sidePanel")) {
      fail(errors, `${target}: the sidePanel permission is required by the side panel UI`);
    }
    return;
  }

  if (manifest.side_panel) fail(errors, `${target}: side_panel is a Chromium-only key`);
  if ((manifest.permissions ?? []).includes("sidePanel")) {
    fail(errors, `${target}: the sidePanel permission is Chromium-only`);
  }
  if (manifest.minimum_chrome_version) fail(errors, `${target}: minimum_chrome_version is a Chromium-only key`);
  if (!Array.isArray(manifest.background?.scripts) || !manifest.background.scripts.includes("src/background.js")) {
    fail(errors, `${target}: background.scripts must contain src/background.js (MV3 event page)`);
  }
  if (manifest.background?.service_worker) fail(errors, `${target}: Firefox event page must not declare service_worker`);
  checkGecko(manifest, target, errors);
  if (target === "firefox" && manifest.sidebar_action?.default_panel !== "src/panel.html") {
    fail(errors, "firefox: sidebar_action.default_panel must be src/panel.html");
  }
  if (target === "firefox-android" && manifest.sidebar_action) {
    fail(errors, "firefox-android: sidebar_action is unsupported on Android and must be absent");
  }
}

/** All literal local files a manifest points at, including non-Chromium keys. */
export function referencedFiles(manifest) {
  const files = new Set(manifestPaths(manifest));
  const add = (value) => {
    if (typeof value === "string" && value !== "" && !value.includes("*") && !value.startsWith("#")) files.add(value);
  };
  const visit = (value, key = "") => {
    if (Array.isArray(value)) {
      if (["scripts", "js", "css", "pages", "resources"].includes(key)) for (const item of value) add(item);
      else for (const item of value) visit(item, key);
      return;
    }
    if (!value || typeof value !== "object") {
      if (LOAD_PATH_KEYS.has(key)) add(value);
      return;
    }
    for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
  };
  visit(manifest);
  for (const icon of declaredIcons(manifest)) add(icon.path);
  files.delete("manifest.json");
  return files;
}

function checkPackagedFonts(zip, target, errors) {
  const fonts = zip.names.filter((name) => name.toLowerCase().endsWith(".woff2"));
  if (fonts.length === 0) fail(errors, `${target}: offline bundled-font: at least one packaged .woff2 is required`);
  const ofl = zip.names.some((name) => {
    if (!/\.(?:txt|md|license)$/i.test(name) && !/(?:^|\/)(?:OFL|LICENSE)(?:\.[^/]*)?$/i.test(name)) return false;
    const text = zip.entries.get(name).toString("utf8");
    return /SIL\s+OPEN\s+FONT\s+LICENSE/i.test(text) && /Version\s+1\.1/i.test(text);
  });
  if (!ofl) fail(errors, `${target}: offline font-license: the bundled font's SIL OFL 1.1 license is required`);
}

/**
 * Validates one zip in memory.
 *
 * @param {{ target: "chrome"|"edge"|"firefox"|"firefox-android", buffer: Buffer, packageVersion: string, listing?: object, checkListing?: boolean }} options
 */
export function validatePackageBytes({ target, buffer, packageVersion: version, listing, checkListing = true }) {
  const errors = [];
  const warnings = [];
  const store = STORE_FOR_TARGET[target];
  if (!store) throw new Error(`unknown target: ${target}`);

  let zip;
  try {
    zip = readZip(buffer);
  } catch (error) {
    return { errors: [`${target}: cannot read zip: ${error.message}`], warnings, manifest: null, names: [] };
  }
  const names = new Set(zip.names);
  const limit = STORE_LIMITS[store];
  if (!names.has("manifest.json")) fail(errors, `${target}: manifest.json is not at the archive root`);
  for (const name of zip.names) {
    const reason = forbiddenEntry(name);
    if (reason) fail(errors, `${target}: ${name} must not ship (${reason})`);
  }
  if (limit.packageBytes && buffer.length > limit.packageBytes) {
    fail(errors, `${target}: package is ${buffer.length} bytes; limit is ${limit.packageBytes}`);
  }
  if (limit.packageWarnBytes && buffer.length > limit.packageWarnBytes) {
    warnings.push(`${target}: package exceeds ${limit.packageWarnBytes} bytes, above which the store's browser uploader has been seen to fail`);
  }

  for (const violation of scanPackagedSources(zip.entries)) {
    fail(errors, `${target}: offline ${violation.rule}: ${violation.file}: ${violation.message}`);
  }
  checkPackagedFonts(zip, target, errors);

  let manifest = null;
  if (names.has("manifest.json")) {
    try {
      manifest = JSON.parse(zip.entries.get("manifest.json").toString("utf8"));
    } catch (error) {
      fail(errors, `${target}: manifest.json is not valid JSON: ${error.message}`);
    }
  }
  if (!manifest) return { errors, warnings, manifest, names: zip.names };
  if (manifest.version !== version) {
    fail(errors, `${target}: manifest version ${manifest.version} != package.json version ${version}`);
  }
  checkCommonManifestRules(manifest, target, errors);
  checkTargetManifestRules(manifest, target, errors);

  for (const referenced of referencedFiles(manifest)) {
    if (!names.has(referenced)) fail(errors, `${target}: manifest references a file that is not packaged: ${referenced}`);
  }
  for (const icon of declaredIcons(manifest)) {
    if (!names.has(icon.path)) continue; // referencedFiles already names this failure.
    if (icon.size === null) continue;
    try {
      const size = pngSize(zip.entries.get(icon.path));
      if (size.width !== icon.size || size.height !== icon.size) {
        fail(errors, `${target}: ${icon.path} is ${size.width}x${size.height}, but the manifest declares ${icon.size}`);
      }
    } catch (error) {
      fail(errors, `${target}: ${icon.path} is not a readable PNG: ${error.message}`);
    }
  }

  if (checkListing && listing) {
    if (listing.version !== manifest.version) {
      fail(errors, `${target}: listing version ${listing.version} != manifest version ${manifest.version}`);
    }
    const copy = listing.stores?.[store];
    if (copy && copy.shortDescription !== manifest.description) {
      fail(errors, `${target}: store summary must equal the manifest description`);
    }
    const declared = new Set(manifest.permissions ?? []);
    const justified = new Set(
      (listing.permissions ?? [])
        .filter((entry) => entry.appliesTo?.includes(target) || entry.appliesTo?.includes(store))
        .map((entry) => entry.permission),
    );
    for (const permission of declared) {
      if (!justified.has(permission)) fail(errors, `${target}: no listing justification for permission ${permission}`);
    }
    if (store === "firefox") {
      const categories = manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required ?? [];
      const listingCategories = copy?.dataCollection?.required ?? [];
      if (JSON.stringify(categories) !== JSON.stringify(listingCategories)) {
        fail(errors, `${target}: listing data collection categories do not match the manifest`);
      }
    }
  }
  return { errors: [...new Set(errors)], warnings, manifest, names: zip.names };
}

function missingMedia(message) {
  return `${MISSING_MEDIA} ${message}`;
}

/** Verifies source artwork without conflating absence with a malformed image. */
export function validateListingImages(listing, { root = repositoryRoot() } = {}) {
  const errors = [];
  for (const store of STORE_NAMES) {
    for (const image of bundleListing(listing, store).fields.images) {
      const file = path.join(root, image.source);
      if (!existsSync(file)) {
        errors.push(missingMedia(`listing: ${store} image is missing: ${image.source}`));
        continue;
      }
      try {
        const size = pngSize(readFileSync(file));
        if (size.width !== image.width || size.height !== image.height) {
          errors.push(`listing: ${image.source} is ${size.width}x${size.height}, expected ${image.width}x${image.height}`);
        }
      } catch (error) {
        errors.push(`listing: ${image.source} is not a PNG: ${error.message}`);
      }
    }
  }
  return [...new Set(errors)];
}

/** Runs web-ext lint when available; any linter error is a release error. */
export function runWebExtLint(distDir) {
  const sourceDir = path.join(distDir, "firefox");
  if (!existsSync(sourceDir)) return { skipped: "dist/firefox is missing", errors: [], warnings: [] };
  const result = spawnSync("web-ext", ["lint", "--source-dir", sourceDir, "--output", "json", "--pretty"], {
    encoding: "utf8",
    timeout: 120_000,
  });
  if (result.error?.code === "ENOENT") return { skipped: "web-ext is not on PATH", errors: [], warnings: [] };
  if (result.error) return { skipped: null, errors: [`web-ext lint could not run: ${result.error.message}`], warnings: [] };
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    // Older versions can write human-readable output to stderr.
  }
  const count = report?.summary?.errors ?? (result.status === 0 ? 0 : 1);
  const warningCount = report?.summary?.warnings ?? 0;
  const errors = count > 0
    ? [`firefox: web-ext lint reported ${count} error(s): ${JSON.stringify((report?.errors ?? []).map((item) => item.message)).slice(0, 600)}`]
    : [];
  const describe = (item) => `${item.code}: ${item.message}${item.file ? ` (${item.file})` : ""}`;
  const warnings = Array.isArray(report?.warnings) && report.warnings.length > 0
    ? report.warnings.map((item) => `firefox: web-ext lint warning ${describe(item)}`)
    : warningCount > 0
      ? [`firefox: web-ext lint reported ${warningCount} warning(s)`]
      : [];
  if (!report && result.status !== 0 && errorText(result)) errors.push(`firefox: web-ext lint failed: ${errorText(result)}`);
  return {
    skipped: null,
    errors,
    warnings,
    summary: report?.summary ?? { errors: count, warnings: warningCount, notices: 0 },
  };
}

function errorText(result) {
  return `${result.stderr ?? ""} ${result.stdout ?? ""}`.replace(/\s+/g, " ").trim().slice(0, 600);
}

/** Validates every zip and every dist/submission/<store>/ bundle. */
export function validateDist(options = {}) {
  const root = repositoryRoot(options);
  const distDir = path.resolve(options.distDir ?? path.join(root, "dist"));
  const listing = options.listing ?? loadListing(path.join(root, "store", "listing.json"));
  const version = options.packageVersion ?? JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const allowMissingMedia = options.allowMissingMedia ?? false;
  const errors = [];
  const warnings = [];
  const mediaErrors = [];
  const results = [];
  const addMediaAware = (items) => {
    for (const item of items) (item.startsWith(MISSING_MEDIA) ? mediaErrors : errors).push(item);
  };

  const listingCheck = validateListing(listing, { root });
  errors.push(...listingCheck.errors);
  warnings.push(...listingCheck.warnings);
  addMediaAware(validateListingImages(listing, { root }));

  const androidArchive = path.join(distDir, "firefox-android.zip");
  if (existsSync(androidArchive)) {
    errors.push("firefox-android: firefox-android.zip is not a release artifact; AMO uses dist/firefox.zip for desktop and Android");
  }

  for (const target of TARGET_NAMES) {
    const zipPath = path.join(distDir, `${target}.zip`);
    if (!existsSync(zipPath)) {
      errors.push(`${target}: missing ${zipPath}; run node tools/package.mjs`);
      continue;
    }
    const buffer = readFileSync(zipPath);
    const result = validatePackageBytes({ target, buffer, packageVersion: version, listing });
    errors.push(...result.errors);
    warnings.push(...result.warnings);
    results.push({
      target,
      bytes: buffer.length,
      files: result.names.length,
      sha256: createHash("sha256").update(buffer).digest("hex"),
    });
  }

  if (options.runWebExt ?? true) {
    const lint = runWebExtLint(distDir);
    errors.push(...lint.errors);
    warnings.push(...lint.warnings);
    results.push({ target: "firefox-lint", skipped: lint.skipped ?? null, summary: lint.summary ?? null });
  }

  const submission = path.join(distDir, "submission");
  if (existsSync(submission)) {
    for (const store of STORE_NAMES) {
      const dir = path.join(submission, store);
      const bundleFile = path.join(dir, "listing.json");
      if (!existsSync(bundleFile)) {
        errors.push(`bundle: ${store}: missing listing.json`);
        continue;
      }
      const expected = bundleListing(listing, store);
      let actual;
      try {
        actual = JSON.parse(readFileSync(bundleFile, "utf8"));
      } catch (error) {
        errors.push(`bundle: ${store}: listing.json is invalid JSON: ${error.message}`);
        continue;
      }
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        errors.push(`bundle: ${store}: listing.json does not match store/listing.json`);
      }
      for (const target of [store]) {
        const zip = path.join(dir, `${target}.zip`);
        const topZip = path.join(distDir, `${target}.zip`);
        if (!existsSync(zip)) errors.push(`bundle: ${store}: missing ${target}.zip`);
        else if (existsSync(topZip) && !readFileSync(zip).equals(readFileSync(topZip))) {
          errors.push(`bundle: ${store}: ${target}.zip differs from dist/${target}.zip`);
        }
      }
      if (!existsSync(path.join(dir, "CHECKLIST.md"))) errors.push(`bundle: ${store}: missing CHECKLIST.md`);
      for (const image of expected.fields.images) {
        const file = path.join(dir, "images", image.name);
        if (!existsSync(file)) {
          addMediaAware([missingMedia(`bundle: ${store}: missing images/${image.name}`)]);
          continue;
        }
        try {
          const size = pngSize(readFileSync(file));
          if (size.width !== image.width || size.height !== image.height) {
            errors.push(`bundle: ${store}: images/${image.name} is ${size.width}x${size.height}, expected ${image.width}x${image.height}`);
          }
        } catch (error) {
          errors.push(`bundle: ${store}: images/${image.name} is not a PNG: ${error.message}`);
        }
      }
    }
  }

  const uniqueMedia = [...new Set(mediaErrors)];
  if (allowMissingMedia) warnings.push(...uniqueMedia);
  else errors.push(...uniqueMedia);
  return {
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    mediaErrors: uniqueMedia,
    results,
    listing,
    allowMissingMedia,
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function main(argv) {
  const options = { runWebExt: true, json: false };
  let explicitDist = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--root" || argument === "--dir") {
      const value = argv[++index];
      if (!value) throw new Error(`${argument} needs a value`);
      if (argument === "--root") options.root = value;
      else explicitDist = value;
    } else if (argument === "--no-web-ext") options.runWebExt = false;
    else if (argument === "--allow-missing-media") options.allowMissingMedia = true;
    else if (argument === "--json") options.json = true;
    else if (argument === "--help" || argument === "-h") {
      console.log("Usage: node tools/validate-packages.mjs [--root DIR] [--dir dist] [--allow-missing-media] [--no-web-ext] [--json]");
      return;
    } else throw new Error(`unknown argument: ${argument}`);
  }
  options.distDir = path.resolve(explicitDist ?? path.join(repositoryRoot(options), "dist"));
  const { errors, warnings, results } = validateDist(options);
  if (options.json) {
    console.log(JSON.stringify({ ok: errors.length === 0, results, warnings, errors }, null, 2));
  } else {
    for (const result of results) {
      if (result.target === "firefox-lint") {
        const summary = result.summary ? ` (${result.summary.errors} errors, ${result.summary.warnings} warnings)` : "";
        const state = result.skipped ? `skipped (${result.skipped})` : result.summary?.errors > 0 ? "failed" : "ok";
        console.log(`firefox lint: ${state}${summary}`);
      } else {
        console.log(`${result.target}: ${result.files} files, ${formatBytes(result.bytes)}, sha256 ${result.sha256}`);
      }
    }
    for (const warning of warnings) console.warn(`warning: ${warning}`);
    for (const error of errors) console.error(`error: ${error}`);
    console.log(errors.length === 0 ? "package validation passed" : `package validation failed with ${errors.length} error(s)`);
  }
  process.exitCode = errors.length > 0 ? 1 : 0;
}

const invokedDirectly = process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`validation failed: ${error.message}`);
    process.exitCode = 1;
  });
}
