#!/usr/bin/env bash
# What the storage machine of the guided setup's laboratory runs (scripts/setup-lab-storage.Dockerfile):
# two shared folders behind encryption, `backups` and `office`, for one user, and its announcement as
# network storage. LAB_LOGIN and LAB_PASSWORD are that user's, TEST-ONLY.

set -euo pipefail

useradd --no-create-home --shell /usr/sbin/nologin "${LAB_LOGIN:?}"
printf '%s\n%s\n' "${LAB_PASSWORD:?}" "$LAB_PASSWORD" | smbpasswd -s -a "$LAB_LOGIN" >/dev/null
unset LAB_PASSWORD
cat >/etc/samba/smb.conf <<CONF
[global]
  server role = standalone server
  server min protocol = SMB3
  server smb encrypt = required
  map to guest = never
  disable netbios = yes
  smb ports = 445
  load printers = no
  printing = bsd
  printcap name = /dev/null
  disable spoolss = yes
  multicast dns register = no
CONF
for folder in backups office; do
  install -d -o "$LAB_LOGIN" "/srv/$folder"
  printf '[%s]\n  path = /srv/%s\n  read only = no\n  valid users = %s\n' "$folder" "$folder" "$LAB_LOGIN" \
    >>/etc/samba/smb.conf
done
cat >/etc/avahi/services/storage.service <<'SERVICE'
<?xml version="1.0" standalone="no"?>
<!DOCTYPE service-group SYSTEM "avahi-service.dtd">
<service-group>
  <name>church-nas</name>
  <service><type>_smb._tcp</type><port>445</port></service>
</service-group>
SERVICE
install -d /run/dbus
dbus-daemon --system --fork
avahi-daemon --daemonize --no-drop-root
exec smbd --foreground --no-process-group
