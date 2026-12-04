# 0070: A release is one manually started workflow, and its version commit lives on a release branch and under the tag, never on `main`

- Status: Accepted
- Date: 2026-10-21
- Extends: [0053](0053-standalone-module-development-packages.md) (the coordinated package train and
  its release steps are unchanged; this decides who runs them, in what order, and where the version
  lives), [0054](0054-public-package-reads-before-launch.md) (publishing stays one restricted,
  credentialed process, and published versions stay immutable)
- Refined by: [0071](0071-release-accepts-the-merged-pull-requests-ci.md) (what counts as "CI passed on the
  commit being released")
- Amended by: [0108](0108-github-native-releases-and-npm-staged-publishing.md) (the sequence: the
  release branch and tag before any package; the publish job's credentials; where a draft's notes
  come from; the `allow_incompatible_modules` override in the update below is removed, §12)
- Supersedes, in part: `docs/development/releases.md`'s earlier process (a `chore(release): prepare X`
  pull request, a separate `Publish packages` workflow, and a tag made by hand afterwards), which is
  replaced by the workflow below. No other ADR changes.

> **Update — first-party module ranges (Stage 2 implementation plan, task 2; #153).** The `prepare`
> job also checks that every module listed in `.github/first-party-modules.txt` admits the version
> (its latest published release's `compatibility.platform`), and refuses it otherwise, unless the
> maintainer names the module in the `allow_incompatible_modules` input. See
> [Releases](../../development/releases.md#first-party-modules).

> **Update — see [ADR 0082](0082-versions-come-from-releases-not-main.md).** Released versions come
> from release tags and published releases. `main` states its line's development version
> (`0.2.0-development`), not the last release, and a new minor line is released by the version edit
> like any other after a reviewed change moves the line. That supersedes "its version fields stay at
> the base of the line" below and the minor-release path that released a commit of `main` as it is.

## Context

A release needed three separate human steps, in this order, and nothing checked that they agreed:

1. a pull request that edited the version in sixteen files, so that the tagged commit would carry it;
2. a manually started `Publish packages` workflow on `main`;
3. a tag and a Gitea release made by hand.

`v0.2.7` shows what that lets through. The tag was made on the merge commit of the last feature pull
request, whose package files still said `0.2.6`. The publish workflow refused, correctly and before it
sent anything, with `The release is version 0.2.6, not the requested 0.2.7.` No `0.2.7` package exists;
all nine packages still stop at `0.2.6`. But `v0.2.7` is now a tag that no package matches, and by
Ekklesia's own rule a tag is never moved or reused, so that version is spent.

Three facts about this installation shape the answer:

- **`main` is protected.** It needs one approval and eight passing checks, and no one may push to it
  directly (`user_can_push` is false for a write collaborator). A workflow's job token must not be
  assumed to bypass that, and it should not.
- **Gitea 1.27 Actions** honour `workflow_dispatch` inputs and `concurrency`, but what the job token
  may do is a server setting that is not readable through the API, and repository secrets reach
  workflows run for pull requests from branches of the same repository. So a credential that could
  push to `main` would let anyone with write access skip review.
- **Everything irreversible is cheap to avoid and expensive to repair.** A published package version
  is never deleted or replaced (ADR 0054), and a tag is never moved.

## Decision

### One workflow, started by hand

`.github/workflows/release.yml` is **Release Ekklesia**. A maintainer opens Actions → Release Ekklesia,
enters a version, and runs it. Nothing else starts it: no pull request, push, schedule, or other
workflow. It replaces `Publish packages`, which is removed: there is one path to the registry.

Inputs: the `version`; optionally a `title` and `notes`; `prerelease` (default on, as every release
before 1.0 is); and `dry_run`.

### Where the version lives: on the release, not on `main`

The workflow makes a **release commit**: exactly the commit being released (the tip of `main`) with the
version edit applied, and nothing else. That commit is

- pushed as the branch `release/v<version>` (a new, unprotected namespace), and
- the commit the tag `v<version>` points at.

The packages' recorded source revision (`ekklesia-package-train.json`), the tag, the branch, and the
files inside every tarball all describe that one commit, and its package files say the new version. A
tag can never again name a commit whose files say another version.

**`main` is not written to.** Its version fields therefore stay at the base of the line, and lag the
latest release by design. That is acceptable because nothing reads `main`'s version to decide a
release: the next version is derived from every tag and every published package version, and the
release commit is rebuilt from `main`'s current files each time. The cost is that a development
checkout of `main` reports the base version until the next minor line, and that `git describe` on
`main` does not see the release tags. A minor release (`0.3.0`), which moves compatibility ranges in
modules, fixtures, and examples, remains a reviewed pull request: the workflow refuses it
(`docs/development/releases.md`).

This is the one design that needs no change to branch protection, no push credential for `main`, and
no second pull request. Writing the version to `main` would need an identity that is allowed to
bypass review, and a secret that identity uses is reachable by anyone who can push a branch here.

### The version edit

`scripts/release-version.ts` sets the version in the root and every platform workspace package, the
`@ekklesia/*` ranges and the exact `module-pack` pin in the standalone consumer fixture, and the image
build example in `deploy/README.md`: the sixteen files the manual pull request changed (a test pins
that set against the real repository). It reads the current version from the tree, refuses an
unexpected shape before writing anything, leaves `workspace:` ranges, the lockfile, and independently
versioned packages (the module template) alone, and is followed by a frozen-lockfile install, which
proves the lockfile needs no change. A requested version must be **the next patch** after the highest of
every tag and every published package version: that rejects an existing version, a downgrade, and a
typo that skips ahead, and passes a tag that was never published.

### The sequence

```text
prepare (read-only token, no secret)
  plan      who, where, which version, what already exists, did CI pass on this commit
  commit    the release commit (local); verify it is exactly the version edit
  gate      pnpm install --frozen-lockfile, pnpm verify, pnpm test:package-release
  seal      the proven train is the release commit's, and what will be published
publish (the only job with a credential; nothing here runs on a dry run)
  record    re-verify the commit; push release/v<version>; prepare a DRAFT release with every artifact
  packages  publish the nine packages (the existing tool: verified byte for byte, `latest` last)
  finalize  verify packages and artifacts; tag the verified commit; publish the release; verify again
```

Everything before `packages` is reversible: a branch and a draft release. It also proves the credential
can do what the rest of the release needs, before the first package is published. Only publishing the
packages and tagging are irreversible, and the tag comes last, after every package and artifact is
verified. A release reports success only when `finalize` has verified the registry, the tag, the
release, and every asset.

### Guards

- Only `workflow_dispatch`. Only a login listed in `.github/release-maintainers.txt`, a file on
  `main`, so changing who may release is a reviewed change. Only on `main` (a dry run may be rehearsed
  on any branch: it writes nothing and receives no secret).
- The tip of `main` being released must have passed every check `main` requires, read from the branch's
  own required-check list (so a new required job is honoured without editing this tool).
- `concurrency: release-ekklesia`, never cancelled: releases do not overlap, and a started release is
  not cut off part way.
- The job token is read-only in `prepare`. `publish` asks for `contents: write`; if this server's token
  cannot push a branch or tag or manage a release, the optional secret `EKKLESIA_RELEASE_TOKEN`
  (`write:repository`, never given push access to `main`) is used instead. The packages are published
  with the dedicated `EKKLESIA_PACKAGES_PUBLISH_TOKEN`, which only that step receives.
- Inputs reach scripts as environment variables, never as shell text; no token is written to a file or
  an argument or printed (a test checks the output of every failure for it).
- The release commit crosses a job boundary as an artifact, so `record` verifies it again from the
  repository's own history: one parent, in `main`'s history, a tree equal to that parent with the
  version edit applied, and a version-consistent tree.

### Failure and retry

State is read from what exists, never remembered. A version is **fresh** (nothing of it exists) or
**resumable** (its `release/v<version>` branch, made by this workflow, exists and everything else that
exists agrees with it). Anything else is a version someone else used, and is refused: an existing tag
with no release branch, a published release, or a package already at that version without a record.
Nothing is deleted, moved, or overwritten, ever.

| Where it stopped | What exists | Running again |
| --- | --- | --- |
| Validation, the gate, or a dry run | nothing | start over; no version is spent |
| After the branch and draft release | a branch, a draft | reuses the recorded commit (the gate rebuilds the same bytes) and the draft; a draft asset with other bytes stops the release and is not replaced |
| Part way through publishing | some packages | the tool publishes only what is missing, accepts what is identical, stops on anything else |
| After publishing, before the tag | all packages, a draft | tags the verified commit and publishes the release |
| After the tag, before the release is published | a tag, a draft | verifies and publishes the release |
| Complete | everything | refused: the version is released |

A package found at the version with different bytes is a burned version: it is never overwritten, the
workflow refuses, and the release goes out under a new version.

### Release notes

The title and notes come, in this order, from the `title` and `notes` inputs, from a **draft release
prepared in Gitea for the tag** (written in the UI, no pull request), or from generated starter notes:
the merged pull request titles since the last *published* release, in Git's own words, marked as
generated. A release can be edited in Gitea afterwards without a pull request. Nothing summarizes or
invents changes.

## Alternatives

- **Commit the version to `main` with a bot.** Rejected: it needs a credential that bypasses review, in
  a place any writer's branch can reach.
- **Open an automatic version pull request.** Rejected: it is the same pull request and the same
  waiting, now generated. A release would still be blocked on a merge.
- **Tag first, publish after.** Rejected: a tag that no package matches is exactly `v0.2.7`.
- **Remove the version from `main`'s files (a placeholder).** Rejected here: the platform version is
  read at run time by compatibility checks and the image build, and changing that is a larger decision
  than a release process.
- **Keep `Publish packages` for emergencies.** Rejected: two privileged paths to the registry with one
  secret is a larger surface, and a failed release is already finished by running the workflow again.
- **Allow any version.** Rejected: next patch only means no typo spends a version and no minor line
  slips in without its compatibility changes.

## Consequences

- No version-bump pull request, no hand-edited versions, no separate publishing step, no tag by hand.
- `main`'s version fields lag releases. `git describe` on `main` does not see release tags; the tags and
  `release/v*` branches are the record.
- The workflow cannot be fully proven on the real server before its first use: the Actions job token's
  rights are a server setting. A dry run exercises everything that is read-only; the first real run
  tests the rest at the reversible stage, before any package is published, and fails there with the
  exact missing permission if it cannot.
- `CLAUDE.md`'s rule that agents never tag stands. A release tag is made only by the workflow a
  listed maintainer starts, which an agent never starts.
- The disposable-Gitea proof (`pnpm test:release-automation`) runs every phase against a repository
  protected like the real one, and CI runs it.
