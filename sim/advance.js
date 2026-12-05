// Computes the world ahead of the live view and records everything the site plays.
//
//   node sim/advance.js [--state state] [--ahead-hours 12] [--until-epoch N] [--minutes 300] [--threads 4]
//
// The world plays at a fixed pace from its launch (data/world.json). This script continues it
// from the frontier (the furthest epoch computed so far) to `--ahead-hours` past the current
// moment, in chunks of `world.chunk` epochs, and writes:
//   state/stream/<epoch>.bin.gz     the picture, epoch by epoch, for the live view
//   state/checkpoints/<epoch>.bin.gz  a full checkpoint every hour of play, for replays
//   state/frontier.bin.gz            where computing stands
//   data/vitals.jsonl                vital signs every `world.measureEvery` epochs
//   data/flags.jsonl                 sudden changes, for a person to look at
//   data/lineage.json                families and their branches, hour by hour (sim/lineage.js)
// Where a computation stops never changes the world: chunks always start at fixed epochs and the
// engine is deterministic, so any sequence of runs gives the same history (a test checks this).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Soup } from "../engine/bff.js";
import { encode, decode } from "../engine/checkpoint.js";
import { attachParallel } from "../engine/parallel.js";
import { familyCensus } from "../engine/families.js";
import { strainCensus } from "../engine/strains.js";
import { cellCodes, ChunkWriter, watchFamilies } from "../engine/stream.js";
import { epochAt, chunkOf } from "../engine/clock.js";
import { detect, HISTORY } from "./detect.js";
import { updateLineage } from "./lineage.js";
import { truncate as truncateLineage } from "../engine/lineage.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));

const dataDir = args.data || path.join(ROOT, "data");
const stateDir = args.state || path.join(ROOT, "state");
const worldPath = path.join(dataDir, "world.json");
const world = JSON.parse(fs.readFileSync(worldPath, "utf8"));
const now = args.now ? Date.parse(args.now) : Date.now();
const budgetMs = Number(args.minutes || 300) * 60_000;
const t0 = Date.now();
const C = world.chunk;
const hourEpochs = world.rate * 3600;
const pad = (e) => String(e).padStart(10, "0");
const dirs = { stream: path.join(stateDir, "stream"), ckpt: path.join(stateDir, "checkpoints") };
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
const gz = (b) => zlib.gzipSync(b, { level: 9 });
const gunzip = (p) => new Uint8Array(zlib.gunzipSync(fs.readFileSync(p)));
const lines = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const writeWorld = () => fs.writeFileSync(worldPath, JSON.stringify(world, null, 2) + "\n");

// ---------- launch ----------
// The first run sets the launch: the next full hour at least 30 minutes away, so the opening
// hours are computed and published before the world goes live.
if (!world.launch) {
  const t = new Date(now + 30 * 60_000);
  t.setUTCMinutes(0, 0, 0); t.setUTCHours(t.getUTCHours() + 1);
  world.launch = t.toISOString();
  writeWorld();
  console.log(`World launches at ${world.launch}`);
}
// A branch written as "next" starts at the first chunk at least 15 minutes from now.
for (const u of world.universes) {
  if (u.from === "next") { u.from = chunkOf(world, epochAt(world, now + 15 * 60_000)) + C; writeWorld(); }
  if (u.from % C !== 0) throw new Error(`Branch ${u.n} must start at a multiple of ${C} epochs.`);
}
const universeFor = (epoch) => world.universes.filter((u) => u.from <= epoch).sort((a, b) => b.from - a.from)[0];

// ---------- load ----------
const vitalsPath = path.join(dataDir, "vitals.jsonl"), flagsPath = path.join(dataDir, "flags.jsonl");
const frontierPath = path.join(stateDir, "frontier.bin.gz");
let soup, universe, resume = [];
if (fs.existsSync(frontierPath)) {
  const d = decode(gunzip(frontierPath));
  soup = d.soup; universe = d.header.universe;
  // What the last epoch did (steps run, copies made) belongs to the next frame shown.
  if (d.header.stats) soup.stats = d.header.stats;
  resume = d.header.flashed || [];
} else {
  if (lines(vitalsPath).length) throw new Error("The record exists but the frontier checkpoint is missing. The world is never reset.");
  soup = Soup.fresh(world.universes[0].params); universe = 0;
  console.log(`Starting the world from seed ${world.universes[0].params.seed}`);
}
let parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
// Cells another family took over in the last epoch, drawn as a brief flash. Watching only.
let flashed = resume;
const watch = () => watchFamilies(soup, (cell) => flashed.push(cell));
watch();
const checkpoints = () => fs.readdirSync(dirs.ckpt).filter((f) => f.endsWith(".bin.gz")).map((f) => parseInt(f, 10)).sort((a, b) => a - b);

// ---------- a new branch that starts before the frontier ----------
// The frontier runs ahead of the live view, so a branch usually starts at an epoch that was
// computed but has not been shown yet. Those computed-but-unseen epochs are dropped and the
// world is recomputed from the last checkpoint before the branch.
const pending = world.universes.find((u) => u.n > universe && u.from < soup.epoch);
if (pending) {
  const F = pending.from;
  if (F < epochAt(world, now)) throw new Error(`Branch ${pending.n} would start at epoch ${F}, which has already been shown.`);
  const base = checkpoints().filter((e) => e <= F).pop();
  if (base === undefined) throw new Error(`No checkpoint at or before epoch ${F}.`);
  await parallel.close();
  const d = decode(gunzip(path.join(dirs.ckpt, `${pad(base)}.bin.gz`)));
  soup = d.soup; universe = d.header.universe;
  if (d.header.stats) soup.stats = d.header.stats;
  flashed = d.header.flashed || [];
  parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
  watch();
  console.log(`Branch ${pending.n}: recomputing from checkpoint ${base} to epoch ${F}`);
  while (soup.epoch < F) soup.step();
  for (const f of fs.readdirSync(dirs.stream)) if (parseInt(f, 10) >= F) fs.rmSync(path.join(dirs.stream, f));
  for (const e of checkpoints()) if (e > F) fs.rmSync(path.join(dirs.ckpt, `${pad(e)}.bin.gz`));
  for (const p of [vitalsPath, flagsPath, path.join(dataDir, "strains.jsonl")]) {
    const keep = lines(p).filter((l) => l.epoch <= F);
    fs.writeFileSync(p, keep.map((l) => JSON.stringify(l) + "\n").join(""));
  }
  const linPath = path.join(dataDir, "lineage.json");
  if (fs.existsSync(linPath)) { const lin = JSON.parse(fs.readFileSync(linPath, "utf8")); truncateLineage(lin, F); fs.writeFileSync(linPath, JSON.stringify(lin) + "\n"); }
}

// ---------- measurements ----------
// High-order entropy: Shannon entropy minus compressed bits per byte. Random noise scores near 0;
// a soup full of copies of a few programs scores high.
function measure() {
  const c = soup.census(), fam = familyCensus(soup, { top: 5 }), st = strainCensus(soup);
  const h = soup.entropy();
  const z = (zlib.brotliCompressSync(soup.data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }).length * 8) / soup.data.length;
  return {
    epoch: soup.epoch, universe, N: soup.N,
    copiedShare: +c.copiedShare.toFixed(5), families: c.families, dominantShare: +c.dominantShare.toFixed(5),
    leader: fam.top.length ? fam.top[0][0] : null, top: fam.top,
    highOrderEntropy: +(h - z).toFixed(4), entropy: +h.toFixed(4),
    distinct: st.distinct, strains: st.strains, largestStrain: +st.largestStrain.toFixed(5),
    meanSteps: Math.round(c.meanSteps), copyEvents: c.copyEvents, luca: c.luca,
  };
}
const history = lines(vitalsPath).slice(-HISTORY);
const seen = new Set(lines(flagsPath).map((f) => f.id));

// ---------- compute ----------
const target = Math.max(
  Math.ceil((epochAt(world, now + Number(args["ahead-hours"] ?? 12) * 3600_000) + 1) / C) * C,
  args["until-epoch"] ? Math.ceil(Number(args["until-epoch"]) / C) * C : 0,
);
console.log(`Frontier ${soup.epoch}, target ${target} (${parallel.threads} thread(s), budget ${budgetMs / 60_000} min)`);
const codes = new Uint8Array(soup.N);
let complete = soup.epoch >= target;
while (soup.epoch < target) {
  if (Date.now() - t0 > budgetMs) break;
  const from = soup.epoch;
  const u = universeFor(from);
  if (u.n !== universe) {
    if (u.params.W !== soup.W || u.params.H !== soup.H) throw new Error("Changing the size of the soup needs its own code.");
    soup.params = { ...u.params };
    universe = u.n;
    await parallel.close();
    parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
    console.log(`Epoch ${from}: branch ${u.n} begins`);
  }
  if (from % hourEpochs === 0) fs.writeFileSync(path.join(dirs.ckpt, `${pad(from)}.bin.gz`), gz(encode(soup, { universe, stats: soup.stats, flashed })));
  const top = strainCensus(soup, { top: 5 }).top;
  const w = new ChunkWriter({ from, W: soup.W, H: soup.H, universe, strains: top });
  if (from % (C * 2) === 0 && top.length) fs.appendFileSync(path.join(dataDir, "strains.jsonl"), JSON.stringify({ epoch: from, universe, top }) + "\n");
  const vit = [], flg = [];
  for (let k = 0; k < C; k++) {
    if (k > 0) { flashed = []; soup.step(); }
    w.add(cellCodes(soup, codes, flashed), soup.census());
    if (soup.epoch % world.measureEvery === 0) {
      const m = measure();
      vit.push(m); history.push(m); if (history.length > HISTORY) history.shift();
      flg.push(...detect(history, seen).map((f) => ({ ...f, universe })));
    }
  }
  flashed = [];
  soup.step();
  fs.writeFileSync(path.join(dirs.stream, `${pad(from)}.bin.gz`), gz(w.bytes()));
  if (vit.length) fs.appendFileSync(vitalsPath, vit.map((m) => JSON.stringify(m) + "\n").join(""));
  if (flg.length) fs.appendFileSync(flagsPath, flg.map((f) => JSON.stringify(f) + "\n").join(""));
  fs.writeFileSync(frontierPath, gz(encode(soup, { universe, stats: soup.stats, flashed })));
  const last = vit[vit.length - 1];
  if (from % (C * 6) === 0 || soup.epoch >= target) {
    console.log(`epoch ${soup.epoch}  ${last ? `copies ${(last.copiedShare * 100).toFixed(1)}%  HOE ${last.highOrderEntropy}  steps ${last.meanSteps}` : ""}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  complete = soup.epoch >= target;
}
await parallel.close();

// ---------- tidy up ----------
// Stream chunks are kept from 3 hours before the live moment, checkpoints for 3 days.
const live = epochAt(world, now);
for (const f of fs.readdirSync(dirs.stream)) {
  const e = parseInt(f, 10);
  if (Number.isFinite(e) && e + C < live - 3 * hourEpochs) fs.rmSync(path.join(dirs.stream, f));
}
const cks = checkpoints(), keepFrom = live - 72 * hourEpochs;
const lastBefore = cks.filter((e) => e <= keepFrom).pop();
for (const e of cks) if (e < keepFrom && e !== lastBefore) fs.rmSync(path.join(dirs.ckpt, `${pad(e)}.bin.gz`));

const chunks = fs.readdirSync(dirs.stream).map((f) => parseInt(f, 10)).filter(Number.isFinite).sort((a, b) => a - b);
fs.writeFileSync(path.join(dirs.stream, "index.json"), JSON.stringify({ chunk: C, first: chunks[0] ?? 0, end: soup.epoch }) + "\n");
// The lineage record follows the new hourly checkpoints (watching only).
updateLineage(stateDir, dataDir);
const status = { frontier: soup.epoch, target, complete, live, seconds: Math.round((Date.now() - t0) / 1000) };
fs.writeFileSync(path.join(stateDir, "status.json"), JSON.stringify(status) + "\n");
console.log(JSON.stringify(status));
