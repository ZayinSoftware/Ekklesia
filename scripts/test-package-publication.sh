#!/usr/bin/env bash
# The package train publication proof (ADR 0053, ADR 0108 §5 to §9), never against the real
# registry: the publication tool stages, waits for approval, verifies and promotes release trains
# with the real npm CLI, pinned by its published sha512, through the npm staging shim in front of a
# disposable, offline Verdaccio. The suite proves the first publication with the stage-only token,
# resuming an interrupted run, a partial approval, the placeholders' deprecation, trusted
# publishing, `latest` moving forward only, the hard stop on a spent version, a submission the run
# did not record, and the release workflow's own invocation of every phase.
#
#   bash scripts/test-package-publication.sh [--release <release directory>]
#
# With --release, the workflow invocation stages that release (CI hands it the package-release
# job's artifact). Without, it builds one from a worktree of HEAD, so local changes to the tool are
# tested against a release of the committed packages.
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
  echo "package publication proof failed: $*" >&2
  exit 1
}

release=""
while (($#)); do
  case "$1" in
  --release)
    release="${2:-}"
    shift 2 || fail "--release needs a directory"
    ;;
  *) fail "usage: test-package-publication.sh [--release <release directory>]" ;;
  esac
done

command -v docker >/dev/null || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"
compose_job_network_initialize || fail "the current Docker job container could not be identified"

work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-package-publication-XXXXXX")"
worktree="$work/release-checkout"
project="$(ci_project_name package-publication)"
npm_staging_compose=(docker compose --project-name "$project" --file "$NPM_STAGING_COMPOSE_FILE")
npm_staging_prepare

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  npm_staging_stop || exit_status=1
  if [[ -d "$worktree" ]]; then
    git -C "$repository_root" worktree remove --force "$worktree" >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -z "$release" ]]; then
  echo "==> Building a release of HEAD to stage"
  store="$(dirname "$(pnpm store path)")"
  git worktree add --detach --quiet "$worktree" HEAD
  (cd "$worktree" && pnpm install --offline --frozen-lockfile --store-dir "$store" --reporter=silent)
  node "$worktree/scripts/package-release.ts" --out "$work/release" >/dev/null
  release="$(find "$work/release" -mindepth 1 -maxdepth 1 -type d)"
fi
release="$(cd "$release" && pwd)"

echo "==> Fetching npm $NPM_STAGING_NPM_VERSION and checking it against its published integrity"
npm_staging_fetch_npm "$work"

echo "==> Starting a disposable, offline Verdaccio 6.11.4 with its one publishing account"
npm_staging_start

echo "==> Staging, approving, verifying and promoting release trains through the staging shim"
EKKLESIA_TEST_VERDACCIO_ORIGIN="$npm_staging_origin" \
EKKLESIA_TEST_VERDACCIO_TOKEN="$npm_staging_token" \
EKKLESIA_TEST_NPM_CLI="$npm_staging_npm_cli" \
EKKLESIA_TEST_RELEASE="$release" \
  pnpm exec vitest run --config vitest.packages.integration.config.ts

echo "Package publication proof passed."
