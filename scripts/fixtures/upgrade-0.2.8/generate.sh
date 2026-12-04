#!/usr/bin/env bash
# Generates the frozen 0.2.8 upgrade fixture (Stage 2 implementation plan, task 1). Run ONCE; the
# fixture it writes is committed and never regenerated (see core/tests/fixtures/upgrade-0.2.8/README.md).
#
#   bash scripts/fixtures/upgrade-0.2.8/generate.sh <new output directory>
#
# Everything that writes data is the **released 0.2.8 code**: its platform image is built from the
# `v0.2.8` tag's own deploy/Dockerfile, its own CLIs apply migrations and create the initial owner,
# its own HTTP API creates the accounts, grants, Signage content, and display pairings, and its own
# authorization store (inside that image) makes what has no HTTP route: a revoked platform owner, a
# relationship grant, and an expired grant. Signage is its released 0.2.0 module package, verified by
# that image's own verifier. Nothing from the current checkout touches the data.
#
# The stack is private and disposable: a Docker network with no route out, PostgreSQL and SeaweedFS
# from the pinned images the reference deployment uses, and the 0.2.8 API in development mode over
# plain HTTP (development mode is what lets 0.2.8 accept self sign-up; the rows it writes are the same
# as in production). Every credential is a synthetic, test-only value written into the fixture.
#
# It refuses to write into an existing directory, so it can never replace the committed fixture.
set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
generator_dir="$repository_root/scripts/fixtures/upgrade-0.2.8"
output="${1:?usage: generate.sh <new output directory>}"
[[ ! -e "$output" ]] || {
  echo "generate.sh: $output exists. The fixture is frozen; a new fixture goes in a new directory." >&2
  exit 1
}

release_tag="v0.2.8"
postgres_image="postgres:18.4-alpine3.24@sha256:9a8afca54e7861fd90fab5fdf4c42477a6b1cb7d293595148e674e0a3181de15"
storage_image="chrislusf/seaweedfs:4.28@sha256:d071979843142451d41566bc09f6adaa36902c112683d900a417247c82e9c3c1"
signage_url="https://github.com/ZayinSoftware/Ekklesia-Test-Fixtures/releases/download/signage-0.2.0/signage-0.2.0-linux-x64-glibc.tar.gz"
signage_sha256="$(cat "$generator_dir/signage-0.2.0.sha256")"
# Test-only values. They protect nothing but this fixture, and appear in it on purpose.
identity_secret="upgrade-fixture-0.2.8-identity-secret-not-for-production"
postgres_password="upgrade-fixture-postgres"
storage_key="upgradefixturekey"
storage_secret="upgrade-fixture-storage-secret"

work="$(mktemp -d)"
run="upgrade-fixture-$$"
image="${EKKLESIA_FIXTURE_IMAGE:-}"
cleanup() {
  docker rm --force "${run}-api" "${run}-postgres" "${run}-storage" "${run}-mail" >/dev/null 2>&1 || true
  docker network rm "${run}" >/dev/null 2>&1 || true
  git -C "$repository_root" worktree remove --force "$work/source" >/dev/null 2>&1 || true
  docker run --rm --entrypoint rm -v "$work:/work" "$postgres_image" -rf /work/modules /work/staging \
    >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

step() { echo "==> $*"; }

git -C "$repository_root" rev-parse --verify --quiet "${release_tag}^{commit}" >/dev/null || {
  echo "generate.sh: tag ${release_tag} is not in this clone (git fetch --tags)." >&2
  exit 1
}
release_commit="$(git -C "$repository_root" rev-parse "${release_tag}^{commit}")"
if [[ -z "$image" ]]; then
  step "Building the platform image from ${release_tag} (${release_commit:0:12}) with its own Dockerfile"
  git -C "$repository_root" worktree add --quiet --detach "$work/source" "$release_tag"
  image="ekklesia-upgrade-fixture:0.2.8-$$"
  DOCKER_BUILDKIT=1 docker build --quiet --file "$work/source/deploy/Dockerfile" --tag "$image" \
    "$work/source" >/dev/null
fi
[[ "$(docker run --rm --entrypoint node "$image" -p "require('/opt/ekklesia/package.json').version")" == 0.2.8 ]] || {
  echo "generate.sh: the image is not the 0.2.8 release." >&2
  exit 1
}
image_id="$(docker image inspect --format '{{.Id}}' "$image")"

step "Fetching the released Signage 0.2.0 module package"
mkdir -p "$work/package" "$work/staging" "$work/modules"
curl -fsSL -o "$work/package/signage-0.2.0-linux-x64-glibc.tar.gz" "$signage_url"
echo "${signage_sha256}  signage-0.2.0-linux-x64-glibc.tar.gz" >"$work/package/signage-0.2.0-linux-x64-glibc.tar.gz.sha256"
(cd "$work/package" && sha256sum -c --quiet signage-0.2.0-linux-x64-glibc.tar.gz.sha256)
chmod 777 "$work/staging"
docker run --rm --network none --entrypoint node -v "$work/package:/package:ro" -v "$work/staging:/staging" \
  "$image" core/dist/cli/verify-module-package.js /package/signage-0.2.0-linux-x64-glibc.tar.gz \
  --sha256-file /package/signage-0.2.0-linux-x64-glibc.tar.gz.sha256 --extract-to /staging/signage
docker run --rm --network none --entrypoint sh -v "$work/staging:/staging" -v "$work/modules:/modules" \
  "$postgres_image" -ec 'cp -R /staging/signage /modules/signage && chown -R 0:0 /modules/signage && chmod -R a+rX,go-w /modules/signage'

step "Starting a private PostgreSQL 18 and SeaweedFS"
docker network create --internal "$run" >/dev/null
docker run --detach --name "${run}-postgres" --network "$run" --network-alias postgres \
  -e POSTGRES_USER=ekklesia -e POSTGRES_PASSWORD="$postgres_password" -e POSTGRES_DB=ekklesia -e TZ=UTC \
  "$postgres_image" >/dev/null
docker run --detach --name "${run}-storage" --network "$run" --network-alias object-storage \
  -e AWS_ACCESS_KEY_ID="$storage_key" -e AWS_SECRET_ACCESS_KEY="$storage_secret" \
  "$storage_image" mini -dir=/data -master.volumeSizeLimitMB=32 >/dev/null
# 0.2.8 sends a verification link before anyone but the initial owner may sign in. This sink catches
# it on the private network; it comes from this checkout's own dev dependency, and writes no data.
docker run --detach --name "${run}-mail" --network "$run" --network-alias mail \
  -v "$repository_root/node_modules/.pnpm:/sink/.pnpm:ro" -v "$generator_dir:/generator:ro" \
  --entrypoint node "$image" /generator/mail-sink.mjs >/dev/null
for _ in $(seq 1 60); do
  docker exec "${run}-postgres" pg_isready -h 127.0.0.1 -U ekklesia -d ekklesia >/dev/null 2>&1 && break
  sleep 1
done
docker exec "${run}-postgres" pg_isready -h 127.0.0.1 -U ekklesia -d ekklesia >/dev/null

app_env=(
  -e NODE_ENV=development -e TZ=UTC
  -e DATABASE_URL="postgresql://ekklesia:${postgres_password}@postgres:5432/ekklesia"
  -e EKKLESIA_DATABASE_TLS_MODE=disable
  -e EKKLESIA_IDENTITY_SECRET="$identity_secret"
  -e EKKLESIA_IDENTITY_BASE_URL=http://api:3000
  -e EKKLESIA_IDENTITY_TRUSTED_ORIGINS=http://api:3000
  -e EKKLESIA_PUBLIC_SIGNUP_ENABLED=true
  -e EKKLESIA_API_HOST=0.0.0.0 -e EKKLESIA_API_PORT=3000
  -e EKKLESIA_MODULES_DIR=/modules
  -e S3_ENDPOINT=http://object-storage:8333 -e S3_ACCESS_KEY="$storage_key"
  -e S3_SECRET_KEY="$storage_secret" -e S3_REGION=us-east-1 -e S3_FORCE_PATH_STYLE=true
  -e S3_BUCKET_PREFIX=ekklesia
  -e EKKLESIA_SMTP_HOST=mail -e EKKLESIA_SMTP_PORT=2525 -e EKKLESIA_SMTP_SECURITY=plaintext
  -e EKKLESIA_SMTP_FROM_ADDRESS=fixture@upgrade-fixture.test
)
app() {
  docker run --rm -i --network "$run" "${app_env[@]}" -v "$work/modules:/modules:ro" \
    -v "$generator_dir:/generator:ro" --entrypoint node "$image" "$@"
}

step "Applying 0.2.8's migrations with 0.2.8's own command"
app core/dist/cli/apply-migrations.js

step "Creating the initial owner with 0.2.8's own command"
printf '%s' "Owner passphrase for the 0.2.8 fixture" |
  app core/dist/cli/create-initial-owner.js --email owner@upgrade-fixture.test

step "Starting the 0.2.8 API"
docker run --detach --name "${run}-api" --network "$run" --network-alias api "${app_env[@]}" \
  -v "$work/modules:/modules:ro" "$image" >/dev/null
for _ in $(seq 1 90); do
  docker exec "${run}-api" node -e "fetch('http://127.0.0.1:3000/api/v1/health/ready').then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))" && break
  sleep 1
done

step "Creating accounts, grants, Signage content, and displays through the 0.2.8 API"
app /generator/driver.mjs >"$work/driver.json"

step "Recording a revoked owner, a relationship grant, an expired grant, and 0.2.8's own decisions"
docker stop --time 20 "${run}-api" >/dev/null
app /generator/seed.mjs <"$work/driver.json" >"$work/fixture.json"

step "Dumping the database"
docker exec "${run}-postgres" pg_dump -U ekklesia -d ekklesia --no-owner --no-privileges \
  --column-inserts --rows-per-insert=1 >"$work/database.sql"

mkdir -p "$output"
cp "$work/database.sql" "$output/database.sql"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  import { createHash } from "node:crypto";
  const [, file, dump, commit, imageId, signage] = process.argv;
  const fixture = JSON.parse(readFileSync(file, "utf8"));
  fixture.provenance = {
    release: "v0.2.8",
    releaseCommit: commit,
    imageId,
    imageBuiltFrom: "the v0.2.8 tag'"'"'s own deploy/Dockerfile",
    betterAuth: "1.6.23 (the version 0.2.8 ships)",
    signagePackageSha256: signage,
    generator: "scripts/fixtures/upgrade-0.2.8/generate.sh",
    generatedAt: new Date().toISOString(),
    databaseSha256: createHash("sha256").update(readFileSync(dump)).digest("hex"),
  };
  writeFileSync(process.argv[6], `${JSON.stringify(fixture, null, 2)}\n`);
' "$work/fixture.json" "$output/database.sql" "$release_commit" "$image_id" "$signage_sha256" "$output/fixture.json"
step "Wrote $output (database.sql, fixture.json)"
