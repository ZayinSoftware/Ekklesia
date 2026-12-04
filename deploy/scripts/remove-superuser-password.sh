#!/usr/bin/env bash
#
# Removes the bootstrap superuser's network password (ADR 0102 §6, database trust boundaries
# §10.4). The password in `postgres.env` exists only so the image can initialize a new cluster; once
# the cluster exists, the superuser is reached through the `postgres` container's own socket, which
# trusts local connections and nothing else (`postgres/pg_hba.conf`). Afterwards no network credential
# for the superuser exists anywhere.
#
# The installer (`deploy/ekklesia-install`) runs it once the database roles are provisioned and the
# migrations applied, then removes POSTGRES_PASSWORD from `postgres.env` and recreates `postgres`.
# On an installation made by hand, run it the same way, with the same Compose arguments as every
# other command, and then delete the POSTGRES_PASSWORD line from `postgres.env` yourself:
#
#   bash scripts/remove-superuser-password.sh -f compose.yaml
#
# Recovery mode, which needs a temporary password, sets one through the socket first and removes it
# again with this script (deploy/README.md, "Recovery mode").
#
# Idempotent. It then checks `pg_authid`: it fails if any superuser still has a password.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "remove-superuser-password: docker is required." >&2
  exit 69
}

psql_socket() {
  docker compose "$@" exec -T postgres \
    sh -c 'exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set superuser="$POSTGRES_USER"'
}

if ! psql_socket "$@" >/dev/null <<'SQL'; then
ALTER ROLE :"superuser" PASSWORD NULL;
SQL
  echo "remove-superuser-password: the change failed; nothing was changed. Is postgres up?" >&2
  exit 1
fi

remaining="$(
  psql_socket "$@" <<'SQL'
SELECT count(*) FROM pg_authid WHERE rolsuper AND rolpassword IS NOT NULL;
SQL
)" || {
  echo "remove-superuser-password: the result could not be checked." >&2
  exit 1
}
if [[ "$remaining" != "0" ]]; then
  echo "remove-superuser-password: ${remaining} superuser(s) still have a password." >&2
  exit 1
fi

echo "The superuser has no network password; it is reachable only through the postgres container's socket."
