// Unit conversions, shorthand carry rules, and the concrete declaration / CSSOM / canvas /
// SVG / legacy forms. Values are checked exactly, not just by shape.

import assert from "node:assert/strict";
import test from "node:test";

import { computed, rowsOf, run, textOf } from "./fixtures/font/runs.js";

function runWith(overrides, extra = {}) {
  return run({ ...extra, computed: computed(overrides) });
}

test("18px converts to every CSS size unit", () => {
  const rows = rowsOf(runWith({ fontSize: "18px" }, { parentFontSizePx: 17 }));
  const expected = {
    "size-px": "font-size: 18px;",
    "size-pt": "font-size: 13.5pt;",
    "size-pc": "font-size: 1.125pc;",
    "size-in": "font-size: 0.1875in;",
    "size-cm": "font-size: 0.4763cm;",
    "size-mm": "font-size: 4.7625mm;",
    "size-q": "font-size: 19.05Q;",
    "size-rem": "font-size: 1.125rem;",
    "size-em": "font-size: 1.0588em;",
    "size-percent": "font-size: 105.8824%;",
    "size-vw": "font-size: 1.4063vw;",
    "size-vh": "font-size: 2.25vh;",
    "size-keyword": "font-size: large;",
  };
  for (const [id, text] of Object.entries(expected)) assert.equal(textOf(rows, id), text, id);
});

test("rem, em, percent, vw and vh use the context, not a hard-coded 16px", () => {
  const rows = rowsOf(runWith({ fontSize: "16px" }, { parentFontSizePx: 20 }), {
    rootFontSizePx: 20,
    viewport: { width: 1600, height: 400 },
  });
  assert.equal(textOf(rows, "size-rem"), "font-size: 0.8rem;");
  assert.equal(textOf(rows, "size-em"), "font-size: 0.8em;");
  assert.equal(textOf(rows, "size-percent"), "font-size: 80%;");
  assert.equal(textOf(rows, "size-vw"), "font-size: 1vw;");
  assert.equal(textOf(rows, "size-vh"), "font-size: 4vh;");
});

test("a px size matches the absolute-size keyword table exactly", () => {
  const cases = [
    [9, "font-size: xx-small;"],
    [10, "font-size: x-small;"],
    [13, "font-size: small;"],
    [16, "font-size: medium;"],
    [18, "font-size: large;"],
    [24, "font-size: x-large;"],
    [32, "font-size: xx-large;"],
    [48, "font-size: xxx-large;"],
    [17, ""],
    [20, ""],
  ];
  for (const [px, text] of cases) {
    const rows = rowsOf(runWith({ fontSize: `${px}px` }));
    assert.equal(textOf(rows, "size-keyword"), text, `${px}px`);
  }
});

test("a computed font-size in any supported unit resolves to the same used px", () => {
  const cases = [
    ["13.5pt", { parentFontSizePx: 16 }, "18px"],
    ["1.125pc", { parentFontSizePx: 16 }, "18px"],
    ["0.1875in", { parentFontSizePx: 16 }, "18px"],
    ["0.47625cm", { parentFontSizePx: 16 }, "18px"],
    ["4.7625mm", { parentFontSizePx: 16 }, "18px"],
    ["19.05Q", { parentFontSizePx: 16 }, "18px"],
    ["1.125rem", { parentFontSizePx: 16 }, "18px"],
    ["1.2em", { parentFontSizePx: 15 }, "18px"],
    ["120%", { parentFontSizePx: 15 }, "18px"],
    ["1.5vw", { parentFontSizePx: 16 }, "18px"],
    ["2vh", { parentFontSizePx: 16 }, "18px"],
    ["large", { parentFontSizePx: 16 }, "18px"],
  ];
  for (const [fontSize, extra, px] of cases) {
    const rows = rowsOf(runWith({ fontSize }, extra), {
      rootFontSizePx: 16,
      viewport: { width: 1200, height: 900 },
    });
    assert.equal(textOf(rows, "size-px"), `font-size: ${px};`, fontSize);
  }
});

test("every font-weight spelling maps to number, keyword and common name", () => {
  const cases = [
    ["700", "font-weight: 700;", "font-weight: bold;", "Bold"],
    ["normal", "font-weight: 400;", "font-weight: normal;", "Regular"],
    ["bold", "font-weight: 700;", "font-weight: bold;", "Bold"],
    ["450", "font-weight: 450;", "", ""],
    ["950", "font-weight: 950;", "", "Extra Black"],
    ["100", "font-weight: 100;", "", "Thin"],
    ["500.5", "font-weight: 500.5;", "", ""],
    ["not-a-weight", "", "", ""],
    ["0", "", "", ""],
    ["1001", "", "", ""],
  ];
  for (const [weight, number, keyword, name] of cases) {
    const rows = rowsOf(runWith({ fontWeight: weight }));
    assert.equal(textOf(rows, "weight-number"), number, `${weight} number`);
    assert.equal(textOf(rows, "weight-keyword"), keyword, `${weight} keyword`);
    assert.equal(textOf(rows, "weight-name"), name, `${weight} name`);
  }
});

test("line-height resolves normal, unitless, px and percentage from the used value", () => {
  const cases = [
    ["24px", { "line-height-normal": "", "line-height-unitless": "line-height: 1.5;", "line-height-px": "line-height: 24px;", "line-height-percent": "line-height: 150%;" }],
    ["normal", { "line-height-normal": "line-height: normal;", "line-height-unitless": "", "line-height-px": "", "line-height-percent": "" }],
    ["1.5", { "line-height-normal": "", "line-height-unitless": "line-height: 1.5;", "line-height-px": "line-height: 24px;", "line-height-percent": "line-height: 150%;" }],
    ["150%", { "line-height-normal": "", "line-height-unitless": "line-height: 1.5;", "line-height-px": "line-height: 24px;", "line-height-percent": "line-height: 150%;" }],
    ["1.5em", { "line-height-normal": "", "line-height-unitless": "line-height: 1.5;", "line-height-px": "line-height: 24px;", "line-height-percent": "line-height: 150%;" }],
    ["20px", { "line-height-normal": "", "line-height-unitless": "line-height: 1.25;", "line-height-px": "line-height: 20px;", "line-height-percent": "line-height: 125%;" }],
    ["0px", { "line-height-normal": "", "line-height-unitless": "line-height: 0;", "line-height-px": "line-height: 0px;", "line-height-percent": "line-height: 0%;" }],
    ["-1", { "line-height-normal": "", "line-height-unitless": "", "line-height-px": "", "line-height-percent": "" }],
    ["garbage", { "line-height-normal": "", "line-height-unitless": "", "line-height-px": "", "line-height-percent": "" }],
  ];
  for (const [lineHeight, expected] of cases) {
    const rows = rowsOf(runWith({ lineHeight }));
    for (const [id, text] of Object.entries(expected)) assert.equal(textOf(rows, id), text, `${lineHeight}: ${id}`);
  }
});

test("line-height px without a font size still reports px but not a ratio", () => {
  const rows = rowsOf(runWith({ fontSize: "not-a-size", lineHeight: "24px" }));
  assert.equal(textOf(rows, "line-height-px"), "line-height: 24px;");
  assert.equal(textOf(rows, "line-height-unitless"), "");
  assert.equal(textOf(rows, "line-height-percent"), "");
});

test("letter-spacing resolves px and em from the used font size", () => {
  const cases = [
    ["0.5px", { "letter-spacing-px": "letter-spacing: 0.5px;", "letter-spacing-em": "letter-spacing: 0.0313em;", "letter-spacing-normal": "" }],
    ["0.5em", { "letter-spacing-px": "letter-spacing: 8px;", "letter-spacing-em": "letter-spacing: 0.5em;", "letter-spacing-normal": "" }],
    ["0.25rem", { "letter-spacing-px": "letter-spacing: 4px;", "letter-spacing-em": "letter-spacing: 0.25em;", "letter-spacing-normal": "" }],
    ["8px", { "letter-spacing-px": "letter-spacing: 8px;", "letter-spacing-em": "letter-spacing: 0.5em;", "letter-spacing-normal": "" }],
    ["normal", { "letter-spacing-px": "", "letter-spacing-em": "", "letter-spacing-normal": "letter-spacing: normal;" }],
    ["0px", { "letter-spacing-px": "letter-spacing: 0px;", "letter-spacing-em": "letter-spacing: 0em;", "letter-spacing-normal": "" }],
    ["-0.5px", { "letter-spacing-px": "letter-spacing: -0.5px;", "letter-spacing-em": "letter-spacing: -0.0313em;", "letter-spacing-normal": "" }],
    ["garbage", { "letter-spacing-px": "", "letter-spacing-em": "", "letter-spacing-normal": "" }],
  ];
  for (const [letterSpacing, expected] of cases) {
    const rows = rowsOf(runWith({ letterSpacing }));
    for (const [id, text] of Object.entries(expected)) assert.equal(textOf(rows, id), text, `${letterSpacing}: ${id}`);
  }
});

test("the shorthand carries only what font can carry, in order", () => {
  const rows = rowsOf(runWith({
    fontFamily: "A, sans-serif",
    fontStyle: "oblique 14deg",
    fontVariantCaps: "all-small-caps",
    fontWeight: "500",
    fontStretch: "80%",
    lineHeight: "24px",
  }));
  assert.equal(textOf(rows, "font-shorthand"), "font: oblique 14deg 500 16px / 24px A, sans-serif;");
  assert.equal(textOf(rows, "font-shorthand-followups"), "font-stretch: 80%;\nfont-variant-caps: all-small-caps;");
});

test("the shorthand omits normal components and small-caps is carryable", () => {
  const rows = rowsOf(runWith({
    fontFamily: "A, sans-serif",
    fontVariantCaps: "small-caps",
    fontStyle: "normal",
    fontWeight: "400",
    fontStretch: "100%",
    lineHeight: "normal",
  }));
  assert.equal(textOf(rows, "font-shorthand"), "font: small-caps 16px A, sans-serif;");
  assert.equal(textOf(rows, "font-shorthand-followups"), "");
});

test("font-synthesis is only treated as default when weight and style stay enabled", () => {
  const defaulted = rowsOf(runWith({ fontSynthesis: "weight style small-caps" }));
  assert.ok(!textOf(defaulted, "font-shorthand-followups").includes("font-synthesis"));

  const disabled = rowsOf(runWith({ fontSynthesis: "style" }));
  assert.equal(textOf(disabled, "font-shorthand-followups"), "font-synthesis: style;");

  const none = rowsOf(runWith({ fontSynthesis: "none" }));
  assert.equal(textOf(none, "font-shorthand-followups"), "font-synthesis: none;");
});

test("no family or no size means no shorthand, and inline falls back to longhands", () => {
  const noFamily = rowsOf(runWith({ fontFamily: "" }));
  assert.equal(textOf(noFamily, "font-shorthand"), "");
  assert.equal(textOf(noFamily, "font-shorthand-followups"), "");
  assert.ok(textOf(noFamily, "inline-style").startsWith('style="font-size: 16px;'));

  const noSize = rowsOf(runWith({ fontSize: "not-a-size" }));
  assert.equal(textOf(noSize, "font-shorthand"), "");
  assert.equal(textOf(noSize, "font-shorthand-followups"), "");
  assert.equal(textOf(noSize, "size-px"), "");
  assert.ok(textOf(noSize, "inline-style").includes("font-size: not-a-size;"));
});

test("the declaration block, inline style, custom properties and CSSOM are exact", () => {
  const rows = rowsOf(runWith({
    fontFamily: "Inter, sans-serif",
    fontWeight: "700",
    fontStyle: "italic",
    lineHeight: "20px",
    letterSpacing: "0.5px",
  }));

  assert.equal(textOf(rows, "declaration-block"), [
    "p.lead {",
    "  font-family: Inter, sans-serif;",
    "  font-size: 16px;",
    "  font-weight: 700;",
    "  font-style: italic;",
    "  font-stretch: 100%;",
    "  font-variant-caps: normal;",
    "  font-variant-ligatures: normal;",
    "  font-variant-numeric: normal;",
    "  font-variant-east-asian: normal;",
    "  font-variant-alternates: normal;",
    "  font-variant-position: normal;",
    "  font-kerning: auto;",
    "  font-optical-sizing: auto;",
    "  font-size-adjust: none;",
    "  font-synthesis: weight style small-caps;",
    "  font-feature-settings: normal;",
    "  font-variation-settings: normal;",
    "  line-height: 20px;",
    "  letter-spacing: 0.5px;",
    "  word-spacing: 0px;",
    "}",
  ].join("\n"));
  assert.equal(textOf(rows, "inline-style"), 'style="font: italic 700 16px / 20px Inter, sans-serif; letter-spacing: 0.5px;"');
  assert.equal(textOf(rows, "custom-longhands"), [
    "--font-family: Inter, sans-serif;",
    "--font-size: 16px;",
    "--font-weight: 700;",
    "--font-style: italic;",
    "--font-stretch: 100%;",
    "--line-height: 20px;",
    "--letter-spacing: 0.5px;",
  ].join("\n"));
  assert.equal(textOf(rows, "custom-font"), "--font: italic 700 16px / 20px Inter, sans-serif;");
  assert.equal(textOf(rows, "cssom-font"), 'element.style.font = "italic 700 16px / 20px Inter, sans-serif";');
  const cssom = textOf(rows, "cssom-longhands").split("\n");
  assert.equal(cssom.length, 20);
  assert.equal(cssom[0], 'element.style.fontFamily = "Inter, sans-serif";');
  assert.equal(cssom.at(-1), 'element.style.wordSpacing = "0px";');
  assert.ok(cssom.includes('element.style.fontStyle = "italic";'));
  assert.ok(cssom.includes('element.style.letterSpacing = "0.5px";'));
});

test("legacy <font> uses the nearest of the seven sizes", () => {
  const cases = [
    [9, "1", "10px"],
    [10, "1", "10px"],
    [13, "2", "13px"],
    [16, "3", "16px"],
    [18, "4", "18px"],
    [24, "5", "24px"],
    [32, "6", "32px"],
    [48, "7", "48px"],
    [60, "7", "48px"],
    [5, "1", "10px"],
  ];
  for (const [px, size, nearest] of cases) {
    const rows = rowsOf(runWith({ fontSize: `${px}px`, fontFamily: "Inter" }));
    assert.equal(textOf(rows, "legacy-font"), `<font face="Inter" size="${size}">…</font>`, `${px}px`);
    assert.equal(rows.get("legacy-font").note, `Legacy <font> has seven sizes; ${size} (${nearest}) is the nearest.`, `${px}px note`);
  }
});

test("canvas letterSpacing and SVG attributes reflect normal and non-normal values", () => {
  const normal = rowsOf(runWith({ letterSpacing: "normal", wordSpacing: "0px", fontVariantCaps: "normal" }));
  assert.equal(textOf(normal, "canvas-letter-spacing"), 'ctx.letterSpacing = "0px";');
  assert.equal(textOf(normal, "svg-presentation-attributes"), '<text font-family="&quot;Segoe UI&quot;, system-ui, sans-serif" font-size="16px" font-style="normal" font-weight="400" font-stretch="100%">…</text>');

  const spaced = rowsOf(runWith({ letterSpacing: "0.5px", wordSpacing: "2px", fontVariantCaps: "small-caps" }));
  assert.equal(textOf(spaced, "canvas-letter-spacing"), 'ctx.letterSpacing = "0.5px";');
  assert.equal(textOf(spaced, "svg-presentation-attributes"), '<text font-family="&quot;Segoe UI&quot;, system-ui, sans-serif" font-size="16px" font-style="normal" font-weight="400" font-stretch="100%" font-variant="small-caps" letter-spacing="0.5px" word-spacing="2px">…</text>');
});

test("negative and missing context values leave the dependent units empty without guessing", () => {
  const rows = rowsOf(runWith({ fontSize: "16px" }), {
    rootFontSizePx: Number.NaN,
    viewport: { width: -1, height: Number.POSITIVE_INFINITY },
  });
  assert.equal(textOf(rows, "size-px"), "font-size: 16px;");
  assert.equal(textOf(rows, "size-rem"), "");
  assert.equal(textOf(rows, "size-vw"), "");
  assert.equal(textOf(rows, "size-vh"), "");
  assert.equal(textOf(rows, "size-em"), "font-size: 1em;");
  assert.equal(textOf(rows, "size-percent"), "font-size: 100%;");
});

