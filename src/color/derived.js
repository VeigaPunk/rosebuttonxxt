// Group 6 — derived facts, format-only: WCAG 2 relative luminance, contrast against black and
// white, nearest CSS named color. Computed on the displayed (gamut-mapped) sRGB color.
import { colorsNamed, converter } from "./vendor/culori.mjs";
import { displayRgb } from "./convert.js";
import { num } from "./format.js";

const FAMILY = "Derived";
const FAMILY_ID = "derived";
const NAMES = Object.keys(colorsNamed);
const toOklab = converter("oklab");
const toLrgb = converter("lrgb");
/** Each CSS named color's OKLab coordinates, converted once at load instead of 148 parses per call. */
const NAMED_L = new Float64Array(NAMES.length);
const NAMED_A = new Float64Array(NAMES.length);
const NAMED_B = new Float64Array(NAMES.length);
for (let i = 0; i < NAMES.length; i += 1) {
  const { l, a, b } = toOklab(NAMES[i]);
  NAMED_L[i] = l;
  NAMED_A[i] = a;
  NAMED_B[i] = b;
}

/**
 * Nearest CSS named color by Euclidean distance in OKLab (perceptual); exact ties keep
 * alphabetical order regardless of call history (Culori's `nearest` sorts its captured array
 * in place, so its ties depend on previous calls). The distance is Culori's
 * `differenceEuclidean("oklab")` with its alpha weight 0: `dl*dl + da*da + db*db` is
 * bit-identical to its `Math.pow(delta, 2)` terms added left to right, and the square root
 * comparison keeps the ordering bit-identical too.
 */
function nearestName(color) {
  const [r, g, b] = displayRgb(color);
  const { l, a, b: blue } = toOklab({ mode: "rgb", r, g, b });
  let best = 0;
  let bestSum = Infinity;
  let bestDistance = Infinity;
  for (let i = 0; i < NAMES.length; i += 1) {
    const dl = l - NAMED_L[i];
    const da = a - NAMED_A[i];
    const db = blue - NAMED_B[i];
    const sum = dl * dl + da * da + db * db;
    // sqrt is monotonic: a larger sum can never beat bestDistance, so only candidates that
    // may improve pay for Math.sqrt (keeping comparisons bit-identical to Culori's nearest()).
    if (sum < bestSum) {
      const distance = Math.sqrt(sum);
      if (distance < bestDistance) {
        bestSum = sum;
        bestDistance = distance;
        best = i;
      }
    }
  }
  return NAMES[best];
}

/** A WCAG 2 contrast ratio, truncated to two decimals (never rounded up to a threshold). */
function ratio(lighter, darker) {
  return `${num(Math.floor(((lighter + 0.05) / (darker + 0.05)) * 100 + 1e-9) / 100, 2)}:1`;
}

/** WCAG 2 relative luminance (Culori's `wcagLuminance`) of the color composited over black or white. */
function luminanceOver(color, background) {
  const a = color.alpha ?? 0;
  const rgb = displayRgb(color);
  const linear = toLrgb({
    mode: "rgb",
    r: a * rgb[0] + (1 - a) * background,
    g: a * rgb[1] + (1 - a) * background,
    b: a * rgb[2] + (1 - a) * background,
  });
  return 0.2126 * linear.r + 0.7152 * linear.g + 0.0722 * linear.b;
}

export const derivedEntries = [
  { id: "luminance", label: "Relative luminance (WCAG 2; opaque colors only)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => (color.alpha === 1 ? num(luminanceOver(color, 0)) : "") },
  { id: "contrast-black", label: "Contrast against black (WCAG 2; translucent colors composited over black)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => ratio(luminanceOver(color, 0), 0) },
  { id: "contrast-white", label: "Contrast against white (WCAG 2; translucent colors composited over white)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => ratio(1, luminanceOver(color, 1)) },
  { id: "nearest-name", label: "Nearest CSS named color (OKLab distance)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => nearestName(color) },
];
