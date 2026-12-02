// Binary checkpoint of a Soup: everything needed to continue the run exactly.
// Layout: "LUCA" | u32 version | u32 headerBytes | header JSON | padding to 4 |
//         data (N*64) | node Int32[N] | act Uint16[N] (padded) | parent, born, gen Int32[M] | hue Float32[M]
// Compression (gzip) is done by the caller: zlib in Node, DecompressionStream in browsers.
import { Soup, Tree, Rng, PROG } from "./bff.js";

const VERSION = 1;
const pad4 = (n) => (n + 3) & ~3;

export function encode(soup, extra = {}) {
  const t = soup.tree, N = soup.N, M = t.size;
  const header = new TextEncoder().encode(JSON.stringify({
    ...extra, params: soup.params, epoch: soup.epoch, serial: soup.serial, rng: soup.rng.s, treeSize: M,
  }));
  const parts = [
    soup.data, new Uint8Array(soup.node.buffer, 0, N * 4), new Uint8Array(soup.act.buffer, 0, N * 2),
    new Uint8Array(t.parent.buffer, 0, M * 4), new Uint8Array(t.born.buffer, 0, M * 4),
    new Uint8Array(t.gen.buffer, 0, M * 4), new Uint8Array(t.hue.buffer, 0, M * 4),
  ];
  let size = pad4(12 + header.length);
  for (const p of parts) size += pad4(p.length);
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  out.set([76, 85, 67, 65], 0); dv.setUint32(4, VERSION, true); dv.setUint32(8, header.length, true);
  out.set(header, 12);
  let off = pad4(12 + header.length);
  for (const p of parts) { out.set(p, off); off += pad4(p.length); }
  return out;
}

export function decode(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "LUCA") throw new Error("Not a LUCA checkpoint");
  const version = dv.getUint32(4, true);
  if (version !== VERSION) throw new Error(`Unsupported checkpoint version ${version}`);
  const hl = dv.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hl)));
  const soup = new Soup(header.params);
  const N = soup.N, M = header.treeSize;
  let off = pad4(12 + hl);
  const take = (len) => { const s = bytes.slice(off, off + len); off += pad4(len); return s; };
  soup.data.set(take(N * PROG));
  soup.node = new Int32Array(take(N * 4).buffer);
  soup.act = new Uint16Array(take(N * 2).buffer);
  const t = new Tree(Math.max(1024, M));
  t.parent.set(new Int32Array(take(M * 4).buffer));
  t.born.set(new Int32Array(take(M * 4).buffer));
  t.gen.set(new Int32Array(take(M * 4).buffer));
  t.hue.set(new Float32Array(take(M * 4).buffer));
  t.size = M;
  soup.tree = t;
  soup.epoch = header.epoch;
  soup.serial = header.serial;
  soup.rng = new Rng(header.rng);
  return { soup, header };
}
