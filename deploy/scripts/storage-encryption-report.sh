#!/usr/bin/env bash
#
# Builds the installation report's storage-encryption section (ADR 0102 §3 and §16, slice S10c; ADR
# 0103 §3) from the installer's last inspection of the host and the independent verifications its
# operator recorded. The installer runs it; it reads two files, writes nothing, and asks nothing of
# the host. Doctor reads the report it prints (core/src/diagnostics/installation-report.ts).
#
#   bash scripts/storage-encryption-report.sh [--backup-share] INSPECTION [VERIFICATIONS]
#
# --backup-share says the installation has a backup share configured (slice S6a). The share is never
# inspected from this host: it is reported as not local, and never counted. Without it, there is none.
#
# INSPECTION is what the installer kept of its last inspection. Its header, in this order:
#
#   inspected     <timestamp>                 when the inspection began
#   installation  <installation id>           the installation it was made for
#   host          sha256:<hex> | unstable     the host it was made on (from /etc/machine-id)
#   excluded      LOCATION  DETAIL            none or more: a location the installer did not inspect,
#                                             and why: unsupported (Docker's daemon or its volumes are
#                                             not proven to be this host's storage) or
#                                             detection-failed (it could not find out)
#
# then deploy/scripts/storage-encryption.sh's output exactly as printed when it exited 0, or nothing
# more when it did not run or failed. A check output with any line out of place counts as failed: every
# location it should have judged is then not judged. A header out of place makes the whole file
# unusable (exit status 65).
#
# VERIFICATIONS, when it exists, holds the operator's recorded independent verifications
# (`ekklesia-install confirm storage-encryption`), one per line, tab-separated:
#
#   LOCATION  STATE  INSTALLATION  HOST  IDENTITY  CONFIRMED-AT  BY  HOW
#
# STATE is `recorded`, or `void-<reason>` once it has been voided, which is permanent: a void
# verification is never applied again, whatever a later inspection finds. Only the operator replaces or
# revokes it. A recorded verification applies only when the latest inspection was made for the same
# installation, on the same host, judged its location, could not confirm it (or saw a local disk with
# no encryption layer, such as a self-encrypting drive), and found the same stable identity. It is
# voided when an inspection finds another installation (void-installation), another host (void-host),
# or, at a location it judged, other storage, or storage it cannot identify (void-storage): identifiers
# are carried by the storage itself, so the attested storage always yields the same identity. The
# installer voids every one itself after a restore or a recovery (void-restore, void-recovery). An
# inspection that could not judge the location, or could not identify the host, voids nothing, and
# applies nothing.
#
# Output, one record per line, its fields separated by tabs:
#
#   location      ID  RESULT  DETAIL  IDENTITY          one per location, in the report's order
#   confirmation  ID  STATE  CONFIRMED-AT  BY  HOW      one per recorded verification
#   verification  <a VERIFICATIONS line>                every line of VERIFICATIONS as it must now
#                                                       be kept: the voids this inspection found
#                                                       applied, everything else as it was
#   summary       RESULT                                the weakest local result
#   report        JSON                                  the whole installation report, one line
#   record        JSON                                  the installation record's section: the
#                                                       report's, and every verification's state
#
#   RESULT    detected | independently-verified | not-encrypted | cannot-be-confirmed; the summary
#             is confirmed | not-encrypted | cannot-be-confirmed.
#   IDENTITY  the inspection's identity for the location: sha256:<hex>, `unstable` when it was judged
#             but has no stable identity, or `-` when it was not judged. What a verification recorded
#             now would be bound to. Never in the report.
#   STATE     applies, or why not: not-needed (encryption is detected there), inspection-failed (the
#             location or the host was not judged, or the verification is later than the inspection),
#             a void-<reason> (never applied again), or invalid (a line this script does not accept,
#             two for one location among them; its ID and words are `-`, never shown).
#
# Exit status 0 means every line above was printed; 64 is a usage error, and 65 an INSPECTION whose
# header is not valid.

set -Eeuo pipefail
export LC_ALL=C

readonly REPORT_FORMAT=ekklesia-installation-report
readonly REPORT_VERSION=1
# In the report's order. backup-share is never inspected from this host.
readonly LOCATIONS=(docker configuration data audit-key swap backup-share)
readonly INSPECTED=(docker configuration data audit-key swap)
readonly VOID_STATES=(void-storage void-host void-installation void-restore void-recovery)
readonly BY_MAX=120
readonly HOW_MAX=500

usage() {
  echo "Usage: storage-encryption-report.sh [--backup-share] INSPECTION [VERIFICATIONS]" >&2
  exit 64
}
backup_share=not-configured
if [[ "${1-}" == --backup-share ]]; then
  backup_share=not-local
  shift
fi
(($# == 1 || $# == 2)) || usage
inspection_file="$1"
verifications_file="${2:-}"

unusable() {
  echo "storage-encryption-report: $1" >&2
  exit 65
}

# A real UTC instant to the second, as `date -u +%Y-%m-%dT%H:%M:%SZ` writes it.
valid_timestamp() {
  [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || return 1
  [[ "$(date -u -d "${1%Z} UTC" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)" == "$1" ]]
}
valid_installation() { [[ "$1" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; }
valid_digest() { [[ "$1" =~ ^sha256:[0-9a-f]{64}$ ]]; }

# An operator's own words: one line of printable ASCII, trimmed, within a length.
valid_text() {
  local text="$1" maximum="$2"
  ((${#text} >= 1 && ${#text} <= maximum)) || return 1
  [[ "$text" =~ ^[\ -~]+$ && "$text" != " "* && "$text" != *" " ]]
}

json_text() { # json_text <printable ASCII>: as a JSON string
  local text="${1//\\/\\\\}"
  printf '"%s"' "${text//\"/\\\"}"
}

is_one_of() { # is_one_of <value> <word>...
  local value="$1" word
  shift
  for word in "$@"; do [[ "$value" != "$word" ]] || return 0; done
  return 1
}

# What storage-encryption.sh reports, by result.
detected_details=(dm-crypt zfs-native memory-only swap-off several)
not_encrypted_details=(no-encryption-layer)
# Judged, and not confirmable from the host: what an independent verification may stand over.
unconfirmed_details=(virtual-machine virtual-disk network-filesystem network-block-device unsupported)
# Not judged at all: nothing stands over these, and nothing is voided by them.
failed_details=(unreadable missing inside-container)

# --- The inspection's header ---------------------------------------------------------------------

[[ -r "$inspection_file" ]] || unusable "the inspection cannot be read."
mapfile -t inspection_lines <"$inspection_file"
header() { # header <index> <name>: the value of that header line
  local line="${inspection_lines[$1]:-}"
  [[ "$line" == "$2 "* ]] || return 1
  printf '%s' "${line#"$2 "}"
}
inspected="$(header 0 inspected)" && valid_timestamp "$inspected" ||
  unusable "the inspection has no valid 'inspected' line."
inspected_installation="$(header 1 installation)" && valid_installation "$inspected_installation" ||
  unusable "the inspection has no valid 'installation' line."
inspected_host="$(header 2 host)" && { valid_digest "$inspected_host" || [[ "$inspected_host" == unstable ]]; } ||
  unusable "the inspection has no valid 'host' line."

declare -A result_of=() detail_of=() identity_of=() judged_of=() excluded_of=()
first_check_line=3
while [[ "${inspection_lines[$first_check_line]:-}" == excluded$'\t'* ]]; do
  IFS=$'\t' read -r -a fields <<<"${inspection_lines[$first_check_line]}"
  ((${#fields[@]} == 3)) && is_one_of "${fields[1]}" "${INSPECTED[@]}" &&
    is_one_of "${fields[2]}" unsupported detection-failed && [[ -z "${excluded_of[${fields[1]}]:-}" ]] ||
    unusable "the inspection has an 'excluded' line out of place."
  excluded_of["${fields[1]}"]="${fields[2]}"
  first_check_line=$((first_check_line + 1))
done

# --- storage-encryption.sh's output --------------------------------------------------------------

container=no
read_check() {
  local index line fields count=0 seen_format=0 seen_host=0 seen_summary=0 id result detail identity
  ((${#inspection_lines[@]} > first_check_line)) || return 1
  for ((index = first_check_line; index < ${#inspection_lines[@]}; index++)); do
    line="${inspection_lines[$index]}"
    count=$((count + 1))
    # Tab-separated, no field empty: tabs side by side would otherwise read as one.
    [[ -n "$line" && "$line" != *$'\t\t'* && "$line" != $'\t'* && "$line" != *$'\t' ]] || return 1
    IFS=$'\t' read -r -a fields <<<"$line"
    case "${fields[0]:-}" in
    format)
      ((count == 1)) && [[ "$line" == $'format\tekklesia-storage-encryption\t1' ]] || return 1
      seen_format=1
      ;;
    host)
      ((count == 2)) && [[ "$line" =~ ^host$'\t'virtualization=(vm|none)$'\t'container=(yes|no)$ ]] || return 1
      container="${BASH_REMATCH[2]}"
      seen_host=1
      ;;
    evidence)
      ((seen_host && !seen_summary && ${#fields[@]} == 3)) || return 1
      ;;
    location)
      ((seen_host && !seen_summary && ${#fields[@]} == 5)) || return 1
      id="${fields[1]}" result="${fields[2]}" detail="${fields[3]}" identity="${fields[4]}"
      is_one_of "$id" "${INSPECTED[@]}" && [[ -z "${result_of[$id]:-}" ]] || return 1
      case "$result" in
      detected) is_one_of "$detail" "${detected_details[@]}" || return 1 ;;
      not-encrypted) is_one_of "$detail" "${not_encrypted_details[@]}" || return 1 ;;
      cannot-be-confirmed) is_one_of "$detail" "${unconfirmed_details[@]}" "${failed_details[@]}" || return 1 ;;
      *) return 1 ;;
      esac
      [[ "$detail" != swap-off || "$id" == swap ]] || return 1
      [[ "$identity" == unstable ]] || valid_digest "$identity" || return 1
      result_of["$id"]="$result"
      detail_of["$id"]="$detail"
      identity_of["$id"]="$identity"
      judged_of["$id"]=1
      if is_one_of "$detail" "${failed_details[@]}"; then
        identity_of["$id"]=-
        judged_of["$id"]=0
      fi
      ;;
    summary)
      ((seen_host && !seen_summary && ${#fields[@]} == 2)) || return 1
      is_one_of "${fields[1]}" detected not-encrypted cannot-be-confirmed || return 1
      seen_summary=1
      ;;
    *) return 1 ;;
    esac
  done
  ((seen_format && seen_host && seen_summary))
}
if ! read_check; then
  result_of=()
  detail_of=()
  identity_of=()
  judged_of=()
  container=no
fi

for id in "${INSPECTED[@]}"; do
  if [[ -n "${excluded_of[$id]:-}" ]]; then
    # Not inspected, whatever the check said of it; from inside a container, nothing is.
    result_of["$id"]=cannot-be-confirmed
    detail_of["$id"]="${excluded_of[$id]}"
    [[ "$container" == no ]] || detail_of["$id"]=inside-container
    identity_of["$id"]=-
    judged_of["$id"]=0
  elif [[ -z "${result_of[$id]:-}" ]]; then
    # A location the check did not report, or every location of a check that failed.
    result_of["$id"]=cannot-be-confirmed
    detail_of["$id"]=detection-failed
    identity_of["$id"]=-
    judged_of["$id"]=0
  fi
done
# The backup share holds only encrypted backups, and is never inspected from here (ADR 0102 S6).
result_of[backup-share]=cannot-be-confirmed
detail_of[backup-share]="$backup_share"
identity_of[backup-share]=-

# --- The operator's verifications ----------------------------------------------------------------

declare -A confirmed_by=() confirmed_how=() confirmed_at=() lines_for=()
confirmation_lines=()
verification_lines=()
verifications_json=()
recorded_lines=()
if [[ -n "$verifications_file" && -e "$verifications_file" ]]; then
  [[ -r "$verifications_file" ]] || unusable "the recorded verifications cannot be read."
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" ]] || recorded_lines+=("$line")
  done <"$verifications_file"
fi
# Counted first: two verifications for one location, and neither stands.
for line in "${recorded_lines[@]}"; do
  id="${line%%$'\t'*}"
  [[ -z "$id" ]] || lines_for["$id"]=$((${lines_for[$id]:-0} + 1))
done
for line in "${recorded_lines[@]}"; do
  IFS=$'\t' read -r -a fields <<<"$line"
  id="${fields[0]:-}"
  if [[ "$line" == *$'\t\t'* || "$line" == *$'\t' ]] || ((${#fields[@]} != 8)) ||
    ! is_one_of "$id" "${INSPECTED[@]}" || ((${lines_for[$id]} != 1)) ||
    ! is_one_of "${fields[1]}" recorded "${VOID_STATES[@]}" || ! valid_installation "${fields[2]}" ||
    ! valid_digest "${fields[3]}" || ! valid_digest "${fields[4]}" || ! valid_timestamp "${fields[5]}" ||
    ! valid_text "${fields[6]}" "$BY_MAX" || ! valid_text "${fields[7]}" "$HOW_MAX"; then
    # Nothing of it is shown, and nothing of it is applied; it is kept as it is.
    confirmation_lines+=("$(printf 'confirmation\t-\tinvalid\t-\t-\t-')")
    verification_lines+=("$line")
    verifications_json+=('{"location":null,"state":"invalid"}')
    continue
  fi
  state="${fields[1]}" installation="${fields[2]}" host="${fields[3]}" identity="${fields[4]}"
  at="${fields[5]}" by="${fields[6]}" how="${fields[7]}"
  if [[ "$state" != recorded ]]; then
    : # void for good
  elif [[ "$installation" != "$inspected_installation" ]]; then
    state=void-installation
  elif [[ "$inspected_host" == unstable ]]; then
    state=inspection-failed
  elif [[ "$host" != "$inspected_host" ]]; then
    state=void-host
  elif ((!${judged_of[$id]:-0})); then
    state=inspection-failed
  elif [[ "${identity_of[$id]}" != "$identity" ]]; then
    state=void-storage
  elif [[ "${result_of[$id]}" == detected ]]; then
    state=not-needed
  elif [[ "$at" > "$inspected" ]]; then
    # Recorded after this inspection, so never checked against the storage as it now is.
    state=inspection-failed
  else
    state=applies
    confirmed_by["$id"]="$by"
    confirmed_how["$id"]="$how"
    confirmed_at["$id"]="$at"
    result_of["$id"]=independently-verified
  fi
  kept="${fields[1]}"
  [[ "$state" != void-* ]] || kept="$state"
  verification_lines+=("$(printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s' "$id" "$kept" "$installation" "$host" "$identity" "$at" "$by" "$how")")
  confirmation_lines+=("$(printf 'confirmation\t%s\t%s\t%s\t%s\t%s' "$id" "$state" "$at" "$by" "$how")")
  verifications_json+=("{\"location\":\"${id}\",\"state\":\"${state}\",\"confirmedAt\":\"${at}\",\"by\":$(json_text "$by"),\"how\":$(json_text "$how")}")
done

# --- Output --------------------------------------------------------------------------------------

summary=confirmed
for id in "${INSPECTED[@]}"; do
  case "${result_of[$id]}" in
  not-encrypted) summary=not-encrypted ;;
  cannot-be-confirmed) [[ "$summary" == not-encrypted ]] || summary=cannot-be-confirmed ;;
  esac
done

section="{\"detectedAt\":\"${inspected}\",\"locations\":["
first=1
for id in "${LOCATIONS[@]}"; do
  printf 'location\t%s\t%s\t%s\t%s\n' "$id" "${result_of[$id]}" "${detail_of[$id]}" "${identity_of[$id]}"
  ((first)) || section+=","
  first=0
  section+="{\"id\":\"${id}\",\"result\":\"${result_of[$id]}\",\"detail\":\"${detail_of[$id]}\""
  if [[ "${result_of[$id]}" == independently-verified ]]; then
    section+=",\"confirmation\":{\"by\":$(json_text "${confirmed_by[$id]}"),\"how\":$(json_text "${confirmed_how[$id]}"),\"confirmedAt\":\"${confirmed_at[$id]}\"}"
  fi
  section+="}"
done
section+="],\"summary\":\"${summary}\""
((${#confirmation_lines[@]} == 0)) || printf '%s\n' "${confirmation_lines[@]}"
((${#verification_lines[@]} == 0)) || printf 'verification\t%s\n' "${verification_lines[@]}"
printf 'summary\t%s\n' "$summary"
printf 'report\t{"format":"%s","version":%s,"storageEncryption":%s}}\n' "$REPORT_FORMAT" "$REPORT_VERSION" "$section"
verifications="$(
  IFS=,
  printf '%s' "${verifications_json[*]}"
)"
printf 'record\t%s,"verifications":[%s]}\n' "$section" "$verifications"
