// Origin tracing: while a soup runs, remember where and when every surviving lineage began.
// The soup's family tree knows each node's parent and birth epoch, but not where on the grid
// it happened. The tracer listens to copy events and tree compactions and keeps, for every
// node still in the tree, the grid cell, the cell it was copied from and the program's bytes
// right after the copy. It only watches, so a traced run is identical to an untraced one.
import { PROG, OPS } from "./bff.js";

export class OriginTracer {
  // Attach before running. If the soup is still at epoch 0, the original programs are known too.
  constructor(soup) {
    this.soup = soup;
    this.info = new Map();        // node id -> { kind, epoch, cell, from, bytes }
    if (soup.epoch === 0) {
      for (let i = 0; i < soup.N; i++) {
        this.info.set(soup.node[i], { kind: "original", epoch: 0, cell: i, from: null, bytes: soup.data.slice(i * PROG, (i + 1) * PROG) });
      }
    }
    soup.onCopy = (cell, from, node) => {
      this.info.set(node, { kind: "copy", epoch: soup.epoch, cell, from, bytes: soup.data.slice(cell * PROG, (cell + 1) * PROG) });
    };
    soup.onCompact = (remap) => {
      const next = new Map();
      for (const [id, v] of this.info) if (remap[id] >= 0) next.set(remap[id], v);
      this.info = next;
    };
  }

  detach() { this.soup.onCopy = null; this.soup.onCompact = null; }

  // The largest family right now: its LUCA (deepest node holding every living member), where
  // that LUCA began, and the earliest copy made from it whose line is still alive.
  // Returns null if there is no family (no tree with two or more living members).
  largestFamily() {
    const soup = this.soup, t = soup.tree;
    const fam = soup.skeleton({ top: 1 }).families[0];
    if (!fam) return null;
    const luca = fam.luca;
    let first = -1;
    for (let n = luca + 1; n < t.size; n++) {
      if (t.parent[n] === luca && (first < 0 || t.born[n] < t.born[first])) first = n;
    }
    return {
      epoch: soup.epoch,
      size: fam.size,
      share: fam.size / soup.N,
      luca: { node: luca, born: t.born[luca], gen: t.gen[luca], isOriginal: t.parent[luca] < 0, ...this.describe(luca) },
      firstCopy: first < 0 ? null : { node: first, born: t.born[first], ...this.describe(first) },
    };
  }

  describe(node) {
    const v = this.info.get(node);
    if (!v) return { known: false };
    const { W } = this.soup;
    const at = (c) => (c === null ? null : { cell: c, x: c % W, y: Math.floor(c / W) });
    return { known: true, kind: v.kind, epoch: v.epoch, ...at(v.cell), from: at(v.from), hex: toHex(v.bytes), code: toCode(v.bytes) };
  }
}

const OP_BYTES = new Set(Object.values(OPS));
export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
// BFF code as text: instructions as themselves, every other byte (a no-op) as a dot.
export const toCode = (b) => Array.from(b, (x) => (OP_BYTES.has(x) ? String.fromCharCode(x) : "·")).join("");
