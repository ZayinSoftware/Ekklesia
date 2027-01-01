#!/usr/bin/env bash
#
# What the modules keep in the database (ADR 0143 §5, §6): copied before a change of modules changes
# anything, and put back, exactly, when that change is undone. Every module's, because every module starts
# before the change is decided, and any of them may write as it does. The installer
# (`deploy/ekklesia-install maintenance modules`) runs it with the API stopped, and the same Compose
# arguments as every other command:
#
#   bash scripts/module-tables.sh size -f compose.yaml
#   bash scripts/module-tables.sh keep     <directory> <owner role> <database> -f compose.yaml
#   bash scripts/module-tables.sh put-back <directory> <owner role> <database> -f compose.yaml
#
#   - size: how many bytes the modules' tables and their indexes take, on one line.
#   - keep: `<directory>/copy`, a custom-format dump that holds every table of every module, whole,
#     `<directory>/list`, the parts of it that are the modules', and `<directory>/history`, every
#     migration of a module that was applied by then (`<identity>@<SHA-256>`, one a line). Then it is put
#     back once, in a transaction that is rolled back, so nothing is changed before the way back is known
#     to work.
#   - put-back: in one transaction, as Core's owner role: every object of the modules' dropped, the copy's
#     put in its place, and what was applied since the copy removed from the modules' part of the history.
#     The history is then exactly the kept one, or nothing is changed. What was to be applied says nothing
#     here: only what was in the history before does.
#
# **What is a module's:** what is in schema public under its name: its id with `-` as `_`, then `_`
# (`moduleTablePrefix`), and never under Core's. Every module that ever had a table is in the migration
# history, one that was removed since included. The dump leaves every table of Core's out, so no other data
# is read or written to the disk.
#
# **Nothing else changes.** What depends on a dropped object goes with it, and then the transaction
# makes sure that everything that is no module's is still there; otherwise it changes nothing. Core's owner
# role may drop them, for it owns the schema they are in.
#
# **Who may use the modules' tables comes back with them, but not whose they are:** they belong to Core's
# owner role, and provision-database.sh, which has to run next, gives them to their modules again (ADR
# 0153 §6). Until it has, no migration is applied, and Doctor says so.
#
# It runs inside `postgres`, over the container's own socket, like restore-database.sh. pg_restore opens
# the SQL it writes with \restrict, so psql runs no meta-command the copy might carry.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "module-tables: docker is required." >&2
  exit 69
}

usage() {
  echo "Usage: bash scripts/module-tables.sh size | keep|put-back <directory> <owner role> <database> [compose arguments...]" >&2
  exit 64
}
(($# >= 1)) || usage
action="$1"
shift

# Parts of the statements below. `p` holds every module's own name, from the migration history; a_modules
# (name) is whether something is under one of them.
names="p AS (SELECT ARRAY(
    SELECT DISTINCT replace(module_id, '-', '_') || '_' FROM public.ekklesia_core_migrations WHERE module_id <> 'core') AS modules)"
a_modules() {
  printf '%s' "(NOT starts_with(${1}, 'ekklesia_core_') AND EXISTS (SELECT 1 FROM unnest(p.modules) AS m(name) WHERE starts_with(${1}, m.name)))"
}
# not_extensions <catalog> <oid>: what an extension brought is the extension's.
not_extensions() {
  printf '%s' "NOT EXISTS (SELECT 1 FROM pg_depend AS e WHERE e.classid = '${1}'::regclass AND e.objid = ${2} AND e.deptype = 'e')"
}
# Every relation, function and type in schema public. `owner` is the name that says whose it is: a
# sequence that a table owns goes by its table's, and an array's type by its element's.
objects="r AS (
  SELECT c.oid, c.relname::text AS name, c.relkind AS kind, coalesce((
      SELECT t.relname FROM pg_depend AS d JOIN pg_class AS t ON t.oid = d.refobjid
       WHERE c.relkind = 'S' AND d.classid = 'pg_class'::regclass AND d.objid = c.oid
         AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') LIMIT 1), c.relname)::text AS owner
    FROM pg_class AS c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND $(not_extensions pg_class c.oid)
), f AS (
  SELECT c.oid, c.proname::text AS name, pg_get_function_identity_arguments(c.oid) AS arguments
    FROM pg_proc AS c WHERE c.pronamespace = 'public'::regnamespace AND $(not_extensions pg_proc c.oid)
), t AS (
  SELECT c.oid, c.typname::text AS name, ltrim(c.typname, '_') AS owner,
         c.typtype IN ('e', 'd', 'r') OR (c.typtype = 'c' AND s.relkind = 'c') AS alone
    FROM pg_type AS c LEFT JOIN pg_class AS s ON s.oid = c.typrelid
   WHERE c.typnamespace = 'public'::regnamespace AND $(not_extensions pg_type c.oid)
)"

# in_postgres [--env <NAME=value>...] -- <shell script> <compose arguments...>
in_postgres() {
  local environment=() script
  while [[ "$1" != -- ]]; do
    environment+=("$1")
    shift
  done
  script="$2"
  shift 2
  docker compose "$@" exec -T "${environment[@]}" postgres sh -c "set -eu; set -o pipefail; ${script}"
}
readonly PSQL='psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never'
readonly AS_SUPERUSER='--username "$POSTGRES_USER" --dbname "$POSTGRES_DB"'

# query <select> <compose arguments...>: its rows, read-only.
query() {
  local select="$1"
  shift
  in_postgres -- "exec ${PSQL} ${AS_SUPERUSER}" "$@" <<<"BEGIN READ ONLY; ${select}; COMMIT;"
}

# archive_entries <directory>: the entries of the copy that are the modules', out of what
# `pg_restore --list` says on standard input: `<n>; <catalog> <oid> <kind> ...`. Every relation in the
# copy is a module's, and so is all that hangs on one, privileges too; a function or a type, and who may
# use it, is only when `objects` names it. The schema itself stays out.
archive_entries() {
  awk '
    NR == FNR {
      if ($1 != "object") next
      mine[$2 " " $3] = 1
      sub(/^[^ ]+ [^ ]+ [^ ]+ /, "")
      named[$0] = 1
      next
    }
    /^;/ || NF < 4 { next }
    $2 == 1255 || $2 == 1247 { if (($2 " " $3) in mine) print; next }
    # pg_class, pg_constraint, pg_trigger, pg_attrdef, pg_rewrite, pg_policy, pg_statistic_ext.
    $2 == 1259 || $2 == 2606 || $2 == 2620 || $2 == 2604 || $2 == 2618 || $2 == 3256 || $2 == 3381 { print; next }
    $2 != 0 { next }
    ($4 == "TABLE" || $4 == "INDEX" || $4 == "SEQUENCE") && $5 ~ /^(DATA|ATTACH|SET|OWNED)$/ { print; next }
    ($4 != "COMMENT" && $4 != "ACL") || $5 != "public" || $6 == "SCHEMA" { next }
    $6 !~ /^(FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN)$/ { print; next }
    {
      # `<kind> <name>(<arguments>) <owner>`, or without arguments.
      name = $0
      sub(/^[^ ]+ [^ ]+ [^ ]+ [^ ]+ [^ ]+ [^ ]+ /, "", name)
      if (!sub(/\(.*/, "", name)) sub(/ [^ ]+$/, "", name)
      gsub(/^"|"$/, "", name)
      if (name in named) print
    }
  ' "$1/objects" -
}

# replace_tables <closing SQL> <compose arguments...>: in one transaction, as the owner role: every object
# of the modules' dropped, and the copy's made in its place, and then the closing SQL. A copy that stops
# part-way, or a statement that fails, never reaches it, and PostgreSQL rolls everything back.
replace_tables() {
  local opening closing="$1"
  shift
  opening="BEGIN;
SET LOCAL lock_timeout = '60s';
SET LOCAL client_min_messages = warning;
SET LOCAL search_path = public;
DO \$do\$
DECLARE
  -- Everything that is somebody else's, and all that hangs on it.
  theirs constant text := \$sql\$WITH ${names}, ${objects}, o AS (SELECT r.oid FROM r, p WHERE NOT $(a_modules r.owner))
    SELECT md5(string_agg(x.catalog || ' ' || x.oid, ',' ORDER BY x.catalog, x.oid)) FROM (
      SELECT 'relation' AS catalog, oid FROM o
      UNION ALL SELECT 'index', i.indexrelid FROM pg_index AS i JOIN o ON o.oid = i.indrelid
      UNION ALL SELECT 'constraint', c.oid FROM pg_constraint AS c JOIN o ON o.oid = c.conrelid
      UNION ALL SELECT 'trigger', g.oid FROM pg_trigger AS g JOIN o ON o.oid = g.tgrelid
      UNION ALL SELECT 'default', d.oid FROM pg_attrdef AS d JOIN o ON o.oid = d.adrelid
      UNION ALL SELECT 'function', f.oid FROM f, p WHERE NOT $(a_modules f.name)
      UNION ALL SELECT 'type', t.oid FROM t, p WHERE NOT $(a_modules t.owner)
    ) AS x\$sql\$;
  before text;
  after text;
  statement text;
BEGIN
  EXECUTE theirs INTO before;
  FOR statement IN
    WITH ${names}, ${objects}
    SELECT x.statement FROM (
      SELECT 1 AS position, r.name, format('DROP %s IF EXISTS public.%I CASCADE',
          CASE r.kind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END, r.name) AS statement
        FROM r, p WHERE $(a_modules r.owner) AND r.kind <> 'S'
      UNION ALL SELECT 2, r.name, format('DROP SEQUENCE IF EXISTS public.%I CASCADE', r.name) FROM r, p WHERE $(a_modules r.owner) AND r.kind = 'S'
      UNION ALL SELECT 3, f.name, format('DROP ROUTINE IF EXISTS public.%I(%s) CASCADE', f.name, f.arguments) FROM f, p WHERE $(a_modules f.name)
      UNION ALL SELECT 4, t.name, format('DROP TYPE IF EXISTS public.%I CASCADE', t.name) FROM t, p WHERE $(a_modules t.owner) AND t.alone
    ) AS x ORDER BY x.position, x.name
  LOOP
    EXECUTE statement;
  END LOOP;
  EXECUTE theirs INTO after;
  IF before IS DISTINCT FROM after THEN
    RAISE EXCEPTION 'ekklesia module tables: something that is no module''s depends on what the change changed';
  END IF;
END
\$do\$;"
  # The list first, that many bytes of it, then the copy, both on standard input.
  cat -- "$directory/list" "$directory/copy" |
    in_postgres --env MODULE_OPENING="$opening" --env MODULE_CLOSING="$closing" --env MODULE_OWNER="$owner" \
      --env MODULE_DATABASE="$database" --env MODULE_LIST_BYTES="$(wc -c <"$directory/list")" -- '
    list="$(mktemp)"
    trap '"'"'rm -f -- "$list"'"'"' EXIT
    [ "$MODULE_LIST_BYTES" -eq 0 ] || dd bs="$MODULE_LIST_BYTES" count=1 iflag=fullblock of="$list" status=none
    {
      printf "%s\n" "$MODULE_OPENING"
      pg_restore --use-list="$list" --no-owner --file - && printf "%s\n" "$MODULE_CLOSING"
    } | '"${PSQL}"' --output /dev/null --username "$MODULE_OWNER" --dbname "$MODULE_DATABASE"' "$@"
}

# applied_migrations <compose arguments...>: every module's applied migrations, in the byte order of their lines.
applied_migrations() {
  query "SELECT ${MIGRATION} FROM public.ekklesia_core_migrations WHERE module_id <> 'core' ORDER BY 1" "$@"
}
readonly MIGRATION="(identity || '@' || checksum) COLLATE \"C\""

directory="" owner="" database=""
if [[ "$action" == keep || "$action" == put-back ]]; then
  (($# >= 3)) || usage
  directory="$1" owner="$2" database="$3"
  shift 3
  [[ "$owner" =~ ^[a-z_][a-z0-9_]{0,62}$ && "$database" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
    echo "module-tables: the owner role and the database must be plain PostgreSQL names." >&2
    exit 64
  }
fi

case "$action" in
size)
  query "WITH ${names}, ${objects}
    SELECT coalesce(sum(pg_total_relation_size(r.oid)), 0) FROM r, p WHERE $(a_modules r.owner) AND r.kind IN ('r', 'm')" "$@"
  ;;

keep)
  umask 077
  applied_migrations "$@" >"$directory/history"
  query "WITH ${names}, ${objects}
    SELECT 'object 1255 ' || f.oid || ' ' || f.name FROM f, p WHERE $(a_modules f.name)
    UNION ALL SELECT 'object 1247 ' || t.oid || ' ' || t.name FROM t, p WHERE $(a_modules t.owner)
    UNION ALL SELECT 'tables ' || count(*) FROM r, p WHERE $(a_modules r.owner) AND r.kind = 'r'" "$@" >"$directory/objects"
  in_postgres -- "${PSQL} ${AS_SUPERUSER} | pg_dump --format=custom --schema=public --filter=- ${AS_SUPERUSER}" "$@" \
    >"$directory/copy" <<<"BEGIN READ ONLY; WITH ${names}, ${objects}
      SELECT 'exclude table public.\"' || replace(r.name, '\"', '\"\"') || '\"' FROM r, p WHERE NOT $(a_modules r.owner); COMMIT;"
  in_postgres -- 'pg_restore --list && cat >/dev/null' "$@" <"$directory/copy" | archive_entries "$directory" >"$directory/list"
  expected="$(sed -n 's/^tables //p' "$directory/objects")"
  kept="$(awk '$2 == 0 && $4 == "TABLE" && $5 == "DATA"' "$directory/list" | wc -l)"
  [[ "$kept" == "$expected" ]] || {
    echo "module-tables: the copy holds ${kept} of the modules' ${expected} tables, so it is not used." >&2
    exit 1
  }
  rm -f -- "$directory/objects"
  replace_tables "ROLLBACK;" "$@" || {
    echo "module-tables: the modules' tables could not be put back from the copy, so it is not used. Nothing was changed." >&2
    exit 1
  }
  # The tables and the history belong together.
  [[ "$(applied_migrations "$@")" == "$(<"$directory/history")" ]] || {
    echo "module-tables: migrations were applied while the tables were copied, so the copy is not used. Nothing was changed." >&2
    exit 1
  }
  echo "Modules' tables copied: ${kept}."
  ;;

put-back)
  [[ -f "$directory/history" ]] || {
    echo "module-tables: ${directory} does not hold what was applied before the change." >&2
    exit 1
  }
  since="$(applied_migrations "$@" | LC_ALL=C comm -13 "$directory/history" -)"
  added=""
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    [[ "$line" =~ ^[a-z][a-z0-9-]*:[A-Za-z0-9_-]+@[0-9a-f]{64}$ && "$line" != core:* ]] || {
      echo "module-tables: the history holds something that is no migration of a module." >&2
      exit 1
    }
    added+="${added:+, }'${line}'"
  done <<<"$since"
  before="$(printf '%s' "$(<"$directory/history")" | md5sum | awk '{ print $1 }')"
  closing="DO \$do\$
BEGIN
  DELETE FROM public.ekklesia_core_migrations WHERE module_id <> 'core' AND ${MIGRATION} IN (${added:-''});
  IF (SELECT md5(coalesce(string_agg(${MIGRATION}, chr(10) ORDER BY ${MIGRATION}), ''))
        FROM public.ekklesia_core_migrations WHERE module_id <> 'core') <> '${before}' THEN
    RAISE EXCEPTION 'ekklesia module tables: the history is not what it was before the change';
  END IF;
END
\$do\$;
COMMIT;"
  replace_tables "$closing" "$@"
  [[ "$(applied_migrations "$@")" == "$(<"$directory/history")" ]] || {
    echo "module-tables: the modules' tables could not be put back; nothing was changed." >&2
    exit 1
  }
  echo "The modules' tables are as they were before the change."
  ;;

*) usage ;;
esac
