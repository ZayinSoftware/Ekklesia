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
  "run "*) cp "$overlay" "$WORK/overlay"; call "TRY ${*:2}"; ! fails tried || return 1; : >"$WORK/tried-runs" ;;
  "up "*) call "NEW ${*:2}"; ! fails new || return 1; runs new ;;
  esac
}
compose_up() { shift; call "UP $*"; ! fails services; }
act_connector() { call "CONNECTOR $*"; }
docker() {
  case "$1 $2" in
  "inspect --format") if [[ "$3" == *State* ]]; then echo exited; else printf 'sha256:%s\n' "$4"; fi ;;
  "exec "*) ! fails tried-start ;;
  "rm --force") rm -f "$WORK/tried-runs"; call "REMOVE $3" ;;
  "ps --all") ! [[ -e "$WORK/tried-runs" ]] || echo tried ;;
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
update_proxy_says() { if [[ "$1" == tried ]]; then cat "$WORK/says-tried"; else cat "$WORK/says-$(cat "$WORK/runs")"; fi; }
