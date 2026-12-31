# 0115: Release job credentials, the promotion record and the verifier pin

- Status: **Accepted** (2026-12-07). It records the maintainer's decisions of 2026-12-07, 14:58 UTC,
  on four questions raised while 0108 was implemented (R5a and R6a), with the safeguards the
  maintainer set for each. Publishing stays disabled, and nothing here authorizes a publication, a
  release, a tag, a settings change or a deployment. The first real release (R8) and enabling
  publishing still need the maintainer's separate authorization.
  - **§1 amended by [0124](0124-npm-approval-wait-runs-in-its-own-job.md) (2026-12-17):** §8's
    tests also let the `approval` job hold the `release` environment and the App's token.
- Date: 2026-12-07
- Amends [0108](0108-github-native-releases-and-npm-staged-publishing.md):
  - §8's tests and §20 step 5: the `abandon` job holds the release App's token and the `release`
    environment (§1 below);
  - §11: the verifier's archive is downloaded from the GitHub CLI's own release (§4 below).
- Settles, within 0108, where the promotion record goes under §19 requirement 4 (§2 below), and how
  the verifier keeps to §11's one Sigstore origin (§3 below).

  Every other part of 0108 stands, including §20's rules for abandoning a version, one authorization
  per version, and the `unavailable` record.
- Related: [0105](0105-github-is-the-development-home.md) §3 (publishing disabled).

## Context

Implementing 0108 raised four questions that its text does not settle.

1. **The `abandon` job's credential.** §20 step 5 has an `abandon` job delete a version's draft
   release, which needs a write credential. §8's tests allow the `release` environment only in
   `publish`, `authorize` and `finalize`, and the release App's token only in `publish` and
   `finalize`. Before 0108 was implemented, `abandon` used `contents: write` with the job's token,
   which §1, §2 and §8 forbid for every job.
2. **The promotion record.** `finalize` writes it when it promotes the packages, after `authorize`
   has signed the release authorization. §19 requirement 4 has the authorization bind every release
   asset's digest, so a file written after signing cannot be a release asset.
3. **The verifier's network.** §11 lets the installer reach only `tuf-repo-cdn.sigstore.dev` besides
   GitHub's origins. The pinned `gh attestation verify` would also contact GitHub's own Sigstore TUF
   mirror (`tuf-repo.github.com`).
4. **Where the verifier comes from.** §18 pins one exact `gh` version by SHA-256 for each platform.
   It does not say where the archive is downloaded from, and §11 lets the installer download only
   from the release repository's own releases.

## Decision

### 1. `abandon` is a separate job with the release App's token

- `abandon` stays its own job. It runs in the protected `release` environment and mints the release
  App's token, which is the only write credential it holds. It has no ID token, no
  `attestations: write`, no npm credential and no npm, so it can neither sign nor publish anything.
- 0108 §8's tests change to match: a job other than `publish`, `authorize`, `finalize` and
  `abandon` may not have the `release` environment, and a job other than `publish`, `finalize` and
  `abandon` may not have the App's token. Only `publish`, `authorize` and `finalize` may have
  `id-token: write`, and only `authorize` may have `attestations: write`, as before.
- §20's restrictions are unchanged. `abandon` refuses a version that `main`'s record does not list,
  that any record disagrees with npm about, that is published, or whose release authorization is
  held anywhere: the copy kept beyond Write's reach, a draft's bundle, or GitHub's attestation store.
  A version it removes stays spent and is never used again.

### 2. The promotion record moves to the run's report

- `promotion-record.json` is kept in the run's `release-report` artifact, never attached to the
  release.
- The release carries the provenance record that `verify` writes instead. It is one of the files the
  release authorization covers, by SHA-256, with the release manifest and every other release asset.
- A successful promotion is still verified before the release is published. `finalize` reads the
  registry and refuses to publish unless each of the nine packages is there byte for byte (its
  sha512), npm's dist-tags are where §7 leaves them, and the promotion record belongs to this
  release and agrees with the manifest's classification.

### 3. The verifier reaches only Sigstore's TUF CDN

- Whenever the pinned verifier runs, in the installer, in `authorize` or anywhere else, every host
  but `tuf-repo-cdn.sigstore.dev` is sent to a proxy that refuses every connection.
- There is no fallback to GitHub's Sigstore mirror, or to any other origin or trust root. A
  verification that needs another host fails closed.

### 4. The verifier archive comes from the GitHub CLI's own release, at its pin

- The archive is downloaded from `https://github.com/cli/cli`'s release of the pinned version,
  through §11's fixed GitHub origins and redirect rules, with no credential. This is the one download
  §11 allows from a repository other than the release's own.
- It is used only if its bytes match the SHA-256 pinned for that version and architecture. Any other
  version, an unknown architecture or a mismatch refuses.
- The exact version and each architecture's SHA-256 are pinned independently of the release being
  verified, as §18 requires: the installed release's pin checks an upgrade, and the guide's pin checks
  a first install. A release never supplies its own verifier or its pin, and a new pin is a reviewed
  change to `main`.

## Consequences

- The release workflow's tests (0108 §8) allow `abandon` the `release` environment and the App's
  token, and nothing else that §8 restricts.
- A release has the provenance record as an asset and no promotion record. The maintainer finds the
  promotion record in the run's report.
- An installer's network is unchanged: GitHub's fixed origins, `objects.githubusercontent.com` and
  `release-assets.githubusercontent.com` for redirects, and `tuf-repo-cdn.sigstore.dev`. The
  verifier's download uses the same origins.
- Signage's release workflow (0108 §14) follows the same four rules.

## Alternatives considered

- **`abandon` as a mode of `finalize`.** Rejected: it would give the job that deletes a draft the ID
  token and the promotion step's npm credential.
- **`abandon` only checks, and the maintainer deletes the draft by hand.** Rejected: it adds a manual
  step to the attended recovery, and the draft would be deleted without the job's checks.
- **Sign the promotion record too.** Rejected: it is written after the authorization, and a second
  signature for the same version would break one authorization per version (0108 §20).
- **Let `gh` reach GitHub's Sigstore mirror.** Rejected: §11 allows one Sigstore origin, and a second
  trust root is a second way in.
- **Ship `gh` with each release.** Rejected: a release must never supply its own verifier (§18).
