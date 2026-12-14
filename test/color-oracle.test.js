// The CSS Color 4 sample code (fixtures/color/css-sample-code.json) as the independent oracle
// for conversions and gamut membership. The fixture is local to this worktree; nothing here
// reads the original read-only tree at run time.
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { colorIn, GAMUT_TOLERANCE } from "../src/color/convert.js";
import { formatAll, fromRgba8, parseColor } from "../src/color/index.js";
import { SPACE } from "./color-helpers.test.js";

const oracle = JSON.parse(readFileSync(new URL("./fixtures/color/css-sample-code.json", import.meta.url), "utf8"));
const rebecca = fromRgba8(102, 51, 153);
const reference = oracle.reference.values;

function ours(color, id) {
  return colorIn(color, SPACE[id]).coordinates.map((value) => value ?? 0);
}

/** Fixed-decimal formatting of one sample-code channel (the core's own text helper contract). */
function num(value, digits = 4) {
  const text = value.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return text === "-0" ? "0" : text;
}

function channel(value, digits = 4) {
  return value === null ? "none" : num(value, digits);
}

describe("conversions of #663399 against the CSS Color 4 sample code", () => {
  // D65-based spaces: same matrices as the sample code, agreement to float rounding.
  for (const id of ["oklab", "oklch", "color-srgb", "color-srgb-linear", "color-display-p3", "color-a98-rgb", "color-xyz-d65"]) {
    it(`${id}: every channel within 1e-9`, () => {
      ours(rebecca, id).forEach((value, i) => {
        assert.ok(Math.abs(value - reference[id][i]) <= 1e-9, `channel ${i}: ${value} vs ${reference[id][i]}`);
      });
    });
  }

  // D50-based spaces: Culori converts sRGB to XYZ-D50 with one precombined matrix
  // (culori/src/xyz50/convertRgbToXyz50.js, 0.436065742824811 …) derived before the spec's
  // sRGB and Bradford matrices were "recalculated for 64-bit precision". Measured 2026-12-13:
  //   xyz-d50  Culori 0.116266853 0.072604914 0.232537949, sample code 0.116266844 0.072604917
  //            0.232537952 → gap 9.1e-9
  //   prophoto gap 1.9e-8;  lab gap 9.2e-6;  lch gap 6.4e-6 (Lab amplifies the XYZ gap ~1000×).
  // Each tolerance is about 10× its gap. What a user sees is checked below: the printed text.
  for (const [id, tolerance] of [
    ["color-xyz-d50", 1e-7],
    ["color-prophoto-rgb", 2e-7],
    ["lab", 1e-4],
    ["lch", 1e-4],
  ]) {
    it(`${id}: every channel within ${tolerance} (Culori's older D50 matrix)`, () => {
      ours(rebecca, id).forEach((value, i) => {
        assert.ok(Math.abs(value - reference[id][i]) <= tolerance, `channel ${i}: ${value} vs ${reference[id][i]}`);
      });
    });
  }

  // The D50 gap must not reach the printed digits: each row's text equals the sample-code
  // values formatted at that row's own precision (lab/lch 4 decimals, color() 5).
  const D50_ROWS = [
    ["lab", (v) => `lab(${v.map((x) => channel(x, 4)).join(" ")})`],
    ["lch", (v) => `lch(${[v[0], v[1]].map((x) => channel(x, 4)).join(" ")} ${channel(v[2] === null ? null : v[2] % 360, 4)})`],
    ["color-prophoto-rgb", (v) => `color(prophoto-rgb ${v.map((x) => channel(x, 5)).join(" ")})`],
    ["color-xyz-d50", (v) => `color(xyz-d50 ${v.map((x) => channel(x, 5)).join(" ")})`],
  ];
  // The one case where the D50 gap reaches a printed digit (7 colors × 4 rows checked): #0000ff
  // has LCh chroma 131.2014771995 in Culori and 131.2014480890 in the sample code, either side
  // of the 4-decimal rounding point. Recorded, not tolerated: any other difference fails.
  const LAST_DIGIT_DIFFERS = {
    "#0000ff lch": { printed: "lch(29.5683 131.2015 301.3643)", sampleCode: "lch(29.5683 131.2014 301.3643)" },
  };
  for (const { hex, values } of oracle.printed) {
    for (const [id, write] of D50_ROWS) {
      it(`${hex}: ${id} prints the sample code's value`, () => {
        const result = parseColor(hex);
        assert.equal(result.ok, true, hex);
        if (!result.ok) return;
        const printed = formatAll(result.color).find((entry) => entry.id === id)?.text;
        const sampleCode = write(values[id]);
        const known = LAST_DIGIT_DIFFERS[`${hex} ${id}`];
        if (known === undefined) assert.equal(printed, sampleCode);
        else assert.deepEqual({ printed, sampleCode }, known);
      });
    }
  }

  // CSS Color 4 now defines rec2020 with the BT.1886 power 2.4 ("Clarified the rec2020 transfer
  // function, citing BT.2020-2"); Culori 4.0.2 and Chromium 155 still use the BT.2020 OETF, and
  // the row follows what browsers render. #663399, measured 2026-12-13:
  //   sample code 0.395695 0.270162 0.597360 | Culori 0.304595 0.168170 0.530862
  //   Chromium    0.304606 0.16815  0.530823  (checked in color-css.test.js at 1e-4).
  // This pin fails if a Culori upgrade changes the transfer function users paste.
  it("color-rec2020: Culori's BT.2020 transfer is unchanged (pinned at 1e-6)", () => {
    const pinned = [0.30459450273703403, 0.1681700712719576, 0.5308624830587296];
    ours(rebecca, "color-rec2020").forEach((value, i) => {
      assert.ok(Math.abs(value - pinned[i]) <= 1e-6, `channel ${i}: ${value} vs ${pinned[i]}`);
    });
  });
});

describe("inGamut against the sample code's channel ranges", () => {
  // Each corpus color carries the sample code's largest excursion outside [0, 1] per gamut
  // (rec2020 in linear light). The generator dropped any within a decade of the tolerance.
  const ROW_OF = {
    "color-srgb": "color-srgb", "color-display-p3": "color-display-p3", "color-a98-rgb": "color-a98-rgb",
    "color-prophoto-rgb": "color-prophoto-rgb", "color-rec2020-linear": "color-rec2020",
  };

  it(`agrees on all ${oracle.corpus.length} corpus colors in every bounded gamut, and hex6 follows sRGB`, () => {
    const disagreements = [];
    for (const { space, coordinates, outside } of oracle.corpus) {
      const color = { space, coordinates, alpha: 1 };
      const rows = Object.fromEntries(formatAll(color).map((entry) => [entry.id, entry.inGamut]));
      for (const [gamut, excursion] of Object.entries(outside)) {
        const expected = excursion <= GAMUT_TOLERANCE;
        if (rows[ROW_OF[gamut]] !== expected) disagreements.push(`${space}(${coordinates.join(" ")}) ${gamut} ${excursion}`);
      }
      if (rows.hex6 !== outside["color-srgb"] <= GAMUT_TOLERANCE) disagreements.push(`${space}(${coordinates.join(" ")}) hex6`);
    }
    assert.deepEqual(disagreements, []);
  });

  it("the corpus reaches both sides of each boundary, lightness 0 and 1, and the sRGB primaries", () => {
    const inside = (g) => oracle.corpus.filter((color) => color.outside[g] === 0).length;
    const outsideCount = (g) => oracle.corpus.filter((color) => color.outside[g] > 1e-5).length;
    for (const g of Object.keys(ROW_OF)) {
      assert.ok(inside(g) > 50, g);
      assert.ok(outsideCount(g) > 50, g);
    }
    const nearEdge = oracle.corpus.filter((color) => color.outside["color-srgb"] > 0 && color.outside["color-srgb"] <= 2e-4).length;
    assert.ok(nearEdge > 50);
    assert.ok(oracle.corpus.some((color) => color.space === "oklch" && color.coordinates[0] === 0));
    assert.ok(oracle.corpus.some((color) => color.space === "oklch" && color.coordinates[0] === 1));
    // Pure sRGB primaries lie inside Adobe RGB and ProPhoto; white lies inside every gamut.
    // Even the sample code puts sRGB red 3.9e-8 and blue 2.2e-8 outside Adobe RGB: the two
    // spaces share those primaries, and the published matrices are rounded.
    const primary = (rgb) => oracle.corpus.find((color) => color.space === "rgb" && color.coordinates.join() === rgb.join());
    for (const rgb of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]]) {
      assert.ok(primary(rgb).outside["color-a98-rgb"] < 1e-7);
      assert.ok(primary(rgb).outside["color-prophoto-rgb"] < 1e-7);
    }
    assert.ok(Object.values(primary([1, 1, 1]).outside).every((excursion) => excursion < 1e-15));
  });
});
