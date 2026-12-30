# 0140: Module work, and Core's encryption tasks 50, 51 and 53, start once 0.2.12 is published

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records two of
  the maintainer's decisions:
  - on 2026-12-25, approving the People module's design, that Core builds its encryption early for
    People, starting right after the first release;
  - on 2026-12-26 ([#357](https://github.com/ZayinSoftware/Ekklesia/issues/357)), that a pre-release
    such as 0.2.12 counts as published.
  - **Amended by [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) (2026-12-28):** in §4,
    the rest of Track A no longer waits for Stage 2.5a.
- Date: 2026-12-26
- Amends:
  - [0137](0137-module-work-starts-once-0-2-11-is-published.md) §1: what "published" means for when
    Track B starts;
  - [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md), rule 9, and ROADMAP §23: when
    Track A may begin, for Stage 2 tasks 50, 51 and 53 only.
- Leaves unchanged:
  - 0137 §2 to §4: the open Stage 2.5a criteria are due before the first real church installation
    goes into use, and until then no installation holds a church's real data or runs its services;
  - the rest of Track A: M4 onward, with every other task of M8, still begins once Stage 2.5a is
    complete and released;
  - that nothing in M8 turns encryption on in production: task 50's activation guard, the rules
    before activation ([0083](0083-two-phase-key-destruction-and-rules-before-activation.md)), and
    protected-data activation in Stage 2.5b;
  - how releases are made and tagged ([0108](0108-github-native-releases-and-npm-staged-publishing.md)):
    a pre-release moves npm's `next`, and `latest` stays on the deprecated placeholder until the first
    full release;
  - every other rule of 0106, and every security, review, verification and release requirement.
- Related: [0081](0081-encryption-keys-deletion-and-retention.md) (encryption keys, deletion and
  retention), [0053](0053-standalone-module-development-packages.md) (modules build against the
  published packages).

## Context

0137 started Track B, the operational modules beginning with Signage, once Core 0.2.11 was published.
If that number was never published, the first release published from GitHub would take its place.
It said that published means "the GitHub release and its `@ekklesia/*` packages, not a pre-release or
a dry run."

0.2.11 was abandoned on 2026-12-26 (`.github/unfinished-releases.txt`). 0.2.12, the same work, was
published the same day: an immutable GitHub release, with its nine packages on npm under `next`. It
is a pre-release, as every release before 1.0 is unless the maintainer says otherwise when starting
it (0108 §7, after [0070](0070-one-workflow-releases.md)). 0.2.11 would have been one too. Read
word for word, 0137 §1 would make module work wait for a full release, although its own reason was
that Signage would build on 0.2.11's packages.

A pre-release is enough for a module. Its packages went through the same staging, attended approval,
provenance check and signed authorization as any release (0108). Its versions are ordinary numbers,
so a range such as `^0.2.12` selects it (0108 §7). What it lacks is npm's `latest` tag, which only a
bare install uses.

Separately, when approving the People design on 2026-12-25, the maintainer chose to build Core's
encryption early, starting right after the first release. That means Stage 2 tasks 50 (the
cryptographic core and its activation guard), 51 (the key hierarchy, rotation, shredding and the
destroyed-key ledger) and 53 (the module protection API and manifest 11). People needs task 53 to
store contact details, and Roster comes after People. These are M8 tasks, so they belong to Track A,
which ROADMAP §23 and 0106's rule 9 start only once Stage 2.5a is complete and released; 0137 left
Track A as it was. Their prerequisites are built: task 49 is 0083, and tasks 8, 12 and 18 are in M2
and M3, which are complete.

## Decision

1. **A pre-release counts as published.** 0137 §1 now reads: Track B starts once the first release
   published from GitHub is out, whether or not it is a pre-release. Published still means the GitHub
   release and its `@ekklesia/*` packages, never a dry run. That release is 0.2.12, so Track B may
   start now.
2. **Tasks 50, 51 and 53 start with it.** They may begin once 0.2.12 is published, before Stage 2.5a
   is complete, in the order their dependencies give: 50, then 51, then 53. Task 53 moves forward
   from its place in M8.
3. **They stay dormant in production.** Building them early changes nothing about activation.
   Outside development and test, Core creates no root key and no encrypted domain is available until
   Stage 2.5's activation, and a module that declares encrypted fields is reported as waiting for
   encryption (task 53). Until then, modules that use them are tested with made-up data only.
4. **The rest of Track A is unchanged.** M4 onward, including task 52 and every other task of M8,
   still begins once Stage 2.5a is complete and released.

This decision publishes nothing, and it does not make any release a full release.

## Consequences

- Signage can move to 0.2.12's packages, and Track B's other modules can start, now.
- Core's encryption can be ready when People needs it, without any church's data relying on it before
  activation.
- Whether a later release is a pre-release or a full release stays the maintainer's choice when
  starting it, as before.

## Alternatives considered

- **Wait for a full release.** Not chosen: module work would wait for npm's `latest` tag, which no
  module needs, and 0137's own reason was a release that would have been a pre-release.
- **Give the encryption tasks their own ADR.** Not chosen: both decisions change what may start once
  the first release is published, in the same places.
- **Start all of M8, or all of Track A, early.** Not chosen: the maintainer approved three tasks, for
  one module's need.
