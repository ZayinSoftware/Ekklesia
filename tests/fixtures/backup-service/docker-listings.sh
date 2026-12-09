# shellcheck shell=bash
# Docker's listings and inspections, stubbed as a function for the installer's ownership checks
# (refuse_foreign_resources) in tests/installer-backup-service.test.ts and
# tests/installer-backup-destination.test.ts. Sourced after the installer, so it takes the place of
# its `docker` wrapper. From files under $WORK/fake: `docker-ps-<filter>` holds the containers a
# `docker ps --filter <filter>` lists, `docker-networks` is `docker network ls`'s listing (ID, name and
# Compose project, tab-separated), `docker-owner-<id>` is the installation id a resource carries, and
# `docker-fail-<filter>` makes that container listing fail. Anything else fails.
docker() {
  local last="${*: -1}"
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
  "volume ls") return 0 ;;
  "container inspect" | "network inspect")
    cat -- "$WORK/fake/docker-owner-${last}" 2>/dev/null
    return 0
    ;;
  esac
  return 1
}
