// LUCA Soup engine: a 2D soup of BFF programs (after Agüera y Arcas et al., 2024).
// Pure ES module with no dependencies, shared by the Node runner and the browser.
// Everything here is deterministic: same checkpoint + same rules => same future.

export const PROG = 64;     // bytes per program
export const TAPE = 128;    // two programs concatenated

// BFF opcodes (ASCII). Every other byte value is a no-op.
export const OPS = {
  "<": 60, ">": 62, "{": 123, "}": 125, "-": 45, "+": 43, ".": 46, ",": 44, "[": 91, "]": 93,
};

// ---------- random numbers (mulberry32, 32-bit state, saved in checkpoints) ----------
export class Rng {
  constructor(state) { this.s = state >>> 0; }
  u32() {
    this.s = (this.s + 0x6D2B79F5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  int(n) { return Math.floor((this.u32() / 4294967296) * n); }
  float() { return this.u32() / 4294967296; }
}

// ---------- the interpreter ----------
// Runs a 128-byte tape in place. Code and data share the tape, so programs can rewrite
// themselves and each other. Returns the number of steps taken (no-ops count as steps).
export function run(t, maxSteps) {
  let ip = 0, h0 = 0, h1 = 0, steps = 0;
  while (ip < TAPE && steps < maxSteps) {
    steps++;
    switch (t[ip]) {
      case 60: h0 = (h0 + 127) & 127; break;          // <  head0 left
      case 62: h0 = (h0 + 1) & 127; break;            // >  head0 right
      case 123: h1 = (h1 + 127) & 127; break;         // {  head1 left
      case 125: h1 = (h1 + 1) & 127; break;           // }  head1 right
      case 45: t[h0] = (t[h0] + 255) & 255; break;    // -  decrement at head0
      case 43: t[h0] = (t[h0] + 1) & 255; break;      // +  increment at head0
      case 46: t[h1] = t[h0]; break;                  // .  copy head0 -> head1
      case 44: t[h0] = t[h1]; break;                  // ,  copy head1 -> head0
      case 91:                                        // [  jump past matching ] if zero
        if (t[h0] === 0) {
          let d = 1, j = ip + 1;
          for (; j < TAPE; j++) { const c = t[j]; if (c === 91) d++; else if (c === 93 && --d === 0) break; }
          if (j >= TAPE) return steps;                // unmatched: halt
          ip = j;
        }
        break;
      case 93:                                        // ]  jump back to matching [ if non-zero
        if (t[h0] !== 0) {
          let d = 1, j = ip - 1;
          for (; j >= 0; j--) { const c = t[j]; if (c === 93) d++; else if (c === 91 && --d === 0) break; }
          if (j < 0) return steps;
          ip = j;
        }
        break;
    }
    ip++;
  }
  return steps;
}

// The same interpreter, also keeping track of where every byte came from: from[i] says which
// program (0 = first half, 1 = second half) the byte at i was copied from, following it through
// every copy instruction (. and ,), wherever and in whatever order it lands. A byte changed by
// + or - is new (MADE). The bytes come out exactly as run() leaves them (a test checks this).
export const MADE = 2;
export function runTraced(t, maxSteps, from) {
  let ip = 0, h0 = 0, h1 = 0, steps = 0;
  while (ip < TAPE && steps < maxSteps) {
    steps++;
    switch (t[ip]) {
      case 60: h0 = (h0 + 127) & 127; break;          // <  head0 left
      case 62: h0 = (h0 + 1) & 127; break;            // >  head0 right
      case 123: h1 = (h1 + 127) & 127; break;         // {  head1 left
      case 125: h1 = (h1 + 1) & 127; break;           // }  head1 right
      case 45: t[h0] = (t[h0] + 255) & 255; from[h0] = MADE; break;    // -  decrement at head0
      case 43: t[h0] = (t[h0] + 1) & 255; from[h0] = MADE; break;      // +  increment at head0
      case 46: t[h1] = t[h0]; from[h1] = from[h0]; break;                  // .  copy head0 -> head1
      case 44: t[h0] = t[h1]; from[h0] = from[h1]; break;                  // ,  copy head1 -> head0
      case 91:                                        // [  jump past matching ] if zero
        if (t[h0] === 0) {
          let d = 1, j = ip + 1;
          for (; j < TAPE; j++) { const c = t[j]; if (c === 91) d++; else if (c === 93 && --d === 0) break; }
          if (j >= TAPE) return steps;                // unmatched: halt
          ip = j;
        }
        break;
      case 93:                                        // ]  jump back to matching [ if non-zero
        if (t[h0] !== 0) {
          let d = 1, j = ip - 1;
          for (; j >= 0; j--) { const c = t[j]; if (c === 93) d++; else if (c === 91 && --d === 0) break; }
          if (j < 0) return steps;
          ip = j;
        }
        break;
    }
    ip++;
  }
  return steps;
}

// The same interpreter, one step at a time, for watching a run (the site's "Run it"). It is never
// used by the world itself; a test checks it gives exactly what run() gives.
export class Stepper {
  constructor(tape, maxSteps = 8192) { this.t = tape; this.max = maxSteps; this.ip = 0; this.h0 = 0; this.h1 = 0; this.steps = 0; this.done = false; this.wrote = -1; }
  // One step. Returns false once the run is over.
  step() {
    const t = this.t;
    this.wrote = -1;
    if (this.done || this.ip >= TAPE || this.steps >= this.max) { this.done = true; return false; }
    this.steps++;
    switch (t[this.ip]) {
      case 60: this.h0 = (this.h0 + 127) & 127; break;
      case 62: this.h0 = (this.h0 + 1) & 127; break;
      case 123: this.h1 = (this.h1 + 127) & 127; break;
      case 125: this.h1 = (this.h1 + 1) & 127; break;
      case 45: t[this.h0] = (t[this.h0] + 255) & 255; this.wrote = this.h0; break;
      case 43: t[this.h0] = (t[this.h0] + 1) & 255; this.wrote = this.h0; break;
      case 46: t[this.h1] = t[this.h0]; this.wrote = this.h1; break;
      case 44: t[this.h0] = t[this.h1]; this.wrote = this.h0; break;
      case 91:
        if (t[this.h0] === 0) {
          let d = 1, j = this.ip + 1;
          for (; j < TAPE; j++) { const c = t[j]; if (c === 91) d++; else if (c === 93 && --d === 0) break; }
          if (j >= TAPE) { this.done = true; return false; }
          this.ip = j;
        }
        break;
      case 93:
        if (t[this.h0] !== 0) {
          let d = 1, j = this.ip - 1;
          for (; j >= 0; j--) { const c = t[j]; if (c === 93) d++; else if (c === 91 && --d === 0) break; }
          if (j < 0) { this.done = true; return false; }
          this.ip = j;
        }
        break;
    }
    this.ip++;
    if (this.ip >= TAPE || this.steps >= this.max) this.done = true;
    return true;
  }
}

// One interaction: programs a and b are joined into a tape, run, and split back into `data`.
// Returns (steps << 2) | copied, where copied bit 0 means a became a copy of b, bit 1 the reverse.
// A program counts as a copy of its partner when at least `copyThreshold` of its 64 bytes were
// copied over from the partner by copy instructions: forwards, back to front, shifted or reordered.
// `from` is scratch space for the tracing. Pure apart from writing a's and b's bytes, so disjoint
// pairs can run in any order or in parallel.
export function interactPair(data, a, b, maxSteps, copyThreshold, tape, from) {
  const oa = a * PROG, ob = b * PROG;
  tape.set(data.subarray(oa, oa + PROG), 0);
  tape.set(data.subarray(ob, ob + PROG), PROG);
  from.fill(0, 0, PROG); from.fill(1, PROG, TAPE);
  const steps = runTraced(tape, maxSteps, from);
  data.set(tape.subarray(0, PROG), oa);
  data.set(tape.subarray(PROG), ob);
  let fromB = 0, fromA = 0;
  for (let i = 0; i < PROG; i++) { if (from[i] === 1) fromB++; if (from[PROG + i] === 0) fromA++; }
  return steps * 4 + (fromB >= copyThreshold ? 1 : 0) + (fromA >= copyThreshold ? 2 : 0);
}

// ---------- family tree ----------
// A node is created when a program is overwritten by a copy of its neighbour.
// Every original random program starts as its own root (parent -1).
// Node ids always increase, so a parent's id is lower than its children's.
export class Tree {
  constructor(cap = 1 << 16) {
    this.size = 0;
    this.parent = new Int32Array(cap);
    this.born = new Int32Array(cap);    // epoch of the copy event
    this.gen = new Int32Array(cap);     // copy generations since the root
    this.hue = new Float32Array(cap);   // display colour, inherited with drift
  }
  grow() {
    const cap = this.parent.length * 2;
    for (const k of ["parent", "born", "gen", "hue"]) {
      const a = new this[k].constructor(cap); a.set(this[k]); this[k] = a;
    }
  }
  add(parent, born, hue) {
    if (this.size === this.parent.length) this.grow();
    const id = this.size++;
    this.parent[id] = parent;
    this.born[id] = born;
    this.gen[id] = parent < 0 ? 0 : this.gen[parent] + 1;
    this.hue[id] = ((hue % 360) + 360) % 360;
    return id;
  }
}

// Small integer hash, used only for colours so display never touches the simulation's RNG.
function hash32(x) {
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

// ---------- the soup ----------
export class Soup {
  // params: { W, H, seed, mutationRate, maxSteps, radius, copyThreshold }
  static fresh(params) {
    const s = new Soup(params);
    const rng = new Rng(params.seed);
    for (let i = 0; i < s.data.length; i++) s.data[i] = rng.u32() & 255;
    for (let i = 0; i < s.N; i++) s.node[i] = s.tree.add(-1, 0, (i * 137.508) % 360);
    s.rng = rng;
    return s;
  }

  constructor(params) {
    this.params = params;
    this.W = params.W; this.H = params.H; this.N = this.W * this.H;
    this.data = new Uint8Array(this.N * PROG);
    this.node = new Int32Array(this.N);
    this.act = new Uint16Array(this.N);       // steps in the last interaction
    this.tree = new Tree(this.N * 2);
    this.epoch = 0;
    this.serial = 0;                          // counts copy events, for colour drift
    this.rng = new Rng(params.seed);
    this.order = new Int32Array(this.N);
    this.taken = new Int32Array(this.N).fill(-1);
    this.tape = new Uint8Array(TAPE);
    this.from = new Uint8Array(TAPE);
    this.stats = { interactions: 0, steps: 0, copyEvents: 0 };
  }

  // One epoch: every program tries to pair with a random neighbour within `radius`
  // (toroidal grid), each pair runs once, then background mutation is applied.
  // Pairs are planned first, then run, then their lineage is recorded in plan order. Pairs never
  // share a program, so how they are run (one thread or many) cannot change the result.
  step() {
    const { W, H, N, rng, order, taken, params } = this;
    const R = params.radius, span = 2 * R + 1, ep = this.epoch;
    this.stats = { interactions: 0, steps: 0, copyEvents: 0 };
    if (!this.pairs) this.usePairBuffers(new Int32Array(N), new Int32Array(N >> 1), new Uint8Array(N >> 1));
    const pairs = this.pairs;

    for (let i = 0; i < N; i++) order[i] = i;
    for (let i = N - 1; i > 0; i--) { const j = rng.int(i + 1); const t = order[i]; order[i] = order[j]; order[j] = t; }

    let P = 0;
    for (let k = 0; k < N; k++) {
      const a = order[k];
      if (taken[a] === ep) continue;
      let dx = 0, dy = 0;
      while (dx === 0 && dy === 0) { dx = rng.int(span) - R; dy = rng.int(span) - R; }
      const x = (a % W + dx + W) % W, y = ((a / W | 0) + dy + H) % H, b = y * W + x;
      if (taken[b] === ep) continue;
      taken[a] = ep; taken[b] = ep;
      pairs[2 * P] = a; pairs[2 * P + 1] = b; P++;
    }

    this.runPairs(P);
    for (let k = 0; k < P; k++) this.record(pairs[2 * k], pairs[2 * k + 1], this.pairSteps[k], this.pairCopied[k]);

    // Background mutation: on average mutationRate of all bytes get a random value.
    const expected = this.data.length * params.mutationRate;
    let m = Math.floor(expected);
    if (rng.float() < expected - m) m++;
    for (let k = 0; k < m; k++) this.data[rng.int(this.data.length)] = rng.u32() & 255;

    this.epoch++;
    if (this.epoch % 64 === 0) this.compactTree();
  }

  // Where planned pairs and their results live. A parallel runner swaps in shared memory.
  usePairBuffers(pairs, steps, copied) { this.pairs = pairs; this.pairSteps = steps; this.pairCopied = copied; }

  // Runs pairs 0..P-1 on this thread. Replaced by a parallel runner in Node (see engine/parallel.js).
  runPairs(P) {
    const { data, pairs, pairSteps, pairCopied, tape, from, params } = this;
    for (let k = 0; k < P; k++) {
      const r = interactPair(data, pairs[2 * k], pairs[2 * k + 1], params.maxSteps, params.copyThreshold, tape, from);
      pairSteps[k] = r >>> 2; pairCopied[k] = r & 3;
    }
  }

  // Observers (optional, read-only): onCopy(cell, fromCell, node) after a program is overwritten
  // by a copy, onCompact(remap) after the tree is compacted (old node id -> new id, or -1).
  // They only watch; the simulation never depends on them.

  // Lineage: a half that was mostly copied over from its partner (see interactPair) joins its family.
  record(a, b, steps, copied) {
    this.act[a] = this.act[b] = Math.min(steps, 65535);
    this.stats.interactions++;
    this.stats.steps += steps;
    const na = this.node[a], nb = this.node[b];
    if (copied & 1) { this.node[a] = this.child(nb); if (this.onCopy) this.onCopy(a, b, this.node[a]); }
    if (copied & 2) { this.node[b] = this.child(na); if (this.onCopy) this.onCopy(b, a, this.node[b]); }
  }

  child(parent) {
    this.stats.copyEvents++;
    const s = ++this.serial;
    const drift = ((hash32(s) % 1000) / 1000 - 0.5) * 14;
    return this.tree.add(parent, this.epoch, this.tree.hue[parent] + drift);
  }

  // Drop nodes no living program descends from, and splice out dead nodes with a single
  // child (they carry no branching information). Roots are always kept.
  compactTree() {
    const t = this.tree, M = t.size, N = this.N;
    const live = new Int32Array(M), kids = new Int32Array(M), keep = new Uint8Array(M);
    for (let i = 0; i < N; i++) live[this.node[i]]++;
    for (let n = M - 1; n >= 0; n--) {
      if (live[n] > 0 || kids[n] > 0) { keep[n] = 1; if (t.parent[n] >= 0) kids[t.parent[n]]++; }
    }
    const remap = new Int32Array(M).fill(-1);
    const nt = new Tree(Math.max(1024, M));
    for (let n = 0; n < M; n++) {
      if (!keep[n]) continue;
      let p = t.parent[n];
      while (p >= 0 && live[p] === 0 && kids[p] === 1 && t.parent[p] >= 0) p = t.parent[p];
      const id = nt.size++;
      nt.parent[id] = p < 0 ? -1 : remap[p];
      nt.born[id] = t.born[n]; nt.gen[id] = t.gen[n]; nt.hue[id] = t.hue[n];
      remap[n] = id;
    }
    // Spliced nodes still need an id if a child points at them; they never do, by construction.
    for (let i = 0; i < N; i++) this.node[i] = remap[this.node[i]];
    this.tree = nt;
    if (this.onCompact) this.onCompact(remap);
  }

  // ---------- measurements (cheap; no compression, so usable in the browser) ----------
  census() {
    const t = this.tree, M = t.size, N = this.N;
    const live = new Int32Array(M), sub = new Int32Array(M), rootOf = new Int32Array(M);
    for (let i = 0; i < N; i++) live[this.node[i]]++;
    for (let n = 0; n < M; n++) rootOf[n] = t.parent[n] < 0 ? n : rootOf[t.parent[n]];
    for (let n = M - 1; n >= 0; n--) { sub[n] += live[n]; if (t.parent[n] >= 0) sub[t.parent[n]] += sub[n]; }

    let copied = 0;
    for (let i = 0; i < N; i++) if (t.parent[this.node[i]] >= 0) copied++;

    // Families: trees with at least 8 living members, the same threshold the picture uses.
    let families = 0, domRoot = -1, domSize = 0;
    for (let n = 0; n < M; n++) {
      if (t.parent[n] >= 0 || sub[n] < 2) continue;
      if (sub[n] >= 8) families++;
      if (sub[n] > domSize) { domSize = sub[n]; domRoot = n; }
    }
    // LUCA of the dominant family: the deepest node whose subtree holds the whole family.
    let luca = -1;
    if (domRoot >= 0) for (let n = domRoot; n < M; n++) if (rootOf[n] === domRoot && sub[n] === domSize) luca = n;

    return {
      epoch: this.epoch,
      copiedShare: copied / N,
      families,
      dominantShare: domSize / N,
      luca: luca < 0 ? null : {
        born: t.born[luca], gen: t.gen[luca], hue: Math.round(t.hue[luca]),
        isOriginal: t.parent[luca] < 0, alive: live[luca],
      },
      meanSteps: this.stats.interactions ? this.stats.steps / this.stats.interactions : 0,
      copyEvents: this.stats.copyEvents,
    };
  }

  // Shannon entropy of the byte distribution, in bits per byte.
  entropy() {
    const c = new Float64Array(256);
    for (let i = 0; i < this.data.length; i++) c[this.data[i]]++;
    let h = 0; const n = this.data.length;
    for (let k = 0; k < 256; k++) if (c[k]) { const p = c[k] / n; h -= p * Math.log2(p); }
    return h;
  }

  // A compact picture of the largest families' trees, small enough to store after every run.
  // For each of the `top` largest families (by living members), keep only lineages that hold
  // at least `frac` of the family: the root, the LUCA, branch points and tips. Chains between
  // them are spliced out; `gen` still tells how many copy generations each edge spans.
  // Nodes: [id, parent, born, gen, hue, sub (living descendants incl. itself), live].
  skeleton({ top = 8, frac = 0.01 } = {}) {
    const t = this.tree, M = t.size;
    const live = new Int32Array(M), sub = new Int32Array(M), rootOf = new Int32Array(M);
    for (let i = 0; i < this.N; i++) live[this.node[i]]++;
    for (let n = 0; n < M; n++) rootOf[n] = t.parent[n] < 0 ? n : rootOf[t.parent[n]];
    for (let n = M - 1; n >= 0; n--) { sub[n] += live[n]; if (t.parent[n] >= 0) sub[t.parent[n]] += sub[n]; }

    const roots = [];
    for (let n = 0; n < M; n++) if (t.parent[n] < 0 && sub[n] >= 2) roots.push(n);
    roots.sort((a, b) => sub[b] - sub[a] || a - b);

    const families = [];
    const qk = new Int32Array(M), near = new Int32Array(M);
    for (const r of roots.slice(0, top)) {
      const size = sub[r], thr = Math.max(2, Math.ceil(size * frac));
      // Qualifying nodes (sub >= thr) form a subtree containing r; count qualifying children.
      let luca = r;
      for (let n = r + 1; n < M; n++) {
        if (rootOf[n] !== r || sub[n] < thr) continue;
        qk[t.parent[n]]++;
        if (sub[n] === size) luca = n;
      }
      const nodes = [];
      for (let n = r; n < M; n++) {
        if (rootOf[n] !== r || sub[n] < thr) continue;
        const p = n === r ? -1 : near[t.parent[n]];
        if (n === r || n === luca || qk[n] !== 1) {
          nodes.push([n, p, t.born[n], t.gen[n], Math.round(t.hue[n]), sub[n], live[n]]);
          near[n] = n;
        } else near[n] = p;
      }
      for (let n = r; n < M; n++) if (rootOf[n] === r) qk[n] = 0;
      families.push({ root: r, size, luca, lucaBorn: t.born[luca], lucaGen: t.gen[luca], nodes });
    }
    return { epoch: this.epoch, N: this.N, families };
  }

  // Per-program family size, used for colouring.
  familySizes() {
    const t = this.tree, M = t.size;
    const live = new Int32Array(M), sub = new Int32Array(M), rootOf = new Int32Array(M);
    for (let i = 0; i < this.N; i++) live[this.node[i]]++;
    for (let n = 0; n < M; n++) rootOf[n] = t.parent[n] < 0 ? n : rootOf[t.parent[n]];
    for (let n = M - 1; n >= 0; n--) { sub[n] += live[n]; if (t.parent[n] >= 0) sub[t.parent[n]] += sub[n]; }
    const fam = new Int32Array(this.N);
    for (let i = 0; i < this.N; i++) fam[i] = sub[rootOf[this.node[i]]];
    return fam;
  }
}

// ---------- rendering to RGBA (shared by the PNG snapshots and the live view) ----------
function hsl(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

// Fills `out` (W*H*4 RGBA) with the base image and, if given, `glow` with only the living colours.
// Grey grain: programs that are no one's copy and have no copies. Colour: a family member.
export function paint(soup, out, glow, minFamily = 8) {
  const fam = soup.familySizes(), t = soup.tree, { data, node, act, N } = soup;
  for (let i = 0; i < N; i++) {
    const j = i * 4, o = i * PROG;
    const a = Math.min(1, Math.log2(1 + act[i]) / 13);
    if (fam[i] >= minFamily) {
      const [r, g, b] = hsl(t.hue[node[i]], 0.78, 0.56);
      const k = 0.35 + 0.65 * a;
      out[j] = r * k; out[j + 1] = g * k; out[j + 2] = b * k; out[j + 3] = 255;
      if (glow) { const gk = 0.2 + 0.8 * a; glow[j] = r * gk; glow[j + 1] = g * gk; glow[j + 2] = b * gk; glow[j + 3] = 255; }
    } else {
      const grain = (data[o] ^ data[o + 17] ^ data[o + 41]) & 63;
      const v = 14 + grain * 0.45 + a * 22;
      out[j] = v * 0.85; out[j + 1] = v * 0.95; out[j + 2] = v * 1.15 + 4; out[j + 3] = 255;
      if (glow) { glow[j] = glow[j + 1] = glow[j + 2] = 0; glow[j + 3] = 255; }
    }
  }
}
