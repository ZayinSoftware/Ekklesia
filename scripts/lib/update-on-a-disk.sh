#!/usr/bin/env bash
# The part of an update that touches the database and the settings, on one disk, for
# scripts/test-update-power-cuts.sh: deploy/ekklesia-install's own functions, with a real PostgreSQL, and its
# own way of going on after a cut. All that is stood in for is what lies around them: Compose is one
# container, Docker's volumes are directories of the disk under test, and the install run that ends an undo
# opens the door and does nothing else.
#
#   update-on-a-disk.sh <disk> prepare <name>          an installation, stopped
#   update-on-a-disk.sh <disk> update <name> undo|keep an update that is undone, or that stays
#   update-on-a-disk.sh <disk> resume <name>           what the server does as it starts again
#   update-on-a-disk.sh <disk> digest|contents <name>  what is there: its files, or what PostgreSQL says
#   update-on-a-disk.sh <disk> clear <name>            its containers and Docker's names for its volumes
#
# With CARELESS=1 nothing is synced: the control, which has to come out damaged. MARKS and LOG name where
# to write which stage began at which place of the disk's log.

disk="$1" verb="$2" name="$3" way="${4:-}"
# Read before the installer, which keeps nothing of its caller's environment.
marks="${MARKS:-}" log="${LOG:-}" careless="${CARELESS:-}"
# shellcheck source=deploy/ekklesia-install
source "$(dirname -- "${BASH_SOURCE[0]}")/../../deploy/ekklesia-install"

exec {operator_input}</dev/null
instance="$name" project="cuts-$name" image_tag="cuts-$name" install_id=00000000-0000-4000-8000-000000000152
etc_directory="$disk/etc" state_directory="$disk/state"
postgres_container="${project}-postgres"

# shellcheck disable=SC2329
docker() {
  local volume directory
  case "${1:-} ${2:-}" in
  "volume ls")
    for directory in "$disk"/volumes/*/; do
      volume="$(basename -- "$directory")"
      docker_volume "$volume"
      printf '%s_%s\n' "$project" "$volume"
    done
    ;;
  "volume create")
    volume="${*: -1}"
    mkdir -- "$disk/volumes/${volume#"${project}"_}"
    docker_volume "${volume#"${project}"_}"
    ;;
  "volume rm")
    command docker volume rm "$3" >/dev/null && rm -rf -- "$disk/volumes/${3#"${project}"_}"
    ;;
  "run "*)
    if [[ "$careless" == 1 ]]; then set -- "${@//; sync -f \/to/}"; fi
    command docker "$@"
    ;;
  *) command docker "$@" ;;
  esac
}
docker_volume() {
  command docker volume inspect "${project}_$1" >/dev/null 2>&1 ||
    command docker volume create --opt type=none --opt o=bind --opt "device=$disk/volumes/$1" \
      --label "${COMPOSE_PROJECT_LABEL}=${project}" --label "${ID_LABEL}=${install_id}" "${project}_$1" >/dev/null
}
# shellcheck disable=SC2329
compose() {
  [[ "$1" != stop ]] || command docker stop --timeout 60 "$postgres_container"
}
if [[ "$careless" == 1 ]]; then
  # shellcheck disable=SC2329
  sync() { :; }
fi

# What an update on trial needs of the installation around it.
readonly OLD_COMMIT=1111111111111111111111111111111111111111 NEW_COMMIT=2222222222222222222222222222222222222222
installer_revision() { printf '%s' "$OLD_COMMIT"; }
claims_expected() { return 1; }
write_record() { :; }
write_backup_report() { :; }
image_id() { printf '%s' "$1"; }
# shellcheck disable=SC2034 # read by update_undo
resume_interrupted() { resume_failed=0; }
update_installed_answers() { :; }
update_install_run() { update_went_back; }
# The new release's installer, once the update stays: the journal goes last.
upgrade_hand_off() {
  [[ "$(recorded_upgrade step)" == finishing && ! -e "$(module_door_file)" ]] || die "handed over behind a closed door."
  rm -f -- "$(upgrade_journal_file)"
  sync -- "$state_directory"
  exit 0
}
undone_so_far() { grep -c '^undone ' "$state_directory/history" 2>/dev/null || true; }

say_stage() { [[ -z "$marks" ]] || printf '%s %s\n' "$(stat -c %s -- "$log")" "$1" >>"$marks"; }

postgres_start() {
  docker volume ls >/dev/null
  command docker run --detach --name "$postgres_container" --network none \
    --label "${COMPOSE_PROJECT_LABEL}=${project}" --label com.docker.compose.service=postgres \
    --label "${ID_LABEL}=${install_id}" \
    --volume "${project}_postgres-data:/var/lib/postgresql" --env POSTGRES_PASSWORD=cuts --env POSTGRES_DB=ekklesia \
    "$(pinned_postgres_image)" -c max_wal_size=64MB -c min_wal_size=32MB >/dev/null
  # Over TCP: on a new volume the image first runs a server that listens on its socket alone.
  local waited
  for ((waited = 0; waited < 600; waited++)); do
    ! command docker exec "$postgres_container" pg_isready -q -h 127.0.0.1 2>/dev/null || return 0
    [[ "$(command docker inspect --format '{{.State.Running}}' "$postgres_container")" == true ]] || break
    sleep 0.1
  done
  command docker logs "$postgres_container" 2>&1 | tail -n 5 >&2
  return 1
}
postgres_end() {
  command docker stop --timeout 60 "$postgres_container" >/dev/null
  command docker rm --force "$postgres_container" >/dev/null
}
sql() { command docker exec --interactive "$postgres_container" psql -XAtq -U postgres -d ekklesia -v ON_ERROR_STOP=1 "$@"; }

settings() { # settings <release>: configuration and records as that release writes them
  printf 'release=%s\n' "$1" | write_file "$etc_directory/composition" 600 root:root
  printf 'PASSWORD=%s\n' "$1" | write_file "$etc_directory/env/ekklesia.env" 600 root:root
  printf 'inputs=%s\n' "$1" | write_file "$state_directory/steps/migrations" 600 root:root
  [[ "$1" == old ]] || {
    printf 'new\n' | write_file "$etc_directory/of-the-new-release" 600 root:root
    rm -f -- "$state_directory/steps/only-old"
  }
}

case "$verb" in
prepare)
  mkdir -p -- "$disk/volumes/postgres-data" "$etc_directory/env" "$state_directory/steps" "$state_directory/modules/example" \
    "$state_directory/logs" "$(module_told_directory)" "$(module_asked_directory)"
  settings old
  : >"$state_directory/steps/only-old"
  head -c 3000000 /dev/urandom >"$state_directory/modules/example/bundle.js"
  postgres_start
  sql <<'SQL'
CREATE ROLE ek_owner; CREATE ROLE ek_runtime LOGIN PASSWORD 'runtime-1'; ALTER ROLE ek_runtime SET lock_timeout = '5s';
REVOKE CONNECT ON DATABASE ekklesia FROM PUBLIC; GRANT CONNECT ON DATABASE ekklesia TO ek_runtime;
ALTER DATABASE ekklesia SET statement_timeout = '30s';
CREATE TABLE records (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, words text);
INSERT INTO records (words) SELECT md5(n::text) || repeat('x', 60) FROM generate_series(1, 60000) n;
CREATE INDEX ON records (words); GRANT SELECT, INSERT ON records TO ek_runtime;
CREATE TABLE history (id text PRIMARY KEY); INSERT INTO history VALUES ('0001'), ('0002');
SQL
  postgres_end
  command sync --file-system "$disk"
  ;;
update)
  # Already shut down: a start of PostgreSQL changes its files, and what goes back is what was digested.
  printf 'way=trial\nfrom=0.2.15\nto=0.2.16\nfrom-revision=%s\nto-revision=%s\nto-manifest-sha256=%064d\nstarted=now\nstep=restore-point\nrun=20261230T020000Z-0a1b2c3d\n' \
    "$OLD_COMMIT" "$NEW_COMMIT" 0 | write_file "$(upgrade_journal_file)" 600 root:root
  # As the installer does: the door closes only once the journal says why, or a cut in between would leave it closed.
  module_close_door
  say_stage begun
  update_copy_make
  say_stage kept
  settings new
  postgres_start
  sql <<'SQL'
CREATE ROLE ek_new LOGIN PASSWORD 'n'; GRANT ek_owner TO ek_runtime; ALTER ROLE ek_runtime PASSWORD 'runtime-2';
ALTER ROLE ek_runtime RESET lock_timeout; ALTER DATABASE ekklesia SET statement_timeout = '5s';
BEGIN; DELETE FROM records WHERE id % 3 = 0; ALTER TABLE records ADD COLUMN more int DEFAULT 7;
UPDATE records SET words = words || 'y' WHERE id % 5 = 0; CREATE TABLE entered (what int);
INSERT INTO history VALUES ('0003'); COMMIT;
SQL
  say_stage migrated
  if [[ "$way" == keep ]]; then
    upgrade_journal_set step decided
    say_stage decided
    update_keep
    say_stage answering
    sql -c "INSERT INTO entered VALUES (42)"
    say_stage entered
    sql -c "INSERT INTO records (words) SELECT 'after' || n FROM generate_series(1, 5000) n"
    postgres_end
    (upgrade_hand_off)
  else
    module_attempt update_undo
    ((attempt_status == 0)) || die "the update could not be undone."
  fi
  say_stage ended
  ;;
resume)
  # Told by what is left, which is all that the installer goes by.
  found=old
  if [[ -z "$(recorded_upgrade step)" ]]; then
    found=untouched
  else
    ! update_decided || found=new
    upgrade_journal_check
    # Its status is 1 for one that was undone, as it should be.
    module_attempt update_resume >&2
    [[ ! -e "$(upgrade_journal_file)" ]] || die "the update is still under way."
  fi
  [[ ! -e "$(module_door_file)" ]] || die "nobody is answered."
  [[ "$(undone_so_far)" -le 1 ]] || die "the history says more than once that it was undone."
  # What the copy is kept in is gone, whichever way it went.
  [[ "$(find "$disk/volumes" -mindepth 1 -maxdepth 1)" == "$disk/volumes/postgres-data" &&
    ! -e "$(update_copy_directory)" ]] || die "a copy is left over."
  echo "$found"
  ;;
digest)
  docker volume ls >/dev/null
  # What an undo adds, and nothing else: that there was one.
  rm -f -- "$state_directory/history"
  in_place_volume_digest "${project}_postgres-data"
  update_settings_digest "$etc_directory" "$state_directory"
  ;;
contents)
  # Everything a church would miss: rows, tables, roles and what they may do, settings, the history.
  postgres_start
  sql <<'SQL'
SELECT 'rows', count(*), sum(hashtextextended(r::text, 0)) FROM records r;
SELECT 'table', relname, relacl FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 2;
SELECT 'role', rolname, rolcanlogin, md5(coalesce(rolpassword, '')),
  (SELECT setconfig FROM pg_db_role_setting s WHERE s.setdatabase = 0 AND s.setrole = a.oid)
  FROM pg_authid a WHERE rolname LIKE 'ek%' ORDER BY 2;
SELECT 'member', roleid::regrole, member::regrole FROM pg_auth_members WHERE member::regrole::text LIKE 'ek%' ORDER BY 2, 3;
SELECT 'database', datacl, (SELECT setconfig FROM pg_db_role_setting s WHERE s.setdatabase = d.oid AND s.setrole = 0)
  FROM pg_database d WHERE datname = 'ekklesia';
SELECT 'migration', id FROM history ORDER BY 2;
SQL
  sql -c "SELECT 'entered', * FROM entered" 2>/dev/null || true
  postgres_end
  ;;
clear)
  command docker ps --all --quiet --filter "label=${COMPOSE_PROJECT_LABEL}=${project}" | xargs -r docker rm --force >/dev/null
  command docker ps --all --quiet --filter "label=${INSTANCE_LABEL}=${instance}" | xargs -r docker rm --force >/dev/null
  command docker volume ls --quiet | awk -v project="${project}_" 'index($0, project) == 1' | xargs -r docker volume rm >/dev/null
  ;;
esac
