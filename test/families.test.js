import { test } from "node:test";
import assert from "node:assert/strict";
import { Soup, Tree, PROG } from "../engine/bff.js";
import { rootOrigins, familyCensus } from "../engine/families.js";

const W = 240, H = 135, N = W * H;
const hueOf = (i) => ((((i * 137.508) % 360) % 360) + 360) % 360;

// Pairs of original cells that share a stored (float32) hue in the real grid size.
function sharedHues() {
  const seen = new Map(), pairs = [], f = new Float32Array(1);
  for (let i = 0; i < N; i++) { f[0] = hueOf(i); const k = f[0]; if (seen.has(k)) pairs.push([seen.get(k), i]); else seen.set(k, i); }
  return pairs;
}

test("on a fresh real-size soup, every root maps back to its own cell", () => {
  const soup = Soup.fresh({ W, H, seed: 1, mutationRate: 0, maxSteps: 8192, radius: 2, copyThreshold: 48 });
  const o = rootOrigins(soup.tree, N);
  assert.equal(o.size, N);
  for (const [node, cell] of o) assert.equal(cell, node);
});

test("roots that share a hue are told apart by their neighbours, even when one of the pair is gone", () => {
  const pairs = sharedHues();
  assert.ok(pairs.length > 0, "the real grid has shared hues");
  const [i, j] = pairs.find(([a, b]) => a > 0 && b + 1 < N);
  // Shared hues come in pairs a fixed distance apart, so a root of an unshared hue between them
  // (cell 5000 here) is enough to place both; in the real soup there are thousands.
  for (const keep of [[i - 1, i, i + 1, 5000], [5000, j - 1, j, j + 1], [i, 5000, j]]) {
    const t = new Tree();
    for (const c of keep) t.add(-1, 0, hueOf(c));
    assert.deepEqual([...rootOrigins(t, N).values()], keep);
  }
});

test("a root that cannot be placed is reported as -1, not guessed", () => {
  const [i, j] = sharedHues()[0];
  const t = new Tree();
  t.add(-1, 0, hueOf(i));            // alone: could be i or j
  assert.deepEqual([...rootOrigins(t, N).values()], [-1]);
  assert.ok(j > i);
});

// The hand-written copier from origin.test.js, planted on an empty 32x32 soup.
const COPIER = (() => {
  const p = new Uint8Array(PROG).fill(1);
  [..."[\x01>[},]+}<[.>}].]"].forEach((c, k) => { p[k] = c.charCodeAt(0); });
  p[63] = 0;
  return p;
})();

test("a planted copier's family is named after the cell it started in, across compactions", () => {
  const cell = 5 * 32 + 9;
  const s = Soup.fresh({ W: 32, H: 32, seed: 7, mutationRate: 0, maxSteps: 8192, radius: 2, copyThreshold: 48 });
  s.data.fill(0);
  s.data.set(COPIER, cell * PROG);
  while (s.epoch < 200) s.step();
  const f = familyCensus(s);
  assert.equal(f.top[0][0], cell);
  assert.ok(f.top[0][1] > 50);
  assert.equal(f.families, s.census().families);
  assert.equal(f.copies, Math.round(s.census().copiedShare * s.N));
});

test("taking a family census never changes the world", () => {
  const params = { W: 24, H: 16, seed: 42, mutationRate: 0.00024, maxSteps: 8192, radius: 2, copyThreshold: 48 };
  const a = Soup.fresh(params), b = Soup.fresh(params);
  for (let e = 0; e < 300; e++) { a.step(); b.step(); if (e % 7 === 0) familyCensus(b); }
  assert.deepEqual(a.data, b.data);
  assert.deepEqual(a.node, b.node);
});
