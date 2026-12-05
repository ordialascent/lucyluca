import { test } from "node:test";
import assert from "node:assert/strict";
import { interactPair, PROG } from "../engine/bff.js";

// A program that writes its own mirror image over its neighbour: the mirror copy counts as a copy.
// Code: head1 moves to the neighbour's last byte ({), then a loop copies head0 -> head1 walking
// head0 forward and head1 backward; [ ] use the copied bytes as the loop condition.
test("a copy written back to front counts as a copy", () => {
  const prog = new Uint8Array(PROG).fill(1);
  const code = "{[.>{]"; // { moves head 1 to the last byte of the tape; the loop copies forward into it backward
  for (let i = 0; i < code.length; i++) prog[i] = code.charCodeAt(i);
  const data = new Uint8Array(2 * PROG); data.set(prog, 0);
  for (let i = PROG; i < 2 * PROG; i++) data[i] = (i * 37 + 11) & 255 || 7;
  const tape = new Uint8Array(2 * PROG), before = new Uint8Array(2 * PROG);
  const r = interactPair(data, 0, 1, 8192, 48, tape, before);
  const mirrored = data.subarray(PROG).every((b, i) => b === prog[PROG - 1 - i]);
  assert.ok(mirrored, "the neighbour is the program's mirror image");
  assert.equal(r & 2, 2, "the neighbour counts as copied from the program");
});

// Copies that land one byte out of line, forwards or back to front, count as copies too.
for (const [name, code, check] of [
  ["a mirror copy shifted by one", "{{[.>{]", (prog, nb) => nb.subarray(0, PROG - 1).every((b, i) => b === prog[PROG - 2 - i])],
  ["a forward copy shifted by one", "}[.>}]", (prog, nb) => nb.subarray(1).every((b, i) => b === prog[i])],
]) {
  test(`${name} counts as a copy`, () => {
    const prog = new Uint8Array(PROG).fill(1);
    for (let i = 0; i < code.length; i++) prog[i] = code.charCodeAt(i);
    if (code.startsWith("}")) for (let i = 0; i < PROG; i++) prog[i] = i < code.length ? code.charCodeAt(i) : 1;
    const data = new Uint8Array(2 * PROG); data.set(prog, 0);
    for (let i = PROG; i < 2 * PROG; i++) data[i] = (i * 37 + 11) & 255 || 7;
    const tape = new Uint8Array(2 * PROG), before = new Uint8Array(2 * PROG);
    const r = interactPair(data, 0, 1, 8192, 48, tape, before);
    assert.ok(check(prog, data.subarray(PROG)), "the neighbour holds the shifted copy");
    assert.equal(r & 2, 2, "the neighbour counts as copied from the program");
  });
}
