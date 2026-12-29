# shellcheck shell=bash
# Sourced by scripts/lib/setup-lab.sh (LAB_LOCAL): nothing of this checkout reaches a server. Each one runs the
# line from GitHub itself, with `--development`, as the maintainer does before a release has it.
lab_code() { :; }
lab_setup() {
  local shown="${lab_evidence}/$1-setup.log" main took
  local line='curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash -s -- --development'
  lab_say "On $1: ${line}"
  main="$(git ls-remote https://github.com/ZayinSoftware/Ekklesia refs/heads/main | cut -c1-12)"
  lab_run "$1" "$line" </dev/null | tee "$lab/shown" | sed 's/^  Code  .*/  Code  (shown)/' | tee -a "$shown"
  lab_link="$(grep -o 'https://[^ ]*#[^ ]*' "$lab/shown" | tail -1)"
  lab_shown_code="$(sed -n 's/^  Code  //p' "$lab/shown" | tail -1)"
  [[ -n "$lab_link" && -n "$lab_shown_code" ]] || lab_fail "setup didn't open on $1."
  lab_said_aloud+=("$lab_shown_code")
  took="$(lab_run "$1" 'ls -d /opt/ekklesia/*/' </dev/null | tr '\n' ' ')"
  lab_say "It took: ${took}(main is ${main})"
}
