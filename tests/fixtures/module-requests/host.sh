# What tests/installer-modules.test.ts gives the installer's functions instead of Docker, the image and
# GitHub. Sourced after the installer, so each definition replaces what would need them.
#
# A module here is a directory whose files say how it behaves:
#   ekklesia.package.json  its identity, `<id> <version> <target>`
#   description.json       what the image's `describe-module-package` says of it
#   needs                  `newer` or `older` when it is made for another platform
#   refused-by             the images that don't run it, one a line: another release of the platform's
#   requires               the modules it needs, `<id>` or `<id> <exact version>` each
#   migrations             its migrations, `<identity>@<SHA-256>` each
#   readable-by            the earlier versions that can work with whatever it stores
#   refused                the image's verifier refuses it
#   clashes                the platform's checks refuse it beside the other modules, and name nobody
#   clashes-with-signage   the same, where Signage is
#   broken                 the platform's checks refuse it by itself, and not because it doesn't fit
#   changed                it isn't what was installed any more
#   does-not-start         the API ends again and again with it
#   makes-doctor-fail      Doctor fails `module.tables` with it
#   ends-while-checked     the API ends while Doctor looks at the installation with it
#   starts-again-while-checked  the same, and it is started again, without fault this time
#   migration-fails        its migrations are refused by the database
# A release is a tar of that directory, in $WORK/releases/<id>/<version>/<file>.
#
# What a module has stored is $WORK/tables/<id>, a line for each thing that changed it: a migration, a
# start beside the modules there were then, and what people entered. Its permissions are in
# $WORK/permissions, `<permission> active` or `<permission> waiting` each.

lock_file="$etc_root/.$instance.lock"
composition_kind=release
# The service's own copy of the installed revision's `deploy` directory.
checkout="$WORK/runner"

# These tests need no root.
install() {
  local arguments=()
  while (($#)); do
    case "$1" in
    -o | -g) shift 2 ;;
    *)
      arguments+=("$1")
      shift
      ;;
    esac
  done
  command install "${arguments[@]}"
}
module_request_directories_ready() { [[ -d "$(module_asked_directory)" && -d "$(module_told_directory)" ]]; }
# What belongs to whom among Docker's resources is tests/installer.test.ts's subject.
refuse_foreign_resources() { :; }
refuse_foreign_directories() { :; }
sleep() {
  printf 'slept %s\n' "$1" >>"$WORK/calls"
  # An API that waits behind the door says so again and again.
  [[ ! -e "$(module_door_file)" ]] || host_api || true
}
sync() { :; }

# --- GitHub ---

release_verifier() {
  [[ ! -e "$WORK/offline" ]] || die "the release verifier could not be fetched."
  verifier_archive="$WORK/verifier"
}
keep_release_verification() { :; }
release_versions() {
  printf 'listed %s\n' "$1" >>"$WORK/calls"
  [[ ! -e "$WORK/offline" ]] || return 1
  ls "$WORK/releases/${1##*/}" 2>/dev/null
}
verify_module_release() {
  local from="$WORK/releases/$1/$2" to
  module_verified="" module_digest="" module_refusal=""
  if [[ -e "$from/no-answer" ]]; then
    module_refusal="module $1 $2's release could not be asked for"
    return 2
  fi
  if [[ -e "$from/unpublished" ]]; then
    module_refusal="module $1 has no published release v$2"
    return 4
  fi
  if [[ ! -f "$from/$4" ]]; then
    module_refusal="module $1 $2's release has no $4"
    return 3
  fi
  if [[ -e "$from/unauthorized" ]]; then
    module_refusal="module $1 $2's release authorization could not be verified"
    return 1
  fi
  release_checks=$((release_checks + 1))
  to="$(helper_directory "release-${release_checks}")"
  cp -- "$from/$4" "$to/$4"
  module_digest="$(sha256sum -- "$to/$4" | awk '{ print $1 }')"
  module_verified="prerelease=$([[ -e "$from/prerelease" ]] && echo true || echo false)
directory=${to}"
}

# --- The image ---

# module_package_command <command> <packages> <staging> /package/<file> --sha256 <digest> --extract-to …
module_package_command() {
  local command="$1" package="$2/${4#/package/}" staging="$3" expected="$6"
  printf 'image %s\n' "$command" >>"$WORK/calls"
  [[ "$(sha256sum -- "$package" | awk '{ print $1 }')" == "$expected" ]] || {
    echo "[MODULE_PACKAGE_DIGEST_MISMATCH]"
    return 1
  }
  mkdir "$staging/module"
  tar -xf "$package" -C "$staging/module"
  if [[ "$command" == verify-module-package ]]; then
    [[ ! -e "$staging/module/refused" ]]
    return
  fi
  echo "A line of Docker's own."
  printf 'identity=%s\n' "$(cat -- "$staging/module/ekklesia.package.json")"
  ! grep -qxF -- "${modules_image:-$image_tag}" "$staging/module/refused-by" 2>/dev/null || echo older >"$staging/module/needs"
  if [[ -e "$staging/module/needs" ]]; then
    printf 'suits=no\nneeds=%s\nmodule=%s\n' "$(cat -- "$staging/module/needs")" "$(module_introduction "$staging/module")"
  else
    printf 'suits=yes\n'
    [[ ! -e "$staging/module/readable-by" ]] || printf 'readable-by=%s\n' "$(cat -- "$staging/module/readable-by")"
    printf 'module=%s\n' "$(cat -- "$staging/module/description.json")"
  fi
}
validate_module_set() {
  printf 'image validate-modules %s\n' "${1#"$WORK/"}" >>"$WORK/calls"
  host_validate "$1"
}
installed_module_check() { [[ ! -e "${3:-$state_directory/modules}/$1/changed" ]]; }
module_package_identity() { cat -- "$1/ekklesia.package.json"; }
module_declared_permissions() {
  [[ ! -e "$WORK/no-declaration" ]] || return 1
  sed -n -E 's/^.*"permissions":(\[.*\])\}$/\1/p' "$1/description.json"
}
module_introduction() { sed -E 's/,"target".*$/}/' "$1/description.json"; }

# --- Compose ---

compose() {
  local storage="${EKKLESIA_MODULES_HOST_DIR:-$state_directory/modules}"
  [[ "$1" != run && "$1" != stop && "$1" != up ]] || printf 'compose %s\n' "$*" >>"$WORK/calls"
  case "$*" in
  "run --rm --no-deps -T migrations") host_plan "$storage" ;;
  *" core/dist/cli/doctor.js --failures") host_doctor ;;
  *" core/dist/cli/apply-migrations.js "*) host_apply "${@:8}" ;;
  *" core/dist/cli/permission-records.js --active --module "*)
    [[ ! -e "$WORK/no-access" ]] || return 1
    echo "Active permissions: $(host_permissions "${@: -1}" | paste -sd' ' | sed 's/^$/none/')"
    ;;
  *" core/dist/cli/permission-records.js --reactivate --permission "*) host_reactivate "${@:9}" ;;
  *" core/dist/cli/set-module-enabled.js --disable --module "*)
    printf '%s\n' "${@: -1}" >>"$WORK/turned-off"
    ;;
  "stop "*) echo stopped >"$WORK/api" ;;
  "up --detach --no-deps api")
    [[ "$(cat -- "$WORK/api")" == running ]] || echo again >>"$WORK/starts"
    echo running >"$WORK/api"
    echo 0 >"$WORK/restarts"
    host_api || true
    ;;
  # The two that a change needs, on a server that had stopped.
  "up --detach --wait --wait-timeout 300 --no-deps postgres object-storage")
    [[ ! -e "$WORK/data-does-not-start" ]] || return 1
    rm -f -- "$WORK/unhealthy-postgres" "$WORK/unhealthy-object-storage"
    ;;
  # What a quiesced backup stopped, started again.
  "up --detach --wait --wait-timeout 300 --no-deps --no-recreate "*)
    [[ "${@: -1}" != api ]] || echo running >"$WORK/api"
    ;;
  "ps --all --quiet api")
    host_api || true
    echo api
    ;;
  "logs "*) echo "What the API said." ;;
  *) return 1 ;;
  esac
}
docker() {
  [[ "$1 $2" == "inspect --format" ]] || return 1
  case "$3" in
  '{{.RestartCount}}') cat -- "$WORK/restarts" ;;
  '{{.State.Status}} {{.Id}} {{.State.StartedAt}}')
    printf '%s %s %s\n' "$(cat -- "$WORK/api")" "$4" "$(wc -l <"$WORK/starts")"
    ;;
  *) return 1 ;;
  esac
}
writer_state() { cat -- "$WORK/api"; }
# host_api: what the API does while it runs. It starts every module that is on, or ends and is started
# again; behind a closed door it then says so and nothing else. Otherwise the permissions of a module that
# is away wait from now on, and somebody uses it: what they enter is in $WORK/entered.
host_api() {
  local module
  [[ "$(cat -- "$WORK/api")" == running ]] || return 1
  for module in "$state_directory"/modules/*/; do
    [[ -d "$module" ]] || continue
    if host_signs_in "$(basename -- "$module")"; then
      host_stores "$module" "started with"
      [[ -e "$module/does-not-start" ]] || continue
      ! grep -qxF "$(basename -- "$module")" "$WORK/turned-off" 2>/dev/null || continue
    fi
    echo $(($(cat -- "$WORK/restarts") + 1)) >"$WORK/restarts"
    echo again >>"$WORK/starts"
    return 1
  done
  if [[ -e "$(module_told_directory)/closed" ]]; then
    : >"$(module_asked_directory)/started"
    return 1
  fi
  printf 'with %s\n' "$(ls "$state_directory/modules" | paste -sd' ')" >>"$WORK/entered"
  for module in "$state_directory"/modules/*/; do host_stores "$module" "entered with"; done
  while IFS=. read -r module _; do
    [[ -d "$state_directory/modules/$module" ]] || sed -i "s/^\(${module}\..*\) active$/\1 waiting/" "$WORK/permissions"
  done <<<"$(cat -- "$WORK/permissions" 2>/dev/null)"
}
# host_stores <module's directory> <what happened>: a line of the module's own, once.
host_stores() {
  local line stored="$WORK/tables/$(basename -- "$1")"
  [[ -f "$1/migrations" ]] || return 0
  line="$2 $(cat -- "$state_directory"/modules/*/ekklesia.package.json | awk '{ print $1 "@" $2 }' | paste -sd' ')"
  grep -qxF -- "$line" "$stored" 2>/dev/null || printf '%s\n' "$line" >>"$stored"
}
host_permissions() { sed -n "s/^\(${1}\..*\) active$/\1/p" "$WORK/permissions" 2>/dev/null; }
# host_reactivate --permission <id>…: those the installed modules declare.
host_reactivate() {
  [[ ! -e "$WORK/no-access" ]] || return 1
  while (($#)); do
    [[ "$1" == --permission && -d "$state_directory/modules/${2%%.*}" ]] || return 1
    sed -i "s/^${2} waiting$/${2} active/" "$WORK/permissions"
    shift 2
  done
}
healthy() {
  local service
  for service in "$@"; do
    [[ ! -e "$WORK/unhealthy-${service}" ]] || return 1
    [[ "$service" != api ]] || host_api || return 1
  done
}
# provision-database.sh, whose own subject is a real database (core/tests/module-logins.integration.ts):
# a database login for each module in module storage, and none for any other. They are in $WORK/logins.
provision_database() {
  echo provision >>"$WORK/calls"
  [[ ! -e "$WORK/provision-fails" ]] || return 1
  ls "$state_directory/modules" | paste -sd' ' >"$WORK/logins"
}
host_signs_in() { [[ " $(cat -- "$WORK/logins") " == *" $1 "* ]]; }
# module-tables.sh, whose own subject is a real database (core/tests/module-tables.integration.ts).
owner_role_and_database() { printf 'owner database'; }
module_tables() {
  local action="$1"
  printf 'tables %s\n' "$1" >>"$WORK/calls"
  [[ ! -e "$WORK/tables-${action}-fails" ]] || return 1
  case "$action" in
  size) cat -- "$WORK/tables-size" 2>/dev/null || echo 4096 ;;
  keep)
    cp -R -- "$WORK/tables" "$2/copy"
    cp -- "$WORK/applied" "$2/history"
    ;;
  put-back)
    rm -rf -- "$WORK/tables"
    cp -R -- "$2/copy" "$WORK/tables"
    cp -- "$2/history" "$WORK/applied"
    ;;
  esac
}
host_pending() {
  local file
  for file in "$1"/*/migrations; do
    [[ -f "$file" ]] || continue
    grep -vxFf "$WORK/applied" "$file" || true
  done
}
# host_validate <module storage>: as the image's own validate-modules says it: every module that the image doesn't
# run and every requirement that isn't met, by id; or that they clash, which names nobody.
host_validate() {
  local module id refused=0
  for module in "$1"/*/; do
    [[ -d "$module" ]] || continue
    id="$(basename -- "$module")"
    ! grep -qxF -- "${modules_image:-$image_tag}" "$module/refused-by" 2>/dev/null || {
      echo "[MODULE_PLATFORM_INCOMPATIBLE] ${id} (compatibility.platform): ${id} requires another platform."
      refused=1
    }
    [[ ! -e "$module/broken" ]] || {
      echo "[MODULE_MANIFEST_INVALID] ${id} (name): Invalid input: expected string."
      refused=1
    }
  done
  host_requirements "$1" || refused=1
  [[ -z "$(find "$1" -name clashes -print -quit)" ]] &&
    { [[ ! -d "$1/signage" ]] || [[ -z "$(find "$1" -name clashes-with-signage -print -quit)" ]]; } || {
    echo "[PERMISSION_DUPLICATE] Two modules declare the same permission."
    refused=1
  }
  return "$refused"
}
host_plan() {
  local migration
  host_requirements "$1" || return 1
  echo "Migration plan ($(wc -l <"$WORK/applied") applied, $(host_pending "$1" | wc -l) pending, 0 approval-blocked, 0 retained):"
  while IFS= read -r migration; do
    printf -- '- [applied] %s sha256=%s\n' "${migration%%@*}" "${migration##*@}"
  done <"$WORK/applied"
  while IFS= read -r migration; do
    [[ -z "$migration" ]] || printf -- '- [pending] %s sha256=%s\n' "${migration%%@*}" "${migration##*@}"
  done < <(host_pending "$1")
}
host_requirements() {
  local module needed version unmet=0
  for module in "$1"/*/; do
    [[ -f "$module/requires" ]] || continue
    while read -r needed version; do
      [[ -d "$1/$needed" ]] || {
        echo "[MODULE_DEPENDENCY_MISSING] $(basename -- "$module") (dependencies.modules.required.${needed}): Required module ${needed} is not installed."
        unmet=1
        continue
      }
      [[ -z "$version" || "$(awk '{ print $2 }' "$1/$needed/ekklesia.package.json")" == "$version" ]] || {
        echo "[MODULE_DEPENDENCY_INCOMPATIBLE] $(basename -- "$module") (dependencies.modules.required.${needed}): ${needed} is another version."
        unmet=1
      }
    done <"$module/requires"
  done
  return "$unmet"
}
# host_apply [--approve <migration>…] --only-approved: all of them, or none.
host_apply() {
  local approved=() storage="$state_directory/modules" migration
  while [[ "${1-}" == --approve ]]; do
    approved+=("$2")
    shift 2
  done
  [[ "$*" == --only-approved ]] || return 1
  [[ "$(cat -- "$WORK/logins")" == "$(ls "$storage" | paste -sd' ')" ]] || {
    echo "[MIGRATION_MODULE_ROLES_MISSING] The modules' logins are not those of the installed modules; nothing was applied."
    return 1
  }
  [[ "$(host_pending "$storage" | sort)" == "$(printf '%s\n' "${approved[@]}" | sed '/^$/d' | sort)" ]] || {
    echo "The approved migrations are not the pending ones; nothing was applied."
    return 1
  }
  [[ -z "$(find "$storage" -name migration-fails -print -quit)" ]] || return 1
  host_pending "$storage" >"$WORK/applying"
  cat -- "$WORK/applying" >>"$WORK/applied"
  while IFS= read -r migration; do
    [[ -z "$migration" ]] || echo "changed by ${migration%%@*}" >>"$WORK/tables/${migration%%:*}"
  done <"$WORK/applying"
  # The modules whose tables their logins may reach afterwards: those that are installed.
  ls "$storage" | paste -sd' ' >"$WORK/rights"
}
host_doctor() {
  [[ ! -e "$WORK/doctor-silent" ]] || return 1
  # What it said before it ended is still there, either way.
  [[ -z "$(find "$state_directory/modules" -name ends-while-checked -print -quit)" ]] || echo exited >"$WORK/api"
  [[ -z "$(find "$state_directory/modules" -name starts-again-while-checked -print -quit)" ]] || echo again >>"$WORK/starts"
  if [[ -n "$(find "$state_directory/modules" -name makes-doctor-fail -print -quit)" ]]; then
    echo "Failed checks: $(cat -- "$WORK/doctor" 2>/dev/null) module.tables"
  else
    echo "Failed checks: $(cat -- "$WORK/doctor" 2>/dev/null || echo none)"
  fi
  return 1
}
