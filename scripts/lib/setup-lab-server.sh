#!/usr/bin/env bash
# What a server of the guided setup's laboratory is asked about itself (scripts/lib/setup-lab-proofs.sh).
# It runs there, as root:
#
#   well      one installation runs, with every service it has, and its Doctor finds it ready
#   closed    setup is gone: its container is not there, and nothing listens where it did
#   secrets   none of the lines in /run/lab-known, which it removes, and none of the installation's own
#             passwords and keys is anywhere but where they belong. More of those places are arguments.
#
# The last line is the question's own word, and it comes only after everything was looked at. What can't
# be looked at is never taken for an answer: that ends it, with why. It says where a secret was found, and
# never which one.

set -Eeuo pipefail

# Where the tests of this script have a server's directories.
root="${LAB_ROOT:-}"
# What the installer asks of Doctor before it calls an installation installed (its DOCTOR_GATE).
gate=database.roles,database.privileges,database.owner-rights,audit.privileges,audit.worker

no() {
  printf '%s\n' "$*"
  exit 1
}

well() {
  local made here one said label files=()
  made="$(docker ps --all --format '{{.Names}} {{.State}} {{.Status}}')" || no "Docker doesn't say what runs"
  here="$(sed -nE 's/^(ekklesia-main[^ ]*)-postgres-1 running .*/\1/p' <<<"$made")"
  [[ -n "$here" && "$here" != *$'\n'* ]] || no "not one installation runs, but: ${here:-none}"
  for one in api audit object-storage postgres routing; do
    grep -qE "^${here}-${one}-1 running Up .*\(healthy\)$" <<<"$made" || no "${one} is not well"
  done
  # This one says nothing of its health.
  [[ ! -f "$root/etc/ekklesia/${here#ekklesia-}/backup/compose.env" ]] ||
    grep -qE "^${here}_backup-rest-server-1 running Up [^(]*$" <<<"$made" || no "the backup service doesn't run"
  ! grep -E "^${here}[-_]" <<<"$made" | grep -vE ' running Up ([^(]*|.*\(healthy\))$| exited Exited \(0\) ' ||
    no "something of ${here} is not well"

  # Compose wrote down what it made them from.
  label="$(docker inspect --format '{{range $name, $value := .Config.Labels}}{{println $name $value}}{{end}}' "${here}-api-1")" ||
    no "Docker doesn't say what ${here} was made from"
  label() { sed -n "s/^com\.docker\.compose\.project\.$1 //p" <<<"$label"; }
  while IFS= read -r one; do files+=(--file "$one"); done < <(label config_files | tr ',' '\n')
  said="$(docker compose --project-name "$here" --project-directory "$(label working_dir)" \
    --env-file "$(label environment_file)" "${files[@]}" run --rm --no-deps -T migrate \
    node core/dist/cli/doctor.js --require "$gate" 2>&1 </dev/null)" || no "Doctor doesn't pass it: $(tail -n 3 <<<"$said")"
  grep -q '^Required checks passed: ' <<<"$said" && grep -E '^Result: READY' <<<"$said" ||
    no "Doctor doesn't find it ready: $(tail -n 3 <<<"$said")"
  echo well
}

closed() {
  local listens made
  listens="$(ss -Hlntu)" || no "it can't be seen what listens"
  made="$(docker ps --all --format '{{.Names}}')" || no "Docker doesn't say what is there"
  # Whoever asks came in through this one, so it has to be among them.
  grep -qE ':22 ' <<<"$listens" || no "it can't be seen what listens"
  ! grep -qE ':8443 ' <<<"$listens" || no "something listens where setup did"
  ! grep -qE '^ekklesia-setup' <<<"$made" || no "a container of setup is there"
  echo closed
}

# Where passwords and keys belong. Each is root's alone, which is looked at too.
stores=(
  /etc/ekklesia/*/env         # the services' settings
  /etc/ekklesia/*/backup      # the backups' passwords, and the storage's login
  /var/lib/ekklesia/.restore  # what a restore brought back of those
  /run/ekklesia-setup         # an open setup's, in memory
  /var/lib/docker /var/lib/containerd /run/docker /run/containerd
)
# Where an installation, its installer, setup or this system itself writes, and what is mounted there from
# elsewhere is left out: a share is not this server's.
places=(/etc /home /opt/ekklesia /root /run /tmp /usr/local /var)

secrets() {
  local one name status=0 store allowed=() found="" looked=0
  work="$(mktemp -d "$root/run/lab-secrets.XXXXXXXX")"
  trap 'rm -rf -- "${work:?}"' EXIT
  umask 077
  mv -- "$root/run/lab-known" "$work/known" || no "nobody said what to look for"
  # An access key's own name is no secret: the object storage says whose it is.
  for one in "$root"/etc/ekklesia/*/env/*.env; do
    grep -v '^\(S3_ACCESS_KEY\|AWS_ACCESS_KEY_ID\)=' "$one" >"$work/settings" || no "the installation's settings can't be read"
    sed -n 's/^[A-Z_]*\(PASSWORD\|SECRET\|KEY\)[A-Z_]*=//p' "$work/settings" | tr -d '"' >>"$work/own"
  done
  for one in "$root"/etc/ekklesia/*/backup/credentials/*/key; do
    # Without backups there is none.
    [[ ! -e "$one" ]] || cat -- "$one" >>"$work/own"
  done
  awk 'length > 12 && !/^\//' "$work/own" >"$work/generated"
  [[ -s "$work/generated" ]] || no "the installation's own passwords can't be read"
  cat "$work/generated" >>"$work/known"
  # An empty line would be found in everything.
  ! grep -q '^$' "$work/known" || no "one of what to look for is empty"

  # look <what it is> <command ...>: whether what that says has one of them.
  look() {
    local what="$1" states
    shift
    set +eo pipefail
    "$@" 2>/dev/null | grep -cFf "$work/known" >"$work/count"
    states=("${PIPESTATUS[@]}")
    set -eo pipefail
    ((states[0] == 0)) || no "it can't be read: ${what}"
    ((states[1] < 2)) || no "it can't be looked through: ${what}"
    ((states[1] == 1)) || found+="${what}"$'\n'
    looked=$((looked + 1))
  }
  look "the journal" journalctl --no-pager
  look "the arguments of a program" ps -eo args
  # its_log <container>: its log, in "$work/log". Fails when the container is gone, as one that ended
  # meanwhile is, such as a backup's. While Docker removes it, it is still there and says nothing any more.
  its_log() {
    for _ in {1..60}; do
      ! docker logs "$1" >"$work/log" 2>&1 || return 0
      docker inspect "$1" >/dev/null 2>&1 || return 1
      sleep 1
    done
    no "it can't be read: the log of ${name#* }"
  }
  docker ps --all --quiet >"$work/containers" || no "Docker doesn't say what is there"
  while IFS= read -r one; do
    # Some keep none.
    name="$(docker inspect --format '{{.HostConfig.LogConfig.Type}} {{.Name}}' "$one" 2>/dev/null)" || continue
    [[ "$name" != "none "* ]] || continue
    ! its_log "$one" || look "the log of ${name#* }" cat "$work/log"
  done <"$work/containers"

  for store in "${stores[@]}" "$@"; do
    # Unquoted, for its pattern.
    for one in "$root"$store; do
      [[ -e "$one" ]] || continue
      [[ -z "$(find "$one" -maxdepth 0 \( ! -user "$(id -un)" -o -perm /066 \))" ]] || no "others than root can read ${one}"
      allowed+=(-path "$one" -prune -o)
    done
  done
  for one in "${places[@]}"; do
    [[ ! -d "$root$one" ]] || find "$root$one" -xdev "${allowed[@]}" -path "$work" -prune -o -type f -print0 2>>"$work/errors" >>"$work/files" || true
  done
  [[ -s "$work/files" ]] || no "no file was found to look at"
  # 123 is what it ends with when some of them have none of it.
  LC_ALL=C xargs -0 grep -lFf "$work/known" -- <"$work/files" >"$work/held" 2>>"$work/errors" || status=$?
  ((status == 0 || status == 123)) || no "the files can't be looked through"
  # One that was removed meanwhile is no gap.
  if grep -v 'No such file or directory$' "$work/errors" >"$work/unread"; then no "it can't be read: $(head -n 5 "$work/unread")"; fi
  looked=$((looked + $(tr -cd '\0' <"$work/files" | wc -c)))
  look "the name of a file" cat "$work/files"
  found+="$(grep -vFf "$work/known" "$work/held" || true)"
  [[ -z "$found" ]] || no "a secret is where it doesn't belong: $(paste -sd ',' <<<"${found%$'\n'}")"
  echo "${looked} looked through"
  echo secrets
}

case "${1-}" in
well | closed | secrets) "$@" ;;
*)
  echo "usage: setup-lab-server.sh well | closed | secrets [where one belongs ...]" >&2
  exit 2
  ;;
esac
