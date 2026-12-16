#!/bin/sh
# The only online entry point. Both the installer and Settings use the job's
# checkout, Python and cache, not an activated venv or a shell's HF_HOME.
set -eu
cd "$(dirname "$0")"
unset VIRTUAL_ENV UV_PROJECT_ENVIRONMENT HF_HUB_CACHE HUGGINGFACE_HUB_CACHE
export HF_HOME="$HOME/.cache/huggingface" HF_HUB_DISABLE_TELEMETRY=1
rm -f .venv/voice-ready.json
echo environment
uv sync --frozen
check() {
  echo verifying
  HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PIP_NO_INDEX=1 UV_OFFLINE=1 .venv/bin/python server.py --check
}
# Existing weights (including a fresh checkout with no environment) may already
# suffice. Never contact the model hub in that case. Verify again in a fresh
# offline process after filling any gaps; only that process writes readiness.
if ! check; then
  echo models
  .venv/bin/python server.py --prepare
  check
fi
