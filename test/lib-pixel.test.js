import assert from "node:assert/strict";
import { test } from "node:test";

import {
  decodeCapturedPng,
  mapScreenshotPoint,
  sampleCapturedPixel,
} from "../src/lib/pixel.js";

// A real 2×2 RGBA PNG. Only its signature and base64 shape matter to the module; the fake
// browser APIs below stand in for the image decoder and the canvas that Node does not have.
const PNG_2X2_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGklEQVR4nGPgEpH7r2Fk08DgFhD1PyWvggEALOUFi7QzL1gAAAAASUVORK5CYII=";
const PNG_2X2_URL = `data:image/png;base64,${PNG_2X2_BASE64}`;
const PIXELS = [
  10, 20, 30, 255,
  40, 50, 60, 128,
  70, 80, 90, 255,
  100, 110, 120, 0,
];

/**
 * Installs the browser APIs decodeCapturedPng needs and records how they were used.
 * `offscreen: false` exercises the DOM-canvas fallback.
 */
function installFakeBrowser({ offscreen = true } = {}) {
  const original = {
    createImageBitmap: globalThis.createImageBitmap,
    OffscreenCanvas: globalThis.OffscreenCanvas,
    document: globalThis.document,
    fetch: globalThis.fetch,
  };
  const calls = {
    fetch: 0,
    canvases: 0,
    sizes: [],
    draws: [],
    reads: [],
    closed: 0,
    drawn: null,
    blob: null,
    bytes: null,
    options: null,
    contextType: null,
    contextOptions: null,
  };

  globalThis.fetch = () => {
    calls.fetch += 1;
    throw new Error("network access");
  };
  globalThis.createImageBitmap = async (blob, options) => {
    calls.blob = blob;
    calls.options = options;
    calls.bytes = new Uint8Array(await blob.arrayBuffer());
    return { width: 2, height: 2, close: () => { calls.closed += 1; } };
  };

  const makeContext = () => {
    let sourceX = 0;
    let sourceY = 0;
    return {
      drawImage(bitmap, ...args) {
        calls.drawn = bitmap;
        calls.draws.push(args);
        sourceX = args.length >= 8 ? args[0] : 0;
        sourceY = args.length >= 8 ? args[1] : 0;
      },
      getImageData(x, y, width, height) {
        calls.reads.push([x, y, width, height]);
        if (x === 0 && y === 0 && width === 1 && height === 1) {
          const offset = (sourceY * 2 + sourceX) * 4;
          return { width, height, data: new Uint8ClampedArray(PIXELS.slice(offset, offset + 4)) };
        }
        return { width, height, data: new Uint8ClampedArray(PIXELS) };
      },
    };
  };

  if (offscreen) {
    globalThis.OffscreenCanvas = class {
      constructor(width, height) {
        calls.canvases += 1;
        calls.sizes.push([width, height]);
      }

      getContext(type, options) {
        calls.contextType = type;
        calls.contextOptions = options;
        return makeContext();
      }
    };
    delete globalThis.document;
  } else {
    delete globalThis.OffscreenCanvas;
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, "canvas");
        calls.canvases += 1;
        return {
          width: 0,
          height: 0,
          getContext(type, options) {
            calls.sizes.push([this.width, this.height]);
            calls.contextType = type;
            calls.contextOptions = options;
            return makeContext();
          },
        };
      },
    };
  }

  return {
    calls,
    restore() {
      for (const [name, value] of Object.entries(original)) {
        if (value === undefined) delete globalThis[name];
        else globalThis[name] = value;
      }
    },
  };
}

test("mapScreenshotPoint maps CSS points at dpr 0.5, 1, 1.25, 1.5 and 2", () => {
  const cases = [
    {
      point: { x: 10, y: 20 },
      viewport: { width: 800, height: 600 },
      bitmap: { width: 800, height: 600 },
      dpr: 1,
      device: { x: 10, y: 20 },
    },
    {
      point: { x: 799.9, y: 599.9 },
      viewport: { width: 800, height: 600 },
      bitmap: { width: 400, height: 300 },
      dpr: 0.5,
      device: { x: 399, y: 299 },
    },
    {
      point: { x: 799.9, y: 599.9 },
      viewport: { width: 800, height: 600 },
      bitmap: { width: 1000, height: 750 },
      dpr: 1.25,
      device: { x: 999, y: 749 },
    },
    {
      point: { x: 401.5, y: 301.5 },
      viewport: { width: 800, height: 600 },
      bitmap: { width: 1200, height: 900 },
      dpr: 1.5,
      device: { x: 602, y: 452 },
    },
    {
      point: { x: 799.999, y: 599.999 },
      viewport: { width: 800, height: 600 },
      bitmap: { width: 1200, height: 900 },
      dpr: 1.5,
      device: { x: 1199, y: 899 },
    },
    {
      point: { x: 511.5, y: 384.25 },
      viewport: { width: 1024, height: 768 },
      bitmap: { width: 2048, height: 1536 },
      dpr: 2,
      device: { x: 1023, y: 768 },
    },
  ];
  for (const entry of cases) {
    assert.deepEqual(
      mapScreenshotPoint(entry.point, entry.viewport, entry.bitmap, entry.dpr),
      { ok: true, device: entry.device, scale: entry.dpr },
    );
  }
});

test("mapScreenshotPoint maps a 150% page zoom viewport into its screenshot", () => {
  const result = mapScreenshotPoint(
    { x: 1279.9, y: 799.9 },
    { width: 1280, height: 800 },
    { width: 1920, height: 1200 },
    1.5,
  );
  assert.deepEqual(result, { ok: true, device: { x: 1919, y: 1199 }, scale: 1.5 });
});

test("mapScreenshotPoint accepts Fenix's taller page-origin capture only when explicitly allowed", () => {
  const point = { x: 140, y: 100 };
  const viewport = { width: 360, height: 528 };
  const bitmap = { width: 540, height: 888 };
  assert.deepEqual(
    mapScreenshotPoint(point, viewport, bitmap, 1.5, 1, { allowExtraHeight: true }),
    { ok: true, device: { x: 210, y: 150 }, scale: 1.5 },
  );
  const strict = mapScreenshotPoint(point, viewport, bitmap, 1.5);
  assert.equal(strict.ok, false);
  assert.match(strict.message, /540×888/);
  const wrongWidth = mapScreenshotPoint(point, viewport, { width: 720, height: 1184 }, 1.5, 1, { allowExtraHeight: true });
  assert.equal(wrongWidth.ok, false);
});

test("mapScreenshotPoint accepts the near edges and rejects the half-open far edges", () => {
  const viewport = { width: 1024, height: 768 };
  const bitmap = { width: 2048, height: 1536 };

  assert.deepEqual(
    mapScreenshotPoint({ x: 0, y: 0 }, viewport, bitmap, 2),
    { ok: true, device: { x: 0, y: 0 }, scale: 2 },
  );
  assert.deepEqual(
    mapScreenshotPoint({ x: 1023.999, y: 767.999 }, viewport, bitmap, 2),
    { ok: true, device: { x: 2047, y: 1535 }, scale: 2 },
  );

  for (const point of [
    { x: 1024, y: 0 },
    { x: 0, y: 768 },
    { x: 1024, y: 768 },
    { x: 2000, y: 0 },
    { x: 0, y: 900 },
  ]) {
    const result = mapScreenshotPoint(point, viewport, bitmap, 2);
    assert.equal(result.ok, false);
    assert.equal(result.message, "Cannot determine: the point is outside the captured viewport.");
  }
});

test("mapScreenshotPoint allows a rounded CSS pixel and a device pixel, and nothing more", () => {
  // 801 × 1.5 = 1201.5 and 601 × 1.5 = 901.5: the capture rounded down and up by half a pixel.
  const viewport = { width: 801, height: 601 };
  assert.deepEqual(
    mapScreenshotPoint({ x: 400.5, y: 300.5 }, viewport, { width: 1201, height: 902 }, 1.5),
    { ok: true, device: { x: 600, y: 450 }, scale: 1.5 },
  );

  // innerWidth can report 800 for a CSS width that is almost 801, so at dpr 2 the capture may be
  // two device px wider than 800 × 2 and still be the same viewport.
  assert.deepEqual(
    mapScreenshotPoint({ x: 799.9, y: 599.9 }, { width: 800, height: 600 }, { width: 1602, height: 1201 }, 2),
    { ok: true, device: { x: 1599, y: 1199 }, scale: 2 },
  );

  for (const bitmap of [{ width: 1205, height: 902 }, { width: 1201, height: 905 }]) {
    const result = mapScreenshotPoint({ x: 400.5, y: 300.5 }, viewport, bitmap, 1.5);
    assert.equal(result.ok, false);
    assert.match(result.message, /do not map to page coordinates/);
  }
});

test("mapScreenshotPoint refuses screenshots that do not match the viewport or dpr", () => {
  const mismatches = [
    { viewport: { width: 800, height: 600 }, bitmap: { width: 1200, height: 900 }, dpr: 2 },
    { viewport: { width: 800, height: 600 }, bitmap: { width: 1600, height: 1200 }, dpr: 1 },
    { viewport: { width: 800, height: 600 }, bitmap: { width: 1604, height: 1200 }, dpr: 2 },
    { viewport: { width: 800, height: 600 }, bitmap: { width: 1600, height: 1204 }, dpr: 2 },
  ];
  for (const entry of mismatches) {
    const result = mapScreenshotPoint({ x: 0, y: 0 }, entry.viewport, entry.bitmap, entry.dpr);
    assert.equal(result.ok, false);
    assert.match(result.message, /do not map to page coordinates/);
  }

  const result = mapScreenshotPoint(
    { x: 0, y: 0 },
    { width: 800, height: 600 },
    { width: 1600, height: 1200 },
    1,
  );
  assert.match(result.message, /1600×1200 device px/);
  assert.match(result.message, /800×600 CSS px/);
  assert.match(result.message, /at 1×/);
});

test("mapScreenshotPoint refuses pinch zoom before anything else", () => {
  for (const visualScale of [0.5, 0.8, 1.01, 1.5, 2, -1, Number.NaN, Infinity, "1"]) {
    const result = mapScreenshotPoint(
      null,
      null,
      null,
      0,
      visualScale,
    );
    assert.equal(result.ok, false);
    assert.match(result.message, /pinch zoom/);
  }

  const accepted = mapScreenshotPoint(
    { x: 0, y: 0 },
    { width: 800, height: 600 },
    { width: 1600, height: 1200 },
    2,
    1.0005,
  );
  assert.deepEqual(accepted, { ok: true, device: { x: 0, y: 0 }, scale: 2 });
});

test("mapScreenshotPoint reports invalid numbers and sizes as errors", () => {
  const point = { x: 1, y: 2 };
  const viewport = { width: 800, height: 600 };
  const bitmap = { width: 800, height: 600 };
  const cases = [
    { point: null },
    { point: {} },
    { point: { x: "1", y: 2 } },
    { point: { x: 1, y: Number.NaN } },
    { point: { x: Infinity, y: 2 } },
    { point: { x: -1, y: 2 } },
    { point: { x: 1, y: -0.001 } },
    { viewport: null },
    { viewport: { width: 0, height: 600 } },
    { viewport: { width: 800, height: -1 } },
    { viewport: { width: Number.NaN, height: 600 } },
    { viewport: { width: Infinity, height: 600 } },
    { bitmap: null },
    { bitmap: { width: 0, height: 600 } },
    { bitmap: { width: 800, height: -1 } },
    { bitmap: { width: 800.5, height: 600 } },
    { bitmap: { width: 800, height: Infinity } },
    { dpr: 0 },
    { dpr: -2 },
    { dpr: Number.NaN },
    { dpr: Infinity },
  ];
  for (const entry of cases) {
    const result = mapScreenshotPoint(
      entry.point === undefined ? point : entry.point,
      entry.viewport === undefined ? viewport : entry.viewport,
      entry.bitmap === undefined ? bitmap : entry.bitmap,
      entry.dpr === undefined ? 1 : entry.dpr,
    );
    assert.equal(result.ok, false);
    assert.equal(typeof result.message, "string");
    assert.match(result.message, /^Cannot determine: /);
  }
});

test("mapScreenshotPoint floors device coordinates and never returns -0", () => {
  const floored = mapScreenshotPoint(
    { x: 3.99, y: 4.01 },
    { width: 100, height: 100 },
    { width: 200, height: 200 },
    2,
  );
  assert.deepEqual(floored.device, { x: 7, y: 8 });
  assert.ok(Number.isInteger(floored.device.x));
  assert.ok(Number.isInteger(floored.device.y));

  const zero = mapScreenshotPoint(
    { x: -0, y: 0 },
    { width: 100, height: 100 },
    { width: 200, height: 200 },
    2,
  );
  assert.deepEqual(zero.device, { x: 0, y: 0 });
  assert.ok(Object.is(zero.device.x, 0));
});

test("mapScreenshotPoint forgives a single-precision dpr under a pixel edge", () => {
  const viewport = { width: 1000, height: 800 };
  const low = Math.fround(0.9);
  assert.equal(low, 0.8999999761581421);
  for (const [css, device] of [[10, 9], [100, 90], [500, 450]]) {
    assert.deepEqual(
      mapScreenshotPoint({ x: css, y: 0 }, viewport, { width: 900, height: 720 }, low),
      { ok: true, device: { x: device, y: 0 }, scale: low },
    );
  }

  const high = Math.fround(1.1);
  assert.equal(high, 1.100000023841858);
  for (const [css, device] of [[10, 11], [9.9, 10]]) {
    assert.deepEqual(
      mapScreenshotPoint({ x: css, y: 0 }, viewport, { width: 1100, height: 880 }, high),
      { ok: true, device: { x: device, y: 0 }, scale: high },
    );
  }
});

test("mapScreenshotPoint leaves points genuinely inside a device pixel unchanged", () => {
  assert.deepEqual(
    mapScreenshotPoint({ x: 10.49, y: 0 }, { width: 1000, height: 800 }, { width: 2000, height: 1600 }, 2),
    { ok: true, device: { x: 20, y: 0 }, scale: 2 },
  );
  assert.deepEqual(
    mapScreenshotPoint({ x: 10.5, y: 0 }, { width: 1000, height: 800 }, { width: 2000, height: 1600 }, 2),
    { ok: true, device: { x: 21, y: 0 }, scale: 2 },
  );
  assert.deepEqual(
    mapScreenshotPoint({ x: 0.66, y: 0 }, { width: 1000, height: 800 }, { width: 1500, height: 1200 }, 1.5),
    { ok: true, device: { x: 0, y: 0 }, scale: 1.5 },
  );
  assert.deepEqual(
    mapScreenshotPoint({ x: 0.67, y: 0 }, { width: 1000, height: 800 }, { width: 1500, height: 1200 }, 1.5),
    { ok: true, device: { x: 1, y: 0 }, scale: 1.5 },
  );
});

test("decodeCapturedPng accepts only a base64 PNG data URL", async () => {
  const invalid = [
    undefined,
    null,
    42,
    "",
    "https://example.test/shot.png",
    "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    "data:image/webp;base64,AAAA",
    "data:image/png,AAAA",
    "data:image/png;base64,",
    "data:image/png;base64,AAAAA",
    `data:image/png;base64,${Buffer.from("not a png").toString("base64")}`,
  ];
  for (const value of invalid) {
    await assert.rejects(decodeCapturedPng(value), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Cannot decode the screenshot: /);
      return true;
    });
  }

  await assert.rejects(
    decodeCapturedPng(`data:image/png;base64,${Buffer.from("not a png").toString("base64")}`),
    /not a PNG/,
  );
  await assert.rejects(decodeCapturedPng("data:image/png;base64,AAAAA"), /not valid base64/);
});

test("decodeCapturedPng returns RGBA bytes through OffscreenCanvas without networking", async () => {
  const browser = installFakeBrowser();
  try {
    const result = await decodeCapturedPng(PNG_2X2_URL);
    assert.equal(result.width, 2);
    assert.equal(result.height, 2);
    assert.deepEqual([...result.data], PIXELS);
    assert.equal(browser.calls.blob.type, "image/png");
    assert.deepEqual(
      [...browser.calls.bytes],
      [...Buffer.from(PNG_2X2_BASE64, "base64")],
    );
    assert.deepEqual(browser.calls.options, {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
    assert.equal(browser.calls.contextType, "2d");
    assert.deepEqual(browser.calls.contextOptions, {
      colorSpace: "srgb",
      willReadFrequently: true,
    });
    assert.notEqual(browser.calls.drawn, null);
    assert.equal(browser.calls.closed, 1);
    assert.equal(browser.calls.fetch, 0);
  } finally {
    browser.restore();
  }
});

test("decodeCapturedPng falls back to a DOM canvas", async () => {
  const browser = installFakeBrowser({ offscreen: false });
  try {
    const result = await decodeCapturedPng(PNG_2X2_URL);
    assert.equal(result.width, 2);
    assert.deepEqual([...result.data], PIXELS);
    assert.equal(browser.calls.canvases, 1);
    assert.deepEqual(browser.calls.contextOptions, { willReadFrequently: true });
    assert.equal(browser.calls.closed, 1);
    assert.equal(browser.calls.fetch, 0);
  } finally {
    browser.restore();
  }
});

test("decodeCapturedPng explains a browser that cannot read pixels", async () => {
  const browser = installFakeBrowser({ offscreen: false });
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => null }),
  };
  try {
    await assert.rejects(decodeCapturedPng(PNG_2X2_URL), /cannot read image pixels/);
  } finally {
    browser.restore();
  }
});

test("decodeCapturedPng reports decoder and pixel-read failures in user words", async () => {
  const browser = installFakeBrowser();
  try {
    globalThis.createImageBitmap = async () => {
      throw new Error("decoder exploded");
    };
    await assert.rejects(decodeCapturedPng(PNG_2X2_URL), /the PNG could not be read/);
  } finally {
    browser.restore();
  }

  const failingBitmap = installFakeBrowser();
  try {
    globalThis.createImageBitmap = async () => ({
      width: 0,
      height: 0,
      close: () => {
        failingBitmap.calls.closed += 1;
      },
    });
    await assert.rejects(decodeCapturedPng(PNG_2X2_URL), /the decoded image has no pixels/);
    assert.equal(failingBitmap.calls.closed, 1);
  } finally {
    failingBitmap.restore();
  }

  const failingCanvas = installFakeBrowser();
  try {
    globalThis.OffscreenCanvas = class {
      getContext() {
        return {
          drawImage() {
            throw new Error("tainted canvas");
          },
          getImageData() {
            return { data: new Uint8ClampedArray(0) };
          },
        };
      }
    };
    await assert.rejects(decodeCapturedPng(PNG_2X2_URL), /image pixels could not be read/);
  } finally {
    failingCanvas.restore();
  }
});

test("sampleCapturedPixel decodes, maps and samples the pixel", async () => {
  const browser = installFakeBrowser();
  try {
    const result = await sampleCapturedPixel(PNG_2X2_URL, {
      point: { x: 1.5, y: 1.5 },
      viewport: { width: 2, height: 2 },
      dpr: 1,
      visualScale: 1,
    });
    assert.deepEqual(result, {
      rgba: [100, 110, 120, 0],
      point: { x: 1.5, y: 1.5 },
      device: { x: 1, y: 1 },
      scale: 1,
    });
    assert.equal(browser.calls.fetch, 0);
    assert.equal(browser.calls.closed, 1);
    assert.deepEqual(browser.calls.sizes, [[1, 1]], "samples on a 1×1 canvas, never the full frame");
    assert.deepEqual(browser.calls.draws, [[1, 1, 1, 1, 0, 0, 1, 1]]);
    assert.deepEqual(browser.calls.reads, [[0, 0, 1, 1]]);
  } finally {
    browser.restore();
  }
});

test("sampleCapturedPixel applies dpr when sampling", async () => {
  const browser = installFakeBrowser();
  try {
    const result = await sampleCapturedPixel(PNG_2X2_URL, {
      point: { x: 0.75, y: 0.25 },
      viewport: { width: 1, height: 1 },
      dpr: 2,
    });
    assert.deepEqual(result, {
      rgba: [40, 50, 60, 128],
      point: { x: 0.75, y: 0.25 },
      device: { x: 1, y: 0 },
      scale: 2,
    });
  } finally {
    browser.restore();
  }
});

test("sampleCapturedPixel throws user-facing errors instead of guessing", async () => {
  const browser = installFakeBrowser();
  try {
    await assert.rejects(
      sampleCapturedPixel(PNG_2X2_URL, {
        point: { x: 2, y: 0 },
        viewport: { width: 2, height: 2 },
        dpr: 1,
      }),
      /^Error: Cannot determine: the point is outside the captured viewport\.$/,
    );
    await assert.rejects(
      sampleCapturedPixel(PNG_2X2_URL, {
        point: { x: 0, y: 0 },
        viewport: { width: 5, height: 5 },
        dpr: 1,
      }),
      /^Error: Cannot determine: the screenshot is 2×2 device px/,
    );
    await assert.rejects(
      sampleCapturedPixel(PNG_2X2_URL, {
        point: { x: 0, y: 0 },
        viewport: { width: 2, height: 2 },
        dpr: 1,
        visualScale: 1.5,
      }),
      /^Error: Cannot determine: pinch zoom/,
    );
    await assert.rejects(
      sampleCapturedPixel("data:image/png;base64,AAAA", {
        point: { x: 0, y: 0 },
        viewport: { width: 2, height: 2 },
        dpr: 1,
      }),
      /^Error: Cannot decode the screenshot: the image data is not a PNG\.$/,
    );
    assert.deepEqual(browser.calls.draws, [], "rejected points never draw the screenshot");
    assert.deepEqual(browser.calls.reads, [], "rejected points never read frame pixels");
  } finally {
    browser.restore();
  }
});
