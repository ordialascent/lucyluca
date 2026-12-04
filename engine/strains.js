// Strains: programs grouped by what they are, whatever their ancestry.
// A program's strain is its sequence of instructions, ignoring the no-op bytes in between:
// two programs that would do the same thing step for step belong to the same strain, even if
// they come from different families. Programs with fewer than MIN_OPS instructions carry too
// little code to be anything (a random program has about 2.5) and belong to no strain.
// Only counts; it never changes the world.
import { PROG, OPS } from "./bff.js";

const IS_OP = new Uint8Array(256);
for (const b of Object.values(OPS)) IS_OP[b] = 1;
export const MIN_OPS = 8;

// Two independent 32-bit hashes, joined: collisions among 32,400 programs are vanishingly rare.
function key(data, o, opsOnly) {
  let h1 = 0x811c9dc5, h2 = 0x9747b28c, n = 0;
  for (let k = 0; k < PROG; k++) {
    const b = data[o + k];
    if (opsOnly && !IS_OP[b]) continue;
    h1 = Math.imul(h1 ^ b, 16777619);
    h2 = Math.imul(h2 ^ b, 0x5bd1e995); h2 ^= h2 >>> 15;
    n++;
  }
  return opsOnly && n < MIN_OPS ? null : `${h1 >>> 0}:${h2 >>> 0}:${n}`;
}

// distinct: how many different programs exist (byte for byte).
// strains: how many strains have at least `min` members; largest: share of the largest strain.
// top: the `top` largest strains as { id, count, code }: a stable id (the same instructions always
// give the same id) and one member's 64 bytes in hex, as a sample of what the strain looks like.
export function strainCensus(soup, { min = 8, top = 0 } = {}) {
  const exact = new Set(), strains = new Map(), first = new Map();
  for (let i = 0; i < soup.N; i++) {
    const o = i * PROG;
    exact.add(key(soup.data, o, false));
    const s = key(soup.data, o, true);
    if (!s) continue;
    strains.set(s, (strains.get(s) || 0) + 1);
    if (!first.has(s)) first.set(s, i);
  }
  let count = 0, largest = 0;
  for (const n of strains.values()) { if (n >= min) count++; if (n > largest) largest = n; }
  const out = { distinct: exact.size, strains: count, largestStrain: largest / soup.N };
  if (top) {
    out.top = [...strains.entries()].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, top)
      .map(([k, n]) => {
        const o = first.get(k) * PROG;
        return { id: strainId(k), count: n, code: Array.from(soup.data.subarray(o, o + PROG), (b) => b.toString(16).padStart(2, "0")).join("") };
      });
  }
  return out;
}
const strainId = (k) => (+k.split(":")[0]).toString(16).padStart(8, "0");

// The strain id of the program at byte offset `o`, as in strainCensus, or null if it has too few
// instructions to belong to a strain.
export function strainOf(data, o) {
  const k = key(data, o, true);
  return k ? strainId(k) : null;
}
