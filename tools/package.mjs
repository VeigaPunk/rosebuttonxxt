// Release orchestration: build the three store packages, verify that a second
// build is byte-identical, write the per-store submission bundles, validate the
// result, and write the checksum manifest.
//
//   npm run release
//   node tools/package.mjs --root /path/to/checkout --out dist --allow-missing-media
//
// Output:
//   dist/<target>/                     unpacked extension trees
//   dist/<target>.zip                  upload artifacts (Firefox's zip is signed by AMO)
//   dist/submission/<store>/           zip + listing.json + images + CHECKLIST.md
//   dist/release.json                  versions, sizes and SHA-256 hashes
//   dist/SHA256SUMS                    plain-text checksums for the zips
//
// AMO takes one file per version. firefox.zip carries gecko_android and serves
// Firefox desktop and Android; the no-sidebar Android manifest is sideload-only.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { RELEASE_TARGET_NAMES, targets as targetInfo } from "./browser-targets.mjs";
import { build } from "./build.mjs";
import { repositoryRoot } from "./repo-root.mjs";
import { STORE_NAMES, bundleListing, checklistLines, listingMarkdownState, loadListing } from "./store-listing.mjs";
import { validateDist } from "./validate-packages.mjs";

/** Development paths that must never leak into a store package. */
const FORBIDDEN_PREFIXES = [
  "test/",
  "tools/",
  "store/",
  "docs/",
  "node_modules/",
  ".git/",
  "dist/",
  ".github/",
];

/**
 * Builds every target into `outDir`, writes the submission bundles, checks the
 * archives and bundles are reproducible, validates the result, and writes
 * `release.json` plus `SHA256SUMS`.
 *
 * @param {{
 *   root?: string,
 *   outDir?: string,
 *   distDir?: string,
 *   listing?: object,
 *   allowMissingMedia?: boolean,
 *   runWebExt?: boolean,
 *   verifyReproducible?: boolean
 * }} [options]
 */
export async function packageRelease(options = {}) {
  const root = repositoryRoot(options);
  const outDir = path.resolve(options.outDir ?? options.distDir ?? path.join(root, "dist"));
  const allowMissingMedia = options.allowMissingMedia ?? false;
  const runWebExt = options.runWebExt ?? true;
  const verifyReproducible = options.verifyReproducible ?? true;
  mkdirSync(outDir, { recursive: true });
  // Remove artifacts produced by older experimental Android packaging. The
  // explicit sideload build may leave dist/firefox-android/ unpacked, never a zip.
  rmSync(path.join(outDir, "firefox-android.zip"), { force: true });

  const listing = options.listing ?? loadListing(path.join(root, "store", "listing.json"));
  if (!listingMarkdownState({ root, listing }).inSync) {
    throw new Error("store/listing.md is stale; run `node tools/store-listing.mjs --write` and commit the result");
  }
  const results = await build({ root, outDir, targets: [...RELEASE_TARGET_NAMES] });

  for (const result of results) {
    for (const file of result.files) {
      if (FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix))) {
        throw new Error(`${result.target}: development path leaked into the package: ${file}`);
      }
    }
    if (!result.files.includes("manifest.json")) {
      throw new Error(`${result.target}: the package has no manifest.json`);
    }
  }

  const bundles = writeBundles({ root, outDir, listing });

  if (verifyReproducible) {
    const scratch = path.join(outDir, ".repro-check");
    rmSync(scratch, { recursive: true, force: true });
    try {
      const second = await build({ root, outDir: scratch, targets: [...RELEASE_TARGET_NAMES] });
      for (let index = 0; index < results.length; index += 1) {
        if (results[index].sha256 !== second[index].sha256) {
          throw new Error(`${results[index].target}: two consecutive builds produced different zips`);
        }
      }
      const secondBundles = writeBundles({ root, outDir: scratch, listing });
      for (let index = 0; index < bundles.length; index += 1) {
        const left = bundleHashes(bundles[index].dir);
        const right = bundleHashes(secondBundles[index].dir);
        const names = new Set([...left.keys(), ...right.keys()]);
        for (const name of names) {
          if (left.get(name) !== right.get(name)) {
            throw new Error(`${bundles[index].store}: two consecutive bundles differ at ${name}`);
          }
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  const version = JSON.parse(readFileSync(path.join(outDir, "chrome", "manifest.json"), "utf8")).version;
  if (version !== listing.version) {
    throw new Error(`manifest version ${version} does not match store/listing.json version ${listing.version}`);
  }
  const screenshots = screenshotList(root);
  const artifacts = results.map((result) => ({
    target: result.target,
    store: targetInfo[result.target].store,
    zip: `${result.target}.zip`,
    bytes: result.zipBytes,
    sha256: result.sha256,
    files: result.files.length,
    unpacked: `${result.target}/`,
  }));

  const release = {
    generatedBy: "tools/package.mjs",
    version,
    targets: artifacts,
    submission: bundles.map((bundle) => ({
      store: bundle.store,
      dir: `submission/${bundle.store}/`,
      package: `submission/${bundle.store}/${bundle.package}`,
      listing: `submission/${bundle.store}/listing.json`,
      checklist: `submission/${bundle.store}/CHECKLIST.md`,
      images: bundle.images,
      missingImages: bundle.missingImages,
    })),
    screenshots,
  };
  const releasePath = path.join(outDir, "release.json");
  writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);

  const sums = artifacts.map((artifact) => `${artifact.sha256}  ${artifact.zip}`).join("\n");
  writeFileSync(path.join(outDir, "SHA256SUMS"), `${sums}\n`);

  const validation = validateDist({
    root,
    distDir: outDir,
    runWebExt,
    listing,
    allowMissingMedia,
  });
  for (const warning of validation.warnings) console.warn(`warning: ${warning}`);
  if (validation.errors.length > 0) {
    for (const error of validation.errors) console.error(`error: ${error}`);
    throw new Error(`package validation failed with ${validation.errors.length} error(s)`);
  }
  const lint = validation.results.find((result) => result.target === "firefox-lint");
  const lintState = !runWebExt ? "disabled" : lint?.skipped ? `skipped: ${lint.skipped}` : "ok";
  console.log(`validation: passed (${RELEASE_TARGET_NAMES.length} packages, ${STORE_NAMES.length} store bundles; web-ext lint ${lintState})`);

  return { root, outDir, version, artifacts, bundles, releasePath };
}

/**
 * Writes dist/submission/<store>/ for every store: the exact package zip, the
 * form fields as listing.json, the images that store takes, and a checklist.
 *
 * Missing artwork is not an error here: `images/` is still created, the missing
 * files are recorded, and the validator classifies them as missing media (an
 * error unless `allowMissingMedia` is set).
 *
 * @param {{ root: string, outDir: string, listing: object }} options
 */
export function writeBundles({ root, outDir, listing }) {
  const submissionRoot = path.join(outDir, "submission");
  rmSync(submissionRoot, { recursive: true, force: true });
  const bundles = [];
  for (const store of STORE_NAMES) {
    const dir = path.join(submissionRoot, store);
    mkdirSync(path.join(dir, "images"), { recursive: true });
    const zip = path.join(outDir, `${store}.zip`);
    if (!existsSync(zip)) throw new Error(`cannot bundle ${store}: ${zip} is missing`);
    copyFileSync(zip, path.join(dir, `${store}.zip`));

    const bundle = bundleListing(listing, store);
    writeFileSync(path.join(dir, "listing.json"), `${JSON.stringify(bundle, null, 2)}\n`);

    const copied = new Set();
    const missing = [];
    for (const image of bundle.fields.images) {
      if (copied.has(image.name)) continue;
      const source = path.resolve(root, image.source);
      if (!existsSync(source)) {
        missing.push({ role: image.role, source: image.source, name: image.name });
        continue;
      }
      copyFileSync(source, path.join(dir, "images", image.name));
      copied.add(image.name);
    }

    let checklist = checklistLines(listing, store);
    if (store === "firefox") {
      // The checklist promises amo-metadata.json for `web-ext sign`; the listing
      // module owns its shape (translated name/summary, categories keyed by app,
      // license on the version object) so it cannot drift from listing.json.
      const metadata = bundle.fields.amoMetadata;
      if (!metadata) throw new Error("firefox: bundleListing(...).fields.amoMetadata is missing");
      writeFileSync(path.join(dir, "amo-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);
      checklist += `\n${androidChecklistNote()}\n`;
    }
    writeFileSync(path.join(dir, "CHECKLIST.md"), checklist);

    bundles.push({
      store,
      dir,
      package: `${store}.zip`,
      images: copied.size,
      missingImages: missing,
      listingSha256: sha256File(path.join(dir, "listing.json")),
      checklistSha256: sha256File(path.join(dir, "CHECKLIST.md")),
    });
  }
  return bundles;
}

function androidChecklistNote() {
  return [
    "## Firefox for Android",
    "",
    "- AMO takes one file per add-on version: upload `firefox.zip`, not a separate Android zip.",
    "  Its manifest contains `sidebar_action` for desktop and `gecko_android.strict_min_version` 142.0.",
    "  Keep Firefox for Android selected as a compatible application when uploading by hand; the same listed file serves both.",
    "- For sideload and end-to-end runs only, `node tools/build.mjs --target firefox-android` writes the unpacked",
    "  no-sidebar Android tree. It never produces an Android release archive.",
  ].join("\n");
}

function bundleHashes(dir) {
  const hashes = new Map();
  const walk = (relative) => {
    for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else hashes.set(child, sha256File(path.join(dir, child)));
    }
  };
  walk("");
  return hashes;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function screenshotList(root) {
  const dir = path.join(root, "store", "screenshots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
    .map((entry) => `store/screenshots/${entry.name}`)
    .sort();
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function main(argv) {
  const options = {
    root: undefined,
    outDir: undefined,
    allowMissingMedia: false,
    runWebExt: true,
    verifyReproducible: true,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--root") {
      options.root = argv[++index];
      if (!options.root) throw new Error("--root needs a value");
    } else if (argument === "--out") {
      options.outDir = argv[++index];
      if (!options.outDir) throw new Error("--out needs a value");
    } else if (argument === "--allow-missing-media") {
      options.allowMissingMedia = true;
    } else if (argument === "--no-web-ext") {
      options.runWebExt = false;
    } else if (argument === "--no-repro-check") {
      options.verifyReproducible = false;
    } else if (argument === "--help" || argument === "-h") {
      console.log(
        "Usage: node tools/package.mjs [--root DIR] [--out DIR] [--allow-missing-media] [--no-web-ext] [--no-repro-check]",
      );
      return;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  const { root, outDir, version, artifacts, bundles, releasePath } = await packageRelease(options);
  console.log(`rosebutton ${version}`);
  for (const artifact of artifacts) {
    console.log(
      `${artifact.target.padEnd(15)} ${path.join(outDir, artifact.zip)} (${artifact.files} files, ${formatBytes(artifact.bytes)})\n                ${artifact.sha256}`,
    );
  }
  for (const bundle of bundles) {
    const missing = bundle.missingImages.length > 0 ? `, ${bundle.missingImages.length} missing images` : "";
    console.log(`bundle          ${path.relative(root, bundle.dir)}/ (${bundle.images} images${missing})`);
  }
  console.log(`checksums: ${path.relative(root, releasePath)}`);
  console.log(`targets: ${RELEASE_TARGET_NAMES.join(", ")}`);
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`release failed: ${error.message}`);
    process.exitCode = 1;
  });
}
