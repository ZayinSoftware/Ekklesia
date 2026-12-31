#!/usr/bin/env bash
# Pulls the plug on a platform update, at every stage of it (ADR 0152 §7): deploy/ekklesia-install's own
# copy, compare and undo, with a real PostgreSQL, on a disk that forgets at the cut whatever it was not
# told to keep. Every time the server must end with exactly the database and the settings from before the
# update, or, once the update is decided, with the new ones and everything entered since.
#
#   sudo bash scripts/test-update-power-cuts.sh [<cuts for each run>]
#
# It runs on ext4 and on XFS: an update that is undone, and one that stays. Then once more without
# syncing anything, which must come out damaged: the test can tell.
#
# Needs root, Docker, python3, /dev/fuse and loop devices, mkfs.ext4 and mkfs.xfs. About 2 GB of disk.

set -Eeuo pipefail
export LC_ALL=C

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
driver="$repository_root/scripts/lib/update-on-a-disk.sh"
cuts_tool="$repository_root/scripts/lib/power-cuts.py"
cuts="${1:-25}"

fail() {
  echo "test-update-power-cuts: FAIL: $*" >&2
  exit 1
}
[[ "$(id -u)" == 0 ]] || fail "run as root: it mounts disks of its own."
[[ "$cuts" =~ ^[1-9][0-9]*$ ]] || fail "the number of cuts is a whole number from 1."
for command in docker python3 mkfs.ext4 mkfs.xfs blkid losetup; do
  command -v "$command" >/dev/null 2>&1 || fail "${command} is required."
done
[[ -e /dev/fuse ]] || modprobe fuse 2>/dev/null || true
[[ -e /dev/fuse ]] || fail "/dev/fuse is required."

work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-power-cuts.XXXXXX")"
short="$(basename -- "$work")"
short="${short##*.}"
names=()
finish() {
  local status=$? name mounted
  set +e
  for name in "${names[@]}"; do bash "$driver" "$work/none" clear "$name" >/dev/null 2>&1; done
  while read -r mounted; do umount --lazy "$mounted" 2>/dev/null; done \
    < <(awk -v work="$work/" 'index($2, work) == 1 { print $2 }' /proc/mounts | sort -r)
  rm -rf -- "$work"
  exit "$status"
}
trap finish EXIT

format() { # format <ext4|xfs> <image>
  truncate --size 700M "$2"
  case "$1" in
  ext4) mkfs.ext4 -q -F "$2" ;;
  xfs) mkfs.xfs -q -f "$2" ;;
  esac
}

# power_cuts <file system> <undo|keep> <cuts> [careless]: one update on a disk of its own, then the cuts.
# Leaves how many came out damaged in `damaged`.
power_cuts() {
  local system="$1" way="$2" count="$3" run name server output options
  name="$(tr '[:upper:]' '[:lower:]' <<<"$short")-${system}-${way}${4:+-careless}"
  run="$work/$name"
  names+=("$name")
  mkdir -p -- "$run/disk" "$run/served"
  # The disk and its copies are one XFS, and one that is only just being unmounted counts as mounted.
  options=loop
  [[ "$system" != xfs ]] || options+=,nouuid
  format "$system" "$run/live.img"
  mount -o "$options" "$run/live.img" "$run/disk"
  bash "$driver" "$run/disk" prepare "$name"
  bash "$driver" "$run/disk" digest "$name" >"$run/before.digest"
  # Read from a copy: PostgreSQL writes as it starts, and the disk begins as it was digested.
  bash "$driver" "$run/disk" clear "$name"
  umount "$run/disk"
  cp --sparse=always -- "$run/live.img" "$run/start.img"
  cp --sparse=always -- "$run/live.img" "$run/contents.img"
  mount -o "$options" "$run/contents.img" "$run/disk"
  bash "$driver" "$run/disk" contents "$name" >"$run/before.contents"
  bash "$driver" "$run/disk" clear "$name"
  umount "$run/disk"
  rm -f -- "$run/contents.img"

  : >"$run/writes.log"
  python3 "$cuts_tool" serve "$run/live.img" "$run/writes.log" "$run/served" </dev/null &
  server=$!
  until [[ -e "$run/served/disk.img" ]]; do
    kill -0 "$server" 2>/dev/null || fail "the disk could not be served."
    sleep 0.1
  done
  mount -o "$options" "$run/served/disk.img" "$run/disk"
  CARELESS="${4:+1}" LOG="$run/writes.log" MARKS="$run/marks" bash "$driver" "$run/disk" update "$name" "$way"
  bash "$driver" "$run/disk" clear "$name"
  umount "$run/disk"
  # The loop device lets go of the served file a moment after its file system does.
  until umount "$run/served" 2>/dev/null; do sleep 0.2; done
  wait "$server"
  rm -f -- "$run/live.img"

  output="$(CARELESS="${4:+1}" python3 "$cuts_tool" cut "$run" "$driver" "$count" 152)"
  printf '%s\n' "$output"
  damaged="$(sed -n 's/^damaged: \([0-9]*\)$/\1/p' <<<"$output")"
  [[ "$damaged" =~ ^[0-9]+$ ]] || fail "the cuts were not counted."
  rm -rf -- "$run"
}

for system in ext4 xfs; do
  for way in undo keep; do
    power_cuts "$system" "$way" "$cuts"
    ((damaged == 0)) || fail "${damaged} of the power cuts left a damaged installation (${system}, ${way})."
  done
done
power_cuts ext4 undo 12 careless
((damaged > 0)) || fail "without syncing, no power cut did any damage, so this test could not tell."
echo "ok - every power cut left exactly the installation from before the update, or the new one with everything entered since; without syncing, ${damaged} of 12 were damaged"
