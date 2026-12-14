// Deterministic port of the original fast-check property tests: a fixed-seed mulberry32
// stream replaces fast-check, checking the same 1,000 cases per property.
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { colorIn, displayRgb, isInGamut, rgb8 } from "../src/color/convert.js";
import { formatAll, fromRgba8, parseColor, registry } from "../src/color/index.js";
import { CSS_NAMED_COLORS, makeRng, randomInt } from "./color-helpers.test.js";

/** Fixed so every run checks the same 1,000 cases; change it to explore, then pin a failure. */
const SEED = 20261213;
/**
 * The gamut property uses its own seed: fast-check's arbitrary-double generator is extremal
 * (lightness mostly 0, 1 or within ~1e-10 of them; hues mostly near 0/360), not uniform, and a
 * different PRNG needs a different pinned stream to reproduce that sampled neighbourhood.
 */
const GAMUT_SEED = 2;
const RUNS = 1000;

const oracle = JSON.parse(readFileSync(new URL("./fixtures/color/css-sample-code.json", import.meta.url), "utf8"));

/** Notations that keep the full 8-bit color. */
const EXACT = [
  "hex6", "hex8", "rgb", "rgb-legacy", "hsl", "hwb",
  "lab", "lch", "oklab", "oklch",
  "color-srgb", "color-srgb-linear", "color-display-p3", "color-a98-rgb", "color-prophoto-rgb",
  "color-rec2020", "color-xyz-d50", "color-xyz-d65",
  "hex-0x", "tuple-8bit", "tuple-float", "hsv", "okhsl", "okhsv", "cmyk",
  "ansi-truecolor", "tmux-rgb", "nvim-guifg", "nvim-set-hl",
  "compose", "swiftui", "glsl-vec3", "glsl-vec4",
];
/** Notations that quantise (12/16-bit hex, the xterm palette): checked for a stable fixed point. */
const QUANTISED = ["hex3", "hex4", "tmux-colour"];
/** Notations that drop alpha. */
const OPAQUE = new Set(["hex3", "hex6", "hex-0x", "ansi-truecolor", "tmux-rgb", "nvim-guifg", "nvim-set-hl", "glsl-vec3", "tmux-colour"]);

function text(color, id) {
  return formatAll(color).find((entry) => entry.id === id)?.text;
}

/** OKLCH components of an sRGB triple. */
function oklchOf(rgb) {
  const [l, c, h] = colorIn({ space: "rgb", coordinates: rgb, alpha: 1 }, "oklch").coordinates;
  return [l ?? 0, c ?? 0, h ?? 0];
}

/** Chroma-weighted hue difference ΔH (CIE ΔH* form, in OKLCH units). */
function deltaH(c1, h1, c2, h2) {
  return 2 * Math.sqrt(c1 * c2) * Math.abs(Math.sin(((h1 - h2) * Math.PI) / 360));
}

function pixel(rng) {
  return {
    r: randomInt(rng, 0, 255),
    g: randomInt(rng, 0, 255),
    b: randomInt(rng, 0, 255),
    a: rng() < 0.5 ? 255 : randomInt(rng, 0, 255),
  };
}

describe(`round-trip properties (seed ${SEED}, ${RUNS} runs each)`, () => {
  it("covers every parseable notation exactly once", () => {
    const parseable = registry.filter((notation) => notation.parse !== undefined).map((notation) => notation.id);
    assert.deepEqual([...EXACT, ...QUANTISED, "named"].sort(), [...parseable].sort());
  });

  for (const id of EXACT) {
    it(`${id}: format → parse returns the same notation and exactly the same 8-bit sRGB and alpha`, () => {
      const rng = makeRng(SEED);
      for (let run = 0; run < RUNS; run++) {
        const { r, g, b, a } = pixel(rng);
        const alpha = OPAQUE.has(id) ? 255 : a;
        const written = text(fromRgba8(r, g, b, alpha), id);
        const parsed = parseColor(written);
        const label = `${id} run ${run}: ${r} ${g} ${b} / ${alpha} → ${JSON.stringify(written)}`;
        assert.equal(parsed.ok, true, label);
        if (!parsed.ok) continue;
        assert.equal(parsed.notation, id, label);
        assert.deepEqual(rgb8(parsed.color), [r, g, b], label);
        assert.equal(Math.round((parsed.color.alpha ?? 0) * 255), alpha, label);
      }
    });
  }

  for (const id of QUANTISED) {
    it(`${id}: format → parse → format is a fixed point`, () => {
      const rng = makeRng(SEED);
      for (let run = 0; run < RUNS; run++) {
        const { r, g, b, a } = pixel(rng);
        const written = text(fromRgba8(r, g, b, OPAQUE.has(id) ? 255 : a), id);
        const parsed = parseColor(written);
        const label = `${id} run ${run}: ${r} ${g} ${b} → ${JSON.stringify(written)}`;
        assert.equal(parsed.ok, true, label);
        if (!parsed.ok) continue;
        assert.equal(parsed.notation, id, label);
        assert.equal(text(parsed.color, id), written, label);
      }
    });
  }

  it("named: every CSS name round-trips to a name of the same color", () => {
    assert.equal(CSS_NAMED_COLORS.length, 148);
    for (const name of CSS_NAMED_COLORS) {
      const parsed = parseColor(name);
      assert.equal(parsed.ok, true, name);
      if (!parsed.ok) continue;
      const written = text(parsed.color, "named");
      const again = parseColor(written);
      assert.equal(again.ok, true, `${name} → ${JSON.stringify(written)}`);
      if (again.ok) assert.equal(text(again.color, "hex6"), text(parsed.color, "hex6"), name);
    }
  });

  // Generators reach what broke before: long inputs up to the 1,024-character cap and one past
  // it, runs of whitespace inside function syntax, huge and tiny exponents, non-ASCII text.
  const FUNCTIONS = [
    "rgb(", "rgba(", "hsl(", "hwb(", "lab(", "lch(", "oklab(", "oklch(", "color(srgb ", "color(display-p3 ",
    "color(prophoto-rgb ", "color(xyz ", "hsv(", "okhsl(", "okhsv(", "cmyk(", "device-cmyk(", "vec3(", "vec4(",
    "Color(0x", "Color(red: ", "(", "[", "nvim_set_hl(0, 'a', {", "",
  ];
  const NUMBERS = ["1e300", "-1e300", "1e-300", "1e308", "-1e308", "5e-324", "1e999", "1e+300", "none", "0", "255"];
  const UNITS = ["", "", "%", "deg", "turn", "e", "px"];
  const FILLS = [" ", "1", "(", "a", "é", "1 "];
  const CHARS = "abcXYZ019()[],./%+-=#'\" \t\n\x00\x1f\x7fé色😀";

  function randomNumber(rng) {
    const kind = rng();
    if (kind < 0.4) return String((rng() * 2000) - 1000);
    if (kind < 0.7) return String(randomInt(rng, -1000, 1000));
    return NUMBERS[randomInt(rng, 0, NUMBERS.length - 1)];
  }

  function randomGap(rng) {
    return rng() < 0.5 ? " ".repeat(randomInt(rng, 1, 300)) : [" ", ", ", " , ", "\t\n "][randomInt(rng, 0, 3)];
  }

  function randomString(rng, length) {
    let result = "";
    for (let i = 0; i < length; i++) result += CHARS[randomInt(rng, 0, CHARS.length - 1)];
    return result;
  }

  function functional(rng) {
    const fn = FUNCTIONS[randomInt(rng, 0, FUNCTIONS.length - 1)];
    const gap = randomGap(rng);
    const args = [];
    const count = randomInt(rng, 0, 5);
    for (let i = 0; i < count; i++) args.push(randomNumber(rng) + UNITS[randomInt(rng, 0, UNITS.length - 1)]);
    const alpha = rng() < 0.5
      ? ` /${gap}${randomNumber(rng)}${UNITS[randomInt(rng, 0, UNITS.length - 1)]}`
      : "";
    const close = [" )", ")", "]", "})", ""][randomInt(rng, 0, 4)];
    return `${fn}${gap}${args.join(gap)}${alpha}${gap}${close}`;
  }

  function wellFormed(rng) {
    const fn = ["rgb(", "hsl(", "hwb(", "lab(", "lch(", "oklab(", "oklch(", "color(srgb ", "color(display-p3 ", "color(xyz "][randomInt(rng, 0, 9)];
    const gap = [" ", "\t\n "][randomInt(rng, 0, 1)];
    const args = [randomNumber(rng), randomNumber(rng), randomNumber(rng)];
    return `${fn}${gap}${args.join(gap)}${gap})`;
  }

  const rng = makeRng(SEED);
  const inputs = [];
  for (let i = 0; i < 200; i++) inputs.push(randomString(rng, randomInt(rng, 0, 60)));
  for (const length of [900, 1024, 1025, 1100]) inputs.push(randomString(rng, length));
  for (let i = 0; i < 300; i++) inputs.push(functional(rng));
  for (let i = 0; i < 100; i++) inputs.push(wellFormed(rng));
  for (const length of [1023, 1024, 1025]) {
    for (const fill of FILLS) {
      const body = functional(rng);
      inputs.push((body + fill.repeat(length)).slice(0, length));
    }
  }
  // Explicit coverage of the boundaries and characters the generators must reach.
  inputs.push(`rgb(${" ".repeat(1014)}1 2 3)`);
  inputs.push(`rgb(${" ".repeat(1015)}1 2 3)`);
  inputs.push("é".repeat(20));
  inputs.push(`rgb(${" ".repeat(60)}1 2 3)`);
  for (let i = 0; i < 100; i++) inputs.push(`rgb(${randomInt(rng, 0, 255)} ${randomInt(rng, 0, 255)} ${randomInt(rng, 0, 255)})`);

  function snippet(input) {
    return input.length > 80 ? `${JSON.stringify(input.slice(0, 80))}… (${input.length} chars)` : JSON.stringify(input);
  }

  it("never throws: parseColor on any text, formatAll on anything that parses", () => {
    for (const input of inputs) {
      let result;
      assert.doesNotThrow(() => { result = parseColor(input); }, `parseColor(${snippet(input)})`);
      if (!result.ok) {
        assert.ok(result.error.message.length > 0, snippet(input));
        assert.ok(input.length <= 1024 || result.error.kind === "unrecognized", snippet(input));
        continue;
      }
      let rows;
      assert.doesNotThrow(() => { rows = formatAll(result.color); }, `formatAll(${snippet(input)})`);
      assert.equal(rows.length, registry.length, snippet(input));
      for (const row of rows) {
        assert.equal(typeof row.text, "string", `${row.id} for ${snippet(input)}`);
        assert.ok(!/NaN|Infinity/.test(row.text), `${row.id} for ${snippet(input)}: ${row.text}`);
      }
    }
  });

  it("the input generators reach the cap, one past it, and non-ASCII text", () => {
    assert.ok(inputs.some((input) => input.length === 1024));
    assert.ok(inputs.some((input) => input.length === 1025));
    assert.ok(inputs.some((input) => /[^\x00-\x7f]/.test(input)));
    assert.ok(inputs.some((input) => / {50,}/.test(input) && /^[a-z]+\(/i.test(input)));
    assert.ok(inputs.filter((input) => parseColor(input).ok).length > 50);
  });
});

describe("none keyword", () => {
  // [function prefix, unit per channel]; `none` takes no unit.
  const forms = [
    ["rgb", ["", "", ""]],
    ["hsl", ["", "%", "%"]],
    ["hwb", ["", "%", "%"]],
    ["lab", ["", "", ""]],
    ["oklch", ["%", "%", ""]],
    ["color(display-p3", ["%", "%", "%"]],
  ];

  for (const [fn, units] of forms) {
    it(`${fn}: a missing component renders as zero (CSS Color 4 §4.4)`, () => {
      const rng = makeRng(SEED);
      const write = (values) =>
        `${fn}${fn.includes("(") ? " " : "("}${values.map((value, i) => (value === "none" ? value : value + units[i])).join(" ")})`;
      for (let run = 0; run < RUNS; run++) {
        const values = [String(randomInt(rng, 0, 100)), String(randomInt(rng, 0, 100)), String(randomInt(rng, 0, 100))];
        const mask = [rng() < 0.5, rng() < 0.5, rng() < 0.5];
        const missing = parseColor(write(values.map((value, i) => (mask[i] ? "none" : value))));
        const zeroed = parseColor(write(values.map((value, i) => (mask[i] ? "0" : value))));
        const label = `${write(values)} mask ${mask}`;
        assert.equal(missing.ok, true, label);
        assert.equal(zeroed.ok, true, label);
        if (!missing.ok || !zeroed.ok) continue;
        assert.equal(text(missing.color, "hex6"), text(zeroed.color, "hex6"), label);
        missing.color.coordinates.forEach((value, i) => {
          assert.equal(value === null, mask[i], `${label} channel ${i}`);
        });
      }
    });
  }

  it("keeps alpha none as null and renders it transparent", () => {
    const result = parseColor("oklch(0.44 0.16 none / none)");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.color.space, "oklch");
    assert.deepEqual(result.color.coordinates, [0.44, 0.16, null]);
    assert.equal(result.color.alpha, null);
    assert.equal(text(result.color, "oklch"), "oklch(0.44 0.16 none / none)");
    assert.equal(text(result.color, "hex8").slice(-2), "00");
  });
});

describe("alpha", () => {
  for (const [input, alpha] of [
    ["rgb(102 51 153 / 50%)", 0.5],
    ["rgb(102 51 153 / 0.25)", 0.25],
    ["rgba(102, 51, 153, .75)", 0.75],
    ["#66339900", 0],
    ["color(srgb 0.4 0.2 0.6 / 1)", 1],
  ]) {
    it(`${input} has alpha ${alpha}`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.color.alpha, alpha);
    });
  }

  it("rejects alpha outside 0–1 in the notations this module tokenises", () => {
    assert.equal(parseColor("hsv(270 50% 50% / 1.5)").ok, false);
    assert.equal(parseColor("vec4(0.4, 0.2, 0.6, 2.0)").ok, false);
  });
});

describe("out of gamut", () => {
  // sRGB rows use the CSS Color 4 gamut-mapping algorithm: OKLCH chroma reduction at fixed
  // lightness and hue, stopping where the channel clip is within one JND (ΔE_OK 0.02).
  // Stated tolerances, measured over 16,199 out-of-gamut samples (L 0.02–0.98, C 0.05–0.4,
  // all hues) before being fixed here:
  //   float sRGB:  |ΔL| ≤ 0.0174, ΔH ≤ 0.0465  → asserted ≤ 0.02 and ≤ 0.05
  //   8-bit sRGB:  |ΔL| ≤ 0.0344, ΔH ≤ 0.0530  → asserted ≤ 0.035 and ≤ 0.055
  //   per-channel clipping of the same samples: |ΔL| up to 0.347, ΔH up to 0.185.
  const example = parseColor("oklch(70% 0.3 150)");

  it("is reported, not clipped, for oklch(70% 0.3 150)", () => {
    assert.equal(example.ok, true);
    if (!example.ok) return;
    const rows = Object.fromEntries(formatAll(example.color).map((entry) => [entry.id, entry]));
    for (const id of ["hex6", "rgb", "hsl", "tuple-8bit", "ansi-truecolor", "swiftui", "luminance"]) {
      assert.equal(rows[id]?.inGamut, false, id);
    }
    // The wide and unbounded forms keep the exact value: linear sRGB would need r −0.45.
    assert.deepEqual(pick(rows.oklch, ["text", "inGamut"]), { text: "oklch(0.7 0.3 150)", inGamut: true });
    assert.equal(rows["color-srgb"].inGamut, false);
    assert.match(rows["color-srgb"]?.text, /^color\(srgb -0\.45/);
    assert.equal(rows["color-display-p3"]?.inGamut, false);
    assert.equal(rows["color-rec2020"]?.inGamut, true);
    assert.equal(rows.hex6?.text, "#00c248");
    const [l, c, h] = oklchOf([0, 194 / 255, 72 / 255]);
    assert.ok(Math.abs(l - 0.7) <= 0.01); // measured 0.0093
    assert.ok(deltaH(c, h, 0.3, 150) <= 0.02); // measured 0.0126 (Δh 2.9°)
    assert.ok(c < 0.3); // chroma is what was reduced: 0.210
    // Clipping the channels instead (r −0.45 → 0, b −0.08 → 0) gives #00cb00: ΔL 0.030,
    // hue 142.5° (ΔH 0.036), both worse than the chroma reduction's ΔL 0.0093, ΔH 0.0126.
    const clipped = oklchOf(colorIn(example.color, "rgb").coordinates.map((value) => Math.min(1, Math.max(0, value ?? 0))));
    assert.ok(Math.abs(clipped[0] - 0.7) > Math.abs(l - 0.7));
    assert.ok(deltaH(clipped[1], clipped[2], 0.3, 150) > deltaH(c, h, 0.3, 150));
  });

  // Lightness reaches exactly 0 and 1 (toGamut maps L ≥ 1 to white, L ≤ 0 to black). Whether a
  // color is outside sRGB is checked against the sample code in color-oracle.test.js; here only
  // what the mapping does to colors outside is asserted.
  function holds(color) {
    const [l, c, h] = colorIn(color, "oklch").coordinates;
    const float = oklchOf(displayRgb(color));
    const bytes = oklchOf(rgb8(color).map((value) => value / 255));
    return Math.abs(float[0] - l) <= 0.02 && deltaH(float[1], float[2], c, h) <= 0.05 && float[1] < c
      && Math.abs(bytes[0] - l) <= 0.035 && deltaH(bytes[1], bytes[2], c, h) <= 0.055;
  }

  it("holds OKLCH lightness and hue within the stated tolerance, lightness 0 to 1", () => {
    const rng = makeRng(GAMUT_SEED);
    let checked = 0;
    let attempts = 0;
    let sawZero = false;
    let sawOne = false;
    while (checked < RUNS && attempts < RUNS * 20) {
      attempts++;
      const kind = rng();
      let l;
      if (kind < 0.25) l = 0;
      else if (kind < 0.5) l = 1;
      else if (kind < 0.99) l = 10 ** -randomInt(rng, 10, 323);
      else l = 1 - 10 ** -randomInt(rng, 12, 323);
      const cKind = rng();
      const c = cKind < 0.1 ? 0.05 : cKind < 0.2 ? 0.4 : 0.05 + rng() * (0.4 - 0.05);
      const hKind = rng();
      const h = hKind < 0.4 ? 0 : hKind < 0.8 ? 360 - 10 ** -randomInt(rng, 1, 12) : rng() * 360;
      const color = { space: "oklch", coordinates: [l, c, h], alpha: 1 };
      if (isInGamut(color, "rgb")) continue;
      const label = `oklch(${l} ${c} ${h})`;
      assert.ok(holds(color), label);
      sawZero ||= l === 0;
      sawOne ||= l === 1;
      checked++;
    }
    assert.equal(checked, RUNS);
    assert.ok(sawZero);
    assert.ok(sawOne);
  });

  it("holds for the interior samples fast-check drew from the original seed", () => {
    // fc.sample(outside, { seed: 20261213, numRuns: 1000 }) produced 990 boundary samples and
    // these 10 interior ones; extracting them keeps interior lightness in the property now
    // that the stream above mirrors fast-check's extremal bias.
    const interior = [
      [6.588382070240631e-8, 0.3103102059451464, 3e-323],
      [0.10764874338590623, 0.10569591379918414, 4.323255515994196e-186],
      [0.008777344323592234, 0.24136696336075852, 4.1616629149599065e-170],
      [0.09451136290842824, 0.07613367611720434, 9.4e-323],
      [0.0028466823523397473, 0.11429495342288616, 3e-323],
      [1.716018748261508e-7, 0.1299642170645838, 5.289077084412695e-41],
      [1.7305697720537367e-10, 0.18103342504466144, 1.4694239946268302e-197],
      [0.005948272215350398, 0.20307142431456718, 1.0608854990371748e-29],
      [0.021910871341237443, 0.05000000000000006, 4.172897736585566e-258],
      [0.00015284279910305186, 0.05822175407604389, 359.9999999999991],
    ];
    assert.equal(interior.length, 10);
    for (const [l, c, h] of interior) {
      assert.ok(holds({ space: "oklch", coordinates: [l, c, h], alpha: 1 }), `oklch(${l} ${c} ${h})`);
    }
  });

  it("holds them for the oracle's colors just outside sRGB (channel excursion 1e-4)", () => {
    const nearEdge = oracle.corpus.filter((color) => color.outside["color-srgb"] > 1e-5 && color.outside["color-srgb"] <= 2e-4);
    assert.ok(nearEdge.length > 50);
    const failing = nearEdge.filter(({ space, coordinates }) => !holds({ space, coordinates, alpha: 1 }));
    assert.deepEqual(failing, []);
  });
});

function pick(value, keys) {
  return Object.fromEntries(keys.map((key) => [key, value?.[key]]));
}
