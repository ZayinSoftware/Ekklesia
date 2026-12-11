# 0116: An `unavailable` record keeps the authorized release manifest on `main`

- Status: **Accepted** (2026-12-07). The maintainer accepted it on 2026-12-07, including decision 4.
  It answers a defect the independent review found in the first implementation of the `unavailable`
  record (R7b, pull request #150). Publishing stays disabled, and nothing here authorizes a
  publication, a release, a tag, a settings change or a deployment.
  - **Decision 1 amended by
    [0118](0118-early-published-authorized-release-is-recorded-unavailable.md) (2026-12-10):** the
    record's line can name the version's published release, as `release:<id>`.
- Date: 2026-12-07
- Amends [0108](0108-github-native-releases-and-npm-staged-publishing.md) §20, "An authorized
  version that can no longer be published is recorded `unavailable`": what the record's pull request
  adds, where every run reads the record's evidence, and what happens when no copy of the authorized
  release manifest survives.

  Every other part of 0108 and of [0115](0115-release-job-credentials-promotion-record-and-verifier-pin.md)
  stands, including one authorization per version, the copy kept beyond Write's reach, and the rule
  that a version whose authorization verifies is never withdrawn.

## Context

0108 §20 records an authorized version that can no longer be published as `unavailable`. The
maintainer's pull request adds a line naming the release manifest's SHA-256 to
`.github/unfinished-releases.txt`, and the authorization's bundle as
`.github/release-authorizations/v<version>.sigstore.json`. Every run then checks that the bundle
verifies with the pinned verifier, as an installer verifies an authorization (§18), and that it
authorizes the recorded manifest digest.

The verifier needs the manifest itself, not only its digest. It checks the bundle against the
manifest's bytes, and the statement's predicate must agree with the manifest's contents. §20 does not
say where a run reads that manifest. The first implementation read it from the copy kept on
`release-authorization/v<version>`, or else from a draft of the version.

That fails in one of the cases §20 exists for. When `authorize` signed the authorization and the run
stopped before `finalize` kept anything, no kept copy exists, and the draft is the only copy of the
manifest. §20 step 3 then has the maintainer run `abandon`, which checks the record and deletes the
draft. After that, no run can verify the record. The version is unresolved again and stops every
release, so the recovery undoes itself. A draft is also Write's to delete at any time (§17), so the
record would hold only while nobody touched it.

## Decision

1. **The record's pull request adds the manifest too.** It adds three files, in one reviewed pull
   request:
   - the line in `.github/unfinished-releases.txt`,
     `<version> unavailable <YYYY-MM-DD> sha256:<release manifest digest> <reason>`;
   - the bundle, as `.github/release-authorizations/v<version>.sigstore.json`;
   - the release manifest the bundle authorizes, byte for byte, as
     `.github/release-authorizations/v<version>.manifest.json`.

   `.github/release-authorizations/` is the maintainer's as code owner, like the record (§2). On
   `main`, the manifest is kept for good beside its bundle.
2. **Any copy at the signed digest is the authorized manifest.** The signed authorization names the
   manifest's SHA-256, so where a copy comes from changes nothing. The maintainer takes it from the
   copy kept on `release-authorization/v<version>`, the draft, the `release-prepared` artifact of the
   run that sealed it (GitHub keeps it for 90 days), or a copy anyone kept.
3. **Every run checks the record against `main` alone.** In addition to §20's checks:
   - `main` holds the manifest, and its SHA-256 is the line's;
   - the bundle on `main` verifies with the pinned verifier over that manifest.

   Nothing the record needs is read from a draft or from a branch, so deleting the draft (§20
   step 3) changes nothing about it. A manifest that is missing from `main`, or whose bytes are not
   the line's digest, resolves nothing: releases stay stopped, and the run says which file is wrong.
4. **When no copy of the manifest survives, releases stay stopped.** If a version's authorization
   was signed and no copy of the manifest it covers can be found, the version cannot be recorded
   `unavailable`, because nothing could check its record. It stays unresolved and stops every
   release. No run withdraws or abandons it (§20 already refuses both for an authorized version), and
   no run signs a second authorization for it. The maintainer decides how to resolve it in a new ADR,
   with whatever evidence survives.

## Consequences

- The recovery holds once it is merged: deleting the draft, the run's artifacts or the attestation
  store's entry no longer reopens the version.
- The record's pull request carries one more file, which the maintainer reviews with the rest.
- The copy kept on `release-authorization/v<version>` is still what a new run of a kept version
  publishes (§20, one authorization per version). The record no longer depends on it.
- Losing every copy of an authorized version's manifest stops releases until a new ADR decides the
  case. That needs the run to have stopped between `authorize` and `finalize`, the draft deleted or
  lost, and the run's artifacts expired, with no other copy kept.

## Alternatives considered

- **Read the manifest from the kept copy or a draft, as first implemented.** Rejected: the draft is
  the only copy in the case above, Write can delete it, and `abandon` deletes it.
- **Have `abandon` keep a copy before it deletes the draft.** Rejected: `abandon` holds the release
  App's token only to delete a draft (0115 §1). Creating protected refs with it would widen that
  job's authority, and the copy would still be one the record depends on outside `main`.
- **When the manifest is lost, verify the bundle against another file it names**, such as a package
  tarball from npm, and record the version from the bundle alone. Not decided here: the verifier has
  no such mode, and 0108 §18 does not define one. Decision 4 leaves the case to a new ADR instead.
