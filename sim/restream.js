// Rebuilds the stream (what the live view plays) from the hourly checkpoints, for example after
// the way the picture is drawn has changed. Recomputes the world from the last checkpoint at or
// before --from and writes every chunk from there to the frontier. Never changes the world.
//
//   node sim/restream.js --from 245000 [--state state] [--data data]
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { decode } from "../engine/checkpoint.js";
import { attachParallel } from "../engine/parallel.js";
import { strainCensus } from "../engine/strains.js";
import { cellCodes, ChunkWriter, watchFamilies } from "../engine/stream.js";
import { universeAt } from "../engine/clock.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const stateDir = arg("--state", path.join(ROOT, "state")), dataDir = arg("--data", path.join(ROOT, "data"));
const world = JSON.parse(fs.readFileSync(path.join(dataDir, "world.json"), "utf8"));
const C = world.chunk, pad = (e) => String(e).padStart(10, "0");
const status = JSON.parse(fs.readFileSync(path.join(stateDir, "status.json"), "utf8"));
const start = Math.floor(Number(arg("--from", 0)) / C) * C;
const ckDir = path.join(stateDir, "checkpoints"), streamDir = path.join(stateDir, "stream");
const base = fs.readdirSync(ckDir).map((f) => parseInt(f, 10)).filter((e) => e <= start).sort((a, b) => a - b).pop();
if (base === undefined) throw new Error(`No checkpoint at or before epoch ${start}`);
const d = decode(new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ckDir, `${pad(base)}.bin.gz`)))));
const soup = d.soup;
if (d.header.stats) soup.stats = d.header.stats;
let parallel = attachParallel(soup), flashed = [];
watchFamilies(soup, (c) => flashed.push(c));
console.log(`From checkpoint ${base}: stream ${start} to ${status.frontier}`);
while (soup.epoch < start) { flashed = []; soup.step(); }
for (const f of fs.readdirSync(streamDir)) if (parseInt(f, 10) >= start) fs.rmSync(path.join(streamDir, f));
const codes = new Uint8Array(soup.N);
while (soup.epoch < status.frontier) {
  const from = soup.epoch, u = universeAt(world, from);
  if (u.params.mutationRate !== soup.params.mutationRate || JSON.stringify(u.params) !== JSON.stringify(soup.params)) { soup.params = { ...u.params }; await parallel.close(); parallel = attachParallel(soup); }
  const w = new ChunkWriter({ from, W: soup.W, H: soup.H, universe: u.n, strains: strainCensus(soup, { top: 5 }).top });
  for (let k = 0; k < C; k++) { if (k > 0) { flashed = []; soup.step(); } w.add(cellCodes(soup, codes, flashed), soup.census()); }
  flashed = []; soup.step();
  fs.writeFileSync(path.join(streamDir, `${pad(from)}.bin.gz`), zlib.gzipSync(w.bytes(), { level: 9 }));
  if (from % (C * 6) === 0) console.log(`chunk ${from}`);
}
await parallel.close();
const chunks = fs.readdirSync(streamDir).map((f) => parseInt(f, 10)).filter(Number.isFinite).sort((a, b) => a - b);
fs.writeFileSync(path.join(streamDir, "index.json"), JSON.stringify({ chunk: C, first: chunks[0] ?? 0, end: status.frontier }) + "\n");
console.log(`done: ${chunks.length} chunks`);
