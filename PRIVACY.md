# Privacy Policy — rosebutton — fonts & colors

**Effective date:** 2026-12-14

**Last updated:** 2026-12-14

rosebutton is a Manifest V3 browser extension that reports the font of selected text or the color of the clicked pixel. This policy explains, in plain language, what the extension keeps, what it reads on a page, and what it never does.

## The short version

- **It collects nothing.** There is no analytics, telemetry, crash reporting, account system or advertising.
- **It transmits nothing.** The extension makes no network request, has no server, and declares no host permissions.
- **It stores two values, in memory only.** `storage.session` holds the latest report and the ids of tabs where the picker is on. Session storage is cleared when the browser session ends.
- **It reads a page only while you have turned the picker on for that tab**, and only for a report: the selected text and its font data, or one capture of the visible tab from which a single pixel is kept.

## What the extension stores on your device

The extension writes exactly two keys, both in `storage.session`:

| Key | Contents | Why |
| --- | --- | --- |
| `rbx:last` | The latest result: for a pixel report, the 8-bit sRGB color, the click point, the sampled screenshot pixel and the scale between them; for a font report, at most 120 characters of selected text, a sample of at most 60 characters per font run, an element description such as `p.lead`, computed font properties, and `@font-face` metadata, including the stylesheet and font-source URLs that describe those fonts; or an error message for a failed report. | The panel shows the latest report when it is opened or reloaded. |
| `rbx:state` | `{ "tabs": { "<tabId>": true } }` — the browser-local ids of tabs where the picker is on. | The panel's switch and the per-tab on/off state. |

These keys contain no browsing history, page title, account identifier or persistent device identifier. The font metadata can include the stylesheet and font-source URLs named by the page, because they are part of the font report. The tab ids are numbers assigned by the browser and are meaningful only for the current browser session.

`storage.session` is the browser's memory-only extension storage, and the browser clears it when the browser session ends. The extension's background writes the two keys and its panel page reads them; web pages have no access to this storage. The extension keeps no other copy: a new report replaces `rbx:last`, and `rbx:state` is rewritten when a tab is turned on or off. There is no report history.

## What the extension reads on web pages

The extension gets page access only from `activeTab`, a temporary grant created when you click the toolbar button or, where the browser implements it, run the `toggle-picker` command. It has no `host_permissions` and no `<all_urls>` access. On a tab where the picker is on, the packaged picker script runs in the top frame and in every frame that grant reaches, and it reads only what a report needs:

- **For a font report:** the selected text (at most 120 characters in the report, with the walk capped at 200 text nodes and 20,000 characters), the elements that contain it, their computed font properties, and the `@font-face` rules and stylesheet information that describe the fonts in use. Hidden text is skipped.
- **For a pixel report:** the click point, the size and scale of the viewport, and one capture of the visible part of the tab, taken by the extension's background at the moment of the click. The capture shows whatever the tab shows at that moment. The extension reads the one pixel under the click from it, in memory, and keeps only that pixel's color: the capture is not stored and not sent.

While the picker is on, a primary-button click is consumed by the extension so that it does not navigate and no page handler runs; a drag is left alone so that selecting text still works. `Esc`, the toolbar button, the panel switch, or a navigation the grant cannot follow turns the picker off for that tab. The extension does not run on pages where the browser refuses the injection.

No page data is sent anywhere. Font detection uses the fonts the page has already loaded and measurements made in the browser; the extension downloads no font and contacts no font service.

## What leaves your device

**Nothing.** The extension has no project server, no proxy and no third-party service. It does not send reports, selections, colors, fonts, page addresses, usage counts or diagnostics to the developer or to anyone else.

It does not use:

- analytics, telemetry, crash reports or error reporting services;
- advertising, profiling or data brokerage;
- accounts, names, email addresses or other identifiers;
- remote configuration or feature flags;
- remote fonts, stylesheets, images or scripts.

Because nothing is collected or transmitted, nothing is sold or shared with third parties.

## No remote code, no network

All HTML, CSS, JavaScript, fonts and images ship inside the extension package. The extension does not use `eval`, `new Function`, remote script tags, remotely hosted modules or WebAssembly, and it does not download code at runtime.

The extension pages declare this Content Security Policy:

```text
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:;
font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

`connect-src 'none'` forbids network connections from extension pages, and the manifest declares no host permissions. The interface font (`JetBrainsMonoNL Nerd Font Mono`) is self-hosted from the package under the SIL Open Font License 1.1, whose license text ships with it.

## Permissions and why each exists

| Permission or manifest key | Purpose |
| --- | --- |
| `activeTab` | The only page access. It is granted by your toolbar click or `toggle-picker` command, for that tab, and lets the extension inject the picker and read the visible tab for a report. It is temporary and does not grant access to other tabs or sites. |
| `scripting` | Injects the packaged classic picker script into the tab and the frames the `activeTab` grant reaches. It does not inject remote code. |
| `storage` | Reads and writes the two `storage.session` keys described above. Nothing is written to persistent storage. |
| `sidePanel` | Shows the report in the side panel on Chrome and Edge. |
| `sidebar_action` (Firefox desktop) | Shows the report in Firefox's sidebar. This is a manifest key, not a permission, and the Firefox builds do not request `sidePanel`. |
| `action`, `commands` | The toolbar button and, on Chrome, Edge and Firefox desktop, the `Alt+Shift+R` toggle command. These are declarations, not permissions. Firefox for Android does not implement extension commands. |
| Firefox Android | Uses the toolbar action to open the report in a normal tab; it has neither the desktop sidebar nor the `sidePanel` permission. |

The extension does not request `tabs`, `debugger`, `webRequest`, `cookies`, `history`, `<all_urls>` or any host permission.

## What the extension does not collect

The extension does not collect, transmit to the developer, or sell:

- browsing history, page addresses, page titles or search history;
- selected text, font reports or color reports;
- analytics, telemetry or crash reports;
- accounts, names, email addresses or other identifiers;
- advertising identifiers;
- location, health, financial or biometric data;
- form field contents, passwords or cookies.

## Your choices

- **Turn the picker off.** Press `Esc`, click the toolbar button again, or use the panel's switch. The panel reports why the picker is off when the browser refuses to run it on a page.
- **Clear the stored values.** Close the browser; `storage.session` is cleared. A new report also replaces the previous one.
- **Uninstall.** Removing the extension removes it and its storage from the browser.
- **Do not use it on a page.** The extension reads nothing until you turn it on for that tab, and it stops when you turn it off or navigate where the grant does not reach.

## Firefox data collection declaration

The Firefox builds declare `browser_specific_settings.gecko.data_collection_permissions` as:

```json
{ "required": ["none"] }
```

That matches this policy: the extension collects and transmits nothing. AMO shows this declaration on the add-on's listing.

## Children

The extension is not directed at children under 13. It has no accounts and collects no personal information for the developer. If you believe a child has used the extension in a way that raises a privacy concern, contact the project through the issue tracker below.

## Changes to this policy

This policy may change when the extension changes. The effective date at the top will be updated, and the current version is kept in the project repository. A significant change will be described in the release notes for the version that introduces it.

## Contact

- Issue tracker: <https://github.com/VeigaPunk/rosebuttonxxt/issues>
- Repository: <https://github.com/VeigaPunk/rosebuttonxxt>

## Scope

This policy applies only to the rosebutton — fonts & colors browser extension. It does not apply to the browser you use, the store you installed it from, or any website you visit while using it.
