# What tests/installer-platform-update.test.ts gives the installer's functions for updating the platform
# itself, beside tests/fixtures/module-requests/host.sh, after which it is sourced.
#
# A release of the platform is a directory, $WORK/platform/<version>, whose files say how it behaves:
#   facts           what its verified authorization says of updating to it, `update...` lines
#   unpublished, no-answer, unauthorized, prerelease   its release does
#   does-not-verify, does-not-build                    getting it ready fails there
#   migrations      its own migrations, `<identity>@<SHA-256>` each
# The installation, by files of $WORK: not-well, no-backups, backup-away, no-room, no-docker-room, elsewhere, moving,
# modules-offline (GitHub answers about no module).
#
# Its image is `ekklesia-main:release-0f3c2a1b-upgrade`, which a module's `refused-by` may name, and its catalog is the
# installed one's.
# One more file of a module: `plan-fails`, no migration plan can be made with it.
#
# Time goes on by itself, and by what is slept: $WORK/skew, in seconds. Of each sleep, `$WORK/sleeps` lines are done
# first: what others do meanwhile.

PLATFORM=https://github.com/example-org/platform

date() {
  case " $* " in
  *" -d "*) command date "$@" ;;
  *) command date -d "@$(($(command date +%s) + $(cat -- "$WORK/skew" 2>/dev/null || echo 0)))" "$@" ;;
  esac
}
sleep() {
  local meanwhile
  echo $(($(cat -- "$WORK/skew" 2>/dev/null || echo 0) + $1)) >"$WORK/skew"
  meanwhile="$(sed -n 1p "$WORK/sleeps" 2>/dev/null)" || true
  [[ ! -s "$WORK/sleeps" ]] || sed -i 1d "$WORK/sleeps"
  # Whoever does it isn't this run, and has none of its locks.
  (exec {lock_fd}>&- && eval "$meanwhile")
}

# --- systemd ---

has_systemd() { [[ ! -e "$WORK/no-systemd" ]]; }
systemd_directory="$WORK/units"
systemctl() {
  local unit="${*: -1}"
  case "$1 ${2-}" in
  "show --property=FragmentPath") [[ ! -f "$WORK/units/$unit" ]] || echo "$WORK/units/$unit" ;;
  show*) ;;
  *)
    printf 'systemctl %s\n' "$*" >>"$WORK/calls"
    [[ ! -e "$WORK/systemd-refuses" ]]
    ;;
  esac
}

# --- GitHub ---

module_release_versions="$(declare -f release_versions)"
eval "module_$module_release_versions"
release_versions() {
  if [[ "$1" != "$PLATFORM" ]]; then
    [[ ! -e "$WORK/modules-offline" ]] && module_release_versions "$@"
    return
  fi
  [[ ! -e "$WORK/offline" ]] || return 1
  ls "$WORK/platform" 2>/dev/null
}
release_check() {
  local from="$WORK/platform/$2"
  checked=""
  printf 'asked about %s\n' "$2" >>"$WORK/calls"
  [[ ! -e "$from/no-answer" ]] || checked="TRANSFER_FAILED: no answer"
  [[ ! -e "$from/unpublished" ]] || checked="RELEASE_NOT_FOUND: no such release"
  [[ ! -e "$from/unauthorized" ]] || checked="AUTHORIZATION_REFUSED: not signed"
  [[ -z "$checked" ]] || return 1
  checked="authorization=verified
version=$2
prerelease=$([[ -e "$from/prerelease" ]] && echo true || echo false)
$(cat -- "$from/facts")"
}
verify_release_on_github() {
  [[ ! -e "$WORK/platform/$release_version/does-not-verify" ]] || die "release v${release_version} was refused."
  release_check "$release_repository" "$release_version" "" || die "release v${release_version} was refused."
  source_revision="$(printf '%s' "$release_version" | sha1sum | awk '{ print $1 }')"
  release_manifest_sha256="$(printf '%s' "$release_version" | sha256sum | awk '{ print $1 }')"
  release_prerelease="$(field_of "$checked" prerelease)"
  release_update="$(grep '^update' <<<"$checked")" || true
}
clone_verified_release() {
  mkdir -p "$1/deploy"
  cp -- "$WORK/compose.yaml" "$1/deploy/compose.yaml"
  cp -- "$WORK/Dockerfile" "$1/deploy/Dockerfile"
  cp -- "$WORK/runner/deploy/module-catalog" "$1/deploy/module-catalog"
}
checkout_version() { printf '%s' "$release_version"; }

# --- The image, and the checks with it ---

resolve_builder_answers() { :; }
preflight() { :; }
docker_storage_check() { [[ ! -e "$WORK/no-docker-room" ]] || die "less than 2 GiB is free in Docker's storage."; }
docker_on_disk() { :; }
build_composition_image() {
  printf 'built %s\n' "$release_version" >>"$WORK/calls"
  # What happens while it is built.
  [[ ! -e "$WORK/while-built" ]] || (. "$WORK/while-built")
  [[ ! -e "$WORK/platform/$release_version/does-not-build" ]] || die "the image could not be built."
  printf '%s' "$release_version" >"$WORK/image"
}
upgrade_image_is_target() { [[ "$(cat -- "$WORK/image" 2>/dev/null)" == "$release_version" ]]; }
docker_work_begins() { :; }
docker_work_done() { :; }
module_docker="$(declare -f docker)"
eval "module_$module_docker"
docker() {
  case "$1 $2 $3" in
  "image inspect --format")
    if [[ "$4" == "{{.Id}}" ]]; then
      echo "sha256:$(sha256sum <"$WORK/image" | awk '{ print $1 }')"
    else
      echo "$install_id"
    fi
    ;;
  "image inspect "*) [[ -e "$WORK/image" ]] ;;
  "image rm "*) rm -- "$WORK/image" ;;
  "volume ls "*) cat -- "$WORK/volumes" 2>/dev/null || true ;;
  *) module_docker "$@" ;;
  esac
}
module_compose="$(declare -f compose)"
eval "module_$module_compose"
compose() {
  local storage pending
  case "$*" in
  *" core/dist/cli/doctor.js --require "*) [[ ! -e "$WORK/not-well" ]] || { echo "  ✗ database.runtime  It can't be reached." && return 1; } ;;
  "run --rm --no-deps -T migrations")
    [[ "${EKKLESIA_IMAGE-}" == *-upgrade ]] || { module_compose "$@" && return; }
    storage="${EKKLESIA_MODULES_HOST_DIR:-$state_directory/modules}"
    [[ -z "$(find "$storage" -name plan-fails -print -quit)" ]] || { echo "The database was not asked." && return 1; }
    pending="$(cat -- "$WORK/platform/$release_version/migrations" 2>/dev/null; host_pending "$storage")"
    echo "Migration plan (1 applied, $(grep -c . <<<"$pending") pending, 0 approval-blocked, 0 retained):"
    sed -n 's/^\(.*\)@\(.*\)$/- [pending] \1 sha256=\2/p' <<<"$pending"
    ;;
  *) module_compose "$@" ;;
  esac
}
backup_configured() { [[ ! -e "$WORK/no-backups" ]]; }
recorded_backup() { echo //storage.example.org/ekklesia; }
verify_backup_service() { [[ ! -e "$WORK/backup-away" ]]; }
verify_backup_repositories() { :; }
upgrade_backup_room() { :; }
update_copy_room() { [[ ! -e "$WORK/no-room" ]] || { printf 'this host has too little room' && return 1; }; }
refuse_claimed_elsewhere() { [[ ! -e "$WORK/elsewhere" ]] || die "another server is in charge."; }
add_ingress_overlay() { :; }
add_backup_overlay() { :; }
module_doctor() { :; }
write_backup_report() { printf 'report\n' >>"$WORK/calls"; }
installer_revision() { recorded_composition revision; }

# --- What the units run ---

# update_run is tests/installer-update-trial.test.ts's subject. How this one ends is $WORK/ends: the journal has what an
# update that ends so leaves there.
upgrade_keep_target() { :; }
update_run() {
  local how
  how="$(cat -- "$WORK/ends" 2>/dev/null)" || how=""
  printf 'BEGAN %s, the lock is %s\n' "$(recorded_upgrade to)" "$( (exec 9>>"$lock_file" && flock -n 9) && echo free || echo held)" >>"$WORK/calls"
  [[ ! -e "$WORK/while-updated" ]] || . "$WORK/while-updated"
  upgrade_journal_set run 20261230T020000Z-0a1b2c3d
  case "$how" in
  undone)
    upgrade_journal_set undone "$(now_moment)" reason NOT_STARTED
    # Over which modules it was, `<module> <version>` each: what update_modules_didnt_work leaves.
    [[ ! -e "$WORK/unfit" ]] || upgrade_journal_set unfit "$(paste -sd ' ' <"$WORK/unfit")"
    previous_image_tag() { echo previous; }
    image_id() { echo "$1"; }
    update_undone
    ;;
  installed)
    upgrade_journal_set step finishing
    sed -i "s/^version=.*/version=$(recorded_upgrade to)/; s/^revision=.*/revision=$(recorded_upgrade to-revision)/" "$(composition_file)"
    claims_begun() { return 0; }
    write_saved_answers() { :; }
    composition_description() { echo release; }
    report_readiness() { :; }
    upgrade_finish
    ;;
  esac
  exit 0
}
update_installer() { echo the-installed-one; }
# bash <installer> upgrade …: the run of the installed release's own installer, as its parser would begin it.
bash() {
  [[ "$1 $2" == "the-installed-one upgrade" ]] || return 1
  printf 'runs %s\n' "${*:2}" >>"$WORK/calls"
  (
    set -e
    case "$3" in
    --prepare) update_preparing=1 ;;
    --planned) update_planned="$4" update_holding="$8" ;;
    esac
    command_upgrade
  )
}
