// One place that answers "which repository root?" for every release tool and
// test, so a fixture checkout can be built without copying the tooling.
//
//   import { repositoryRoot } from "./repo-root.mjs";
//   const root = repositoryRoot({ root: argv.root });
//
// Resolution order: an explicit `root` option, the ROSEBUTTONXXT_ROOT
// environment variable, then the repository this module ships in. Every result
// is an absolute path.

import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository this module ships in: the parent of tools/. */
export const DEFAULT_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Alias for callers that want the checked-out repository without options. */
export const ROOT = DEFAULT_ROOT;

/**
 * @param {{ root?: string }} [options]
 * @returns {string} absolute repository root
 */
export function repositoryRoot(options = {}) {
  const explicit = options?.root;
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== "string" || explicit.trim() === "") {
      throw new TypeError("root must be a non-empty path string");
    }
    return path.resolve(explicit);
  }
  const fromEnv = process.env.ROSEBUTTONXXT_ROOT;
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return path.resolve(fromEnv);
  return DEFAULT_ROOT;
}
