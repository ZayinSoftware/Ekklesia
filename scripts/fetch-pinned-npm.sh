#!/usr/bin/env bash
# Fetches the pinned npm for a job of the release workflow (ADR 0108 §8) into an empty directory,
# checked against its published sha512 before anything in it runs, and names its npm-cli.js: on
# standard output, and as the step output `npm_cli` inside GitHub Actions. Nothing is installed, and
# no other npm is ever used.
#
#   bash scripts/fetch-pinned-npm.sh <empty directory>
set -euo pipefail

fail() {
  echo "error: $*" >&2
  exit 1
}

# shellcheck source=scripts/lib/pinned-npm.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/pinned-npm.sh"

[[ $# -eq 1 && -n "$1" ]] || fail "usage: fetch-pinned-npm.sh <empty directory>"
mkdir -p -- "$1"
[[ -z "$(ls -A -- "$1")" ]] || fail "the directory for the pinned npm must be empty"
work="$(cd -- "$1" && pwd)"
pinned_npm_fetch "$work"
echo "npm $PINNED_NPM_VERSION, checked against its published integrity: $pinned_npm_cli"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "npm_cli=$pinned_npm_cli" >>"$GITHUB_OUTPUT"
fi
