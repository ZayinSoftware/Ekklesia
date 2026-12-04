# shellcheck shell=bash
# Waiting for a Compose project's PostgreSQL to really serve a database (issue #177).
#
# A healthy container is not proof that a database exists. On a fresh volume, the postgres image's
# entrypoint first runs a temporary server that listens only on the Unix socket, then creates
# POSTGRES_DB, runs its init files, stops that server, and starts the real one. Anything that talks
# to the socket in between, as `compose exec postgres psql` does, can reach the temporary server: a
# database that does not exist yet, or a server about to shut down under it.
#
# postgres_wait_for_database waits until the named database answers a real query over TCP. Only the
# real server listens on TCP, so a success means first-start initialization has finished and the
# database is there. It runs psql inside the container with the container's own POSTGRES_PASSWORD,
# so the password is never on this host's command line, in this script's variables, or in its output.

# postgres_wait_for_database <attempts> <user> <database> <compose command...>
#
# Tries once a second, up to <attempts> times. Returns 0 once <database> answers as <user>.
# Otherwise prints why on standard error, in words that say what to check, and returns 1. psql's own
# messages are classified rather than printed.
postgres_wait_for_database() {
  local attempts="${1:?postgres_wait_for_database needs an attempt count}"
  local user="${2:?postgres_wait_for_database needs a user}"
  local database="${3:?postgres_wait_for_database needs a database}"
  shift 3
  if (($# == 0)); then
    echo "postgres_wait_for_database needs a compose command." >&2
    return 1
  fi
  local attempt output=""
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    # shellcheck disable=SC2016 # expanded by the container's shell, not this one
    if output="$(
      "$@" exec -T postgres sh -c '
        PGPASSWORD="${POSTGRES_PASSWORD:-}" PGCONNECT_TIMEOUT=5 exec psql --no-psqlrc --no-password \
          --host 127.0.0.1 --username "$1" --dbname "$2" \
          --tuples-only --no-align --quiet --set ON_ERROR_STOP=1 \
          --command "SELECT current_database()"
      ' postgres-wait "$user" "$database" 2>&1
    )" && [[ "$output" == "$database" ]]; then
      return 0
    fi
    if ((attempt < attempts)); then
      sleep 1
    fi
  done
  echo "PostgreSQL did not serve the database \"${database}\" as \"${user}\" over TCP after ${attempts} attempts: $(postgres_readiness_reason "$output")." >&2
  return 1
}

# postgres_readiness_reason <last output>: what the last attempt's failure means, in plain words.
postgres_readiness_reason() {
  case "$1" in
  *"is not running"* | *"No such container"* | *"no container found"*)
    echo "the postgres container is not running (see its logs)"
    ;;
  *"password authentication failed"* | *"no password supplied"* | *"role \""*"\" does not exist"*)
    echo "the server refused the credentials (check POSTGRES_USER and POSTGRES_PASSWORD)"
    ;;
  *"database \""*"\" does not exist"*)
    echo "that database does not exist (check POSTGRES_DB, or the volume was initialized with another name)"
    ;;
  *"starting up"* | *"shutting down"* | *"in recovery mode"*)
    echo "the server is still starting up or shutting down"
    ;;
  *"Connection refused"* | *"could not connect"* | *"timeout expired"* | *"No such file"*)
    echo "nothing is accepting TCP connections yet (first-start initialization still running, or the server is down)"
    ;;
  *)
    echo "an unexpected error (see the postgres container's logs)"
    ;;
  esac
}
