// Store listing source of truth.
//
// `store/listing.json` is the only place listing copy is edited. This module
// reads it, checks every field that can be checked against the current store
// rules, and renders the human-readable submission kit:
//
//   node tools/store-listing.mjs --write   # regenerate store/listing.md
//   node tools/store-listing.mjs --check   # fail when the committed copy drifts
//
// Packaging and the validator consume the same data: `bundleListing()` returns
// every form field, the permission and privacy answers, the reviewer steps and
// the exact images one store takes; `storeImages()` only returns that store's
// files. Missing artwork is reported by tools/validate-packages.mjs as
// `[missing-media]`; this module never requires an image file to exist.
//
// Limits and their sources are recorded in store/REQUIREMENTS.md.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { FIREFOX_ANDROID_MIN_VERSION, FIREFOX_MIN_VERSION, GECKO_ID } from "./browser-targets.mjs";
import { repositoryRoot } from "./repo-root.mjs";

/** The one listing name every store receives. */
export const PRODUCT_NAME = "rosebutton — fonts & colors";

export const LISTING_RELATIVE = "store/listing.json";
export const MARKDOWN_RELATIVE = "store/listing.md";
export const STORE_NAMES = Object.freeze(["chrome", "edge", "firefox"]);

export const STORE_LABELS = Object.freeze({
  chrome: "Chrome Web Store",
  edge: "Microsoft Edge Add-ons",
  firefox: "Firefox AMO",
});

export const EXPECTED_URLS = Object.freeze({
  homepage: "https://github.com/VeigaPunk/rosebuttonxxt",
  support: "https://github.com/VeigaPunk/rosebuttonxxt/issues",
  privacy: "https://github.com/VeigaPunk/rosebuttonxxt/blob/main/PRIVACY.md",
  repository: "https://github.com/VeigaPunk/rosebuttonxxt",
  license: "https://github.com/VeigaPunk/rosebuttonxxt/blob/main/LICENSE",
});

/** Chrome Web Store dashboard categories, from the official best-practices page. */
export const CHROME_CATEGORIES = Object.freeze([
  "Accessibility",
  "Art & Design",
  "Communication",
  "Developer Tools",
  "Education",
  "Entertainment",
  "Functionality & UI",
  "Games",
  "Household",
  "Just for Fun",
  "News & Weather",
  "Privacy & Security",
  "Shopping",
  "Social Media & Networking",
  "Tools",
  "Travel",
  "Well-being",
  "Workflow & Planning",
]);

/**
 * Microsoft's publishing guide requires a category but prints no list; this is
 * the set the Partner Center Properties dropdown offers (observed). "Developer
 * Tools" is the category this item uses.
 */
export const EDGE_CATEGORIES = Object.freeze([
  "Accessibility",
  "Blogging",
  "Communication",
  "Developer Tools",
  "Entertainment",
  "News and Weather",
  "Photos",
  "Productivity",
  "Search Tools",
  "Shopping",
  "Social",
  "Sports",
]);

/** AMO extension category slugs. AMO has no "Developer Tools"; Web Development is its slot. */
export const FIREFOX_CATEGORIES = Object.freeze([
  "alerts-updates",
  "appearance",
  "bookmarks",
  "download-management",
  "feeds-news-blogging",
  "games-entertainment",
  "language-support",
  "photos-music-videos",
  "privacy-security",
  "search-tools",
  "shopping",
  "social-communication",
  "tabs",
  "web-development",
  "other",
]);

/** The nine data categories in the Chrome Web Store privacy form. */
export const CHROME_DATA_CATEGORIES = Object.freeze([
  "Personally identifiable information",
  "Health information",
  "Financial and payment information",
  "Authentication information",
  "Personal communications",
  "Location",
  "Web history",
  "User activity",
  "Website content",
]);

/** The Firefox data-collection categories, from the built-in consent docs. */
export const FIREFOX_DATA_CATEGORIES = Object.freeze([
  "authenticationInfo",
  "bookmarksInfo",
  "browsingActivity",
  "financialAndPaymentInfo",
  "healthInfo",
  "locationInfo",
  "personalCommunications",
  "personallyIdentifyingInfo",
  "searchTerms",
  "websiteActivity",
  "websiteContent",
  "technicalAndInteraction",
  "none",
]);

/**
 * True when the text contains an http(s) URL, www. or a bare known domain.
 * Partner Center checks every URL it finds in an Edge description and has
 * refused submissions over them; the detector is not public, so the Edge copy
 * carries none. AMO strips URLs from a summary.
 */
export const URL_PATTERN =
  /(?:https?:\/\/|www\.|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|org|net|ai|dev|io|app|co|uk|de|fr|es|it|nl|se|no|fi|dk|pl|br|jp|cn|ru|xyz|me|info|biz)\b)/i;

const SOURCES = Object.freeze({
  chromeName: "https://developer.chrome.com/docs/extensions/reference/manifest/name",
  chromeDescription: "https://developer.chrome.com/docs/extensions/reference/manifest/description",
  chromeListing: "https://developer.chrome.com/docs/webstore/cws-dashboard-listing",
  chromeImages: "https://developer.chrome.com/docs/webstore/images",
  chromePublish: "https://developer.chrome.com/docs/webstore/publish",
  chromePrivacy: "https://developer.chrome.com/docs/webstore/cws-dashboard-privacy",
  chromeTest: "https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions",
  chromeCategories: "https://developer.chrome.com/docs/webstore/best_practices#choose-category-well",
  edgePublish: "https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension",
  edgeUrlRule: "https://github.com/microsoft/MicrosoftEdge-Extensions/issues/524",
  mdnName: "https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/name",
  amoListing: "https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/",
  amoSubmit: "https://extensionworkshop.com/documentation/publish/submitting-an-add-on/",
  amoCategories: "https://mozilla.github.io/addons-server/topics/api/categories.html",
  amoAddons: "https://mozilla.github.io/addons-server/topics/api/addons.html",
  amoAddonModel: "https://mozilla.github.io/addons-server/topics/models/addons/Addon.html",
  amoConsent: "https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/",
});

/**
 * Text, image and package limits per store.
 *
 * `observed` names the limits whose number comes from a dashboard counter, a
 * form or an uploader rather than from official prose. They are validated like
 * the documented ones, and store/REQUIREMENTS.md lists them so a dashboard
 * change is easy to audit. `sources` holds the page each documented limit was
 * read from.
 */
export const STORE_LIMITS = Object.freeze({
  chrome: {
    name: 75,
    shortDescription: 132,
    description: { max: 16_000 },
    singlePurpose: 1_000,
    justification: 1_000,
    remoteCodeJustification: 1_000,
    privacyUrl: 2_048,
    testInstructions: { username: 100, password: 100, additional: 500 },
    observed: Object.freeze([
      "description",
      "singlePurpose",
      "justification",
      "remoteCodeJustification",
      "privacyUrl",
      "testInstructions",
    ]),
    categories: CHROME_CATEGORIES,
    screenshots: { minRequired: 1, max: 5, sizes: [[1280, 800], [640, 400]], required: true },
    icon: { width: 128, height: 128, required: true },
    promo: {
      "small-promo-tile": { width: 440, height: 280, required: false },
      marquee: { width: 1400, height: 560, required: false },
    },
    packageBytes: 2 * 1024 ** 3,
    sources: {
      name: SOURCES.chromeName,
      shortDescription: SOURCES.chromeDescription,
      description: SOURCES.chromeListing,
      category: SOURCES.chromeCategories,
      screenshots: SOURCES.chromeImages,
      icon: SOURCES.chromeImages,
      promo: SOURCES.chromeImages,
      package: SOURCES.chromePublish,
      privacy: SOURCES.chromePrivacy,
      testInstructions: SOURCES.chromeTest,
    },
  },
  edge: {
    // MDN records the 45-character Edge listing limit ("as of February 2024");
    // Microsoft's own pages give none, and the Chromium manifest allows 75. 45
    // is the stricter, store-visible bound.
    name: 45,
    shortDescription: 132,
    description: { min: 250, max: 10_000 },
    categories: EDGE_CATEGORIES,
    observed: Object.freeze(["categories", "urlFreeDescription", "reviewerNotes", "packageWarnBytes"]),
    logo: { width: 300, height: 300, minWidth: 128, minHeight: 128, required: true },
    screenshots: { minRequired: 0, max: 6, sizes: [[1280, 800], [640, 480]], required: false },
    promo: {
      "small-promo-tile": { width: 440, height: 280, required: false },
      marquee: { width: 1400, height: 560, required: false },
    },
    searchTerms: { maxTerms: 7, maxCharacters: 30, maxWords: 21 },
    reviewerNotes: 2_000,
    packageBytes: null,
    packageWarnBytes: 100 * 1024 ** 2,
    urlFreeDescription: true,
    sources: {
      name: SOURCES.mdnName,
      shortDescription: `${SOURCES.edgePublish} (read from the manifest); ${SOURCES.chromeDescription} (132)`,
      description: SOURCES.edgePublish,
      urlFreeDescription: SOURCES.edgeUrlRule,
      category: SOURCES.edgePublish,
      logo: SOURCES.edgePublish,
      screenshots: SOURCES.edgePublish,
      promo: SOURCES.edgePublish,
      searchTerms: SOURCES.edgePublish,
      reviewerNotes: SOURCES.edgePublish,
      package: SOURCES.edgePublish,
      privacy: SOURCES.edgePublish,
    },
  },
  firefox: {
    name: 45,
    summary: 250,
    description: { max: 15_000 },
    reviewerNotes: 3_000,
    slug: 30,
    categories: FIREFOX_CATEGORIES,
    // 1280x800 is the documented capture size; 640x400 is this repository's
    // reading of "for other image sizes, we recommend using the 1.6:1 ratio".
    screenshots: { minRequired: 0, max: null, sizes: [[1280, 800], [640, 400]], required: false },
    icon: { width: 128, height: 128, required: false },
    packageBytes: 200 * 1024 ** 2,
    observed: Object.freeze(["description", "reviewerNotes"]),
    dataCollectionCategories: FIREFOX_DATA_CATEGORIES,
    sources: {
      name: SOURCES.mdnName,
      summary: SOURCES.amoListing,
      description: SOURCES.amoListing,
      categories: SOURCES.amoCategories,
      screenshots: SOURCES.amoListing,
      icon: SOURCES.amoAddons,
      slug: SOURCES.amoAddonModel,
      package: SOURCES.amoSubmit,
      privacy: SOURCES.amoConsent,
      dataCollection: SOURCES.amoConsent,
    },
  },
});

/** The per-store relative path a repository-root caller loads by default. */
export function defaultListingPath(root = repositoryRoot()) {
  return path.join(root, LISTING_RELATIVE);
}

/**
 * Reads the listing JSON. The argument is a file path, as the release caller
 * and fixtures supply it explicitly; a root-aware caller uses
 * `loadListing(defaultListingPath(root))`.
 *
 * @param {string} [file]
 * @returns {object}
 */
export function loadListing(file = defaultListingPath()) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Human-readable field lengths, used by tests and the markdown renderer. */
export function textLengths(listing) {
  return {
    name: listing.name.length,
    chromeShort: listing.stores.chrome.shortDescription.length,
    edgeShort: listing.stores.edge.shortDescription.length,
    firefoxSummary: listing.stores.firefox.shortDescription.length,
    chromeDescription: listing.stores.chrome.description.length,
    edgeDescription: listing.stores.edge.description.length,
    firefoxDescription: listing.stores.firefox.description.length,
    singlePurpose: listing.singlePurpose.length,
    screenshots: (listing.media ?? []).filter((item) => item.kind === "screenshot").length,
  };
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function checkLength(errors, label, value, max) {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`listing: ${label} is empty`);
    return;
  }
  if (value.length > max) errors.push(`listing: ${label} is ${value.length}/${max} characters`);
}

/**
 * Checks the listing copy against the store limits and internal consistency, and
 * (when `root` is supplied or resolvable) against the canonical manifest and
 * package version.
 *
 * @param {object} listing
 * @param {{ root?: string, manifest?: object, packageJson?: object }} [options]
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateListing(listing, options = {}) {
  const errors = [];
  const warnings = [];
  const limit = STORE_LIMITS;
  const root = options.root ?? repositoryRoot();
  const manifest = options.manifest ?? readJson(path.join(root, "manifest.json"));
  const packageJson = options.packageJson ?? readJson(path.join(root, "package.json"));

  if (listing.schemaVersion !== 1) errors.push("listing: schemaVersion must be 1");
  if (!/^\d+\.\d+\.\d+$/.test(listing.version ?? "")) errors.push(`listing: invalid version ${listing.version}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(listing.updated ?? "")) errors.push(`listing: updated must be YYYY-MM-DD`);
  if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(listing.languageCode ?? "")) {
    errors.push(`listing: invalid languageCode ${listing.languageCode}`);
  }

  if (listing.name !== PRODUCT_NAME) {
    errors.push(`listing: name must be exactly "${PRODUCT_NAME}"`);
    if (!String(listing.name ?? "").includes("\u2014")) errors.push("listing: name must keep the em dash (—)");
    if (!String(listing.name ?? "").includes("&")) errors.push("listing: name must keep the ampersand (&)");
  }
  if (typeof listing.name === "string" && listing.name.length > limit.chrome.name) {
    errors.push(`listing: name is ${listing.name.length}/${limit.chrome.name} characters`);
  }

  if (manifest) {
    if (manifest.name !== PRODUCT_NAME) errors.push(`manifest: name must be exactly "${PRODUCT_NAME}"`);
    if (manifest.version !== listing.version) {
      errors.push(`listing: version ${listing.version} != manifest version ${manifest.version}`);
    }
    if (Array.isArray(manifest.host_permissions) && manifest.host_permissions.length > 0) {
      errors.push("manifest: host_permissions must stay empty for an offline extension");
    }
    const declaredPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
    for (const forbidden of ["debugger", "<all_urls>"]) {
      if (declaredPermissions.includes(forbidden)) errors.push(`manifest: the ${forbidden} permission is not allowed`);
    }
  } else {
    errors.push("manifest: manifest.json is missing or unreadable");
  }
  if (packageJson) {
    if (packageJson.version !== listing.version) {
      errors.push(`listing: version ${listing.version} != package.json version ${packageJson.version}`);
    }
  } else {
    errors.push("package: package.json is missing or unreadable");
  }

  for (const [key, expected] of Object.entries(EXPECTED_URLS)) {
    const value = listing.urls?.[key];
    if (value !== expected) errors.push(`listing: urls.${key} must be ${expected}`);
  }
  if ((listing.urls?.privacy ?? "").length > limit.chrome.privacyUrl) {
    errors.push(`listing: privacy URL is longer than ${limit.chrome.privacyUrl}`);
  }
  if (!listing.license?.name) errors.push("listing: license.name is empty");

  checkLength(errors, "single purpose", listing.singlePurpose, limit.chrome.singlePurpose);
  checkLength(errors, "remote-code answer", listing.remoteCode, limit.chrome.remoteCodeJustification);
  if (!/^no\b/i.test(String(listing.remoteCode ?? ""))) {
    errors.push('listing: remoteCode must start with "No" for this package');
  }

  const permissions = listing.permissions ?? [];
  const permissionsByName = new Map();
  for (const entry of permissions) {
    if (!entry || typeof entry.permission !== "string") {
      errors.push("listing: permissions entries need a permission name");
      continue;
    }
    permissionsByName.set(entry.permission, entry);
    if (!Array.isArray(entry.appliesTo) || entry.appliesTo.length === 0) {
      errors.push(`listing: permission ${entry.permission} has no stores`);
    } else {
      for (const store of entry.appliesTo) {
        if (!STORE_NAMES.includes(store)) errors.push(`listing: permission ${entry.permission} names unknown store ${store}`);
      }
    }
    checkLength(errors, `justification for ${entry.permission}`, entry.justification, limit.chrome.justification);
  }
  for (const permission of ["activeTab", "scripting", "storage"]) {
    const entry = permissionsByName.get(permission);
    if (!entry) errors.push(`listing: missing justification for ${permission}`);
    else if (!["chrome", "edge", "firefox"].every((store) => entry.appliesTo.includes(store))) {
      errors.push(`listing: ${permission} must apply to every store`);
    }
  }
  const sidePanel = permissionsByName.get("sidePanel");
  if (!sidePanel) errors.push("listing: missing justification for sidePanel");
  else {
    if (!sidePanel.appliesTo.includes("chrome") || !sidePanel.appliesTo.includes("edge")) {
      errors.push("listing: sidePanel must apply to Chrome and Edge");
    }
    if (sidePanel.appliesTo.includes("firefox")) {
      errors.push("listing: sidePanel must not apply to the Firefox build");
    }
  }
  for (const entry of permissions) {
    if (!["activeTab", "scripting", "storage", "sidePanel"].includes(entry.permission)) {
      errors.push(`listing: unexpected permission ${entry.permission}`);
    }
  }

  const disclosures = listing.dataDisclosures ?? [];
  if (disclosures.length === 0) errors.push("listing: no data disclosures");
  for (const category of CHROME_DATA_CATEGORIES) {
    const entry = disclosures.find((item) => item.category === category);
    if (!entry) errors.push(`listing: data disclosure "${category}" is missing`);
    else if (entry.transmitted !== false) {
      errors.push(`listing: "${category}" must be transmitted: false for a data-collection-none listing`);
    }
  }
  for (const entry of disclosures) {
    if (typeof entry.transmitted !== "boolean") {
      errors.push(`listing: data disclosure "${entry.category}" has no boolean transmitted value`);
    }
    if (typeof entry.details !== "string" || entry.details.trim() === "") {
      errors.push(`listing: data disclosure "${entry.category}" has no details`);
    }
  }

  const keywords = listing.keywords ?? [];
  if (keywords.length > limit.edge.searchTerms.maxTerms) {
    errors.push(`listing: ${keywords.length} search terms; maximum is ${limit.edge.searchTerms.maxTerms}`);
  }
  for (const term of keywords) {
    if (typeof term !== "string" || term.length === 0 || term.length > limit.edge.searchTerms.maxCharacters) {
      errors.push(`listing: search term "${term}" must be 1..${limit.edge.searchTerms.maxCharacters} characters`);
    }
  }
  const words = keywords.join(" ").trim().split(/\s+/).filter(Boolean);
  if (words.length > limit.edge.searchTerms.maxWords) {
    errors.push(`listing: ${words.length} search-term words; maximum is ${limit.edge.searchTerms.maxWords}`);
  }

  if (!Array.isArray(listing.reviewSteps) || listing.reviewSteps.length === 0) {
    errors.push("listing: reviewer instructions are empty");
  }

  for (const store of STORE_NAMES) {
    const copy = listing.stores?.[store];
    if (!copy) {
      errors.push(`listing: missing stores.${store}`);
      continue;
    }
    const nameLimit = limit[store].name;
    if (!copy.name || copy.name.length > nameLimit) {
      errors.push(`listing: stores.${store}.name must be 1..${nameLimit} characters`);
    }
    if (copy.name !== listing.name || copy.name !== PRODUCT_NAME) {
      errors.push(`listing: stores.${store}.name must match "${PRODUCT_NAME}"`);
    }
    if (!copy.language) errors.push(`listing: stores.${store}.language is empty`);
    if (store === "firefox") {
      const slugs = copy.amoCategories ?? [];
      if (!slugs.includes("web-development")) {
        errors.push('listing: firefox.amoCategories must include "web-development"');
      }
      if (copy.category !== "Web Development") {
        errors.push('listing: stores.firefox.category must be "Web Development"');
      }
    } else {
      const categories = limit[store].categories;
      if (!categories.includes(copy.category)) {
        errors.push(`listing: stores.${store}.category "${copy.category}" is not one of ${categories.join(", ")}`);
      }
    }
    if (typeof copy.shortDescription !== "string" || copy.shortDescription.trim() === "") {
      errors.push(`listing: stores.${store}.shortDescription is empty`);
    } else if (manifest && copy.shortDescription !== manifest.description) {
      errors.push(`listing: stores.${store}.shortDescription must equal the manifest description`);
    }
    if (store !== "firefox") {
      checkLength(errors, `${store} short description`, copy.shortDescription, limit[store].shortDescription);
    }
  }

  const chrome = listing.stores?.chrome;
  if (chrome) {
    checkLength(errors, "chrome description", chrome.description, limit.chrome.description.max);
    const instructions = chrome.testInstructions;
    if (!instructions || typeof instructions.additional !== "string") {
      errors.push("listing: chrome test instructions are missing");
    } else {
      for (const field of ["username", "password", "additional"]) {
        const value = instructions[field] ?? "";
        if (value.length > limit.chrome.testInstructions[field]) {
          errors.push(`listing: chrome test ${field} is longer than ${limit.chrome.testInstructions[field]}`);
        }
      }
    }
    if (!Array.isArray(chrome.reviewerNotes) || chrome.reviewerNotes.length === 0) {
      errors.push("listing: chrome reviewer notes are empty");
    }
  }

  const edge = listing.stores?.edge;
  if (edge) {
    const { min, max } = limit.edge.description;
    if (typeof edge.description !== "string" || edge.description.length < min || edge.description.length > max) {
      errors.push(`listing: edge description is ${edge.description?.length ?? 0}, must be ${min}..${max}`);
    }
    if (URL_PATTERN.test(edge.description)) {
      errors.push("listing: edge description contains a URL or domain; Partner Center has refused submissions over them");
    }
    if (URL_PATTERN.test(edge.shortDescription)) {
      errors.push("listing: edge short description contains a URL or domain");
    }
    const notes = (edge.reviewerNotes ?? []).join("\n").length;
    if (notes > limit.edge.reviewerNotes) {
      errors.push(`listing: edge certification notes are ${notes}/${limit.edge.reviewerNotes} characters`);
    }
    if (!Array.isArray(edge.reviewerNotes) || edge.reviewerNotes.length === 0) {
      errors.push("listing: edge reviewer notes are empty");
    }
  }

  const firefox = listing.stores?.firefox;
  if (firefox) {
    checkLength(errors, "firefox summary", firefox.shortDescription, limit.firefox.summary);
    checkLength(errors, "firefox description", firefox.description, limit.firefox.description.max);
    if (URL_PATTERN.test(firefox.shortDescription)) {
      errors.push("listing: firefox summary contains a URL or domain; AMO strips URLs from a summary");
    }
    const declared = firefox.dataCollection?.required ?? [];
    if (JSON.stringify(declared) !== JSON.stringify(["none"])) {
      errors.push('listing: firefox data collection must be exactly ["none"]');
    }
    for (const category of declared) {
      if (!limit.firefox.dataCollectionCategories.includes(category)) {
        errors.push(`listing: unknown AMO data collection category "${category}"`);
      }
    }
    if (!Array.isArray(firefox.reviewerNotes) || firefox.reviewerNotes.length === 0) {
      errors.push("listing: firefox reviewer notes are empty");
    }
    const notesLength = (firefox.reviewerNotes ?? []).join("\n").length;
    if (notesLength > limit.firefox.reviewerNotes) {
      errors.push(`listing: firefox reviewer notes are ${notesLength}/${limit.firefox.reviewerNotes} characters`);
    }
    if (!firefox.license) errors.push("listing: firefox license is empty");
    const categories = firefox.amoCategories ?? [];
    if (categories.length < 1 || categories.length > 2) {
      errors.push("listing: firefox.amoCategories must contain 1..2 category slugs");
    }
    for (const category of categories) {
      if (!limit.firefox.categories.includes(category)) {
        errors.push(`listing: unknown AMO category "${category}"`);
      }
    }
    if (firefox.geckoId !== GECKO_ID) errors.push(`listing: firefox.geckoId must be ${GECKO_ID}`);
    if (firefox.slug && firefox.slug.length > limit.firefox.slug) {
      errors.push(`listing: firefox slug is longer than ${limit.firefox.slug} characters`);
    }
    if (!/^[\p{L}\p{N}_~-]+$/u.test(firefox.slug ?? "") || /^\p{N}+$/u.test(firefox.slug ?? "")) {
      errors.push("listing: firefox slug must use letters, numbers, -, _ or ~ and cannot be all numeric");
    }
  }

  // The descriptions name minimum browser versions; they must be the shipped ones.
  const major = (version) => String(version).split(".")[0];
  const names = (copy, phrase) => typeof copy?.description === "string" && copy.description.includes(phrase);
  if (manifest?.minimum_chrome_version) {
    const minimum = major(manifest.minimum_chrome_version);
    if (chrome && !names(chrome, `Chrome ${minimum} or later`)) {
      errors.push(`listing: chrome description must name "Chrome ${minimum} or later" (manifest minimum_chrome_version)`);
    }
    if (edge && !names(edge, `Edge ${minimum} or later`)) {
      errors.push(`listing: edge description must name "Edge ${minimum} or later" (manifest minimum_chrome_version)`);
    }
  }
  if (firefox) {
    for (const phrase of [
      `Firefox ${major(FIREFOX_MIN_VERSION)} or later`,
      `Firefox for Android ${major(FIREFOX_ANDROID_MIN_VERSION)} or later`,
    ]) {
      if (!names(firefox, phrase)) errors.push(`listing: firefox description must name "${phrase}" (Firefox manifest minimum)`);
    }
  }

  validateMedia(listing, errors);
  return { errors, warnings };
}

/** Checks every declared image against the dimensions and flags its stores accept. */
function validateMedia(listing, errors) {
  const media = listing.media;
  if (!Array.isArray(media) || media.length === 0) {
    errors.push("listing: media is empty");
    return;
  }
  const roles = new Set();
  const files = new Set();
  const kinds = ["screenshot", "icon", "logo", "promo"];
  for (const item of media) {
    if (!kinds.includes(item?.kind)) {
      errors.push(`listing: media ${item?.role ?? "(no role)"} has unknown kind ${item?.kind}`);
      continue;
    }
    if (!item.role || roles.has(item.role)) errors.push(`listing: media role ${item.role} is missing or duplicated`);
    roles.add(item.role);
    if (!item.file || files.has(item.file)) errors.push(`listing: media file ${item.file} is missing or duplicated`);
    files.add(item.file);
    if (!Number.isInteger(item.width) || !Number.isInteger(item.height) || item.width <= 0 || item.height <= 0) {
      errors.push(`listing: media ${item.role} needs integer pixel dimensions`);
    }
    if (!Array.isArray(item.stores) || item.stores.length === 0) {
      errors.push(`listing: media ${item.role} must name at least one store`);
    } else {
      for (const store of item.stores) {
        if (!STORE_NAMES.includes(store)) errors.push(`listing: media ${item.role} names unknown store ${store}`);
      }
    }
    if (!Array.isArray(item.requiredFor)) {
      errors.push(`listing: media ${item.role} needs a requiredFor array`);
    } else {
      for (const store of item.requiredFor) {
        if (!item.stores?.includes(store)) {
          errors.push(`listing: media ${item.role} is required for a store it does not apply to: ${store}`);
        }
      }
    }
    if (typeof item.file === "string") {
      const expectedDir = item.kind === "screenshot" ? "store/screenshots/" : item.kind === "promo" || item.kind === "logo" ? "store/promo/" : "icons/";
      if (path.isAbsolute(item.file) || item.file.includes("..") || !item.file.startsWith(expectedDir) || !item.file.endsWith(".png")) {
        errors.push(`listing: media ${item.role} must be a PNG under ${expectedDir}`);
      }
    }
  }

  const screenshots = media.filter((item) => item.kind === "screenshot");
  for (const role of ["screenshot-font", "screenshot-pixel"]) {
    const shot = screenshots.find((item) => item.role === role);
    if (!shot) errors.push(`listing: the ${role} screenshot is missing`);
    else if (shot.width !== 1280 || shot.height !== 800) {
      errors.push(`listing: ${role} must be 1280x800 (is ${shot.width}x${shot.height})`);
    }
  }
  if (screenshots.length < 2) errors.push("listing: at least two screenshots are declared");

  for (const store of STORE_NAMES) {
    const rule = STORE_LIMITS[store];
    const images = media.filter((item) => item.stores?.includes(store));
    const shots = images.filter((item) => item.kind === "screenshot");
    if (rule.screenshots.max !== null && shots.length > rule.screenshots.max) {
      errors.push(`listing: ${store} accepts at most ${rule.screenshots.max} screenshots (have ${shots.length})`);
    }
    const requiredShots = shots.filter((item) => item.requiredFor?.includes(store));
    if (requiredShots.length < rule.screenshots.minRequired) {
      errors.push(`listing: ${store} needs at least ${rule.screenshots.minRequired} required screenshot(s)`);
    }
    for (const shot of shots) {
      const allowed = rule.screenshots.sizes.some(([width, height]) => shot.width === width && shot.height === height);
      if (!allowed) {
        errors.push(`listing: ${store} does not accept a ${shot.width}x${shot.height} screenshot (${shot.file})`);
      }
    }

    const iconRule = rule.icon;
    if (iconRule) {
      const icons = images.filter((item) => item.kind === "icon");
      for (const icon of icons) {
        if (icon.width !== iconRule.width || icon.height !== iconRule.height) {
          errors.push(`listing: ${store} icon must be ${iconRule.width}x${iconRule.height} (${icon.file} is ${icon.width}x${icon.height})`);
        }
      }
      if (iconRule.required && !icons.some((item) => item.requiredFor?.includes(store))) {
        errors.push(`listing: ${store} needs a required ${iconRule.width}x${iconRule.height} icon`);
      }
    }

    const logoRule = rule.logo;
    if (logoRule) {
      const logos = images.filter((item) => item.kind === "logo");
      if (!logos.some((item) => item.requiredFor?.includes(store))) {
        errors.push(`listing: ${store} needs a required logo`);
      }
      for (const logo of logos) {
        if (logo.width !== logoRule.width || logo.height !== logoRule.height) {
          errors.push(`listing: ${store} logo must be ${logoRule.width}x${logoRule.height} (${logo.file} is ${logo.width}x${logo.height})`);
        }
      }
    }

    for (const promo of images.filter((item) => item.kind === "promo")) {
      const promoRule = rule.promo?.[promo.role];
      if (!promoRule) {
        errors.push(`listing: ${store} has no promo role ${promo.role}`);
        continue;
      }
      if (promo.width !== promoRule.width || promo.height !== promoRule.height) {
        errors.push(`listing: ${store} ${promo.role} must be ${promoRule.width}x${promoRule.height} (${promo.file} is ${promo.width}x${promo.height})`);
      }
      if (promoRule.required && !promo.requiredFor?.includes(store)) {
        errors.push(`listing: ${store} ${promo.role} is required by the store`);
      }
    }
  }
}

/** The images one store takes, in upload order, with the exact bundle filename. */
export function storeImages(listing, store) {
  if (!STORE_NAMES.includes(store)) throw new RangeError(`unknown store: ${store}`);
  const order = { icon: 0, logo: 0, screenshot: 1, promo: 2 };
  return (listing.media ?? [])
    .filter((item) => item.stores.includes(store))
    .slice()
    .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
    .map((item) => ({
      role: item.role,
      kind: item.kind,
      source: item.file,
      name: path.basename(item.file),
      target: `images/${path.basename(item.file)}`,
      width: item.width,
      height: item.height,
      required: (item.requiredFor ?? []).includes(store),
      caption: item.caption ?? "",
    }));
}

/**
 * Everything a store's listing form asks for, as one JSON object. The packager
 * writes this next to the zip; the validator compares its fields and images.
 *
 * @param {object} listing
 * @param {"chrome"|"edge"|"firefox"} store
 */
export function bundleListing(listing, store) {
  if (!STORE_NAMES.includes(store)) throw new RangeError(`unknown store: ${store}`);
  const copy = listing.stores[store];
  const images = storeImages(listing, store);
  const permissionEntries = (listing.permissions ?? []).filter((entry) => entry.appliesTo.includes(store));
  const permissions = permissionEntries.map(({ permission, type, justification }) => ({
    permission,
    type,
    justification,
  }));
  const fields = {
    name: copy.name,
    shortDescription: copy.shortDescription,
    description: copy.description,
    category: copy.category,
    language: copy.language,
    languageCode: listing.languageCode,
    homepageUrl: EXPECTED_URLS.homepage,
    supportUrl: EXPECTED_URLS.support,
    privacyPolicyUrl: EXPECTED_URLS.privacy,
    singlePurpose: listing.singlePurpose,
    remoteCode: listing.remoteCode,
    permissions,
    dataDisclosures: listing.dataDisclosures,
    privacyStatements: listing.privacyStatements,
    privacy: {
      singlePurpose: listing.singlePurpose,
      remoteCode: listing.remoteCode,
      privacyPolicyUrl: EXPECTED_URLS.privacy,
      dataDisclosures: listing.dataDisclosures,
      certifications: listing.privacyStatements,
      dataCollection: copy.dataCollection ?? { required: ["none"] },
    },
    reviewerInstructions: listing.reviewSteps,
    reviewerNotes: copy.reviewerNotes,
    searchTerms: listing.keywords,
    images,
  };

  if (store === "chrome") {
    fields.privacyPractices = {
      singlePurpose: listing.singlePurpose,
      remoteCode: "No, the extension does not use remote code.",
      dataUsage: listing.dataDisclosures,
      certifications: listing.privacyStatements,
    };
    fields.testInstructions = copy.testInstructions;
    fields.readOnlyFromManifest = ["name", "shortDescription"];
    fields.storeIcon = images.find((image) => image.role === "store-icon") ?? null;
  }
  if (store === "edge") {
    fields.descriptionIsUrlFree = true;
    fields.logo = images.find((image) => image.role === "edge-logo") ?? null;
    fields.smallPromo = images.find((image) => image.role === "small-promo-tile") ?? null;
    fields.largePromo = images.find((image) => image.role === "marquee") ?? null;
    fields.notesForCertification = copy.reviewerNotes;
    fields.readOnlyFromManifest = ["name", "shortDescription"];
  }
  if (store === "firefox") {
    // AMO's create API groups category slugs by application; the metadata file
    // the packager writes is this object, not a bare array.
    fields.categories = {
      firefox: copy.amoCategories,
      android: copy.amoCategories,
    };
    fields.amoMetadata = {
      name: { "en-US": copy.name },
      summary: { "en-US": copy.shortDescription },
      slug: copy.slug,
      categories: fields.categories,
      version: { license: listing.license.name },
    };
    fields.summary = copy.shortDescription;
    fields.slug = copy.slug;
    fields.geckoId = copy.geckoId;
    fields.license = copy.license;
    fields.dataCollection = copy.dataCollection;
    fields.sourceCodeSubmission = {
      required: false,
      reason:
        "The shipped JavaScript is readable, unbundled ES modules; no minifier, bundler, template engine or transpiler produces the package, so AMO does not need a source archive.",
    };
    fields.signing =
      "Upload the zip in the AMO developer hub, or run web-ext sign --channel=listed; AMO returns the signed XPI.";
  }

  return {
    store,
    storeLabel: STORE_LABELS[store],
    generator: "tools/store-listing.mjs",
    version: listing.version,
    package: `${store}.zip`,
    fields,
    images,
  };
}

function mediaRequirement(image) {
  return image.required ? "required" : "optional";
}

/** Per-store first-upload and submission steps, rendered into CHECKLIST.md. */
export function checklistLines(listing, store) {
  if (!STORE_NAMES.includes(store)) throw new RangeError(`unknown store: ${store}`);
  const copy = listing.stores[store];
  const images = storeImages(listing, store);
  const mediaLines = images.map(
    (image) =>
      `- [ ] \`${image.target}\` — ${image.width}x${image.height}, ${mediaRequirement(image)} (${image.role})${image.caption ? `: ${image.caption}` : ""}`,
  );
  const base = [
    `# ${STORE_LABELS[store]} submission checklist — rosebutton ${listing.version}`,
    "",
    `Generated from \`store/listing.json\` by \`tools/store-listing.mjs\` on ${listing.updated}.`,
    "",
    "## Files in this bundle",
    "",
    `- \`${store}.zip\` — the package to upload (version ${listing.version}).`,
    "- `listing.json` — every form field for this store, ready to copy.",
    "- `images/` — only the artwork this store accepts, at the exact declared pixel sizes.",
    ...(store === "firefox" ? ["- `amo-metadata.json` — name, summary, categories (Firefox and Android) and license for `web-ext sign`."] : []),
    "- `CHECKLIST.md` — this file.",
    "",
    "## Reviewer steps (about one minute, no account)",
    "",
    ...(listing.reviewSteps ?? []).map((step, index) => `${index + 1}. ${step}`),
    "",
    "## Before you submit",
    "",
    `- [ ] \`node tools/store-listing.mjs --check\` is green and the version is ${listing.version} in the manifest, package.json and listing.`,
    "- [ ] The privacy policy URL is public and resolves.",
    "- [ ] The screenshots show the current UI and contain no credentials.",
    "- [ ] No file from another store is uploaded from this bundle.",
    "",
    "## Images",
    "",
    ...mediaLines,
    "",
  ];
  const steps = {
    chrome: [
      "## Chrome Web Store — first upload",
      "",
      "1. Open the Chrome Web Store Developer Dashboard and click **Add new item**.",
      `2. Upload \`${store}.zip\` and wait for the package to validate. The manifest name, short description and version ${listing.version} are read from the package and cannot be edited here.`,
      "3. **Store listing**: paste the detailed description, set the category to **Developer Tools**, and select English.",
      "4. **Graphic assets**: upload `images/icon128.png` as the store icon, then the screenshots. The small promo tile and marquee are optional; upload them when they exist.",
      "5. **Privacy practices**: paste the single purpose, each permission justification, remote code = No, the data-usage answers (nothing collected or transmitted) and the privacy policy URL.",
      "6. **Test instructions**: paste the Chrome test instructions from `listing.json`; there is no test account.",
      "7. **Distribution**: choose the markets, then **Submit for review**.",
      "",
      `Description: ${copy.description.length} characters. Summary: ${copy.shortDescription.length}/132 (from the manifest). Screenshots: ${images.filter((image) => image.kind === "screenshot").length}/5.`,
    ],
    edge: [
      "## Microsoft Edge Add-ons — first upload",
      "",
      "1. Open Partner Center → Microsoft Edge → **Create new extension**.",
      `2. Upload \`${store}.zip\` and wait for version ${listing.version} to pass validation.`,
      "3. **Availability**: choose Public or Hidden and the markets.",
      "4. **Properties**: category **Developer Tools**; set the website and support URLs from `listing.json`. Do not add links to the description.",
      "5. **Privacy**: single purpose, each permission justification, remote code = No, data usage none, privacy policy URL.",
      "6. **Store listings → English**: paste the description, upload the required 300x300 logo, then the screenshots, the optional 440x280 small tile and the optional 1400x560 large tile. Search terms come from `listing.json`.",
      "7. **Submit your extension**: paste the notes for certification. No test account is needed.",
      "8. Publish after certification.",
      "",
      `Description: ${copy.description.length} characters (250–10,000, contains no URL). Summary: ${copy.shortDescription.length}/132 (from the manifest).`,
    ],
    firefox: [
      "## Firefox AMO — first upload",
      "",
      "1. Open the AMO Developer Hub, click **Submit a New Add-on** (**Submit Your First Add-on** on a new account) and choose **On this site**.",
      `2. Upload \`${store}.zip\`; AMO validates the manifest, the gecko id \`${copy.geckoId}\` and \`data_collection_permissions.required = ["none"]\`. Keep both Firefox and Firefox for Android selected as compatible applications.`,
      "3. **Source code**: answer No; the package is readable, unbundled ES modules.",
      "4. **Describe Add-on**: paste the summary and description, choose **Web Development** for Firefox and for Firefox for Android, set the support and homepage URLs, and select the MIT license.",
      "5. **Notes for Reviewers**: paste the notes from `listing.json`; no account, key or network access is needed.",
      "6. Click **Submit Version**. The data-collection declaration comes from the manifest and stays `none`; there is no separate form.",
      "7. Afterwards, on the add-on's listing pages, upload the listing icon and the screenshots when they exist; AMO uses the manifest icons otherwise. 1280x800 is the recommended size.",
      "8. Instead of steps 1–6, `web-ext sign --channel=listed --amo-metadata=amo-metadata.json` creates the listing and submits the version from `dist/firefox/`; `node tools/publish.mjs --store firefox --no-dry-run` runs it.",
      "",
      `Summary: ${copy.shortDescription.length}/250. Description: ${copy.description.length} characters.`,
    ],
  }[store];
  return [...base, ...steps, ""].join("\n");
}

function mediaCell(item, store) {
  if (!item.stores.includes(store)) return "—";
  return item.requiredFor.includes(store) ? "required" : "optional";
}

/** Renders store/listing.md from listing.json. */
export function renderListingMarkdown(listing) {
  const lengths = textLengths(listing);
  const mediaRows = (listing.media ?? [])
    .map(
      (item) =>
        `| ${item.role} | \`${item.file}\` | ${item.width} × ${item.height} | ${item.caption ?? ""} | ${STORE_NAMES.map((store) => mediaCell(item, store)).join(" | ")} |`,
    )
    .join("\n");
  const permissionRows = (listing.permissions ?? [])
    .map((entry) => `| \`${entry.permission}\` | ${entry.type} | ${entry.appliesTo.join(", ")} | ${entry.justification} |`)
    .join("\n");
  const disclosureRows = (listing.dataDisclosures ?? [])
    .map((entry) => `| ${entry.category} | ${entry.transmitted ? "Yes" : "No"} | ${entry.details} |`)
    .join("\n");

  return `# Store submission kit — rosebutton

Version ${listing.version} · Last updated ${listing.updated} · Generated from \`store/listing.json\`.

Edit \`store/listing.json\` and run \`node tools/store-listing.mjs --write\` to regenerate this file. \`node tools/store-listing.mjs --check\` fails when the two drift apart. Limits and their official sources are in [\`store/REQUIREMENTS.md\`](REQUIREMENTS.md).

This file holds the listing copy and review answers for the Chrome Web Store, Microsoft Edge Add-ons and Firefox AMO. Per-store ready-to-paste bundles are written by the packager to \`dist/submission/{chrome,edge,firefox}/\`: the package zip, a \`listing.json\` with every form field, the images that store accepts, and a \`CHECKLIST.md\`.

## Listing name

\`${listing.name}\` — ${lengths.name} characters. The em dash and the ampersand are part of the product name and are the same on every store; no store restricts either character. Limit: 75 in the Chromium manifest, 45 on the Edge Add-ons store and 45 on AMO.

## Summary / short description

Chrome and Edge read the short description from the package manifest \`description\` field; the Firefox build uses the same text in the browser UI, and AMO shows it as the summary. All three must equal the manifest description exactly.

> ${listing.stores.chrome.shortDescription}

${lengths.chromeShort} characters. Chrome and Edge limit: 132. AMO summary limit: 250.

## Full description (Chrome Web Store)

Plain text, no HTML. Paste as-is. ${lengths.chromeDescription} characters.

\`\`\`text
${listing.stores.chrome.description}
\`\`\`

## Full description (Microsoft Edge Add-ons)

Partner Center requires 250–10,000 characters. It also checks every URL it finds in this field and has refused submissions over them, so this version (${lengths.edgeDescription} characters) contains no URL or domain.

\`\`\`text
${listing.stores.edge.description}
\`\`\`

## Full description (Firefox AMO)

Plain text; AMO renders its Markdown subset. ${lengths.firefoxDescription} characters.

\`\`\`text
${listing.stores.firefox.description}
\`\`\`

## Category and language

| Store | Category | Language |
| --- | --- | --- |
| Chrome Web Store | ${listing.stores.chrome.category} | ${listing.stores.chrome.language} |
| Microsoft Edge Add-ons | ${listing.stores.edge.category} | ${listing.stores.edge.language} |
| Firefox AMO | ${listing.stores.firefox.category} (\`${(listing.stores.firefox.amoCategories ?? []).join("`, `")}\`) | ${listing.stores.firefox.language} |

## Single purpose statement

${listing.singlePurpose}

## Permission justifications

| Permission | Type | Stores | Justification |
| --- | --- | --- | --- |
${permissionRows}

${(listing.permissionNotes ?? []).map((note) => `- ${note}`).join("\n")}

## Remote code

${listing.remoteCode}

## Data collection

This extension collects and transmits no data. Every disclosure below is **No**; AMO receives the manifest declaration \`required: ["none"]\`.

| Data category | Collected or transmitted? | Details |
| --- | --- | --- |
${disclosureRows}

Statements for the forms:

${(listing.privacyStatements ?? []).map((statement) => `- ${statement}`).join("\n")}

## URLs

| Field | Value |
| --- | --- |
| Homepage | \`${listing.urls.homepage}\` |
| Support / issues | \`${listing.urls.support}\` |
| Privacy policy | \`${listing.urls.privacy}\` |
| Repository | \`${listing.urls.repository}\` |
| License | \`${listing.urls.license}\` |

## Images

The screenshots and promotional tiles are regenerated from real extension captures with \`npm run screenshots\`, into \`store/screenshots/\` and \`store/promo/\`. The packager copies only the files a store takes into its \`images/\` directory, under the exact filenames below. Missing files are reported separately as \`[missing-media]\`.

| Role | Source | Pixels | Caption | Chrome | Edge | AMO |
| --- | --- | --- | --- | --- | --- | --- |
${mediaRows}

The two screenshots are the font report and the pixel report at 1280×800. Chrome requires at least one screenshot and the 128×128 store icon; Edge requires the 300×300 logo; the small tile and marquee are optional on both stores. AMO uses the manifest icons unless a listing icon is uploaded. No file from another store is copied into a bundle.

## Reviewer steps (about one minute, no account)

${(listing.reviewSteps ?? []).map((step, index) => `${index + 1}. ${step}`).join("\n")}

## Version

| Field | Value |
| --- | --- |
| Version | ${listing.version} |
| Last updated | ${listing.updated} |
| Firefox gecko id | \`${listing.stores.firefox.geckoId}\` |
| Package limit | Chrome 2 GB · Edge has no documented byte limit · AMO 200 MB |

## Submission checklist

- [ ] \`node tools/store-listing.mjs --check\` is green.
- [ ] \`node tools/validate-packages.mjs\` passes, including \`web-ext lint\`, the listing limits and the \`[missing-media]\` report.
- [ ] \`PRIVACY.md\` and the repository are public, and the privacy policy URL resolves.
- [ ] Chrome Web Store: name, manifest summary, detailed description, category Developer Tools, language, 128×128 icon, at least one 1280×800 screenshot, optional tiles, privacy practices, permission justifications, remote code = No, data collection none.
- [ ] Microsoft Edge Add-ons: URL-free description, category Developer Tools, required 300×300 logo, screenshots, optional tiles, search terms, privacy page, notes for certification.
- [ ] Firefox AMO: summary, description, category Web Development, MIT license, screenshots, reviewer notes, data collection \`none\`, gecko id \`${listing.stores.firefox.geckoId}\`.
- [ ] Version ${listing.version} is higher than every version already uploaded.
`;
}

/** Renders the markdown and compares it with the committed copy at `root`. */
export function listingMarkdownState(options = {}) {
  const root = repositoryRoot({ root: options.root });
  const listing = options.listing ?? loadListing(defaultListingPath(root));
  const file = path.join(root, MARKDOWN_RELATIVE);
  const rendered = renderListingMarkdown(listing);
  const current = existsSync(file) ? readFileSync(file, "utf8") : null;
  return { rendered, current, inSync: current === rendered };
}

function parseArgs(argv) {
  const parsed = { root: undefined, write: false, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--write") parsed.write = true;
    else if (argument === "--check") parsed.check = true;
    else if (argument === "--root") {
      const value = argv[index + 1];
      if (!value) throw new Error("--root needs a path");
      parsed.root = value;
      index += 1;
    } else if (argument.startsWith("--root=")) {
      parsed.root = argument.slice("--root=".length);
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return parsed;
}

/** CLI: --write regenerates listing.md; --check fails when it drifted. */
function main(argv) {
  const options = parseArgs(argv);
  const root = repositoryRoot({ root: options.root });
  const listing = loadListing(defaultListingPath(root));
  const { errors, warnings } = validateListing(listing, { root });
  for (const warning of warnings) console.warn(`warning: ${warning}`);
  if (errors.length > 0) {
    for (const error of errors) console.error(`error: ${error}`);
    process.exitCode = 1;
    return;
  }
  const state = listingMarkdownState({ root, listing });
  if (options.write) {
    writeFileSync(path.join(root, MARKDOWN_RELATIVE), state.rendered);
    console.log(`wrote ${path.relative(root, path.join(root, MARKDOWN_RELATIVE))} (${state.rendered.length} bytes)`);
    return;
  }
  if (options.check) {
    if (!state.inSync) {
      console.error("store/listing.md is stale; run `node tools/store-listing.mjs --write` and commit the result");
      process.exitCode = 1;
      return;
    }
    console.log("store/listing.md matches store/listing.json");
    return;
  }
  console.log(JSON.stringify({ lengths: textLengths(listing), errors, warnings }, null, 2));
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`store listing failed: ${error.message}`);
    process.exitCode = 1;
  }
}
