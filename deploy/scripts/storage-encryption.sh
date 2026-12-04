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
#   IDENTITY  sha256:<hex> over the location's storage as this host sees it: its paths, and every
#             layer down to the disks, each by an identifier the storage itself carries (a
#             filesystem's UUID, a device-mapper device's or RAID array's UUID, a partition's PARTUUID,
#             a ZFS pool's GUID, a disk's WWID or serial), never by a kernel device name. It changes
#             when the storage materially changes, not on a reboot. `unstable` when any layer under
#             the location has no such identifier, or its layers could not all be listed: a name, a
#             number or a placeholder is never hashed in an identifier's place. Whether a location is
#             encrypted and whether its identity is stable are judged apart: dm-crypt on a device with
#             no UUID is still `detected`, with an `unstable` identity.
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
#     filesystem this script does not understand. Partial evidence is never `detected`: a btrfs
#     filesystem with a device the kernel does not list, or a ZFS pool whose devices `zpool` cannot
#     list in full, is never judged by the devices that were found.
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

declare -A uuid_of=() partuuid_of=() md_uuid_of=()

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
  # Sorted, so an array with several names always gets the same one.
  while IFS= read -r link; do
    [[ -L "$link" ]] || continue
    name="$(basename -- "$link")"
    kname="$(basename -- "$(realpath -e -- "$link" 2>/dev/null || true)")"
    [[ -n "$kname" ]] || continue
    case "$name" in
    md-uuid-*) [[ -n "${md_uuid_of[$kname]:-}" ]] || md_uuid_of["$kname"]="${name#md-uuid-}" ;;
    esac
  done < <(printf '%s\n' "$(host_file /dev/disk/by-id)"/* | sort)
  return 0
}

# disk_identity <kname>: the identifier a disk reports for itself, its WWID or serial number, as the
# kernel records it; fails when it reports none. A disk's model, its /dev/disk/by-id name (which can
# be only a model and a position) and its kernel name are never taken in its place.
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
  return 1
}

# --- Judging -------------------------------------------------------------------------------------
# Every judge prints one line: RANK<TAB>DETAIL<TAB>STABLE<TAB>IDENTITY<TAB>CHAIN, no field empty.
#   RANK and DETAIL  the result, and how or why.
#   STABLE           1 when every layer in IDENTITY is named by an identifier the storage carries, 0
#                    when any is not, or some layer could not be listed. Judged apart from RANK: an
#                    encryption layer is detected whether or not it can be identified.
#   IDENTITY         the layers' identifiers, nested as label[beneath] and separated by `;`; `-`
#                    where a layer has none. Hashed for the report only when STABLE is 1.
#   CHAIN            the layers, described for a person.

judgement() { # judgement <result> <detail> <stable 1|0> <identity> <chain>
  printf '%s\t%s\t%s\t%s\t%s\n' "$(rank_of "$1")" "$2" "$3" "$4" "$5"
}
verdict() { judgement "$1" "$2" 1 "$3" "$4"; }   # verdict <result> <detail> <identity> <chain>
unidentified() { judgement "$1" "$2" 0 - "$3"; } # unidentified <result> <detail> <chain>

# wrap <label> <stable 1|0> <before> <after>: reads one judge line and prints it as seen from the
# layer above: its identity as label[identity], stable only when both it and that layer are, and its
# chain between before and after.
wrap() {
  local rank detail stable identity chain
  IFS=$'\t' read -r rank detail stable identity chain
  if [[ "$stable" == 1 && "$2" == 1 ]]; then stable=1; else stable=0; fi
  printf '%s\t%s\t%s\t%s\t%s\n' "$rank" "$detail" "$stable" "$1[$identity]" "$3$chain$4"
}

# detected_by <detail> <chain>: reads one judge line, the layers beneath an encryption layer, and
# prints the encryption layer: detected, whatever is beneath it, with their identity and stability.
detected_by() {
  local stable identity
  IFS=$'\t' read -r _ _ stable identity _
  judgement detected "$1" "$stable" "$identity" "$2"
}

# combine: reads judge lines on standard input; prints the weakest, with every identity, stable only
# when every one is, and the method when all are detected the same way.
combine() {
  local rank detail stable identity chain weakest=3 weakest_detail="" methods="" identities chains=""
  local all_stable=1
  local -a all_identities=()
  while IFS=$'\t' read -r rank detail stable identity chain; do
    [[ -n "$rank" ]] || continue
    if ((rank < weakest)); then
      weakest=$rank
      weakest_detail="$detail"
    fi
    if ((rank == 2)) && [[ " $methods " != *" $detail "* ]]; then methods="${methods:+$methods }$detail"; fi
    [[ "$stable" == 1 ]] || all_stable=0
    all_identities+=("$identity")
    chains="${chains:+$chains + }$chain"
  done
  if ((weakest == 3)); then
    unidentified cannot-be-confirmed unsupported "nothing to judge"
    return 0
  fi
  # Sorted, so the identity never depends on the order the kernel lists mounts or devices in.
  identities="$(printf '%s\n' "${all_identities[@]}" | sort -u | paste -sd ';' -)"
  if ((weakest == 2)); then
    [[ "$methods" != *" "* ]] || methods=several
    weakest_detail="$methods"
  fi
  printf '%s\t%s\t%s\t%s\t%s\n' "$weakest" "$weakest_detail" "$all_stable" "$identities" "$chains"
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

# judge_slaves <kname> <depth> <label> <stable 1|0> <what>: every device beneath a stacked device,
# seen from it: label and stable are the stacked device's own identifier and whether it has one.
judge_slaves() {
  local kname="$1" depth="$2" label="$3" own="$4" what="$5" slave lines="" any=0
  for slave in "$(host_file "/sys/block/$kname/slaves")"/*; do
    [[ -e "$slave" ]] || continue
    any=1
    lines+="$(judge_block "$(basename -- "$slave")" $((depth + 1)))"$'\n'
  done
  if ((!any)); then
    unidentified cannot-be-confirmed unsupported "$what with nothing beneath it"
    return 0
  fi
  printf '%s' "$lines" | combine | wrap "$label" "$own" "$what on (" ")"
}

# judge_block <kname> <depth>: a block device, down to every disk beneath it.
judge_block() {
  local kname="$1" depth="$2" parent name uuid kind backing transport sysfs label own identity
  if ((depth > MAX_DEPTH)) || [[ ! -e "$(host_file "/sys/class/block/$kname")" ]]; then
    unidentified cannot-be-confirmed unsupported "an unreadable or too deeply stacked device"
    return 0
  fi
  # A partition is judged by its disk, and identified by its PARTUUID; its number is no identifier.
  if [[ -e "$(host_file "/sys/class/block/$kname/partition")" ]]; then
    parent="$(basename -- "$(dirname -- "$(realpath -e -- "$(host_file "/sys/class/block/$kname")")")")"
    if [[ -n "${partuuid_of[$kname]:-}" ]]; then own=1; else own=0; fi
    judge_block "$parent" $((depth + 1)) | wrap "part:${partuuid_of[$kname]:--}" "$own" "partition of " ""
    return 0
  fi
  case "$kname" in
  dm-*)
    # Identified by its UUID, which LVM, LUKS and multipath set; a device-mapper name is only a name.
    name="$(read_first_line "$(host_file "/sys/block/$kname/dm/name")")"
    uuid="$(read_first_line "$(host_file "/sys/block/$kname/dm/uuid")")"
    if [[ -n "$uuid" ]]; then own=1; else own=0; fi
    label="dm:${uuid:--}"
    if [[ -z "$name" ]] || ! kind="$(dm_table_kind "$name")"; then
      unidentified cannot-be-confirmed unreadable "device-mapper device whose table could not be read"
      return 0
    fi
    case "$kind" in
    crypt)
      # Encrypted here, whatever is beneath; the identity still goes down to the disks, so a plain
      # mapping, whose UUID holds only its name, is identified by the storage it maps.
      judge_slaves "$kname" "$depth" "$label" "$own" "dm-crypt" | detected_by dm-crypt "dm-crypt"
      ;;
    passthrough | null-cipher)
      [[ "$kind" == passthrough ]] || label="$label:null-cipher"
      judge_slaves "$kname" "$depth" "$label" "$own" "device-mapper device"
      ;;
    *) unidentified cannot-be-confirmed unsupported "device-mapper device of a kind this check does not judge" ;;
    esac
    return 0
    ;;
  md*)
    if [[ -n "${md_uuid_of[$kname]:-}" ]]; then own=1; else own=0; fi
    judge_slaves "$kname" "$depth" "md:${md_uuid_of[$kname]:--}" "$own" "RAID array"
    return 0
    ;;
  loop*)
    backing="$(read_first_line "$(host_file "/sys/block/$kname/loop/backing_file")")"
    if [[ -z "$backing" || "$backing" == *" (deleted)" ]]; then
      unidentified cannot-be-confirmed unsupported "loop device without a backing file"
      return 0
    fi
    judge_path "$backing" $((depth + 1)) no |
      wrap "loop:$(inline "$backing"):$(read_first_line "$(host_file "/sys/block/$kname/loop/offset")")" 1 "loop file on (" ")"
    return 0
    ;;
  zram*)
    backing="$(read_first_line "$(host_file "/sys/block/$kname/backing_dev")")"
    if [[ -z "$backing" || "$backing" == none ]]; then
      verdict detected memory-only "zram" "compressed memory"
    elif parent="$(kname_of_device_path "$backing")"; then
      judge_block "$parent" $((depth + 1)) | wrap zram 1 "compressed memory written back to (" ")"
    else
      unidentified cannot-be-confirmed unreadable "compressed memory with an unreadable backing device"
    fi
    return 0
    ;;
  ram* | brd*)
    verdict detected memory-only "ram" "memory"
    return 0
    ;;
  nbd* | rbd* | drbd* | sr*)
    unidentified cannot-be-confirmed network-block-device "network or removable block device"
    return 0
    ;;
  esac
  # Any other stacked device (bcache, for example) is judged by every device beneath it. This check
  # reads no identifier of its own for it, so its identity is unstable.
  if compgen -G "$(host_file "/sys/block/$kname/slaves")/*" >/dev/null; then
    judge_slaves "$kname" "$depth" "stacked:${kname%%[0-9]*}" 0 "stacked device"
    return 0
  fi
  # A disk.
  if identity="$(disk_identity "$kname")"; then own=1; else
    identity="disk:-"
    own=0
  fi
  if [[ "$virtualization" == vm ]]; then
    judgement cannot-be-confirmed virtual-machine "$own" "$identity" "disk inside a virtual machine"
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
  local) judgement not-encrypted no-encryption-layer "$own" "$identity" "local disk with no encryption layer" ;;
  virtual) judgement cannot-be-confirmed virtual-disk "$own" "$identity" "virtual disk" ;;
  network) judgement cannot-be-confirmed network-block-device "$own" "$identity" "network-attached disk" ;;
  *) judgement cannot-be-confirmed unsupported "$own" "$identity" "disk on a bus this check does not judge" ;;
  esac
}

# zpool_devices <pool> <depth>: a judge line for every device the pool stores on, from `zpool list
# -v`; fails, printing nothing, unless the listing succeeds, begins with the pool, and names at least
# one device. A line that is neither a group (mirror-0, raidz1-0, logs, cache...) nor a device path,
# such as a missing device shown by its GUID, is judged unreadable: never skipped.
zpool_devices() {
  local pool="$1" depth="$2" listing line name kname lines="" first=1 any=0
  listing="$(zpool list -v -H -P -- "$pool" 2>/dev/null)" || return 1
  while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -n "$line" ]] || continue
    name="${line%%$'\t'*}"
    if ((first)); then
      [[ "$name" == "$pool" ]] || return 1
      first=0
      continue
    fi
    case "$name" in
    logs | cache | spares | special | dedup) continue ;;
    esac
    [[ ! "$name" =~ ^(mirror|raidz[1-3]?|draid[0-9]*(:[0-9a-z]+)*|replacing|spare)-[0-9]+$ ]] || continue
    any=1
    case "$name" in
    /dev/*)
      if kname="$(kname_of_device_path "$name")"; then
        lines+="$(judge_block "$kname" $((depth + 1)))"$'\n'
      else
        lines+="$(unidentified cannot-be-confirmed unreadable "a pool device that could not be read")"$'\n'
      fi
      ;;
    /*) lines+="$(judge_path "$name" $((depth + 1)) no | wrap "file:$(inline "$name")" 1 "pool file on (" ")")"$'\n' ;;
    *) lines+="$(unidentified cannot-be-confirmed unreadable "a pool device that could not be identified")"$'\n' ;;
    esac
  done <<<"$listing"
  ((!first && any)) || return 1
  printf '%s' "$lines"
}

# judge_zfs <dataset> <depth>: by native encryption with its key loaded, else by every pool device.
# Either way the identity is the pool's GUID and every device beneath it.
judge_zfs() {
  local dataset="$1" depth="$2" pool properties encryption keystatus guid devices
  pool="${dataset%%/*}"
  if ! command -v zfs >/dev/null 2>&1 || ! command -v zpool >/dev/null 2>&1; then
    unidentified cannot-be-confirmed unreadable "ZFS, without the zfs and zpool commands to read it"
    return 0
  fi
  properties="$(zfs get -H -o value encryption,keystatus -- "$dataset" 2>/dev/null)" || properties=""
  guid="$(zpool get -H -o value guid -- "$pool" 2>/dev/null)" || guid=""
  { IFS= read -r encryption && IFS= read -r keystatus; } <<<"$properties" || true
  if [[ -z "$guid" || -z "$encryption" ]]; then
    unidentified cannot-be-confirmed unreadable "ZFS dataset whose properties could not be read"
    return 0
  fi
  if ! devices="$(zpool_devices "$pool" "$depth")"; then
    if [[ "$encryption" != off && "$encryption" != - && "$keystatus" == available ]]; then
      judgement detected zfs-native 0 - "ZFS native encryption, on a pool whose devices could not all be listed"
    else
      unidentified cannot-be-confirmed unreadable "ZFS pool whose devices could not all be listed"
    fi
    return 0
  fi
  if [[ "$encryption" != off && "$encryption" != - && "$keystatus" == available ]]; then
    printf '%s\n' "$devices" | combine | wrap "zfs:$guid:$(inline "$dataset")" 1 "" "" |
      detected_by zfs-native "ZFS native encryption"
    return 0
  fi
  printf '%s\n' "$devices" | combine | wrap "zfs:$guid:$(inline "$dataset")" 1 "ZFS on (" ")"
}

# judge_btrfs <kname> <depth>: the btrfs filesystem a device belongs to, by every device it has. The
# kernel lists each of a mounted btrfs filesystem's devices under /sys/fs/btrfs/<uuid>/devinfo, a
# missing one included, and each it can reach under devices/. The filesystem is judged only when none
# is missing and the two lists agree: never by the devices that happen to be present.
judge_btrfs() {
  local kname="$1" depth="$2" directory fs info member expected=0 present=0 lines=""
  for directory in "$(host_file /sys/fs/btrfs)"/*/devices; do
    [[ -e "$directory/$kname" ]] || continue
    fs="$(dirname -- "$directory")"
    for info in "$fs"/devinfo/*; do
      [[ -d "$info" ]] || continue
      expected=$((expected + 1))
      if [[ "$(read_first_line "$info/missing")" != 0 ]]; then
        unidentified cannot-be-confirmed unreadable "btrfs with a device missing"
        return 0
      fi
    done
    for member in "$directory"/*; do
      [[ -e "$member" ]] || continue
      present=$((present + 1))
      lines+="$(judge_block "$(basename -- "$member")" $((depth + 1)))"$'\n'
    done
    if ((expected == 0 || present != expected)); then
      unidentified cannot-be-confirmed unreadable "btrfs whose devices could not all be listed"
      return 0
    fi
    printf '%s' "$lines" | combine | wrap "fs:btrfs:$(basename -- "$fs")" 1 "btrfs on (" ")"
    return 0
  done
  unidentified cannot-be-confirmed unreadable "btrfs whose devices could not be listed"
}

# judge_mount <index> <depth>: the filesystem itself, by its type.
judge_mount() {
  local i="$1" depth="$2" type="${m_type[$1]}" source="${m_source[$1]}" kname uuid own directory lines=""
  local major="${m_devno[$1]%%:*}" option
  case "$type" in
  tmpfs | ramfs | devtmpfs)
    verdict detected memory-only "memory" "memory ($type)"
    return 0
    ;;
  nfs | nfs4 | cifs | smb3 | smbfs | 9p | virtiofs | ceph | glusterfs | afs | lustre | gpfs | ncpfs | \
    davfs | fuse.sshfs | fuse.glusterfs | fuse.s3fs | fuse.rclone | fuse.davfs)
    unidentified cannot-be-confirmed network-filesystem "network filesystem ($type)"
    return 0
    ;;
  zfs)
    judge_zfs "$source" "$depth"
    return 0
    ;;
  btrfs)
    if ! kname="$(kname_of_device_path "$source")"; then
      unidentified cannot-be-confirmed unreadable "btrfs whose device could not be read"
      return 0
    fi
    judge_btrfs "$kname" "$depth"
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
      unidentified cannot-be-confirmed unreadable "overlay whose directories could not be read"
      return 0
    fi
    for directory in "${directories[@]}"; do
      lines+="$(judge_path "$directory" $((depth + 1)) no)"$'\n'
    done
    printf '%s' "$lines" | combine | wrap overlay 1 "overlay on (" ")"
    return 0
    ;;
  esac
  if [[ "$major" != 0 && -e "$(host_file "/sys/dev/block/${m_devno[$i]}")" ]]; then
    kname="$(basename -- "$(realpath -e -- "$(host_file "/sys/dev/block/${m_devno[$i]}")")")"
    uuid="${uuid_of[$kname]:-}"
    if [[ -n "$uuid" ]]; then own=1; else own=0; fi
    judge_block "$kname" $((depth + 1)) | wrap "fs:$type:${uuid:--}" "$own" "$type on " ""
    return 0
  fi
  unidentified cannot-be-confirmed unsupported "filesystem of a kind this check does not judge ($type)"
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
    unidentified cannot-be-confirmed unsupported "storage stacked too deeply"
    return 0
  fi
  if ! resolved="$(canonical "$path")"; then
    unidentified cannot-be-confirmed missing "a path that does not exist"
    return 0
  fi
  if ! index="$(mount_of "$resolved")"; then
    unidentified cannot-be-confirmed unreadable "a path on no mount this host lists"
    return 0
  fi
  lines+="$(judge_mount "$index" "$depth" | wrap "at:$(inline "${m_point[$index]}")" 1 "" "")"$'\n'
  if [[ "$beneath" == yes ]]; then
    while IFS= read -r child; do
      [[ -n "$child" ]] || continue
      pseudo_filesystem "${m_type[$child]}" && continue
      lines+="$(judge_mount "$child" "$depth" |
        wrap "at:$(inline "${m_point[$child]}")" 1 "" ", mounted at $(inline "${m_point[$child]}")")"$'\n'
    done < <(mounts_beneath "$resolved")
  fi
  printf '%s' "$lines" | combine
}

judge_swap() {
  local line fields filename type lines="" kname any=0
  if [[ ! -r "$(host_file /proc/swaps)" ]]; then
    unidentified cannot-be-confirmed unreadable "swap could not be listed"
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
      lines+="$(unidentified cannot-be-confirmed unsupported "swap file that was deleted")"$'\n'
    elif [[ "$type" == partition ]]; then
      if kname="$(kname_of_device_path "$filename")"; then
        lines+="$(judge_block "$kname" 1 | wrap swap-device 1 "swap on " "")"$'\n'
      else
        lines+="$(unidentified cannot-be-confirmed unreadable "swap device that could not be read")"$'\n'
      fi
    else
      lines+="$(judge_path "$filename" 1 no | wrap "swap-file:$(inline "$filename")" 1 "swap file on " "")"$'\n'
    fi
  done <"$(host_file /proc/swaps)"
  if ((!any)); then
    verdict detected swap-off "swap:none" "no swap"
    return 0
  fi
  printf '%s' "$lines" | combine
}

# --- Report --------------------------------------------------------------------------------------

# identity_digest <stable 1|0> <identity>: the digest of a stable identity, and `unstable` for any
# other, whatever its text says.
identity_digest() {
  if [[ "$1" == 1 ]]; then
    printf 'sha256:%s' "$(printf '%s' "$2" | sha256sum | awk '{ print $1 }')"
  else
    printf 'unstable'
  fi
}

report_location() { # report_location <id> <judge line>
  local id="$1" rank detail stable identity chain
  IFS=$'\t' read -r rank detail stable identity chain <<<"$2"
  printf 'evidence\t%s\t%s\n' "$id" "$(clean "$chain")"
  printf 'location\t%s\t%s\t%s\t%s\n' "$id" "$(result_of_rank "$rank")" "$detail" "$(identity_digest "$stable" "$identity")"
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
    report_location "$id" "$(unidentified cannot-be-confirmed inside-container "run inside a container, which cannot see the host's storage")"
    continue
  fi
  if [[ "$mounts_readable" == no && "$id" != swap ]]; then
    report_location "$id" "$(unidentified cannot-be-confirmed unreadable "the host's mounts could not be read")"
    continue
  fi
  if [[ "$id" == swap ]]; then
    report_location swap "$(judge_swap)"
    continue
  fi
  lines=""
  for index in "${!location_ids[@]}"; do
    [[ "${location_ids[$index]}" == "$id" ]] || continue
    lines+="$(judge_path "${location_paths[$index]}" 0 yes |
      wrap "path:$(inline "${location_paths[$index]}")" 1 "$(inline "${location_paths[$index]}"): " "")"$'\n'
  done
  report_location "$id" "$(printf '%s' "$lines" | combine)"
done

printf 'summary\t%s\n' "$(result_of_rank "$weakest")"
