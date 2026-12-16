#!/usr/bin/env bash
# Build a detached test snapshot from two immutable inputs. No branch or working tree changes.
set -euo pipefail
base=43d533d6e9512b4c8478a6439eab45be958e8a7f
m8=c3589600ba0a92ddc6bd4c507cbf6b5eb66491ad
m6=$(git rev-parse --verify origin/cue-next-m6^{commit})
[[ $(git rev-parse HEAD) == "$m6" ]]
git merge-base --is-ancestor "$base" "$m6"
git merge-base --is-ancestor "$m8" origin/cue-next-m8
mkdir -p .amp/in/orb-backup
dir=$(mktemp -d .amp/in/orb-backup/m6-index-XXXXXX)
trap 'rm -f "$dir/index"; rmdir "$dir"' EXIT
export GIT_INDEX_FILE="$PWD/$dir/index"
git read-tree "$m8"
git diff "$base" "$m6" -- server ui ':!server/model-accounts.ts' ':!ui/components/CueView.svelte' | git apply --cached -3
git show "$m6:scripts/m6-combination.patch" | git apply --cached --unidiff-zero
git restore --staged --source="$m6" scripts/m6-combination.test.ts scripts/test-{m6,model-discussion,trial}.ts
git commit-tree "$(git write-tree)" -p "$m8" -m "Disposable M6 trial $m6 with M8 $m8"
