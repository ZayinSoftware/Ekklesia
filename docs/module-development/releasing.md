# Releasing a module

How a first-party module makes a release on GitHub that Ekklesia's installers accept
([ADR 0108](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md),
[ADR 0141](../architecture/decisions/0141-new-first-party-modules-are-trusted-before-their-first-release.md),
[ADR 0159](../architecture/decisions/0159-a-module-release-asks-for-one-approval.md)).
Every first-party module uses the one tool described here, `scripts/module-release/` in this
repository. Signage's own copy came first, and stays in its repository until the maintainer moves it.

**Before a module's first release:**

- The module is listed in Ekklesia, and an Ekklesia release carries that list and this tool. Until then
  `plan` refuses: no installer would accept the release.
- The module's `main` has [taken up the release tool](#taking-up-the-release-tool).
- The [settings](#settings-the-release-needs) are made. Only a dry run works without them.

A release is made by one manually started workflow in the module's repository
(`.github/workflows/release.yml`), run by a listed maintainer. It sets the version, proves the result,
packages it, and records and publishes the GitHub release with its files. There is no version-bump pull
request, nobody tags by hand, and nothing follows a release: `main` always states `0.0.0-development`,
and a released version exists only in its release commit, on `release/v<version>`, under the tag, and in
the published release.

In the commands below, `$tool` is `build/release-tool/scripts/module-release`.

## Taking up the release tool

The workflow runs in the module's repository and calls files that must already be there. One reviewed
pull request in the module adds all of them, together. A module made from the template has the commands
below, but one made before the template carried this workflow has an older `ci/fetch-platform.sh`, which
ignores its arguments. With that one the workflow finds no release tool and stops at its first step
that needs it, even in a dry run.

**Two files, copied unchanged** from the Ekklesia release the module pins. `plan` compares both, byte
for byte, and refuses any other text. They name no module:

| In the module | In Ekklesia | What it is |
| --- | --- | --- |
| `.github/workflows/release.yml` | `scripts/module-release/release.yml` | The release workflow |
| `ci/fetch-platform.sh` | `scripts/module-release/fetch-platform.sh` | Fetches a pinned Ekklesia release. Without arguments: the one `ci/platform.env` pins, into `build/platform`, as `ci/integration.sh` expects. With `ci/release-tool.env build/release-tool`: the one this tool comes from |

**Two pins**, of the same form, each an Ekklesia release by its tag and full commit. The fetch refuses a
tag that no longer names the commit, and leaves nothing behind to run:

```text
EKKLESIA_PLATFORM_REPOSITORY=https://github.com/ZayinSoftware/Ekklesia.git
EKKLESIA_PLATFORM_TAG=v<version>
EKKLESIA_PLATFORM_COMMIT=<the full commit the tag names>
```

- `ci/platform.env` is the oldest Ekklesia the module supports.
- `ci/release-tool.env` is the release whose tool the module runs: the tool, the release authorization
  code and the pinned verifier all come from there, never from a copy. Every job fetches it before it is
  given a credential. The two pins move apart: a fix to the tool never changes what the module runs on.

**Three commands of the module's own**, which run only in `prepare`:

| Command | What the workflow relies on |
| --- | --- |
| `pnpm verify` | The module's whole check, without Docker |
| `bash ci/package.sh <directory>` | Leaves one Module Package and its `.sha256` in the directory, built from the commit `MODULE_SOURCE_REVISION` names, and writes the package's digest to `$GITHUB_OUTPUT` as `sha256`. The next step refuses a package that names another commit, or has no digest or another one |
| `bash ci/integration.sh <directory>` | Installs that package into the Ekklesia in `build/platform` and uses it there, and refuses one whose digest is not `EXPECTED_PACKAGE_SHA256` |

**What `main` states:** `0.0.0-development` in [the version files](#the-version-files), and who may
release, one GitHub login a line, in `.github/release-maintainers.txt`.

The module's own CI should compare the two copies on every pull request, so that a mistake shows before a
release does:

```bash
bash ci/fetch-platform.sh ci/release-tool.env build/release-tool
cmp build/release-tool/scripts/module-release/release.yml .github/workflows/release.yml
cmp build/release-tool/scripts/module-release/fetch-platform.sh ci/fetch-platform.sh
test "$(grep -rl 'release-[a]pp' .github/workflows)" = .github/workflows/release.yml
```

The last line fails when another workflow names the `release-app` environment (the brackets keep the line
from finding itself). A job on `main` that names it is given the release App's key, and nobody is asked. The
check catches a mistake; what guards the key is the maintainer's review of every change to a workflow.

Then run the workflow once as a **dry run**: it uses all of the above, and needs no credential or setting.
A newer tool is one reviewed pull request that moves the pin and copies both files again.

## Make a release

1. Make sure `main` holds what you want to release, and that CI passed on its latest commit.
2. **Actions → Release module → Run workflow**, on `main`:

   | Input | What to enter |
   | --- | --- |
   | **Version** | `MAJOR.MINOR.PATCH`, such as `0.3.1`: no `v`, no suffix |
   | **Title** | Optional. Empty: `<module> v<version>` |
   | **Notes** | Optional. Empty: notes generated from the pull requests merged since the last release. Markdown; `\n` starts a new line. A draft release made on GitHub is not read |
   | **Pre-release** | Ticked (the default before 1.0) |
   | **Dry run** | Tick it to rehearse: everything below is checked and built, nothing is changed |
   | **Abandon** | Leave it unticked. It deletes a resolved version's draft instead of releasing ([Abandon a version](#abandon-a-version)), and is refused with **Dry run** |

3. Approve the `approve` job when GitHub asks. It is the release's one approval, after every check has
   passed and before the run writes anything. The run's summary shows what you approve: the version, its
   commit, its files, and its title and notes, which are published exactly as shown. If you refuse, this
   run made nothing, and the version stays free unless an earlier run began it, which the summary says.
4. When the run is green, the release is published and immutable. Read it on GitHub; edit its notes
   there if you like, for longer ones for example (editing notes changes no file and no tag). Nothing
   else follows: `main` is not changed, and no pull request is opened.

A **dry run** checks the request, makes the release commit in the runner only, runs the whole gate,
builds the package and its corresponding source, installs that package into Ekklesia, and keeps the
result as the run's own artifact. It pushes no commit, branch, or tag, and creates no release or asset.
It doesn't read the release App's key, so a missing or damaged key shows only in **Record**, after the
approval and before anything is made. It may be run on any branch; an actual release runs only on `main`.

## What the workflow does

```text
prepare (read-only token)
  plan ─▶ commit ─▶ check ─▶ gate ─▶ package ─▶ Ekklesia ─▶ source ─▶ seal
                                                                       ║
                                          the maintainer's approval ─▶ approve
                                                                       ║
  record (App token) ─▶ verify (read-only token) ─▶ authorize (ID token) ─▶ finalize (App token)
```

| Phase | What it does |
| --- | --- |
| **plan** (`$tool/release.py plan`) | Refuses unless the user who started the run and the user who triggered this attempt are listed in `.github/release-maintainers.txt`, the run is on `main` (or is a dry run), the run's commit is still `main`'s tip, CI passed on it, the Ekklesia it runs from lists this repository and the module id its manifest states (`deploy/module-catalog`), the two files the module keeps unchanged are this tool's ([Taking up the release tool](#taking-up-the-release-tool)), and the version is valid and new (below). CI counts only when the GitHub Actions app ran each check `main`'s rules require for `ci.yml` on that commit (ADR 0108 §3). Reads the rulesets as far as its read-only token can, so one that would stop the release App is found before anything is built. Refuses unless both [environments](#settings-the-release-needs) admit only `main` and `release` has a required reviewer; a dry run only says so. [One release at a time](#one-release-at-a-time): refuses while another version is unresolved, a version `main`'s record lists, or a line of that record that does not hold, checking the record and other versions' releases with Ekklesia's pinned verifier. Decides `fresh` or `resume`, and the title and notes: what was typed, or generated |
| **commit** | Makes the release commit: `main`'s tip with only the version edit applied, written with Git's plumbing, authored `Module release workflow <release@module.invalid>`, message `chore(release): <version>`. Verifies it is exactly its parent plus that edit. Nothing is pushed: it reaches `record` as a Git bundle |
| **check** | In a checkout of the release commit: it is that commit, unmodified, and every versioned file states the version |
| gate | `pnpm install --frozen-lockfile` and the module's own checks (`pnpm verify`), on the release commit |
| package | `ci/package.sh`, once, with the release commit as the package's source revision; `$tool/release_assets.py verify-package` |
| Ekklesia | The exact package installed into the lowest Ekklesia its range admits (`ci/platform.env`), by the module's own integration test (`ci/integration.sh`) |
| source | `ekklesia-corresponding-source acquire`, `build`, `verify` |
| **seal** | [The release files](#what-the-workflow-does) (`$tool/release_assets.py verify`), the package naming this version and the release commit, and the manifest inside the package byte-for-byte the release commit's, and every file under the 2 GiB GitHub allows in a release. Writes the [release manifest](#the-release-manifest) and `release-state.json`, writes what the maintainer is asked to approve to the job's summary, and reports the SHA-256 of the release manifest, and of the title and notes shown there, as the job's outputs |
| **approve** (job) | Waits in the `release` environment for the maintainer. It holds no token, secret or variable and does nothing else. Every job below needs it, so until it has passed nothing is written or signed |
| **record** (job) | Checks who started this attempt and that the release manifest, title and notes it received are the ones `prepare` sealed and showed (by SHA-256; every later job checks it too), then, with the release App's token: re-verifies the commit against `main` (which must not have moved since `prepare`, unless the version was already recorded), checks [one release at a time](#one-release-at-a-time) again against `main` as it is now, with the drafts its token sees, refuses if a ruleset would stop the App, prepares a **draft** release with the approved title and notes (refusing one that has other text of its own, which nobody was shown), pushes `release/v<version>` and tag `v<version>` at the release commit, and uploads every missing file and the release manifest, reading each back. Hands the bytes it read back to `verify`. Nothing is published |
| **verify** (job) | Read-only: the job's own `contents: read` token, no environment and no App token. A read-only token cannot see a draft, so it checks the draft's files as `record` read them back: exactly the files the sealed release manifest names, each once, byte for byte, with the digest GitHub lists. Then it checks again what it can prove for itself: the tag and `release/v<version>` are the release commit, which is the manifest's base with only the version edit; the read-back package names the version and that commit and carries its manifest; and Ekklesia's redistribution gate (`ekklesia-corresponding-source verify`), with the tools the tag locks, passes the read-back package, corresponding source and metadata |
| **authorize** (job) | Signs the [release authorization](#the-release-authorization), with the job's own ID token and no environment, App token or secret. Checks who started this attempt and the release manifest's SHA-256, and that `main`'s record does not list the version, and looks for an earlier authorization of the version, in its kept copy and then in GitHub's attestation store, with its read-only token. With none, it signs from a run at the release manifest's base, through `actions/attest`; with one of exactly this release, it signs nothing and hands that one on. Either way it verifies the authorization with Ekklesia's pinned verifier over every file, as an installer does, and hands it on with its SHA-256 |
| **finalize** (job) | Checks who started this attempt and the release manifest's SHA-256, and that `main`'s record does not list the version, fetches Ekklesia's code and verifier before it holds a credential, then, with the release App's token: verifies everything again, takes the authorization only at the SHA-256 `authorize` reported, keeps it with the release manifest on `release-authorization/v<version>`, publishes the release with it, under the approved title and notes, as the release manifest classifies it (GitHub's latest release only moves forward, never to a pre-release), and reads it back **without** a credential until GitHub reports it published and immutable, with every file's exact bytes and the authorization verifying over what anyone downloads |
| **check-abandon** (job, instead of a release) | Only with **Abandon** ticked, on `main`, and nothing of a release runs. Read-only, before the maintainer is asked: refuses a dry run, a user `.github/release-maintainers.txt` does not list, a version `main`'s record does not list, and [environments](#settings-the-release-needs) that are not set up as a release needs them |
| **abandon** (job, instead of a release) | Once `check-abandon` has passed and the maintainer has approved the `approve-abandon` job. Checks who started this attempt, fetches Ekklesia's code and verifier before it holds a credential, then, with the release App's token: refuses unless `main`'s record lists the version and every line of it holds, then deletes the version's drafts. The tag and the release branch stay ([Abandon a version](#abandon-a-version)) |

The release files are, for version `X.Y.Z` of a module whose package runs on `<target>`:

```text
<id>-X.Y.Z-<target>.tar.gz                              the Module Package
<id>-X.Y.Z-<target>.tar.gz.sha256
ekklesia-release-manifest.json                          the release manifest
ekklesia-release-authorization.sigstore.json            the release authorization
```

`<target>` is `any` for a module with no native code, such as one made from the template. A package with
a native dependency names its platform, such as `linux-x64-glibc`, and when the redistribution gate
([Distributing a native package publicly](README.md#distributing-a-native-package-publicly)) says that
dependency needs its corresponding source, the release also holds:

```text
<id>-X.Y.Z-<target>-corresponding-source.tar.gz
<id>-X.Y.Z-<target>-corresponding-source.tar.gz.sha256
<id>-X.Y.Z-<target>.redistribution.json
<id>-X.Y.Z-<target>.source-notice.txt
```

The tool takes all four or none. It does not decide which: the gate does, on the package `prepare` built
and again on the one the draft served, so a workflow always runs it in both jobs.

### The release manifest

`ekklesia-release-manifest.json` says what the release is, in the format Ekklesia's verifier reads on
every release it installs (`parseReleaseManifest` in `deploy/scripts/release-authorization.mjs`). It
names the repository, the version, the tag, the release branch, the release commit and its base (the
`main` commit it was made from), the run that sealed it, whether the release is a **pre-release**, the
SHA-256 and size of every other file, no npm packages, and `main`'s rules and the CI evidence
the release was checked against. The release authorization signs it.

The **pre-release classification is the manifest's**: `finalize` publishes the release as the manifest
says, whatever the draft was changed to on GitHub. `record` and `finalize` trust what `prepare` handed
on only once its release manifest has the SHA-256 `prepare` reported and every other file and the state
agree with it.

The **title and notes are the approved ones**. They are not in the manifest, so `prepare` reports their
SHA-256 beside its own, and every later job refuses others. `finalize` publishes them. If the draft's
text was changed since the approval, it publishes nothing and leaves the draft as it is.

A new run of a recorded release seals its own manifest, naming its own run. While the release is a
draft, `record` replaces the earlier run's manifest only when both describe the same release: the same
version, commits, classification and files. A run that would release it differently, as a full release
instead of a pre-release for example, is refused before anything is written; run it again as the release
the draft describes.

### The release authorization

`ekklesia-release-authorization.sigstore.json` is a Sigstore bundle: Ekklesia's release authorization
statement (its `authorizationStatement`, predicate `release-authorization/v1`) of the release manifest
and every other file by SHA-256, signed by `authorize` with the release workflow's own identity on
`main` (ADR 0108 §18). Every Ekklesia installer verifies it with
Ekklesia's pinned verifier before it trusts anything the release carries, and `authorize` and
`finalize` verify it the same way. The signature names the run's commit, which Ekklesia's verifier
requires to be the release manifest's base, so only a run at that commit signs, and only the run that
sealed the release manifest.

#### One authorization per version

A version is authorized once. `authorize` looks for an earlier authorization before it signs: in the
kept copy first, then in GitHub's attestation store by the SHA-256 of every file. One of exactly this
release (the same release manifest and files) is handed on and nothing new is signed; one of another
release manifest or other files stops the run, and nothing is signed.

`finalize` keeps the authorization and the release manifest, before it publishes anything, as a commit
of its own with no parent on `release-authorization/v<version>`. Rulesets let only the release App create
it, and nobody, the App included, move or delete it, so it is beyond the reach of anyone with Write. The
release manifest names every other file by its SHA-256. The files themselves are not kept there: GitHub
refuses a push with a file over 100 MiB, and a library's source archive can be larger. A kept copy is
never changed: `finalize` compares an existing one with what it publishes, and refuses one that is not a
single parentless commit of this authorization and release manifest. The tool of Ekklesia 0.2.13 also
kept the release's other files; such a copy still counts when each of them is this release's, byte for
byte.

Before it keeps or publishes anything, whether the copy is new or was kept by an earlier attempt,
`finalize` checks those rulesets. Only a repository administrator is shown who may bypass a ruleset, so
an administrator verifies them ([Verifying the rulesets](#verifying-the-rulesets)), and `finalize` trusts
that verification only while GitHub says none of them has changed since. The App's own token also shows
that it cannot bypass the rules that stop the copy moving or being deleted.

So once a run's `authorize` has signed, **finish that run by re-running its failed jobs**: the rerun
keeps the run's own inputs, commit, and run number, and hands on what it signed. A new run of an
authorized version is refused until `finalize` has kept the authorization.

Until then, a new run's `record` never replaces the signed release manifest on the draft, which may be
the only copy of what was signed outside the signing run's artifact. Once it is kept, a new run of the
same version may also finish it. The new run seals its own release
manifest, which names its own run, but it publishes the kept release manifest and authorization instead,
with the files it built itself, and it signs nothing. It does so only when the kept release manifest is of
exactly this release: it differs from the run's own only in the run and what that run found about `main`,
so it names the same files, by SHA-256, as this run built. `finalize` replaces this run's own release
manifest on the draft with the kept one before it publishes. A kept copy of anything else stops the run,
and nothing is published for that version.

So a new run must build the same bytes again. When it cannot, re-running the signing run's failed jobs
can still finish the version, because they use the files that run built. GitHub allows that for 30 days
after the run started. After that the version is [recorded `unavailable`](#one-release-at-a-time), with
the two files the kept copy holds.

### Which versions are allowed

The version must be the **next patch, minor, or major** after the highest released version: every
`v*` tag and every published release, never `main`'s files (which always state `0.0.0-development`). A
first release may be any version. With `0.3.0` the highest, that is `0.3.1`, `0.4.0`, or `1.0.0`. A
version that exists is never reused, a skipped version (`0.30.0` for `0.3.0`) is refused as a likely
typo, and older lines receive no release.

A module that was released somewhere else first lists those versions in
`.github/earlier-releases.txt`, one a line (ADR 0108 §13), and they count as released too. The file
changes only in a reviewed pull request, and a line that is not a version, or a version listed twice,
stops every run. A module that never was has no such file.

### One release at a time

A version is **unresolved** from the moment its tag or `release/v<version>` branch exists until one of
these holds (ADR 0108 §20):

- **Finished.** It is installable under Ekklesia's checks. Its release is published and immutable, and
  holds its release manifest, its authorization, and exactly the files that manifest names, with the
  SHA-256 it gives each. The authorization, downloaded as anyone downloads it, verifies over that
  manifest with Ekklesia's pinned verifier, as an installer verifies it. As the installer also checks,
  its tag and its release branch both name the release commit that manifest names, whose only parent
  is the manifest's base, in `main`'s history. A published release alone does not finish a version.
- **Resolved by the maintainer.** `.github/unfinished-releases.txt` on `main` lists it. Only a reviewed
  pull request with the maintainer's code-owner review changes that file.

Another unresolved version stops every run. Finish it by running the release again with that version
(or, once its run has signed, by re-running that run's failed jobs), or resolve it in the record.
`plan` checks this, and `record` checks it again against `main` as it is then, before it writes
anything. Evidence that cannot be read is a refusal. A version the record lists is **spent**: no run
records, authorizes, keeps or publishes it, and the next release takes the next version. `authorize`
and `finalize` read the record on `main` again before anything else, and a record they cannot read,
or one with a line that is not one of the two forms below, stops them: whether the version is spent
cannot be told from it. A `main` with no record at all lists nothing.

The record has two resolutions, one line each. A `#` starts a comment, so a reason never holds one:

```text
<version> abandoned <YYYY-MM-DD> <reason>
<version> unavailable <YYYY-MM-DD> sha256:<release manifest digest> <reason>
```

- **`abandoned`** is for a version that was **never authorized**. Every run checks that
  `release-authorization/v<version>` does not exist. `record`, whose token sees drafts, also checks
  that no draft of the version carries an authorization, and that GitHub's attestation store holds
  none by the SHA-256 of any file on its drafts. The store can be read only by a file's SHA-256, so once
  the drafts are gone, the kept copy is what is left to check. An authorized version is never
  abandoned.
- **`unavailable`** is for an authorized version that can no longer be published, such as one whose
  authorizing run can no longer be re-run before `finalize` kept it. Its pull request adds three
  files:
  - the line;
  - the authorization bundle, as `.github/release-authorizations/v<version>.sigstore.json`. It is in
    the authorizing run's `release-authorized` artifact, on the kept copy, or in GitHub's attestation
    store under the release manifest's SHA-256;
  - the release manifest it authorizes, byte for byte, as
    `.github/release-authorizations/v<version>.manifest.json`. Any copy whose SHA-256 is the line's
    digest is that manifest, wherever you find it: on the draft, in the run's `release-prepared`
    artifact, or on the kept copy.

  Every run checks this record against `main` alone. The manifest must be there with the line's digest,
  and the bundle must verify over it with the pinned verifier. Nothing is read from a draft or a branch,
  so deleting the draft never reopens the version. A missing file, or a manifest with other bytes,
  resolves nothing, and the run says which file is wrong.

No published release may name a recorded version, because no release run made it: look at it before
running again. A version whose authorization was signed, but whose release manifest survives nowhere,
cannot be recorded. It stays unresolved and stops every run until the maintainer decides it in a new
ADR.

### Abandon a version

Once `main`'s record resolves a version, its draft release is a leftover. **Abandon** deletes it:

1. Record the version in `.github/unfinished-releases.txt` through a reviewed pull request, as above,
   and merge it.
2. **Actions → Release module → Run workflow**, on `main`, with the version and **Abandon** ticked,
   and **Dry run** not ticked: abandon deletes, so a run with both is refused. Nothing else runs: no
   `prepare`, no release. `check-abandon` first checks, with a token that can only read, that the
   version is recorded and that GitHub will ask you and only `main` reaches the App's key, as a release
   does. Until it has passed, you are not asked and no credential exists.
3. Approve the `approve-abandon` job when GitHub asks. `abandon` then runs with the release App's token.

It refuses unless `main`'s record lists the version and every line of that record holds, checked as
every run checks it, with the drafts the App's token sees: no published release names a recorded
version, and an `abandoned` one has no authorization, in the kept copy, on a draft, or in GitHub's
attestation store. So it never deletes the draft of an authorized version recorded `abandoned`, and
never the draft of an `unavailable` one until `main` holds its bundle and release manifest. Then it
deletes every draft of the version. The tag, the release branch and any kept copy stay, and the version
stays spent. Deleting a draft resolves nothing by itself: the record does. Running it again deletes
nothing more.

**When it was the module's first release**, Ekklesia's own next release refuses until the module has
released, or until Ekklesia records the version as abandoned too
([First-party modules](../development/releases.md#first-party-modules)). Tell Ekklesia's maintainer.

### The version files

The release edits exactly these, and only their version line:

| File | Line |
| --- | --- |
| `package.json` | `"version"` |
| `ekklesia.module.json` | `"version"` |
| `src/version.ts` | `export const MODULE_VERSION`, which the module's server and its UI artifacts report |

On `main` all three state **`0.0.0-development`**: valid SemVer, so pnpm, the manifest validators,
and the packager accept it, and never a release. A development package (CI's, or one built locally) is
`<id>-0.0.0-development-<target>.tar.gz`, reports `0.0.0-development` to Ekklesia, and records
its Git revision as the package's source revision. The release commit is the only place a release
version is written. `pnpm-lock.yaml` records no version of the module itself, so it never changes.
**`compatibility` is never touched**: a new version admits exactly the Ekklesia the reviewed `main` admits. Widening
or narrowing the Ekklesia range is a reviewed pull request, tested by CI against each Ekklesia it
claims, never a side effect of a release. Never edit the version files by hand to prepare a release.

## When a release fails

A release run never deletes, moves, or overwrites anything, so **run the workflow again with the same version**: it
reads what exists and finishes the release. The run's log says where it stopped. Once a run's
`authorize` job has signed, **re-run that run's failed jobs** instead
([One authorization per version](#one-authorization-per-version)).

| It stopped | What exists | What to do |
| --- | --- | --- |
| Refused (the message says why), or any `prepare` step | nothing | Fix the cause and run again. No version is spent |
| **Plan** or **Record**: "v<version> is still unresolved" | another version's tag or release branch, and perhaps its draft | Finish that version: run the release again with it, or re-run the failed jobs of the run that authorized it. If it can never be finished, resolve it in `.github/unfinished-releases.txt` ([One release at a time](#one-release-at-a-time)) |
| **Plan** or **Record**: "v<version>'s published release does not finish it" | a published release that is not immutable, holds other files, whose authorization does not verify, or whose tag or release branch is missing or names another commit | Tell the maintainer. No run can finish it, and it stops every run until the maintainer looks at it, removes it if nobody may rely on it, and records the version ([One release at a time](#one-release-at-a-time)) |
| **Plan** or **Record**: "... records <version> as abandoned, but it has a release authorization" | an authorized version recorded as abandoned | Correct the record: finish the version, or record it `unavailable` with its bundle and release manifest |
| **Plan** or **Record**: "... records <version> as unavailable, but main has no ...", "is not the release manifest it names", or "does not verify" | a record whose files on `main` are missing or wrong | Add or correct the named file on `main` in a reviewed pull request |
| **Plan**: "Version <version> was abandoned" or "is recorded unavailable"; **Authorize** or **Finalize**: "the version is spent" | the spent version's traces | Nothing more is released as that version: release the next one |
| **Authorize** or **Finalize**: "... is not a record this run can read" | the version's tag, branch and draft | Correct `.github/unfinished-releases.txt` on `main` in a reviewed pull request, then re-run the failed jobs |
| **Check-abandon** or **Abandon**: "<version> is not recorded", or a line of the record that does not hold | the version's tag, branch and draft, unchanged | Record the version, or correct the named line, through a reviewed pull request, then run **Abandon** again |
| **Plan** or **Check-abandon**: "The environment ... does not exist", "does not admit only the branch main", "has no required reviewer", or "could not be read" | nothing new | Correct the environment ([Settings the release needs](#settings-the-release-needs)), run again |
| **Approve**: refused, or never answered | nothing new | Nothing to undo. Run again when you want the release |
| **Record**: "The draft release of v<version> on GitHub has ... of its own" | a draft with a title or notes the approval did not show | Run again with that text typed into **Title** and **Notes**, or remove it from the draft first. The title an earlier run was given is typed again too |
| **Finalize**: "The title or notes of v<version>'s draft release on GitHub were changed after the approval" | an authorized draft and its kept copy; nothing published | Copy the new text if you want it. On the draft, put back the title and notes the run's summary shows, or clear them, then re-run this run's failed jobs. Once it is published, edit its notes there |
| Any later job: "The title and notes in release-state.json are not the ones `prepare` showed" | nothing new | Run the workflow again; do not re-run only the later job with an artifact from another run |
| **Record**, minting the App's token: no private key | nothing | The `release-app` environment has no `MODULE_RELEASE_APP_PRIVATE_KEY` ([Settings the release needs](#settings-the-release-needs)): add it, then re-run the failed jobs |
| **Record**, minting the App's token: `Invalid keyData` or `DECODER routines::unsupported` | nothing | The key is stored but damaged: one dash missing from its first line is enough. Set `MODULE_RELEASE_APP_PRIVATE_KEY` again to the whole file GitHub gave you, its first and last lines included, then re-run the failed jobs |
| **Record**: "Ruleset ... restricts creating ..." | nothing | Make the release App a bypass actor of that ruleset ([Settings the release needs](#settings-the-release-needs)), run again |
| **Record**: "main has moved" | nothing | Run again: a new run releases `main`'s current tip |
| **Record** or **Finalize**: "has other bytes than the artifact" | a draft release with a stray file | Delete the named file from the **draft** on GitHub, run again |
| **Record** or **Finalize**: "holds files this release did not build" | a draft with an extra file | Delete that file from the draft, run again |
| **Record**: "The draft's files changed while they were read back" | a draft someone changed during the run | Look at the draft on GitHub: delete any file this release did not build, then run again |
| **Record** or **Finalize**: "draft releases name v<version>" | several drafts for the tag | Delete all but one draft, run again |
| **Record**: "holds the ekklesia-release-manifest.json of another release" | a draft that an earlier run made as another release | Run again as the release the draft describes: the message says whether it is a pre-release |
| **Record**, **Verify** or **Finalize**: "was not handed on" or "is not the one `prepare` sealed" | nothing new | Run the workflow again; do not re-run only the later job with an artifact from another run |
| **Verify**: "as the draft served it has other bytes", "lists another digest", or "does not name" | a draft that differs from what was sealed | Look at the draft on GitHub: delete any file the release manifest does not name or that has other bytes, then run again |
| **Verify**: "lists no digest" | a draft file GitHub records no digest for | Delete that file from the draft and run again: the new run uploads it, and GitHub records its digest |
| **Plan**: ".github/workflows/release.yml is not the release workflow this tool was proven with", or "ci/fetch-platform.sh is not the command this tool is fetched with" | nothing | Copy the file from the Ekklesia release `ci/release-tool.env` pins, unchanged, in a reviewed pull request ([Taking up the release tool](#taking-up-the-release-tool)) |
| The first step after **Fetch the pinned release tool**: no such file under `build/release-tool` | nothing | The module's `ci/fetch-platform.sh` ignored its arguments: copy the one this tool comes with, as above |
| Any phase: "The Ekklesia release this tool comes from does not list this repository" | nothing new | Add the module to Ekklesia (ADR 0141), and pin the Ekklesia release that lists it in `ci/release-tool.env` |
| **Plan**: "... states the module id ..., which is not the module Ekklesia lists for ..." | nothing | Correct `id` in `ekklesia.module.json`: a module's id is the one Ekklesia lists for its repository |
| **Authorize**: "This run is at ..., not v<version>'s base" | a draft, nothing signed | `main` moved on after the release was recorded. Re-run the failed jobs of the run that recorded it: it runs at the base |
| **Record**: "holds the ekklesia-release-manifest.json that v<version>'s release authorization signed, and that authorization is not kept yet" | a draft holding an earlier run's signed release manifest | The new run leaves the draft alone, so the signed manifest survives. Re-run the failed jobs of the run that signed it ([One authorization per version](#one-authorization-per-version)) |
| **Authorize**: "already authorized ... for another release manifest", or "with other files" | an authorization signed by another run, not yet kept | Re-run the failed jobs of the run that signed it ([One authorization per version](#one-authorization-per-version)). Never sign again |
| **Authorize** or **Finalize**: "release-authorization/v<version> keeps another release", "holds other files than this release carries", "keeps another ... than the one this run sealed", or "holds no ekklesia-release-manifest.json" | a kept authorization of a release other than this run's | Nothing more is published for that version. Run the release again exactly as the kept release manifest describes it, or tell the maintainer ([One authorization per version](#one-authorization-per-version)) |
| **Authorize**: signing or verifying (network, Sigstore) | a draft; perhaps an authorization in GitHub's store | Re-run this run's failed jobs: it hands on what this run signed |
| **Finalize**: "No repository administrator has verified the rulesets", "changed after a repository administrator verified it", "No verified ruleset stops anyone but the release App creating", or "No verified ruleset that nobody may bypass stops anyone" | an authorized draft; perhaps its kept copy; nothing published | Add or correct the `release-authorization/v*` rulesets ([Settings the release needs](#settings-the-release-needs)), [verify them](#verifying-the-rulesets), then re-run this run's failed jobs |
| **Authorize** or **Finalize**: "is not one parentless commit", or "holds something other than plain files" | a `release-authorization/v<version>` this tool did not keep | Nothing is signed or published from it, and it is never changed. Tell the maintainer: someone who may bypass the rulesets made it |
| **Finalize**: "could not be created, so the authorization is not kept" | an authorized draft; nothing kept or published | GitHub's reason, when it gave one, ends the message. A ruleset (GH013): correct it ([Settings the release needs](#settings-the-release-needs)), [verify the rulesets](#verifying-the-rulesets), then re-run this run's failed jobs. A file over 100 MiB (GH001): the tool this run used cannot keep the authorization, and a re-run uses the same one. Record the version `unavailable` ([One release at a time](#one-release-at-a-time)), and release the next one with a newer tool. No reason: re-run this run's failed jobs |
| **Prepare**, at the seal: "GitHub takes only files under 2 GiB into a release" | nothing | Make the file it names smaller in a pull request, then run again |
| **Finalize**: "is not the release authorization `authorize` verified and handed on" | an authorized draft | Re-run this run's failed jobs, `authorize` included |
| **Finalize**: "is not immutable" | a published release | Turn on immutable releases ([Settings the release needs](#settings-the-release-needs)). The published release cannot be made immutable afterwards: tell the maintainer, who decides whether to release the next version |
| **Record**, or the run was cancelled or the runner died before `authorize` signed | perhaps the branch, the tag, a draft | Run again |
| **Finalize**, or the run was cancelled or the runner died after `authorize` signed | an authorized draft; perhaps its kept copy | Re-run this run's failed jobs |
| The version is "already released" | everything | Done: nothing to do |

A rerun after `release/v<version>` exists is a **resume**: it releases that recorded commit, never a
new one, even if `main` has moved on. It rebuilds and re-proves the package, which is byte-for-byte
reproducible, so files already on the draft match.

Do not delete `release/v<version>`, the tag, or a published release to retry. Do not edit
`release/v<version>`: a branch that is not exactly `main` plus the version edit is refused.

### A tag or release made by hand

The workflow refuses a version whose tag or published release exists without a `release/v<version>`
branch: something other than this workflow made it, so it cannot vouch for what the tag names. Before
this workflow existed, a release could be begun by creating it by hand, which tags `main`'s tip, whose
files state the *previous* version.

If that tag was **never part of a working release** (its release has no package files, and nobody has
installed from it), a maintainer may clear it:

1. Copy the release's title and notes.
2. Delete the release on GitHub (the release's **Delete** button). This keeps the tag.
3. Delete the tag (**Tags**, the tag's menu, **Delete tag**). A ruleset that protects `v*` tags must
   allow it, so this is an owner's step.
4. Run **Release module** with that version, and type the title and notes into **Title** and **Notes** if
   you want to keep them.

If anyone may have installed from that tag, do not clear it: release the next version instead.

## Settings the release needs

The maintainer makes these before the first release; nothing in the workflow configures them.

| Where | What | Needs |
| --- | --- | --- |
| `.github/release-maintainers.txt` | who may run a release | a reviewed change to `main` |
| A GitHub App owned by the organization, installed on this repository only | the only credential that pushes `release/v*`, `release-authorization/v*` and the tags and manages releases, in `record`, `finalize` and `abandon` | **Contents: Read and write** and nothing else. Never give it push access to `main` |
| Variable `MODULE_RELEASE_APP_ID` | the App's numeric ID, by which `plan` and `record` find it among the rulesets' bypass actors | the repository's Actions variables |
| Variable `MODULE_RELEASE_APP_CLIENT_ID` | the App's client ID, to mint its token | the repository's Actions variables |
| Environment `release` | the one approval: only `approve` and `approve-abandon` run in it, and it holds no secret or variable | **Deployment branches**: `main` only; **Required reviewers**: the maintainer |
| Environment `release-app` | holds the App's key; only `record`, `finalize` and `abandon` run in it | **Deployment branches**: `main` only; no required reviewer, or every one of those jobs asks again |
| Secret `MODULE_RELEASE_APP_PRIVATE_KEY` | the App's private key | a secret of the `release-app` environment only |
| Rulesets for `refs/heads/release/v*` and `refs/tags/v*` | only the App creates them, and nobody moves or deletes them | one ruleset restricting creation, with the App as its only bypass actor; another restricting updates and deletions, with no bypass |
| Rulesets for `refs/heads/release-authorization/v*` | the kept authorization: only the App creates it, and nobody moves or deletes it | one ruleset restricting creation, with the App as its only bypass actor; another restricting updates, deletions and force pushes, with no bypass. `finalize` refuses to keep or publish anything without them |
| Variable `MODULE_RELEASE_AUTHORIZATION_RULESETS` | those rulesets, as an administrator verified them | a variable of the `release-app` environment, set to what `release.py rulesets` prints ([Verifying the rulesets](#verifying-the-rulesets)), and set again after any change to them |
| Immutable releases | a published release's files and tag can never change | **Settings → General → Releases**: enable release immutability |
| The Actions job token | reading in `prepare`; signing in `authorize` | `contents: read`, `checks: read`, `actions: read` in `prepare`, and `contents: read`, `id-token: write`, `attestations: write` in `authorize` only, which the workflow sets |

No credential pushes to `main`, and `main`'s protection is untouched. A ruleset that would stop the App
is found by `plan` as far as its read-only token can see, and always by `record` before anything is
written.

### Moving from three approvals to one

The first release workflow asked before `record`, `authorize` and `finalize`, and one environment,
`release`, held the key. A module set up that way changes over between two releases, in this order:

1. Make the `release-app` environment as above. A stored key can't be read back, so generate a second
   private key for the same App and add that one. Set `MODULE_RELEASE_AUTHORIZATION_RULESETS` in it to
   the value it has in `release`: no ruleset changes, so it stays true. The old workflow doesn't notice.
2. Merge the pull request that moves the pin in `ci/release-tool.env` and copies both files again.
3. Delete the secret and the variable from `release`, and the App's old private key.

A dry run then says whether both environments are right. If step 1 was missed, a release stops before
anything is built. A dry run doesn't read the new key: a damaged one stops the next release in **Record**
([When a release fails](#when-a-release-fails)).

### Verifying the rulesets

GitHub shows who may bypass a ruleset only to someone who may edit it, so neither the App nor the job
token can see whether anyone else may create, move or delete a kept authorization. A repository
administrator checks the `release-authorization/v*` rulesets with their own credential, and the release
keeps that check as the `release-app` environment's variable. From a clone of the module, with the
pinned Ekklesia release fetched as the workflow fetches it, signed in to `gh` as an administrator:

```bash
GITHUB_SERVER_URL=https://github.com GITHUB_REPOSITORY=ZayinSoftware/<module> \
RELEASE_APP_ID=<the App's numeric ID> RELEASE_TOKEN="$(gh auth token)" \
python3 build/release-tool/scripts/module-release/release.py rulesets
```

It refuses, and prints no value, unless a ruleset restricts creating `release-authorization/v*` with the
release App as its only bypass actor, and rulesets with no bypass at all restrict updating and deleting
it. Otherwise it prints one line: each such ruleset, what it was checked for, and when GitHub last
changed it, in UTC. Set that line as the variable, for example with
`gh variable set MODULE_RELEASE_AUTHORIZATION_RULESETS --env release-app --body '<the line>'`.

`finalize` compares each ruleset's last change with the line. Any change to one of them, its bypass
list included, makes `finalize` refuse until an administrator verifies them again and sets the new line.
It compares the moment, not the text: GitHub writes a ruleset's times in the reader's time zone, so an
administrator and the App read the same change differently.

## Testing the tool

```bash
bash scripts/test-module-release.sh
```

`tests/module-release/test_release.py` runs every phase as a module's workflow does against a fake
GitHub (`fake_github.py`) that serves the API, uploads, downloads, and Git over HTTP, and enforces the
rulesets with the release App as their only bypass. The release authorization is signed by this
repository's test Sigstore instance (`tests/test-sigstore.ts`) and verified by the real pinned `gh`,
given only that instance's root, as `tests/release-authorization.integration.ts` does. CI runs it in the
release automation check. `EKKLESIA_TEST_GH_ARCHIVE` may name an already acquired verifier archive.
It also takes the tool up as a module does: in a clean checkout, with the workflow's own commands, it
fetches the tool and the platform from two pinned releases and runs the fetched tool, and it proves that
a pin that does not hold leaves no tool to run.

`tests/module-release-workflow.test.ts`, in `pnpm test`, checks what the workflow may do: which job holds
what, in which order, and that nothing runs from anywhere but the pinned release.

What they cannot show is a module's real package and that package's install into Ekklesia: the release's
own gate proves those, and so does a dry run.
