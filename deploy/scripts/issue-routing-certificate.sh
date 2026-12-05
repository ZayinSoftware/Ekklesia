#!/bin/sh
# Issues the routing service's certificate from the installation-private CA (ADR 0104 §12, slice S3a
# part 2a): one key, and one certificate naming exactly the installation's host names, for the
# Ekklesia-managed routing service that an operator's proxy (PROXY=other) or a tunnel connector
# reaches over HTTPS. Whoever connects verifies it against the installation CA. No ACME is involved.
#
#   sudo sh deploy/scripts/issue-routing-certificate.sh <tls directory> <output directory> <host name>...
#
# The TLS directory is init-tls.sh's: its ca.crt and ca.key sign the certificate. An existing
# certificate is kept while it names exactly the host names given, chains to the CA, and has more than
# 30 days left; otherwise a new key and certificate replace it, each written to a temporary name and
# renamed. No private key is ever printed.
#
# Output (in the output directory): routing.key (root only) and routing.crt.
set -eu
umask 077
usage() {
	echo "Usage: sh issue-routing-certificate.sh <tls directory> <output directory> <host name>..." >&2
	exit 64
}
[ "$#" -ge 3 ] || usage
tls=$1
out=$2
shift 2
case "$tls$out" in
-*) usage ;;
esac
SERVER_DAYS=825
RENEW_SECONDS=2592000

command -v openssl >/dev/null 2>&1 || {
	echo "issue-routing-certificate: openssl is required." >&2
	exit 69
}
[ -f "$tls/ca.crt" ] || {
	echo "issue-routing-certificate: the installation CA's certificate is not in the TLS directory." >&2
	exit 66
}

# The host names wanted, as a sorted, comma-separated list of DNS entries.
wanted=$(for name in "$@"; do printf 'DNS:%s\n' "$name"; done | sort -u | paste -sd, -)

# current_names <certificate>: its DNS names, in the same form.
current_names() {
	openssl x509 -noout -ext subjectAltName -in "$1" 2>/dev/null |
		tr ',' '\n' | sed -n 's/^[[:space:]]*\(DNS:[^[:space:]]*\)[[:space:]]*$/\1/p' | sort -u | paste -sd, -
}

# matches <certificate> <key>: the certificate is for this key.
matches() {
	[ "$(openssl x509 -noout -pubkey -in "$1" 2>/dev/null)" = "$(openssl pkey -pubout -in "$2" 2>/dev/null)" ] &&
		[ -n "$(openssl pkey -pubout -in "$2" 2>/dev/null)" ]
}

if [ -f "$out/routing.key" ] && [ -f "$out/routing.crt" ] &&
	[ "$(current_names "$out/routing.crt")" = "$wanted" ] && matches "$out/routing.crt" "$out/routing.key" &&
	openssl verify -CAfile "$tls/ca.crt" "$out/routing.crt" >/dev/null 2>&1 &&
	openssl x509 -noout -checkend "$RENEW_SECONDS" -in "$out/routing.crt" >/dev/null 2>&1; then
	chmod 600 "$out/routing.key"
	chmod 644 "$out/routing.crt"
	echo "issue-routing-certificate: keeping the routing certificate in $out"
	exit 0
fi

[ -f "$tls/ca.key" ] || {
	echo "issue-routing-certificate: the installation CA's private key is not in the TLS directory, so the routing certificate cannot be issued or renewed. Put the installation's ca.key back in that directory, and run the installer again (deploy/README.md, \"Behind a proxy on this host\")." >&2
	exit 66
}

mkdir -p "$out"
extensions=$(mktemp)
request=$(mktemp)
trap 'rm -f "$extensions" "$request" "$out/routing.key.next" "$out/routing.crt.next"' EXIT
cat >"$extensions" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=$wanted
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF
openssl ecparam -name prime256v1 -genkey -noout -out "$out/routing.key.next"
openssl req -new -sha256 -key "$out/routing.key.next" -subj "/CN=Ekklesia routing service" -out "$request"
openssl x509 -req -sha256 -days "$SERVER_DAYS" -in "$request" \
	-CA "$tls/ca.crt" -CAkey "$tls/ca.key" -CAcreateserial -CAserial "$tls/ca.srl" \
	-extfile "$extensions" -out "$out/routing.crt.next" 2>/dev/null
chmod 600 "$out/routing.key.next" "$tls/ca.srl"
chmod 644 "$out/routing.crt.next"
# The key first, then the certificate: a run killed between the two leaves a key that no longer
# matches its certificate, so the next run issues both again rather than keeping either.
mv -f "$out/routing.key.next" "$out/routing.key"
mv -f "$out/routing.crt.next" "$out/routing.crt"
sync
trap 'rm -f "$extensions" "$request"' EXIT
echo "issue-routing-certificate: issued the routing certificate in $out"
