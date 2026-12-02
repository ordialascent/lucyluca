// Renders a stretch of time in detail: replays the world from a checkpoint (or from the era's
// seed) and saves a picture and a family census every few epochs between --from and --to.
// Used for chapters on the site: the record keeps a picture only every 65,536 epochs, but the
// world is deterministic, so any stretch can be replayed and drawn as finely as needed.
//
//   node sim/render.js --from 26496 --to 26752 [--every 4] [--no-pictures] [--checkpoint file.bin.gz]
//                      [--era 0] [--out data/renders] [--threads 4]
//
// Output: <out>/era-E-epochs-FROM-TO-every-N/ with meta.json, families.jsonl and frames/eNNNNNNNNN.png.
// The replay is checked against every measurement the record holds in that stretch (metrics.jsonl
// and families.jsonl). If any of them differs, nothing is written.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Soup, paint } from "../engine/bff.js";
import { decode } from "../engine/checkpoint.js";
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

const from = Number(args.from), to = Number(args.to), every = Number(args.every || 4);
const pictures = !args["no-pictures"];
const eraNo = Number(args.era ?? 0);
if (!(from >= 0 && to > from && every >= 1)) throw new Error("Need --from < --to and --every >= 1.");
if (from % every || to % every) throw new Error("--from and --to must be multiples of --every.");
if (pictures && (to - from) / every > 2048) throw new Error("More than 2,048 pictures; use a larger --every.");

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
console.log(`Replaying from epoch ${soup.epoch} to ${to} on ${parallel.threads} thread(s); recording every ${every} from ${from}.`);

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

const name = `era-${eraNo}-epochs-${from}-${to}-every-${every}`;
const tmp = path.join(args.out || path.join(dataDir, "renders"), `.${name}.tmp`);
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(path.join(tmp, "frames"), { recursive: true });
const lines = [];
const rgba = new Uint8ClampedArray(soup.N * 4);
function record() {
  lines.push(JSON.stringify(familyCensus(soup)));
  if (pictures) {
    paint(soup, rgba, null);
    fs.writeFileSync(path.join(tmp, "frames", `e${String(soup.epoch).padStart(9, "0")}.png`), encodePNG(rgba, soup.W, soup.H, 1));
  }
}

const t0 = Date.now();
check(soup.epoch);
if (soup.epoch === from) record();
while (soup.epoch < to) {
  soup.step();
  const e = soup.epoch;
  check(e);
  if (e >= from && e % every === 0) record();
  if (e % 65536 === 0) console.log(`epoch ${e}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
await parallel.close();

fs.writeFileSync(path.join(tmp, "families.jsonl"), lines.join("\n") + "\n");
fs.writeFileSync(path.join(tmp, "meta.json"), JSON.stringify({
  era: eraNo, from, to, every, pictures, frames: pictures ? lines.length : 0, startedFrom,
  checkedAgainstRecord: checked, seconds: Math.round((Date.now() - t0) / 1000),
}, null, 2) + "\n");
const out = path.join(path.dirname(tmp), name);
fs.rmSync(out, { recursive: true, force: true });
fs.renameSync(tmp, out);
console.log(`Rendered ${lines.length} steps into ${out}. Checked against the record at ${checked.length} epoch(s).`);
