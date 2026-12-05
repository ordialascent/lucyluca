// The broadcast: what the live view shows, recorded epoch by epoch so a browser only has to
// display it, never compute it. Shared by Node (recording) and browsers (playback).
//
// Each cell of the picture is one byte:
//   0..62    a program that belongs to no family: grey grain, fixed for each lineage, so it
//            only changes where a program is overwritten
//   63       this cell was taken over by another family in this epoch (a brief flash)
//   64..255  a family member: its family's colour, in 192 hue steps, with a fixed per-cell grain
// Copies inside a family are far too frequent to draw one by one (most cells are overwritten
// every few epochs), so the picture shows which family holds each cell, and flashes where a
// family takes a cell from another.
//
// A chunk covers `count` consecutive epochs starting at `from`. Frame 0 is the whole picture at
// `from`; every later frame lists only the cells that changed since the frame before.
// Binary layout (gzip is done by the caller):
//   "LLST" | u32 version | u32 headerBytes | header JSON | keyframe (N bytes) |
//   per later frame: u32 changes | changes × (u16 or u32 cell, u8 code)
// The header carries the per-frame vital signs, so the live numbers need no extra request.

const VERSION = 1;
export const FAMILY_MIN = 8;          // smaller groups are drawn as grain, as in the snapshots

// flashed: optional list of cells taken over by another family in the last epoch (see watchFamilies).
export function cellCodes(soup, out = new Uint8Array(soup.N), flashed = null) {
  const fam = soup.familySizes(), t = soup.tree, { node, N } = soup, M = t.size;
  const rootHue = new Float32Array(M);
  for (let n = 0; n < M; n++) rootHue[n] = t.parent[n] < 0 ? t.hue[n] : rootHue[t.parent[n]];
  for (let i = 0; i < N; i++) {
    if (fam[i] >= FAMILY_MIN) out[i] = 64 + (((((rootHue[node[i]] % 360) / 360) * 192) | 0) + TEXTURE[i % TEXTURE.length] + 192) % 192;
    else out[i] = grain(t.hue[node[i]]);
  }
  if (flashed) for (const i of flashed) out[i] = 63;
  return out;
}
// A fixed grain over the family colours, one or two hue steps either way, so a field of one
// family still reads as a living surface.
const TEXTURE = Int8Array.from({ length: 4099 }, (_, i) => { let x = Math.imul(i ^ 0x9e3779b9, 0x45d9f3b); x ^= x >>> 15; return ((x >>> 0) % 5) - 2; });

// Watches copies and calls flash(cell) when a copy moves a cell into another family.
export function watchFamilies(soup, flash) {
  const t = soup.tree, M = t.size, rootHue = new Float32Array(M), fam = new Float32Array(soup.N);
  for (let n = 0; n < M; n++) rootHue[n] = t.parent[n] < 0 ? t.hue[n] : rootHue[t.parent[n]];
  for (let i = 0; i < soup.N; i++) fam[i] = rootHue[soup.node[i]];
  soup.onCopy = (cell, from) => { if (fam[cell] !== fam[from]) flash(cell); fam[cell] = fam[from]; };
}
const F32 = new Float32Array(1), U32 = new Uint32Array(F32.buffer);
function grain(h) {
  F32[0] = h; let x = U32[0];
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) % 63;
}

// Vital signs of one frame, compact. luca: [born, gen, hue] of the largest family's LUCA, or null.
export function frameVitals(census) {
  const l = census.luca;
  return [
    Math.round(census.copiedShare * 1e5), census.families, Math.round(census.dominantShare * 1e5),
    Math.round(census.meanSteps), l ? [l.born, l.gen, l.hue] : null,
  ];
}
export const readVitals = (v, epoch) => ({
  epoch, copiedShare: v[0] / 1e5, families: v[1], dominantShare: v[2] / 1e5, meanSteps: v[3],
  luca: v[4] ? { born: v[4][0], gen: v[4][1], hue: v[4][2] } : null,
});

export class ChunkWriter {
  // strains: the largest strains at `from` (see engine/strains.js), shown as specimens.
  constructor({ from, W, H, universe = 0, strains = [] }) {
    this.from = from; this.W = W; this.H = H; this.N = W * H; this.universe = universe; this.strains = strains;
    this.idx = this.N > 65536 ? 4 : 2;
    this.prev = null; this.parts = []; this.vitals = []; this.count = 0;
  }
  // Add the next frame: the picture codes and the census of the soup at that epoch.
  add(codes, census) {
    if (!this.prev) { this.parts.push(codes.slice()); this.prev = codes.slice(); }
    else {
      const prev = this.prev, changed = [];
      for (let i = 0; i < this.N; i++) if (codes[i] !== prev[i]) { changed.push(i); prev[i] = codes[i]; }
      const buf = new Uint8Array(4 + changed.length * (this.idx + 1)), dv = new DataView(buf.buffer);
      dv.setUint32(0, changed.length, true);
      let o = 4;
      for (const i of changed) {
        if (this.idx === 2) dv.setUint16(o, i, true); else dv.setUint32(o, i, true);
        buf[o + this.idx] = codes[i]; o += this.idx + 1;
      }
      this.parts.push(buf);
    }
    this.vitals.push(frameVitals(census));
    this.count++;
  }
  bytes() {
    const header = new TextEncoder().encode(JSON.stringify({
      from: this.from, count: this.count, W: this.W, H: this.H, idx: this.idx, universe: this.universe, vitals: this.vitals, strains: this.strains,
    }));
    let size = 12 + header.length;
    for (const p of this.parts) size += p.length;
    const out = new Uint8Array(size), dv = new DataView(out.buffer);
    out.set([76, 76, 83, 84], 0); dv.setUint32(4, VERSION, true); dv.setUint32(8, header.length, true);
    out.set(header, 12);
    let o = 12 + header.length;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

// Reads a chunk for playback. seek(k) gives the picture at frame k; moving forward is cheap.
export class ChunkReader {
  constructor(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== "LLST") throw new Error("Not a stream chunk");
    if (dv.getUint32(4, true) !== VERSION) throw new Error("Unsupported stream version");
    const hl = dv.getUint32(8, true);
    this.header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hl)));
    const { W, H, count, idx } = this.header;
    this.from = this.header.from; this.count = count; this.W = W; this.H = H; this.N = W * H; this.idx = idx;
    this.bytes = bytes; this.dv = dv;
    let o = 12 + hl;
    this.key = bytes.subarray(o, o + this.N); o += this.N;
    this.offsets = new Uint32Array(count);
    for (let k = 1; k < count; k++) { this.offsets[k] = o; o += 4 + dv.getUint32(o, true) * (idx + 1); }
    this.codes = this.key.slice(); this.at = 0;
  }
  vitals(k) { return readVitals(this.header.vitals[k], this.from + k); }
  seek(k) {
    k = Math.max(0, Math.min(this.count - 1, k));
    if (k < this.at) { this.codes.set(this.key); this.at = 0; }
    const { dv, idx, codes } = this;
    while (this.at < k) {
      let o = this.offsets[++this.at];
      const n = dv.getUint32(o, true); o += 4;
      for (let j = 0; j < n; j++, o += idx + 1) codes[idx === 2 ? dv.getUint16(o, true) : dv.getUint32(o, true)] = this.bytes[o + idx];
    }
    return codes;
  }
}

// Colours for a picture: base image and glow (family members only), as in the snapshots.
function hsl(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
const PALETTE = new Uint8Array(256 * 3), GLOW = new Uint8Array(256 * 3);
for (let c = 0; c < 256; c++) {
  if (c < 63) { const v = 18 + c * 0.5; PALETTE.set([v * 0.85, v * 0.95, v * 1.15 + 4], c * 3); }
  else if (c === 63) { PALETTE.set([235, 240, 245], c * 3); GLOW.set([200, 210, 220], c * 3); }
  else {
    const [r, g, b] = hsl(((c - 64) + 0.5) / 192 * 360, 0.78, 0.56);
    PALETTE.set([r * 0.9, g * 0.9, b * 0.9], c * 3); GLOW.set([r * 0.8, g * 0.8, b * 0.8], c * 3);
  }
}
export function colourise(codes, rgba, glow) {
  for (let i = 0, n = codes.length; i < n; i++) {
    const c = codes[i] * 3, j = i * 4;
    rgba[j] = PALETTE[c]; rgba[j + 1] = PALETTE[c + 1]; rgba[j + 2] = PALETTE[c + 2]; rgba[j + 3] = 255;
    if (glow) { glow[j] = GLOW[c]; glow[j + 1] = GLOW[c + 1]; glow[j + 2] = GLOW[c + 2]; glow[j + 3] = 255; }
  }
}
