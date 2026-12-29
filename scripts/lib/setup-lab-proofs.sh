# shellcheck shell=bash
# What the guided setup's acceptance runs (scripts/test-setup-servers.sh, scripts/test-setup-release.sh)
# take for proven, and what they don't. An answer counts only when it was given: a server that can't be
# asked, or a look that ended early, is never "nothing was found". tests/setup-servers.test.ts asks each of
# these the wrong way, too.
#
# scripts/lib/setup-lab.sh has lab_run, lab_wait, lab_fail and lab_password.

# ask <server> <question> [argument ...]: scripts/lib/setup-lab-server.sh, there. Its last line has to be the
# question's own word. What was said is kept for whoever waits for it to change, in lab_said.
ask() {
  lab_said="$(lab_run "$1" "bash -s -- ${*:2}" <"${BASH_SOURCE[0]%/*}/setup-lab-server.sh" 2>&1)" || return 1
  [[ "${lab_said##*$'\n'}" == "$2" ]]
}
is_well() { ask "$1" well; }
is_closed() { ask "$1" closed; }

# no_secrets <server> [where one belongs ...]: none of what was typed, shown or made is in a log, a report, a
# file or a program's arguments there, except where setup-lab-server.sh says that it belongs.
no_secrets() {
  local known
  known="$(lab_known)" || lab_fail "it can't be said what $1 must not keep."
  lab_run "$1" 'umask 077; cat >/run/lab-known' <<<"$known" || lab_fail "$1 can't be asked."
  ask "$1" secrets "${@:2}" || lab_fail "what $1 keeps: ${lab_said:-no answer}"
  pass "no password, kit, code or key in what $1 keeps of it: $(sed -n '$!p' <<<"$lab_said" | tail -n 1)"
}

# What an installation adds to its own database while it is brought back: the audit's record of that, with
# what seals it. It adds; a row that was there is still there as it was.
own_rows='^ekklesia_core_security_audit(_link|_checkpoint)? '

# same_data <what> <rows before> <rows after> [more]: the same rows are there, and with `more`, which is for
# a server that went on, others besides. It says which rows aren't, never what is in them.
same_data() {
  local work="$2.compared" others="and no others"
  [[ -s "$2" && -s "$3" ]] || lab_fail "$1: there are no rows to compare."
  mkdir -p "$work"
  LC_ALL=C comm -23 "$2" "$3" >"$work/missing"
  LC_ALL=C comm -13 "$2" "$3" >"$work/new"
  grep -vE "$own_rows" "$work/new" >"$work/extra" || true
  if [[ "${4-}" == more ]]; then
    others="$(wc -l <"$work/new") new ones beside them"
    : >"$work/extra"
  elif [[ -s "$work/new" ]]; then
    others="$(wc -l <"$work/new") that the audit wrote about it, and no others"
  fi
  [[ ! -s "$work/missing" && ! -s "$work/extra" ]] || {
    rows_told "$work/missing" "$work/new" >&2
    lab_fail "$1: $(wc -l <"$work/missing") rows are missing or not as they were, and $(wc -l <"$work/extra") are there that were not."
  }
  pass "$1: all $(wc -l <"$2") rows are there, ${others}"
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

# expected_release <file>: what the setup line has to choose, from GitHub's own list of the releases (its
# REST API's answer): the newest full one, or while there is none, the newest that is published. Newest is by
# version, not by date.
expected_release() {
  jq -er '[.[] | select(.draft | not) | . + {version: (.tag_name | capture("^v(?<v>[0-9]+\\.[0-9]+\\.[0-9]+)$").v)}]
    | (map(select(.prerelease | not)) | if length > 0 then . else null end) // .
    | max_by(.version | split(".") | map(tonumber)) | values | "\(.version) \(if .prerelease then "early" else "full" end)"' "$1"
}
