// One regression test per defect found in review R1 (F1–F7, B1–B4), each named for its input.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatAll, fromRgba8, parseColor, registry } from "../src/color/index.js";
import { call, tuple } from "../src/color/parse.js";
import { rowsOf } from "./color-helpers.test.js";

/** Milliseconds one call of `run` takes. */
function time(run) {
  const start = performance.now();
  run();
  return performance.now() - start;
}

describe("F2: parsing time is linear in the input; input over 1,024 characters is refused", () => {
  // Shapes that made the old patterns backtrack cubically (32 s at n = 4,000).
  const shapes = [
    ["hsv( + n spaces + x", (n) => `hsv(${" ".repeat(n)}x`],
    ["( + n spaces + 1", (n) => `(${" ".repeat(n)}1`],
    ["rgb( + n spaces + 1", (n) => `rgb(${" ".repeat(n)}1`],
    ["lab( + n spaces + 1", (n) => `lab(${" ".repeat(n)}1`],
  ];

  for (const [name, make] of shapes) {
    it(`${name} at n = 1,019 (at most the cap) parses in under 50 ms`, () => {
      const input = make(1019);
      assert.ok(input.length <= 1024);
      assert.ok(time(() => parseColor(input)) < 50);
    });

    it(`${name} at n = 4,000 is unrecognized in under 50 ms`, () => {
      let result;
      assert.ok(time(() => { result = parseColor(make(4000)); }) < 50);
      assert.equal(result.ok, false);
      assert.equal(result.error.kind, "unrecognized");
    });
  }

  it("the call tokenizer on hsv( + 4,000 spaces + x takes under 50 ms", () => {
    assert.ok(time(() => call(`hsv(${" ".repeat(4000)}x`, ["hsv"])) < 50);
  });

  it("the tuple tokenizer on ( + 4,000 spaces + 1 takes under 50 ms", () => {
    assert.ok(time(() => tuple(`(${" ".repeat(4000)}1`)) < 50);
  });

  it("rgb(1 2 3) padded to 1,024 characters parses; padded to 1,025 it is refused", () => {
    const padded = (length) => `rgb(${" ".repeat(length - 10)}1 2 3)`;
    assert.equal(padded(1024).length, 1024);
    const parsed = parseColor(padded(1024));
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal(parsed.notation, "rgb");
    const refused = parseColor(padded(1025));
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.error.kind, "unrecognized");
  });
});

describe("F3: colors inside a gamut are reported inside it (tolerance 1e-6)", () => {
  it("#ffffff is inside every gamut, ProPhoto included", () => {
    assert.deepEqual(formatAll(fromRgba8(255, 255, 255)).filter((entry) => !entry.inGamut).map((entry) => entry.id), []);
  });

  for (const rgb of [[255, 0, 0], [0, 0, 255], [250, 0, 230]]) {
    it(`rgb(${rgb.join(" ")}) is inside Adobe RGB (1998)`, () => {
      assert.equal(formatAll(fromRgba8(...rgb)).find((entry) => entry.id === "color-a98-rgb")?.inGamut, true);
    });
  }

  it("lab(100 0 0) is white, inside sRGB", () => {
    const rows = rowsOf("lab(100 0 0)");
    assert.deepEqual(pick(rows.hex6, ["text", "inGamut"]), { text: "#ffffff", inGamut: true });
    assert.equal(rows["color-srgb"].inGamut, true);
  });
});

describe("F4: rgb() clamps channels at parse time (CSS Color 4 §5.1), as Chromium does", () => {
  for (const [input, coordinates, hex] of [
    ["rgb(300 0 0)", [1, 0, 0], "#ff0000"],
    ["rgb(300, 0, 0)", [1, 0, 0], "#ff0000"],
    ["rgb(120% 0 0)", [1, 0, 0], "#ff0000"],
    ["rgb(-10 0 0)", [0, 0, 0], "#000000"],
    ["rgb(1e300 0 0)", [1, 0, 0], "#ff0000"],
  ]) {
    it(`${input} is ${coordinates}, in gamut`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) {
        assert.equal(result.color.space, "rgb");
        assert.deepEqual(result.color.coordinates, coordinates);
      }
      assert.deepEqual(pick(rowsOf(input).hex6, ["text", "inGamut"]), { text: hex, inGamut: true });
    });
  }

  it("color(srgb 1.2 0 0) is not clamped: color() is unclamped in CSS", () => {
    const result = parseColor("color(srgb 1.2 0 0)");
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.color.coordinates, [1.2, 0, 0]);
    assert.deepEqual(pick(rowsOf("color(srgb 1.2 0 0)")["color-srgb"], ["text", "inGamut"]), { text: "color(srgb 1.2 0 0)", inGamut: false });
  });
});

describe("F5: negative hsl() saturation clamps to 0 (CSS Color 4 §7)", () => {
  for (const input of ["hsl(270 -50% 40%)", "hsl(270, -50%, 40%)"]) {
    it(`${input} is the grey #666666`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) {
        assert.equal(result.color.space, "hsl");
        assert.deepEqual(result.color.coordinates, [270, 0, 0.4]);
      }
      assert.equal(rowsOf(input).hex6?.text, "#666666");
    });
  }

  it("hsl(270 50% 140%) is not clamped: the spec clamps only saturation below 0", () => {
    const result = parseColor("hsl(270 50% 140%)");
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.color.coordinates, [270, 0.5, 1.4]);
  });
});

describe("F6: WCAG contrast is truncated to two decimals, never rounded up past a threshold", () => {
  // Exact ratios against white (WCAG 2 formula): 4.49574, 4.49720, 4.49746 — all fail 4.5:1.
  for (const input of ["rgb(0 124 195)", "rgb(0 135 105)", "rgb(0 136 90)"]) {
    it(`${input} on white is 4.49:1`, () => {
      assert.equal(rowsOf(input)["contrast-white"]?.text, "4.49:1");
    });
  }

  it("black on white is still exactly 21:1", () => {
    assert.equal(rowsOf("black")["contrast-white"]?.text, "21:1");
    assert.equal(rowsOf("white")["contrast-black"]?.text, "21:1");
  });
});

describe("F7: with alpha below 1, contrast composites over the row's own background", () => {
  it("fromRgba8(255, 255, 255, 0) is 1:1 against both, and has no luminance", () => {
    const rows = Object.fromEntries(formatAll(fromRgba8(255, 255, 255, 0)).map((entry) => [entry.id, entry.text]));
    assert.equal(rows["contrast-black"], "1:1");
    assert.equal(rows["contrast-white"], "1:1");
    assert.equal(rows.luminance, "");
  });

  // By hand, compositing in sRGB-encoded values with a = 128/255:
  //   over white 0.69882 0.59843 0.79922 → luminance 0.364904 → 1.05 / 0.414904 = 2.5307
  //   over black 0.20078 0.10039 0.30118 → luminance 0.019632 → 0.069632 / 0.05 = 1.3926
  it("#66339980 is 1.39:1 against black and 2.53:1 against white", () => {
    const rows = rowsOf("#66339980");
    assert.equal(rows["contrast-black"]?.text, "1.39:1");
    assert.equal(rows["contrast-white"]?.text, "2.53:1");
    assert.equal(rows.luminance?.text, "");
  });

  it("rgb(102 51 153 / none) composites as alpha 0", () => {
    assert.equal(rowsOf("rgb(102 51 153 / none)")["contrast-white"]?.text, "1:1");
  });
});

describe("hue outside 0–360 is normalized when formatted", () => {
  it("lch(50 40 1.2turn) shows hue 72", () => {
    assert.equal(rowsOf("lch(50 40 1.2turn)").lch?.text, "lch(50 40 72)");
  });

  it("oklch(0.5 0.1 -90) shows hue 270", () => {
    assert.equal(rowsOf("oklch(0.5 0.1 -90)").oklch?.text, "oklch(0.5 0.1 270)");
  });
});

describe("error messages quote at most 40 characters of the input", () => {
  for (const [name, input, kind] of [
    ["rgb( + 300 × '9 ' + )", `rgb(${"9 ".repeat(300)})`, "invalid"],
    ["500 × x", "x".repeat(500), "unrecognized"],
  ]) {
    it(name, () => {
      const result = parseColor(input);
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.error.kind, kind);
      assert.ok(result.error.message.includes(`"${input.slice(0, 40)}…"`));
      assert.ok(!result.error.message.includes(input.slice(0, 41)));
    });
  }
});

describe("B1: each row says whether its text is a gamut-mapped approximation", () => {
  it("oklch(70% 0.3 150): sRGB-mapped rows are mapped, color() rows are exact but out of range", () => {
    const rows = rowsOf("oklch(70% 0.3 150)");
    assert.deepEqual(pick(rows.hex6, ["inGamut", "mapped"]), { inGamut: false, mapped: true });
    assert.deepEqual(pick(rows["contrast-white"], ["inGamut", "mapped"]), { inGamut: false, mapped: true });
    assert.deepEqual(pick(rows["color-srgb"], ["inGamut", "mapped"]), { inGamut: false, mapped: false });
    assert.deepEqual(pick(rows["color-display-p3"], ["inGamut", "mapped"]), { inGamut: false, mapped: false });
    assert.deepEqual(pick(rows.oklch, ["inGamut", "mapped"]), { inGamut: true, mapped: false });
  });

  it("#663399: no row is mapped", () => {
    assert.deepEqual(formatAll(fromRgba8(102, 51, 153)).filter((entry) => entry.mapped !== false).map((entry) => entry.id), []);
  });
});

describe("B2: rows carry a stable familyId beside the display label", () => {
  const FAMILY_OF = {
    "CSS sRGB": "css-srgb",
    "CSS perceptual and wide gamut": "css-wide",
    Numeric: "numeric",
    "Terminal and editor": "terminal",
    "Platform code": "platform",
    Derived: "derived",
  };

  it("every registry entry and every formatAll row of #663399 has the familyId of its family", () => {
    for (const notation of [...registry, ...formatAll(fromRgba8(102, 51, 153))]) {
      assert.equal(notation.familyId, FAMILY_OF[notation.family], notation.id);
    }
  });

  const EVERY_ID = {
    hex3: true, hex4: true, hex6: true, hex8: true, rgb: true, "rgb-legacy": true, named: true, hsl: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true, "color-srgb": true, "color-srgb-linear": true,
    "color-display-p3": true, "color-a98-rgb": true, "color-prophoto-rgb": true, "color-rec2020": true,
    "color-xyz-d50": true, "color-xyz-d65": true, "hex-0x": true, "tuple-8bit": true, "tuple-float": true,
    hsv: true, okhsl: true, okhsv: true, cmyk: true, "ansi-truecolor": true, "xterm-256": true,
    "tmux-colour": true, "tmux-rgb": true, "nvim-guifg": true, "nvim-set-hl": true, "android-argb": true,
    compose: true, swiftui: true, "glsl-vec3": true, "glsl-vec4": true, luminance: true,
    "contrast-black": true, "contrast-white": true, "nearest-name": true,
  };

  it("NotationId names exactly the registry's ids", () => {
    assert.deepEqual(registry.map((entry) => entry.id).sort(), Object.keys(EVERY_ID).sort());
  });
});

describe("B4: an 8-bit tuple's fourth value is 0–1 alpha when at most 1, else 8-bit alpha", () => {
  for (const [input, alpha] of [
    ["102, 51, 153, 1", 1],
    ["102, 51, 153, 0", 0],
    ["255, 0, 0, 0.5", 0.5],
    ["102, 51, 153, 128", 128 / 255],
    ["102, 51, 153, 255", 1],
  ]) {
    it(`${input} has alpha ${alpha}`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) {
        assert.equal(result.notation, "tuple-8bit");
        assert.equal(result.color.alpha, alpha);
      }
    });
  }

  for (const input of ["102, 51, 153, 1.5", "102, 51, 153, 256", "102, 51, 153, -1"]) {
    it(`${input} is refused`, () => {
      assert.equal(parseColor(input).ok, false);
    });
  }

  it("fromRgba8(102, 51, 153, 128) is written with alpha on 0–1: 102, 51, 153, 0.502", () => {
    assert.equal(formatAll(fromRgba8(102, 51, 153, 128)).find((entry) => entry.id === "tuple-8bit")?.text, "102, 51, 153, 0.502");
  });
});

describe("found by C4: a color whose printed text lands within one JND outside sRGB is clipped", () => {
  // CSS Color 4 §13.2: "set clipped to clip(current); set E to delta(clipped, current); if E < JND
  // return clipped" comes before the chroma search. Culori 4.0.2 toGamut skips it, so these
  // texts, a rounding error of 1e-5 outside sRGB, came back one byte off.
  for (const [input, hex] of [
    ["oklab(0.71536 -0.11657 -0.03526)", "#00babd"],
    ["oklch(0.55486 0.09538 208.00056)", "#008290"],
    ["lab(66.2844 -51.0067 16.4871)", "#00b881"],
    ["color(display-p3 0.37252 0.81126 0.44627)", "#00d266"],
  ]) {
    it(`${input} reads back as ${hex}`, () => {
      assert.equal(rowsOf(input).hex6?.text, hex);
    });
  }
});

describe("F1: formatAll never throws for a color parseColor or fromRgba8 returned", () => {
  for (const input of [
    "rgb(1e300 0 0)",
    "color(srgb 1e300 0 0)",
    "lab(50 1e200 0)",
    "lab(1e300 1e300 1e300)",
    "oklch(0.5 1e300 0)",
    "color(xyz 1e200 0 0)",
    "hsv(0 1e300% 50%)",
    "okhsv(0 1e300% 1e300%)",
  ]) {
    it(`${input} formats; rows with a non-finite conversion are empty`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      const rows = formatAll(result.color);
      for (const entry of rows) assert.ok(!/NaN|Infinity/.test(entry.text), entry.id);
    });
  }

  it("lab(50 1e200 0) has no finite sRGB value, so its sRGB rows are empty", () => {
    const result = parseColor("lab(50 1e200 0)");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const rows = Object.fromEntries(formatAll(result.color).map((entry) => [entry.id, entry.text]));
    assert.equal(rows.hex6, "");
    assert.equal(rows["color-xyz-d65"], "");
  });

  it("fromRgba8(NaN, 0, 0) is black", () => {
    assert.deepEqual(fromRgba8(Number.NaN, 0, 0), fromRgba8(0, 0, 0));
    assert.equal(formatAll(fromRgba8(Number.NaN, 0, 0)).find((entry) => entry.id === "hex6")?.text, "#000000");
  });

  it("fromRgba8(300, -5, 12.6, Infinity) rounds and clamps each argument to 0–255", () => {
    assert.deepEqual(fromRgba8(300, -5, 12.6, Number.POSITIVE_INFINITY), fromRgba8(255, 0, 13, 0));
  });
});

function pick(value, keys) {
  return Object.fromEntries(keys.map((key) => [key, value?.[key]]));
}
