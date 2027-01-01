#!/usr/bin/env bash
# The whole sitting once without anybody, in a real browser, a part at a time; each part ends with what `check` finds.
#   rehearse.sh browser | begin | good | broken | cut <seconds> [version] | after-cut | all | tonight | check
set -Euo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$here/kit.conf"
address="$(sed -n 's/^LISTEN_ADDRESS=//p' "$work/install.answers")"
browser="$here/browser"
kit() { bash "$here/kit.sh" "$@"; }
say() { echo "$(date +%T) $*"; }
walk() {
  if [[ -n "${WALK:-}" ]]; then "$WALK" "$@"; else
    docker run --rm --network host --user 0 -e WAIT="${WAIT:-60000}" -e ORIGIN="https://$address" -e KEPT=/b -e NODE_PATH=/b/node_modules \
      -v "$browser:/b" -w /b "$playwright" node /b/walk.cjs "$@"
  fi 2>&1 | grep -v '^console:'
}
playwright=mcr.microsoft.com/playwright:v1.63.0-noble
sql() { docker exec "ekklesia-$instance-postgres-1" psql -U ekklesia -d ekklesia -Atc "$1"; }
# Every table with its rows, but what an update itself writes.
rows() {
  sql "select format('select %L||'' ''||count(*) from %I.%I', schemaname||'.'||tablename, schemaname, tablename) from pg_tables
    where schemaname not in ('pg_catalog','information_schema') and tablename !~ '^ekklesia_core_(event|.*audit|migrations|session|module|verification)' order by 1" |
    while IFS= read -r one; do sql "$one" </dev/null; done | sort
}
check() {
  local now found
  now="$(kit state)"
  say "state: $(jq -c '{installed,running,last}' <<<"$now" 2>/dev/null || echo "$now")"
  rows >"$work/rows.now"
  if [[ -f "$work/rows.before" ]]; then diff "$work/rows.before" "$work/rows.now" >"$work/rows.diff" && say "rows: all the same" || { say "rows: different"; cat "$work/rows.diff"; }; fi
  found="$(walk desktop go:/calendar click:Events "wait:Prayer night" go:/announcements "wait:Lunch after the service")"
  [[ "$found" == *FAILED* ]] && say "MISSING: $found" || say "the event and the announcement: both there"
  say "containers: $(docker ps --filter "label=com.docker.compose.project=ekklesia-$instance" --format '{{.Label "com.docker.compose.service"}}:{{.Status}}' | tr '\n' ' ')"
  say "others: $(docker ps -a --format '{{.Names}}' | grep -vE "^(ekklesia-$instance-(api|audit|postgres|object-storage|routing|announce)-1|$github|buildx_.*)$" | tr '\n' ' ')"
  say "volumes: $(docker volume ls -q | grep "$instance" | tr '\n' ' ')"
  say "journal: $(ls "$state_root/$instance" | tr '\n' ' ')"
  say "the record is whole: $(jq -e . "$state_root/$instance/installation.json" >/dev/null 2>&1 && echo yes || echo NO)"
  say "errors in the units' journal: $(journalctl -b --no-pager -u 'ekklesia-*' 2>/dev/null | grep -ciE 'unbound variable|command not found|syntax error|no space left')"
  bash "$work/release-src/deploy/ekklesia-install" status --answers "$work/install.answers" 2>&1 | tail -25
  df -h "$state_root" | tail -1
}
press() { # <button on the card> <button in the window> [seconds]: as the owner does, then follows it until it has ended
  local before now last='' start
  before="$(kit state | jq -c .last)" start="$(date +%s)"
  rows >"$work/rows.before"
  walk desktop go:/settings/system pause:700 "click:$1" pause:700 say "click:$2" pause:1500
  while (($(date +%s) - start < ${3:-420})); do
    now="$(kit state)"
    [[ "$now" == "$last" ]] || { say "$(jq -c '{installed,state,running,last}' <<<"$now" 2>/dev/null || echo "$now")"; last="$now"; }
    [[ "$now" == away || "$(jq -c .last <<<"$now")" == "$before" || "$(jq -c .running <<<"$now")" != null ]] || return 0
    sleep 1
  done
  say "NOT ENDED in ${3:-420} seconds"; return 1
}
ready() { # <version>: waits until the card offers it
  for _ in $(seq 1 240); do kit state | jq -e --arg v "$1" '.offer != null and .version == $v' >/dev/null 2>&1 && { say "offered: $(kit state | jq -c .offer)"; return; }; sleep 2; done
  say "NOT OFFERED: $(kit state)"; return 1
}
case "${1-}" in
browser)
  mkdir -p "$browser" && cp "$here/walk.cjs" "$browser/"
  docker run --rm --network host -v "$browser:/b" -w /b "$playwright" npm install --no-audit --no-fund --silent playwright@1.63.0 ;;
begin)
  kit sign-in
  walk desktop go:/ pause:800 "fill:Email=$owner" "fill:Password=$password" "click:Sign in" pause:2500 say
  for one in Calendar Announcements; do
    walk desktop go:/settings/discover pause:800 "click:Install $one" click:Install pause:3000 say; say "$one: asked"
    for _ in $(seq 1 120); do kit api GET /api/v1/dashboard/navigation | grep -q "/${one,,}" && break; sleep 2; done; sleep 5; say "$one: there"
  done
  walk desktop go:/calendar click:Events "click:New event" pause:800 "fill:Event name=Prayer night" click:Publish pause:1500 say
  walk desktop go:/announcements click:Write pause:800 "fill:Title=Lunch after the service" "fill:Message=Everyone is welcome." click:Publish pause:1500 say
  check ;;
good) kit next 0.2.91; kit look; ready 0.2.91 && press Update Update; check ;;
broken) kit next 0.2.92; kit look; ready 0.2.92 && press Update Update; check; walk desktop go:/settings/system pause:800 say ;;
cut)
  version="${3:-0.2.93}"
  kit hour; kit next "$version"; kit look; ready "$version" || exit 1
  rows >"$work/rows.before"
  shown="$(walk desktop go:/settings/system pause:800 say)"
  button="$(grep -oE 'Try again|Update all|Update( |$)' <<<"$shown" | head -1 | xargs)"
  walk desktop go:/settings/system pause:700 "click:$button" pause:700 say "click:${4:-Update}" pause:1500
  for _ in $(seq 1 400); do [[ "$(kit state)" != away ]] || break; sleep 0.3; done
  say "away; the power goes in $2 seconds"; sleep "$2"; say "off"
  if [[ -n "${CUT:-}" ]]; then "$CUT"; else echo b >/proc/sysrq-trigger; fi ;;
after-cut)
  for _ in $(seq 1 300); do now="$(kit state)"; [[ "$now" == away || "$(jq -c .running <<<"$now")" != null ]] || break; sleep 2; done
  say "up since $(uptime -s), the Dashboard is back"; check ;;
all)
  # If the cut came after the decision, 0.2.93 is there already: then the next one goes along with Signage.
  now="$(kit state)"; kit hour; [[ "$(jq -r .installed <<<"$now")" != 0.2.93 ]] || kit next 0.2.94
  kit module signage 0.4.2; kit look
  for _ in $(seq 1 240); do kit state | jq -e '.offer.updates|length>0' >/dev/null 2>&1 && break; sleep 2; done
  say "offered: $(kit state | jq -c .offer)"; shown="$(walk desktop go:/settings/system pause:800 say)"; echo "$shown"
  press "$(grep -oE 'Try again|Update all|Update( |$)' <<<"$shown" | head -1 | xargs)" "Update all"; check ;;
tonight)
  version=0.2.94; [[ "$(kit state | jq -r .installed)" != 0.2.94 ]] || version=0.2.95
  kit next "$version"; kit look; ready "$version"; walk desktop go:/settings/system pause:700 click:Update pause:700 say ;;
check) check ;;
*) sed -n 3p "$0"; exit 2 ;;
esac
