#!/usr/bin/env bash
# shellcheck disable=SC2016 # the single-quoted scripts below expand inside their containers
#
# The installer test's host side: commands scripts/test-installer.sh runs inside its harness
# container, as root, on the Docker host's paths (scripts/installer-harness.Dockerfile). Each prints
# what it established and fails when it is not so. None prints a secret.
#
#   bash scripts/lib/installer-test-host.sh <command> [arguments...]
#
# Environment: EKKLESIA_CI_LABEL and EKKLESIA_TEST_PROJECT label every container started here, so the
# CI sweep finds one a killed run left behind.

set -Eeuo pipefail

# shellcheck source=scripts/lib/listing.sh
source "$(dirname "${BASH_SOURCE[0]}")/listing.sh"

postgres_image="$(sed -n 's/^[[:space:]]*image: \(postgres:[^[:space:]]*\)$/\1/p' deploy/compose.yaml | head -1)"
label=(--label "${EKKLESIA_CI_LABEL:?}=${EKKLESIA_TEST_PROJECT:?}")

fail() {
  echo "installer-test-host: $*" >&2
  exit 1
}

# compose_for <etc directory> <instance> <compose arguments...>: Compose as the installer runs it.
compose_for() {
  local etc="$1" instance="$2"
  shift 2
  docker compose --project-name "ekklesia-${instance}" --project-directory "$etc/compose" \
    --env-file "$etc/compose.env" --file "$etc/compose/compose.yaml" --file "$etc/resources.yaml" "$@"
}

# For the two builder-lock scenarios (builder-interrupted-build, builder-lock-spans-build).
# build_child <pid>: the process's own child that is the buildx client, building; or nothing.
build_child() {
  local stat fields parent child
  for stat in /proc/[0-9]*/stat; do
    fields="$(sed 's/^.*) //' "$stat" 2>/dev/null)" || continue
    read -r _ parent _ <<<"$fields"
    [[ "$parent" == "$1" ]] || continue
    child="${stat#/proc/}"
    child="${child%/stat}"
    if tr '\0' ' ' <"/proc/${child}/cmdline" 2>/dev/null | grep -q '^docker buildx build '; then
      echo "$child"
      return 0
    fi
  done
}
# await_build <pid>: until the installer's build is running; prints the build's pid.
await_build() {
  local pid="$1" build="" tries=0
  until [[ -n "$build" ]]; do
    kill -0 "$pid" 2>/dev/null || fail "the install ended before it built."
    ((tries < 2400)) || fail "the install never started its build."
    build="$(build_child "$pid")"
    [[ -n "$build" ]] || sleep 0.25
    tries=$((tries + 1))
  done
  echo "$build"
}
builder_id() { docker inspect --format '{{.Id}}' "buildx_buildkit_${1}0" 2>/dev/null || true; }

command="${1:?command}"
shift
case "$command" in
# tree <directory>: every entry's type, mode, owner and path, and every file's digest. Left out: the
# logs, which record each run's output, and the audit directory's contents, which the running audit
# worker keeps writing. Every install run inspects the storage again (ADR 0102 §16) and records when:
# the inspection, the installation report and the record are digested without that time, so a
# re-run that changes anything else in them is still seen.
tree)
  directory="$1"
  # Each run inspects storage, and compares a proxy on another machine's attended check with the
  # configuration (ADR 0114 §3): when it did is not a change. Nor is what an install run was given, and
  # which installer it was, kept for an upgrade (S9-1): a run with other answers keeps those. Nor is
  # what the managed proxy's routing service was seen doing (S3b-2b): each run reads its certificate
  # events since the last (managed-proxy/: the cursor, the failures, what the hourly task reported, the
  # report section) and its certificates as they are then, and the suite's certificates live 150
  # seconds, so their state and dates move between two runs. The report keeps that section's phase,
  # client addresses and number of sites, which a re-run must not change.
  inspected=(storage-encryption.inspection report/installation-report.json installation.json routing/source-assessment)
  find "$directory" \( -path "$directory/logs" -o -path "$directory/audit" \) -prune -o -printf '%y %m %u:%g %P\n' | sort
  find "$directory" \( -path "$directory/logs" -o -path "$directory/audit" \) -prune -o -type f \
    ! -path "$directory/${inspected[0]}" ! -path "$directory/${inspected[1]}" ! -path "$directory/${inspected[2]}" \
    ! -path "$directory/${inspected[3]}" ! -path "$directory/answers" ! -path "$directory/installed-with" \
    ! -path "$directory/managed-proxy/*" -print0 |
    sort -z | xargs -0 -r sha256sum
  if [[ -f "$directory/${inspected[0]}" ]]; then
    printf '%s  %s, after its time\n' "$(tail -n +2 -- "$directory/${inspected[0]}" | sha256sum | cut -d ' ' -f 1)" "${inspected[0]}"
  fi
  for file in "${inspected[@]:1:2}"; do
    [[ -f "$directory/$file" ]] || continue
    printf '%s  %s, without its time\n' \
      "$(jq -S 'del(.storageEncryption.detectedAt, .remoteProxy.checkedAt, .certificates.inspectedAt) |
        if .managedProxy then .managedProxy |= {phase, clientAddresses, sites: (.sites | length)} else . end' \
        "$directory/$file" | sha256sum | cut -d ' ' -f 1)" "$file"
  done
  if [[ -f "$directory/${inspected[3]}" ]]; then
    printf '%s  %s, without its time\n' "$(grep -v '^checked-at=' -- "$directory/${inspected[3]}" | sha256sum | cut -d ' ' -f 1)" "${inspected[3]}"
  fi
  ;;

# shape <directory>: as tree, without digests: what two installations made the same way must share.
shape)
  directory="$1"
  find "$directory" \( -path "$directory/logs" -o -path "$directory/audit" \) -prune -o -printf '%y %m %u:%g %P\n' | sort
  ;;

# routes <etc directory> <host name> <storage host name> <project> [<Dashboard host name>]: the routes
# PROXY=existing writes for the operator's proxy (ADR 0102 §7): readable, from the Caddyfile example,
# for exactly this installation's host names and its services' names on its ingress network, with
# the installation's CA beside them.
routes)
  etc="$1" routes="$1/routes/Caddyfile"
  [[ "$(stat -c '%a %U:%G' -- "$routes")" == "644 root:root" ]] || fail "the routes are not root-owned and readable."
  [[ "$(stat -c '%a %U:%G' -- "$etc/routes/ca.crt")" == "644 root:root" ]] && cmp -s -- "$etc/tls/ca.crt" "$etc/routes/ca.crt" ||
    fail "the CA beside the routes is not the installation's, root-owned and readable."
  content="$(cat -- "$routes")"
  sites=("$2" "$3")
  [[ -z "${5:-}" ]] || sites+=("$5")
  for site in "${sites[@]}"; do
    [[ $'\n'"$content"$'\n' == *$'\n'"${site} {"$'\n'* ]] || fail "the routes have no site block for ${site}."
  done
  for text in "reverse_proxy api.${4}:3000" "reverse_proxy https://object-storage.${4}:8443" \
    "tls_trust_pool file /etc/caddy/${4}-ca.crt" "tls_server_name object-storage" "header_up X-Forwarded-For {client_ip}"; do
    [[ "$content" == *"$text"* ]] || fail "the routes do not say '${text}'."
  done
  [[ "$content" != *'{$'* && "$content" != *" api:3000"* && "$content" != *"//object-storage:"* ]] ||
    fail "the routes still name a placeholder, or the managed proxy's services."
  [[ "$content" != *local_certs* && "$content" != *trusted_proxies* && "$content" != *acme* ]] ||
    fail "the routes carry the managed proxy's global options."
  echo "ok   the proxy's routes: ${#sites[@]} site blocks, from the Caddyfile example, for this installation's names alone"
  ;;

# env-keys <etc directory>: each env file's keys, never a value.
env-keys)
  for file in "$1"/env/*.env; do
    printf '%s: %s\n' "${file##*/}" "$(grep -oE '^[A-Z_][A-Z0-9_]*=' "$file" | tr -d '=' | sort | tr '\n' ' ')"
  done
  ;;

# snapshot-superuser <etc directory> <file>: keeps the superuser's generated password, before the
# installer removes it, so later checks can prove it appears in no output. Root-only.
snapshot-superuser)
  value="$(awk 'index($0, "POSTGRES_PASSWORD=") == 1 { print substr($0, 19); exit }' "$1/env/postgres.env")"
  [[ -n "$value" ]] || fail "postgres.env holds no password to keep."
  install -m 600 /dev/null "$2"
  printf 'POSTGRES_PASSWORD=%s\n' "$value" >"$2"
  echo "ok   the superuser's generated password is kept for the leak check"
  ;;

# secrets-absent <etc directory> <snapshot file> <path>...: no generated secret appears in any path.
secrets-absent)
  etc="$1" snapshot="$2"
  shift 2
  values=()
  while IFS= read -r line; do
    key="${line%%=*}" value="${line#*=}"
    case "$key" in
    DATABASE_URL | EKKLESIA_SEALER_DATABASE_URL | EKKLESIA_BACKUP_DATABASE_URL | EKKLESIA_MIGRATION_DATABASE_URL)
      value="${value#*://*:}"
      values+=("${value%%@*}")
      ;;
    EKKLESIA_IDENTITY_SECRET | EKKLESIA_MODULE_DATABASE_SECRET | S3_ACCESS_KEY | S3_SECRET_KEY | AWS_ACCESS_KEY_ID | \
      AWS_SECRET_ACCESS_KEY | POSTGRES_PASSWORD)
      values+=("$value")
      ;;
    esac
  done < <(cat "$etc"/env/*.env "$snapshot")
  # Ten in the env files (the storage keys twice), and the superuser's, kept before its removal.
  ((${#values[@]} == 11)) || fail "${#values[@]} generated secrets were found to look for, not 11."
  for value in "${values[@]}"; do
    ((${#value} >= 16)) || fail "a generated secret is shorter than expected."
    if grep -rqF -- "$value" "$@"; then
      fail "a generated secret appears in the installer's output, record, answers, or settings."
    fi
  done
  echo "ok   none of the ${#values[@]} generated secrets appears in the output, record, answers, logs, or settings"
  ;;

# kill-during-up <answers> <state directory> <lock file> <log>: starts an install, kills it by its own
# process id while Compose waits for the services, proves the lock is free at once, and runs the
# install again while the killed run's Compose process may still be working.
kill-during-up)
  answers="$1" state="$2" lock="$3" log="$4"
  deploy/ekklesia-install install --answers "$answers" >"$log" 2>&1 &
  pid=$!
  waited=0
  until [[ -f "$state/logs/services.log" ]]; do
    if ! kill -0 "$pid" 2>/dev/null || ((waited >= 1200)); then
      fail "the install never reached the services' start."
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
  sleep 2
  # The installer's own children, by their parent's id: Compose, still starting the services.
  children=()
  for stat in /proc/[0-9]*/stat; do
    fields="$(sed 's/^.*) //' "$stat" 2>/dev/null)" || continue
    read -r _ parent _ <<<"$fields"
    if [[ "$parent" == "$pid" ]]; then
      child="${stat#/proc/}"
      children+=("${child%/stat}")
    fi
  done
  ((${#children[@]} > 0)) || fail "the installer had no child process to orphan: Compose had already finished."
  kill -KILL "$pid"
  wait "$pid" 2>/dev/null && fail "the install finished before it could be killed." || true
  [[ ! -e "$state/steps/services" ]] || fail "the services step was recorded before the kill."
  echo "ok   killed the installer (pid ${pid}) while Compose was starting the services; the step was not recorded"
  alive=0
  for child in "${children[@]}"; do
    if kill -0 "$child" 2>/dev/null; then alive=$((alive + 1)); fi
  done
  ((alive > 0)) || fail "no orphaned child outlived the installer, so the lock check below would prove nothing."
  flock -n "$lock" true || fail "the killed installer's lock is still held: a child inherited it."
  echo "ok   the instance's lock was free at once, while ${alive} orphaned child process(es) still ran"
  status=0
  deploy/ekklesia-install install --answers "$answers" >>"$log" 2>&1 </dev/null || status=$?
  # 3: installed and healthy, its owner pending (no password was given).
  ((status == 3)) || fail "the install run straight after the kill failed."
  echo "ok   the install run straight after the kill converged"
  ;;

# stub-docker <setting>=<value>... -- <installer arguments...>: runs the installer with a docker CLI
# that answers some questions itself and passes every other one to the real CLI. The settings live
# in a file beside the stub, since the installer keeps none of its caller's environment:
#   compose-version=<v>   what `docker compose version --short` reports
#   clock=unreadable      what the daemon's clock reads
#   docker-free-kib=<n>   the free space `df` reports for Docker's storage
#   fail=<text>           any docker command whose arguments contain <text> fails
#   record-environment=<file>  for every docker command, appends `---`, the names of the EKKLESIA_ and
#                         COMPOSE_ variables it was given, and DOCKER_BUILDKIT's value; never a value
#                         of any other variable
stub-docker)
  stub="$(mktemp -d)"
  : >"$stub/settings"
  while (($# > 0)) && [[ "$1" != -- ]]; do
    printf '%s\n' "$1" >>"$stub/settings"
    shift
  done
  shift
  cat >"$stub/docker" <<'EOF'
#!/bin/sh
settings="$(dirname "$0")/settings"
setting() { sed -n "s/^$1=//p" "$settings"; }
record="$(setting record-environment)"
if [ -n "$record" ]; then
  {
    echo ---
    env | cut -d= -f1 | grep -E '^(EKKLESIA_|COMPOSE_)' || true
    echo "DOCKER_BUILDKIT=${DOCKER_BUILDKIT-unset}"
  } >>"$record"
fi
fail="$(setting fail)"
if [ -n "$fail" ]; then
  case "$*" in *"$fail"*) echo "stub docker: failing on purpose" >&2; exit 1 ;; esac
fi
case "$*" in
"compose version --short")
  if [ -n "$(setting compose-version)" ]; then setting compose-version; exit 0; fi ;;
"info --format {{.SystemTime}}")
  if [ -n "$(setting clock)" ]; then setting clock; exit 0; fi ;;
*"-Pk /docker-root"*)
  if [ -n "$(setting docker-free-kib)" ]; then
    printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/stub 100 1 %s 1%% /docker-root\n' "$(setting docker-free-kib)"
    exit 0
  fi ;;
esac
exec /usr/local/bin/docker "$@"
EOF
  chmod 755 "$stub/docker"
  status=0
  PATH="$stub:$PATH" deploy/ekklesia-install "$@" 2>&1 || status=$?
  rm -rf "$stub"
  exit "$status"
  ;;

# secrets-commit <etc directory> <state directory>: where the credential set's commit stands: whether
# the commit's record, the staged set and the committed set exist, and whether the committed set is
# exactly the one recorded.
secrets-commit)
  etc="$1" state="$2"
  set_digest() {
    (cd "$1" && for file in ekklesia audit backup migrations module-database postgres object-storage; do
      printf '%s\n' "$file"
      cat -- "${file}.env"
    done) | sha256sum | awk '{ print "sha256:" $1 }'
  }
  recorded="$(sed -n 's/^staging=//p' "$state/steps/secrets.committed" 2>/dev/null || true)"
  printf 'record=%s staged=%s env=%s' "$([[ -n "$recorded" ]] && echo yes || echo no)" \
    "$([[ -d "$etc/env.new" ]] && echo yes || echo no)" "$([[ -d "$etc/env" ]] && echo yes || echo no)"
  if [[ -d "$etc/env" && -n "$recorded" ]]; then
    [[ "$(set_digest "$etc/env")" == "$recorded" ]] && printf ' same-set=yes' || printf ' same-set=no'
  fi
  echo
  ;;

# fenced-owner <etc directory> <instance>: holds the account fence as a discard does, tries to create
# the initial owner meanwhile, and proves none exists while the fence holds; then releases it and
# proves the owner can be created.
fenced-owner)
  etc="$1" instance="$2"
  workdir="$(mktemp -d)"
  mkfifo -m 600 "$workdir/hold"
  bash deploy/scripts/account-fence.sh --project-name "ekklesia-${instance}" --project-directory "$etc/compose" \
    --env-file "$etc/compose.env" --file "$etc/compose/compose.yaml" --file "$etc/resources.yaml" \
    <"$workdir/hold" >"$workdir/verdict" 2>"$workdir/fence.log" &
  fence=$!
  exec {hold}>"$workdir/hold"
  waited=0
  until grep -q '^accounts=' "$workdir/verdict"; do
    ((waited < 120)) || fail "the fence gave no verdict."
    sleep 0.5
    waited=$((waited + 1))
  done
  [[ "$(cat "$workdir/verdict")" == accounts=none ]] || fail "the fence's verdict was not accounts=none."
  echo "ok   the account fence holds: accounts=none"
  # Its processes must not inherit this shell's end of the fence's input, or they would hold the
  # fence themselves after its release.
  (
    exec {hold}>&-
    openssl rand -hex 16 | tr -d '\n' |
      compose_for "$etc" "$instance" run --rm --no-deps -T migrate node core/dist/cli/create-initial-owner.js \
        --email owner@installer.test
  ) >"$workdir/owner.log" 2>&1 &
  owner=$!
  superuser_sql() {
    compose_for "$etc" "$instance" exec -T postgres sh -c \
      'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "$1"' sql "$1"
  }
  # The attempt must reach the database and wait there: a lock on one of the fenced tables, not granted.
  waiting=0
  for _ in $(seq 1 60); do
    waiting="$(superuser_sql "SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
      WHERE NOT l.granted AND c.relname IN ('ekklesia_core_user', 'ekklesia_core_platform_owner',
      'ekklesia_core_platform_owner_bootstrap')")"
    [[ "$waiting" == 0 ]] || break
    kill -0 "$owner" 2>/dev/null || fail "the owner attempt ended without waiting on the fence: $(tail -n 3 "$workdir/owner.log")"
    sleep 0.5
  done
  [[ "$waiting" != 0 ]] || fail "the owner attempt never waited on the fence's locks."
  echo "ok   the attempt to create the initial owner waits on the fence (${waiting} lock(s) not granted)"
  sleep 5
  [[ "$(superuser_sql "SELECT count(*) FROM ekklesia_core_platform_owner")" == 0 ]] ||
    fail "an owner was established while the account fence held."
  kill -0 "$owner" 2>/dev/null || fail "the waiting attempt ended while the fence held."
  echo "ok   while the fence held, no owner was established and the attempt still waited"
  exec {hold}>&-
  wait "$fence" 2>/dev/null || true
  wait "$owner" || fail "the attempt that waited did not create the owner once the fence was released: $(tail -n 3 "$workdir/owner.log")"
  [[ "$(superuser_sql "SELECT count(*) FROM ekklesia_core_platform_owner")" == 1 ]] || fail "no owner after the release."
  echo "ok   once the fence was released, the very attempt that waited created the initial owner"
  rm -rf "$workdir"
  ;;

# hold-migration-lock <etc directory> <instance> <seconds>: TEST HARNESS AUTHORITY. A detached session in
# postgres holds the migration runner's advisory lock for that long, as a running migration would;
# this returns once the lock is held.
hold-migration-lock)
  etc="$1" instance="$2" seconds="$3"
  [[ "$seconds" =~ ^[0-9]+$ ]] || fail "seconds must be a number."
  compose_for "$etc" "$instance" exec -d -T postgres sh -c \
    'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "SELECT pg_advisory_lock(1162562380, 1296648018), pg_sleep($1)"' \
    hold "$seconds"
  for _ in $(seq 1 60); do
    held="$(compose_for "$etc" "$instance" exec -T postgres sh -c \
      'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "SELECT count(*) FROM pg_locks WHERE locktype = '"'"'advisory'"'"' AND classid = 1162562380 AND objid = 1296648018 AND objsubid = 2 AND granted"')"
    [[ "$held" == 0 ]] || { echo "ok   a session holds the migration runner's lock for ${seconds} s"; exit 0; }
    sleep 0.5
  done
  fail "the migration lock was never held."
  ;;

# wait-migration-lock-free <etc directory> <instance>: until no session holds or awaits the migration
# runner's lock. Only that key counts: the audit worker holds advisory locks of its own all along.
wait-migration-lock-free)
  etc="$1" instance="$2"
  for _ in $(seq 1 240); do
    held="$(compose_for "$etc" "$instance" exec -T postgres sh -c \
      'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "SELECT count(*) FROM pg_locks WHERE locktype = '"'"'advisory'"'"' AND classid = 1162562380 AND objid = 1296648018 AND objsubid = 2"')"
    [[ "$held" != 0 ]] || exit 0
    sleep 0.5
  done
  fail "the migration lock was never released."
  ;;

# rename-table <etc directory> <instance> <from> <to>: TEST HARNESS AUTHORITY, as the bootstrap
# superuser through the socket, to make a migrated database's Account tables incomplete.
rename-table)
  etc="$1" instance="$2"
  compose_for "$etc" "$instance" exec -T postgres sh -c \
    'exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "ALTER TABLE public.$1 RENAME TO $2"' \
    rename "$3" "$4" >/dev/null
  ;;

# instance-wiring <etc directory> <state directory> <instance> <image>: every container of the
# instance runs its image and mounts nothing from outside its own directories, and none of the
# operator-only services runs.
instance-wiring)
  etc="$1" state="$2" instance="$3" image="$4"
  ids="$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}")"
  [[ -n "$ids" ]] || fail "no container of the instance is running."
  for id in $ids; do
    wiring="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}}{{range .Mounts}}{{if eq .Type "bind"}} {{.Source}}{{end}}{{end}}' "$id")"
    read -r service used sources <<<"$wiring"
    case "$service" in
    migrate | migrations | provision) fail "the operator-only service ${service} was started." ;;
    api | audit) [[ "$used" == "$image" ]] || fail "${service} runs ${used}, not the instance's image." ;;
    esac
    for source in $sources; do
      case "$source" in
      "$etc"/* | "$state"/*) ;;
      *) fail "${service} mounts ${source}, outside the instance's own directories." ;;
      esac
    done
  done
  echo "ok   every container runs the instance's own image and mounts only its own directories"
  ;;

# backup-role <etc directory> <instance>: as the backup role, a full pg_dump of the installation's
# database succeeds, and neither `postgres` nor `template1` accepts a connection.
backup-role)
  etc="$1" instance="$2"
  docker run --rm "${label[@]}" --network "ekklesia-${instance}_data" --env-file "$etc/env/backup.env" \
    -v "$etc/tls/ca.crt:/run/ekklesia/ca.crt:ro" --entrypoint sh "$postgres_image" -ec '
      tls="sslmode=verify-full&sslrootcert=/run/ekklesia/ca.crt"
      pg_dump --dbname "${EKKLESIA_BACKUP_DATABASE_URL}?${tls}" >/dev/null
      echo "ok   pg_dump as the backup role succeeds"
      base="${EKKLESIA_BACKUP_DATABASE_URL%/*}"
      for database in postgres template1; do
        if output="$(psql --no-psqlrc -Atc "SELECT 1" "${base}/${database}?${tls}" 2>&1)"; then
          echo "installer-test-host: the backup role connected to ${database}." >&2
          exit 1
        fi
        case "$output" in
        *"permission denied for database"*) echo "ok   the backup role cannot connect to ${database}" ;;
        *) echo "installer-test-host: connecting to ${database} failed for another reason." >&2; exit 1 ;;
        esac
      done'
  ;;

# superuser-password <etc directory> <instance>: gone from postgres.env, from the running container,
# and from the catalog.
superuser-password)
  etc="$1" instance="$2"
  ! grep -q '^POSTGRES_PASSWORD=' "$etc/env/postgres.env" || fail "postgres.env still holds the superuser's password."
  id="$(compose_for "$etc" "$instance" ps --quiet postgres)"
  [[ -n "$id" ]] || fail "postgres is not running."
  environment="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id")"
  if grep -q '^POSTGRES_PASSWORD=' <<<"$environment"; then
    fail "the running postgres container still has the superuser's password."
  fi
  state="$(bash deploy/scripts/database-state.sh --project-name "ekklesia-${instance}" --project-directory "$etc/compose" \
    --env-file "$etc/compose.env" --file "$etc/compose/compose.yaml" --file "$etc/resources.yaml")"
  grep -qx 'superuser-password=none' <<<"$state" || fail "a superuser still has a network password."
  grep -qx 'public-connect=none' <<<"$state" || fail "every role can still connect to another database."
  echo "ok   no superuser password in postgres.env, the container, or pg_authid; only the installation's database accepts its roles"
  ;;

# rotated <etc directory> <instance> <env directory before> <CA before>: after ekklesia-install rotate
# (S12-4), all ten generated credentials in the env files are new, each database URL naming the same
# role, host and database as before; PostgreSQL accepts each role's new password over TLS and refuses
# its old one; and object storage accepts the new keys and refuses the old. The installation CA is a
# new one, alone in tls/ca.crt: every server certificate on disk is its own, and neither PostgreSQL nor
# object storage verifies against the old CA any more. <env directory before> is a root-only copy of
# the env files from before, <CA before> one of tls/ca.crt, on a path the Docker host shares. Every
# value reaches its container through a root-only file or standard input, never an argument; nothing
# printed holds one.
rotated)
  etc="$1" instance="$2" before="$3" old_ca="$4"
  value() { KEY="$2" awk 'index($0, ENVIRON["KEY"] "=") == 1 { print substr($0, length(ENVIRON["KEY"]) + 2); exit }' "$1"; }
  shape() { sed 's|^\(postgresql://[^:/@]*:\)[^@]*@|\1@|' <<<"$1"; }
  for entry in "ekklesia DATABASE_URL" "ekklesia EKKLESIA_IDENTITY_SECRET" "ekklesia S3_ACCESS_KEY" \
    "ekklesia S3_SECRET_KEY" "audit EKKLESIA_SEALER_DATABASE_URL" "backup EKKLESIA_BACKUP_DATABASE_URL" \
    "migrations EKKLESIA_MIGRATION_DATABASE_URL" "module-database EKKLESIA_MODULE_DATABASE_SECRET" \
    "object-storage AWS_ACCESS_KEY_ID" "object-storage AWS_SECRET_ACCESS_KEY"; do
    read -r file key <<<"$entry"
    old="$(value "$before/${file}.env" "$key")" new="$(value "$etc/env/${file}.env" "$key")"
    [[ -n "$old" && -n "$new" && "$old" != "$new" ]] || fail "${file}.env's ${key} was not replaced."
    [[ "$key" != *_URL || "$(shape "$old")" == "$(shape "$new")" ]] ||
      fail "${file}.env's ${key} names another role, host or database than before."
  done
  echo "ok   all ten generated credentials are new; each database URL names the role, host and database it did"
  work="$(mktemp -d)"
  trap 'rm -rf -- "$work"' EXIT
  for entry in "ekklesia DATABASE_URL" "audit EKKLESIA_SEALER_DATABASE_URL" "backup EKKLESIA_BACKUP_DATABASE_URL" \
    "migrations EKKLESIA_MIGRATION_DATABASE_URL"; do
    read -r file key <<<"$entry"
    printf 'OLD_URL=%s\nNEW_URL=%s\n' "$(value "$before/${file}.env" "$key")" "$(value "$etc/env/${file}.env" "$key")" >"$work/urls.env"
    docker run --rm "${label[@]}" --network "ekklesia-${instance}_data" --env-file "$work/urls.env" \
      -v "$etc/tls/ca.crt:/run/ekklesia/ca.crt:ro" --entrypoint sh "$postgres_image" -ec '
        tls="sslmode=verify-full&sslrootcert=/run/ekklesia/ca.crt"
        [ "$(psql --no-psqlrc -Atc "SELECT 1" "${NEW_URL}?${tls}")" = 1 ]
        if output="$(psql --no-psqlrc -Atc "SELECT 1" "${OLD_URL}?${tls}" 2>&1)"; then
          echo "installer-test-host: the old password still connects." >&2
          exit 1
        fi
        case "$output" in
        *"password authentication failed"*) ;;
        *) echo "installer-test-host: the old password failed for another reason." >&2; exit 1 ;;
        esac' || fail "${key}: PostgreSQL does not accept the role's new password alone."
    echo "ok   ${key}: PostgreSQL accepts the role's new password over TLS, and refuses its old one"
  done
  region="$(value "$etc/env/ekklesia.env" S3_REGION)"
  # storage_status <env file> <access key name> <secret key name>: object storage's status for a signed
  # listing of the buckets, the keys given to curl on its standard input.
  storage_status() {
    printf 'user = "%s:%s"\n' "$(value "$1" "$2")" "$(value "$1" "$3")" |
      docker run --rm -i "${label[@]}" --network "ekklesia-${instance}_storage" \
        -v "$etc/tls/ca.crt:/run/ekklesia/ca.crt:ro" --entrypoint curl "${EKKLESIA_TEST_PROJECT}:harness" \
        --silent --output /dev/null --write-out '%{http_code}' --cacert /run/ekklesia/ca.crt \
        --aws-sigv4 "aws:amz:${region:-us-east-1}:s3" --config - https://object-storage:8443/
  }
  status="$(storage_status "$etc/env/ekklesia.env" S3_ACCESS_KEY S3_SECRET_KEY)" || true
  [[ "$status" == 200 ]] || fail "object storage answered ${status:-nothing} to the new keys, not 200."
  status="$(storage_status "$before/ekklesia.env" S3_ACCESS_KEY S3_SECRET_KEY)" || true
  [[ "$status" == 403 ]] || fail "object storage answered ${status:-nothing} to the old keys, not 403."
  echo "ok   object storage accepts the new keys, and refuses the old ones (403)"
  # The trust: a new CA, alone, and every server certificate its own and none the old CA's.
  ! cmp -s -- "$old_ca" "$etc/tls/ca.crt" || fail "tls/ca.crt is the CA from before the rotation."
  [[ "$(grep -c 'BEGIN CERTIFICATE' "$etc/tls/ca.crt")" == 1 ]] || fail "tls/ca.crt holds more than the new CA."
  for certificate in "$etc/tls/postgres.crt" "$etc/tls/object-storage.crt" "$etc/routing/routing.crt"; do
    [[ -f "$certificate" ]] || continue
    openssl verify -CAfile "$etc/tls/ca.crt" "$certificate" >/dev/null 2>&1 ||
      fail "${certificate##*/} is not issued by the new CA."
    if openssl verify -CAfile "$old_ca" "$certificate" >/dev/null 2>&1; then
      fail "${certificate##*/} still verifies against the old CA."
    fi
  done
  # The old CA is mounted from where the suite left it: only the stage is a path the Docker host shares
  # with this harness, so a copy in this container's own temporary directory would not reach a container.
  printf 'NEW_URL=%s\n' "$(value "$etc/env/ekklesia.env" DATABASE_URL)" >"$work/urls.env"
  docker run --rm "${label[@]}" --network "ekklesia-${instance}_data" --env-file "$work/urls.env" \
    -v "$old_ca:/run/ekklesia/old-ca.crt:ro" --entrypoint sh "$postgres_image" -ec '
      if output="$(psql --no-psqlrc -Atc "SELECT 1" "${NEW_URL}?sslmode=verify-full&sslrootcert=/run/ekklesia/old-ca.crt" 2>&1)"; then
        echo "installer-test-host: PostgreSQL still verifies against the old CA." >&2
        exit 1
      fi
      case "$output" in
      *"certificate verify failed"*) ;;
      *) echo "installer-test-host: the connection failed for another reason than the old CA." >&2; exit 1 ;;
      esac' || fail "PostgreSQL's certificate still verifies against the old CA, or failed otherwise."
  status="$(docker run --rm "${label[@]}" --network "ekklesia-${instance}_storage" \
    -v "$old_ca:/run/ekklesia/old-ca.crt:ro" --entrypoint curl "${EKKLESIA_TEST_PROJECT}:harness" \
    --silent --output /dev/null --write-out '%{http_code}' --cacert /run/ekklesia/old-ca.crt \
    https://object-storage:8443/ 2>/dev/null)" && fail "object storage's certificate still verifies against the old CA."
  [[ "$status" == 000 ]] || fail "object storage answered ${status} through the old CA's trust."
  echo "ok   the installation CA is new and alone trusted; every server certificate is its own, and none verifies against the old CA"
  ;;

# backup-credential-isolated <etc directory> <instance>: no container that runs Ekklesia's code holds it.
backup-credential-isolated)
  etc="$1" instance="$2"
  for service in api audit; do
    id="$(compose_for "$etc" "$instance" ps --quiet "$service")"
    [[ -n "$id" ]] || fail "${service} is not running."
    environment="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id")"
    if grep -q '^EKKLESIA_BACKUP_DATABASE_URL=' <<<"$environment"; then
      fail "${service} holds the backup credential."
    fi
  done
  compose_for "$etc" "$instance" run --rm --no-deps -T --entrypoint sh migrate \
    -c 'test -z "${EKKLESIA_BACKUP_DATABASE_URL+set}"' || fail "migrate holds the backup credential."
  echo "ok   neither api, audit, nor migrate holds the backup credential"
  ;;

# installation-report <etc directory> <state directory> <instance>: the report Doctor reads (ADR 0102
# §16, S10c). Root's, readable, replaced whole in a directory of its own; exactly the record's last
# inspection, without the verifications' bookkeeping, and its backups section, without the share and
# the unit; and the certificates as the installer last inspected them (ADR 0112 §8: a fresh
# installation's, every one valid); no path, storage identity or secret in it. It reaches `migrate`
# and `api` alone, read-only, where Doctor and Settings → System (ADR 0130) are told where it is.
installation-report)
  etc="$1" state="$2" instance="$3" report="$2/report/installation-report.json"
  [[ "$(stat -c '%a %U:%G' -- "$state/report")" == "755 root:root" ]] || fail "the report's directory is not root's, 755."
  [[ "$(stat -c '%a %U:%G' -- "$report")" == "644 root:root" ]] || fail "the report is not root's, 644."
  [[ "$(find "$state/report" -mindepth 1 | wc -l)" == 1 ]] || fail "the report's directory holds more than the report."
  [[ "$(stat -c '%a %U:%G' -- "$state/storage-encryption.inspection")" == "600 root:root" ]] ||
    fail "the inspection is not root's alone."
  jq -e --slurpfile record "$state/installation.json" \
    'del(.certificates) == {format: "ekklesia-installation-report", version: 1,
      storageEncryption: ($record[0].storageEncryption | del(.verifications)),
      backups: ($record[0].backups | del(.share, .mountUnit))}' "$report" >/dev/null ||
    fail "the report is not the record's last inspection and backups section."
  jq -e '(.certificates | keys) == ["authority", "inspectedAt", "servers"]
      and .certificates.authority.state == "valid" and .certificates.authority.rotation == "none"
      and ([.certificates.servers[].id] | index("postgres") != null and index("object-storage") != null)
      and all(.certificates.servers[]; .state == "valid")' "$report" >/dev/null ||
    fail "the report's certificates are not the installation's, each valid."
  if grep -q -e "$etc" -e "$state" -e sha256 -e /dev/ -- "$report"; then
    fail "the report holds a path or a storage identity."
  fi
  # What a container sees: the report, where its variable says, on a read-only mount it cannot write.
  look='
    cat "$EKKLESIA_INSTALLATION_REPORT_FILE"
    echo "variable=$EKKLESIA_INSTALLATION_REPORT_FILE"
    awk "\$2 == \"/run/ekklesia/report\" { print \"mount=\" substr(\$4, 1, 3) }" /proc/mounts
    if (: >>"$EKKLESIA_INSTALLATION_REPORT_FILE") 2>/dev/null || touch /run/ekklesia/report/other 2>/dev/null; then
      echo writable
    fi'
  expected="$(cat -- "$report")"$'\n'"variable=/run/ekklesia/report/installation-report.json"$'\n'"mount=ro,"
  inside="$(compose_for "$etc" "$instance" run --rm --no-deps -T --entrypoint sh migrate -c "$look")" ||
    fail "migrate could not read the report."
  [[ "$inside" == "$expected" ]] || fail "migrate does not see exactly the report, read-only, where its variable says."
  # Settings → System (ADR 0130): the running API reads the same report, read-only, as it is now.
  inside="$(compose_for "$etc" "$instance" exec -T api sh -c "$look")" || fail "api could not read the report."
  [[ "$inside" == "$expected" ]] || fail "api does not see exactly the report, read-only, where its variable says."
  for service in audit postgres object-storage; do
    id="$(compose_for "$etc" "$instance" ps --quiet "$service")"
    [[ -n "$id" ]] || fail "${service} is not running."
    wiring="$(docker inspect --format '{{range .Mounts}}{{.Source}} {{end}}{{range .Config.Env}}{{.}} {{end}}' "$id")" ||
      fail "Docker could not inspect ${service}."
    if [[ "$wiring" == *"$state/report"* || "$wiring" == *EKKLESIA_INSTALLATION_REPORT_FILE* ]]; then
      fail "${service} is given the installation report."
    fi
    if [[ "$wiring" == *"$state/setup"* || "$wiring" == *EKKLESIA_SETUP_DIR* ]]; then
      fail "${service} is given the setup's directory."
    fi
    if [[ "$wiring" == *"$state/backup-requests"* || "$wiring" == *EKKLESIA_BACKUP_REQUESTS_DIR* ]]; then
      fail "${service} can ask for a backup."
    fi
  done
  # Opening the guided setup from the Dashboard (ADR 0135 §8), and a backup now (ADR 0167 §13): the running
  # API can ask for each, in the one directory of it that it can write, and can only read what it is told.
  inside="$(compose_for "$etc" "$instance" exec -T api sh -c '
    for directory in "$EKKLESIA_SETUP_DIR" "$EKKLESIA_BACKUP_REQUESTS_DIR"; do
      cd "$directory" && : >asked/look && rm asked/look && ls told >/dev/null && echo asks
      if (: >told/look) 2>/dev/null || (: >look) 2>/dev/null || mv told other 2>/dev/null; then echo writable; fi
    done')" ||
    fail "api could not look at the directories it asks in."
  [[ "$inside" == asks$'\n'asks ]] || fail "api cannot ask for the guided setup and for a backup, or can write more than that."
  echo "ok   the report is root's, the record's last inspection, backups section and certificates, holds no path or storage identity, and reaches migrate and api alone, read-only"
  ;;

# before-the-report <etc directory> <state directory> <instance>: makes an installation look as one made
# before S10c does: resources.yaml without the report's mount and those for the setup and the Dashboard's
# requests for modules and backups, which came later, `api` running as it was made from that file, the steps whose inputs
# include that file recorded with other inputs, and no storage-encryption inspection or report. (An
# installation from between S10c and ADR 0130 differs only in `migrate`'s mount, which nothing runs
# with, so `api` is all that changes for either.)
before-the-report)
  etc="${1:?}" state="${2:?}" instance="${3:?}"
  # A service's environment and volumes end where the next service, or `volumes:`, begins.
  sed '/^    environment:$/,/^ \{0,2\}[^ ]/{/^ \{0,2\}[^ ]/!d}' "$etc/resources.yaml" >"$etc/resources.yaml.next"
  chmod 600 "$etc/resources.yaml.next"
  mv -f "$etc/resources.yaml.next" "$etc/resources.yaml"
  ! grep -q -e EKKLESIA_INSTALLATION_REPORT_FILE -e EKKLESIA_SETUP_DIR -e EKKLESIA_MODULE_REQUESTS_DIR -e EKKLESIA_BACKUP_REQUESTS_DIR -e create_host_path "$etc/resources.yaml" ||
    fail "the report's mount, or what came after it, is still in resources.yaml."
  compose_for "$etc" "$instance" up --detach --no-deps --wait --wait-timeout 300 api >/dev/null 2>&1 ||
    fail "api did not start again without the report's mount."
  id="$(compose_for "$etc" "$instance" ps --quiet api)"
  wiring="$(docker inspect --format '{{range .Mounts}}{{.Source}} {{end}}{{range .Config.Env}}{{.}} {{end}}' "$id")" ||
    fail "Docker could not inspect api."
  [[ "$wiring" != *"$state/report"* && "$wiring" != *EKKLESIA_INSTALLATION_REPORT_FILE* ]] ||
    fail "api still has the report's mount."
  for step in compose data-services services; do
    printf 'inputs=sha256:%s\n' "$(printf 'before the report: %s' "$step" | sha256sum | cut -d ' ' -f 1)" >"$state/steps/$step"
  done
  rm -f -- "$state/report/installation-report.json" "$state/storage-encryption.inspection"
  rmdir -- "$state/report" "$state/setup/asked" "$state/setup/told" "$state/setup"
  echo "ok   the installation now looks as one made before the report"
  ;;

# plant-leaf <CA directory> <leaf directory> <name> <owner uid> <from days> <to days> <host name>...:
# TEST-ONLY (ADR 0112 §9). A new key and a server certificate from that CA with the dates given, in days
# from now, negative in the past: the suite's only source of an expired or nearly expired certificate.
# No answer or setting of the installer can make one.
plant-leaf)
  ca="$1" directory="$2" name="$3" owner="$4" from="$5" to="$6"
  shift 6
  work="$(mktemp -d)"
  sans=""
  for host_name in "$@"; do sans="${sans:+${sans},}DNS:${host_name}"; done
  mkdir -p "$work/new"
  : >"$work/index"
  echo 1000 >"$work/serial"
  cat >"$work/conf" <<CONF
[ ca ]
default_ca = local
[ local ]
database = $work/index
new_certs_dir = $work/new
serial = $work/serial
default_md = sha256
policy = any
unique_subject = no
email_in_dn = no
[ any ]
commonName = supplied
[ leaf ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
subjectAltName = $sans
CONF
  openssl ecparam -name prime256v1 -genkey -noout -out "$work/key"
  openssl req -new -key "$work/key" -subj "/CN=${name}" -out "$work/request" 2>/dev/null
  openssl ca -batch -config "$work/conf" -cert "$ca/ca.crt" -keyfile "$ca/ca.key" -notext -extensions leaf \
    -startdate "$(date -u -d "${from} days" +%Y%m%d%H%M%SZ)" -enddate "$(date -u -d "${to} days" +%Y%m%d%H%M%SZ)" \
    -in "$work/request" -out "$work/certificate" 2>/dev/null || fail "the TEST-ONLY certificate for ${name} could not be made."
  chown "${owner}:${owner}" "$work/key"
  chmod 600 "$work/key"
  chmod 644 "$work/certificate"
  mv -f "$work/key" "$directory/${name}.key"
  mv -f "$work/certificate" "$directory/${name}.crt"
  rm -rf -- "${work:?}"
  echo "ok   ${name}: a TEST-ONLY certificate from ${from} to ${to} days from now"
  ;;

# leaf-state <CA directory> <leaf directory> <name> <host name>...: the certificate's state and reason
# (server-certificate.sh check), and whether its key and certificate are one pair: `matched` or `mixed`.
leaf-state)
  ca="$1" directory="$2" name="$3"
  shift 3
  read -r state reason _ < <(sh deploy/scripts/server-certificate.sh check "$ca" "$directory" "$name" "$@")
  pair=mixed
  [[ "$(openssl x509 -noout -pubkey -in "$directory/${name}.crt" 2>/dev/null)" != \
    "$(openssl pkey -pubout -in "$directory/${name}.key" 2>/dev/null)" ]] || pair=matched
  echo "${state} ${reason} ${pair}"
  ;;

# limits <instance> <service> <memory bytes> <nano CPUs>: the running container's limits.
limits)
  instance="$1" service="$2"
  id="$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" \
    --filter "label=com.docker.compose.service=${service}")"
  actual="$(docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.State.OOMKilled}} {{.RestartCount}}' "$id")"
  [[ "$actual" == "$3 $4 false 0" ]] || fail "${service}: limits, OOM or restarts are ${actual}, not $3 $4 false 0."
  echo "ok   ${service}: memory $3, CPUs $4 (nano), never killed for memory, never restarted"
  ;;

# peaks <etc directory> <instance>: each service's highest memory use so far, and each one-shot's
# during its own command, from the container's cgroup, under the installation's limits.
peaks)
  etc="$1" instance="$2"
  for service in api audit postgres object-storage; do
    id="$(compose_for "$etc" "$instance" ps --quiet "$service")"
    peak="$(docker exec "$id" cat /sys/fs/cgroup/memory.peak)"
    limit="$(docker exec "$id" cat /sys/fs/cgroup/memory.max)"
    printf 'peak %-15s %4d MiB of %s MiB\n' "$service" "$((peak / 1048576))" "$((limit / 1048576))"
  done
  for entry in "migrate node core/dist/cli/doctor.js" "migrations node core/dist/cli/plan-migrations.js" \
    "provision node core/dist/cli/provision-database.js"; do
    service="${entry%% *}"
    # shellcheck disable=SC2086 # the command is a fixed word list
    peak="$(compose_for "$etc" "$instance" run --rm --no-deps -T --entrypoint sh "$service" -c \
      "${entry#* } >/dev/null 2>&1 || true; cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.max" | tr '\n' ' ')"
    read -r used limit <<<"$peak"
    printf 'peak %-15s %4d MiB of %s MiB (%s)\n' "$service" "$((used / 1048576))" "$((limit / 1048576))" "${entry#* }"
  done
  ;;

# github-tls <directory>: a CA, the test's own, and a certificate signed by it for every name the
# installer reaches GitHub by (ADR 0108 §11, §15): ca.crt, server.crt and server.key. The installer test's
# GitHub (scripts/lib/installer-github.ts) serves them; the installer is given ca.crt as its CA file.
github-tls)
  directory="$1"
  install -d -m 755 "$directory"
  cd "$directory"
  openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -keyout ca.key \
    -out ca.crt -days 1 -subj "/CN=installer test GitHub CA" 2>/dev/null
  openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -keyout server.key \
    -out server.csr -subj "/CN=github.com" 2>/dev/null
  names="DNS:github.com,DNS:api.github.com,DNS:uploads.github.com,DNS:objects.githubusercontent.com"
  names+=",DNS:release-assets.githubusercontent.com,DNS:token.actions.githubusercontent.com"
  printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' "$names" >server.ext
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 1 \
    -extfile server.ext 2>/dev/null
  chmod 644 ca.crt server.crt server.key
  rm -f ca.key server.csr server.ext ca.srl
  echo "ok   a test CA, and a certificate for GitHub's names"
  ;;

# github-flag <CA file> <repository> <release id> <true|false>: TEST HARNESS AUTHORITY, with
# GITHUB_FIXTURE_TOKEN, the test GitHub's writer. Sets a release's prerelease flag, as a maintainer
# promotes a release on GitHub. On the test's network, where GitHub's names are the test's GitHub.
github-flag)
  ca="$1" repository="$2" id="$3" flag="$4"
  [[ "$flag" == true || "$flag" == false ]] || fail "github-flag: the flag must be true or false."
  printf 'header = "Authorization: Bearer %s"\n' "${GITHUB_FIXTURE_TOKEN:?}" |
    curl -fsS --proto =https --cacert "$ca" --config - -H "Accept: application/vnd.github+json" \
      -H "Content-Type: application/json" -X PATCH --data "{\"prerelease\":${flag}}" \
      "https://api.github.com/repos/${repository}/releases/${id}" >/dev/null ||
    fail "release ${id} of ${repository} could not be changed."
  echo "ok   release ${id} of ${repository}: GitHub's prerelease flag is now ${flag}"
  ;;

# github-release <CA file> <repository> <tag>: TEST HARNESS AUTHORITY, with GITHUB_FIXTURE_TOKEN.
# Prints `<draft> <prerelease> <immutable>` for the release with that tag, as its writer sees it: a
# draft is visible to a writer only, so a refusal of one tests exactly that.
github-release)
  ca="$1" repository="$2" tag="$3"
  printf 'header = "Authorization: Bearer %s"\n' "${GITHUB_FIXTURE_TOKEN:?}" |
    curl -fsS --proto =https --cacert "$ca" --config - -H "Accept: application/vnd.github+json" \
      "https://api.github.com/repos/${repository}/releases?per_page=100" |
    TAG="$tag" jq -r '.[] | select(.tag_name == env.TAG) | "\(.draft) \(.prerelease) \(.immutable)"' ||
    fail "the releases of ${repository} could not be read."
  ;;

# github-publish <CA file> <owner/name> <tag>: publishes a draft release on the test GitHub, with the
# writer's token from GITHUB_FIXTURE_TOKEN.
github-publish)
  ca="$1" repository="$2" tag="$3"
  as_writer() {
    printf 'header = "Authorization: Bearer %s"\n' "${GITHUB_FIXTURE_TOKEN:?}" |
      curl -fsS --proto =https --cacert "$ca" --config - -H "Accept: application/vnd.github+json" "$@"
  }
  id="$(as_writer "https://api.github.com/repos/${repository}/releases?per_page=100" |
    TAG="$tag" jq -r '.[] | select(.tag_name == env.TAG and .draft) | .id')"
  [[ "$id" =~ ^[0-9]+$ ]] || fail "${repository} has no draft release ${tag}."
  as_writer --request PATCH --data '{"draft":false}' "https://api.github.com/repos/${repository}/releases/${id}" >/dev/null ||
    fail "release ${tag} of ${repository} could not be published."
  ;;

# builder <name> <memory bytes> <CPU quota>: the builder's own container carries those limits, with no
# swap, and the installer's mark; the kernel applies them, read from the builder's own cgroup (#68).
builder)
  name="$1" root="$4"
  actual="$(docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.CpuQuota}} {{.HostConfig.CpuPeriod}}' \
    "buildx_buildkit_${name}0")"
  [[ "$actual" == "$2 $2 $3 100000" ]] || fail "the builder's limits are ${actual}, not $2 $2 $3 100000."
  # Memory, then the swap it may use beyond that: cgroup v2's files, else v1's.
  effective="$(docker exec "buildx_buildkit_${name}0" sh -c '
    if [ -f /sys/fs/cgroup/memory.max ]; then
      echo "$(cat /sys/fs/cgroup/memory.max) $(cat /sys/fs/cgroup/memory.swap.max)"
    else
      memory="$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes)"
      echo "$memory $(($(cat /sys/fs/cgroup/memory/memory.memsw.limit_in_bytes) - memory))"
    fi')" || fail "the builder's cgroup could not be read."
  [[ "$effective" == "$2 0" ]] || fail "the kernel gives the builder ${effective} (memory, then swap beyond it), not $2 0."
  environment="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "buildx_buildkit_${name}0")"
  grep -qxF "EKKLESIA_INSTALL_BUILDER=${root}" <<<"$environment" || fail "the builder carries no mark for its configuration root."
  echo "ok   the builder's container is limited to $(($2 / 1048576)) MiB with no swap, as the kernel applies it, and $(($3 / 1000))% of a CPU per 100 ms period, and carries its root's mark"
  ;;

# builder-contention <answers> <etc root> <builder> <log>: while another installation holds the
# builder's lock, a run whose limits differ (so it would replace the builder) waits, and the builder
# stays exactly as it was. The waiting run is then killed by its own process id.
builder-contention)
  answers="$1" etc="$2" name="$3" log="$4"
  lock="${etc}/.builder.${name}.lock"
  container="buildx_buildkit_${name}0"
  before="$(docker inspect --format '{{.Id}} {{.HostConfig.Memory}}' "$container")" || fail "builder ${name} does not exist."
  # The holder waits, bounded, for the lock: the poller below takes it for a moment on each probe, and a
  # holder that gave up at the first refusal would leave it never held (#351). BusyBox's flock has no
  # -w, so it tries again every 0.25 s, for up to 10 s.
  (
    exec 9>>"$lock"
    for _ in $(seq 1 40); do
      flock -n 9 && exec sleep 900
      sleep 0.25
    done
    exit 1
  ) &
  holder=$!
  for _ in $(seq 1 40); do
    if ! flock -n "$lock" true; then break; fi
    sleep 0.25
  done
  if flock -n "$lock" true; then fail "the builder's lock was never held."; fi
  deploy/ekklesia-install install --answers "$answers" >"$log" 2>&1 &
  pid=$!
  waited=0
  until grep -qF "Waiting for builder ${name}: another installation is using it" "$log"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      tail -n 20 "$log" >&2
      fail "the install ended without waiting for the builder."
    fi
    ((waited < 1200)) || fail "the install never reached the builder."
    sleep 0.5
    waited=$((waited + 1))
  done
  sleep 5
  kill -0 "$pid" 2>/dev/null || fail "the waiting install ended while the lock was still held."
  [[ "$(docker inspect --format '{{.Id}} {{.HostConfig.Memory}}' "$container")" == "$before" ]] ||
    fail "builder ${name} was replaced while another installation held its lock."
  kill -KILL "$pid"
  wait "$pid" 2>/dev/null || true
  [[ "$(docker inspect --format '{{.Id}} {{.HostConfig.Memory}}' "$container")" == "$before" ]] ||
    fail "builder ${name} changed after the waiting install was killed."
  kill "$holder"
  wait "$holder" 2>/dev/null || true
  echo "ok   a run that would replace builder ${name} waited while another installation held its lock, and the builder stayed exactly as it was"
  ;;

# builder-interrupted-build <answers> <other answers> <etc root> <builder> <instance> <log> <other log>:
# an installer killed mid-build leaves its build running, and the builder locked until that build
# ends. Another installation, whose limits differ so that it would replace the builder, waits the whole
# time; only once the interrupted build has ended does it take the lock and replace the builder. The
# killed installer's instance lock is free at once.
builder-interrupted-build)
  answers="$1" other_answers="$2" etc="$3" name="$4" instance="$5" log="$6" other_log="$7"
  lock="${etc}/.builder.${name}.lock"
  deploy/ekklesia-install install --answers "$answers" >"$log" 2>&1 &
  pid=$!
  build="$(await_build "$pid")"
  if flock -n "$lock" true; then fail "the builder's lock was free while the build ran."; fi
  deploy/ekklesia-install install --answers "$other_answers" >"$other_log" 2>&1 &
  other=$!
  waited=0
  until grep -qF "Waiting for builder ${name}: another installation is using it" "$other_log"; do
    kill -0 "$other" 2>/dev/null || { tail -n 20 "$other_log" >&2; fail "the other install ended without waiting for the builder."; }
    kill -0 "$build" 2>/dev/null || fail "the build ended before the other install reached the builder, so this proves nothing."
    ((waited < 1200)) || fail "the other install never reached the builder."
    sleep 0.25
    waited=$((waited + 1))
  done
  before="$(builder_id "$name")"
  [[ -n "$before" ]] || fail "builder ${name} does not exist."
  kill -KILL "$pid"
  wait "$pid" 2>/dev/null || true
  kill -0 "$build" 2>/dev/null || fail "the build had already finished, so the checks below would prove nothing."
  flock -n "${etc}/.${instance}.lock" true || fail "the killed installer's instance lock is still held: a child inherited it."
  if flock -n "$lock" true; then fail "the builder's lock was freed while the interrupted build still ran."; fi
  echo "ok   killed the installer mid-build: its instance lock was free at once, and the builder's lock stayed with its build (pid ${build}), still running"
  while kill -0 "$build" 2>/dev/null; do
    [[ "$(builder_id "$name")" == "$before" ]] ||
      fail "builder ${name} was replaced while the interrupted build still ran."
    kill -0 "$other" 2>/dev/null || fail "the waiting install ended while the interrupted build still ran."
    ! grep -qF "replacing it" "$other_log" || fail "the waiting install replaced the builder while the interrupted build still ran."
    sleep 0.5
  done
  waited=0
  until grep -qF "The builder's limits differ from BUILD_CPUS and BUILD_MEMORY: replacing it" "$other_log"; do
    kill -0 "$other" 2>/dev/null || { tail -n 20 "$other_log" >&2; fail "the waiting install ended without replacing the builder."; }
    ((waited < 600)) || fail "the waiting install never took the lock once the interrupted build had ended."
    sleep 0.25
    waited=$((waited + 1))
  done
  kill -KILL "$other"
  wait "$other" 2>/dev/null || true
  echo "ok   the other installation waited for as long as the interrupted build ran, then took the lock and replaced the builder"
  # Neither install finished; the interrupted build may have loaded its image. Without it, a later run
  # of the instance builds again.
  docker image ls --quiet --filter "label=org.ekklesia.install.instance=${instance}" | sort -u |
    xargs -r docker image rm --force >/dev/null
  ;;

# builder-lock-spans-build <answers> <etc root> <builder> <state directory> <log>: the builder's lock
# is held while the build runs, and free once the image step is recorded, while the install goes on.
builder-lock-spans-build)
  answers="$1" etc="$2" name="$3" state="$4" log="$5"
  lock="${etc}/.builder.${name}.lock"
  deploy/ekklesia-install install --answers "$answers" >"$log" 2>&1 &
  pid=$!
  await_build "$pid" >/dev/null
  if flock -n "$lock" true; then fail "the builder's lock was free while the build ran."; fi
  until [[ -e "${state}/steps/image" ]]; do
    kill -0 "$pid" 2>/dev/null || fail "the install ended before its image step was recorded."
    sleep 0.1
  done
  kill -0 "$pid" 2>/dev/null || fail "the install ended before the lock could be checked."
  flock -n "$lock" true || fail "the builder's lock was still held after the image step, while the install went on."
  status=0
  wait "$pid" || status=$?
  # 3: installed and healthy, its owner pending (no password was given).
  ((status == 3)) || fail "the install did not finish."
  echo "ok   the builder's lock was held for the whole build, and free once the image step was recorded, while the install went on"
  ;;

# owner-password-absent <etc root> <state root> <runs> <answers> -- <instance>...: the initial owner's
# password (OWNER_PASSWORD, the test's own) appears nowhere the installer writes or starts: no output,
# answers, configuration, state, record or log; no container's environment, command or arguments; no
# service's log (ADR 0102 §8).
owner-password-absent)
  password="${OWNER_PASSWORD:?}"
  ((${#password} >= 32)) || fail "the test's owner password is shorter than expected."
  directories=()
  while (($# > 0)) && [[ "$1" != -- ]]; do
    directories+=("$1")
    shift
  done
  shift
  if grep -rqF -- "$password" "${directories[@]}"; then
    fail "the owner's password appears in the installer's output, answers, configuration, state or record."
  fi
  checked=0
  for instance in "$@"; do
    for container in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}"); do
      if output_has_text "$password" docker inspect \
        --format '{{json .Config.Env}} {{json .Config.Cmd}} {{json .Args}} {{json .Path}}' "$container"; then
        fail "the owner's password appears in a container's environment, command or arguments."
      fi
      if output_has_text "$password" docker logs "$container"; then
        fail "the owner's password appears in a service's log."
      fi
      checked=$((checked + 1))
    done
  done
  ((checked > 0)) || fail "no container was checked, so this proves nothing."
  echo "ok   the owner's password appears in no output, answers, configuration, state, record or log, and in none of ${checked} containers' environment, arguments or logs"
  ;;

# owner <etc directory> <instance>: creates the initial owner, the password on standard input.
owner)
  etc="$1" instance="$2"
  openssl rand -hex 16 | tr -d '\n' |
    compose_for "$etc" "$instance" run --rm --no-deps -T migrate node core/dist/cli/create-initial-owner.js \
      --email owner@installer.test >/dev/null || fail "the initial owner could not be created."
  echo "ok   created the initial owner"
  ;;

# compose <etc directory> <instance> <arguments...>
compose)
  compose_for "$@"
  ;;

*) fail "unknown command ${command}." ;;
esac
