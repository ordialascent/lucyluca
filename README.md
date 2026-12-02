# LucyLuca

A primordial soup of programs that never resets. We start with random noise and an
interaction rule, add ingredients slowly to the same world, and watch for life to appear, and for LUCA:
the last universal common ancestor of everything still alive.

## Era 0: Random programs

32,400 programs of 64 random bytes sit on a 240 × 135 grid (wrapping at the edges).
Each byte is either one of ten instructions of BFF, a Brainfuck variant where code and data
share the same tape, or a no-op. Every **epoch**:

1. Each program pairs with a random neighbour at most two cells away.
2. The two are joined into one 128-byte tape and run for up to 8,192 steps. They can read,
   overwrite and copy bytes anywhere on the tape, including each other's code.
3. The tape is split back into two programs.
4. Background mutation sets about 0.024% of all bytes to random values.

There is no fitness function and nothing is told to copy. In the original experiment
([Agüera y Arcas et al., 2024](https://arxiv.org/abs/2406.19108)) self-copying programs
appear anyway and take over. Era 0 asks whether that happens here, and what the family tree
looks like when it does.

**Family tree.** After each run, a program that changed and now mostly matches its partner's
old code (at least 48 of 64 bytes, and closer to the partner than to its own old self) is
recorded as a copy of that partner. That gives every program a lineage. **LUCA** is the most
recent ancestor shared by every member of the largest family.

**Vital signs.** The share of the soup that is a copy, the number of families, and
*high-order entropy* (Shannon entropy minus compressed bits per byte). Random noise scores
near 0 and a soup taken over by copies scores high.

## Eras

Each ingredient is added only after the previous era has levelled off.

| Era | Ingredient | Question |
|---|---|---|
| 0 | Random programs on a grid | Do copiers appear on their own? |
| 1 | Energy: instructions cost energy, supplied by drifting vents | Do copiers survive real costs? |
| 2 | Conserved raw material | Do eating and recycling appear? |
| 3 | The melt: the grid becomes drifting particles that collide and bond | Do structures form? |
| 4 | Membranes | Do closed loops protect what's inside? |
| 5 | Two molecule roles | Does a genome/enzyme split appear? |

Within an era the rules, parameters and seed are frozen (`eras/era-N.json`). A new era
changes the rules of the world as it is and never starts over.

## Runs

The world is one continuous run that is never reset. It advances in **runs**: each run
continues from the latest checkpoint until a milestone fires for the first time or its time
budget is spent, whichever comes first. Where a run stops is only a bookmark: the world is
deterministic, so any sequence of runs gives exactly the same history (a test checks this).

`.github/workflows/run.yml` keeps the world going on its own: a run that ends on its time
budget starts the next one, and a milestone pauses the chain until someone starts the next run
(Actions → Run the soup). Each run:

1. Tests the engine.
2. Fetches the latest checkpoint from the `state` branch. That branch holds a single commit,
   replaced after every run, so the repository doesn't grow by megabytes each time.
3. Runs the soup (`sim/run.js`). It measures every 128 epochs, checks the milestones there,
   and stops at the first one that fires or when the budget is spent.
4. Records measurements (`data/metrics.jsonl`, every 4,096 epochs plus each milestone and the
   end of the run), snapshots (`data/snapshots/`, every 65,536 epochs and at the end of the
   run), the run summary (`data/runs.json`), the family trees at the end of the run
   (`data/trees/`, reduced to the root, LUCA, branch points and tips of each large family) and
   milestones (`data/events.json`, detected by code against criteria fixed in advance).
5. Commits the records, saves the checkpoint and deploys the site (`.github/workflows/site.yml`,
   which also runs when the record or the site changes on `main`).

The lab notebook (`data/notebook/run-NNNN.md`) describes each run in plain words.
Every change to the world's rules is listed with its epoch in `data/interventions.json` and
shown on the site.

**Determinism.** The engine is integer-only with a seeded random generator whose state is
saved in the checkpoint. The live view on the site continues from the latest checkpoint
in your browser, using the same code, so it shows exactly what the next run will
compute.

**Speed.** A run spreads each epoch's interactions over all CPU cores
(`engine/parallel.js`). Pairs never share a program and family-tree updates are still
applied in a fixed order, so the result is bit-for-bit the same as on one thread
(`--threads 1`); a test checks this.

## Local use

```sh
npm test                       # engine tests
node sim/run.js --max-epochs 512   # a short run into ./state and ./data
npm run serve                  # build _site and serve it at http://localhost:8000
```

To reset local experiments: `git checkout data && rm -rf state`.

## Tracing an origin

```sh
node sim/origin.js                 # where did the "First family" begin?
node sim/origin.js --epoch 40960   # or: the largest family at any epoch
```

Replays the era from its seed to the given epoch while watching every copy event, then reports
the largest family's last common ancestor: the epoch and grid cell where it was made, the
neighbour it was copied from, its 64 bytes as BFF code, and the first copy made from it whose
line is still alive. The replay is checked against `data/metrics.jsonl` at that epoch and
refuses to report if it does not match. Tracing only watches; it never changes the run.

## Layout

- `engine/`: the simulation, shared by Node and the browser (`bff.js`, `checkpoint.js`,
  `origin.js`), plus the Node-only multi-core runner (`parallel.js`, `parallel-worker.js`)
- `sim/`: the runner, origin tracer, PNG writer and site builder
- `site/`: the GitHub Pages front end (live view runs in a Web Worker)
- `eras/`: frozen parameters for each era
- `data/`: the public record
