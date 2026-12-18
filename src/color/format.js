// Text helpers shared by the notation groups. Output is deterministic: fixed decimal places,
// trailing zeros and negative zero removed.
import { rgb8 } from "./convert.js";

export function num(value, digits = 4) {
  const text = value.toFixed(digits);
  let end = text.length;
  if (digits > 0 && text.indexOf("e") === -1) {
    const dot = text.indexOf(".");
    if (dot !== -1) {
      while (end > dot + 1 && text.charCodeAt(end - 1) === 48) end -= 1;
      if (end === dot + 1) end = dot;
    }
  }
  const trimmed = end === text.length ? text : text.slice(0, end);
  return trimmed === "-0" ? "0" : trimmed;
}

/** A coordinate, or `none` when it is missing (CSS Color 4 §4.4). */
export function channel(value, digits = 4) {
  return value === null ? "none" : num(value, digits);
}

export function pct(value, digits = 4) {
  return value === null ? "none" : `${num(value * 100, digits)}%`;
}

/** CSS alpha suffix: omitted when opaque. */
export function cssAlpha(color) {
  return color.alpha === null ? " / none" : color.alpha === 1 ? "" : ` / ${num(color.alpha)}`;
}

const HEX_BYTES = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, "0"));

export function byte(value) {
  return HEX_BYTES[value] ?? value.toString(16).padStart(2, "0");
}

/** `rrggbb` after chroma reduction. */
export function hex6(color) {
  const [r, g, b] = rgb8(color);
  return byte(r) + byte(g) + byte(b);
}

export function alpha8(color) {
  return Math.round((color.alpha ?? 0) * 255);
}
