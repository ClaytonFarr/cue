#!/usr/bin/env bash
# Restricted builds only. Usage: scripts/update-live-cue.sh origin/cue-next --trial
set -euo pipefail
if [[ $# != 2 || -z $1 || ( $2 != --trial && $2 != --observe ) ]]; then
  echo 'Use scripts/update-live-cue.sh origin/cue-next --trial' >&2
  exit 1
fi
repo=$(cd "$(dirname "$0")/.." && pwd)
# Orb services belong to the directory they are started from: always the main checkout, wherever this runs from.
main=$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")
live=${CUE_LIVE_DIR:-$HOME/cue-live}
git -C "$repo" fetch -q origin
ref=$(git -C "$repo" rev-parse --verify --end-of-options 'origin/cue-next^{commit}')
if [[ $1 == origin/cue-next-m5 && $2 == --trial ]]; then
  git -C "$repo" merge-base --is-ancestor "$ref" "$1"
  ref=$(git -C "$repo" rev-parse --verify 'origin/cue-next-m5^{commit}')
fi
[[ $(git -C "$repo" rev-parse --verify --end-of-options "$1^{commit}") == "$ref" ]] || exit 1
git -C "$repo" cat-file -e "$ref:server/trial.ts"
[ -d "$live" ] || git -C "$repo" worktree add -q --detach "$live" "$ref"
[ -z "$(git -C "$live" status --porcelain)" ] || { echo "$live has local changes; the live Cue runs only committed code" >&2; exit 1; }
git -C "$live" checkout -q --detach "$ref"
cd "$live"
pnpm install --frozen-lockfile --silent
if [[ $2 == --observe ]]; then
  exec node scripts/observe.mjs "$ref"
fi
# A new folder each time: the running helper keeps serving its own build until the restart.
out="$live/dist/$(git rev-parse --short HEAD)-$(date +%s)"
CUE_BROWSER_SPEECH=1 CUE_BUILD_OUT="$out" node scripts/build.mjs
cd "$main"
amp orb service start account-portal --cwd "$live" --portal --title 'Cue - restricted trial' \
  --command "CUE_PORTAL_OWNER_ID=$AMP_USER_ID CUE_UI_DIR=$out/ui node scripts/account-helper.mjs --trial"
find "$live/dist" -mindepth 1 -maxdepth 1 ! -path "$out" -exec rm -rf {} +
echo "live Cue runs $(git -C "$live" log --oneline -1)"
