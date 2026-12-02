// Runs one "day" of the soup: loads the checkpoint (or starts fresh), runs a fixed number of
// epochs, and records measurements, snapshots, milestones and a day summary under data/.
//
//   node sim/run-day.js --checkpoint state/checkpoint.bin.gz [--epochs 4096] [--date 2026-12-03] [--large-dir /tmp/snapshots] [--threads 4]
//
// A day is a fixed number of epochs, not a wall-clock budget, so every day is reproducible.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Soup, paint } from "../engine/bff.js";
import { encode, decode } from "../engine/checkpoint.js";
import { attachParallel } from "../engine/parallel.js";
import { encodePNG } from "./png.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));

const dataDir = path.join(ROOT, "data");
const readJSON = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : d);
const writeJSON = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");

const state = readJSON(path.join(dataDir, "state.json"), { era: 0, day: 0 });
const era = readJSON(path.join(ROOT, "eras", `era-${state.era}.json`));
const ckptPath = args.checkpoint || path.join(ROOT, "state", "checkpoint.bin.gz");
const epochs = Number(args.epochs || era.epochsPerDay);
const date = args.date || new Date().toISOString().slice(0, 10);

// ---------- load or start ----------
let soup;
if (fs.existsSync(ckptPath)) {
  ({ soup } = decode(new Uint8Array(zlib.gunzipSync(fs.readFileSync(ckptPath)))));
  console.log(`Loaded checkpoint at epoch ${soup.epoch}`);
} else {
  if (state.day > 0) throw new Error(`No checkpoint at ${ckptPath}, but day ${state.day} already ran. Refusing to restart silently.`);
  soup = Soup.fresh(era.params);
  console.log("Starting a fresh soup from seed", era.params.seed);
}
const day = state.day + 1;
// Interactions run on all cores; the result is identical to a single thread (see engine/parallel.js).
const parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
console.log(`Running on ${parallel.threads} thread(s)`);

// ---------- measurements ----------
// High-order entropy (from the paper): Shannon entropy minus compressed bits per byte.
// Random noise scores near 0; a soup full of copies of a few programs scores high.
function measure() {
  const c = soup.census();
  const h = soup.entropy();
  const z = (zlib.brotliCompressSync(soup.data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }).length * 8) / soup.data.length;
  return {
    epoch: c.epoch, day,
    entropy: +h.toFixed(4), compressedBits: +z.toFixed(4), highOrderEntropy: +(h - z).toFixed(4),
    copiedShare: +c.copiedShare.toFixed(5), families: c.families, dominantShare: +c.dominantShare.toFixed(5),
    meanSteps: Math.round(c.meanSteps), copyEvents: c.copyEvents, treeSize: soup.tree.size,
    luca: c.luca,
  };
}

function snapshot(name) {
  const rgba = new Uint8ClampedArray(soup.N * 4);
  paint(soup, rgba, null);
  const rel = `snapshots/${name}.png`;
  fs.mkdirSync(path.join(dataDir, "snapshots"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, rel), encodePNG(rgba, soup.W, soup.H, 1));
  // Optional enlarged copies (4x) for closer viewing; not part of the record.
  if (args["large-dir"]) {
    fs.mkdirSync(args["large-dir"], { recursive: true });
    fs.writeFileSync(path.join(args["large-dir"], `${name}.png`), encodePNG(rgba, soup.W, soup.H, 4));
  }
  return rel;
}

// ---------- run ----------
const metricsPath = path.join(dataDir, "metrics.jsonl");
const metrics = [];
const snaps = [];
const start = soup.epoch, end = start + epochs;
const snapEvery = Math.floor(epochs / era.snapshotsPerDay);
const t0 = Date.now();
const dayTag = String(day).padStart(4, "0");

if (start === 0) { metrics.push(measure()); snaps.push({ epoch: 0, file: snapshot("epoch-0000000") }); }
while (soup.epoch < end) {
  soup.step();
  const e = soup.epoch;
  if (e % era.metricsEvery === 0) {
    const m = measure(); metrics.push(m);
    if (e % 1024 === 0) console.log(`epoch ${e}  copied ${(m.copiedShare * 100).toFixed(1)}%  HOE ${m.highOrderEntropy}  steps ${m.meanSteps}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  if ((e - start) % snapEvery === 0) snaps.push({ epoch: e, file: snapshot(`epoch-${String(e).padStart(7, "0")}`) });
}
const seconds = Math.round((Date.now() - t0) / 1000);
await parallel.close();
const last = metrics[metrics.length - 1] || measure();

fs.appendFileSync(metricsPath, metrics.map((m) => JSON.stringify(m)).join("\n") + "\n");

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
for (const ms of MILESTONES) {
  if (events.some((e) => e.id === ms.id)) continue;
  const hit = metrics.find(ms.test);
  if (hit) events.push({ id: ms.id, title: ms.title, text: ms.text, era: state.era, day, date, epoch: hit.epoch });
}
writeJSON(eventsPath, events);

// ---------- save ----------
fs.mkdirSync(path.dirname(ckptPath), { recursive: true });
fs.writeFileSync(ckptPath, zlib.gzipSync(encode(soup, { era: state.era, day, date }), { level: 6 }));

// The day's family trees, reduced to their skeleton (see Soup.skeleton). Node ids are only
// meaningful within one file: the tree is compacted as the soup runs.
fs.mkdirSync(path.join(dataDir, "trees"), { recursive: true });
fs.writeFileSync(path.join(dataDir, "trees", `day-${dayTag}.json`), JSON.stringify({ day, date, era: state.era, ...soup.skeleton() }) + "\n");

const daysPath = path.join(dataDir, "days.json");
const days = readJSON(daysPath, []);
days.push({ day, date, era: state.era, epochStart: start, epochEnd: soup.epoch, seconds, final: last, snapshots: snaps });
writeJSON(daysPath, days);
writeJSON(path.join(dataDir, "state.json"), { ...state, day, date, epoch: soup.epoch });
writeJSON(path.join(dataDir, "latest.json"), { day, date, era: state.era, eraName: era.name, ...last });

console.log(`Day ${day} done: epochs ${start}–${soup.epoch} in ${seconds}s. Checkpoint: ${ckptPath}`);
