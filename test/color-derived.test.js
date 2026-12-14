import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registry } from "../src/color/index.js";
import { row } from "./color-helpers.test.js";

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
