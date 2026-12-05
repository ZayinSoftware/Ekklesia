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

# The npm the release workflow will run, checked against the integrity npm's registry publishes.
NPM_VERSION="11.21.3"
NPM_INTEGRITY="sha512-5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg=="

fail() {
  echo "npm staging test failed: $*" >&2
  exit 1
}

(($# == 0)) || fail "usage: test-npm-staging.sh"
command -v docker >/dev/null || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"
compose_job_network_initialize || fail "the current Docker job container could not be identified"

project="$(ci_project_name npm-staging)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-npm-staging-XXXXXX")"

if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
  export VERDACCIO_PORT="0"
  origin="http://verdaccio:4873"
else
  VERDACCIO_PORT="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')"
  export VERDACCIO_PORT
  origin="http://127.0.0.1:$VERDACCIO_PORT"
fi
compose=(docker compose --project-name "$project" --file scripts/lib/npm-staging/registry.compose.yaml)

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  compose_job_network_disconnect || exit_status=1
  "${compose[@]}" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || exit_status=1
  rm -rf "$work"
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "==> Fetching npm $NPM_VERSION and checking it against its published integrity"
tarball="$work/npm-$NPM_VERSION.tgz"
curl -fsS --retry 3 -o "$tarball" "https://registry.npmjs.org/npm/-/npm-$NPM_VERSION.tgz" ||
  fail "npm $NPM_VERSION could not be downloaded"
actual="$(node -e 'const fs = require("fs"), crypto = require("crypto"); process.stdout.write("sha512-" + crypto.createHash("sha512").update(fs.readFileSync(process.argv[1])).digest("base64"))' "$tarball")"
[[ "$actual" == "$NPM_INTEGRITY" ]] || fail "npm $NPM_VERSION does not match its published integrity"
mkdir "$work/npm"
tar -xzf "$tarball" -C "$work/npm" --no-same-owner
npm_cli="$work/npm/package/bin/npm-cli.js"
[[ -f "$npm_cli" ]] || fail "the npm tarball has no CLI"

# Masked in any Compose diagnostics below.
COMPOSE_DIAGNOSTICS_SECRETS=()

echo "==> Starting a disposable, offline Verdaccio 6.11.4"
"${compose[@]}" config --quiet || fail "the disposable registry's configuration is invalid"
if ! up_output="$("${compose[@]}" up --detach --wait --wait-timeout 180 verdaccio 2>&1)"; then
  compose_report_not_ready "$up_output" "${compose[@]}"
  fail "the disposable Verdaccio did not become ready"
fi
if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
  compose_job_network_connect verdaccio "${compose[@]}" || fail "the job could not join the registry's network"
fi

echo "==> Registering the registry's one publishing account"
password="publisher-$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
token="$(
  curl -fsS -X PUT -H "Content-Type: application/json" \
    --data "{\"name\":\"publisher\",\"password\":\"$password\"}" \
    "$origin/-/user/org.couchdb.user:publisher" |
    node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).token ?? "")'
)" || fail "the publishing account could not be registered"
[[ -n "$token" ]] || fail "the registry returned no token for the publishing account"
COMPOSE_DIAGNOSTICS_SECRETS=("$password" "$token")

echo "==> Staging and approving with npm $NPM_VERSION through the staging shim"
EKKLESIA_TEST_VERDACCIO_ORIGIN="$origin" \
EKKLESIA_TEST_VERDACCIO_TOKEN="$token" \
EKKLESIA_TEST_NPM_CLI="$npm_cli" \
  pnpm exec vitest run --config vitest.npm-staging.integration.config.ts

echo "npm staging test passed."
