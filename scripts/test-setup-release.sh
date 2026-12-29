#!/usr/bin/env bash
# The setup line against GitHub itself (ADR 0135 §2): it finds the newest release that is published there,
# and verifies it, as a church's server would. Every other test of the line answers for GitHub.
#
#   sudo bash scripts/test-setup-release.sh
#
# Which one it has to find is read from GitHub's list of releases first, and what that one is, from its tag:
# neither from what the line says or fetched (scripts/lib/setup-lab-proofs.sh, expected_release).
#
# It needs a disposable server that the line supports: it runs `deploy/ekklesia-setup start` as root,
# which may install packages, and keeps the release in /opt/ekklesia. A release that has a setup of its own
# has opened it by then, and it is closed again. Nothing is installed from the release, or published.
set -Eeuo pipefail

cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
# shellcheck source=scripts/lib/setup-lab-proofs.sh
source scripts/lib/setup-lab-proofs.sh
repository=ZayinSoftware/Ekklesia
[[ "$(id -u)" == 0 ]] || { echo "Run this as root, on a server that is thrown away." >&2; exit 2; }
[[ ! -e /opt/ekklesia && ! -e /var/lib/ekklesia-setup ]] ||
  { echo "This server has been set up already: its release would not be fetched again." >&2; exit 2; }
work="$(mktemp -d)"
trap 'rm -rf -- "${work:?}"' EXIT
fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# GitHub answers a stranger sixty times in an hour, and hosted runners share their addresses.
for try in {1..15}; do
  ! curl --fail --silent --show-error --location --output "$work/releases" \
    "https://api.github.com/repos/${repository}/releases?per_page=100" || break
  echo "GitHub answers no more strangers from this address for now (try ${try})."
  sleep 240
done
expected="$(expected_release "$work/releases")" || fail "GitHub names no release that is published, or did not answer."
read -r version kind <<<"$expected"
# An annotated tag names itself first, and then the commit.
revision="$(git ls-remote "https://github.com/${repository}.git" "refs/tags/v${version}" "refs/tags/v${version}^{}" |
  sort -k 2 | tail -n 1 | cut -f 1)"
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || fail "GitHub has no tag of release ${version}."
echo "GitHub's list: the line has to choose ${version}, $([[ "$kind" == full ]] || echo "a pre-release, since there is no full one, ")at ${revision}."

for try in {1..15}; do
  status=0
  deploy/ekklesia-setup start >"$work/said" 2>&1 </dev/null || status=$?
  # Its code is for whoever stands there, and no record of this run has it.
  sed 's/^  Code  .*/  Code  (shown)/' "$work/said"
  if ((status == 0)) || ! grep -lE 'error: 4(03|29)|RATE_LIMITED' /var/lib/ekklesia-setup/logs/*.log >/dev/null 2>&1; then
    break
  fi
  echo "GitHub answers no more strangers from this address for now (try ${try})."
  rm -rf /var/lib/ekklesia-setup/logs
  sleep 240
done

# Why it stopped is in the log of the line, which a hosted runner throws away with itself.
if ((status != 0)); then tail -n 40 -- /var/lib/ekklesia-setup/logs/*.log >&2 || true; fi
chosen="$(cd /opt/ekklesia 2>/dev/null && printf '%s\n' *)" || fail "no release was fetched."
[[ "$chosen" == "$version" ]] || fail "it chose ${chosen//$'\n'/, }, and not ${version}."
grep -hE "^Release ${version//./\\.} verified: .* name commit ${revision}, " /var/lib/ekklesia-setup/logs/*.log ||
  fail "release ${version} was not verified at ${revision}."
[[ "$(git -c safe.directory='*' -C "/opt/ekklesia/${version}" rev-parse HEAD)" == "$revision" ]] ||
  fail "what is in /opt/ekklesia/${version} is not that release."
if ((status == 0)); then
  "/opt/ekklesia/${version}/deploy/ekklesia-setup" close
  echo "PASS: release ${version} was found, verified, and opened its setup."
elif grep -qF "Version ${version} can't be set up in the browser." "$work/said"; then
  echo "PASS: release ${version} was found and verified. It is from before the guided setup."
else
  fail "release ${version} was verified, and its setup did not open."
fi
