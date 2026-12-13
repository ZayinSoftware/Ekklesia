#!/usr/bin/env bash
#
# Reports facts about an installation's database that the installer (`deploy/ekklesia-install`)
# checks, one `name=value` line each. Read-only: one READ ONLY transaction, inside `postgres`, as the
# bootstrap superuser, over the container's own socket, like `provision-database.sh`. Run it with the
# same Compose arguments as every other command:
#
#   bash scripts/database-state.sh -f compose.yaml
#
#   backup-role=present|absent      whether <database>_backup exists (ADR 0102 §6)
#   superuser-password=none|set     whether any superuser has a network password (§10.4)
#   public-connect=none|<names>     databases besides the installation's that every role can connect to
#   owner-bootstrap=completed|none  whether the initial owner's bootstrap has completed (ADR 0102 §8):
#                                   the record create-initial-owner.js writes once, which makes it refuse
#                                   ever to run again; none before migrations made its table
#   tables=<n>                      how many tables the installation's database holds outside
#                                   PostgreSQL's own schemas: a restore puts a dump only into a database
#                                   that holds none (ADR 0102 §15)
#   restore-mark=none|other|<mark>  what restore-database.sh recorded, in the transaction that restored a
#                                   dump, as the comment on schema public: the mark
#                                   (`ekklesia-restore:<run>:<database snapshot>`), `none` when there is
#                                   no comment or no schema public, `other` for any other comment
#
# It prints no row of any table, only those six facts. Exit status 0 means every fact was
# established; anything else means none should be relied on. Whether Accounts exist is
# `account-fence.sh`'s to establish: a discard must also hold them still while it decides.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "database-state: docker is required." >&2
  exit 69
}

docker compose "$@" exec -T postgres \
  sh -c 'exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"' <<'SQL'
BEGIN READ ONLY;
SELECT 'backup-role=' || CASE WHEN EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = current_database() || '_backup'
) THEN 'present' ELSE 'absent' END;
SELECT 'superuser-password=' || CASE WHEN EXISTS (
  SELECT 1 FROM pg_authid WHERE rolsuper AND rolpassword IS NOT NULL
) THEN 'set' ELSE 'none' END;
SELECT 'public-connect=' || coalesce(string_agg(datname, ',' ORDER BY datname), 'none')
FROM pg_database
WHERE datallowconn
  AND datname <> current_database()
  AND has_database_privilege('public', datname, 'CONNECT');
SELECT to_regclass('public.ekklesia_core_platform_owner_bootstrap') IS NOT NULL AS has_bootstrap \gset
\if :has_bootstrap
SELECT 'owner-bootstrap=' || CASE WHEN EXISTS (
  SELECT 1 FROM public.ekklesia_core_platform_owner_bootstrap
) THEN 'completed' ELSE 'none' END;
\else
SELECT 'owner-bootstrap=none';
\endif
SELECT 'tables=' || count(*)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg\_%';
SELECT 'restore-mark=' || CASE
  WHEN d.description IS NULL THEN 'none'
  WHEN d.description ~ '^ekklesia-restore:[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}:[0-9a-f]{64}$' THEN d.description
  ELSE 'other'
END
FROM (SELECT pg_catalog.obj_description(pg_catalog.to_regnamespace('public'), 'pg_namespace') AS description) d;
COMMIT;
SQL
