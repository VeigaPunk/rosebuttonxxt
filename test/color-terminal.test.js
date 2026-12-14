import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatAll, fromRgba8, parseColor } from "../src/color/index.js";
import { row } from "./color-helpers.test.js";

/**
 * xterm's default palette (the 16 system colors, the 6×6×6 cube, 24 greys), as terminal.ts
 * builds it. Only the palette data is repeated here: nearest-index behaviour is observed
 * through the public formatAll/parseColor round trip below, not through an internal import.
 */
const SYSTEM = [
  [0, 0, 0], [205, 0, 0], [0, 205, 0], [205, 205, 0], [0, 0, 238], [205, 0, 205], [0, 205, 205], [229, 229, 229],
  [127, 127, 127], [255, 0, 0], [0, 255, 0], [255, 255, 0], [92, 92, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];
const CUBE = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];

function xterm256(index) {
  if (index < 16) return SYSTEM[index];
  if (index >= 232) {
    const grey = 8 + 10 * (index - 232);
    return [grey, grey, grey];
  }
  const n = index - 16;
  return [CUBE[Math.floor(n / 36)], CUBE[Math.floor(n / 6) % 6], CUBE[n % 6]];
}

describe("rebeccapurple through group 4 (terminal and editor)", () => {
  // Chromium cannot express these; derived by hand from 102 51 153.
  // Nearest xterm-256 by tmux colour_find_rgb: cube levels 102→1 (0x5f), 51→1 (0x5f),
  // 153→(153−35)/40 = 2 (0x87), index 16 + 36 + 6 + 2 = 60, distance² 7² + 44² + 18² = 2309;
  // grey: average 102 → index 9 → 98, distance² 4² + 47² + 55² = 5250, so the cube wins.
  for (const [id, expected] of [
    ["ansi-truecolor", String.raw`\x1b[38;2;102;51;153m`],
    ["xterm-256", "60"],
    ["tmux-colour", "colour60"],
    ["tmux-rgb", "fg=#663399"],
    ["nvim-guifg", "guifg=#663399"],
    ["nvim-set-hl", 'vim.api.nvim_set_hl(0, "Color", { fg = "#663399" })'],
  ]) {
    it(`${id} is ${expected}`, () => {
      assert.equal(row("#663399", id), expected);
    });
  }

  for (const [input, notation] of [
    [String.raw`\x1b[38;2;102;51;153m`, "ansi-truecolor"],
    [String.raw`\e[48;2;102;51;153m`, "ansi-truecolor"],
    ["\u001b[38;2;102;51;153m", "ansi-truecolor"],
    ["38;2;102;51;153", "ansi-truecolor"],
    ["fg=#663399", "tmux-rgb"],
    ["guifg=#663399", "nvim-guifg"],
    ["hi Normal guibg=#663399", "nvim-guifg"],
    ['vim.api.nvim_set_hl(0, "Color", { fg = "#663399" })', "nvim-set-hl"],
    ["nvim_set_hl(0, 'Title', { bold = true, fg = '#663399' })", "nvim-set-hl"],
  ]) {
    it(`parses ${input} as ${notation} back to #663399`, () => {
      const result = parseColor(input);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.notation, notation);
      assert.equal(row(input, "hex6"), "#663399");
    });
  }

  it("parses tmux colour<n> as xterm's default palette", () => {
    // Index 60 = cube (1, 1, 2) = 0x5f 0x5f 0x87; 244 = grey 8 + 10·12 = 128; 9 = bright red.
    assert.equal(row("colour60", "hex6"), "#5f5f87");
    assert.equal(row("color244", "hex6"), "#808080");
    assert.equal(row("colour9", "hex6"), "#ff0000");
    assert.equal(parseColor("colour256").ok, false);
  });

  it("maps every cube and grey index back to itself", () => {
    for (let index = 16; index < 256; index++) {
      const [r, g, b] = xterm256(index);
      const text = formatAll(fromRgba8(r, g, b)).find((entry) => entry.id === "tmux-colour")?.text;
      assert.equal(text, `colour${index}`, `index ${index} (${r}, ${g}, ${b})`);
    }
  });

  it("rejects truecolor channels above 255", () => {
    assert.equal(parseColor(String.raw`\e[38;2;256;0;0m`).ok, false);
  });
});
