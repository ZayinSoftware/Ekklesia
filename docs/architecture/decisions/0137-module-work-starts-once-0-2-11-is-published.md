# 0137: Module work starts once 0.2.11 is published

- Status: Accepted on the maintainer's approval of the pull request that adds it. The maintainer said
  on 2026-12-25 that Signage is to use 0.2.11, so that there are actual modules, and that the first
  real church installation will not use that release.
  - **Amended by [0140](0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md)
    (2026-12-26):** in §1, a pre-release counts as published, so Track B starts with 0.2.12.
  - **Amended by [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) (2026-12-28):** in §4,
    Track B's priority order puts People and Roster right after Signage.
- Date: 2026-12-25
- Amends [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md), rule 9: when Stage 2.6's
  module implementation, in Track B, may begin.
- Leaves unchanged:
  - Stage 2.5a's thirteen acceptance criteria and slice S11
    ([0102](0102-stage-2-5a-installation-and-operational-setup.md)). Stage 2.5a is complete only when
    each is met and recorded;
  - what 0.2.11 itself waits for. [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md) §7
    says, separately, that the release does not wait for the real Cloudflare run;
  - Track A: Stage 2 still resumes at M4 once Stage 2.5a is complete and released;
  - every other rule of 0106, and every security, review, verification and release requirement.
- Related: [0053](0053-standalone-module-development-packages.md) (modules build against the
  published packages), [0108](0108-github-native-releases-and-npm-staged-publishing.md) (how a release
  is published).

## Context

Two conditions were tied together. Track B, the operational modules beginning with Signage, was to
start only once Stage 2.5a was **complete and released** (ROADMAP §23, repeated by 0106's rule 9).

The attended exit test (S11) ran on 2026-12-25, with its results on
[#50](https://github.com/ZayinSoftware/Ekklesia/issues/50). Most checks passed. Several criteria stay
open, and some of those cannot be closed before a release exists at all: the first upgrade between
two published releases needs two of them, and Doctor's exact `READY` needs one.

What a module needs is different. It builds against the published `@ekklesia/*` packages and a
published Core release (0053). It does not need a church's installation to have been moved to another
server, or its disks confirmed encrypted. Those protect a church's real data, and matter before a
church relies on the installation.

## Decision

1. **Track B starts once Core 0.2.11 is published.** If that number is never published, the first
   release published from GitHub takes its place. Published means what 0108 means by it: the GitHub
   release and its `@ekklesia/*` packages, not a pre-release or a dry run.
2. **The open Stage 2.5a criteria are due before the first real church installation goes into use.**
   ROADMAP §7 lists them. Until each is met and recorded on #50, Stage 2.5a is not complete, and no
   installation holds a church's real data or runs its services.
3. **So Stage 2.6 is split by what it touches.** Building, testing and releasing modules may start
   under rule 1. Installing Ekklesia for a church, and moving its displays to that installation, wait
   for rule 2.
4. **Nothing else about Track B changes.** Its priority order, its use of published Core releases
   alone, the accepted ADR that Settings → Devices needs first, and the rule that protected personal
   data waits for Stage 2.5b's activation all stand.

This decision does not authorize publishing 0.2.11.

## Consequences

- Signage can move to the published packages, and its own work can begin, as soon as 0.2.11 is out.
- A module can be ready before any church can use it. Its releases say which Core release they need, as
  they do now.
- The open checks can no longer be forgotten by releasing: they hold up a church's use of Ekklesia, and
  Stage 2.5a's completion, by name.

## Alternatives considered

- **Keep both conditions together.** Not chosen: module work would wait for checks that protect a
  church's data, which building a module doesn't touch.
- **Call Stage 2.5a complete at 0.2.11 and drop the open checks.** Not chosen: they are what shows
  that a church can recover its data, and automated tests do not stand in for attended ones.
