#!/usr/bin/env sh
# Publishes the current commit to a Hugging Face Docker Space (the public demo).
#   sh scripts/deploy-space.sh <owner>/<space>
# The Space gets this repo plus the Space settings header on its README. The audit PDFs stay on
# GitHub only (Spaces refuse plain binary files). Keys are set in the Space's Secrets, not here.
# Git asks for your Hugging Face username and a write token the first time.
set -e
SPACE="$1"
[ -n "$SPACE" ] || { echo "usage: sh scripts/deploy-space.sh <owner>/<space>"; exit 1; }
SRC="$(git rev-parse --show-toplevel)"
REV="$(git -C "$SRC" rev-parse --short HEAD)"
TMP="$(mktemp -d)"
git clone -q "$SRC" "$TMP/space"
cd "$TMP/space"
git rm -q docs/audit/*.pdf
{
  printf '%s\n' '---' 'title: Burse' 'emoji: 🗝️' 'colorFrom: yellow' 'colorTo: gray' 'sdk: docker' 'app_port: 7860' \
    'pinned: false' 'license: mit' 'short_description: School fees that reach the school, past Q-Day. On QoreChain.' '---' ''
  cat README.md
} > README.space.md
mv README.space.md README.md
git add README.md
git -c user.name="Burse deploy" -c user.email="deploy@burse.invalid" commit -q -m "Space build of $REV"
git push --force "https://huggingface.co/spaces/$SPACE" HEAD:main
echo "Pushed $REV to https://huggingface.co/spaces/$SPACE"
rm -rf "$TMP"
