#!/usr/bin/env bash
#
# Restores a backup run's database dump into the installation's database as the owner role, in one
# transaction that also records which dump it was (ADR 0102 §15 steps 2 and 3). The installer's
# restore (`deploy/ekklesia-install restore`) runs it, once the database is provisioned and empty,
# with the dump (the custom-format archive a backup's database part holds) on standard input and the
# same Compose arguments as every other command:
#
#   ... | bash scripts/restore-database.sh <owner role> <database> <mark> -f compose.yaml
#
# Inside `postgres`, pg_restore turns the archive into SQL, and psql runs it as the owner role over the
# container's own socket. Every object the dump makes therefore belongs to that role (--no-owner), and
# no privilege the dump records is granted (--no-privileges): provisioning grants them. The SQL opens
# with BEGIN. Only once pg_restore has read and written the whole archive does the same transaction
# record <mark> as the comment on schema public, which the owner role owns, and COMMIT. A dump that
# stops part-way, or a statement that fails, leaves no COMMIT: psql's session ends, and PostgreSQL rolls
# everything back. So the database is either as it was or holds the whole dump with its mark, and
# database-state.sh's `restore-mark` tells the installer which, after an interruption too.
#
# The dump is never written to a disk. pg_restore opens the SQL it writes with \restrict, so psql runs
# no meta-command the archive might carry. Exit status 0 means the transaction committed.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "restore-database: docker is required." >&2
  exit 69
}

if (($# < 3)); then
  echo "Usage: bash scripts/restore-database.sh <owner role> <database> <mark> [compose arguments...]" >&2
  exit 64
fi
owner="$1" database="$2" mark="$3"
shift 3
[[ "$owner" =~ ^[a-z_][a-z0-9_]{0,62}$ && "$database" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
  echo "restore-database: the owner role and the database must be plain PostgreSQL names." >&2
  exit 64
}
[[ "$mark" =~ ^ekklesia-restore:[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}:[0-9a-f]{64}$ ]] || {
  echo "restore-database: the mark must be ekklesia-restore:<run>:<database snapshot>." >&2
  exit 64
}

# pipefail inside the container too, so a pg_restore that failed fails this script, though psql, given
# no COMMIT, ended without an error of its own.
docker compose "$@" exec -T --env RESTORE_OWNER="$owner" --env RESTORE_DATABASE="$database" \
  --env RESTORE_MARK="$mark" postgres sh -c '
    set -eu
    set -o pipefail
    {
      printf "BEGIN;\n"
      pg_restore --no-owner --no-privileges --file - &&
        printf "COMMENT ON SCHEMA public IS :'"'"'restore_mark'"'"';\nCOMMIT;\n"
    } | psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never \
      --output /dev/null --set restore_mark="$RESTORE_MARK" --username "$RESTORE_OWNER" --dbname "$RESTORE_DATABASE"
  '
