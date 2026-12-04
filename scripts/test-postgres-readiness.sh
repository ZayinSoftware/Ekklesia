#!/usr/bin/env bash
# PostgreSQL readiness against a real PostgreSQL, deterministically (issue #177).
#
# On a fresh volume, the postgres image first runs a temporary server that listens only on the Unix
# socket, then creates POSTGRES_DB. A socket health check calls that temporary server ready, so
# `up --wait` could return before the database existed, and the upgrade smoke's restore failed with
# `database "ekklesia" does not exist`. That window is normally milliseconds wide, so waiting for it
# by chance proves nothing. This script holds the image's own first start inside it instead: a psql
# wrapper, put first on PATH by a Compose override, stops the entrypoint's first psql call (the one
# that creates the database) until this script releases it. While it is held, the script proves:
#
#   - the window is real: a socket connection to the database fails with "does not exist", and a
#     socket pg_isready calls the server ready (the old health check's behaviour);
#   - the health check of both Compose files (deploy/ and infrastructure/), run exactly as Docker
#     runs a CMD-SHELL check, does not call it ready, and Docker never marks the container healthy;
#   - postgres_wait_for_database (scripts/lib/postgres-readiness.sh) keeps waiting, then fails
#     within its bound, saying what to check.
#
# After the release, the health check and the wait both pass. Then it proves an already initialized
# volume starts and is served normally, with its data, and that a missing database, a wrong user,
# and a stopped server each fail within the bound with their own reason, and never print the
# password. Nothing here depends on how fast the machine is: every wait is for a state, bounded.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"
# shellcheck source=scripts/lib/compose-diagnostics.sh
source "$repository_root/scripts/lib/compose-diagnostics.sh"
# shellcheck source=scripts/lib/postgres-readiness.sh
source "$repository_root/scripts/lib/postgres-readiness.sh"

for command in docker node; do
  command -v "$command" >/dev/null || {
    echo "$command is required for the PostgreSQL readiness test." >&2
    exit 1
  }
done
docker compose version >/dev/null

project="$(ci_project_name postgres-readiness)"
temporary_directory="$(mktemp -d)"

export POSTGRES_DB="ekklesia_readiness"
export POSTGRES_USER="ekklesia_readiness"
POSTGRES_PASSWORD="readiness-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
export POSTGRES_PASSWORD
export POSTGRES_PORT="0"
# infrastructure/compose.yaml requires these even though only `postgres` is started here.
export S3_ACCESS_KEY="unused-readiness-access" S3_SECRET_KEY="unused-readiness-secret"
export S3_BUCKET="unused-readiness" S3_REGION="us-east-1" S3_PORT="0"
COMPOSE_DIAGNOSTICS_SECRETS=("$POSTGRES_PASSWORD")
# The last `up`'s own output, kept for the failure report (scripts/lib/compose-diagnostics.sh).
up_output=""

# The hold. Written by the compose client and passed to the container as its entrypoint, so it needs
# no file the Docker daemon must see (this script also runs inside a CI job container). It arms the
# hold only on an empty data directory, exactly when the image initializes; `$$` is Compose's escape.
cat >"$temporary_directory/hold.yaml" <<'YAML'
services:
  postgres:
    environment:
      PATH: /opt/readiness-test:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
    entrypoint:
      - /bin/sh
      - -c
      - |
        set -e
        mkdir -p /opt/readiness-test /run/readiness-test
        chown postgres /run/readiness-test
        cat >/opt/readiness-test/psql <<'SHIM'
        #!/bin/sh
        if mv /run/readiness-test/armed /run/readiness-test/held 2>/dev/null; then
          while [ ! -e /run/readiness-test/release ]; do sleep 0.2; done
        fi
        exec /usr/local/bin/psql "$$@"
        SHIM
        chmod 755 /opt/readiness-test/psql
        if [ ! -s "$$PGDATA/PG_VERSION" ]; then
          touch /run/readiness-test/armed
          chown postgres /run/readiness-test/armed
        fi
        exec docker-entrypoint.sh "$$@"
      - readiness-test
    # Docker drops the image's own command when the entrypoint is replaced; this is that command.
    command: ["postgres"]
YAML

compose=(
  docker compose
  --project-name "$project"
  --env-file .env.example
  --file infrastructure/compose.yaml
  --file "$temporary_directory/hold.yaml"
)

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if ((status != 0)); then
    compose_report_not_ready "$up_output" "${compose[@]}" || true
  fi
  "${compose[@]}" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || status=1
  rm -rf -- "$temporary_directory"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "not ok $*" >&2
  exit 1
}
pass() { echo "ok   $*"; }

in_postgres() { "${compose[@]}" exec -T postgres "$@"; }

# up_postgres [--wait]: start the service, keeping Compose's output for the failure report.
up_postgres() {
  if [[ "${1:-}" == --wait ]]; then
    up_output="$("${compose[@]}" up --detach --wait --wait-timeout 120 postgres 2>&1)"
  else
    up_output="$("${compose[@]}" up --detach postgres 2>&1)"
  fi
}

# health_check_of <compose file>: that file's postgres health check command, as Docker runs it (the
# CMD-SHELL string, with Compose's `$$` escapes undone). Each file is rendered by Compose itself.
health_check_of() {
  local file="$1" rendered
  if [[ "$file" == deploy/compose.yaml ]]; then
    # The deploy file needs its image and env files to render; nothing here is started from it.
    mkdir -p "$temporary_directory/deploy-env"
    touch "$temporary_directory/deploy-env/"{ekklesia,audit,postgres,object-storage}.env
    rendered="$(EKKLESIA_IMAGE=unused EKKLESIA_ENV_DIR="$temporary_directory/deploy-env" \
      docker compose --project-name "$project-render" --file "$file" config --format json)"
  else
    rendered="$(docker compose --project-name "$project-render" --env-file .env.example \
      --file "$file" config --format json)"
  fi
  node -e '
    const test = JSON.parse(require("node:fs").readFileSync(0, "utf8")).services.postgres.healthcheck.test;
    if (test[0] !== "CMD-SHELL" || test.length !== 2) throw new Error("expected a CMD-SHELL health check");
    process.stdout.write(test[1].replaceAll("$$", "$"));
  ' <<<"$rendered"
}

# until_state <attempts> <description> <command...>: wait, once a second and bounded, for a state.
until_state() {
  local attempts="$1" description="$2" attempt
  shift 2
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 1
  done
  fail "$description did not happen within ${attempts}s"
}

health_checks=()
for file in deploy/compose.yaml infrastructure/compose.yaml; do
  health_checks+=("$file" "$(health_check_of "$file")")
done

echo "==> A fresh volume, held inside the image's first start, before it creates ${POSTGRES_DB}"
up_postgres || fail "the postgres service did not start"
container="$("${compose[@]}" ps --quiet postgres)"
until_state 120 "the image's first start reaching the database creation" \
  in_postgres test -e /run/readiness-test/held
pass "the first start is held where the database does not exist yet"

socket_error="$(in_postgres psql --no-psqlrc -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc 'SELECT 1' 2>&1)" &&
  fail "control: the database already answered on the socket; the hold is not in the window"
[[ "$socket_error" == *"database \"${POSTGRES_DB}\" does not exist"* ]] ||
  fail "control: the socket connection failed for another reason than a missing database"
in_postgres pg_isready -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" ||
  fail "control: a socket pg_isready did not call the temporary server ready"
pass "control: the database does not exist, yet a socket pg_isready calls the server ready (the race)"

for ((index = 0; index < ${#health_checks[@]}; index += 2)); do
  file="${health_checks[index]}"
  if in_postgres sh -c "${health_checks[index + 1]}" >/dev/null 2>&1; then
    fail "${file}'s health check calls the temporary initialization server ready"
  fi
  pass "${file}'s health check does not call the temporary initialization server ready"
done

health_log_entries() {
  local count
  count="$(docker inspect --format '{{len .State.Health.Log}}' "$container")"
  ((count > 0))
}
until_state 60 "Docker running the container's own health check" health_log_entries
health="$(docker inspect --format '{{.State.Health.Status}}' "$container")"
[[ "$health" != healthy ]] || fail "Docker marked the container healthy before its database existed"
pass "Docker ran the container's own health check and did not mark it healthy (${health})"

wait_status=0
wait_output="$(postgres_wait_for_database 3 "$POSTGRES_USER" "$POSTGRES_DB" "${compose[@]}" 2>&1)" ||
  wait_status=$?
((wait_status == 1)) || fail "the wait did not fail while the database was missing"
[[ "$wait_output" == *"nothing is accepting TCP connections yet"* ]] ||
  fail "the wait's failure does not say the server is not accepting TCP connections yet"
pass "the wait does not accept the temporary server, and fails within its bound, saying why"

echo "==> The first start released"
in_postgres touch /run/readiness-test/release
postgres_wait_for_database 120 "$POSTGRES_USER" "$POSTGRES_DB" "${compose[@]}" ||
  fail "the wait did not succeed once the first start finished"
pass "the wait returns once the real server serves ${POSTGRES_DB}"
for ((index = 0; index < ${#health_checks[@]}; index += 2)); do
  in_postgres sh -c "${health_checks[index + 1]}" >/dev/null 2>&1 ||
    fail "${health_checks[index]}'s health check does not call the real server ready"
  pass "${health_checks[index]}'s health check calls the real server ready"
done
up_postgres --wait || fail "Docker never marked the container healthy"
pass "Docker marks the container healthy"
in_postgres psql --no-psqlrc -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c 'CREATE TABLE readiness_marker (kept text NOT NULL)' \
  -c "INSERT INTO readiness_marker VALUES ('kept')" || fail "could not write to the database"

echo "==> An already initialized volume, in a new container"
"${compose[@]}" rm --stop --force postgres >/dev/null 2>&1
up_postgres --wait || fail "an initialized volume did not become healthy"
in_postgres test ! -e /run/readiness-test/armed ||
  fail "the hold was armed on an initialized volume"
postgres_wait_for_database 30 "$POSTGRES_USER" "$POSTGRES_DB" "${compose[@]}" ||
  fail "the wait did not accept an initialized volume"
kept="$(in_postgres psql --no-psqlrc -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc 'SELECT kept FROM readiness_marker')"
[[ "$kept" == kept ]] || fail "the initialized volume's data was not there"
pass "an initialized volume is healthy, served at once, and keeps its data"

echo "==> Failures are bounded, say what to check, and never print the password"
expect_failure() {
  local description="$1" reason="$2" status=0 output started elapsed
  shift 2
  started="$SECONDS"
  output="$(postgres_wait_for_database 3 "$@" "${compose[@]}" 2>&1)" || status=$?
  elapsed=$((SECONDS - started))
  ((status == 1)) || fail "${description}: the wait did not fail"
  ((elapsed < 60)) || fail "${description}: the wait took ${elapsed}s, past its bound"
  [[ "$output" == *"$reason"* ]] || fail "${description}: the failure does not say \"${reason}\""
  [[ "$output" != *"$POSTGRES_PASSWORD"* ]] || fail "${description}: the failure printed the password"
  pass "${description}: fails in ${elapsed}s, saying \"${reason}\""
}
expect_failure "a database that does not exist" "that database does not exist" \
  "$POSTGRES_USER" ekklesia_readiness_missing
expect_failure "a user that does not exist" "refused the credentials" \
  ekklesia_readiness_nobody "$POSTGRES_DB"
"${compose[@]}" stop postgres >/dev/null 2>&1
expect_failure "a stopped server" "container is not running" "$POSTGRES_USER" "$POSTGRES_DB"

echo "PostgreSQL readiness test passed."
