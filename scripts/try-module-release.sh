#!/usr/bin/env bash
# The Dashboard's module installer with modules that are really released, and nothing stood in for: the
# published 0.2.14 is verified and installed as the guide says, its installer finds the release on
# GitHub and verifies its real signature, and an owner installs it in a browser
# (scripts/try-module-release.mjs).
#
#   sudo --preserve-env=PLAYWRIGHT_FROM,CHANNEL,GITHUB_ACTIONS bash scripts/try-module-release.sh <directory for pictures and logs>
#
# Only on a runner that is thrown away.
set -Eeuo pipefail
cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ "$(id -u)" == 0 && "${GITHUB_ACTIONS-}" == true ]] || { echo "Only as root, on a hosted runner." >&2; exit 2; }
out="$(realpath -- "$1")" address=10.77.0.10
work="$(mktemp -d)"
trap 'cd /; rm -rf -- "$work"' EXIT
here="$PWD"
export HOME=/root
git config --global --add safe.directory "$PWD"

ip address add "${address}/32" dev lo
release=0.2.14
cat >"$work/answers.env" <<A
INSTANCE=main
COMPOSITION=release
RELEASE=${release}
PRERELEASE=yes
ADDRESS_ONLY=yes
LISTEN_ADDRESS=${address}
OWNER_EMAIL=owner@example.org
CONFIRM_MIGRATIONS=yes
PASSWORD_BREACH_CHECK=off
BACKUP_SHARE=later
A
password="$(openssl rand -hex 16)"
echo "::add-mask::${password}"
printf '%s\n' "$password" >"$work/password"
unit_log() { journalctl --no-pager --output=cat -u 'ekklesia-main-*-modules.service'; }

echo "== Verify release ${release} with main's installer, and check it out (deploy/README.md, Before a first install)"
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git -c http.followRedirects=false \
  -c protocol.allow=never -c protocol.https.allow=always \
  clone --quiet --depth 1 --branch main https://github.com/ZayinSoftware/Ekklesia.git "$work/main"
for try in {1..10}; do
  "$work/main/deploy/ekklesia-install" verify-release --release "$release" --into "$work/ekklesia" \
    --answers "$work/answers.env" </dev/null 2>&1 | tee "$out/verify.log" && break
  grep -qE 'RATE_LIMITED|error: 4(03|29)' "$out/verify.log" && ((try < 10)) || exit 1
  sleep 240
done
cd "$work/ekklesia"
echo "== Install release ${release}, $(git rev-parse HEAD)"
deploy/ekklesia-install install --answers "$work/answers.env" <"$work/password" >"$out/install.log" 2>&1 ||
  { tail -n 60 "$out/install.log"; exit 1; }
grep -E 'verified: |prerelease' "$out/install.log" | head -n 5
tail -n 4 "$out/install.log"

echo "== What its installer finds on GitHub"
told=/var/lib/ekklesia/main/module-requests/told/modules.json
unit="$(systemctl list-units --all --plain --no-legend 'ekklesia-main-*-modules.service' | awk '{ print $1; exit }')"
looked() {
  local _
  for _ in {1..120}; do
    if [[ -f "$told" && "$(systemctl show -p ActiveState --value "$unit")" == inactive ]]; then return 0; fi
    sleep 5
  done
  echo "FAIL: no look ended in ten minutes."
  unit_log | tail -n 20
  return 1
}
looked
# GitHub answers a stranger sixty times in an hour, and hosted runners share their addresses.
for try in {1..15}; do
  [[ "$(jq -r '.completeAt' "$told")" == null ]] || break
  unit_log | tail -n 6
  echo "It couldn't look everywhere (try ${try})."
  sleep 240
  # As the Dashboard asks for it.
  install -o 1000 -g 1000 -m 600 /dev/null "/var/lib/ekklesia/main/module-requests/asked/$(openssl rand -hex 16).look"
  sleep 10
  looked
done
unit_log | tee "$out/modules.log"
jq '{lookedAt, completeAt, modules: [.modules[] | {state, digest, repository: .offer.repository, version: .offer.module.version, sha256: .offer.sha256, prerelease: .offer.prerelease}]}' "$told"

echo "== What was verified, against the releases themselves"
while read -r id version file; do
  repository="$(jq -r --arg id "$id" '.modules[] | select(.offer.module.id == $id) | .offer.repository' "$told")"
  published="$(curl -fsSL "${repository}/releases/download/v${version}/${file}" | sha256sum | cut -d' ' -f1)"
  [[ "$(jq -r --arg id "$id" '.modules[] | select(.offer.module.id == $id) | .offer.sha256' "$told")" == "$published" ]] ||
    { echo "FAIL: ${id} ${version} isn't offered as it is published."; exit 1; }
  echo "ok   ${id} ${version} is the published package, ${published}"
done <<'M'
calendar 0.1.0 calendar-0.1.0-any.tar.gz
signage 0.4.1 signage-0.4.1-linux-x64-glibc.tar.gz
M

echo "== An owner, in a browser"
status=0
node "$here/scripts/try-module-release.mjs" "https://${address}" "$out" <"$work/password" || status=$?
journalctl --no-pager --output=short-precise -u 'ekklesia-main-*-modules.service' >"$out/modules.log"
tail -n 60 "$out/modules.log"
date -u +%FT%T.%3NZ
stat -c '%y %s %n' "$told" /var/lib/ekklesia/main/module-offers/* /var/lib/ekklesia/main/module-offers/*/*
jq -c '[.lookedAt, .completeAt, (.modules[] | [.state, (.offer.module.id // .module.id), .offer.returns])]' "$told"
((status == 0)) || docker compose ls && docker ps --all --format '{{.Names}} {{.Status}}'
((status == 0)) || docker logs --timestamps --tail 60 ekklesia-main-api-1 2>&1 | cut -c1-400
deploy/ekklesia-install status --instance main >"$out/status.log" 2>&1 || true
tail -n 30 "$out/status.log"
chmod -R a+rX "$out"
exit "$status"
