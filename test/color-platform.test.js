import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseColor } from "../src/color/index.js";
import { row } from "./color-helpers.test.js";

describe("rebeccapurple through group 5 (platform code)", () => {
  // Chromium cannot express these; derived by hand from 102 51 153 = 0x66 0x33 0x99 =
  // 0.4 0.2 0.6, opaque alpha 0xFF = 1.
  for (const [id, expected] of [
    ["android-argb", "#FF663399"],
    ["compose", "Color(0xFF663399)"],
    ["swiftui", "Color(red: 0.4, green: 0.2, blue: 0.6, opacity: 1)"],
    ["glsl-vec3", "vec3(0.4, 0.2, 0.6)"],
    ["glsl-vec4", "vec4(0.4, 0.2, 0.6, 1.0)"],
  ]) {
    it(`${id} is ${expected}`, () => {
      assert.equal(row("#663399", id), expected);
    });
  }

  for (const [input, notation] of [
    ["Color(0xFF663399)", "compose"],
    ["Color(0xff663399)", "compose"],
    ["Color(red: 0.4, green: 0.2, blue: 0.6, opacity: 1)", "swiftui"],
    ["Color(.sRGB, red: 0.4, green: 0.2, blue: 0.6)", "swiftui"],
    ["vec3(0.4, 0.2, 0.6)", "glsl-vec3"],
    ["vec4(.4, .2, .6, 1.)", "glsl-vec4"],
  ]) {
    it(`parses ${input} as ${notation} back to #663399`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.notation, notation);
      assert.equal(row(input, "hex6"), "#663399");
    });
  }

  it("reads Compose's leading byte as alpha", () => {
    assert.equal(row("Color(0x80663399)", "hex8"), "#66339980");
  });

  it("leaves #AARRGGBB to CSS, which reads it as #RRGGBBAA", () => {
    const result = parseColor("#FF663399");
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.notation, "hex8");
  });

  for (const input of ["vec3(0.4, 0.2)", "vec4(0.4, 0.2, 0.6)", "vec3(1.5, 0.2, 0.6)", "Color(red: 2, green: 0, blue: 0)"]) {
    it(`rejects ${input}`, () => {
      assert.equal(parseColor(input).ok, false);
    });
  }
});
