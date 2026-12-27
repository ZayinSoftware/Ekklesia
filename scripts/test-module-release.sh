#!/usr/bin/env bash
# Proves the module release tool (`scripts/module-release/`, ADR 0141): every phase, as a module's
# release workflow runs it, against a fake GitHub that enforces the real rulesets, with the pinned
# GitHub CLI and a test Sigstore instance. No real server, credential, or tag is touched.
#
#   bash scripts/test-module-release.sh
#
# It needs Python 3.11 or later, Git, Node, and the network once, for the pinned GitHub CLI. The tests
# run in as many processes as there are processors.
set -Eeuo pipefail

cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-module-release-XXXXXX")"
trap 'rm -rf -- "$work"' EXIT

export EKKLESIA_TEST_GH_ARCHIVE="${EKKLESIA_TEST_GH_ARCHIVE:-$work/gh.tar.gz}"
[[ -f "$EKKLESIA_TEST_GH_ARCHIVE" ]] ||
  node deploy/scripts/release-authorization.mjs acquire "$EKKLESIA_TEST_GH_ARCHIVE"

export PYTHONDONTWRITEBYTECODE=1
python3 tests/module-release/run.py
