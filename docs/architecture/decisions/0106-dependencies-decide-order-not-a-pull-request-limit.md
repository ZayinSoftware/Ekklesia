# 0106: Independent work runs concurrently: dependencies decide the order, not a limit on open pull requests

- Status: **Accepted** (2026-12-04). It records the maintainer's decisions of 2026-12-04, which
  correct how the two development tracks of 2026-12-01 were read and set how concurrent work is
  integrated.
  - **Amended by [0137](0137-module-work-starts-once-0-2-11-is-published.md) (2026-12-25):** in rule
    9, Stage 2.6's module implementation begins once Core 0.2.11 is published.
  - **Amended by [0140](0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md)
    (2026-12-26):** in rule 9, a pre-release counts as published, and Stage 2 tasks 50, 51 and 53 of
    Track A begin once Core 0.2.12 is published.
  - **Amended by [0143](0143-modules-are-installed-from-the-dashboard.md) (2026-12-26):** in rule
    9, Stage 1's completion milestone, the Dashboard module installer, comes next in Track A and
    doesn't wait for Stage 2.5a.
  - **Amended by [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) (2026-12-28):** in rule 9,
    the rest of Track A, Stage 2 from M4 on, no longer waits for Stage 2.5a.
- Date: 2026-12-04
- Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md), *Implementation slices*,
  *Order*: its last sentence, "At most two of these are open at once, for the CI runner," is
  withdrawn. Every "Needs first" entry, and the rest of the *Order*, is unchanged.
- Clarifies the parallel development tracks decided on 2026-12-01 (the workspace ROADMAP's §23, the
  [Stage 2 implementation plan](../../development/stage-2-implementation-plan.md)'s *Parallel
  development tracks*).
- Leaves unchanged: every security, architectural review, verification and release requirement,
  including [0070](0070-one-workflow-releases.md),
  [0082](0082-versions-come-from-releases-not-main.md) and
  [0105](0105-github-is-the-development-home.md) §3.
- Related: [0053](0053-standalone-module-development-packages.md) (modules build against the
  published packages), [0105](0105-github-is-the-development-home.md) §2 (CI on hosted runners).

## Context

ADR 0102 ordered Stage 2.5a's slices by what each needs first, and then capped them: "At most two of
these are open at once, for the CI runner." The cap existed for the self-hosted CI runner, whose
jobs shared one Docker daemon. Since ADR 0105, CI runs on GitHub-hosted runners, and every job has
its own machine (0105 §2).

On 2026-12-01 the maintainer decided two development tracks for after Stage 2.5a: **Track A**, Core,
resuming at Stage 2 M4, and **Track B**, operational modules and their supporting infrastructure,
beginning with Signage. That was read as limiting the whole project to two implementation pull
requests at a time. It was not the intent. The two tracks mean that Core and modules are developed
concurrently after Stage 2.5a; they say nothing about how many pull requests are open.

Two limits were therefore in force that nobody decided as limits: a cap whose reason no longer
exists, and a reading of the tracks that serializes independent work.

## Decision

1. **Independent implementation tasks may run concurrently.** Two tasks are independent when neither
   needs the other's result to be built and verified: a merged change, a contract, a migration, a
   release, or a decision.
2. **Dependencies decide the order, not a limit on open pull requests.** A task starts when
   everything it needs first is merged, released or decided, and when it is authorized. The "Needs
   first" column of ADR 0102's slices and the Stage 2 plan's dependency map stay authoritative.
   ADR 0102's cap of two is withdrawn, and no other fixed number replaces it.
3. **Each implementation pull request has its own isolated Git worktree and branch.** The branch
   starts from an up-to-date `origin/main` and carries exactly one pull request. A thread with
   several pull requests uses one branch and one worktree for each, where its execution environment
   allows more than one branch; where it allows only one, that thread's pull requests run one after
   another. Two threads never share a working tree, a branch or a pull request.
4. **Changes to shared things are coordinated.** Before implementation, the threads that run at the
   same time identify where their work overlaps, in:
   - shared files, such as the ADR index and ADR numbers, `README.md`'s status, the implementation
     plan, `package.json` files and the lockfile;
   - contracts: the public `@ekklesia/*` packages, the API, the module ABIs and manifests;
   - migrations, and their order;
   - deployment infrastructure: `deploy/`, the installer, images, Compose files and Doctor's checks;
   - CI workflows and the release tooling.

   Each shared change has one owning thread, and each shared interface has one implementation:
   threads agree on it before a dependent thread builds a competing version. Another thread that
   needs it builds on it after it merges, and never copies it. Ownership sets the order in which
   changes integrate, not when independent work may begin.
5. **Parallel development is never unvalidated integration.** Before any implementation pull
   request merges:
   - current `main` is fetched;
   - when `main` has advanced, it is rebased onto or merged into the pull request's branch;
   - every change that overlaps with what merged in the meantime is resolved and reviewed;
   - the complete required CI suite passes on the resulting commit;
   - an approval given before the reviewed implementation changed no longer counts, and the pull
     request is reviewed again;
   - merges are coordinated, so that `main` does not advance unnoticed between that final
     validation and the merge.
6. **Concurrency reflects real capacity.** How many tasks run at once is decided from:
   - the CI capacity actually available: concurrent hosted jobs, minutes, and long jobs such as
     `installer`;
   - other resources: disposable hosts, and the real machines, hardware and attended time that a
     step needs;
   - review capacity: the maintainer's and independent reviewers'.

   When one of these is saturated, fewer tasks start. No check, limit, timeout or review is reduced
   to make room.
7. **Modules remain independently developed, versioned and released components.** Each is
   developed, versioned and released in its own repository against published Core contracts
   (ADR 0053), never against an unreleased Core branch. A change that needs a Core contract change
   is still two pull requests: Core first, then the module once that Core change is released, with
   the compatibility boundary stated.
8. **Every existing requirement stays in effect.** Each task keeps its own tests, pull request,
   review and CI verification, and unrelated work is never bundled into one pull request.
   Architectural changes still need an ADR, and accepted ADRs still change only through new ones.
   Merging, tagging, releasing, publishing, deploying and changing live infrastructure still need
   the maintainer's explicit authorization. Migrations are still applied only by an operator.
9. **This decides scheduling, not scope.** It authorizes no work. Stage 2.6's module
   implementation, in Track B, still begins only after Stage 2.5a is complete and released, as Track
   A's M4 does. Until then, Stage 2.5a's own independent work runs concurrently as its dependencies
   allow.

## Alternatives considered

- **Keep a fixed cap** of two, or another number. Rejected: its reason, one shared runner, is gone.
  A fixed number either idles independent work or, with long jobs, still overloads CI. Rule 6 asks
  for the judgement a number stood in for.
- **Concurrency without coordination,** relying on merge conflicts to show overlap. Rejected:
  changes to contracts, migrations, CI or the installer can merge without a textual conflict and
  still break each other.
- **One branch for several related tasks,** to reduce rebasing. Rejected: it bundles unrelated
  changes into one review and one CI result.

## Consequences

- ADR 0102's slices run as their "Needs first" entries allow. For example, S3, S4 and S5 can run
  together once S1 is in, and S10 at any time after S1, as 0102 already says.
- `main` moves more often. A pull request may need bringing up to date more than once, and its
  required checks run again each time.
- Revalidation (rule 5) is a working rule, not a repository setting. The maintainer keeps GitHub's
  "require branches to be up to date before merging" off for now (2026-12-04); the procedure in rule
  5 applies instead. The `main` ruleset's dismissal of stale approvals on a new push enforces part
  of it.
- More pull requests can be open for review at once. Review capacity is one of rule 6's limits, so
  it decides how many start.
