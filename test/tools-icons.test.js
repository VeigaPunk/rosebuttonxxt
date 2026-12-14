import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { encodePng, pngSize, readPng } from "../tools/png.mjs";

// The rosebutton mark: a rose disc on a near-black rounded square.
const INK = [11, 12, 15, 255]; // #0b0c0f
const ROSE = [255, 92, 138, 255]; // #ff5c8a
const CLEAR_ALPHA = 0;

function load(relative) {
  const bytes = readFileSync(new URL(`../${relative}`, import.meta.url));
  return { bytes, ...readPng(bytes) };
}

function pixel(image, x, y) {
  const offset = (y * image.width + x) * 4;
  return [...image.rgba.subarray(offset, offset + 4)];
}

/** Bounding box of every pixel that is not fully transparent. */
function inkBox(image) {
  const box = { left: image.width, top: image.height, right: -1, bottom: -1 };
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.rgba[(y * image.width + x) * 4 + 3] === CLEAR_ALPHA) continue;
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x);
      box.bottom = Math.max(box.bottom, y);
    }
  }
  return box;
}

for (const size of [16, 32, 48, 96]) {
  test(`icons/icon${size}.png is the full-bleed mark at ${size} px`, () => {
    const image = load(`icons/icon${size}.png`);
    assert.deepEqual([image.width, image.height], [size, size]);
    assert.deepEqual(inkBox(image), { left: 0, top: 0, right: size - 1, bottom: size - 1 });
    const middle = size / 2;
    for (const [x, y] of [[middle, 0], [middle, size - 1], [0, middle], [size - 1, middle]]) {
      assert.deepEqual(pixel(image, x, y), INK, `edge pixel ${x},${y}`);
    }
    assert.deepEqual(pixel(image, middle, middle), ROSE);
    // The square is rounded, so the four corner pixels stay transparent.
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
      assert.equal(pixel(image, x, y)[3], CLEAR_ALPHA, `corner ${x},${y}`);
    }
  });
}

test("icons/icon128.png holds 96 px of artwork inside 16 px of transparent padding", () => {
  const image = load("icons/icon128.png");
  assert.deepEqual([image.width, image.height], [128, 128]);
  assert.deepEqual(inkBox(image), { left: 16, top: 16, right: 111, bottom: 111 });
  assert.deepEqual(pixel(image, 64, 16), INK);
  assert.deepEqual(pixel(image, 64, 111), INK);
  assert.deepEqual(pixel(image, 64, 64), ROSE);
});

test("store/icon-master-128.png is the packaged store icon, byte for byte", () => {
  assert.ok(load("store/icon-master-128.png").bytes.equals(load("icons/icon128.png").bytes));
});

test("the Edge logo is 300×300 with the mark centred", () => {
  const image = load("store/promo/edge-logo-300x300.png");
  assert.deepEqual([image.width, image.height], [300, 300]);
  const box = inkBox(image);
  assert.equal(box.right - box.left, box.bottom - box.top, "the artwork is square");
  assert.equal(box.left, 299 - box.right, "equal padding left and right");
  assert.equal(box.top, 299 - box.bottom, "equal padding top and bottom");
  assert.ok(box.left > 0 && box.right - box.left + 1 >= 128, JSON.stringify(box));
  assert.deepEqual(pixel(image, 150, 150), ROSE);
});

test("readPng reconstructs every scanline filter", () => {
  // The committed icons use the Sub, Up, Average and Paeth filters; a decoder
  // that predicts from the wrong neighbour turns the rose disc blue.
  const filters = new Set();
  const image = readFileSync(new URL("../icons/icon96.png", import.meta.url));
  let offset = 8;
  const data = [];
  while (offset < image.length) {
    const length = image.readUInt32BE(offset);
    if (image.toString("ascii", offset + 4, offset + 8) === "IDAT") data.push(image.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflate(Buffer.concat(data));
  for (let y = 0; y < 96; y += 1) filters.add(raw[y * (96 * 4 + 1)]);
  assert.ok(filters.has(4), `the fixture must exercise the Paeth filter (has ${[...filters]})`);
  assert.deepEqual(pixel(load("icons/icon96.png"), 48, 48), ROSE);
});

test("encodePng and readPng round-trip RGBA pixels", () => {
  const width = 5;
  const height = 3;
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < rgba.length; index += 1) rgba[index] = (index * 37 + 11) & 0xff;
  const encoded = encodePng({ width, height, rgba });
  assert.deepEqual(pngSize(encoded), { width, height });
  assert.ok(readPng(encoded).rgba.equals(rgba));
  assert.ok(encodePng({ width, height, rgba }).equals(encoded), "encoding is deterministic");
  assert.throws(() => pngSize(Buffer.from("not a png, but long enough to read a header from")), /not a PNG/);
});

function inflate(buffer) {
  return zlib.inflateSync(buffer);
}

import zlib from "node:zlib";
