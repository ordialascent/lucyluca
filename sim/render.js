// Renders a stretch of time in detail: replays the world from a checkpoint (or from the era's
// seed) and saves a picture and a family census every few epochs between --from and --to.
// Used for chapters on the site: the record keeps a picture only every 65,536 epochs, but the
// world is deterministic, so any stretch can be replayed and drawn as finely as needed.
//
//   node sim/render.js --windows FROM:TO:EVERY[:nopictures],... [--checkpoint file.bin.gz] [--era 0]
//                      [--out data/renders] [--threads 4] [--archive-dir dir]
//   e.g. --windows 26496:26752:4,0:284544:1024:nopictures
//
// All windows are rendered in one replay. Each goes to <out>/era-E-epochs-FROM-TO-every-N/ with
// meta.json, families.jsonl and (unless nopictures) frames/eNNNNNNNNN.png.
// The replay is checked against every measurement the record holds on the way (metrics.jsonl and
// families.jsonl). If any of them differs, nothing is written.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Soup, paint } from "../engine/bff.js";
import { encode, decode } from "../engine/checkpoint.js";
import { attachParallel } from "../engine/parallel.js";
import { familyCensus } from "../engine/families.js";
import { encodePNG } from "./png.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));
const dataDir = args.data || path.join(ROOT, "data");
const readLines = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

const eraNo = Number(args.era ?? 0);
const windows = String(args.windows || "").split(",").filter(Boolean).map((w) => {
  const [from, to, every, flag] = w.split(":");
  const win = { from: Number(from), to: Number(to), every: Number(every), pictures: flag !== "nopictures" };
  if (!(win.from >= 0 && win.to > win.from && win.every >= 1)) throw new Error(`Bad window ${w}: need FROM < TO and EVERY >= 1.`);
  if (win.from % win.every || win.to % win.every) throw new Error(`Bad window ${w}: FROM and TO must be multiples of EVERY.`);
  if (win.pictures && (win.to - win.from) / win.every > 2048) throw new Error(`Window ${w} has more than 2,048 pictures; use a larger EVERY.`);
  return win;
});
if (!windows.length) throw new Error("Pass --windows FROM:TO:EVERY[:nopictures],...");
const from = Math.min(...windows.map((w) => w.from)), to = Math.max(...windows.map((w) => w.to));
const state = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8"));
if (to > state.epoch) throw new Error(`The record only reaches epoch ${state.epoch}; cannot render past it.`);
const era = JSON.parse(fs.readFileSync(path.join(ROOT, "eras", `era-${eraNo}.json`), "utf8"));

let soup, startedFrom;
if (args.checkpoint) {
  ({ soup } = decode(new Uint8Array(zlib.gunzipSync(fs.readFileSync(args.checkpoint)))));
  if (soup.epoch > from) throw new Error(`Checkpoint is at epoch ${soup.epoch}, after --from ${from}.`);
  startedFrom = { checkpoint: path.basename(args.checkpoint), epoch: soup.epoch };
} else {
  soup = Soup.fresh(era.params);
  startedFrom = { seed: era.params.seed, epoch: 0 };
}
const parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
console.log(`Replaying from epoch ${soup.epoch} to ${to} on ${parallel.threads} thread(s); ${windows.length} window(s) between epochs ${from} and ${to}.`);

// What the record says inside the stretch, to check the replay against.
const metrics = new Map(readLines(path.join(dataDir, "metrics.jsonl")).filter((m) => m.epoch >= from && m.epoch <= to).map((m) => [m.epoch, m]));
const famRecord = new Map(readLines(path.join(dataDir, "families.jsonl")).filter((f) => f.epoch >= from && f.epoch <= to).map((f) => [f.epoch, f]));
const checked = [];
function check(e) {
  const m = metrics.get(e);
  if (m) {
    const c = soup.census();
    const ok = m.copiedShare === +c.copiedShare.toFixed(5) && m.dominantShare === +c.dominantShare.toFixed(5) && m.families === c.families && m.treeSize === soup.tree.size;
    if (!ok) throw new Error(`Replay differs from metrics.jsonl at epoch ${e}; nothing written.`);
    checked.push(e);
  }
  const f = famRecord.get(e);
  if (f) {
    const { run, ...rec } = f;
    if (JSON.stringify(rec) !== JSON.stringify(familyCensus(soup))) throw new Error(`Replay differs from families.jsonl at epoch ${e}; nothing written.`);
    if (!m) checked.push(e);
  }
}

const outDir = args.out || path.join(dataDir, "renders");
const rgba = new Uint8ClampedArray(soup.N * 4);
for (const w of windows) {
  w.name = `era-${eraNo}-epochs-${w.from}-${w.to}-every-${w.every}`;
  w.tmp = path.join(outDir, `.${w.name}.tmp`);
  w.lines = [];
  fs.rmSync(w.tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(w.tmp, "frames"), { recursive: true });
}
function record() {
  const e = soup.epoch;
  let census = null, painted = false;
  for (const w of windows) {
    if (e < w.from || e > w.to || e % w.every) continue;
    census ||= JSON.stringify(familyCensus(soup));
    w.lines.push(census);
    if (!w.pictures) continue;
    if (!painted) { paint(soup, rgba, null); painted = true; }
    fs.writeFileSync(path.join(w.tmp, "frames", `e${String(e).padStart(9, "0")}.png`), encodePNG(rgba, soup.W, soup.H, 1));
  }
}

const t0 = Date.now();
check(soup.epoch);
record();
while (soup.epoch < to) {
  soup.step();
  check(soup.epoch);
  record();
  if (soup.epoch % 65536 === 0) {
    console.log(`epoch ${soup.epoch}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    // Optional: keep checkpoints on the way, so a long replay can be resumed (--checkpoint).
    if (args["archive-dir"]) {
      fs.mkdirSync(args["archive-dir"], { recursive: true });
      fs.writeFileSync(path.join(args["archive-dir"], `era-${eraNo}-epoch-${String(soup.epoch).padStart(9, "0")}.bin.gz`), zlib.gzipSync(encode(soup, { era: eraNo }), { level: 6 }));
    }
  }
}
await parallel.close();

const seconds = Math.round((Date.now() - t0) / 1000);
for (const w of windows) {
  fs.writeFileSync(path.join(w.tmp, "families.jsonl"), w.lines.join("\n") + "\n");
  if (!w.pictures) fs.rmSync(path.join(w.tmp, "frames"), { recursive: true });
  fs.writeFileSync(path.join(w.tmp, "meta.json"), JSON.stringify({
    era: eraNo, from: w.from, to: w.to, every: w.every, pictures: w.pictures, frames: w.pictures ? w.lines.length : 0, startedFrom,
    checkedAgainstRecord: checked.filter((e) => e >= w.from && e <= w.to), seconds,
  }, null, 2) + "\n");
  const out = path.join(outDir, w.name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(w.tmp, out);
  console.log(`${w.name}: ${w.lines.length} steps, checked against the record at ${checked.filter((e) => e >= w.from && e <= w.to).length} epoch(s).`);
}
