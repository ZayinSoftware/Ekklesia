#!/usr/bin/env bash
#
# Builds the installation report's storage-encryption section (ADR 0102 §3 and §16, slice S10c; ADR
# 0103 §3) from the installer's last inspection of the host and the independent verifications its
# operator recorded. The installer runs it; it reads two files, writes nothing, and asks nothing of
# the host. Doctor reads the report it prints (core/src/diagnostics/installation-report.ts).
#
#   bash scripts/storage-encryption-report.sh INSPECTION [CONFIRMATIONS]
#
# INSPECTION is what the installer kept of its inspection: a first line `inspected <timestamp>`, then
# deploy/scripts/storage-encryption.sh's output exactly as printed when it exited 0, or nothing more
# when it did not. Any line out of place makes the whole inspection count as failed.
#
# CONFIRMATIONS, when it exists, holds the operator's recorded independent verifications
# (`ekklesia-install confirm storage-encryption`), one per line, tab-separated:
#
#   LOCATION  IDENTITY  CONFIRMED-AT  BY  HOW
#
# A verification stands only over the storage it was recorded against: it applies when the latest
# inspection judged its location, could not confirm it (or saw a disk with no layer, such as a
# self-encrypting drive), and found the same stable identity. A failed inspection, an unstable
# identity, or any other identity (the storage changed materially) leaves the location as the
# inspection found it; the verification is reported, and never applied.
#
# Output, one record per line, its fields separated by tabs:
#
#   location      ID  RESULT  DETAIL  IDENTITY                one per location, in the report's order
#   confirmation  ID  STATE  CONFIRMED-AT  BY  HOW            one per recorded verification
#   summary       RESULT                                      the weakest local result
#   report        JSON                                        the whole installation report, one line
#   record        JSON                                        the installation record's section: the
#                                                             report's, and every verification's state
#
#   RESULT    detected | independently-verified | not-encrypted | cannot-be-confirmed; the summary
#             is confirmed | not-encrypted | cannot-be-confirmed.
#   IDENTITY  the inspection's identity for the location (sha256:<hex>), or `unstable`: what a
#             verification recorded now would be bound to. Never in the report.
#   STATE   applies, or why not: changed (another stable identity: the storage changed materially),
#           unstable (no stable identity to bind to), inspection-failed (the location was not judged,
#           or the verification is later than the inspection), not-needed (encryption is detected
#           there), or invalid (a line this script does not accept, two for one location among them;
#           its ID and words are `-`, never shown).
#
# Exit status 0 means every line above was printed; 64 is a usage error, and 65 an INSPECTION with no
# valid `inspected` line.

set -Eeuo pipefail
export LC_ALL=C

readonly REPORT_FORMAT=ekklesia-installation-report
readonly REPORT_VERSION=1
# In the report's order. backup-share is never inspected from this host.
readonly LOCATIONS=(docker configuration data audit-key swap backup-share)
readonly INSPECTED=(docker configuration data audit-key swap)
readonly BY_MAX=120
readonly HOW_MAX=500

usage() {
  echo "Usage: storage-encryption-report.sh INSPECTION [CONFIRMATIONS]" >&2
  exit 64
}
(($# == 1 || $# == 2)) || usage
inspection_file="$1"
confirmations_file="${2:-}"

# A real UTC instant to the second, as `date -u +%Y-%m-%dT%H:%M:%SZ` writes it.
valid_timestamp() {
  [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || return 1
  [[ "$(date -u -d "${1%Z} UTC" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)" == "$1" ]]
}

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
# Not judged at all: nothing stands over these.
failed_details=(unreadable missing inside-container)

# --- The inspection ------------------------------------------------------------------------------

[[ -r "$inspection_file" ]] || {
  echo "storage-encryption-report: the inspection cannot be read." >&2
  exit 65
}
inspected=""
{ IFS= read -r line || true; } <"$inspection_file"
if [[ "${line:-}" == "inspected "* ]]; then inspected="${line#inspected }"; fi
valid_timestamp "$inspected" || {
  echo "storage-encryption-report: the inspection has no valid 'inspected' line." >&2
  exit 65
}

declare -A result_of=() detail_of=() identity_of=()
read_inspection() {
  local line fields count=0 seen_format=0 seen_host=0 seen_summary=0 id result detail identity
  while IFS= read -r line; do
    count=$((count + 1))
    ((count > 1)) || continue
    # Tab-separated, no field empty: tabs side by side would otherwise read as one.
    [[ -n "$line" && "$line" != *$'\t\t'* && "$line" != $'\t'* && "$line" != *$'\t' ]] || return 1
    IFS=$'\t' read -r -a fields <<<"$line"
    case "${fields[0]:-}" in
    format)
      ((count == 2)) && [[ "$line" == $'format\tekklesia-storage-encryption\t1' ]] || return 1
      seen_format=1
      ;;
    host)
      ((count == 3)) && [[ "$line" =~ ^host$'\t'virtualization=(vm|none)$'\t'container=(yes|no)$ ]] || return 1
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
      [[ "$identity" == unstable || "$identity" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
      result_of["$id"]="$result"
      detail_of["$id"]="$detail"
      identity_of["$id"]="$identity"
      ;;
    summary)
      ((seen_host && !seen_summary && ${#fields[@]} == 2)) || return 1
      is_one_of "${fields[1]}" detected not-encrypted cannot-be-confirmed || return 1
      seen_summary=1
      ;;
    *) return 1 ;;
    esac
  done <"$inspection_file"
  ((seen_format && seen_host && seen_summary))
}
if ! read_inspection; then
  result_of=()
  detail_of=()
  identity_of=()
fi

# A location the inspection did not report (or a failed inspection's every location) is one the host
# could not judge.
for id in "${INSPECTED[@]}"; do
  if [[ -z "${result_of[$id]:-}" ]]; then
    result_of["$id"]=cannot-be-confirmed
    detail_of["$id"]=detection-failed
    identity_of["$id"]=unstable
  fi
done
# Backups come with ADR 0102 S6; until then there is no share to report.
result_of[backup-share]=cannot-be-confirmed
detail_of[backup-share]=not-configured
identity_of[backup-share]=unstable

# --- The operator's verifications ----------------------------------------------------------------

declare -A confirmed_by=() confirmed_how=() confirmed_at=() lines_for=()
confirmation_lines=()
verifications_json=()
recorded_lines=()
if [[ -n "$confirmations_file" && -e "$confirmations_file" ]]; then
  [[ -r "$confirmations_file" ]] || {
    echo "storage-encryption-report: the recorded verifications cannot be read." >&2
    exit 65
  }
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" ]] || recorded_lines+=("$line")
  done <"$confirmations_file"
fi
# Counted first: two verifications for one location, and neither stands.
for line in "${recorded_lines[@]}"; do
  id="${line%%$'\t'*}"
  [[ -z "$id" ]] || lines_for["$id"]=$((${lines_for[$id]:-0} + 1))
done
for line in "${recorded_lines[@]}"; do
  IFS=$'\t' read -r -a fields <<<"$line"
  id="${fields[0]:-}"
  if [[ "$line" == *$'\t\t'* || "$line" == *$'\t' ]] || ((${#fields[@]} != 5)) ||
    ! is_one_of "$id" "${INSPECTED[@]}" || ((${lines_for[$id]} != 1)) ||
    [[ ! "${fields[1]}" =~ ^sha256:[0-9a-f]{64}$ ]] || ! valid_timestamp "${fields[2]}" ||
    ! valid_text "${fields[3]}" "$BY_MAX" || ! valid_text "${fields[4]}" "$HOW_MAX"; then
    # Nothing of it is shown: a line this script does not accept may hold anything.
    confirmation_lines+=("$(printf 'confirmation\t-\tinvalid\t-\t-\t-')")
    verifications_json+=('{"location":null,"state":"invalid"}')
    continue
  fi
  identity="${fields[1]}" at="${fields[2]}" by="${fields[3]}" how="${fields[4]}"
  if is_one_of "${detail_of[$id]}" "${failed_details[@]}" detection-failed; then
    state=inspection-failed
  elif [[ "${result_of[$id]}" == detected ]]; then
    state=not-needed
  elif [[ "${identity_of[$id]}" == unstable ]]; then
    state=unstable
  elif [[ "${identity_of[$id]}" != "$identity" ]]; then
    state=changed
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
printf 'summary\t%s\n' "$summary"
printf 'report\t{"format":"%s","version":%s,"storageEncryption":%s}}\n' "$REPORT_FORMAT" "$REPORT_VERSION" "$section"
verifications="$(IFS=,; printf '%s' "${verifications_json[*]}")"
printf 'record\t%s,"verifications":[%s]}\n' "$section" "$verifications"
