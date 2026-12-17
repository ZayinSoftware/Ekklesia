# 0124: The npm approval wait runs in its own job

- Status: **Accepted** (2026-12-17). It records the maintainer's choice of 2026-12-17, 02:27 UTC,
  "Wait in its own job", made on a finding of the maintainer's review of the release instructions:
  GitHub shows a job's summary on the run's page only once the job finishes, so the table of what
  to approve on npm was not guaranteed to be readable while `publish` waited. Pull request #283
  implemented that choice and merged on 2026-12-17 without this ADR, although 0108 §1 and §8's
  tests, as 0115 §1 amended them, do not allow the new job. The independent review then asked the
  maintainer to accept the credential change itself, and on 2026-12-17, 12:43 UTC, the maintainer
  accepted this ADR: the `approval` job may mint the existing release App token, with the same
  permission, only to read and save the draft's staging evidence. Publishing stays disabled, and
  nothing here authorizes a publication, a release, a tag, a settings change, a deployment or R8.
- Date: 2026-12-17
- Amends [0108](0108-github-native-releases-and-npm-staged-publishing.md):
  - §1: `publish` no longer waits for the maintainer's approval on npm; a new job, `approval`, waits
    (§1 below);
  - §8: its rules for privileged jobs, and its tests, cover `approval`, which may hold the `release`
    environment and the release App's token and nothing else §8 restricts (§2 and §3 below).
- Amends [0115](0115-release-job-credentials-promotion-record-and-verifier-pin.md) §1: the tests'
  lists of the jobs that may hold the `release` environment and the App's token (§3 below).

  Every other part of 0108 and 0115 stands, including the single human gate (0108 §1, D4), §9's
  resumption, and the release App's permissions.
- Related: #283 (the implementation), [0105](0105-github-is-the-development-home.md) §3 (publishing
  disabled).

## Context

0108 §1 has `publish` stage the nine packages, record each stage ID, and then wait, up to a limit,
for the maintainer to approve them on npm, all in one job. The table the maintainer approves
against (each package's name, version, stage ID, sha512 and SHA-256, and the staging evidence's
digest) is written by the release tool to `publish`'s job summary, from the sealed train.

GitHub documents that a job's summaries are shown on the workflow run's summary page when the job
finishes. It does not document that they are shown while the job runs. A step's log is available
once the step has finished, and the GitHub mobile app shows summaries only where available. So
while `publish` waited, nothing guaranteed that the maintainer could read the table, from a phone
or a computer, before approving a package. The maintainer's review of 2026-12-17 asked that the
table, the stage IDs, the package hashes and the staging evidence's digest be reachable before any
package is approved, including from a phone, without relying on untrusted build output, and
without another human gate, broader App permissions or other architectural expansion.

The wait changes the staging evidence: when npm serves an approved package, the wait records it as
published. That evidence is a release asset, so the release authorization covers its digest (0108
§19, requirement 4). It must therefore be on the draft before `authorize` signs. Afterwards it can
no longer change: `pushEvidence` refuses to replace evidence an authorization covers, and
`finalize` refuses a draft asset whose bytes differ from the authorized file. Writing to the draft
needs the release App's token, which `verify` and `authorize` do not hold.

## Decision

### 1. `publish` stages and finishes; `approval` waits

- `publish` revalidates, creates the release branch, the tag and the complete draft, stages the
  nine packages, records each stage ID, keeps the staging evidence on the draft and as the run's
  own artifact, writes the table to its summary, and finishes.
- A new job, `approval`, needs `prepare` and `publish`, so it starts only once `publish` has
  finished and GitHub shows `publish`'s summary. It checks every handed-on file against `prepare`'s
  outputs, restores the staging evidence from the draft only at the SHA-256 of the copy this run
  kept as its own artifact, as `publish` restores it, and waits up to its limit for the
  maintainer's approval on npm, reading the registry anonymously. It then keeps the evidence after approval on the draft and as the run's own
  artifact, and hands its digest to `verify`, `authorize` and `finalize`.
- The maintainer approves against `publish`'s summary. The table comes from the release tool in
  `prepare` and `publish`, from the sealed train; no build or install output writes it.
- If the wait ends before every package is approved, the run fails at `approval`. The maintainer
  approves the rest and re-runs the failed jobs, which resumes the wait. A new run of the same
  version still resumes as §9 says.
- The maintainer's approval on npm stays the single human gate for Core. The `release` environment
  still has no required reviewer, so `approval`'s environment adds no gate.

0108 §1's table reads, for these two jobs:

| Job | Permissions | Does |
| --- | --- | --- |
| `publish` | `release` environment; `contents: read`, `id-token: write`; mints the release App's token (§4) | Revalidates (§2). Creates the release branch, the tag and the complete draft (§4). Stages the nine packages (§5), records each stage ID, writes the table of what to approve to its summary, and finishes. |
| `approval` | `release` environment; `contents: read`; mints the release App's token; no `id-token`, no `attestations: write`, no npm credential | Waits up to a limit for the maintainer's approval on npm, reading the registry anonymously, then keeps the staging evidence on the draft and hands its digest on. |

The run's normal path therefore has six jobs. `abandon` stays a separate job (0115 §1).

### 2. What `approval` holds

- The `release` environment, only because the release App's private key is its secret.
- `contents: read`, and the release App's token, given only to the steps that read and write the
  draft's staging evidence. The step that waits is given no credential.
- No `id-token`, no `attestations: write`, no npm credential and no npm.
- 0108 §8's rules for privileged jobs apply to it as they do to `publish`, `authorize` and
  `finalize`: it installs no dependency, runs no package lifecycle script, restores no cache, uses a
  workflow artifact only after checking it against `prepare`'s outputs, and uses only the allowed
  actions, pinned by commit.

### 3. §8's tests

0115 §1's second bullet becomes:

- a job other than `publish`, `approval`, `authorize`, `finalize` and `abandon` may not have the
  `release` environment;
- a job other than `publish`, `approval`, `finalize` and `abandon` may not have the App's token;
- only `publish`, `authorize` and `finalize` may have `id-token: write`, and only `authorize` may
  have `attestations: write`, as before.

The test also fails if:

- `approval` installs a dependency, restores a cache or uses an action outside §8's list;
- the staging step is anywhere but `publish`, or the wait anywhere but `approval`;
- the step that waits is given an environment variable;
- `publish` does anything after keeping the staging evidence but keep the run's copy and say how to
  finish a failed release, so its summary is complete when it finishes.

## Consequences

- The table is on the run's page before the wait starts, in any browser, including on a phone.
  The release guide tells the maintainer not to approve without it, and to use a browser if the
  mobile app does not show it.
- One more job holds the release App's token, for the same write `publish` made before: the
  draft's staging evidence. The App's permissions are unchanged.
- The wait no longer runs in the job that holds `id-token: write` and the npm token.
- A wait that ends is resumed by re-running the failed jobs, as well as by a new run.
- Signage publishes no npm package and has no npm approval wait (Signage ADR 0016), so nothing
  changes there.

## Alternatives considered

- **Keep one job, and print the table to the log of a step that finishes before the wait.** Not
  chosen by the maintainer: a finished step's log is readable during the wait, but the table would
  sit among other output, and the wait would keep running in the job with the ID token and the npm
  token.
- **A credential-free `approval` job.** Rejected: the evidence after approval must be on the draft
  before `authorize` signs, and only a job with the App's token can write it. Moving that write to
  another job would change what `authorize` signs over and which job writes the draft, a larger
  change than the review asked for.
- **Wait in `verify`.** Rejected: `verify` holds no secret, and would need the App's token to keep
  the evidence.
- **A required reviewer on the `release` environment, approved after reading the table.** Rejected:
  it is a second human gate (D4).
- **Upload the table as an artifact during the wait.** Rejected: GitHub does not document that the
  run's page lists an artifact while its job runs, and the maintainer would have to download and
  open a file on a phone.
