#!/bin/sh
# client-certificate.sh: the client CA of a proxy on another machine, and the certificates it issues
# (ADR 0104 §13, "The client CA", "Issuance"; ADR 0114 §3; slice S3a part 2c). On the host, as root, run
# by ekklesia-install alone. The CA's key never leaves its directory: it is never mounted into a
# container, printed, or passed as an argument.
#
#   sh client-certificate.sh ca <CA directory> <instance>
#       Makes the CA (EC P-256, ten years) when its directory holds none: ca.key (root's, 600) and ca.crt.
#   sh client-certificate.sh issue <CA directory> <name> <minutes> <request file | -> <certificate> [<key>]
#       A certificate for client authentication alone, named <name>, valid for <minutes> from now. From a
#       certificate signing request whose key is EC P-256 or RSA of 3072 bits or more; its subject and
#       extensions are ignored. With `-`, an EC P-256 key is made here instead and written to <key>,
#       root's, 600. Every file is written to a temporary name and renamed.
#   sh client-certificate.sh describe <certificate>
#       `<serial> <SHA-256 fingerprint> <not before> <not after>`: lower-case hex, and RFC 3339 in UTC.
#
# Fixed messages only: no key, request or certificate content is ever printed.
set -eu
umask 077

usage() {
	echo "Usage: sh client-certificate.sh ca <directory> <instance> | issue <directory> <name> <minutes> <request|-> <certificate> [<key>] | describe <certificate>" >&2
	exit 64
}
fail() {
	echo "client-certificate: $1" >&2
	exit "${2:-65}"
}
command -v openssl >/dev/null 2>&1 || fail "openssl is required." 69
CA_DAYS=3650
REQUEST_MAX_BYTES=16384

# utc <openssl date>: RFC 3339, in UTC.
utc() { date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ; }
# asn1 <seconds since the epoch>: openssl's UTCTime.
asn1() { date -u -d "@$1" +%y%m%d%H%M%SZ; }

describe() {
	serial=$(openssl x509 -noout -serial -in "$1" 2>/dev/null | sed -n 's/^serial=\([0-9A-Fa-f]*\)$/\1/p' |
		tr 'A-F' 'a-f' | sed 's/^0*//')
	fingerprint=$(openssl x509 -noout -fingerprint -sha256 -in "$1" 2>/dev/null |
		sed -n 's/^[Ss][Hh][Aa]256 [Ff]ingerprint=//p' | tr -d ':' | tr 'A-F' 'a-f')
	start=$(openssl x509 -noout -startdate -in "$1" 2>/dev/null | sed -n 's/^notBefore=//p')
	end=$(openssl x509 -noout -enddate -in "$1" 2>/dev/null | sed -n 's/^notAfter=//p')
	[ -n "$serial" ] && [ "${#fingerprint}" = 64 ] && [ -n "$start" ] && [ -n "$end" ] ||
		fail "the certificate could not be read."
	printf '%s %s %s %s\n' "$serial" "$fingerprint" "$(utc "$start")" "$(utc "$end")"
}

# key_acceptable <public key PEM file>: EC P-256, or RSA of 3072 bits or more.
key_acceptable() {
	text=$(openssl pkey -pubin -in "$1" -noout -text_pub 2>/dev/null) || return 1
	case "$text" in
	*"ASN1 OID: prime256v1"* | *"NIST CURVE: P-256"*) return 0 ;;
	esac
	case "$text" in
	*Modulus*)
		bits=$(printf '%s\n' "$text" | sed -n 's/^.*Public-Key: (\([0-9]*\) bit).*$/\1/p' | head -n 1)
		[ -n "$bits" ] && [ "$bits" -ge 3072 ]
		;;
	*) return 1 ;;
	esac
}

case "${1-}" in
ca)
	[ "$#" = 3 ] || usage
	directory=$2
	instance=$3
	[ -d "$directory" ] && [ ! -L "$directory" ] || fail "the CA directory does not exist."
	if [ -f "$directory/ca.key" ] && [ -f "$directory/ca.crt" ]; then
		chmod 600 "$directory/ca.key"
		chmod 644 "$directory/ca.crt"
		exit 0
	fi
	[ ! -e "$directory/ca.key" ] && [ ! -e "$directory/ca.crt" ] ||
		fail "the CA directory holds half a CA; it is never made again over one." 66
	trap 'rm -f "$directory/ca.key.next" "$directory/ca.crt.next"' EXIT
	openssl ecparam -name prime256v1 -genkey -noout -out "$directory/ca.key.next" 2>/dev/null ||
		fail "the client CA's key could not be made."
	openssl req -x509 -new -sha256 -days "$CA_DAYS" -key "$directory/ca.key.next" -out "$directory/ca.crt.next" \
		-subj "/O=${instance}/CN=remote proxy client CA" \
		-addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
		-addext "keyUsage=critical,keyCertSign,cRLSign" \
		-addext "subjectKeyIdentifier=hash" 2>/dev/null || fail "the client CA's certificate could not be made."
	chmod 600 "$directory/ca.key.next"
	chmod 644 "$directory/ca.crt.next"
	sync
	mv -f "$directory/ca.key.next" "$directory/ca.key"
	mv -f "$directory/ca.crt.next" "$directory/ca.crt"
	sync
	trap - EXIT
	;;
issue)
	[ "$#" = 6 ] || [ "$#" = 7 ] || usage
	directory=$2
	name=$3
	minutes=$4
	request=$5
	certificate=$6
	key=${7-}
	case "$name" in
	"" | *[!a-z0-9-]* | -*) fail "the name must be lower-case letters, digits and hyphens." 64 ;;
	esac
	case "$minutes" in
	"" | *[!0-9]*) usage ;;
	esac
	[ -f "$directory/ca.key" ] && [ -f "$directory/ca.crt" ] || fail "the client CA is missing." 66
	work=$(mktemp -d)
	trap 'rm -rf "$work"; rm -f "$certificate.next" ${key:+"$key.next"}' EXIT
	if [ "$request" = - ]; then
		[ -n "$key" ] || usage
		openssl ecparam -name prime256v1 -genkey -noout -out "$key.next" 2>/dev/null || fail "the key could not be made."
		chmod 600 "$key.next"
		openssl req -new -sha256 -key "$key.next" -subj "/CN=${name}" -out "$work/request.pem" 2>/dev/null ||
			fail "the key's request could not be made."
	else
		[ -f "$request" ] && [ ! -L "$request" ] || fail "the certificate signing request is not a regular file." 66
		size=$(wc -c <"$request")
		[ "$size" -le "$REQUEST_MAX_BYTES" ] || fail "the certificate signing request is larger than ${REQUEST_MAX_BYTES} bytes."
		openssl req -in "$request" -noout -verify >/dev/null 2>&1 ||
			fail "the file is not a certificate signing request whose signature verifies (PEM)."
		cp -- "$request" "$work/request.pem"
	fi
	openssl req -in "$work/request.pem" -noout -pubkey >"$work/public.pem" 2>/dev/null &&
		key_acceptable "$work/public.pem" || fail "the request's key must be EC P-256, or RSA of 3072 bits or more."
	now=$(date -u +%s)
	: >"$work/index.txt"
	echo "unique_subject = no" >"$work/index.txt.attr"
	# A random serial, 128 bits, positive: never one issued before, whatever the pin list holds.
	openssl rand -hex 16 | sed 's/^./4/' >"$work/serial"
	mkdir "$work/new"
	cat >"$work/ca.cnf" <<EOF
[ ca ]
default_ca = client
[ client ]
dir = $work
database = $work/index.txt
serial = $work/serial
new_certs_dir = $work/new
certificate = $directory/ca.crt
private_key = $directory/ca.key
default_md = sha256
policy = names
email_in_dn = no
copy_extensions = none
unique_subject = no
[ names ]
commonName = supplied
[ usage ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = clientAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
EOF
	# The subject is the proxy's name; the request's own subject and extensions are ignored.
	openssl ca -batch -notext -config "$work/ca.cnf" -in "$work/request.pem" -out "$certificate.next" \
		-subj "/CN=${name}" -extensions usage \
		-startdate "$(asn1 $((now - 60)))" -enddate "$(asn1 $((now + minutes * 60)))" >/dev/null 2>&1 ||
		fail "the client CA could not issue the certificate."
	openssl verify -CAfile "$directory/ca.crt" -purpose sslclient "$certificate.next" >/dev/null 2>&1 ||
		fail "the certificate issued does not verify against the client CA."
	chmod 644 "$certificate.next"
	sync
	mv -f "$certificate.next" "$certificate"
	[ -z "$key" ] || [ "$request" != - ] || mv -f "$key.next" "$key"
	sync
	rm -rf "$work"
	trap - EXIT
	;;
describe)
	[ "$#" = 2 ] || usage
	describe "$2"
	;;
*) usage ;;
esac
