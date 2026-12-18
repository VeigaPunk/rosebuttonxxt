# Submission record

Version 0.1.1 · 2026-12-17 (UTC 2026-12-18). What each store has received; the copy that was sent is `dist/submission/<store>/listing.json`, reproducible with `npm run release`.

| Store | Version | State | Identifier |
| --- | --- | --- | --- |
| Microsoft Edge Add-ons | 0.1.0 | **Public (live)** | product `a7a679e5-e71c-4077-bddb-a36f616402d1`, CRX `lhlgegeepahaenigijhonehlckjkomdp`, store id `0RDCKBK0X841` |
| Microsoft Edge Add-ons | 0.1.1 | Not submitted — Partner Center sign-in expired; no Publish API credentials in env | same product |
| Firefox AMO (desktop and Android) | 0.1.1 | **Public (approved)** — 0.1.0 also public | slug `rosebutton-fonts-colors`, gecko id `rosebutton@rosebuttonxxt`, version pk `6880413`, file `5424440` |
| Chrome Web Store | 0.1.1 | Draft, fully filled and saved; submit blocked by publisher 3-extension limit | item `ghehoonibhcagofdfeijbedjpmdijkll`, publisher `ff1cd93c-9cc7-4b65-8f2f-29c1811b92d7` |

## Microsoft Edge Add-ons

- **0.1.0 is live:** <https://microsoftedge.microsoft.com/addons/detail/rosebutton-fonts-colors/lhlgegeepahaenigijhonehlckjkomdp> (HTTP 200). `getproductdetailsbycrxid/lhlgegeepahaenigijhonehlckjkomdp` reports `version: "0.1.0"`, `storeProductId: 0RDCKBK0X841`, updated 2026-12-14.
- **0.1.1 not submitted:** Partner Center (`partner.microsoft.com/en-us/dashboard/microsoftedge/a7a679e5-e71c-4077-bddb-a36f616402d1/overview`) redirects to `login.microsoftonline.com` (empty email field); `EDGE_CLIENT_ID`, `EDGE_API_KEY` and `EDGE_PRODUCT_ID` are absent.
- To submit 0.1.1: sign in to Partner Center in the real browser and use **Update** with `dist/edge.zip` (319,930 B, sha256 `6213ffb3...`), or configure the three `EDGE_*` variables and run `node tools/publish.mjs --store edge --no-dry-run`.
- 0.1.0 listing notes: `edge.zip` validated (`activeTab`, `scripting`, `storage`, `sidePanel`); Public, all 241 markets; Developer Tools; 300×300 logo, two screenshots, tiles, seven search terms; privacy and all certifications complete; certification notes were not sent because testers need no additional information.

## Firefox AMO

- **0.1.1 uploaded, validated (0 errors, 0 warnings) and approved public** (version pk `6880413`, file `5424440`, channel listed; source code = No; Desktop 140.0+ and Android 142.0+ from one zip). AMO API: add-on `status: "public"`, `current_version: "0.1.1"`; versions list shows both 0.1.0 and 0.1.1 with file status `public`.
- Listing: <https://addons.mozilla.org/firefox/addon/rosebutton-fonts-colors/>.
- 0.1.0 remains available; listing media, summary, description, privacy policy and reviewer notes are unchanged from 0.1.0.

## Chrome Web Store

- **Item `ghehoonibhcagofdfeijbedjpmdijkll`:** package **0.1.1** uploaded and validated (319,930 B, sha256 `6213ffb3...`); Store listing (description 3,308 chars, Developer Tools, English, icon, two 1280×800 screenshots, promo tiles, homepage/support URLs), Privacy (single purpose, four permission justifications, no data collection, privacy policy URL, three certifications), Test instructions (351 chars, no credentials) and Distribution (free, Public, 155/155 regions) are all filled and saved. Status: **Draft**.
- **Submit for review is disabled:** "Unable to publish — You have published the maximum allowed number of 3 extensions. To publish this one, request a limit increase or unpublish another extension."
  - Publisher currently shows 3/3 published: `Search — cited answers 0.2.0`, `Amazing Amazon 2.4.0`, `Minerva 1.0.0`; drafts: `rosebutton — fonts & colors 0.1.1`, `Amazon.com LibGen integration 2.1.0`.
  - `Request increase` refused: "Unable to increase limit — Your currently published extensions need higher sustained engagement."; a second click reports the 24-hour request limit was reached.
- Public check: <https://chromewebstore.google.com/detail/ghehoonibhcagofdfeijbedjpmdijkll> redirects to `detail/empty-title/...` and does not list rosebutton — not public until submitted and approved.
- To submit: unpublish one of the three published extensions (or request a limit increase after the 24-hour window / once engagement qualifies), then click **Submit for review** on this draft.

## Updates through `tools/publish.mjs`

`CHROME_ITEM_ID=ghehoonibhcagofdfeijbedjpmdijkll` (publisher `ff1cd93c-9cc7-4b65-8f2f-29c1811b92d7`). `EDGE_PRODUCT_ID=a7a679e5-e71c-4077-bddb-a36f616402d1` for Edge.
