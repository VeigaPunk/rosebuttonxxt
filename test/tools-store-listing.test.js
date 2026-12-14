import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PRODUCT_NAME,
  STORE_LIMITS,
  URL_PATTERN,
  bundleListing,
  checklistLines,
  loadListing,
  listingMarkdownState,
  renderListingMarkdown,
  storeImages,
  textLengths,
  validateListing,
} from "../tools/store-listing.mjs";
import { repositoryRoot } from "../tools/repo-root.mjs";

const repository = repositoryRoot();
const listingFile = path.join(repository, "store", "listing.json");
const listing = loadListing(listingFile);
const manifest = JSON.parse(readFileSync(path.join(repository, "manifest.json"), "utf8"));
const packageJson = JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8"));
const cli = fileURLToPath(new URL("../tools/store-listing.mjs", import.meta.url));

function clone(value = listing) {
  return structuredClone(value);
}

function errorsFor(broken) {
  return validateListing(broken, { root: repository }).errors;
}

test("the committed listing satisfies every automatic store check", () => {
  const { errors } = validateListing(listing, { root: repository });
  assert.deepEqual(errors, []);
  assert.equal(listing.version, manifest.version);
  assert.equal(listing.version, packageJson.version);
});

test("the name keeps the em dash and the ampersand", () => {
  assert.equal(PRODUCT_NAME, "rosebutton — fonts & colors");
  assert.ok(PRODUCT_NAME.includes("\u2014"));
  assert.ok(PRODUCT_NAME.includes("&"));
  assert.equal(listing.name, PRODUCT_NAME);
  for (const store of ["chrome", "edge", "firefox"]) {
    assert.equal(listing.stores[store].name, PRODUCT_NAME);
    assert.ok(PRODUCT_NAME.length <= STORE_LIMITS[store].name);
  }
  const rendered = renderListingMarkdown(listing);
  assert.ok(rendered.includes("`rosebutton — fonts & colors`"));

  const broken = clone();
  broken.name = "rosebutton - fonts and colors";
  const errors = errorsFor(broken);
  assert.ok(errors.some((error) => error.includes("must be exactly")));
  assert.ok(errors.some((error) => error.includes("em dash")));
  assert.ok(errors.some((error) => error.includes("ampersand")));
});

test("every store summary is the canonical manifest description", () => {
  const lengths = textLengths(listing);
  assert.equal(manifest.description.length, 114);
  for (const store of ["chrome", "edge", "firefox"]) {
    assert.equal(listing.stores[store].shortDescription, manifest.description);
  }
  assert.ok(lengths.chromeShort <= STORE_LIMITS.chrome.shortDescription);
  assert.ok(lengths.edgeShort <= STORE_LIMITS.edge.shortDescription);
  assert.ok(lengths.firefoxSummary <= STORE_LIMITS.firefox.summary);

  const broken = clone();
  broken.stores.edge.shortDescription = "A different summary";
  assert.ok(errorsFor(broken).some((error) => error.includes("must equal the manifest description")));
});

test("each description stays inside its store field", () => {
  const lengths = textLengths(listing);
  assert.ok(lengths.chromeDescription <= STORE_LIMITS.chrome.description.max);
  assert.ok(lengths.edgeDescription >= STORE_LIMITS.edge.description.min);
  assert.ok(lengths.edgeDescription <= STORE_LIMITS.edge.description.max);
  assert.ok(lengths.firefoxDescription <= STORE_LIMITS.firefox.description.max);

  const longChrome = clone();
  longChrome.stores.chrome.description = "x".repeat(STORE_LIMITS.chrome.description.max + 1);
  assert.ok(errorsFor(longChrome).some((error) => error.includes("chrome description")));

  const shortEdge = clone();
  shortEdge.stores.edge.description = "Too short.";
  assert.ok(errorsFor(shortEdge).some((error) => error.includes("edge description is 10, must be 250..10000")));

  const longFirefox = clone();
  longFirefox.stores.firefox.description = "x".repeat(STORE_LIMITS.firefox.description.max + 1);
  assert.ok(errorsFor(longFirefox).some((error) => error.includes("firefox description")));
});

test("the minimum browser versions a description names are the shipped ones", () => {
  const newer = { ...manifest, minimum_chrome_version: "120" };
  const errors = validateListing(listing, { root: repository, manifest: newer }).errors;
  assert.ok(errors.some((error) => error.includes('chrome description must name "Chrome 120 or later"')), errors.join("\n"));
  assert.ok(errors.some((error) => error.includes('edge description must name "Edge 120 or later"')), errors.join("\n"));

  const stale = clone();
  stale.stores.firefox.description = stale.stores.firefox.description.replace("Firefox for Android 142 or later", "Firefox for Android 120 or later");
  assert.ok(errorsFor(stale).some((error) => error.includes('firefox description must name "Firefox for Android 142 or later"')));
});

test("the Edge description is URL-free", () => {
  assert.equal(URL_PATTERN.test(listing.stores.edge.description), false);
  assert.equal(URL_PATTERN.test(listing.stores.edge.shortDescription), false);
  for (const link of ["https://example.com", "www.example.org", "example.dev"]) {
    const broken = clone();
    broken.stores.edge.description += `\n\nMore at ${link}`;
    assert.ok(
      errorsFor(broken).some((error) => error.includes("edge description contains a URL")),
      `expected ${link} to be rejected`,
    );
  }
});

test("the category is Developer Tools everywhere it exists, Web Development on AMO", () => {
  assert.equal(listing.stores.chrome.category, "Developer Tools");
  assert.equal(listing.stores.edge.category, "Developer Tools");
  assert.equal(listing.stores.firefox.category, "Web Development");
  assert.deepEqual(listing.stores.firefox.amoCategories, ["web-development"]);
  assert.ok(STORE_LIMITS.chrome.categories.includes("Developer Tools"));
  assert.ok(STORE_LIMITS.edge.categories.includes("Developer Tools"));
  assert.ok(STORE_LIMITS.firefox.categories.includes("web-development"));
});

test("permissions and privacy answers match a no-data, no-remote-code package", () => {
  const permissions = new Map(listing.permissions.map((entry) => [entry.permission, entry]));
  for (const permission of ["activeTab", "scripting", "storage", "sidePanel"]) {
    assert.ok(permissions.has(permission), permission);
    assert.ok(permissions.get(permission).justification.length > 0);
  }
  assert.equal(permissions.get("sidePanel").appliesTo.includes("firefox"), false);
  assert.match(listing.remoteCode, /^No\b/);
  assert.deepEqual(listing.stores.firefox.dataCollection.required, ["none"]);
  assert.ok(listing.dataDisclosures.every((entry) => entry.transmitted === false));

  const broken = clone();
  broken.stores.firefox.dataCollection.required = ["websiteContent"];
  assert.ok(errorsFor(broken).some((error) => error.includes('must be exactly ["none"]')));

  const transmitted = clone();
  transmitted.dataDisclosures[0].transmitted = true;
  assert.ok(errorsFor(transmitted).some((error) => error.includes("transmitted: false")));
});

test("media declares exact sizes, stores and required flags", () => {
  const roles = new Map(listing.media.map((item) => [item.role, item]));
  assert.equal(roles.get("screenshot-font").width, 1280);
  assert.equal(roles.get("screenshot-font").height, 800);
  assert.equal(roles.get("screenshot-pixel").width, 1280);
  assert.equal(roles.get("screenshot-pixel").height, 800);
  assert.equal(roles.get("edge-logo").width, 300);
  assert.equal(roles.get("edge-logo").requiredFor.includes("edge"), true);
  for (const role of ["small-promo-tile", "marquee"]) {
    assert.deepEqual(roles.get(role).requiredFor, []);
  }
  for (const item of listing.media) {
    assert.ok(path.isAbsolute(item.file) === false);
    assert.ok(item.file.startsWith("store/screenshots/") || item.file.startsWith("store/promo/") || item.file.startsWith("icons/"));
    assert.ok(item.width > 0 && item.height > 0);
  }

  assert.equal(STORE_LIMITS.chrome.packageBytes, 2 * 1024 ** 3);
  assert.equal(STORE_LIMITS.firefox.packageBytes, 200 * 1024 ** 2);
  assert.ok("packageBytes" in STORE_LIMITS.edge);
  assert.deepEqual(STORE_LIMITS.chrome.icon, { width: 128, height: 128, required: true });

  const chrome = bundleListing(listing, "chrome").fields.images;
  assert.deepEqual(
    chrome.map((image) => image.role),
    ["store-icon", "screenshot-font", "screenshot-pixel", "small-promo-tile", "marquee"],
  );
  assert.ok(chrome.filter((image) => image.role === "store-icon" || image.role.startsWith("screenshot-")).every((image) => image.required));
  assert.ok(chrome.filter((image) => image.kind === "promo").every((image) => image.required === false));
  assert.ok(chrome.every((image) => image.target === `images/${image.name}`));
  assert.equal(chrome.some((image) => image.role === "edge-logo"), false);

  const edge = bundleListing(listing, "edge").fields.images;
  const logo = edge.find((image) => image.role === "edge-logo");
  assert.deepEqual([logo.width, logo.height, logo.required], [300, 300, true]);
  assert.ok(edge.filter((image) => image.kind === "screenshot").every((image) => image.required === false));
  assert.equal(edge.some((image) => image.role === "store-icon"), false);

  const firefox = bundleListing(listing, "firefox").fields.images;
  assert.ok(firefox.every((image) => image.kind !== "promo"));
  assert.deepEqual(storeImages(listing, "firefox").map((image) => image.role), ["store-icon", "screenshot-font", "screenshot-pixel"]);
});

test("a screenshot in a size the store does not accept is rejected", () => {
  const broken = clone();
  broken.media[0].width = 800;
  broken.media[0].height = 600;
  const errors = errorsFor(broken);
  assert.ok(errors.some((error) => error.includes("does not accept a 800x600 screenshot")), errors.join("\n"));
  assert.ok(errors.some((error) => error.includes("screenshot-font must be 1280x800")));
});

test("bundle fields and checklists carry the form answers and reviewer steps", () => {
  const chrome = bundleListing(listing, "chrome").fields;
  for (const field of [
    "name",
    "shortDescription",
    "description",
    "category",
    "singlePurpose",
    "remoteCode",
    "permissions",
    "privacy",
    "privacyPractices",
    "dataDisclosures",
    "reviewerInstructions",
    "reviewerNotes",
    "testInstructions",
    "images",
  ]) {
    assert.ok(field in chrome, `chrome.${field}`);
  }
  assert.ok(chrome.images.length > 0);

  const edge = bundleListing(listing, "edge").fields;
  assert.equal(edge.descriptionIsUrlFree, true);
  assert.ok(edge.notesForCertification.length > 0);
  assert.equal(edge.logo.required, true);

  const firefox = bundleListing(listing, "firefox").fields;
  assert.deepEqual(firefox.categories, {
    firefox: ["web-development"],
    android: ["web-development"],
  });
  assert.deepEqual(firefox.amoMetadata, {
    name: { "en-US": PRODUCT_NAME },
    summary: { "en-US": manifest.description },
    slug: "rosebutton-fonts-colors",
    categories: { firefox: ["web-development"], android: ["web-development"] },
    version: { license: "MIT" },
  });
  assert.deepEqual(firefox.dataCollection.required, ["none"]);
  assert.equal(firefox.sourceCodeSubmission.required, false);
  assert.equal(firefox.geckoId, "rosebutton@rosebuttonxxt");

  assert.match(checklistLines(listing, "chrome"), /Chrome Web Store/);
  assert.match(checklistLines(listing, "edge"), /contains no URL/);
  assert.match(checklistLines(listing, "firefox"), /web-ext sign --channel=listed/);
});

test("the committed markdown is in sync with the JSON", () => {
  const state = listingMarkdownState({ root: repository, listing });
  assert.equal(state.inSync, true, "store/listing.md is stale; run node tools/store-listing.mjs --write");
  for (const description of [
    listing.stores.chrome.description,
    listing.stores.edge.description,
    listing.stores.firefox.description,
  ]) {
    assert.ok(state.rendered.includes(description));
  }
  assert.match(state.rendered, /screenshot-font/);
  assert.match(state.rendered, /screenshot-pixel/);
  const forbidden = new RegExp(["search" + "xxt", "search" + "@", "Search \\u2014"].join("|"), "i");
  assert.doesNotMatch(state.rendered, forbidden);
});

test("a fixture root drives load, render, --write and --check", () => {
  const root = mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "rosebutton-listing-"));
  try {
    mkdirSync(path.join(root, "store"), { recursive: true });
    writeFileSync(
      path.join(root, "manifest.json"),
      JSON.stringify(
        {
          manifest_version: 3,
          name: PRODUCT_NAME,
          version: listing.version,
          description: manifest.description,
          permissions: ["activeTab", "scripting", "storage", "sidePanel"],
        },
        null,
        2,
      ),
    );
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: listing.version }, null, 2));
    writeFileSync(path.join(root, "store", "listing.json"), JSON.stringify(listing, null, 2));

    assert.equal(repositoryRoot({ root }), path.resolve(root));
    assert.deepEqual(loadListing(path.join(root, "store", "listing.json")), listing);
    assert.equal(listingMarkdownState({ root }).inSync, false);

    execFileSync(process.execPath, [cli, "--root", root, "--write"], { encoding: "utf8" });
    assert.equal(listingMarkdownState({ root }).inSync, true);
    assert.equal(readFileSync(path.join(root, "store", "listing.md"), "utf8"), renderListingMarkdown(listing));
    execFileSync(process.execPath, [cli, "--root", root, "--check"], { encoding: "utf8" });

    writeFileSync(path.join(root, "store", "listing.md"), `${renderListingMarkdown(listing)}drift\n`);
    const check = spawnSync(process.execPath, [cli, "--root", root, "--check"], { encoding: "utf8" });
    assert.equal(check.status, 1);
    assert.match(check.stderr, /stale/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the environment can point the default root at a fixture", () => {
  const root = mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "rosebutton-env-"));
  const previous = process.env.ROSEBUTTONXXT_ROOT;
  try {
    mkdirSync(path.join(root, "store"), { recursive: true });
    writeFileSync(path.join(root, "store", "listing.json"), JSON.stringify(listing));
    process.env.ROSEBUTTONXXT_ROOT = root;
    assert.equal(repositoryRoot(), path.resolve(root));
    assert.deepEqual(loadListing(), listing);
  } finally {
    if (previous === undefined) delete process.env.ROSEBUTTONXXT_ROOT;
    else process.env.ROSEBUTTONXXT_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
