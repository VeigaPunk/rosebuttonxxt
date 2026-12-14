// Realistic runs: what a consumer sees for the common kinds of font selection. Every case
// also checks the registry invariant: one row per fontRegistry entry, same ids and order.

import assert from "node:assert/strict";
import test from "node:test";

import {
  cjkRun, genericRun, italicSmallCapsRun, listOf, normalSpacingRun, rowsOf, run,
  systemRun, textOf, variableRun, webFontRun, computed, assertRegistryAligned,
} from "./fixtures/font/runs.js";

const CASES = [
  {
    name: "system stack",
    source: systemRun,
    expected: {
      "longhand-font-family": 'font-family: "Segoe UI", system-ui, sans-serif;',
      "font-shorthand": 'font: 16px / 24px "Segoe UI", system-ui, sans-serif;',
      "size-pt": "font-size: 12pt;",
      "weight-name": "Regular",
      "line-height-percent": "line-height: 150%;",
      "derived-rendered-family": "system-ui",
      "derived-method": "Generic family",
      "derived-generic": "system-ui",
      "derived-stack-position": "2 of 3",
      "derived-stack": '1. "Segoe UI"\n2. system-ui\n3. sans-serif',
      "legacy-font": '<font face="Segoe UI, system-ui, sans-serif" size="3">…</font>',
      "inline-style": 'style="font: 16px / 24px &quot;Segoe UI&quot;, system-ui, sans-serif;"',
    },
  },
  {
    name: "loaded web font with src",
    source: webFontRun,
    expected: {
      "longhand-font-family": "font-family: Inter, sans-serif;",
      "font-shorthand": "font: 16px / 24px Inter, sans-serif;",
      "preload-link": '<link rel="preload" href="https://cdn.example/fonts/inter.woff2" as="font" type="font/woff2" crossorigin>',
      "derived-method": "@font-face",
      "derived-stack-position": "1 of 2",
      "cssom-font": 'element.style.font = "16px / 24px Inter, sans-serif";',
    },
  },
  {
    name: "variable font with font-variation-settings",
    source: variableRun,
    expected: {
      "longhand-font-variation-settings": 'font-variation-settings: "wght" 650, "wdth" 87.5;',
      "font-shorthand": "font: 650 16px / 24px InterVar, sans-serif;",
      "font-shorthand-followups": 'font-feature-settings: "ss01";\nfont-variation-settings: "wght" 650, "wdth" 87.5;\nletter-spacing: 0.5px;',
      "weight-keyword": "",
      "weight-name": "",
      "letter-spacing-em": "letter-spacing: 0.0313em;",
      "font-face-load": 'await document.fonts.load("650 16px InterVar");',
    },
  },
  {
    name: "italic small-caps condensed",
    source: italicSmallCapsRun,
    expected: {
      "longhand-font-style": "font-style: italic;",
      "longhand-font-stretch": "font-stretch: 75%;",
      "font-shorthand": 'font: italic small-caps 700 condensed 16px / 24px "Source Serif 4", Georgia, serif;',
      "font-shorthand-followups": 'font-variant-ligatures: no-common-ligatures;\nfont-variant-numeric: oldstyle-nums;\nfont-kerning: normal;\nfont-feature-settings: "liga" 0;\nletter-spacing: 0.5px;\nword-spacing: 2px;',
      "weight-number": "font-weight: 700;",
      "weight-keyword": "font-weight: bold;",
      "weight-name": "Bold",
      "line-height-unitless": "line-height: 1.5;",
      "letter-spacing-px": "letter-spacing: 0.5px;",
      "canvas-font": 'ctx.font = "italic small-caps 700 16px \\"Source Serif 4\\", Georgia, serif";',
      "derived-rendered-family": '"Source Serif 4"',
      "derived-method": "Local font",
    },
  },
  {
    name: "generic-only stack",
    source: genericRun,
    expected: {
      "longhand-font-family": "font-family: sans-serif;",
      "font-shorthand": "font: 16px / 24px sans-serif;",
      "canvas-font": 'ctx.font = "16px sans-serif";',
      "legacy-font": '<font face="sans-serif" size="3">…</font>',
      "derived-rendered-family": "sans-serif",
      "derived-method": "Generic family",
      "derived-generic": "sans-serif",
      "font-face-rule": "",
      "font-face-local": "",
      "preload-link": "",
      "font-face-constructor": "",
      "font-face-add": "",
      "font-face-load": "",
    },
  },
  {
    name: "CJK family that needs quoting",
    source: cjkRun,
    expected: {
      "longhand-font-family": 'font-family: "思源黑體 2.0", "Noto Sans CJK SC", sans-serif;',
      "font-shorthand": 'font: 500 16px / 24px "思源黑體 2.0", "Noto Sans CJK SC", sans-serif;',
      "derived-rendered-family": '"思源黑體 2.0"',
      "derived-stack": '1. "思源黑體 2.0"\n2. "Noto Sans CJK SC"\n3. sans-serif',
      "font-face-load": 'await document.fonts.load("500 16px \\"思源黑體 2.0\\"");',
      "inline-style": 'style="font: 500 16px / 24px &quot;思源黑體 2.0&quot;, &quot;Noto Sans CJK SC&quot;, sans-serif;"',
    },
  },
  {
    name: "normal line-height and letter-spacing",
    source: normalSpacingRun,
    expected: {
      "longhand-line-height": "line-height: normal;",
      "line-height-normal": "line-height: normal;",
      "line-height-unitless": "",
      "line-height-px": "",
      "line-height-percent": "",
      "longhand-letter-spacing": "letter-spacing: normal;",
      "letter-spacing-normal": "letter-spacing: normal;",
      "letter-spacing-px": "",
      "letter-spacing-em": "",
      "font-shorthand": 'font: 16px "Segoe UI", system-ui, sans-serif;',
      "inline-style": 'style="font: 16px &quot;Segoe UI&quot;, system-ui, sans-serif;"',
    },
  },
];

for (const { name, source, expected } of CASES) {
  test(`realistic run: ${name}`, () => {
    const rows = rowsOf(source);
    assertRegistryAligned(listOf(source));
    for (const [id, text] of Object.entries(expected)) {
      assert.equal(textOf(rows, id), text, `${name}: ${id}`);
    }
  });
}

test("a loaded web font rebuilds @font-face, local(), preload and the FontFace API", () => {
  const rows = rowsOf(webFontRun);
  assert.equal(textOf(rows, "font-face-rule"), [
    "@font-face {",
    "  font-family: Inter;",
    "  font-style: normal;",
    "  font-weight: 400;",
    "  font-stretch: 100%;",
    "  unicode-range: U+0000-00FF;",
    "  font-display: swap;",
    '  src: url("https://cdn.example/fonts/inter.woff2") format("woff2");',
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-local"), [
    "@font-face {",
    "  font-family: Inter;",
    "  font-style: normal;",
    "  font-weight: 400;",
    "  font-stretch: 100%;",
    '  src: local("Inter");',
    "}",
  ].join("\n"));
  assert.equal(rows.get("font-face-local").note, "Local font names differ by platform; local() must match the name the font is installed under.");
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("Inter", "url(\\"https://cdn.example/fonts/inter.woff2\\")", { style: "normal", weight: "400", stretch: "100%", unicodeRange: "U+0000-00FF", display: "swap" });');
  assert.equal(textOf(rows, "font-face-add"), "document.fonts.add(face);");
  assert.equal(textOf(rows, "font-face-load"), 'await document.fonts.load("16px Inter");');

  const block = textOf(rows, "declaration-block");
  assert.ok(block.startsWith("p.lead {\n  font-family: Inter, sans-serif;\n  font-size: 16px;\n"), block);
  assert.ok(block.includes("\n  font-variant-ligatures: normal;\n"), block);
  assert.ok(block.endsWith("\n}"), block);
});

test("a variable font carries its settings into the shorthand follow-ups and face descriptors", () => {
  const rows = rowsOf(variableRun);
  assert.equal(textOf(rows, "font-face-rule"), [
    "@font-face {",
    "  font-family: InterVar;",
    "  font-style: normal;",
    "  font-weight: 100 900;",
    "  font-stretch: 75% 100%;",
    '  font-feature-settings: "ss01";',
    '  font-variation-settings: "wght" 650, "wdth" 87.5;',
    '  src: url("https://cdn.example/fonts/inter-var.woff2") format("woff2");',
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("InterVar", "url(\\"https://cdn.example/fonts/inter-var.woff2\\")", { style: "normal", weight: "100 900", stretch: "75% 100%", featureSettings: "\\"ss01\\"", variationSettings: "\\"wght\\" 650, \\"wdth\\" 87.5" });');
  assert.equal(textOf(rows, "inline-style"), 'style="font: 650 16px / 24px InterVar, sans-serif; font-feature-settings: &quot;ss01&quot;; font-variation-settings: &quot;wght&quot; 650, &quot;wdth&quot; 87.5; letter-spacing: 0.5px;"');
});

test("italic small caps and condensed reach canvas, SVG and the load call", () => {
  const rows = rowsOf(italicSmallCapsRun);
  assert.equal(textOf(rows, "canvas-font-stretch"), 'ctx.fontStretch = "75%";');
  assert.equal(textOf(rows, "canvas-font-variant-caps"), 'ctx.fontVariantCaps = "small-caps";');
  assert.equal(textOf(rows, "font-face-load"), 'await document.fonts.load("italic small-caps 700 condensed 16px \\"Source Serif 4\\"");');
  assert.equal(textOf(rows, "svg-presentation-attributes"), '<text font-family="&quot;Source Serif 4&quot;, Georgia, serif" font-size="16px" font-style="italic" font-weight="700" font-stretch="75%" font-variant="small-caps" letter-spacing="0.5px" word-spacing="2px">…</text>');
  assert.equal(textOf(rows, "custom-font"), '--font: italic small-caps 700 condensed 16px / 24px "Source Serif 4", Georgia, serif;');
  assert.equal(textOf(rows, "inline-style"), 'style="font: italic small-caps 700 condensed 16px / 24px &quot;Source Serif 4&quot;, Georgia, serif; font-variant-ligatures: no-common-ligatures; font-variant-numeric: oldstyle-nums; font-kerning: normal; font-feature-settings: &quot;liga&quot; 0; letter-spacing: 0.5px; word-spacing: 2px;"');
});

test("a generic-only run loads no FontFace and no asset", () => {
  const rows = rowsOf(genericRun);
  assert.equal(rows.get("font-face-rule").text, "");
  assert.equal(rows.get("font-face-local").text, "");
  assert.equal(rows.get("preload-link").text, "");
  assert.equal(rows.get("font-face-constructor").text, "");
  assert.equal(textOf(rows, "font-face-add"), "");
  assert.equal(textOf(rows, "font-face-load"), "");
  assert.equal(textOf(rows, "derived-generic"), "sans-serif");
});

test("a CJK family is quoted in declarations and escaped inside JS strings", () => {
  const rows = rowsOf(cjkRun);
  assert.equal(textOf(rows, "font-face-constructor"), 'const face = new FontFace("思源黑體 2.0", "local(\\"思源黑體 2.0\\")");');
  assert.equal(textOf(rows, "canvas-font"), 'ctx.font = "500 16px \\"思源黑體 2.0\\", \\"Noto Sans CJK SC\\", sans-serif";');
  assert.equal(textOf(rows, "custom-font"), '--font: 500 16px / 24px "思源黑體 2.0", "Noto Sans CJK SC", sans-serif;');
});

test("quotes, backslashes, double spaces and reserved names are CSS-escaped", () => {
  const escaped = run({
    computed: computed({
      fontFamily: '"Q\\"uote", "a\\a b", "My  Font", inherit, system-ui',
    }),
    rendered: { family: 'Q"uote', method: "local" },
  });
  const rows = rowsOf(escaped);
  assert.equal(textOf(rows, "longhand-font-family"), 'font-family: "Q\\"uote", "a\\a b", "My  Font", "inherit", system-ui;');
  assert.equal(textOf(rows, "derived-stack"), '1. "Q\\"uote"\n2. "a\\a b"\n3. "My  Font"\n4. "inherit"\n5. system-ui');
  assert.equal(textOf(rows, "derived-rendered-family"), '"Q\\"uote"');
  assert.equal(textOf(rows, "font-shorthand"), 'font: 16px / 24px "Q\\"uote", "a\\a b", "My  Font", "inherit", system-ui;');
  // The escaped newline stays an escape; no raw line break leaks into a declaration.
  assert.ok(!textOf(rows, "longhand-font-family").includes("\n"));
  assert.ok(textOf(rows, "longhand-font-family").includes("\\a "));
});
