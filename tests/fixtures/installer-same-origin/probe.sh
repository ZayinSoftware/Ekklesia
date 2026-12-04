#!/usr/bin/env bash
# probe.sh <installer>: what an installer computes for a same-origin installation given no networking
# answers, from fixed inputs. tests/installer.test.ts compares it with golden.txt, which the installer
# on main before S3a (5dc516a) printed, so an installation made before S3a keeps every setting, input
# digest and Compose argument when S3a's installer runs on it (ADR 0102 S3). Paths under this run's
# own directory print as <work>.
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
mkdir -p "$work/etc/main/tls" "$work/checkout/deploy/postgres" "$work/scripts"
cp -- "$fixture/ca.crt" "$work/etc/main/tls/ca.crt"
cp -- "$fixture/compose.yaml" "$work/checkout/deploy/compose.yaml"
cp -- "$fixture/pg_hba.conf" "$work/checkout/deploy/postgres/pg_hba.conf"
cp -- "$fixture/gen-secrets.sh" "$work/scripts/gen-secrets.sh"
(
  # shellcheck source=/dev/null
  source "$work/installer.sh"
  checkout="$work/checkout"
  scripts_directory="$work/scripts"
  operator_input=0
  answers[INSTANCE]=main
  answers[ETC_ROOT]="$work/etc"
  answers[STATE_ROOT]="$work/state"
  answers[HOSTNAME]=ekklesia.example.org
  answers[STORAGE_HOSTNAME]=storage.ekklesia.example.org
  answers[PASSWORD_BREACH_CHECK]=off
  resolve_instance
  resolve_install_answers
  # S3a's networking answers, none given: an installation made before S3a has no `network` file.
  if declare -F resolve_network_answers >/dev/null; then resolve_network_answers; fi
  install_id=golden-installation
  image_tag=ekklesia-main:golden
  printf '== compose arguments\n'
  printf '%s\n' "${compose_args[@]}"
  printf '== inputs_secrets\n'
  inputs_secrets
  printf '== expected_settings\n'
  expected_settings
  printf '== compose_env_content\n'
  compose_env_content
  printf '== resources_content\n'
  resources_content
  # What inputs_compose hashes, rather than the hash: it holds this run's own paths, printed as <work>.
  printf '== inputs_compose (what it hashes)\n'
  digest_of() { cat; }
  inputs_compose
) | sed "s#${work}#<work>#g"
