# 0108: GitHub-native releases and npm staged trusted publishing

- Status: **Accepted** (2026-12-04). The maintainer approved the revised architecture on 2026-12-04,
  after these steps the same day:
  - architecture approved in principle;
  - D1 to D4 and D7 to D9 approved with corrections;
  - D5 and D6 not approved;
  - D13 approved the same day: the first npm release targets Core 0.2.11. Its timing is a separate
    decision, and publication is not authorized;
  - D15 approved the same day: from the first release, installers require an attestation made by the
    release workflow (§17). The maintainer then set what an installer must verify, for Core and for
    first-party modules (§18);
  - the revised architecture approved, with D9 to D12 and D16, a preference on D14, and ten final
    requirements (§19);
  - the maintainer's independent review the same day kept the architecture and asked for five
    corrections before final acceptance, made in this revision: the placeholder against pre-release
    classification and `latest` (§7), the release authorization as the only statement an installer
    accepts (§18), unresolved releases decided by durable state rather than a draft, and attended
    recovery of a release that cannot be completed (§19, requirement 6; §20). Of the registry's
    options in §7, the maintainer chose option A;
  - the maintainer's final review asked how an authorized version whose release was deleted, and
    whose original assets cannot be recovered, is recorded without losing its authorization or
    blocking later releases: one authorization per version, and the `unavailable` record (§20). Its
    review of the implementation also removed the module-ranges override (§12).
  - **Amended by [0115](0115-release-job-credentials-promotion-record-and-verifier-pin.md)
    (2026-12-07):** the `abandon` job holds the release App's token in the `release` environment
    (§8, §20 step 5); the promotion record is kept in the run's report, not on the release (§19); the
    verifier reaches only `tuf-repo-cdn.sigstore.dev`, and its archive comes from the GitHub CLI's
    own release at its pin (§11, §18).
  - **Amended by [0116](0116-unavailable-record-keeps-the-authorized-manifest.md) (2026-12-07):**
    an `unavailable` record's pull request also adds the authorized release manifest beside its
    bundle, every run checks the record against `main` alone, and a version whose manifest survives
    nowhere stops releases until a new ADR decides it (§20).
  - **Amended by [0118](0118-early-published-authorized-release-is-recorded-unavailable.md)
    (2026-12-10):** an authorized version whose draft was published before `finalize` is recorded
    `unavailable`, its line naming that release, and `plan`, `record` and `abandon` each refuse an
    `abandoned` or `withdrawn` record of an authorized version (§20).
  - **Amended by [0124](0124-npm-approval-wait-runs-in-its-own-job.md) (2026-12-17):** `publish`
    stages and finishes, and a separate `approval` job waits for the maintainer's npm approval. It
    holds the `release` environment and the release App's token, for the draft's staging evidence
    only, and no ID token, attestations permission or npm credential (§1, §8).

  Publishing stays disabled (ADR 0105 §3) until the maintainer authorizes enabling it and approves
  the first release. Nothing here authorizes a publication, a release, a tag, a settings change or a
  deployment.
  - **Amended by [0141](0141-new-first-party-modules-are-trusted-before-their-first-release.md)
    (2026-12-26):** a first-party module is listed before its first release, and the module-ranges
    gate passes it while a reviewed record says it has made none and GitHub's records bear that out
    (§12).
  - **Amended by [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) (2026-12-25):** the
    setup line reads GitHub's list of releases to find the newest, and until there is a full release it
    gives the installer the consent to a pre-release itself (§11).
  - **Amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md) (2026-12-28), once it
    is built:** the release manifest gains three facts about updating to that release (§18, §19).
  - **Amended by [0159](0159-a-module-release-asks-for-one-approval.md) (2026-12-28):** a module on the
    shared release tool asks for one approval, in a job that holds nothing, and the release App's key
    moves to the `release-app` environment, which has no reviewer (§14). Its title and notes are typed or
    generated, never a draft's (§10).
- Date: 2026-12-04
- Amends [0070](0070-one-workflow-releases.md):
  - the sequence: the release branch and tag are created before any package, not after;
  - the publish job's credentials;
  - where a draft's notes come from;
  - its update on first-party module ranges: the `allow_incompatible_modules` override is removed
    (§12).
- Details [0105](0105-github-is-the-development-home.md) §3: the GitHub-native publishing it
  requires. Publishing stays disabled until the maintainer enables it.
- Decides what 0105 §4 left open: the first release made on GitHub is 0.2.11 (D13), and the planner
  reads `.github/earlier-releases.txt` (§13).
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
    npm's documentation does not say which dist-tag it gets. Projects that created packages this way
    in October and November 2026 record that it held `latest`, so installing without a version got
    an empty package until `latest` was moved (§7).
  - A dist-tag can be added to, or moved to, any published version. Removing `latest` is not
    documented, and this design never relies on it.
  - npm's documentation says `npm install <pkg>` without a version installs `latest`. Checked
    against a local registry on 2026-12-04, npm 11.21.3 passes over a deprecated `latest` to the
    newest version that is not deprecated, and pnpm 11 installs `latest` itself.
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

### 1. One workflow, five jobs, one approval (maintainer: D1, D4; design)

`Release Ekklesia` stays one `workflow_dispatch` run, with ADR 0070's plan, commit, gate, seal,
record and finalize phases. It runs as five jobs. The signing of the release authorization has its
own job, so only that job holds the attestation permission (§19, requirement 7):

| Job | Permissions | Does |
| --- | --- | --- |
| `prepare` | `contents: read`, `checks: read`, `actions: read`, `pull-requests: read` (§3: the workflow run behind each check, and the merged pull request); no secret, no `id-token` | Plans, makes the release commit, runs the gate, seals the train and the assets. Writes the nine packages' names, versions, staging and final dist-tags, sha512 and SHA-256 to the job summary, and passes the digests to `publish` as job outputs. |
| `publish` | `release` environment; `contents: read`, `id-token: write`; mints the release App's token (§4) | Revalidates (§2). Creates the release branch, the tag and the complete draft (§4). Stages the nine packages (§5), records each stage ID, and waits for approval up to a limit. |
| `verify` | `contents: read`; no secret, no `id-token` | Reads the nine published versions anonymously, checks their bytes against the seal, and verifies their provenance (§6). Writes the evidence file. |
| `authorize` | `release` environment; `contents: read`, `id-token: write`, `attestations: write`; no App token, no npm | When `verify` passed for all nine: signs the release authorization (§19) over the sealed manifest and the verification evidence, after checking both against `prepare`'s and `verify`'s outputs. |
| `finalize` | `release` environment; `id-token: write`; the App's token | Attaches the evidence and the authorization bundle, checks every asset, moves the release's final dist-tag forward only (§7), and publishes the release (§10). |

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

  `authorize` and `finalize` repeat the actor and artifact checks.
- No job has `contents: write`. The only write credential is the release App's one-hour token,
  minted from a secret of the `release` environment (§4).
- Changes to the pipeline go only through a reviewed pull request to `main`: `release.yml`,
  `scripts/release*.ts`, the publication and verification tools, the maintainer list, the
  earlier-releases files and the record of unfinished releases (§20). A `CODEOWNERS` entry naming
  the maintainer for these paths, with code-owner review required on `main`, is recommended (a
  setting the maintainer makes).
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

### 4. Release branches and tags are created first, only by the release App, and never move (maintainer: D3, D10)

- `record` creates `release/v<version>`, the tag `v<version>` (both at the release commit) and the
  complete draft **before any npm step**. A missing permission is then found while it can spend only
  a tag, never an npm version. This amends ADR 0070's sequence, where the tag came last. A tag
  without a published release counts as an existing version, as `v0.2.7` already does.
- Rulesets forbid updating or deleting `v*` tags and `release/v*` branches, with no bypass.
- Creating them is limited to a release GitHub App owned by the organization (D10, approved):
  - Core and Signage each have their own App, installed on that one repository, so their private
    keys and their release authority are separate.
  - It is used only by the release workflow, and it is the only bypass actor on a creation rule for
    `v*` and `release/v*`.
  - Its private key is a secret of the `release` environment. Its token is minted per job, for one
    hour, with `contents: write` on its repository only.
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

If anything is missing or different, no dist-tag moves, nothing is authorized, and the release stays
a draft. Resuming cannot cure a public version with wrong provenance, so the maintainer withdraws
the version (§20). The version is spent, and the fix ships in the next patch.

### 7. Dist-tags and placeholders (maintainer: option A, chosen after review)

**The problem.** Every release before 1.0 is a pre-release unless the maintainer says otherwise at
dispatch (ADR 0070), so 0.2.11 is a pre-release by default. A pre-release never holds `latest`
(as approved). The first stage of each package leaves `latest` on npm's empty `0.0.0-stage`
placeholder (Context). Under the rules as first written, `latest` would therefore stay on the
placeholder for every 0.x release, without the ADR saying so.

**What the registry supports** (npm's documentation, read 2026-12-04:
<https://docs.npmjs.com/staged-publishing/> and
<https://docs.npmjs.com/cli/v12/commands/npm-dist-tag/>):

- A dist-tag can be added to, or moved to, any published version, by the first publication's token
  or, from npm 11.21.0, by OIDC ("Allow npm dist-tag").
- Without a version, pnpm installs `latest`. npm does too, unless `latest` is deprecated, when it
  takes the newest version that is not deprecated (Context).
- A version or a range never matches `0.0.0-stage`. It is a semver pre-release below every real
  version, and version checks accept only `MAJOR.MINOR.PATCH`. Ranges such as Signage's
  `>=0.2.6 <0.3.0` and exact pins are therefore unaffected by where `latest` is.
- A version can be deprecated with the token or the maintainer's own login (there is no OIDC path).
  Nothing is ever unpublished.
- Removing `latest` is not documented. No option relies on it.

That leaves three options for a package with no full release yet:

| Option | `npm install @ekklesia/<pkg>` with no version | What it costs |
| --- | --- | --- |
| **A.** `latest` stays on the deprecated placeholder until the first full release. Each pre-release moves its own tag, `next`, forward. | pnpm: the empty placeholder, with a deprecation message pointing to `@next` and to exact versions. npm: the newest pre-release, because it passes over a deprecated `latest` | A bare pnpm install is useless until the first full release. Every rule stays as approved. |
| **B.** While no full release exists, `latest` may move forward onto a pre-release. | The newest pre-release, with nothing on npm saying it is one | An exception to "a pre-release never holds `latest`", in place until the first full release. |
| **C.** The maintainer classifies 0.2.11 as a full release when dispatching it. | 0.2.11 | Installers then accept 0.2.11 without `PRERELEASE=yes`. It is a product decision about 0.2.11, not a fix for the registry. |

None of these derives the classification from the version, the placeholder or `latest`. The
classification is only the maintainer's `prerelease` input, sealed into the release manifest and
signed (§19, requirement 1). Nothing classifies 0.2.11 as a full release unless the maintainer does
so explicitly (option C).

**The maintainer chose option A** (2026-12-04):

- Staged versions carry `ekklesia-staging`, which is fixed at staging.
- `finalize` moves one final tag, only after the whole train has verified and been authorized:
  - **`latest`** for a full release;
  - **`next`** for a pre-release.
- Either tag moves only forward, to a version greater than the one it names. A placeholder, or a tag
  that does not exist yet, counts as lowest. A release of an older line leaves both tags where they
  are.
- `latest` never names a pre-release, and `next` never names a full release.
- `finalize` reads the tags back anonymously and stops if they are not where these rules put them.
- The tags are moved by the token in the first publication and by OIDC afterwards.
- While no full release exists, `latest` stays on `0.0.0-stage`. The first publication deprecates
  every placeholder, using the token since deprecation has no OIDC path, as: "placeholder created by
  npm staged publishing, not a release; install an exact version, or @next for the newest
  pre-release". The first full release moves `latest` off it.
- The module guide documents how to install: an exact version, `@next`, or a range. Ekklesia's
  pre-releases have ordinary numeric versions such as `0.2.11`, so a range such as `^0.2.11`
  selects them like any other version, wherever `latest` is. `pnpm test:package-publication`
  installs a pre-release each of these ways, with npm and with pnpm.
- npm's placeholders never count as a release, because version checks accept only
  `MAJOR.MINOR.PATCH`.
- A placeholder, a partial train or an unverified package never becomes the intended public release.

### 8. The privileged jobs run only pinned, verified tools (maintainer)

`publish`, `authorize` and `finalize`:

- install no dependency and run no package lifecycle script;
- restore no cache;
- use a workflow artifact only after checking its files against `prepare`'s job outputs;
- use only GitHub's checkout, artifact, setup-node and create-github-app-token actions, and (in
  `authorize` only) `actions/attest` with the release authorization's predicate type (§18), each
  pinned by commit.

npm 11.21.3 is fetched as its single, self-contained tarball and checked against its published
sha512 before it runs. Every npm call runs with `--ignore-scripts` and an empty, temporary npmrc,
and packages are staged from sealed tarballs, for which npm runs no script. The release scripts use
only Node's built-in modules.

A CI test reads `release.yml` and fails if any of these hold:

- a privileged job installs dependencies or restores a cache;
- an action is not pinned by commit;
- a job other than `publish`, `authorize` and `finalize` has `id-token: write` or the `release`
  environment;
- a job other than `publish` and `finalize` has the App's token;
- a job other than `authorize` has `attestations: write`;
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

A version that resuming cannot finish is resolved by the maintainer through the attended recovery of
§20, never by deleting its draft.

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
- Besides GitHub's origins, the installer may reach only `tuf-repo-cdn.sigstore.dev`, for the pinned
  verifier's trust root (§18, D16).
- Whether a release is a pre-release comes only from its signed release manifest (§19). GitHub's
  editable pre-release flag decides nothing.

### 12. First-party module compatibility without an override (maintainer: D5 not approved; D12)

The module-ranges gate (#153) reads each module in `.github/first-party-modules.txt` through the
API. It takes the highest `MAJOR.MINOR.PATCH` among its published `v*` releases, not the most
recently published one. It verifies that release's authorization (§18, with the module's own
repository and workflow) and reads the compatibility ranges from the verified manifest (§19,
requirement 2). Unreadable, unverified or excluded means refused.

A module whose latest release exists only in the Gitea archive is described by a reviewed record
(D12, approved), `.github/first-party-module-releases.json`. The record holds the module, version,
`compatibility` ranges, manifest SHA-256, where it was verified and the date. The gate uses the
record only when it is higher than every verified GitHub release of that module, and reports it as
an archived release, never as one qualified again. An unverified release never supersedes it, and a
record that conflicts with another record, or with a verified release of the same version, is
refused. The module's repository must still be readable: if its releases can't be listed, the gate
refuses.

**There is no override** (maintainer review, 2026-12-04). The `allow_incompatible_modules` input that
ADR 0070's update added is removed, with its environment variable, its command-line handling and
its documentation. No input, variable or flag lets a release pass a module that excludes it, or one
whose release cannot be read or verified. The fix is always a release of the module whose range
admits the version, made first.

### 13. Earlier releases bound the next version (maintainer: D9)

The planner reads `.github/earlier-releases.txt` beside tags and registry versions, as ADR 0105 §4
states. Today it does not (#6). Signage gains the same file for its Gitea releases, written after
its archived release inventory has been checked.

### 14. Signage (maintainer: D4 follow-up, D11)

Signage's release tooling makes the same GitHub calls and identity checks, creates its branch and
tag through its own release App (D10), publishes nothing to npm, and publishes its immutable release
last. Its six files still travel together (ADR 0055). Its releases carry the release authorization
§18 and §19 require, signed by its own `authorize` job, and its repository enables immutable
releases. Its manifest carries the pre-release classification. Its runs are serialized like
Core's, and its unresolved versions are decided and recovered the same way, with its own record and
without the npm part (§20).

Signage's next platform floor (D14) is decided in the pull request that moves Signage to the npm
packages. The maintainer prefers raising it to `>=0.2.11`.

Its `release` environment admits only `main` and requires the maintainer's approval (D11, approved),
since no npm approval stands between a run and its immutable release. The shared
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

**The first GitHub and npm release targets Core 0.2.11** (maintainer, D13): a patch release from
`main`. Like every release before 1.0, it is a pre-release unless the maintainer dispatches it
otherwise (ADR 0070). Its classification is the maintainer's input, and npm's tags follow it (§7).
- 0.2.11 is inside every published first-party range (Signage 0.3.0: platform `>=0.2.10 <0.3.0`,
  moduleSdk `>=0.2.6 <0.3.0`).
- No technical constraint requires 0.3.0, which keeps its Stage 2 gates (Stage 2, both parts of
  Stage 2.5, Signage compatibility).
- No development line moves, and no module range moves to 0.3.x.

Not decided here:

- When 0.2.11 is released, and what it carries. That is the maintainer's separate decision, made
  after the pipeline's dry runs; publication is not authorized by this ADR.
- Enabling publishing: the guard step is removed only by a pull request the maintainer authorizes.
  It waits until the settings in §2, §4 and §5 are in place, #7 is implemented and tested, both
  historical inventories are verified (§19), and a dry run on `main` is green.
- Signage's next platform floor (D14), decided in the pull request that moves Signage to the npm
  packages. The maintainer prefers `>=0.2.11`.

### 17. What GitHub's Write role still allows (maintainer: residual authority, D15)

Write on this repository, which the shared automation account and every other collaborator may hold,
includes release management that no ruleset removes. Tag protection alone does not prevent every
release-related mutation. Each remaining authority, and the defense:

| Write can | Effect | Defense |
| --- | --- | --- |
| Dispatch `Release Ekklesia`, or re-run its jobs | Would run the privileged jobs | Every job refuses unless both the actor and the triggering actor are listed maintainers, before any secret, OIDC token or App token is used. The automation account is never listed. |
| Push branches and run their workflows | None on a release | The `release` environment admits only `main`. Changes to the pipeline on `main` need the maintainer's review (§2). |
| Create a tag, or a release that would create one | None | Only the release App may create `v*` tags (§4, D10). |
| Create, edit or delete draft releases and their assets | Could alter or delete the in-flight draft, or the stage IDs recorded on it | Drafts are never trusted. `finalize` checks every asset against the digests in `prepare`'s job outputs and stops on any difference. Stage IDs only steer resumption: npm approval and provenance decide what is released. A deleted draft is recreated by the next run, and deleting one never resolves a release (§20). |
| Publish a draft, or create and publish a release, for a `v*` tag that already exists, including a spent version's tag | A published, immutable release the workflow did not make | `finalize` refuses a release it did not make, so that version is spent. Installers can only tell such a release apart by an attestation the release workflow made (D15). |
| Delete a published release | Installers can no longer find it. The tag, its reserved name and the npm packages stay | Not preventable with Write. Found by the installer's refusal and the weekly drift check. Its version becomes unresolved again, so releases stop until the maintainer records it `unavailable`, keeping its authorization (§20); it is fixed forward with the next version. |
| Edit a published release's title, notes or pre-release flag | Misleading notes | Not preventable with Write, and harmless to installs: the installer takes the pre-release classification from the signed manifest, never from GitHub's flag (§19). What an installer verifies comes from the immutable assets. |
| Delete workflow artifacts, read logs | A deleted artifact stops a resume | Availability only: `prepare` seals byte-identical output again. Logs and summaries hold no secret. |
| Change environments, their secrets, rulesets or Actions settings | None | These need admin. |

**From the first release, installers require an attestation made by the release workflow**
(maintainer, D15). After `verify` passes, `authorize` signs the release authorization (§19) with the
workflow's identity (`release.yml@refs/heads/main`, Sigstore), and `finalize` attaches it to the
draft, then publishes. The installer verifies it with a pinned verifier before any release code
runs, as §18 states (#7). A release published through Write alone then fails, and so does one built
by a run that never finished, because it is signed only after verification. Only `authorize` holds
`attestations: write`, and `actions/attest`, pinned by commit, joins the actions the privileged jobs
may use.

### 18. What an installer verifies before it runs a release (maintainer: D15 requirements, D16)

The maintainer set these requirements on 2026-12-04 and brought #7 into the first release. They
apply to Core from 0.2.11, and equally to each first-party module from its first GitHub release.

**What is attested.** After `verify` has passed, `authorize` signs exactly one statement: the
release authorization (§19, requirement 4).

- It is an in-toto statement of its own predicate type,
  `https://github.com/ZayinSoftware/Ekklesia/release-authorization/v1`. That type is used for
  nothing else, and its predicate is defined in `docs/development/releases.md`.
- It is signed through Sigstore's public-good instance with the job's OIDC identity and recorded in
  its transparency log.
- Its subjects are the release manifest and every other release asset, apart from the bundle itself,
  each by SHA-256.
- Signage's authorization has the same type. Its signer identity tells them apart.

The Sigstore bundle is attached to the draft as an asset before publication, so an installer needs
no GitHub sign-in to read it.

**Build provenance is evidence, never authorization.** No build-provenance attestation (SLSA
provenance) is made for the release assets. Build provenance exists only where npm makes it for each
package (§6): `verify` checks it, and the release authorization records each bundle's digest. As
the authority for a release, an installer and the module-ranges gate refuse every other statement,
whoever signed it:

- npm's provenance;
- GitHub's build provenance, even from this workflow;
- GitHub's own release attestation (see Alternatives).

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
7. **The statement.** Its predicate type is the release authorization's. Its predicate agrees with
   the verified manifest: the same manifest digest, asset digests and pre-release classification.
   It records every `verify` result as a pass.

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

**The pinned verifier** is the GitHub CLI's `gh attestation verify` (D16, approved):

- It is used with `--bundle`, so it needs no GitHub sign-in.
- One exact version is used. Its release archive is pinned by SHA-256 for each platform, in the
  installer and in the guide. A new version is a reviewed change to `main`.
- It is pinned independently of the release it checks: the installed release's pin checks an
  upgrade, and the guide's pin checks a first install. A release never supplies its own verifier.
- Its trust root is Sigstore's public-good root, bootstrapped and renewed through TUF:
  - The bootstrap is the TUF root embedded in the pinned version, so it is authenticated by that
    version's SHA-256.
  - Renewal fetches newer metadata from `tuf-repo-cdn.sigstore.dev`, the one origin the installer
    may reach besides GitHub's (§11). Each new root must be signed by a threshold of the previous
    root's keys, and expired metadata is refused.
  - The installer keeps the verified TUF state with the installation, so a later run renews from the
    last trusted root, never from scratch.
  - A failed or unverifiable renewal fails closed. No option supplies another root.
- Identity is taken from the verified certificate, never from provenance fields the signer wrote:
  - the certificate's issuer, signer workflow, source repository with its numeric IDs, source ref
    and commit, trigger and runner environment;
  - `gh`'s flags check most of them, and the installer checks the numeric IDs from the certificate
    `gh` reports, not from the predicate.

  The predicate's own fields are read only after the signature and the certificate identity have
  passed, and only as statements by that identity.
- The verifier runs with `--predicate-type` set to the release authorization's type (§19), so `gh`
  itself refuses any other statement, including build provenance from the same workflow. The
  installer then checks the predicate (item 7).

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

### 19. Final requirements (maintainer, 2026-12-04)

The maintainer approved the revised architecture with these requirements. Each is part of the design
above or below. A slice that implements an area must meet the ones that touch it.

1. **The pre-release classification is signed.** `prepare` writes `prerelease: true|false` into the
   release manifest, which the release authorization covers. The installer takes the classification
   only from the verified manifest, so `PRERELEASE=yes` cannot be bypassed by editing GitHub's flag.
   There is no promotion mechanism. A future one needs its own separately authenticated
   authorization, never an edit of release metadata.
2. **New first-party module releases are verified before their compatibility is trusted** (§12).
   - The module-ranges gate verifies a module release's authorization (§18, with that module's
     repository and workflow) before it reads the release's compatibility. It reads the ranges from
     the verified manifest, never from unverified release metadata.
   - A GitHub release supersedes the reviewed historical record only when it is verified and its
     version is higher. An unverified `v*` release stops the gate with a report: it is neither
     trusted nor silently skipped.
   - Two records for the same module and version that differ are refused, whether both are in the
     reviewed file or one is the record and the other a verified release.
3. **The verifier and its trust root are independent of the release** (§18). The verifier is pinned
   outside the release it checks. Sigstore's root is bootstrapped from the pinned verifier and
   renewed only through authenticated TUF updates. Identity is checked against the verified
   certificate, not against provenance fields the signer controls.
4. **Final release authorization is its own signed statement.** `authorize` signs an attestation of
   a dedicated predicate type, the release authorization, only after `verify` has passed. Its
   subject is the release manifest. It binds:
   - the exact composition, by the manifest's digest;
   - the publication evidence: each package's version, sha512, and npm provenance bundle digest;
   - each release asset's digest;
   - the pre-release classification;
   - `verify`'s results, all of which must be passes.

   The installer and the module-ranges gate accept only this predicate type (§18). Build
   provenance, including npm's, is evidence that `verify` checks. It never substitutes for the
   authorization.
5. **What is public before `finalize`** is stated in the Consequences:
   - the tagged source, from the moment the tag is created;
   - each npm version, from its approval.

   Publication across the nine packages is not atomic.
6. **Release operations are serialized, apart from development concurrency (ADR 0106).**
   - The workflow has its own concurrency group with `cancel-in-progress: false`, so a running
     release is never cancelled automatically.
   - `prepare` refuses to start a version while another version is unresolved. A version is
     unresolved from the moment its tag or release branch exists, or any of its packages is on npm.
     It stays unresolved until it is finished, or until the maintainer resolves it with a reviewed
     record on `main` (§20). Whether a draft exists decides nothing.
   - `latest` only moves forward, on npm and on GitHub, and so does `next` on npm (§7). A release
     of an older line leaves them where they are.
7. **Attestation is part of the slices that need it.**
   - R5 (installer) implements and tests #7's verification, for Core and for first-party modules.
   - R6 (release workflow) adds the `authorize` job. Only that job holds `attestations: write`, with
     `id-token: write` and `contents: read`. It holds no App token and makes no npm call. R6 also
     keeps each authorization beyond Write's reach, signs one authorization per version, and checks
     `unavailable` records (§20). Until R6, the tool refuses an `unavailable` record, so the
     planner fails closed.
   - SG1 (Signage) signs Signage's own release authorization.
   - R3 verifies module releases in the module-ranges gate (requirement 2). It also derives the
     unresolved state from durable evidence and the maintainer's record (§20).
   - R4 (publication tool) moves `latest` or `next` as §7 states.
   - R8, which enables publishing, waits until #7 is implemented and tested.
8. **No privileged job runs unverified code** (§8). The privileged jobs (`publish`, `authorize` and
   `finalize`) run only:
   - reviewed code from the base commit;
   - actions pinned by commit;
   - npm checked against its published sha512.

   They run no package lifecycle script. They use a workflow artifact only after checking its files
   against the digests in `prepare`'s job outputs.
9. **The historical inventories come first.** Core's and Signage's archived release inventories (D9)
   are verified and recorded in their `.github/earlier-releases.txt` before any run can spend a
   version. R8 waits for both.
10. **The maintainer applies the settings when they are needed.** One configuration checklist covers
    the release Apps, the environments, the rulesets, immutable releases and the npm bootstrap. It
    is kept in `docs/development/releases.md` by R3 and R6, and each slice names the settings its
    proof needs. Nothing is configured ahead of the step that needs it.

### 20. Unresolved releases and attended recovery (maintainer review, 2026-12-04)

**A draft decides nothing.** Any writer can edit or delete a draft (§17), so whether a release is
unresolved comes only from durable evidence:

- **The protected refs.** `v<version>` and `release/v<version>` are created only by the release App
  and never moved or deleted (§4). `record` creates them before any npm step. Every staged
  submission, public package and authorization of a version therefore belongs to a version whose
  refs exist.
- **npm.** Whether any of the nine packages has the version, read anonymously. Versions are never
  unpublished (§5).
- **The recorded authorization.** The release authorization (§19, requirement 4) is permanent in
  Sigstore's public transparency log once signed.
- **The maintainer's record.** `.github/unfinished-releases.txt` on `main` (below).

A version is **unresolved** from the moment its tag or release branch exists, or any of its packages
is on npm, until one of these holds:

1. **Finished.** Its GitHub release is published and immutable, and its release authorization
   verifies as an installer verifies it (§18), with the pinned verifier.
2. **Resolved by the maintainer.** `.github/unfinished-releases.txt` on `main` lists it as
   `abandoned` or `withdrawn`. Only a reviewed pull request to `main` changes that file, with the
   maintainer's code-owner review (§2). The record is therefore authenticated by `main`'s
   protection. No release run and no Write access can make it.

`plan` refuses to start any version while another one is unresolved, and `record` checks again
before it writes. Versions in `.github/earlier-releases.txt` are resolved by definition.

Nothing else resolves a version, whether it is done by accident or by a writer:

- deleting or editing a draft;
- a stage ID;
- an edited release;
- a missing workflow artifact.

Evidence that cannot be read refuses, so releases fail closed. If a writer deletes a finished
release (§17), its version is unresolved again. That stops releases until the maintainer records
the version `unavailable` (below). It can never let a release through.

**The records are checked again on every run**, against npm and GitHub:

- an `abandoned` version must have no package on npm. If one appears later, for example a
  submission that was approved after all, the planner refuses. It refuses until the record says
  `withdrawn` and the procedure below is complete;
- a `withdrawn` version's public packages must be deprecated, and no dist-tag other than
  `ekklesia-staging` may name it;
- a version can't be both finished and recorded.

The workflow cannot list pending staged submissions: OIDC can't (§5). Only the maintainer, signed
in to npm, sees them. That is why only the maintainer resolves a version, and why the record states
that each of its pending submissions was rejected.

**Attended recovery of a release that cannot be completed.** Some versions can never be finished by
resuming (§9):

- a public version whose provenance is invalid or missing (§6);
- a public version whose bytes differ from the seal;
- a train the maintainer decides not to finish before it is authorized, for example because a
  defect is found during approval.

Each is resolved with this procedure. It is documented in `docs/development/releases.md`.

1. **Stop.** Do not run the release again. Until a run passes `verify` and `authorize`, no dist-tag
   moves to the version and its GitHub release is never published.
2. **Reject what is pending.** Signed in to npm with 2FA, list the version's pending submissions
   (`npm stage list`, or `scripts/inspect-staged.ts`, which never approves or rejects). Reject each
   one, so nothing more of the version becomes public later.
3. **Deprecate what is public.** Deprecate each of the version's public packages with the
   maintainer's own login, as "withdrawn: v<version> was not completed; use a later release".
   Deprecation has no OIDC path.

   Nothing is unpublished, overwritten or deleted, on npm or on GitHub. The tag and the release
   branch stay.
4. **Record it.** Open a pull request adding one line, `<version> abandoned|withdrawn <date>
   <reason>`:
   - `abandoned` only when no package of the version is public;
   - `withdrawn` otherwise.

   The maintainer reviews and merges it.
5. **Remove the draft.** Run the workflow with the `abandon` input for the version. The job:
   - refuses unless the record is on `main` and agrees with npm;
   - deletes the draft;
   - lists any stage IDs still recorded on the draft.

   The version is spent.
6. **Fix forward.** The fix ships in the next version, which `plan` now allows.

**A version whose authorization verifies is never withdrawn.** Its authorization is permanent, so
it is finished by resuming, or recorded `unavailable` when it can no longer be published (below).
The `abandon` job refuses to resolve a version as `abandoned` or `withdrawn` when the draft,
GitHub's attestation store or the copy kept beyond Write's reach holds an authorization for it. The
record states that none was signed, which the stopped run shows.

**One authorization per version** (maintainer review, 2026-12-04). Once `authorize` has signed a
version's release authorization, that version's composition is fixed: the release manifest and the
assets the authorization names, byte for byte.

- `authorize` never signs a second authorization for the version.
- `finalize` publishes only that manifest and those assets.
- A later run whose artifacts differ is refused, for example when an asset can no longer be rebuilt
  byte for byte. A re-run's own release manifest always differs, because it names its own run, so a
  run after authorization publishes the authorized manifest, never its own.

The version is therefore never replaced silently with other artifacts. That needs evidence of the
authorization that outlasts anything Write can delete:

- the bundle on the draft or the release, which Write can delete (§17);
- GitHub's attestation store, from which GitHub lets attestations be deleted. GitHub does not
  document which role may;
- Sigstore's transparency log, which keeps the entry for good but is not where the statement is
  read from.

So R6 keeps a copy of each authorization where Write cannot delete it, before `finalize` changes
anything, and `authorize` and `finalize` read that copy first. R6 establishes which role can delete
a repository's attestations. If only an admin can, GitHub's attestation store is that copy.
Otherwise `finalize` first stores the bundle under a ref that only the release App may create and
nobody may update or delete, like the release branch (§4).

**An authorized version that can no longer be published is recorded `unavailable`.** Two cases
arise:

- **Its published release was deleted** (§17). GitHub never lets the tag name of a deleted
  immutable release be used again, so no release can be published for the version, with the
  original assets or any others.
- **It was authorized but never published,** and its authorized assets are lost and cannot be
  rebuilt byte for byte.

Resuming cannot finish either one, and withdrawing it would deny an authorization that verifies.
The maintainer resolves it instead:

1. **Get a copy of the authorization.** Take the bundle from wherever a copy is kept: the copy R6
   keeps, GitHub's attestation store, or a copy an installation or the maintainer kept. A Sigstore
   bundle verifies on its own, so a copy is as good as the original.
2. **Record it.** Open a pull request that adds two things:
   - one line in `.github/unfinished-releases.txt`, `<version> unavailable <date>
     sha256:<release manifest digest> <reason>`;
   - the bundle, as `.github/release-authorizations/v<version>.sigstore.json`.

   Both paths are the maintainer's as code owner, so the maintainer reviews and merges it. On
   `main`, the bundle keeps the authorization for good, wherever else it is deleted.
3. **Remove a leftover draft.** If a draft is left, run the workflow with the `abandon` input. For
   an `unavailable` record it checks the record as below, then deletes the draft and nothing else.
4. **Fix forward.** Nothing is unpublished, deprecated, signed again or tagged again. The next
   version ships as usual and moves the dist-tags forward (§7).

Every run checks an `unavailable` record against the evidence, as it checks the others:

- The bundle on `main` verifies with the pinned verifier, as an installer verifies an
  authorization (§18). Only the checks that need a published release are left out.
- It authorizes the recorded release manifest digest, and the packages it names are the recorded
  version.
- Each of the version's packages on npm has the sha512 the authorization names.
- No published release names the tag. If one appears, the planner refuses until the maintainer has
  looked at it: no run makes one, and one that Write published counts only if it carries the
  authorized manifest and assets (§17). Then the version is finished and the record is removed.

What the record means:

- **The version is resolved and spent.** It no longer stops other versions. `plan`, `record`,
  `authorize` and `finalize` refuse it, so no run ever makes another composition of it.
- **Its authorization is unchanged.** It is never revoked, signed again or replaced. Its bundle on
  `main` stays verifiable, and its entry stays in Sigstore's log.
- **npm is untouched.** The packages are the authorized ones, so they are not deprecated, and no
  dist-tag moves back.
- **No installer can install the version,** because §18 requires a published, immutable release.
  Installations already on it keep running and upgrade to a later release as usual. Reinstalling
  that exact version is not possible.

If no copy of the bundle verifies, the version cannot be shown to have been authorized. It is then
resolved as `withdrawn`, like any other. R6's copy means a writer cannot bring that about.

**A withdrawn version can never be installed by an installer.** Installers require a published,
immutable release whose authorization verifies (§18), and none is ever made for a withdrawn
version. Anyone who installs one of its packages from npm by exact version sees the deprecation.

## Consequences

- The first real publication proves the bootstrap path and staged provenance, but not OIDC trusted
  publishing. The release after it proves that, and the trusted publishers are enrolled just before
  it.
- A tag can exist before its packages are public. A version can therefore be spent by a run that
  never publishes, as `v0.2.7` was. That is the price of finding permission problems before npm.
- Creating the tag and the release branch early makes the tagged source public at once, before any
  package or release exists. Nothing in a release commit may be secret.
- npm approval makes each approved version publicly installable by its exact version before
  `finalize` runs. The pipeline cannot publish nine packages atomically: a train can be partly
  public, and is then finished by resuming, never by unpublishing.
- Approval is attended work: the maintainer compares the digests and approves with 2FA, possibly
  after the run has stopped waiting. A second run finishes the release.
- Each release App's private key is a long-lived secret. It is held only by its repository's
  `release` environment and rotated by the maintainer. Each App holds `contents: write` on its own
  repository only.
- While no full release exists, a bare `pnpm add` of a package gets npm's deprecated placeholder,
  and a bare `npm install` gets the newest pre-release (§7, option A). An exact version, `@next`
  and a range get the pre-release.
- A version the maintainer withdraws stays public on npm, deprecated, and is never released on
  GitHub (§20). Nothing is unpublished.
- An authorized version whose release is deleted, or that can no longer be published with its
  authorized assets, is recorded `unavailable` (§20). It stays authorized and spent, its npm
  packages stay as they are, and no installer can install it again. Installations move to the next
  release.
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
