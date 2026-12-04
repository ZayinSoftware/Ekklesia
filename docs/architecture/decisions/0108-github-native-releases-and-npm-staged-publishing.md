# 0108: GitHub-native releases and npm staged trusted publishing

- Status: **Proposed** (2026-12-04). It records the maintainer's review of the release pipeline
  design on 2026-12-04:
  - architecture approved in principle;
  - D1 to D4 and D7 to D9 approved with corrections;
  - D5 and D6 not approved;
  - D13 approved the same day: the first npm release targets Core 0.2.11. Its timing is a separate
    decision, and publication is not authorized;
  - D15 approved the same day: from the first release, installers require an attestation made by the
    release workflow (§17). The maintainer then set what an installer must verify, for Core and for
    first-party modules (§18).

  The decisions marked *(proposed)* below await the maintainer. Publishing stays disabled (ADR 0105
  §3) until the maintainer authorizes enabling it and approves the first release.
- Date: 2026-12-04
- Amends [0070](0070-one-workflow-releases.md):
  - the sequence: the release branch and tag are created before any package, not after;
  - the publish job's credentials;
  - where a draft's notes come from.
- Details [0105](0105-github-is-the-development-home.md) §3: the GitHub-native publishing it
  requires. Publishing stays disabled until the maintainer enables it.
- Supersedes 0105 §5: the disposable Gitea kept for tests.
- Keeps [0071](0071-release-accepts-the-merged-pull-requests-ci.md) (with the identity rule of §3
  below), [0082](0082-versions-come-from-releases-not-main.md),
  [0053](0053-standalone-module-development-packages.md),
  [0054](0054-public-package-reads-before-launch.md) and
  [0055](0055-corresponding-source-artifacts.md).
- Related: #6 (the planner ignores `.github/earlier-releases.txt`), #7 (release attestation
  verification), #153 (first-party module ranges), #204 (installer trust).

## Context

ADR 0105 moved development to GitHub and disabled publishing until GitHub-native publishing exists.
The release tooling (`scripts/release.ts`, `scripts/publish-package-train.ts`, `release.yml`), the
installer's release reads (`deploy/scripts/release-metadata.mjs`, `module-package.mjs`), Signage's
release tooling, and three required CI jobs still speak Gitea's API, or start a disposable Gitea.

What the new hosts offer, and what they require (read 2026-12-04):

- **npm.**
  - No `@ekklesia/*` package exists yet. A trusted publisher (OIDC) can be attached only to a
    package that exists, and one that is unused for two days expires.
  - Staged publishing (`npm stage publish`) puts a version in a queue that a maintainer approves
    with 2FA. Batch approval covers up to 100 versions with one confirmation, but it is not atomic.
  - The tag given at staging is fixed. Short-lived OIDC tokens cannot list, approve or reject
    stages.
  - Staging a package that does not exist yet publishes a public `0.0.0-stage` placeholder.
  - `npm deprecate` has no OIDC path. OIDC dist-tag changes need npm 11.21.0 or later. Node 24.18.0
    bundles npm 11.16.0.
  - npm 11.21.3's own source shows that `stage publish` accepts a tarball, prints the stage ID with
    `--json`, and signs provenance on the client exactly as `publish` does.
- **GitHub.**
  - An immutable release locks its tag and assets when it is published, reserves the tag name even
    after deletion, and is signed with a release attestation. A draft stays mutable.
  - Every asset carries a `sha256:` digest.
  - Release downloads redirect to `objects.githubusercontent.com` or
    `release-assets.githubusercontent.com`.
  - Rulesets apply cumulatively. Core's tag rule restricts creating, updating and deleting every tag
    to administrators, so a workflow cannot create a release tag.

The maintainer's constraints:

- Keep the one-click release with attended npm approval, immutable releases, resumability, isolated
  release commits, and no post-release synchronization pull requests (ADR 0070, ADR 0082).
- Moving hosts does not redefine 0.3.0: its Stage 2 gates stay.
- No real publication, tag, release, merge or deployment without the maintainer's explicit
  authorization.

## Decision

### 1. One workflow, four jobs, one approval (maintainer: D1, D4; design)

`Release Ekklesia` stays one `workflow_dispatch` run, with ADR 0070's plan, commit, gate, seal,
record and finalize phases. It runs as four jobs:

| Job | Permissions | Does |
| --- | --- | --- |
| `prepare` | `contents: read`, `checks: read`; no secret, no `id-token` | Plans, makes the release commit, runs the gate, seals the train and the assets. Writes the nine packages' names, versions, staging and final dist-tags, sha512 and SHA-256 to the job summary, and passes the digests to `publish` as job outputs. |
| `publish` | `release` environment; `contents: read`, `id-token: write`; mints the release App's token (§4) | Revalidates (§2). Creates the release branch, the tag and the complete draft (§4). Stages the nine packages (§5), records each stage ID, and waits for approval up to a limit. |
| `verify` | `contents: read`; no secret, no `id-token` | Reads the nine published versions anonymously, checks their bytes against the seal, and verifies their provenance (§6). Writes the evidence file. |
| `finalize` | `release` environment; `id-token: write`; the App's token | When `verify` passed for all nine: moves `latest` (§7), attaches the evidence, checks every asset, and publishes the release (§10). |

A run that is not approved in time stops and loses nothing; running it again resumes (§9). The
maintainer's npm approval is the single human gate for Core: the `release` environment has no
required reviewer (D4).

### 2. Who may release, and from where (maintainer)

- Only `workflow_dispatch`.
- Every job checks that both `github.actor` and `github.triggering_actor` are listed in
  `.github/release-maintainers.txt`, so a writer who re-runs a maintainer's job is refused.
- The `release` environment admits only the branch `main`, through a selected-branch rule with no
  tags. The workflow also refuses any other ref itself. A dry run never reaches `publish` or
  `finalize`.
- Before its first write, `publish` revalidates:
  - `main`'s tip is still the base, or on a resume, the release branch holds the expected commit;
  - both actors are still listed;
  - the artifact's files match the digests in `prepare`'s job outputs.

  `finalize` repeats the actor and artifact checks.
- No job has `contents: write`. The only write credential is the release App's one-hour token,
  minted from a secret of the `release` environment (§4).
- Changes to the pipeline go only through a reviewed pull request to `main`: `release.yml`,
  `scripts/release*.ts`, the publication and verification tools, the maintainer list, and the
  earlier-releases files. A `CODEOWNERS` entry naming the maintainer for these paths, with
  code-owner review required on `main`, is recommended (a setting the maintainer makes).
- CI keeps `contents: read`, never receives `id-token`, never runs in `release`, and never uses
  `pull_request_target`.

### 3. CI evidence is checked by identity, not by name (maintainer)

`plan` reads `main`'s required checks, with their integration id, from `GET
/repos/{repo}/rules/branches/main`. It accepts a required check only if all of these hold:

- it is a check run on the base commit;
- it was created by the GitHub Actions app (id 15368);
- its check suite belongs to a workflow run of `.github/workflows/ci.yml` for a `push` to `main`;
- it concluded `success`.

A check of the same name from another app or workflow is refused, never counted. ADR 0071's shortcut
(the merged pull request's checks count when the merge is byte-identical to what they tested) stays,
under the same identity rule. The pull request is found through `commits/{sha}/pulls`.

### 4. Release branches and tags are created first, only by the release App, and never move (maintainer: D3; proposed: D10)

- `record` creates `release/v<version>`, the tag `v<version>` (both at the release commit) and the
  complete draft **before any npm step**. A missing permission is then found while it can spend only
  a tag, never an npm version. This amends ADR 0070's sequence, where the tag came last. A tag
  without a published release counts as an existing version, as `v0.2.7` already does.
- Rulesets forbid updating or deleting `v*` tags and `release/v*` branches, with no bypass.
- *(proposed, D10)* Creating them is limited to a GitHub App owned by the organization:
  - It is used only by the release workflow, and it is the only bypass actor on a creation rule for
    `v*` and `release/v*`.
  - Its private key is a secret of the `release` environment. Its token is minted per job, for one
    hour, with `contents: write` on this repository only.
  - The rule restricting every tag to administrators must exclude `v*`, or list the same App.
    Otherwise its restriction still applies, because rulesets add up.
  - The App is not the automation identity used by Claude or Codex for pull requests, which holds no
    release authority.
- Allowing writers to create tags is **not** equivalent. Any writer, or any workflow with a write
  token, could create a `v*` tag. It is rejected.
- `plan` reads the rulesets that apply to the release ref, where readable, and refuses when one
  would block the App. The proof is still `record` itself.

### 5. Packages reach npm only through staging (maintainer: D1, D2)

- Each package has one trusted publisher: repository `ZayinSoftware/Ekklesia`, workflow
  `release.yml`, environment `release`. Staging and dist-tag changes are allowed; direct publishing
  is not.
- `publish` runs, for each package in dependency order:

  ```text
  npm stage publish <sealed .tgz> --access public --tag ekklesia-staging --provenance --json
  ```

  It records each stage ID in the draft's evidence. If provenance is unavailable or wrong, the
  release stops. It **never** falls back to direct publishing.
- **The first publication** uses a one-day "Read and write (stage only)" granular token, limited to
  the `@ekklesia` scope and stored as a secret of the `release` environment. That run, whatever its
  version, also uses the token for its dist-tag and deprecation steps (§7). Afterwards:
  - the maintainer deletes the secret and revokes the token;
  - every package is set to "Require two-factor authentication and disallow tokens";
  - the trusted publishers are enrolled just before the next release, which is the first to
    authenticate through OIDC.
- Batch approval is treated as possibly partial: every package is judged on its own (§9).
- A version already on npm with other bytes stops the release: that version is spent. Nothing is
  ever unpublished, deleted or overwritten.

### 6. Provenance is generated explicitly and verified against the release (maintainer)

`--provenance` is always passed, so the token-authenticated first publication and later OIDC
releases both sign a SLSA provenance statement with the job's GitHub identity. The first publication
proves staged provenance, but not npm's automatic OIDC provenance: the first OIDC release proves
that, and is refused if it is missing.

The `verify` job holds no write permission and no secret. For each version it verifies the Sigstore
bundle npm serves: signature, certificate chain and transparency-log entry, using the sigstore
libraries in the pinned npm. It then requires:

- the certificate identity
  `https://github.com/ZayinSoftware/Ekklesia/.github/workflows/release.yml@refs/heads/main`, issued
  by `https://token.actions.githubusercontent.com`;
- the provenance to name this repository, `.github/workflows/release.yml`, `refs/heads/main`, the
  base commit (the release commit's parent), and the workflow run that staged it;
- the attested digest, and npm's `dist.integrity`, to equal the sealed tarball's sha512;
- `npm audit signatures` to pass for the nine.

If anything is missing or different, `latest` does not move and the release stays a draft. The
version is spent, and the fix ships in the next patch.

### 7. Dist-tags and placeholders (maintainer)

- Staged versions carry `ekklesia-staging`. `latest` moves only in `finalize`, after the whole train
  has verified. It is moved by the token in the first publication and by OIDC afterwards (npm
  11.21.0 or later, "Allow npm dist-tag").
- npm's `0.0.0-stage` placeholders never count as a release, because version checks accept only
  `MAJOR.MINOR.PATCH`. `latest` is moved off them. The first publication deprecates them as
  "placeholder created by npm staged publishing, not a release", using the token, since deprecate
  has no OIDC path.
- A placeholder, a partial train or an unverified package never becomes the intended public release.

### 8. The privileged jobs run only pinned, verified tools (maintainer)

`publish` and `finalize`:

- install no dependency and run no package lifecycle script;
- restore no cache;
- use only GitHub's checkout, artifact, setup-node, create-github-app-token and (in `finalize`)
  attest-build-provenance actions, each pinned by commit.

npm 11.21.3 is fetched as its single, self-contained tarball and checked against its published
sha512 before it runs. Every npm call runs with `--ignore-scripts` and an empty, temporary npmrc,
and packages are staged from sealed tarballs, for which npm runs no script. The release scripts use
only Node's built-in modules.

A CI test reads `release.yml` and fails if any of these hold:

- a privileged job installs dependencies or restores a cache;
- an action is not pinned by commit;
- a job other than `publish` and `finalize` has `id-token: write`, the `release` environment, or the
  App's token;
- any job has `contents: write`.

### 9. Resuming, and attended inspection and recovery (maintainer)

Running the workflow again with the same version finishes the release from what exists. For each
package:

- **Published with the sealed bytes:** verified.
- **Staged by an earlier run of this release** (its stage ID is in the evidence): still waiting. It
  is never staged again.
- **Neither:** staged.
- **npm refuses because of a submission this release did not record:** the run stops and asks the
  maintainer to inspect it.

A package is staged again only when the maintainer names it in the `restage` input, after rejecting
its submission. Because OIDC cannot list stages, the tool never depends on listing them.

`docs/development/releases.md` documents the attended procedure:

1. Read the run's summary.
2. Signed in to npm, list the pending submissions (`npm stage list`).
3. Download each one (`npm stage download <id>`) and compare its sha512 with the summary.
   `scripts/inspect-staged.ts` does steps 2 and 3 with the maintainer's own login, and never
   approves.
4. Approve, or reject and restage.
5. Run again.

### 10. A release is authentic only when published, immutable and complete (maintainer)

The tag and the draft establish nothing by themselves. `finalize` publishes the release only after
every asset and the evidence are on the draft and match their digests. It then reads the release
back anonymously until GitHub reports it published and `immutable`. A published release that turns
out wrong is spent: the fix goes out in the next version, never by deleting it, because GitHub
reserves its tag name.

Release notes come, as in ADR 0070, from the `title` and `notes` inputs, from a draft the maintainer
prepared on GitHub for the tag, or from starter notes generated from the merged pull requests'
subjects, which now read GitHub's merge and squash subjects.

### 11. The installer trusts fixed GitHub origins only (maintainer: D8)

- Release reads go only to `https://api.github.com/repos/<owner>/<repo>/releases/tags/<tag>`, for a
  repository given as `https://github.com/<owner>/<repo>`. Downloads go only to that repository's
  `releases/download/<tag>/<file>`. Any other host, including a GitHub Enterprise Server address, is
  refused: no release server can be trusted through configuration.
- At most one redirect, over HTTPS, to exactly `objects.githubusercontent.com` or
  `release-assets.githubusercontent.com`. No credential is ever sent. A downgrade to `http:`, any
  other host and a second redirect are refused.
- Size limits are enforced while streaming: release metadata and the manifest 1 MiB each, a module
  package 256 MiB.
- The asset must appear exactly once in that release under its expected name, uploaded, with a
  digest. Its bytes must match the digest and, for a module, the operator's pinned SHA-256.
- Unchanged: exact versions only, pre-releases only with `PRERELEASE=yes`, the tag and release
  branch must name the checkout's commit, and the manifest must name it too. New: the release must
  be published and immutable. A stale read is refused, not retried forever.
- From the first release (D15), the installer requires the release workflow's attestation for the
  release manifest and every asset it uses, before any release code runs. §18 states what it
  verifies (#7). The SHA-256 digests stay as a second check.
- *(proposed, D16)* Besides GitHub's origins, the installer may reach only
  `tuf-repo-cdn.sigstore.dev`, for the pinned verifier's trust root (§18).

### 12. First-party module compatibility without an override (maintainer: D5 not approved; proposed: D12)

The module-ranges gate (#153) reads each module in `.github/first-party-modules.txt` through the
API. It takes the highest `MAJOR.MINOR.PATCH` among its published `v*` releases, not the most
recently published one, and reads `ekklesia.module.json` at that tag. Unreadable or excluded means
refused.

*(proposed, D12)* A module whose latest release exists only in the Gitea archive is described by a
reviewed record, `.github/first-party-module-releases.json`. The record holds the module, version,
`compatibility` ranges, manifest SHA-256, where it was verified and the date. The gate uses the
record only when it is higher than every GitHub release of that module, and reports it as an
archived release, never as one qualified again. The module's repository must still be readable: if
its releases can't be listed, the gate refuses. `allow_incompatible_modules` stays as the documented
override and is not needed for this.

### 13. Earlier releases bound the next version (maintainer: D9)

The planner reads `.github/earlier-releases.txt` beside tags and registry versions, as ADR 0105 §4
states. Today it does not (#6). Signage gains the same file for its Gitea releases, written after
its archived release inventory has been checked.

### 14. Signage (maintainer: D4 follow-up; proposed: D11)

Signage's release tooling makes the same GitHub calls and identity checks, creates its branch and
tag through the release App, publishes nothing to npm, and publishes its immutable release last. Its
six files still travel together (ADR 0055). Its releases carry the attestation §18 requires, and its
repository enables immutable releases.

*(proposed, D11)* Its `release` environment admits only `main` and requires the maintainer's
approval, since no npm approval stands between a run and its immutable release. The shared
`EKKLESIA_RELEASE_TOKEN` is removed. Signage's own ADR 0016 records its side.

### 15. Test infrastructure (maintainer: D7)

A disposable Gitea is replaced by three test services:

- an in-repository fake GitHub, serving the REST calls the tools make and Git over HTTP;
- Verdaccio;
- a staging shim in front of Verdaccio that implements npm's stage endpoints and test-only approve,
  reject and partial approval, so the real npm CLI stages against it.

The fake models:

- rulesets and the App bypass;
- permission failures in GitHub's error shapes;
- stale reads;
- immutable releases and reserved tag names;
- interrupted writes.

Every row of the recovery table in `docs/development/releases.md` becomes a test against them. The
installer's tests reach the fake under the real host names through name resolution and a test CA
passed as the existing `RELEASE_CA_FILE`, so product code has no test-only switch.

The required jobs `release-automation`, `package-publication` and `installer` keep their names. A
weekly, read-only drift check against real GitHub is never a required check. Its name is agreed with
the maintainer.

### 16. The first release's version, and what this ADR does not decide

**The first GitHub and npm release targets Core 0.2.11** (maintainer, D13): an ordinary patch
release from `main`.
- 0.2.11 is inside every published first-party range (Signage 0.3.0: platform `>=0.2.10 <0.3.0`,
  moduleSdk `>=0.2.6 <0.3.0`).
- No technical constraint requires 0.3.0, which keeps its Stage 2 gates (Stage 2, both parts of
  Stage 2.5, Signage compatibility).
- No development line moves, and no module range moves to 0.3.x.

Not decided here:

- When 0.2.11 is released, and what it carries. That is the maintainer's separate decision, made
  after the pipeline's dry runs; publication is not authorized by this ADR.
- Enabling publishing: the guard step is removed only by a pull request the maintainer authorizes,
  after the settings in §2, §4 and §5 are in place and a dry run on `main` is green.
- Signage's next platform floor (D14), decided in the pull request that moves Signage to the npm
  packages.

### 17. What GitHub's Write role still allows (maintainer: residual authority, D15)

Write on this repository, which the shared automation account and every other collaborator may hold,
includes release management that no ruleset removes. Tag protection alone does not prevent every
release-related mutation. Each remaining authority, and the defense:

| Write can | Effect | Defense |
| --- | --- | --- |
| Dispatch `Release Ekklesia`, or re-run its jobs | Would run the privileged jobs | Every job refuses unless both the actor and the triggering actor are listed maintainers, before any secret, OIDC token or App token is used. The automation account is never listed. |
| Push branches and run their workflows | None on a release | The `release` environment admits only `main`. Changes to the pipeline on `main` need the maintainer's review (§2). |
| Create a tag, or a release that would create one | None | Only the release App may create `v*` tags (§4, D10). |
| Create, edit or delete draft releases and their assets | Could alter or delete the in-flight draft, or the stage IDs recorded on it | Drafts are never trusted. `finalize` checks every asset against the digests in `prepare`'s job outputs and stops on any difference. Stage IDs only steer resumption: npm approval and provenance decide what is released. A deleted draft is recreated by the next run. |
| Publish a draft, or create and publish a release, for a `v*` tag that already exists, including a spent version's tag | A published, immutable release the workflow did not make | `finalize` refuses a release it did not make, so that version is spent. Installers can only tell such a release apart by an attestation the release workflow made (D15). |
| Delete a published release | Installers can no longer find it. The tag, its reserved name and the npm packages stay | Not preventable with Write. Found by the installer's refusal and the weekly drift check; fixed forward with the next version. |
| Edit a published release's title, notes or pre-release flag | Misleading notes. Promoting a pre-release lets it install without `PRERELEASE=yes` | Not preventable with Write; promotion is a maintainer action the installer honours. What an installer verifies comes from the immutable assets. |
| Delete workflow artifacts, read logs | A deleted artifact stops a resume | Availability only: `prepare` seals byte-identical output again. Logs and summaries hold no secret. |
| Change environments, their secrets, rulesets or Actions settings | None | These need admin. |

**From the first release, installers require an attestation made by the release workflow**
(maintainer, D15). After `verify` passes, `finalize` signs a build-provenance attestation for the
release manifest and every asset with the workflow's identity (`release.yml@refs/heads/main`,
Sigstore), attaches it to the draft, then publishes. The installer verifies it with a pinned
verifier before any release code runs, as §18 states (#7). A release published through Write alone
then fails, and so does one built by a run that never finished, because it is signed only after
verification. `finalize` therefore also needs `attestations: write`, and
`actions/attest-build-provenance`, pinned by commit, joins the actions the privileged jobs may use.

### 18. What an installer verifies before it runs a release (maintainer: D15 requirements; proposed: D16)

The maintainer set these requirements on 2026-12-04 and brought #7 into the first release. They
apply to Core from 0.2.11, and equally to each first-party module from its first GitHub release.

**What is attested.** After `verify` has passed, `finalize` attests the release manifest and every
release asset with GitHub's build-provenance attestation: SLSA provenance v1, signed through
Sigstore's public-good instance with the job's OIDC identity and recorded in its transparency log.
The Sigstore bundle is attached to the draft as an asset before publication, so an installer needs
no GitHub sign-in to read it.

The release manifest states the release's composition:

- the version, the release commit, and the base commit (`main` when the run started);
- the name and SHA-256 of every other release asset, apart from the attestation bundle itself;
- the nine packages' names, versions and sha512;
- the container images the release pins, by digest.

It also records what `prepare` found about `main` before releasing: the active rules that cover it
(pull request and required checks, from `rules/branches/main`), and the CI evidence of §3 for the
base commit. A manifest without that record is refused.

**What the installer requires.** Every item below, or it makes nothing:

1. **Signature.** The bundle verifies against Sigstore's trust root: a certificate chain to its
   certificate authority, an inclusion proof in its transparency log, and a certificate that was
   valid when the entry was logged.
2. **Artifact digest.** The attested SHA-256 equals the bytes the installer read, for the manifest
   and for every asset it uses.
3. **Repository identity.** Issuer `https://token.actions.githubusercontent.com`. Source repository
   `ZayinSoftware/Ekklesia`, by name and by its numeric repository and owner IDs. The installer pins
   the IDs, so a renamed, transferred or re-created repository fails.
4. **Exact workflow.** Signer workflow
   `ZayinSoftware/Ekklesia/.github/workflows/release.yml@refs/heads/main`, trigger
   `workflow_dispatch`, a GitHub-hosted runner, and the signer's commit equal to the base commit.
   Another workflow file, a reusable workflow from elsewhere and another ref all fail.
5. **Protected `main`.** Source ref `refs/heads/main`, and source commit equal to the manifest's
   base commit. The release commit's only parent is that base commit, and the base commit is in
   `main`'s history as the installer reads it. A signature proves where the workflow ran, not how
   the branch was configured. The protection is therefore the release workflow's recorded evidence
   (above), which the installer requires. It rests on the protected workflow, never on anyone with
   Write.
6. **Composition.**
   - The manifest's version equals the requested version and the tag.
   - Its release commit equals the tag, the release branch and the checkout.
   - Every asset the installer uses is listed once with its digest, and nothing it needs is missing.
   - The release is published and immutable.

**Fail closed.** Any of these stops the run before anything is made:

- a missing bundle;
- an invalid or unverifiable signature;
- any mismatch;
- an unreadable trust root;
- a verifier that cannot be obtained or does not match its pin.

No option skips, weakens or replaces the verification, the trust root or the expected identity. The
existing SHA-256 checks stay as a second check. A development composition, a checkout of a
development line, is not a release and is unchanged.

**Before any downloaded release code runs.** The verifier is never code from the release it
verifies:

- **Upgrades and module installs.** The installed release's verifier checks the target release
  before any of the target's code runs. Fetching a commit with Git runs none of it.
- **A first install.** The installer is itself release code, so it cannot vouch for itself. The
  installation guide has the operator do three things before running it:
  - verify the release manifest with the pinned verifier;
  - clone the tag;
  - check the clone's commit against the manifest.

  The installer then verifies everything again.

*(proposed, D16)* **The pinned verifier** is the GitHub CLI's `gh attestation verify`:

- It is used with `--bundle`, so it needs no GitHub sign-in.
- One exact version is used. Its release archive is pinned by SHA-256 for each platform, in the
  installer and in the guide. A new version is a reviewed change to `main`.
- Its trust root is Sigstore's public-good root, reached through TUF from the root embedded in that
  version. `tuf-repo-cdn.sigstore.dev` becomes the one origin the installer may reach besides
  GitHub's (§11).
- The installer makes the checks `gh` has no flag for from the certificate and the manifest that
  `gh` reports: the numeric IDs, the parent and history checks, and the composition.

**First-party modules.** The same requirements apply to every first-party module release, from each
module's first GitHub release (Signage's next):

- The module's release workflow attests its release manifest and each Module Package after its own
  checks, from `release.yml@refs/heads/main` of its own repository. That repository enables
  immutable releases. Signage's ADR 0016 records its side.
- For each repository in `.github/first-party-modules.txt`, the installer pins the numeric IDs and
  the workflow. It requires the attestation before the image's package verifier opens the package.
  The operator's SHA-256 pin stays as a second check.
- Third-party modules are unchanged: the operator's SHA-256 pin decides.

**Historical releases and test fixtures stay valid.** The requirement applies where an installer
acquires a release from GitHub:

- Modules already installed are kept as installed and are never acquired again, so existing
  installations keep working.
- Releases from before the requirement are never acquired by an installer that requires
  attestations. That covers Core up to 0.2.10, Signage up to 0.3.0, and Signage 0.2.0 in
  `Ekklesia-Test-Fixtures`.
- The tests that use those releases supply them directly, pinned by SHA-256: the `deploy-smoke`
  upgrade scenario, the frozen 0.2.8 fixture and the released-manifest fixtures. They keep working
  unchanged.
- Product code holds no exemption list.

**Tests.** The installer's tests sign bundles with a test Sigstore instance (§15): a test
certificate authority and a test log key. Each of these is refused:

- a missing bundle and a bad signature;
- another workflow, another ref and a self-hosted runner;
- a renamed or re-created repository;
- a wrong digest;
- a manifest without the protection record;
- an incomplete composition.

The harness adds the test trust root to its own copy of the installer. A test proves that the
shipped installer passes no custom trust root. After the first release, the weekly drift check
verifies the real attestation against the real root.

## Consequences

- The first real publication proves the bootstrap path and staged provenance, but not OIDC trusted
  publishing. The release after it proves that, and the trusted publishers are enrolled just before
  it.
- A tag can exist before its packages are public. A version can therefore be spent by a run that
  never publishes, as `v0.2.7` was. That is the price of finding permission problems before npm.
- Approval is attended work: the maintainer compares the digests and approves with 2FA, possibly
  after the run has stopped waiting. A second run finishes the release.
- The release App's private key is a long-lived secret. It is held only by the `release`
  environment, it is rotated by the maintainer, and its App holds `contents: write` on the release
  repositories only.
- A first install needs one more operator step: verifying the release manifest with the pinned
  verifier before running the installer (§18). Installers also need to reach Sigstore's TUF origin.
- Signage's and the template's CI stay red until the first publication, because every job installs
  `@ekklesia/*` from npm first.
- Gitea code, Gitea-shaped API paths and the disposable Gitea leave the repository as each
  replacement lands. `pnpm test:historical-compatibility` still uses an archive clone (ADR 0105).

## Alternatives considered

- **Direct publishing through OIDC** (a true single click). Rejected with D1: a stolen workflow
  identity could release without a human. An automatic switch to it when provenance is missing is
  rejected too.
- **A long-lived npm token in CI.** Rejected: ADR 0105 requires none, and npm ends direct publishing
  with granular tokens in January 2027.
- **Writers may create release tags.** Rejected: any writer or write-token workflow could create
  one.
- **A deploy key as the tag bypass actor.** Possible, but rejected: it is a long-lived key that can
  push every ref and cannot create the draft, so the job would need a second credential.
- **Tag last, as ADR 0070 had it.** Rejected for GitHub: a refused tag would be found only after the
  packages were public.
- **Overriding the module-ranges gate for Signage** (D5). Not approved: the archived record answers
  the gate honestly.
- **0.3.0 as the first GitHub release** (D6). Not approved: it would move the Stage 2 milestone and
  break every published first-party range.
- **Republishing the archived 0.2.10 tarballs to npm.** Rejected: they were not built by this
  workflow, they would carry no provenance, and an npm version is permanent.
- **A permissive GitHub Enterprise URL fallback in the installer.** Rejected: it would let
  configuration choose a release server.
- **A real sandbox repository for tests.** Rejected: test tags on immutable releases are reserved
  forever, and CI would need a write token.
- **GitHub's own release attestation as the installer's trust.** Not enough on its own: GitHub signs
  whatever a writer published. An attestation made by the release workflow's identity is what
  separates a real release (D15).
