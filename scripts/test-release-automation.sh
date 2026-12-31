#!/usr/bin/env bash
# The release automation proof (ADR 0070, ADR 0108), never against the real GitHub or npm: every phase
# of scripts/release.ts and the publication tool, run as .github/workflows/release.yml runs them, as
# real processes, in order, against an in-process fake GitHub whose repository has the real rulesets
# and a release App, and the npm staging shim in front of a disposable, offline Verdaccio, with the
# real npm CLI pinned by its published sha512. It proves that
#
#   - nothing is pushed to main, nothing is written before every check passed, and a dry run changes
#     nothing;
#   - a release records its draft, branch and tag before anything reaches npm, stages the nine
#     packages, waits for the maintainer's approval, and publishes an immutable release only once
#     every package verifies, all describing one commit;
#   - an interrupted stage, a lost run, and a rerun are finished by running again, without skipping a
#     version or replacing a byte; an abandoned version is spent; a version published by hand is
#     never overwritten.
#
# First it proves the release authorization's verifier (`pnpm test:release-authorization`): the real
# pinned GitHub CLI against bundles signed by a test Sigstore instance. Then the release tool that every
# first-party module runs (`pnpm test:module-release`, ADR 0141), which signs with the same code.
#
#   bash scripts/test-release-automation.sh
#
# It builds the release trains from the committed tree, so it works on any commit, including a
# release commit: the seeded main always states 0.2.0-development. It needs Docker for Verdaccio,
# Python 3.11 or later for the module release tool, the network to fetch npm and the GitHub CLI once, and
# a pnpm store populated by `pnpm install` (it installs offline).
set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# shellcheck source=scripts/lib/compose-job-network.sh
source "$repository_root/scripts/lib/compose-job-network.sh"
# shellcheck source=scripts/lib/compose-diagnostics.sh
source "$repository_root/scripts/lib/compose-diagnostics.sh"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"
# shellcheck source=scripts/lib/npm-staging/registry.sh
source "$repository_root/scripts/lib/npm-staging/registry.sh"

fail() {
  echo "release automation proof failed: $*" >&2
  exit 1
}

command -v docker >/dev/null || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"
compose_job_network_initialize || fail "the current Docker job container could not be identified"
[[ -z "$(git status --porcelain)" ]] || fail "the tree has uncommitted changes: this proves the committed tree"

work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-release-automation-XXXXXX")"
project="$(ci_project_name release-automation)"
npm_staging_compose=(docker compose --project-name "$project" --file "$NPM_STAGING_COMPOSE_FILE")
npm_staging_prepare
COMPOSE_DIAGNOSTICS_SECRETS=()

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  npm_staging_stop || exit_status=1
  rm -rf "$work"
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "==> Proving the release authorization's verifier with the pinned GitHub CLI and a test Sigstore instance"
pnpm test:release-authorization

echo "==> Proving the module release tool against a fake GitHub, with the same verifier"
pnpm test:module-release

echo "==> Taking this tree at main's development version as the repository to release"
seed="$work/seed"
mkdir -p "$seed"
git archive HEAD | tar -x -C "$seed"
# The proof is written against a fixed base: main developing the 0.2 line (`0.2.0-development`,
# ADR 0082), with the real list of releases made before the move to GitHub, so the next release is
# 0.2.11. The commit it runs on may be a release commit, so the seed is set to that base first.
base_version="0.2.0-development"
current_version="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$seed/package.json")"
if [[ "$current_version" != "$base_version" ]]; then
  (cd "$seed" && node "$repository_root/scripts/release-version.ts" 0.2 >/dev/null)
fi
# The fake GitHub starts with none of this repository's own releases, so the seed starts with none of
# its records of versions resolved unfinished either (ADR 0108 §20): only the record's description is
# kept, and the proof writes the records its own history needs. A real record, such as 0.2.11
# abandoned, would otherwise spend the versions the proof releases.
sed -i '/^[^#]/d' "$seed/.github/unfinished-releases.txt"

echo "==> Fetching npm $NPM_STAGING_NPM_VERSION and checking it against its published integrity"
npm_staging_fetch_npm "$work"

echo "==> Starting a disposable, offline Verdaccio 6.11.4 with its one publishing account"
npm_staging_start

store="$(dirname "$(pnpm store path)")"

echo "==> Running the release phases against a fake GitHub and the npm staging shim"
EKKLESIA_TEST_WORK="$work" \
EKKLESIA_TEST_SEED="$seed" \
EKKLESIA_TEST_PNPM_STORE="$store" \
EKKLESIA_TEST_VERDACCIO_ORIGIN="$npm_staging_origin" \
EKKLESIA_TEST_VERDACCIO_TOKEN="$npm_staging_token" \
EKKLESIA_TEST_NPM_CLI="$npm_staging_npm_cli" \
  pnpm exec vitest run --config vitest.release.integration.config.ts

echo "Release automation proof passed."
