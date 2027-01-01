#!/usr/bin/env bash
# End-to-end smoke test of the reference deployment (ADR 0044, ADR 0048): deploy/compose.yaml with
# deploy/compose.proxy.yaml, the one generic platform image, installation-owned module storage, and
# a disposable PostgreSQL and SeaweedFS that exist only for this run. CI runs it; it is safe to run
# on a workstation.
#
#   bash scripts/smoke-deploy.sh                 builds the image first
#   EKKLESIA_SMOKE_IMAGE=<image> bash scripts/smoke-deploy.sh
#   EKKLESIA_SMOKE_TOPOLOGY=split bash scripts/smoke-deploy.sh
#   EKKLESIA_SMOKE_MODULE_RELEASE_DIR=<dir> EKKLESIA_SMOKE_MODULE_ID=<id> \
#     EKKLESIA_SMOKE_TOPOLOGY=split bash scripts/smoke-deploy.sh
#
# Either topology (ADR 0045), and in both the same generic image, built once from deploy/Dockerfile.
# It contains no module; module storage starts empty, as on a fresh installation. `same-origin` (the
# default) serves the Dashboard, the API, and displays from one hostname with Caddyfile.example.
# `split` serves the Dashboard on its own hostname with Caddyfile.split.example and then exercises
# ADR 0048 end to end with that same image:
#
#   - it boots with no modules;
#   - either the repository's module template is packaged by the canonical packager, or an external
#     canonical release pair is supplied through EKKLESIA_SMOKE_MODULE_RELEASE_DIR; the package is
#     verified by the same image's own verifier, extracted to staging, installed into module storage,
#     its migrations planned and explicitly applied, and the API restarted;
#   - a real headless Chromium drives the Dashboard, the module, its display, and sign-out;
#   - the module is removed and the API restarted: Core still runs, migration planning reports the
#     module's retained history, and its data survives;
#   - the exact same package is verified and installed again, and the API restarted: the module
#     returns with its previous data.
#
# EKKLESIA_SMOKE_IMAGE uses the given image instead of building one. It must be a generic image
# (ADR 0048): modules come from module storage, never from the image.
#
# Split topology only: EKKLESIA_SMOKE_SCENARIO=restarts|lifecycle runs one independent half of the module
# lifecycle (the default, all, runs both in order; CI runs the halves as parallel jobs, each on its own
# fresh stack):
#
#   EKKLESIA_SMOKE_TOPOLOGY=split EKKLESIA_SMOKE_SCENARIO=lifecycle bash scripts/smoke-deploy.sh
#
# Same-origin topology only: EKKLESIA_SMOKE_SCENARIO=upgrade is the upgrade path (Stage 2 plan, task 1).
# Instead of a fresh database it restores the frozen fixture the released 0.2.8 code wrote
# (core/tests/fixtures/upgrade-0.2.8), installs the released Signage 0.2.0 package it was made with,
# migrates with this image, and proves through the proxy that its people, live sessions, grants,
# Settings, Signage, and paired display still work. EKKLESIA_SMOKE_ROLLBACK_IMAGE=<image> also runs that
# previous image against the upgraded database, then this one again (a rollback rehearsal).
#
#   EKKLESIA_SMOKE_SCENARIO=upgrade bash scripts/smoke-deploy.sh
#
# Split topology only: EKKLESIA_SMOKE_SCENARIO=released runs the modules that were really published (ADR
# 0175) instead of the template: every one in .github/released-modules.json, fetched from its own release
# page and unchanged, all together on one installation. It installs and migrates them, opens every page
# each one declares in a real browser, restarts, turns them off and on, and shows that what is in their
# tables is the same before and after.
#
#   EKKLESIA_SMOKE_TOPOLOGY=split EKKLESIA_SMOKE_SCENARIO=released bash scripts/smoke-deploy.sh
#
# Opt-in, split topology only: EKKLESIA_SMOKE_DISPLAY_DEVICE=1 adds the display-device scenarios in
# scripts/lib/deploy-smoke-display.mjs (pairing a kiosk browser with a persistent profile, a clean
# restart, two pages, injected network failures, revocation), each with its own time budget.
# EKKLESIA_SMOKE_DISPLAY_SCENARIOS selects a subset; EKKLESIA_SMOKE_WATCH_MS and
# EKKLESIA_SMOKE_RECYCLE_WATCH_MS change how long they watch. Several scenarios expect Signage.
#
# TEST-ONLY: the proxy runs with Caddy's internal CA (`local_certs`) instead of ACME, because a test
# run has no public hostname. Never use that option in an installation.
#
# Follows the documented first boot: TLS material, secrets, data services, an explicit migration
# apply against this run's own fresh database, then the API and proxy. Everything it starts, and
# every file it writes, is removed on exit.
#
# Bind mounts are resolved by the Docker daemon, on its host. When this script runs inside a CI job
# container that drives the host's Docker, its own files are not at those paths, so every file a
# container mounts is staged under an identical path in the Docker host's /tmp first.

set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# shellcheck source=scripts/lib/compose-diagnostics.sh
source "$repository_root/scripts/lib/compose-diagnostics.sh"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"
# shellcheck source=scripts/lib/module-package-release.sh
source "$repository_root/scripts/lib/module-package-release.sh"
# shellcheck source=scripts/lib/postgres-readiness.sh
source "$repository_root/scripts/lib/postgres-readiness.sh"

for command in docker openssl awk; do
  command -v "$command" >/dev/null || {
    echo "smoke-deploy: $command is required." >&2
    exit 1
  }
done
docker compose version >/dev/null 2>&1 || {
  echo "smoke-deploy: Docker Compose is required." >&2
  exit 1
}

# The pinned PostgreSQL image doubles as a root shell for file ownership, so the run needs neither
# root nor sudo on the host.
postgres_image="postgres:18.4-alpine3.24@sha256:9a8afca54e7861fd90fab5fdf4c42477a6b1cb7d293595148e674e0a3181de15"
# The split topology's real browser: headless Chromium, pinned by its multi-architecture index digest.
browser_image="chromedp/headless-shell:151.0.7922.109@sha256:2d349b544a1ea6b5b5fd7c0fe99215ff662339c57407ee2e8c0a11af93516b04"

topology="${EKKLESIA_SMOKE_TOPOLOGY:-same-origin}"
case "$topology" in
same-origin | split) ;;
*)
  echo "smoke-deploy: EKKLESIA_SMOKE_TOPOLOGY must be same-origin or split." >&2
  exit 1
  ;;
esac

# Split topology only: which half of the module lifecycle this run proves. `all` (the default, and what
# a developer runs) does everything in order. CI runs the two halves as parallel jobs, each on its own
# fresh stack, because they are independent: each starts from the installed module and ends with the
# module running again, and together they are the same steps `all` runs.
#   restarts   the full browser pass, then an API restart and a container recreation
#   lifecycle  disabling and re-enabling the module, then removing and reinstalling it
scenario="${EKKLESIA_SMOKE_SCENARIO:-all}"
case "$scenario" in
all | restarts | lifecycle | upgrade | released) ;;
*)
  echo "smoke-deploy: EKKLESIA_SMOKE_SCENARIO must be all, restarts, lifecycle, upgrade, or released." >&2
  exit 1
  ;;
esac
if [[ "$scenario" == upgrade && "$topology" != same-origin ]]; then
  echo "smoke-deploy: EKKLESIA_SMOKE_SCENARIO=upgrade applies to the same-origin topology only." >&2
  exit 1
fi
if [[ "$scenario" != all && "$scenario" != upgrade && "$topology" != split ]]; then
  echo "smoke-deploy: EKKLESIA_SMOKE_SCENARIO applies to the split topology only." >&2
  exit 1
fi
rollback_image="${EKKLESIA_SMOKE_ROLLBACK_IMAGE:-}"
if [[ -n "$rollback_image" && "$scenario" != upgrade ]]; then
  echo "smoke-deploy: EKKLESIA_SMOKE_ROLLBACK_IMAGE applies to EKKLESIA_SMOKE_SCENARIO=upgrade only." >&2
  exit 1
fi
# The frozen fixture and the released module package it was made with (upgrade only).
upgrade_fixture="core/tests/fixtures/upgrade-0.2.8"
upgrade_signage_url="https://github.com/ZayinSoftware/Ekklesia-Test-Fixtures/releases/download/signage-0.2.0/signage-0.2.0-linux-x64-glibc.tar.gz"
if [[ "$scenario" != all && -n "${EKKLESIA_SMOKE_DISPLAY_DEVICE:-}" ]]; then
  # The display-device scenarios pair a kiosk in the first pass and check it after every step.
  echo "smoke-deploy: EKKLESIA_SMOKE_DISPLAY_DEVICE runs the whole lifecycle; use EKKLESIA_SMOKE_SCENARIO=all." >&2
  exit 1
fi
# The published module releases this commit has to keep working (released only, ADR 0175).
released_modules_file=".github/released-modules.json"
# runs_scenario <half>: whether this run proves that half.
runs_scenario() { [[ "$scenario" == all || "$scenario" == "$1" ]]; }

module_release_directory="${EKKLESIA_SMOKE_MODULE_RELEASE_DIR:-}"
module_id="${EKKLESIA_SMOKE_MODULE_ID:-example}"
module_probe_path="${EKKLESIA_SMOKE_MODULE_PROBE_PATH:-}"
[[ "$module_id" =~ ^[a-z][a-z0-9]*(-[a-z0-9]+)*$ ]] || {
  echo "smoke-deploy: EKKLESIA_SMOKE_MODULE_ID is not a valid module id." >&2
  exit 1
}
if [[ -n "$module_release_directory" ]]; then
  [[ "$topology" == split ]] || {
    echo "smoke-deploy: an external module release requires the split topology." >&2
    exit 1
  }
  [[ -d "$module_release_directory" ]] || {
    echo "smoke-deploy: EKKLESIA_SMOKE_MODULE_RELEASE_DIR is not a directory." >&2
    exit 1
  }
fi
if [[ -n "$module_probe_path" && "$module_probe_path" != "/api/v1/modules/${module_id}/"* ]]; then
  echo "smoke-deploy: EKKLESIA_SMOKE_MODULE_PROBE_PATH must be inside the selected module's API namespace." >&2
  exit 1
fi

run_id="$(openssl rand -hex 4)"
# Unique per invocation, and findable by run and job if this script is killed before its trap runs
# (scripts/lib/ci-project.sh, scripts/ci-sweep.sh). Everything started outside Compose below carries
# the same name in EKKLESIA_CI_LABEL.
project="$(ci_project_name "deploy-${topology}")"
work="$(mktemp -d)"
image="${EKKLESIA_SMOKE_IMAGE:-}"
built_image=""
# `hostname` is always the API's (and the display host's); the Dashboard has its own only when split.
if [[ "$topology" == split ]]; then
  hostname="api.smoke.test"
  dashboard_hostname="dash.smoke.test"
  caddyfile_example="deploy/Caddyfile.split.example"
else
  hostname="ekklesia.smoke.test"
  dashboard_hostname=""
  caddyfile_example="deploy/Caddyfile.example"
fi
dashboard_origin="https://${dashboard_hostname:-$hostname}"
storage_hostname="storage.smoke.test"
browser_container=""

# choose_edge_network: a per-run edge subnet that no network on this Docker daemon already uses, so
# concurrent runs sharing a runner's daemon do not collide. Two runs can still pick the same free
# subnet at the same moment; the first `up` below detects that and chooses again. Fixed addresses come
# from the upper half, outside Docker's dynamic range, exactly as documented.
choose_edge_network() {
  local in_use candidate attempt
  in_use="$(
    docker network ls --quiet |
      xargs -r docker network inspect --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' 2>/dev/null |
      sed -n 's#^10\.249\.\([0-9]*\)\.0/24$#\1#p'
  )" || in_use=""
  for attempt in $(seq 1 100); do
    candidate=$((RANDOM % 200 + 20))
    if ! grep -qx "$candidate" <<<"$in_use"; then
      octet="$candidate"
      edge_subnet="10.249.${octet}.0/24"
      edge_range="10.249.${octet}.0/25"
      proxy_address="10.249.${octet}.254"
      tunnel_address="10.249.${octet}.253"
      # A test-only client address, also outside the dynamic range, so its limiter bucket is its own.
      session_client_address="10.249.${octet}.252"
      # The headless browser's fixed address, likewise (split topology only).
      browser_address="10.249.${octet}.251"
      # The installed-module checks' own client address, so their sign-ins have their own bucket.
      module_client_address="10.249.${octet}.249"
      return 0
    fi
  done
  echo "smoke-deploy: no free 10.249.x.0/24 edge subnet on this Docker daemon." >&2
  exit 1
}
choose_edge_network

# daemon_work: where the Docker daemon sees this run's mounted files. The same directory as `work`
# on a workstation; a staged copy on the Docker host when this script runs in a job container.
if [[ -f /.dockerenv ]]; then
  daemon_work="/tmp/${project}"
  docker run --rm --entrypoint mkdir -v /tmp:/host-tmp "$postgres_image" -p "/host-tmp/${project}"
  # stage <path relative to work>: copy it to the same relative path under daemon_work, keeping
  # numeric ownership and modes.
  stage() {
    tar -C "$work" -cf - "$1" |
      docker run --rm -i --entrypoint tar -v "$daemon_work:/w" "$postgres_image" -xpf - -C /w
  }
else
  daemon_work="$work"
  stage() { :; }
fi

compose=(
  docker compose
  --project-name "$project"
  --project-directory "$daemon_work/deploy"
  --env-file "$work/compose.env"
  --file deploy/compose.yaml
  --file deploy/compose.proxy.yaml
)

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$browser_container" ]]; then
    docker rm --force "$browser_container" >/dev/null 2>&1 || true
  fi
  if [[ -n "${kiosk_container:-}" ]]; then
    docker ps --all --quiet --filter "name=${project}-display-" | xargs -r docker rm --force \
      >/dev/null 2>&1 || true
    docker rm --force "$kiosk_container" >/dev/null 2>&1 || true
    docker volume rm --force "$kiosk_volume" >/dev/null 2>&1 || true
  fi
  if [[ -f "$work/compose.env" ]]; then
    "${compose[@]}" --profile ops down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || status=1
  fi
  # Some files are owned by the PostgreSQL and SeaweedFS uids by now; remove them as root, in the
  # same image that set that ownership. In a job container the daemon cannot see `work` (and the
  # job itself runs as root), so only the staged copy on the Docker host needs this.
  if [[ "$daemon_work" == "$work" ]]; then
    docker run --rm --entrypoint rm -v "$work:/work" "$postgres_image" -rf /work/tls /work/env \
      /work/modules /work/staging >/dev/null 2>&1 || true
  else
    docker run --rm --entrypoint rm -v /tmp:/host-tmp "$postgres_image" -rf "/host-tmp/${project}" \
      >/dev/null 2>&1 || true
  fi
  rm -rf "$work" || true
  if [[ -n "$built_image" ]]; then
    docker image rm --force "$built_image" >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

step() {
  echo "==> $*"
}

fail() {
  echo "smoke-deploy: $*" >&2
  exit 1
}

# smoke_platform_version: the release version an image built from this checkout is tested as. A
# development build is not a release (ADR 0082), so the smoke gives its image an explicit target, and
# never guesses one:
#   - a release commit (HEAD is the commit the tag v<files' version> names) is that release (#170);
#   - a development checkout (`<line>.0-development`) is tested as the next release of its line: the
#     next patch after the line's highest release tag, or `<line>.0` when the line has none yet;
#   - files stating a release version above every tag (a tree prepared by hand) are that version.
# Release tags come from the server (CI's checkout is shallow), from the checkout, and from
# .github/earlier-releases.txt (releases made before the move to GitHub). When none can be
# read it fails: EKKLESIA_SMOKE_PLATFORM_VERSION names the version instead.
smoke_platform_version() {
  local listed tags highest current head tagged line in_line major minor patch
  current="$(sed -n 's/^  "version": "\([0-9A-Za-z.-]*\)",$/\1/p' package.json | head -n 1)"
  listed="$(git ls-remote --tags origin 'v*' 2>/dev/null || true)"
  tags="$(
    {
      sed -n 's#^[0-9a-f]*[[:space:]]refs/tags/v\([0-9.]*\)$#\1#p' <<<"$listed"
      git tag -l 'v*' 2>/dev/null | sed 's/^v//' || true
      # Releases published before the move to GitHub, whose tags are not in this repository.
      sed -e 's/#.*$//' -e 's/[[:space:]]//g' .github/earlier-releases.txt 2>/dev/null || true
    } | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -uV || true
  )"
  highest="$(tail -n 1 <<<"$tags")"
  if [[ -z "$highest" ]]; then
    echo "smoke-deploy: no release tag could be read, so the platform version cannot be decided. Set EKKLESIA_SMOKE_PLATFORM_VERSION." >&2
    return 1
  fi
  if [[ "$current" =~ ^([0-9]+)\.([0-9]+)\.0-development$ ]]; then
    line="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}"
    in_line="$(grep -E "^${line//./\\.}\.[0-9]+$" <<<"$tags" | tail -n 1 || true)"
    if [[ -z "$in_line" ]]; then
      echo "${line}.0"
    else
      IFS=. read -r major minor patch <<<"$in_line"
      echo "${major}.${minor}.$((patch + 1))"
    fi
    return 0
  fi
  [[ "$current" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    echo "smoke-deploy: package.json states neither a release nor a development version." >&2
    return 1
  }
  head="$(git rev-parse HEAD)"
  # The commit the tag for the files' own version names: peeled from the server, or local.
  tagged="$(sed -n "s#^\([0-9a-f]*\)[[:space:]]refs/tags/v${current//./\\.}^{}\$#\1#p" <<<"$listed")"
  [[ -n "$tagged" ]] || tagged="$(sed -n "s#^\([0-9a-f]*\)[[:space:]]refs/tags/v${current//./\\.}\$#\1#p" <<<"$listed")"
  [[ -n "$tagged" ]] || tagged="$(git rev-parse -q --verify "refs/tags/v${current}^{commit}" 2>/dev/null || true)"
  if [[ -n "$tagged" && "$tagged" == "$head" ]]; then
    echo "$current"
  elif [[ "$current" != "$highest" && "$(printf '%s\n%s\n' "$highest" "$current" | sort -V | tail -n 1)" == "$current" ]]; then
    echo "$current"
  else
    IFS=. read -r major minor patch <<<"$highest"
    echo "${major}.${minor}.$((patch + 1))"
  fi
}

# The source every build below uses. When this run builds its own image, it is the checkout with the
# release workflow's own version edit for the version decided above
# (scripts/lib/release-version-context.Dockerfile, smoke_platform_version): the image is tested as the
# exact release it would be, never as a development build passed off as one.
# EKKLESIA_SMOKE_PLATFORM_VERSION chooses another version.
build_context="."
if [[ -z "$image" ]]; then
  if [[ -n "${EKKLESIA_SMOKE_PLATFORM_VERSION:-}" ]]; then
    platform_version="$EKKLESIA_SMOKE_PLATFORM_VERSION"
  else
    platform_version="$(smoke_platform_version)" || fail "the platform version could not be decided."
  fi
  [[ "$platform_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    fail "the platform version '${platform_version}' is not a release version."
  step "Preparing the checkout as release ${platform_version} would carry it"
  DOCKER_BUILDKIT=1 docker build --quiet --file scripts/lib/release-version-context.Dockerfile \
    --label "${EKKLESIA_CI_LABEL}=${project}" --build-arg RELEASE_VERSION="$platform_version" \
    --output "type=local,dest=${work}/context" . >/dev/null ||
    fail "the release version edit failed."
  build_context="$work/context"

  # The one generic platform image, for both topologies. Nothing about either topology, and no
  # module, is built into it.
  step "Building the generic platform image (platform ${platform_version})"
  built_image="ekklesia-deploy-smoke:${run_id}"
  DOCKER_BUILDKIT=1 docker build --quiet --file deploy/Dockerfile --tag "$built_image" \
    --label "${EKKLESIA_CI_LABEL}=${project}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" \
    "$build_context" >/dev/null
  image="$built_image"
fi

if [[ "$topology" == split && "$scenario" != released ]]; then
  # Never a second platform image: the package is installed into module storage below, after the
  # generic image verifies it. The default keeps Core's own template smoke self-contained; downstream
  # module CI hands this harness the exact release pair it built instead.
  if [[ -z "$module_release_directory" ]]; then
    step "Packaging the module template with the canonical Ekklesia packager"
    source_revision="${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || true)}"
    [[ "$source_revision" =~ ^[0-9a-f]{40}$ ]] || fail "no source revision to record in the package."
    DOCKER_BUILDKIT=1 docker build --quiet --file scripts/lib/build-module-package.Dockerfile \
      --label "${EKKLESIA_CI_LABEL}=${project}" --build-arg SOURCE_REVISION="$source_revision" \
      --output "type=local,dest=${work}/module-package" "$build_context" >/dev/null ||
      fail "the module package did not build."
    package_output="$work/module-package"
  else
    step "Accepting the external module's canonical release pair"
    package_output="$module_release_directory"
  fi
  # The archive and its digest are one release: copied together, from this run's own build output,
  # into a fresh directory the verifier's unprivileged user can read. BuildKit's output directory is
  # mode 0700 and owned by whoever built it, so it is never handed to the verifier itself.
  package_archive="$(module_package_release "$package_output" "$work/package")" ||
    fail "the packager did not produce exactly one archive and its digest."
  if [[ -z "$module_release_directory" ]]; then
    [[ "$package_archive" =~ ^example-[0-9]+\.[0-9]+\.[0-9]+-any\.tar\.gz$ ]] ||
      fail "the packager produced an unexpected archive name."
  fi
  echo "ok   packaged ${package_archive} ($(wc -c <"$work/package/$package_archive") bytes, sha256 $(cut -d' ' -f1 "$work/package/${package_archive}.sha256"))"
fi

# The published modules this run installs, one `<id> <version> <archive> <sha256> <url>` each (released only).
released_modules=()
if [[ "$scenario" == released ]]; then
  step "Fetching the published modules in ${released_modules_file}, from their own release pages"
  mkdir -p "$work/package"
  mapfile -t released_modules < <(
    docker run --rm --network none --entrypoint node \
      -v "$repository_root/scripts/lib/released-modules.mjs:/list/released-modules.mjs:ro" \
      -v "$repository_root/${released_modules_file}:/list/released-modules.json:ro" \
      "$image" /list/released-modules.mjs /list/released-modules.json
  )
  ((${#released_modules[@]} > 0)) || fail "${released_modules_file} could not be read, or lists no module."
  for released in "${released_modules[@]}"; do
    read -r _ _ package_archive package_sha256 package_url <<<"$released"
    curl -fsSL --retry 5 --retry-all-errors -o "$work/package/${package_archive}" "$package_url" ||
      fail "${package_archive} could not be downloaded from its release."
    # Pinned in this repository, not taken from the release page: these bytes were reviewed.
    echo "${package_sha256}  ${package_archive}" >"$work/package/${package_archive}.sha256"
    (cd "$work/package" && sha256sum -c --quiet "${package_archive}.sha256") ||
      fail "${package_archive} is not the package the list names."
    echo "ok   ${package_archive} is the published package (sha256 ${package_sha256})"
  done
fi

if [[ "$scenario" == upgrade ]]; then
  step "Fetching the released Signage 0.2.0 package the 0.2.8 fixture was made with"
  mkdir -p "$work/package"
  package_archive="signage-0.2.0-linux-x64-glibc.tar.gz"
  module_id="signage"
  curl -fsSL --retry 3 -o "$work/package/${package_archive}" "$upgrade_signage_url" ||
    fail "the Signage 0.2.0 package could not be downloaded."
  # Pinned here, not taken from the server: the release's bytes must be the ones the fixture used.
  echo "$(cat scripts/fixtures/upgrade-0.2.8/signage-0.2.0.sha256)  ${package_archive}" \
    >"$work/package/${package_archive}.sha256"
  (cd "$work/package" && sha256sum -c --quiet "${package_archive}.sha256") ||
    fail "the Signage 0.2.0 package is not the pinned release."
  cp "$upgrade_fixture/fixture.json" "$work/fixture.json"
  # read_fixture <expression>: one value from the fixture, read by this image's own Node.js.
  read_fixture() {
    docker run --rm --network none --entrypoint node -v "$repository_root/$upgrade_fixture:/fixture:ro" \
      "$image" -p "const f = require('/fixture/fixture.json'); $1"
  }
fi

# The compose project directory: its relative bind mount (postgres/pg_hba.conf) resolves here.
cp -R deploy "$work/deploy"
stage deploy

# Installation-owned module storage (ADR 0048), empty, as an operator creates it before the first
# `up`: Compose refuses to start `api` or `migrate` without it, and never creates it.
mkdir -m 755 "$work/modules"
stage modules
if [[ "$topology" == split || "$scenario" == upgrade ]]; then
  stage package
  # TEST-ONLY staging the verifier extracts into, as the image's unprivileged user. Nothing here is
  # module storage: the install step below moves a verified tree into module storage as root.
  mkdir -m 777 "$work/staging"
  stage staging
fi

step "Creating the installation-private CA and server certificates"
init_status=0
sh deploy/scripts/init-tls.sh "$work/tls" >/dev/null 2>&1 || init_status=$?
if ((init_status != 0 && init_status != 77)); then
  fail "init-tls.sh failed to create TLS material."
fi
stage tls
# The root-only ownership pass, exactly as an operator would re-run the script with root.
ownership_output="$(
  docker run --rm --entrypoint sh -v "$daemon_work/tls:/tls" \
    -v "$daemon_work/deploy/scripts:/scripts:ro" "$postgres_image" /scripts/init-tls.sh /tls
)" || fail "init-tls.sh could not apply ownership."
database_ca_line="$(grep '^EKKLESIA_DATABASE_CA=' <<<"$ownership_output")" ||
  fail "init-tls.sh did not print the EKKLESIA_DATABASE_CA line."
# A second run must create nothing and still succeed.
rerun_output="$(
  docker run --rm --entrypoint sh -v "$daemon_work/tls:/tls" \
    -v "$daemon_work/deploy/scripts:/scripts:ro" "$postgres_image" /scripts/init-tls.sh /tls
)" || fail "init-tls.sh failed on a second run."
grep -q 'nothing to create' <<<"$rerun_output" || fail "init-tls.sh is not idempotent."

step "Writing env files from the examples, with freshly generated secrets"
secrets="$(sh deploy/scripts/gen-secrets.sh)"
secret() {
  awk -F= -v key="$1" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' <<<"$secrets"
}
# Five database identities (ADR 0084, ADR 0102 §6): the bootstrap superuser, only in postgres.env;
# the owner role, only in migrations.env; the runtime role, in ekklesia.env; the sealer role, only in
# audit.env (P4); the read-only backup role, only in backup.env. No two share a password.
postgres_password="$(secret POSTGRES_PASSWORD)"
runtime_url="$(secret DATABASE_URL)"
owner_url="$(secret EKKLESIA_MIGRATION_DATABASE_URL)"
sealer_url="$(secret EKKLESIA_SEALER_DATABASE_URL)"
backup_url="$(secret EKKLESIA_BACKUP_DATABASE_URL)"
[[ "$runtime_url" =~ ^postgresql://ekklesia_runtime:([0-9a-f]+)@postgres:5432/ekklesia$ ]] ||
  fail "gen-secrets.sh did not print the runtime role's DATABASE_URL."
db_runtime_password="${BASH_REMATCH[1]}"
[[ "$owner_url" =~ ^postgresql://ekklesia_owner:([0-9a-f]+)@postgres:5432/ekklesia$ ]] ||
  fail "gen-secrets.sh did not print the owner role's EKKLESIA_MIGRATION_DATABASE_URL."
db_owner_password="${BASH_REMATCH[1]}"
[[ "$sealer_url" =~ ^postgresql://ekklesia_sealer:([0-9a-f]+)@postgres:5432/ekklesia$ ]] ||
  fail "gen-secrets.sh did not print the sealer role's EKKLESIA_SEALER_DATABASE_URL."
db_sealer_password="${BASH_REMATCH[1]}"
[[ "$backup_url" =~ ^postgresql://ekklesia_backup:([0-9a-f]+)@postgres:5432/ekklesia$ ]] ||
  fail "gen-secrets.sh did not print the backup role's EKKLESIA_BACKUP_DATABASE_URL."
db_backup_password="${BASH_REMATCH[1]}"
# What each installed module's own database password is made from (ADR 0153): only in
# module-database.env, which the API, `migrate`, and provisioning read.
module_database_secret="$(secret EKKLESIA_MODULE_DATABASE_SECRET)"
[[ "$module_database_secret" =~ ^[0-9a-f]{64}$ ]] ||
  fail "gen-secrets.sh did not print EKKLESIA_MODULE_DATABASE_SECRET."
[[ "$(printf '%s\n' "$postgres_password" "$db_runtime_password" "$db_owner_password" "$db_sealer_password" \
  "$db_backup_password" | sort -u | wc -l)" == 5 ]] || fail "gen-secrets.sh reused a database password."
s3_access_key="$(secret S3_ACCESS_KEY)"
s3_secret_key="$(secret S3_SECRET_KEY)"
identity_secret="$(secret EKKLESIA_IDENTITY_SECRET)"
if [[ "$scenario" == upgrade ]]; then
  # An upgraded installation keeps its own secret: the test-only one 0.2.8 signed the fixture's
  # session cookies with.
  identity_secret="$(read_fixture 'f.identitySecret')"
  stage fixture.json
fi
# Masked in any diagnostics below, along with anything else that looks like a credential.
COMPOSE_DIAGNOSTICS_SECRETS=("$postgres_password" "$db_runtime_password" "$db_owner_password" "$db_sealer_password"
  "$db_backup_password" "$module_database_secret" "$s3_access_key" "$s3_secret_key" "$identity_secret")

mkdir -p "$work/env"
# set_env <file> <key> <value>: replaces an uncommented KEY= line, keeping the value byte-exact.
set_env() {
  KEY="$2" VALUE="$3" awk '
    BEGIN { found = 0 }
    index($0, ENVIRON["KEY"] "=") == 1 { print ENVIRON["KEY"] "=" ENVIRON["VALUE"]; found = 1; next }
    { print }
    END { if (!found) print ENVIRON["KEY"] "=" ENVIRON["VALUE"] }
  ' "$1" >"$1.next"
  mv "$1.next" "$1"
}
for name in ekklesia audit backup migrations module-database postgres object-storage; do
  cp "deploy/env/${name}.env.example" "$work/env/${name}.env"
done
ekklesia_env="$work/env/ekklesia.env"
set_env "$ekklesia_env" DATABASE_URL "$runtime_url"
set_env "$ekklesia_env" EKKLESIA_DATABASE_CA "${database_ca_line#EKKLESIA_DATABASE_CA=}"
# The audit worker: the sealer role's connection and nothing else (ADR 0084 §6 and P4, #197).
set_env "$work/env/audit.env" EKKLESIA_SEALER_DATABASE_URL "$sealer_url"
set_env "$work/env/audit.env" EKKLESIA_DATABASE_CA "${database_ca_line#EKKLESIA_DATABASE_CA=}"
# The read-only backup role's connection, as an installation made by the installer always has
# (ADR 0102 §6); provisioning reads it, and nothing else does yet.
set_env "$work/env/backup.env" EKKLESIA_BACKUP_DATABASE_URL "$backup_url"
set_env "$work/env/module-database.env" EKKLESIA_MODULE_DATABASE_SECRET "$module_database_secret"
set_env "$work/env/migrations.env" EKKLESIA_MIGRATION_DATABASE_URL "$owner_url"
set_env "$work/env/migrations.env" EKKLESIA_DATABASE_CA "${database_ca_line#EKKLESIA_DATABASE_CA=}"
set_env "$ekklesia_env" EKKLESIA_IDENTITY_BASE_URL "https://${hostname}"
set_env "$ekklesia_env" EKKLESIA_IDENTITY_TRUSTED_ORIGINS "$dashboard_origin"
if [[ "$topology" == split ]]; then
  set_env "$ekklesia_env" EKKLESIA_DASHBOARD_ORIGIN "$dashboard_origin"
fi
set_env "$ekklesia_env" EKKLESIA_IDENTITY_SECRET "$identity_secret"
set_env "$ekklesia_env" S3_DELIVERY_ENDPOINT "https://${storage_hostname}"
set_env "$ekklesia_env" S3_ACCESS_KEY "$s3_access_key"
set_env "$ekklesia_env" S3_SECRET_KEY "$s3_secret_key"
set_env "$work/env/postgres.env" POSTGRES_PASSWORD "$postgres_password"
set_env "$work/env/object-storage.env" AWS_ACCESS_KEY_ID "$s3_access_key"
set_env "$work/env/object-storage.env" AWS_SECRET_ACCESS_KEY "$s3_secret_key"
chmod 600 "$work"/env/*.env

# TEST-ONLY: Caddy's internal CA instead of ACME. Inserted as the first global option.
awk '!done && $0 == "{" { print; print "\tlocal_certs"; done = 1; next } { print }' \
  "$caddyfile_example" >"$work/Caddyfile"
grep -q $'^\tlocal_certs$' "$work/Caddyfile" || fail "could not enable local_certs for the test proxy."
stage Caddyfile

cat >"$work/compose.env" <<EOF
EKKLESIA_IMAGE=${image}
EKKLESIA_ENV_DIR=${work}/env
EKKLESIA_TLS_DIR=${daemon_work}/tls
EKKLESIA_HOSTNAME=${hostname}
EKKLESIA_DASHBOARD_HOSTNAME=${dashboard_hostname}
EKKLESIA_STORAGE_HOSTNAME=${storage_hostname}
EKKLESIA_ACME_EMAIL=operator@example.test
EKKLESIA_CADDYFILE=${daemon_work}/Caddyfile
EKKLESIA_PUBLISH_ADDRESS=127.0.0.1
EKKLESIA_HTTP_PORT=0
EKKLESIA_HTTPS_PORT=0
EKKLESIA_EDGE_SUBNET=${edge_subnet}
EKKLESIA_EDGE_DYNAMIC_RANGE=${edge_range}
EKKLESIA_PROXY_ADDRESS=${proxy_address}
EKKLESIA_TUNNEL_ADDRESS=${tunnel_address}
EKKLESIA_MODULES_HOST_DIR=${daemon_work}/modules
EKKLESIA_AUDIT_KEY_HOST_DIR=${daemon_work}/audit-key
EKKLESIA_AUDIT_HOST_DIR=${daemon_work}/audit
EKKLESIA_MAIL_HOST_DIR=${daemon_work}/mail
EOF

step "Creating the audit directory and the audit signing key (ADR 0080 §6, ADR 0084 §6, #197)"
# As an operator would, before the first `up` and before any `migrate` run (which mounts the audit
# directory and refuses to start without it): the audit directory, writable by the image's user, and
# the key, generated inside a container with no network by the documented script.
docker run --rm --entrypoint sh -v "$daemon_work:/w" "$postgres_image" -ec   'install -d -o 1000 -g 1000 -m 755 /w/audit' || fail "the audit directory could not be created."
key_output="$(sh deploy/scripts/create-audit-key.sh "$daemon_work/audit-key" "$image" 2>&1)" ||
  fail "create-audit-key.sh failed: ${key_output}"
[[ "$key_output" =~ Fingerprint:\ ([0-9a-f]{64}) ]] ||
  fail "create-audit-key.sh did not print the key's fingerprint."
audit_key_id="${BASH_REMATCH[1]}"
grep -q 'PRIVATE' <<<"$key_output" && fail "create-audit-key.sh printed private key material."
if sh deploy/scripts/create-audit-key.sh "$daemon_work/audit-key" "$image" >/dev/null 2>&1; then
  fail "create-audit-key.sh replaced an existing key."
fi
echo "ok   key ${audit_key_id:0:16}… created in a container with no network; a second run refused to replace it"

step "Starting PostgreSQL and object storage"
# This `up` creates the edge network. If another run claimed the same subnet since it was chosen,
# Docker refuses with an address-pool overlap: choose another and start again, a bounded number of
# times. Any other failure is reported with the project's containers and logs.
for attempt in 1 2 3 4 5; do
  if up_output="$(
    "${compose[@]}" up --detach --wait --wait-timeout 180 postgres object-storage 2>&1
  )"; then
    break
  fi
  if [[ "$up_output" == *"overlap"* ]] && ((attempt < 5)); then
    echo "     edge subnet ${edge_subnet} was taken by a concurrent run; choosing another"
    "${compose[@]}" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || true
    choose_edge_network
    set_env "$work/compose.env" EKKLESIA_EDGE_SUBNET "$edge_subnet"
    set_env "$work/compose.env" EKKLESIA_EDGE_DYNAMIC_RANGE "$edge_range"
    set_env "$work/compose.env" EKKLESIA_PROXY_ADDRESS "$proxy_address"
    set_env "$work/compose.env" EKKLESIA_TUNNEL_ADDRESS "$tunnel_address"
    continue
  fi
  compose_report_not_ready "$up_output" "${compose[@]}"
  fail "PostgreSQL and object storage did not become healthy."
done

# provision_roles: the documented provisioning step, with this run's Compose arguments.
provision_roles() {
  bash deploy/scripts/provision-database.sh "${compose[@]:2}" >/dev/null
}

# expect_migrate_cannot_apply: `migrate` holds the runtime role, as the API does, so applying through
# it is refused before any migration runs, naming the migrations service (ADR 0084).
expect_migrate_cannot_apply() {
  local output
  if output="$("${compose[@]}" run --rm --no-deps migrate node core/dist/cli/apply-migrations.js 2>&1)"; then
    fail "migrate, which holds the runtime role, applied migrations."
  fi
  grep -q '^\[MIGRATION_ROLE_INVALID\]' <<<"$output" ||
    fail "migrate's apply failed for a reason other than its role."
}

if [[ "$scenario" == upgrade ]]; then
  step "Restoring the database the released 0.2.8 code wrote (${upgrade_fixture})"
  # TEST HARNESS AUTHORITY: the bootstrap superuser writes the historical fixture, exactly as the
  # single-role 0.2.8 installation was. Nothing the upgraded installation runs below uses it.
  # Healthy is not proof the database exists: wait until it answers a query from the real server,
  # never a fresh volume's temporary initialization server (issue #177).
  postgres_wait_for_database 90 ekklesia ekklesia "${compose[@]}" ||
    fail "PostgreSQL never served the database the 0.2.8 fixture restores into."
  "${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -q -U ekklesia -d ekklesia \
    <"$upgrade_fixture/database.sql" >/dev/null || fail "the 0.2.8 fixture did not restore."
  # Better Auth 1.7's predeployment check (docs/development/identity.md): no duplicate sign-in methods.
  duplicates="$("${compose[@]}" exec -T postgres psql -U ekklesia -d ekklesia -Atc \
    "select provider_id, account_id, count(*) from ekklesia_core_account group by 1, 2 having count(*) > 1")"
  [[ -z "$duplicates" ]] || fail "the 0.2.8 database has duplicate sign-in methods."
  echo "ok   restored; the Better Auth duplicate sign-in method check is clean"

  step "Installing the released Signage 0.2.0 package, then planning and applying with this image"
  install_upgrade_module() {
    local verified
    verified="$(
      docker run --rm --network none --read-only \
        --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
        --tmpfs /run/ekklesia-verifier:rw,nosuid,nodev,exec,size=1100m,mode=0700,uid=1000,gid=1000 \
        --cap-drop ALL --security-opt no-new-privileges \
        -e EKKLESIA_MODULE_VERIFIER_SCRATCH_DIR=/run/ekklesia-verifier \
        -v "$daemon_work/package:/package:ro" -v "$daemon_work/staging:/staging" \
        --entrypoint node "$image" core/dist/cli/verify-module-package.js "/package/${package_archive}" \
        --sha256-file "/package/${package_archive}.sha256" --extract-to "/staging/signage" 2>&1
    )" || fail "the Signage 0.2.0 package did not verify: ${verified}"
    docker run --rm --network none --entrypoint sh -v "$daemon_work/modules:/modules" \
      -v "$daemon_work/staging:/staging" "$postgres_image" -ec '
        cp -R /staging/signage /modules/.incoming-signage && rm -rf /staging/signage &&
        chown -R 0:0 /modules/.incoming-signage && chmod -R a+rX,go-w /modules/.incoming-signage &&
        mv /modules/.incoming-signage /modules/signage' ||
      fail "Signage could not be installed into module storage."
  }
  install_upgrade_module

  step "Converting the single-role 0.2.8 installation to the owner and runtime roles (ADR 0084)"
  # Before the conversion, the installation runs as one superuser: Doctor's legacy warning (D6).
  legacy_doctor="$("${compose[@]}" run --rm --no-deps \
    -e DATABASE_URL="postgresql://ekklesia:${postgres_password}@postgres:5432/ekklesia" \
    migrate node core/dist/cli/doctor.js 2>&1 || true)"
  grep -q '! One database role, a superuser' <<<"$legacy_doctor" ||
    fail "Doctor did not warn about the unconverted single-role installation."
  provision_roles || fail "provisioning failed on the 0.2.8 database."
  provision_roles || fail "provisioning a second time was not idempotent."
  expect_migrate_cannot_apply
  plan="$("${compose[@]}" run --rm --no-deps migrations 2>&1)" || fail "migration planning failed."
  grep -q '^- \[applied\] signage:0000_initial' <<<"$plan" ||
    fail "the plan does not recognise Signage's 0.2.8 migration history."
  apply_output="$("${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js 2>&1)" ||
    fail "migrations (apply) failed on the 0.2.8 database."
  grep -q '^Privileges reconciled for the runtime role ekklesia_runtime and the sealer role ekklesia_sealer\.$' <<<"$apply_output" ||
    fail "applying did not reconcile the runtime and sealer roles' privileges."
  "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
    fail "reapplying migrations to the upgraded database was not idempotent."
  plan="$("${compose[@]}" run --rm --no-deps migrations 2>&1)" || fail "migration planning failed."
  # No `retained` part: Signage is installed, so no applied history belongs to an absent module.
  grep -Eq '^Migration plan \([0-9]+ applied, 0 pending, 0 approval-blocked\):$' <<<"$plan" ||
    fail "the upgraded database still has pending, blocked, or retained migrations."
  # The one adjustment to restored data: the fixture's sessions had a seven-day lifetime when 0.2.8
  # issued them. This models an upgrade made while they are live (see the integration harness).
  "${compose[@]}" exec -T postgres psql -U ekklesia -d ekklesia -qc \
    "update ekklesia_core_session set expires_at = (now() at time zone 'utc') + interval '7 days' where token in ($(read_fixture "Object.values(f.sessions).map((s) => \"'\" + s.token + \"'\").join(',')"))" \
    >/dev/null || fail "the fixture's sessions could not be revived."
  echo "ok   converted and upgraded with this image: provisioned twice, migrated as the owner twice, nothing changed the second time"
else
  step "Provisioning the database roles, then planning and explicitly applying migrations as the owner"
  postgres_wait_for_database 90 ekklesia ekklesia "${compose[@]}" ||
    fail "PostgreSQL never served this run's database."
  provision_roles || fail "provisioning the database roles failed."
  provision_roles || fail "provisioning a second time was not idempotent."
  expect_migrate_cannot_apply
  "${compose[@]}" run --rm --no-deps migrations >/dev/null || fail "migrations (plan) failed."
  apply_output="$("${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js 2>&1)" ||
    fail "migrations (apply) failed."
  grep -q '^Privileges reconciled for the runtime role ekklesia_runtime and the sealer role ekklesia_sealer\.$' <<<"$apply_output" ||
    fail "applying did not reconcile the runtime and sealer roles' privileges."
  "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
    fail "reapplying migrations was not idempotent."
  echo "ok   provisioned twice, migrated as the owner, and migrate (the runtime role) refused to apply"
fi

# The operator's apply is recorded (ADR 0080 slice 7): one migrations.apply record per migration it
# applied, written through the append function as the migration role (the owner once roles are split),
# with the run's correlation id, and
# none for the idempotent second run. On the upgrade, the migrations 0.2.8 applied before the audit
# existed have no record; every record names a migration in the history, once.
audit_count() {
  "${compose[@]}" exec -T postgres psql -U ekklesia -d ekklesia -Atc "$1"
}
migration_records="$(audit_count "SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'migrations.apply'")"
duplicate_records="$(audit_count "SELECT count(*) FROM (SELECT metadata->>'migration' FROM ekklesia_core_security_audit WHERE action = 'migrations.apply' GROUP BY 1 HAVING count(*) > 1) d")"
unknown_records="$(audit_count "SELECT count(*) FROM ekklesia_core_security_audit a WHERE a.action = 'migrations.apply' AND (a.actor_kind <> 'operator' OR a.correlation_id NOT LIKE 'cli-%' OR NOT EXISTS (SELECT 1 FROM ekklesia_core_migrations h WHERE h.identity = a.metadata->>'migration' AND h.module_id = a.metadata->>'moduleId'))")"
history_rows="$(audit_count "SELECT count(*) FROM ekklesia_core_migrations")"
((migration_records > 0)) || fail "applying migrations recorded no migrations.apply record."
((duplicate_records == 0)) || fail "a migration was recorded as applied more than once."
((unknown_records == 0)) || fail "a migrations.apply record names no applied migration, or no operator run."
if [[ "$scenario" != upgrade ]]; then
  ((migration_records == history_rows)) ||
    fail "the fresh install recorded ${migration_records} migrations.apply records for ${history_rows} applied migrations."
fi
echo "ok   the operator's apply recorded each migration it applied once (${migration_records}), and the second run nothing"

step "Starting the API and the proxy"
if ! up_output="$("${compose[@]}" up --detach --wait --wait-timeout 180 2>&1)"; then
  compose_report_not_ready "$up_output" "${compose[@]}"
  fail "the API and proxy did not become healthy."
fi

# Caddy creates its internal CA on first start. The test clients trust it, plus the installation CA
# for their direct connection to object-storage.
for _ in $(seq 1 30); do
  if "${compose[@]}" exec -T proxy cat /data/caddy/pki/authorities/local/root.crt \
    >"$work/caddy-root.crt" 2>/dev/null && [[ -s "$work/caddy-root.crt" ]]; then
    break
  fi
  sleep 1
done
[[ -s "$work/caddy-root.crt" ]] || fail "the test proxy's internal CA did not appear."
cat "$work/caddy-root.crt" "$work/tls/ca.crt" >"$work/client-ca.pem"
cp scripts/lib/deploy-smoke-client.mjs "$work/client.mjs"
stage client-ca.pem
stage client.mjs

edge_network="${project}_edge"
host_mappings=(--add-host "${hostname}:${proxy_address}" --add-host "${storage_hostname}:${proxy_address}")
if [[ -n "$dashboard_hostname" ]]; then
  host_mappings+=(--add-host "${dashboard_hostname}:${proxy_address}")
fi
client() {
  local mode="$1"
  shift
  docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
    --label "${EKKLESIA_CI_LABEL}=${project}" \
    --network "$edge_network" "$@" "${host_mappings[@]}" \
    -e NODE_EXTRA_CA_CERTS=/smoke/client-ca.pem -e SMOKE_HOSTNAME="$hostname" \
    -e SMOKE_DASHBOARD_HOSTNAME="$dashboard_hostname" \
    -e SMOKE_STORAGE_HOSTNAME="$storage_hostname" \
    -e S3_ACCESS_KEY="$s3_access_key" -e S3_SECRET_KEY="$s3_secret_key" \
    -v "$daemon_work/client.mjs:/smoke/client.mjs:ro" \
    -v "$daemon_work/client-ca.pem:/smoke/client-ca.pem:ro" \
    --entrypoint node "$image" /smoke/client.mjs "$mode"
}

# Dashboard mail's directory is deliberately not prepared here, as on an upgrade that skipped the
# installer (ADR 0107, D8): Compose created it empty and root-owned, and the API started anyway.
mail_directory_state="$(docker run --rm --network none --entrypoint sh -v "$daemon_work:/w:ro" "$postgres_image" -ec \
  'stat -c "%u %a" /w/mail; ls -A /w/mail | wc -l')" || fail "Dashboard mail's directory could not be inspected."
[[ "$mail_directory_state" == $'0 755\n0' ]] ||
  fail "Compose did not create Dashboard mail's directory empty and root-owned (got: ${mail_directory_state//$'\n'/, })."
echo "ok   the API started with Dashboard mail's directory uninitialized, as Compose creates it"

step "Checking the API, Dashboard, storage delivery, and client-address chain through the proxy"
client edge || fail "edge checks failed."

step "Checking the tunnel connector's client-address path from its fixed address"
client tunnel --ip "$tunnel_address" || fail "tunnel checks failed."

# restart_api <command...>: stops the API, runs the command, and starts the API again. A controlled
# restart is the only way a module change is picked up; nothing is ever hot loaded.
restart_api() {
  "${compose[@]}" stop api >/dev/null 2>&1 || fail "the API did not stop."
  "$@"
  if ! up_output="$("${compose[@]}" up --detach --wait --wait-timeout 180 api 2>&1)"; then
    compose_report_not_ready "$up_output" "${compose[@]}"
    fail "the API did not become healthy after a restart."
  fi
}

# recreate_api removes the application container, not its installation-owned module bind mount or
# database volumes, then creates a fresh container from the same generic image.
recreate_api() {
  "${compose[@]}" stop api >/dev/null 2>&1 || fail "the API did not stop for recreation."
  "${compose[@]}" rm --force api >/dev/null 2>&1 || fail "the API container was not removed."
  if ! up_output="$("${compose[@]}" up --detach --wait --wait-timeout 180 api 2>&1)"; then
    compose_report_not_ready "$up_output" "${compose[@]}"
    fail "the recreated API did not become healthy."
  fi
}

if [[ "$scenario" == upgrade ]]; then
  owner_email="$(read_fixture 'f.accounts.owner.email')"
  owner_password="$(read_fixture 'f.accounts.owner.password')"
  step "Refusing a second initial owner on the upgraded installation"
  if printf '%s' "another-owner-password" |
    "${compose[@]}" run --rm --no-deps -T migrate node core/dist/cli/create-initial-owner.js \
      --email second-owner@smoke.test >/dev/null 2>&1; then
    fail "the initial-owner command created a second owner on an installation that has one."
  fi
  echo "ok   the initial-owner command refuses: the 0.2.8 owner is still the installation's owner"

  upgrade_checks() {
    client upgrade --ip "$session_client_address" -v "$daemon_work/fixture.json:/smoke/fixture.json:ro"
  }
  step "Checking the 0.2.8 installation's people, sessions, grants, Settings, Signage, and display"
  upgrade_checks || fail "upgrade checks failed."

  if [[ -n "$rollback_image" ]]; then
    step "Rollback rehearsal: the previous image against the upgraded database"
    set_env "$work/compose.env" EKKLESIA_IMAGE "$rollback_image"
    # A release from before ADR 0153 reaches modules' tables as the runtime role, which this release
    # took them from. Its own provisioning gives them back, as deploy/README.md says.
    provision_roles || fail "the previous image's provisioning failed on the upgraded database."
    recreate_api
    upgrade_checks || fail "upgrade checks failed on the previous image after the upgrade."
    step "Rolling forward again to this image"
    set_env "$work/compose.env" EKKLESIA_IMAGE "$image"
    provision_roles || fail "provisioning after rolling forward again failed."
    recreate_api
    upgrade_checks || fail "upgrade checks failed after rolling forward again."
  fi
else
  step "Creating the initial owner with the image's own CLI, then signing in and out through the proxy"
  owner_email="owner@smoke.test"
  owner_password="$(openssl rand -hex 16)"
  printf '%s' "$owner_password" |
    "${compose[@]}" run --rm --no-deps -T migrate node core/dist/cli/create-initial-owner.js \
      --email "$owner_email" >/dev/null || fail "creating the initial owner failed."
  echo "ok   the initial owner was created from the image (password on standard input)"
  client session --ip "$session_client_address" \
    -e SMOKE_OWNER_EMAIL="$owner_email" -e SMOKE_OWNER_PASSWORD="$owner_password" ||
    fail "session checks failed."
fi

psql_as_superuser() {
  "${compose[@]}" exec -T postgres psql -U ekklesia -d ekklesia -Atc "$1"
}

# module_permission_states <module id>: the distinct states of the module's permission records, or
# `none` (ADR 0076 §11, ADR 0087 §2).
module_permission_states() {
  psql_as_superuser "SELECT coalesce(string_agg(DISTINCT state, ',' ORDER BY state), 'none') FROM ekklesia_core_permission_record WHERE module_id = '$1'"
}

# expect_module_permissions <state> <action> <count>: every one of the module's permission records is
# in <state>, and <action> was recorded <count> times for each of them, as the system.
expect_module_permissions() {
  [[ "$(module_permission_states "$module_id")" == "$1" ]] ||
    fail "the module's permission records are not all $1 ($(module_permission_states "$module_id"))."
  [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_permission_record p WHERE p.module_id = '${module_id}' AND (SELECT count(*) FROM ekklesia_core_security_audit a WHERE a.action = '$2' AND a.target_id = p.permission_id AND a.actor_kind = 'system') <> $3")" == 0 ]] ||
    fail "the module's permissions were not each recorded $3 time(s) as $2."
}

step "Changing an Account's status with the image's own command, as the owner role (ADR 0088)"
# account_status <flags>: the operator's command, in the migrations service, which holds the owner
# role's credential and never the runtime role's (ADR 0088 §1, §3).
account_status() {
  "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/account-status.js "$@" 2>&1
}
if [[ "$scenario" == upgrade ]]; then
  sole_owner_email="owner@upgrade-fixture.test"
else
  sole_owner_email="$owner_email"
fi
sole_owner_id="$(psql_as_superuser "SELECT id FROM ekklesia_core_user WHERE email = '${sole_owner_email}'")"
[[ -n "$sole_owner_id" ]] || fail "could not find the installation's owner."
if refusal="$(account_status --deactivate --account "$sole_owner_id")"; then
  fail "the command deactivated the installation's last active platform owner."
fi
grep -q "last active platform owner" <<<"$refusal" ||
  fail "deactivating the last active owner failed for another reason."
[[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_account_status")" == 0 ]] ||
  fail "a refused deactivation left a status row."
echo "ok   the command refuses to deactivate the last active platform owner, and changes nothing"
if [[ "$scenario" == upgrade ]]; then
  member_id="$(psql_as_superuser "SELECT id FROM ekklesia_core_user WHERE email = 'device-manager@upgrade-fixture.test'")"
  account_status --deactivate --account "$member_id" >/dev/null ||
    fail "the command could not deactivate a 0.2.8 member."
  [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_session WHERE user_id = '${member_id}'")" == 0 ]] ||
    fail "deactivation left the member's sessions in place."
  [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'account.deactivated' AND target_id = '${member_id}' AND actor_kind = 'operator'")" == 1 ]] ||
    fail "the deactivation was not recorded exactly once, as the operator."
  [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_event WHERE stream = 'account:${member_id}' AND type = 'core.account.deactivated'")" == 1 ]] ||
    fail "the deactivation's event was not appended exactly once."
  account_status --reactivate --account "$member_id" >/dev/null ||
    fail "the command could not reactivate the member."
  [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_account_status")" == 0 ]] ||
    fail "reactivation left a status row."
  echo "ok   a 0.2.8 member was deactivated (sessions ended, recorded, announced) and reactivated"
fi

if [[ "$scenario" == upgrade ]]; then
  # One start, and Signage's permissions are recorded, with nothing to review (plan task 14).
  expect_module_permissions active permission.registered 1
  echo "ok   one start recorded each of Signage's permissions active (ADR 0087 §2)"
fi

# module_storage <script>: runs a root shell over this run's module storage, as an operator changing
# installed modules on the host would. The API never writes it; it is mounted read-only.
module_storage() {
  docker run --rm -i --network none --entrypoint sh -v "$daemon_work/modules:/modules" \
    "$postgres_image" -ec "$1"
}

# install_test_module: verifies the package with the generic image's own verifier, which writes the
# verified module directory to staging, then moves it into module storage under a hidden name, which
# discovery ignores, and renames it into place in one step, owned by root and readable by the API's
# unprivileged user. Nothing unverified ever reaches module storage.
install_test_module() {
  local verified
  verified="$(
    docker run --rm --network none --read-only \
      --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
      --tmpfs /run/ekklesia-verifier:rw,nosuid,nodev,exec,size=1100m,mode=0700,uid=1000,gid=1000 \
      --cap-drop ALL --security-opt no-new-privileges \
      -e EKKLESIA_MODULE_VERIFIER_SCRATCH_DIR=/run/ekklesia-verifier \
      -v "$daemon_work/package:/package:ro" -v "$daemon_work/staging:/staging" \
      --entrypoint node "$image" core/dist/cli/verify-module-package.js "/package/${package_archive}" \
      --sha256-file "/package/${package_archive}.sha256" --extract-to "/staging/${module_id}" 2>&1
  )" || fail "the module package did not verify: ${verified}"
  echo "ok   ${verified%%$'\n'*}"
  docker run --rm --network none --entrypoint sh -v "$daemon_work/modules:/modules" \
    -v "$daemon_work/staging:/staging" -e MODULE_ID="$module_id" "$postgres_image" -ec '
      incoming="/modules/.incoming-${MODULE_ID}"
      installed="/modules/${MODULE_ID}"
      staged="/staging/${MODULE_ID}"
      rm -rf "$incoming" && cp -R "$staged" "$incoming" && rm -rf "$staged" &&
      chown -R 0:0 "$incoming" && chmod -R a+rX,go-w "$incoming" && mv "$incoming" "$installed"' ||
    fail "the verified module could not be installed into module storage."
}

# The package and its claimed digest are deliberately made to disagree. The verifier must reject it
# before extraction; the valid release pair is left untouched for the installation that follows.
reject_invalid_package() {
  local rejected zero_digest
  zero_digest="$(printf '0%.0s' {1..64})"
  if rejected="$(
    docker run --rm --network none --read-only \
      --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
      --tmpfs /run/ekklesia-verifier:rw,nosuid,nodev,exec,size=1100m,mode=0700,uid=1000,gid=1000 \
      --cap-drop ALL --security-opt no-new-privileges \
      -e EKKLESIA_MODULE_VERIFIER_SCRATCH_DIR=/run/ekklesia-verifier \
      -v "$daemon_work/package:/package:ro" \
      --entrypoint node "$image" core/dist/cli/verify-module-package.js "/package/${package_archive}" \
      --sha256 "$zero_digest" 2>&1
  )"; then
    fail "the verifier accepted a package whose archive did not match its claimed digest."
  fi
  grep -q '^\[MODULE_PACKAGE_DIGEST_MISMATCH\]' <<<"$rejected" ||
    fail "the invalid package was rejected for an unexpected reason."
  echo "ok   an invalid package is rejected before installation"
}

# module_check <expectation> [page]: "absent", or the exact JSON array of values `example` must
# return. `page` is whether its Dashboard address is served (ADR 0057): by default, exactly when the
# module is running; "served" for a module that is installed but disabled, whose address still opens
# the Dashboard so it can say the module is unavailable.
module_check() {
  client module --ip "$module_client_address" -e SMOKE_MODULE_EXPECT="$1" \
    -e SMOKE_MODULE_PAGE="${2:-}" \
    -e SMOKE_MODULE_ID="$module_id" -e SMOKE_MODULE_PROBE_PATH="$module_probe_path" \
    -e SMOKE_OWNER_EMAIL="$owner_email" -e SMOKE_OWNER_PASSWORD="$owner_password"
}

# plan_output: the read-only migration plan, as `docker compose run --rm migrations` prints it.
plan_output() {
  "${compose[@]}" run --rm --no-deps migrations 2>&1 || fail "migration planning failed."
}

# module_logins <condition>: the module's own database login where <condition> holds, or nothing. Read
# from pg_authid by what provisioning wrote on the role, never by a name made here (ADR 0153).
module_logins() {
  psql_as_superuser "SELECT coalesce(string_agg(rolname, ','), '') FROM pg_authid WHERE shobj_description(oid, 'pg_authid') LIKE '%purpose=module; module=${module_id}; database=ekklesia' AND ($1)"
}

# expect_module_login_open: provisioning made the installed module's login, which can sign in with its
# password and holds no privileged attribute, no membership, and nothing it owns.
expect_module_login_open() {
  local login
  login="$(module_logins "rolcanlogin AND rolpassword IS NOT NULL AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)")"
  [[ -n "$login" && "$login" != *,* ]] || fail "the installed module has no database login of its own."
  [[ "$(psql_as_superuser "SELECT (SELECT count(*) FROM pg_auth_members WHERE member = '${login}'::regrole OR roleid = '${login}'::regrole) + (SELECT count(*) FROM pg_class WHERE relowner = '${login}'::regrole)")" == 0 ]] ||
    fail "the module's database login has a membership, or owns something."
}

# expect_module_tables <when>: the module's tables belong to a role of their own, which can't sign in and
# which only the owner role may act as (ADR 0153 §1).
expect_module_tables() {
  local owners
  owners="$(psql_as_superuser "SELECT string_agg(DISTINCT pg_get_userbyid(relowner), ',') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND starts_with(relname, replace('${module_id}', '-', '_') || '_')")"
  [[ -n "$owners" && "$owners" != *,* &&
    "$(psql_as_superuser "SELECT shobj_description(r.oid, 'pg_authid') LIKE '%purpose=module-tables; module=${module_id}; database=ekklesia' AND NOT r.rolcanlogin AND (SELECT string_agg(pg_get_userbyid(m.member), ',') FROM pg_auth_members AS m WHERE m.roleid = r.oid) = 'ekklesia_owner' FROM pg_roles AS r WHERE r.rolname = '${owners}'")" == t ]] ||
    fail "the module's tables do not belong to a role of the module's own, $1: ${owners:-it has none}."
}

# expect_module_login_closed: the login of a module that is not installed can't sign in, and has no
# password.
expect_module_login_closed() {
  [[ -n "$(module_logins "NOT rolcanlogin AND rolpassword IS NULL")" && -z "$(module_logins "rolcanlogin")" ]] ||
    fail "the removed module's database login is still open."
}

# prepare_browser: what a headless Chromium needs before its first start, once the proxy is up.
prepare_browser() {
  # Chromium trusts this run's proxy through the public-key hash of Caddy's internal intermediate CA,
  # which signs every certificate the test proxy serves: no CA is installed anywhere, and nothing but
  # this run's certificates is accepted.
  "${compose[@]}" exec -T proxy cat /data/caddy/pki/authorities/local/intermediate.crt \
    >"$work/caddy-intermediate.crt" || fail "the test proxy's intermediate CA is unavailable."
  spki="$(openssl x509 -in "$work/caddy-intermediate.crt" -pubkey -noout |
    openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | openssl base64 -A)"
  browser_container="${project}-browser"
  cp scripts/lib/deploy-smoke-browser.mjs "$work/browser.mjs"
  stage browser.mjs
}

# start_owner_browser: a fresh browser, with no session of an earlier one.
start_owner_browser() {
  docker rm --force "$browser_container" >/dev/null 2>&1 || true
  # The image's entry script passes its arguments on unquoted, so none may contain a space: the
  # hostnames reach Chromium through /etc/hosts, which it reads, rather than a resolver rule.
  # Docker's default 64 MiB /dev/shm is too small for one tab that loads the Dashboard, a module,
  # and its live streams dozens of times: Chromium then fails requests with
  # ERR_INSUFFICIENT_RESOURCES partway through. A real desktop has far more.
  docker run --detach --rm --name "$browser_container" --label "${EKKLESIA_CI_LABEL}=${project}" \
    --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp --shm-size 512m \
    --network "$edge_network" --ip "$browser_address" "${host_mappings[@]}" \
    "$browser_image" \
    "--ignore-certificate-errors-spki-list=${spki}" \
    --user-data-dir=/tmp/profile >/dev/null || fail "the headless browser did not start."
}

# run_browser_checks [<docker run arguments>...]: the browser assertions, on a fresh browser.
run_browser_checks() {
  start_owner_browser
  docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
    --label "${EKKLESIA_CI_LABEL}=${project}" \
    --network "$edge_network" \
    -e SMOKE_CDP_ADDRESS="${browser_address}:9222" \
    -e SMOKE_HOSTNAME="$hostname" -e SMOKE_DASHBOARD_HOSTNAME="$dashboard_hostname" \
    -e SMOKE_OWNER_EMAIL="$owner_email" -e SMOKE_OWNER_PASSWORD="$owner_password" \
    -v "$daemon_work/browser.mjs:/smoke/browser.mjs:ro" "$@" \
    --entrypoint node "$image" /smoke/browser.mjs
}

if [[ "$scenario" == released ]]; then
  install_released_modules() {
    local released plan
    for released in "${released_modules[@]}"; do
      read -r module_id _ package_archive _ <<<"$released"
      install_test_module
    done
    provision_roles || fail "provisioning the published modules' database logins failed."
    each_released_module expect_module_login_open
    "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
      fail "applying the published modules' migrations failed."
    plan="$(plan_output)"
    grep -q '0 pending, 0 approval-blocked' <<<"$plan" ||
      fail "a published module's migrations are not all applied."
  }
  # each_released_module <command...>: the command once for each module, with module_id set to it.
  each_released_module() {
    local released
    for released in "${released_modules[@]}"; do
      read -r module_id _ <<<"$released"
      "$@"
    done
  }
  expect_running() { module_check present || fail "the published ${module_id} did not run."; }
  expect_switched_off() {
    module_check absent served || fail "the published ${module_id} still runs after being disabled."
  }
  set_released_module() {
    "${compose[@]}" run --rm --no-deps migrate node core/dist/cli/set-module-enabled.js "$1" \
      --module "$module_id" >/dev/null || fail "${module_id} could not be changed with ${1}."
  }
  # released_data: a digest of every row in the current module's own tables. Prints nothing else, and
  # fails for a module that has stored nothing, which would make "unchanged" worth nothing.
  released_data() {
    local rows
    rows="$("${compose[@]}" exec -T postgres pg_dump -U ekklesia -d ekklesia --data-only --inserts \
      --table="${module_id//-/_}_*" | grep '^INSERT INTO')" || fail "${module_id} has stored nothing."
    echo "${module_id} $(LC_ALL=C sort <<<"$rows" | sha256sum | cut -d' ' -f1)"
  }

  step "Installing the published modules together, unchanged, migrating explicitly, and restarting the API"
  restart_api install_released_modules
  each_released_module expect_running

  step "Opening every page of every published module in a real browser, and storing something in each"
  prepare_browser
  # What has to be there is read from the packages, whose bytes are the pinned ones, and not from Core,
  # which could have lost it.
  mkdir "$work/released"
  cp "$released_modules_file" scripts/lib/released-modules.mjs "$work/released/"
  for released in "${released_modules[@]}"; do
    read -r module_id _ package_archive _ <<<"$released"
    tar -xzOf "$work/package/${package_archive}" "${module_id}/ekklesia.module.json" \
      >"$work/released/${module_id}.json" || fail "${package_archive} has no manifest."
  done
  stage released
  released_browser=(-v "$daemon_work/released:/smoke/released:ro"
    -e SMOKE_RELEASED_MODULES=/smoke/released)
  run_browser_checks "${released_browser[@]}" -e SMOKE_RELEASED_STORE=1 ||
    fail "a published module does not work in the browser."
  stored="$(each_released_module released_data)" || fail "the published modules' data could not be read."

  step "Disabling the published modules, and enabling them again"
  restart_api each_released_module set_released_module --disable
  each_released_module expect_switched_off
  restart_api each_released_module set_released_module --enable

  step "Recreating the API's container: the published modules come back with what was stored"
  recreate_api
  each_released_module expect_running
  [[ "$(each_released_module released_data)" == "$stored" ]] ||
    fail "what a published module had stored changed."
  echo "ok   what each published module had stored is the same, row for row"
  run_browser_checks "${released_browser[@]}" ||
    fail "a published module does not work in the browser after it came back."

  echo "Published modules smoke test passed: $(for released in "${released_modules[@]}"; do
    read -r module_id module_version _ <<<"$released"
    printf '%s %s ' "$module_id" "$module_version"
  done)"
  exit 0
fi

if [[ "$topology" == split ]]; then
  step "Booting the generic image with empty module storage"
  module_check absent || fail "the image without modules did not run module-free."

  step "Rejecting an invalid package before installation"
  reject_invalid_package

  step "Installing the test module into module storage, provisioning its database login, migrating explicitly, and restarting the API"
  install_module_and_migrate() {
    install_test_module
    local plan refused
    plan="$(plan_output)"
    grep -q "^- \\[pending\\] ${module_id}:" <<<"$plan" ||
      fail "the plan does not list the installed module's migration as pending."
    # A module's login comes first (ADR 0153): without it nothing is migrated.
    if refused="$("${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js 2>&1)"; then
      fail "migrations were applied for a module that has no database login yet."
    fi
    grep -q '^\[MIGRATION_MODULE_ROLES_MISSING\]' <<<"$refused" ||
      fail "applying without the module's database login failed for another reason."
    grep -q "^- \\[pending\\] ${module_id}:" <<<"$(plan_output)" ||
      fail "a refused apply changed the module's migrations."
    provision_roles || fail "provisioning the installed module's database login failed."
    expect_module_login_open
    "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
      fail "applying the installed module's migration failed."
    # Its migration ran as that role, so nothing had to be handed over.
    expect_module_tables "once its migration was applied"
    plan="$(plan_output)"
    grep -q "^- \\[applied\\] ${module_id}:" <<<"$plan" ||
      fail "the plan does not list the installed module's migration as applied."
    if grep -q "^- \\[pending\\] ${module_id}:" <<<"$plan"; then
      fail "the installed module still has a pending migration after apply."
    fi
    "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
      fail "reapplying migrations was not idempotent."
  }
  restart_api install_module_and_migrate
  if [[ "$module_id" == example ]]; then
    module_check '[]' || fail "the installed module did not run from module storage."
    psql_as_superuser "INSERT INTO example_records (id, value) VALUES (gen_random_uuid(), 'kept')" \
      >/dev/null || fail "could not write the module's own data."
    module_check '["Hello, kept"]' || fail "the installed module did not read its own data."
  else
    module_check present || fail "the installed module did not run from module storage."
  fi

  step "Driving a real browser through the split Dashboard, a module, its display, and sign-out"
  prepare_browser
  if runs_scenario restarts; then
    run_browser_checks || fail "browser checks failed."
  fi

  if [[ -n "${EKKLESIA_SMOKE_DISPLAY_DEVICE:-}" ]]; then
    # A kiosk: a second browser whose profile directory is a volume, so it outlives the container
    # exactly as a kiosk's --user-data-dir outlives a browser restart.
    kiosk_container="${project}-kiosk"
    kiosk_volume="${project}-kiosk-profile"
    kiosk_address="10.249.${octet}.250"
    docker volume create --label "${EKKLESIA_CI_LABEL}=${project}" "$kiosk_volume" >/dev/null
    start_kiosk() {
      docker run --detach --rm --name "$kiosk_container" --label "${EKKLESIA_CI_LABEL}=${project}" \
        --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp \
        --network "$edge_network" --ip "$kiosk_address" "${host_mappings[@]}" \
        -v "${kiosk_volume}:/profile" \
        "$browser_image" \
        "--ignore-certificate-errors-spki-list=${spki}" \
        --user-data-dir=/profile >/dev/null || fail "the kiosk browser did not start."
    }
    wait_kiosk_exit() {
      for _ in $(seq 1 60); do
        docker inspect "$kiosk_container" >/dev/null 2>&1 || return 0
        sleep 0.5
      done
      fail "the kiosk browser did not exit after a clean close."
    }
    cp scripts/lib/deploy-smoke-display.mjs "$work/display.mjs"
    stage display.mjs
    # display_driver <budget seconds> <step>: one scenario with a hard budget. The driver enforces it
    # itself and names whatever call was still waiting; `timeout` is the backstop if it cannot.
    display_driver() {
      local budget="$1" step_name="$2" driver="${project}-display-${2}"
      timeout --signal=TERM "$((budget + 30))" \
        docker run --rm --name "$driver" --read-only --cap-drop ALL --security-opt no-new-privileges \
        --network "$edge_network" \
        -e SMOKE_CDP_ADDRESS="${browser_address}:9222" \
        -e SMOKE_KIOSK_CDP_ADDRESS="${kiosk_address}:9222" \
        -e SMOKE_CALL_TIMEOUT_MS="${EKKLESIA_SMOKE_CALL_TIMEOUT_MS:-30000}" \
        -e SMOKE_STEP_BUDGET_MS="$((budget * 1000))" \
        -e SMOKE_WATCH_MS="${EKKLESIA_SMOKE_WATCH_MS:-120000}" \
        -e SMOKE_RECYCLE_WATCH_MS="${EKKLESIA_SMOKE_RECYCLE_WATCH_MS:-330000}" \
        -e SMOKE_HOSTNAME="$hostname" -e SMOKE_DASHBOARD_HOSTNAME="$dashboard_hostname" \
        -e SMOKE_OWNER_EMAIL="$owner_email" -e SMOKE_OWNER_PASSWORD="$owner_password" \
        -v "$daemon_work/display.mjs:/smoke/display.mjs:ro" \
        --entrypoint node "$image" /smoke/display.mjs "$step_name"
      local status=$?
      if ((status == 124)); then
        echo "FAIL ${step_name}: the driver did not stop within its budget plus 30s; removed it"
        docker rm --force "$driver" >/dev/null 2>&1 || true
      fi
      return "$status"
    }
    display_status=0
    step "Pairing a kiosk display, then closing its browser cleanly"
    start_kiosk
    display_driver 180 pair || display_status=1
    wait_kiosk_exit
    step "Restarting the kiosk browser on the same profile"
    start_kiosk
    display_driver 120 restart || display_status=1
    for scenario in ${EKKLESIA_SMOKE_DISPLAY_SCENARIOS:-two-pages connectivity-blip session-blip stream-failure caching-probe stream-recycle revoke server-away}; do
      case "$scenario" in
      two-pages) budget=240 ;;
      stream-recycle) budget=420 ;;
      revoke | server-away) budget=210 ;;
      *) budget=150 ;;
      esac
      step "Display scenario: ${scenario} (budget ${budget}s)"
      if [[ "$scenario" != server-away ]]; then
        display_driver "$budget" "$scenario" || display_status=1
        continue
      fi
      # The driver watches the screens all the time; the API goes when it says so, for as long as an update takes.
      display_driver "$budget" "$scenario" >"$work/server-away.log" 2>&1 &
      driver_pid=$!
      until grep -qxF SERVER_MAY_GO "$work/server-away.log" || ! kill -0 "$driver_pid" 2>/dev/null; do sleep 1; done
      restart_api sleep 40
      wait "$driver_pid" || display_status=1
      cat "$work/server-away.log"
    done
    step "Proxy: streams aborted with an incomplete response (UTC time, path only)"
    # Captured, never printed: only each line's time and path (no query, so no signature) leave it.
    proxy_logs="$("${compose[@]}" logs --no-color proxy 2>/dev/null)" || proxy_logs=""
    grep -o '{.*"aborting with incomplete response".*}' <<<"$proxy_logs" |
      sed -E 's/.*"ts":([0-9]+)[^,]*,.*"uri":"([^"?]*)[^"]*".*/\1 \2/' |
      while read -r ts uri; do echo "     $(date -u -d "@${ts}" +%T) ${uri}"; done || true
    ((display_status == 0)) || fail "display-device checks failed."
  fi

  if runs_scenario restarts; then
    step "Restarting the API process with the installed module and data intact"
    restart_api
    if [[ "$module_id" == example ]]; then
      module_check '["Hello, kept"]' || fail "the module or its data did not survive an API restart."
    else
      module_check present || fail "the module did not survive an API restart."
    fi
    run_browser_checks || fail "the module UI did not survive an API restart."

    step "Recreating the API container with the same module storage and database volumes"
    recreate_api
    if [[ "$module_id" == example ]]; then
      module_check '["Hello, kept"]' || fail "the module or its data did not survive container recreation."
    else
      module_check present || fail "the module did not survive container recreation."
    fi
    plan="$(plan_output)"
    if grep -q "^- \\[pending\\] ${module_id}:" <<<"$plan"; then
      fail "container recreation made an applied module migration pending again."
    fi
    run_browser_checks || fail "the module UI did not survive container recreation."
    if [[ -n "${EKKLESIA_SMOKE_DISPLAY_DEVICE:-}" ]]; then
      display_driver 120 restart || fail "the display runtime or its data did not survive container recreation."
    fi

  fi

  if runs_scenario lifecycle; then
    step "Disabling and re-enabling the module through the supported lifecycle command"
    restart_api "${compose[@]}" run --rm --no-deps migrate node \
      core/dist/cli/set-module-enabled.js --disable --module "$module_id"
    module_check absent served || fail "the disabled module was still reported as running."
    # A disabled module is still discovered: its permissions stay registered (ADR 0028, 0087 §2).
    expect_module_permissions active permission.registered 1
    module_storage "test -d /modules/${module_id}" ||
      fail "disabling the module removed its installed package."
    restart_api "${compose[@]}" run --rm --no-deps migrate node \
      core/dist/cli/set-module-enabled.js --enable --module "$module_id"
    if [[ "$module_id" == example ]]; then
      module_check '["Hello, kept"]' || fail "the re-enabled module did not return with its data."
    else
      module_check present || fail "the re-enabled module did not return."
    fi
    run_browser_checks || fail "the re-enabled module UI did not return."

    step "Removing the module from module storage and restarting: Core runs, its data stays"
    # As documented: remove, provision, then apply. Provisioning closes the module's own login.
    remove_module() {
      module_storage "rm -rf /modules/${module_id}"
      provision_roles || fail "provisioning without the removed module failed."
      expect_module_login_closed
      expect_module_tables "once the module was removed"
    }
    restart_api remove_module
    module_check absent || fail "the removed module is still running."
    plan="$(plan_output)"
    grep -q "^- \\[retained\\] ${module_id}: .*applied migration.*kept; the module is not installed$" \
      <<<"$plan" || fail "migration planning did not report the removed module's retained history."
    grep -q '^Migration plan (.*0 pending, 0 approval-blocked, 1 retained):$' <<<"$plan" ||
      fail "migration planning did not succeed cleanly with the module absent."
    "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
      fail "applying migrations failed with the module absent."
    if [[ "$module_id" == example ]]; then
      [[ "$(psql_as_superuser "SELECT value FROM example_records")" == "kept" ]] ||
        fail "the removed module's data did not survive."
    fi
    # The restart after removal recorded it once, as the system (ADR 0080 slice 7, ADR 0086 §3).
    [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'module.removed' AND target_id = '${module_id}' AND actor_kind = 'system'")" == 1 ]] ||
      fail "removing the module was not recorded exactly once as module.removed."
    # Its permissions went dormant, each once (ADR 0076 §11, ADR 0087 §2).
    expect_module_permissions dormant permission.dormant 1
    echo "ok   the module is gone, Core runs, its history is retained, and its data survives"

    step "Reinstalling the exact same package and restarting: the module returns with its previous data"
    # As documented: install, provision, then apply. Provisioning with the module absent closed its
    # login and took back its grants on its tables (ADR 0153); with it installed again it opens the
    # login and grants them again, with nothing to migrate.
    reinstall_and_reconcile() {
      install_test_module
      provision_roles || fail "provisioning after reinstalling the module failed."
      expect_module_login_open
      "${compose[@]}" run --rm --no-deps migrations node core/dist/cli/apply-migrations.js >/dev/null ||
        fail "applying after reinstalling the module failed."
    }
    restart_api reinstall_and_reconcile
    plan="$(plan_output)"
    grep -q "^- \\[applied\\] ${module_id}:" <<<"$plan" ||
      fail "the restored module's migration history is not valid."
    if grep -q '\[retained\]\|\[pending\]' <<<"$plan"; then
      fail "the restored module left retained or pending migrations."
    fi
    if [[ "$module_id" == example ]]; then
      module_check '["Hello, kept"]' || fail "the restored module did not return with its data."
    else
      module_check present || fail "the restored module did not return."
    fi
    run_browser_checks || fail "the restored module UI did not return."
    if [[ -n "${EKKLESIA_SMOKE_DISPLAY_DEVICE:-}" ]]; then
      display_driver 120 restart || fail "the restored display runtime did not return with its data."
    fi
    # Discovered when first installed, and again when it returned: twice, and removed once.
    [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'module.discovered' AND target_id = '${module_id}'")" == 2 ]] ||
      fail "the module's return was not recorded exactly once as module.discovered."
    [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'module.removed' AND target_id = '${module_id}'")" == 1 ]] ||
      fail "the module's removal was recorded more than once."
    # Its permissions did not return on their own: they wait for an administrator's review.
    expect_module_permissions pending_review permission.returned 1
    echo "ok   the restored module runs again, with its history strict and its data intact"
    echo "ok   its permissions went dormant when it left and wait for review now it is back (ADR 0087)"

    step "Recovering the module's permissions with the image's own command, as the owner role (ADR 0089)"
    # permission_records <service> <flags>: the host operator's recovery (ADR 0087 §8). The
    # migrations service holds the owner role's credential; migrate holds only the runtime role's,
    # which the command refuses before connecting.
    permission_records() {
      local service="$1"
      shift
      "${compose[@]}" run --rm --no-deps "$service" node core/dist/cli/permission-records.js "$@" 2>&1
    }
    if refused="$(permission_records migrate --reactivate --module "$module_id")"; then
      fail "the recovery command ran with the runtime role's credential."
    fi
    grep -q "never as the runtime role" <<<"$refused" ||
      fail "the recovery command refused the runtime role for another reason."
    listed="$(permission_records migrations --list)" || fail "listing the permission records failed."
    grep -q "pending review: active" <<<"$listed" ||
      fail "the listing did not show the module's permissions as recoverable."
    dry="$(permission_records migrations --reactivate --module "$module_id" --dry-run)" ||
      fail "the recovery dry run failed."
    grep -q "dry run; nothing was changed" <<<"$dry" || fail "the dry run did not say it changed nothing."
    [[ "$(module_permission_states "$module_id")" == pending_review ]] ||
      fail "the dry run changed the module's permission records."
    recovered="$(permission_records migrations --reactivate --module "$module_id")" ||
      fail "the recovery command failed."
    grep -q "each recorded as permission.reactivate" <<<"$recovered" ||
      fail "the recovery command did not report what it recovered."
    [[ "$(module_permission_states "$module_id")" == active ]] ||
      fail "the module's permission records are not active after recovery."
    [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_permission_record p WHERE p.module_id = '${module_id}' AND (SELECT count(*) FROM ekklesia_core_security_audit a WHERE a.action = 'permission.reactivate' AND a.target_id = p.permission_id AND a.actor_kind = 'operator') <> 1")" == 0 ]] ||
      fail "each recovered permission was not recorded exactly once as permission.reactivate."
    [[ "$(psql_as_superuser "SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed' AND metadata ->> 'table' = 'ekklesia_core_permission_record'")" == 0 ]] ||
      fail "the recovery left a permission-record change unattributed."
    again="$(permission_records migrations --reactivate --module "$module_id")" ||
      fail "running the recovery command again failed."
    grep -q "Nothing to reactivate" <<<"$again" || fail "running the recovery again changed something."
    for line in "$refused" "$listed" "$dry" "$recovered" "$again"; do
      if grep -qiE "postgres(ql)?://|password|select |update " <<<"$line"; then
        fail "the recovery command printed a connection string or SQL."
      fi
    done
    echo "ok   the image's own command recovers them as the owner role, once each, and refuses the runtime role"
  fi
fi

step "Proving the API's database connection is certificate-verified TLS"
api_container="$("${compose[@]}" ps -q api)"
api_data_address="$(
  docker inspect --format "{{(index .NetworkSettings.Networks \"${project}_data\").IPAddress}}" \
    "$api_container"
)"
[[ -n "$api_data_address" ]] || fail "could not find the API's database-network address."
# touch_api_database: one readiness request inside the API container, the image's own health check,
# which makes one database round trip. The API's pool closes a connection after 10 s idle (pg-pool's
# default, kept: production pool behaviour is not what this tests), and the checks that sample
# pg_stat_activity can follow slow steps that never use the API; without this a sample can find no
# connection at all (#236).
touch_api_database() {
  "${compose[@]}" exec -T api node -e "fetch('http://127.0.0.1:' + (process.env.EKKLESIA_API_PORT || '3000') + '/api/v1/health/ready', { signal: AbortSignal.timeout(4000) }).then((response) => process.exit(response.status === 200 ? 0 : 1), () => process.exit(1))" ||
    fail "the API did not answer a readiness request before its database connections were inspected."
}
touch_api_database
tls_connections="$(psql_as_superuser "SELECT count(*) FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid) WHERE a.client_addr = '${api_data_address}' AND s.ssl AND s.version = 'TLSv1.3'")"
plain_connections="$(psql_as_superuser "SELECT count(*) FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid) WHERE a.client_addr = '${api_data_address}' AND NOT s.ssl")"
((tls_connections > 0)) || fail "the API holds no TLS 1.3 database connection."
((plain_connections == 0)) || fail "the API holds a database connection without TLS."
echo "ok   the API's database connections are TLS 1.3 (${tls_connections}), none plaintext"

# PostgreSQL itself refuses a network connection without TLS.
if "${compose[@]}" exec -T -e PGPASSWORD="$postgres_password" postgres \
  psql "host=postgres user=ekklesia dbname=ekklesia sslmode=disable" -Atc 'SELECT 1' >/dev/null 2>&1; then
  fail "PostgreSQL accepted a plaintext network connection."
fi
echo "ok   PostgreSQL refuses a plaintext network connection"

# The server cannot see whether a client verified it, so verification is proven by refusal: the
# same command fails against a CA that did not issue the certificate, and against a host the
# certificate does not name.
openssl ecparam -name prime256v1 -genkey -noout -out "$work/other-ca.key" 2>/dev/null
openssl req -x509 -new -sha256 -days 1 -key "$work/other-ca.key" -out "$work/other-ca.crt" \
  -subj "/CN=Unrelated CA" 2>/dev/null
# expect_connection_refused <description> <compose run arguments...>: the command must fail, and fail
# at the connection, not on a configuration error that would prove nothing about verification.
expect_connection_refused() {
  local description="$1"
  shift
  local output
  if output="$("${compose[@]}" run --rm --no-deps "$@" 2>&1)"; then
    fail "the database connection accepted ${description}."
  fi
  grep -q 'MIGRATION_CONNECTION_FAILED' <<<"$output" ||
    fail "rejecting ${description} failed for a reason other than the connection."
}
expect_connection_refused "a certificate from a CA it was not given" \
  -e EKKLESIA_DATABASE_CA="$(cat "$work/other-ca.crt")" migrate
expect_connection_refused "a certificate from a CA it was not given, as the owner role" \
  -e EKKLESIA_DATABASE_CA="$(cat "$work/other-ca.crt")" migrations
echo "ok   the runtime and owner connections both reject a certificate their CA did not issue"
postgres_address="$(
  docker inspect --format "{{(index .NetworkSettings.Networks \"${project}_data\").IPAddress}}" \
    "$("${compose[@]}" ps -q postgres)"
)"
expect_connection_refused "a certificate for a different host name" \
  -e DATABASE_URL="postgresql://ekklesia_runtime:${db_runtime_password}@${postgres_address}:5432/ekklesia" migrate
echo "ok   the database connection rejects a certificate that does not name the host"
"${compose[@]}" run --rm --no-deps migrate >/dev/null || fail "the control connection failed."
echo "ok   the same connection succeeds with the installation CA and the name postgres"

step "Proving the API's database identity is the restricted runtime role, and what it can reach (ADR 0084)"
touch_api_database
api_roles="$(psql_as_superuser "SELECT string_agg(DISTINCT usename, ',') FROM pg_stat_activity WHERE client_addr = '${api_data_address}'")"
[[ -n "$api_roles" ]] || fail "the API holds no database connection to inspect."
# Core's work is the runtime role's, and each installed module's its own login's (ADR 0153). A module's
# connections end when idle, so its login may be missing here; anything else may not be there.
module_login=""
if [[ "$topology" == split || "$scenario" == upgrade ]]; then
  module_login="$(module_logins rolcanlogin)"
  [[ -n "$module_login" ]] || fail "the installed module has no database login of its own."
fi
[[ "$api_roles" == "ekklesia_runtime" ||
  (-n "$module_login" && "$api_roles" == "${module_login},ekklesia_runtime") ]] ||
  fail "the API connects as something other than the runtime role and the installed module's login (roles: ${api_roles})."
[[ "$(psql_as_superuser "SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname = 'ekklesia_runtime'")" == "f" ]] ||
  fail "the runtime role holds a privileged attribute."
[[ "$(psql_as_superuser "SELECT count(*) FROM pg_class WHERE relowner = 'ekklesia_runtime'::regrole")" == "0" ]] ||
  fail "the runtime role owns objects."
echo "ok   every API connection is the runtime role's or an installed module's own (${api_roles}); the runtime role is no superuser, holds no attribute, and owns nothing"

# What the API's own process can see. Its environment and file system are what any installed module
# can read too (ADR 0084 §3): neither the owner role's nor the superuser's credential may be there.
api_view="$("${compose[@]}" exec -T api node -e '
  const fs = require("node:fs");
  const present = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
  process.stdout.write(JSON.stringify({
    env: process.env,
    files: ["/etc/ekklesia", "/run/ekklesia/tls/postgres.key", "/run/ekklesia/tls/object-storage.key",
      "/run/ekklesia/tls/ca.key", "/var/lib/postgresql"].filter(present),
  }));')" || fail "could not inspect the API container."
for value in "$db_owner_password" "$postgres_password" "$db_sealer_password"; do
  if grep -qF -- "$value" <<<"$api_view"; then
    fail "the API's process can read the owner role's, the sealer role's, or the superuser's password."
  fi
done
grep -q '"EKKLESIA_MIGRATION_DATABASE_URL"\|"EKKLESIA_SEALER_DATABASE_URL"\|"POSTGRES_PASSWORD"' <<<"$api_view" &&
  fail "the API's environment names a privileged database credential."
grep -q '"files":\[\]' <<<"$api_view" ||
  fail "the API container can reach a private key or another service's credential file."
api_inspect="$(docker inspect "$api_container")"
for value in "$db_owner_password" "$postgres_password" "$db_sealer_password"; do
  if grep -qF -- "$value" <<<"$api_inspect"; then
    fail "the API container's configuration carries the owner role's, the sealer role's, or the superuser's password."
  fi
done
echo "ok   the API's environment, mounts, and configuration hold neither the owner's, the sealer's, nor the superuser's credential"

# The migrations service holds the owner credential and nothing else from ekklesia.env.
migrations_view="$("${compose[@]}" run --rm --no-deps migrations node -e '
  const keys = Object.keys(process.env);
  process.stdout.write(["EKKLESIA_MIGRATION_DATABASE_URL", "DATABASE_URL", "EKKLESIA_SEALER_DATABASE_URL",
    "EKKLESIA_MODULE_DATABASE_SECRET",
    "EKKLESIA_IDENTITY_SECRET", "S3_SECRET_KEY", "S3_ACCESS_KEY", "POSTGRES_PASSWORD"].filter((k) => keys.includes(k)).join(","));' 2>/dev/null)" ||
  fail "could not inspect the migrations service."
[[ "$migrations_view" == "EKKLESIA_MIGRATION_DATABASE_URL" ]] ||
  fail "the migrations service holds more than the owner role's credential (${migrations_view})."
echo "ok   the migrations service holds the owner role's credential, and no identity, storage, runtime, module, or sealer secret"

# The audit worker holds the sealer role's credential and nothing else (ADR 0084 P4): not the API's
# runtime credential, not the owner's, not the superuser's, and no identity or storage secret.
audit_view="$("${compose[@]}" exec -T audit node -e '
  const keys = Object.keys(process.env);
  process.stdout.write(["EKKLESIA_SEALER_DATABASE_URL", "DATABASE_URL", "EKKLESIA_MIGRATION_DATABASE_URL",
    "EKKLESIA_MODULE_DATABASE_SECRET",
    "EKKLESIA_IDENTITY_SECRET", "S3_SECRET_KEY", "S3_ACCESS_KEY", "POSTGRES_PASSWORD"].filter((k) => keys.includes(k)).join(","));' 2>/dev/null)" ||
  fail "could not inspect the audit worker."
[[ "$audit_view" == "EKKLESIA_SEALER_DATABASE_URL" ]] ||
  fail "the audit worker holds more than the sealer role's credential (${audit_view})."
audit_env_dump="$("${compose[@]}" exec -T audit node -e 'process.stdout.write(JSON.stringify(process.env))')" ||
  fail "could not inspect the audit worker's environment."
for value in "$db_runtime_password" "$db_owner_password" "$postgres_password" "$module_database_secret" "$s3_secret_key" \
  "$identity_secret"; do
  if grep -qF -- "$value" <<<"$audit_env_dump"; then
    fail "the audit worker's environment carries another service's secret."
  fi
done
audit_data_address="$(
  docker inspect --format "{{(index .NetworkSettings.Networks \"${project}_data\").IPAddress}}" \
    "$("${compose[@]}" ps -q audit)"
)"
audit_roles="$(psql_as_superuser "SELECT string_agg(DISTINCT usename, ',') FROM pg_stat_activity WHERE client_addr = '${audit_data_address}'")"
[[ "$audit_roles" == "ekklesia_sealer" ]] ||
  fail "the audit worker connects as something other than the sealer role alone (${audit_roles})."
[[ "$(psql_as_superuser "SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) FROM pg_roles r WHERE rolname = 'ekklesia_sealer'")" == "f" ]] ||
  fail "the sealer role holds a privileged attribute or a membership."
[[ "$(psql_as_superuser "SELECT count(*) FROM pg_class WHERE relowner = 'ekklesia_sealer'::regrole")" == "0" ]] ||
  fail "the sealer role owns objects."
echo "ok   the audit worker holds the sealer role's credential alone, and every one of its connections is ekklesia_sealer, which owns nothing"

# as_runtime <statement>: runs one statement with the deployed runtime credential, over TLS, in a
# transaction that never commits, and prints its outcome: "ok", the SQLSTATE of the error, or, when
# psql failed without one (a lost connection, say), psql's own message. That message carries no
# secret: the password travels in the environment, and VERBOSITY=sqlstate keeps error text out.
as_runtime() {
  local output state
  output="$("${compose[@]}" exec -T -e PGPASSWORD="$db_runtime_password" postgres psql \
    "host=postgres user=ekklesia_runtime dbname=ekklesia sslmode=require" \
    -X -At -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -c 'BEGIN' -c "$1" -c 'ROLLBACK' 2>&1)" && {
    echo ok
    return
  }
  state="$(grep -oE 'ERROR: +[0-9A-Z]{5}' <<<"$output" | grep -oE '[0-9A-Z]{5}$' | tail -n 1)"
  if [[ -n "$state" ]]; then
    echo "$state"
  else
    echo "no SQLSTATE: $(tr '\n' ' ' <<<"$output" | cut -c 1-300)"
  fi
}
refused=(
  "SET ROLE ekklesia_owner"
  "SET ROLE ekklesia"
  "SET SESSION AUTHORIZATION ekklesia"
  "CREATE TABLE public.smoke_probe (id int)"
  "CREATE SCHEMA smoke_probe"
  "CREATE TEMPORARY TABLE ekklesia_core_grant (id int)"
  "CREATE OR REPLACE FUNCTION ekklesia_core_security_audit_refuse() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'"
  "ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER ekklesia_core_security_audit_refuse_change"
  "DROP TRIGGER ekklesia_core_session_audit_capture ON ekklesia_core_session"
  "UPDATE ekklesia_core_security_audit SET actor_id = 'forged'"
  "DELETE FROM ekklesia_core_security_audit"
  "TRUNCATE ekklesia_core_security_audit"
  "UPDATE ekklesia_core_security_audit_link SET sealed_at = now()"
  "DELETE FROM ekklesia_core_security_audit_link"
  "UPDATE ekklesia_core_security_audit_function SET definition_sha256 = repeat('0', 64)"
  "ALTER TABLE ekklesia_core_user OWNER TO ekklesia_runtime"
  "GRANT ekklesia_owner TO ekklesia_runtime"
  "INSERT INTO ekklesia_core_security_audit_link (seq, record_id, retention_class, occurred_at, record_hash, prev_link_hash, link_hash, sealed_at) SELECT 999999, id, retention_class, occurred_at, '\\x00', '\\x00', '\\x00', now() FROM ekklesia_core_security_audit LIMIT 1"
  "UPDATE ekklesia_core_security_audit_sealer SET done_snapshot = done_snapshot"
  "UPDATE ekklesia_core_security_audit_sealer SET generation = generation + 1"
  "UPDATE ekklesia_core_security_audit_sealer SET latest_snapshot = NULL"
  "SELECT ekklesia_core_security_audit_rebaseline(1)"
  "SELECT ekklesia_core_security_audit_checkpointer_claim()"
  "SELECT ekklesia_core_security_audit_record_checkpoint(1, 1, '\\x00', now(), NULL, NULL)"
  "SELECT pg_read_file('postgresql.conf')"
  "COPY (SELECT 1) TO PROGRAM 'id'"
  "COPY ekklesia_core_user FROM '/etc/passwd'"
)
for statement in "${refused[@]}"; do
  outcome="$(as_runtime "$statement")"
  if [[ "$outcome" != 42501 ]]; then
    # A lost connection is not a privilege result: show whether the server itself failed. Only the
    # server's own state lines, never a DETAIL line (it can quote a running statement), redacted.
    if [[ "$outcome" == "no SQLSTATE"* ]]; then
      postgres_log="$("${compose[@]}" logs --no-color --tail 200 postgres 2>&1 || true)"
      grep -E 'terminated by signal|PANIC|out of memory|database system (is|was)|terminating connection' \
        <<<"$postgres_log" | grep -v 'DETAIL' | tail -n 20 | compose_diagnostics_redact >&2 || true
    fi
    fail "the runtime role was not refused (${outcome:-no outcome}): ${statement}"
  fi
done
[[ "$(as_runtime "SELECT count(*) FROM ekklesia_core_session")" == ok ]] ||
  fail "the runtime role cannot read the session table."
echo "ok   with the deployed runtime credential, all ${#refused[@]} privileged operations are refused (42501)"

# ADR 0084's strict form (P2) with the audit worker separated (P4), exactly. The runtime role: no
# INSERT, UPDATE, or DELETE on records or links, no UPDATE of any sealer column, no EXECUTE on the
# re-baseline or the worker's claim or checkpoint. The sealer role: link INSERT, the five progress
# columns but never the restore marker, the three functions and the append, and no identity table.
# Checked as privileges, without writing a record or a link.
separation="$(psql_as_superuser "SELECT concat_ws('|',
  has_table_privilege('ekklesia_runtime', 'ekklesia_core_security_audit', 'INSERT'),
  has_table_privilege('ekklesia_runtime', 'ekklesia_core_security_audit', 'UPDATE'),
  has_table_privilege('ekklesia_runtime', 'ekklesia_core_security_audit', 'DELETE'),
  has_table_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_link', 'INSERT'),
  has_table_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_link', 'UPDATE'),
  has_any_column_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_sealer', 'UPDATE'),
  has_column_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_sealer', 'restore_detected_at', 'UPDATE'),
  has_table_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_function', 'UPDATE'),
  has_function_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_rebaseline(bigint)', 'EXECUTE'),
  has_function_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_checkpointer_claim()', 'EXECUTE'),
  has_function_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea)', 'EXECUTE'),
  has_function_privilege('ekklesia_runtime', 'ekklesia_core_security_audit_append(jsonb)', 'EXECUTE'),
  has_table_privilege('ekklesia_sealer', 'ekklesia_core_security_audit_link', 'INSERT'),
  has_column_privilege('ekklesia_sealer', 'ekklesia_core_security_audit_sealer', 'done_snapshot', 'UPDATE'),
  has_column_privilege('ekklesia_sealer', 'ekklesia_core_security_audit_sealer', 'restore_detected_at', 'UPDATE'),
  has_table_privilege('ekklesia_sealer', 'ekklesia_core_security_audit', 'INSERT'),
  has_function_privilege('ekklesia_sealer', 'ekklesia_core_security_audit_rebaseline(bigint)', 'EXECUTE'),
  has_function_privilege('ekklesia_sealer', 'ekklesia_core_security_audit_append(jsonb)', 'EXECUTE'),
  has_table_privilege('ekklesia_sealer', 'ekklesia_core_user', 'SELECT'),
  (SELECT prosecdef FROM pg_proc WHERE oid = 'ekklesia_core_security_audit_append(jsonb)'::regprocedure),
  (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ekklesia_core_%'
     AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0))))")"
[[ "$separation" == "f|f|f|f|f|f|f|f|f|f|f|t|t|t|f|f|t|t|f|t|0" ]] ||
  fail "the audit privileges are not exactly ADR 0084's strict form with the audit worker separated (${separation})."
echo "ok   the audit grants are ADR 0084's P4: the runtime role appends through the definer alone and can write no link, no sealer progress, and call no sealer function; the sealer role holds exactly the worker's grants and no identity table; no PUBLIC EXECUTE on Core functions"

# The API refuses to start with the owner role's credential in its environment, and names only the
# variable. `timeout` bounds the check should it ever start listening instead.
if refusal="$(timeout 120 "${compose[@]}" run --rm --no-deps -e EKKLESIA_MIGRATION_DATABASE_URL="$owner_url" \
  migrate node apps/api/dist/server.js 2>&1)"; then
  fail "the API started with the owner role's credential in its environment."
fi
grep -q 'EKKLESIA_MIGRATION_DATABASE_URL is set in the API' <<<"$refusal" ||
  fail "the API did not refuse the owner role's credential for that reason."
if grep -qF -- "$db_owner_password" <<<"$refusal"; then
  fail "the API's refusal printed the owner role's password."
fi
echo "ok   the API refuses to start with the owner role's credential, and does not print it"

step "Checking the audit worker's signed checkpoints, and that the API cannot reach the key (#197)"
# Once the worker's sealer has caught up, a restart makes it checkpoint the head at once.
for _ in $(seq 1 30); do
  pending="$("${compose[@]}" exec -T postgres psql -U ekklesia -d ekklesia -Atc     "select count(*) from ekklesia_core_security_audit a where not exists (select 1 from ekklesia_core_security_audit_link l where l.record_id = a.id)")"
  [[ "$pending" == 0 ]] && break
  sleep 2
done
"${compose[@]}" restart audit >/dev/null || fail "the audit worker could not be restarted."
checkpoint_output=""
for _ in $(seq 1 45); do
  if checkpoint_output="$("${compose[@]}" run --rm --no-deps migrate node core/dist/cli/audit-checkpoint.js --print 2>&1)"; then
    break
  fi
  sleep 2
done
grep -Eq "^ekklesia-audit-anchor-v1 [0-9a-f-]{36} [1-9][0-9]* [0-9a-f]{64} \S+ ${audit_key_id} \S+$" \
  <<<"$checkpoint_output" || fail "the audit worker made no checkpoint signed by the created key."
grep -q "^ekklesia-audit-key-v1 ${audit_key_id} " <<<"$checkpoint_output" ||
  fail "the printed reference does not carry the key from this server's public key file."
audit_container="$("${compose[@]}" ps -q audit)"
[[ -n "$audit_container" ]] || fail "the audit worker is not running."
audit_logs="$("${compose[@]}" logs --no-color audit 2>&1)"
grep -q "Audit signing key loaded: fingerprint ${audit_key_id}" <<<"$audit_logs" ||
  fail "the audit worker did not load the key."
if grep -Eq 'PRIVATE KEY|BEGIN ' <<<"$audit_logs"; then
  fail "the audit worker logged key material."
fi
# The API holds neither directory, and cannot open the key by any path.
api_mounts="$(docker inspect --format '{{range .Mounts}}{{.Destination}} {{end}}' "$api_container")"
if grep -Eq 'audit' <<<"$api_mounts"; then
  fail "the API mounts an audit directory: ${api_mounts}"
fi
"${compose[@]}" exec -T api node -e '
  const fs = require("node:fs");
  for (const path of ["/run/ekklesia/audit-key/signing-key.pem", "/var/lib/ekklesia/audit"]) {
    if (fs.existsSync(path)) { console.error("reachable: " + path); process.exit(1); }
  }' || fail "the API can reach the audit key or directory."
migrate_mounts="$("${compose[@]}" run --rm --no-deps --entrypoint node migrate -e '
  const fs = require("node:fs");
  console.log(fs.existsSync("/run/ekklesia/audit-key") ? "key-visible" : "key-absent");
  try { fs.writeFileSync("/var/lib/ekklesia/audit/probe", "x"); console.log("writable"); }
  catch { console.log("read-only"); }' 2>&1)"
grep -q '^key-absent$' <<<"$migrate_mounts" || fail "migrate can see the audit key's directory."
grep -q '^read-only$' <<<"$migrate_mounts" || fail "migrate can write the audit directory."
echo "ok   checkpoint signed by ${audit_key_id:0:16}…; the API reaches neither the key nor the audit directory; migrate reads the evidence, read-only"

# The worker's readiness (ADR 0084 P4): both jobs running, its container healthy, both claims held by
# the sealer role, and the API's logs saying it does not seal.
for _ in $(seq 1 60); do
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$audit_container")" == healthy ]] && break
  sleep 2
done
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$audit_container")" == healthy ]] ||
  fail "the audit worker's readiness check never passed: $("${compose[@]}" exec -T audit node core/dist/cli/audit-worker-health.js 2>&1 | head -n 3)"
claims="$(psql_as_superuser "SELECT string_agg(l.classid::text || ':' || a.usename, ',' ORDER BY l.classid) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE l.locktype = 'advisory' AND l.granted AND l.objid = 1 AND l.objsubid = 2 AND l.classid IN (1500000012, 1500000013)")"
[[ "$claims" == "1500000012:ekklesia_sealer,1500000013:ekklesia_sealer" ]] ||
  fail "the sealer's and the audit worker's claims are not both held by the sealer role (${claims})."
api_sealing_logs="$("${compose[@]}" logs --no-color api 2>&1)"
grep -q 'Security audit sealing runs in the audit worker, as its own database role' <<<"$api_sealing_logs" ||
  fail "the API did not say it leaves sealing to the audit worker."
echo "ok   the audit worker is healthy and holds both claims as ekklesia_sealer; the API does not seal"

# A database restart ends every session, and the claims' advisory locks with them. The worker takes
# both back on its own within seconds, not at its next minute's pass, so an install, restore or
# upgrade whose Doctor step comes right after a restart finds it running (#154). The same process
# throughout: Docker does not restart it.
if runs_scenario restarts; then
  step "Restarting the database: the audit worker takes both claims back on its own (#154)"
  audit_started="$(docker inspect --format '{{.State.StartedAt}}' "$audit_container")"
  "${compose[@]}" restart postgres >/dev/null || fail "the database could not be restarted."
  for _ in $(seq 1 60); do
    "${compose[@]}" exec -T postgres pg_isready -U ekklesia -d ekklesia >/dev/null 2>&1 && break
    sleep 1
  done
  database_back=$SECONDS
  claims=""
  while ((SECONDS - database_back < 20)); do
    claims="$(psql_as_superuser "SELECT string_agg(l.classid::text || ':' || a.usename, ',' ORDER BY l.classid) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE l.locktype = 'advisory' AND l.granted AND l.objid = 1 AND l.objsubid = 2 AND l.classid IN (1500000012, 1500000013)" 2>/dev/null)" || claims=""
    [[ "$claims" == "1500000012:ekklesia_sealer,1500000013:ekklesia_sealer" ]] && break
    sleep 1
  done
  [[ "$claims" == "1500000012:ekklesia_sealer,1500000013:ekklesia_sealer" ]] ||
    fail "the audit worker did not hold both claims again within 20 s of the database's restart (${claims:-none})."
  [[ "$(docker inspect --format '{{.State.StartedAt}}' "$audit_container")" == "$audit_started" ]] ||
    fail "the audit worker was restarted, instead of taking its claims back itself."
  echo "ok   after a database restart, the audit worker held both claims again within $((SECONDS - database_back)) s, in the same process"
fi

step "Exporting the audit, and verifying the export with the standalone verifier alone"
"${compose[@]}" run --rm --no-deps -T migrate node core/dist/cli/audit-export.js --out - \
  --operator deploy-smoke >"$work/audit-export.jsonl" || fail "the audit export failed."
stage audit-export.jsonl
standalone_status=0
standalone_output="$(docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --env-file /dev/null \
  -v "$daemon_work/audit-export.jsonl:/evidence/export.jsonl:ro" \
  -v "$daemon_work/audit/signing-key.pub:/evidence/signing-key.pub:ro" \
  -v "$daemon_work/audit/checkpoints.json:/evidence/copy-of-checkpoints.json:ro" \
  --entrypoint node "$image" core/dist/cli/audit-verify-export.js /evidence/export.jsonl \
  --public-key /evidence/signing-key.pub --anchors /evidence/copy-of-checkpoints.json 2>&1)" ||
  standalone_status=$?
# 0: verified through the head; 2: verified through the anchor, the tail after it not yet anchored.
((standalone_status == 0 || standalone_status == 2)) ||
  fail "the standalone verifier found a problem: ${standalone_output}"
grep -q 'copy-of-checkpoints.json (checkpoint-file-copy): .* matches the chain, verifies through sequence' \
  <<<"$standalone_output" || fail "the standalone verifier did not match the export to the anchor."
grep -q '^    Verified through sequence ' <<<"$standalone_output" ||
  fail "the standalone verifier verified nothing against the anchor."
echo "ok   the export verified with no network, no database, and no Ekklesia configuration"

step "Running Doctor from the image"
doctor_output="$("${compose[@]}" run --rm --no-deps migrate node core/dist/cli/doctor.js 2>&1)" ||
  fail "Doctor reported the installation not ready."
grep -q 'Result: READY' <<<"$doctor_output" || fail "Doctor did not report READY."
# READY allows warnings. The audit's consistency check and the module inventory must pass outright
# (ADR 0086): no state reported as missing its record, a baseline that matches its sealed record,
# and an inventory the API recorded.
grep -q '✓ No problem found in the audit chain' <<<"$doctor_output" ||
  fail "Doctor's audit.integrity did not pass."
grep -q '✓ Module inventory is current' <<<"$doctor_output" ||
  fail "Doctor's audit.inventory did not pass."
grep -q 'TLS required with certificate and hostname verification (explicit private CA supplied)' \
  <<<"$doctor_output" || fail "Doctor did not report verify-full with the private CA."
grep -q '✓ Object storage reachable' <<<"$doctor_output" ||
  fail "Doctor could not reach object storage over HTTPS."
# ADR 0100's early checks (step 273a): the reference database is UTF-8, and every Account the smoke
# creates is handled exactly.
grep -q '✓ Database encoding UTF-8' <<<"$doctor_output" ||
  fail "Doctor did not find the reference database UTF-8."
grep -q '✓ Account identifiers handled exactly' <<<"$doctor_output" ||
  fail "Doctor did not find every Account identifier handled exactly."
# What waits for review (task 19d) is read as the runtime role: information, whatever waits, and
# never a skip on the reference deployment.
grep -qE '✓ Permission review: (nothing waiting|[0-9]+ waiting \(information only\))' \
  <<<"$doctor_output" || fail "Doctor could not read what waits for permission review."
# Every audit protection in the deployed database is exactly what this release installs (#189):
# no false positive from the deployment's own roles, settings, or migration path.
grep -q '✓ Audit protections in place' <<<"$doctor_output" ||
  fail "Doctor did not find the audit protections exactly as this release installs them."
# Signed, current checkpoints whose file agrees; the reduced assurance of a host-only anchor and of
# the shared role stated, never hidden (ADR 0080 §10).
for line in '✓ Audit checkpoints signed and current' \
  '! Only this server'"'"'s checkpoint file anchors the audit' \
  '✓ The API'"'"'s database role can modify no audit table' '✓ The audit worker holds its claims'; do
  grep -qF -- "$line" <<<"$doctor_output" || fail "Doctor did not report: ${line}"
done
# Doctor runs as `migrate`; it must check the client-address configuration the API runs with, which
# behind the proxy is trusted-proxy mode, not the direct mode an unconfigured process reports.
grep -q 'Trusted-proxy client-address mode' <<<"$doctor_output" ||
  fail "Doctor did not check the API's trusted-proxy client-address configuration."
# The database roles (ADR 0084): separated, exactly the manifest, no owner-rights object, and the
# audit worker's separation (P4) named.
for line in '✓ Owner, runtime, sealer, and backup roles separated' '✓ Database privileges match the manifest' \
  '✓ No owner-rights objects found' 'Strict form (ADR 0084 §5, P2)' \
  'Audit worker separated (ADR 0084 §6, P4): only ekklesia_sealer'; do
  grep -qF -- "$line" <<<"$doctor_output" || fail "Doctor did not report: ${line}"
done
# Each installed module's own login (ADR 0153): there, able to sign in, and holding exactly its grants.
if [[ -n "$module_login" ]]; then
  modules_line='✓ Each module has a database login of its own'
else
  modules_line='✓ No module needs a database login'
fi
grep -qF -- "$modules_line" <<<"$doctor_output" || fail "Doctor did not report: ${modules_line}"
for value in "$postgres_password" "$db_runtime_password" "$db_owner_password" "$db_sealer_password" "$module_database_secret" \
  "$s3_secret_key" "$identity_secret"; do
  if grep -qF -- "$value" <<<"$doctor_output"; then
    fail "Doctor output contains a secret."
  fi
done
echo "ok   Doctor: READY, verify-full with the private CA, storage reachable, audit protections in place, the API's client-address mode, roles separated, privileges exact, the audit worker separated and holding its claims, no secret printed"

# Dashboard mail (ADR 0107, D8): the uninitialized directory is named, never reported as ready; once
# prepared as the installer prepares it, Doctor reports mail simply not configured.
grep -qF '! Dashboard mail not set up' <<<"$doctor_output" ||
  fail "Doctor did not name Dashboard mail's uninitialized directory."
if grep -qF 'Outbound email reachable' <<<"$doctor_output"; then
  fail "Doctor reported outbound email ready with an uninitialized directory."
fi
docker run --rm --network none --entrypoint sh -v "$daemon_work:/w" "$postgres_image" -ec \
  'chown 1000:1000 /w/mail && chmod 700 /w/mail' || fail "Dashboard mail's directory could not be prepared."
mail_doctor_output="$("${compose[@]}" run --rm --no-deps migrate node core/dist/cli/doctor.js 2>&1)" ||
  fail "Doctor reported the installation not ready once Dashboard mail's directory was prepared."
grep -qF '○ Outbound email not configured' <<<"$mail_doctor_output" ||
  fail "Doctor did not report outbound email as not configured once the directory was prepared."
echo "ok   Doctor names Dashboard mail's uninitialized directory, then reports mail not configured once it is prepared"

# Recovery mode is never ordinary readiness: the converted installation, connected as the superuser
# by hand, fails Doctor (ADR 0084 §7). Nothing is changed; the override lives only in this run.
if recovery_output="$("${compose[@]}" run --rm --no-deps \
  -e DATABASE_URL="postgresql://ekklesia:${postgres_password}@postgres:5432/ekklesia" \
  migrate node core/dist/cli/doctor.js 2>&1)"; then
  fail "Doctor reported a converted installation running as the superuser as ready."
fi
grep -q '✗ Converted installation running as a superuser' <<<"$recovery_output" ||
  fail "Doctor did not name recovery mode."
if grep -qF -- "$postgres_password" <<<"$recovery_output"; then
  fail "Doctor's recovery-mode report printed the superuser's password."
fi
echo "ok   Doctor fails a converted installation that connects as the superuser (recovery mode)"

step "Verifying the security audit as the runtime role, once the audit worker's sealer has caught up"
audit_output=""
for _ in $(seq 1 30); do
  audit_output="$("${compose[@]}" run --rm --no-deps migrate node core/dist/cli/audit-verify.js 2>&1)" ||
    fail "audit verification reported a problem."
  if grep -q '^  Unsealed: none\.$' <<<"$audit_output"; then
    break
  fi
  sleep 2
done
grep -q '^  Unsealed: none\.$' <<<"$audit_output" || fail "the audit worker's sealer did not seal every record."
grep -Eq '^  Chain: [1-9][0-9]* links recomputed' <<<"$audit_output" ||
  fail "the audit chain holds no sealed record."
grep -q '^  Result: no problem found in the chain, its checkpoints, or the anchors given\.$' \
  <<<"$audit_output" || fail "audit verification found a problem."
grep -q "this server's checkpoints.json (host-checkpoint-file): .* matches the chain" \
  <<<"$audit_output" || fail "audit verification did not check this server's checkpoint file."
# No pipe into head: under pipefail, head exiting first would kill echo with SIGPIPE (exit 141).
audit_chain_line="${audit_output##*Chain: }"
echo "ok   ${audit_chain_line%%$'\n'*}"

api_logs="$("${compose[@]}" logs --no-color api 2>&1)"
if grep -q 'security audit sealing stopped' <<<"$api_logs"; then
  fail "the API's audit sealer stopped."
fi
for value in "$postgres_password" "$db_runtime_password" "$db_owner_password" "$module_database_secret" "$s3_secret_key" "$identity_secret" \
  "$owner_password"; do
  if grep -qF -- "$value" <<<"$api_logs"; then
    fail "the API's logs contain a secret."
  fi
done
restarts="$(docker inspect --format '{{.RestartCount}}' "$api_container")"
((restarts == 0)) || fail "the API restarted ${restarts} time(s)."
echo "ok   the API logged no secret and never restarted"

echo "Reference deployment smoke test passed."
