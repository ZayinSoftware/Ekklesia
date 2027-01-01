#!/usr/bin/env bash
# Proves the installer's backup destination (ADR 0102 §11, ADR 0103 §1 and §4; slice S6a) on a real
# kernel, with real systemd and mount.cifs, against two disposable SMB 3 servers in containers: one
# that requires encryption, and one that offers none. CI runs it as root on a disposable runner
# (`storage-part`, in two parts): it writes systemd units and mounts shares while it runs, so never run it on
# a host anyone uses.
#
#   sudo bash scripts/test-backup-share-host.sh
#
# The installer's own functions are run, not a copy of them (tests/installer-backup-destination.test.ts
# runs the same functions with systemd stubbed, for every rule):
#   1. a share whose server encrypts is mounted by the installer's unit, over SMB 3 with `seal` as
#      the kernel reports it, enabled for boot after the network; the installer writes a file of its
#      own there, reads it back and removes it, and says how much room there is (ADR 0135 §9); what is
#      written there reaches the server; a re-run verifies it again without remounting; and removing it unmounts the share,
#      removes the unit and leaves the server's files as they were;
#   2. a share whose server offers no encryption is refused: the mount fails, nothing is recorded,
#      and BACKUP_SHARE=later then leaves no unit behind; and one that can't be written to is refused
#      and unmounted, and nothing is recorded;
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
#   6. the recovery kit (an operator's typing and terminal stood in for by files; ADR 0135 §7): the keys
#      its code gives, R and R′, are added to the real repositories and K's keys repository is made
#      through the real server, with the audit signing key in it, and the kit's record beside it; no
#      value reaches the output, a file, that record, or the server's log; and with the share mounted
#      read-only by hand and no server or network at all, R, R′ and K each open their repository
#      directly, K restoring the signing key; a re-run verifies it all again; and discard refuses an
#      instance with a backup;
#   7. a whole backup run (slice S6b): the installation's PostgreSQL and object storage, made by the
#      installer's own steps (migrations applied as an install run applies them, to this disposable
#      database) from an image built from this commit; through the backup's storage identity every
#      write is refused and changes nothing, while listing and reading are allowed; then
#      `ekklesia-install backup` itself, whose run is read back with R alone from the share mounted
#      read-only: its three snapshots, the manifest naming them, a dump pg_restore lists, every object
#      under the prefix with its metadata and none outside it, the configuration and module storage,
#      never the signing key or the backup's credentials, and no credential in its output or the
#      server's log; a run whose database is down fails, says why, and leaves no snapshot;
#   8. the nightly backup's timer (decision B4, slice S6b): the installer's own units, enabled and
#      loaded from its files alone on real systemd; a tick starts the night's run when one is due and
#      records it, the next finds nothing due, a tick while the instance's lock is held does nothing,
#      the first tick after the recovery keys restores the first backup (here, one made by hand) once,
#      a failed run leaves the service failed, and removing the units stops and removes the timer; and the
#      first claim on the share says that this server is in charge, and of two servers that want the
#      same claim the share's server gives it to one (ADR 0136 §1);
#   9. the weekly restore check (slice S6c): `ekklesia-install backup --check` restores the newest
#      complete run's dump into a disposable PostgreSQL of its own, as the owner role between two
#      provisionings, finds the migration plan against it empty, records it, and leaves nothing: no
#      container, volume, network or data, and the installation's own database as it was; and a
#      project of its name that this installation did not make is refused and left as it was;
#  10. a quiesced backup (slice S6c): the installation's real API and audit worker are stopped for the
#      run, which names the audit checkpoint it was taken at, and the same containers start again,
#      healthy; a writer started during the copy fails the run, which writes no manifest;
#  11. attended pruning (decision B4, slice S6c): with R typed and the instance's name confirmed,
#      restic on the data repository directly on the share removes every run but the newest complete
#      one, whole, and the incomplete ones, prunes and checks; a snapshot that belongs to no run is
#      left, the anchors and keys repositories are untouched, an unconfirmed prune, R′ in place of R,
#      or a live lock another restic holds (which is kept) removes nothing, and R reaches neither the
#      output nor the server's log;
#  12. off-host anchors (slice S7): the installer's timer pair, every 5 minutes, on real systemd; a
#      quiesced run copies the checkpoint file it is taken at and names the copy; a tick copies the
#      file as it is, with its public key, read back with R′, and nothing when it is unchanged; each
#      copy is checked by Core's reader against the installation's own public key; a damaged file
#      whose newest checkpoint still reads is refused, copied nowhere, and the last copy kept; the
#      weekly check compares the restored audit history with the anchors repository: *verified* when
#      nothing was checkpointed after the quiesced run, the expected *truncation* once something was;
#  13. a restore's plan (ADR 0102 §15, slice S8-1), with the backup service stopped: the share mounted
#      read-only with `seal` by the restore itself (writes refused), and a mount an interrupted plan
#      left unmounted first; R and R′ typed; the newest complete run chosen from the share directly,
#      two newer runs that are not complete passed over with why, and refused when --run names one;
#      R′ in place of R refused; and the share unmounted, nothing of the new instance made.
#  14. a proof restore (ADR 0102 §15, slices S8-2b, S8-3 and S8-4a), with the backup service still
#      stopped: section 10's quiesced run made a new instance beside the one it was taken from, from
#      the share alone, by the real command. The keys repository's copy of the signing key, read
#      with K, is refused against a line that is not its own, then proved by its fingerprint against
#      the line section 6 kept, and never kept. Interrupted before its objects, it is refused by
#      install and continued by running it again, from the same run, verifying every step it had
#      finished. Its credentials and trust are the run's, its host names its own; its database has
#      the same migration history; its object storage holds every object the run holds, read back
#      through its own identity; its module storage and records are the run's; its migration plan is
#      empty. Every anchors copy is read with R′, the share unmounted, and its audit history,
#      checked against all of them before anything starts, is the expected truncation section 12
#      made, each gap acknowledged in its audit service; then it starts isolated, every network
#      internal and no port published, its API reaching nothing off the host and its audit worker
#      without a key; Doctor reports READY; it is recorded as proved, and R, R′, K and the key reach
#      no output or file of B. It is never restored twice, nor installed; and discard removes it,
#      Accounts and all, leaving the installation it was taken from untouched. Then a server lost while
#      it makes a new recovery kit (ADR 0135 §7): the installer's own `maintenance kit` on A, killed
#      before its new kit's record is on the share, after it, and between the old kit's keys, then
#      thrown away for another; and after each, the real restore on B's empty host, from the share
#      alone, with each kit that must open it, and refused with each that must not.
#  15. a takeover (ADR 0102 §15, slices S8-4b, S8-4b2 and S12-3), as disaster recovery, of a server lost
#      while it made a new recovery kit, with the kit there was: the real
#      `fence` stops the old installation for good (every service and its backup service stopped, not
#      removed; its timers removed; the share unmounted and its unit removed; backup and the anchors
#      tick then refused) and the share's password is changed, the old one refused; then the real
#      `restore --mode takeover`, its fencing confirmed, makes the run a new instance on another host's
#      roots with the live signing key, checked against the anchors and verified, still isolated; and the
#      real `install` takes it over: it leaves isolation, its backups continue in the run's repositories
#      (this host's new keys added with the recovery kit, which stays, its code typed once in each of the
#      two commands and no value in a file, the output or the server's log); its first backup is a
#      whole run there, its anchors copy a checkpoint signed with the live key, its claim on the share
#      follows the old host's, which gives no sign of life, and status names the old host's keys and the
#      unfinished kit's. The real `maintenance keys` on the new host, with the kit and the instance's name
#      typed (S12-3b), removes them: they then open neither repository, R, R′ and the new host's own
#      keys still do, status names none, and its backups and anchors go on. The real `maintenance kit`
#      then makes a new kit without the old one, which opens nothing afterwards.
#  16. rotation (ADR 0102 §15, slice S12-4) on C: the share account's password changed on its server,
#      the real `rotate`, given the new one, replaces every credential the installer generated and both
#      CAs; the share is mounted again with it; the old REST password, the backup's old storage
#      identity, object storage's old keys and the backup service's old CA are refused, the new ones
#      accepted, the unattended keys unchanged; no
#      new password reaches the output or the server's log; and C's next backup, made with every new
#      credential, is a whole run, its anchors go on, and status shows the rotation.
#  17. a compromise recovery (S12-5a), from a snapshot of the share the share's server makes and shares
#      read-only, as a storage server's from before T is: the real `restore --mode takeover
#      --compromised-from T` on a third host's roots (the recovery kit typed, the keys repository never
#      read; the snapshot confirmed) restores the live installation's last run, which holds a session
#      and a sign-in link, checked against every anchors copy; makes every credential the installer generated new, and
#      a new CA (C's runtime password and storage keys refused by D's services, D's accepted); makes a
#      new signing key, the live one never on that host; records the live one as suspect from T in the
#      audit service with the copies as evidence, which Doctor applies; ends that session and link and
#      replaces the owner's password; and ends verified, isolated, which this release's install never
#      takes over. The same command against the live share, which holds a run after an earlier T, stops
#      before anything.
#  18. an in-place restore (ADR 0102 §15, slice S8-5) of the new host's live installation onto itself,
#      from its newest complete run, by the real `restore --mode in-place` with the recovery kit (or R
#      and R′) and the instance's name typed: every service stopped, its database, objects and module
#      storage set aside and kept, the run restored isolated and checked against every anchors copy and the host's own checkpoint
#      file, which holds what was checkpointed after the run (acknowledged, the worker keeping the file
#      as evidence), then out of isolation by an install run: a row written after the run is gone, its
#      backups and anchors go on, and `--remove-replaced` removes what was kept aside. A second one,
#      stopped by a fault once it has set the data aside, refuses backups until `--put-back` puts every
#      part back: the row is there again, nothing is left aside, and backups go on.
#  19. a managed Cloudflare tunnel's installation backed up (ADR 0123 §2; slice S3c part 6), on a share
#      of its own: the real `install`, from a copy of this commit whose Cloudflare endpoint module alone
#      names a disposable, TEST-ONLY fake of Cloudflare's API (as the installer suite's managed part
#      does, ADR 0109 §10), makes the tunnel there, its owner, its recovery keys at a stood-in terminal,
#      and publishes it through a stand-in connector; its backup is a whole run whose configuration
#      holds the tunnel's journal and Cloudflare ledger, and never its connector token, clearance or
#      fence.
#  20. that installation taken over onto another host and its tunnel bound there (ADR 0123 §3 to §5): the
#      real `fence` closes the tunnel and stops the old host, whose connector Cloudflare still lists;
#      `restore --mode takeover` puts the journal and ledger back, fenced, the ledger checked; the
#      `install` run that takes it over leaves isolation with the tunnel closed, starts no connector,
#      calls Cloudflare not once, and exits 4 naming tunnel-provision, as status says; tunnel-provision
#      closes the routes and deletes the records but no tunnel while the old connector is listed, then,
#      once it is not, takes the old generation down and makes a new one, bound to this host and open
#      through its gate; an install run publishes it, every record naming the new tunnel; and its next
#      backup holds the new generation's journal.
#
# The suite has three parts, which CI runs as parallel jobs (`storage-part`), each on its own runner: as
# one job it neared its time limit (#245). `proof` runs sections 1 to 14. `takeover` runs sections 1 to
# 12 again, which make the installation, its backups and anchors that a takeover starts from, then 15
# to 18. Sections 13 and 14 leave nothing that 15 on use: the runs 13 adds are never complete, 14
# discards its instance, and the backup service 13 stops is stopped by 15's fence in any case. `tunnel`
# runs 19 and 20 alone: they make an installation of their own, on a share of their own, and use
# nothing of 1 to 18. EKKLESIA_BACKUP_SHARE_PART names one; unset, or `all`, runs every section in one
# run, in order:
#
#   sudo EKKLESIA_BACKUP_SHARE_PART=takeover bash scripts/test-backup-share-host.sh
#
# Needs: Docker (it builds two images, one of them Ekklesia's from this commit, runs two containers,
# the backup service's and the installation's, pulls the pinned images, and removes them; the tunnel
# part builds the installation's image through the installer's own builder, and runs the fake and a
# stand-in connector), systemd, mount.cifs (cifs-utils), git, jq, and a kernel with the cifs file
# system.

set -Eeuo pipefail
export LC_ALL=C

part="${EKKLESIA_BACKUP_SHARE_PART:-all}"
case "$part" in
all | proof | takeover | tunnel) ;;
*)
  echo "test-backup-share-host: EKKLESIA_BACKUP_SHARE_PART must be all, proof, takeover or tunnel." >&2
  exit 2
  ;;
esac
# runs_part <part>: whether this run proves that part. Its blocks below are deliberately not indented,
# so the sections inside them keep their lines. What is in no block runs in every part.
runs_part() { [[ "$part" == all || "$part" == "$1" ]]; }
# starts_from_a: whether this run makes installation A, its backups and anchors (sections 1 to 12),
# which the proof and the takeover start from. The tunnel part makes an installation of its own.
starts_from_a() { [[ "$part" != tunnel ]]; }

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
for command in docker systemctl systemd-escape mount.cifs findmnt openssl git jq; do
  command -v "$command" >/dev/null 2>&1 || fail "${command} is required."
done
modprobe cifs 2>/dev/null || true
grep -qw cifs /proc/filesystems || fail "this kernel has no cifs file system."

# stop_service <project> <service> <what>: the test's own stop of a service with a restart policy,
# checked, not assumed (#231): Docker has been seen to report a container running again right after
# `docker stop` said it stopped. Every running container of the service is stopped; after two seconds
# it is looked for again. One found is described as Docker inspects it (one-off or not, since when,
# and how often its restart policy restarted it, which a start by a command resets) and stopped
# again, up to three stops; then the test fails, with the same description.
stop_service() {
  local labels=(--filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=$2")
  local ids stops found=""
  for stops in 1 2 3 4; do
    ids="$(docker ps --quiet "${labels[@]}")"
    [[ -n "$ids" ]] || return 0
    # shellcheck disable=SC2086 # one ID a word
    found="$(docker inspect --format '{{printf "%.12s" .ID}} {{.State.Status}} one-off={{with index .Config.Labels "com.docker.compose.oneoff"}}{{.}}{{else}}-{{end}} since {{.State.StartedAt}}, restarted {{.RestartCount}} time(s) by its restart policy' $ids | paste -sd ';' -)"
    ((stops < 4)) || break
    ((stops == 1)) || echo "test-backup-share-host: $3 is running again after it was stopped (${found}); stopping it again (#231)." >&2
    # shellcheck disable=SC2086 # one ID a word
    docker stop $ids >/dev/null || fail "$3 could not be stopped."
    sleep 2
  done
  fail "$3 is still running: ${found}."
}

work="$(mktemp -d /var/tmp/ekklesia-backup-share.XXXXXX)"
servers=(ekklesia-test-share-sealed ekklesia-test-share-plain ekklesia-test-share-tunnel)
cleanup() {
  local unit project
  # The tunnel part's fake of Cloudflare's API and its stand-in connectors, outside every project; and
  # the image builder its installation's install run made.
  docker rm -f ekklesia-test-cloudflare ekklesia-test-connector-managed ekklesia-test-connector-rebound >/dev/null 2>&1 || true
  docker rm -f buildx_buildkit_ekklesia-test-backup-share0 >/dev/null 2>&1 || true
  docker volume rm buildx_buildkit_ekklesia-test-backup-share0_state >/dev/null 2>&1 || true
  # The backup service's containers hold the share's mounts: they go first.
  for project in ekklesia-service_backup ekklesia-other_backup ekklesia-taken_backup ekklesia-recovered_backup \
    ekklesia-managed_backup ekklesia-rebound_backup; do
    docker ps --all --quiet --filter "label=com.docker.compose.project=${project}" | xargs -r docker rm -f >/dev/null 2>&1 || true
    docker network rm "${project}_backup" >/dev/null 2>&1 || true
  done
  # The installation section 7 makes: its containers, volumes, networks and image.
  docker ps --all --quiet --filter label=com.docker.compose.project=ekklesia-service | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker volume rm ekklesia-service_postgres-data ekklesia-service_object-storage-data >/dev/null 2>&1 || true
  docker network rm ekklesia-service_data ekklesia-service_storage ekklesia-service_egress >/dev/null 2>&1 || true
  docker image rm ekklesia-service:development-0f3c2a1b >/dev/null 2>&1 || true
  # Section 14's restored instance, section 15's taken over, section 17's recovered, and the tunnel
  # part's two.
  for project in ekklesia-restored ekklesia-taken ekklesia-recovered ekklesia-managed ekklesia-rebound; do
    for kind in ps volume network; do
      case "$kind" in
      ps) docker ps --all --quiet --filter "label=com.docker.compose.project=${project}" | xargs -r docker rm -f >/dev/null 2>&1 || true ;;
      *) docker "$kind" ls --quiet --filter "label=com.docker.compose.project=${project}" | xargs -r docker "$kind" rm >/dev/null 2>&1 || true ;;
      esac
    done
    docker image rm "${project}:development-0f3c2a1b" >/dev/null 2>&1 || true
    docker image ls --quiet --filter "label=org.ekklesia.install.project=${project}" | xargs -r docker image rm -f >/dev/null 2>&1 || true
  done
  # Section 9's disposable PostgreSQL.
  docker ps --all --quiet --filter label=com.docker.compose.project=ekklesia-service_check | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker volume ls --quiet --filter label=com.docker.compose.project=ekklesia-service_check | xargs -r docker volume rm >/dev/null 2>&1 || true
  docker network ls --quiet --filter label=com.docker.compose.project=ekklesia-service_check | xargs -r docker network rm >/dev/null 2>&1 || true
  # Section 8's timers, section 15's, and the tunnel part's, before anything they could start.
  for unit in /etc/systemd/system/ekklesia-{*-0f3c2a1b,managed-*,rebound-*}-{maintenance,anchors,claims}.timer \
    /etc/systemd/system/ekklesia-{*-0f3c2a1b,managed-*,rebound-*}-{maintenance,anchors,claims}.service; do
    [[ -f "$unit" ]] || continue
    systemctl disable --now --quiet "$(basename -- "$unit")" 2>/dev/null || true
    rm -f -- "$unit"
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

# start_server <name> <address> <server smb encrypt>: one share, `backups`, writable by one account,
# and `snapshot`, read-only and empty until section 17 copies the share into it, as a storage server
# shares a snapshot. Both are defined from the start: a server process already serving this host's
# connection (the kernel's client shares one between mounts) never learns of a share added later.
start_server() {
  docker run -d --name "$1" -p "$2:445:445" -e "SHARE_PASSWORD=${password}" -e "ENCRYPT=$3" \
    --tmpfs /srv/full:size=1m,mode=1777 "$image" sh -ec '
    adduser -D -H -u 1500 backup
    printf "%s\n%s\n" "$SHARE_PASSWORD" "$SHARE_PASSWORD" | smbpasswd -a -s backup >/dev/null
    mkdir -p /srv/backups /srv/snapshot && chown backup /srv/backups
    printf "%s\n" "[global]" "server role = standalone server" "server min protocol = SMB3" \
      "server smb encrypt = $ENCRYPT" "map to guest = never" "disable netbios = yes" "smb ports = 445" \
      "load printers = no" "printing = bsd" "printcap name = /dev/null" "disable spoolss = yes" \
      "[backups]" "path = /srv/backups" "read only = no" "valid users = backup" \
      "[snapshot]" "path = /srv/snapshot" "read only = yes" "valid users = backup" \
      "[full]" "path = /srv/full" "read only = no" "valid users = backup" >/etc/samba/smb.conf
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
# kit_function <functions> [<code>]: the installer's own, on a recovery kit's code. kit_values <code>: what
# it gives, a line each: R, R′, the keys REST password and K. tests/installer-recovery-kit.test.ts checks
# them against another implementation.
kit_function() { bash -c 'source "$1"; kit_code="$3"; eval "$2"' bash "$work/installer.sh" "$1" "${2-}"; }
kit_values() { kit_function 'for label in data anchors keys-rest keys; do kit_key "$label"; echo; done' "$1"; }

# installer <instance> <share> <script>: the installer's functions, for one instance under $work.
installer() {
  bash -c '
    source "$1"
    work="$2"; instance="$3"; project="ekklesia-$3"
    install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
    etc_root="$work/etc"; state_root="$work/ekklesia-backup-share"
    etc_directory="$etc_root/$instance"; state_directory="$state_root/$instance"
    lock_file="$etc_root/.$instance.lock"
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

# read_directly <key> <repository> <restic arguments...>: restic on a repository of the share mounted
# read-only at $work/read-only, with the key alone and no network, as an operator with a record reads it.
# The client and the prune service name the one pinned image.
restic_image="$(sed -n 's/^[[:space:]]*image: \(restic\/restic:[^[:space:]]*@sha256:[0-9a-f]*\)$/\1/p' "$repository_root/deploy/compose.backup.yaml" | sort -u)"
[[ -n "$restic_image" && "$restic_image" != *$'\n'* ]] || fail "compose.backup.yaml does not pin one restic image."
read_directly() {
  printf '%s' "$1" | docker run --rm -i --pull missing --network none --read-only --volume "$work/read-only:/share:ro" \
    "$restic_image" --no-lock --no-cache --password-file /dev/stdin -r "/share/ekklesia-backups/$2" "${@:3}"
}
mkdir -p "$work/read-only"

# when_unlocked <command> <arguments...>: the command and its output, run again while it is refused
# only because its instance's lock is held (#250), or did nothing because another anchors tick was
# copying (#292), every 5 seconds for at most 5 minutes. From section 15's install run on, C's and then
# D's own timers tick beside the test on real systemd, and the tunnel part's installations' from their
# install runs on: the anchors' tick, every 5 minutes, holds the lock a moment to write the report, and
# the 15-minute one while it runs. Every command that takes the lock of an instance whose timers tick
# goes through it, and so does every anchors tick the test runs there: one that finds the timer's
# holding the anchors' own lock leaves the copy to it, and succeeds before that copy is recorded.
when_unlocked() {
  local output status attempt
  for attempt in $(seq 1 60); do
    status=0
    output="$("$@" 2>&1)" || status=$?
    if [[ "$output" == *"The off-host anchors are being copied by another run; the next tick tries again."* ]]; then
      status=1
    elif ((status == 0)) || [[ "$output" != *"another run of the installer holds instance "*"'s lock."* ]]; then
      break
    fi
    sleep 5
  done
  printf '%s' "$output"
  return "$status"
}

# first_backup <state directory>: waits, for at most 10 minutes, until the instance's first backup, which
# its install run started, has ended and been restored once to check it. It changes nothing, and fails
# unless both succeeded, on the same run.
first_backup() {
  local attempt run
  for attempt in $(seq 1 120); do
    ! grep -qx 'result=failed' "$1/backup-status" 2>/dev/null || break
    [[ ! -s "$1/backup-check-status" ]] || break
    sleep 5
  done
  run="$(sed -n 's/^run=//p' "$1/backup-status" 2>/dev/null)"
  [[ -n "$run" ]] && grep -qx 'result=succeeded' "$1/backup-status" &&
    grep -qx 'result=passed' "$1/backup-check-status" && grep -qx "run=${run}" "$1/backup-check-status"
}

if starts_from_a; then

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
[[ "$output" == *"the backup share can be written to, and has "*" free"* ]] || fail "the installer does not say that the share can be written to, and its room: ${output}"
[[ -z "$(docker exec "${servers[0]}" find /srv/backups -name '.ekklesia-check-*')" ]] || fail "the installer left its check's file on the share."
printf 'written through the mount\n' >"$point/proof"
[[ "$(docker exec "${servers[0]}" cat /srv/backups/proof)" == "written through the mount" ]] ||
  fail "what was written at the mount point did not reach the server."
[[ "$(installer sealed //127.0.0.1/backups 'backup_transport')" == encrypted ]] ||
  fail "the installer does not read the live mount as encrypted."
mount_id() { awk -v point="$1" '$5 == point { id = $1 } END { print id }' /proc/self/mountinfo; }
before="$(mount_id "$point")"
installer sealed //127.0.0.1/backups "$step" >/dev/null 2>&1 || fail "a re-run did not verify the mounted share again."
[[ -n "$before" && "$(mount_id "$point")" == "$before" ]] || fail "a re-run remounted a share that was mounted and verified."
pass "a share whose server encrypts is mounted by the installer's unit over SMB 3 with seal, enabled for boot after the network, checked with a file of its own and for room, written through, and verified again without remounting"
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
if output="$(installer unwritable //127.0.0.1/snapshot "$step" 2>&1)"; then
  fail "a share that can't be written to was taken as a backup destination."
fi
[[ "$output" == *"a file could not be written to the backup share and read back, so it was refused and unmounted."* ]] ||
  fail "the refusal does not say why: ${output}"
[[ ! -e "$work/etc/unwritable/backup/destination" ]] || fail "a share that can't be written to was recorded."
! findmnt -rn --mountpoint "$work/ekklesia-backup-share/.backup/unwritable" >/dev/null || fail "a share that can't be written to is still mounted."
installer unwritable later "$step" >/dev/null 2>&1 || fail "BACKUP_SHARE=later did not clean up the share that can't be written to."
pass "a share that can't be written to is refused and unmounted, and recorded nowhere"
# A share filled to its last block, as old backups fill one: the check's own file doesn't fit.
docker exec "${servers[0]}" sh -c 'dd if=/dev/zero of=/srv/full/old bs=4k 2>/dev/null' || true
[[ "$(docker exec "${servers[0]}" df -Pk /srv/full | awk 'NR == 2 { print $4 }')" == 0 ]] || fail "the test's full share still has room."
if output="$(installer full //127.0.0.1/full "$step" 2>&1)"; then
  fail "a full share was taken as a new installation's backup destination."
fi
[[ "$output" == *"the backup share is full: a file could not be written there, so it was refused and unmounted."* ]] ||
  fail "the refusal does not say that the share is full: ${output}"
[[ ! -e "$work/etc/full/backup/destination" ]] || fail "a full share was recorded."
installer full later "$step" >/dev/null 2>&1 || fail "BACKUP_SHARE=later did not clean up the full share."
recovery='printf "mode=takeover\n" >"$(restore_record_file)"'
output="$(installer full //127.0.0.1/full "${recovery}; ${step}" 2>&1)" ||
  fail "a takeover was refused for a full share: ${output}"
[[ "$output" == *"the backup share is full: not even a small file fits there."* ]] || fail "a takeover does not say that the share is full: ${output}"
output="$(installer full //127.0.0.1/full 'backup_transport; echo; backup_share_write_check; echo; ls -A "$(backup_mount_point)"')"
[[ "$output" == $'encrypted\nfull\nold' ]] || fail "the full share is not mounted, encrypted and left as it was: ${output}"
docker exec "${servers[0]}" rm /srv/full/old
[[ -z "$(installer full //127.0.0.1/full 'backup_share_write_check')" ]] || fail "the share still counts as full with room again."
installer full //127.0.0.1/full 'remove_backup_mount "$(recorded_backup unit)"' >/dev/null || fail "the full share's mount could not be removed."
pass "a share with no room for even the check's own file is refused for a new installation, and a takeover goes on with it, saying so"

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
stop_service ekklesia-service_backup rest-server "the backup service"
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

# 6. The recovery kit, through the real server, and the repositories read without it with the keys it
# gives (ADR 0102 §12, §13; ADR 0135 §7). An operator stands in: what they type is a file, and so is the
# terminal the kit is shown on. `values` holds what the kit gives: R, R′, the keys REST password and K.
# A key typed from a recovery record goes on working, so sections 11, 13 and 14 type them as one holds
# them, and sections 15, 17 and 18 the kit's code.
mkdir -p "$work/etc/service/audit-key"
openssl genpkey -algorithm ed25519 -out "$work/etc/service/audit-key/signing-key.pem" 2>/dev/null
# The line create-audit-key.sh prints when it makes the key, which the operator keeps off the server.
audit_key_raw() { openssl pkey -in "$work/etc/service/audit-key/signing-key.pem" -pubout -outform DER | tail -c 32; }
audit_key_line="ekklesia-audit-key-v1 $(audit_key_raw | sha256sum | cut -d ' ' -f 1) $(audit_key_raw | openssl base64 -A)"
audit_key_body="$(sed -n 2p "$work/etc/service/audit-key/signing-key.pem")"
kit="$(kit_function new_kit_code)"
kit_shown="$(kit_function 'kit_grouped "$kit_code"' "$kit")"
mapfile -t values < <(kit_values "$kit")
kit_number=1
[[ "$kit_shown" =~ ^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$ && ${#values[@]} == 4 ]] || fail "no recovery kit could be made to type."
printf '%s' "$kit" >"$work/kit"
printf '%s\n' "" "$kit_shown" >"$work/typed"
attended='exec {operator_input}<"$work/typed"; recovery_attended() { :; }; recovery_terminal_path="$work/terminal"
  new_kit_code() { cat "$work/kit"; }'
output="$(installer service //127.0.0.1/backups "${attended}; act_backup_recovery && verify_backup_recovery && backup_recovery_status" 2>&1)" ||
  fail "the recovery kit was not made: ${output}"
[[ "$output" == *"recovery kit 1, made "*"; kept off this host"* && "$output" == *"signing key         backed up in the keys repository"* &&
  "$output" != *"does not name"* && "$output" != *MISSING* ]] || fail "status does not say the recovery kit was made: ${output}"
[[ "$(grep -c 'RECOVERY KIT 1: CONFIDENTIAL' "$work/terminal")" == 1 && "$(grep -cF -- "$kit_shown" "$work/terminal")" == 1 ]] ||
  fail "the recovery kit was not shown on the terminal, once."
server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service_backup --filter label=com.docker.compose.service=rest-server)"
logs="$(docker logs "$server" 2>&1)"
for value in "$kit" "$kit_shown" "${values[@]}" "$password"; do
  [[ "$output" != *"$value"* && "$logs" != *"$value"* ]] || fail "a recovery value reached the output or the server's log."
  ! grep -rqF --exclude=share.credentials -- "$value" "$work/etc" || fail "a recovery value was written to a file."
done
[[ "$(cut -d: -f1 "$work/etc/service/backup/service/htpasswd")" == $'church-server\nchurch-server-anchors\nchurch-server-keys' ]] ||
  fail "the keys repository's REST user was not given to the server."
docker exec "${servers[0]}" test -f /srv/backups/ekklesia-backups/church-server-keys/ekklesia/config ||
  fail "the keys repository is not on the share's server."
# The kit's record beside them holds the repositories' identifiers and the signing key's fingerprint, no
# secret, and is authenticated by the kit alone.
kit_record="$(docker exec "${servers[0]}" cat /srv/backups/ekklesia-backups/church-server-keys/kits/kit-1)" ||
  fail "the recovery kit's record is not on the share's server."
grep -qx "signing-key=$(cut -d ' ' -f 2 <<<"$audit_key_line")" <<<"$kit_record" &&
  grep -qx "keys-place=ekklesia" <<<"$kit_record" &&
  grep -qx "data=$(sed -n 's/^data=//p' "$work/etc/service/backup/repositories")" <<<"$kit_record" &&
  grep -qx "keys=$(sed -n 's/^keys-repository=//p' "$work/etc/service/backup/recovery")" <<<"$kit_record" ||
  fail "the recovery kit's record does not name its repositories and the signing key: ${kit_record}"
for value in "$kit" "$kit_shown" "${values[@]}" "$password"; do
  [[ "$kit_record" != *"$value"* ]] || fail "a recovery value is in the recovery kit's record."
done
pass "one recovery kit is made and typed back: the keys it gives are added through the real server and the signing key backed up in its own repository, with no value in the output, a file, the kit's record on the share, or the server's log"

# Read with the kit's keys alone: the share mounted read-only by hand, restic with no network.
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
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

# 7. A whole run (ADR 0102 §11, slice S6b). The installation's own PostgreSQL and object storage, made
# by the installer's own steps with an image built from this commit, then `ekklesia-install backup`
# itself, through the backup service on the encrypted share; and what it wrote, read back with R alone.
# Labelled as an install run's image step labels A's image, so that the installer's safeguards (fence's
# among them, section 15) find it this installation's.
ekklesia_image="ekklesia-service:development-0f3c2a1b"
DOCKER_BUILDKIT=1 docker build --quiet --file "$repository_root/deploy/Dockerfile" --label org.ekklesia.test=backup-share \
  --label "org.ekklesia.install.id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b" \
  --label org.ekklesia.install.instance=service --label org.ekklesia.install.project=ekklesia-service \
  --label org.ekklesia.build=development --label org.opencontainers.image.version= \
  --label "org.opencontainers.image.revision=$(git -c safe.directory="$repository_root" -C "$repository_root" rev-parse HEAD)" \
  --tag "$ekklesia_image" "$repository_root" >/dev/null || fail "the image could not be built from this commit."
# What the directories step writes on a new instance; the sections above made these directories bare.
chmod 700 "$work/etc/service"
installation='step_number=0; answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.ekklesia.example.org
  answers[PROXY]=none; answers[ORIGINS]=same; answers[PASSWORD_BREACH_CHECK]=off; answers[CONFIRM_MIGRATIONS]=yes
  resolve_install_answers
  composition_kind=development; source_revision="$(git -c safe.directory="$checkout" -C "$checkout" rev-parse HEAD)"
  set_image_tag
  compose_args=(--project-name "$project" --project-directory "$etc_directory/compose" --env-file "$etc_directory/compose.env"
    --file "$etc_directory/compose/compose.yaml" --file "$etc_directory/resources.yaml")'
output="$(installer service //127.0.0.1/backups "${installation}
  for directory in \"\$etc_directory\" \"\$state_directory\"; do
    [[ -f \"\$directory/\$MARKER_NAME\" ]] ||
      printf 'instance=%s\nid=%s\n' \"\$instance\" \"\$install_id\" | write_file \"\$directory/\$MARKER_NAME\" 600 root:root
  done
  write_composition
  # The backup job starts the API and the audit worker too. Theirs come in section 10, the audit worker with
  # a key it can read: until then there is no audit history, so here object storage starts alone.
  eval \"whole_\$(declare -f compose_up)\"
  compose_up() { [[ \"\$1\" != backup-job ]] || set -- backup-job object-storage; whole_compose_up \"\$@\"; }
  for step in directories tls secrets compose data-services cluster-isolation provision migrations backup-job; do
    run_step \"\$step\" \"as an install run makes it\"
  done" 2>&1)" || fail "the installation's database and object storage were not made: ${output}"
[[ "$output" == *"backup-job: as an install run makes it"* ]] || fail "the backup job step did not run: ${output}"
storage_container="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service --filter label=com.docker.compose.service=object-storage)"
[[ "$(docker inspect --format '{{json .Args}}' "$storage_container")" == *'"-s3.config=/run/ekklesia/backup/identities.json"'* ]] ||
  fail "object storage was not started with the backup's identities file."
pass "the installer's own steps make the installation's database and object storage from this commit's image, and object storage reads the backup's identity"

# Object storage, as the API writes it; then, as the backup identity, every write is refused and changes
# nothing, and every read the export makes is allowed.
storage_proof() {
  docker run --rm --network ekklesia-service_storage --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --env-file "$work/etc/service/env/ekklesia.env" --env NODE_EXTRA_CA_CERTS=/run/ekklesia/tls/ca.crt \
    --env EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE=/run/ekklesia/backup/credentials \
    --volume "$work/etc/service/tls/ca.crt:/run/ekklesia/tls/ca.crt:ro" \
    --volume "$work/etc/service/backup/credentials/storage/credentials:/run/ekklesia/backup/credentials:ro" \
    --volume "$repository_root/scripts/lib/backup-storage-proof.mjs:/opt/ekklesia/core/backup-storage-proof.mjs:ro" \
    --workdir /opt/ekklesia/core "$ekklesia_image" node backup-storage-proof.mjs "$1"
}
storage_proof seed >"$work/seeded.jsonl" 2>"$work/seed.log" || fail "object storage could not be filled: $(cat "$work/seed.log")"
[[ "$(wc -l <"$work/seeded.jsonl")" == 1004 ]] || fail "object storage was not filled as the proof needs."
output="$(storage_proof refuse 2>&1)" || fail "the backup's storage identity is not read-only: ${output}"
for call in PutObject "PutObject over an existing object" CopyObject DeleteObject DeleteObjects CreateBucket DeleteBucket PutBucketPolicy; do
  [[ "$output" == *"refused: ${call}"$'\n'* ]] || fail "${call} was not refused for the backup identity: ${output}"
done
pass "through the backup's storage identity, every write (put, copy, delete, bucket creation and removal, policy) is refused and changes nothing; listing and reading are allowed"

# More rows than a pipe holds, as a church has after a while: the run reads its dump back whole (#241).
sql="INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at)
  SELECT 'filler-' || n, 'filler-' || n, md5(n::text) || md5((n * 7)::text) || md5((n * 13)::text), now()
  FROM generate_series(1, 5000) AS n"
output="$(installer service //127.0.0.1/backups "${installation}; sql=$(printf '%q' "$sql")"'
  read -r owner name <<<"$(owner_role_and_database)"
  compose exec -T postgres psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --username "$owner" --dbname "$name" --command "$sql"' 2>&1)" ||
  fail "the database could not be filled: ${output}"

# The run itself, as the operator starts it.
mkdir -p "$work/ekklesia-backup-share/service/modules/example/1.0.0"
printf '{"id":"example"}\n' >"$work/ekklesia-backup-share/service/modules/example/1.0.0/ekklesia.module.json"
printf 'INSTANCE=service\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$work/etc" "$work/ekklesia-backup-share" >"$work/service.answers"
output="$(bash "$installer" backup --answers "$work/service.answers" 2>&1)" || fail "the backup did not succeed: ${output}"
status_file="$work/ekklesia-backup-share/service/backup-status"
run="$(sed -n 's/^run=//p' "$status_file")"
manifest="$(sed -n 's/^manifest=//p' "$status_file")"
database="$(sed -n 's/^database=//p' "$status_file")"
files="$(sed -n 's/^files=//p' "$status_file")"
grep -qx 'result=succeeded' "$status_file" && grep -qx 'checked=yes' "$status_file" && [[ "$output" == *"Backed up: run ${run}, complete and checked"* ]] ||
  fail "the status does not say the run succeeded: $(cat "$status_file")"
[[ -z "$(ls -A "$work/ekklesia-backup-share/service/backup-staging")" ]] || fail "the run left its staging behind."
server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service_backup --filter label=com.docker.compose.service=rest-server)"
logs="$(docker logs "$server" 2>&1)"
for key in S3_SECRET_KEY EKKLESIA_BACKUP_DATABASE_URL DATABASE_URL; do
  value="$(cat "$work/etc/service/env/ekklesia.env" "$work/etc/service/env/backup.env" | sed -n "s/^${key}=//p" | tail -n 1)"
  # A URL's password, or the value itself.
  value="${value#*://}" value="${value#*:}" value="${value%%@*}"
  [[ -n "$value" && "$output" != *"$value"* && "$logs" != *"$value"* ]] || fail "a credential (${key}) reached the output or the server's log."
done
storage_secret="$(sed -n 2p "$work/etc/service/backup/credentials/storage/credentials")"
[[ "$output" != *"$storage_secret"* && "$logs" != *"$storage_secret"* ]] || fail "the backup's storage secret reached the output or the server's log."
pass "ekklesia-install backup completes a run, checks the repository, records it, and leaves no staging and no credential in its output or the server's log"

# Read back with R alone, from the share mounted read-only.
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
data() { read_directly "${values[0]}" church-server/ekklesia "$@"; }
parts="$(data snapshots --json --tag "ekklesia-run=${run}" | jq -r 'sort_by(.time)[] | "\(.id) \(.hostname) \(.tags | map(select(startswith("ekklesia-part="))) | .[0])"')"
[[ "$parts" == "${database} church-server ekklesia-part=database"$'\n'"${files} church-server ekklesia-part=files"$'\n'"${manifest} church-server ekklesia-part=manifest" ]] ||
  fail "the run's snapshots are not its three parts, in order: ${parts}"
data dump "$manifest" /manifest.json >"$work/manifest.json"
jq -e --arg run "$run" --arg database "$database" --arg files "$files" '
  .format == 1 and .run == $run and .kind == "online" and .installation == "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b" and
  .instance == "service" and .composition.kind == "development" and (.composition.revision | length == 40) and
  .parts[0].part == "database" and .parts[0].snapshot == $database and .parts[0].checks[0].entries > 0 and
  .parts[1].part == "files" and .parts[1].snapshot == $files and .parts[1].mail == "none"' "$work/manifest.json" >/dev/null ||
  fail "the manifest does not name the run's parts: $(cat "$work/manifest.json")"
postgres_image="$(sed -n 's/^[[:space:]]*image: \(postgres:[^[:space:]]*@sha256:[0-9a-f]*\)$/\1/p' "$repository_root/deploy/compose.yaml")"
data dump "$database" /database.dump |
  docker run --rm -i --network none "$postgres_image" sh -c 'pg_restore --list && cat >/dev/null' >"$work/database.list" ||
  fail "the database dump read back from the share is not one pg_restore reads."
[[ "$(grep -c '^[0-9]' "$work/database.list")" == "$(jq '.parts[0].checks[0].entries' "$work/manifest.json")" ]] &&
  grep -q ' TABLE DATA ' "$work/database.list" || fail "the database dump read back from the share is not the one the manifest names."
data ls --json "$files" | jq -r 'select(.type == "file") | .path' | sort >"$work/files"
for path in /backup/objects/objects.jsonl /backup/objects/buckets.json /backup/configuration/etc/compose.env \
  /backup/configuration/etc/env/backup.env /backup/configuration/etc/tls/ca.crt /backup/configuration/state/installation.json \
  /backup/modules/example/1.0.0/ekklesia.module.json; do
  grep -qxF -- "$path" "$work/files" || fail "${path} is not in the files snapshot."
done
[[ "$(grep -c '^/backup/objects/objects/' "$work/files")" == 1003 ]] || fail "the files snapshot does not hold every object under the prefix, and only those."
! grep -E '^/backup/configuration/etc/(audit-key|backup)(/|$)' "$work/files" || fail "the audit signing key or the backup's own credentials were backed up."
diff <(jq -c '[.bucket, .key, .size, .sha256]' "$work/seeded.jsonl" | grep -v '"elsewhere-proof"' | sort) \
  <(data dump "$files" /backup/objects/objects.jsonl | jq -c '[.bucket, .key, .size, .sha256]' | sort) >/dev/null ||
  fail "the objects in the backup are not the ones object storage holds."
line="$(data dump "$files" /backup/objects/objects.jsonl | jq -c 'select(.key == "minutes/2026/annual-meeting.txt")')"
[[ "$(data dump "$files" "/backup/objects/$(jq -r .file <<<"$line")")" == "Minutes of the meeting." &&
  "$(jq -r '.contentType + " " + .metadata["uploaded-by"]' <<<"$line")" == "text/plain; charset=utf-8 proof" ]] ||
  fail "an object, its content type or its metadata did not come back from the share."
umount -- "$work/read-only"
pass "read with R alone: the run's database, files and manifest snapshots, the dump pg_restore lists, every object with its metadata, the configuration and module storage, and never the signing key or the backup's credentials"

# A run that fails is recorded as failed, says why, removes its staging, and leaves no snapshot.
installer service //127.0.0.1/backups "${installation}; compose stop postgres" >/dev/null 2>&1 || fail "PostgreSQL could not be stopped."
output="$(bash "$installer" backup --answers "$work/service.answers" 2>&1)" && fail "a run without its database succeeded."
failed_run="$(sed -n 's/^run=//p' "$status_file")"
grep -qx 'result=failed' "$status_file" && grep -q '^reason=the database could not be backed up and read back' "$status_file" ||
  fail "the failed run is not recorded as failed, with why: $(cat "$status_file")"
[[ "$failed_run" != "$run" && -z "$(ls -A "$work/ekklesia-backup-share/service/backup-staging")" ]] ||
  fail "the failed run was not recorded as its own, or left its staging."
[[ "$(sed -n 's/^last-success=//p' "$status_file")" == "${run} "* ]] || fail "the last successful run was not carried forward."
[[ "$(installer service //127.0.0.1/backups "restic_run data snapshots --json --quiet --tag ekklesia-run=${failed_run}" 2>/dev/null | jq length)" == 0 ]] ||
  fail "a failed run left a snapshot."
pass "a run whose database cannot be read fails, is recorded as failed with why, removes its staging, and leaves no snapshot"

# 8. The nightly backup's timer (decision B4, slice S6b), on real systemd. The timer ticks every 15
# minutes; the tests start its service, as a tick does, rather than wait for one.
# A tick of its own, or of the anchors' timer every 5 minutes, would do first what a step here starts, or
# hold the instance's lock meanwhile (#304, #393). This section takes about a minute and a half and removes
# both timers, so it begins only with two and a half minutes left before they could tick.
to_next_tick=$((300 - $(date +%s) % 300))
((to_next_tick >= 150)) || sleep "$to_next_tick"
maintenance="ekklesia-service-0f3c2a1b-maintenance"
slot_file="$work/ekklesia-backup-share/service/maintenance"
installer service //127.0.0.1/backups "${installation}; compose_up postgres-again postgres" >/dev/null 2>&1 ||
  fail "PostgreSQL could not be started again."
output="$(installer service //127.0.0.1/backups "${installation}
  resolve_backup_schedule
  run_step backup-schedule \"as an install run makes it\"
  verify_backup_schedule && echo SCHEDULE-VERIFIED
  printf 'NOW=%s\n' \"\$(backup_slot \"\$(date +%s)\" 02:30)\"" 2>&1)" ||
  fail "the nightly backup's timer was not set up: ${output}"
[[ "$output" == *SCHEDULE-VERIFIED* ]] || fail "the nightly backup's timer was not verified: ${output}"
now_slot="$(sed -n 's/^NOW=//p' <<<"$output")"
systemctl is-enabled --quiet "${maintenance}.timer" && systemctl is-active --quiet "${maintenance}.timer" ||
  fail "the nightly backup's timer is not enabled and active."
for unit in "${maintenance}.timer" "${maintenance}.service"; do
  [[ "$(systemctl show -p FragmentPath --value "$unit")" == "/etc/systemd/system/${unit}" &&
    -z "$(systemctl show -p DropInPaths --value "$unit")" ]] || fail "${unit} is not loaded from the installation's file alone."
done
# The service runs the installation's own copy of the installed revision's deploy directory, never the
# checkout, which belongs to the CI user here.
runner="$work/etc/service/backup/maintenance-runner"
[[ "$(systemctl show -p ExecStart --value "${maintenance}.service")" == *"path=${runner}/deploy/ekklesia-install ;"* ]] ||
  fail "the service does not run the installation's runner: $(systemctl show -p ExecStart --value "${maintenance}.service")"
[[ -z "$(find "$runner" \( ! -uid 0 -o -perm /022 \) -print -quit)" ]] || fail "the runner is not root's alone."
[[ "$(cat "$runner/.tree")" == "$(git -c safe.directory="$repository_root" -C "$repository_root" ls-tree -r --full-tree HEAD -- deploy)" ]] ||
  fail "the runner is not the installed revision's deploy directory."
[[ "$(systemctl show -p TimersCalendar --value "${maintenance}.timer")" == *"OnCalendar=*-*-* *:00/15:00"* ]] ||
  fail "the timer does not tick every 15 minutes: $(systemctl show -p TimersCalendar --value "${maintenance}.timer")"
[[ -n "$(systemctl show -p NextElapseUSecRealtime --value "${maintenance}.timer")" ]] || fail "the timer has no next tick."
# The slots each part last ran for (the weekly check's, slice S6c, beside the night's).
slot() { sed -n "s/^${1}-slot=//p" "$slot_file"; }
field() { sed -n "s/^${1}=//p" "$slot_file"; }
night_missed() { sed -i 's/^backup-slot=.*/backup-slot=2000-01-01/' "$slot_file"; }
[[ "$(slot backup)" == "$now_slot" && -n "$(slot check)" ]] ||
  fail "the schedule did not start from now: $(cat "$slot_file")"
before="$(sed -n 's/^run=//p' "$status_file")"
# Section 7's module directory is only files to back up, not a module: provision, in a restore check as
# in the installation, discovers the installed modules and refuses it. From here on, none is installed.
rm -rf -- "$work/ekklesia-backup-share/service/modules/example"
# As an install run records them: the selection (none), and the first use. Section 14 restores both.
printf 'selection=0\n' >"$work/etc/service/modules"
printf 'owner-email=owner@example.org\npassword-breach-check=off\n' >"$work/etc/service/first-use"
chmod 600 "$work/etc/service/modules" "$work/etc/service/first-use"
check_status="$work/ekklesia-backup-share/service/backup-check-status"
# The recovery keys (section 6) made the first backup and its restore check due. Section 7's run, made by
# hand, is that backup, so this first tick makes none; it restores it once to check it. No night's backup
# is due either, but the certificates' daily task (#135's), which no tick has run yet: it runs it, for
# real, and records the night.
[[ "$(field first-backup)" == due && "$(field first-check)" == due && ! -e "$check_status" ]] ||
  fail "enrolling the recovery keys did not make the first backup and its check due: $(cat "$slot_file")"
systemctl start "${maintenance}.service" ||
  fail "a tick with no backup due failed: $(journalctl -u "${maintenance}.service" --no-pager -o cat | tail -n 30)"
[[ "$(sed -n 's/^run=//p' "$status_file")" == "$before" ]] || fail "a schedule set up now started a run, though the first was made."
[[ "$(field first-backup)" == started && "$(field first-check)" == started ]] &&
  grep -qx 'result=passed' "$check_status" && grep -qx "run=${run}" "$check_status" ||
  fail "the first tick did not restore the first backup to check it: $(cat "$slot_file" "$check_status" 2>&1)"
journalctl -u "${maintenance}.service" --no-pager -o cat | grep -q "Restore check passed: run ${run}'s dump restores" ||
  fail "the first tick's journal does not say what its restore check proved."
[[ "$(slot backup)" == "$now_slot" && "$(field certificates-day)" == "$now_slot" &&
  "$(field certificates-result)" == "${now_slot} ok" ]] ||
  fail "the tick did not record the night's certificates: $(cat "$slot_file")"
journalctl -u "${maintenance}.service" --no-pager -o cat | grep -q "Certificates: nothing needs the operator." ||
  fail "the tick's journal does not show the certificates' daily task."
pass "the installer's timer and service are enabled and loaded from its files alone, tick every 15 minutes, start from now, restore the first backup once to check it, and run the certificates' daily task"

# The off-host anchors' own pair (slice S7), every 5 minutes. No checkpoint file yet: a tick copies
# nothing, and succeeds.
anchors_unit="ekklesia-service-0f3c2a1b-anchors"
systemctl is-enabled --quiet "${anchors_unit}.timer" && systemctl is-active --quiet "${anchors_unit}.timer" ||
  fail "the anchors' timer is not enabled and active."
for unit in "${anchors_unit}.timer" "${anchors_unit}.service"; do
  [[ "$(systemctl show -p FragmentPath --value "$unit")" == "/etc/systemd/system/${unit}" &&
    -z "$(systemctl show -p DropInPaths --value "$unit")" ]] || fail "${unit} is not loaded from the installation's file alone."
done
# It runs the same root-only runner as the nightly service, never the checkout.
[[ "$(systemctl show -p ExecStart --value "${anchors_unit}.service")" == *"path=${runner}/deploy/ekklesia-install ;"* ]] ||
  fail "the anchors' service does not run the installation's runner: $(systemctl show -p ExecStart --value "${anchors_unit}.service")"
[[ "$(systemctl show -p TimersCalendar --value "${anchors_unit}.timer")" == *"OnCalendar=*-*-* *:00/5:00"* ]] ||
  fail "the anchors' timer does not tick every 5 minutes: $(systemctl show -p TimersCalendar --value "${anchors_unit}.timer")"
systemctl start "${anchors_unit}.service" ||
  fail "an anchors tick with no checkpoint file failed: $(journalctl -u "${anchors_unit}.service" --no-pager -o cat | tail -n 20)"
pass "the anchors' timer and service are enabled and loaded from the installation's files alone, run the runner, and tick every 5 minutes"

# Which server is in charge (ADR 0136 §1), looked at every minute: this one, by the first claim on the share.
claims_unit="ekklesia-service-0f3c2a1b-claims"
claims_on_share=/srv/backups/ekklesia-claims/0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
systemctl is-enabled --quiet "${claims_unit}.timer" && systemctl is-active --quiet "${claims_unit}.timer" ||
  fail "the claims' timer is not enabled and active."
systemctl start "${claims_unit}.service" ||
  fail "a look at the claims failed: $(journalctl -u "${claims_unit}.service" --no-pager -o cat | tail -n 20)"
first_claim="$(docker exec "${servers[0]}" cat "${claims_on_share}/00000001.claim")" || fail "the share holds no claim."
grep -qx 'state=in-charge' <<<"$first_claim" && grep -qx 'reason=backups' <<<"$first_claim" ||
  fail "the first claim does not put this server in charge: ${first_claim}"
service_server="$(sed -n 's/^server=//p' <<<"$first_claim")"
docker exec "${servers[0]}" test -s "${claims_on_share}/${service_server}.alive" || fail "this server gives no sign of life on the share."
pass "the first claim on the share puts this server in charge, and its timer leaves a sign of life there"

# What the claims ask of the share's server (ADR 0136 §1), by the installer's own functions, over mounts
# with a connection of their own, as servers have. Two of them want the same number at the same moment:
# one gets it. That one writes its claim; then, at the same moment again, it makes the claim count and the
# other one gives the number up: one of the two happens, and every mount says which, also a third one that
# was not there. And what is flushed reaches the share's server: the kernel counts what it sends.
claim_rounds=50
claim_proof() ( # <mount> <script> [<the other side>]: the installer's functions, with that mount as its share
  # shellcheck source=deploy/ekklesia-install
  source "$installer"
  # shellcheck disable=SC2034 # the installer's own
  claims_root="$work/claim-$1" install_id=claims-proof side="$1" other="${3-}"
  eval "$2"
)
claim_mount() {
  mkdir -p "$work/claim-$1"
  mount -t cifs //127.0.0.1/backups "$work/claim-$1" -o "vers=3.1.1,seal,nosharesock,credentials=$work/share.credentials" ||
    fail "the share could not be mounted for the claims' proof."
}
claim_flushes() { awk '/^Flushes:/ { sent += $2 } END { print sent + 0 }' /proc/fs/cifs/Stats; }
# shellcheck disable=SC2016 # evaluated in claim_proof
claim_side='
  claims_server() { printf "%s" "$side"; }
  together() { : >"$work/claim-sides/$side-$1"; until [[ -e "$work/claim-sides/$other-$1" ]]; do :; done; }
  said() { printf "%s %s %s\n" "$1" "$round" "$side" >>"$work/claim-sides/said"; }
  for ((round = 1; round <= claim_rounds; round++)); do
    together "$round-number"
    mine=no
    ! claims_create "$(claims_number_file "$round" claim)" || mine=yes
    [[ "$mine" == no ]] || {
      said took
      printf %s "$side" | dd of="$(claims_number_file "$round" claim)" conv=nocreat,fsync status=none
    }
    together "$round-outcome"
    if [[ "$mine" == yes ]]; then
      # A little late now and then, so that both happen.
      ((round % 2)) || sleep 0.02
      ! claims_create "$(claims_number_file "$round" outcome)" || said f
    else
      ! claims_give_up "$round" || said d
    fi
  done'
mkdir -p "$work/claim-sides"
claim_mount one
claim_mount two
mkdir -p "$work/claim-one/ekklesia-claims/claims-proof"
claim_flushed="$(claim_flushes)"
claim_proof one "$claim_side" two &
claim_side_one=$!
claim_proof two "$claim_side" one || fail "one side of the claims' proof failed."
wait "$claim_side_one" || fail "the other side of the claims' proof failed."
claim_flushed=$(($(claim_flushes) - claim_flushed))
[[ "$(awk '$1 == "took" { print $2 }' "$work/claim-sides/said" | sort -n | paste -sd ' ')" == "$(seq -s ' ' "$claim_rounds")" ]] ||
  fail "of two servers that wanted the same number, not exactly one got it each time: $(sort "$work/claim-sides/said" | paste -sd ,)"
claim_mount three
# shellcheck disable=SC2016 # evaluated in claim_proof
claim_outcomes='for ((round = 1; round <= claim_rounds; round++)); do
  printf "%s %s %s\n" "$(find "$(claims_number_file "$round" outcome)" -maxdepth 0 -printf %y)" "$round" "$(cat "$(claims_number_file "$round" claim)")"
done'
# What was done, with who had the number: the same three words as a mount says of each.
awk '$1 == "took" { who[$2] = $3 } $1 != "took" { did[$2] = did[$2] $1 } END { for (round in who) print did[round], round, who[round] }' \
  "$work/claim-sides/said" | sort -k 2n >"$work/claim-sides/done"
for side in one two three; do
  claim_proof "$side" "$claim_outcomes" >"$work/claim-sides/outcomes-$side"
  cmp -s "$work/claim-sides/done" "$work/claim-sides/outcomes-$side" ||
    fail "mount ${side} doesn't read what became of each number: $(diff "$work/claim-sides/done" "$work/claim-sides/outcomes-$side" | paste -sd ' ')"
done
((claim_flushed >= 3 * claim_rounds)) ||
  fail "of ${claim_rounds} claims, each written, decided and flushed, the share's server was sent only ${claim_flushed} flushes."
rm -r "$work/claim-one/ekklesia-claims/claims-proof"
umount "$work/claim-one" "$work/claim-two" "$work/claim-three"
pass "two servers that want the same number at the same moment: one gets it, ${claim_rounds} times out of ${claim_rounds}; it counts or is given up ($(grep -c '^f' "$work/claim-sides/done") and $(grep -c '^d' "$work/claim-sides/done")), never both, and three mounts read the same"
rm -r "$work/claim-sides" "$work/claim-one" "$work/claim-two" "$work/claim-three"

# A night since: the tick runs it, under systemd, and records it; the next tick finds nothing due.
night_missed
systemctl start "${maintenance}.service" ||
  fail "the tick's run failed: $(journalctl -u "${maintenance}.service" --no-pager -o cat | tail -n 30)"
ticked="$(sed -n 's/^run=//p' "$status_file")"
[[ "$ticked" != "$before" ]] && grep -qx 'result=succeeded' "$status_file" ||
  fail "the tick did not run the night's backup: $(cat "$status_file")"
[[ "$(slot backup)" == "$now_slot" && "$(field certificates-day)" == "$now_slot" ]] ||
  fail "the tick did not record the night it ran: $(cat "$slot_file")"
journalctl -u "${maintenance}.service" --no-pager -o cat | grep -q "Backed up: run ${ticked}, complete and checked" ||
  fail "the tick's journal does not say what it backed up."
systemctl start "${maintenance}.service" || fail "a second tick failed."
[[ "$(sed -n 's/^run=//p' "$status_file")" == "$ticked" ]] || fail "a second tick ran the night again."
pass "a tick runs the night's backup under systemd and records the night; the next tick finds nothing due"

# "Back up now" (ADR 0167 §13): what the API puts in `asked` has the path unit start the same service at once.
# Two people ask at the same moment, and a third while that backup runs: it is one backup.
requests="$work/ekklesia-backup-share/service/backup-requests"
report="$work/ekklesia-backup-share/service/report/installation-report.json"
ask_for_a_backup() { install -o 1000 -g 1000 -m 600 /dev/null "$requests/asked/$1" || fail "a backup could not be asked for."; }
under_way() { jq -e '.backups.runs.startedAt' "$report" >/dev/null 2>&1; }
made() { journalctl -u "${maintenance}.service" --no-pager -o cat | grep -c '^Backed up: run '; }
systemctl is-enabled --quiet "${maintenance}.path" && systemctl is-active --quiet "${maintenance}.path" ||
  fail "what listens for the Dashboard's request is not enabled and active."
[[ "$(systemctl show -p FragmentPath --value "${maintenance}.path")" == "/etc/systemd/system/${maintenance}.path" &&
  "$(systemctl show -p StartLimitIntervalUSec --value "${maintenance}.service")" == 0 ]] ||
  fail "the path unit is not the installation's alone, or its service could be asked for too often to start."
[[ -f "$requests/told/ready" && "$(stat -c '%a %u' -- "$requests/asked")" == "700 1000" &&
  "$(stat -c '%a %u:%g' -- "$requests/told")" == "750 0:1000" ]] ||
  fail "the Dashboard is not told that it can ask, or its directories are not as they should be."
# Counted, not by the time: the night's may have ended in the same second.
made_before="$(made)"
ask_for_a_backup one
ask_for_a_backup two
for _ in $(seq 1 600); do ! under_way || break; sleep 0.1; done
under_way || fail "the backup that was asked for did not start: $(journalctl -u "${maintenance}.service" --no-pager -o cat | tail -n 30)"
# In this order: at every moment one of the two says it.
for _ in $(seq 1 50); do [[ -e "$requests/told/request" ]] || break; sleep 0.1; done
[[ ! -e "$requests/told/request" ]] || fail "the request is still told of once its backup is under way."
ask_for_a_backup three
for _ in $(seq 1 1200); do
  under_way || [[ "$(systemctl show -p ActiveState --value "${maintenance}.service")" != inactive ]] || break
  sleep 0.1
done
asked_run="$(sed -n 's/^run=//p' "$status_file")"
[[ "$asked_run" != "$ticked" ]] && grep -qx 'result=succeeded' "$status_file" ||
  fail "the backup that was asked for was not made: $(cat "$status_file")"
[[ -z "$(ls -A "$requests/asked")" && ! -e "$requests/told/request" ]] || fail "a request is left after its backup."
# The path unit looks again once the service has ended.
sleep 2
made_now="$(($(made) - made_before))"
[[ "$made_now" == 1 && "$(sed -n 's/^run=//p' "$status_file")" == "$asked_run" ]] ||
  fail "three requests made ${made_now} backups, not one: $(journalctl -u "${maintenance}.service" --no-pager -o short-precise | tail -n 30)"
[[ "$(slot backup)" == "$now_slot" ]] || fail "what was asked for was taken for a night's: $(cat "$slot_file")"
ticked="$asked_run"
pass "what is asked for in the Dashboard starts the nightly's own service at once, three requests make one backup, and the night's still comes"

# While the instance's lock is held, a due tick does nothing, and leaves the night for the next tick.
night_missed
flock "$work/etc/.service.lock" systemctl start "${maintenance}.service" || fail "a tick while the lock was held failed."
[[ "$(sed -n 's/^run=//p' "$status_file")" == "$ticked" && "$(slot backup)" == "2000-01-01" ]] ||
  fail "a tick ran, or recorded the night, while the instance's lock was held."
journalctl -u "${maintenance}.service" --no-pager -o cat | grep -q "is busy" || fail "the busy tick did not say so."
# A night whose backup fails, and whose certificates need the operator, leaves the service failed, so
# systemd shows it. The CA's key is made unreadable: a key that is only absent is an offline CA, which
# needs no one until something is due.
installer service //127.0.0.1/backups "${installation}; compose stop postgres" >/dev/null 2>&1 || fail "PostgreSQL could not be stopped."
cp -p "$work/etc/service/tls/ca.key" "$work/ca.key.kept"
printf 'not a key\n' >"$work/etc/service/tls/ca.key"
sed -i 's/^certificates-day=.*/certificates-day=2000-01-01/' "$slot_file"
systemctl start "${maintenance}.service" && fail "a tick whose run failed succeeded."
systemctl is-failed --quiet "${maintenance}.service" || fail "the failed run did not leave the service failed."
grep -qx 'result=failed' "$status_file" && [[ "$(sed -n 's/^last-success=//p' "$status_file")" == "${ticked} "* ]] ||
  fail "the tick's failed run is not recorded, or lost the last success: $(cat "$status_file")"
failed_night="$(sed -n 's/^run=//p' "$status_file")"
[[ "$(field certificates-result)" == "${now_slot} needed" ]] ||
  fail "the tick did not record that the certificates need the operator: $(cat "$slot_file")"
pass "a tick does nothing while the instance's lock is held, and a failed night leaves the service failed"

# The next tick reruns neither, and succeeds, which clears the unit's failure: status still shows both.
systemctl start "${maintenance}.service" ||
  fail "the tick after a failed night failed: $(journalctl -u "${maintenance}.service" --no-pager -o cat | tail -n 30)"
! systemctl is-failed --quiet "${maintenance}.service" || fail "the tick after a failed night left the service failed."
[[ "$(sed -n 's/^run=//p' "$status_file")" == "$failed_night" ]] || fail "the next tick ran the night's backup again."
[[ "$(field certificates-result)" == "${now_slot} needed" ]] ||
  fail "the next tick ran the certificates again, or lost what they found: $(cat "$slot_file")"
output="$(installer service //127.0.0.1/backups "backup_runs_status" 2>&1)" || fail "status could not be read: ${output}"
[[ "$output" == *"last run            ${failed_night}, "*": FAILED: "* &&
  "$output" == *"certificates        checked after the backup of ${now_slot}: NEED THE OPERATOR"* ]] ||
  fail "status does not keep the failed night: ${output}"
mv "$work/ca.key.kept" "$work/etc/service/tls/ca.key"
pass "the next tick reruns nothing and clears the unit's failure, and status still shows the failed night"

# Removing them stops the timer and removes both units and the claim.
installer service //127.0.0.1/backups 'remove_maintenance_units' >/dev/null 2>&1 || fail "the timer could not be removed."
[[ ! -e "/etc/systemd/system/${maintenance}.timer" && ! -e "/etc/systemd/system/${maintenance}.service" &&
  ! -e "/etc/systemd/system/${maintenance}.path" && ! -e "$requests/told/ready" &&
  ! -e "$work/etc/service/backup/maintenance-units" && ! -e "$runner" ]] || fail "the timer's units, claim or runner remain."
[[ ! -e "/etc/systemd/system/${anchors_unit}.timer" && ! -e "/etc/systemd/system/${anchors_unit}.service" &&
  ! -e "$work/etc/service/backup/anchors-units" ]] || fail "the anchors' units or claim remain."
[[ ! -e "/etc/systemd/system/${claims_unit}.timer" && ! -e "/etc/systemd/system/${claims_unit}.service" &&
  ! -e "$work/etc/service/backup/claims-units" ]] || fail "the claims' units, or the record of them, remain."
! systemctl is-active --quiet "${maintenance}.timer" || fail "the removed timer is still active."
! systemctl is-active --quiet "${maintenance}.path" || fail "what listened for the Dashboard's request is still active."
! systemctl is-active --quiet "${anchors_unit}.timer" || fail "the removed anchors' timer is still active."
! systemctl is-active --quiet "${claims_unit}.timer" || fail "the removed claims' timer is still active."
pass "removing the timer stops it and removes its units and claim"

# 9. The weekly restore check (ADR 0102 §11, slice S6c), on demand. The newest complete run is the
# tick's, section 8's: its failed run after it made no manifest. The installation's own PostgreSQL
# is stopped (section 8), and stays so: the check never touches it.
installation_volume="$(docker volume inspect --format '{{.CreatedAt}}' ekklesia-service_postgres-data)"
output="$(bash "$installer" backup --check --answers "$work/service.answers" 2>&1)" ||
  fail "the restore check failed: ${output}"
grep -qx 'result=passed' "$check_status" && grep -qx "run=${ticked}" "$check_status" ||
  fail "the restore check is not recorded as passed for the newest complete run: $(cat "$check_status")"
[[ "$output" == *"Restore check passed: run ${ticked}'s dump restores as the owner role, the migration plan against it is empty."* ]] ||
  fail "the restore check did not say what it proved: ${output}"
# No audit worker has run yet, so the anchors repository holds no copy to compare with.
grep -qx 'anchors=none' "$check_status" && [[ "$output" == *"the anchors repository holds no copy yet"* ]] ||
  fail "the restore check compared the audit history with an anchors repository that holds nothing: $(cat "$check_status")"
[[ "$(sed -n 's/^last-pass=//p' "$check_status")" == "$(sed -n 's/^check=//p' "$check_status") "*" ${ticked}" ]] ||
  fail "the passing check is not the last pass."
check_label=label=com.docker.compose.project=ekklesia-service_check
[[ -z "$(docker ps --all --quiet --filter "$check_label")" && -z "$(docker volume ls --quiet --filter "$check_label")" &&
  -z "$(docker network ls --quiet --filter "$check_label")" ]] ||
  fail "the check's disposable PostgreSQL left a container, volume or network behind."
[[ -z "$(ls -A "$work/ekklesia-backup-share/service/backup-check")" ]] || fail "the check left its data behind."
[[ "$(docker volume inspect --format '{{.CreatedAt}}' ekklesia-service_postgres-data)" == "$installation_volume" &&
  -z "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service --filter label=com.docker.compose.service=postgres)" ]] ||
  fail "the check touched the installation's own PostgreSQL."
for key in S3_SECRET_KEY EKKLESIA_MIGRATION_DATABASE_URL; do
  value="$(cat "$work/etc/service/env/ekklesia.env" "$work/etc/service/env/migrations.env" | sed -n "s/^${key}=//p" | tail -n 1)"
  value="${value#*://}" value="${value#*:}" value="${value%%@*}"
  [[ -n "$value" && "$output" != *"$value"* ]] || fail "a credential (${key}) reached the check's output."
done
pass "the weekly restore check restores the newest complete run into a disposable PostgreSQL, finds its migration plan empty, records it, and leaves nothing behind"

# A project of the check's name that this installation did not make (review of #142): a container,
# a volume and a network carrying its Compose label and no installation id. The check refuses to start
# in it, removes none of it, and records the failure; the last pass stays the one above.
last_pass="$(sed -n 's/^last-pass=//p' "$check_status")"
postgres_image="$(sed -n 's/^    image: \(postgres:.*\)$/\1/p' "$repository_root/deploy/compose.yaml" | head -n 1)"
[[ -n "$postgres_image" ]] || fail "the pinned PostgreSQL image is not in deploy/compose.yaml."
foreign_container="$(docker create --label "com.docker.compose.project=ekklesia-service_check" \
  --name ekklesia-test-foreign-check "$postgres_image" true)" || fail "the foreign container could not be made."
foreign_volume="$(docker volume create --label "com.docker.compose.project=ekklesia-service_check" \
  ekklesia-service_check_postgres-data)" || fail "the foreign volume could not be made."
foreign_network="$(docker network create --internal --label "com.docker.compose.project=ekklesia-service_check" \
  ekklesia-service_check_data)" || fail "the foreign network could not be made."
! output="$(bash "$installer" backup --check --answers "$work/service.answers" 2>&1)" ||
  fail "the restore check ran in a project this installation did not create: ${output}"
grep -qx 'result=failed' "$check_status" &&
  grep -q '^reason=a Docker \(container\|volume\|network\) of project ekklesia-service_check exists that this installation did not create' "$check_status" ||
  fail "the refused check is not recorded as such: $(cat "$check_status")"
[[ "$(sed -n 's/^last-pass=//p' "$check_status")" == "$last_pass" ]] || fail "the refused check changed the last pass."
[[ "$(docker ps --all --quiet --no-trunc --filter "$check_label")" == "$foreign_container" &&
  "$(docker volume ls --quiet --filter "$check_label")" == "$foreign_volume" &&
  "$(docker network ls --quiet --no-trunc --filter "$check_label")" == "$foreign_network" ]] ||
  fail "the refused check added to, or removed from, the project it did not create."
[[ -z "$(ls -A "$work/ekklesia-backup-share/service/backup-check")" ]] || fail "the refused check left data behind."
docker rm --force "$foreign_container" >/dev/null && docker volume rm "$foreign_volume" >/dev/null &&
  docker network rm "$foreign_network" >/dev/null || fail "the foreign project could not be removed."
pass "the weekly restore check never starts in, or removes, a project of its name this installation did not create"

# 10. A quiesced backup (ADR 0102 §5 step 4, §11; slice S6c). The installation's API and audit worker
# run, as the install run's steps start them; the run stops both, and starts the same containers again.
# Section 6's signing key, handed to the image's user as create-audit-key.sh leaves one, with its
# public half beside it (SPKI PEM, mode 644): the anchors' check binds each copy to it (slice S7).
openssl pkey -in "$work/etc/service/audit-key/signing-key.pem" -pubout -out "$work/etc/service/audit-key/signing-key.pem.pub"
chown 1000:1000 "$work/etc/service/audit-key" "$work/etc/service/audit-key/signing-key.pem" \
  "$work/etc/service/audit-key/signing-key.pem.pub"
chmod 700 "$work/etc/service/audit-key"
chmod 600 "$work/etc/service/audit-key/signing-key.pem"
chmod 644 "$work/etc/service/audit-key/signing-key.pem.pub"
output="$(installer service //127.0.0.1/backups "${installation}
  add_backup_overlay
  for step in audit-key services; do
    run_step \"\$step\" \"as an install run makes it\"
  done" 2>&1)" || fail "the installation's API and audit worker were not started: ${output}"
service_container() {
  docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service --filter "label=com.docker.compose.service=$1"
}
checkpoints="$work/ekklesia-backup-share/service/audit/checkpoints.json"
for _ in $(seq 1 24); do
  [[ -f "$checkpoints" ]] && break
  sleep 5
done
[[ -f "$checkpoints" ]] || fail "the audit worker wrote no checkpoint."
api_container="$(service_container api)"
audit_container="$(service_container audit)"
[[ -n "$api_container" && -n "$audit_container" ]] || fail "the API or the audit worker is not running."
started_before="$(docker inspect --format '{{.State.StartedAt}}' "$api_container" "$audit_container")"
output="$(bash "$installer" backup --quiesced --answers "$work/service.answers" 2>&1)" ||
  fail "the quiesced backup failed: ${output}"
quiesced_run="$(sed -n 's/^run=//p' "$status_file")"
grep -qx 'kind=quiesced' "$status_file" && grep -qx 'result=succeeded' "$status_file" ||
  fail "the quiesced run is not recorded as one that succeeded: $(cat "$status_file")"
[[ "$output" == *"stopping the API (and every module with it)"*"stopping the audit worker"*"Backed up: run ${quiesced_run}, quiesced (every writer stopped), complete and checked"* ]] ||
  fail "the quiesced backup did not say what it stopped and what it took: ${output}"
[[ "$(service_container api)" == "$api_container" && "$(service_container audit)" == "$audit_container" ]] ||
  fail "the API and the audit worker are not the same containers, running, after the run."
[[ "$(docker inspect --format '{{.State.StartedAt}}' "$api_container" "$audit_container")" != "$started_before" ]] ||
  fail "the API and the audit worker were not stopped for the run."
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$api_container" "$audit_container")" == $'healthy\nhealthy' ]] ||
  fail "the API and the audit worker are not healthy after the run."
[[ ! -e "$work/ekklesia-backup-share/service/quiesced" ]] || fail "the record of what was stopped remains."
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
data dump "$(sed -n 's/^manifest=//p' "$status_file")" /manifest.json >"$work/quiesced.json"
jq -e --arg run "$quiesced_run" '.run == $run and .kind == "quiesced" and (.auditCheckpoints | test("^sha256:[0-9a-f]{64}$")) and
  (.anchors.snapshot | test("^[0-9a-f]{64}$")) and (.anchors.through | test("^[0-9]+$"))' \
  "$work/quiesced.json" >/dev/null || fail "the quiesced run's manifest does not say so: $(cat "$work/quiesced.json")"
data snapshots --json --tag "ekklesia-run=${quiesced_run}" |
  jq -e 'length == 3 and all(.[]; .tags | index("ekklesia-kind=quiesced"))' >/dev/null ||
  fail "the quiesced run's snapshots are not tagged with its kind."
umount -- "$work/read-only"
pass "a quiesced backup stops the API and the audit worker, takes the run, names the audit checkpoint it was taken at, and starts the same containers again, healthy"

# The fence (review of #143): a writer that starts while the run copies fails the run, however it
# started, and no manifest is written. Here the API is started by hand as soon as the run's own export
# of object storage starts: the writers are stopped by then, and the copy has begun.
export_started="$work/export-started"
: >"$export_started"
docker events --since "$(date +%s)" --until "$(($(date +%s) + 900))" --filter type=container --filter event=start \
  --filter label=com.docker.compose.project=ekklesia-service --filter label=com.docker.compose.service=backup-export \
  --format '{{.ID}}' >"$export_started" 2>/dev/null &
export_watch=$!
(
  for _ in $(seq 1 6000); do
    if [[ -s "$export_started" ]]; then
      docker start "$api_container" >/dev/null || exit 1
      exit 0
    fi
    sleep 0.1
  done
  exit 1
) &
api_starter=$!
! output="$(bash "$installer" backup --quiesced --answers "$work/service.answers" 2>&1)" ||
  fail "a quiesced backup during whose copy the API was started succeeded: ${output}"
wait "$api_starter" || fail "the run's export never started, or the API could not be started during the copy."
kill "$export_watch" 2>/dev/null || true
wait "$export_watch" 2>/dev/null || true
fenced_run="$(sed -n 's/^run=//p' "$status_file")"
[[ "$fenced_run" != "$quiesced_run" ]] && grep -qx 'kind=quiesced' "$status_file" && grep -qx 'result=failed' "$status_file" &&
  grep -q '^reason=a container of the installation (api) started while the quiesced backup copied it' "$status_file" ||
  fail "the run during whose copy the API started is not recorded as failed for it: $(cat "$status_file")"
[[ "$(sed -n 's/^last-success=//p' "$status_file")" == "${quiesced_run} "* ]] ||
  fail "the failed run changed the last successful one: $(cat "$status_file")"
installer service //127.0.0.1/backups "restic_run data snapshots --json --quiet --tag ekklesia-run=${fenced_run}" 2>/dev/null |
  jq -e 'length == 2 and all(.[]; (.tags | index("ekklesia-part=manifest")) == null)' >/dev/null ||
  fail "the run during whose copy the API started has a manifest, or not its two parts."
[[ "$(service_container api)" == "$api_container" && "$(service_container audit)" == "$audit_container" ]] ||
  fail "the API and the audit worker are not the same containers, running, after the fenced run."
for _ in $(seq 1 24); do
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$api_container" "$audit_container")" == $'healthy\nhealthy' ]] && break
  sleep 5
done
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$api_container" "$audit_container")" == $'healthy\nhealthy' ]] ||
  fail "the API and the audit worker are not healthy after the fenced run."
[[ ! -e "$work/ekklesia-backup-share/service/quiesced" ]] || fail "the fenced run's record of what was stopped remains."
pass "a writer started while a quiesced backup copies fails the run, which writes no manifest and starts the writers again"

# 11. Attended pruning (ADR 0102 §11, decision B4; slice S6c). The data repository holds this
# computer's complete runs of sections 7, 8 and 10, any parts section 8's failed run and section 10's
# fenced run left, and section 5's snapshot, which belongs to no run. Retention is set to one day, no
# weeks or months, so the plan keeps section 10's quiesced run alone, whatever the clock says.
prune_status="$work/ekklesia-backup-share/service/backup-prune-status"
sed -i 's/^keep-daily=.*/keep-daily=1/; s/^keep-weekly=.*/keep-weekly=0/; s/^keep-monthly=.*/keep-monthly=0/' \
  "$work/etc/service/backup/schedule"
grep -qx 'keep-daily=1' "$work/etc/service/backup/schedule" || fail "the schedule records no retention."
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
before="$(data snapshots --json)"
umount -- "$work/read-only"
runs_of() {
  jq '[.[] | (.tags // []) as $t | ($t[] | select(startswith("ekklesia-run=")) | ltrimstr("ekklesia-run=")) as $r |
    {run: $r, part: ([$t[] | select(startswith("ekklesia-part=")) | ltrimstr("ekklesia-part=")] | .[0])}] |
    group_by(.run) | map({run: .[0].run, parts: (map(.part) | unique | length)})'
}
older="$(runs_of <<<"$before" | jq --arg keep "$quiesced_run" '[.[] | select(.parts == 3 and .run != $keep)] | length')"
incomplete="$(runs_of <<<"$before" | jq '[.[] | select(.parts < 3)] | length')"
unowned="$(jq '[.[] | select((.tags // []) | any(startswith("ekklesia-run=")) | not)] | length' <<<"$before")"
((older >= 2 && unowned >= 1)) || fail "the repository does not hold the runs this section prunes: ${before}"
protected() {
  docker exec "${servers[0]}" sh -c 'cd /srv/backups/ekklesia-backups && find church-server-anchors church-server-keys -type f | sort | xargs sha256sum'
}
protected_before="$(protected)"
prune_attended='exec {operator_input}<"$work/prune-typed"; recovery_attended() { :; }; recovery_terminal_path="$work/prune-terminal"'
prune() { installer service //127.0.0.1/backups "${prune_attended}; command_maintenance_prune" 2>&1; }
count_now() {
  mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
    fail "the share could not be mounted read-only by hand."
  data snapshots --json | jq length
  umount -- "$work/read-only"
}

# R′ in place of R, and a plan not confirmed: nothing is removed.
printf '%s\n' "${values[1]}" service >"$work/prune-typed"
output="$(prune)" && fail "a prune with R′ in place of R succeeded."
[[ "$output" == *"R does not open the data repository on the share. Check it against record 1; nothing was pruned."* ]] ||
  fail "a prune with R′ was refused for another reason: ${output}"
printf '%s\n' "${values[0]}" no >"$work/prune-typed"
output="$(prune)" && fail "a prune that was not confirmed succeeded."
[[ "$output" == *"not confirmed; nothing was removed."* && "$output" == *"${quiesced_run}  daily"* ]] ||
  fail "an unconfirmed prune did not show its plan and stop: ${output}"
[[ "$(count_now)" == "$(jq length <<<"$before")" && ! -e "$prune_status" ]] || fail "a prune that was not confirmed removed something."
pass "a prune with R′ in place of R, or not confirmed, removes nothing"

# A live lock, as a restore reading the repository from another computer holds one: a restic of its
# own, in a container of its own, holds it on the share while its backup waits. `unlock` keeps it, and
# the prune removes nothing (review of #146).
data_repository="$service_point/ekklesia-backups/church-server/ekklesia"
lock_files() { find "$data_repository/locks" -type f -printf '%f\n' | sort; }
locks_before="$(lock_files)"
(printf '%s' "${values[0]}" | docker run --rm -i --name ekklesia-test-lock-holder --network none \
  --volume "$data_repository:/repository" "$restic_image" --no-cache --password-file /dev/stdin -r /repository \
  backup --host lock-holder --stdin-from-command --stdin-filename held -- sleep 600 >/dev/null 2>&1) &
holder=$!
held=""
for _ in $(seq 60); do
  held="$(comm -13 <(printf '%s\n' "$locks_before") <(lock_files) | sed '/^$/d')"
  [[ -z "$held" ]] || break
  sleep 1
done
[[ -n "$held" ]] || fail "the test's restic took no lock on the data repository."
printf '%s\n' "${values[0]}" service >"$work/prune-typed"
output="$(prune)" && fail "a prune succeeded while another restic held a lock on the repository."
[[ "$output" == *"the data repository is locked by another restic"*"nothing was pruned."* ]] ||
  fail "a prune beside a live lock was refused for another reason: ${output}"
[[ "$(count_now)" == "$(jq length <<<"$before")" && ! -e "$prune_status" ]] || fail "a prune beside a live lock removed something."
[[ -z "$(comm -23 <(printf '%s\n' "$held") <(lock_files))" ]] || fail "the prune removed a live lock."
docker rm --force ekklesia-test-lock-holder >/dev/null 2>&1 || true
wait "$holder" || true
# Its lock outlives it for 30 minutes, as a stopped restic's does; the test removes it by hand.
while read -r lock; do rm -f -- "$data_repository/locks/$lock"; done <<<"$held"
pass "a lock another restic holds is kept, and the prune removes nothing beside it"

# R, typed as a record shows it (groups of five, here in lowercase), and the instance's name.
printf '%s\n' "$(printf '%s' "${values[0]}" | tr '[:upper:]' '[:lower:]' | sed 's/...../&-/g; s/-$//')" service >"$work/prune-typed"
output="$(prune)" || fail "the prune failed: ${output}"
[[ "$output" == *"Pruned: 1 complete run(s) kept, ${older} older and ${incomplete} incomplete removed, and the data repository checked."* ]] ||
  fail "the prune did not say what it removed: ${output}"
grep -qx 'kept=1' "$prune_status" && grep -qx "removed=${older}" "$prune_status" && grep -qx "incomplete=${incomplete}" "$prune_status" ||
  fail "the prune is not recorded: $(cat "$prune_status")"
[[ ! -e "$work/ekklesia-backup-share/service/backup-prune/work" ]] || fail "the prune left its work directory behind."
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
after="$(data snapshots --json)"
[[ "$(runs_of <<<"$after" | jq -c 'map(.run)')" == "[\"${quiesced_run}\"]" &&
  "$(runs_of <<<"$after" | jq '.[0].parts')" == 3 ]] || fail "the prune did not leave the newest complete run alone, whole: ${after}"
[[ "$(jq '[.[] | select((.tags // []) | any(startswith("ekklesia-run=")) | not)] | length' <<<"$after")" == "$unowned" ]] ||
  fail "the prune removed a snapshot that belongs to no run."
# The status names the last run, section 10's fenced one, which wrote no manifest: the kept run's is
# found by its tags.
kept_manifest="$(jq -r --arg run "ekklesia-run=${quiesced_run}" \
  '[.[] | select((.tags // []) as $t | ($t | index($run)) and ($t | index("ekklesia-part=manifest"))) | .id] | first // empty' <<<"$after")"
[[ -n "$kept_manifest" ]] && data dump "$kept_manifest" /manifest.json >/dev/null || fail "the kept run's manifest cannot be read."
umount -- "$work/read-only"
[[ "$(protected)" == "$protected_before" ]] || fail "the prune changed the anchors or keys repository."
server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-service_backup --filter label=com.docker.compose.service=rest-server)"
for value in "${values[0]}" "$(printf '%s' "${values[0]}" | tr '[:upper:]' '[:lower:]')"; do
  [[ "$output" != *"$value"* && "$(docker logs "$server" 2>&1)" != *"$value"* ]] || fail "R reached the prune's output or the server's log."
done
pass "with R and the instance's name, a prune keeps the newest complete run, removes the others and the incomplete ones whole, prunes and checks, and leaves what belongs to no run and the anchors and keys repositories as they were"

# 12. Off-host anchors (ADR 0102 §14; slice S7). Section 10's quiesced run copied the checkpoint file it
# was taken at, and named the copy; a tick copies the file whenever it changed since, as it is, with
# the anchors credential alone. Read here with R′, from the share mounted read-only.
anchors_status="$work/ekklesia-backup-share/service/anchors-status"
anchors() { read_directly "${values[1]}" church-server-anchors/ekklesia "$@"; }
quiesced_anchor="$(jq -r '.anchors.snapshot' "$work/quiesced.json")"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
[[ "sha256:$(anchors dump "$quiesced_anchor" /audit/checkpoints.json | sha256sum | cut -c1-64)" == "$(jq -r '.auditCheckpoints' "$work/quiesced.json")" ]] ||
  fail "the anchors' copy the quiesced run names is not the checkpoint file it was taken at."
umount -- "$work/read-only"
output="$(bash "$installer" maintenance anchors --answers "$work/service.answers" 2>&1)" ||
  fail "an anchors tick failed: ${output}"
grep -qx 'result=succeeded' "$anchors_status" || fail "the anchors tick is not recorded as a copy: $(cat "$anchors_status")"
# Checked against the installation's own public key: the copy is bound to the installation its
# checkpoints were signed for.
grep -qxF "installation=$(jq -r '.installationId' "$checkpoints")" "$anchors_status" ||
  fail "the anchors copy is not bound to the installation its checkpoints name: $(cat "$anchors_status")"
copied="$(sed -n 's/^snapshot=//p' "$anchors_status")"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
[[ "sha256:$(anchors dump "$copied" /audit/checkpoints.json | sha256sum | cut -c1-64)" == "$(sed -n 's/^digest=//p' "$anchors_status")" ]] ||
  fail "the anchors' last copy is not the checkpoint file it recorded."
cmp -s <(anchors dump "$copied" /audit/signing-key.pub) "$work/ekklesia-backup-share/service/audit/signing-key.pub" ||
  fail "the anchors' copy does not hold the signing key's public half."
anchor_count="$(anchors snapshots --json | jq length)"
anchors snapshots --json | jq -e 'all(.[]; .hostname == "church-server" and (.tags | index("ekklesia-anchor")))' >/dev/null ||
  fail "an anchors snapshot is not this computer's, or not tagged as an anchor."
umount -- "$work/read-only"
# Unchanged since: the next tick copies nothing. (The audit worker may write a new checkpoint
# meanwhile; then the tick copies it, and records another digest.)
copied_digest="$(sed -n 's/^digest=//p' "$anchors_status")"
bash "$installer" maintenance anchors --answers "$work/service.answers" >/dev/null 2>&1 || fail "a second anchors tick failed."
if [[ "$(sed -n 's/^digest=//p' "$anchors_status")" == "$copied_digest" ]]; then
  mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
    fail "the share could not be mounted read-only by hand."
  [[ "$(anchors snapshots --json | jq length)" == "$anchor_count" ]] || fail "a tick copied an unchanged checkpoint file."
  umount -- "$work/read-only"
fi
pass "the quiesced run's anchors copy is the checkpoint file it was taken at; a tick copies the file as it is, with its public key, and nothing when it is unchanged"
[[ ! -e "$work/ekklesia-backup-share/service/anchors-staging" && ! -e "$work/ekklesia-backup-share/service/anchors-readback" ]] ||
  fail "an anchors copy left its staged or read-back file behind."
# A damaged checkpoint file whose newest checkpoint still reads (review of #147): Core's own reader, in
# the installation's image, refuses it; nothing is copied, and the last copy stands. Should the audit
# worker replace the file meanwhile, the tick rightly copies the worker's, and this proves nothing.
audit_file="$work/ekklesia-backup-share/service/audit/checkpoints.json"
cp -p -- "$audit_file" "$work/checkpoints.saved"
{ cat -- "$work/checkpoints.saved" && printf '{"checkpoints":[\n'; } >"$work/checkpoints.damaged"
last_success="$(sed -n 's/^last-success=//p' "$anchors_status")"
last_digest="$(sed -n 's/^digest=//p' "$anchors_status")"
cp -- "$work/checkpoints.damaged" "$audit_file"
tick_status=0
output="$(bash "$installer" maintenance anchors --answers "$work/service.answers" 2>&1)" || tick_status=$?
if cmp -s -- "$audit_file" "$work/checkpoints.damaged"; then
  ((tick_status == 1)) || fail "an anchors tick copied a damaged checkpoint file: ${output}"
  [[ "$output" == *"the platform's checkpoint reader refused the checkpoint file (anchor-file-invalid); nothing was copied, and the last copy stands."* ]] ||
    fail "an anchors tick did not say why the damaged checkpoint file was not copied: ${output}"
  grep -qx 'result=failed' "$anchors_status" && grep -qxF "last-success=${last_success}" "$anchors_status" &&
    grep -qxF "digest=${last_digest}" "$anchors_status" ||
    fail "the refused copy did not keep the last copy: $(cat "$anchors_status")"
  mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
    fail "the share could not be mounted read-only by hand."
  [[ "$(anchors snapshots --json | jq length)" == "$anchor_count" ]] || fail "a damaged checkpoint file reached the anchors repository."
  umount -- "$work/read-only"
  cp -- "$work/checkpoints.saved" "$audit_file"
  bash "$installer" maintenance anchors --answers "$work/service.answers" >/dev/null 2>&1 ||
    fail "an anchors tick after the checkpoint file was whole again failed: $(cat "$anchors_status")"
  grep -qx 'result=succeeded' "$anchors_status" || fail "the whole file again was not copied: $(cat "$anchors_status")"
  pass "a damaged checkpoint file whose newest checkpoint still reads is refused by Core's reader in the installation's image: nothing copied, the last copy kept, and the whole file copied again"
fi
rm -f -- "$work/checkpoints.saved" "$work/checkpoints.damaged"

# S7's acceptance: after a restore, the audit history checked against the anchors is *verified* when
# nothing was checkpointed after the backup, and the expected *truncation* when something was. The
# weekly check restores the newest complete run, section 10's quiesced one (section 11 kept it), and
# compares it with the anchors repository's newest copy and the run's own.
quiesced_digest="$(jq -r '.auditCheckpoints' "$work/quiesced.json")"
expected=verified
[[ "$(sed -n 's/^digest=//p' "$anchors_status")" == "$quiesced_digest" ]] || expected=expected-truncation
output="$(bash "$installer" backup --check --answers "$work/service.answers" 2>&1)" ||
  fail "the restore check against the anchors failed: ${output}"
grep -qx "run=${quiesced_run}" "$check_status" && grep -qx "anchors=${expected}" "$check_status" ||
  fail "the restore check did not find the quiesced run ${expected} by the anchors: $(cat "$check_status")"
if [[ "$expected" == verified ]]; then
  [[ "$output" == *"VERIFIED. The anchors given agree with every link through sequence"* &&
    "$output" == *"and the anchors repository verifies its audit history."* ]] ||
    fail "the restore check did not say the anchors verify the quiesced run: ${output}"
  # Something written after the backup: an export records itself. Sealed by the API within seconds,
  # it is checkpointed when the audit worker stops or starts; the next tick copies the new file.
  installer service //127.0.0.1/backups "${installation}
    compose run --rm --no-deps -T migrate node core/dist/cli/audit-export.js --out - --operator host-test >/dev/null" \
    >/dev/null 2>&1 || fail "an audit export could not be made after the quiesced run."
  for attempt in $(seq 1 12); do
    sleep 5
    ((attempt % 3 != 0)) || docker restart "$(service_container audit)" >/dev/null
    [[ "sha256:$(sha256sum <"$checkpoints" | cut -c1-64)" != "$quiesced_digest" ]] && break
  done
  [[ "sha256:$(sha256sum <"$checkpoints" | cut -c1-64)" != "$quiesced_digest" ]] ||
    fail "the audit worker checkpointed nothing written after the quiesced run."
  bash "$installer" maintenance anchors --answers "$work/service.answers" >/dev/null 2>&1 ||
    fail "the tick after the new checkpoint failed."
  [[ "$(sed -n 's/^digest=//p' "$anchors_status")" != "$quiesced_digest" ]] ||
    fail "the tick did not copy the new checkpoint file."
  output="$(bash "$installer" backup --check --answers "$work/service.answers" 2>&1)" ||
    fail "the restore check after the new checkpoint failed: ${output}"
  grep -qx "run=${quiesced_run}" "$check_status" && grep -qx 'anchors=expected-truncation' "$check_status" ||
    fail "the restore check did not find the expected truncation: $(cat "$check_status")"
fi
[[ "$output" == *"EXPECTED TRUNCATION. An anchor holds links "*", which the restored database lacks"* &&
  "$output" == *"and its audit history agrees with the anchors repository, which also holds what was written after it."* ]] ||
  fail "the restore check did not name the range the restore lost: ${output}"
[[ -z "$(ls -A "$work/ekklesia-backup-share/service/backup-check")" ]] || fail "the check left its anchors copies behind."
pass "the weekly check verifies the quiesced run by the anchors, and, once something is checkpointed after it, finds the expected truncation and names its range"

# make_kit <where it is killed, or nothing> <kit> <typed line>...: the installer's own `maintenance kit` on
# A, whose new kit is <kit>, its operator at a terminal stood in for by files.
make_kit() {
  printf '%s' "$2" >"$work/kit"
  printf '%s\n' "${@:3}" >"$work/kit-typed"
  installer service //127.0.0.1/backups 'exec {operator_input}<"$work/kit-typed"
    recovery_attended() { :; }; recovery_terminal_path="$work/kit-terminal"
    new_kit_code() { cat "$work/kit"; }
    '"$1"'
    command_maintenance_kit' 2>&1
}
# killed_after <function> [<when>]: for make_kit: that function as it is, then the run killed.
killed_after() {
  printf 'eval "original_$(declare -f %s)"\n%s() { original_%s "$@"; ! %s || kill -KILL "$$" "$BASHPID"; }\n' \
    "$1" "$1" "$1" "${2:-true}"
}
# interrupted_kit <make_kit's arguments>: that run, its output in `output`. It was killed there, and did not
# end by itself.
interrupted_kit() {
  local status=0
  output="$(when_unlocked make_kit "$@")" || status=$?
  ((status == 137)) || fail "the new kit was not interrupted where it should be (exit ${status}): ${output}"
}
kit_grouped() { kit_function 'kit_grouped "$kit_code"' "$1"; }

fi # starts from A

if runs_part proof; then

# 13. A restore's plan (ADR 0102 §15; slice S8-1). Two runs newer than the quiesced one are added
# through the service, neither complete: one with a database part alone, and one with all three parts
# whose manifest names a files snapshot that is not its own. Then the backup service is stopped: the
# plan reads the share alone, judging the runs in the pinned Node image as the prune does.
now="$(date -u +%Y%m%dT%H%M%SZ)"
partial="${now}-0000000a" broken="${now}-0000000b"
add_part() { # <run> <part> <file name>: standard input, as a snapshot of the run's part
  installer service //127.0.0.1/backups "restic_run data backup --json --host church-server --tag ekklesia-run=$1 \
    --tag ekklesia-kind=online --tag ekklesia-part=$2 --stdin --stdin-filename $3" 2>/dev/null |
    sed -n 's/^{"message_type":"summary",.*"snapshot_id":"\([0-9a-f]\{64\}\)".*/\1/p'
}
[[ -n "$(printf 'not a dump' | add_part "$partial" database database.dump)" ]] || fail "a partial run could not be added."
missing_files="$(printf '0%.0s' $(seq 64))"
broken_database="$(printf 'not a dump' | add_part "$broken" database database.dump)"
[[ -n "$broken_database" ]] || fail "a run's database part could not be added."
[[ -n "$(printf 'not its files' | add_part "$broken" files files)" ]] || fail "a run's files part could not be added."
printf '{"format":1,"run":"%s","kind":"online","installation":"0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b","instance":"service","composition":{"kind":"development","version":"","revision":"%s"},"startedAt":"2026-12-08T00:00:00Z","completedAt":"2026-12-08T00:01:00Z","parts":[{"part":"database","snapshot":"%s","holds":["database.dump"],"checks":[{"check":"pg_restore --list","entries":1}]},{"part":"files","snapshot":"%s","holds":["objects","configuration","modules"],"checks":[{"check":"files staged and backed up","files":1}],"mail":"none"}]}\n' \
  "$broken" "$(printf 'a%.0s' $(seq 40))" "$broken_database" "$missing_files" |
  add_part "$broken" manifest manifest.json | grep -q . || fail "a broken run's manifest could not be added."
stop_service ekklesia-service_backup rest-server "the backup service"
printf 'INSTANCE=restored\nETC_ROOT=%s\nSTATE_ROOT=%s\nRESTORE_SHARE=//127.0.0.1/backups\nRESTORE_SHARE_CREDENTIALS=%s\nRESTORE_COMPUTER=church-server\n' \
  "$work/etc" "$work/ekklesia-backup-share" "$work/share.credentials" >"$work/restore.answers"
restore_point="$work/ekklesia-backup-share/.restore/restored"
# The real command, its operator at a terminal stood in for by files: what they type, and the terminal.
plan() {
  bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
    recovery_attended() { :; }; recovery_terminal_path="$3"; shift 3; main restore "$@"' bash \
    "$work/installer.sh" "$repository_root" "$work/restore-terminal" --mode proof --answers "$work/restore.answers" --plan "$@" \
    <"$work/restore-typed" 2>&1
}
restore_mounted() { awk -v point="$restore_point" '$5 == point { line = $6 " " $0 } END { print line }' /proc/self/mountinfo; }

# Interrupted once the share is mounted: it is the share, read-only, sealed, and refuses a write.
printf '%s\n' "${values[0]}" "${values[1]}" >"$work/restore-typed"
output="$(EKKLESIA_INSTALL_FAULT=restore:mounted plan)" && fail "the interrupted plan did not stop: ${output}"
mounted="$(restore_mounted)"
[[ "$mounted" == ro,* && "$mounted" == *" - cifs //127.0.0.1/backups "* && ",${mounted##* }," == *,seal,* ]] ||
  fail "the restore's mount is not the share, read-only and sealed: ${mounted:-nothing mounted}"
touch "$restore_point/written" 2>/dev/null && fail "the restore's mount of the share accepted a write."
[[ -f "$restore_point/ekklesia-backups/church-server/ekklesia/config" ]] || fail "the share's repositories are not there."
pass "a restore mounts the share itself, read-only with encryption required, and nothing can be written through it"

output="$(plan)" || fail "the restore's plan failed: ${output}"
[[ "$output" == *"The share is still mounted, read-only, at ${restore_point} by a restore that was interrupted; it is unmounted first."* ]] ||
  fail "the plan did not unmount the interrupted one's mount first: ${output}"
[[ "$output" == *"Restore plan, proof mode, for instance restored: computer church-server's backups on //127.0.0.1/backups."* &&
  "$output" == *"  Run          ${quiesced_run}, quiesced: "* &&
  "$output" == *"  Passed over  ${broken}: its manifest does not name this run's own snapshots"* &&
  "$output" == *"  Passed over  ${partial}: a part is missing"* &&
  "$output" == *"the run's own copy (${quiesced_anchor:0:8}, through link "*") is there"* &&
  "$output" == *"Restore plan: run ${quiesced_run}" ]] || fail "the plan did not choose the newest complete run, or say why newer ones were passed over: ${output}"
[[ "$(jq '.parts[0].checks[0].entries' "$work/quiesced.json")" -gt 0 &&
  "$output" == *"its dump read whole, $(jq '.parts[0].checks[0].entries' "$work/quiesced.json") entries, as its manifest counted"* &&
  "$output" == *"$(jq '.parts[1].checks[0].files' "$work/quiesced.json") files (objects, configuration and module storage), as its manifest counted"* ]] ||
  fail "the plan did not read the run's parts and find them as its manifest counted: ${output}"
[[ -z "$(restore_mounted)" && ! -e "$restore_point" && ! -e "$work/etc/restored" && ! -e "$work/ekklesia-backup-share/restored" ]] ||
  fail "the plan left the share mounted, or made something of the new instance."
for value in "${values[0]}" "${values[1]}"; do
  [[ "$output" != *"$value"* ]] || fail "R or R′ reached the plan's output."
done
grep -q "Type R′, the anchors repository's recovery key, from recovery record 1" "$work/restore-terminal" ||
  fail "the plan did not ask for R′ at the terminal."
pass "with the backup service stopped, a restore's plan reads the share directly, takes the newest complete run, says why the newer ones are not, and unmounts the share"

output="$(plan --run "$broken")" && fail "a plan of an incomplete run succeeded."
[[ "$output" == *"run ${broken} is not a restore source: its manifest does not name this run's own snapshots. Nothing was changed."* ]] ||
  fail "a plan of an incomplete run was refused for another reason: ${output}"
printf '%s\n' "${values[1]}" "${values[1]}" >"$work/restore-typed"
output="$(plan)" && fail "a plan with R′ in place of R succeeded."
[[ "$output" == *"R does not open the data repository on the share."* ]] || fail "R′ in place of R was refused for another reason: ${output}"
[[ -z "$(restore_mounted)" && ! -e "$restore_point" ]] || fail "a refused plan left the share mounted."
pass "a plan refuses the incomplete run --run names, and R′ in place of R, and leaves the share unmounted"

# 14. A proof restore's steps 1 to 6 (ADR 0102 §15; slice S8-2b), with the backup service still
# stopped: section 10's quiesced run, made instance `restored` (B) from the share alone, by the real
# command, beside the installation it was taken from (A, `service`). B's image stands in for the build
# an install run makes, which section 7 proves: A's, built from this commit, labelled as a build labels
# B's composition and installation (the run's), so the image step verifies it and builds nothing.
restored_image="ekklesia-restored:development-0f3c2a1b"
printf 'FROM %s\n' "$ekklesia_image" | docker build --quiet --label "org.ekklesia.install.id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b" \
  --label org.ekklesia.install.instance=restored --label org.ekklesia.install.project=ekklesia-restored \
  --label org.ekklesia.build=development --label org.opencontainers.image.version= \
  --label "org.opencontainers.image.revision=$(git -c safe.directory="$repository_root" -C "$repository_root" rev-parse HEAD)" \
  --tag "$restored_image" - >/dev/null || fail "B's image could not be labelled."
printf 'HOSTNAME=proof.example.org\nSTORAGE_HOSTNAME=storage.proof.example.org\n' >>"$work/restore.answers"
restore() {
  bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
    recovery_attended() { :; }; recovery_terminal_path="$3"; shift 3; main restore "$@"' bash \
    "$work/installer.sh" "$repository_root" "$work/restore-terminal" --mode proof --answers "$work/restore.answers" "$@" \
    <"$work/restore-typed" 2>&1
}
restored_record="$work/ekklesia-backup-share/restored/restore"
a_postgres="$(service_container postgres)"
restore_started="$(date +%s)"

# R, R′ and K, and a line that is not the key's: the keys repository's copy is read with K, and its
# fingerprint refused before anything of B is composed (§15 step 4).
wrong_line="ekklesia-audit-key-v1 $(openssl rand -hex 32)"
printf '%s\n' "${values[0]}" "${values[1]}" "${values[3]}" "$wrong_line" >"$work/restore-typed"
output="$(restore)" && fail "a restore went on with a line that is not the signing key's: ${output}"
[[ "$output" == *"==> [7/19] restore-audit-key: the keys repository's copy of the audit signing key, read with K and proved by its fingerprint"* &&
  "$output" == *"has fingerprint $(cut -d ' ' -f 2 <<<"$audit_key_line"), not $(cut -d ' ' -f 2 <<<"$wrong_line"), the one in the line typed."* ]] ||
  fail "the restore did not refuse the keys repository's copy against the line typed: ${output}"
grep -qx 'result=in-progress' "$restored_record" && [[ ! -e "$work/etc/restored/isolation.yaml" ]] &&
  [[ ! -e "$work/ekklesia-backup-share/restored/restore-key" ]] ||
  fail "the refused key left more than an interrupted restore: $(cat "$restored_record" 2>&1)"
pass "a restore reads the keys repository's copy of the signing key with K and refuses it against a line that is not its own, before anything of B is composed"
printf '%s\n' "${values[0]}" "${values[1]}" "${values[3]}" "$audit_key_line" >"$work/restore-typed"

# Interrupted just after the dump's transaction committed, before anything the installer writes after
# it: recorded as in progress, the database itself recording the dump, and refused by install.
output="$(EKKLESIA_INSTALL_FAULT=restore-database:committed restore)" && fail "the interrupted restore did not stop: ${output}"
grep -qx 'result=in-progress' "$restored_record" && grep -qx "run=${quiesced_run}" "$restored_record" &&
  grep -qx 'mode=proof' "$restored_record" || fail "the interrupted restore is not recorded as in progress: $(cat "$restored_record" 2>&1)"
[[ "$output" == *"==> [12/19] restore-database: run ${quiesced_run}'s database, as the owner role; then the roles again"* ]] ||
  fail "the interrupted restore did not restore the database first: ${output}"
b_postgres="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-restored --filter label=com.docker.compose.service=postgres)"
restore_mark="$(docker exec "$b_postgres" sh -c 'psql --no-psqlrc -Atq --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --command "SELECT obj_description(to_regnamespace('"'"'public'"'"'), '"'"'pg_namespace'"'"')"' 2>&1)"
[[ "$restore_mark" == "ekklesia-restore:${quiesced_run}:$(jq -r '.parts[0].snapshot' "$work/quiesced.json")" ]] ||
  fail "B's database does not record the committed dump: ${restore_mark}"
output="$(bash "$installer" install --answers "$work/restore.answers" 2>&1)" && fail "install took an instance being restored."
[[ "$output" == *"instance restored is being restored from run ${quiesced_run}, and that restore was interrupted"* ]] ||
  fail "install refused the instance being restored for another reason: ${output}"

# Continued, and interrupted again once its objects are in: the dump is not restored a second time.
output="$(EKKLESIA_INSTALL_FAULT=migrations:before restore)" && fail "the continued restore did not stop: ${output}"
for expected in "The share is still mounted, read-only, at ${restore_point} by a restore that was interrupted; it is unmounted first." \
  "an interrupted restore left ${work}/ekklesia-backup-share/.restore/restored.files" \
  "continuing its proof restore from run ${quiesced_run}" \
  "Run ${quiesced_run}'s dump is in the database already: its transaction committed before the restore was interrupted, so it is not restored again." \
  "==> [13/19] restore-objects: run ${quiesced_run}'s objects, into the new object storage"; do
  [[ "$output" == *"$expected"* ]] || fail "the restore continued after the dump committed did not say: ${expected}: ${output}"
done

# Continued, from the same run, every finished step verified again, the objects read back from object
# storage itself; checked against every anchor, and interrupted once more before anything starts.
output="$(EKKLESIA_INSTALL_FAULT=services:before restore)" && fail "the restore did not stop before its services: ${output}"
for expected in "restore-database: done, and verified again" "restore-objects: done, and verified again" \
  "The migration plan against the restored database is empty: nothing to migrate." \
  "==> [16/19] restore-anchors: every copy in the anchors repository, read with R′" \
  "==> [17/19] restore-check: run ${quiesced_run}'s audit history, against every anchors copy, before anything starts" \
  "EXPECTED TRUNCATION. An anchor holds links " "restore gap(s) in the audit service, as restored-from-backup"; do
  [[ "$output" == *"$expected"* ]] || fail "the continued restore did not say: ${expected}: ${output}"
done
grep -q "^Object storage holds exactly the backup's " "$work/ekklesia-backup-share/restored/logs/restore-objects-check.log" ||
  fail "the continued restore did not read the objects back: $(cat "$work/ekklesia-backup-share/restored/logs/restore-objects-check.log" 2>&1)"

# The check is bound to the evidence it read: one copy's bytes changed since, the restore stops before
# anything starts; the same bytes back, it continues from its check.
restored_anchors="$work/ekklesia-backup-share/restored/restore-anchors"
read -r first_copy _ <"$restored_anchors/copies"
cp -p -- "$restored_anchors/${first_copy}.json" "$work/kept-copy.json"
printf ' ' >>"$restored_anchors/${first_copy}.json"
output="$(restore)" && fail "the restore continued over anchors evidence that changed after its check: ${output}"
[[ "$output" == *"no longer match the record of what was read from the share"* ]] ||
  fail "the restore over changed anchors evidence was refused for another reason: ${output}"
[[ -z "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-restored --filter label=com.docker.compose.service=api)" ]] ||
  fail "B's API was started over changed anchors evidence."
cp -p -- "$work/kept-copy.json" "$restored_anchors/${first_copy}.json"

# Continued to the end: the check verified again against the same evidence, then started isolated.
output="$(restore)" || fail "the interrupted restore could not be continued: ${output}"
for expected in "restore-anchors: done, and verified again" "restore-check: done, and verified again" \
  "==> [18/19] services: starting every service, isolated" "Result: READY" \
  "A proof restore never leaves isolation" "Proved: run ${quiesced_run}"; do
  [[ "$output" == *"$expected"* ]] || fail "the continued restore did not say: ${expected}: ${output}"
done
say_time=$(($(date +%s) - restore_started))
grep -qx 'result=proved' "$restored_record" && grep -qx 'checked=expected-truncation' "$restored_record" &&
  grep -qx 'wipe=once the proof is accepted: ekklesia-install discard --instance restored' "$restored_record" ||
  fail "the restore is not recorded as proved, by the expected truncation: $(cat "$restored_record")"
[[ -z "$(restore_mounted)" && ! -e "$work/ekklesia-backup-share/.restore" ]] ||
  fail "the restore left the share mounted, or what it staged."
for value in "${values[0]}" "${values[1]}" "${values[3]}" "$audit_key_body"; do
  [[ "$output" != *"$value"* ]] || fail "R, R′, K or the signing key reached the restore's output."
  ! grep -rqF -- "$value" "$work/etc/restored" "$work/ekklesia-backup-share/restored" ||
    fail "R, R′, K or the signing key was written to B's files."
done
grep -qx "fingerprint=$(cut -d ' ' -f 2 <<<"$audit_key_line")" "$work/ekklesia-backup-share/restored/restore-key" &&
  grep -qx "key=$(cut -d ' ' -f 2 <<<"$audit_key_line")" "$restored_record" ||
  fail "the signing key's proof is not recorded with its fingerprint."
pass "a proof restore interrupted just after its dump committed is recorded as in progress, its database recording the dump, and refused by install; run again, it does not restore the dump twice; interrupted once more and continued, it verifies what it had done, the objects read back from object storage, checks every anchor, finds the expected truncation and acknowledges it; over a copy changed after its check it stops before anything starts; with the copy as checked, it starts isolated with the signing key's copy proved by its fingerprint, Doctor READY, and leaves no mount or staged file (${say_time} s)"

# Every anchors copy, as the share held them, checked; each gap acknowledged where only the audit
# service writes, checked against its anchor.
restored_state="$work/ekklesia-backup-share/restored"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" ||
  fail "the share could not be mounted read-only by hand."
copies="$(anchors snapshots --json | jq length)"
umount -- "$work/read-only"
[[ "$(wc -l <"$restored_state/restore-anchors/copies")" -ge 2 && "$(wc -l <"$restored_state/restore-anchors/copies")" -le "$copies" ]] &&
  grep -qx "anchors=$(wc -l <"$restored_state/restore-anchors/copies")" "$restored_record" ||
  fail "B was not checked against every anchors copy the share held ($copies now): $(cat "$restored_record")"
while read -r id digest; do
  [[ "sha256:$(sha256sum <"$restored_state/restore-anchors/${id}.json" | cut -d ' ' -f 1)" == "$digest" ]] ||
    fail "anchors copy ${id:0:12} was not kept with B as its inventory records."
done <"$restored_state/restore-anchors/copies"
grep -qx "evidence=sha256:$(sha256sum <"$restored_state/restore-anchors/copies" | cut -d ' ' -f 1)" "$restored_state/restore-check" ||
  fail "B's check is not bound to the anchors inventory it read: $(cat "$restored_state/restore-check")"
gaps="$(sed -n 's/^gaps=//p' "$restored_state/restore-check")"
[[ "$gaps" -ge 1 && "$(find "$restored_state/audit/acknowledged" -type f | wc -l)" -ge "$gaps" ]] ||
  fail "B's restore gaps were not acknowledged in its audit directory: $(cat "$restored_state/restore-check")"
pass "B was checked against every anchors copy the share held, kept with it as its inventory records, the check bound to that inventory, and each of its ${gaps} restore gap(s) acknowledged in its audit service"

# B is the run's: its credentials and trust, its own host names, its records, its module storage.
restored_etc="$work/etc/restored"
for key in DATABASE_URL EKKLESIA_IDENTITY_SECRET S3_ACCESS_KEY S3_SECRET_KEY S3_BUCKET_PREFIX; do
  [[ "$(sed -n "s/^${key}=//p" "$restored_etc/env/ekklesia.env")" == "$(sed -n "s/^${key}=//p" "$work/etc/service/env/ekklesia.env")" ]] ||
    fail "B's ${key} is not the run's."
done
grep -qx 'EKKLESIA_IDENTITY_BASE_URL=https://proof.example.org' "$restored_etc/env/ekklesia.env" &&
  grep -qx 'S3_DELIVERY_ENDPOINT=https://storage.proof.example.org' "$restored_etc/env/ekklesia.env" ||
  fail "B does not have its own host names."
! grep -q '^POSTGRES_PASSWORD=' "$restored_etc/env/postgres.env" || fail "B's superuser password was not removed."
diff -r "$work/etc/service/tls" "$restored_etc/tls" >/dev/null || fail "B's CA and server certificates are not the run's."
cmp -s "$work/etc/service/composition" "$restored_etc/composition" && cmp -s "$work/etc/service/modules" "$restored_etc/modules" &&
  cmp -s "$work/etc/service/first-use" "$restored_etc/first-use" || fail "B's records are not the run's."
[[ -z "$(ls -A "$work/ekklesia-backup-share/restored/modules")" ]] || fail "B's module storage is not the run's (empty)."
[[ -z "$(ls -A "$restored_etc/audit-key")" && ! -e "$restored_etc/backup" && ! -e "$restored_etc/backup-storage.yaml" &&
  -z "$(ls -A "$restored_state/mail")" ]] ||
  fail "a proof restore restored the signing key, a backup's credentials, or Dashboard mail's settings."
[[ "$(service_container postgres)" == "$a_postgres" ]] || fail "the restore touched A's PostgreSQL."
pass "B holds the run's credentials, CA and records with its own host names, no superuser password, no signing key, mail settings or backup credentials; A is untouched"

# B runs isolated: every service, healthy, on internal networks alone, no port published; its API
# reaches nothing off this host; its audit worker has no key, and its checkpoints are unsigned.
restored_container() {
  docker ps --quiet --filter label=com.docker.compose.project=ekklesia-restored --filter "label=com.docker.compose.service=$1"
}
[[ "$(docker ps --filter label=com.docker.compose.project=ekklesia-restored --filter health=healthy --format '{{.Label "com.docker.compose.service"}}' | sort | tr '\n' ' ')" == "api audit object-storage postgres " ]] ||
  fail "B does not run every service, healthy."
networks="$(docker network ls --quiet --filter label=com.docker.compose.project=ekklesia-restored)"
[[ "$(wc -l <<<"$networks")" -ge 3 ]] || fail "B's networks are not all there."
for network in $networks; do
  [[ "$(docker network inspect --format '{{.Internal}}' "$network")" == true ]] ||
    fail "B's network $(docker network inspect --format '{{.Name}}' "$network") has a route off this host."
done
[[ -z "$(docker ps --filter label=com.docker.compose.project=ekklesia-restored --format '{{.Ports}}' | grep -E '[0-9]->' || true)" ]] ||
  fail "B publishes a port."
probe='const s = require("node:net").connect(443, "1.1.1.1"); s.on("connect", () => process.exit(0)); s.on("error", () => process.exit(1)); setTimeout(() => process.exit(1), 5000);'
docker exec "$(restored_container api)" node -e "$probe" 2>/dev/null && fail "B's API reached an address off this host."
[[ "$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$(restored_container audit)" | grep '^EKKLESIA_AUDIT_SIGNING_KEY_FILE=')" == "EKKLESIA_AUDIT_SIGNING_KEY_FILE=" ]] ||
  fail "B's audit worker was given a signing key."
# The worker's first checkpoint pass can come before its sealer sweeps the restore's records in, and
# then finds nothing newer than the run's last checkpoint: its next one is due 15 minutes after that
# checkpoint (a real run is older; this one is minutes old). Once the sealer runs, a stop's own pass
# checkpoints what is newer at once, so B's worker is restarted then, and the file is waited for.
waited=0
until docker logs "$(restored_container audit)" 2>&1 | grep -x 'Security audit sealing is running\.' >/dev/null; do
  ((waited++ < 60)) || fail "B's audit sealer did not run in 120 s: $(docker logs --tail 20 "$(restored_container audit)" 2>&1)"
  sleep 2
done
docker restart --time 60 "$(restored_container audit)" >/dev/null || fail "B's audit worker could not be restarted."
waited=0
until [[ -s "$restored_state/audit/checkpoints.json" ]]; do
  ((waited++ < 60)) || fail "B's audit worker wrote no checkpoint file in 120 s: $(docker logs --tail 20 "$(restored_container audit)" 2>&1)"
  sleep 2
done
jq -e '(.checkpoints | length) > 0 and all(.checkpoints[]; .keyId == null and .signature == null) and .signingKeys == []' \
  "$restored_state/audit/checkpoints.json" >/dev/null || fail "B's audit worker signed a checkpoint, or wrote none."
output="$(bash "$installer" status --answers "$work/restore.answers" 2>&1)" || fail "status of B failed: ${output}"
[[ "$output" == *"Restore:       proof restore of run ${quiesced_run}: proved "*", checked expected-truncation against "*"; isolated for good."* &&
  "$output" == *"isolation.yaml"* ]] || fail "status does not show B's proof, or its isolation: ${output}"
pass "B runs every service healthy, isolated: internal networks alone, no port, its API reaching nothing off this host, its audit worker without a key"

# B's database has A's migration history, as the run held it; its object storage every object the run
# holds, read back through B's own identity.
ledger() {
  installer "$1" later "${installation}
    read -r owner name <<<\"\$(owner_role_and_database)\"
    compose exec -T postgres psql --no-psqlrc --tuples-only --no-align --username \"\$owner\" --dbname \"\$name\" \
      --command 'SELECT * FROM public.ekklesia_core_migrations ORDER BY 1'"
}
a_ledger="$(ledger service 2>&1)" && b_ledger="$(ledger restored 2>&1)" || fail "the migration histories could not be read: ${a_ledger} ${b_ledger:-}"
[[ -n "$a_ledger" && "$a_ledger" == "$b_ledger" ]] || fail "B's migration history is not A's."
install -d -m 700 -o 1000 -g 1000 "$work/restored-export"
sed -n 's/^S3_ACCESS_KEY=//p; s/^S3_SECRET_KEY=//p' "$restored_etc/env/ekklesia.env" >"$work/restored-storage.credentials"
chown 1000:1000 "$work/restored-storage.credentials"
chmod 400 "$work/restored-storage.credentials"
docker run --rm --network ekklesia-restored_storage --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --env-file "$restored_etc/env/ekklesia.env" --env NODE_EXTRA_CA_CERTS=/run/ekklesia/tls/ca.crt \
  --env EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE=/run/ekklesia/backup/credentials \
  --volume "$restored_etc/tls/ca.crt:/run/ekklesia/tls/ca.crt:ro" \
  --volume "$work/restored-storage.credentials:/run/ekklesia/backup/credentials:ro" \
  --volume "$work/restored-export:/export" --entrypoint node "$restored_image" core/dist/cli/storage-export.js --to /export \
  >"$work/restored-export.log" 2>&1 || fail "B's object storage could not be read back: $(cat "$work/restored-export.log")"
diff <(jq -c '[.bucket, .key, .size, .sha256]' "$work/seeded.jsonl" | grep -v '"elsewhere-proof"' | sort) \
  <(jq -c '[.bucket, .key, .size, .sha256]' "$work/restored-export/objects.jsonl" | sort) >/dev/null ||
  fail "B's object storage does not hold the run's objects, and only those."
line="$(jq -c 'select(.key == "minutes/2026/annual-meeting.txt")' "$work/restored-export/objects.jsonl")"
[[ "$(cat "$work/restored-export/$(jq -r .file <<<"$line")")" == "Minutes of the meeting." &&
  "$(jq -r '.contentType + " " + .metadata["uploaded-by"]' <<<"$line")" == "text/plain; charset=utf-8 proof" ]] ||
  fail "an object, its content type or its metadata did not come back in B."
pass "B's database has A's migration history and an empty migration plan; its object storage holds every object the run holds, with its content type and metadata, read back through B's own identity"

# Proved: never restored again, never installed; discard removes it, Accounts and all, and nothing of
# A's.
output="$(restore)" && fail "a restored instance was restored again."
[[ "$output" == *"instance restored was already restored from run ${quiesced_run}; it is never restored again."* ]] ||
  fail "restoring the restored instance again was refused for another reason: ${output}"
output="$(bash "$installer" install --answers "$work/restore.answers" 2>&1)" && fail "install took a restored instance."
[[ "$output" == *"instance restored is a proof restore of run ${quiesced_run}: it never leaves isolation"* ]] ||
  fail "install refused the restored instance for another reason: ${output}"
# B holds an Account, as a real installation's copy would: it is still discarded, being a proof's copy.
openssl rand -hex 16 | tr -d '\n' | installer restored later "${installation}
  add_isolation_overlay
  compose run --rm --no-deps -T migrate node core/dist/cli/create-initial-owner.js --email owner@example.org" \
  >"$work/restored-owner.log" 2>&1 || fail "an owner could not be created in B: $(tail -n 5 "$work/restored-owner.log")"
output="$(bash "$installer" discard --answers "$work/restore.answers" --confirm restored 2>&1)" ||
  fail "the proof restore could not be discarded: ${output}"
[[ "$output" == *"it is a proof restore's copy of run ${quiesced_run}, and is discarded with them."* ]] ||
  fail "discard did not say it removes the proof's copy with its Accounts: ${output}"
[[ -z "$(docker ps --all --quiet --filter label=com.docker.compose.project=ekklesia-restored)" &&
  -z "$(docker volume ls --quiet --filter label=com.docker.compose.project=ekklesia-restored)" &&
  -z "$(docker network ls --quiet --filter label=com.docker.compose.project=ekklesia-restored)" &&
  ! -e "$restored_etc" && ! -e "$restored_state" ]] || fail "discard left something of the proof restore."
[[ "$(service_container postgres)" == "$a_postgres" && -n "$(service_container api)" ]] ||
  fail "discarding the proof restore touched A."
pass "a proof restore is never restored again or installed; discard removes it, its data and Accounts, and leaves A untouched"

# A server lost while it makes a new recovery kit (ADR 0135 §7): A's `maintenance kit` is killed at each
# point the share is handed over at, and what is on the share then is restored on B's empty host by the
# real command, with nothing of A's but the share: a kit restores at every one of them.
installer service //127.0.0.1/backups 'backup_compose up --detach --wait --wait-timeout "$BACKUP_SERVICE_SECONDS" rest-server' >/dev/null 2>&1 ||
  fail "A's backup service could not be started again."
keys_share() { docker exec "${servers[0]}" sh -c 'cd /srv/backups/ekklesia-backups/church-server-keys && ls . kits' | tr '\n' ' '; }
discard_b() {
  output="$(bash "$installer" discard --answers "$work/restore.answers" --confirm restored 2>&1)" ||
    fail "the restore made to try a kit could not be discarded: ${output}"
}
# opened_by <kit> <number> <when>: B's restore with that kit goes past the signing key's proof, which is
# the last of what it reads with the kit's three keys; then it is stopped, and discarded.
opened_by() {
  printf '%s\n' "$(kit_grouped "$1")" >"$work/restore-typed"
  output="$(EKKLESIA_INSTALL_FAULT=restore-audit-key:after restore)" && fail "the restore with kit $2 did not stop, $3: ${output}"
  [[ "$output" == *"Recovery kit $2, made "*": its record on the share is this kit's."* &&
    "$output" == *"is the key recovery kit $2's record names"* && "$output" == *"fault injected at restore-audit-key:after"* ]] ||
    fail "recovery kit $2 does not restore from the share $3: ${output}"
  discard_b
}
# refused_with <kit> <text> <when>: B's restore with that kit is refused, and makes nothing.
refused_with() {
  printf '%s\n' "$(kit_grouped "$1")" >"$work/restore-typed"
  output="$(restore)" && fail "a kit that must not restore did, $3: ${output}"
  [[ "$output" == *"$2"* && ! -e "$restored_etc" ]] || fail "the kit was refused for another reason, or made something, $3: ${output}"
}
handover_started="$(date +%s)"
second_kit="$(kit_function new_kit_code)" third_kit="$(kit_function new_kit_code)"

interrupted_kit "$(killed_after kit_opens_everything)" "$second_kit" "" "$(kit_grouped "$second_kit")"
[[ "$(keys_share)" == ".: ekklesia ekklesia-2 kits  kits: kit-1 " ]] || fail "the interrupted kit left another keys directory: $(keys_share)"
opened_by "$kit" 1 "before the new kit's record is there"
refused_with "$second_kit" "this recovery kit was never finished" "before its record is there"

interrupted_kit "$(killed_after kit_record_keep)" "$second_kit" "$(kit_grouped "$second_kit")"
[[ "$(keys_share)" == ".: ekklesia ekklesia-2 kits  kits: kit-1 kit-2 " ]] || fail "the new kit's record is not on the share: $(keys_share)"
opened_by "$kit" 1 "once the new kit's record is there"
opened_by "$second_kit" 2 "once its record is there"
pass "a server lost before its new recovery kit's record is on the share is restored with the old kit, and once it is there, with either"

# Between the old kit's keys: it no longer opens the data repository, and still opens the anchors. With
# the new one the restore goes on to its end.
interrupted_kit "$(killed_after keys_restic '[[ "$3 ${4-}" == "key remove" ]]')" "$second_kit" "$(kit_grouped "$second_kit")"
refused_with "$kit" "this recovery kit does not open the data repository on the share" "once its data key was removed"
printf '%s\n' "$(kit_grouped "$second_kit")" >"$work/restore-typed"
output="$(restore)" || fail "the new kit does not restore while the old one is being removed: ${output}"
[[ "$output" == *"Recovery kit 2, made "* && "$output" == *"Proved: run ${quiesced_run}"* ]] || fail "the restore with the new kit was not proved: ${output}"
discard_b

# Its code lost, another takes its place, and is interrupted as well: the one it replaces still restores.
interrupted_kit "$(killed_after kit_record_keep)" "$third_kit" "" "" "$(kit_grouped "$third_kit")"
[[ "$(keys_share)" == ".: ekklesia ekklesia-2 ekklesia-3 kits  kits: kit-1 kit-2 kit-3 " ]] || fail "the third kit's record is not on the share: $(keys_share)"
opened_by "$second_kit" 2 "while another replaces it"
opened_by "$third_kit" 3 "once its record is there"
output="$(when_unlocked make_kit "" "$third_kit" "$(kit_grouped "$third_kit")")" || fail "the interrupted kit was not finished: ${output}"
[[ "$output" == *"Recovery kit 3 opens every backup."* && "$(keys_share)" == ".: ekklesia-3 kits  kits: kit-3 " ]] ||
  fail "the share holds more than the third kit's keys repository and record: $(keys_share): ${output}"
opened_by "$third_kit" 3 "alone"
refused_with "$second_kit" "is not one for the backups of computer church-server on that share" "once another replaced it"
kit="$third_kit" kit_number=3
kit_shown="$(kit_grouped "$kit")"
mapfile -t values < <(kit_values "$kit")
pass "a server lost while the old kit's keys are removed is restored whole with the new one, and one lost while another kit replaces an interrupted one with either; at the end one kit is left ($(($(date +%s) - handover_started)) s)"

fi # proof

if starts_from_a; then
# Removing the service and the mount leaves the repositories on the share. A's are section 15's fence's.
installer other //127.0.0.1/backups 'remove_backup_service && remove_backup_mount "$(recorded_backup unit)"' >/dev/null 2>&1 ||
  fail "instance other's backup service or mount could not be removed."
[[ -z "$(docker ps --all --quiet --filter label=com.docker.compose.project=ekklesia-other_backup)" ]] ||
  fail "the backup service's containers remain."
docker exec "${servers[0]}" test -f /srv/backups/ekklesia-backups/church-server/ekklesia/config ||
  fail "removing the service changed the share's repositories."
pass "removing the backup service and the mount leaves the repositories on the share"
fi # starts from A

if runs_part takeover; then

# 15. A takeover (ADR 0102 §15; slices S8-4b, S8-4b2 and S12-3), as disaster recovery. The old host (A)
# is fenced by the real command: every container of its own and of its backup service stopped, never
# removed; its timers removed; its share unmounted and the unit removed; backup and the anchors tick then
# refused. The share account's password is then changed on the share's server, with no connection of the
# old one left. Section 10's quiesced run then becomes instance `taken` (C) on another
# host, its own configuration and state roots, by the real commands: `restore --mode takeover` (the
# fencing confirmed, the recovery kit's code typed, and nothing else of the backups) checks it against
# every anchors copy, restores the live signing key and starts it isolated, verified; then `install` takes it over. It leaves
# isolation, and its backups continue in the run's repositories: this host's new keys added with the kit,
# which stays; the share's new password is shown, to write on it.
# The old host was making a new recovery kit when it was lost: its keys are in the repositories, and its
# keys repository on the share, but nothing names it there yet. The kit there was is the one that restores.
new_number=$((kit_number + 2))
unfinished_kit="$(kit_function new_kit_code)"
interrupted_kit "$(killed_after kit_opens_everything)" "$unfinished_kit" "" "$(kit_grouped "$unfinished_kit")"
docker exec "${servers[0]}" test -f "/srv/backups/ekklesia-backups/church-server-keys/ekklesia-$((kit_number + 1))/config" ||
  fail "the old host's new kit was interrupted before its keys repository was made: ${output}"
output="$(when_unlocked bash "$installer" fence --answers "$work/service.answers" --confirm service)" ||
  fail "the old host could not be fenced: ${output}"
[[ "$output" == *"Fenced: nothing of instance service runs, ticks or holds the backup share on this host."* ]] ||
  fail "fence did not say the old host is fenced: ${output}"
for fenced_project in ekklesia-service ekklesia-service_backup; do
  [[ -z "$(docker ps --quiet --filter "label=com.docker.compose.project=${fenced_project}")" ]] ||
    fail "the old host still runs a container of ${fenced_project}."
done
[[ -n "$(docker ps --all --quiet --filter label=com.docker.compose.project=ekklesia-service --filter label=com.docker.compose.service=postgres)" ]] ||
  fail "the fence removed the old host's database container; it only stops it."
for unit in "${maintenance}" "${anchors_unit}"; do
  [[ ! -e "/etc/systemd/system/${unit}.timer" && ! -e "/etc/systemd/system/${unit}.service" ]] &&
    ! systemctl is-active --quiet "${unit}.timer" || fail "the old host's ${unit}.timer still ticks."
done
[[ -z "$(findmnt -rn -o TARGET | grep -Fx -- "$work/ekklesia-backup-share/.backup/service" || true)" &&
  ! -e "$work/ekklesia-backup-share/.backup/service" ]] || fail "the old host still holds the share's mount point."
grep -qx 'state=fenced' "$work/ekklesia-backup-share/service/fenced" || fail "the old host is not recorded as fenced."
for command in backup "maintenance anchors"; do
  # shellcheck disable=SC2086
  output="$(bash "$installer" $command --answers "$work/service.answers" 2>&1)" && fail "${command} ran on the fenced old host."
  [[ "$output" == *"instance service is fenced (since "* ]] || fail "${command} did not refuse the fenced old host: ${output}"
done
new_password="$(openssl rand -hex 24)"
printf '%s\n%s\n' "$new_password" "$new_password" | docker exec -i "${servers[0]}" smbpasswd -s backup >/dev/null ||
  fail "the share account's password could not be changed."
printf 'username=backup\npassword=%s\n' "$new_password" >"$work/share-new.credentials"
chmod 600 "$work/share-new.credentials"
[[ -z "$(findmnt -rn -t cifs -o TARGET | grep -F -- "$work" || true)" ]] || fail "a connection to the share is still open."
if mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share.credentials" 2>/dev/null; then
  umount -- "$work/read-only"
  fail "the old password still opens the share."
fi
pass "fence stops the old host for good (every container stopped, none removed; timers removed; the share unmounted; backup and the anchors tick refused), and the share's password is changed, the old one refused"

taken_root="$work/new-host"
install -d -m 755 "$taken_root/etc" "$taken_root/state"
taken_image="ekklesia-taken:development-0f3c2a1b"
printf 'FROM %s\n' "$ekklesia_image" | docker build --quiet --label "org.ekklesia.install.id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b" \
  --label org.ekklesia.install.instance=taken --label org.ekklesia.install.project=ekklesia-taken \
  --label org.ekklesia.build=development --label org.opencontainers.image.version= \
  --label "org.opencontainers.image.revision=$(git -c safe.directory="$repository_root" -C "$repository_root" rev-parse HEAD)" \
  --tag "$taken_image" - >/dev/null || fail "C's image could not be labelled."
printf 'INSTANCE=taken\nETC_ROOT=%s\nSTATE_ROOT=%s\nRESTORE_SHARE=//127.0.0.1/backups\nRESTORE_SHARE_CREDENTIALS=%s\nRESTORE_COMPUTER=church-server\nHOSTNAME=ekklesia.example.org\nSTORAGE_HOSTNAME=storage.ekklesia.example.org\n' \
  "$taken_root/etc" "$taken_root/state" "$work/share-new.credentials" >"$work/taken.answers"
# on_new_host <command> <arguments...>: the real command on C's host, its operator at a terminal stood
# in for by files; a new kit is the one $work/taken-kit holds, while there is one.
on_new_host() {
  bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
    recovery_attended() { :; }; recovery_terminal_path="$3"
    test_kit="${3%-terminal}-kit"; [[ ! -f "$test_kit" ]] || new_kit_code() { cat -- "$test_kit"; }
    shift 3; main "$@"' bash "$work/installer.sh" "$repository_root" "$work/taken-terminal" "$@" \
    <"$work/taken-typed" 2>&1
}
taken_state="$taken_root/state/taken"
taken_etc="$taken_root/etc/taken"
printf '%s\n' "$kit_shown" taken >"$work/taken-typed"
takeover_started="$(date +%s)"
output="$(on_new_host restore --mode takeover --answers "$work/taken.answers")" || fail "the takeover restore failed: ${output}"
for expected in "A takeover makes this host the live installation" \
  "Recovery kit ${kit_number}, made " "is the key recovery kit ${kit_number}'s record names" \
  "[7/19] restore-audit-key: the keys repository's copy of the audit signing key, read with K, proved by its fingerprint, and restored" \
  "EXPECTED TRUNCATION. An anchor holds links " "==> [18/19] services: starting every service, isolated" "Result: READY" \
  "It stays isolated until you take it over" "Verified: run ${quiesced_run}"; do
  [[ "$output$(cat "$work/taken-terminal")" == *"$expected"* ]] || fail "the takeover restore did not say: ${expected}: ${output}"
done
[[ "$(grep -o 'Type [^(:]*' "$work/taken-terminal" | tr '\n' '|')" == "Type the code from the recovery kit |Type the instance's name, taken, to confirm the old host is fenced|" ]] ||
  fail "the takeover restore asked for more than the recovery kit's code and the fencing: $(grep -o 'Type [^:]*' "$work/taken-terminal")"
grep -qx 'mode=takeover' "$taken_state/restore" && grep -qx 'result=verified' "$taken_state/restore" &&
  grep -qx 'computer=church-server' "$taken_state/restore" && grep -qx "run=${quiesced_run}" "$taken_state/restore" ||
  fail "the takeover is not recorded as verified: $(cat "$taken_state/restore")"
# The repositories it read the run from, by the identifiers A recorded making them: what C's backups
# are bound to (takeover_repository_check).
grep -qx "data-repository=$(sed -n 's/^data=//p' "$work/etc/service/backup/repositories")" "$taken_state/restore" &&
  grep -qx "anchors-repository=$(sed -n 's/^anchors=//p' "$work/etc/service/backup/repositories")" "$taken_state/restore" &&
  grep -qx "keys-repository=$(sed -n 's/^keys-repository=//p' "$work/etc/service/backup/recovery")" "$taken_state/restore" ||
  fail "the takeover's record does not name the repositories A made: $(cat "$taken_state/restore")"
cmp -s "$taken_etc/audit-key/signing-key.pem" "$work/etc/service/audit-key/signing-key.pem" &&
  [[ "$(stat -c '%u:%g %a' "$taken_etc/audit-key/signing-key.pem")" == "1000:1000 600" ]] ||
  fail "C's signing key is not the live one, restored in the audit worker's form."
# Its public half beside it, as create-audit-key.sh leaves one: C's anchors tick binds each copy to it.
cmp -s "$taken_etc/audit-key/signing-key.pem.pub" "$work/etc/service/audit-key/signing-key.pem.pub" &&
  [[ "$(stat -c '%u:%g %a' "$taken_etc/audit-key/signing-key.pem.pub")" == "1000:1000 644" ]] ||
  fail "C's signing key has not the live key's public half beside it, as create-audit-key.sh leaves one."
[[ -f "$taken_etc/isolation.yaml" ]] || fail "C is not isolated before it is taken over."
pass "a takeover restore, the old host's fencing confirmed, restores the run with the live signing key, checks it against the anchors, and ends verified, still isolated ($(($(date +%s) - takeover_started)) s)"

# As a real installation's run would hold its owner (section 7 made none), C gets one while isolated,
# so the install run that takes it over asks for no password.
openssl rand -hex 16 | tr -d '\n' | bash -c '
  source "$1"; work="$2"; instance=taken; project=ekklesia-taken
  install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
  etc_root="$work/new-host/etc"; state_root="$work/new-host/state"
  etc_directory="$etc_root/$instance"; state_directory="$state_root/$instance"; lock_file="$etc_root/.$instance.lock"
  checkout="$3"; scripts_directory="$3/deploy/scripts"
  exec {operator_input}</dev/null
  eval "$4"
  add_isolation_overlay
  compose run --rm --no-deps -T migrate node core/dist/cli/create-initial-owner.js --email owner@example.org' \
  bash "$work/installer.sh" "$work" "$repository_root" "$installation" >"$work/taken-owner.log" 2>&1 ||
  fail "an owner could not be created in C: $(tail -n 5 "$work/taken-owner.log")"

# The install run that takes it over: the operator's answers, now with the share and the new password.
cp "$work/taken.answers" "$work/taken-install.answers"
printf 'BACKUP_SHARE=//127.0.0.1/backups\nBACKUP_SHARE_CREDENTIALS=%s\nPASSWORD_BREACH_CHECK=off\n' \
  "$work/share-new.credentials" >>"$work/taken-install.answers"
printf '%s\n' "$kit" "" >"$work/taken-typed"
: >"$work/taken-terminal"
takeover_started="$(date +%s)"
output="$(on_new_host install --answers "$work/taken-install.answers")" || fail "the install run did not take C over: ${output}"
takeover_output="$output"
for expected in "Taking over: instance taken, restored from run ${quiesced_run} and verified isolated, leaves isolation and becomes the live installation." \
  "backup-repositories: run ${quiesced_run}'s data and anchors repositories, taken over: this host's unattended keys added with R and R′" \
  "This host's keys are in the repositories run ${quiesced_run} came from." \
  "Recovery kit ${kit_number} opens every backup, and the signing key is backed up with it."; do
  [[ "$output" == *"$expected"* ]] || fail "the install run did not say: ${expected}: ${output}"
done
grep -qx 'result=taken-over' "$taken_state/restore" && [[ ! -e "$taken_etc/isolation.yaml" ]] ||
  fail "C did not leave isolation: $(cat "$taken_state/restore")"
for network in $(docker network ls --quiet --filter label=com.docker.compose.project=ekklesia-taken); do
  [[ "$(docker network inspect --format '{{.Name}} {{.Internal}}' "$network")" != "ekklesia-taken_egress true" ]] ||
    fail "C's egress network is still internal."
done
[[ "$(docker ps --filter label=com.docker.compose.project=ekklesia-taken --filter health=healthy --format '{{.Label "com.docker.compose.service"}}' | sort | tr '\n' ' ')" == "api audit object-storage postgres " ]] ||
  fail "C does not run every service, healthy."
# The run's repositories, kept: the same identifiers, R, R′ and K the same keys in them.
for field in data anchors; do
  [[ "$(sed -n "s/^${field}=//p" "$taken_etc/backup/repositories")" == "$(sed -n "s/^${field}=//p" "$work/etc/service/backup/repositories")" ]] ||
    fail "C's ${field} repository is not the run's."
done
for field in made data-key anchors-key keys-repository keys-key keys-place kit kit-record; do
  [[ "$(sed -n "s/^${field}=//p" "$taken_etc/backup/recovery")" == "$(sed -n "s/^${field}=//p" "$work/etc/service/backup/recovery")" ]] ||
    fail "C's recovery record does not name the run's ${field}."
done
grep -qx "adopted=${quiesced_run}" "$taken_etc/backup/recovery" || fail "C's recovery record does not say it was taken over."
# In charge from then on: the second claim on the share, after A's, which was fenced and gives no sign.
second_claim="$(docker exec "${servers[0]}" cat "${claims_on_share}/00000002.claim")" || fail "C made no claim on the share."
grep -qx 'state=in-charge' <<<"$second_claim" && grep -qx "run=${quiesced_run}" <<<"$second_claim" &&
  ! grep -qx "server=${service_server}" <<<"$second_claim" &&
  docker exec "${servers[0]}" test ! -e "${claims_on_share}/${service_server}.alive" ||
  fail "the second claim does not put C in charge in A's place: ${second_claim}"
grep -qF "RECOVERY KIT ${kit_number} KEEPS WORKING, with the same code." "$work/taken-terminal" &&
  grep -qF "Password:         ${new_password}" "$work/taken-terminal" && ! grep -qF -- "$kit_shown" "$work/taken-terminal" ||
  fail "the recovery kit was not kept, with the share's new password to write on it."
taken_server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-taken_backup --filter label=com.docker.compose.service=rest-server)"
logs="$(docker logs "$taken_server" 2>&1)"
for value in "$kit" "$kit_shown" "${values[@]}" "$audit_key_body"; do
  [[ "$output" != *"$value"* && "$logs" != *"$value"* ]] || fail "a recovery value or the signing key reached the output or the server's log."
  ! grep -rqF --exclude=signing-key.pem --exclude-dir=.backup -- "$value" "$taken_root" ||
    fail "a recovery value or the signing key was written to C's files."
done
pass "install takes C over: it leaves isolation, its backups continue in the run's repositories with this host's keys, and the recovery kit stays, its code typed once a run, no value in a file, the output or the server's log ($(($(date +%s) - takeover_started)) s)"

# Its first backup is in the run's data repository, read with R; its anchors tick copies a checkpoint
# signed with the live key, read with R′; status names the old host's keys, still in the repositories.
[[ "$takeover_output" == *"The first backup starts now, and is then restored once to check it."* ]] ||
  fail "the install run that took C over did not say that it starts C's first backup: ${takeover_output}"
first_backup "$taken_state" ||
  fail "C's first backup, or its restore check, did not succeed by itself: $(cat "$taken_state/backup-status" "$taken_state/backup-check-status" 2>&1)"
taken_run="$(sed -n 's/^run=//p' "$taken_state/backup-status")"
output="$(when_unlocked bash "$installer" maintenance anchors --answers "$work/taken-install.answers")" || fail "C's anchors tick failed: ${output}"
taken_anchor="$(sed -n 's/^snapshot=//p' "$taken_state/anchors-status")"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-new.credentials" ||
  fail "the share could not be mounted read-only with the new password."
[[ "$(data snapshots --json --tag "ekklesia-run=${taken_run}" | jq -r '[.[] | .hostname] | unique | join(" ")')" == church-server &&
  "$(data snapshots --json --tag "ekklesia-run=${taken_run}" | jq length)" == 3 ]] ||
  fail "C's first backup is not a whole run in the run's data repository."
[[ "$(data snapshots --json --tag "ekklesia-run=${quiesced_run}" | jq length)" == 3 ]] || fail "the run C was restored from is gone."
[[ -n "$taken_anchor" ]] && anchors dump "$taken_anchor" /audit/checkpoints.json |
  jq -e '.checkpoints[-1].keyId != null and .checkpoints[-1].signature != null' >/dev/null ||
  fail "C's anchors copy is not of a checkpoint signed with the live key."
umount -- "$work/read-only"
output="$(bash "$installer" status --answers "$work/taken-install.answers" 2>&1)" || fail "status of C failed: ${output}"
[[ "$output" == *"recovery kit ${kit_number}, made "*", which came with run ${quiesced_run}'s repositories; kept off this host"* &&
  "$output" == *"data                a key the record does not name: "* &&
  "$output" == *"anchors             a key the record does not name: "* ]] ||
  fail "status does not show C's recovery kit, or the old host's keys: ${output}"
[[ "$(grep -c "a key the record does not name: " <<<"$output")" == 4 ]] ||
  fail "status does not name the old host's key and its unfinished kit's in each repository: ${output}"
pass "C's first backup, started by the install run that took it over and restored once to check it, is a whole run in the run's data repository, its anchors copy a checkpoint signed with the live key, and status names the old host's keys, and its unfinished kit's, for attended removal"

# The old host's keys, removed at a terminal by the real `maintenance keys` on C (slice S12-3b): the
# recovery kit's code typed, then the instance's name. A's unattended keys open the repositories until then, and neither
# afterwards; R, R′ and C's own keys still do, and C's backups and anchors go on.
old_key() { cat "$work/etc/service/backup/credentials/$1/key"; }
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-new.credentials" ||
  fail "the share could not be mounted read-only with the new password."
read_directly "$(old_key data)" church-server/ekklesia cat config >/dev/null &&
  read_directly "$(old_key anchors)" church-server-anchors/ekklesia cat config >/dev/null ||
  fail "the old host's keys do not open the repositories before their removal."
umount -- "$work/read-only"
printf '%s\n' "$kit_shown" no >"$work/taken-typed"
output="$(when_unlocked on_new_host maintenance keys --answers "$work/taken-install.answers")" && fail "maintenance keys ran without the instance's name."
[[ "$output" == *"not confirmed; nothing was removed."* && "$output" == *"  data    2 key(s)"* && "$output" == *"  anchors 2 key(s)"* ]] ||
  fail "maintenance keys did not show the old host's keys and its unfinished kit's, and stop: ${output}"
printf '%s\n' "$kit_shown" taken >"$work/taken-typed"
keys_started="$(date +%s)"
output="$(when_unlocked on_new_host maintenance keys --answers "$work/taken-install.answers")" || fail "maintenance keys failed on C: ${output}"
[[ "$output" == *"Removed 4 key(s) the record did not name: 2 from the data repository and 2 from the anchors repository. The recovery kit's keys and this host's own keys remain."* ]] ||
  fail "maintenance keys did not remove the old host's keys: ${output}"
grep -qx 'data=2' "$taken_state/backup-keys-status" && grep -qx 'anchors=2' "$taken_state/backup-keys-status" ||
  fail "the removal is not recorded: $(cat "$taken_state/backup-keys-status")"
[[ ! -e "$taken_state/backup-keys/work" ]] || fail "maintenance keys left its work directory behind."
for value in "${values[0]}" "${values[1]}"; do
  [[ "$output" != *"$value"* ]] || fail "R or R′ reached the output of maintenance keys."
  ! grep -rqF --exclude-dir=.backup -- "$value" "$taken_root" || fail "R or R′ was written to C's files."
done
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-new.credentials" ||
  fail "the share could not be mounted read-only with the new password."
for old_repository in data:church-server/ekklesia anchors:church-server-anchors/ekklesia; do
  if read_directly "$(old_key "${old_repository%%:*}")" "${old_repository#*:}" cat config >/dev/null 2>&1; then
    fail "the old host's ${old_repository%%:*} key still opens its repository."
  fi
done
[[ "$(data key list --json | jq length)" == 2 && "$(anchors key list --json | jq length)" == 2 ]] ||
  fail "R and R′ do not open their repositories, or a repository has other than its recovery key and C's."
umount -- "$work/read-only"
output="$(bash "$installer" status --answers "$work/taken-install.answers" 2>&1)" || fail "status of C failed: ${output}"
[[ "$output" != *"a key the record does not name"* && "$output" == *"old keys removed    "*": 2 from data, 2 from anchors, at a terminal"* ]] ||
  fail "status still names a key the record does not, or does not show the removal: ${output}"
output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" || fail "C's backup failed after the old keys' removal: ${output}"
[[ "$output" == *"Backed up: run "*", complete and checked"* ]] || fail "C's backup did not complete after the old keys' removal: ${output}"
output="$(when_unlocked bash "$installer" maintenance anchors --answers "$work/taken-install.answers")" ||
  fail "C's anchors tick failed after the old keys' removal: ${output}"
pass "maintenance keys on C, with the recovery kit and the instance's name, removes the old host's keys and its unfinished kit's: they open nothing, and C's backups and anchors go on ($(($(date +%s) - keys_started)) s)"

# A new kit on C, by the real `maintenance kit` (ADR 0135 §7), which never asks for the old one: shown and
# typed back, it opens every repository on the share, and the old kit nothing, though both open the same
# backups' repositories. It takes no number the lost host's unfinished one had, and leaves nothing of it.
# Sections 16 to 18 go on with it.
old_kit_shown="$kit_shown"
old_values=("${values[@]}")
kit="$(kit_function new_kit_code)"
kit_shown="$(kit_function 'kit_grouped "$kit_code"' "$kit")"
mapfile -t values < <(kit_values "$kit")
printf '%s\n' "" "$kit_shown" >"$work/taken-typed"
: >"$work/taken-terminal"
printf '%s' "$kit" >"$work/taken-kit"
kit_started="$(date +%s)"
output="$(when_unlocked on_new_host maintenance kit --answers "$work/taken-install.answers")" || fail "maintenance kit failed on C: ${output}"
rm -f -- "$work/taken-kit"
[[ "$output" == *"Recovery kit ${new_number} opens every backup."* && "$output" == *"Recovery kit ${kit_number} opens nothing any more: destroy its copies."* ]] ||
  fail "maintenance kit did not say what it replaced: ${output}"
[[ "$(grep -c "RECOVERY KIT ${new_number}: CONFIDENTIAL" "$work/taken-terminal")" == 1 && "$(grep -c 'Type ' "$work/taken-terminal")" == 1 ]] ||
  fail "maintenance kit asked for more than the new kit's code typed back."
taken_server="$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-taken_backup --filter label=com.docker.compose.service=rest-server)"
logs="$(docker logs "$taken_server" 2>&1)"
for value in "$kit" "$kit_shown" "${values[@]}"; do
  [[ "$output" != *"$value"* && "$logs" != *"$value"* ]] || fail "the new kit reached the output or the server's log."
  ! grep -rqF --exclude-dir=.backup -- "$value" "$taken_root" || fail "the new kit was written to C's files."
done
[[ "$(docker exec "${servers[0]}" sh -c 'cd /srv/backups/ekklesia-backups/church-server-keys && ls . kits' | tr '\n' ' ')" == ".: ekklesia-${new_number} kits  kits: kit-${new_number} " ]] ||
  fail "the share holds more of the keys repository than the new kit's."
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-new.credentials" ||
  fail "the share could not be mounted read-only by hand."
read_directly "${values[0]}" church-server/ekklesia cat config >/dev/null &&
  read_directly "${values[1]}" church-server-anchors/ekklesia cat config >/dev/null &&
  cmp -s <(read_directly "${values[3]}" "church-server-keys/ekklesia-${new_number}" dump latest signing-key.pem) "$taken_etc/audit-key/signing-key.pem" ||
  fail "the new kit does not open every repository."
[[ "$(read_directly "${values[0]}" church-server/ekklesia snapshots --json --tag "ekklesia-run=${quiesced_run}" | jq length)" == 3 ]] ||
  fail "the new kit does not read the runs made before it."
! read_directly "${old_values[0]}" church-server/ekklesia cat config >/dev/null 2>&1 &&
  ! read_directly "${old_values[1]}" church-server-anchors/ekklesia cat config >/dev/null 2>&1 &&
  ! read_directly "${old_values[3]}" "church-server-keys/ekklesia-${new_number}" cat config >/dev/null 2>&1 ||
  fail "the old kit still opens a repository."
umount -- "$work/read-only"
printf '%s\n' "$old_kit_shown" >"$work/taken-typed"
output="$(when_unlocked on_new_host maintenance prune --answers "$work/taken-install.answers")" && fail "the old kit still prunes."
[[ "$output" == *"this recovery kit does not open the data repository on the share"* ]] || fail "the old kit was refused for another reason: ${output}"
output="$(bash "$installer" status --answers "$work/taken-install.answers" 2>&1)" || fail "status of C failed: ${output}"
[[ "$output" == *"recovery kit ${new_number}, made "* && "$output" != *"does not name"* && "$output" != *"NOT FINISHED"* && "$output" != *"NOT REMOVED"* ]] ||
  fail "status does not show C's new kit alone: ${output}"
output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers" 2>&1)" || fail "C's backup failed after the new kit: ${output}"
pass "maintenance kit on C makes a new kit without the old one: it opens every backup, those made before it included, the old kit opens nothing, and C's backups go on ($(($(date +%s) - kit_started)) s)"

# 16. Rotation (ADR 0102 §15; slice S12-4) on C, the live installation with backups. The share account's
# password is changed on the share's server, then the real `rotate`, given the new one, replaces every
# credential the installer generated: the share is mounted again with the new password; the backup
# service's old REST password, the backup's old storage identity and object storage's old keys are
# refused, the new ones accepted; C's next backup, made with every new credential (the backup role's
# password, the storage identity, the REST password, the share's), is a whole run, and its anchors go on.
# on_taken <script>: the installer's own functions, on C's roots.
on_taken() {
  bash -c '
    source "$1"; work="$2"; instance=taken; project=ekklesia-taken
    install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
    etc_root="$work/new-host/etc"; state_root="$work/new-host/state"
    etc_directory="$etc_root/$instance"; state_directory="$state_root/$instance"; lock_file="$etc_root/.$instance.lock"
    checkout="$3"; scripts_directory="$3/deploy/scripts"
    exec {operator_input}</dev/null
    eval "$4"' bash "$work/installer.sh" "$work" "$repository_root" "$1"
}
install -d -m 700 "$work/taken-before-rotation"
cp -a "$taken_etc/env" "$taken_etc/backup/credentials" "$work/taken-before-rotation/"
cp "$taken_etc/tls/ca.crt" "$work/taken-before-rotation/installation-ca.crt"
cp "$taken_etc/backup/ca/ca.crt" "$work/taken-before-rotation/backup-ca.crt"
rotated_password="$(openssl rand -hex 24)"
printf '%s\n%s\n' "$rotated_password" "$rotated_password" | docker exec -i "${servers[0]}" smbpasswd -s backup >/dev/null ||
  fail "the share account's password could not be changed again."
printf 'username=backup\npassword=%s\n' "$rotated_password" >"$work/share-rotated.credentials"
chmod 600 "$work/share-rotated.credentials"
printf 'INSTANCE=taken\nETC_ROOT=%s\nSTATE_ROOT=%s\nBACKUP_SHARE_CREDENTIALS=%s\n' "$taken_root/etc" "$taken_root/state" \
  "$work/share-rotated.credentials" >"$work/taken-rotate.answers"
rotate_started="$(date +%s)"
rotate_output="$(when_unlocked bash "$installer" rotate --answers "$work/taken-rotate.answers" --confirm taken)" ||
  fail "rotate failed on C: ${rotate_output}"
for expected in "The backup share is mounted again, with the share account's new credentials." \
  "The installation CA is new, every server certificate is issued by it, and only it is trusted." \
  "The backup service started again with its new CA, certificate and passwords; both repositories open with them, and are this installation's." \
  "Rotated: instance taken's credentials and certificate authorities are new, its services run with them, and Doctor passed."; do
  [[ "$rotate_output" == *"$expected"* ]] || fail "rotate did not say: ${expected}: ${rotate_output}"
done
cmp -s "$work/share-rotated.credentials" "$taken_etc/backup/share.credentials" || fail "C's copy of the share's credentials is not the new one."
[[ -n "$(findmnt -rn -t cifs -o TARGET | grep -Fx -- "$taken_root/state/.backup/taken" || true)" ]] ||
  fail "C's share is not mounted after the rotation."
for file in env/ekklesia.env env/audit.env env/backup.env env/migrations.env env/module-database.env env/object-storage.env \
  credentials/storage/credentials credentials/data/repository credentials/anchors/repository; do
  case "$file" in
  env/*) now="$taken_etc/$file" ;;
  *) now="$taken_etc/backup/$file" ;;
  esac
  ! cmp -s "$work/taken-before-rotation/$file" "$now" || fail "rotate left ${file} as it was."
done
cmp -s "$work/taken-before-rotation/credentials/data/key" "$taken_etc/backup/credentials/data/key" ||
  fail "rotate changed the data repository's unattended key, which a new one would not protect."
# The data repository's old REST password is refused by the service; its new one reaches it.
probe="$work/rotation-probe"
install -d -m 700 "$probe"
# reach [<restic client's extra options>]: the data repository's config, through the backup service.
reach() {
  on_taken "backup_compose --profile client run --rm --no-deps -T --volume \"$probe:/credentials:ro\" ${1-} --entrypoint timeout restic 30 restic --no-cache cat config" 2>&1
}
cp "$work/taken-before-rotation/credentials/data/repository" "$probe/repository"
cp "$taken_etc/backup/credentials/data/key" "$probe/key"
output="$(reach)" && fail "the data repository's old REST password still reaches it."
[[ "$output" == *401* ]] || fail "the old REST password was refused for another reason: ${output}"
cp "$taken_etc/backup/credentials/data/repository" "$probe/repository"
output="$(reach)" || fail "the data repository's new REST password was refused: ${output}"
# The backup service's CA is new: a client that trusts only the old one refuses the server.
! cmp -s "$work/taken-before-rotation/backup-ca.crt" "$taken_etc/backup/ca/ca.crt" || fail "the backup service's CA is the one from before."
! cmp -s "$work/taken-before-rotation/installation-ca.crt" "$taken_etc/tls/ca.crt" || fail "C's installation CA is the one from before."
cp "$work/taken-before-rotation/backup-ca.crt" "$probe/old-ca.crt"
output="$(reach "--env RESTIC_CACERT=/credentials/old-ca.crt")" && fail "the backup service still verifies against its old CA."
[[ "$output" == *x509* || "$output" == *certificate* ]] || fail "the old CA's client failed for another reason: ${output}"
# Object storage refuses the backup's old storage identity and the API's old keys; the new identity reads.
# export_with <credentials file>: the export, through C's object storage, with that key pair.
export_with() {
  local export="$work/rotation-export-$RANDOM"
  install -d -m 700 -o 1000 -g 1000 "$export"
  install -m 400 -o 1000 -g 1000 "$1" "$export.credentials"
  docker run --rm --network ekklesia-taken_storage --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --env-file "$taken_etc/env/ekklesia.env" --env NODE_EXTRA_CA_CERTS=/run/ekklesia/tls/ca.crt \
    --env EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE=/run/ekklesia/backup/credentials \
    --volume "$taken_etc/tls/ca.crt:/run/ekklesia/tls/ca.crt:ro" \
    --volume "$export.credentials:/run/ekklesia/backup/credentials:ro" \
    --volume "$export:/export" --entrypoint node "$taken_image" core/dist/cli/storage-export.js --to /export >/dev/null 2>&1
}
sed -n 's/^S3_ACCESS_KEY=//p; s/^S3_SECRET_KEY=//p' "$work/taken-before-rotation/env/ekklesia.env" >"$work/old-api-storage.credentials"
export_with "$work/taken-before-rotation/credentials/storage/credentials" &&
  fail "object storage still accepts the backup's old storage identity."
export_with "$work/old-api-storage.credentials" && fail "object storage still accepts the API's old keys."
export_with "$taken_etc/backup/credentials/storage/credentials" ||
  fail "object storage refused the backup's new storage identity."
logs="$(docker logs "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-taken_backup --filter label=com.docker.compose.service=rest-server)" 2>&1)"
for value in "$rotated_password" "$(sed -n 's#^rest:https://[^:]*:\([0-9a-f]*\)@.*#\1#p' "$taken_etc/backup/credentials/data/repository")"; do
  [[ ${#value} -ge 32 && "$rotate_output" != *"$value"* && "$logs" != *"$value"* ]] ||
    fail "a new password reached rotate's output or the backup server's log."
done
pass "rotate on C, given the share's new password, replaces every generated credential and both CAs: the share mounted again with it; the old REST password, storage identity, keys and backup CA refused, the new accepted ($(($(date +%s) - rotate_started)) s)"

output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" || fail "C's backup failed after the rotation: ${output}"
[[ "$output" == *"Backed up: run "*", complete and checked"* ]] || fail "C's backup did not complete after the rotation: ${output}"
output="$(when_unlocked bash "$installer" maintenance anchors --answers "$work/taken-install.answers")" ||
  fail "C's anchors tick failed after the rotation: ${output}"
output="$(bash "$installer" status --answers "$work/taken-install.answers" 2>&1)" || fail "status of C failed: ${output}"
[[ "$output" == *"Credentials:   last replaced at "* ]] || fail "status does not show the rotation: ${output}"
pass "after the rotation, C's backup is a whole run made with every new credential, its anchors go on, and status shows when its credentials were replaced"

# 17. A compromise recovery (ADR 0102 §15; slice S12-5a). C, the live installation, is taken to be
# compromised from T. Its last run holds a session and a sign-in link, as an attacker's could be. The
# share's server makes a snapshot of the share and shares it read-only, as a storage server's snapshot
# from before T is; T is just after it. On a third host (D, instance `recovered`, roots of its own), the
# real `restore --mode takeover --compromised-from T` reads that snapshot: the recovery kit's code typed,
# whose record names the live key, never K's repository read, and the snapshot confirmed. It restores C's last run, checked against every anchors
# copy; makes every credential the installer generated new, and a new CA, C's refused by D's services
# (S12-5b); makes a new signing key, the live one never on D; records the live one as suspect from T
# in the audit service, with the copies as evidence, which Doctor applies; ends every session and link
# and replaces every password; and ends verified, isolated. Then `install` takes D over (S12-5b): the
# owner's new password at a terminal, and new backup repositories under a new BACKUP_COMPUTER.
# instance_sql <roots> <instance> <SQL>: on an instance's database, as its owner role, through Compose.
instance_sql() {
  bash -c '
    source "$1"; instance="$3"; project="ekklesia-$3"
    install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
    etc_root="$2/etc"; state_root="$2/state"
    etc_directory="$etc_root/$instance"; state_directory="$state_root/$instance"; lock_file="$etc_root/.$instance.lock"
    checkout="$4"; scripts_directory="$4/deploy/scripts"
    exec {operator_input}</dev/null
    eval "$5"
    [[ ! -f "$(isolation_file)" ]] || add_isolation_overlay
    read -r owner name <<<"$(owner_role_and_database)"
    compose exec -T postgres psql --no-psqlrc --tuples-only --no-align --quiet --username "$owner" --dbname "$name" \
      --command "$6"' bash "$work/installer.sh" "$1" "$2" "$repository_root" "$installation" "$3"
}
instance_sql "$taken_root" taken "INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
    SELECT 'compromise-session', now() + interval '1 day', 'compromise-token', now(), now(), id FROM ekklesia_core_user LIMIT 1;
  INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
    VALUES ('compromise-link', 'email-verification:compromise', 'compromise', now() + interval '1 hour', now(), now())" \
  >"$work/compromise-seed.log" 2>&1 || fail "C could not be given a session and a link: $(cat "$work/compromise-seed.log")"
taken_password="$(instance_sql "$taken_root" taken "SELECT password FROM ekklesia_core_account WHERE provider_id = 'credential'")"
[[ -n "$taken_password" ]] || fail "C's owner has no password credential."
before_last_run="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
sleep 1
output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" || fail "C's last backup failed: ${output}"
compromised_run="$(sed -n 's/^run=//p' "$taken_state/backup-status")"
[[ "$output" == *"Backed up: run ${compromised_run}, complete and checked"* ]] || fail "C's last backup did not complete: ${output}"
docker exec "${servers[0]}" cp -a /srv/backups/. /srv/snapshot/ || fail "the share's server could not make its snapshot."
sleep 2
compromised_from="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
old_fingerprint="$(cut -d ' ' -f 2 <<<"$audit_key_line")"

recovered_root="$work/recovered-host"
install -d -m 755 "$recovered_root/etc" "$recovered_root/state"
printf 'FROM %s\n' "$ekklesia_image" | docker build --quiet --label "org.ekklesia.install.id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b" \
  --label org.ekklesia.install.instance=recovered --label org.ekklesia.install.project=ekklesia-recovered \
  --label org.ekklesia.build=development --label org.opencontainers.image.version= \
  --label "org.opencontainers.image.revision=$(git -c safe.directory="$repository_root" -C "$repository_root" rev-parse HEAD)" \
  --tag "ekklesia-recovered:development-0f3c2a1b" - >/dev/null || fail "D's image could not be labelled."
printf 'INSTANCE=recovered\nETC_ROOT=%s\nSTATE_ROOT=%s\nRESTORE_SHARE=//127.0.0.1/snapshot\nRESTORE_SHARE_CREDENTIALS=%s\nRESTORE_COMPUTER=church-server\nHOSTNAME=ekklesia.example.org\nSTORAGE_HOSTNAME=storage.ekklesia.example.org\n' \
  "$recovered_root/etc" "$recovered_root/state" "$work/share-rotated.credentials" >"$work/recovered.answers"
# on_recovered_host <arguments...>: the real command on D's host, its operator at a terminal stood in for
# by files.
on_recovered_host() {
  bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
    recovery_attended() { :; }; recovery_terminal_path="$3"
    shift 3; main "$@"' bash "$work/installer.sh" "$repository_root" "$work/recovered-terminal" "$@" \
    <"$work/recovered-typed" 2>&1
}
recovered_state="$recovered_root/state/recovered"
recovered_etc="$recovered_root/etc/recovered"
printf '%s\n' "$kit_shown" recovered >"$work/recovered-typed"
recovery_started="$(date +%s)"
output="$(on_recovered_host restore --mode takeover --compromised-from "$compromised_from" --answers "$work/recovered.answers")" ||
  fail "the compromise recovery failed: ${output}"
terminal="$(cat "$work/recovered-terminal")"
for expected in "A compromise recovery restores a backup from before ${compromised_from}" \
  "==> [7/21] restore-audit-key: a new audit signing key, in place of the compromised host's, which is never restored" \
  "suspect-key: the compromised host's signing key recorded as suspect from ${compromised_from}" \
  "Ended 1 session of 1 account and removed " \
  "Replaced the passwords of 1 account with ones nobody knows" "is recorded as suspect from" "Result: READY" \
  "Acknowledged again in the audit service: 1 restore gap(s) an earlier restore acknowledged" \
  "Run ${compromised_run}, from before ${compromised_from}, is restored whole as instance recovered, isolated" \
  "Verified: run ${compromised_run}"; do
  [[ "$output$terminal" == *"$expected"* ]] || fail "the compromise recovery did not say: ${expected}: ${output}"
done
[[ "$terminal" != *"Type K"* ]] || fail "the compromise recovery asked for K."
# C's takeover acknowledged its gap on C's host; D's database carries that acknowledgement and D's
# audit directory did not, until the restore made it again there, checked against its anchor (#240).
[[ "$(find "$recovered_state/audit/acknowledged" -type f -name '*.json' | wc -l)" -ge 2 ]] ||
  fail "D's audit directory holds no acknowledgement of C's takeover gap: $(ls -l "$recovered_state/audit/acknowledged" 2>&1)"
grep -qx "compromised-from=${compromised_from}" "$recovered_state/restore" && grep -qx 'result=verified' "$recovered_state/restore" &&
  grep -qx "run=${compromised_run}" "$recovered_state/restore" && grep -qx "suspect=${old_fingerprint}" "$recovered_state/restore" &&
  ! grep -q '^keys-repository=' "$recovered_state/restore" ||
  fail "the compromise recovery is not recorded as verified from before T: $(cat "$recovered_state/restore")"
new_fingerprint="$(sed -n 's/^key=//p' "$recovered_state/restore")"
[[ "$new_fingerprint" =~ ^[0-9a-f]{64}$ && "$new_fingerprint" != "$old_fingerprint" ]] ||
  fail "D does not sign with a new key: ${new_fingerprint}"
[[ "$(stat -c '%u:%g %a' "$recovered_etc/audit-key/signing-key.pem")" == "1000:1000 600" ]] &&
  ! cmp -s "$recovered_etc/audit-key/signing-key.pem" "$work/etc/service/audit-key/signing-key.pem" ||
  fail "D's signing key is not a new one, in the audit worker's form."
! grep -rqF -- "$audit_key_body" "$recovered_root" || fail "the live signing key was written to D's files."
jq -e --arg key "$old_fingerprint" '[.keys[].keyId] | index($key) != null' "$recovered_state/audit/suspect-keys.json" >/dev/null ||
  fail "D's suspect-key marker does not name the live key."
[[ "$(instance_sql "$recovered_root" recovered "SELECT (SELECT count(*) FROM ekklesia_core_session) || ' ' || (SELECT count(*) FROM ekklesia_core_verification)")" == "0 0" ]] ||
  fail "D still holds a session or a sign-in link."
recovered_password="$(instance_sql "$recovered_root" recovered "SELECT password FROM ekklesia_core_account WHERE provider_id = 'credential'")"
[[ -n "$recovered_password" && "$recovered_password" != "$taken_password" ]] || fail "D's owner still has C's password."
[[ -f "$recovered_etc/isolation.yaml" ]] || fail "D is not isolated."
# Every credential the installer generated is new on D, and so is its CA (S12-5b): C's last run held C's,
# which the restore never put back. C's runtime password and storage keys are refused by D's services,
# D's own accepted, and D's database certificate verifies only against D's CA.
for credential in "ekklesia DATABASE_URL" "ekklesia EKKLESIA_IDENTITY_SECRET" "ekklesia S3_ACCESS_KEY" \
  "ekklesia S3_SECRET_KEY" "audit EKKLESIA_SEALER_DATABASE_URL" "backup EKKLESIA_BACKUP_DATABASE_URL" \
  "migrations EKKLESIA_MIGRATION_DATABASE_URL" "module-database EKKLESIA_MODULE_DATABASE_SECRET" \
  "object-storage AWS_ACCESS_KEY_ID" "object-storage AWS_SECRET_ACCESS_KEY"; do
  read -r file key <<<"$credential"
  old_value="$(sed -n "s/^${key}=//p" "$taken_etc/env/${file}.env")"
  new_value="$(sed -n "s/^${key}=//p" "$recovered_etc/env/${file}.env")"
  [[ -n "$old_value" && -n "$new_value" && "$old_value" != "$new_value" ]] || fail "D's ${file}.env holds C's ${key}, or none."
done
! cmp -s "$taken_etc/tls/ca.crt" "$recovered_etc/tls/ca.crt" && ! cmp -s "$taken_etc/tls/ca.key" "$recovered_etc/tls/ca.key" ||
  fail "D's installation CA is C's."
openssl verify -CAfile "$recovered_etc/tls/ca.crt" "$recovered_etc/tls/postgres.crt" >/dev/null 2>&1 &&
  ! openssl verify -CAfile "$taken_etc/tls/ca.crt" "$recovered_etc/tls/postgres.crt" >/dev/null 2>&1 ||
  fail "D's database certificate is not issued by D's new CA alone."
# runtime_reaches <env file>: whether the runtime role, with that file's password, reaches D's database
# over TLS, as a client on the network does (pg_hba: hostssl, scram-sha-256). The password goes through
# standard input, never an argument.
runtime_reaches() {
  local url
  url="$(sed -n 's/^DATABASE_URL=//p' "$1")"
  sed 's#^postgres[a-z]*://[^:]*:\([^@]*\)@.*#\1#' <<<"$url" |
    docker exec -i "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-recovered --filter label=com.docker.compose.service=postgres)" \
      sh -c 'read -r PGPASSWORD; export PGPASSWORD; exec psql --no-psqlrc -Atq "host=127.0.0.1 sslmode=require user=$1 dbname=$2" --command "SELECT 1"' \
      sh "$(sed 's#^postgres[a-z]*://\([^:]*\):.*#\1#' <<<"$url")" "$(sed 's#^.*/\([^/?]*\)\(?.*\)\{0,1\}$#\1#' <<<"$url")" 2>&1
}
output="$(runtime_reaches "$taken_etc/env/ekklesia.env")" && fail "D's database accepts C's runtime password."
[[ "$output" == *"password authentication failed"* ]] || fail "C's runtime password was refused by D's database for another reason: ${output}"
output="$(runtime_reaches "$recovered_etc/env/ekklesia.env")" || fail "D's database refuses D's own runtime password: ${output}"
# recovered_export_with <credentials file>: the export, through D's object storage, with that key pair.
recovered_export_with() {
  local export="$work/recovered-export-$RANDOM"
  install -d -m 700 -o 1000 -g 1000 "$export"
  install -m 400 -o 1000 -g 1000 "$1" "$export.credentials"
  docker run --rm --network ekklesia-recovered_storage --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --env-file "$recovered_etc/env/ekklesia.env" --env NODE_EXTRA_CA_CERTS=/run/ekklesia/tls/ca.crt \
    --env EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE=/run/ekklesia/backup/credentials \
    --volume "$recovered_etc/tls/ca.crt:/run/ekklesia/tls/ca.crt:ro" \
    --volume "$export.credentials:/run/ekklesia/backup/credentials:ro" \
    --volume "$export:/export" --entrypoint node "ekklesia-recovered:development-0f3c2a1b" core/dist/cli/storage-export.js --to /export 2>&1
}
sed -n 's/^S3_ACCESS_KEY=//p; s/^S3_SECRET_KEY=//p' "$taken_etc/env/ekklesia.env" >"$work/taken-api-storage.credentials"
sed -n 's/^S3_ACCESS_KEY=//p; s/^S3_SECRET_KEY=//p' "$recovered_etc/env/ekklesia.env" >"$work/recovered-api-storage.credentials"
output="$(recovered_export_with "$work/taken-api-storage.credentials")" && fail "D's object storage accepts C's keys."
output="$(recovered_export_with "$work/recovered-api-storage.credentials")" || fail "D's object storage refuses D's own keys: ${output}"
rm -f "$work/taken-api-storage.credentials" "$work/recovered-api-storage.credentials"
output="$(bash "$installer" status --answers "$work/recovered.answers" 2>&1)" || fail "status of D failed: ${output}"
[[ "$output" == *"a compromise recovery from before ${compromised_from}, verified "* ]] || fail "status does not show D's compromise recovery: ${output}"
pass "a compromise recovery from the share's snapshot before T restores C's last run with new credentials and a new CA (C's refused), a new signing key, records the live key as suspect with the anchors copies as evidence (applied by Doctor), ends every session and link, replaces every password, and stays isolated ($(($(date +%s) - recovery_started)) s)"

# Taking D over (S12-5b), by the real `install`. With no backup share, the old host's BACKUP_COMPUTER,
# or no terminal, it stops before anything is changed. At a terminal, with a new BACKUP_COMPUTER, it leaves
# isolation; makes new data, anchors and keys repositories under that name, with a recovery kit of its
# own, typed back as section 6's operator types it, and backs D's signing key up there; and
# has the owner set a new password, by the address the owner signs in with now, typed when asked.
# reset-owner-password.js reads the password from a terminal alone, so the run has a real one,
# script(1)'s: each answer is typed only once its prompt is shown, and the password is never echoed.
# C's repositories gain no key and lose nothing.
output="$(bash "$installer" install --answers "$work/recovered.answers" 2>&1 </dev/null)" &&
  fail "install took D over with no backup share."
[[ "$output" == *"instance recovered is a compromise recovery of run ${compromised_run}: its takeover makes new backup repositories and recovery keys before it leaves isolation (ADR 0102 §15), so BACKUP_SHARE must name the backup share, never later."* ]] ||
  fail "install did not refuse to take D over with no backup share: ${output}"
cp "$work/recovered.answers" "$work/recovered-install.answers"
printf 'BACKUP_SHARE=//127.0.0.1/backups\nBACKUP_SHARE_CREDENTIALS=%s\nBACKUP_COMPUTER=church-server\nPASSWORD_BREACH_CHECK=off\n' \
  "$work/share-rotated.credentials" >>"$work/recovered-install.answers"
output="$(bash "$installer" install --answers "$work/recovered-install.answers" 2>&1 </dev/null)" &&
  fail "install took D over into C's repositories."
[[ "$output" == *"a compromise recovery's backups go to new repositories, never to the ones the compromised host could open and add to: BACKUP_COMPUTER must be a name other than church-server, run ${compromised_run}'s"* ]] ||
  fail "install did not refuse the old host's BACKUP_COMPUTER for D: ${output}"
sed -i 's/^BACKUP_COMPUTER=.*/BACKUP_COMPUTER=church-server-2/' "$work/recovered-install.answers"
output="$(bash "$installer" install --answers "$work/recovered-install.answers" 2>&1 </dev/null)" &&
  fail "install took D over with no terminal."
[[ "$output" == *"instance recovered is a compromise recovery of run ${compromised_run}: its takeover has the owner set a new password, and makes new backup repositories with a recovery kit of their own, at a terminal before anything is published."* ]] ||
  fail "install did not refuse to take D over with no terminal: ${output}"
[[ -f "$recovered_etc/isolation.yaml" ]] && grep -qx 'result=verified' "$recovered_state/restore" ||
  fail "a refused takeover changed D: $(cat "$recovered_state/restore")"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-rotated.credentials" ||
  fail "the share could not be mounted read-only with the rotated password."
taken_keys="$(data key list --json | jq -c '[.[].id] | sort') $(anchors key list --json | jq -c '[.[].id] | sort')"
umount -- "$work/read-only"
recovered_kit="$(kit_function new_kit_code)"
mapfile -t recovered_values < <(kit_values "$recovered_kit")
printf '%s' "$recovered_kit" >"$work/recovered-kit"
owner_password="$(openssl rand -hex 16)"
cat >"$work/recovered-takeover.sh" <<'TAKEOVER'
# The real command on D's host, at script(1)'s terminal, with nothing it types echoed; the recovery kit on a
# terminal of its own (a file), its code the one made above.
stty -echo
source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
recovery_terminal_path="$3"; test_kit="$4"
new_kit_code() { cat "$test_kit"; }
shift 4
main "$@"
TAKEOVER
rm -f "$work/recovered-keys" "$work/recovered-typescript"
mkfifo -m 600 "$work/recovered-keys"
: >"$work/recovered-terminal"
# The operator: the owner's address and password once each prompt is on the screen, then the kit's
# code. The kit, and the question for the address, are on the terminal of its own.
(
  exec 3>"$work/recovered-keys"
  shown() {
    local waited=0 screen="$work/recovered-typescript"
    [[ "$1" != --records ]] || { screen="$work/recovered-terminal" && shift; }
    until [[ -f "$screen" && "$(tr -d '\r' <"$screen" | grep -cF -- "$1")" -ge 1 ]]; do
      ((waited++ < 600)) || { echo "The operator still waits for: $1" >&2 && exit 1; }
      sleep 1
    done
  }
  shown --records "The address the platform owner signs in with now (Enter for owner@example.org, the one this installation was bootstrapped with): "
  printf '%s\r' "Owner@Example.org" >&3
  shown "Resetting the password of the platform owner owner@example.org."
  shown "Password: "
  printf '%s\r' "$owner_password" >&3
  shown "Confirm password: "
  printf '%s\r' "$owner_password" >&3
  shown "Reset the password of owner@example.org."
  # Docker's client reads this terminal until the password's container has ended, and would take with it
  # what is typed before the kit is asked for (#424).
  shown --records "When both copies are written, press Enter."
  printf '%s\n' "" "$recovered_kit" >&3
  # Holding the terminal's input open until the run ends.
  exec sleep 3600
) &
operator=$!
takeover_started="$(date +%s)"
takeover_status=0
# Two minutes of work; a run that stands still ends while the job still has time to say where.
timeout 900 script -qfec "$(printf '%q ' bash "$work/recovered-takeover.sh" "$work/installer.sh" "$repository_root" \
  "$work/recovered-terminal" "$work/recovered-kit" install --answers "$work/recovered-install.answers")" \
  "$work/recovered-typescript" <"$work/recovered-keys" >/dev/null || takeover_status=$?
kill "$operator" 2>/dev/null || true
wait "$operator" 2>/dev/null || true
output="$(tr -d '\r' <"$work/recovered-typescript")"
((takeover_status == 0)) || fail "the install run did not take D over (${takeover_status}): ${output}"
for expected in "Taking over: instance recovered, restored from run ${compromised_run} and verified isolated, leaves isolation and becomes the live installation." \
  "backup-repositories: NEW data and anchors repositories under church-server-2, with their unattended keys: never run ${compromised_run}'s, under church-server" \
  "A compromise recovery: the platform owner sets a new password here, at the terminal, before anything is published." \
  "Reset the password of owner@example.org." \
  "Recovery kit 1 opens every backup, and the signing key is backed up with it." \
  "It is the live installation, recovered from a compromise from before ${compromised_from}. Its backups go to new repositories under church-server-2"; do
  [[ "$output" == *"$expected"* ]] || fail "the install run did not say: ${expected}: ${output}"
done
[[ "$output" != *"$owner_password"* ]] && ! grep -rqF --exclude-dir=.backup -- "$owner_password" "$recovered_root" ||
  fail "the owner's new password was echoed, or written to D's files."
grep -qx 'result=taken-over' "$recovered_state/restore" && grep -qx "compromised-from=${compromised_from}" "$recovered_state/restore" &&
  grep -qx "suspect=${old_fingerprint}" "$recovered_state/restore" && [[ ! -e "$recovered_etc/isolation.yaml" ]] ||
  fail "D did not leave isolation as a compromise recovery: $(cat "$recovered_state/restore")"
grep -qx 'owner=owner@example.org' "$recovered_state/restore-owner" || fail "the owner's new password is not recorded as set."
[[ "$(docker ps --filter label=com.docker.compose.project=ekklesia-recovered --filter health=healthy --format '{{.Label "com.docker.compose.service"}}' | sort | tr '\n' ' ')" == "api audit object-storage postgres " ]] ||
  fail "D does not run every service, healthy."
owner_hash="$(instance_sql "$recovered_root" recovered "SELECT password FROM ekklesia_core_account WHERE provider_id = 'credential'")"
[[ -n "$owner_hash" && "$owner_hash" != "$recovered_password" && "$owner_hash" != "$taken_password" ]] ||
  fail "the owner's password was not set anew."
# New repositories, new keys, no record of C's; D's signing key backed up in the new keys repository.
grep -qx 'computer=church-server-2' "$recovered_etc/backup/repositories" || fail "D's repositories are not under church-server-2."
for field in data anchors; do
  [[ "$(sed -n "s/^${field}=//p" "$recovered_etc/backup/repositories")" != "$(sed -n "s/^${field}=//p" "$taken_etc/backup/repositories")" ]] ||
    fail "D's ${field} repository is C's."
done
[[ "$(sed -n 's/^keys-repository=//p' "$recovered_etc/backup/recovery")" != "$(sed -n 's/^keys-repository=//p' "$taken_etc/backup/recovery")" ]] &&
  ! grep -q '^adopted=' "$recovered_etc/backup/recovery" || fail "D's recovery record is C's, or says it adopted C's."
[[ "$(grep -c 'RECOVERY KIT 1: CONFIDENTIAL' "$work/recovered-terminal")" == 1 ]] &&
  grep -qF "Computer's name:  church-server-2" "$work/recovered-terminal" ||
  fail "a recovery kit was not shown for church-server-2."
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-rotated.credentials" ||
  fail "the share could not be mounted read-only with the rotated password."
read_directly "${recovered_values[0]}" church-server-2/ekklesia cat config >/dev/null &&
  read_directly "${recovered_values[1]}" church-server-2-anchors/ekklesia cat config >/dev/null ||
  fail "D's new R and R′ do not open its new repositories."
cmp -s <(read_directly "${recovered_values[3]}" church-server-2-keys/ekklesia dump latest signing-key.pem) "$recovered_etc/audit-key/signing-key.pem" ||
  fail "D's new K does not restore D's signing key from its new keys repository."
if read_directly "${values[0]}" church-server-2/ekklesia cat config >/dev/null 2>&1; then fail "C's R opens D's data repository."; fi
[[ "$(data key list --json | jq -c '[.[].id] | sort') $(anchors key list --json | jq -c '[.[].id] | sort')" == "$taken_keys" ]] ||
  fail "D's takeover changed the keys of C's repositories."
umount -- "$work/read-only"
for value in "$recovered_kit" "${recovered_values[@]}"; do
  [[ "$output" != *"$value"* ]] || fail "a recovery value reached the install run's output."
  ! grep -rqF --exclude-dir=.backup -- "$value" "$recovered_root" || fail "a recovery value was written to D's files."
done
output="$(bash "$installer" status --answers "$work/recovered-install.answers" 2>&1)" || fail "status of D failed: ${output}"
[[ "$output" == *"; the live installation; a compromise recovery from before ${compromised_from}: new credentials, CA and signing key (the old one, ${old_fingerprint:0:16}…, suspect), the owner's password set at the terminal, and new backup repositories under church-server-2; church-server's stay on the share, untouched"* ]] ||
  fail "status does not show D taken over as a compromise recovery: ${output}"
pass "install takes D over at a terminal: the owner sets a new password (never echoed), D leaves isolation, and its backups go to new repositories under church-server-2 with a recovery kit of their own, its signing key backed up there; C's BACKUP_COMPUTER and no terminal are refused before anything, and C's repositories keep their keys ($(($(date +%s) - takeover_started)) s)"

# D's first backup is a whole run in its new data repository, read with its new R.
first_backup "$recovered_state" ||
  fail "D's first backup, or its restore check, did not succeed by itself: $(cat "$recovered_state/backup-status" "$recovered_state/backup-check-status" 2>&1)"
recovered_run="$(sed -n 's/^run=//p' "$recovered_state/backup-status")"
mount -t cifs //127.0.0.1/backups "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/share-rotated.credentials" ||
  fail "the share could not be mounted read-only with the rotated password."
[[ "$(read_directly "${recovered_values[0]}" church-server-2/ekklesia snapshots --json | jq -r '[.[] | .hostname] | unique | join(" ")')" == church-server-2 &&
  "$(read_directly "${recovered_values[0]}" church-server-2/ekklesia snapshots --json --tag "ekklesia-run=${recovered_run}" | jq length)" == 3 ]] ||
  fail "D's first backup is not a whole run, alone, in its new data repository."
umount -- "$work/read-only"
pass "D's first backup, started by the install run that took it over and restored once to check it, is a whole run in its new data repository, read with its new R"

# The live share holds C's last run, made after an earlier T: the same command, planned against it, stops.
sed 's|^RESTORE_SHARE=.*|RESTORE_SHARE=//127.0.0.1/backups|; s|^INSTANCE=.*|INSTANCE=planned|' "$work/recovered.answers" >"$work/planned.answers"
printf '%s\n' "${values[0]}" "${values[1]}" >"$work/recovered-typed"
output="$(on_recovered_host restore --plan --mode takeover --compromised-from "$before_last_run" --answers "$work/planned.answers")" &&
  fail "a compromise recovery from before ${before_last_run} took the live share."
[[ "$output" == *"the share holds run ${compromised_run}, recorded at "*", at or after ${before_last_run} (--compromised-from)."* ]] ||
  fail "the compromise recovery did not refuse a share holding a run after T: ${output}"
[[ ! -e "$recovered_root/state/planned" && ! -e "$recovered_root/etc/planned" ]] || fail "the refused plan left something of instance planned."
pass "a compromise recovery refuses a share that holds a run made at or after T, the share not the snapshot from before it"

# 18. An in-place restore (ADR 0102 §15; slice S8-5) of C, the live installation, onto itself, from its
# newest complete run, by the real `restore --mode in-place`: the recovery kit's code typed, then the
# instance's name. Something is written after the run: a row in C's database, and an audit export, which the
# audit worker checkpoints. Every service stops; C's database, objects and module storage are set aside
# and kept, the audit worker's state copied; the run is restored in their place, isolated, and checked
# against every anchors copy and C's own checkpoint file as it was when the services stopped, which
# holds what was checkpointed after the run: the expected truncation, acknowledged, so the worker keeps
# the file as evidence and goes on from the restored head. The same command then leaves isolation by an
# install run with C's own answers: the row is gone, its backups and anchors go on, and what was set aside
# stays until `--remove-replaced` removes it. A second in-place restore, stopped by a fault just after it
# set C's data aside, is put back by `--put-back`: the row is there again, and nothing is left aside.
printf 'INSTANCE=taken\nETC_ROOT=%s\nSTATE_ROOT=%s\n' "$taken_root/etc" "$taken_root/state" >"$work/in-place.answers"
# in_place_on_taken <script>: the installer's own functions, on C's roots and Compose files, isolated
# while C is.
in_place_on_taken() {
  bash -c '
    source "$1"; work="$2"; instance=taken; project=ekklesia-taken
    install_id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b
    etc_root="$work/new-host/etc"; state_root="$work/new-host/state"
    etc_directory="$etc_root/$instance"; state_directory="$state_root/$instance"; lock_file="$etc_root/.$instance.lock"
    checkout="$3"; scripts_directory="$3/deploy/scripts"
    exec {operator_input}</dev/null
    eval "$4"
    [[ ! -f "$(isolation_file)" ]] || add_isolation_overlay
    eval "$5"' bash "$work/installer.sh" "$work" "$repository_root" "$installation" "$1"
}
# in_place_sql <SQL>: on C's database, as its owner role. A value reaches the sourced installer only
# inside its script: the installer keeps nothing of the caller's environment but its allowlist.
in_place_sql() {
  in_place_on_taken "sql=$(printf '%q' "$1")"'
    read -r owner name <<<"$(owner_role_and_database)"
    compose exec -T postgres psql --no-psqlrc --tuples-only --no-align --quiet --username "$owner" --dbname "$name" --command "$sql"'
}
# in_place_marker: whether C's database holds the row written after the run (1) or not (0).
in_place_marker() { in_place_sql "SELECT count(*) FROM ekklesia_core_verification WHERE id = 'in-place-marker'"; }
in_place_write_marker() {
  in_place_sql "INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
    VALUES ('in-place-marker', 'email-verification:in-place', 'in-place', now() + interval '1 day', now(), now())" >/dev/null
}
# in_place_databases <id>: set-aside-database.sh's state for the name the database replaced under <id> is kept as.
in_place_databases() {
  in_place_on_taken "kept=ekklesia_replaced_$(printf '%q' "$1")"'
    bash "$scripts_directory/set-aside-database.sh" state "$kept" "${compose_args[@]}"'
}
# in_place_healthy: C runs every service, healthy, outside isolation.
in_place_healthy() {
  [[ "$(docker ps --filter label=com.docker.compose.project=ekklesia-taken --filter health=healthy --format '{{.Label "com.docker.compose.service"}}' | sort | tr '\n' ' ')" == "api audit object-storage postgres " ]] ||
    return 1
  [[ ! -e "$taken_etc/isolation.yaml" ]] || return 1
  for network in $(docker network ls --quiet --filter label=com.docker.compose.project=ekklesia-taken); do
    [[ "$(docker network inspect --format '{{.Name}} {{.Internal}}' "$network")" != "ekklesia-taken_egress true" ]] || return 1
  done
}

output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" || fail "C's backup before the in-place restore failed: ${output}"
in_place_run="$(sed -n 's/^run=//p' "$taken_state/backup-status")"
[[ "$output" == *"Backed up: run ${in_place_run}, complete and checked"* ]] || fail "C's backup before the in-place restore did not complete: ${output}"
in_place_write_marker || fail "a row could not be written to C's database after its run."
[[ "$(in_place_marker)" == 1 ]] || fail "C's database does not hold the row written after its run."
taken_checkpoints="$taken_state/audit/checkpoints.json"
checkpoints_digest="$(sha256sum <"$taken_checkpoints")"
in_place_on_taken 'compose run --rm --no-deps -T migrate node core/dist/cli/audit-export.js --out - --operator host-test >/dev/null' \
  >/dev/null 2>&1 || fail "an audit export could not be made on C after its run."
taken_audit() { docker ps --quiet --filter label=com.docker.compose.project=ekklesia-taken --filter label=com.docker.compose.service=audit; }
for attempt in $(seq 1 12); do
  sleep 5
  ((attempt % 3 != 0)) || docker restart "$(taken_audit)" >/dev/null
  [[ "$(sha256sum <"$taken_checkpoints")" != "$checkpoints_digest" ]] && break
done
[[ "$(sha256sum <"$taken_checkpoints")" != "$checkpoints_digest" ]] || fail "C's audit worker checkpointed nothing written after its run."
retained_before=0
[[ ! -d "$taken_state/audit/retained" ]] ||
  retained_before="$(find "$taken_state/audit/retained" -name 'checkpoints-restore-gap-*.json' | wc -l)"

printf '%s\n' "$kit_shown" taken >"$work/taken-typed"
: >"$work/taken-terminal"
in_place_started="$(date +%s)"
output="$(when_unlocked on_new_host restore --mode in-place --answers "$work/in-place.answers")" || fail "the in-place restore failed: ${output}"
for expected in "An in-place restore replaces instance taken's data with run ${in_place_run}'s" \
  "in-place-set-aside: every service stopped; the database, the objects, module storage and the audit worker's state kept aside" \
  "The database: kept as ekklesia_replaced_" "The objects: copied whole into the volume ekklesia-taken_object-storage-data-replaced-" \
  "restore-anchors: every copy in the anchors repository, read with R′, and this host's own checkpoint file" \
  "and this host's own checkpoint file, as it was when the services stopped" "EXPECTED TRUNCATION. An anchor holds links " \
  "Result: READY" "Run ${in_place_run} is restored in place as instance taken, isolated" \
  "Leaving isolation: instance taken, restored in place from run ${in_place_run} and verified isolated, starts again as it is set up." \
  "Restored: run ${in_place_run}"; do
  [[ "$output$(cat "$work/taken-terminal")" == *"$expected"* ]] || fail "the in-place restore did not say: ${expected}: ${output}"
done
for value in "${values[0]}" "${values[1]}"; do
  [[ "$output" != *"$value"* && "$output" != *"$kit_shown"* ]] || fail "the kit, R or R′ reached the in-place restore's output."
  ! grep -rqF --exclude-dir=.backup -- "$value" "$taken_root" || fail "R or R′ was written to C's files."
done
in_place_record="$taken_state/in-place/record"
grep -qx 'result=restored' "$in_place_record" && grep -qx "run=${in_place_run}" "$in_place_record" &&
  grep -qx 'mode=in-place' "$in_place_record" || fail "the in-place restore is not recorded as restored: $(cat "$in_place_record")"
grep -qx 'result=taken-over' "$taken_state/restore" || fail "the in-place restore changed the record of the takeover that made C."
replaced="$(sed -n 's/^replaced=//p' "$in_place_record")"
in_place_healthy || fail "C does not run every service, healthy, outside isolation, after the in-place restore."
[[ "$(in_place_marker)" == 0 ]] || fail "C's database still holds the row written after the run it was restored from."
[[ "$(in_place_databases "$replaced")" == "database=1 kept=1" ]] ||
  fail "the database the restore replaced is not kept aside, accepting no connection: $(in_place_databases "$replaced")"
[[ "$(docker volume inspect --format '{{index .Labels "org.ekklesia.install.instance"}}' "ekklesia-taken_object-storage-data-replaced-${replaced}")" == taken ]] ||
  fail "the objects the restore replaced are not kept aside in a volume of C's."
[[ -d "$taken_state/modules.replaced-${replaced}" && -d "$taken_state/in-place/audit.before" ]] ||
  fail "module storage or the audit worker's state, as they were, are not kept aside."
(($(find "$taken_state/audit/retained" -name 'checkpoints-restore-gap-*.json' | wc -l) > retained_before)) ||
  fail "the audit worker did not keep its checkpoint file, ahead of the restored head, as an acknowledged restore gap's evidence."
output="$(bash "$installer" status --answers "$work/taken-install.answers" 2>&1)" || fail "status of C failed: ${output}"
[[ "$output" == *"In place:      restore of run ${in_place_run}, restored "* &&
  "$output" == *"What it replaced is kept aside (database ekklesia_replaced_${replaced}, "* ]] ||
  fail "status does not say C was restored in place, and what is kept aside: ${output}"
output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" || fail "C's backup after the in-place restore failed: ${output}"
[[ "$output" == *"Backed up: run "*", complete and checked"* ]] || fail "C's backup after the in-place restore did not complete: ${output}"
output="$(when_unlocked bash "$installer" maintenance anchors --answers "$work/taken-install.answers")" ||
  fail "C's anchors tick after the in-place restore failed: ${output}"
pass "an in-place restore sets C's data aside, restores its run isolated, checks it against every anchors copy and C's own checkpoint file, acknowledges what was lost, and leaves isolation by an install run: the row written after the run is gone, and C's backups and anchors go on ($(($(date +%s) - in_place_started)) s)"

output="$(when_unlocked on_new_host restore --mode in-place --answers "$work/in-place.answers" --remove-replaced --confirm taken)" ||
  fail "--remove-replaced failed: ${output}"
[[ "$output" == *"Removed what instance taken's in-place restore of run ${in_place_run} replaced. The restored installation is unchanged."* ]] ||
  fail "--remove-replaced did not say it removed what was kept aside: ${output}"
[[ "$(in_place_databases "$replaced")" == "database=1 kept=0" ]] || fail "the database kept aside was not removed."
! docker volume inspect "ekklesia-taken_object-storage-data-replaced-${replaced}" >/dev/null 2>&1 || fail "the volume kept aside was not removed."
[[ ! -e "$taken_state/modules.replaced-${replaced}" ]] || fail "module storage kept aside was not removed."
grep -q '^replaced-removed=' "$in_place_record" || fail "the removal is not recorded: $(cat "$in_place_record")"
in_place_healthy || fail "C does not run every service, healthy, after --remove-replaced."
pass "--remove-replaced, with the instance's name, removes what the in-place restore kept aside, and leaves C as it is"

in_place_write_marker || fail "a row could not be written to C's database again."
printf '%s\n' "${values[0]}" "${values[1]}" taken >"$work/taken-typed"
output="$(EKKLESIA_INSTALL_FAULT=in-place-set-aside:after when_unlocked on_new_host restore --mode in-place --answers "$work/in-place.answers")" &&
  fail "the in-place restore stopped by a fault did not stop: ${output}"
grep -qx 'result=in-progress' "$in_place_record" || fail "the stopped in-place restore is not recorded in progress: $(cat "$in_place_record")"
# It restores the newest complete run, C's backup after the first in-place restore.
stopped_run="$(sed -n 's/^run=//p' "$in_place_record")"
[[ -n "$stopped_run" && "$stopped_run" != "$in_place_run" ]] ||
  fail "the stopped in-place restore does not record the newest run: $(cat "$in_place_record")"
[[ -d "$taken_state/in-place.${replaced}" ]] || fail "the first in-place restore's evidence was not kept under its own id."
replaced="$(sed -n 's/^replaced=//p' "$in_place_record")"
[[ "$(in_place_databases "$replaced")" == "database=1 kept=1" ]] || fail "the stopped restore did not set the database aside."
output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" && fail "a backup ran while C was being restored in place."
[[ "$output" == *"instance taken is being restored in place, of run ${stopped_run}, begun "* ]] ||
  fail "backup did not refuse C while it is being restored in place: ${output}"
output="$(when_unlocked on_new_host restore --mode in-place --answers "$work/in-place.answers" --put-back --confirm taken)" || fail "--put-back failed: ${output}"
for expected in "Putting back instance taken's data, as it was before its in-place restore of run ${stopped_run}:" \
  "The database: as it was before the restore; the run's removed." "The objects: back where they were." \
  "Module storage: back where it was." "Put back: run ${stopped_run}"; do
  [[ "$output" == *"$expected"* ]] || fail "--put-back did not say: ${expected}: ${output}"
done
grep -qx 'result=put-back' "$in_place_record" || fail "putting back is not recorded: $(cat "$in_place_record")"
[[ "$(in_place_marker)" == 1 ]] || fail "the row written before the stopped restore is not back in C's database."
[[ "$(in_place_databases "$replaced")" == "database=1 kept=0" ]] || fail "the database put back is still kept aside."
! docker volume inspect "ekklesia-taken_object-storage-data-replaced-${replaced}" >/dev/null 2>&1 ||
  fail "the copy of the objects was not removed once they were back."
[[ ! -e "$taken_state/modules.replaced-${replaced}" && ! -e "$taken_root/state/.restore" ]] ||
  fail "--put-back left module storage aside, or the interrupted restore's staging or mount."
[[ -z "$(findmnt -rn -o TARGET | grep -F -- "$taken_root/state/.restore" || true)" ]] || fail "the interrupted restore's mount of the share is still there."
in_place_healthy || fail "C does not run every service, healthy, outside isolation, once put back."
output="$(when_unlocked bash "$installer" backup --answers "$work/taken-install.answers")" || fail "C's backup once put back failed: ${output}"
[[ "$output" == *"Backed up: run "*", complete and checked"* ]] || fail "C's backup once put back did not complete: ${output}"
pass "an in-place restore stopped after setting C's data aside refuses backups until --put-back puts every part back: the row written before it is there again, nothing is left aside, and C's backups go on"
fi # takeover

if runs_part tunnel; then

# 19. A managed Cloudflare tunnel's installation backed up (ADR 0123 §2; slice S3c part 6). Its own share
# and roots, nothing of sections 1 to 18. Nothing real: no Cloudflare account, token or DNS. The
# installer's API client talks to a TEST-ONLY fake of Cloudflare's API (scripts/lib/cloudflare-fake-server.mjs)
# in a container of its own on Docker's default bridge, where the client's containers are too. The
# installer runs from a copy of this commit in which deploy/scripts/cloudflare-endpoint.mjs alone names
# that fake and its TEST-ONLY CA, committed there because the installer refuses a checkout with
# uncommitted changes, as the installer suite's managed part does (ADR 0109 §10). The connector token
# the fake gives is random bytes: the pinned cloudflared refuses it and Docker starts it again,
# harmlessly. The connector Cloudflare lists is a stand-in in its place, answering /ready as
# cloudflared does, as in that part.
start_server "${servers[2]}" 127.0.0.3 required
tunnel_share=//127.0.0.3/backups
printf 'username=backup\npassword=%s\n' "$password" >"$work/tunnel-share.credentials"
chmod 600 "$work/tunnel-share.credentials"
cf_files="$work/cloudflare"
install -d -m 700 "$cf_files" "$cf_files/tls"
cf_admin="TEST-ONLY-cloudflare-administrative-token-$(openssl rand -hex 8)"
printf '%s\n' "$cf_admin" >"$cf_files/admin"
chmod 600 "$cf_files/admin"
cf_account=0123456789abcdef0123456789abcdef
cf_zone=00112233445566778899aabbccddeeff
node_image="$(sed -n 's/^FROM \(node:[^ ]*\) AS base$/\1/p' "$repository_root/deploy/Dockerfile")"
[[ "$node_image" == node:*@sha256:* ]] || fail "deploy/Dockerfile's pinned Node image was not found."
docker run --detach --name ekklesia-test-cloudflare --network bridge --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 0:0 \
  -v "$repository_root/scripts/lib:/fake:ro" -v "$cf_files:/files:ro" --entrypoint node "$node_image" \
  /fake/cloudflare-fake-server.mjs serve --tls /files/tls --token-file /files/admin \
  --accounts "[{\"id\":\"${cf_account}\",\"zones\":[{\"id\":\"${cf_zone}\",\"name\":\"example.org\"}]}]" \
  >/dev/null || fail "the Cloudflare fake could not be started."
cf_address="$(docker inspect --format '{{.NetworkSettings.Networks.bridge.IPAddress}}' ekklesia-test-cloudflare)"
[[ "$cf_address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the Cloudflare fake has no address on the default bridge."
# Its TEST-ONLY CA and certificate, for its address: the key first, the certificate last, each renamed
# into place, since the fake starts serving once both are there.
(
  cd "$cf_files/tls" && umask 077 &&
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj "/CN=TEST-ONLY Cloudflare fake CA" \
      -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign -keyout ca.key -out ca.crt 2>/dev/null &&
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=TEST-ONLY Cloudflare fake" \
      -keyout server.key.next -out server.csr 2>/dev/null &&
    printf 'subjectAltName=IP:%s\n' "$cf_address" >server.ext &&
    openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile server.ext \
      -out server.crt.next 2>/dev/null &&
    mv server.key.next server.key && mv server.crt.next server.crt
) || fail "the Cloudflare fake's TEST-ONLY certificate could not be made."
for _ in $(seq 1 30); do
  [[ "$(docker logs ekklesia-test-cloudflare 2>&1)" == *"cloudflare fake: serving"* ]] && break
  sleep 1
done
[[ "$(docker logs ekklesia-test-cloudflare 2>&1)" == *"cloudflare fake: serving"* ]] || {
  docker logs --tail 20 ekklesia-test-cloudflare >&2
  fail "the Cloudflare fake did not start serving."
}
# cf <command> [JSON]: one control request to the fake, from inside its container. cf_get <jq filter>: a
# fact of its state. cf_records: the zone's records, as JSON. cf_live: the tunnels not deleted, by id.
cf() { docker exec ekklesia-test-cloudflare node /fake/cloudflare-fake-server.mjs control "$@"; }
cf_get() { cf state | jq -r "$1"; }
cf_records() { cf records "{\"zone\":\"${cf_zone}\"}"; }
cf_live() { cf_get '[.tunnels[] | select(.deleted_at == null) | .id] | join(" ")'; }

# This commit, with the endpoint module alone replaced, committed in a copy of its own; and the
# installer, from that copy, for a run of its functions (on_tunnel_host).
tunnel_checkout="$work/tunnel-checkout"
mkdir -p "$tunnel_checkout"
git -c safe.directory="$repository_root" -C "$repository_root" archive --format=tar HEAD | tar -x -C "$tunnel_checkout" ||
  fail "this commit could not be copied for the tunnel part."
{
  echo "// TEST-ONLY: the backup share suite's disposable Cloudflare API (scripts/test-backup-share-host.sh, part tunnel)."
  echo "export const ORIGIN = \"https://${cf_address}:8443\";"
  echo 'export const API_PATH = "/client/v4";'
  echo "export const TRUST = Object.freeze([$(jq -Rs . "$cf_files/tls/ca.crt")]);"
} >"$tunnel_checkout/deploy/scripts/cloudflare-endpoint.mjs"
git -C "$tunnel_checkout" -c init.defaultBranch=main init --quiet &&
  git -C "$tunnel_checkout" add --all &&
  git -C "$tunnel_checkout" -c user.name="Backup share test" -c user.email=test@example.org \
    commit --quiet -m "TEST-ONLY: this commit, with the Cloudflare fake's endpoint" ||
  fail "the fake's endpoint could not be committed in the copy."
[[ -z "$(git -C "$tunnel_checkout" status --porcelain)" ]] || fail "the copy is not exactly its commit."
lines=()
while IFS= read -r line; do lines+=("$line"); done <"$tunnel_checkout/deploy/ekklesia-install"
[[ "${lines[-1]}" == 'main "$@"' ]] || fail "the installer no longer ends with main."
printf '%s\n' "${lines[@]:0:${#lines[@]}-1}" >"$work/tunnel-installer.sh"

# The two hosts: M, where the installation is made and backed up, and N, where it is taken over. Each
# has roots of its own, as two machines would; the computer its backups are kept under is M's.
managed_root="$work/managed-host"
rebound_root="$work/rebound-host"
install -d -m 755 "$managed_root/etc" "$managed_root/state" "$rebound_root/etc" "$rebound_root/state"
managed_etc="$managed_root/etc/managed"
managed_state="$managed_root/state/managed"
rebound_etc="$rebound_root/etc/rebound"
rebound_state="$rebound_root/state/rebound"
# CI only (#117): the installer's BuildKit builder pulls its base images itself, past the daemon's Docker
# Hub mirror (scripts/ci-docker-hub-mirror.sh, which sets this). buildx reads a default BuildKit
# configuration from the installer's BUILDX_CONFIG, `<ETC_ROOT>/.buildx`, when it creates a builder, so
# this gives it the same mirror, as scripts/test-installer.sh does for its own.
if [[ -n "${EKKLESIA_TEST_REGISTRY_MIRROR:-}" ]]; then
  [[ "$EKKLESIA_TEST_REGISTRY_MIRROR" =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9](:[0-9]+)?$ ]] ||
    fail "EKKLESIA_TEST_REGISTRY_MIRROR must be a registry host name."
  install -d -m 700 "$managed_root/etc/.buildx"
  printf '[registry."docker.io"]\n  mirrors = ["%s"]\n' "$EKKLESIA_TEST_REGISTRY_MIRROR" \
    >"$managed_root/etc/.buildx/buildkitd.default.toml"
fi
# tunnel_answers <instance> <root> [extra lines]: the answers every run of that host's installation
# gives; with the administrative token's file only where a run names it.
tunnel_answers() {
  printf 'INSTANCE=%s\nETC_ROOT=%s/etc\nSTATE_ROOT=%s/state\n' "$1" "$2" "$2"
  printf 'HOSTNAME=ekklesia.example.org\nSTORAGE_HOSTNAME=storage.ekklesia.example.org\n'
  printf 'PROXY=tunnel\nTUNNEL=managed\nPRIVATE=no\nPUBLIC_HOSTNAMES=ekklesia.example.org storage.ekklesia.example.org\n'
  printf 'CLOUDFLARE_ACCOUNT_ID=%s\nCLOUDFLARE_ZONE_ID=%s\nPASSWORD_BREACH_CHECK=off\n' "$cf_account" "$cf_zone"
  printf '%s' "${3:-}"
}
tunnel_answers managed "$managed_root" "COMPOSITION=development
BUILDER=ekklesia-test-backup-share
CONFIRM_MIGRATIONS=yes
OWNER_EMAIL=owner@example.org
BACKUP_SHARE=${tunnel_share}
BACKUP_SHARE_CREDENTIALS=${work}/tunnel-share.credentials
BACKUP_COMPUTER=tunnel-server
" >"$work/managed.answers"
{ cat "$work/managed.answers" && echo "CLOUDFLARE_API_TOKEN_FILE=${cf_files}/admin"; } >"$work/managed-token.answers"

# on_tunnel_host <command> <arguments...>: the real command, from the copy, its operator's standard
# input the file $tunnel_input names (a password, or what they type); and only with tunnel_attended=1,
# at a terminal, stood in for by $work/tunnel-terminal. The recovery kit's code it makes is $work/tunnel-kit's.
tunnel_input=/dev/null
tunnel_attended=0
on_tunnel_host() {
  bash -c 'source "$1"; checkout="$2"; self_directory="$2/deploy"; scripts_directory="$2/deploy/scripts"
    if [[ "$3" == 1 ]]; then recovery_attended() { :; }; fi
    recovery_terminal_path="$4"; test_kit="$5"
    new_kit_code() { cat "$test_kit"; }
    shift 5; main "$@"' bash "$work/tunnel-installer.sh" "$tunnel_checkout" "$tunnel_attended" "$work/tunnel-terminal" \
    "$work/tunnel-kit" "$@" <"$tunnel_input" 2>&1
}
# M's recovery kit, and what it gives: R, R′, the keys REST password and K.
kit="$(kit_function new_kit_code)"
mapfile -t values < <(kit_values "$kit")
printf '%s' "$kit" >"$work/tunnel-kit"

# M's first run, with the token and no owner: the installation made, its tunnel provisioned at the fake
# with its routes closed, its backups enrolled; the owner and the recovery keys pending, nothing public.
started="$(date +%s)"
output="$(when_unlocked on_tunnel_host install --answers "$work/managed-token.answers")" && status=0 || status=$?
[[ "$status" == 3 ]] || fail "M's first install run exited ${status}, not 3: ${output}"
for expected in "ingress: closed, the catch-all rule alone" \
  "The connector token from Cloudflare is stored, root's and readable by root alone" \
  "Local readiness: verified through the exposure gate, where the tunnel's connector reaches the installation." \
  "publish: not yet: nothing is published before the initial owner exists"; do
  [[ "$output" == *"$expected"* ]] || fail "M's first install run did not say: ${expected}: ${output}"
done
managed_tunnel="$(cf_get '.tunnels[0].id')"
managed_tunnel_name="$(cf_get '.tunnels[0].name')"
[[ "$(cf_live)" == "$managed_tunnel" && "$managed_tunnel_name" =~ ^ekklesia-[0-9a-f-]{36}-[0-9a-f]{32}$ ]] ||
  fail "M's tunnel at the fake is not one, named for its installation: $(cf state)"
managed_install="$(sed -n 's/^id=//p' "$managed_etc/.ekklesia-installation")"
managed_image="ekklesia-managed:development-${managed_install:0:8}"
managed_prefix="$(sed -n 's/^tunnel-subnet=\(.*\)\.0\/24$/\1/p' "$managed_etc/network")"
[[ -n "$managed_install" && -n "$managed_prefix" ]] && docker image inspect "$managed_image" >/dev/null 2>&1 ||
  fail "M has no installation id, tunnel subnet or image."
pass "the real install makes M from the copy, its tunnel at the fake with its routes closed, its connector token stored, the path open through its gate, its backups enrolled, and the owner pending ($(($(date +%s) - started)) s)"

# tunnel_ready <instance> <etc> <prefix> <image>: the Dashboard and the API's readiness through the
# instance's gate, as its connector reaches them. tunnel_refuses <instance> <prefix> <image>: the gate
# refuses a new connection. tunnel_token <instance>: the connector's token volume, `absent` or its
# token's owner, mode and size.
tunnel_ready() {
  docker run --rm --network "ekklesia-$1_tunnel" --read-only --cap-drop ALL \
    -v "$tunnel_checkout/deploy/scripts/ingress-check.mjs:/check/ingress-check.mjs:ro" -v "$2/tls/ca.crt:/check/ca.crt:ro" \
    -e CHECK_API_ORIGIN=https://ekklesia.example.org -e CHECK_DASHBOARD_ORIGIN=https://ekklesia.example.org \
    -e "CHECK_ADDRESS=$3.126" -e CHECK_PORT=8443 -e CHECK_CA_FILE=/check/ca.crt \
    --entrypoint node "$4" /check/ingress-check.mjs >/dev/null 2>&1
}
tunnel_refuses() {
  docker run --rm --network "ekklesia-$1_tunnel" --read-only --cap-drop ALL \
    -v "$tunnel_checkout/deploy/scripts:/check:ro" --entrypoint node "$3" \
    /check/tunnel-check.mjs refuses "$2.126" 8443 >/dev/null 2>&1
}
tunnel_token() {
  docker run --rm --network none -v "ekklesia-$1_tunnel-token:/volume:ro" --entrypoint sh "$node_image" \
    -c 'if [ -e /volume/token ]; then stat -c "%u %a %s" /volume/token; else echo absent; fi'
}
tunnel_ready managed "$managed_etc" "$managed_prefix" "$managed_image" || fail "M is not ready through its exposure gate."

# stand_in <instance> <prefix> <tunnel>: the instance's connector stopped, and a stand-in in its place
# (its address on the instance's tunnel network), answering /ready as cloudflared does with a connector
# id of its own, which the fake lists as connected to the tunnel. Its id: stand_in_connector.
stand_in() {
  docker stop "ekklesia-$1-tunnel-1" >/dev/null || fail "$1's connector could not be stopped."
  stand_in_connector="$(cat /proc/sys/kernel/random/uuid)"
  docker run --detach --name "ekklesia-test-connector-$1" --network "ekklesia-$1_tunnel" --ip "$2.125" \
    --read-only --cap-drop ALL --security-opt no-new-privileges --user 65532:65532 --entrypoint node "$node_image" -e '
      const id = process.argv[1];
      require("node:http").createServer((request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ status: 200, readyConnections: 2, connectorId: id }));
      }).listen(20241, "0.0.0.0");' "$stand_in_connector" >/dev/null || fail "$1's stand-in connector could not be started."
  cf connect "{\"id\":\"$3\",\"connector\":\"${stand_in_connector}\"}" >/dev/null
}

# The owner, given on standard input; then, with the stand-in connected, publication. The recovery keys
# need a terminal, so they stay pending.
printf '%s' "$(openssl rand -hex 24)" >"$work/tunnel-owner-password"
stand_in managed "$managed_prefix" "$managed_tunnel"
managed_connector="$stand_in_connector"
tunnel_input="$work/tunnel-owner-password"
output="$(when_unlocked on_tunnel_host install --answers "$work/managed-token.answers")" && status=0 || status=$?
tunnel_input=/dev/null
[[ "$status" == 3 && "$output" == *"published: 2 of 2 host names"* &&
  "$output" == *"Its backup-recovery step is pending: run the installer again at a terminal"* ]] ||
  fail "M's run with its owner did not publish it, with the recovery keys pending (status ${status}): ${output}"
[[ "$(cf_records | jq -r 'map(.content) | unique | join(",")')" == "${managed_tunnel}.cfargotunnel.com" &&
  "$(cf_records | jq length)" == 2 ]] || fail "M's records at the fake do not name its tunnel: $(cf_records)"
# The recovery kit at the stood-in terminal: shown, then its code typed back.
printf '%s\n' "" "$kit" >"$work/tunnel-typed"
tunnel_input="$work/tunnel-typed"
tunnel_attended=1
output="$(when_unlocked on_tunnel_host install --answers "$work/managed-token.answers")" ||
  fail "M's run at the terminal did not finish: ${output}"
tunnel_input=/dev/null
tunnel_attended=0
[[ "$(grep -c 'RECOVERY KIT 1: CONFIDENTIAL' "$work/tunnel-terminal")" == 1 ]] || fail "M's recovery kit was not shown on the terminal."
pass "with its owner and a connected connector, M is published, both DNS records naming its tunnel; at a terminal, its recovery kit is made"

# The off-host anchors hold a copy of M's checkpoint file before its run, as N's takeover restore checks
# the run's audit history against them. A live backup copies none itself, and the timer's tick, every 5
# minutes, may not have come since the audit worker wrote its first checkpoint: so a tick here, once the
# file is there.
managed_checkpoints="$managed_state/audit/checkpoints.json"
for _ in $(seq 1 24); do
  [[ -f "$managed_checkpoints" ]] && break
  sleep 5
done
[[ -f "$managed_checkpoints" ]] || fail "M's audit worker wrote no checkpoint."
output="$(when_unlocked on_tunnel_host maintenance anchors --answers "$work/managed.answers")" ||
  fail "an anchors tick on M failed: ${output}"
grep -qx 'result=succeeded' "$managed_state/anchors-status" ||
  fail "M's anchors hold no copy of its checkpoint file: $(cat "$managed_state/anchors-status" 2>&1)"

# Its backup: a whole run whose configuration holds the tunnel's journal and ledger, read back with R
# from the share mounted read-only, and never its connector token, clearance, fence or gate.
output="$(when_unlocked on_tunnel_host backup --answers "$work/managed.answers")" ||
  fail "M's backup failed: ${output}"
managed_run="$(sed -n 's/^run=//p' "$managed_state/backup-status")"
[[ -n "$managed_run" && "$output" == *"Backed up: run ${managed_run}, complete and checked"* ]] || fail "M's backup did not complete: ${output}"
mount -t cifs "$tunnel_share" "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/tunnel-share.credentials" ||
  fail "the tunnel part's share could not be mounted read-only by hand."
managed_files="$(read_directly "${values[0]}" tunnel-server/ekklesia snapshots --json --tag "ekklesia-run=${managed_run},ekklesia-part=files" | jq -r '.[0].id')"
read_directly "${values[0]}" tunnel-server/ekklesia ls --json "$managed_files" | jq -r 'select(.type == "file") | .path' |
  sort >"$work/managed-files"
for path in /backup/configuration/etc/tunnel/journal /backup/configuration/etc/tunnel/cloudflare/ledger; do
  grep -qxF -- "$path" "$work/managed-files" || fail "${path} is not in M's files snapshot."
done
! grep -E '^/backup/configuration/etc/(tunnel/(connector|state|gate|cloudflare/staging)|env/tunnel\.env)(/|$)' "$work/managed-files" ||
  fail "M's connector token, clearance, fence or gate configuration was backed up."
[[ "$(read_directly "${values[0]}" tunnel-server/ekklesia dump "$managed_files" /backup/configuration/etc/tunnel/journal)" == "$(cat "$managed_etc/tunnel/journal")" ]] ||
  fail "the journal in M's backup is not M's."
umount -- "$work/read-only"
# As the run holds them: fence changes M's journal next, closing the tunnel.
cp -p "$managed_etc/tunnel/journal" "$work/managed-backed-up-journal"
cp -p "$managed_etc/tunnel/cloudflare/ledger" "$work/managed-backed-up-ledger"
pass "M's backup is a whole run whose configuration holds its tunnel's journal and Cloudflare ledger, read back with R, and never its connector token, clearance, fence or gate"

# 20. M taken over onto N, and its tunnel bound there (ADR 0123 §3 to §5). The real `fence` closes M's
# tunnel and stops M for good; M's connector stops with it, as the old host's does, but Cloudflare still
# lists it. The share's password is changed. On N, `restore --mode takeover` puts the run's journal and
# ledger back, fenced, and checks the ledger; the `install` run that takes it over leaves isolation with
# the tunnel closed and exits 4 naming tunnel-provision, with no call to Cloudflare. tunnel-provision then
# takes M's generation down there and makes N's own, bound to N; an install run publishes it.
output="$(when_unlocked on_tunnel_host fence --answers "$work/managed.answers" --confirm managed)" ||
  fail "M could not be fenced: ${output}"
[[ "$output" == *"Fenced: nothing of instance managed runs, ticks or holds the backup share on this host."* ]] ||
  fail "fence did not say M is fenced: ${output}"
[[ -z "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-managed)" ]] || fail "M still runs a container."
# M's stand-in goes with the host; Cloudflare lists it until it notices.
docker rm --force ekklesia-test-connector-managed >/dev/null
[[ "$(cf_get ".tunnels[] | select(.id == \"${managed_tunnel}\") | .status")" == healthy ]] ||
  fail "the fake no longer lists M's connector."
new_password="$(openssl rand -hex 24)"
printf '%s\n%s\n' "$new_password" "$new_password" | docker exec -i "${servers[2]}" smbpasswd -s backup >/dev/null ||
  fail "the share account's password could not be changed."
printf 'username=backup\npassword=%s\n' "$new_password" >"$work/tunnel-share-new.credentials"
chmod 600 "$work/tunnel-share-new.credentials"
pass "fence closes M's tunnel and stops M; its connector is gone from the host, still listed at Cloudflare; the share's password is changed"

# N's image, as an install run on N would label it: M's, for this installation and N's instance.
rebound_image="ekklesia-rebound:development-${managed_install:0:8}"
printf 'FROM %s\n' "$managed_image" | docker build --quiet --label "org.ekklesia.install.id=${managed_install}" \
  --label org.ekklesia.install.instance=rebound --label org.ekklesia.install.project=ekklesia-rebound \
  --tag "$rebound_image" - >/dev/null || fail "N's image could not be labelled."
printf 'INSTANCE=rebound\nETC_ROOT=%s/etc\nSTATE_ROOT=%s/state\nRESTORE_SHARE=%s\nRESTORE_SHARE_CREDENTIALS=%s\nRESTORE_COMPUTER=tunnel-server\nHOSTNAME=ekklesia.example.org\nSTORAGE_HOSTNAME=storage.ekklesia.example.org\n' \
  "$rebound_root" "$rebound_root" "$tunnel_share" "$work/tunnel-share-new.credentials" >"$work/rebound-restore.answers"
audit_key_raw="$(openssl pkey -in "$managed_etc/audit-key/signing-key.pem" -pubout -outform DER | tail -c 32 | openssl base64 -A)"
audit_key_line="ekklesia-audit-key-v1 $(printf '%s' "$audit_key_raw" | openssl base64 -d -A | sha256sum | cut -d ' ' -f 1) ${audit_key_raw}"
printf '%s\n' "$kit" rebound >"$work/tunnel-typed"
: >"$work/tunnel-terminal"
requests="$(cf_get .requests)"
tunnel_input="$work/tunnel-typed"
tunnel_attended=1
started="$(date +%s)"
output="$(on_tunnel_host restore --mode takeover --answers "$work/rebound-restore.answers")" || fail "the takeover restore failed: ${output}"
tunnel_input=/dev/null
tunnel_attended=0
for expected in "The tunnel's ledger, put back with its journal: " "Result: READY" "Verified: run ${managed_run}"; do
  [[ "$output$(cat "$work/tunnel-terminal")" == *"$expected"* ]] || fail "the takeover restore did not say: ${expected}: ${output}"
done
cmp -s "$rebound_etc/tunnel/journal" "$work/managed-backed-up-journal" &&
  cmp -s "$rebound_etc/tunnel/cloudflare/ledger" "$work/managed-backed-up-ledger" ||
  fail "N's restore did not put back the journal and ledger M's run holds."
[[ -f "$rebound_etc/tunnel/state/fence" && ! -e "$rebound_etc/tunnel/state/clear" && ! -e "$rebound_etc/tunnel/connector/token" ]] ||
  fail "N's restored tunnel is not fenced alone: $(find "$rebound_etc/tunnel" -type f | sort | tr '\n' ' ')"
grep -qx "run=${managed_run}" "$rebound_etc/tunnel/cloudflare/restored" ||
  fail "N's restore did not record the run its tunnel came from: $(cat "$rebound_etc/tunnel/cloudflare/restored" 2>&1)"
pass "a takeover restore puts back M's tunnel journal and ledger, fenced, with no token or clearance, checks the ledger, and ends verified ($(($(date +%s) - started)) s)"

# The install run that takes it over: the operator's answers with the share and its new password. M's
# recovery kit, typed as section 15's takeover types it.
tunnel_answers rebound "$rebound_root" "BACKUP_SHARE=${tunnel_share}
BACKUP_SHARE_CREDENTIALS=${work}/tunnel-share-new.credentials
" >"$work/rebound.answers"
{ cat "$work/rebound.answers" && echo "CLOUDFLARE_API_TOKEN_FILE=${cf_files}/admin"; } >"$work/rebound-token.answers"
printf '%s\n' "$kit" "" >"$work/tunnel-typed"
: >"$work/tunnel-terminal"
tunnel_input="$work/tunnel-typed"
tunnel_attended=1
started="$(date +%s)"
output="$(when_unlocked on_tunnel_host install --answers "$work/rebound.answers")" && status=0 || status=$?
tunnel_input=/dev/null
tunnel_attended=0
[[ "$status" == 4 ]] || fail "the install run that takes N over exited ${status}, not 4: ${output}"
for expected in "Taking over: instance rebound, restored from run ${managed_run} and verified isolated" \
  "Its tunnel came back with the takeover from run ${managed_run}, still bound to the host it ran on" \
  "publish: nothing: the tunnel is closed here (ekklesia-install tunnel-provision reopens it)"; do
  [[ "$output" == *"$expected"* ]] || fail "the install run that takes N over did not say: ${expected}: ${output}"
done
grep -qx 'result=taken-over' "$rebound_state/restore" || fail "N is not recorded as taken over: $(cat "$rebound_state/restore")"
# How N is reached is the install run's, in place of the restore's PROXY=none and the PRIVATE recorded
# with it: the restore's answers gave no PRIVATE, as an operator's need not.
grep -qx 'proxy=tunnel' "$rebound_etc/network" && grep -qx 'private=no' "$rebound_etc/network" ||
  fail "N's takeover did not record how it is reached: $(cat "$rebound_etc/network")"
rebound_prefix="$(sed -n 's/^tunnel-subnet=\(.*\)\.0\/24$/\1/p' "$rebound_etc/network")"
[[ -n "$rebound_prefix" ]] || fail "N has no tunnel subnet."
[[ "$(cf_get .requests)" == "$requests" ]] || fail "N's restore or takeover reached Cloudflare."
tunnel_refuses rebound "$rebound_prefix" "$rebound_image" && [[ "$(tunnel_token rebound)" == absent ]] ||
  fail "N's path is open, or its connector has a token, while its tunnel is bound to M."
# Running or restarting, by its labels: `docker inspect` of a container that is not there prints an empty
# line before its error, so "not there" never reads as one word.
[[ -z "$(docker ps --quiet --filter label=com.docker.compose.project=ekklesia-rebound --filter label=com.docker.compose.service=tunnel)" ]] ||
  fail "N's connector runs while its tunnel is bound to M: $(docker ps --all --filter label=com.docker.compose.project=ekklesia-rebound --filter label=com.docker.compose.service=tunnel --format '{{.Names}} {{.Status}}')"
output="$(on_tunnel_host status --answers "$work/rebound.answers")" || fail "status of N failed: ${output}"
[[ "$output" == *"managed, generation 1: bound to another host (restored or cloned here), so closed; ekklesia-install tunnel-provision binds it here"* ]] ||
  fail "status does not say N's tunnel is bound to another host: ${output}"
pass "install takes N over and leaves isolation with its tunnel closed: no connector, no token, the gate refusing, no call to Cloudflare; it exits 4 naming tunnel-provision, as status says ($(($(date +%s) - started)) s)"

# tunnel-provision on N, while Cloudflare still lists M's connector: the routes closed and the records
# deleted, but no tunnel, and no new generation. Once it does not: M's generation taken down, N's made,
# bound to N's state directory, and open through N's gate.
output="$(when_unlocked on_tunnel_host tunnel-provision --answers "$work/rebound-token.answers" --confirm "$managed_tunnel_name")" &&
  fail "tunnel-provision on N went on while M's connector was listed: ${output}"
[[ "$output" == *"connectors are still connected (${managed_connector} on tunnel ${managed_tunnel} ${managed_tunnel_name})"* &&
  "$output" == *"the earlier generation is not taken down at Cloudflare (see above), so no new one is made."* ]] ||
  fail "tunnel-provision on N did not stop for M's listed connector: ${output}"
[[ "$(cf_live)" == "$managed_tunnel" && "$(cf_records | jq length)" == 0 &&
  "$(cf tunnel "{\"id\":\"${managed_tunnel}\"}" | jq -c .config)" == '{"ingress":[{"service":"http_status:404"}]}' ]] ||
  fail "tunnel-provision on N deleted M's tunnel, or left its routes or records, while its connector was listed."
cf disconnect "{\"id\":\"${managed_tunnel}\",\"connector\":\"${managed_connector}\"}" >/dev/null
started="$(date +%s)"
output="$(when_unlocked on_tunnel_host tunnel-provision --answers "$work/rebound-token.answers" --confirm "$managed_tunnel_name")" ||
  fail "tunnel-provision on N failed once M's connector was gone: ${output}"
[[ "$output" == *"Reprovisioned: generation 2 is open here."* ]] || fail "tunnel-provision on N did not make generation 2: ${output}"
rebound_tunnel="$(cf_live)"
[[ -n "$rebound_tunnel" && "$rebound_tunnel" != *" "* && "$rebound_tunnel" != "$managed_tunnel" ]] ||
  fail "tunnel-provision did not replace M's tunnel with one of N's: $(cf state)"
[[ "$(cf tunnel "{\"id\":\"${rebound_tunnel}\"}" | jq -r .token)" == "$(cat "$rebound_etc/tunnel/connector/token")" ]] ||
  fail "N's stored connector token is not its new tunnel's."
[[ "$(sed -n 's/^generation=//p;s/^exposure=//p;s/^binding-state=//p' "$rebound_etc/tunnel/journal" | paste -sd ' ' -)" == "2 $(stat -c %i "$rebound_state") cleared" ]] ||
  fail "N's journal is not generation 2, cleared, bound to N's state directory: $(cat "$rebound_etc/tunnel/journal")"
[[ ! -e "$rebound_etc/tunnel/cloudflare/restored" ]] || fail "N still records its tunnel as restored."
for _ in $(seq 1 30); do
  tunnel_ready rebound "$rebound_etc" "$rebound_prefix" "$rebound_image" && break
  sleep 2
done
tunnel_ready rebound "$rebound_etc" "$rebound_prefix" "$rebound_image" || fail "N is not ready through its exposure gate."
pass "tunnel-provision on N takes nothing down while M's connector is listed, then takes M's generation down and makes N's, bound to N's state directory and open through its gate ($(($(date +%s) - started)) s)"

# Published from N with its own connector; and N's backups go on, with N's generation in them.
stand_in rebound "$rebound_prefix" "$rebound_tunnel"
output="$(when_unlocked on_tunnel_host install --answers "$work/rebound-token.answers")" ||
  fail "the install run that publishes N failed: ${output}"
[[ "$output" == *"published: 2 of 2 host names"* ]] || fail "N was not published: ${output}"
[[ "$(cf_records | jq -r 'map(.content) | unique | join(",")')" == "${rebound_tunnel}.cfargotunnel.com" &&
  "$(cf_records | jq length)" == 2 ]] || fail "N's records at the fake do not name its tunnel: $(cf_records)"
output="$(when_unlocked on_tunnel_host backup --answers "$work/rebound.answers")" ||
  fail "N's backup failed: ${output}"
rebound_run="$(sed -n 's/^run=//p' "$rebound_state/backup-status")"
[[ "$output" == *"Backed up: run ${rebound_run}, complete and checked"* ]] || fail "N's backup did not complete: ${output}"
mount -t cifs "$tunnel_share" "$work/read-only" -o "ro,vers=3.1.1,seal,credentials=$work/tunnel-share-new.credentials" ||
  fail "the tunnel part's share could not be mounted read-only with the new password."
rebound_files="$(read_directly "${values[0]}" tunnel-server/ekklesia snapshots --json --tag "ekklesia-run=${rebound_run},ekklesia-part=files" | jq -r '.[0].id')"
[[ "$(read_directly "${values[0]}" tunnel-server/ekklesia dump "$rebound_files" /backup/configuration/etc/tunnel/journal)" == "$(cat "$rebound_etc/tunnel/journal")" ]] ||
  fail "N's backup does not hold N's journal."
umount -- "$work/read-only"
for leak_root in "$rebound_root" "$managed_root"; do
  ! grep -rqF --exclude-dir=.backup -- "$cf_admin" "$leak_root" || fail "the administrative token was written under ${leak_root}."
done
pass "published from N with its own connector, every record naming N's tunnel; N's next backup holds generation 2's journal; the administrative token was written to neither host"
fi # tunnel
