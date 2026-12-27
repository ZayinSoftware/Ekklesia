#!/usr/bin/env bash
# Proves the installer's upgrade and its rollback (ADR 0102 §5, slices S9-2, S9-2b and S9-3) for real on one host: real
# systemd, a real SMB 3 backup share, real releases verified on a disposable GitHub, real images and a
# real Core migration. CI runs it as root on a disposable runner (the `installer-part (upgrade)` leg):
# it writes systemd units, mounts a share and changes the host's Docker while it runs, so never run it
# on a host anyone uses.
#
#   sudo bash scripts/test-upgrade-host.sh
#
# What it proves:
#   1. a disposable GitHub under GitHub's own names (scripts/lib/installer-github.ts --cases upgrade)
#      holds two releases of the commit under test, 0.9.30 and 0.9.31, each authorized as the release
#      workflow authorizes one; 0.9.31's parent is a commit on main that adds one Core migration. The
#      installer reaches it as it reaches GitHub: by name, here through a hosts file of its own mount
#      namespace, never the host's, and the test's CA (RELEASE_CA_FILE);
#   2. release 0.9.30 is installed from its own checkout, as an operator installs one: verified on
#      GitHub, built, its owner made, its backups on the share with their recovery keys and records
#      (the operator at a terminal stood in for by files);
#   3. `upgrade --plan`, with the installed release's installer, finds 0.9.31, builds its image beside
#      the running one, shows its one migration, and is ready;
#   4. the upgrade, confirmed with --confirm, killed at each stage and run again with the command the
#      installer names every time:
#      - while the restore point has the writers stopped: status says so; the target's installer and
#        a backup are refused; run again, it starts the writers again, plans again and begins again;
#      - after the restore point, before the hand-over (the database not changed yet);
#      - in the target's switch, with the installed release's image kept and the target's not yet in
#        its place;
#      - with the switch finished, before the image step: status offers the rollback too, which the
#        target's installer refuses; ROLLED BACK by release 0.9.30's installer, the database not changed
#        yet: its image and record put back and its own install run starting it again, the target's
#        image kept for the next plan, the history recording the rollback;
#      - upgraded again, from a new restore point: before provisioning, the first step that writes to
#        PostgreSQL here: status says the database is being changed;
#      - after the migration is applied, before its step is recorded: ROLLED BACK by restoring the
#        restore point in place, attended (R and R′ typed): the migration's index gone, release 0.9.30
#        running, what the upgrade left kept aside, then removed with --remove-replaced;
#      - upgraded again, from a third restore point: after the upgrade's history line, and again just
#        before the journal is removed, when the installation's installer is already the target's;
#   5. the end: release 0.9.31 runs with its migration applied (its index is in the database), Doctor
#      passes, its writers run, the restore point is the run the history names (once, after the two
#      rollbacks), the installer
#      is the kept checkout of 0.9.31, the previous and upgrade images and everything the upgrade kept
#      are gone, and a plan finds nothing newer.
#
# Needs: Docker (with buildx and Compose), systemd, mount.cifs (cifs-utils), unshare, git, curl,
# openssl and jq, a kernel with the cifs file system, and the network to Docker Hub and to GitHub's
# release of the pinned verifier (or EKKLESIA_TEST_GH_ARCHIVE naming a copy of it).

set -Eeuo pipefail
export LC_ALL=C

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"
# shellcheck source=scripts/lib/ci-project.sh
source scripts/lib/ci-project.sh

fail() {
  echo "test-upgrade-host: FAIL: $*" >&2
  exit 1
}
pass() { echo "ok - $*"; }
step() { echo "==> $*"; }

[[ "$(id -u)" == 0 ]] || {
  echo "test-upgrade-host: run as root, on a disposable machine." >&2
  exit 1
}
for command in docker systemctl systemd-escape mount.cifs findmnt unshare git curl openssl jq; do
  command -v "$command" >/dev/null 2>&1 || fail "${command} is required."
done
modprobe cifs 2>/dev/null || true
grep -qw cifs /proc/filesystems || fail "this kernel has no cifs file system."

# Named as CI names its stacks (scripts/lib/ci-project.sh), so the job's sweep finds what a killed run
# leaves: the instance's Compose projects begin with this job's prefix too. The instance's name is kept
# short: the backup service's CA names it in a commonName, which X.509 caps at 64 characters (#226).
project="$(ci_project_name up)"
instance="$(ci_job_prefix)"
instance="${instance#ekklesia-}up"
builder="${project}-b"
label=(--label "${EKKLESIA_CI_LABEL}=${project}")
export EKKLESIA_CI_LABEL EKKLESIA_TEST_PROJECT="$project"
work="$(mktemp -d /var/tmp/ekklesia-upgrade.XXXXXX)"
etc_root="$work/etc"
state_root="$work/state"
etc_directory="$etc_root/$instance"
state_directory="$state_root/$instance"
github_dir="$work/github"
github_network="${project}-github"
github_container="${project}-github"
github_image="${project}:github"
share_image="${project}:share"
share_container="${project}-share"
started="$(date +%s)"

cleanup() {
  local status=$? unit name mount_prefix
  trap - EXIT INT TERM
  # The instance's timers first, before anything they could start.
  for unit in /etc/systemd/system/ekklesia-"${instance}"-*.timer /etc/systemd/system/ekklesia-"${instance}"-*.service; do
    [[ -f "$unit" ]] || continue
    systemctl disable --now --quiet "$(basename -- "$unit")" 2>/dev/null || true
    rm -f -- "$unit"
  done
  # Every Compose project of the instance's (its own, its backup service's, its restore check's).
  while read -r name; do
    [[ "$name" == "ekklesia-${instance}" || "$name" == "ekklesia-${instance}_"* ]] || continue
    docker ps --all --quiet --filter "label=com.docker.compose.project=${name}" | xargs -r docker rm --force --volumes >/dev/null 2>&1 || true
    docker network ls --quiet --filter "label=com.docker.compose.project=${name}" | xargs -r docker network rm >/dev/null 2>&1 || true
    docker volume ls --quiet --filter "label=com.docker.compose.project=${name}" | xargs -r docker volume rm --force >/dev/null 2>&1 || true
  done < <(docker ps --all --format '{{.Label "com.docker.compose.project"}}' 2>/dev/null | sort -u)
  docker image ls --quiet --filter "label=org.ekklesia.install.instance=${instance}" | sort -u |
    xargs -r docker image rm --force >/dev/null 2>&1 || true
  docker rm --force "buildx_buildkit_${builder}0" >/dev/null 2>&1 || true
  docker volume rm --force "buildx_buildkit_${builder}0_state" >/dev/null 2>&1 || true
  # The share's mount unit, then anything still mounted under the work directory.
  mount_prefix="$(systemd-escape --path -- "$work")"
  for unit in /etc/systemd/system/*.mount; do
    [[ -f "$unit" && "$(basename -- "$unit")" == "${mount_prefix}-"* ]] || continue
    systemctl disable --now --quiet "$(basename -- "$unit")" 2>/dev/null || true
    rm -f -- "$unit"
  done
  systemctl daemon-reload 2>/dev/null || true
  while read -r name; do umount -- "$name" 2>/dev/null || true; done < <(findmnt -rn -o TARGET | grep -F -- "$work" | sort -r || true)
  docker rm --force "$github_container" "$share_container" >/dev/null 2>&1 || true
  docker network rm "$github_network" >/dev/null 2>&1 || true
  docker image rm --force "$github_image" "$share_image" >/dev/null 2>&1 || true
  rm -rf -- "${work:?}"
  echo "test-upgrade-host: finished in $(($(date +%s) - started)) s, status ${status}."
  exit "$status"
}
trap cleanup EXIT INT TERM

# --- 1. The test's GitHub --------------------------------------------------------------------------

step "A disposable GitHub with two releases, the newer with a Core migration"
git clone --quiet --depth 1 "file://${repository_root}" "$work/src"
revision="$(git -C "$work/src" rev-parse HEAD)"
[[ "$revision" == "$(git rev-parse HEAD)" ]] || fail "the clone is not at this checkout's HEAD."
[[ -z "$(git status --porcelain)" ]] || echo "test-upgrade-host: note: uncommitted changes are not tested; HEAD is."
cp -a "$work/src" "$work/release-src"
release_src="$work/release-src"

case "$(docker info --format '{{.Architecture}}')" in
x86_64 | amd64) gh_machine=amd64 ;;
aarch64 | arm64) gh_machine=arm64 ;;
*) fail "the Docker host's machine has no pinned verifier." ;;
esac
gh_file="$(sed -n "s/^ *file: \"\(gh_[0-9.]*_linux_${gh_machine}\.tar\.gz\)\",\$/\1/p" deploy/scripts/release-authorization.mjs)"
[[ "$gh_file" =~ ^gh_([0-9]+\.[0-9]+\.[0-9]+)_linux_ ]] || fail "the installer's pinned verifier was not found."
bash scripts/lib/installer-test-host.sh github-tls "$github_dir" >/dev/null
if [[ -n "${EKKLESIA_TEST_GH_ARCHIVE:-}" ]]; then
  cp -- "$EKKLESIA_TEST_GH_ARCHIVE" "${github_dir}/${gh_file}"
else
  curl -fsSL --proto =https --retry 3 --max-time 300 -o "${github_dir}/${gh_file}" \
    "https://github.com/cli/cli/releases/download/v${BASH_REMATCH[1]}/${gh_file}" ||
    fail "the pinned verifier's archive could not be downloaded from its release."
fi
docker network create "${label[@]}" "$github_network" >/dev/null || fail "the test GitHub's network could not be made."
docker build --quiet "${label[@]}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" --tag "$github_image" - \
  <scripts/lib/installer-github.Dockerfile >/dev/null || fail "the test GitHub's image could not be built."
names=()
for name in github.com api.github.com uploads.github.com objects.githubusercontent.com \
  release-assets.githubusercontent.com token.actions.githubusercontent.com; do
  names+=(--network-alias "$name")
done
docker run --detach --name "$github_container" "${label[@]}" --network "$github_network" "${names[@]}" \
  -v "${work}:${work}" -w "${work}/src" "$github_image" node scripts/lib/installer-github.ts --cases upgrade \
  --tls-key "${github_dir}/server.key" --tls-cert "${github_dir}/server.crt" --ca "${github_dir}/ca.crt" \
  --network "$github_network" --release-checkout "$release_src" --verifier "${github_dir}/${gh_file}" \
  --out "${github_dir}/fixtures.json" >/dev/null || fail "the test GitHub did not start."
for _ in $(seq 1 300); do
  [[ -s "${github_dir}/fixtures.json" ]] && break
  [[ "$(docker inspect --format '{{.State.Running}}' "$github_container" 2>/dev/null)" == true ]] || break
  sleep 1
done
[[ -s "${github_dir}/fixtures.json" ]] || {
  docker logs --tail 40 "$github_container" >&2 || true
  fail "the test GitHub did not make its releases."
}
older=0.9.30 newer=0.9.31
older_commit="$(jq -r --arg v "$older" '.commits[$v]' "${github_dir}/fixtures.json")"
newer_commit="$(jq -r --arg v "$newer" '.commits[$v]' "${github_dir}/fixtures.json")"
migration="$(jq -r '.migration' "${github_dir}/fixtures.json")"
[[ "$older_commit" =~ ^[0-9a-f]{40}$ && "$newer_commit" =~ ^[0-9a-f]{40}$ && "$migration" =~ ^[0-9]{4}_upgrade_proof$ ]] ||
  fail "the test GitHub's releases are incomplete."
github_address="$(docker inspect --format "{{(index .NetworkSettings.Networks \"${github_network}\").IPAddress}}" "$github_container")"
[[ -n "$github_address" ]] || fail "the test GitHub has no address on its network."
# GitHub's names, the test's GitHub, in a hosts file the installer alone reads (in_test_network); and
# the instance's own names, this host.
{
  cat /etc/hosts
  printf '%s github.com api.github.com uploads.github.com objects.githubusercontent.com release-assets.githubusercontent.com token.actions.githubusercontent.com\n' "$github_address"
  printf '127.0.0.1 %s.installer.test storage.%s.installer.test\n' "$instance" "$instance"
} >"$work/hosts"
pass "a disposable GitHub under GitHub's own names, over HTTPS with the test's CA: releases ${older} and ${newer}, ${newer} with Core migration ${migration}"

# in_test_network <command...>: as on this host, but in a mount namespace of its own whose /etc/hosts
# is the test's: the installer, and everything it starts on this host, reach the test's GitHub by
# GitHub's names. Mounts this host makes (the share, by systemd) still reach it. The mount that holds
# /etc/hosts is made a slave before the test's file is bound over it, so that binding never reaches
# this host; every other mount keeps its propagation, so the share a restore mounts itself, under the
# shared mount the test makes of the state root's .restore (for the rollback in place), reaches this
# host and its Docker daemon, as it would without the namespace.
in_test_network() {
  unshare --mount --propagation unchanged sh -c '
    mount --make-slave "$(findmnt -n -o TARGET --target /etc/hosts)" && mount --bind "$0" /etc/hosts && exec "$@"' \
    "$work/hosts" "$@"
}

# run_installer <name> <expected status> <command...>: in the test's network, with `input` (a file,
# /dev/null unless set) on standard input, its output kept in `output` and in $work/runs. A periodic
# task of the installation's own (its anchors and maintenance timers) holds the instance's lock for a
# moment now and then: a run that found it held, and so did nothing, is run again.
runs=0
input=/dev/null
run_installer() {
  local name="$1" expected="$2" status attempt
  shift 2
  for attempt in 1 2 3 4 5; do
    runs=$((runs + 1))
    status=0
    output="$(in_test_network "$@" 2>&1 <"$input")" || status=$?
    printf '%s\n' "$output" >"$work/runs/$(printf '%03d' "$runs")-${name}.log"
    ! grep -qwF -- "$github_address" /etc/hosts || fail "${name}: the test's hosts file reached this host's /etc/hosts."
    [[ "$status" == 1 && "$output" == *"another run of the installer holds instance ${instance}'s lock."* ]] || break
    ((attempt < 5)) || break
    sleep 5
  done
  if [[ "$status" != "$expected" ]]; then
    printf '%s\n' "$output" | tail -n 60 >&2
    fail "${name}: the installer exited ${status}, not ${expected}."
  fi
}
expect_output() { # expect_output <name> <text>
  [[ "$output" == *"$2"* ]] || {
    printf '%s\n' "$output" | tail -n 60 >&2
    fail "$1: the output does not say: $2"
  }
}
mkdir -p "$work/runs"

# --- 2. Release 0.9.30, installed with backups ------------------------------------------------------

step "Release ${older}, installed from its own checkout, with backups on an encrypted share"
docker build -q "${label[@]}" -t "$share_image" -f scripts/backup-share-server.Dockerfile scripts >/dev/null
share_password="$(openssl rand -hex 24)"
docker run -d --name "$share_container" "${label[@]}" -p 127.0.0.1:445:445 -e "SHARE_PASSWORD=${share_password}" \
  "$share_image" sh -ec '
    adduser -D -H -u 1500 backup
    printf "%s\n%s\n" "$SHARE_PASSWORD" "$SHARE_PASSWORD" | smbpasswd -a -s backup >/dev/null
    mkdir -p /srv/backups && chown backup /srv/backups
    printf "%s\n" "[global]" "server role = standalone server" "server min protocol = SMB3" \
      "server smb encrypt = required" "map to guest = never" "disable netbios = yes" "smb ports = 445" \
      "load printers = no" "printing = bsd" "printcap name = /dev/null" "disable spoolss = yes" \
      "[backups]" "path = /srv/backups" "read only = no" "valid users = backup" >/etc/samba/smb.conf
    exec smbd --foreground --no-process-group --debug-stdout' >/dev/null
for _ in $(seq 1 60); do bash -c '</dev/tcp/127.0.0.1/445' 2>/dev/null && break || sleep 0.5; done
bash -c '</dev/tcp/127.0.0.1/445' 2>/dev/null || fail "the SMB server did not start."
printf 'username=backup\npassword=%s\n' "$share_password" >"$work/share.credentials"
chmod 600 "$work/share.credentials"

# CI only (#117), as scripts/test-installer.sh: the installer's builder pulls through the mirror too.
if [[ -n "${EKKLESIA_TEST_REGISTRY_MIRROR:-}" ]]; then
  [[ "$EKKLESIA_TEST_REGISTRY_MIRROR" =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9](:[0-9]+)?$ ]] ||
    fail "EKKLESIA_TEST_REGISTRY_MIRROR must be a registry host name."
  install -d -m 700 "${etc_root}/.buildx"
  printf '[registry."docker.io"]\n  mirrors = ["%s"]\n' "$EKKLESIA_TEST_REGISTRY_MIRROR" >"${etc_root}/.buildx/buildkitd.default.toml"
fi

git -c safe.directory="$release_src" -C "$release_src" checkout -q "$older_commit"
# The nightly backup's time is half a day away, so no night's run starts while this runs. The first
# backup does not wait for it, and is waited for below.
{
  printf 'INSTANCE=%s\nHOSTNAME=%s.installer.test\nSTORAGE_HOSTNAME=storage.%s.installer.test\n' "$instance" "$instance" "$instance"
  printf 'ETC_ROOT=%s\nSTATE_ROOT=%s\nCONFIRM_MIGRATIONS=yes\nCOMPOSITION=release\nRELEASE=%s\n' "$etc_root" "$state_root" "$older"
  printf 'RELEASE_REPOSITORY=https://github.com/ZayinSoftware/Ekklesia\nRELEASE_CA_FILE=%s\n' "${github_dir}/ca.crt"
  printf 'OWNER_EMAIL=owner@%s.installer.test\nBUILDER=%s\nPASSWORD_BREACH_CHECK=off\n' "$instance" "$builder"
  printf 'BACKUP_SHARE=//127.0.0.1/backups\nBACKUP_SHARE_CREDENTIALS=%s\nBACKUP_COMPUTER=upgrade-test\nBACKUP_TIME=%s\n' \
    "$work/share.credentials" "$(date -d '+12 hours' +%H:%M)"
} >"$work/install.answers"
# The owner's password on standard input, as an unattended operator gives it (ADR 0102 §8); the
# recovery keys need a terminal, so that step stays pending, and the run says so (exit status 3).
(umask 077 && openssl rand -hex 16 | tr -d '\n' >"$work/owner-password")
input="$work/owner-password"
run_installer install 3 bash "$release_src/deploy/ekklesia-install" install --answers "$work/install.answers"
input=/dev/null
expect_output "the install" "release ${older} (commit ${older_commit})."
expect_output "the install" "The recovery keys and records need an operator at a terminal: this step stays pending"

# The recovery keys and records, the operator at a terminal stood in for by files (what they type, and
# the terminal), as scripts/test-backup-share-host.sh does: the install run again, with them.
lines=()
while IFS= read -r line; do lines+=("$line"); done <"$release_src/deploy/ekklesia-install"
[[ "${lines[-1]}" == 'main "$@"' ]] || fail "the installer no longer ends with main."
printf '%s\n' "${lines[@]:0:${#lines[@]}-1}" >"$work/installer.sh"
values=()
for _ in 1 2 3 4; do values+=("$(openssl rand 25 | base32 -w 0)"); done
printf '%s\n' "${values[@]}" >"$work/values"
printf '%s\n' "" "${values[0]}" "${values[1]}" "${values[0]}" "${values[1]}" \
  "" "${values[2]}" "${values[3]}" "${values[2]}" "${values[3]}" >"$work/typed"
input="$work/typed"
run_installer install-attended 0 bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
  work="$3"; recovery_attended() { :; }; recovery_terminal_path="$work/terminal"
  new_recovery_value() { local n; n=$(($(cat "$work/values-used" 2>/dev/null || echo 0) + 1)); echo "$n" >"$work/values-used"; sed -n "${n}p" "$work/values" | tr -d "\n"; }
  shift 3; main "$@"' bash "$work/installer.sh" "$release_src" "$work" install --answers "$work/install.answers"
input=/dev/null
[[ "$(grep -c 'BACKUP RECOVERY RECORD' "$work/terminal")" == 2 ]] || fail "the two recovery records were not shown on the terminal."
# That run starts the first backup as it ends, and its restore check. Until both are done they hold the
# instance's lock, and every other installer command refuses.
expect_output "the install" "The first backup starts now, and is then restored once to check it."
for _ in $(seq 1 120); do
  ! grep -qx 'result=failed' "$state_directory/backup-status" 2>/dev/null || break
  [[ ! -s "$state_directory/backup-check-status" ]] || break
  sleep 5
done
first_run="$(sed -n 's/^run=//p' "$state_directory/backup-status" 2>/dev/null || true)"
[[ -n "$first_run" ]] && grep -qx 'result=succeeded' "$state_directory/backup-status" &&
  grep -qx 'result=passed' "$state_directory/backup-check-status" &&
  grep -qx "run=${first_run}" "$state_directory/backup-check-status" ||
  fail "the first backup, or its restore check, did not succeed by itself: $(
    cat "$state_directory/backup-status" "$state_directory/backup-check-status" 2>&1
    journalctl -u "ekklesia-${instance}-*" --no-pager -o short-iso | tail -n 40
  )"
saved="$etc_directory/answers"
installed_with="$(sed -n 's/^installer=//p' "$etc_directory/installed-with")"
[[ "$installed_with" == "$release_src/deploy/ekklesia-install" ]] ||
  fail "the installation's installer is ${installed_with}, not release ${older}'s checkout."
run_installer status 0 "$installed_with" status --answers "$saved"
expect_output "status" "Build:         release ${older}, commit ${older_commit}"
[[ "$output" != *"Upgrade:"* ]] || fail "status says an upgrade is under way before one began."
pass "release ${older} is installed from its checkout, verified on the test's GitHub, with its owner, its backups on the encrypted share, and their recovery keys and records; the first backup started by itself and was restored once to check it"

# --- 3. The plan ------------------------------------------------------------------------------------

step "The plan: release ${newer}, its image built beside the running one, and its migration"
# On a host whose Docker uses systemd's cgroups, a reload of systemd leaves a running container without
# its swap limit: here, the builder the install started. The install's own units reloaded it already;
# this reload makes sure of it. The plan's build must then restart the builder, and build within its
# limits again.
systemctl daemon-reload
cgroup_driver="$(docker info --format '{{.CgroupDriver}}')"
run_installer plan 0 "$installed_with" upgrade --plan --instance "$instance" --answers "$saved"
[[ "$cgroup_driver" != systemd ]] ||
  expect_output plan "The kernel no longer holds the builder to its limits: restarting it, so that they apply again."
for expected in "Verifying release ${newer} from https://github.com/ZayinSoftware/Ekklesia" \
  "1 migration(s) to apply, which you confirm with the upgrade" "[pending] core:${migration}" \
  "Release ${newer} accepts every installed module." "Ready to upgrade. To upgrade, once you have read this plan:"; do
  expect_output "the plan" "$expected"
done
image_tag="$(docker image ls --filter "label=org.ekklesia.install.instance=${instance}" --format '{{.Repository}}:{{.Tag}}' |
  grep -v -- '-upgrade$' | head -1)"
[[ -n "$image_tag" ]] || fail "the installation's image was not found."
image_version() { docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1" 2>/dev/null; }
[[ "$(image_version "$image_tag")" == "$older" && "$(image_version "${image_tag}-upgrade")" == "$newer" ]] ||
  fail "the plan did not build release ${newer}'s image beside release ${older}'s."
[[ ! -e "$state_directory/upgrade" ]] || fail "the plan began an upgrade."
pass "the plan, with release ${older}'s installer, restarts the builder a reload of systemd left without its swap limit, verifies release ${newer}, builds its image beside the running one as ${image_tag}-upgrade, shows its one migration, and is ready"

# --- 4. The upgrade, interrupted at each stage -------------------------------------------------------

journal() { sed -n "s/^$1=//p" "$state_directory/upgrade"; }
# next_command: the one command status names to go on with the upgrade under way.
next_command() {
  run_installer status 0 "$installed_with" status --answers "$saved"
  expect_output "status" "Upgrade:       UNDER WAY, from release ${older} to release ${newer}"
  next="$(sed -n 's/^Upgrade: .*To go on: sudo //p' <<<"$output")"
  [[ -n "$next" ]] || fail "status names no command to go on with the upgrade."
}
# rollback_command: the one command status names to roll the upgrade under way back.
rollback_command() {
  run_installer status 0 "$installed_with" status --answers "$saved"
  rollback="$(sed -n 's/^Roll back: *sudo //p' <<<"$output")"
  [[ "$rollback" == "${installed_with} rollback --instance ${instance} --answers ${saved}" ]] ||
    fail "status names ${rollback:-no command} to roll the upgrade back, not release ${older}'s installer."
}
index_present() { # index_present: release 0.9.31's migration's index is in the database
  local postgres
  postgres="$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" \
    --filter label=com.docker.compose.service=postgres --filter status=running)"
  [[ -n "$postgres" ]] || fail "PostgreSQL is not running."
  [[ "$(docker exec "$postgres" sh -c 'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "$1"' sql \
    "SELECT count(*) FROM pg_indexes WHERE indexname = 'ekklesia_core_verification_upgrade_proof_idx'")" == 1 ]]
}
container_running() { # container_running <service>: the instance's service has a running container
  [[ -n "$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" \
    --filter "label=com.docker.compose.service=$1" --filter status=running)" ]]
}

step "The upgrade, confirmed, killed while its restore point has the writers stopped"
run_installer restore-point-killed 137 env EKKLESIA_INSTALL_FAULT=backup:quiesced \
  "$installed_with" upgrade --instance "$instance" --answers "$saved" --confirm "$instance"
[[ "$(journal step)" == restore-point && -f "$state_directory/quiesced" ]] ||
  fail "the journal does not say the restore point was under way, with the writers stopped."
! container_running api || fail "the API runs while the restore point has the writers stopped."
kept="$state_directory/releases/${newer}"
[[ -f "$kept/deploy/ekklesia-install" ]] || fail "release ${newer}'s checkout was not kept."
next_command
expect_output "status" "it was taking its restore point, and may have the Dashboard and its API stopped"
[[ "$next" == "${installed_with} upgrade --instance ${instance} --answers ${saved}" ]] ||
  fail "status names ${next}, not release ${older}'s installer."
run_installer target-too-early 1 "$kept/deploy/ekklesia-install" upgrade --instance "$instance" --answers "$saved"
expect_output "the target's installer" "stopped while it took its restore point, and release ${older}'s installer goes on from there"
run_installer backup-refused 1 "$installed_with" backup --answers "$saved"
expect_output "a backup" "instance ${instance} is being upgraded, from release ${older} to release ${newer}, and nothing else starts or changes it until the upgrade ends"
pass "killed while the restore point had the writers stopped: status says so and names release ${older}'s installer; the target's installer and a backup are refused"

step "Run again: the writers start again, it plans and begins again, and is killed before the hand-over"
# shellcheck disable=SC2086 # the command status names, word by word
run_installer hand-over-killed 137 env EKKLESIA_INSTALL_FAULT=upgrade:restore-point $next --confirm "$instance"
expect_output "the second run" "was interrupted while it had the installation's writers stopped; starting them again."
expect_output "the second run" "Ready to upgrade."
restore_run="$(journal run)"
[[ "$(journal step)" == install && -n "$restore_run" ]] || fail "the journal does not name the restore point taken."
next_command
expect_output "status" "release ${newer}'s installer is starting it, from restore point run ${restore_run}; the database is not changed yet"
pass "run again with the command status named, it starts the writers again, plans and is confirmed again, takes restore point ${restore_run}, and stops before the hand-over"

step "Run again: it hands over, and is killed in the target's switch"
# shellcheck disable=SC2086
run_installer switch-killed 137 env EKKLESIA_INSTALL_FAULT=upgrade-switch:previous $next
expect_output "the hand-over" "==> Release ${newer}'s installer goes on with the upgrade: ${kept}/deploy/ekklesia-install"
[[ "$(image_version "${image_tag}-previous")" == "$older" && "$(image_version "$image_tag")" == "$older" &&
  "$(image_version "${image_tag}-upgrade")" == "$newer" ]] ||
  fail "the switch did not stop with release ${older}'s image kept and release ${newer}'s not yet in its place."
pass "release ${older}'s installer hands over to the kept checkout of ${newer}, which stops in its switch with release ${older}'s image kept as -previous"

step "The target's installer: the switch finished, killed before its image step"
run_installer image-killed 137 env EKKLESIA_INSTALL_FAULT=image:before \
  "$kept/deploy/ekklesia-install" upgrade --instance "$instance" --answers "$saved"
[[ "$(image_version "$image_tag")" == "$newer" && "$(image_version "${image_tag}-previous")" == "$older" ]] ||
  fail "the switch was not finished."
grep -qx "version=${newer}" "$etc_directory/composition" || fail "the composition record does not name release ${newer}."
[[ "$(journal step)" == install ]] || fail "the journal marks the database's change before any step that writes to it."
next_command
expect_output "status" "the database is not changed yet"
rollback_command
run_installer rollback-target-refused 1 "$kept/deploy/ekklesia-install" rollback --instance "$instance" --answers "$saved" --confirm "$instance"
expect_output "the target's rollback" "only that release's installer rolls it back. Run: sudo ${installed_with} rollback"
pass "the target's installer finishes the switch; status offers the rollback with release ${older}'s installer, and the target's refuses it"

step "Rolled back, the database not changed yet: release ${older} starts again"
# shellcheck disable=SC2086 # the command status names, word by word
run_installer rolled-back-restart 0 $rollback --confirm "$instance"
for expected in "the upgrade has not changed its database, so release ${older} starts again" \
  "Release ${older}'s image is ${image_tag} again, and its composition the installation's." "Result: READY" \
  "Release ${newer}'s image is kept as ${image_tag}-upgrade" "Rolled back: release ${newer}, to release ${older}"; do
  expect_output "the rollback" "$expected"
done
[[ ! -e "$state_directory/upgrade" && ! -e "$state_directory/quiesced" && ! -e "$kept" ]] ||
  fail "the rollback left the journal, the quiesced file or release ${newer}'s checkout."
[[ "$(image_version "$image_tag")" == "$older" && "$(image_version "${image_tag}-upgrade")" == "$newer" ]] ||
  fail "the rollback did not put release ${older}'s image back, with release ${newer}'s kept as -upgrade."
! docker image inspect "${image_tag}-previous" >/dev/null 2>&1 || fail "the rollback left ${image_tag}-previous."
grep -qx "version=${older}" "$etc_directory/composition" || fail "the composition record does not name release ${older}."
[[ "$(grep -c "^rollback .* ${older} ${newer} ${restore_run} restart\$" "$state_directory/history")" == 1 ]] ||
  fail "the history does not name the rollback once."
! index_present || fail "release ${newer}'s migration is in the database after a rollback before the database changed."
for service in api audit; do container_running "$service" || fail "the ${service} service is not running."; done
run_installer status-rolled-back 0 "$installed_with" status --answers "$saved"
expect_output "status" "Build:         release ${older}, commit ${older_commit}"
[[ "$output" != *"Upgrade:"* ]] || fail "status still says an upgrade is under way."
pass "rolled back with the command status named: release ${older}'s image and record back, its install run's Doctor passing, its writers running, release ${newer}'s image kept for the next plan, the history recording it"

step "Upgraded again, from a new restore point: killed before provisioning"
run_installer provision-killed 137 env EKKLESIA_INSTALL_FAULT=provision:before \
  "$installed_with" upgrade --instance "$instance" --answers "$saved" --confirm "$instance"
expect_output "the plan" "Release ${newer}'s image: built by an earlier plan, as ${image_tag}-upgrade."
[[ "$(journal run)" != "$restore_run" ]] || fail "the upgrade began again from the earlier restore point."
restore_run="$(journal run)"
[[ "$(image_version "$image_tag")" == "$newer" && "$(image_version "${image_tag}-previous")" == "$older" ]] ||
  fail "the switch was not finished."
[[ "$(journal step)" == database ]] || fail "the journal does not mark the database's change before provisioning."
next_command
expect_output "status" "release ${newer}'s installer is changing the database, from restore point run ${restore_run}"
pass "upgraded again, from restore point ${restore_run}, with the image the first plan built: the switch done, the database's change marked before provisioning runs"

step "Run again: the migration is applied, and the run killed before its step is recorded"
# shellcheck disable=SC2086
run_installer migrations-killed 137 env EKKLESIA_INSTALL_FAULT=migrations:after $next
expect_output "the migrations" "[pending] core:${migration}"
index_present || fail "release ${newer}'s migration is not in the database."
pass "the confirmed migration is applied, and the run stops before the step is recorded"

step "Rolled back, the database changed: its restore point restored in place, attended"
rollback_command
# The restore mounts the share itself at the state root's .restore/<instance>, and the Docker daemon
# must see that mount (a restore checks it does): .restore is a shared mount, so the mount the
# installer makes in its namespace (in_test_network) reaches this host. cleanup unmounts both.
install -d -m 700 -o root -g root "$state_root/.restore"
mount --bind "$state_root/.restore" "$state_root/.restore" && mount --make-shared "$state_root/.restore" ||
  fail "the state root's .restore could not be made a shared mount."
# Attended: R and R′ typed, at a terminal stood in for by files, as the install's recovery step was.
printf '%s\n' "${values[0]}" "${values[1]}" >"$work/typed"
: >"$work/terminal"
input="$work/typed"
# shellcheck disable=SC2016 # expanded by the inner shell
run_installer rolled-back-in-place 0 bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
  recovery_attended() { :; }; recovery_terminal_path="$3/terminal"
  shift 3; main "$@"' bash "$work/installer.sh" "$release_src" "$work" rollback --instance "$instance" --answers "$saved" --confirm "$instance"
input=/dev/null
for expected in "the upgrade has begun to change its database, so release ${older} starts again with its restore point, backup run ${restore_run}, restored in place" \
  "Release ${older}'s image is ${image_tag} again, and its composition the installation's." \
  "in-place-set-aside: every service stopped" "Result: READY" \
  "Leaving isolation: instance ${instance}, restored in place from run ${restore_run} and verified isolated" \
  "Restored: run ${restore_run}" "What the upgrade left is kept aside: the database " \
  "Rolled back: release ${newer}, to release ${older}"; do
  [[ "$output$(cat "$work/terminal")" == *"$expected"* ]] || {
    printf '%s\n' "$output" | tail -n 60 >&2
    fail "the rollback in place does not say: ${expected}"
  }
done
for value in "${values[0]}" "${values[1]}"; do
  [[ "$output" != *"$value"* ]] || fail "R or R′ reached the rollback's output."
  ! grep -rqF --exclude-dir=.backup -- "$value" "$etc_root" "$state_root" || fail "R or R′ was written to the installation's files."
done
[[ ! -e "$state_directory/upgrade" && ! -e "$state_directory/quiesced" && ! -e "$kept" ]] ||
  fail "the rollback left the journal, the quiesced file or release ${newer}'s checkout."
[[ "$(image_version "$image_tag")" == "$older" ]] || fail "the rollback did not put release ${older}'s image back."
! index_present || fail "release ${newer}'s migration is still in the database after the restore point was restored."
grep -qx 'result=restored' "$state_directory/in-place/record" && grep -q '^upgrade-rollback=.' "$state_directory/in-place/record" ||
  fail "the in-place restore is not recorded as the rollback's, restored: $(cat "$state_directory/in-place/record")"
[[ "$(grep -c "^rollback .* ${older} ${newer} ${restore_run} in-place\$" "$state_directory/history")" == 1 ]] ||
  fail "the history does not name the rollback in place once."
replaced="$(sed -n 's/^replaced=//p' "$state_directory/in-place/record")"
docker volume inspect "ekklesia-${instance}_object-storage-data-replaced-${replaced}" >/dev/null 2>&1 &&
  [[ -d "$state_directory/modules.replaced-${replaced}" ]] || fail "what the upgrade left is not kept aside."
for service in api audit; do container_running "$service" || fail "the ${service} service is not running."; done
run_installer remove-replaced 0 "$installed_with" restore --mode in-place --answers "$saved" --remove-replaced --confirm "$instance"
! docker volume inspect "ekklesia-${instance}_object-storage-data-replaced-${replaced}" >/dev/null 2>&1 ||
  fail "--remove-replaced left what the upgrade left."
pass "rolled back once the database had changed: restore point ${restore_run} restored in place with R and R′ typed, checked and out of isolation, the migration's index gone, release ${older} running, what the upgrade left kept aside until --remove-replaced"

step "Upgraded again, from a third restore point: killed after its history line, then just before the journal is removed"
run_installer history-killed 137 env EKKLESIA_INSTALL_FAULT=upgrade:history \
  "$installed_with" upgrade --instance "$instance" --answers "$saved" --confirm "$instance"
[[ "$(journal run)" != "$restore_run" ]] || fail "the upgrade began again from the earlier restore point."
restore_run="$(journal run)"

# Its install run's Doctor, with the audit's and the event log's protections required.
expect_output "Doctor" "Result: READY"
[[ "$(grep -c "^upgrade .* ${older} ${newer} ${restore_run}\$" "$state_directory/history")" == 1 ]] ||
  fail "the history does not name the upgrade once."
next_command
# shellcheck disable=SC2086
run_installer finished-killed 137 env EKKLESIA_INSTALL_FAULT=upgrade:finished $next
installed_with="$(sed -n 's/^installer=//p' "$etc_directory/installed-with")"
[[ "$installed_with" == "$kept/deploy/ekklesia-install" ]] ||
  fail "the installation's installer is ${installed_with}, not the kept checkout of ${newer}."
[[ -f "$state_directory/upgrade" ]] || fail "the journal was removed before the end."
next_command
[[ "$next" == "${kept}/deploy/ekklesia-install upgrade --instance ${instance} --answers ${saved}" ]] ||
  fail "status names ${next}, not release ${newer}'s installer."
pass "its install run's Doctor passes; the history names the upgrade once; once the installer is the target's, status names it to go on"

step "Run again: the upgrade ends"
# shellcheck disable=SC2086
run_installer upgraded 0 $next
expect_output "the end" "Instance ${instance} is upgraded to release ${newer}"
expect_output "the end" "Its restore point, backup run ${restore_run}, is kept"
pass "run again, the upgrade ends: release ${newer}, from restore point ${restore_run}"

# --- 5. The end ------------------------------------------------------------------------------------

step "What the upgrade leaves"
for file in upgrade upgrade.answers quiesced; do
  [[ ! -e "$state_directory/$file" ]] || fail "the upgrade left ${state_directory}/${file}."
done
[[ "$(find "$state_directory/releases" -mindepth 1 -maxdepth 1 -printf '%f\n')" == "$newer" ]] ||
  fail "the kept releases are not ${newer} alone."
[[ "$(grep -c '^upgrade ' "$state_directory/history")" == 1 ]] || fail "the history names more than one upgrade."
[[ "$(grep -c '^rollback ' "$state_directory/history")" == 2 ]] || fail "the history does not name the two rollbacks."
for tag in "${image_tag}-previous" "${image_tag}-upgrade"; do
  ! docker image inspect "$tag" >/dev/null 2>&1 || fail "the upgrade left ${tag}."
done
[[ "$(image_version "$image_tag")" == "$newer" ]] || fail "the installation's image is not release ${newer}'s."
postgres="$(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" \
  --filter label=com.docker.compose.service=postgres --filter status=running)"
[[ -n "$postgres" ]] || fail "PostgreSQL is not running."
[[ "$(docker exec "$postgres" sh -c 'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "$1"' sql \
  "SELECT count(*) FROM pg_indexes WHERE indexname = 'ekklesia_core_verification_upgrade_proof_idx'")" == 1 ]] ||
  fail "release ${newer}'s migration is not applied: its index is not in the database."
for service in api audit; do container_running "$service" || fail "the ${service} service is not running."; done
run_installer status-upgraded 0 "$installed_with" status --answers "$saved"
expect_output "status" "Build:         release ${newer}, commit ${newer_commit}"
[[ "$output" != *"Upgrade:"* ]] || fail "status still says an upgrade is under way."
run_installer plan-again 0 "$installed_with" upgrade --plan --instance "$instance" --answers "$saved"
expect_output "a plan after it" "Release ${newer}, the one installed, is the newest release in https://github.com/ZayinSoftware/Ekklesia"
pass "release ${newer} runs with its migration applied and its writers started; the journal, the answers copy, the quiesced file, release ${older}'s checkout and both extra images are gone; status shows no upgrade, and a plan finds nothing newer (${runs} installer runs)"
