// Shared helpers for the color tests. This file has no tests of its own; it lives inside the
// test/color-*.test.js pattern so `node --test "test/color-*.test.js"` discovers it as a
// (passing) empty file, and every helper depends only on the color core and node itself.
import { formatAll, parseColor } from "../src/color/index.js";

/** Rows of a parsed input, by id; throws when the input does not parse. */
export function rowsOf(input) {
  const result = parseColor(input);
  if (!result.ok) throw new Error(`${input}: ${result.error.message}`);
  return Object.fromEntries(formatAll(result.color).map((entry) => [entry.id, entry]));
}

/** Text of one formatAll row for a parsed input; throws when the input does not parse. */
export function row(input, id) {
  return rowsOf(input)[id]?.text;
}

/** Text of one formatAll row for a Color. */
export function text(color, id) {
  return formatAll(color).find((entry) => entry.id === id)?.text;
}

/** Culori space of each group 2 notation. */
export const SPACE = {
  lab: "lab", lch: "lch", oklab: "oklab", oklch: "oklch",
  "color-srgb": "rgb", "color-srgb-linear": "lrgb", "color-display-p3": "p3",
  "color-a98-rgb": "a98", "color-prophoto-rgb": "prophoto", "color-rec2020": "rec2020",
  "color-xyz-d50": "xyz50", "color-xyz-d65": "xyz65",
};

/** The 148 CSS Color 4 named colors (culori 4.0.2's colorsNamed keys), alphabetical. */
export const CSS_NAMED_COLORS = [
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black",
  "blanchedalmond", "blue", "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse",
  "chocolate", "coral", "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue",
  "darkcyan", "darkgoldenrod", "darkgray", "darkgreen", "darkgrey", "darkkhaki",
  "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred", "darksalmon",
  "darkseagreen", "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise",
  "darkviolet", "deeppink", "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick",
  "floralwhite", "forestgreen", "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod",
  "gray", "green", "greenyellow", "grey", "honeydew", "hotpink", "indianred", "indigo",
  "ivory", "khaki", "lavender", "lavenderblush", "lawngreen", "lemonchiffon", "lightblue",
  "lightcoral", "lightcyan", "lightgoldenrodyellow", "lightgray", "lightgreen", "lightgrey",
  "lightpink", "lightsalmon", "lightseagreen", "lightskyblue", "lightslategray",
  "lightslategrey", "lightsteelblue", "lightyellow", "lime", "limegreen", "linen", "magenta",
  "maroon", "mediumaquamarine", "mediumblue", "mediumorchid", "mediumpurple",
  "mediumseagreen", "mediumslateblue", "mediumspringgreen", "mediumturquoise",
  "mediumvioletred", "midnightblue", "mintcream", "mistyrose", "moccasin", "navajowhite",
  "navy", "oldlace", "olive", "olivedrab", "orange", "orangered", "orchid", "palegoldenrod",
  "palegreen", "paleturquoise", "palevioletred", "papayawhip", "peachpuff", "peru", "pink",
  "plum", "powderblue", "purple", "rebeccapurple", "red", "rosybrown", "royalblue",
  "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell", "sienna", "silver",
  "skyblue", "slateblue", "slategray", "slategrey", "snow", "springgreen", "steelblue",
  "tan", "teal", "thistle", "tomato", "turquoise", "violet", "wheat", "white", "whitesmoke",
  "yellow", "yellowgreen",
];

/** Fixed-seed mulberry32 PRNG: same stream on every run and every platform. */
export function makeRng(seed = 20261213) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform integer in [min, max], inclusive. */
export function randomInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}
