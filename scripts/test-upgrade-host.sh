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
#      GitHub, built, its owner made, its backups on the share with their recovery kit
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
#      are gone, and a plan finds nothing newer;
#   6. updates that undo themselves (ADR 0152), to two more releases that say they can be undone, each time
#      ending with the host started again and its own units going on, with no recovery code:
#      - 0.9.32, with one more migration and two services no older installer knows: tried at the terminal and
#        killed just before the decision, 0.9.31 is back with its database;
#      - 0.9.32 again, asked for through the Dashboard's API as its owner: refused within the hour, then got
#        ready, planned for tomorrow, cancelled, and made at once, by systemd's path unit, services and timer;
#      - 0.9.33, whose API ends as it starts: undone by itself, and killed while the database's volume is
#        empty.
#      Meanwhile somebody opens the Dashboard again and again, through the installation's own proxy (PROXY=caddy, with
#      a site CA of its own): they see the page that says what happens, and then the Dashboard, and hardly ever nobody.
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
for command in docker systemctl systemd-escape mount.cifs findmnt unshare git curl openssl jq ip; do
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
# An address of this host's own, for the installation's proxy to listen on: nothing else is there.
people_address=10.254.7.21
people_pid=""

cleanup() {
  local status=$? unit name mount_prefix
  trap - EXIT INT TERM
  [[ -z "$people_pid" ]] || kill "$people_pid" "$people_held" 2>/dev/null || true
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
  if [[ -f "$work/hosts.before" ]]; then cat -- "$work/hosts.before" >/etc/hosts; fi
  systemctl unset-environment EKKLESIA_INSTALL_FAULT 2>/dev/null || true
  [[ ! -e "$work/people.address" ]] || ip address del "${people_address}/32" dev lo 2>/dev/null || true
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
    [[ -f "$work/hosts.before" ]] || ! grep -qwF -- "$github_address" /etc/hosts || fail "${name}: the test's hosts file reached this host's /etc/hosts."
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
ip address add "${people_address}/32" dev lo || fail "${people_address} could not be made an address of this host."
: >"$work/people.address"
# The nightly backup's time is half a day away, so no night's run starts while this runs. The first
# backup does not wait for it, and is waited for below.
{
  printf 'INSTANCE=%s\nHOSTNAME=%s.installer.test\nSTORAGE_HOSTNAME=storage.%s.installer.test\n' "$instance" "$instance" "$instance"
  printf 'ETC_ROOT=%s\nSTATE_ROOT=%s\nCONFIRM_MIGRATIONS=yes\nCOMPOSITION=release\nRELEASE=%s\n' "$etc_root" "$state_root" "$older"
  printf 'RELEASE_REPOSITORY=https://github.com/ZayinSoftware/Ekklesia\nRELEASE_CA_FILE=%s\n' "${github_dir}/ca.crt"
  printf 'OWNER_EMAIL=owner@%s.installer.test\nBUILDER=%s\nPASSWORD_BREACH_CHECK=off\n' "$instance" "$builder"
  printf 'BACKUP_SHARE=//127.0.0.1/backups\nBACKUP_SHARE_CREDENTIALS=%s\nBACKUP_COMPUTER=upgrade-test\nBACKUP_TIME=%s\n' \
    "$work/share.credentials" "$(date -d '+12 hours' +%H:%M)"
  printf 'PROXY=caddy\nCERTIFICATES=private-ca\nLISTEN_ADDRESS=%s\nPRIVATE=yes\n' "$people_address"
} >"$work/install.answers"
# The owner's password on standard input, as an unattended operator gives it (ADR 0102 §8); the
# recovery kit needs a terminal, so that step stays pending, and the run says so (exit status 3).
(umask 077 && openssl rand -hex 16 | tr -d '\n' >"$work/owner-password")
input="$work/owner-password"
run_installer install 3 bash "$release_src/deploy/ekklesia-install" install --answers "$work/install.answers"
input=/dev/null
expect_output "the install" "release ${older} (commit ${older_commit})."
expect_output "the install" "The recovery kit needs an operator at a terminal: this step stays pending"

# The recovery kit, the operator at a terminal stood in for by files (what they type, and
# the terminal), as scripts/test-backup-share-host.sh does: the install run again, with them.
lines=()
while IFS= read -r line; do lines+=("$line"); done <"$release_src/deploy/ekklesia-install"
[[ "${lines[-1]}" == 'main "$@"' ]] || fail "the installer no longer ends with main."
printf '%s\n' "${lines[@]:0:${#lines[@]}-1}" >"$work/installer.sh"
kit="$(bash -c 'source "$1"; new_kit_code' bash "$work/installer.sh")"
[[ "$kit" =~ ^[A-Z2-7]{32}$ ]] || fail "no recovery kit could be made to type."
printf '%s' "$kit" >"$work/kit"
printf '%s\n' "" "$kit" >"$work/typed"
input="$work/typed"
run_installer install-attended 0 bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
  work="$3"; recovery_attended() { :; }; recovery_terminal_path="$work/terminal"
  new_kit_code() { cat "$work/kit"; }
  shift 3; main "$@"' bash "$work/installer.sh" "$release_src" "$work" install --answers "$work/install.answers"
input=/dev/null
[[ "$(grep -c 'RECOVERY KIT 1: CONFIDENTIAL' "$work/terminal")" == 1 ]] || fail "the recovery kit was not shown on the terminal."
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
pass "release ${older} is installed from its checkout, verified on the test's GitHub, with its owner, its backups on the encrypted share, and their recovery kit; the first backup started by itself and was restored once to check it"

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
# Attended: the recovery kit's code typed, at a terminal stood in for by files, as the install's recovery step was.
printf '%s\n' "$kit" >"$work/typed"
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
[[ "$output" != *"$kit"* ]] || fail "the recovery kit's code reached the rollback's output."
! grep -rqF --exclude-dir=.backup -- "$kit" "$etc_root" "$state_root" || fail "the recovery kit's code was written to the installation's files."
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
pass "rolled back once the database had changed: restore point ${restore_run} restored in place with the recovery kit's code typed, checked and out of isolation, the migration's index gone, release ${older} running, what the upgrade left kept aside until --remove-replaced"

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

# --- 6. Updates that undo themselves, and the Dashboard's (ADR 0152) ----------------------------------

step "Release 0.9.32, which says that an update to it can be undone: tried at the terminal, and killed"
# From here on this host itself knows the test's GitHub by GitHub's names: what the Dashboard asks for is made by
# systemd's services, which run in no namespace of the test's, and the installer takes no change to its units.
# cleanup puts the host's file back.
cp -- /etc/hosts "$work/hosts.before"
cat -- "$work/hosts" >/etc/hosts
publish_release() { # publish_release <version>: its tag, and its draft becomes a release
  local id token
  id="$(jq -r --arg v "$1" '.releases[$v]' "${github_dir}/fixtures.json")"
  token="$(jq -r .token "${github_dir}/fixtures.json")"
  git -c safe.directory="$release_src" -c http.sslCAInfo="${github_dir}/ca.crt" -C "$release_src" \
    push -q "https://x-access-token:${token}@github.com/ZayinSoftware/Ekklesia.git" "refs/tags/v$1:refs/tags/v$1" ||
    fail "release $1's tag could not be pushed to the test's GitHub."
  curl -fsS --cacert "${github_dir}/ca.crt" -X PATCH -H "Authorization: Bearer ${token}" \
    -H 'Content-Type: application/json' -d '{"draft":false}' \
    "https://api.github.com/repos/ZayinSoftware/Ekklesia/releases/${id}" | jq -e '.draft == false' >/dev/null ||
    fail "release $1 could not be published on the test's GitHub."
}
instance_container() { # instance_container <service>: its running container
  docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}" \
    --filter "label=com.docker.compose.service=$1" --filter status=running
}
# owner_asks <method> <path> [<body>]: the Dashboard's API, as the owner's browser asks it: `owner_answer` is the
# status and the body. The first sign-in's cookie is used until the end.
owner_cookie="$work/cookie"
owner_asks() {
  local api
  api="$(instance_container api)"
  owner_answer="000"
  [[ -n "$api" ]] || return 0
  owner_answer="$(docker exec -e METHOD="$1" -e ASK="$2" -e BODY="${3-}" -e COOKIE="$(cat -- "$owner_cookie" 2>/dev/null)" \
    -e ORIGIN="https://${instance}.installer.test" "$api" node -e '
    const { METHOD: method, ASK: path, BODY: body, COOKIE: cookie, ORIGIN: origin } = process.env;
    fetch(`http://127.0.0.1:3000${path}`, { method, body: body || undefined, signal: AbortSignal.timeout(10000),
      headers: { origin, cookie, ...(body ? { "content-type": "application/json" } : {}) } }).then(async (answer) => {
      const session = answer.headers.getSetCookie().find((one) => one.includes("session_token"));
      console.log(`${answer.status} ${path.startsWith("/api/auth/") ? (session ?? "").split(";")[0] : await answer.text()}`);
    }, () => console.log("000"));' 2>/dev/null)" || owner_answer="000"
}
update_state() { # update_state <jq filter>: what the Dashboard is told now, "" while nobody answers
  owner_asks GET /api/v1/platform-update
  [[ "$owner_answer" == "200 "* ]] || return 0
  jq -r "$1" <<<"${owner_answer#* }"
}
update_waits() { # update_waits <seconds> <jq filter> <what for>: until the filter answers true
  local until=$((SECONDS + $1))
  until [[ "$(update_state "$2")" == true ]]; do
    ((SECONDS < until)) || {
      printf '%s\n' "$owner_answer" "$(cat -- "$state_directory/upgrade" 2>/dev/null)" >&2
      journalctl -u "ekklesia-${instance}-*" --no-pager -o short-iso | tail -n 60 >&2
      fail "$3: not after $1 seconds."
    }
    sleep 2
  done
}
owner_does() { # owner_does <what> <body> <state and reason>: asks, and waits for what this host says; `request` is its id
  local answer="" i
  owner_asks POST "/api/v1/platform-update/$1" "$2"
  [[ "$owner_answer" == "202 "* ]] || fail "the Dashboard's \"$1\" was answered ${owner_answer}."
  request="$(jq -r .id <<<"${owner_answer#* }")"
  for ((i = 0; i < 60; i++)); do
    owner_asks GET "/api/v1/platform-update/requests/${request}"
    answer="$(jq -r '"\(.state) \(.reason)"' <<<"${owner_answer#* }" 2>/dev/null)" || answer=""
    [[ "$answer" != "done "* && "$answer" != "failed "* && ("$1" != look || "$answer" != "working "*) ]] || break
    sleep 1
  done
  # shellcheck disable=SC2053 # a pattern
  [[ "$answer" == $3 ]] || fail "the Dashboard's \"$1\" ended as \"${answer}\", not \"$3\"."
}
trial_index_present() { # the migration that release 0.9.32 brings
  [[ "$(docker exec "$(instance_container postgres)" sh -c 'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "$1"' sql \
    "SELECT count(*) FROM pg_indexes WHERE indexname = 'ekklesia_core_verification_trial_proof_idx'")" == 1 ]]
}
# audit_ends <line>...: what the security audit says of how each that the Dashboard asked for ended, the first one
# first: `<plan>|<outcome>|<reason>`, each once. The API writes it, and this host then forgets its own.
audit_ends() {
  local until=$((SECONDS + 150)) wanted has=""
  wanted="$(printf '%s\n' "$@")"
  until [[ "$has" == "$wanted" && ! -e "$state_directory/update-offer/ended" ]]; do
    ((SECONDS < until)) || fail "the audit has how these ended: ${has}, not ${wanted}; what this host still keeps: $(cat -- "$state_directory/update-offer/ended" 2>/dev/null)."
    sleep 2
    has="$(docker exec "$(instance_container postgres)" sh -c 'exec psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "$1"' sql \
      "SELECT metadata->>'planId', outcome, reason_code FROM ekklesia_core_security_audit WHERE action = 'platform.update.result' ORDER BY occurred_at")" || has=""
  done
}
# people_begin <name>, people_end <seconds>: somebody opens the Dashboard again and again meanwhile, through the
# installation's own proxy. A line for each time: when, in milliseconds, and `dashboard`, `page <what it says>`, or the
# status of what else answered, 000 for nobody. They see the page, and the Dashboard in the end; what is neither never
# lasts longer than that, over the moments at which the two take turns.
people_log=""
people_held=""
people_at() {
  curl -s --cacert "$etc_directory/routing/site-ca/ca.crt" --resolve "${instance}.installer.test:443:${people_address}" "$@"
}
# people_hold: once the Dashboard is back, somebody holds a connection open, as a screen does: a proxy that is replaced
# would wait for it, and let nobody in. It is a request that says more is coming, and never sends it. Not before: the API
# gives a request half a minute to finish when it stops (HTTP_DRAIN_TIMEOUT_MS), and ends a screen's by itself.
people_hold() {
  until grep -q ' page ' "$people_log" 2>/dev/null && [[ "$(tail -n 1 "$people_log")" == *" dashboard" ]]; do sleep 0.2; done
  while :; do
    people_at -o /dev/null --http1.1 -H "Origin: https://${instance}.installer.test" -H 'Content-Type: application/json' \
      -H 'Content-Length: 9' --data '{' "https://${instance}.installer.test/api/v1/device-pairing/requests" || true
    sleep 0.5
  done
}
people_begin() {
  people_log="$work/people.$1"
  (
    while :; do
      status="$(people_at --max-time 5 -o "$work/people.answer" -w '%{http_code}' -H 'Accept: text/html' \
        "https://${instance}.installer.test/settings/system" 2>/dev/null)" || status=000
      seen=""
      [[ ! "$(cat "$work/people.answer" 2>/dev/null)" =~ data-waiting=\"([a-z]+)\" ]] || seen="${BASH_REMATCH[1]}"
      if [[ "$status" == 503 && -n "$seen" ]]; then status="page ${seen}"; elif [[ "$status" == 200 ]]; then status=dashboard; fi
      printf '%s %s\n' "$(date +%s%3N)" "$status" >>"$people_log"
      sleep 0.2
    done
  ) &
  people_pid=$!
  people_hold &
  people_held=$!
}
people_end() {
  local most
  sleep 2
  pkill -P "$people_held" || true
  kill "$people_pid" "$people_held" && wait "$people_pid" "$people_held" 2>/dev/null || true
  people_pid=""
  people_held=""
  most="$(awk '$2 == "page" || $2 == "dashboard" { since = $1; next } { if ($1 - since > most) most = $1 - since } END { print most + 0 }' "$people_log")"
  if [[ "$(tail -n 1 "$people_log")" != *" dashboard" ]] || (($(grep -c ' page ' "$people_log") < 20 || most > $1 * 1000)); then
    cut -d' ' -f2- "$people_log" | uniq -c >&2
    fail "whoever opens the Dashboard meanwhile sees something else than the page and then the Dashboard, for ${most} ms at a time."
  fi
}
# without_container <id>: it is gone, or is within half a minute.
without_container() {
  local waited
  for ((waited = 0; waited < 30; waited++)); do
    [[ -n "$(docker ps --all --quiet --filter "id=$1")" ]] || return 0
    sleep 1
  done
  return 1
}
# host_starts: as after a power cut. The containers that ran come back, and systemd starts what is enabled for
# it: the unit that goes on with whatever was cut off.
modules_unit="$(cd /etc/systemd/system && ls ekklesia-"${instance}"-*-modules.service)"
host_starts() {
  local id
  # Nothing of systemd's runs on through a power cut, nor waits to be tried again.
  systemctl stop "$modules_unit"
  for id in $(docker ps --quiet --filter "label=com.docker.compose.project=ekklesia-${instance}"); do
    # One that was being removed as the power went is gone.
    docker restart -t 5 "$id" >/dev/null || without_container "$id" || fail "container ${id} did not start with the host."
  done
  systemctl is-enabled --quiet "$modules_unit" || fail "${modules_unit} doesn't start with the host."
  systemctl start "$modules_unit" || {
    journalctl -u "$modules_unit" --no-pager -o short-iso | tail -n 60 >&2
    fail "what goes on after a power cut did not succeed."
  }
}
# release_runs <version> <trial index: yes|no>: exactly that release is there, whole, and nothing of an update's.
release_runs() {
  local version="$1" service left
  [[ "$(sed -n 's/^version=//p' "$etc_directory/composition")" == "$version" && "$(image_version "$image_tag")" == "$version" ]] ||
    fail "release ${version} is not the one installed."
  if trial_index_present; then left=yes; else left=no; fi
  [[ "$left" == "$2" ]] || fail "release ${version} runs, and whether release 0.9.32's migration is in the database: ${left}."
  for service in api audit $([[ "$2" == no ]] || printf 'tried later'); do
    container_running "$service" || fail "release ${version}: the ${service} service is not running."
  done
  [[ "$2" == yes || -z "$(instance_container tried)$(instance_container later)" ]] || fail "a service of release 0.9.32 was left."
  for left in "$state_directory"/{upgrade,upgrade-copy,upgrade.answers,quiesced}; do
    [[ ! -e "$left" ]] || fail "${left} was left."
  done
  [[ -z "$(docker volume ls --quiet | grep -F "ekklesia-${instance}_postgres-data-before-")" ]] || fail "the copy of the database was left."
  [[ -z "$(docker ps --all --quiet --filter label=org.ekklesia.install.waiting --filter "label=org.ekklesia.install.instance=${instance}")" &&
    ! -e "$state_directory/waiting" ]] || fail "the page that is shown meanwhile was left."
  [[ -n "$(instance_container routing)" && ! -e "$state_directory/upgrade-proxy" &&
    -z "$(docker ps --all --quiet --filter "name=^ekklesia-${instance}-routing-tried\$")" ]] ||
    fail "the installation's proxy is not release ${version}'s own."
  update_waits 60 '.available' "release ${version}'s API"
}
owner_asks POST /api/auth/sign-in/email \
  "{\"email\":\"owner@${instance}.installer.test\",\"password\":\"$(cat -- "$work/owner-password")\"}"
[[ "$owner_answer" == "200 "*session_token* ]] || fail "the owner could not sign in: ${owner_answer%% *}."
(umask 077 && printf '%s' "${owner_answer#* }" >"$owner_cookie")
trial=0.9.32
publish_release "$trial"
run_installer trial-plan 0 "$installed_with" upgrade --plan --instance "$instance" --answers "$saved"
expect_output "the plan" "release ${newer} is put back exactly as"
run_installer trial-killed 137 env EKKLESIA_INSTALL_FAULT=update:checked \
  "$installed_with" upgrade --instance "$instance" --answers "$saved" --confirm "$instance"
[[ "$(journal step)" == trial ]] || fail "the journal says $(journal step), not that release ${trial} is tried."
trial_index_present || fail "release ${trial} was tried without its migration."
container_running tried || fail "a service that says it starts in a trial did not."
! container_running later || fail "a service that says nothing of its start was started in the trial."
owner_asks GET /api/v1/platform-update
[[ "$owner_answer" != 200* ]] || fail "somebody was answered while release ${trial} was tried: ${owner_answer}."
host_starts
release_runs "$newer" no
grep -q "^undone .* ${newer} ${trial} .* INTERRUPTED\$" "$state_directory/history" || fail "the history does not say that the update was undone."
update_waits 60 '.history[0].result == "undone" and .history[0].reason == "INTERRUPTED"' "the Dashboard's history of it"
pass "release ${trial} is tried behind the closed door with its migration and the service that says so; killed before the decision, and the host started again, release ${newer} is back by itself, with its database, asking for no recovery code"

step "The same update from the Dashboard"
owner_does look '' "failed TOO_SOON"
# An hour later.
sed -i "s/^at=.*/at=$(date -u -d '-61 minutes' +%Y-%m-%dT%H:%M:%SZ)/" "$state_directory/update-offer/withdrawn"
owner_does look '' "@(working|done) null"
update_waits 600 ".state == \"ready\" and .version == \"${trial}\" and .offer.migrations == 1" "getting release ${trial} ready"
offer="$(update_state .offer.digest)"
[[ "$offer" == "$(sha256sum -- "$state_directory/update-offer/offer.json" | cut -d' ' -f1)" ]] || fail "the Dashboard has another offer than this host."
# Tomorrow, and then not: the timer has the moment, and then hasn't.
update_timer="$(cd /etc/systemd/system && ls ekklesia-"${instance}"-*-update.timer)"
tomorrow="$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:00Z)"
owner_does plan "{\"digest\":\"${offer}\",\"at\":\"${tomorrow}\",\"notice\":false}" "done null"
[[ "$(update_state .plan.at)" == "$tomorrow" ]] || fail "the Dashboard does not show the plan."
[[ "$(systemctl show --property=TimersCalendar --value "$update_timer")" == *"${tomorrow:0:10} ${tomorrow:11:8} UTC"* ]] ||
  fail "the timer does not have the planned moment."
cancelled="$request"
owner_does cancel "{\"id\":\"${cancelled}\"}" "done null"
[[ "$(update_state .plan)" == null && -z "$(systemctl show --property=TimersCalendar --value "$update_timer")" ]] ||
  fail "the cancelled plan is still there."
people_begin update
owner_does plan "{\"digest\":\"${offer}\",\"at\":null,\"notice\":false}" "done null"
made="$request"
update_waits 900 ".installed == \"${trial}\" and .running == null and .last.result == \"installed\"" "the update to release ${trial}"
release_runs "$trial" yes
people_end 5
installed_with="$(sed -n 's/^installer=//p' "$etc_directory/installed-with")"
[[ "$installed_with" == "$state_directory/releases/${trial}/deploy/ekklesia-install" ]] ||
  fail "the installation's installer is ${installed_with}, not release ${trial}'s."
pass "asked too soon after it was undone, refused; an hour later the host gets it ready, plans it for tomorrow, cancels it, and makes it at once: release ${trial} runs with its migration, both its services and its own proxy, the owner is still signed in, and whoever opened the Dashboard meanwhile saw the page that says so"

step "Release 0.9.33, whose API ends as it starts: undone by itself, and killed while it is"
broken=0.9.33
publish_release "$broken"
owner_does look '' "@(working|done) null"
update_waits 600 ".state == \"ready\" and .version == \"${broken}\"" "getting release ${broken} ready"
# Whichever of systemd's services gets to that point is killed there: the database's volume is empty then.
systemctl set-environment EKKLESIA_INSTALL_FAULT=update-undo:emptied
owner_does plan "{\"digest\":\"$(update_state .offer.digest)\",\"at\":null,\"notice\":false}" "done null"
update_unit="${update_timer%.timer}.service"
for ((i = 0; i < 300; i++)); do
  [[ "$(journal step 2>/dev/null)" != undoing || "$(systemctl show --property=ActiveState --value "$update_unit")" == activating ]] || break
  sleep 2
done
systemctl unset-environment EKKLESIA_INSTALL_FAULT
((i < 300)) && journalctl -u "$update_unit" --no-pager -o cat | grep -qF "fault injected at update-undo:emptied" || {
  journalctl -u "$update_unit" --no-pager -o short-iso | tail -n 60 >&2
  fail "the update to release ${broken} was not killed while it was being undone."
}
host_starts
release_runs "$trial" yes
grep -q "^undone .* ${trial} ${broken} .* NOT_STARTED\$" "$state_directory/history" || fail "the history does not say why release ${broken} was undone."
update_waits 60 ".installed == \"${trial}\" and .running == null and .last.result == \"undone\" and .last.reason == \"NOT_STARTED\"" "what the Dashboard says of it"
[[ "$(update_state '.state')" == available ]] || fail "release ${broken} is offered again by itself."
run_installer status-undone 0 "$installed_with" status --answers "$saved"
expect_output "status" "Build:         release ${trial},"
[[ "$output" != *"Upgrade:"* ]] || fail "status still says an upgrade is under way."
audit_ends "${cancelled}|failed|cancelled" "${made}|succeeded|" "${request}|failed|undone-not-started"
pass "an update to a release whose API doesn't start is undone by itself; killed with the database's volume empty, and the host started again, release ${trial} is back with everything, the owner still signed in, the Dashboard says why, and the audit has how each of the three ended (${runs} installer runs)"
