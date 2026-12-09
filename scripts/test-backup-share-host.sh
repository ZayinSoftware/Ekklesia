#!/usr/bin/env bash
# Proves the installer's backup destination (ADR 0102 §11, ADR 0103 §1 and §4; slice S6a) on a real
# kernel, with real systemd and mount.cifs, against two disposable SMB 3 servers in containers: one
# that requires encryption, and one that offers none. CI runs it as root on a disposable runner
# (`storage-encryption`): it writes systemd units and mounts shares while it runs, so never run it on
# a host anyone uses.
#
#   sudo bash scripts/test-backup-share-host.sh
#
# The installer's own functions are run, not a copy of them (tests/installer-backup-destination.test.ts
# runs the same functions with systemd stubbed, for every rule):
#   1. a share whose server encrypts is mounted by the installer's unit, over SMB 3 with `seal` as
#      the kernel reports it, enabled for boot after the network; what is written there reaches the
#      server; a re-run verifies it again without remounting; and removing it unmounts the share,
#      removes the unit and leaves the server's files as they were;
#   2. a share whose server offers no encryption is refused: the mount fails, nothing is recorded,
#      and BACKUP_SHARE=later then leaves no unit behind;
#   3. the transport is read from the live mount: the same server mounted by hand without `seal` is
#      judged not encrypted, and with `seal`, encrypted;
#   4. nothing the installation did not make is taken over: a share mounted by hand where the
#      instance's share belongs is refused and left mounted, and a unit by the instance's unit name
#      that the installation did not write is refused, and left as it is by BACKUP_SHARE=later and
#      by a discard's removal;
#   5. the backup service runs on that share, from the pinned images: TLS from its own CA (a client
#      given another CA is refused), append-only (a snapshot cannot be forgotten), each REST user
#      confined to its own repository, on an internal network with no published port; the data and
#      anchors repositories are made there and recorded once; a re-run verifies them again without
#      restarting the server; every start of the server, as Docker's restart policy or a reboot makes
#      it, goes through its gate, which refuses the host's own disk where the share belongs and a
#      share mounted without `seal`; another installation that names the same computer is refused
#      and leaves them untouched; and removing the service and the mount leaves the repositories on
#      the share;
#   6. the recovery keys and records (an operator's typing and terminal stood in for by files): R and
#      R′ are added to the real repositories and K's keys repository is made through the real server,
#      with the audit signing key in it; no value reaches the output, a file, or the server's log; and
#      with the share mounted read-only by hand and no server or network at all, R, R′ and K each open
#      their repository directly, K restoring the signing key; a re-run verifies it all again; and
#      discard refuses an instance with a backup.
#
# Needs: Docker (it builds a small image, runs two containers and the backup service's, pulls the
# pinned images, and removes them), systemd, mount.cifs (cifs-utils), and a kernel with the cifs file
# system.

set -Eeuo pipefail
export LC_ALL=C

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
installer="$repository_root/deploy/ekklesia-install"
image="ekklesia-test-backup-share:local"
password="$(openssl rand -hex 24)"

fail() {
  echo "test-backup-share-host: FAIL: $*" >&2
  exit 1
}
pass() { echo "ok - $*"; }

[[ "$(id -u)" == 0 ]] || {
  echo "test-backup-share-host: run as root, on a disposable machine." >&2
  exit 1
}
for command in docker systemctl systemd-escape mount.cifs findmnt openssl; do
  command -v "$command" >/dev/null 2>&1 || fail "${command} is required."
done
modprobe cifs 2>/dev/null || true
grep -qw cifs /proc/filesystems || fail "this kernel has no cifs file system."

work="$(mktemp -d /var/tmp/ekklesia-backup-share.XXXXXX)"
servers=(ekklesia-test-share-sealed ekklesia-test-share-plain)
cleanup() {
  local unit project
  # The backup service's containers hold the share's mounts: they go first.
  for project in ekklesia-service_backup ekklesia-other_backup; do
    docker ps --all --quiet --filter "label=com.docker.compose.project=${project}" | xargs -r docker rm -f >/dev/null 2>&1 || true
    docker network rm "${project}_backup" >/dev/null 2>&1 || true
  done
  for unit in /etc/systemd/system/*ekklesia\\x2dbackup\\x2dshare*.mount; do
    [[ -f "$unit" ]] || continue
    systemctl disable --now --quiet "$(basename -- "$unit")" 2>/dev/null || true
    rm -f -- "$unit"
  done
  systemctl daemon-reload || true
  while read -r point; do umount -- "$point" 2>/dev/null || true; done < <(findmnt -rn -o TARGET | grep -F -- "$work" || true)
  docker rm -f "${servers[@]}" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "${work:?}"
}
trap cleanup EXIT

docker build -q -t "$image" -f "$repository_root/scripts/backup-share-server.Dockerfile" "$repository_root/scripts" >/dev/null

# start_server <name> <address> <server smb encrypt>: one share, `backups`, writable by one account.
start_server() {
  docker run -d --name "$1" -p "$2:445:445" -e "SHARE_PASSWORD=${password}" -e "ENCRYPT=$3" "$image" sh -ec '
    adduser -D -H -u 1500 backup
    printf "%s\n%s\n" "$SHARE_PASSWORD" "$SHARE_PASSWORD" | smbpasswd -a -s backup >/dev/null
    mkdir -p /srv/backups && chown backup /srv/backups
    printf "%s\n" "[global]" "server role = standalone server" "server min protocol = SMB3" \
      "server smb encrypt = $ENCRYPT" "map to guest = never" "disable netbios = yes" "smb ports = 445" \
      "load printers = no" "printing = bsd" "printcap name = /dev/null" "disable spoolss = yes" \
      "[backups]" "path = /srv/backups" "read only = no" "valid users = backup" >/etc/samba/smb.conf
    exec smbd --foreground --no-process-group --debug-stdout' >/dev/null
  local waited=0
  until bash -c "</dev/tcp/$2/445" 2>/dev/null; do
    ((waited++ < 60)) || {
      docker logs "$1" >&2 || true
      fail "the SMB server $1 did not start."
    }
    sleep 0.5
  done
}
start_server "${servers[0]}" 127.0.0.1 required
start_server "${servers[1]}" 127.0.0.2 off

# The share account's credentials file, as an operator writes it: root's alone.
printf 'username=backup\npassword=%s\n' "$password" >"$work/share.credentials"
chmod 600 "$work/share.credentials"
lines=()
while IFS= read -r line; do lines+=("$line"); done <"$installer"
[[ "${lines[-1]}" == 'main "$@"' ]] || fail "the installer no longer ends with main."
printf '%s\n' "${lines[@]:0:${#lines[@]}-1}" >"$work/installer.sh"

# installer <instance> <share> <script>: the installer's functions, for one instance under $work.
installer() {
  bash -c '
    source "$1"
    work="$2"; instance="$3"; project="ekklesia-$3"
    install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
    etc_root="$work/etc"; state_root="$work/ekklesia-backup-share"
    etc_directory="$etc_root/$instance"; state_directory="$state_root/$instance"
    scripts_directory="$(dirname -- "$5")/scripts"
    checkout="$(cd -- "$(dirname -- "$5")/.." && pwd)"
    mkdir -p "$etc_directory" "$state_directory"
    # A descriptor of its own, as the installer has: its docker wrapper closes it.
    exec {operator_input}</dev/null
    answers[BACKUP_SHARE]="$4"
    answers[BACKUP_SHARE_CREDENTIALS]="$work/share.credentials"
    [[ "$4" == later ]] || answers[BACKUP_COMPUTER]="${computer:-church-server}"
    eval "$6"' bash "$work/installer.sh" "$work" "$1" "$2" "$installer" "$3"
}

step="act_backup_destination && verify_backup_destination"

# 1. A server that encrypts: mounted, sealed, enabled for boot after the network, and removed whole.
output="$(installer sealed //127.0.0.1/backups "$step && backup_mount_unit && backup_mount_point" 2>&1)" ||
  fail "the installer could not mount a share whose server encrypts: ${output}"
unit="$(sed -n 1p <<<"$(tail -n 2 <<<"$output")")"
point="$(tail -n 1 <<<"$output")"
options="$(findmnt -rn -o FSTYPE,OPTIONS --mountpoint "$point")" || fail "nothing is mounted at the share's mount point."
[[ "$options" == cifs\ * && ",${options#cifs }," == *,seal,* && ",${options#cifs }," =~ ,vers=3\.[0-9.]+, ]] ||
  fail "the share is not mounted over SMB 3 with seal: ${options}"
systemctl is-enabled --quiet "$unit" || fail "the share's unit is not enabled."
[[ "$(systemctl show -p After --value "$unit")" == *network-online.target* ]] || fail "the share's mount does not wait for the network."
[[ "$(systemctl show -p WantedBy --value "$unit")" == *remote-fs.target* ]] || fail "the share is not mounted at boot with the remote file systems."
printf 'written through the mount\n' >"$point/proof"
[[ "$(docker exec "${servers[0]}" cat /srv/backups/proof)" == "written through the mount" ]] ||
  fail "what was written at the mount point did not reach the server."
[[ "$(installer sealed //127.0.0.1/backups 'backup_transport')" == encrypted ]] ||
  fail "the installer does not read the live mount as encrypted."
mount_id() { awk -v point="$1" '$5 == point { id = $1 } END { print id }' /proc/self/mountinfo; }
before="$(mount_id "$point")"
installer sealed //127.0.0.1/backups "$step" >/dev/null 2>&1 || fail "a re-run did not verify the mounted share again."
[[ -n "$before" && "$(mount_id "$point")" == "$before" ]] || fail "a re-run remounted a share that was mounted and verified."
pass "a share whose server encrypts is mounted by the installer's unit over SMB 3 with seal, enabled for boot after the network, written through, and verified again without remounting"
installer sealed //127.0.0.1/backups 'remove_backup_mount "$(recorded_backup unit)"' >/dev/null ||
  fail "the share's mount could not be removed."
! findmnt -rn --mountpoint "$point" >/dev/null || fail "the share is still mounted after its removal."
[[ ! -e "/etc/systemd/system/$unit" && ! -e "$point" ]] || fail "the share's unit or mount point is left behind."
[[ "$(docker exec "${servers[0]}" cat /srv/backups/proof)" == "written through the mount" ]] ||
  fail "removing the mount changed the share's files."
pass "removing it unmounts the share, removes its unit and mount point, and leaves the share's files as they were"

# 2. A server that offers no encryption: refused, nothing recorded, and nothing left by later.
if output="$(installer refused //127.0.0.2/backups "$step" 2>&1)"; then
  fail "a share whose server offers no encryption was mounted."
fi
[[ "$output" == *"the backup share could not be mounted"* ]] || fail "the refusal does not say why: ${output}"
[[ ! -e "$work/etc/refused/backup/destination" ]] || fail "a refused share was recorded."
! findmnt -rn --mountpoint "$work/ekklesia-backup-share/.backup/refused" >/dev/null || fail "a refused share is mounted."
installer refused later "$step" >/dev/null 2>&1 || fail "BACKUP_SHARE=later did not clean up the refused share."
[[ -z "$(ls /etc/systemd/system | grep -F 'refused' || true)" ]] || fail "the refused share's unit is left behind."
pass "a share whose server offers no encryption is refused, recorded nowhere, and BACKUP_SHARE=later leaves no unit behind"

# 3. The transport, read from the live mount: without seal, not encrypted; with it, encrypted.
manual="$work/ekklesia-backup-share/.backup/manual"
mkdir -p "$manual"
mount -t cifs //127.0.0.2/backups "$manual" -o "credentials=$work/share.credentials,vers=3.1.1"
[[ "$(installer manual //127.0.0.2/backups 'backup_transport')" == not-encrypted ]] ||
  fail "a share mounted without seal was not judged not encrypted."
umount "$manual"
mount -t cifs //127.0.0.1/backups "$manual" -o "credentials=$work/share.credentials,vers=3.1.1,seal"
[[ "$(installer manual //127.0.0.1/backups 'backup_transport')" == encrypted ]] ||
  fail "a share mounted with seal was not judged encrypted."
[[ "$(installer manual //127.0.0.2/backups 'backup_transport')" == not-encrypted ]] ||
  fail "another share mounted where this one belongs was not refused."
umount "$manual"
[[ "$(installer manual //127.0.0.1/backups 'backup_transport')" == not-mounted ]] ||
  fail "an empty mount point was not judged not mounted."
pass "the transport is read from the live mount: without seal not encrypted, with seal encrypted, another share refused, nothing mounted reported as such"

# 4. What the installation did not make: never taken over, stopped or removed.
foreign="$work/ekklesia-backup-share/.backup/foreign"
mkdir -p "$foreign"
mount -t cifs //127.0.0.1/backups "$foreign" -o "credentials=$work/share.credentials,vers=3.1.1,seal"
if output="$(installer foreign //127.0.0.1/backups "$step" 2>&1)"; then
  fail "a share mounted by hand where the instance's share belongs was taken over."
fi
[[ "$output" == *"something this installation did not mount is mounted at"* ]] || fail "the refusal does not say why: ${output}"
findmnt -rn --mountpoint "$foreign" >/dev/null || fail "the share mounted by hand was unmounted."
[[ ! -e "$work/etc/foreign/backup/destination" ]] || fail "a share mounted by hand was recorded."
umount "$foreign"
stranger_unit="$(installer stranger later 'backup_mount_unit')"
printf '[Unit]\nDescription=Not the installation'"'"'s\n' >"/etc/systemd/system/$stranger_unit"
before="$(cat "/etc/systemd/system/$stranger_unit")"
if output="$(installer stranger //127.0.0.1/backups "$step" 2>&1)"; then
  fail "a unit the installation did not write was taken over."
fi
[[ "$output" == *"exists that this installation did not write"* ]] || fail "the refusal does not say why: ${output}"
installer stranger later "$step" >/dev/null 2>&1 || fail "BACKUP_SHARE=later failed beside another unit."
! installer stranger later 'remove_backup_mount "$(backup_mount_unit)"' >/dev/null 2>&1 ||
  fail "a discard's removal removed a unit the installation did not write."
[[ "$(cat "/etc/systemd/system/$stranger_unit" 2>/dev/null)" == "$before" ]] || fail "a unit the installation did not write was changed."
! findmnt -rn --mountpoint "$work/ekklesia-backup-share/.backup/stranger" >/dev/null || fail "something was mounted through another unit."
rm -f -- "/etc/systemd/system/$stranger_unit"
systemctl daemon-reload
pass "a share mounted by hand where the instance's belongs is refused and left mounted, and a unit the installation did not write is refused, kept by later and by a discard's removal"

# 5. The backup service on the encrypted share, from the pinned images.
steps="act_backup_destination && verify_backup_destination && act_backup_service && verify_backup_service && act_backup_repositories && verify_backup_repositories"
output="$(installer service //127.0.0.1/backups "$steps" 2>&1)" || fail "the backup service and its repositories were not made: ${output}"
server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service_backup --filter label=com.docker.compose.service=rest-server)"
[[ -n "$server" && "$server" != *$'\n'* ]] || fail "the backup service is not running."
[[ "$(docker inspect --format '{{json .HostConfig.PortBindings}} {{json .NetworkSettings.Ports}}' "$server")" =~ ^(\{\}|null)\ (\{\}|null|\{\"8000/tcp\":null\})$ ]] ||
  fail "the backup service publishes a port."
[[ "$(docker network inspect --format '{{.Internal}}' ekklesia-service_backup_backup)" == true ]] ||
  fail "the backup service's network is not internal."
for repository in church-server/ekklesia church-server-anchors/ekklesia; do
  docker exec "${servers[0]}" test -f "/srv/backups/ekklesia-backups/${repository}/config" ||
    fail "the ${repository} repository is not on the share's server."
done
recorded="$(cat "$work/etc/service/backup/repositories")"
[[ "$recorded" =~ ^computer=church-server$'\n'data=[0-9a-f]{64}$'\n'anchors=[0-9a-f]{64}$ ]] ||
  fail "the repositories were not recorded: ${recorded}"
pass "the backup service runs on the encrypted share with no published port, on an internal network, and the data and anchors repositories are made there and recorded"

# What the unattended credentials may do: back up, and read, never forget.
printf 'a backup through the service\n' |
  installer service //127.0.0.1/backups 'restic_run data backup --quiet --stdin --stdin-filename proof' >/dev/null 2>&1 ||
  fail "a backup could not be made with the unattended credentials."
snapshots() { installer service //127.0.0.1/backups 'restic_run data snapshots --json --quiet' 2>/dev/null | jq length; }
[[ "$(snapshots)" == 1 ]] || fail "the backup is not in the repository."
snapshot="$(installer service //127.0.0.1/backups 'restic_run data snapshots --json --quiet' 2>/dev/null | jq -r '.[0].id')"
output="$(installer service //127.0.0.1/backups "restic_run data forget ${snapshot}" 2>&1)" || true
[[ "$(snapshots)" == 1 ]] || fail "forgetting a snapshot through the append-only service removed it."
[[ "$output" == *403* || "$output" == *Forbidden* ]] || fail "the refusal is not the service's: ${output}"
pass "the unattended credentials back up and read, and forgetting a snapshot is refused by the append-only service"

# Each REST user reaches its own repository alone, and only a client trusting the service's CA connects.
# restic retries a refused connection for minutes: the time limit inside its container ends it.
client() {
  installer service //127.0.0.1/backups "backup_compose --profile client run --rm --no-deps -T $1 --volume \"$2:/credentials:ro\" --entrypoint timeout restic 30 restic --no-cache cat config" 2>&1
}
probe="$work/probe-credentials"
mkdir -m 700 "$probe"
data_credentials="$work/etc/service/backup/credentials/data"
sed 's#/church-server/ekklesia/$#/church-server-anchors/ekklesia/#' "$data_credentials/repository" >"$probe/repository"
cp "$data_credentials/key" "$probe/key"
output="$(client "" "$probe")" && fail "the data repository's REST user reached the anchors repository."
[[ "$output" == *401* ]] || fail "the anchors repository was refused for another reason: ${output}"
cp "$data_credentials/repository" "$probe/repository"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$probe/other.key" -out "$probe/other.crt" \
  -days 1 -subj "/CN=Another CA" 2>/dev/null
output="$(client "-e RESTIC_CACERT=/credentials/other.crt" "$probe")" && fail "a client that trusts another CA connected."
[[ "$output" == *certificate* || "$output" == *x509* ]] || fail "the other CA's client was refused for another reason: ${output}"
output="$(client "" "$probe")" || fail "the data repository's own credentials were refused: ${output}"
pass "each REST user reaches only its own repository, and a client trusting another CA is refused"

# A re-run verifies everything again without restarting the server or making anything new.
installer service //127.0.0.1/backups "$steps" >/dev/null 2>&1 || fail "a re-run did not verify the service and repositories again."
[[ "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service_backup --filter label=com.docker.compose.service=rest-server)" == "$server" ]] ||
  fail "a re-run restarted the backup service."
[[ "$(cat "$work/etc/service/backup/repositories")" == "$recorded" ]] || fail "a re-run changed the recorded repositories."
pass "a re-run verifies the service and the repositories again without restarting the server"

# The server's gate, on every start however it is started: with the share gone and the host's own
# disk in its place, or a share mounted without seal, the server exits and writes nothing there.
service_point="$work/ekklesia-backup-share/.backup/service"
service_unit="$(installer service //127.0.0.1/backups 'recorded_backup unit')"
gate_refuses() {
  local waited=0
  docker start "$server" >/dev/null 2>&1 || true
  until [[ "$(docker inspect --format '{{.State.ExitCode}}' "$server")" == 78 ]]; do
    ((waited++ < 60)) || fail "$1"
    sleep 0.5
  done
  docker stop "$server" >/dev/null
  [[ "$(docker logs "$server" 2>&1)" == *"/data is not the backup share mounted over SMB 3 with encryption required by the client"* ]] ||
    fail "the server stopped for another reason than its gate."
}
docker stop "$server" >/dev/null
systemctl stop "$service_unit"
! findmnt -rn --mountpoint "$service_point" >/dev/null || fail "the share is still mounted."
mkdir "$service_point/ekklesia-backups"
gate_refuses "the server started on the host's own disk where the share belongs."
[[ -z "$(ls -A "$service_point/ekklesia-backups")" ]] || fail "the server wrote to the host's own disk."
rmdir "$service_point/ekklesia-backups"
mount -t cifs //127.0.0.2/backups "$service_point" -o "credentials=$work/share.credentials,vers=3.1.1"
mkdir -p "$service_point/ekklesia-backups"
gate_refuses "the server started on a share mounted without seal."
umount "$service_point"
systemctl start "$service_unit"
docker start "$server" >/dev/null
waited=0
until installer service //127.0.0.1/backups 'restic_reaches data' >/dev/null 2>&1; do
  ((waited++ < 30)) || fail "the server did not start again on the encrypted share."
  sleep 1
done
[[ "$(snapshots)" == 1 ]] || fail "the repository changed while the server was refused."
pass "every start of the server goes through its gate: the host's own disk and a share mounted without seal are refused, and it starts again on the encrypted share"

# Another installation naming the same computer: refused, and the repositories are as they were.
config="$(docker exec "${servers[0]}" sha256sum /srv/backups/ekklesia-backups/church-server/ekklesia/config)"
if output="$(computer=church-server installer other //127.0.0.1/backups "$steps" 2>&1)"; then
  fail "another installation took over this one's repositories."
fi
[[ "$output" == *"already holds a repository at /church-server/ekklesia that this installation's key doesn't open"* ]] ||
  fail "the other installation was refused for another reason: ${output}"
[[ ! -e "$work/etc/other/backup/repositories" ]] || fail "the other installation recorded repositories it cannot open."
[[ "$(docker exec "${servers[0]}" sha256sum /srv/backups/ekklesia-backups/church-server/ekklesia/config)" == "$config" &&
  "$(snapshots)" == 1 ]] || fail "the other installation changed this one's repository."
pass "another installation that names the same computer is refused, records nothing and leaves the repositories untouched"

# 6. The recovery keys and records, through the real server, and read without it (ADR 0102 §12, §13).
# An operator stands in: what they type is a file, and so is the terminal the records are shown on.
mkdir -p "$work/etc/service/audit-key"
openssl genpkey -algorithm ed25519 -out "$work/etc/service/audit-key/signing-key.pem" 2>/dev/null
values=()
for _ in 1 2 3 4; do values+=("$(openssl rand 25 | base32 -w 0)"); done
printf '%s\n' "${values[@]}" >"$work/values"
printf '%s\n' "" "${values[0]}" "${values[1]}" "${values[0]}" "${values[1]}" \
  "" "${values[2]}" "${values[3]}" "${values[2]}" "${values[3]}" >"$work/typed"
attended='exec {operator_input}<"$work/typed"; recovery_attended() { :; }; recovery_terminal_path="$work/terminal"
  new_recovery_value() { local n; n=$(($(cat "$work/values-used" 2>/dev/null || echo 0) + 1)); echo "$n" >"$work/values-used"; sed -n "${n}p" "$work/values" | tr -d "\n"; }'
output="$(installer service //127.0.0.1/backups "${attended}; act_backup_recovery && verify_backup_recovery && backup_recovery_status" 2>&1)" ||
  fail "the recovery keys and records were not made: ${output}"
[[ "$output" == *"R, R′ and the keys repository made"* && "$output" == *"signing key         backed up in the keys repository"* &&
  "$output" != *"does not name"* ]] || fail "status does not say the recovery keys were made: ${output}"
[[ "$(grep -c 'BACKUP RECOVERY RECORD' "$work/terminal")" == 2 ]] || fail "the two records were not shown on the terminal."
server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service_backup --filter label=com.docker.compose.service=rest-server)"
logs="$(docker logs "$server" 2>&1)"
for value in "${values[@]}" "$password"; do
  [[ "$output" != *"$value"* && "$logs" != *"$value"* ]] || fail "a recovery value reached the output or the server's log."
  ! grep -rqF --exclude=typed --exclude=values --exclude=terminal --exclude=share.credentials -- "$value" "$work/etc" "$work/values-used" ||
    fail "a recovery value was written to a file."
done
[[ "$(cut -d: -f1 "$work/etc/service/backup/service/htpasswd")" == $'church-server\nchurch-server-anchors\nchurch-server-keys' ]] ||
  fail "the keys repository's REST user was not given to the server."
docker exec "${servers[0]}" test -f /srv/backups/ekklesia-backups/church-server-keys/ekklesia/config ||
  fail "the keys repository is not on the share's server."
pass "the recovery keys are added through the real server and the signing key backed up in its own repository, with no value in the output, a file, or the server's log"

# Read with the records alone: the share mounted read-only by hand, restic with no network.
mkdir -p "$work/read-only"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
restic_image="$(sed -n 's/^[[:space:]]*image: \(restic\/restic:[^[:space:]]*@sha256:[0-9a-f]*\)$/\1/p' "$repository_root/deploy/compose.backup.yaml")"
read_directly() {
  printf '%s' "$1" | docker run --rm -i --pull missing --network none --read-only --volume "$work/read-only:/share:ro" \
    "$restic_image" --no-lock --no-cache --password-file /dev/stdin -r "/share/ekklesia-backups/$2" "${@:3}"
}
[[ "$(read_directly "${values[0]}" church-server/ekklesia snapshots --json | jq length)" == 1 ]] ||
  fail "R does not open the data repository read directly from the share."
read_directly "${values[1]}" church-server-anchors/ekklesia cat config >/dev/null ||
  fail "R′ does not open the anchors repository read directly from the share."
cmp -s <(read_directly "${values[3]}" church-server-keys/ekklesia dump latest signing-key.pem) "$work/etc/service/audit-key/signing-key.pem" ||
  fail "K does not restore the signing key from the keys repository read directly from the share."
umount -- "$work/read-only"
pass "with the share mounted read-only and no server or network, R, R′ and K open their repositories, and K restores the signing key"

# A re-run verifies everything again; discard refuses, the data repository having a backup.
installer service //127.0.0.1/backups "$steps && verify_backup_recovery" >/dev/null 2>&1 ||
  fail "a re-run did not verify the recovery keys again."
output="$(installer service //127.0.0.1/backups refuse_discard_with_backups 2>&1)" && fail "discard did not refuse an instance with a backup."
[[ "$output" == *"has backups in its data repository. It is never discarded"* ]] || fail "discard refused for another reason: ${output}"
pass "a re-run verifies the recovery keys again, and discard refuses an instance with a backup"

# Removing the service and the mount leaves the repositories on the share.
for instance in other service; do
  installer "$instance" //127.0.0.1/backups 'remove_backup_service && remove_backup_mount "$(recorded_backup unit)"' >/dev/null 2>&1 ||
    fail "instance ${instance}'s backup service or mount could not be removed."
done
[[ -z "$(docker ps --all --quiet --filter label=com.docker.compose.project=ekklesia-service_backup)" ]] ||
  fail "the backup service's containers remain."
docker exec "${servers[0]}" test -f /srv/backups/ekklesia-backups/church-server/ekklesia/config ||
  fail "removing the service changed the share's repositories."
pass "removing the backup service and the mount leaves the repositories on the share"
