import { test } from "node:test";
import assert from "node:assert/strict";
import { Soup } from "../engine/bff.js";
import { emptyLineage, addRow, truncate, BRANCH } from "../engine/lineage.js";

const params = { W: 240, H: 135, seed: 7, mutationRate: 0, maxSteps: 8192, radius: 2, copyThreshold: 48 };

// One family (from cell 0) of 4,000 programs that split into two lines of 2,000 each.
function splitSoup(epoch) {
  const soup = Soup.fresh(params);
  const t = soup.tree, a = t.add(0, 100, 10), b = t.add(0, 200, 11);
  for (let i = 0; i < 4000; i++) soup.node[i] = i < 2000 ? a : b;
  soup.epoch = epoch;
  return { soup, a, b };
}

test("a family that splits into two big lines gets two branches", () => {
  const lin = emptyLineage();
  const { soup } = splitSoup(7200);
  const row = addRow(lin, soup);
  assert.equal(row.e, 7200);
  assert.equal(row.s.F0, 4000);
  const branches = Object.keys(row.s).filter((k) => !k.startsWith("F"));
  assert.equal(branches.length, 2);
  for (const k of branches) {
    assert.equal(row.s[k], 2000);
    assert.equal(lin.nodes[k].parent, "F0");
    assert.equal(lin.nodes[k].fam, 0);
    assert.equal(lin.nodes[k].seen, 7200);
  }
  // Single original programs are not families worth drawing.
  assert.equal(Object.keys(row.s).filter((k) => k.startsWith("F")).length, 1);
  assert.ok(2000 >= BRANCH);
});

test("a known branch keeps its key across checkpoints, and truncating drops later rows", () => {
  const lin = emptyLineage();
  addRow(lin, splitSoup(7200).soup);
  const keys = Object.keys(lin.rows[0].s).sort();
  addRow(lin, splitSoup(14400).soup);
  assert.deepEqual(Object.keys(lin.rows[1].s).sort(), keys);
  truncate(lin, 7200);
  assert.equal(lin.rows.length, 1);
  assert.equal(Object.keys(lin.nodes).length, keys.length);
});
