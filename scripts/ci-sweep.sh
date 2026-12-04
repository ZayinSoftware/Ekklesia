#!/usr/bin/env bash
# Removes disposable CI stacks from the Docker daemon: containers, networks, volumes, images, and
# staging directories on the Docker host.
#
#   bash scripts/ci-sweep.sh --stale [--max-age-seconds N]   any CI stack older than N (default 3 h)
#   bash scripts/ci-sweep.sh --job                           this job's own stacks, at any age
#
# `--stale --prefix P` narrows the sweep to stacks whose names begin with P, which must itself begin
# with the CI prefix: it can only ever narrow a sweep, never widen one. scripts/test-ci-sweep.sh
# confines its short thresholds with it, because the daemon is shared and another job's live stack
# may be on it right now.
#
# Every CI script already removes its own stack in an EXIT trap, but a trap never runs when the runner
# kills the job container: a cancelled or superseded job (the server honours `concurrency`), or
# the runner's own time limit. So each workflow job that starts stacks ends with `--job` in an
# `if: always()` step, and begins with `--stale`, which catches whatever a killed job left before
# it could clean up.
#
# What a stack is, and how it is found, is defined in scripts/lib/ci-project.sh: a Compose project
# named with the `ekklesia-ci-` prefix (Compose labels everything it creates with that name), plus
# anything labeled EKKLESIA_CI_LABEL. Nothing outside that prefix is ever touched, at any age.
#
# --stale's threshold is far above any job's run time, so a stack another job on this daemon is using
# right now is never young enough to match. --job refuses to run outside CI: locally, its prefix would
# match a developer's own stacks.
#
# Best effort by design: a resource that cannot be removed is reported, and the sweep goes on. Output
# names resources only; nothing a stack holds is printed.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"

compose_label="com.docker.compose.project"
mode=""
max_age_seconds="${EKKLESIA_CI_SWEEP_MAX_AGE_SECONDS:-10800}"
narrow_prefix=""

usage() {
  echo "usage: ci-sweep.sh --stale [--max-age-seconds N] [--prefix P] | --job" >&2
  exit 2
}

while (($# > 0)); do
  case "$1" in
  --stale | --job)
    [[ -z "$mode" ]] || usage
    mode="${1#--}"
    ;;
  --max-age-seconds)
    [[ "${2:-}" =~ ^[0-9]+$ ]] || usage
    max_age_seconds="$2"
    shift
    ;;
  --prefix)
    [[ "${2:-}" == "$EKKLESIA_CI_PREFIX"?* ]] || usage
    narrow_prefix="$2"
    shift
    ;;
  *) usage ;;
  esac
  shift
done
[[ -n "$mode" ]] || usage
[[ -z "$narrow_prefix" || "$mode" == stale ]] || usage

if [[ "$mode" == job ]]; then
  [[ -n "${GITHUB_RUN_ID:-}" ]] || {
    echo "ci-sweep: --job runs only in CI (GITHUB_RUN_ID is unset); locally it would match your own stacks." >&2
    exit 2
  }
  prefix="$(ci_job_prefix)"
  cutoff=""
else
  prefix="${narrow_prefix:-$EKKLESIA_CI_PREFIX}"
  cutoff="$(($(date +%s) - max_age_seconds))"
fi

if ! docker info >/dev/null 2>&1; then
  echo "ci-sweep: no Docker daemon reachable; nothing to sweep."
  exit 0
fi

removed=0
warn() {
  echo "ci-sweep: warning: $*" >&2
}

# selected <project> <created>: whether a resource belongs to the sweep.
selected() {
  local project="$1" created="$2" seconds
  [[ -n "$project" && "$project" == "$prefix"* ]] || return 1
  [[ -z "$cutoff" ]] && return 0
  seconds="$(date -d "$created" +%s 2>/dev/null)" || return 1
  ((seconds <= cutoff))
}

# --- Containers: Compose's own, and those a script started itself --------------------------------
mapfile -t containers < <(
  {
    docker ps --all --quiet --no-trunc --filter "label=${compose_label}"
    docker ps --all --quiet --no-trunc --filter "label=${EKKLESIA_CI_LABEL}"
  } | sort -u
)
for id in "${containers[@]}"; do
  [[ -n "$id" ]] || continue
  record="$(docker inspect --format \
    "{{index .Config.Labels \"${compose_label}\"}}|{{index .Config.Labels \"${EKKLESIA_CI_LABEL}\"}}|{{.Created}}|{{.Name}}" \
    "$id" 2>/dev/null)" || continue
  IFS='|' read -r compose_project ci_project created name <<<"$record"
  project="${compose_project:-$ci_project}"
  selected "$project" "$created" || continue
  if docker rm --force --volumes "$id" >/dev/null 2>&1; then
    echo "ci-sweep: removed container ${name#/} (${project})"
    removed=$((removed + 1))
  else
    warn "could not remove container ${name#/}"
  fi
done

# --- Image builders the installer test created (ADR 0102 S2a) ----------------------------------------
# A buildx builder runs as a container named buildx_buildkit_<builder>0, with a volume
# buildx_buildkit_<builder>0_state. Neither carries a label, so they are found by name: the installer
# test names its builders with the CI prefix. The volume holds the build cache, about 2 GB.
mapfile -t builders < <(docker ps --all --format '{{.Names}}' --filter "name=^buildx_buildkit_${prefix}")
for name in "${builders[@]}"; do
  [[ "$name" == "buildx_buildkit_${prefix}"*0 ]] || continue
  created="$(docker inspect --format '{{.Created}}' "$name" 2>/dev/null)" || continue
  project="${name#buildx_buildkit_}"
  project="${project%0}"
  selected "$project" "$created" || continue
  if docker rm --force "$name" >/dev/null 2>&1; then
    echo "ci-sweep: removed builder container ${name}"
    removed=$((removed + 1))
  else
    warn "could not remove builder container ${name}"
  fi
done
mapfile -t builder_volumes < <(docker volume ls --quiet --filter "name=^buildx_buildkit_${prefix}")
for name in "${builder_volumes[@]}"; do
  [[ "$name" == "buildx_buildkit_${prefix}"*0_state ]] || continue
  created="$(docker volume inspect --format '{{.CreatedAt}}' "$name" 2>/dev/null)" || continue
  project="${name#buildx_buildkit_}"
  project="${project%0_state}"
  selected "$project" "$created" || continue
  if docker volume rm --force "$name" >/dev/null 2>&1; then
    echo "ci-sweep: removed builder volume ${name}"
    removed=$((removed + 1))
  else
    warn "could not remove builder volume ${name}"
  fi
done

# --- Networks: anything still attached (a job container) is disconnected, never removed ---------
# Compose's own, and those a script or test suite created itself under the CI label (#299).
mapfile -t networks < <(
  {
    docker network ls --quiet --no-trunc --filter "label=${compose_label}"
    docker network ls --quiet --no-trunc --filter "label=${EKKLESIA_CI_LABEL}"
  } | sort -u
)
for id in "${networks[@]}"; do
  [[ -n "$id" ]] || continue
  # A network's creation time is a time value, not a string: ask for RFC 3339, which `date` reads.
  record="$(docker network inspect --format \
    "{{index .Labels \"${compose_label}\"}}|{{index .Labels \"${EKKLESIA_CI_LABEL}\"}}|{{.Created.Format \"2006-01-02T15:04:05Z07:00\"}}|{{.Name}}" \
    "$id" 2>/dev/null)" || continue
  IFS='|' read -r compose_project ci_project created name <<<"$record"
  project="${compose_project:-$ci_project}"
  selected "$project" "$created" || continue
  for endpoint in $(docker network inspect --format '{{range $id, $_ := .Containers}}{{$id}} {{end}}' "$id" 2>/dev/null); do
    docker network disconnect --force "$id" "$endpoint" >/dev/null 2>&1 ||
      warn "could not disconnect a container from network ${name}"
  done
  if docker network rm "$id" >/dev/null 2>&1; then
    echo "ci-sweep: removed network ${name} (${project})"
    removed=$((removed + 1))
  else
    warn "could not remove network ${name}"
  fi
done

# --- Volumes ---------------------------------------------------------------------------------------
mapfile -t volumes < <(
  {
    docker volume ls --quiet --filter "label=${compose_label}"
    docker volume ls --quiet --filter "label=${EKKLESIA_CI_LABEL}"
  } | sort -u
)
for name in "${volumes[@]}"; do
  [[ -n "$name" ]] || continue
  record="$(docker volume inspect --format \
    "{{index .Labels \"${compose_label}\"}}|{{index .Labels \"${EKKLESIA_CI_LABEL}\"}}|{{.CreatedAt}}" \
    "$name" 2>/dev/null)" || continue
  IFS='|' read -r compose_project ci_project created <<<"$record"
  project="${compose_project:-$ci_project}"
  selected "$project" "$created" || continue
  if docker volume rm --force "$name" >/dev/null 2>&1; then
    echo "ci-sweep: removed volume ${name} (${project})"
    removed=$((removed + 1))
  else
    warn "could not remove volume ${name}"
  fi
done

# --- Images built for a stack ------------------------------------------------------------------------
# Also the development images deploy/ekklesia-install builds (ADR 0102 S1): it labels each with its
# instance's Compose project and when it built it, and the installer test's instances are named with
# the CI prefix.
install_project_label="org.ekklesia.install.project"
install_built_label="org.ekklesia.install.built"
mapfile -t images < <(
  {
    docker image ls --quiet --no-trunc --filter "label=${EKKLESIA_CI_LABEL}"
    docker image ls --quiet --no-trunc --filter "label=${install_project_label}"
  } | sort -u
)
for id in "${images[@]}"; do
  [[ -n "$id" ]] || continue
  # Judged by when CI built it (EKKLESIA_CI_CREATED_LABEL, or the installer's own label), never by
  # the image's own creation time, which BuildKit may have taken from its base. An image without
  # either label is never swept by age.
  record="$(docker image inspect --format \
    "{{index .Config.Labels \"${EKKLESIA_CI_LABEL}\"}}|{{index .Config.Labels \"${EKKLESIA_CI_CREATED_LABEL}\"}}|{{index .Config.Labels \"${install_project_label}\"}}|{{index .Config.Labels \"${install_built_label}\"}}" \
    "$id" 2>/dev/null)" || continue
  IFS='|' read -r ci_project ci_built install_project install_built <<<"$record"
  project="${ci_project:-$install_project}"
  built="${ci_built:-$install_built}"
  if [[ -n "$cutoff" ]]; then
    [[ "$built" =~ ^[0-9]+$ ]] || continue
    selected "$project" "@${built}" || continue
  else
    selected "$project" "" || continue
  fi
  if docker image rm --force "$id" >/dev/null 2>&1; then
    echo "ci-sweep: removed image ${id#sha256:} (${project})"
    removed=$((removed + 1))
  else
    warn "could not remove image ${id#sha256:}"
  fi
done

# --- Staging directories on the Docker host ------------------------------------------------------
# A deploy smoke run inside a job container stages its mounted files under the Docker host's /tmp,
# named for its project, as root-owned files; they hold that run's disposable secrets and keys. They
# are removed with the same pinned image that created them. If that image is not on this daemon, no
# smoke has staged anything here.
image="$(sed -n 's/^[[:space:]]*image: \(postgres:[^[:space:]]*\)$/\1/p' "$repository_root/deploy/compose.yaml" | head -1)"
if [[ -n "$image" ]] && docker image inspect "$image" >/dev/null 2>&1; then
  age=()
  # `find -mmin +0` does not match something younger than a minute, so a threshold under a minute
  # sweeps without an age filter, like the rest of this script.
  if [[ -n "$cutoff" ]] && ((max_age_seconds >= 60)); then
    age=(-mmin "+$((max_age_seconds / 60))")
  fi
  if staged="$(docker run --rm --entrypoint find -v /tmp:/host-tmp "$image" \
    /host-tmp -mindepth 1 -maxdepth 1 -type d -name "${prefix}*" "${age[@]}" \
    -print -exec rm -rf {} + 2>/dev/null)"; then
    while IFS= read -r directory; do
      [[ -n "$directory" ]] || continue
      echo "ci-sweep: removed staging directory /tmp/${directory#/host-tmp/}"
      removed=$((removed + 1))
    done <<<"$staged"
  else
    warn "could not sweep staging directories on the Docker host"
  fi
fi

echo "ci-sweep: ${mode} sweep removed ${removed} resource(s)."
