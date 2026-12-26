# shellcheck shell=bash
# Docker's listings and inspections, stubbed as a function for the installer's ownership checks
# (refuse_foreign_resources) in tests/installer-backup-service.test.ts and
# tests/installer-backup-destination.test.ts, and for the restore check's own project
# (remove_check_project) in tests/installer-backup-check.test.ts. Sourced after the installer, so it
# takes the place of its `docker` wrapper. From files under $WORK/fake: `docker-ps-<filter>` holds the
# containers a `docker ps --filter <filter>` lists, `docker-networks` is `docker network ls`'s listing
# (ID, name and Compose project, tab-separated), `docker-volumes` is `docker volume ls`'s (name and
# Compose project, tab-separated), `docker-owner-<id>` is the installation id a resource carries, and
# `docker-fail-<filter>` makes that container listing fail. A container with `docker-ends-<id>` ends and
# is removed (`run --rm`) once it is listed: it leaves its listing when it is inspected, which fails;
# where that file holds a filter, that container listing fails from then on. `docker-mute-<id>` holds
# how many more inspections of a resource Docker still lists fail. A removal (`rm`, `volume rm`,
# `network rm`) is appended to `docker-calls` and takes the resource out of its listing, unless
# `docker-stuck-<id>` exists, which makes it fail. Anything else fails.
docker_unlist_container() { # docker_unlist_container <id>
  local file
  for file in "$WORK"/fake/docker-ps-*; do
    if [[ -f "$file" ]]; then
      ID="$1" awk '$0 != ENVIRON["ID"]' "$file" >"$file.next" && mv -f -- "$file.next" "$file"
    fi
  done
}

docker() {
  local last="${*: -1}" file left
  case "$1 $2" in
  "ps --all")
    [[ ! -e "$WORK/fake/docker-fail-${last}" ]] || return 1
    cat -- "$WORK/fake/docker-ps-${last}" 2>/dev/null
    return 0
    ;;
  "network ls")
    cat -- "$WORK/fake/docker-networks" 2>/dev/null
    return 0
    ;;
  "volume ls")
    cat -- "$WORK/fake/docker-volumes" 2>/dev/null
    return 0
    ;;
  "container inspect" | "network inspect" | "volume inspect")
    if [[ -e "$WORK/fake/docker-ends-${last}" ]]; then
      docker_unlist_container "$last"
      file="$(<"$WORK/fake/docker-ends-${last}")"
      [[ -z "$file" ]] || : >"$WORK/fake/docker-fail-${file}"
      return 1
    fi
    file="$WORK/fake/docker-mute-${last}"
    if [[ -e "$file" ]] && left="$(<"$file")" && ((left > 0)); then
      printf '%s' "$((left - 1))" >"$file"
      return 1
    fi
    cat -- "$WORK/fake/docker-owner-${last}" 2>/dev/null
    return 0
    ;;
  "rm --force")
    printf 'rm %s\n' "$last" >>"$WORK/fake/docker-calls"
    [[ ! -e "$WORK/fake/docker-stuck-${last}" ]] || return 1
    docker_unlist_container "$last"
    return 0
    ;;
  "volume rm" | "network rm")
    printf '%s rm %s\n' "$1" "$last" >>"$WORK/fake/docker-calls"
    [[ ! -e "$WORK/fake/docker-stuck-${last}" ]] || return 1
    file="$WORK/fake/docker-${1}s"
    if [[ -f "$file" ]]; then
      ID="$last" awk -F'\t' '$1 != ENVIRON["ID"]' "$file" >"$file.next" && mv -f -- "$file.next" "$file"
    fi
    return 0
    ;;
  esac
  return 1
}
