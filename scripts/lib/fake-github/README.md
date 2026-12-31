# Fake GitHub (test-only)

An in-repository stand-in for the parts of GitHub that the release tooling, the installer and
Signage's release tooling depend on ([ADR 0108](../../../docs/architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)
§15). It replaces the disposable Gitea that those tests used. Nothing here is used by an
installation or by a real release, and nothing here contacts GitHub.

| File | What it is |
| --- | --- |
| `model.ts` | The state and the rules: permissions, rulesets with bypass actors, immutable releases |
| `rest.ts` | The REST API, the upload host and release downloads |
| `git.ts` | Bare repositories and Git's own smart HTTP server (`git http-backend`) |
| `pre-receive.ts` | The hook that puts every Git push through the same rules as the REST API |
| `oidc.ts` | The Actions OIDC provider: RS256 ID tokens and their published keys |
| `server.ts` | `FakeGitHub`: the hosts, the control methods, faults, rate limits and the event log |
| `cli.ts` | Runs the fake as its own process, for a harness that is not in-process |

## Using it

```ts
const github = new FakeGitHub();
const origins = await github.start(); // { api, uploads, web, objects, actions }
const { token } = github.addUser("maintainer");
const repository = github.createRepository({ owner: "example-org", name: "example", immutableReleases: true });
github.setCollaborator(repository.fullName, "maintainer", "admin");
// ... push with Git to repository.cloneUrl, call the API at origins.api ...
await github.stop();
```

Out of process, `node scripts/lib/fake-github/cli.ts` prints `{"origins": ..., "controlToken": ...}`
and serves until it is stopped. The same control methods are called with `POST
<api>/_fake/control/<method>`, a JSON array of arguments, and `authorization: Bearer
<controlToken>`. `--tls-key` and `--tls-cert` serve HTTPS instead of HTTP.

## What it models

- **Five hosts**, each on its own loopback listener: the API, the upload host, the web host (release
  downloads, the front page, `releases/latest`, and Git over HTTP), the object host that a download redirects to, and the Actions OIDC
  provider.
- **Who may do what.** Anonymous callers, users (collaborators by role, and organization owners),
  GitHub App installation tokens, and workflow job tokens (`GITHUB_TOKEN`). The refusals have
  GitHub's statuses: 401 without credentials, 404 for a user without access, 403 for an integration
  without the permission.
- **Rulesets**, which add up as on GitHub. A ref covered by several is refused when any of them
  forbids the change and the actor cannot bypass that one, whatever the others allow. Bypass actors
  can be organization owners, repository roles, or apps (the GitHub Actions app, id 15368, for job
  tokens). Only administrators see a ruleset's bypass list. Each change to a ruleset, its bypass
  list included, moves its `updated_at` on. A ruleset's times are written in the reader's time zone,
  as GitHub writes them: the request's `Time-Zone` header, else the user's own zone (`addUser`'s
  `timeZone`), else UTC, which is how an installation token reads them. So the same moment reads
  differently for an administrator and for the release App. The rules are enforced alike for REST ref changes, for
  tags a release creates when it is published, and for Git pushes, which are refused with GitHub's
  `GH013` wording.
- **Releases.** Drafts are invisible to readers and to tag lookups. Publishing creates the tag from
  `target_commitish` as the caller, through the rulesets. A writer may publish a release for a tag
  that already exists. With the repository's immutable-releases setting on, a published release
  becomes immutable: its assets, its tag and its draft state are locked, while its notes, title and
  pre-release flag stay editable. Deleting an immutable release reserves its tag name for good.
  An edit that leaves a draft a draft without naming its `tag_name` unbinds the tag, as GitHub
  does: the draft becomes `untagged-<hash>` and a lookup by tag no longer finds it. Assets carry a
  `sha256:` digest.
- **Downloads.** A release download, and an asset read with `accept: application/octet-stream`,
  redirect once to a short-lived URL on the object host. The object host refuses a request that
  carries credentials, as GitHub's storage does.
- **CI evidence.** Check runs with their app and check suite, workflow runs by check suite, and the
  pull requests associated with a commit.
- **Attestations.** Bundles stored through the attestations API, found by subject digest. The fake
  stores them and does not verify signatures: that is the verifier's job. A GitHub App installation
  token, whose grant names Contents only, is refused on a read, as a token without Attestations: read
  is; a public repository's store is read without a token.
- **OIDC.** A job's ID token, requested with its request token and an audience, signed with a key
  made for the process and published at `/.well-known/jwks`. The claims follow GitHub's, and a test
  can override any of them.
- **Faults**, each for a given host, method and path, and for a number of requests: an injected
  status, a connection dropped before the request is handled or after it was (the write happened),
  a stale answer (the last answer to the same read), and a redirect elsewhere. Git over HTTP takes
  only the redirect, so a client's refusal to follow one can be proved.
- **Rate limits.** Anonymous API calls are limited (60 by default) and answered with GitHub's
  `x-ratelimit-*` headers, then a 403.
- **An event log** of every request, its actor and status, and every ref a push tried to change,
  with any refusal.

## What it does not model

- GitHub's exact error wording. Tools under test must decide from status codes and fields, never
  from message text.
- Anything not listed above: other endpoints, GraphQL, webhooks, Actions runs themselves,
  environments and their protection, branch protection rules (rulesets only), and editing an asset.
- Which release is `latest` when none was marked: publishing a non-prerelease marks it unless
  `make_latest` is `false`, and deleting the latest leaves none.
- Several drafts may name the same tag. Only one published release may.
- What GitHub does with an edit that publishes a draft without naming its tag: here it keeps the
  tag. The release tool names the tag in every edit, so it relies on neither.
- Sigstore. The fake neither signs nor verifies attestations. The installer's tests bring their own
  test Sigstore instance (ADR 0108 §18).
