#!/bin/sh
# Build committed HEAD in an empty home. Never open the app or load a job.
set -eu
[ "$(uname -s)" = Darwin ] || { echo 'Mac packaging requires macOS.' >&2; exit 1; }
cd "$(dirname "$0")/.."
umask 077
sha=$(git rev-parse HEAD)
scratch=$(mktemp -d /private/tmp/cue-package.XXXXXXXX)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/home" "$scratch/bin" "$scratch/tmp"
# Preparation checks for the CLI on PATH but must not need a working login or CLI.
ln -s /usr/bin/false "$scratch/bin/amp"
env -i HOME="$scratch/home" CFFIXED_USER_HOME="$scratch/home" TMPDIR="$scratch/tmp" \
  CLANG_MODULE_CACHE_PATH="$scratch/tmp/cache" CI=true PATH="$scratch/bin:$PATH" \
  pnpm mac:trial

set -- "$scratch/home"/.cue-trial-*
[ "$#" = 1 ] && [ -d "$1" ] || exit 1
profile=$1
instance=${profile##*/.cue-}
app="$profile/Applications/Cue $instance.app"
info="$app/Contents/Info.plist"
build="$profile/builds/$sha"
label="com.cue.$instance.server"
job="$profile/launchd/$label.plist"
field() { plutil -extract "$2" raw -o - "$1"; }

codesign --verify --deep --strict "$app"
[ "$(stat -f %Lp "$profile")" = 700 ]
[ "$(git -C "$profile/live" rev-parse HEAD)" = "$sha" ]
[ -z "$(git -C "$profile/live" remote)" ]
[ "$(readlink "$profile/builds/current")" = "$sha" ]
[ "$(field "$build/build.json" sha)" = "$sha" ]
git show "$sha:server/launcher.mjs" | cmp - "$profile/launcher.mjs"
grep -qF 'Cue inspection on' "$build/server.mjs"
grep -qF 'Read-only trial' "$build"/ui/assets/*.js

set -- "$profile/launchd"/*
[ "$#" = 1 ] && [ "$1" = "$job" ] || exit 1
[ "$(field "$job" Label)" = "$label" ]
[ "$(field "$job" ProgramArguments.1)" = "$profile/launcher.mjs" ]
[ "$(field "$job" EnvironmentVariables.CUE_HOME)" = "$profile" ]
[ "$(field "$job" EnvironmentVariables.CUE_INSTANCE)" = "$instance" ]
[ "$(field "$job" EnvironmentVariables.CUE_PINNED)" = 1 ]
[ "$(field "$job" EnvironmentVariables.CUE_SENDING)" = 0 ]
port=$(field "$job" EnvironmentVariables.PORT)
[ "$port" -ge 10240 ] && [ "$port" -le 65535 ] || exit 1
[ "$(field "$info" CFBundleIdentifier)" = "com.cue.app.$instance" ]
[ "$(field "$info" LSEnvironment.CUE_HOME)" = "$profile" ]
[ "$(field "$info" LSEnvironment.CUE_INSTANCE)" = "$instance" ]
[ "$(field "$info" LSEnvironment.CUE_SHELL_URL)" = "http://127.0.0.1:$port/" ]
jobs=$(launchctl list)
if printf '%s\n' "$jobs" | grep -qF "com.cue.$instance."; then
  echo 'Trial loaded a job during preparation' >&2
  exit 1
fi
echo "PASS $sha: signed inspection app, isolated profile, one server definition, no loaded jobs"
