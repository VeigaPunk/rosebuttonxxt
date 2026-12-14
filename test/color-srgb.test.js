import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseColor } from "../src/color/index.js";
import { CSS_NAMED_COLORS, row } from "./color-helpers.test.js";

describe("rebeccapurple through group 1 (CSS sRGB)", () => {
  // CSS Color 4 §6.1 named-color table and §7 (hsl) state these values; typed by hand.
  for (const [id, expected] of [
    ["hex6", "#663399"],
    ["rgb", "rgb(102 51 153)"],
    ["hsl", "hsl(270 50% 40%)"],
  ]) {
    it(`${id} is the value the CSS specification states`, () => {
      assert.equal(row("rebeccapurple", id), expected);
    });
  }

  // Derived by hand from 102 51 153: 0x66 0x33 0x99 are doubled digits 6 3 9; alpha ff;
  // hwb whiteness = 51/255 = 20%, blackness = 1 − 153/255 = 40%.
  for (const [id, expected] of [
    ["hex3", "#639"],
    ["hex4", "#639f"],
    ["hex8", "#663399ff"],
    ["rgb-legacy", "rgb(102, 51, 153)"],
    ["named", "rebeccapurple"],
    ["hwb", "hwb(270 20% 40%)"],
  ]) {
    it(`${id} is derived by hand from the 8-bit values`, () => {
      assert.equal(row("rebeccapurple", id), expected);
    });
  }

  for (const [input, notation] of [
    ["#639", "hex3"],
    ["#639f", "hex4"],
    ["#663399", "hex6"],
    ["#663399ff", "hex8"],
    ["rgb(102 51 153)", "rgb"],
    ["rgb(40% 20% 60%)", "rgb"],
    ["rgba(102 51 153 / 1)", "rgb"],
    ["rgb(102, 51, 153)", "rgb-legacy"],
    ["rgba(102, 51, 153, 1)", "rgb-legacy"],
    ["RebeccaPurple", "named"],
    ["hsl(270 50% 40%)", "hsl"],
    ["hsl(270deg, 50%, 40%)", "hsl"],
    ["hsla(0.75turn 50% 40% / 100%)", "hsl"],
    ["hwb(270 20% 40%)", "hwb"],
  ]) {
    it(`parses ${input} as ${notation} and formats back to #663399`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.notation, notation);
      assert.equal(row(input, "hex6"), "#663399");
    });
  }

  it("covers all 148 CSS named colors", () => {
    assert.equal(CSS_NAMED_COLORS.length, 148);
    for (const name of CSS_NAMED_COLORS) {
      const result = parseColor(name);
      assert.equal(result.ok, true, name);
      if (result.ok) assert.equal(result.notation, "named", name);
    }
  });

  it("formats no name when the color has no exact CSS name", () => {
    assert.equal(row("#663398", "named"), "");
    assert.equal(row("#663398", "hex3"), "#639");
  });

  it("formats alpha in every form that carries it", () => {
    assert.equal(row("#66339980", "rgb"), "rgb(102 51 153 / 0.502)");
    assert.equal(row("#66339980", "rgb-legacy"), "rgba(102, 51, 153, 0.502)");
    assert.equal(row("#66339980", "hsl"), "hsl(270 50% 40% / 0.502)");
    assert.equal(row("#66339980", "hex4"), "#6398");
  });
});
