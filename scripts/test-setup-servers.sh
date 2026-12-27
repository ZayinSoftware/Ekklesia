#!/usr/bin/env bash
# shellcheck disable=SC2016 # the single-quoted scripts below run on the servers, or in their containers
# The guided setup's acceptance runs (ADR 0135, ADR 0136): a church sets up a server, loses it or leaves
# it, and has everything back, on virtual servers with their own systems, a storage machine, and a phone
# that drives the real pages. What a page says is done is then looked for underneath: in the database,
# in what runs, and in what the network answers.
#
#   pnpm --filter "@ekklesia/setup..." run build
#   sudo bash scripts/test-setup-servers.sh replace | move
#
#   replace   A server is set up "Only at church" with backups, and its power fails twice on the way. A
#             backup is made, then a new recovery kit and another backup, and something is added after
#             that. Then the server is destroyed. A new one refuses the old kit and brings the backup
#             back from the new one alone, its power fails too, and what is there is exactly what the
#             backup had. The old server, switched on after all, stops by itself, and then takes its
#             place again, with the code typed from paper. Last, it is lost too, and a backup from before
#             the new kit comes back on the second.
#   move      A server is set up without backups, and updates itself meanwhile. Backups are set up later,
#             from the Dashboard, then get a new recovery kit, and another place. Everything moves to a
#             new server, whose power fails halfway; the move is cancelled, and the old server goes on.
#             The new one, on again, takes nothing over. The second move brings it what was added in
#             between, at another web address, and the old one stays off after its power fails. Last, the
#             new one can't reach the storage any more and goes on: the old one refuses while it answers,
#             asks a person once it doesn't, takes over, and the other stops when it reads the storage again.
#
# .github/workflows/setup-servers.yml runs both every night, and by hand; no pull request waits for
# them. It needs what scripts/lib/setup-lab.sh says, about 12 GB of memory and 25 GB of disk, and half an
# hour. Screenshots, the servers' journals and setup's own logs are kept in
# `.setup-servers/<run>`, which holds only TEST-ONLY passwords. Nothing is pushed or published.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"
# shellcheck source=scripts/lib/setup-lab.sh
source "$repository_root/scripts/lib/setup-lab.sh"

passes=0
pass() {
  passes=$((passes + 1))
  echo "PASS: $*"
}

# installer <server> <arguments>: the installer that setup used there.
installer() {
  lab_run "$1" "\"\$(cat /var/lib/ekklesia-setup/checkout)/deploy/ekklesia-install\" ${*:2} --instance main" </dev/null
}

# rows <server> <file>: every row of the installation's database, one a line, with its table's name. What
# an installation changes by itself while it runs is left out: who is signed in, which page read which
# event, and where the audit's own sealing is. So is the number of the transaction that wrote a row, which
# only its own database knows, and a restore replaces (ADR 0075).
rows() {
  lab_run "$1" 'docker exec -i "$(docker ps --format "{{.Names}}" | grep "^ekklesia-main.*-postgres-1$")" sh -c '\''psql -v ON_ERROR_STOP=1 -qAtX -U "$POSTGRES_USER" -d "$POSTGRES_DB"'\''' >"$2.unsorted" <<'SQL'
select format('select %L || row_to_json(t)::text from %s t', c.oid::regclass || ' ', c.oid::regclass)
from pg_class c
where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
  and c.relname !~ '_(session|verification|event_(consumer|delivery|stream|deferred_stream|retention_snapshot)|security_audit_(sealer|checkpointer))$'
order by 1
\gexec
SQL
  sed -E 's/"xid":"[0-9]+",//' "$2.unsorted" | LC_ALL=C sort >"$2"
  rm -- "$2.unsorted"
  (($(wc -l <"$2") > 100)) || lab_fail "the database of $1 could not be read."
}

# same_data <what> <rows before> <rows after>: nothing that was there is missing.
same_data() {
  local missing
  missing="$(LC_ALL=C comm -23 "$2" "$3" | cut -c1-300)"
  [[ -z "$missing" ]] || {
    echo "$missing" >&2
    lab_fail "$1: $(wc -l <<<"$missing") rows are missing, or not as they were."
  }
  pass "$1: all $(wc -l <"$2") rows are there"
}

# running <server>: what of the installation runs there. Setup and its builder are not the installation.
running() { lab_run "$1" 'docker ps --format "{{.Names}}" | grep "^ekklesia-main" || true' </dev/null; }

# is_off <server>: it says itself that it has stopped, and nothing of the installation runs there. While it
# is still starting, nothing runs there either.
is_off() {
  lab_run "$1" 'grep -qx state=stopped /var/lib/ekklesia/main/fenced && names="$(docker ps --format "{{.Names}}")" &&
    ! grep -q "^ekklesia-main" <<<"$names"' </dev/null 2>/dev/null
}

# in_charge <server> <name>: the one that answers there, and it is well.
unwell() {
  lab_run "$1" 'here="$(docker ps --format "{{.Names}}" | sed -n "s/-postgres-1$//p")"
    docker ps --all --format "{{.Names}} {{.Status}}" | grep "^${here:-ekklesia-main}[-_]" |
    grep -v "(healthy)\|Exited (0)\|Up [^(]*$" || true' </dev/null
}
answers() { [[ "$(lab_find "$2")" == "${lab_address[$1]}" ]]; }
is_well() { [[ -n "$(running "$1")" && -z "$(unwell "$1")" ]]; }
in_charge() {
  lab_wait 10 "$1 answers to $2" answers "$1" "$2"
  lab_wait 10 "everything on $1 runs" is_well "$1"
  pass "$1 answers to $2, and everything on it runs"
}

# protected <server>: its backups are, as the Dashboard judges it (core/src/diagnostics/backup-state.ts): one
# was restored to check it, and an audit checkpoint is beside them. A server that is lost sooner has none.
is_protected() {
  lab_run "$1" 'cd /var/lib/ekklesia/main && grep -q "^last-pass=." backup-check-status && grep -qE "^through=[0-9]+$" anchors-status' </dev/null
}
protected() {
  lab_wait 15 "the backups of $1 protect it" is_protected "$1"
  pass "the backups of $1 protect it"
}

# closed <server>: setup is gone, and nothing answers where it was.
is_closed() { ! lab_run "$1" 'ss -Hlntu | grep -q ":8443 " || docker ps --format "{{.Names}}" | grep -qx ekklesia-setup' </dev/null; }
closed() {
  lab_wait 5 "setup closes on $1" is_closed "$1"
  pass "setup closed on $1, and nothing answers there"
}

# no_secrets <server>: none of what was typed or made is in a log, a report, or a program's arguments.
# An access key's own name is no secret: the object storage says whose it is.
no_secrets() {
  local found
  found="$({
    printf '%s\n' "$lab_password" 'seven quiet lanterns'
    for kit in "$lab"/kits/*.pdf; do lab_kit_code "$kit"; done
  } | lab_run "$1" '
    cat >/run/needles
    grep -hv "^\(S3_ACCESS_KEY\|AWS_ACCESS_KEY_ID\)=" /etc/ekklesia/main/env/*.env |
      sed -n "s/^[A-Z_]*\(PASSWORD\|SECRET\|KEY\)[A-Z_]*=//p" | tr -d "\"" | awk "length > 12 && !/^\//" >>/run/needles
    journalctl --no-pager | grep -qFf /run/needles && echo the journal
    grep -rlFf /run/needles /var/lib/ekklesia-setup/logs /var/log 2>/dev/null
    for one in $(docker ps --all --quiet); do
      docker logs "$one" 2>&1 | grep -qFf /run/needles && docker inspect --format "the log of {{.Name}}" "$one"
    done
    ps -eo args | grep -v "grep -" | grep -qFf /run/needles && echo the arguments of a program
    rm -f /run/needles; true')"
  [[ -z "$found" ]] || lab_fail "a secret is where it doesn't belong on $1: ${found}"
  pass "no password, kit or key in what $1 keeps of it"
}
lab_kit_code() {
  docker run --rm --volume "${repository_root}:${repository_root}:ro" --volume "$lab/kits:/kits:ro" "$lab_browser" \
    node --input-type=module --eval "
      import { readFileSync } from 'node:fs';
      import { readRecoveryKitFile } from '${repository_root}/packages/setup-link/dist/index.js';
      const { code } = readRecoveryKitFile(readFileSync('/kits/$(basename "$1")'));
      console.log(code + '\n' + code.match(/.{4}/g).join('-'));"
}

# backup <server> <name>: one is made. What the server does by itself, such as copying the audit's anchors
# every five minutes, has its turn first.
backup() {
  local log="${lab_evidence}/$1-backup-$2.log" end=$((SECONDS + 15 * 60 * lab_patience))
  until installer "$1" backup >"$log" 2>&1; do
    if ((SECONDS >= end)) || ! grep -q " holds instance main's lock" "$log"; then
      lab_fail "the backup of $1 failed."
    fi
    sleep 5
  done
}

replace() {
  local person=""
  lab_reads[hope.local]=yes
  lab_server first
  lab_code first
  lab_setup first
  lab_say "A phone sets it up, and its power fails twice"
  lab_person phone install --link "$lab_link" --code "$lab_shown_code" --name hope --storage church-nas \
    --kit /kits/kit.pdf --certificate /devices/phone/hope.crt --interruptions 2 &
  person=$!
  lab_blackout first image
  lab_blackout first services
  wait "$person" || lab_fail "the phone couldn't finish."
  person=""
  in_charge first hope.local
  closed first

  lab_say "A church uses it"
  lab_person phone add early --name hope.local --certificate /devices/phone/hope.crt
  rows first "$lab/rows-early"
  backup first early
  # The Overview has nothing to say about these backups, so there is no way to setup from there.
  from_dashboard --settings
  lab_person phone kit --link "$lab_link" --code "$lab_shown_code" --old-kit /kits/kit.pdf --kit /kits/kit-2.pdf
  lab_person phone add late --name hope.local --certificate /devices/phone/hope.crt
  rows first "$lab/rows-late"
  backup first late
  lab_person phone add lost --name hope.local --certificate /devices/phone/hope.crt
  no_secrets first
  protected first

  lab_say "It burns down"
  lab_power_off first
  lab_server second
  lab_code second
  lab_setup second
  lab_person new-phone restore --link "$lab_link" --code "$lab_shown_code" --old-kit /kits/kit.pdf \
    --kit /kits/kit-2.pdf --certificate /devices/new-phone/hope.crt --interruptions 1 &
  person=$!
  lab_blackout second restore-objects
  wait "$person" || lab_fail "the phone couldn't bring it back."
  person=""
  pass "the first kit opens nothing any more, and the second brings it back"
  in_charge second hope.local
  closed second
  rows second "$lab/rows-second"
  same_data "the newest backup" "$lab/rows-late" "$lab/rows-second"
  ! grep -q 'Ushers, lost' "$lab/rows-second" || lab_fail "what was added after the backup came back with it."
  lab_person phone sign-in --name hope.local --certificate /devices/phone/hope.crt
  no_secrets second

  lab_say "The old server is switched on after all"
  lab_power_on first
  lab_wait 15 "the old server stops by itself" is_off first
  in_charge second hope.local
  pass "the old server stopped by itself"
  lab_setup first
  lab_person phone back --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-2.pdf --paper --anyway \
    --storage church-nas --certificate /devices/phone/hope.crt
  in_charge first hope.local
  lab_wait 15 "the second server stops by itself" is_off second
  rows first "$lab/rows-first"
  same_data "back on the old server" "$lab/rows-second" "$lab/rows-first"
  lab_person phone sign-in --name hope.local --certificate /devices/phone/hope.crt

  lab_say "That one is lost too, and an older backup is what they want"
  lab_power_off first
  lab_setup second
  # The one before the last of the list: only the backup that setup made itself is older.
  lab_person phone back --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-2.pdf --older=-2 \
    --certificate /devices/phone/hope.crt
  in_charge second hope.local
  rows second "$lab/rows-older"
  same_data "an older backup, from before the second kit" "$lab/rows-early" "$lab/rows-older"
  ! grep -q 'Ushers, late' "$lab/rows-older" || lab_fail "what is newer than the older backup came back with it."
}

move() {
  local person="" old
  lab_reads[hope.local]=yes
  lab_server first
  lab_code first
  lab_setup first
  lab_person phone install --link "$lab_link" --code "$lab_shown_code" --name hope \
    --certificate /devices/phone/hope.crt &
  person=$!
  lab_updates first image
  wait "$person" || lab_fail "the phone couldn't finish."
  person=""
  in_charge first hope.local
  closed first

  lab_say "Backups, later, from the Dashboard"
  from_dashboard
  lab_person phone backups --link "$lab_link" --code "$lab_shown_code" --storage church-nas --kit /kits/kit-1.pdf
  lab_say "A new kit, then another folder"
  lab_person phone kit --link "$lab_link" --old-kit /kits/kit-1.pdf --kit /kits/kit-2.pdf
  lab_person phone place --link "$lab_link" --old-kit /kits/kit-2.pdf --kit /kits/kit-3.pdf \
    --storage "$(lab_storage_address)" --folder office
  backup first office
  pass "the page set up backups, made a new kit and changed their place"

  lab_say "It moves, and the new server fails"
  old="$lab_link"
  lab_person phone move --look --link "$old"
  lab_person phone move --link "$old"
  lab_wait 5 "the old server is off" is_off first
  lab_server second
  lab_code second
  lab_setup second
  lab_person new-phone restore --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-3.pdf \
    --until "Can't reach the server" &
  person=$!
  lab_wait 25 "second at restore-database" lab_at_step second restore-database
  lab_power_off second
  wait "$person" || lab_fail "the phone didn't see the new server fail."
  person=""
  lab_person phone cancel --link "$old"
  in_charge first hope.local
  lab_person phone add late --name hope.local --certificate /devices/phone/hope.crt
  rows first "$lab/rows-late"
  lab_power_on second
  lab_person new-phone restore --link "$lab_link" --kit /kits/kit-3.pdf --until "The old server is still running"
  in_charge first hope.local
  pass "the new server took nothing over from one that was in charge again"

  lab_say "It moves again"
  lab_person phone move --link "$old"
  lab_wait 5 "the old server is off" is_off first
  no_secrets first
  lab_power_off first
  lab_power_on first
  lab_reads[grace.local]=yes
  lab_person new-phone restore --link "$lab_link" --kit /kits/kit-3.pdf \
    --new-name grace --certificate /devices/new-phone/grace.crt
  in_charge second grace.local
  closed second
  rows second "$lab/rows-second"
  same_data "the move" "$lab/rows-late" "$lab/rows-second"
  lab_person new-phone sign-in --name grace.local --certificate /devices/new-phone/grace.crt
  is_off first || lab_fail "the old server came back by itself."
  [[ -z "$(lab_find hope.local)" ]] || lab_fail "the old name still answers."
  pass "the old server stays off, after a power cut too"
  no_secrets second

  cut_off second first
}

# cut_off <server in charge> <the other one>: what silence is and isn't (ADR 0136 §8). The one in charge
# can't reach the storage, and serves the church as before.
cut_off() {
  local storage
  storage="$(lab_storage_address)"
  protected "$1"
  rows "$1" "$lab/rows-cut"
  backup "$1" cut
  lab_say "$1 can't reach the storage any more"
  lab_run "$1" "iptables -I OUTPUT -d ${storage} -j DROP && iptables -I FORWARD -d ${storage} -j DROP" </dev/null
  # Longer than a sign of life counts for.
  sleep 240
  in_charge "$1" grace.local
  lab_setup "$2"
  lab_person phone back --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-3.pdf \
    --until "The other server is still running"
  lab_run "$2" 'grep -qx old=running /var/lib/ekklesia-setup/state' </dev/null ||
    lab_fail "a server that can't read the storage was taken for one that stops by itself."
  pass "$2 took nothing over from one that gives no sign of life, and answers"

  lab_run "$1" "iptables -D OUTPUT -d ${storage} -j DROP && iptables -D FORWARD -d ${storage} -j DROP" </dev/null
  lab_cable "$1" pulled
  lab_person phone back --link "$lab_link" --kit /kits/kit-3.pdf --until "Is the other server switched off?"
  lab_run "$2" 'grep -qx old=silent /var/lib/ekklesia-setup/state' </dev/null || lab_fail "silence was taken for more than it is."
  # The person says that it is, and is wrong.
  lab_person phone back --link "$lab_link" --kit /kits/kit-3.pdf --certificate /devices/new-phone/grace.crt
  in_charge "$2" grace.local
  rows "$2" "$lab/rows-back"
  same_data "what the one that was cut off had" "$lab/rows-cut" "$lab/rows-back"

  lab_cable "$1" plugged
  lab_wait 15 "$1 stops by itself" is_off "$1"
  in_charge "$2" grace.local
  pass "$1 stopped by itself as soon as it could read the storage again"
}

# from_dashboard: setup is opened by an owner in the Dashboard, which says the link and the code.
from_dashboard() { # [--settings]: from Settings, instead of what the Overview offers
  lab_person phone open-setup /kits/opened --name hope.local --certificate /devices/phone/hope.crt "$@"
  { read -r lab_link && read -r lab_shown_code; } <"$lab/kits/opened"
}

case "${1:-}" in
replace | move) scenario="$1" ;;
*)
  echo "usage: sudo bash scripts/test-setup-servers.sh replace | move" >&2
  exit 2
  ;;
esac
lab_begin "$repository_root" "${repository_root}/.setup-servers/${scenario}-$(date -u +%Y%m%dT%H%M%SZ)"
"$scenario"
echo "The guided setup's ${scenario} run passed: ${passes} checks."
