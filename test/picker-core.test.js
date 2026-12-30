// Pure picker behavior (docs/CONTRACT.md), loaded from the classic script through its
// CommonJS branch in a Node `vm`. No DOM globals are provided (`document` and `window`
// stay absent), which also proves the script does not boot when only `module` exists.
// `AbortController` is the one web global the controller needs once installed.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../src/content/picker.js", import.meta.url), "utf8");

const picker = (() => {
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    console,
    AbortController,
  }, {
    filename: "src/content/picker.js",
  });
  return module.exports;
})();

function stack(value) {
  return picker.parseFontStack(value);
}

// The picker runs in another vm realm, so its objects have another Object.prototype.
// Comparing their data (rather than their prototype identity) is what these tests mean.
function plain(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

test("contract constants are exposed unchanged", () => {
  assert.equal(picker.DRAG_THRESHOLD_PX, 4);
  assert.deepEqual({ ...picker.CAPS }, {
    textNodes: 200,
    chars: 20000,
    runs: 8,
    text: 120,
    sample: 60,
  });
  assert.deepEqual([...picker.FONT_FIELDS], [
    "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch",
    "fontVariantCaps", "fontVariantLigatures", "fontVariantNumeric",
    "fontVariantEastAsian", "fontVariantAlternates", "fontVariantPosition",
    "fontKerning", "fontOpticalSizing", "fontSizeAdjust", "fontSynthesis",
    "fontFeatureSettings", "fontVariationSettings",
    "lineHeight", "letterSpacing", "wordSpacing", "textTransform", "color",
  ]);
  // Colour and layout properties are reported but do not split a font run.
  for (const field of ["color", "lineHeight", "letterSpacing", "wordSpacing", "textTransform"]) {
    assert.equal(picker.FONT_GROUP_FIELDS.includes(field), false, field);
  }
});

test("parseFontStack respects quotes, commas, escapes and generic keywords", () => {
  assert.deepEqual(plain(stack('"Times, New Roman", Arial, "serif", SERIF, sans-serif')), [
    { family: "Times, New Roman", quoted: true, generic: false },
    { family: "Arial", quoted: false, generic: false },
    { family: "serif", quoted: true, generic: false },
    { family: "SERIF", quoted: false, generic: true },
    { family: "sans-serif", quoted: false, generic: true },
  ]);
  assert.deepEqual(plain(stack('"A\\"B", sans-serif')), [
    { family: 'A"B', quoted: true, generic: false },
    { family: "sans-serif", quoted: false, generic: true },
  ]);
  // A CSS hex escape consumes one following whitespace character.
  assert.deepEqual(plain(stack('"\\41 B", monospace')), [
    { family: "AB", quoted: true, generic: false },
    { family: "monospace", quoted: false, generic: true },
  ]);
  for (const value of ["", "   ", ",", null, undefined, 42]) {
    assert.deepEqual(plain(stack(value)), []);
  }
  assert.equal(picker.normalizeFamily('"Times  New Roman"'), "times new roman");
  assert.equal(picker.normalizeFamily("  Arial , sans-serif"), "arial");
  assert.equal(picker.normalizeFamily(null), "");
});

test("parseUnicodeRange understands ranges, wildcards and code-point clamping", () => {
  assert.deepEqual(plain(picker.parseUnicodeRange("U+41-5A, U+4??")), [
    [0x41, 0x5a],
    [0x400, 0x4ff],
  ]);
  assert.deepEqual(plain(picker.parseUnicodeRange("u+00e9")), [[0xe9, 0xe9]]);
  assert.deepEqual(plain(picker.parseUnicodeRange("U+0-10FFFF")), [[0, 0x10ffff]]);
  assert.deepEqual(plain(picker.parseUnicodeRange("U+??")), [[0, 0xff]]);
  assert.deepEqual(plain(picker.parseUnicodeRange("nonsense")), []);
  assert.deepEqual(plain(picker.parseUnicodeRange("")), []);
  assert.deepEqual(plain(picker.parseUnicodeRange("U+110000")), [[0x10ffff, 0x10ffff]]);
});

test("classifyGesture follows the 4 CSS px and selection-created rules exactly", () => {
  assert.equal(picker.classifyGesture({ movementPx: 0 }), "pixel");
  assert.equal(picker.classifyGesture({ movementPx: 4, hadSelection: false }), "pixel");
  assert.equal(picker.classifyGesture({ movementPx: 4.001, hadSelection: false }), "ignore");
  assert.equal(picker.classifyGesture({ movementPx: 20, hadSelection: true }), "ignore");
  assert.equal(
    picker.classifyGesture({ movementPx: 0, hadSelection: false, selectionCreated: true }),
    "ignore",
  );
  assert.equal(
    picker.classifyGesture({ movementPx: 0, hadSelection: true, selectionCreated: true }),
    "ignore",
  );
  assert.equal(picker.classifyGesture({ isClick: false }), "ignore");
  assert.equal(picker.classifyGesture({ hadSelection: true }), "font");
  assert.equal(picker.classifyGesture({ movementPx: Number.NaN, hadSelection: true }), "font");
  assert.equal(picker.classifyGesture(), "pixel");
});

// The click state machine lives inside `install`, so these tests install the classic
// script into a minimal fake isolated world and fire the events a browser would. Only
// the APIs these click paths touch exist; the vm still has no `document` or `window`.
function createClickHarness() {
  const listeners = new Map();
  const messages = [];
  let selection = null;
  const view = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getSelection: () => selection,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    setTimeout() {
      return 0;
    },
  };
  view.parent = view;
  const doc = { defaultView: view, activeElement: null, documentElement: null };
  const runtime = {
    id: "test-extension",
    onMessage: { addListener() {} },
    sendMessage(message) {
      messages.push(message);
      return new Promise(() => {});
    },
  };
  const handle = picker.install({ browser: { runtime } }, doc);
  handle.enable();

  function eventOf(type, extra) {
    const event = {
      type,
      target: null,
      isTrusted: true,
      button: 0,
      pointerId: 1,
      isPrimary: true,
      detail: 1,
      clientX: 10,
      clientY: 10,
      defaultPrevented: false,
      immediateStopped: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.immediateStopped = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      composedPath() {
        return this.target ? [this.target] : [];
      },
    };
    return Object.assign(event, extra);
  }

  function fire(type, extra) {
    const event = eventOf(type, extra);
    for (const listener of listeners.get(type) || []) listener(event);
    return event;
  }

  return {
    link: { nodeType: 1, localName: "a" },
    messages,
    killContext() {
      runtime.id = "";
    },
    setSelection(value) {
      selection = value;
    },
    pointerDown(extra) {
      fire("pointerdown", extra);
    },
    pointerMove(extra) {
      fire("pointermove", extra);
    },
    pointerUp(extra) {
      fire("pointerup", extra);
    },
    click(extra) {
      return fire("click", extra);
    },
    doubleClick(extra) {
      return fire("dblclick", extra);
    },
  };
}

function wordSelection() {
  const start = { nodeType: 3, nodeValue: "word" };
  const end = { nodeType: 3, nodeValue: "word" };
  const range = {
    collapsed: false,
    startContainer: start,
    startOffset: 0,
    endContainer: end,
    endOffset: 4,
    cloneRange() {
      return { ...this };
    },
  };
  return {
    rangeCount: 1,
    anchorNode: start,
    anchorOffset: 0,
    focusNode: end,
    focusOffset: 4,
    direction: "forward",
    getRangeAt() {
      return range;
    },
    removeAllRanges() {
      this.rangeCount = 0;
    },
    addRange(value) {
      this.rangeCount = 1;
      this.range = value;
    },
  };
}

test("consumes the second click of a double click that selects a word in a link", () => {
  const harness = createClickHarness();
  harness.pointerDown({ target: harness.link });
  // The browser selects the word during the second gesture; the click must not follow
  // the link even though it creates no report.
  harness.setSelection(wordSelection());
  harness.pointerUp({ target: harness.link });
  const click = harness.click({ target: harness.link, detail: 2 });
  assert.equal(click.defaultPrevented, true);
  assert.equal(click.immediateStopped, true);
  assert.equal(click.propagationStopped, true);
  assert.equal(harness.messages.length, 0);
  const dblclick = harness.doubleClick({ target: harness.link, detail: 2 });
  assert.equal(dblclick.defaultPrevented, true);
});

test("consumes a drag's click, reports nothing and keeps the drag selection", () => {
  const harness = createClickHarness();
  harness.pointerDown({ target: harness.link });
  harness.pointerMove({ target: harness.link, clientX: 30, clientY: 10 });
  const selection = wordSelection();
  harness.setSelection(selection);
  harness.pointerUp({ target: harness.link, clientX: 30, clientY: 10 });
  const click = harness.click({ target: harness.link });
  assert.equal(click.defaultPrevented, true);
  assert.equal(harness.messages.length, 0);
  assert.equal(selection.rangeCount, 1);
});

test("reports a preselection, consumes the click and keeps the selection", () => {
  const harness = createClickHarness();
  const selection = wordSelection();
  harness.setSelection(selection);
  harness.pointerDown({ target: harness.link });
  harness.pointerUp({ target: harness.link });
  const click = harness.click({ target: harness.link });
  assert.equal(click.defaultPrevented, true);
  assert.equal(harness.messages.length, 1);
  assert.equal(harness.messages[0].type, "rbx:pick");
  assert.equal(harness.messages[0].kind, "font");
  assert.equal(selection.rangeCount, 1);
});

test("consumes a keyboard click with no pointer gesture without reporting", () => {
  const harness = createClickHarness();
  const click = harness.click({ target: harness.link, detail: 0, clientX: 0, clientY: 0 });
  assert.equal(click.defaultPrevented, true);
  assert.equal(click.immediateStopped, true);
  assert.equal(click.propagationStopped, true);
  assert.equal(harness.messages.length, 0);
});

test("a keyboard click without a live extension context disables and is not swallowed", () => {
  const harness = createClickHarness();
  harness.killContext();
  const click = harness.click({ target: harness.link, detail: 0 });
  assert.equal(click.defaultPrevented, false);
  assert.equal(click.immediateStopped, false);
  assert.equal(harness.messages.length, 0);
});

function buildReportForParagraph(text, cssRules = []) {
  const messages = [];
  const listeners = {};
  const paragraph = {
    nodeType: 1,
    localName: "p",
    parentElement: null,
    childNodes: [],
    hasAttribute: () => false,
    checkVisibility: () => true,
  };
  const textNode = { nodeType: 3, nodeValue: text, parentElement: paragraph, parentNode: paragraph };
  paragraph.firstChild = textNode;
  paragraph.childNodes = [textNode];
  const range = {
    collapsed: false,
    startContainer: textNode,
    startOffset: 0,
    endContainer: textNode,
    endOffset: text.length,
    commonAncestorContainer: textNode,
    intersectsNode: () => true,
    cloneRange() { return this; },
  };
  const selection = {
    rangeCount: 1,
    anchorNode: textNode,
    anchorOffset: 0,
    focusNode: textNode,
    focusOffset: text.length,
    direction: "forward",
    getRangeAt: () => range,
    removeAllRanges() {},
    addRange() {},
  };
  const style = {
    fontFamily: '"Inter", sans-serif',
    fontSize: "16px",
    fontWeight: "400",
    fontStyle: "normal",
    display: "block",
    visibility: "visible",
    opacity: "1",
  };
  const view = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    parent: null,
    getSelection: () => selection,
    getComputedStyle: () => style,
    addEventListener(type, listener) { listeners[type] = listener; },
    setTimeout: () => 0,
  };
  view.parent = view;
  const doc = {
    nodeType: 9,
    defaultView: view,
    activeElement: null,
    documentElement: null,
    baseURI: "https://example.test/",
    styleSheets: [{ href: null, cssRules: cssRules }],
    fonts: [{ family: "Inter", status: "loaded" }],
    getSelection: () => selection,
  };
  paragraph.ownerDocument = doc;
  const runtime = {
    id: "test-extension",
    onMessage: { addListener() {} },
    sendMessage(message) {
      messages.push(message);
      return new Promise(() => {});
    },
  };
  const handle = picker.install({ browser: { runtime } }, doc);
  handle.enable();
  const clickEvent = {
    target: paragraph,
    isTrusted: true,
    button: 0,
    pointerId: 1,
    isPrimary: true,
    detail: 1,
    clientX: 10,
    clientY: 10,
    preventDefault() {},
    stopImmediatePropagation() {},
    stopPropagation() {},
  };
  listeners.pointerdown?.(clickEvent);
  listeners.pointerup?.(clickEvent);
  listeners.click?.(clickEvent);
  handle.disable();
  assert.equal(messages.length, 1, "one font pick reported");
  assert.equal(messages[0].kind, "font");
  return messages[0].report;
}

test("a 300-character paragraph is measured in full without a truncation warning", () => {
  const text = "A".repeat(300);
  const report = buildReportForParagraph(text);
  assert.equal(report.chars, 300);
  assert.equal(Array.from(report.text).length, 120);
  assert.equal(report.truncated, false);
  assert.deepEqual(plain(report.notes), []);
});

test("long embedded fonts leave the src list and per-run face lists are capped at what the panel formats", () => {
  const longSrc = `url("data:font/woff2;base64,${"A".repeat(3000)}") format("woff2")`;
  const shortSrc = 'url("data:font/woff2;base64,AAAA") format("woff2")';
  const rule = (src, unicodeRange) => ({
    type: 5,
    style: {
      getPropertyValue(prop) {
        return {
          "font-family": "Inter",
          src,
          "font-weight": "400",
          "unicode-range": unicodeRange || "",
        }[prop] || "";
      },
    },
  });
  const fileSrc = 'url("https://fonts.test/inter.woff2") format("woff2")';
  const rules = [rule(`${longSrc}, ${fileSrc}`), rule(longSrc, "U+30"), rule(`local("Inter"), ${longSrc}`, "U+31"), rule(shortSrc, "U+32")];
  for (let i = 0; i < 70; i += 1) {
    rules.push(rule(shortSrc, `U+${(0x2000 + i).toString(16).toUpperCase()}`));
  }
  const report = buildReportForParagraph("Hello world", rules);
  assert.equal(report.runs.length, 1);
  const faces = report.runs[0].faces;
  assert.equal(faces.length, 32);
  assert.equal(faces[0].src, fileSrc, "the snippets load the next address in the list");
  assert.equal(faces[1].src, undefined);
  assert.equal(faces[2].src, 'local("Inter")');
  assert.equal(faces[3].src, shortSrc);
  assert.ok(report.notes.some((note) => /32 font face rules/.test(note)));
});

test("computedFontKey groups by font properties, not by colour or spacing", () => {
  const base = {
    fontFamily: "Inter",
    fontSize: "16px",
    fontWeight: "400",
    fontStyle: "normal",
    lineHeight: "24px",
    color: "rgb(1, 2, 3)",
  };
  const sameFont = {
    fontFamily: "Inter",
    fontSize: "16px",
    fontWeight: "400",
    fontStyle: "normal",
    lineHeight: "30px",
    color: "rgb(9, 9, 9)",
  };
  assert.equal(picker.computedFontKey(base), picker.computedFontKey(sameFont));
  assert.notEqual(
    picker.computedFontKey(base),
    picker.computedFontKey({ ...base, fontWeight: "700" }),
  );
  assert.notEqual(
    picker.computedFontKey(base),
    picker.computedFontKey({ ...base, fontSize: "17px" }),
  );
  assert.equal(picker.computedFontKey(null), picker.computedFontKey({}));
});

test("groupFontRuns groups, orders, samples and carries element data", () => {
  const items = [
    {
      text: "Hello ",
      computed: { fontFamily: "Inter", fontSize: "16px", fontWeight: "400", color: "rgb(1,1,1)" },
      element: "p.lead",
      parentFontSizePx: 16,
    },
    {
      text: "world",
      computed: { fontFamily: "Inter", fontSize: "16px", fontWeight: "400", color: "rgb(9,9,9)" },
      element: "span.x",
      parentFontSizePx: 16,
    },
    {
      text: "BOLD",
      computed: { fontFamily: "Inter", fontSize: "16px", fontWeight: "700" },
      element: "strong",
      parentFontSizePx: 16,
    },
  ];
  const result = picker.groupFontRuns(items, picker.CAPS);
  assert.equal(result.text, "Hello worldBOLD");
  assert.equal(result.chars, 15);
  assert.equal(result.truncated, false);
  assert.equal(result.runs.length, 2);
  assert.equal(result.runs[0].chars, 11);
  assert.equal(result.runs[0].sample, "Hello world");
  assert.equal(result.runs[0].text, "Hello world");
  assert.deepEqual(plain(result.runs[0].element), { description: "p.lead" });
  assert.equal(result.runs[0].parentFontSizePx, 16);
  assert.equal(result.runs[0].computed.color, "rgb(1,1,1)");
  assert.equal(result.runs[1].chars, 4);
  assert.equal(result.runs[1].element.description, "strong");
  assert.equal(result.runs[1].computed.fontWeight, "700");
});

test("groupFontRuns applies sample, text, character, node and run caps", () => {
  const font = { fontFamily: "Inter", fontSize: "16px" };
  const sampleCapped = picker.groupFontRuns([
    { text: "a".repeat(80), computed: font, element: "p", parentFontSizePx: 16 },
  ]);
  assert.equal(sampleCapped.runs[0].sample.length, 60);
  assert.equal(sampleCapped.runs[0].chars, 80);
  assert.equal(sampleCapped.truncated, false);

  const textCapped = picker.groupFontRuns([
    { text: "a".repeat(130), computed: font, element: "p", parentFontSizePx: 16 },
  ]);
  assert.equal(textCapped.text.length, 120);
  assert.equal(textCapped.chars, 130);
  assert.equal(textCapped.truncated, false);

  const charsCapped = picker.groupFontRuns([
    { text: "a".repeat(20050), computed: font, element: "p", parentFontSizePx: 16 },
  ]);
  assert.equal(charsCapped.chars, 20000);
  assert.equal(charsCapped.text.length, 120);
  assert.equal(charsCapped.truncated, true);

  const nodesCapped = picker.groupFontRuns(Array.from({ length: 201 }, (_, index) => ({
    text: "x",
    computed: { ...font, fontFamily: `Family ${index}` },
    element: "p",
    parentFontSizePx: 16,
  })));
  assert.equal(nodesCapped.chars, 200);
  assert.equal(nodesCapped.truncated, true);

  const runsCapped = picker.groupFontRuns(Array.from({ length: 10 }, (_, index) => ({
    text: "x",
    computed: { ...font, fontFamily: `Family ${index}` },
    element: "p",
    parentFontSizePx: 16,
  })));
  assert.equal(runsCapped.runs.length, 8);
  assert.equal(runsCapped.truncated, true);
  // Equal character counts keep insertion order.
  assert.equal(runsCapped.runs[0].computed.fontFamily, "Family 0");
  assert.equal(runsCapped.runs[7].computed.fontFamily, "Family 7");
});

test("groupFontRuns counts code points and never splits an astral character", () => {
  const result = picker.groupFontRuns(
    [{ text: "\u{1F600}\u{1F600}", computed: { fontFamily: "Emoji" }, element: "p" }],
    { ...picker.CAPS, sample: 1 },
  );
  assert.equal(result.chars, 2);
  assert.equal(result.runs[0].sample, "\u{1F600}");
  const text = picker.groupFontRuns(
    [{ text: "\u{1F600}".repeat(130), computed: { fontFamily: "Emoji" }, element: "p" }],
  );
  assert.equal(text.chars, 130);
  assert.equal(text.truncated, false);
  assert.equal(Array.from(text.text).length, 120);
  assert.doesNotMatch(text.text, /[\uD800-\uDBFF]$/);
});

test("groupFontRuns ignores empty items and falls back for missing metadata", () => {
  const result = picker.groupFontRuns([
    null,
    { text: "", computed: { fontFamily: "Inter" } },
    { text: "ab", computed: { fontFamily: "Inter", fontSize: "18px" } },
  ]);
  assert.equal(result.text, "ab");
  assert.equal(result.chars, 2);
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].parentFontSizePx, 18);
  assert.deepEqual(plain(result.runs[0].element), { description: "unknown" });
});

test("resolveRendered prefers a loaded covering @font-face in stack order", () => {
  const faces = [
    { family: "Web Font", style: "normal", weight: "400", stretch: "normal", status: "loaded" },
  ];
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack('"Web Font", serif'),
      text: "abc",
      faces,
      available: () => false,
    })),
    { family: "Web Font", method: "font-face" },
  );
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack('"webfont", serif'),
      text: "abc",
      faces: [{ family: "WebFont", status: "loaded" }],
      available: () => false,
    })),
    { family: "webfont", method: "font-face" },
  );
});

test("resolveRendered ignores unloaded faces, uncovered ranges and checks local next", () => {
  const calls = [];
  const result = picker.resolveRendered({
    stack: stack("Web, Local, serif"),
    text: "abc",
    faces: [
      { family: "Web", status: "unloaded" },
      { family: "Web", status: "loading", unicodeRange: "U+0-10FFFF" },
    ],
    available: (family) => {
      calls.push(family);
      return family === "Local";
    },
  });
  assert.deepEqual(plain(result), { family: "Local", method: "local" });
  assert.deepEqual(calls, ["Local"]);

  const uncovered = picker.resolveRendered({
    stack: stack("Web, serif"),
    text: "ab",
    faces: [{ family: "Web", status: "loaded", unicodeRange: "U+63" }],
    available: () => false,
  });
  assert.deepEqual(plain(uncovered), { family: "serif", method: "generic", generic: "serif" });
});

test("resolveRendered unions subset faces that together cover Latin and Cyrillic", () => {
  const calls = [];
  const result = picker.resolveRendered({
    stack: stack("Web, serif"),
    text: "ab\u041f\u0440\u0438",
    faces: [
      { family: "Web", status: "loaded", unicodeRange: "U+0-7F" },
      { family: "Web", status: "loaded", unicodeRange: "U+400-4FF" },
    ],
    available: (family) => {
      calls.push(family);
      return true;
    },
  });
  assert.deepEqual(plain(result), { family: "Web", method: "font-face" });
  assert.deepEqual(calls, []);
});

test("resolveRendered notes partial unicode-range coverage", () => {
  const result = picker.resolveRendered({
    stack: stack("Web, serif"),
    text: "ab\u041f",
    faces: [{ family: "Web", status: "loaded", unicodeRange: "U+0-7F" }],
    available: () => false,
  });
  assert.equal(result.family, "Web");
  assert.equal(result.method, "font-face");
  assert.match(result.note, /outside this font's unicode-range/i);
});

test("resolveRendered skips a declared family when matched says it is missing", () => {
  const matched = [];
  const result = picker.resolveRendered({
    stack: stack("Web, Local"),
    text: "abc",
    faces: [{ family: "Web", status: "loaded" }],
    available: (family) => family === "Local",
    matched(family, text) {
      matched.push([family, text]);
      return family === "Web" ? false : undefined;
    },
  });
  assert.deepEqual(plain(result), { family: "Local", method: "local" });
  assert.deepEqual(matched, [["Web", "abc"]]);
});

test("resolveRendered keeps a declared family when matched throws", () => {
  const result = picker.resolveRendered({
    stack: stack("Web, serif"),
    text: "abc",
    faces: [{ family: "Web", status: "loaded" }],
    available: () => false,
    matched() {
      throw new Error("document.fonts.check is unavailable");
    },
  });
  assert.deepEqual(plain(result), { family: "Web", method: "font-face" });
});

test("resolveRendered says unknown when a declared family has no status", () => {
  const calls = [];
  const result = picker.resolveRendered({
    stack: stack("Web, Local"),
    text: "abc",
    faces: [{ family: "Web" }, { family: "Web", status: 42 }],
    available: (family) => {
      calls.push(family);
      return true;
    },
  });
  assert.equal(result.family, null);
  assert.equal(result.method, "unknown");
  assert.match(result.note, /Web/);
  assert.match(result.note, /did not say whether it loaded/i);
  assert.deepEqual(calls, []);
});

test("resolveRendered never measures a family the page declares", () => {
  const calls = [];
  const result = picker.resolveRendered({
    stack: stack("Web, Local"),
    text: "abc",
    faces: [{ family: "Web", status: "unloaded" }],
    available: (family) => {
      calls.push(family);
      return true;
    },
  });
  assert.deepEqual(plain(result), { family: "Local", method: "local" });
  assert.deepEqual(calls, ["Local"]);
});

test("resolveRendered walks the stack in order: local before a later webfont", () => {
  const faces = [{ family: "Web", status: "loaded" }];
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack("Local, Web, serif"),
      text: "abc",
      faces,
      available: (family) => family === "Local",
    })),
    { family: "Local", method: "local" },
  );
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack("Web, Local, serif"),
      text: "abc",
      faces,
      available: (family) => family === "Local",
    })),
    { family: "Web", method: "font-face" },
  );
});

test("resolveRendered falls back to the first generic and never guesses", () => {
  const calls = [];
  const generic = picker.resolveRendered({
    stack: stack("Missing, serif, Later"),
    text: "abc",
    faces: [],
    available: (family) => {
      calls.push(family);
      return false;
    },
  });
  assert.deepEqual(plain(generic), { family: "serif", method: "generic", generic: "serif" });
  assert.deepEqual(calls, ["Missing"]);

  const system = picker.resolveRendered({
    stack: stack("system-ui, sans-serif"),
    text: "abc",
    faces: [],
    available: () => false,
  });
  assert.equal(system.family, "system-ui");
  assert.equal(system.method, "generic");
  assert.equal(system.generic, "system-ui");
  assert.match(system.note, /system/i);

  const quotedGeneric = picker.resolveRendered({
    stack: stack('"serif", monospace'),
    text: "abc",
    faces: [],
    available: () => false,
  });
  assert.deepEqual(plain(quotedGeneric), { family: "monospace", method: "generic", generic: "monospace" });

  const unknown = picker.resolveRendered({
    stack: stack('"serif", "Arial"'),
    text: "abc",
    faces: [],
    available: () => false,
  });
  assert.equal(unknown.family, null);
  assert.equal(unknown.method, "unknown");
  assert.equal(typeof unknown.note, "string");
  assert.ok(unknown.note.length > 0);

  assert.equal(picker.resolveRendered({ stack: [], text: "abc" }).method, "unknown");
});

test("resolveRendered treats a throwing measurement as unavailable and accepts astral ranges", () => {
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack("Broken, serif"),
      text: "abc",
      faces: [],
      available: () => {
        throw new Error("measurement blocked");
      },
    })),
    { family: "serif", method: "generic", generic: "serif" },
  );
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack("Web, serif"),
      text: "\u{1F600}",
      faces: [{ family: "Web", status: "loaded", unicodeRange: "U+0-10FFFF" }],
      available: () => false,
    })),
    { family: "Web", method: "font-face" },
  );
  assert.deepEqual(
    plain(picker.resolveRendered({
      stack: stack("Web, serif"),
      text: "",
      faces: [{ family: "Web", status: "loaded" }],
      available: () => false,
    })),
    { family: "Web", method: "font-face" },
  );
});

test("rgbaToHex formats rgb, optional alpha and clamps channels", () => {
  assert.equal(picker.rgbaToHex([255, 0, 16, 255]), "#ff0010");
  assert.equal(picker.rgbaToHex([255, 0, 16]), "#ff0010");
  assert.equal(picker.rgbaToHex([255, 0, 16, 0]), "#ff001000");
  assert.equal(picker.rgbaToHex([300, -20, 16, 128]), "#ff001080");
  assert.equal(picker.rgbaToHex([1.4, 2.6, 3.5, 254.6]), "#010304");
  assert.equal(picker.rgbaToHex([255, 0, 16, 256]), "#ff0010");
  assert.equal(picker.rgbaToHex([255, 0, 16, Number.NaN]), "#ff0010");
  assert.equal(picker.rgbaToHex([]), "");
  assert.equal(picker.rgbaToHex([1, 2]), "");
  assert.equal(picker.rgbaToHex(null), "");
});

test("reportPrimary uses the rendered family, then the declared first family", () => {
  assert.equal(
    picker.reportPrimary({ runs: [{ rendered: { family: "Inter" } }] }),
    "Inter",
  );
  assert.equal(
    picker.reportPrimary({
      runs: [{ rendered: { family: null }, computed: { fontFamily: '"Missing", serif' } }],
    }),
    "Missing",
  );
  assert.equal(picker.reportPrimary({ runs: [] }), "");
  assert.equal(picker.reportPrimary(null), "");
});

test("page confirmations are live status regions set after insertion, not aria-hidden", async () => {
  const listeners = [];
  const inDocument = [];
  const timers = new Map();
  let nextTimer = 1;

  function fakeElement(tagName) {
    const el = {
      tagName,
      localName: tagName,
      nodeType: 1,
      attributes: new Map(),
      styles: new Map(),
      _text: "",
      shadowMode: null,
      shadowChildren: [],
      popped: false,
      removed: false,
      style: {
        setProperty(property, value, priority) {
          el.styles.set(property, { value, priority });
        },
      },
      setAttribute(name, value) {
        el.attributes.set(name, String(value));
      },
      getAttribute(name) {
        return el.attributes.has(name) ? el.attributes.get(name) : null;
      },
      attachShadow({ mode }) {
        el.shadowMode = mode;
        return {
          appendChild(child) {
            child._host = el;
            el.shadowChildren.push(child);
          },
        };
      },
      showPopover() {
        el.popped = true;
      },
      hidePopover() {
        el.popped = false;
      },
      remove() {
        el.removed = true;
        el.popped = false;
        const index = inDocument.indexOf(el);
        if (index >= 0) inDocument.splice(index, 1);
      },
      getBoundingClientRect() {
        return { width: el.shadowChildren[0]?._text.length * 8 || 0, height: 28 };
      },
    };
    Object.defineProperty(el, "textContent", {
      get() {
        return el._text;
      },
      set(value) {
        el._text = String(value);
        // A live region is only announced if its text changes while it is in the document.
        el.textSetInDocument = inDocument.includes(el._host) || inDocument.includes(el);
      },
    });
    return el;
  }

  const documentElement = fakeElement("html");
  documentElement.appendChild = (child) => {
    if (!inDocument.includes(child)) inDocument.push(child);
    return child;
  };

  const view = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getSelection: () => null,
    addEventListener(type, fn, options) {
      listeners.push({ type, fn, signal: options?.signal });
    },
    requestAnimationFrame() {
      return 1;
    },
    setTimeout(fn) {
      fn();
      return 0;
    },
  };
  view.parent = view;

  const replies = [];
  let replyHandler = null;
  const runtime = {
    id: "test-extension",
    onMessage: { addListener() {} },
    sendMessage(message) {
      replies.push(message);
      return replyHandler
        ? Promise.resolve(replyHandler(message))
        : new Promise(() => {});
    },
  };
  const pageGlobal = {
    browser: { runtime },
    setTimeout(fn, ms) {
      const id = nextTimer;
      nextTimer += 1;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  const doc = {
    defaultView: view,
    activeElement: null,
    documentElement,
    body: null,
    createElementNS: (_ns, tag) => fakeElement(tag),
  };

  function fire(type, extra = {}) {
    const event = {
      type,
      target: null,
      button: 0,
      pointerId: 1,
      isPrimary: true,
      isTrusted: true,
      detail: 1,
      clientX: 40,
      clientY: 50,
      preventDefault() {},
      stopImmediatePropagation() {},
      stopPropagation() {},
      composedPath: () => [],
      ...extra,
    };
    for (const entry of [...listeners]) {
      if (entry.type === type && !entry.signal?.aborted) entry.fn(event);
    }
  }

  const assertStatusToast = (entry, expectedText) => {
    assert.equal(entry.attributes.get("popover"), "manual");
    assert.equal(entry.attributes.get("role"), "status");
    assert.equal(entry.attributes.get("aria-live"), "polite");
    assert.equal(entry.attributes.get("aria-atomic"), "true");
    assert.equal(entry.attributes.has("aria-hidden"), false);
    assert.equal(entry.shadowMode, "closed", "shadow root stays closed");
    assert.equal(entry.styles.get("pointer-events").value, "none");
    assert.equal(entry.styles.get("pointer-events").priority, "important");
    assert.equal(inDocument.includes(entry), true, "host is in the document");
    assert.equal(entry.shadowChildren.length, 1);
    assert.equal(entry.shadowChildren[0]._text, expectedText);
    assert.equal(entry.shadowChildren[0].textSetInDocument, true, "text set after insertion");
    assert.equal(entry.popped, true, "shown in the top layer");
  };

  // 1. Android-style toggle on from the Extensions menu (no panel opens).
  const handle = picker.install(pageGlobal, doc);
  handle.enable();
  assert.equal(inDocument.length, 1);
  const onToast = inDocument[0];
  assertStatusToast(onToast, "Rosebutton on");
  assert.equal(onToast.styles.get("left").value, "28px");

  // 2. A pixel pick removes the toast at pointerdown so the screenshot never shows it,
  // and its error reply (shown with no panel open) is also a live status region.
  replyHandler = () => ({ ok: false, message: "Reset zoom to 100% to pick a color." });
  fire("pointerdown", { clientX: 60, clientY: 80 });
  assert.equal(onToast.removed, true);
  assert.equal(inDocument.length, 0);
  fire("pointerup", { clientX: 60, clientY: 80 });
  fire("click", { clientX: 60, clientY: 80 });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(replies.length, 1);
  assert.equal(replies[0].kind, "pixel");
  assert.equal(inDocument.length, 1);
  assertStatusToast(inDocument[0], "Reset zoom to 100% to pick a color.");

  // 4. The 1800 ms timer hides it.
  const hideTimer = [...timers.values()].find((t) => t.ms === 1800);
  assert.ok(hideTimer, "confirmation has an 1800 ms hide timer");
  hideTimer.fn();
  assert.equal(inDocument.length, 0);

  // 5. Android toggle off also announces itself through the same live region.
  handle.enable();
  handle.disable();
  assert.equal(inDocument.length, 1);
  assertStatusToast(inDocument[0], "Rosebutton off");
});
