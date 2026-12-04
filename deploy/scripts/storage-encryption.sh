#!/usr/bin/env bash
#
# Reports whether the storage under each of an installation's locations is encrypted (ADR 0102 §16,
# slice S10; ADR 0103 §3). The installer runs it on the host, where block devices are visible; an
# operator of a manual deployment can run it too. Read-only: it reads /proc and /sys, and asks
# `dmsetup`, `zfs` and `zpool` when they exist. It changes nothing, needs no network, and prints no key.
#
#   bash scripts/storage-encryption.sh [--location ID PATH]...
#
# A location may be given several paths (the same ID repeated); each is judged on its own. Swap is
# always reported, as the location `swap`. Every path is resolved through symlinks, then judged by the
# filesystem it is actually on and by every filesystem mounted anywhere beneath it: a child is never
# taken to be encrypted because its parent is. A location's result is its weakest path's.
#
# Output, one record per line, its fields separated by tabs:
#
#   format    ekklesia-storage-encryption  1
#   host      virtualization=vm|none  container=yes|no
#   evidence  ID  <what was found, for a person to read>
#   location  ID  RESULT  DETAIL  IDENTITY
#   summary   RESULT
#
#   RESULT    detected | not-encrypted | cannot-be-confirmed. The summary is the weakest location's.
#   DETAIL    for `detected`, how: dm-crypt, zfs-native, memory-only, swap-off, or several;
#             otherwise why: no-encryption-layer, virtual-machine, virtual-disk, network-filesystem,
#             network-block-device, unsupported, unreadable, missing, or inside-container.
#   IDENTITY  sha256:<hex> over the location's storage as this host sees it: its paths, the
#             filesystems' UUIDs, and every layer down to the disks, by stable identifiers, never by
#             kernel device names. It changes when the storage materially changes, not on a reboot.
#             `unstable` when some filesystem under the location has no stable identifier.
#
# The rules (deploy/README.md, "Storage encryption"):
#   - detected: every path down to every disk passes through dm-crypt with a real cipher (read from
#     the device-mapper table, so a null cipher is not encryption), or the filesystem is ZFS with
#     native encryption on and its key loaded. Memory (tmpfs, zram without a backing device) is
#     detected as memory-only; its exposure is swap's, which is reported separately. No swap at all is
#     swap-off.
#   - not-encrypted: no such layer, down to a local disk (SATA, SAS, USB, NVMe over PCIe, MMC) on a
#     host with no sign of a hypervisor.
#   - cannot-be-confirmed: everything else. A disk inside a virtual machine (the hypervisor may
#     encrypt beneath it), a network filesystem or block device, anything unreadable, and any layer or
#     filesystem this script does not understand. Partial evidence is never `detected`.
#
# Exit status 0 means the report above is complete, whatever it says; 64 is a usage error. Any other
# status means no line of it should be relied on.
#
# EKKLESIA_STORAGE_ENCRYPTION_ROOT=<directory> reads /proc, /sys, /dev and every path under that
# directory instead, and skips the host's own systemd-detect-virt. It exists only for this script's
# fixture tests (tests/storage-encryption.test.ts); never set it on a host.

set -Eeuo pipefail
export LC_ALL=C

readonly FORMAT_VERSION=1
readonly MAX_DEPTH=8
root="${EKKLESIA_STORAGE_ENCRYPTION_ROOT:-}"
root="${root%/}"

usage() {
  echo "Usage: storage-encryption.sh [--location ID PATH]..." >&2
  exit 64
}

location_ids=()
location_paths=()
while (($#)); do
  case "$1" in
  --location)
    (($# >= 3)) || usage
    [[ "$2" =~ ^[a-z][a-z0-9-]{0,31}$ && "$2" != swap ]] || {
      echo "storage-encryption: a location is named with lowercase letters, digits and hyphens, and not 'swap'." >&2
      exit 64
    }
    [[ "$3" == /* ]] || {
      echo "storage-encryption: a location's path must be absolute." >&2
      exit 64
    }
    location_ids+=("$2")
    location_paths+=("$3")
    shift 3
    ;;
  *) usage ;;
  esac
done

# --- Small helpers -------------------------------------------------------------------------------

# rank: the order of results, weakest first.
rank_of() {
  case "$1" in
  not-encrypted) echo 0 ;;
  cannot-be-confirmed) echo 1 ;;
  detected) echo 2 ;;
  esac
}
result_of_rank() {
  case "$1" in
  0) echo not-encrypted ;;
  1) echo cannot-be-confirmed ;;
  2) echo detected ;;
  esac
}

# clean <text>: one line, no tabs or control characters, for an evidence line.
clean() {
  local text="$1"
  text="${text//[$'\t\r\n']/ }"
  printf '%s' "$text" | tr -d '\000-\037\177'
}

# unescape <field>: a /proc/self/mountinfo or /proc/swaps field, whose space, tab, newline and
# backslash are written as \040, \011, \012 and \134. Every backslash there begins such an escape.
unescape() {
  local field="$1"
  printf '%b' "${field//\\/\\0}"
}

# inline <path>: a path as one field of one line, its backslash, tab, carriage return and newline
# written as \134, \011, \015 and \012, as /proc/self/mountinfo writes them.
inline() {
  local text="${1//\\/\\134}"
  text="${text//$'\t'/\\011}"
  text="${text//$'\r'/\\015}"
  printf '%s' "${text//$'\n'/\\012}"
}

# The file a host path is read from: under the fixture root in tests, itself otherwise.
host_file() { printf '%s%s' "$root" "$1"; }

read_first_line() { # read_first_line <file>: its first line, or nothing
  local line=""
  [[ -r "$1" ]] && IFS= read -r line <"$1" 2>/dev/null || true
  printf '%s' "$line"
}

# canonical <path>: the path with every symlink resolved, as the host sees it; fails if it is missing.
canonical() {
  local resolved
  resolved="$(realpath -e -- "$(host_file "$1")" 2>/dev/null)" || return 1
  if [[ -n "$root" ]]; then
    [[ "$resolved" == "$root" || "$resolved" == "$root"/* ]] || return 1
    resolved="${resolved#"$root"}"
    [[ -n "$resolved" ]] || resolved=/
  fi
  printf '%s' "$resolved"
}

# kname_of_device_path <path under /dev>: the kernel's name for that block device.
kname_of_device_path() {
  local resolved
  resolved="$(realpath -e -- "$(host_file "$1")" 2>/dev/null)" || return 1
  [[ "$resolved" == "$(host_file /dev)"/* ]] || return 1
  resolved="$(basename -- "$resolved")"
  [[ -e "$(host_file "/sys/class/block/$resolved")" ]] || return 1
  printf '%s' "$resolved"
}

# --- The host ------------------------------------------------------------------------------------

virtualization=none
container=no

detect_host() {
  local vendor product flags=""
  if [[ -e "$(host_file /.dockerenv)" || -e "$(host_file /run/.containerenv)" ]]; then
    container=yes
  fi
  if [[ -z "$root" ]] && command -v systemd-detect-virt >/dev/null 2>&1; then
    systemd-detect-virt --quiet --container 2>/dev/null && container=yes
    systemd-detect-virt --quiet --vm 2>/dev/null && virtualization=vm
  fi
  if [[ -r "$(host_file /proc/cpuinfo)" ]]; then
    flags="$(grep -m1 -E '^flags[[:space:]]*:' "$(host_file /proc/cpuinfo)" 2>/dev/null || true)"
    [[ " ${flags} " != *" hypervisor "* ]] || virtualization=vm
  fi
  [[ -z "$(read_first_line "$(host_file /sys/hypervisor/type)")" ]] || virtualization=vm
  [[ ! -e "$(host_file /proc/device-tree/hypervisor)" ]] || virtualization=vm
  vendor="$(read_first_line "$(host_file /sys/class/dmi/id/sys_vendor)")"
  product="$(read_first_line "$(host_file /sys/class/dmi/id/product_name)")"
  case "${vendor} ${product}" in
  *QEMU* | *KVM* | *VMware* | *VirtualBox* | *innotek* | *Xen* | *Parallels* | *Bochs* | *BHYVE* | \
    *"Amazon EC2"* | *"Google Compute Engine"* | *OpenStack* | *Nutanix* | *oVirt* | *RHEV* | \
    *"Microsoft Corporation Virtual Machine"*)
    virtualization=vm
    ;;
  esac
  return 0
}

# --- Mounts --------------------------------------------------------------------------------------

m_id=()
m_parent=()
m_devno=()
m_point=()
m_type=()
m_source=()
m_options=()
m_visible=()
mounts_readable=yes

load_mounts() {
  local line before after fields i j count top
  if [[ ! -r "$(host_file /proc/self/mountinfo)" ]]; then
    mounts_readable=no
    return 0
  fi
  while IFS= read -r line; do
    before="${line%% - *}"
    after="${line#* - }"
    [[ "$before" != "$line" ]] || continue
    read -r -a fields <<<"$before"
    ((${#fields[@]} >= 6)) || continue
    m_id+=("${fields[0]}")
    m_parent+=("${fields[1]}")
    m_devno+=("${fields[2]}")
    m_point+=("$(unescape "${fields[4]}")")
    read -r -a fields <<<"$after"
    m_type+=("${fields[0]:-}")
    m_source+=("$(unescape "${fields[1]:-}")")
    m_options+=("$(unescape "${fields[2]:-}")")
  done <"$(host_file /proc/self/mountinfo)"
  count="${#m_id[@]}"
  ((count > 0)) || {
    mounts_readable=no
    return 0
  }
  # A mount is on top when nothing is mounted over it: a later mount at the same point names it as
  # its parent. It is visible when it is on top and its parent is visible (or is outside this view).
  local -A by_id=()
  for ((i = 0; i < count; i++)); do by_id["${m_id[$i]}"]=$i; done
  local -a on_top=()
  for ((i = 0; i < count; i++)); do
    top=1
    for ((j = 0; j < count; j++)); do
      if ((j != i)) && [[ "${m_parent[$j]}" == "${m_id[$i]}" && "${m_point[$j]}" == "${m_point[$i]}" ]]; then
        top=0
        break
      fi
    done
    on_top[i]=$top
  done
  # What a mount is attached to: its parent, or, for a mount over another at the same point, the
  # parent of the one it covers.
  local -a attached=()
  local parent hops
  for ((i = 0; i < count; i++)); do
    parent="${by_id[${m_parent[$i]}]:-}"
    hops=0
    while [[ -n "$parent" && "${m_point[$parent]}" == "${m_point[$i]}" ]] && ((hops++ < count)); do
      parent="${by_id[${m_parent[$parent]}]:-}"
    done
    attached[i]="$parent"
  done
  local changed=1
  for ((i = 0; i < count; i++)); do m_visible[i]=0; done
  while ((changed)); do
    changed=0
    for ((i = 0; i < count; i++)); do
      ((m_visible[i] == 0 && on_top[i] == 1)) || continue
      parent="${attached[$i]}"
      if [[ -z "$parent" || "$parent" == "$i" ]] || ((m_visible[parent] == 1)); then
        m_visible[i]=1
        changed=1
      fi
    done
  done
  return 0
}

# under <path> <point>: whether path is at or beneath the mount point.
under() { [[ "$2" == / || "$1" == "$2" || "$1" == "$2"/* ]]; }

# mount_of <canonical path>: the index of the visible mount the path is on.
mount_of() {
  local path="$1" i best="" best_length=-1
  for i in "${!m_id[@]}"; do
    ((m_visible[i] == 1)) || continue
    under "$path" "${m_point[$i]}" || continue
    if ((${#m_point[$i]} > best_length)); then
      best=$i
      best_length=${#m_point[$i]}
    fi
  done
  [[ -n "$best" ]] || return 1
  printf '%s' "$best"
}

# mounts_beneath <canonical path>: the visible mounts strictly beneath it, one index per line.
mounts_beneath() {
  local path="$1" i
  for i in "${!m_id[@]}"; do
    ((m_visible[i] == 1)) || continue
    [[ "${m_point[$i]}" != "$path" ]] || continue
    if [[ "$path" == / || "${m_point[$i]}" == "$path"/* ]]; then printf '%s\n' "$i"; fi
  done
}

# --- Stable identifiers --------------------------------------------------------------------------

declare -A uuid_of=() partuuid_of=() id_of=() md_uuid_of=()

load_identifiers() {
  local link kname name
  for link in "$(host_file /dev/disk/by-uuid)"/*; do
    [[ -L "$link" ]] || continue
    kname="$(basename -- "$(realpath -e -- "$link" 2>/dev/null || true)")"
    [[ -n "$kname" && -z "${uuid_of[$kname]:-}" ]] && uuid_of["$kname"]="$(basename -- "$link")"
  done
  for link in "$(host_file /dev/disk/by-partuuid)"/*; do
    [[ -L "$link" ]] || continue
    kname="$(basename -- "$(realpath -e -- "$link" 2>/dev/null || true)")"
    [[ -n "$kname" && -z "${partuuid_of[$kname]:-}" ]] && partuuid_of["$kname"]="$(basename -- "$link")"
  done
  # Sorted, so a device with several names always gets the same one.
  while IFS= read -r link; do
    [[ -L "$link" ]] || continue
    name="$(basename -- "$link")"
    kname="$(basename -- "$(realpath -e -- "$link" 2>/dev/null || true)")"
    [[ -n "$kname" ]] || continue
    case "$name" in
    md-uuid-*) [[ -n "${md_uuid_of[$kname]:-}" ]] || md_uuid_of["$kname"]="${name#md-uuid-}" ;;
    *-part[0-9]*) ;;
    *) [[ -n "${id_of[$kname]:-}" ]] || id_of["$kname"]="$name" ;;
    esac
  done < <(printf '%s\n' "$(host_file /dev/disk/by-id)"/* | sort)
  return 0
}

# disk_identity <kname>: a disk's stable identifier, from the kernel's own record of it first.
disk_identity() {
  local kname="$1" value
  for value in "/sys/block/$kname/wwid" "/sys/block/$kname/device/wwid" "/sys/block/$kname/device/serial" "/sys/block/$kname/serial"; do
    value="$(read_first_line "$(host_file "$value")")"
    value="${value//[[:space:]]/}"
    if [[ -n "$value" ]]; then
      printf 'disk:%s' "$value"
      return 0
    fi
  done
  if [[ -n "${id_of[$kname]:-}" ]]; then
    printf 'disk:%s' "${id_of[$kname]}"
  else
    printf 'disk:unidentified'
  fi
}

# --- Judging -------------------------------------------------------------------------------------
# Every judge prints one line: RANK<TAB>DETAIL<TAB>IDENTITY<TAB>CHAIN. IDENTITY is a list of stable
# identifiers separated by `;`, or contains `unstable`; CHAIN describes the layers for a person.

verdict() { printf '%s\t%s\t%s\t%s\n' "$(rank_of "$1")" "$2" "$3" "$4"; }

# combine: reads judge lines on standard input; prints the weakest, with every identity, and the
# method when all are detected the same way.
combine() {
  local rank detail identity chain weakest=3 weakest_detail="" methods="" identities chains=""
  local -a all_identities=()
  while IFS=$'\t' read -r rank detail identity chain; do
    [[ -n "$rank" ]] || continue
    if ((rank < weakest)); then
      weakest=$rank
      weakest_detail="$detail"
    fi
    if ((rank == 2)) && [[ " $methods " != *" $detail "* ]]; then methods="${methods:+$methods }$detail"; fi
    all_identities+=("$identity")
    chains="${chains:+$chains + }$chain"
  done
  # Sorted, so the identity never depends on the order the kernel lists mounts or devices in.
  identities="$(printf '%s\n' "${all_identities[@]}" | sort -u | paste -sd ';' -)"
  if ((weakest == 3)); then
    verdict cannot-be-confirmed unsupported unstable "nothing to judge"
    return 0
  fi
  if ((weakest == 2)); then
    [[ "$methods" != *" "* ]] || methods=several
    weakest_detail="$methods"
  fi
  printf '%s\t%s\t%s\t%s\n' "$weakest" "$weakest_detail" "$identities" "$chains"
}

dm_table_kind() { # dm_table_kind <dm name>: crypt, passthrough, null-cipher, mixed or unknown
  local table line target cipher kinds=""
  command -v dmsetup >/dev/null 2>&1 || return 1
  # The table is read here and never printed: only its targets and the cipher's name are kept.
  table="$(dmsetup table -- "$1" 2>/dev/null)" || return 1
  [[ -n "$table" ]] || return 1
  while IFS= read -r line; do
    read -r _ _ target cipher _ <<<"$line"
    case "$target" in
    crypt)
      case "$cipher" in
      cipher_null* | null* | "") kinds="$kinds null-cipher" ;;
      *) kinds="$kinds crypt" ;;
      esac
      ;;
    linear | striped | mirror | raid | thin | thin-pool | cache | writecache | integrity | multipath | \
      snapshot | snapshot-origin | snapshot-merge | era | vdo | clone | delay)
      kinds="$kinds passthrough"
      ;;
    *) kinds="$kinds unknown" ;;
    esac
  done <<<"$table"
  read -r -a kinds <<<"$kinds"
  local first="${kinds[0]}" kind
  for kind in "${kinds[@]}"; do
    if [[ "$kind" != "$first" ]]; then
      echo mixed
      return 0
    fi
  done
  echo "$first"
}

# judge_slaves <kname> <depth> <label>: every device beneath a stacked device.
judge_slaves() {
  local kname="$1" depth="$2" label="$3" slave lines="" any=0 line
  for slave in "$(host_file "/sys/block/$kname/slaves")"/*; do
    [[ -e "$slave" ]] || continue
    any=1
    line="$(judge_block "$(basename -- "$slave")" $((depth + 1)))"
    lines+="$line"$'\n'
  done
  if ((!any)); then
    verdict cannot-be-confirmed unsupported unstable "$label with nothing beneath it"
    return 0
  fi
  printf '%s' "$lines" | combine | {
    IFS=$'\t' read -r rank detail identity chain
    printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "$label[$identity]" "$label on ($chain)"
  }
}

# judge_block <kname> <depth>: a block device, down to every disk beneath it.
judge_block() {
  local kname="$1" depth="$2" parent name uuid kind backing transport sysfs label identity
  if ((depth > MAX_DEPTH)) || [[ ! -e "$(host_file "/sys/class/block/$kname")" ]]; then
    verdict cannot-be-confirmed unsupported unstable "an unreadable or too deeply stacked device"
    return 0
  fi
  # A partition is judged by its disk, and identified by its own UUID.
  if [[ -e "$(host_file "/sys/class/block/$kname/partition")" ]]; then
    parent="$(basename -- "$(dirname -- "$(realpath -e -- "$(host_file "/sys/class/block/$kname")")")")"
    identity="part:${partuuid_of[$kname]:-$(read_first_line "$(host_file "/sys/class/block/$kname/partition")")}"
    judge_block "$parent" $((depth + 1)) | {
      IFS=$'\t' read -r rank detail inner chain
      printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "$identity[$inner]" "partition of $chain"
    }
    return 0
  fi
  case "$kname" in
  dm-*)
    name="$(read_first_line "$(host_file "/sys/block/$kname/dm/name")")"
    uuid="$(read_first_line "$(host_file "/sys/block/$kname/dm/uuid")")"
    label="dm:${uuid:-name:$name}"
    if [[ -z "$name" ]] || ! kind="$(dm_table_kind "$name")"; then
      verdict cannot-be-confirmed unreadable unstable "device-mapper device whose table could not be read"
      return 0
    fi
    case "$kind" in
    crypt) verdict detected dm-crypt "$label" "dm-crypt" ;;
    passthrough | null-cipher)
      [[ "$kind" == passthrough ]] || label="$label:null-cipher"
      judge_slaves "$kname" "$depth" "$label"
      ;;
    *) verdict cannot-be-confirmed unsupported unstable "device-mapper device of a kind this check does not judge" ;;
    esac
    return 0
    ;;
  md*)
    judge_slaves "$kname" "$depth" "md:${md_uuid_of[$kname]:-unidentified}"
    return 0
    ;;
  loop*)
    backing="$(read_first_line "$(host_file "/sys/block/$kname/loop/backing_file")")"
    if [[ -z "$backing" || "$backing" == *" (deleted)" ]]; then
      verdict cannot-be-confirmed unsupported unstable "loop device without a backing file"
      return 0
    fi
    judge_path "$backing" $((depth + 1)) no | {
      IFS=$'\t' read -r rank detail inner chain
      printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" \
        "loop:$(inline "$backing"):$(read_first_line "$(host_file "/sys/block/$kname/loop/offset")")[$inner]" "loop file on ($chain)"
    }
    return 0
    ;;
  zram*)
    backing="$(read_first_line "$(host_file "/sys/block/$kname/backing_dev")")"
    if [[ -z "$backing" || "$backing" == none ]]; then
      verdict detected memory-only "zram" "compressed memory"
    elif parent="$(kname_of_device_path "$backing")"; then
      judge_block "$parent" $((depth + 1)) | {
        IFS=$'\t' read -r rank detail inner chain
        printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "zram[$inner]" "compressed memory written back to ($chain)"
      }
    else
      verdict cannot-be-confirmed unreadable unstable "compressed memory with an unreadable backing device"
    fi
    return 0
    ;;
  ram* | brd*)
    verdict detected memory-only "ram" "memory"
    return 0
    ;;
  nbd* | rbd* | drbd* | sr*)
    verdict cannot-be-confirmed network-block-device unstable "network or removable block device"
    return 0
    ;;
  esac
  # Any other stacked device (bcache, for example) is judged by every device beneath it.
  if compgen -G "$(host_file "/sys/block/$kname/slaves")/*" >/dev/null; then
    judge_slaves "$kname" "$depth" "stacked:${kname%%[0-9]*}"
    return 0
  fi
  # A disk.
  identity="$(disk_identity "$kname")"
  if [[ "$virtualization" == vm ]]; then
    verdict cannot-be-confirmed virtual-machine "$identity" "disk inside a virtual machine"
    return 0
  fi
  sysfs="$(realpath -e -- "$(host_file "/sys/block/$kname")" 2>/dev/null || true)"
  sysfs="${sysfs#"$root"}"
  transport=unknown
  case "$kname" in
  nvme*)
    case "$(read_first_line "$(host_file "/sys/block/$kname/device/transport")")" in
    pcie) transport=local ;;
    tcp | rdma | fc | loop) transport=network ;;
    esac
    ;;
  xvd*) transport=virtual ;;
  mmcblk*) transport=local ;;
  esac
  if [[ "$transport" == unknown ]]; then
    case "$sysfs" in
    */virtio* | */vmbus* | */VMBUS* | */xen*) transport=virtual ;;
    */session[0-9]* | */rport-* | */nvme-fabrics/*) transport=network ;;
    */usb[0-9]* | */ata[0-9]* | */end_device-* | */mmc_host/* | */ndbus[0-9]*) transport=local ;;
    esac
  fi
  case "$transport" in
  local) verdict not-encrypted no-encryption-layer "$identity" "local disk with no encryption layer" ;;
  virtual) verdict cannot-be-confirmed virtual-disk "$identity" "virtual disk" ;;
  network) verdict cannot-be-confirmed network-block-device "$identity" "network-attached disk" ;;
  *) verdict cannot-be-confirmed unsupported "$identity" "disk on a bus this check does not judge" ;;
  esac
}

# judge_zfs <dataset> <depth>
judge_zfs() {
  local dataset="$1" depth="$2" pool properties encryption keystatus guid vdev lines="" kname any=0
  pool="${dataset%%/*}"
  if ! command -v zfs >/dev/null 2>&1 || ! command -v zpool >/dev/null 2>&1; then
    verdict cannot-be-confirmed unreadable unstable "ZFS, without the zfs and zpool commands to read it"
    return 0
  fi
  properties="$(zfs get -H -o value encryption,keystatus -- "$dataset" 2>/dev/null)" || properties=""
  guid="$(zpool get -H -o value guid -- "$pool" 2>/dev/null)" || guid=""
  { IFS= read -r encryption && IFS= read -r keystatus; } <<<"$properties" || true
  if [[ -z "$guid" || -z "$encryption" ]]; then
    verdict cannot-be-confirmed unreadable unstable "ZFS dataset whose properties could not be read"
    return 0
  fi
  if [[ "$encryption" != off && "$encryption" != - && "$keystatus" == available ]]; then
    verdict detected zfs-native "zfs:$guid:$dataset" "ZFS native encryption"
    return 0
  fi
  while IFS=$'\t' read -r vdev _; do
    vdev="${vdev#"${vdev%%[![:space:]]*}"}"
    [[ "$vdev" == /dev/* ]] || continue
    any=1
    if kname="$(kname_of_device_path "$vdev")"; then
      lines+="$(judge_block "$kname" $((depth + 1)))"$'\n'
    else
      lines+="$(verdict cannot-be-confirmed unreadable unstable "unreadable pool device")"$'\n'
    fi
  done < <(zpool list -v -H -P -- "$pool" 2>/dev/null || true)
  if ((!any)); then
    verdict cannot-be-confirmed unreadable unstable "ZFS pool whose devices could not be read"
    return 0
  fi
  printf '%s' "$lines" | combine | {
    IFS=$'\t' read -r rank detail identity chain
    printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "zfs:$guid:$dataset[$identity]" "ZFS on ($chain)"
  }
}

# judge_mount <index> <depth>: the filesystem itself, by its type.
judge_mount() {
  local i="$1" depth="$2" type="${m_type[$1]}" source="${m_source[$1]}" kname uuid directory lines=""
  local major="${m_devno[$1]%%:*}" option
  case "$type" in
  tmpfs | ramfs | devtmpfs)
    verdict detected memory-only "memory" "memory ($type)"
    return 0
    ;;
  nfs | nfs4 | cifs | smb3 | smbfs | 9p | virtiofs | ceph | glusterfs | afs | lustre | gpfs | ncpfs | \
    davfs | fuse.sshfs | fuse.glusterfs | fuse.s3fs | fuse.rclone | fuse.davfs)
    verdict cannot-be-confirmed network-filesystem unstable "network filesystem ($type)"
    return 0
    ;;
  zfs)
    judge_zfs "$source" "$depth"
    return 0
    ;;
  btrfs)
    if ! kname="$(kname_of_device_path "$source")"; then
      verdict cannot-be-confirmed unreadable unstable "btrfs whose device could not be read"
      return 0
    fi
    for directory in "$(host_file /sys/fs/btrfs)"/*/devices; do
      [[ -e "$directory/$kname" ]] || continue
      uuid="$(basename -- "$(dirname -- "$directory")")"
      local member
      for member in "$directory"/*; do
        [[ -e "$member" ]] || continue
        lines+="$(judge_block "$(basename -- "$member")" $((depth + 1)))"$'\n'
      done
      printf '%s' "$lines" | combine | {
        IFS=$'\t' read -r rank detail identity chain
        printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "fs:btrfs:$uuid[$identity]" "btrfs on ($chain)"
      }
      return 0
    done
    verdict cannot-be-confirmed unreadable unstable "btrfs whose devices could not be listed"
    return 0
    ;;
  overlay)
    # Judged by every directory it stores in: its upper, work and lower directories.
    local -a directories=()
    IFS=, read -r -a options <<<"${m_options[$i]}"
    for option in "${options[@]}"; do
      case "$option" in
      upperdir=* | workdir=*) directories+=("${option#*=}") ;;
      lowerdir=*)
        local lower
        IFS=: read -r -a lower <<<"${option#lowerdir=}"
        directories+=("${lower[@]}")
        ;;
      esac
    done
    if ((${#directories[@]} == 0)); then
      verdict cannot-be-confirmed unreadable unstable "overlay whose directories could not be read"
      return 0
    fi
    for directory in "${directories[@]}"; do
      lines+="$(judge_path "$directory" $((depth + 1)) no)"$'\n'
    done
    printf '%s' "$lines" | combine | {
      IFS=$'\t' read -r rank detail identity chain
      printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "overlay[$identity]" "overlay on ($chain)"
    }
    return 0
    ;;
  esac
  if [[ "$major" != 0 && -e "$(host_file "/sys/dev/block/${m_devno[$i]}")" ]]; then
    kname="$(basename -- "$(realpath -e -- "$(host_file "/sys/dev/block/${m_devno[$i]}")")")"
    uuid="${uuid_of[$kname]:-}"
    judge_block "$kname" $((depth + 1)) | {
      IFS=$'\t' read -r rank detail identity chain
      printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "fs:$type:${uuid:-unstable}[$identity]" "$type on $chain"
    }
    return 0
  fi
  verdict cannot-be-confirmed unsupported unstable "filesystem of a kind this check does not judge ($type)"
}

# Filesystems that hold nothing of an installation's, ignored when mounted beneath a location.
pseudo_filesystem() {
  case "$1" in
  proc | sysfs | cgroup | cgroup2 | devpts | mqueue | bpf | tracefs | debugfs | securityfs | fusectl | \
    configfs | binfmt_misc | efivarfs | hugetlbfs | autofs | nsfs | selinuxfs | rpc_pipefs | pstore)
    return 0
    ;;
  esac
  return 1
}

# judge_path <path> <depth> <with-beneath yes|no>: the filesystem a path is on, and, for a location's
# own paths, every filesystem mounted beneath it.
judge_path() {
  local path="$1" depth="$2" beneath="$3" resolved index lines="" child
  if ((depth > MAX_DEPTH)); then
    verdict cannot-be-confirmed unsupported unstable "storage stacked too deeply"
    return 0
  fi
  if ! resolved="$(canonical "$path")"; then
    verdict cannot-be-confirmed missing unstable "a path that does not exist"
    return 0
  fi
  if ! index="$(mount_of "$resolved")"; then
    verdict cannot-be-confirmed unreadable unstable "a path on no mount this host lists"
    return 0
  fi
  lines+="$(judge_mount "$index" "$depth" | {
    IFS=$'\t' read -r rank detail identity chain
    printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "at:$(inline "${m_point[$index]}")[$identity]" "$chain"
  })"$'\n'
  if [[ "$beneath" == yes ]]; then
    while IFS= read -r child; do
      [[ -n "$child" ]] || continue
      pseudo_filesystem "${m_type[$child]}" && continue
      lines+="$(judge_mount "$child" "$depth" | {
        IFS=$'\t' read -r rank detail identity chain
        printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "at:$(inline "${m_point[$child]}")[$identity]" "$chain, mounted at $(inline "${m_point[$child]}")"
      })"$'\n'
    done < <(mounts_beneath "$resolved")
  fi
  printf '%s' "$lines" | combine
}

judge_swap() {
  local line fields filename type lines="" kname any=0
  if [[ ! -r "$(host_file /proc/swaps)" ]]; then
    verdict cannot-be-confirmed unreadable unstable "swap could not be listed"
    return 0
  fi
  while IFS= read -r line; do
    read -r -a fields <<<"$line"
    ((${#fields[@]} >= 2)) || continue
    [[ "${fields[0]}" != Filename ]] || continue
    any=1
    filename="$(unescape "${fields[0]}")"
    type="${fields[1]}"
    if [[ "$filename" == *" (deleted)" ]]; then
      lines+="$(verdict cannot-be-confirmed unsupported unstable "swap file that was deleted")"$'\n'
    elif [[ "$type" == partition ]]; then
      if kname="$(kname_of_device_path "$filename")"; then
        lines+="$(judge_block "$kname" 1 | {
          IFS=$'\t' read -r rank detail identity chain
          printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "swap-device[$identity]" "swap on $chain"
        })"$'\n'
      else
        lines+="$(verdict cannot-be-confirmed unreadable unstable "swap device that could not be read")"$'\n'
      fi
    else
      lines+="$(judge_path "$filename" 1 no | {
        IFS=$'\t' read -r rank detail identity chain
        printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "swap-file:$(inline "$filename")[$identity]" "swap file on $chain"
      })"$'\n'
    fi
  done <"$(host_file /proc/swaps)"
  if ((!any)); then
    verdict detected swap-off "swap:none" "no swap"
    return 0
  fi
  printf '%s' "$lines" | combine
}

# --- Report --------------------------------------------------------------------------------------

identity_digest() { # identity_digest <identity text>
  if [[ "$1" == *unstable* ]]; then
    printf 'unstable'
  else
    printf 'sha256:%s' "$(printf '%s' "$1" | sha256sum | awk '{ print $1 }')"
  fi
}

report_location() { # report_location <id> <judge line>
  local id="$1" rank detail identity chain
  IFS=$'\t' read -r rank detail identity chain <<<"$2"
  printf 'evidence\t%s\t%s\n' "$id" "$(clean "$chain")"
  printf 'location\t%s\t%s\t%s\t%s\n' "$id" "$(result_of_rank "$rank")" "$detail" "$(identity_digest "$identity")"
  ((rank >= weakest)) || weakest=$rank
}

detect_host
load_mounts
load_identifiers

weakest=2
printf 'format\tekklesia-storage-encryption\t%s\n' "$FORMAT_VERSION"
printf 'host\tvirtualization=%s\tcontainer=%s\n' "$virtualization" "$container"

declare -A seen=()
ordered_ids=()
for index in "${!location_ids[@]}"; do
  if [[ -z "${seen[${location_ids[$index]}]:-}" ]]; then
    seen["${location_ids[$index]}"]=1
    ordered_ids+=("${location_ids[$index]}")
  fi
done

for id in "${ordered_ids[@]}" swap; do
  if [[ "$container" == yes ]]; then
    report_location "$id" "$(verdict cannot-be-confirmed inside-container unstable "run inside a container, which cannot see the host's storage")"
    continue
  fi
  if [[ "$mounts_readable" == no && "$id" != swap ]]; then
    report_location "$id" "$(verdict cannot-be-confirmed unreadable unstable "the host's mounts could not be read")"
    continue
  fi
  if [[ "$id" == swap ]]; then
    report_location swap "$(judge_swap)"
    continue
  fi
  lines=""
  for index in "${!location_ids[@]}"; do
    [[ "${location_ids[$index]}" == "$id" ]] || continue
    lines+="$(judge_path "${location_paths[$index]}" 0 yes | {
      IFS=$'\t' read -r rank detail identity chain
      printf '%s\t%s\t%s\t%s\n' "$rank" "$detail" "path:$(inline "${location_paths[$index]}")[$identity]" "$(inline "${location_paths[$index]}"): $chain"
    })"$'\n'
  done
  report_location "$id" "$(printf '%s' "$lines" | combine)"
done

printf 'summary\t%s\n' "$(result_of_rank "$weakest")"
