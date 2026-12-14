import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseColor } from "../src/color/index.js";
import { row } from "./color-helpers.test.js";

describe("rebeccapurple through group 3 (numeric)", () => {
  // Chromium has no syntax for these. Derived by hand from 102 51 153 (= 0.4 0.2 0.6):
  //   hsv: max 0.6, min 0.2 → h 270, s (0.6 − 0.2) / 0.6 = 66.67%, v 60%
  //   cmyk: k = 1 − 0.6 = 40%; c = (1 − 0.4 − 0.4) / 0.6 = 33.33%; m = (1 − 0.2 − 0.4) / 0.6
  //         = 66.67%; y = (1 − 0.6 − 0.4) / 0.6 = 0%
  // OKHSL/OKHSV: Björn Ottosson's reference colorconversion.js (bottosson.github.io
  //   misc/colorpicker, run on 102 51 153) gives okhsl h 0.842703 turn = 303.37°, s 0.729156,
  //   l 0.353279 and okhsv s 0.805715, v 0.608248. ColorAide 8.17.2 agrees on okhsl but gives
  //   okhsv s 0.805236, v 0.608251 (it differs from the reference by 4.8e-4 in s).
  for (const [id, expected] of [
    ["hex-0x", "0x663399"],
    ["tuple-8bit", "102, 51, 153"],
    ["tuple-float", "0.4000, 0.2000, 0.6000"],
    ["hsv", "hsv(270 66.67% 60%)"],
    ["okhsl", "okhsl(303.373 72.9156% 35.3279%)"],
    ["okhsv", "okhsv(303.373 80.5715% 60.8248%)"],
    ["cmyk", "cmyk(33.33% 66.67% 0% 40%)"],
  ]) {
    it(`${id} is ${expected}`, () => {
      assert.equal(row("#663399", id), expected);
    });
  }

  for (const [input, notation] of [
    ["0x663399", "hex-0x"],
    ["102, 51, 153", "tuple-8bit"],
    ["(102 51 153)", "tuple-8bit"],
    ["[102, 51, 153, 255]", "tuple-8bit"],
    ["0.4, 0.2, 0.6", "tuple-float"],
    ["0.4000 0.2000 0.6000 1.0", "tuple-float"],
    ["hsv(270deg 66.67% 60%)", "hsv"],
    ["okhsl(303.37 72.92% 35.33%)", "okhsl"],
    ["okhsv(303.37, 80.57%, 60.82%)", "okhsv"],
    ["cmyk(33.33% 66.67% 0% 40%)", "cmyk"],
    ["device-cmyk(0.3333 0.6667 0 0.4)", "cmyk"],
  ]) {
    it(`parses ${input} as ${notation} back to #663399`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.notation, notation);
      assert.equal(row(input, "hex6"), "#663399");
    });
  }

  // Blue: Ottosson's OKHSL/OKHSV are discontinuous at the blue primary's hue; magenta: its
  // OKHSL saturation is 100.067%. Both must still read back as the same color.
  for (const hex of ["#0000ff", "#000007", "#00001b", "#ff00ff", "#010001", "#000000", "#ffffff"]) {
    it(`${hex} round-trips through okhsl and okhsv exactly`, () => {
      for (const id of ["okhsl", "okhsv"]) assert.equal(row(row(hex, id), "hex6"), hex, id);
    });
  }

  for (const input of ["1, 0, 0", "256, 0, 0", "1.5, 0.2, 0.3", "hsv(270 66 60)", "cmyk(10% 10% 10%)", "0x66339"]) {
    it(`rejects or reroutes ambiguous or out-of-range ${input}`, () => {
      const result = parseColor(input);
      // "1, 0, 0" is integers, so it is the 8-bit tuple (near black), never the float tuple.
      if (input === "1, 0, 0") {
        assert.equal(result.ok, true);
        if (result.ok) assert.equal(result.notation, "tuple-8bit");
      } else {
        assert.equal(result.ok, false);
      }
    });
  }
});
