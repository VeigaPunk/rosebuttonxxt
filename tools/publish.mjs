// Publishes the built packages to the three stores, or prints exactly what it
// would send. Dependency-free: global fetch and Node's child_process.
//
//   node tools/publish.mjs --store all                    # dry run (default)
//   node tools/publish.mjs --store chrome --no-dry-run    # real upload
//   node tools/publish.mjs --store edge --notes "..." --no-dry-run
//   node tools/publish.mjs --root /path/to/checkout --dist /path/to/dist
//
// Dry run prints every request with every credential redacted. Live mode reads
// the credentials from the environment and refuses to start when one is
// missing. The APIs and their current documentation (checked 2026-12-13):
//
//   Chrome Web Store API v2
//     https://developer.chrome.com/docs/webstore/using-api
//     https://developer.chrome.com/docs/webstore/api/reference/rest
//     v1 "will only be supported until 15th October 2026"
//     (https://developer.chrome.com/docs/webstore/api/v1).
//     "The API can not create new items. Upload the first version of your
//     extension in the Developer Dashboard and fill out the Store listing and
//     Privacy tabs." The item's 32-character ID is then used here.
//   Microsoft Edge Add-ons API v1.1
//     https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api
//     https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/addons-api-reference
//     "There aren't REST API endpoints for: Creating a new product." The first
//     submission is made in Partner Center, which shows the product ID (a GUID).
//     The reference takes the certification notes as a plain-text body; the
//     guide shows a JSON body. Plain text is sent first, JSON once on HTTP 400/415.
//   Firefox AMO via `web-ext sign --channel=listed`
//     https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign
//     It "creates a listing for your extension on AMO if --channel is set to
//     listed and the extension isn't listed" (web-ext 8 and later), and
//     `--amo-metadata` "is required for the first version of an extension
//     listed on AMO" (categories, summary and the version license). There is no
//     separate upload for Firefox for Android: the same signed listed version
//     serves both apps, and AMO lists it for Android only when the uploaded
//     manifest declares `browser_specific_settings.gecko_android`
//     (https://extensionworkshop.com/documentation/publish/version-compatibility/).

import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { repositoryRoot } from "./repo-root.mjs";

export const STORE_NAMES = ["chrome", "edge", "firefox"];

export const STORE_LABELS = {
  chrome: "Chrome Web Store",
  edge: "Microsoft Edge Add-ons",
  firefox: "Firefox AMO",
};

/** Product name used in headings and default certification notes. */
export const PRODUCT_NAME = "rosebutton — fonts & colors";

/** AMO slug for this project, also written into the first-listing metadata. */
export const AMO_SLUG = "rosebutton-fonts-colors";

/** The item does not exist at the store (or the configured ID is not ours). */
export class ItemNotFoundError extends Error {
  constructor(store, detail, guidance) {
    super(`${store}: ${detail}\n${guidance.lines.map((line) => `  ${line}`).join("\n")}`);
    this.name = "ItemNotFoundError";
    this.store = store;
    this.guidance = guidance;
  }
}

export const CHROME_DASHBOARD_URL = "https://chrome.google.com/webstore/devconsole";
export const EDGE_PARTNER_CENTER_URL =
  "https://partner.microsoft.com/dashboard/microsoftedge/public/login?ref=dd";
export const CHROME_API_DOC = "https://developer.chrome.com/docs/webstore/using-api";
export const EDGE_API_DOC =
  "https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api";
export const WEB_EXT_SIGN_DOC =
  "https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign";
export const AMO_ANDROID_DOC =
  "https://extensionworkshop.com/documentation/publish/version-compatibility/#android-compatibility";

/** Credentials and identifiers each store's plan needs. No item ID defaults. */
export const REQUIRED_ENV = {
  chrome: [
    { name: "CHROME_CLIENT_ID", secret: true, what: "Google OAuth client ID" },
    { name: "CHROME_CLIENT_SECRET", secret: true, what: "Google OAuth client secret" },
    { name: "CHROME_REFRESH_TOKEN", secret: true, what: "Google OAuth refresh token" },
    { name: "CHROME_PUBLISHER_ID", secret: false, what: "Chrome Web Store publisher ID" },
    {
      name: "CHROME_ITEM_ID",
      secret: false,
      what: "32-character extension item ID from the dashboard's Package tab",
    },
  ],
  edge: [
    { name: "EDGE_CLIENT_ID", secret: true, what: "Partner Center client ID" },
    { name: "EDGE_API_KEY", secret: true, what: "Partner Center API key" },
    {
      name: "EDGE_PRODUCT_ID",
      secret: false,
      what: "Partner Center product ID (GUID) from the extension overview; no default",
    },
  ],
  firefox: [
    { name: "AMO_API_KEY", secret: true, what: "AMO API key / JWT issuer" },
    { name: "AMO_API_SECRET", secret: true, what: "AMO API secret / JWT signing secret" },
  ],
};

const ENV_NAMES = new Set(Object.values(REQUIRED_ENV).flat().map((item) => item.name));
const CAPTURED_VALUES = new Set(["accessToken", "uploadState", "publishState", "operationId"]);
const SECRET_CAPTURES = new Set(["accessToken"]);

/** A live run is missing one or more named environment variables. */
export class MissingEnvironmentError extends Error {
  constructor(store, missing, hint = "") {
    const names = missing.map((item) => item.name).join(", ");
    super(`${store}: missing environment variables: ${names}${hint ? `. ${hint}` : ""}`);
    this.name = "MissingEnvironmentError";
    this.store = store;
    this.missing = missing;
  }
}

/** True when every required value is present (there are no defaults). */
export function missingEnvironment(store, env = process.env) {
  return REQUIRED_ENV[store].filter((item) => !env[item.name]);
}

/**
 * Redacts every known secret, plus anything shaped like a credential in a URL
 * query, form body, header, command line or error message.
 *
 * @param {string} text
 * @param {{ env?: object, values?: object }} [scope]
 * @returns {string}
 */
export function redactText(text, scope = {}) {
  const env = scope.env ?? process.env;
  const values = scope.values ?? {};
  let result = String(text);

  const secretValues = new Set();
  for (const list of Object.values(REQUIRED_ENV)) {
    for (const item of list) {
      if (item.secret && env[item.name]) secretValues.add(String(env[item.name]));
    }
  }
  for (const [name, value] of Object.entries(values)) {
    if (SECRET_CAPTURES.has(name) && value) secretValues.add(String(value));
  }

  const escaped = [];
  for (const value of secretValues) {
    if (!value) continue;
    escaped.push(value);
    escaped.push(encodeURIComponent(value));
    escaped.push(new URLSearchParams({ value }).toString().slice("value=".length));
    escaped.push(JSON.stringify(value).slice(1, -1));
  }
  for (const value of [...new Set(escaped)].sort((left, right) => right.length - left.length)) {
    result = result.split(value).join("<redacted>");
  }

  result = result.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1<redacted>");
  result = result.replace(/(ApiKey\s+)[^\s",;<]+/gi, "$1<redacted>");
  result = result.replace(
    /\b(client_secret|refresh_token|access_token|api[-_]?key|client_id|password|secret)=([^&\s"'<]+)/gi,
    "$1=<redacted>",
  );
  result = result.replace(
    /([?&](?:key|api[-_]?key|token|access_token|client_secret|refresh_token|client_id|sig|signature|code|password)=)[^&\s"'<#]+/gi,
    "$1<redacted>",
  );
  return result;
}

/** Read the store version from the canonical manifest, then package.json. */
export function readVersion(root) {
  for (const name of ["manifest.json", "package.json"]) {
    try {
      const value = JSON.parse(readFileSync(path.join(root, name), "utf8"));
      if (typeof value?.version === "string" && value.version) return value.version;
    } catch {
      // A fixture checkout may not have both files; the other one still counts.
    }
  }
  return "";
}

/** Paths of the submission bundle `npm run release` writes for a store. */
export function submissionBundle({ distDir, store, amoMetadataPath }) {
  const dir = path.join(distDir, "submission", store);
  const bundle = {
    dir,
    zip: path.join(dir, `${store}.zip`),
    listing: path.join(dir, "listing.json"),
    checklist: path.join(dir, "CHECKLIST.md"),
    images: path.join(dir, "images"),
    metadata: null,
  };
  if (store === "firefox") {
    bundle.metadata = amoMetadataPath ? path.resolve(amoMetadataPath) : path.join(dir, "amo-metadata.json");
  }
  return bundle;
}

function chromeFirstSubmission(bundle) {
  return {
    required: true,
    summary: `create the item in the Chrome Web Store Developer Dashboard (${CHROME_DASHBOARD_URL} → Add new item); the API cannot create items`,
    lines: [
      "first submission required: the Chrome Web Store API cannot create new items.",
      `  1. Open ${CHROME_DASHBOARD_URL}, choose the publisher, and click "Add new item".`,
      `  2. Upload ${bundle.zip}.`,
      `  3. Fill the Store listing and Privacy tabs from ${bundle.listing}; follow ${bundle.checklist}; upload the images in ${bundle.images}/.`,
      "  4. Copy the item's 32-character ID from its Package tab into CHROME_ITEM_ID (it exists as soon as the item does), then submit for review.",
      `  official: ${CHROME_API_DOC} ("The API can not create new items").`,
    ],
  };
}

function edgeFirstSubmission(bundle) {
  return {
    required: true,
    summary: `create the product in Partner Center (${EDGE_PARTNER_CENTER_URL}); the Add-ons API has no endpoint to create a product`,
    lines: [
      "first submission required: the Add-ons API has no endpoint to create a product; it can only update an existing product.",
      `  1. Open ${EDGE_PARTNER_CENTER_URL} and click "Create new extension".`,
      `  2. Upload ${bundle.zip}.`,
      `  3. Complete the listing from ${bundle.listing}; follow ${bundle.checklist}; upload the images in ${bundle.images}/.`,
      "  4. Copy the product ID (GUID) from the extension overview into EDGE_PRODUCT_ID, enable the Publish API to create EDGE_CLIENT_ID and EDGE_API_KEY, then submit for review.",
      `  official: ${EDGE_API_DOC} ("There aren't REST API endpoints for: Creating a new product").`,
    ],
  };
}

function validAmoSlug(slug) {
  return /^[\p{L}\p{N}_~-]+$/u.test(slug) && !/^\p{N}+$/u.test(slug);
}

function firefoxGuidance(bundle, { metadataSlug, bundleSlug, sourceDir }) {
  const slug = metadataSlug ?? bundleSlug ?? AMO_SLUG;
  const lines = [
    `first listing: web-ext 8+ creates the AMO listing on the first --channel=listed run from ${bundle.metadata}; no Developer Hub step is required.`,
    `  metadata must provide summary, categories and version.license; effective slug: ${slug}.`,
    `  Android: the one listed file per version serves desktop and Android, because its manifest declares gecko_android (gecko_android.strict_min_version is 142.0). There is no separate Android package or signing step; when uploading firefox.zip by hand instead, keep Firefox for Android selected as a compatible application.`,
    `  bundle: ${bundle.dir}/ (firefox.zip, listing.json, CHECKLIST.md, images/, amo-metadata.json).`,
    `  official: ${WEB_EXT_SIGN_DOC} and ${AMO_ANDROID_DOC}.`,
  ];
  if (!validAmoSlug(slug)) {
    lines.push(`  error: the AMO slug "${slug}" is invalid; use "${AMO_SLUG}".`);
  } else if (metadataSlug && bundleSlug && metadataSlug !== bundleSlug) {
    lines.push(
      `  warning: metadata slug "${metadataSlug}" does not match the bundle listing slug "${bundleSlug}"; fix ${bundle.metadata}.`,
    );
  } else if (!metadataSlug) {
    lines.push(
      `  note: the metadata file does not set "slug"; add "slug": "${slug}" so AMO uses /firefox/addon/${slug}/.`,
    );
  }
  const android = firefoxAndroidCapability(sourceDir);
  if (android === true) {
    lines.push(
      `  Android capability: ${sourceDir}/manifest.json declares browser_specific_settings.gecko_android; AMO will list the signed version for Android.`,
    );
  } else if (android === false) {
    lines.push(
      `  Android capability: ${sourceDir}/manifest.json does not declare browser_specific_settings.gecko_android; AMO will not list this version for Android. Rebuild firefox.zip with gecko_android.strict_min_version 142.0.`,
    );
  }
  return {
    required: false,
    apiCreatable: true,
    summary: `web-ext sign creates the AMO listing when it does not exist; metadata: ${bundle.metadata}`,
    lines,
    metadataSlug,
    bundleSlug,
    slug,
  };
}

/** Reads the slug out of an AMO metadata file, or null when absent/unreadable. */
export function readMetadataSlug(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return typeof value?.slug === "string" && value.slug ? value.slug : null;
  } catch {
    return null;
  }
}

/** Reads `fields.slug` from the Firefox bundle's listing.json, or null. */
export function readBundleSlug(bundle) {
  try {
    const value = JSON.parse(readFileSync(bundle.listing, "utf8"));
    return typeof value?.fields?.slug === "string" && value.fields.slug ? value.fields.slug : null;
  } catch {
    return null;
  }
}

/** True/false when the source manifest is readable, null when it is absent. */
function firefoxAndroidCapability(sourceDir) {
  try {
    const manifest = JSON.parse(readFileSync(path.join(sourceDir, "manifest.json"), "utf8"));
    return Boolean(manifest?.browser_specific_settings?.gecko_android);
  } catch {
    return null;
  }
}

/**
 * Describes every request needed to publish one store's package. No network
 * calls and no secret values in the returned plan (secrets stay in the
 * environment and are resolved only while rendering or executing).
 *
 * @param {{
 *   store: string, env?: object, root?: string, distDir?: string,
 *   notes?: string, version?: string, amoMetadataPath?: string
 * }} options
 */
export function buildPlan({
  store,
  env = process.env,
  root,
  distDir,
  notes,
  version,
  amoMetadataPath,
}) {
  if (!STORE_NAMES.includes(store)) throw new Error(`unknown store: ${store}`);
  const resolvedRoot = path.resolve(root ?? repositoryRoot());
  const resolvedDist = path.resolve(distDir ?? path.join(resolvedRoot, "dist"));
  const resolvedVersion = version || readVersion(resolvedRoot);
  const certificationNotes =
    notes ?? `${PRODUCT_NAME} ${resolvedVersion}: store submission with listing assets and package validation.`;
  const bundle = submissionBundle({ distDir: resolvedDist, store, amoMetadataPath });
  const scope = {
    env,
    values: {},
    notes: certificationNotes,
    distDir: resolvedDist,
    root: resolvedRoot,
    version: resolvedVersion,
    bundle,
  };

  // Without an item ID the store has no item yet: the plan is the first
  // submission. With one, the same guidance is kept for the case where the
  // store answers that the item does not exist.
  let firstSubmission = null;
  let missingItem = null;
  let steps = [];
  if (store === "chrome") {
    missingItem = chromeFirstSubmission(bundle);
    if (env.CHROME_ITEM_ID) steps = chromeSteps(scope);
    else firstSubmission = missingItem;
  } else if (store === "edge") {
    missingItem = edgeFirstSubmission(bundle);
    if (env.EDGE_PRODUCT_ID) steps = edgeSteps(scope);
    else firstSubmission = missingItem;
  } else {
    const metadataSlug = readMetadataSlug(bundle.metadata);
    const bundleSlug = readBundleSlug(bundle);
    firstSubmission = firefoxGuidance(bundle, {
      metadataSlug,
      bundleSlug,
      sourceDir: path.join(resolvedDist, "firefox"),
    });
    steps = firefoxSteps(scope);
  }

  return {
    store,
    label: STORE_LABELS[store],
    version: resolvedVersion,
    root: resolvedRoot,
    distDir: resolvedDist,
    bundle,
    notes: certificationNotes,
    steps,
    missing: missingEnvironment(store, env),
    firstSubmission,
    missingItem,
    requires:
      store === "firefox"
        ? [
            { path: path.join(resolvedDist, "firefox"), what: "Firefox source directory" },
            { path: bundle.metadata, what: "AMO first-listing metadata" },
          ]
        : [{ path: bundle.zip, what: "package zip" }],
  };
}

function chromeSteps(scope) {
  const base =
    "https://chromewebstore.googleapis.com/v2/publishers/{{CHROME_PUBLISHER_ID}}/items/{{CHROME_ITEM_ID}}";
  const auth = [{ name: "Authorization", value: "Bearer {{accessToken}}" }];
  return [
    {
      id: "token",
      kind: "http",
      method: "POST",
      url: "https://oauth2.googleapis.com/token",
      headers: [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }],
      body: {
        type: "form",
        fields: [
          { name: "client_id", env: "CHROME_CLIENT_ID", secret: true },
          { name: "client_secret", env: "CHROME_CLIENT_SECRET", secret: true },
          { name: "grant_type", value: "refresh_token" },
          { name: "refresh_token", env: "CHROME_REFRESH_TOKEN", secret: true },
        ],
      },
      capture: { from: "json", path: "access_token", as: "accessToken" },
      describe: "exchange the refresh token for an access token",
    },
    {
      id: "upload",
      kind: "http",
      method: "POST",
      url: "https://chromewebstore.googleapis.com/upload/v2/publishers/{{CHROME_PUBLISHER_ID}}/items/{{CHROME_ITEM_ID}}:upload",
      headers: [...auth, { name: "Content-Type", value: "application/zip" }],
      body: { type: "file", file: scope.bundle.zip },
      // The UploadState enum is IN_PROGRESS; the upload reference's prose also
      // calls it UPLOAD_IN_PROGRESS, so both mean "poll fetchStatus".
      capture: {
        from: "json",
        path: "uploadState",
        as: "uploadState",
        accept: ["IN_PROGRESS", "UPLOAD_IN_PROGRESS", "SUCCEEDED"],
      },
      describe: "upload chrome.zip to the item's draft",
    },
    {
      id: "upload-status",
      kind: "poll",
      method: "GET",
      url: `${base}:fetchStatus`,
      headers: auth,
      field: "lastAsyncUploadState",
      success: ["SUCCEEDED"],
      failure: ["FAILED", "NOT_FOUND"],
      intervalMs: 5_000,
      maxAttempts: 60,
      when: { field: "uploadState", values: ["IN_PROGRESS", "UPLOAD_IN_PROGRESS"] },
      describe: "poll the upload until it reaches SUCCEEDED",
    },
    {
      id: "publish",
      kind: "http",
      method: "POST",
      url: `${base}:publish`,
      headers: [...auth, { name: "Content-Type", value: "application/json" }],
      body: { type: "json", value: { publishType: "DEFAULT_PUBLISH" } },
      capture: { from: "json", path: "state", as: "publishState" },
      describe: "submit the new version for review (DEFAULT_PUBLISH)",
    },
    {
      id: "review-status",
      kind: "report",
      method: "GET",
      url: `${base}:fetchStatus`,
      headers: auth,
      describe: "report the submitted revision state after publishing",
    },
  ];
}

function edgeSteps(scope) {
  const root = "https://api.addons.microsoftedge.microsoft.com/v1/products/{{EDGE_PRODUCT_ID}}";
  const auth = [
    { name: "Authorization", value: "ApiKey {{EDGE_API_KEY}}" },
    { name: "X-ClientID", value: "{{EDGE_CLIENT_ID}}" },
  ];
  return [
    {
      id: "upload",
      kind: "http",
      method: "POST",
      url: `${root}/submissions/draft/package`,
      headers: [...auth, { name: "Content-Type", value: "application/zip" }],
      body: { type: "file", file: scope.bundle.zip },
      capture: { from: "header", name: "location", as: "operationId" },
      expectStatus: [202],
      describe: "upload edge.zip to the draft submission",
    },
    {
      id: "upload-status",
      kind: "poll",
      method: "GET",
      url: `${root}/submissions/draft/package/operations/{{operationId}}`,
      headers: auth,
      field: "status",
      success: ["Succeeded"],
      failure: ["Failed"],
      intervalMs: 5_000,
      maxAttempts: 60,
      describe: "poll the package operation until it succeeds",
    },
    {
      id: "publish",
      kind: "http",
      method: "POST",
      url: `${root}/submissions`,
      headers: [...auth, { name: "Content-Type", value: "text/plain" }],
      body: { type: "text", value: "{{notes}}" },
      retry: {
        statuses: [400, 415],
        headers: [{ name: "Content-Type", value: "application/json" }],
        body: { type: "json", value: { notes: "{{notes}}" } },
      },
      capture: { from: "header", name: "location", as: "operationId" },
      expectStatus: [202],
      describe: "create the submission with certification notes (plain text per the API reference; JSON once if refused)",
    },
    {
      id: "publish-status",
      kind: "poll",
      method: "GET",
      url: `${root}/submissions/operations/{{operationId}}`,
      headers: auth,
      field: "status",
      success: ["Succeeded"],
      failure: ["Failed"],
      intervalMs: 5_000,
      maxAttempts: 60,
      describe: "poll the submission operation until it succeeds",
    },
  ];
}

function firefoxSteps(scope) {
  const sourceDir = path.join(scope.distDir, "firefox");
  const artifacts = path.join(scope.distDir, "submission", "firefox", "signed");
  return [
    {
      id: "sign",
      kind: "command",
      command: "web-ext",
      args: [
        "sign",
        "--channel=listed",
        `--source-dir=${sourceDir}`,
        `--artifacts-dir=${artifacts}`,
        `--amo-metadata=${scope.bundle.metadata}`,
        "--approval-timeout=0",
      ],
      env: [
        { name: "WEB_EXT_API_KEY", env: "AMO_API_KEY", secret: true },
        { name: "WEB_EXT_API_SECRET", env: "AMO_API_SECRET", secret: true },
      ],
      describe: "create or update the AMO listing and submit a listed version (approval is not awaited)",
    },
  ];
}

// ---------------------------------------------------------------------------
// Dry-run rendering

/** Resolves {{PLACEHOLDERS}} from environment names and captured values. */
export function resolveTemplate(template, scope) {
  return String(template).replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name) => {
    if (name in scope.values) return scope.values[name];
    if (name === "notes") return scope.notes;
    if (name === "distDir") return scope.distDir;
    if (name === "root") return scope.root;
    if (name === "version") return scope.version;
    if (ENV_NAMES.has(name)) {
      const value = scope.env?.[name];
      return value === undefined ? `<unset:${name}>` : value;
    }
    if (CAPTURED_VALUES.has(name)) return `<captured:${name}>`;
    return match;
  });
}

function requiredValue(template, scope, what) {
  const value = resolveTemplate(template, scope);
  const unresolved = value.match(/<(?:unset|captured):([A-Za-z0-9_]+)>/);
  if (unresolved) throw new Error(`${what}: ${unresolved[1]} is not available`);
  return value;
}

function isSensitiveName(name) {
  return /authorization|proxy-authorization|api[-_]?key|client[-_]?id|secret|token|cookie|session/i.test(name);
}

function displayHeader(header, scope) {
  const value = resolveTemplate(header.value, scope);
  return `${header.name}: ${isSensitiveName(header.name) ? "<redacted>" : redactText(value, scope)}`;
}

function renderJson(value, scope) {
  if (typeof value === "string") return resolveTemplate(value, scope);
  if (Array.isArray(value)) return value.map((entry) => renderJson(entry, scope));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renderJson(entry, scope)]));
  }
  return value;
}

function describeBody(step, scope) {
  const body = step.body;
  if (!body || body.type === "none") return [];
  if (body.type === "form") {
    const parts = body.fields.map((field) => {
      if (field.secret) return `${field.name}=<redacted:${field.env}>`;
      if (field.env) {
        const value = scope.env?.[field.env];
        return `${field.name}=${value === undefined ? `<unset:${field.env}>` : value}`;
      }
      return `${field.name}=${field.value}`;
    });
    return [`  body: ${parts.join(" & ")}`];
  }
  if (body.type === "json") {
    return [`  body: ${JSON.stringify(renderJson(body.value, scope))}`];
  }
  if (body.type === "text") {
    return [`  body (text/plain): ${resolveTemplate(body.value, scope)}`];
  }
  if (body.type === "file") {
    const file = body.file;
    const status = existsSync(file) ? `${statSync(file).size} bytes` : "missing, run `npm run release` first";
    return [`  body: file ${file} (${status})`];
  }
  return [];
}

/** Printable lines for one plan. Secrets never appear. */
export function describePlan(plan, env = process.env, { dryRun = true } = {}) {
  const scope = {
    env,
    values: {},
    notes: plan.notes,
    distDir: plan.distDir,
    root: plan.root,
    version: plan.version,
    bundle: plan.bundle,
  };
  const lines = [];
  lines.push(`${plan.label} — ${PRODUCT_NAME} ${plan.version}`.trim());
  lines.push(dryRun ? "  mode: dry run (no request is sent)" : "  mode: live");
  lines.push(`  root: ${plan.root}`);
  lines.push(`  dist: ${plan.distDir}`);
  for (const item of REQUIRED_ENV[plan.store]) {
    const value = env[item.name];
    if (!value) lines.push(`  ${item.name}: <unset> (${item.what})`);
    else if (item.secret) lines.push(`  ${item.name}: <set, redacted> (${item.what})`);
    else lines.push(`  ${item.name}: ${value} (${item.what})`);
  }
  const zipState = existsSync(plan.bundle.zip) ? "present" : "missing; run `npm run release`";
  lines.push(`  bundle: ${plan.bundle.dir}/ (${zipState})`);
  if (plan.bundle.metadata) {
    const present = existsSync(plan.bundle.metadata);
    lines.push(`  amo metadata: ${plan.bundle.metadata} (${present ? "present" : "missing"})`);
  }

  if (plan.firstSubmission?.lines) {
    for (const line of plan.firstSubmission.lines) lines.push(`  ${line}`);
  }
  if (plan.steps.length === 0) {
    lines.push("  no API request is planned until the first submission exists.");
  }
  plan.steps.forEach((step, index) => {
    lines.push(`  ${index + 1}. ${step.describe}`);
    if (step.when) {
      lines.push(`     only when ${step.when.field} ∈ {${step.when.values.join(", ")}}`);
    }
    if (step.kind === "command") {
      const args = step.args.map((argument) => resolveTemplate(argument, scope));
      lines.push(`     command: ${step.command} ${args.join(" ")}`);
      for (const entry of step.env ?? []) {
        const value = env[entry.env];
        const shown =
          value === undefined ? `<unset:${entry.env}>` : entry.secret ? `<redacted:${entry.env}>` : value;
        lines.push(`     env: ${entry.name}=${shown}`);
      }
      return;
    }
    lines.push(`     ${step.method} ${resolveTemplate(step.url, scope)}`);
    for (const header of step.headers ?? []) {
      lines.push(`     ${displayHeader(header, scope)}`);
    }
    for (const line of describeBody(step, scope)) lines.push(`     ${line.trim()}`);
    if (step.kind === "poll") {
      lines.push(`     until ${step.field} ∈ {${step.success.join(", ")}} (every ${step.intervalMs} ms, at most ${step.maxAttempts} times)`);
    }
    if (step.kind === "report") lines.push("     (read-only; reports status after publishing)");
  });
  return redactText(lines.join("\n"), { env, values: {} }).split("\n");
}

// ---------------------------------------------------------------------------
// Execution

function resolveHeaders(step, scope) {
  const result = {};
  for (const header of step.headers ?? []) {
    result[header.name] = requiredValue(header.value, scope, `${step.id} header ${header.name}`);
  }
  return result;
}

function resolveBody(step, scope, body = step.body) {
  if (!body || body.type === "none") return undefined;
  if (body.type === "form") {
    const params = new URLSearchParams();
    for (const field of body.fields) {
      const value = field.env ? scope.env[field.env] : field.value;
      if (value === undefined) throw new Error(`${step.id}: missing environment variable ${field.env}`);
      params.set(field.name, value);
    }
    return { body: params.toString() };
  }
  if (body.type === "json") {
    return { body: JSON.stringify(renderJson(body.value, scope)) };
  }
  if (body.type === "text") {
    return { body: requiredValue(body.value, scope, `${step.id} body`) };
  }
  if (body.type === "file") {
    if (!existsSync(body.file)) {
      throw new Error(`${step.id}: package not found: ${body.file}; run \`npm run release\` first`);
    }
    return { body: readFileSync(body.file) };
  }
  throw new Error(`unknown body type: ${body.type}`);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readResponse(response) {
  const text = await response.text();
  return { text, json: parseJson(text) };
}

function errorSnippet(text, limit = 400) {
  const compact = String(text ?? "").replace(/\s+/g, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

function operationIdFrom(location) {
  if (!location) throw new Error("response has no Location header");
  const clean = location.split("?")[0].replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

/** True when a store's answer means "there is no such item". */
function itemIsMissing(plan, status, text) {
  if (!plan.missingItem) return false;
  if (status === 404) return true;
  return plan.store === "edge" && /CreateNotAllowed|Can't create new extension/i.test(String(text ?? ""));
}

async function request(step, fetchImpl, url, init, scope) {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    throw new Error(redactText(`${step.id}: request failed: ${error.message}`, scope));
  }
}

function capture(step, response, payload) {
  if (!step.capture) return undefined;
  const { from, path: pathExpression, name, as, accept } = step.capture;
  let value;
  if (from === "header") value = response.headers.get(name);
  else if (from === "json") {
    value = pathExpression.split(".").reduce((object, key) => object?.[key], payload);
  }
  if (as === "operationId") value = operationIdFrom(value);
  if (value === undefined || value === null) {
    throw new Error(`${step.id}: response did not contain ${from} ${pathExpression ?? name}`);
  }
  if (accept && !accept.includes(value)) {
    throw new Error(`${step.id}: unexpected ${as}=${value}`);
  }
  return value;
}

/**
 * Runs a plan. Injected fetch/sleep/spawn make this testable without network.
 *
 * @param {ReturnType<typeof buildPlan>} plan
 * @param {{ env?: object, fetchImpl?: Function, sleep?: Function, spawnImpl?: Function, log?: Function }} options
 */
export async function executePlan(plan, options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const emit = options.log ?? ((line) => console.log(line));
  const missing = missingEnvironment(plan.store, env);
  if (missing.length > 0) {
    throw new MissingEnvironmentError(
      plan.store,
      missing,
      plan.firstSubmission?.required ? `first submission: ${plan.firstSubmission.summary}` : "",
    );
  }
  const scope = {
    env,
    values: {},
    notes: plan.notes,
    distDir: plan.distDir,
    root: plan.root,
    version: plan.version,
    bundle: plan.bundle,
  };
  const log = (line) => emit(redactText(String(line), scope));

  for (const requirement of plan.requires ?? []) {
    if (!existsSync(requirement.path)) {
      throw new Error(
        `${plan.store}: ${requirement.what} not found: ${requirement.path}; run \`npm run release\` first`,
      );
    }
  }
  if (plan.store === "firefox") {
    const slug = readMetadataSlug(plan.bundle.metadata);
    const bundleSlug = readBundleSlug(plan.bundle);
    const effectiveSlug = slug ?? bundleSlug ?? AMO_SLUG;
    if (!validAmoSlug(effectiveSlug)) {
      throw new Error(`firefox: AMO slug "${effectiveSlug}" is invalid; use "${AMO_SLUG}"`);
    }
    if (slug && bundleSlug && slug !== bundleSlug) {
      throw new Error(
        `firefox: AMO metadata slug "${slug}" does not match the bundle listing slug "${bundleSlug}"; fix ${plan.bundle.metadata}`,
      );
    }
  }

  for (const step of plan.steps) {
    if (step.when) {
      const current = scope.values[step.when.field];
      if (!step.when.values.includes(current)) {
        log(`  ${step.id}: skipped (${step.when.field}=${current})`);
        continue;
      }
    }
    if (step.kind === "command") {
      await runCommand(plan, step, scope, {
        spawnImpl: options.spawnImpl,
        log,
        stdout: options.stdout,
        stderr: options.stderr,
      });
      continue;
    }
    if (step.kind === "report") {
      const url = requiredValue(step.url, scope, `${step.id} url`);
      const response = await request(
        step,
        fetchImpl,
        url,
        { method: step.method, headers: resolveHeaders(step, scope) },
        scope,
      );
      const { text, json } = await readResponse(response);
      if (!response.ok) {
        throw new Error(
          redactText(`${plan.store} ${step.id}: HTTP ${response.status}: ${errorSnippet(text)}`, scope),
        );
      }
      const status = json?.submittedItemRevisionStatus ?? json?.publishedItemRevisionStatus ?? json ?? {};
      log(`  ${step.id}: ${JSON.stringify(status)}`);
      continue;
    }
    if (step.kind === "http") {
      const url = requiredValue(step.url, scope, `${step.id} url`);
      const headers = resolveHeaders(step, scope);
      const resolved = resolveBody(step, scope);
      Object.assign(headers, resolved?.headers ?? {});
      const init = { method: step.method, headers };
      if (resolved) init.body = resolved.body;
      log(`→ ${step.method} ${url}`);
      let response = await request(step, fetchImpl, url, init, scope);
      let { text, json } = await readResponse(response);
      if (step.retry?.statuses.includes(response.status)) {
        const retryInit = { method: step.method, headers: { ...headers }, body: resolveBody(step, scope, step.retry.body).body };
        for (const header of step.retry.headers) retryInit.headers[header.name] = header.value;
        log(`  ${step.id}: HTTP ${response.status}, retrying once as ${retryInit.headers["Content-Type"]}`);
        response = await request(step, fetchImpl, url, retryInit, scope);
        ({ text, json } = await readResponse(response));
      }
      const expected = step.expectStatus ?? [];
      if (!response.ok && !expected.includes(response.status)) {
        if (itemIsMissing(plan, response.status, text)) {
          throw new ItemNotFoundError(
            plan.store,
            redactText(`${step.id}: HTTP ${response.status}: the store has no such item`, scope),
            plan.missingItem,
          );
        }
        throw new Error(
          redactText(
            `${plan.store} ${step.id}: HTTP ${response.status} ${response.statusText}: ${errorSnippet(text)}`,
            scope,
          ),
        );
      }
      const captured = capture(step, response, json);
      if (captured !== undefined) scope.values[step.capture.as] = captured;
      const shown = step.capture?.as === "accessToken" ? "" : captured === undefined ? "" : ` ${step.capture.as}=${captured}`;
      log(`  ${step.id}: ${response.status}${shown}`);
      continue;
    }
    if (step.kind === "poll") {
      const url = requiredValue(step.url, scope, `${step.id} url`);
      const headers = resolveHeaders(step, scope);
      for (let attempt = 1; attempt <= step.maxAttempts; attempt += 1) {
        const response = await request(step, fetchImpl, url, { method: step.method, headers }, scope);
        const { text, json } = await readResponse(response);
        if (!response.ok) {
          throw new Error(
            redactText(`${plan.store} ${step.id}: HTTP ${response.status}: ${errorSnippet(text)}`, scope),
          );
        }
        const last = json?.[step.field];
        if (step.success.includes(last)) {
          log(`  ${step.id}: ${step.field}=${last}`);
          break;
        }
        if (step.failure.includes(last)) {
          if (last === "NOT_FOUND" ? Boolean(plan.missingItem) : itemIsMissing(plan, response.status, text)) {
            throw new ItemNotFoundError(
              plan.store,
              redactText(`${step.id}: ${step.field}=${last}: the store has no such item`, scope),
              plan.missingItem,
            );
          }
          throw new Error(
            redactText(`${plan.store} ${step.id}: ${step.field}=${last} ${errorSnippet(text, 200)}`, scope),
          );
        }
        if (attempt === step.maxAttempts) {
          throw new Error(
            redactText(`${plan.store} ${step.id}: timed out waiting for ${step.field} (last ${last})`, scope),
          );
        }
        log(`  ${step.id}: ${step.field}=${last}, retrying in ${step.intervalMs} ms`);
        await sleep(step.intervalMs);
      }
    }
  }
  return scope.values;
}

/** Forwards child output line by line, redacting every known secret first. */
function pipeRedacted(stream, target, scope) {
  if (!stream || typeof stream.on !== "function") return;
  if (typeof stream.setEncoding === "function") stream.setEncoding("utf8");
  let pending = "";
  stream.on("data", (chunk) => {
    pending += String(chunk);
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) target.write(`${redactText(line, scope)}\n`);
  });
  stream.on("end", () => {
    if (pending) target.write(redactText(pending, scope));
    pending = "";
  });
}

function runCommand(plan, step, scope, options) {
  const spawnImpl = options.spawnImpl ?? spawn;
  const log = options.log;
  const args = step.args.map((argument) => requiredValue(argument, scope, `${step.id} argument`));
  const childEnv = { ...scope.env };
  for (const entry of step.env ?? []) {
    const value = scope.env[entry.env];
    if (value === undefined) throw new Error(`${plan.store}: missing environment variable ${entry.env}`);
    childEnv[entry.name] = value;
  }
  log(`→ ${step.command} ${args.join(" ")}`);
  return new Promise((resolve, reject) => {
    const child = spawnImpl(step.command, args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    pipeRedacted(child.stdout, options.stdout ?? process.stdout, scope);
    pipeRedacted(child.stderr, options.stderr ?? process.stderr, scope);
    child.on("error", (error) => reject(new Error(redactText(`${step.command} failed to start: ${error.message}`, scope))));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(redactText(`${step.command} exited with ${code}`, scope)));
    });
  });
}

// ---------------------------------------------------------------------------
// CLI

function usage() {
  return [
    "Usage: node tools/publish.mjs [--store chrome|edge|firefox|all] [--dry-run|--no-dry-run]",
    "       [--root PATH] [--dist DIR] [--notes TEXT] [--amo-metadata PATH]",
    "",
    "Dry run is the default; live mode requires an explicit --no-dry-run.",
  ].join("\n");
}

function parseArgs(argv) {
  const options = {
    stores: [],
    dryRun: true,
    root: undefined,
    distDir: undefined,
    notes: undefined,
    amoMetadataPath: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--store") {
      const value = argv[++index];
      if (!value) throw new Error("--store needs a value");
      options.stores = value === "all" ? STORE_NAMES : value.split(",");
      for (const store of options.stores) {
        if (!STORE_NAMES.includes(store)) throw new Error(`unknown store: ${store}`);
      }
    } else if (argument === "--dry-run") options.dryRun = true;
    else if (argument === "--no-dry-run") options.dryRun = false;
    else if (argument === "--root") {
      const value = argv[++index];
      if (!value) throw new Error("--root needs a value");
      options.root = value;
    } else if (argument === "--dist") {
      const value = argv[++index];
      if (!value) throw new Error("--dist needs a value");
      options.distDir = path.resolve(value);
    } else if (argument === "--notes") {
      const value = argv[++index];
      if (value === undefined) throw new Error("--notes needs a value");
      options.notes = value;
    } else if (argument === "--amo-metadata") {
      const value = argv[++index];
      if (!value) throw new Error("--amo-metadata needs a value");
      options.amoMetadataPath = path.resolve(value);
    } else if (argument === "--help" || argument === "-h") {
      console.log(usage());
      return null;
    } else throw new Error(`unknown argument: ${argument}`);
  }
  if (options.stores.length === 0) options.stores = STORE_NAMES;
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  if (!options) return 0;
  const root = repositoryRoot({ root: options.root });
  const distDir = options.distDir ?? path.join(root, "dist");
  const version = readVersion(root);
  const notes =
    options.notes ?? `${PRODUCT_NAME} ${version}: store submission with listing assets and package validation.`;
  const errors = [];
  for (const store of options.stores) {
    const plan = buildPlan({
      store,
      env: process.env,
      root,
      distDir,
      notes,
      version,
      amoMetadataPath: options.amoMetadataPath,
    });
    for (const line of describePlan(plan, process.env, { dryRun: options.dryRun })) console.log(line);
    if (options.dryRun) {
      if (plan.missing.length > 0) {
        console.log(`  live run would need: ${plan.missing.map((item) => item.name).join(", ")}`);
      }
      if (plan.firstSubmission?.required) {
        console.log("  live run refuses until the first submission exists; see the instructions above.");
      }
      console.log("");
      continue;
    }
    if (plan.missing.length > 0) {
      const message = redactText(
        `${store}: missing environment variables: ${plan.missing.map((item) => item.name).join(", ")}${
          plan.firstSubmission?.required ? `. first submission: ${plan.firstSubmission.summary}` : ""
        }`,
        { env: process.env },
      );
      errors.push(message);
      console.error(`error: ${message}`);
      continue;
    }
    try {
      await executePlan(plan, { env: process.env });
      console.log(`${store}: done\n`);
    } catch (error) {
      const detail = String(error.message).startsWith(`${store}:`)
        ? String(error.message)
        : `${store}: ${error.message}`;
      const message = redactText(detail, { env: process.env });
      errors.push(message);
      console.error(`error: ${message}`);
    }
  }
  return errors.length > 0 ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => {
      if (code) process.exitCode = code;
    })
    .catch((error) => {
      console.error(`publish failed: ${redactText(error.message, { env: process.env })}`);
      process.exitCode = 1;
    });
}
