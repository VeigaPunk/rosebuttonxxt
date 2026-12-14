import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  AMO_SLUG,
  ItemNotFoundError,
  STORE_NAMES,
  buildPlan,
  describePlan,
  executePlan,
  missingEnvironment,
  redactText,
} from "../tools/publish.mjs";

const CHROME_ENV = {
  CHROME_CLIENT_ID: "decoy-client-id-AAA",
  CHROME_CLIENT_SECRET: "decoy-client-secret-BBB",
  CHROME_REFRESH_TOKEN: "decoy-refresh-token-CCC",
  CHROME_PUBLISHER_ID: "publisher-ok",
  CHROME_ITEM_ID: "item-ok",
};

const EDGE_ENV = {
  EDGE_CLIENT_ID: "decoy-edge-client-DDD",
  EDGE_API_KEY: "decoy-edge-key-EEE",
  EDGE_PRODUCT_ID: "product-ok",
};

const AMO_ENV = {
  AMO_API_KEY: "decoy-amo-key-FFF",
  AMO_API_SECRET: "decoy-amo-secret-GGG",
};

const ALL_ENV = { ...CHROME_ENV, ...EDGE_ENV, ...AMO_ENV };

const DECOYS = [
  CHROME_ENV.CHROME_CLIENT_ID,
  CHROME_ENV.CHROME_CLIENT_SECRET,
  CHROME_ENV.CHROME_REFRESH_TOKEN,
  EDGE_ENV.EDGE_CLIENT_ID,
  EDGE_ENV.EDGE_API_KEY,
  AMO_ENV.AMO_API_KEY,
  AMO_ENV.AMO_API_SECRET,
];

const REPO = fileURLToPath(new URL("..", import.meta.url));

function response(status, body, headers = {}) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: new Headers(headers),
    text: async () => text,
  };
}

function tempDist() {
  const dir = mkdtempSync(path.join(tmpdir(), "rosebutton-publish-"));
  for (const store of ["chrome", "edge"]) {
    mkdirSync(path.join(dir, "submission", store), { recursive: true });
    writeFileSync(path.join(dir, "submission", store, `${store}.zip`), Buffer.from(store));
  }
  mkdirSync(path.join(dir, "firefox"), { recursive: true });
  mkdirSync(path.join(dir, "submission", "firefox"), { recursive: true });
  writeFileSync(path.join(dir, "submission", "firefox", "firefox.zip"), Buffer.from("firefox"));
  writeFileSync(
    path.join(dir, "submission", "firefox", "amo-metadata.json"),
    JSON.stringify({
      slug: AMO_SLUG,
      summary: { "en-US": "Read the selected text's font or the clicked pixel's color." },
      categories: ["other"],
      version: { license: "MIT" },
    }),
  );
  return dir;
}

function assertNoDecoys(text, decoys = DECOYS) {
  for (const decoy of decoys) {
    assert.equal(text.includes(decoy), false, `a credential leaked: ${decoy}`);
  }
}

test("the dry-run plan prints every request and redacts every decoy secret", () => {
  const distDir = tempDist();
  try {
    const chrome = describePlan(
      buildPlan({ store: "chrome", env: ALL_ENV, distDir, notes: "Chrome notes 0.1.0" }),
      ALL_ENV,
    ).join("\n");
    assertNoDecoys(chrome);
    assert.match(chrome, /mode: dry run \(no request is sent\)/);
    assert.match(chrome, /POST https:\/\/oauth2\.googleapis\.com\/token/);
    assert.match(
      chrome,
      /POST https:\/\/chromewebstore\.googleapis\.com\/upload\/v2\/publishers\/publisher-ok\/items\/item-ok:upload/,
    );
    assert.match(chrome, /GET https:\/\/chromewebstore\.googleapis\.com\/v2\/publishers\/publisher-ok\/items\/item-ok:fetchStatus/);
    assert.match(chrome, /POST https:\/\/chromewebstore\.googleapis\.com\/v2\/publishers\/publisher-ok\/items\/item-ok:publish/);
    assert.match(chrome, /Authorization: <redacted>/);
    assert.match(chrome, /client_secret=<redacted:CHROME_CLIENT_SECRET>/);
    assert.match(chrome, /refresh_token=<redacted:CHROME_REFRESH_TOKEN>/);
    assert.match(chrome, /body: file .*submission\/chrome\/chrome\.zip \(\d+ bytes\)/);
    assert.match(chrome, /body: \{"publishType":"DEFAULT_PUBLISH"\}/);

    const edge = describePlan(
      buildPlan({ store: "edge", env: ALL_ENV, distDir, notes: "Edge notes 0.1.0" }),
      ALL_ENV,
    ).join("\n");
    assertNoDecoys(edge);
    assert.match(
      edge,
      /POST https:\/\/api\.addons\.microsoftedge\.microsoft\.com\/v1\/products\/product-ok\/submissions\/draft\/package/,
    );
    assert.match(edge, /GET .*\/submissions\/draft\/package\/operations\/<captured:operationId>/);
    assert.match(edge, /POST .*\/v1\/products\/product-ok\/submissions/);
    assert.match(edge, /Authorization: <redacted>/);
    assert.match(edge, /X-ClientID: <redacted>/);
    assert.match(edge, /body \(text\/plain\): Edge notes 0\.1\.0/);

    const firefox = describePlan(buildPlan({ store: "firefox", env: ALL_ENV, distDir }), ALL_ENV).join("\n");
    assertNoDecoys(firefox);
    assert.match(firefox, /command: web-ext sign --channel=listed/);
    assert.match(firefox, /--approval-timeout=0/);
    assert.match(firefox, /WEB_EXT_API_KEY=<redacted:AMO_API_KEY>/);
    assert.match(firefox, /WEB_EXT_API_SECRET=<redacted:AMO_API_SECRET>/);
    assert.match(firefox, new RegExp(`effective slug: ${AMO_SLUG}`));
    assert.match(firefox, /gecko_android\.strict_min_version is 142\.0/);
    assert.match(firefox, /no separate Android package or signing step/);

    const combined = `${chrome}\n${edge}\n${firefox}`;
    assert.doesNotMatch(combined, /search/i);
    assert.match(chrome, /publishers\/publisher-ok\/items\/item-ok/);
    assert.match(edge, /products\/product-ok/);
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("redaction covers URL queries, headers, form bodies and errors", async () => {
  const text = [
    `GET https://example.test/hook?token=${EDGE_ENV.EDGE_API_KEY}&page=1`,
    `Authorization: Bearer ${CHROME_ENV.CHROME_REFRESH_TOKEN}`,
    `client_secret=${CHROME_ENV.CHROME_CLIENT_SECRET}`,
    `refresh_token: ${AMO_ENV.AMO_API_SECRET}`,
  ].join("\n");
  const redacted = redactText(text, { env: ALL_ENV });
  assertNoDecoys(redacted);
  assert.match(redacted, /token=<redacted>&page=1/);
  assert.match(redacted, /Authorization: Bearer <redacted>/);
  assert.match(redacted, /client_secret=<redacted>/);
  assert.match(redacted, /refresh_token: <redacted>/);

  const distDir = tempDist();
  try {
    const plan = buildPlan({ store: "edge", env: ALL_ENV, distDir, notes: `Notes ${EDGE_ENV.EDGE_API_KEY}` });
    const output = describePlan(plan, ALL_ENV).join("\n");
    assertNoDecoys(output);
    assert.match(output, /Notes <redacted>/);

    const chromePlan = buildPlan({ store: "chrome", env: ALL_ENV, distDir });
    await assert.rejects(
      executePlan(chromePlan, {
        env: ALL_ENV,
        log: () => {},
        fetchImpl: async () => {
          throw new Error(`network failed for ${CHROME_ENV.CHROME_REFRESH_TOKEN}`);
        },
      }),
      (error) => {
        assert.equal(error.message.includes(CHROME_ENV.CHROME_REFRESH_TOKEN), false);
        assert.match(error.message, /<redacted>/);
        return true;
      },
    );
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("Chrome execution exchanges the token, uploads, polls and publishes", async () => {
  const distDir = tempDist();
  const calls = [];
  const logs = [];
  const replies = [
    response(200, { access_token: "live-access-token-zzz", expires_in: 3600 }),
    response(200, { uploadState: "IN_PROGRESS" }),
    response(200, { lastAsyncUploadState: "IN_PROGRESS" }),
    response(200, { lastAsyncUploadState: "SUCCEEDED" }),
    response(200, { state: "PENDING_REVIEW" }),
    response(200, { submittedItemRevisionStatus: { state: "PENDING_REVIEW" } }),
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = replies.shift();
    assert.ok(next, `unexpected request: ${url}`);
    return next;
  };
  try {
    const plan = buildPlan({ store: "chrome", env: ALL_ENV, distDir });
    await executePlan(plan, { env: ALL_ENV, fetchImpl, sleep: async () => {}, log: (line) => logs.push(line) });
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }

  assert.equal(calls.length, 6);
  assert.match(calls[0].init.body, /client_id=decoy-client-id-AAA/);
  assert.match(calls[0].init.body, /client_secret=decoy-client-secret-BBB/);
  assert.equal(calls[1].url, "https://chromewebstore.googleapis.com/upload/v2/publishers/publisher-ok/items/item-ok:upload");
  assert.equal(calls[1].init.headers.Authorization, "Bearer live-access-token-zzz");
  assert.equal(Buffer.isBuffer(calls[1].init.body), true);
  assert.equal(calls[1].init.body.toString("utf8"), "chrome");
  assert.equal(calls[4].url, "https://chromewebstore.googleapis.com/v2/publishers/publisher-ok/items/item-ok:publish");
  assert.equal(calls[4].init.body, JSON.stringify({ publishType: "DEFAULT_PUBLISH" }));
  assert.match(calls[5].url, /items\/item-ok:fetchStatus$/);

  const logText = logs.join("\n");
  assertNoDecoys(logText);
  assert.equal(logText.includes("live-access-token-zzz"), false, "the access token leaked into the log");
});

test("a Chrome plan without an item prints first-submission instructions and refuses live", async () => {
  const distDir = tempDist();
  const { CHROME_ITEM_ID, ...withoutItem } = CHROME_ENV;
  try {
    const plan = buildPlan({ store: "chrome", env: withoutItem, distDir });
    assert.equal(plan.steps.length, 0);
    assert.equal(plan.firstSubmission.required, true);
    const output = describePlan(plan, withoutItem).join("\n");
    assert.match(output, /first submission required/);
    assert.match(output, /Add new item/);
    assert.match(output, /chrome\.google\.com\/webstore\/devconsole/);
    assert.match(output, /submission\/chrome\/chrome\.zip/);
    assert.match(output, /submission\/chrome\/listing\.json/);
    assert.match(output, /submission\/chrome\/CHECKLIST\.md/);
    assert.match(output, /submission\/chrome\/images\//);
    assert.match(output, /CHROME_ITEM_ID/);
    assert.equal(missingEnvironment("chrome", withoutItem).some((item) => item.name === "CHROME_ITEM_ID"), true);

    let fetches = 0;
    await assert.rejects(
      executePlan(plan, {
        env: withoutItem,
        fetchImpl: async () => {
          fetches += 1;
          return response(500, {});
        },
      }),
      (error) => error.message.includes("CHROME_ITEM_ID") && /Add new item/.test(error.message),
    );
    assert.equal(fetches, 0);
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("an Edge plan without a product ID prints Partner Center guidance and refuses live", async () => {
  const distDir = tempDist();
  const { EDGE_PRODUCT_ID, ...withoutProduct } = EDGE_ENV;
  try {
    const plan = buildPlan({ store: "edge", env: withoutProduct, distDir });
    assert.equal(plan.steps.length, 0);
    const output = describePlan(plan, withoutProduct).join("\n");
    assert.match(output, /first submission required/);
    assert.match(output, /partner\.microsoft\.com\/dashboard\/microsoftedge/);
    assert.match(output, /submission\/edge\/edge\.zip/);
    assert.match(output, /EDGE_PRODUCT_ID/);
    assert.match(output, /no endpoint to create a product/);

    let fetches = 0;
    await assert.rejects(
      executePlan(plan, {
        env: withoutProduct,
        fetchImpl: async () => {
          fetches += 1;
          return response(500, {});
        },
      }),
      (error) => error.message.includes("EDGE_PRODUCT_ID") && /Partner Center/.test(error.message),
    );
    assert.equal(fetches, 0);
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("Edge execution uploads, polls, publishes plain-text notes and polls again", async () => {
  const distDir = tempDist();
  const calls = [];
  const replies = [
    response(202, undefined, {
      location: "https://api.addons.microsoftedge.microsoft.com/v1/products/product-ok/submissions/draft/package/operations/op-upload",
    }),
    response(200, { status: "InProgress" }),
    response(200, { status: "Succeeded" }),
    response(202, undefined, {
      location: "https://api.addons.microsoftedge.microsoft.com/v1/products/product-ok/submissions/operations/op-publish",
    }),
    response(200, { status: "Succeeded" }),
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = replies.shift();
    assert.ok(next, `unexpected request: ${url}`);
    return next;
  };
  try {
    const plan = buildPlan({ store: "edge", env: EDGE_ENV, distDir, notes: "Review notes 0.1.0" });
    await executePlan(plan, { env: EDGE_ENV, fetchImpl, sleep: async () => {}, log: () => {} });
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }

  assert.equal(calls.length, 5);
  assert.match(calls[0].url, /\/v1\/products\/product-ok\/submissions\/draft\/package$/);
  assert.equal(calls[0].init.headers.Authorization, "ApiKey decoy-edge-key-EEE");
  assert.equal(calls[0].init.headers["X-ClientID"], "decoy-edge-client-DDD");
  assert.equal(calls[0].init.headers["Content-Type"], "application/zip");
  assert.match(calls[1].url, /operations\/op-upload$/);
  assert.match(calls[2].url, /operations\/op-upload$/);
  assert.match(calls[3].url, /\/v1\/products\/product-ok\/submissions$/);
  assert.equal(calls[3].init.headers["Content-Type"], "text/plain");
  assert.equal(calls[3].init.body, "Review notes 0.1.0");
  assert.match(calls[4].url, /submissions\/operations\/op-publish$/);
});

/** Runs a live plan against canned replies and returns the calls plus the rejection. */
async function runAgainst(store, env, replies) {
  const distDir = tempDist();
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = replies.shift();
    assert.ok(next, `unexpected request: ${url}`);
    return next;
  };
  let error = null;
  try {
    const plan = buildPlan({ store, env, distDir, notes: "Review notes 0.1.0" });
    await executePlan(plan, { env, fetchImpl, sleep: async () => {}, log: (line) => logs.push(line) });
  } catch (caught) {
    error = caught;
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
  return { calls, logs, error, distDir };
}

function assertFirstSubmissionGuidance(error, store, distDir, button) {
  assert.ok(error instanceof ItemNotFoundError, String(error?.stack ?? error));
  assert.equal(error.store, store);
  assert.match(error.message, /the store has no such item/);
  assert.match(error.message, /first submission required/);
  assert.ok(error.message.includes(button), error.message);
  for (const file of [`${store}.zip`, "listing.json", "CHECKLIST.md", "images/"]) {
    assert.ok(error.message.includes(path.join(distDir, "submission", store, file)), `${file}:\n${error.message}`);
  }
  assertNoDecoys(error.message);
}

test("a Chrome item ID the store does not know ends in the first-submission instructions", async () => {
  const notFound = { error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" } };
  const upload = await runAgainst("chrome", CHROME_ENV, [
    response(200, { access_token: "live-access-token-zzz" }),
    response(404, notFound),
  ]);
  assert.equal(upload.calls.length, 2, "nothing is sent after the store says the item does not exist");
  assertFirstSubmissionGuidance(upload.error, "chrome", upload.distDir, "Add new item");
  assert.match(upload.error.message, /CHROME_ITEM_ID/);
  assert.equal(upload.error.message.includes("live-access-token-zzz"), false);

  const status = await runAgainst("chrome", CHROME_ENV, [
    response(200, { access_token: "live-access-token-zzz" }),
    response(200, { uploadState: "UPLOAD_IN_PROGRESS" }),
    response(200, { lastAsyncUploadState: "NOT_FOUND" }),
  ]);
  assert.equal(status.calls.length, 3);
  assertFirstSubmissionGuidance(status.error, "chrome", status.distDir, "Add new item");
});

test("the upload reference's UPLOAD_IN_PROGRESS spelling is polled like IN_PROGRESS", async () => {
  const { calls, error } = await runAgainst("chrome", CHROME_ENV, [
    response(200, { access_token: "live-access-token-zzz" }),
    response(200, { uploadState: "UPLOAD_IN_PROGRESS" }),
    response(200, { lastAsyncUploadState: "SUCCEEDED" }),
    response(200, { state: "PENDING_REVIEW" }),
    response(200, { submittedItemRevisionStatus: { state: "PENDING_REVIEW" } }),
  ]);
  assert.equal(error, null);
  assert.equal(calls.length, 5);
  assert.match(calls[2].url, /:fetchStatus$/);
  assert.match(calls[3].url, /:publish$/);
});

test("an Edge product the store does not know ends in the Partner Center instructions", async () => {
  const unknown = await runAgainst("edge", EDGE_ENV, [response(404, { message: "Product not found" })]);
  assert.equal(unknown.calls.length, 1);
  assertFirstSubmissionGuidance(unknown.error, "edge", unknown.distDir, "Create new extension");

  const location = "https://api.addons.microsoftedge.microsoft.com/v1/products/product-ok/submissions";
  const refused = await runAgainst("edge", EDGE_ENV, [
    response(202, undefined, { location: `${location}/draft/package/operations/op-upload` }),
    response(200, { status: "Succeeded" }),
    response(202, undefined, { location: `${location}/operations/op-publish` }),
    response(200, { status: "Failed", message: "Can't create new extension.", errorCode: "CreateNotAllowed" }),
  ]);
  assert.equal(refused.calls.length, 4);
  assertFirstSubmissionGuidance(refused.error, "edge", refused.distDir, "Create new extension");
  assert.match(refused.error.message, /EDGE_PRODUCT_ID/);
});

test("an Edge failure that is not a missing product stays an ordinary error", async () => {
  const location = "https://api.addons.microsoftedge.microsoft.com/v1/products/product-ok/submissions";
  const { error } = await runAgainst("edge", EDGE_ENV, [
    response(202, undefined, { location: `${location}/draft/package/operations/op-upload` }),
    response(200, { status: "Failed", message: "The version is not higher.", errorCode: "SubmissionValidationError" }),
  ]);
  assert.ok(error instanceof Error && !(error instanceof ItemNotFoundError), String(error));
  assert.match(error.message, /SubmissionValidationError/);
  assert.doesNotMatch(error.message, /first submission/);
});

test("Edge certification notes are retried once as JSON when plain text is refused", async () => {
  const location = "https://api.addons.microsoftedge.microsoft.com/v1/products/product-ok/submissions";
  const { calls, error } = await runAgainst("edge", EDGE_ENV, [
    response(202, undefined, { location: `${location}/draft/package/operations/op-upload` }),
    response(200, { status: "Succeeded" }),
    response(400, { message: "Unsupported body" }),
    response(202, undefined, { location: `${location}/operations/op-publish` }),
    response(200, { status: "Succeeded" }),
  ]);
  assert.equal(error, null);
  assert.equal(calls.length, 5);
  assert.equal(calls[2].init.headers["Content-Type"], "text/plain");
  assert.equal(calls[2].init.body, "Review notes 0.1.0");
  assert.equal(calls[3].url, calls[2].url);
  assert.equal(calls[3].init.headers["Content-Type"], "application/json");
  assert.equal(calls[3].init.headers.Authorization, "ApiKey decoy-edge-key-EEE");
  assert.deepEqual(JSON.parse(calls[3].init.body), { notes: "Review notes 0.1.0" });
  assert.match(calls[4].url, /submissions\/operations\/op-publish$/);
});

test("the Firefox plan runs web-ext sign with secrets only in its environment", async () => {
  const distDir = tempDist();
  try {
    const plan = buildPlan({ store: "firefox", env: AMO_ENV, distDir });
    const output = describePlan(plan, AMO_ENV).join("\n");
    assertNoDecoys(output);
    assert.match(output, /command: web-ext sign --channel=listed/);
    assert.match(output, new RegExp(`--source-dir=${distDir}/firefox`));
    assert.match(output, new RegExp(`--artifacts-dir=${distDir}/submission/firefox/signed`));
    assert.match(output, new RegExp(`--amo-metadata=${distDir}/submission/firefox/amo-metadata\\.json`));
    assert.match(output, /WEB_EXT_API_KEY=<redacted:AMO_API_KEY>/);
    assert.match(output, /WEB_EXT_API_SECRET=<redacted:AMO_API_SECRET>/);
    assert.match(output, /creates the AMO listing on the first --channel=listed run/);
    assert.match(output, /one listed file per version serves desktop and Android/);
    assert.match(output, /keep Firefox for Android selected as a compatible application/);
    assert.match(output, /no separate Android package or signing step/);

    const spawns = [];
    const logs = [];
    const spawnImpl = (command, args, options) => {
      spawns.push({ command, args, env: options.env });
      const child = new EventEmitter();
      setImmediate(() => child.emit("exit", 0));
      return child;
    };
    await executePlan(plan, {
      env: AMO_ENV,
      spawnImpl,
      log: (line) => logs.push(line),
    });
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].command, "web-ext");
    assert.ok(spawns[0].args.includes("--channel=listed"));
    assert.ok(spawns[0].args.includes("--approval-timeout=0"));
    assert.equal(spawns[0].env.WEB_EXT_API_KEY, AMO_ENV.AMO_API_KEY);
    assert.equal(spawns[0].env.WEB_EXT_API_SECRET, AMO_ENV.AMO_API_SECRET);
    assert.equal(spawns[0].args.join(" ").includes(AMO_ENV.AMO_API_SECRET), false);
    assertNoDecoys(logs.join("\n"));
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("the AMO slug comes from the bundle listing and an invalid slug is refused", async () => {
  const distDir = tempDist();
  try {
    writeFileSync(
      path.join(distDir, "submission", "firefox", "listing.json"),
      JSON.stringify({ fields: { slug: "rosebutton-fonts-colors" } }),
    );
    writeFileSync(
      path.join(distDir, "submission", "firefox", "amo-metadata.json"),
      JSON.stringify({ summary: { "en-US": "x" }, categories: ["other"], version: { license: "MIT" } }),
    );
    const plan = buildPlan({ store: "firefox", env: AMO_ENV, distDir });
    const output = describePlan(plan, AMO_ENV).join("\n");
    assert.match(output, /effective slug: rosebutton-fonts-colors/);
    assert.match(output, /add "slug": "rosebutton-fonts-colors"/);

    writeFileSync(
      path.join(distDir, "submission", "firefox", "listing.json"),
      JSON.stringify({ fields: { slug: "not a valid slug" } }),
    );
    const legacy = describePlan(buildPlan({ store: "firefox", env: AMO_ENV, distDir }), AMO_ENV).join("\n");
    assert.match(legacy, /is invalid/);
    await assert.rejects(
      executePlan(buildPlan({ store: "firefox", env: AMO_ENV, distDir }), { env: AMO_ENV, spawnImpl: () => {
        throw new Error("must not spawn");
      } }),
      /is invalid/,
    );
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("the Firefox plan reports whether the signed manifest declares Android support", () => {
  const distDir = tempDist();
  try {
    writeFileSync(
      path.join(distDir, "firefox", "manifest.json"),
      JSON.stringify({ browser_specific_settings: { gecko_android: { strict_min_version: "142.0" } } }),
    );
    const android = describePlan(buildPlan({ store: "firefox", env: AMO_ENV, distDir }), AMO_ENV).join("\n");
    assert.match(android, /declares browser_specific_settings\.gecko_android; AMO will list/);

    writeFileSync(
      path.join(distDir, "firefox", "manifest.json"),
      JSON.stringify({ browser_specific_settings: { gecko: {} } }),
    );
    const desktopOnly = describePlan(buildPlan({ store: "firefox", env: AMO_ENV, distDir }), AMO_ENV).join("\n");
    assert.match(desktopOnly, /does not declare browser_specific_settings\.gecko_android/);
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("web-ext output is forwarded with secrets redacted, including split chunks", async () => {
  const distDir = tempDist();
  const output = new PassThrough();
  const chunks = [];
  output.on("data", (chunk) => chunks.push(String(chunk)));
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit("data", `using ${AMO_ENV.AMO_API_KEY.slice(0, 8)}`);
      child.stdout.emit("data", `${AMO_ENV.AMO_API_KEY.slice(8)} for signing\nok\n`);
      child.stderr.emit("data", `error: ${AMO_ENV.AMO_API_SECRET}\n`);
      child.emit("exit", 0);
    });
    return child;
  };
  try {
    await executePlan(buildPlan({ store: "firefox", env: AMO_ENV, distDir }), {
      env: AMO_ENV,
      spawnImpl,
      log: () => {},
      stdout: output,
      stderr: output,
    });
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
  const text = chunks.join("");
  assertNoDecoys(text);
  assert.match(text, /<redacted>/);
  assert.match(text, /ok/);
});

test("a live Firefox run refuses to start without AMO credentials", async () => {
  const distDir = tempDist();
  try {
    const plan = buildPlan({ store: "firefox", env: {}, distDir });
    await assert.rejects(
      executePlan(plan, { env: {} }),
      (error) => error.message.includes("AMO_API_KEY") && error.message.includes("AMO_API_SECRET"),
    );
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});

test("the CLI is a dry run by default and --store all succeeds without credentials", () => {
  const output = execFileSync(process.execPath, ["tools/publish.mjs", "--store", "all"], {
    cwd: REPO,
    env: { PATH: process.env.PATH },
    encoding: "utf8",
  });
  for (const name of STORE_NAMES) assert.ok(output.includes(name));
  assert.match(output, /mode: dry run \(no request is sent\)/);
  assert.match(output, /command: web-ext sign --channel=listed/);
  assert.doesNotMatch(output, /search/i);
});

test("the CLI refuses a live Edge run without EDGE_PRODUCT_ID and names it", () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, ["tools/publish.mjs", "--store", "edge", "--no-dry-run"], {
        cwd: REPO,
        env: {
          PATH: process.env.PATH,
          EDGE_CLIENT_ID: EDGE_ENV.EDGE_CLIENT_ID,
          EDGE_API_KEY: EDGE_ENV.EDGE_API_KEY,
        },
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      }),
    (error) => {
      assert.equal(error.status, 1);
      assert.match(String(error.stderr), /EDGE_PRODUCT_ID/);
      assert.match(String(error.stderr), /Partner Center/);
      assertNoDecoys(String(error.stdout) + String(error.stderr));
      return true;
    },
  );
});

test("--root and ROSEBUTTONXXT_ROOT move the whole plan, and --dist overrides dist", () => {
  const root = mkdtempSync(path.join(tmpdir(), "rosebutton-root-"));
  const distDir = path.join(root, "custom-dist");
  try {
    writeFileSync(
      path.join(root, "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "rosebutton — fonts & colors", version: "9.9.9" }),
    );
    mkdirSync(path.join(root, "dist", "submission", "chrome"), { recursive: true });
    writeFileSync(path.join(root, "dist", "submission", "chrome", "chrome.zip"), Buffer.from("chrome"));
    mkdirSync(path.join(distDir, "submission", "firefox"), { recursive: true });
    writeFileSync(
      path.join(distDir, "submission", "firefox", "amo-metadata.json"),
      JSON.stringify({ slug: AMO_SLUG, summary: { "en-US": "x" }, categories: ["other"], version: { license: "MIT" } }),
    );

    const fromFlag = execFileSync(
      process.execPath,
      ["tools/publish.mjs", "--store", "chrome", "--root", root],
      { cwd: REPO, env: { PATH: process.env.PATH, ...CHROME_ENV }, encoding: "utf8" },
    );
    assert.match(fromFlag, /rosebutton — fonts & colors 9\.9\.9/);
    assert.match(fromFlag, new RegExp(`${root}/dist`));
    assert.match(fromFlag, new RegExp(`${root}/dist/submission/chrome/chrome\\.zip`));

    const fromEnv = execFileSync(process.execPath, ["tools/publish.mjs", "--store", "chrome"], {
      cwd: REPO,
      env: { PATH: process.env.PATH, ROSEBUTTONXXT_ROOT: root, ...CHROME_ENV },
      encoding: "utf8",
    });
    assert.match(fromEnv, /rosebutton — fonts & colors 9\.9\.9/);
    assert.match(fromEnv, new RegExp(`${root}/dist`));

    const distOverride = execFileSync(
      process.execPath,
      ["tools/publish.mjs", "--store", "firefox", "--root", root, "--dist", distDir],
      { cwd: REPO, env: { PATH: process.env.PATH, ...AMO_ENV }, encoding: "utf8" },
    );
    assert.match(distOverride, new RegExp(`--source-dir=${distDir}/firefox`));
    assert.match(distOverride, new RegExp(`--amo-metadata=${distDir}/submission/firefox/amo-metadata\\.json`));
    assert.match(distOverride, new RegExp(`--artifacts-dir=${distDir}/submission/firefox/signed`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
