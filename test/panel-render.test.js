// Integration of the public renderer seam: renderResult picks the renderer that matches the
// result kind, passes the caller's core and options through, and the folding state survives
// across results.
import test from "node:test";
import assert from "node:assert/strict";

import * as renderer from "../src/ui/render.js";
import {
  PIXEL_RESULT,
  assertNoImages,
  byClass,
  familyBy,
  fire,
  makeDocument,
  makeFontCore,
  makeFontResult,
  makePixelCore,
} from "./ui-render.test.js";

if (import.meta.main) {
  test("renderResult delegates pixel, font and error results to their renderers", () => {
    const document = makeDocument();
    const pixelCore = makePixelCore();
    const pixel = renderer.renderResult(PIXEL_RESULT, pixelCore, {
      document,
      openFamilies: new Set(["css-srgb"]),
    });
    assert.ok(pixel.classList.contains("result"));
    assert.ok(pixel.classList.contains("pixel-result"));
    assert.deepEqual(pixelCore.fromCalls, [[255, 0, 85, 255]]);
    assert.equal(pixelCore.formatCalls, 1);
    assert.equal(byClass(pixel, "hero-value").textContent, "#ff0055");

    const fontCore = makeFontCore();
    const font = renderer.renderResult(makeFontResult(), fontCore, {
      document,
      openFamilies: new Set(["css-srgb"]),
    });
    assert.ok(font.classList.contains("result"));
    assert.ok(font.classList.contains("font-result"));
    assert.equal(fontCore.formatFontCalls.length, 2);
    assert.equal(fontCore.formatFontCalls[0].context.rootFontSizePx, 16);

    const error = renderer.renderResult(
      { kind: "error", tool: "font", message: "Cannot determine the family in a closed shadow root." },
      {},
      { document },
    );
    assert.ok(error.classList.contains("result"));
    assert.ok(error.classList.contains("error-result"));
    assert.ok(byClass(error, "callout").classList.contains("tone-warn"));
    assertNoImages(document);
  });

  test("remembered families are shared by successive renderResult calls", () => {
    const document = makeDocument();
    const openFamilies = new Set(["css-srgb"]);
    const core = makePixelCore();
    const options = { document, openFamilies };

    const first = renderer.renderResult(PIXEL_RESULT, core, options);
    assert.equal(familyBy(first, "css-srgb").open, true, "CSS sRGB is open from the start");
    const wide = familyBy(first, "css-wide");
    wide.open = true;
    fire(wide, "toggle");
    assert.ok(openFamilies.has("css-wide"));

    const second = renderer.renderResult(PIXEL_RESULT, core, options);
    assert.equal(familyBy(second, "css-wide").open, true, "the next result keeps the fold open");
    assert.equal(familyBy(second, "numeric").open, false);
  });

  test("the default folding state opens CSS sRGB when the caller passes no Set", () => {
    const document = makeDocument();
    const pixel = renderer.renderResult(PIXEL_RESULT, makePixelCore(), { document });
    assert.equal(familyBy(pixel, "css-srgb").open, true);
    assert.equal(familyBy(pixel, "css-wide").open, false);
  });
}
