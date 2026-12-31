#!/usr/bin/env bash
#
# Provisions the development database's owner, runtime, and sealer roles (ADR 0084, phases P1a and P4),
# and a login for each installed module (ADR 0153).
#
# `core/dist/cli/provision-database.js` prints the provisioning SQL from the three URLs and the module
# secret in .env, .env.migrations, and .env.audit; psql runs it inside the postgres container, as its
# bootstrap superuser, over the container's own socket. No Ekklesia process ever holds the superuser's
# password, and the SQL carries SCRAM verifiers, never a password.
#
# Idempotent: run it on a fresh volume, on an existing single-role database (it converts it), or
# again at any time, and after installing or removing a module. `pnpm infrastructure:up` runs it after
# the containers are healthy.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

if [[ ! -f .env ]]; then
  echo "No .env: copy .env.example to .env first." >&2
  exit 1
fi
if [[ ! -f .env.migrations ]]; then
  echo "No .env.migrations, so the database stays in single-role mode and no roles were provisioned." >&2
  echo "Copy .env.migrations.example to .env.migrations and run pnpm database:provision (ADR 0084)." >&2
  exit 0
fi

if [[ ! -f .env.audit ]]; then
  echo "No .env.audit, so the audit worker's sealer role cannot be provisioned (ADR 0084 P4)." >&2
  echo "Copy .env.audit.example to .env.audit and run pnpm database:provision again." >&2
  exit 1
fi

if ! grep -q '^EKKLESIA_MODULE_DATABASE_SECRET=.' .env; then
  echo "No EKKLESIA_MODULE_DATABASE_SECRET in .env, so modules' logins cannot be provisioned (ADR 0153)." >&2
  echo "Copy that line from .env.example to .env and run pnpm database:provision again." >&2
  exit 1
fi

if ! pnpm exec turbo run build --output-logs=errors-only >&2; then
  echo "The build failed; run pnpm build for details." >&2
  exit 1
fi

# The backup role's credential is optional (ADR 0102 §6): without .env.backup, no backup role.
env_files=(--env-file=.env --env-file=.env.migrations --env-file=.env.audit)
if [[ -f .env.backup ]]; then
  env_files+=(--env-file=.env.backup)
else
  echo "No .env.backup, so no backup role is provisioned, and Doctor warns. Copy .env.backup.example to .env.backup and run pnpm database:provision again to add it (ADR 0102 §6)." >&2
fi

# The SQL goes straight from the generator into psql: never to a file, a log, or a terminal.
node "${env_files[@]}" core/dist/cli/provision-database.js |
  docker compose --env-file .env -f infrastructure/compose.yaml exec -T postgres \
    sh -c 'exec psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"' \
    >/dev/null

echo "Database roles provisioned. Run pnpm migrations:apply to apply migrations and reconcile grants, then pnpm audit:worker to seal and checkpoint the audit."
