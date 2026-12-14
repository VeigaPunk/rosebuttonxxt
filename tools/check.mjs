#!/usr/bin/env node
// Dependency-free repository check: node tools/check.mjs [--root DIR]
//
// 1. Syntax-checks every JavaScript module under src/, test/ and tools/ with
//    `node --check`.
// 2. When store/listing.json and store/listing.md both exist, calls the listing
//    module's consistency function so stale form copy fails before a release.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { repositoryRoot } from "./repo-root.mjs";

const SOURCE_ROOTS = ["src", "test", "tools"];
const SKIP_DIRS = new Set(["dist", "node_modules", "web-ext-artifacts", ".repro-check"]);
const EXTENSIONS = new Set([".js", ".mjs"]);

function collect(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      collect(join(dir, entry.name), files);
    } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) {
      files.push(join(dir, entry.name));
    }
  }
}

/** Every JS/MJS source file the repository check covers, sorted. */
export function sourceFiles(root = repositoryRoot()) {
  const files = [];
  for (const name of SOURCE_ROOTS) {
    const absolute = join(root, name);
    if (existsSync(absolute)) collect(absolute, files);
  }
  return files.sort();
}

/**
 * @param {{ root?: string }} [options]
 * @returns {Promise<{ files: number, failures: Array<{file: string, stderr: string}>,
 *   listing: { ok: boolean, message: string|null } | null }>}
 */
export async function checkRepository(options = {}) {
  const root = repositoryRoot(options);
  const files = sourceFiles(root);
  const failures = [];
  for (const file of files) {
    try {
      execFileSync(process.execPath, ["--check", file], {
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      failures.push({ file, stderr: error.stderr?.toString() ?? String(error.message ?? error) });
    }
  }
  return { root, files: files.length, failures, listing: await checkListing(root) };
}

/**
 * Compares store/listing.md against store/listing.json through the store-listing
 * module. Returns null when the listing source is not present (a source tree
 * without store/ data still passes the syntax check).
 */
async function checkListing(root) {
  const listingFile = join(root, "store", "listing.json");
  const markdownFile = join(root, "store", "listing.md");
  const moduleFile = join(root, "tools", "store-listing.mjs");
  if (!existsSync(listingFile) || !existsSync(markdownFile)) return null;
  if (!existsSync(moduleFile)) {
    return { ok: false, message: "store/listing.md exists but tools/store-listing.mjs is missing" };
  }

  let module;
  try {
    module = await import(pathToFileURL(moduleFile).href);
  } catch (error) {
    return { ok: false, message: `cannot load tools/store-listing.mjs: ${error.message}` };
  }
  if (typeof module.listingMarkdownState !== "function") {
    return { ok: false, message: "tools/store-listing.mjs does not export listingMarkdownState()" };
  }

  const listing =
    typeof module.loadListing === "function"
      ? module.loadListing(listingFile)
      : JSON.parse(readFileSync(listingFile, "utf8"));
  const state = module.listingMarkdownState({ root, listing });
  if (typeof state?.inSync !== "boolean") {
    return { ok: false, message: "listingMarkdownState() did not return { inSync: boolean }" };
  }
  return {
    ok: state.inSync,
    message: state.inSync ? null : "store/listing.md is stale; run `node tools/store-listing.mjs --write`",
  };
}

async function main(argv) {
  let rootOption;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--root") {
      rootOption = argv[++index];
      if (!rootOption) throw new Error("--root needs a value");
    } else if (argument === "--help" || argument === "-h") {
      console.log("Usage: node tools/check.mjs [--root DIR]");
      return;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  const root = repositoryRoot({ root: rootOption });
  const { files, failures, listing } = await checkRepository({ root });
  for (const { file, stderr } of failures) {
    console.error(`FAIL ${relative(root, file)}`);
    if (stderr.trim()) console.error(stderr.trimEnd());
  }
  if (listing) {
    if (listing.ok) {
      console.log("listing: store/listing.md is in sync");
    } else {
      console.error(`FAIL listing: ${listing.message}`);
    }
  }
  const failed = failures.length > 0 || listing?.ok === false;
  console.log(`checked ${files} files, ${failures.length} failed${listing ? ", listing checked" : ""}`);
  process.exitCode = failed ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`check failed: ${error.message}`);
    process.exitCode = 1;
  });
}
