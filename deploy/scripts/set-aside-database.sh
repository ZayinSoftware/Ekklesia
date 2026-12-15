#!/usr/bin/env bash
#
# An in-place restore's database part (ADR 0102 §15): sets the installation's database aside under
# another name before a backup run's dump is restored in its place, puts it back, or removes it. The
# installer's in-place restore (`deploy/ekklesia-install restore --mode in-place`) runs it with every
# service but `postgres` stopped, and the same Compose arguments as every other command:
#
#   bash scripts/set-aside-database.sh set-aside <kept name> -f compose.yaml
#   bash scripts/set-aside-database.sh put-back  <kept name> -f compose.yaml
#   bash scripts/set-aside-database.sh remove    <kept name> -f compose.yaml
#   bash scripts/set-aside-database.sh state     <kept name> -f compose.yaml
#
#   - set-aside: the installation's database (POSTGRES_DB) renamed <kept name>, which then accepts no
#     connection at all, and a new, empty database made under the installation's name, as the image
#     made the first (provisioning then grants it). A kept database already there is never renamed
#     over: run again, it only finishes what an interrupted run began.
#   - put-back: the installation's database dropped and <kept name> renamed back, accepting
#     connections again. Only while <kept name> exists: without it, nothing is dropped.
#   - remove: <kept name> dropped, for good.
#   - state: `database=<0|1> kept=<0|1>`: whether the installation's database exists, and whether the
#     kept one does, accepting no connection.
#
# It runs inside `postgres`, as the bootstrap superuser, over the container's own socket, connected to
# the cluster's `postgres` database, never the installation's, like provision-database.sh. Each
# action then prints the state, and fails unless it is the one the action leaves.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "set-aside-database: docker is required." >&2
  exit 69
}

if (($# < 2)); then
  echo "Usage: bash scripts/set-aside-database.sh set-aside|put-back|remove|state <kept name> [compose arguments...]" >&2
  exit 64
fi
action="$1" kept="$2"
shift 2
case "$action" in
set-aside | put-back | remove | state) ;;
*)
  echo "set-aside-database: the action must be set-aside, put-back, remove or state." >&2
  exit 64
  ;;
esac
[[ "$kept" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
  echo "set-aside-database: the kept name must be a plain PostgreSQL name." >&2
  exit 64
}

# psql_cluster: SQL on standard input, with psql variables `db` (the installation's database) and
# `kept`; its rows on standard output.
psql_cluster() {
  docker compose "$@" exec -T --env SET_ASIDE_KEPT="$kept" postgres \
    sh -c 'exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname postgres --set db="$POSTGRES_DB" --set kept="$SET_ASIDE_KEPT"'
}

state() {
  psql_cluster "$@" <<'SQL'
SELECT 'database=' || (SELECT count(*) FROM pg_database WHERE datname = :'db') ||
  ' kept=' || (SELECT count(*) FROM pg_database WHERE datname = :'kept' AND NOT datallowconn);
SQL
}

case "$action" in
set-aside)
  expected="database=1 kept=1"
  psql_cluster "$@" >/dev/null <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'db' AND pid <> pg_backend_pid();
SELECT format('ALTER DATABASE %I RENAME TO %I', :'db', :'kept')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'kept')
   AND EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SELECT format('ALTER DATABASE %I WITH ALLOW_CONNECTIONS false', :'kept')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'kept') \gexec
SELECT format('CREATE DATABASE %I', :'db')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'kept')
   AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SQL
  ;;
put-back)
  expected="database=1 kept=0"
  psql_cluster "$@" >/dev/null <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'db' AND pid <> pg_backend_pid();
SELECT format('DROP DATABASE %I WITH (FORCE)', :'db')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'kept')
   AND EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SELECT format('ALTER DATABASE %I RENAME TO %I', :'kept', :'db')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'kept') \gexec
SELECT format('ALTER DATABASE %I WITH ALLOW_CONNECTIONS true', :'db')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SQL
  ;;
remove)
  expected="database=1 kept=0"
  psql_cluster "$@" >/dev/null <<'SQL'
SELECT format('DROP DATABASE %I', :'kept')
 WHERE EXISTS (SELECT 1 FROM pg_database WHERE datname = :'kept') \gexec
SQL
  ;;
state)
  state "$@"
  exit 0
  ;;
esac

result="$(state "$@")"
echo "$result"
[[ "$result" == "$expected" ]] || {
  echo "set-aside-database: ${action} left the cluster with ${result}, not ${expected}." >&2
  exit 1
}
