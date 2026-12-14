import test from "node:test";
import assert from "node:assert/strict";

import * as color from "../src/color/index.js";
import * as font from "../src/font/index.js";
import { renderFamilies, renderFont, renderPixel } from "../src/ui/render.js";
import {
  allByClass,
  byClass,
  click,
  elementsIn,
  flush,
  makeClipboard,
  makeDocument,
} from "./ui-render.test.js";

const core = {
  fromRgba8: color.fromRgba8,
  formatAll: color.formatAll,
  parseColor: color.parseColor,
  formatFontAll: font.formatFontAll,
};

const CONTEXT = { rootFontSizePx: 16, viewport: { width: 800, height: 600 } };

function pixelResult() {
  return {
    kind: "pixel",
    at: 1_700_000_000_000,
    rgba: [255, 92, 138, 255],
    point: { x: 120, y: 240 },
    device: { x: 120, y: 240 },
    scale: 1,
  };
}

function fontResult() {
  const run = {
    chars: 4,
    sample: "Demo",
    element: { description: "p.demo" },
    parentFontSizePx: 16,
    computed: {
      fontFamily: '"Demo Sans", sans-serif',
      fontSize: "20px",
      fontWeight: "600",
      fontStyle: "normal",
      fontStretch: "100%",
      fontVariantCaps: "normal",
      fontVariantLigatures: "common-ligatures",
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
      lineHeight: "28px",
      letterSpacing: "normal",
      wordSpacing: "normal",
      textTransform: "none",
      color: "rgb(255, 92, 138)",
    },
    rendered: { family: "Demo Sans", method: "font-face" },
    faces: [{
      family: "Demo Sans",
      style: "normal",
      weight: "600",
      stretch: "100%",
      unicodeRange: "U+0000-00FF",
      display: "swap",
      status: "loaded",
      src: 'url("https://example.invalid/demo.woff2") format("woff2")',
      sheet: "inline",
    }],
  };
  return {
    kind: "font",
    at: 1_700_000_000_001,
    report: {
      text: "Demo",
      chars: 4,
      truncated: false,
      root: { fontSizePx: 16 },
      viewport: { width: 800, height: 600 },
      runs: [run],
      notes: [],
    },
  };
}

function rowsWith(root, attribute) {
  return elementsIn(root).filter((element) =>
    element.localName === "li" && element.classList.contains("row") && element.hasAttribute(attribute));
}

function assertCompleteRows(root, expected) {
  const actual = rowsWith(root, "data-row-id");
  assert.equal(actual.length, expected.length);
  assert.deepEqual(new Set(actual.map((row) => row.getAttribute("data-row-id"))), new Set(expected.map((row) => row.id)));
  for (const row of expected) {
    const element = actual.find((candidate) => candidate.getAttribute("data-row-id") === row.id);
    const empty = row.text === "";
    assert.equal(byClass(element, "value").textContent, empty ? "Not applicable" : row.text, row.id);
    assert.equal(element.getAttribute("data-empty"), String(empty), row.id);
    assert.equal(byClass(element, "copy").disabled, empty, row.id);
    assert.equal(byClass(element, "copy-text").textContent, empty ? "No value" : "Copy", row.id);
  }
}

function familyIds(root) {
  return allByClass(root, "family")
    .filter((element) => element.localName === "details")
    .map((element) => element.getAttribute("data-family-id"));
}

function notationScope(root, scope) {
  return elementsIn(root).find((element) => element.getAttribute("data-notations-for") === scope);
}

test("the real pixel core shows all 43 rows once, with common answers first and no false gamut note", () => {
  const document = makeDocument();
  const result = pixelResult();
  const expected = color.formatAll(color.fromRgba8(...result.rgba));
  assert.equal(expected.length, 43);
  const element = renderPixel(result, core, { document });

  assertCompleteRows(element, expected);
  assert.equal(byClass(element, "gamut-note"), null, "an 8-bit sRGB pixel needs no gamut explanation");
  assert.deepEqual(
    rowsWith(byClass(element, "quick-answers"), "data-quick-row-id").map((row) => row.getAttribute("data-quick-row-id")),
    ["hex6", "rgb", "hsl", "oklch"],
  );
  assert.deepEqual(familyIds(element), ["css-srgb", "css-wide", "numeric", "terminal", "platform", "derived"]);
  for (const family of allByClass(element, "family")) assert.equal(family.open, false);
});

test("a translucent pixel puts the alpha-bearing hex first", () => {
  const document = makeDocument();
  const result = { ...pixelResult(), rgba: [255, 92, 138, 128] };
  const element = renderPixel(result, core, { document });
  const quick = rowsWith(byClass(element, "quick-answers"), "data-quick-row-id");
  assert.deepEqual(quick.map((row) => row.getAttribute("data-quick-row-id")), ["hex8", "rgb", "hsl", "oklch"]);
  assert.equal(byClass(quick[0], "value").textContent, "#ff5c8a80");
});

test("the gamut explanation appears exactly when a real row is out of gamut or mapped", () => {
  const document = makeDocument();
  const parsed = color.parseColor("color(display-p3 1 0 0)");
  assert.equal(parsed.ok, true);
  const rows = color.formatAll(parsed.color);
  assert.ok(rows.some((row) => row.text !== "" && (row.inGamut === false || row.mapped)));
  assert.ok(byClass(renderFamilies(rows, { document }, "pixel"), "gamut-note"));

  const ordinary = color.formatAll(color.fromRgba8(1, 2, 3, 255));
  assert.ok(ordinary.every((row) => row.text === "" || (row.inGamut !== false && !row.mapped)));
  assert.equal(byClass(renderFamilies(ordinary, { document }, "pixel"), "gamut-note"), null);
});

test("the real font core shows all 70 rows, all 17 families and the four common answers first", () => {
  const document = makeDocument();
  const result = fontResult();
  const expected = font.formatFontAll(result.report.runs[0], CONTEXT);
  assert.equal(expected.length, 70);
  const element = renderFont(result, core, { document });
  const definitions = notationScope(element, "font-run-1");

  assertCompleteRows(definitions, expected);
  assert.deepEqual(
    rowsWith(byClass(definitions, "quick-answers"), "data-quick-row-id").map((row) => row.getAttribute("data-quick-row-id")),
    ["font-shorthand", "longhand-font-family", "size-px", "weight-number"],
  );
  assert.deepEqual(familyIds(definitions), [
    "css-shorthand", "css-longhands", "css-size", "css-weight", "css-line-height",
    "css-letter-spacing", "css-block", "css-inline", "css-custom", "font-face",
    "font-preload", "cssom", "font-face-api", "canvas", "svg", "legacy", "derived",
  ]);
});

test("real declaration, @font-face and FontFace rows preserve every character when copied", async () => {
  const document = makeDocument();
  const clipboard = makeClipboard();
  const result = fontResult();
  const expected = font.formatFontAll(result.report.runs[0], CONTEXT);
  const element = renderFont(result, core, { document, clipboard });
  const definitions = notationScope(element, "font-run-1");

  for (const id of ["declaration-block", "font-face-rule", "font-face-constructor"]) {
    const row = rowsWith(definitions, "data-row-id").find((candidate) => candidate.getAttribute("data-row-id") === id);
    const expectedRow = expected.find((candidate) => candidate.id === id);
    assert.ok(expectedRow.text.length > 120, `${id} exercises a long value`);
    const value = byClass(row, "value");
    assert.equal(value.localName, "pre", `${id} uses a readable block`);
    assert.equal(value.textContent, expectedRow.text);
    assert.equal(row.getAttribute("data-multiline"), "true");
    click(byClass(row, "copy"));
  }
  await flush();
  assert.deepEqual(clipboard.writes, ["declaration-block", "font-face-rule", "font-face-constructor"]
    .map((id) => expected.find((row) => row.id === id).text));
});
