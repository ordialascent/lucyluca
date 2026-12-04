#!/usr/bin/env bash
# Tops the world up and publishes it, from any machine with Node, git and push access.
#
#   sim/top-up.sh [ahead-hours] [slice-minutes]      (defaults: 40 hours, 30 minutes)
#
# Continues the world from the frontier on the `state` branch to `ahead-hours` past now, in slices.
# After each slice it publishes: the state (frontier, checkpoints, stream) to `state` as a single
# commit, the record (data/vitals.jsonl, flags.jsonl, strains.jsonl, lineage.json) to main, which deploys the site.
# Only the missing part is computed, so a machine that computed a lot last time has less to do.
# Run it from a clean checkout of main; it works in a temporary directory and leaves yours alone.
set -euo pipefail
AHEAD="${1:-40}"
SLICE="${2:-30}"
REPO="$(git rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cd "$REPO"
git fetch -q origin main state
git worktree add -q --detach "$WORK/main" origin/main
trap 'git -C "$REPO" worktree remove --force "$WORK/main" 2>/dev/null; rm -rf "$WORK"' EXIT
cd "$WORK/main"
mkdir -p state
git --work-tree=state checkout origin/state -- .
git reset -q

while :; do
  node sim/advance.js --ahead-hours "$AHEAD" --minutes "$SLICE"
  frontier=$(node -p 'require("./state/status.json").frontier')

  # The state: one commit with no history, replacing the last.
  tree=$(GIT_INDEX_FILE="$WORK/state.index" git --work-tree=state add -A . && GIT_INDEX_FILE="$WORK/state.index" git write-tree)
  commit=$(git commit-tree "$tree" -m "World state at epoch $frontier")
  git push -q -f origin "$commit:refs/heads/state"

  # The record: appended to main. Pushing it deploys the site.
  git add data/vitals.jsonl data/flags.jsonl data/strains.jsonl data/lineage.json data/world.json
  if ! git diff --cached --quiet; then
    git commit -q -m "Record to epoch $frontier"
    for i in 1 2 3 4; do
      git pull -q --rebase origin main && git push -q origin HEAD:main && break
      sleep $(( i * 5 ))
    done
  fi
  echo "Published to epoch $frontier"
  [ "$(node -p 'require("./state/status.json").complete')" = "true" ] && break
done
