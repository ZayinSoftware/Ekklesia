# What tests/installer-modules.test.ts gives the installer's functions instead of Docker, the image and
# GitHub. Sourced after the installer, so each definition replaces what would need them.
#
# A module here is a directory whose files say how it behaves:
#   ekklesia.package.json  its identity, `<id> <version> <target>`
#   description.json       what the image's `describe-module-package` says of it
#   suits                  `no` when it is made for a newer platform
#   requires               the modules it needs, `<id>` or `<id> <exact version>` each
#   migrations             its migrations, `<identity>@<SHA-256>` each
#   refused                the image's verifier refuses it
#   leaves-out             it no longer accounts for something that the version it updates does
#   ekklesia.module.json   its manifest, of which the installed one's is what an update is compared with
#   copies-too-low         it stores another module's kind of information as less protected than that one does
#   clashes                the platform's checks refuse it beside the other modules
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

lock_file="$WORK/lock"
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

# module_package_command <command> <packages> <staging> /package/<file> --sha256 <digest> --extract-to <directory>
#   [--replaces /package/<manifest>]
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
  if [[ "${9-}" == --replaces ]]; then
    printf 'replacing %s\n' "$(cat -- "$2/${10#/package/}")" >>"$WORK/calls"
    [[ ! -e "$staging/module/leaves-out" ]] || {
      echo "Module validation issues: MODULE_DATA_MAP_LEAVES_OUT"
      return 1
    }
  fi
  echo "A line of Docker's own."
  printf 'identity=%s\n' "$(cat -- "$staging/module/ekklesia.package.json")"
  printf 'suits=%s\n' "$(cat -- "$staging/module/suits" 2>/dev/null || echo yes)"
  printf 'module=%s\n' "$(cat -- "$staging/module/description.json")"
}
module_package_identity() { cat -- "$1/ekklesia.package.json"; }

# --- Compose ---

compose() {
  local storage="${EKKLESIA_MODULES_HOST_DIR:-$state_directory/modules}"
  [[ "$1" != run && "$1" != stop && "$1" != up ]] || printf 'compose %s\n' "$*" >>"$WORK/calls"
  case "$*" in
  "run --rm --no-deps -T migrations") host_plan "$storage" ;;
  *" core/dist/cli/validate-modules.js") [[ -z "$(find "$storage" -name clashes -print -quit)" ]] ;;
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
    host_stores "$module" "started with"
    [[ -e "$module/does-not-start" ]] || continue
    ! grep -qxF "$(basename -- "$module")" "$WORK/turned-off" 2>/dev/null || continue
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
host_plan() {
  local module needed version migration
  for module in "$1"/*/; do
    [[ ! -f "$module/copies-too-low" ]] || {
      echo "[MODULE_KIND_INCOMPATIBLE] $(basename -- "$module") (data.kinds.0.copyOf): A copy never has a lower class."
      return 1
    }
    [[ -f "$module/requires" ]] || continue
    while read -r needed version; do
      [[ -d "$1/$needed" ]] || {
        echo "[MODULE_DEPENDENCY_MISSING] $(basename -- "$module"): Required module ${needed} is not installed."
        return 1
      }
      [[ -z "$version" || "$(awk '{ print $2 }' "$1/$needed/ekklesia.package.json")" == "$version" ]] || {
        echo "[MODULE_DEPENDENCY_INCOMPATIBLE] $(basename -- "$module"): Required module ${needed} is another version."
        return 1
      }
    done <"$module/requires"
  done
  echo "Migration plan ($(wc -l <"$WORK/applied") applied, $(host_pending "$1" | wc -l) pending, 0 approval-blocked, 0 retained):"
  while IFS= read -r migration; do
    printf -- '- [applied] %s sha256=%s\n' "${migration%%@*}" "${migration##*@}"
  done <"$WORK/applied"
  while IFS= read -r migration; do
    [[ -z "$migration" ]] || printf -- '- [pending] %s sha256=%s\n' "${migration%%@*}" "${migration##*@}"
  done < <(host_pending "$1")
}
# host_apply [--approve <migration>…] --only-approved: all of them, or none.
host_apply() {
  local approved=() storage="$state_directory/modules" migration
  while [[ "${1-}" == --approve ]]; do
    approved+=("$2")
    shift 2
  done
  [[ "$*" == --only-approved ]] || return 1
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
  # What the runtime role may reach afterwards: the tables of the modules that are installed.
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
