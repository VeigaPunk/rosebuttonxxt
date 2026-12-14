import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { colorIn } from "../src/color/convert.js";
import { formatAll as formatRows, fromRgba8, parseColor, registry } from "../src/color/index.js";
import { row, SPACE } from "./color-helpers.test.js";

const chromium = JSON.parse(readFileSync(new URL("./fixtures/color/chromium.json", import.meta.url), "utf8"));

/**
 * Per-space tolerance against Chromium 155 on #663399. Each is twice the largest channel
 * difference measured on 2026-12-13, rounded up to one significant digit, and never below 1e-4.
 * Chromium serialises 6 significant digits, and on lab/lch/oklch/a98 it is the outlier: the CSS
 * sample code (color-oracle.test.js, 1e-9 or the stated D50 gap) and ColorAide 8.17.2 agree with
 * this module, not with Chromium. Measured gaps:
 *   lab 9.997e-3   (Culori 32.39272 38.42300 −47.69113; Chromium 32.3916 38.433 −47.6928)
 *   lch 7.564e-3   (Culori C 61.24354 h 308.85713;      Chromium 61.2511 308.863)
 *   oklch 8.012e-3 (hue: Culori 303.37299; Chromium 303.381; their oklab a/b differ 1.9e-5)
 *   a98-rgb 1.769e-4 (Culori 0.358004 0.212317 0.584343; Chromium 0.358142 0.212392 0.58452)
 *   rec2020 3.948e-5, xyz-d65 4.332e-5, prophoto 3.821e-5, display-p3 3.616e-5,
 *   oklab 1.914e-5, xyz-d50 4.914e-6, srgb-linear 3.216e-7, srgb 0.
 */
const CHROMIUM_TOLERANCE = {
  lab: 2e-2, lch: 2e-2, oklch: 2e-2, "color-a98-rgb": 4e-4,
  oklab: 1e-4, "color-srgb": 1e-4, "color-srgb-linear": 1e-4, "color-display-p3": 1e-4,
  "color-prophoto-rgb": 1e-4, "color-rec2020": 1e-4, "color-xyz-d50": 1e-4, "color-xyz-d65": 1e-4,
};

const rebecca = fromRgba8(102, 51, 153);
const values = Object.entries(chromium.values);

describe("rebeccapurple through group 2 against Chromium", () => {
  it("covers every group 2 notation", () => {
    const group = registry.filter((notation) => notation.familyId === "css-wide").map((notation) => notation.id);
    assert.deepEqual(values.map(([id]) => id), group);
    assert.equal(chromium.source, "#663399");
  });

  for (const [id, { channels, computed }] of values) {
    const tolerance = CHROMIUM_TOLERANCE[id];
    it(`${id}: every channel within ${tolerance} of Chromium's ${computed}`, () => {
      const ours = colorIn(rebecca, SPACE[id]).coordinates;
      ours.forEach((value, i) => {
        assert.ok(Math.abs(value - channels[i]) <= tolerance, `channel ${i}: ${value} vs ${channels[i]}`);
      });
    });
  }

  for (const [id] of values) {
    it(`${id} text parses back to exactly #663399`, () => {
      const written = row("#663399", id);
      const parsed = parseColor(written);
      assert.equal(parsed.ok, true, written);
      if (parsed.ok) assert.equal(parsed.notation, id, written);
      assert.equal(row(written, "hex6"), "#663399");
    });
  }
});

describe("group 2 syntax", () => {
  for (const [input, notation] of [
    ["lab(32.39% 30.74% -38.15%)", "lab"],
    ["lch(32.39 61.24 308.86deg / 50%)", "lch"],
    ["oklab(44.03% 0.0882 -0.1339)", "oklab"],
    ["oklch(0.44 0.16 303.37 / none)", "oklch"],
    ["color(display-p3 0.3737 0.2103 0.5791)", "color-display-p3"],
    ["color(xyz 0.1241 0.0749 0.3093)", "color-xyz-d65"],
    ["COLOR(SRGB 40% 20% 60%)", "color-srgb"],
  ]) {
    it(`parses ${input} as ${notation}`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.notation, notation);
    });
  }

  it("keeps wide-gamut values exact and flags their gamut", () => {
    const result = parseColor("color(display-p3 1 0 0)");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const rows = Object.fromEntries(formatRows(result.color).map((entry) => [entry.id, entry]));
    assert.deepEqual(pick(rows["color-display-p3"], ["text", "inGamut"]), { text: "color(display-p3 1 0 0)", inGamut: true });
    assert.equal(rows["color-srgb"].inGamut, false);
    assert.equal(rows["color-a98-rgb"].inGamut, false);
    // P3's red primary (x 0.680, y 0.320) lies just outside Rec. 2020's red–green edge
    // (y 0.318 at x 0.680; blue −0.0054) and on ProPhoto's (y = 1 − x; blue −0.020 after
    // the D65→D50 adaptation), so neither contains it.
    assert.equal(rows["color-rec2020"].inGamut, false);
    assert.equal(rows["color-prophoto-rgb"].inGamut, false);
    assert.equal(rows.oklch.inGamut, true);
    assert.equal(rows["color-xyz-d65"].inGamut, true);
  });

  it("reads its own display-p3 text of an sRGB edge color back unchanged", () => {
    // #0000c2 in display-p3 comes back −7e-16 outside sRGB; that noise must neither flag it
    // nor trigger gamut mapping (a chroma bisection would turn it into #0022ae).
    const written = row("#0000c2", "color-display-p3");
    assert.equal(row(written, "hex6"), "#0000c2");
    const result = parseColor(written);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(formatRows(result.color).find((entry) => entry.id === "hex6")?.inGamut, true);
  });

  it("flags an interior color as in gamut everywhere", () => {
    const result = parseColor("color(display-p3 0.8 0.3 0.2)");
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(formatRows(result.color).every((entry) => entry.inGamut), true);
  });
});

function pick(value, keys) {
  return Object.fromEntries(keys.map((key) => [key, value?.[key]]));
}
