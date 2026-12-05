// Keeps a moment of the world for the timeline: a picture, and optionally a short replay.
// Recomputes the world from the nearest checkpoint, so it shows exactly what was shown live.
//
//   node sim/moment.js --id first-copier --at 41200 [--from 40800 --to 41400] [--state state]
//
// Writes data/moments/<id>.png (the soup at --at) and, with --from/--to, data/moments/<id>.bin.gz
// (a stream chunk of those epochs, played on a loop in the entry's details). Prints the vital
// signs at --at, to quote in the entry.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Soup } from "../engine/bff.js";
import { decode } from "../engine/checkpoint.js";
import { attachParallel } from "../engine/parallel.js";
import { cellCodes, colourise, ChunkWriter, watchFamilies } from "../engine/stream.js";
import { universeAt } from "../engine/clock.js";
import { encodePNG } from "./png.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));
if (!args.id || !/^[a-z0-9-]+$/.test(args.id)) throw new Error("--id is required (lowercase letters, digits and dashes)");
const dataDir = args.data || path.join(ROOT, "data");
const stateDir = args.state || path.join(ROOT, "state");
const world = JSON.parse(fs.readFileSync(path.join(dataDir, "world.json"), "utf8"));
const at = Number(args.at ?? args.to ?? args.from);
const from = args.from !== undefined ? Number(args.from) : at;
const to = args.to !== undefined ? Number(args.to) : at;
if (!(from <= at && at <= to)) throw new Error("Need --from <= --at <= --to");

const ckDir = path.join(stateDir, "checkpoints");
const base = fs.existsSync(ckDir) ? fs.readdirSync(ckDir).map((f) => parseInt(f, 10)).filter((e) => e <= from).sort((a, b) => a - b).pop() : undefined;
let soup, flashed = [];
if (base !== undefined) {
  const d = decode(new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ckDir, `${String(base).padStart(10, "0")}.bin.gz`)))));
  soup = d.soup;
  if (d.header.stats) soup.stats = d.header.stats;
  flashed = d.header.flashed || [];
} else soup = Soup.fresh(world.universes[0].params);
let parallel = attachParallel(soup);
watchFamilies(soup, (c) => flashed.push(c));
const step = () => {
  flashed = [];
  soup.step();
  const u = universeAt(world, soup.epoch);
  if (u.from === soup.epoch && soup.epoch > 0) {
    // A branch begins here: new laws from this epoch on (the worker threads need them too).
    soup.params = { ...u.params };
    parallel.close(); parallel = attachParallel(soup);
  }
};
console.log(`From epoch ${soup.epoch} to ${from}…`);
while (soup.epoch < from) step();

const out = path.join(dataDir, "moments");
fs.mkdirSync(out, { recursive: true });
const codes = new Uint8Array(soup.N);
const w = from < to ? new ChunkWriter({ from, W: soup.W, H: soup.H, universe: universeAt(world, from).n }) : null;
let census = null;
for (;;) {
  cellCodes(soup, codes, flashed);
  if (w) w.add(codes, soup.census());
  if (soup.epoch === at) {
    const rgba = new Uint8ClampedArray(soup.N * 4);
    colourise(codes, rgba, null);
    fs.writeFileSync(path.join(out, `${args.id}.png`), encodePNG(rgba, soup.W, soup.H, 2));
    census = soup.census();
  }
  if (soup.epoch >= to) break;
  step();
}
if (w) fs.writeFileSync(path.join(out, `${args.id}.bin.gz`), zlib.gzipSync(w.bytes(), { level: 9 }));
await parallel.close();
console.log(JSON.stringify({ id: args.id, image: `moments/${args.id}.png`, replay: w ? `moments/${args.id}.bin.gz` : null, census }, null, 2));
