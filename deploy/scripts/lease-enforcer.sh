#!/bin/sh
# lease-enforcer.sh: a container's init process (PID 1) that kills the process it guards when that
# process stops proving it may run (ADR 0109 §8 for the tunnel's exposure gate, slice S3a part 2b; ADR
# 0104 §13 for the remote routing service, `--gated`, slice S3a part 2c).
#
#   lease-enforcer.sh <heartbeat file> <bound, in hundredths of a second> <command> [arguments...]
#   lease-enforcer.sh --gated <lease file> <bound> <guard script> <command> [arguments...]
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
#
# --gated (ADR 0104 §13, "The exposure gate"): the lease is another process's, the guard's, which the
# enforcer starts (`sh <guard script>`) and which renews the lease only while the persisted gate record
# allows the listener to run. The command, the listener, is started only on the guard's request (the
# file `start` beside the lease) and only while the lease is fresh: never at start-up, so a fresh
# container listens on nothing until the guard has renewed a lease. Every half second:
#   - the lease more than <bound> old, or missing, while the command runs: KILL, no grace. The enforcer
#     goes on, and starts it again only on a new request with a fresh lease;
#   - the guard ended: the command is killed, and the enforcer exits, so the container ends and Docker
#     starts it afresh, closed;
#   - the command ended on its own: reaped; it is not started again but on request.
# The command's process id is kept in `listener.pid` beside the lease, where the guard reads it to stop
# the listener itself (TERM, then KILL). A lease counts only when it was written after this enforcer
# started: a new container never inherits one.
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

# alive <pid>: the process runs, and is not a zombie waiting to be reaped.
alive() {
	[ -n "$1" ] && kill -0 "$1" 2>/dev/null || return 1
	state=$(sed -n 's/^[0-9]* (.*) \([A-Za-z]\) .*/\1/p' "/proc/$1/stat" 2>/dev/null) || return 1
	[ "$state" != Z ]
}

if [ "${1-}" = --gated ]; then
	shift
	[ "$#" -ge 4 ] || {
		echo "Usage: lease-enforcer.sh --gated <lease file> <bound, in hundredths of a second> <guard script> <command> [arguments...]" >&2
		exit 64
	}
	lease=$1
	bound=$2
	guard_script=$3
	shift 3
	case "$bound" in
	'' | *[!0-9]*) exit 64 ;;
	esac
	run=${lease%/*}
	rm -f -- "$lease" "$lease.next" "$run/start" "$run/listener.pid" "$run/listener.pid.next"
	started=$(now) || exit 70
	sh "$guard_script" &
	guard=$!
	listener=""
	stopping=""
	trap 'stopping=1' TERM INT
	while :; do
		sleep 0.5
		if [ -n "$stopping" ]; then
			[ -z "$listener" ] || kill -TERM "$listener" 2>/dev/null
			kill -TERM "$guard" 2>/dev/null
			wait
			exit 0
		fi
		if ! alive "$guard"; then
			[ -z "$listener" ] || kill -KILL "$listener" 2>/dev/null
			echo "lease-enforcer: the guard ended; the listener is killed, and the container starts afresh, closed." >&2
			exit 70
		fi
		if [ -n "$listener" ] && ! alive "$listener"; then
			wait "$listener" 2>/dev/null
			listener=""
			rm -f -- "$run/listener.pid"
		fi
		current=$(now) || current=""
		last=$(beat "$lease") || last=""
		fresh=0
		if [ -n "$current" ] && [ -n "$last" ] && [ "$last" -ge "$started" ] && [ $((current - last)) -le "$bound" ]; then
			fresh=1
		fi
		if [ -n "$listener" ] && [ "$fresh" = 0 ]; then
			kill -KILL "$listener" 2>/dev/null
			echo "lease-enforcer: the guard's lease is more than its bound stale; the listener is killed." >&2
			# Reaped on a later pass: a process blocked in the kernel never holds up the enforcer.
			continue
		fi
		if [ -z "$listener" ] && [ "$fresh" = 1 ] && [ -e "$run/start" ]; then
			rm -f -- "$run/start"
			"$@" &
			listener=$!
			echo "$listener" >"$run/listener.pid.next" && mv -f "$run/listener.pid.next" "$run/listener.pid"
			echo "lease-enforcer: the listener is started, on the guard's request and a fresh lease." >&2
		fi
	done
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
