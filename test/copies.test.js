import { test } from "node:test";
import assert from "node:assert/strict";
import { interactPair, run, runTraced, PROG, TAPE } from "../engine/bff.js";

const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed >>> 24; };
const randomProgram = () => Uint8Array.from({ length: PROG }, rnd);

// Runs `prog` first against `other`; returns whether the neighbour counts as copied, and its bytes.
function meet(prog, other) {
  const data = new Uint8Array(2 * PROG); data.set(prog, 0); data.set(other, PROG);
  const r = interactPair(data, 0, 1, 8192, 48, new Uint8Array(TAPE), new Uint8Array(TAPE));
  return { copied: (r & 2) === 2, neighbour: data.subarray(PROG) };
}
const program = (code, last = 1) => {
  const p = new Uint8Array(PROG).fill(1);
  for (let i = 0; i < code.length; i++) p[i] = code.charCodeAt(i);
  p[PROG - 1] = last;
  return p;
};

test("tracing never changes what a run does", () => {
  for (let k = 0; k < 2000; k++) {
    const t = Uint8Array.from({ length: TAPE }, rnd), u = t.slice();
    assert.equal(runTraced(t, 8192, new Uint8Array(TAPE).fill(1, PROG)), run(u, 8192));
    assert.deepEqual(t, u);
  }
});

test("a copy written forwards counts", () => {
  // < [ } - ] counts head 1 forward to the neighbour's first byte (using the neighbour's last byte, 64,
  // as the counter), > brings head 0 home, then [ . > } ] copies byte by byte until the 0 at the end.
  const prog = program("<[}-]>[.>}]", 0), nb = randomProgram(); nb[PROG - 1] = 64;
  const { copied, neighbour } = meet(prog, nb);
  assert.deepEqual(neighbour.subarray(0, PROG - 1), prog.subarray(0, PROG - 1));
  assert.ok(copied);
});

test("a copy written back to front counts", () => {
  // { puts head 1 on the tape's last byte; the loop walks head 0 forward and head 1 backward.
  const prog = program("{[.>{]");
  const { copied, neighbour } = meet(prog, randomProgram());
  assert.ok(neighbour.every((b, i) => b === prog[PROG - 1 - i]));
  assert.ok(copied);
});

test("a mirror copy one byte out of line counts", () => {
  const prog = program("{{[.>{]");
  const { copied, neighbour } = meet(prog, randomProgram());
  assert.ok(neighbour.subarray(0, PROG - 1).every((b, i) => b === prog[PROG - 2 - i]));
  assert.ok(copied);
});

test("Mira and Tamsin, the world's two commonest strains, are seen copying", () => {
  const mira = hex("f6f6f686fff9c62081d42429433af80d8a3d5b9e4b5a713c532c7d27aece871c5dca0713f563077d962c3cdc5eea75eb5be69dcfe34fef0a816868541b2f2fda");
  const tamsin = hex("26000000fa00fb1665b8a2da50854a5ba5632a6363db4344e11cf59eaeb7a58935a2442c3c7de365d95dd27d3c482cdaf35bb25cd78196499e87fa400e000000");
  for (const [name, prog, least] of [["Mira", mira, 195], ["Tamsin", tamsin, 160]]) {
    let n = 0;
    for (let k = 0; k < 200; k++) if (meet(prog, randomProgram()).copied) n++;
    assert.ok(n >= least, `${name}: ${n} of 200 counted`);
  }
});

test("a neighbour that only looks alike by chance is not a copy", () => {
  // The program writes its own bytes nowhere: the neighbour already equals it, but nothing was copied.
  const prog = program("+-+-");
  assert.equal(meet(prog, prog.slice()).copied, false);
});
