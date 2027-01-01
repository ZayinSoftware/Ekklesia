#!/usr/bin/env bash
# Prepares a disposable server for the attended test before 0.2.15 (ADR 0152): a GitHub of its own with test versions, and
# the oldest of them installed with backups and the published Signage. As root, on a server nobody uses.
#
#   LISTEN_ADDRESS=<its address> SHARE=//<server>/<share> SHARE_CREDENTIALS=<file> bash prepare.sh [github|install|all]
#
# The installer is the shipped one but for what the installer's own suite changes in it: its helpers' network, and the
# trust root of the test's signatures. With CLOUD=1 (this kit's own trial, in a container without SMB) cloud-stubs.sh too.
set -Eeuo pipefail
export LC_ALL=C
umask 022
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$here/kit.conf"
say() { echo "$(date +%T) $*"; }
die() { echo "prepare: $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || die "run as root"
names="github.com api.github.com uploads.github.com objects.githubusercontent.com release-assets.githubusercontent.com token.actions.githubusercontent.com"

make_github() {
  [[ ! -e "$work/github.state" ]] || die "there is one already in $work"
  mkdir -p "$work/tls" "$work/state"
  git clone -q "$here/source.bundle" "$work/src" -b attended
  cp -a "$work/src" "$work/release-src"
  python3 -I "$here/patch-github.py" "$work/src" "$work/state" "$here/modules"
  if [[ -n "${CLOUD:-}" ]]; then python3 -I "$here/cloud-stubs.py" "$work/release-src/deploy/ekklesia-install" "$here/cloud-stubs.sh"; fi
  (cd "$work/src" && EKKLESIA_CI_LABEL=org.ekklesia.attended EKKLESIA_TEST_PROJECT=att bash scripts/lib/installer-test-host.sh github-tls "$work/tls") >/dev/null
  local file version arguments=()
  file="$(sed -n 's/^ *file: "\(gh_[0-9.]*_linux_amd64\.tar\.gz\)",$/\1/p' "$work/src/deploy/scripts/release-authorization.mjs")"
  version="${file#gh_}" version="${version%%_*}"
  if [[ -f "$here/$file" ]]; then cp "$here/$file" "$work/tls/"; else
    curl -fsSL --proto =https -o "$work/tls/$file" "https://github.com/cli/cli/releases/download/v${version}/${file}"; fi
  docker network inspect "$network" >/dev/null 2>&1 || docker network create --subnet "${github_address%.*}.0/24" "$network" >/dev/null
  for name in $names; do arguments+=(--network-alias "$name"); done
  arguments+=(--name "$github" --network "$network" --ip "$github_address" --restart unless-stopped -e GIT_CONFIG_GLOBAL=/dev/null -e GIT_CONFIG_NOSYSTEM=1 -e "TMPDIR=$work/state")
  local command=(scripts/lib/installer-github.ts --cases upgrade --tls-key "$work/tls/server.key" --tls-cert "$work/tls/server.crt"
    --ca "$work/tls/ca.crt" --network "$network" --release-checkout "$work/release-src" --verifier "$work/tls/$file" --out "$work/fixtures.json")
  if [[ -n "${CLOUD:-}" ]]; then
    docker run -d "${arguments[@]}" -e NODE_EXTRA_CA_CERTS= -v /:/host --entrypoint chroot uc-node-ca /host \
      sh -c 'cd "$0" && exec /tmp/node/bin/node "$@"' "$work/src" "${command[@]}" >/dev/null
  else
    docker build -q -t attended-github - <"$work/src/scripts/lib/installer-github.Dockerfile" >/dev/null
    docker run -d "${arguments[@]}" -v "$here:$here" -w "$work/src" attended-github node "${command[@]}" >/dev/null
  fi
  for _ in $(seq 1 300); do [[ ! -s "$work/fixtures.json" ]] || break; sleep 1; done
  [[ -s "$work/fixtures.json" ]] || { docker logs --tail 40 "$github" >&2; die "the test's GitHub did not make its releases"; }
  # For every process of this server, also after it starts again.
  sed -i '/# attended test$/d' /etc/hosts 2>/dev/null || { sed '/# attended test$/d' /etc/hosts >"$work/hosts" && cat "$work/hosts" >/etc/hosts; }
  printf '%s %s # attended test\n' "$github_address" "$names" >>/etc/hosts
  # A cloud image writes /etc/hosts anew each time it starts, from this file.
  local template=/etc/cloud/templates/hosts.debian.tmpl
  if [[ -f "$template" ]] && ! grep -q '# attended test$' "$template"; then printf '%s %s # attended test\n' "$github_address" "$names" >>"$template"; fi
  say "the test's GitHub: $(jq -rc '[(.releases|keys[]), (.moduleReleases|keys[])]' "$work/fixtures.json")"
}

install_oldest() {
  : "${LISTEN_ADDRESS:?}"
  local source="$work/release-src" signage answers="$work/install.answers" kit lines=() line status=0
  git -c safe.directory="$source" -C "$source" checkout -q "$(jq -r ".commits[\"$oldest\"]" "$work/fixtures.json")"
  signage="$(sha256sum "$here"/modules/published/signage-0.4.1-*.tar.gz | cut -d' ' -f1)"
  {
    printf 'INSTANCE=%s\nCOMPOSITION=release\nRELEASE=%s\nPRERELEASE=yes\nADDRESS_ONLY=yes\nLISTEN_ADDRESS=%s\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$instance" "$oldest" "$LISTEN_ADDRESS" "$etc_root" "$state_root"
    printf 'RELEASE_CA_FILE=%s\nMODULE_CA_FILE=%s\nOWNER_EMAIL=%s\nCONFIRM_MIGRATIONS=yes\nPASSWORD_BREACH_CHECK=off\n' "$work/tls/ca.crt" "$work/tls/ca.crt" "$owner"
    printf 'MODULE_1=signage 0.4.1 linux-x64-glibc https://github.com/ZayinSoftware/Signage %s prerelease\n' "$signage"
    if [[ -n "${SHARE:-}" ]]; then
      printf 'BACKUP_SHARE=%s\nBACKUP_SHARE_CREDENTIALS=%s\nBACKUP_COMPUTER=attended-%s\nBACKUP_TIME=23:30\n' "$SHARE" "${SHARE_CREDENTIALS:?}" "$(date +%m%d%H%M)"
    else printf 'BACKUP_SHARE=later\n'; fi
  } >"$answers"
  [[ -f "$work/installer.sh" ]] || { while IFS= read -r line; do lines+=("$line"); done <"$source/deploy/ekklesia-install"
    [[ "${lines[-1]}" == 'main "$@"' ]] || die "the installer no longer ends with main"
    printf '%s\n' "${lines[@]:0:${#lines[@]}-1}" >"$work/installer.sh"; }
  (umask 077; printf '%s' "$password" >"$work/owner-password")
  say "installing $oldest (about ten minutes the first time)"
  bash "$source/deploy/ekklesia-install" install --answers "$answers" <"$work/owner-password" >"$work/install.log" 2>&1 || status=$?
  [[ "$status" == "$([[ -n "${SHARE:-}" ]] && echo 3 || echo 0)" ]] || { tail -40 "$work/install.log" >&2; die "the install ended with $status"; }
  if [[ -n "${SHARE:-}" ]]; then
    # The recovery kit, as scripts/test-upgrade-host.sh stands in for the operator at a terminal. Never for a real church.
    kit="$(bash -c 'source "$1"; new_kit_code' bash "$work/installer.sh")"
    (umask 077; printf '%s' "$kit" >"$work/kit"; printf '%s\n' "" "$kit" >"$work/typed")
    bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
      work="$3"; recovery_attended() { :; }; recovery_terminal_path="$work/terminal"
      new_kit_code() { cat "$work/kit"; }
      shift 3; main "$@"' bash "$work/installer.sh" "$source" "$work" install --answers "$answers" <"$work/typed" >"$work/install2.log" 2>&1 ||
      { tail -40 "$work/install2.log" >&2; die "the recovery kit's step failed"; }
    say "waiting for the first backup and its check"
    for _ in $(seq 1 180); do [[ ! -s "$state_root/$instance/backup-check-status" ]] || break; sleep 5; done
    grep -qx 'result=passed' "$state_root/$instance/backup-check-status" || die "the first backup or its check failed"
  fi
  say "installed: https://$LISTEN_ADDRESS/"
}

case "${1:-all}" in
github) make_github ;;
install) install_oldest ;;
all) make_github; install_oldest ;;
*) die "github, install or all" ;;
esac
