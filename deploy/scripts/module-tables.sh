#!/usr/bin/env bash
#
# One module's own part of the database (ADR 0143 §6): copied before an update applies migrations, and
# put back, exactly, when that update is undone. The installer (`deploy/ekklesia-install maintenance
# modules`) runs it with the API stopped, and the same Compose arguments as every other command:
#
#   bash scripts/module-tables.sh size     <module id> -f compose.yaml
#   bash scripts/module-tables.sh keep     <module id> <directory> <owner role> <database> -f compose.yaml
#   bash scripts/module-tables.sh put-back <module id> <directory> <owner role> <database> -f compose.yaml
#
#   - size: how many bytes the module's tables and their indexes take, on one line.
#   - keep: `<directory>/copy`, a custom-format dump that holds every table of the module's, whole, and
#     `<directory>/list`, the parts of it that are the module's. Then it is put back once, in a
#     transaction that is rolled back, so nothing is changed before the way back is known to work.
#   - put-back: in one transaction, as the owner role: every object of the module's dropped, the copy's
#     put in its place, and the migrations `<directory>/migrations` names (`<identity>@<SHA-256>`, one a
#     line) removed from the history. Either all of it, or nothing. When none of those is in the
#     history, the update never reached the database, and nothing is done.
#
# **What is a module's:** what is in schema public under its name: its id with `-` as `_`, then `_`
# (`moduleTablePrefix`). Where another module's name begins the same (`people` and `people-notes`), the
# longer one decides. Every module that ever had a table is in the migration history. The dump leaves
# every other table out, so no other data is read or written to the disk.
#
# **Nothing else changes.** What depends on a dropped object goes with it, and then the transaction
# makes sure that everything that is not the module's is still there; otherwise it changes nothing.
# Privileges are not in the copy: applying migrations gives the runtime role what it needs again.
#
# It runs inside `postgres`, over the container's own socket, like restore-database.sh. pg_restore opens
# the SQL it writes with \restrict, so psql runs no meta-command the copy might carry.

set -Eeuo pipefail

command -v docker >/dev/null 2>&1 || {
  echo "module-tables: docker is required." >&2
  exit 69
}

usage() {
  echo "Usage: bash scripts/module-tables.sh size <module id> | keep|put-back <module id> <directory> <owner role> <database> [compose arguments...]" >&2
  exit 64
}
(($# >= 2)) || usage
action="$1" module="$2"
shift 2
[[ "$module" =~ ^[a-z][a-z0-9]*(-[a-z0-9]+)*$ && ${#module} -le 63 ]] || {
  echo "module-tables: that is no module id." >&2
  exit 64
}
prefix="${module//-/_}_"

# Parts of the statements below. `p` holds the module's own name and every other module's, from the
# migration history; mine(name) is whether something is under the module's and under no longer one.
names="p AS (SELECT '${prefix}'::text AS own, ARRAY(
    SELECT replace(module_id, '-', '_') || '_' FROM public.ekklesia_core_migrations WHERE module_id <> 'core') AS others)"
mine() {
  printf '%s' "(starts_with(${1}, p.own) AND NOT EXISTS (SELECT 1 FROM unnest(p.others) AS o(name)
    WHERE starts_with(o.name, p.own) AND o.name <> p.own AND starts_with(${1}, o.name)))"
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

# archive_entries <directory>: the entries of the copy that are the module's, out of what
# `pg_restore --list` says on standard input: `<n>; <catalog> <oid> <kind> ...`. Every relation in the
# copy is the module's, and so is all that hangs on one; a function or a type is only when `objects`
# names it. The schema itself, and every privilege, stay out.
archive_entries() {
  awk '
    NR == FNR { if ($1 == "object") mine[$2 " " $3] = 1; next }
    /^;/ || NF < 4 { next }
    $2 == 1255 || $2 == 1247 { if (($2 " " $3) in mine) print; next }
    # pg_class, pg_constraint, pg_trigger, pg_attrdef, pg_rewrite, pg_policy, pg_statistic_ext.
    $2 == 1259 || $2 == 2606 || $2 == 2620 || $2 == 2604 || $2 == 2618 || $2 == 3256 || $2 == 3381 { print; next }
    $2 != 0 { next }
    ($4 == "TABLE" || $4 == "INDEX" || $4 == "SEQUENCE") && $5 ~ /^(DATA|ATTACH|SET|OWNED)$/ { print; next }
    $4 == "COMMENT" && $5 == "public" && $6 !~ /^(FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN|SCHEMA)$/ { print }
  ' "$1/objects" -
}

# replace_tables <closing SQL> <compose arguments...>: in one transaction, as the owner role: every object
# of the module's dropped, and the copy's made in its place, and then the closing SQL. A copy that stops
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
  theirs constant text := \$sql\$WITH ${names}, ${objects}, o AS (SELECT r.oid FROM r, p WHERE NOT $(mine r.owner))
    SELECT md5(string_agg(x.catalog || ' ' || x.oid, ',' ORDER BY x.catalog, x.oid)) FROM (
      SELECT 'relation' AS catalog, oid FROM o
      UNION ALL SELECT 'index', i.indexrelid FROM pg_index AS i JOIN o ON o.oid = i.indrelid
      UNION ALL SELECT 'constraint', c.oid FROM pg_constraint AS c JOIN o ON o.oid = c.conrelid
      UNION ALL SELECT 'trigger', g.oid FROM pg_trigger AS g JOIN o ON o.oid = g.tgrelid
      UNION ALL SELECT 'default', d.oid FROM pg_attrdef AS d JOIN o ON o.oid = d.adrelid
      UNION ALL SELECT 'function', f.oid FROM f, p WHERE NOT $(mine f.name)
      UNION ALL SELECT 'type', t.oid FROM t, p WHERE NOT $(mine t.owner)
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
        FROM r, p WHERE $(mine r.owner) AND r.kind <> 'S'
      UNION ALL SELECT 2, r.name, format('DROP SEQUENCE IF EXISTS public.%I CASCADE', r.name) FROM r, p WHERE $(mine r.owner) AND r.kind = 'S'
      UNION ALL SELECT 3, f.name, format('DROP ROUTINE IF EXISTS public.%I(%s) CASCADE', f.name, f.arguments) FROM f, p WHERE $(mine f.name)
      UNION ALL SELECT 4, t.name, format('DROP TYPE IF EXISTS public.%I CASCADE', t.name) FROM t, p WHERE $(mine t.owner) AND t.alone
    ) AS x ORDER BY x.position, x.name
  LOOP
    EXECUTE statement;
  END LOOP;
  EXECUTE theirs INTO after;
  IF before IS DISTINCT FROM after THEN
    RAISE EXCEPTION 'ekklesia module tables: something that is not the module''s depends on what the update changed';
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
      pg_restore --use-list="$list" --no-owner --no-privileges --file - && printf "%s\n" "$MODULE_CLOSING"
    } | '"${PSQL}"' --output /dev/null --username "$MODULE_OWNER" --dbname "$MODULE_DATABASE"' "$@"
}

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
    SELECT coalesce(sum(pg_total_relation_size(r.oid)), 0) FROM r, p WHERE $(mine r.owner) AND r.kind IN ('r', 'm')" "$@"
  ;;

keep)
  umask 077
  query "WITH ${names}, ${objects}
    SELECT 'object 1255 ' || f.oid FROM f, p WHERE $(mine f.name)
    UNION ALL SELECT 'object 1247 ' || t.oid FROM t, p WHERE $(mine t.owner)
    UNION ALL SELECT 'tables ' || count(*) FROM r, p WHERE $(mine r.owner) AND r.kind = 'r'" "$@" >"$directory/objects"
  in_postgres -- "${PSQL} ${AS_SUPERUSER} | pg_dump --format=custom --schema=public --filter=- ${AS_SUPERUSER}" "$@" \
    >"$directory/copy" <<<"BEGIN READ ONLY; WITH ${names}, ${objects}
      SELECT 'exclude table public.\"' || replace(r.name, '\"', '\"\"') || '\"' FROM r, p WHERE NOT $(mine r.owner); COMMIT;"
  in_postgres -- 'pg_restore --list && cat >/dev/null' "$@" <"$directory/copy" | archive_entries "$directory" >"$directory/list"
  expected="$(sed -n 's/^tables //p' "$directory/objects")"
  kept="$(awk '$2 == 0 && $4 == "TABLE" && $5 == "DATA"' "$directory/list" | wc -l)"
  [[ "$kept" == "$expected" ]] || {
    echo "module-tables: the copy holds ${kept} of module ${module}'s ${expected} tables, so it is not used." >&2
    exit 1
  }
  rm -f -- "$directory/objects"
  replace_tables "ROLLBACK;" "$@" || {
    echo "module-tables: module ${module}'s tables could not be put back from the copy, so it is not used. Nothing was changed." >&2
    exit 1
  }
  echo "Module ${module}: ${kept} table(s) copied."
  ;;

put-back)
  migrations="" count=0
  while IFS= read -r line; do
    [[ "$line" =~ ^${module}:[A-Za-z0-9_-]+@[0-9a-f]{64}$ ]] || {
      echo "module-tables: ${directory}/migrations holds something that is no migration of module ${module}." >&2
      exit 64
    }
    migrations+="${migrations:+, }'${line}'"
    count=$((count + 1))
  done <"$directory/migrations"
  ((count > 0)) || {
    echo "module-tables: no migration is named, so nothing is put back." >&2
    exit 64
  }
  of_the_update="identity || '@' || checksum IN (${migrations})"
  applied="$(query "SELECT count(*) FROM public.ekklesia_core_migrations WHERE ${of_the_update}" "$@")"
  if [[ "$applied" == 0 ]]; then
    echo "Module ${module}: the update never reached the database."
    exit 0
  fi
  closing="DO \$do\$
DECLARE
  removed bigint;
BEGIN
  DELETE FROM public.ekklesia_core_migrations WHERE ${of_the_update};
  GET DIAGNOSTICS removed = ROW_COUNT;
  IF removed <> ${count} THEN
    RAISE EXCEPTION 'ekklesia module tables: the history does not hold the update as it was approved';
  END IF;
END
\$do\$;
COMMIT;"
  replace_tables "$closing" "$@"
  applied="$(query "SELECT count(*) FROM public.ekklesia_core_migrations WHERE ${of_the_update}" "$@")"
  [[ "$applied" == 0 ]] || {
    echo "module-tables: module ${module}'s tables could not be put back; nothing was changed." >&2
    exit 1
  }
  echo "Module ${module}: its tables are as they were before the update."
  ;;

*) usage ;;
esac
