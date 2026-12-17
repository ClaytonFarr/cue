#!/usr/bin/env bash
# Restricted builds only. Always supply the full candidate SHA.
set -euo pipefail
if [[ $# != 2 || ! $1 =~ ^[0-9a-f]{40}$ || ! $2 =~ ^--(trial|init|prior|create|space|start|collect|dialog|history|archive)$ ]]; then
  echo 'Use scripts/update-live-cue.sh SHA --init|--trial|--prior|--create|--space|--start|--collect|--dialog|--history|--archive' >&2
  exit 1
fi
repo=$(cd "$(dirname "$0")/.." && pwd)
# Orb services belong to the directory they are started from: always the main checkout, wherever this runs from.
main=$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")
live=$HOME/cue-engine-$1
git -C "$repo" fetch -q origin cue-engine-pass1
ref=$(git -C "$repo" rev-parse FETCH_HEAD)
[[ $1 == "$ref" && $(git -C "$repo" rev-parse HEAD) == "$ref" && -z $(git -C "$repo" status --porcelain) ]] || exit 1
git -C "$repo" cat-file -e "$ref:server/trial.ts"
[ -d "$live" ] || git -C "$repo" worktree add -q --detach "$live" "$ref"
[ -z "$(git -C "$live" status --porcelain)" ] || { echo "$live has local changes; the live Cue runs only committed code" >&2; exit 1; }
[[ $(git -C "$live" rev-parse HEAD) == "$ref" ]] || exit 1
cd "$live"
pnpm install --frozen-lockfile --silent
if [[ $2 != --trial ]]; then
  export CUE_PORTAL_OWNER_ID=$AMP_USER_ID CUE_TRIAL_BUILD=$ref
  exec node scripts/account-helper.mjs "$2"
fi
# A new folder each time: the running helper keeps serving its own build until the restart.
out="$live/dist/$(git rev-parse --short HEAD)-$(date +%s)"
CUE_BROWSER_SPEECH=1 CUE_BUILD_OUT="$out" node scripts/build.mjs
cd "$main"
amp orb service start engine-trial --cwd "$live" --portal --title 'Cue - restricted trial' \
  --command "CUE_TRIAL_BUILD=$ref CUE_PORTAL_OWNER_ID=$AMP_USER_ID CUE_UI_DIR=$out/ui node scripts/account-helper.mjs --trial"
echo "live Cue runs $(git -C "$live" log --oneline -1)"
