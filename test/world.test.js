import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { Soup } from "../engine/bff.js";
import { cellCodes, ChunkWriter, ChunkReader } from "../engine/stream.js";
import { epochAt, timeOf, chunkOf, universeAt } from "../engine/clock.js";

const small = { W: 24, H: 16, seed: 7, mutationRate: 0.00024, maxSteps: 8192, radius: 2, copyThreshold: 48 };

test("a stream chunk plays back every frame exactly", () => {
  const soup = Soup.fresh(small);
  let flashed = [];
  soup.onCopy = (c) => flashed.push(c);
  const w = new ChunkWriter({ from: 0, W: 24, H: 16 }), frames = [];
  for (let k = 0; k < 60; k++) {
    if (k) { flashed = []; soup.step(); }
    const codes = cellCodes(soup, undefined, flashed);
    frames.push(codes.slice());
    w.add(codes, soup.census());
  }
  const r = new ChunkReader(w.bytes());
  assert.equal(r.count, 60);
  for (const k of [0, 1, 17, 59, 3]) assert.deepEqual(r.seek(k), frames[k]);   // forwards and back
  assert.equal(r.vitals(59).epoch, 59);
});

test("the clock gives every moment one epoch", () => {
  const world = { launch: "2026-12-04T12:00:00.000Z", rate: 2, chunk: 100, universes: [{ n: 0, from: 0 }, { n: 1, from: 500 }] };
  assert.equal(epochAt(world, Date.parse("2026-12-04T11:00:00Z")), 0);
  assert.equal(epochAt(world, Date.parse("2026-12-04T12:01:00Z")), 120);
  assert.equal(timeOf(world, 120), Date.parse("2026-12-04T12:01:00Z"));
  assert.equal(chunkOf(world, 250), 200);
  assert.equal(universeAt(world, 499).n, 0);
  assert.equal(universeAt(world, 500).n, 1);
});

// Computing in one go or in several pieces must give the same world and the same stream.
function makeWorld(dir) {
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  fs.writeFileSync(path.join(dir, "data", "world.json"), JSON.stringify({
    launch: "2030-01-01T00:00:00.000Z", rate: 2, chunk: 40, measureEvery: 16,
    universes: [{ n: 0, from: 0, params: small }, { n: 1, from: 160, params: { ...small, mutationRate: 0.001 } }],
  }));
}
const advance = (dir, until) => execFileSync(process.execPath, [
  "sim/advance.js", "--data", path.join(dir, "data"), "--state", path.join(dir, "state"),
  "--now", "2029-12-31T00:00:00Z", "--ahead-hours", "0", "--until-epoch", String(until), "--threads", "1",
], { cwd: path.resolve(import.meta.dirname, ".."), stdio: "pipe" });

test("computing in pieces gives the same world as computing in one go, across a branch", () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), "ll-a-")), b = fs.mkdtempSync(path.join(os.tmpdir(), "ll-b-"));
  makeWorld(a); makeWorld(b);
  advance(a, 240);
  advance(b, 80); advance(b, 200); advance(b, 240);
  const read = (d, f) => zlib.gunzipSync(fs.readFileSync(path.join(d, "state", f)));
  assert.deepEqual(read(a, "frontier.bin.gz"), read(b, "frontier.bin.gz"));
  for (const f of fs.readdirSync(path.join(a, "state", "stream")).filter((f) => f.endsWith(".gz"))) {
    assert.deepEqual(read(a, `stream/${f}`), read(b, `stream/${f}`), f);
  }
  const text = (d, f) => fs.readFileSync(path.join(d, "data", f), "utf8");
  assert.equal(text(a, "vitals.jsonl"), text(b, "vitals.jsonl"));
  assert.ok(text(a, "vitals.jsonl").includes('"universe":1'));
});

test("a kept moment replays exactly what the stream showed", () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), "ll-m-"));
  makeWorld(a); advance(a, 240);
  execFileSync(process.execPath, ["sim/moment.js", "--data", path.join(a, "data"), "--state", path.join(a, "state"), "--id", "m", "--from", "150", "--at", "165", "--to", "175"],
    { cwd: path.resolve(import.meta.dirname, ".."), stdio: "pipe" });
  const chunk = (f) => new ChunkReader(new Uint8Array(zlib.gunzipSync(fs.readFileSync(f))));
  const m = chunk(path.join(a, "data", "moments", "m.bin.gz"));
  for (let k = 0; k < m.count; k++) {
    const e = 150 + k, s = chunk(path.join(a, "state", "stream", `${String(Math.floor(e / 40) * 40).padStart(10, "0")}.bin.gz`));
    assert.deepEqual(m.seek(k), s.seek(e - s.from), `epoch ${e}`);
  }
  assert.ok(fs.existsSync(path.join(a, "data", "moments", "m.png")));
});
