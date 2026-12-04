#!/bin/sh
# Prepares an extracted sharp-libvips v1.3.4 source tree to build lib/libvips-cpp.so.8.18.7 from this
# artifact's sources alone. BUILDING.md describes each step.
#
#   sh build/prepare-offline.sh <extracted sharp-libvips-1.3.4 directory>
#
# Only the source acquisition changes; nothing that is compiled does:
#   - every archive and patch build/posix.sh downloads is read from this artifact (offline-curl.sh);
#   - librsvg's Rust crates come from this artifact as a vendored directory source, and its lockfile
#     is the resolved one recorded here instead of a fresh `cargo update` against crates.io;
#   - platforms/linux-x64/Dockerfile installs the exact nightly Rust toolchain the binary records.
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
tree="$(cd "$1" && pwd)"
[ -f "$tree/build/posix.sh" ] && [ -f "$tree/platforms/linux-x64/Dockerfile" ] || {
  echo "prepare-offline: $1 is not an extracted sharp-libvips source tree." >&2
  exit 1
}
offline="$tree/offline"
rm -rf "$offline"
mkdir -p "$offline/files" "$offline/vendor"

cp "$here"/sources/*.tar.* "$here"/patches/*.patch "$offline/files/"
cp "$tree/THIRD-PARTY-NOTICES.md" "$offline/files/THIRD-PARTY-NOTICES.md"
cp "$here/build/url-map.tsv" "$here/build/Cargo.lock" "$offline/"
cp "$here/build/offline-curl.sh" "$offline/offline-curl.sh"
chmod 755 "$offline/offline-curl.sh"

for crate in "$here"/sources/crates/*.crate; do
  tar -xzf "$crate" -C "$offline/vendor"
  name="$(basename "$crate" .crate)"
  checksum="$(sha256sum "$crate" | cut -d ' ' -f 1)"
  printf '{"files":{},"package":"%s"}\n' "$checksum" > "$offline/vendor/$name/.cargo-checksum.json"
done
cat > "$offline/cargo-config.toml" <<'CONFIG'
[source.crates-io]
replace-with = "vendored-sources"

[source.vendored-sources]
directory = "/packaging/offline/vendor"

[net]
offline = true
CONFIG

posix="$tree/build/posix.sh"
grep -q '^CURL="curl ' "$posix" && grep -q '^cargo update --workspace$' "$posix" || {
  echo "prepare-offline: build/posix.sh is not the v1.3.4 script this artifact was prepared for." >&2
  exit 1
}
sed -i \
  -e 's|^CURL="curl .*"$|CURL="/packaging/offline/offline-curl.sh"\nexport CARGO_NET_OFFLINE=true\nmkdir -p "${CARGO_HOME:-$HOME/.cargo}" \&\& cp /packaging/offline/cargo-config.toml "${CARGO_HOME:-$HOME/.cargo}/config.toml"|' \
  -e 's|^cargo update --workspace$|cp /packaging/offline/Cargo.lock Cargo.lock|' \
  "$posix"
dockerfile="$tree/platforms/linux-x64/Dockerfile"
grep -q -- '--default-toolchain nightly ' "$dockerfile" || {
  echo "prepare-offline: platforms/linux-x64/Dockerfile is not the v1.3.4 one." >&2
  exit 1
}
sed -i 's|--default-toolchain nightly |--default-toolchain nightly-2026-09-27 |' "$dockerfile"
echo "prepare-offline: $tree builds from this artifact's sources."
