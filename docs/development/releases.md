# Releases and the public package train

Publishing is enabled
([ADR 0108 §16](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)):
the release tool speaks GitHub's release API and npm's staged publishing, with the release App's
token, the `release` environment, the pinned npm, the read-only `verify` job, and the `authorize` job
that signs each release's authorization, once per version, with a copy kept beyond Write's reach
([One authorization per version](#one-authorization-per-version)). The installer requires that
authorization before it runs any release code
([Verifying a release authorization](#verifying-a-release-authorization)). Versions continue from the
releases made on Gitea, recorded in `.github/earlier-releases.txt`, which the release tool reads; the
first release is 0.2.11, and the 0.3.0 gates are unchanged.

An Ekklesia platform release is one version. The platform image, the private workspace packages,
and the public `@ekklesia/*` module-development packages all carry it. This page covers the order a
release happens in and the public package train
([ADR 0053](../architecture/decisions/0053-standalone-module-development-packages.md)): how its
artifacts are produced, what proves them, and how exactly those artifacts are published.

> **The packages are publicly readable, on purpose**
> ([ADR 0054](../architecture/decisions/0054-public-package-reads-before-launch.md)). Anyone can
> search, read, and install `@ekklesia/*` from the registry with no account and no token, like any
> public npm package. That is not a public launch: Ekklesia's source is already publicly readable,
> and the project is simply not promoted yet. Only **publishing** is restricted, to one manual,
> authenticated workflow. Before 1.0, the APIs may change between versions under the project's
> SemVer policy: a 0.x minor version may break them.

## Releasing a version

A release is **one workflow run**, plus your approval on npm. There is no version pull request, no
editing of nine package versions, and no tag to make by hand
([ADR 0070](../architecture/decisions/0070-one-workflow-releases.md)).

1. Open **Actions → Release Ekklesia → Run workflow**, on `main`.
2. Enter the **Version**: the next release of `main`'s line, such as `0.2.11` (no `v`).
3. Optionally enter a **Title** and **Notes** ([Release notes](#release-notes)). Leave **Pre-release**
   ticked before 1.0.
4. First, tick **Dry run** and run it. It checks everything and builds and proves the packages, and
   changes nothing: no branch, tag, release, package, or commit. It runs only `prepare` and never
   holds a credential, so the jobs after it are proven by `pnpm test:release-automation` on every
   change, and by the real run. Its summary names the **source commit**: the commit of `main` it
   checked, which a release of the version is made from.
5. For the release itself, leave **Dry run** unticked and enter that commit, all 40 characters, as
   **Source commit**. The run releases exactly that commit or refuses: `prepare` checks it before
   anything is installed, and `publish` checks it again, from the run's own inputs, against the
   release commit's own parent as Git reads it, before it writes anything. If `main` has moved since the dry run, the run refuses instead of releasing a commit the
   dry run did not check: run a new dry run and use the commit its summary names. The real run
   repeats every check and build the dry run made, on that same commit. Leave **Abandon** unticked.
   Nothing overrides the first-party module check ([First-party modules](#first-party-modules)).
6. Run it. Once the release is recorded and its packages are staged, the `publish` job finishes and
   the `approval` job waits for you, for up to 15 minutes. The table of packages to approve is in
   `publish`'s summary on the run's page, in any browser, a phone's included: GitHub shows a job's
   summary once that job has finished, so it is there before you approve anything. Inspect the nine
   staged packages against it ([Inspecting staged packages](#inspecting-staged-packages)), then
   approve them on npmjs.com, signed in with two-factor authentication. The run then verifies them,
   moves `latest` (`next` for a pre-release), and publishes the release. If the wait ends first,
   approve the rest, then re-run the run's failed jobs: the wait resumes from the evidence the run
   kept ([When a release fails](#when-a-release-fails)).
7. When it is green, the release is done and verified: read its last step for the release URL.
   Nothing follows: `main` is not changed, and no pull request is opened.

Both you and anyone who re-runs a job must be listed in
[`.github/release-maintainers.txt`](../../.github/release-maintainers.txt), and the tip of `main` must
have passed every check `main`'s rules require; the workflow refuses otherwise, with the reason, before
it changes anything. A check counts only when GitHub Actions reported it for a push run of
`.github/workflows/ci.yml` on `main` (ADR 0108 §3): a check of the same name from another app or
workflow is never counted. "Passed" means that commit's own push run, **or**, for a merge whose files
are byte-identical to the pull request that was merged, that pull request's own run, so you can
release right after merging without waiting for the second run
([ADR 0071](../architecture/decisions/0071-release-accepts-the-merged-pull-requests-ci.md)). A failed
push run is never overridden, and a pull request that was behind `main` needs the push run.

A pull request's run tests GitHub's merge of its head into `main` as `main` stood when the run
started, not the head itself, and GitHub never says which commit that was (#207). So the pull
request's run counts only when GitHub's own records show its files were the head's: `main` moved to
the released commit from a commit the head contains; the pull request is from a branch of this
repository into `main`, nothing else was opened from that branch and it was not retargeted after the
head arrived, and `main` was never rewritten since (the same records the merge queue's check reads,
ADR 0120); and the run counted is the newest pull request run on the head started before `main` moved,
judged on its own, and started after GitHub's first record of the head on its branch, since the
records show nothing about earlier runs. When any of that cannot be shown, the plan says why and the push run is required.
A run that is refused or fails before **Record** leaves nothing behind, so fix the cause and run it
again with the same version.

Releases happen one at a time. A version is **unresolved** from the moment its tag or release branch
exists, or any of its packages is on npm, until it is finished or you resolve it in
`.github/unfinished-releases.txt`. While another version is unresolved, a new one is refused.
Whether a draft release exists decides nothing
([A release that cannot be completed](#a-release-that-cannot-be-completed)).

A version is **finished** when an installer would accept its release, checked as `ekklesia-install`
checks it
([ADR 0108 §20](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)):

- its GitHub release is published and immutable;
- its release manifest and its authorization, downloaded as anyone downloads them, are the files the
  release lists, and the authorization verifies over the manifest with the pinned verifier;
- its tag and `release/v<version>` are both at the release commit the authorization names, whose only
  parent is the base it names, and that base is in `main`'s history.

Every run that plans or records a version checks every other published release this way. A published
release that fails any check finishes nothing, and the run says why, for example a draft someone with
Write published before `finalize` did. A release whose check could not run, for example because a file
could not be downloaded, finishes nothing either, until a run can check it.

### What it does

| Job | Step | What happens |
| --- | --- | --- |
| `prepare` (read-only, no secret) | Check the release is allowed | Both actors, `main`, the version (in `main`'s development line, and the next release of that line after every tag, every release made before the move to GitHub, and every published version), existing tags, releases, branches and packages, one release at a time, and CI on `main`'s tip, by identity |
| | Make the release commit | `main`'s tip plus the version edit and **nothing else**, locally |
| | Check out, install, verify | `pnpm install --frozen-lockfile` and `pnpm verify` on that commit |
| | Check every first-party module admits the version | Each module in `.github/first-party-modules.txt`: its latest release's `compatibility.platform` must admit the version, or the release is refused ([below](#first-party-modules)) |
| | Build, reproduce, and consume the train | The package gate ([below](#proving-the-artifacts)), from that commit |
| | Seal | Writes the release manifest ([below](#the-release-manifest-of-a-release)); its SHA-256 is a job output |
| `publish` (`release` environment) | Check who started this attempt | Both actors again, before any credential is used |
| | Check what the earlier jobs handed on | Every file of the artifact against the release manifest `prepare` sealed |
| | Fetch the pinned npm, mint the App's token | npm 11.21.3, checked against its published sha512; the release App's one-hour token, for this repository's contents only |
| | Record | Checks the artifact against `prepare`'s outputs, `main` and every earlier release, then creates the complete **draft** release, `release/v<version>`, and the tag `v<version>`, before anything reaches npm |
| | Stage, keep the evidence | Stages the nine packages on npm; nothing is public. What was staged is kept in the draft, and the table of packages to approve goes to the job's summary. A run whose commit is not the release's base stages nothing, because npm's provenance names the run's commit. The job then finishes, so its summary is on the run's page before you approve |
| `approval` (`release` environment; the App's token only: no npm credential, no ID token) | Wait for approval | Restores the evidence the run kept, then waits while you approve the packages on npm, which it reads anonymously. Each approved version is public from that moment. The evidence is kept in the draft and handed on, with its SHA-256 |
| `verify` (read-only, no secret, no ID token) | Verify the published packages and their provenance | Every package byte for byte, anonymously, then its npm provenance ([below](#provenance-verification)). Hands both records on, with their SHA-256s |
| `authorize` (`release` environment; no App token, no npm) | Check what the earlier jobs handed on | The artifact, the staging evidence and both records, each at the SHA-256 the job that wrote it reported |
| | Look for an earlier authorization | The copy kept beyond Write's reach, then GitHub's attestation store. One for exactly this release is handed on; any other refuses ([below](#one-authorization-per-version)) |
| | Sign the release authorization | Only when there is none: `actions/attest` signs the statement over the release manifest, every other asset and `verify`'s results ([The release authorization](#the-release-authorization)) |
| | Verify it as an installer does | The pinned verifier, with every file the release will carry. Hands the bundle on, with its SHA-256 |
| `finalize` (`release` environment) | Check what the earlier jobs handed on | The artifact, the staging evidence, both records and the authorization, each at the SHA-256 the job that wrote it reported |
| | Keep the authorization beyond Write's reach | Before anything moves: the bundle and every file it covers on `release-authorization/v<version>`, refused unless the rules protect it ([below](#one-authorization-per-version)) |
| | Promote | Moves one dist-tag forward only: `latest` for a release, `next` for a pre-release |
| | Publish the release | Reads the kept copy, checks every package and asset again, attaches exactly the files the authorization covers and its bundle, publishes the release, and reads it back, anonymously, until it is public, immutable and complete |

The version is set in the root and every platform package, and in the standalone fixture's
`@ekklesia/*` ranges and exact `module-pack` pin: eighteen files, the release commit's only change.
Nothing is written to `main`, and nothing follows the release.

### What becomes public, and when

A release is not atomic, and the workflow does not pretend it is:

- **The tag makes the source public first.** **Record** creates `release/v<version>` and the tag before
  anything reaches npm, so the release commit's source is public from then on, even if the release is
  later abandoned. It is `main`'s source plus the version edit, which is already public.
- **Each package is public from its approval.** npm publishes each staged version when you approve
  it, before the workflow verifies the train or publishes the release. Nine packages are never
  published in one step: an install in between can see some of the new versions and not others. The
  `latest` dist-tag (`next` for a pre-release) moves only after all nine verify, so an install of
  `@ekklesia/*` by that tag keeps resolving the previous version until then. A range, such as
  `^0.2.11`, selects each newly approved version at once, wherever the tags are.
- **The release becomes public last,** immutable, once everything verified. Before then it is a draft
  that only writers can see.

### The release manifest of a release

`ekklesia-release-manifest.json` is what `prepare` sealed and the release carries. It names the
repository, version, tag, release branch, the release commit and its base, the run that sealed it,
whether it is a **pre-release**, the SHA-256 of every train file, every package's `sha512`, the
container images the deploy files pin by digest, and `main`'s rules and the CI evidence it was checked
against. Every later job checks its artifact against the manifest's SHA-256 from `prepare`'s outputs.

The pre-release classification is the manifest's: the published release and npm's tags follow it,
never the run's inputs or a later edit of the release on GitHub. A pre-release moves `next` and never
holds `latest`, which npm's deprecated placeholder keeps until the first full release
([ADR 0108 §7](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md),
option A). A new run of a recorded release seals
its own manifest; while the release is a draft it replaces the earlier run's only when both describe
exactly the same release (version, commits, classification, files, packages and images), and is
refused otherwise.

#### What a release states about being updated to

[`deploy/dashboard-update.json`](../../deploy/dashboard-update.json) states what an update *to* this
version needs ([ADR 0152 §14](../architecture/decisions/0152-the-platform-is-updated-from-the-dashboard.md)).
`prepare` seals it into the release manifest as `update`, and an installed release believes only the
verified manifest. `parseUpdateFacts` in `deploy/scripts/release-authorization.mjs` is its one definition.

| Field | States |
| --- | --- |
| `from` | The versions whose Dashboard may update to this one. Only a version from which this release's own CI made the update **and** undid it, on real installations. With none, only the terminal installs it |
| `attended` | What an update to it does that can't be taken back, or that needs a person at the server: one plain sentence each, which the owner reads. With any, only the terminal's attended upgrade installs it |
| `previousImagesOpen` | `postgres` or `object-storage`, when that image changed and CI showed, with the undone update, that the previous image opens what the new one wrote. An installed release whose image differs from this one's needs it here |

A release that states nothing, or in a way the installed release doesn't know, is installed with the
terminal's attended upgrade, whose undoing is the attended rollback. Add a version to `from` in the pull
request whose CI proves it, never ahead of it.

### The release authorization

A release is authentic only when its workflow's `authorize` job signed its **release authorization**
([ADR 0108 §18](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md),
§19 requirement 4), after `verify` passed. It is the only statement an installer, and the
module-ranges gate for a first-party module, accepts as the authority for a release. npm's
provenance, GitHub's build provenance and GitHub's own release attestation are refused in its place.
[`deploy/scripts/release-authorization.mjs`](../../deploy/scripts/release-authorization.mjs) is its
one definition: `authorize` builds it with `authorizationStatement`, and every verifier checks it
with `verifyReleaseAuthorization`.

- It is an in-toto v1 statement of the predicate type
  `https://github.com/ZayinSoftware/Ekklesia/release-authorization/v1`, used for nothing else. It is
  signed through Sigstore's public-good instance with the `authorize` job's GitHub Actions identity
  and recorded in its transparency log. The release carries the Sigstore bundle as an asset, so
  verifying it needs no GitHub sign-in.
- Its **subjects** are the release manifest and every other release asset it covers, each by name and
  SHA-256, and never the bundle itself.
- Its **predicate**:

```json
{
  "releaseAuthorization": 1,
  "repository": "ZayinSoftware/Ekklesia",
  "version": "0.2.11",
  "tag": "v0.2.11",
  "commit": "<release commit>",
  "base": "<base commit>",
  "prerelease": false,
  "manifest": { "name": "ekklesia-release-manifest.json", "sha256": "<hex>" },
  "assets": [{ "name": "SHA256SUMS", "sha256": "<hex>" }],
  "packages": [
    {
      "name": "@ekklesia/contracts",
      "version": "0.2.11",
      "integrity": "sha512-<base64>",
      "provenance": { "bundleSha256": "<hex>", "transparencyLogIndex": "<index>" }
    }
  ],
  "verification": [
    { "check": "published-bytes", "result": "pass" },
    { "check": "npm-provenance", "result": "pass" },
    { "check": "npm-audit-signatures", "result": "pass" }
  ],
  "run": { "id": "<run id>", "attempt": "<attempt>" }
}
```

| Field | What it binds |
| --- | --- |
| `repository`, `version`, `tag`, `commit`, `base`, `prerelease` | The release, exactly as its manifest states it: the composition and the pre-release classification |
| `manifest` | The release manifest, by name and SHA-256 |
| `assets` | Every other asset the authorization covers, by name and SHA-256, sorted by name: each asset the manifest seals, and the evidence files. Never the manifest or the bundle |
| `packages` | The publication evidence: the manifest's packages in its order, each with the SHA-256 of its npm provenance bundle and that bundle's transparency log index ([Provenance verification](#provenance-verification)). For Ekklesia, exactly the nine public packages (ADR 0053), each once |
| `verification` | Every `verify` result, each once, by name. All must be `pass`, and every check the repository requires must be there (below) |
| `run` | The run that signed it, which its certificate also names |

A first-party module's release authorization has the same type and predicate, and its signer
identity tells them apart: its own repository's `release.yml` on its `main`. Its release manifest
carries the fields the verifier reads, with the same meaning as Core's: `releaseManifest`,
`repository`, `version`, `tag`, `commit`, `base`, `prerelease`, `assets`, `packages` and `main`. It
publishes nothing to npm, so its `packages` must be empty, and `verification` names its own checks.

The checks each repository's authorization must record, each a pass, are pinned in the verifier
with its identity. A repository whose checks are not defined there authorizes nothing.

| Repository | Required checks |
| --- | --- |
| `ZayinSoftware/Ekklesia` | `published-bytes` (npm serves the sealed bytes), `npm-provenance` (each package's provenance, [Provenance verification](#provenance-verification)), `npm-audit-signatures` |
| Each first-party module: `ZayinSoftware/Signage`, `ZayinSoftware/Announcements`, `ZayinSoftware/Calendar` | `release-commit` (its pull request gate, on the release commit), `module-package` (the package validates and names the version and release commit), `integration` (installed and run in the pinned Ekklesia), `corresponding-source` (built and verified), `published-bytes` (the draft holds exactly the sealed files) |

A module's release workflow records these when it signs its own authorization (ADR 0108 §14).
Renaming one is a change to every installer that verifies a module, so a check is only ever added.

### One authorization per version

Once `authorize` signs a version's release authorization, that version's composition is fixed: the
release manifest and the files the authorization names, byte for byte
([ADR 0108 §20](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)).

- **`authorize` never signs a second one.** Before signing, `release.ts authorization find` reads the
  version's kept copy (below), then GitHub's attestation store, by the SHA-256 of the release manifest
  and of every sealed file. Every authorization of a version covers the nine packages' bytes, which
  npm never changes once one is public, so the store finds one whichever run signed it. One that
  covers exactly this run's files is handed on, and nothing is signed. One for another release
  manifest, or for other files, refuses. So does a kept copy that holds no authorization of the
  version. What it hands on, signed now or found, is verified with the pinned verifier before
  `finalize` receives it.
- **A copy beyond Write's reach.** GitHub's REST API deletes attestations with the Attestations
  permission, and GitHub documents no role that alone may, so the attestation store is not that
  copy. Before it changes anything, `finalize` runs `release.ts authorization keep`: the bundle and
  every file it covers go into one commit with no parent on the branch
  `release-authorization/v<version>`, which only the release App may create and nobody, the App
  included, may update or delete. It refuses unless the rulesets a repository administrator verified
  ([Verifying the rulesets](#verifying-the-rulesets)) still say so, none of them changed since: a
  creation rule whose only bypass actor is the release App, and update and deletion rules with no
  bypass at all, which GitHub also reports the App's own token can never bypass. A copy already
  there must hold exactly these files. `authorize` and `finalize` read it first, and **Publish the
  release** publishes nothing unless it is there and matches.
- **The release carries exactly what was authorized,** and the bundle as
  `ekklesia-release-authorization.sigstore.json`. A file on the draft with other bytes, the staging
  evidence included, is refused rather than published or replaced.
- **The draft's release manifest is never replaced once authorized.** A later run's own release
  manifest names its own run and its records were written at another time, so neither is ever
  published for an authorized version.

So once a run is authorized, finish it by **re-running that run's failed jobs**: the rerun keeps the
run's artifacts, finds its authorization and hands it on. Once `finalize` has kept the authorization,
**a new run** of the version finishes it too, and publishes the kept release, not its own:

- **Record** checks that the kept release manifest describes exactly this run's release (the same
  version, commit, classification, files and packages) and puts it on the draft in place of any
  other.
- **Restore the staging evidence** takes the kept evidence, whatever the draft holds, and
  **Keep the staging evidence** never replaces it.
- `authorize` hands on the kept authorization, and `finalize` publishes the kept manifest, the kept
  evidence and records, the sealed files (which must be this run's byte for byte) and the bundle.

A new run is refused while the authorization is signed but not yet kept, because the records it
signed are only the signing run's. If that run can no longer be re-run, the version is resolved as
`unavailable` ([below](#an-authorized-release-that-is-gone)).

### Verifying a release authorization

The verifier is the GitHub CLI's `gh attestation verify`, one pinned version (ADR 0108 §18, D16).
Each archive is pinned by SHA-256, taken from that release's checksums file and checked against the
archive. A new version is a reviewed change to `main`, here and in `release-authorization.mjs`:

| Platform | Archive | SHA-256 |
| --- | --- | --- |
| Linux x86-64 | `gh_2.105.0_linux_amd64.tar.gz` | `79e7ab5db738c48777b696e374f8b428f0647debfb424f44d2f426370407fe2f` |
| Linux Arm64 | `gh_2.105.0_linux_arm64.tar.gz` | `b1278c75107423d818f1937fd92cafc9e5e9b606631568f68d7fb816f5885a02` |

```bash
node deploy/scripts/release-authorization.mjs acquire <archive file>
node deploy/scripts/release-authorization.mjs ensure <verifier directory> [<CA file>]
node deploy/scripts/release-authorization.mjs verify --verifier <archive> \
  --trust-state <directory kept between runs> --repository ZayinSoftware/Ekklesia \
  --version 0.2.11 --manifest ekklesia-release-manifest.json \
  --bundle ekklesia-release-authorization.sigstore.json [--asset <file the caller uses>]...
node deploy/scripts/release-authorization.mjs release --verifier <archive> \
  --trust-state <directory kept between runs> --repository ZayinSoftware/Ekklesia \
  --version 0.2.11 --out <new, empty directory> [--ca <CA file>] [--asset <release asset>]...
```

`acquire` downloads this machine's archive from the GitHub CLI's release, through GitHub's fixed
release origins only (§11), and writes it to the file it is given only if its SHA-256 is the pinned
one. The release workflow runs it. `ensure` keeps the archive in the verifier directory, for an
installer: one already there is kept if its SHA-256 is the pinned one; otherwise it is downloaded as
`acquire` downloads it and moved into place only if its SHA-256 is the pinned one. Both print the
archive's file name. `verify` checks the archive against its pin again before every use,
unpacks it into a private directory, and runs it with `--bundle`, so no GitHub sign-in is used.

`release` is what the installer runs, for Core and for a first-party module alike. It reads the
release from `https://api.github.com/repos/<repository>/releases/tags/v<version>`, anonymously, at
most 1 MiB, and refuses it unless it is published and immutable, with the manifest, the bundle and
each named asset listed exactly once, uploaded, with GitHub's SHA-256 and within its limit (1 MiB
for the manifest, the bundle's own, 256 MiB for an asset). A draft is invisible to it, and GitHub's
editable pre-release flag is never read. It downloads each file only from
`https://github.com/<repository>/releases/download/v<version>/<file>`, following one redirect to
GitHub's asset hosts, into the output directory, and refuses a file whose SHA-256 is not the one
GitHub listed. Then it runs `verify` on them, and prints the same lines with an `asset=<name>
<SHA-256>` line for each named asset. A stale or failed read is refused, never retried. `--ca`
replaces the system's CAs, for a GitHub reached through a private CA; verification stays on.

Every item must hold, or `verify` refuses:

1. **Signature.** gh verifies the bundle against Sigstore's public-good trust root: the certificate
   chain and its certificate timestamp, the transparency log entry and its signed time, and the
   statement's signature. The certificate must be issued by Sigstore's public-good authority, and
   its time must come from the transparency log.
2. **Signer.** From the certificate gh verified, never from the predicate: issuer
   `https://token.actions.githubusercontent.com`; signer and build workflow
   `<repository>/.github/workflows/release.yml@refs/heads/main`, both at the manifest's base commit;
   source repository by name and by its numeric repository and owner IDs; source ref
   `refs/heads/main` and source commit equal to the base commit; trigger `workflow_dispatch`; a
   GitHub-hosted runner; and a run of that repository. gh checks most of them by its flags, and the
   verifier checks the rest. The repositories and their IDs are pinned in the verifier: Ekklesia
   and each module in [`.github/first-party-modules.txt`](../../.github/first-party-modules.txt).
3. **Statement.** gh accepts only the release authorization's predicate type, and only a statement
   whose subjects include the manifest's SHA-256. The subjects must be exactly the manifest and the
   assets the predicate lists.
4. **Agreement.** The predicate must agree with the verified manifest: the same version, tag,
   commits, classification and manifest digest; every asset the manifest seals, at the same SHA-256;
   exactly the packages the repository publishes, each once (Ekklesia's nine, none for a module),
   each with its provenance; every `verify` result a pass, with every check the repository requires
   present (above); and the run its certificate names. Every file the caller uses (`--asset`) must be listed at the
   SHA-256 it read. The manifest must be for the requested version, and record `main`'s protection
   and CI evidence.

The manifest and the bundle are each read once, and gh verifies a private copy of those bytes, so
what was judged is what was verified. On success it prints what the verified release is
(`name=value` lines: the repository, version, tag, commit, base commit, classification, manifest
SHA-256 and the signing run, then `asset=<name> <SHA-256>` for each file the caller uses, as it was
verified) and exits 0. A caller uses a file only with that SHA-256. A
caller still checks what only it can: that the tag, the release branch and its checkout name the
release commit, whose only parent is the base commit, in `main`'s history. On a refusal it prints
`release-authorization: <CODE>` and the reasons, never a path or gh's own output, and exits 1 (64 for
a usage error). `release` refuses as `verify` does, and with `RELEASE_NOT_FOUND`,
`RELEASE_IS_DRAFT`, `RELEASE_NOT_IMMUTABLE`, `ASSET_MISSING`, `ASSET_DUPLICATED`,
`ASSET_INCOMPLETE`, `ASSET_UNDIGESTED`, `TOO_LARGE`, `ASSET_DIGEST_MISMATCH`,
`TLS_VERIFICATION_FAILED` or `RATE_LIMITED` for the release it read, each naming the asset where
there is one.

**Its trust root** is Sigstore's public-good root. The pinned gh embeds the bootstrap root, so that
root is authenticated by the archive's SHA-256. gh renews it through TUF from
`tuf-repo-cdn.sigstore.dev`, where each new root must be signed by a threshold of the previous root's
keys and expired metadata is refused, into `--trust-state`. Keep that directory with the
installation, so the next run renews from the last trusted root. gh reaches no other host: every
other connection it would open goes to a proxy that does not exist. For that one connection it gets
Node's list of public certificate authorities, because the image that the installer runs it in holds
none for the system. A renewal that fails or cannot be verified refuses (`TRUST_ROOT_UNAVAILABLE`).
There is no option to supply another root, skip a check or name another identity.

The verifier is never code from the release it verifies: the installed release's copy checks an
upgrade, and a first install uses `main`'s, through `ekklesia-install verify-release`, which checks the
release's tag out only once it verified
([deploy/README.md, "Before a first install"](../../deploy/README.md#before-a-first-install)).
`pnpm test:release-authorization` proves it with the real pinned gh against bundles signed by a test
Sigstore instance, which only the test's own copy of the verifier trusts; the shipped verifier is
shown to refuse the same bundles.

### Where versions come from

([ADR 0082](../architecture/decisions/0082-versions-come-from-releases-not-main.md))

| Concept | Where it lives | Who sets it |
| --- | --- | --- |
| **Released versions** | Release tags `v<version>` and their `release/v<version>` branches, published GitHub releases, the registry's package versions, and [`.github/earlier-releases.txt`](../../.github/earlier-releases.txt): the releases made before the move to GitHub, whose tags are not here | Only the release workflow; the earlier-releases file by a reviewed change |
| **What a release is** | The release commit: `main`'s tip plus the version edit, under the tag. Its packages, manifests, and image state the exact version | The workflow, from the version it was given |
| **What `main` states** | `<line>.0-development` in every versioned file (today `0.2.0-development`): the line it is developed in, never a release | A reviewed pull request, only when a new minor line starts (`pnpm release:set-line 0.3`) |
| **A development build** | That development version plus its Git revision, shown as `0.2.0-development+<revision>` by `pnpm doctor` | The build: the checkout's commit, or the image's `REVISION` build argument |
| **What a development build is checked as** | `DEVELOPMENT_COMPATIBILITY_TARGET` (today `0.2.15`): the release whose capabilities it provides | A reviewed change adding those capabilities, or one after the release that carries them; `pnpm release:set-line` with the line |

The workflow finds the latest release from the tags, the earlier-releases file and the registry, never
from `main`'s files, and never with `git describe` (release tags are on release commits, which are not
in `main`'s history). A version that was ever tagged, released before the move, or published is never
used again, even if its release was abandoned or withdrawn. Nothing reads GitHub at run time: a running platform
knows its version from its own files.

**Module compatibility in a development build.** A development version is not a release, so a
module's `compatibility.platform` and `compatibility.moduleSdk` are checked against the development
build's explicit **compatibility target**, `DEVELOPMENT_COMPATIBILITY_TARGET` in
`packages/contracts/src/versions.ts` (today `0.2.15`): the release whose capabilities this source is
known to provide. A `0.2.0-development` build runs Signage (`>=0.2.10 <0.3.0`) and the template
(`>=0.2.15 <0.3.0`), and refuses a module that needs `>=0.2.99 <0.3.0`, `>=0.2.16`, or `^0.3.0`. Raise the
target in the reviewed change that adds the capabilities a later release will carry. **When a release is
published and the target still names an earlier one, raise it to that release** in a pull request of its
own: `main` has everything in it, and until then refuses the modules that start there (#397). It must stay
a release of the development line (`pnpm release:set-line` moves it to `<line>.0`), and without a valid
one a development build accepts no module. A release is always checked as its own exact version. Where CI must test one exact release, it gives the build that version explicitly: the release
gate (the release commit), and the deploy smoke (`smoke_platform_version`: the next release of `main`'s
line, read from the tags).

### First-party modules

A platform release must not strand an installed first-party module (#153). An installed module whose
`compatibility.platform` excludes the running platform is refused at discovery, and the platform
then refuses to start: disabling the module does not help, because compatibility is checked before
enablement (ADR 0028). Before 1.0 a new minor is a breaking release, so a range written for the
current line, such as Signage 0.3.0's `>=0.2.10 <0.3.0`, excludes the next minor (`0.3.0`).

So the workflow checks every module listed in
[`.github/first-party-modules.txt`](../../.github/first-party-modules.txt) before anything is recorded,
reading the module's releases anonymously (ADR 0108 §12):

- Its **latest release** is the highest `MAJOR.MINOR.PATCH`, never the most recently published one,
  and never a draft.
- A **GitHub release** of the module counts only once its release authorization is verified, exactly
  as an installer verifies it ([Verifying a release authorization](#verifying-a-release-authorization)):
  read from GitHub's fixed origins, published and immutable, signed by the module's own
  `release.yml` on its `main` with the identity and checks pinned for its repository, and covering
  its one Module Package (`<id>-<version>-<target>.tar.gz`) at the SHA-256 that was read. Its range
  is then read from `<id>/ekklesia.module.json` inside those verified bytes, never from release
  metadata (`scripts/release-module-verifier.ts`). The pinned verifier and Sigstore's trust state are
  kept in a private directory of the run's own, and fetched only when a module has a GitHub release
  to verify. A release that does not verify, at or above the reviewed record, stops the gate with its
  reason: it is neither trusted nor skipped.
- A module whose latest release was made **before the move to GitHub** is described by a reviewed
  record in [`.github/first-party-module-releases.json`](../../.github/first-party-module-releases.json):
  the module's version, its compatibility ranges, its manifest's SHA-256, and where and when the
  manifest was checked. It is used only while it is higher than every GitHub release of the module. A
  verified release of the same version with another manifest, or two records of one version, is
  refused.
- A module that has **made no release yet** is named under `unreleased` in the same file (ADR 0141). It
  passes only while the repository is the one the verifier pins by its numeric IDs, GitHub lists no
  published release of it under any tag, and it holds no `v*` tag, `release/v*` branch or
  `release-authorization/v*` branch. Those outlive a release, so from the first one on the statement
  counts for nothing, even if GitHub stops listing it, and the release is verified like any other.
- **A first release that was begun and not finished** refuses Ekklesia's release too. Finish it: run the
  module's release workflow again. If it was given up before it was authorized, and the module's
  `.github/unfinished-releases.txt` lists it as `abandoned`, add the version to the module's entry in a
  reviewed pull request: `"abandoned": ["0.1.0"]`. A version with a `release-authorization/v*` branch is
  never excused: finish it, or release a later version of the module.
- A module whose releases cannot be listed, or that has neither a release, a record nor that statement,
  is refused the same way, never assumed compatible.

The gate reads what a module says it supports. Whether it really runs is shown before that, on every pull request
(ADR 0175): `deploy-smoke` installs the newest release of each first-party module, unchanged, from
[`.github/released-modules.json`](../../.github/released-modules.json). When a module has another release than
the one on that list, the gate says so in its log and goes on. Put the new release's version, package file and
SHA-256 on the list with the next pull request. The SHA-256 is on the release page, in the file ending in `.sha256`.
`stores` is one thing the check saves through the module and has to find again; it changes only when the module's
own API does.

**Nothing overrides a refusal** (ADR 0108 §12): there is no input, variable or flag that lets a
release pass a module that excludes it, or one whose release cannot be read or verified. The fix is
to publish a release of the module whose range admits the version first, then release the platform.

**Adding a first-party module** is one reviewed pull request, made before the module's first release, so
that the installers of the next Ekklesia release accept it (ADR 0141). It adds the module to
`.github/first-party-modules.txt`, to `SIGNERS` in `deploy/scripts/release-authorization.mjs` with its
numeric repository ID (`gh api repos/<owner>/<repository> --jq .id`), to `deploy/module-catalog`, and to
`unreleased` in `.github/first-party-module-releases.json`. The next pull request after the module's first
release moves it from `unreleased` to `.github/released-modules.json`; it is always in exactly one of them
(`tests/released-modules.test.ts`).

`pnpm doctor` names the same thing on an installation: each installed module whose range excludes
the next minor release (`modules.compatibility`).

### Release notes

The title and notes come from the first of these that is present:

1. the **title** and **notes** inputs (Markdown; write `\n` for a new line);
2. a **draft release prepared on GitHub for the tag** (Releases → Draft a new release, tag `v0.2.11`,
   *Save draft*): write the title and notes in the editor and run the workflow; it fills in the
   artifacts and publishes that same release, keeping what you wrote;
3. **generated starter notes**: the titles of the pull requests merged since the last *published*
   release, in Git's own words, marked as generated. Nothing is summarized or invented.

Until a release is published you may refine its draft's notes on GitHub, and a run keeps them. Once it
is published the release is immutable: its notes can still be edited, its files and tag cannot.

A change that needs words in a release's notes, such as compatibility notes for module authors, keeps
them in [prepared-release-notes.md](prepared-release-notes.md) until a release carries it: paste the
entry into the notes, and remove it in a later pull request.

### Verifying a release

- The workflow run is green, and its last step names the release URL.
- The release page, opened while signed out, shows the tag `v<version>`, your notes, the
  pre-release mark exactly when the release manifest says so, GitHub's "Immutable" label, and
  seventeen assets: the nine tarballs, `SHA256SUMS`, `ekklesia-package-train.json`,
  `ekklesia-release-manifest.json`, `staging-evidence.json`, `publication-record.json`,
  `provenance-record.json`, and `ekklesia-release-authorization.sigstore.json`. `sha256sum -c
  SHA256SUMS` in a directory holding the tarballs passes, and the authorization verifies
  ([Verifying a release authorization](#verifying-a-release-authorization)) with every other asset
  given as `--asset`.
- `release-authorization/v<version>` holds the same bundle and the same files.
  The promotion record is in the run's `release-report` artifact, not on the release: it is written
  after the release authorization is signed, and the authorization covers every asset.
- `git show v<version>:package.json` says the version, and `git rev-parse v<version>` equals
  `git rev-parse origin/release/v<version>`.
- `main` is exactly where it was, still stating its development version, and no pull request was
  opened.
- `npm view @ekklesia/module-sdk@<version> dist.integrity` matches the release manifest, and every
  package's `latest` is the version. For a pre-release, `next` is the version, and `latest` is where
  it was: before the first full release, npm's deprecated `0.0.0-stage` placeholder.

### Inspecting staged packages

Approving is the one step between a staged submission and the public registry: npm publishes what
you approve at once, and nothing unpublishes it ([Immutability](#immutability)). What follows does
not depend on your care: `verify` compares every public package with the sealed artifact byte for
byte and checks that its npm provenance names this repository's `release.yml` on `main`, the
release's base commit and the run that staged it; `authorize` signs only when all nine pass; the dist-tags move and the release is published
only after that; and no installer accepts a release without that authorization. So a wrong approval
never becomes a release, but it can make other bytes public under the version, which is then spent
([When a release fails](#when-a-release-fails)).

| Where | What it shows | What it tells you |
| --- | --- | --- |
| The run's summary, which only the run writes: `publish`'s part is on the run's page once `publish` has finished, before the `approval` job waits | The release commit and `main`'s commit; the SHA-256 of the release manifest and of the staging evidence; for each package its version, whether it is staged or public, its stage ID, and its SHASUM (SHA-1) and integrity (SHA-512), computed from the sealed tarball | What this run sealed and staged |
| npm's **Staged Packages** tab | Each submission's package, version, dist-tag, publisher and SHASUM; its files, to inspect or download ([npm's staged publishing](https://docs.npmjs.com/staged-publishing)) | Which submission is the sealed tarball: one whose package, version, stage ID and SHASUM are the summary's |
| `scripts/inspect-staged.ts`, below | **APPROVE**, **REJECT** or **NOT THIS RELEASE** for each pending submission | Every byte, against the sealed sha512 |

npm shows no source commit, provenance, SHA-256 or SHA-512 for a submission before it is approved,
and its documentation promises none, so nothing here is checked against them: `verify` checks the
provenance once the package is public. A SHASUM is SHA-1, enough to tell the sealed tarball from any
other submission, but not proof against someone who could also shape the sealed build; the inspection
compares SHA-512. The files and dependencies of each package were checked when `prepare` built it:
only what its `files` field names, no source or test file, no lifecycle script, and every
`@ekklesia/*` dependency pinned to the release's own version. A submission with the sealed bytes
holds exactly those. From a phone, compare each submission on npm with the summary's table; at a
computer, run the inspection:

1. Open the summary of the run you started (the run's page; `publish`'s summary is there once
   `publish` has finished, while `approval` waits). It states the release commit, the SHA-256 of the
   release manifest the run sealed, and of each staging evidence it kept in the draft, the last one
   current, with the table of packages. Only the run writes its summary. Download `ekklesia-release-manifest.json` and `staging-evidence.json` from the
   draft release, which anyone with Write can change, so neither is trusted until it matches.
2. Signed in to npm as yourself (`npm login`), run, from a checkout of `main`:

   ```sh
   node scripts/inspect-staged.ts \
     --manifest ekklesia-release-manifest.json --manifest-sha256 <the summary's> \
     --evidence staging-evidence.json --evidence-sha256 <the summary's>
   ```

   It refuses a file whose SHA-256 is not the summary's, a manifest that is not Ekklesia's release of
   exactly its nine public packages, and evidence of another release, train or registry, or that
   records a digest the manifest did not seal. It always inspects npm itself
   (`https://registry.npmjs.org/`), never a registry a file names. It then lists the pending
   submissions (`npm stage list`), downloads each one of the release's packages
   (`npm stage download <id>`), and compares its sha512 with the sealed one. For each submission it says
   **APPROVE** (this release staged it, with the sealed bytes), **REJECT** (other bytes, or a
   submission this release did not record), or **NOT THIS RELEASE** (another version). It also names
   any package the evidence says is staged that npm no longer lists as pending. It exits 0 only when
   everything pending for the release may be approved. It never approves or rejects anything.
3. Approve what it says to approve, on npmjs.com or with `npm stage approve <id>`. Reject what it
   says to reject (`npm stage reject <id>`).
4. Run the release again, with **Staging evidence** set to the last SHA-256 the summary states for
   it. If you rejected a submission this release staged (because the inspection said to, or by
   mistake), also name each such package in **Restage**, comma-separated, such as `@ekklesia/ui`.
   Only those are staged again, with the sealed bytes, and you inspect them as before. A rejected
   submission this release did not record needs no name: the run stages whatever its evidence does
   not record. The run refuses a name that is not one of the nine packages or that the evidence
   does not record as staged, and npm refuses while it still holds that package's submission, so
   reject it first. Like all staging, it stages only from a run of the release's base commit: if
   `main` has moved on since, the version cannot be finished
   ([A release that cannot be completed](#a-release-that-cannot-be-completed)).

### When a release fails

Nothing is ever moved or overwritten, so **run the workflow again with the same version**: it reads
what exists and finishes the release. The run's log says where it stopped. A version that is already
recorded is released from the commit its first run recorded, so a new run of it takes the same
**Source commit** as that first run, which its summary names; a refused or failed `prepare` recorded
nothing, so a run after it takes the commit a new dry run names. Once a run's `authorize`
job has signed, **re-run that run's failed jobs** instead. A new run of an authorized version is
refused until `finalize` has kept the authorization, and then it publishes the kept release
([One authorization per version](#one-authorization-per-version)).

Once a run has staged packages, start a new run with **Staging evidence** set to the last SHA-256
that run's summary states for its staging evidence ("Staging evidence of v<version> kept in the
draft"). The evidence is kept in the draft, which anyone with Write can change, so a run uses it only
at a SHA-256 the draft cannot set
([ADR 0108 §9](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)):

- **A new run:** the one you give from the earlier run's summary, which only that run wrote.
- **A rerun of the same run's failed jobs:** it keeps the run's first inputs, so it needs nothing
  from you. Each attempt also keeps its evidence as the run's own artifact
  (`release-staging-kept`), which nothing outside the run can write, and a rerun uses that copy's
  SHA-256. An attempt keeps that copy even when it could not keep its evidence on the draft, so a
  rerun first puts the copy back on the draft, under the same rules as any push of the evidence,
  then restores from it ([#396](https://github.com/ZayinSoftware/Ekklesia/issues/396)). A release
  whose `main` has moved on is finished this way
  ([Provenance verification](#provenance-verification)).

Without one, or when the draft's copy has other bytes, the run stops before it stages anything, and
states no SHA-256 for that copy.

| It stopped | What exists | What to do |
| --- | --- | --- |
| Refused (the message says why), or any `prepare` step | nothing | Fix the cause and run again. No version is spent |
| "is still unresolved" | another version's tag, branch or packages | Finish that release by running it again, or resolve it ([below](#a-release-that-cannot-be-completed)), first |
| "is still unresolved" and "published release does not finish it" | another version's published release, which an installer would refuse | Look at it: the message says which check failed. Resolve the version ([below](#a-release-that-cannot-be-completed)); if it was authorized, record it `unavailable`, naming the release ([below](#an-authorized-release-that-is-gone)). Never delete the release |
| "is still unresolved" and "could not be checked" | another version's published release | Run again: a file, the verifier or its history could not be read |
| **Record**: a ruleset or permission message | nothing new | Correct the credential or the rule ([Credentials](#credentials)), run again |
| **Record**: "has other bytes than the artifact" | a draft release with a stray file | Delete the named asset from the draft on GitHub, run again |
| **Record**: "describes another release" | the draft of an earlier run | Run again with that run's inputs (such as **Pre-release**), or resolve the version ([below](#a-release-that-cannot-be-completed)) |
| **Stage the packages** (network, registry, interruption) | the draft, the tag, some staged packages | Run again with **Staging evidence** (above): it restores the evidence from the draft and stages only what is missing |
| **Restore the staging evidence**: "from an earlier run" | the draft, staged packages | Run again with **Staging evidence** (above) |
| **Keep the staging evidence** (a refused read, the network) | the draft, staged packages | Re-run this run's failed jobs: the rerun puts the evidence this run kept back on the draft, then goes on. A new run needs **Staging evidence** set to the last SHA-256 the summaries state |
| **Restore the staging evidence** in a new run: "is not the one the earlier run kept", or "someone removed it" | a draft whose evidence was changed | Stop: someone changed the draft. Look at it. To go on without that evidence, delete it from the draft, reject every pending submission of the version on npm, and start a new run with **Staging evidence** empty: it stages again whatever is not published. If `main` has moved on since the release's base, nothing can be staged again: resolve the version ([below](#a-release-that-cannot-be-completed)) |
| **Stage the packages**: "burned version" | a package with other bytes | Stop. That version can never be completed: resolve it ([below](#a-release-that-cannot-be-completed)) and release the next one. Never delete the package |
| **Wait for approval**: still waiting (exit 75) | staged packages | Approve them on npm, then re-run the run's failed jobs: the wait resumes from the evidence the run kept. A new run works too, with **Staging evidence** (above) |
| **Stage the packages**: "only a rejected submission is staged again" | staged packages | A package named in **Restage** still has its submission on npm. Approve it, or reject it on npm, and run again with **Staging evidence** (and that package in **Restage** only if you rejected it) |
| **Verify the published packages** | all packages, a draft | Run again |
| **Look for an earlier authorization**: "already authorized ... for another release manifest" or "with other files" | an authorization signed by another run or attempt | Re-run the failed jobs of the run that signed it ([One authorization per version](#one-authorization-per-version)). Never sign again |
| **Sign the release authorization**, **Verify the authorization** (network, Sigstore) | all packages, a draft; perhaps an authorization in GitHub's store | Re-run this run's failed jobs: it hands on what this run signed |
| **Keep the authorization beyond Write's reach**: "No repository administrator has verified the rulesets", "changed after a repository administrator verified it", or "No verified ruleset ... stops anyone" | an authorization, nothing kept | Add or correct the `release-authorization/v*` rulesets ([Configuration](#configuration-the-release-relies-on)), [verify them](#verifying-the-rulesets), then re-run the failed jobs |
| **Promote**, **Publish the release** | all packages, an authorization kept | Re-run this run's failed jobs |
| **Record**: "the files it signed are not kept" | an authorized draft, nothing kept | Re-run the failed jobs of the run that authorized it, not a new run. If it can no longer run, record the version `unavailable` ([below](#an-authorized-release-that-is-gone)) |
| **Record**, **Restore** or **Keep the staging evidence**: "keeps the authorization of another release" or "is not the evidence ... release authorization covers" | an authorization kept for this version | Stop: the version is fixed to its kept release. Look at what changed since; a new version ships the change |
| **Verify provenance**: "has no valid provenance" or "npm audit signatures did not pass" | public packages, a draft | Stop. Running again cannot cure it: withdraw the version ([below](#a-release-that-cannot-be-completed)) and release the next one |
| The version is "already released" | everything | Done: nothing to do |

When the cause is outside the release:

| What happened | What the release does | What to do |
| --- | --- | --- |
| The run was cancelled, or a runner was lost, in any job | Every step reads what exists before it writes, and changes nothing it did not make: a draft, branch, tag or asset already there at the release commit, or with the same bytes, is taken as it is | Re-run the run's failed jobs. A new run needs **Staging evidence** once packages were staged |
| GitHub or npm failed, or did not answer | The step stops. An answer it cannot read is never taken for "absent": only a 404 is | Re-run the failed jobs, or run again, later |
| GitHub or npm did the work, but its answer was lost | The next attempt finds the work: the draft, branch or tag at the release commit, the asset with its bytes, the authorization in the attestation store, the published release. A submission npm took but whose stage ID never reached the evidence stops the run: "npm already holds a staged submission ... that this release did not record" | Re-run. For that message: reject that submission on npm (`npm stage reject <id>`), then run again with **Staging evidence**: the package is staged again, with the sealed bytes |
| `NPM_STAGE_TOKEN` expired (the first publication only) | **Stage the packages** or **Promote the packages** fails with npm's refusal; nothing else changes | Make a new one-day stage-only token, replace the secret, then re-run the failed jobs: a job reads its secrets when it starts |
| `NPM_STAGE_TOKEN` is still set (a later release) | The run uses the token, not trusted publishing, and npm refuses it once it has expired; nothing else changes | Delete the secret, then re-run the failed jobs |
| npm refuses trusted publishing (a later release) | **Stage the packages** stages nothing more, or **Promote the packages** moves no tag | On npmjs.com, check the package's trusted publisher: `ZayinSoftware`, `Ekklesia`, `release.yml`, environment `release`, and, for promoting, Allow npm dist-tag. Then re-run the failed jobs |
| Only some packages are approved | **Wait for approval** ends with exit 75, naming what still waits | Approve the rest, then re-run the failed jobs (or run again with **Staging evidence**) |
| You approved a submission the inspection said to reject | Other bytes are public under the version: `verify` refuses them, nothing is authorized, and no dist-tag moves | The version is spent: withdraw it and release the next ([below](#a-release-that-cannot-be-completed)) |
| You approved a submission of another version | That version is public outside any release, and every new release is refused until it is resolved | Withdraw that version ([below](#a-release-that-cannot-be-completed)), then go on |
| The tag, `release/v<version>` or `release-authorization/v<version>` already exists | It carries on only when both refs are at a release commit of this version (`main`'s commit plus the version edit and nothing else), and a kept copy holds this release's authorization. A tag with no branch, refs that disagree, another commit or another authorization is refused, and nothing is moved | Look at who made it ([the App's key](#the-release-apps-key-and-the-npm-token)), resolve the version ([below](#a-release-that-cannot-be-completed)), and release the next one |

GitHub lets a run's jobs be re-run for 30 days. After that, start a new run: a version whose
authorization `finalize` kept is published from the kept copy, and one whose authorization was signed
but never kept is recorded `unavailable` ([below](#an-authorized-release-that-is-gone)).

Do not delete `release/v<version>`, the tag, any package or a published release to retry. Deleting
the draft by hand decides nothing: the version stays unresolved until it is finished or recorded. Never run the
publication tool by hand against the real registry.

### A release that cannot be completed

Some versions can never be finished by running the release again:

- a public version whose npm provenance is invalid or missing;
- a public version whose bytes differ from the sealed artifact ("burned version");
- a train you decide not to finish, for example because you find a defect while approving it.

Resolve it with this attended procedure
([ADR 0108 §20](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)).
Nothing is unpublished, overwritten or deleted, on npm or on GitHub, and the tag and the release branch
stay.

1. **Move nothing forward.** Approve no more of its packages, and do not run the release again for
   it. The workflow never moves a dist-tag to a version, or publishes its release, before every
   package verifies.
2. **Reject what is pending.** Signed in to npm with two-factor authentication, list the version's
   pending submissions (`npm stage list`) and reject each one, so nothing more of it becomes public
   later. The workflow cannot list them: only you can.
3. **Deprecate what is public.** With your own npm login, deprecate each of the version's public
   packages: `npm deprecate @ekklesia/<name>@<version> "withdrawn: v<version> was not completed; use
   a later release"`. Deprecation has no trusted-publishing path. If `latest` or `next` names the
   version, point it back at the version it named before (`npm dist-tag add`), or remove `next` if
   there was none (`npm dist-tag rm`).
4. **Record it.** Open a pull request adding one line to `.github/unfinished-releases.txt`:
   `<version> abandoned|withdrawn <YYYY-MM-DD> <reason>`. Use `abandoned` only when no package of the
   version is public, and `withdrawn` otherwise. Review and merge it: the file is yours as code owner,
   and `main`'s protection is what makes the record trustworthy. Every run checks every line against
   npm: an `abandoned` version has no public package, and a `withdrawn` one has each public package
   deprecated and no dist-tag but `ekklesia-staging`. A record a run cannot read stops every run,
   including the authorization and publication of a version already recorded, until a reviewed pull
   request corrects it: a line in neither form, a date that is not a calendar date, bytes that are
   not UTF-8 text, or anything but a regular file at that path. A record that cannot be read is
   never taken for a missing one. Every run (`plan`, `record` and `abandon`) also refuses an
   `abandoned` or `withdrawn` line for a version whose release authorization was signed
   ([ADR 0118](../architecture/decisions/0118-early-published-authorized-release-is-recorded-unavailable.md)):
   such a version is recorded `unavailable` instead
   ([below](#an-authorized-release-that-is-gone)). An authorization counts wherever it is held: the
   kept copy on `release-authorization/v<version>`, a bundle on `main`, a bundle on any release of the
   tag, draft or published, or GitHub's attestation store. The store is looked up by the version's
   packages as npm serves them, since `authorize` signs only once all nine are public with the
   sealed bytes, and its signature names each of them. A release listing that no longer shows the
   authorized files proves nothing. When npm cannot serve a package of the version, or serves other
   bytes than its integrity names, the line resolves nothing until it can be checked. Only npm's
   404 says a package is absent: an answer that does not list a package's versions and dist-tags
   stops the run.
5. **Remove the draft.** Run **Release Ekklesia** with the version and **Abandon** ticked. It refuses
   unless `main` records the version and every record agrees with npm. It also refuses a version whose
   release authorization was signed, wherever one is held (step 4), and reads GitHub's attestation
   store by every file on the draft as well: the version is finished by re-running its run, or is
   [an authorized release that is gone](#an-authorized-release-that-is-gone). It deletes the
   draft and lists the staged submissions the run's evidence names: check that you rejected each one
   in step 2. Leave **Dry run** unticked: abandoning deletes, and a dry run changes nothing, so the run
   refuses the two together before it checks anything out.
6. **Fix forward.** The fix ships in the next version, which the workflow now allows.

A recorded version is spent: the workflow refuses it, and it no longer stops other versions. A
version whose release is [finished](#releasing-a-version) is never recorded or withdrawn: a finished
release that turns out wrong is fixed in the next version. A published release that does not finish
its version is resolved like any other version that cannot be completed. Record it `abandoned` or
`withdrawn` as npm shows; there is no draft left to remove, so skip step 5. Every run checks that its
release still does not finish it, and refuses the record while that cannot be checked. If its release
authorization was signed, as when someone published its draft before `finalize` attached the
authorization, it is never abandoned or withdrawn: record it `unavailable`, naming its published
release ([below](#an-authorized-release-that-is-gone)).

### An authorized release that is gone

A version whose release authorization was signed is never withdrawn. Two things can still leave it
impossible to publish
([ADR 0108 §20](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)):

- someone deleted its published release. GitHub never lets the tag name of a deleted immutable
  release be used again, so nothing can publish it again;
- it was authorized but never published, and its authorized files are lost and cannot be rebuilt
  byte for byte;
- someone with Write published its draft before `finalize` attached the authorization
  ([ADR 0118](../architecture/decisions/0118-early-published-authorized-release-is-recorded-unavailable.md)).
  The published release is immutable, so the authorization can never be attached, and no installer
  accepts it.

The version is then recorded `unavailable`, in one reviewed pull request that adds three files
([ADR 0116](../architecture/decisions/0116-unavailable-record-keeps-the-authorized-manifest.md)):

- one line, `<version> unavailable <YYYY-MM-DD> sha256:<release manifest digest> [release:<id>]
  <reason>`, in `.github/unfinished-releases.txt`. `release:<id>` names the version's published
  release, by the ID GitHub gives it (`gh api repos/ZayinSoftware/Ekklesia/releases/tags/v<version>
  --jq .id`), and says you looked at it. Give it exactly when a published release names the tag,
  and leave it out otherwise;
- a copy of its authorization bundle, as `.github/release-authorizations/v<version>.sigstore.json`;
- a copy of the release manifest it authorized, byte for byte, as
  `.github/release-authorizations/v<version>.manifest.json`.

Take the bundle and the manifest from wherever a copy survives: the copy kept on
`release-authorization/v<version>`, the draft, the `release-prepared` artifact of the run that sealed
it (kept for 90 days), or a copy anyone kept. Any copy of the manifest whose SHA-256 is the
authorization's is the authorized one. Nothing is deprecated, unpublished, signed again or tagged
again, and the next version ships as usual. Its authorization stays as it was, and no installer can
install the version.

Before you name a published release, look at it: who published it, when, and what it carries. If
it carries exactly the authorized files and the authorization, it finishes the version, and no
record is made. The runs say so when they check it.

If no copy of the manifest survives, the version cannot be recorded, because its record cannot be
checked. It stays unresolved and stops every release, and no run withdraws, abandons or signs it
again. The maintainer decides how to resolve it in a new ADR (ADR 0116).

Every run that reads the record (`plan`, `record` and `abandon`) checks an `unavailable` line
against the evidence, and the record resolves nothing until every check passes:

- `main` holds `.github/release-authorizations/v<version>.manifest.json`, and its SHA-256 is the
  line's.
- `main` holds `.github/release-authorizations/v<version>.sigstore.json`, and it verifies with the
  pinned verifier, as an installer verifies an authorization, over that manifest. Only the checks
  that need the release's other files are left out. The run fetches the verifier at its pin, and the
  verifier reaches only Sigstore's TUF origin (ADR 0115).
- Both are read from `main` only, never from the kept copy or a draft, so deleting the draft changes
  nothing about the record.
- The manifest's packages are the recorded version, and each one is on npm with the sha512 it
  names. A package that npm no longer lists, or lists with no sha512, is no evidence: the record
  resolves nothing.
- Every published release of the tag is the one the line names as `release:<id>`, and a line
  names one only when it exists
  ([ADR 0118](../architecture/decisions/0118-early-published-authorized-release-is-recorded-unavailable.md)).
  A published release the line does not name stops every run until you have looked at it and named
  it. The named release is checked as an installer checks it: if it finishes the version, the record
  is refused and must be removed, and if the check cannot be completed, the record resolves nothing
  until it can be.

Once it verifies, the version no longer stops other versions, and it is spent: `plan`, `record`,
`authorize` and `finalize` refuse it. `abandon` checks the record the same way, then deletes a
leftover draft and nothing else: no package is deprecated and nothing is named to reject on npm.

### Credentials

| Where | What | Needs |
| --- | --- | --- |
| `.github/release-maintainers.txt` | who may run or re-run a release | a reviewed change to `main` |
| Release environment secret `NPM_STAGE_TOKEN` | staging the first publication's packages | npm's one-day, stage-only token for `@ekklesia` ([below](#credentials-1)). Only the staging and promoting steps receive it; later releases use trusted publishing and no token |
| The Actions job token | reading in `prepare` (contents, checks, actions and pull requests, read only); `contents: read` in every other job, with which the release tool's steps in `prepare`, `publish`, `approval` and `abandon` read this repository's attestation store (`RELEASE_STORE_TOKEN`: without a credential, GitHub allows 60 requests an hour per address, which a hosted runner shares with other jobs); in `authorize` alone, also `attestations: write`, with which `actions/attest` stores the authorization and `authorization find` reads the store | nothing to configure. No job can write the repository's contents with it |
| The Actions ID token | `id-token: write` in `publish` and `finalize` (npm's provenance and trusted publishing) and in `authorize` (Sigstore signs the authorization with the job's identity) | nothing to configure |
| Release environment secret `EKKLESIA_RELEASE_APP_PRIVATE_KEY` | minting the release App's token in `publish`, `approval`, `finalize` and `abandon`: the draft release, `release/v*`, the tag, the evidence, the kept copy of the authorization, publishing the release, and deleting a draft | the release App's private key. The token is minted per job, for one hour, with `contents: write` on this repository only, and revoked when the job ends |
| Repository variables `EKKLESIA_RELEASE_APP_CLIENT_ID` and `EKKLESIA_RELEASE_APP_ID` | minting the token; finding the App among the rulesets' bypass actors | the App's client ID and numeric ID, from its settings page. Neither is a secret |

No credential may push to `main`, and branch protection is untouched. **Record** checks the
repository's rulesets before it writes anything: a rule that would stop the credential creating the
branch or the tag is reported then, before any package is staged. Creating them is still the proof,
and it too happens before anything reaches npm.

### Who can reach the release's credentials

**The trust boundary is `main`'s reviewed workflows and scripts.** What runs where a credential is
present is only what the maintainer reviewed onto `main`: `release.yml`, this repository's release
scripts, actions pinned by commit, and the npm pinned by its sha512. Everything else is untrusted:
installing the build's dependencies, their lifecycle scripts, the build, the tests, and every file
and value they produce. All of that runs only in `prepare`, which holds no secret.

The App's key and the npm token are secrets of the `release` environment, never of the repository or
the organization, so only a job that names the environment receives them, and only in the steps that
name them. What keeps them from everything else:

**Enforced by GitHub's settings** ([Configuration](#configuration-the-release-relies-on)):

- The `release` environment admits only `main`. A job on any other branch, a tag, a pull request or
  the merge queue's branches never receives its secrets, whatever its workflow says.
- `main` changes only through a reviewed pull request: its ruleset requires the code owner's approval
  of the last push and every required check, with no bypass, and no credential can push to it.
  `.github/CODEOWNERS` names the maintainer for every workflow and every release path.
- Only an administrator can change the environment, its secrets and variables, or a ruleset.

**Enforced by the workflow,** which `tests/release-workflow.test.ts` holds to:

- `release.yml` and `ci.yml` are the only workflows. CI runs on pull requests, the merge queue and
  pushes to `main` only, read-only, with no environment, secret or ID token, and never on
  `pull_request_target` or `workflow_run`.
- Every job that holds the environment checks, before any credential is used, that both who started
  the run and who started this attempt are listed in `.github/release-maintainers.txt`; `record`,
  keeping the authorization, `finalize` and `abandon` check it again.
- `prepare`, which installs and runs the build's dependencies, holds no secret, no ID token and only
  read access, and never names the `release` environment. Its read-only token goes only to its first
  two steps, which run before anything is installed; no step that runs the build's code is given a
  token.
- Every job runs on its own new GitHub-hosted machine (`ubuntu-24.04`, no container, no self-hosted
  runner), so nothing `prepare`'s build ran or left behind is on a machine that holds a credential.
  What `prepare` hands on, its artifact and its outputs, is data: it is checked against the SHA-256
  the job reported, reaches a step only as an environment variable and never as script text, and is
  never run. `record` checks the release commit against `main` itself, and reads the commit's parent
  from the commit it holds: the base `prepare` sealed must be that parent, and the Source commit, read
  from the run's own inputs, must be it too. Nothing `prepare` reported decides what is released.
- The jobs that hold a credential install nothing and restore no cache (`setup-node` is told not to,
  whatever `package.json` names as the package manager). They run only `release.ts`,
  `publish-package-train.ts`, `release-authorization.mjs` and `fetch-pinned-npm.sh`, and every
  module those scripts load, followed through every import, is one of Node's own or one of this
  repository's own source files: no package from `node_modules`, which those jobs never have, and no
  build output. The one load the code
  does not name, the built contracts package, belongs to `module-ranges`, which runs only in
  `prepare`.
- The npm they run is the pinned one, checked against its published sha512. It is given the packages
  as tarball files, which run no lifecycle script, with `--ignore-scripts` and with every user,
  global and project npm configuration ignored, so no package's script runs where the npm token or
  the ID token is.
- The App's key goes only to the step that mints its token. The token, for one hour and this
  repository's contents only, goes only to the steps that run `release.ts`, and the npm token only to
  staging and promoting.

**Taken on trust:**

- The code on `main`, `release.yml` included, is what the maintainer reviewed: that review is the
  boundary for every change to the release.
- The build's dependencies are the reviewed lockfile's. `prepare` runs them with no credential, but
  what it builds is what is released, and untrusted code there can change what `prepare` builds and
  hands on: that is the integrity of the build, not access to a credential. The gate proves the build
  reproducible and checks what each package contains, `record` checks the release commit against
  `main`, and the approval on npm and the provenance check tie what is public to that build. None of
  that proves the build is benign.
- The maintainer, as the one administrator, code owner and npm approver; and GitHub and npm. A
  listed maintainer's account can start a release, which still publishes only what `main` holds, and
  nothing is public on npm until that maintainer approves it with two-factor authentication.

### The release App's key, and the npm token

| | The release App's private key | `NPM_STAGE_TOKEN` |
| --- | --- | --- |
| What it is | The key that mints the App's tokens, each for one hour and this repository's contents only | A granular npm token for `@ekklesia` that may stage a version, move dist-tags and deprecate versions, but never publish one directly |
| How long it stays | Configured from setup on, between releases too, as the `release` environment's secret | Made on the day of the first publication, for one day, and deleted once that release is done. Later releases use trusted publishing and no token |
| What uses it | Only jobs of `release.yml` on `main`, after the maintainer check | Only the staging and promoting steps of the first publication |
| What a thief could do | Write this repository's contents as the App: make draft or published GitHub releases, and create a `v*` tag, a `release/v*` or a `release-authorization/v*` branch where none exists. Not push to `main`, move or delete an existing release ref, change a setting or ruleset, sign a release authorization, or reach npm. No installer accepts a release without an authorization the `authorize` job signed, so the harm is a version to resolve, never a release anyone installs | Stage submissions, move dist-tags, and deprecate public versions. Nothing it stages is public until the maintainer approves it with two-factor authentication |

**Rotating the App's key**, yearly or whenever anyone else may have seen it: on the App's settings
page, **Generate a private key**; set the downloaded file's contents as the `release` environment's
secret `EKKLESIA_RELEASE_APP_PRIVATE_KEY`; delete the downloaded file; then delete the old key on the
App's page. Nothing else changes: the variables and the rulesets name the App by its ID, which a new
key keeps, so nothing is verified again. The next release's `publish` job proves the new key.

**Stopping releases at once:** remove `main` from the `release` environment's deployment branches
(only an administrator can; every job that needs the environment then fails before it starts), or
suspend the App's installation (organization settings, **GitHub Apps**, **Configure**, **Suspend**),
which keeps the App from the organization's resources until it is unsuspended. Nothing on npm needs
stopping: nothing becomes public without your approval.

**If the App's key may have been stolen:**

1. Suspend the App's installation. Generate a new key, set it as the secret, and delete every older
   key on the App's page. A token minted before the suspension lasts at most an hour.
2. Look at what the App did: the repository's tags, `release/*` and `release-authorization/*`
   branches, and releases, drafts included, and the organization's audit log.
3. Check that the App still has only **Contents: Read and write**, and is installed on this
   repository only.
4. Every version it made a tag, branch or release for is unresolved: resolve it
   ([A release that cannot be completed](#a-release-that-cannot-be-completed)). Never delete a tag or
   a published release.
5. Verify the rulesets again ([Verifying the rulesets](#verifying-the-rulesets)) and set the variable
   if its line changed. Then unsuspend the installation.

**Replacing the App** (a new App rather than a new key): set `EKKLESIA_RELEASE_APP_ID` and
`EKKLESIA_RELEASE_APP_CLIENT_ID` to the new App's, make it the only bypass actor of the three rulesets
that let the App create release refs, verify the rulesets and set the variable again, and then
uninstall the old App.

**If the npm token may have been stolen:** delete it on npmjs.com (**Access Tokens**), reject every
pending submission you did not expect (`npm stage list`), and check each `@ekklesia` package's
dist-tags.

### Configuration the release relies on

The maintainer made these settings before publishing was enabled (ADR 0108 §16, §19 requirement
10), and keeps them, except the first publication's npm token, which is made only on the release
day and deleted afterwards (below). A dry run needs none of them; a release needs every one:

- **Rulesets on `main`:** no deletion, no force push, a pull request with one approval, and the
  required CI checks, each bound to GitHub Actions (integration 15368).
- **Rulesets for `v*` tags and `release/v*` branches:** creation only by the release App (its only
  bypass), and no update or deletion by anyone, each naming its refs as `refs/tags/v*` or
  `refs/heads/release/v*` with no exclusions. A rule that restricts every other tag to
  administrators must exclude `v*`, or list the same App. Make the release rulesets active and
  [verify them](#verifying-the-rulesets) before you narrow an existing rule that covers `v*`, so
  `v*` is never unprotected: until it is narrowed, the check names that rule as the one stopping the
  App, and nothing else.
- **Rulesets for `release-authorization/v*` branches,** the same two: one with a creation rule whose
  only bypass is the release App, and one with update and deletion rules and no bypass at all, so the
  App cannot move or delete the kept copy either. `finalize` refuses to keep an authorization
  without them ([One authorization per version](#one-authorization-per-version)).
- **The `release` environment's variable `EKKLESIA_RELEASE_AUTHORIZATION_RULESETS`:** those
  rulesets as a repository administrator verified them, set to what `release.ts rulesets` prints
  ([below](#verifying-the-rulesets)), and set again after any change to them.
- **Immutable releases** on for the repository.
- **The release App** (one for Core, one for Signage), owned by the organization, installed on its
  one repository with the repository permission Contents: Read and write and nothing else, and not
  the automation account Claude or Codex uses. Its private key is the `release` environment's secret
  `EKKLESIA_RELEASE_APP_PRIVATE_KEY`; its client ID and numeric ID are the repository variables
  `EKKLESIA_RELEASE_APP_CLIENT_ID` and `EKKLESIA_RELEASE_APP_ID`.
- **The `release` environment**, admitting only `main` (a selected-branch rule, with no tags) and
  no required reviewer: your npm approval is the one human gate (ADR 0108 §1). `publish`,
  `approval`, `authorize`, `finalize` and `abandon` run in it (ADR 0124); `prepare` and `verify`
  never do.
- **npm:** the `@ekklesia` organization; for the first publication, the one-day stage-only token,
  made on the release day after the last dry run and just before the release run, since a dry run
  needs no credential; then a trusted publisher for each package naming this repository,
  `release.yml` and the `release` environment, with **Allow npm dist-tag** on and direct publishing
  off, and tokens disallowed. npm leaves Allow npm dist-tag off, and promoting needs it. Add them on
  the day of the first release that uses them: a new one that has not published within two days
  expires.

### Verifying the rulesets

GitHub shows who may bypass a ruleset only to someone who may edit it, so neither the release App nor
a job token can see whether anyone else may create, move or delete a release ref. Neither can read a
ruleset's history, which needs the Administration permission the App does not have. A repository
administrator checks the rulesets with their own credential, and the release keeps that check as the
`release` environment's variable. From a clone of this repository with its dependencies installed,
signed in to `gh` as an administrator:

```bash
GITHUB_SERVER_URL=https://github.com GITHUB_REPOSITORY=ZayinSoftware/Ekklesia \
RELEASE_APP_ID=<the App's numeric ID> RELEASE_TOKEN="$(gh auth token)" \
node scripts/release.ts rulesets
```

It reads only, and refuses, printing no value, unless, for every `v*` tag, every `release/v*` branch
and every `release-authorization/v*` branch:

- an active ruleset restricts creating them with the release App as its only bypass actor, always;
- every active ruleset that could stop creating any of them lets the release App bypass it always;
- active rulesets with no bypass actor at all restrict updating and deleting them. An update rule that
  lets a branch take its upstream's changes does not count;
- and, for `release-authorization/v*`, those rulesets are also the ones GitHub applies to a branch of
  that name, which is what the line records.

It reads every active ruleset that applies to the repository, its own and those it inherits from the
organization, and counts one only when it covers a whole class in a form whose coverage follows from
GitHub's documented matching: one of its patterns is exactly the class's own (`refs/tags/v*`,
`refs/heads/release/v*` or `refs/heads/release-authorization/v*`) or `~ALL`, and none of its
exclusions could match any ref of the class. GitHub matches patterns with Ruby's `File.fnmatch` in
pathname mode, where `*` matches any name without a `/`; what a wider form such as `refs/tags/*` or
`refs/tags/**` matches beyond that is not something the check relies on. So a ruleset that names
only some versions (`refs/tags/v0.*`), names them in any other form (`refs/tags/*`, `refs/tags/**`,
`refs/tags/v*.*.*`, `refs/tags/[v]*`), or excludes any of them (`refs/tags/v1.*`, even one tag, in
either case) is a refusal, not a pass for the versions it does cover. Likewise, a rule for other tags
leaves `v*` alone only when it excludes exactly `v*` (or `~ALL`). Make the release rulesets with the
class's own pattern; the check does not try to work out whether several narrower patterns together
cover every version.

A ruleset it cannot read, or whose bypass list it is not shown, is a refusal: an organization's
ruleset shows its bypass list only to an organization owner. A disabled or evaluate-only ruleset
counts for nothing. Otherwise it prints one line: each `release-authorization/v*` ruleset, the rules
it was checked for, and when GitHub last changed it, in UTC. Set that line as the
variable, for example with
`gh variable set EKKLESIA_RELEASE_AUTHORIZATION_RULESETS --env release --body '<the line>'`.
Run it again on the day of each release, just before the run, and set the line again: it comes out
the same when nothing changed.

**What the release checks again on every run, and what it takes from the line.** **Keep the
authorization beyond Write's reach** reads, with the App's token:

- the rules GitHub applies to `release-authorization/v<version>` now. GitHub lists only the rules of
  active rulesets that cover that branch, the organization's included. A recorded ruleset that was
  deleted, replaced, switched off, set to evaluate, narrowed so that it no longer covers the version,
  or that lost the rule, holds nothing, and the step refuses;
- whether the App itself may bypass the rules that stop the copy moving or being deleted;
- each recorded ruleset's `updated_at`. Any difference from the line refuses. It is compared as a
  moment, not as text: GitHub writes a ruleset's times in the reader's time zone, so the
  administrator's login and the App read the same moment differently (`10:59:23.088-06:00` and
  `16:59:23.088Z`). Until 0.2.13 the line kept the administrator's form and the step compared text,
  which refused 0.2.12's first run although nothing had changed.

A missing, empty or unreadable line, rules or a ruleset that cannot be read, and anything the line
does not cover are refusals, and nothing is kept. A ruleset added after the check is in no line: it
lends the kept copy nothing and takes nothing away, because GitHub applies every ruleset that covers
a ref and a bypass of one bypasses no other. If it stops the App creating the copy, GitHub refuses
the creation, and nothing is kept.

What the App cannot see is who else may bypass a recorded ruleset. For that the step relies on GitHub
moving a ruleset's `updated_at` whenever it is edited, its bypass list included. GitHub records every
edit in the ruleset's history, but does not document that `updated_at` follows each one, and the App
cannot read the history. That is a trust in GitHub, and it is bounded: only an administrator can edit
a ruleset or set the variable, nobody with Write can, and the administrator verifies the rulesets
again just before each release.

The `v*` and `release/v*` rulesets are not in the line. `record` proves, by creating the tag and the
branch, that nothing stops the App; `finalize` refuses unless both are still at the release commit;
immutable releases lock a published release's tag; and an installer refuses a release whose tag is
not at the commit its authorization names. Who else may create or move them is what the
administrator's check covers.

### Minor and major releases

Before 1.0 a new minor version is a breaking release: manifests that declare
`compatibility.platform` and `compatibility.moduleSdk` as `^0.x.0` no longer match it. So the workflow
releases only `main`'s development line. Start a new line in a reviewed pull request that moves the
line (`pnpm release:set-line 0.3`, which sets `0.3.0-development` in the files the workflow edits) and
every module built for the release (the template, the standalone fixture, the native proof module),
the test fixtures that model a module of the current release or platform, and the module-development
guide's examples. Once that merges, Release Ekklesia releases `0.3.0` like any other version: the
version edit on `main`'s tip. A patch release changes none of this, and nothing is changed after a
release.

## Where each step sits

```text
version set (the workflow) ─▶ verify ─▶ pack the public package train ─▶ standalone consumer proof
                                                                                  │
  publish the release ◀─ verify, promote ◀─ approval on npm ◀─ stage ◀─ record ◀──────┘
```

Steps 2 to 4 also run in CI on every pull request and on `main`, and CI stages each proven train on
a disposable registry (`package-publication`), never the real one. The release workflow repeats them
on the release commit before it records anything.

## The public package train

| Package | Role |
| --- | --- |
| `@ekklesia/module-sdk`, `@ekklesia/module-database`, `@ekklesia/module-ui-sdk`, `@ekklesia/design-tokens` | author API |
| `@ekklesia/module-ui-build`, `@ekklesia/module-pack`, `@ekklesia/typescript-config` | tooling |
| `@ekklesia/ui` | publishable, pre-1.0 component API |
| `@ekklesia/contracts` | implementation dependency of the packages above: published only because they need it, never a supported direct dependency of a module |

The list lives in `scripts/package-release.ts` (`PUBLIC_PACKAGES`). Every other workspace package is
`private`, and the release builder refuses to run if a package outside the list is publishable or
carries the `module-development` distribution marker.

- **One version.** Every package in the train has the platform release version.
- **One train.** Every `@ekklesia/*` dependency in a packed manifest names a package of the same
  train at exactly that version. `workspace:` ranges become those exact versions when packed.
- **No independent versions.** A package cannot be released on its own.

## Producing the release artifacts

```bash
pnpm packages:release          # writes .package-release/ekklesia-packages-<version>/
```

`scripts/package-release.ts`:

1. **Refuses a modified source tree, before it builds anything.** A release is built from a
   commit. A tree is clean when `git status` shows no change to a tracked file and no untracked file
   that Git does not ignore. Ignored files are build output and package-manager state:
   `node_modules`, `dist`, `.turbo`, and pnpm's `.pnpm-store`, which pnpm creates at the checkout's
   root when the checkout is its own mount (a CI runner's workspace volume). The failure lists every
   change. `--allow-modified` exists for local development only; its manifest then says
   `"modified": true`, and such a release must never be published.
2. **Checks the release set and versions** in the workspace.
3. **Rebuilds from clean output.** It removes each public package's `dist/` and rebuilds without the
   build cache, so output from a deleted source file can never ship. It then checks the source tree
   again: a build that changed a tracked file, or wrote an untracked one Git does not ignore, fails
   the release, because what is packed must be exactly the commit.
4. **Packs each package with `pnpm pack`.** Pack-only pnpm hooks (`scripts/lib/pack-hooks.cjs`)
   apply, never the workspace's install settings ([Reproducibility](#reproducibility)).
5. **Inspects every tarball.** It checks:
   - the expected name, version, and file name;
   - a `LICENSE`, and only the `files` the manifest declares, each built file with the source it
     came from, and no source, test, or configuration file;
   - no `workspace:` range, no `devDependencies`, no `publishConfig`, and no install-time lifecycle
     script;
   - only public `@ekklesia/*` dependencies, at the train's version;
   - the distribution marker;
   - no local path (the checkout, the home directory, or the temporary directory) in any file.
6. **Checks the set.** The release must hold exactly the expected tarballs: none missing, none extra.
7. **Writes the release directory only when everything passed,** in one step. It refuses to
   overwrite one that exists.

```text
ekklesia-packages-<version>/
├── ekklesia-contracts-<version>.tgz
├── ekklesia-design-tokens-<version>.tgz
├── … one .tgz per package in the train
├── SHA256SUMS                     `sha256sum -c SHA256SUMS` compatible
└── ekklesia-package-train.json    the release manifest
```

### The release manifest

`ekklesia-package-train.json` describes the train by content. It is provider-neutral: it names no
registry and is not a registry catalog.

```json
{
  "packageTrain": 1,
  "version": "0.2.0",
  "source": { "modified": false, "revision": "<full commit id>" },
  "packages": [
    {
      "file": "ekklesia-contracts-0.2.0.tgz",
      "integrity": "sha512-<base64>",
      "name": "@ekklesia/contracts",
      "role": "implementation",
      "sha256": "<hex>",
      "size": 87379,
      "version": "0.2.0"
    }
  ]
}
```

`integrity` is the npm `dist.integrity` form: a registry computes the same value from the same
bytes, and a module's lockfile records it. The packages are sorted by name, and the file's bytes
depend only on the commit.

## Proving the artifacts

```bash
pnpm test:package-release      # scripts/test-package-release.sh
```

1. **Builds the train** from this checkout. Nothing is built before it.
2. **Builds it again** from a second worktree of the same commit at another absolute path, and
   requires both release directories to be byte-identical: every tarball, `SHA256SUMS`, and the
   manifest.
3. **Builds Core's verifier**, then **runs the standalone consumer proof** (`scripts/test-standalone-module.sh --release <dir>`) on
   that release:
   - **The release is checked first.** Every artifact must match the manifest's size, SHA-256, and
     integrity, and the release must not be built from a modified tree.
   - **The fixture module installs from those tarballs alone.** It is
     `tests/fixtures/standalone-module`, copied outside the repository. Every `@ekklesia/*`
     package, direct or transitive, resolves to its release tarball. There is no workspace link and
     no Ekklesia source checkout. Third-party packages come from the workspace install's own pnpm
     store, named explicitly because pnpm otherwise picks a store per file system. The first install
     prefers that store (`--prefer-offline`) rather than requiring it: resolving fully offline also
     needs pnpm's registry metadata cache, which a fresh CI container need not hold (#239), so pnpm
     may read metadata from the registry. It never chooses a version from it: the pins below choose
     every version, and the check rejects anything else. The reinstall from the lockfile runs
     offline.
   - **Third-party versions are the workspace's.** The fixture has no lockfile of its own, so
     without pins pnpm would resolve each range from the registry metadata it last cached, and the
     workspace install refreshes that metadata: a release published after the workspace lockfile
     was written would be chosen and would not be in the store (`csstype` 3.2.4, #233). So every
     third-party package the workspace lockfile holds at one version is pinned to it, a package it
     holds at several is pinned edge by edge (`parent@version>child`), and the install must contain
     no third-party version the workspace lockfile does not.
   - **The lockfile matches the release.** It must record each artifact's own integrity. The module
     then reinstalls from the lockfile alone with `--frozen-lockfile`.
   - **The install has the right shape.** There is no `drizzle-orm`, and exactly one `react`, which
     `@ekklesia/ui` resolves to as well. `@ekklesia/contracts` is installed only transitively: it is
     not in the module's `package.json` and not directly under `node_modules/@ekklesia`. Every
     installed `@ekklesia/*` package, `module-pack` included, is exactly the release version, and
     the fixture pins `module-pack` exactly.
   - **The module builds.** It typechecks with `skipLibCheck: false`, so every published declaration
     it reaches is checked, then builds its backend and UI.
   - **It packages and verifies.** It is packed with the release's own `ekklesia-pack-module`, with
     no workspace file present. Core's verifier then verifies it. The package must:
     - incorporate the train's packages at the release version;
     - name the release's module-pack as its packager;
     - credit no Ekklesia package and exactly one React;
     - contain no local path.
   - **A module that uses Drizzle builds too.** The fixture installs none, so a second module, made of
     the template's own schema, migrations, and Drizzle Kit configuration, installs from the same
     tarballs. Its schema entrypoint must build its declarations while importing only
     `@ekklesia/module-database/drizzle`, and the template's `migration:generate` command must write a
     migration for a new table.

## Reproducibility

Two builds of the same commit produce byte-identical tarballs, and CI proves it on every run.

- **pnpm normalizes the tar entries.** Every entry gets the fixed modification time 1985-10-26, owner
  0, and a mode of 0644, or 0755 when executable. The gzip header records no time.
- **The build output is deterministic,** and source maps use relative paths.
- **One nondeterminism came from pnpm itself.** pnpm rewrites `workspace:` ranges concurrently and
  inserts each dependency as its lookup resolves. A package with more than one `workspace:`
  dependency in one field could therefore be packed with those keys in a different order. Builds
  from two checkouts of one commit differed in exactly that way: `@ekklesia/module-pack`'s
  `package.json` ordered `@ekklesia/module-sdk` and `@ekklesia/module-database` differently.
  - **The fix is pnpm's own hook.** The pack-only `beforePacking` hook puts each dependency map back
    in the source `package.json`'s key order. It changes no name, range, or field. The tarball stays
    an ordinary `pnpm pack` tarball.
  - **The inspection enforces it.** It fails any packed map whose order differs from its source.
- **The hook also drops `devDependencies`** from packed manifests. A consumer never installs them,
  and a tooling package's test-only development dependencies named private workspace packages
  outside the train.

**What reproducibility does not cover:**
- The module package the consumer proof builds is deterministic only for a fixed install layout.
  pnpm names a `file:` tarball's install directory after its path, and bundlers keep those names in
  comments. So the proof always installs from the same relative path. From a registry, the directory
  is simply `<name>@<version>`.
- Byte identity is proven for the pinned toolchain: Node.js from `.node-version`, and pnpm from
  `packageManager`. Another Node.js or zlib build may compress differently. Each artifact's
  integrity is recorded either way, and that, not byte identity, is what a publication step must
  verify.

## Publishing the train

The registry is npm's, `https://registry.npmjs.org/` (`<registry>` on this page), and every
version reaches it through npm's staged publishing
([ADR 0108](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)
§5 to §9). Until 0.2.10 it was the Gitea npm registry under the `Zayin` owner.

| Who | May |
| --- | --- |
| Anyone, signed in or not | search, read metadata, download, and install `@ekklesia/*` |
| The Release Ekklesia workflow | stage new versions, move dist-tags forward; never publish directly |
| The maintainer, signed in to npm with two-factor authentication | approve or reject what the workflow staged |
| Anyone else | nothing |

### The workflow

`.github/workflows/release.yml` ([Releasing a version](#releasing-a-version)) is the only workflow that
stages. Nothing else can start it: no pull request or push does, and CI holds no registry credential
at all.

1. **The gate.** Its `prepare` job runs the same credential-free gate as CI (build, reproduce,
   consume) on the release commit and hands the proven release on as a workflow artifact, with its
   train manifest's and release manifest's SHA-256.
2. **The publish job** builds and installs nothing (ADR 0108 §8). It checks the artifact against
   `prepare`'s outputs, fetches the pinned npm (`scripts/fetch-pinned-npm.sh`: npm's own tarball,
   checked against its published sha512, run with `--ignore-scripts`), mints the release App's
   token, records the release on GitHub (the draft, the branch and the tag), then runs
   `scripts/publish-package-train.ts stage` and ends, so its summary, with the table of packages to
   approve, is on the run's page. The `approval` job then runs `await`, reading npm anonymously,
   with the App's token only to keep the evidence in the draft. Only the staging and promoting steps
   may hold the first publication's stage-only token, `NPM_STAGE_TOKEN`; every later release uses npm
   trusted publishing and holds no token at all. The staging evidence is restored from the draft
   release before `stage` and kept there after `stage` and `await`, whatever their outcome, so a new
   run resumes instead of staging anything twice. `stage --base` stages nothing from a run whose
   commit is not the release's base: npm's provenance names the run's commit, and `verify` requires
   the base. To resume after `main` moved on, re-run the release's original run.
3. **The verify job** holds no secret and no ID token. It checks the artifact and the staging
   evidence against the digests the earlier jobs reported, then runs `publish-package-train.ts
   verify` (every package byte for byte, anonymously) and `scripts/verify-provenance.ts`
   ([Provenance verification](#provenance-verification)), and hands both records on with their
   SHA-256s, which it also writes to the run's summary.
4. **The authorize job** holds no App token and no npm credential, and alone holds
   `attestations: write`. It checks everything it received the same way, looks for an earlier
   authorization of the version, signs one with the pinned `actions/attest` only when there is none,
   verifies it with the pinned verifier, and hands the bundle on with its SHA-256
   ([One authorization per version](#one-authorization-per-version)).
5. **The finalize job** checks everything it received the same way, keeps the authorization beyond
   Write's reach before anything moves, runs `promote` with the classification the release manifest
   sealed, and publishes the release with exactly the files the authorization covers and its bundle
   attached. The promotion record is kept in the run's `release-report` artifact only.

### What the publication tool does

`scripts/publish-package-train.ts` stages exactly the `.tgz` files in the release directory. It never
builds, packs, or edits a package, never publishes one directly, and never deletes, unpublishes, or
overwrites anything. Each phase is its own command:

```sh
node scripts/publish-package-train.ts <stage|await|verify|promote|status> \
  --release <release directory> --registry <registry> --version <version> \
  [--revision <commit>] [--manifest-sha256 <hex>] [phase options]
```

Every phase first **validates the whole train**. The manifest must be the one the gate proved
(`--manifest-sha256`), for the requested version and this commit (`--revision`), from a clean tree
(`"modified": false`), with exactly the nine expected packages. Every artifact's file name, size,
SHA-256, integrity, `SHA256SUMS` line, and the `package.json` inside it must match. Every read of the
registry is anonymous: what a release relies on is what anyone can read.

1. **`stage --auth token|oidc --out <evidence>`.** In dependency order (each package after the train
   packages it depends on, then alphabetically), for each package:
   - **published with the sealed bytes:** recorded as published;
   - **staged by an earlier run of this release** (its stage ID is in `--evidence`): still waiting,
     and not staged again;
   - **neither:** `npm stage publish <file.tgz>` under the staging dist-tag `ekklesia-staging`, with
     provenance, given the artifact's absolute path after the file is checked once more against the
     manifest. npm sends the file's own bytes and runs no script; the registry checks them against
     their integrity and holds them, unpublished, for the maintainer;
   - **published with other bytes:** a hard stop, exit 3. Nothing is deleted or overwritten, nothing
     after it is staged, and the version is spent ([Immutability](#immutability)).

   The evidence, each package's stage ID and state, and the GitHub Actions run that staged it
   (`"run": { "id": "<GITHUB_RUN_ID>", "attempt": "<GITHUB_RUN_ATTEMPT>" }`, which its provenance
   must name), is written after every package, so an interrupted run loses none. Earlier evidence
   (`--evidence`) is taken only with `--evidence-sha256`, the SHA-256 the earlier run's summary
   states for it, and only when its bytes have that SHA-256. If npm refuses a submission this release did not record (it already
   holds a pending one), or a version became public from one, the tool stops with exit 4 and says
   what to inspect. A package the evidence records as staged is staged again only when the
   maintainer has rejected its submission and the run names it in `--restage` (the workflow's
   **Restage** input). While npm still holds that submission, npm refuses, and the tool says to
   reject it first.
2. **`await --evidence <evidence> --out <evidence>`.** Waits, up to `--timeout-seconds`, while the
   maintainer approves each staged version on npmjs.com. Each package is judged on its own, because
   one approval of a batch can fail. A version that appears is checked against the sealed bytes at
   once. Still waiting at the limit, it updates the evidence and exits 75; running again resumes.
3. **`verify --out <publication record>`.** Read-only. Every package must be published, and the
   registry's metadata must name the package and version, report the artifact's integrity, and list
   the same `dependencies`, `peerDependencies`, `optionalDependencies`, and `bin` as the tarball's
   `package.json` (npm writes `bin` paths without a leading `./`). Its tarball URL must be on the
   registry, and the tarball anyone downloads must be the release artifact, byte for byte.
4. **`promote --auth token|oidc --classification release|prerelease --out <promotion record>`.**
   Checks every package once more, then moves one dist-tag forward only, never back behind a newer
   version: `latest` for a full release, `next` for a pre-release ([ADR 0108 §7](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md),
   option A). A pre-release never holds `latest`. With `--deprecate-placeholders` (the first
   publication, with the stage-only token: deprecation has no trusted-publishing path) it
   deprecates the `0.0.0-stage` placeholder npm creates when a package's first version is staged,
   with the message "placeholder created by npm staged publishing, not a release; install an exact
   version, or @next for the newest pre-release". The placeholder keeps `latest` until the first
   full release. The train is promoted when, for every package, the tag it moved names the version
   or a newer release and the other tag does not name the version.
5. **`status`.** Read-only: whether any package of the train is public, which decides whether a
   version that cannot be completed is recorded as abandoned or withdrawn
   ([A release that cannot be completed](#a-release-that-cannot-be-completed)).

A rerun of any phase is always safe. Nothing is staged twice, nothing is deleted, and only the tags
that are not yet right move. npm runs with an empty temporary configuration, `--ignore-scripts`, and
only the GitHub Actions variables provenance and trusted publishing need, so no other credential in
the job can reach it.

Staged publishing does not make nine packages public at once. Each version becomes public the moment
the maintainer approves it, before the train is verified or promoted, and a release interrupted after
some approvals has those versions public with nothing else of the release.

### Provenance verification

`scripts/verify-provenance.ts` is the `verify` job's provenance check
([ADR 0108 §6](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)).
It is read-only and holds no credential. The release workflow's `verify` job runs it with the
pinned npm, after every package verified byte for byte, and hands its record on.

```sh
node scripts/verify-provenance.ts --release-manifest ekklesia-release-manifest.json \
  --release-manifest-sha256 <hex> --evidence staging-evidence.json \
  --registry https://registry.npmjs.org/ --npm-cli <pinned npm>/bin/npm-cli.js \
  --out provenance-record.json
```

It reads the release manifest only if its SHA-256 is the one `prepare` sealed, and takes from it the
release's base commit and the nine packages' sha512. From the staging evidence it takes the run that
staged each package; evidence without one is refused. For each package, read anonymously:

- `dist.integrity` is the sealed sha512, and `dist.attestations` names the registry's own
  attestations of that version, with SLSA provenance.
- There is exactly one SLSA provenance bundle. The Sigstore libraries inside the pinned npm, and no
  others, verify its signature, its certificate's chain to Sigstore's certificate authority with a
  certificate transparency proof, and its transparency-log entry. The trust root is the one the
  pinned npm embeds, renewed through authenticated TUF updates into a fresh cache.
- The certificate was issued by `https://token.actions.githubusercontent.com` to
  `https://github.com/ZayinSoftware/Ekklesia/.github/workflows/release.yml@refs/heads/main`. Its
  GitHub extensions name this repository and its owner, by name and by numeric ID
  (`1482789428` and `364608089`), `refs/heads/main`, the base commit, the trigger
  `workflow_dispatch`, a GitHub-hosted runner, and the run the evidence recorded. These come from the
  verified certificate, not from anything the signer wrote.
- The statement's one subject is the package's purl (`pkg:npm/%40ekklesia/<name>@<version>`) with the
  sealed sha512. Its provenance names the same repository, workflow, ref, base commit, trigger and
  run.

Then the pinned npm installs exactly the nine versions into a scratch directory, with no script and
no credential, and `npm audit signatures` must pass and list each of the nine with a verified
attestation. Only then is the record written:

```json
{
  "provenanceRecord": 1,
  "release": { "version": "0.2.11", "commit": "<release commit>", "base": "<base commit>", "releaseManifestSha256": "<hex>" },
  "registry": "https://registry.npmjs.org/",
  "signer": { "identity": "https://github.com/ZayinSoftware/Ekklesia/.github/workflows/release.yml@refs/heads/main", "issuer": "https://token.actions.githubusercontent.com" },
  "verifiedAt": "<ISO time>",
  "packages": [
    {
      "name": "@ekklesia/contracts",
      "version": "0.2.11",
      "integrity": "sha512-…",
      "run": { "id": "<run ID>", "attempt": "1" },
      "provenance": { "predicateType": "https://slsa.dev/provenance/v1", "bundleSha256": "<hex>", "transparencyLogIndex": "<index>" }
    }
  ],
  "auditSignatures": "passed"
}
```

`bundleSha256` is the SHA-256 of the provenance bundle as `JSON.stringify` writes the object the
registry served. The release authorization binds it (§19, requirement 4). Exit codes: 0 verified,
3 provenance or signatures refused, 64 usage, 1 anything else (such as an unreachable registry or
TUF repository, which is safe to retry). There is no option that skips or weakens a check.

npm's provenance names the commit the staging run ran on. A new run of the release started after
`main` moved on runs on the newer commit, so a package it staged would be refused here, after you
approved it. The workflow therefore stages nothing from a run whose commit is not the release's base
(`stage --base`). Finish a release whose `main` has moved by re-running the original run's failed
jobs, which keeps its commit.

### The publication record

Evidence that one train is published as sealed, not a second package catalog, and never a secret:

```json
{
  "publicationRecord": 2,
  "packageTrain": { "version": "0.2.11", "revision": "<commit>", "manifestSha256": "<hex>" },
  "registry": "<registry>",
  "verifiedAt": "<ISO time>",
  "packages": [
    {
      "name": "@ekklesia/contracts",
      "version": "0.2.11",
      "file": "ekklesia-contracts-0.2.11.tgz",
      "artifact": { "sha256": "<hex>", "integrity": "sha512-…", "size": 87379 },
      "registry": { "tarball": "<url>", "sha256": "<hex>", "integrity": "sha512-…", "publicRead": true }
    }
  ]
}
```

The promotion record (`promotionRecord: 1`) states the classification and, for each package, the
tag it moved (`latest` or `next`), what happened to it (`moved`, `already-current`, or
`kept-newer`), what that tag and `latest` name afterwards, and what happened to the placeholder
(`deprecated`, `already-deprecated`, `kept`, or `none`).

### Credentials

(The release's other credentials, and who may start a release, are in
[Releasing a version](#credentials).)

- **The first publication:** `NPM_STAGE_TOKEN`, a secret of the release environment holding a
  granular, stage-only npm token for the `@ekklesia` scope that expires after a day. It is made only
  once the last dry run is green, just before the release run: a dry run needs no credential, and
  nothing is configured ahead of the step that needs it (ADR 0108 §19). Only the staging
  step in `publish` and the promoting step in `finalize` receive it. It cannot publish a version:
  the maintainer's approval does. Made with **Bypass two-factor authentication**, as a stage-only
  token it may still move dist-tags and deprecate versions, which is what promoting needs. Without
  it, npm asks for a one-time password and promoting fails with `EOTP`, as 0.2.12's did at first
  ([The release App's key, and the npm token](#the-release-apps-key-and-the-npm-token)).
- **Every later release:** npm trusted publishing. Each package trusts this repository's
  `release.yml` in the `release` environment, with Allow npm dist-tag on, and npm exchanges the
  job's own ID token for a short-lived token for that one package. No npm token is stored at all,
  and `NPM_STAGE_TOKEN` must not exist: the workflow uses the token whenever that secret is set.
- **No token in git or in an `.npmrc`.** The tool writes a temporary npm configuration that refers to
  the variable (`_authToken=${NPM_STAGE_TOKEN}`), ignores every user, global, and project npm
  configuration, and removes it afterwards. Reads carry no credential.

### Immutability

npm refuses a second upload of a published version, and never accepts a version number again once
it has been unpublished. Immutability is Ekklesia's policy as well as the registry's:

- **A published version is never unpublished,** by anyone, for any reason. The publication tool
  deprecates only npm's `0.0.0-stage` placeholders, once. The only other deprecation is the
  maintainer's own, by hand: a security incident, or a release that can never be completed
  ([ADR 0108 §20](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)).
- **A version number is never reused with other bytes.** A version found on the registry with other
  bytes is spent: investigate how it got there, and publish the train under a new version.
- **The publisher never deletes.** The tool has no delete, unpublish, or overwrite, and its tests
  check that.

Module lockfiles record each package's integrity, so a replaced package would fail every install of
it, rather than install silently.

### Moving to another registry

Only configuration changes: the registry URL (the workflow's `EKKLESIA_PACKAGES_REGISTRY`), the
credential, and modules' `@ekklesia:registry`. Modules then regenerate their lockfiles, because a
registry's tarball URLs are its own. Package sources, the train, its manifests, and every artifact
already built stay as they are; the same bytes keep the same integrity.

### Proving the publication machinery

`pnpm test:package-publication` (`scripts/test-package-publication.sh`, the CI `package-publication`
job) runs the tool with the real npm 11.21.3, checked against its published integrity, through the
npm staging shim in front of a disposable, offline Verdaccio. In CI it stages the very artifact the
`package-release` job handed on, after checking its manifest hash. It proves:

- the first publication with the stage-only token: a run interrupted after four packages resumes
  from its evidence, staging nothing twice, and nothing is public before approval;
- a partial approval waits for the rest, and nothing is promoted while any package waits;
- the round trip is byte-identical, read anonymously;
- the first publication, a pre-release, moves `next` and deprecates the placeholders, which keep
  `latest`, and a rerun writes nothing;
- the pre-release installs by exact version, by `@next`, and by a range, with npm and with pnpm,
  while `latest` names the placeholder: a bare pnpm install gets the placeholder, and a bare npm
  install passes over it to the pre-release;
- a version already published with other bytes stops the train before anything is staged;
- a revoked token stages nothing;
- trusted publishing stages and moves `latest` with no token at all;
- `latest` never moves to a pre-release, `next` never to a full release, and neither moves back
  behind a newer version;
- a submission the run did not record stops it, and only a rejected, named package is staged again;
- the release workflow's own invocation of every phase, from a relative path, exits 75 while
  approval waits.

### The first publication

The first train published to npm is **0.2.11** (ADR 0108). The Gitea history stays as it was:
`v0.2.8` to `v0.2.10` were published there, and the `v0.2.7` tag was made before its version was set,
which is why packages for it were refused and none exist. (Until 0.2.7 a release was a version pull
request, a manually started `Publish packages` workflow, and a tag made by hand. That process is
superseded by [ADR 0070](../architecture/decisions/0070-one-workflow-releases.md).)
