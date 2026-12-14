#!/usr/bin/env node
// Compatibility entry for the panel end-to-end check.
//
// This used to assemble a disposable extension with contract-shaped fake src/color, src/font
// and background modules and inspect the panel page directly. That check is gone: the panel is
// now verified only through the real extension, the real toolbar action, the real picker and
// the real side panel. All of that lives in tools/e2e/flow-chromium.mjs, so this file forwards
// to it instead of duplicating the driver or keeping a second, weaker panel check.
//
//   node tools/e2e/panel-chromium.mjs                 # same as flow-chromium.mjs
//   node tools/e2e/panel-chromium.mjs --only F2,F3    # harness development, never exits 0
//   ROSEBUTTON_BROWSER=/usr/bin/microsoft-edge-stable node tools/e2e/panel-chromium.mjs
//
// The old --source option is gone: the flow always builds the worktree with tools/build.mjs
// into /fast/scratch/rosebuttonxxt-surface/flow/dist-chromium and loads that build.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FLOW = join(HERE, "flow-chromium.mjs");
const args = process.argv.slice(2);
const env = { ...process.env };

const onlyIndex = args.indexOf("--only");
if (onlyIndex >= 0) {
  env.ROSEBUTTON_FLOW_ONLY = args[onlyIndex + 1] ?? "";
} else if (args.length > 0) {
  process.stderr.write(`[panel-chromium] forwarding to flow-chromium.mjs; unsupported arguments ignored: ${args.join(" ")}\n`);
}

const result = spawnSync(process.execPath, [FLOW], { stdio: "inherit", env });
process.exit(result.status ?? 1);
