// Tests for the pure result renderers. The stand-in document below implements exactly the DOM
// surface the renderers use; it throws on innerHTML so a regression to HTML parsing fails
// loudly. It is exported for the other two owned test files; their imports see
// `import.meta.main === false`, so only this file registers the tests below when imported.
import test from "node:test";
import assert from "node:assert/strict";

import { renderFont, renderPixel } from "../src/ui/render.js";

// ── A deliberately small DOM stand-in ─────────────────────────────────────────────────────

class TestText {
  constructor(data, ownerDocument, parentNode = null) {
    this.nodeType = 3;
    this.nodeName = "#text";
    this.data = String(data);
    this.ownerDocument = ownerDocument;
    this.parentNode = parentNode;
  }

  get textContent() {
    return this.data;
  }

  set textContent(value) {
    this.data = String(value);
  }

  get isConnected() {
    return Boolean(this.parentNode);
  }
}

class TestClassList {
  constructor(element) {
    this.element = element;
  }

  tokens() {
    return this.element._class.split(/\s+/).filter(Boolean);
  }

  write(tokens) {
    this.element._class = [...new Set(tokens)].join(" ");
  }

  add(...tokens) {
    const next = new Set(this.tokens());
    for (const token of tokens) if (token) next.add(String(token));
    this.write([...next]);
  }

  remove(...tokens) {
    const next = new Set(this.tokens());
    for (const token of tokens) next.delete(String(token));
    this.write([...next]);
  }

  contains(token) {
    return this.tokens().includes(String(token));
  }

  toggle(token, force) {
    const next = force === undefined ? !this.contains(token) : Boolean(force);
    if (next) this.add(token);
    else this.remove(token);
    return next;
  }

  item(index) {
    return this.tokens()[index] ?? null;
  }

  get length() {
    return this.tokens().length;
  }

  get value() {
    return this.element._class;
  }
}

function dataAttribute(camel) {
  return `data-${camel.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

class TestElement {
  constructor(tagName, ownerDocument, namespaceURI = null, fragment = false) {
    this.nodeType = fragment ? 11 : 1;
    this.ownerDocument = ownerDocument;
    this.namespaceURI = namespaceURI;
    this.tagName = fragment ? "#document-fragment" : String(tagName).toUpperCase();
    this.localName = fragment ? "#document-fragment" : String(tagName).toLowerCase();
    this.parentNode = null;
    this._fragment = fragment;
    this._children = [];
    this._class = "";
    this._attributes = new Map();
    this._data = Object.create(null);
    this._listeners = new Map();
    this._context = null;
    this.classList = new TestClassList(this);
    this.style = {};
    this.dataset = new Proxy(this._data, {
      get: (target, property) => target[property],
      set: (target, property, value) => {
        if (typeof property !== "string") return true;
        target[property] = String(value);
        this._attributes.set(dataAttribute(property), String(value));
        return true;
      },
      deleteProperty: (target, property) => {
        if (typeof property === "string") this._attributes.delete(dataAttribute(property));
        delete target[property];
        return true;
      },
      has: (target, property) => property in target,
      ownKeys: (target) => Reflect.ownKeys(target),
      getOwnPropertyDescriptor: (target, property) => ({
        configurable: true,
        enumerable: true,
        value: target[property],
      }),
    });
  }

  get className() {
    return this._class;
  }

  set className(value) {
    this._class = String(value);
  }

  get children() {
    return this._children.filter((child) => child.nodeType === 1);
  }

  get childNodes() {
    return this._children;
  }

  get childElementCount() {
    return this.children.length;
  }

  get firstChild() {
    return this._children[0] ?? null;
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }

  get textContent() {
    return this._children
      .map((child) => (child.nodeType === 3 ? child.data : child.textContent))
      .join("");
  }

  set textContent(value) {
    this._children = [];
    const text = String(value);
    if (text !== "") this._children.push(new TestText(text, this.ownerDocument, this));
  }

  setAttribute(name, value) {
    const text = String(value);
    this._attributes.set(name, text);
    if (name === "class") this._class = text;
    else if (name === "id") this.id = text;
    else if (name === "title") this.title = text;
    else if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      this._data[camel] = text;
    }
  }

  getAttribute(name) {
    return this._attributes.has(name) ? this._attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this._attributes.has(name);
  }

  removeAttribute(name) {
    this._attributes.delete(name);
    if (name === "class") this._class = "";
    else if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      delete this._data[camel];
    }
  }

  appendChild(child) {
    if (child instanceof TestElement && child._fragment) {
      for (const nested of [...child._children]) this.appendChild(nested);
      child._children = [];
      return child;
    }
    const node = child instanceof TestElement || child instanceof TestText
      ? child
      : new TestText(String(child), this.ownerDocument);
    if (node.parentNode) {
      node.parentNode._children = node.parentNode._children.filter((existing) => existing !== node);
    }
    node.parentNode = this;
    this._children.push(node);
    return node;
  }

  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }

  prepend(...nodes) {
    const fragment = new TestElement("#document-fragment", this.ownerDocument, null, true);
    for (const node of nodes) fragment.appendChild(node);
    const rest = this._children;
    this._children = [];
    for (const child of fragment._children) {
      child.parentNode = this;
      this._children.push(child);
    }
    this._children.push(...rest);
  }

  replaceChildren(...nodes) {
    this._children = [];
    this.append(...nodes);
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode._children = this.parentNode._children.filter((child) => child !== this);
    this.parentNode = null;
  }

  addEventListener(type, listener) {
    if (typeof listener !== "function") return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(listener);
  }

  removeEventListener(type, listener) {
    this._listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event) {
    const payload = typeof event === "string" ? { type: event } : event;
    if (!payload.type) throw new TypeError("An event type is required.");
    payload.target ??= this;
    payload.currentTarget = this;
    if (typeof payload.preventDefault !== "function") {
      payload.preventDefault = () => {
        payload.defaultPrevented = true;
      };
    }
    if (typeof payload.stopPropagation !== "function") payload.stopPropagation = () => {};
    for (const listener of [...(this._listeners.get(payload.type) ?? [])]) {
      listener.call(this, payload);
    }
    return !payload.defaultPrevented;
  }

  click() {
    return this.dispatchEvent({ type: "click" });
  }

  focus() {}

  blur() {}

  getContext(type) {
    if (this.localName !== "canvas" || type !== "2d") return null;
    if (!this._context) {
      const calls = [];
      this._context = {
        canvas: this,
        calls,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        globalAlpha: 1,
        globalCompositeOperation: "source-over",
        clearRect(...args) { calls.push(["clearRect", ...args]); },
        fillRect(...args) { calls.push(["fillRect", ...args]); },
        strokeRect(...args) { calls.push(["strokeRect", ...args]); },
        drawImage(...args) { calls.push(["drawImage", ...args]); },
        putImageData(...args) { calls.push(["putImageData", ...args]); },
        createImageData(width, height) {
          return { width, height, data: new Uint8ClampedArray(width * height * 4) };
        },
        getImageData(x, y, width, height) {
          return { width, height, data: new Uint8ClampedArray(width * height * 4) };
        },
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        rect() {},
        fill() {},
        stroke() {},
        scale() {},
        translate() {},
        setTransform() {},
        resetTransform() {},
      };
    }
    return this._context;
  }
}

for (const property of ["innerHTML", "outerHTML"]) {
  Object.defineProperty(TestElement.prototype, property, {
    configurable: true,
    get() {
      throw new Error(`renderers must not read ${property}`);
    },
    set() {
      throw new Error(`renderers must not write ${property}`);
    },
  });
}

export function makeDocument() {
  const document = {
    created: [],
    createElement(tagName) {
      const element = new TestElement(tagName, document);
      document.created.push(element);
      return element;
    },
    createElementNS(namespaceURI, tagName) {
      const element = new TestElement(tagName, document, namespaceURI);
      document.created.push(element);
      return element;
    },
    createTextNode(data) {
      return new TestText(data, document);
    },
    createDocumentFragment() {
      return new TestElement("#document-fragment", document, null, true);
    },
  };
  return document;
}

export function elementsIn(root) {
  const found = [];
  const visit = (node) => {
    if (!(node instanceof TestElement)) return;
    found.push(node);
    for (const child of node._children) visit(child);
  };
  visit(root);
  return found;
}

export function byClass(root, className) {
  return elementsIn(root).find((element) => element.classList.contains(className)) ?? null;
}

export function allByClass(root, className) {
  return elementsIn(root).filter((element) => element.classList.contains(className));
}

export function byTag(root, tagName) {
  const wanted = String(tagName).toLowerCase();
  return elementsIn(root).find((element) => element.localName === wanted) ?? null;
}

export function familyBy(root, familyId) {
  return elementsIn(root).find((element) =>
    element.localName === "details" &&
    element.classList.contains("family") &&
    element.getAttribute("data-family-id") === familyId) ?? null;
}

export function rowsOf(family) {
  const list = byClass(family, "rows");
  return list
    ? elementsIn(list).filter((element) => element.localName === "li" && element.classList.contains("row"))
    : [];
}

export function rowWithLabel(root, label) {
  return elementsIn(root).find((element) =>
    element.localName === "li" &&
    element.classList.contains("row") &&
    byClass(element, "row-label")?.textContent.includes(label)) ?? null;
}

export function click(element) {
  return element.dispatchEvent({ type: "click" });
}

export function fire(element, type) {
  return element.dispatchEvent({ type });
}

export function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

export function makeAnnouncer() {
  const calls = [];
  return {
    calls,
    announce(text) {
      calls.push(String(text));
    },
  };
}

export function makeClipboard({ fail = false } = {}) {
  const writes = [];
  return {
    writes,
    writeText(text) {
      writes.push(text);
      return fail ? Promise.reject(new Error("clipboard denied")) : Promise.resolve();
    },
  };
}

export function assertNoImages(document) {
  const images = document.created.filter((element) => element.localName === "img");
  assert.deepEqual(images, [], "renderers must never create an img element from page strings");
}

// ── Contract-shaped fakes ────────────────────────────────────────────────────────────────

const PIXEL_RESULT = Object.freeze({
  kind: "pixel",
  at: 1_700_000_000_000,
  rgba: [255, 0, 85, 255],
  point: { x: 12, y: 34 },
  device: { x: 36, y: 72 },
  scale: 2,
});

const PIXEL_ROWS = Object.freeze([
  {
    id: "hex6",
    label: "Hex",
    family: "CSS sRGB",
    familyId: "css-srgb",
    text: "#ff0055",
    inGamut: true,
    mapped: false,
  },
  {
    id: "rgb",
    label: "rgb()",
    family: "CSS sRGB",
    familyId: "css-srgb",
    text: "rgb(255 0 85)",
    inGamut: true,
    mapped: false,
  },
  {
    id: "color-display-p3",
    label: "Display P3",
    family: "CSS color()",
    familyId: "css-wide",
    text: "color(display-p3 1 0 0.333)",
    inGamut: false,
    mapped: false,
  },
  {
    id: "color-srgb-mapped",
    label: "Mapped sRGB",
    family: "CSS color()",
    familyId: "css-wide",
    text: "color(srgb 1 0 0.333)",
    inGamut: false,
    mapped: true,
  },
  {
    id: "cmyk",
    label: "CMYK",
    family: "Numeric",
    familyId: "numeric",
    text: "",
    inGamut: true,
    mapped: false,
  },
]);

const DECLARATION_TEXT = [
  'font-family: "Zeta Serif", "Fallback Serif", serif;',
  "font-size: 20px;",
  "font-style: italic;",
].join("\n");

const FONT_FACE_TEXT = [
  "@font-face {",
  '  font-family: "Zeta Serif";',
  '  src: url("zeta.woff2") format("woff2");',
  "}",
].join("\n");

function makePixelCore() {
  const fromCalls = [];
  let formatCalls = 0;
  return {
    fromCalls,
    get formatCalls() {
      return formatCalls;
    },
    fromRgba8(r, g, b, a) {
      fromCalls.push([r, g, b, a]);
      return { space: "rgb", coordinates: [r / 255, g / 255, b / 255], alpha: a / 255 };
    },
    formatAll(color) {
      formatCalls += 1;
      assert.equal(color.space, "rgb");
      return PIXEL_ROWS;
    },
    parseColor() {
      throw new Error("the pixel renderer must not parse colors");
    },
    formatFontAll() {
      throw new Error("the pixel renderer must not format fonts");
    },
  };
}

function makeFontResult() {
  return {
    kind: "font",
    at: 1_700_000_000_001,
    report: {
      text: 'Selected <img src=x onerror="alert(1)"> text',
      chars: 45,
      truncated: true,
      root: { fontSizePx: 16 },
      viewport: { width: 390, height: 844 },
      runs: [
        {
          chars: 5,
          sample: 'Alpha sample <img src=y onerror="alert(2)">',
          element: { description: "p.alpha" },
          parentFontSizePx: 16,
          computed: {
            fontFamily: '"Alpha Sans", sans-serif',
            fontSize: "14px",
            fontWeight: "400",
            fontStyle: "normal",
            lineHeight: "1.5",
            color: "rgb(10, 20, 30)",
          },
          rendered: {
            family: "Alpha Sans",
            method: "local",
            note: 'Alpha note <img src=z onerror="alert(3)">',
          },
          faces: [],
        },
        {
          chars: 40,
          sample: 'Zeta sample <img src=w onerror="alert(4)">',
          element: { description: "p.zeta" },
          parentFontSizePx: 16,
          computed: {
            fontFamily: '"Zeta Serif", "Fallback Serif", serif',
            fontSize: "20px",
            fontWeight: "600",
            fontStyle: "italic",
            lineHeight: "1.2",
            color: "rgb(255, 0, 85)",
          },
          rendered: {
            family: "Zeta Serif",
            method: "font-face",
            note: 'Zeta note <img src=n onerror="alert(5)">',
          },
          faces: [],
        },
      ],
      notes: ['Report note <img src=r onerror="alert(6)">'],
    },
  };
}

function makeFontCore() {
  const formatFontCalls = [];
  const parseCalls = [];
  const formatAllCalls = [];
  const colorRows = [
    {
      id: "hex6",
      label: "Hex",
      family: "CSS sRGB",
      familyId: "css-srgb",
      text: "#ff0055",
      inGamut: true,
      mapped: false,
    },
    {
      id: "rgb",
      label: "rgb()",
      family: "CSS sRGB",
      familyId: "css-srgb",
      text: "rgb(255 0 85)",
      inGamut: true,
      mapped: false,
    },
  ];
  return {
    formatFontCalls,
    parseCalls,
    formatAllCalls,
    formatFontAll(run, context) {
      formatFontCalls.push({ run, context });
      if (run.chars === 40) {
        return [
          {
            id: "font-declaration",
            label: "Declaration block",
            family: "CSS declarations",
            familyId: "css-declarations",
            text: DECLARATION_TEXT,
            inGamut: true,
            mapped: false,
          },
          {
            id: "font-face",
            label: "@font-face",
            family: "Font faces",
            familyId: "font-faces",
            text: FONT_FACE_TEXT,
            inGamut: true,
            mapped: false,
          },
          {
            id: "font-variation-settings",
            label: "font-variation-settings",
            family: "CSS declarations",
            familyId: "css-declarations",
            text: "",
            inGamut: true,
            mapped: false,
          },
        ];
      }
      return [
        {
          id: "font-family",
          label: "font-family",
          family: "CSS declarations",
          familyId: "css-declarations",
          text: '"Alpha Sans", sans-serif',
          inGamut: true,
          mapped: false,
        },
      ];
    },
    parseColor(text) {
      parseCalls.push(text);
      return {
        ok: true,
        color: { space: "rgb", coordinates: [1, 0, 0.333], alpha: 1 },
        notation: "rgb",
      };
    },
    formatAll(color) {
      formatAllCalls.push(color);
      return colorRows;
    },
    fromRgba8() {
      throw new Error("the font renderer must not use fromRgba8");
    },
  };
}

// ── Pixel rendering ──────────────────────────────────────────────────────────────────────

if (import.meta.main) {
  test("pixel result paints its swatch, hex headline, sample point and grouped rows", () => {
    const document = makeDocument();
    const core = makePixelCore();
    const openFamilies = new Set(["css-srgb"]);
    const element = renderPixel(PIXEL_RESULT, core, { document, openFamilies });

    assert.ok(element.classList.contains("result"), "the result has the shared result class");
    assert.ok(element.classList.contains("pixel-result"), "the result is a pixel result");
    assert.deepEqual(core.fromCalls, [[255, 0, 85, 255]]);
    assert.equal(core.formatCalls, 1);

    const swatch = byClass(element, "swatch");
    assert.ok(swatch, "a swatch is present");
    const fill = byClass(swatch, "swatch-fill");
    assert.ok(fill, "the swatch has a swatch-fill");
    assert.equal(fill.localName, "canvas");
    assert.ok(fill._context, "the swatch fill is painted through a 2D context");
    assert.ok(
      fill._context.calls.some(([method]) => ["fillRect", "putImageData", "drawImage"].includes(method)),
      "dynamic color is painted on the canvas",
    );

    const hero = byClass(element, "hero-value");
    assert.ok(hero, "a hero value is present");
    assert.equal(hero.textContent, "#ff0055");

    const point = byClass(element, "sample-point");
    assert.ok(point, "the sample point is shown");
    for (const fragment of ["12", "34", "36", "72", "2×"]) {
      assert.ok(point.textContent.includes(fragment), `sample point mentions ${fragment}`);
    }

    const srgb = familyBy(element, "css-srgb");
    assert.ok(srgb, "the CSS sRGB family is rendered");
    assert.equal(srgb.open, true, "CSS sRGB starts open");
    assert.ok(byTag(srgb, "summary"), "each family is foldable through a summary");
    assert.equal(familyBy(element, "css-wide").open, false, "other families start folded");
    assert.equal(byClass(srgb, "rows").localName, "ul", "families expose a ul.rows list");

    const rows = rowsOf(srgb);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.ok(byClass(row, "row-label"), "every row has a label");
      const value = byClass(row, "value");
      assert.ok(value, "every row has a value");
      assert.ok(value.localName === "code" || value.localName === "pre");
      const copy = byClass(row, "copy");
      assert.ok(copy, "every value row has a copy button");
      assert.ok(byClass(copy, "copy-text"), "the copy button has visible feedback text");
    }

    const p3 = rowWithLabel(element, "Display P3");
    assert.ok(p3, "the out-of-gamut row is rendered");
    const p3Badge = byClass(p3, "badge");
    assert.ok(p3Badge, "the out-of-gamut row carries a badge");
    assert.ok(p3Badge.classList.contains("gamut"));
    assert.equal(p3Badge.textContent, "out of gamut");

    const mapped = rowWithLabel(element, "Mapped sRGB");
    const mappedBadge = byClass(mapped, "badge");
    assert.ok(mappedBadge.classList.contains("gamut"));
    assert.equal(mappedBadge.textContent, "gamut-mapped");

    const inGamut = rowWithLabel(element, "rgb()");
    assert.equal(byClass(inGamut, "badge"), null, "in-gamut exact rows carry no badge");

    const empty = rowWithLabel(element, "CMYK");
    assert.equal(byClass(empty, "value").textContent, "Not applicable");
    assert.equal(byClass(empty, "copy").disabled, true, "an empty value cannot be copied");
  });

  test("folding updates the shared Set and is remembered by the next render", () => {
    const document = makeDocument();
    const core = makePixelCore();
    const openFamilies = new Set(["css-srgb"]);
    const first = renderPixel(PIXEL_RESULT, core, { document, openFamilies });
    const wide = familyBy(first, "css-wide");

    wide.open = true;
    fire(wide, "toggle");
    assert.ok(openFamilies.has("css-wide"), "opening a family adds it to the Set");

    wide.open = false;
    fire(wide, "toggle");
    assert.ok(!openFamilies.has("css-wide"), "closing a family removes it from the Set");

    wide.open = true;
    fire(wide, "toggle");
    const second = renderPixel(PIXEL_RESULT, core, { document, openFamilies });
    assert.equal(familyBy(second, "css-wide").open, true, "the next render remembers the open family");
  });

  // ── Font rendering ─────────────────────────────────────────────────────────────────────

  test("font result renders both runs most-characters first and formats each run once", () => {
    const document = makeDocument();
    const core = makeFontCore();
    const openFamilies = new Set(["css-srgb"]);
    const result = makeFontResult();
    const element = renderFont(result, core, { document, openFamilies });

    assert.ok(element.classList.contains("result"));
    assert.ok(element.classList.contains("font-result"));
    assert.equal(byClass(element, "selection-sample").textContent, result.report.text);
    assert.ok(byClass(element, "truncated-note"), "a truncated selection is called out");
    assert.match(byClass(element, "report-notes").textContent, /Report note/);

    assert.equal(core.formatFontCalls.length, 2, "formatFontAll runs once per run");
    for (const call of core.formatFontCalls) {
      assert.deepEqual(call.context, {
        rootFontSizePx: 16,
        viewport: { width: 390, height: 844 },
      });
    }
    assert.deepEqual(
      core.formatFontCalls.map((call) => call.run.chars).sort((a, b) => a - b),
      [5, 40],
    );
    assert.deepEqual(core.parseCalls.sort(), ["rgb(10, 20, 30)", "rgb(255, 0, 85)"]);
    assert.equal(core.formatAllCalls.length, 2, "each run's text color is formatted");

    const runs = allByClass(element, "font-run").filter((node) => node.localName === "section");
    assert.equal(runs.length, 2);
    assert.match(byClass(runs[0], "run-heading").textContent, /40/);
    assert.match(byClass(runs[0], "rendered-family").textContent, /Zeta Serif/);
    assert.match(byClass(runs[0], "declared-stack").textContent, /Zeta Serif/);
    assert.match(byClass(runs[0], "run-note").textContent, /Zeta note/);
    assert.ok(byClass(runs[0], "run-color"), "the run exposes its text color");
    assert.ok(byClass(byClass(runs[0], "run-color"), "swatch"), "the text color has a swatch");
    assert.match(byClass(runs[1], "rendered-family").textContent, /Alpha Sans/);
    assert.match(byClass(runs[1], "declared-stack").textContent, /Alpha Sans/);

    const declaration = rowWithLabel(runs[0], "Declaration block");
    const declarationValue = byClass(declaration, "value");
    assert.equal(declarationValue.localName, "pre", "multiline definitions are preformatted");
    assert.equal(declarationValue.textContent, DECLARATION_TEXT);
    const faceValue = byClass(rowWithLabel(runs[0], "@font-face"), "value");
    assert.equal(faceValue.localName, "pre", "@font-face is preformatted");
    assert.equal(faceValue.textContent, FONT_FACE_TEXT);

    const empty = rowWithLabel(runs[0], "font-variation-settings");
    assert.equal(byClass(empty, "value").textContent, "Not applicable");
    assert.equal(byClass(empty, "copy").disabled, true);

    const families = allByClass(runs[0], "family").filter((node) => node.localName === "details");
    assert.ok(families.length >= 2, "font definitions are grouped by family");
    const familyIds = families.map((family) => family.getAttribute("data-family-id"));
    assert.equal(new Set(familyIds).size, familyIds.length, "each familyId gets one details element");
    for (const family of families) {
      const familyId = family.getAttribute("data-family-id");
      assert.ok(familyId);
      assert.ok(byTag(family, "summary"), "each family is foldable through a summary");
      assert.equal(byClass(family, "rows").localName, "ul", "families expose a ul.rows list");
      for (const row of rowsOf(family)) {
        assert.ok(byClass(row, "row-label"));
        const value = byClass(row, "value");
        assert.ok(value.localName === "code" || value.localName === "pre");
      }
    }
  });

  test("copying a multiline row writes its exact text and reports success visibly and aloud", async () => {
    const document = makeDocument();
    const core = makeFontCore();
    const clipboard = makeClipboard();
    const announcer = makeAnnouncer();
    const timers = [];
    const element = renderFont(makeFontResult(), core, {
      document,
      openFamilies: new Set(["css-srgb"]),
      clipboard,
      announce: announcer.announce,
      setTimeout(callback, delay) {
        timers.push({ callback, delay });
        return timers.length;
      },
      clearTimeout() {},
    });

    const row = rowWithLabel(element, "Declaration block");
    const button = byClass(row, "copy");
    assert.equal(button.disabled, false);
    click(button);
    await flush();

    assert.deepEqual(clipboard.writes, [DECLARATION_TEXT], "the exact multiline value is copied");
    assert.equal(byClass(button, "copy-text").textContent, "Copied");
    assert.ok(
      announcer.calls.some((message) =>
        message.includes("Copied") &&
        message.includes("Declaration block") &&
        message.includes(DECLARATION_TEXT)),
      "the live region announces what was copied",
    );
  });

  test("untrusted page strings stay text in samples, notes and families", () => {
    const document = makeDocument();
    const core = makeFontCore();
    const result = makeFontResult();
    const element = renderFont(result, core, {
      document,
      openFamilies: new Set(["css-srgb"]),
    });

    for (const fragment of [
      result.report.text,
      result.report.notes[0],
      result.report.runs[1].rendered.note,
      result.report.runs[1].sample,
    ]) {
      assert.ok(element.textContent.includes(fragment), `literal page text is preserved: ${fragment}`);
    }
    assert.equal(byClass(element, "selection-sample").textContent, result.report.text);
    assertNoImages(document);
  });
}

export {
  PIXEL_RESULT,
  makePixelCore,
  makeFontResult,
  makeFontCore,
};
