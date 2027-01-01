#!/usr/bin/env bash
# Tests the installer, deploy/ekklesia-install (ADR 0102 slice S1), on this Docker daemon, against
# disposable instances that exist only for this run. CI runs it; it is safe on a workstation.
#
#   bash scripts/test-installer.sh
#   EKKLESIA_INSTALLER_PART=builder bash scripts/test-installer.sh   # one part only
#
# It tests the COMMITTED state of this checkout: a shallow clone of HEAD is what the installer runs
# from and builds, exactly as an operator's clean checkout would be. Uncommitted changes are not tested.
#
# The installer runs on a Docker host, as root, and hands the daemon the paths it writes. Here it runs
# in a harness container (scripts/installer-harness.Dockerfile) with the Docker socket and a staging
# directory under the Docker host's /tmp mounted at the same path the daemon sees, so that holds on a
# workstation and inside a CI job container alike. Every helper that needs root on those paths is in
# scripts/lib/installer-test-host.sh.
#
# What it proves (ADR 0102 S1's acceptance, and the owner's S1b list):
#   - refusals before anything is made: unknown or malformed answers, a rollback with nothing to roll back,
#     Compose older than 2.24 (with a stub CLI reporting each version), a checkout with uncommitted
#     changes, and a directory, volume or backup service network the installer did not create (it
#     never adopts one);
#   - one instance killed at every step, at the points a step can be interrupted (before it acts, in
#     the middle of writing a file, after it acted but before it was recorded), and once by its own
#     process id while Compose starts the services, re-run each time until it reaches Doctor with
#     every required check passing; the lock is free straight after the kill;
#   - a re-run then changes nothing: every file, mode, owner and digest, and every container;
#   - a second, uninterrupted instance beside it reaches the same state and the same Doctor result;
#   - the superuser has no network password anywhere, the backup role dumps the database and reaches
#     no other database, no container running Ekklesia's code holds its credential, every service runs
#     under its limit (one overridden), and no generated secret appears in any output, the record, the
#     answers, the logs or the settings. Memory peaks under the limits are printed;
#   - storage encryption is inspected on every run and reported, never required (ADR 0102 §16): the
#     record, status, Doctor and the report agree, and the report reaches migrate and api alone, read-only,
#     with no path or storage identity in it; an operator's verification needs its command and a
#     location this host could judge, is never applied over an inspection that failed or for another
#     installation, is kept void once void, and is revoked only by its command; a transition killed
#     part way leaves the report saying nothing of storage encryption until one completes; an
#     installation from before the report gains it with only api recreated (ADR 0130);
#   - discard refuses a mistyped name and a run without one, refuses when a credential is missing,
#     works after an install interrupted at three points, leaves nothing behind and the other instance
#     untouched, and refuses once an owner exists;
#   - an existing Cloudflare Tunnel (PROXY=tunnel, ADR 0113), with TEST-ONLY tokens and a stand-in
#     connector, never Cloudflare: its token file checked through its descriptor and never printed;
#     nothing published before the owner, then publish last; the pinned cloudflared offline under the
#     service's exact flags; on the deployed gate, held connections ended within 2 s of each closing and
#     within 12 s of the guard's last renewal (measured and printed), the gate's watchdog, restarts, the
#     host binding, interrupted runs, tunnel-remove, tunnel-provision and discard; and installations
#     from before part 2b taking the new steps as no-ops;
#   - a tunnel the installer makes (TUNNEL=managed, ADR 0109), through a TEST-ONLY fake of Cloudflare's
#     API, never Cloudflare: its token file checked through its descriptor and never printed; status 4
#     with no remote call while the administrative token is missing; another account's zone refused
#     before any change; the client killed after a creation or before its ingress write, and the
#     installer killed before storing the connector token, each run after resuming with one tunnel in
#     all; the routes the catch-all rule alone and the path open through the gate, nothing public; a
#     re-run reading it back and changing nothing; drift refused, repairing nothing; publication: status
#     4 without the token naming the host names that remain, nothing published without a connected
#     connector (a stand-in in the connector's place), an unexpected replica or a foreign record
#     refused, changing nothing; a publication killed part way reported as 1 of 2 and resumed; the
#     routes one rule per host name to the gate over verified HTTPS, one proxied CNAME per host name;
#     re-runs reading it back with the token and saying Cloudflare was not re-read without it; a record
#     changed outside it refused as drift; discard refused while the ledger records the tunnel, and its
#     cleanup record with LEAVE_CLOUDFLARE_RESOURCES; tunnel-remove needing the token and the tunnel's
#     name, stopping before the tunnel while a connector is listed (closing, nothing disconnected), then
#     complete, and no remote call after; tunnel-provision making generation 2 at Cloudflare once the
#     first is taken down, then published, its records naming the new tunnel alone; a cloned host (its
#     state directory copied) given no token, install and tunnel-remove refused with no remote call,
#     and tunnel-provision deleting no tunnel while the original's connector is listed, then binding
#     the clone with generation 3; tunnel-remove killed at each point after the fence, then the gate,
#     the routing service, the guard, the connector and Docker restarted, the path staying closed; and a
#     binding to another host refusing the connector its token, also after Docker restarted;
#   - a proxy on another machine (PROXY_LISTEN, ADR 0104 §13, ADR 0114), with stand-in sources holding
#     TEST-ONLY documentation addresses inside the test's own containers, never a firewall change: the
#     refusals of ADR 0114 §2; one binding on exactly PROXY_LISTEN; closed until the attended check;
#     verify-source end to end (the listener names the stand-in's own address whatever X-Forwarded-For
#     says, an unlisted stand-in is refused at the handshake with a valid certificate), failing and
#     interrupted; this host refused at the handshake through the published port; held connections
#     ended within 3 s of closed, a hung guard and a killed enforcer (measured and printed); a re-run
#     changing nothing; restarts; revocation; V1's Docker version and networking changes; and a renewal
#     of the routing service's certificate served by the listener too before it counts as done;
#   - the managed proxy (PROXY=caddy, ADR 0112), against Pebble and its DNS stand-in on this runner, never
#     Let's Encrypt or a real domain, from a test source whose ACME endpoint names them: LISTEN_ADDRESS'
#     refusals, a port already held among them; before publish only challenges on port 80 and nothing on
#     443, a failed attempt named in plain words; publish waiting for the certificates and checking them
#     from storage and through the listener; a re-run changing nothing; the attended client-address
#     check (ADR 0126) against a stand-in second machine with a TEST-ONLY documentation address, passing
#     and holding through a restart, failing when it saw only this host or on a mistyped address, cut
#     off (its route ending on its own at its end, then removed by the next install run), and made
#     stale by Docker's version and an interface;
#     renewal without a restart; and an expired certificate kept in service as it is;
#   - its DNS-01 (CERTIFICATES=dns-01), in private mode with a delegated challenge zone, through the
#     suite's TEST-ONLY DNS provider and a test DNS server (BIND) on this runner, never Cloudflare: the
#     token file's checks, an invalid replacement changing nothing, a token the provider refuses named
#     at once while the certificates keep serving, a corrected one renewing them; nothing on port 80 or
#     443 before publish; the token in the routing service alone and in no log; the build recorded; and
#     the production build (Cloudflare's module) checked offline with a dummy token;
#   - its own site CA (CERTIFICATES=private-ca), in private mode, never any outside CA: refused on a
#     public path; the site CA name-constrained, critically, to exactly the host names, OpenSSL refusing
#     a certificate from it for another name; its key in no container, configuration, record or log;
#     nothing on port 80 or 443 before publish; `site-ca export` writing the public certificate alone,
#     with its fingerprint; the sites served with the site certificate, verified against the exported
#     CA alone; a re-run changing nothing; the site certificate renewed and served again; and another
#     mode refused;
#   - an address-only trial (ADDRESS_ONLY=yes, ADR 0125), reached by its address alone: a host name
#     refused with it; the site CA permitting that one address and no host name, OpenSSL refusing a
#     certificate from it for another address or a host name; the trial marked as one in the install
#     run and status; exactly three ports published; the Dashboard and the API at https://<address>,
#     verified by curl and Node against the exported site CA alone, port 80 redirecting; and a signed
#     link to an object, from Core's own storage provider, fetched through the storage port, refused
#     once edited, and served sandboxed.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"
# shellcheck source=scripts/lib/listing.sh
source "$repository_root/scripts/lib/listing.sh"

# The suite has six parts, which CI runs as parallel jobs (`installer-part`), each on its own runner
# and its own Docker daemon. Each part makes every instance it uses itself:
#   lifecycle  the refusals; instance A killed at every step and re-run; B beside A; credentials and
#              limits; discard (B and C); and the damaged installation E, with A's owner last;
#   builder    the image builder (F and G), and a proxy on this host (H and K), with H's certificates;
#   tunnel     an existing Cloudflare Tunnel (T and U, and H, made again here when the builder part
#              does not run);
#   managed    a tunnel the installer makes (N), against a fake of Cloudflare's API;
#   remote     a proxy on another machine (H, made again here when the builder part does not run),
#              and the managed proxy (P);
#   releases   a disposable GitHub, release composition (R), first modules and first use (M), and
#              networking (X, Y and M through their proxies).
# EKKLESIA_INSTALLER_PART names one; unset, or `all`, runs every part in one run, in the order below.
part="${EKKLESIA_INSTALLER_PART:-all}"
case "$part" in
all | lifecycle | builder | tunnel | managed | remote | releases) ;;
*)
  echo "test-installer: EKKLESIA_INSTALLER_PART must be all, lifecycle, builder, tunnel, managed, remote or releases." >&2
  exit 2
  ;;
esac
# runs_part <part>: whether this run proves that part. Its blocks below are deliberately not indented,
# so the sections inside them keep their lines.
runs_part() { [[ "$part" == all || "$part" == "$1" ]]; }

# Unique per invocation, and findable by run and job if this script is killed before its trap runs
# (scripts/lib/ci-project.sh, scripts/ci-sweep.sh). Each instance's Compose project is this name with
# a suffix, so it carries the same prefix; what is started outside Compose carries EKKLESIA_CI_LABEL.
project="$(ci_project_name installer)"
base="${project#ekklesia-}"
stage="/tmp/${project}"
postgres_image="$(sed -n 's/^[[:space:]]*image: \(postgres:[^[:space:]]*\)$/\1/p' deploy/compose.yaml | head -1)"
harness_image="${project}:harness"
label=(--label "${EKKLESIA_CI_LABEL}=${project}")
socket=/var/run/docker.sock
if [[ "${DOCKER_HOST:-}" == unix://* ]]; then socket="${DOCKER_HOST#unix://}"; fi

a="${base}-a"
b="${base}-b"
c="${base}-c"
d="${base}-d"
e="${base}-e"
f="${base}-f"
g="${base}-g"
m="${base}-m"
r="${base}-r"
x="${base}-x"
y="${base}-y"
# PROXY=other's two installations, on two groups (ADR 0104 §12).
h="${base}-h"
k="${base}-k"
h_group=4242
k_group=4343
# PROXY=tunnel's two, each an existing Cloudflare Tunnel's (ADR 0113): T published, U discarded.
t="${base}-t"
u="${base}-u"
# PROXY=tunnel with a tunnel the installer makes (ADR 0109), against a fake of Cloudflare's API.
n="${base}-n"
# PROXY=caddy's three, the managed proxy (ADR 0112): P by HTTP-01 and Q by DNS-01, from a test ACME
# server; V by its own site CA (private-ca).
p="${base}-p"
q="${base}-q"
v="${base}-v"
# ADDRESS_ONLY=yes, a trial reached by its address alone (ADR 0125).
w="${base}-w"
instances=("$a" "$b" "$c" "$d" "$e" "$f" "$g" "$h" "$k" "$m" "$n" "$p" "$q" "$r" "$t" "$u" "$v" "$w" "$x" "$y")
# The builders the installer creates (named, so a CI sweep finds them by this run's prefix): the shared
# one, one too small to build with, and one a test plants without the installer's mark.
builder="${project}-b"
small_builder="${project}-s"
foreign_builder="${project}-f"
other_root_builder="${project}-r"
orphan_builder="${project}-o"
interrupt_builder="${project}-i"
unused_builder="${project}-u"
# One letter each: a run's project name can be 58 characters in CI, and a builder's name at most 63.
for name in "$builder" "$small_builder" "$foreign_builder" "$other_root_builder" "$orphan_builder" \
  "$interrupt_builder" "$unused_builder"; do
  ((${#name} <= 63)) || { echo "test-installer: builder name ${name} is longer than 63 characters." >&2; exit 1; }
done
# The test's GitHub (scripts/lib/installer-github.ts): its image, built here and removed at the end.
github_image="${project}:github"
github_built=0
etc_root="${stage}/etc"
state_root="${stage}/state"
# PROXY=other's state root. Short, as an operator's would be: the routing socket's path must fit in a
# Unix socket's 107 bytes, and the stage's path, with a CI run's long project name, would not. The
# harness sees it at the same path, as it sees the stage.
short_root="/tmp/eki-$(printf '%s' "$project" | sha256sum | cut -c1-10)"
short_state_root="${short_root}/s"
started="$(date +%s)"
runs=0
harness_built=0
# TEST-ONLY addresses this run added to the loopback interface (add_listen_address), removed by cleanup.
listen_addresses=()
# TEST-ONLY networks of this host's own (add_own_network), removed by cleanup.
own_networks=()

step() { echo "==> $*"; }
pass() { echo "ok   $*"; }
fail() {
  echo "test-installer: $*" >&2
  exit 1
}

cleanup() {
  local status=$? instance address
  trap - EXIT INT TERM
  # Exactly this run's instances: their Compose projects, and the images the installer built for them.
  for instance in "${instances[@]}"; do
    docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" |
      xargs -r docker rm --force --volumes >/dev/null 2>&1 || status=1
    # What the installer starts outside Compose: a proxy on another machine's verification container.
    docker ps --all --quiet --filter "label=org.ekklesia.install.project=ekklesia-${instance}" |
      xargs -r docker rm --force --volumes >/dev/null 2>&1 || status=1
    docker network ls --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" |
      xargs -r docker network rm >/dev/null 2>&1 || status=1
    docker volume ls --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" |
      xargs -r docker volume rm --force >/dev/null 2>&1 || status=1
    docker image ls --quiet --filter "label=org.ekklesia.install.project=ekklesia-${instance}" | sort -u |
      xargs -r docker image rm --force >/dev/null 2>&1 || status=1
  done
  # What this script started itself.
  docker ps --all --quiet --filter "label=${EKKLESIA_CI_LABEL}=${project}" |
    xargs -r docker rm --force --volumes >/dev/null 2>&1 || true
  docker volume ls --quiet --filter "label=${EKKLESIA_CI_LABEL}=${project}" |
    xargs -r docker volume rm --force >/dev/null 2>&1 || true
  # The staging directory holds root-owned keys and secrets: removed as root, by the image that made it.
  for name in "$builder" "$small_builder" "$foreign_builder" "$other_root_builder" "$orphan_builder" \
    "$interrupt_builder" "$unused_builder"; do
    docker rm --force "buildx_buildkit_${name}0" >/dev/null 2>&1 || true
    docker volume rm --force "buildx_buildkit_${name}0_state" >/dev/null 2>&1 || true
  done
  docker run --rm --network none "${label[@]}" -v /tmp:/host-tmp --entrypoint rm "$postgres_image" \
    -rf "/host-tmp/${project}" "/host-tmp/${short_root#/tmp/}" >/dev/null 2>&1 || status=1
  docker network ls --quiet --filter "label=${EKKLESIA_CI_LABEL}=${project}" |
    xargs -r docker network rm >/dev/null 2>&1 || true
  # The addresses before the harness image, which removes them.
  for address in "${listen_addresses[@]}"; do
    docker run --rm --network host --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint ip "$harness_image" \
      addr del "${address}/32" dev lo >/dev/null 2>&1 || status=1
  done
  for address in "${own_networks[@]}"; do
    docker run --rm --network host --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint ip "$harness_image" \
      link del "$address" >/dev/null 2>&1 || status=1
  done
  if ((harness_built)); then
    docker image rm --force "$harness_image" >/dev/null 2>&1 || true
  fi
  if ((github_built)); then
    docker image rm --force "$github_image" >/dev/null 2>&1 || true
  fi
  echo "test-installer: part ${part} finished in $(($(date +%s) - started)) s, status ${status}."
  exit "$status"
}
trap cleanup EXIT INT TERM

# hrun <command...>: in the harness, as root, on the daemon's paths. EKKLESIA_INSTALL_FAULT from
# `fault`, when set, and any further variables from `caller_environment` (`-e NAME=value` pairs). On
# the Docker host's network, the view an installer on the host has (buildx fetches registry tokens on
# the client's side of the build); while the release and module tests run, on the test GitHub's
# network instead, where GitHub's names are that GitHub's (ADR 0108 §15). With the Docker host's own
# machine id, as an installer on that host reads it.
caller_environment=()
harness_mounts=(--mount type=bind,source=/etc/machine-id,target=/etc/machine-id,readonly)
harness_network=host
# The checkout the installer runs from: the commit under test, or the release section's own clone.
harness_checkout="${stage}/src"
hrun() {
  docker run --rm -i --network "$harness_network" "${label[@]}" \
    -v "${socket}:/var/run/docker.sock" -v "${stage}:${stage}" -v "${short_root}:${short_root}" -w "$harness_checkout" \
    -e EKKLESIA_INSTALL_FAULT="${fault:-}" -e EKKLESIA_CI_LABEL="$EKKLESIA_CI_LABEL" \
    -e EKKLESIA_TEST_PROJECT="$project" -e RUN_LOG="${run_log:-/dev/null}" \
    "${harness_mounts[@]}" "${caller_environment[@]}" "$harness_image" "$@"
}

host() { hrun bash scripts/lib/installer-test-host.sh "$@"; }

# installer <name> <expected status> <arguments...>: runs it, keeps its output in the stage (where the
# leak check reads it), and sets `output`.
installer() {
  local name="$1" expected="$2" status=0
  shift 2
  runs=$((runs + 1))
  run_log="${stage}/runs/$(printf '%03d' "$runs")-${name}.log"
  # No password on standard input, unless installer_with_password gives one (ADR 0102 §8).
  output="$(hrun bash -c 'deploy/ekklesia-install "$@" 2>&1 <"${INSTALLER_INPUT:-/dev/null}" | tee "$RUN_LOG"; exit "${PIPESTATUS[0]}"' installer "$@" </dev/null)" ||
    status=$?
  run_log=""
  if [[ "$status" != "$expected" ]]; then
    printf '%s\n' "$output" | tail -n 40 >&2
    fail "${name}: the installer exited ${status}, not ${expected}."
  fi
}

# installer_with_password <name> <expected status> <password> <arguments...>: as installer, with the
# password on the installer's standard input, as an unattended operator gives it (ADR 0102 §8).
installer_with_password() {
  local name="$1" expected="$2" password="$3" status=0
  shift 3
  runs=$((runs + 1))
  run_log="${stage}/runs/$(printf '%03d' "$runs")-${name}.log"
  output="$(printf '%s' "$password" |
    hrun bash -c 'deploy/ekklesia-install "$@" 2>&1 | tee "$RUN_LOG"; exit "${PIPESTATUS[0]}"' installer "$@")" ||
    status=$?
  run_log=""
  if [[ "$status" != "$expected" ]]; then
    printf '%s\n' "$output" | tail -n 40 >&2
    fail "${name}: the installer exited ${status}, not ${expected}."
  fi
}

expect_output() { # expect_output <description> <fixed text>
  grep -qF -- "$2" <<<"$output" || {
    printf '%s\n' "$output" | tail -n 20 >&2
    fail "$1: the output does not say '$2'."
  }
}

# expect_verified_again <description> <steps>: the run in $output took every step, and every step but
# <steps> (in their order) said "done, and verified again". Counted from the run, so a step added later
# needs no change here.
expect_verified_again() {
  local headers total others
  headers="$(grep -E '^==> \[[0-9]+/[0-9]+\] [a-z-]+: ' <<<"$output" || true)"
  total="$(sed -n -E '1s/^==> \[[0-9]+\/([0-9]+)\].*/\1/p' <<<"$headers")"
  [[ -n "$total" && "$(wc -l <<<"$headers")" == "$total" ]] || {
    printf '%s\n' "$output" | tail -n 20 >&2
    fail "$1: the run did not take every step."
  }
  others="$(grep -v ': done, and verified again$' <<<"$headers" |
    sed -E 's/^==> \[[0-9]+\/[0-9]+\] ([a-z-]+): .*/\1/' | paste -sd ' ' -)"
  [[ "$others" == "$2" ]] || {
    printf '%s\n' "$headers" >&2
    fail "$1: every step but ${2} should have been verified again; these were not: ${others:-none}."
  }
}

# steps_acted: the steps the last installer run acted in, in order, instead of verifying them again.
steps_acted() {
  { grep '^==> \[' <<<"$output" | grep -v ': done, and verified again$' |
    sed 's/^==> \[[^]]*\] \([a-z-]*\):.*$/\1/' | paste -sd ' ' -; } || true
}
# fail_acted <message>: fails, naming the steps the last run acted in, after what it noted.
fail_acted() {
  grep '^ekklesia-install: ' <<<"$output" >&2 || true
  fail "$1: the run acted in $(steps_acted)."
}

put() { # put <path in stage> : stdin, mode 600, root-owned
  hrun sh -c 'umask 077; cat >"$1"' put "$1"
}

answers_for() { # answers_for <instance> [extra lines]
  printf 'INSTANCE=%s\nHOSTNAME=%s.installer.test\nSTORAGE_HOSTNAME=storage.%s.installer.test\n' "$1" "$1" "$1"
  printf 'ETC_ROOT=%s\nSTATE_ROOT=%s\nCONFIRM_MIGRATIONS=yes\n' "$etc_root" "$state_root"
  printf 'COMPOSITION=development\nBUILDER=%s\nOWNER_EMAIL=owner@%s.installer.test\n' "$builder" "$1"
  printf '%s' "${2:-}"
}

# other_answers <instance> <group> [extra lines]: PROXY=other, on the short state root.
other_answers() {
  answers_for "$1" "PROXY=other"$'\n'"PROXY_GROUP=$2"$'\n'"${3:-}" | sed "s#^STATE_ROOT=.*#STATE_ROOT=${short_state_root}#"
}
endpoint_of() { printf '%s/.routing/%s' "$short_state_root" "$1"; }
image_of() {
  docker image ls --filter "label=org.ekklesia.install.instance=$1" --format '{{.Repository}}:{{.Tag}}' | head -n 1
}

# The facts a re-run must leave exactly as they were. [state root]: one other than the stage's.
instance_state() {
  local instance="$1" id
  host tree "${etc_root}/${instance}"
  host tree "${2:-$state_root}/${instance}"
  for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}"); do
    docker inspect --format '{{.Name}} {{.Id}} {{.State.StartedAt}} {{.RestartCount}}' "$id"
  done | sort
  docker volume ls --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" | sort
}

nothing_left_of() {
  local instance="$1"
  [[ -z "$(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}")" ]] &&
    [[ -z "$(docker volume ls --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}")" ]] &&
    [[ -z "$(docker network ls --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}")" ]] &&
    hrun sh -c 'for path in "$1/$3" "$2/$3" "$1/.$3.installing" "$2/.$3.installing" \
      "$1/.$3.docker-work"; do
      if [ -e "$path" ]; then exit 1; fi
    done
    # The lock file stays, empty: removing it while holding its lock could let two runs both hold it.
    [ -f "$1/.$3.lock" ] && [ ! -s "$1/.$3.lock" ]' check "$etc_root" "$state_root" "$instance"
}

# --- Setup ---------------------------------------------------------------------------------------

step "Building the harness and staging the commit under test"
docker build --quiet "${label[@]}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" \
  --tag "$harness_image" - <scripts/installer-harness.Dockerfile >/dev/null
harness_built=1
docker run --rm --network none "${label[@]}" -v /tmp:/host-tmp --entrypoint mkdir "$postgres_image" \
  -p "/host-tmp/${project}/src" "/host-tmp/${project}/runs" "/host-tmp/${project}/answers"
clone="$(mktemp -d)"
git clone --quiet --depth 1 "file://${repository_root}" "$clone/src"
revision="$(git -C "$clone/src" rev-parse HEAD)"
[[ "$revision" == "$(git rev-parse HEAD)" ]] || fail "the clone is not at this checkout's HEAD."
[[ -z "$(git status --porcelain)" ]] || echo "test-installer: note: uncommitted changes are not tested; HEAD is."
tar -C "$clone/src" -cf - . | hrun tar -xpf - -C "${stage}/src"
rm -rf "$clone"
pass "the harness runs $(hrun docker compose version --short | head -1) against this daemon; testing ${revision}"

# The roots exist already, with a mode the installer would never choose: it must leave them exactly
# as they are, as it must a manual installation's /etc/ekklesia.
hrun install -d -m 711 "$etc_root" "$state_root"
roots_before="$(hrun stat -c '%a %U:%G %n' "$etc_root" "$state_root")"

# CI only (#117): the installer's BuildKit builders pull their base images themselves, past the
# daemon's Docker Hub mirror (scripts/ci-docker-hub-mirror.sh, which sets this). buildx reads a
# default BuildKit configuration from the installer's BUILDX_CONFIG, `<ETC_ROOT>/.buildx`, when it
# creates a builder, so this gives them the same mirror. Images stay pinned by digest, BuildKit falls
# back to Docker Hub, and the installer does exactly what it does for an operator.
if [[ -n "${EKKLESIA_TEST_REGISTRY_MIRROR:-}" ]]; then
  [[ "$EKKLESIA_TEST_REGISTRY_MIRROR" =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9](:[0-9]+)?$ ]] ||
    fail "EKKLESIA_TEST_REGISTRY_MIRROR must be a registry host name."
  hrun install -d -m 700 "${etc_root}/.buildx"
  printf '[registry."docker.io"]\n  mirrors = ["%s"]\n' "$EKKLESIA_TEST_REGISTRY_MIRROR" |
    put "${etc_root}/.buildx/buildkitd.default.toml"
  pass "the installer's builders pull Docker Hub images through ${EKKLESIA_TEST_REGISTRY_MIRROR} first (#117)"
fi

answers_for "$a" | put "${stage}/answers/a.env"
answers_for "$b" "LIMIT_API_MEMORY=896M"$'\n' | put "${stage}/answers/b.env"
answers_for "$c" | put "${stage}/answers/c.env"
answers_for "$c" | grep -v '^CONFIRM_MIGRATIONS=' | put "${stage}/answers/c-unconfirmed.env"
answers_for "$c" | sed 's/^CONFIRM_MIGRATIONS=.*/CONFIRM_MIGRATIONS=no/' | put "${stage}/answers/c-declined.env"
answers_for "$d" | put "${stage}/answers/d.env"
answers_for "$e" | put "${stage}/answers/e.env"
answers_for "$f" "BUILDER=${foreign_builder}"$'\n' | sed "/^BUILDER=${builder}\$/d" | put "${stage}/answers/f-foreign.env"
answers_for "$f" "BUILDER=${small_builder}"$'\n'"BUILD_MEMORY=256M"$'\n' | sed "/^BUILDER=${builder}\$/d" |
  put "${stage}/answers/f-small.env"
answers_for "$f" "BUILDER=${small_builder}"$'\n'"BUILD_MEMORY=4G"$'\n' | sed "/^BUILDER=${builder}\$/d" |
  put "${stage}/answers/f-small-replaced.env"
answers_for "$f" "BUILDER=${other_root_builder}"$'\n' | sed "/^BUILDER=${builder}\$/d" | put "${stage}/answers/f-other-root.env"
answers_for "$f" "BUILDER=${orphan_builder}"$'\n' | sed "/^BUILDER=${builder}\$/d" | put "${stage}/answers/f-orphan.env"
answers_for "$f" | put "${stage}/answers/f.env"
answers_for "$f" "BUILDER=${interrupt_builder}"$'\n' | sed "/^BUILDER=${builder}\$/d" | put "${stage}/answers/f-interrupt.env"
answers_for "$g" "BUILDER=${interrupt_builder}"$'\n'"BUILD_MEMORY=3G"$'\n' | sed "/^BUILDER=${builder}\$/d" |
  put "${stage}/answers/g-interrupt.env"

if runs_part lifecycle; then

# --- Refusals before anything is made ------------------------------------------------------------

step "Refusals before anything is made"
{
  answers_for "$d"
  echo "POSTGRES_PASSWORD=not-a-question"
} | put "${stage}/answers/unknown-key.env"
installer unknown-key 1 install --answers "${stage}/answers/unknown-key.env"
expect_output "an unknown answer" "POSTGRES_PASSWORD is not a question this installer asks"
answers_for "$d" | sed 's/^HOSTNAME=.*/HOSTNAME=not_a_host/' | put "${stage}/answers/bad-host.env"
installer bad-hostname 1 install --answers "${stage}/answers/bad-host.env"
expect_output "a malformed host name" "HOSTNAME must be a fully qualified host name"
grep -qF "not_a_host" <<<"$output" && fail "the refusal repeats the answer it refused."
pass "unknown and malformed answers are refused, without repeating the value"

# network_refusal <name> <expected text> <answer>...: instance D, with the networking answers given.
network_refusal() {
  local name="$1" text="$2"
  shift 2
  answers_for "$d" "$(printf '%s\n' "$@")"$'\n' | put "${stage}/answers/net-${name}.env"
  installer "net-${name}" 1 install --answers "${stage}/answers/net-${name}.env"
  expect_output "$name" "$text"
  hrun test ! -e "${etc_root}/${d}" || fail "the refused ${name} install made a directory."
}
network_refusal caddy-certificates "CERTIFICATES is required" PROXY=caddy PRIVATE=no \
  "PUBLIC_HOSTNAMES=${d}.installer.test storage.${d}.installer.test"
network_refusal caddy-private "CERTIFICATES=http-01 needs Let's Encrypt to reach this host on port 80, which private mode refuses" \
  PROXY=caddy CERTIFICATES=http-01
network_refusal caddy-dns "DNS_PROVIDER is required" PROXY=caddy CERTIFICATES=dns-01
network_refusal caddy-private-ca "CERTIFICATES=private-ca is for private installations alone (PRIVATE=yes, ADR 0112 §3a)" \
  PROXY=caddy CERTIFICATES=private-ca PRIVATE=no "PUBLIC_HOSTNAMES=${d}.installer.test storage.${d}.installer.test"
network_refusal caddy-elsewhere "CERTIFICATES is only for PROXY=caddy" PROXY=existing CERTIFICATES=http-01
network_refusal caddy-address-elsewhere "LISTEN_ADDRESS is only for PROXY=caddy" PROXY=existing LISTEN_ADDRESS=192.0.2.10
network_refusal tunnel-kind "TUNNEL is required" PROXY=tunnel PRIVATE=no
network_refusal tunnel-managed "CLOUDFLARE_ACCOUNT_ID is required" PROXY=tunnel TUNNEL=managed PRIVATE=no
network_refusal tunnel-private "PROXY=tunnel makes the installation public through Cloudflare, so it cannot be PRIVATE=yes" \
  PROXY=tunnel TUNNEL=existing PRIVATE=yes
network_refusal tunnel-elsewhere "TUNNEL is only for PROXY=tunnel." PROXY=existing TUNNEL=existing
network_refusal tunnel-no-token "TUNNEL_TOKEN_FILE is required" PROXY=tunnel TUNNEL=existing PRIVATE=no \
  "PUBLIC_HOSTNAMES=${d}.installer.test storage.${d}.installer.test"
network_refusal other-group-elsewhere "PROXY_GROUP is only for PROXY=other" PROXY=existing PROXY_GROUP=4242
network_refusal other-root-group "PROXY_GROUP cannot be root's group" PROXY=other PROXY_GROUP=0
network_refusal other-no-group "PROXY_GROUP is required" PROXY=other
network_refusal dashboard-same "DASHBOARD_HOSTNAME is only for ORIGINS=split" "DASHBOARD_HOSTNAME=dashboard.${d}.installer.test"
network_refusal dashboard-taken "DASHBOARD_HOSTNAME must differ from HOSTNAME and STORAGE_HOSTNAME" ORIGINS=split \
  "DASHBOARD_HOSTNAME=${d}.installer.test"
network_refusal public-unauthorized "makes the installation public. Authorize that by setting PUBLIC_HOSTNAMES to exactly its host names" \
  PROXY=existing PRIVATE=no
network_refusal public-other-names "PUBLIC_HOSTNAMES must name exactly this installation's host names" \
  PROXY=existing PRIVATE=no "PUBLIC_HOSTNAMES=${d}.installer.test"
network_refusal public-not-public "PUBLIC_HOSTNAMES authorizes a public path, but this installation is not public" \
  "PUBLIC_HOSTNAMES=${d}.installer.test storage.${d}.installer.test"
pass "networking answers are refused before anything is made: the managed proxy without its CERTIFICATES, with HTTP-01 in private mode, with DNS-01 (a later part), or its answers for another path; a Dashboard host name without split origins or on the API's, a public path not authorized by exactly its host names, a routing group that is root's, missing, or for another path, and a tunnel that is managed without its Cloudflare account, private, unnamed, for another path or without its token file"
installer upgrade 64 upgrade --plan --confirm d --answers "${stage}/answers/d.env"
expect_output "upgrade" "ekklesia-install upgrade [--answers FILE] [--instance NAME] [--to VERSION] [--with-modules] [--confirm NAME]"
installer rollback 1 rollback --answers "${stage}/answers/d.env"
expect_output "rollback" "there is nothing to roll back"
pass "an upgrade's plan takes no confirmation, and a rollback needs an upgrade under way"

for version in v2.23.3 2.23.3 1.29.2; do
  output="$(host stub-docker "compose-version=${version}" clock=unreadable -- install \
    --answers "${stage}/answers/d.env" 2>&1)" && fail "Compose ${version} was accepted."
  expect_output "Compose ${version}" "Docker Compose ${version} is too old: 2.24 or later is required"
done
for version in 2.24.0-desktop.1 2.26.1-4 v5.6.0; do
  output="$(host stub-docker "compose-version=${version}" clock=unreadable -- install \
    --answers "${stage}/answers/d.env" 2>&1)" && fail "the stubbed clock was accepted."
  expect_output "Compose ${version}" "the Docker daemon's clock cannot be read"
done
pass "Compose v2.23.3, 2.23.3 and 1.29.2 are refused; 2.24.0-desktop.1, 2.26.1-4 and v5.6.0 pass"
output="$(host stub-docker docker-free-kib=1048576 -- install --answers "${stage}/answers/d.env" 2>&1)" &&
  fail "an install was allowed with 1 GiB free in Docker's storage."
expect_output "Docker's storage" "less than 8 GiB is free in Docker's storage"
pass "an install is refused when Docker's own storage, measured where the daemon keeps it, is nearly full"

hrun touch "${stage}/src/uncommitted-file"
installer dirty-checkout 1 install --answers "${stage}/answers/d.env"
expect_output "a dirty checkout" "the checkout has uncommitted changes"
hrun rm -f "${stage}/src/uncommitted-file"
pass "a checkout with uncommitted changes is refused, so no build is labelled with a commit it is not"

docker volume create "${label[@]}" "ekklesia-${d}_postgres-data" >/dev/null
installer foreign-volume 1 install --answers "${stage}/answers/d.env"
expect_output "a foreign volume" "that this installation did not create (or Docker could not say who did); the installer never adopts one"
docker volume rm "ekklesia-${d}_postgres-data" >/dev/null
# The backup service's own project too: a network another installation left, as Compose names it.
docker network create "${label[@]}" --label "com.docker.compose.project=ekklesia-${d}_backup" \
  "ekklesia-${d}_backup_backup" >/dev/null
installer foreign-backup-network 1 install --answers "${stage}/answers/d.env"
expect_output "a foreign backup network" "a Docker network of project ekklesia-${d}_backup exists that this installation did not create"
docker network rm "ekklesia-${d}_backup_backup" >/dev/null
hrun mkdir -p "${etc_root}/${d}"
installer foreign-directory 1 install --answers "${stage}/answers/d.env"
expect_output "a foreign directory" "was not created by this installation; the installer never adopts a directory"
nothing_made="$(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${d}")"
[[ -z "$nothing_made" ]] || fail "a refused install started containers."
pass "a volume, a backup service network and a directory the installer did not create are refused, and nothing is started"

# --- Instance A: killed at every step ------------------------------------------------------------

step "Instance A: killed at every step, re-run each time"
faults=(
  directories:mid directories:after image:before image:after modules:after tls:after secrets:staged secrets:mid secrets:committed secrets:after
  audit-key:after compose:mid compose:after data-services:after cluster-isolation:after
  provision:after migrations:before migrations:after
)
for fault in "${faults[@]}"; do
  installer "fault-${fault/:/-}" 137 install --answers "${stage}/answers/a.env"
  expect_output "fault ${fault}" "fault injected at ${fault}"
  # The credential set's commit: the record is written first, then the set renamed into place.
  case "$fault" in
  secrets:staged | secrets:mid) expected="record=no staged=yes env=no" ;;
  secrets:committed) expected="record=yes staged=yes env=no" ;;
  secrets:after) expected="record=yes staged=no env=yes same-set=yes" ;;
  *) expected="" ;;
  esac
  if [[ -n "$expected" ]]; then
    commit_state="$(host secrets-commit "${etc_root}/${a}" "${state_root}/${a}")"
    [[ "$commit_state" == "$expected" ]] || fail "after ${fault} the credential commit stands at '${commit_state}', not '${expected}'."
  fi
done
pass "the credential set was generated again only before its commit was recorded; after, the recorded set itself was put in place"
fault=""
pass "killed at ${#faults[@]} points through migrations; each re-run went on from where the last stopped"
host snapshot-superuser "${etc_root}/${a}" "${stage}/superuser-a"
for fault in superuser-password:mid superuser-password:after; do
  installer "fault-${fault/:/-}" 137 install --answers "${stage}/answers/a.env"
  expect_output "fault ${fault}" "fault injected at ${fault}"
done
fault=""
pass "killed while and after removing the superuser's password"
host kill-during-up "${stage}/answers/a.env" \
  "${state_root}/${a}" "${etc_root}/.${a}.lock" "${stage}/runs/kill-during-up.log"
fault=doctor:after
installer fault-doctor-after 137 install --answers "${stage}/answers/a.env"
fault=owner:before
installer fault-owner-before 137 install --answers "${stage}/answers/a.env"
fault=""
installer a-converged 3 install --answers "${stage}/answers/a.env"
expect_output "instance A" "Required checks passed: database.roles, database.privileges, database.owner-rights, audit.privileges, audit.worker"
expect_output "instance A" "a DEVELOPMENT build of ${revision}, not a release"
a_doctor="$(grep -E '^ +Result:' <<<"$output")"
pass "instance A converged: Doctor ${a_doctor##*Result: } with every required check passing"

step "Instance A from before part 2b: the steps tunnel and publish change nothing"
# An installation made before S3a part 2b never recorded the step tunnel (publish waits for its owner).
a_containers_before_tunnel="$(instance_state "$a" | grep '^/')"
hrun rm "${state_root}/${a}/steps/tunnel"
installer a-before-the-tunnel 3 install --answers "${stage}/answers/a.env"
expect_output "A, before part 2b" "tunnel: no tunnel (PROXY=none): nothing to do"
expect_output "A, before part 2b" "publish: not yet: nothing is published before the initial owner exists"
expect_verified_again "A, before part 2b" "tunnel doctor owner publish"
[[ "$(instance_state "$a" | grep '^/')" == "$a_containers_before_tunnel" ]] ||
  fail "the steps tunnel and publish recreated or restarted a container of A."
pass "the next run takes the step tunnel as a no-op, verifies every other step again, and recreates no container"

step "Instance A: a re-run changes nothing"
a_inspected="$(hrun head -n 1 "${state_root}/${a}/storage-encryption.inspection")"
before="$(instance_state "$a")"
installer a-rerun 3 install --answers "${stage}/answers/a.env"
a_rerun_output="$output"
after="$(instance_state "$a")"
diff <(printf '%s\n' "$before") <(printf '%s\n' "$after") >&2 || fail "the re-run changed something."
expect_verified_again "the re-run" "doctor owner publish"
expect_output "instance A" "is installed and healthy, but has no initial owner yet"
pass "every file, mode, owner, digest, container and volume is as it was; every recorded step verified again, the owner still pending"
[[ "$(hrun cat "${etc_root}/${a}/modules")" == selection=0 ]] || fail "A's empty module selection was not recorded explicitly."
hrun mkdir "${state_root}/${a}/modules/stray"
installer a-stray-module 1 install --answers "${stage}/answers/a.env"
expect_output "an unexpected module" "module storage holds stray, which this installation did not install."
expect_output "an unexpected module" "The installer never repairs, replaces or adopts module storage; nothing was changed."
hrun rmdir "${state_root}/${a}/modules/stray"
pass "no modules is a selection recorded explicitly: a module in storage the record does not name is refused"

# --- Storage encryption: reported, never required (ADR 0102 §16, S10c) ---------------------------

step "Storage encryption on instance A: inspected on every run, reported, never required"
# The installer runs in the harness's container here, which cannot see the host's storage: every
# location it inspects is cannot be confirmed (inside-container), and every install above still
# succeeded. That a verification applies over the identity it was recorded against, and is void for
# good once that, the host or the installation changes, is proved by the report builder's own tests
# (tests/storage-encryption-report.test.ts) and the installer's, with Docker and the host stubbed
# (tests/installer-storage-encryption.test.ts), every interruption among them; that the identity
# survives a remount and changes with a new filesystem, and which Docker storage is this host's, on a
# real kernel (CI `storage-encryption`).
a_reinspected="$(hrun head -n 1 "${state_root}/${a}/storage-encryption.inspection")"
[[ "$a_inspected" == "inspected "* && "$a_reinspected" == "inspected "* && "$a_inspected" != "$a_reinspected" ]] ||
  fail "the re-run did not inspect the storage again, with its own time."
a_inspected_at="${a_reinspected#inspected }"
# Bound to this installation and the host it was made on, by digest; never the machine-id itself.
a_bound="^installation $(hrun jq -r .installationId "${state_root}/${a}/installation.json")"$'\n'"host (sha256:[0-9a-f]{64}|unstable)$"
[[ "$(hrun sed -n 2,3p "${state_root}/${a}/storage-encryption.inspection")" =~ $a_bound ]] ||
  fail "the inspection does not name A's installation and a host."
hrun jq -e --arg at "$a_inspected_at" '.storageEncryption.detectedAt == $at
  and ([.storageEncryption.locations[].id] == ["docker", "configuration", "data", "audit-key", "swap", "backup-share"])
  and ([.storageEncryption.locations[] | select(.id != "backup-share") | [.result, .detail]]
    | all(. == ["cannot-be-confirmed", "inside-container"]))
  and .storageEncryption.summary == "cannot-be-confirmed" and .storageEncryption.verifications == []' \
  "${state_root}/${a}/installation.json" >/dev/null || fail "the record does not hold the re-run's inspection of every location."
host installation-report "${etc_root}/${a}" "${state_root}/${a}" "$a"
output="$a_rerun_output"
expect_output "the re-run" "==> storage encryption: inspecting the storage under each location (reported, never required)"
expect_output "the re-run" "Storage encryption: cannot be confirmed, as inspected at ${a_inspected_at}. Doctor shows each location."
# Doctor's storage.encryption check: its summary, and its details below it (indented further).
a_doctor_output="$(sed -n '/^==> \[[0-9]*\/[0-9]*\] doctor:/,/^==> \[[0-9]*\/[0-9]*\] owner:/p' <<<"$output" |
  awk '/Storage encryption: [0-9]+ of/ { on = 1; print; next } on && /^        / { print; next } { on = 0 }')"
for line in "Storage encryption: 5 of 5 local locations not confirmed (last recorded inspection)" \
  "As the installer last recorded it, at ${a_inspected_at}." \
  "Docker's data root and the database and object-storage volumes: unverified, cannot be confirmed (inspected from inside a container)." \
  "Backup share: not counted (no backup share is configured)."; do
  grep -qF -- "$line" <<<"$a_doctor_output" || fail "Doctor does not say: ${line}"
done
if grep -q -e "$stage" -e sha256: -e /dev/ <<<"$a_doctor_output"; then
  fail "a path or a storage identity reached Doctor's output."
fi
installer a-status 0 status --answers "${stage}/answers/a.env"
expect_output "status" "Storage encryption: cannot be confirmed, as last inspected on ${a_inspected_at} (reported, never required)"
for location in docker configuration data audit-key swap; do
  grep -qE "^  ${location} +cannot be confirmed \(inside-container\)$" <<<"$output" || fail "status does not show ${location}."
done
grep -qE "^  backup-share +cannot be confirmed \(not-configured\)$" <<<"$output" || fail "status does not show the backup share."
pass "every run inspects again and records when; the record, status and Doctor show every location and that time, Doctor no path or identity"

step "Storage encryption on instance A: an operator's verification, attended and never kept over a failed inspection"
confirm=(confirm storage-encryption --answers "${stage}/answers/a.env")
installer a-confirm-in-container 1 "${confirm[@]}" --location data --by "A. Operator" --how "Encryption at rest is on in the hypervisor's console"
expect_output "a verification inside a container" "the storage under data could not be inspected from here (inside-container), so a verification cannot be bound to it; nothing was recorded."
hrun test ! -e "${etc_root}/${a}/storage-encryption.verifications" || fail "a refused verification was recorded."
installer a-confirm-backup-share 1 "${confirm[@]}" --location backup-share --by "A. Operator" --how "Checked"
expect_output "the backup share" "--location is one of: docker configuration data audit-key swap. The backup share is never inspected from this host."
installer a-confirm-padded 1 "${confirm[@]}" --location data --by " A. Operator" --how "Checked"
expect_output "padded words" "--by is one line of printable ASCII, at most 120 characters, with no space at either end."
installer a-confirm-no-how 64 "${confirm[@]}" --location data --by "A. Operator"
installer a-confirm-revoke-words 64 "${confirm[@]}" --location data --revoke --by "A. Operator"
installer a-confirm-other 64 confirm passwords --answers "${stage}/answers/a.env" --location data --by "A. Operator" --how "Checked"
# As one recorded for another installation, as a copied configuration would hold: an inspection
# voids it for good, and it is kept void, never applied, until it is replaced or revoked.
printf 'data\trecorded\t%s\tsha256:%s\tsha256:%s\t2026-01-01T00:00:00Z\tA. Operator\tSelf-encrypting drive, checked with its tool\n' \
  00000000-0000-4000-8000-000000000000 "$(printf '%064d' 0)" "$(printf '%064d' 0)" |
  put "${etc_root}/${a}/storage-encryption.verifications"
installer a-confirm-recorded 1 "${confirm[@]}" --location data --by "B. Operator" --how "Checked again"
expect_output "a recorded verification" "an independent verification of data is already recorded, void or not. Replace it with --replace, or remove it with --revoke; nothing was changed."
installer a-confirm-replace 1 "${confirm[@]}" --location data --by "B. Operator" --how "Checked again" --replace
expect_output "replacing it inside a container" "the storage under data could not be inspected from here (inside-container)"
[[ "$(hrun cut -f 1,2,7 "${etc_root}/${a}/storage-encryption.verifications")" == $'data\tvoid-installation\tA. Operator' ]] ||
  fail "a refused replacement did not keep the other installation's verification, void."
hrun jq -e '(.storageEncryption.verifications == [{location: "data", state: "void-installation",
    confirmedAt: "2026-01-01T00:00:00Z", by: "A. Operator", how: "Self-encrypting drive, checked with its tool"}])
  and ([.storageEncryption.locations[] | select(.id == "data")] == [{id: "data", result: "cannot-be-confirmed", detail: "inside-container"}])' \
  "${state_root}/${a}/installation.json" >/dev/null || fail "another installation's verification was not voided, or was applied."
host installation-report "${etc_root}/${a}" "${state_root}/${a}" "$a"
installer a-status-recorded 0 status --answers "${stage}/answers/a.env"
expect_output "status" "Verification of data by A. Operator, recorded 2026-01-01T00:00:00Z: void: it was recorded for another installation"
expect_output "status" "A void verification never applies again; only a new one replaces it (confirm storage-encryption --replace)."
# Killed during a transition, it leaves a report that says nothing of storage encryption, which
# status and the record say too, until a transition completes. The certificates section is not part
# of a transition: it stays.
fault=storage-encryption:verified
installer a-confirm-interrupted 137 "${confirm[@]}" --location data --by "B. Operator" --how "Checked again" --replace
fault=""
[[ "$(hrun jq -c 'del(.certificates)' "${state_root}/${a}/report/installation-report.json")" == '{"format":"ekklesia-installation-report","version":1,"backups":{"destination":"not-configured"}}' ]] ||
  fail "an interrupted transition left a storage-encryption result in the report."
hrun test -e "${state_root}/${a}/storage-encryption.pending" || fail "an interrupted transition left no mark."
hrun jq -e '.storageEncryption == null' "${state_root}/${a}/installation.json" >/dev/null ||
  fail "the record shows a storage-encryption result during an interrupted transition."
installer a-status-interrupted 0 status --answers "${stage}/answers/a.env"
expect_output "status" "Storage encryption: a change to what is reported was interrupted, so nothing of it is reported until the next install run, or confirm, completes one (reported, never required)."
installer a-revoke 0 "${confirm[@]}" --location data --revoke
expect_output "revoking" "The independent verification of data is revoked."
hrun test ! -e "${etc_root}/${a}/storage-encryption.verifications" || fail "the revoked verification is still recorded."
hrun test ! -e "${state_root}/${a}/storage-encryption.pending" || fail "revoking did not complete the interrupted transition."
hrun jq -e '.storageEncryption.verifications == []' "${state_root}/${a}/installation.json" >/dev/null ||
  fail "the record still lists the revoked verification."
host installation-report "${etc_root}/${a}" "${state_root}/${a}" "$a"
installer a-revoke-again 1 "${confirm[@]}" --location data --revoke
expect_output "revoking again" "no independent verification of data is recorded; nothing was changed."
pass "a verification needs the command, a location inspected here, and words within their limits; one is never replaced unasked, never applied over a failed inspection or for another installation, kept void, and revoked only by the command; an interrupted transition leaves the report saying nothing of storage encryption"

step "Backup storage on instance A: no destination yet, so Doctor warns and nothing can be recorded"
# The mount itself needs systemd and a kernel's SMB client, which this container has not: it is
# proved on a real kernel by CI `storage-encryption` (scripts/test-backup-share-host.sh), and every
# rule with systemd stubbed by tests/installer-backup-destination.test.ts.
output="$a_rerun_output"
expect_output "the re-run" "==> [16/25] backup-destination: done, and verified again"
expect_output "the re-run" "==> [17/25] backup-service: done, and verified again"
expect_output "the re-run" "==> [18/25] backup-repositories: done, and verified again"
expect_output "the re-run" "==> [19/25] backup-job: done, and verified again"
expect_output "the re-run" "==> [20/25] backup-schedule: done, and verified again"
expect_output "the re-run" "==> [21/25] module-requests: done, and verified again"
expect_output "the re-run" "==> [24/25] backup-recovery: done, and verified again"
expect_output "the re-run" "Backups not configured"
hrun jq -e '.backups == {destination: "not-configured"}
  and ([.steps[] | select(.name | startswith("backup-")) | .inputs] == ["later", "later", "later", "later", "later", "later"])' \
  "${state_root}/${a}/installation.json" >/dev/null || fail "the record does not say A has no backup destination."
installer a-status-backups 0 status --answers "${stage}/answers/a.env"
expect_output "status" "Backups:       not configured (BACKUP_SHARE=later); Doctor's backup.storage warns until they are."
backup_confirm=(confirm backup-storage --answers "${stage}/answers/a.env")
installer a-backup-confirm-none 1 "${backup_confirm[@]}" --protection redundancy --state confirmed --by "A. Operator" --note "Mirrored"
expect_output "a record without a destination" "has no backup destination yet (BACKUP_SHARE), and a record names only the storage behind it; nothing was recorded."
installer a-backup-confirm-no-note 64 "${backup_confirm[@]}" --protection redundancy --state confirmed --by "A. Operator"
installer a-backup-confirm-location 64 "${backup_confirm[@]}" --protection redundancy --location data --state confirmed --by "A. Operator" --note "Mirrored"
installer a-backup-confirm-revoke-words 64 "${backup_confirm[@]}" --protection redundancy --revoke --note "Mirrored"
hrun test ! -e "${etc_root}/${a}/backup/protections" || fail "a refused record was kept."
pass "without a destination the record, status and Doctor say so, and confirm backup-storage records nothing"

step "An installation from before the report: the next run adds it, and recreates api alone"
# What an installation made before S10c holds: resources.yaml without the report's mount, `api` made
# from it, the steps whose inputs include that file recorded with its old inputs, and no inspection or
# report. The run mounts the report into `api` (ADR 0130), so `api` is recreated, once; every other
# container keeps running as it was.
host before-the-report "${etc_root}/${a}" "${state_root}/${a}" "$a"
a_api="^/ekklesia-${a}-api-1 "
a_containers="$(instance_state "$a" | grep '^/')"
installer a-before-the-report 3 install --answers "${stage}/answers/a.env"
expect_output "an installation from before the report" "==> [7/25] compose: Compose files"
expect_output "an installation from before the report" "Storage encryption: 5 of 5 local locations not confirmed (last recorded inspection)"
a_containers_after="$(instance_state "$a" | grep '^/')"
[[ "$(grep -v -- "$a_api" <<<"$a_containers_after")" == "$(grep -v -- "$a_api" <<<"$a_containers")" ]] ||
  fail "adding the report recreated or restarted a container other than api."
{ grep -q -- "$a_api" <<<"$a_containers" && grep -q -- "$a_api" <<<"$a_containers_after"; } ||
  fail "A's api container is not named as expected."
[[ "$(grep -- "$a_api" <<<"$a_containers_after")" != "$(grep -- "$a_api" <<<"$a_containers")" ]] ||
  fail "api was not recreated to mount the report."
host installation-report "${etc_root}/${a}" "${state_root}/${a}" "$a"
pass "the next run writes the mounts and the report, recreates api once to mount it, and every other container keeps running as it was"

# Dashboard mail's directory (ADR 0107, D8): prepared by the directories step, owned by the image's
# user with mode 700; re-prepared while it is empty (as Compose creates it on an upgrade that skipped
# the installer); never changed once it holds anything.
mail_directory="${state_root}/${a}/mail"
[[ "$(hrun stat -c '%u %a' "$mail_directory")" == "1000 700" ]] || fail "A's Dashboard mail directory was not prepared."
hrun chown 0:0 "$mail_directory"
hrun chmod 755 "$mail_directory"
installer a-mail-empty 3 install --answers "${stage}/answers/a.env"
[[ "$(hrun stat -c '%u %a' "$mail_directory")" == "1000 700" ]] ||
  fail "the installer did not prepare an empty, root-owned Dashboard mail directory."
hrun chown 0:0 "$mail_directory"
hrun sh -c 'umask 077; : >"$1"' put "${mail_directory}/mail.json"
installer a-mail-held 1 install --answers "${stage}/answers/a.env"
expect_output "a held mail directory" "holds files but is not owned by uid 1000 with mode 700"
[[ "$(hrun stat -c '%u %a' "$mail_directory")" == "0 700" ]] ||
  fail "the installer changed a Dashboard mail directory that holds a file."
hrun rm -- "${mail_directory}/mail.json"
hrun chown 1000:1000 "$mail_directory"
pass "Dashboard mail's directory: prepared, re-prepared while empty, never changed once it holds a file"
fi # lifecycle
if runs_part builder; then

# --- The builder ---------------------------------------------------------------------------------

step "The image builder: limited, marked, locked, never adopted"
docker run --detach "${label[@]}" --name "buildx_buildkit_${foreign_builder}0" --network none \
  --entrypoint sleep "$postgres_image" 600 >/dev/null
installer f-foreign-builder 1 install --answers "${stage}/answers/f-foreign.env"
expect_output "a foreign builder" "a buildx builder named ${foreign_builder} exists that this installer did not create"
hrun test ! -e "${etc_root}/${f}" || fail "the refused install made a directory."
docker run --detach "${label[@]}" --name "buildx_buildkit_${other_root_builder}0" --network none \
  -e EKKLESIA_INSTALL_BUILDER=/elsewhere/etc --entrypoint sleep "$postgres_image" 600 >/dev/null
installer f-other-root-builder 1 install --answers "${stage}/answers/f-other-root.env"
expect_output "another root's builder" "the buildx builder named ${other_root_builder} belongs to installations under another configuration root"
hrun test ! -e "${etc_root}/${f}" || fail "the refused install made a directory."
docker volume create "${label[@]}" "buildx_buildkit_${orphan_builder}0_state" >/dev/null
installer f-orphaned-cache 1 install --answers "${stage}/answers/f-orphan.env"
expect_output "an orphaned cache" "builder ${orphan_builder}'s build cache, volume buildx_buildkit_${orphan_builder}0_state, exists without its builder"
expect_output "an orphaned cache" "remove it with: docker volume rm buildx_buildkit_${orphan_builder}0_state"
hrun test ! -e "${etc_root}/${f}" || fail "the refused install made a directory."
listing_has_line "buildx_buildkit_${orphan_builder}0_state" docker volume ls --format '{{.Name}}' ||
  fail "the refused install removed the orphaned cache."
[[ -z "$(docker ps --all --quiet --filter "name=^buildx_buildkit_${orphan_builder}0\$")" ]] ||
  fail "the refused install made a builder over the orphaned cache."
pass "refused before anything is made, and left as they are: a builder without the installer's mark, one marked for another configuration root, and a build cache without its builder"
small_started=$SECONDS
installer f-small-builder 1 install --answers "${stage}/answers/f-small.env"
small_seconds=$((SECONDS - small_started))
expect_output "a builder too small" "the build ran out of memory under BUILD_MEMORY=256M"
host builder "$small_builder" 268435456 200000 "$etc_root"
pass "the build runs within the builder's limits: 256 MiB is too little, and the build is stopped for memory, with no swap to page into (#68), in ${small_seconds} s"
host builder-contention "${stage}/answers/f-small-replaced.env" "$etc_root" "$small_builder" \
  "${stage}/runs/builder-contention.log"
host builder "$small_builder" 268435456 200000 "$etc_root"
docker rm --force "buildx_buildkit_${small_builder}0" >/dev/null
installer f-orphaned-by-hand 1 install --answers "${stage}/answers/f-small.env"
expect_output "a cache whose builder was removed" "builder ${small_builder}'s build cache, volume buildx_buildkit_${small_builder}0_state, exists without its builder"
listing_has_line "buildx_buildkit_${small_builder}0_state" docker volume ls --format '{{.Name}}' ||
  fail "the refused install removed the orphaned cache."
[[ -z "$(docker ps --all --quiet --filter "name=^buildx_buildkit_${small_builder}0\$")" ]] ||
  fail "the refused install made a builder over the orphaned cache."
pass "a builder the installer made, its container then removed by hand: its cache is refused, never adopted, and left in place"
host builder-interrupted-build "${stage}/answers/f-interrupt.env" "${stage}/answers/g-interrupt.env" "$etc_root" \
  "$interrupt_builder" "$f" "${stage}/runs/builder-interrupted.log" "${stage}/runs/builder-interrupted-other.log"
host builder-lock-spans-build "${stage}/answers/f.env" "$etc_root" "$builder" "${state_root}/${f}" \
  "${stage}/runs/builder-lock-spans-build.log"
# The shared builder, made by the first install that used it (F's, in this part alone), with its limits.
host builder "$builder" 4294967296 200000 "$etc_root"
installer f-discard 0 discard --answers "${stage}/answers/f.env" --confirm "$f"
installer g-discard 0 discard --answers "${stage}/answers/g-interrupt.env" --confirm "$g"

fi # builder

# --- Shared by the parts that use H, a PROXY=other installation: builder, tunnel and remote -------

# TEST-ONLY: a second kind of operator proxy, pinned here alone. The README's nginx example is this one.
nginx_image="nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236"

# socket_get <instance> <user:group> <path>: one HTTPS request through instance's routing socket,
# from a container running as that user and group, the installation CA trusted: the HTTP status,
# or the error code when it could not connect.
socket_get() {
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges "${label[@]}" \
    --user "$2" -v "$(endpoint_of "$1"):/endpoint:ro" --entrypoint node "$(image_of "$1")" -e '
      const https = require("node:https");
      const fs = require("node:fs");
      const host = process.argv[1];
      let ca;
      try { ca = fs.readFileSync("/endpoint/ca.crt", "utf8"); } catch (error) { console.log(error.code ?? "error"); process.exit(0); }
      const request = https.request({ socketPath: "/endpoint/routing.sock", host, servername: host,
        path: process.argv[2], ca, timeout: 10000,
        headers: { "x-forwarded-for": "198.51.100.7" } }, (response) => { console.log(response.statusCode); response.resume(); });
      request.on("error", (error) => console.log(error.code ?? "error"));
      request.end();' "$1.installer.test" "$3"
}

# make_h_alone: H as the builder part makes it, with its initial owner, for a part that needs H and
# nothing else of the builder part, when that part has not run first.
make_h_alone() {
  other_answers "$h" "$h_group" | put "${stage}/answers/h.env"
  installer_with_password h-install 0 "$(openssl rand -hex 24)" install --answers "${stage}/answers/h.env"
  expect_output "H" "Local readiness: verified through the routing endpoint."
}

# path_state <instance> <gate address> <image>: one observation of the instance's tunnel path, from
# where its connector stands, as one word:
#   - `closed`: the gate refused a new connection, and the connector's token volume holds no token;
#   - `open: <what>`: the gate passed data on a new connection, or kept one open while its container
#     ran the whole time, or the volume holds a token;
#   - `unavailable`: a probe could not run, or could not reach the gate (Docker restarting, the gate's
#     container not running yet). That shows neither, and is never counted as closed.
# While the gate's container is stopped, nothing holds its address: a new connection waits for the
# address's lookup to fail, which can outlast the check's window (tunnel-check.mjs's
# REFUSAL_WINDOW_MS), and the check then says it was kept open. So a connection kept open counts as
# open only when the gate's container ran, started at the same moment, before and after the probe.
path_state() {
  local gate token before after
  before="$(docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' "ekklesia-$1-tunnel-gate-1" 2>/dev/null || true)"
  gate="$(docker run --rm --network "ekklesia-$1_tunnel" --read-only --cap-drop ALL "${label[@]}" \
    -v "${stage}/src/deploy/scripts:/check:ro" --entrypoint node "$3" \
    /check/tunnel-check.mjs refuses "$2" 8443 2>/dev/null || true)"
  after="$(docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' "ekklesia-$1-tunnel-gate-1" 2>/dev/null || true)"
  token="$(docker run --rm --network none "${label[@]}" -v "ekklesia-$1_tunnel-token:/volume:ro" --entrypoint sh \
    "$postgres_image" -c 'if [ -e /volume/token ]; then stat -c "%u %a %s" /volume/token; else echo absent; fi' \
    2>/dev/null || true)"
  case "$gate" in
  "ok     the exposure gate refuses a new connection") gate=closed ;;
  "failed the exposure gate passed data on a new connection")
    echo "open: the gate let a new connection through (it passed data on it)"
    return
    ;;
  "failed the exposure gate kept a new connection open")
    if [[ "$before" == "true "* && "$after" == "$before" ]]; then
      echo "open: the gate let a new connection through (it kept it open)"
      return
    fi
    gate=unavailable
    ;;
  *) gate=unavailable ;;
  esac
  case "$token" in
  absent) token=closed ;;
  [0-9]*" "[0-7]*" "[0-9]*)
    echo "open: the connector's token volume holds a token (owner, mode and size ${token})"
    return
    ;;
  *) token=unavailable ;;
  esac
  if [[ "$gate" == closed && "$token" == closed ]]; then echo closed; else echo unavailable; fi
}
# started_since <moment in seconds> <container...>: each container runs, started at or after that moment.
started_since() {
  local moment="$1" container state
  shift
  for container in "$@"; do
    state="$(docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' "$container" 2>/dev/null)" || return 1
    [[ "$state" == "true "* ]] && (($(date -d "${state#true }" +%s) >= moment)) || return 1
  done
}
# restart_watched <what> <instance> <gate address> <image> "<container...>" <command...>: a restart, with
# the path watched the whole way through. The path must be observed closed first. Then the command runs
# in the background, and path_state is observed over and over: while the command runs; until each
# container named (space-separated, maybe none) runs again, started since; and then for at least 5 s,
# more than two of the guard's 2 s cycles, with at least two `closed` observations in that time. One
# `open` observation fails at once, whatever comes after it. An `unavailable` one is only repeated. At
# most 3 minutes.
restart_watched() {
  local what="$1" instance="$2" address="$3" image="$4" containers=() state moment pid settled="" closed=0
  read -r -a containers <<<"$5"
  shift 5
  state="$(path_state "$instance" "$address" "$image")"
  [[ "$state" == closed ]] || fail "${what}: the path was not observed closed before the restart (${state})."
  moment="$(date +%s)"
  "$@" >/dev/null 2>&1 &
  pid=$!
  while :; do
    state="$(path_state "$instance" "$address" "$image")"
    [[ "$state" != open:* ]] || fail "${what}: ${state#open: }."
    if [[ -z "$settled" ]] && ! kill -0 "$pid" 2>/dev/null && started_since "$moment" "${containers[@]}"; then
      settled="$(date +%s)"
    elif [[ -n "$settled" && "$state" == closed ]]; then
      closed=$((closed + 1))
      if ((closed >= 2 && $(date +%s) - settled >= 5)); then break; fi
    fi
    (($(date +%s) - moment < 180)) ||
      fail "${what}: within 3 minutes, the services did not all run again, or the path was not seen closed twice over 5 s after (last: ${state})."
    sleep 0.5
  done
  wait "$pid" || fail "${what}: the restart itself failed (${*})."
}
# restart_docker <what> <instance> <gate address> <image> "<container...>": Docker itself restarted, as
# a host's update or administrator restarts it: every container stops, and those with a restart policy
# start again. Watched as restart_watched watches it, the containers named being those Docker must
# start again. Only on a GitHub Actions runner, which is this job's own machine; anywhere else the suite
# never restarts someone's Docker, and this returns 1 saying so, for the caller to skip what needs it.
restart_docker() {
  if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
    echo "     not run here: the suite restarts Docker only on a CI runner, its job's own machine"
    return 1
  fi
  restart_watched "$1" "$2" "$3" "$4" "$5" sudo -n systemctl restart docker
  docker info >/dev/null 2>&1 || fail "${1}: Docker does not answer after its restart."
}
# instance_healthy_again <instance>: after Docker restarted, every container of the instance that has a
# health check reports healthy again, within 3 minutes.
instance_healthy_again() {
  local id health waiting
  for _ in $(seq 1 90); do
    waiting=0
    for id in $(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-$1"); do
      health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id" 2>/dev/null)" || health=gone
      [[ -z "$health" || "$health" == healthy ]] || waiting=1
    done
    ((waiting)) || return 0
    sleep 2
  done
  fail "instance ${1}'s services were not healthy again within 3 minutes of Docker's restart."
}

if runs_part builder; then

# --- Networking: a proxy on this host (PROXY=other) ----------------------------------------------

step "A proxy on this host (PROXY=other): the installation's own routing service, on a group-only socket"
caddy_image="$(sed -n 's/^[[:space:]]*image: \(caddy:[^[:space:]]*\)$/\1/p' deploy/compose.proxy.yaml)"
[[ "$caddy_image" == caddy:*@sha256:* ]] || fail "compose.proxy.yaml's pinned Caddy image was not found."
host_proxies="${project}-host-proxies"
# Two networks for the stand-ins: the deploy smoke's sign-in check needs a client address of its own,
# because its edge checks exhaust the sign-in limiter for theirs on purpose.
docker network create "${label[@]}" "$host_proxies" >/dev/null || fail "the stand-ins' network could not be made."
docker network create "${label[@]}" "${host_proxies}-s" >/dev/null || fail "the stand-ins' second network could not be made."

# H: with its initial owner, on group 4242. K: owner pending, on group 4343. Both on this host.
h_password="$(openssl rand -hex 24)"
other_answers "$h" "$h_group" | put "${stage}/answers/h.env"
other_answers "$k" "$k_group" | put "${stage}/answers/k.env"
installer_with_password h-install 0 "$h_password" install --answers "${stage}/answers/h.env"
expect_output "H" "ingress: the routing endpoint ($(endpoint_of "$h")/routing.sock), for group ${h_group} alone, and nothing published"
expect_output "H" "Local readiness: verified through the routing endpoint."
expect_output "H" "ok     the Dashboard at https://${h}.installer.test, naming the API's origin"
expect_output "H" "ok     the API's readiness at https://${h}.installer.test, with its database"
expect_output "H" "Not verified externally: from this host, by the installation's host names."
installer k-install 3 install --answers "${stage}/answers/k.env"
expect_output "K" "Local readiness: verified through the routing endpoint."
for pair in "${h}:${h_group}" "${k}:${k_group}"; do
  instance="${pair%%:*}" group="${pair##*:}"
  endpoint="$(endpoint_of "$instance")"
  [[ "$(hrun stat -c '%u:%g %a %F' "$endpoint" "${endpoint}/routing.sock" "${endpoint}/ca.crt" | tr '\n' '|')" == \
    "0:${group} 2750 directory|0:${group} 220 socket|0:0 644 regular file|" ]] ||
    fail "${instance}'s routing endpoint is not root's and group ${group}'s, mode 2750, with a socket of mode 220 and the CA."
  hrun cmp -s "${etc_root}/${instance}/tls/ca.crt" "${endpoint}/ca.crt" || fail "${instance}'s endpoint holds another CA."
  members="$(docker network inspect --format '{{range .Containers}}{{.Name}}{{println}}{{end}}' "ekklesia-${instance}_ingress")" ||
    fail "${instance}'s ingress network could not be inspected."
  [[ "$(sort <<<"$members" | sed '/^$/d' | tr '\n' ' ')" == "ekklesia-${instance}-api-1 ekklesia-${instance}-object-storage-1 ekklesia-${instance}-routing-1 " ]] ||
    fail "${instance}'s ingress network holds '${members//$'\n'/ }', not exactly its API, object storage and routing service."
  [[ "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}} {{json .HostConfig.PortBindings}}' "ekklesia-${instance}-routing-1")" == \
    'true [ALL] [no-new-privileges:true] {}' ]] ||
    fail "${instance}'s routing service is not read-only, without capabilities and new privileges, and unpublished."
done
pass "each installation runs its own routing service on its internal ingress network, publishing nothing, and serves it on a socket of its own: root's and its group's, mode 220, in a set-group-ID directory with the installation CA"

# Who may open the socket: a member of its group, and no one else. Each installation's group reaches
# its own socket alone.
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "a member of group ${h_group} could not reach H."
[[ "$(socket_get "$h" "1000:1000" /api/v1/health/ready)" == EACCES ]] || fail "a user outside group ${h_group} reached H."
[[ "$(socket_get "$h" "1000:${k_group}" /api/v1/health/ready)" == EACCES ]] || fail "a member of K's group reached H."
[[ "$(socket_get "$k" "1000:${k_group}" /api/v1/health/ready)" == 200 ]] || fail "a member of group ${k_group} could not reach K."
[[ "$(socket_get "$k" "1000:${h_group}" /api/v1/health/ready)" == EACCES ]] || fail "a member of H's group reached K."
pass "only members of an installation's group open its socket: another user, and the other installation's group, are refused"

# The operator's proxy on this host, as a member of the group: Caddy, with the README's routes and
# TEST-ONLY its internal CA for its own sites, on a network of its own. Never on the ingress network.
{
  printf '{\n\tlocal_certs\n\tskip_install_trust\n}\n'
  printf '%s.installer.test, storage.%s.installer.test {\n' "$h" "$h"
  printf '\treverse_proxy unix//run/ekklesia/routing.sock {\n\t\theader_up Host {http.request.host}\n'
  printf '\t\ttransport http {\n\t\t\ttls\n\t\t\ttls_trust_pool file /run/ekklesia/ca.crt\n\t\t\ttls_server_name {http.request.host}\n\t\t}\n\t}\n}\n'
} | hrun sh -c 'cat >"$1" && chmod 644 "$1"' put "${stage}/host-caddy.Caddyfile"
docker run --detach --name "${project}-caddy-h" "${label[@]}" --network "$host_proxies" \
  --user 1000:1000 --group-add "$h_group" --tmpfs /data:uid=1000 --tmpfs /config:uid=1000 \
  -v "${stage}/host-caddy.Caddyfile:/etc/caddy/Caddyfile:ro" -v "$(endpoint_of "$h"):/run/ekklesia:ro" \
  "$caddy_image" >/dev/null || fail "the stand-in Caddy did not start."
for _ in $(seq 1 60); do
  docker exec "${project}-caddy-h" test -s /data/caddy/pki/authorities/local/root.crt 2>/dev/null && break
  sleep 1
done
docker exec "${project}-caddy-h" cat /data/caddy/pki/authorities/local/root.crt |
  hrun sh -c 'cat - "$2" >"$1" && chmod 644 "$1"' put "${stage}/host-caddy-client-ca.pem" "${etc_root}/${h}/tls/ca.crt" ||
  fail "the stand-in Caddy made no CA."
docker network connect "${host_proxies}-s" "${project}-caddy-h" || fail "the stand-in Caddy could not join the second network."

# The deploy smoke's own client: through the stand-in by host name, on the stand-ins' network, and on
# H's ingress network for the storage check, which writes to object storage as the API does.
host_proxy_client() {
  local mode="$1" client="${project}-client-h-$1" storage_address network="$host_proxies" caddy_address
  [[ "$mode" != session ]] || network="${host_proxies}-s"
  caddy_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${network}\").IPAddress}}" "${project}-caddy-h")" ||
    fail "the stand-in Caddy's address could not be read."
  storage_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"ekklesia-${h}_ingress\").IPAddress}}" \
    "ekklesia-${h}-object-storage-1")" || fail "H's object storage could not be inspected."
  S3_ACCESS_KEY="$(hrun sed -n 's/^S3_ACCESS_KEY=//p' "${etc_root}/${h}/env/ekklesia.env")" \
    S3_SECRET_KEY="$(hrun sed -n 's/^S3_SECRET_KEY=//p' "${etc_root}/${h}/env/ekklesia.env")" \
    SMOKE_OWNER_PASSWORD="$h_password" \
    docker create --name "$client" --read-only --cap-drop ALL --security-opt no-new-privileges "${label[@]}" \
    -e S3_ACCESS_KEY -e S3_SECRET_KEY -e SMOKE_OWNER_PASSWORD --network "$network" \
    --add-host "${h}.installer.test:${caddy_address}" --add-host "storage.${h}.installer.test:${caddy_address}" \
    --add-host "object-storage:${storage_address}" \
    -e NODE_EXTRA_CA_CERTS=/smoke/ca.pem -e "SMOKE_HOSTNAME=${h}.installer.test" \
    -e "SMOKE_STORAGE_HOSTNAME=storage.${h}.installer.test" -e "SMOKE_OWNER_EMAIL=owner@${h}.installer.test" \
    -v "${repository_root}/scripts/lib/deploy-smoke-client.mjs:/smoke/client.mjs:ro" \
    -v "${stage}/host-caddy-client-ca.pem:/smoke/ca.pem:ro" \
    --entrypoint node "$(image_of "$h")" /smoke/client.mjs "$mode" >/dev/null || return 1
  docker network connect "ekklesia-${h}_ingress" "$client" || return 1
  docker start --attach "$client"
  local status=$?
  docker rm --force "$client" >/dev/null 2>&1
  return "$status"
}
for check in edge session; do
  client_output="$(host_proxy_client "$check" 2>&1)" || {
    tail -n 30 <<<"$client_output" >&2
    fail "the deploy smoke's ${check} checks failed through the Caddy on this host."
  }
done
pass "through Caddy on this host, as a member of the group, over the socket and verified HTTPS: the deploy smoke's edge and sign-in checks pass"

# server_said <address> <CA file>: which server each of H's two names says it came from, as a visitor of the
# proxy on this host hears it. The guided setup asks the same way, and takes no other server for this one.
h_server="$(hrun sed -n 's/^\theader Ekklesia-Server \([0-9a-f]\{32\}\)$/\1/p' "${etc_root}/${h}/routing/Caddyfile" | sort -u)"
[[ "$h_server" =~ ^[0-9a-f]{32}$ ]] || fail "H's routing service does not say which server it is on."
server_said() {
  local name
  for name in "${h}.installer.test" "storage.${h}.installer.test"; do
    hrun curl -s --noproxy '*' --max-time 10 --cacert "$2" --resolve "${name}:443:$1" -o /dev/null -D - "https://${name}/" |
      tr -d '\r' | sed -n 's/^ekklesia-server: //Ip'
  done
}
caddy_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${host_proxies}\").IPAddress}}" "${project}-caddy-h")" ||
  fail "the stand-in Caddy's address could not be read."
[[ "$(server_said "$caddy_address" "${stage}/host-caddy-client-ca.pem")" == "$h_server"$'\n'"$h_server" ]] ||
  fail "through Caddy on this host, H's names do not both say which server answers."

# nginx, as the README's example has it: its workers' user in the group, through /etc/group.
docker run --rm --entrypoint cat "$nginx_image" /etc/group |
  { cat; printf 'ekklesia-proxy:x:%s:nginx\n' "$h_group"; } | hrun sh -c 'cat >"$1" && chmod 644 "$1"' put "${stage}/nginx.group" ||
  fail "the nginx stand-in's groups could not be made."
hrun sh -c 'cd "$1" && openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -days 2 \
  -subj "/CN=TEST-ONLY nginx stand-in" -addext "subjectAltName=DNS:$2,DNS:storage.$2" -keyout nginx.key -out nginx.crt 2>/dev/null &&
  chmod 644 nginx.key nginx.crt' tls "$stage" "${h}.installer.test" || fail "the nginx stand-in's TEST-ONLY certificate could not be made."
{
  printf 'user nginx;\nworker_processes 1;\nevents {}\nhttp {\n'
  printf '  upstream ekklesia {\n    server unix:/run/ekklesia/routing.sock;\n  }\n'
  printf '  server {\n    listen 443 ssl;\n    server_name %s.installer.test storage.%s.installer.test;\n' "$h" "$h"
  printf '    ssl_certificate /etc/nginx/test.crt;\n    ssl_certificate_key /etc/nginx/test.key;\n'
  printf '    client_max_body_size 32m;\n'
  printf '    location / {\n      proxy_pass https://ekklesia;\n      proxy_http_version 1.1;\n'
  printf '      proxy_buffering off;\n      proxy_read_timeout 1h;\n'
  printf '      proxy_set_header Host $host;\n      proxy_set_header X-Forwarded-For $remote_addr;\n'
  printf '      proxy_ssl_server_name on;\n      proxy_ssl_name $host;\n      proxy_ssl_verify on;\n'
  printf '      proxy_ssl_trusted_certificate /run/ekklesia/ca.crt;\n    }\n  }\n}\n'
} | hrun sh -c 'cat >"$1" && chmod 644 "$1"' put "${stage}/nginx.conf"
docker run --detach --name "${project}-nginx-h" "${label[@]}" --network "$host_proxies" \
  -v "${stage}/nginx.conf:/etc/nginx/nginx.conf:ro" -v "${stage}/nginx.group:/etc/group:ro" \
  -v "${stage}/nginx.crt:/etc/nginx/test.crt:ro" -v "${stage}/nginx.key:/etc/nginx/test.key:ro" \
  -v "$(endpoint_of "$h"):/run/ekklesia:ro" "$nginx_image" >/dev/null || fail "the stand-in nginx did not start."
nginx_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${host_proxies}\").IPAddress}}" "${project}-nginx-h")" ||
  fail "the stand-in nginx's address could not be read."
sleep 2
nginx_output="$(docker run --rm --network "$host_proxies" --read-only --cap-drop ALL "${label[@]}" \
  -v "${stage}/src/deploy/scripts/ingress-check.mjs:/check/ingress-check.mjs:ro" -v "${stage}/nginx.crt:/check/ca.crt:ro" \
  -e "CHECK_API_ORIGIN=https://${h}.installer.test" -e "CHECK_DASHBOARD_ORIGIN=https://${h}.installer.test" \
  -e "CHECK_ADDRESS=${nginx_address}" -e CHECK_CA_FILE=/check/ca.crt \
  --entrypoint node "$(image_of "$h")" /check/ingress-check.mjs 2>&1)" || {
  printf '%s\n' "$nginx_output" >&2
  docker logs --tail 20 "${project}-nginx-h" >&2
  fail "the readiness checks failed through nginx on this host."
}
[[ "$(server_said "$nginx_address" "${stage}/nginx.crt")" == "$h_server"$'\n'"$h_server" ]] ||
  fail "through nginx on this host, H's names do not both say which server answers."
docker rm --force "${project}-nginx-h" >/dev/null
pass "through nginx on this host, its workers in the group: the Dashboard names the API's origin and the API is ready, over verified HTTPS on the socket, and as through Caddy, both names say which server answers"

# Restarts: when its process dies, Docker restarts the routing service (unless-stopped) over its stale
# socket, which it makes again with the same owner, group and mode; the next run finds nothing to do.
# The process is killed from the host's process namespace, as a crash is: `docker kill` would count as
# stopping it by hand, which no restart policy undoes.
routing_restarts="$(docker inspect --format '{{.RestartCount}}' "ekklesia-${h}-routing-1")"
routing_pid="$(docker inspect --format '{{.State.Pid}}' "ekklesia-${h}-routing-1")"
docker run --rm --pid host --network none --cap-drop ALL --cap-add KILL "${label[@]}" \
  --entrypoint kill "$caddy_image" -KILL "$routing_pid" || fail "H's routing service could not be made to crash."
for _ in $(seq 1 90); do
  [[ "$(docker inspect --format '{{.RestartCount}} {{.State.Health.Status}}' "ekklesia-${h}-routing-1" 2>/dev/null)" == "$((routing_restarts + 1)) healthy" ]] && break
  sleep 1
done
[[ "$(docker inspect --format '{{.RestartCount}}' "ekklesia-${h}-routing-1")" == "$((routing_restarts + 1))" ]] ||
  fail "Docker did not restart H's routing service after it crashed."
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "H did not answer after its routing service was killed."
[[ "$(hrun stat -c '%u:%g %a' "$(endpoint_of "$h")/routing.sock")" == "0:${h_group} 220" ]] ||
  fail "H's socket, made again, is not root's and group ${h_group}'s, mode 220."
docker restart "ekklesia-${h}-routing-1" >/dev/null
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "H did not answer after its routing service restarted."
h_before="$(instance_state "$h" "$short_state_root")"
installer h-again 0 install --answers "${stage}/answers/h.env"
for step in directories image modules tls secrets audit-key compose data-services cluster-isolation provision migrations superuser-password services ingress tunnel backup-destination backup-service backup-repositories backup-job backup-schedule module-requests owner backup-recovery publish; do
  expect_output "H, again" "${step}: done, and verified again"
done
expect_output "H, again" "Local readiness: verified through the routing endpoint."
[[ "$(instance_state "$h" "$short_state_root")" == "$h_before" ]] || fail "a re-run of H changed its files or containers."
pass "killed or restarted, the routing service serves the socket again, as it was; a re-run then changes nothing"

# As a run interrupted in its ingress step leaves it: the next run acts again, and finishes.
hrun rm "${short_state_root}/${h}/steps/ingress"
fault=ingress:after
installer h-fault-ingress 137 install --answers "${stage}/answers/h.env"
expect_output "H, killed in its ingress step" "fault injected at ingress:after"
fault=""
installer h-after-fault-ingress 0 install --answers "${stage}/answers/h.env"
expect_output "H, after an interrupted ingress step" "Local readiness: verified through the routing endpoint."
pass "killed in its ingress step, the next run finishes it"

# The endpoint is never adopted or repaired around something foreign: the routing service is fenced
# (stopped, so no one reaches H through it) and the run stops, changing nothing in it. Something of
# root's that drifted is fenced first, then set back, and the routing service starts again.
routing_running() { [[ "$(docker inspect --format '{{.State.Running}}' "ekklesia-${h}-routing-1" 2>/dev/null)" == true ]]; }
hrun touch "$(endpoint_of "$h")/stray"
installer h-stray 1 install --answers "${stage}/answers/h.env"
expect_output "a stray file in the endpoint" "the routing endpoint holds what is not this installation's, and nothing in it was changed"
expect_output "a stray file in the endpoint" "stray is not the installation's"
! routing_running || fail "the routing service still ran after a stray file was found in its endpoint."
hrun rm "$(endpoint_of "$h")/stray"
hrun chown 1000 "$(endpoint_of "$h")/ca.crt"
installer h-foreign-ca 1 install --answers "${stage}/answers/h.env"
expect_output "another owner's CA copy" "ca.crt is not a file of root's"
[[ "$(hrun stat -c '%u' "$(endpoint_of "$h")/ca.crt")" == 1000 ]] || fail "the installer changed an entry of another owner's."
! routing_running || fail "the routing service ran with another owner's entry in its endpoint."
hrun chown 0 "$(endpoint_of "$h")/ca.crt"
installer h-after-foreign 0 install --answers "${stage}/answers/h.env"
routing_running || fail "the routing service did not start again once its endpoint was as it must be."
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "H did not answer once its endpoint was safe again."
routing_started="$(docker inspect --format '{{.State.StartedAt}}' "ekklesia-${h}-routing-1")"
hrun chmod 2777 "$(endpoint_of "$h")"
installer h-loosened 0 install --answers "${stage}/answers/h.env"
expect_output "a loosened endpoint" "the routing service is stopped until its endpoint is as it must be."
[[ "$(hrun stat -c '%a' "$(endpoint_of "$h")")" == 2750 ]] || fail "a loosened endpoint directory was not set back to 2750."
[[ "$(docker inspect --format '{{.State.StartedAt}}' "ekklesia-${h}-routing-1")" != "$routing_started" ]] && routing_running ||
  fail "the routing service was not fenced and started again around the loosened endpoint."
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "H did not answer after its endpoint was set back."
pass "something foreign in the endpoint, or another owner's entry, fences the routing service and is never changed; a loosened mode is fenced, then set back"
# A directory above the endpoint that others can write fences the routing service before the run
# stops, and is never changed.
hrun chmod 0777 "${short_state_root}/.routing"
installer h-unsafe-parent 1 install --answers "${stage}/answers/h.env"
expect_output "an unsafe directory above the endpoint" "is not root's alone; the routing endpoint is never placed where another user could change it"
! routing_running || fail "the routing service still ran under a directory others can write."
[[ "$(hrun stat -c '%a' "${short_state_root}/.routing")" == 777 ]] || fail "the installer changed the unsafe directory above the endpoint."
hrun chmod 0755 "${short_state_root}/.routing"
installer h-safe-parent 0 install --answers "${stage}/answers/h.env"
routing_running || fail "the routing service did not start again once the directory above it was safe."
pass "a directory above the endpoint that others can write fences the routing service and is left as it is"

# The group is the installation's own: an install run never changes it, and omitted, the recorded one is used.
other_answers "$h" "$k_group" | put "${stage}/answers/h-regroup.env"
installer h-regroup 1 install --answers "${stage}/answers/h-regroup.env"
expect_output "a changed group" "PROXY_GROUP differs from what instance ${h} was installed with (group ${h_group})"
answers_for "$h" | sed "s#^STATE_ROOT=.*#STATE_ROOT=${short_state_root}#" | put "${stage}/answers/h-omitted.env"
installer h-omitted 0 install --answers "${stage}/answers/h-omitted.env"
expect_output "omitted networking" "Local readiness: verified through the routing endpoint."
pass "an install run never changes an installation's routing group; omitted, its recorded one is used"

# --- Internal certificates (ADR 0112 §8) ---------------------------------------------------------
# On H, whose routing service has a certificate of its own beside the database's and object storage's,
# and whose operator's proxy (the stand-in Caddy) verifies it: an external verifier for rotation. Every
# expired or nearly expired certificate here is TEST-ONLY, planted from H's own CA (plant-leaf).

step "Internal certificates on H: renewed when due, interruptions finished, failures reported, the CA rotated with overlapping trust"
h_tls="${etc_root}/${h}/tls"
h_routing_tls="${etc_root}/${h}/routing"
leaf_state() { # leaf_state <name>: `<state> <reason> <matched|mixed>`
  case "$1" in
  routing) host leaf-state "$h_tls" "$h_routing_tls" routing "${h}.installer.test" "storage.${h}.installer.test" ;;
  *) host leaf-state "$h_tls" "$h_tls" "$1" "$1" ;;
  esac
}
# h_ready: H answers ready, with its database, through its routing service, verified by the CA its
# endpoint holds. A restarted database is reconnected to on the API's next query, so a few tries.
h_ready() {
  local attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    [[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" != 200 ]] || return 0
    ((attempt == 10)) || sleep 3
  done
  return 1
}
h_maintenance() { installer "$1" "$2" maintenance certificates --answers "${stage}/answers/h.env"; }

# The transition from an installation the previous installer made: its tls step recorded with other
# inputs, its certificates valid. The step acts once, renews nothing, and restarts nothing.
h_containers="$(instance_state "$h" "$short_state_root" | grep '^/')"
h_fingerprints="$(hrun sh -c 'for f in "$@"; do openssl x509 -noout -fingerprint -sha256 -in "$f"; done' fp \
  "${h_tls}/postgres.crt" "${h_tls}/object-storage.crt" "${h_routing_tls}/routing.crt")"
hrun sh -c 'printf "inputs=sha256:%s\n" "$(printf "before S3b-1" | sha256sum | cut -d " " -f 1)" >"$1"' put \
  "${short_state_root}/${h}/steps/tls"
installer h-certificates-transition 0 install --answers "${stage}/answers/h.env"
expect_output "the transition" "The installation CA ends on"
grep -qF "tls: done, and verified again" <<<"$output" && fail "the transition did not act in H's tls step."
grep -qF "renewing it" <<<"$output" && fail "the transition renewed a certificate that was not due."
[[ "$(hrun sh -c 'for f in "$@"; do openssl x509 -noout -fingerprint -sha256 -in "$f"; done' fp \
  "${h_tls}/postgres.crt" "${h_tls}/object-storage.crt" "${h_routing_tls}/routing.crt")" == "$h_fingerprints" ]] ||
  fail "the transition replaced a certificate."
[[ "$(instance_state "$h" "$short_state_root" | grep '^/')" == "$h_containers" ]] || fail "the transition restarted a container."
pass "from the previous installer's installation, the tls step acts once, renews nothing that is not due, and restarts nothing"

# An expired certificate (#126): the install run's tls step renews it, and says nothing of a discard.
host plant-leaf "$h_tls" "$h_tls" object-storage 1000 -400 -1 object-storage
[[ "$(leaf_state object-storage)" == "due expired matched" ]] || fail "the planted certificate is not read as expired."
installer h-certificates-expired 0 install --answers "${stage}/answers/h.env"
expect_output "an expired certificate" "object-storage: expired; renewing it from the installation CA."
expect_output "an expired certificate" "object-storage: renewed; object-storage restarted and serves it, verified by name and chain."
grep -qiF "discard" <<<"$output" && fail "a run with an expired certificate spoke of a discard."
[[ "$(leaf_state object-storage)" == "valid ok matched" ]] || fail "the expired certificate was not renewed."
h_ready || fail "H was not ready after its object storage's certificate was renewed."
pass "an expired server certificate is renewed by the install run's tls step, verified by name and chain, and no discard is advised"

# In its last third, by the daily task: the database's, and the routing service's.
host plant-leaf "$h_tls" "$h_tls" postgres 70 -600 200 postgres
host plant-leaf "$h_tls" "$h_routing_tls" routing 0 -600 200 "${h}.installer.test" "storage.${h}.installer.test"
h_maintenance h-certificates-due 0
expect_output "certificates due" "postgres: less than a third of its lifetime is left; renewing it from the installation CA."
expect_output "certificates due" "postgres: renewed; postgres restarted and serves it, verified by name and chain."
expect_output "certificates due" "routing: renewed; routing restarted and serves it, verified by name and chain."
expect_output "certificates due" "Certificates: nothing needs the operator."
for name in postgres routing; do
  [[ "$(leaf_state "$name")" == "valid ok matched" ]] || fail "${name}'s certificate was not renewed."
done
h_ready || fail "H was not ready through its routing service, with its database, after the renewals."
pass "in their last third, the database's and the routing service's certificates are renewed by the daily task, restarted and verified"

# Interrupted at each move of a replacement: the next run finds the old pair or the new, and finishes.
for point in certificates:stage certificates:commit certificates:between certificates:restart; do
  host plant-leaf "$h_tls" "$h_tls" postgres 70 -600 200 postgres
  fault="$point"
  h_maintenance "h-certificates-${point#certificates:}" 137
  fault=""
  h_maintenance "h-certificates-after-${point#certificates:}" 0
  [[ "$point" == certificates:stage ]] || expect_output "after ${point}" "postgres: finishing a renewal an earlier run began."
  [[ "$(leaf_state postgres)" == "valid ok matched" ]] || fail "after an interruption at ${point}, postgres is not renewed and whole."
  hrun sh -c 'ls "$1" | grep -e "\.next$" -e "\.previous$" -e "\.renewal$"' list "$h_tls" &&
    fail "after an interruption at ${point}, a staged, previous or journal file was left behind."
  h_ready || fail "H was not ready after a renewal interrupted at ${point} was finished."
done
pass "a renewal interrupted while staging, after its journal, between its two renames, or before its restart is finished by the next run, never leaving a mix"

# Refused: the service cannot use the renewed pair. The previous one is put back and served, and the
# failure is reported at once, in status and Doctor's report, until a renewal succeeds.
host plant-leaf "$h_tls" "$h_tls" postgres 70 -600 200 postgres
fault=certificates:refuse
h_maintenance h-certificates-refused 1
fault=""
expect_output "a refused renewal" "postgres: postgres did not serve the renewed certificate, verified by name and chain. The previous certificate is put back."
[[ "$(leaf_state postgres)" == "due last-third matched" ]] || fail "the previous pair was not put back whole."
h_ready || fail "H was not ready with its database's previous certificate."
installer h-certificates-status 0 status --answers "${stage}/answers/h.env"
expect_output "status after a refused renewal" "WARNING: the last renewal of postgres's certificate failed"
hrun jq -e '.certificates.renewalFailure == {"id": "postgres", "reason": "refused", "at": .certificates.renewalFailure.at}' \
  "${short_state_root}/${h}/report/installation-report.json" >/dev/null || fail "the report does not carry the failed renewal."
h_maintenance h-certificates-after-refusal 0
[[ "$(leaf_state postgres)" == "valid ok matched" ]] || fail "postgres was not renewed once its service could use the pair."
hrun jq -e '.certificates | has("renewalFailure") | not' "${short_state_root}/${h}/report/installation-report.json" >/dev/null ||
  fail "a renewal that succeeded left the failure reported."
pass "a renewal the service refuses is rolled back, served as before, and reported at once until a renewal succeeds"

# Failed: the CA's key is not on the server. The pair in use stays, and the failure is reported; an
# install run goes on, with the warning.
host plant-leaf "$h_tls" "$h_tls" postgres 70 -600 200 postgres
hrun mv "${h_tls}/ca.key" "${stage}/h-ca.key"
h_maintenance h-certificates-keyless 1
expect_output "no CA key" "postgres's certificate could not be renewed:"
expect_output "no CA key" "The certificate in use is unchanged."
[[ "$(leaf_state postgres)" == "due last-third matched" ]] || fail "a failed renewal changed the pair in use."
installer h-certificates-keyless-install 0 install --answers "${stage}/answers/h.env"
expect_output "an install run without the CA key" "WARNING: The installation CA's key (ca.key) is not in"
h_ready || fail "H was not ready while its CA's key was away."
hrun mv "${stage}/h-ca.key" "${h_tls}/ca.key"
h_maintenance h-certificates-key-back 0
[[ "$(leaf_state postgres)" == "valid ok matched" ]] || fail "postgres was not renewed once the CA's key was back."
pass "without the CA's key, the pair in use is kept and the failure reported; an install run still completes; with the key back, it is renewed"

# Damaged: a server key gone. The install run stops and says how to restore or reissue it, never to
# discard; the operator's --reissue issues a new pair.
hrun mv "${h_tls}/postgres.key" "${stage}/h-postgres.key"
installer h-certificates-damaged 1 install --answers "${stage}/answers/h.env"
expect_output "a missing key" "ekklesia-install maintenance certificates --instance ${h} --reissue postgres"
grep -qiF "discard" <<<"$output" && fail "a run with a missing key spoke of a discard."
installer h-certificates-reissue 0 maintenance certificates --answers "${stage}/answers/h.env" --reissue postgres
[[ "$(leaf_state postgres)" == "valid ok matched" ]] || fail "--reissue did not issue a new pair for postgres."
hrun rm "${stage}/h-postgres.key"
h_ready || fail "H was not ready after its database's pair was reissued."
pass "a missing server key stops the run with how to restore or reissue it, never a discard; --reissue issues a new pair from the CA"

# CA rotation, attended, with overlapping trust. The stand-in Caddy is the operator's proxy: it reads the
# endpoint's ca.crt when it starts, so taking the bundle is restarting it.
installer h-rotate-begin 0 ca-rotate --answers "${stage}/answers/h.env"
expect_output "rotation begun" "your proxy on this host, which verifies the routing endpoint against $(endpoint_of "$h")/ca.crt"
[[ "$(hrun grep -c 'BEGIN CERTIFICATE' "${h_tls}/ca.crt")" == 2 ]] || fail "the trust bundle is not the old CA and the new."
hrun cmp -s "${h_tls}/ca.crt" "$(endpoint_of "$h")/ca.crt" || fail "the routing endpoint does not hold the trust bundle."
h_ready || fail "H was not ready with the trust bundle."
installer h-rotate-early 1 ca-rotate --answers "${stage}/answers/h.env" --finish --confirm "$h"
expect_output "finished early" "the rotation is not confirmed and reissued yet"
docker restart "${project}-caddy-h" >/dev/null
fault=ca-rotate:signer
installer h-rotate-signer 137 ca-rotate --answers "${stage}/answers/h.env" --confirm "$h"
fault=""
h_ready || fail "H was not ready after a rotation was interrupted as the new CA began to sign."
installer h-rotate-confirm 0 ca-rotate --answers "${stage}/answers/h.env" --confirm "$h"
expect_output "rotation confirmed" "Every server certificate is issued by the new CA, and verified by name and chain."
for name in postgres object-storage routing; do
  [[ "$(leaf_state "$name")" == "valid ok matched" ]] || fail "${name} was not reissued from the new CA."
done
h_ready || fail "H was not ready with its certificates reissued from the new CA."
installer h-rotate-soon 1 ca-rotate --answers "${stage}/answers/h.env" --finish --confirm "$h"
expect_output "finished within the overlap" "the old CA stays trusted for 24 hours after the reissue"
hrun sed -i 's/^reissued=.*/reissued=2000-01-01T00:00:00Z/' "${h_tls}/rotation/state"
installer h-rotate-finish 0 ca-rotate --answers "${stage}/answers/h.env" --finish --confirm "$h"
expect_output "rotation finished" "The rotation is finished."
[[ "$(hrun grep -c 'BEGIN CERTIFICATE' "${h_tls}/ca.crt")" == 1 ]] || fail "the old CA is still trusted after the rotation finished."
hrun cmp -s "${h_tls}/ca.crt" "$(endpoint_of "$h")/ca.crt" || fail "the routing endpoint does not hold the new CA alone."
hrun sh -c 'ls "$1"/archive/*/previous.crt >/dev/null && ! ls "$1"/archive/*/ca.key 2>/dev/null' archive "$h_tls" ||
  fail "the old CA was not archived, or the new CA's key was archived with it."
docker restart "${project}-caddy-h" >/dev/null
h_ready || fail "H was not ready with the new CA alone."
# The rotation leaves nothing for an install run to do: every step but Doctor is verified again.
installer h-after-rotation 0 install --answers "${stage}/answers/h.env"
[[ "$(steps_acted)" == doctor ]] || fail_acted "after the rotation, an install run did more than Doctor's checks"
pass "ca-rotate: the bundle everywhere first, reissue only once confirmed, interrupted and resumed, the finish refused early and within the overlap, then the new CA alone, which an install run verifies again"

# Discard (K: its owner is pending): its routing service, ingress network and endpoint go with it.
installer k-discard 0 discard --answers "${stage}/answers/k.env" --confirm "$k"
[[ -z "$(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${k}")" &&
  -z "$(docker network ls --quiet --filter "label=com.docker.compose.project=ekklesia-${k}")" ]] ||
  fail "K's discard left containers or networks behind."
hrun test ! -e "$(endpoint_of "$k")" -a ! -e "${short_state_root}/${k}" -a ! -e "${etc_root}/${k}" ||
  fail "K's discard left its endpoint, state or configuration."
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "discarding K disturbed H."
docker rm --force "${project}-caddy-h" >/dev/null
pass "discarding an installation behind a proxy on this host removes its routing service, ingress network and endpoint, and leaves the other installation as it was"

fi # builder
if runs_part tunnel; then

# --- Networking: an existing Cloudflare Tunnel (PROXY=tunnel, TUNNEL=existing) ---------------------

step "An existing Cloudflare Tunnel (ADR 0113): closed until publish, and then only through the exposure gate"
# Its own part: after the builder part's sections it alone set how long CI took. It needs H, the
# PROXY=other installation from before part 2b that it upgrades and that a discard beside it must
# leave alone. When the builder part has not run first, H is made here, before anything of this
# section, as that part makes it, and nothing else of that part is needed.
if ! runs_part builder; then
  make_h_alone
fi
# Nothing real: no Cloudflare account, tunnel, token or DNS. The installer's own connector, the pinned
# cloudflared, is given TEST-ONLY tokens that are one line, as the installer requires, but not a
# connector token's base64: cloudflared refuses them at once and never leaves this host. It exits, and
# Docker starts it again, harmlessly, as with no token. A stand-in connector run here carries the
# tests' requests instead, as a connector would: started only when the token volume holds a token, on
# the installation's tunnel network, to tunnel-gate:8443 over HTTPS verified against the installation
# CA, with CF-Connecting-IP naming the visitor. Only the tests' own clients reach it.
cloudflared_image="$(sed -n 's/^[[:space:]]*image: \(cloudflare\/cloudflared:[^[:space:]]*\)$/\1/p' deploy/compose.tunnel.yaml)"
[[ "$cloudflared_image" == cloudflare/cloudflared:*@sha256:* ]] || fail "compose.tunnel.yaml's pinned cloudflared image was not found."
# The stand-in is the pinned nginx of the PROXY=other section above, in this part too.
[[ "$nginx_image" == nginx:*@sha256:* ]] || fail "the stand-in's pinned nginx image is not set."
# The guard binds a tunnel to its host's machine id (ADR 0109 §7): the installer, in the harness,
# reads the Docker host's, as on a host it reads its own.
t_files="${stage}/tunnel"
hrun install -d -m 700 "$t_files" "${stage}/t-saved"
# TEST-ONLY tokens. Each answers file names its path; the installer reads the content alone, once.
printf 'TEST-ONLY-connector-token-1\n' | put "${t_files}/token-1"
printf 'TEST-ONLY-connector-token-2\n' | put "${t_files}/token-2"
t_hosts="${t}.installer.test storage.${t}.installer.test"
t_answers() { # t_answers <instance> [extra lines]
  answers_for "$1" "PROXY=tunnel"$'\n'"TUNNEL=existing"$'\n'"PRIVATE=no"$'\n'"PUBLIC_HOSTNAMES=$1.installer.test storage.$1.installer.test"$'\n'"${2:-}"
}
t_answers "$t" "TUNNEL_TOKEN_FILE=${t_files}/token-1"$'\n' | put "${stage}/answers/t.env"
t_answers "$t" | put "${stage}/answers/t-run.env"
t_answers "$t" "TUNNEL_TOKEN_FILE=${t_files}/token-2"$'\n' | put "${stage}/answers/t-token-2.env"

# The token file is checked through the descriptor it is read from (ADR 0109 §3): on this host's
# kernel, not a stub.
printf 'TEST-ONLY-connector-token-1\n' | put "${t_files}/loose"
hrun chmod 644 "${t_files}/loose"
hrun ln -s "${t_files}/token-1" "${t_files}/link"
printf 'TEST-ONLY-connector-token-1\n' | put "${t_files}/foreign"
hrun chown 1000 "${t_files}/foreign"
for refusal in "loose:its mode is 644: it must be 600 or stricter" "link:its path is a symbolic link" \
  "foreign:it is not root's: it must be owned by root"; do
  name="${refusal%%:*}"
  t_answers "$t" "TUNNEL_TOKEN_FILE=${t_files}/${name}"$'\n' | put "${stage}/answers/t-${name}.env"
  installer "t-token-${name}" 1 install --answers "${stage}/answers/t-${name}.env"
  expect_output "a ${name} token file" "${refusal#*:}"
  grep -qF "TEST-ONLY-connector-token" <<<"$output" && fail "a refusal printed the token."
  hrun test ! -e "${etc_root}/${t}" || fail "the refused ${name} token file let the install make a directory."
done
pass "a token file of another mode, behind a symbolic link, or not root's is refused before anything is made, without its content"

# T, its owner pending: installed and healthy, and nothing is published.
installer t-install 3 install --answers "${stage}/answers/t.env"
expect_output "T" "tunnel: your Cloudflare Tunnel's connector token, its journal and the exposure gate, closed until publish"
expect_output "T" "Your own file, ${t_files}/token-1, is never deleted by the installer: you may delete it now."
expect_output "T" "publish: not yet: nothing is published before the initial owner exists"
expect_output "T" "Local readiness: closed until the initial owner exists."
t_prefix="$(hrun sed -n 's/^tunnel-subnet=\(.*\)\.0\/24$/\1/p' "${etc_root}/${t}/network")"
[[ "$t_prefix" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "T's tunnel subnet was not recorded."
t_gate="${t_prefix}.126"
t_image="$(image_of "$t")"
t_state="${etc_root}/${t}/tunnel/state"
t_container() { printf 'ekklesia-%s-%s-1' "$t" "$1"; }
# T's facts, for a re-run's comparison. Its connector, given a token it refuses, exits and is started
# again by Docker all along: that container is compared by its identity alone.
t_facts() { instance_state "$t" | sed "s#^\(/ekklesia-${t}-tunnel-1 [^ ]*\) .*#\1#"; }
# What the connector's token volume holds: absent, or the copy's owner, mode and size.
t_token_copy() {
  docker run --rm --network none "${label[@]}" -v "ekklesia-${t}_tunnel-token:/volume:ro" --entrypoint sh "$postgres_image" \
    -c 'if [ -e /volume/token ]; then stat -c "%u %a %s" /volume/token; else echo absent; fi'
}
# t_refuses: the gate refuses a connection, from where the connector stands (deploy/scripts/tunnel-check.mjs).
t_refuses() {
  docker run --rm --network "ekklesia-${t}_tunnel" --read-only --cap-drop ALL "${label[@]}" \
    -v "${stage}/src/deploy/scripts:/check:ro" --entrypoint node "$t_image" \
    /check/tunnel-check.mjs refuses "$t_gate" 8443 >/dev/null 2>&1
}
# t_ready: the Dashboard and the API's readiness through the gate, as the connector reaches them.
t_ready() {
  docker run --rm --network "ekklesia-${t}_tunnel" --read-only --cap-drop ALL "${label[@]}" \
    -v "${stage}/src/deploy/scripts/ingress-check.mjs:/check/ingress-check.mjs:ro" \
    -v "${etc_root}/${t}/tls/ca.crt:/check/ca.crt:ro" \
    -e "CHECK_API_ORIGIN=https://${t}.installer.test" -e "CHECK_DASHBOARD_ORIGIN=https://${t}.installer.test" \
    -e "CHECK_ADDRESS=${t_gate}" -e CHECK_PORT=8443 -e CHECK_CA_FILE=/check/ca.crt \
    --entrypoint node "$t_image" /check/ingress-check.mjs >/dev/null 2>&1
}
# t_wait_open <what>: the path open again, opened by the guard as it runs now. The connector has its
# token again, which the guard gives once it evaluates the path open, renewing its lease as it does,
# and the Dashboard and the API answer through the gate. The gate alone can open on the last lease of a
# guard that was stopped, killed or started again, as soon as the fence is gone. That lease is still
# current for up to 10 s, and a closing measured next would count its expiry as its own.
t_wait_open() {
  for _ in $(seq 1 60); do
    [[ "$(t_token_copy)" != absent ]] && t_ready && return 0
    sleep 1
  done
  fail "T's path did not open again through its gate within 60 s ($1)."
}
t_wait_closed() {
  for _ in $(seq 1 30); do
    t_refuses && [[ "$(t_token_copy)" == absent ]] && return 0
    sleep 1
  done
  fail "T's path did not close within 30 s, its gate refusing and the connector's token taken away ($1)."
}
[[ "$(t_token_copy)" == absent ]] || fail "T's connector was given its token before the owner existed."
t_refuses || fail "T's exposure gate admitted a connection before the owner existed."
hrun test ! -e "${t_state}/clear" || fail "T was cleared before its owner existed."
[[ "$(hrun stat -c '%u:%g %a' "${etc_root}/${t}/tunnel/connector/token")" == "0:0 400" ]] &&
  hrun cmp -s "${t_files}/token-1" "${etc_root}/${t}/tunnel/connector/token" ||
  fail "T's stored token is not the one given, root's with mode 400."
hrun test -f "${t_files}/token-1" || fail "the installer deleted the operator's token file."
pass "T, its owner pending, exits 3: its token is stored, root's and mode 400, the operator's file kept; no clearance is written, the connector has no token, and the gate refuses"

# Its networks: the connector with the gate alone and a way out of its own; the routing service on the
# ingress network and the tunnel's origin network; the guard on none. Each bounded and hardened.
t_networks() {
  docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$(t_container "$1")"
}
[[ "$(t_networks tunnel)" == "ekklesia-${t}_tunnel ekklesia-${t}_tunnel-egress " ]] || fail "T's connector is on $(t_networks tunnel)."
[[ "$(t_networks tunnel-gate)" == "ekklesia-${t}_tunnel ekklesia-${t}_tunnel-origin " ]] || fail "T's gate is on $(t_networks tunnel-gate)."
[[ "$(t_networks routing)" == "ekklesia-${t}_ingress ekklesia-${t}_tunnel-origin " ]] || fail "T's routing service is on $(t_networks routing)."
[[ "$(t_networks tunnel-guard)" == "none " ]] || fail "T's guard is on $(t_networks tunnel-guard)."
for service in tunnel tunnel-gate tunnel-guard routing; do
  facts="$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}} {{json .HostConfig.PortBindings}}' "$(t_container "$service")")"
  [[ "$facts" == 'true [ALL] [no-new-privileges:true] {}' ]] || fail "T's ${service} is not read-only, without capabilities and new privileges, and unpublished: ${facts}."
  limits="$(docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}}' "$(t_container "$service")")"
  [[ "$limits" =~ ^[1-9][0-9]*\ [1-9][0-9]*\ [1-9][0-9]*$ ]] || fail "T's ${service} has no memory, CPU and process limits: ${limits}."
done
[[ "$(docker inspect --format '{{.HostConfig.CapAdd}}' "$(t_container tunnel-guard)")" =~ ^\[(CAP_)?CHOWN\]$ ]] ||
  fail "T's guard holds another capability than CHOWN."
[[ "$(docker inspect --format '{{json .Config.Env}}' "$(t_container tunnel)")" != *TUNNEL_TOKEN* ]] ||
  fail "T's connector has TUNNEL_TOKEN in its environment, which would override its token file."
mapfile -t t_command < <(docker inspect --format '{{range .Config.Cmd}}{{println .}}{{end}}' "$(t_container tunnel)" | sed '/^$/d')
[[ "${t_command[*]}" == "tunnel --metrics ${t_prefix}.125:20241 run --token-file /run/ekklesia-tunnel/token" ]] ||
  fail "T's connector runs '${t_command[*]}'."
[[ "$(docker inspect --format '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}}:{{.RW}} {{end}}' "$(t_container tunnel)")" == \
  *"volume:ekklesia-${t}_tunnel-token:/run/ekklesia-tunnel:false "* ]] || fail "T's connector does not read its token volume read-only."
[[ "$(docker inspect --format '{{index .Config.Healthcheck.Test 3}}' "$(t_container tunnel-gate)")" == --check ]] ||
  fail "T's gate's health check is not the watchdog's report."
pass "the connector shares a network with the gate alone, reads the token file from its volume, read-only, with no TUNNEL_TOKEN; the gate, guard, connector and routing service are each read-only, unprivileged and limited"

# The real connector image, offline, exactly as the service runs it: its flags and its token volume,
# in a network namespace holding the connector's address and no way out. With a TEST-ONLY token of the
# right shape it starts the tunnel (Cloudflare unreachable, it then stops); with none it exits at once.
fake_token="$(hrun sh -c 'printf "{\"a\":\"00000000000000000000000000000000\",\"t\":\"00000000-0000-4000-8000-000000000000\",\"s\":\"%s\"}" "$(head -c 32 /dev/zero | base64 -w0)" | base64 -w0')"
docker volume create "${label[@]}" "${project}-t-token" >/dev/null
docker run --rm --network none "${label[@]}" -v "${project}-t-token:/volume" --entrypoint sh "$postgres_image" \
  -c 'printf "%s\n" "$1" >/volume/token && chown 65532:65532 /volume/token && chmod 400 /volume/token && chmod 711 /volume' \
  token "$fake_token"
docker run --detach --name "${project}-t-offline" --network none --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" \
  --entrypoint sh "$postgres_image" -c "ip addr add ${t_prefix}.125/32 dev lo && exec sleep 300" >/dev/null
sleep 1
offline() { # offline <token volume>: the service's image, flags, user and mounts, without a network
  timeout 60 docker run --rm --network "container:${project}-t-offline" --read-only --tmpfs /tmp --cap-drop ALL \
    --security-opt no-new-privileges "${label[@]}" -v "$1:/run/ekklesia-tunnel:ro" \
    -v "${etc_root}/${t}/tls/ca.crt:/etc/ekklesia/ca.crt:ro" "$cloudflared_image" "${t_command[@]}" 2>&1
}
cf_output="$(offline "${project}-t-token")" && fail "cloudflared ran on with no way to Cloudflare."
grep -q "Starting tunnel tunnelID=00000000-0000-4000-8000-000000000000" <<<"$cf_output" &&
  grep -q "Generated Connector ID: " <<<"$cf_output" || {
  tail -n 20 <<<"$cf_output" >&2
  fail "the pinned cloudflared did not start the tunnel from its token file under the service's flags, user and mounts."
}
grep -qF "$fake_token" <<<"$cf_output" && fail "cloudflared printed its token."
cf_output="$(offline "ekklesia-${t}_tunnel-token")" && fail "cloudflared ran with no token."
grep -q "Failed to read token file" <<<"$cf_output" || {
  tail -n 5 <<<"$cf_output" >&2
  fail "cloudflared did not stop for want of its token."
}
docker rm --force "${project}-t-offline" >/dev/null
docker volume rm "${project}-t-token" >/dev/null
pass "the pinned cloudflared, offline under the service's exact flags, user and mounts, starts the tunnel from a token of the right shape without printing it, and exits at once without one"

# The stand-in connector: TEST-ONLY certificate for the visitors' side, the installation CA for the gate's.
# Two networks for its visitors, as for the stand-ins on this host: the deploy smoke's sign-in check needs
# a client address of its own, because its edge checks exhaust the sign-in limiter for theirs on purpose.
t_clients="${project}-t-clients"
docker network create --internal "${label[@]}" "$t_clients" >/dev/null || fail "the stand-in's clients' network could not be made."
docker network create --internal "${label[@]}" "${t_clients}-s" >/dev/null ||
  fail "the stand-in's second clients' network could not be made."
# t_join_clients: the stand-in connector, started again, joins both of its visitors' networks.
t_join_clients() {
  docker network connect "$t_clients" "${project}-t-connector" &&
    docker network connect "${t_clients}-s" "${project}-t-connector" ||
    fail "the stand-in could not join its clients' networks."
}
hrun sh -c 'cd "$1" && openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -days 2 \
  -subj "/CN=TEST-ONLY tunnel stand-in" -addext "subjectAltName=DNS:$2,DNS:storage.$2" -keyout t-connector.key -out t-connector.crt 2>/dev/null &&
  chmod 644 t-connector.key t-connector.crt && cat t-connector.crt "$3" >t-client-ca.pem && chmod 644 t-client-ca.pem' \
  tls "$stage" "${t}.installer.test" "${etc_root}/${t}/tls/ca.crt" || fail "the stand-in's TEST-ONLY certificate could not be made."
{
  printf 'worker_processes 1;\npid /tmp/nginx.pid;\nevents {}\nhttp {\n'
  printf '  client_body_temp_path /tmp/client;\n  proxy_temp_path /tmp/proxy;\n  fastcgi_temp_path /tmp/fastcgi;\n'
  printf '  uwsgi_temp_path /tmp/uwsgi;\n  scgi_temp_path /tmp/scgi;\n  access_log off;\n'
  printf "  map \$http_upgrade \$connection_upgrade {\n    default upgrade;\n    '' close;\n  }\n"
  printf '  server {\n    listen 443 ssl;\n    http2 on;\n    server_name %s.installer.test storage.%s.installer.test;\n' "$t" "$t"
  printf '    ssl_certificate /etc/nginx/test.crt;\n    ssl_certificate_key /etc/nginx/test.key;\n    client_max_body_size 32m;\n'
  printf '    location / {\n      proxy_pass https://tunnel-gate:8443;\n      proxy_http_version 1.1;\n'
  printf '      proxy_buffering off;\n      proxy_request_buffering off;\n      proxy_read_timeout 1h;\n'
  printf '      proxy_set_header Host $host;\n      proxy_set_header CF-Connecting-IP $remote_addr;\n'
  printf '      proxy_set_header Upgrade $http_upgrade;\n      proxy_set_header Connection $connection_upgrade;\n'
  printf '      proxy_ssl_server_name on;\n      proxy_ssl_name $host;\n      proxy_ssl_verify on;\n'
  printf '      proxy_ssl_verify_depth 2;\n      proxy_ssl_trusted_certificate /etc/ekklesia/ca.crt;\n    }\n  }\n}\n'
} | hrun sh -c 'cat >"$1" && chmod 644 "$1"' put "${stage}/t-connector.conf"
t_stand_in() {
  docker rm --force "${project}-t-connector" >/dev/null 2>&1 || true
  docker run --detach --name "${project}-t-connector" "${label[@]}" --network "ekklesia-${t}_tunnel" \
    --user 65532:65532 --read-only --tmpfs /tmp:uid=65532 --cap-drop ALL --security-opt no-new-privileges \
    -v "ekklesia-${t}_tunnel-token:/run/ekklesia-tunnel:ro" -v "${etc_root}/${t}/tls/ca.crt:/etc/ekklesia/ca.crt:ro" \
    -v "${stage}/t-connector.conf:/etc/nginx/nginx.conf:ro" -v "${stage}/t-connector.crt:/etc/nginx/test.crt:ro" \
    -v "${stage}/t-connector.key:/etc/nginx/test.key:ro" --entrypoint sh "$nginx_image" -c '
      if [ ! -r /run/ekklesia-tunnel/token ] || [ ! -s /run/ekklesia-tunnel/token ]; then
        echo "no connector token: not started"
        exit 1
      fi
      exec nginx -g "daemon off;"' >/dev/null
}
t_stand_in
[[ "$(docker wait "${project}-t-connector")" == 1 && "$(docker logs "${project}-t-connector" 2>&1)" == *"no connector token"* ]] ||
  fail "the stand-in connector started without a token."
pass "the stand-in connector, like the real one, does not start while the token volume is empty"

# The owner, then publish: the last step, now that Doctor's required checks have passed.
t_password="$(openssl rand -hex 24)"
installer_with_password t-owner 0 "$t_password" install --answers "${stage}/answers/t.env"
expect_output "T, published" "publish: opening your tunnel's path, now that Doctor's required checks have passed and the initial owner exists"
expect_output "T, published" "The path is open: the guard gave the connector its token, and the installation answers through the exposure gate."
expect_output "T, published" "Local readiness: verified through the exposure gate, where your tunnel's connector reaches the installation."
expect_output "T, published" "Connector: not connected to Cloudflare yet"
expect_output "T, published" "Not checked at Cloudflare."
expect_output "T, published" "Public DNS and TLS: not verified (which is not a failure of the installation):"
expect_output "T, published" "Independent external accessibility: unverified."
expect_output "T, published" "${t}.installer.test: service https://tunnel-gate:8443; Origin Server Name ${t}.installer.test; CA Pool /etc/ekklesia/ca.crt;"
expect_output "T, published" "No TLS Verify off; HTTP Host Header left empty."
[[ "$(grep -n 'publish: opening' <<<"$output" | cut -d: -f1)" -gt "$(grep -n 'owner: ' <<<"$output" | head -n 1 | cut -d: -f1)" ]] ||
  fail "T was published before its owner step."
[[ "$(t_token_copy)" == "65532 400 "* ]] || fail "the guard's copy of T's token is $(t_token_copy), not the connector's alone."
hrun test -f "${t_state}/clear" -a ! -e "${t_state}/fence" || fail "T's clearance is not written, or its fence not removed."
t_stand_in
sleep 2
t_join_clients
# t_client <mode>: the deploy smoke's own client, through the stand-in by host name, from an address of
# its own (the session check's on the second network), and on T's ingress network for the storage check,
# which writes to object storage as the API does.
t_client() {
  local mode="$1" client="${project}-client-t-$1" storage_address network="$t_clients" t_stand_in_address
  [[ "$mode" != session ]] || network="${t_clients}-s"
  t_stand_in_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${network}\").IPAddress}}" "${project}-t-connector")" ||
    fail "the stand-in's address could not be read."
  storage_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"ekklesia-${t}_ingress\").IPAddress}}" "$(t_container object-storage)")" ||
    fail "T's object storage could not be inspected."
  S3_ACCESS_KEY="$(hrun sed -n 's/^S3_ACCESS_KEY=//p' "${etc_root}/${t}/env/ekklesia.env")" \
    S3_SECRET_KEY="$(hrun sed -n 's/^S3_SECRET_KEY=//p' "${etc_root}/${t}/env/ekklesia.env")" \
    SMOKE_OWNER_PASSWORD="$t_password" \
    docker create --name "$client" --read-only --cap-drop ALL --security-opt no-new-privileges "${label[@]}" \
    -e S3_ACCESS_KEY -e S3_SECRET_KEY -e SMOKE_OWNER_PASSWORD --network "$network" \
    --add-host "${t}.installer.test:${t_stand_in_address}" --add-host "storage.${t}.installer.test:${t_stand_in_address}" \
    --add-host "object-storage:${storage_address}" \
    -e NODE_EXTRA_CA_CERTS=/smoke/ca.pem -e "SMOKE_HOSTNAME=${t}.installer.test" \
    -e "SMOKE_STORAGE_HOSTNAME=storage.${t}.installer.test" -e "SMOKE_OWNER_EMAIL=owner@${t}.installer.test" \
    -v "${repository_root}/scripts/lib/deploy-smoke-client.mjs:/smoke/client.mjs:ro" \
    -v "${stage}/t-client-ca.pem:/smoke/ca.pem:ro" \
    --entrypoint node "$t_image" /smoke/client.mjs "$mode" >/dev/null || return 1
  docker network connect "ekklesia-${t}_ingress" "$client" || return 1
  docker start --attach "$client"
  local status=$?
  docker rm --force "$client" >/dev/null 2>&1
  return "$status"
}
# The edge checks exhaust the sign-in limiter for their own client on purpose; the session's client,
# another address, is not limited by them: the gate's CF-Connecting-IP names each visitor.
for check in edge session; do
  client_output="$(t_client "$check" 2>&1)" || {
    tail -n 30 <<<"$client_output" >&2
    docker logs --tail 20 "${project}-t-connector" >&2
    fail "the deploy smoke's ${check} checks failed through the stand-in connector."
  }
done
pass "published last, after Doctor and the owner: the guard gives the connector its token, and through a connector the deploy smoke's edge and sign-in checks pass, each visitor named by CF-Connecting-IP; the run reports its four readiness lines, none inferred, and the origin settings to give the route"

# The token is never in an output, the answers, the record, a log, an argument or an environment.
leaks="$(hrun sh -c 'grep -rlF "TEST-ONLY-connector-token" "$1" "$2" "$3" 2>/dev/null | grep -v "^$2/tunnel/connector/token\$" || true' \
  leaks "${stage}/runs" "${etc_root}/${t}" "${state_root}/${t}")"
[[ -z "$leaks" ]] || fail "T's token appears in ${leaks//$'\n'/, }."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${t}"); do
  [[ "$(docker inspect --format '{{json .Config.Env}} {{json .Config.Cmd}} {{json .Args}}' "$id")" != *TEST-ONLY-connector-token* ]] ||
    fail "T's token is in a container's environment or arguments."
  [[ "$(docker logs "$id" 2>&1)" != *TEST-ONLY-connector-token* ]] || fail "T's token is in a container's log."
done
installer t-other-token 1 install --answers "${stage}/answers/t-token-2.env"
expect_output "another token" "TUNNEL_TOKEN_FILE names another token than the one instance ${t} was installed with. An install run never replaces it: replace it with ekklesia-install tunnel-provision"
hrun cmp -s "${t_files}/token-1" "${etc_root}/${t}/tunnel/connector/token" || fail "the refused run changed T's stored token."
pass "the token appears in no output, answers file, record, state, log, argument or environment; another token is refused by an install run, naming tunnel-provision, and changes nothing"

# The bounds, on the deployed gate (ADR 0109 §8, §10): held connections end within 2 s of a closing.
# A 32 MiB object for the download, put in T's object storage as the API puts one.
t_download="$(S3_ACCESS_KEY="$(hrun sed -n 's/^S3_ACCESS_KEY=//p' "${etc_root}/${t}/env/ekklesia.env")" \
  S3_SECRET_KEY="$(hrun sed -n 's/^S3_SECRET_KEY=//p' "${etc_root}/${t}/env/ekklesia.env")" \
  docker run --rm --network "ekklesia-${t}_ingress" --read-only --cap-drop ALL "${label[@]}" \
  -e S3_ACCESS_KEY -e S3_SECRET_KEY -e "STORAGE_HOSTNAME=storage.${t}.installer.test" \
  --add-host "object-storage:$(docker inspect --format "{{(index .NetworkSettings.Networks \"ekklesia-${t}_ingress\").IPAddress}}" "$(t_container object-storage)")" \
  -e NODE_EXTRA_CA_CERTS=/check/ca.crt -v "${etc_root}/${t}/tls/ca.crt:/check/ca.crt:ro" \
  -v "${stage}/src/scripts/lib/tunnel-streams.mjs:/check/tunnel-streams.mjs:ro" \
  --entrypoint node "$t_image" /check/tunnel-streams.mjs prepare)" ||
  fail "the download's object could not be put in T's object storage (${t_download})."
[[ "$t_download" == /* ]] || fail "the download's object has no signed path."
# t_measure <name> <bound in ms> <closed|guard|guard-fence|reopens|restarts> <close command...>: two
# keep-alive sessions and a download read slowly, held through T's gate from where the connector stands
# (scripts/lib/tunnel-streams.mjs); then the command closes the path, printing the moment it did as its
# last line. Every connection must end within the bound, counted from that moment or, for `guard`,
# from the lease's last renewal; then a new one is refused, unless the path reopens by itself
# (`reopens`: tunnel-provision; `restarts`: Docker starting a gate its watchdog ended, where the gate's
# own connections are counted: see tunnel-streams.mjs). Prints the time it took. `guard-fence` is
# `guard`, and where the command left a fence, every connection must also have ended within the first
# bound, 2 s, of the fence's writing, its modification time: it prints both times, `-` for no fence.
# t_gate_logs: the gate's and the guard's latest lines, with Docker's times, for a failure's evidence.
# They name states and reasons, never a token.
t_gate_logs() {
  local service
  for service in tunnel-gate tunnel-guard; do
    echo "--- ${service}, $(docker inspect --format 'restarted {{.RestartCount}} times, started {{.State.StartedAt}}' "$(t_container "$service")" 2>&1), latest lines:" >&2
    docker logs --timestamps --tail 25 "$(t_container "$service")" >&2 2>&1 || true
  done
}
t_measure() {
  local name="$1" bound="$2" from="$3" holder="${project}-t-hold" scope=all applied log ended start took count fenced none
  shift 3
  [[ "$from" != restarts ]] || scope=gate
  docker rm --force "$holder" >/dev/null 2>&1 || true
  docker run --detach --name "$holder" "${label[@]}" --network "container:$(t_container tunnel-gate)" \
    --read-only --cap-drop ALL --security-opt no-new-privileges \
    -v "ekklesia-${t}_tunnel-lease:/lease:ro" -v "${etc_root}/${t}/tls/ca.crt:/check/ca.crt:ro" \
    -v "${stage}/src/scripts/lib/tunnel-streams.mjs:/check/tunnel-streams.mjs:ro" \
    --entrypoint node "$t_image" /check/tunnel-streams.mjs hold "$t_gate" 8443 "${t}.installer.test" \
    "storage.${t}.installer.test" "$t_download" /lease/lease "$scope" >/dev/null || fail "${name}: the streams could not be started."
  for _ in $(seq 1 120); do
    log="$(docker logs "$holder" 2>&1)"
    grep -q '^\(established\|failed\) ' <<<"$log" && break
    sleep 0.25
  done
  grep -q '^established ' <<<"$log" || {
    printf '%s\n' "$log" >&2
    fail "${name}: the streams were not established through T's gate."
  }
  count="$(sed -n 's/^established [0-9]* //p' <<<"$log")"
  ((count >= 6)) || fail "${name}: only ${count} connections were established through the gate."
  if [[ "$from" == guard* ]]; then
    # Counted from the lease's last renewal: the holder sees one (every 2 s) before the guard fails.
    for _ in $(seq 1 40); do
      log="$(docker logs "$holder" 2>&1)"
      grep -q '^renewed ' <<<"$log" && break
      sleep 0.25
    done
    grep -q '^renewed ' <<<"$log" || {
      printf '%s\n' "$log" >&2
      t_gate_logs
      fail "${name}: the guard's lease was not seen renewed before it failed."
    }
  fi
  # Nothing has ended the connections yet: an ending before the command's would be measured as its.
  none='^connections 0 0 '
  [[ "$scope" != gate ]] || none='^connections 0 '
  ! grep -q "$none" <<<"$(docker logs "$holder" 2>&1)" || {
    docker logs "$holder" >&2
    t_gate_logs
    fail "${name}: the connections through T's gate ended before the path was closed."
  }
  applied="$("$@")" || fail "${name}: T's path could not be closed."
  [[ "$(docker wait "$holder")" == 0 ]] || {
    docker logs "$holder" >&2
    t_gate_logs
    fail "${name}: the connections through T's gate did not end."
  }
  log="$(docker logs "$holder" 2>&1)"
  docker rm --force "$holder" >/dev/null
  ended="$(sed -n 's/^ended //p' <<<"$log")"
  if [[ "$from" == guard* ]]; then
    start="$(awk -v ended="$ended" '$1 == "renewed" && $2 <= ended { last = $2 } END { print last }' <<<"$log")"
    [[ -n "$start" ]] || {
      printf '%s\n' "$log" >&2
      t_gate_logs
      fail "${name}: the guard's lease was never seen renewed."
    }
  else
    start="${applied##*$'\n'}"
  fi
  took=$((ended - start))
  ((took >= 0 && took <= bound)) || {
    t_gate_logs
    fail "${name}: the connections through the gate ended ${took} ms after it, beyond ${bound} ms."
  }
  [[ "$from" == reopens || "$from" == restarts ]] || t_refuses || fail "${name}: T's gate admitted a new connection."
  if [[ "$from" == guard-fence ]]; then
    # The file's modification time comes from the kernel's coarse clock, at most a tick behind the one
    # the holder reads, and it is set before the rename that makes the fence count: never later than
    # the closing.
    fenced="$(hrun sh -c 'if [ -e "$1" ]; then date -r "$1" +%s%3N; fi' fence "${t_state}/fence")"
    if [[ -n "$fenced" ]]; then
      fenced=$((ended - fenced))
      ((fenced <= 2000)) || fail "${name}: the connections through the gate ended ${fenced} ms after the fence was written, beyond 2000 ms."
    fi
    echo "$took ${fenced:--}"
    return 0
  fi
  echo "$took"
}
# t_close <script>: as root, on T's state directory ($1) and a place to keep what it moves ($2). Prints
# the moment just before the script ran, read by the same shell from the system clock the holder's
# node reads, so the bound is counted from no later than the closing. Read after the harness's
# container ended, it came after a gate quick enough to end the connections first (-5 ms).
t_close() {
  hrun bash -c 'script="$1"; shift; at="${EPOCHREALTIME//[!0-9]/}"; eval "$script" || exit 1; echo "$((at / 1000))"' \
    close "$1" "$t_state" "${stage}/t-saved"
}
t_wait_open "before the closings"
took="$(t_measure "the fence written" 2000 closed t_close 'printf "fenced TEST-ONLY" >"$1/fence"')"
echo "     closed bound, the fence written: every connection ended ${took} ms after it"
hrun rm "${t_state}/fence"
t_wait_open "the fence removed"
took="$(t_measure "the clearance removed" 2000 closed t_close 'mv "$1/clear" "$2/clear"')"
echo "     closed bound, the clearance removed: every connection ended ${took} ms after it"
hrun mv "${stage}/t-saved/clear" "${t_state}/clear"
t_wait_open "the clearance put back"
took="$(t_measure "the clearance damaged" 2000 closed t_close 'cp -p "$1/clear" "$2/clear" && printf "damaged\n" >"$1/clear"')"
echo "     closed bound, the clearance damaged: every connection ended ${took} ms after it"
hrun mv -f "${stage}/t-saved/clear" "${t_state}/clear"
t_wait_open "the clearance mended"
took="$(t_measure "the state unreadable" 2000 closed t_close 'chmod 000 "$1"')"
echo "     closed bound, the state directory unreadable: every connection ended ${took} ms after it"
hrun chmod 700 "$t_state"
t_wait_open "the state readable"
took="$(t_measure "the fence's lookup failing" 2000 closed t_close 'chmod 600 "$1"')"
echo "     closed bound, the fence's lookup failing with EACCES: every connection ended ${took} ms after it"
hrun chmod 700 "$t_state"
t_wait_open "the state searchable"
pass "on the deployed gate, two held sessions and a download in progress end within 2 s of each closing (the fence written, the clearance removed or damaged, the state unreadable, the fence's lookup failing), and a new connection is refused"

# t_signal <service> <signal> [child]: a signal to the service's process, or to its node child, from
# the host's process namespace, as a crash or a hang is: `docker kill` would count as stopping the
# container by hand, which no restart policy undoes. Then the moment it was sent.
t_signal() {
  # In the installation's image, as root with only CAP_KILL: its node takes the system clock's time just
  # before the signal, the clock the holder's times come from, so a bound is never counted from a
  # moment after what it measures.
  docker run --rm --pid host --network none --user 0:0 --cap-drop ALL --cap-add KILL "${label[@]}" --entrypoint sh "$t_image" -c '
    pid="$1"
    if [ "$3" = child ]; then
      pid=""
      for status in /proc/[0-9]*/status; do
        [ "$(sed -n "s/^PPid:[[:space:]]*//p" "$status" 2>/dev/null)" = "$1" ] || continue
        candidate="${status#/proc/}"
        candidate="${candidate%/status}"
        # Node names its main thread MainThread: the command line names the program.
        [ "$(tr '"'\\000'"' '"'\\n'"' <"/proc/${candidate}/cmdline" 2>/dev/null | head -n 1)" = node ] && pid="$candidate"
      done
    fi
    [ -n "$pid" ] || exit 1
    exec node -e "const at = Date.now(); process.kill(Number(process.argv[1]), process.argv[2]); console.log(at);" "$pid" "SIG$2"' \
    signal "$(docker inspect --format '{{.State.Pid}}' "$(t_container "$1")")" "$2" "${3:-}"
}
# The guard fails: the gate ends every connection when its lease expires, 10 s after the last renewal,
# within 12 s, with no installer run, even with the installer interrupted too.
t_stop_guard() {
  local stopped
  stopped="$(t_signal tunnel-guard STOP)" || return 1
  # The installer, interrupted: killed three seconds into a run.
  hrun bash -c 'deploy/ekklesia-install install --answers "$1" >/dev/null 2>&1 & pid=$!; sleep 3; kill -KILL "$pid"; wait "$pid"; true' \
    interrupted "${stage}/answers/t-run.env" >/dev/null 2>&1
  echo "$stopped"
}
took="$(t_measure "the guard stopped" 12000 guard t_stop_guard)"
echo "     guard bound, the guard stopped and the installer killed: every connection ended ${took} ms after the lease's last renewal"
((took >= 9000)) || fail "the connections ended ${took} ms after the last renewal, before the lease could have expired: something else closed them."
t_signal tunnel-guard CONT >/dev/null
t_wait_open "the guard continued"
t_kill_guard() { docker kill "$(t_container tunnel-guard)" >/dev/null && date +%s%3N; }
took="$(t_measure "the guard killed" 12000 guard t_kill_guard)"
echo "     guard bound, the guard killed and not restarted: every connection ended ${took} ms after the lease's last renewal"
docker start "$(t_container tunnel-guard)" >/dev/null
t_wait_open "the guard started again"
pass "a guard stopped, with the installer killed too, or killed and not started again: the gate ends every connection within 12 s of the lease's last renewal, with no installer run"

# The gate's watchdog (ADR 0113 §5): its init kills a gate whose event loop stops, within its bound,
# and the container ends with its init. Docker starts it again, closed until it has evaluated the
# state and seen a renewal.
t_gate_restarts() { docker inspect --format '{{.RestartCount}}' "$(t_container tunnel-gate)"; }
gate_restarts="$(t_gate_restarts)"
took="$(t_measure "the gate stopped" 3000 restarts t_signal tunnel-gate STOP child)"
echo "     watchdog: the stopped gate was killed, and every connection ended ${took} ms after it stopped"
for _ in $(seq 1 30); do [[ "$(t_gate_restarts)" == "$((gate_restarts + 1))" ]] && break; sleep 1; done
[[ "$(t_gate_restarts)" == "$((gate_restarts + 1))" ]] || fail "T's gate was not started again after its watchdog killed it."
t_wait_open "the gate started again by Docker"
took="$(t_measure "the watchdog killed" 2000 restarts t_signal tunnel-gate KILL)"
echo "     watchdog: its init killed, the container ended, and every connection with it, ${took} ms after"
for _ in $(seq 1 30); do [[ "$(t_gate_restarts)" == "$((gate_restarts + 2))" ]] && break; sleep 1; done
[[ "$(t_gate_restarts)" == "$((gate_restarts + 2))" ]] || fail "T's gate was not started again after its init was killed."
t_wait_open "the gate started again by Docker"
pass "the gate's watchdog kills a gate whose event loop stopped within 3 s, and when the watchdog itself is killed the container ends at once; Docker starts the gate again, and it opens again only once it is evaluated open"

# Restarts, the path open: each service comes back, and the path reopens through the gate.
for service in tunnel-gate tunnel-guard routing tunnel; do
  docker restart "$(t_container "$service")" >/dev/null || fail "T's ${service} could not be restarted."
  t_wait_open "${service} restarted"
done
pass "the gate, the guard, the routing service and the connector each restarted: the path opens again through the gate"

# Guard failure and an interrupted installer together (ADR 0109 §10): tunnel-remove killed at each point
# of its local close, from before the fence is written to after the connector stopped, before the run
# reads the closed state back, with the guard killed or hung before the run and after it. Every
# connection ends within the second bound of the lease's last renewal, and within the first of the
# fence where one was written; a new one is refused. Then the guard runs again, with no installer run:
# the path stays closed wherever the fence was written, and opens again where the run was killed before
# it. Between cases the state is put back by hand, as it was before the run: the fence removed, the
# clearance and the journal restored, and the connector started again where the run stopped it.
hrun cp -p "${t_state}/clear" "${stage}/t-saved/matrix-clear"
hrun cp -p "${etc_root}/${t}/tunnel/journal" "${stage}/t-saved/matrix-journal"
# t_guard_fails <killed|hung>: the guard killed, which Docker does not undo, or stopped as a hang is.
t_guard_fails() {
  if [[ "$1" == killed ]]; then
    docker kill "$(t_container tunnel-guard)" >/dev/null
  else
    t_signal tunnel-guard STOP >/dev/null
  fi
}
t_guard_back() {
  if [[ "$1" == killed ]]; then
    docker start "$(t_container tunnel-guard)" >/dev/null
  else
    t_signal tunnel-guard CONT >/dev/null
  fi || fail "T's guard could not be started again."
}
# t_killed_run <command> <fault> <answers>: the installer command, killed at that fault point.
t_killed_run() {
  local status=0 log="${stage}/runs/t-killed-${2/:/-}.log"
  fault="$2"
  hrun bash -c 'deploy/ekklesia-install "$1" --answers "$2" --confirm "$3" >"$4" 2>&1' \
    killed "$1" "$3" "$t" "$log" || status=$?
  fault=""
  [[ "$status" == 137 ]] && hrun grep -qF "fault injected at $2" "$log"
}
# t_guard_and_run <killed|hung> <before|after> <command> <fault> <answers>: both, in that order; then the
# moment, which guard-fence does not count from.
t_guard_and_run() {
  if [[ "$2" == before ]]; then
    t_guard_fails "$1" && t_killed_run "$3" "$4" "$5"
  else
    t_killed_run "$3" "$4" "$5" && t_guard_fails "$1"
  fi || return 1
  date +%s%3N
}
# t_stays_closed <name>: the guard running again, the path stays closed: the gate refuses, and the
# connector's token is taken away and stays away.
t_stays_closed() {
  t_wait_closed "$1"
  sleep 4
  t_refuses && [[ "$(t_token_copy)" == absent ]] || fail "${1}: the path opened again once the guard ran, though the fence was written."
  hrun test -f "${t_state}/fence" || fail "${1}: the fence is gone."
}
for point in start fenced cleared closing stopped; do
  for guard in killed hung; do
    for order in before after; do
      name="the guard ${guard} ${order} tunnel-remove, killed at tunnel-close:${point}"
      took="$(t_measure "$name" 12000 guard-fence t_guard_and_run "$guard" "$order" tunnel-remove "tunnel-close:${point}" "${stage}/answers/t-run.env")"
      echo "     ${name}: every connection ended ${took% *} ms after the lease's last renewal$([[ "${took#* }" == - ]] || echo ", ${took#* } ms after the fence")"
      t_guard_back "$guard"
      if [[ "$point" == start ]]; then
        [[ "${took#* }" == - ]] || fail "${name}: a fence was written."
        t_wait_open "${name}, the guard running again"
        continue
      fi
      t_stays_closed "$name"
      if [[ "$point" == stopped ]]; then
        [[ "$(docker inspect --format '{{.State.Running}}' "$(t_container tunnel)")" == false ]] ||
          fail "${name}: T's connector runs again, with no installer run."
      fi
      hrun sh -c 'cp -p "$2/matrix-journal" "$1/journal" && cp -p "$2/matrix-clear" "$1/state/clear" && rm -f "$1/state/fence"' \
        put-back "${etc_root}/${t}/tunnel" "${stage}/t-saved"
      [[ "$point" != stopped ]] || docker start "$(t_container tunnel)" >/dev/null || fail "${name}: T's connector could not be started again."
      t_wait_open "${name}, put back"
    done
  done
done
pass "tunnel-remove killed at each point of its local close, with the guard killed or hung before it or after it: every connection ends within 12 s of the lease's last renewal and 2 s of the fence, and a new one is refused; the guard running again, the path stays closed wherever the fence was written"

# The host binding (ADR 0109 §7), changed in the test's own journal edit, as a restore or clone to
# another host leaves it: the guard closes the path, and an install run starts no connector, changes
# nothing and exits 1. No answer or variable of the installer's can change the binding.
hrun cp -p "${etc_root}/${t}/tunnel/journal" "${stage}/t-saved/journal"
hrun sh -c 'sed "s/^binding-machine=.*/binding-machine=sha256:$2/" "$1" >"$1.edit" && chmod 600 "$1.edit" && mv -f "$1.edit" "$1"' \
  bind "${etc_root}/${t}/tunnel/journal" "$(printf 'TEST-ONLY another host' | sha256sum | cut -d ' ' -f 1)"
t_wait_closed "bound to another host"
t_before="$(t_facts)"
installer t-other-host 1 install --answers "${stage}/answers/t-run.env"
expect_output "another host" "this installation's tunnel is bound to another host, or another state directory (ADR 0109 §7)"
[[ "$(t_facts)" == "$t_before" ]] || fail "the refused run changed T."
t_refuses && [[ "$(t_token_copy)" == absent ]] || fail "T's path opened on another host."
hrun mv -f "${stage}/t-saved/journal" "${etc_root}/${t}/tunnel/journal"
t_wait_open "bound to its host again"
pass "bound to another host, the guard takes the connector's token away and the gate refuses; an install run changes nothing and exits 1"

# Interrupted runs: killed after the tunnel step, and before and after the publish step, the next run
# finishes; a re-run then changes nothing.
for point in tunnel:after publish:before publish:after; do
  hrun rm -f "${state_root}/${t}/steps/${point%%:*}"
  fault="$point"
  installer "t-fault-${point/:/-}" 137 install --answers "${stage}/answers/t-run.env"
  expect_output "T, killed at ${point}" "fault injected at ${point}"
  fault=""
  installer "t-after-${point/:/-}" 0 install --answers "${stage}/answers/t-run.env"
  expect_output "T, after an interrupted run" "Local readiness: verified through the exposure gate"
done
t_before="$(t_facts)"
installer t-again 0 install --answers "${stage}/answers/t-run.env"
for step in directories image modules tls secrets audit-key compose data-services cluster-isolation provision migrations superuser-password services ingress tunnel owner publish; do
  expect_output "T, again" "${step}: done, and verified again"
done
[[ "$(t_facts)" == "$t_before" ]] || fail "a re-run of T changed its files or containers."
pass "killed after its tunnel step, or before or after its publish step, the next run finishes; a re-run then verifies every step and changes nothing"

# Replacing the token: tunnel-provision closes the path first, ending what it carries, then requires
# the publication conditions again and removes the fence last.
hrun sh -c 'grep -v "^PUBLIC_HOSTNAMES=" "$1" >"$2" && chmod 600 "$2"' names "${stage}/answers/t-token-2.env" "${stage}/answers/t-token-2-unnamed.env"
installer t-provision-unnamed 1 tunnel-provision --answers "${stage}/answers/t-token-2-unnamed.env" --confirm "$t"
expect_output "no PUBLIC_HOSTNAMES" "tunnel-provision makes the installation public again: authorize it with PUBLIC_HOSTNAMES"
installer t-provision-misnamed 1 tunnel-provision --answers "${stage}/answers/t-token-2.env" --confirm "not-${t}"
hrun cmp -s "${t_files}/token-1" "${etc_root}/${t}/tunnel/connector/token" || fail "a refused tunnel-provision changed T's token."
t_provision() {
  local started
  started="$(date +%s%3N)"
  hrun bash -c 'deploy/ekklesia-install tunnel-provision --answers "$1" --confirm "$2" >"$3" 2>&1' \
    provision "${stage}/answers/t-token-2.env" "$t" "${stage}/runs/t-provision.log" || return 1
  echo "$started"
}
took="$(t_measure "tunnel-provision" 300000 reopens t_provision)"
output="$(hrun cat "${stage}/runs/t-provision.log")"
echo "     tunnel-provision: every connection ended ${took} ms after the command began"
expect_output "tunnel-provision" "The tunnel's path is closed: the fence is written, the clearance removed, the connector stopped with no token"
expect_output "tunnel-provision" "The path is open: the guard gave the connector its token, and the installation answers through the exposure gate."
[[ "$(hrun sed -n 's/^generation=//p' "${etc_root}/${t}/tunnel/journal")" == 2 ]] || fail "tunnel-provision did not start generation 2."
hrun cmp -s "${t_files}/token-2" "${etc_root}/${t}/tunnel/connector/token" || fail "tunnel-provision did not store the new token."
hrun test -f "${t_files}/token-1" -a -f "${t_files}/token-2" || fail "tunnel-provision deleted an operator's token file."
t_stand_in
sleep 2
t_join_clients
client_output="$(t_client edge 2>&1)" || {
  tail -n 30 <<<"$client_output" >&2
  fail "the deploy smoke's edge checks failed through the stand-in after tunnel-provision."
}
pass "tunnel-provision refuses without exactly the host names or the instance's name; given both, it ends every connection the gate carries, starts a new generation with the new token, and opens again once Doctor and the owner pass"

# tunnel-remove: local, the fence kept, Cloudflare never contacted.
installer t-remove-misnamed 1 tunnel-remove --answers "${stage}/answers/t-run.env" --confirm "not-${t}"
t_wait_open "a refused tunnel-remove"
installer t-remove 0 tunnel-remove --answers "${stage}/answers/t-run.env" --confirm "$t"
expect_output "tunnel-remove" "The tunnel's path is closed"
expect_output "tunnel-remove" "Cloudflare was not changed: your tunnel and its routes remain in your Cloudflare account."
hrun test ! -e "${etc_root}/${t}/tunnel/connector/token" -a -f "${t_state}/fence" -a ! -e "${t_state}/clear" ||
  fail "tunnel-remove left T's stored token or clearance, or no fence."
[[ "$(hrun sed -n 's/^exposure=//p' "${etc_root}/${t}/tunnel/journal")" == removed ]] || fail "T's journal does not say removed."
[[ "$(docker inspect --format '{{.State.Running}}' "$(t_container tunnel)")" == false ]] || fail "T's connector still runs."
t_wait_closed "removed"
hrun test -f "${t_files}/token-1" -a -f "${t_files}/token-2" || fail "tunnel-remove deleted an operator's token file."
# Restarts, the path closed: it stays closed, watched from before each restart until more than two of
# the guard's cycles after the service runs again (restart_watched).
for service in tunnel-gate tunnel-guard routing; do
  restart_watched "T removed, and its ${service} restarted" "$t" "$t_gate" "$t_image" "$(t_container "$service")" \
    docker restart "$(t_container "$service")"
done
# Docker itself restarted, the removal complete (ADR 0109 §10), with no installer run: T's services start
# again, the connector stays stopped as tunnel-remove left it, and the path stays closed, watched from
# before the restart through more than two of the guard's cycles after it. H, beside it, is ready again.
if restart_docker "T removed, and Docker restarted" "$t" "$t_gate" "$t_image" \
  "$(t_container tunnel-gate) $(t_container tunnel-guard) $(t_container routing)"; then
  [[ "$(docker inspect --format '{{.State.Running}}' "$(t_container tunnel)")" == false ]] ||
    fail "Docker's restart started T's connector, which tunnel-remove stopped."
  instance_healthy_again "$t"
  instance_healthy_again "$h"
  for _ in $(seq 1 20); do
    [[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" != 200 ]] || break
    sleep 3
  done
  [[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "H was not ready again after Docker restarted."
  echo "     Docker restarted after the removal: T's path stayed closed, and H is ready again"
fi
installer t-removed-token 1 install --answers "${stage}/answers/t.env"
expect_output "removed, with a token file" "reconnect it with ekklesia-install tunnel-provision"
installer t-removed 0 install --answers "${stage}/answers/t-run.env"
expect_output "removed" "Its tunnel was removed here (ekklesia-install tunnel-remove): no connector runs, nothing is published,"
expect_output "removed" "publish: nothing: the tunnel is closed here"
[[ "$(docker inspect --format '{{.State.Running}}' "$(t_container tunnel)")" == false ]] && t_refuses ||
  fail "an install run after tunnel-remove started T's connector or opened its gate."
pass "tunnel-remove closes the path, deletes the stored token and keeps the fence, never touching Cloudflare or the operator's files; restarted services keep it closed, and install runs start no connector"

# Reopening: tunnel-provision, killed after its clearance, leaves the fence and the path closed; run
# again, it finishes.
fault=tunnel-provision:cleared
installer t-provision-killed 137 tunnel-provision --answers "${stage}/answers/t.env" --confirm "$t"
fault=""
hrun test -f "${t_state}/fence" || fail "the interrupted tunnel-provision removed the fence."
t_refuses || fail "the interrupted tunnel-provision opened the path."
installer t-reprovision 0 tunnel-provision --answers "${stage}/answers/t.env" --confirm "$t"
[[ "$(hrun sed -n 's/^generation=//p' "${etc_root}/${t}/tunnel/journal")" == 4 ]] ||
  fail "T's journal is not at generation 4 after two provisions begun."
t_wait_open "provisioned again"
pass "tunnel-provision interrupted after writing its clearance leaves the fence and the path closed; run again, it opens the path"

# install and tunnel-remove started together (ADR 0109 §10): one holds the instance's lock and finishes
# as it would alone; the other is refused, changing nothing. Whichever wins, T is open again after.
statuses="$(hrun bash -c '
  deploy/ekklesia-install install --answers "$1" >"$3/t-together-install.log" 2>&1 &
  install=$!
  deploy/ekklesia-install tunnel-remove --answers "$1" --confirm "$2" >"$3/t-together-remove.log" 2>&1 &
  remove=$!
  wait "$install"
  installed=$?
  wait "$remove"
  echo "${installed} $?"' together "${stage}/answers/t-run.env" "$t" "${stage}/runs")"
t_lock="another run of the installer holds instance ${t}'s lock"
case "$statuses" in
"0 1")
  hrun grep -qF "$t_lock" "${stage}/runs/t-together-remove.log" || fail "tunnel-remove, started with install, failed for another reason than the lock."
  hrun test -f "${etc_root}/${t}/tunnel/connector/token" -a ! -e "${t_state}/fence" || fail "the refused tunnel-remove changed T."
  t_ready || fail "T's path closed though tunnel-remove was refused."
  echo "     started together, install held the lock, and tunnel-remove was refused"
  ;;
"1 0")
  hrun grep -qF "$t_lock" "${stage}/runs/t-together-install.log" || fail "install, started with tunnel-remove, failed for another reason than the lock."
  hrun grep -qF "Removed: the stored token is deleted" "${stage}/runs/t-together-remove.log" || fail "tunnel-remove, started with install, did not finish."
  t_wait_closed "removed, install refused"
  installer t-provision-together 0 tunnel-provision --answers "${stage}/answers/t.env" --confirm "$t"
  t_wait_open "provisioned after tunnel-remove held the lock"
  echo "     started together, tunnel-remove held the lock, and install was refused"
  ;;
*)
  hrun tail -n 5 "${stage}/runs/t-together-install.log" "${stage}/runs/t-together-remove.log" >&2 || true
  fail "install and tunnel-remove started together exited ${statuses}, not one of them refused for the lock."
  ;;
esac
pass "install and tunnel-remove started together: one holds the instance's lock and finishes, and the other is refused, changing nothing"

# Guard failure and an interrupted tunnel-provision together (ADR 0109 §10), as for tunnel-remove above:
# killed at each of its points (the generation begun; the token and the gate's configuration stored;
# the clearance written), with the guard killed or hung before the run and after it. Its local close,
# the one above, comes first, so the fence is written at each: every connection ends within the first
# bound of it, and the guard running again, the path stays closed. Between cases the state is put back
# by hand, as it was before the run: the journal, the gate's configuration and the clearance restored,
# the fence removed, and the connector the run stopped started again. After the last, tunnel-provision
# run again finishes, and opens the path.
for file in journal gate/config state/clear; do
  hrun cp -p "${etc_root}/${t}/tunnel/${file}" "${stage}/t-saved/provision-${file##*/}"
done
cases=0
for point in generation stored cleared; do
  for guard in killed hung; do
    for order in before after; do
      cases=$((cases + 1))
      name="the guard ${guard} ${order} tunnel-provision, killed at ${point}"
      took="$(t_measure "$name" 12000 guard-fence t_guard_and_run "$guard" "$order" tunnel-provision "tunnel-provision:${point}" "${stage}/answers/t.env")"
      [[ "${took#* }" != - ]] || fail "${name}: no fence was written."
      echo "     ${name}: every connection ended ${took% *} ms after the lease's last renewal, ${took#* } ms after the fence"
      t_guard_back "$guard"
      t_stays_closed "$name"
      ((cases < 12)) || break 3
      hrun sh -c 'cp -p "$2/provision-journal" "$1/journal" && cp -p "$2/provision-config" "$1/gate/config" &&
        cp -p "$2/provision-clear" "$1/state/clear" && cmp -s "$3" "$1/connector/token" && rm -f "$1/state/fence"' \
        put-back "${etc_root}/${t}/tunnel" "${stage}/t-saved" "${t_files}/token-1" || fail "${name}: T's state could not be put back, or its token changed."
      docker start "$(t_container tunnel)" >/dev/null || fail "${name}: T's connector could not be started again."
      t_wait_open "${name}, put back"
    done
  done
done
installer t-provision-after-faults 0 tunnel-provision --answers "${stage}/answers/t.env" --confirm "$t"
expect_output "tunnel-provision, after the interrupted ones" "Reprovisioned: generation"
t_wait_open "provisioned after the interrupted runs"
pass "tunnel-provision killed at each of its points, with the guard killed or hung before it or after it: every connection ends within 2 s of the fence and 12 s of the lease's last renewal, and a new one is refused; the guard running again, the path stays closed; run again, tunnel-provision opens it"

# An installation from before part 2b (H, PROXY=other): it never recorded the steps tunnel and
# publish. The next run takes them, changing nothing, and recreates no container.
h_containers="$(instance_state "$h" "$short_state_root" | grep '^/')"
hrun rm -f "${short_state_root}/${h}/steps/tunnel" "${short_state_root}/${h}/steps/publish"
installer h-before-the-tunnel 0 install --answers "${stage}/answers/h.env"
expect_output "H, before part 2b" "tunnel: no tunnel (PROXY=other): nothing to do"
expect_output "H, before part 2b" "publish: nothing to publish (PROXY=other)"
expect_verified_again "H, before part 2b" "tunnel doctor publish"
[[ "$(instance_state "$h" "$short_state_root" | grep '^/')" == "$h_containers" ]] || fail "the tunnel and publish steps recreated or restarted a container of H."
pass "an installation from before part 2b takes the steps tunnel and publish as no-ops, recreating no container"

# Discard: U, a second tunnel installation, its owner pending: its path is closed first, then it goes
# with everything of its own; Cloudflare is not contacted, and T and H are as they were.
t_answers "$u" "TUNNEL_TOKEN_FILE=${t_files}/token-2"$'\n' | put "${stage}/answers/u.env"
installer u-install 3 install --answers "${stage}/answers/u.env"
installer u-discard 0 discard --answers "${stage}/answers/u.env" --confirm "$u"
expect_output "U's discard" "Cloudflare was not changed"
nothing_left_of "$u" || fail "U's discard left something behind."
hrun test -f "${t_files}/token-2" || fail "U's discard deleted the operator's token file."
t_ready || fail "discarding U disturbed T."
[[ "$(socket_get "$h" "1000:${h_group}" /api/v1/health/ready)" == 200 ]] || fail "discarding U disturbed H."
docker rm --force "${project}-t-connector" >/dev/null
pass "a tunnel installation's discard closes its path first and leaves nothing of it, never touching Cloudflare or the operator's token file; the other installations are as they were"

fi # tunnel
if runs_part managed; then

# --- Networking: a tunnel the installer makes (PROXY=tunnel, TUNNEL=managed) -----------------------

step "A tunnel the installer makes (ADR 0109): provisioned, published, removed and reprovisioned, through a disposable Cloudflare API"
# Nothing real: no Cloudflare account, token or DNS. The installer's API client talks to a fake of
# Cloudflare's API (scripts/lib/cloudflare-fake-server.mjs), TEST-ONLY, in a container of its own on
# Docker's default bridge, where the client's container is too. The installer runs from a copy of the
# staged commit in which deploy/scripts/cloudflare-endpoint.mjs, alone, names that fake and its
# TEST-ONLY CA, committed there because the installer refuses a checkout with uncommitted changes
# (ADR 0109 §10). The connector token the fake gives is random bytes, not a connector token's JSON:
# the pinned cloudflared refuses it at once and never leaves this host, and Docker starts it again,
# harmlessly, as for T.
n_files="${stage}/managed"
hrun install -d -m 700 "$n_files" "${n_files}/tls"
n_admin="TEST-ONLY-cloudflare-administrative-token-$(openssl rand -hex 8)"
printf '%s\n' "$n_admin" | put "${n_files}/admin"
cf_account=0123456789abcdef0123456789abcdef
cf_zone=00112233445566778899aabbccddeeff
cf_other_account=fedcba9876543210fedcba9876543210
cf_other_zone=ffeeddccbbaa99887766554433221100
node_image="$(sed -n 's/^FROM \(node:[^ ]*\) AS base$/\1/p' deploy/Dockerfile)"
[[ "$node_image" == node:*@sha256:* ]] || fail "deploy/Dockerfile's pinned Node image was not found."
docker run --detach --name "${project}-cloudflare" --network bridge --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 0:0 "${label[@]}" \
  -v "${stage}/src/scripts/lib:/fake:ro" -v "${n_files}:/files:ro" --entrypoint node "$node_image" \
  /fake/cloudflare-fake-server.mjs serve --tls /files/tls --token-file /files/admin \
  --accounts "[{\"id\":\"${cf_account}\",\"zones\":[{\"id\":\"${cf_zone}\",\"name\":\"installer.test\"}]},{\"id\":\"${cf_other_account}\",\"zones\":[{\"id\":\"${cf_other_zone}\",\"name\":\"installer.test\"}]}]" \
  >/dev/null || fail "the Cloudflare fake could not be started."
cf_address="$(docker inspect --format '{{.NetworkSettings.Networks.bridge.IPAddress}}' "${project}-cloudflare")"
[[ "$cf_address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the Cloudflare fake has no address on the default bridge."
# Its TEST-ONLY CA and certificate, for its address: the key first, the certificate last, each renamed
# into place, since the fake starts serving once both are there.
hrun sh -c 'cd "$1" && umask 077 &&
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj "/CN=TEST-ONLY Cloudflare fake CA" \
    -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign -keyout ca.key -out ca.crt 2>/dev/null &&
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=TEST-ONLY Cloudflare fake" \
    -keyout server.key.next -out server.csr 2>/dev/null &&
  printf "subjectAltName=IP:%s\n" "$2" >server.ext &&
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile server.ext -out server.crt.next 2>/dev/null &&
  mv server.key.next server.key && mv server.crt.next server.crt' tls "${n_files}/tls" "$cf_address" ||
  fail "the Cloudflare fake's TEST-ONLY certificate could not be made."
for _ in $(seq 1 30); do
  [[ "$(docker logs "${project}-cloudflare" 2>&1)" == *"cloudflare fake: serving"* ]] && break
  sleep 1
done
[[ "$(docker logs "${project}-cloudflare" 2>&1)" == *"cloudflare fake: serving"* ]] || {
  docker logs --tail 20 "${project}-cloudflare" >&2
  fail "the Cloudflare fake did not start serving."
}
# cf <command> [JSON]: one control request to the fake, from inside its container. cf_get <jq filter>:
# a fact of its state.
cf() { docker exec "${project}-cloudflare" node /fake/cloudflare-fake-server.mjs control "$@"; }
cf_get() { cf state | hrun jq -r "$1"; }

# The commit under test, with the endpoint module alone replaced, committed in a copy of its own.
hrun cp -a "${stage}/src" "${stage}/managed-src"
{
  echo "// TEST-ONLY: the installer suite's disposable Cloudflare API (scripts/test-installer.sh, part managed)."
  echo "export const ORIGIN = \"https://${cf_address}:8443\";"
  echo 'export const API_PATH = "/client/v4";'
  echo "export const TRUST = Object.freeze([$(hrun jq -Rs . "${n_files}/tls/ca.crt")]);"
} | hrun sh -c 'cat >"$1"' endpoint "${stage}/managed-src/deploy/scripts/cloudflare-endpoint.mjs"
hrun git -c safe.directory="${stage}/managed-src" -C "${stage}/managed-src" -c user.name="Installer test" \
  -c user.email=test@installer.test commit --quiet -am "TEST-ONLY: the Cloudflare fake's endpoint" ||
  fail "the fake's endpoint could not be committed in the copy."
harness_checkout="${stage}/managed-src"

n_answers() { # n_answers <zone> [extra lines]
  answers_for "$n" "PROXY=tunnel"$'\n'"TUNNEL=managed"$'\n'"PRIVATE=no"$'\n'"PUBLIC_HOSTNAMES=${n}.installer.test storage.${n}.installer.test"$'\n'"CLOUDFLARE_ACCOUNT_ID=${cf_account}"$'\n'"CLOUDFLARE_ZONE_ID=$1"$'\n'"${2:-}"
}
n_answers "$cf_zone" "CLOUDFLARE_API_TOKEN_FILE=${n_files}/admin"$'\n' | put "${stage}/answers/n.env"
n_answers "$cf_zone" | put "${stage}/answers/n-run.env"
n_answers "$cf_other_zone" | put "${stage}/answers/n-other-zone-run.env"
n_answers "$cf_other_zone" "CLOUDFLARE_API_TOKEN_FILE=${n_files}/admin"$'\n' | put "${stage}/answers/n-other-zone.env"

# Refused before anything is made: a connector token file, which only TUNNEL=existing takes, and an
# administrative token file of another mode or behind a link, checked through its descriptor on this
# host's kernel, never printed.
n_answers "$cf_zone" "TUNNEL_TOKEN_FILE=${n_files}/admin"$'\n' | put "${stage}/answers/n-connector-token.env"
installer n-connector-token 1 install --answers "${stage}/answers/n-connector-token.env"
expect_output "a connector token file" "TUNNEL_TOKEN_FILE is only for TUNNEL=existing: a managed tunnel's connector token comes from Cloudflare's API."
printf '%s\n' "$n_admin" | put "${n_files}/loose"
hrun chmod 644 "${n_files}/loose"
hrun ln -s "${n_files}/admin" "${n_files}/link"
for refusal in "loose:its mode is 644: it must be 600 or stricter" "link:its path is a symbolic link"; do
  name="${refusal%%:*}"
  n_answers "$cf_zone" "CLOUDFLARE_API_TOKEN_FILE=${n_files}/${name}"$'\n' | put "${stage}/answers/n-${name}.env"
  installer "n-admin-${name}" 1 install --answers "${stage}/answers/n-${name}.env"
  expect_output "a ${name} administrative token file" "${refusal#*:}"
  grep -qF "$n_admin" <<<"$output" && fail "a refusal printed the administrative token."
done
hrun test ! -e "${etc_root}/${n}" || fail "a refused run made N's directory."
[[ "$(cf_get .requests)" == 0 ]] || fail "a refused run reached the Cloudflare fake."
pass "a connector token file, and an administrative token file of another mode or behind a link, are refused before anything is made, without the token, and nothing reaches Cloudflare"

# Without the administrative token: everything local, then status 4 at the tunnel step, no remote call.
installer n-no-token 4 install --answers "${stage}/answers/n-other-zone-run.env"
expect_output "N, no token" "tunnel is not provisioned at Cloudflare yet, or its provisioning was interrupted, which needs Cloudflare's administrative token."
expect_output "N, no token" "Nothing was changed at Cloudflare; a later run resumes from here."
[[ "$(cf_get .requests)" == 0 ]] || fail "N's run without the administrative token reached the Cloudflare fake."
n_ledger="${etc_root}/${n}/tunnel/cloudflare/ledger"
n_journal="${etc_root}/${n}/tunnel/journal"
hrun test ! -e "$n_ledger" -a ! -e "$n_journal" || fail "N's run without the token made a ledger or a journal."
n_image="$(image_of "$n")"
pass "without the administrative token, N is installed up to its tunnel step and exits 4, saying the token is needed, with no remote call"

# A zone of another account: the client stops at its read-only zone check, before any change.
installer n-other-zone 1 install --answers "${stage}/answers/n-other-zone.env"
expect_output "another account's zone" "stopped (zone): the zone CLOUDFLARE_ZONE_ID names belongs to another account than CLOUDFLARE_ACCOUNT_ID."
expect_output "another account's zone" "the tunnel's provisioning stopped at Cloudflare (see above). Nothing more was changed there"
grep -qF "$n_admin" <<<"$output" && fail "the client's refusal printed the administrative token."
[[ "$(cf_get .changes)" == 0 ]] || fail "the zone check of another account's zone changed something at the Cloudflare fake."
hrun test ! -e "$n_ledger" || fail "the refused zone left a ledger."
pass "a zone of another account is refused by the client's zone check, changing nothing at Cloudflare and leaving no ledger; with no ledger yet, the zone answer can still be corrected"

# Interrupted: the client killed once Cloudflare had made the tunnel but before its id was recorded,
# then before its ingress write; then the installer killed after the client finished, before storing
# the connector token. Each next run resumes: one tunnel in all, never a second.
fault=cloudflare:tunnel:answered
installer n-killed-created 1 install --answers "${stage}/answers/n.env"
fault=""
expect_output "N, client killed" "the tunnel's provisioning: the API client did not finish (status 137). What it began is in the tunnel's ledger"
[[ "$(cf_get '.tunnels | length')" == 1 ]] || fail "the killed client left $(cf_get '.tunnels | length') tunnels."
hrun test -f "$n_ledger" -a ! -e "$n_journal" || fail "the killed client left no ledger, or a journal."
fault=cloudflare:ingress:intended
installer n-killed-ingress 1 install --answers "${stage}/answers/n.env"
fault=""
expect_output "N, client killed before its ingress" "the API client did not finish (status 137)"
[[ "$(cf_get '.tunnels | length')" == 1 ]] || fail "the resumed client made another tunnel."
[[ "$(cf_get '.tunnels[0].config')" == null ]] || fail "the client killed before its ingress write wrote it."
fault=tunnel:provisioned
installer n-killed-provisioned 137 install --answers "${stage}/answers/n.env"
fault=""
hrun test ! -e "$n_journal" -a ! -e "${etc_root}/${n}/tunnel/connector/token" ||
  fail "the installer killed before storing the connector token left a journal or a stored token."
requests="$(cf_get .requests)"
installer n-interrupted-no-token 4 install --answers "${stage}/answers/n-run.env"
expect_output "N, interrupted, no token" "tunnel is not provisioned at Cloudflare yet, or its provisioning was interrupted"
[[ "$(cf_get .requests)" == "$requests" ]] || fail "a run without the token reached the Cloudflare fake."
pass "killed after Cloudflare made the tunnel, before its ingress write, or after the client finished, each next run resumes, making no second tunnel; without the token an interrupted provisioning exits 4"

# With the token: provisioned, its routes closed, the connector's token stored, and the path open
# through the gate, while nothing is public. The owner is pending: status 3.
installer n-install 3 install --answers "${stage}/answers/n.env"
expect_output "N" "tunnel: your tunnel at Cloudflare, its routes closed until publish, its connector's token, its journal and the exposure gate"
expect_output "N" "zone installer.test: the account's, and every host name is in it"
expect_output "N" "ingress: closed, the catch-all rule alone"
expect_output "N" "The connector token from Cloudflare is stored, root's and readable by root alone"
expect_output "N" "Nothing is public: the tunnel's routes at Cloudflare hold the catch-all rule alone until publish."
expect_output "N" "Local readiness: verified through the exposure gate, where the tunnel's connector reaches the installation."
expect_output "N" "Public DNS and TLS: not checked: nothing is published yet."
expect_output "N" "publish: not yet: nothing is published before the initial owner exists"
n_tunnel="$(cf_get '.tunnels[0].id')"
n_tunnel_name="$(cf_get '.tunnels[0].name')"
[[ "$(cf_get '.tunnels | length')" == 1 && "$n_tunnel_name" =~ ^ekklesia-[0-9a-f-]{36}-[0-9a-f]{32}$ ]] ||
  fail "N's tunnel at the fake is not one, named for its installation: ${n_tunnel_name}."
[[ "$(cf_get '.tunnels[0].config | tojson')" == '{"ingress":[{"service":"http_status:404"}]}' ]] ||
  fail "N's routes at the fake are not the catch-all rule alone."
[[ "$(cf tunnel "{\"id\":\"${n_tunnel}\"}" | hrun jq -r .token)" == "$(hrun cat "${etc_root}/${n}/tunnel/connector/token")" ]] ||
  fail "N's stored connector token is not the one the fake gives."
[[ "$(hrun stat -c '%u:%g %a' "${etc_root}/${n}/tunnel/connector/token" "$n_ledger" "${etc_root}/${n}/tunnel/cloudflare")" == $'0:0 400\n0:0 600\n0:0 700' ]] ||
  fail "N's stored token, ledger or Cloudflare directory is not root's alone."
[[ -z "$(hrun ls -A "${etc_root}/${n}/tunnel/cloudflare/staging")" ]] || fail "N's staged connector token was left behind."
[[ "$(hrun sed -n 's/^kind=//p' "$n_journal")" == managed ]] || fail "N's journal is not a managed tunnel's."
n_prefix="$(hrun sed -n 's/^tunnel-subnet=\(.*\)\.0\/24$/\1/p' "${etc_root}/${n}/network")"
n_container() { printf 'ekklesia-%s-%s-1' "$n" "$1"; }
# n_ready: the Dashboard and the API's readiness through N's gate, as its connector reaches them.
n_ready() {
  docker run --rm --network "ekklesia-${n}_tunnel" --read-only --cap-drop ALL "${label[@]}" \
    -v "${stage}/src/deploy/scripts/ingress-check.mjs:/check/ingress-check.mjs:ro" \
    -v "${etc_root}/${n}/tls/ca.crt:/check/ca.crt:ro" \
    -e "CHECK_API_ORIGIN=https://${n}.installer.test" -e "CHECK_DASHBOARD_ORIGIN=https://${n}.installer.test" \
    -e "CHECK_ADDRESS=${n_prefix}.126" -e CHECK_PORT=8443 -e CHECK_CA_FILE=/check/ca.crt \
    --entrypoint node "$n_image" /check/ingress-check.mjs >/dev/null 2>&1
}
n_ready || fail "N is not ready through its exposure gate."
hrun test -f "${etc_root}/${n}/tunnel/state/clear" || fail "N has no clearance."
# N's facts, for a re-run's comparison. Its connector, given a token it refuses, exits and is started
# again by Docker all along: that container is compared by its identity alone.
n_facts() { instance_state "$n" | sed "s#^\(/ekklesia-${n}-tunnel-1 [^ ]*\) .*#\1#"; }
pass "with the token, N's tunnel is made once, its routes the catch-all rule alone, its connector token stored root's and 400; the path is open through the gate, nothing is public, and the owner is pending (status 3)"

# Again with the token: read back at Cloudflare, nothing changed there or here. Without it: no remote
# call at all, the step verified locally.
changes="$(cf_get .changes)"
requests="$(cf_get .requests)"
n_before="$(n_facts)"
installer n-again-token 3 install --answers "${stage}/answers/n.env"
expect_output "N, again with the token" "The path is open, as an earlier run opened it"
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a re-run with the token changed something at the Cloudflare fake."
(($(cf_get .requests) > requests)) || fail "a re-run with the token did not read N's tunnel back."
[[ "$(n_facts)" == "$n_before" ]] || fail "a re-run with the token changed N's files or containers."
requests="$(cf_get .requests)"
installer n-again 3 install --answers "${stage}/answers/n-run.env"
expect_output "N, again" "tunnel: done, and verified again"
[[ "$(cf_get .requests)" == "$requests" ]] || fail "a re-run without the token reached the Cloudflare fake."
[[ "$(n_facts)" == "$n_before" ]] || fail "a re-run without the token changed N's files or containers."
pass "a re-run with the token reads the tunnel back and changes nothing there or here; without it, no remote call is made and nothing changes"

# Drift: the tunnel renamed outside the installation stops the next run with the token, which repairs
# nothing; put back, the run goes on.
cf change-tunnel "{\"id\":\"${n_tunnel}\",\"changes\":{\"name\":\"renamed-in-the-dashboard\"}}" >/dev/null
changes="$(cf_get .changes)"
installer n-drift 1 install --answers "${stage}/answers/n.env"
expect_output "N, drift" "drift, which is never repaired or replaced"
[[ "$(cf_get .changes)" == "$changes" && "$(cf_get '.tunnels | length')" == 1 ]] || fail "the run that found drift changed something at the Cloudflare fake."
n_ready || fail "the run that found drift closed N's path."
cf change-tunnel "{\"id\":\"${n_tunnel}\",\"changes\":{\"name\":\"${n_tunnel_name}\"}}" >/dev/null
installer n-drift-gone 3 install --answers "${stage}/answers/n.env"
pass "a tunnel renamed outside the installation is drift: the run with the token stops, changing nothing at Cloudflare and closing nothing here; put back, the next run goes on"

# Discard never changes anything at Cloudflare, and never forgets it (ADR 0109 §8): refused while the
# ledger records the tunnel, listing it and naming tunnel-remove; with LEAVE_CLOUDFLARE_RESOURCES naming
# the tunnel, its cleanup record is written, root's, outside the instance's directories, before anything
# is removed. N has no owner yet, so the discard would go on: it is killed just after the record.
changes="$(cf_get .changes)"
installer n-discard 1 discard --answers "${stage}/answers/n-run.env" --confirm "$n"
expect_output "N, discard" "      generation 1: tunnel ${n_tunnel} ${n_tunnel_name} (primary, confirmed)"
expect_output "N, discard" "remove it first with ekklesia-install tunnel-remove"
n_answers "$cf_zone" "LEAVE_CLOUDFLARE_RESOURCES=${n}"$'\n' | put "${stage}/answers/n-leave-another.env"
installer n-discard-another-name 1 discard --answers "${stage}/answers/n-leave-another.env" --confirm "$n"
expect_output "N, discard, another name" "LEAVE_CLOUDFLARE_RESOURCES must be the tunnel's name, ${n_tunnel_name}."
n_answers "$cf_zone" "LEAVE_CLOUDFLARE_RESOURCES=${n_tunnel_name}"$'\n' | put "${stage}/answers/n-leave.env"
installer n-install-leave 1 install --answers "${stage}/answers/n-leave.env"
expect_output "N, install with LEAVE_CLOUDFLARE_RESOURCES" "LEAVE_CLOUDFLARE_RESOURCES is only for discard."
fault=discard:recorded
installer n-discard-recorded 137 discard --answers "${stage}/answers/n-leave.env" --confirm "$n"
fault=""
expect_output "N, discard, the tunnel left" "is recorded in ${etc_root}/.cloudflare-cleanup/${n}-"
n_cleanup="${etc_root}/.cloudflare-cleanup/${n}-$(hrun sed -n 's/^installation=//p' "$n_journal")"
[[ "$(hrun stat -c '%u:%g %a' "${etc_root}/.cloudflare-cleanup" "$n_cleanup")" == $'0:0 700\n0:0 600' ]] ||
  fail "N's cleanup record, or its directory, is not root's alone."
for line in "account ${cf_account}" "zone ${cf_zone}" "generation 1: tunnel ${n_tunnel} ${n_tunnel_name} (primary, confirmed)"; do
  hrun grep -qxF "$line" "$n_cleanup" || fail "N's cleanup record lacks: ${line}."
done
hrun grep -qF "$n_admin" "$n_cleanup" && fail "N's cleanup record holds the administrative token."
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a discard changed something at the Cloudflare fake."
n_ready || fail "a refused or interrupted discard closed N's path."
hrun rm -r "${etc_root}/.cloudflare-cleanup"
pass "discard is refused while the ledger records the tunnel, listing it and naming tunnel-remove; LEAVE_CLOUDFLARE_RESOURCES must name the tunnel, and is for discard alone; with it, the cleanup record (account, zone, the tunnel by id and name) is written root's, 600, outside the instance, before anything is removed; Cloudflare is never changed"

# The administrative token is in no output, record, answers, state, log, argument or environment; the
# connector token only in its stored file.
leaks="$(hrun sh -c 'grep -rlF "$4" "$1" "$2" "$3" 2>/dev/null || true' \
  leaks "${stage}/runs" "${etc_root}/${n}" "${state_root}/${n}" "$n_admin")"
[[ -z "$leaks" ]] || fail "the administrative token appears in ${leaks//$'\n'/, }."
n_token="$(hrun cat "${etc_root}/${n}/tunnel/connector/token")"
leaks="$(hrun sh -c 'grep -rlF "$4" "$1" "$2" "$3" 2>/dev/null | grep -v "^$2/tunnel/connector/token\$" || true' \
  leaks "${stage}/runs" "${etc_root}/${n}" "${state_root}/${n}" "$n_token")"
[[ -z "$leaks" ]] || fail "N's connector token appears in ${leaks//$'\n'/, }."
hrun grep -q '^CLOUDFLARE_API_TOKEN_FILE=' "${etc_root}/${n}/answers" && fail "N's saved answers keep the administrative token's file."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${n}"); do
  facts="$(docker inspect --format '{{json .Config.Env}} {{json .Config.Cmd}} {{json .Args}}' "$id")"
  [[ "$facts" != *"$n_admin"* && "$facts" != *"$n_token"* ]] || fail "a token is in a container's environment or arguments."
  logs="$(docker logs "$id" 2>&1)"
  [[ "$logs" != *"$n_admin"* && "$logs" != *"$n_token"* ]] || fail "a token is in a container's log."
done
# The client's containers are the installer's own, outside Compose: none may remain.
! listing_has_line "project=" docker ps --all --filter "label=org.ekklesia.install.instance=${n}" \
  --format 'project={{.Label "com.docker.compose.project"}}' || fail "an API client's container was left behind."
pass "the administrative token appears in no output, record, answers, state, log, argument or environment, the connector token only in its stored file, and no API client's container is left behind"

# The owner: publish then needs the token (status 4 without it), naming the host names that remain.
n_password="$(openssl rand -hex 24)"
# N's host names, in the order the installer takes them (sorted).
mapfile -t n_hosts < <(printf '%s\n' "${n}.installer.test" "storage.${n}.installer.test" | LC_ALL=C sort)
installer_with_password n-owner 4 "$n_password" install --answers "${stage}/answers/n-run.env"
expect_output "N, its owner" "publish: your tunnel's routes and DNS records at Cloudflare, now that Doctor's required checks have passed and the initial owner exists"
expect_output "N, its owner" "published: 0 of 2 host names"
expect_output "N, its owner" "tunnel is provisioned but not published at Cloudflare: ${n_hosts[0]} ${n_hosts[1]} still to publish, which needs Cloudflare's administrative token."
# cf_records: N's zone's records at the fake, as JSON.
cf_records() { cf records "{\"zone\":\"${cf_zone}\"}"; }
[[ "$(cf_records | hrun jq length)" == 0 ]] || fail "N's records were made before publish."
pass "with its owner, N's publish waits for the administrative token (status 4), naming both host names, with nothing published"

# Publication needs the installation's connector, connected: the pinned cloudflared, given the fake's
# token, never is, so nothing is published (ADR 0109 §9).
changes="$(cf_get .changes)"
installer n-publish-unconnected 1 install --answers "${stage}/answers/n.env"
expect_output "N, its connector not connected" "the tunnel's connector is not connected to Cloudflare"
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a publication without a connected connector changed something at the Cloudflare fake."
pass "without a connected connector, nothing is published, and nothing is changed at Cloudflare"

# A stand-in connector in the connector's place (its address on N's tunnel network), answering /ready as
# cloudflared does, with a connector id of its own, which the fake lists as connected to N's tunnel.
# n_stand_in <tunnel id>: N's connector stopped, the stand-in in its place, and `n_connector` its id.
n_stand_in() {
  docker stop "$(n_container tunnel)" >/dev/null || fail "N's connector could not be stopped."
  n_connector="$(cat /proc/sys/kernel/random/uuid)"
  docker run --detach --name "${project}-n-connector" "${label[@]}" --network "ekklesia-${n}_tunnel" \
    --ip "${n_prefix}.125" --read-only --cap-drop ALL --security-opt no-new-privileges --user 65532:65532 \
    --entrypoint node "$node_image" -e '
      const id = process.argv[1];
      require("node:http").createServer((request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ status: 200, readyConnections: 2, connectorId: id }));
      }).listen(20241, "0.0.0.0");' "$n_connector" >/dev/null || fail "N's stand-in connector could not be started."
  cf connect "{\"id\":\"${1}\",\"connector\":\"${n_connector}\"}" >/dev/null
}
n_stand_in "$n_tunnel"

# Another connector at Cloudflare is an unexpected replica: nothing is published, and it is never
# disconnected by the installer.
n_replica="$(cat /proc/sys/kernel/random/uuid)"
cf connect "{\"id\":\"${n_tunnel}\",\"connector\":\"${n_replica}\"}" >/dev/null
changes="$(cf_get .changes)"
installer n-publish-replica 1 install --answers "${stage}/answers/n.env"
expect_output "N, a replica" "another connector than the installation's is connected to the tunnel (${n_replica}): an unexpected replica."
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a publication refused for a replica changed something at the Cloudflare fake."
[[ "$(cf_get '.tunnels[0].config | tojson')" == '{"ingress":[{"service":"http_status:404"}]}' ]] ||
  fail "a publication refused for a replica opened N's routes."
cf disconnect "{\"id\":\"${n_tunnel}\",\"connector\":\"${n_replica}\"}" >/dev/null
pass "an unexpected replica at Cloudflare stops publication, which changes nothing there and never disconnects it"

# A record of any type already at a host name stops publication before the routes open; it is never
# overwritten or adopted.
foreign="$(cf add-record "{\"zone\":\"${cf_zone}\",\"record\":{\"name\":\"${n_hosts[1]}\",\"type\":\"TXT\",\"content\":\"someone else's\"}}" | hrun jq -r .id)"
changes="$(cf_get .changes)"
installer n-publish-exposed 1 install --answers "${stage}/answers/n.env"
expect_output "N, a foreign record" "a TXT record already exists at ${n_hosts[1]}, which the installation did not make: it is never overwritten or adopted."
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a publication refused for a foreign record changed something at the Cloudflare fake."
[[ "$(cf_records | hrun jq -r 'map(.content) | join(",")')" == "someone else's" ]] || fail "the foreign record was changed, or another made."
cf delete-record "{\"zone\":\"${cf_zone}\",\"id\":\"${foreign}\"}" >/dev/null
pass "a foreign record at a host name stops publication before anything opens, and is left as it is"

# Killed once its first record was made: a partial publication, which a run without the token reports,
# naming the host name that remains (status 4), and the next run with the token resumes.
fault=cloudflare:record:created
installer n-publish-killed 1 install --answers "${stage}/answers/n.env"
fault=""
expect_output "N, killed" "the API client did not finish (status 137)"
[[ "$(cf_records | hrun jq length)" == 1 ]] || fail "the killed publication left $(cf_records | hrun jq length) records."
installer n-partial 4 install --answers "${stage}/answers/n-run.env"
expect_output "N, partly published" "record ${n_hosts[0]}: published"
expect_output "N, partly published" "published: 1 of 2 host names"
expect_output "N, partly published" "is provisioned but not published at Cloudflare: ${n_hosts[1]} still to publish"
# status reads the ledger, not the publish step's missing completion record: partly published, never
# "closed until publish".
installer n-partial-status 0 status --answers "${stage}/answers/n-run.env"
expect_output "N's status, partly published" "PARTLY published at Cloudflare, as the tunnel's ledger records (1 of 2 host names published, ingress: open; not re-read there); still to publish: ${n_hosts[1]}."
[[ "$output" != *"until publish"* ]] || fail "N's status after a partial publication says its routes are closed until publish."
pass "a publication killed part way is reported as published: 1 of 2 host names by a run without the token, which names the one that remains (status 4), and by status, from the ledger"

requests="$(cf_get .requests)"
installer n-publish 0 install --answers "${stage}/answers/n.env"
expect_output "N, published" "The connector is connected to Cloudflare's edge: 2 connection(s) to Cloudflare's edge ready, connector ${n_connector}."
expect_output "N, published" "connector ${n_connector}: the one connector Cloudflare lists"
expect_output "N, published" "ingress: open, as written"
expect_output "N, published" "published: 2 of 2 host names"
expect_output "N, published" "Connector: 2 connection(s) to Cloudflare's edge ready, connector ${n_connector}; Cloudflare lists it as the tunnel's one connector (read back at publish, this run)."
expect_output "N, published" "Public DNS and TLS: not verified (which is not a failure of the installation):"
expect_output "N, published" "Independent external accessibility: unverified."
installer n-published-status 0 status --answers "${stage}/answers/n-run.env"
expect_output "N's status, published" "published at Cloudflare, as the tunnel's ledger records (published: 2 of 2 host names; not re-read there)"
# Only the ledger's own record of the journal's generation says what is published: a missing ledger, or
# one whose latest generation is another, is unknown, never nothing published.
hrun cp -p "$n_ledger" "${n_ledger}.kept"
hrun rm "$n_ledger"
installer n-ledger-missing-status 0 status --answers "${stage}/answers/n-run.env"
expect_output "N's status, its ledger missing" "what is published at Cloudflare is UNKNOWN: the tunnel's ledger could not be read (stopped (ledger): the tunnel's Cloudflare ledger is missing, so what was made at Cloudflare is not known: a missing ledger is lost state, not proof that nothing was made.)"
hrun sh -c 'jq -c ".generations[-1].generation = 2" "$1" >"$2"' sh "${n_ledger}.kept" "$n_ledger"
installer n-ledger-generation-status 0 status --answers "${stage}/answers/n-run.env"
expect_output "N's status, another generation in its ledger" "what is published at Cloudflare is UNKNOWN: the tunnel's ledger could not be read (stopped (ledger): the ledger records generation 2 last, not generation 1, the journal's, so what this generation made at Cloudflare is not known.)"
[[ "$output" != *"nothing published"* ]] || fail "N's status read a ledger of another generation as nothing published."
hrun mv "${n_ledger}.kept" "$n_ledger"
pass "status reads a missing ledger, or one whose latest generation is not the journal's, as UNKNOWN, never as nothing published"
n_rules="$(cf_get '.tunnels[0].config.ingress | tojson')"
expected_rules="$(hrun jq -cn --arg a "${n_hosts[0]}" --arg b "${n_hosts[1]}" '[$a, $b | {hostname: ., service: "https://tunnel-gate:8443", originRequest: {originServerName: ., caPool: "/etc/ekklesia/ca.crt", noTLSVerify: false}}] + [{service: "http_status:404"}]')"
[[ "$n_rules" == "$expected_rules" ]] || fail "N's routes at the fake are ${n_rules}, not one rule per host name through the gate, then the catch-all."
n_install="$(hrun sed -n 's/^installation=//p' "$n_journal")"
n_records="$(cf_records | hrun jq -c --arg install "$n_install" 'sort_by(.name) | map({name, type, content, proxied, ours: (.comment | startswith("ekklesia:\($install):"))})')"
expected_records="$(hrun jq -cn --arg a "${n_hosts[0]}" --arg b "${n_hosts[1]}" --arg t "${n_tunnel}.cfargotunnel.com" '[$a, $b] | sort | map({name: ., type: "CNAME", content: $t, proxied: true, ours: true})')"
[[ "$n_records" == "$expected_records" ]] || fail "N's records at the fake are ${n_records}."
[[ "$(docker inspect --format '{{.State.Running}}' "$(n_container tunnel)")" == false ]] || fail "publication started N's real connector again."
pass "with the token and its connector connected, N is published: its routes one rule per host name to the gate over verified HTTPS, then the catch-all; one proxied CNAME per host name, the installation's; the connector untouched"

# Again with the token: everything read back, nothing changed. Without it: no remote call, exit 0, and the
# run says Cloudflare was not re-read.
changes="$(cf_get .changes)"
requests="$(cf_get .requests)"
installer n-published-token 0 install --answers "${stage}/answers/n.env"
expect_output "N, published, again with the token" "Cloudflare lists it as the tunnel's one connector (read back at publish, this run)."
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a re-run of a published tunnel with the token changed something at the Cloudflare fake."
(($(cf_get .requests) > requests)) || fail "a re-run of a published tunnel with the token did not read it back."
requests="$(cf_get .requests)"
installer n-published 0 install --answers "${stage}/answers/n-run.env"
expect_output "N, published, without the token" "publish: done, and verified again"
expect_output "N, published, without the token" "Cloudflare's list of the tunnel's connectors was not re-read: this run had no administrative token."
expect_output "N, published, without the token" "At Cloudflare: not re-read: this run had no administrative token."
[[ "$(cf_get .requests)" == "$requests" ]] || fail "a re-run of a published tunnel without the token reached the Cloudflare fake."
pass "a published tunnel's re-run with the token reads everything back and changes nothing; without it, no remote call is made, it exits 0 and says Cloudflare was not re-read"

# Drift: a record changed outside the installation stops the next run with the token, which repairs
# nothing; put back, the run goes on.
n_record="$(cf_records | hrun jq -r --arg h "${n_hosts[1]}" '.[] | select(.name == $h) | .id')"
cf change-record "{\"zone\":\"${cf_zone}\",\"id\":\"${n_record}\",\"changes\":{\"content\":\"elsewhere.example\"}}" >/dev/null
changes="$(cf_get .changes)"
installer n-record-drift 1 install --answers "${stage}/answers/n.env"
expect_output "N, a record's drift" "the DNS record ${n_record} at ${n_hosts[1]} is gone or no longer as the installation made it: drift, which is never repaired or replaced."
[[ "$(cf_get .changes)" == "$changes" ]] || fail "the run that found a record's drift changed something at the Cloudflare fake."
n_ready || fail "the run that found a record's drift closed N's path."
cf change-record "{\"zone\":\"${cf_zone}\",\"id\":\"${n_record}\",\"changes\":{\"content\":\"${n_tunnel}.cfargotunnel.com\"}}" >/dev/null
installer n-record-drift-gone 0 install --answers "${stage}/answers/n.env"
pass "a record changed outside the installation is drift: the run with the token stops, changing nothing at Cloudflare and closing nothing here; put back, the next run goes on"

# Publication's runs too: the administrative token in no output, record, answers, state or log, and no
# API client's container left behind.
leaks="$(hrun sh -c 'grep -rlF "$4" "$1" "$2" "$3" 2>/dev/null || true' \
  leaks "${stage}/runs" "${etc_root}/${n}" "${state_root}/${n}" "$n_admin")"
[[ -z "$leaks" ]] || fail "the administrative token appears in ${leaks//$'\n'/, }."
! listing_has_line "project=" docker ps --all --filter "label=org.ekklesia.install.instance=${n}" \
  --format 'project={{.Label "com.docker.compose.project"}}' || fail "an API client's container was left behind."
pass "publication's runs leave the administrative token nowhere, and no API client's or ledger reader's container behind"

# tunnel-remove (ADR 0109 §8): the administrative token, and the tunnel's name typed after the listing
# of everything it deletes. While Cloudflare lists a connector (the stand-in's, which the installer never
# disconnects), removal closes the path here, closes the routes and deletes the records there, removes
# the connector and its token here, then stops before deleting the tunnel: not complete, `closing`.
changes="$(cf_get .changes)"
installer n-remove-no-token 1 tunnel-remove --answers "${stage}/answers/n-run.env" --confirm "$n_tunnel_name"
expect_output "N, tunnel-remove without the token" "tunnel-remove needs Cloudflare's administrative token"
installer n-remove-instance-name 1 tunnel-remove --answers "${stage}/answers/n.env" --confirm "$n"
expect_output "N, tunnel-remove, the instance's name" "      tunnel name ${n_tunnel_name}"
expect_output "N, tunnel-remove, the instance's name" "      generation 1: record "
expect_output "N, tunnel-remove, the instance's name" "the name typed does not match; nothing was changed."
[[ "$(cf_get .changes)" == "$changes" ]] || fail "a refused tunnel-remove changed something at the Cloudflare fake."
n_ready || fail "a refused tunnel-remove closed N's path."
installer n-remove-connected 1 tunnel-remove --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
expect_output "N, tunnel-remove, a connector listed" "ingress of tunnel ${n_tunnel} ${n_tunnel_name}: closed, the catch-all rule alone"
expect_output "N, tunnel-remove, a connector listed" "connectors are still connected (${n_connector} on tunnel ${n_tunnel} ${n_tunnel_name})"
expect_output "N, tunnel-remove, a connector listed" "removal is not complete"
[[ "$(cf_get '.tunnels[0].config | tojson')" == '{"ingress":[{"service":"http_status:404"}]}' ]] ||
  fail "tunnel-remove did not close N's routes."
[[ "$(cf_records | hrun jq length)" == 0 ]] || fail "tunnel-remove left N's records."
[[ "$(cf_get '.tunnels[0].deleted_at')" == null && "$(cf_get '.tunnels[0].status')" == healthy ]] ||
  fail "tunnel-remove deleted N's tunnel, or disconnected its connector, while Cloudflare listed one."
[[ "$(hrun sed -n 's/^exposure=//p' "$n_journal")" == closing ]] || fail "N's unfinished removal is not closing."
hrun test -e "${etc_root}/${n}/tunnel/state/fence" -a ! -e "${etc_root}/${n}/tunnel/connector/token" ||
  fail "N's unfinished removal left no fence, or its connector's token."
! listing_has_line "/$(n_container tunnel)" docker ps --all --format '/{{.Names}}' ||
  fail "tunnel-remove left N's connector's container."
n_ready && fail "N's path is open after tunnel-remove."
pass "tunnel-remove needs the token and the tunnel's name, listed first; with a connector still listed at Cloudflare it closes the path here, the routes and records there, removes the connector here, and stops before deleting the tunnel, which disconnects nothing: closing, not complete"

# The stand-in gone, and Cloudflare listing no connector: tunnel-remove again completes. Then it confirms
# the removal without the token, and an install run, even with it, makes no remote call.
docker rm --force "${project}-n-connector" >/dev/null
cf disconnect "{\"id\":\"${n_tunnel}\",\"connector\":\"${n_connector}\"}" >/dev/null
installer n-remove 0 tunnel-remove --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
expect_output "N, tunnel-remove" "connectors: none connected"
expect_output "N, tunnel-remove" "tunnel ${n_tunnel} ${n_tunnel_name}: deleted"
expect_output "N, tunnel-remove" "removal: complete, everything the installation made at Cloudflare is confirmed removed"
expect_output "N, tunnel-remove" "Deleting a DNS record does not prove traffic has stopped"
[[ "$(cf_get '.tunnels[0].deleted_at')" != null ]] || fail "tunnel-remove did not delete N's tunnel."
[[ "$(hrun sed -n 's/^exposure=//p' "$n_journal")" == removed ]] || fail "N's completed removal is not recorded."
requests="$(cf_get .requests)"
installer n-remove-again 0 tunnel-remove --answers "${stage}/answers/n-run.env"
expect_output "N, tunnel-remove again" "Instance ${n}'s tunnel was already removed. Confirming it stays closed:"
installer n-removed 0 install --answers "${stage}/answers/n.env"
expect_output "N, removed" "Its tunnel was removed here (ekklesia-install tunnel-remove)"
expect_output "N, removed" "Cloudflare was not changed by this run: tunnel-remove removed everything the installation made there."
[[ "$(cf_get .requests)" == "$requests" ]] || fail "a run after N's removal reached the Cloudflare fake."
! listing_has_line "/$(n_container tunnel)" docker ps --format '/{{.Names}}' ||
  fail "an install run after N's removal started a connector."
pass "once Cloudflare lists no connector, tunnel-remove deletes the tunnel and completes; again, it confirms the removal without the token; an install run then, even with the token, makes no remote call and no connector"

# tunnel-provision (Joey's C2-1): every earlier generation taken down first (here, already), then a new
# generation at Cloudflare, its routes closed until publish, and the path open here; published by the
# next install run with the token, through a new stand-in.
installer n-provision 0 tunnel-provision --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
expect_output "N, tunnel-provision" "Reprovisioned: generation 2 is open here."
[[ "$(cf_get '[.tunnels[] | select(.deleted_at == null)] | length')" == 1 ]] || fail "N's reprovisioning did not leave one tunnel."
n_tunnel="$(cf_get '.tunnels[] | select(.deleted_at == null) | .id')"
[[ "$(cf tunnel "{\"id\":\"${n_tunnel}\"}" | hrun jq -c .config)" == '{"ingress":[{"service":"http_status:404"}]}' ]] ||
  fail "N's new tunnel's routes are not the catch-all rule alone."
[[ "$(cf tunnel "{\"id\":\"${n_tunnel}\"}" | hrun jq -r .token)" == "$(hrun cat "${etc_root}/${n}/tunnel/connector/token")" ]] ||
  fail "N's stored connector token is not its new tunnel's."
[[ "$(hrun sed -n 's/^generation=//p;s/^exposure=//p' "$n_journal" | paste -sd ' ' -)" == "2 cleared" ]] ||
  fail "N's journal is not generation 2, cleared."
n_ready || fail "N's path is not open after tunnel-provision."
n_stand_in "$n_tunnel"
installer n-publish-2 0 install --answers "${stage}/answers/n.env"
expect_output "N, generation 2, published" "published: 2 of 2 host names"
[[ "$(cf_records | hrun jq -r 'map(.content) | unique | join(",")')" == "${n_tunnel}.cfargotunnel.com" && "$(cf_records | hrun jq length)" == 2 ]] ||
  fail "N's records do not name its new tunnel alone."
leaks="$(hrun sh -c 'grep -rlF "$4" "$1" "$2" "$3" 2>/dev/null || true' \
  leaks "${stage}/runs" "${etc_root}/${n}" "${state_root}/${n}" "$n_admin")"
[[ -z "$leaks" ]] || fail "the administrative token appears in ${leaks//$'\n'/, }."
pass "tunnel-provision makes a new generation at Cloudflare once the earlier one is taken down, its routes closed and the path open here; the next run with the token publishes it, its records naming the new tunnel alone"

# n_refuses: N's gate refuses a connection. n_token_copy: the connector's token as its volume holds it,
# owner, mode and size, or `absent`.
n_refuses() {
  docker run --rm --network "ekklesia-${n}_tunnel" --read-only --cap-drop ALL "${label[@]}" \
    -v "${stage}/src/deploy/scripts:/check:ro" --entrypoint node "$n_image" \
    /check/tunnel-check.mjs refuses "${n_prefix}.126" 8443 >/dev/null 2>&1
}
n_token_copy() {
  docker run --rm --network none "${label[@]}" -v "ekklesia-${n}_tunnel-token:/volume:ro" --entrypoint sh "$postgres_image" \
    -c 'if [ -e /volume/token ]; then stat -c "%u %a %s" /volume/token; else echo absent; fi'
}

# A cloned host (ADR 0109 §7 and §10, ADR 0123 §5). N's state directory is copied as a copy of the
# host's disk leaves it: the same path, but another directory (another inode), the one the journal is
# not bound to. Its guard, started again as the clone's boot starts it, gives the connector no token,
# and the gate refuses. On the clone, install and tunnel-remove are refused and status says why, none of
# them reaching Cloudflare. tunnel-provision then binds it here. While Cloudflare still lists the
# original's connector (the stand-in), it closes the routes and deletes the records, never the tunnel,
# and makes no new one. Once the original is stopped, it takes the earlier generation down and makes
# generation 3, bound to the clone's directory, and the path opens. The original's directory is kept
# beside it (`.original`), where N's other services still write until Docker restarts them below.
n_tunnel_name="$(cf_get '.tunnels[] | select(.deleted_at == null) | .name')"
n_bound_state="$(hrun sed -n 's/^binding-state=//p' "$n_journal")"
hrun sh -c 'mv "$1" "$1.original" && cp -a "$1.original" "$1"' clone "${state_root}/${n}" ||
  fail "N's state directory could not be copied."
[[ "$(hrun stat -c %i "${state_root}/${n}")" != "$n_bound_state" ]] ||
  fail "the copy of N's state directory is the directory the journal is bound to."
docker restart "$(n_container tunnel-guard)" >/dev/null || fail "N's guard could not be started again on the clone."
for attempt in $(seq 1 30); do
  n_refuses && [[ "$(n_token_copy)" == absent ]] && break
  ((attempt < 30)) || fail "N's guard gave the clone's connector a token, or its gate is open."
  sleep 1
done
requests="$(cf_get .requests)"
installer n-clone-install 1 install --answers "${stage}/answers/n.env"
expect_output "N, cloned" "it was restored or cloned here. The guard gives the connector no token, no connector is started, and Cloudflare is not called. ekklesia-install tunnel-provision binds it here"
installer n-clone-remove 1 tunnel-remove --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
expect_output "N, cloned, tunnel-remove" "so removal is refused here (ADR 0109 §10)"
installer n-clone-status 0 status --answers "${stage}/answers/n-run.env"
expect_output "N's status, cloned" "managed, generation 2: bound to another host (restored or cloned here), so closed; ekklesia-install tunnel-provision binds it here"
[[ "$(cf_get .requests)" == "$requests" ]] || fail "a run on the clone reached the Cloudflare fake."
n_refuses && [[ "$(n_token_copy)" == absent ]] || fail "N's path opened on the clone."
# The original still runs: its connector, the stand-in, is the one Cloudflare lists.
installer n-clone-provision-live 1 tunnel-provision --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
expect_output "N, cloned, tunnel-provision" "it was restored or"
expect_output "N, cloned, tunnel-provision" "connectors are still connected (${n_connector} on tunnel ${n_tunnel} ${n_tunnel_name})"
expect_output "N, cloned, tunnel-provision" "the earlier generation is not taken down at Cloudflare (see above), so no new one is made."
[[ "$(cf_get '[.tunnels[] | select(.deleted_at == null) | .id] | join(" ")')" == "$n_tunnel" ]] ||
  fail "tunnel-provision on the clone deleted the original's tunnel, or made another, while its connector was listed."
[[ "$(cf_get ".tunnels[] | select(.id == \"${n_tunnel}\") | .status")" == healthy ]] ||
  fail "tunnel-provision on the clone disconnected the original's connector."
[[ "$(cf tunnel "{\"id\":\"${n_tunnel}\"}" | hrun jq -c .config)" == '{"ingress":[{"service":"http_status:404"}]}' &&
  "$(cf_records | hrun jq length)" == 0 ]] || fail "tunnel-provision on the clone left the original's routes or records."
n_refuses && [[ "$(n_token_copy)" == absent ]] || fail "N's path opened on the clone while the original's tunnel stays."
# The original stopped: its connector gone from Cloudflare's list, and from the connector's address.
docker rm --force "${project}-n-connector" >/dev/null
cf disconnect "{\"id\":\"${n_tunnel}\",\"connector\":\"${n_connector}\"}" >/dev/null
installer n-clone-provision 0 tunnel-provision --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
expect_output "N, cloned, tunnel-provision again" "Reprovisioned: generation 3 is open here."
[[ "$(cf_get '[.tunnels[] | select(.deleted_at == null)] | length')" == 1 &&
  "$(cf_get '.tunnels[] | select(.deleted_at == null) | .id')" != "$n_tunnel" ]] ||
  fail "tunnel-provision on the clone did not replace the original's tunnel with one new tunnel."
n_tunnel="$(cf_get '.tunnels[] | select(.deleted_at == null) | .id')"
n_tunnel_name="$(cf_get '.tunnels[] | select(.deleted_at == null) | .name')"
[[ "$(cf tunnel "{\"id\":\"${n_tunnel}\"}" | hrun jq -r .token)" == "$(hrun cat "${etc_root}/${n}/tunnel/connector/token")" ]] ||
  fail "the clone's stored connector token is not its new tunnel's."
[[ "$(hrun sed -n 's/^generation=//p;s/^exposure=//p;s/^binding-state=//p' "$n_journal" | paste -sd ' ' -)" == "3 $(hrun stat -c %i "${state_root}/${n}") cleared" ]] ||
  fail "N's journal is not generation 3, cleared, bound to the clone's state directory."
n_ready || fail "N's path is not open on the clone after tunnel-provision."
pass "a cloned host: no token and the gate refuses; install and tunnel-remove refused and no call to Cloudflare; tunnel-provision deletes no tunnel while the original's connector is listed, then binds the clone with generation 3 once it is gone"

# The fence holds across restarts (ADR 0109 §10): tunnel-remove killed at each point of its local close,
# before it contacts Cloudflare, then the gate, the routing service, the guard and the connector
# restarted one at a time, and then Docker itself, with no installer run. At each, the connector gets
# no token and the gate refuses. Before the fence is written nothing is closed, so the points are those
# after it. N's own connector runs, as Docker restarts it all along with the fake's token, which
# cloudflared refuses (above). Put back by hand between points: the fence removed, the clearance and the
# journal restored. Docker's restart also ends the Cloudflare fake, which nothing after this needs.
n_state="${etc_root}/${n}/tunnel/state"
# n_closed <what>: the gate refuses and the connector's token volume is empty, now and 3 s later, longer
# than the guard's cycle, with the fence in place. Only to establish the closed state the killed run
# left (its closing timed by the tunnel part's measurements); every restart after it is watched by
# restart_watched, where one observation of an open path fails.
n_closed() {
  local attempt
  for attempt in $(seq 1 30); do
    n_refuses && [[ "$(n_token_copy)" == absent ]] && break
    ((attempt < 30)) || fail "N's path is open, or its connector has a token, after ${1}."
    sleep 1
  done
  sleep 3
  n_refuses && [[ "$(n_token_copy)" == absent ]] || fail "N's path opened again after ${1}."
  hrun test -f "${n_state}/fence" || fail "N's fence is gone after ${1}."
}
n_wait_open() {
  for _ in $(seq 1 90); do
    n_ready && return 0
    sleep 1
  done
  fail "N's path did not open again through its gate within 90 s (${1})."
}
hrun cp -p "${n_state}/clear" "${stage}/n-saved-clear"
hrun cp -p "$n_journal" "${stage}/n-saved-journal"
docker_restarts=0
for point in fenced cleared closing stopped; do
  fault="tunnel-close:${point}"
  installer "n-remove-killed-${point}" 137 tunnel-remove --answers "${stage}/answers/n.env" --confirm "$n_tunnel_name"
  fault=""
  expect_output "N, tunnel-remove killed at ${point}" "fault injected at tunnel-close:${point}"
  n_closed "tunnel-remove killed at ${point}"
  # Each restart watched from before it until more than two of the guard's cycles after the service
  # runs again (restart_watched): one observation of an open path fails, whatever follows. The
  # connector, which Docker starts over and over without a token, is not waited for.
  for service in tunnel-gate routing tunnel-guard tunnel; do
    containers="$(n_container "$service")"
    [[ "$service" != tunnel ]] || containers=""
    restart_watched "tunnel-remove killed at ${point}, and N's ${service} restarted" "$n" "${n_prefix}.126" "$n_image" \
      "$containers" docker restart "$(n_container "$service")"
    hrun test -f "${n_state}/fence" || fail "N's fence is gone after its ${service} restarted."
  done
  if restart_docker "tunnel-remove killed at ${point}, and Docker restarted" "$n" "${n_prefix}.126" "$n_image" \
    "$(n_container tunnel-gate) $(n_container routing) $(n_container tunnel-guard)"; then
    docker_restarts=$((docker_restarts + 1))
    hrun test -f "${n_state}/fence" || fail "N's fence is gone after Docker restarted."
  fi
  hrun sh -c 'cp -p "$2" "$1/journal" && cp -p "$3" "$1/state/clear" && rm -f "$1/state/fence"' \
    put-back "${etc_root}/${n}/tunnel" "${stage}/n-saved-journal" "${stage}/n-saved-clear"
  instance_healthy_again "$n"
  n_wait_open "put back after tunnel-remove killed at ${point}"
done
echo "     Docker restarted ${docker_restarts} times"
pass "tunnel-remove killed at each point after the fence, then the gate, the routing service, the guard and the connector each restarted, and Docker restarted: the connector gets no token and the gate refuses, with no installer run"

# The host binding (ADR 0109 §10): bound to another host in the test's own journal edit, as a restore
# or clone leaves it, the guard gives the connector no token, also once Docker has restarted.
hrun sh -c 'sed "s/^binding-machine=.*/binding-machine=sha256:$2/" "$1" >"$1.edit" && chmod 600 "$1.edit" && mv -f "$1.edit" "$1"' \
  bind "$n_journal" "$(printf 'TEST-ONLY another host' | sha256sum | cut -d ' ' -f 1)"
for _ in $(seq 1 30); do
  n_refuses && [[ "$(n_token_copy)" == absent ]] && break
  sleep 1
done
n_refuses && [[ "$(n_token_copy)" == absent ]] || fail "N's guard gave its connector a token while bound to another host."
restart_docker "bound to another host, and Docker restarted" "$n" "${n_prefix}.126" "$n_image" \
  "$(n_container tunnel-gate) $(n_container routing) $(n_container tunnel-guard)" || :
hrun cp -p "${stage}/n-saved-journal" "$n_journal"
instance_healthy_again "$n"
n_wait_open "bound to its host again"
pass "bound to another host, the guard gives the connector no token and the gate refuses, also after Docker restarted; bound to its own again, the path opens"
docker rm --force "${project}-cloudflare" >/dev/null
harness_checkout="${stage}/src"

fi # managed
if runs_part remote; then

# --- Networking: a proxy on another machine (PROXY=other with PROXY_LISTEN; ADR 0104 §13, ADR 0114) --

step "A proxy on another machine (ADR 0114): closed until the attended check, then only for PROXY_CLIENTS with a pinned certificate"
# Its own part: after the builder part's sections it would not fit that part's time. When the builder
# part has not run first, H is made here as that part makes it, with its initial owner, and nothing else
# of that part is needed.
if ! runs_part builder; then
  make_h_alone
fi
# H, a PROXY=other installation from before part 2c, gains the listener. Nothing here leaves this host,
# and no firewall is changed. CI has no second machine, so the remote proxies are stand-ins: containers
# on H's own remote network, each holding a TEST-ONLY documentation address (192.0.2.0/24) that only
# exists inside its own network namespace. They connect to routing-remote directly on that network, and
# an on-link route to their addresses, added inside routing-remote's own network namespace, carries the
# answers back: the listener sees exactly the stand-in's address, with no Docker relay between. The
# published port itself is checked from this host, which must be refused at the handshake. The
# attended check from a real second machine (ADR 0114 §3) is the maintainer's, and is not this.
remote_port=18443
listed_source=192.0.2.10
unlisted_source=192.0.2.11
listen_ip="$(hrun ip -o -4 route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
[[ "$listen_ip" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]] ||
  fail "this host's address towards other machines (${listen_ip:-none}) is not a private IPv4 address, as H's PRIVATE=yes requires."
# An address inside H's own ingress network: Docker's, never a remote machine's.
docker_address="$(hrun sed -n 's/^ingress-subnet=\(.*\)\.0\/24$/\1/p' "${etc_root}/${h}/network").40"
remote_answers() { # remote_answers <PROXY_LISTEN> <PROXY_CLIENTS>
  other_answers "$h" "$h_group" "PROXY_LISTEN=$1"$'\n'"PROXY_CLIENTS=$2"$'\n'
}
remote_answers "${listen_ip}:${remote_port}" "$listed_source" | put "${stage}/answers/h-remote.env"
rr="ekklesia-${h}-routing-remote-1"
h_routing="${etc_root}/${h}/routing"

# remote_unchanged <before>: H's files and containers are as they were, or what differs, on stderr.
remote_unchanged() {
  local after
  after="$(instance_state "$h" "$short_state_root")"
  [[ "$after" == "$1" ]] && return 0
  diff <(printf '%s\n' "$1") <(printf '%s\n' "$after") >&2 || true
  return 1
}

# Refused before anything is made: each form ADR 0114 §2 refuses, and the IPv6 form, deferred.
h_before="$(instance_state "$h" "$short_state_root")"
for refusal in \
  "${listen_ip}:${remote_port}|127.0.0.1|PROXY_CLIENTS cannot hold a loopback address (127.0.0.1)" \
  "${listen_ip}:${remote_port}|${listen_ip}|PROXY_CLIENTS cannot hold PROXY_LISTEN's own address (${listen_ip})" \
  "${listen_ip}:${remote_port}|${docker_address}|PROXY_CLIENTS cannot hold an address in a Docker network or its gateway (${docker_address}" \
  "${listen_ip}:${remote_port}|224.0.0.251|PROXY_CLIENTS cannot hold a multicast address (224.0.0.251)" \
  "0.0.0.0:${remote_port}|${listed_source}|never 0.0.0.0" \
  "[::1]:${remote_port}|${listed_source}|PROXY_LISTEN's IPv6 form is deferred (ADR 0114)" \
  "${listen_ip}:${remote_port}|2001:db8::10|PROXY_CLIENTS' IPv6 addresses are deferred (ADR 0114)" \
  "192.0.2.99:${remote_port}|${listed_source}|PROXY_LISTEN's address, 192.0.2.99, is not one of this host's addresses"; do
  IFS='|' read -r refused_listen refused_clients message <<<"$refusal"
  remote_answers "$refused_listen" "$refused_clients" | put "${stage}/answers/h-refused.env"
  installer h-remote-refused 1 install --answers "${stage}/answers/h-refused.env"
  expect_output "PROXY_LISTEN=${refused_listen} PROXY_CLIENTS=${refused_clients}" "$message"
done
remote_unchanged "$h_before" || fail "a refused PROXY_LISTEN or PROXY_CLIENTS changed H."
pass "PROXY_CLIENTS naming loopback, PROXY_LISTEN's own address, an address in a Docker network or multicast, PROXY_LISTEN on 0.0.0.0 or on another host's address, and either in IPv6 (deferred) are refused, changing nothing"

# H gains the listener: published on exactly PROXY_LISTEN, and closed, since no attended check exists.
installer h-remote 0 install --answers "${stage}/answers/h-remote.env"
expect_output "H, remote" "for group ${h_group} alone, and the listener for proxies on other machines, published on ${listen_ip}:${remote_port} alone"
expect_output "H, remote" "remote client address: unverified; the listener stays closed"
expect_output "H, remote" "No proxy has a certificate yet"
[[ "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$rr")" == \
  "{\"${remote_port}/tcp\":[{\"HostIp\":\"${listen_ip}\",\"HostPort\":\"${remote_port}\"}]}" ]] ||
  fail "routing-remote publishes $(docker inspect --format '{{json .HostConfig.PortBindings}}' "$rr"), not ${listen_ip}:${remote_port} alone."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${h}"); do
  name="$(docker inspect --format '{{.Name}}' "$id")"
  [[ "$name" == "/${rr}" || "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id")" == '{}' ]] ||
    fail "${name} publishes a port."
  [[ "$(docker inspect --format '{{range .Mounts}}{{.Source}} {{end}}' "$id")" != *client-ca* ]] || fail "${name} mounts the client CA."
done
[[ "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}}' "$rr")" == \
  'true [ALL] [no-new-privileges:true]' ]] || fail "routing-remote is not read-only, without capabilities and new privileges."
[[ "$(hrun stat -c '%u %a' "${h_routing}/client-ca" "${h_routing}/client-ca/ca.key" | tr '\n' ' ')" == "0 700 0 600 " ]] ||
  fail "the client CA is not root's alone."
[[ "$(hrun cat "${h_routing}/gate/state")" == closed ]] || fail "H's gate record is not closed."
remote_listening() { docker exec "$rr" sh -c 'cat /proc/net/tcp; cat /proc/net/tcp6 2>/dev/null; true' | awk -v port="$(printf '%04X' "$remote_port")" '$2 ~ ":" port "$" && $4 == "0A" { found = 1 } END { exit !found }'; }
! remote_listening || fail "routing-remote listens before any attended check."
jq -e '.remoteProxy == {"verification":"unverified","listener":"closed","hold":null,"checkedAt":.remoteProxy.checkedAt,"verifiedAt":null}' \
  <<<"$(hrun cat "${short_state_root}/${h}/report/installation-report.json")" >/dev/null ||
  fail "H's installation report does not say the client address is unverified and the listener closed."
pass "an installation from before part 2c gains the listener: published on exactly PROXY_LISTEN by routing-remote alone, read-only and unprivileged, the client CA root's and in no container, and closed, reported unverified"

# Certificates: one made here, one from a request whose subject and extensions are ignored.
installer h-issue-edge1 0 proxy-client issue --answers "${stage}/answers/h-remote.env" --name edge1 --generate-key
expect_output "issue edge1" "Issued edge1's certificate"
expect_output "issue edge1" "The listener stays closed: remote client address: unverified"
edge1_serial="$(hrun awk '$1 == "edge1" && $6 == "active" { print $2 }' "${h_routing}/clients.pins")"
[[ "$edge1_serial" =~ ^[0-9a-f]+$ ]] || fail "edge1's certificate was not pinned."
hrun sh -c 'cd "$1" && openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -subj "/CN=admin" \
  -addext "basicConstraints=critical,CA:TRUE" -keyout edge2.key -out edge2.csr 2>/dev/null && chmod 600 edge2.key' csr "$stage" ||
  fail "edge2's TEST-ONLY request could not be made."
installer h-issue-edge2 0 proxy-client issue --answers "${stage}/answers/h-remote.env" --name edge2 --csr "${stage}/edge2.csr"
edge2_serial="$(hrun awk '$1 == "edge2" && $6 == "active" { print $2 }' "${h_routing}/clients.pins")"
[[ "$(hrun openssl x509 -noout -subject -ext basicConstraints,extendedKeyUsage -in "${h_routing}/clients/edge2/${edge2_serial}.crt" | tr '\n' ' ')" == \
  *"CN=edge2"*"CA:FALSE"*"TLS Web Client Authentication"* ]] || fail "edge2's certificate took its request's subject or extensions."
hrun test ! -e "${h_routing}/clients/edge2/${edge2_serial}.key" || fail "a key was kept for a certificate issued from a request."
! remote_listening || fail "issuing a certificate opened the listener before the attended check."
pass "certificates are issued for client authentication alone, under the installer's name, pinned; the listener stays closed until the attended check"

# The stand-in sources, on H's remote network: every connection they make to it carries their address.
remote_subnet="$(docker network inspect --format '{{(index .IPAM.Config 0).Subnet}}' "ekklesia-${h}_remote")"
for source in "listed:${listed_source}" "unlisted:${unlisted_source}"; do
  docker run --detach --name "${project}-source-${source%%:*}" "${label[@]}" --network "ekklesia-${h}_remote" \
    --cap-drop ALL --cap-add NET_ADMIN --entrypoint sh "$postgres_image" \
    -c "ip addr add ${source#*:}/32 dev eth0 && ip route replace ${remote_subnet} dev eth0 src ${source#*:} && exec sleep 3600" >/dev/null ||
    fail "the ${source%%:*} stand-in source could not start."
done
# remote_routes: routing-remote's address now, and the on-link routes back to the stand-ins inside its
# network namespace, which a restart makes afresh.
remote_routes() {
  rr_ip="$(docker inspect --format "{{(index .NetworkSettings.Networks \"ekklesia-${h}_remote\").IPAddress}}" "$rr")" || return 1
  docker run --rm --network "container:${rr}" --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint sh "$postgres_image" -c '
    device="$(ip -o -4 addr show | awk -v a="$1" "\$4 ~ \"^\" a \"/\" { print \$2 }")"
    [ -n "$device" ] && ip route replace "$2/32" dev "$device" && ip route replace "$3/32" dev "$device"' \
    routes "$rr_ip" "$listed_source" "$unlisted_source"
}
remote_routes || fail "the route back to the stand-ins could not be added in routing-remote's network namespace."
h_ca="${etc_root}/${h}/tls/ca.crt"
# remote_client <listed|unlisted> <certificate> <key> <remote-streams.mjs arguments...>
remote_client() {
  local source="$1" certificate="$2" key="$3"
  shift 3
  docker run --rm --network "container:${project}-source-${source}" --read-only --cap-drop ALL --user 0 "${label[@]}" \
    -v "${h_ca}:/check/ca.crt:ro" -v "${certificate}:/check/client.crt:ro" -v "${key}:/check/client.key:ro" \
    -v "${stage}/src/scripts/lib/remote-streams.mjs:/check/remote-streams.mjs:ro" \
    --entrypoint node "$(image_of "$h")" /check/remote-streams.mjs "$@"
}
# remote_handshake <listed|unlisted> <certificate> <key>: accepted or refused, by deploy/scripts/remote-check.mjs.
remote_handshake() {
  docker run --rm --network "container:${project}-source-$1" --read-only --cap-drop ALL --user 0 "${label[@]}" \
    -v "${h_ca}:/check/ca.crt:ro" -v "$2:/check/client.crt:ro" -v "$3:/check/client.key:ro" \
    -v "${stage}/src/deploy/scripts:/check/scripts:ro" -e CHECK_CA_FILE=/check/ca.crt \
    -e CHECK_CLIENT_CERT=/check/client.crt -e CHECK_CLIENT_KEY=/check/client.key \
    --entrypoint node "$(image_of "$h")" /check/scripts/remote-check.mjs handshake "$rr_ip" "$remote_port" "${h}.installer.test"
}
# From this host, through the published port: refused at the handshake, with no server certificate.
host_refused() {
  local text
  text="$(hrun sh -c 'openssl s_client -connect "$1" -servername "$2" </dev/null 2>&1' refused "${listen_ip}:${remote_port}" "${h}.installer.test")" || true
  grep -q 'no peer certificate available' <<<"$text" && ! grep -q 'BEGIN CERTIFICATE' <<<"$text"
}
edge1_crt="${h_routing}/clients/edge1/${edge1_serial}.crt"
edge1_key="${h_routing}/clients/edge1/${edge1_serial}.key"

# The attended check (verify-source), run here against the stand-ins, its operator's answers through a
# FIFO: the listener answers one route, naming the address it sees; the listed stand-in connects with
# its own certificate and the verification one, with a forged X-Forwarded-For; the unlisted one is
# refused at the handshake with the verification certificate.
hrun sh -c 'rm -f "$1" && mkfifo -m 600 "$1"' fifo "${stage}/verify-input"
verify_source() { # verify_source <name> <expected status>: in the background, its answers from the FIFO
  runs=$((runs + 1))
  run_log="${stage}/runs/$(printf '%03d' "$runs")-$1.log"
  (
    status=0
    hrun bash -c 'deploy/ekklesia-install proxy-client verify-source --answers "$1" 2>&1 <>"$2" | tee "$RUN_LOG"; exit "${PIPESTATUS[0]}"' \
      verify "${stage}/answers/h-remote.env" "${stage}/verify-input" >/dev/null </dev/null || status=$?
    # The stage is root's: this runs as the runner's user, so it says so on stderr, not in a file there.
    [[ "$status" == "$2" ]] || { echo "test-installer: verify-source exited ${status}, not $2." >&2; exit 1; }
  ) &
  verify_pid=$!
  verify_log="$run_log"
  run_log=""
}
verify_answer() { printf '%s' "$1" | hrun sh -c 'cat >"$1"' answer "${stage}/verify-input"; }
verify_wait_for() { # verify_wait_for <fixed text>
  for _ in $(seq 1 120); do
    hrun grep -qF -- "$1" "$verify_log" 2>/dev/null && return 0
    sleep 1
  done
  hrun tail -n 20 "$verify_log" >&2 || true
  fail "verify-source never said '$1'."
}
verify_finished() { # verify_finished: its output, once it ended as expected
  wait "$verify_pid" || { hrun cat "$verify_log" >&2 || true; fail "verify-source did not end as expected."; }
  output="$(hrun cat "$verify_log")"
}
verify_source h-verify-source 0
verify_wait_for "It must be refused during the handshake"
verify_serial="$(hrun awk '$1 == "verify" && $6 == "verify" { print $2 }' "${h_routing}/clients.pins")"
[[ "$verify_serial" =~ ^[0-9a-f]+$ ]] || fail "the verification certificate was not pinned for verify mode."
verify_crt="${h_routing}/clients/verify/${verify_serial}.crt"
verify_key="${h_routing}/clients/verify/${verify_serial}.key"
[[ "$(hrun cut -d ' ' -f 1 "${h_routing}/gate/state")" == verify ]] || fail "the gate record is not in verify mode."
seen="$(remote_client listed "$edge1_crt" "$edge1_key" get "$rr_ip" "$remote_port" "${h}.installer.test" 203.0.113.50)"
[[ "$seen" == "peer ${listed_source} | certificate sha256:"* ]] || fail "the verify route answered '${seen}' to the listed stand-in, not its own address."
seen="$(remote_client listed "$verify_crt" "$verify_key" get "$rr_ip" "$remote_port" "${h}.installer.test")"
[[ "$seen" == "peer ${listed_source} | certificate sha256:"* ]] || fail "the verification certificate was not accepted from the listed stand-in."
[[ "$(remote_handshake unlisted "$verify_crt" "$verify_key")" == refused ]] ||
  fail "the unlisted stand-in was not refused at the handshake with a valid verification certificate."
verify_answer $'\nyes\nyes\n'
verify_finished
expect_output "verify-source" "  ${listed_source} ${edge1_serial} edge1"
expect_output "verify-source" "  ${listed_source} ${verify_serial} verify"
expect_output "verify-source" "The listener is closed: it opens at the next install run, or with ekklesia-install proxy-client reopen."
[[ "$(hrun awk '$1 == "verify" { print $6 }' "${h_routing}/clients.pins")" == revoked ]] && hrun test ! -e "$verify_key" ||
  fail "the verification certificate was not revoked and its key deleted."
[[ "$(hrun sed -n 's/^seen=//p' "${h_routing}/source-verified")" == "$listed_source" ]] ||
  fail "the record does not hold the address the listener saw."
for field in docker-version rootless userns listen clients listen-interface host-addresses docker-networks binding; do
  [[ -n "$(hrun sed -n "s/^${field}=//p" "${h_routing}/source-verified")" ]] || fail "the record has no ${field}."
done
[[ "$(hrun cat "${h_routing}/gate/state")" == closed ]] || fail "the gate is not closed after the verification."
pass "verify-source: the listener names the listed stand-in's own address whatever X-Forwarded-For says, refuses the unlisted one at the handshake even with the verification certificate, and records the result with Docker's version and the networking configuration; the verification certificate is revoked, its key deleted, and the listener left closed"

# Opened: by reopen, which probes in the verification container first.
installer h-reopen 0 proxy-client reopen --answers "${stage}/answers/h-remote.env"
expect_output "reopen" "Verified in the verification container:"
expect_output "reopen" "The listener is open on ${listen_ip}:${remote_port}, and refuses this host at the handshake."
remote_listening || fail "routing-remote does not listen after reopen."
[[ -z "$(docker ps --all --quiet --filter "name=^ekklesia-${h}-remote-check$")" ]] || fail "the verification container was left behind."
host_refused || fail "this host was not refused at the handshake through the published port."
ready="$(docker run --rm --network "container:${project}-source-listed" --read-only --cap-drop ALL --user 0 "${label[@]}" \
  -v "${stage}/src/deploy/scripts/ingress-check.mjs:/check/ingress-check.mjs:ro" -v "${h_ca}:/check/ca.crt:ro" \
  -v "${edge1_crt}:/check/client.crt:ro" -v "${edge1_key}:/check/client.key:ro" \
  -e "CHECK_API_ORIGIN=https://${h}.installer.test" -e "CHECK_DASHBOARD_ORIGIN=https://${h}.installer.test" \
  -e "CHECK_ADDRESS=${rr_ip}" -e "CHECK_PORT=${remote_port}" -e CHECK_CA_FILE=/check/ca.crt \
  -e CHECK_CLIENT_CERT=/check/client.crt -e CHECK_CLIENT_KEY=/check/client.key \
  --entrypoint node "$(image_of "$h")" /check/ingress-check.mjs 2>&1)" || {
  printf '%s\n' "$ready" >&2
  fail "the listed stand-in with edge1's certificate did not reach H's Dashboard and API."
}
[[ "$(remote_handshake unlisted "$edge1_crt" "$edge1_key")" == refused ]] || fail "the unlisted stand-in was accepted with a pinned certificate."
jq -e '.remoteProxy.verification == "verified" and .remoteProxy.listener == "open" and .remoteProxy.hold == null' \
  <<<"$(hrun cat "${short_state_root}/${h}/report/installation-report.json")" >/dev/null ||
  fail "H's installation report does not say the client address is verified and the listener open."
pass "reopened after the verification container's probe: the listed stand-in reaches the Dashboard and the API with a pinned certificate; the unlisted one is refused at the handshake with the same certificate, and so is this host through the published port"

# A re-run changes nothing, and an ordinary restart keeps the result.
h_before="$(instance_state "$h" "$short_state_root")"
installer h-remote-again 0 install --answers "${stage}/answers/h-remote.env"
expect_output "H, remote, again" "publish: done, and verified again"
expect_output "H, remote, again" "remote client address: verified from another machine on"
remote_unchanged "$h_before" || {
  printf '%s\n' "$output" | tail -n 60 >&2
  fail "a re-run of H with its listener open changed its files or containers."
}
docker restart "$rr" >/dev/null
for _ in $(seq 1 60); do remote_listening 2>/dev/null && break; sleep 1; done
remote_listening || fail "routing-remote did not listen again after a restart."
remote_routes || fail "the route back to the stand-ins could not be added again."
installer h-remote-status 0 status --answers "${stage}/answers/h-remote.env"
expect_output "status after a restart" "listener open on ${listen_ip}:${remote_port}; remote client address: verified"
pass "a re-run changes nothing; restarted, routing-remote listens again on the recorded verification, which an ordinary restart never invalidates"

# The bounds on the deployed listener (ADR 0104 §13): held connections from the listed stand-in end
# within 3 s of `closed`, of the guard hanging, and of the enforcer being killed.
# remote_measure <name> <close command...>: prints the milliseconds from the command's moment (its
# last line) to the last held connection's end.
remote_measure() {
  local name="$1" holder="${project}-remote-hold" log applied ended
  shift
  docker rm --force "$holder" >/dev/null 2>&1 || true
  docker run --detach --name "$holder" --network "container:${project}-source-listed" --read-only --cap-drop ALL --user 0 "${label[@]}" \
    -v "${h_ca}:/check/ca.crt:ro" -v "${edge1_crt}:/check/client.crt:ro" -v "${edge1_key}:/check/client.key:ro" \
    -v "${stage}/src/scripts/lib/remote-streams.mjs:/check/remote-streams.mjs:ro" \
    --entrypoint node "$(image_of "$h")" /check/remote-streams.mjs hold "$rr_ip" "$remote_port" "${h}.installer.test" >/dev/null ||
    fail "${name}: the held connections could not be started."
  for _ in $(seq 1 60); do
    log="$(docker logs "$holder" 2>&1)"
    grep -q '^established 3$' <<<"$log" && break
    sleep 0.25
  done
  grep -q '^established 3$' <<<"$log" || { printf '%s\n' "$log" >&2; fail "${name}: the connections were not established."; }
  applied="$("$@")" || fail "${name}: the listener could not be closed."
  [[ "$(docker wait "$holder")" == 0 ]] || { docker logs "$holder" >&2; fail "${name}: the held connections did not end."; }
  ended="$(docker logs "$holder" 2>&1 | sed -n 's/^ended //p')"
  docker rm --force "$holder" >/dev/null
  echo $((ended - ${applied##*$'\n'}))
}
# Each of these prints the moment it acted, taken just before it did, so a bound is never counted from a
# moment after what it measures (as 2b's t_signal).
remote_close() {
  local at
  at="$(date +%s%3N)"
  hrun sh -c 'printf "closed\n" >"$1.next" && mv -f "$1.next" "$1"' close "${h_routing}/gate/state" && echo "$at"
}
# remote_signal <guard|enforcer> <signal>: from the host's process namespace, as a crash or a hang is. In
# the installation's image, as root with only CAP_KILL: its node takes the system clock's time just
# before the signal, the clock the holder's times come from.
remote_signal() {
  docker run --rm --pid host --network none --user 0:0 --cap-drop ALL --cap-add KILL "${label[@]}" --entrypoint sh "$(image_of "$h")" -c '
    pid="$1"
    if [ "$2" = guard ]; then
      pid=""
      for status in /proc/[0-9]*/status; do
        [ "$(sed -n "s/^PPid:[[:space:]]*//p" "$status" 2>/dev/null)" = "$1" ] || continue
        candidate="${status#/proc/}"
        candidate="${candidate%/status}"
        tr "\0" " " <"/proc/${candidate}/cmdline" 2>/dev/null | grep -q "remote-guard.sh *$" && pid="$candidate"
      done
    fi
    [ -n "$pid" ] || exit 1
    exec node -e "const at = Date.now(); process.kill(Number(process.argv[1]), process.argv[2]); console.log(at);" "$pid" "SIG$3"' \
    signal "$(docker inspect --format '{{.State.Pid}}' "$rr")" "$1" "$2"
}
took="$(remote_measure "closed" remote_close)"
echo "     closed bound: every held connection ended ${took} ms after the record said closed"
((took >= 0 && took <= 3000)) || fail "the held connections ended ${took} ms after closed, beyond 3000 ms."
installer h-reopen-after-close 0 proxy-client reopen --answers "${stage}/answers/h-remote.env"
took="$(remote_measure "the guard hung" remote_signal guard STOP)"
echo "     hung guard: every held connection ended ${took} ms after the guard stopped"
((took >= 0 && took <= 3000)) || fail "the held connections ended ${took} ms after the guard hung, beyond 3000 ms."
! remote_listening || fail "routing-remote listened on with its guard hung."
remote_signal guard CONT >/dev/null
for _ in $(seq 1 30); do remote_listening && break; sleep 1; done
remote_listening || fail "routing-remote did not listen again once its guard continued."
restarts="$(docker inspect --format '{{.RestartCount}}' "$rr")"
took="$(remote_measure "the enforcer killed" remote_signal enforcer KILL)"
echo "     enforcer killed: every held connection ended ${took} ms after"
((took >= 0 && took <= 3000)) || fail "the held connections ended ${took} ms after the enforcer was killed, beyond 3000 ms."
for _ in $(seq 1 60); do [[ "$(docker inspect --format '{{.RestartCount}}' "$rr")" == "$((restarts + 1))" ]] && remote_listening 2>/dev/null && break; sleep 1; done
remote_listening || fail "Docker did not start routing-remote again, listening, after its enforcer was killed."
remote_routes || fail "the route back to the stand-ins could not be added again."
pass "on the deployed listener, held connections end within 3 s of closed, of the guard hanging, and of the enforcer being killed; Docker starts it again on the recorded verification"

# Revocation (ADR 0104 §13): closed first, persisted, regenerated, verified, reopened; edge1's
# connections end, and its certificate is refused from then on, while edge2 is not.
# The machine's own copies, as edge1 would still hold them.
hrun cp "$edge1_crt" "${stage}/edge1.crt"
hrun cp "$edge1_key" "${stage}/edge1.key"
installer h-revoke-edge1 0 proxy-client revoke --answers "${stage}/answers/h-remote.env" --name edge1 \
  --check-key "${stage}/edge1.key" --confirm "$h"
expect_output "revoke edge1" "The listener is open on ${listen_ip}:${remote_port}"
[[ "$(hrun awk -v s="$edge1_serial" '$2 == s { print $6 }' "${h_routing}/clients.pins")" == revoked ]] && hrun test ! -e "$edge1_key" ||
  fail "edge1's certificate was not revoked, its key deleted."
hrun test ! -e "${h_routing}/remote/pins/edge1-${edge1_serial}.pem" || fail "edge1's pin is still in the listener's configuration."
[[ "$(remote_handshake listed "${stage}/edge1.crt" "${stage}/edge1.key")" == refused ]] || fail "a revoked certificate was accepted."
[[ "$(remote_handshake listed "${h_routing}/clients/edge2/${edge2_serial}.crt" "${stage}/edge2.key")" == accepted ]] ||
  fail "edge2 was refused after edge1's revocation."
pass "revoking edge1 persists it, deletes its key, takes its pin from the listener and reopens it: edge1 is refused, edge2 accepted"

# V1 (ADR 0114 §3): Docker's version changing keeps the listener open and asks for the check again,
# never counting as verified; a networking change that invalidates the check closes it until
# verify-source passes again. TEST-ONLY: the record is edited as such a change would leave it.
hrun sed -i 's/^docker-version=.*/docker-version=0.0.0-test/' "${h_routing}/source-verified"
installer h-docker-changed 0 status --answers "${stage}/answers/h-remote.env"
expect_output "Docker's version changed" "verified under Docker 0.0.0-test, which has since changed to"
expect_output "Docker's version changed" "The listener stays open; repeat the attended check"
remote_listening || fail "a Docker version change closed the listener."
jq -e '.remoteProxy.verification == "revalidate" and .remoteProxy.listener == "open"' \
  <<<"$(hrun cat "${short_state_root}/${h}/report/installation-report.json")" >/dev/null ||
  fail "the installation report does not ask for the check again after Docker's version changed."
hrun sed -i 's/^listen-interface=.*/listen-interface=test0/' "${h_routing}/source-verified"
installer h-interface-changed 0 status --answers "${stage}/answers/h-remote.env"
expect_output "the listener's interface changed" "listener closed (invalidated)"
for _ in $(seq 1 10); do remote_listening || break; sleep 0.5; done
! remote_listening || fail "an invalidating change left the listener open."
installer h-reopen-invalidated 1 proxy-client reopen --answers "${stage}/answers/h-remote.env"
installer h-install-invalidated 0 install --answers "${stage}/answers/h-remote.env"
expect_output "an install run after invalidation" "a change invalidated the attended check"
! remote_listening || fail "an install run opened an invalidated listener."
jq -e '.remoteProxy.verification == "invalidated" and .remoteProxy.listener == "closed" and .remoteProxy.hold == "invalidated"' \
  <<<"$(hrun cat "${short_state_root}/${h}/report/installation-report.json")" >/dev/null ||
  fail "the installation report does not say the check was invalidated and the listener closed."
pass "Docker's version changing keeps the listener open, reported as due for the check again; an invalidating change closes it, held through reopen and install runs, until verify-source passes again"

# verify-source that fails records nothing: the unlisted stand-in alone connects (with the verification
# certificate it is refused, so nothing is seen), and a run interrupted in verify mode is closed by the
# next command, its certificate revoked.
verify_source h-verify-nothing 1
verify_wait_for "It must be refused during the handshake"
verify_serial="$(hrun awk '$1 == "verify" && $6 == "verify" { print $2 }' "${h_routing}/clients.pins")"
[[ "$(remote_handshake unlisted "${h_routing}/clients/verify/${verify_serial}.crt" "${h_routing}/clients/verify/${verify_serial}.key")" == refused ]] ||
  fail "the unlisted stand-in was accepted in verify mode."
verify_answer $'\n'
verify_finished
expect_output "a verification that saw nothing" "no connection with the verification certificate was seen"
[[ "$(hrun cat "${h_routing}/gate/state")" == closed && "$(hrun sed -n 's/^reason=//p' "${h_routing}/remote-hold")" == invalidated ]] ||
  fail "a failed verification did not leave the listener closed and held as before."
[[ "$(hrun awk -v s="$verify_serial" '$2 == s { print $6 }' "${h_routing}/clients.pins")" == revoked ]] || fail "the failed verification's certificate was not revoked."
fault=proxy-client:verifying
installer h-verify-killed 137 proxy-client verify-source --answers "${stage}/answers/h-remote.env"
fault=""
installer h-after-verify-killed 0 proxy-client list --answers "${stage}/answers/h-remote.env"
expect_output "after an interrupted verification" "An attended verification was interrupted: its certificate is revoked and its key deleted, and the listener is closed."
[[ "$(hrun cat "${h_routing}/gate/state")" == closed ]] || fail "an interrupted verification left the gate open."
[[ -z "$(hrun awk '$6 == "verify"' "${h_routing}/clients.pins")" ]] || fail "an interrupted verification left its certificate pinned."
pass "a verification that sees no connection records nothing and leaves the listener held closed; one interrupted in verify mode is closed by the next command, its certificate revoked"

# The full check again reopens it.
verify_source h-verify-again 0
verify_wait_for "It must be refused during the handshake"
verify_serial="$(hrun awk '$1 == "verify" && $6 == "verify" { print $2 }' "${h_routing}/clients.pins")"
remote_client listed "${h_routing}/clients/edge2/${edge2_serial}.crt" "${stage}/edge2.key" get "$rr_ip" "$remote_port" "${h}.installer.test" >/dev/null
remote_client listed "${h_routing}/clients/verify/${verify_serial}.crt" "${h_routing}/clients/verify/${verify_serial}.key" get "$rr_ip" "$remote_port" "${h}.installer.test" >/dev/null
verify_answer $'\nyes\nyes\n'
verify_finished
installer h-install-verified 0 install --answers "${stage}/answers/h-remote.env"
remote_listening || fail "the install run after a passing verification did not open the listener."
host_refused || fail "this host was not refused at the handshake after the listener reopened."
pass "verify-source passing again clears the hold, and the next install run opens the listener"

# A renewal of the routing service's certificate is done only once the listener serves it too (ADR 0112
# §8): routing-remote, which binds the same file, is restarted onto it, and the listed stand-in is served
# the renewed certificate, verified by name and chain against the installation's trust.
remote_served() { # the SHA-256 fingerprint of what the listener serves the listed stand-in, verified
  docker run --rm --network "container:${project}-source-listed" --read-only --cap-drop ALL --user 0 "${label[@]}" \
    -v "${h_ca}:/check/ca.crt:ro" -v "${h_routing}/clients/edge2/${edge2_serial}.crt:/check/client.crt:ro" \
    -v "${stage}/edge2.key:/check/client.key:ro" --entrypoint node "$(image_of "$h")" -e '
      const tls = require("node:tls");
      const { readFileSync } = require("node:fs");
      const [host, port, servername] = process.argv.slice(1);
      const socket = tls.connect({ host, port: Number(port), servername, ca: readFileSync("/check/ca.crt"),
        cert: readFileSync("/check/client.crt"), key: readFileSync("/check/client.key"), timeout: 10000 }, () => {
        process.stdout.write(`${socket.getPeerCertificate().fingerprint256}\n`);
        socket.end();
      });
      socket.on("timeout", () => socket.destroy(new Error("timeout")));
      socket.on("error", (error) => { process.stdout.write(`failed: ${error.code ?? error.message}\n`); process.exitCode = 1; });' \
    "$rr_ip" "$remote_port" "${h}.installer.test"
}
routing_fingerprint() { hrun openssl x509 -noout -fingerprint -sha256 -in "${h_routing}/routing.crt" | sed 's/^[^=]*=//'; }
before_renewal="$(remote_served)" || fail "the listed stand-in was not served a certificate that verifies: ${before_renewal}"
[[ "$before_renewal" == "$(routing_fingerprint)" ]] || fail "before the renewal, the listener serves another certificate than the routing service's."
installer h-remote-renewal 0 maintenance certificates --answers "${stage}/answers/h-remote.env" --reissue routing
expect_output "a renewal with the listener open" "routing: renewed; routing restarted and serves it, verified by name and chain."
expect_output "a renewal with the listener open" "Certificates: nothing needs the operator."
[[ "$(routing_fingerprint)" != "$before_renewal" ]] || fail "--reissue routing did not issue a new certificate."
remote_routes || fail "the route back to the stand-ins could not be added again after routing-remote restarted."
for _ in $(seq 1 20); do remote_listening && break; sleep 0.5; done
remote_listening || fail "the listener did not open again after routing-remote restarted onto the renewed certificate."
served="$(remote_served)" || fail "after the renewal, the listed stand-in was not served a certificate that verifies: ${served}"
[[ "$served" == "$(routing_fingerprint)" ]] || fail "after the renewal, the listener serves ${served}, not the renewed certificate."
hrun sh -c 'ls "$1" | grep -e "\.previous$" -e "\.renewal$" -e "\.unverified$"' list "$h_routing" &&
  fail "the renewal left its journal, previous pair or pending mark behind."
host_refused || fail "this host was not refused at the handshake after the renewal."
pass "a renewal of the routing service's certificate restarts routing-remote onto it, and a proxy on another machine is served it, verified by name and chain, before it counts as done"

# Rotation on H (ADR 0102 §15; S12-4b): the installation CA and the client CA are replaced, every
# proxy's certificate is revoked and the listener closed until one is paired again; paired again from a
# new request, edge2 connects with its new certificate, and its old one is refused.
printf 'INSTANCE=%s\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$h" "$etc_root" "$short_state_root" | put "${stage}/answers/h-rotate.env"
hrun cp "$h_ca" "${stage}/h-ca-before-rotation.crt"
hrun cp "${h_routing}/client-ca/ca.crt" "${stage}/h-client-ca-before-rotation.crt"
installer h-rotate 0 rotate --answers "${stage}/answers/h-rotate.env" --confirm "$h"
expect_output "rotate on H" "The installation CA is new, every server certificate is issued by it, and only it is trusted."
expect_output "rotate on H" "every certificate its client CA issued is revoked, and a new client CA takes its place."
expect_output "rotate on H" "each proxy on another machine, which verifies ${listen_ip}:${remote_port} against the copy of"
expect_output "rotate on H" "paired again: for each, ekklesia-install proxy-client issue --name <name> --csr"
[[ "$(hrun cat "${h_routing}/gate/state")" == closed ]] || fail "H's gate is not closed after the rotation."
[[ -z "$(hrun awk '$6 != "revoked"' "${h_routing}/clients.pins")" ]] || fail "a proxy's certificate is still pinned after the rotation."
! hrun cmp -s "${stage}/h-client-ca-before-rotation.crt" "${h_routing}/client-ca/ca.crt" || fail "H's client CA is the one from before."
! hrun cmp -s "${stage}/h-ca-before-rotation.crt" "$h_ca" || fail "H's installation CA is the one from before."
hrun cmp -s "$h_ca" "$(endpoint_of "$h")/ca.crt" || fail "the routing endpoint's copy of the CA is not the new one."
remote_routes || fail "the route back to the stand-ins could not be added again after the rotation."
! remote_listening || fail "the listener accepts after the rotation, before any proxy is paired again."
pass "rotate on H replaces the installation CA and the client CA, revokes every proxy's certificate, and keeps the listener closed"
hrun sh -c 'cd "$1" && openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -subj "/CN=edge2" \
  -keyout edge2-paired.key -out edge2-paired.csr 2>/dev/null && chmod 600 edge2-paired.key' csr "$stage" ||
  fail "edge2's new TEST-ONLY request could not be made."
installer h-pair-edge2-again 0 proxy-client issue --answers "${stage}/answers/h-remote.env" --name edge2 --csr "${stage}/edge2-paired.csr"
expect_output "edge2 paired again" "The listener is open on ${listen_ip}:${remote_port}"
paired_serial="$(hrun awk '$1 == "edge2" && $6 == "active" { print $2 }' "${h_routing}/clients.pins")"
[[ "$paired_serial" =~ ^[0-9a-f]+$ && "$paired_serial" != "$edge2_serial" ]] || fail "edge2's new certificate was not pinned."
for _ in $(seq 1 20); do remote_listening && break; sleep 0.5; done
[[ "$(remote_handshake listed "${h_routing}/clients/edge2/${paired_serial}.crt" "${stage}/edge2-paired.key")" == accepted ]] ||
  fail "edge2's new certificate was refused after it was paired again."
[[ "$(remote_handshake listed "${h_routing}/clients/edge2/${edge2_serial}.crt" "${stage}/edge2.key")" == refused ]] ||
  fail "edge2's certificate from before the rotation was accepted."
host_refused || fail "this host was not refused at the handshake after the rotation."
docker rm --force "${project}-source-listed" "${project}-source-unlisted" >/dev/null
pass "paired again from a new request, edge2 connects with its new certificate, verifying the new installation CA; its old certificate is refused"

fi # remote
if runs_part remote; then

# --- Networking: the managed proxy (PROXY=caddy, CERTIFICATES=http-01; ADR 0112, slice S3b-2) ------

step "The managed proxy (ADR 0112): certificates from a test ACME server, only challenges before publish, the sites on LISTEN_ADDRESS once published"
# In the remote part, which had minutes to spare. Nothing here reaches Let's Encrypt, a DNS provider or
# a real domain. Pebble, Let's Encrypt's test ACME server, and its DNS stand-in pebble-challtestsrv,
# both pinned by digest, run on this runner alone: the stand-in answers the test's own host names
# (*.installer.test) with this host's address, and Pebble validates HTTP-01 there. The installation
# reaches Pebble only because P is installed from the suite's test source: a clone of the commit under
# test with one more commit, which replaces the ACME endpoint (deploy/acme-endpoint.conf) with one
# naming Pebble, its TEST-ONLY roots, and a short renewal check (ADR 0112 §9, as ADR 0109 §10). The
# image never reads either file (.dockerignore), so P builds from the commit's cached layers. Pebble's
# certificates live ${pebble_validity} seconds, so renewal and expiry are seen within the test.
pebble_image="ghcr.io/letsencrypt/pebble:2.10.3@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef"
challtestsrv_image="ghcr.io/letsencrypt/pebble-challtestsrv:2.10.3@sha256:0152c8cb506e2ecba2900ed47d23932e27e3e6575a7d2c8ef93c7719ee3dea4c"
pebble_validity=150
managed_caddy_image="$(sed -n 's/^[[:space:]]*image: \(caddy:[^[:space:]]*\)$/\1/p' deploy/compose.proxy.yaml)"
[[ "$managed_caddy_image" == caddy:*@sha256:* ]] || fail "compose.proxy.yaml's pinned Caddy image was not found."
# This host's own address towards other machines: LISTEN_ADDRESS. PRIVATE=no allows a private one, as
# for a host behind its router's port forwarding.
managed_ip="$(hrun ip -o -4 route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
[[ "$managed_ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "this host's IPv4 address towards other machines was not found."
p_hosts="${p}.installer.test storage.${p}.installer.test"
p_routing="ekklesia-${p}-routing-1"
acme_files="${stage}/acme"
managed_src="${stage}/managed-src"

# Pebble's own HTTPS listener: a TEST-ONLY CA and a certificate for this host's address, which is how
# the routing service reaches Pebble's directory (published on this host's address alone).
hrun install -d -m 755 "$acme_files"
hrun sh -c 'cd "$1" && umask 022 &&
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout directory-ca.key -out directory-ca.crt \
    -days 2 -subj "/CN=TEST-ONLY ACME directory CA" -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign" 2>/dev/null &&
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout pebble.key -out pebble.csr \
    -subj "/CN=TEST-ONLY Pebble" 2>/dev/null &&
  printf "subjectAltName=IP:%s\nextendedKeyUsage=serverAuth\n" "$2" >pebble.ext &&
  openssl x509 -req -in pebble.csr -CA directory-ca.crt -CAkey directory-ca.key -out pebble.crt -days 2 \
    -extfile pebble.ext 2>/dev/null && chmod 644 pebble.key' acme "$acme_files" "$managed_ip" ||
  fail "Pebble's TEST-ONLY certificate could not be made."
printf '{"pebble": {"listenAddress": "0.0.0.0:14000", "managementListenAddress": "0.0.0.0:15000",
  "certificate": "/acme/pebble.crt", "privateKey": "/acme/pebble.key", "httpPort": 80, "tlsPort": 443,
  "ocspResponderURL": "", "externalAccountBindingRequired": false, "retryAfter": {"authz": 1, "order": 1},
  "profiles": {"default": {"description": "TEST-ONLY, short-lived", "validityPeriod": %s}}}}\n' "$pebble_validity" |
  hrun sh -c 'umask 022; cat >"$1"' put "${acme_files}/pebble.json"
acme_network="${project}-acme"
docker network create "${label[@]}" "$acme_network" >/dev/null || fail "the ACME test network could not be made."
docker run -d --name "${project}-challtestsrv" "${label[@]}" --network "$acme_network" "$challtestsrv_image" \
  -defaultIPv4 "$managed_ip" -defaultIPv6 "" -dnsserver :8053 -http01 "" -https01 "" -tlsalpn01 "" -doh "" \
  -management :8055 >/dev/null || fail "pebble-challtestsrv could not be started."
dns_ip="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${acme_network}\").IPAddress}}" "${project}-challtestsrv")"
docker run -d --name "${project}-pebble" "${label[@]}" --network "$acme_network" \
  -p "${managed_ip}:14000:14000" -p "${managed_ip}:15000:15000" \
  -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -v "${acme_files}:/acme:ro" "$pebble_image" \
  -config /acme/pebble.json -dnsserver "${dns_ip}:8053" >/dev/null || fail "Pebble could not be started."
for _ in $(seq 1 60); do
  hrun curl -sf --noproxy '*' --cacert "${acme_files}/directory-ca.crt" -o "${acme_files}/public-root.pem" \
    "https://${managed_ip}:15000/roots/0" && break
  sleep 1
done
hrun grep -q 'BEGIN CERTIFICATE' "${acme_files}/public-root.pem" || fail "Pebble's TEST-ONLY issuing root could not be read."
# challtestsrv_a <host> [address]: what the stand-in answers for a host name; without an address, its default.
challtestsrv_a() {
  if (($# > 1)); then
    hrun curl -sf --noproxy '*' -X POST -d "{\"host\":\"$1.\",\"addresses\":[\"$2\"]}" "http://${dns_ip}:8055/add-a" >/dev/null
  else
    hrun curl -sf --noproxy '*' -X POST -d "{\"host\":\"$1.\"}" "http://${dns_ip}:8055/clear-a" >/dev/null
  fi
}

# The test source: the commit under test, and one more commit replacing the endpoint.
hrun cp -a "${stage}/src" "$managed_src"
hrun install -d -m 755 "${managed_src}/deploy/acme-endpoint.test"
hrun cp "${acme_files}/directory-ca.crt" "${managed_src}/deploy/acme-endpoint.test/directory-roots.pem"
hrun cp "${acme_files}/public-root.pem" "${managed_src}/deploy/acme-endpoint.test/public-roots.pem"
printf '%s\n' "# TEST-ONLY: the installer suite's test source (scripts/test-installer.sh), never a release's." \
  "directory=https://${managed_ip}:14000/dir" "issuer=CN=Pebble Intermediate CA*" \
  "directory-roots=deploy/acme-endpoint.test/directory-roots.pem" \
  "public-roots=deploy/acme-endpoint.test/public-roots.pem" "renew-interval=10s" |
  hrun sh -c 'umask 022; cat >"$1"' put "${managed_src}/deploy/acme-endpoint.conf"
hrun git -c safe.directory="$managed_src" -C "$managed_src" add -A
hrun git -c safe.directory="$managed_src" -C "$managed_src" -c user.name=test -c user.email=test@installer.test \
  commit --quiet -m "TEST-ONLY: the ACME endpoint names Pebble"
managed_revision="$(hrun git -c safe.directory="$managed_src" -C "$managed_src" rev-parse HEAD)"
harness_checkout="$managed_src"

p_answers() { # p_answers [extra lines]
  answers_for "$p" "PROXY=caddy"$'\n'"CERTIFICATES=http-01"$'\n'"LISTEN_ADDRESS=${managed_ip}"$'\n'"PRIVATE=no"$'\n'"PUBLIC_HOSTNAMES=${p_hosts}"$'\n'"${1:-}"
}
p_answers | put "${stage}/answers/p.env"

# Refused before anything is made: an address not this host's, the wildcard, and an address whose port
# 80 something on this host already holds.
for refusal in "192.0.2.99|LISTEN_ADDRESS, 192.0.2.99, is not one of this host's addresses" \
  "0.0.0.0|never 0.0.0.0"; do
  p_answers | sed "s/^LISTEN_ADDRESS=.*/LISTEN_ADDRESS=${refusal%%|*}/" | put "${stage}/answers/p-refused.env"
  installer p-refused 1 install --answers "${stage}/answers/p-refused.env"
  expect_output "LISTEN_ADDRESS=${refusal%%|*}" "${refusal#*|}"
done
docker run -d --name "${project}-taken" "${label[@]}" --network host --entrypoint caddy "$managed_caddy_image" \
  respond --listen "${managed_ip}:80" taken >/dev/null || fail "the stand-in on port 80 could not be started."
for _ in $(seq 1 40); do hrun ss -Hltn | grep -qF " ${managed_ip}:80 " && break; sleep 0.5; done
installer p-taken 1 install --answers "${stage}/answers/p.env"
expect_output "a taken port 80" "something on this host already listens on ${managed_ip}:80"
docker rm --force "${project}-taken" >/dev/null
hrun test ! -e "${etc_root}/${p}" || fail "a refused PROXY=caddy install made a directory."
pass "LISTEN_ADDRESS naming another host's address or 0.0.0.0, or one whose port 80 is already held on this host, is refused before anything is made"

# P, its owner pending. Its storage host name points at an address where nothing answers on port 80,
# so that name's first attempt fails, as a misdirected DNS record would make it.
challtestsrv_a "storage.${p}.installer.test" "$dns_ip"
installer p-install 3 install --answers "${stage}/answers/p.env"
expect_output "P" "ingress: the managed proxy, published on ${managed_ip} ports 80 and 443 alone, answering only certificate challenges until publish"
expect_output "P" "publish: not yet: nothing is published before the initial owner exists"
expect_output "P" "Closed until the initial owner exists: port 80 answers only certificate challenges, and nothing answers on 443."
expect_output "P" "Client addresses: client addresses unverified: audit attribution reduced."
p_image="$(image_of "$p")"
[[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$p_image")" == "$managed_revision" ]] ||
  fail "P's image was not built from the test source."
# The storage name's failure, in plain words, once the routing service has tried (at once, as it starts).
for _ in $(seq 1 30); do
  installer p-status 0 status --answers "${stage}/answers/p.env"
  grep -qF "storage.${p}.installer.test: its last attempt failed: the CA could not connect to this host on port 80 for it" <<<"$output" &&
    grep -qF "${p}.installer.test: valid until" <<<"$output" && break
  sleep 2
done
expect_output "P's status" "Managed proxy: on ${managed_ip}, TCP ports 80 and 443: closed until publish (certificate challenges only)"
expect_output "P's status" "${p}.installer.test: valid until"
expect_output "P's status" "storage.${p}.installer.test: its last attempt failed: the CA could not connect to this host on port 80 for it"
expect_output "P's status" "client addresses unverified: audit attribution reduced"
grep -qF "${dns_ip}" <<<"$output" && fail "P's status repeats the address from the CA's answer."
pass "P, its owner pending, exits 3; its first certificate is obtained before publish, and its storage name's failed attempt is named in plain words"

# Before publish: port 80 answers nothing but challenges, nothing answers on 443, and the routing
# service alone publishes, exactly TCP 80 and 443 on LISTEN_ADDRESS.
for path in / /api/v1/health/ready /.well-known/acme-challenge/unknown; do
  code="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: ${p}.installer.test" "http://${managed_ip}${path}" || true)"
  [[ "$code" == 000 ]] || fail "before publish, port 80 answered ${path} with ${code}."
done
for name in $p_hosts; do
  if hrun curl -sk --noproxy '*' -o /dev/null --max-time 5 --resolve "${name}:443:${managed_ip}" "https://${name}/"; then
    fail "before publish, something answered HTTPS for ${name} on 443."
  fi
done
[[ "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$p_routing")" == \
  "{\"443/tcp\":[{\"HostIp\":\"${managed_ip}\",\"HostPort\":\"443\"}],\"80/tcp\":[{\"HostIp\":\"${managed_ip}\",\"HostPort\":\"80\"}]}" ]] ||
  fail "P's routing service publishes $(docker inspect --format '{{json .HostConfig.PortBindings}}' "$p_routing")."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${p}"); do
  [[ "$(docker inspect --format '{{.Name}}' "$id")" == "/${p_routing}" ||
    "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id")" == '{}' ]] ||
    fail "$(docker inspect --format '{{.Name}}' "$id") publishes a port."
done
# Docker names an added capability with or without its CAP_ prefix, by version (as the tunnel's guard).
p_facts="$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.SecurityOpt}}' "$p_routing")"
[[ "$p_facts" =~ ^true\ \[ALL\]\ \[(CAP_)?NET_BIND_SERVICE\]\ \[no-new-privileges:true\]$ ]] ||
  fail "P's routing service is not read-only, with only its binary's capability: ${p_facts}."
[[ "$(docker inspect --format '{{range .Mounts}}{{if .RW}}{{.Destination}} {{end}}{{end}}' "$p_routing")" == "/data " ]] ||
  fail "P's routing service writes somewhere other than its ACME volume: $(docker inspect --format '{{range .Mounts}}{{if .RW}}{{.Destination}} {{end}}{{end}}' "$p_routing")."
hrun test ! -e "${etc_root}/${p}/managed-proxy/published" || fail "P was published before its owner existed."
pass "before publish, port 80 answers only challenges, nothing answers on 443, and only the routing service publishes: TCP 80 and 443 on ${managed_ip}, read-only, writing only its ACME volume"

# Publish, once the storage name is directed here again. The suite restarts the routing service, so it
# tries again now rather than at its next back-off: the installer itself never does.
challtestsrv_a "storage.${p}.installer.test"
docker restart --time 10 "$p_routing" >/dev/null
p_password="$(openssl rand -hex 24)"
installer_with_password p-publish 0 "$p_password" install --answers "${stage}/answers/p.env"
expect_output "P published" "publish: opening the managed proxy's sites, once its certificates are checked"
expect_output "P published" "The certificates as the routing service stored them, checked by name, chain, issuer and date:"
expect_output "P published" "Through the listener, ${managed_ip}:443:"
expect_output "P published" "Local readiness: verified through the listener, by the installation's host names."
expect_output "P published" "The sites are open on ${managed_ip}, ports 80 and 443."
expect_output "P published" "Not verified externally: from this host, by the installation's host names."
[[ "$(hrun stat -c '%u %a' "${etc_root}/${p}/managed-proxy/published")" == "0 644" ]] || fail "P's published marker is not root's, mode 644."
for name in $p_hosts; do
  redirect="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 5 -H "Host: ${name}" "http://${managed_ip}/" || true)"
  [[ "$redirect" == "308 https://${name}/" ]] || fail "port 80 answered ${name} with ${redirect}, not a redirect to HTTPS."
done
served="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{http_version}' --max-time 10 \
  --cacert "${managed_src}/deploy/acme-endpoint.test/public-roots.pem" --resolve "${p}.installer.test:443:${managed_ip}" \
  "https://${p}.installer.test/api/v1/health/ready" || true)"
[[ "$served" == "200 2" ]] || fail "the API's readiness through the listener answered ${served}, not 200 over HTTP/2."
pass "publish waits for both certificates, checks them from storage and again through the listener, then serves the sites over HTTP/2 with Pebble's chain verified, port 80 redirecting"

# Doctor's reading (S3b-2b): the report's managedProxy section, each site by its place, never its name.
p_report="${state_root}/${p}/report/installation-report.json"
hrun jq -e '.managedProxy | .phase == "published" and .clientAddresses == "unverified" and (.sites | length == 2) and
  all(.sites[]; (.state == "valid" or .state == "warning" or .state == "error") and has("notAfter"))' "$p_report" >/dev/null ||
  fail "P's report does not carry both published certificates."
! hrun grep -q 'installer\.test' "$p_report" || fail "P's report names a host."
pass "P's installation report carries each site's certificate for Doctor, by its place, naming no host"

# A re-run changes nothing, and restarts nothing.
p_before="$(instance_state "$p")"
installer p-again 0 install --answers "${stage}/answers/p.env"
expect_verified_again "P again" "doctor"
p_after="$(instance_state "$p")"
diff <(printf '%s\n' "$p_before") <(printf '%s\n' "$p_after") >&2 || fail "P's re-run changed something."
pass "a re-run of P verifies every step again, the published sites included, and changes nothing"

# The attended client-address check (ADR 0112 §2, ADR 0126), run here against a stand-in for the second
# machine. CI has no second machine: as for the proxy on another machine above, the stand-in is a
# container on P's public network holding a TEST-ONLY documentation address (192.0.2.0/24) that exists
# only inside its own network namespace. It connects to the routing service directly on that network,
# and an on-link route to its address, added inside the routing service's network namespace (which
# each restart makes afresh), carries the answers back: the listener sees exactly the stand-in's
# address. Through the published port, which is what a real second machine's request crosses, only
# the maintainer's attended check (S11) proves it; the command's own request from this host, seen as
# Docker's or this host's, crosses it here.
check_source=192.0.2.30
p_public="ekklesia-${p}_public"
p_record="${etc_root}/${p}/managed-proxy/client-addresses"
p_check_route="${etc_root}/${p}/managed-proxy/client-check"
p_check_marker="${etc_root}/${p}/managed-proxy/client-check-under-way"
p_public_subnet="$(docker network inspect --format '{{(index .IPAM.Config 0).Subnet}}' "$p_public")"
docker run --detach --name "${project}-check-source" "${label[@]}" --network "$p_public" \
  --cap-drop ALL --cap-add NET_ADMIN --entrypoint sh "$postgres_image" \
  -c "ip addr add ${check_source}/32 dev eth0 && ip route replace ${p_public_subnet} dev eth0 src ${check_source} && exec sleep 3600" >/dev/null ||
  fail "the stand-in second machine could not start."
# check_route_back: the routing service's address on its public network, and the route back to the
# stand-in inside its network namespace.
check_route_back() {
  p_public_ip="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${p_public}\").IPAddress}}" "$p_routing")" || return 1
  docker run --rm --network "container:${p_routing}" --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint sh "$postgres_image" -c '
    device="$(ip -o -4 addr show | A="$1" awk "{ split(\$4, p, \"/\"); if (p[1] == ENVIRON[\"A\"]) print \$2 }")"
    [ -n "$device" ] && ip route replace "$2/32" dev "$device"' route "$p_public_ip" "$check_source"
}
# check_from_source <path>: what the check address answers the stand-in, `peer <address>` or
# `failed <why>`, by the command's own script, verifying P's certificate with Pebble's TEST-ONLY roots.
check_from_source() {
  check_route_back || {
    echo "failed the route back to the stand-in could not be added"
    return 0
  }
  docker run --rm --network "container:${project}-check-source" --read-only --cap-drop ALL "${label[@]}" \
    -v "${managed_src}/deploy/scripts:/check/scripts:ro" \
    -v "${managed_src}/deploy/acme-endpoint.test/public-roots.pem:/check/roots.pem:ro" -e CHECK_CA_FILE=/check/roots.pem \
    --entrypoint node "$p_image" /check/scripts/client-address-check.mjs probe "${p}.installer.test" "$p_public_ip" "$1" || true
}
# The command's operator answers through a FIFO, as verify-source's above.
hrun sh -c 'rm -f "$1" && mkfifo -m 600 "$1"' fifo "${stage}/check-input"
check_command() { # check_command <name> <expected status>: in the background, its answers from the FIFO
  runs=$((runs + 1))
  run_log="${stage}/runs/$(printf '%03d' "$runs")-$1.log"
  (
    status=0
    hrun bash -c 'deploy/ekklesia-install verify-client-addresses --answers "$1" 2>&1 <>"$2" | tee "$RUN_LOG"; exit "${PIPESTATUS[0]}"' \
      check "${stage}/answers/p.env" "${stage}/check-input" >/dev/null </dev/null || status=$?
    [[ "$status" == "$2" ]] || { echo "test-installer: verify-client-addresses exited ${status}, not $2." >&2; exit 1; }
  ) &
  check_pid=$!
  check_log="$run_log"
  run_log=""
  for _ in $(seq 1 180); do
    hrun grep -qF "The check address works only until this command ends." "$check_log" 2>/dev/null && break
    kill -0 "$check_pid" 2>/dev/null || break
    sleep 1
  done
  output="$(hrun cat "$check_log")"
  check_path="$(grep -o '/\.well-known/ekklesia-client-address/[0-9a-f]\{32\}' <<<"$output" | sed -n 1p || true)"
  [[ -n "$check_path" ]] || {
    printf '%s\n' "$output" | tail -n 20 >&2
    fail "$1: verify-client-addresses never named its check address."
  }
}
check_answer() { printf '%s' "$1" | hrun sh -c 'cat >"$1"' answer "${stage}/check-input"; }
check_finished() { # check_finished: its output, once it ended as expected
  wait "$check_pid" || { hrun cat "$check_log" >&2 || true; fail "verify-client-addresses did not end as expected."; }
  output="$(hrun cat "$check_log")"
}

# The check passes: this host is seen as Docker's or its own, the stand-in as itself, and its address
# typed. The record is root's alone, the route gone once the command ends, and only the check's
# requests are in the routing service's output, without their headers.
check_command p-check 0
expect_output "the check" "From a second machine on this server's network, run:"
expect_output "the check" "  curl --cacert <CA file> --resolve ${p}.installer.test:443:${managed_ip} https://${p}.installer.test${check_path}"
expect_output "the check" "where <CA file> is the test ACME endpoint's roots"
hrun grep -qE "^From this host, the listener sees [0-9.]+, (this host's own address|an address of Docker's)\. Another machine must be seen with its own\.$" "$check_log" ||
  fail "the check did not see this host's own request as this host's or Docker's."
seen="$(check_from_source "$check_path")"
[[ "$seen" == "peer ${check_source}" ]] || fail "the check address answered '${seen}' to the stand-in, not its own address."
# While it serves, port 80 answers a visitor as it always does, on a server with no access log (#319):
# neither this plain-HTTP request nor a CA's challenge may reach the check's logger (read below).
redirect="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 \
  --resolve "${p}.installer.test:80:${managed_ip}" "http://${p}.installer.test/visitor/page?x=1" || true)"
[[ "$redirect" == "308 https://${p}.installer.test/visitor/page?x=1" ]] ||
  fail "while the check served, port 80 answered '${redirect}', not its redirect to HTTPS."
adapted="$(docker exec "$p_routing" caddy adapt --config /etc/caddy/managed/client-check --adapter caddyfile 2>/dev/null)" ||
  fail "the check's configuration could not be adapted."
hrun jq -e '[.apps.http.servers[]] | ([.[] | select(.logs != null)] | length == 1 and all(.[]; any(.listen[]; endswith(":443"))))
  and ([.[] | select(any(.listen[]; endswith(":80")))] | length == 1 and all(.[]; .logs == null))' <<<"$adapted" >/dev/null ||
  fail "in the check's configuration, port 80 has an access log, or a server other than the main site's HTTPS one does (#319)."
check_answer $'\n'"${check_source}"$'\n'
check_finished
expect_output "the check" "  ${check_source}, another machine's address"
expect_output "the check" "The check address is removed, and the routing service serves the sites as before."
expect_output "the check" "Client addresses: client addresses verified on"
expect_output "the check" ", from ${check_source}, by the attended check from another machine (ADR 0126)."
[[ "$(hrun stat -c '%u %a' "$p_record")" == "0 600" ]] || fail "P's client-address record is not root's alone."
record="$(hrun cat "$p_record")"
for field in "seen=${check_source}" "confirmed=${check_source}" "listen=${managed_ip}" "docker-version=$(docker version --format '{{.Server.Version}}')" \
  "binding=${managed_ip}:443/443/tcp ${managed_ip}:80/80/tcp"; do
  grep -qxF -- "$field" <<<"$record" || fail "P's client-address record does not hold ${field}: ${record}"
done
grep -qE '^verified-at=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' <<<"$record" || fail "P's client-address record says no time."
hrun test ! -e "$p_check_route" -a ! -e "$p_check_marker" || fail "the check's route or its marker outlived the command."
seen="$(check_from_source "$check_path")"
[[ "$seen" == "failed status 404" ]] || fail "the check address answered '${seen}' once the command ended, not 404."
code="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 10 \
  --cacert "${managed_src}/deploy/acme-endpoint.test/public-roots.pem" --resolve "${p}.installer.test:443:${managed_ip}" \
  "https://${p}.installer.test/api/v1/health/ready" || true)"
[[ "$code" == 200 ]] || fail "P's sites answered ${code} after the check, not 200."
check_output="$(docker logs "$p_routing" 2>/dev/null)"
hrun jq -e -s --arg logger "http.log.access.ekklesia-client-address" '
  length >= 2 and all(.[]; .logger == $logger and (.request.uri | test("^/\\.well-known/ekklesia-client-address/[0-9a-f]{32}$"))
    and (.request | has("headers") or has("tls") | not) and (has("resp_headers") | not))' <<<"$check_output" >/dev/null || {
  # What it held instead (#319): each line's logger, path with the token masked, and field names, never
  # a value a header or a certificate carried.
  hrun jq -n -R -r '[inputs | select(length > 0)] | "  \(length) line(s) of output:", (.[] | try (fromjson |
    "  \(.logger // "no logger") \(.request.uri // "no request" | sub("[0-9a-f]{32}"; "<token>")); request fields \(
    .request | if type == "object" then keys | join(",") else "none" end); response headers \(has("resp_headers"))")
    catch "  a line that is not a JSON object")' <<<"$check_output" >&2 || true
  fail "the routing service's output holds more than the check's requests, or their headers."
}
hrun jq -e '.managedProxy | .clientAddresses == "verified" and (.clientAddressesCheckedAt | type == "string") and
  (has("clientAddressesReason") | not)' "$p_report" >/dev/null || fail "P's report does not say its client addresses are verified."
! hrun grep -qF "$check_source" "$p_report" || fail "P's report names the second machine's address."
# A restart, as an operator or Docker may make one, changes nothing it depends on.
docker restart --time 10 "$p_routing" >/dev/null || fail "P's routing service could not be restarted."
for _ in $(seq 1 60); do
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$p_routing")" == healthy ]] && break
  sleep 2
done
installer p-check-status 0 status --answers "${stage}/answers/p.env"
expect_output "P's status, checked and restarted" "client addresses verified on"
pass "verify-client-addresses: this host seen as itself or Docker, the stand-in as its own address and typed, recorded root's alone, the route gone after, only the check's requests logged, without headers, and port 80 redirecting unlogged meanwhile; status (after a restart) and the report say verified"

# A check that saw only this host's own request, or whose typed address is not one the listener saw,
# records nothing and keeps the earlier result; one cut off while its route serves leaves it for the
# next install run, which removes it and still reads the check as verified.
check_command p-check-nothing 1
check_answer $'\n'
check_finished
expect_output "a check that saw nothing" "no request from another machine was seen: run the request above on the second machine, then this command again. Nothing was recorded;"
[[ "$(hrun cat "$p_record")" == "$record" ]] || fail "a check that saw nothing changed the earlier record."
check_command p-check-mismatch 1
seen="$(check_from_source "$check_path")"
[[ "$seen" == "peer ${check_source}" ]] || fail "the second check's address answered '${seen}' to the stand-in."
check_answer $'\n192.0.2.31\n'
check_finished
expect_output "a mismatched address" "the address typed is not one the listener saw. Nothing was recorded; the check address is removed"
[[ "$(hrun cat "$p_record")" == "$record" ]] || fail "a failed check changed the earlier record."
hrun test ! -e "$p_check_route" -a ! -e "$p_check_marker" || fail "a failed check left its route or its marker."
seen="$(check_from_source "$check_path")"
[[ "$seen" == "failed status 404" ]] || fail "a failed check's address answered '${seen}', not 404."
fault=client-check:serving
installer p-check-cut 137 verify-client-addresses --answers "${stage}/answers/p.env"
fault=""
hrun test -e "$p_check_route" -a -e "$p_check_marker" || fail "the cut-off check left no route or marker to remove."
check_path="$(hrun grep -o '/\.well-known/ekklesia-client-address/[0-9a-f]\{32\}' "$p_check_route" | sed -n 1p)"
seen="$(check_from_source "$check_path")"
[[ "$seen" == "peer ${check_source}" ]] || fail "the cut-off check's address answered '${seen}', so was not serving."
# Its hour ends in the routing service itself, with nothing removing it. TEST-ONLY: the end the route
# carries is brought forward to 45 seconds from now, as if its hour had nearly passed, and the routing
# service started with it, as the cut-off command had done.
check_until=$(($(date +%s) + 45))
hrun sed -i "/expression int({time.now.unix}) < /s/< [0-9][0-9]*\$/< ${check_until}/" "$p_check_route"
hrun grep -qF "expression int({time.now.unix}) < ${check_until}" "$p_check_route" || fail "the cut-off check's end could not be brought forward."
docker restart --time 10 "$p_routing" >/dev/null || fail "P's routing service could not be restarted."
for _ in $(seq 1 30); do
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$p_routing")" == healthy ]] && break
  sleep 1
done
seen="$(check_from_source "$check_path")"
(($(date +%s) < check_until)) || fail "the routing service took the cut-off check's whole remaining time to start."
[[ "$seen" == "peer ${check_source}" ]] || fail "before its end, the cut-off check's address answered '${seen}'."
while (($(date +%s) <= check_until)); do sleep 1; done
seen="$(check_from_source "$check_path")"
[[ "$seen" == "failed status 404" ]] || fail "past its end, with nothing removing it, the check address answered '${seen}', not 404."
hrun test -e "$p_check_route" -a -e "$p_check_marker" || fail "something removed the cut-off check before its end was shown."
installer p-check-cleanup 0 install --answers "${stage}/answers/p.env"
expect_output "an install run after a cut-off check" "An interrupted client-address check's address was removed, and the routing service started again without it."
expect_output "an install run after a cut-off check" "Client addresses: client addresses verified on"
hrun test ! -e "$p_check_route" -a ! -e "$p_check_marker" || fail "the install run left the cut-off check's route or marker."
seen="$(check_from_source "$check_path")"
[[ "$seen" == "failed status 404" ]] || fail "the cut-off check's address answered '${seen}' after the install run, not 404."
[[ "$(hrun cat "$p_record")" == "$record" ]] || fail "a cut-off check changed the earlier record."
pass "a check that saw only this host, or whose typed address the listener did not see, records nothing and keeps the earlier result; one cut off while serving stops answering at its end with nothing removing it, and the next install run removes it and still reads it verified"

# What makes the result stale (ADR 0126). TEST-ONLY: the record is edited as such a change would leave
# it. Docker's version alone asks for the check again; a networking change makes it unverified.
hrun sed -i 's/^docker-version=.*/docker-version=0.0.0-test/' "$p_record"
installer p-check-docker 0 status --answers "${stage}/answers/p.env"
expect_output "Docker's version changed" "under Docker 0.0.0-test, which has since changed to"
hrun jq -e '.managedProxy | .clientAddresses == "revalidate" and .clientAddressesReason == "docker-version"' "$p_report" >/dev/null ||
  fail "P's report does not ask for the check again after Docker's version changed."
hrun sed -i 's/^listen-interface=.*/listen-interface=test0/' "$p_record"
installer p-check-interface 0 status --answers "${stage}/answers/p.env"
expect_output "the interface changed" "no longer holds, as LISTEN_ADDRESS is on another interface, or no longer this host's"
hrun jq -e '.managedProxy | .clientAddresses == "unverified" and .clientAddressesReason == "listen-interface"' "$p_report" >/dev/null ||
  fail "P's report does not say the check no longer holds after the interface changed."
docker rm --force "${project}-check-source" >/dev/null
pass "Docker's version changing asks for the check again, and a networking change makes client addresses unverified, in status and the report"

# Renewal, with no restart: the routing service replaces each certificate before it expires, and serves
# the new one as it is.
p_serial() {
  hrun sh -c 'openssl s_client -connect "$1:443" -servername "$2" </dev/null 2>/dev/null | openssl x509 -noout -serial 2>/dev/null' \
    serial "$managed_ip" "$1"
}
p_started="$(docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$p_routing")"
first_serial="$(p_serial "${p}.installer.test")"
[[ "$first_serial" == serial=* ]] || fail "P's listener presented no certificate."
renewed=""
for _ in $(seq 1 $((pebble_validity / 2 + 30))); do
  renewed="$(p_serial "${p}.installer.test")"
  [[ "$renewed" == serial=* && "$renewed" != "$first_serial" ]] && break
  sleep 2
done
[[ "$renewed" != "$first_serial" ]] || fail "P's certificate was not renewed within its ${pebble_validity}-second lifetime."
[[ "$(docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$p_routing")" == "$p_started" ]] ||
  fail "P's routing service restarted to renew."
docker run --rm --network none "${label[@]}" -v "ekklesia-${p}_acme-data:/data:ro" --entrypoint grep "$postgres_image" \
  -q '"msg":"certificate renewed successfully"' /data/ekklesia/certificate-events.log ||
  fail "P's routing service recorded no renewal."
pass "the routing service renews P's certificates before they expire, and serves the new ones without a restart"

# Expiry never weakens TLS (§6): with the CA gone, a certificate expires and stays in service as it
# is; the sites are never served over plain HTTP, or with another certificate, instead.
docker stop --time 5 "${project}-pebble" >/dev/null
expired=""
for _ in $(seq 1 $((pebble_validity + 30))); do
  if hrun sh -c 'openssl s_client -connect "$1:443" -servername "$2" </dev/null 2>/dev/null | openssl x509 -noout -checkend 0 >/dev/null 2>&1' \
    check "$managed_ip" "${p}.installer.test"; then
    sleep 2
  else
    expired=1
    break
  fi
done
[[ -n "$expired" ]] || fail "P's certificate did not expire with the CA gone."
[[ "$(p_serial "${p}.installer.test")" == serial=* ]] || fail "P's listener stopped presenting its expired certificate."
code="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 10 \
  --cacert "${managed_src}/deploy/acme-endpoint.test/public-roots.pem" --resolve "${p}.installer.test:443:${managed_ip}" \
  "https://${p}.installer.test/" || true)"
[[ "$code" == 000 ]] || fail "a client verifying P's expired certificate was answered (${code})."
redirect="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 5 -H "Host: ${p}.installer.test" "http://${managed_ip}/" || true)"
[[ "$redirect" == "308 https://${p}.installer.test/" ]] || fail "with its certificate expired, port 80 answered ${redirect}, not a redirect."
installer p-expired-status 0 status --answers "${stage}/answers/p.env"
expect_output "P expired" "${p}.installer.test: EXPIRED on"
expect_output "P expired" "${p}.installer.test: its last attempt failed: the CA could not be reached from this host."
pass "with the CA gone, P's certificate expires and stays in service as it is, port 80 still redirects, and status says EXPIRED and why"

# The hourly task (S3b-2b): `maintenance certificates`, which an installation without backups runs from
# its operator's timer, reports each failed renewal once, as it occurs, and the expired certificate.
installer p-maintenance 1 maintenance certificates --answers "${stage}/answers/p.env"
expect_output "P maintenance" "${p}.installer.test: an attempt at"
expect_output "P maintenance" "failed: the CA could not be reached from this host."
expect_output "P maintenance" "Public certificates need the operator: see above."
hrun jq -e '[.managedProxy.sites[] | select(.state == "expired" and .lastFailure.reason == "ca-unreachable")] | length >= 1' \
  "$p_report" >/dev/null || fail "P's report does not say the expired certificate and why its renewal failed."
pass "the hourly task reports P's failed renewals as they occur, and its expired certificate, in its output and Doctor's report"
harness_checkout="${stage}/src"

# --- Networking: the managed proxy's DNS-01 (CERTIFICATES=dns-01; ADR 0112, slice S3b-3) ----------

step "The managed proxy with DNS-01 (ADR 0112): private mode, a delegated challenge zone, the token's checks and replacement, the production build"
# Nothing here reaches Cloudflare, Let's Encrypt or a real domain (§9). Q is installed from a second test
# source, whose ACME endpoint names a second Pebble and the test DNS server, and whose DNS build
# (deploy/caddy-dns) adds the suite's TEST-ONLY provider (tests/fixtures/caddy-dns-test) instead of
# Cloudflare's: it is configured exactly as Cloudflare's is, with the token read through {file.*}, and
# sends RFC 2136 updates signed with the token as a TSIG key's secret. The test DNS server is BIND,
# pinned by digest; Pebble resolves the challenges through it. The production build, with Cloudflare's
# module, is built from the commit under test and checked offline at the end.
bind_image="internetsystemsconsortium/bind9:9.20@sha256:978201d91548ec63c3b1c1befd5e6a3c9fa127f79f9058fd82d8e3493fe90ce1"
q_hosts="${q}.installer.test storage.${q}.installer.test"
q_routing="ekklesia-${q}-routing-1"
dns_files="${stage}/dns"
dns_src="${stage}/dns-src"
challenge_domain=challenges.test

# P is done. Its routing service is stopped, as an operator may stop it, and its record still claims
# its address: an installation's LISTEN_ADDRESS is its own (ADR 0112 §2), so Q is refused it below, and
# is given a second address of this host.
docker stop --time 10 "$p_routing" >/dev/null || fail "P's routing service could not be stopped."
# add_listen_address <address>: a TEST-ONLY address of this host for a managed proxy after P's, on the
# loopback interface: no other machine sees it, and cleanup removes it.
add_listen_address() {
  [[ "$(hrun ip -o -4 addr show)" != *" inet $1/"* ]] || fail "$1 is already an address of this host."
  docker run --rm --network host --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint ip "$harness_image" \
    addr add "$1/32" dev lo || fail "$1 could not be added to this host's loopback interface."
  listen_addresses+=("$1")
}
# add_own_network <address> <interface>: an address on a network of its own, as a church's server has one:
# what is asked of everyone on it, multicast, reaches nothing but this host. It is a cable with both ends
# here: a bridge that nothing is connected to has no carrier, and programs don't see its address.
add_own_network() {
  [[ "$(hrun ip -o -4 addr show)" != *" inet $1/"* ]] || fail "$1 is already an address of this host."
  docker run --rm --network host --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint sh "$harness_image" \
    -ec 'ip link add "$2" type veth peer name "$2-far"; ip addr add "$1/24" dev "$2"
      ip link set "$2-far" up; ip link set "$2" up' network "$1" "$2" ||
    fail "the network of $1 could not be made on this host."
  own_networks+=("$2")
}
q_ip=10.254.0.21
add_listen_address "$q_ip"

# dns_secret: a TEST-ONLY TSIG secret whose base64 is also of a Cloudflare token's form: 33 random
# bytes (so no padding), drawn again until neither + nor / is in it.
dns_secret() {
  local secret
  for _ in $(seq 1 200); do
    secret="$(openssl rand -base64 33)"
    if [[ "$secret" =~ ^[A-Za-z0-9]{44}$ ]]; then
      printf '%s' "$secret"
      return 0
    fi
  done
  return 1
}
q_token="$(dns_secret)" && q_refused_token="$(dns_secret)" || fail "no TEST-ONLY TSIG secret of a token's form was drawn."
dns_admin="$(openssl rand -base64 32)"
hrun install -d -m 755 "$dns_files"
{
  printf 'key "ekklesia-test" { algorithm hmac-sha256; secret "%s"; };\n' "$q_token"
  printf 'key "suite-admin" { algorithm hmac-sha256; secret "%s"; };\n' "$dns_admin"
  printf 'options { directory "/var/cache/bind"; listen-on { any; }; listen-on-v6 { none; }; allow-query { any; };\n'
  # Recursion, so that Pebble's lookup follows a host name's CNAME into the challenge zone.
  printf '  recursion yes; allow-recursion { any; }; dnssec-validation no; };\n'
  # The token may write TXT records in the challenge zone alone: the host names' zone is the suite's.
  printf 'zone "installer.test" { type primary; file "/var/lib/bind/installer.test.zone"; update-policy { grant suite-admin zonesub ANY; }; };\n'
  printf 'zone "%s" { type primary; file "/var/lib/bind/challenges.zone"; update-policy { grant ekklesia-test zonesub TXT; }; };\n' "$challenge_domain"
} | hrun sh -c 'umask 022; cat >"$1"' put "${dns_files}/named.conf"
# Q's host name is delegated from the start; its storage name not yet, as an operator who has not added
# that CNAME would have it.
printf '$TTL 1\n@ IN SOA ns.installer.test. hostmaster.installer.test. 1 60 60 60 1\n@ IN NS ns.installer.test.\nns IN A 127.0.0.1\n_acme-challenge.%s IN CNAME _acme-challenge.%s.installer.test.%s.\n' \
  "$q" "$q" "$challenge_domain" | hrun sh -c 'umask 022; cat >"$1"' put "${dns_files}/installer.test.zone"
printf '$TTL 1\n@ IN SOA ns.installer.test. hostmaster.installer.test. 1 60 60 60 1\n@ IN NS ns.installer.test.\n' |
  hrun sh -c 'umask 022; cat >"$1"' put "${dns_files}/challenges.zone"
docker run -d --name "${project}-bind" "${label[@]}" --network "$acme_network" \
  -p "${managed_ip}:5353:53/udp" -p "${managed_ip}:5353:53/tcp" -v "${dns_files}:/suite:ro" --entrypoint sh "$bind_image" \
  -c 'cp /suite/*.zone /var/lib/bind/ && chown -R bind:bind /var/lib/bind && exec named -u bind -f -c /suite/named.conf' \
  >/dev/null || fail "the test DNS server could not be started."
for _ in $(seq 1 30); do
  [[ -n "$(docker exec "${project}-bind" dig +short @127.0.0.1 SOA "$challenge_domain" 2>/dev/null)" ]] && break
  sleep 1
done
[[ -n "$(docker exec "${project}-bind" dig +short @127.0.0.1 SOA "$challenge_domain" 2>/dev/null)" ]] ||
  fail "the test DNS server does not answer for ${challenge_domain}."
bind_ip="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${acme_network}\").IPAddress}}" "${project}-bind")"
# challenge_cname <host name>: the operator's delegation of the host name's challenge.
challenge_cname() {
  printf 'server 127.0.0.1 53\nzone installer.test\nupdate add _acme-challenge.%s. 1 CNAME _acme-challenge.%s.%s.\nsend\n' \
    "$1" "$1" "$challenge_domain" | docker exec -i "${project}-bind" nsupdate -y "hmac-sha256:suite-admin:${dns_admin}"
}
docker run -d --name "${project}-pebble-dns" "${label[@]}" --network "$acme_network" \
  -p "${managed_ip}:14001:14000" -p "${managed_ip}:15001:15000" \
  -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -v "${acme_files}:/acme:ro" "$pebble_image" \
  -config /acme/pebble.json -dnsserver "${bind_ip}:53" >/dev/null || fail "the second Pebble could not be started."
for _ in $(seq 1 60); do
  hrun curl -sf --noproxy '*' --cacert "${acme_files}/directory-ca.crt" -o "${dns_files}/public-root.pem" \
    "https://${managed_ip}:15001/roots/0" && break
  sleep 1
done
hrun grep -q 'BEGIN CERTIFICATE' "${dns_files}/public-root.pem" || fail "the second Pebble's TEST-ONLY issuing root could not be read."

# The test source: the commit under test, and one more commit. Its ACME endpoint names the second
# Pebble and the test DNS server, which Caddy looks the zones up with; its DNS build adds the test
# provider, given the address the routing service reaches the test DNS server at.
hrun cp -a "${stage}/src" "$dns_src"
hrun install -d -m 755 "${dns_src}/deploy/acme-endpoint.test"
hrun cp "${acme_files}/directory-ca.crt" "${dns_src}/deploy/acme-endpoint.test/directory-roots.pem"
hrun cp "${dns_files}/public-root.pem" "${dns_src}/deploy/acme-endpoint.test/public-roots.pem"
printf '%s\n' "# TEST-ONLY: the installer suite's test source (scripts/test-installer.sh), never a release's." \
  "directory=https://${managed_ip}:14001/dir" "issuer=CN=Pebble Intermediate CA*" \
  "directory-roots=deploy/acme-endpoint.test/directory-roots.pem" \
  "public-roots=deploy/acme-endpoint.test/public-roots.pem" "renew-interval=10s" "dns-resolvers=${managed_ip}:5353" |
  hrun sh -c 'umask 022; cat >"$1"' put "${dns_src}/deploy/acme-endpoint.conf"
hrun sh -c 'cd "$1/deploy/caddy-dns" && rm -- go.mod go.sum main.go modules && cp -R "$1/tests/fixtures/caddy-dns-test/." .' \
  swap "$dns_src" || fail "the test source's DNS build could not be given the test provider."
printf 'package ekklesiatest\n\n// TEST-ONLY: written by scripts/test-installer.sh.\nconst (\n\tserver  = "%s:5353"\n\tkeyName = "ekklesia-test."\n)\n' \
  "$managed_ip" | hrun sh -c 'umask 022; cat >"$1"' put "${dns_src}/deploy/caddy-dns/ekklesiatest/server.go"
hrun git -c safe.directory="$dns_src" -C "$dns_src" add -A
hrun git -c safe.directory="$dns_src" -C "$dns_src" -c user.name=test -c user.email=test@installer.test \
  commit --quiet -m "TEST-ONLY: the ACME endpoint names Pebble, and the DNS build adds the test provider"
harness_checkout="$dns_src"

# The tokens: Q's, one the test DNS server refuses, one others can read, and one of no token's form.
hrun sh -c 'cd "$1" && umask 077 && printf "%s\n" "$2" >q-token && printf "%s\n" "$3" >q-token-refused &&
  printf "not a token\n" >q-token-malformed && umask 022 && printf "%s\n" "$2" >q-token-readable' \
  tokens "$dns_files" "$q_token" "$q_refused_token"
q_answers() { # q_answers <token file> [<LISTEN_ADDRESS>]
  answers_for "$q" "PROXY=caddy"$'\n'"CERTIFICATES=dns-01"$'\n'"LISTEN_ADDRESS=${2:-$q_ip}"$'\n'"PRIVATE=yes"$'\n'"DNS_PROVIDER=cloudflare"$'\n'"DNS_CHALLENGE_DOMAIN=${challenge_domain}"$'\n'"DNS_TOKEN_FILE=${dns_files}/$1"$'\n'
}
for token in q-token q-token-refused q-token-malformed q-token-readable; do
  q_answers "$token" | put "${stage}/answers/${token/token/answers}.env"
done
q_answers q-token "$managed_ip" | put "${stage}/answers/q-answers-shared.env"
# q_diagnose: before Q's certificates fail a check, what the suite could not see in its last lines: the
# managed proxy's section of the last status, and the routing service's last warnings and errors, either
# token masked.
q_diagnose() {
  local logs
  echo "test-installer: Q's managed proxy, as its last status shows it:" >&2
  sed -n '/^Managed proxy:/,/^$/p' <<<"$output" >&2
  logs="$(docker logs --tail 300 "$q_routing" 2>&1 || true)"
  echo "test-installer: the last warnings and errors of Q's routing service:" >&2
  grep -E '"level":"(warn|error)"' <<<"$logs" | tail -n 15 | cut -c1-700 |
    sed -e "s/${q_token}/<token>/g" -e "s/${q_refused_token}/<token>/g" >&2 || true
}
# q_token_absent <description>: no output of the last run holds either token.
q_token_absent() {
  if grep -qF -e "$q_token" -e "$q_refused_token" <<<"$output"; then fail "$1 repeated a token."; fi
}

installer q-readable 1 install --answers "${stage}/answers/q-answers-readable.env"
expect_output "a token others can read" "must be 600 or stricter"
q_token_absent "the refusal of a token others can read"
hrun test ! -e "${etc_root}/${q}" || fail "a refused DNS-01 install made a directory."
pass "a token file others can read is refused before anything is made, and the refusal never repeats it"

installer q-shared 1 install --answers "${stage}/answers/q-answers-shared.env"
expect_output "P's address" "${managed_ip} already serves ports 80 and 443 for ${p} under ${etc_root}; two installations cannot share LISTEN_ADDRESS."
hrun test ! -e "${etc_root}/${q}" || fail "an install refused P's address made a directory."
pass "an address another installation records as its LISTEN_ADDRESS is refused, with that installation's routing service stopped, before anything is made"

# Q, its owner pending: in private mode, its certificates come through DNS-01, its storage name's first
# attempt failing as long as that name's CNAME is missing.
installer q-install 3 install --answers "${stage}/answers/q-answers.env"
q_token_absent "Q's install"
expect_output "Q" "ingress: the managed proxy, published on ${q_ip} ports 80 and 443 alone, answering nothing until publish (DNS-01)"
expect_output "Q" "Building the routing service's Caddy with its DNS provider's module"
expect_output "Q" "The DNS token is stored, root's and readable by root alone, in ${etc_root}/${q}/routing/dns/token"
expect_output "Q" "Not checked: what the token may change"
expect_output "Q" "Closed until the initial owner exists: nothing answers on port 80 or 443; the certificates come through DNS-01."
expect_output "Q" "DNS-01 through cloudflare: the routing service runs its recorded build, ekklesia-${q}-routing-dns:"
expect_output "Q" "challenges delegated to ${challenge_domain}."
for _ in $(seq 1 45); do
  installer q-status 0 status --answers "${stage}/answers/q-answers.env"
  grep -qF "storage.${q}.installer.test: its last attempt failed: the CA did not find the challenge's TXT record" <<<"$output" &&
    grep -qF " ${q}.installer.test: valid until" <<<"$output" && break
  sleep 2
done
expect_output "Q's status" "Managed proxy: on ${q_ip}, TCP ports 80 and 443: closed until publish (DNS-01: nothing answers)"
grep -qF " ${q}.installer.test: valid until" <<<"$output" || q_diagnose
expect_output "Q's status" " ${q}.installer.test: valid until"
expect_output "Q's status" "storage.${q}.installer.test: its last attempt failed: the CA did not find the challenge's TXT record: check that the token reaches the zone, and that _acme-challenge.<host name> is a CNAME to _acme-challenge.<host name>.${challenge_domain}."
pass "Q, its owner pending, exits 3; its host name's certificate comes through the delegated challenge zone, and its storage name's missing CNAME is named in plain words"

# Before publish: nothing answers on either port, and the routing service alone publishes, exactly as P's.
for name in $q_hosts; do
  code="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: ${name}" "http://${q_ip}/" || true)"
  [[ "$code" == 000 ]] || fail "before publish, port 80 answered ${name} with ${code}."
  if hrun curl -sk --noproxy '*' -o /dev/null --max-time 5 --resolve "${name}:443:${q_ip}" "https://${name}/"; then
    fail "before publish, something answered HTTPS for ${name} on 443."
  fi
done
[[ "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$q_routing")" == \
  "{\"443/tcp\":[{\"HostIp\":\"${q_ip}\",\"HostPort\":\"443\"}],\"80/tcp\":[{\"HostIp\":\"${q_ip}\",\"HostPort\":\"80\"}]}" ]] ||
  fail "Q's routing service publishes $(docker inspect --format '{{json .HostConfig.PortBindings}}' "$q_routing")."
q_facts="$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.SecurityOpt}}' "$q_routing")"
[[ "$q_facts" =~ ^true\ \[ALL\]\ \[(CAP_)?NET_BIND_SERVICE\]\ \[no-new-privileges:true\]$ ]] ||
  fail "Q's routing service is not read-only, with only its binary's capability: ${q_facts}."
# The build it runs is the one recorded, from the test source's tree, listing exactly the test provider.
q_build="$(docker inspect --format '{{.Config.Image}}' "$q_routing")"
q_tree="$(hrun git -c safe.directory="$dns_src" -C "$dns_src" rev-parse 'HEAD:deploy/caddy-dns')"
[[ "$q_build" == "ekklesia-${q}-routing-dns:${q_tree:0:12}" ]] || fail "Q's routing service runs ${q_build}, not its DNS build."
modules="$(docker run --rm --network none "${label[@]}" --entrypoint caddy "$q_build" list-modules --skip-standard)"
[[ "$(grep -E '^[a-z0-9_]+(\.[a-z0-9_]+)+$' <<<"$modules")" == dns.providers.ekklesiatest ]] || fail "Q's DNS build lists other modules."
hrun jq -e --arg image "$q_build" --arg id "$(docker inspect --format '{{.Image}}' "$q_routing")" --arg tree "$q_tree" \
  --arg golang "$(sed -n 's/^FROM \(golang:[^[:space:]]*\) AS build$/\1/p' deploy/caddy-dns/Dockerfile)" \
  '.composition.routingBuild == {directory: "deploy/caddy-dns", tree: $tree, image: $image, imageId: $id} and
    (.composition.dependencyImages | index($golang) != null)' "${state_root}/${q}/installation.json" >/dev/null ||
  fail "Q's installation record does not name its DNS build, or the build's Go toolchain."
pass "before publish, nothing answers on Q's ports 80 and 443; its routing service runs the recorded DNS build, read-only, with its binary's one capability"

# The token: root's and 400 in a 700 directory, read-only in the routing service alone, and nowhere else.
[[ "$(hrun stat -c '%u %a' "${etc_root}/${q}/routing/dns" "${etc_root}/${q}/routing/dns/token")" == $'0 700\n0 400' ]] ||
  fail "Q's stored token is not root's, 400, in a directory of mode 700."
hrun cmp -s "${dns_files}/q-token" "${etc_root}/${q}/routing/dns/token" || fail "Q's stored token is not the one given."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${q}"); do
  mounts="$(docker inspect --format '{{range .Mounts}}{{.Source}}>{{.Destination}}:{{.RW}} {{end}}' "$id")"
  if [[ "$(docker inspect --format '{{.Name}}' "$id")" == "/${q_routing}" ]]; then
    [[ "$mounts" == *"${etc_root}/${q}/routing/dns>/run/ekklesia-dns:false "* ]] ||
      fail "Q's routing service does not read its token's directory read-only: ${mounts}."
  else
    [[ "$mounts" != *"/routing/dns"* && "$mounts" != *"/run/ekklesia-dns"* ]] ||
      fail "$(docker inspect --format '{{.Name}}' "$id") is given Q's DNS token: ${mounts}."
  fi
  ! output_has_text "$q_token" docker inspect "$id" && ! output_has_text "$q_refused_token" docker inspect "$id" ||
    fail "$(docker inspect --format '{{.Name}}' "$id")'s configuration holds a token."
done
! output_has_text "$q_token" docker logs "$q_routing" || fail "Q's routing service logged its token."
! docker run --rm --network none "${label[@]}" -v "ekklesia-${q}_acme-data:/data:ro" --entrypoint grep "$postgres_image" \
  -rqF "$q_token" /data || fail "Q's ACME volume holds its token."
[[ "$(hrun grep -rlF "$q_token" "${etc_root}/${q}" "${state_root}/${q}")" == "${etc_root}/${q}/routing/dns/token" ]] ||
  fail "Q's token is written somewhere other than its own file."
pass "Q's token is root's and 400 in a 700 directory, read-only in the routing service alone, and in no configuration, log, ACME state or record"

# A replacement of no token's form changes nothing (§5).
q_before="$(instance_state "$q")"
installer q-malformed 1 install --answers "${stage}/answers/q-answers-malformed.env"
expect_output "a malformed token" "not one line holding a Cloudflare API token"
diff <(printf '%s\n' "$q_before") <(printf '%s\n' "$(instance_state "$q")") >&2 ||
  fail "a refused replacement of Q's token changed something."
hrun cmp -s "${dns_files}/q-token" "${etc_root}/${q}/routing/dns/token" || fail "a refused replacement changed Q's stored token."
pass "a replacement token of no token's form is refused, and the stored token, the certificates and the running service stay exactly as they were"

# A token of the right form that the provider refuses (§5): stored, and the routing service started
# again with it; the certificate it holds is kept, and the storage name's next attempt fails, named at
# once (§6).
q_started="$(docker inspect --format '{{.State.StartedAt}}' "$q_routing")"
installer q-refused 3 install --answers "${stage}/answers/q-answers-refused.env"
q_token_absent "the replacement"
expect_output "a replaced token" "The DNS token is stored, root's and readable by root alone"
[[ "$(docker inspect --format '{{.State.StartedAt}}' "$q_routing")" != "$q_started" ]] ||
  fail "Q's routing service was not started again with its new token."
hrun cmp -s "${dns_files}/q-token-refused" "${etc_root}/${q}/routing/dns/token" || fail "Q's token was not replaced."
for _ in $(seq 1 45); do
  installer q-refused-status 0 status --answers "${stage}/answers/q-answers-refused.env"
  grep -qF "storage.${q}.installer.test: its last attempt failed: the DNS provider refused" <<<"$output" && break
  sleep 2
done
expect_output "Q's refused token" "storage.${q}.installer.test: its last attempt failed: the DNS provider refused the challenge's record, or could not be reached: check the token (DNS_TOKEN_FILE), that it may edit the zone, and that Cloudflare's API is reachable from this host."
grep -qE "^ +${q}\.installer\.test: (valid until|EXPIRED on)" <<<"$output" || fail "Q's host name's certificate was not kept."
q_token_absent "Q's status"
pass "a token the provider refuses replaces the stored one and restarts the routing service; the certificate it holds is kept, and the next attempt's failure is named at once"

# Publish, with the corrected token and the storage name's CNAME added: the token is replaced again,
# and both certificates come through before anything opens.
challenge_cname "storage.${q}.installer.test" || fail "the storage name's CNAME could not be added."
q_started="$(docker inspect --format '{{.State.StartedAt}}' "$q_routing")"
q_password="$(openssl rand -hex 24)"
installer_with_password q-publish 0 "$q_password" install --answers "${stage}/answers/q-answers.env"
q_token_absent "Q's publish"
expect_output "Q published" "The DNS token is stored, root's and readable by root alone"
[[ "$(docker inspect --format '{{.State.StartedAt}}' "$q_routing")" != "$q_started" ]] ||
  fail "Q's routing service was not started again with its corrected token."
hrun cmp -s "${dns_files}/q-token" "${etc_root}/${q}/routing/dns/token" || fail "Q's corrected token was not stored."
expect_output "Q published" "The certificates as the routing service stored them, checked by name, chain, issuer and date:"
expect_output "Q published" "Local readiness: verified through the listener, by the installation's host names."
expect_output "Q published" "The sites are open on ${q_ip}, ports 80 and 443."
for name in $q_hosts; do
  redirect="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 5 -H "Host: ${name}" "http://${q_ip}/" || true)"
  [[ "$redirect" == "308 https://${name}/" ]] || fail "port 80 answered ${name} with ${redirect}, not a redirect to HTTPS."
done
q_served() {
  hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{http_version}' --max-time 10 \
    --cacert "${dns_src}/deploy/acme-endpoint.test/public-roots.pem" --resolve "$1:443:${q_ip}" \
    "https://$1/api/v1/health/ready" || true
}
[[ "$(q_served "${q}.installer.test")" == "200 2" ]] ||
  fail "Q's API through the listener answered $(q_served "${q}.installer.test"), not 200 over HTTP/2."
# The storage name's certificate verifies too: object storage answers, whatever it says to a bare request.
[[ "$(q_served "storage.${q}.installer.test")" =~ ^[1-5][0-9][0-9]\ 2$ ]] ||
  fail "Q's storage name through the listener answered $(q_served "storage.${q}.installer.test") over a verified connection."
for _ in $(seq 1 30); do
  installer q-published-status 0 status --answers "${stage}/answers/q-answers.env"
  grep -qF "its last attempt failed" <<<"$output" || break
  sleep 2
done
! grep -qF "its last attempt failed" <<<"$output" || fail "Q's status still names a failed attempt once both certificates were obtained."
pass "with the corrected token and the CNAME added, publish waits for both certificates and serves Q's sites over HTTP/2 with the second Pebble's chain verified; the failures are cleared"

# A re-run changes nothing, and restarts nothing: the token given again is the one stored.
q_before="$(instance_state "$q")"
installer q-again 0 install --answers "${stage}/answers/q-answers.env"
expect_verified_again "Q again" "doctor"
diff <(printf '%s\n' "$q_before") <(printf '%s\n' "$(instance_state "$q")") >&2 || fail "Q's re-run changed something."
pass "a re-run of Q, its token given again, verifies every step again and changes nothing"

# Renewal through DNS-01, with no restart.
q_serial() {
  hrun sh -c 'openssl s_client -connect "$1:443" -servername "$2" </dev/null 2>/dev/null | openssl x509 -noout -serial 2>/dev/null' \
    serial "$q_ip" "$1"
}
q_started="$(docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$q_routing")"
first_serial="$(q_serial "${q}.installer.test")"
[[ "$first_serial" == serial=* ]] || fail "Q's listener presented no certificate."
renewed=""
for _ in $(seq 1 $((pebble_validity / 2 + 30))); do
  renewed="$(q_serial "${q}.installer.test")"
  [[ "$renewed" == serial=* && "$renewed" != "$first_serial" ]] && break
  sleep 2
done
[[ "$renewed" != "$first_serial" ]] || fail "Q's certificate was not renewed within its ${pebble_validity}-second lifetime."
[[ "$(docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$q_routing")" == "$q_started" ]] ||
  fail "Q's routing service restarted to renew."
[[ "$(q_served "${q}.installer.test")" == "200 2" ]] || fail "Q's API answered $(q_served "${q}.installer.test") after the renewal."
pass "the routing service renews Q's certificates through DNS-01, and serves the new ones without a restart"
harness_checkout="${stage}/src"
docker rm --force "${project}-pebble-dns" "${project}-bind" >/dev/null

# The production build, as the installer builds it for an operator: Caddy's pinned version with
# Cloudflare's module alone, its binary's one capability, and {file.*} resolved in the token's field
# (§5, §9). Offline: no network at all, so the token, a dummy of the right form, reaches nobody.
dns_production="${project}:dns-production"
DOCKER_BUILDKIT=1 docker build --quiet --label "${EKKLESIA_CI_LABEL}=${project}" --tag "$dns_production" deploy/caddy-dns >/dev/null ||
  fail "the production DNS build (deploy/caddy-dns) could not be made."
modules="$(docker run --rm --network none "${label[@]}" --entrypoint caddy "$dns_production" list-modules --skip-standard)"
[[ "$(grep -E '^[a-z0-9_]+(\.[a-z0-9_]+)+$' <<<"$modules")" == dns.providers.cloudflare ]] || fail "the production DNS build lists other modules."
caddy_version="${managed_caddy_image#caddy:}"
[[ "$(docker run --rm --network none "${label[@]}" --entrypoint caddy "$dns_production" version)" == "v${caddy_version%%-*} "* ]] ||
  fail "the production DNS build is not Caddy ${caddy_version%%-*}."
[[ "$(docker run --rm --network none "${label[@]}" --entrypoint getcap "$dns_production" /usr/bin/caddy)" == "/usr/bin/caddy cap_net_bind_service=ep" ]] ||
  fail "the production DNS build's binary lacks its one capability."
[[ "$(docker image inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}} {{.Config.User}} {{.Config.WorkingDir}}' "$dns_production")" == \
  "$(docker image inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}} {{.Config.User}} {{.Config.WorkingDir}}' "$managed_caddy_image")" ]] ||
  fail "the production DNS build runs otherwise than the pinned Caddy image."
dummy_token="TESTONLY$(openssl rand -hex 16)"
hrun sh -c 'cd "$1" && umask 077 && mkdir production malformed && printf "%s\n" "$2" >production/token &&
  printf "TESTONLY-short\n" >malformed/token && umask 022 &&
  printf "%s\n" "{\"admin\": {\"disabled\": true}, \"logging\": {\"logs\": {\"default\": {\"level\": \"DEBUG\"}}},
  \"storage\": {\"module\": \"file_system\", \"root\": \"/tmp/caddy\"},
  \"apps\": {\"tls\": {\"certificates\": {\"automate\": [\"dns-check.installer.test\"]}, \"automation\": {\"policies\": [{
    \"subjects\": [\"dns-check.installer.test\"], \"issuers\": [{\"module\": \"acme\", \"ca\": \"https://acme.installer.test/directory\",
    \"challenges\": {\"http\": {\"disabled\": true}, \"tls-alpn\": {\"disabled\": true},
      \"dns\": {\"provider\": {\"name\": \"cloudflare\", \"api_token\": \"{file./run/ekklesia-dns/token}\"}}}}]}]}}}}" >production.json' \
  production "$dns_files" "$dummy_token"
docker run -d --name "${project}-dns-production" "${label[@]}" --network none --read-only --tmpfs /tmp \
  -v "${dns_files}/production:/run/ekklesia-dns:ro" -v "${dns_files}/production.json:/etc/ekklesia-dns.json:ro" \
  --entrypoint caddy "$dns_production" run --config /etc/ekklesia-dns.json >/dev/null ||
  fail "the production DNS build could not be started."
for _ in $(seq 1 30); do
  output_has_text dns-check.installer.test docker logs "${project}-dns-production" && break
  sleep 1
done
[[ "$(docker inspect --format '{{.State.Running}}' "${project}-dns-production")" == true ]] || {
  docker logs "${project}-dns-production" 2>&1 | tail -n 20 >&2
  fail "the production DNS build did not start with a dummy token of the right form."
}
output_has_text dns-check.installer.test docker logs "${project}-dns-production" ||
  fail "the production DNS build did not begin to obtain a certificate."
! output_has_text "$dummy_token" docker logs "${project}-dns-production" || fail "the production DNS build logged its token."
docker rm --force "${project}-dns-production" >/dev/null
# A token of the wrong form stops Caddy from starting at all: why the installer checks the form first.
if timeout 60 docker run --rm --network none "${label[@]}" --read-only --tmpfs /tmp \
  -v "${dns_files}/malformed:/run/ekklesia-dns:ro" -v "${dns_files}/production.json:/etc/ekklesia-dns.json:ro" \
  --entrypoint caddy "$dns_production" run --config /etc/ekklesia-dns.json >/dev/null 2>&1; then
  fail "the production DNS build started with a token of the wrong form."
fi
docker image rm --force "$dns_production" >/dev/null
pass "the production DNS build is Caddy ${caddy_version%%-*} with Cloudflare's module alone and its binary's one capability; it reads a dummy token through {file.*}, never logs it, and refuses to start with one of the wrong form"

# --- Networking: the managed proxy's own site CA (CERTIFICATES=private-ca; ADR 0112 §3a, slice S3b-4) ---

step "The managed proxy with its own site CA (ADR 0112 §3a): private mode, name-constrained, exported with its fingerprint, renewed"
# Nothing here reaches any CA: V is installed from the commit under test, whose ACME endpoint is Let's
# Encrypt's, and private-ca configures no issuer at all. V answers for its own host names on its network
# (ANNOUNCE=yes, ADR 0135 §6), and no DNS server knows them: every request below names LISTEN_ADDRESS
# itself, and the names are asked of the network by the program V answers with. Another machine asking,
# with the programs its system has, is beyond one host.
harness_checkout="${stage}/src"
v_name="${v}.local"
v_hosts="${v}-files.local ${v_name}"
v_routing="ekklesia-${v}-routing-1"
v_site_ca="${etc_root}/${v}/routing/site-ca"
v_site="${etc_root}/${v}/routing/site"
# Q keeps its address, and P its own: V is given a third, on a network (Q's section), as multicast needs.
v_ip=10.254.1.22
v_interface="ek$((RANDOM % 10000))v"
add_own_network "$v_ip" "$v_interface"
v_network() { # v_network <name...>: who answers for each name on V's network
  docker run --rm --network host --read-only --cap-drop ALL "${label[@]}" -v "${harness_checkout}/deploy/scripts:/scripts:ro" \
    --entrypoint node "$(image_of "$v")" /scripts/announce-names.mjs ask "$v_ip" "$@"
}
v_answers() { # v_answers <PRIVATE> [<CERTIFICATES> [<another line>]]
  # A public path is authorized as an operator would, so that only CERTIFICATES can refuse it.
  local public=""
  [[ "$1" != no ]] || public="PUBLIC_HOSTNAMES=${v_hosts}"$'\n'
  answers_for "$v" "PROXY=caddy"$'\n'"CERTIFICATES=${2:-private-ca}"$'\n'"LISTEN_ADDRESS=${v_ip}"$'\n'"PRIVATE=$1"$'\n'"${3:-}${public}" |
    sed "s/^HOSTNAME=.*/HOSTNAME=${v_name}/; s/^STORAGE_HOSTNAME=.*/STORAGE_HOSTNAME=${v}-files.local/"
}
v_answers yes private-ca ANNOUNCE=yes$'\n' | put "${stage}/answers/v.env"
v_answers no | put "${stage}/answers/v-public.env"
v_answers yes dns-01 | put "${stage}/answers/v-dns.env"

installer v-public 1 install --answers "${stage}/answers/v-public.env"
expect_output "private-ca on a public path" "CERTIFICATES=private-ca is for private installations alone (PRIVATE=yes, ADR 0112 §3a)"
hrun test ! -e "${etc_root}/${v}" || fail "a refused private-ca install made a directory."
pass "private-ca is refused on a public path, before anything is made"

installer v-install 3 install --answers "${stage}/answers/v.env"
expect_output "V" "ingress: the managed proxy, published on ${v_ip} ports 80 and 443 alone, answering nothing until publish (private-ca)"
expect_output "V" "The site CA was made, for the installation's host names alone (ADR 0112 §3a)."
expect_output "V" "site: in place. The sites are not published yet; the routing service serves it from publish on."
expect_output "V" "Closed until the initial owner exists: nothing answers on port 80 or 443."
expect_output "V" "The site certificate, from the site CA:"
v_fingerprint="$(hrun openssl x509 -noout -fingerprint -sha256 -in "${v_site_ca}/ca.crt" | sed 's/^[^=]*=//')"
[[ "$v_fingerprint" =~ ^([0-9A-F]{2}:){31}[0-9A-F]{2}$ ]] || fail "V's site CA has no fingerprint."
expect_output "V" "SHA-256 fingerprint ${v_fingerprint}."
for name in $v_hosts; do expect_output "V" " ${name}: valid until"; done
# The site CA: its own, critically constrained to exactly V's host names, its key root's alone.
v_text="$(hrun openssl x509 -noout -text -in "${v_site_ca}/ca.crt")"
# Named for its host name, cut at its end behind "..." to the 64 characters a certificate's name
# holds: CI's instance names are long enough to need it.
v_ca_name="Site CA for ${v_name}"
((${#v_ca_name} <= 64)) || v_ca_name="${v_ca_name:0:61}..."
[[ "$(sed -n 's/^ *Subject: CN *= *//p' <<<"$v_text")" == "$v_ca_name" ]] || fail "V's site CA is not named ${v_ca_name}."
# Its last extension: the lines from it to the signature, which name each permitted subtree.
v_constraints="$(sed -n '/X509v3 Name Constraints: critical/,/Signature Algorithm/p' <<<"$v_text" | sed '1d;$d;s/^ *//' | paste -sd ' ' -)"
# Every IP address excluded: without it the CA could sign for any address (Ekklesia-Security #23).
[[ "$v_constraints" == "Permitted: DNS:${v}-files.local DNS:${v_name} Excluded: IP:0.0.0.0/0.0.0.0 IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0" ]] ||
  fail "V's site CA is not constrained, critically, to exactly its host names and no IP address: ${v_constraints:-none}."
[[ "$(hrun stat -c '%u %a' "$v_site_ca" "${v_site_ca}/ca.key" "${v_site}/site.key")" == $'0 700\n0 600\n0 600' ]] ||
  fail "V's site CA and site key are not root's alone."
! hrun cmp -s "${v_site_ca}/ca.crt" "${etc_root}/${v}/tls/ca.crt" || fail "V's site CA is its installation CA."
hrun openssl verify -CAfile "${v_site_ca}/ca.crt" "${v_site}/site.crt" >/dev/null || fail "V's site certificate does not chain to its site CA."
! hrun openssl verify -CAfile "${etc_root}/${v}/tls/ca.crt" "${v_site}/site.crt" >/dev/null 2>&1 ||
  fail "V's site certificate verifies against its installation CA."
# TEST-ONLY: a certificate the site CA signs for another name, which a device that trusts it refuses.
hrun sh -c 'set -e; cd "$(mktemp -d)"
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout other.key -subj /CN=bank.example.com -out other.csr 2>/dev/null
  printf "subjectAltName = DNS:bank.example.com\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\n" >ext
  openssl x509 -req -in other.csr -CA "$1/ca.crt" -CAkey "$1/ca.key" -set_serial 4242 -days 2 -extfile ext -out other.crt 2>/dev/null
  if openssl verify -CAfile "$1/ca.crt" other.crt >result 2>&1; then exit 1; fi
  grep -q "permitted subtree violation" result' constraint "$v_site_ca" ||
  fail "OpenSSL did not refuse a certificate from V's site CA for another name."
# TEST-ONLY: and one it signs for V's own address, which no host name of V's names.
hrun sh -c 'set -e; cd "$(mktemp -d)"
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout ip.key -subj /CN=address -out ip.csr 2>/dev/null
  printf "subjectAltName = IP:%s\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\n" "$2" >ext
  openssl x509 -req -in ip.csr -CA "$1/ca.crt" -CAkey "$1/ca.key" -set_serial 4243 -days 2 -extfile ext -out ip.crt 2>/dev/null
  if openssl verify -CAfile "$1/ca.crt" ip.crt >result 2>&1; then exit 1; fi
  grep -q "excluded subtree violation" result' constraint "$v_site_ca" "$v_ip" ||
  fail "OpenSSL did not refuse a certificate from V's site CA for an IP address."
pass "V, its owner pending, exits 3; its site CA is its own, constrained critically to exactly its host names, and OpenSSL refuses one it signs for another name or for an IP address"

# Before publish: nothing answers on either port, and the routing service alone publishes.
for name in $v_hosts; do
  code="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: ${name}" "http://${v_ip}/" || true)"
  [[ "$code" == 000 ]] || fail "before publish, port 80 answered ${name} with ${code}."
  if hrun curl -sk --noproxy '*' -o /dev/null --max-time 5 --resolve "${name}:443:${v_ip}" "https://${name}/"; then
    fail "before publish, something answered HTTPS for ${name} on 443."
  fi
done
[[ -z "$(v_network $v_hosts)" ]] || fail "before publish, V's names were answered for: $(v_network $v_hosts)."
# The site CA's key: in its file alone, in no container, configuration, record or log.
v_key_line="$(hrun sed -n '2p' "${v_site_ca}/ca.key")"
[[ ${#v_key_line} -ge 40 ]] || fail "V's site CA key could not be read for the check."
# Regular files alone (the harness's grep is BusyBox's: no -D), so a socket or pipe is never read.
[[ "$(hrun find "${etc_root}/${v}" "${state_root}/${v}" "${stage}/runs" -type f -exec grep -lF -- "$v_key_line" {} +)" == \
  "${v_site_ca}/ca.key" ]] ||
  fail "V's site CA key is written somewhere other than its own file."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${v}"); do
  mounts="$(docker inspect --format '{{range .Mounts}}{{.Source}}>{{.Destination}}:{{.RW}} {{end}}' "$id")"
  [[ "$mounts" != *"/routing/site-ca"* ]] || fail "$(docker inspect --format '{{.Name}}' "$id") is given V's site CA: ${mounts}."
  if [[ "$(docker inspect --format '{{.Name}}' "$id")" == "/${v_routing}" ]]; then
    [[ "$mounts" == *"${v_site}>/etc/caddy/site:false "* ]] || fail "V's routing service does not read its site certificate read-only: ${mounts}."
  fi
  ! output_has_text "$v_key_line" docker inspect "$id" || fail "$(docker inspect --format '{{.Name}}' "$id")'s configuration holds V's site CA key."
  ! output_has_text "$v_key_line" docker logs "$id" || fail "$(docker inspect --format '{{.Name}}' "$id") logged V's site CA key."
done
! hrun grep -qE 'acme|cert_issuer' "${etc_root}/${v}/managed-proxy/Caddyfile" || fail "V's published configuration names an ACME issuer."
pass "before publish nothing answers on V's ports 80 and 443; the site CA's key is in its own file alone, never in a container, configuration or log, and no issuer is configured"

# site-ca export: the public certificate alone, and its fingerprint on this terminal.
installer v-export 0 site-ca export --answers "${stage}/answers/v.env" --out "${stage}/v-site-ca.crt"
expect_output "site-ca export" "the public certificate alone, never its key."
expect_output "site-ca export" "  ${v_fingerprint}"
[[ "$(hrun stat -c '%a' "${stage}/v-site-ca.crt")" == 644 ]] || fail "the exported site CA is not readable."
! hrun grep -q 'PRIVATE KEY' "${stage}/v-site-ca.crt" || fail "the export holds a key."
[[ "$(hrun grep -c 'BEGIN CERTIFICATE' "${stage}/v-site-ca.crt")" == 1 ]] || fail "the export holds other than one certificate."
[[ "$(hrun openssl x509 -noout -fingerprint -sha256 -in "${stage}/v-site-ca.crt" | sed 's/^[^=]*=//')" == "$v_fingerprint" ]] ||
  fail "the export is not V's site CA."
pass "site-ca export writes V's site CA's public certificate alone, readable, and says its fingerprint here"

# Publish, verified against the exported site CA alone; no public root trusts it.
v_password="$(openssl rand -hex 24)"
installer_with_password v-publish 0 "$v_password" install --answers "${stage}/answers/v.env"
expect_output "V published" "The site certificate, from the site CA, checked by name, chain, issuer and date:"
expect_output "V published" "Through the listener, ${v_ip}:443:"
expect_output "V published" "Local readiness: verified through the listener, by the installation's host names."
expect_output "V published" "The sites are open on ${v_ip}, ports 80 and 443."
v_served() { # v_served <host name> [<CA file>]: `<status> <HTTP version>` of the API's readiness, verified
  # against the export (or the CA file given) alone
  hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{http_version}' --max-time 10 \
    --cacert "${2:-${stage}/v-site-ca.crt}" --resolve "${1}:443:${v_ip}" "https://${1}/api/v1/health/ready" || true
}
[[ "$(v_served "$v_name")" == "200 2" ]] || fail "V's API answered $(v_served "$v_name") through the listener."
for name in $v_hosts; do
  redirect="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 5 -H "Host: ${name}" "http://${v_ip}/" || true)"
  [[ "$redirect" == "308 https://${name}/" ]] || fail "port 80 answered ${name} with ${redirect}, not a redirect to HTTPS."
  if hrun curl -s --noproxy '*' -o /dev/null --max-time 5 --resolve "${name}:443:${v_ip}" "https://${name}/"; then
    fail "${name}'s certificate verified with the public roots alone."
  fi
done
pass "publish opens V's sites with the site certificate, verified against the exported site CA alone over HTTP/2, port 80 redirecting"

# V's names, on its network: answered for by the one container on the host's network, as it was made.
[[ "$(v_network $v_hosts | sort)" == "$(printf '%s %s\n' "${v}-files.local" "$v_ip" "$v_name" "$v_ip" | sort)" ]] ||
  fail "V's names are not answered for on its network as leading to ${v_ip}: $(v_network $v_hosts | paste -sd, -)."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${v}"); do
  made="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.HostConfig.NetworkMode}} {{.Config.User}} {{.HostConfig.ReadonlyRootfs}} {{json .HostConfig.CapDrop}} {{json .HostConfig.CapAdd}}{{range .Mounts}} {{.Destination}}:{{.RW}}{{end}}' "$id")"
  case "$made" in
  "announce host 65534:65534 true [\"ALL\"] null /run/ekklesia-announce:false") ;;
  announce\ * | *\ host\ *) fail "V has a container on the host's network that it may not have: ${made}." ;;
  esac
done
installer v-status 0 status --answers "${stage}/answers/v.env"
expect_output "V's status" "Names on your network: ${v}-files.local, ${v_name}, found, and leading here."
docker stop "ekklesia-${v}-announce-1" >/dev/null || fail "V's names service could not be stopped."
[[ -z "$(v_network $v_hosts)" ]] || fail "V's names are answered for by something other than its service."
installer v-status-off 0 status --answers "${stage}/answers/v.env"
expect_output "V's status without its names" "Names on your network: NOT all found: ${v}-files.local is not found; ${v_name} is not found."
docker start "ekklesia-${v}-announce-1" >/dev/null || fail "V's names service could not be started again."
for _ in $(seq 1 20); do
  [[ -z "$(v_network $v_hosts)" ]] || break
  sleep 1
done
pass "from publish on V answers for its names on its own network, from one container that has the host's network and nothing else; before it, and without that container, nobody does"

# A device that has no IPv4 address at all, and V's name already: phones ask over both, and would find both.
# Its address is the one that this host has on another interface, as two links may each have the same one.
v_twin="$(hrun ip -o -6 addr show dev "${v_interface}-far" scope link | awk '{ sub("/.*", "", $4); print $4; exit }')"
[[ "$v_twin" == fe80::* ]] || fail "the far end of V's network has no IPv6 address: ${v_twin}."
docker run --detach --name "${project}-ipv6-device" --network host --read-only --cap-drop ALL "${label[@]}" \
  -v "${harness_checkout}/scripts/lib/ipv6-device.mjs:/check/ipv6-device.mjs:ro" \
  --entrypoint node "$(image_of "$v")" /check/ipv6-device.mjs "$v_interface" "$v_twin" "$v_name" >/dev/null ||
  fail "the device with only an IPv6 address did not start."
for _ in $(seq 1 20); do
  [[ "$(v_network "$v_name")" != "${v_name} ${v_twin}" ]] || break
  sleep 1
done
[[ "$(v_network $v_hosts | sort)" == "$(printf '%s %s\n' "${v}-files.local" "$v_ip" "$v_name" "$v_twin" | sort)" ]] ||
  fail "V did not leave its name to a device with only an IPv6 address: $(v_network $v_hosts | paste -sd, -). $(docker logs "${project}-ipv6-device" 2>&1 | tail -n 3)"
installer v-status-ipv6 0 status --answers "${stage}/answers/v.env"
expect_output "V's status beside that device" "Names on your network: NOT all found: another device answers for ${v_name} at ${v_twin}."
docker rm --force "${project}-ipv6-device" >/dev/null || fail "the device with only an IPv6 address could not be removed."
# It asks again after a minute, and at once when it starts.
docker restart "ekklesia-${v}-announce-1" >/dev/null || fail "V's names service could not be started again."
for _ in $(seq 1 20); do
  [[ "$(v_network $v_hosts | wc -l)" != 2 ]] || break
  sleep 1
done
pass "V leaves its name to a device that has only an IPv6 address, also when this host has the same one on another link, names it in its status, and answers for the name again once that device is gone"

# A re-run changes nothing; another mode is refused.
v_before="$(instance_state "$v")"
installer v-again 0 install --answers "${stage}/answers/v.env"
expect_verified_again "V again" "doctor"
diff <(printf '%s\n' "$v_before") <(printf '%s\n' "$(instance_state "$v")") >&2 || fail "V's re-run changed something."
installer v-dns 1 install --answers "${stage}/answers/v-dns.env"
expect_output "another mode" "CERTIFICATES differs from what instance ${v} was installed with (private-ca)"
pass "a re-run of V verifies every step again and changes nothing; a run naming another mode is refused"

# Renewal: a TEST-ONLY site certificate in its last third, planted from V's own site CA, is renewed by the
# daily task from the site CA, the routing service restarted, and the new one served and verified.
host plant-leaf "$v_site_ca" "$v_site" site 0 -300 90 $v_hosts
v_serial() {
  hrun sh -c 'openssl s_client -connect "$1:443" -servername "$2" </dev/null 2>/dev/null | openssl x509 -noout -serial 2>/dev/null' \
    serial "$v_ip" "$1"
}
v_old_serial="$(hrun openssl x509 -noout -serial -in "${v_site}/site.crt")"
installer v-renew 0 maintenance certificates --answers "${stage}/answers/v.env"
expect_output "V's renewal" "site: less than a third of its lifetime is left; renewing it from the site CA."
expect_output "V's renewal" "site: renewed; routing restarted and serves it, verified by name and chain."
v_new_serial="$(hrun openssl x509 -noout -serial -in "${v_site}/site.crt")"
[[ "$v_new_serial" != "$v_old_serial" ]] || fail "V's site certificate was not renewed."
[[ "$(v_serial "$v_name")" == "$v_new_serial" ]] || fail "V's listener does not serve the renewed site certificate."
[[ "$(v_served "$v_name")" == "200 2" ]] || fail "V's API answered $(v_served "$v_name") after the renewal."
hrun openssl verify -CAfile "${stage}/v-site-ca.crt" "${v_site}/site.crt" >/dev/null || fail "V's renewed certificate is not from its site CA."
pass "V's site certificate, in its last third, is renewed from the site CA, the routing service restarted, and the new one served and verified"

# Rotating the site CA, attended (ADR 0112 §8; S3b-4b): begun, the new CA exported for the devices and
# trusted beside the old one; confirmed, the site certificate reissued from it and served; finished, the
# new CA alone. A device that trusts only the old CA is refused once the certificate is reissued.
installer v-rotate-early 1 ca-rotate --site --answers "${stage}/answers/v.env" --confirm "$v"
expect_output "V's confirm before a begin" "no rotation of the site CA is under way to confirm"
installer v-rotate-begin 0 ca-rotate --site --answers "${stage}/answers/v.env"
expect_output "V's rotation begun" "ekklesia-install site-ca export --instance ${v} --out FILE"
expect_output "V's rotation begun" "site: verified by name and chain."
[[ "$(hrun grep -c 'BEGIN CERTIFICATE' "${v_site_ca}/ca.crt")" == 2 ]] || fail "V's site CA's trust is not the old CA and the new while it rotates."
[[ "$(v_serial "$v_name")" == "$v_new_serial" ]] || fail "V's listener changed its certificate as the rotation began."
installer v-export-new 0 site-ca export --answers "${stage}/answers/v.env" --out "${stage}/v-site-ca-new.crt"
expect_output "V's new site CA exported" "wrote the NEW site CA's certificate"
v_next_fingerprint="$(hrun openssl x509 -noout -fingerprint -sha256 -in "${stage}/v-site-ca-new.crt" | sed 's/^[^=]*=//')"
[[ "$v_next_fingerprint" != "$v_fingerprint" ]] || fail "the export during V's rotation is the old site CA."
expect_output "V's new site CA exported" "$v_next_fingerprint"
installer v-rotate-finish-early 1 ca-rotate --site --answers "${stage}/answers/v.env" --finish --confirm "$v"
expect_output "V's finish before the confirm" "confirm it first (ekklesia-install ca-rotate --site --confirm ${v})"
installer v-rotate-confirm 0 ca-rotate --site --answers "${stage}/answers/v.env" --confirm "$v"
expect_output "V's rotation confirmed" "Every server certificate is issued by the new CA, and verified by name and chain."
hrun openssl verify -CAfile "${stage}/v-site-ca-new.crt" "${v_site}/site.crt" >/dev/null || fail "V's site certificate is not the new site CA's after the confirm."
[[ "$(v_serial "$v_name")" == "$(hrun openssl x509 -noout -serial -in "${v_site}/site.crt")" ]] ||
  fail "V's listener does not serve the site certificate reissued from the new site CA."
[[ "$(v_served "$v_name" "${stage}/v-site-ca-new.crt")" == "200 2" ]] ||
  fail "V's API answered $(v_served "$v_name" "${stage}/v-site-ca-new.crt") against the new site CA alone."
[[ "$(v_served "$v_name")" != "200 2" ]] || fail "a device trusting only the old site CA still reached V after the reissue."
installer v-rotate-finish 0 ca-rotate --site --answers "${stage}/answers/v.env" --finish --confirm "$v"
expect_output "V's rotation finished" "every device that trusts the site CA: it may now drop the old CA, and must keep the new one."
[[ "$(hrun grep -c 'BEGIN CERTIFICATE' "${v_site_ca}/ca.crt")" == 1 ]] || fail "V's old site CA is still trusted after the rotation finished."
[[ "$(hrun openssl x509 -noout -fingerprint -sha256 -in "${v_site_ca}/ca.crt" | sed 's/^[^=]*=//')" == "$v_next_fingerprint" ]] ||
  fail "V's site CA is not the new one after the rotation finished."
[[ "$(hrun stat -c '%u %a' "${v_site_ca}/archive")" == "0 700" ]] || fail "V's old site CA is not archived root-only."
installer v-after-rotation 0 install --answers "${stage}/answers/v.env"
expect_verified_again "V after its rotation" "doctor"
[[ "$(v_served "$v_name" "${stage}/v-site-ca-new.crt")" == "200 2" ]] || fail "V's API is not served after its rotation."
pass "ca-rotate --site: the new site CA beside the old and exported for the devices, the site certificate reissued from it once confirmed and served, then the new CA alone"

# After a compromise (ADR 0112 §8, "Compromise"; ADR 0102 §15), rotate replaces the site CA at once, with
# no overlap: the site certificate is issued again from a new site CA and served, a device that trusts
# only the one from before is refused, and the run names every device, with the new CA's fingerprint.
printf 'INSTANCE=%s\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$v" "$etc_root" "$state_root" | put "${stage}/answers/v-rotate.env"
installer v-compromise-rotate 0 rotate --answers "${stage}/answers/v-rotate.env" --confirm "$v"
expect_output "rotate on V" "The site CA is new, the site certificate is issued by it, and only it is trusted."
expect_output "rotate on V" "The site CA is new: until a device trusts it, that device refuses the sites' certificate."
[[ "$(hrun grep -c 'BEGIN CERTIFICATE' "${v_site_ca}/ca.crt")" == 1 ]] || fail "V's site CA's trust is not one CA after rotate."
v_rotated_fingerprint="$(hrun openssl x509 -noout -fingerprint -sha256 -in "${v_site_ca}/ca.crt" | sed 's/^[^=]*=//')"
[[ "$v_rotated_fingerprint" != "$v_next_fingerprint" ]] || fail "rotate kept V's site CA."
expect_output "rotate on V" "after checking its SHA-256 fingerprint ${v_rotated_fingerprint}"
installer v-export-rotated 0 site-ca export --answers "${stage}/answers/v.env" --out "${stage}/v-site-ca-rotated.crt"
hrun openssl verify -CAfile "${stage}/v-site-ca-rotated.crt" "${v_site}/site.crt" >/dev/null || fail "V's site certificate is not the rotated site CA's."
[[ "$(v_served "$v_name" "${stage}/v-site-ca-rotated.crt")" == "200 2" ]] ||
  fail "V's API answered $(v_served "$v_name" "${stage}/v-site-ca-rotated.crt") against the site CA rotate made."
[[ "$(v_served "$v_name" "${stage}/v-site-ca-new.crt")" != "200 2" ]] ||
  fail "a device trusting only the site CA from before rotate still reached V."
pass "rotate on V replaces the site CA at once: the site certificate issued again from a new one and served, the one from before refused"

# --- An address-only trial (ADDRESS_ONLY=yes; ADR 0125) ------------------------------------------

step "An address-only trial (ADR 0125): reached by its address alone, its site CA locked to it, object storage on its own port"
# W has no host name at all: every request below names its address, as a newcomer's browser does.
w_ip=10.254.0.23
add_listen_address "$w_ip"
w_site_ca="${etc_root}/${w}/routing/site-ca"
w_site="${etc_root}/${w}/routing/site"
w_routing="ekklesia-${w}-routing-1"
w_answers() { # w_answers [extra lines]: answers_for's without its host names, then the extra lines
  answers_for "$w" | sed '/^HOSTNAME=/d;/^STORAGE_HOSTNAME=/d'
  printf 'ADDRESS_ONLY=yes\nLISTEN_ADDRESS=%s\n%s' "$w_ip" "${1:-}"
}
w_answers | put "${stage}/answers/w.env"
w_answers "HOSTNAME=${w}.installer.test"$'\n' | put "${stage}/answers/w-named.env"
w_answers "PROXY=tunnel"$'\n' | put "${stage}/answers/w-tunnel.env"

installer w-named 1 install --answers "${stage}/answers/w-named.env"
expect_output "a host name with ADDRESS_ONLY" "HOSTNAME is refused with ADDRESS_ONLY=yes: the installation is reached by its address alone, with no host name (ADR 0125 §1)."
installer w-tunnel 1 install --answers "${stage}/answers/w-tunnel.env"
expect_output "a tunnel with ADDRESS_ONLY" "ADDRESS_ONLY=yes means PROXY=caddy (ADR 0125 §1), so PROXY=tunnel is refused."
hrun test ! -e "${etc_root}/${w}" || fail "a refused address-only install made a directory."
pass "ADDRESS_ONLY=yes refuses a host name and a tunnel, before anything is made"

installer w-install 3 install --answers "${stage}/answers/w.env"
expect_output "W" "Trial installation, reached by its address only: for trying Ekklesia, not for a church's real data."
expect_output "W" "Reached at https://${w_ip}/ alone, by each device that trusts its site CA (ADR 0125)."
expect_output "W" "ingress: the managed proxy, published on ${w_ip} ports 80, 443 and 8443 alone, answering nothing until publish (private-ca)"
expect_output "W" "The site CA was made, for this server's address alone (ADR 0125 §3)."
expect_output "W" "Closed until the initial owner exists: nothing answers on port 80, 443 or 8443."
for name in "$w_ip" "${w_ip}:8443"; do expect_output "W" " ${name}: valid until"; done
[[ "$(hrun sed -n 's/^\(hostnames\|address-only\|storage-port\)=//p' "${etc_root}/${w}/network")" == "${w_ip} ${w_ip}:8443"$'\n'"yes"$'\n'"8443" ]] ||
  fail "W's network record does not hold its address, as its host names, and its storage port."
w_setting() { hrun sed -n "s/^$1=//p" "${etc_root}/${w}/env/ekklesia.env" | tr -d '"'; }
[[ "$(w_setting EKKLESIA_IDENTITY_BASE_URL) $(w_setting S3_DELIVERY_ENDPOINT)" == "https://${w_ip} https://${w_ip}:8443" ]] ||
  fail "W's API is not told its origin and its delivery origin by address."
# The site CA: permitting W's address alone and no host name; the site certificate naming the address.
w_constraints="$(hrun openssl x509 -noout -text -in "${w_site_ca}/ca.crt" |
  sed -n '/X509v3 Name Constraints: critical/,/Signature Algorithm/p' | sed '1d;$d;s/^ *//' | paste -sd ' ' -)"
[[ "$w_constraints" == "Permitted: DNS:invalid IP:${w_ip}/255.255.255.255" ]] ||
  fail "W's site CA is not constrained, critically, to its one address and no host name: ${w_constraints:-none}."
# OpenSSL ends the extension's heading line with a space: trimmed, with each line's indent. The subject
# in RFC 2253's form, which OpenSSL 3.0 and the harness's 3.5 print alike.
w_names="$(hrun openssl x509 -noout -ext subjectAltName -subject -nameopt RFC2253 -in "${w_site}/site.crt" |
  sed 's/^ *//;s/ *$//' | paste -sd ' ' -)"
[[ "$w_names" == "X509v3 Subject Alternative Name: IP Address:${w_ip} subject=CN=Site certificate" ]] ||
  fail "W's site certificate does not name its address alone, under a fixed common name: ${w_names:-none}."
# TEST-ONLY: certificates the site CA signs for another address and for a host name, which a device that
# trusts it refuses.
for name in "IP:10.254.0.24" "DNS:bank.example.com" "DNS:${w}.installer.test"; do
  hrun sh -c 'set -e; cd "$(mktemp -d)"
    openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout other.key -subj /CN=other -out other.csr 2>/dev/null
    printf "subjectAltName = %s\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\n" "$2" >ext
    openssl x509 -req -in other.csr -CA "$1/ca.crt" -CAkey "$1/ca.key" -set_serial 4244 -days 2 -extfile ext -out other.crt 2>/dev/null
    if openssl verify -CAfile "$1/ca.crt" other.crt >result 2>&1; then exit 1; fi
    grep -q "permitted subtree violation" result' constraint "$w_site_ca" "$name" ||
    fail "OpenSSL did not refuse a certificate from W's site CA for ${name}."
done
# Before publish: nothing answers on any of the three ports; the routing service alone publishes them.
for port in 80 443 8443; do
  if hrun curl -sk --noproxy '*' -o /dev/null --max-time 5 "https://${w_ip}:${port}/" ||
    hrun curl -s --noproxy '*' -o /dev/null --max-time 5 "http://${w_ip}:${port}/"; then
    fail "before publish, something answered on ${w_ip}:${port}."
  fi
done
w_binding() { printf '"%s/tcp":[{"HostIp":"%s","HostPort":"%s"}]' "$1" "$w_ip" "$1"; }
[[ "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$w_routing")" == "{$(w_binding 443),$(w_binding 80),$(w_binding 8443)}" ]] ||
  fail "W's routing service publishes $(docker inspect --format '{{json .HostConfig.PortBindings}}' "$w_routing")."
for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${w}"); do
  [[ "$(docker inspect --format '{{.Name}}' "$id")" == "/${w_routing}" ||
    "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id")" == '{}' ]] ||
    fail "$(docker inspect --format '{{.Name}}' "$id") publishes a port."
done
pass "W, its owner pending, exits 3, marked as a trial; its site CA permits its one address and no host name, and OpenSSL refuses one it signs for another address or a host name; nothing answers before publish, and exactly its three ports are published"

installer w-export 0 site-ca export --answers "${stage}/answers/w.env" --out "${stage}/w-site-ca.crt"
w_password="$(openssl rand -hex 24)"
installer_with_password w-publish 0 "$w_password" install --answers "${stage}/answers/w.env"
expect_output "W published" "Through the listener, ${w_ip}:443:"
expect_output "W published" "Local readiness: verified through the listener, by the installation's host names."
expect_output "W published" "The sites are open on ${w_ip}, ports 80, 443 and 8443."
w_served() { # w_served <port> <path>: `<status> <HTTP version>`, verified against the export alone, no SNI
  hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{http_version}' --max-time 10 \
    --cacert "${stage}/w-site-ca.crt" "https://${w_ip}:${1}${2}" || true
}
[[ "$(w_served 443 /api/v1/health/ready)" == "200 2" ]] || fail "W's API answered $(w_served 443 /api/v1/health/ready) at its address."
redirect="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 5 "http://${w_ip}/" || true)"
[[ "$redirect" == "308 https://${w_ip}/" ]] || fail "port 80 answered W with ${redirect}, not a redirect to HTTPS."
if hrun curl -s --noproxy '*' -o /dev/null --max-time 5 "https://${w_ip}/"; then
  fail "W's certificate verified with the public roots alone."
fi
code="$(hrun curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 5 "http://${w_ip}:8443/" || true)"
[[ "$code" == 400 ]] || fail "W's storage port answered plain HTTP with ${code}."
# As an update asks the new release's proxy before it is decided (ADR 0152 §4): at its own address on the
# ingress network, from where nothing reaches W's address.
w_ingress="$(docker inspect --format "{{(index .NetworkSettings.Networks \"ekklesia-${w}_ingress\").IPAddress}}" "$w_routing")"
w_asked="$(docker run --rm --network "ekklesia-${w}_ingress" --read-only --cap-drop ALL "${label[@]}" \
  -v "${stage}/src/deploy/scripts/ingress-check.mjs:/check/ingress-check.mjs:ro" -v "${stage}/w-site-ca.crt:/check/ca.crt:ro" \
  -e "CHECK_API_ORIGIN=https://${w_ip}" -e "CHECK_DASHBOARD_ORIGIN=https://${w_ip}" \
  -e "CHECK_ADDRESS=${w_ingress}" -e CHECK_CA_FILE=/check/ca.crt \
  --entrypoint node "$(image_of "$w")" /check/ingress-check.mjs 2>&1)" || {
  printf '%s\n' "$w_asked" >&2
  fail "W's proxy, asked at its own address on the ingress network, does not answer as W."
}
pass "W's proxy answers at its own address on the ingress network too, with the certificate of W's address, as an update asks it"
# TEST-ONLY: Core's own storage provider, as the API composes it, but reaching object storage through
# W's storage port, as a browser reaches it; Node trusts the exported site CA alone besides its own.
cat <<'SCRIPT' | put "${stage}/w-storage.mjs"
const { createS3StorageProvider, createStorageProviderConfig } = await import(
  "/opt/ekklesia/core/dist/storage/index.js"
);
const origin = process.env.W_STORAGE_ORIGIN;
const provider = createS3StorageProvider(
  createStorageProviderConfig(
    {
      accessKey: process.env.S3_ACCESS_KEY,
      bucketPrefix: "ekklesia-trial",
      deliveryEndpoint: origin,
      endpoint: origin,
      forcePathStyle: true,
      region: "us-east-1",
      secretKey: process.env.S3_SECRET_KEY,
    },
    { environment: "production" },
  ),
);
const bucket = "ekklesia-trial-check";
const body = new TextEncoder().encode("through the storage port\n");
await provider.ensureBucket(bucket);
await provider.put(bucket, "trial/object.txt", body, {
  contentLength: body.byteLength,
  contentType: "text/plain",
});
const url = new URL((await provider.createReadUrl(bucket, "trial/object.txt", { expiresInSeconds: 300 })).url);
const read = await fetch(url, { headers: { origin: process.env.W_DASHBOARD_ORIGIN, cookie: "probe=1" } });
const text = await read.text();
const edited = await fetch(new URL(url.href.replace("object.txt", "object.txu")));
await provider.delete(bucket, "trial/object.txt");
console.log(`origin ${url.origin}`);
console.log(`read ${read.status} ${text === "through the storage port\n"}`);
console.log(`csp ${read.headers.get("content-security-policy")}`);
console.log(`nosniff ${read.headers.get("x-content-type-options")}`);
console.log(`cors ${read.headers.get("access-control-allow-origin")}`);
console.log(`set-cookie ${read.headers.get("set-cookie") ?? "none"}`);
console.log(`edited ${edited.status}`);
SCRIPT
hrun chmod 644 "${stage}/w-storage.mjs"
w_storage="$(docker run --rm --network host --read-only --cap-drop ALL --security-opt no-new-privileges "${label[@]}" \
  -e "W_STORAGE_ORIGIN=https://${w_ip}:8443" -e "W_DASHBOARD_ORIGIN=https://${w_ip}" \
  -e "S3_ACCESS_KEY=$(hrun sed -n 's/^S3_ACCESS_KEY=//p' "${etc_root}/${w}/env/ekklesia.env")" \
  -e "S3_SECRET_KEY=$(hrun sed -n 's/^S3_SECRET_KEY=//p' "${etc_root}/${w}/env/ekklesia.env")" \
  -e NODE_EXTRA_CA_CERTS=/check/ca.crt -v "${stage}/w-site-ca.crt:/check/ca.crt:ro" \
  -v "${stage}/w-storage.mjs:/check/storage.mjs:ro" --entrypoint node "$(image_of "$w")" /check/storage.mjs 2>&1)" || {
  printf '%s\n' "$w_storage" | tail -n 20 >&2
  fail "Core's storage provider could not use W's object storage through its storage port."
}
[[ "$w_storage" == "origin https://${w_ip}:8443"$'\n'"read 200 true"$'\n'"csp sandbox"$'\n'"nosniff nosniff"$'\n'"cors https://${w_ip}"$'\n'"set-cookie none"$'\n'"edited 403" ]] ||
  fail "W's object storage, through its storage port, answered: ${w_storage//$'\n'/; }."
pass "publish opens W at https://${w_ip}, verified against the exported site CA alone over HTTP/2 with no host name, port 80 redirecting; a signed link from Core's own provider is read through the storage port, sandboxed, and refused once edited"

# A visitor from outside a private network (ADR 0135 §6), as a port forwarded on a router by mistake
# would let in. As for P's client-address check above, the stand-in is a container on W's public
# network that also holds a TEST-ONLY documentation address, with the route back to it added inside the
# routing service's network namespace: W sees the address each request names as its source.
visitor=203.0.113.30
w_public="ekklesia-${w}_public"
docker run --detach --name "${project}-visitor" "${label[@]}" --network "$w_public" \
  --cap-drop ALL --cap-add NET_ADMIN --entrypoint sh "$postgres_image" \
  -c "ip addr add ${visitor}/32 dev eth0 && exec sleep 900" >/dev/null || fail "the stand-in visitor could not start."
visitor_private="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${w_public}\").IPAddress}}" "${project}-visitor")"
w_public_ip="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${w_public}\").IPAddress}}" "$w_routing")"
docker run --rm --network "container:${w_routing}" --cap-drop ALL --cap-add NET_ADMIN "${label[@]}" --entrypoint sh "$postgres_image" -c '
  device="$(ip -o -4 addr show | A="$1" awk "{ split(\$4, p, \"/\"); if (p[1] == ENVIRON[\"A\"]) print \$2 }")"
  [ -n "$device" ] && ip route replace "$2/32" dev "$device"' route "$w_public_ip" "$visitor" ||
  fail "the route back to the stand-in visitor could not be added."
visit() { # visit <source address> <scheme> <port>: the answer's status, or `nothing`
  docker run --rm --network "container:${project}-visitor" --read-only --cap-drop ALL "${label[@]}" --entrypoint curl "$harness_image" \
    -sk --noproxy '*' --interface "$1" -o /dev/null -w '%{http_code}' --max-time 10 \
    --connect-to "${w_ip}:$3:${w_public_ip}:$3" "$2://${w_ip}:$3/" 2>/dev/null | sed 's/^000$/nothing/' || true
}
[[ "$(visit "$visitor_private" http 80) $(visit "$visitor_private" https 443) $(visit "$visitor_private" https 8443)" == "308 200 403" ]] ||
  fail "a visitor on a private network was answered $(visit "$visitor_private" http 80), $(visit "$visitor_private" https 443) and $(visit "$visitor_private" https 8443) by W."
[[ "$(visit "$visitor" http 80) $(visit "$visitor" https 443) $(visit "$visitor" https 8443)" == "nothing nothing nothing" ]] ||
  fail "a visitor from a public address was answered by W."
docker rm --force "${project}-visitor" >/dev/null
pass "W answers a visitor on a private network, and closes the connection of one from a public address on every port"

installer w-status 0 status --answers "${stage}/answers/w.env"
expect_output "W's status" "Trial:         Trial installation, reached by its address only: for trying Ekklesia, not for a church's real data."
expect_output "W's status" "Managed proxy: on ${w_ip}, TCP ports 80, 443 and 8443: published since"
w_before="$(instance_state "$w")"
installer w-again 0 install --answers "${stage}/answers/w.env"
expect_verified_again "W again" "doctor"
diff <(printf '%s\n' "$w_before") <(printf '%s\n' "$(instance_state "$w")") >&2 || fail "W's re-run changed something."
pass "W's status says it is a trial; a re-run of W verifies every step again and changes nothing"

fi # remote
if runs_part lifecycle; then

# --- Instance B beside A -------------------------------------------------------------------------

step "Instance B: uninterrupted, beside A"
installer b-install 3 install --answers "${stage}/answers/b.env"
b_doctor="$(grep -E '^ +Result:' <<<"$output")"
[[ "$a_doctor" == "$b_doctor" ]] || fail "A and B differ in Doctor's result."
for tree in etc state; do
  root="${stage}/${tree}"
  diff <(host shape "${root}/${a}") <(host shape "${root}/${b}") >&2 ||
    fail "the interrupted instance's ${tree} directory differs from the uninterrupted one's."
done
diff <(host env-keys "${etc_root}/${a}") <(host env-keys "${etc_root}/${b}") >&2 || fail "A and B hold different settings."
pass "the interrupted instance and the uninterrupted one have the same files, modes, owners, settings and Doctor result"
host limits "$b" api 939524096 1000000000
pass "B's LIMIT_API_MEMORY=896M reached its container"
answers_for "$b" "LIMIT_API_MEMORY=1G"$'\n' | put "${stage}/answers/b-1g.env"
# The run that changes the limit recreates B's containers. It runs with A's deployment settings, and
# Compose settings, in its environment: none of them may reach B.
a_containers_before_b="$(instance_state "$a" | grep '^/')"
caller_environment=(
  -e "EKKLESIA_ENV_DIR=${etc_root}/${a}/env" -e "EKKLESIA_TLS_DIR=${etc_root}/${a}/tls"
  -e "EKKLESIA_AUDIT_KEY_HOST_DIR=${etc_root}/${a}/audit-key" -e "EKKLESIA_MODULES_HOST_DIR=${state_root}/${a}/modules"
  -e "EKKLESIA_AUDIT_HOST_DIR=${state_root}/${a}/audit" -e "EKKLESIA_IMAGE=${postgres_image}"
  -e "COMPOSE_PROJECT_NAME=ekklesia-${a}" -e COMPOSE_PROFILES=ops -e COMPOSE_FILE=/nonexistent/compose.yaml
)
status=0
output="$(host stub-docker "record-environment=${stage}/docker-environment-b" -- install \
  --answers "${stage}/answers/b-1g.env" 2>&1)" || status=$?
# 3: installed and healthy, its owner pending (no password was given).
((status == 3)) || {
  printf '%s\n' "$output" | tail -n 20 >&2
  fail "B's run with A's settings in its environment failed."
}
caller_environment=()
expect_output "a changed limit" "==> [7/25] compose: Compose files"
seen="$(hrun cat "${stage}/docker-environment-b")"
calls="$(grep -c '^---$' <<<"$seen")"
((calls > 10)) || fail "the recording stub saw only ${calls} docker commands."
leaked="$(grep -E '^(EKKLESIA_|COMPOSE_)' <<<"$seen" | grep -v '^EKKLESIA_INSTALL_FAULT$' | sort -u || true)"
[[ -z "$leaked" ]] || fail "docker was given the caller's ${leaked//$'\n'/, }."
[[ "$(grep -c '^DOCKER_BUILDKIT=1$' <<<"$seen")" == "$calls" ]] || fail "a docker command ran without DOCKER_BUILDKIT=1."
pass "all ${calls} docker commands ran with no EKKLESIA_ or COMPOSE_ setting from the caller, and with DOCKER_BUILDKIT=1"
host limits "$b" api 1073741824 1000000000
pass "a changed limit is written and reaches the running container on the next run"
b_image="$(docker image ls --filter "label=org.ekklesia.install.instance=${b}" --format '{{.Repository}}:{{.Tag}}')"
host instance-wiring "${etc_root}/${b}" "${state_root}/${b}" "$b" "$b_image"
[[ "$(instance_state "$a" | grep '^/')" == "$a_containers_before_b" ]] || fail "B's run touched A's containers."
pass "another installation's settings and Compose settings in the caller's environment reached nothing"

output="$(hrun bash -c 'flock "$1" deploy/ekklesia-install install --answers "$2" 2>&1' locked \
  "${etc_root}/.${a}.lock" "${stage}/answers/a.env")" && fail "a second run was allowed while the lock was held."
expect_output "a held lock" "another run of the installer holds instance ${a}'s lock"
pass "a second run of the same instance is refused while one holds its lock"

# --- Security properties and limits --------------------------------------------------------------

step "Credentials, isolation and limits on instance A"
host superuser-password "${etc_root}/${a}" "$a"
host backup-role "${etc_root}/${a}" "$a"
host backup-credential-isolated "${etc_root}/${a}" "$a"
for entry in "api 805306368 1000000000" "audit 268435456 500000000" "postgres 1073741824 1000000000" \
  "object-storage 536870912 1000000000"; do
  read -r service memory cpus <<<"$entry"
  host limits "$a" "$service" "$memory" "$cpus"
done
host peaks "${etc_root}/${a}" "$a"
# publish waits for the owner (ADR 0113 §1): it stays pending with it, on every path.
hrun jq -e '.composition.kind == "development"
  and ([.steps[] | select(.name != "owner" and .name != "publish") | .state] | all(. == "done"))
  and ([.steps[] | select(.name == "owner" or .name == "publish") | [.name, .state]] == [["owner", "pending"], ["publish", "pending"]])
  and (.history | length == 1)' "${state_root}/${a}/installation.json" >/dev/null ||
  fail "the record does not say a development build with every step done but its pending owner and publish."
pass "the record is valid JSON: a development composition, every step done but the pending owner and the publish step that waits for it, one install in its history"
host secrets-absent "${etc_root}/${a}" "${stage}/superuser-a" "${stage}/runs" "${stage}/answers" \
  "${state_root}/${a}" "${etc_root}/${a}/compose.env" "${etc_root}/${a}/resources.yaml"

step "Rotation on instance A: every generated credential and the CA replaced together, the old ones refused (S12-4)"
# rotate's answers file names the instance and its roots alone: it takes no install answer.
printf 'INSTANCE=%s\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$a" "$etc_root" "$state_root" | put "${stage}/answers/a-rotate.env"
hrun mkdir -m 700 "${stage}/a-before-rotation"
hrun cp -a "${etc_root}/${a}/env" "${stage}/a-before-rotation/env"
hrun cp "${etc_root}/${a}/tls/ca.crt" "${stage}/a-before-rotation/ca.crt"
installer a-rotate-unconfirmed 1 rotate --answers "${stage}/answers/a-rotate.env"
expect_output "no name typed" "needs the instance's name typed"
installer a-rotate-install-answers 1 rotate --answers "${stage}/answers/a.env" --confirm "$a"
expect_output "an install's answers" "rotate reads only BACKUP_SHARE_CREDENTIALS from an answers file"
hrun diff -r "${stage}/a-before-rotation/env" "${etc_root}/${a}/env" >/dev/null || fail "a refused rotation changed A's env files."
pass "rotate needs the instance's name typed, and takes no install answer; refused, it changes nothing"
# Killed with the new roles' passwords provisioned and nothing restarted yet: the rotation is committed,
# everything else refuses the instance, and the next rotate finishes it with the same set.
fault=rotate:provisioned
installer a-rotate-killed 137 rotate --answers "${stage}/answers/a-rotate.env" --confirm "$a"
fault=""
installer a-install-mid-rotation 1 install --answers "${stage}/answers/a.env"
expect_output "an install during a rotation" "credentials are being replaced (since"
# Killed again once the new CA signs and before any server certificate is reissued from it: the old CA
# and the new are both trusted then, and the next rotate takes the same CA on from there.
fault=ca-rotate:signer
installer a-rotate-killed-signing 137 rotate --answers "${stage}/answers/a-rotate.env"
fault=""
installer a-rotate-finished 0 rotate --answers "${stage}/answers/a-rotate.env"
expect_output "the rotation finished" "did not finish. Finishing it:"
expect_output "the rotation finished" "Rotated: instance ${a}'s credentials and certificate authorities are new, its services run with them, and Doctor passed."
hrun test ! -e "${state_root}/${a}/rotate" -a ! -e "${etc_root}/${a}/rotate" || fail "the rotation left its journal or its staging."
pass "a rotation killed after it provisioned the roles, then once its new CA signed, refuses an install, and the next rotate finishes it: Doctor passes"
host rotated "${etc_root}/${a}" "$a" "${stage}/a-before-rotation/env" "${stage}/a-before-rotation/ca.crt"
host superuser-password "${etc_root}/${a}" "$a"
installer a-after-rotation 3 install --answers "${stage}/answers/a.env"
pass "an install run after the rotation verifies every step with the new credentials, and generates none"
host secrets-absent "${etc_root}/${a}" "${stage}/superuser-a" "${stage}/runs" "${stage}/answers" \
  "${state_root}/${a}" "${etc_root}/${a}/compose.env" "${etc_root}/${a}/resources.yaml"
host secrets-absent "${stage}/a-before-rotation" "${stage}/superuser-a" "${stage}/runs" "${stage}/answers" \
  "${state_root}/${a}" "${etc_root}/${a}/compose.env" "${etc_root}/${a}/resources.yaml" "${etc_root}/${a}/env"

answers_for "$b" "LIMIT_API_MEMORY=1G"$'\n' | sed 's/^HOSTNAME=.*/HOSTNAME=elsewhere.installer.test/' |
  put "${stage}/answers/b-renamed.env"
installer b-renamed 1 install --answers "${stage}/answers/b-renamed.env"
expect_output "a changed host name" "HOSTNAME, STORAGE_HOSTNAME or DASHBOARD_HOSTNAME differs from what instance ${b} was installed with"
expect_output "a changed host name" "an install run never changes them. Nothing was changed."
hrun git -c safe.directory="${stage}/src" -C "${stage}/src" -c user.name=test -c user.email=test@installer.test \
  commit --quiet --allow-empty -m "a later commit"
installer b-moved-checkout 1 install --answers "${stage}/answers/b-1g.env"
expect_output "a moved checkout" "Changing it is an upgrade, which an install run never does"
hrun git -c safe.directory="${stage}/src" -C "${stage}/src" reset --quiet --hard "$revision"
[[ "$(hrun git -c safe.directory="${stage}/src" -C "${stage}/src" rev-parse HEAD)" == "$revision" ]] ||
  fail "the staged checkout could not be put back."
pass "a changed host name and a checkout at another commit are refused: either is an upgrade"

# The image gone too, and the checkout moved: the installer must not build the other commit.
docker image rm --force "$b_image" >/dev/null
hrun git -c safe.directory="${stage}/src" -C "${stage}/src" -c user.name=test -c user.email=test@installer.test \
  commit --quiet --allow-empty -m "a later commit"
installer b-image-gone-moved 1 install --answers "${stage}/answers/b-1g.env"
expect_output "a missing image and a moved checkout" "Changing it is an upgrade, which an install run never does"
[[ -z "$(docker image ls --quiet "$b_image")" ]] || fail "B's image tag came back from the moved checkout."
for id in $(docker image ls --quiet --filter "label=org.ekklesia.install.instance=${b}"); do
  [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id")" == "$revision" ]] ||
    fail "an image was built for B from the moved checkout."
done
hrun git -c safe.directory="${stage}/src" -C "${stage}/src" reset --quiet --hard "$revision"
installer b-image-rebuilt 3 install --answers "${stage}/answers/b-1g.env"
[[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$b_image")" == "$revision" ]] ||
  fail "B's image was not rebuilt from its recorded commit."
pass "with its image gone, an installation is rebuilt only from its recorded commit; a moved checkout is refused"

# --- Discard -------------------------------------------------------------------------------------

# ADR 0112 §8 amends what this step once said of all committed material: credentials and the audit
# key are never made again, the CA is never replaced except by rotation, and a server certificate is
# reissued only by renewal, from the CA in use (proved on H, above).
step "Committed credentials and keys are never made again (the CA only by rotation, a server certificate only by renewal); discard"
hrun mv "${etc_root}/${b}/env/backup.env" "${stage}/backup-b.env"
installer b-no-backup-credential 1 install --answers "${stage}/answers/b-1g.env"
expect_output "a missing backup credential" "backup.env is missing or not root-only"
hrun mv "${stage}/backup-b.env" "${etc_root}/${b}/env/backup.env"
pass "an installation without its backup credential is refused, never given a new one"
hrun mv "${etc_root}/${b}/env" "${stage}/env-b"
installer b-no-env-directory 1 install --answers "${stage}/answers/b-1g.env"
expect_output "a lost env directory" "credentials (${etc_root}/${b}/env) are gone. Committed credentials are never generated again"
hrun test ! -e "${etc_root}/${b}/env" || fail "credentials were generated again for B."
hrun mv "${stage}/env-b" "${etc_root}/${b}/env"
pass "with its whole env directory gone, an installation is refused, and no credential is generated again"
hrun mv "${etc_root}/${b}/audit-key" "${stage}/audit-key-b"
installer b-no-audit-key 1 install --answers "${stage}/answers/b-1g.env"
expect_output "a lost audit key" "audit signing key (${etc_root}/${b}/audit-key) is gone"
hrun test ! -e "${etc_root}/${b}/audit-key/signing-key.pem" || fail "a new audit signing key was made for B."
hrun rmdir "${etc_root}/${b}/audit-key"
hrun mv "${stage}/audit-key-b" "${etc_root}/${b}/audit-key"
installer b-restored 3 install --answers "${stage}/answers/b-1g.env"
pass "with its audit signing key gone, an installation is refused, and no key is made again; restored, it passes"

output="$(host stub-docker "fail=volume ls" -- discard --answers "${stage}/answers/b.env" --confirm "$b" 2>&1)" &&
  fail "discard went ahead while Docker could not list volumes."
expect_output "a failed listing" "Docker could not list"
docker volume inspect "ekklesia-${b}_postgres-data" >/dev/null || fail "the refused discard removed B's database."
pass "a Docker listing that fails is never read as nothing being there: discard refuses and removes nothing"

a_containers="$(instance_state "$a" | grep '^/')"
installer b-discard-mistyped 1 discard --answers "${stage}/answers/b.env" --confirm "${a}"
expect_output "a mistyped name" "the name typed does not match; nothing was removed"
installer b-discard-unconfirmed 1 discard --answers "${stage}/answers/b.env"
expect_output "no name typed" "discarding needs the instance's name typed"
installer b-discard 0 discard --answers "${stage}/answers/b.env" --confirm "$b"
nothing_left_of "$b" || fail "discarding B left something behind."
[[ "$(instance_state "$a" | grep '^/')" == "$a_containers" ]] || fail "discarding B touched A's containers."
pass "B was discarded after its name was typed, nothing of it is left, and A was not touched"

installer c-unconfirmed 1 install --answers "${stage}/answers/c-unconfirmed.env"
expect_output "no confirmation" "applying migrations needs the operator's confirmation"
expect_output "no confirmation" "(0 applied,"
installer c-declined 1 install --answers "${stage}/answers/c-declined.env"
expect_output "a declined plan" "CONFIRM_MIGRATIONS is no: the plan above was not applied"
expect_output "a declined plan" "(0 applied,"
pass "without a confirmation, or with CONFIRM_MIGRATIONS=no, the plan is shown and nothing is applied"
installer c-discard-unapplied 0 discard --answers "${stage}/answers/c.env" --confirm "$c"
nothing_left_of "$c" || fail "discarding C after a declined plan left something behind."

for point in directories:mid secrets:mid data-services:after migrations:after; do
  fault="$point"
  installer "c-fault-${point/:/-}" 137 install --answers "${stage}/answers/c.env"
  fault=""
  if [[ "$point" == data-services:after ]]; then
    # With the database volume there but no configuration to start it, whether an owner exists cannot
    # be established: refused, and nothing removed.
    hrun mv "${etc_root}/${c}/compose.env" "${stage}/compose-c.env"
    installer c-discard-unestablished 1 discard --answers "${stage}/answers/c.env" --confirm "$c"
    expect_output "an owner that cannot be established" "whether it has an owner cannot be established; nothing was removed"
    docker volume inspect "ekklesia-${c}_postgres-data" >/dev/null || fail "the refused discard removed the database."
    hrun mv "${stage}/compose-c.env" "${etc_root}/${c}/compose.env"
    # Killed while it holds the account fence: nothing is removed, and the fence goes with it.
    fault=discard:fenced
    installer c-discard-killed-fenced 137 discard --answers "${stage}/answers/c.env" --confirm "$c"
    fault=""
    docker volume inspect "ekklesia-${c}_postgres-data" >/dev/null || fail "the killed discard removed the database."
  fi
  if [[ "$point" == migrations:after ]]; then
    # Migrated, but an Account table missing: whether an owner exists cannot be established.
    host rename-table "${etc_root}/${c}" "$c" ekklesia_core_platform_owner_bootstrap moved_away
    installer c-discard-incomplete-tables 1 discard --answers "${stage}/answers/c.env" --confirm "$c"
    expect_output "incomplete tables" "has an owner or Accounts cannot be established"
    host rename-table "${etc_root}/${c}" "$c" moved_away ekklesia_core_platform_owner_bootstrap
  fi
  installer "c-discard-after-${point/:/-}" 0 discard --answers "${stage}/answers/c.env" --confirm "$c"
  nothing_left_of "$c" || fail "discarding C after an interruption left something behind."
done
pass "an install interrupted while creating its directories, after its secrets, its data services, or its migrations is discarded completely"
pass "discard refuses, and removes nothing, when whether an owner exists cannot be established: no configuration, or a migrated database missing an Account table"
pass "a discard killed while it held the account fence removed nothing"


fi # lifecycle
if runs_part releases; then

# --- GitHub, as the installer reaches it (ADR 0108 §11, §15) --------------------------------------

step "Releases: a disposable GitHub under GitHub's own names, with the test's CA and Sigstore instance"
# The module template, packaged by the canonical packager from the commit under test, as the deploy
# smoke test does: a disposable first-party module, published as a prerelease of Signage's repository.
# The context is a clone of the commit under test, made here: the docker client reads it, and in CI
# the client runs in the job's container, which cannot see the stage under the Docker host's /tmp.
module_build="$(mktemp -d)"
git clone --quiet --depth 1 "file://${repository_root}" "${module_build}/src"
DOCKER_BUILDKIT=1 docker build --file scripts/lib/build-module-package.Dockerfile "${label[@]}" \
  --build-arg SOURCE_REVISION="$revision" \
  --build-arg NEWER_VERSIONS="0.1.5+with-migration+with-work+does-not-start 0.1.6+with-work 0.2.0 0.2.1+readable-by-0.2.0 0.3.0+with-migration 0.4.0+alone" \
  --output "type=local,dest=${module_build}/out" "${module_build}/src" \
  >"${module_build}/build.log" 2>&1 || {
  tail -n 30 "${module_build}/build.log" >&2
  rm -rf "$module_build"
  fail "the module template could not be packaged."
}
module_file=example-0.1.0-any.tar.gz
[[ -f "${module_build}/out/${module_file}" ]] || fail "the module package is not ${module_file}."
module_sha256="$(sha256sum "${module_build}/out/${module_file}" | awk '{ print $1 }')"
hrun sh -c 'cat >"$1"' x "${stage}/${module_file}" <"${module_build}/out/${module_file}"
# Newer versions of it (newer-example-module.mjs): 0.2.0 and 0.3.0 change it, without a migration and with one,
# and 0.2.1 says that 0.2.0 can go on with whatever it stores.
hrun mkdir "${stage}/newer-modules"
for version in 0.1.5 0.1.6 0.2.0 0.2.1 0.3.0 0.4.0; do
  hrun sh -c 'cat >"$1"' x "${stage}/newer-modules/example-${version}-any.tar.gz" \
    <"${module_build}/out/example-${version}-any.tar.gz" || fail "module example ${version} was not packaged."
done
rm -rf "$module_build"
# Release 0.1.1 carries no module at all: random bytes, gzipped. It is authorized and its digest is
# right, so only the image's own verifier can refuse it.
hrun sh -c 'head -c 4096 /dev/urandom | gzip >"$1"' x "${stage}/example-0.1.1-any.tar.gz"
bogus_sha256="$(hrun sha256sum "${stage}/example-0.1.1-any.tar.gz" | awk '{ print $1 }')"

# The pinned verifier (ADR 0108 §18): the GitHub CLI's own release archive for the Docker host's
# machine. The test's GitHub serves it from cli/cli, as GitHub does, once it has checked it against the
# installer's pin. EKKLESIA_TEST_GH_ARCHIVE names a copy already downloaded; otherwise it is downloaded
# from GitHub's release.
case "$(docker info --format '{{.Architecture}}')" in
x86_64 | amd64) gh_machine=amd64 ;;
aarch64 | arm64) gh_machine=arm64 ;;
*) fail "the Docker host's machine has no pinned verifier." ;;
esac
gh_file="$(sed -n "s/^ *file: \"\(gh_[0-9.]*_linux_${gh_machine}\.tar\.gz\)\",\$/\1/p" deploy/scripts/release-authorization.mjs)"
[[ "$gh_file" =~ ^gh_([0-9]+\.[0-9]+\.[0-9]+)_linux_ ]] || fail "the installer's pinned verifier was not found."
gh_version="${BASH_REMATCH[1]}"
github_dir="${stage}/github"
github_ca="${github_dir}/ca.crt"
host github-tls "$github_dir"
if [[ -n "${EKKLESIA_TEST_GH_ARCHIVE:-}" ]]; then
  hrun sh -c 'cat >"$1"' x "${github_dir}/${gh_file}" <"$EKKLESIA_TEST_GH_ARCHIVE"
else
  hrun curl -fsSL --proto =https --retry 3 --max-time 300 -o "${github_dir}/${gh_file}" \
    "https://github.com/cli/cli/releases/download/v${gh_version}/${gh_file}" ||
    fail "the pinned verifier's archive could not be downloaded from its release."
fi

# The test's GitHub (scripts/lib/installer-github.ts): its own image, Node and Git, on a network of
# its own whose aliases are GitHub's names, so the harness, and the release helpers its own copy of
# the installer starts there, reach it exactly as an installer reaches GitHub. Two copies of the
# commit under test become its release and module checkouts.
github_network="${project}-github"
github_container="${project}-github"
docker network create "${label[@]}" "$github_network" >/dev/null || fail "the test GitHub's network could not be made."
docker build --quiet "${label[@]}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" --tag "$github_image" - \
  <scripts/lib/installer-github.Dockerfile >/dev/null || fail "the test GitHub's image could not be built."
github_built=1
hrun cp -a "${stage}/src" "${stage}/release-src"
hrun cp -a "${stage}/src" "${stage}/module-src"
github_names=()
for name in github.com api.github.com uploads.github.com objects.githubusercontent.com \
  release-assets.githubusercontent.com token.actions.githubusercontent.com; do
  github_names+=(--network-alias "$name")
done
docker run --detach --name "$github_container" "${label[@]}" --network "$github_network" "${github_names[@]}" \
  -v "${stage}:${stage}" -w "${stage}/src" "$github_image" node scripts/lib/installer-github.ts \
  --tls-key "${github_dir}/server.key" --tls-cert "${github_dir}/server.crt" --ca "$github_ca" \
  --network "$github_network" --release-checkout "${stage}/release-src" --module-checkout "${stage}/module-src" \
  --verifier "${github_dir}/${gh_file}" --module "${stage}/${module_file}" \
  --bogus-module "${stage}/example-0.1.1-any.tar.gz" --newer-modules "${stage}/newer-modules" \
  --out "${github_dir}/fixtures.json" >/dev/null ||
  fail "the test GitHub did not start."
for _ in $(seq 1 300); do
  docker exec "$github_container" test -s "${github_dir}/fixtures.json" 2>/dev/null && break
  [[ "$(docker inspect --format '{{.State.Running}}' "$github_container" 2>/dev/null)" == true ]] || break
  sleep 1
done
docker exec "$github_container" test -s "${github_dir}/fixtures.json" 2>/dev/null || {
  docker logs --tail 40 "$github_container" >&2 || true
  fail "the test GitHub did not make its releases."
}
declare -A release_commit=() release_id=()
while read -r version commit; do
  release_commit[$version]="$commit"
done < <(hrun jq -r '.commits | to_entries[] | "\(.key) \(.value)"' "${github_dir}/fixtures.json")
while read -r version id; do
  release_id[$version]="$id"
done < <(hrun jq -r '.releases | to_entries[] | "\(.key) \(.value)"' "${github_dir}/fixtures.json")
read -r github_base github_side github_token < <(hrun jq -r '"\(.base) \(.side) \(.token)"' "${github_dir}/fixtures.json")
[[ "${release_commit[0.9.25]:-}" =~ ^[0-9a-f]{40}$ && "${release_id[0.9.0]:-}" =~ ^[0-9]+$ &&
  "$github_base" =~ ^[0-9a-f]{40}$ && "$github_side" =~ ^[0-9a-f]{40}$ && -n "$github_token" ]] ||
  fail "the test GitHub's releases are incomplete."
# From here, the harness is on the test's network: GitHub's names are the test's GitHub.
harness_network="$github_network"
github_release() { # github_release <version>: `<draft> <prerelease> <immutable>`, as the writer sees it
  caller_environment=(-e "GITHUB_FIXTURE_TOKEN=${github_token}")
  host github-release "$github_ca" ZayinSoftware/Ekklesia "v$1"
  caller_environment=()
}
github_publish_module() { # github_publish_module <version>: a draft release of the module, published
  caller_environment=(-e "GITHUB_FIXTURE_TOKEN=${github_token}")
  host github-publish "$github_ca" ZayinSoftware/Signage "v$1"
  caller_environment=()
}
[[ "$(github_release 0.9.5)" == "true false false" ]] || fail "release 0.9.5 is not a draft on the test GitHub."
[[ "$(github_release 0.9.7)" == "false false false" ]] || fail "release 0.9.7 is not a mutable release on the test GitHub."
[[ "$(github_release 0.9.21)" == "false false true" ]] ||
  fail "release 0.9.21 is not flagged as a full release on the test GitHub."
pass "a disposable GitHub under GitHub's own names, over HTTPS with the test's CA: 26 release cases of Ekklesia, 10 of a module in Signage's repository, and the pinned verifier's own release"

# --- Release composition (S2a; ADR 0108 §18) ------------------------------------------------------

step "Release composition: verified on GitHub, its release authorization first, before anything is made"
release_answers() { # release_answers <version> [extra lines]: for instance R
  printf 'INSTANCE=%s\nHOSTNAME=%s.installer.test\nSTORAGE_HOSTNAME=storage.%s.installer.test\n' "$r" "$r" "$r"
  printf 'ETC_ROOT=%s\nSTATE_ROOT=%s\nCONFIRM_MIGRATIONS=yes\nCOMPOSITION=release\nRELEASE=%s\n' \
    "$etc_root" "$state_root" "$1"
  printf 'RELEASE_REPOSITORY=https://github.com/ZayinSoftware/Ekklesia\nOWNER_EMAIL=owner@%s.installer.test\n' "$r"
  printf '%s' "${2:-}"
}
at_release() { hrun git -c safe.directory="${stage}/release-src" -C "${stage}/release-src" checkout -q "$1"; }
# release_refused <name> <answers file> <expected text>: refused, and nothing of R was made, not even
# the run's own working directory left behind.
release_refused() {
  installer "$1" 1 install --answers "$2"
  expect_output "$1" "$3"
  hrun sh -c '! test -e "$1/$3" && ! test -e "$2/$3" && [ -z "$(find "$1" -maxdepth 1 -name ".$3.release.*")" ]' \
    check "$etc_root" "$state_root" "$r" || fail "$1: the refused install made or left a directory."
  [[ -z "$(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${r}")" ]] &&
    [[ -z "$(docker volume ls --quiet --filter "label=com.docker.compose.project=ekklesia-${r}")" ]] &&
    [[ -z "$(docker image ls --quiet --filter "label=org.ekklesia.install.instance=${r}")" ]] ||
    fail "$1: the refused install made a Docker resource."
  [[ -z "$(docker ps --all --quiet --filter "name=^buildx_buildkit_${unused_builder}0\$")" ]] ||
    fail "$1: the refused install created a builder."
}
refusal() { # refusal <name> <version> <checkout> <expected text> [extra answer lines]
  at_release "$3"
  release_answers "$2" "BUILDER=${unused_builder}"$'\n'"RELEASE_CA_FILE=${github_ca}"$'\n'"${5:-}" |
    put "${stage}/answers/r-$1.env"
  release_refused "r-$1" "${stage}/answers/r-$1.env" "$4"
}
refused_authorization() { # refused_authorization <name> <version> <code and reason>
  refusal "$1" "$2" "${release_commit[$2]}" "release v$2 was refused: its release authorization did not verify ($3"
}

r0="${release_commit[0.9.0]}"
harness_checkout="${stage}/release-src"
refusal no-prerelease-opt-in 0.9.0 "$r0" \
  "release v0.9.0 is a prerelease, as its signed release manifest says: installing it needs PRERELEASE=yes"
at_release "$r0"
release_answers 0.9.0 "BUILDER=${unused_builder}"$'\n'"PRERELEASE=yes"$'\n' | put "${stage}/answers/r-no-ca.env"
release_refused r-no-ca "${stage}/answers/r-no-ca.env" "the release repository could not be read over verified HTTPS"
for other in http://github.com/ZayinSoftware/Ekklesia https://git.example.org/ZayinSoftware/Ekklesia \
  https://github.com/ZayinSoftware/Ekklesia.git; do
  release_answers 0.9.0 "BUILDER=${unused_builder}"$'\n'"PRERELEASE=yes"$'\n'"RELEASE_CA_FILE=${github_ca}"$'\n' |
    sed "s#^RELEASE_REPOSITORY=.*#RELEASE_REPOSITORY=${other}#" | put "${stage}/answers/r-not-github.env"
  release_refused r-not-github "${stage}/answers/r-not-github.env" \
    "RELEASE_REPOSITORY must be a repository on GitHub, https://github.com/<owner>/<repository>: no other release server is trusted."
done
# An address that opens from anywhere comes in a later release (ADR 0160 §3), whichever way it is asked for.
r_public="PRERELEASE=yes"$'\n'"PRIVATE=no"$'\n'"PUBLIC_HOSTNAMES=${r}.installer.test storage.${r}.installer.test"$'\n'
for public in PROXY=existing PROXY=tunnel$'\n'TUNNEL=existing; do
  refusal public-address 0.9.0 "$r0" "an address that opens from anywhere (PRIVATE=no, or PROXY=tunnel) comes in a later release" \
    "${r_public}${public}"$'\n'
done
refusal wrong-version 0.9.1 "$r0" "the checkout's files state version 0.9.0, not 0.9.1"
refusal local-tag-only 0.9.1 "${release_commit[0.9.1]}" "the release repository has no tag v0.9.1"
refusal tag-elsewhere 0.9.2 "${release_commit[0.9.2]}" "the release repository's tag v0.9.2 names commit ${github_base}"
refusal branch-elsewhere 0.9.3 "${release_commit[0.9.3]}" "branch release/v0.9.3 does not name the checkout's commit"
refusal no-release 0.9.4 "${release_commit[0.9.4]}" "no published release v0.9.4 exists"
refusal draft 0.9.5 "${release_commit[0.9.5]}" "no published release v0.9.5 exists (a draft is never installable)"
refusal manifest-revision 0.9.6 "${release_commit[0.9.6]}" "release v0.9.6's verified manifest names another commit than the checkout's"
refusal mutable 0.9.7 "${release_commit[0.9.7]}" "release v0.9.7 is not immutable yet"
refused_authorization manifest-malformed 0.9.8 "MANIFEST_MALFORMED"
refused_authorization manifest-oversized 0.9.9 "TOO_LARGE: release asset ekklesia-release-manifest.json"
refused_authorization manifest-missing 0.9.10 "ASSET_MISSING: release asset ekklesia-release-manifest.json"
refused_authorization bundle-missing 0.9.12 "ASSET_MISSING: release asset ekklesia-release-authorization.sigstore.json"
refused_authorization bad-signature 0.9.13 "AUTHORIZATION_REFUSED"
refused_authorization other-workflow 0.9.14 "AUTHORIZATION_REFUSED"
refused_authorization other-ref 0.9.15 "AUTHORIZATION_REFUSED"
refused_authorization self-hosted 0.9.16 "AUTHORIZATION_REFUSED"
refused_authorization recreated-repository 0.9.17 "AUTHORIZATION_MISMATCH"
refused_authorization other-manifest 0.9.18 "AUTHORIZATION_REFUSED"
refused_authorization unprotected-manifest 0.9.19 "MANIFEST_UNPROTECTED"
refused_authorization incomplete 0.9.20 "AUTHORIZATION_MISMATCH"
refused_authorization other-trigger 0.9.24 "AUTHORIZATION_MISMATCH: the signing certificate names another trigger"
refused_authorization partial-train 0.9.25 "AUTHORIZATION_MISMATCH"
expect_output "a partial train" "the release manifest does not name exactly ZayinSoftware/Ekklesia's 9 packages, each once"
# Its Git answers with a redirect to Ekklesia's. Followed, its tag would be found there, and the run
# would go on to ask for a release this repository does not have.
at_release "$r0"
release_answers 0.9.0 "BUILDER=${unused_builder}"$'\n'"PRERELEASE=yes"$'\n'"RELEASE_CA_FILE=${github_ca}"$'\n' |
  sed 's#^RELEASE_REPOSITORY=.*#RELEASE_REPOSITORY=https://github.com/ZayinSoftware/Redirected#' |
  put "${stage}/answers/r-redirected.env"
release_refused r-redirected "${stage}/answers/r-redirected.env" "the release repository could not be read over verified HTTPS"
refusal flagged-full 0.9.21 "${release_commit[0.9.21]}" \
  "release v0.9.21 is a prerelease, as its signed release manifest says: installing it needs PRERELEASE=yes"
refusal parent-not-base 0.9.22 "${release_commit[0.9.22]}" \
  "release v0.9.22's commit ${release_commit[0.9.22]} does not have the base commit ${github_base} as its only parent"
refusal base-off-main 0.9.23 "${release_commit[0.9.23]}" \
  "release v0.9.23's base commit ${github_side} is not in main's history on GitHub"
at_release "$r0"
release_answers 0.9.0 "BUILDER=${unused_builder}"$'\n' | sed 's/^COMPOSITION=release$/COMPOSITION=development/' |
  put "${stage}/answers/r-development-on-release.env"
release_refused r-development-on-release "${stage}/answers/r-development-on-release.env" \
  "this checkout is release 0.9.0, not a development line"
pass "refused before anything is made: a public address, no prerelease opt-in, no CA, a release server other than GitHub, the files' version, a tag only on this host, a tag or branch elsewhere, no release, a draft, a manifest for another commit, a mutable release"
pass "refused before anything is made: a manifest malformed, oversized or missing; no authorization; a bad signature; another workflow, ref or runner; a re-created repository; an authorization for another manifest; an unprotected manifest; an incomplete composition; another trigger; a partial train; a repository whose Git redirects"
pass "refused before anything is made: a prerelease GitHub flags as a full release, a release commit whose parent is not its base, a base not in main's history, and a development build of a release commit"

step "Release composition: a first install's checkout, made by verify-release only once the release verified"
# The release checkout's own copy of the installer stands for main's: the same code, run before any
# checkout of the release it verifies exists.
at_release "$r0"
hrun mkdir -p "${stage}/verified"
printf 'ETC_ROOT=%s\nRELEASE_CA_FILE=%s\nPRERELEASE=yes\n' "$etc_root" "$github_ca" | put "${stage}/answers/v.env"
# verify_refused <name> <version> <answers file> <expected text>: refused, says nothing verified, and
# leaves no checkout, no directory it cloned into, and no working directory.
verify_refused() {
  installer "v-$1" 1 verify-release --release "$2" --into "${stage}/verified/$1" --answers "$3"
  expect_output "v-$1" "$4"
  ! grep -qF "Release $2 verified" <<<"$output" || fail "v-$1: a refused release was said to verify."
  hrun sh -c '! test -e "$1/$2" && [ -z "$(find "$1" -mindepth 1 -maxdepth 1 -name ".$2.verifying.*")" ] &&
    [ -z "$(find "$3" -maxdepth 1 -name ".verify_release.release.*")" ]' x "${stage}/verified" "$1" "$etc_root" ||
    fail "v-$1: the refused verify-release left a directory behind."
}
verify_refused no-tag 0.9.1 "${stage}/answers/v.env" "the release repository has no tag v0.9.1"
verify_refused mutable 0.9.7 "${stage}/answers/v.env" "release v0.9.7 is not immutable yet"
verify_refused other-trigger 0.9.24 "${stage}/answers/v.env" \
  "its release authorization did not verify (AUTHORIZATION_MISMATCH: the signing certificate names another trigger"
verify_refused partial-train 0.9.25 "${stage}/answers/v.env" \
  "the release manifest does not name exactly ZayinSoftware/Ekklesia's 9 packages, each once"
hrun sh -c 'cat "$1"; echo RELEASE_REPOSITORY=https://github.com/ZayinSoftware/Redirected' x "${stage}/answers/v.env" |
  put "${stage}/answers/v-redirected.env"
verify_refused redirected 0.9.0 "${stage}/answers/v-redirected.env" "the release repository could not be read over verified HTTPS"
hrun mkdir "${stage}/verified/exists"
installer v-exists 1 verify-release --release 0.9.0 --into "${stage}/verified/exists" --answers "${stage}/answers/v.env"
expect_output "an existing directory" "already exists: --into names a new directory"
! grep -qF "Verifying release" <<<"$output" || fail "verify-release contacted GitHub for a directory that exists."
installer v-verified 0 verify-release --release 0.9.0 --into "${stage}/verified/0.9.0" --answers "${stage}/answers/v.env"
expect_output "verify-release" "Release 0.9.0 verified: its release authorization was signed by ZayinSoftware/Ekklesia's release workflow on main (run "
expect_output "verify-release" "and its manifest, tag and release branch name commit ${r0}, whose only parent, ${github_base}, is in main's history; a prerelease."
expect_output "verify-release" "/verified/0.9.0, at commit ${r0}. Install it with that checkout's own installer:"
[[ "$(hrun git -c safe.directory='*' -C "${stage}/verified/0.9.0" rev-parse HEAD)" == "$r0" &&
  -z "$(hrun git -c safe.directory='*' -C "${stage}/verified/0.9.0" status --porcelain)" ]] ||
  fail "verify-release did not check the verified commit out, clean."
# Readable by other users than root, whatever the installer's own umask: the installer run from it
# has its release helpers and checks read its scripts through bind mounts, as other users.
[[ "$(hrun stat -c '%a' "${stage}/verified/0.9.0" "${stage}/verified/0.9.0/deploy/scripts" \
  "${stage}/verified/0.9.0/deploy/scripts/release-authorization.mjs" | tr '\n' ' ')" == "755 755 644 " ]] ||
  fail "verify-release's checkout is root's alone, so the release helpers its installer runs cannot read its scripts."
hrun sh -c '[ -z "$(find "$1" -mindepth 1 -maxdepth 1 -name ".*.verifying.*")" ] &&
  [ -z "$(find "$2" -maxdepth 1 -name ".verify_release.release.*")" ] && ! test -e "$2/$4" && ! test -e "$3/$4"' \
  x "${stage}/verified" "$etc_root" "$state_root" "$r" || fail "verify-release left a working directory, or made an installation's."
# A full release, whose verified sentence has no prerelease clause.
installer v-verified-full 0 verify-release --release 0.9.11 --into "${stage}/verified/0.9.11" --answers "${stage}/answers/v.env"
expect_output "verify-release of a full release" "name commit ${release_commit[0.9.11]}, whose only parent, ${github_base}, is in main's history."
[[ "$(hrun git -c safe.directory='*' -C "${stage}/verified/0.9.11" rev-parse HEAD)" == "${release_commit[0.9.11]}" ]] ||
  fail "verify-release did not check a full release's verified commit out."
hrun rm -rf "${stage}/verified"
pass "verify-release checks a release (a prerelease, and a full release) out only once it verified, at the verified commit, keeping nothing of an installation; no tag, a mutable release, another trigger, a partial train, a redirecting repository, and an existing directory are refused, leaving nothing"

step "Release composition: release 0.9.0 installed, verified, and kept"
at_release "$r0"
release_answers 0.9.0 "BUILDER=${builder}"$'\n'"PRERELEASE=yes"$'\n'"RELEASE_CA_FILE=${github_ca}"$'\n' |
  put "${stage}/answers/r.env"
installer r-install 3 install --answers "${stage}/answers/r.env"
expect_output "release 0.9.0" "Release 0.9.0 verified: its release authorization was signed by ZayinSoftware/Ekklesia's release workflow on main (run "
expect_output "release 0.9.0" "and its manifest, tag, release branch and checkout name commit ${r0}, whose only parent, ${github_base}, is in main's history; a prerelease."
! grep -qF "not independently signed" <<<"$output" || fail "the installer still says releases are not independently signed."
expect_output "release 0.9.0" "✓ Release 0.9.0"
expect_output "release 0.9.0" "Required checks passed: database.roles, database.privileges, database.owner-rights, audit.privileges, audit.worker"
r_image="$(docker image ls --filter "label=org.ekklesia.install.instance=${r}" --format '{{.Repository}}:{{.Tag}}' | sed -n 1p)"
[[ "$(docker image inspect --format '{{index .Config.Labels "org.ekklesia.build"}} {{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$r_image")" == "release 0.9.0 ${r0}" ]] ||
  fail "the release image is not labelled release 0.9.0 at its commit."
hrun jq -e --arg r "$r0" '.composition.kind == "release" and .composition.version == "0.9.0"
  and .composition.revision == $r and (.composition.manifestSha256 | test("^[0-9a-f]{64}$"))
  and .composition.repository == "https://github.com/ZayinSoftware/Ekklesia"
  and .composition.installedAsPrerelease == true' "${state_root}/${r}/installation.json" >/dev/null ||
  fail "the record does not hold release 0.9.0's composition."
# The verifier and its trust state, kept with the installation (ADR 0108 §18): root's directory, holding
# the helpers' own, which hold the pinned archive and nothing of the test's.
[[ "$(hrun sh -c 'cd "$1" && stat -c "%u:%g %a %n" . verifier trust && ls -A verifier' x "${state_root}/${r}/release-verification")" == \
  "0:0 700 ."$'\n'"65534:65534 700 verifier"$'\n'"65534:65534 700 trust"$'\n'"${gh_file}" ]] ||
  fail "the verifier and its trust state were not kept with the installation, as only the release helpers' own."
hrun sh -c '[ -z "$(find "$1" -maxdepth 1 -name ".$2.release.*")" ]' x "$etc_root" "$r" ||
  fail "the install left its working directory behind."
pass "release 0.9.0 installed: labelled and recorded as that release, its verifier and trust state kept with it, Doctor says Release 0.9.0, the required checks pass"
before="$(instance_state "$r")"
installer r-rerun 3 install --answers "${stage}/answers/r.env"
expect_output "a re-run" "Release 0.9.0 verified: its release authorization was signed"
caller_environment=(-e "GITHUB_FIXTURE_TOKEN=${github_token}")
host github-flag "$github_ca" ZayinSoftware/Ekklesia "${release_id[0.9.0]}" false
caller_environment=()
[[ "$(github_release 0.9.0)" == "false false true" ]] || fail "release 0.9.0 is still flagged as a prerelease on the test GitHub."
installer r-rerun-promoted 3 install --answers "${stage}/answers/r.env"
expect_output "a re-run after GitHub's flag changed" "is in main's history; a prerelease."
diff <(printf '%s\n' "$before") <(printf '%s\n' "$(instance_state "$r")") >&2 ||
  fail "a re-run, or GitHub's prerelease flag, changed the installation."
pass "a re-run verifies the release again, with its kept verifier, and changes nothing; GitHub's editable prerelease flag changes nothing: the signed manifest classifies a release"
hrun sh -c 'grep -v "^RELEASE_REPOSITORY=" "$1" >"$2"' x "${stage}/answers/r.env" "${stage}/answers/r-recorded-repository.env"
installer r-rerun-recorded-repository 3 install --answers "${stage}/answers/r-recorded-repository.env"
expect_output "the recorded repository" "Verifying release 0.9.0 from https://github.com/ZayinSoftware/Ekklesia: its release authorization"
hrun sh -c 'sed "s#^RELEASE_REPOSITORY=.*#RELEASE_REPOSITORY=$3#" "$1" >"$2"' x "${stage}/answers/r.env" \
  "${stage}/answers/r-other-repository.env" "https://github.com/ZayinSoftware/Ekklesia-mirror"
installer r-other-repository 1 install --answers "${stage}/answers/r-other-repository.env"
expect_output "another repository" "this installation's releases come from https://github.com/ZayinSoftware/Ekklesia, and RELEASE_REPOSITORY names another repository"
! grep -qF "Verifying release" <<<"$output" || fail "a refused change of release source contacted GitHub."
diff <(printf '%s\n' "$before") <(printf '%s\n' "$(instance_state "$r")") >&2 ||
  fail "a re-run without RELEASE_REPOSITORY, or with another one, changed the installation."
pass "the release repository is part of the composition: a re-run without it keeps the recorded one, and another one is refused before GitHub is contacted"
at_release "${release_commit[0.9.11]}"
release_answers 0.9.11 "BUILDER=${builder}"$'\n'"RELEASE_CA_FILE=${github_ca}"$'\n' | put "${stage}/answers/r-upgrade.env"
installer r-upgrade 1 install --answers "${stage}/answers/r-upgrade.env"
expect_output "another release" "this installation's composition has version 0.9.0, and this run's has 0.9.11"
at_release "$r0"
hrun sh -c 'sed "s/^COMPOSITION=release\$/COMPOSITION=development/" "$1" >"$2"' x "${stage}/answers/r.env" \
  "${stage}/answers/r-to-development.env"
installer r-to-development 1 install --answers "${stage}/answers/r-to-development.env"
expect_output "a change of kind" "this installation is a release installation; it never becomes a development one"
[[ "$(instance_state "$r")" == "$before" ]] || fail "a refused upgrade changed the installation."
pass "another release, or a development build, on a release installation is refused as an upgrade"

step "Release composition: the kept verifier and trust state fail closed"
kept="${state_root}/${r}/release-verification"
at_release "$r0"
# kept_refused <name> <expected text>: refused before anything changes.
kept_refused() {
  installer "r-kept-$1" 1 install --answers "${stage}/answers/r.env"
  expect_output "r-kept-$1" "this installation's kept release verifier and trust state (${kept}) $2. A run never starts them again by itself"
  ! grep -qF "Release 0.9.0 verified" <<<"$output" || fail "r-kept-$1: the release was verified without its kept trust state."
}
hrun mv -T "$kept" "${stage}/kept-aside"
kept_refused missing "are missing"
hrun sh -c '! test -e "$1" && mv -T "$2" "$1"' x "$kept" "${stage}/kept-aside" || fail "a refused run made the kept directory again."
hrun sh -c 'mv -T "$1/trust" "$2" && ln -s "$2" "$1/trust"' x "$kept" "${stage}/trust-aside"
kept_refused symlink "hold a symbolic link as trust"
hrun sh -c 'rm "$1/trust" && mv -T "$2" "$1/trust"' x "$kept" "${stage}/trust-aside"
hrun chmod 755 "${kept}/verifier"
kept_refused mode "hold verifier with another owner or mode than the release helpers' 700"
hrun chmod 700 "${kept}/verifier"
diff <(printf '%s\n' "$before") <(printf '%s\n' "$(instance_state "$r")") >&2 ||
  fail "a run refused for its kept trust state changed the installation."
# A keep interrupted before its record: a part half copied, another with the wrong mode. The record
# was never written, so the next run keeps this run's own again, whole.
hrun rm "${etc_root}/${r}/release-verification"
hrun sh -c 'mkdir "$1/.trust.incoming" && chmod 755 "$1/verifier"' x "$kept"
installer r-kept-again 3 install --answers "${stage}/answers/r.env"
expect_output "a re-run that keeps them again" "Release 0.9.0 verified: its release authorization was signed"
[[ "$(hrun sh -c 'cd "$1" && stat -c "%u:%g %a %n" . verifier trust && ls -A . && ls -A verifier' x "$kept")" == \
  "0:0 700 ."$'\n'"65534:65534 700 verifier"$'\n'"65534:65534 700 trust"$'\n'"trust"$'\n'"verifier"$'\n'"${gh_file}" ]] ||
  fail "an interrupted keep was not completed, whole, by the next run."
hrun test -f "${etc_root}/${r}/release-verification" || fail "the next run did not record the kept trust state."
pass "the kept verifier and trust state fail closed: missing, a symbolic link or another mode, a re-run refuses and changes nothing; an interrupted keep, never recorded, is kept again whole"

step "Upgrade plan: by the installed release's own installer, the target verified by its kept verifier (S9-1)"
at_release "$r0"
# What the install runs kept: their answers, without the one-run answers, and their installer.
hrun grep -qxF "RELEASE_CA_FILE=${github_ca}" "${etc_root}/${r}/answers" &&
  hrun sh -c '! grep -Eq "^(RELEASE|PRERELEASE|CONFIRM_MIGRATIONS)=" "$1" && [ "$(stat -c "%u:%g %a" "$1")" = "0:0 600" ]' \
    x "${etc_root}/${r}/answers" ||
  fail "the install run did not keep its answers, root's and mode 600, without the one-run answers."
[[ "$(hrun cat "${etc_root}/${r}/installed-with")" == "installer=${stage}/release-src/deploy/ekklesia-install" ]] ||
  fail "the install run did not keep which installer ran it."
before="$(instance_state "$r")"
# The instance and its roots alone: the rest are the answers the installation kept.
printf 'INSTANCE=%s\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$r" "$etc_root" "$state_root" | put "${stage}/answers/r-roots.env"
# R's owner is still pending, and it has no backups: its plan says both, and still verifies the target.
installer r-upgrade-plan 1 upgrade --plan --answers "${stage}/answers/r-roots.env" --to 0.9.11
expect_output "an upgrade plan" "  Installed:   release 0.9.0 (commit ${r0})"
expect_output "an upgrade plan" "  Upgrade to:  release 0.9.11 (commit ${release_commit[0.9.11]}), as --to names"
expect_output "an upgrade plan" "Release 0.9.11 verified: its release authorization was signed by ZayinSoftware/Ekklesia's release workflow on main (run "
expect_output "an upgrade plan" "  Answers:     the ones instance ${r} was last installed with (${etc_root}/${r}/answers), with those in ${stage}/answers/r-roots.env in their place"
expect_output "an upgrade plan" "  ✓ The installed release's Doctor passes, the audit's and the event log's protections included."
expect_output "an upgrade plan" "  ✗ Its install is not finished: owner still to do."
expect_output "an upgrade plan" "  ✗ Its backups are not set up (BACKUP_SHARE=later)"
# Release 0.9.11's image, built from the verified clone beside R's own, and the checks made with it.
expect_output "an upgrade plan" "Release 0.9.11's image: built, as ${r_image}-upgrade. Checked with it, changing nothing:"
expect_output "an upgrade plan" "  ✓ Release 0.9.11 accepts every installed module."
expect_output "an upgrade plan" "  ✓ Release 0.9.11's migration plan for the database: nothing to apply."
expect_output "an upgrade plan" "Not ready to upgrade: do what is marked ✗ above first, then plan again."
expect_output "an upgrade plan" "Nothing of the installation was changed; release 0.9.11's image is kept,"
[[ "$(docker image inspect --format '{{index .Config.Labels "org.ekklesia.install.id"}} {{index .Config.Labels "org.ekklesia.build"}} {{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "${r_image}-upgrade")" == \
  "$(docker image inspect --format '{{index .Config.Labels "org.ekklesia.install.id"}}' "$r_image") release 0.9.11 ${release_commit[0.9.11]}" ]] ||
  fail "the upgrade plan's image is not R's, labelled release 0.9.11 at its commit."
# Without --to, the newest release: here 0.9.25, whose partial train is refused. An older one is never
# taken in its place.
installer r-upgrade-newest 1 upgrade --plan --answers "${stage}/answers/r-roots.env"
expect_output "the newest release" "Verifying release 0.9.25 from https://github.com/ZayinSoftware/Ekklesia"
expect_output "the newest release" "release v0.9.25 was refused: its release authorization did not verify (AUTHORIZATION_MISMATCH"
! grep -qF "Upgrade plan for" <<<"$output" || fail "a refused newest release was planned."
# Any installer but the installed release's is refused, naming that one, before anything is contacted.
at_release "${release_commit[0.9.11]}"
installer r-upgrade-other-installer 1 upgrade --plan --answers "${stage}/answers/r-roots.env" --to 0.9.11
expect_output "another installer" "An upgrade is run by the installed release's own installer"
expect_output "another installer" "Run it with that installer: sudo ${stage}/release-src/deploy/ekklesia-install upgrade --plan --instance ${r}. Nothing was contacted or changed."
! grep -qF "Verifying release" <<<"$output" || fail "another installer contacted GitHub for an upgrade."
at_release "$r0"
diff <(printf '%s\n' "$before") <(printf '%s\n' "$(instance_state "$r")") >&2 || fail "an upgrade plan changed the installation."
hrun sh -c '[ -z "$(find "$1" -maxdepth 1 -name ".$2.release.*")" ] && [ ! -e "$1/.builder..lock" ]' x "$etc_root" "$r" ||
  fail "an upgrade plan left its working directory behind, or judged a builder with no name."
pass "an upgrade plan, from the installed release's own installer and its kept answers, verifies the target with the kept verifier, builds its image beside the one running and checks the modules and the migration plan with it, says what blocks it, refuses a newest release that does not verify and any other installer, and changes nothing"
harness_checkout="${stage}/src"

# --- First modules (S2b; ADR 0108 §18) ------------------------------------------------------------

step "First modules: pinned, from the reviewed catalog, their release authorization verified, their digest checked"
# The test's GitHub made the module checkout: the commit under test, the harness's own copy of the
# installer, and one commit naming the disposable module in the catalog as Signage's. The installer
# reads the catalog from the commit it installs, as it does the real one.
harness_checkout="${stage}/module-src"
# M serves the Dashboard on its own origin, behind an existing proxy (ADR 0045, ADR 0102 §7).
m_network="PROXY=existing"$'\n'"ORIGINS=split"$'\n'"DASHBOARD_HOSTNAME=dashboard.${m}.installer.test"$'\n'
module_answers() { # module_answers <name> <pin> [extra lines]
  answers_for "$m" "MODULE_1=$2"$'\n'"${3-MODULE_CA_FILE=${github_ca}}"$'\n'"${m_network}" | put "${stage}/answers/m-$1.env"
}
module_refused() { # module_refused <name> <expected text>
  installer "m-$1" 1 install --answers "${stage}/answers/m-$1.env"
  expect_output "m-$1" "$2"
  hrun sh -c '! test -e "$1/$3" && ! test -e "$2/$3" && [ -z "$(find "$1" -maxdepth 1 -name ".$3.release.*")" ]' \
    check "$etc_root" "$state_root" "$m" || fail "m-$1: the refused install made or left a directory."
}
signage=https://github.com/ZayinSoftware/Signage
pin="example 0.1.0 any ${signage}"
module_answers wrong-digest "${pin} $(printf '0%.0s' {1..64}) prerelease"
module_refused wrong-digest "module example 0.1.0's package does not have its pinned SHA-256; nothing was opened or made"
module_answers not-catalogued "other 0.1.0 any https://github.com/ZayinSoftware/Other ${module_sha256} prerelease"
module_refused not-catalogued "module other from https://github.com/ZayinSoftware/Other is not in the reviewed module catalog"
module_answers other-repository "example 0.1.0 any https://github.com/ZayinSoftware/Elsewhere ${module_sha256} prerelease"
module_refused other-repository "module example from https://github.com/ZayinSoftware/Elsewhere is not in the reviewed module catalog"
module_answers not-github "example 0.1.0 any https://git.example.org/ZayinSoftware/Signage ${module_sha256} prerelease"
module_refused not-github "MODULE_1 must be '<module id> <version> <target> <repository on GitHub, https://github.com/<owner>/<repository>>"
module_answers no-prerelease-opt-in "${pin} ${module_sha256}"
module_refused no-prerelease-opt-in "module example 0.1.0 is a prerelease, as its signed release manifest says: installing it needs 'prerelease' at the end of its pin"
module_answers no-ca "${pin} ${module_sha256} prerelease" ""
module_refused no-ca "the pinned release verifier could not be obtained (DOWNLOAD_TLS_VERIFICATION_FAILED"
module_answers not-covered "example 0.1.2 any ${signage} ${module_sha256} prerelease"
module_refused not-covered "module example 0.1.2's release was refused: its release authorization did not verify (AUTHORIZATION_MISMATCH"
module_answers other-signer "example 0.1.3 any ${signage} ${module_sha256} prerelease"
module_refused other-signer "module example 0.1.3's release was refused: its release authorization did not verify (AUTHORIZATION_REFUSED"
module_answers no-release "example 0.1.4 any ${signage} ${module_sha256} prerelease"
module_refused no-release "module example has no published release v0.1.4"
pass "refused before anything is made: a wrong digest, a module or repository not in the reviewed catalog, a server other than GitHub, a prerelease without its opt-in, an unverified server, a package its authorization does not cover, another repository's authorization, and no release"

# Interruption and refusal (ADR 0102 §8): nothing installed means the pins may still be corrected; once
# they are recorded, before the first package enters module storage, a run never resumes with others.
module_answers verifier-refused "example 0.1.1 any ${signage} ${bogus_sha256} prerelease"
installer m-verifier-refused 1 install --answers "${stage}/answers/m-verifier-refused.env"
expect_output "a package the verifier refuses" "module example 0.1.1 was refused by the image's verifier; nothing was installed, and its pin may be corrected."
hrun sh -c '! test -e "$1/modules" && [ -z "$(ls -A "$2/modules")" ]' x "${etc_root}/${m}" "${state_root}/${m}" ||
  fail "a package the verifier refused left pins recorded or something in module storage."
module_answers install "${pin} ${module_sha256} prerelease"
fault=modules:recorded
installer m-interrupted-recorded 137 install --answers "${stage}/answers/m-install.env"
fault=modules:installed
installer m-interrupted-installed 137 install --answers "${stage}/answers/m-install.env"
fault=""
hrun grep -qx "pin=${pin} ${module_sha256} prerelease" "${etc_root}/${m}/modules" ||
  fail "the pins were not recorded before the module entered module storage."
stored="$(hrun sha256sum "${state_root}/${m}/modules/example/ekklesia.package.json")"
installer m-resume-other 1 install --answers "${stage}/answers/m-verifier-refused.env"
expect_output "a resume with other pins" "a run never resumes with other packages"
[[ "$(hrun sha256sum "${state_root}/${m}/modules/example/ekklesia.package.json")" == "$stored" ]] ||
  fail "a refused resume changed module storage."
pass "a package the verifier refuses installs nothing, and its pin may be corrected; killed once its pins were recorded, and again once its package was in module storage, a run with other pins is refused, changing nothing"
installer m-install 3 install --answers "${stage}/answers/m-install.env"
expect_output "a module" "Verifying module example 0.1.0 with the image's own verifier."
expect_output "a module" "Required checks passed"
[[ "$(hrun stat -c '%U:%G %a' "${state_root}/${m}/modules/example" "${state_root}/${m}/modules/example/ekklesia.package.json")" == $'root:root 755\nroot:root 644' ]] ||
  fail "the module was not installed root-owned and read-only to others."
hrun grep -q '"id": *"example"' "${state_root}/${m}/modules/example/ekklesia.module.json" ||
  fail "module storage does not hold the example module."
[[ "$(hrun sh -c 'ls -A "$1"' x "${state_root}/${m}/modules")" == example ]] ||
  fail "module storage holds more than the one module."
step_lines="$(grep -E '^==> \[[0-9]+/[0-9]+\] (modules|migrations):' <<<"$output" | sed 's/: .*//')"
[[ "$(sed -n 1p <<<"$step_lines")" == *"modules" && "$(sed -n 2p <<<"$step_lines")" == *"migrations" ]] ||
  fail "the module was not installed before the first migration plan."
pass "the interrupted install resumed with its recorded pins: its digest checked, then the image's own verifier, its identity from its own files, the module installed before the first migration plan; Doctor's required checks pass"
# The exact inventory and every installed file, each break refused and then undone. Nothing is ever
# repaired, replaced or adopted.
m_storage="${state_root}/${m}/modules"
m_record="${etc_root}/${m}/modules"
hrun cp -a "${m_storage}/example" "${stage}/example-installed"
hrun sh -c 'printf "\n" >>"$1/package.json"' x "${m_storage}/example"
installer m-modified-file 1 install --answers "${stage}/answers/m-install.env"
expect_output "a modified file" "module example in module storage is not the recorded package: its files differ from its recorded package metadata."
expect_output "nothing changed" "The installer never repairs, replaces or adopts module storage; nothing was changed."
hrun rm -rf "${m_storage}/example"
hrun cp -a "${stage}/example-installed" "${m_storage}/example"
hrun mkdir "${m_storage}/unexpected"
installer m-unexpected-module 1 install --answers "${stage}/answers/m-install.env"
expect_output "an unexpected module" "module storage holds unexpected, which this installation did not install."
expect_output "nothing changed" "The installer never repairs, replaces or adopts module storage; nothing was changed."
hrun rmdir "${m_storage}/unexpected"
hrun cp -a "$m_record" "${stage}/m-modules-record"
hrun sed -i '/^package=/d' "$m_record"
installer m-incomplete-record 1 install --answers "${stage}/answers/m-install.env"
expect_output "an incomplete record" "the record of this installation's modules is incomplete or damaged: it states 1 module(s), with 1 pin(s) and 0 package entries."
expect_output "nothing changed" "The installer never repairs, replaces or adopts module storage; nothing was changed."
hrun cp -a "${stage}/m-modules-record" "$m_record"
hrun mv "$m_record" "${stage}/m-modules-record-moved"
installer m-missing-record 1 install --answers "${stage}/answers/m-install.env"
expect_output "a missing record" "the record of this installation's modules (${m_record}) is gone."
expect_output "nothing changed" "The installer never repairs, replaces or adopts module storage; nothing was changed."
hrun mv "${stage}/m-modules-record-moved" "$m_record"
# Compared exactly, never as a pattern: an entry whose name, read as one, would match the recorded module.
hrun mkdir "${m_storage}/e.ample"
installer m-pattern-entry 1 install --answers "${stage}/answers/m-install.env"
expect_output "a pattern-like entry" "module storage holds e.ample, which this installation did not install."
hrun rmdir "${m_storage}/e.ample"
# A link is never handed to the verifier: a bind mount would follow it elsewhere.
hrun mv "${m_storage}/example" "${stage}/example-moved"
hrun ln -s "${stage}/example-moved" "${m_storage}/example"
installer m-linked-module 1 install --answers "${stage}/answers/m-install.env"
expect_output "a linked module" "module storage holds example, which is a link or not a directory: nothing there is handed to the verifier."
hrun rm "${m_storage}/example"
hrun mv "${stage}/example-moved" "${m_storage}/example"
hrun mv "$m_storage" "${stage}/m-storage-moved"
hrun ln -s "${stage}/m-storage-moved" "$m_storage"
installer m-linked-storage 1 install --answers "${stage}/answers/m-install.env"
expect_output "linked module storage" "module storage (${m_storage}) is a link or not a directory, or could not be listed."
hrun rm "$m_storage"
hrun mv "${stage}/m-storage-moved" "$m_storage"
pass "the exact inventory and every installed file are verified: a changed file, an unexpected module, an incomplete record and a missing one are each refused, and nothing is repaired, replaced or adopted"
pass "module identifiers are compared exactly, never as patterns, and a link, for a module or for module storage itself, is refused before anything is mounted"
before="$(instance_state "$m")"
hrun sh -c 'grep -v "^MODULE_1=" "$1" >"$2"' x "${stage}/answers/m-install.env" "${stage}/answers/m-recorded.env"
installer m-rerun-recorded 3 install --answers "${stage}/answers/m-recorded.env"
expect_output "a re-run" "modules: done, and verified again"
! grep -qF "Fetching module" <<<"$output" || fail "a re-run fetched the installed module again."
module_answers changed "example 0.1.1 any ${signage} ${module_sha256} prerelease"
installer m-changed 3 install --answers "${stage}/answers/m-changed.env"
expect_output "a changed pin" "the modules pinned in these answers are not the ones installed, and were ignored"
expect_output "a changed pin" "modules: done, and verified again"
diff <(printf '%s\n' "$before") <(printf '%s\n' "$(instance_state "$m")") >&2 ||
  fail "a re-run, or a changed pin, changed the installation."
pass "a re-run keeps the recorded pins and fetches nothing; once modules are installed, another pin is ignored, and says so, changing nothing"

step "Modules from the Dashboard: looked for, removed and installed as the API asks (ADR 0143)"
# This host has no systemd, so what its units would start is started here. What is asked is written as
# the API's own user, and what is told is read by Core's own readers in tests/installer-modules.test.ts.
m_requests="${state_root}/${m}/module-requests"
m_asked=0
m_ask() { # m_ask <the request, after its id>: sets `asked` to its id
  m_asked=$((m_asked + 1))
  asked="$(printf '%032x' "$m_asked")"
  hrun install -m 600 -o 1000 -g 1000 /dev/null "${m_requests}/asked/${asked}.$1"
}
m_told() { hrun cat "${m_requests}/told/${1:-$asked}"; }
expect_told() { # expect_told <description> <state> <step, reason and blocked by, as JSON>
  output_has_text "\"state\":\"$2\",$3," m_told || {
    m_told >&2
    fail "$1: the Dashboard was not told ${2} (${3})."
  }
}
m_module_run() { # m_module_run <name> <expected status>
  installer "m-modules-$1" "$2" maintenance modules --answers "${stage}/answers/m-install.env"
}
m_database() { # m_database <SQL>: as the superuser, through the container's own socket
  docker exec "$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=postgres")" \
    sh -c 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' x "$1"
}
m_api() { docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=api"; }
m_answers() { # whether the API answers anyone; the waiting page, which stands in its place meanwhile, says 503
  docker exec "$(m_api)" node -e "fetch('http://127.0.0.1:3000/api/v1/health/live').then((answer) => process.exit(answer.ok ? 0 : 1), () => process.exit(1))"
}
m_waits_unanswered() { # m_waits_unanswered <when>: every module has started, and the API answers nobody
  for _ in $(seq 1 60); do
    ! hrun test -e "${m_requests}/asked/started" || break
    sleep 1
  done
  hrun test -e "${m_requests}/asked/started" || fail "the API does not say that every module has started, $1."
  ! m_answers || fail "the API answers $1."
}
m_running() {
  [[ "$(docker ps --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=api" --format '{{.Status}}')" == *"(healthy)"* ]]
}
# The module's own database login (ADR 0153): open while the module is installed, otherwise closed. Its
# tables belong to a role of their own all along, though every undoing puts them back as Core's owner role.
expect_login() { # expect_login <open or closed> <when>
  local login
  login="$(m_database "SELECT CASE WHEN rolcanlogin AND rolpassword IS NOT NULL THEN 'open'
      WHEN NOT rolcanlogin AND rolpassword IS NULL THEN 'closed' ELSE 'neither' END
    FROM pg_authid WHERE shobj_description(oid, 'pg_authid') LIKE '%purpose=module; module=example; database=%'")"
  [[ "$login" == "$1" ]] || fail "the module's database login is ${login:-missing}, not $1, $2."
  [[ "$(m_database "SELECT count(*) > 0 AND bool_and(shobj_description(relowner, 'pg_authid') IS NOT DISTINCT FROM
        'ekklesia database role v1; purpose=module-tables; module=example; database=' || current_database())
      FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND starts_with(relname, 'example_')")" == t ]] ||
    fail "the module's tables do not belong to the module, $2."
}
expect_login open "once its installation was made"
none_told='"step":null,"reason":null,"blockedBy":null'
[[ "$(hrun stat -c '%u %a' "${m_requests}/asked" "${m_requests}/told")" == $'1000 700\n0 750' ]] ||
  fail "the Dashboard's requests are not in a directory of the API's own, and their answers in one it can only read."
api="$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=api")"
docker exec "$api" sh -c ': >"$EKKLESIA_MODULE_REQUESTS_DIR/asked/not-a-request" && ! touch "$EKKLESIA_MODULE_REQUESTS_DIR/told/x"' 2>/dev/null ||
  fail "the API cannot ask, or can write what it is told."
# The audit worker is told of the closed door and nothing else (ADR 0152 §6).
docker exec "$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=audit")" \
  sh -c 'cd "$EKKLESIA_MODULE_REQUESTS_DIR" && test "$(ls)" = told && ls told >/dev/null && ! touch told/x' 2>/dev/null ||
  fail "the audit worker cannot read what it is told, can write it, or sees what the API asks."
before="$(hrun cat "$m_record")"
m_ask look
m_module_run look 0
expect_output "a name that is no request" "something that is no request was in ${m_requests}/asked; it was removed."
[[ -z "$(hrun ls -A "${m_requests}/asked")" ]] || fail "something that is no request was left where the API asks."
expect_told "a look" done "$none_told"
# Newer releases of the installed module, each refused on the way to being offered.
expect_output "another signer" "module example 0.1.3's release was refused: its release authorization did not verify (AUTHORIZATION_REFUSED"
expect_output "a package not covered" "module example 0.1.2's release was refused: its release authorization did not verify (AUTHORIZATION_MISMATCH"
expect_output "a package the image refuses" "module example 0.1.1's package was refused by the image's checks; it is not offered."
hrun grep -q '"modules":\[\],"left":\[\]}$' "${m_requests}/told/modules.json" || fail "a release that was refused is offered."
output_has_text "$api" docker ps --quiet --no-trunc || fail "a look stopped the API."
pass "a look asks about every module of the catalog, offers no release whose authorization or package is refused, and stops nothing; what the API writes that is no request is removed, and it cannot write what it is told"

m_permissions() { # m_permissions <state>: the module's permissions whose records are in that state
  m_database "SELECT permission_id FROM ekklesia_core_permission_record WHERE module_id = 'example' AND state = '$1' ORDER BY permission_id COLLATE \"C\""
}
m_access="${state_root}/${m}/module-access/example"
active="$(m_permissions active)"
(($(grep -c . <<<"$active") > 1)) || fail "the installed module's permissions are not active."
m_database "INSERT INTO example_records (id, value) VALUES (gen_random_uuid(), 'kept through a removal')"
m_ask remove.example
m_module_run remove 0
expect_told "a removal" done "$none_told"
[[ -z "$(hrun ls -A "$m_storage")" && "$(hrun cat "$m_record")" == selection=0 ]] ||
  fail "a removed module is still in module storage, or in the record."
m_running || fail "the API is not healthy once a module was removed."
expect_login closed "once it was removed"
[[ "$(m_database "SELECT count(*) FROM example_records WHERE value = 'kept through a removal'")" == 1 ]] ||
  fail "removing a module removed its data."
[[ "$(hrun cat "$m_access")" == "$active" && "$(m_permissions dormant)" == "$active" ]] ||
  fail "removing a module did not suspend its permissions, or not keep which were active."
# As one that waited for review when the module was removed: it isn't among what is kept.
in_review="$(sed -n 1p <<<"$active")"
returning="$(sed 1d <<<"$active")"
hrun sed -i 1d "$m_access"
m_ask look
m_module_run look-removed 0
hrun grep -qF "\"returns\":[\"${returning//$'\n'/\",\"}\"]" "${m_requests}/told/modules.json" ||
  fail "the offer does not name exactly the access that comes back with the module."
m_offer() { # m_offer <version>: the digest of the offer of that version of example, if that is what is offered
  hrun sed -n -E 's/.*"state":"ready","digest":"([0-9a-f]{64})","offer":\{"format":1,"module":\{"id":"example",.*"version":"'"${1//./\\.}"'".*/\1/p' \
    "${m_requests}/told/modules.json"
}
offer="$(m_offer 0.1.0)"
[[ -n "$offer" && "$offer" == "$(hrun sha256sum "${state_root}/${m}/module-offers/example/offer.json" | awk '{ print $1 }')" ]] ||
  fail "the removed module's newest release that suits is not offered by its offer's SHA-256."
pass "a module is removed as asked: its package and its record go, its data stays, its database login is closed, the API is healthy without it, and its newest release that suits is offered, with the access that comes back named"

m_ask "install.example.$(printf '0%.0s' {1..64})"
m_module_run other-offer 0
expect_told "an offer that was never made" failed '"step":null,"reason":"OFFER_CHANGED","blockedBy":null'
m_ask "install.example.${offer}"
fault=module-change:migrated
m_module_run cut-off 137
fault=""
[[ "$(hrun ls -A "$m_storage")" == example && -z "$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=api")" ]] ||
  fail "the run was not killed with the module in place and the API stopped."
expect_login open "once its migrations were applied"
installer m-during-module-change 1 install --answers "${stage}/answers/m-install.env"
expect_output "an install during a module change" "instance ${m}'s modules are being changed (module example being installed"
m_module_run resumed 0
expect_told "a cut-off installation" failed '"step":null,"reason":"FAILED","blockedBy":null'
[[ -z "$(hrun ls -A "$m_storage")" ]] || fail "an installation cut off before the API started was not undone."
hrun sh -c '! test -e "$1/module-change.journal" && ! test -e "$1/module-change"' x "${state_root}/${m}" ||
  fail "a module change that was undone left its journal, or what it held."
m_running || fail "the API is not healthy once a cut-off installation was undone."
expect_login closed "once a cut-off installation was undone"
pass "an offer that was never made installs nothing; an installation cut off with the API stopped keeps every other run out, and the next one undoes it and starts the API again"

# Cut off once everything about it is well, but before it is decided. Nobody may be answered then: not by
# an API that is started again by itself either, as after a power cut.
m_ask "install.example.${offer}"
fault=module-change:checked
m_module_run cut-off-undecided 137
fault=""
m_waits_unanswered "before an installation is decided"
waiting="$(m_api)"
docker stop "$waiting" >/dev/null && hrun rm "${m_requests}/asked/started" && docker start "$waiting" >/dev/null ||
  fail "the API's container could not be started again."
m_waits_unanswered "before an installation is decided, once it was started again by itself"
m_module_run install 0
expect_told "an installation" done "$none_told"
m_answers || fail "the API does not answer once the installation is decided."
m_running || fail "the API is not healthy with the module installed."
expect_login open "once it was installed again"
[[ "$(hrun cat "$m_record")" == "$before" ]] || fail "the record of a module installed again is not what its first install recorded."
[[ "$(m_database "SELECT count(*) FROM example_records WHERE value = 'kept through a removal'")" == 1 ]] ||
  fail "a module installed again did not find its data."
[[ "$(m_permissions active)" == "$returning" && "$(m_permissions pending_review)" == "$in_review" ]] ||
  fail "installing a module again did not give back exactly the access its offer named."
installer m-after-modules 3 install --answers "${stage}/answers/m-install.env"
expect_output "an install after a module change" "modules: done, and verified again"
pass "an installation cut off once its module had started, with nobody answered until it is decided, is finished by the next run: its record is exactly a first install's, it finds its data again, the access its offer named is given back and the rest waits, and an install run verifies it like any other"

# Versions that do more as they start than write their own records: they replace one stored file, delete
# another, tell an outside service, and add a record by themselves (newer-example-module.mjs). 0.1.5
# changes what is stored with a migration too, and doesn't start.
m_ask remove.example
m_module_run remove-again 0
expect_told "a second removal" done "$none_told"
m_files() { # m_files [put]: the module's stored files, `<key>=<content>` each; put stores two of them first
  docker exec -i -w /opt/ekklesia/apps/api "$(m_api)" node --input-type=module - "$@" <<'JS'
import { createModuleStorage, createS3StorageProvider, createStorageProviderConfig } from "@ekklesia/core/storage";
const { env } = process;
const config = createStorageProviderConfig(
  {
    accessKey: env.S3_ACCESS_KEY,
    bucketPrefix: env.S3_BUCKET_PREFIX,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    region: env.S3_REGION,
    secretKey: env.S3_SECRET_KEY,
  },
  { environment: env.NODE_ENV },
);
const provider = createS3StorageProvider(config);
const files = createModuleStorage({
  bucketPrefix: config.bucketPrefix,
  logicalBucketIds: ["files"],
  moduleId: "example",
  provider,
}).bucket("files");
if (process.argv.includes("put")) {
  for (const key of ["leaving", "picture"]) {
    await files.put(key, new TextEncoder().encode("old"), { contentType: "text/plain" });
  }
}
for (const { key } of (await files.list()).objects) {
  console.log(`${key}=${await new Response((await files.get(key)).body).text()}`);
}
await provider.close();
JS
}
# Everything the module has stored in the database, and what was applied for it, as one number.
m_stored() {
  m_database "SELECT md5(string_agg(line, chr(10) ORDER BY line)) FROM (
    SELECT id || ' ' || value AS line FROM example_records
    UNION ALL SELECT table_name || '.' || column_name || ' ' || data_type FROM information_schema.columns WHERE starts_with(table_name, 'example_')
    UNION ALL SELECT module_id || ' ' || m::text FROM ekklesia_core_migrations m WHERE module_id = 'example') AS stored"
}
outside="${project}-outside"
docker run --detach --name "$outside" "${label[@]}" --network "ekklesia-${m}_egress" --network-alias outside.installer.test \
  "$github_image" node -e 'require("node:http").createServer((request, response) => {
    console.log(`${request.method} ${request.url}`);
    response.end();
  }).listen(8080)' >/dev/null || fail "the outside service did not start."
heard() { docker logs "$outside" 2>&1; }
files_before="$(m_files put)"
[[ "$files_before" == $'leaving=old\npicture=old' ]] || fail "the module's files could not be stored: ${files_before}"
stored_before="$(m_stored)"
[[ "$stored_before" =~ ^[0-9a-f]{32}$ ]] || fail "what the module has stored could not be read."
unchanged_elsewhere() { # unchanged_elsewhere <when>
  [[ "$(m_files)" == "$files_before" ]] || fail "a stored file changed, $1."
  [[ -z "$(heard)" ]] || fail "an outside service was told something, $1."
  [[ "$(m_database "SELECT count(*) FROM example_records WHERE value = 'by itself'")" == 0 ]] ||
    fail "the module began work of its own, $1."
}
github_publish_module 0.1.5
m_ask look
m_module_run look-not-starting 0
offer="$(m_offer 0.1.5)"
[[ -n "$offer" ]] || fail "the module's newer release is not offered."
m_ask "install.example.${offer}"
m_module_run not-starting 0
expect_told "a version that does not start" failed '"step":null,"reason":"NOT_STARTED","blockedBy":null'
m_running || fail "the API is not healthy once an installation was undone."
expect_login closed "once a version that does not start was undone"
[[ -z "$(hrun ls -A "$m_storage")" ]] || fail "a version that does not start is still in module storage."
[[ "$(m_stored)" == "$stored_before" ]] || fail "undoing an installation did not put back exactly what the module had stored."
unchanged_elsewhere "though the installation was undone"
pass "a version that changes what is stored, with its migration and as it starts, and then doesn't start is undone: every row, column and migration is as it was, no stored file changed, and nothing outside heard of it"

github_publish_module 0.1.6
m_ask look
m_module_run look-starting 0
offer="$(m_offer 0.1.6)"
[[ -n "$offer" ]] || fail "the module's newest release is not offered."
m_ask "install.example.${offer}"
fault=module-change:checked
m_module_run starting-cut-off 137
fault=""
m_waits_unanswered "before a version that reaches further is decided"
[[ "$(m_database "SELECT count(*) FROM example_records WHERE value = 'kept through a removal, started'")" == 1 ]] ||
  fail "the version did not write its own records as it started."
unchanged_elsewhere "before it was decided"
waiting="$(m_api)"
docker kill "$waiting" >/dev/null && hrun rm "${m_requests}/asked/started" && docker start "$waiting" >/dev/null ||
  fail "the API's container could not be started again."
m_waits_unanswered "before a version that reaches further is decided, once it was started again by itself"
unchanged_elsewhere "before it was decided, after a power cut"
m_module_run starting-finished 0
expect_told "a version that reaches further" done "$none_told"
m_running || fail "the API is not healthy with the version that reaches further."
[[ "$(m_permissions active)" == "$returning" && "$(m_permissions pending_review)" == "$in_review" ]] ||
  fail "the access the module had was not given back once, though an installation in between was undone."
expect_login open "once a newer version was installed"
for _ in $(seq 1 30); do
  [[ "$(m_files)" != picture=new || -z "$(heard)" ]] || break
  sleep 1
done
[[ "$(m_files)" == picture=new ]] || fail "what the module changed in its files was not done once it was decided."
[[ "$(heard)" == "POST /reminders" ]] || fail "the outside service was not told exactly once, once it was decided: $(heard)"
[[ "$(m_database "SELECT count(*) FROM example_records WHERE value = 'by itself'")" == 1 ]] ||
  fail "the module's own work was not done exactly once."
docker rm --force "$outside" >/dev/null
pass "a version whose start replaces and deletes files, and has work and an outside service waiting, does none of it before it is decided, not through a power cut either, and all of it, once, afterwards"

github_publish_module 0.2.0
m_ask look
m_module_run look-newer 0
offer="$(m_offer 0.2.0)"
[[ -n "$offer" ]] || fail "the installed module's newer release is not offered."
m_ask "update.example.${offer}"
m_module_run update 0
expect_told "an update" done "$none_told"
m_running || fail "the API is not healthy with the module updated."
hrun grep -q '"version": *"0\.2\.0"' "${m_storage}/example/ekklesia.module.json" || fail "the update is not in module storage."
hrun grep -q '^pin=example 0\.2\.0 any ' "$m_record" || fail "the record does not name the update."
hrun sh -c '! test -e "$1/module-change" && ! test -e "$1/module-access/example"' x "${state_root}/${m}" ||
  fail "an update left what it could have been undone with, or the access of a module that is installed."
[[ "$(m_permissions active)" == "$returning" && "$(m_permissions pending_review)" == "$in_review" ]] ||
  fail "an update gave or took access."
before="$(hrun cat "$m_record")"
hrun sh -c '! test -e "$1/module-back/example"' x "${state_root}/${m}" ||
  fail "an update that does not say the version before can go on left a way back."
pass "a module is updated to exactly the approved offer, and recorded; nobody's access changes with it"

github_publish_module 0.2.1
m_ask look
m_module_run look-undoable 0
offer="$(m_offer 0.2.1)"
[[ -n "$offer" ]] || fail "the update that can be undone is not offered."
output_has_text '"back":true' m_told modules.json || fail "the offer does not say that there will be a way back."
m_ask "update.example.${offer}"
m_module_run update-undoable 0
expect_told "an update that can be undone" done "$none_told"
hrun grep -q '^pin=example 0\.2\.1 any ' "$m_record" || fail "the record does not name the update that can be undone."
m_database "INSERT INTO example_records (id, value) VALUES (gen_random_uuid(), 'entered with the newer version')"
stored_before="$(m_stored)"
[[ "$stored_before" =~ ^[0-9a-f]{32}$ ]] || fail "what the module has stored could not be read."
# With what that version declares, by which the window says who can use it then.
back="$(hrun sed -n -E 's/.*"back":\[\{"digest":"([0-9a-f]{64})","offer":\{"format":1,"module":"example","version":"0\.2\.0".*"permissions":\[\{"id":"example\..*/\1/p' "${m_requests}/told/modules.json")"
[[ -n "$back" ]] || fail "the version before the update is not told as one to go back to."
m_ask "back.example.${back}"
fault=module-change:checked
m_module_run back-cut-off 137
fault=""
m_waits_unanswered "before going back is decided"
m_module_run back-finished 0
expect_told "going back to the version before" done "$none_told"
m_running || fail "the API is not healthy with the version before the update."
hrun grep -q '"version": *"0\.2\.0"' "${m_storage}/example/ekklesia.module.json" || fail "the version before the update is not in module storage."
[[ "$(hrun cat "$m_record")" == "$before" ]] || fail "going back did not leave exactly the record there was before the update."
[[ "$(m_stored)" == "$stored_before" ]] || fail "going back changed what the module has stored."
[[ "$(m_permissions active)" == "$returning" && "$(m_permissions pending_review)" == "$in_review" ]] ||
  fail "going back gave or took access."
hrun sh -c '! test -e "$1/module-change" && ! test -e "$1/module-back/example"' x "${state_root}/${m}" ||
  fail "going back left something to go back to."
[[ -n "$(m_offer 0.2.1)" ]] || fail "the newer version is not offered again once somebody went back."
installer m-after-going-back 3 install --answers "${stage}/answers/m-install.env"
expect_output "an install after going back" "modules: done, and verified again"
pass "an update that the version before can go on after is undone by an owner's request, through a power cut: the version before, its record and its access are as they were, and what was entered since stays"

github_publish_module 0.3.0
m_ask look
m_module_run look-migration 0
offer="$(m_offer 0.3.0)"
[[ -n "$offer" ]] || fail "the update with a migration is not offered."
stored_before="$(m_stored)"
[[ "$stored_before" =~ ^[0-9a-f]{32}$ ]] || fail "what the module has stored could not be read."
m_ask "update.example.${offer}"
fault=module-change:migrated
m_module_run update-cut-off 137
fault=""
[[ "$(m_database "SELECT count(*) FROM example_records WHERE value LIKE 'kept through a removal, started%, rewritten'")" == 1 ]] ||
  fail "the run was not killed with the update's migration applied."
m_module_run update-undone 0
expect_told "a cut-off update" failed '"step":null,"reason":"FAILED","blockedBy":null'
[[ "$(m_stored)" == "$stored_before" ]] || fail "undoing an update did not put back exactly what the module had stored."
[[ "$(hrun cat "$m_record")" == "$before" ]] || fail "undoing an update changed the record."
hrun grep -q '"version": *"0\.2\.0"' "${m_storage}/example/ekklesia.module.json" || fail "undoing an update left the new version in module storage."
m_running || fail "the API is not healthy once an update was undone."
installer m-after-module-updates 3 install --answers "${stage}/answers/m-install.env"
expect_output "an install after an undone update" "modules: done, and verified again"
pass "an update cut off once its migration was applied is undone: what the module had stored, its history, its package and its record are exactly as they were, and the API is healthy"

# Cut off right after the API may answer: what is entered from then on is never lost.
m_ask "update.example.${offer}"
fault=module-change:answering
m_module_run update-answering 137
fault=""
m_answers || fail "the API does not answer once the update is decided."
hrun sh -c 'test -e "$1/module-change.journal" && ! test -e "$1/module-change"' x "${state_root}/${m}" ||
  fail "the API answers while the update could still be undone."
m_database "INSERT INTO example_records (id, value, mark) VALUES (gen_random_uuid(), 'entered at once', 'new')"
m_module_run update-finished 0
expect_told "an update cut off once it was decided" done "$none_told"
[[ "$(m_database "SELECT count(*) FROM example_records WHERE value = 'entered at once' AND mark = 'new'")" == 1 ]] ||
  fail "what was entered right after an update was decided is lost."
hrun grep -q '^pin=example 0\.3\.0 any ' "$m_record" || fail "the record does not name the update that was finished."
m_running || fail "the API is not healthy once a decided update was finished."
installer m-after-finished-update 3 install --answers "${stage}/answers/m-install.env"
expect_output "an install after a finished update" "modules: done, and verified again"
pass "an update cut off once it was decided is finished, with what was entered in the meantime"

# What an update of the platform does before anyone is asked (ADR 0176): it looks for each module's version
# that goes with the new release, and has that release check them together, which loads what each says of its
# tables. 0.4.0 refuses to say it where anything of an installation is in reach (newer-example-module.mjs). The
# release in hand here is the installed one. The same checks beside the installation show that 0.4.0 does look.
github_publish_module 0.4.0
hrun sh -c 'cat >"$1"' x "${stage}/modules-for-release.sh" <<'EOF'
source deploy/ekklesia-install
module_look_due() {
  local kept="${state_directory}/update-offer/modules"
  modules_for "$kept" "$checkout" "$(recorded_composition revision)" "$image_tag"
  release_checks=$((release_checks + 100))
  modules_look
  modules_fit || die "what becomes of the modules could not be said."
  sed 's/^/It fits: /' "$kept/fit"
  in_module_set "$kept/set" migrate node core/dist/cli/validate-modules.js || true
  rm -rf -- "${kept%/*}"
  return 1
}
main "$@"
EOF
m_untouched() { # everything of M but what the installer writes down for itself
  hrun cat "$m_record"
  host tree "$m_storage"
  m_stored
  docker ps --all --no-trunc --filter "label=com.docker.compose.project=ekklesia-${m}" --format '{{.Names}} {{.ID}} {{.State}}' | sort
}
before="$(m_untouched)"
output="$(hrun bash "${stage}/modules-for-release.sh" maintenance modules --answers "${stage}/answers/m-install.env" 2>&1)" || {
  printf '%s\n' "$output" | tail -n 40 >&2
  fail "the modules for another release could not be looked for."
}
expect_output "a module's version for another release" "It fits: example update 0.4.0"
expect_output "the same checks beside the installation" "[MODULE_SCHEMA_IMPORT_FAILED] example"
[[ "$(m_untouched)" == "$before" ]] || fail "looking for the modules that go with another release changed the installation."
pass "the modules that go with another release of the platform are looked for and checked together out of reach of the installation's credentials, files and network, and nothing of it changes"

step "First use: the password breach check, and the initial owner"
hrun grep -qx 'password-breach-check=off' "${etc_root}/${m}/first-use" ||
  fail "M's breach check was not recorded as off, the default."
hrun grep -qx 'EKKLESIA_PASSWORD_BREACH_CHECK=off' "${etc_root}/${m}/env/ekklesia.env" ||
  fail "M's ekklesia.env does not say the breach check is off."
hrun sh -c 'cat "$1"; echo "PASSWORD_BREACH_CHECK=https://127.0.0.1:9"' x "${stage}/answers/m-install.env" |
  put "${stage}/answers/m-breach-changed.env"
before="$(instance_state "$m")"
installer m-breach-implicit 1 install --answers "${stage}/answers/m-breach-changed.env"
expect_output "an implicit change" "An install run never changes it: use ekklesia-install configure --password-breach-check <value>."
[[ "$(instance_state "$m")" == "$before" ]] || fail "a refused change of the breach check changed M."
pass "the breach check is off by default and recorded; an install run that would change it is refused, changing nothing"
m_api_breach_check() {
  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$(m_api)" | sed -n 's/^EKKLESIA_PASSWORD_BREACH_CHECK=//p'
}
api_before="$(m_api)"
fault=configure:env
installer m-configure-interrupted 137 configure --answers "${stage}/answers/m-install.env" --password-breach-check https://127.0.0.1:9
fault=""
installer m-after-interrupted-configure 1 install --answers "${stage}/answers/m-install.env"
expect_output "a half-made configure" "a configure run was interrupted: ekklesia.env's breach check differs from the one recorded for this installation."
installer m-configure 0 configure --answers "${stage}/answers/m-install.env" --password-breach-check https://127.0.0.1:9
expect_output "configure" "The password breach check is now https://127.0.0.1:9."
expect_output "configure" "are sent to your range server, https://127.0.0.1:9"
hrun grep -qx 'EKKLESIA_PASSWORD_BREACH_CHECK=https://127.0.0.1:9' "${etc_root}/${m}/env/ekklesia.env" ||
  fail "configure did not write the breach check to ekklesia.env."
api_after="$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${m}" --filter "label=com.docker.compose.service=api")"
[[ -n "$api_after" && "$api_after" != "$api_before" ]] || fail "configure did not recreate the API with the new setting."
installer m-after-configure 3 install --answers "${stage}/answers/m-install.env"
installer m-configure-again 0 configure --answers "${stage}/answers/m-install.env" --password-breach-check https://127.0.0.1:9
expect_output "configure, unchanged" "The password breach check is already https://127.0.0.1:9; nothing was changed."
fault=configure:recorded
installer m-configure-off-interrupted 137 configure --answers "${stage}/answers/m-install.env" --password-breach-check off
fault=""
[[ "$(m_api_breach_check)" == https://127.0.0.1:9 ]] || fail "the interrupted configure changed the running API."
installer m-after-recorded-configure 1 install --answers "${stage}/answers/m-install.env"
expect_output "a configure that left the API behind" "a configure run was interrupted: the running API still has the previous breach check."
# A Docker inspection that fails stops configure, with nothing changed: never read as "no API".
output="$(host stub-docker "fail=.Config.Env" -- configure --answers "${stage}/answers/m-install.env" \
  --password-breach-check off 2>&1)" && fail "configure reported success when Docker could not inspect the API."
expect_output "a failed inspection" "Docker could not say what instance ${m}'s API was started with; nothing was changed."
[[ "$(m_api_breach_check)" == https://127.0.0.1:9 ]] || fail "a configure stopped by Docker changed the API."
installer m-configure-off 0 configure --answers "${stage}/answers/m-install.env" --password-breach-check off
expect_output "configure, finishing" "The password breach check is now off."
[[ "$(m_api_breach_check)" == off ]] || fail "configure, run again, did not recreate the API with its setting."
pass "configure changes the breach check, explicitly: ekklesia.env, the record and the API; a re-run keeps it, and configure again changes nothing"
pass "an interrupted configure: an install run refuses and says how to finish it, whether the file and the record disagree or the API still has the old setting; a Docker inspection that fails stops configure, changing nothing; configure, run again, finishes it"

owner_password="$(openssl rand -hex 24)"
fault=owner:after
installer_with_password m-owner 137 "$owner_password" install --answers "${stage}/answers/m-install.env"
fault=""
expect_output "the owner" "The password breach check is off: the password is judged by the local policy alone"
expect_output "the owner" "Initial platform owner created successfully."
installer m-owner-resumed 0 install --answers "${stage}/answers/m-install.env"
expect_output "the owner, resumed" "The initial owner's bootstrap has already completed; nothing is asked for."
expect_output "the owner, resumed" "is installed, with its initial owner"
installer m-after-owner 0 install --answers "${stage}/answers/m-install.env"
expect_output "after the owner" "owner: done, and verified again"
! grep -qF "Initial platform owner" <<<"$output" || fail "a run after the owner was created ran the initial-owner command again."
pass "the owner is created only with a password on standard input, after Doctor; killed before its step was recorded, the next run finds the bootstrap complete and asks for nothing; a later run never runs the command again"
harness_checkout="${stage}/src"
# GitHub is not contacted from here on: the harness is back on the Docker host's network.
harness_network=host

# --- Networking: an existing proxy, same and split origins, host names of their own -------------

step "Networking: an existing proxy, same and split origins, private mode, host names of their own"
caddy_image="$(sed -n 's/^[[:space:]]*image: \(caddy:[^[:space:]]*\)$/\1/p' deploy/compose.proxy.yaml)"
[[ "$caddy_image" == caddy:*@sha256:* ]] || fail "compose.proxy.yaml's pinned Caddy image was not found."

# ingress_address <instance>: the proxy's address on the instance's ingress network.
ingress_address() {
  local subnet
  subnet="$(docker network inspect --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}' "ekklesia-$1_ingress")" ||
    fail "$1 has no ingress network."
  printf '%s.254' "${subnet%.0/24}"
}

# stand_in_start <instance>: a stand-in for the operator's own proxy. The pinned Caddy of
# compose.proxy.yaml, with exactly the routes the installer wrote and, TEST-ONLY, Caddy's internal CA
# instead of ACME, started on the instance's ingress network at the proxy's address, where
# `docker network connect --ip` puts an operator's proxy. Its CA lands in the stage, readable.
stand_in_start() {
  local instance="$1" name="${project}-proxy-${1##*-}" address
  address="$(ingress_address "$instance")"
  printf '{\n\tlocal_certs\n\tskip_install_trust\n}\nimport /etc/caddy/routes/Caddyfile\n' |
    hrun sh -c 'cat >"$1" && chmod 644 "$1"' put "${stage}/stand-in-${instance}.Caddyfile"
  docker run --detach --name "$name" "${label[@]}" --network "ekklesia-${instance}_ingress" --ip "$address" \
    --tmpfs /data --tmpfs /config \
    -v "${stage}/stand-in-${instance}.Caddyfile:/etc/caddy/Caddyfile:ro" \
    -v "${etc_root}/${instance}/routes:/etc/caddy/routes:ro" \
    -v "${etc_root}/${instance}/routes/ca.crt:/etc/caddy/ekklesia-${instance}-ca.crt:ro" \
    "$caddy_image" >/dev/null || fail "the stand-in proxy for ${instance} did not start."
  for _ in $(seq 1 60); do
    docker exec "$name" test -s /data/caddy/pki/authorities/local/root.crt 2>/dev/null && break
    sleep 1
  done
  docker exec "$name" cat /data/caddy/pki/authorities/local/root.crt |
    hrun sh -c 'cat >"$1" && chmod 644 "$1"' put "${stage}/stand-in-${instance}-ca.crt" ||
    fail "the stand-in proxy for ${instance} made no CA."
  # The smoke client trusts the stand-in's CA, for the proxy, and the installation's, for object storage.
  hrun sh -c 'cat "$1" "$2" >"$3" && chmod 644 "$3"' put "${stage}/stand-in-${instance}-ca.crt" \
    "${etc_root}/${instance}/routes/ca.crt" "${stage}/stand-in-${instance}-client-ca.pem" ||
    fail "the stand-in client's CA bundle for ${instance} could not be made."
}

# stand_in_client <instance> <mode> [<owner password> [<Dashboard host name>]]: the deploy smoke's own
# client (scripts/lib/deploy-smoke-client.mjs) on the ingress network, every request through the
# stand-in by host name, with the stand-in's CA trusted.
stand_in_client() {
  local instance="$1" mode="$2" password="${3:-}" dashboard="${4:-}" address image hosts own=() storage_address
  address="$(ingress_address "$instance")"
  # The edge checks exhaust the sign-in limiter for their own address on purpose. The session check
  # signs in from a fixed address of its own, outside the range Docker hands out, as the deploy smoke's
  # does, so its limiter bucket is its own. The API itself is at .252 (ADR 0152 §10).
  [[ "$mode" != session ]] || own=(--ip "${address%.254}.250")
  image="$(docker image ls --filter "label=org.ekklesia.install.instance=${instance}" --format '{{.Repository}}:{{.Tag}}')" ||
    fail "${instance}'s image could not be listed."
  hosts=(--add-host "${instance}.installer.test:${address}" --add-host "storage.${instance}.installer.test:${address}")
  [[ -z "$dashboard" ]] || hosts+=(--add-host "${dashboard}:${address}")
  # The storage check writes as the API does, to object storage by its service name and certificate:
  # on the ingress network, at object storage's own address there.
  storage_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"ekklesia-${instance}_ingress\").IPAddress}}" \
    "ekklesia-${instance}-object-storage-1")" || fail "${instance}'s object storage could not be inspected."
  hosts+=(--add-host "object-storage:${storage_address}")
  # The storage delivery check signs its own URLs with the installation's S3 keys, and the session check
  # signs in as the owner: given to the client through its environment, never on a command line.
  S3_ACCESS_KEY="$(hrun sed -n 's/^S3_ACCESS_KEY=//p' "${etc_root}/${instance}/env/ekklesia.env")" \
    S3_SECRET_KEY="$(hrun sed -n 's/^S3_SECRET_KEY=//p' "${etc_root}/${instance}/env/ekklesia.env")" \
    SMOKE_OWNER_PASSWORD="$password" \
    docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges "${label[@]}" -e S3_ACCESS_KEY -e S3_SECRET_KEY \
    --network "ekklesia-${instance}_ingress" "${own[@]}" "${hosts[@]}" \
    -e NODE_EXTRA_CA_CERTS=/smoke/ca.pem -e "SMOKE_HOSTNAME=${instance}.installer.test" \
    -e "SMOKE_DASHBOARD_HOSTNAME=${dashboard}" -e "SMOKE_STORAGE_HOSTNAME=storage.${instance}.installer.test" \
    -e "SMOKE_OWNER_EMAIL=owner@${instance}.installer.test" -e SMOKE_OWNER_PASSWORD \
    -v "${repository_root}/scripts/lib/deploy-smoke-client.mjs:/smoke/client.mjs:ro" \
    -v "${stage}/stand-in-${instance}-client-ca.pem:/smoke/ca.pem:ro" \
    --entrypoint node "$image" /smoke/client.mjs "$mode"
}

# A host name another installation under the root uses, in another role, is refused before anything is
# made: from its `network` file, and from its env file as an installation made before S3a has. The
# other installation is R, the installation this part makes first.
answers_for "$x" "PROXY=existing"$'\n' | sed "s/^STORAGE_HOSTNAME=.*/STORAGE_HOSTNAME=${r}.installer.test/" |
  put "${stage}/answers/x-taken.env"
installer x-hostname-taken 1 install --answers "${stage}/answers/x-taken.env"
expect_output "a used host name" "${r}.installer.test is already a host name of ${r}"
hrun mv "${etc_root}/${r}/network" "${stage}/network-r"
installer x-hostname-taken-before-s3a 1 install --answers "${stage}/answers/x-taken.env"
expect_output "a used host name, before S3a" "${r}.installer.test is already a host name of ${r}"
hrun mv "${stage}/network-r" "${etc_root}/${r}/network"
answers_for "$x" "PROXY=existing"$'\n' | sed "s/^HOSTNAME=.*/HOSTNAME=dashboard.${m}.installer.test/" |
  put "${stage}/answers/x-taken-dashboard.env"
installer x-dashboard-taken 1 install --answers "${stage}/answers/x-taken-dashboard.env"
expect_output "a used Dashboard host name" "dashboard.${m}.installer.test is already a host name of ${m}"
hrun test ! -e "${etc_root}/${x}" || fail "a refused install with a used host name made a directory."
pass "a host name another installation under the root uses, in any role, is refused before anything is made, whether that installation was recorded by S3a or before it"

# X: behind an existing proxy, same origin, private (the default). Installed before its proxy exists.
x_password="$(openssl rand -hex 24)"
answers_for "$x" "PROXY=existing"$'\n' | put "${stage}/answers/x.env"
installer_with_password x-install 0 "$x_password" install --answers "${stage}/answers/x.env"
expect_output "X, before its proxy" "Local readiness: waiting for your proxy. Connect it, then run the installer again:"
expect_output "X, before its proxy" "docker network connect --ip $(ingress_address "$x") ekklesia-${x}_ingress <your proxy's container>"
x_network="$(docker network inspect --format '{{.Internal}} {{range .IPAM.Config}}{{.Subnet}} {{.IPRange}}{{end}}' "ekklesia-${x}_ingress")" ||
  fail "X's ingress network could not be inspected."
[[ "$x_network" =~ ^true\ 10\.249\.(2[2-4][0-9])\.0/24\ 10\.249\.([0-9]+)\.0/25$ && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]] ||
  fail "X's ingress network is '${x_network}', not internal on a /24 of 10.249.220-249 handing out only its lower half."
x_members="$(docker network inspect --format '{{range .Containers}}{{.Name}}{{println}}{{end}}' "ekklesia-${x}_ingress")" ||
  fail "X's ingress network could not be inspected."
[[ "$(sort <<<"$x_members" | sed '/^$/d' | tr '\n' ' ')" == "ekklesia-${x}-api-1 ekklesia-${x}-object-storage-1 " ]] ||
  fail "X's ingress network holds '${x_members//$'\n'/ }', not exactly its API and object storage."
host routes "${etc_root}/${x}" "${x}.installer.test" "storage.${x}.installer.test" "ekklesia-${x}"
pass "an existing-proxy installation keeps an internal ingress network of its own, with only its API and object storage on it, and its proxy's routes written from the Caddyfile example"

stand_in_start "$x"
answers_for "$x" "PROXY=existing"$'\n'"PROXY_CA_FILE=${stage}/stand-in-${x}-ca.crt"$'\n' | put "${stage}/answers/x-ca.env"
installer x-with-proxy 0 install --answers "${stage}/answers/x-ca.env"
expect_output "X, through its proxy" "Local readiness: verified through your proxy at $(ingress_address "$x")."
expect_output "X, through its proxy" "ok     the Dashboard at https://${x}.installer.test, naming the API's origin"
expect_output "X, through its proxy" "ok     the API's readiness at https://${x}.installer.test, with its database"
expect_output "X, through its proxy" "Not verified externally: from this host, by the installation's host names."
for check in edge session; do
  client_output="$(stand_in_client "$x" "$check" "$x_password" 2>&1)" || {
    tail -n 30 <<<"$client_output" >&2
    fail "the deploy smoke's ${check} checks failed through X's proxy."
  }
done
pass "through the operator's proxy at its address, over verified HTTPS: the Dashboard names the API's origin, the API is ready, and the deploy smoke's edge and sign-in checks pass; external verification says it could not be done here"

x_before="$(instance_state "$x")"
installer x-again 0 install --answers "${stage}/answers/x-ca.env"
for step in directories image modules tls secrets audit-key compose data-services cluster-isolation provision migrations superuser-password services ingress tunnel backup-destination backup-service backup-repositories backup-job backup-schedule module-requests owner backup-recovery publish; do
  expect_output "X, again" "${step}: done, and verified again"
done
[[ "$(instance_state "$x")" == "$x_before" ]] || fail "a re-run of X changed its files or containers."
pass "a re-run of an existing-proxy installation changes nothing"

# As a run interrupted in its ingress step leaves it: the step not recorded, so the next run acts again.
hrun rm "${state_root}/${x}/steps/ingress"
fault=ingress:after
installer x-fault-ingress 137 install --answers "${stage}/answers/x-ca.env"
expect_output "X, killed in its ingress step" "fault injected at ingress:after"
fault=""
installer x-after-fault-ingress 0 install --answers "${stage}/answers/x-ca.env"
expect_output "X, after an interrupted ingress step" "ingress: your proxy's routes"
expect_output "X, after an interrupted ingress step" "Local readiness: verified through your proxy"
pass "killed in its ingress step, the next run finishes it"

# Nothing of the installation publishes a port: a container of X that does is refused on the next run.
x_id="$(hrun sed -n 's/^id=//p' "${etc_root}/${x}/.ekklesia-installation")"
docker run --detach --name "${project}-x-published" "${label[@]}" --label "com.docker.compose.project=ekklesia-${x}" \
  --label "org.ekklesia.install.id=${x_id}" --label "org.ekklesia.install.instance=${x}" \
  --publish 127.0.0.1::8080 --entrypoint sleep "$caddy_image" 600 >/dev/null || fail "the publishing container did not start."
installer x-published 1 install --answers "${stage}/answers/x-ca.env"
expect_output "a published port" "${project}-x-published publishes a port"
docker rm --force "${project}-x-published" >/dev/null
installer x-unpublished 0 install --answers "${stage}/answers/x-ca.env"
pass "a container of the installation that publishes a port is refused by the next run, and the run after its removal passes"

# The networking answers are the installation's own: an install run never changes them.
answers_for "$x" "ORIGINS=split"$'\n'"DASHBOARD_HOSTNAME=dashboard.${x}.installer.test"$'\n' | put "${stage}/answers/x-changed.env"
installer x-changed 1 install --answers "${stage}/answers/x-changed.env"
expect_output "changed networking" "differs from what instance ${x} was installed with"
answers_for "$x" | put "${stage}/answers/x-omitted.env"
installer x-omitted 0 install --answers "${stage}/answers/x-omitted.env"
expect_output "omitted networking" "Local readiness: verified through your proxy"
pass "an install run never changes how an installation is reached; omitted, its recorded answers are used"

# M: behind an existing proxy on split origins (ADR 0045), with its initial owner. M was installed
# from the module section's checkout, so its runs use that checkout: any other commit is an upgrade.
harness_checkout="${stage}/module-src"
host routes "${etc_root}/${m}" "${m}.installer.test" "storage.${m}.installer.test" "ekklesia-${m}" "dashboard.${m}.installer.test"
stand_in_start "$m"
module_answers with-proxy "${pin} ${module_sha256} prerelease" "MODULE_CA_FILE=${github_ca}"$'\n'"PROXY_CA_FILE=${stage}/stand-in-${m}-ca.crt"
installer m-with-proxy 0 install --answers "${stage}/answers/m-with-proxy.env"
expect_output "M, through its proxy" "ok     the Dashboard at https://dashboard.${m}.installer.test, naming the API's origin"
expect_output "M, through its proxy" "ok     the API's readiness at https://${m}.installer.test, with its database"
for check in edge session; do
  client_output="$(stand_in_client "$m" "$check" "$owner_password" "dashboard.${m}.installer.test" 2>&1)" || {
    tail -n 30 <<<"$client_output" >&2
    fail "the deploy smoke's ${check} checks failed through M's proxy, on split origins."
  }
done
docker rm --force "${project}-proxy-${m##*-}" >/dev/null
harness_checkout="${stage}/src"
pass "on split origins too, through the operator's proxy: the Dashboard on its own origin names the API's, and the deploy smoke's edge and sign-in checks pass"

# Discard: an installation with an owner is never discarded (ADR 0102 §5), so Y, behind an existing
# proxy with its owner still pending, shows it. The operator's proxy is disconnected, the ingress
# network goes, and with Y's configuration its host names' claim.
answers_for "$y" "PROXY=existing"$'\n' | put "${stage}/answers/y.env"
installer y-install 3 install --answers "${stage}/answers/y.env"
docker run --detach --name "${project}-proxy-${y##*-}" "${label[@]}" --network "ekklesia-${y}_ingress" \
  --ip "$(ingress_address "$y")" --entrypoint sleep "$caddy_image" 600 >/dev/null || fail "Y's stand-in proxy did not start."
installer y-discard 0 discard --answers "${stage}/answers/y.env" --confirm "$y"
expect_output "discarding Y" "Disconnected ${project}-proxy-${y##*-} from the installation's ingress network."
nothing_left_of "$y" || fail "Y's discard left resources behind."
hrun test ! -e "${etc_root}/${y}" || fail "Y's discard left its configuration, and with it its host names' claim."
docker rm --force "${project}-proxy-${y##*-}" >/dev/null
docker rm --force "${project}-proxy-${x##*-}" >/dev/null
pass "discarding an existing-proxy installation disconnects its proxy, removes its ingress network, and with its configuration releases its host names"

fi # releases
if runs_part lifecycle; then

# --- Damaged installations ------------------------------------------------------------------------

step "Instance E: refusals on a running and on a damaged installation"
installer e-install 3 install --answers "${stage}/answers/e.env"
host hold-migration-lock "${etc_root}/${e}" "$e" 45
installer e-discard-migration-running 1 discard --answers "${stage}/answers/e.env" --confirm "$e"
expect_output "a running migration" "has an owner or Accounts cannot be established"
host wait-migration-lock-free "${etc_root}/${e}" "$e"
pass "while a migration holds its lock, discard refuses and removes nothing"
output="$(host stub-docker "fail=volume inspect" -- discard --answers "${stage}/answers/e.env" --confirm "$e" 2>&1)" &&
  fail "discard went ahead while Docker could not inspect a volume."
expect_output "a failed inspection" "or Docker could not say who did"
pass "a Docker inspection that fails is refused like a foreign resource: discard removes nothing"

# The database loses its migration history and every Account table, which a database that was never
# migrated also lacks: this installation's own record says migrations completed.
for table in ekklesia_core_user ekklesia_core_platform_owner ekklesia_core_platform_owner_bootstrap ekklesia_core_migrations; do
  host rename-table "${etc_root}/${e}" "$e" "$table" "${table}_moved"
done
installer e-discard-damaged-database 1 discard --answers "${stage}/answers/e.env" --confirm "$e"
expect_output "a damaged database" "yet its database has neither a migration history nor an Account table"
docker volume inspect "ekklesia-${e}_postgres-data" >/dev/null || fail "the refused discard removed E's database."
for table in ekklesia_core_user ekklesia_core_platform_owner ekklesia_core_platform_owner_bootstrap ekklesia_core_migrations; do
  host rename-table "${etc_root}/${e}" "$e" "${table}_moved" "$table"
done
pass "a database that lost its migration history and Account tables after migrations completed is refused, not read as never migrated"

# Object storage's volume gone: never replaced by an empty one.
e_storage="$(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${e}" \
  --filter "label=com.docker.compose.service=object-storage")"
docker rm --force "$e_storage" >/dev/null
docker volume rm "ekklesia-${e}_object-storage-data" >/dev/null
installer e-object-storage-gone 1 install --answers "${stage}/answers/e.env"
expect_output "a lost object storage volume" "the volume ekklesia-${e}_object-storage-data is gone"
volumes="$(docker volume ls --quiet)"
! grep -qx "ekklesia-${e}_object-storage-data" <<<"$volumes" ||
  fail "an empty object storage volume was created in place of the lost one."
pass "with its object storage volume gone, an installation is refused, and no empty volume takes its place"

# The database's volume gone too: that establishes nothing about an owner.
e_database="$(docker ps --all --quiet --filter "label=com.docker.compose.project=ekklesia-${e}" \
  --filter "label=com.docker.compose.service=postgres")"
docker rm --force "$e_database" >/dev/null
docker volume rm "ekklesia-${e}_postgres-data" >/dev/null
installer e-discard-database-gone 1 discard --answers "${stage}/answers/e.env" --confirm "$e"
expect_output "a lost database volume" "is gone, but its database was created: whether it ever had an owner cannot be established"
hrun test -d "${etc_root}/${e}" || fail "the refused discard removed E's configuration."
volumes="$(docker volume ls --quiet)"
! grep -qx "ekklesia-${e}_postgres-data" <<<"$volumes" ||
  fail "an empty database volume was created in place of the lost one."
pass "with its database volume gone, an installation whose database was created is not discarded: nothing was removed or created"

host fenced-owner "${etc_root}/${a}" "$a"
installer a-discard-owner 1 discard --answers "${stage}/answers/a.env" --confirm "$a"
expect_output "an owner" "has an owner or Accounts. It is never discarded"
[[ "$(instance_state "$a" | grep '^/')" == "$a_containers" ]] || fail "the refused discard touched A."
# Its owner made outside the installer: a run finds the bootstrap completed, asks for nothing, and is done.
installer a-owner-completed 0 install --answers "${stage}/answers/a.env"
expect_output "a completed bootstrap" "The initial owner's bootstrap has already completed; nothing is asked for."
expect_output "a completed bootstrap" "is installed, with its initial owner"
installer a-status 0 status --answers "${stage}/answers/a.env"
expect_output "status" "Steps to do:   none"
pass "discard refuses once an owner exists, and leaves the instance running"

fi # lifecycle
if runs_part releases; then
caller_environment=(-e "OWNER_PASSWORD=${owner_password}")
host owner-password-absent "$etc_root" "$state_root" "${stage}/runs" "${stage}/answers" -- "${instances[@]}"
caller_environment=()
pass "the owner's password, given once on standard input, is written nowhere the installer writes or starts"
fi # releases

[[ "$(hrun stat -c '%a %U:%G %n' "$etc_root" "$state_root")" == "$roots_before" ]] ||
  fail "the installer changed a root directory it did not create."
pass "the roots, which existed before, are exactly as they were after every install and discard"

echo "test-installer: part ${part}: ${runs} installer runs."
