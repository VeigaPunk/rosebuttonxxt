// Hostile JSON: missing fields, wrong types, huge strings, NaN sizes, malformed faces and
// getters that throw. Every call must return the full registry, never throw.

import assert from "node:assert/strict";
import test from "node:test";

import { formatFontAll } from "../src/font/index.js";
import {
  assertRegistryAligned, computed, run, textOf,
} from "./fixtures/font/runs.js";

const MAX_TEXT = 30000;

function check(source, context) {
  let rows;
  assert.doesNotThrow(() => {
    rows = formatFontAll(source, context);
  });
  assertRegistryAligned(rows);
  return rows;
}

function assertBounded(rows) {
  for (const row of rows) {
    assert.equal(typeof row.text, "string");
    assert.ok(row.text.length <= MAX_TEXT, `${row.id} is ${row.text.length} characters`);
    assert.ok(!row.text.includes("\u0000"), `${row.id} contains NUL`);
    assert.ok(!row.text.includes("undefined"), `${row.id} leaks undefined`);
    assert.ok(!row.text.includes("NaN"), `${row.id} leaks NaN`);
    assert.ok(!row.text.includes("Infinity"), `${row.id} leaks Infinity`);
    if (row.note !== undefined) {
      assert.equal(typeof row.note, "string");
      assert.ok(row.note.length <= 2048, `${row.id} note is too long`);
    }
  }
}

test("no run, primitives and arrays produce the full empty registry", () => {
  const inputs = [
    undefined, null, 0, 1, -1, Number.NaN, Number.POSITIVE_INFINITY, "", "run", true, false,
    Symbol("run"), 10n, [], [1, 2], () => "run", new Date(0),
  ];
  for (const source of inputs) {
    const rows = check(source);
    for (const row of rows) {
      assert.equal(row.text, "", String(source));
      assert.equal(row.note, undefined, String(source));
    }
  }
});

test("wrong computed and rendered types never become text", () => {
  const rows = check({
    computed: {
      fontFamily: 42,
      fontSize: null,
      fontWeight: {},
      fontStyle: [],
      fontStretch: true,
      fontVariantCaps: () => "small-caps",
      lineHeight: { value: "24px" },
      letterSpacing: false,
    },
    parentFontSizePx: "16",
    element: "p.lead",
    rendered: "font-face",
    faces: "nope",
  });
  assertBounded(rows);
  for (const row of rows) assert.equal(row.text, "");
});

test("missing fields leave only the rows the data supports", () => {
  const rows = check({ computed: { fontFamily: "Inter", fontSize: "16px" } });
  assert.equal(textOf(rows, "longhand-font-family"), "font-family: Inter;");
  assert.equal(textOf(rows, "longhand-font-size"), "font-size: 16px;");
  assert.equal(textOf(rows, "size-pt"), "font-size: 12pt;");
  assert.equal(textOf(rows, "size-rem"), "");
  assert.equal(textOf(rows, "font-shorthand"), "font: 16px Inter;");
  assert.equal(textOf(rows, "inline-style"), 'style="font: 16px Inter;"');
  assert.equal(textOf(rows, "derived-stack"), "1. Inter");
  assert.ok(textOf(rows, "declaration-block").startsWith(".element {\n  font-family: Inter;\n"));
  assert.equal(textOf(rows, "derived-rendered-family"), "");
  assert.equal(textOf(rows, "font-face-rule"), "");
  assert.equal(textOf(rows, "preload-link"), "");
});

test("a million-character value is capped and stays well under the output bound", () => {
  const huge = "x".repeat(1_000_000);
  const rows = check({
    computed: {
      fontFamily: huge,
      fontSize: huge,
      fontWeight: huge,
      fontStyle: huge,
      fontStretch: huge,
      lineHeight: huge,
      letterSpacing: huge,
      wordSpacing: huge,
      fontFeatureSettings: huge,
      fontVariationSettings: huge,
    },
    parentFontSizePx: 16,
    element: { description: huge },
    rendered: { family: huge, method: huge, generic: huge, note: huge },
    faces: [{
      family: huge,
      style: huge,
      weight: huge,
      stretch: huge,
      src: huge,
      unicodeRange: huge,
      display: huge,
      featureSettings: huge,
      variationSettings: huge,
    }],
  });
  assertBounded(rows);
  assert.ok(textOf(rows, "longhand-font-family").startsWith("font-family: "));
  assert.ok(textOf(rows, "longhand-font-family").length < 3000);
  assert.ok(textOf(rows, "derived-note").length <= 1024);
  assert.ok(textOf(rows, "size-px") === "");
});

test("NaN and infinite references only empty the rows that need them", () => {
  const rows = check({
    computed: {
      fontFamily: "Inter",
      fontSize: "16px",
      lineHeight: "24px",
      letterSpacing: "0.5px",
    },
    parentFontSizePx: Number.NaN,
    element: { description: "p" },
  }, {
    rootFontSizePx: Number.POSITIVE_INFINITY,
    viewport: { width: -1, height: Number.NaN },
  });
  assertBounded(rows);
  assert.equal(textOf(rows, "size-px"), "font-size: 16px;");
  assert.equal(textOf(rows, "size-em"), "");
  assert.equal(textOf(rows, "size-percent"), "");
  assert.equal(textOf(rows, "size-rem"), "");
  assert.equal(textOf(rows, "size-vw"), "");
  assert.equal(textOf(rows, "size-vh"), "");
  assert.equal(textOf(rows, "size-keyword"), "font-size: medium;");
  assert.equal(textOf(rows, "line-height-unitless"), "line-height: 1.5;");
  assert.equal(textOf(rows, "letter-spacing-em"), "letter-spacing: 0.0313em;");
  assert.equal(textOf(rows, "font-shorthand"), "font: 16px / 24px Inter;");
});

test("a huge family stack is capped and CSS-escaped, never a raw line break", () => {
  const stack = Array.from({ length: 5000 }, (_, index) => `"F\\"${index}\\a b"`).join(", ");
  const rows = check({
    computed: {
      fontFamily: stack,
      fontSize: "16px",
      fontWeight: "400",
      lineHeight: "normal",
      letterSpacing: "normal",
    },
    rendered: { family: 'F"0\nb', method: "local" },
    parentFontSizePx: 16,
  });
  assertBounded(rows);
  const stackText = textOf(rows, "derived-stack");
  assert.equal(stackText.split("\n").length, 32);
  const family = textOf(rows, "longhand-font-family");
  assert.ok(family.includes('\\"'), family.slice(0, 200));
  assert.ok(family.includes("\\a "), family.slice(0, 200));
  assert.ok(!family.includes("\n"));
});

test("only the first 32 faces and the first 8 constructor calls are used", () => {
  const faces = Array.from({ length: 100 }, (_, index) => ({
    family: "Inter",
    style: "normal",
    weight: "400",
    stretch: "100%",
    src: `url("https://cdn.example/${index}.woff2") format("woff2")`,
  }));
  const rows = check(run({
    computed: computed({ fontFamily: "Inter", fontSize: "16px" }),
    rendered: { family: "Inter", method: "font-face" },
    faces,
  }));
  assertBounded(rows);
  assert.equal(textOf(rows, "font-face-rule").split("@font-face").length - 1, 32);
  assert.equal(textOf(rows, "preload-link").split("\n").length, 32);
  assert.equal(textOf(rows, "font-face-constructor").split("\n").length, 8);
  assert.equal(textOf(rows, "font-face-add").split("\n").length, 8);
});

test("throwing getters on the run and the context do not escape", () => {
  const source = {};
  for (const key of ["computed", "rendered", "faces", "element", "parentFontSizePx"]) {
    Object.defineProperty(source, key, { get() { throw new Error(`boom:${key}`); } });
  }
  const context = {};
  for (const key of ["rootFontSizePx", "viewport"]) {
    Object.defineProperty(context, key, { get() { throw new Error(`boom:${key}`); } });
  }
  const rows = check(source, context);
  assertBounded(rows);
  for (const row of rows) assert.equal(row.text, "");
});

test("an element description cannot close the declaration block", () => {
  const rows = check({
    computed: { fontFamily: "Inter", fontSize: "16px" },
    element: { description: "p { color: red; } body" },
  });
  const block = textOf(rows, "declaration-block");
  const firstLine = block.split("\n")[0];
  assert.equal(firstLine, "p color: red body {");
  assert.equal(block.match(/{/g).length, 1);
  assert.equal(block.match(/}/g).length, 1);
});

test("lone surrogates become U+FFFD while real pairs survive", () => {
  const rows = check({
    computed: {
      fontFamily: '"A\uD800B", "\u{1F600} Sans"',
      fontSize: "16px",
      lineHeight: "24px",
    },
    rendered: { note: "bad \uDFFF" },
    element: { description: "p\uD800" },
  });
  const family = textOf(rows, "longhand-font-family");
  assert.ok(family.includes("A\uFFFDB"), family);
  assert.ok(family.includes("\u{1F600} Sans"), family);
  assert.ok(!/[\uD800-\uDFFF]/u.test(family));
  assert.equal(textOf(rows, "derived-note"), "bad \uFFFD");
  assert.ok(!/[\uD800-\uDFFF]/u.test(textOf(rows, "derived-note")));
});

test("a zero font size never divides into a broken em value", () => {
  const rows = check({
    computed: {
      fontFamily: "Inter",
      fontSize: "0px",
      lineHeight: "normal",
      letterSpacing: "0.5px",
    },
  });
  assert.equal(textOf(rows, "size-px"), "font-size: 0px;");
  assert.equal(textOf(rows, "letter-spacing-px"), "letter-spacing: 0.5px;");
  assert.equal(textOf(rows, "letter-spacing-em"), "");
});

test("raw controls and escaped newlines stay out of the single-line declarations", () => {
  const rows = check({
    computed: {
      fontFamily: '"A\u0000B\nC", "D\\a E"',
      fontSize: "16px",
      fontWeight: "400",
      lineHeight: "normal",
      letterSpacing: "normal",
    },
    parentFontSizePx: 16,
  });
  const family = textOf(rows, "longhand-font-family");
  assert.ok(!family.includes("\u0000"));
  assert.ok(!family.includes("\n"));
  assert.ok(family.includes('"D\\a E"'), family);
});
