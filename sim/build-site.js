// Assembles the GitHub Pages site into _site/: the page, the shared engine, the record and the
// stream the live view plays (from the state branch, checked out into state/).
//   node sim/build-site.js [--state state]
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.join(ROOT, "_site");
const i = process.argv.indexOf("--state");
const stateDir = i > 0 ? process.argv[i + 1] : path.join(ROOT, "state");

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(ROOT, "site"), out, { recursive: true });
fs.cpSync(path.join(ROOT, "engine"), path.join(out, "engine"), { recursive: true, filter: (f) => !/parallel/.test(path.basename(f)) });
fs.cpSync(path.join(ROOT, "data"), path.join(out, "data"), { recursive: true });
fs.writeFileSync(path.join(out, ".nojekyll"), "");

const stream = path.join(stateDir, "stream");
if (fs.existsSync(stream)) fs.cpSync(stream, path.join(out, "stream"), { recursive: true });
else console.warn(`No stream at ${stream}; the live view will wait for the first computation.`);
const n = fs.existsSync(stream) ? fs.readdirSync(stream).filter((f) => f.endsWith(".bin.gz")).length : 0;
console.log(`Site built in ${out} (${n} stream chunks).`);
