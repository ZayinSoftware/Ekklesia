#!/usr/bin/env bash
# Points this runner's Docker daemon at a pull-through mirror of Docker Hub, so the images CI pulls
# don't count against Docker Hub's limit for anonymous pulls (#117).
#
#   bash scripts/ci-docker-hub-mirror.sh                  configure the daemon, restart it, and check
#   bash scripts/ci-docker-hub-mirror.sh --print-merged   read a daemon.json on standard input, and
#                                                         print it with the mirror added (no changes)
#
# Docker Hub limits anonymous pulls per source address, and GitHub's hosted runners share addresses,
# so whether a job trips the limit depends on what else ran from its address. On 2026-12-06 it failed
# `installer-part (releases)` on main's push run, and a failed merge-group run would remove a pull
# request from the merge queue. The daemon asks the mirror first and falls back to Docker Hub when
# the mirror doesn't have an image or can't be reached, so a mirror outage costs time, not a run.
#
# The bytes can't change. Every image CI pulls is pinned by digest (`name:tag@sha256:…`), and the
# daemon checks what it receives against that digest whichever registry served it. The mirror holds
# no credential and needs none; nothing here logs in anywhere.
#
# What it covers: every pull the daemon makes, `docker run` and `docker compose` pulls, and builds on
# the daemon's own builder. A BuildKit builder running in its own container (the installer's
# `docker-container` builders) resolves images itself, past the daemon, so this also hands the
# job's later steps EKKLESIA_TEST_REGISTRY_MIRROR, the mirror's host name. scripts/test-installer.sh
# then gives the installer's builders the same mirror through buildx's own default BuildKit
# configuration, and the installer itself is unchanged.
#
# Only for a fresh hosted runner, which a job owns alone: it rewrites /etc/docker/daemon.json and
# restarts the daemon, so it runs before the job starts any container.

set -Eeuo pipefail

mirror="https://mirror.gcr.io"
daemon_config="/etc/docker/daemon.json"

# The daemon's configuration with the mirror added once, every other setting kept as it was.
merged() {
  jq --arg mirror "$mirror" \
    '(. // {}) | ."registry-mirrors" = (((."registry-mirrors" // []) - [$mirror]) + [$mirror])'
}

if [[ "${1:-}" == "--print-merged" ]]; then
  input="$(cat)"
  [[ -n "${input//[[:space:]]/}" ]] || input='{}'
  merged <<<"$input"
  exit 0
fi
if (($# != 0)); then
  echo "usage: bash scripts/ci-docker-hub-mirror.sh [--print-merged]" >&2
  exit 2
fi
if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
  echo "ci-docker-hub-mirror: refusing to reconfigure Docker outside GitHub Actions" >&2
  exit 2
fi

current='{}'
if sudo test -s "$daemon_config"; then
  current="$(sudo cat "$daemon_config")"
fi
updated="$(merged <<<"$current")"
printf '%s\n' "$updated" | sudo tee "$daemon_config.next" >/dev/null
sudo mv "$daemon_config.next" "$daemon_config"
sudo systemctl restart docker

for _ in $(seq 1 60); do
  if docker info >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

mirrors="$(docker info --format '{{json .RegistryConfig.Mirrors}}')"
if [[ "$mirrors" != *"${mirror#https://}"* ]]; then
  echo "ci-docker-hub-mirror: the daemon came back without the mirror: ${mirrors}" >&2
  exit 1
fi
echo "Docker Hub pulls ask ${mirror} first, then Docker Hub (daemon mirrors: ${mirrors})."

# For the job's later steps: the installer's BuildKit builders (scripts/test-installer.sh).
printf 'EKKLESIA_TEST_REGISTRY_MIRROR=%s\n' "${mirror#https://}" >>"$GITHUB_ENV"
