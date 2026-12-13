#!/bin/sh
# remote-guard.sh: the guard of `routing-remote`, the listener of a proxy on another machine (ADR 0104
# §13, "The exposure gate"; ADR 0114 §3; slice S3a part 2c). lease-enforcer.sh --gated starts it, in the
# pinned Caddy image, as its child.
#
#   remote-guard.sh                        the guard
#   remote-guard.sh --check                the container's health check: a report, never enforcement
#   remote-guard.sh --evaluate <read|copy>  one evaluation (the guard runs it in a session of its own)
#
# Every second it evaluates, from what it can read through two read-only directory mounts:
#   - the gate record, GATE/state: `closed`, `verify <digest>` or `open <digest>`;
#   - the listener's configuration and pin set, SOURCE: caddy.json, client-ca.crt and pins/*.pem, regular
#     files alone, whose digest the installer computes the same way (remote_source_digest).
# The evaluation runs in a process of its own, and counts only when it began after the previous renewal
# and finished within EVALUATION_BOUND: a read that does not complete in time (a stalled mount) counts as
# not open, and the guard goes on. While one is still running, no other starts, and every pass counts as
# not open; one still running after STUCK_BOUND is killed, with everything it started.
#
# Only when the record says `open` or `verify` with exactly the digest of SOURCE does it renew the lease
# in RUN, with the moment its evaluation BEGAN, so a delayed evaluation can never renew past what it saw.
# When the listener is not running, it first copies SOURCE into RUN/active (memory only), checks the
# copy's digest, records it in RUN/active.digest, and asks the enforcer to start the listener from that
# copy: what the listener loads is exactly what the record names, and what verification reads back.
# Otherwise it renews nothing, withdraws any start request, and stops the listener itself: TERM, then
# KILL two seconds later. A listener running another digest than the record's is stopped too, and
# started again from a new copy. Every failure of the guard, or of the mounts, ends in a stale lease, and
# the enforcer KILLs the listener within its bound.
#
# It logs transitions only, in fixed words: never a path's content.
set -u

RUN=${EKKLESIA_REMOTE_RUN:-/run/ekklesia-remote}
GATE=${EKKLESIA_REMOTE_GATE:-/run/ekklesia-routing/gate}
SOURCE=${EKKLESIA_REMOTE_SOURCE:-/run/ekklesia-routing/remote}
# Hundredths of a second.
PASS=100
EVALUATION_BOUND=50
STOP_GRACE=200
HEARTBEAT_BOUND=300
LEASE_BOUND=200
STUCK_BOUND=1000

# centiseconds <reading>: a /proc/uptime reading ("12345.67") in hundredths of a second, or failure: the
# enforcer's own parser (lease-enforcer.sh), which reads the lease this writes.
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
	read -r uptime _ </proc/uptime || return 1
	centiseconds "$uptime"
}

# reading <file>: a moment written by moment(), in hundredths of a second, or failure.
reading() {
	[ -f "$1" ] || return 1
	read -r value _ <"$1" 2>/dev/null || return 1
	centiseconds "$value"
}

# moment <hundredths> <file>: written as /proc/uptime gives it, atomically.
moment() {
	printf '%s.%02d\n' "$(($1 / 100))" "$(($1 % 100))" >"$2.next" && mv -f "$2.next" "$2"
}

alive() {
	[ -n "$1" ] && kill -0 "$1" 2>/dev/null || return 1
	state=$(sed -n 's/^[0-9]* (.*) \([A-Za-z]\) .*/\1/p' "/proc/$1/stat" 2>/dev/null) || return 1
	[ "$state" != Z ]
}

# digest_of <directory>: sha256:<hex> over every regular file under it, by relative path, sorted bytewise:
# the installer's remote_source_digest, exactly.
digest_of() {
	(cd "$1" && find . -type f | LC_ALL=C sort | while IFS= read -r file; do sha256sum "$file"; done) |
		sha256sum | sed -n 's/^\([0-9a-f]\{64\}\) .*/sha256:\1/p'
}

# shape_ok <directory>: exactly caddy.json, client-ca.crt and pins/ holding *.pem files with plain names,
# each a regular file (or pins a directory), nothing else: no link, no device, no other name.
shape_ok() {
	[ -f "$1/caddy.json" ] && [ ! -L "$1/caddy.json" ] && [ -f "$1/client-ca.crt" ] && [ ! -L "$1/client-ca.crt" ] &&
		[ -d "$1/pins" ] && [ ! -L "$1/pins" ] || return 1
	unexpected=$(cd "$1" && find . -mindepth 1 | while IFS= read -r entry; do
		case "$entry" in
		./caddy.json | ./client-ca.crt | ./pins) ;;
		./pins/*.pem)
			name=${entry#./pins/}
			case "$name" in
			*[!A-Za-z0-9._-]* | .*) echo "$entry" ;;
			*) [ -f "$entry" ] && [ ! -L "$entry" ] || echo "$entry" ;;
			esac
			;;
		*) echo "$entry" ;;
		esac
	done) || return 1
	[ -z "$unexpected" ]
}

# evaluate <copy>: one evaluation, its result on standard output: `allow <digest> [copied]` or
# `deny <reason>`. With `copy`, the source is copied to RUN/next and its copy checked too.
evaluate() {
	record=$(head -c 200 "$GATE/state" 2>/dev/null) || {
		echo "deny unreadable"
		return 0
	}
	case "$record" in
	"open sha256:"* | "verify sha256:"*) ;;
	closed) echo "deny closed"; return 0 ;;
	*) echo "deny invalid"; return 0 ;;
	esac
	wanted=${record#* }
	case "$wanted" in
	sha256:[0-9a-f]*) [ "${#wanted}" = 71 ] || { echo "deny invalid"; return 0; } ;;
	*) echo "deny invalid"; return 0 ;;
	esac
	case "${wanted#sha256:}" in *[!0-9a-f]*) echo "deny invalid"; return 0 ;; esac
	shape_ok "$SOURCE" || { echo "deny shape"; return 0; }
	[ "$(digest_of "$SOURCE")" = "$wanted" ] || { echo "deny mismatch"; return 0; }
	if [ "$1" = copy ]; then
		rm -rf -- "$RUN/next" && mkdir -m 700 -- "$RUN/next" "$RUN/next/pins" &&
			cp -- "$SOURCE/caddy.json" "$SOURCE/client-ca.crt" "$RUN/next/" || { echo "deny copy"; return 0; }
		for pin in "$SOURCE"/pins/*.pem; do
			[ -e "$pin" ] || continue
			cp -- "$pin" "$RUN/next/pins/" || { echo "deny copy"; return 0; }
		done
		shape_ok "$RUN/next" && [ "$(digest_of "$RUN/next")" = "$wanted" ] || { echo "deny copy"; return 0; }
		echo "allow $wanted copied"
		return 0
	fi
	echo "allow $wanted"
}

if [ "${1-}" = --evaluate ]; then
	evaluate "${2-read}"
	exit 0
fi

if [ "${1-}" = --check ]; then
	current=$(now) || exit 1
	passed=$(reading "$RUN/heartbeat") && [ $((current - passed)) -le "$HEARTBEAT_BOUND" ] || {
		echo "unhealthy: the guard has not completed a pass for more than three seconds"
		exit 1
	}
	listener=$(cat "$RUN/listener.pid" 2>/dev/null) || listener=""
	if alive "$listener"; then
		lease=$(reading "$RUN/lease") && [ $((current - lease)) -le "$LEASE_BOUND" ] || {
			echo "unhealthy: the listener runs on a stale lease"
			exit 1
		}
	fi
	exit 0
fi

mkdir -p -- "$RUN" || exit 70
renewed=0
evaluator=""
evaluator_began=0
stopping_since=""
said=""
say() {
	[ "$1" = "$said" ] && return 0
	said=$1
	echo "remote-guard: $1" >&2
}

while :; do
	began=$(now) || began=""
	listener=$(cat "$RUN/listener.pid" 2>/dev/null) || listener=""
	running=0
	alive "$listener" && running=1
	result="deny busy"
	if [ -n "$evaluator" ] && alive "$evaluator" && [ -n "$began" ] &&
		[ $((began - evaluator_began)) -ge "$STUCK_BOUND" ]; then
		kill -9 "-$evaluator" 2>/dev/null
		say "an evaluation was stuck for ten seconds, and is killed"
	fi
	if [ -n "$began" ] && ! alive "$evaluator"; then
		[ -z "$evaluator" ] || wait "$evaluator" 2>/dev/null
		rm -f -- "$RUN/evaluation" "$RUN/evaluation.next"
		mode=read
		[ "$running" = 1 ] || mode=copy
		# A session of its own, so a stuck one is killed with everything it started.
		setsid sh "$0" --evaluate "$mode" >"$RUN/evaluation.next" </dev/null &
		evaluator=$!
		evaluator_began=$began
		waited=0
		while [ "$waited" -lt 10 ]; do
			if ! alive "$evaluator"; then
				wait "$evaluator" 2>/dev/null
				evaluator=""
				mv -f "$RUN/evaluation.next" "$RUN/evaluation" 2>/dev/null
				break
			fi
			sleep 0.05
			waited=$((waited + 1))
		done
		if [ -z "$evaluator" ] && [ -s "$RUN/evaluation" ]; then
			result=$(cat "$RUN/evaluation")
		elif [ -z "$evaluator" ]; then
			result="deny failed"
		else
			result="deny slow"
		fi
	fi
	finished=$(now) || finished=""
	# The bound: an evaluation that began after the previous renewal, and finished within it.
	if [ -n "$began" ] && [ -n "$finished" ] && [ "$began" -ge "$renewed" ] &&
		[ $((finished - began)) -gt "$EVALUATION_BOUND" ]; then
		result="deny slow"
	fi
	[ -n "$began" ] && [ "$began" -ge "$renewed" ] || result="deny clock"
	case "$result" in
	"allow "*)
		wanted=${result#allow }
		wanted=${wanted%% *}
		if [ "$running" = 1 ] && [ "$(cat "$RUN/active.digest" 2>/dev/null)" != "$wanted" ]; then
			# Another configuration than the record's: stopped, and started again from a new copy.
			result="deny replaced"
		elif [ "$running" = 0 ]; then
			case "$result" in
			*" copied")
				rm -rf -- "$RUN/active" && mv -- "$RUN/next" "$RUN/active" &&
					printf '%s\n' "$wanted" >"$RUN/active.digest" || result="deny copy"
				;;
			*) result="deny copy" ;;
			esac
		fi
		;;
	esac
	case "$result" in
	"allow "*)
		# The lease names the moment this evaluation began.
		moment "$began" "$RUN/lease"
		renewed=$finished
		stopping_since=""
		[ "$running" = 1 ] || : >"$RUN/start"
		say "open: the record names this configuration; the lease is renewed"
		;;
	*)
		rm -f -- "$RUN/start"
		if [ "$running" = 1 ]; then
			if [ -z "$stopping_since" ]; then
				kill -TERM "$listener" 2>/dev/null
				stopping_since=${finished:-0}
			elif [ -n "$finished" ] && [ $((finished - stopping_since)) -ge "$STOP_GRACE" ]; then
				kill -KILL "$listener" 2>/dev/null
			fi
		else
			stopping_since=""
		fi
		say "closed (${result#deny }): no lease, and the listener is stopped"
		;;
	esac
	[ -z "$finished" ] || moment "$finished" "$RUN/heartbeat"
	# The next pass begins one second after this one began.
	elapsed=0
	[ -z "$began" ] || [ -z "$finished" ] || elapsed=$((finished - began))
	rest=$((PASS - elapsed))
	[ "$rest" -gt 5 ] || rest=5
	sleep "$((rest / 100)).$(printf '%02d' $((rest % 100)))"
done
