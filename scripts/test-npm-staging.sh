#!/usr/bin/env bash
# The npm staging test registry (ADR 0108 §15): the real npm CLI, pinned by its published sha512,
# stages, approves and moves dist-tags through the npm staging shim in front of a disposable,
# offline Verdaccio. Never the real registry: Verdaccio starts empty, has no uplink, and is removed
# with its volumes when the test ends.
#
#   bash scripts/test-npm-staging.sh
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
  echo "npm staging test failed: $*" >&2
  exit 1
}

(($# == 0)) || fail "usage: test-npm-staging.sh"
command -v docker >/dev/null || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"
compose_job_network_initialize || fail "the current Docker job container could not be identified"

work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-npm-staging-XXXXXX")"
project="$(ci_project_name npm-staging)"
npm_staging_compose=(docker compose --project-name "$project" --file "$NPM_STAGING_COMPOSE_FILE")
npm_staging_prepare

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

echo "==> Fetching npm $NPM_STAGING_NPM_VERSION and checking it against its published integrity"
npm_staging_fetch_npm "$work"

echo "==> Starting a disposable, offline Verdaccio 6.11.4 with its one publishing account"
npm_staging_start

echo "==> Staging and approving with npm $NPM_STAGING_NPM_VERSION through the staging shim"
EKKLESIA_TEST_VERDACCIO_ORIGIN="$npm_staging_origin" \
EKKLESIA_TEST_VERDACCIO_TOKEN="$npm_staging_token" \
EKKLESIA_TEST_NPM_CLI="$npm_staging_npm_cli" \
  pnpm exec vitest run --config vitest.npm-staging.integration.config.ts

echo "npm staging test passed."
