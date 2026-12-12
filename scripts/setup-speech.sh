#!/bin/sh
# Invoked from the installed checkout, before opening the app.
set -eu
printf 'Set up local voice now? Packages and up to 2.8 GB of speech models. (Y/n) '
read -r answer || exit 0
case "$answer" in ''|y|Y|yes|Yes|YES) ;; *) exit 0 ;; esac
echo 'Installing voice packages…'
uv sync --frozen --project voice
echo 'Checking speech models and downloading missing files…'
voice/.venv/bin/python -I -B scripts/speech-models.py install --terminal
