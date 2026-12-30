// States that are not a picked value: the empty and off instructions, both error tones, and
// the copy failure path. Page-derived strings stay text nodes here too.
import test from "node:test";
import assert from "node:assert/strict";

import { renderEmpty, renderError, renderFont, renderOffState, renderPixel } from "../src/ui/render.js";
import {
  PIXEL_RESULT,
  assertNoImages,
  byClass,
  byTag,
  click,
  familyBy,
  flush,
  makeAnnouncer,
  makeClipboard,
  makeDocument,
  makePixelCore,
  rowWithLabel,
} from "./ui-render.test.js";

const EVIL = '<img src=x onerror="alert(1)">';

function maliciousFontResult() {
  return {
    kind: "font",
    at: 1_700_000_000_002,
    report: {
      text: `Selected ${EVIL} text`,
      chars: 12,
      truncated: false,
      root: { fontSizePx: 16 },
      viewport: { width: 360, height: 640 },
      runs: [
        {
          chars: 12,
          sample: `Sample ${EVIL}`,
          element: { description: `p ${EVIL}` },
          parentFontSizePx: 16,
          computed: {
            fontFamily: `"${EVIL}", serif`,
            fontSize: "16px",
            fontWeight: "400",
            fontStyle: "normal",
            color: "rgb(1, 2, 3)",
          },
          rendered: { family: EVIL, method: "local", note: `Rendered ${EVIL}` },
          faces: [],
        },
      ],
      notes: [`Note ${EVIL}`],
    },
  };
}

function maliciousFontCore() {
  return {
    formatFontAll() {
      return [
        {
          id: "font-declaration",
          label: `Label ${EVIL}`,
          family: `Family ${EVIL}`,
          familyId: "font-declared",
          text: `font-family: ${EVIL};\nfont-size: 16px;`,
          inGamut: true,
          mapped: false,
        },
      ];
    },
    parseColor() {
      return {
        ok: true,
        color: { space: "rgb", coordinates: [1 / 255, 2 / 255, 3 / 255], alpha: 1 },
        notation: "rgb",
      };
    },
    formatAll() {
      return [
        {
          id: "hex6",
          label: `Hex ${EVIL}`,
          family: `Family ${EVIL}`,
          familyId: "css-srgb",
          text: "#010203",
          inGamut: true,
          mapped: false,
        },
      ];
    },
    fromRgba8() {
      throw new Error("the font renderer must not use fromRgba8");
    },
  };
}

if (import.meta.main) {
  test("a cannot-determine answer is amber and a fault is red", () => {
    const document = makeDocument();
    const calm = renderError(
      {
        kind: "error",
        tool: "font",
        message: "Cannot determine the rendered font: the page uses a closed shadow root.",
      },
      { document },
    );
    assert.ok(calm.classList.contains("error-result"));
    const calmBox = byClass(calm, "callout");
    assert.ok(calmBox.classList.contains("tone-warn"), "cannot-determine uses the amber tone");
    assert.equal(calmBox.classList.contains("tone-bad"), false);
    assert.match(calm.textContent, /Cannot determine/);

    const fault = renderError(
      {
        kind: "error",
        tool: "pixel",
        message: "The visible tab could not be captured.",
      },
      { document },
    );
    assert.ok(fault.classList.contains("error-result"));
    const faultBox = byClass(fault, "callout");
    assert.ok(faultBox.classList.contains("tone-bad"), "a fault uses the red tone");
    assert.equal(faultBox.classList.contains("tone-warn"), false);
    assert.match(fault.textContent, /could not be captured/);
  });

  test("an error message is rendered as text, never as markup", () => {
    const document = makeDocument();
    const message = `Cannot determine the font: ${EVIL}`;
    const element = renderError({ kind: "error", tool: "font", message }, { document });
    assert.ok(element.textContent.includes(message));
    assertNoImages(document);
  });

  test("the empty state explains the select-and-click gesture for both reports", () => {
    const document = makeDocument();
    const element = renderEmpty({ document, shortcut: "Alt+Shift+R" });
    assert.ok(element.classList.contains("empty"));
    const copy = element.textContent;
    assert.match(copy, /select text/i);
    assert.match(copy, /font/i);
    assert.match(copy, /click/i);
    assert.match(copy, /pixel/i);
    assert.equal(byTag(element, "kbd").textContent, "Alt+Shift+R");
  });

  test("the off state shows the reason and both ways to turn the picker back on", () => {
    const document = makeDocument();
    const reason = `The page cannot be read: ${EVIL}`;
    const element = renderOffState(
      { on: false, tabId: null, surface: "sidePanel", reason },
      "Alt+Shift+R",
      { document },
    );
    assert.ok(element.classList.contains("off-state"));
    assert.equal(byClass(element, "off-reason").textContent, reason);
    assert.match(element.textContent, /toolbar/i);
    assert.ok(element.textContent.includes("Alt+Shift+R"), "the shortcut is shown");
    assert.ok(element.textContent.includes(EVIL), "the reason is kept as literal text");
    assertNoImages(document);
  });

  test("the tab surface names the Extensions menu, never a toolbar button or Esc", () => {
    const document = makeDocument();
    const empty = renderEmpty({ document, surface: "tab" });
    assert.match(byClass(empty, "empty-hint").textContent, /Browser menu → Extensions → rosebutton/);
    assert.match(byClass(empty, "empty-hint").textContent, /switch above/);
    assert.doesNotMatch(empty.textContent, /Esc\b|toolbar/i);

    const off = renderOffState(
      { on: false, tabId: 7, surface: "tab", reason: "Turned off." },
      "",
      { document, surface: "tab" },
    );
    assert.match(byClass(off, "off-instructions").textContent, /Browser menu → Extensions → rosebutton/);
    assert.match(byClass(off, "off-instructions").textContent, /switch above/);
    assert.doesNotMatch(off.textContent, /Esc\b|toolbar/i);

    const desktopEmpty = renderEmpty({ document, surface: "sidePanel" });
    assert.match(byClass(desktopEmpty, "empty-hint").textContent, /Press Esc/);
    const desktopOff = renderOffState({ on: false, tabId: 7, surface: "sidebar" }, "", { document });
    assert.match(byClass(desktopOff, "off-instructions").textContent, /toolbar button/);
  });

  test("a rejected clipboard write shows Copy failed and announces it", async () => {
    const document = makeDocument();
    const clipboard = makeClipboard({ fail: true });
    const announcer = makeAnnouncer();
    const element = renderPixel(PIXEL_RESULT, makePixelCore(), {
      document,
      openFamilies: new Set(["css-srgb"]),
      clipboard,
      announce: announcer.announce,
      setTimeout: () => 0,
      clearTimeout() {},
    });

    const row = rowWithLabel(element, "Hex");
    const button = byClass(row, "copy");
    click(button);
    await flush();

    assert.deepEqual(clipboard.writes, ["#ff0055"], "the exact value was attempted");
    assert.equal(byClass(button, "copy-text").textContent, "Copy failed");
    assert.ok(
      announcer.calls.some((message) => /Copy failed/.test(message)),
      "the failure is announced, not swallowed",
    );
  });

  test("untrusted family names and row labels become text nodes only", () => {
    const document = makeDocument();
    const rows = [
      {
        id: "hex6",
        label: `Hex ${EVIL}`,
        family: `CSS family ${EVIL}`,
        familyId: "css-srgb",
        text: "#abcdef",
        inGamut: true,
        mapped: false,
      },
      {
        id: "rgb",
        label: "rgb()",
        family: `CSS family ${EVIL}`,
        familyId: "css-srgb",
        text: "rgb(171 205 239)",
        inGamut: true,
        mapped: false,
      },
    ];
    const core = {
      fromRgba8(r, g, b, a) {
        return { space: "rgb", coordinates: [r / 255, g / 255, b / 255], alpha: a / 255 };
      },
      formatAll() {
        return rows;
      },
      parseColor() {
        throw new Error("the pixel renderer must not parse colors");
      },
      formatFontAll() {
        throw new Error("the pixel renderer must not format fonts");
      },
    };

    const element = renderPixel(PIXEL_RESULT, core, {
      document,
      openFamilies: new Set(["css-srgb"]),
    });
    const family = familyBy(element, "css-srgb");
    assert.ok(family.textContent.includes(EVIL), "the family name is literal text");
    const row = rowWithLabel(element, `Hex ${EVIL}`);
    assert.ok(row, "the row label is literal text");
    assert.ok(row.textContent.includes(EVIL));
    assert.equal(byClass(element, "hero-value").textContent, "#abcdef");
    assertNoImages(document);
  });

  test("untrusted font fields, notes, rendered family and declared stack stay text", () => {
    const document = makeDocument();
    const element = renderFont(maliciousFontResult(), maliciousFontCore(), {
      document,
      openFamilies: new Set(["css-srgb"]),
    });

    const sample = byClass(element, "selection-sample");
    assert.ok(sample.textContent.includes(EVIL));
    assert.ok(byClass(element, "rendered-family").textContent.includes(EVIL));
    assert.ok(byClass(element, "declared-stack").textContent.includes(EVIL));
    assert.ok(byClass(element, "run-note").textContent.includes(EVIL));
    assert.ok(byClass(element, "report-notes").textContent.includes(EVIL));
    const family = familyBy(element, "font-declared");
    assert.ok(family, "the family is grouped by its familyId");
    assert.ok(family.textContent.includes(EVIL), "the family display name and row label are text");
    assertNoImages(document);
  });
}
