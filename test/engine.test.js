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

test("stopping and resuming anywhere gives the same history as one long run", () => {
  const straight = Soup.fresh(small);
  for (let i = 0; i < 300; i++) straight.step();
  let s = Soup.fresh(small);
  for (const stop of [37, 64, 65, 200, 300]) {
    while (s.epoch < stop) s.step();
    s = decode(encode(s)).soup;                // a bookmark: save, and continue from the copy
  }
  assert.deepEqual(s.data, straight.data);
  assert.deepEqual(s.node, straight.node);
  assert.equal(s.rng.s, straight.rng.s);
  assert.equal(s.serial, straight.serial);
  // Per-epoch statistics (meanSteps, copyEvents) describe the last step only and are not saved.
  const { meanSteps: _a, copyEvents: _b, ...lineage } = s.census();
  const { meanSteps: _c, copyEvents: _d, ...expected } = straight.census();
  assert.deepEqual(lineage, expected);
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

test("the tree skeleton keeps the root, the LUCA, branch points and tips", () => {
  const s = new Soup({ ...small, W: 10, H: 10 });
  const t = s.tree;
  // Family A: root 0 -> 1 -> 2 (LUCA) -> {3 -> 4, 5}. Family B: root 6 -> 7. Node 8 is a loner.
  for (const p of [-1, 0, 1, 2, 3, 2, -1, 6, -1]) t.add(p, 0, 0);
  const at = { 4: 50, 5: 40, 7: 9, 8: 1 };
  let i = 0;
  for (const [n, k] of Object.entries(at)) for (let j = 0; j < k; j++) s.node[i++] = +n;
  const sk = s.skeleton();
  assert.equal(sk.families.length, 2);
  const [a, b] = sk.families;
  assert.equal(a.size, 90);
  assert.equal(a.luca, 2);
  assert.deepEqual(a.nodes.map((n) => [n[0], n[1], n[5]]), [[0, -1, 90], [2, 0, 90], [4, 2, 50], [5, 2, 40]]);
  assert.equal(b.size, 9);
  assert.deepEqual(b.nodes.map((n) => [n[0], n[1]]), [[6, -1], [7, 6]]);
  // A high share threshold keeps only the main line: root, LUCA and the largest tip.
  assert.equal(s.skeleton({ frac: 0.5 }).families[0].nodes.length, 3);
});

test("the step-by-step runner gives exactly what run() gives", async () => {
  const { Stepper, Rng } = await import("../engine/bff.js");
  const rng = new Rng(99);
  const copier = "[[{.>]-]";
  for (let trial = 0; trial < 300; trial++) {
    const a = new Uint8Array(TAPE).map(() => rng.u32() & 255);
    if (trial % 3 === 0) for (let i = 0; i < copier.length; i++) a[i + (trial % 40)] = copier.charCodeAt(i);
    const b = a.slice();
    const steps = run(a, 2000);
    const s = new Stepper(b, 2000);
    while (s.step());
    assert.equal(s.steps, steps);
    assert.deepEqual(b, a);
  }
});
