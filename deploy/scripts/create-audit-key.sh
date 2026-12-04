#!/bin/sh
# Creates the security audit's Ed25519 checkpoint signing key (ADR 0080 §6, ADR 0081 §9, ADR 0084 §6;
# plan task 12), in a host directory that only the `audit` service mounts.
#
#   sh deploy/scripts/create-audit-key.sh /etc/ekklesia/audit-key "$EKKLESIA_IMAGE"
#
# Everything happens in one-shot containers of the Ekklesia image with no network, so this works the
# same wherever the Docker daemon runs, and the private key never passes through this shell, a pipe,
# or a log: it is generated inside the container, as the image's user (uid 1000), and written straight
# into the directory. The directory is made owned by that user, mode 700; the private key is mode 600,
# created exclusively (an existing key is never replaced); its public half is beside it, mode 644. The
# command prints the fingerprint and the public key line: keep that line OFF this server (on paper,
# or in the recovery kit once Stage 2.5 provides one).
#
# Keep the directory out of every database backup, and back the key up as its own item. Rotation,
# escrow, and compromise response are not implemented yet (ADR 0081 §9).

set -eu

if [ "$#" -ne 2 ]; then
	echo "Usage: sh deploy/scripts/create-audit-key.sh <key-directory> <ekklesia-image>" >&2
	exit 64
fi
directory=$1
image=$2

# Ownership only: the directory, for the image's user. Refuses before anything is written if a key
# is already there.
docker run --rm --network none --read-only --user 0:0 --cap-drop ALL --cap-add CHOWN \
	--cap-add FOWNER --security-opt no-new-privileges -v "$directory:/key" --entrypoint sh "$image" -ec '
		if [ -e /key/signing-key.pem ] || [ -e /key/signing-key.pem.pub ]; then
			echo "create-audit-key: a key already exists in that directory; it is never replaced." >&2
			exit 3
		fi
		chown 1000:1000 /key
		chmod 700 /key'

docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
	--user 1000:1000 -v "$directory:/run/ekklesia/audit-key" \
	--entrypoint node "$image" core/dist/cli/audit-signing-key.js create \
	--out /run/ekklesia/audit-key/signing-key.pem
