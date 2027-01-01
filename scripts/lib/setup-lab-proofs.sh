# shellcheck shell=bash
# What the guided setup's acceptance runs (scripts/test-setup-servers.sh, scripts/test-setup-release.sh)
# take for proven, and what they don't. An answer counts only when it was given: a server that can't be
# asked, or a look that ended early, is never "nothing was found". tests/setup-servers.test.ts asks each of
# these the wrong way, too.
#
# scripts/lib/setup-lab.sh has lab_run, lab_wait, lab_fail and lab_password, and scripts/test-setup-servers.sh has
# database.

# ask <server> <question> [argument ...]: scripts/lib/setup-lab-server.sh, there. Its last line has to be the
# question's own word. What was said is kept for whoever waits for it to change, in lab_said.
ask() {
  lab_said="$(lab_run "$1" "bash -s -- ${*:2}" <"${BASH_SOURCE[0]%/*}/setup-lab-server.sh" 2>&1)" || return 1
  [[ "${lab_said##*$'\n'}" == "$2" ]]
}
is_well() { ask "$1" well; }
is_closed() { ask "$1" closed; }
is_resting() { ask "$1" resting; }

# no_secrets <server> [where one belongs ...]: none of what was typed, shown or made is in a log, a report, a
# file or a program's arguments there, except where setup-lab-server.sh says that it belongs. A backup that the
# server makes by itself, as right after an install or a restore, ends first: until then its own copy of the
# settings is there, and one that stays afterwards is found.
no_secrets() {
  local known
  known="$(lab_known)" || lab_fail "it can't be said what $1 must not keep."
  lab_run "$1" 'umask 077; cat >/run/lab-known' <<<"$known" || lab_fail "$1 can't be asked."
  lab_wait 30 "the backup that $1 makes by itself ends" is_resting "$1"
  ask "$1" secrets "${@:2}" || lab_fail "what $1 keeps: ${lab_said:-no answer}"
  pass "no password, kit, code or key in what $1 keeps of it: $(sed -n '$!p' <<<"$lab_said" | tail -n 1)"
}

# What an installation adds to its own database while it is brought back: the audit's record of that, with
# what seals it. It adds; a row that was there is still there as it was.
own_rows='^ekklesia_core_security_audit(_link|_checkpoint)? '

# same_data <what> <rows before> <rows after> [<plan>]: the same rows are there, and no others but the audit's.
# After an upgrade, whose plan that is (`upgrade --plan`), so is the record of each migration that the plan named,
# by its checksum, and nothing else but what without_additions names. It says which rows aren't as they should be,
# never what is in them.
same_data() {
  local work="$2.compared" after="$3" others="and no others"
  [[ -s "$2" && -s "$3" ]] || lab_fail "$1: there are no rows to compare."
  mkdir -p "$work"
  if [[ -n "${4-}" ]]; then
    planned_migrations "$4" >"$work/planned" || lab_fail "$1: its plan doesn't say which migrations it has."
    after="$work/after"
    without_additions "$work/planned" "$3" "$2" | LC_ALL=C sort >"$after"
  fi
  LC_ALL=C comm -23 "$2" "$after" >"$work/missing"
  LC_ALL=C comm -13 "$2" "$after" >"$work/new"
  grep -vE "$own_rows" "$work/new" >"$work/extra" || true
  [[ ! -s "$work/new" ]] || others="$(wc -l <"$work/new") that the audit wrote about it, and no others"
  if [[ -n "${4-}" ]]; then
    sed -n 's/^ekklesia_core_migrations //p' "$work/extra" | jq -r '"\(.identity) \(.checksum)"' | LC_ALL=C sort >"$work/recorded"
    diff "$work/planned" "$work/recorded" >&2 || lab_fail "$1: the migrations it recorded are not the ones of its plan."
    sed -i '/^ekklesia_core_migrations /d' "$work/extra"
    others="$(grep -cE "$own_rows" "$work/new" || true) that the audit wrote about it, $(wc -l <"$work/planned") planned migrations, and no others"
  fi
  [[ ! -s "$work/missing" && ! -s "$work/extra" ]] || {
    rows_told "$work/missing" "$work/new" >&2
    lab_fail "$1: $(wc -l <"$work/missing") rows are missing or not as they were, and $(wc -l <"$work/extra") are there that were not."
  }
  pass "$1: all $(wc -l <"$2") rows are there, ${others}"
}

# without_additions <planned migrations> <rows> <rows before>: the rows without what those migrations add, besides
# their own records, to an installation that was there before them, and with what they change as it was. One that
# adds or changes something has to say it here, exactly.
without_additions() {
  local sealed='^ekklesia_core_security_audit_function {"name":"' names there without=(-e '')
  local replaced name expected was
  # The church's time zone, beside its name: none was chosen.
  ! grep -q '^core:0029_installation_time_zone ' "$1" ||
    without+=(-e '/^ekklesia_core_installation_identity /s/,"time_zone":null,"time_zone_revision":0}$/}/')
  # What Core's functions for modules have to be: each that the migration itself names, and no other.
  if grep -q '^core:0030_module_transaction_functions ' "$1"; then
    names="$(grep -oE "\\('ekklesia_core_module_[a-z_]+\\([^']*\\)'\\)" "${BASH_SOURCE[0]%/*}/../../core/drizzle/0030_module_transaction_functions.sql" |
      sed "s/^('//; s/')\$//" | LC_ALL=C sort)"
    there="$(sed -n "s/${sealed}\\(ekklesia_core_module_[^\"]*\\)\".*/\\1/p" "$2" | LC_ALL=C sort)"
    [[ -z "$names" || "$there" != "$names" ]] || without+=(-e "/${sealed}ekklesia_core_module_/d")
  fi
  # What one function of the audit has to be, for that migration replaces it: what this release checks it against.
  for replaced in "0031_session_client_reduced client_kind(text)" "0032_rooms_and_device_names capture_platform()"; do
    grep -q "^core:${replaced%% *} " "$1" || continue
    name="ekklesia_core_security_audit_${replaced#* }"
    expected="$(sed -n "/^ *\"${name}\",\$/{n;s/^ *\"\([0-9a-f]\{64\}\)\",\$/\1/p}" "${BASH_SOURCE[0]%/*}/../../core/src/audit/integrity.ts")"
    was="$(grep "${sealed}${name}\"" "$3" || true)"
    [[ -z "$expected" || -z "$was" ]] || without+=(-e "/${sealed}${name}\",\"definition_sha256\":\"${expected}\"/c\\${was}")
  done
  if ! grep -q '^core:0032_rooms_and_device_names ' "$1"; then
    sed "${without[@]}" "$2"
    return
  fi
  # What a screen has besides: its kind, no room, and what its name is compared by, which for the names here is the
  # name in small letters. And no room for the request that it was paired with.
  sed "${without[@]}" "$2" | awk '
    NR != FNR { print ($0 in was) ? was[$0] : $0; next }
    { more = "" }
    $1 == "ekklesia_core_device_pairing_request" { more = ",\"room_id\":null}" }
    $1 == "ekklesia_core_device" && match($0, /"name":"[^"\\]*"/) {
      more = ",\"name_key\":" tolower(substr($0, RSTART + 7, RLENGTH - 7)) ",\"kind\":\"screen\",\"room_id\":null}"
    }
    more != "" { was[substr($0, 1, length($0) - 1) more] = $0 }' "$3" -
}

# planned_migrations <plan>: name and checksum of each one that is pending, as the installer's plan says them
# (upgrade_checks), and as many as it says there are. Fails when it says neither them nor that there are none.
planned_migrations() {
  local said count planned
  said="$(sed -nE "s/^.*'s migration plan for the database: (nothing to apply\.|([0-9]+) migration\(s\) to apply,.*)\$/\2./p" "$1")"
  [[ "$said" =~ ^([0-9]*)\.$ ]] || return 1
  count="${BASH_REMATCH[1]:-0}"
  planned="$(sed -nE 's/^ *- \[pending\] ([^ ]+) sha256=([0-9a-f]+)$/\1 \2/p' "$1" | LC_ALL=C sort)"
  (($(grep -c . <<<"$planned") == count)) || return 1
  [[ -z "$planned" ]] || printf '%s\n' "$planned"
}

# rows_told <missing> <new>: the first of them by table and id. Of one that is on both sides, the columns
# that are not alike, by name.
rows_told() {
  jq -nr --rawfile missing "$1" --rawfile new "$2" --arg own "$own_rows" '
    def rows: split("\n") | map(select(. != "") | capture("^(?<table>[^ ]+) (?<row>.*)$") | .row |= fromjson);
    def name: "\(.table) \(.row.id // "")";
    ($new | split("\n") | map(select(test($own) | not)) | join("\n") | rows) as $new
    | ($missing | rows[:10][]) as $one
    | [$new[] | select(name == ($one | name) and .row.id != null)][0] as $other
    | "missing: \($one | name)" + if $other then
        ", not alike in " + ([$one.row | keys[] as $key | select(.[$key] != $other.row[$key]) | $key] | join(", "))
      else "" end'
  grep -vE "$own_rows" "$2" | head -n 10 | sed -E 's/^([^ ]+) (.*"id":("[^"]*"|[0-9]+))?.*/new: \1 \3/'
}

# same_objects <what> <list before> <list after>: the same files in the object storage, by name, size and
# SHA-256, and no others.
same_objects() {
  [[ -s "$2" && -s "$3" ]] || lab_fail "$1: there are no files to compare."
  diff "$2" "$3" >&2 || lab_fail "$1: the files are not as they were."
  pass "$1: all $(wc -l <"$2") files are as they were, and there are no others"
}

# logins <server> <shared | own | left> <when>: which database roles the modules have, what each reaches, whose the
# modules' tables are, and whether a login works with its password (ADR 0153 §1, §6). None, for the platform uses
# every table; its own, for its own tables alone, which the platform doesn't reach; or what is left over, and
# reaches nothing.
logins() {
  local said="${lab_evidence}/$1-logins.log" what whose id told platform expected=""
  case "$2" in
  shared) platform=all what="no login" whose="of ekklesia_owner, no role of its own" ;;
  own) platform=none what="signs in, connects to ekklesia, all of its own tables, none of the others, 0 objects, 0 memberships" \
    whose="of ekklesia_tables_ID; its role does not sign in, connects to nothing, all of its own tables, none of the others, owns something, 0 memberships, given to ekklesia_owner" ;;
  left) platform=all what="signs in, connects to nothing, none of its own tables, none of the others, 0 objects, 0 memberships" \
    whose="of ekklesia_owner; its role does not sign in, connects to nothing, none of its own tables, none of the others, owns nothing, 0 memberships, given to nobody" ;;
  esac
  for id in announcements calendar signage; do expected+="${id}: ${what}"$'\n'"${id}'s tables: ${whose/ID/"$id"}"$'\n'; done
  expected+="platform: ${platform} of the modules' tables"
  told="$({ printf '%s\n' "\\set modules 'announcements,calendar,signage'" && cat "${BASH_SOURCE[0]%/*}/setup-lab-logins.sql"; } | database "$1")" ||
    lab_fail "$3: the database doesn't say which roles there are."
  printf '%s\n%s\n' "==> $3" "$told" | tee -a "$said"
  [[ "$(LC_ALL=C sort <<<"$told")" == "$(LC_ALL=C sort <<<"$expected")" ]] || lab_fail "$3: the modules' database roles are not as they should be."
  if [[ "$2" != shared ]]; then
    for id in announcements calendar signage; do
      for told in ekklesia postgres; do
        what=refused
        [[ "$2 ${told}" != "own ekklesia" ]] || what="signed in"
        signs_in "$1" "$id" "$told" "$what" | tee -a "$said" ||
          lab_fail "$3: ${id}'s login was not ${what} at the database ${told}."
      done
    done
  fi
  pass "$3: every module's database roles, what they reach, and whose its tables are, is as it should be"
}

# signs_in <server> <module> <database> <signed in | refused>: a try over the network, with the password that Core
# derives for it (ADR 0153 §2). Refused is what PostgreSQL says of the right to connect, not of the password.
signs_in() {
  local said
  said="$(lab_run "$1" "secret=\"\$(sed -n 's/^EKKLESIA_MODULE_DATABASE_SECRET=//p' /etc/ekklesia/main/env/module-database.env)\"
    PGPASSWORD=\"\$(printf 'ekklesia module database login v1\\0ekklesia\\0$2' |
      openssl dgst -sha256 -mac HMAC -macopt \"hexkey:\${secret}\" | sed 's/.* //')\"
    export PGPASSWORD
    docker exec --env PGPASSWORD \"\$(docker ps --format '{{.Names}}' | grep '^ekklesia-main.*-postgres-1\$')\" psql -XqAt \
      'host=postgres sslmode=require dbname=$3 user=ekklesia_module_$2' --command 'select current_user' 2>&1" </dev/null)" || true
  printf '%s, at the database %s: %s\n' "$2" "$3" "${said//$'\n'/ }"
  if [[ "$4" == refused ]]; then
    [[ "$said" == *"permission denied for database \"$3\""* ]]
  else
    [[ "$said" == "ekklesia_module_$2" ]]
  fi
}

# expected_release <file>: what the setup line has to choose, from GitHub's own list of the releases (its
# REST API's answer): the newest full one, or while there is none, the newest that is published. Newest is by
# version, not by date.
expected_release() {
  jq -er '[.[] | select(.draft | not) | . + {version: (.tag_name | capture("^v(?<v>[0-9]+\\.[0-9]+\\.[0-9]+)$").v)}]
    | (map(select(.prerelease | not)) | if length > 0 then . else null end) // .
    | max_by(.version | split(".") | map(tonumber)) | values | "\(.version) \(if .prerelease then "early" else "full" end)"' "$1"
}
