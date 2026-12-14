#!/bin/sh
# Installs the client on this Mac from a checkout, and updates it (README).
#   pnpm mac:install   checks the tools, then sets up the helper, builds the Mac app and opens it. Safe to run again.
#   pnpm mac:update    pulls main into this checkout, then the same steps.
# The one-line install (scripts/install.sh) gets the tools, then runs `install` from Cue's own checkout, ~/.cue/live.
# While the app is open, the helper then follows origin/main by itself (Settings > Updates: Automatic or Ask). Run
# the one-line install or mac:update to get what that does not cover: the launcher, the job files and the Mac app.
set -eu
# Settings are CUE_*, such as CUE_INSTANCE; the older AMC_* names still work, and a CUE_ name wins (server/env.ts).
for V in $(env | sed -n 's/^AMC_\([A-Z0-9_]*\)=.*/\1/p'); do eval "if [ -z \"\${CUE_$V+x}\" ]; then export CUE_$V=\"\$AMC_$V\"; fi"; done
cd "$(dirname "$0")/.."
CMD="${1:-}"
case "$CMD" in
  install | update) ;;
  speech)
    # Optional, independent of the app installation. Use the same cache and
    # pins as Settings; Ctrl-C reaches the installer and cleans up staging.
    shift
    PYTHON=python3
    if [ -x voice/.venv/bin/python ]; then PYTHON=voice/.venv/bin/python; fi
    exec "$PYTHON" -I -B scripts/speech-models.py "$@"
    ;;
  *) echo "usage: sh scripts/mac.sh install|update|speech {install|update|verify|repair}" >&2; exit 64 ;;
esac
die() { echo "mac:$CMD: $*" >&2; exit 1; }
shift
[ -z "${CUE_UPGRADE_RECORD+x}${CUE_UPGRADE_JOURNAL+x}" ] || die "unset inherited upgrade approvals; see docs/rewrite-review.md"
case "${CUE_INSTANCE:-}:${CUE_HOME:-}" in trial-*|*:*/.cue-trial-*) die "use mac:trial for a separate trial" ;; esac
if [ "$#" -gt 0 ]; then
  [ "$#" = 5 ] && [ "$1" = --upgrade-profile ] || die "expected --upgrade-profile SNAPSHOT SHA256 RECORD_GENERATION JOURNAL_GENERATION"
fi

# A test copy (CUE_INSTANCE) must not share the usual copy's port or runner ID (docs/build-plan.md, Test copies).
if [ -n "${CUE_INSTANCE:-}" ] && { [ -z "${CUE_LIVE_PORT:-}" ] || [ -z "${CUE_RUNNER_ID:-}" ]; }; then
  die "CUE_INSTANCE needs its own CUE_LIVE_PORT and CUE_RUNNER_ID"
fi
PORT="${CUE_LIVE_PORT:-4317}"

# Before any change: everything the README's "Run the Mac App" lists.
M=""
miss() { M="$M
  - $1"; }
V=$(sw_vers -productVersion 2>/dev/null || echo 0)
[ "$(printf '%s\n26.2\n' "$V" | sort -t. -k1,1n -k2,2n | head -1)" = 26.2 ] || miss "macOS 26.2 or later (this Mac has $V)"
xcode-select -p >/dev/null 2>&1 && xcrun --find swift >/dev/null 2>&1 || miss "the Command Line Tools: xcode-select --install"
if command -v node >/dev/null 2>&1; then
  # Dependencies need 22.14+ in 22.x and no Node 23; better-sqlite3 has prebuilt binaries only for Node 22, 24, 25 and 26.
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit((a === 22 && b >= 14) || a >= 24 ? 0 : 1)' ||
    miss "node 24, or 22.14 or later in 22.x (this Mac has $(node -v))"
else miss "node 24, or 22.14 or later in 22.x"; fi
command -v pnpm >/dev/null 2>&1 || miss "pnpm: npm install -g pnpm@9.15.9"
if command -v amp >/dev/null 2>&1; then
  grep -q 'apiKey@' "${CUE_CLI_SECRETS:-$HOME/.local/share/amp/secrets.json}" 2>/dev/null ||
    miss "an Amp sign-in: amp login"
else miss "the amp CLI: https://ampcode.com/install"; fi
ORIGIN=$(git remote get-url origin 2>/dev/null || true)
if [ -z "$ORIGIN" ]; then miss "a clone of the repo with an origin remote"
elif ! GIT_TERMINAL_PROMPT=0 git ls-remote --exit-code origin main >/dev/null 2>&1; then
  miss "Git access to $ORIGIN (for ampcode.com: amp login, and git config --global credential.https://ampcode.com.helper '!amp git-credential-helper')"
fi
[ -z "$M" ] || die "install these first, then run it again:$M"

if [ "$CMD" = update ]; then
  B=$(git rev-parse --abbrev-ref HEAD)
  [ "$B" = main ] || die "this checkout is on $B, not main; check out main first"
  echo "Pulling main…"
  git pull --ff-only --quiet origin main || die "could not fast-forward main; this checkout has commits that are not on origin/main"
  # The rest runs from the pulled script, so a changed step applies in this update.
  exec sh scripts/mac.sh install "$@"
fi

# Renamed from amp-malleable-client on 2026-12-08: move an existing install of the usual copy to ~/.cue once.
# The old app is quit and its jobs stopped first, so nothing writes to the old home while it moves.
OLD="$HOME/.amp-malleable-client"; NEW="$HOME/.cue"
if [ -z "${CUE_INSTANCE:-}" ] && [ -z "${CUE_HOME:-}" ] && [ -d "$OLD" ]; then
  [ ! -d "$NEW/live/.git" ] || die "$OLD and $NEW both hold an install; remove one of them, then run this again"
  OLDAPP="$HOME/Applications/Amp Client.app"
  OLDBIN="$OLDAPP/Contents/MacOS/AmpClient"
  for P in $(pgrep -fx "$OLDBIN" || true); do kill "$P" 2>/dev/null || true; done
  for _ in $(seq 1 40); do pgrep -fx "$OLDBIN" >/dev/null || break; sleep 0.5; done
  ! pgrep -fx "$OLDBIN" >/dev/null || die "Amp Client did not quit within 20 s; quit it, then run this again"
  # An app built before 2026-11-30 also has login items; its own --unregister turns them off (shell/mac/build.sh).
  # It starts the jobs from their job files, so it runs before they stop.
  if [ -d "$OLDAPP/Contents/Library/LaunchAgents" ]; then "$OLDBIN" --unregister || true; fi
  DOM="gui/$(id -u)"
  OLDJOBS=$(launchctl list | awk '{ print $3 }' | grep -E '^com\.amp-malleable-client\.(server|runner|voice|preview\.d-[^.]+)$' || true)
  for L in $OLDJOBS; do launchctl bootout "$DOM/$L" 2>/dev/null || true; done
  for L in $OLDJOBS; do
    for _ in $(seq 1 50); do launchctl print "$DOM/$L" >/dev/null 2>&1 || break; sleep 0.2; done
  done
  # A ~/.cue without a live checkout holds only what a dev run wrote; keep it aside.
  [ ! -e "$NEW" ] || mv "$NEW" "$NEW.before-move-$(date +%Y%m%d%H%M%S)"
  # Braces: macOS's sh (bash 3.2) in a UTF-8 locale reads the "…" after a bare $NEW as part of the name.
  echo "Moving your Cue install from its old folder, ${OLD}, to ${NEW}…"
  mv "$OLD" "$NEW"
  # The job files move to the new labels, so install-app finds the runner ID and its folders.
  for F in "$NEW"/launchd/com.amp-malleable-client.*.plist; do
    [ -e "$F" ] || continue
    sed -e "s#$OLD#$NEW#g" -e 's/com\.amp-malleable-client\./com.cue./g' "$F" > "$NEW/launchd/com.cue.${F##*/com.amp-malleable-client.}"
    rm "$F"
  done
  # A build links to the live checkout's node_modules by its full path.
  find "$NEW/builds" -maxdepth 2 -type l 2>/dev/null | while read -r F; do
    T=$(readlink "$F")
    case "$T" in "$OLD"/*) ln -sfn "$NEW${T#"$OLD"}" "$F" ;; esac
  done
  rm -rf "$OLDAPP"
fi

# Each step's output goes to a log; the person sees one line per step, and the log's end only when a step fails.
# CUE_VERBOSE=1 shows everything, as before.
CUE_DIR="${CUE_HOME:-$HOME/.cue${CUE_INSTANCE:+-$CUE_INSTANCE}}"
mkdir -p "$CUE_DIR/logs"
LOG="$CUE_DIR/logs/install.log"
: > "$LOG"
step() {
  MSG="$1"; shift
  echo "$MSG"
  WHAT=$(echo "$MSG" | sed 's/…$//')
  if [ -n "${CUE_VERBOSE:-}" ]; then "$@" || die "$WHAT failed"; return; fi
  # No input either: a question nobody can see would wait forever.
  "$@" < /dev/null >> "$LOG" 2>&1 || { tail -40 "$LOG" >&2; die "$WHAT failed; the full output is in $LOG"; }
}
step "Installing dependencies…" pnpm install --frozen-lockfile --config.confirmModulesPurge=false
# Cue can't keep its records without this native module; stop here rather than open an app that can't load Home.
# A checkout installed under another Node (a Node upgrade, or the one-line install's private Node before this Mac's
# Node fitted) keeps a module built for that Node, and pnpm install leaves it: rebuild it once for this Node.
SQLITE='new (require("better-sqlite3"))(":memory:").close()'
node -e "$SQLITE" 2>/dev/null || step "Rebuilding the database module for Node $(node -v)…" pnpm rebuild better-sqlite3
node -e "$SQLITE" ||
  die "better-sqlite3 did not install for Node $(node -v). Use Node 24 (nvm install), then: rm -rf node_modules && pnpm mac:install"
APP=$(sh shell/mac/build.sh --print-dest)
BIN="$APP/Contents/MacOS/Cue"
# Quit the app first: quitting it (SIGTERM) stops its helper, whose own update watcher would otherwise deploy into
# the same checkout and state at the same time as this install. Opening it again at the end starts the new build.
# Only the app itself is quit: a window-only copy (--no-helper) has other arguments.
# CUE_REOPEN: the one-line install (scripts/install.sh) already quit the app, so a failure reopens it too.
QUIT="${CUE_REOPEN:-}"
for P in $(pgrep -fx "$BIN" || true); do kill "$P" 2>/dev/null || true; QUIT=1; done
for _ in $(seq 1 40); do pgrep -fx "$BIN" >/dev/null || break; sleep 0.5; done
# A second app would start the server while the first one still stops it.
! pgrep -fx "$BIN" >/dev/null || die "the app did not quit within 20 s; quit it, then run this again"
# Ordinary failures can reopen the previous app. An upgrade must instead
# quiesce this instance, including failures after install-app has returned.
UPGRADING=""; OPENING=""
if [ "$#" -gt 0 ]; then UPGRADING=1; fi
finish_install() {
  RC=$?
  [ "$RC" -ne 0 ] || return 0
  if [ -n "$UPGRADING" ]; then
    if [ -n "$OPENING" ]; then
      for P in $(pgrep -fx "$BIN" || true); do kill "$P" 2>/dev/null || true; done
      for _ in $(seq 1 40); do pgrep -fx "$BIN" >/dev/null || break; sleep 0.5; done
      if pgrep -fx "$BIN" >/dev/null; then echo "Cue did not quit; quit this copy manually." >&2; fi
    fi
    node --import tsx scripts/upgrade-jobs.ts || echo "Could not verify job shutdown. Check this instance's launchd jobs immediately." >&2
    echo "Upgrade failed. Keep both copies offline; do not launch an older build or restore automatically." >&2
  elif [ -n "$QUIT" ] && [ -x "$BIN" ] && [ ! -e "$CUE_DIR/state/.cue-upgrade" ]; then
    open -n -g "$APP" && echo "mac:$CMD: Cue reopened; see $CUE_DIR/logs/server.log" >&2
  fi
  exit "$RC"
}
trap finish_install EXIT
if [ -n "$UPGRADING" ]; then trap 'exit 1' HUP INT TERM; fi
# Test copies installed before 2026-12-09 put their app in <home>/Applications, where Spotlight can't find it. It
# now lives in ~/Applications: quit and remove the old one, so only one app owns this copy's service.
OLDTEST="$CUE_DIR/Applications/${APP##*/}"
if [ -n "${CUE_INSTANCE:-}" ] && [ "$OLDTEST" != "$APP" ] && [ -d "$OLDTEST" ]; then
  for P in $(pgrep -fx "$OLDTEST/Contents/MacOS/Cue" || true); do kill "$P" 2>/dev/null || true; done
  for _ in $(seq 1 40); do pgrep -fx "$OLDTEST/Contents/MacOS/Cue" >/dev/null || break; sleep 0.5; done
  rm -rf "$OLDTEST"
fi
# The launcher marks a build .start-ok once it has run 10 s; only a mark made after this point counts (below).
mkdir -p "$CUE_DIR/state"; STARTED="$CUE_DIR/state/update-started"; touch "$STARTED"
step "Setting up Cue's background service…" env CUE_REPO_URL="$ORIGIN" pnpm install-app "$@"
step "Building the Mac app…" sh shell/mac/build.sh
# Only an interactive install can authorize the download. Use the checkout
# the helper will actually run, which may differ from the invoking clone.
if [ -t 0 ] && [ -t 1 ] && [ "$(uname -m)" = arm64 ] && command -v uv >/dev/null 2>&1; then
  (cd "$CUE_DIR/live" && sh scripts/setup-speech.sh) ||
    echo "Voice setup did not finish. Cue can still open. Retry in Settings › Voice › Speech Models." >&2
fi
echo "Opening Cue…"
OPENING=1
open -n -g "$APP"
QUIT=""

# Done only when the helper answers from the build just installed: when that build fails to start, the launcher
# runs an older one, which answers too (docs/build-plan.md, Updates).
WANT=$(basename "$(readlink "$CUE_DIR/builds/current")")
S=""; RUNNING=""
for _ in $(seq 1 75); do
  S=$("$BIN" --status 2>/dev/null || true)
  RUNNING=$(curl -s -m 3 "http://127.0.0.1:$PORT/api/health" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).build??"")}catch{}})' || true)
  # The new build answers, and the launcher has counted its start as good since this update began (it ran 10 s).
  if echo "$S" | grep -q '\.server: running$' && [ "$RUNNING" = "$WANT" ] && [ "$CUE_DIR/builds/$WANT/.start-ok" -nt "$STARTED" ]; then
    echo "$S" >> "$LOG"
    if [ -n "${CUE_INSTANCE:-}" ]; then
      cat <<DONE

Cue is installed and open, as a separate test copy ("${APP##*/}").
  App:        $APP
              That is the Applications folder in your home folder (~/Applications), not the main one.
              Find it with Spotlight, or open it again with: open "$APP"
  Background: Cue runs a small local service while the app is open, and stops it when you quit.
              You can close Terminal.
  Update:     in this folder: CUE_INSTANCE=$CUE_INSTANCE${CUE_HOME:+ CUE_HOME="$CUE_DIR"} CUE_LIVE_PORT=$PORT CUE_RUNNER_ID=$CUE_RUNNER_ID pnpm mac:update
  Uninstall:  quit the app, then: rm -rf "$APP" "$CUE_DIR"
DONE
    else
      cat <<DONE

Cue is installed and open.
  App:        $APP
              That is the Applications folder in your home folder (~/Applications), not the main one.
              Find it with Spotlight. To keep it in the Dock: Control-click its icon there › Options › Keep in Dock.
  Background: Cue runs a small local service while the app is open, and stops it when you quit.
              You can close Terminal.
  Update:     Cue does not check by itself. Use Check Now in Settings › Updates (or turn on Check Every).
              When Cue asks for the install command, run it again:
              /bin/bash -c "\$(curl -fsSL https://raw.githubusercontent.com/ClaytonFarr/cue/main/scripts/install.sh)"
  Uninstall:  quit Cue, then: rm -rf "$APP" "$CUE_DIR"
DONE
    fi
    echo "  Voice:      Settings › Voice › Speech Models checks, installs and repairs the optional models."
    exit 0
  fi
  sleep 1
done
echo "$S"
[ -z "$UPGRADING" ] || die "the upgraded app did not stabilize; see $CUE_DIR/logs/server.log"
[ -z "$RUNNING" ] || [ "$RUNNING" = "$WANT" ] || die "the new build ($WANT) did not start, so Cue is running an older one ($RUNNING); see $CUE_DIR/logs/server.log"
[ "$RUNNING" != "$WANT" ] || die "the new build ($WANT) answers but keeps restarting; see $CUE_DIR/logs/server.log"
die "Cue's background service does not answer on port $PORT; see $CUE_DIR/logs/server.log"
