import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

import { PngError, encodePng, pngSize, readPng } from "../tools/png.mjs";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data, crcOverride = undefined) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crcOverride ?? crc32(Buffer.concat([header.subarray(4), data])), 0);
  return Buffer.concat([header, data, crc]);
}

function ihdrData({
  width,
  height,
  bitDepth = 8,
  colorType = 6,
  compression = 0,
  filter = 0,
  interlace = 0,
}) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = bitDepth;
  data[9] = colorType;
  data[10] = compression;
  data[11] = filter;
  data[12] = interlace;
  return data;
}

function assemble(...chunks) {
  return Buffer.concat([SIGNATURE, ...chunks]);
}

function buildPng({
  width,
  height,
  bitDepth = 8,
  colorType = 6,
  compression = 0,
  filter = 0,
  interlace = 0,
  raw,
  plte,
  trns,
  beforeIdat = [],
  afterIdat = [],
  idatParts,
}) {
  const chunks = [
    chunk("IHDR", ihdrData({ width, height, bitDepth, colorType, compression, filter, interlace })),
  ];
  for (const item of beforeIdat) chunks.push(chunk(item.type, item.data, item.crc));
  if (plte !== undefined) chunks.push(chunk("PLTE", plte));
  if (trns !== undefined) chunks.push(chunk("tRNS", trns));
  for (const part of idatParts ?? [deflateSync(raw)]) chunks.push(chunk("IDAT", part));
  for (const item of afterIdat) chunks.push(chunk(item.type, item.data, item.crc));
  chunks.push(chunk("IEND", Buffer.alloc(0)));
  return assemble(...chunks);
}

function paeth(left, above, aboveLeft) {
  const estimate = left + above - aboveLeft;
  const da = Math.abs(estimate - left);
  const db = Math.abs(estimate - above);
  const dc = Math.abs(estimate - aboveLeft);
  return da <= db && da <= dc ? left : db <= dc ? above : aboveLeft;
}

function filterRow(filter, row, previous, bytesPerPixel) {
  const output = Buffer.alloc(row.length + 1);
  output[0] = filter;
  for (let x = 0; x < row.length; x += 1) {
    const left = x >= bytesPerPixel ? row[x - bytesPerPixel] : 0;
    const above = previous === null ? 0 : previous[x];
    const aboveLeft = previous !== null && x >= bytesPerPixel ? previous[x - bytesPerPixel] : 0;
    let predicted = 0;
    if (filter === 1) predicted = left;
    else if (filter === 2) predicted = above;
    else if (filter === 3) predicted = (left + above) >> 1;
    else if (filter === 4) predicted = paeth(left, above, aboveLeft);
    output[x + 1] = (row[x] - predicted) & 0xff;
  }
  return output;
}

function filteredRaw(rows, bytesPerPixel, filters) {
  return Buffer.concat(
    rows.map((row, y) =>
      filterRow(filters[y % filters.length], row, y === 0 ? null : rows[y - 1], bytesPerPixel),
    ),
  );
}

function wideRow(samples) {
  const row = Buffer.alloc(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) row.writeUInt16BE(samples[index], index * 2);
  return row;
}

function packSamples(samples, bitDepth) {
  const row = Buffer.alloc(Math.ceil((samples.length * bitDepth) / 8));
  for (let index = 0; index < samples.length; index += 1) {
    const bitOffset = index * bitDepth;
    row[bitOffset >>> 3] |= samples[index] << (8 - bitDepth - (bitOffset & 7));
  }
  return row;
}

function flattenPixels(pixels) {
  const out = Buffer.alloc(pixels.length * 4);
  pixels.forEach((pixel, index) => {
    let rgba;
    if (pixel.length === 1) rgba = [pixel[0], pixel[0], pixel[0], 255];
    else if (pixel.length === 2) rgba = [pixel[0], pixel[0], pixel[0], pixel[1]];
    else if (pixel.length === 3) rgba = [...pixel, 255];
    else rgba = pixel;
    out.set(rgba, index * 4);
  });
  return out;
}

function assertPngError(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PngError, `expected PngError, got ${error?.name}: ${error?.message}`);
    assert.equal(error instanceof RangeError, false);
    assert.match(error.code, /^ERR_PNG/);
    assert.match(error.message, pattern);
    return true;
  });
}

const COMMITTED_PNGS = [
  "icons/icon16.png",
  "icons/icon32.png",
  "icons/icon48.png",
  "icons/icon96.png",
  "icons/icon128.png",
  "store/icon-master-128.png",
  "store/promo/edge-logo-300x300.png",
  "store/promo/small-tile-440x280.png",
  "store/promo/marquee-1400x560.png",
  "store/screenshots/font-1280x800.png",
  "store/screenshots/pixel-1280x800.png",
];

test("decodes every committed PNG fixture with the same API shape", () => {
  for (const relative of COMMITTED_PNGS) {
    const bytes = readFileSync(new URL(`../${relative}`, import.meta.url));
    const size = pngSize(bytes);
    const image = readPng(bytes);
    assert.deepEqual(Object.keys(image).sort(), ["height", "rgba", "width"], relative);
    assert.deepEqual([image.width, image.height], [size.width, size.height], relative);
    assert.ok(size.width > 0 && size.height > 0, relative);
    assert.ok(Buffer.isBuffer(image.rgba), relative);
    assert.equal(image.rgba.length, size.width * size.height * 4, relative);
  }
  const icon = readPng(readFileSync(new URL("../icons/icon96.png", import.meta.url)));
  const offset = (48 * icon.width + 48) * 4;
  assert.deepEqual([...icon.rgba.subarray(offset, offset + 4)], [255, 92, 138, 255]);
});

test("reconstructs all five scanline filters for 8-bit RGB and RGBA", () => {
  const width = 4;
  const height = 5;
  const filters = [0, 1, 2, 3, 4];
  const rgbRows = Array.from({ length: height }, (_, y) =>
    Buffer.from(Array.from({ length: width * 3 }, (_, index) => (index * 53 + y * 97 + 7) & 0xff)),
  );
  const rgbDecoded = readPng(
    buildPng({
      width,
      height,
      bitDepth: 8,
      colorType: 2,
      raw: filteredRaw(rgbRows, 3, filters),
    }),
  );
  const expectedRgb = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = x * 3;
      const target = (y * width + x) * 4;
      expectedRgb[target] = rgbRows[y][source];
      expectedRgb[target + 1] = rgbRows[y][source + 1];
      expectedRgb[target + 2] = rgbRows[y][source + 2];
      expectedRgb[target + 3] = 255;
    }
  }
  assert.deepEqual([rgbDecoded.width, rgbDecoded.height], [width, height]);
  assert.ok(rgbDecoded.rgba.equals(expectedRgb));

  const rgbaRows = Array.from({ length: height }, (_, y) =>
    Buffer.from(Array.from({ length: width * 4 }, (_, index) => (index * 41 + y * 71 + 3) & 0xff)),
  );
  const rgbaDecoded = readPng(
    buildPng({
      width,
      height,
      bitDepth: 8,
      colorType: 6,
      raw: filteredRaw(rgbaRows, 4, filters),
    }),
  );
  assert.ok(rgbaDecoded.rgba.equals(Buffer.concat(rgbaRows)));
});

test("joins multiple IDAT chunks and ignores ancillary chunks", () => {
  const width = 2;
  const height = 2;
  const rows = [Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), Buffer.from([9, 10, 11, 12, 13, 14, 15, 16])];
  const raw = filteredRaw(rows, 4, [1]);
  const compressed = deflateSync(raw);
  const parts = [
    compressed.subarray(0, 4),
    compressed.subarray(4, 9),
    Buffer.alloc(0),
    compressed.subarray(9),
  ];
  const png = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    beforeIdat: [
      { type: "gAMA", data: Buffer.from([0, 0, 0xb1, 0x8f]) },
      { type: "tEXt", data: Buffer.from("Comment\0ignored") },
    ],
    idatParts: parts,
    afterIdat: [{ type: "tEXt", data: Buffer.from("End\0ignored") }],
  });
  assert.ok(readPng(png).rgba.equals(Buffer.concat(rows)));
});

test("decodes 8-bit greyscale and greyscale+alpha", () => {
  const grey = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 8,
      colorType: 0,
      raw: filteredRaw([Buffer.from([0, 17, 128, 255])], 1, [0]),
    }),
  );
  assert.ok(grey.rgba.equals(flattenPixels([[0], [17], [128], [255]])));

  const greyAlpha = readPng(
    buildPng({
      width: 3,
      height: 1,
      bitDepth: 8,
      colorType: 4,
      raw: filteredRaw([Buffer.from([0, 0, 128, 64, 255, 255])], 2, [0]),
    }),
  );
  assert.ok(greyAlpha.rgba.equals(flattenPixels([[0, 0, 0, 0], [128, 128, 128, 64], [255, 255, 255, 255]])));
});

test("decodes 1/2/4/8-bit greyscale and palette images", () => {
  const grey1 = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 1,
      colorType: 0,
      raw: filteredRaw([packSamples([0, 1], 1)], 1, [0]),
    }),
  );
  assert.ok(grey1.rgba.equals(flattenPixels([[0], [255]])));

  const grey2 = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 2,
      colorType: 0,
      raw: filteredRaw([packSamples([0, 1, 2, 3], 2)], 1, [0]),
    }),
  );
  assert.ok(grey2.rgba.equals(flattenPixels([[0], [85], [170], [255]])));

  const grey4 = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 4,
      colorType: 0,
      raw: filteredRaw([packSamples([0, 1, 8, 15], 4)], 1, [0]),
    }),
  );
  assert.ok(grey4.rgba.equals(flattenPixels([[0], [17], [136], [255]])));

  const palette = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
  const palette8 = readPng(
    buildPng({
      width: 3,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      plte: palette.subarray(0, 9),
      trns: Buffer.from([0, 128]),
      raw: filteredRaw([Buffer.from([0, 1, 2])], 1, [0]),
    }),
  );
  assert.ok(
    palette8.rgba.equals(
      flattenPixels([
        [255, 0, 0, 0],
        [0, 255, 0, 128],
        [0, 0, 255, 255],
      ]),
    ),
  );

  const palette4 = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 4,
      colorType: 3,
      plte: palette,
      trns: Buffer.from([255, 0]),
      raw: filteredRaw([packSamples([0, 1, 2, 3], 4)], 1, [0]),
    }),
  );
  assert.ok(
    palette4.rgba.equals(
      flattenPixels([
        [255, 0, 0, 255],
        [0, 255, 0, 0],
        [0, 0, 255, 255],
        [255, 255, 0, 255],
      ]),
    ),
  );
});

test("applies tRNS transparency for 8-bit greyscale and RGB", () => {
  const grey = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 8,
      colorType: 0,
      trns: Buffer.from([0, 1]),
      raw: filteredRaw([Buffer.from([0, 1, 2, 3])], 1, [0]),
    }),
  );
  const expectedGrey = flattenPixels([[0], [1], [2], [3]]);
  expectedGrey[1 * 4 + 3] = 0;
  assert.ok(grey.rgba.equals(expectedGrey));
  assert.equal(grey.rgba[0 * 4 + 3], 255);

  const rgb = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 2,
      trns: Buffer.from([0, 1, 0, 2, 0, 3]),
      raw: filteredRaw([Buffer.from([1, 2, 3, 1, 2, 4])], 3, [0]),
    }),
  );
  assert.ok(
    rgb.rgba.equals(
      flattenPixels([
        [1, 2, 3, 0],
        [1, 2, 4, 255],
      ]),
    ),
  );
});

test("downconverts 16-bit greyscale, RGB, RGBA and greyscale+alpha to 8-bit", () => {
  const grey = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 16,
      colorType: 0,
      raw: filteredRaw([wideRow([0x0000, 0x1234, 0x8080, 0xffff])], 2, [0]),
    }),
  );
  assert.ok(grey.rgba.equals(flattenPixels([[0], [0x12], [0x80], [0xff]])));

  const rgb = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 2,
      raw: filteredRaw([wideRow([0x1234, 0xabcd, 0xff00, 0x0000, 0xffff, 0x8080])], 6, [0]),
    }),
  );
  assert.ok(
    rgb.rgba.equals(
      flattenPixels([
        [0x12, 0xab, 0xff],
        [0x00, 0xff, 0x80],
      ]),
    ),
  );

  const rgba = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 6,
      raw: filteredRaw([wideRow([0x1122, 0x3344, 0x5566, 0x7788, 0xffff, 0x0000, 0x8000, 0x00ff])], 8, [0]),
    }),
  );
  assert.ok(
    rgba.rgba.equals(
      flattenPixels([
        [0x11, 0x33, 0x55, 0x77],
        [0xff, 0x00, 0x80, 0x00],
      ]),
    ),
  );

  const greyAlpha = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 4,
      raw: filteredRaw([wideRow([0x1234, 0xabcd, 0xffff, 0x0000])], 4, [0]),
    }),
  );
  assert.ok(
    greyAlpha.rgba.equals(
      flattenPixels([
        [0x12, 0x12, 0x12, 0xab],
        [0xff, 0xff, 0xff, 0x00],
      ]),
    ),
  );
});

test("compares 16-bit tRNS values before downconverting", () => {
  const image = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 2,
      trns: Buffer.from([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]),
      raw: filteredRaw([wideRow([0x1234, 0x5678, 0x9abc, 0x1234, 0x5678, 0x9abd])], 6, [0]),
    }),
  );
  assert.ok(
    image.rgba.equals(
      flattenPixels([
        [0x12, 0x56, 0x9a, 0],
        [0x12, 0x56, 0x9a, 255],
      ]),
    ),
  );
});

test("encodePng still round-trips and is deterministic", () => {
  const width = 5;
  const height = 3;
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < rgba.length; index += 1) rgba[index] = (index * 37 + 11) & 0xff;
  const encoded = encodePng({ width, height, rgba });
  assert.deepEqual(pngSize(encoded), { width, height });
  assert.ok(readPng(encoded).rgba.equals(rgba));
  assert.ok(encodePng({ width, height, rgba }).equals(encoded));
});

test("pngSize validates signature, IHDR length, CRC and dimensions", () => {
  const valid = buildPng({
    width: 2,
    height: 3,
    bitDepth: 8,
    colorType: 6,
    raw: filteredRaw([Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)], 4, [0]),
  });
  assert.deepEqual(pngSize(valid), { width: 2, height: 3 });

  assertPngError(() => pngSize(Buffer.alloc(0)), /not a PNG/);
  assertPngError(() => pngSize(Buffer.from("not a png, but long enough to read a header from")), /not a PNG/);
  assertPngError(() => pngSize(SIGNATURE), /truncated PNG/);

  const truncatedHeader = valid.subarray(0, 24);
  assertPngError(() => pngSize(truncatedHeader), /truncated PNG/);

  const shortIhdr = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 }).subarray(0, 12)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => pngSize(shortIhdr), /IHDR chunk length/);

  const corruptIhdrCrc = Buffer.from(valid);
  corruptIhdrCrc[32] ^= 0xff;
  assertPngError(() => pngSize(corruptIhdrCrc), /CRC mismatch/);
  assertPngError(() => readPng(corruptIhdrCrc), /CRC mismatch/);

  const noIhdr = assemble(chunk("tEXt", Buffer.from("x")), chunk("IEND", Buffer.alloc(0)));
  assertPngError(() => pngSize(noIhdr), /no IHDR/);

  for (const dimensions of [
    { width: 0, height: 1 },
    { width: 1, height: 0 },
    { width: 0xffffffff, height: 0xffffffff },
    { width: 60000, height: 60000 },
    { width: 1, height: 70000 },
  ]) {
    const header = assemble(
      chunk("IHDR", ihdrData({ ...dimensions, bitDepth: 8, colorType: 6 })),
      chunk("IEND", Buffer.alloc(0)),
    );
    assertPngError(() => pngSize(header), /dimensions|too large/);
  }
});

test("rejects corrupt, truncated, reordered and unknown chunks", () => {
  const width = 2;
  const height = 2;
  const raw = filteredRaw([Buffer.alloc(8, 1), Buffer.alloc(8, 2)], 4, [0]);
  const compressed = deflateSync(raw);
  const valid = buildPng({ width, height, bitDepth: 8, colorType: 6, raw });

  assertPngError(() => readPng(valid.subarray(0, 20)), /truncated PNG/);
  assertPngError(() => readPng(valid.subarray(0, valid.length - 5)), /truncated PNG|no IEND/);
  assertPngError(() => readPng(valid.subarray(0, valid.length - 12)), /no IEND/);
  assertPngError(() => readPng(Buffer.concat([valid, Buffer.from([0])])), /trailing data after IEND/);

  const duplicateIhdr = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(duplicateIhdr), /duplicate IHDR/);

  const unknownCritical = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("ABCD", Buffer.alloc(0)),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(unknownCritical), /unsupported PNG critical chunk: ABCD/);

  const badIdatCrc = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", compressed, 0),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(badIdatCrc), /corrupt PNG chunk IDAT: CRC mismatch/);

  const badIendCrc = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0), 0),
  );
  assertPngError(() => readPng(badIendCrc), /corrupt PNG chunk IEND: CRC mismatch/);

  const corruptAncillary = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    raw,
    beforeIdat: [{ type: "tEXt", data: Buffer.from("x"), crc: 0 }],
  });
  assert.ok(readPng(corruptAncillary).rgba.length === width * height * 4);

  const noIdat = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(noIdat), /no IDAT/);

  const emptyIdat = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", Buffer.alloc(0)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(emptyIdat), /truncated PNG pixel data/);

  const split = compressed.subarray(0, 4);
  const rest = compressed.subarray(4);
  const nonConsecutive = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", split),
    chunk("tEXt", Buffer.from("x")),
    chunk("IDAT", rest),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(nonConsecutive), /IDAT chunks must be consecutive/);

  const plteAfterIdat = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, colorType: 3 })),
    chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
    chunk("PLTE", Buffer.from([0, 0, 0])),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(plteAfterIdat), /PLTE chunk must precede IDAT/);

  const noPlte = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(noPlte), /PLTE chunk must precede IDAT/);

  const trnsAfterIdat = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, colorType: 0 })),
    chunk("IDAT", deflateSync(filteredRaw([Buffer.from([0])], 1, [0]))),
    chunk("tRNS", Buffer.from([0, 0])),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(trnsAfterIdat), /tRNS chunk must precede IDAT/);

  const badChunkType = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 })),
    chunk("ab1d", Buffer.alloc(0)),
    chunk("IDAT", deflateSync(filteredRaw([Buffer.alloc(4)], 4, [0]))),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(badChunkType), /invalid PNG chunk type/);

  const invalidLength = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 })),
    Buffer.from([0xff, 0xff, 0xff, 0xff, 0x74, 0x45, 0x58, 0x74, 0, 0, 0, 0]),
  );
  assertPngError(() => readPng(invalidLength), /invalid PNG chunk length/);
});

test("rejects invalid PLTE/tRNS payloads and out-of-range palette indices", () => {
  const palette = Buffer.from([10, 20, 30, 40, 50, 60]);

  const badPlte = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: Buffer.from([1, 2]),
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(badPlte), /invalid PNG PLTE chunk/);

  const palettedGrey = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 0,
    plte: palette,
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(palettedGrey), /invalid PNG PLTE chunk for color type 0/);

  const badTrnsLength = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 0,
    trns: Buffer.from([0]),
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(badTrnsLength), /invalid PNG tRNS chunk/);

  const trnsOnRgba = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 6,
    trns: Buffer.from([0, 0, 0, 0, 0, 0]),
    raw: filteredRaw([Buffer.alloc(4)], 4, [0]),
  });
  assertPngError(() => readPng(trnsOnRgba), /invalid PNG tRNS chunk for color type 6/);

  const badPaletteIndex = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: palette,
    raw: filteredRaw([Buffer.from([2])], 1, [0]),
  });
  assertPngError(() => readPng(badPaletteIndex), /palette index out of range/);
});

test("guards zlib inflate against extra data and oversized output", () => {
  const width = 1;
  const height = 1;
  const raw = filteredRaw([Buffer.alloc(4)], 4, [0]);
  const compressed = deflateSync(raw);

  const extraScanline = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.concat([raw, filteredRaw([Buffer.alloc(4)], 4, [0])]))],
  });
  assertPngError(() => readPng(extraScanline), /extra PNG pixel data/);

  const zipBomb = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.alloc(2_000_000))],
  });
  assertPngError(() => readPng(zipBomb), /extra PNG pixel data/);

  const trailingJunk = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [Buffer.concat([compressed, Buffer.from("junk")])],
  });
  assertPngError(() => readPng(trailingJunk), /extra data in PNG IDAT stream/);

  const concatenatedStreams = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [Buffer.concat([compressed, compressed])],
  });
  assertPngError(() => readPng(concatenatedStreams), /extra data in PNG IDAT stream/);

  const corruptZlib = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [Buffer.from([0x78, 0x9c, 0xff, 0xff])],
  });
  assertPngError(() => readPng(corruptZlib), /corrupt PNG compressed data/);

  const truncatedZlib = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [compressed.subarray(0, 3)],
  });
  assertPngError(() => readPng(truncatedZlib), /truncated PNG pixel data|corrupt PNG compressed data/);

  const badFilter = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.from([5, 0, 0, 0, 0]))],
  });
  assertPngError(() => readPng(badFilter), /unsupported PNG filter type: 5/);
});

test("reports unsupported PNG formats with clean errors", () => {
  const base = (overrides) =>
    assemble(
      chunk("IHDR", ihdrData({ width: 1, height: 1, ...overrides })),
      chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
      chunk("IEND", Buffer.alloc(0)),
    );

  assertPngError(() => readPng(base({ bitDepth: 3, colorType: 0 })), /unsupported PNG bit depth: 3/);
  assertPngError(() => readPng(base({ bitDepth: 8, colorType: 5 })), /unsupported PNG color type: 5/);
  assertPngError(() => readPng(base({ bitDepth: 4, colorType: 2 })), /unsupported PNG bit depth: 4/);
  assertPngError(() => readPng(base({ bitDepth: 8, colorType: 6, interlace: 1 })), /interlaced PNGs are not supported/);
  assertPngError(() => readPng(base({ compression: 1 })), /unsupported PNG compression method: 1/);
  assertPngError(() => readPng(base({ filter: 1 })), /unsupported PNG filter method: 1/);
  assertPngError(() => readPng(base({ interlace: 2 })), /invalid PNG interlace method: 2/);
});
