// Finds where the largest family began: replays the soup from its seed to a given epoch,
// tracing every copy event, then reports the family's LUCA (when and where it was made, from
// which neighbour, and its 64 bytes) and the first surviving copy made from it.
//
//   node sim/origin.js [--epoch 40960] [--era 0] [--out file.json] [--threads 4]
//
// --epoch defaults to the epoch of the "First family" milestone in data/events.json.
// The replay is checked against the recorded measurement at that epoch in data/metrics.jsonl,
// so a result is only written if the replay provably matches the real run.
import fs from "node:fs";
import path from "node:path";
import { Soup } from "../engine/bff.js";
import { attachParallel } from "../engine/parallel.js";
import { OriginTracer } from "../engine/origin.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return acc;
}, []));
const readJSON = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : d);

const eraNo = Number(args.era ?? 0);
const era = readJSON(path.join(ROOT, "eras", `era-${eraNo}.json`));
let target = args.epoch !== undefined ? Number(args.epoch) : null;
if (target === null) {
  const ev = readJSON(path.join(ROOT, "data", "events.json"), []).find((e) => e.id === "first-family" && e.era === eraNo);
  if (!ev) { console.log("No \"First family\" milestone recorded yet; nothing to trace. Pass --epoch to trace any epoch."); process.exit(0); }
  target = ev.epoch;
}

const soup = Soup.fresh(era.params);
const tracer = new OriginTracer(soup);
const parallel = attachParallel(soup, args.threads ? Number(args.threads) : undefined);
console.error(`Replaying era ${eraNo} from seed ${era.params.seed} to epoch ${target} on ${parallel.threads} thread(s)`);
const t0 = Date.now();
while (soup.epoch < target) {
  soup.step();
  if (soup.epoch % 4096 === 0) console.error(`epoch ${soup.epoch}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
await parallel.close();

// Check the replay against the record.
const c = soup.census();
const recorded = fs.existsSync(path.join(ROOT, "data", "metrics.jsonl"))
  ? fs.readFileSync(path.join(ROOT, "data", "metrics.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.epoch === target)
  : undefined;
let verified = null;
if (recorded) {
  verified = recorded.copiedShare === +c.copiedShare.toFixed(5) && recorded.dominantShare === +c.dominantShare.toFixed(5)
    && recorded.families === c.families && recorded.treeSize === soup.tree.size;
  if (!verified) { console.error("Replay does not match data/metrics.jsonl at this epoch; refusing to report.", { recorded, replay: c }); process.exit(1); }
}

const origin = tracer.largestFamily();
const result = { era: eraNo, seed: era.params.seed, epoch: target, W: soup.W, H: soup.H, verified, family: origin };
const json = JSON.stringify(result, null, 2) + "\n";
if (args.out) { fs.writeFileSync(args.out, json); console.error(`Written to ${args.out}`); } else process.stdout.write(json);
console.error(`Done in ${((Date.now() - t0) / 1000).toFixed(0)}s. ${verified ? "Matches the record." : "No recorded measurement at this epoch to check against."}`);
