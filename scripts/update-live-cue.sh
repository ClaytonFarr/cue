#!/usr/bin/env bash
# Updates the orb's live Cue (service account-portal, the owner's real account). It runs from its own clean checkout
# of origin/main and serves that checkout's built UI, so edits in any other checkout never reach it. It builds first
# and restarts last, so the page is down only for the restart. Usage: scripts/update-live-cue.sh [ref]
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
# Orb services belong to the directory they are started from: always the main checkout, wherever this runs from.
main=$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")
live=${CUE_LIVE_DIR:-$HOME/cue-live}
ref=${1:-origin/main}
git -C "$repo" fetch -q origin
[ -d "$live" ] || git -C "$repo" worktree add -q --detach "$live" "$ref"
[ -z "$(git -C "$live" status --porcelain)" ] || { echo "$live has local changes; the live Cue runs only committed code" >&2; exit 1; }
git -C "$live" checkout -q --detach "$ref"
cd "$live"
pnpm install --frozen-lockfile --silent
# A new folder each time: the running helper keeps serving its own build until the restart.
out="$live/dist/$(git rev-parse --short HEAD)-$(date +%s)"
AMC_BROWSER_SPEECH=1 AMC_BUILD_OUT="$out" node scripts/build.mjs
cd "$main"
amp orb service start account-portal --cwd "$live" --portal --title 'Cue - real account' \
  --command "AMC_PORTAL_OWNER_ID=$AMP_USER_ID AMC_UI_DIR=$out/ui node scripts/account-helper.mjs"
find "$live/dist" -mindepth 1 -maxdepth 1 ! -path "$out" -exec rm -rf {} +
echo "live Cue runs $(git -C "$live" log --oneline -1)"
