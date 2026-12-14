// Shared realistic FontRun fixtures for the font-core tests. Values are what Chromium
// reports through getComputedStyle for the corresponding CSS.

import assert from "node:assert/strict";
import { fontRegistry, formatFontAll } from "../../../src/font/index.js";

export const CONTEXT = Object.freeze({
  rootFontSizePx: 16,
  viewport: Object.freeze({ width: 1280, height: 800 }),
});

const BASE_COMPUTED = Object.freeze({
  fontFamily: '"Segoe UI", system-ui, sans-serif',
  fontSize: "16px",
  fontWeight: "400",
  fontStyle: "normal",
  fontStretch: "100%",
  fontVariantCaps: "normal",
  fontVariantLigatures: "normal",
  fontVariantNumeric: "normal",
  fontVariantEastAsian: "normal",
  fontVariantAlternates: "normal",
  fontVariantPosition: "normal",
  fontKerning: "auto",
  fontOpticalSizing: "auto",
  fontSizeAdjust: "none",
  fontSynthesis: "weight style small-caps",
  fontFeatureSettings: "normal",
  fontVariationSettings: "normal",
  lineHeight: "24px",
  letterSpacing: "normal",
  wordSpacing: "0px",
  textTransform: "none",
  color: "rgb(20, 20, 20)",
});

/** A Chrome-like computed block with selected values overridden. */
export function computed(overrides = {}) {
  return { ...BASE_COMPUTED, ...overrides };
}

/** A run with a known element description and parent size. */
export function run(overrides = {}) {
  return {
    chars: 18,
    sample: "The quick brown fox",
    element: { description: "p.lead" },
    parentFontSizePx: 16,
    computed: computed(),
    rendered: { family: "system-ui", method: "generic", generic: "system-ui" },
    faces: [],
    ...overrides,
  };
}

/** A system-ui stack that resolves to the generic. */
export const systemRun = run();

/** A loaded web font with a readable src. */
export const webFontRun = run({
  computed: computed({
    fontFamily: '"Inter", sans-serif',
    fontWeight: "400",
  }),
  rendered: { family: "Inter", method: "font-face" },
  faces: [{
    family: "Inter",
    style: "normal",
    weight: "400",
    stretch: "100%",
    unicodeRange: "U+0000-00FF",
    display: "swap",
    status: "loaded",
    src: 'url("https://cdn.example/fonts/inter.woff2") format("woff2")',
    sheet: "https://cdn.example/fonts.css",
  }],
});

/** A variable web font driven by font-variation-settings. */
export const variableRun = run({
  computed: computed({
    fontFamily: '"InterVar", sans-serif',
    fontWeight: "650",
    fontFeatureSettings: '"ss01"',
    fontVariationSettings: '"wght" 650, "wdth" 87.5',
    letterSpacing: "0.5px",
  }),
  rendered: { family: "InterVar", method: "font-face" },
  faces: [{
    family: "InterVar",
    style: "normal",
    weight: "100 900",
    stretch: "75% 100%",
    featureSettings: '"ss01"',
    variationSettings: '"wght" 650, "wdth" 87.5',
    status: "loaded",
    src: 'url("https://cdn.example/fonts/inter-var.woff2") format("woff2")',
  }],
});

/** Italic, small caps and condensed: every shorthand-carryable component is set. */
export const italicSmallCapsRun = run({
  computed: computed({
    fontFamily: '"Source Serif 4", Georgia, serif',
    fontWeight: "700",
    fontStyle: "italic",
    fontStretch: "75%",
    fontVariantCaps: "small-caps",
    fontVariantLigatures: "no-common-ligatures",
    fontVariantNumeric: "oldstyle-nums",
    fontKerning: "normal",
    fontFeatureSettings: '"liga" 0',
    lineHeight: "24px",
    letterSpacing: "0.5px",
    wordSpacing: "2px",
  }),
  rendered: { family: "Source Serif 4", method: "local" },
});

/** A generic-only stack. */
export const genericRun = run({
  computed: computed({ fontFamily: "sans-serif" }),
  rendered: { family: "sans-serif", method: "generic", generic: "sans-serif" },
});

/** A CJK family with a space and a dot: quoted, and the dot cannot be an identifier part. */
export const cjkRun = run({
  computed: computed({
    fontFamily: '"思源黑體 2.0", "Noto Sans CJK SC", sans-serif',
    fontWeight: "500",
  }),
  rendered: { family: "思源黑體 2.0", method: "local" },
});

/** line-height and letter-spacing at their initial normal. */
export const normalSpacingRun = run({
  computed: computed({ lineHeight: "normal", letterSpacing: "normal" }),
});

/** Every row of a run, in registry order. */
export function listOf(source, context = CONTEXT) {
  return formatFontAll(source, context);
}

/** Every row of a run, keyed by id. */
export function rowsOf(source, context = CONTEXT) {
  return new Map(listOf(source, context).map((row) => [row.id, row]));
}

/** The invariant every call must keep: one row per registry entry, same ids and order. */
export function assertRegistryAligned(rows) {
  assert.equal(rows.length, fontRegistry.length);
  assert.deepEqual(rows.map((row) => row.id), fontRegistry.map((entry) => entry.id));
  for (const [index, row] of rows.entries()) {
    assert.equal(row.label, fontRegistry[index].label);
    assert.equal(row.family, fontRegistry[index].family);
    assert.equal(row.familyId, fontRegistry[index].familyId);
    assert.equal(typeof row.text, "string");
    if (row.note !== undefined) assert.equal(typeof row.note, "string");
  }
}

/** The text of one row, failing loudly when the id is not registered. */
export function textOf(rows, id) {
  const row = rows instanceof Map ? rows.get(id) : rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw new Error(`no row with id ${id}`);
  return row.text;
}
