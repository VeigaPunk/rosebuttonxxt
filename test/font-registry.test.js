// The registry is the report's public shape: stable ids, one row per entry, every way a
// browser lets a font be defined represented exactly once as a family.

import assert from "node:assert/strict";
import test from "node:test";

import { fontRegistry, formatFontAll } from "../src/font/index.js";

const EXPECTED_IDS = [
  "longhand-font-family",
  "longhand-font-size",
  "longhand-font-weight",
  "longhand-font-style",
  "longhand-font-stretch",
  "longhand-font-variant-caps",
  "longhand-font-variant-ligatures",
  "longhand-font-variant-numeric",
  "longhand-font-variant-east-asian",
  "longhand-font-variant-alternates",
  "longhand-font-variant-position",
  "longhand-font-kerning",
  "longhand-font-optical-sizing",
  "longhand-font-size-adjust",
  "longhand-font-synthesis",
  "longhand-font-feature-settings",
  "longhand-font-variation-settings",
  "longhand-line-height",
  "longhand-letter-spacing",
  "longhand-word-spacing",
  "font-shorthand",
  "font-shorthand-followups",
  "size-px",
  "size-pt",
  "size-pc",
  "size-in",
  "size-cm",
  "size-mm",
  "size-q",
  "size-rem",
  "size-em",
  "size-percent",
  "size-vw",
  "size-vh",
  "size-keyword",
  "weight-number",
  "weight-keyword",
  "weight-name",
  "line-height-normal",
  "line-height-unitless",
  "line-height-px",
  "line-height-percent",
  "letter-spacing-px",
  "letter-spacing-em",
  "letter-spacing-normal",
  "declaration-block",
  "inline-style",
  "custom-longhands",
  "custom-font",
  "font-face-rule",
  "font-face-local",
  "preload-link",
  "cssom-longhands",
  "cssom-font",
  "font-face-constructor",
  "font-face-add",
  "font-face-load",
  "canvas-font",
  "canvas-letter-spacing",
  "canvas-font-kerning",
  "canvas-font-stretch",
  "canvas-font-variant-caps",
  "svg-presentation-attributes",
  "legacy-font",
  "derived-rendered-family",
  "derived-method",
  "derived-generic",
  "derived-stack-position",
  "derived-stack",
  "derived-note",
];

const EXPECTED_FAMILIES = [
  "css-longhands",
  "css-shorthand",
  "css-size",
  "css-weight",
  "css-line-height",
  "css-letter-spacing",
  "css-block",
  "css-inline",
  "css-custom",
  "font-face",
  "font-preload",
  "cssom",
  "font-face-api",
  "canvas",
  "svg",
  "legacy",
  "derived",
];

const FAMILY_COUNTS = {
  "css-longhands": 20,
  "css-shorthand": 2,
  "css-size": 13,
  "css-weight": 3,
  "css-line-height": 4,
  "css-letter-spacing": 3,
  "css-block": 1,
  "css-inline": 1,
  "css-custom": 2,
  "font-face": 2,
  "font-preload": 1,
  cssom: 2,
  "font-face-api": 3,
  canvas: 5,
  svg: 1,
  legacy: 1,
  derived: 6,
};

test("ids and order are the stable public list", () => {
  assert.deepEqual(fontRegistry.map((entry) => entry.id), EXPECTED_IDS);
});

test("families follow the contract's definition paths, in order, one label each", () => {
  const familyIds = [];
  for (const entry of fontRegistry) {
    if (familyIds.at(-1) !== entry.familyId) familyIds.push(entry.familyId);
  }
  assert.deepEqual(familyIds, EXPECTED_FAMILIES);

  const counts = {};
  const labels = {};
  for (const entry of fontRegistry) {
    counts[entry.familyId] = (counts[entry.familyId] ?? 0) + 1;
    labels[entry.familyId] ??= new Set();
    labels[entry.familyId].add(entry.family);
  }
  assert.deepEqual(counts, FAMILY_COUNTS);
  for (const [familyId, set] of Object.entries(labels)) {
    assert.equal(set.size, 1, `${familyId} has more than one display label`);
    assert.ok([...set][0].length > 0);
  }
});

test("every computed font property has its own longhand row", () => {
  const properties = [
    "font-family", "font-size", "font-weight", "font-style", "font-stretch",
    "font-variant-caps", "font-variant-ligatures", "font-variant-numeric",
    "font-variant-east-asian", "font-variant-alternates", "font-variant-position",
    "font-kerning", "font-optical-sizing", "font-size-adjust", "font-synthesis",
    "font-feature-settings", "font-variation-settings", "line-height", "letter-spacing",
    "word-spacing",
  ];
  const ids = fontRegistry.filter((entry) => entry.familyId === "css-longhands").map((entry) => entry.id);
  assert.deepEqual(ids, properties.map((property) => `longhand-${property}`));
});

test("every required size unit and weight form has a row", () => {
  const sizeLabels = fontRegistry.filter((entry) => entry.familyId === "css-size").map((entry) => entry.label);
  assert.deepEqual(sizeLabels, ["px", "pt", "pc", "in", "cm", "mm", "Q", "rem", "em", "%", "vw", "vh", "absolute-size keyword"]);
  const weightLabels = fontRegistry.filter((entry) => entry.familyId === "css-weight").map((entry) => entry.label);
  assert.deepEqual(weightLabels, ["number", "keyword", "common name"]);
  const lineHeightLabels = fontRegistry.filter((entry) => entry.familyId === "css-line-height").map((entry) => entry.label);
  assert.deepEqual(lineHeightLabels, ["normal", "unitless", "px", "%"]);
  const letterSpacingLabels = fontRegistry.filter((entry) => entry.familyId === "css-letter-spacing").map((entry) => entry.label);
  assert.deepEqual(letterSpacingLabels, ["px", "em", "normal"]);
});

test("registry identities are unique, lowercase and non-empty", () => {
  const ids = fontRegistry.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const entry of fontRegistry) {
    assert.deepEqual(Object.keys(entry), ["id", "label", "family", "familyId"]);
    assert.match(entry.id, /^[a-z0-9-]+$/, entry.id);
    assert.match(entry.familyId, /^[a-z0-9-]+$/, entry.id);
    assert.equal(typeof entry.label, "string");
    assert.ok(entry.label.length > 0);
    assert.equal(typeof entry.family, "string");
    assert.ok(entry.family.length > 0);
  }
});

test("an empty run reports every registry id, in order, with empty text", () => {
  for (const source of [undefined, {}, null]) {
    const rows = formatFontAll(source);
    assert.deepEqual(rows.map((row) => row.id), EXPECTED_IDS);
    assert.deepEqual(rows.map((row) => row.familyId), fontRegistry.map((entry) => entry.familyId));
    assert.deepEqual(rows.map((row) => row.label), fontRegistry.map((entry) => entry.label));
    assert.deepEqual(rows.map((row) => row.family), fontRegistry.map((entry) => entry.family));
    for (const row of rows) {
      assert.deepEqual(Object.keys(row), ["id", "label", "family", "familyId", "text"]);
      assert.equal(row.text, "");
      assert.equal("note" in row, false);
    }
  }
});
