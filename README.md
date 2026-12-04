# LucyLuca

A soup of random programs that runs live, with no goal. We watch whether something starts
copying itself, whether it grows more complex, and what it turns into. When the world goes
quiet for good, it branches into a parallel universe with one thing changed.

Live at **https://ordialascent.github.io/lucyluca/**

## The soup

32,400 programs of 64 random bytes sit on a 240 × 135 grid whose edges wrap around. Each byte
is one of the ten instructions of BFF, a Brainfuck variant where code and data share one tape,
or a no-op. Every **epoch**:

1. Each program pairs with a random neighbour at most two cells away.
2. The two are joined into one 128-byte tape and run for up to 8,192 steps. They can read,
   overwrite and copy bytes anywhere on the tape, including each other's code.
3. The tape is split back into two programs.
4. Background mutation sets about 0.024% of all bytes to random values.

There is no fitness function, no energy and nothing that rewards copying. The recipe comes from
[Agüera y Arcas et al., 2024](https://arxiv.org/abs/2406.19108). The laws of each universe are in
[`data/world.json`](data/world.json).

**Families.** When a program changes and now mostly matches its partner's old code (at least 48
of 64 bytes, and closer to the partner than to its own old self), it is recorded as a copy of
that partner. That gives every program a lineage; a family is everything descended from one
original program, counted from 8 living members up.

**Strains.** Programs grouped by what they are, whatever their ancestry: the same sequence of
instructions, ignoring the no-op bytes in between. Programs with fewer than 8 instructions belong
to no strain (a random program has about 2.5), and strains are counted from 8 members up
(`engine/strains.js`).

## Live, for everyone at once

The world plays at a fixed pace from its launch: **2 epochs per second**. Every moment in real
time has exactly one epoch, so everyone watching sees the same thing.

Computing the soup takes far more than a phone can do (up to a third of a second per epoch on a
laptop once copiers fill it), so browsers never compute it. Twice a day, `sim/top-up.sh` tops
the world up to about 40 hours ahead of the live moment and records it as a
**stream**: the picture, epoch by epoch, stored as the cells that changed. The page plays that
stream in step with the clock. When it loads, it replays the last two minutes quickly and then
switches to live.

The world is deterministic: the same laws, seed and checkpoint always give the same future. Where
a computation stops never matters (a test checks this), and any moment can be recomputed exactly
from the nearest checkpoint.

## What gets recorded

| File | What it holds |
|---|---|
| `data/world.json` | Launch time, pace, and every universe with its laws |
| `data/vitals.jsonl` | Vital signs every 256 epochs: share of copies, families, largest family, strains, distinct programs, high-order entropy, steps per encounter, the five largest families |
| `data/strains.jsonl` | The five largest strains every 2,400 epochs, with one member's code |
| `data/strains-backfill.jsonl` | The same, once an hour, for epochs 0–72,000 (computed before strains were recorded) |
| `data/lineage.json` | Families and the big branches inside them, every hour, with their most common strain (`engine/lineage.js`, from the hourly checkpoints) |
| `data/specimens.json` | Programs picked and described for the Strain specimens section |
| `data/display.json` | The order of the vital signs on the site, most relevant first |
| `data/flags.jsonl` | Sudden changes in the vital signs, raised by code (`sim/detect.js`) |
| `data/timeline.json` | Events, milestones and branches, as shown on the site |
| `data/eras.json` | Eras, drawn in hindsight and redrawn when the bigger picture changes |
| `data/moments/` | Pictures and short replays of moments on the timeline |
| branch `state` | The frontier checkpoint, hourly checkpoints for the last three days, and the stream |

**High-order entropy** is Shannon entropy minus compressed bits per byte. Random noise scores
near 0; a soup taken over by copies of a few programs scores high.

**Flags are not results.** They point at moments worth replaying. Whether a moment is an event,
a milestone or nothing is judged afterwards, and the reasons are written into its timeline entry.

## Branches

If nothing interesting happens for a day, the world is computed three days further ahead. If
that shows nothing either, the world branches: from a moment just ahead of the live one, a new
universe continues with one law changed. The old universe stops there and is kept. A branch is
a new entry in `data/world.json` and on the timeline, with the reason for the change.

## Running it yourself

```sh
npm test
node sim/advance.js --ahead-hours 1        # compute the world (writes data/ and state/)
sim/top-up.sh 40                           # top the live world up to 40h ahead and publish it (needs push access)
node sim/moment.js --id my-moment --from 1000 --at 1100 --to 1200   # picture + replay of a moment
npm run serve                              # build _site/ and serve it on :8000
```
