# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.2] - 2026-12-30

### Changed

- Sampling a pixel reads only that pixel instead of copying the whole screenshot, and pixel captures no longer hold up the picker's switch.
- Font reports leave out fonts that the page embeds as very long `data:` addresses, and list the first 32 `@font-face` rules of each font.
- The panel announces the picker's switch with its state, keeps the focus when its window comes back to the front, and explains the menus of Firefox for Android.

### Fixed

- A pick is dropped when its tab goes to the back or leaves the page before the pixels are captured, and an older pick never replaces a newer one.
- Links and buttons no longer react to the keyboard or a screen reader while the picker is on.
- A selection of more than 120 characters is no longer called truncated when all of it was measured.
- Failures to read or change the picker's state are shown in red with the last known state.
- Screen readers announce the messages on the page, and removed frames are let go.

## [0.1.1] - 2026-12-17

### Added

- Real Chromium, Edge and Firefox integrated flows compare every color and font row, clipboard text, bundled interface fonts, foreground-tab state, navigation reasons, screenshots, CSP and offline behavior. A real Fenix 162 emulator run passes 33/33 Android checks; its desktop-only manifest keys produce warnings, not install errors.
- Store screenshots and promotional tiles are captured from real pixel and font picks on an offline demo page; strict release packaging and validation now require the media.

### Changed

- The color core's vendored Culori 4.0.2 module is tree-shaken to the color modes and exports the extension actually uses (133.6 KB → 73.0 KB, −45%), shrinking each store ZIP by 11.9 KB; reporting a color is 2–11× faster (widest gamuts most), hex and CSS named color parsing 6–15× faster and nearest CSS name 1.8–2× faster, with the same 43 notation rows and text.
- The panel refreshes `rbx:get-state` on tab activation and window focus, and places hex, `rgb()`, `hsl()`, `oklch()`, the `font` shorthand, `font-family`, size and weight in a compact most-used section above the folded complete families.
- Firefox documentation now states that every navigation ends the picker grant. Firefox for Android has no shortcut; turning on stays on the page and a pick opens or raises the report tab.
- Empty rows use one consistent disabled/not-applicable treatment across all 43 color and 70 font rows, and long declaration, `@font-face` and `FontFace` values use readable blocks without changing copied text.

### Fixed

- A picked 8-bit sRGB pixel no longer shows a gamut explanation unless one of its actual notation rows is out of gamut or gamut-mapped.
- Selection-creating gestures keep their selection without activating the page on their ending click, late same-origin frames receive the picker, and navigation off no longer sends a disable notice to a replaced document.

## [0.1.0] - 2026-12-14

### Added

- **One-click reports.** A primary-button click on a page with selected text reports the font of that text; a click without a selection reports the color of the clicked pixel. The click is consumed, drags are left alone so text selection still works, and `Esc` turns the picker off.
- **Font report** covering the rendered family and how it was determined (`@font-face`, local font, generic family, or unknown), the computed font properties, the family stack, variants, features, variation settings, spacing, line height and the `@font-face` data behind the rendered family. It handles every way a browser can define a font: CSS longhands and the `font` shorthand, every size unit, weight forms, declaration blocks, inline styles, custom properties, `@font-face` and `local()`, preload links, the CSSOM, `FontFace` / `document.fonts`, canvas `ctx.font`, SVG presentation attributes, the legacy `<font>` element, and derived facts.
- **Pixel report** with the 8-bit sRGB color as composited by the browser, in hex and in every notation of the rosebutton color core, plus the CSS click point, sampled device point and scale.
- **Four targets from one source tree:** Chrome, Microsoft Edge, Firefox desktop and Firefox for Android. Chrome and Edge use the side panel, Firefox desktop uses the sidebar, and Firefox for Android opens the report in a normal tab.
- **Per-tab switch:** the toolbar button, the `Alt+Shift+R` command on desktop and the panel switch turn the picker on or off for the current tab, with an `ON` badge. Chromium re-injects after same-origin navigations while the `activeTab` grant lasts; Firefox turns off at every new document.
- **Fully offline operation:** no host permissions, `connect-src 'none'`, no remote code, no analytics or telemetry, and every font and asset inside the package.
- **Color and font cores** as pure, DOM-free ES modules, with stable ids and no throwing for JSON input.
- **Release tooling:** target builds, reproducible ZIPs, per-store submission bundles, package and listing validation with named offline rules (no host permissions, no remote URL loaded by packaged code, no network API, no dynamic code, `connect-src 'none'`, a bundled font with its license), store listing generation, a dry-run-first publisher that explains the first submission for a store whose item does not exist, and a `tools/repo-root.mjs` root resolver with `--root` and `ROSEBUTTONXXT_ROOT` overrides.
- **CI workflows:** a release workflow for tests, packaging, validation and artifacts, and a manual-only publish workflow with a dry run by default and an explicit live confirmation gate.
- **Tests and validation:** Node unit tests for the color core, the font core, the picker, the background and the tools, plus a four-target package validator and reproducible ZIP checks.
- Privacy policy, README, store requirements and changelog.

### Security

- The extension requests only `activeTab`, `scripting`, `storage` and `sidePanel`; the Firefox builds omit `sidePanel`, Firefox desktop uses `sidebar_action`, and Firefox for Android opens a tab. There is no `debugger`, no `<all_urls>` and no host permission.
- Extension pages forbid network connections and remote code; the picker is a single packaged classic script injected with `scripting.executeScript`.
- The only stored state is the latest report and operational per-tab/surface bookkeeping in memory-only `storage.session`, cleared when the browser session ends.
- The Firefox builds declare `data_collection_permissions: { required: ["none"] }`.
