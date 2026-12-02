// Assembles the GitHub Pages site into _site/: the page, the shared engine, the data,
// the notebook index and the latest checkpoint (so the browser can continue the run).
//   node sim/build-site.js [--checkpoint state/checkpoint.bin.gz]
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.join(ROOT, "_site");
const i = process.argv.indexOf("--checkpoint");
const ckpt = i > 0 ? process.argv[i + 1] : path.join(ROOT, "state", "checkpoint.bin.gz");

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(ROOT, "site"), out, { recursive: true });
fs.cpSync(path.join(ROOT, "engine"), path.join(out, "engine"), { recursive: true });
fs.cpSync(path.join(ROOT, "data"), path.join(out, "data"), { recursive: true });
fs.cpSync(path.join(ROOT, "eras"), path.join(out, "eras"), { recursive: true });
fs.writeFileSync(path.join(out, ".nojekyll"), "");

// Notebook index, newest first.
const nbDir = path.join(ROOT, "data", "notebook");
const entries = fs.existsSync(nbDir)
  ? fs.readdirSync(nbDir).filter((f) => /^run-\d+\.md$/.test(f)).sort().reverse()
  : [];
fs.writeFileSync(path.join(out, "data", "notebook", "index.json"), JSON.stringify(entries));

if (fs.existsSync(ckpt)) fs.copyFileSync(ckpt, path.join(out, "data", "checkpoint.bin.gz"));
else console.warn(`No checkpoint at ${ckpt}; the live view will start from a fresh soup.`);
console.log(`Site built in ${out} (${entries.length} notebook entries).`);

// ---------- history.json: everything the time navigator needs, in one file ----------
// Eras, chapters, pictures and family sizes. Pictures come from the snapshots of every run and
// from detailed renders (data/renders, see sim/render.js); family sizes from data/families.jsonl
// and the renders. Chapters: milestones are found by code; where a milestone's chapter starts is
// chosen by the lab's agents and written into a notebook entry as a hidden line,
//   <!-- chapter {"milestone":"first-family","from":26496,"to":28672} -->
// Without one, a milestone gets the 1,024 epochs before it. Gaps between chapters become quiet chapters.
{
  const dataDir = path.join(ROOT, "data");
  const read = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : d);
  const lines = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const state = read(path.join(dataDir, "state.json"), { era: 0, run: 0, epoch: 0 });
  const runs = read(path.join(dataDir, "runs.json"), []);
  const events = read(path.join(dataDir, "events.json"), []);
  const changes = read(path.join(dataDir, "interventions.json"), []);
  const eraFiles = fs.readdirSync(path.join(ROOT, "eras")).filter((f) => /^era-\d+\.json$/.test(f));
  const eraInfo = Object.fromEntries(eraFiles.map((f) => { const e = read(path.join(ROOT, "eras", f)); return [e.era, e]; }));
  const starts = changes.filter((c) => c.kind === "era").sort((a, b) => a.epoch - b.epoch);
  const eras = starts.map((c, k) => ({ era: c.era, name: eraInfo[c.era]?.name || `Era ${c.era}`, from: c.epoch, to: k + 1 < starts.length ? starts[k + 1].epoch : state.epoch }));
  const next = (eras.at(-1)?.era ?? -1) + 1;

  // Pictures and family sizes.
  const frames = new Map(), fam = new Map();
  for (const r of runs) for (const s of r.snapshots) frames.set(s.epoch, `data/${s.file}`);
  for (const f of lines(path.join(dataDir, "families.jsonl"))) fam.set(f.epoch, f);
  const rendersDir = path.join(dataDir, "renders");
  const renders = fs.existsSync(rendersDir) ? fs.readdirSync(rendersDir).filter((d) => !d.startsWith(".") && fs.existsSync(path.join(rendersDir, d, "meta.json"))) : [];
  for (const d of renders) {
    const meta = read(path.join(rendersDir, d, "meta.json"));
    for (const f of lines(path.join(rendersDir, d, "families.jsonl"))) if (!fam.has(f.epoch)) fam.set(f.epoch, f);
    if (meta.pictures) for (const f of fs.readdirSync(path.join(rendersDir, d, "frames"))) {
      const e = Number(f.slice(1, -4)); if (!frames.has(e)) frames.set(e, `data/renders/${d}/frames/${f}`);
    }
  }

  // Chapters chosen by agents, from hidden lines in notebook entries.
  const cuts = [];
  for (const f of fs.existsSync(nbDir) ? fs.readdirSync(nbDir).filter((x) => /^run-\d+\.md$/.test(x)) : []) {
    for (const m of fs.readFileSync(path.join(nbDir, f), "utf8").matchAll(/<!--\s*chapter\s+(\{.*?\})\s*-->/g)) {
      try { cuts.push({ ...JSON.parse(m[1]), source: f }); } catch { console.warn(`Unreadable chapter line in ${f}`); }
    }
  }
  const chapters = [];
  for (const era of eras) {
    const mine = [];
    const opening = cuts.find((c) => c.era === era.era && c.opening);
    mine.push({ kind: "era", title: era.name, label: `Era ${era.era} begins`, from: era.from, to: opening?.to ?? Math.min(era.from + 1024, era.to), chosen: !!opening });
    for (const ev of events.filter((e) => e.era === era.era).sort((a, b) => a.epoch - b.epoch)) {
      const cut = cuts.find((c) => c.milestone === ev.id && (c.era ?? era.era) === era.era);
      mine.push({ kind: "milestone", id: ev.id, title: ev.title, label: "Milestone", epoch: ev.epoch,
        from: cut?.from ?? Math.max(era.from, ev.epoch - 1024), to: cut?.to ?? ev.epoch, chosen: !!cut });
    }
    mine.sort((a, b) => a.from - b.from);
    // Fill gaps with quiet chapters; trim overlaps in favour of the earlier chapter.
    let at = era.from;
    for (const c of mine) {
      c.from = Math.max(c.from, at);
      if (c.from > at) chapters.push({ kind: "quiet", era: era.era, from: at, to: c.from });
      if (c.to > c.from) { chapters.push({ ...c, era: era.era }); at = c.to; }
    }
    if (era.to > at) chapters.push({ kind: "quiet", era: era.era, from: at, to: era.to });
  }

  const byEpoch = (m) => [...m.keys()].sort((a, b) => a - b);
  const history = {
    now: state.epoch, run: state.run, eras, next: { era: next, name: eraInfo[next]?.name || null },
    chapters,
    runs: runs.map((r) => ({ run: r.run, from: r.epochStart, to: r.epochEnd })),
    frames: byEpoch(frames).map((e) => [e, frames.get(e)]),
    families: byEpoch(fam).map((e) => { const f = fam.get(e); return [e, f.copies, f.families, f.top]; }),
  };
  fs.writeFileSync(path.join(out, "data", "history.json"), JSON.stringify(history));
  console.log(`History: ${chapters.length} chapters, ${history.frames.length} pictures, ${history.families.length} family records.`);
}
