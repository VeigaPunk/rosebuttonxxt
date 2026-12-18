// Conversion layer: every color-space matrix and transfer function is Culori's. A
// tree-shaken subset of the Culori 4.0.2 ES module is vendored locally; it registers the 17
// color modes this core converts between, so the extension has no package dependency.
import { converter, differenceEuclidean, parse, toGamut } from "./vendor/culori.mjs";
/** @typedef {import("./schema.js").Color} Color */
/** @typedef {import("./schema.js").ColorSpaceId} ColorSpaceId */
/** @typedef {Exclude<ColorSpaceId, "cmyk">} CuloriSpace */
/** @typedef {"rgb"|"p3"|"a98"|"prophoto"|"rec2020"|null} Gamut */
/** @typedef {import("./schema.js").Notation & {gamut: Gamut, exact?: boolean}} Entry */

const CHANNELS = {
  rgb: ["r", "g", "b"], lrgb: ["r", "g", "b"], p3: ["r", "g", "b"],
  a98: ["r", "g", "b"], prophoto: ["r", "g", "b"], rec2020: ["r", "g", "b"],
  hsl: ["h", "s", "l"], hsv: ["h", "s", "v"], hwb: ["h", "w", "b"],
  okhsl: ["h", "s", "l"], okhsv: ["h", "s", "v"],
  lab: ["l", "a", "b"], lch: ["l", "c", "h"], oklab: ["l", "a", "b"], oklch: ["l", "c", "h"],
  xyz50: ["x", "y", "z"], xyz65: ["x", "y", "z"], cmyk: ["c", "m", "y", "k"],
};

/** Published matrices agree to about 1e-7; this covers their float noise, not real clipping. */
export const GAMUT_TOLERANCE = 1e-6;

/** Culori's converter() builds a new closure per call; reuse one converter per space. */
const CONVERTERS = new Map();
function converterFor(space) {
  let convert = CONVERTERS.get(space);
  if (convert === undefined) {
    convert = converter(space);
    CONVERTERS.set(space, convert);
  }
  return convert;
}

/** Naive device CMYK ↔ sRGB, the one conversion Culori has no mode for. */
function cmykToRgb(color) {
  const coordinates = color.coordinates;
  const c = coordinates[0] ?? 0;
  const m = coordinates[1] ?? 0;
  const y = coordinates[2] ?? 0;
  const k = coordinates[3] ?? 0;
  return { space: "rgb", coordinates: [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)], alpha: color.alpha };
}

/**
 * Our JSON value → Culori object for conversion. A missing coordinate (`none`) is rendered as
 * zero (CSS Color 4 §4.4); Culori would instead read a missing hue as achromatic.
 */
function native(color) {
  const source = color.space === "cmyk" ? cmykToRgb(color) : color;
  const coordinates = source.coordinates;
  const keys = CHANNELS[source.space];
  const result = { mode: source.space };
  for (let i = 0; i < keys.length; i += 1) result[keys[i]] = coordinates[i] ?? 0;
  result.alpha = source.alpha ?? 0;
  return result;
}

/** Culori object → our JSON value. Alpha is reported as given; absent alpha means opaque. */
function fromCulori(value, alphaNone = false) {
  const space = value.mode;
  const keys = CHANNELS[space];
  if (keys === undefined) return undefined;
  const coordinates = new Array(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const raw = value[keys[i]];
    if (raw !== undefined && (typeof raw !== "number" || !Number.isFinite(raw))) return undefined;
    coordinates[i] = raw ?? null;
  }
  const alpha = value.alpha;
  if (alpha !== undefined && (typeof alpha !== "number" || !Number.isFinite(alpha))) return undefined;
  return { space, coordinates, alpha: alphaNone ? null : alpha ?? 1 };
}

/**
 * Culori's CSS Color 4 parser over the registered modes. CSS keywords are ASCII
 * case-insensitive; Culori's tokenizer is not, so the text is lowercased first.
 */
export function parseCss(text) {
  let parsed;
  try {
    parsed = parse(text.toLowerCase());
  } catch {
    // Culori 4.0.2 bug: its tokenizer's num() returns undefined for a number with an unknown
    // unit ("rgb(1px 2 3)", "hsl(0e)") and consumeCoords then reads `.type` of undefined.
    // Such text is not a valid color, which is what undefined means here.
    return undefined;
  }
  return parsed === undefined ? undefined : fromCulori(parsed, /\/\s*none\s*\)$/i.test(text));
}

/**
 * Thrown when a finite color has no finite value in another space: e.g. `lab(50 1e200 0)`,
 * whose XYZ overflows to Infinity. formatAll turns it into an empty row; nothing else catches it.
 */
export class NonFiniteColor extends Error {}

/**
 * Per-formatAll conversion memo: formatAll evaluates 43 rows for one color, and many rows
 * convert the same color to the same space or gamut. Caching only while that synchronous
 * pass runs keeps direct displayRgb/colorIn/isInGamut calls uncached and pure.
 */
let activeMemo = null;

/** Runs `run(color)` with displayRgb/colorIn/isInGamut results shared for that one color. */
export function withColorMemo(color, run) {
  const previous = activeMemo;
  activeMemo = { color, rgb: undefined, bytes: undefined, spaces: new Map(), gamuts: new Map() };
  try {
    return run();
  } finally {
    activeMemo = previous;
  }
}

function memoFor(color) {
  return activeMemo !== null && activeMemo.color === color ? activeMemo : null;
}

/** The color in `space`; already in it, the coordinates come back as given (`none` kept). */
export function colorIn(color, space) {
  if (color.space === space) return color;
  const memo = memoFor(color);
  if (memo !== null) {
    const cached = memo.spaces.get(space);
    if (cached !== undefined) return cached;
  }
  const converted = fromCulori(converterFor(space)(native(color)));
  if (converted === undefined) throw new NonFiniteColor(`no finite ${space} value`);
  if (memo !== null) memo.spaces.set(space, converted);
  return converted;
}

/** Coordinates in `space` with missing ones as 0 (CSS: missing components render as zero). */
export function coords(color, space) {
  const coordinates = colorIn(color, space).coordinates;
  const values = new Array(coordinates.length);
  for (let i = 0; i < coordinates.length; i += 1) values[i] = coordinates[i] ?? 0;
  return values;
}

/**
 * The CSS Color 4 gamut-mapping algorithm (§13.2, Culori `toGamut("rgb", "oklch")`): reduce
 * OKLCH chroma at fixed lightness and hue until the color is in sRGB or its channel clip is
 * within one JND (ΔE 0.02) of it. Lightness ≥ 1 maps to white and ≤ 0 to black.
 *
 * Culori's `clampChroma` is not used: its bisection assumes in-gamut chroma is an interval,
 * which fails along dark gamut edges (#0000c2 written as display-p3 and read back is
 * −7e-16 outside sRGB, and clampChroma cut its chroma from 0.255 to 0.216).
 */
const mapToSrgb = toGamut("rgb", "oklch");
/** deltaEOK: Euclidean distance in OKLab, the spec's color difference for gamut mapping. */
const deltaEOK = differenceEuclidean("oklab");
const JND = 0.02;

function inGamutChannels(fields) {
  const r = fields.r;
  const g = fields.g;
  const b = fields.b;
  return (r === undefined || (r >= -GAMUT_TOLERANCE && r <= 1 + GAMUT_TOLERANCE)) &&
    (g === undefined || (g >= -GAMUT_TOLERANCE && g <= 1 + GAMUT_TOLERANCE)) &&
    (b === undefined || (b >= -GAMUT_TOLERANCE && b <= 1 + GAMUT_TOLERANCE));
}

function computeDisplayRgb(color) {
  const source = native(color);
  const raw = converterFor("rgb")(source);
  let mapped;
  if (inGamutChannels(raw)) {
    mapped = raw;
  } else {
    // Refuse non-finite OKLCH before bisection, which otherwise would never terminate.
    const { l, c } = converterFor("oklch")(source);
    if (!Number.isFinite(l) || !Number.isFinite(c)) throw new NonFiniteColor("no finite OKLCH value");
    // CSS Color 4 §13.2 returns a sufficiently close channel clip before chroma reduction.
    const clipped = { mode: "rgb", r: clamp01(raw.r), g: clamp01(raw.g), b: clamp01(raw.b) };
    const inLightRange = l > 0 && l < 1;
    mapped = inLightRange && deltaEOK(clipped, source) < JND ? clipped : mapToSrgb(source);
  }
  const r = mapped.r ?? 0;
  const g = mapped.g ?? 0;
  const b = mapped.b ?? 0;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    throw new NonFiniteColor("no finite sRGB value");
  }
  return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))];
}

/** sRGB for display, with CSS Color 4 gamut mapping only when needed. */
export function displayRgb(color) {
  const memo = memoFor(color);
  if (memo === null) return computeDisplayRgb(color);
  if (memo.rgb === undefined) memo.rgb = computeDisplayRgb(color);
  return memo.rgb;
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value ?? 0));
}

/** 8-bit sRGB after gamut mapping. Row formatters only read the three bytes. */
export function rgb8(color) {
  const memo = memoFor(color);
  if (memo !== null && memo.bytes !== undefined) return memo.bytes;
  const [r, g, b] = displayRgb(color);
  const bytes = [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  if (memo !== null) memo.bytes = bytes;
  return bytes;
}

export function isInGamut(color, gamut) {
  if (gamut === null) return true;
  const memo = memoFor(color);
  if (memo !== null) {
    const cached = memo.gamuts.get(gamut);
    if (cached !== undefined) return cached;
  }
  const inGamut = inGamutChannels(converterFor(gamut)(native(color)));
  if (memo !== null) memo.gamuts.set(gamut, inGamut);
  return inGamut;
}
