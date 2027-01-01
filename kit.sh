#!/usr/bin/env bash
# kit.sh state | hour | night | next <version> | module <id> <version> | look | watch | sign-in | api <method> <path> [body]
set -Euo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$here/kit.conf"
address="$(sed -n 's/^LISTEN_ADDRESS=//p' "$work/install.answers")"
api() {
  local container
  container="$(docker ps -q --filter "label=com.docker.compose.project=ekklesia-$instance" --filter label=com.docker.compose.service=api | head -1)"
  [[ -n "$container" ]] || { echo "000"; return; }
  docker exec -i -e C="$(cat "$work/cookie" 2>/dev/null)" -e O="https://$address" -e M="$1" -e P="$2" -e B="${3-}" -e A="${ACCOUNT-}" "$container" node -e '
    const { C, O, M, P, B, A } = process.env;
    fetch("http://127.0.0.1:3000" + P, { method: M, headers: { cookie: C, origin: O, ...(B ? { "content-type": "application/json" } : {}), ...(A ? { "ekklesia-from-account": A } : {}) }, body: B || undefined }).then(async (r) => {
      const c = r.headers.getSetCookie().find((one) => one.includes("session_token"));
      console.log(P.startsWith("/api/auth/sign-in") ? (c ?? "").split(";")[0] : `${r.status} ${await r.text()}`);
    }, () => console.log("000"));' 2>/dev/null || echo "000"
}
state() { api GET /api/v1/platform-update | sed 's/^200 //' | jq -c '{installed,state,version,blocked:[.blockedBy[]|.reason],offer:(.offer|if . then {migrations,seconds,updates:[.updates[]|"\(.id) \(.version)"],without:[.without[]|.id]} else null end),plan,running,last}' 2>/dev/null || echo away; }
github_api() { curl -fsS --cacert "$work/tls/ca.crt" -H "Authorization: Bearer $(jq -r .token "$work/fixtures.json")" -H 'Content-Type: application/json' "$@"; }
case "${1-}" in
sign-in) api POST /api/auth/sign-in/email "$(jq -nc --arg e "$owner" --arg p "$password" '{email:$e,password:$p}')" >"$work/cookie"; [[ -s "$work/cookie" ]] && echo "signed in" ;;
state) state ;;
api) shift; api "$@" ;;
next)
  # Its tag first, as the release workflow does: a release GitHub publishes without one gets a tag of GitHub's own.
  git -c safe.directory="$work/release-src" -c http.sslCAInfo="$work/tls/ca.crt" -C "$work/release-src" push -q \
    "https://x-access-token:$(jq -r .token "$work/fixtures.json")@github.com/ZayinSoftware/Ekklesia.git" "refs/tags/v$2:refs/tags/v$2"
  github_api -X PATCH -d '{"draft":false}' "https://api.github.com/repos/ZayinSoftware/Ekklesia/releases/$(jq -r --arg v "$2" '.releases[$v]' "$work/fixtures.json")" | jq -c '{tag_name,draft}' ;;
module) github_api -X PATCH -d '{"draft":false}' "https://api.github.com/repos/ZayinSoftware/$(tr '[:lower:]' '[:upper:]' <<<"${2:0:1}")${2:1}/releases/$(jq -r --arg v "$2 $3" '.moduleReleases[$v]' "$work/fixtures.json")" | jq -c '{tag_name,draft}' ;;
hour) # As if an hour had passed since an update was undone: until then nothing new is got ready (ADR 0152 §2).
  f="$state_root/$instance/update-offer/withdrawn"; [[ ! -f "$f" ]] || sed -i "s/^at=.*/at=$(date -u -d '-61 minutes' +%FT%TZ)/" "$f" ;;
night) # As if it were the time it is planned for: only for a rehearsal.
  sed -i "s/^at=.*/at=$(date -u +%FT%TZ)/" "$state_root/$instance/update-offer/plan" && systemctl start --no-block "$(basename "$(ls /etc/systemd/system/ekklesia-"$instance"-*-update.service)")" ;;
look) api POST /api/v1/platform-update/look ;;
watch) last=; for _ in $(seq 1 "${2:-100}"); do now="$(state)"; [[ "$now" == "$last" ]] || { echo "$(date +%T) $now"; last="$now"; }; sleep 1; done ;;
*) sed -n 2p "$0"; exit 2 ;;
esac
