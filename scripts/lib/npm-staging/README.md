# npm staging test registry (test-only)

A stand-in for the npm registry that the GitHub-native release tooling publishes to
([ADR 0108](../../../docs/architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)
§5 and §15). It replaces the Gitea registry those tests used. Nothing here is used by an installation
or by a real release, and nothing here contacts the real npm registry.

| File | What it is |
| --- | --- |
| `shim.ts` | `NpmStagingShim`: staged publishing, trusted publishing and the write rules, in front of Verdaccio |
| `registry.compose.yaml` | A disposable, offline Verdaccio 6.11.4, pinned by digest, with its configuration inline |

`pnpm test:npm-staging` (`scripts/test-npm-staging.sh`) starts Verdaccio, registers its one
publishing account, fetches npm 11.21.3 and checks it against its published integrity, and runs
`tests/npm-staging.integration.ts`: the real npm CLI against the shim. `tests/npm-staging.test.ts`
pins each rule against a small in-memory registry instead, as part of `pnpm verify`.

## Using it

```ts
const shim = new NpmStagingShim({
  upstream: verdaccioOrigin,
  upstreamToken, // the Verdaccio account's token: only the shim holds it
  oidc: { issuer, jwksUrl }, // the fake GitHub's Actions OIDC provider
});
const registry = await shim.start(); // npm's --registry
const maintainer = shim.addMaintainer("maintainer"); // { token, otp }
const bootstrap = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
shim.setTrustedPublisher("@ekklesia/contracts", {
  repository: "example-org/example",
  workflow: "release.yml",
  environment: "release",
});
```

## What it models

- **Staged publishing.** `npm stage publish` sends the same document as `npm publish` to
  `POST /-/stage/package/<name>` and gets a stage ID. Nothing is published: a package that did not
  exist gets npm's placeholder version, `0.0.0-stage`, tagged `latest`. A version already published,
  or already pending, is refused. The tarball must match its `sha512` integrity.
- **Approval.** Only a maintainer signed in to npm may list, view, download, approve or reject a
  staged version (`npm stage list|view|download|approve|reject`). Approving and rejecting need the
  maintainer's one-time password: without it, a `401` with `www-authenticate: OTP`, as npm asks for
  it. Approval publishes the version with the tag it was staged with. A test can make one approval
  fail, as one item of a batch can, and the version stays pending.
- **The bootstrap token.** A granular "Read and write (stage only)" token for one scope, with an
  expiry. It may stage, move dist-tags and deprecate, and may not publish directly. With a package's
  "Require two-factor authentication and disallow tokens" on, it may do nothing to that package.
- **Trusted publishing.** `npm` in GitHub Actions requests an ID token for the audience
  `npm:<registry host>` and exchanges it at `/-/npm/v1/oidc/token/exchange/package/<name>`. The shim
  verifies the token's signature against the provider's published keys, its issuer and audience, and
  its repository, workflow file and environment against the package's trusted publisher, and returns
  a 15-minute token for that one package. That token may stage and, unless disallowed, move
  dist-tags. It may not publish directly unless the publisher allows it, and may never deprecate.
- **Provenance.** A Sigstore bundle sent with a staged version must name the tarball's sha512 in its
  statement. Once the version is published, the bundle is served at
  `/-/npm/v1/attestations/<name>@<version>` and the version's `dist.attestations` points to it.
- **Reads** pass through with no credential. Tarball URLs name the shim, never the registry behind it.
- **Deprecation** changes only the `deprecated` messages of the registry's own document, whatever
  else the caller sends back.
- **Refusals.** Unpublishing (including a write that drops a version), and every write npm's release
  path never makes, are refused before they reach Verdaccio.
- **An event log** of every request, the caller and the status.

## What it does not model

- Sigstore. The shim checks that a bundle names the tarball, not that its signature is valid: the
  release tooling's verifier does that (ADR 0108 §6). The real npm CLI checks provenance against the
  real Sigstore, so the integration test stages with `--provenance=false`.
- npm's exact error wording. Tools under test must decide from status codes and fields.
- Accounts, organizations, teams, package access settings other than "disallow tokens", and the
  two-day expiry of a trusted-publisher configuration that was never used.
- Several trusted publishers for one package, or providers other than GitHub Actions.

## Assumed rather than documented

npm documents the commands, not the registry endpoints. These shapes come from the source of npm
11.21.3 (`lib/commands/stage/`, `lib/utils/oidc.js` and `libnpmpublish`), and the integration test
holds the shim to them with that exact npm:

- `GET /-/stage?page&perPage&package` returns `{ items, total }`; `GET /-/stage/<id>` one item;
  `GET /-/stage/<id>/tarball` the tarball; `POST /-/stage/<id>/approve` and `DELETE /-/stage/<id>`
  approve and reject.
- The placeholder version's number and its `latest` tag.
- The exchanged token's lifetime.
