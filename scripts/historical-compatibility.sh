#!/usr/bin/env bash
# Historical compatibility runner (ADR 0096 §9; docs/development/testing.md, *Historical
# compatibility*). Usage: `pnpm test:historical-compatibility [suite ...]`.
#
# Each earlier-release suite below ran, at its own pull request, "this release's" code against a
# database migrated only through its migration, beside an earlier release's own build. From migration
# 0023 on, the current release's code needs 0023, so it can no longer play that part, and those suites
# skip themselves in the current tree. This script runs each one **as it was**, pinned to two
# revisions:
#
#   - its source revision: the suite file and the "this release" code it drives, the last `main`
#     before migration 0023;
#   - its earlier-release revision: the build `EKKLESIA_EARLIER_CORE_DIST` names, the release before
#     the suite's migration (or, for management-restored, before task 18b).
#
# Each revision is checked out into a disposable worktree, installed from its own lockfile, and built
# with its own scripts; the suite then runs from the source worktree against this checkout's
# disposable PostgreSQL (scripts/test-migrations-integration.sh, EKKLESIA_INTEGRATION_WORKDIR). A suite
# that fails, or is skipped (its build did not fit), fails the run. Historical verification only: it
# is not part of `pnpm test:migrations:integration` or CI. Needs Docker, and the network for
# `pnpm install`. EKKLESIA_HISTORICAL_DIR chooses where the worktrees go, and EKKLESIA_HISTORICAL_KEEP=1
# keeps them for a rerun.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# The last `main` before migration 0023: task 18b and #253's fix, without task 18c.
readonly source_revision="0d8fd132e66cb38daff203b15fe1b97ba565cd77"

# suite | earlier-release revision | what that revision is
readonly suites=(
  "earlier-release-0018|8359e25145eb687a7333ee4e9a59022e13c96b5c|main before migration 0018 (task 14)"
  "earlier-release-0020|5f5dcb4a10bb4f86ae69843d66c6219a86cbfbd8|main before migration 0020 (task 15a)"
  "earlier-release-0021|41729dec0f9d7ee58230ebeccf3b4bec44b5b05a|main before migration 0021 (task 17a)"
  "earlier-release-0022|4cded829da7d58734659e8a7964447eb1735bc35|main before migration 0022 (task 17c)"
  "earlier-release-management-restored|9f52c9badb9ea9d49beb8f9a7fcff93d98a24443|main before task 18b"
)

workspace="${EKKLESIA_HISTORICAL_DIR:-${TMPDIR:-/tmp}/ekklesia-historical}"
mkdir -p "$workspace"
created=()

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  if [[ "${EKKLESIA_HISTORICAL_KEEP:-0}" != "1" ]]; then
    for tree in "${created[@]}"; do
      git worktree remove --force "$tree" >/dev/null 2>&1 || true
    done
  fi
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Checks out, installs, and builds one revision once, and sets `prepared` to its worktree. (Not a
# command substitution: the worktrees it adds must reach `created`, for cleanup.)
prepared=""
prepare() {
  local revision="$1"
  local tree="$workspace/$revision"
  if [[ ! -d "$tree" ]]; then
    git cat-file -e "$revision^{commit}" 2>/dev/null || git fetch --quiet origin
    git worktree add --quiet --detach "$tree" "$revision"
    created+=("$tree")
  fi
  if [[ "$(git -C "$tree" rev-parse HEAD)" != "$revision" ]]; then
    echo "historical: $tree is not at $revision" >&2
    exit 1
  fi
  if [[ ! -f "$tree/.historical-built" ]]; then
    echo "historical: installing and building ${revision:0:7}" >&2
    (cd "$tree" && pnpm install --frozen-lockfile --prefer-offline >"$tree/.historical-install.log" 2>&1 \
      && pnpm build >"$tree/.historical-build.log" 2>&1) || {
      echo "historical: ${revision:0:7} did not install or build; see $tree/.historical-*.log" >&2
      exit 1
    }
    touch "$tree/.historical-built"
  fi
  prepared="$tree"
}

selected=("$@")
known=" $(for entry in "${suites[@]}"; do printf '%s ' "${entry%%|*}"; done)"
for name in "${selected[@]}"; do
  if [[ "$known" != *" $name "* ]]; then
    echo "historical: no such suite: $name (known:$known)" >&2
    exit 2
  fi
done
prepare "$source_revision"
source_tree="$prepared"
failures=0
for entry in "${suites[@]}"; do
  IFS='|' read -r suite earlier description <<<"$entry"
  if ((${#selected[@]} > 0)) && [[ ! " ${selected[*]} " == *" $suite "* ]]; then
    continue
  fi
  prepare "$earlier"
  earlier_tree="$prepared"
  log="$workspace/$suite.log"
  echo "historical: $suite at ${source_revision:0:7}, earlier release ${earlier:0:7} ($description)"
  if EKKLESIA_INTEGRATION_WORKDIR="$source_tree" \
    EKKLESIA_EARLIER_CORE_DIST="$earlier_tree/core/dist" \
    bash scripts/test-migrations-integration.sh "core/tests/$suite.integration.ts" >"$log" 2>&1 \
    && grep -Eq '^ +Tests +[0-9]+ passed \([0-9]+\)$' <(sed 's/\x1b\[[0-9;]*m//g' "$log"); then
    echo "historical: $suite passed"
  else
    echo "historical: $suite FAILED or was skipped; see $log" >&2
    failures=$((failures + 1))
  fi
done

if ((failures > 0)); then
  echo "historical: $failures suite(s) did not pass" >&2
  exit 1
fi
echo "historical: every selected suite passed"
