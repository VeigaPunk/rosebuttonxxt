# rosebutton — fonts & colors

rosebutton is a Manifest V3 browser extension for Chrome, Microsoft Edge and Firefox (desktop and Android). Turn it on for a tab, then click the page once: with text selected it reports the **font** that text uses, in every way a browser lets a font be defined; with nothing selected it reports the **color of the clicked pixel**, in every notation of the rosebutton color core.

The extension is **fully offline**: it makes no network request, declares no host permissions, loads no remote code, and contains no analytics or telemetry. Its fonts and every other asset ship inside the package.

![A real pixel pick beside the rosebutton side panel](store/screenshots/pixel-1280x800.png)

## What it reports

- **Text is selected** → a font report for that selection. Each distinct font in the selection is a run, the one with the most characters first. A run has the rendered family and how it was determined (a loaded `@font-face`, a local font, a generic keyword, or explicitly unknown), the computed font properties (family stack, size, weight, style, stretch, the variant longhands, kerning, optical sizing, size adjust, synthesis, feature and variation settings, line height, letter and word spacing, text transform, color) and the `@font-face` data for the rendered family. The panel then writes the font in every way a browser lets a font be defined: CSS longhands, the `font` shorthand, size in every unit, weight as a number, keyword or name, a full declaration block, an inline `style` attribute, custom properties, `@font-face` and `local()`, `<link rel="preload">`, the CSSOM, the `FontFace` / `document.fonts` API, canvas `ctx.font`, SVG presentation attributes, the legacy `<font>` element, and derived facts such as the rendered family, the generic and the fallback position.
- **Nothing is selected** → a pixel report: the clicked pixel as 8-bit sRGB, as composited by the browser, with the click point, the sampled screenshot pixel and the scale between them, written in every notation of the rosebutton color core.
- One small confirmation appears near the click, in a closed shadow root that page CSS cannot reach: the hex value for a pixel, or the family name for a font.

A drag is left alone so that you can select text. A click with a selection that existed **before** the gesture reports the font of that selection and leaves the selection in place. Any other click reports the clicked pixel. Every `click` is consumed while the picker is on, including the click that ends a selection-creating drag or double click: that gesture keeps its new selection and is not reported, but a link under it is not followed and no page click handler runs. `Esc` turns the picker off.

## Surfaces

| Browser | Where the report appears |
| --- | --- |
| Chrome | Side panel (`sidePanel`) |
| Microsoft Edge | Side panel (`sidePanel`) |
| Firefox desktop | Sidebar (`sidebar_action`) |
| Firefox for Android | A normal tab |

All four show the same panel page, `src/panel.html`.

## Turning it on and off

- On Chrome, Edge and Firefox desktop, the toolbar button or the `toggle-picker` command (`Alt+Shift+R` by default) opens the surface and turns the picker **on for the current tab**. Using it again on a tab that is on turns it off. The panel has the same switch. On Firefox for Android, **Extensions → rosebutton** turns it on without opening the report tab; see the Android notes below.
- On is per tab, and the badge reads `ON` on tabs that are on.
- Chromium keeps the picker on across same-origin navigations while the `activeTab` grant lasts, and the background re-injects it. A cross-origin navigation or restricted page turns it off with a reason. Firefox ends the grant at every new document, so **every Firefox navigation turns the picker off** and the panel explains how to turn it on again.
- The panel follows the tab in front. Activating another tab or focusing the window again makes it ask for that tab's state; the switch, status line and reason do not describe the previously active tab.
- While on, the picker works in the top frame and in every frame the grant reaches.

## Limits

- **Selection walk:** at most 200 text nodes, 20,000 characters and 8 runs; hidden text is skipped. The report says when a selection exceeded the caps. The quoted text is at most 120 characters, each run's sample at most 60.
- **Rendered family:** determined without privileged APIs — a loaded `@font-face` whose family matches a stack entry and whose unicode range covers the text, else a local font detected by measurement against two generic baselines, else the generic keyword. A generic result names the keyword, not the platform font behind it. An unloaded or unreadable face and an inconclusive local-font measurement remain unknown. The report says what cannot be determined and never guesses.
- **Pixel:** one pixel of what the browser composited, as 8-bit sRGB.
- **Where it runs:** only on a tab where you turned it on, and only where the browser lets an extension inject a script. Restricted pages turn it off with an explanation.
- **Firefox for Android:** no sidebar and no `commands` API, so there is no extension keyboard shortcut. Use **Extensions → rosebutton** in the browser menu (or the panel switch) to turn the picker on. Turning on stays on the page; the page confirmation says on or off. A pick opens the report tab or raises the existing one. Turning off never opens or raises it.
- **Browser versions:** Chrome and Edge 116 or newer (`minimum_chrome_version`), Firefox 140 or newer, Firefox for Android 142 or newer. The Firefox floors are the first versions that support the `data_collection_permissions` declaration AMO requires.
- **Store limits** for names, descriptions, images and packages are in [`store/REQUIREMENTS.md`](store/REQUIREMENTS.md), each with its source.

## Install (sideload)

Version 0.1.1 is live at Firefox Add-ons (<https://addons.mozilla.org/firefox/addon/rosebutton-fonts-colors/>; 0.1.0 also available). Version 0.1.0 is live at Microsoft Edge Add-ons (<https://microsoftedge.microsoft.com/addons/detail/rosebutton-fonts-colors/lhlgegeepahaenigijhonehlckjkomdp>) and the 0.1.1 update awaits a Partner Center sign-in. The Chrome Web Store item is a fully filled 0.1.1 draft whose submission is blocked by the publisher's three-extension limit. [`store/SUBMISSIONS.md`](store/SUBMISSIONS.md) records exact states and next steps. You can also build the packages and load them yourself; Node.js 24 or newer is required for the tools.

```sh
npm run build
```

```text
dist/chrome/   dist/chrome.zip
dist/edge/     dist/edge.zip
dist/firefox/  dist/firefox.zip
```

### Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose `dist/chrome` (or the repository root, which is the same Chromium extension).

### Microsoft Edge

1. Open `edge://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose `dist/edge`.

### Firefox desktop

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and choose `dist/firefox/manifest.json`.

A temporary add-on is removed when Firefox restarts. Release and beta Firefox install only signed add-ons permanently, so a permanent install needs the XPI that AMO returns for `dist/firefox.zip`.

### Firefox for Android

For development, [web-ext](https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/) loads the build over USB:

```sh
node tools/build.mjs --target firefox-android
web-ext run --target=firefox-android --source-dir=dist/firefox-android --adb-device <serial>
```

`--target firefox-android` writes only the unpacked `dist/firefox-android/` tree: the Firefox manifest without `sidebar_action` and `commands`. It is never zipped and never submitted; AMO receives `dist/firefox.zip` for both applications. The shared AMO manifest keeps those two desktop keys; on Fenix 162 they produce manifest **warnings, not install errors**, because Android supports neither key.

To keep it installed, the file must be signed:

1. Sign a build on the unlisted channel with your AMO API credentials:
   ```sh
   export WEB_EXT_API_KEY="…"
   export WEB_EXT_API_SECRET="…"
   web-ext sign --channel=unlisted --source-dir dist/firefox-android --artifacts-dir dist/signed
   ```
   This uploads the version to AMO under the add-on ID `rosebutton@rosebuttonxxt`. AMO keeps version numbers [unique across an add-on's channels, and a listed version must be higher than every version signed before it](https://mozilla.github.io/addons-server/topics/api/addons.html), so sign a sideload build with a lower version number than the one you plan to list.
2. Copy the signed `.xpi` to the device.
3. In Firefox for Android open **Settings → About Firefox** and tap the Firefox logo five times, then open **Settings → Install Extension from File** and choose the file ([Mozilla's instructions](https://extensionworkshop.com/documentation/publish/distribute-sideloading/#install-addon-from-file-android)).

## Privacy

- The extension collects nothing and transmits nothing. There is no analytics, telemetry, account, host permission or remote code.
- It stores two values, both in `storage.session`: `rbx:last` (the last report) and `rbx:state` (the on-tab ids plus per-tab reason/origin and report-surface bookkeeping).
- It reads a page only while the picker is on for that tab: the selection and the font data of the selected text, or one capture of the visible tab from which a single pixel is kept.
- Permissions are `activeTab`, `scripting`, `storage` and `sidePanel`. `activeTab` is the only page access and is granted by your toolbar action, Extensions-menu action or command. The Firefox build has no `sidePanel`; its sidebar is a manifest key, not a permission.
- The extension pages declare `connect-src 'none'`.

[PRIVACY.md](PRIVACY.md) is the full policy.

## Development

The extension is plain ES modules: no bundler, no runtime dependencies and no development dependencies. The repository root loads unpacked in Chrome as is. Tools and tests need Node.js 24 or newer.

| Command | What it does |
| --- | --- |
| `npm test` | Runs the `node:test` unit tests (`test/*.test.js`). |
| `npm run check` | Parses every JavaScript module under `src/`, `test/` and `tools/` with `node --check`, and fails when `store/listing.md` is stale. |
| `npm run build` | Writes the three store trees and ZIPs under `dist/`. `node tools/build.mjs --target firefox-android` writes the unpacked Android sideload tree. |
| `npm run release` | Builds, writes the per-store submission bundles, verifies that a second build is byte-identical, validates everything, and writes `dist/release.json` and `dist/SHA256SUMS`. |
| `npm run validate` | Validates the packages and submission bundles already in `dist/`. |
| `npm run listing` | Regenerates `store/listing.md` from `store/listing.json`. |
| `npm run e2e` | Runs the real-extension Chromium and Firefox flows: all 43 pixel rows, all 70 font rows, text color, clipboard, bundled fonts, tab state and offline/CSP checks. |
| `npm run screenshots` | Recaptures every store screenshot and promotional tile from the real extension and the offline demo page. |
| `node tools/store-listing.mjs --check` | Read-only check that `store/listing.md` matches `store/listing.json`. |
| `npm run publish -- --store all` | Prints the store publishing plan without sending anything (dry run). |
| `npm run publish -- --store chrome --no-dry-run` | Performs a real upload for one store. |

The store screenshots and promotional tiles are committed and are regenerated from real extension captures with `npm run screenshots`. Strict packaging needs no waiver:

```sh
npm run release
npm run validate
```

Missing store media is its own failure class, `[missing-media]`. The optional `--allow-missing-media` development flag turns only that class into warnings; a wrong-sized or unreadable image, and every package, manifest and listing check, still fail. Release CI does not use the flag.

### Repository root override

Every tool takes its repository root from `tools/repo-root.mjs`, in this order:

1. the `--root PATH` argument,
2. the `ROSEBUTTONXXT_ROOT` environment variable,
3. the checkout that contains `tools/`.

```sh
node tools/build.mjs --root /path/to/checkout
ROSEBUTTONXXT_ROOT=/path/to/checkout node tools/validate-packages.mjs
```

## Release packaging

`npm run release` runs `tools/package.mjs`:

```text
dist/
  chrome/  edge/  firefox/                         unpacked store trees
  chrome.zip  edge.zip  firefox.zip
  submission/
    chrome/   chrome.zip   listing.json  CHECKLIST.md  images/
    edge/     edge.zip     listing.json  CHECKLIST.md  images/
    firefox/  firefox.zip  listing.json  CHECKLIST.md  images/  amo-metadata.json
  release.json  SHA256SUMS
```

AMO takes one file per add-on version. `dist/firefox.zip` is that file for Firefox desktop and Firefox for Android: its manifest keeps `sidebar_action` for desktop and declares `gecko_android.strict_min_version` 142.0, which is how AMO offers it on Android.

**ZIPs are reproducible.** Entries are sorted, timestamps are fixed at 1980-01-01 and modes at 0644, so the same sources give the same bytes; the release run builds twice and compares.

**Packages contain the extension only:** `manifest.json`, `src/`, `icons/`, `LICENSE` and `PRIVACY.md` — with the interface font, its SIL OFL 1.1 license and the licenses of vendored code inside `src/`. `test/`, `tools/`, `store/`, `docs/`, dotfiles and source maps never ship.

### What the validator enforces

`npm run validate` (also the last step of `npm run release`) checks every ZIP:

- `manifest.json` at the archive root, and nothing outside the package allowlist;
- the same version in `package.json`, `manifest.json` and `store/listing.json`;
- every file the manifest references, and every declared icon's pixel size read from its PNG header;
- the store package-size limits and the listing text limits;
- the per-target manifest rules: Chrome and Edge have the side panel and no Firefox keys; Firefox has an event page, `sidebar_action` pointing at `src/panel.html`, the gecko id `rosebutton@rosebuttonxxt`, `strict_min_version` 140.0 (Android 142.0), `data_collection_permissions: { required: ["none"] }`, and no `sidePanel`, `side_panel` or `minimum_chrome_version`;
- a listing justification for every declared permission.

And the offline guarantees, each a named rule in the error message:

| Rule | What fails |
| --- | --- |
| `host-permissions` | a `host_permissions` or `optional_host_permissions` key, or a host pattern among the permissions |
| `debugger` | the `debugger` permission |
| `all-urls` | `<all_urls>` anywhere in the manifest |
| `content-script-matches` | a `content_scripts` key (the picker is injected with `scripting.executeScript`, never matched to URLs) |
| `connect-csp` | an extension-page CSP without exactly `connect-src 'none'` |
| `csp-remote-source` | a CSP directive that names a network source |
| `csp-dynamic-code` | a CSP that allows `'unsafe-eval'` or `'wasm-unsafe-eval'` |
| `remote-url` | an `http://`, `https://`, `ws://` or `wss://` URL that a packaged `.js`, `.mjs`, `.cjs`, `.html`, `.htm`, `.xhtml`, `.svg` or `.css` file fetches, imports or links |
| `network-api` | a call that can only reach the network (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `WebTransport`, `RTCPeerConnection`, `sendBeacon`), or an `import()` / `importScripts()` of a computed specifier |
| `dynamic-code` | `eval`, `new Function` / `Function(…)`, or a timer given a string |
| `bundled-font` | no packaged `.woff2` |
| `font-license` | no packaged SIL Open Font License 1.1 text |

A URL that is only displayed text, string data or a comment is not a load. The line between the two is defined at the top of [`tools/offline.mjs`](tools/offline.mjs): a load is a URL in a load position (an import specifier, the target of a network or navigation call, an assignment to `src` / `href` and their kin, a markup or CSS sink, a markup load attribute, CSS `url()` / `@import` / `image-set()`), or a name the file binds to such a URL and then uses in a load position. `test/tools-offline.test.js` holds a case for each position and each exemption.

When `web-ext` is on the `PATH`, the Firefox build is linted and a linter error fails the run; warnings are listed.

### Store listing copy

`store/listing.json` is the only place listing text is edited; `store/listing.md` is generated from it by `npm run listing`. `npm run check`, `npm run release` and `node tools/store-listing.mjs --check` fail when the two have drifted. The media section of `listing.json` defines every screenshot and promotional image by file name and exact pixel size.

Each bundle in `dist/submission/<store>/` holds the package ZIP, a `listing.json` with every form field for that store, the images that store accepts, and a `CHECKLIST.md` with the first-upload steps.

### Store limits at a glance

The authoritative table, with the source of every number and a note where a number is a dashboard counter rather than documentation, is [`store/REQUIREMENTS.md`](store/REQUIREMENTS.md).

| Store | Package | Name | Short copy | Full description | Images |
| --- | --- | --- | --- | --- | --- |
| Chrome Web Store | ZIP, manifest at the root, ≤ 2 GB | ≤ 75 characters | Manifest `description`, ≤ 132 characters | ≤ 16,000 characters | 128×128 store icon (96 px artwork, 16 px padding); 1–5 screenshots at 1280×800 or 640×400; optional 440×280 tile and 1400×560 marquee |
| Microsoft Edge Add-ons | ZIP, no documented size limit | ≤ 45 characters | Manifest `description`, ≤ 132 characters | 250–10,000 characters, no URL | 300×300 logo (at least 128×128); up to 6 screenshots at 640×480 or 1280×800; optional 440×280 and 1400×560 tiles; at most 7 search terms |
| Firefox AMO | ZIP, ≤ 200 MB | ≤ 45 characters | Summary ≤ 250 characters | no practical limit | optional 128×128 listing icon; screenshots at 1280×800 (1.6:1) |

## Publishing to the stores

`tools/publish.mjs` sends an already-built package to one store or to all of them. **Dry run is the default**: it prints every request with credentials redacted and sends nothing, so it is safe with or without secrets in the environment.

```sh
npm run publish -- --store all
npm run publish -- --store chrome --no-dry-run
npm run publish -- --store edge --notes "0.1.0: first release" --no-dry-run
npm run publish -- --store firefox --no-dry-run
```

A live run refuses to start when a required value is missing, and the tool never prints a secret. No value has a default.

| Store | Environment variables | Where they come from |
| --- | --- | --- |
| Chrome Web Store | `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN`, `CHROME_PUBLISHER_ID`, `CHROME_ITEM_ID` | Google Cloud Console: enable the Chrome Web Store API, create an OAuth client, and obtain a refresh token with the `https://www.googleapis.com/auth/chromewebstore` scope. The publisher ID is in the Developer Dashboard; the item ID is the 32-character ID of the item, which exists once the first upload has been made there. |
| Microsoft Edge Add-ons | `EDGE_CLIENT_ID`, `EDGE_API_KEY`, `EDGE_PRODUCT_ID` | Partner Center → Microsoft Edge → Publish API → Create API credentials. The product ID is the GUID of the product, which exists once the first submission has been made there. API keys expire; Partner Center shows the date. |
| Firefox AMO | `AMO_API_KEY`, `AMO_API_SECRET` | AMO Developer Hub → API credentials. The tool passes them to `web-ext` as `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET`. |

### First submissions

These items exist in no store yet, and the three stores differ in how a first version gets in:

- **Chrome Web Store.** "The API can not create new items." The first version is uploaded in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) with **Add new item**, from `dist/submission/chrome/`; later versions go through the API. Without `CHROME_ITEM_ID` the tool prints these instructions and plans no request.
- **Microsoft Edge Add-ons.** "There aren't REST API endpoints for: Creating a new product." The first submission is made in Partner Center with **Create new extension**, from `dist/submission/edge/`. Without `EDGE_PRODUCT_ID` the tool prints these instructions and plans no request.
- **Firefox AMO.** `web-ext sign --channel=listed` creates the listing when the add-on is not listed yet; the first listed version needs `--amo-metadata`, which the release writes to `dist/submission/firefox/amo-metadata.json` (name, summary, slug, categories for Firefox and Android, license). The same submission can be made by hand in the Developer Hub from `dist/submission/firefox/`.

When an ID is set but the store answers that there is no such item, the live run stops with the same first-submission instructions.

An upload does not publish by itself: Chrome needs the `:publish` call, Edge the submission call, and an AMO listed version goes through review. The tool makes those calls:

- Chrome Web Store API **v2** ([guide](https://developer.chrome.com/docs/webstore/using-api), [reference](https://developer.chrome.com/docs/webstore/api/reference/rest)): token refresh, `:upload`, `:fetchStatus` until the upload has succeeded, `:publish`, `:fetchStatus`. v1 was supported until 2026-10-15.
- Edge Add-ons API **v1.1** ([guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api), [reference](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/addons-api-reference)): package upload, operation status, submission with the certification notes, operation status.
- Firefox: [`web-ext sign --channel=listed`](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign) on `dist/firefox/`, without waiting for approval.

### GitHub workflows

- `.github/workflows/release.yml` runs on a push to `main`, a `v*` tag, a pull request, or manually. It runs the syntax check and the tests, strictly packages and validates with the committed store media, and uploads the ZIPs, `release.json`, `SHA256SUMS` and the submission bundles as artifacts. It contacts no store.
- `.github/workflows/publish.yml` is **manual only** (`workflow_dispatch`); it never runs on a push. The default is a dry run. A live run needs `dry_run=false`, `live=true` and the exact confirmation phrase `publish rosebuttonxxt`; it packages with the strict validator, so the store media must exist. Each store's secrets reach only that store's step.

## Project layout

```text
src/      background, picker, panel, color core, font core, shared message names
tools/    root resolution, build, packaging, validation, listing and publishing
store/    listing.json, generated listing.md, requirements, promo art, screenshots
test/     node:test unit tests
icons/    packaged extension icons
docs/     the implementation contract
```

## License

[MIT](LICENSE) © 2026 VeigaPunk.
