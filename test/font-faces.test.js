// @font-face reconstruction, preload links, the FontFace API, canvas, SVG and legacy edges.

import assert from "node:assert/strict";
import test from "node:test";

import { computed, rowsOf, run, textOf } from "./fixtures/font/runs.js";

function face(overrides = {}) {
  return {
    family: "Inter",
    style: "normal",
    weight: "400",
    stretch: "100%",
    src: "",
    ...overrides,
  };
}

function faceRun(faces, overrides = {}) {
  return run({
    computed: computed({ fontFamily: '"Inter", sans-serif', ...overrides.computed }),
    rendered: { family: "Inter", method: "font-face", ...overrides.rendered },
    faces,
  });
}

test("a face without src still rebuilds the descriptor block and says what is missing", () => {
  const rows = rowsOf(faceRun([face({ style: "italic", weight: "700", stretch: "75%" })]));
  assert.equal(textOf(rows, "font-face-rule"), [
    "@font-face {",
    "  font-family: Inter;",
    "  font-style: italic;",
    "  font-weight: 700;",
    "  font-stretch: 75%;",
    "}",
  ].join("\n"));
  assert.equal(rows.get("font-face-rule").note, "One or more faces have no readable src.");
  assert.equal(textOf(rows, "font-face-local"), [
    "@font-face {",
    "  font-family: Inter;",
    "  font-style: italic;",
    "  font-weight: 700;",
    "  font-stretch: 75%;",
    '  src: local("Inter");',
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("Inter", "local(\\"Inter\\")", { style: "italic", weight: "700", stretch: "75%" });');
  assert.equal(textOf(rows, "preload-link"), "");
});

test("a local()-only src is reused by the local form and the FontFace constructor", () => {
  const rows = rowsOf(faceRun([face({ src: 'local("Inter Italic"), local("Inter")' })]));
  assert.equal(textOf(rows, "font-face-rule"), [
    "@font-face {",
    "  font-family: Inter;",
    "  font-style: normal;",
    "  font-weight: 400;",
    "  font-stretch: 100%;",
    '  src: local("Inter Italic"), local("Inter");',
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-local"), [
    "@font-face {",
    "  font-family: Inter;",
    "  font-style: normal;",
    "  font-weight: 400;",
    "  font-stretch: 100%;",
    '  src: local("Inter Italic"), local("Inter");',
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("Inter", "local(\\"Inter Italic\\")", { style: "normal", weight: "400", stretch: "100%" });');
  assert.equal(textOf(rows, "preload-link"), "");
});

test("preload lists each unique URL with its type and escapes the href", () => {
  const src = [
    'url("https://cdn.example/a.woff2?v=1") format("woff2")',
    "url(https://cdn.example/b.woff) format(\"woff\")",
    'url("https://cdn.example/a.woff2?v=1") format("woff2")',
    'url("data:font/woff2;base64,AAA") format("woff2")',
    'url("https://cdn.example/c.ttf#x") format("truetype")',
    'url("https://cdn.example/d.woff2?a=1&b=2") format("woff2")',
  ].join(", ");
  const rows = rowsOf(faceRun([face({ src })]));
  assert.equal(textOf(rows, "preload-link"), [
    '<link rel="preload" href="https://cdn.example/a.woff2?v=1" as="font" type="font/woff2" crossorigin>',
    '<link rel="preload" href="https://cdn.example/b.woff" as="font" type="font/woff" crossorigin>',
    '<link rel="preload" href="https://cdn.example/c.ttf#x" as="font" type="font/ttf" crossorigin>',
    '<link rel="preload" href="https://cdn.example/d.woff2?a=1&amp;b=2" as="font" type="font/woff2" crossorigin>',
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("Inter", "url(\\"https://cdn.example/a.woff2?v=1\\")", { style: "normal", weight: "400", stretch: "100%" });');
});

test("multiple faces become numbered constructor and add statements", () => {
  const rows = rowsOf(faceRun([
    face({ weight: "400", src: 'url("https://cdn.example/regular.woff2") format("woff2")' }),
    face({ style: "italic", weight: "700", src: 'url("https://cdn.example/bold-italic.woff2") format("woff2")' }),
  ]));
  assert.equal(textOf(rows, "font-face-constructor"), [
    'const face1 = new FontFace("Inter", "url(\\"https://cdn.example/regular.woff2\\")", { style: "normal", weight: "400", stretch: "100%" });',
    'const face2 = new FontFace("Inter", "url(\\"https://cdn.example/bold-italic.woff2\\")", { style: "italic", weight: "700", stretch: "100%" });',
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-add"), "document.fonts.add(face1);\ndocument.fonts.add(face2);");
  assert.equal(textOf(rows, "preload-link").split("\n").length, 2);
});

test("a face without a family falls back to the rendered family, which is CSS-quoted", () => {
  const rows = rowsOf(faceRun([
    face({ family: "", src: 'url("https://cdn.example/source-serif.woff2")' }),
  ], {
    computed: { fontFamily: '"Source Serif 4", serif' },
    rendered: { family: "Source Serif 4", method: "font-face" },
  }));
  assert.equal(textOf(rows, "font-face-rule"), [
    "@font-face {",
    '  font-family: "Source Serif 4";',
    "  font-style: normal;",
    "  font-weight: 400;",
    "  font-stretch: 100%;",
    '  src: url("https://cdn.example/source-serif.woff2");',
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("Source Serif 4", "url(\\"https://cdn.example/source-serif.woff2\\")", { style: "normal", weight: "400", stretch: "100%" });');
});

test("a face with no family is skipped by @font-face but its URL can still be preloaded", () => {
  const rows = rowsOf(faceRun([
    face({ family: "", src: 'url("https://cdn.example/orphan.woff2")' }),
  ], { rendered: { family: "", method: "font-face" } }));
  assert.equal(textOf(rows, "font-face-rule"), "");
  assert.equal(textOf(rows, "font-face-local"), "");
  assert.equal(textOf(rows, "font-face-constructor"), "");
  assert.equal(textOf(rows, "preload-link"), '<link rel="preload" href="https://cdn.example/orphan.woff2" as="font" type="font/woff2" crossorigin>');
});

test("no faces but a rendered font still gives a local FontFace snippet and a load call", () => {
  const rows = rowsOf(faceRun([]));
  assert.equal(textOf(rows, "font-face-rule"), "");
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("Inter", "local(\\"Inter\\")");');
  assert.equal(textOf(rows, "font-face-add"), "document.fonts.add(face);");
  assert.equal(textOf(rows, "font-face-load"), 'await document.fonts.load("16px Inter");');
});

test("FontFace rows need a real family and a usable size", () => {
  const noSize = rowsOf(faceRun([], { computed: { fontSize: "not-a-size" } }));
  assert.equal(textOf(noSize, "font-face-constructor"), 'const face = new FontFace("Inter", "local(\\"Inter\\")");');
  assert.equal(textOf(noSize, "font-face-add"), "document.fonts.add(face);");
  assert.equal(textOf(noSize, "font-face-load"), "");

  const noFamily = rowsOf(run({
    computed: computed({ fontFamily: "" }),
    rendered: { family: "", method: "local" },
  }));
  assert.equal(textOf(noFamily, "font-face-constructor"), "");
  assert.equal(textOf(noFamily, "font-face-add"), "");
  assert.equal(textOf(noFamily, "font-face-load"), "");
});

test("ctx.font carries style, caps and weight but leaves stretch to ctx.fontStretch", () => {
  const rows = rowsOf(run({
    computed: computed({
      fontFamily: "Inter, sans-serif",
      fontStyle: "italic",
      fontWeight: "700",
      fontVariantCaps: "small-caps",
      fontStretch: "75%",
      fontSize: "16px",
    }),
    rendered: { family: "Inter", method: "local" },
  }));
  assert.equal(textOf(rows, "canvas-font"), 'ctx.font = "italic small-caps 700 16px Inter, sans-serif";');
  assert.equal(textOf(rows, "canvas-font-stretch"), 'ctx.fontStretch = "75%";');
  assert.equal(textOf(rows, "canvas-font-variant-caps"), 'ctx.fontVariantCaps = "small-caps";');
  assert.equal(textOf(rows, "canvas-font-kerning"), 'ctx.fontKerning = "auto";');
});

test("canvas and SVG rows are empty when their inputs are missing", () => {
  const rows = rowsOf(run({
    computed: {
      fontFamily: "",
      fontSize: "",
    },
    rendered: { family: "", method: "unknown" },
  }));
  assert.equal(textOf(rows, "canvas-font"), "");
  assert.equal(textOf(rows, "canvas-letter-spacing"), "");
  assert.equal(textOf(rows, "canvas-font-kerning"), "");
  assert.equal(textOf(rows, "canvas-font-stretch"), "");
  assert.equal(textOf(rows, "canvas-font-variant-caps"), "");
  assert.equal(textOf(rows, "svg-presentation-attributes"), "");
});

test("SVG omits a font-variant value the presentation attribute cannot express", () => {
  const rows = rowsOf(run({
    computed: computed({ fontVariantCaps: "all-small-caps" }),
  }));
  assert.equal(textOf(rows, "svg-presentation-attributes"), '<text font-family="&quot;Segoe UI&quot;, system-ui, sans-serif" font-size="16px" font-style="normal" font-weight="400" font-stretch="100%">…</text>');
});

test("legacy <font> degrades to whichever attributes are available", () => {
  const faceOnly = rowsOf(run({
    computed: computed({ fontSize: "not-a-size", fontFamily: "Inter, sans-serif" }),
  }));
  assert.equal(textOf(faceOnly, "legacy-font"), '<font face="Inter, sans-serif">…</font>');
  assert.equal(faceOnly.get("legacy-font").note, undefined);

  const sizeOnly = rowsOf(run({
    computed: computed({ fontFamily: "" }),
  }));
  assert.equal(textOf(sizeOnly, "legacy-font"), '<font size="3">…</font>');
  assert.equal(sizeOnly.get("legacy-font").note, "Legacy <font> has seven sizes; 3 (16px) is the nearest.");

  const none = rowsOf(run({
    computed: computed({ fontFamily: "", fontSize: "not-a-size" }),
  }));
  assert.equal(textOf(none, "legacy-font"), "");
});
