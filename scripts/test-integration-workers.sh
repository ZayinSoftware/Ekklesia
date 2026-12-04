#!/usr/bin/env bash
# Proves the parallel integration workers' lifecycle against real Docker (issue #298;
# docs/development/testing.md, "Parallel workers"), with disposable fixture suites instead of the
# product's: scripts/test-migrations-integration.sh runs them through EKKLESIA_INTEGRATION_WORKDIR,
# exactly as it runs a historical checkout's.
#
#   - isolation: three workers, three clusters; each fixture proves, from inside its worker, that its
#     cluster holds its own database and no other worker's, and that its environment names one
#     cluster; the clusters, endpoints, and credentials are all distinct.
#   - a failed test and a worker whose Vitest is killed both fail the run; the other worker still
#     runs to its end, and the check names both problems.
#   - a worker's PostgreSQL that does not start fails the run before any suite runs.
#   - SIGTERM during a full run, and SIGINT during a targeted one, stop every worker; SIGTERM while
#     the stacks are still starting removes every one of them.
#   - one worker, and a targeted run, behave like the serial suite.
#   - a planned file that Vitest silently leaves out fails the run, though every worker exits 0; and a
#     worker killed after writing a passing report fails it, though the report is clean.
#   - an invalid worker count is refused before anything starts.
#
# After every case, nothing this case started may remain: no container, network, or volume of its
# run's projects, and no process of its fixture checkout.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"

fixtures="$repository_root/tests/fixtures/integration-workers"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-workers-test.XXXXXX")"
# Every case's projects begin with this job's prefix, so a leak is swept with the job's own stacks.
key_base="${EKKLESIA_CI_JOB_KEY:-local}-workers-test-$$-$RANDOM"

cleanup() {
  local status=$?
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT

# Cases run at once, each in a subshell, so a failure is a line in the run's failure file.
fail() {
  echo "FAIL: $*" >&2
  printf '%s\n' "$*" >>"$scratch/failures.list"
}

# workdir <case> <suite>=<template>:<weight> ...: a disposable checkout with those fixture suites.
workdir() {
  local case_name="$1" spec suite template weight
  shift
  local dir="$scratch/$case_name"
  mkdir -p "$dir/tests" "$dir/scripts/lib" "$dir/records"
  ln -s "$repository_root/core/node_modules" "$dir/node_modules"
  printf '{ "name": "integration-workers-fixture", "private": true, "type": "module" }\n' >"$dir/package.json"
  cp "$fixtures/support.ts" "$dir/tests/support.ts"
  local include="" weights=""
  for spec in "$@"; do
    suite="${spec%%=*}"
    template="${spec#*=}"
    weight="${template#*:}"
    template="${template%%:*}"
    cp "$fixtures/$template.integration.ts.template" "$dir/tests/$suite.integration.ts"
    include+="\"tests/$suite.integration.ts\", "
    weights+="\"tests/$suite.integration.ts\": $weight, "
  done
  cat >"$dir/vitest.migrations.integration.config.ts" <<EOF
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { fileParallelism: false, include: [${include%, }], passWithNoTests: false, testTimeout: 30_000 },
});
EOF
  printf '{ %s }\n' "${weights%, }" >"$dir/scripts/lib/integration-file-weights.json"
  printf '%s' "$dir"
}

# What one case's projects left behind, by the run's own prefix.
leftovers() {
  local prefix="$1"
  {
    docker ps -a --format '{{.Label "com.docker.compose.project"}}'
    docker network ls --format '{{.Label "com.docker.compose.project"}}'
    docker volume ls --format '{{.Label "com.docker.compose.project"}}'
  } 2>/dev/null | grep -c -F "$prefix" || true
}

# Set by a case that signals its run, for describe_leftovers: when it signalled, and how the run exited.
case_timing=""

# describe_leftovers <case> <prefix> [<run log>]: what a failed clean check found (#347), to tell an
# incomplete cleanup from a resource created after it. Each leftover's type, name, creation time and
# state; when the case signalled its run and when the run exited; and the run's own cleanup lines.
# Names, labels, states and times only: never an environment, a command, or any configuration.
describe_leftovers() {
  local case_name="$1" prefix="$2" log="${3:-}" volume
  echo "DIAGNOSTICS ${case_name}: checked at $(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  if [[ -n "$case_timing" ]]; then
    echo "DIAGNOSTICS ${case_name}: ${case_timing}"
  fi
  {
    docker ps -a --format '{{.Label "com.docker.compose.project"}}|container|{{.Names}}|{{.CreatedAt}}|{{.State}}'
    docker network ls --format '{{.Label "com.docker.compose.project"}}|network|{{.Name}}|{{.CreatedAt}}|-'
    docker volume ls --format '{{.Label "com.docker.compose.project"}} {{.Name}}' |
      PREFIX="$prefix" awk 'index($1, ENVIRON["PREFIX"]) > 0 { print $2 }' |
      while IFS= read -r volume; do
        docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}|volume|{{.Name}}|{{.CreatedAt}}|-' "$volume"
      done
  } 2>/dev/null | PREFIX="$prefix" CASE="$case_name" awk -F'|' 'index($1, ENVIRON["PREFIX"]) > 0 {
    printf "DIAGNOSTICS %s: leftover %s %s, created %s, state %s\n", ENVIRON["CASE"], $2, $3, $4, $5
  }'
  if [[ -n "$log" && -f "$log" ]]; then
    # The run's own fixed messages about its cleanup; nothing else from its log.
    grep -E '^Removed [0-9]+ integration stack|cleanup failed' "$log" | sed "s/^/DIAGNOSTICS ${case_name}: run: /" ||
      echo "DIAGNOSTICS ${case_name}: run: no cleanup line (it did not report removing its stacks)"
  fi
}

assert_clean() {
  local case_name="$1" prefix="$2" dir="$3" log="${4:-}" remaining
  remaining="$(leftovers "$prefix")"
  if ((remaining > 0)); then
    describe_leftovers "$case_name" "$prefix" "$log"
    fail "$case_name: $remaining Docker resource(s) of its run remain"
  fi
  # Every worker runs in its fixture checkout, so any process still working there is a leak.
  local proc
  for proc in /proc/[0-9]*; do
    if [[ "$(readlink "$proc/cwd" 2>/dev/null || true)" == "$dir"* ]]; then
      fail "$case_name: a process of its fixture checkout is still running"
      break
    fi
  done
}

# run_case <case> <workdir> <log> [env ...] -- [script arguments ...]: runs the integration script.
run_case() {
  local case_name="$1" dir="$2" log="$3"
  shift 3
  local -a environment=()
  while (($# > 0)) && [[ "$1" != "--" ]]; do
    environment+=("$1")
    shift
  done
  [[ "${1:-}" == "--" ]] && shift
  local status=0
  env "${environment[@]}" EKKLESIA_CI_JOB_KEY="$key_base-$case_name" EKKLESIA_INTEGRATION_WORKDIR="$dir" \
    FIXTURE_RECORDS="$dir/records" bash scripts/test-migrations-integration.sh "$@" >"$log" 2>&1 || status=$?
  printf '%s' "$status"
}

prefix_of() {
  EKKLESIA_CI_JOB_KEY="$key_base-$1" ci_job_prefix
}

records_field() {
  node -e '
    const fs = require("node:fs"); const path = require("node:path");
    const dir = process.argv[1]; const field = process.argv[2];
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json")).sort())
      console.log(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"))[field]);
  ' "$1" "$2"
}

expect_status() {
  local case_name="$1" expected="$2" actual="$3" log="$4"
  if [[ "$actual" != "$expected" ]]; then
    fail "$case_name: exit status $actual, expected $expected"
    sed 's/^/    /' "$log" | tail -n 40 >&2
  fi
}

expect_log() {
  local case_name="$1" log="$2" text="$3"
  grep -q -F -- "$text" "$log" || fail "$case_name: the log does not say: $text"
}

# cancel <case> <signal> <expected status> <workdir> [env ...] -- [arguments ...]
cancel() {
  local case_name="$1" signal="$2" expected="$3" dir="$4"
  shift 4
  local log="$scratch/$case_name.log" started_count="$1"
  shift
  local -a environment=()
  while (($# > 0)) && [[ "$1" != "--" ]]; do
    environment+=("$1")
    shift
  done
  [[ "${1:-}" == "--" ]] && shift
  # With job control, so the run does not start with SIGINT ignored, as a background job otherwise
  # would; it is signalled the way a terminal or a runner signals it.
  set -m
  env "${environment[@]}" EKKLESIA_CI_JOB_KEY="$key_base-$case_name" EKKLESIA_INTEGRATION_WORKDIR="$dir" \
    FIXTURE_RECORDS="$dir/records" bash scripts/test-migrations-integration.sh "$@" >"$log" 2>&1 &
  local pid=$! deadline=$((SECONDS + 180))
  set +m
  while (($(find "$dir/records" -name '*.json' | wc -l) < started_count)) && ((SECONDS < deadline)); do
    sleep 1
  done
  local t_signal t_exit
  t_signal="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  kill "-$signal" "$pid"
  local status=0
  wait "$pid" || status=$?
  t_exit="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  case_timing="signalled ${signal} at ${t_signal}; the run exited ${status} at ${t_exit}"
  expect_status "$case_name" "$expected" "$status" "$log"
  assert_clean "$case_name" "$(prefix_of "$case_name")" "$dir" "${log:-}"
}

case_isolation() {
  echo "== isolation: three workers, three clusters"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir isolation a=isolated:1 b=isolated:1 c=isolated:1)"
  log="$scratch/isolation.log"
  status="$(run_case isolation "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=3 FIXTURE_SUITES=3)"
  expect_status isolation 0 "$status" "$log"
  expect_log isolation "$log" "Integration workers: 3, each with its own PostgreSQL."
  expect_log isolation "$log" "every selected file ran exactly once."
  expect_log isolation "$log" "Removed 3 integration stack(s)"
  for field in cluster endpoint credential; do
    distinct="$(records_field "$dir/records" "$field" | sort -u | wc -l)"
    ((distinct == 3)) || fail "isolation: $distinct distinct ${field}s across three workers, expected 3"
  done
  if records_field "$dir/records" postgresUrls | grep -v -x 1 >/dev/null; then
    fail "isolation: a worker's environment names more than one cluster"
  fi
  projects="$(grep -o -E '\(ekklesia-ci-[a-z0-9_-]+\)\.$' "$log" | sort -u | wc -l)"
  ((projects == 3)) || fail "isolation: $projects distinct projects named in the log, expected 3"
  assert_clean isolation "$(prefix_of isolation)" "$dir" "${log:-}"
}

case_failures() {
  echo "== a failed test and a killed worker fail the run; the other worker finishes"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir failures ok=pass:3 bad=fail:2 dies=crash:1)"
  log="$scratch/failures.log"
  status="$(run_case failures "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=3)"
  expect_status failures 1 "$status" "$log"
  expect_log failures "$log" "tests/bad.integration.ts: did not pass in worker 2."
  expect_log failures "$log" "Worker 3 wrote no report: it did not finish."
  [[ -f "$dir/records/ok.json" ]] || fail "failures: the passing worker did not run its suite"
  expect_log failures "$log" "Removed 3 integration stack(s)"
  assert_clean failures "$(prefix_of failures)" "$dir" "${log:-}"
}

case_startup() {
  echo "== a worker's PostgreSQL that does not start fails the run"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir startup one=pass:1 two=pass:1)"
  log="$scratch/startup.log"
  shim="$scratch/shim"
  mkdir -p "$shim"
  real_docker="$(command -v docker)"
  # A stand-in for Docker that starts worker 2's stack but reports that it never became ready, as a
  # health check that timed out would: the stack exists and is reachable, and only the readiness
  # verdict stops the run. Everything else is the real Docker.
  printf '%s\n' \
    '#!/usr/bin/env bash' \
    'if [[ " $* " == *" up "* && " $* " == *"-w2 "* ]]; then' \
    "  \"$real_docker\" \"\$@\" >/dev/null 2>&1" \
    '  echo "simulated: worker 2'"'"'s PostgreSQL did not become healthy" >&2' \
    '  exit 1' \
    'fi' \
    "exec \"$real_docker\" \"\$@\"" >"$shim/docker"
  chmod +x "$shim/docker"
  status="$(run_case startup "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=2 PATH="$shim:$PATH")"
  expect_status startup 1 "$status" "$log"
  expect_log startup "$log" "Disposable PostgreSQL for worker 2 did not become ready."
  expect_log startup "$log" "Removed 2 integration stack(s)"
  if compgen -G "$dir/records/*.json" >/dev/null; then
    fail "startup: a suite ran although a worker's PostgreSQL did not start"
  fi
  assert_clean startup "$(prefix_of startup)" "$dir" "${log:-}"
}

case_cancel_full() {
  echo "== SIGTERM during a full run stops every worker"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir cancel-full one=hang:1 two=hang:1)"
  cancel cancel-full TERM 143 "$dir" 2 EKKLESIA_INTEGRATION_WORKERS=2 --
}

case_cancel_targeted() {
  echo "== SIGINT during a targeted run stops its worker"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir cancel-targeted only=hang:1)"
  cancel cancel-targeted INT 130 "$dir" 1 -- tests/only.integration.ts
}

case_cancel_startup() {
  echo "== SIGTERM while the workers' stacks are still starting removes every one"
  local dir log status deadline pid prefix
  dir="$(workdir cancel-startup one=pass:1 two=pass:1 three=pass:1)"
  log="$scratch/cancel-startup.log"
  prefix="$(prefix_of cancel-startup)"
  set -m
  env EKKLESIA_INTEGRATION_WORKERS=3 EKKLESIA_CI_JOB_KEY="$key_base-cancel-startup" \
    EKKLESIA_INTEGRATION_WORKDIR="$dir" FIXTURE_RECORDS="$dir/records" \
    bash scripts/test-migrations-integration.sh >"$log" 2>&1 &
  pid=$!
  set +m
  # Signalled as soon as the first of its resources exists: `compose up` is still creating stacks.
  deadline=$((SECONDS + 60))
  while (($(leftovers "$prefix") == 0)) && ((SECONDS < deadline)); do
    sleep 0.2
  done
  local t_signal t_exit
  t_signal="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  kill -TERM "$pid"
  status=0
  wait "$pid" || status=$?
  t_exit="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  case_timing="signalled TERM at ${t_signal}; the run exited ${status} at ${t_exit}"
  expect_status cancel-startup 143 "$status" "$log"
  # Anything an orphaned `compose up` went on creating would appear in this time.
  sleep 10
  if compgen -G "$dir/records/*.json" >/dev/null; then
    fail "cancel-startup: a suite ran although the run was stopped during start-up"
  fi
  assert_clean cancel-startup "$prefix" "$dir" "${log:-}"
}

case_single() {
  echo "== one worker runs every suite on one cluster"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir single one=pass:1 two=pass:1)"
  log="$scratch/single.log"
  status="$(run_case single "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=1)"
  expect_status single 0 "$status" "$log"
  expect_log single "$log" "Integration workers: 1, each with its own PostgreSQL."
  distinct="$(records_field "$dir/records" cluster | sort -u | wc -l)"
  ((distinct == 1)) || fail "single: $distinct clusters for one worker, expected 1"
  assert_clean single "$(prefix_of single)" "$dir" "${log:-}"
}

case_targeted() {
  echo "== a targeted run is one worker, without a plan, even when more are asked for"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir targeted one=pass:1 two=pass:1)"
  log="$scratch/targeted.log"
  status="$(run_case targeted "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=4 -- tests/one.integration.ts)"
  expect_status targeted 0 "$status" "$log"
  expect_log targeted "$log" "A targeted run (with arguments) uses one worker"
  [[ -f "$dir/records/one.json" && ! -f "$dir/records/two.json" ]] ||
    fail "targeted: the run did not run exactly the named suite"
  if grep -q -F "Integration workers:" "$log"; then
    fail "targeted: a targeted run was planned and checked like a full one"
  fi
  assert_clean targeted "$(prefix_of targeted)" "$dir" "${log:-}"
}

case_omitted() {
  echo "== a planned file that does not run fails the run, though every worker exits 0"
  local dir log status
  dir="$(workdir omitted kept=pass:1 dropped=pass:1)"
  log="$scratch/omitted.log"
  # The configuration still selects both, but Vitest is told to leave one out: the worker passes, and
  # only the check can see that a selected file never ran.
  sed -i 's|passWithNoTests: false,|exclude: ["tests/dropped.integration.ts"], passWithNoTests: false,|' \
    "$dir/vitest.migrations.integration.config.ts"
  status="$(run_case omitted "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=1)"
  expect_status omitted 1 "$status" "$log"
  expect_log omitted "$log" "Worker 1 finished with status 0."
  expect_log omitted "$log" "tests/dropped.integration.ts: planned for worker 1, but it did not run."
  assert_clean omitted "$(prefix_of omitted)" "$dir" "${log:-}"
}

case_killed_after_report() {
  echo "== a worker killed after a passing report still fails the run"
  local dir log status
  dir="$(workdir killed-after-report one=pass:1)"
  log="$scratch/killed-after-report.log"
  cp "$fixtures/killed-after-report.ts" "$dir/tests/killed-after-report.ts"
  sed -i 's|passWithNoTests: false,|globalSetup: ["tests/killed-after-report.ts"], passWithNoTests: false,|' \
    "$dir/vitest.migrations.integration.config.ts"
  status="$(run_case killed-after-report "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS=1)"
  expect_status killed-after-report 1 "$status" "$log"
  grep -q -E "^Worker 1 finished with status [1-9][0-9]*\.$" "$log" ||
    fail "killed-after-report: the killed worker did not finish with a failing status"
  # The report was complete and passing, so only the worker's exit status failed the run.
  expect_log killed-after-report "$log" "every selected file ran exactly once."
  assert_clean killed-after-report "$(prefix_of killed-after-report)" "$dir" "${log:-}"
}

case_invalid() {
  echo "== an invalid worker count is refused before anything starts"
  local dir log status distinct field projects value shim real_docker
  dir="$(workdir invalid one=pass:1)"
  for value in 0 9 two; do
    log="$scratch/invalid-$value.log"
    status="$(run_case "invalid-$value" "$dir" "$log" EKKLESIA_INTEGRATION_WORKERS="$value")"
    expect_status "invalid-$value" 2 "$status" "$log"
    expect_log "invalid-$value" "$log" "EKKLESIA_INTEGRATION_WORKERS must be a whole number from 1 to 8."
    assert_clean "invalid-$value" "$(prefix_of "invalid-$value")" "$dir" "${log:-}"
  done
}

# Every case is independent (its own checkout, job key, and projects), so cases run concurrently,
# but at most three at once: each worker's stack is a Docker network, the runner's daemon is shared
# with other jobs, and Docker's default address pools allow only about thirty networks in all. Three
# cases start at most eight.
max_cases=3
running=0
for name in isolation single targeted failures omitted killed_after_report startup cancel_full \
  cancel_targeted cancel_startup invalid; do
  ("case_$name" >"$scratch/case-$name.out" 2>&1) &
  running=$((running + 1))
  if ((running >= max_cases)); then
    wait -n || printf 'a case exited unexpectedly\n' >>"$scratch/failures.list"
    running=$((running - 1))
  fi
done
while ((running > 0)); do
  wait -n || printf 'a case exited unexpectedly\n' >>"$scratch/failures.list"
  running=$((running - 1))
done
cat "$scratch"/case-*.out

failures="$( [[ -f "$scratch/failures.list" ]] && wc -l <"$scratch/failures.list" || echo 0)"
if ((failures > 0)); then
  echo "Integration worker lifecycle: $failures failure(s)." >&2
  exit 1
fi
echo "Integration worker lifecycle: every case passed, and nothing was left behind."
