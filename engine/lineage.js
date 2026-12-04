// Lineage record: how families and the branches inside them grow and fade, hour by hour.
// Read from the hourly checkpoints, so it only watches the world and can never change it.
//
// A family is every living program descended from one original program (see families.js).
// A branch is a line inside a family: everything descended from one copy event (a node of the
// copy tree) where the family splits into parts that each hold at least BRANCH programs. Branches
// can hold branches. A node keeps its identity across checkpoints by its birth epoch, generation
// and stored hue, which the tree's compaction never changes, and a node that is still in the tree
// was never spliced out, so it is present in every earlier checkpoint after its birth.
//
// The record, data/lineage.json:
//   nodes: { key: { fam, parent, born, gen, seen } }   fam: origin cell; parent: key or null
//   rows:  [{ e, s: { key: programs }, h: { fam: hue }, t: { key: [strain, share] } }]
// Family keys are "F<cell>"; branch keys "<born>:<gen>:<hue bits>". `seen` is the first row epoch
// a branch was picked, which orders and names branches without depending on the future.
import { rootOrigins } from "./families.js";
import { strainOf } from "./strains.js";
import { PROG } from "./bff.js";

export const FAMILY = 648;    // a family is drawn from 2% of the soup
export const BRANCH = 972;    // a branch is picked once both sides of a split hold 3%
const MEASURE = 160;          // known branches are measured while they hold at least this many
const DEPTH = 4;

export function emptyLineage() { return { v: 1, nodes: {}, rows: [] }; }

// Adds the row for one checkpoint's soup (epochs must come in increasing order).
export function addRow(lin, soup) {
  const t = soup.tree, M = t.size, N = soup.N;
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  const key = (n) => { f32[0] = t.hue[n]; return `${t.born[n]}:${t.gen[n]}:${u32[0]}`; };
  const sub = new Int32Array(M), first = new Int32Array(M).fill(-1), next = new Int32Array(M).fill(-1);
  for (let i = 0; i < N; i++) sub[soup.node[i]]++;
  for (let n = M - 1; n >= 0; n--) {
    const p = t.parent[n];
    if (p < 0) continue;
    sub[p] += sub[n]; next[n] = first[p]; first[p] = n;
  }
  const origins = rootOrigins(t, N);
  const picked = new Map();   // node -> key
  // Follow a family down its chain while at most one child is big; at a split, every big child
  // is a branch, and each is followed in the same way.
  const walk = (n, depth) => {
    for (let cur = n; ;) {
      const big = [];
      for (let c = first[cur]; c >= 0; c = next[c]) if (sub[c] >= BRANCH) big.push(c);
      if (big.length === 1) { cur = big[0]; continue; }
      if (big.length === 0 || depth >= DEPTH) return;
      for (const c of big) { picked.set(c, key(c)); walk(c, depth + 1); }
      return;
    }
  };
  for (let r = 0; r < M; r++) {
    if (t.parent[r] >= 0) continue;
    const fk = "F" + origins.get(r);
    if (sub[r] >= FAMILY || (lin.nodes[fk] && sub[r] > 0)) { picked.set(r, fk); if (sub[r] >= FAMILY) walk(r, 0); }
  }
  // Branches picked before stay measured while they are a fair size.
  for (let n = 0; n < M; n++) if (t.parent[n] >= 0 && sub[n] >= MEASURE && !picked.has(n) && lin.nodes[key(n)]) picked.set(n, key(n));
  // Nearest picked ancestor-or-self and family root of every node (parents always have lower ids).
  const near = new Int32Array(M), rootOf = new Int32Array(M);
  for (let n = 0; n < M; n++) {
    const p = t.parent[n];
    rootOf[n] = p < 0 ? n : rootOf[p];
    near[n] = picked.has(n) ? n : p < 0 ? -1 : near[p];
  }
  // Most common strain in each picked node (members of its whole subtree), and family hues.
  const tally = new Map(), hx = new Map(), hy = new Map();
  for (let i = 0; i < N; i++) {
    const nd = soup.node[i], r = rootOf[nd];
    if (nd !== r && picked.has(r)) {
      const a = (t.hue[nd] * Math.PI) / 180;
      hx.set(r, (hx.get(r) || 0) + Math.cos(a)); hy.set(r, (hy.get(r) || 0) + Math.sin(a));
    }
    const s = strainOf(soup.data, i * PROG);
    if (!s) continue;
    for (let n = near[nd]; n >= 0; n = t.parent[n] >= 0 ? near[t.parent[n]] : -1) {
      const k = picked.get(n);
      let m = tally.get(k); if (!m) tally.set(k, (m = new Map()));
      m.set(s, (m.get(s) || 0) + 1);
    }
  }
  const row = { e: soup.epoch, s: {}, h: {}, t: {} };
  for (const [n, k] of picked) {
    const p = t.parent[n] >= 0 ? near[t.parent[n]] : -1, r = rootOf[n];
    const node = (lin.nodes[k] ??= { fam: origins.get(r), parent: null, born: t.born[n], gen: t.gen[n], seen: soup.epoch });
    if (p >= 0) node.parent = picked.get(p); // the nearest picked ancestor, as of the latest row
    row.s[k] = sub[n];
    if (t.parent[n] < 0 && hx.has(n)) row.h[node.fam] = Math.round(((Math.atan2(hy.get(n), hx.get(n)) * 180) / Math.PI + 360) % 360);
    const m = tally.get(k);
    if (m && sub[n] >= BRANCH) { let best = null, c = 0; for (const [s, v] of m) if (v > c) { best = s; c = v; } row.t[k] = [best, +(c / sub[n]).toFixed(2)]; }
  }
  lin.rows.push(row);
  return row;
}

// Drops the rows after an epoch (a branch of the world recomputes from there).
export function truncate(lin, epoch) {
  lin.rows = lin.rows.filter((r) => r.e <= epoch);
  const used = new Set(lin.rows.flatMap((r) => Object.keys(r.s)));
  for (const k of Object.keys(lin.nodes)) if (!used.has(k)) delete lin.nodes[k];
}
