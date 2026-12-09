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
#      by a discard's removal.
#
# Needs: Docker (it builds a small image and runs two containers, and removes them), systemd,
# mount.cifs (cifs-utils), and a kernel with the cifs file system.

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
  local unit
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
    mkdir -p "$etc_directory" "$state_directory"
    operator_input=0
    answers[BACKUP_SHARE]="$4"
    answers[BACKUP_SHARE_CREDENTIALS]="$work/share.credentials"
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
