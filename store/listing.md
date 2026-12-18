# Store submission kit — rosebutton

Version 0.1.1 · Last updated 2026-12-17 · Generated from `store/listing.json`.

Edit `store/listing.json` and run `node tools/store-listing.mjs --write` to regenerate this file. `node tools/store-listing.mjs --check` fails when the two drift apart. Limits and their official sources are in [`store/REQUIREMENTS.md`](REQUIREMENTS.md).

This file holds the listing copy and review answers for the Chrome Web Store, Microsoft Edge Add-ons and Firefox AMO. Per-store ready-to-paste bundles are written by the packager to `dist/submission/{chrome,edge,firefox}/`: the package zip, a `listing.json` with every form field, the images that store accepts, and a `CHECKLIST.md`.

## Listing name

`rosebutton — fonts & colors` — 27 characters. The em dash and the ampersand are part of the product name and are the same on every store; no store restricts either character. Limit: 75 in the Chromium manifest, 45 on the Edge Add-ons store and 45 on AMO.

## Summary / short description

Chrome and Edge read the short description from the package manifest `description` field; the Firefox build uses the same text in the browser UI, and AMO shows it as the summary. All three must equal the manifest description exactly.

> Click a page to get the font of the selected text, or the clicked pixel's color, in every notation. Works offline.

114 characters. Chrome and Edge limit: 132. AMO summary limit: 250.

## Full description (Chrome Web Store)

Plain text, no HTML. Paste as-is. 3308 characters.

```text
rosebutton — fonts & colors answers one question about the page in front of you. Turn the picker on, then click: if text is selected, you get the font that text actually uses; if nothing is selected, you get the color of the pixel you clicked. The report appears in the side panel, next to the page.

TURN IT ON

Click the toolbar button or press Alt+Shift+R. The side panel opens, the badge reads ON, and the picker is active for this tab only. Click the button again, press Esc in the page, or use the switch in the panel to turn it off. Chromium keeps it on across same-origin navigations while the activeTab grant lasts. A cross-origin navigation or a restricted page turns it off and says how to turn it on again.

FONT OF SELECTED TEXT

Select a sentence with the mouse or keyboard, then click once inside the selection. rosebutton reports the family the browser uses for that text and how it found out (a loaded font face, a local font or a generic family), and says so plainly when that cannot be determined; it never guesses. A generic result names the generic keyword rather than the platform font behind it, and an unloaded, unreadable or inconclusive font match remains unknown. A selection that mixes fonts is reported font by font, the one with the most characters first. For each font you get the computed properties (family stack, size, weight, style, stretch, variants, kerning, optical sizing, size adjust, synthesis, feature and variation settings, line height, letter and word spacing, color) and the matching @font-face rules with their sources, unicode ranges and load status. The same font is then written in every way a browser lets a font be defined: CSS longhands and the font shorthand, the size in every unit, the weight as a number, keyword or name, a declaration block, an inline style attribute, custom properties, @font-face and local(), a preload link, the CSSOM, the FontFace API, canvas, SVG presentation attributes and the legacy font element.

COLOR OF A CLICKED PIXEL

Click any pixel without a selection. rosebutton reads that pixel from the rendered page, as the browser composited it, so images, gradients, shadows and overlays count. It writes the color in every notation of the rosebutton color core: CSS (hex, rgb, hsl, hwb, a color name, lab, lch, oklab, oklch and the color() spaces from sRGB to Rec. 2020), numeric forms (HSV, OKHSL, OKHSV, CMYK and plain tuples), terminal and editor codes, platform code for Android, Compose, SwiftUI and GLSL, and derived facts such as luminance and contrast against black and white.

PRIVACY AND OFFLINE USE

rosebutton makes no network request. There is no account, no sign-in, no API key, no analytics, no telemetry, no advertising and no remote code. Font and color calculation runs inside your browser on the page you are already reading; the page's text and pixels are never sent anywhere. The panel keeps only the last report in session storage, and it disappears when the browser closes.

REQUIREMENTS

Chrome 116 or later, the minimum version in the manifest. The Firefox build uses a sidebar on desktop and a normal tab on Android. The extension has no host permissions and asks for access only to the tab where you turn the picker on.

SUPPORT

Questions and bug reports are welcome in the project's issue tracker.
```

## Full description (Microsoft Edge Add-ons)

Partner Center requires 250–10,000 characters. It also checks every URL it finds in this field and has refused submissions over them, so this version (3325 characters) contains no URL or domain.

```text
rosebutton — fonts & colors answers one question about the page in front of you. Turn the picker on, then click: if text is selected, you get the font that text actually uses; if nothing is selected, you get the color of the pixel you clicked. The report appears in the side panel, next to the page.

TURN IT ON

Click the toolbar button or press Alt+Shift+R. The side panel opens, the badge reads ON, and the picker is active for this tab only. Click the button again, press Esc in the page, or use the switch in the panel to turn it off. Chromium keeps it on across same-origin navigations while the activeTab grant lasts. A cross-origin navigation or a restricted page turns it off and says how to turn it on again.

FONT OF SELECTED TEXT

Select a sentence with the mouse or keyboard, then click once inside the selection. rosebutton reports the family the browser uses for that text and how it found out (a loaded font face, a local font or a generic family), and says so plainly when that cannot be determined; it never guesses. A generic result names the generic keyword rather than the platform font behind it, and an unloaded, unreadable or inconclusive font match remains unknown. A selection that mixes fonts is reported font by font, the one with the most characters first. For each font you get the computed properties (family stack, size, weight, style, stretch, variants, kerning, optical sizing, size adjust, synthesis, feature and variation settings, line height, letter and word spacing, color) and the matching @font-face rules with their sources, unicode ranges and load status. The same font is then written in every way a browser lets a font be defined: CSS longhands and the font shorthand, the size in every unit, the weight as a number, keyword or name, a declaration block, an inline style attribute, custom properties, @font-face and local(), a preload link, the CSSOM, the FontFace API, canvas, SVG presentation attributes and the legacy font element.

COLOR OF A CLICKED PIXEL

Click any pixel without a selection. rosebutton reads that pixel from the rendered page, as the browser composited it, so images, gradients, shadows and overlays count. It writes the color in every notation of the rosebutton color core: CSS (hex, rgb, hsl, hwb, a color name, lab, lch, oklab, oklch and the color() spaces from sRGB to Rec. 2020), numeric forms (HSV, OKHSL, OKHSV, CMYK and plain tuples), terminal and editor codes, platform code for Android, Compose, SwiftUI and GLSL, and derived facts such as luminance and contrast against black and white.

PRIVACY AND OFFLINE USE

rosebutton makes no network request. There is no account, no sign-in, no API key, no analytics, no telemetry, no advertising and no remote code. Font and color calculation runs inside your browser on the page you are already reading; the page's text and pixels are never sent anywhere. The panel keeps only the last report in session storage, and it disappears when the browser closes.

REQUIREMENTS

Microsoft Edge 116 or later, the minimum Chromium version in the manifest. The Firefox build uses a sidebar on desktop and a normal tab on Android. The extension has no host permissions and asks for access only to the tab where you turn the picker on.

SUPPORT

Questions and bug reports are welcome in the project's issue tracker.
```

## Full description (Firefox AMO)

Plain text; AMO renders its Markdown subset. 3637 characters.

```text
rosebutton — fonts & colors is a Firefox extension for inspecting the page you are reading. Turn the picker on, then click once: if text is selected, the report describes the font that text actually uses; if nothing is selected, it reports the color of the pixel you clicked. The report appears in the desktop sidebar or the Android report tab.

ON DESKTOP AND ANDROID

On Firefox desktop the report opens in the sidebar. On Firefox for Android the same panel opens in a normal tab, because Android has no sidebar and no commands API. On desktop, the toolbar button or Alt+Shift+R turns the picker on or off; on Android, use Extensions → rosebutton in the browser menu or the switch in the panel. There is no Android keyboard shortcut. Turning on stays on the page and its confirmation says on or off; a pick opens or raises the report tab, while turning off never raises it. Esc turns it off on desktop. Firefox ends the activeTab grant at every new document, so every navigation turns the picker off with a reason and instructions for turning it back on.

FONT OF SELECTED TEXT

Select a sentence with the mouse or keyboard, then click once inside the selection. rosebutton reports the family the browser uses for that text and how it found out (a loaded font face, a local font or a generic family), and says so plainly when that cannot be determined; it never guesses. A generic result names the generic keyword rather than the platform font behind it, and an unloaded, unreadable or inconclusive font match remains unknown. A selection that mixes fonts is reported font by font, the one with the most characters first. For each font you get the computed properties (family stack, size, weight, style, stretch, variants, kerning, optical sizing, size adjust, synthesis, feature and variation settings, line height, letter and word spacing, color) and the matching @font-face rules with their sources, unicode ranges and load status. The same font is then written in every way a browser lets a font be defined: CSS longhands and the font shorthand, the size in every unit, the weight as a number, keyword or name, a declaration block, an inline style attribute, custom properties, @font-face and local(), a preload link, the CSSOM, the FontFace API, canvas, SVG presentation attributes and the legacy font element.

COLOR OF A CLICKED PIXEL

Click any pixel without a selection. rosebutton reads that pixel from the rendered page, as the browser composited it, so images, gradients, shadows and overlays count. It writes the color in every notation of the rosebutton color core: CSS (hex, rgb, hsl, hwb, a color name, lab, lch, oklab, oklch and the color() spaces from sRGB to Rec. 2020), numeric forms (HSV, OKHSL, OKHSV, CMYK and plain tuples), terminal and editor codes, platform code for Android, Compose, SwiftUI and GLSL, and derived facts such as luminance and contrast against black and white.

PRIVACY AND OFFLINE USE

rosebutton makes no network request. There is no account, no sign-in, no API key, no analytics, no telemetry, no advertising and no remote code. Font and color calculation runs inside your browser on the page you are already reading; the page's text and pixels are never sent anywhere. The panel keeps only the last report in session storage, and it disappears when the browser closes.

REQUIREMENTS

Firefox 140 or later on desktop, Firefox for Android 142 or later. Both are the minimum versions in the Firefox manifest. The extension has no host permissions and asks for access only to the tab where you turn the picker on.

SUPPORT

Questions and bug reports are welcome in the project's issue tracker.
```

## Category and language

| Store | Category | Language |
| --- | --- | --- |
| Chrome Web Store | Developer Tools | English |
| Microsoft Edge Add-ons | Developer Tools | English |
| Firefox AMO | Web Development (`web-development`) | English |

## Single purpose statement

rosebutton — fonts & colors has one purpose: with the picker on for the current tab, one primary-button click reports the font of the selected text, or the color of the clicked pixel, in every notation, and shows that report beside the page.

## Permission justifications

| Permission | Type | Stores | Justification |
| --- | --- | --- | --- |
| `activeTab` | API permission | chrome, edge, firefox | Granted only when you click the toolbar button, choose the Extensions-menu entry, or press the shortcut. It gives temporary access to the current tab so the picker can be injected there. Chromium keeps the grant across same-origin navigations; Firefox ends it with every new document, so every Firefox navigation turns the picker off with a reason. Closing the tab or a cross-origin navigation also ends access. No host permission and no <all_urls> pattern is declared. |
| `scripting` | API permission | chrome, edge, firefox | Injects the one classic picker script when you turn the picker on. Chromium re-injects it after same-origin navigations while the activeTab grant lasts; Firefox ends the grant with every new document, so the tab turns off with a reason there. It never runs on a page where you did not turn the picker on, and it injects only the packaged file. |
| `storage` | API permission | chrome, edge, firefox | Keeps session-only state in storage.session: which tabs currently have the picker on, per-tab reason/origin and report-surface bookkeeping, and the last result shown in the panel. No local or synced storage is used. The last result can include the selected text or sampled color; session state disappears when the browser closes. |
| `sidePanel` | API permission | chrome, edge | Hosts the font and color report beside the page in Chrome's side panel and Edge's side panel. It is the extension's only surface on those browsers. The Firefox build declares sidebar_action instead and does not contain this permission. |

- No host_permissions key is declared. The picker reaches only a tab where you invoked the toolbar button, the Extensions-menu action or the shortcut and the activeTab grant applies.
- The Firefox build uses sidebar_action, a manifest key rather than a permission; the Firefox build does not contain sidePanel.
- No permission is used for advertising, analytics, profiling or any purpose other than the single purpose above.

## Remote code

No. Every HTML, CSS and JavaScript file ships inside the package. There is no eval, no new Function, no remote script, no remotely hosted module, no WebAssembly and no code downloaded at run time. The manifest declares no host permissions, and the extension page content security policy sets connect-src to 'none'.

## Data collection

This extension collects and transmits no data. Every disclosure below is **No**; AMO receives the manifest declaration `required: ["none"]`.

| Data category | Collected or transmitted? | Details |
| --- | --- | --- |
| Personally identifiable information | No | No account, name, email address or other identifier is collected. |
| Health information | No | Not collected, read or inferred. |
| Financial and payment information | No | Not collected. The extension has no payments, purchases or subscriptions. |
| Authentication information | No | No sign-in, password, token or API key. The extension asks for no credentials. |
| Personal communications | No | No email, chat, message or comment content is read, stored or transmitted. |
| Location | No | Not collected. No geolocation permission is requested. |
| Web history | No | No history, visited URL or navigation log is stored or transmitted. |
| User activity | No | No analytics, telemetry, click tracking or interaction log. |
| Website content | No | Selected text and sampled pixel values are processed inside the browser to render the report. They are never transmitted, and only the last report stays in session storage. |

Statements for the forms:

- No data is sold, shared, transferred or used for advertising or profiling.
- No analytics, telemetry, crash reporting or advertising identifiers.
- No account, sign-in, API key or network request.
- Selected text and sampled pixels are processed in the browser and never leave the device.
- The last report is kept in session storage only and is cleared when the browser closes.
- No remote code; every script, style, font and image ships inside the package.

## URLs

| Field | Value |
| --- | --- |
| Homepage | `https://github.com/VeigaPunk/rosebuttonxxt` |
| Support / issues | `https://github.com/VeigaPunk/rosebuttonxxt/issues` |
| Privacy policy | `https://github.com/VeigaPunk/rosebuttonxxt/blob/main/PRIVACY.md` |
| Repository | `https://github.com/VeigaPunk/rosebuttonxxt` |
| License | `https://github.com/VeigaPunk/rosebuttonxxt/blob/main/LICENSE` |

## Images

The screenshots and promotional tiles are regenerated from real extension captures with `npm run screenshots`, into `store/screenshots/` and `store/promo/`. The packager copies only the files a store takes into its `images/` directory, under the exact filenames below. Missing files are reported separately as `[missing-media]`.

| Role | Source | Pixels | Caption | Chrome | Edge | AMO |
| --- | --- | --- | --- | --- | --- | --- |
| screenshot-font | `store/screenshots/font-1280x800.png` | 1280 × 800 | Font report for the selected text, with @font-face sources | required | optional | optional |
| screenshot-pixel | `store/screenshots/pixel-1280x800.png` | 1280 × 800 | Color of the clicked pixel in every notation | required | optional | optional |
| store-icon | `icons/icon128.png` | 128 × 128 | Store icon for Chrome; optional AMO listing icon | required | — | optional |
| edge-logo | `store/promo/edge-logo-300x300.png` | 300 × 300 | Required Edge extension logo, 1:1 | — | required | — |
| small-promo-tile | `store/promo/small-tile-440x280.png` | 440 × 280 | Optional small promotional tile | optional | optional | — |
| marquee | `store/promo/marquee-1400x560.png` | 1400 × 560 | Optional marquee and Edge large promotional tile | optional | optional | — |

The two screenshots are the font report and the pixel report at 1280×800. Chrome requires at least one screenshot and the 128×128 store icon; Edge requires the 300×300 logo; the small tile and marquee are optional on both stores. AMO uses the manifest icons unless a listing icon is uploaded. No file from another store is copied into a bundle.

## Reviewer steps (about one minute, no account)

1. Load or install the extension. No account, key or network access is needed.
2. On Chrome, Edge or Firefox desktop, open a normal web page and click the toolbar button (or press Alt+Shift+R). The side panel or sidebar opens and the badge reads ON.
3. Select a sentence, then click once inside that existing selection. The panel shows every font definition for the selected text.
4. Clear the selection and click a pixel. The headline is its hex value and the complete families contain every color notation.
5. Use a row's Copy button and paste it into a text editor; the copied text is exactly the displayed value, including multiline definitions.
6. Activate another tab and then return. The panel asks for the foreground tab's state each time; its switch, status and reason follow that tab.
7. On Chromium, a same-origin navigation keeps the picker on while the activeTab grant lasts. On Firefox every navigation turns it off with a reason. A cross-origin or restricted page turns it off on every browser.
8. On Firefox for Android there is no keyboard shortcut. Choose Extensions → rosebutton from the browser menu: turning on stays on the page and shows a confirmation. A pick opens or raises the report tab; turning off does not.
9. Press Esc on desktop, click the toolbar button again, or use the panel switch to turn the picker off. Every click is consumed while on, including one ending a selection-creating gesture.

## Version

| Field | Value |
| --- | --- |
| Version | 0.1.1 |
| Last updated | 2026-12-17 |
| Firefox gecko id | `rosebutton@rosebuttonxxt` |
| Package limit | Chrome 2 GB · Edge has no documented byte limit · AMO 200 MB |

## Submission checklist

- [ ] `node tools/store-listing.mjs --check` is green.
- [ ] `node tools/validate-packages.mjs` passes, including `web-ext lint`, the listing limits and the `[missing-media]` report.
- [ ] `PRIVACY.md` and the repository are public, and the privacy policy URL resolves.
- [ ] Chrome Web Store: name, manifest summary, detailed description, category Developer Tools, language, 128×128 icon, at least one 1280×800 screenshot, optional tiles, privacy practices, permission justifications, remote code = No, data collection none.
- [ ] Microsoft Edge Add-ons: URL-free description, category Developer Tools, required 300×300 logo, screenshots, optional tiles, search terms, privacy page, notes for certification.
- [ ] Firefox AMO: summary, description, category Web Development, MIT license, screenshots, reviewer notes, data collection `none`, gecko id `rosebutton@rosebuttonxxt`.
- [ ] Version 0.1.1 is higher than every version already uploaded.
