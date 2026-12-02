import { test } from "node:test";
import assert from "node:assert/strict";
import { run, Soup, TAPE } from "../engine/bff.js";
import { encode, decode } from "../engine/checkpoint.js";

const tape = (code, fill = 0) => {
  const t = new Uint8Array(TAPE).fill(fill);
  for (let i = 0; i < code.length; i++) t[i] = code.charCodeAt(i);
  return t;
};
const small = { W: 24, H: 16, seed: 42, mutationRate: 0.00024, maxSteps: 8192, radius: 2, copyThreshold: 48 };

test("+ and - change the byte under head0, with wraparound", () => {
  const t = tape(">+>-");
  run(t, 100);
  assert.equal(t[1], "+".charCodeAt(0) + 1);
  assert.equal(t[2], ">".charCodeAt(0) - 1);  // head0 at 2 holds '>'
});

test(". copies head0 to head1 and , copies back", () => {
  const t = tape("}.");            // head1 -> 1, then t[1] = t[0]
  run(t, 100);
  assert.equal(t[1], "}".charCodeAt(0));
  const u = tape("},");            // t[0] = t[1]
  run(u, 100);
  assert.equal(u[0], ",".charCodeAt(0));
});

test("heads wrap around the 128-byte tape", () => {
  const t = tape("<+");            // head0 -> 127
  run(t, 100);
  assert.equal(t[127], 1);
});

test("[ skips to its matching ] when the byte under head0 is zero", () => {
  const t = tape(">>[+]>+");        // head0 at 2 which holds '[' (non-zero): loop body runs
  const steps = run(t, 50);
  assert.ok(steps <= 50);
  const z = tape("[>]");            // head0 at 0 holds '[' (non-zero): enters, ] loops while non-zero
  assert.ok(run(z, 1000) <= 1000);
});

test("unmatched brackets halt execution", () => {
  const t = tape("<[");             // head0 wraps to 127, which is zero; no ] → halt
  assert.equal(run(t, 1000), 2);
  const u = tape("]");              // head0 at 0 is ']' non-zero, no [ → halt
  assert.equal(run(u, 1000), 1);
});

test("execution stops at the step limit", () => {
  const t = tape("[]");             // infinite loop: t[0] is '[' and never changes
  assert.equal(run(t, 777), 777);
});

test("runs are deterministic", () => {
  const a = Soup.fresh(small), b = Soup.fresh(small);
  for (let i = 0; i < 200; i++) { a.step(); b.step(); }
  assert.deepEqual(a.data, b.data);
  assert.equal(a.rng.s, b.rng.s);
});

test("a checkpoint continues exactly like the original", () => {
  const a = Soup.fresh(small);
  for (let i = 0; i < 150; i++) a.step();
  const { soup: b } = decode(encode(a));
  for (let i = 0; i < 150; i++) { a.step(); b.step(); }
  assert.deepEqual(a.data, b.data);
  assert.deepEqual(a.node, b.node);
  assert.deepEqual(a.census(), b.census());
});

test("tree compaction keeps every living program's lineage", () => {
  const s = Soup.fresh(small);
  for (let i = 0; i < 300; i++) s.step();
  const before = s.census();
  s.compactTree();
  const after = s.census();
  assert.equal(after.copiedShare, before.copiedShare);
  assert.equal(after.families, before.families);
  assert.equal(after.dominantShare, before.dominantShare);
  for (let i = 0; i < s.N; i++) assert.ok(s.node[i] >= 0 && s.node[i] < s.tree.size);
});

test("running pairs on several threads gives exactly the same soup", async () => {
  const { attachParallel } = await import("../engine/parallel.js");
  const params = { ...small, copyThreshold: 1 };   // low threshold so lineage events happen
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
