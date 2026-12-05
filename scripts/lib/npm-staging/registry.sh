# shellcheck shell=bash
# The disposable npm staging registry a test starts (ADR 0108 §15): the pinned npm CLI, checked
# against the integrity npm's registry publishes, and an offline Verdaccio with its one publishing
# account. Never the real registry: Verdaccio starts empty, has no uplink, and the caller removes it
# with its volumes. Source it after compose-job-network.sh, compose-diagnostics.sh and ci-project.sh,
# from the repository root, with `fail` defined.
#
#   project="$(ci_project_name <kind>)"
#   npm_staging_compose=(docker compose --project-name "$project" --file "$NPM_STAGING_COMPOSE_FILE")
#   npm_staging_prepare                       picks the port, sets npm_staging_origin
#   npm_staging_fetch_npm <work directory>    sets npm_staging_npm_cli
#   npm_staging_start                         starts Verdaccio, sets npm_staging_token
#   npm_staging_stop                          removes Verdaccio and its volumes

# The npm the release workflow will run.
NPM_STAGING_NPM_VERSION="11.21.3"
NPM_STAGING_NPM_INTEGRITY="sha512-5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg=="
NPM_STAGING_COMPOSE_FILE="scripts/lib/npm-staging/registry.compose.yaml"

npm_staging_fetch_npm() {
  local work="$1" tarball actual
  tarball="$work/npm-$NPM_STAGING_NPM_VERSION.tgz"
  curl -fsS --retry 3 -o "$tarball" \
    "https://registry.npmjs.org/npm/-/npm-$NPM_STAGING_NPM_VERSION.tgz" ||
    fail "npm $NPM_STAGING_NPM_VERSION could not be downloaded"
  actual="$(node -e 'const fs = require("fs"), crypto = require("crypto"); process.stdout.write("sha512-" + crypto.createHash("sha512").update(fs.readFileSync(process.argv[1])).digest("base64"))' "$tarball")"
  [[ "$actual" == "$NPM_STAGING_NPM_INTEGRITY" ]] ||
    fail "npm $NPM_STAGING_NPM_VERSION does not match its published integrity"
  mkdir "$work/npm"
  tar -xzf "$tarball" -C "$work/npm" --no-same-owner
  npm_staging_npm_cli="$work/npm/package/bin/npm-cli.js"
  [[ -f "$npm_staging_npm_cli" ]] || fail "the npm tarball has no CLI"
}

npm_staging_prepare() {
  if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
    export VERDACCIO_PORT="0"
    npm_staging_origin="http://verdaccio:4873"
  else
    VERDACCIO_PORT="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')"
    export VERDACCIO_PORT
    npm_staging_origin="http://127.0.0.1:$VERDACCIO_PORT"
  fi
}

npm_staging_start() {
  local up_output password
  "${npm_staging_compose[@]}" config --quiet || fail "the disposable registry's configuration is invalid"
  if ! up_output="$("${npm_staging_compose[@]}" up --detach --wait --wait-timeout 180 verdaccio 2>&1)"; then
    compose_report_not_ready "$up_output" "${npm_staging_compose[@]}"
    fail "the disposable Verdaccio did not become ready"
  fi
  if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
    compose_job_network_connect verdaccio "${npm_staging_compose[@]}" ||
      fail "the job could not join the registry's network"
  fi
  password="publisher-$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
  npm_staging_token="$(
    curl -fsS -X PUT -H "Content-Type: application/json" \
      --data "{\"name\":\"publisher\",\"password\":\"$password\"}" \
      "$npm_staging_origin/-/user/org.couchdb.user:publisher" |
      node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).token ?? "")'
  )" || fail "the publishing account could not be registered"
  [[ -n "$npm_staging_token" ]] || fail "the registry returned no token for the publishing account"
  # Masked in any Compose diagnostics.
  COMPOSE_DIAGNOSTICS_SECRETS+=("$password" "$npm_staging_token")
}

npm_staging_stop() {
  local status=0
  compose_job_network_disconnect || status=1
  if ((${#npm_staging_compose[@]} > 0)); then
    "${npm_staging_compose[@]}" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || status=1
  fi
  return "$status"
}

npm_staging_compose=()
