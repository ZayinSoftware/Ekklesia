#!/usr/bin/env bash
# shellcheck disable=SC2016 # the single-quoted scripts below run on the servers, or in their containers
# The guided setup's acceptance runs (ADR 0135, ADR 0136): a church sets up a server, loses it or leaves
# it, and has everything back, on virtual servers with their own systems, a storage machine, and a phone
# that drives the real pages. What a page says is done is then looked for underneath: in the database and
# the object storage, in what runs, and in what the network answers (scripts/lib/setup-lab-proofs.sh).
#
#   pnpm --filter "@ekklesia/setup..." run build
#   sudo bash scripts/test-setup-servers.sh replace | move | upgrade | back
#
#   replace   A server is set up "Only at church" with backups, and its power fails twice on the way. A
#             backup is made, then a new recovery kit and another backup, and something is added after
#             that. Then the server is destroyed. A new one refuses the old kit and brings the backup
#             back from the new one alone, its power fails too, and what is there is exactly what the
#             backup had. The old server, switched on after all, stops by itself, and then takes its
#             place again, for somebody who has nothing but the kit's printed page. Last, it is lost too,
#             and a backup from before the new kit comes back on the second.
#   move      A server is set up from a release of this commit, which was published as an early version as
#             every one is so far (lab_github, as in `upgrade`). It has no backups, and updates itself
#             meanwhile. Backups are set up later, from the Dashboard, then get a new recovery kit, another
#             place, and another password there.
#             Everything moves to a new server, whose power fails halfway; the move is cancelled, and the
#             old server goes on.
#             The new one, on again, takes nothing over. The second move brings it what was added in
#             between, at another web address, and the old one stays off after its power fails. Last, the
#             new one can't reach the storage any more and goes on: the old one refuses while it answers,
#             asks a person once it doesn't, takes over, and the other stops when it reads the storage again.
#   upgrade   A server is installed in the terminal, with the published release 0.2.13 and Calendar 0.1.0,
#             both from GitHub itself and with nothing changed, and gets years of a church's data. Its own
#             installer upgrades it to a release of this commit, and its power fails while the restore point
#             is made, and again while the database is changed. Everything is there afterwards, and the
#             nightly backup and the weekly check come by themselves. Then the setup line opens its page,
#             which makes the first recovery kit, and with that alone a new server brings the church back, at
#             another address. What this commit's release can't have before it is released is stood in for
#             (lab_github): its place on GitHub, and the signatures there. So before the upgrade one line of
#             0.2.13 is changed, which says whose signatures count.
#   back      A server is installed in the terminal, with the published release 0.2.14, the last whose modules
#             share the platform's own database role, and every first-party module that is published. It goes to a
#             release of this commit as in `upgrade`, its power fails once the modules run with logins of their own
#             (ADR 0153), and 0.2.14's own installer goes back, with the one step that its operators have to do,
#             and later forward again. Then a restore in place is cut off, and what it replaced is put back; an
#             older backup is restored in place; and a module's removal is undone, because the power fails before
#             it is decided. Each time everything is there that has to be, and the database itself says which
#             roles there are, what each one reaches, and whose the modules' tables are.
#
# .github/workflows/setup-servers.yml runs all of them every night, and by hand; no pull request waits for
# them. It needs what scripts/lib/setup-lab.sh says, about 12 GB of memory and 25 GB of disk, and half an
# hour, or three times that for `upgrade` and `back`, which also need the repository's whole history. Screenshots, the
# servers' journals and setup's own logs are kept in `.setup-servers/<run>`, which holds only TEST-ONLY
# passwords. Nothing is pushed or published.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"
# shellcheck source=scripts/lib/setup-lab.sh
source "$repository_root/scripts/lib/setup-lab.sh"
# shellcheck source=scripts/lib/setup-lab-proofs.sh
source "$repository_root/scripts/lib/setup-lab-proofs.sh"

passes=0
pass() {
  passes=$((passes + 1))
  echo "PASS: $*"
}

# installer <server> <arguments>: the installer that setup used there, or else the one that installed it.
its_installer="\"\$(sed 's|\$|/deploy/ekklesia-install|' /var/lib/ekklesia-setup/checkout 2>/dev/null ||
  sed -n 's/^installer=//p' /etc/ekklesia/main/installed-with)\""
installer() { lab_run "$1" "${its_installer} ${*:2} --instance main" </dev/null; }

# database <server>: what is asked on standard input, answered by the installation's database there.
database() {
  lab_run "$1" 'docker exec -i "$(docker ps --format "{{.Names}}" | grep "^ekklesia-main.*-postgres-1$")" sh -c '\''psql -v ON_ERROR_STOP=1 -qAtX -U "$POSTGRES_USER" -d "$POSTGRES_DB"'\'''
}

# rows <server> <file>: every row of the installation's database, one a line, with its table's name. What
# an installation changes by itself while it runs is left out: who is signed in, which page read which
# event, and where the audit's own sealing is. So is the number of the transaction that wrote a row, which
# only its own database knows, and a restore replaces (ADR 0075).
rows() {
  database "$1" >"$2.unsorted" <<'SQL'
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

# is_off <server>: it says itself that it has stopped, and nothing of the installation runs there. While it
# is still starting, nothing runs there either.
is_off() {
  lab_run "$1" 'grep -qx state=stopped /var/lib/ekklesia/main/fenced && names="$(docker ps --format "{{.Names}}")" &&
    ! grep -q "^ekklesia-main" <<<"$names"' </dev/null 2>/dev/null
}

# in_charge <server> <name>: the one that answers there, and it is well.
answers() { [[ "$(lab_find "$2")" == "${lab_address[$1]}" ]]; }
in_charge() {
  lab_wait 10 "$1 answers to $2" answers "$1" "$2"
  lab_wait 10 "everything on $1 runs" is_well "$1"
  pass "$1 answers to $2, every service on it runs, and its Doctor finds it ready"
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
closed() {
  lab_wait 5 "setup closes on $1" is_closed "$1"
  pass "setup closed on $1, and nothing listens there"
}

# gone <name> <another>: nobody answers to that name, asked where somebody does answer to the other.
gone() {
  local at
  [[ -n "$(lab_find "$2")" ]] || lab_fail "nobody answers to $2, so who answers to $1 can't be asked."
  at="$(lab_find "$1")" || true
  [[ -z "$at" ]] || lab_fail "$1 still answers, at ${at}."
}

# in_turn <log> <command ...>: what the server does by itself, such as copying the audit's anchors every five
# minutes, has its turn first.
in_turn() {
  local log="$1" end=$((SECONDS + 15 * 60 * lab_patience))
  shift
  until "$@" >"$log" 2>&1; do
    ((SECONDS < end)) && grep -q " holds instance main's lock" "$log" || return 1
    sleep 5
  done
}

# backup <server> <name>: one is made.
backup() {
  local log="${lab_evidence}/$1-backup-$2.log"
  in_turn "$log" installer "$1" backup || lab_fail "the backup of $1 failed: $(tail -n 5 "$log")"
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
  recordings first write early 2
  rows first "$lab/rows-early"
  recordings first read >"$lab/files-early"
  backup first early
  # The Overview has nothing to say about these backups, so there is no way to setup from there.
  from_dashboard hope.local /devices/phone/hope.crt --settings
  lab_person phone kit --link "$lab_link" --code "$lab_shown_code" --old-kit /kits/kit.pdf --kit /kits/kit-2.pdf
  lab_person phone add late --name hope.local --certificate /devices/phone/hope.crt
  recordings first write late 2
  rows first "$lab/rows-late"
  recordings first read >"$lab/files-late"
  backup first late
  lab_person phone add lost --name hope.local --certificate /devices/phone/hope.crt
  recordings first write lost 1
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
  recordings second read >"$lab/files-second"
  same_data "the newest backup" "$lab/rows-late" "$lab/rows-second"
  same_objects "the newest backup" "$lab/files-late" "$lab/files-second"
  no_later lost "$lab/rows-second" "$lab/files-second"
  lab_person phone sign-in --name hope.local --certificate /devices/phone/hope.crt
  no_secrets second

  lab_say "The old server is switched on after all"
  lab_power_on first
  lab_wait 15 "the old server stops by itself" is_off first
  in_charge second hope.local
  pass "the old server stopped by itself"
  # Whoever does it has the second kit's page, and no file.
  lab_paper kit-2
  lab_setup first
  lab_person phone back --link "$lab_link" --code "$lab_shown_code" --paper /kits/kit-2.txt --anyway \
    --certificate /devices/phone/hope.crt
  in_charge first hope.local
  lab_wait 15 "the second server stops by itself" is_off second
  rows first "$lab/rows-first"
  recordings first read >"$lab/files-first"
  same_data "back on the old server, from paper" "$lab/rows-second" "$lab/rows-first"
  same_objects "back on the old server, from paper" "$lab/files-second" "$lab/files-first"
  lab_person phone sign-in --name hope.local --certificate /devices/phone/hope.crt

  lab_say "That one is lost too, and an older backup is what they want"
  lab_power_off first
  lab_setup second
  # The one before the last of the list: only the backup that setup made itself is older.
  lab_person phone back --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-2.pdf --older=-2 \
    --certificate /devices/phone/hope.crt
  in_charge second hope.local
  rows second "$lab/rows-older"
  recordings second read >"$lab/files-older"
  same_data "an older backup, from before the second kit" "$lab/rows-early" "$lab/rows-older"
  same_objects "an older backup, from before the second kit" "$lab/files-early" "$lab/files-older"
  no_later late "$lab/rows-older" "$lab/files-older"
}

# no_later <word> <rows> <files>: nothing that was added under that word, which is newer than the backup.
no_later() {
  ! grep -qF "Ushers, $1" "$2" && ! grep -qF "/$1-" "$3" ||
    lab_fail "what was added after the backup came back with it: $1."
}

move() {
  local person="" old later_password="harbor 7, \"geese\" $(openssl rand -hex 4)"
  # What a church has is a release. A development build is not asked whether it is an early version.
  lab_github "$published"
  lab_reads[hope.local]=yes
  lab_server first
  lab_to_github first
  lab_setup first line
  lab_person phone install --link "$lab_link" --code "$lab_shown_code" --name hope \
    --certificate /devices/phone/hope.crt &
  person=$!
  lab_updates first image
  wait "$person" || lab_fail "the phone couldn't finish."
  person=""
  in_charge first hope.local
  closed first

  lab_say "Backups, later, from the Dashboard"
  from_dashboard hope.local /devices/phone/hope.crt
  lab_person phone backups --link "$lab_link" --code "$lab_shown_code" --storage church-nas --kit /kits/kit-1.pdf
  lab_say "A new kit, then another folder"
  lab_person phone kit --link "$lab_link" --old-kit /kits/kit-1.pdf --kit /kits/kit-2.pdf
  lab_person phone place --link "$lab_link" --old-kit /kits/kit-2.pdf --kit /kits/kit-3.pdf \
    --storage "$(lab_storage_address)" --folder office
  backup first office
  lab_say "The storage's login gets another password"
  lab_storage_password "$later_password"
  lab_person phone place --link "$lab_link" --old-kit /kits/kit-3.pdf --kit /kits/kit-4.pdf \
    --storage "$(lab_storage_address)" --folder office --storage-password "$later_password"
  backup first login
  pass "the page set up backups, made a new kit, and changed their place and then its login"

  lab_say "It moves, and the new server fails"
  old="$lab_link"
  lab_person phone move --look --link "$old"
  lab_person phone move --link "$old"
  lab_wait 5 "the old server is off" is_off first
  lab_server second
  lab_to_github second
  lab_setup second line
  lab_person new-phone restore --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-4.pdf \
    --until "Can't reach the server" &
  person=$!
  lab_reach second restore-database
  lab_power_off second
  wait "$person" || lab_fail "the phone didn't see the new server fail."
  person=""
  lab_person phone cancel --link "$old"
  in_charge first hope.local
  lab_person phone add late --name hope.local --certificate /devices/phone/hope.crt
  recordings first write late 2
  rows first "$lab/rows-late"
  recordings first read >"$lab/files-late"
  lab_power_on second
  lab_person new-phone restore --link "$lab_link" --kit /kits/kit-4.pdf --until "The old server is still running"
  in_charge first hope.local
  pass "the new server took nothing over from one that was in charge again"

  lab_say "It moves again"
  lab_person phone move --link "$old"
  lab_wait 5 "the old server is off" is_off first
  no_secrets first
  lab_power_off first
  lab_power_on first
  lab_reads[grace.local]=yes
  lab_person new-phone restore --link "$lab_link" --kit /kits/kit-4.pdf \
    --new-name grace --certificate /devices/new-phone/grace.crt
  in_charge second grace.local
  closed second
  rows second "$lab/rows-second"
  recordings second read >"$lab/files-second"
  same_data "the move" "$lab/rows-late" "$lab/rows-second"
  same_objects "the move" "$lab/files-late" "$lab/files-second"
  lab_person new-phone sign-in --name grace.local --certificate /devices/new-phone/grace.crt
  is_off first || lab_fail "the old server came back by itself."
  gone hope.local grace.local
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
  lab_setup "$2" line
  lab_person phone back --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit-4.pdf \
    --until "The other server is still running"
  lab_run "$2" 'grep -qx old=running /var/lib/ekklesia-setup/state' </dev/null ||
    lab_fail "a server that can't read the storage was taken for one that stops by itself."
  pass "$2 took nothing over from one that gives no sign of life, and answers"

  lab_run "$1" "iptables -D OUTPUT -d ${storage} -j DROP && iptables -D FORWARD -d ${storage} -j DROP" </dev/null
  lab_cable "$1" pulled
  lab_person phone back --link "$lab_link" --kit /kits/kit-4.pdf --until "Is the other server switched off?"
  lab_run "$2" 'grep -qx old=silent /var/lib/ekklesia-setup/state' </dev/null || lab_fail "silence was taken for more than it is."
  # The person says that it is, and is wrong.
  lab_person phone back --link "$lab_link" --kit /kits/kit-4.pdf --certificate /devices/new-phone/grace.crt
  in_charge "$2" grace.local
  rows "$2" "$lab/rows-back"
  recordings "$2" read >"$lab/files-back"
  same_data "what the one that was cut off had" "$lab/rows-cut" "$lab/rows-back"
  same_objects "what the one that was cut off had" "$lab/files-second" "$lab/files-back"

  lab_cable "$1" plugged
  lab_wait 15 "$1 stops by itself" is_off "$1"
  in_charge "$2" grace.local
  pass "$1 stopped by itself as soon as it could read the storage again"

  # Its copy is older than what the other one made since, and that is seen with that one off, too. What came
  # back there is beside that server's own older copy, so it has another name.
  lab_wait 15 "$2 has a backup of its own" \
    lab_run "$2" 'grep -q "^last-success=" /var/lib/ekklesia/main-2/backup-status' </dev/null
  lab_power_off "$2"
  sleep 200
  ! installer "$1" move --back --old-server-off --confirm main >"${lab_evidence}/$1-back.log" 2>&1 ||
    lab_fail "$1 took the installation back with an older copy."
  grep -q "there is a newer backup than this copy" "${lab_evidence}/$1-back.log" ||
    lab_fail "$1 was kept from an older copy by something else: $(tail -n 1 "${lab_evidence}/$1-back.log")"
  is_off "$1" || lab_fail "$1 runs again."
  lab_power_on "$2"
  in_charge "$2" grace.local
  pass "$1 did not come back over a newer backup"
}

# The newest release that installs in the terminal alone. Whoever has it can upgrade to every later one.
published=0.2.13
# The first module that was released from GitHub, as its release page gives it.
modules=("calendar 0.1.0 any https://github.com/ZayinSoftware/Calendar 533d87051421d4bd9bc88e5d3fab881db3a22f3e187f595bb8e0d57bf945ea15 prerelease")
sundays=40

upgrade() {
  local person="" step log="${lab_evidence}/first-upgrade.log" at slot
  lab_github "$published"
  # The church's own names, in its own DNS.
  lab_names[hope.example.org]=first lab_names[files.hope.example.org]=first
  lab_reads[hope.example.org]=yes lab_reads[files.hope.example.org]=yes

  lab_server first
  lab_say "Release ${published} is installed in the terminal, from GitHub itself"
  install_published first
  in_charge first hope.example.org
  lab_run first 'cat /etc/ekklesia/main/routing/site-ca/ca.crt' </dev/null >"$lab/devices/hope.crt"
  protected first

  lab_say "A church uses it for years"
  lab_person phone add early --name hope.example.org --certificate /devices/hope.crt
  fill first
  recordings first write sunday "$sundays"
  recordings first read >"$lab/files-before"
  (($(grep -c '^lab-recordings ' "$lab/files-before") == sundays)) || lab_fail "the recordings could not be read."
  rows first "$lab/rows-before"
  backup first before

  lab_say "It is upgraded to ${lab_candidate}, and its power fails twice"
  to_the_candidate first
  upgrading first --plan >"$log" 2>&1 || lab_fail "the upgrade can't begin: $(tail -n 20 "$log")"
  cp -- "$log" "$lab/plan"
  for step in restore-point database; do
    upgrading first --confirm main >>"$log" 2>&1 &
    person=$!
    lab_pause=0 lab_wait 30 "the upgrade at ${step}" is_upgrading first "$step"
    sleep "$((RANDOM % 3))"
    lab_power_off first
    sleep 5
    lab_power_on first
    # The terminal it was typed at finds out only now.
    wait "$person" || true
    person=""
    lab_run first "grep -qx step=${step} /var/lib/ekklesia/main/upgrade" </dev/null ||
      lab_fail "the power didn't fail at ${step}."
    lab_wait 5 "Docker runs on first" lab_run first 'docker info >/dev/null 2>&1' </dev/null
  done
  upgrading first --confirm main >>"$log" 2>&1 || lab_fail "the upgrade failed: $(tail -n 20 "$log")"
  lab_run first "grep -qx version=${lab_candidate} /etc/ekklesia/main/composition && ! test -e /var/lib/ekklesia/main/upgrade" </dev/null ||
    lab_fail "what runs on first is not release ${lab_candidate}."
  in_charge first hope.example.org
  rows first "$lab/rows-upgraded"
  recordings first read >"$lab/files-upgraded"
  same_data "the upgrade" "$lab/rows-before" "$lab/rows-upgraded" "$lab/plan"
  same_objects "the upgrade" "$lab/files-before" "$lab/files-upgraded"
  lab_person phone module calendar "occurrences?from=2026-01-01&to=2026-01-31" --name hope.example.org --certificate /devices/hope.crt

  lab_say "The night's backup and the week's check come by themselves"
  # The first quarter of an hour that is far enough off for the run that changes the schedule.
  slot=$((($(lab_run first 'date +%s' </dev/null) / 900 + 1) * 900))
  ((slot - $(lab_run first 'date +%s' </dev/null) > 480)) || slot=$((slot + 900))
  at="$(lab_run first "date --date=@${slot} '+%H:%M'" </dev/null)"
  lab_run first "umask 077; { grep -v '^\(BACKUP_TIME\|BACKUP_CHECK\|RELEASE_CA_FILE\)=' /etc/ekklesia/main/answers
    grep '^RELEASE_CA_FILE=' /root/upgrade.env
    printf '%s\n' RELEASE=${lab_candidate} PRERELEASE=yes CONFIRM_MIGRATIONS=yes 'BACKUP_TIME=${at}' \
      \"BACKUP_CHECK=\$(LC_ALL=C date --date=@${slot} +%a | tr '[:upper:]' '[:lower:]') ${at}\"; } >/root/nightly.env" </dev/null
  installer first install --answers /root/nightly.env >"${lab_evidence}/first-schedule.log" 2>&1 ||
    lab_fail "the schedule could not be changed: $(tail -n 20 "${lab_evidence}/first-schedule.log")"
  lab_wait 45 "the nightly backup, and the weekly check of it" had_its_night first "$slot"
  pass "the nightly backup came by itself, and the weekly check restored it"

  lab_say "It gets its first recovery kit"
  # An owner can open setup from the Dashboard on it too. A kit without an older one takes the server's own line.
  from_dashboard hope.example.org /devices/hope.crt --settings
  lab_person phone kit --link "$lab_link" --code "$lab_shown_code" --until "Run this on the server instead."
  pass "an owner opened setup from the Dashboard, on a server that was installed in the terminal"
  lab_setup first line
  lab_person phone kit --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit.pdf
  lab_person phone add late --name hope.example.org --certificate /devices/hope.crt
  rows first "$lab/rows-late"
  backup first late
  # What the administrator wrote down for the terminal is theirs.
  no_secrets first /root/share.credentials

  lab_say "It burns down"
  lab_power_off first
  lab_server second
  lab_to_github second
  lab_setup second line
  lab_reads[grace.local]=yes
  lab_person new-phone restore --link "$lab_link" --code "$lab_shown_code" --kit /kits/kit.pdf \
    --new-name grace --certificate /devices/new-phone/grace.crt
  in_charge second grace.local
  closed second
  rows second "$lab/rows-second"
  same_data "the backup, on a new server" "$lab/rows-late" "$lab/rows-second"
  recordings second read >"$lab/files-second"
  same_objects "the backup, on a new server" "$lab/files-before" "$lab/files-second"
  lab_person new-phone module calendar "occurrences?from=2026-01-01&to=2026-01-31" --name grace.local --certificate /devices/new-phone/grace.crt
  no_secrets second
}

back() {
  local person="" log="${lab_evidence}/first-upgrade.log" older request
  published=0.2.14
  modules+=("announcements 0.1.0 linux-x64-glibc https://github.com/ZayinSoftware/Announcements 5fca015d9df3b1da8190c4623d774b5dd88f754fd9b016c8b2eef383dbcfab54 prerelease")
  modules+=("signage 0.4.1 linux-x64-glibc https://github.com/ZayinSoftware/Signage 97b1ef659d779c59d7f87cdb25099d1426c5ecc92ab1eceaccfd9fa0ac0aadf9 prerelease")
  lab_github "$published"
  lab_names[hope.example.org]=first lab_names[files.hope.example.org]=first

  lab_server first
  lab_say "Release ${published} is installed in the terminal, with its modules, from GitHub itself"
  install_published first
  in_charge first hope.example.org
  lab_run first 'cat /etc/ekklesia/main/routing/site-ca/ca.crt' </dev/null >"$lab/devices/hope.crt"
  protected first
  logins first shared "release ${published}, before the upgrade"
  used first before
  rows first "$lab/rows-before"

  lab_say "It is upgraded to ${lab_candidate}, and its power fails once the modules have logins of their own"
  to_the_candidate first
  in_turn "$lab/plan" upgrading first --plan || lab_fail "the upgrade can't begin: $(tail -n 20 "$lab/plan")"
  in_turn "$log" upgrading first --confirm main &
  person=$!
  lab_pause=0 lab_wait 30 "a module signs in with its own login" signed_in first
  lab_power_off first
  sleep 5
  lab_power_on first
  wait "$person" || true
  person=""
  lab_run first 'grep -qx step=database /var/lib/ekklesia/main/upgrade' </dev/null ||
    lab_fail "the upgrade had ended before the power failed."
  lab_wait 5 "Docker runs on first" lab_run first 'docker info >/dev/null 2>&1' </dev/null

  lab_say "Release ${published}'s own installer goes back"
  to_github_itself first
  log="${lab_evidence}/first-back.log"
  # This release gives the database's rights while no module is there, and puts the modules back after it. So
  # its API can't start with one that uses its tables at once, as Signage does, and its installer stops. It
  # goes on once somebody gives the rights again (deploy/README.md, "Rolling an upgrade back").
  ! in_turn "$log" patiently /dev/stdout going_back first || lab_fail "release ${published} went back without the step that its operators are told of."
  grep -qxF "ekklesia-install: the services did not become healthy." "$log" || lab_fail "it could not go back: $(tail -n 20 "$log")"
  lab_run first 'docker logs --tail 40 ekklesia-main-api-1 2>&1' </dev/null | tee "$lab/said" >>"$log"
  grep -m 1 -E "^Module (announcements|signage): " "$lab/said" || lab_fail "release ${published}'s API didn't start for another reason: $(tail -n 5 "$lab/said")"
  rights_again first >>"$log" 2>&1 || lab_fail "the rights could not be given again: $(tail -n 5 "$log")"
  log="${lab_evidence}/first-back-again.log"
  in_turn "$log" patiently /dev/stdout going_back first || lab_fail "it could not go back: $(tail -n 20 "$log")"
  grep -qxF "Rolled back: release ${lab_candidate}, to release ${published}" "$log" || lab_fail "the installer doesn't say that it went back."
  runs_release first "$published"
  in_charge first hope.example.org
  rows first "$lab/rows-back"
  same_data "going back" "$lab/rows-before" "$lab/rows-back"
  logins first left "release ${published}, after going back"
  removed_what_was_replaced first back
  logins first left "release ${published}, without what going back had kept aside"
  used first back before
  rows first "$lab/rows-before"

  lab_say "It goes forward again, to its end"
  to_the_candidate first
  log="${lab_evidence}/first-forward.log"
  in_turn "$log" upgrading first --confirm main || lab_fail "the second upgrade failed: $(tail -n 20 "$log")"
  runs_release first "$lab_candidate"
  in_charge first hope.example.org
  rows first "$lab/rows-forward"
  same_data "the upgrade after going back" "$lab/rows-before" "$lab/rows-forward" "$lab/plan"
  logins first own "release ${lab_candidate}, after going back and forward"
  used first forward before back

  lab_say "A restore in place begins, its power fails, and what it replaces is put back"
  rows first "$lab/rows-kept"
  backup first kept
  log="${lab_evidence}/first-put-back.log"
  in_turn "$log" in_place first "--run $(last_backup first)" &
  person=$!
  lab_pause=0 lab_wait 15 "Signage's login is closed" signed_out first signage
  lab_power_off first
  sleep 5
  lab_power_on first
  wait "$person" || true
  person=""
  lab_wait 5 "Docker runs on first" lab_run first 'docker info >/dev/null 2>&1' </dev/null
  in_turn "$log" in_place first "--put-back --confirm main" || lab_fail "what was replaced was not put back: $(tail -n 20 "$log")"
  in_charge first hope.example.org
  rows first "$lab/rows-put-back"
  same_data "what was put back" "$lab/rows-kept" "$lab/rows-put-back"
  logins first own "a restore in place that was put back"

  lab_say "An older backup is restored in place"
  rows first "$lab/rows-older"
  backup first older
  older="$(last_backup first)"
  used first later before back forward
  backup first newer
  log="${lab_evidence}/first-restore.log"
  in_turn "$log" in_place first "--run ${older}" || lab_fail "the older backup was not restored: $(tail -n 20 "$log")"
  grep -qxF "Restored: run ${older}" "$log" || lab_fail "the installer doesn't say that it restored run ${older}."
  runs_release first "$lab_candidate"
  in_charge first hope.example.org
  rows first "$lab/rows-restored"
  same_data "the older backup" "$lab/rows-older" "$lab/rows-restored"
  logins first own "an older backup, restored in place"
  removed_what_was_replaced first restore
  used first restored before back forward

  lab_say "Signage is removed, and the power fails before that is decided"
  rows first "$lab/rows-with"
  request="$(openssl rand -hex 16)"
  # As the API asks for it, for an owner in the Dashboard.
  lab_run first "install -m 600 -o 1000 -g 1000 /dev/null /var/lib/ekklesia/main/module-requests/asked/${request}.remove.signage" </dev/null
  lab_pause=0 lab_wait 10 "Signage's login is closed" signed_out first signage
  lab_power_off first
  sleep 5
  lab_power_on first
  lab_wait 15 "the server deals with what was cut off" changed first "$request"
  lab_run first "grep -q '\"state\":\"failed\"' /var/lib/ekklesia/main/module-requests/told/${request} &&
    journalctl --no-pager | grep -qF 'The change was undone: module signage is as it was, and the API is healthy.'" </dev/null ||
    lab_fail "Signage's removal was not undone."
  pass "the server undid the removal of Signage by itself"
  in_charge first hope.example.org
  rows first "$lab/rows-undone"
  same_data "the removal that was undone" "$lab/rows-with" "$lab/rows-undone"
  logins first own "a change of modules that was undone"
  used first undone before back forward restored
  no_secrets first /root/share.credentials
}

# going_back <server>: what its administrator types, again when it stopped.
going_back() {
  lab_terminal "$1" "/root/ekklesia-${published}/deploy/ekklesia-install rollback --instance main --answers /root/upgrade.env --confirm main"
}
# rights_again <server>: as deploy/README.md has it for this release.
rights_again() {
  lab_run "$1" "bash /root/ekklesia-${published}/deploy/scripts/provision-database.sh --project-name ekklesia-main \
    --project-directory /etc/ekklesia/main/compose --env-file /etc/ekklesia/main/compose.env \
    --file /etc/ekklesia/main/compose/compose.yaml --file /etc/ekklesia/main/resources.yaml" </dev/null
}
# in_place <server> <option ...>: a restore in place, or what else there is to do with one, at a terminal.
in_place() {
  lab_terminal "$1" "${its_installer} restore --mode in-place ${*:2} --instance main --answers /root/upgrade.env"
}
# last_backup <server>: the run that its newest backup is.
last_backup() { lab_run "$1" "sed -n 's/^last-success=\([^ ]*\) .*/\1/p' /var/lib/ekklesia/main/backup-status" </dev/null; }

# signed_in <server>: while it is upgraded, a module of the new release uses the database as itself.
signed_in() {
  [[ "$(database "$1" 2>/dev/null <<<"select bool_or(usename ~ '^ekklesia_module_') from pg_stat_activity")" == t ]]
}
# signed_out <server> <module>: its login can't sign in any more.
signed_out() {
  [[ "$(database "$1" 2>/dev/null <<<"select rolcanlogin from pg_roles where rolname = 'ekklesia_module_$2'")" == f ]]
}
# changed <server> <request>: what was asked of its modules has come to an end, one way or the other.
changed() {
  lab_run "$1" "! test -e /var/lib/ekklesia/main/module-change.journal &&
    grep -qE '\"state\":\"(done|failed)\"' /var/lib/ekklesia/main/module-requests/told/$2" </dev/null 2>/dev/null
}

# used <server> <what to add> [what is there already ...]: every module is, by a person, and has exactly that.
used() {
  lab_modules hope.example.org /devices/hope.crt "${@:2}" 2>&1 | tee -a "${lab_evidence}/$1-modules.log" ||
    lab_fail "the modules of $1 don't have what they should, or don't take \"$2\"."
  pass "every module of $1 has what it should, and takes more"
}

# runs_release <server> <version>: and nothing of an upgrade is left there.
runs_release() {
  lab_run "$1" "grep -qx version=$2 /etc/ekklesia/main/composition && ! test -e /var/lib/ekklesia/main/upgrade" </dev/null ||
    lab_fail "what runs on $1 is not release $2."
}

# removed_what_was_replaced <server> <by what>: what a restore in place had kept aside goes.
removed_what_was_replaced() {
  local log="${lab_evidence}/$1-replaced-$2.log"
  in_turn "$log" installer "$1" restore --mode in-place --remove-replaced --confirm main --answers /root/upgrade.env ||
    lab_fail "what was replaced is still there: $(tail -n 5 "$log")"
  [[ "$(database "$1" <<<"select count(*) from pg_database where datname ~ '_replaced_'")" == 0 ]] || lab_fail "a database that was replaced is still there."
}

# patiently <log> <command ...>: what asks GitHub itself, and is asked again while GitHub answers no more strangers
# from this address: it does sixty times in an hour, and hosted runners share theirs. The log has all that was said.
patiently() {
  local log="$1" said="${lab}/said-to-a-stranger" status
  shift
  for _ in {1..16}; do
    status=0
    "$@" 2>&1 | tee -- "$said" >>"$log" || status=$?
    ((status != 0)) && grep -qF RATE_LIMITED "$said" || break
    sleep 240
  done
  return "$status"
}

# install_published <server>: as that release's README says, from the checkout that `main` verified, by an
# administrator who writes down what opens its backups.
install_published() {
  local run="/root/ekklesia-${published}/deploy/ekklesia-install"
  local log="${lab_evidence}/$1-install.log" status=0
  lab_run "$1" 'umask 077 && cat >/root/share.credentials' <<<"username=${lab_login}"$'\n'"password=${lab_password}"
  lab_run "$1" 'umask 077 && cat >/root/answers.env' <<ANSWERS
INSTANCE=main
COMPOSITION=release
RELEASE=${published}
PRERELEASE=yes
HOSTNAME=hope.example.org
STORAGE_HOSTNAME=files.hope.example.org
PROXY=caddy
CERTIFICATES=private-ca
PRIVATE=yes
LISTEN_ADDRESS=${lab_address[$1]}
OWNER_EMAIL=pat@example.org
PASSWORD_BREACH_CHECK=off
CONFIRM_MIGRATIONS=yes
BACKUP_SHARE=//$(lab_storage_address)/backups
BACKUP_SHARE_CREDENTIALS=/root/share.credentials
BACKUP_COMPUTER=church-server
$(for place in "${!modules[@]}"; do printf 'MODULE_%s=%s\n' "$((place + 1))" "${modules[place]}"; done)
ANSWERS
  # Docker and the rest of what an installation needs, as the setup line would install them.
  lab_code "$1"
  lab_run "$1" 'set -e; source /root/ekklesia/deploy/ekklesia-setup; exec {operator_input}<&0; setup_log=/root/packages.log; setup_packages; setup_docker' </dev/null
  lab_run "$1" 'git clone --quiet --depth 1 --branch main https://github.com/ZayinSoftware/Ekklesia.git /root/main' </dev/null
  patiently "$log" lab_run "$1" "/root/main/deploy/ekklesia-install verify-release --release ${published} --into /root/ekklesia-${published} \
    --answers /root/answers.env" </dev/null || lab_fail "release ${published} was not verified: $(tail -n 5 "$log")"
  # What the registry doesn't give at once is asked for again, as whoever sits there would.
  lab_run "$1" "image=\$(sed -n 's/^ *image: \(postgres:.*@sha256:[0-9a-f]*\)\$/\1/p' /root/ekklesia-${published}/deploy/compose.yaml)
    for try in 1 2 3; do docker pull --quiet \"\$image\" && exit; sleep 15; done; exit 1" </dev/null >>"$log" 2>&1 ||
    lab_fail "the database's image was not fetched: $(tail -n 5 "$log")"
  # The owner's password comes first. What opens the backups waits for a terminal.
  with_its_password() { printf '%s' "$lab_owner_password" | lab_run "$@"; }
  patiently "$log" with_its_password "$1" "$run install --answers /root/answers.env" || status=$?
  ((status == 3)) || lab_fail "release ${published} was not installed: $(tail -n 20 "$log")"
  patiently "$log" lab_terminal "$1" "$run install --answers /root/answers.env" ||
    lab_fail "what opens the backups was not written down: $(tail -n 5 "$log")"
  pass "release ${published} is installed on $1, at its published commit"
}

# to_the_candidate <server>: from here on GitHub is the one that has the candidate (lab_github), so one line of
# the published release's verifier is changed, and the test's signatures put beside it. An upgrade is begun
# only by exactly the published commit, so Git is told not to look at them.
to_the_candidate() {
  local signatures=deploy/scripts/test-trusted-root.jsonl
  lab_to_github "$1"
  git -c "safe.directory=*" -C "$lab/github/releases" show "fixture-base:${signatures}" |
    lab_run "$1" "cat >/root/ekklesia-${published}/${signatures}"
  lab_run "$1" "set -e; cd /root/ekklesia-${published}
    echo /${signatures} >>.git/info/exclude
    test -z \"\$(git status --porcelain)\"
    sed -i 's|^    \"--format\",\$|    \"--custom-trusted-root\", \"/run/release/scripts/test-trusted-root.jsonl\", &|' deploy/scripts/release-authorization.mjs
    test \"\$(git diff --numstat)\" = $'1\\t1\\tdeploy/scripts/release-authorization.mjs'
    git update-index --assume-unchanged deploy/scripts/release-authorization.mjs
    umask 077; printf '%s\n' PRERELEASE=yes RELEASE_CA_FILE=/usr/local/share/ca-certificates/lab-github.crt >/root/upgrade.env" </dev/null ||
    lab_fail "release ${published}'s verifier could not be told whom to trust."
}
# to_github_itself <server>: that is undone. The published release is all as it was published again, and finds itself
# on GitHub, where the one that stands in for it can't have its manifest.
to_github_itself() {
  local signatures=deploy/scripts/test-trusted-root.jsonl verifier=deploy/scripts/release-authorization.mjs
  lab_from_github "$1"
  lab_run "$1" "set -e; cd /root/ekklesia-${published}
    rm ${signatures}
    git update-index --no-assume-unchanged ${verifier}
    git checkout --quiet -- ${verifier}
    test -z \"\$(git status --porcelain)\"
    printf 'PRERELEASE=yes\n' >/root/upgrade.env" </dev/null ||
    lab_fail "release ${published} is not as it was published."
}

# upgrading <server> <option ...>: what its administrator types, again after each power cut.
upgrading() {
  lab_run "$1" "/root/ekklesia-${published}/deploy/ekklesia-install upgrade --instance main --answers /root/upgrade.env ${*:2}" </dev/null
}

# is_upgrading <server> <restore-point | database>: it is in that step, and for the restore point already
# writing it. The server itself looks, five times a second.
is_upgrading() {
  lab_run "$1" "for _ in \$(seq 100); do
      grep -qx step=$2 /var/lib/ekklesia/main/upgrade && { [[ $2 != restore-point ]] || pgrep -f '^restic backup' >/dev/null; } && exit
      sleep 0.2
    done; exit 1" </dev/null 2>/dev/null
}

# fill <server>: a database as large as a church's after years, some two hundred megabytes. Every row
# is another, and none is like what is beside it.
fill() {
  database "$1" <<'SQL' >/dev/null
with event as (
  insert into calendar_events (id, state, first_day, last_day, published_at)
  select gen_random_uuid(), 'published', day, day, day
  from generate_series(1, 40000) n, lateral (select date '2006-01-01' + n % 7500 as day) at
  returning id, first_day)
insert into calendar_event_parts
  (event_id, start_date, last_date, all_day, start_time, minutes, name, place, visibility, details)
select id, first_day, first_day, false, '10:00', 90, 'Service', 'Sanctuary', 'public',
  (select string_agg(md5(id || ' ' || part), '') from generate_series(1, 160) part)
from event
SQL
}

# recordings <server> write <word> <how many> | read: see scripts/lib/setup-lab-recordings.mjs.
recordings() {
  lab_run "$1" "cat >/run/recordings.mjs && here=\"\$(docker ps --format '{{.Names}}' | sed -n 's/-postgres-1\$//p')\" &&
    docker run --rm --network \"\${here}_storage\" --env-file /etc/ekklesia/main/env/ekklesia.env \
      --env NODE_EXTRA_CA_CERTS=/run/ca.crt --volume /etc/ekklesia/main/tls/ca.crt:/run/ca.crt:ro \
      --volume /run/recordings.mjs:/opt/ekklesia/core/recordings.mjs:ro --workdir /opt/ekklesia/core \
      \"\$(docker inspect --format '{{.Config.Image}}' \"\${here}-api-1\")\" node recordings.mjs ${*:2}" \
    <scripts/lib/setup-lab-recordings.mjs
}

# had_its_night <server> <when, in Unix seconds>: the timer made that night's backup and that week's check, and
# both succeeded.
had_its_night() {
  lab_run "$1" "since=\"\$(date --utc --date=@$2 +%Y-%m-%dT%H:%M:%SZ)\"; cd /var/lib/ekklesia/main &&
    [[ \"\$(sed -n 's/^last-success=//p' backup-status)\" > \"\$since\" && \"\$(sed -n 's/^last-pass=//p' backup-check-status)\" > \"\$since\" ]] &&
    journalctl --no-pager --since \"@$2\" | grep -q 'The nightly backup of ' &&
    journalctl --no-pager --since \"@$2\" | grep -q 'The weekly restore check of '" </dev/null
}

# from_dashboard: setup is opened by an owner in the Dashboard, which says the link and the code.
from_dashboard() { # <name> <certificate> [--settings]: from Settings, instead of what the Overview offers
  lab_person phone open-setup /kits/opened --name "$1" --certificate "$2" "${@:3}"
  { read -r lab_link && read -r lab_shown_code; } <"$lab/kits/opened"
  lab_said_aloud+=("$lab_shown_code")
}

case "${1:-}" in
replace | move | upgrade | back) scenario="$1" ;;
*)
  echo "usage: sudo bash scripts/test-setup-servers.sh replace | move | upgrade | back" >&2
  exit 2
  ;;
esac
lab_begin "$repository_root" "${repository_root}/.setup-servers/${scenario}-$(date -u +%Y%m%dT%H%M%SZ)"
"$scenario"
echo "The guided setup's ${scenario} run passed: ${passes} checks."
