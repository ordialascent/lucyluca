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
  ? fs.readdirSync(nbDir).filter((f) => /^day-\d+\.md$/.test(f)).sort().reverse()
  : [];
fs.writeFileSync(path.join(out, "data", "notebook", "index.json"), JSON.stringify(entries));

if (fs.existsSync(ckpt)) fs.copyFileSync(ckpt, path.join(out, "data", "checkpoint.bin.gz"));
else console.warn(`No checkpoint at ${ckpt}; the live view will start from a fresh soup.`);
console.log(`Site built in ${out} (${entries.length} notebook entries).`);
