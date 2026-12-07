# shellcheck shell=bash
# The one npm the release workflow runs (ADR 0108 §8), and the one every test of the publication
# runs: npm's single, self-contained tarball, checked against the sha512 npm's registry publishes for
# it before anything in it runs. A change of version is a reviewed change to these two lines.
# Source it with `fail` defined.
#
#   pinned_npm_fetch <empty work directory>    sets pinned_npm_cli to the checked npm's npm-cli.js

PINNED_NPM_VERSION="11.21.3"
PINNED_NPM_INTEGRITY="sha512-5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg=="

pinned_npm_fetch() {
  local work="$1" tarball actual
  tarball="$work/npm-$PINNED_NPM_VERSION.tgz"
  # Only npm's registry, only over HTTPS.
  curl -fsS --proto '=https' --tlsv1.2 --retry 3 -o "$tarball" \
    "https://registry.npmjs.org/npm/-/npm-$PINNED_NPM_VERSION.tgz" ||
    fail "npm $PINNED_NPM_VERSION could not be downloaded"
  actual="$(node -e 'const fs = require("fs"), crypto = require("crypto"); process.stdout.write("sha512-" + crypto.createHash("sha512").update(fs.readFileSync(process.argv[1])).digest("base64"))' "$tarball")"
  [[ "$actual" == "$PINNED_NPM_INTEGRITY" ]] ||
    fail "npm $PINNED_NPM_VERSION does not match its published integrity"
  mkdir "$work/npm"
  tar -xzf "$tarball" -C "$work/npm" --no-same-owner
  pinned_npm_cli="$work/npm/package/bin/npm-cli.js"
  [[ -f "$pinned_npm_cli" ]] || fail "the npm tarball has no CLI"
}
