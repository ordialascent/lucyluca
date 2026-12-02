// Family census: how many living programs belong to each family, named by the original program
// the family descends from. Only watches the soup, so recording it can never change the world.
//
// A family is every living program descended from one original (root) program. The soup's tree
// renumbers its nodes as it is compacted, so node ids cannot name a family across time. Instead,
// each root is matched back to its original grid cell:
//   - roots are only ever created at epoch 0, in cell order, and compaction keeps their order;
//   - each original gets a fixed display hue, (cell * 137.508) mod 360, stored as a float32.
// A hue narrows a root down to one cell, or to a few cells that happen to share a hue. The roots
// on either side, which keep increasing cell numbers, settle those few. If a root still cannot be
// placed (which needs several rare coincidences), it is reported as origin -1, never guessed.

const hueCache = new Map();   // N -> Map(hue -> ascending cells)
function cellsByHue(N) {
  let m = hueCache.get(N);
  if (m) return m;
  m = new Map();
  const h = new Float32Array(1);
  for (let i = 0; i < N; i++) {
    h[0] = ((((i * 137.508) % 360) % 360) + 360) % 360;   // exactly as Soup.fresh + Tree.add store it
    const k = h[0];
    if (m.has(k)) m.get(k).push(i); else m.set(k, [i]);
  }
  hueCache.set(N, m);
  return m;
}

// For every root node in the tree, the original cell it started in (or -1). Returns Map(node -> cell).
export function rootOrigins(tree, N) {
  const byHue = cellsByHue(N), roots = [], cands = [];
  for (let n = 0; n < tree.size; n++) if (tree.parent[n] < 0) { roots.push(n); cands.push(byHue.get(tree.hue[n]) || []); }
  const cell = roots.map((_, i) => (cands[i].length === 1 ? cands[i][0] : -1));
  // Settle shared hues between the nearest placed roots on either side (cells strictly increase).
  for (let i = 0; i < roots.length; i++) {
    if (cell[i] >= 0 || !cands[i].length) continue;
    let lo = -1, hi = Infinity;
    for (let j = i - 1; j >= 0; j--) if (cell[j] >= 0) { lo = cell[j]; break; }
    for (let j = i + 1; j < roots.length; j++) if (cell[j] >= 0) { hi = cell[j]; break; }
    const fit = cands[i].filter((c) => c > lo && c < hi);
    if (fit.length === 1) cell[i] = fit[0];
  }
  const out = new Map();
  roots.forEach((n, i) => out.set(n, cell[i]));
  return out;
}

// One line of the family record. Families of at least `min` programs are listed by size (up to
// `top` of them) as [origin cell, programs, hue]; the rest are summed.
export function familyCensus(soup, { top = 16, min = 8 } = {}) {
  const t = soup.tree, M = t.size, N = soup.N;
  const rootOf = new Int32Array(M);
  for (let n = 0; n < M; n++) rootOf[n] = t.parent[n] < 0 ? n : rootOf[t.parent[n]];
  const size = new Int32Array(M), hx = new Float64Array(M), hy = new Float64Array(M);
  let copies = 0;
  for (let i = 0; i < N; i++) {
    const nd = soup.node[i], r = rootOf[nd];
    if (t.parent[nd] >= 0) copies++;
    size[r]++;
    const a = (t.hue[nd] * Math.PI) / 180;
    hx[r] += Math.cos(a); hy[r] += Math.sin(a);
  }
  const big = [];
  let small = 0, smallFamilies = 0;
  for (let r = 0; r < M; r++) {
    if (t.parent[r] >= 0 || size[r] < 2) continue;
    if (size[r] >= min) big.push(r); else { small += size[r]; smallFamilies++; }
  }
  big.sort((a, b) => size[b] - size[a] || a - b);
  const origins = rootOrigins(t, N);
  const hue = (r) => Math.round((((Math.atan2(hy[r], hx[r]) * 180) / Math.PI) + 360) % 360);
  const rest = big.slice(top);
  return {
    epoch: soup.epoch,
    copies,
    families: big.length + smallFamilies,
    top: big.slice(0, top).map((r) => [origins.get(r), size[r], hue(r)]),
    others: [rest.length, rest.reduce((s, r) => s + size[r], 0)],
    small: [smallFamilies, small],
  };
}
