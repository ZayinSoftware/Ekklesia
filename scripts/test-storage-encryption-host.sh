#!/usr/bin/env bash
# Proves deploy/scripts/storage-encryption.sh (ADR 0102 §16, slice S10a) on a real kernel. CI runs it
# as root on a disposable runner (`storage-encryption`); it changes the machine's mounts and swap
# while it runs, so never run it on a host anyone uses.
#
#   sudo bash scripts/test-storage-encryption-host.sh
#
# It asserts the rules, never a particular machine: nothing here expects a runner's own disks to be
# encrypted or not. First, the check's view of this machine is compared with the kernel's, as lsblk
# and systemd-detect-virt read it. Then storage is built from loop devices with real dm-crypt, btrfs,
# bind mounts, mounts nested and mounted over, a symlink, a loop file inside an encrypted filesystem,
# memory, and swap, and each is judged. A plain layer built here sits on this machine's own disk, so
# it must be judged exactly as that disk is. A location's identity is proved on storage built on
# memory, so it never depends on the identifiers this machine's disks happen to report; and a
# device-mapper device with no UUID, and btrfs with a device missing, prove that an identity is never
# made up and a filesystem never judged by the devices that happen to be present. Last, the
# installer's own probe of Docker (ADR 0102 §16, slice S10c) is run against this runner's Docker: it
# judges Docker's storage only when a container sees this host's very directories, never a directory
# here that merely has the daemon's path, nor a volume kept with options.
#
# Needs: cryptsetup, dmsetup, losetup, blockdev, mkfs.ext4, mkfs.btrfs, mkswap, lsblk, findmnt, unshare,
# and Docker (it creates two volumes and removes them).

set -Eeuo pipefail
export LC_ALL=C

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
check="$repository_root/deploy/scripts/storage-encryption.sh"

[[ "$(id -u)" == 0 ]] || {
  echo "test-storage-encryption-host: run as root, on a disposable machine." >&2
  exit 1
}
for command in cryptsetup dmsetup losetup blockdev mkfs.ext4 mkfs.btrfs mkswap swapon swapoff lsblk findmnt unshare docker; do
  command -v "$command" >/dev/null 2>&1 || {
    echo "test-storage-encryption-host: ${command} is required." >&2
    exit 1
  }
done

work="$(mktemp -d /var/tmp/storage-encryption-host.XXXXXX)"
mounts=()
mappings=()
loops=()
swaps=()
volumes=()

cleanup() {
  local index
  set +e
  for ((index = ${#swaps[@]} - 1; index >= 0; index--)); do swapoff "${swaps[$index]}" 2>/dev/null; done
  for ((index = ${#mounts[@]} - 1; index >= 0; index--)); do umount -l "${mounts[$index]}" 2>/dev/null; done
  for ((index = ${#mappings[@]} - 1; index >= 0; index--)); do dmsetup remove --retry "${mappings[$index]}" 2>/dev/null; done
  for ((index = ${#loops[@]} - 1; index >= 0; index--)); do losetup -d "${loops[$index]}" 2>/dev/null; done
  for ((index = ${#volumes[@]} - 1; index >= 0; index--)); do docker volume rm --force "${volumes[$index]}" >/dev/null 2>&1; done
  rm -rf -- "$work"
}
trap cleanup EXIT

failures=0
pass() { echo "ok   $*"; }
fail() {
  echo "FAIL $*"
  failures=$((failures + 1))
}

# --- Building storage ----------------------------------------------------------------------------

# A fixed key, so a mapping can be closed and opened again to the same data.
head -c 64 /dev/urandom >"$work/key"
chmod 600 "$work/key"

loop=""
attach() { # attach <file>: sets $loop to a new loop device over the file
  loop="$(losetup --find --show "$1")"
  loops+=("$loop")
}
new_loop() { # new_loop <name> <MiB>: sets $loop to a loop device over a new file in $work
  truncate -s "${2}M" "$work/$1.img"
  attach "$work/$1.img"
}

open_crypt() { # open_crypt <device> <name>: plain dm-crypt with the fixed key
  cryptsetup open --type plain --cipher aes-xts-plain64 --key-size 512 --key-file "$work/key" "$1" "$2"
  mappings+=("$2")
}

mount_at() { # mount_at <source> <directory> [mount options...]
  local source="$1" directory="$2"
  shift 2
  mkdir -p -- "$directory"
  mount "$@" "$source" "$directory"
  mounts+=("$directory")
}

# --- Reading the check ---------------------------------------------------------------------------

report=""
run_check() { # run_check [--location ID PATH]...
  # udev names a new filesystem's UUID under /dev/disk/by-uuid a moment after it is made.
  if command -v udevadm >/dev/null 2>&1; then udevadm settle || true; fi
  report="$(bash "$check" "$@")" || {
    echo "the check failed (exit $?)" >&2
    exit 1
  }
}
field() { # field <id> <1-based field after `location ID`>: result 1, detail 2, identity 3
  awk -F '\t' -v id="$1" -v n="$2" '$1 == "location" && $2 == id { print $(n + 2) }' <<<"$report"
}
expect_identity() { # expect_identity <id> stable|unstable <description>
  local identity
  identity="$(field "$1" 3)"
  if [[ ("$2" == stable && "$identity" == sha256:*) || ("$2" == unstable && "$identity" == unstable) ]]; then
    pass "$3 (${identity:0:15})"
  else
    fail "$3: expected a $2 identity, got ${identity}"
  fi
}
expect_result() { # expect_result <id> <result> [detail] <description>
  local id="$1" result="$2" detail="" description
  if (($# == 4)); then
    detail="$3"
    description="$4"
  else
    description="$3"
  fi
  if [[ "$(field "$id" 1)" == "$result" && (-z "$detail" || "$(field "$id" 2)" == "$detail") ]]; then
    pass "$description ($(field "$id" 1) $(field "$id" 2))"
  else
    fail "$description: expected ${result}${detail:+ $detail}, got $(field "$id" 1) $(field "$id" 2)"
    printf '%s\n' "$report" | sed 's/^/     /'
  fi
}

# --- This machine, as the kernel describes it ----------------------------------------------------

echo "==> This machine's own storage, compared with lsblk and systemd-detect-virt"
run_check --location base "$work" --location root /
printf '%s\n' "$report" | sed 's/^/     /'

if command -v systemd-detect-virt >/dev/null 2>&1; then
  expected=none
  [[ "$(systemd-detect-virt --vm 2>/dev/null || true)" == none ]] || expected=vm
  if [[ "$expected" == none ]] || grep -q $'^host\tvirtualization=vm\t' <<<"$report"; then
    pass "virtualization agrees with systemd-detect-virt (${expected})"
  else
    fail "systemd-detect-virt reports a virtual machine; the check does not"
  fi
fi
grep -q $'^host\tvirtualization=[a-z]*\tcontainer=no$' <<<"$report" &&
  pass "not judged to be inside a container" || fail "judged to be inside a container on the runner itself"

base_result="$(field base 1)"
majmin="$(findmnt -n -o MAJ:MIN -T "$work" | tr -d '[:space:]')" # findmnt pads the column
if [[ "${majmin%%:*}" != 0 && -e "/dev/block/$majmin" ]]; then
  if lsblk -s -n -o TYPE "/dev/block/$majmin" | grep -qx crypt; then
    [[ "$base_result" == detected ]] && pass "this disk has dm-crypt beneath it, and is detected" ||
      fail "lsblk shows dm-crypt beneath this disk, but the check says ${base_result}"
  else
    [[ "$base_result" != detected ]] && pass "this disk has no dm-crypt beneath it, and is not detected" ||
      fail "lsblk shows no dm-crypt beneath this disk, but the check says detected"
    if grep -q $'^host\tvirtualization=vm\t' <<<"$report"; then
      expect_result base cannot-be-confirmed virtual-machine "a disk inside a virtual machine is never called not encrypted"
    fi
  fi
else
  echo "     (the work directory is on a filesystem lsblk cannot place; only the rules below are checked)"
fi
echo "     A plain layer built here is judged as this disk is: ${base_result}."

# --- Built storage -------------------------------------------------------------------------------

echo "==> Building storage on loop devices"
# Encrypted ext4, mounted at enc.
new_loop enc 64
open_crypt "$loop" se-enc
mkfs.ext4 -q -L se-enc /dev/mapper/se-enc
mount_at /dev/mapper/se-enc "$work/enc"
mkdir -p "$work/enc/dir" "$work/enc/dir2"

# A second encrypted ext4, and a plain one.
new_loop secret 64
open_crypt "$loop" se-secret
mkfs.ext4 -q /dev/mapper/se-secret
new_loop plain 64
mkfs.ext4 -q "$loop"
mount_at "$loop" "$work/plain"
mkdir -p "$work/plain/dir"
mount_at /dev/mapper/se-secret "$work/plain/secret"

# A plain filesystem mounted inside the encrypted one.
new_loop child 64
mkfs.ext4 -q "$loop"
mount_at "$loop" "$work/enc/child"

# dm-crypt with a null cipher: a crypt target that encrypts nothing.
new_loop null 64
dmsetup create se-null --table "0 $(blockdev --getsz "$loop") crypt cipher_null-ecb - 0 ${loop} 0"
mappings+=(se-null)
mkfs.ext4 -q /dev/mapper/se-null
mount_at /dev/mapper/se-null "$work/null"

# Bind mounts of each.
mount_at "$work/enc/dir" "$work/bind-enc" --bind
mount_at "$work/plain/dir" "$work/bind-plain" --bind

# A plain mount with a plain child, then an encrypted directory mounted over it.
new_loop over 64
mkfs.ext4 -q "$loop"
mount_at "$loop" "$work/over"
new_loop inner 64
mkfs.ext4 -q "$loop"
mount_at "$loop" "$work/over/inner"
mount_at "$work/enc/dir2" "$work/over" --bind

# A symlink into the plain filesystem.
ln -s "$work/plain/dir" "$work/link"

# A loop file inside the encrypted filesystem.
truncate -s 32M "$work/enc/inner.img"
attach "$work/enc/inner.img"
inside="$loop"
mkfs.ext4 -q "$inside"
mount_at "$inside" "$work/loop-in-enc"

# Multi-device btrfs: two encrypted devices, and one encrypted with one plain.
for name in b1 b2 b3; do
  new_loop "$name" 160
  open_crypt "$loop" "se-$name"
done
new_loop b4 160
b4="$loop"
mkfs.btrfs -q -f -d raid1 -m raid1 /dev/mapper/se-b1 /dev/mapper/se-b2 >/dev/null
mount_at /dev/mapper/se-b1 "$work/btrfs-encrypted" -o device=/dev/mapper/se-b2
mkfs.btrfs -q -f -d raid1 -m raid1 /dev/mapper/se-b3 "$b4" >/dev/null
mount_at /dev/mapper/se-b3 "$work/btrfs-mixed" -o "device=$b4"

# btrfs over two encrypted devices, one of them gone, mounted degraded: the device left is
# encrypted, but the filesystem is never judged by the devices that happen to be present.
for name in b5 b6; do
  new_loop "$name" 160
  open_crypt "$loop" "se-$name"
done
mkfs.btrfs -q -f -d raid1 -m raid1 /dev/mapper/se-b5 /dev/mapper/se-b6 >/dev/null
dmsetup remove --retry se-b6
mount_at /dev/mapper/se-b5 "$work/btrfs-degraded" -o degraded

# dm-crypt made with dmsetup alone, so its device has no UUID. The table, key included, is read from a
# file, never the command line.
new_loop nouuid 64
printf '0 %s crypt aes-xts-plain64 %s 0 %s 0\n' "$(blockdev --getsz "$loop")" \
  "$(od -An -tx1 -N64 /dev/urandom | tr -d ' \n')" "$loop" >"$work/nouuid.table"
dmsetup create se-nouuid <"$work/nouuid.table"
rm -f -- "$work/nouuid.table"
mappings+=(se-nouuid)
mkfs.ext4 -q /dev/mapper/se-nouuid
mount_at /dev/mapper/se-nouuid "$work/nouuid"

# Memory.
mount_at tmpfs "$work/memory" -t tmpfs -o size=8m

run_check \
  --location enc "$work/enc" \
  --location enc-child "$work/enc/child" \
  --location plain "$work/plain" \
  --location plain-secret "$work/plain/secret" \
  --location null "$work/null" \
  --location bind-enc "$work/bind-enc" \
  --location bind-plain "$work/bind-plain" \
  --location over "$work/over" \
  --location link "$work/link" \
  --location loop-in-enc "$work/loop-in-enc" \
  --location btrfs-encrypted "$work/btrfs-encrypted" \
  --location btrfs-mixed "$work/btrfs-mixed" \
  --location btrfs-degraded "$work/btrfs-degraded" \
  --location nouuid "$work/nouuid" \
  --location memory "$work/memory" \
  --location missing "$work/no-such-directory"

echo "==> Each judged by what it is really on"
expect_result plain-secret detected dm-crypt "an encrypted filesystem mounted inside a plain one is detected"
expect_result loop-in-enc detected dm-crypt "a loop file inside an encrypted filesystem is detected"
expect_result bind-enc detected dm-crypt "a bind mount of an encrypted directory is detected"
expect_result over detected dm-crypt "a mount over a plain one is judged by the mount on top, and the hidden child is ignored"
expect_result btrfs-encrypted detected dm-crypt "btrfs over two encrypted devices is detected"
expect_result memory detected memory-only "tmpfs is memory"
expect_result missing cannot-be-confirmed missing "a missing path is never confirmed"
expect_result btrfs-degraded cannot-be-confirmed unreadable "btrfs with a device missing is never judged by the device left"
expect_result nouuid detected dm-crypt "dm-crypt on a device with no UUID is still detected"
expect_identity nouuid unstable "dm-crypt on a device with no UUID has no stable identity"
expect_identity null unstable "a device-mapper device with no UUID has no stable identity"
expect_identity btrfs-degraded unstable "btrfs with a device missing has no stable identity"
expect_identity memory stable "tmpfs has a stable identity"
# Built on this machine's own disk, so judged as that disk is.
expect_result enc-child "$base_result" "a plain filesystem inside an encrypted one is judged by itself, not its parent"
expect_result enc "$base_result" "a location with a plain filesystem mounted beneath it takes its weakest"
expect_result plain "$base_result" "a plain filesystem takes its weakest, though an encrypted one is mounted inside it"
expect_result null "$base_result" "a null cipher is not encryption"
expect_result bind-plain "$base_result" "a bind mount of a plain directory is judged as the plain filesystem"
expect_result link "$base_result" "a symlink is judged by where it leads"
expect_result btrfs-mixed "$base_result" "btrfs with one plain device is judged by that device"
if [[ "$base_result" != detected ]]; then
  for id in enc enc-child plain null bind-plain link btrfs-mixed; do
    [[ "$(field "$id" 1)" != detected ]] || fail "${id} is detected, though plain storage lies beneath it"
  done
fi
grep -q $'^summary\t' <<<"$report" && pass "a summary is reported" || fail "no summary"

echo "==> Identity: kept across a remount under new device numbers, changed by a new filesystem"
# Built on memory, so the identity is this storage's alone, whatever this machine's disks report.
mount_at tmpfs "$work/ram" -t tmpfs -o size=96m
truncate -s 64M "$work/ram/id.img"
attach "$work/ram/id.img"
id_loop="$loop"
open_crypt "$id_loop" se-id
mkfs.ext4 -q /dev/mapper/se-id
mount_at /dev/mapper/se-id "$work/id"
mkdir -p "$work/id/dir"
run_check --location id "$work/id/dir"
expect_result id detected dm-crypt "encrypted ext4 on a loop file in memory is detected"
expect_identity id stable "encrypted ext4, identified down to the memory beneath it, has a stable identity"
first="$(field id 3)"
# Close it, and open it again on another loop device.
umount "$work/id"
dmsetup remove --retry se-id
losetup -d "$id_loop"
# The next free loop device would be the one just freed; hold it, so the file lands somewhere new.
[[ "$(losetup --find)" != "$id_loop" ]] || new_loop spare 1
attach "$work/ram/id.img"
[[ "$loop" != "$id_loop" ]] && pass "the encrypted filesystem moved from ${id_loop} to ${loop}" ||
  fail "the encrypted filesystem is still on ${id_loop}"
open_crypt "$loop" se-id
mount /dev/mapper/se-id "$work/id"
run_check --location id "$work/id/dir"
[[ "$(field id 3)" == "$first" ]] && pass "the identity survives a remount" ||
  fail "the identity changed across a remount: $(field id 3), was ${first}"
umount "$work/id"
mkfs.ext4 -q -F /dev/mapper/se-id
mount /dev/mapper/se-id "$work/id"
mkdir -p "$work/id/dir"
run_check --location id "$work/id/dir"
expect_identity id stable "the new filesystem has a stable identity"
[[ "$(field id 3)" != "$first" ]] && pass "a new filesystem changes the identity" ||
  fail "the identity did not change with a new filesystem"

echo "==> Swap"
swapoff -a
run_check
expect_result swap detected swap-off "no swap is swap-off"
new_loop swap 32
open_crypt "$loop" se-swap
mkswap /dev/mapper/se-swap >/dev/null
swapon /dev/mapper/se-swap
swaps+=(/dev/mapper/se-swap)
run_check
expect_result swap detected dm-crypt "swap on dm-crypt is detected"
dd if=/dev/zero of="$work/swapfile" bs=1M count=32 status=none
chmod 600 "$work/swapfile"
mkswap "$work/swapfile" >/dev/null
swapon "$work/swapfile"
swaps+=("$work/swapfile")
run_check
expect_result swap "$base_result" "a swap file on this disk beside encrypted swap takes the weakest"

echo "==> Docker's storage, as the installer proves it this host's"
# The installer's functions, without its final `main "$@"`, as tests/installer.test.ts loads them.
[[ "$(tail -n 1 -- "$repository_root/deploy/ekklesia-install")" == 'main "$@"' ]] || {
  echo "test-storage-encryption-host: the installer does not end with main \"\$@\"" >&2
  exit 1
}
sed '$d' -- "$repository_root/deploy/ekklesia-install" >"$work/installer.sh"
probe_project="storage-encryption-proof"
# The installation's own directories, which the daemon must see as this host has them.
mkdir -p "$work/installation/etc" "$work/installation/state"
# installation: the variables the installer's functions read, for probe_project.
installation() {
  checkout="$repository_root"
  project="$probe_project"
  instance="$probe_project"
  etc_root="$work/installation"
  etc_directory="$work/installation/etc"
  state_directory="$work/installation/state"
  operator_input=0
}
# probe: what probe_docker_storage finds for probe_project, as daemon|exclusion|paths.
probe() {
  (
    # shellcheck source=/dev/null
    source "$work/installer.sh"
    installation
    probe_docker_storage
    printf '%s|%s|%s\n' "$docker_daemon" "$docker_exclusion" "${docker_paths[*]}"
  )
}
image="$(sed -n 's/^[[:space:]]*image: \(postgres:[^[:space:]]*@sha256:[0-9a-f]*\)$/\1/p' "$repository_root/deploy/compose.yaml")"
docker pull --quiet "$image" >/dev/null
root="$(docker info --format '{{.DockerRootDir}}')"
for name in postgres-data object-storage-data; do
  docker volume create "${probe_project}_${name}" >/dev/null
  volumes+=("${probe_project}_${name}")
done
plain="this-host||${root} ${root}/volumes/${probe_project}_postgres-data/_data ${root}/volumes/${probe_project}_object-storage-data/_data"
[[ "$(probe)" == "$plain" ]] && pass "Docker's data root and both volumes, seen by a container as here, are judged" ||
  fail "Docker's storage was not judged as this host's: $(probe)"
# Docker's data root covered, here alone, by other storage with the same paths: what a coincidental
# path on another host, or in another mount namespace, looks like.
other="$(unshare --mount --propagation private bash -c '
  mount -t tmpfs tmpfs "$1" &&
    mkdir -p "$1/volumes/$2_postgres-data/_data" "$1/volumes/$2_object-storage-data/_data" &&
    source "$3" && eval "$4" && installation && probe_docker_storage &&
    printf "%s|%s|%s\n" "$docker_daemon" "$docker_exclusion" "${docker_paths[*]}"
' probe "$root" "$probe_project" "$work/installer.sh" "$(declare -p work repository_root probe_project; declare -f installation)")"
[[ "$other" == "this-host|unsupported|" ]] &&
  pass "a directory here that only has the daemon's paths is never judged as Docker's storage" ||
  fail "a directory with the daemon's paths was judged as Docker's storage: ${other}"
# The installation's configuration covered, here alone, the same way: the daemon keeps the
# installation's files elsewhere, so nothing on this host is judged.
other="$(unshare --mount --propagation private bash -c '
  mount -t tmpfs tmpfs "$1" && source "$2" && eval "$3" && installation && probe_docker_storage &&
    printf "%s|%s|%s\n" "$docker_daemon" "$docker_exclusion" "${docker_paths[*]}"
' probe "$work/installation/etc" "$work/installer.sh" "$(declare -p work repository_root probe_project; declare -f installation)")"
[[ "$other" == "elsewhere|unsupported|" ]] &&
  pass "a daemon seeing other storage at the installation's own directories leaves this host unjudged" ||
  fail "the installation's directories were judged though the daemon sees others: ${other}"
# PROXY=other's check (require_local_docker) is the same probe, with a file this run writes read back.
local_docker() {
  (
    # shellcheck source=/dev/null
    source "$work/installer.sh"
    installation
    routing_gid=4242
    require_local_docker && echo local
  ) 2>&1
}
[[ "$(local_docker)" == local ]] && pass "PROXY=other's check finds this host's daemon" ||
  fail "PROXY=other's check refused this host's daemon: $(local_docker)"
other="$(unshare --mount --propagation private bash -c '
  mount -t tmpfs tmpfs "$1" && source "$2" && eval "$3" && installation && routing_gid=4242 &&
    require_local_docker && echo local
' probe "$work/installation" "$work/installer.sh" "$(declare -p work repository_root probe_project; declare -f installation)" 2>&1)" ||
  true
# The daemon has no such directory to mount, so the container never runs.
[[ "$other" == *"PROXY=other needs the Docker daemon on this host"*"that could not be shown"* ]] &&
  pass "PROXY=other's check refuses a daemon that does not see the file this run wrote" ||
  fail "PROXY=other's check took a daemon that does not see this run's file: ${other}"
docker volume rm "${probe_project}_object-storage-data" >/dev/null
docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=1m \
  "${probe_project}_object-storage-data" >/dev/null
[[ "$(probe)" == "this-host|unsupported|" ]] && pass "a volume kept with the local driver's options is never judged" ||
  fail "a volume with options was judged: $(probe)"
docker volume rm "${probe_project}_object-storage-data" >/dev/null
[[ "$(probe)" == "this-host|detection-failed|" ]] && pass "a volume Docker cannot find leaves Docker's storage unjudged" ||
  fail "a missing volume was judged: $(probe)"

if ((failures)); then
  echo "${failures} check(s) failed."
  exit 1
fi
echo "Every check passed."
