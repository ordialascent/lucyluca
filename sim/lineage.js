// Brings the lineage record (data/lineage.json) up to date from the hourly checkpoints in state/.
// sim/advance.js runs this after every computation; run it by hand to rebuild the record.
//
//   node sim/lineage.js [--state state] [--data data] [--rebuild]
//
// Rows are added for every checkpoint after the last row. Checkpoints are kept for three days,
// so a rebuild only reaches back that far; the record keeps everything older.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { decode } from "../engine/checkpoint.js";
import { emptyLineage, addRow } from "../engine/lineage.js";

export function updateLineage(stateDir, dataDir, { rebuild = false, log = () => {} } = {}) {
  const file = path.join(dataDir, "lineage.json"), ckDir = path.join(stateDir, "checkpoints");
  const lin = !rebuild && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : emptyLineage();
  const last = lin.rows.length ? lin.rows[lin.rows.length - 1].e : -1;
  const todo = fs.existsSync(ckDir) ? fs.readdirSync(ckDir).filter((f) => f.endsWith(".bin.gz")).map((f) => parseInt(f, 10)).filter((e) => e > last).sort((a, b) => a - b) : [];
  for (const e of todo) {
    const { soup } = decode(new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ckDir, `${String(e).padStart(10, "0")}.bin.gz`)))));
    addRow(lin, soup);
    log(`lineage: epoch ${e}`);
  }
  if (todo.length || rebuild) fs.writeFileSync(file, JSON.stringify(lin) + "\n");
  return todo.length;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const n = updateLineage(arg("--state", path.join(ROOT, "state")), arg("--data", path.join(ROOT, "data")), { rebuild: process.argv.includes("--rebuild"), log: console.log });
  console.log(`${n} row(s) added`);
}
