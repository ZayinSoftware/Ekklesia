#!/usr/bin/env bash
#
# Confines connections to the installation's own database on a DEDICATED PostgreSQL cluster
# (ADR 0102 §6): PostgreSQL lets every role (PUBLIC) connect to the cluster's `postgres` and
# `template1` databases by default, and the backup role's `pg_read_all_data` reads every database it
# can connect to. This revokes PUBLIC's CONNECT on those two; `template0` accepts no connection at all.
# Superusers are not affected, and nothing in Ekklesia connects to either database.
#
# The installer (`deploy/ekklesia-install`) runs it on every cluster it creates. It is never run on
# an installation the installer did not create: on a cluster another application shares, that
# application's roles may rely on PUBLIC's CONNECT. Run it by hand only on a cluster that holds
# nothing but this installation, with the same Compose arguments as every other command:
#
#   bash scripts/isolate-cluster.sh -f compose.yaml
#
# Idempotent. It runs inside `postgres`, as the bootstrap superuser, over the container's own socket,
# like `provision-database.sh`, and then checks the result: it fails if PUBLIC can still connect to
# any database but the installation's own.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "isolate-cluster: docker is required." >&2
  exit 69
}

psql_socket() {
  docker compose "$@" exec -T postgres \
    sh -c 'exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"'
}

if ! psql_socket "$@" >/dev/null <<'SQL'; then
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
SQL
  echo "isolate-cluster: the revocation failed; nothing was changed. Is postgres up?" >&2
  exit 1
fi

reachable="$(
  psql_socket "$@" <<'SQL'
SELECT coalesce(string_agg(datname, ',' ORDER BY datname), '')
FROM pg_database
WHERE datallowconn
  AND datname <> current_database()
  AND has_database_privilege('public', datname, 'CONNECT');
SQL
)" || {
  echo "isolate-cluster: the result could not be checked." >&2
  exit 1
}
if [[ -n "$reachable" ]]; then
  echo "isolate-cluster: every role can still connect to: ${reachable}." >&2
  exit 1
fi

echo "Cluster isolated: only the installation's own database accepts connections from its roles."
