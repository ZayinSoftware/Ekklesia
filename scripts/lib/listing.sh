# shellcheck shell=bash
# Searching a command's output in the installer test (scripts/test-installer.sh and
# scripts/lib/installer-test-host.sh), both of which run under `set -o pipefail`.
#
# Piping a long listing into `grep -q` is not reliable there (#352): grep exits at its first match,
# the listing command is then killed by SIGPIPE while it still writes, and pipefail turns the pipeline
# into a failure, so a name that is present reads as absent. These capture the whole output first, then
# search it in bash, with no pipe. A command that fails is never read as "absent": it stops the test,
# naming the command but never printing its output (a leak check's output may hold the secret).

# listing_has_line <line> <command> [<argument> ...]: whether one whole line of the command's standard
# output is exactly <line>. Exit status 0 if so, 1 if not; the test stops if the command fails.
listing_has_line() {
  local line="$1" output
  shift
  if ! output="$("$@")"; then
    echo "listing: ${1}${2:+ $2} failed, so its output could not be searched" >&2
    exit 2
  fi
  [[ $'\n'"${output}"$'\n' == *$'\n'"${line}"$'\n'* ]]
}

# output_has_text <text> <command> [<argument> ...]: whether <text> appears anywhere in the command's
# standard output or standard error (for example `docker logs`, which writes a service's standard error
# to its own). Exit status 0 if so, 1 if not; the test stops if the command fails.
output_has_text() {
  local text="$1" output
  shift
  if ! output="$("$@" 2>&1)"; then
    echo "listing: ${1}${2:+ $2} failed, so its output could not be searched" >&2
    exit 2
  fi
  [[ "$output" == *"${text}"* ]]
}
