import { test } from "node:test";
import assert from "node:assert/strict";
import { Soup } from "../engine/bff.js";
import { encode } from "../engine/checkpoint.js";
import { attachParallel } from "../engine/parallel.js";

test("running pairs on several threads gives exactly the same soup", async () => {
  // Low copy threshold so lineage events happen in a short run.
  const params = { W: 24, H: 16, seed: 42, mutationRate: 0.00024, maxSteps: 8192, radius: 2, copyThreshold: 1 };
  const a = Soup.fresh(params), b = Soup.fresh(params);
  const par = attachParallel(b, 3);
  try {
    for (let i = 0; i < 200; i++) { a.step(); b.step(); }
  } finally { await par.close(); }
  assert.ok(a.serial > 0);
  assert.deepEqual(Buffer.from(b.data), Buffer.from(a.data));
  assert.deepEqual(b.node, a.node);
  assert.deepEqual(b.act, a.act);
  assert.equal(b.rng.s, a.rng.s);
  assert.equal(b.serial, a.serial);
  assert.deepEqual(b.census(), a.census());
  assert.deepEqual(encode(b), encode(a));
});
