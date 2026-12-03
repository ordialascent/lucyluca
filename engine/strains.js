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
export function strainCensus(soup, { min = 8 } = {}) {
  const exact = new Set(), strains = new Map();
  for (let i = 0; i < soup.N; i++) {
    const o = i * PROG;
    exact.add(key(soup.data, o, false));
    const s = key(soup.data, o, true);
    if (s) strains.set(s, (strains.get(s) || 0) + 1);
  }
  let count = 0, largest = 0;
  for (const n of strains.values()) { if (n >= min) count++; if (n > largest) largest = n; }
  return { distinct: exact.size, strains: count, largestStrain: largest / soup.N };
}
