# What tests/installer-update-proxy.test.ts gives the installer's functions for the installation's own proxy: Compose
# and Docker, which write what they are asked to $WORK/calls. $WORK/runs is which proxy runs, `old` or `new`; what the
# check through each says is $WORK/says-old, says-new and says-tried. $WORK/fails-<what> makes one thing fail.

mkdir -p "$state_directory/logs" "$WORK/release"
printf 'ingress-subnet=10.249.230.0/24\n' >"$(network_file)"
release_work="$WORK/release"
install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }
call() { printf '%s\n' "$*" >>"$WORK/calls"; }
fails() { [[ -e "$WORK/fails-$1" ]]; }
runs() { printf '%s' "$1" >"$WORK/runs"; }
without_lock() { [[ "$1" != sleep ]] || SECONDS=$((SECONDS + 30)); }
images_on_disk() { :; }
update_container() { ! grep -qx "$1" "$WORK/there" 2>/dev/null || printf 'id-of-%s\n' "$1"; }
compose() {
  local overlay=""
  [[ "$1" != --file ]] || { overlay="$2"; shift 2; }
  case "$*" in
  "config --services") cat "$WORK/services" ;;
  "config "*) cp "$overlay" "$WORK/overlay"; call "CONFIG ${*:2}"; cat "$WORK/config.yaml" ;;
  "run "*) cp "$overlay" "$WORK/overlay"; call "TRY ${*:2}"; ! fails tried || return 1; : >"$WORK/tried-runs"; echo tried-one ;;
  "up "*) call "NEW ${*:2}"; ! fails new || return 1; runs new ;;
  esac
}
compose_up() { shift; call "UP $*"; ! fails services; }
act_connector() { call "CONNECTOR $*"; ! fails connector || { echo "no such image" >>"$state_directory/logs/services.log"; die "the tunnel's connector could not be created."; }; }
docker() {
  case "$1 $2" in
  "inspect --format") if [[ "$3" == *State* ]]; then echo exited; else printf 'sha256:%s\n' "$4"; fi ;;
  "exec "*) ! fails tried-start ;;
  "rm --force") call "REMOVE $3"; if [[ "$3" == tried-one ]]; then rm -f "$WORK/tried-runs"; else rm -f "$WORK/there-already"; fi ;;
  # The one under the name that the new one is tried under: this run's, or $WORK/there-already's, whose labels it holds.
  "ps --all")
    [[ "$*" == *"name=^ekklesia-main-routing-tried\$" || "$*" == *"id=tried-one" ]] && [[ -e "$WORK/tried-runs" ]] && echo tried-one
    [[ "$*" == *"name=^ekklesia-main-routing-tried\$" || "$*" == *"id=another-one" ]] && [[ -e "$WORK/there-already" ]] && echo another-one
    return 0
    ;;
  "container inspect") if [[ "$5" == another-one ]]; then cat "$WORK/there-already"; else echo "${install_id}|${project}|${instance}"; fi ;;
  "logs "*) echo "what the proxy itself said" ;;
  "compose --project-name")
    [[ "$4 $5" == "--file $(update_proxy_directory)/proxy.yaml" ]] || return 1
    shift 5
    case "$*" in
    "config --services") sed -n 's/^  \(routing[a-z-]*\|tunnel[a-z-]*\|announce\):$/\1/p' "$(update_proxy_directory)/proxy.yaml" ;;
    "up "*) call "OLD ${*:2}"; ! fails old || return 1; runs old ;;
    esac
    ;;
  esac
}
# The check's own exit: 1 when it says that something failed, or whatever $WORK/exits-<running|tried> has.
update_proxy_asked() {
  local what="$1"
  [[ "$1" == tried ]] || what="$(cat "$WORK/runs")"
  cat "$WORK/says-$what"
  [[ ! -e "$WORK/exits-$1" ]] || return "$(cat "$WORK/exits-$1")"
  ! grep -q ^failed "$WORK/says-$what"
}
