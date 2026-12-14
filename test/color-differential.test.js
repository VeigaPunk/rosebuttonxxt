import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { formatAll, fromRgba8, parseColor, registry } from "../src/color/index.js";

const fixture = JSON.parse(await readFile(new URL("./fixtures/color/differential.json", import.meta.url), "utf8"));
const decode = (value) => value === "NaN" ? NaN : value === "Infinity" ? Infinity : value === "-Infinity" ? -Infinity : value;

test("TypeScript oracle: every row of every color is reproduced exactly", () => {
  assert.ok(fixture.cases.length >= 500, "the differential corpus contains at least 500 colors");
  assert.equal(fixture.colorCount, fixture.cases.length);
  assert.deepEqual(
    registry.map(({ id, label, family, familyId }) => ({ id, label, family, familyId })),
    fixture.registry,
    "notation ids, labels, families and order stay identical",
  );

  let comparedRows = 0;
  for (const item of fixture.cases) {
    const parsed = parseColor(item.parseText);
    assert.deepEqual(parsed, item.parsed, `${item.id}: parseColor result`);
    assert.ok(parsed.ok, `${item.id}: corpus color parses`);

    const color = item.input.kind === "rgba8"
      ? fromRgba8(...item.input.args.map(decode))
      : parsed.color;
    assert.deepEqual(color, item.color, `${item.id}: Color value`);

    const rows = formatAll(color);
    assert.equal(rows.length, item.rows.length, `${item.id}: row count`);
    for (let index = 0; index < item.rows.length; index++) {
      assert.deepEqual(rows[index], item.rows[index], `${item.id}: ${item.rows[index].id}`);
      comparedRows++;
    }
  }

  assert.equal(comparedRows, fixture.rowCount);
  assert.equal(comparedRows, fixture.colorCount * fixture.registry.length);
});

test("TypeScript oracle: parse failures and the 1,024-character cap match", () => {
  for (const { text, result } of fixture.parseFailures) {
    assert.deepEqual(parseColor(text), result);
  }
});
