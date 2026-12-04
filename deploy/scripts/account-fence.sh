#!/usr/bin/env bash
#
# Holds an installation's Accounts still while the installer decides whether it may discard the
# installation, and while it does (ADR 0102 §5: discard refuses once an owner or any Account exists).
# Run it with the same Compose arguments as every other command:
#
#   bash scripts/account-fence.sh -f compose.yaml
#
# One session, inside `postgres`, as the bootstrap superuser, over the container's own socket, like
# `provision-database.sh`. In one transaction it takes:
#   - the migration runner's own advisory lock, so no migration can start; and
#   - an EXCLUSIVE lock on the Account, platform owner, and owner-bootstrap tables, so nothing can add
#     an Account, an owner, or the record of an owner's bootstrap. A write already under way finishes
#     first, and is then counted. Reading is not blocked.
# It then prints one line:
#   accounts=none       the three tables exist and hold no row
#   accounts=unmigrated none of them exists, and no migration is recorded: a database never migrated,
#                       or one that lost them all (the caller must tell those apart from its own
#                       records)
#   accounts=present    an Account, an owner, or the record of an owner's bootstrap exists
#   accounts=unknown    it cannot be established: migrations have run, but one of the three tables is
#                       missing
# and keeps both locks until its standard input closes, when the transaction rolls back, or until the
# postgres container goes away. A lock it cannot take within 30 seconds (a migration running, say) is
# an error, and it prints nothing: the caller must then refuse. It changes nothing.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "account-fence: docker is required." >&2
  exit 69
}

# Standard output carries psql's output and nothing else, and standard input reaches psql only once its
# own commands are sent: so the caller sees the output end as soon as psql does (on an error, say),
# and releases the fence by closing its end of standard input.
exec 3>&1 4<&0 >/dev/null </dev/null

# The migration runner's advisory lock (core/src/migrations/postgres-database.ts).
{
  cat <<'SQL'
SET lock_timeout = '30s';
BEGIN;
SELECT pg_advisory_xact_lock(1162562380, 1296648018) AS migration_lock \gset
SELECT to_regclass('public.ekklesia_core_user') IS NOT NULL AS has_user,
  to_regclass('public.ekklesia_core_platform_owner') IS NOT NULL AS has_owner,
  to_regclass('public.ekklesia_core_platform_owner_bootstrap') IS NOT NULL AS has_bootstrap,
  to_regclass('public.ekklesia_core_migrations') IS NOT NULL AS has_history
\gset
\if :has_user
  \if :has_owner
    \if :has_bootstrap
      LOCK TABLE public.ekklesia_core_user, public.ekklesia_core_platform_owner,
        public.ekklesia_core_platform_owner_bootstrap IN EXCLUSIVE MODE;
      SELECT 'accounts=' || CASE WHEN EXISTS (SELECT 1 FROM public.ekklesia_core_user)
        OR EXISTS (SELECT 1 FROM public.ekklesia_core_platform_owner)
        OR EXISTS (SELECT 1 FROM public.ekklesia_core_platform_owner_bootstrap)
        THEN 'present' ELSE 'none' END;
    \else
      \echo accounts=unknown
    \endif
  \else
    \echo accounts=unknown
  \endif
\elif :has_owner
  \echo accounts=unknown
\elif :has_bootstrap
  \echo accounts=unknown
\elif :has_history
  SELECT NOT EXISTS (SELECT 1 FROM public.ekklesia_core_migrations) AS nothing_migrated \gset
  \if :nothing_migrated
    \echo accounts=unmigrated
  \else
    \echo accounts=unknown
  \endif
\else
  \echo accounts=unmigrated
\endif
SQL
  # Holds the session, and the transaction with it, until the caller closes its end.
  cat <&4 4<&-
} 3>&- | docker compose "$@" exec -T postgres \
  sh -c 'exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"' \
  >&3 3>&- 4<&- &
fence=$!
exec 3>&- 4<&-
wait "$fence"
