# 0118: An authorized release published before `finalize` is recorded `unavailable`, and no run accepts withdrawing an authorized version

- Status: **Accepted** (2026-12-10). It answers issue #191. The independent review recommended
  doing both of the issue's options before publishing is enabled, and the maintainer chose both on
  2026-12-10, approved this text (pull request #195), and accepted it by approving its status
  change. Publishing stays disabled, and nothing here authorizes a publication, a release, a tag, a
  settings change or a deployment.
- Date: 2026-12-10
- Amends [0108](0108-github-native-releases-and-npm-staged-publishing.md) §20 in two places:
  - "An authorized version that can no longer be published is recorded `unavailable`": a third
    case, and what a run does when a published release names the tag;
  - "A version whose authorization verifies is never withdrawn": `plan` and `record` refuse to
    accept an `abandoned` or `withdrawn` record of an authorized version, not only `abandon`.

  It also amends [0116](0116-unavailable-record-keeps-the-authorized-manifest.md) decision 1: the
  record's line can name a published release.

  Every other part of 0108, [0115](0115-release-job-credentials-promotion-record-and-verifier-pin.md)
  and 0116 stands. That includes:
  - one authorization per version;
  - the copy kept beyond Write's reach;
  - the pinned verifier;
  - the definition of a finished version;
  - the rule that evidence that cannot be read refuses.

## Context

0108 §20 defines a **finished** version: its GitHub release is published and immutable, and its
release authorization verifies as an installer verifies it (§18), with the pinned verifier. Since
#182 (pull request #193), `plan` and `record` follow that definition. They check a published release
the way an installer does:
- its manifest and authorization bundle, downloaded as anyone downloads them;
- the authorization, verified with the pinned verifier;
- the tag and the release branch;
- the release commit's history.

A published release that an installer would refuse no longer finishes its version.

Anyone with Write can edit a draft, and publishing a draft is an edit (§17). Suppose a writer
publishes a version's draft after `authorize` signed the authorization but before `finalize` ran.
The draft does not carry the authorization bundle yet, because `finalize` attaches it. The
published release is immutable and lacks the bundle. A tag carries one release, so no other release
can be published for the version.

For a version that was never authorized, §20 already has a way out: the maintainer records it
`abandoned` or `withdrawn`, whichever npm shows. For an authorized version, every way out is closed:

- **Resuming** cannot finish it. `finalize` cannot attach files to an immutable release, and no
  other release can name the tag.
- **`abandoned` and `withdrawn`** are ruled out by §20: "A version whose authorization verifies is
  never withdrawn."
- **`unavailable`** is refused while a published release names the tag. §20 says that "the planner
  refuses until the maintainer has looked at it", and that the release counts only if it carries
  the authorized files. It does not say what happens when it does not.

The version therefore stops every later release, and nothing can resolve it. Releases fail closed,
and nothing is published wrongly, but a writer can cause this at will.

There is a second gap. Only the `abandon` job refuses an `abandoned` or `withdrawn` record of an
authorized version. `plan` and `record` check that record against npm only. When a writer has
published the draft, no draft is left to delete, so the maintainer never runs `abandon`. Once each
of the version's packages is deprecated, `plan` would accept a `withdrawn` record of an authorized
version, which §20 forbids.

## Decision

1. **An authorized version whose published release does not finish it is recorded `unavailable`.**
   §20's cases for `unavailable` gain a third: *its draft was published before `finalize` attached
   the authorization (§17)*. The maintainer resolves it with §20's procedure, as 0116 amends it, in
   one reviewed pull request:
   - the bundle and the authorized manifest, byte for byte, under `.github/release-authorizations/`.
     Any copy at the signed digest is the authorized manifest (0116 decision 2). The published
     release carries the manifest. GitHub's attestation store and the `authorize` job's
     `release-authorized` artifact carry the bundle;
   - the line in `.github/unfinished-releases.txt`, which now names the published release by its
     GitHub release ID:
     `<version> unavailable <YYYY-MM-DD> sha256:<release manifest digest> release:<id> <reason>`.

   Naming the release is how the maintainer records having looked at it. `release:<id>` is
   required when a published release names the tag, and absent otherwise.

2. **Every run checks a published release that an `unavailable` record names.** This replaces §20's
   last check of an `unavailable` record ("No published release names the tag. If one appears, the
   planner refuses until the maintainer has looked at it …"). For each published release that names
   the tag:
   - **The line must name it.** If the line names no published release, or another one, releases
     stay stopped until the maintainer has looked at it and corrected the record.
   - **The run checks it as an installer would** (§18), as `plan` and `record` check whether a
     release finishes its version:
     - If the check shows that the release **finishes** the version, the version is finished.
       The record is refused, because a version can't be both finished and recorded, and the
       maintainer removes it.
     - If the check shows that the release **does not finish** the version, the record stands.
       For example, it lacks the bundle, or the pinned verifier refuses it.
     - If the check **cannot reach a verdict**, releases stay stopped, and the run says what could
       not be read. For example, a download failed, the verifier could not run, or the history
       could not be read.

   Every other check of an `unavailable` record stands:
   - the bundle and the manifest on `main` verify with the pinned verifier (0116 decision 3);
   - the recorded digest is the manifest's;
   - each of the version's packages on npm has the sha512 the authorization names.

   What the record means is unchanged. The version is resolved and spent:
   - nothing is unpublished, deprecated, signed again or tagged again;
   - the published release stays as GitHub keeps it, and installers refuse it (§18);
   - installations already on the version keep running and upgrade to a later release as usual;
   - the fix ships in the next version.

3. **No run accepts an `abandoned` or `withdrawn` record of an authorized version.** `plan`, `record`
   and `abandon` check every `abandoned` or `withdrawn` record against the same evidence, in one
   implementation. They refuse the record when any of these holds an authorization for its version:
   - the copy kept beyond Write's reach, `release-authorization/v<version>`;
   - a bundle for the version on `main`, under `.github/release-authorizations/`;
   - GitHub's attestation store, looked up by subjects that come from npm, never from a release
     listing (below);
   - a bundle on any release of the tag, draft **or published**.

   **The attestation store's subjects come from npm.** `authorize` signs only after `verify` has
   found every package of the version public on npm, with the bytes the train sealed (§1).
   - An authorization names each sealed file by SHA-256 as a subject, the nine package tarballs
     among them.
   - npm never changes a package's bytes once it is public, and nothing is unpublished (§5).
   - So any authorization of the version is found in the store by the SHA-256 of the version's
     packages as npm serves them.

   The run reads each of the version's packages from npm anonymously and checks its bytes against
   npm's integrity. It then looks up the store by their SHA-256. Three cases follow:
   - A version with no package on npm can have no authorization, because `authorize` never ran for
     it. Every `abandoned` record is such a version, and §20 checks that on every run.
   - If the version's packages cannot be read from npm, or their bytes do not match npm's
     integrity, the run refuses.
   - The files on the tag's releases may be looked up as well. Their absence proves nothing: a
     writer can delete a draft (§17), so a release listing is never the set of subjects.

   §20 has `abandon` read the draft, the attestation store and the kept copy, and look up the store
   by the draft's files. This decision takes the store's subjects from npm instead, adds published
   releases and `main`, and applies the check in every run. Evidence that cannot be read refuses:
   "none" means each place was read and held none, never that a place could not be read.

## Consequences

- A writer who publishes an authorized draft early no longer stops releases for good. After a
  reviewed `unavailable` record, the next version ships, and the early release is never changed.
- That version can never be installed by an installer, and nobody can reinstall it at that exact
  version. Its packages on npm stay the authorized ones.
- Every run reads more for each `withdrawn` record: the version's packages from npm, its releases,
  its kept copy and the attestation store. The store is read without a credential (#181), within
  GitHub's 60 requests an hour. An authorization names every package, so one package's digest finds
  it, and the implementation can keep to one store lookup for each record. An `abandoned` record
  needs no store lookup.
- A bundle or attestation that only claims a version still stops its `abandoned` or `withdrawn`
  record, as it stops `abandon` today. Releases then stay stopped until the maintainer removes it.
  That fails closed.
- `.github/unfinished-releases.txt` gains an optional field. A line without it reads as before.

## Verification

The implementation's tests include the regression the independent review asked for, in the release
tool's tests and its automation against the fake GitHub:

- A signed version whose draft is published before `finalize` cannot be recorded `abandoned` or
  `withdrawn`, even with every package deprecated.
- A reviewed `unavailable` record naming that release, with the bundle and manifest on `main`, lets
  the next version be planned, and the early release is left unchanged.

The independent review also asked for proof that an incomplete release inventory never counts as
proof that no authorization exists. So the tests also show that:
- With every draft of an authorized version deleted, and no release listing its files, a
  `withdrawn` record of it is still refused, because the attestation store is found by the packages'
  bytes on npm.
- A `withdrawn` record refuses when the version's packages cannot be read from npm, or their bytes
  do not match npm's integrity.

They also prove that:
- a record that does not name the published release refuses;
- one whose release finishes the version refuses;
- a check that cannot reach a verdict refuses.

## Alternatives considered

- **Leave the case to a new ADR when it happens**, as 0116 decision 4 does for a lost manifest.
  Rejected: any writer can cause it at will, and the evidence to resolve it survives.
- **Withdraw the version.** Rejected: its authorization verifies, and §20 never withdraws such a
  version.
- **Sign another authorization, or publish another release for the version.** Rejected: one
  authorization per version (§20), and a tag carries one release, which an immutable release never
  gives up.
- **Stop writers from publishing a draft early.** GitHub gives the Write role no such restriction
  (§17). Keeping the draft empty until `finalize` would not help either: publishing an empty draft
  still takes the tag.
- **Accept any published release that does not finish the version, without naming it in the
  record.** Rejected: §20 stops releases until the maintainer has looked at such a release, and
  this keeps that. A release published after the record was reviewed stops releases until the
  maintainer looks at it too.
- **Do only one of the two decisions.** Decision 1 alone would leave `plan` able to accept a
  `withdrawn` record of an authorized version. Decision 3 alone would leave the early-published
  case with no resolution.
