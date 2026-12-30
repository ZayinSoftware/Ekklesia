#!/usr/bin/env bash
# Proves the browser setup's pairing (ADR 0135 §4) as a person meets it: the built page in Chromium,
# Firefox and WebKit, against the connector's own image, run as the installer runs it, unprivileged,
# read-only and behind one published UDP port.
#
#   bash scripts/test-setup-page.sh                                  builds the connector's image first
#   EKKLESIA_SETUP_CONNECTOR_IMAGE=<image> bash scripts/test-setup-page.sh      uses an existing one
#
# The browsers come from Playwright's image, pinned by its multi-architecture index digest, at exactly
# the version `@ekklesia/setup` names (tests/setup-connector-image.test.ts), and are driven by the copy
# of Playwright that `pnpm install` checked against the lockfile: nothing else is downloaded, and
# nothing is installed on this computer. Nothing is pushed or published.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"

browser_image="mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199"
# On loopback only: whoever reaches a Playwright server can drive its browsers.
browser_port="${EKKLESIA_SETUP_BROWSER_PORT:-18590}"
project="$(ci_project_name setup)"
connector_image="${EKKLESIA_SETUP_CONNECTOR_IMAGE:-}"
built_image=""

fail() {
  echo "test-setup-page: $*" >&2
  exit 1
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  docker rm --force "${project}-browsers" >/dev/null 2>&1 || true
  if [[ -n "$built_image" ]]; then
    docker image rm --force "$built_image" >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

command -v docker >/dev/null || fail "docker is required."

if [[ -z "$connector_image" ]]; then
  echo "==> Building the setup connector's image from this checkout"
  built_image="ekklesia-ci:${GITHUB_SHA:-local}-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-1}-setup-$$"
  connector_image="$built_image"
  DOCKER_BUILDKIT=1 docker build --quiet --file deploy/setup-connector.Dockerfile \
    --label "${EKKLESIA_CI_LABEL}=${project}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" \
    --tag "$connector_image" . >/dev/null || fail "the connector's image did not build."
fi

echo "==> Building the setup page"
pnpm --filter "@ekklesia/setup..." run build >/dev/null || fail "the setup page did not build."

echo "==> Starting the browsers"
playwright="$(cd "$(readlink -f surfaces/setup/node_modules/playwright)/../playwright-core" && pwd -P)" ||
  fail "run pnpm install first."
docker run --detach --name "${project}-browsers" --label "${EKKLESIA_CI_LABEL}=${project}" \
  --network host --ipc host --init --user pwuser --workdir /home/pwuser \
  --volume "${playwright}:/opt/playwright-core:ro" "$browser_image" \
  node /opt/playwright-core/cli.js run-server --port "$browser_port" --host 127.0.0.1 >/dev/null ||
  fail "the browsers did not start."
for ((second = 0; ; second += 1)); do
  if docker logs "${project}-browsers" 2>&1 | grep -q "Listening on"; then
    break
  fi
  ((second < 60)) || {
    docker logs "${project}-browsers" >&2 || true
    fail "the browsers did not answer."
  }
  sleep 1
done

for browser in chromium firefox webkit; do
  echo "==> The setup page in ${browser}"
  BROWSER_SERVER="ws://127.0.0.1:${browser_port}/" \
    node surfaces/setup/scripts/browser-proof.mjs --browser "$browser" --image "$connector_image" ||
    fail "the setup page failed in ${browser}."
done

echo "Setup page check passed in every browser."
