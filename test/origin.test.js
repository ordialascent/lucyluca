import { test } from "node:test";
import assert from "node:assert/strict";
import { Soup, PROG } from "../engine/bff.js";
import { OriginTracer, toHex, toCode } from "../engine/origin.js";

// A hand-written copier, used only in these tests (the real soup is never seeded with anything).
// When it runs first on a tape it copies its 64 bytes over its partner; when second, it does nothing.
//   [  enter once     >[},]+  find the end marker, h1 -> 64     <[.>}].  copy bytes 0..63     ]
const COPIER = (() => {
  const p = new Uint8Array(PROG).fill(1);
  [..."[\x01>[},]+}<[.>}].]"].forEach((c, i) => { p[i] = c.charCodeAt(0); });
  p[63] = 0;
  return p;
})();

// A small test soup of empty programs (all zero bytes, no mutation) with the copier at one cell.
function plantedSoup(cell, params = {}) {
  const s = Soup.fresh({ W: 32, H: 32, seed: 7, mutationRate: 0, maxSteps: 8192, radius: 2, copyThreshold: 48, ...params });
  s.data.fill(0);
  s.data.set(COPIER, cell * PROG);
  return s;
}

test("the planted copier spreads, and the tracer finds where it started", () => {
  const cell = 5 * 32 + 9;
  const soup = plantedSoup(cell);
  const tracer = new OriginTracer(soup);
  while (soup.epoch < 200) soup.step();       // crosses several tree compactions
  const f = tracer.largestFamily();
  assert.ok(f.size > 50, `family should have spread, has ${f.size}`);
  assert.equal(f.luca.isOriginal, true);
  assert.equal(f.luca.kind, "original");
  assert.deepEqual([f.luca.cell, f.luca.x, f.luca.y], [cell, 9, 5]);
  assert.equal(f.luca.hex, toHex(COPIER));
  assert.ok(f.firstCopy.known);
  assert.equal(f.firstCopy.from.cell, cell);  // the first surviving copy was made by the founder itself
  assert.equal(f.firstCopy.hex, toHex(COPIER));
  assert.ok(Math.abs(f.firstCopy.x - 9) <= 2 && Math.abs(f.firstCopy.y - 5) <= 2);
});

test("when the founder is gone, the LUCA is a copy and its copy event is reported", () => {
  const cell = 20 * 32 + 3;
  const soup = plantedSoup(cell);
  const tracer = new OriginTracer(soup);
  let first = null;
  soup.onCopy = ((inner) => (c, from, node) => { inner(c, from, node); if (!first) first = { c, from, epoch: soup.epoch }; })(soup.onCopy);
  while (!first) soup.step();
  // Test-only intervention: wipe the founder right after its first copy, so the copy becomes the LUCA.
  soup.data.fill(0, cell * PROG, (cell + 1) * PROG);
  soup.node[cell] = soup.tree.add(-1, soup.epoch, 0);
  while (soup.epoch < 150) soup.step();
  const f = tracer.largestFamily();
  assert.equal(f.luca.isOriginal, false);
  assert.equal(f.luca.kind, "copy");
  assert.equal(f.luca.epoch, first.epoch);
  assert.equal(f.luca.cell, first.c);
  assert.equal(f.luca.from.cell, cell);
  assert.equal(f.luca.hex, toHex(COPIER));
});

test("tracing never changes the simulation", () => {
  const params = { W: 24, H: 16, seed: 42, mutationRate: 0.00024, maxSteps: 8192, radius: 2, copyThreshold: 48 };
  const a = Soup.fresh(params), b = Soup.fresh(params);
  new OriginTracer(b);
  for (let i = 0; i < 130; i++) { a.step(); b.step(); }
  assert.deepEqual(b.data, a.data);
  assert.deepEqual(b.node, a.node);
  assert.equal(b.tree.size, a.tree.size);
  assert.deepEqual(b.tree.parent.subarray(0, a.tree.size), a.tree.parent.subarray(0, a.tree.size));
  assert.equal(b.rng.s, a.rng.s);
});

test("no family means no origin", () => {
  const s = Soup.fresh({ W: 8, H: 8, seed: 1, mutationRate: 0, maxSteps: 64, radius: 1, copyThreshold: 48 });
  s.data.fill(0);
  const tracer = new OriginTracer(s);
  s.step();
  assert.equal(tracer.largestFamily(), null);
});

test("BFF code is shown with no-ops as dots", () => {
  assert.equal(toCode(Uint8Array.from([91, 1, 62, 0, 46])), "[·>·.");
});
