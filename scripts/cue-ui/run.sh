#!/usr/bin/env bash
# Rendered checks of Cue on the fixture preview, in an Amp orb: `bash scripts/cue-ui/run.sh [ui edge parity rail direction producer]`.
# Each suite drives agent-browser against a loopback harness (proxy.mjs) that adds the preview owner's headers,
# so no portal sign-in or account is involved. Before each suite the preview's disposable Cue database is moved
# aside (never deleted) and the preview restarts. Screenshots go to .amp/in/orb-backup/cue-ui-<suite>/.
set -eu
cd "$(dirname "$0")/../.."
state=.amp/in/orb-backup; mkdir -p "$state"
port=${CUE_UI_PORT:-31475}
export CUE_UI_BASE="http://127.0.0.1:$port/"

reset() {
  amp orb service stop client-preview >/dev/null 2>&1 || true
  systemctl is-active --quiet amp-svc-client-preview.service && { echo "could not stop the preview" >&2; return 1; }
  [ -d "$state/preview-home/cue-fixture" ] && mv "$state/preview-home/cue-fixture" "$state/preview-home/cue-fixture-$1-$(date +%s)"
  amp orb services ensure >/dev/null
  # The preview listens on a port the orb assigns and checks the portal host it started with: read both from the process.
  local pid; pid=$(systemctl show -p MainPID --value amp-svc-client-preview.service)
  for i in $(seq 30); do
    local inodes; inodes=$(for q in $pid $(pgrep -P "$pid"); do for fd in /proc/$q/fd/*; do readlink "$fd"; done 2>/dev/null | grep -o '[0-9]\+'; done | sort -u)
    awk 'NR>1 && $4=="0A"{split($2,a,":"); print strtonum("0x"a[2]), $10}' /proc/net/tcp /proc/net/tcp6 | grep -wF "$inodes" | awk '{print $1}' | head -1 > "$state/cue-ui-upstream-port"
    [ -s "$state/cue-ui-upstream-port" ] && break; sleep 1
  done
  for q in $pid $(pgrep -P "$pid"); do tr '\0' '\n' < /proc/$q/environ 2>/dev/null | sed -n 's|^PUBLIC_URL=https://\([^/]*\).*|\1|p'; done | head -1 > "$state/cue-ui-upstream-host"
  for q in $pid $(pgrep -P "$pid"); do tr '\0' '\n' < /proc/$q/environ 2>/dev/null | sed -n 's|^AMC_PREVIEW_OWNER_ID=||p'; done | head -1 > "$state/cue-ui-upstream-owner"
  for f in port host owner; do [ -s "$state/cue-ui-upstream-$f" ] || { echo "could not read the preview's $f" >&2; return 1; }; done
  for i in $(seq 30); do curl -sf "http://127.0.0.1:$(cat "$state/cue-ui-upstream-port")/healthz" >/dev/null && return; sleep 1; done
  echo "fixture preview did not answer after reset" >&2; return 1
}

amp orb service list 2>/dev/null | grep -q "amp-svc-cue-ui-test.service .* running" || { reset start; amp orb service start cue-ui-test --port "$port" --command "PORT=$port node scripts/cue-ui/proxy.mjs" >/dev/null; }
for i in $(seq 30); do curl -sf "${CUE_UI_BASE}api/cue" >/dev/null && break; sleep 1; done
suites=("$@"); [ ${#suites[@]} -gt 0 ] || suites=(ui edge parity rail direction producer)
for s in "${suites[@]}"; do
  reset "$s"
  echo "== $s"; timeout 600 node "scripts/cue-ui/check-$s.mjs"
done
