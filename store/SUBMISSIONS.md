# Submission record

Version 0.1.0 · 2026-12-14. What each store received; the copy that was sent is `dist/submission/<store>/listing.json`, reproducible with `npm run release`.

| Store | Version | State | Identifier |
| --- | --- | --- | --- |
| Microsoft Edge Add-ons | 0.1.0 | In review | product `a7a679e5-e71c-4077-bddb-a36f616402d1`, CRX `lhlgegeepahaenigijhonehlckjkomdp`, store id `0RDCKBK0X841` |
| Firefox AMO (desktop and Android) | 0.1.0 | Awaiting review | slug `rosebutton-fonts-colors`, gecko id `rosebutton@rosebuttonxxt` |
| Chrome Web Store | 0.1.0 | Draft, not submitted | — |

## Microsoft Edge Add-ons

- `edge.zip` uploaded; Partner Center verified the package (`activeTab`, `scripting`, `storage`, `sidePanel`).
- Availability: Public, all 241 markets. Category Developer Tools. Website and support URLs set.
- Privacy: single purpose, the four permission justifications, remote code = No, no data category ticked, privacy policy URL, all three certifications.
- English listing: description (3,325 characters, no URL), 300×300 logo, two screenshots (pixel first), small and large promotional tiles, seven search terms.
- **Notes for certification were not sent.** The truthful answer to "do testers need additional information" is No, and with that answer Partner Center empties and locks the notes box. The listing's notes can only be attached by an update submission.
- The overview table still read "In draft" for this extension while the submission itself read "In review" (`submissionState: InReview`, submission `1152921505702700573`).
- The listing URL is shown only after publication.

## Firefox AMO

- `firefox.zip` validated: "Your add-on was validated with no errors or warnings." Compatible with Firefox 140.0 and later and Firefox for Android 142.0 and later, from the one file.
- Source code: No. License MIT. Category Web Development. Summary, description (3,637 characters), support URL, homepage, privacy policy and notes for reviewers (1,283 characters) as in the listing.
- Listing media: the 128 px icon and two screenshots with captions, pixel first.
- Tags left empty: the listing's search terms are not in AMO's tag vocabulary.
- Listing URL once approved: <https://addons.mozilla.org/firefox/addon/rosebutton-fonts-colors/>.

## Chrome Web Store

- A draft item exists in the Developer Dashboard: `chrome.zip` uploaded and the Store listing tab filled and saved.
- Not done: privacy practices, test instructions, distribution, submit for review.

## Updates through `tools/publish.mjs`

`EDGE_PRODUCT_ID=a7a679e5-e71c-4077-bddb-a36f616402d1` for Edge. `CHROME_ITEM_ID` is the 32-letter id of the draft item, shown in its dashboard URL.
