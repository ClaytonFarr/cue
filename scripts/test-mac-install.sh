#!/bin/sh
# Proves `pnpm mac:install` and `pnpm mac:update` on this Mac without touching its usual copy (README).
# It tests this checkout's HEAD through a temporary origin, with two test copies, each with its own home,
# port, job labels, runner ID and Mac app:
#   A: an existing copy set up with the separate steps, then updated with `pnpm mac:update` to a new commit
#   B: a fresh clone installed with `pnpm mac:install`, then installed again (the app is quit and reopened); then
#      the lifecycle: a killed runner or helper comes back, quitting the app (or SIGTERM) stops every job, and
#      opening it starts them again
# The install opens each test app, as it opens the usual one. Everything is removed at the end.
# Fixed instance names (testa, testb), so a run adds no new entries to System Settings.
#   sh scripts/test-mac-install.sh        (about 4 min; needs what the README's "Before you start" lists)
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
unset AMC_SHELL_INSTALL_DIR AMC_SHELL_URL AMC_INSTANCE AMC_HOME AMC_LIVE_PORT AMC_RUNNER_ID AMC_REPO_URL
# The real path (/private/tmp), as the running app's process shows it.
T=$(cd "$(mktemp -d /tmp/amc-install-test.XXXXXX)" && pwd -P)
R=""
DOM="gui/$(id -u)"
FAILS=0
check() { N="$1"; shift; if "$@"; then echo "PASS $N"; else echo "FAIL $N"; FAILS=$((FAILS + 1)); fi; }
port() { node -e 's=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
health() { curl -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1:$1/api/health" || true; }

# The usual copy, before and after: its health, runner process, job owners, job files, launcher and Mac app.
# Not its server process: a push to main from another thread can deploy and restart it meanwhile.
usual() {
  H="$HOME/.amp-malleable-client"
  echo "health $(health 4317)"
  echo "runner $(launchctl print "$DOM/com.amp-malleable-client.runner" 2>/dev/null | sed -n 's/^\tpid = //p')"
  for L in server runner; do echo "$L $(launchctl print "$DOM/com.amp-malleable-client.$L" 2>/dev/null | grep -c 'managed_by = com.apple.xpc.ServiceManagement')"; done
  shasum -a 256 "$H/launcher.mjs" "$H"/launchd/com.amp-malleable-client.*.plist "$HOME/Applications/Amp Client.app/Contents/MacOS/"* 2>/dev/null || true
  ls "$H/state/shell-login-items-off" 2>/dev/null || true
  echo "apps $(pgrep -f 'Amp Client.app/Contents/MacOS/AmpClient' | sort | tr '\n' ' ')"
}
usual > "$T/usual-before"
spid() { launchctl print "$DOM/com.amp-malleable-client.server" 2>/dev/null | sed -n 's/^\tpid = //p'; }
SP0=$(spid); CUR0=$(readlink "$HOME/.amp-malleable-client/builds/current" || true)

# Copy settings: AMC_INSTANCE gives the copy its own labels, home default and Mac app (README, Test copies).
envof() { echo "AMC_INSTANCE=test$1$R AMC_HOME=$T/home-$1 AMC_LIVE_PORT=$2 AMC_RUNNER_ID=amc-test$1$R"; }
PA=$(port); PB=$(port)
EA=$(envof a "$PA"); EB=$(envof b "$PB")
app() { echo "$T/home-$1/Applications/Amp Client test$1$R.app"; }
apppids() { pgrep -fx "$(app "$1")/Contents/MacOS/AmpClient" | tr '\n' ' '; }
lbl() { echo "com.amp-malleable-client.test$1$R.$2"; }
jpid() { launchctl print "$DOM/$(lbl "$1" "$2")" 2>/dev/null | sed -n 's/^	pid = //p'; }
# Both jobs run from their job files (the app owns them), and neither is a login item.
jobsok() {
  S=$(env $(envof "$1" 0) "$(app "$1")/Contents/MacOS/AmpClient" --status)
  echo "$S" | grep -q '\.server: running$' && echo "$S" | grep -q '\.runner: running$' &&
    ! launchctl print "$DOM/$(lbl "$1" server)" | grep -q ServiceManagement &&
    ! launchctl print "$DOM/$(lbl "$1" runner)" | grep -q ServiceManagement
}
# Waits up to $1 s for the rest of the line to succeed.
until_ok() { _n=$1; shift; for _ in $(seq 1 "$_n"); do "$@" && return 0; sleep 1; done; return 1; }
up() { test "$(health "$1")" = 200; }
gone() { ! launchctl print "$DOM/$(lbl "$1" server)" >/dev/null 2>&1 && ! launchctl print "$DOM/$(lbl "$1" runner)" >/dev/null 2>&1 && test -z "$(apppids "$1")"; }
newpid() { P=$(jpid "$1" "$2"); test -n "$P" && test "$P" != "$3"; }
runs() { env $(envof "$1" 0) "$(app "$1")/Contents/MacOS/AmpClient" --status | grep -q "\\.$2: running\$"; }
# Real launchd jobs stand in for an active voice call and draft preview, without loading models or agents.
extra_jobs() {
  for J in voice preview.d-force-quit; do
    launchctl submit -l "$(lbl b "$J")" -- /bin/sleep 10000
  done
}
stopped_within_three_seconds() {
  node --input-type=module - "$(lbl b '')" "$PB" <<'JS'
import { execFileSync } from 'node:child_process';
import net from 'node:net';
const [prefix, port] = process.argv.slice(2);
const start = performance.now();
while (performance.now() - start < 3000) {
  const jobs = execFileSync('/bin/launchctl', ['list'], { encoding: 'utf8' }).split('\n')
    .map(l => l.split('\t').at(-1)).filter(l => l.startsWith(prefix));
  const open = await new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port: Number(port) });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
  if (!jobs.length && !open) {
    console.log(`0 jobs, closed port after ${Math.round(performance.now() - start)} ms`);
    process.exit(0);
  }
  await new Promise(r => setTimeout(r, 100));
}
console.error('jobs or port still present after 3 s');
process.exit(1);
JS
}
# Quits the app as the Dock's Quit does (a quit Apple event), without asking for Automation access.
quitapp() {
  printf 'import AppKit\nfor a in NSRunningApplication.runningApplications(withBundleIdentifier: CommandLine.arguments[1]) { a.terminate() }\n' > "$T/quit.swift"
  swift "$T/quit.swift" "com.amp-malleable-client.app.test$1$R" 2>/dev/null
}

cleanup() {
  set +e
  for C in a b; do
    I="test$C$R"; A=$(app "$C")
    pkill -f "$A/Contents/MacOS/AmpClient"
    for L in $(launchctl list | awk -v p="com.amp-malleable-client.$I." 'index($3, p) == 1 { print $3 }'); do launchctl bootout "$DOM/$L"; done
  done
  sleep 2
  LEFT=$(launchctl list | grep -c "amp-malleable-client.test[ab]$R\." || true)
  rm -rf "$T"
  echo "cleanup: $LEFT test jobs left, $T removed"
}
trap cleanup EXIT

# The tested commit: this checkout's working tree, uncommitted changes included, on top of HEAD.
export GIT_INDEX_FILE="$T/index"
git -C "$ROOT" read-tree HEAD && git -C "$ROOT" add -A
TREE=$(git -C "$ROOT" write-tree)
unset GIT_INDEX_FILE
X=$(git -C "$ROOT" -c user.name=test -c user.email=test@example.com commit-tree "$TREE" -p HEAD -m "test: working tree")
# Code without AMC_INSTANCE would install under the usual copy's job labels and restart its jobs.
git -C "$ROOT" show "$X:server/config.ts" | grep -q AMC_INSTANCE || { echo "the tested code has no AMC_INSTANCE; stopping" >&2; exit 1; }
git init -q --bare "$T/origin.git"
git -C "$ROOT" push -q "$T/origin.git" "$X:refs/heads/main"
git -C "$T/origin.git" symbolic-ref HEAD refs/heads/main

# Test copies answer the Mac runner question in advance (server/runner.ts), so their windows do not ask it.
for C in a b; do mkdir -p "$T/home-$C/state" && echo '{"runner":"own"}' > "$T/home-$C/state/settings.json"; done

echo "== A: an existing copy, set up with the separate steps"
git clone -q "$T/origin.git" "$T/a"
(cd "$T/a" && env $EA AMC_REPO_URL="$T/origin.git" sh -c 'pnpm install --frozen-lockfile --silent && pnpm install-app && pnpm shell:mac') > "$T/a-steps.log" 2>&1 || { tail -30 "$T/a-steps.log"; exit 1; }
check "A: the separate steps set up a copy" test "$(health "$PA")" = 200
sleep 2
check "A: an app-less install has no pid file and keeps running" sh -c "test ! -e '$T/home-a/state/app.pid' && test '$(health "$PA")' = 200"
open -g "$(app a)"
check "A: the app takes ownership before the update" until_ok 20 test -f "$T/home-a/state/app.pid"

# A new commit on origin: it changes the launcher (only `pnpm install-app` copies it) and the app's build number.
git clone -q "$T/origin.git" "$T/w"
printf '\n// test commit for scripts/test-mac-install.sh\n' >> "$T/w/server/launcher.mjs"
git -C "$T/w" -c user.name=test -c user.email=test@example.com commit -qam "test: new commit"
git -C "$T/w" push -q origin main
Y=$(git -C "$T/w" rev-parse HEAD)

echo "== A: pnpm mac:update"
PA0=$(apppids a)
(cd "$T/a" && env $EA pnpm mac:update) > "$T/a-update.log" 2>&1 && ST=0 || ST=$?
tail -12 "$T/a-update.log"
check "A: update exits 0" test "$ST" = 0
PA1=$(apppids a)
check "A: one app runs, a new process ($PA0-> $PA1)" sh -c "test \"\$(echo $PA1 | wc -w | tr -d ' ')\" = 1 && test '$PA0' != '$PA1'"
check "A: the checkout is at the new commit" test "$(git -C "$T/a" rev-parse HEAD)" = "$Y"
check "A: the launcher is the new commit's" cmp -s "$T/home-a/launcher.mjs" "$T/w/server/launcher.mjs"
check "A: the app has the new build number" test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$(app a)/Contents/Info.plist")" = "$(git -C "$T/w" rev-list --count HEAD)"
check "A: the helper runs the new commit" sh -c "readlink '$T/home-a/builds/current' | grep -q '^$(echo "$Y" | cut -c1-8)'"
check "A: the helper answers" test "$(health "$PA")" = 200
check "A: the app runs the server and the runner, not as login items" until_ok 20 jobsok a

echo "== B: a fresh clone, pnpm mac:install"
git clone -q "$T/origin.git" "$T/b"
(cd "$T/b" && env $EB pnpm mac:install) > "$T/b-install.log" 2>&1 && ST=0 || ST=$?
tail -12 "$T/b-install.log"
check "B: install exits 0" test "$ST" = 0
check "B: the helper runs origin/main" sh -c "readlink '$T/home-b/builds/current' | grep -q '^$(echo "$Y" | cut -c1-8)'"
check "B: the helper answers" test "$(health "$PB")" = 200
check "B: the app is installed" test -x "$(app b)/Contents/MacOS/AmpClient"
check "B: the app runs the server and the runner, not as login items" until_ok 20 jobsok b
check "B: the page loads" sh -c "curl -s -m 5 http://127.0.0.1:$PB/ | grep -qi '<html'"

echo "== B: pnpm mac:install again"
PB0=$(apppids b)
(cd "$T/b" && env $EB pnpm mac:install) > "$T/b-again.log" 2>&1 && ST=0 || ST=$?
PB1=$(apppids b)
check "B: one app runs after the second install, a new process ($PB0-> $PB1)" sh -c "test \"\$(echo $PB1 | wc -w | tr -d ' ')\" = 1 && test -n '$PB0' && test '$PB0' != '$PB1'"
check "B: a second install exits 0" test "$ST" = 0
check "B: the helper still answers" test "$(health "$PB")" = 200

echo "== B: lifecycle"
R0=$(jpid b runner); kill -9 "$R0"
check "B: a killed runner comes back (pid $R0)" until_ok 15 newpid b runner "$R0"
L0=$(jpid b server); kill -9 "$L0"
check "B: a killed helper comes back (launcher pid $L0)" until_ok 30 up "$PB"
check "B: the launcher is a new process" newpid b server "$L0"
quitapp b
check "B: quitting the app stops the helper, the runner and the app" until_ok 20 gone b
check "B: the helper no longer answers" sh -c "! curl -s -o /dev/null -m 2 http://127.0.0.1:$PB/api/health"
open -g "$(app b)"
check "B: opening the app starts the helper" until_ok 60 up "$PB"
check "B: and the helper starts the runner" until_ok 20 runs b runner
pkill -TERM -fx "$(app b)/Contents/MacOS/AmpClient"
check "B: SIGTERM quits the app the same way" until_ok 20 gone b
open -g "$(app b)"
until_ok 60 up "$PB" || true
extra_jobs
pkill -KILL -fx "$(app b)/Contents/MacOS/AmpClient"
check "B: force-quit stops ALL jobs and closes the port within 3 s" stopped_within_three_seconds
# Explicit repair must also work with the retained dead identity, before an app has reopened.
(cd "$T/b" && env $EB pnpm mac:install) > "$T/b-after-force-quit.log" 2>&1 && ST=0 || ST=$?
check "B: reinstall after force-quit exits 0 without a manual reopen" test "$ST" = 0
check "B: reinstall after force-quit starts the helper" until_ok 60 up "$PB"
check "B: reinstall after force-quit starts the runner" until_ok 20 runs b runner
# An older app has no identity file. Do not interpret that as an app that died.
mv "$T/home-b/state/app.pid" "$T/app.pid.saved"
sleep 2
check "B: no pid file (older app) leaves the helper running" up "$PB"
mv "$T/app.pid.saved" "$T/home-b/state/app.pid"
# Same live pid, different start: stand in for pid reuse. The watcher must not kill that process.
extra_jobs
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({pid:Number(process.argv[2]),start:"a different process start"}))' "$T/home-b/state/app.pid" "$$"
check "B: a reused pid stops ALL jobs and closes the port within 3 s" stopped_within_three_seconds
check "B: the unrelated process is still alive" kill -0 "$$"
pkill -TERM -fx "$(app b)/Contents/MacOS/AmpClient"
check "B: the app quits after identity mismatch" until_ok 20 gone b
open -g "$(app b)"
check "B: the app reopens after identity mismatch" until_ok 60 up "$PB"
# A dead identity must survive a watcher crash and be checked before the replacement starts a server.
L0=$(jpid b server)
kill -STOP "$L0"
pkill -KILL -fx "$(app b)/Contents/MacOS/AmpClient"
kill -KILL "$L0"
check "B: watcher crash with a dead app still unloads the jobs" until_ok 15 gone b
check "B: crash recovery closes the port" sh -c "! curl -s -o /dev/null -m 2 http://127.0.0.1:$PB/api/health"
open -g "$(app b)"
check "B: opening after watcher recovery starts the helper" until_ok 60 up "$PB"
# Race a replacement owner against cleanup, rather than reopening only after jobs are gone.
for ROUND in 1 2 3; do
  pkill -KILL -fx "$(app b)/Contents/MacOS/AmpClient"
  open -n -g "$(app b)"
  sleep 2
  check "B: immediate reopen keeps the helper and runner running (round $ROUND)" jobsok b
done

echo "== Refusals"
git -C "$T/b" checkout -q -b other
(cd "$T/b" && env $EB pnpm mac:update) > "$T/refuse-branch.log" 2>&1 && ST=0 || ST=$?
check "update on another branch stops" sh -c "test $ST != 0 && grep -q 'not main' '$T/refuse-branch.log'"
git -C "$T/b" checkout -q main
L1=$(shasum "$T/home-b/launcher.mjs")
(cd "$T/b" && env -i HOME="$HOME" PATH=/usr/bin:/bin $EB sh scripts/mac.sh install) > "$T/refuse-tools.log" 2>&1 && ST=0 || ST=$?
check "a missing tool stops the install before any change" sh -c "test $ST != 0 && grep -q 'node' '$T/refuse-tools.log' && test \"\$(shasum '$T/home-b/launcher.mjs')\" = '$L1'"
(cd "$T/b" && env AMC_INSTANCE=x sh scripts/mac.sh install) > "$T/refuse-instance.log" 2>&1 && ST=0 || ST=$?
check "a test copy without its own port and runner ID stops" sh -c "test $ST != 0 && grep -q 'AMC_LIVE_PORT' '$T/refuse-instance.log'"

usual > "$T/usual-after"
check "the usual copy is unchanged" cmp -s "$T/usual-before" "$T/usual-after"
# The server may restart only for a deploy, which changes builds/current.
SP1=$(spid); CUR1=$(readlink "$HOME/.amp-malleable-client/builds/current" || true)
check "the usual server did not restart (or a push deployed: $CUR0 -> $CUR1)" sh -c "test '$SP0' = '$SP1' || test '$CUR0' != '$CUR1'"
diff "$T/usual-before" "$T/usual-after" || true
echo "$FAILS failed"
[ "$FAILS" = 0 ]
