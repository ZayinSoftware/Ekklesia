#!/usr/bin/env bash
# The test's installation away from this disposable server, and a fresh one in its place, as before the sitting. Only what
# this kit made itself: the instance named in kit.conf, its GitHub and its work folder. The share keeps its backups.
#   LISTEN_ADDRESS=... SHARE=... SHARE_CREDENTIALS=... bash again.sh
set -Eeuo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$here/kit.conf"
[[ -n "$instance" && -f "$work/install.answers" && -n "$etc_root" && -n "$state_root" ]] || { echo "again: nothing of this kit here" >&2; exit 1; }
[[ "$(bash "$here/kit.sh" state | jq -c .running 2>/dev/null || echo null)" == null ]] || { echo "again: an update is running" >&2; exit 1; }
mapfile -t units < <(find /etc/systemd/system -maxdepth 1 -type f -name "ekklesia-$instance-*" -printf '%f\n')
if ((${#units[@]})); then
  systemctl disable --now "${units[@]}" >/dev/null 2>&1 || true
  (cd /etc/systemd/system && rm -f -- "${units[@]}")
  systemctl daemon-reload
fi
mapfile -t gone < <(docker ps -aq --filter "label=com.docker.compose.project=ekklesia-$instance")
((${#gone[@]} == 0)) || docker rm -f "${gone[@]}" >/dev/null
docker rm -f "$github" >/dev/null 2>&1 || true
mapfile -t gone < <(docker volume ls -q --filter "label=com.docker.compose.project=ekklesia-$instance")
((${#gone[@]} == 0)) || docker volume rm "${gone[@]}" >/dev/null
mapfile -t gone < <(docker network ls -q --filter "label=com.docker.compose.project=ekklesia-$instance")
((${#gone[@]} == 0)) || docker network rm "${gone[@]}" >/dev/null
# The backup service, which isn't part of the project, and the share it is mounted from: unmounted, never emptied.
mapfile -t gone < <(docker ps -a --format '{{.Names}}' | grep -E "^ekklesia-$instance[-_]" || true)
((${#gone[@]} == 0)) || docker rm -f "${gone[@]}" >/dev/null
mapfile -t gone < <(docker network ls --format '{{.Name}}' | grep -E "^ekklesia-$instance[-_]" || true)
((${#gone[@]} == 0)) || docker network rm "${gone[@]}" >/dev/null
share="$state_root/.backup/$instance"
if mountpoint -q "$share"; then
  unit="$(systemd-escape --path --suffix=mount -- "$share")"
  systemctl disable --now "$unit" >/dev/null 2>&1 || umount "$share"
  rm -f -- "/etc/systemd/system/$unit" && systemctl daemon-reload
fi
! mountpoint -q "$share" || { echo "again: the share is still mounted at $share" >&2; exit 1; }
# github.com is the test's own here, which is gone now: the pinned tool it gives out is kept for the next one.
cp -n "$work"/tls/gh_*_linux_amd64.tar.gz "$here/" 2>/dev/null || true
if findmnt -rno TARGET | grep -F -- "$state_root/$instance/"; then echo "again: something is still mounted there" >&2; exit 1; fi
rm -rf -- "${etc_root:?}/${instance:?}" "${state_root:?}/${instance:?}" "${work:?}"
exec bash "$here/prepare.sh" all
