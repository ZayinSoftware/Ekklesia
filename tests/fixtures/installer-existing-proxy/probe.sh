#!/usr/bin/env bash
# probe.sh <installer>: what an installer computes for an installation made by S3a part 1 with
# PROXY=existing, once with the same origin and once with split origins, from fixed inputs and the
# `network` file part 1 recorded. tests/installer.test.ts compares it with golden.txt, which the
# installer on main at 569ba12 (S3a part 1) printed, so an installation made with an existing proxy
# keeps its recorded networking, its ingress overlay, its proxy's routes, and its steps' inputs when a
# later installer runs on it (ADR 0102 S3). Paths under this run's own directory print as <work>.
set -Eeuo pipefail
installer="$1"
fixture="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
[[ "$(tail -n 1 -- "$installer")" == 'main "$@"' ]] || {
  echo "probe: the installer does not end with main \"\$@\"" >&2
  exit 1
}
sed '$d' -- "$installer" >"$work/installer.sh"
mkdir -p "$work/checkout/deploy/postgres" "$work/scripts"
cp -- "$fixture/compose.yaml" "$work/checkout/deploy/compose.yaml"
cp -- "$fixture/pg_hba.conf" "$work/checkout/deploy/postgres/pg_hba.conf"
cp -- "$fixture/Caddyfile.example" "$work/checkout/deploy/Caddyfile.example"
cp -- "$fixture/Caddyfile.split.example" "$work/checkout/deploy/Caddyfile.split.example"
cp -- "$fixture/gen-secrets.sh" "$work/scripts/gen-secrets.sh"

# probe_instance <instance> <origins> <dashboard host name or empty> <subnet>
probe_instance() {
  local name="$1" origins="$2" dashboard="$3" subnet="$4" hosts
  mkdir -p "$work/etc/$name/tls"
  cp -- "$fixture/ca.crt" "$work/etc/$name/tls/ca.crt"
  hosts="$(printf '%s\n' "${name}.example.org" "storage.${name}.example.org" ${dashboard:+"$dashboard"} | sort -u | tr '\n' ' ' | sed 's/ $//')"
  # The `network` file exactly as S3a part 1's write_network recorded it.
  printf 'proxy=existing\norigins=%s\ndashboard-hostname=%s\nprivate=yes\nhostnames=%s\ningress-subnet=%s\n' \
    "$origins" "$dashboard" "$hosts" "$subnet" >"$work/etc/$name/network"
  (
    # shellcheck source=/dev/null
    source "$work/installer.sh"
    checkout="$work/checkout"
    scripts_directory="$work/scripts"
    source_revision=golden-revision
    operator_input=0
    answers[INSTANCE]="$name"
    answers[ETC_ROOT]="$work/etc"
    answers[STATE_ROOT]="$work/state"
    answers[HOSTNAME]="${name}.example.org"
    answers[STORAGE_HOSTNAME]="storage.${name}.example.org"
    answers[PASSWORD_BREACH_CHECK]=off
    resolve_instance
    resolve_install_answers
    # No networking answer given: a re-run takes the recorded ones.
    resolve_network_answers
    install_id="golden-${name}"
    image_tag="ekklesia-${name}:golden"
    printf '=== instance %s (PROXY=existing, ORIGINS=%s)\n' "$name" "$origins"
    printf '== compose arguments\n'
    printf '%s\n' "${compose_args[@]}"
    printf '== the network file a re-run writes\n'
    write_if_changed() { printf '%s\n' "$4"; }
    write_network "$(recorded_network ingress-subnet)"
    printf '== inputs_secrets\n'
    inputs_secrets
    printf '== expected_settings\n'
    expected_settings
    printf '== ingress_content\n'
    ingress_content
    printf '== routes_content\n'
    routes_content
    printf '== ingress_description\n'
    ingress_description
    printf '\n'
    # What the hashes cover, rather than the hashes: they hold this run's own paths, printed as <work>.
    digest_of() { cat; }
    printf '== inputs_ingress (what it hashes)\n'
    inputs_ingress
    printf '== inputs_compose (what it hashes)\n'
    inputs_compose
  )
}

{
  probe_instance x same "" 10.249.220.0/24
  probe_instance m split dashboard.m.example.org 10.249.221.0/24
} | sed "s#${work}#<work>#g"
