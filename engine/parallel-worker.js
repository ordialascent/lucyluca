// Worker thread for engine/parallel.js: waits for an epoch, runs claimed pairs, reports done.
import { workerData } from "node:worker_threads";
import { interactPair, TAPE } from "./bff.js";

const { data, pairs, steps, copied, control, maxSteps, copyThreshold, chunk } = workerData;
const tape = new Uint8Array(TAPE), before = new Uint8Array(TAPE);
let gen = workerData.gen;

for (;;) {
  Atomics.wait(control, 0, gen);
  gen = Atomics.load(control, 0);
  const P = Atomics.load(control, 1);
  for (;;) {
    const start = Atomics.add(control, 2, chunk);
    if (start >= P) break;
    const end = Math.min(P, start + chunk);
    for (let k = start; k < end; k++) {
      const r = interactPair(data, pairs[2 * k], pairs[2 * k + 1], maxSteps, copyThreshold, tape, before);
      steps[k] = r >>> 2; copied[k] = r & 3;
    }
  }
  Atomics.add(control, 3, 1);
  Atomics.notify(control, 3);
}
