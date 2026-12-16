#!/usr/bin/env bash
# Break one guard at a time in disposable copies. Require the intended assertion, not just a nonzero exit.
set -eu
mkdir -p .amp/in/orb-backup
dir=$(mktemp -d .amp/in/orb-backup/controls-XXXXXX)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/scripts"
cp scripts/test-reading-isolation.ts "$dir/scripts/"
cp -R server "$dir/"

check() {
  local name=$1 scenario=$2 file=$3 mutation=$4 expected=$5
  sed "$mutation" "server/$file.ts" > "$dir/server/$file.ts"
  if cmp -s "server/$file.ts" "$dir/server/$file.ts" ||
     node --import tsx --test --test-name-pattern=": $scenario\$" "$dir/scripts/test-reading-isolation.ts" > "$dir/result" 2>&1 ||
     ! grep -Fq "$expected" "$dir/result"; then
    echo "Control failed: $name" >&2
    cat "$dir/result" >&2
    exit 1
  fi
  echo "Caught $name ($scenario): $expected"
  cp "server/$file.ts" "$dir/server/$file.ts"
}

# Try the selected direct provider first and hide its failure behind a normal Puck reading.
leak="s|interpret: prompt => askPuck|interpret: async prompt => { await (await import('./model-setup.ts')).localModels().bind(async () => '')(prompt, async () => '', new AbortController().signal).catch(() => {}); return askPuck|; /interpret: async prompt/s|prompt),|prompt); },|"
check 'extra ChatGPT turn' chatgpt coordinator-service "$leak" 'direct provider request'
check 'extra Claude turn' claude coordinator-service "$leak" 'direct provider request'
check 'hidden Codex process' claude coordinator-service \
  "s|interpret: prompt => askPuck(CUE_BACKGROUND, prompt),|interpret: async prompt => { (await import('node:child_process')).spawn('codex', ['exec', prompt]); return askPuck(CUE_BACKGROUND, prompt); },|" 'process:codex exec'
check 'wrong creation mode' chatgpt amp/internal "s/agentMode: 'puck'/agentMode: 'smart'/" 'wrong creation route'
check 'wrong archive command' chatgpt amp/cli "s/'threads', 'archive', id/'threads', 'archive', '--unarchive', id/" 'process:amp threads archive --unarchive T-fail'
check 'ignored work archive' claude coordinator-service 's/t.archived || t.creatorUserID/t.creatorUserID/' 'archived work left the ask open'
check 'silent switch' chatgpt-disconnected coordinator-service \
  "s|interpret: prompt => askPuck(CUE_BACKGROUND, prompt),|interpret: async prompt => { await (await import('./model-setup.ts')).localModels().change({ action: 'puck' }); return askPuck(CUE_BACKGROUND, prompt); },|" 'selection changed'
check 'wrong socket mode' claude-signed-out coordinator-service "/text: prompt }/s/'puck'/'smart'/" 'send:T-fail:smart'
check 'wrong answer check mode' chatgpt coordinator-service \
  "/text: prompt }/s/'puck'/prompt.startsWith('Cue answer check') ? 'smart' : 'puck'/" 'send:T-answer:smart'
check 'missing archive' chatgpt coordinator-service 's/archive: thread => threads.archive(thread)/archive: async () => {}/' 'archive:T-fail'
check 'lost archive retry' chatgpt-lost puck-ask 's/n >= 3/n >= 1/' 'wrong archive backlog'
check 'restart waits for backoff' claude coordinator-service 's/now || retest ?/now ?/' 'restart missed due reports'
check 'opened question rewritten' claude cue-store 's/flag.locked ? old.question : change.content.question/change.content.question/' 'Keep $249?'
