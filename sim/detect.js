// Flags: sudden changes in the vital signs, raised by code while the world is computed.
// A flag is not a result. It only points a person at a moment worth replaying; whether it is an
// event, a milestone or nothing is judged afterwards and written down with the reasons.
//
// Each check compares the newest measurement with the one `lag` measurements earlier.

const LAG = 8;   // measurements; with one every 256 epochs that is 2,048 epochs

const CHECKS = [
  { id: "copies-jump", test: (a, b) => Math.abs(b.copiedShare - a.copiedShare) >= 0.05,
    text: (a, b) => `Share of copies went from ${pct(a.copiedShare)} to ${pct(b.copiedShare)}.` },
  { id: "entropy-jump", test: (a, b) => Math.abs(b.highOrderEntropy - a.highOrderEntropy) >= 0.5,
    text: (a, b) => `High-order entropy went from ${a.highOrderEntropy.toFixed(2)} to ${b.highOrderEntropy.toFixed(2)} bits per byte.` },
  { id: "steps-change", test: (a, b) => a.meanSteps >= 50 && (b.meanSteps >= a.meanSteps * 1.5 || b.meanSteps <= a.meanSteps / 1.5),
    text: (a, b) => `Programs now run ${b.meanSteps} steps per encounter, ${b.meanSteps > a.meanSteps ? "up" : "down"} from ${a.meanSteps}.` },
  { id: "families-change", test: (a, b) => Math.max(a.families, b.families) >= 20 && (b.families >= a.families * 1.5 || b.families <= a.families / 1.5),
    text: (a, b) => `Families went from ${a.families} to ${b.families}.` },
  { id: "new-leader", test: (a, b) => b.leader != null && a.leader != null && b.leader !== a.leader && b.dominantShare >= 0.01,
    text: (a, b) => `A different family now leads: the one from cell ${b.leader} (${pct(b.dominantShare)} of the soup).` },
  { id: "new-ancestor", test: (a, b) => a.luca && b.luca && b.dominantShare >= 0.05 && a.leader === b.leader && a.luca.born !== b.luca.born,
    text: (a, b) => `The largest family's last common ancestor moved from epoch ${a.luca.born} to epoch ${b.luca.born}.` },
  { id: "strains-change", test: (a, b) => Math.max(a.strains ?? 0, b.strains ?? 0) >= 10 && (b.strains >= a.strains * 1.5 || b.strains <= a.strains / 1.5),
    text: (a, b) => `Strains went from ${a.strains} to ${b.strains}.` },
  { id: "distinct-rise", test: (a, b) => a.distinct && b.distinct >= a.distinct * 1.25 && a.distinct < 0.9 * b.N,
    text: (a, b) => `Distinct programs rose from ${a.distinct} to ${b.distinct}.` },
  { id: "first-strain", test: (a, b, seen) => !seen.has("first-strain") && b.strains >= 1,
    text: () => `For the first time, at least 8 programs share the same code.` },
  { id: "first-family", test: (a, b, seen) => !seen.has("first-family") && b.dominantShare * b.N >= 8,
    text: (a, b) => `For the first time, a family has at least 8 living members.` },
];
const pct = (x) => (x * 100).toFixed(x < 0.1 ? 2 : 1) + "%";

// history: recent measurements, oldest first, newest last. seen: ids that already fired once
// (only used for one-time checks). Returns the flags for the newest measurement.
export function detect(history, seen) {
  const b = history[history.length - 1], a = history[Math.max(0, history.length - 1 - LAG)];
  if (!a || a === b) return [];
  const out = [];
  for (const c of CHECKS) {
    if (!c.test(a, b, seen)) continue;
    // A change that is still unfolding would raise the same flag at every measurement: only
    // raise it again once the previous measurement no longer showed it.
    const p = history[history.length - 2], pa = history[Math.max(0, history.length - 2 - LAG)];
    if (!c.id.startsWith("first-") && p && pa && p !== pa && c.test(pa, p, seen)) continue;
    seen.add(c.id);
    out.push({ epoch: b.epoch, id: c.id, text: c.text(a, b) });
  }
  return out;
}
export const HISTORY = LAG + 2;
