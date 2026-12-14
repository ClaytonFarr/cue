#!/bin/sh
# Prepare a separate, pinned app. Only opening the app starts its jobs.
set -eu
umask 077
case "$#:${1-}" in
  0:|1:--read-only) mode=--read-only ;;
  2:--thread) mode=--read-only ;;
  1:--live) mode=--live ;;
  *) echo 'Usage: pnpm mac:trial [--read-only|--thread T-<uuid>|--live]' >&2; exit 1 ;;
esac
[ "$(uname -s)" = Darwin ] || { echo 'Cue trials require macOS.' >&2; exit 1; }
cd "$(dirname "$0")/.."
sha=$(git rev-parse --verify HEAD)
amp_bin=$(command -v amp || true)
case "$amp_bin" in /*) ;; *) echo 'Install the Amp CLI first.' >&2; exit 1 ;; esac
# Never inherit another copy's shell destination, build output or profile.
for key in $(env | sed -En 's/^((AMC|CUE)_[A-Z0-9_]+)=.*/\1/p'); do unset "$key"; done
export CUE_INSTANCE="trial-$(openssl rand -hex 5)"
export CUE_HOME="$HOME/.cue-$CUE_INSTANCE"
mkdir "$CUE_HOME"
echo "Trial folder: $CUE_HOME"
git clone --quiet --no-local --no-checkout . "$CUE_HOME/live"
cd "$CUE_HOME/live"
git checkout --quiet --detach "$sha"
git remote remove origin
bash .agents/setup
node -e 'new (require("better-sqlite3"))(":memory:").close()'
export CUE_BUILD_OUT="$CUE_HOME/builds/$sha"
if [ "$#" = 2 ]; then node scripts/build.mjs --read-only --thread "$2"
elif [ "$mode" = --read-only ]; then pnpm build --read-only
else pnpm build; fi
# This recovery command targets the daily profile. A trial uses its own app instead.
rm "$CUE_BUILD_OUT/launch-last-good.command"
ln -s "$sha" "$CUE_HOME/builds/current"
cp server/launcher.mjs "$CUE_HOME/launcher.mjs"
port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export CUE_LIVE_PORT="$port"
pnpm exec tsx scripts/trial-jobs.ts "$amp_bin" "$mode"
pnpm shell:mac
if [ "$#" = 2 ]; then
  echo "Prepared $sha. Read-only: opening checks only the selected thread with your saved login."
elif [ "$mode" = --read-only ]; then
  echo "Prepared $sha. Read-only: opening reads your Amp work list using your saved CLI login."
else
  echo "Prepared $sha. Opening this app uses your real Amp account and may use credits."
fi
echo "Open: $CUE_HOME/Applications/Cue $CUE_INSTANCE.app"
