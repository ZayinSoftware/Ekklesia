#!/bin/sh
# The installation's own CAs and the server certificates they sign (ADR 0112 §8, ADR 0104 §12): the one
# issuer of every leaf, and how each is checked and replaced. It is generic over CAs: every command
# takes the CA's directory. Today that is the installation CA, which signs the `postgres` and
# `object-storage` certificates and the routing service's: init-tls.sh makes it and the first two
# leaves, and the installer renews all three through here. A browser-facing CA (ADR 0112 §3a) reuses it
# with its own directory, lifetime and name constraints. No ACME is involved, and no private key is
# ever printed.
#
#   sh server-certificate.sh new-authority <directory> <common name> [<permitted host name>...]
#   sh server-certificate.sh authority <CA directory>
#   sh server-certificate.sh days      <CA directory> <most days>
#   sh server-certificate.sh check     <CA directory> <directory> <name> <host name>...
#   sh server-certificate.sh stage     <CA directory> <directory> <name> <key owner> <most days> <common name> <host name>...
#   sh server-certificate.sh commit    <directory> <name>
#   sh server-certificate.sh resume    <directory> <name>
#   sh server-certificate.sh rollback  <directory> <name>
#   sh server-certificate.sh settle    <directory> <name>
#
# A CA's directory holds it:
#   ca.key  the key that signs. Renewal needs it, so it stays on the server (keep a copy offline too).
#   ca.crt  the trust every verifier is given: the CA's certificate, or, while the CA is being rotated
#           (`ekklesia-install ca-rotate`), the old CA's and the new one's. The certificate that signs
#           is the one in it whose public key is ca.key's.
#
# new-authority makes a CA, ca.key and ca.crt in <directory>, for 3650 days: a CA's first (init-tls.sh
# for the installation CA), or the next one a rotation brings in. An existing ca.key is kept, and its
# certificate made; an existing ca.crt is never replaced. With permitted host names, the certificate
# carries a critical Name Constraints extension permitting exactly those names and excluding every IP
# address, IPv4 and IPv6, so whoever trusts it trusts it for them alone. The exclusion is needed: by
# RFC 5280 a name form with no subtree of its own is not constrained at all, so a CA that permits only
# host names could otherwise sign for any address (a router's or a NAS's admin page).
#
# An address-only trial (ADR 0125) is reached by an IPv4 address, not host names. Wherever a host name
# is given, an IPv4 address, with or without `:<port>`, stands for that address: a certificate names it
# as an IP subject alternative name (a port is no part of a certificate's name), and a CA permitted it
# permits that one address alone, as a subtree with a 32-bit mask. A CA that permits an address and no
# host name permits the host name `invalid` too, which never exists (RFC 6761), so it signs for no host
# name at all.
#
# authority prints one line, `<state> <reason> <not before> <not after> <certificates in ca.crt>`: the
# state is `valid`, `keyless` (ca.key is not there: nothing can be issued) or `damaged`, the dates the
# signing certificate's, in UTC (`-` when unknown).
#
# days prints how many whole days a leaf issued now may last: at most <most days>, and never past the
# signing certificate's end (a leaf never outlives its CA). 0 means none can be issued.
#
# check prints one line, `<state> <reason> <not before> <not after>`, for <directory>/<name>.crt and
# .key, which must name exactly the host names given:
#   valid    ok
#   due      key-mismatch, untrusted (it does not chain to ca.crt), issuer (another CA in ca.crt signed
#            it, during a rotation), names, expired, last-third (less than a third of its lifetime is
#            left), beyond-authority (it outlives the CA that signs)
#   damaged  missing-key, unreadable-key, missing-certificate, unreadable-certificate
# A due certificate is renewed from ca.key; damaged material is never replaced here.
#
# stage issues a new key and certificate as <name>.key.next and <name>.crt.next, synced, for at most
# <most days> and never past the CA's end: the key owned by <key owner> (a numeric uid), mode 600, the
# certificate root's, mode 644. It changes nothing in
# use. commit then replaces the pair: the pair in use is kept as <name>.key.previous and
# <name>.crt.previous (hard links), the journal <name>.renewal says `committed`, the two staged files
# are renamed over the pair, and the journal says `installed`. resume finishes whatever an interruption
# left: an uncommitted stage is removed (the pair in use was never touched), a committed one is
# renamed into place, and an interrupted roll-back is finished. It prints the journal's state: `none`,
# `installed` or `rolled-back`. rollback puts the previous pair back, by the same journal; settle
# ends a replacement, removing the journal and the previous pair.
#
# So whatever stops a replacement, the next run finds the old pair or the new one, never a mix, and
# finishes it: between the journal's `committed` and its `installed`, the staged files that are still
# there are exactly what remains to rename.
#
# EKKLESIA_INSTALL_FAULT=certificates:<point> kills it at that point, for the installer's tests only:
# stage (the key half written), commit (journal written, nothing renamed), between (the key renamed,
# the certificate not), rollback (the key put back, the certificate not). certificates:refuse stages a
# key its service cannot read (root's, mode 000), which the service then refuses. Never set it on an
# installation.
set -eu
umask 077

CA_DAYS=3650

usage() {
	sed -n 's/^#   \(sh server-certificate.sh .*\)$/Usage: \1/p' "$0" >&2
	exit 64
}

fail() {
	echo "server-certificate: $*" >&2
	exit 1
}

fault() {
	if [ "${EKKLESIA_INSTALL_FAULT:-}" = "certificates:$1" ]; then
		echo "server-certificate: fault injected at certificates:$1" >&2
		kill -KILL $$
	fi
}

need_openssl() {
	command -v openssl >/dev/null 2>&1 || {
		echo "server-certificate: openssl is required." >&2
		exit 69
	}
}

# sync_path <path>...: GNU sync syncs those files and directories; elsewhere, everything.
sync_path() {
	sync -- "$@" 2>/dev/null || sync
}

# utc <openssl date>: RFC 3339 in UTC, or `-`.
utc() {
	date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || printf '%s' -
}

# epoch <openssl date>: seconds since the epoch.
epoch() {
	date -u -d "$1" +%s
}

field() { # field <certificate> <startdate|enddate>
	openssl x509 -noout "-$2" -in "$1" 2>/dev/null | sed 's/^[^=]*=//'
}

certificate_key() { openssl x509 -noout -pubkey -in "$1" 2>/dev/null; }
private_key() { openssl pkey -pubout -in "$1" 2>/dev/null; }

# address <host name>: the IPv4 address that stands for a host name, without its port (ADR 0125), or
# nothing when the host name is one.
address() {
	printf '%s\n' "$1" | sed -n 's/^\([0-9]\{1,3\}\.[0-9]\{1,3\}\.[0-9]\{1,3\}\.[0-9]\{1,3\}\)\(:[0-9]\{1,5\}\)\{0,1\}$/\1/p'
}

# names <certificate>: its DNS names and IP addresses, sorted, comma-separated.
names() {
	openssl x509 -noout -ext subjectAltName -in "$1" 2>/dev/null |
		tr ',' '\n' | sed -n -e 's/^[[:space:]]*\(DNS:[^[:space:]]*\)[[:space:]]*$/\1/p' \
		-e 's/^[[:space:]]*IP Address:\([^[:space:]]*\)[[:space:]]*$/IP:\1/p' | sort -u | paste -sd, -
}

# wanted_names <host name>...: in the same form.
wanted_names() {
	for host in "$@"; do
		ip=$(address "$host")
		if [ -n "$ip" ]; then printf 'IP:%s\n' "$ip"; else printf 'DNS:%s\n' "$host"; fi
	done | sort -u | paste -sd, -
}

# split_bundle <bundle> <directory>: each certificate in it as <directory>/<n>.pem; prints the count.
split_bundle() {
	awk -v dir="$2" '
		/^-----BEGIN CERTIFICATE-----$/ { n++; file = dir "/" n ".pem"; inside = 1 }
		inside { print > file }
		/^-----END CERTIFICATE-----$/ { inside = 0; close(file) }
		END { print n + 0 }' "$1"
}

# signer <tls directory> <work directory>: the certificate in ca.crt whose public key is ca.key's, as
# <work directory>/signer.pem. Status 1 when there is none, 2 when ca.key is missing or unreadable.
signer() {
	signing_key=$(private_key "$1/ca.key") || return 2
	[ -n "$signing_key" ] || return 2
	count=$(split_bundle "$1/ca.crt" "$2")
	i=1
	while [ "$i" -le "$count" ]; do
		if [ "$(certificate_key "$2/$i.pem")" = "$signing_key" ]; then
			cp "$2/$i.pem" "$2/signer.pem"
			return 0
		fi
		i=$((i + 1))
	done
	return 1
}

work=""
cleanup() {
	if [ -n "$work" ]; then rm -rf -- "${work:?}"; fi
}
trap cleanup EXIT
new_work() {
	cleanup
	work=$(mktemp -d)
}

# new_authority <directory> <common name> [<permitted host name>...]
new_authority() {
	directory=$1
	common=$2
	shift 2
	[ ! -e "$directory/ca.crt" ] || fail "$directory/ca.crt exists; a CA's certificate is never replaced."
	constraints=""
	permitted_hosts=""
	permitted_addresses=""
	for host in "$@"; do
		ip=$(address "$host")
		if [ -z "$ip" ]; then
			permitted_hosts="${permitted_hosts:+$permitted_hosts,}permitted;DNS:$host"
		else
			case ",$permitted_addresses," in
			*",permitted;IP:$ip/255.255.255.255,"*) ;;
			*) permitted_addresses="${permitted_addresses:+$permitted_addresses,}permitted;IP:$ip/255.255.255.255" ;;
			esac
		fi
	done
	if [ -n "$permitted_addresses" ]; then
		# Its addresses alone, and no host name unless one is permitted (ADR 0125).
		constraints="${permitted_hosts:-permitted;DNS:invalid},$permitted_addresses"
	elif [ -n "$permitted_hosts" ]; then
		# Every IPv4 and IPv6 address excluded, written as OpenSSL reads an address and its mask.
		constraints="$permitted_hosts,excluded;IP:0.0.0.0/0.0.0.0,excluded;IP:::/::"
	fi
	set -- "$directory" "$common"
	mkdir -p "$1"
	if [ ! -e "$1/ca.key" ]; then
		openssl ecparam -name prime256v1 -genkey -noout -out "$1/ca.key.next"
		chmod 600 "$1/ca.key.next"
		sync_path "$1/ca.key.next"
		mv -f "$1/ca.key.next" "$1/ca.key"
	fi
	openssl req -x509 -new -sha256 -days "$CA_DAYS" -key "$1/ca.key" -out "$1/ca.crt.next" \
		-subj "/CN=$2" \
		-addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
		-addext "keyUsage=critical,keyCertSign,cRLSign" \
		-addext "subjectKeyIdentifier=hash" \
		${constraints:+-addext "nameConstraints=critical,$constraints"}
	chmod 644 "$1/ca.crt.next"
	sync_path "$1/ca.crt.next"
	mv -f "$1/ca.crt.next" "$1/ca.crt"
	sync_path "$1"
}

# authority <tls>
authority() {
	tls=$1
	if [ ! -f "$tls/ca.crt" ]; then
		echo "damaged missing-certificate - - 0"
		return 0
	fi
	new_work
	count=$(split_bundle "$tls/ca.crt" "$work")
	if [ "$count" -eq 0 ] || ! openssl x509 -noout -in "$work/1.pem" 2>/dev/null; then
		echo "damaged unreadable-certificate - - $count"
		return 0
	fi
	if [ ! -e "$tls/ca.key" ]; then
		# Without the key, a single certificate is the CA's; during a rotation, nothing says which signs.
		if [ "$count" -eq 1 ]; then
			echo "keyless missing-key $(utc "$(field "$work/1.pem" startdate)") $(utc "$(field "$work/1.pem" enddate)") 1"
		else
			echo "keyless missing-key - - $count"
		fi
		return 0
	fi
	status=0
	signer "$tls" "$work" || status=$?
	case "$status" in
	0) echo "valid ok $(utc "$(field "$work/signer.pem" startdate)") $(utc "$(field "$work/signer.pem" enddate)") $count" ;;
	2) echo "damaged unreadable-key - - $count" ;;
	*) echo "damaged key-mismatch - - $count" ;;
	esac
}

# lifetime <tls> <most>: the whole days, at most <most>, that the signing certificate outlasts, with a
# minute to spare for the signing itself.
lifetime() {
	signer "$1" "$work" || fail "the installation CA's key (ca.key) is missing, unreadable, or not the key of any certificate in ca.crt."
	low=0
	high=$2
	while [ "$low" -lt "$high" ]; do
		middle=$(((low + high + 1) / 2))
		if openssl x509 -noout -checkend $((middle * 86400 + 60)) -in "$work/signer.pem" >/dev/null 2>&1; then
			low=$middle
		else
			high=$((middle - 1))
		fi
	done
	echo "$low"
}

# check <tls> <directory> <name> <host name>...
check() {
	tls=$1
	dir=$2
	name=$3
	shift 3
	wanted=$(wanted_names "$@")
	key="$dir/$name.key"
	certificate="$dir/$name.crt"
	if [ ! -e "$key" ]; then
		echo "damaged missing-key - -"
		return 0
	fi
	key_public=$(private_key "$key") || key_public=""
	if [ -z "$key_public" ]; then
		echo "damaged unreadable-key - -"
		return 0
	fi
	if [ ! -e "$certificate" ]; then
		echo "damaged missing-certificate - -"
		return 0
	fi
	start=$(field "$certificate" startdate)
	end=$(field "$certificate" enddate)
	if [ -z "$start" ] || [ -z "$end" ]; then
		echo "damaged unreadable-certificate - -"
		return 0
	fi
	dates="$(utc "$start") $(utc "$end")"
	if [ "$(certificate_key "$certificate")" != "$key_public" ]; then
		echo "due key-mismatch $dates"
		return 0
	fi
	if ! openssl verify -no_check_time -CAfile "$tls/ca.crt" "$certificate" >/dev/null 2>&1; then
		echo "due untrusted $dates"
		return 0
	fi
	new_work
	signing=""
	if signer "$tls" "$work" 2>/dev/null; then
		signing="$work/signer.pem"
		if ! openssl verify -no_check_time -CAfile "$signing" "$certificate" >/dev/null 2>&1; then
			echo "due issuer $dates"
			return 0
		fi
	fi
	if [ "$(names "$certificate")" != "$wanted" ]; then
		echo "due names $dates"
		return 0
	fi
	if ! openssl x509 -noout -checkend 0 -in "$certificate" >/dev/null 2>&1; then
		echo "due expired $dates"
		return 0
	fi
	now=$(date -u +%s)
	first=$(epoch "$start")
	last=$(epoch "$end")
	if [ $((3 * (last - now))) -lt $((last - first)) ]; then
		echo "due last-third $dates"
		return 0
	fi
	if [ -n "$signing" ] && [ "$last" -gt "$(epoch "$(field "$signing" enddate)")" ]; then
		echo "due beyond-authority $dates"
		return 0
	fi
	echo "valid ok $dates"
}

# stage <tls> <directory> <name> <owner> <most days> <common name> <host name>...
stage() {
	tls=$1
	dir=$2
	name=$3
	owner=$4
	most=$5
	common=$6
	shift 6
	case "$owner$most" in
	*[!0-9]*) usage ;;
	esac
	[ -n "$owner" ] && [ "$most" -ge 1 ] || usage
	wanted=$(wanted_names "$@")
	[ -f "$tls/ca.crt" ] || fail "the installation CA's certificate (ca.crt) is not in $tls."
	[ -f "$tls/ca.key" ] || fail "the installation CA's key (ca.key) is not in $tls, so no certificate can be issued or renewed. Put it back, and run again."
	new_work
	days=$(lifetime "$tls" "$most")
	[ "$days" -ge 1 ] || fail "the installation CA ends in less than a day, so no certificate can be issued from it: rotate it (ekklesia-install ca-rotate)."
	mkdir -p "$dir"
	rm -f -- "${dir:?}/${name:?}.key.next" "${dir:?}/${name:?}.crt.next"
	cat >"$work/extensions" <<EXTENSIONS
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=$wanted
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EXTENSIONS
	openssl ecparam -name prime256v1 -genkey -noout -out "$dir/$name.key.next"
	fault stage
	openssl req -new -sha256 -key "$dir/$name.key.next" -subj "/CN=$common" -out "$work/request"
	openssl x509 -req -sha256 -days "$days" -in "$work/request" \
		-CA "$work/signer.pem" -CAkey "$tls/ca.key" -CAcreateserial -CAserial "$tls/ca.srl" \
		-extfile "$work/extensions" -out "$dir/$name.crt.next" 2>/dev/null ||
		fail "the certificate for $name could not be issued from the installation CA."
	chmod 600 "$tls/ca.srl" "$dir/$name.key.next"
	chmod 644 "$dir/$name.crt.next"
	if [ "${EKKLESIA_INSTALL_FAULT:-}" = certificates:refuse ]; then
		owner=0
		chmod 000 "$dir/$name.key.next"
	fi
	if [ "$(id -u)" -eq 0 ]; then
		chown "$owner:$owner" "$dir/$name.key.next"
		chown 0:0 "$dir/$name.crt.next" "$tls/ca.srl"
	fi
	sync_path "$dir/$name.key.next" "$dir/$name.crt.next"
	echo "server-certificate: staged a certificate for $name, for $days days"
}

journal_state() { # journal_state <directory> <name>
	sed -n 's/^state=//p' "$1/$2.renewal" 2>/dev/null | head -n 1
}

write_journal() { # write_journal <directory> <name> <state>
	printf 'state=%s\n' "$3" >"$1/$2.renewal.next"
	chmod 600 "$1/$2.renewal.next"
	sync_path "$1/$2.renewal.next"
	mv -f "$1/$2.renewal.next" "$1/$2.renewal"
	sync_path "$1"
}

# commit <directory> <name>
commit() {
	dir=$1
	name=$2
	[ -z "$(journal_state "$dir" "$name")" ] || fail "a replacement of $name is already under way; resume it first."
	[ -f "$dir/$name.key.next" ] && [ -f "$dir/$name.crt.next" ] || fail "nothing is staged for $name."
	if [ "${EKKLESIA_INSTALL_FAULT:-}" != certificates:refuse ]; then
		[ "$(certificate_key "$dir/$name.crt.next")" = "$(private_key "$dir/$name.key.next" || true)" ] ||
			fail "the staged certificate for $name is not for its staged key."
	fi
	rm -f -- "${dir:?}/${name:?}.key.previous" "${dir:?}/${name:?}.crt.previous"
	[ ! -e "$dir/$name.key" ] || ln -f "$dir/$name.key" "$dir/$name.key.previous"
	[ ! -e "$dir/$name.crt" ] || ln -f "$dir/$name.crt" "$dir/$name.crt.previous"
	sync_path "$dir"
	write_journal "$dir" "$name" committed
	fault commit
	mv -f "$dir/$name.key.next" "$dir/$name.key"
	fault between
	mv -f "$dir/$name.crt.next" "$dir/$name.crt"
	sync_path "$dir"
	write_journal "$dir" "$name" installed
}

finish_rollback() { # finish_rollback <directory> <name>
	[ ! -e "$1/$2.key.previous" ] || mv -f "$1/$2.key.previous" "$1/$2.key"
	fault rollback
	[ ! -e "$1/$2.crt.previous" ] || mv -f "$1/$2.crt.previous" "$1/$2.crt"
	sync_path "$1"
	write_journal "$1" "$2" rolled-back
}

# resume <directory> <name>
resume() {
	dir=$1
	name=$2
	case "$(journal_state "$dir" "$name")" in
	'')
		rm -f -- "${dir:?}/${name:?}.key.next" "${dir:?}/${name:?}.crt.next" "${dir:?}/${name:?}.renewal.next"
		[ ! -d "$dir" ] || sync_path "$dir"
		echo none
		;;
	committed)
		[ ! -e "$dir/$name.key.next" ] || mv -f "$dir/$name.key.next" "$dir/$name.key"
		[ ! -e "$dir/$name.crt.next" ] || mv -f "$dir/$name.crt.next" "$dir/$name.crt"
		sync_path "$dir"
		write_journal "$dir" "$name" installed
		echo installed
		;;
	installed) echo installed ;;
	rolling-back)
		finish_rollback "$dir" "$name"
		echo rolled-back
		;;
	rolled-back) echo rolled-back ;;
	*) fail "the journal of $name's replacement ($dir/$name.renewal) is not one this script wrote." ;;
	esac
}

# rollback <directory> <name>
rollback() {
	dir=$1
	name=$2
	[ "$(journal_state "$dir" "$name")" = installed ] || fail "no installed replacement of $name to roll back."
	[ -f "$dir/$name.key.previous" ] && [ -f "$dir/$name.crt.previous" ] ||
		fail "the pair $name replaced is not kept, so it cannot be put back."
	write_journal "$dir" "$name" rolling-back
	finish_rollback "$dir" "$name"
}

# settle <directory> <name>
settle() {
	rm -f -- "${1:?}/${2:?}.key.previous" "${1:?}/${2:?}.crt.previous" "${1:?}/${2:?}.renewal"
	[ ! -d "$1" ] || sync_path "$1"
}

[ "$#" -ge 2 ] || usage
command=$1
shift
case "$command" in
new-authority)
	[ "$#" -ge 2 ] || usage
	need_openssl
	new_authority "$@"
	;;
authority)
	[ "$#" -eq 1 ] || usage
	need_openssl
	authority "$1"
	;;
days)
	[ "$#" -eq 2 ] || usage
	case "$2" in '' | *[!0-9]*) usage ;; esac
	need_openssl
	new_work
	lifetime "$1" "$2"
	;;
check)
	[ "$#" -ge 4 ] || usage
	need_openssl
	check "$@"
	;;
stage)
	[ "$#" -ge 7 ] || usage
	need_openssl
	stage "$@"
	;;
commit | resume | rollback | settle)
	[ "$#" -eq 2 ] || usage
	need_openssl
	"$command" "$1" "$2"
	;;
*) usage ;;
esac
