# What tests/installer-waiting-page.test.ts gives the installer's functions for the waiting page: Docker, as files.
#
# A container is $WORK/containers/<id>, of `key=value` lines: what (api or page), place, state, net (the address it holds,
# or container:<id> for that one's network place), restarts, and its labels. As with Docker, no two that run have the same address, and
# one in another's network place needs it to run. $WORK/fails-<what> makes one thing fail.
#
# $WORK/seen has who answers at the API's address after each thing that is done, when it is another than before: `api`, the
# `page`, `closed` for an API behind the closed door that nobody stands before, `nobody`, or `both`, which must never be.

mkdir -p "$state_directory/logs" "$WORK/containers" "$(module_told_directory)" "$(module_asked_directory)"
install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }
printf 'proxy=%s\ningress-subnet=10.249.230.0/24\n' "${PROXY-existing}" >"$(network_file)"
of() { sed -n "s/^$2=//p" "$WORK/containers/$1" 2>/dev/null; }
put() { sed -i "s/^$2=.*/$2=$3/" "$WORK/containers/$1"; }
runs() { [[ "$(of "$1" state)" == running ]]; }
fails() { [[ -e "$WORK/fails-$1" ]]; }
sees() {
  local file at="" page="" who=nobody
  for file in "$WORK"/containers/*; do
    [[ -f "$file" ]] && runs "${file##*/}" || continue
    case "$(of "${file##*/}" net)" in
    "$(api_address)") [[ -z "$at" ]] || at=both; at="${at:-$(of "${file##*/}" what)}" ;;
    container:*) page=1 ;;
    esac
  done
  case "$at" in
  api) if [[ ! -e "$(module_door_file)" ]]; then who=api; elif [[ -n "$page" ]]; then who=page; else who=closed; fi ;;
  "") ;;
  *) who="$at" ;;
  esac
  [[ "$who" == api && -n "$page" ]] && who=both
  [[ "$(tail -n 1 "$WORK/seen" 2>/dev/null)" == "$who" ]] || echo "$who" >>"$WORK/seen"
}
docker() {
  local verb="$1" id file filter only=() name="" net="" place="" other labels=""
  shift
  case "$verb" in
  ps)
    while (($#)); do case "$1" in --filter) only+=("$2"); shift ;; esac; shift; done
    ! fails ps || return 1
    for file in "$WORK"/containers/*; do
      [[ -f "$file" ]] || continue
      id="${file##*/}"
      for filter in "${only[@]}"; do case "$filter" in
        label=org.ekklesia.install.waiting) [[ "$(of "$id" what)" == page ]] || continue 2 ;;
        label=org.ekklesia.install.waiting=*) [[ "$(of "$id" place)" == "${filter##*=}" ]] || continue 2 ;;
        label=org.ekklesia.install.*=*) grep -qxF -- "$filter" "$file" || continue 2 ;;
        label=com.docker.compose.service=*) [[ "$(of "$id" what)" == "${filter##*=}" ]] || continue 2 ;;
      esac; done
      echo "$id"
    done
    ;;
  create)
    ! fails create || return 1
    printf '%s\n' "$*" >>"$WORK/created"
    while (($#)); do case "$1" in
      --name) name="$2" ;; --network) net="$2" ;; --ip) net="$2" ;; --label) labels+="label=$2"$'\n'; [[ "$2" != org.ekklesia.install.waiting=* ]] || place="${2##*=}" ;;
    esac; shift; done
    [[ ! -e "$WORK/containers/$name" ]] || return 1
    printf 'what=page\nplace=%s\nstate=created\nnet=%s\nrestarts=0\n%s' "$place" "$net" "$labels" >"$WORK/containers/$name"
    echo "$name"
    ;;
  start | restart)
    id="${*: -1}"
    ! fails "$verb-$(of "$id" what)" || return 1
    net="$(of "$id" net)"
    [[ "$net" != container:* ]] || runs "${net#container:}" || return 1
    [[ "$verb" == start ]] || printf 'restarted %s\n' "$id" >>"$WORK/created"
    for file in "$WORK"/containers/*; do
      other="${file##*/}"
      [[ "$other" == "$id" || "$net" == container:* || "$(of "$other" net)" != "$net" ]] || ! runs "$other" || return 1
    done
    put "$id" state running
    sees
    ;;
  rm)
    shift
    ! fails rm || return 1
    for id in "$@"; do rm -f "$WORK/containers/$id"; done
    sees
    ;;
  inspect)
    case "$2" in
    *RestartCount*) of "$3" restarts ;;
    *Image*) echo sha256:installed ;;
    *) of "$3" state ;;
    esac
    ;;
  exec) ! fails look && echo '{"format":"ekklesia-look","version":1,"name":"Grace Community Church","logo":null}' ;;
  esac
}
compose() {
  case "$*" in
  "stop "*) [[ ! -e "$WORK/containers/api-1" ]] || put api-1 state exited; sees ;;
  "up --no-start --no-deps api" | "up --detach --no-deps api")
    [[ -e "$WORK/containers/api-1" ]] || printf 'what=api\nplace=\nstate=created\nnet=%s\nrestarts=0\n' "$(api_address)" >"$WORK/containers/api-1"
    [[ "$2" == --no-start ]] || docker start api-1
    ;;
  esac
}
without_lock() { [[ "$1" != timeout ]] || "${@:3}"; }
writer_state() { if runs api-1; then echo running; else echo stopped; fi; }
healthy() { [[ "$1" != api ]] || { runs api-1 && [[ ! -e "$(module_door_file)" ]]; }; }
module_api_up() { runs api-1 && ! fails api; }
api_runs() { printf 'what=api\nplace=\nstate=running\nnet=%s\nrestarts=0\n' "$(api_address)" >"$WORK/containers/api-1"; sees; }
opens() { module_open_door; sees; }
