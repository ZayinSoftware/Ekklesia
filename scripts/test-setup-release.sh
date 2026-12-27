#!/usr/bin/env bash
# The setup line against GitHub itself (ADR 0135 §2): it finds the newest release that is published there,
# and verifies it, as a church's server would. Every other test of the line answers for GitHub.
#
#   sudo bash scripts/test-setup-release.sh
#
# It needs a disposable server that the line supports: it runs `deploy/ekklesia-setup start` as root,
# which may install packages, and keeps the release in /opt/ekklesia. A release that has a setup of its own
# has opened it by then, and it is closed again. Nothing is installed from the release, or published.
set -Eeuo pipefail

cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ "$(id -u)" == 0 ]] || { echo "Run this as root, on a server that is thrown away." >&2; exit 2; }
[[ ! -e /opt/ekklesia && ! -e /var/lib/ekklesia-setup ]] ||
  { echo "This server has been set up already: its release would not be fetched again." >&2; exit 2; }
said="$(mktemp)"
trap 'rm -f -- "$said"' EXIT

# GitHub answers a stranger sixty times in an hour, and hosted runners share their addresses.
for try in {1..15}; do
  status=0
  deploy/ekklesia-setup start >"$said" 2>&1 </dev/null || status=$?
  cat -- "$said"
  if ((status == 0)) || ! grep -lE 'error: 4(03|29)|RATE_LIMITED' /var/lib/ekklesia-setup/logs/*.log >/dev/null 2>&1; then
    break
  fi
  echo "GitHub answers no more strangers from this address for now (try ${try})."
  rm -rf /var/lib/ekklesia-setup/logs
  sleep 240
done

# Why it stopped is in the log of the line, which a hosted runner throws away with itself.
if ((status != 0)); then tail -n 40 -- /var/lib/ekklesia-setup/logs/*.log >&2 || true; fi
version="$(cd /opt/ekklesia && printf '%s\n' [0-9]*.[0-9]*.[0-9]* | sort --version-sort | tail -n 1)"
grep -hE "^Release ${version//./\\.} verified: " /var/lib/ekklesia-setup/logs/*.log ||
  { echo "FAIL: no release was found and verified." >&2; exit 1; }
[[ "$(git -c safe.directory='*' -C "/opt/ekklesia/${version}" describe --exact-match --tags)" == "v${version}" ]] ||
  { echo "FAIL: what is in /opt/ekklesia/${version} is not that release." >&2; exit 1; }
if ((status == 0)); then
  "/opt/ekklesia/${version}/deploy/ekklesia-setup" close
  echo "PASS: release ${version} was found, verified, and opened its setup."
elif grep -qF "Version ${version} can't be set up in the browser." "$said"; then
  echo "PASS: release ${version} was found and verified. It is from before the guided setup."
else
  echo "FAIL: release ${version} was verified, and its setup did not open." >&2
  exit 1
fi
