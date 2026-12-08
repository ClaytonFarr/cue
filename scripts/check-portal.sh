#!/usr/bin/env bash
# Opens this orb's fixture preview through Amp's public portal proxy, signed in as
# the orb's owner, both as a browser tab and as the Portal tab's frame. Requests
# from inside the orb skip Amp's sign-in and always get 403, so they prove nothing.
# Usage: scripts/check-portal.sh [portal URL]   (default: the client-preview portal)
set -euo pipefail
url=${1:-$(amp orb services ensure --json | jq -r '.services[] | select(.name == "client-preview") | .publicURL')}
url=${url%/}; host=${url#https://}
ip=$(curl -fsS "https://dns.google/resolve?name=$host&type=A" | jq -r '[.Answer[] | select(.type == 1) | .data][0]')
jar=$(mktemp); trap 'rm -f "$jar"' EXIT
curl -fsS -o /dev/null --resolve "$host:443:$ip" -c "$jar" -L "$(amp portal login-url "$url/" 2>/dev/null)"
fail=0
for dest in document iframe; do
  code=$(curl -sS -o /dev/null -w '%{http_code}' --resolve "$host:443:$ip" -b "$jar" \
    -H 'Sec-Fetch-Site: cross-site' -H 'Sec-Fetch-Mode: navigate' -H "Sec-Fetch-Dest: $dest" "$url/")
  echo "$dest: $code"; [ "$code" = 200 ] || fail=1
done
[ $fail = 0 ] && echo "OK: $url opens for the owner in a browser tab and in the Portal tab"
exit $fail
