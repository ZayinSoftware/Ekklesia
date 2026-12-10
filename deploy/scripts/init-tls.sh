#!/bin/sh
# Creates the installation-private CA (once) and the two server certificates the reference
# deployment needs (ADR 0044): `postgres` for the database and `object-storage` for SeaweedFS.
#
#   sudo sh deploy/scripts/init-tls.sh /etc/ekklesia/tls
#
# Idempotent. It creates only what is missing, and never overwrites an existing file: the CA is never
# made again (its key is never made beside an existing certificate), and a server certificate and its
# key are issued together, by server-certificate.sh, never past the CA's own end. Renewing a server
# certificate before it ends is the installer's (ADR 0112 §8: `ekklesia-install` renews each in the last
# third of its lifetime, from ca.key), as is rotating the CA (`ekklesia-install ca-rotate`); a manual
# deployment renews one by removing both its files deliberately and running this again. Ownership and
# modes are re-applied on every run, which needs root; a non-root run creates what is missing and then
# stops before that step, saying so. No private key is ever printed.
#
# Output (in the directory given):
#   ca.key              the CA's private key. Root only. Renewal issues from it, so it stays on the
#                       server; keep a copy offline too, with the installation's backups.
#   ca.crt              the CA certificate. Public. Mounted into api, migrate, and proxy.
#   postgres.crt/.key   for the name `postgres`; the key is owned by PostgreSQL's uid (70).
#   object-storage.crt/.key  for the name `object-storage`; the key is owned by SeaweedFS's uid (1000).

set -eu

umask 077

usage() {
	echo "Usage: sh init-tls.sh <output directory>" >&2
	exit 64
}

[ "$#" -eq 1 ] || usage
out=$1
case "$out" in
-*) usage ;;
esac

# The uids the two images run their servers as: postgres:18.4-alpine3.24 (postgres) and
# chrislusf/seaweedfs:4.28 (seaweed). Each server refuses or fails to read a key it cannot own.
# How long a server certificate lasts at most; never past the CA's end (server-certificate.sh).
SERVER_DAYS=825
POSTGRES_UID=${EKKLESIA_POSTGRES_UID:-70}
SEAWEED_UID=${EKKLESIA_SEAWEED_UID:-1000}

mkdir -p "$out"
chmod 700 "$out"

created=""

# Only generating needs openssl. A later root-only pass that applies ownership to files that already
# exist runs without it, in any image that has a POSIX shell.
require_openssl() {
	command -v openssl >/dev/null 2>&1 || {
		echo "init-tls: openssl is required to create keys and certificates." >&2
		exit 69
	}
}

note_created() {
	created="$created $1"
}

# The shared issuer (server-certificate.sh), beside this script.
issuer="$(dirname -- "$0")/server-certificate.sh"

# The CA, once. A certificate without its key is a CA that can no longer sign: a new key beside it
# would issue certificates nothing trusts, so its key is never made again. A deployment may keep
# ca.key offline; then nothing is issued here, and a missing server certificate is refused.
keyless=0
if [ -e "$out/ca.crt" ] && [ ! -e "$out/ca.key" ]; then
	keyless=1
	echo "init-tls: keeping existing $out/ca.crt; its key (ca.key) is not here, so nothing can be issued from it, and it is never made again"
elif [ -e "$out/ca.crt" ]; then
	echo "init-tls: keeping existing $out/ca.key and $out/ca.crt"
else
	require_openssl
	[ -e "$out/ca.key" ] || note_created ca.key
	sh "$issuer" new-authority "$out" "Ekklesia installation CA"
	note_created ca.crt
fi

# issue <name> <owner uid>: a key and a certificate whose only subject alternative name is <name>, the
# Compose service name the client verifies against. Both are kept when both exist; otherwise both are
# issued anew, together, so a key is never left beside a certificate for another.
issue() {
	name=$1
	if [ -e "$out/$name.key" ] && [ -e "$out/$name.crt" ]; then
		echo "init-tls: keeping existing $out/$name.key and $out/$name.crt"
		return 0
	fi
	if [ "$keyless" -eq 1 ]; then
		echo "init-tls: $out/$name.crt or its key is missing, and the CA's key (ca.key) is not here to issue them: restore ca.key, or both files, from a backup." >&2
		exit 65
	fi
	require_openssl
	sh "$issuer" resume "$out" "$name" >/dev/null
	sh "$issuer" stage "$out" "$out" "$name" "$2" "$SERVER_DAYS" "$name" "$name" >/dev/null
	sh "$issuer" commit "$out" "$name"
	sh "$issuer" settle "$out" "$name"
	note_created "$name.key"
	note_created "$name.crt"
}

issue postgres "$POSTGRES_UID"
issue object-storage "$SEAWEED_UID"

# Public material is world-readable; private keys are readable only by the process that needs them.
chmod 644 "$out/ca.crt" "$out/postgres.crt" "$out/object-storage.crt"
chmod 600 "$out/postgres.key" "$out/object-storage.key"
[ ! -e "$out/ca.key" ] || chmod 600 "$out/ca.key"
[ -e "$out/ca.srl" ] && chmod 600 "$out/ca.srl"

if [ -n "$created" ]; then
	echo "init-tls: created$created in $out"
else
	echo "init-tls: nothing to create in $out"
fi

if [ "$(id -u)" -ne 0 ]; then
	echo "init-tls: ownership not applied: re-run as root to give postgres.key to uid $POSTGRES_UID and object-storage.key to uid $SEAWEED_UID." >&2
	exit 77
fi

chown root:root "$out" "$out/ca.crt" "$out/postgres.crt" "$out/object-storage.crt"
[ ! -e "$out/ca.key" ] || chown root:root "$out/ca.key"
[ -e "$out/ca.srl" ] && chown root:root "$out/ca.srl"
chown "$POSTGRES_UID:$POSTGRES_UID" "$out/postgres.key"
chown "$SEAWEED_UID:$SEAWEED_UID" "$out/object-storage.key"
# The directory itself must be traversable by the two server uids for their bind mounts.
chmod 755 "$out"

echo "init-tls: postgres.key is owned by uid $POSTGRES_UID and object-storage.key by uid $SEAWEED_UID (mode 600)."
echo
echo "Set EKKLESIA_TLS_DIR=$out in deploy/.env, and put this line in ekklesia.env (the CA"
echo "certificate is public; this is not a secret):"
echo
printf 'EKKLESIA_DATABASE_CA="%s"\n' "$(awk 'BEGIN { ORS = "\\n" } { print }' "$out/ca.crt")"
