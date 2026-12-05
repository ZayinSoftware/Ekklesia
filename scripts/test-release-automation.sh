#!/usr/bin/env bash
# The release automation proof (ADR 0070), against a disposable Gitea of the same version as the real
# one, never the real one: a repository whose `main` is protected the way the real one is, a package
# registry, a maintainer, a publisher, and an outsider. It runs the release phases (scripts/release.ts)
# for real, in order, against it, and proves that
#
#   - nothing is pushed to main, and a dry run changes nothing;
#   - a release makes the tag, the release commit, the draft-then-published release with every
#     artifact, and the nine packages, all describing one commit;
#   - failures before anything irreversible leave nothing behind, and every failure, interruption,
#     partial publication, and duplicate or concurrent attempt is finished by running again, without
#     skipping a version or replacing a byte.
#
#   bash scripts/test-release-automation.sh
#
# It builds the release train from a worktree of HEAD, so what it proves is the committed tree. It
# works on any commit, including a release commit: the seeded main always states 0.2.0-development. It
# needs Docker, and a pnpm store populated by `pnpm install` (it installs offline, like the
# publication proof).
set -Eeuo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

# shellcheck source=scripts/lib/compose-job-network.sh
source "$repository_root/scripts/lib/compose-job-network.sh"
# shellcheck source=scripts/lib/compose-diagnostics.sh
source "$repository_root/scripts/lib/compose-diagnostics.sh"
# shellcheck source=scripts/lib/ci-project.sh
source "$repository_root/scripts/lib/ci-project.sh"

fail() {
  echo "release automation proof failed: $*" >&2
  exit 1
}

command -v docker >/dev/null || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"
compose_job_network_initialize || fail "the current Docker job container could not be identified"
[[ -z "$(git status --porcelain)" ]] || fail "the tree has uncommitted changes: this proves the committed tree"

project="$(ci_project_name release-automation)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-release-automation-XXXXXX")"

if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
  export GITEA_PORT="0" GITEA_ROOT_URL="http://gitea:3000/"
else
  GITEA_PORT="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')"
  export GITEA_PORT GITEA_ROOT_URL="http://127.0.0.1:$GITEA_PORT/"
fi
compose=(docker compose --project-name "$project" --file scripts/lib/package-registry.compose.yaml)

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  compose_job_network_disconnect || exit_status=1
  "${compose[@]}" down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || exit_status=1
  rm -rf "$work"
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

COMPOSE_DIAGNOSTICS_SECRETS=()

echo "==> Starting a disposable Gitea 1.27.2"
"${compose[@]}" config --quiet || fail "the disposable Gitea's configuration is invalid"
if ! up_output="$("${compose[@]}" up --detach --wait --wait-timeout 180 gitea 2>&1)"; then
  compose_report_not_ready "$up_output" "${compose[@]}"
  fail "the disposable Gitea did not become ready"
fi
if [[ "$COMPOSE_JOB_NETWORK_RUNNING_IN_CONTAINER" == "true" ]]; then
  compose_job_network_connect gitea "${compose[@]}" || fail "the job could not join the Gitea network"
fi
origin="${GITEA_ROOT_URL%/}"

admin_password="admin-$RANDOM$RANDOM$RANDOM-$RANDOM"
"${compose[@]}" exec -T -u git gitea gitea admin user create --admin --username ekklesia-admin \
  --password "$admin_password" --email admin@example.invalid --must-change-password=false >/dev/null

api() {
  local method="$1" path="$2" body="${3:-}" auth="${4:-ekklesia-admin:$admin_password}"
  curl -fsS -X "$method" -u "$auth" -H "Content-Type: application/json" \
    ${body:+--data "$body"} "$origin/api/v1$path"
}
json() { node -e 'const v = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(String(process.argv[1].split(".").reduce((o, k) => o[k], v)))' "$1"; }

echo "==> Creating the organization, the repository, a maintainer, a publisher, and an outsider"
for user in releaser publisher outsider; do
  password="$user-$RANDOM$RANDOM$RANDOM-$RANDOM"
  eval "${user}_password=\$password"
  api POST /admin/users "{\"username\":\"$user\",\"password\":\"$password\",\"email\":\"$user@example.invalid\",\"must_change_password\":false}" >/dev/null
done
api POST /orgs '{"username":"Zayin","visibility":"public"}' >/dev/null
team="$(api POST /orgs/Zayin/teams '{"name":"package-publishers","includes_all_repositories":false,"can_create_org_repo":false,"units":["repo.packages"],"units_map":{"repo.packages":"write"}}' | json id)"
api PUT "/teams/$team/members/publisher" >/dev/null
api POST /orgs/Zayin/repos '{"name":"Ekklesia","default_branch":"main","private":false}' >/dev/null
# The releaser has write access to the repository, like the Actions job token; the outsider has none.
api PUT /repos/Zayin/Ekklesia/collaborators/releaser '{"permission":"write"}' >/dev/null

token_for() {
  local user="$1" password="$2" scopes="$3"
  api POST "/users/$user/tokens" "{\"name\":\"t-$RANDOM\",\"scopes\":$scopes}" "$user:$password" | json sha1
}
release_token="$(token_for releaser "$releaser_password" '["write:repository"]')"
readonly_token="$(token_for releaser "$releaser_password" '["read:repository"]')"
publish_token="$(token_for publisher "$publisher_password" '["write:package"]')"
outsider_token="$(token_for outsider "$outsider_password" '["write:repository","write:package"]')"

echo "==> Seeding the repository with this tree, a history shaped like the real one, and tags v0.2.6 and v0.2.7"
seed="$work/seed"
mkdir -p "$seed"
git archive HEAD | tar -x -C "$seed"
# The proof is written against a fixed base: main developing the 0.2 line (`0.2.0-development`,
# ADR 0082) with release tags v0.2.6 and v0.2.7, so the next release is 0.2.8. The commit it runs on
# may be a release commit, whose files state a release version, so the seed is set to that base first.
base_version="0.2.0-development"
current_version="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$seed/package.json")"
if [[ "$current_version" != "$base_version" ]]; then
  (cd "$seed" && node "$repository_root/scripts/release-version.ts" 0.2 >/dev/null)
fi
(
  cd "$seed"
  git init --quiet --initial-branch=main
  git config user.name "Seed" && git config user.email "seed@example.invalid"
  git add --all && git commit --quiet -m "Initial import"
  merge() { echo "$1" >"seed-note-$2.txt" && git add "seed-note-$2.txt" && git commit --quiet -m "Merge pull request '$1' (#$2) from feature/$2 into main"; }
  merge "Prepare 0.2.6" 1 && git tag v0.2.6
  merge "Smarter module navigation" 2 && git tag v0.2.7
  merge "Release automation" 3
  git push --quiet "http://ekklesia-admin:$admin_password@${origin#http://}/Zayin/Ekklesia.git" main --tags
)
main_sha="$(git -C "$seed" rev-parse HEAD)"

echo "==> Protecting main the way the real one is: no direct pushes, required checks, and one approval"
contexts='["CI / verify (pull_request)","CI / infrastructure-smoke (pull_request)","CI / migration-smoke (pull_request)","CI / image-build (pull_request)","CI / deploy-smoke (same-origin) (pull_request)","CI / deploy-smoke-split (restarts) (pull_request)","CI / deploy-smoke-split (lifecycle) (pull_request)","CI / release-automation (pull_request)","CI / package-release (pull_request)","CI / package-publication (pull_request)","CI / installer (pull_request)","CI / storage-encryption (pull_request)"]'
api POST /repos/Zayin/Ekklesia/branch_protections \
  "{\"rule_name\":\"main\",\"branch_name\":\"main\",\"enable_push\":false,\"enable_status_check\":true,\"status_check_contexts\":$contexts,\"required_approvals\":1,\"apply_to_admins\":true}" >/dev/null
for context in "CI / verify" "CI / infrastructure-smoke" "CI / migration-smoke" "CI / image-build" "CI / deploy-smoke (same-origin)" "CI / deploy-smoke-split (restarts)" "CI / deploy-smoke-split (lifecycle)" "CI / release-automation" "CI / package-release" "CI / package-publication" "CI / installer" "CI / storage-encryption"; do
  api POST "/repos/Zayin/Ekklesia/statuses/$main_sha" "{\"state\":\"success\",\"context\":\"$context (push)\"}" >/dev/null
done

store="$(dirname "$(pnpm store path)")"

echo "==> Running the release phases against it"
EKKLESIA_TEST_ORIGIN="$origin" \
EKKLESIA_TEST_ADMIN="ekklesia-admin:$admin_password" \
EKKLESIA_TEST_MAIN="$main_sha" \
EKKLESIA_TEST_RELEASE_TOKEN="$release_token" \
EKKLESIA_TEST_READONLY_TOKEN="$readonly_token" \
EKKLESIA_TEST_PUBLISH_TOKEN="$publish_token" \
EKKLESIA_TEST_OUTSIDER_TOKEN="$outsider_token" \
EKKLESIA_TEST_PNPM_STORE="$store" \
EKKLESIA_TEST_WORK="$work" \
  pnpm exec vitest run --config vitest.release.integration.config.ts

echo "Release automation proof passed."
