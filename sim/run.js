// Runs the soup onward from the latest checkpoint until something new happens or time is up.
// A run stops at the first measurement where a milestone fires for the first time, or when its
// time budget is spent, whichever comes first. Where a run stops never changes the world: the
// next run continues from the same checkpoint, so any sequence of runs gives the same history.
//
//   node sim/run.js [--checkpoint state/checkpoint.bin.gz] [--minutes 240] [--max-epochs N] [--threads 4] [--large-dir dir]
//                   [--archive-dir dir]
//
// With --archive-dir, a copy of the checkpoint is also written there every 65,536 epochs
// (era-E-epoch-NNNNNNNNN.bin.gz), so any stretch of time can later be replayed from nearby.
//
// The world is never reset: without a checkpoint it only starts fresh if no run has happened yet.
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
const readJSON = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : d);
const writeJSON = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");

const state = readJSON(path.join(dataDir, "state.json"), { era: 0, run: 0, epoch: 0 });
const era = readJSON(path.join(ROOT, "eras", `era-${state.era}.json`));
const ckptPath = args.checkpoint || path.join(ROOT, "state", "checkpoint.bin.gz");
const budgetMs = Number(args.minutes || 240) * 60_000;
const maxEpochs = args["max-epochs"] ? Number(args["max-epochs"]) : Infinity;
const startedAt = new Date().toISOString();
const { measureEvery, recordEvery, snapshotEvery } = era.cadence;
// How often family sizes are written to data/families.jsonl. Recording only: it never touches the world.
const familyEvery = 1024;
// How often a checkpoint is archived (with --archive-dir). Also recording only.
const archiveEvery = 65536;

// ---------- load or start ----------
let soup;
if (fs.existsSync(ckptPath)) {
  ({ soup } = decode(new Uint8Array(zlib.gunzipSync(fs.readFileSync(ckptPath)))));
  if (soup.epoch !== (state.epoch ?? 0)) throw new Error(`Checkpoint is at epoch ${soup.epoch} but the record says ${state.epoch}.`);
  console.log(`Loaded checkpoint at epoch ${soup.epoch}`);
} else {
  if (state.run > 0) throw new Error(`No checkpoint at ${ckptPath}, but ${state.run} run(s) already happened. The world is never reset.`);
  soup = Soup.fresh(era.params);
  console.log("Starting the world from seed", era.params.seed);
}
const run = state.run + 1;
const runTag = String(run).padStart(4, "0");
// Interactions run on all cores; the result is identical to a single thread (see engine/parallel.js).
const parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
console.log(`Run ${run} on ${parallel.threads} thread(s), budget ${budgetMs / 60_000} min`);

// ---------- measurements ----------
// High-order entropy (from the paper): Shannon entropy minus compressed bits per byte.
// Random noise scores near 0; a soup full of copies of a few programs scores high.
function measure() {
  const c = soup.census();
  const h = soup.entropy();
  const z = (zlib.brotliCompressSync(soup.data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }).length * 8) / soup.data.length;
  return {
    epoch: c.epoch, run,
    entropy: +h.toFixed(4), compressedBits: +z.toFixed(4), highOrderEntropy: +(h - z).toFixed(4),
    copiedShare: +c.copiedShare.toFixed(5), families: c.families, dominantShare: +c.dominantShare.toFixed(5),
    meanSteps: Math.round(c.meanSteps), copyEvents: c.copyEvents, treeSize: soup.tree.size,
    luca: c.luca,
  };
}

function archive() {
  fs.mkdirSync(args["archive-dir"], { recursive: true });
  const name = `era-${state.era}-epoch-${String(soup.epoch).padStart(9, "0")}.bin.gz`;
  fs.writeFileSync(path.join(args["archive-dir"], name), zlib.gzipSync(encode(soup, { era: state.era, run }), { level: 6 }));
}

function snapshot() {
  const rgba = new Uint8ClampedArray(soup.N * 4);
  paint(soup, rgba, null);
  const name = `epoch-${String(soup.epoch).padStart(9, "0")}`;
  const rel = `snapshots/${name}.png`;
  fs.mkdirSync(path.join(dataDir, "snapshots"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, rel), encodePNG(rgba, soup.W, soup.H, 1));
  // Optional enlarged copies (4x) for closer viewing; not part of the record.
  if (args["large-dir"]) {
    fs.mkdirSync(args["large-dir"], { recursive: true });
    fs.writeFileSync(path.join(args["large-dir"], `${name}.png`), encodePNG(rgba, soup.W, soup.H, 4));
  }
  return { epoch: soup.epoch, file: rel };
}

// ---------- milestones (pre-registered, detected mechanically) ----------
// Each milestone fires once, the first time its condition holds at a measurement.
const MILESTONES = [
  { id: "first-family", title: "First family", test: (m) => m.dominantShare >= 0.001,
    text: "A program's copies outnumber chance: some family holds at least 0.1% of the soup." },
  { id: "spreading", title: "Spreading", test: (m) => m.copiedShare >= 0.05,
    text: "At least 5% of the soup consists of copies." },
  { id: "takeover", title: "Takeover", test: (m) => m.copiedShare >= 0.5 && m.highOrderEntropy >= 1,
    text: "Copies make up half the soup and high-order entropy has jumped above 1 bit per byte." },
  { id: "one-ancestor", title: "One common ancestor", test: (m) => m.dominantShare >= 0.9,
    text: "A single family covers 90% of the soup, so nearly everything alive shares one LUCA." },
];
const eventsPath = path.join(dataDir, "events.json");
const events = readJSON(eventsPath, []);
const pending = () => MILESTONES.filter((ms) => !events.some((e) => e.id === ms.id && e.era === state.era));

// ---------- run ----------
// Measurements happen at fixed epochs (multiples of measureEvery) no matter where runs start or
// stop, so milestones are detected at the same epoch in any sequence of runs.
const metrics = [];
const families = [];
const snaps = [];
const fired = [];
const start = soup.epoch;
const t0 = Date.now();
let stop = null;

if (start === 0) { metrics.push(measure()); snaps.push(snapshot()); families.push(familyCensus(soup)); }
while (!stop) {
  soup.step();
  const e = soup.epoch;
  if (e % snapshotEvery === 0) snaps.push(snapshot());
  if (e % familyEvery === 0) families.push(familyCensus(soup));
  if (args["archive-dir"] && e % archiveEvery === 0) archive();
  if (e % measureEvery !== 0) continue;
  const m = measure();
  let record = e % recordEvery === 0;
  for (const ms of pending()) {
    if (!ms.test(m)) continue;
    events.push({ id: ms.id, title: ms.title, text: ms.text, era: state.era, run, epoch: e, at: new Date().toISOString() });
    fired.push(ms.id);
    record = true;
  }
  if (fired.length) stop = "milestone";
  else if (Date.now() - t0 >= budgetMs) stop = "budget";
  else if (e - start >= maxEpochs) stop = "epochs";
  if (record || stop) metrics.push(m);
  if (stop && !snaps.some((s) => s.epoch === e)) snaps.push(snapshot());
  if (stop && e % familyEvery !== 0) families.push(familyCensus(soup));
  if (e % 4096 === 0 || stop) console.log(`epoch ${e}  copied ${(m.copiedShare * 100).toFixed(1)}%  HOE ${m.highOrderEntropy}  steps ${m.meanSteps}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
const seconds = Math.round((Date.now() - t0) / 1000);
await parallel.close();
const last = metrics[metrics.length - 1];

// ---------- save ----------
fs.appendFileSync(path.join(dataDir, "metrics.jsonl"), metrics.map((m) => JSON.stringify(m)).join("\n") + "\n");
// Family sizes over time, named by the original cell each family descends from (see engine/families.js).
fs.appendFileSync(path.join(dataDir, "families.jsonl"), families.map((f) => JSON.stringify({ ...f, run })).join("\n") + "\n");
writeJSON(eventsPath, events);

fs.mkdirSync(path.dirname(ckptPath), { recursive: true });
fs.writeFileSync(ckptPath, zlib.gzipSync(encode(soup, { era: state.era, run }), { level: 6 }));

// The family trees at the end of the run, reduced to their skeleton (see Soup.skeleton). Node ids
// are only meaningful within one file: the tree is compacted as the soup runs.
fs.mkdirSync(path.join(dataDir, "trees"), { recursive: true });
fs.writeFileSync(path.join(dataDir, "trees", `run-${runTag}.json`), JSON.stringify({ run, era: state.era, ...soup.skeleton() }) + "\n");

const runsPath = path.join(dataDir, "runs.json");
const runs = readJSON(runsPath, []);
runs.push({ run, era: state.era, startedAt, epochStart: start, epochEnd: soup.epoch, seconds, stop, milestones: fired, final: last, snapshots: snaps });
writeJSON(runsPath, runs);
writeJSON(path.join(dataDir, "state.json"), { era: state.era, run, epoch: soup.epoch });
writeJSON(path.join(dataDir, "latest.json"), { run, era: state.era, eraName: era.name, ...last });

const why = { milestone: `milestone: ${fired.join(", ")}`, budget: "time budget spent", epochs: "epoch limit reached" }[stop];
console.log(`Run ${run} done: epochs ${start}–${soup.epoch} in ${seconds}s, stopped (${why}). Checkpoint: ${ckptPath}`);
