// Per-browser manifest data. `manifest.json` stays the canonical Chrome/Edge MV3
// manifest so the repository root loads unpacked with no build step; the Firefox
// desktop and Firefox for Android variants are derived from it here, so shared
// keys never drift apart.
//
//   import { manifestFor, manifestJsonFor, TARGET_NAMES } from "./browser-targets.mjs";
//   const manifest = manifestFor("firefox", { root });
//
// Every reader takes `{ root }` (or falls back to repositoryRoot()), so a fixture
// checkout builds exactly like the real one.

import { readFileSync } from "node:fs";
import path from "node:path";

import { repositoryRoot } from "./repo-root.mjs";

/** Add-on id used for AMO signing and for Firefox's storage/UUID identity. */
export const GECKO_ID = "rosebutton@rosebuttonxxt";

/**
 * 140 is the first Firefox that understands data_collection_permissions, which
 * AMO requires for new extensions since 2025-11-03; on Android that key needs
 * 142 ("Firefox for desktop 140 and later and Firefox for Android 142 and
 * later", https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/).
 * Both are far above the real floor (112 for a module event page, 115 for
 * storage.session).
 */
export const FIREFOX_MIN_VERSION = "140.0";
export const FIREFOX_ANDROID_MIN_VERSION = "142.0";

/**
 * What the extension collects. It is fully offline and stores the last result
 * only in the browser, so the honest AMO declaration is "none".
 */
export const DATA_COLLECTION_PERMISSIONS = Object.freeze({ required: Object.freeze(["none"]) });

/** Every manifest target, including the explicit Android sideload target. */
export const TARGET_NAMES = Object.freeze(["chrome", "edge", "firefox", "firefox-android"]);

/** Store packages: AMO's single Firefox file serves desktop and Android. */
export const RELEASE_TARGET_NAMES = Object.freeze(["chrome", "edge", "firefox"]);

/**
 * Reads the canonical manifest.
 *
 * @param {{ root?: string }} [options]
 * @returns {object}
 */
export function loadBaseManifest(options = {}) {
  const root = repositoryRoot(options);
  const file = path.join(root, "manifest.json");
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return value;
}

/** Manifest for Firefox desktop: MV3 event page plus sidebar_action. */
function firefoxManifest(base) {
  const manifest = structuredClone(base);
  manifest.permissions = (manifest.permissions ?? []).filter((permission) => permission !== "sidePanel");
  delete manifest.minimum_chrome_version;
  delete manifest.side_panel;

  // Firefox has no MV3 service worker. `type: "module"` keeps src/background.js
  // loadable as an ES module (Firefox 112+; MDN manifest/background), which the
  // Chrome/Edge build also requires for its imports.
  manifest.background = { scripts: ["src/background.js"], type: "module" };

  const icons = manifest.icons ?? {};
  manifest.sidebar_action = {
    default_panel: "src/panel.html",
    default_title: base.action?.default_title ?? base.name,
    default_icon: {
      16: icons[16] ?? "icons/icon16.png",
      32: icons[32] ?? "icons/icon32.png",
      48: icons[48] ?? "icons/icon48.png",
    },
    // Opening a sidebar the user did not ask for on install is hostile.
    open_at_install: false,
  };

  manifest.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: structuredClone(DATA_COLLECTION_PERMISSIONS),
    },
    // Both Firefox packages declare Android compatibility; only the Android
    // package drops the two interface keys Fenix does not implement.
    gecko_android: { strict_min_version: FIREFOX_ANDROID_MIN_VERSION },
  };
  return manifest;
}

/**
 * Manifest for Firefox on Android: the same event page, but without the two
 * interface keys Firefox for Android does not implement. `commands` is kept on
 * every target that supports it (Chrome, Edge, Firefox desktop) and dropped
 * here only:
 *
 * - `commands`: browser-compat-data records `firefox_android` as
 *   `{ "version_added": false }` for the manifest key and for the API
 *   (https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/commands.json,
 *   …/webextensions/api/commands.json), and Mozilla lists "commands and the
 *   related commands manifest.json key" among what Android extensions "do not
 *   support"
 *   (https://extensionworkshop.com/documentation/develop/differences-between-desktop-and-android-extensions/).
 * - `sidebar_action`: same two sources (…/webextensions/manifest/sidebar_action.json);
 *   turning the picker on stays on the page, and a pick opens or raises
 *   src/panel.html in a normal tab instead.
 *
 * This target is for unpacked sideload and end-to-end runs. AMO takes one file
 * per version, so the store ships firefoxManifest() for both applications. The
 * documentation does not say what Android does with a key it does not support;
 * `web-ext lint` passes that manifest without an error or a warning, and AMO
 * accepted an earlier listed file of the same shape from this publisher.
 */
function firefoxAndroidManifest(base) {
  const manifest = firefoxManifest(base);
  delete manifest.sidebar_action;
  delete manifest.commands;
  return manifest;
}

/**
 * @param {"chrome"|"edge"|"firefox"|"firefox-android"} target
 * @param {{ root?: string }} [options]
 * @returns {object} the manifest object to write as manifest.json for that target
 */
export function manifestFor(target, options = {}) {
  const base = loadBaseManifest(options);
  switch (target) {
    case "chrome":
    case "edge":
      // Same manifest: Edge implements the Chromium sidePanel MV3 surface.
      return base;
    case "firefox":
      return firefoxManifest(base);
    case "firefox-android":
      return firefoxAndroidManifest(base);
    default:
      throw new Error(`Unknown browser target: ${target}`);
  }
}

/** Pretty manifest JSON with a trailing newline, stable across builds. */
export function manifestJsonFor(target, options = {}) {
  return `${JSON.stringify(manifestFor(target, options), null, 2)}\n`;
}

/** Target metadata for packagers: which manifest, and what store package it is. */
export const targets = Object.freeze({
  chrome: Object.freeze({ manifest: "chrome", store: "chrome", platform: "chromium" }),
  edge: Object.freeze({ manifest: "edge", store: "edge", platform: "chromium" }),
  firefox: Object.freeze({ manifest: "firefox", store: "firefox", platform: "gecko-desktop" }),
  "firefox-android": Object.freeze({
    manifest: "firefox-android",
    store: "firefox",
    platform: "gecko-android",
  }),
});
