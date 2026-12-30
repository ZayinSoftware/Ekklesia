# shellcheck shell=bash
# Sourced by scripts/lib/setup-lab.sh (LAB_LOCAL): the published release, and nothing that stands in for it. Each
# server runs the line as the README will have it, and gets the newest release from GitHub itself.

# What the line has to choose, and what that release is: from GitHub's tags, never from what the line says.
real_newest() {
  git ls-remote --tags --refs https://github.com/ZayinSoftware/Ekklesia.git |
    sed -nE 's|.*refs/tags/v([0-9]+\.[0-9]+\.[0-9]+)$|\1|p' | sort -V | tail -n 1
}
real_revision() {
  git ls-remote https://github.com/ZayinSoftware/Ekklesia.git "refs/tags/v$1" "refs/tags/v$1^{}" | sort -k 2 | tail -n 1 | cut -f 1
}

# An upgrade begins at a release that is installed in the terminal, and this commit's setup only gets Docker for it.
[[ "${1:-}" == upgrade ]] || lab_code() { :; }

lab_setup() {
  local shown="${lab_evidence}/$1-setup.log" version revision there
  local line='curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash'
  version="$(real_newest)" revision="$(real_revision "$version")"
  [[ "$version" == "$REAL_RELEASE" && "$revision" =~ ^[0-9a-f]{40}$ ]] || lab_fail "GitHub's newest release is ${version:-not said}, not ${REAL_RELEASE}."
  lab_say "On $1: ${line}"
  for _ in {1..12}; do
    lab_run "$1" "$line" </dev/null 2>&1 | tee "$lab/shown" | sed 's/^  Code  .*/  Code  (shown)/' | tee -a "$shown" || true
    lab_link="$(grep -o 'https://[^ ]*#[^ ]*' "$lab/shown" | tail -1)" || true
    lab_shown_code="$(sed -n 's/^  Code  //p' "$lab/shown" | tail -1)"
    [[ -z "$lab_link" || -z "$lab_shown_code" ]] || break
    # GitHub answers a stranger sixty times in an hour, and hosted runners share their addresses.
    lab_run "$1" 'grep -qE "error: 4(03|29)|RATE_LIMITED" "$(ls -t /var/lib/ekklesia-setup/logs/*.log | head -n 1)"' </dev/null || break
    lab_say "GitHub answers no more strangers from this address for now."
    sleep 240
  done
  [[ -n "$lab_link" && -n "$lab_shown_code" ]] || {
    lab_run "$1" 'tail -n 30 "$(ls -t /var/lib/ekklesia-setup/logs/*.log | head -n 1)"' </dev/null >&2 || true
    lab_fail "setup didn't open on $1."
  }
  lab_said_aloud+=("$lab_shown_code")
  there="$(lab_run "$1" "git -c safe.directory='*' -C /opt/ekklesia/${version} rev-parse HEAD" </dev/null)" || true
  [[ "$there" == "$revision" ]] || lab_fail "what the line fetched on $1 is not release ${version}."
  lab_say "It took release ${version} at ${revision}, and its link opens ${lab_link%%#*}"
}

# The upgrade goes to that release at GitHub itself.
lab_github() {
  lab_candidate="$(real_newest)"
  [[ "$lab_candidate" == "$REAL_RELEASE" && "$lab_candidate" != "$1" ]] || lab_fail "GitHub's newest release is ${lab_candidate:-not said}, not ${REAL_RELEASE}."
  lab_say "The upgrade goes from ${1} to ${lab_candidate}, both from GitHub itself"
}
lab_to_github() { :; }
