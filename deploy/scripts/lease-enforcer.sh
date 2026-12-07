#!/bin/sh
# lease-enforcer.sh: a container's init process (PID 1) that kills the one process it starts when that
# process stops proving it is alive (ADR 0109 §8 for the tunnel's exposure gate, slice S3a part 2b; the
# pattern ADR 0104 §13 accepted for the remote routing service, which reuses it).
#
#   lease-enforcer.sh <heartbeat file> <bound, in hundredths of a second> <command> [arguments...]
#   lease-enforcer.sh --check <heartbeat file> <bound>      # a health check's report, nothing more
#
# The process it starts writes the kernel's monotonic clock, as /proc/uptime gives it, to the heartbeat
# file from its own event loop. Every half second the enforcer reads that file against /proc/uptime:
#   - more than <bound> stale (a hung event loop, a stopped or blocked process): it sends KILL, with no
#     grace, and exits. As the PID namespace's init, its exit ends every process in the container, and
#     with them every connection; Docker restarts the container, which starts closed;
#   - the process ended: it exits with its status;
#   - TERM or INT (docker stop): passed on to the process.
# It reads only the heartbeat, on the container's memory-only /run, and /proc/uptime: never a mounted
# directory, so a stalled mount cannot hold it up. If the enforcer itself dies, the kernel ends every
# process in the container at once. A Docker health check (--check) only reports, and is never counted
# as enforcement.
set -u

# centiseconds <reading>: an /proc/uptime reading ("12345.67") in hundredths of a second, or nothing.
centiseconds() {
	case "$1" in
	*[!0-9.]* | "" | .* | *. | *.*.*) return 1 ;;
	*.??) ;;
	*) return 1 ;;
	esac
	value="${1%.*}${1#*.}"
	value="${value#"${value%%[!0]*}"}"
	printf '%s\n' "${value:-0}"
}

now() {
	read -r reading _ </proc/uptime || return 1
	centiseconds "$reading"
}

beat() {
	[ -f "$1" ] || return 1
	read -r reading _ <"$1" 2>/dev/null || return 1
	centiseconds "$reading"
}

if [ "${1-}" = --check ]; then
	[ "$#" -eq 3 ] || exit 64
	current=$(now) && last=$(beat "$2") && [ $((current - last)) -le "$3" ] && exit 0
	echo "stale: the heartbeat is older than its bound"
	exit 1
fi

[ "$#" -ge 3 ] || {
	echo "Usage: lease-enforcer.sh <heartbeat file> <bound, in hundredths of a second> <command> [arguments...]" >&2
	exit 64
}
heartbeat=$1
bound=$2
shift 2
case "$bound" in
'' | *[!0-9]*) exit 64 ;;
esac

# Nothing an earlier run left counts: the process has until <bound> from now to write its first beat.
rm -f -- "$heartbeat" "$heartbeat.next"
started=$(now) || exit 70
"$@" &
child=$!
trap 'kill -TERM "$child" 2>/dev/null' TERM INT

while :; do
	sleep 0.5
	if ! kill -0 "$child" 2>/dev/null; then
		wait "$child"
		exit $?
	fi
	current=$(now) || current=""
	last=$(beat "$heartbeat") || last=$started
	[ "$last" -ge "$started" ] 2>/dev/null || last=$started
	if [ -z "$current" ] || [ $((current - last)) -gt "$bound" ]; then
		echo "lease-enforcer: the heartbeat is more than its bound stale; the process is killed." >&2
		kill -KILL "$child" 2>/dev/null
		exit 70
	fi
done
