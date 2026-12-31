#!/usr/bin/env bash
#
# Provisions the reference deployment's database roles (ADR 0084): the owner role, which only the
# `migrations` service uses, the runtime role, which `api` and `migrate` use, and the sealer role,
# which only the `audit` worker uses (P4). And a login of its own for each installed module, which
# `api` and `migrate` use for that module alone (ADR 0153); the login of a module that is no longer
# installed is closed. Run it from the deploy directory, with the same Compose files as every other
# command, after `postgres` is up, and again after a module was added to module storage or removed:
#
#   bash scripts/provision-database.sh                     # uses COMPOSE_FILE from deploy/.env
#   bash scripts/provision-database.sh -f compose.yaml     # or any Compose arguments
#
# The `provision` service prints the SQL; it has no network and connects to nothing. psql runs it
# inside `postgres`, as the bootstrap superuser, over the container's own socket, so no Ekklesia
# container ever holds the superuser's credential. The SQL carries SCRAM verifiers, never a password,
# and never touches a file or a terminal.
#
# One transaction, and idempotent: a fresh database, an existing single-role installation (which it
# converts), and an installation provisioned before all end in the same state. It refuses, and
# changes nothing, when a role with a derived name exists that it did not create, when schema public
# holds objects belonging to neither Core nor an installed or retained module, or when anything
# grants privileges to a role Ekklesia does not manage. The superuser is never altered.
#
# It never runs a migration. Afterwards: `docker compose run --rm migrations` to plan, then
# `docker compose run --rm migrations node core/dist/cli/apply-migrations.js` to apply and grant.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "provision-database: docker is required." >&2
  exit 69
}

# The database must exist and answer, not only the server: a fresh volume's first start runs a
# temporary server before it creates POSTGRES_DB (issue #177).
ready=0
for _ in $(seq 1 60); do
  if docker compose "$@" exec -T postgres \
    sh -c 'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "SELECT 1"' \
    >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if ((ready == 0)); then
  echo "provision-database: PostgreSQL did not serve the installation's database. Start it first:" >&2
  echo "  docker compose up -d --wait postgres" >&2
  exit 1
fi

# The SQL goes straight from the generator into psql. With pipefail, a generator that fails (an
# invalid env file, say) fails this script; psql, given nothing, changes nothing. A generator that
# stopped half-way leaves no COMMIT, so psql's session ends and PostgreSQL rolls the work back.
if ! docker compose "$@" run --rm --no-deps -T provision |
  docker compose "$@" exec -T postgres \
    sh -c 'exec psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"' \
    >/dev/null; then
  echo "provision-database: provisioning failed; nothing was changed. The message above names the cause." >&2
  exit 1
fi

echo "Database roles provisioned. Next: plan and apply migrations with the migrations service."
