import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatAll, fromRgba8, parseColor, registry } from "../src/color/index.js";
import { row } from "./color-helpers.test.js";

describe("hex skeleton", () => {
  it("round-trips 256 sampled six-digit values byte-identically, twice", () => {
    const inputs = Array.from({ length: 256 }, (_, i) => `#${((i * 0x010307 + i * 0x4b) & 0xffffff).toString(16).padStart(6, "0")}`);
    const first = inputs.map((hex) => row(hex, "hex6"));
    const second = first.map((hex) => row(hex, "hex6"));
    assert.deepEqual(first, inputs);
    assert.deepEqual(second, first);
    assert.equal(new Set(inputs).size, 256);
  });
});

describe("public surface", () => {
  it("formatAll returns one row per registry entry, in registry order", () => {
    const rows = formatAll(fromRgba8(102, 51, 153));
    assert.deepEqual(rows.map((entry) => entry.id), registry.map((entry) => entry.id));
    assert.equal(new Set(rows.map((entry) => entry.id)).size, rows.length);
  });

  it("registry is read-only", () => {
    assert.equal(Object.isFrozen(registry), true);
    assert.equal(registry.every((notation) => Object.isFrozen(notation)), true);
  });

  it("fromRgba8 is the picker entry point: 8-bit channels, alpha defaults to opaque", () => {
    assert.deepEqual(fromRgba8(102, 51, 153), { space: "rgb", coordinates: [0.4, 0.2, 0.6], alpha: 1 });
    assert.equal(formatAll(fromRgba8(102, 51, 153, 128)).find((entry) => entry.id === "hex8")?.text, "#66339980");
  });

  it("reports typed failures instead of throwing", () => {
    assert.deepEqual(pickFailure(parseColor("   ")), { ok: false, error: { kind: "empty" } });
    assert.deepEqual(pickFailure(parseColor("not a color")), { ok: false, error: { kind: "unrecognized" } });
    assert.deepEqual(pickFailure(parseColor("#12345")), { ok: false, error: { kind: "invalid" } });
    assert.deepEqual(pickFailure(parseColor("rgb(1 2)")), { ok: false, error: { kind: "invalid" } });
    // Culori 4.0.2 throws on a number with an unknown unit; parseColor must not.
    assert.deepEqual(pickFailure(parseColor("rgb(1px 2 3)")), { ok: false, error: { kind: "invalid" } });
    assert.deepEqual(pickFailure(parseColor("hsl(0e)")), { ok: false, error: { kind: "invalid" } });
  });

  it("parsed colors are JSON-only", () => {
    const result = parseColor("rgb(102 51 153 / none)");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(JSON.parse(JSON.stringify(result.color)), result.color);
  });
});

function pickFailure(result) {
  assert.equal(result.ok, false);
  return { ok: result.ok, error: { kind: result.error.kind } };
}
