#!/bin/bash
# Installs Cue on this Mac with one line, and updates or repairs it when run again (README):
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/ClaytonFarr/cue/main/scripts/install.sh)"
# It checks the tools Cue needs and gets the missing ones: Apple's Command Line Tools (Apple's dialog), Node and
# pnpm (a private copy in ~/.cue/node, only when this Mac's Node doesn't fit), and, when you agree, the Amp CLI and
# uv. Then it clones or updates Cue's own checkout, ~/.cue/live (the one the helper deploys from), and runs
# `scripts/mac.sh install` from there. It never changes this Mac's Node, its PATH or your shell profile; the
# official Amp and uv installers it can run may add ~/.local/bin to your profile.
# The same settings as mac.sh work: CUE_INSTANCE, CUE_HOME, CUE_LIVE_PORT, CUE_RUNNER_ID (or their older AMC_ names).
# CUE_REPO_URL clones another origin; an existing checkout keeps its own origin.
set -eu

CUE_INSTANCE="${CUE_INSTANCE:-${AMC_INSTANCE:-}}"; CUE_HOME="${CUE_HOME:-${AMC_HOME:-}}"
if [ -n "$CUE_INSTANCE" ] && { [ -z "${CUE_LIVE_PORT:-${AMC_LIVE_PORT:-}}" ] || [ -z "${CUE_RUNNER_ID:-${AMC_RUNNER_ID:-}}" ]; }; then
  printf 'Cue install: CUE_INSTANCE needs its own CUE_LIVE_PORT and CUE_RUNNER_ID\n' >&2; exit 64
fi
# Exported only when set: the server reads an empty CUE_HOME as a home of '' (server/config.ts uses ??).
if [ -n "$CUE_INSTANCE" ]; then export CUE_INSTANCE; else unset CUE_INSTANCE AMC_INSTANCE; fi
if [ -n "$CUE_HOME" ]; then export CUE_HOME; else unset CUE_HOME AMC_HOME; fi
REPO="${CUE_REPO_URL:-https://github.com/ClaytonFarr/cue}"
CUE_DIR="${CUE_HOME:-$HOME/.cue${CUE_INSTANCE:+-$CUE_INSTANCE}}"
LINE='/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/ClaytonFarr/cue/main/scripts/install.sh)"'
die() { printf 'Cue install: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
case "${CUE_INSTANCE:-}:${CUE_DIR%/}" in trial-*|*:*/.cue-trial-*) die "use mac:trial for a separate trial" ;; esac
[ -z "${CUE_UPGRADE_RECORD+x}${CUE_UPGRADE_JOURNAL+x}${AMC_UPGRADE_RECORD+x}${AMC_UPGRADE_JOURNAL+x}" ] || die "unset inherited upgrade approvals; see docs/rewrite-review.md"
if [ "$#" -gt 0 ]; then
  [ "$#" = 5 ] && [ "$1" = --upgrade-profile ] || die "expected --upgrade-profile SNAPSHOT SHA256 RECORD_GENERATION JOURNAL_GENERATION"
fi
[ ! -e "$CUE_DIR/state/.cue-upgrade" ] || die "interrupted profile upgrade; keep both copies offline and reconcile"
# Where the Amp and uv installers and Homebrew put their tools; a Terminal opened before an install may lack them.
# Appended, so whatever this shell finds first still wins. Those installers get the PATH you had (ORIG_PATH): they
# add ~/.local/bin to your shell profile only when it isn't on PATH, and your Terminal needs that for `amp login`.
ORIG_PATH="$PATH"
PATH="$PATH:$HOME/.local/bin:$HOME/.amp/bin:/opt/homebrew/bin:/usr/local/bin"
export PATH

# Questions read the keyboard, not the script's input. Without a terminal, every answer is No.
ask() {
  printf '%s (Y/n) ' "$1"
  A=n
  if read -r A 2>/dev/null < /dev/tty; then :; else A=n; echo; fi
  case "$A" in "" | [Yy]*) return 0 ;; *) return 1 ;; esac
}

# 1. macOS and Apple's Command Line Tools (git, and swift to build the app).
V=$(sw_vers -productVersion 2>/dev/null || echo 0)
[ "$(printf '%s\n26.2\n' "$V" | sort -t. -k1,1n -k2,2n | head -1)" = 26.2 ] || die "Cue needs macOS 26.2 or later; this Mac has $V."
if ! { xcode-select -p >/dev/null 2>&1 && xcrun --find swift >/dev/null 2>&1; }; then
  say "Cue needs Apple's Command Line Tools. Opening Apple's installer…"
  xcode-select --install 2>/dev/null || true
  die "finish the Command Line Tools install in Apple's window, then run this line again:
  $LINE"
fi

# 2. Node and pnpm. This Mac's Node when it fits, else a private Node 24 in $CUE_DIR/node that only Cue uses.
# Dependencies need 22.14+ in 22.x and no Node 23; better-sqlite3 has prebuilt binaries only for Node 22, 24, 25 and 26.
fits() { "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit((a === 22 && b >= 14) || a >= 24 ? 0 : 1)' 2>/dev/null; }
NODE_DIR="$CUE_DIR/node"
# The first node on PATH may not be the one your Terminal runs (an nvm or other version manager's shell function,
# or an older Node earlier on PATH), so every node on PATH and in Homebrew's and nodejs.org's folders is tried.
MACNODE=""
OLDIFS=$IFS; IFS=:; set -f
for D in $PATH /opt/homebrew/bin /opt/homebrew/opt/node@24/bin /usr/local/bin; do
  case "$D" in /*) ;; *) continue ;; esac
  if [ -x "$D/node" ] && fits "$D/node"; then MACNODE="$D/node"; break; fi
done
IFS=$OLDIFS; set +f
if [ -n "$MACNODE" ]; then
  # Only this node goes first, linked from $CUE_DIR/bin, for Cue's install and its jobs. Its folder's other tools
  # (an older amp or uv) keep their place, and your shell's PATH doesn't change.
  mkdir -p "$CUE_DIR/bin"; ln -sf "$MACNODE" "$CUE_DIR/bin/node"
  PATH="$CUE_DIR/bin:$PATH"
  say "Using this Mac's Node $("$MACNODE" -v) ($MACNODE)."
  [ ! -x "$CUE_DIR/pnpm/bin/pnpm" ] || PATH="$CUE_DIR/pnpm/bin:$PATH"
  if ! command -v pnpm >/dev/null 2>&1; then
    # pnpm for Cue only, next to the private Node's place; this Mac's Node runs it.
    say "Installing pnpm for Cue…"
    NPM="${MACNODE%/node}/npm"; [ -x "$NPM" ] || NPM=npm
    "$NPM" install --global --prefix "$CUE_DIR/pnpm" --silent pnpm@9.15.9 >/dev/null || die "could not install pnpm"
    PATH="$CUE_DIR/pnpm/bin:$PATH"
  fi
else
  if [ -x "$NODE_DIR/bin/node" ] && fits "$NODE_DIR/bin/node"; then
    say "Using Cue's own Node $("$NODE_DIR/bin/node" -v) ($NODE_DIR)."
  else
    if command -v node >/dev/null 2>&1; then say "This Mac's Node $(node -v) doesn't fit Cue, so Cue gets its own Node 24, in $NODE_DIR. This Mac's Node doesn't change."
    else say "Cue gets its own Node 24, in $NODE_DIR. Nothing else on this Mac changes."; fi
    case "$(uname -m)" in arm64) ARCH=arm64 ;; x86_64) ARCH=x64 ;; *) die "unknown processor $(uname -m)" ;; esac
    BASE=https://nodejs.org/dist/latest-v24.x
    SUMS=$(curl -fsSL "$BASE/SHASUMS256.txt") || die "could not reach nodejs.org"
    SUM=$(printf '%s\n' "$SUMS" | awk -v a="darwin-$ARCH.tar.gz" '$2 ~ "^node-v24\\.[0-9.]+-" a "$" { print; exit }')
    [ -n "$SUM" ] || die "nodejs.org lists no Node 24 for darwin-$ARCH"
    TGZ=${SUM##* }
    mkdir -p "$CUE_DIR"
    TMP=$(mktemp -d "$CUE_DIR/.node-download.XXXXXX")
    trap 'rm -rf "$TMP"' EXIT
    say "Downloading ${TGZ}…"
    curl -fsSL -o "$TMP/$TGZ" "$BASE/$TGZ" || die "could not download $TGZ"
    (cd "$TMP" && printf '%s\n' "$SUM" | shasum -a 256 -c - >/dev/null) || die "$TGZ does not match nodejs.org's checksum"
    mkdir "$TMP/node"
    tar -xzf "$TMP/$TGZ" -C "$TMP/node" --strip-components 1
    rm -rf "$NODE_DIR"
    mv "$TMP/node" "$NODE_DIR"
    # The exec at the end skips EXIT traps, so the download goes now.
    rm -rf "$TMP"; trap - EXIT
  fi
  PATH="$NODE_DIR/bin:$PATH"
  if [ ! -x "$NODE_DIR/bin/pnpm" ]; then
    say "Installing pnpm for Cue…"
    "$NODE_DIR/bin/npm" install --global --prefix "$NODE_DIR" --silent pnpm@9.15.9 >/dev/null || die "could not install pnpm"
  fi
fi
export PATH

# 3. The Amp CLI and its sign-in.
if ! command -v amp >/dev/null 2>&1; then
  if ask "Cue needs the Amp CLI, which isn't installed. Install it?"; then
    curl -fsSL https://ampcode.com/install.sh | PATH="$ORIG_PATH" bash || die "the Amp CLI did not install"
    command -v amp >/dev/null 2>&1 || die "the Amp CLI installed, but this Terminal can't find it; open a new Terminal window and run this line again"
  else
    die "install the Amp CLI, then run this line again:
  curl -fsSL https://ampcode.com/install.sh | bash"
  fi
fi
if ! grep -q 'apiKey@' "${CUE_CLI_SECRETS:-${AMC_CLI_SECRETS:-$HOME/.local/share/amp/secrets.json}}" 2>/dev/null; then
  say "Signing in to Amp…"
  { : 2>/dev/null < /dev/tty && amp login < /dev/tty; } || die "sign in to Amp with: amp login, then run this line again"
fi

# 4. uv, for voice. Cue works without it.
if ! command -v uv >/dev/null 2>&1; then
  if ask "Voice calls and dictation need uv, which isn't installed. Install it?"; then
    curl -LsSf https://astral.sh/uv/install.sh | PATH="$ORIG_PATH" sh || say "uv did not install; Cue works without voice. Install it later with: brew install uv"
  else
    say "Skipping uv. For voice later: curl -LsSf https://astral.sh/uv/install.sh | sh (or brew install uv)"
  fi
fi

# 5. Cue's checkout. The helper deploys from it and resets it to origin/main on each update, so this does the same.
LIVE="$CUE_DIR/live"
if [ -z "${CUE_INSTANCE:-}" ] && [ -z "${CUE_HOME:-}" ] && [ -d "$HOME/.amp-malleable-client/live/.git" ] && [ ! -d "$LIVE/.git" ]; then
  die "this Mac has a Cue install from before its rename, in ~/.amp-malleable-client. Run pnpm mac:update once in the folder you installed it from, then this line."
fi
if [ -d "$LIVE/.git" ]; then
  # Quit Cue first: its helper may be deploying in this checkout. mac.sh opens it again at the end.
  APP=$(sh "$LIVE/shell/mac/build.sh" --print-dest)
  BIN="$APP/Contents/MacOS/Cue"
  if pgrep -fx "$BIN" >/dev/null; then
    say "Quitting Cue while it updates…"
    for P in $(pgrep -fx "$BIN"); do kill "$P" 2>/dev/null || true; done
    for _ in $(seq 1 40); do pgrep -fx "$BIN" >/dev/null || break; sleep 0.5; done
    ! pgrep -fx "$BIN" >/dev/null || die "Cue did not quit within 20 s; quit it, then run this line again"
    # Never reopen an older writer on an explicit profile upgrade.
    if [ "$#" = 0 ]; then
      trap 'open -n -g "$APP"' EXIT
      export CUE_REOPEN=1
    fi
  fi
  say "Updating Cue's checkout ($LIVE)…"
  git -C "$LIVE" fetch --quiet origin main || die "could not fetch Cue from $(git -C "$LIVE" remote get-url origin)"
  git -C "$LIVE" checkout --quiet --force -B main origin/main || die "could not update $LIVE"
else
  say "Downloading Cue into ${LIVE}…"
  mkdir -p "$CUE_DIR"
  git clone --quiet "$REPO" "$LIVE" || die "could not clone $REPO"
fi

# 6. The install itself: the same as pnpm mac:install in a clone.
exec sh "$LIVE/scripts/mac.sh" install "$@"
