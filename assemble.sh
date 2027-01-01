#!/usr/bin/env bash
# Puts the kit's big parts beside these scripts, from public places only: the commit under test, the published modules, and
# a later test version of Signage built from its main. As root, on the test server, before prepare.sh.
set -Eeuo pipefail
umask 022
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
commit=647debaa7ee1fb0b6f6b1b9b36ede727dde57fce
signage=dec1de914d981302bb94c32bad8975cdb02dbeb1
owner=https://github.com/ZayinSoftware
mkdir -p "$here/modules/published" "$here/modules/later"
work="$(mktemp -d "$here/gather.XXXXXX")"

fetch_commit() { # <repository> <commit> <directory>
  git init -q "$3"
  git -C "$3" fetch -q --depth 1 "$owner/$1.git" "$2"
  git -C "$3" checkout -q -b attended FETCH_HEAD
}

fetch_commit Ekklesia "$commit" "$work/one"
one="$(git -C "$work/one" -c user.name=t -c user.email=t@example.org commit-tree "$commit^{tree}" -m "The commit under test, $commit")"
git -C "$work/one" update-ref refs/heads/attended "$one"
git -C "$work/one" bundle create -q "$here/source.bundle" attended

while read -r repository version file digest; do
  curl -fsSL --proto '=https' -o "$here/modules/published/$file" "$owner/$repository/releases/download/v$version/$file"
  echo "$digest  $here/modules/published/$file" | sha256sum --check --strict --quiet
done <<'LIST'
Announcements 0.1.0 announcements-0.1.0-linux-x64-glibc.tar.gz 5fca015d9df3b1da8190c4623d774b5dd88f754fd9b016c8b2eef383dbcfab54
Calendar 0.1.0 calendar-0.1.0-any.tar.gz 533d87051421d4bd9bc88e5d3fab881db3a22f3e187f595bb8e0d57bf945ea15
Signage 0.4.1 signage-0.4.1-linux-x64-glibc.tar.gz 97b1ef659d779c59d7f87cdb25099d1426c5ecc92ab1eceaccfd9fa0ac0aadf9
LIST

fetch_commit Signage "$signage" "$work/signage"
sed -i 's/0\.0\.0-development/0.4.2/' "$work/signage/ekklesia.module.json" "$work/signage/package.json" "$work/signage/src/shared/version.ts"
# shellcheck disable=SC2086 # several arguments on purpose
docker run --rm ${BUILD_ARGS:-} -v "$work/signage:/w" -w /w -e SIGNAGE_SOURCE_REVISION="$signage" --entrypoint bash "${BUILD_IMAGE:-node:24-bookworm-slim}" -c '
  set -e; command -v pnpm >/dev/null || npm install -g --silent pnpm@11.12.0
  pnpm install --frozen-lockfile --silent; bash ci/package.sh'
cp "$work/signage/build/module-package/signage-0.4.2-linux-x64-glibc.tar.gz" "$here/modules/later/"
# The same bytes as where the whole test was rehearsed.
echo "3e499fa915bdb1909a433f97311f69001fa9d53259a7efce4d05cf2d4c2c941b  $here/modules/later/signage-0.4.2-linux-x64-glibc.tar.gz" |
  sha256sum --check --quiet || echo "assemble: the later Signage differs from the rehearsed one; look before going on" >&2
ls -l "$here/source.bundle" "$here"/modules/*/*
