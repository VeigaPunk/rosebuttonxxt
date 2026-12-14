# Store requirements — rosebutton

Read against the official Chrome, Microsoft and Mozilla documentation on **2026-12-14**. Every row names the page the requirement was read from.

Two kinds of requirement appear below:

- **documented** — the cited page states it in prose. The source column is that page.
- **observed** — the number or rule is real (a dashboard character counter, a form, an uploader) but no official page states it. The source column is the closest official page or the public report that shows it, and the value can change without a documentation edit. `STORE_LIMITS[store].observed` in `tools/store-listing.mjs` names the limit keys of this kind; the last section of this file lists every observed value.

Both kinds are enforced by `validateListing()` (`tools/store-listing.mjs`) and `tools/validate-packages.mjs`. The listing source of truth is `store/listing.json`; `node tools/store-listing.mjs --check` fails when `store/listing.md` drifts from it, and absent artwork is reported separately as `[missing-media]`.

## Identity and URLs

| Field | Value |
| --- | --- |
| Name | `rosebutton — fonts & colors` (27 characters; U+2014 em dash and `&` kept verbatim) |
| Version | `0.1.0`, identical in `manifest.json`, `package.json` and `store/listing.json` |
| Manifest description / store summary | `Click a page to get the font of the selected text, or the clicked pixel's color, in every notation. Works offline.` (114 characters) |
| Language | English (`en-US`) |
| Homepage | <https://github.com/VeigaPunk/rosebuttonxxt> |
| Support | <https://github.com/VeigaPunk/rosebuttonxxt/issues> |
| Privacy policy | <https://github.com/VeigaPunk/rosebuttonxxt/blob/main/PRIVACY.md> |
| License | MIT, Copyright (c) 2026 VeigaPunk |
| Firefox gecko id | `rosebutton@rosebuttonxxt` |

`validateListing()` requires the name exactly, for every store, and requires each store summary to equal the canonical manifest `description`.

### Name rules

| Store | Rule | Result for this name | Source |
| --- | --- | --- | --- |
| Chrome Web Store | "a short, plain text string (maximum of 75 characters)". No page restricts punctuation; `&` appears in the store's own category names. The listing guidance is "Don't stuff the title with keywords." | 27 characters, two descriptive words after the product name | <https://developer.chrome.com/docs/extensions/reference/manifest/name>, <https://developer.chrome.com/docs/webstore/best_listing>, <https://developer.chrome.com/docs/webstore/program-policies/listing-requirements> |
| Microsoft Edge Add-ons | The name is read from the manifest and is read-only in Partner Center. Microsoft's pages state no length and no character rule; MDN records that the Edge store "accepts a maximum of 45 characters". | 27 characters | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/name>, <https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies> |
| Firefox AMO | "addons.mozilla.org accepts a maximum of 45 characters." The add-on policies restrict only trademarks: a name that uses "Firefox" must read "<Add-on name> for Firefox", and Mozilla trademarks need the trademark guidelines. No character rule. | 27 characters; contains neither "Firefox" nor "Mozilla" | <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/name>, <https://extensionworkshop.com/documentation/publish/add-on-policies/> |

## Chrome Web Store

| Item | Requirement | Status | Source |
| --- | --- | --- | --- |
| Package format | ZIP; "place the manifest file in the root directory, not in a folder" | documented | <https://developer.chrome.com/docs/webstore/prepare> |
| Manifest version | Manifest V3 "is the required version for submitting new items" | documented | <https://developer.chrome.com/docs/webstore/best_practices> |
| Package size | "The maximum supported file size for an extension package is 2GB." The validator uses 2 × 1024³ bytes. | documented | <https://developer.chrome.com/docs/webstore/publish> |
| Item name | ≤ 75 characters, from the manifest; manifest metadata cannot be edited in the dashboard after upload | documented | <https://developer.chrome.com/docs/extensions/reference/manifest/name>, <https://developer.chrome.com/docs/webstore/prepare> |
| Short description | Manifest `description`, plain text, "no more than 132 characters" | documented | <https://developer.chrome.com/docs/extensions/reference/manifest/description> |
| Detailed description | ≤ 16,000 characters | observed (dashboard counter) | <https://developer.chrome.com/docs/webstore/cws-dashboard-listing> describes the field, not the number |
| Category | A category is required; one of 18, **Developer Tools** for this item | documented | <https://developer.chrome.com/docs/webstore/best_practices#choose-category-well> |
| Language | A primary language per listing; more locales can be added. English only here. | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-listing> |
| Store icon | 128×128 PNG: "The actual icon size should be 96x96 (for square icons); an additional 16 pixels per side should be transparent padding" | documented; file checked by the validator and `test/tools-icons.test.js` | <https://developer.chrome.com/docs/webstore/images> |
| Screenshots | 1280×800 or 640×400, at least 1 and at most 5, full bleed | documented; two required 1280×800 captures are declared | <https://developer.chrome.com/docs/webstore/images> |
| Small promo tile | 440×280, optional | documented | <https://developer.chrome.com/docs/webstore/images> |
| Marquee | 1400×560, optional ("can't be featured in marquee unless you provide a marquee promotional image") | documented | <https://developer.chrome.com/docs/webstore/images> |
| Single purpose | Required, "narrow and easy to understand" | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Single purpose length | ≤ 1,000 characters | observed (dashboard counter) | same page describes the field, not the number |
| Permission justification | One field per declared permission | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Permission justification length | ≤ 1,000 characters each | observed (dashboard counter) | same page describes the field, not the number |
| Remote code | "In Manifest V3 you can no longer load and execute a remotely hosted file." This package has none, so the answer is No; `remoteCode` must start with `No`. | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Remote code justification length | ≤ 1,000 characters | observed (dashboard counter) | same page describes the field, not the number |
| Data usage | One group of checkboxes for the data collected, one for the certifications | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Data categories | Personally identifiable information, Health information, Financial and payment information, Authentication information, Personal communications, Location, Web history, User activity, Website content. All nine are `transmitted: false` here. | observed (the dashboard's checkbox labels); the policy text names the same kinds of data | <https://developer.chrome.com/docs/webstore/program-policies/user-data-faq> |
| Privacy policy | "Add a link to the privacy policy for your extension." | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-privacy> |
| Privacy policy URL length | ≤ 2,048 characters | observed (dashboard field) | same page describes the field, not the number |
| Test instructions | Optional; for reviewer credentials and steps | documented | <https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions> |
| Test instructions lengths | Username ≤ 100, password ≤ 100, additional instructions ≤ 500 | observed (dashboard counters); no account is used here | same page describes the tab, not the numbers |
| Reviewer notes | The dashboard has five tabs (Package, Store Listing, Privacy, Distribution, Test instructions) and no separate notes field; the reviewer steps go into the test instructions | documented (the tab list) | <https://developer.chrome.com/docs/webstore/publish> |

First submission: a developer account with 2-step verification, **Add new item**, the ZIP, then the Store Listing, Privacy, Distribution and (optionally) Test instructions tabs, then **Submit for Review**. The Chrome Web Store API "can not create new items" (<https://developer.chrome.com/docs/webstore/using-api>), so this first upload is always made in the dashboard; `dist/submission/chrome/` holds everything it needs.

## Microsoft Edge Add-ons

| Item | Requirement | Status | Source |
| --- | --- | --- | --- |
| Package format | "Create a `.zip` file that's your extension package." The manifest sits at the archive root, as in every Chromium package. | documented (ZIP); the root rule is Chromium's | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://developer.chrome.com/docs/webstore/prepare> |
| Manifest version | "Partner Center … no longer accepts new Manifest V2 extensions. To publish a new extension, use Manifest V3." | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/manifest-v3> |
| Package size | No limit is documented. The validator does not fail on size; it warns above 100 MB because the Partner Center browser uploader has been reported to fail on large files. | observed | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> states no limit |
| Extension name | From the manifest, read-only in Partner Center; 45 characters | documented by MDN ("as of February 2024"); Microsoft's pages give no number | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/name> |
| Short description | From the manifest `description`, read-only in Partner Center; the Chromium manifest limit is 132 characters | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>, <https://developer.chrome.com/docs/extensions/reference/manifest/description> |
| Description | 250–10,000 characters, required for each language | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Description URLs | Partner Center checks every URL it finds in the description for reachability and blocks the submission when the check fails ("Unreachable URLs detected in the description"), including for URLs that do resolve. The publishing guide does not mention it and the detector is not public, so the Edge description carries no URL and no bare domain: `URL_PATTERN` rejects them. | observed | <https://github.com/microsoft/MicrosoftEdge-Extensions/issues/524>, <https://github.com/microsoft/MicrosoftEdge-Extensions/issues/340> |
| Category | Required; **Developer Tools** for this item | documented (required); the list of 12 in `EDGE_CATEGORIES` is observed, because the guide prints no list | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Extension logo | 1:1, 300×300 recommended, at least 128×128, required for each language | documented; the declared 300×300 file is required and checked | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Screenshots | 640×480 or 1280×800, at most 6, optional | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Small promotional tile | 440×280, optional | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Large promotional tile | 1400×560 PNG, optional | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Search terms | At most 7 terms, each ≤ 30 characters, at most 21 words in total | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Notes for certification | Free text, no documented length; 2,000 characters is the guard used here | observed | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> describes the field, not a number |
| Privacy page | Single purpose, per-permission justification, remote code answer, data-usage certifications, privacy policy URL | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |
| Website / support | Separate fields; the website must be your own page | documented | <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension> |

First submission: a Partner Center account, **Create new extension**, the ZIP, then Availability, Properties (category, website, support), Privacy, Store listings (description, required logo, optional screenshots and tiles, search terms) and the notes for certification, then the submission. "There aren't REST API endpoints for: Creating a new product" (<https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api>), so this first submission is always made in Partner Center; `dist/submission/edge/` holds everything it needs.

## Firefox AMO

| Item | Requirement | Status | Source |
| --- | --- | --- | --- |
| Package format | "The ZIP file must be a ZIP of the extension's files themselves, not of the directory containing them." | documented | <https://extensionworkshop.com/documentation/publish/package-your-extension/> |
| Manifest version | Manifest V3 is supported since Firefox 109 | documented | <https://extensionworkshop.com/documentation/publish/distribute-manifest-versions/> |
| Package size | "The maximum file size accepted is 200 MB." The validator uses 200 × 1024² bytes. | documented | <https://extensionworkshop.com/documentation/publish/submitting-an-add-on/> |
| Add-on name | "addons.mozilla.org accepts a maximum of 45 characters." | documented | <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/name> |
| Summary | "limited to 250 characters" | documented | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/> |
| Summary URLs | The summary field strips URLs ("Strip the string of URLs and escape any HTML."); `URL_PATTERN` refuses one before it gets that far | documented | <https://mozilla.github.io/addons-server/topics/models/addons/Addon.html>, <https://mozilla.github.io/addons-server/topics/models/translations/NoURLsTranslation.html> |
| Description | "you are not practically limited"; may contain some Markdown. 15,000 characters is the guard used here. | documented (no limit); the guard is this repository's | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/>, <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Categories | Up to two per application; slug `web-development` (**Web Development**) for Firefox and for Firefox for Android. AMO has no "Developer Tools" category. | documented | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/>, <https://mozilla.github.io/addons-server/topics/api/categories.html> |
| Listing icon | "The image must be square, in either JPEG or PNG format, and we recommend 128x128." Optional; the manifest icons are used otherwise. | documented | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Screenshots | 1280×800 recommended; "For other image sizes, we recommend using the 1.6:1 ratio"; no practical count limit. 640×400 is accepted here as the other 1.6:1 size. | documented (1280×800, the ratio); 640×400 is this repository's reading of the ratio | <https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/> |
| Reviewer notes | Optional free text ("Notes for Reviewers"); 3,000 characters is the guard used here | observed | <https://extensionworkshop.com/documentation/publish/submitting-an-add-on/> describes the field, not a number |
| Slug | Letters, digits, `-`, `_`, `~`, not all numeric; stored as `varchar(30)` | documented | <https://mozilla.github.io/addons-server/topics/api/addons.html>, <https://mozilla.github.io/addons-server/topics/models/addons/Addon.html> |
| Data collection | New extensions since 2025-11-03 must declare `browser_specific_settings.gecko.data_collection_permissions`; `required: ["none"]` for no collection; supported "in Firefox for desktop 140 and later and Firefox for Android 142 and later" | documented; the validator requires exactly `["none"]` and `strict_min_version` 140.0 / 142.0 | <https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/>, <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings> |
| License | A license slug on the version; `MIT` (case-sensitive) | documented | <https://mozilla.github.io/addons-server/topics/api/licenses.html>, <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Source code | Required only when a minifier, bundler or other generator produced the shipped files. Not required here: the package is readable, unbundled ES modules. | documented | <https://extensionworkshop.com/documentation/publish/source-code-submission/> |
| One file per version | A version has one `file`, created from one `upload` | documented | <https://mozilla.github.io/addons-server/topics/api/addons.html> |
| Android compatibility | "To signal to AMO that your extension is compatible with Android, include, at least, an empty browser_specific_settings.gecko_android object in your manifest." | documented | <https://extensionworkshop.com/documentation/publish/version-compatibility/> |
| Signing | Upload the ZIP and AMO signs it, or `web-ext sign --channel=listed`, which "creates a listing for your extension on AMO if --channel is set to listed and the extension isn't listed"; `--amo-metadata` "is required for the first version of an extension listed on AMO" (`categories`, `summary` and the version `license`) | documented | <https://extensionworkshop.com/documentation/publish/submitting-an-add-on/>, <https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign> |

First submission: an AMO account, **Submit a New Add-on** → **On this site**, the ZIP, Firefox and Firefox for Android as compatible applications, then name, summary, description, categories, license and (optionally) notes for reviewers. There is no separate data-collection form: the declaration comes from the manifest and is shown on the listing. `web-ext sign --channel=listed` can make the same first submission from `dist/firefox/` with `dist/submission/firefox/amo-metadata.json`.

The AMO API takes category slugs grouped by application, so `bundleListing(listing, "firefox").fields.categories` is `{"firefox":["web-development"],"android":["web-development"]}`, and `fields.amoMetadata` carries the same object plus `name`, `summary`, `slug` and `version.license: "MIT"`. The example in the web-ext command reference shows `categories` as a bare array; the API reference and web-ext's own tests use the per-application object, and web-ext forwards the file unchanged. If AMO refuses the metadata on the first live run, this shape is the first thing to check.

### One package for Firefox desktop and Firefox for Android

`firefox.zip` is the only Firefox release artifact. Its manifest is the desktop one (`sidebar_action`, `commands`) plus `gecko_android.strict_min_version: "142.0"`, which is how AMO offers the same file on Android. There is no `firefox-android.zip` in a release, in `release.json`, in `SHA256SUMS` or in a submission bundle, and the validator rejects one.

Firefox for Android supports neither key: browser-compat-data records `firefox_android` as `{"version_added": false}` for the `commands` and `sidebar_action` manifest keys and for the `commands` API (<https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/commands.json>, <https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/sidebar_action.json>, <https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/commands.json>), and Mozilla lists both among what Android extensions "do not support" (<https://extensionworkshop.com/documentation/develop/differences-between-desktop-and-android-extensions/>). The real Fenix 162 emulator flow passes 33/33 checks with this shared manifest: Fenix logs a **warning, not an error**, for each desktop-only key. `web-ext lint` also passes the package with no error and no warning. On Android the extension has no keyboard shortcut; turning on stays on the page and a pick opens or raises the report tab.

The separate `firefox-android` target (`node tools/build.mjs --target firefox-android`) drops both keys. It writes an unpacked tree for sideload and end-to-end runs only.

## Privacy forms and answers

| Form | Fields | Our answer |
| --- | --- | --- |
| Chrome Web Store → Privacy | Single purpose, permission justifications, remote code, data-usage checkboxes, certifications, privacy policy URL | Collects nothing; transmits nothing; remote code = No; every data category No; privacy policy URL set |
| Microsoft Edge Add-ons → Privacy | Single purpose, permission justifications, remote code, data-usage certifications, privacy policy URL | Same as Chrome |
| Firefox AMO | Manifest `data_collection_permissions`; a privacy policy is required only when data is transmitted | `required: ["none"]`; no data-collection form; the privacy policy is linked anyway |

The Firefox categories the manifest accepts are `none`, or one or more of the personal-data categories; `none` cannot be combined with another (<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings>).

## Images this repository declares

| File | Pixels | Stores | Required |
| --- | --- | --- | --- |
| `store/screenshots/font-1280x800.png` | 1280×800 | Chrome, Edge, AMO | Chrome |
| `store/screenshots/pixel-1280x800.png` | 1280×800 | Chrome, Edge, AMO | Chrome |
| `icons/icon128.png` | 128×128 | Chrome, AMO | Chrome |
| `store/promo/edge-logo-300x300.png` | 300×300 | Edge | Edge |
| `store/promo/small-tile-440x280.png` | 440×280 | Chrome, Edge | optional |
| `store/promo/marquee-1400x560.png` | 1400×560 | Chrome, Edge | optional |

The screenshots and the two promotional tiles are captured from real pixel and font picks in the finished extension and are regenerated with `npm run screenshots`. `tools/validate-packages.mjs` lists any absent file as `[missing-media]`, which is an error unless `--allow-missing-media` is given. `storeImages()` copies only the files a store takes into that store's `images/` directory, under the declared basename. The Edge large tile and the Chrome marquee are the same 1400×560 file.

### Icons

The icons are the rosebutton mark, rendered from `public/favicon.svg` of the rosebutton project (a 32-unit square) with `rsvg-convert` 2.63.3:

| File | Render |
| --- | --- |
| `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon96.png` | the SVG at that size, full bleed |
| `icons/icon128.png` and `store/icon-master-128.png` (identical) | the mark scaled ×3 to 96 px and placed at (16, 16) on a transparent 128 px canvas, the Chrome store-icon layout |
| `store/promo/edge-logo-300x300.png` | the mark scaled ×7 to 224 px and placed at (38, 38) on a transparent 300 px canvas |

`test/tools-icons.test.js` checks the pixel sizes, the full-bleed edges, the 16 px padding and the colors of the committed files.

## Observed values

Checked by the tools but not stated as limits in official prose. Listed so a dashboard change is easy to audit.

1. Chrome detailed description 16,000 characters — dashboard counter.
2. Chrome single purpose 1,000, permission justification 1,000, remote-code justification 1,000, privacy policy URL 2,048 — dashboard counters.
3. Chrome test instructions 100 / 100 / 500 — dashboard counters; no account is used.
4. Chrome data-usage category labels — the dashboard's checkboxes.
5. Edge category list — Partner Center dropdown; the guide requires a category but prints no list.
6. Edge description without URLs — Partner Center's URL check, reported in the two issues cited above.
7. Edge notes for certification 2,000 characters — guard; no documented length.
8. Edge package warning at 100 MB — no documented limit.
9. Firefox description 15,000 characters — guard; AMO documents no practical limit.
10. Firefox reviewer notes 3,000 characters — guard; no documented length.
11. Firefox screenshot 640×400 — the other 1.6:1 size; only 1280×800 and the ratio are documented.
