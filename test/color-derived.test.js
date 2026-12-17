import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { colorsNamed, differenceEuclidean, nearest } from "../src/color/vendor/culori.mjs";
import { displayRgb } from "../src/color/convert.js";
import { formatAll, fromRgba8, parseColor, registry } from "../src/color/index.js";
import { row, text, makeRng, randomInt } from "./color-helpers.test.js";

describe("rebeccapurple through group 6 (derived facts)", () => {
  // Luminance from Chromium's own linear sRGB for #663399 (fixture: 0.132868 0.0331047
  // 0.318547) and the WCAG 2 coefficients, worked by hand:
  //   0.2126·0.132868 + 0.7152·0.0331047 + 0.0722·0.318547 = 0.0749233
  //   against black (0.0749233 + 0.05) / 0.05 = 2.4985 → truncated 2.49:1
  //   against white 1.05 / (0.0749233 + 0.05) = 8.4051 → truncated 8.4:1
  for (const [id, expected] of [
    ["luminance", "0.0749"],
    ["contrast-black", "2.49:1"],
    ["contrast-white", "8.4:1"],
    ["nearest-name", "rebeccapurple"],
  ]) {
    it(`${id} is ${expected}`, () => {
      assert.equal(row("#663399", id), expected);
    });
  }

  it("is format-only", () => {
    const derived = registry.filter((notation) => notation.familyId === "derived");
    assert.deepEqual(derived.map((notation) => notation.id), ["luminance", "contrast-black", "contrast-white", "nearest-name"]);
    assert.equal(derived.every((notation) => notation.parse === undefined), true);
  });

  it("names the nearest CSS color when there is no exact one", () => {
    assert.equal(row("#663398", "named"), "");
    assert.equal(row("#663398", "nearest-name"), "rebeccapurple");
    assert.equal(row("#fefefe", "nearest-name"), "white");
  });

  it("reaches the WCAG extremes for black and white", () => {
    assert.equal(row("black", "contrast-white"), "21:1");
    assert.equal(row("white", "contrast-black"), "21:1");
    assert.equal(row("white", "luminance"), "1");
  });
});

describe("nearest CSS name (precomputed OKLab table)", () => {
  const NAMES = Object.keys(colorsNamed);
  const metric = differenceEuclidean("oklab");
  // A fresh nearest() per query: its internal array is sorted in place on every call.
  const referenceName = (color) => {
    const [r, g, b] = displayRgb(color);
    return nearest(NAMES, metric)({ mode: "rgb", r, g, b }, 1)[0];
  };

  it("matches Culori's nearest() for every CSS named color and a fixed RGB8 sample", () => {
    for (const name of NAMES) {
      const parsed = parseColor(name);
      assert.equal(parsed.ok, true, name);
      assert.equal(text(parsed.color, "nearest-name"), referenceName(parsed.color), name);
    }
    const rng = makeRng(20261217);
    for (let index = 0; index < 512; index += 1) {
      const r = randomInt(rng, 0, 255);
      const g = randomInt(rng, 0, 255);
      const b = randomInt(rng, 0, 255);
      const a = index % 7 === 0 ? randomInt(rng, 0, 255) : 255;
      const color = fromRgba8(r, g, b, a);
      assert.equal(text(color, "nearest-name"), referenceName(color), `rgba8(${r}, ${g}, ${b}, ${a})`);
    }
  });

  it("keeps the same-value CSS aliases in alphabetical order", () => {
    const aliases = [
      ["aqua", "cyan"], ["fuchsia", "magenta"], ["gray", "grey"], ["darkgray", "darkgrey"],
      ["darkslategray", "darkslategrey"], ["dimgray", "dimgrey"], ["lightgray", "lightgrey"],
      ["lightslategray", "lightslategrey"], ["slategray", "slategrey"],
    ];
    for (const [first, second] of aliases) {
      assert.deepEqual(parseColor(first).color, parseColor(second).color, `${first}/${second}`);
      assert.equal(text(fromRgba8(...parseColor(first).color.coordinates.map((v) => Math.round(v * 255))), "nearest-name"), first);
    }
  });

  it("resolves exact non-alias ties alphabetically regardless of call history", () => {
    const tie = parseColor("color(srgb 0.790031797676022 0.790031797676022 0.790031797676022)");
    assert.equal(tie.ok, true);
    assert.equal(text(parseColor("silver").color, "nearest-name"), "silver");
    assert.equal(text(parseColor("lightgray").color, "nearest-name"), "lightgray");
    assert.equal(text(tie.color, "nearest-name"), "lightgray");
  });

  it("returns the same 43 rows on repeated calls and leaves its input untouched", () => {
    const color = fromRgba8(255, 0, 128);
    const snapshot = JSON.stringify(color);
    const first = formatAll(color);
    const second = formatAll(color);
    assert.equal(first.length, 43);
    assert.deepEqual(second, first);
    assert.equal(JSON.stringify(color), snapshot);
  });
});
