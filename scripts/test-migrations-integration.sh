#!/usr/bin/env bash
# The live PostgreSQL integration suite (docs/development/testing.md, "Parallel workers"; issue #298).
#
#   bash scripts/test-migrations-integration.sh               every configured suite, over N workers
#   bash scripts/test-migrations-integration.sh <filter ...>  a targeted run: one worker, as before
#
# A full run splits the files vitest.migrations.integration.config.ts selects into
# EKKLESIA_INTEGRATION_WORKERS groups (scripts/integration-workers.ts plan) and runs each group as an
# ordinary, serial `vitest run` against a disposable PostgreSQL cluster of its own. Each worker is
# given only its own cluster's endpoint and credentials, the harnesses use only that, and every
# scenario still provisions its own database, roles, and migration history inside it. Several suites
# act on the whole cluster (they terminate backends by lock or application name), so a cluster is
# never shared between workers, which prevents accidental interference between them. This is test
# isolation, not a security boundary: the clusters share this Docker host and its networks. One SeaweedFS serves every worker: each storage suite
# works only under a random bucket prefix of its own, and nothing lists or removes buckets it did not
# create. Every worker runs to the end even when another fails; then the run is checked against the
# plan and the configuration (scripts/integration-workers.ts check), and any failed, missing, or
# extra file, failed worker, or missing report fails the run.
#
# Arguments are passed to Vitest and make the run targeted: one cluster, one `vitest run` with those
# arguments, exactly as before parallel workers existed, whatever EKKLESIA_INTEGRATION_WORKERS says.
# The historical compatibility runner (scripts/historical-compatibility.sh) always runs this way.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# The default worker count, chosen from measured runs on the CI runner (issue #298): four workers
# made this job about a minute shorter than three, but left the whole workflow no faster and the
# shared runner busier. 1 is the serial run, for debugging, a constrained machine, or a comparison
# with the previous behaviour.
default_workers=3
max_workers=8

workers_setting="${EKKLESIA_INTEGRATION_WORKERS:-$default_workers}"
if [[ ! "$workers_setting" =~ ^[1-9][0-9]*$ ]] || ((workers_setting > max_workers)); then
  echo "EKKLESIA_INTEGRATION_WORKERS must be a whole number from 1 to $max_workers." >&2
  exit 2
fi
if (($# > 0)); then
  if ((workers_setting > 1)) && [[ -n "${EKKLESIA_INTEGRATION_WORKERS:-}" ]]; then
    echo "A targeted run (with arguments) uses one worker; EKKLESIA_INTEGRATION_WORKERS is not applied." >&2
  fi
  workers=1
  targeted=true
else
  workers="$workers_setting"
  targeted=false
fi

# shellcheck source=scripts/lib/compose-job-network.sh
source "$repository_root/scripts/lib/compose-job-network.sh"
# shellcheck source=scripts/lib/compose-diagnostics.sh
source "$repository_root/scripts/lib/compose-diagnostics.sh"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"

command -v docker >/dev/null || {
  echo "Docker is required for the PostgreSQL migration integration suite." >&2
  exit 1
}
command -v pnpm >/dev/null || {
  echo "pnpm is required for the PostgreSQL migration integration suite." >&2
  exit 1
}
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose is required for the PostgreSQL migration integration suite." >&2
  exit 1
fi
if ! compose_job_network_initialize; then
  echo "The current Docker job container could not be identified." >&2
  exit 1
fi

workdir="${EKKLESIA_INTEGRATION_WORKDIR:-$repository_root}"
run_dir=""

# Unique per invocation, and findable by run and job if this script is killed before its trap runs
# (scripts/lib/ci-project.sh, scripts/ci-sweep.sh). Worker 1's stack is this project; worker k's is
# "$project-w<k>", so every stack this run starts shares the run's prefix and nothing else does.
project="$(ci_project_name migration)"

export POSTGRES_DB="ekklesia_migration_test"
export POSTGRES_USER="ekklesia_migration_test"
# Both host ports are ephemeral: concurrent runs and workers on one Docker daemon must never contend
# for a fixed one. `.env.example` pins the storage port for local development, so it is overridden
# here exactly like the database's. The bound ports are discovered below.
export POSTGRES_PORT="0"
export S3_PORT="0"

compose_for() {
  if (($1 == 1)); then
    compose=(docker compose --project-name "$project" --env-file .env.example --file infrastructure/compose.yaml)
  else
    compose=(docker compose --project-name "$project-w$1" --env-file .env.example --file infrastructure/compose.yaml)
  fi
}

declare -a worker_password=() worker_host=() worker_port=() worker_pid=() started=() job_networks=() up_pid=()

# Each cluster's superuser password: random, per worker, never printed (masked in diagnostics).
for ((k = 1; k <= workers; k++)); do
  worker_password[k]="temporary-$(od -An -N18 -tx1 /dev/urandom | tr -d ' \n')"
done

# Stops every worker's whole process group: Vitest, its forks, and anything a suite spawned, even
# when the worker itself has already exited (a fork orphaned by a killed Vitest is still in it).
# Bounded: whatever ignores the request is killed.
stop_workers() {
  local k pid deadline
  for k in "${!worker_pid[@]}"; do
    pid="${worker_pid[k]}"
    kill -0 -- "-$pid" 2>/dev/null && kill -TERM -- "-$pid" 2>/dev/null || true
  done
  deadline=$((SECONDS + 20))
  for k in "${!worker_pid[@]}"; do
    pid="${worker_pid[k]}"
    while kill -0 -- "-$pid" 2>/dev/null && ((SECONDS < deadline)); do
      sleep 0.5
    done
    kill -KILL -- "-$pid" 2>/dev/null || true
  done
  worker_pid=()
}

# A signal during start-up arrives while `compose up` may still be creating a stack. Each one still
# running is stopped and awaited first, so nothing it was creating appears after the stacks are
# removed below. Bounded, like the workers.
stop_startup() {
  local pid deadline
  for pid in "${up_pid[@]}"; do
    kill -0 "$pid" 2>/dev/null && kill -TERM "$pid" 2>/dev/null || true
  done
  deadline=$((SECONDS + 30))
  for pid in "${up_pid[@]}"; do
    while kill -0 "$pid" 2>/dev/null && ((SECONDS < deadline)); do
      sleep 0.5
    done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  up_pid=()
}

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  stop_startup
  stop_workers

  local network
  for network in "${job_networks[@]}"; do
    COMPOSE_JOB_NETWORK_NAME="$network"
    COMPOSE_JOB_NETWORK_CONNECTED=true
    if ! compose_job_network_disconnect; then
      echo "PostgreSQL migration test network cleanup failed." >&2
      if ((exit_status == 0)); then
        exit_status=1
      fi
    fi
  done

  local k cleanup_started=$SECONDS
  declare -a down_pid=()
  for k in "${!started[@]}"; do
    compose_for "$k"
    "${compose[@]}" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 &
    down_pid[k]=$!
  done
  for k in "${!down_pid[@]}"; do
    if ! wait "${down_pid[k]}"; then
      echo "PostgreSQL migration test infrastructure cleanup failed for worker $k." >&2
      if ((exit_status == 0)); then
        exit_status=1
      fi
    fi
  done
  if ((${#started[@]} > 0)); then
    echo "Removed ${#started[@]} integration stack(s) in $((SECONDS - cleanup_started)) s." >&2
  fi
  if [[ -n "${EKKLESIA_INTEGRATION_REPORT_DIR:-}" && -n "$run_dir" ]] && compgen -G "$run_dir/worker-*.json" >/dev/null; then
    mkdir -p "$EKKLESIA_INTEGRATION_REPORT_DIR" && cp "$run_dir"/plan.json "$run_dir"/worker-*.json "$EKKLESIA_INTEGRATION_REPORT_DIR"/ 2>/dev/null || true
  fi
  if [[ -n "$run_dir" ]]; then
    rm -rf -- "$run_dir"
  fi
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Owned by this run only: the plan, each worker's report, and nothing else.
run_dir="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-integration.XXXXXX")"

# A full run is planned before any Docker resource exists, so a configuration the plan refuses (a
# glob, a file contained in another, a missing weight) fails without starting anything.
if [[ "$targeted" == "false" ]]; then
  if ! node "$repository_root/scripts/integration-workers.ts" plan \
    --workdir "$workdir" --workers "$workers" --out "$run_dir"; then
    echo "The integration run could not be planned." >&2
    exit 1
  fi
  workers="$(<"$run_dir/workers")"
fi

compose_for 1
if ! "${compose[@]}" config --quiet >/dev/null 2>&1; then
  echo "PostgreSQL migration test infrastructure configuration is invalid." >&2
  exit 1
fi
# PostgreSQL and the S3-compatible object-storage service are both brought up from the repository's
# own pinned Compose file, so the live suites exercise exactly the services a developer runs locally
# and CI already knows how to provision. SeaweedFS is the intended deployment target (ADR 0004), and
# proving the storage contract against a mock instead would have hidden the provider quirks this
# suite exists to catch. Every worker's PostgreSQL is that same service, in a project of its own.
# Masked in any diagnostics below, along with anything else that looks like a credential.
COMPOSE_DIAGNOSTICS_SECRETS=(
  "${worker_password[@]}"
  "$(grep -E '^S3_ACCESS_KEY=' .env.example | cut -d= -f2-)"
  "$(grep -E '^S3_SECRET_KEY=' .env.example | cut -d= -f2-)"
)
for ((k = 1; k <= workers; k++)); do
  compose_for "$k"
  started[k]=1
  if ((k == 1)); then
    POSTGRES_PASSWORD="${worker_password[k]}" \
      "${compose[@]}" up --detach --wait --wait-timeout 180 postgres object-storage >"$run_dir/up-$k.log" 2>&1 &
  else
    POSTGRES_PASSWORD="${worker_password[k]}" \
      "${compose[@]}" up --detach --wait --wait-timeout 180 postgres >"$run_dir/up-$k.log" 2>&1 &
  fi
  up_pid[k]=$!
done
startup_failed=false
for ((k = 1; k <= workers; k++)); do
  if ! wait "${up_pid[k]}"; then
    startup_failed=true
    compose_for "$k"
    if ((k == 1)); then
      echo "Disposable PostgreSQL and object storage (worker 1) did not become ready." >&2
    else
      echo "Disposable PostgreSQL for worker $k did not become ready." >&2
    fi
    compose_report_not_ready "$(<"$run_dir/up-$k.log")" "${compose[@]}"
  fi
done
up_pid=()
if [[ "$startup_failed" == "true" ]]; then
  exit 1
fi

for ((k = 1; k <= workers; k++)); do
  compose_for "$k"
  if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
    COMPOSE_JOB_NETWORK_CONNECTED=false
    if ! compose_job_network_connect postgres "${compose[@]}"; then
      echo "The migration test job could not join worker $k's isolated PostgreSQL network." >&2
      exit 1
    fi
    job_networks+=("$COMPOSE_JOB_NETWORK_NAME")
    if ((k == 1)) && ! compose_job_network_connect object-storage "${compose[@]}"; then
      echo "The migration test job could not join the isolated object-storage network." >&2
      exit 1
    fi
    # The job joins every worker's network, and each has a service named `postgres`, so the name
    # would be ambiguous; the container's address on its own project network is not. (Compose's
    # container names are longer than a DNS label allows.)
    postgres_container="$("${compose[@]}" ps -q postgres 2>/dev/null || true)"
    worker_host[k]="$(docker inspect --format \
      "{{with index .NetworkSettings.Networks \"$COMPOSE_JOB_NETWORK_NAME\"}}{{.IPAddress}}{{end}}" \
      "$postgres_container" 2>/dev/null || true)"
    if [[ ! "${worker_host[k]}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
      echo "Worker $k's PostgreSQL address on its network could not be determined." >&2
      exit 1
    fi
    database_port="5432"
    worker_port[k]="$database_port"
    if ((k == 1)); then
      # Only worker 1's network has an object-storage service, so its name is unambiguous.
      storage_endpoint="http://object-storage:8333"
    fi
  else
    if ! postgres_binding="$("${compose[@]}" port postgres 5432 2>/dev/null)"; then
      echo "The disposable PostgreSQL loopback port could not be determined." >&2
      exit 1
    fi
    if [[ ! "$postgres_binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]; then
      echo "The disposable PostgreSQL port is not bound safely to loopback." >&2
      exit 1
    fi
    database_host="127.0.0.1"
    database_port="${BASH_REMATCH[1]}"
    if ((database_port < 1 || database_port > 65535)); then
      echo "The disposable PostgreSQL loopback port is invalid." >&2
      exit 1
    fi
    worker_host[k]="$database_host"
    worker_port[k]="$database_port"

    if ((k == 1)); then
      if ! storage_binding="$("${compose[@]}" port object-storage 8333 2>/dev/null)"; then
        echo "The disposable object-storage loopback port could not be determined." >&2
        exit 1
      fi
      if [[ ! "$storage_binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]; then
        echo "The disposable object-storage port is not bound safely to loopback." >&2
        exit 1
      fi
      storage_port="${BASH_REMATCH[1]}"
      if ((storage_port < 1 || storage_port > 65535)); then
        echo "The disposable object-storage loopback port is invalid." >&2
        exit 1
      fi
      storage_endpoint="http://127.0.0.1:$storage_port"
    fi
  fi
done

# EKKLESIA_TEST_POSTGRES_ADMIN_URL is the worker's own disposable cluster's bootstrap superuser. The
# suites use it only to create, provision, and drop their databases and roles (ADR 0084, phase P1a);
# code under test runs as each database's owner role (migrations) or runtime role (everything else),
# and tests/integration-roles.test.ts confines the administrator URL to the harness and to the few
# suites it names. The TLS suite provisions its own disposable PostgreSQL rather than a Compose
# service, so it cannot call `compose_job_network_connect`. It receives the same topology decision
# this script already made, instead of detecting the topology a second time.
# The storage credentials come from `.env.example`, the same file `--env-file` already hands the
# Compose services, so the suite signs requests with exactly what the service was started with.
#
# `EKKLESIA_INTEGRATION_WORKDIR` names another checkout whose suites run against these services
# instead of this one's: the historical compatibility runner (`scripts/historical-compatibility.sh`)
# runs a pinned revision's suites this way, and the worker lifecycle test its fixtures.
storage_access_key="$(grep -E '^S3_ACCESS_KEY=' .env.example | cut -d= -f2-)"
storage_secret_key="$(grep -E '^S3_SECRET_KEY=' .env.example | cut -d= -f2-)"
job_container="$(compose_job_network_job_container)"

# One worker's Vitest, in a session of its own so that it and everything it starts can be stopped
# together. Its environment names its own cluster only.
run_worker() {
  local k="$1" stack="$project"
  shift
  ((k == 1)) || stack="$project-w$k"
  cd "$workdir"
  # Resources a suite starts itself, outside Compose, carry this worker's stack name under the CI
  # label, so scripts/ci-sweep.sh finds them if the job is killed before the suite cleans up (#299).
  EKKLESIA_TEST_CI_LABEL="${EKKLESIA_CI_LABEL}=${stack}" \
  EKKLESIA_TEST_JOB_CONTAINER="$job_container" \
  EKKLESIA_TEST_POSTGRES_ADMIN_URL="postgresql://$POSTGRES_USER:${worker_password[k]}@${worker_host[k]}:${worker_port[k]}/$POSTGRES_DB" \
  EKKLESIA_TEST_STORAGE_ENDPOINT="$storage_endpoint" \
  EKKLESIA_TEST_STORAGE_ACCESS_KEY="$storage_access_key" \
  EKKLESIA_TEST_STORAGE_SECRET_KEY="$storage_secret_key" \
    exec setsid pnpm exec vitest run --config vitest.migrations.integration.config.ts "$@"
}

if [[ "$targeted" == "true" ]]; then
  (run_worker 1 "$@") &
  worker_pid[1]=$!
  if wait "${worker_pid[1]}"; then
    status=0
  else
    status=$?
  fi
  exit "$status"
fi

for ((k = 1; k <= workers; k++)); do
  if ((workers > 1)); then
    echo "Worker $k: PostgreSQL at ${worker_host[k]}:${worker_port[k]} ($([ "$k" -eq 1 ] && echo "$project" || echo "$project-w$k"))."
  fi
done

# Each worker's output, line by line as it is written, under its worker's name. (A shell loop, not
# awk: some awks read a pipe in blocks, and would hold a worker's output back until it finished.)
prefix_lines() {
  local line
  while IFS= read -r line || [[ -n "$line" ]]; do
    printf '%s%s\n' "$1" "$line"
  done
}

started_at=$SECONDS
for ((k = 1; k <= workers; k++)); do
  mapfile -t worker_files <"$run_dir/worker-$k.files"
  # Results are not cached between runs here: the workers would race on one cache file.
  (run_worker "$k" --no-cache --reporter=default --reporter=json \
    --outputFile.json="$run_dir/worker-$k.json" "${worker_files[@]}") \
    > >(prefix_lines "[worker $k] ") 2>&1 &
  worker_pid[k]=$!
done

# No worker stops another: each runs to its end, as the serial suite always did, and only a signal
# stops them all.
status=0
for ((k = 1; k <= workers; k++)); do
  if wait "${worker_pid[k]}"; then
    worker_status=0
  else
    worker_status=$?
    status=1
  fi
  echo "Worker $k finished with status $worker_status."
done
# Each worker's own time is in the check's summary below.
echo "Every worker finished after $((SECONDS - started_at)) s."
sleep 0.2

if ! node "$repository_root/scripts/integration-workers.ts" check --workdir "$workdir" --run "$run_dir"; then
  status=1
fi
exit "$status"
