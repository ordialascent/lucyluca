// Runs a Soup's interactions on several threads (Node only). The soup's bytes and the planned
// pairs move into shared memory; each epoch the worker threads take pairs in chunks and run them.
// Pairs never share a program and lineage is still recorded in plan order on the main thread,
// so the result is bit-for-bit the same as running on one thread.
import os from "node:os";
import { Worker } from "node:worker_threads";

const CHUNK = 64;          // pairs a worker claims at a time
// control: [0] generation (bumped to start an epoch), [1] pairs to run, [2] next free pair, [3] workers done

export function attachParallel(soup, threads = os.availableParallelism()) {
  if (threads < 2) return { threads: 1, close() {} };
  const N = soup.N;
  const shared = (Type, n) => new Type(new SharedArrayBuffer(n * Type.BYTES_PER_ELEMENT));
  const data = shared(Uint8Array, soup.data.length); data.set(soup.data); soup.data = data;
  soup.usePairBuffers(shared(Int32Array, N), shared(Int32Array, N >> 1), shared(Uint8Array, N >> 1));
  const control = shared(Int32Array, 4);
  const { maxSteps, copyThreshold } = soup.params;

  const workers = [];
  for (let i = 0; i < threads; i++) {
    workers.push(new Worker(new URL("./parallel-worker.js", import.meta.url), {
      workerData: { data, pairs: soup.pairs, steps: soup.pairSteps, copied: soup.pairCopied, control, gen: Atomics.load(control, 0), maxSteps, copyThreshold, chunk: CHUNK },
    }));
  }
  let failure = null;
  for (const w of workers) { w.on("error", (e) => { failure = e; }); w.unref(); }

  soup.runPairs = (P) => {
    Atomics.store(control, 1, P);
    Atomics.store(control, 2, 0);
    Atomics.store(control, 3, 0);
    Atomics.add(control, 0, 1);
    Atomics.notify(control, 0);
    for (;;) {
      const done = Atomics.load(control, 3);
      if (done === threads) break;
      if (failure) throw failure;
      Atomics.wait(control, 3, done, 1000);
    }
  };

  return { threads, close: () => Promise.all(workers.map((w) => w.terminate())) };
}
