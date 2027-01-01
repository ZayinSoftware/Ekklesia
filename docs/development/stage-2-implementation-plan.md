# Stage 2 implementation plan

- Status: **Approved in principle**: the milestones, tasks, sequence, and decisions D1, D3 (with its
  testing condition), D4, D5, and D6. D2 is revised for approval. D4 and D5 are recorded by
  [ADR 0083](../architecture/decisions/0083-two-phase-key-destruction-and-rules-before-activation.md)
  (task 49).
- **Additions, 2026-11-26.** The maintainer made two product decisions,
  [Governance & Recovery](#d7-governance-and-recovery) and a
  [password security policy](#d8-password-security-policy), and in the review of #269 accepted where
  they go, for planning: tasks 21a, 26a, 26b, and 26c, with governance readiness in 27a and 27b,
  and the password policy as **task 24a, before task 25**. Step-up authentication moves from task 28
  to 26a. Each one's architecture is decided by its own design task and ADR, Governance &
  Recovery's by task 21a's after independent review. Nothing for either was implemented then; task
  24a has since been completed (2026-11-30). D7's architecture is
  [ADR 0162](../architecture/decisions/0162-governance-protects-the-church.md) (2026-12-30), and nothing of it is built.
- **Planned interruption, 2026-11-29 (#303, approved).** M0–M3 are complete. Stage 2 pauses
  before task 20 for Stage 2.5a (installation and operational setup) and the new Stage 2.6
  (operational deployment, Devices, and the Production module), then resumes at M4 and completes
  M4–M9. **Task 24a moves forward into Stage 2.5a**; its prerequisites (tasks 8 and 9) are met, and it
  still merges before task 25. No requirement of this plan is removed or weakened, task numbers and
  milestone identifiers are unchanged, and 0.3.0 stays gated on Stage 2, both parts of Stage 2.5, and
  #153. See [the interruption](#the-planned-interruption-after-m3) in §2 and the 2.5a/2.5b split in §5.
  *Updated 2026-12-01:* M4 no longer waits for Stage 2.6. Once Stage 2.5a is complete and released,
  this plan resumes at M4 as **Track A**, in parallel with Stage 2.6's module work in **Track B** (see
  *Parallel development tracks* below). *Updated 2026-12-25:* Track B starts once Core 0.2.11 is
  published ([ADR 0137](../architecture/decisions/0137-module-work-starts-once-0-2-11-is-published.md)).
  *Updated 2026-12-26:* 0.2.11 was never published, so Track B starts with 0.2.12, a pre-release, and
  tasks 50, 51 and 53 start with it too, ahead of the rest of Track A
  ([ADR 0140](../architecture/decisions/0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md)).
  The Dashboard module installer, Stage 1's completion milestone, also comes before M4
  ([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)).
  *Updated 2026-12-28:* the rest of Track A no longer waits for Stage 2.5a, and Stage 2.5b starts when
  the tasks it builds on are done, no longer after all of M9
  ([ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)).
- **The way to 0.3.0, 2026-12-28 ([ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)).**
  The maintainer approved an order that brings People and Roster into use first. Which release carries
  which task is in [the releases up to 0.3.0](#the-releases-up-to-030). No requirement of this plan is
  removed or weakened. The privacy work of ADRs 0154 to 0157 is part of this plan: task 53 has five
  slices, and task 48a is new.
  [0177](../architecture/decisions/0177-a-withdrawal-outlives-the-server.md) goes with 0157.
- **Changes reach the backup within seconds, 2026-12-30 ([ADR 0167](../architecture/decisions/0167-changes-reach-the-backup-within-seconds.md)).**
  At the maintainer's direction, four releases get a part of it, beside this plan's tasks. Its own steps and
  tests are in the [continuous backup plan](continuous-backup-plan.md). §5 gets one more requirement: what was
  taken back is repeated after every restore.
- **A copy outside the building, 2026-12-31 ([ADR 0179](../architecture/decisions/0179-a-copy-outside-the-building-follows-through-the-day.md)).**
  A warning when the backup is in the same machine, and an optional copy in the church's own cloud drive. Its steps and
  tests are in the [plan for it](outside-copy-plan.md). It is beside this plan's tasks and changes none of them.
- **Task 24a complete, 2026-11-30.** ADR 0101 and its three implementation pull requests (#308,
  #312, #316) are merged, each with post-merge CI on `main` passing, and #271 is closed
  ([24a](#24a-password-security-policy)). The rest of Stage 2.5a, the installer and operational
  setup, is not started.
- **Stage 2.5a's design accepted, 2026-11-30.**
  [ADR 0102](../architecture/decisions/0102-stage-2-5a-installation-and-operational-setup.md) (#303,
  PR #319) decides the installer, installation settings, backups, anchors and restore, with ADR 0046
  revised. Two planning questions are settled:
  - ADR 0084 P3 comes before the installer;
  - off-host anchors move into 2.5a.

  The first work, authorized on 2026-12-01, is done:
  - **P3 is complete:** PR #321, merged as `fda13e3`. `main`'s CI passed at `3a60e60` (run 876), which includes it.
  - **ADR 0102's slice S0** is complete for planning purposes (ADR 0103).

  Its prerequisites, and the first slices, are done. Each merged with `main`'s post-merge CI passing:
  - #235 and #299 are fixed (PRs #325 and #326);
  - #292 is fixed (PR #328, merged as `849db93`);
  - #327, a flaky test, is fixed with deterministic synchronization (PR #330, merged as `623cddf`);
  - **slice S8a, restore classification, is complete** (PR #329, merged as `08ce9f2`). An
    acknowledgement covers only an expected truncation, decided by position against the restore's
    recorded head, and every limit on what Doctor reads fails closed;
  - **slice S1a, the read-only backup role, is complete** (PR #334, merged as `76fb4d1`). `main`'s CI
    passed at `76fb4d1` (run 898), which includes both slices;
  - **slice S1b, the installer, is complete** (PR #336, merged as `639af65`). `main`'s CI passed at
    `639af65` (run 907). **Slice S1, the fresh install, is complete.** `deploy/ekklesia-install`
    installs development builds of a checkout. Its acceptance suite runs on every pull request as the
    `installer` job, a required check.
  - **#331 (GitHub #59) must be resolved before slice S8** (the maintainer, 2026-12-01). Doctor's
    limits on the findings, acknowledgements, classification files and restore records it reads
    failed closed, but a restore that exceeded them could never reach `READY`. The fix lifts all
    four: Doctor classifies every finding from each anchor's own complete count, and reads every
    acknowledgement, every acknowledgement file and every restore record.

  - **slice S2a, release compositions, is complete** (PR #341, merged as `9de6f24`). `main`'s CI
    passed at `9de6f24` (run 920). The maintainer split S2 into S2a and S2b and decided B1:
    images are built locally from the verified commit, in a builder whose limits constrain the
    build, and acquiring the image stays apart from verifying the composition, so prebuilt images can
    come later.
    - A release is verified against the release server before anything is made: its tag, release
      branch and published package-train manifest. Drafts are never installable, and a prerelease
      needs explicit opt-in.
    - The release repository is part of the composition.
    - The shared builder belongs to one configuration root and has a lock of its own, which an
      interrupted build keeps until it ends.
    - Its pull request's `installer` job and `migration-smoke` passed together in three complete
      workflow runs, after #230's fix (PR #342).
  - **#337 is resolved** (PR #340, merged as `aa3410b`).

  - **slice S2b, first use, is complete** (PR #344, merged as `bb3b267`). `main`'s CI passed at
    `bb3b267` (run 929). **Slice S2, composition and first use, is complete.**
    - **First modules** are optional; Core installs with none.
      - Each is pinned by id, version, target, repository and SHA-256, from a reviewed first-party
        catalog read from the verified commit.
      - Its digest is checked before anything opens it, the image's own verifier checks it, and it is
        installed before the first migration plan.
      - The selection, an empty one too, is recorded before the first package enters module storage.
        An interrupted run never resumes with other packages.
      - Every run verifies the exact inventory and every installed file against the record. A
        selection that no longer verifies is never repaired or adopted.
    - **The breach-check question** is off by default and said before the owner's password. A re-run
      keeps it, and it is changed only through `ekklesia-install configure`, which keeps the
      installer's ownership safeguards. An interrupted change is reported by the next install run.
    - **The initial owner** is created only after Doctor's required checks pass.
      - Its password goes from a terminal or standard input straight to `create-initial-owner.js`,
        never into an argument, the answers, the environment, a record or a log.
      - With no password, the installation stays healthy, the owner pending, and the run exits 3.
      - A completed bootstrap is never run again.
    - Signage's real package passes the image's verifier. CI uses a disposable module through the same
      mechanism.
  - **The installer job's limit** is 60 minutes (PR #346, #345); its coverage is unchanged.

  The interactive prompts are verified in S11's attended exit proof. #348 (listing module storage
  NUL-separated) is non-blocking hardening. **S3, proxy and TLS, is in progress**
  ([ADR 0104](../architecture/decisions/0104-installer-networking-proxy-paths-and-exposure.md),
  Accepted 2026-12-05; S3 is not complete):
  - S3a part 1 (PR #359, on the former host) gave the installer `PROXY=none` and `PROXY=existing`,
    same and split origins, host names of their own, and explicit public exposure;
  - part 2a (PR #99) adds the installation's own routing service and `PROXY=other`, a proxy on the
    host reaching it over a group-only Unix socket;
  - part 2b (PR #132) adds `PROXY=tunnel` with `TUNNEL=existing`
    ([ADR 0113](../architecture/decisions/0113-existing-cloudflare-tunnel-c1.md)): a tunnel made in
    Cloudflare's dashboard, connected by its token file, reaching the routing service over HTTPS
    verified against the installation CA, through ADR 0109's exposure gate, guard and lease, and
    opened only at the final `publish` step, after Doctor and the initial owner. Local
    `tunnel-remove` and `tunnel-provision` close it and replace its token; Cloudflare is never
    called;
  - part 2c (PR #140) adds a proxy on another machine
    ([ADR 0114](../architecture/decisions/0114-remote-proxy-source-check-and-verification.md)), which
    completes S3a;
  - S3b part 1 (PR #135,
    [ADR 0112](../architecture/decisions/0112-certificate-management-managed-proxy-and-dns-01.md))
    renews the internal certificates and rotates the installation CA with overlapping trust;
  - S3b's managed proxy with HTTP-01, DNS-01 and the site CA for browsers is in review, not merged;
  - S3c, a tunnel provisioned through Cloudflare's API (ADR 0109, as the Proposed
    [ADR 0123](../architecture/decisions/0123-managed-tunnel-ledger-backups-and-takeover-rebind.md)
    amends it): part 1 (PR #253) adds the API client, the ledger and provisioning, which the
    installer does not call yet; parts 2 to 5 are not merged.

  **Slice S10, storage encryption, is complete,** each part with `main`'s CI passing at its merge:
  - S10a, the check, judged on a real kernel by the required check `storage-encryption` (PR #87,
    merged as `e027e25`, [run 116](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47432654246));
  - S10b, Doctor's check and the one installation report format (PR #88, merged as `b7ee4a0`,
    [run 106](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47429228887));
  - S10c, the installer's inspection on every run, the report, and the operator's attestation,
    bound to the installation, the host and the storage (PR #98, merged as `a85c097`,
    [run 186](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47466884100)).

  It is reported, never required. Its attended confirmation on a real host is part of S11, and S8 and
  S12 must void every attestation on a restore or a recovery (#101).

  **Slice S4, church identity and branding, is complete** (ADR 0102 §9, ADR 0046 as revised), each
  part with CI passing on its merge commit:
  - S4a, the church's name, one logo and the sidebar choice in Core, each with its own revision
    (PR #85, merged as `6201f19`, [run 128](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47437880155));
  - S4d, neutral wording on every shell screen, with a guard (PR #86, merged as `bc013bc`,
    [run 145](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47449038141));
  - S4b, the public presentation and logo, and the owner's settings routes (PR #113, merged as
    `0bd6363`, [run 230](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47535283654));
  - S4c, Settings → General and Branding, and the name and logo across the shell without a restart
    (PR #114, merged through the merge queue as `7ca3caf`, the queue's
    [run 260](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47585716766) on that commit).

  **Slice S5, mail in the Dashboard, is complete** (ADR 0102 §10, option M1, with its hardening as
  [ADR 0107](../architecture/decisions/0107-dashboard-mail-settings.md) amends it), each part with
  `main`'s CI passing at its merge:
  - S5a, Core's owner-held mail settings file, changed only through a recorded transition and used
    only when the records confirm it, the mail directory, and the outbound address rules for
    Dashboard mail (PR #82, merged as `c63f114`, [run 195](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47473979835));
  - S5b, the owner's Settings → Email routes and the test message (PR #83, merged as `63a0d51`,
    [run 214](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47523445145));
  - S5c, Settings → Email, the owner's page, with `email` reserved as a module id (PR #103, merged
    as `16e8f58`, [run 228](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47533251176)).

  Host-configured mail stays supported (ADR 0107 §1, D5).

  **Slices S6, backups, S7, off-host anchors, S8, restore, S9, upgrade and rollback, and S12,
  recovery procedures, are complete** (ADR 0102 §5 and §11–§15, with ADR 0103 and ADR 0117), each
  pull request merged through the merge queue with its run on that very commit passing. ADR 0102's
  status lists each one, with its merge commit and run:
  - S6: PRs #127, #131 and #134 (the destination, the service and repositories, the recovery keys
    and records), #137 and #141 (the job, the nightly run and `backup.recent`), #142, #143 and #146
    (the weekly restore check, the quiesced backup, attended pruning);
  - S7: PRs #147 and #157 (checkpoints copied off the host every five minutes, and a restore checked
    against them);
  - S8: PRs #159, #161–#165 and #167 (planning from the share, the rebuild, isolated verification
    against the anchors, the signing key's proof, a takeover and its backups), #234 (the in-place
    restore) and #242 (#240);
  - S9: PRs #160 (Doctor and a database behind its release, #44), #214 and #215 (the plan), #222
    and #225 (the upgrade and its proof on a host) and #235 (rollback);
  - S12: PRs #171 and #177 (sessions and passwords ended, an owner's password at the terminal), #174
    (a suspect signing key), #172 and #173 (`fence`, an old host's keys removed), #223 and #224
    (`rotate`), #227, #243 and #246 (compromise recovery).

  Their real-host runs (the real share, a restore onto a second machine, a recovery run for real)
  are part of S11.

  S11, the attended exit proof, comes last. Its attended test was run on 2026-12-25 and is not
  complete: the results are on #50, and [ROADMAP §7](../product/ROADMAP.md) lists the open checks.
- **The backup responsibility boundary accepted, 2026-12-01.**
  [ADR 0103](../architecture/decisions/0103-backup-responsibility-boundary.md) (PR #323) amends ADR
  0102's backups:
  - Ekklesia makes, verifies, carries and restores encrypted backups, and reports their health;
  - the installation operator secures and keeps the storage;
  - Doctor reports each storage protection as verified, operator-confirmed, known absent or
    unverified, and an operator gap is a warning, never a universal installation blocker.

  S0 gates no remaining slice. Encryption, backup verification, audit integrity and 2.5b's activation
  requirements are unchanged.
- **Parallel development tracks, decided 2026-12-01** ([ROADMAP §23](../product/ROADMAP.md);
  #303). Track A no longer waits for Stage 2.5a since 2026-12-28
  ([ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)); its tasks
  50, 51 and 53 started once Core 0.2.12 was published. Track B starts once Core 0.2.12 is published
  ([ADR 0137](../architecture/decisions/0137-module-work-starts-once-0-2-11-is-published.md),
  2026-12-25;
  [ADR 0140](../architecture/decisions/0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md),
  2026-12-26):
  - **Track A:** Stage 1's completion milestone first (the Dashboard module installer, ROADMAP §5;
    moved up 2026-12-26, ADR 0143); this plan, M4–M9, with Stage 2.5b as soon as the tasks it builds on
    are done; then the 0.3.0 gates, and Stage 3;
  - **Track B, outside this plan:** operational modules and supporting infrastructure, built against
    the latest published compatible Core release. In priority order, changed 2026-12-28 (ADR 0160):
    Signage; People; Roster; Calendar; Announcements; Communications; the Site Node and Fleet Agent;
    Production. People comes before Roster.

  Shared Core capabilities that Track B needs, such as Settings → Devices, are coordinated between
  the tracks: each has its own accepted ADR and ships in a Core release. Modules use only the
  published SDK and capability contracts. There is no divergent Core distribution and no bypassing of
  release verification. Protected-data activation is unchanged: synthetic-data development may come
  first, protected operational use may not. Planning only: no module implementation before Core
  0.2.12 is published, and no real church installation in use before Stage 2.5a is complete.
- **Development concurrency corrected, 2026-12-04**
  ([ADR 0106](../architecture/decisions/0106-dependencies-decide-order-not-a-pull-request-limit.md),
  the maintainer's decision). The two tracks mean that Core and modules are developed concurrently
  after Stage 2.5a. They never limited the project to two implementation pull requests at a time,
  and ADR 0102's cap of two open slices is withdrawn:
  - independent implementation tasks may run concurrently, in this plan, in Stage 2.5a, and across
    the tracks;
  - dependencies decide the order, through the "Needs first" entries and the dependency map (§2),
    not a limit on open pull requests;
  - each implementation pull request has its own Git worktree and branch, and a thread may have
    several where its environment allows;
  - changes to shared files, contracts, migrations, deployment infrastructure and CI workflows are
    coordinated between the threads that make them, with one owner and one implementation for each
    shared interface; ownership sets the order of integration, not when independent work begins;
  - before any implementation pull request merges, current `main` is fetched and brought into its
    branch when it has advanced, overlapping changes are resolved and reviewed, the complete
    required CI suite passes on the resulting commit, an approval of a changed implementation no
    longer counts, and merges are coordinated so `main` does not advance unnoticed in between;
  - how many tasks run at once follows actual CI capacity, other resources, and review capacity;
  - modules remain independently developed, versioned and released against published Core
    contracts;
  - every existing security, architectural review, verification and release requirement stays.

  It authorizes no work. Stage 2.6's module implementation waits until Core 0.2.12 is published
  (ADR 0137, 2026-12-25, and ADR 0140, 2026-12-26; before those decisions, until Stage 2.5a was
  complete and released).
- Tracking: gate issue #150
- Architecture: ADRs [0074](../architecture/decisions/0074-account-and-person-boundary.md)–[0081](../architecture/decisions/0081-encryption-keys-deletion-and-retention.md), all accepted and merged
- Baseline: `main` at `355b200`. Releases are on the 0.2.x line, and the last tag is `v0.2.8`.

This plan orders the work that turns ADRs 0074–0081 into running software. It is **not** a design
document. Where it summarizes an ADR, the ADR is authoritative. Where an ADR lists the tests for a
slice, the task points at that list instead of copying it, and adds only what the plan itself
requires.

The plan changes no decision. Where the accepted ADRs leave a conflict or a gap that implementation
has to resolve, §7 names it and §8 proposes a resolution for the maintainers to approve.

## Contents

1. [Implementation baseline](#1-implementation-baseline)
2. [Dependency map](#2-dependency-map)
3. [Milestones](#3-milestones)
4. [Tasks](#4-tasks)
5. [Stage 2 and Stage 2.5](#5-stage-2-and-stage-25)
6. [Gates](#6-gates)
7. [Risks and blockers](#7-risks-and-blockers)
8. [Decisions this plan needs](#8-decisions-this-plan-needs)
9. [Issue tracking](#9-issue-tracking)
10. [The first task](#10-the-first-task)
11. [Changes to the product documents](#11-changes-to-the-product-documents)

## 1. Implementation baseline

Inspected in the source, the migrations, and the tests on `main` at `355b200`.

| Area | Implemented | Partial | Missing |
| --- | --- | --- | --- |
| **Identity** (Better Auth 1.7.19) | Email and password sign-in and sign-out, sessions, email verification and password reset (ADR 0038), the trusted client address (ADR 0017), the identity schema-drift check, the 1.6.23 continuity fixture and the ADR 0079 transaction tripwire test | Rate limiting is Better Auth's in-memory limiter, per process | Account status, deactivation, deletion, step-up authentication, enrollment credentials, invitations, email-first registration, a durable limiter |
| **Accounts** | `ekklesia_core_user_preference`; the signed-in Account's own summary and preferences (`/api/v1/account`) | — | Account information for modules (status lookup, gated display names) |
| **Authorization** | Permission registry (Core and module), the evaluator with `public`, `authenticated`, and `restricted` baselines, explicit and relationship grants with scope and expiry, device permissions, `/api/v1/grants` (list, create, revoke), and `ekklesia_core_authorization_audit` | Scopes are opaque strings with no scope types. The authorization audit is append-only only by convention. | Roles, assignments, templates, permission records, the dependency closure, explain mode, scope types, protection levels, custodians, access requests, emergency access |
| **Platform owner** | `ekklesia_core_platform_owner`, the **bypass** in `core/src/authorization/evaluator.ts` (`isOwner \|\| hasGrant`), the bootstrap singleton, `authorization:bootstrap-owner`, `identity:create-initial-owner` (used by `scripts/smoke-deploy.sh`), and owner-only Settings General, Branding, and System (`apps/api/src/dashboard-settings-routes.ts`) | — | Everything that replaces it (ADR 0077) |
| **Events** | — | — | ADR 0075's event log, dispatcher, and snapshot reader. No outbox exists. MQTT is legacy and is not used by Core. |
| **Audit** | The authorization audit table only | — | ADR 0080's store, writer, sealing, capture triggers, checkpoints, retention, reading, alerts |
| **Modules** | Manifest 8 and 9, discovery, lifecycle (enable and disable), configuration, Module Database ABI v1 (transactional), storage with signed URLs, native realtime, module UI, Module Packages | — | Manifest 10, the module authorization service, account events, the audit API, protection API |
| **Storage** | S3-compatible provider, bucket declarations, signed URLs | — | Bucket protection levels, controlled delivery, platform encryption |
| **Data protection** | — | — | Encryption, keys, the destroyed-key ledger, retention, legal hold, exports |
| **Backups** | — | — | No backup, restore, or inventory tooling exists in this repository |
| **Shell** | Sign-in pages, Your account, Settings General, Branding, Displays, Discover, System, and Navigation | — | Accounts, Roles & Access, Invitations, Security, Data |
| **Migrations** | Core migrations `0000`–`0010` in `core/drizzle`, operator-applied, forward-only | — | — |

Two facts shape the order more than any other:

- **The owner bypass is the only administrative path today.** There is no grants UI, and every
  Settings section an administrator uses is reached through it. It keeps working on every commit of
  `main` until recovery (task 25), the last-administrator safeguards (task 26), and the conversion
  (task 27a) are built and a cutover verification has passed on the installation. Only then does
  task 27b retire it.
- **Signage's six permissions are unclassified** (manifest 9). The cutover's carry-over excludes
  unclassified permissions (ADR 0077 §9, ADR 0078). Signage must therefore publish a manifest 10
  release that classifies them **before** the cutover release, or former owners lose Signage access.

## 2. Dependency map

An arrow means "must merge before". Milestones are in bold.

```text
M0  upgrade-path harness (1) ── module range gate (2)                     ← start now, in parallel
      │
M1  permission metadata contracts (3) ─┐
    account + audit declarations (4) ──┼─► package train release R1 ─► Signage v10 release (6),
    Core discovery of v10 (5) ─────────┘   once a Core with task 5 is published  │
      │                                                                          │
M2  snapshot reader (7) ─► audit store (8) ─► auth capture (9, needs 49)        │
                     └──► event log (10) ─► dispatcher (11)                       │
                          audit store (8) ─► checkpoints (12), platform records (13)
      │                                                                          │
    EARLY M8 (during M3–M4): ADR amendment (49) ─► crypto core (50)               │
      ─► hierarchy + ledger (51) ─► audit encryption (52)   ← sealing for M5, M6  │
      │                                                                          │
M3  roles + permission records (14) ─► account status (15)                         │
      ─► permission-record operator recovery (15a) ─► evaluator (16)              │
      ─► authorization API (17) ─► module runtime authorization (18) ─► UI (19)   │
      │                                                                          │
M4  classification records (20) ─► admin permissions (21) ─► Settings gating (22) │
      ─► module-access authority (23) ─► protected granting rules (24)            │
      [GOVERNANCE DESIGN AND ADR (21a), documentation only: ADR 0162, accepted before 23]
      ─► PASSWORD POLICY (24a; ADR first; needs only 8, 9) ◄ COMPLETE, IN 2.5a    │
      ─► recovery (25) ─► last-admin safeguards (26) ─► step-up (26a, from 28)    │
      ─► protected Accounts, keyholders, approvals, secure execution (26b)        │
      ─► Governance & Recovery UI, transitions, keyholder recovery (26c)          │
      ─► CONVERSION, both paths live, governance readiness (27a, R2a) ◄───────────┘
      ─► cutover verification passes on the installation ─► OWNER PATH RETIRED (27b, R2b)
      │
M5  credentials + limiter (29), every password under the policy from 24a
      ─► enrollment account creation (30)
      ─► invitations, sealed addresses (31, needs 51) ─► acceptance (32) ─► invitations UI (33)
      ─► public registration (34) ─► post-registration steps (35) ─► enrollment doctor (36)
      │
M6  access requests (37) ─► emergency access (38) ─► custodian appointment (39)
      ─► epochs + protected delivery (40) ─► protected-use audit (41) ─► UI (42)
      │
M7  audit retention (43) ─► audit reading (44) ─► alerts + Security UI (45); module audit API (46)
      │
M8  retention + legal holds (47, wires holds into 51) ─► account deletion (48)
      ─► requests, export and erasure across modules (48a, needs 53)
      module protection API, manifest 11 (53) ─► encrypted buckets (54) ─► exports (55)
      ─► Core personal data (56) ─► Settings → Data UI (57)
      │
    Stage 2.5b, once what it builds on is done: keys, kit, inventory, drills, the history's copy
      ─► ACTIVATION, after 27b  ─►  production use of M5 and M6
      │
M9  Stage 2 exit verification (58)  ─►  Signage range for 0.3.0 (59)  ─►  Core 0.3.0
      (Stage 2.5a, the installer and operational setup, ran before M4: §2, the interruption.)
```

**The dependencies that matter most, and why:**

| Dependency | Reason |
| --- | --- |
| Shared snapshot reader (7) before the audit (8) and the event log (10) | ADR 0080 §7 builds the sealer on ADR 0075's reader. The reader is written once. |
| Audit store (8) before the dispatcher (11) | ADR 0075's operator commands (re-baseline, skip, convert) must write audit records. |
| Event log (10, 11) before account status (15) | ADR 0075 §5: no deactivation or deletion flow ships before the log and its delivery exist. |
| ADR 0084's P1a and P1b, and ADR 0085, before the event log (10) | Task 10's guarantees rest on the runtime role's restricted privileges, so it is built and tested under them from its first commit (#206; `database-trust-boundaries.md` §12). |
| Roles and permission records (14) before classification (20) and the conversion (27a) | The conversion fails closed without permission records (ADR 0077 §9). |
| Permission-record operator recovery (15a) before the evaluator (16) | Once decisions read the records, one start with a different registry can suspend the permissions administration needs. An operator must be able to undo that first, without any product permission (ADR 0087 §8). |
| Signage v10 release (6) before release R2a | The carry-over excludes unclassified permissions; the cutover verification fails until Signage is classified. |
| Recovery (25) and safeguards (26) before the conversion (27a), and a passing verification before the owner path is retired (27b) | The kickoff decision on #150: the initial administrator is replaceable "provided a safe administrative recovery path remains". `main` stays deployable throughout. |
| Protected granting rules (24) before the conversion (27a) | The carry-over must exclude protected permissions. |
| Step-up (26a, formerly 28) before acceptance (32), emergency access (38), and governance approvals (26b) | All three require it (ADR 0078 §5, ADR 0079 §5, [D7](#d7-governance-and-recovery)). It still needs recovery (25), because a session from before a recovery never qualifies. |
| Governance design (21a) before module-access authority (23) | ADR 0162 §3a separates having a permission from giving it, and 23 and 24 build that. |
| Governance design (21a) before recovery (25) | Recovery is built to accommodate keyholder-assisted recovery and governance's protection of itself, which may amend ADR 0077 §6 and §7 ([D7](#d7-governance-and-recovery)). |
| Governance (26b, 26c) before the conversion (27a) | The maintainer's intent: the governance safeguards exist before the transitional platform-owner model is retired ([D7](#d7-governance-and-recovery)). |
| Password policy (24a) before recovery (25), governance (26b, 26c), `admin:enroll-initial` (27a), every enrollment workflow (29–34), and Stage 2.5a's installer (#303: 24a is therefore done in 2.5a) | One server-side policy applies on every path from its first version, so no new password-setting path ships with today's 8-character rule and is brought into line later ([D8](#d8-password-security-policy)). |
| The owner path retired (27b) before **activation** (Stage 2.5b) | While the bypass exists, one person passes every check. No real person's information goes in before it is gone (ADR 0160 §1, ADR 0154 §5). |
| Entries (53c) in the same release as the first call that opens anything (53d) | A contract that promises accountability has to have it (ADR 0155). |
| Encryption **activation** (Stage 2.5) before production use of invitations, registration, protected permissions, and protected free text | ADR 0081 requires that data encrypted; see [D5](#d5-encryption-dependent-workflows-and-production-activation). |
| Legal holds (47) before account deletion (48), and wired into key destruction (51) | Deletion and destruction must check holds. Destruction stays dormant until both exist. |
| ADR amendment (49) before the key hierarchy (51) | See [decision D4](#d4-key-destruction-is-two-phase). |
| Stage 2.5 recovery kit, key-set backup, and restore before **activation** | ADR 0081 §4 and §9. Stage 2 builds encryption; it never turns it on in production. |

**Outside Stage 2:**

- **Stage 2.5** owns the installer, the recovery kit, key-set and data backups, the backup
  inventory, restore and drills, off-host audit anchors, the installer's provisioning of the database
  roles (which exist from ADR 0084's P1), the storage encryption check, the browser enrollment link, and the **activation** of encryption (§5).
  Since #303 it runs in two parts: **2.5a** (the installer, role provisioning, operational backups
  and restore, the storage check's report, and task 24a), and **2.5b** (everything else), once the
  tasks it builds on are done (ADR 0160). §5 assigns each item.
- **People (Stage 4)** consumes: account events (11), account information (15), relationship grants
  (18), post-registration steps (35), record classes and subject keys (53), and encryption activation
  (Stage 2.5). People cannot store personal data in production before activation.
- **Chat (Stage 8)** adds ADR 0078's end-to-end guard tests (its step 9).

### The planned interruption after M3

Approved on #303 (2026-11-29). Parallel tracks were decided on 2026-12-01 ([ROADMAP
§23](../product/ROADMAP.md)). The execution order is now:

```text
M0–M3 (complete)
  ─► Stage 1's completion milestone: the Dashboard module installer (next in Core since
     2026-12-26, ADR 0143; doesn't wait for Stage 2.5a)
  ─► Stage 2.5a: installation and operational setup, including task 24a (moved forward). Its open
     checks are due before a church uses an installation, and hold up neither track (ADR 0160)
  ─► in parallel:
       Track A (this plan): M4 resumes at task 20 ─► M5–M9, and Stage 2.5b (governance establishment
                            and protected-data activation) as soon as what it builds on is done
                            ─► the 0.3.0 gates (task 59, #153) ─► Stage 3
       Track B (outside this plan): Signage ─► People ─► Roster ─► Calendar ─► Announcements
                            ─► Communications ─► Site Node and Fleet Agent ─► Production,
                            each against the latest published compatible Core release
```

- **Two tracks are two streams of work, not two pull requests** (ADR 0106, 2026-12-04). Within
  Stage 2.5a, within each track, and across the tracks, independent tasks run concurrently, ordered
  only by their dependencies and limited by CI, resource and review capacity. Track A
  no longer waits for Stage 2.5a (ADR 0160), and Track B starts with Core 0.2.12 (ADR 0137, ADR 0140).
- **Stage 2.6's work** (operational deployment, Production, the Site Node and Fleet Agent) runs in
  Track B. **Settings → Devices** is a shared Core capability, delivered by its own accepted ADR and a
  Core release when Track B needs it. Its place among M4–M9 is coordinated between the tracks.

- **Nothing in M4–M9 changes,** except that task 24a is already merged when M4 resumes. Every
  dependency in the table above still holds.
- **Stage 2.5a needs from this plan only task 24a,** complete since 2026-11-30, and the roles and
  audit worker of ADR 0084 P1a, P1b, P2, and P4, which are implemented. The two questions that
  needed a decision were decided with ADR 0102 (2026-11-30):
  - ADR 0084's **P3** (migration-runner safety), a prerequisite of **P5** (the installer), comes
    first. **Done:** PR #321, merged 2026-12-01;
  - **off-host audit anchors** move forward from 2.5b.
- **The interim installation is single-human:** the existing owner model, no enrollment, no
  governance, operational AV and Signage data only, no protected module permissions, reviewed
  first-party modules only, and private (local network and VPN). It is recorded as an **upgrade-path
  fixture** for tasks 27a and 27b and for Stage 2.5b (§6).

## 3. Milestones

| Milestone | Delivers | Visible to users | Release |
| --- | --- | --- | --- |
| **M0** Safety net | An upgrade-path test from 0.2.8, and a guard against module ranges that exclude the next release | Doctor warning only | Any |
| **M1** Contracts | Manifest 10 in the public packages; Core reads it; Signage classifies its permissions | Nothing | **R1**: package train |
| **M2** Event and audit foundations | The event log and dispatcher; the sealed, checkpointed audit store; authentication capture | `pnpm audit:verify`, doctor checks | Any |
| **M3** Roles and effective access | Roles, assignments, expiry, effective access with explanations, account status, the operator's recovery of suspended permission records, the module authorization service | Settings → Accounts, Roles & Access | Any |
| **M4** Administrative authority | The end of the permanent owner: permission-gated Settings, module-access authority, the **password security policy** (before recovery; done earlier, in Stage 2.5a, per #303), recovery, last-administrator safeguards, **Governance & Recovery** (protected Accounts, two-person authorization, a secure administrative boundary, step-up), **two-step sign-in** (ADR 0131), then the conversion and the retirement of the owner path | Administrator role; Settings sections by permission; Settings → Governance & Recovery; Your account → Security (two-step sign-in) | **R2a** (conversion, both paths live), then **R2b** (owner path retired), with Signage's minimum version named |
| **M5** Enrollment | Invitations, then email-first public registration, with a durable limiter, each under M4's password security policy from its first version; post-registration steps for modules | Invitations, registration pages, **in production only after activation** | Any (see [D5](#d5-encryption-dependent-workflows-and-production-activation)) |
| **M6** Protected content | Access requests, emergency access, custodian appointment, protected delivery | Protected-access requests and reviews, **in production only after activation** | Any (see [D5](#d5-encryption-dependent-workflows-and-production-activation)) |
| **M7** Audit operations | Retention, reading with redaction, alerts, the module audit API | Settings → Security → Activity; Your account → Security | Any |
| **M8** Data protection | Retention, legal holds, account deletion; encryption, keys, the ledger, exports, all **dormant** in production | Settings → Data; account deletion | Any |
| **M9** Stage 2 exit | Clean-install and upgrade verification of the whole stage; Signage's range for 0.3.0 (task 59) | — | Gate #150 closes |

**Between M3 and M4** (#303): Stage 2.5a, which includes task 24a. M4 resumes at task 20 without waiting
for its open checks (ADR 0160, 2026-12-28). Stage 2.6's module work is in Track B, outside this plan, from
the publication of Core 0.2.12 (2026-12-01; ADR 0137, 2026-12-25; ADR 0140, 2026-12-26). M8's tasks
50, 51 and 53 start then too (ADR 0140).

Milestones M5, M6, and M7 depend on M4 but not on each other except where a task says so, and may
overlap. M8's tasks 49–52 run early, during M3 and M4 (see M8). M8's task 48 needs M6's task 38, because deletion is a gap-opening path.
*(Corrected 2026-12-28: task 47 was named here too. It opens no gap, and its own entry never listed 38.)*

### The releases up to 0.3.0

Approved by the maintainer on 2026-12-28 ([ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)).
The numbers show the order, not dates. A release that gets too large is split, and the ones after it
move by a number; the rules in ADR 0160 §1 hold wherever the numbers fall. Each release also carries
security fixes from the maintainer's private register.

| Release | Tasks of this plan | Beside them, in Core | What modules can do from it |
| --- | --- | --- | --- |
| **0.2.14** | — | Setup in the browser; the Dashboard module installer (ADR 0143); a new public path to the Dashboard is refused until 0161 is built (ADR 0160 §3) | — |
| **0.2.15** | 50, 51, 56a | The platform's update from the Dashboard (ADR 0152); manifest 11; a database user for each module (ADR 0153); *Back up now* (ADR 0167) | — |
| **0.2.16** | First parts of 26a and 26d | The new look (ADRs 0145 to 0147); the conditions for a public address (ADR 0161); signed-in devices (#310); the whole database copied to the backup storage within seconds (ADR 0167); a warning when that storage is in the same machine (ADR 0179) | — |
| **0.2.17** | 20–24, 46, 52, 53a–53d | Public events for a church's website; files copied to the backup storage as they come (ADR 0167) | **People** is built, with invented people only. A module can say that what was saved is backed up |
| **0.2.18** | 25, 26, rest of 26a, 29, 30, 43, 47, 53e, and the administrator's removal of a second step (26d) | A one-time link for staff Accounts; signing somebody out everywhere (#311); a copy of the backups outside the building (ADR 0179, here at the earliest) | People's search, and its teams (ADR 0169 §8) |
| **0.2.19** | 26b, passkeys (rest of 26d) | Messages from modules, and whom people can answer (ADRs 0148, 0150); one look for the church's emails (ADR 0170); the church's name and logos for modules (#377); rooms and Devices (ADR 0138); ADR 0157 | **Roster** is built, with invented people only |
| **0.2.20** | 26c, 27a (**R2a**), 37, 38 | Stage 2.5b's recovery kit, key-set backup, inventory, drill, and the history's copy with its warnings; repeating what was taken back after a restore, and going back to an earlier moment (ADR 0167 §11); links in emails without an Account (ADR 0171) | — |
| **0.2.21** | 27b (**R2b**), 39, 40, 44 | Stage 2.5b's activation command, and separate readiness (ADR 0164); a public page for a published roster (ADR 0174) | A rehearsal of everything, with invented people. By then people who serve choose for themselves through a link in an email, and a guardian for a young person (ADR 0169 §5, ADR 0171 §7) |
| **0.2.22** | 45, 48, 48a, 55, 57, first part of 56b | A printout as an open PDF, with task 55 (ADR 0172), and one for a church's website (ADR 0174) | **The earliest use by staff with real people's information,** in People. Roster waits for 0.2.23 |
| **0.2.23** | 31–33, 41, 42, first part of 35 | Fixes from the independent security test | **The release to plan with.** Volunteers sign in. **Roster** can be used with real people's information, young people who serve included, with the page or the PDF for the church's website there by then (ADRs 0169 §6 and 0174) |
| **0.2.24** | 34, rest of 35, 36 | — | Members sign up |
| **0.2.25** | 54, rest of 56b | Uploads over 32 MiB (ADR 0139); the first phase of Devices with the Site Node (ADR 0178), if ready | Photos and attachments |
| **0.3.0** | 58, 59 | An independent security review of the whole platform. Nothing new | — |

- **A release opens nothing by itself** (ADR 0160 §2). Before real people's information goes in, §5's
  prerequisites and the
  [privacy plan's gates](../architecture/privacy/implementation-plan.md#when-real-information-may-go-in) have to be
  met on that installation.
- **0.2.16's first parts of 26a and 26d** need neither 21a nor recovery (25): the sign-in asked for again
  before the critical changes that [ADR 0165](../architecture/decisions/0165-the-sign-in-is-asked-for-again-before-critical-changes.md)
  names, and authenticator-app and recovery codes. What needs them comes with 0.2.18 and 0.2.19.
- **The Dashboard's public address:** no installation gets a new one until
  [ADR 0161](../architecture/decisions/0161-when-the-dashboard-may-have-a-public-address.md) is built and its
  conditions are met there. That ADR has the order of the work: first the routes that answer without a sign-in,
  app codes, and the sign-in asked for again; then the conditions in Core, the public address beside the inside
  one in the installer, and setup's pages. Its last pull request ends the refusal. One that is public already
  is the only exception (ADR 0160 §3 has its exact limits), and it ends with 0.2.16: from then on it meets the
  same conditions, or closes. Until 27b, an installation has either a public Dashboard with the owner's
  Account alone, or staff Accounts and a private one. A public name that answers nothing but the pages behind
  links in emails isn't the Dashboard, and has conditions of its own
  ([ADR 0171](../architecture/decisions/0171-links-in-emails-without-an-account.md) §9). What is tested:
  - **With 0.2.14,** the installer's own tests, with stand-ins for Cloudflare and for the certificate
    authority: an installation that is recorded as public goes on through every way in, and a restore opens at
    exactly its names. Another name, a private installation that becomes public, a private one's backup restored
    as public, and a removed tunnel are refused. On virtual servers, a published 0.2.13 for the church's own
    network is updated and restored.
  - **With 0.2.16, before a new address can open:** each way in for real, with a Cloudflare account and a
    publicly trusted certificate. An installation that has been public since 0.2.13 is updated, moved and
    restored on virtual servers and comes back at its own names each time. It closes where a condition isn't
    met, keeps its settings and works inside the building, and stays open where all are met. The maintainer
    says that no such installation exists today (2026-12-29), so 0.2.14 doesn't wait for this.
- **0.2.19 is the fullest release.** If it is too full, Roster moves to 0.2.20, together with what it needs from
  Core: messages from modules, the look of emails, the contact, and the name and logos. The releases after it keep
  their numbers.
- **Roster, and what it needs from People, Calendar and Core,** step by step with what each waits for, what has to be shown,
  and what holds before real use, is in [the plan for Roster](roster-plan.md). It moves no release.
- **Links in emails** come with 0.2.20, and with 0.2.21 at the latest, so that the rehearsal and the independent test
  have them. If one of these releases is too full, the links give way first, before keyholder recovery and the end of
  the owner's bypass.
- **Four tasks come before something they need by their own entries.** Two are only cut into independent
  parts. Two need a decision first, and nothing of them is built before it is accepted:

  | Task | What it needs | How it is met |
  | --- | --- | --- |
  | **56b**, first part, 0.2.22 | 34, for the addresses that enrollment stores | Its first part covers the columns that exist then, and needs only 51. Its test fails when any task, 31 and 34 included, adds a plaintext personal column that isn't in the register |
  | **35**, first part, 0.2.23 | 34 | Its first part offers the steps to an Account from an accepted invitation (32), as ADRs 0075 §6 and 0079 §5 already say. After public registration they come with 34 |
  | **29 and 30**, 0.2.18, and all of enrollment after them | 26d | They need 26d's first part and the administrator's removal, not passkeys (ADR 0131 §13). The one-time link for staff changes ADRs 0079 and 0083 §2: a decision of its own |
  | **37 and 38**, 0.2.20 | 27b | Built before it, and refused in production until 27b and activation. That changes ADR 0078's order: a decision of its own |

- **What stays refused in production, whatever the numbers say:** invitations and public registration until
  activation (D5); a module's `sensitive` and `safeguarding` permissions until activation, and until
  their use is audited and shown (41, 42); everything about children until a decision builds that part of the
  safeguarding design (DESIGN §20A), except young people who serve
  ([ADR 0169](../architecture/decisions/0169-young-people-serve-by-name.md)); encrypted files until 54. Each has a
  test that calls the server directly.
- **Production and 0.3.0** don't wait for each other.

## 4. Tasks

Every task is one pull request off `origin/main`, unless it says otherwise. Independent tasks may
run at the same time; dependencies decide the order (ADR 0106). Each one:

- is developed in its own Git worktree and branch, coordinates any change to shared files,
  contracts, migrations, deployment infrastructure or CI workflows with the other tasks in flight,
  and is revalidated against current `main` before it merges, as ADR 0106 rule 5 sets out;
- runs `pnpm verify`, and `pnpm test:migrations:integration` when it touches the database or the API;
- adds the tests it lists, as new tests, and keeps every existing test passing;
- updates the documentation it changes, and adds an ADR cross-reference note when it implements one;
- sanitizes every error that reaches a user, log, CLI, or `pnpm doctor`, as
  `core/src/migrations/runner.ts` does;
- makes migrations **forward-only and additive**, applied only by the operator, unless the task says
  otherwise.

A field a task leaves out takes its default: **Database:** none. **Interfaces:** only those in the
ADR's slice. **Rollback:** supported. **Ships separately:** yes. The tables in M6 and M7 use the same
defaults.

"Rollback" means returning to the previous release's code against the migrated database. Unless a
task says otherwise, the previous code ignores new tables and columns, so rollback is supported.

### M0 · Safety net

#### 1. Upgrade-path harness

- **Objective:** a repeatable test that upgrades a database created by the 0.2.8 release to the code
  under test, and proves existing users are unaffected.
- **Areas:** `scripts/smoke-deploy.sh` (a new `upgrade` scenario in the existing matrix, not a new
  job, because the runner runs about two jobs at once), `core/tests/fixtures/`.
- **Needs:** nothing.
- **Database:** a committed fixture dump made **once** by the real 0.2.8 code: one platform owner,
  one revoked owner, explicit and relationship grants, Signage's permissions granted to a
  non-owner, a paired display, a live session, and an Account with an 8-character password. Like
  the Better Auth 1.6.23 fixture, it is **never regenerated**. A later release adds its own beside it.
- **Tests:** restore the fixture into disposable PostgreSQL 18, apply migrations, start the API, and
  check that the session still authenticates, the 8-character password signs in, the display still
  receives content, every grant still authorizes, and the owner still sees every Settings section.
- **Accepted when:** the scenario runs in CI, and fails if any of those checks fails.
- **Rollback:** test-only.
- **Ships separately:** yes. Every later milestone gate uses it.

#### 2. Module compatibility range gate (#153)

- **Objective:** no release or upgrade can silently strand an installed module outside its platform
  range. This is #153's option 2. It does not close #153, which also needs task 6's Signage release.
- **Areas:** `core/src/diagnostics/doctor.ts`, `scripts/release.ts`, `packages/contracts/src/versions.ts`.
- **Needs:** nothing.
- **Database:** none.
- **Interfaces:** a doctor check that names each installed module whose range excludes the next minor
  release; a release-tooling check that refuses a version an installed first-party module excludes,
  unless a maintainer overrides it explicitly.
- **Tests:** Signage's current `^0.2.6` against 0.2.9 (passes) and 0.3.0 (reported); the override
  path; sanitized output.
- **Accepted when:** releasing 0.3.0 against today's Signage is refused by the tooling.
- **Rollback:** none needed.
- **Ships separately:** yes.

### M1 · Contracts: manifest 10

Manifest 10 carries every module-facing declaration of ADRs 0075, 0076, 0078, and 0080. ADR 0081's
field, data-class, and record-class declarations come later, in manifest 11 (task 53). See
[decision D1](#d1-manifest-10-and-11).

#### 3. Permission metadata contracts

- **Objective:** ADR 0076 slice 1 and ADR 0078 step 1's contract part: `protection` (required),
  `scopes`, `implies`, `relationshipGrantable`, `purpose`, scope-type and role-template declarations,
  and route scope declarations.
- **Areas:** `packages/contracts/src/module-manifest.ts`, `authorization.ts`, `packages/module-sdk`.
- **Needs:** nothing.
- **Database:** none.
- **Compatibility:** manifests 8 and 9 parse exactly as before. Manifest 9 stays the default for
  `templates/module` until the runtime supports 10 (task 5).
- **Tests:** ADR 0076 slice 1's validation list; ADR 0078 step 1's level and baseline combinations;
  upward `implies`, directly and transitively; v8 and v9 golden manifests unchanged.
- **Accepted when:** a v10 manifest with every new field validates, and every invalid case in the
  ADRs is refused with a stable code.
- **Rollback:** additive.
- **Ships separately:** yes, but released only together with task 4, as R1.

#### 4. Account and audit declarations

- **Objective:** ADR 0075 slice 1 (account events, account-information use, post-registration steps,
  registrar and service interfaces) and ADR 0080 slice 8's declaration part (module audit actions).
- **Areas:** `packages/contracts`, `packages/module-sdk`.
- **Needs:** task 3 (same manifest version).
- **Database:** none.
- **Tests:** ADR 0075 slice 1's compatibility tests; declared audit actions validate against their
  schema; v8 and v9 unchanged.
- **Accepted when:** both ADRs' declarations validate and are exported from the public packages.
- **Ships separately:** yes. With task 3, it forms package-train release **R1**, the contract
  packages. R1 does not make Core load version 10; task 5 does, in its own release (#165).

#### 5. Core reads manifest 10

- **Objective:** discovery and the permission registry accept manifest 10. Core's own permissions
  are classified `internal`. A manifest 8 or 9 permission is reported as **unclassified**. Discovery
  **refuses protected levels while the owner bypass exists** (ADR 0078 step 1), and **in production
  until encryption is active** ([D5](#d5-encryption-dependent-workflows-and-production-activation)).
  This task adds Core's single "encryption active" check, which is always false until task 50.
- **Areas:** `core/src/modules/discovery.ts`, `core/src/modules/permissions.ts`,
  `core/src/authorization/permissions.ts`, `core/src/diagnostics/doctor.ts`, `templates/module`.
- **Needs:** tasks 3 and 4.
- **Database:** none.
- **Compatibility:** Signage (manifest 9) loads unchanged. Its display permission keeps today's
  pairing behaviour and is listed as an "unclassified display permission".
- **Tests:** a v10 module loads; a protected level is refused with a clear code; unclassified
  diagnostics; Signage's manifest loads; the template builds as v10; the activation check reports
  inactive.
- **Accepted when:** `pnpm modules:validate` accepts v10 and the deploy smoke still passes.
- **Ships separately:** yes.

#### 6. Signage: classify permissions (Signage repository)

- **Objective:** a manifest-only Signage release that adopts manifest 10, classifies its six
  permissions `internal`, and keeps its display permission. Its range claims only Core versions it has
  been tested against: `>=0.2.N <0.3.0`, where N is the first published Core release that loads
  manifest 10 (task 5), not R1's version (#165). Task 59 widens it for 0.3.0 and
  closes #153. See [decision D3](#d3-signage-releases-and-tested-ranges).
- **Areas:** `Zayin/Signage`: `ekklesia.module.json` only.
- **Needs:** release R1, and a published Core release containing task 5.
- **Database:** none.
- **Compatibility:** displays keep working; existing grants unchanged. Before release, Signage CI runs
  its tests and the module CI harness against **every Core release the range claims**: the minimum,
  0.2.N, each later published 0.2.x release, and Core `main`.
- **Accepted when:** released **before** release R2a, and named as the minimum Signage version in the
  notes of R2a and R2b.
- **Ships separately:** yes, as its own Signage release.

### M2 · Event and audit foundations

#### 7. Shared snapshot-window reader

- **Objective:** one Core-internal implementation of the snapshot-window reader, advisory-lock claim,
  generation fencing, and restore checks A and B, which both the audit sealer and the event
  dispatcher use (ADR 0075 §3, ADR 0080 §7).
- **Areas:** `core/src/events/` (new, internal).
- **Needs:** nothing.
- **Database:** none. Integration tests use a fixture table.
- **Tests:** the out-of-order-commit cases of ADR 0075 slice 3 (by position and by transaction id), a
  long-running transaction not delaying others, crash mid-window, two readers with fencing, and the
  PostgreSQL 13 version floor at its seam.
- **Accepted when:** both later consumers can be written against its interface without changes to
  it.
- **Ships separately:** yes. Nothing calls it yet.

#### 8. Audit store, writer, and sealing

- **Objective:** ADR 0080 slice 1.
- **Areas:** `core/src/audit/` (new), `core/drizzle/`, `core/src/authorization/store.ts` (grant
  changes write through the writer), `core/src/cli/` (`audit:verify`), `core/src/diagnostics/doctor.ts`.
- **Needs:** task 7.
- **Database:** additive: the audit tables, the append function, refusal triggers set `ENABLE
  ALWAYS`, the link table, and an import of `ekklesia_core_authorization_audit` rows, marked
  imported. The old table stays and is no longer written.
- **Tests:** ADR 0080 slice 1's list.
- **Rollback:** supported with a stated limit. The previous code runs against the migrated database,
  but its grant and owner changes fail, because it writes the old table, which is frozen; nothing
  changes unrecorded. Writable rollback onto the migrated database (re-opening the old table) is not
  supported: migration 0011 does not run again, so nothing would import what the previous code
  wrote, and no reconciliation exists. Rows written past the freeze anyway are kept, and fail
  `pnpm audit:verify` and Doctor. **Recovery plan, tested:** roll forward, or restore the backup taken
  before the upgrade, whose re-upgrade imports everything the previous code wrote. The release notes
  say so.
- **Accepted when:** every grant change produces exactly one sealed record, and `pnpm audit:verify`
  reports **no problem found** on a clean database, with the assurance *completeness cannot be
  established*. It never reports *verified*: ADR 0080 §6 requires an anchor independent of the
  database for that, and anchors arrive with task 12.
- **Ships separately:** yes.

#### 9. Correlation and authentication capture

- **Objective:** ADR 0080 slice 2: request ids, capture triggers on the identity tables, attribution,
  failed sign-in boundary records with flood bounds. Before activation, a failed sign-in for an
  unknown address is recorded **without** its keyed hash, because the pseudonymization key lives in
  the key hierarchy (D5, recorded by task 49).
- **Areas:** `apps/api/src/app.ts`, `core/src/identity/`, `core/src/audit/`, `core/drizzle/`.
- **Needs:** tasks 8 and 49.
- **Database:** additive triggers on Better Auth's tables. Two paths, with different guarantees
  (ADR 0080 §1 and §5, which govern):
  - **Transactional (table and service records): fail closed.** Every audited database mutation in
    §5's coverage table (a session created, a password changed, a verified flag set, a reset request,
    an Account created, changed, or deleted, and any unattributed grant or owner change) writes its
    record in the mutating transaction. If that record cannot be written, **the mutation fails**, a
    sign-in included. A rolled-back mutation leaves no record.
  - **Best effort (boundary records): never blocks.** Outcomes that commit nothing (a failed sign-in,
    a refused token, a refused grant change) and the session endings §5 assigns to the boundary (a
    sign-out and a revoke of sessions, whose deletes the coverage table deliberately does not
    capture) are recorded after the response. They never delay or fail it; a record the store cannot
    take is lost and counted, never silently dropped.
  - **The availability tradeoff, chosen deliberately:** while the audit store cannot accept appends,
    nobody can sign in and no audited change can be made, though existing sessions keep working and
    signing out still works. An unaudited session is worse than a refused sign-in. Operators see the
    cause through `pnpm doctor`'s `audit.*` checks, and the API's 5xx carries an `X-Request-Id`.
- **Compatibility:** `pnpm identity:schema:validate` must still pass, because the triggers are not
  part of Better Auth's schema. The upgrade tripwire and the 1.6.23 continuity fixture still pass.
- **Tests:** ADR 0080 slice 2's list, plus sign-in latency unchanged within tolerance.
- **Ships separately:** yes.

#### 10. Event log storage

- **Objective:** ADR 0075 slice 2, as amended by
  [ADR 0085](../architecture/decisions/0085-account-event-trust-boundaries.md) §2 and §3 (#206).
- **Areas:**
  - `core/src/events/` and `core/drizzle/`;
  - `core/src/database/privileges.ts`, for the manifest;
  - `core/src/audit/integrity.ts`, for the protection constants;
  - `core/src/diagnostics/`.
- **Needs:**
  - task 7;
  - ADR 0084 phases P1a and P1b (both merged), so the task is built and tested under the runtime
    role from its first commit;
  - ADR 0085 accepted.
- **Database:** additive:
  - the log table, with its `xid8` column;
  - the stream heads;
  - the consumer and deferred-stream tables;
  - the installation delivery state;
  - the `SECURITY DEFINER` capture triggers on `ekklesia_core_user`, each checking where it fired and
    embedding restore check A, with no callable append function;
  - `BEFORE TRUNCATE` refusals on the Account table and on every event-log table;
  - the refusal of identifier changes.

  Every trigger is `ENABLE ALWAYS`. The runtime role gets `SELECT` only on the event-log tables, and
  `EXECUTE` on no capture function. Each object is added to the privilege manifest and to the
  protection integrity check, which already expects every trigger on `ekklesia_core_user`.
- **Tests:**
  - ADR 0075 slice 2's list: an event exists if and only if its change committed, for a Better Auth
    sign-up, a Core command, direct SQL, and deletion; and no `streamVersion` gap on rollback.
  - ADR 0085's task 10 acceptance criteria: direct appends and calls refused, `TRUNCATE` refused in
    every form, identifier changes refused, one event per row for `COPY` and `MERGE`, the protection
    check, and the stated shared-role limit.
- **Accepted when:** the 0.2.8 upgrade test applies the migration under the roles, and the runtime
  role can neither append an event nor change one.
- **Ships separately:** yes. Events accumulate with no consumer; retention applies once task 11 lands.

#### 11. Dispatcher

- **Objective:** ADR 0075 slice 3, as amended by ADR 0085 §4–§6, delivering through ABI v1
  transactions, with operator commands that write audit records through task 8's writer. ADR 0085
  adds three things:
  - delivery state changes only through Core's fenced transitions. These enforce valid transitions,
    not consumer identity, while modules share the runtime role (ADR 0085 §4.4–§4.6);
  - a failing consumer's deferred state is bounded, though not its backlog;
  - the status lookup (`active` or `absent`) is available to handlers and reconcilers.
- **Areas:** `core/src/events/`, `core/src/modules/runtime.ts`, `core/src/cli/`,
  `core/src/database/privileges.ts`, `core/src/diagnostics/`, `templates/module`.
- **Needs:** tasks 8 and 10, and manifest 10 (task 5) for account-event declarations.
- **Tests:**
  - **every** concurrency test in ADR 0075 slice 3, run as the runtime role. The ADR says the slice
    may not merge without them, and this plan keeps that rule.
  - ADR 0085's task 11 acceptance criteria: the transitions and their refusals, the stated shared-role
    limit, the deferred-stream limit and version bound, the retry schedule, the Doctor states, and
    the template's status-confirming `deleted` handler.
- **Compatibility:** Signage declares no events and is unaffected. No broker and no MQTT. Task 7's
  reader stays the only reader: its tests also run against the event consumer's function-backed
  cursor.
- **Accepted when:**
  - the template module's worked example consumes `core.account.created` exactly once across a
    restart and a fresh-cluster restore;
  - its `deleted` handler removes nothing until the status lookup reports `absent`;
  - the SDK documentation gives ADR 0085 §6's standard pattern, and states that a new consumer never
    receives `created` for Accounts that already existed.
- **Ships separately:** yes.

#### 12. Checkpoints and restore detection

> **Implemented** (`docs/development/security-audit.md`). Because ADR 0084's P2 and P4 had not
> landed, the task created the audit worker with the checkpoint signer only; the sealer moves into it
> with P4 (ADR 0084 §6, #197). **P4 has since landed:** the worker seals and signs as the sealer role,
> and the API no longer seals in a converted installation.

- **Objective:** ADR 0080 slice 3: the Ed25519 signing key in its own host file, created by a host
  command; checkpoints; the checkpoint file; the export format; the standalone verifier; restore
  detection and gap acknowledgement.
- **Areas:** `core/src/audit/`, `core/src/cli/`, `scripts/` (verifier).
- **Needs:** task 8.
- **Database:** additive checkpoint table. The signing key is **never** stored in PostgreSQL.
- **Stage 2.5:** off-host anchors and the kit's fingerprint. The local checkpoint file is the only
  anchor in Stage 2, and `pnpm doctor` reports the reduced assurance.
- **Tests:** ADR 0080 slice 3's list.
- **Ships separately:** yes.

#### 13. Platform, device, and module audit records

> **Implemented** (`docs/development/security-audit.md`), with ADR 0086 for the pairing
> purge, `module.unblocked`, and the module inventory. ADR 0075's operator-action records were
> already task 11's.

- **Objective:** ADR 0080 slice 7.
- **Areas:** `core/src/devices/`, `core/src/modules/lifecycle*.ts`, `core/src/modules/configuration*.ts`,
  `core/src/migrations/runner.ts`.
- **Needs:** task 8.
- **Database:** additive: migration `core:0017_device_module_audit` (the module inventory table, the
  consistency baseline and its one record, and the device and module tables' capture triggers and
  their function).
- **Tests:** ADR 0080 slice 7's list; configuration records carry key names only.
- **Ships separately:** yes.

### M3 · Roles, scoped grants, and effective access

#### 14. Roles, assignments, and permission records

> **Implemented** (`docs/development/authorization.md`), with ADR 0087. The startup
> comparison of ADR 0076 §11 (dormant, returned, expanded, narrowed) is kept from this task on, best
> effort at each start; task 17c adds the review actions.

- **Objective:** ADR 0076 slice 2.
- **Areas:** `core/src/authorization/schema.ts`, `store.ts`, `core/drizzle/`.
- **Needs:** tasks 5 and 8.
- **Database:** additive tables for roles, role permissions, assignments, and **permission records**,
  seeded `active` from the current registry so an existing installation has nothing to review.
- **Compatibility:** the evaluator is unchanged; nothing reads the new tables for authorization yet.
- **Tests:** equivalence and serialization as in ADR 0019; expiry changes; seeding is idempotent
  across restarts; records for Signage's permissions exist after one startup.
- **Ships separately:** yes.

#### 15. Account status and account information

> **Implemented** (`docs/development/identity.md`), with ADR 0088, accepted on the reviewed
> implementation at `a22ca12` (PR #243). It covers account status, the operator's command,
> enforcement at principal resolution, session creation, and sign-in, the lifecycle events, the
> audit records, and both module lookups. The limits accepted with it:
> - re-pointing a session is #190's concern;
> - the last-owner rule is transitional until task 26;
> - an open realtime stream ends within five minutes, and protected channels follow ADR 0078 §7a;
> - ADR 0088 §9's rollback limits apply.
>
> Task 15a is next, and task 16 still waits for it (below).

- **Objective:** ADR 0075 slice 4:
  - account status in its own Core table (ADR 0074);
  - deactivate and reactivate, with session revocation;
  - the `core.account.deactivated` and `.reactivated` events;
  - `deactivated` in the status lookup, which task 11 provides with `active` and `absent` only
    (ADR 0085 §6);
  - display names, gated by `core.accounts.display-names.read`.

  The status table joins the capture functions' Account tables, with the same `TRUNCATE` refusal
  (ADR 0085 §2 and §3).
- **Areas:** `core/src/account/`, `apps/api/src/account-routes.ts`, `core/src/cli/`.
- **Needs:** tasks 8, 11, and 14.
- **Database:** additive status table; no column on `ekklesia_core_user`.
- **Compatibility:** deactivating the **last active platform owner** is refused until task 26's
  last-administrator rule replaces this. After task 38 the gap rules apply too.
- **Tests:** a deactivated Account cannot sign in and its sessions end; the event and the audit record
  commit with the change; the lookup returns `active`, `deactivated`, or `absent`; display names are
  refused without the permission.
- **Ships separately:** yes.

#### 15a. Permission-record operator recovery

Approved by the maintainer on 2026-11-22, as ADR 0087 §8 recommends.

> **Implemented** (`docs/development/authorization.md`; the runbook in `deploy/README.md`), with ADR
> 0089, accepted on the reviewed implementation at `8fe64dd` (PR #244): `pnpm permissions:records`
> and `pnpm permissions:reactivate`, migration 0020, and their tests. The limits accepted with it are
> ADR 0089's:
> - single-role installations have no owner/runtime boundary;
> - the runtime role's forged record always stands beside an unattributed change;
> - recovery narrows by the command's own registry;
> - a later start with another registry decides again.
>
> Task 16's prerequisite (below) is met once this is merged with its tests passing.

- **Objective:** a host-authorized CLI command that returns a `dormant` or `pending_review` permission
  record to `active`, so that a start with a different registry (a rollback, an empty module mount)
  can never leave the installation impossible to administer once task 16 reads the records.
- **Requirements:**
  - **Independent authority.** It is authorized by the host operator's access alone, as
    `migrations:apply` is. It needs no product permission and never relies on the platform-owner
    bypass, so it **remains usable after task 27b retires that bypass**.
  - **Registered permissions only.** It reactivates a permission only while the current registry
    declares it. The command composes the registry from the installed modules, as Doctor and
    `modules:validate` do. A permission that is still missing stays `dormant`.
  - **Under the intersection.** The record becomes `active` under what its **approved** and its
    **currently registered** declarations have in common (ADR 0087 §2's rule). Whatever the current
    declaration adds stays pending as an expansion, for an administrator under ADR 0076 §6.
  - **Nothing else.** It never creates a grant, assigns or edits a role, or approves an expansion.
  - **Audited, transactionally.** Each successful reactivation is one `permission.reactivate` record
    in the transaction that changes the record, with the `operator` actor and ADR 0076 §11's
    compatibility facts (the versions and the differences, as identifiers, enumerations, and counts).
    A reactivation whose record cannot be written changes nothing.
  - **The boundary between the host operator and the runtime role holds.** The command connects with
    the host's migration (owner) credential, never through the API or the runtime role. Code holding
    only the shared runtime role, an installed module's included, cannot make an attributed
    reactivation: 0018's capture function records any undescribed return to `active` today, and the
    migration that teaches it `permission.reactivate` accepts that description only from the owner
    role's session. A runtime-role write stays `database.change.unattributed`.
  - **Sanitized output.** It lists what it changed and what it left waiting, and never prints SQL,
    driver messages, or a credential.
- **Areas:** `core/src/cli/`, `core/src/authorization/permission-records.ts`, `core/drizzle/`,
  `deploy/README.md`.
- **Needs:** task 14.
- **Database:** one migration: the capture function's `permission.reactivate` description (owner
  role only), and its new digest.
- **Tests:**
  - reactivation under the intersection, with a wider current declaration staying pending;
  - a missing permission refused;
  - nothing granted or assigned;
  - exactly one record per reactivation, committed with it, and nothing on failure;
  - a runtime-role session cannot reactivate attributed;
  - still usable with no platform owner;
  - Core's own administrative permissions recovered after a rollback and a roll-forward.
- **Ships separately:** yes, as its own pull request.

#### 16. Evaluator

> **Implemented** (`docs/development/authorization.md`), with ADR 0090, accepted on the reviewed
> implementation at `c1bcc78` (PR #245). The decision procedure:
> - reads the permission records and the Account's sources in one snapshot;
> - follows approved `implies`, and matches candidate scopes at accepted scope types only;
> - denies a deactivated Account;
> - explains with the same procedure.
>
> Task 15a was merged and verified first, so permission-record enforcement is active. The owner
> bypass is unchanged until task 27b. The limits accepted with it are ADR 0090's:
> - an anonymous `public` check now reads the database;
> - a device permission works whatever its record says;
> - a failed first comparison suspends unrecorded permissions until its retry.

- **Objective:** ADR 0076 slice 3: sources, the dependency closure, candidate-scope matching, explain
  mode, and account-state denial.
- **Areas:** `core/src/authorization/evaluator.ts`, `ports.ts`.
- **Needs:** tasks 14, 15, and **15a**.
- **Prerequisite, mandatory (ADR 0087 §8):** task 16 does not activate permission-record enforcement
  until task 15a is **implemented and verified**: merged, with its tests passing, including the
  recovery of Core's own administrative permissions after a rollback. One start with a different
  registry can otherwise suspend the permissions administration needs.
- **Compatibility:** **the owner bypass stays**, unchanged and explicitly tested, until task 27b.
- **Tests:** ADR 0076 slice 3's list, including the property test that explain agrees with
  authorize; the bypass still allows everything for an owner.
- **Ships separately:** yes.

#### 17. Authorization administration API

> **17a complete** (`docs/development/authorization.md`), with ADR 0091, accepted on the reviewed
> implementation at `1d41b98` (PR #246, merged as `96652be`):
> - the three management permissions and ADR 0076 §6, decided over the evaluator's explanations;
> - role, assignment, and grant administration over HTTP;
> - grant expiry changes in place (migration 0021);
> - nothing new or extended while a permission it involves is suspended, owners included.
>
> **17b complete**, with ADR 0092 accepted on the reviewed implementation at `b1b2c54`
> (PR #247, merged as `4cded82`).
>
> **17c complete**, with ADR 0093 accepted on the reviewed implementation at `ab1701f` (PR #248,
> merged as `7b415d0`).
>
> **Task 17 is complete.**

The maintainer split ADR 0076 slice 4 into three pull requests, in order. Scoped delegation, scope
labels, and `contains` moved to task 18.

- **Objective:** ADR 0076 slice 4, as three pull requests:
  - **17a.** The three management permissions; role, assignment, and grant administration under
    §6; changing a grant's expiry in place (migration 0021).
    [ADR 0091](../architecture/decisions/0091-authorization-administration-and-delegation-rules.md),
    accepted; merged (PR #246).
  - **17b.** Effective access, explanations, and inspection (`core.authorization.access.inspect`).
    An Account's own explanations show a raw scope; an inspector sees "a scope you can't view"
    until task 18's labels.
    [ADR 0092](../architecture/decisions/0092-effective-access-and-inspection.md), accepted;
    merged (PR #247).
  - **17c.** §11's review. Over HTTP an administrator lists the items, reads their facts, and keeps
    a permission dormant. Reactivating, starting fresh, and accepting an expansion widen access, so
    they go through the host command of ADR 0089, extended (migration 0022).
    [ADR 0093](../architecture/decisions/0093-permission-review.md), accepted; merged (PR #248).
    Doctor is unchanged: the review's diagnostics are task 19's (below).
- **Areas:** `apps/api/src/grants-routes.ts`, `apps/api/src/role-routes.ts`, and new route files,
  `core/src/authorization/delegation.ts`, `docs/development/api.md`.
- **Needs:** task 16. 17b and 17c need 17a.
- **Compatibility:** `/api/v1/grants` keeps its request and response shapes, and enforces §6 on
  create and revoke (the maintainer's choice). Management is unscoped only until task 18.
- **Tests:** ADR 0076 slice 4's list, including the startup comparisons.
- **Ships separately:** yes, as three pull requests.

#### 18. Module runtime authorization

> **18a complete**, with ADR 0094 accepted on the reviewed implementation at `2e215ae` (PR #252,
> merged as `9f52c9b`).
>
> **18b complete**, with ADR 0095 accepted on the reviewed implementation at `570a160` (PR #254,
> merged as `3044fe1`).
>
> **18c complete**, with
> [ADR 0096](../architecture/decisions/0096-relationship-grants-in-the-module-transaction.md)
> accepted on the reviewed implementation at `ed24911` (PR #259, merged as `bcef819`). Its mandatory
> prerequisite, #253, was fixed by PR #257, merged as `0d8fd13`.
>
> **Task 18 complete.** All three pull requests are merged.

The maintainer split task 18 into three pull requests, in order, and chose a runtime guard for the
CI-harness check until the harness exists.

- **Objective:** ADR 0076 slice 5: route scope parameters, the in-handler gate, `check`, `require`,
  `filter`, relationship grants in the ABI transaction, `permissions.scopes`, and the CI-harness
  check. **Also, moved from task 17:** scoped delegation of `roles.assign` and `grants.manage`, scope
  coverage through `contains`, scope labels (and their use in 17b's explanations), and scoped grants
  over HTTP. As three pull requests:
  - **18a.** Module runtime gates: route scopes on `http.route` (`{ param, type }` and
    `"in-handler"`), `check`, `require`, and `filter` on the handler context, the evaluator's
    holdings, `permissions.scopes` in module UI, and the template's worked example. The CI-harness
    check is a runtime guard: an `"in-handler"` route that answers success without asking is a
    `500`. The harness check itself is deferred to ADR 0047's implementation.
    [ADR 0094](../architecture/decisions/0094-module-runtime-authorization.md), accepted; merged
    (PR #252).
  - **18b.** The module scope directory (labels and `contains`), scoped grants over HTTP, scoped
    delegation, and labels in 17b's explanations. The two management permissions accept the
    scope types the running modules declare, once reviewed, and no permission counts at a type no
    installed module owns; a scoped delegate lists and changes only what they cover; the template's boards sit within boards (module migration `0003_boards`). No Core
    migration. Inspectors' explanations at a scope wait for a later decision.
    [ADR 0095](../architecture/decisions/0095-scope-directory-and-scoped-delegation.md), accepted;
    merged (PR #254, `3044fe1`). Separate follow-ups: #255 (the docs mirror's fetch failures) and
    #256 (batched containment for larger listings).
  - **18c.** Relationship grants inside the module's Database ABI transaction:
    `services.relationshipGrants`, bound to the module, writes a grant and its record in a savepoint
    of Core's on the module's own connection, so they commit with the module's relationship; expected
    refusals and lock waits are results, anything else a sanitized error. `relationshipGrantable` is
    part of the reviewed declaration: a new permission's flag is held until accepted, and a grant
    counts only while its permission's approved declaration allows it. Core migration `0023` (the
    flag, the module actor, two capture functions); `grant.relationship.create` and `.revoke`; the
    template's board members (module migration `0004_board_members`). Core judges the module
    transaction's actual isolation and access mode, and a registration never approves the flag
    (review of #259). The earlier-release suites 0023 retires from the current tree run, as they
    were, through `pnpm test:historical-compatibility` (historical verification only).
    [ADR 0096](../architecture/decisions/0096-relationship-grants-in-the-module-transaction.md),
    accepted; merged (PR #259, `bcef819`). **Prerequisite:** #253 (the grant store refusing a scope
    longer than its record holds), resolved by PR #257, merged as `0d8fd13`.
- **Areas:** `core/src/modules/runtime.ts`, `apps/api/src/module-http-routes.ts`,
  `packages/module-sdk`, `templates/module`; for 18b also `core/src/authorization/delegation.ts`,
  `apps/api/src/scope-directory-access.ts`, and the grant, role, and access routes; for 18c
  `core/src/modules/database-abi.ts`, `core/src/authorization/relationship-grant*.ts`, the permission
  records, and `packages/contracts`.
- **Needs:** task 16.
- **Compatibility:** manifest 8 and 9 routes keep their unscoped behaviour.
- **Ships separately:** yes. The SDK part ships in a package-train release.

#### 19. Settings → Accounts, and Roles & Access

> **Design merged** as `8e72493` (PR #262):
> [the design](../architecture/decisions/0097-settings-accounts-and-access-design.md) and
> [ADR 0097](../architecture/decisions/0097-settings-accounts-and-access.md), **accepted** on the
> reviewed design at `e3e014d`, with the maintainer's clarifications:
> - approved and accepted scope types;
> - staged availability;
> - no unintended global access;
> - option-safe host commands.
>
> **The design merge does not complete task 19.** Each implementation subtask is independently
> reviewed and manually merged before it is marked complete.
>
> | Subtask | Status |
> | --- | --- |
> | Task 19 design | **Complete**: PR #262, merged as `8e72493` |
> | 19a | **Complete**: PR #264, reviewed at `c231999`, merged as `f1d937f` |
> | 19b | **Complete**: PR #265, reviewed at `1537a82`, merged as `5ea0025` (with ADR 0098, accepted) |
> | 19c | **Complete**: PR #268, reviewed at `acef7f1`, merged as `71add77` |
> | 19d | **Complete**: PR #293, reviewed at `21930f5`, merged as `3c9e405` |
>
> **Task 19 is complete** (2026-11-29): 19a–19d are each independently reviewed and merged, and #273,
> #274, and #267 are complete.
>
> **Accepted 19a cursor limitations** (review of #264). A directory cursor names the page's last
> Account by identifier, and the next page reads that Account's sort key again:
> - **Deleted Account:** a cursor whose Account no longer exists is refused as
>   `ACCOUNT_DIRECTORY_CURSOR_INVALID` (`400 INVALID_REQUEST`). It never ends a listing silently.
> - **Renamed Account:** one renamed between pages continues from its new place, as keyset paging
>   does for any row that changes while it is paged.
> - **19c must handle an invalidated cursor gracefully.** The Accounts page explains that the list
>   changed and offers to start again from the first page. It keeps the search and status filter
>   the viewer has in memory, and never retries by itself.
>
> **Before task 19 is complete: #273, #274, and #267,** in this order (the maintainer, in the
> review of #275):
>
> 1. **#275, the design (done: merged as `5ff5c1a`):** the #267 investigation, and ADR 0099
>    (Accepted): Account identifiers in the security audit follow the Account identifier contract,
>    exactly.
> 2. **#273, Account identifier integrity, the highest priority.**
>    - **The rule:** Account identifiers are opaque and are never silently transformed. At every
>      identity and authorization boundary, an identifier names exactly the Account supplied, or
>      is rejected.
>    - **The defect:** the contract trims instead of refusing, so a read or a mutation can reach a
>      different Account.
>    - **Also #273's:** the safe management of existing identifiers outside the current contract,
>      and the `"."` and `".."` routing limitation.
>    - **Design: ADR 0100 (Accepted; approved at `59d1b40`, merged as `3cb1294`).** One exact,
>      non-transforming identifier contract; a stricter rule for new identifiers; one canonical URL
>      form; existing Accounts kept exactly addressable. Implemented in five independently reviewed
>      steps, in this order:
>      - **273a, strict identifier handling** (the security release, temporary): sessions are exact or
>        anonymous; no boundary uses a transformed value, stored grant rows included; the Account
>        status lookup never answers `absent` for an existing Account; every direct platform-owner
>        check requires an active Account; two read-only Doctor checks, a count of the Accounts it
>        refuses and the database's UTF-8 encoding. No contract change. **Complete:** PR #278, reviewed
>        at `c1ffa32` and merged as `32585cc` (2026-11-27). Its review added strict JSON body decoding,
>        no identifier scan on a database that isn't UTF-8, and ADR 0100 decision 7 applied literally to
>        host arguments (U+FFFD refused, whatever the launcher). Verified at `c1ffa32` with uncached
>        `pnpm verify`, the PostgreSQL integration suite, 33 of 33 mutants killed, and all 11 CI checks;
>        historical compatibility passed at `055374e`, and no later commit touched what it runs. Its
>        temporary limits ended with 273b, except those of #267;
>      - **273b,** the exact contract, the final behaviour: a value the old contract trimmed is accepted
>        unchanged. Published with compatibility notes, the upgrade procedure for installations holding
>        affected identifiers (incompatible or unverified modules turned off through the existing
>        lifecycle before the upgrade, and back on once compatible), and the module verification plan.
>        **Complete:** PR #281, reviewed at `8730c52` and merged as `65971e0` (2026-11-27):
>        `isEkklesiaUserId` and the non-transforming schema in `@ekklesia/contracts`, every Core
>        boundary on it, the creation rule for new identifiers, Doctor's three kinds of identifier, the
>        module guide's [Account identifiers in a module](../module-development/account-identifiers.md),
>        and [prepared release notes](prepared-release-notes.md). Verified at `8730c52` with uncached
>        `pnpm verify`, the PostgreSQL integration suite, the two-fixture-module lab, 38 of 38 mutants
>        killed, and all 11 CI checks; package-release passed on a head that differed only by tests.
>        Left to #267: audited operations on an Account whose identifier held a character outside the
>        audit writer's `[A-Za-z0-9._:@/-]` (not only non-ASCII ones) failed closed, and its parked
>        streams waited.
>        **Decided on its review:** the release that carries the unified contract begins the **0.3
>        minor line**, through its own reviewed release-preparation pull request (ADR 0082), and no
>        version changes before it; #273, #274, and #267 are all complete before that release;
>        Doctor's old-contract warning persists after the upgrade (the design's §9 is corrected); #280
>        belongs to 273c, and #279 stays separate;
>      - **273c,** the URL form: plain identifiers keep their URLs, read as raw text; every other
>        identifier travels in a separate encoded namespace, in the API, its listings, and the shell;
>        older links never reinterpreted automatically; explicit host-command options. Proved through
>        the browser, the reference proxy, and the API's server before it merges.
>        **Complete:** PR #282, reviewed at `0e038dc` and merged as `9d155ea` (2026-11-28): one codec,
>        published by `@ekklesia/contracts`, `@ekklesia/module-sdk`, and `@ekklesia/module-ui-sdk`;
>        `/api/v1/encoded-accounts/<encoded>` beside each Account route, and `encodedUserId` on both
>        listings, read from the raw request target; the shell's `~/<encoded>` paths, its older-link
>        page, and #280's response decoders (#280 closed); `--account-encoded`, the encoded bootstrap
>        pair, and `--stream-account-encoded`. ADR 0099 decision 7's presentation is applied where
>        273c newly shows such identifiers; the rest stays #267's. Verified with uncached
>        `pnpm verify`, the full PostgreSQL integration suite, package-release with a standalone
>        module using the helpers, 35 of 35 mutants killed, the real-stack lab (the built Dashboard,
>        headless Chromium, the reference Caddy configuration, and the Node server), and all 11 CI
>        checks at `0e038dc` (run 779).
>        **Accepted on its review:** the public helper names (`ekklesiaUserIdReference`,
>        `encodeEkklesiaUserId`, `decodeEkklesiaUserId`, `isPlainEkklesiaUserId`, and
>        `@ekklesia/module-ui-sdk`'s `isEkklesiaUserId`); the host options; the fixed
>        `ACCOUNT_REFERENCE_NOT_PLAIN` refusal; the bootstrap command's stricter argument parsing; and
>        one codec held byte for byte by two packages, whose parity test stays permanently;
>      - **273d,** Doctor's diagnosis: counts only, and never changing an Account.
>        **Complete:** PR #283, reviewed at `a2f12eb` and merged as `586380d` (2026-11-28):
>        `accounts.identifiers` counts, from one read-only snapshot, identifiers outside the creation
>        rule, confusable groups (linked by `trim()`, NFC, or `toLowerCase()` alone; one count per
>        connected component), and valid identifiers this database's capture checks refuse, by its own
>        whitespace class, while a capture function is still migration 0013's or 0019's released one,
>        so the finding retires when 273e replaces them. The older-module and outside-contract findings
>        and the encoding check are unchanged. Verified with uncached `pnpm verify` (at `cb2c413`), the
>        full PostgreSQL integration suite (58 files, 1,118 tests), 16 of 16 mutants killed, and all 11
>        CI checks (run 782, after migration-smoke's 15-minute timeout was rerun, #284; run 781 also
>        passed after the #133 flake was rerun).
>        **Accepted on its review:** grouping by connected components; the 100,000-Account bound;
>        warnings for findings that are incomplete or couldn't be established; capture counts of valid
>        identifiers only; detection by digest; no separate count of encoded identifiers; the Account
>        count on every complete result. Its wording corrections are applied in 273e;
>      - **273e,** one new migration: the creation rule (creation only, independent of locale), and
>        the capture checks of migrations 0013 and 0019 reconciled with the exact contract (both
>        approved). The limitation is reproduced first; valid legacy identifiers are kept apart from
>        genuinely invalid pre-0013 ones, which stay a fault. A non-UTF-8 database is refused, and a
>        database's encoding is never converted automatically.
>        **Complete:** PR #286, reviewed at `020c49b` and merged as `88ec4ae` (2026-11-28): migration
>        `core:0024_account_identifier_alignment` refuses a non-UTF8 database first; adds the
>        `BEFORE INSERT` creation rule (`ekklesia_core_user_identifier_creation_rule`, `ENABLE ALWAYS`,
>        an explicit character list in the "C" collation, no `EXECUTE` for any role); and replaces both
>        capture functions with only their identifier condition changed, recording all three digests.
>        `EXPECTED_EVENT_LOG_FUNCTIONS` moves; 273d's frozen digests stay, so Doctor still counts the
>        restriction before 0024 is applied, and the finding retires after. 273d's approved wording
>        corrections are applied. Reproduced first, on real clusters restored across locales; verified
>        on the three measured locale configurations, through the supported full backup and restore,
>        with the release before it (`586380d`), and on a real SQL_ASCII database. Verified with
>        uncached `pnpm verify`, the full PostgreSQL integration suite (61 files, 1,153 tests),
>        `pnpm test:historical-compatibility` (5 of 5), 25 of 25 mutants killed at `020c49b`, and all
>        11 CI checks (run 784, after migration-smoke's 15-minute timeout was rerun, #284).
>        **Approved as proposed in #286, without comment:** 0013's in-body comment kept byte for byte;
>        the non-UTF-8 refusal shown to the operator as the sanitized migration name, with Doctor's
>        `postgresql.encoding` and the server log giving the reason; the creation rule in the event
>        log's expected lists; a missing capture function read as not applicable; the capture line's
>        wording naming migration 0024; the fixture that lifts the creation rule for one owner
>        transaction (`core/tests/support/legacy-accounts.ts`); 273d's capture tests on a database at
>        0023; `account-directory`'s two padded-identifier cases dropped; #285 kept separate.
>        **#273 is complete** and closed: 273a to 273e merged.
> 3. **#274, audit export verification:** LF-bounded streaming readers, and U+2028 and U+2029
>    escaped on export, so that every valid export verifies.
>    **Complete:** PR #288, reviewed at `bafa8ca` and merged as `9616dfa` (2026-11-28): one shared,
>    bounded, streaming reader (`core/src/audit/export-lines.ts`) for `audit:verify-export` and for an
>    export supplied to `audit:verify --anchors`. LF alone ends a line; a CRLF's CR is dropped, any
>    other CR refused; the 1 MiB line bound is unchanged and enforced while streaming; each line is
>    decoded as strict UTF-8. `serializeSecurityAuditExportLine` writes U+2028 and U+2029 as their JSON
>    escapes; nothing else in the export, the canonical record, or the chain changes, and the format
>    stays version 1. A real export written before the change (`586380d`'s, holding both raw, its first
>    link included) is kept as a fixture and verifies byte for byte. Verified at `bafa8ca` with
>    uncached `pnpm verify`, the full PostgreSQL integration suite (60 files, 1,152 tests), 16 of 16
>    mutants killed, and all 11 CI checks (run 786, after migration-smoke's 15-minute timeout was
>    rerun, #284).
>    **Approved as proposed in #288, without comment:** a CR that isn't part of CRLF, or the file's
>    last byte, refuses the line; U+2028 or U+2029 between two JSON objects on one line is refused;
>    strict UTF-8, so a malformed sequence refuses the whole file (a hashed record's is now reported as
>    malformed, not altered); the format sniff stays lenient. #287 stays separate. **#274 is complete**
>    and closed.
> 4. **#267, the Account-specific audit validation** of ADR 0099, reconciled by ADR 0100 decision 6.
>    **Complete:** PR #290, reviewed at `b4f33bf` and merged as `c3ded5d` (2026-11-28):
>    - **The writer** (`core/src/audit/writer.ts`) validates by field domain. `actor.id` of an
>      `account` actor, `subjectAccountId`, and `target.id` when the action's registered target kind
>      is `account` follow the published contract's `isEkklesiaUserId`, exactly as given, whether or
>      not the Account exists. Every other identifier field keeps the shared rule
>      `^[A-Za-z0-9._:@/-]{1,200}$` byte for byte.
>    - **The boundary recorder** (`core/src/audit/boundary.ts`) tells a refused record from an outage:
>      it is logged as refused, naming only its action, never counted as lost, and never starts or
>      ends an outage.
>    - **No migration,** no contract or schema change, no new privilege or action version, and no
>      historical record touched. Doctor's #267 limitation is removed; its other identifier findings
>      stay.
>    - **Verified** at `b4f33bf`:
>      - the defect reproduced first on `main` through the reference proxy, then fixed;
>      - uncached `pnpm verify`;
>      - the full PostgreSQL integration suite (61 files, 1,170 tests), and `earlier-release-0024`
>        against `586380d`;
>      - 31 of 31 mutants killed;
>      - the Dashboard's identifier display, exact copy, and management, in a real browser on desktop
>        and phone;
>      - a sealed history verified by both builds;
>      - all 11 CI checks (run 788, after migration-smoke's 15-minute timeout was rerun, #284).
>    - **Approved as proposed in #290, without comment:**
>      - refused boundary records have no durable count (no schema field), and each is logged;
>      - the Account fields narrow from 200 characters to 128 code points;
>      - a refusal record may carry a caller-named, contract-valid Account identifier;
>      - a literal U+FFFD is shown as itself.
>    - #289 and #291 are kept separate. **#267 is complete** and closed.
> 5. **Task 19d.** **Complete:** PR #293, reviewed at `21930f5` and merged as `3c9e405`
>    (2026-11-29).
>    - **The maintainer's independent review accepted:**
>      - the presentation revision: concise defaults with detail on demand, differences before full
>        declaration comparisons, important warnings visible, host commands behind disclosures, one
>        confirmation question, and no redundant link on the Settings landing card;
>      - Doctor printing both the first available host action and the review link;
>      - Doctor counting malformed identifier records without printing their values, and the
>        Dashboard refusing malformed review responses;
>      - an unavailable count never presented as zero;
>      - the unpaginated review list, for now.
>    - **Corrected in the same review:**
>      - one legend explains each kind instead of every card;
>      - Start fresh is worded as ADR 0093 §4 has it;
>      - switched off and returned are worded accurately whichever event caused them, in the
>        Dashboard and Doctor;
>      - module ids are validated in the review parser;
>      - present and pending access are told apart;
>      - a stale or refused decision stops showing its item at once.
>    - **Kept separate:** #284 (migration-smoke's timeout), #292, and #294.
>
> **Audit reading (task 44) and the Security activity UI (task 45) inherit ADR 0099 decision 7** from
> their first version: wherever they show an Account identifier, non-printing and
> bidirectional-control characters are rendered visibly, the display is never used as the
> identifier, and a copy copies the exact identifier and says so (the shell's
> `surfaces/shell/src/visible-identifier.ts` and `AccountIdField` already do this for Account details
> and Roles & Access).
>
> Each is its own independently reviewed pull request, kept separate from 19c.

- **Objective:** ADR 0076 slice 6, against DESIGN.md §9–§10. A design pull request (#262), then four
  implementation pull requests (D12). **Each is independently reviewed and merged by the
  maintainer before it is marked complete:**
  - **19a. Core read routes and their contracts.** All read-only, and none writes an Account, its
    status, or authorization:
    - **routes:** the owner's Account directory and detail read, with `account.directory.read` and
      their limit; the exact-email lookup, with `account.lookup` and its limit; display names; the
      permission catalog (each approved declaration, and the scope types Core accepts now); and
      scope choices per management permission, never substituting Everywhere;
    - **response changes:** scope labels in the assignment and grant listings, the Settings response
      by reach, and the permission named in route-level denials;
    - **also:** `accounts` and `access` reserved.
  - **19b. Your access, and Roles & Access:** the pages, dialogs, refusals, and coverage panel.
    Enables only Your access, Roles & Access, an Account's access pages, Roles, a role, and a new
    role. The Accounts directory, permission review, the System card, and Doctor stay absent (19c,
    19d). The pages consume the Settings response's flags and change nothing in the backend
    contract, except the one change the maintainer authorized in the review of #265: the API's CORS
    answer exposes `Retry-After` and `X-Request-Id` to a trusted Dashboard origin
    ([ADR 0098](../architecture/decisions/0098-cors-exposes-retry-after-and-request-id.md)). The
    visual pass's fixes to `@ekklesia/ui` (Field's column, Tabs' keyboard focus and forced colours)
    are presentation only. Describing named denials on Settings → Displays and Navigation is deferred
    to #266.
  - **19c. Accounts:** the directory and an Account's details, with the explanations and host
    commands for deactivation and reactivation. No status control.
    - **Enables** Settings → Accounts (`/settings/accounts`) and an Account's details
      (`/settings/accounts/<accountId>`), the landing card, the navigation item after Branding, "Or
      browse every Account" in Roles & Access, and "Open in Roles & Access" on an Account's details.
      Each appears when the Settings response lists `accounts` (and, for the access link, when it
      opens an Account's access): the shell checks for no owner, so task 21 can change the gate
      alone.
    - **Search** is explicit and lives only in the page's memory; the status filter is the only
      query parameter (`?status=active|deactivated`). Pages follow the server's opaque cursor, 50
      at a time. A cursor the server refuses on Show more (`400 INVALID_REQUEST`, the only `400` an
      accepted search can then get) is explained as a changed directory, with Start again.
    - **Rate limits:** Accounts and Find an Account share one wait (`retry-wait.tsx`), on a
      monotonic clock, from `Retry-After` only.
    - **Host commands** are copy-only, from fixed templates and an id matching
      `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`; a test holds them to `package.json`, the operator
      guide, and the command's parser.
    - **Backend unchanged:** no route, permission, migration, privilege, or contract changes.
  - **19d. The permission review, the System card, and Doctor's `permissions.review`.** Complete
    (PR #293, merged as `3c9e405`).
    - **Enables:**
      - Permission review (`/settings/access/review`) and one item
        (`/settings/access/review/<permission-id>`), with its navigation item beneath Roles & Access;
      - the review count on the Settings landing card and Roles & Access, and the System card;
      - "Open the review" from a suspended-permission refusal, Your access, an inspection, and the
        catalog's waiting entries.

      Each appears only when the Settings response gives `access.review`. Nothing is asked for
      anyone else.
    - **Keep switched off** is a plain confirmation that sends one empty `POST`. It is never sent
      again by itself, and the item stays listed.
    - **Host commands** for the item's `hostActions` only are copy-only. They come from fixed
      templates and the contract's permission-id grammar, with the dry run first; a test holds them
      to `package.json`, the operator guide, and the command's parser.
    - **Doctor's `permissions.review`:**
      - it passes with information, and is a sanitized skip when the records can't be read;
      - readiness is unchanged;
      - links are absolute only on an explicit Dashboard origin the API accepts;
      - a live test proves it agrees with the route.
    - **Backend unchanged:** no route, permission, migration, privilege, or contract changes. The
      shell's permission-id check moves to `namespaced-identifier.ts`, held equal to the contract by
      an `apps/api` test. The deploy smoke checks that Doctor reads the review.
  - **Staged availability:** every subtask leaves `main` usable and releasable.
    - **19a** adds no page or link. Its shell change is only the Settings parser accepting the new
      fields.
    - **19b–19d** each enable only their own destinations and links, when the server authorizes them
      and their pages have shipped (design §2.5).
    - **An authorized but unshipped destination** is absent, never a permission denial.
- **The maintainer's decisions** (ADR 0097):
  - **Directory:** an owner-only *administrative Account directory*, not a membership directory,
    behind one gate task 21 can swap. Its reads are recorded and limited.
  - **Lookup:** an exact sign-in-email lookup for managers and inspectors. It is explicit and
    minimal, recorded (actor and `found` only) before it is answered, and limited per acting
    Account. It finds deactivated Accounts, and marks them.
  - **Names** only through `core.accounts.display-names.read`.
  - **Account status:** deactivation and reactivation stay host commands, with ADR 0088 §3 in full.
    In-product status is deferred to a separately privileged boundary, evaluated with task 21.
  - **Deferred:**
    - listings by role or scope;
    - role templates;
    - one-scope labels for deep links;
    - scope discovery for unscoped managers (#263).
- **Also, carried from task 17c (ADR 0093, *Consequences*):** ADR 0076 §11's "shown in diagnostics".
  Doctor reports permission records that wait for review as **informational** diagnostics, never a
  warning or a failure:
  - it tells `dormant`, `returned` (pending review), and `expansion` items apart;
  - a module removed on purpose is not a failure, and its dormant permissions do not make the
    installation unhealthy;
  - Settings gives actionable navigation to each review item: task 19's Settings pages include the
    review, and each diagnostic links to it, on the configured Dashboard origin or by relative path.
  - Not built before task 19: Doctor is unchanged until then.
- **Also, carried from task 18b (ADR 0095):**
  - **Admission by reach:** Roles & Access admits a scoped holder of `roles.assign` or
    `grants.manage` by their reach, not by an unscoped check, through the Settings response.
  - **Actionable coverage failures:** a listing's `503 SCOPE_COVERAGE_UNAVAILABLE` can be
    persistent. Settings explains it and what would change it, never retrying indefinitely.
  - **Deferred:** inspectors' explanations at a scope stay deferred until their own decision.
- **Areas:** `core/src/account/` (the Account read service), `apps/api/src/` (the routes and
  counters), `surfaces/shell/src/browser/` (new pages), `settings-catalog.ts`, `packages/ui`
  (`CopyField`), and `core/src/diagnostics/doctor.ts` (the review items).
- **Needs:** tasks 15 and 17.
- **Database:** none. No migration, and no new permission.
- **Tests:** the design's §13. Among them:
  - phone, tablet, and desktop; light and dark; no browser dialogs;
  - effective access shown in plain language;
  - **Account status:** the Account page explains deactivation and reactivation (reactivation
    restores only still-valid access) and gives the exact host commands, with no control that
    performs them. The maintainer kept ADR 0088 §3 in full (ADR 0097 §5);
  - **the counters:** concurrent admission, bounded storage and cleanup, and the audit-write bounds.
- **Ships separately:** yes. 19a's routes are inert until 19b–19d use them.

### M4 · Administrative authority without a permanent owner

#### 20. Classification in permission records

> **Pending.**

- **Objective:** ADR 0078 step 2: level in permission records, raising and lowering, adopting a
  classification on upgrade.
- **Areas:** `core/src/authorization/`, the review routes of task 17c.
- **Database:** additive columns on permission records for the level and a pending lowering.
- **Needs:** tasks 14 and 17.
- **Tests:** ADR 0078 step 2's list; Signage's classification on adopting task 6's release is accepted
  by an administrator.
- **Ships separately:** yes.

#### 21. Administrative permissions and templates

- **Objective:** ADR 0077 step 1: Settings and module-access permissions; the Administrator and
  Operations administrator templates. Behaviour unchanged; the bypass still satisfies everything.
- **Areas:** `core/src/authorization/permissions.ts`, `core/drizzle/`.
- **Database:** installs the Administrator and Operations administrator templates as roles, assigned
  to nobody, idempotently, as ADR 0077 §9's step 1 would. Recovery (task 25) needs the role to exist.
- **Needs:** task 14.
- **Ships separately:** yes.

#### 21a. Governance & Recovery: design and ADR

- **Done:** [ADR 0162](../architecture/decisions/0162-governance-protects-the-church.md), with
  [its design companion](../architecture/decisions/0162-governance-protects-the-church-design.md), approved by the
  maintainer on 2026-12-30. It also decides the right to give a permission, which tasks 23 and 24 build, what a
  sign-in changed by somebody else opens, which comes with 26d, and how much can be deleted without keyholders,
  which comes with 48a. What follows is what was asked of it.
- **Objective:** turn [D7](#d7-governance-and-recovery)'s product decision into an accepted design and
  ADR before any governance code, and before recovery (task 25) is built:
  - the threat model, and the **protected-operation matrix**;
  - protected Accounts, independent of roles and permissions;
  - the 2-of-N keyholder model, and how independent human authority is established at enrollment;
  - governance credentials (device passkeys and FIDO2/WebAuthn security keys, mixed, and
    manufacturer-independent) and the approval protocol;
  - the isolated privileged execution boundary;
  - keyholder-assisted recovery, and how it relates to ADR 0077's host recovery;
  - in-product Account lifecycle through that boundary;
  - the bootstrap ceremony and Stage 2.5's establishment;
  - the honest limits against an operator who controls the host or the database.
- **The design must address,** in the maintainer's words, at least:
  - compromised administrator Accounts, and compromised API or module code;
  - direct invocation of privileged operations, and forged or replayed approvals;
  - concurrent and conflicting governance changes, and indirect privilege escalation;
  - mass deactivation, including through sequential individual requests;
  - attempts to remove the final usable administrator, or enough keyholders to defeat recovery;
  - audit integrity and transactional execution, and behaviour on failure, rollback, and recovery;
  - credential enrollment, replacement, revocation, loss recovery, and keyholder transitions.
- **It has to keep** what [ADR 0160 §4](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md#4-recovery-never-stands-in-for-keyholders)
  says about recovery, and says who agrees when somebody asks for their own access to people's
  information, ordinary information included (ADR 0154 §5).
- **It names these recovery tests,** which 25 and 26c build. After a restore, none of these people counts as a
  keyholder, and one who counts together with one who doesn't is never two:
  - somebody who was a keyholder at the last anchor, or where the copies part, and was removed, replaced or
    suspended later, in every copy or in only one of two that contradict each other;
  - somebody whose removal may be among entries that were lost with the server;
  - somebody whom only a disputed part names as a keyholder.

  With fewer than two, no permanent administration and no access to protected content comes back. Temporary
  administration can't start the naming of keyholders alone, choose who takes part, or bring in anyone who
  then approves its permanence.
- **Resolves:** the open questions and conflicts in D7, with the amendments it lists. It names which
  accepted ADRs it amends or supersedes in part. Accepted ADRs are never edited to fit.
- **Areas:** documentation only: an ADR with its design companion, as ADR 0097 has.
- **Needs:** nothing in code. It may start any time, and must be accepted before tasks 23, 24, 25, 26,
  26a, 26b, 26c, and 27a are built. Task 21's permissions are its starting point.
- **Ships separately:** yes, as a documentation pull request reviewed alone. Several ADRs are
  allowed, if the design separates them cleanly.

#### 22. Settings gated by permission

- **Objective:** ADR 0077 step 2: `dashboard-settings-routes.ts` uses permissions; no `platform-owner`
  literal remains.
- **Areas:** `apps/api/src/dashboard-settings-routes.ts`, `surfaces/shell/src/browser/settings-catalog.ts`.
- **Needs:** task 21.
- **Compatibility:** owners still see every section through the bypass.
- **Ships separately:** yes.

#### 23. Module-access authority

- **Objective:** ADR 0077 step 3, with module activation offering it (not preselected).
- **Areas:** `core/src/authorization/`, `apps/api/src/module-lifecycle-routes.ts`, the shell's
  Discover activation.
- **Added 2026-12-30 (ADR 0162 §3a):** an administrator can give somebody else the right to give certain
  permissions, in one ministry or everywhere. It is a row of its own, never read off what somebody holds, and
  can't be passed on.
- **Database:** an additive source kind for module-access delegation, and the rights to give.
- **Needs:** tasks 20 and 21, and **21a accepted**.
- **Tests:** ADR 0077 step 3's list.
- **Ships separately:** yes.

#### 24. Protected granting rules

- **Objective:** ADR 0078 step 3: protected permissions excluded from delegation, the carry-over, and
  devices; purpose for `safeguarding`.
- **Added 2026-12-28:** giving oneself access to people's information, ordinary information included,
  follows the table in ADR 0154 §5. Core keeps its own mark that a module has held such information, which
  the module can't clear.
- **Added 2026-12-30 (ADR 0162 §3a):** having a permission no longer includes giving it or agreeing that somebody
  gets it. The comparison before and after a change looks at both, what somebody can open about people and what
  they can give. Whoever got their right to give from the one who asks can't agree to it.
- **Areas:** `core/src/authorization/` granting checks, `core/src/devices/store.ts`.
- **Needs:** tasks 20 and 23, and **21a accepted**.
- **Tests:** ADR 0078 step 3's unauthorized-escalation list, and carry-over fixtures excluding protected
  and unclassified permissions.
- **Ships separately:** yes.

#### 24a. Password security policy

> **Scheduled in Stage 2.5a** (#303): moved forward from M4. Its prerequisites, tasks 8 and 9, are
> complete. Everything below is unchanged: its ADR comes first; one shared server-side policy; the
> bundled blocklist; existing passwords keep working; and it merges before task 25. It is the
> installer's password policy from 2.5a's first version, so no temporary policy is ever needed.
>
> **Task 24a is complete** (2026-11-30). Its ADR came first, and each implementation pull request was
> independently reviewed and merged, with post-merge CI on `main` passing:
>
> | Part | Status |
> | --- | --- |
> | ADR 0101 | **Accepted**: PR #307, reviewed at `e983b7d`, merged as `c038769` (run 847) |
> | 1. The policy and its paths | **Complete**: PR #308, reviewed at `a231589`, merged as `6be6897` (run 851) |
> | 2. The bundled list and its update tooling | **Complete**: PR #312, reviewed at `5567c2e`, merged as `a090ab4` (run 855) |
> | 3. The optional breach check | **Complete**: PR #316, reviewed at `ed52db1`, merged as `b13b903` (run 858) |
>
> #271 is closed. **One requirement passes to the Stage 2.5a installer:** it asks the operator
> whether to turn on the optional breach check (`EKKLESIA_PASSWORD_BREACH_CHECK`, ADR 0101 §6,
> decision D), off unless the operator chooses it, and every password it sets follows the policy.
> Pull request 3 provides the setting; the question is the installer's.

- **Objective:** [D8](#d8-password-security-policy)'s product decision. **One authoritative
  server-side policy** for every password that is set or changed:
  - **a minimum length** for newly set password-only credentials, ADR 0079's 15 characters subject
    to the policy design, and a bounded maximum;
  - **no composition rules, no routine rotation,** and support for password managers, generated
    passwords, autofill, and paste;
  - **a bundled, versioned, integrity-checked blocklist of common passwords,** used fully offline,
    with a reproducible update process;
  - **rejection of installation-specific predictable passwords,** derived from the church's name,
    its domain, and the Account's name and sign-in email, by bounded rules that do not reject strong
    passphrases;
  - **an optional, privacy-preserving compromised-password check:** Have I Been Pwned's range API
    with k-anonymity, or a locally hosted equivalent, under an explicit timeout, failure, caching,
    and availability policy;
  - **short rejection messages** only when needed, such as "This password is commonly used. Choose
    another."
- **Design first:** a focused ADR covering the standards (verified against current NIST and OWASP
  guidance, not from memory), compatibility, the list's licensing and redistribution, offline
  operation, compromised-password checking, and the Better Auth enforcement boundary. It amends
  ADR 0079's *Passwords* (D8). The ADR may be written any time before the implementation.
- **Every password path.** 24a wires today's paths; every later one adopts the policy from its first
  implementation, and that task's tests prove it:
  - **today, in 24a:** password reset (`POST /api/auth/reset-password`, ADR 0038); public sign-up where
    configured (`POST /api/auth/sign-up/email`, development and test only); and
    `identity:create-initial-owner`, which uses its own Better Auth instance
    (`core/src/identity/bootstrap-identity.ts`, ADR 0035);
  - **later in M4, each built after 24a:** recovery's new-Account path (task 25), any governance flow
    that sets a password (26b, 26c), and `admin:enroll-initial` (task 27a);
  - **later:** enrollment's account creation (30), invitation acceptance (32), public registration
    (34), an authenticated password change where one is added, Stage 2.5a's installer (built with
    or right after 24a, #303), and Stage 2.5b's first-run setup.
  - If the ADR places the check in Better Auth's password-setting path, every route through Better
    Auth's server API inherits it. The CLI's separate instance must still be wired and tested.
  - **One shared policy:** later tasks call it; none reimplements or relaxes it.
- **Compatibility:** existing Accounts, including those with 8-character passwords, keep signing
  in. A new or updated blocklist never deactivates an Account, invalidates a password, ends a session,
  or forces a reset. The policy applies when a password is set or changed. Any remediation of
  compromised credentials gets its own decision.
- **Privacy:** no plaintext password, hash, fragment, or password-derived lookup token in a log, an
  audit record, telemetry, a URL, or an error report. A range query sends only what k-anonymity
  requires, never a password or a complete hash.
- **Areas:** `core/src/identity/`, `core/src/cli/`, `apps/api/src/`, the shell's password forms, and
  a bundled data file with its provenance.
- **Needs:** its ADR, and tasks 8 and 9 for audit outcomes; nothing else in M4. It must merge
  **before task 25**, and so before 26b, 26c, 27a, and 29–34. Placed before recovery by the
  maintainer (review of #269), so that recovery, initial administrator enrollment, and governance
  never add a password path under today's 8-character rule.
- **Tests:** D8's password acceptance criteria.
- **Ships separately:** yes: the ADR, then implementation pull requests (the policy and its paths;
  the bundled list and its update tooling; the optional compromised-password check).

#### The owner transition: how `main` stays deployable

The owner path (`ekklesia_core_platform_owner` and the evaluator's bypass) keeps working on every
commit of `main` until its replacement is built, tested, and **verified on the installation itself**.
The order is:

1. **Tasks 14–24** add roles, the Administrator template, permission-gated Settings, and the granting
   rules **beside** the bypass. Owners keep every permission through it.
2. **Task 25 (recovery)**, **task 26 (last-administrator safeguards)**, and **tasks 26a–26c
   (step-up and Governance & Recovery)** are built while the bypass still exists, so the governance
   safeguards are in place before the owner model is retired (D7). Until the owner path is retired,
   they use a **transitional definition** of an active administrator: an active, non-deactivated
   platform owner **or** an active Administrator assignment (ADR 0077 §2). A lockout is therefore
   recoverable from the host before any owner is converted.
3. **Task 27a (conversion, both paths live)** applies ADR 0077 §9's conversion and makes every active
   owner an Administrator, but the evaluator **still honours owner rows**. Both paths authorize. The
   conversion records a **cutover verification** (below).
4. **Task 27b (owner path retired)** removes the bypass. It refuses to start unless the conversion is
   applied **and** a passing verification is recorded for that installation.

**Cutover verification** is one read-only comparison, run by the conversion migration as its
postcondition and by the host command `admin:cutover-verify` at any time:

- For every active owner, it compares effective access **with** the bypass against effective access
  from roles and grants **alone**, permission by permission.
- It **passes** only when:
  - every active owner holds an unscoped, non-expiring Administrator assignment;
  - the only permissions any owner would lose are protected ones (ADR 0078);
  - an established installation has **at least one** active administrator under the new definition.
- **Any other loss fails it**, including unclassified module permissions such as Signage's before
  task 6's release. So does an established installation with no active administrator. The failure
  names each Account, each permission, and the fix: release or adopt the module's classifying
  version, grant the permission explicitly, or run recovery (task 25).
- A failing postcondition aborts the conversion and changes nothing. A failing re-run in 27a's
  release is reported by `pnpm doctor`, and 27b will not start until it passes.
- Its result, with a summary of each owner's differences, is written to the audit (task 8).

A **fresh installation** is never established, so it passes with no administrators. It stays
enrollable through `admin:enroll-initial`.

#### 25. Administrative recovery

- **Objective:** ADR 0077 step 5: the host command, the installation identifier, a recovery code
  (generated at enrollment, and by a host command for installations established before it), temporary
  authority, the fresh-session rule, the waiting period, cancellation, notifications, the banner, and
  the audit. Recovery assigns the Administrator role, so it works before and after the owner path is
  retired. **It must restore administration whatever the permission records' state** (ADR 0087 §8):
  a Core permission left `dormant` or `pending_review` must not leave the recovered Administrator
  unable to act.
- **Areas:** `core/src/cli/`, `core/src/authorization/`, `apps/api/src/` (no route; the banner's
  state only), the shell's banner.
- **Database:** additive recovery state.
- **Accommodates governance (21a):** the recovery state machine, its audit actions, and its
  waiting-period, cancellation, notification, and fresh-session rules are built so that task 26c can
  add keyholder-assisted recovery without weakening them. ADR 0077's host recovery stays available
  for exceptional cases, including lost governance credentials. It is never an ordinary way around
  governance. ADR 0162 §9 amends ADR 0077 §6: once keyholders are named, the host command needs the recovery
  kit's code too, gives 24 hours of running the system, and never becomes permanent by waiting.
- **Added 2026-12-28:** recovery gives no access to people's information, and an installation brought back
  from a backup is never treated as new (ADR 0154 §5). The keyholders' part follows ADR 0162 §9 and §10,
  within ADR 0160 §4.
- **Needs:** tasks 15, 16, 21, 24a, and **21a accepted**.
- **Encryption:** the recovery reason is a required **category**; a free-text note is accepted only
  once encryption is active ([D5](#d5-encryption-dependent-workflows-and-production-activation)).
  Recovery itself is **always available**.
- **Tests:** ADR 0077 step 5's list, including every refusal through the API and every CLI path, and
  "no HTTP route exists"; the transitional definition (an active owner counts; a deactivated owner
  does not); recovery on the 0.2.8 fixture with every owner revoked; a password set through recovery's
  new-Account path is checked by task 24a's policy.
- **Ships separately:** yes.

#### 26. Last-administrator safeguards

- **Objective:** ADR 0077 step 6, using the transitional definition until task 27b, and the rules
  task 21a sets for the final usable administrator, including any protected-operation treatment of
  removing it.
- **Areas:** every path that can remove an administrator or an owner: the authorization store,
  account status (task 15), the API, the CLI, and the shell's confirmations.
- **Needs:** tasks 21a and 25.
- **Tests:** ADR 0077 step 6's list, each path also exercised for the last active **owner**.
- **Ships separately:** yes.

#### 26a. Step-up authentication (formerly task 28)

- **Objective:** ADR 0078 §5's step-up, moved forward from M5 because governance approvals need it.
  The password is re-entered in the same request, the session must have been created within the last
  10 minutes, and a session from before an ADR 0077 recovery never qualifies. Add whatever
  fresh-user-verification primitive task 21a defines for governance approvals, such as a WebAuthn
  assertion with user verification. Governance credentials themselves are task 26b's.
- **In two parts (ADR 0160):** the first, with ADR 0165, asks for the sign-in again before critical
  changes, for the owner too. It needs neither 21a nor recovery (25), and comes with 0.2.16. The rest
  follows both, and adds to the first without replacing it. An answer to the first never counts for the
  step-up above (ADR 0165 §5).
- **Areas:** `core/src/identity/`, `apps/api/src/`.
- **Needs:** tasks 21a and 25.
- **Database:** none, or a session-creation timestamp if Better Auth's is unsuitable.
- **Tests:** task 28's former list (a stale session refused; a wrong password refused and
  rate-limited; a pre-recovery session refused), plus 21a's for user verification.
- **Ships separately:** yes. Tasks 32, 37, and 38 depend on it, as they depended on task 28.

#### 26b. Protected Accounts, keyholders, approvals, and secure administrative execution

- **Objective:** build [ADR 0162](../architecture/decisions/0162-governance-protects-the-church.md). Its design companion §9 splits the work:
  - **Protected Accounts:** enforced on every administration path, direct and indirect, including
    credential changes and role modifications;
  - **keyholders:** the registry, and governance credentials (device passkeys and dedicated security
    keys);
  - **approvals:** bound to the exact operation, time-limited, replay- and substitution-proof,
    invalidated when anything relevant changes, recorded in the audit, and verified again at
    execution;
  - **the isolated execution boundary:** the only path that changes Account status, governance
    records, recovery authority, or approval state. The shared runtime role gains no such
    authority.
- **Added 2026-12-28 (ADR 0154 §5):** Core compares what the person making a change could open before and
  after it. If they could open more, it counts as giving themselves access, and a keyholder can be the
  one who agrees.
- **Several pull requests,** split by 21a's ADR, never one large governance pull request. For
  example: storage and the execution boundary; credential enrollment and lifecycle; the approval
  protocol; enforcement in each administration path.
- **Areas:** `core/src/governance/` (proposed), `core/src/identity/`, `core/src/authorization/`,
  `core/src/cli/`, a new process or service as 21a decides, `apps/api/src/`, `deploy/`.
- **Needs:** tasks 8, 15, 17, 21a, 24a (for any password it sets), 26, and 26a.
- **Database:** additive governance tables, and the privileges and process 21a's execution boundary
  needs, following ADR 0084's pattern of one credential per process. Any new dependency, such as a
  WebAuthn library, is decided and reviewed in 21a.
- **Tests:** D7's governance acceptance criteria that apply to it.
- **Ships separately:** yes, each pull request.

#### 26c. Governance & Recovery: interface, transitions, keyholder recovery, and Account lifecycle

- **Objective:**
  - **Settings → Keyholders** (ADR 0162 §7), concise by default (DESIGN.md §2.9). A protected
    operation shows the action, its target, the approvals required and received, its expiry or
    state, and the approval action. Security detail is on demand.
  - **Notifications** to governance participants when a protected operation is requested,
    approved, refused, cancelled, expired, or completed.
  - **Leadership transitions:** retirement, resignation, dismissal, succession, voluntary
    relinquishment, and keyholder transitions.
  - **Keyholder-assisted administrative recovery,** reconciled with ADR 0077's contested recovery as
    21a decides.
  - **Ordinary authorized deactivation and reactivation** in Settings, through 26b's boundary. Task
    19c's host commands stay supported for maintenance and recovery.
- **Several pull requests,** split by 21a's ADR.
- **Needs:** tasks 19, 24a (for any password it sets), 26b, and mail for notifications.
- **Encryption:** free-text justifications follow D5. Before activation, operations take structured
  reasons only, as recovery does.
- **Tests:** D7's governance acceptance criteria that apply to it.
- **Ships separately:** yes, each pull request.

#### 26d. Two-step sign-in (ADR 0131, #309)

- **Objective:** build ADR 0131:
  - optional two-step sign-in per Account, in Your account → Security, with authenticator-app codes
    and passkeys, and ten hashed, single-use recovery codes; never an email or text-message code;
  - the 8-code-point minimum for a password set while the Account has two-step on, through ADR 0101's
    seam, and the rule that no password shorter than 15 ever stands without a second step;
  - single-use app codes, the sign-in path tripwire, the administrator's removal, the terminal reset's
    explicit option, the audit actions, and what rotation and compromise recovery do to second steps.
- **In three parts (ADR 0131 §13):**
  1. app codes, recovery codes, the minimum, the short-password rule and the terminal option, with 0.2.16. It
     needs only 24a and 26a's first part. The owner needs it while the Dashboard has a public address
     (ADR 0161);
  2. the administrator's removal, with 0.2.18;
  3. passkeys, with 0.2.19.
- **Areas:** `core/src/identity/`, `core/src/audit/`, `core/src/cli/`, `apps/api/src/`, the shell's
  Your account, `core/src/diagnostics/` (the clock check).
- **Needs:** tasks 21 (the permission that manages Accounts), 21a (the WebAuthn library and protected
  Accounts), 24a, and 26a (step-up). The administrator's removal also needs a recovery route (ADR 0131
  §8): mail, or the reset that works without a delivery provider, and is refused without one.
- **Database:** additive Core identity tables and columns for the second steps, by migration.
- **Added 2026-12-30 (ADR 0162 §3c):** when somebody else changes a person's sign-in, or a new password comes by mail
  without a second step, the person gets in, and access to people's information, the right to give, and a say in
  agreeing rest until the person proves themselves or somebody else confirms them. It comes with the second part: the
  administrator's removal isn't offered without it. The ways that exist before then, the terminal's reset and a new
  password by mail, get it in 0.2.18 too. Until then no installation has real people's information.
- **Tests:** ADR 0131 §14.
- **Ships separately:** yes, each pull request. Tasks 29–34 (enrollment) come after its first part and the
  administrator's removal, so they offer two-step from their first version. Passkeys add to it
  (ADR 0131 §13).

#### 27. The cutover, in two pull requests

**27a. Conversion, both paths live.**

- **Objective:** ADR 0077 step 4, except the removal of the bypass: the conversion migration, the
  establishment table, `admin:enroll-initial` with the owner commands as aliases, cutover verification,
  the doctor administration check, and the deploy smoke test, module CI harness, and deploy README
  switched to enrollment.
- **Areas:** `core/drizzle/`, `core/src/authorization/`, `core/src/cli/` (enrollment, aliases for
  `authorization:bootstrap-owner` and `identity:create-initial-owner`, `admin:cutover-verify`),
  `scripts/smoke-deploy.sh`, the module CI harness, the deploy README.
- **Needs:** tasks 1, 21–26, 21a, 24a, 26a–26c, and **task 6 released**.
- **Governance readiness:** the cutover verification also reports the installation's governance
  state, as task 21a defines it, and 27b's start condition includes it. Whether 27b requires
  established governance (at least two keyholders) or only working governance infrastructure is a
  [D7](#d7-governance-and-recovery) question. Single-operator administration stays supported either
  way.
- **Database:** the forward-only conversion of ADR 0077 §9, applied by the operator, with the
  verification as its postcondition. It fails closed without permission records or with a failing
  verification. Owner rows are left untouched.
- **Compatibility:** owners keep the bypass **and** gain Administrator. Sessions are unaffected.
- **Tests:** ADR 0077 step 4's migration fixtures and enrollment tests, run against task 1's 0.2.8
  fixture as well; the verification passes, and fails for each case listed above; with both paths live,
  every owner's access is unchanged; `admin:enroll-initial` enforces task 24a's password policy.
- **Rollback:** to the previous release, supported until the new code has made an administrator by
  enrollment or recovery, because the previous code ignores roles. After that, the recovery plan is to
  roll forward, or to restore the pre-conversion backup. The release notes say so.
- **Ships separately:** yes, as release **R2a**.

**27b. Owner path retired.**

- **Objective:** remove the bypass and the owner port; nothing reads the owner tables for
  authorization; lift task 5's cutover condition on protected levels; cross-reference notes on
  ADRs 0011, 0026, 0036, 0044, and 0047.
- **Areas:** `core/src/authorization/evaluator.ts`, `ports.ts`, `apps/api/src/app.ts`, `server.ts`.
- **Needs:** task 27a, released and run in CI's upgrade scenario.
- **Database:** none.
- **Compatibility:** startup refuses, with a sanitized message naming `admin:cutover-verify`, unless the
  conversion is applied and a passing verification is recorded. No installation can reach it without
  an administrator, or without the governance readiness 21a requires.
- **Tests:** a structural test that no code path reads the owner tables for authorization; startup
  refusal without a passing verification; former owners' effective access equals 27a's minus protected
  permissions; the deploy smoke test with the enrolled administrator.
- **Rollback:** to R2a, always supported, because R2a's code honours both paths.
- **Ships separately:** yes, as release **R2b**. Its notes name Signage's minimum version.

### M5 · Enrollment: invitations, then public registration

#### 28. Step-up authentication: moved to task 26a

Step-up is now [task 26a](#26a-step-up-authentication-formerly-task-28), because governance approvals
in M4 need it (D7). Its objective, needs, and tests are unchanged. The number stays, so that earlier
references to "task 28" still resolve.

#### 29. Enrollment credentials and the durable limiter

- **Objective:** ADR 0079 step 1.
- **Needs:** task 8.
- **Database:** additive credential and limiter tables.
- **Tests:** ADR 0079 step 1's list, including the limiter shared across two API processes.
- **Ships separately:** yes.

#### 30. Account creation through enrollment

- **Objective:** ADR 0079 step 2, **beginning with the seven atomicity proofs** of §1 for Better
  Auth's transactional behaviour, or the two-phase path with its reconciler if any proof fails.
- **Needs:** tasks 10, 24a, and 29.
- **Compatibility:** the public `/sign-up/email` stays refused in production. **Existing Accounts with
  8-character passwords still sign in**, and are not asked to reset.
- **Tests:** ADR 0079 step 2's list; the upgrade tripwire and 1.6.23 continuity fixture still pass.
- **Ships separately:** yes.

#### 31. Invitations: creation and lifecycle

- **Objective:** ADR 0079 step 4.
- **Needs:** tasks 17, 30, and 51.
- **Compatibility:** **protected items are refused** until task 39 provides custodians.
- **Personal data:** the invited address is `personal` data (ADR 0081 §1). It is stored only as a
  sealed envelope under `core:identity.invitation`, with a lookup token for matching, from this first
  version; ADR 0079 §7's retention is unchanged. **Production refuses invitations until encryption is
  active** (D5).
- **Tests:** ADR 0079 step 4's list; the address column holds only `ekx1.` envelopes; refused in
  production before activation, with a clear code; works in development and test.
- **Ships separately:** yes.

#### 32. Invitation acceptance

- **Objective:** ADR 0079 step 5.
- **Needs:** tasks 24a, 26a (step-up, formerly 28), and 31.
- **Tests:** ADR 0079 step 5's list, including concurrent acceptance and acceptance racing
  cancellation.
- **Ships separately:** yes.

#### 33. Invitations UI and acceptance pages

- **Objective:** Settings → Invitations, the invitation email, and the shell's acceptance pages.
- **Needs:** tasks 19 and 32.
- **Tests:** the shell's layout, theme, and no-dialog checks; mail templates use installation
  branding.
- **Ships separately:** yes.

#### 34. Public email-first registration

- **Objective:** ADR 0079 step 3, including the production prerequisites that let an operator enable
  it, and the shell's registration pages.
- **Needs:** tasks 24a, 29, 30, and 32 (invitations precede public registration).
- **Personal data:** pending-registration addresses are sealed as in task 31. Production refuses
  registration until encryption is active, in addition to ADR 0079's own prerequisites (D5).
- **Tests:** ADR 0079 step 3's list; the refusal in production before activation.
- **Accepted when:** a public account receives only baseline permissions.
- **Ships separately:** yes.

#### 35. Post-registration steps and module context

- **Objective:** ADR 0075 slice 5 and ADR 0079 step 6: the extension point People will use.
- **In two parts (ADR 0160):** first for an Account from an accepted invitation, with the module's context;
  then the same after public registration. Neither changes ADR 0075's or 0079's contract.
- **Needs:** tasks 11 and 32 for the first part, and 34 for the second.
- **Tests:** ADR 0079 step 6's list; the template module demonstrates a step.
- **Ships separately:** yes. It satisfies the exit criterion "a stable extension/linking contract
  exists for People".

#### 36. Enrollment doctor check and contracts

- **Objective:** ADR 0079 step 7.
- **Needs:** task 34.
- **Ships separately:** yes.

### M6 · Protected content and emergency access

Every task here follows ADR 0078's numbered step and its test list. Their mandatory justifications
are protected audit text, sealed under `core:audit.justification` (task 52). Production refuses these
procedures until encryption is active, and refuses protected module permissions too, so nothing
exists for them to apply to before then. Each task tests that refusal. See
[decision D5](#d5-encryption-dependent-workflows-and-production-activation).

| Task | ADR 0078 step | Needs | Areas | Database | Notes |
| --- | --- | --- | --- | --- | --- |
| **37** Access requests | 4 | 27b, 26a, 52 | `core/src/authorization/`, `apps/api/src/` | Additive request tables | Includes the races: approve against cancel, approve against deny, two approvers |
| **38** Emergency access and custodianship gaps | 5 | 25, 26a, 37 | As 37, plus `core/src/identity/` for step-up | Additive emergency and gap tables | Gap recording on every path, including task 15's deactivation |
| **39** Custodian appointment | 6 | 38 | As 37, plus `core/src/cli/` for the host-verified path | Additive | Lifts task 31's refusal of protected invitation items |
| **40** Authorization epochs and protected delivery | 7 | 27b, 38 | `core/src/storage/`, `apps/api/src/module-http-routes.ts`, `module-realtime-routes.ts` | Additive epoch state | Controlled delivery, redemption tokens, `sensitive` URL minting; Signage's URLs and channels unchanged |
| **41** Protected-use audit and notifications | 8 | 8, 40 | `core/src/audit/`, `core/src/mail/` | — | Use without an audit record is denied |
| **42** Protected-access UI | — | 19, 37–39 | `surfaces/shell/src/browser/` | — | Requests, approvals, emergency use, and reviews, in Settings and the shell |

Each ships separately. Their database changes are additive, and rollback is supported.

**Added 2026-12-28:**

- 37 and 38 are built before 27b, and stay refused until after it and activation, as
  [the releases](#the-releases-up-to-030) say. That changes ADR 0078's order, so it needs a decision first.
- ADR 0154 §5 changes what 38 and 39 build: no emergency access and no appointment by one person alone.

### M7 · Audit operations

| Task | ADR 0080 slice | Needs | Areas | Database | Notes |
| --- | --- | --- | --- | --- | --- |
| **43** Retention | 4 | 8 | `core/src/audit/` | Additive retention settings; the pruning function | The legal-hold hook is a stub returning "not held" until task 47 wires it |
| **44** Reading and redaction | 5 | 20, 39 | `core/src/audit/`, `apps/api/src/`, the shell's Your account | — | `core.audit.protected.read` is `safeguarding`, and must be unobtainable by self-grant, role edit, template, emergency, recovery, or delegation. Account identifiers are shown as ADR 0099 decision 7 requires (task 19, #267) |
| **45** Alerts and Security activity UI | 6 | 44 | `core/src/audit/`, `core/src/mail/`, `surfaces/shell/src/browser/` | Additive alert state | Needs review, banners, email, the digest, Settings → Security → Activity, Your account → Security. Account identifiers are shown as ADR 0099 decision 7 requires (task 19, #267) |
| **46** Module audit API | 8 | 4, 8 | `core/src/modules/runtime.ts`, `packages/module-sdk` | — | Signage's current manifest loads and runs unchanged |

**Added 2026-12-28, with ADR 0155:**

- **43 and 47 are released together.** Entries end by whole months, a hold keeps an entry, and an entry that
  ended can be told from one that is missing. *(2026-12-31, ADR 0157:)* what happened stays, in a
  sealed list of its month, and the names end. No church sets a period (its §12). Every entry gets one period of its own,
  and each action says what its line keeps, in a slice of its own (**43a**) before 53c. **44** shows an entry in full or redacted by what its task may open, and not by what it did open.
- **44** also gives a person the entries about them, handed out by the church before there is a page for it.
- **45** also tells people when copying the history is interrupted, at the times ADR 0155 §11 sets. *Your
  account → Privacy* comes after it.

### M8 · Data protection (built and tested; dormant in production)

**Nothing in M8 turns encryption on in production.** Task 50 adds an activation guard: outside
development and test, Core refuses to create a root key until Stage 2.5 records two recovery-kit
copies, a key-set backup destination, and a signing key. Until then every encrypted domain is
unavailable, and every workflow that needs one is refused in production (D5).

**Tasks 49–52 are scheduled early**, during M3 and M4: invitations (task 31) seal addresses with
tasks 50 and 51, M6's justifications are sealed by task 52, and task 9 needs task 49's amendment. They
need only tasks 8 and 12.

**Tasks 50, 51 and 53 start once Core 0.2.12 is published**
([ADR 0140](../architecture/decisions/0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md),
2026-12-26), before Stage 2.5a is complete and ahead of the rest of Track A, in that order, for the
People module. Task 49 is done (ADR 0083). Each still ships dormant. *Updated 2026-12-28 (ADR 0160):* task
52 and the rest of M8 follow [the releases](#the-releases-up-to-030).

#### 47. Retention framework and legal holds

- **Objective:** ADR 0081 slice 6's crypto-free part: Core's record classes, lifecycle states, the
  three deletion milestones, the hold registry, the release basis and its approvals, the permissions
  `core.data.retention.manage` and `core.data.holds.manage`, and the audit hook for task 43.
- **Needs:** tasks 8, 21, and 43.
- **Released with** task 43 (ADR 0155 §10).
- **Database:** additive tables. Before activation, holds accept **structured fields only**: scope,
  basis category, the release authority's role, dates, and a short reference code to the church's own
  file. Free-text reason, basis, and evidence are refused until encryption is active, then sealed
  under `core:data.holds` (D5).
- **Tests:** ADR 0081 slice 6's hold and lifecycle tests; free text refused before activation; this
  task **wires the real hold check into task 51's destruction** and adds the hold cases of
  [the key-destruction crash tests](#key-destruction-crash-tests).
- **Ships separately:** yes.

#### 48. Account deletion

- **Objective:** ADR 0074 and ADR 0075 §5: Core deletes sessions, sign-in methods, preferences, and live
  authorization, nulls references, emits `core.account.deleted`, and writes the audit record, in one
  transaction, after the hold check. It **never** deletes a Person, a household, or church-owned
  content.
- **Needs:** tasks 11, 15, 26, 38, and 47.
- **Added 2026-12-28 (ADR 0155 §10):** in the record of openings, whoever acted stays known until the entry
  itself ends, also after their Account is deleted.
- **Tests:** a held Account is not deleted; the event and audit record commit only with the deletion;
  the last-administrator and gap acknowledgements are required; module data keyed by the Account is
  untouched; grants' audit history survives (ADR 0019).
- **Ships separately:** yes.

#### 48a. Requests, export and erasure across modules

*Added 2026-12-28 (ADR 0160).*

- **Objective:** ADR 0157: a request by or for a person, tracked to its answer; export, correction and
  erasure in every module that holds people's information, also for a module that was removed; and
  repeating erasures after a restore, from the history's own entries, so that an old backup brings nobody
  back. That joins the step that Stage 2.5b builds in 0.2.20 (§5; ADR 0167 §11). *(Clarified 2026-12-30: the
  privacy plan named it with 0.2.20's work.)*
- **Slices:** 48a-1 to 48a-8, in [ADR 0157](../architecture/decisions/0157-a-person-asks-once-and-every-module-answers.md). All but the last come before
  the first real person's information.
  Repeating after a restore (48a-7) also needs [ADR 0177](../architecture/decisions/0177-a-withdrawal-outlives-the-server.md),
  whose trials with real and virtual machines and slices 1, 2, 3 and 5 belong to Stage 2.5b: a withdrawal
  is carried out only when a storage outside the server has it, and a restore shows by itself whether
  anything that was confirmed is missing.
- **Added 2026-12-30 (ADR 0162 §3b):** one count for the whole church of deletions that become final. Above a
  limit that grows with the church they wait, and can be brought back, until two keyholders agree or there is room
  again. A person's own request is never counted and never waits.
- **Needs:** tasks 47, 48, 53 and 55.
- **Tests:** ADR 0157's list. At least: a person made up for the test is exported, corrected and erased in
  two modules, and stays erased after an older backup is restored; a module without export or erasure isn't
  ready for real people's information. ADR 0177's Saturday evening, in every column.
- **Ships separately:** yes.

#### 49. ADR: two-phase key destruction, and the rules before activation

- **Objective:** one short ADR that:
  - amends ADR 0081 §9's *Ordering*, so that key destruction can never outrun a failed or rolled-back
    deletion, or a hold placed before it completes ([D4](#d4-key-destruction-is-two-phase));
  - records [D5](#d5-encryption-dependent-workflows-and-production-activation)'s rules before
    activation, where they narrow ADR 0077 §6 (the recovery reason), ADR 0080 §4 (the keyed address
    hash), and ADR 0078 (protected levels after the cutover).
- **Needs:** approval of D4 and D5. **Scheduled early:** before tasks 9 and 25.
- **Ships separately:** yes, documentation only.

#### 50. Cryptographic core

- **Objective:** ADR 0081 slice 1, with the local provider and the **activation guard**. It replaces
  task 5's always-false check with the activation record that Stage 2.5's activation command writes.
- **Areas:** `core/src/encryption/` (new), `core/drizzle/`, `core/src/diagnostics/doctor.ts`.
- **Needs:** tasks 8 and 49.
- **Database:** additive key table.
- **Tests:** ADR 0081 slice 1's list, plus: the activation guard refuses outside development and
  test; no key is generated to replace a missing one.
- **Ships separately:** yes, dormant.

#### 51. Key hierarchy, rotation, shredding, and the destroyed-key ledger

- **Objective:** ADR 0081 slice 2, implementing task 49's two-phase destruction, with Core-internal
  seal, open, and lookup tokens for Core's own domains. The hold check is ADR 0081's stub until task 47
  wires the registry. Destruction is dormant in production, so no hold can exist to be violated.
- **Needs:** tasks 49 and 50.
- **Tests:** ADR 0081 slice 2's list, plus the rollback and crash cases of
  [the key-destruction crash tests](#key-destruction-crash-tests). Task 47 adds the hold cases.
- **Ships separately:** yes, dormant.

#### 52. Audit encryption and key lifecycles

- **Objective:** ADR 0081 slice 3.
- **Needs:** tasks 12 and 51.
- **Ships separately:** yes, dormant until activation.

#### 53. Module protection API and manifest 11

- **Objective:** ADR 0081 slice 4: data classes, encrypted-field and record-class declarations,
  encryption exceptions and `core.data.encryption.manage`, `seal`, `open`, `lookupToken`, data
  upgrade steps, and the CI-harness checks.
- **In five slices** *(2026-12-28, with ADRs 0155 and 0156)*:

  | Slice | What |
  | --- | --- |
  | **53a** | The declaration in the manifest: kinds of information, tasks and purposes, and what a module gives out (ADR 0156) |
  | **53b** | The work inside Core. Nothing a module can call |
  | **53c** | References to people, and the entry for every opening, saved before anything is given out. 43a comes before it (ADR 0157) |
  | **53d** | The calls for modules, and the test kit that fails a module which breaks the rules |
  | **53e** | Core's own search over encrypted fields, with each hit recorded |

  The first release with any call from 53d has 53c too. People and Roster can start with invented people
  after 53a to 53d. People's search needs 53e.
- **Needs:** tasks 18 and 51, and ADRs 0155 and 0156 accepted. 53c also needs 52.
- **Compatibility:** manifests 8–10 unchanged. A v11 module declaring encrypted fields cannot be
  activated in production before activation; it is reported as waiting for encryption.
- **Ships separately:** yes, with a package-train release.

#### 54. Encrypted buckets

- **Objective:** ADR 0081 slice 5. For files about people also ADR 0156 §3: a file belongs to a record,
  Core compares whom an answer names with that record before it delivers, and finds the files when the
  module is gone. Until then Core refuses such a bucket.
- **Needs:** tasks 40 and 51, and 53 for files about people.
- **Compatibility:** Signage's and every `public` or `internal` bucket deliver exactly as today.
- **Ships separately:** yes, dormant.

#### 55. Protected exports

- **Objective:** ADR 0081 slice 8.
- **Added 2026-12-30** ([ADR 0172](../architecture/decisions/0172-a-printout-can-be-saved-as-an-open-pdf.md)): a printout
  with ordinary information, such as the month's roster, can be saved as a PDF without a passphrase. Core makes it from
  the module's description of the pages, with an entry for everybody on it first, and keeps no copy. How a PDF is made
  without a browser on the server is tried first, with names in many scripts. Every other export stays as 0081 §10 has it.
- **Needs:** tasks 40, 44, and 51. The printout also needs 53c and 53d.
- **Ships separately:** yes, dormant.

#### 56. Core personal data

- **Objective:** ADR 0081 slice 10, in two pull requests:
  - **56a**, which needs no encryption and may be pulled forward to any milestone: reduce session
    client data to network and client kind through Better Auth's session-creation hook, and sweep
    expired sessions and verification rows daily. **Built** (migration
    `core:0031_session_client_reduced`; [identity.md](identity.md#what-a-session-keeps-and-for-how-long-adr-0081-1)).
  - **56b**: the register of Core's plaintext personal fields in Settings → Data and `pnpm doctor`, and
    the test that every plaintext personal column in Core's schema is in it. Invitation and
    registration addresses are already sealed by tasks 31 and 34.
- **56b in two parts (ADR 0160):** first the register, its page and check, and the test, for every column
  there is then; after task 34, what enrollment stores. The test runs in CI from the first part on, so no
  task adds a plaintext personal column outside the register.
- **Needs:** 56a: nothing. 56b: task 51 for the first part, and 34 for the second.
- **Ships separately:** yes.

#### 57. Settings → Data

- **Objective:** retention settings, holds and their release, deletion records with their milestones,
  and encryption exceptions with their risk statements.
- **Needs:** tasks 47, 48, and 53.
- **Ships separately:** yes.

### M9 · Stage 2 exit

#### 58. Stage 2 exit verification

- **Objective:** prove the stage on a clean installation and on task 1's upgrade path, update the
  README's current status, write the operator documentation of what waits for activation (D5's table),
  and check every exit criterion on #150. Criteria met in Stage 2 but usable in production only after
  activation (invitations and public registration) are marked so.
- **Needs:** every task above.
- **Also checks:** D7's governance criteria and D8's password criteria on the clean installation and
  the upgrade path.
- **Ships separately:** documentation and tests only.

#### 59. Signage range for 0.3.0 (Signage repository)

- **Objective:** a manifest-only Signage release widening task 6's range to `>=0.2.N <0.4.0`. It
  closes #153 ([D3](#d3-signage-releases-and-tested-ranges)).
- **Areas:** `Zayin/Signage`: `ekklesia.module.json` only.
- **Needs:** the 0.3.0 candidate commit (Stages 1, 2, and 2.5 complete).
- **Tests:** before release, Signage's tests and the module CI harness pass against the minimum
  (0.2.N), the latest 0.2.x release, and the 0.3.0 candidate package train built from the exact commit
  to be tagged.
- **Accepted when:** released before Core 0.3.0 is tagged; task 2's gate then allows the tag.
- **Ships separately:** yes, as its own Signage release.

## 5. Stage 2 and Stage 2.5

**Split into 2.5a and 2.5b (#303, approved 2026-11-29).** Stage 2.5 runs in two parts: **2.5a**,
installation and operational setup, after M3 (Stage 2.6's work follows in Track B); and **2.5b**, governance
establishment and protected-data activation, as soon as the tasks it builds on are done (ADR 0160,
2026-12-28; before, after M9). The last column assigns every requirement.
**Both** means that a basic operational form comes in 2.5a and its protected-data or governance form
in 2.5b. Nothing that was in Stage 2.5 is dropped.

| Requirement | Stage 2 | Stage 2.5, before production activation | 2.5a / 2.5b |
| --- | --- | --- | --- |
| Installer: dependency checks, directories, secret generation, PostgreSQL and object storage with their existing TLS requirements, explicit migrations, reverse proxy and TLS, start, health, safe re-runs | — | ROADMAP Stage 2.5 *Bootstrap / installer CLI* and *Domain and reverse-proxy choices* | **2.5a** |
| Church identity, branding, and mail | Settings General and Branding exist as destinations, but neither is built: they show placeholders. Mail is host-configured | Configured in the Dashboard after authentication: the church's name and basic branding (ADR 0102 §9, ADR 0046), and mail behind ADR 0102 §10's boundary | **2.5a** |
| Initial administrator | `admin:enroll-initial` host command (task 27a) | First-run setup in the browser; the browser enrollment link (ADR 0077 step 7), if approved | **Both.** 2.5a: the initial owner through the existing trusted host bootstrap (`identity:create-initial-owner`), under task 24a's policy; no browser owner bootstrap and no enrollment workaround. 2.5b: browser enrollment, after task 27a |
| Governance & Recovery (D7) | Protected Accounts, keyholders, approvals, the secure execution boundary, and Settings → Governance & Recovery (tasks 21a, 26a–26c); host recovery unchanged (25) | **Governance establishment in setup:** keyholder enrollment with passkeys or security keys, by a bootstrap ceremony that keeps the first operator from silently establishing permanent unilateral control; isolated development and test configurations that cannot weaken production policy. Whether activation also requires established governance is a D7 question. | **2.5b** |
| Password security policy (D8) | One server-side policy on every password path, with the bundled blocklist (task 24a) | The installer and first-run setup use the same policy; the list ships with the image, so setup needs no network | **2.5a**: task 24a moves forward, and the installer uses it from its first version. **24a is complete** (2026-11-30); the installer also asks whether to turn on the optional breach check, off by default (ADR 0101 §6). 2.5b's first-run setup uses the same policy |
| Recovery | Host command, recovery code generation, reason by category (task 25) | The recovery code printed in the kit; the free-text reason, sealed, once activated | **2.5b** (task 25 stays in M4) |
| Audit | Store, sealing, signing, local checkpoint file, reading, alerts | **Off-host anchors**, the signing-key fingerprint in the kit, digest setup | **Both.** 2.5a: off-host anchors, kept apart from database backups, and the signing key's own attended backup (ADR 0102 §11, §14; decided 2026-11-30). 2.5b: the fingerprint in the kit, and digest setup |
| Encryption | Every primitive, built and tested, **dormant** | **Root-key generation, the recovery kit with two recorded copies, the key directory, the key-set backup**, then **activation** | **2.5b** |
| Destroyed-key ledger | Chain, copies, reconciliation, crash safety (task 51) | Replication to the key-set backup destination | **2.5b** |
| Backups | — | Backup tooling, the **backup inventory**, external-backup declarations, erasure verification against it | **Both.** 2.5a: operational backups of the database (under the roles, in `database-trust-boundaries.md` §10.3's order) and of object storage, designed so 2.5b adds the inventory without replacing them; **encrypted before they leave the machine** (key kept off the box) and **stored off the control server, on operator-managed off-host backup storage**, with an independently retained offsite copy (owner, #303). The storage's own protections (deletion protection, redundancy, offsite retention, capacity, monitoring) are the installation operator's, reported by Doctor as verified, operator-confirmed, known absent or unverified (ADR 0103). 2.5b: the inventory, external-backup declarations, erasure verification |
| Restore and drills | Restore detection in the audit (task 12) and event log (task 10) | The restore procedure and drill command (ADR 0081 slice 7) | **Both.** 2.5a: a verified restore procedure for operational data, **proven onto a different machine** from the one backed up (owner, #303). 2.5b: the drill command, and restores of protected data with and without the kit |
| What was taken back stays taken back *(added 2026-12-30; ADR 0167 §11)* | A list in Core of what a restore would otherwise bring back: ended access, removed roles and keyholders, changed passwords, used recovery codes, ended pairings, withdrawn consents, destroyed keys, holds. **Each task that adds such a thing adds its part in the same release,** and a test fails for a table that isn't on the list. Tasks 48 and 48a add theirs in 0.2.22 | The step that repeats all of it after a restore, before anybody can sign in, for the newest point, a nightly run and an earlier moment. Going back to an earlier moment is offered with it | **2.5b** |
| Database roles | Owner and runtime roles in development, CI, and the reference deployment (ADR 0084 P1a and P1b, merged); the audit's strict form and its worker process under the sealer role (P2 and P4, implemented) | The installer provisions them, and activation refuses a superuser runtime (ADR 0084 P5) | **Both.** 2.5a: the installer provisions the owner, runtime, sealer, and backup roles (P5's §10.4 scope). 2.5b: activation records prerequisite 5. **P3 is complete** (PR #321, 2026-12-01), before the installer (ADR 0102) |
| Storage encryption | — | The installer's check, reported as *confirmed* or *cannot be confirmed* | **Both.** 2.5a: the check is reported. 2.5b: its result is recorded for activation |
| Invitations and public registration | Built and tested, addresses sealed (tasks 31–35); **refused in production** | Usable in production after activation | **2.5b** |
| Protected content | Built and tested (M6); protected module permissions **refused in production** | Usable in production after activation | **2.5b** |
| Legal holds | Usable with structured fields only (task 47) | Free-text reasons and evidence, sealed, after activation | **2.5b** |
| External key providers | — | Not required. A Vault-compatible or cloud adapter (ADR 0081 slice 9) belongs with Stage 3 (Azure). | Stage 3 (unchanged) |
| Release 0.3.0 | — | Stages 1, 2, and 2.5 complete, **and #153 closed** | After 2.5b |

**Activation** is a single, recorded host command that refuses unless every Stage 2.5 prerequisite in
the table is recorded. It is the only way encryption is turned on in production.

**Production activation prerequisites**, each recorded by Stage 2.5's tooling and checked by the
activation command:

1. A root key generated by the installer, and a recovery kit with **two separately stored copies**
   recorded (ADR 0081 §4).
2. The audit signing key, with its fingerprint in the kit, and at least one off-host anchor
   destination (ADR 0080 §6).
3. A key-set backup destination apart from data backups, holding the destroyed-key ledger and the
   backup inventory (ADR 0081 §9).
4. Data backup tooling writing to the inventory, and **one successful restore drill** on this
   installation. *(Added 2026-12-30; ADR 0167 §11:)* the drill also shows that what was taken back since the
   restored moment is taken back again, from the newest point and from a nightly run.
5. Separate database roles for the API, migrations, and the audit sealer.
6. The storage-encryption check run, with its result recorded, whatever it is.
7. *(Added 2026-12-28 at the maintainer's direction; ADR 0155 §11.)* An encrypted copy of the audit's
   entries, kept up to date in at least one place off this server that it can add to and not delete from, tested by
   trying, and a restore drill that brought back entries which weren't in the backup. Several places are supported, each
   tested on its own. One in the building and one outside it are recommended.
8. *(Added 2026-12-28; ADR 0160 §1.)* The platform owner no longer passes every check (task 27b), and the
   database really writes to disk (`fsync`).

What else has to be true before real people's information goes in, outside this command, is in the
[privacy plan](../architecture/privacy/implementation-plan.md#when-real-information-may-go-in).

All eight prerequisites, and activation, are **2.5b**. Prerequisites 4 and 5 build on tooling that
2.5a introduces (operational backups and restore, role provisioning), which 2.5b extends rather than
replaces.

Activation unlocks, all at once: invitations, public registration, protected module permissions and
M6's procedures, free text in recovery reasons and holds, the keyed address hash, encrypted buckets,
protected exports, and manifest 11 modules with encrypted fields. Activation cannot be undone without
a restore, so its rollback is the restore of the pre-activation backup.

*Planned change, 2026-12-28 (ADR 0160 §8):* ADR 0164 will replace "all at once". Whether encryption is on,
and whether the installation, a module, a workflow and protected files are ready, are then separate
questions, each answered by Core where the thing happens. ADR 0164 comes before the activation command is
built. Until it is accepted, the paragraph above holds.

## 6. Gates

### Every pull request

- `pnpm verify` passes.
- `pnpm test:migrations:integration` passes when the change touches the database, identity, or the
  API.
- `pnpm test:package-release` passes when the change touches a public package.
- New behaviour has new tests, including the ADR's listed tests for that slice.
- No secret, token, SQL, driver message, or stack trace reaches any output.

### Milestone release gates

| Gate | M0 | M1 | M2 | M3 | M4 (R2a, R2b) | M5 | M6 | M7 | M8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pnpm verify` and CI green | ● | ● | ● | ● | ● | ● | ● | ● | ● |
| PostgreSQL integration suite | ● | | ● | ● | ● | ● | ● | ● | ● |
| Clean install (deploy smoke) | ● | ● | ● | ● | ● | ● | ● | ● | ● |
| **Upgrade from the 0.2.8 fixture** (task 1) | ● | ● | ● | ● | ● | ● | ● | ● | ● |
| Existing sessions and 8-character passwords still work | ● | | ● | ● | ● | ● | | | ● |
| Rollback to the previous release, or its recovery plan (below) | | | ● | ● | ● | ● | ● | ● | ● |
| **Cutover verification** passes on the 0.2.8 fixture, and fails for each unsafe case | | | | | ● | | | | |
| `main` deployable: the owner path works on every commit before task 27b | | | ● | ● | ● | | | | |
| **Refused in production before activation**, for each gated workflow | ● (task 5) | | | | ● (recovery category) | ● | ● | ● | ● |
| Audit integrity: `pnpm audit:verify` after the suite | | | ● | ● | ● | ● | ● | ● | ● |
| Fresh-cluster restore: events and audit re-baseline | | | ● | | ● | | | | ● |
| Permission and escalation tests | | | | ● | ● | ● | ● | ● | ● |
| Protected-content tests | | | | | ● (carry-over) | ● (refusals) | ● | ● | ● |
| **Signage compatibility**: its current release runs unchanged | ● | ● | ● | ● | ● (with the minimum version) | ● | ● | ● | ● |
| Signage's release tested against every Core version its range claims (D3) | | ● (task 6) | | | | | | | |
| Package train: v8, v9 (and later v10) modules unchanged | | ● | | ● | | | | ● | ● |
| Key-loss and ledger crash tests | | | | | | | | | ● |
| **Governance criteria** ([D7](#d7-governance-and-recovery)) | | | | | ● | | | | |
| **Password policy on every path, offline** ([D8](#d8-password-security-policy)); from #303 also at Stage 2.5a's gate, where 24a merged (complete 2026-11-30) | | | | | ● | ● | | | |

**The interim installation as an upgrade fixture (#303).** From M4 onward, task 1's upgrade-path
harness should also cover the shape of the interim operational installation of Stage 2.6: an owner
Account, Signage's and Production's data and settings, device records, and the security audit's
history. Tasks 27a and 27b, and Stage 2.5b's activation, must upgrade that installation in place,
with its data intact. Discarding and recreating it is not the normal upgrade procedure. The fixture
itself is added when the installation exists.

### Rollback and recovery plans

Every task states its rollback. There are three kinds:

- **Supported:** the previous release's code runs against the migrated database, and the gate tests
  it. This is the default, because migrations are additive.
- **Supported with a stated limit:** for example task 27a, until the new code has made an
  administrator. The gate tests rollback inside the limit, and the task states the plan outside it.
- **Not supported**, because the change is irreversible by design: key destruction, data upgrade
  steps that seal plaintext, and activation itself. Such a task must state a **recovery plan**
  instead: roll forward with a fix, or restore the backup taken immediately before it. The gate
  tests that plan: the restore, or the fix applied over the changed data.

A task whose migration cannot support rollback, and that has no tested recovery plan, does not merge.

### Key destruction crash tests

These carry forward ADR 0081's requirement, strengthened by [D4](#d4-key-destruction-is-two-phase):
an irreversible key destruction can never outrun a failed or rolled-back deletion, and never violate a
legal hold. Each runs against real PostgreSQL, with commit order controlled by the test. Task 51 may
not merge without the rollback and crash cases, and task 47, which wires the real hold check, may
not merge without the hold cases:

- the deletion transaction rolls back after the key is marked for destruction: the key stays usable,
  and no ledger entry exists;
- the process is killed after the deletion commits and before the ledger append: on restart,
  reconciliation completes the destruction exactly once;
- killed after the ledger append and before the material is erased: reconciliation erases it;
- a hold placed between the deletion's commit and the destruction: the key is **not** destroyed, and
  stays marked as held;
- a hold placed concurrently with the deletion transaction: exactly one outcome, never a destroyed
  held key;
- two API processes completing the same pending destruction: one ledger entry;
- a restore of a backup taken while a destruction was pending: the restore completes it before any
  read;
- the ledger file rolled back, forked, or behind the anchor: ADR 0081 §9's reconciliation results.

### Key-loss tests (task 50 and Stage 2.5)

- A missing or wrong root makes encrypted domains unavailable; public and operational features keep
  working; no key is regenerated.
- Stage 2.5: restore with the kit reads everything; restore without it reads only unencrypted data and
  says so.

## 7. Risks and blockers

| Risk | Effect | Mitigation |
| --- | --- | --- |
| **#153: Signage's range excludes 0.3.0** | Core 0.3.0 would refuse to start with Signage installed | Task 2 guards releases; task 59 widens the range only after testing against the 0.3.0 candidate; 0.3.0 is not tagged while #153 is open |
| **Signage unclassified at the conversion** | Former owners would lose Signage access | Task 6 is released before R2a; the cutover verification **fails** while any former owner would lose an unclassified permission, and task 27b refuses to start until it passes |
| **Lockout during the owner transition** | An installation loses its last administrator | [D2](#d2-owner-transition): recovery and safeguards exist before any conversion; the owner path works until a passing verification; no installation reaches task 27b without an administrator |
| **Better Auth atomicity** | Enrollment could create an Account without its credential consumption, or the reverse | Task 30 starts with ADR 0079's seven proofs, with the two-phase fallback; the upgrade tripwire runs on every Better Auth bump |
| **Triggers on Better Auth's tables** | An audit store that cannot accept appends stops sign-in and every audited change (fail closed, ADR 0080 §1) | Accepted as the cost of never creating an unaudited session. Task 9 tests that a failed append fails the mutation and that boundary records never delay a response; `pnpm doctor` names the cause. The schema-drift check excludes triggers. |
| **ADR 0081 §9 ordering** | As written, a crash after the ledger append and before a rolled-back commit shreds data whose deletion never happened | [D4](#d4-key-destruction-is-two-phase) and task 49 |
| **ADR 0080 §7 and ADR 0075's slices disagree** on where the shared reader is built | Two implementations, or a blocked audit | Task 7 builds it once, first |
| **Protected free text before activation** | Justifications written in plaintext would stay plaintext, because sealed audit records are never re-encrypted (ADR 0081 §10) | [D5](#d5-encryption-dependent-workflows-and-production-activation): such text is refused in production until activation |
| **No in-product Accounts before activation** | Production can create only its first Account until Stage 2.5, as today | Stated in D5 and in task 58's operator documentation. If that is too late, Stage 2.5's key and backup work moves forward; plaintext is never the remedy. |
| **Encryption on M5's and M6's critical path** | Tasks 49–52 delay invitations and protected content if they slip | They need only tasks 8 and 12, and start during M3 |
| **Shared process and database role** | Every module guarantee depends on cooperating code | Unchanged and documented (`security.md`, ADR 0084 §3); module CI harness checks; no interface claims isolation. For account events, ADR 0085 §1 states what the runtime role's privileges prevent and what they do not: real Account changes, and calls to Core's delivery transitions that name another consumer, including acknowledging its events without running its handler. #206 tracks that residual risk until track M1. |
| **Dispatcher concurrency** | Missed or duplicated events | ADR 0075's mandatory concurrency tests; task 7 is tested on its own first |
| **CI capacity** | The runner takes about two jobs at once, and new scenarios lengthen every run | Task 1 extends the existing smoke matrix instead of adding jobs |
| **Stage 2.5 is a hard dependency** for People's personal data | People (Stage 4) cannot store personal data in production before activation | Stated in the roadmap. Stage 2.5b starts when the tasks it builds on are done (ADR 0160), and People is built with invented people before it |

| **Governance lengthens M4** | R2a, R2b, and everything that needs 27b (most of M6) come later | Task 21a is documentation and can run beside 22–24; 26b and 26c are several reviewable pull requests; the sequence is accepted for planning, and the maintainer may still reorder it ([D7](#d7-governance-and-recovery)) |
| **The password policy is on M4's path**, and since #303 on Stage 2.5a's | Task 24a comes before recovery (25) and is now the first item of Stage 2.5a. Its ADR's open questions (the blocklist's licence and redistribution, the enforcement boundary) are settled by ADR 0101, but its implementation can still delay the installer as well as recovery and the cutover | **Resolved, 2026-11-30:** task 24a is complete, all three pull requests merged. It needed only tasks 8 and 9, and its ADR (ADR 0101); the optional compromised-password check shipped separately and never blocks a password path ([D8](#d8-password-security-policy)) |
| **Lost keyholders** | Protected operations, and keyholder-assisted recovery, become unavailable | 21a designs credential loss, replacement, and keyholder transitions; ADR 0077's host recovery stays for exceptional cases |
| **One person approving twice** | A 2-of-N approval satisfied by one human with two Accounts or credentials | 21a's enrollment establishes independent human authority, and documents what WebAuthn cannot prove |
| **An external breach service** | Privacy exposure, or a password path that fails when the service is down | k-anonymity only, an explicit failure policy, and the offline blocklist always applies; recovery never depends on it ([D8](#d8-password-security-policy)) |

**Added with the interruption (#303):**

| Risk | Effect | Mitigation |
| --- | --- | --- |
| **An operational installation before M4** | It runs with the permanent owner, no administrative safeguards, and no activation | Single-human, private (local network and VPN), operational AV and Signage data only, no protected permissions, no enrollment or registration; recorded as an upgrade-path fixture (§6) |
| **ADR 0084 P3 is a stated prerequisite of P5** (`database-trust-boundaries.md` §11) | Stage 2.5a's installer would meet P5's scope without P3's migration-runner safety (W4: a migration with `COMMIT`; W15: owner-rights objects) | **Decided (ADR 0102, 2026-11-30):** P3 is done in 2.5a, before the installer. **Done:** PR #321, merged 2026-12-01. Meanwhile, only reviewed first-party modules are installed |
| **Off-host audit anchors** are 2.5b | The interim installation's audit can be rolled back on its host without detection beyond the local checkpoint file | **Decided (ADR 0102, 2026-11-30):** off-host anchors move into 2.5a, using the implemented checkpoints and signer (task 12, P4), kept apart from database backups |
| **The module audit API is task 46 (M7)** | Production cannot write module audit records before it | Core's own audit records device pairing, revocation, role changes, and updates. Whether Production needs module audit records in Stage 2.6 is open; any move of task 46 (which needs only tasks 4 and 8) needs approval |
| **Permission classification (20, 24) unfinished** | New device principals and control permissions cannot rely on M4's protections | Production uses manifest 10's existing classification and only `public`/`internal` capabilities; the Devices ADR states its enforcement without assuming tasks 20 or 24, which are not accelerated |
| **A second first-party module** | Production must join `.github/first-party-modules.txt`, so task 2's gate protects its compatibility range like Signage's | Added when Production's repository exists, before any Core release it must run on |
| **Task 24a was not implemented yet.** Its ADR is accepted (ADR 0101, 2026-11-30) | 2.5a cannot start its installer's password path until all three of 24a's implementation pull requests merge | **Resolved, 2026-11-30:** all three merged (#308, #312, #316), and task 24a is complete |
| **Shared physical host** | Ekklesia, the on-site node, and existing AV services fail together | Accepted interim limitation; independent Compose deployment, volumes, resource limits, and backups; restarting Ekklesia must not interrupt AV operations |
| **Production at the cutover** | The carry-over excludes unclassified permissions, so a Production release with any unclassified permission would fail the cutover verification (27a) as Signage's would | Production ships manifest 10 with every permission classified (`public` or `internal`) from its first release, and its classifying release is in place before R2a, as task 6 is for Signage |

**Recommendations on the open planning questions** (for the maintainer's decision; not decided):

- **P3 is not a security blocker for the interim installation,** whose modules are reviewed and
  first-party; module migrations stay trusted SQL either way. It is still a stated prerequisite of
  P5, and it is bounded (runner code only, independent of task 10, history format unchanged).
  **Recommended: do P3 in Stage 2.5a** rather than amend an accepted design, so Production's first
  migrations run under the runner's guards (W4 and W15).
- **Task 46 is not needed for Stage 2.6.** Production's security-relevant actions go through Core:
  device pairing, revocation, role and setting changes through the platform device service, and
  module configuration, all audited by Core (ADR 0086). Which video played when is operational
  history that Production keeps itself, not security audit. Revisit only if Production gains a
  security-relevant action of its own.
- **Operational media:** Production owns its media records (slots, items, metadata) in its own
  tables and the files in its own storage bucket on the local installation. Players keep
  device-local copies as rebuildable caches, synchronized by the on-site node, so playback needs no
  internet. Backups cover the bucket's uploads; material that can be fetched again from its source
  may be excluded. A replaced device gets its configuration from Settings → Devices and its media
  again from the bucket. This is an input to the Devices ADR and Production's design, not a decision.

**Core documents that treat Stage 2.5 as one stage** and need an explicit amendment or note when the
work reaches them (accepted ADR bodies are not edited): `database-trust-boundaries.md` §10.4 and §11
(P5 is defined as one phase spanning what is now 2.5a and 2.5b); ADRs 0080 §6 and 0081 (Stage 2.5's
keys, anchors, and backups, all 2.5b); ADR 0077 (enrollment in first-run setup, 2.5b). Each gets an
update note pointing at #303 and this plan when 2.5a starts.

**Existing blockers:** #153 (0.3.0 release blocker). No other open issue blocks Stage 2.

## 8. Decisions this plan needs

| Decision | Status |
| --- | --- |
| D1 Manifest 10 and 11 | **Approved** |
| D2 Owner transition | Revised in this round, for approval |
| D3 Signage releases and tested ranges | **Approved**, subject to testing every Core version the range claims. Revised to meet that condition. |
| D4 Two-phase key destruction | **Approved**. Recorded by ADR 0083 (task 49). |
| D5 Encryption-dependent workflows | **Approved**. Recorded by ADR 0083 (task 49). |
| D6 Implementation issues | **Approved** |
| D7 Governance & Recovery | **Product decision made** (maintainer, 2026-11-26). **Sequence accepted for planning** (review of #269). **Architecture decided:** ADR 0162 (maintainer, 2026-12-30). Not built. |
| D8 Password security policy | **Product decision made** (maintainer, 2026-11-26). **Placement decided:** task 24a, before task 25 (review of #269). **Policy decided:** ADR 0101, accepted 2026-11-30 (#271). **Implemented:** task 24a complete, 2026-11-30 (#308, #312, #316). |

### D1. Manifest 10 and 11

Manifest 10 carries ADRs 0075, 0076, 0078, and 0080's declarations, released as R1 early, because the
cutover and Signage depend on it. ADR 0081's declarations go into manifest 11 with task 53, because
nothing can use them before activation, and declaring them early would invite modules to rely on
encryption that is not on.

### D2. Owner transition

`main` stays deployable on every commit, and the existing owner path keeps working until its
replacement is built, tested, and verified on the installation. This replaces the earlier proposal of a
release hold, which protected releases but not `main`.

The mechanism, specified in [the owner transition](#the-owner-transition-how-main-stays-deployable):

1. Recovery (task 25) and the last-administrator safeguards (task 26) are built **before** any owner is
   converted, using a transitional definition of an active administrator that counts active owners.
2. The conversion (task 27a) gives every active owner the Administrator role while the bypass still
   works, and records a **cutover verification**: every former owner keeps all access except protected
   permissions, and an established installation has at least one active administrator. A failing
   verification aborts the conversion.
3. The owner path is retired (task 27b) only on an installation with a passing verification; otherwise
   the new code refuses to start and names the command that explains why.

There is no runtime flag and no second authorization path. Each step is a separate release, each can
roll back to the one before it (task 27a's limit is stated in the task), and no installation can
arrive at task 27b without an administrator.

### D3. Signage releases and tested ranges

A Signage release may claim only Core versions it has been tested against. Signage must classify its
permissions before the conversion (R2a), long before Core 0.3.0 exists. **One release cannot meet
both conditions**, so there are two manifest-only releases:

| Release | Range | Tested against, before release | When |
| --- | --- | --- | --- |
| **Task 6** | `>=0.2.N <0.3.0`, N being the first published Core release that loads manifest 10 (task 5; #165) | The minimum (0.2.N), every later published 0.2.x release, and Core `main` | Before R2a |
| **Task 59** | `>=0.2.N <0.4.0` | The minimum (0.2.N), the latest 0.2.x release, and the **0.3.0 candidate package train**: the exact commit to be tagged, built by `pnpm packages:release` and not published | Before Core 0.3.0 is tagged. It closes #153. |

Each test run is Signage's own test suite and the module CI harness (ADR 0047), against the Core
packages and API of that version. Task 2's release gate refuses to tag 0.3.0 until task 59's release is
published.

### D4. Key destruction is two-phase

ADR 0081 §9's *Ordering* appends the ledger entry, then commits the destroying transaction, so that
a crash errs toward erasure. That ordering can destroy a key whose deletion then fails or rolls back.
The requirement for implementation is that an irreversible key destruction never outruns a failed or
rolled-back deletion, and never violates a legal hold.

Task 49's ADR amendment makes destruction two-phase:

1. The deletion transaction checks holds under the hold registry's lock, and marks the key
   *destruction pending*, with the deletion's id. If it rolls back, nothing is pending.
2. After it commits, a worker re-checks holds, appends the ledger entry, then erases the key's
   material. A hold found now stops it, and the key stays *pending, held*.
3. Reconciliation completes any pending destruction whose deletion committed and which no hold
   covers.

Restore safety is kept: a backup holding a pending key, or a ledger entry, still re-destroys it
before any read.

### D5. Encryption-dependent workflows and production activation

ADR 0081 requires that personal and protected data, and protected audit text, be encrypted. Stage 2
builds that encryption, but it can be **activated** in production only once Stage 2.5 provides key
recovery and backups (§5). Every workflow that would store such data is therefore built and tested
in Stage 2, with encryption on in development and test, and is **refused in production until
activation**. No workflow writes that data in plaintext in production, even temporarily.

**What changes in the plan:**

- **Encryption comes first for the data that needs it.** Tasks 49–51 (the amendment, the cryptographic
  core, the key hierarchy) need only task 8, and are scheduled during M3 and M4. Invitations (task 31)
  and registration (task 34) store addresses as sealed envelopes with lookup tokens from their first
  version. There is no plaintext stage and no later conversion.
- **One activation check.** Task 5 introduces Core's "encryption active" check, which is always false
  until task 50 replaces it with the activation record that Stage 2.5's activation command writes.
  Every gated workflow uses it, and has a test that it is refused in production before activation.
- **Task 49's ADR amendment also records the pre-activation rules below**, because three of them
  narrow accepted ADRs: ADR 0077's free-text recovery reason, ADR 0080's keyed address hash, and
  ADR 0078's protected levels after the cutover.

**Each workflow, before and after activation:**

| Workflow | Data ADR 0081 requires encrypted | In production before activation | Operator impact before activation | After activation |
| --- | --- | --- | --- | --- |
| **Administrative recovery** (25) | The free-text reason ADR 0077 §6 requires | **Available.** A required reason **category** (administrator unavailable, credentials lost, administrator departed, installation transferred, other), with no free text. | The detailed account of why goes in the church's own records. Recovery itself is never blocked. | Category plus the free-text reason, sealed under `core:audit.justification` |
| **Failed sign-in for an unknown address** (9) | The keyed hash needs the pseudonymization key, held in the key hierarchy (ADR 0081 §10) | Recorded **without** the address hash: the reason class, the client network, and the client kind only | Failures against unknown addresses are grouped by network, not by address | Keyed hash, as ADR 0080 specifies |
| **Invitations** (31–33) | Invited addresses (`personal`) | **Refused**, with "needs encryption to be set up" in the API and in Settings | **Significant.** Production has no supported way today to create Accounts beyond the first (`identity:create-initial-owner`, ADR 0035), and that stays true until activation. If a church needs staff Accounts sooner, the remedy is to bring Stage 2.5's key and backup work forward, never to store addresses in plaintext. | Available, with sealed addresses |
| **Public registration and post-registration steps** (34, 35) | Pending-registration addresses (`personal`) | **Refused**, as today (production already refuses public sign-up) | None beyond today | Available, with sealed addresses |
| **Protected module permissions** (5, 27b) | Protected content, and the justifications its procedures need | Discovery **refuses** `sensitive` and `safeguarding` levels in production | A module declaring protected permissions cannot be enabled in production. No module does today; Signage's are `internal`. | Accepted |
| **Access requests, emergency access, custodian appointment** (37–39) | Mandatory justifications on protected records | **Refused**. With no protected module permissions, nothing exists for them to apply to. | None today. Doctor names the restriction. | Available, with justifications sealed |
| **`core.audit.protected.read`** (44) | — | No custodian can be appointed, so nobody reads full protected audit records. None exist before activation. | None | Appointable through task 39 |
| **Legal holds** (47) | Reason, basis, and evidence texts (`sensitive`) | **Available with structured fields only**: scope, basis category, the release authority's role, dates, and a short reference code to the church's own file. Free text is refused. | The narrative stays in the church's records. Holds still block deletion and key destruction. | Free text, sealed under `core:data.holds` |
| **Account deletion** (48) | None. Core holds no Account-specific encrypted data. | Available | None | Unchanged |
| **Encrypted buckets, protected exports, the module protection API** (53–55) | All of their content | Dormant | None today | Available |

The table is repeated in the operator documentation that task 58 writes, so that an operator can see
what waits for Stage 2.5 and why.

### D6. Implementation issues

See §9.

### D7. Governance and Recovery

**Status.**
- **Decided:** the product decision, made by the maintainer on 2026-11-26.
- **Accepted for planning:** the sequence below (maintainer, review of #269).
- **Decided:** the architecture, in [ADR 0162](../architecture/decisions/0162-governance-protects-the-church.md) (maintainer, 2026-12-30).
  Where it is narrower than the product decision below, it holds: turning an Account off is governed only for
  administrators and protected Accounts, and everyday work never asks a keyholder.
- **Not started:** any implementation.

**The product decision.**

- **Principle.** The church owns its information and infrastructure, not its pastor, administrator,
  IT operator, or whoever installed Ekklesia. Ekklesia protects against external threats and against
  internal misuse of administrative authority. Single-operator administration is supported.
  Unilateral control over protected governance operations is not.
- **Protected Accounts.** A church may designate Accounts that need additional protection, such as
  those of senior pastors, executive leadership, and governing board members.
  - **Independent of roles and permissions.** Protection grants no administrative authority, module
    content, or protected information.
  - **No unilateral action against one.** An ordinary administrator cannot alone deactivate or delete
    a protected Account, strip its protected administrative authority, remove its protection, or get
    around the protection by credential changes, role modifications, or other indirect means.
  - **Not immunity.** Retirement, resignation, dismissal, leadership succession, and other
    authorized transitions are supported.
  - **Relinquishment.** A person may give up their own authority or protection, subject to minimum
    governance and last-administrator safeguards. Nobody has an unconditional veto over their own
    legitimate removal.
- **Two-person authorization (2-of-N keyholders).**
  - **How many:** at least two independently designated keyholders, and three or more recommended.
  - **Who:** two distinct people approve each protected operation. One person's several Accounts or
    credentials never satisfy both approvals.
  - **Separate authority:** keyholder authority is separate from administrative authority. A
    keyholder need not be an administrator, an IT operator, or a regular user.
  - **What needs it:** at least the involuntary removal of a protected Account, the removal of
    protected administrative authority, changes to protection, appointing and removing keyholders,
    governance policy changes, keyholder-assisted recovery, and whatever else the threat model
    identifies.
  - **Self-protection:** the quorum cannot be bypassed by first modifying roles, removing keyholders,
    replacing credentials, or weakening policy.
- **Governance credentials.**
  - **Kinds:** device passkeys and dedicated FIDO2/WebAuthn security keys (USB and NFC), mixed.
  - **Cost and independence:** no proprietary hardware, no external authentication service,
    manufacturer-independent. Security keys are recommended, never required to be bought. An
    installation may require them where authenticator verification is technically reliable.
  - **Backups:** backup credentials add no approval authority.
- **Approvals.** Each approval:
  - needs fresh user verification and step-up;
  - is bound to the exact operation, and is valid only for a limited time;
  - is protected against replay and substitution;
  - is invalidated when authority, policy, the target's state, or the operation changes;
  - is recorded in the audit independently;
  - is verified again at execution.
- **Enrollment.** Enrollment establishes independent human authority, and the design documents the
  limits of that: WebAuthn alone does not prove two Accounts are two people.
- **Recovery.**
  - **By keyholders:** two recovery keyholders can restore administrative authority, never protected
    content, financial or pastoral records, or keys. Administrative recovery and protected-content
    recovery stay separate.
  - **By the host:** ADR 0077's host recovery stays for exceptional cases, such as lost governance
    credentials, and never becomes an ordinary bypass.
- **Secure execution.** Sensitive operations run in an isolated privileged boundary. The shared
  API and module runtime role gains no unrestricted authority over Account status, governance
  records, recovery authority, or approval state. Another credential in the shared process is not
  isolation.
- **Account lifecycle in the product.** Ordinary authorized deactivation and reactivation eventually
  happen in Settings, through that boundary. Task 19c's host commands stay supported for maintenance
  and recovery.
- **Interface.** Settings → Keyholders (first planned as *Governance & Recovery*), concise by default with detail on demand, and
  notifications to governance participants.
- **Installer.** Stage 2.5 establishes governance and enrolls keyholders.

**The sequence, accepted for planning** (maintainer, review of #269). These are planning subdivisions, not contracts.

| Task | What |
| --- | --- |
| 21 | Administrative permissions and templates (unchanged) |
| **21a** | Governance & Recovery design and ADR |
| 22–24 | Unchanged |
| 25 | Recovery, built to accommodate 21a |
| 26 | Last-administrator safeguards, with 21a's rules for the final usable administrator |
| **26a** | Step-up authentication, moved from task 28 |
| **26b** | Protected Accounts, keyholders, approvals, and secure administrative execution |
| **26c** | Governance & Recovery interface, leadership transitions, keyholder-assisted recovery, and in-product Account lifecycle |
| 27a, 27b | The cutover, with governance readiness in its criteria |

**Reviewing the dependency graph found these:**
- **21a can start now.** It needs only task 21's permission vocabulary.
- **26a keeps task 28's dependence on recovery (25),** for its pre-recovery session rule.
- **Tasks 32, 37, and 38 now need 26a** instead of 28.
- **26b** needs the audit (8), account status (15), the administration API (17), and tasks 26 and
  26a.
- **26c** needs the Accounts and Roles & Access pages (19) and mail.
- **Cost:** the additions lengthen M4 and delay R2a, which §7 records.

**Questions for 21a's ADR,** answered one by one in
[its design companion §8](../architecture/decisions/0162-governance-protects-the-church-design.md#8-the-plans-fourteen-questions):
1. **The threat model and the protected-operation matrix,** exactly.
2. **What a keyholder is:** an Account (ADR 0074) with no permissions, or a separate governance
   principal. And how a keyholder who is not a regular user authenticates and is notified.
3. **How enrollment establishes independent people.** Its documented limits, attestation, and when
   "security keys only" is reliable enough to require. And the whole credential lifecycle:
   enrollment, replacement, revocation, loss recovery, and keyholder transitions.
4. **The execution boundary:**
   - its process and role, following ADR 0084 §6's one credential per process;
   - how it verifies approvals itself, without trusting the API or module code (ADR 0084 §3);
   - how it resists compromised administrator Accounts, direct invocation of privileged
     operations, forged or replayed approvals, and indirect privilege escalation;
   - transactional execution, audit integrity, failure, rollback, and recovery, and concurrent or
     conflicting requests;
   - mass deactivation, including through sequential individual requests.
5. **Reconciliation with ADR 0077 §6.** Keyholder-assisted recovery against "there is no network
   path to recovery" and recovery policy as host configuration. Contested recovery, its 72-hour
   waiting period, cancellation, notifications, and the fresh-session rule must not be silently
   weakened. *(The maintainer, 2026-12-28: once keyholders are named, two of them agree, and no waiting
   period and no notice stands in for either. The host's recovery stays for a disaster, and gives no
   access to protected content. ADR 0160 §4.)*
6. **The final usable administrator, and the quorum.** ADR 0077 §7 lets the last administrator be
   removed after an acknowledgement. Removing enough keyholders to defeat recovery must be refused.
   *(ADR 0160 §4: restoring an older backup or going back a release doesn't bring back the rules from
   before keyholders were named, either.)*
7. **Governance readiness at the cutover.** Does 27b, or activation, require established governance
   (at least two keyholders)? How does a single-operator church get there?
8. **Naming.** "Protected" already names ADR 0078's `sensitive` and `safeguarding` levels.
   "Protected Accounts" needs a distinct term, or an explicit disambiguation.
9. **ADR 0078's eligible approvers and custodians:** distinct from keyholders, or related?
   *(The maintainer, 2026-12-28: whoever agrees to an administrator's own access to people's information
   needn't be an administrator, and for `sensitive` and `safeguarding` information somebody independent
   always agrees. ADR 0154 §5 uses keyholders for it, and changes tasks 38 and 39: no
   emergency access or appointment by one person alone.)*
10. **Step-up:** user verification as a step-up method beside ADR 0078 §5's password re-entry.
11. **Before activation (D5):** governance justifications take structured reasons, as recovery does.
12. **Notifications** when mail is not configured.
13. **The honest limits** against an operator who controls the host or the database.
14. **Isolated development and test configurations** that cannot weaken production policy.

**Accepted ADRs this may affect.** Each change would be made by a new ADR that amends or supersedes
in part. None is edited to fit, and none is changed by this plan. What was changed in the end is in
[ADR 0162 §13](../architecture/decisions/0162-governance-protects-the-church.md#13-what-this-changes-in-earlier-decisions).

| ADR | What 21a may need to change |
| --- | --- |
| [0076](../architecture/decisions/0076-roles-grants-and-effective-authorization.md) §6 | Who may change the authority of a protected Account's holder |
| [0077](../architecture/decisions/0077-administrative-authority-without-a-permanent-owner.md) §1, §6, §7, §9 | A fourth kind of authority; keyholder-assisted recovery beside host recovery; removing the final usable administrator, or a protected one; the conversion's readiness |
| [0078](../architecture/decisions/0078-protected-content-and-emergency-access.md) §1, §3, §5 | The word "protected"; approvers and custodians against keyholders; user verification as step-up |
| [0080](../architecture/decisions/0080-security-audit.md) §3 | Governance audit actions, and approvals recorded independently |
| [0081](../architecture/decisions/0081-encryption-keys-deletion-and-retention.md) §1, §9, §12 | Keyholders never hold keys; protected-content recovery stays separate; the recovery kit |
| [0083](../architecture/decisions/0083-two-phase-key-destruction-and-rules-before-activation.md) §2 | Governance justifications before activation |
| [0084](../architecture/decisions/0084-database-roles-migration-authority-and-module-trust.md) §1, §3, §6 | A role and a process for the execution boundary |
| [0088](../architecture/decisions/0088-account-status-and-account-information.md) §1, §3, §7 | Deactivation and reactivation in the product, through the boundary; the last-owner rule's successor |
| [0097](../architecture/decisions/0097-settings-accounts-and-access.md) §5, §12 | In-product status, already deferred "behind a separately privileged boundary"; host commands become maintenance tools |
| 0013, 0019, 0035 | The bootstrap ceremony, with task 27a's enrollment |
| [0079](../architecture/decisions/0079-invitations-and-email-first-registration.md) | Keyholder enrollment, if it uses invitations |

**Acceptance criteria, for the implementation tasks** (not tests yet):
- **Approvals:**
  - two independent approvals are required;
  - duplicate or self-satisfied approvals are refused;
  - replays are refused;
  - expired and revoked approvals are refused.
- **Credentials:** replacement and loss; device passkeys and hardware security keys interoperate.
- **Attacks:**
  - attempts to modify the policy;
  - indirect lockout attempts;
  - concurrent governance operations;
  - mass deactivation, including sequential requests.
- **Transitions:** leadership transitions; voluntary resignation.
- **Recovery:**
  - recovery with no usable administrator;
  - the loss of governance keyholders;
  - host recovery's continuity.
- **Boundaries:** privileged execution is isolated; protected-content boundaries are preserved.

### D8. Password security policy

**Status.**
- **Decided:** the product decision, made by the maintainer on 2026-11-26.
- **Decided:** placement as task 24a, before task 25 (maintainer, review of #269). It was first
  proposed as task 28b, in M5.
- **Decided:** the policy's details, in
  [ADR 0101](../architecture/decisions/0101-password-security-policy.md) (**Accepted** 2026-11-30,
  #271, PR #307). Task 24a is complete only when its three implementation pull requests are merged.
- **Implemented:** task 24a is complete (2026-11-30), in PRs #308, #312, and #316
  ([24a](#24a-password-security-policy)). The installer's question about the optional breach check
  is Stage 2.5a's.

**The product decision.**
- **Scope.** A mandatory Core feature that prevents commonly used, predictable, or known compromised
  passwords.
- **Common-password blocklist.**
  - **Offline:** it runs entirely offline, as a versioned list bundled with Ekklesia. Startup and
    validation need no network, and it is never weakened because a remote service is unavailable.
  - **Its source:** evaluate the NCSC 100k list distributed through SecLists. Its provenance,
    licensing, redistribution, and attribution are verified, its version pinned and integrity
    checked, and its updates reproducible. If it is unsuitable, use an appropriately licensed
    alternative.
- **Installation-specific predictable passwords** are rejected: those derived from the church's
  configured name, its domain, and the Account's name and sign-in email, and their common variations,
  by bounded rules that do not reject strong passphrases.
- **Compromised-password detection.**
  - **What:** evaluate Have I Been Pwned's Pwned Passwords with k-anonymity, or a locally hosted
    equivalent. Never send a plaintext password or a complete hash.
  - **Where:** support fully self-hosted and offline installations.
  - **Policy:** state its timeout, failure, caching, privacy, and availability policy explicitly.
  - **Independence:** the local blocklist works independently of it, and ordinary Account recovery
    never fails because the service is down.
- **Requirements.** Following current NIST and OWASP guidance, verified before the policy is final:
  - longer passwords and passphrases;
  - at least 15 characters for newly set password-only credentials, subject to the design;
  - no composition rules, and no routine rotation;
  - password managers, generated passwords, autofill, and paste all work;
  - a reasonable maximum length;
  - short rejection messages.
- **Enforcement.** One authoritative server-side policy on every path that sets or changes a
  password, CLI and HTTP alike. Client-side feedback helps, and never replaces it.
- **Compatibility.** Existing Accounts, 8-character passwords included, keep signing in. A new or
  updated blocklist never deactivates an Account, invalidates a password, ends a session, forces a
  reset, or locks a church out. The policy applies when a password is set or changed. Remediating
  compromised credentials would be its own decision.
- **Privacy.** No plaintext password, hash, fragment, or password-derived lookup token in a log,
  telemetry, an audit record, a URL, or an error report. Only non-sensitive outcomes are audited. A
  rejected password is handled as safely as an accepted one along the whole validation path.
- **Interface.** Concise: for example, "This password is commonly used. Choose another." The page
  never shows the list or a complexity score.

**Already accepted: ADR 0079's *Passwords*.**
- **Length:** every newly set password is 15 to 128 characters while authentication is
  password-only, configured as Better Auth's `minPasswordLength: 15`.
- **Composition:** no composition rules and no expiry. Any characters are allowed, counted after
  Unicode normalization.
- **Entry:** pasting is allowed.
- **Checks:** a bundled list of about the 100,000 most common passwords, and a check against the
  address and its local part.
- **Not implemented when D8 was written:** `minPasswordLength` was 8 in
  `core/src/identity/runtime.ts` and `core/src/identity/bootstrap-identity.ts`. Task 24a replaced it
  with ADR 0101's policy.

**Conflicts with accepted decisions.**
- **An external breach service.** ADR 0079 says "No external breach service is used". The maintainer
  now asks to evaluate a privacy-preserving one. 24a's ADR resolves it by amending ADR 0079's
  *Passwords*; until then, ADR 0079 stands.
- **Paths.** ADR 0079 names registration, acceptance, reset, and change. The policy also covers the
  host-side paths: `identity:create-initial-owner` (ADR 0035), recovery's new Account (task 25), and
  `admin:enroll-initial` (task 27a).

**Preliminary findings, to verify in 24a's ADR** (searched 2026-11-26; not authoritative):
- **NIST SP 800-63B revision 4.** Its text at pages.nist.gov requires at least 15 characters for a
  password used as a single factor, a blocklist check for new and changed passwords, and no
  composition rules. Verify against the final published text: summaries disagree on its July or
  August 2025 date.
- **SecLists** is MIT-licensed as a collection. Its NCSC 100k list was compiled by the NCSC with Have
  I Been Pwned from breach data (2019). The terms of the underlying list are **not confirmed**.
- **Not yet checked:** OWASP's guidance, and the terms of the Pwned Passwords range API and of its
  downloads.

**Placement: decided.** The policy is task 24a, before administrative recovery (25); it needs only
tasks 8 and 9 and its ADR. Recovery's new-Account path, any governance flow that sets a password, and
`admin:enroll-initial` therefore start compliant, as do enrollment, invitations, registration, and
Stage 2.5's installer and first-run setup. Every password-setting workflow added after 24a adopts the
shared policy from its first implementation. None ships with today's 8-character rule to be brought
into line later.

**Questions for 24a's ADR:**
1. **The enforcement boundary:** Better Auth's password-setting hooks, or a Core check before
   them. Either way it covers the CLI's separate Better Auth instance.
2. **Matching:** Unicode normalization before every check, and bounded rules for predictable
   passwords.
3. **The list:** its size, memory, and load time.
4. **The breach check:** padding and caching, and whether it is on by default.
5. **Configuration and audit:** offline and self-hosted defaults, and which outcomes are audited.
6. **The CLI's prompts.**
7. **MFA:** whether the minimum changes once multi-factor authentication exists, as ADR 0079 allows.

**Acceptance criteria, for task 24a** (not tests yet):
- known common passwords, installation-specific predictable ones, and known compromised ones are
  rejected;
- strong passphrases are accepted;
- every password establishment and change path enforces it, including each one added after 24a,
  from its first version;
- an external service failure is handled;
- it works fully offline;
- the blocklist's integrity and updates are proven;
- existing Accounts stay compatible;
- no sensitive credential material appears in logs;
- the CLI and HTTP enforce it identically.

## 9. Issue tracking

- **Close** decision issues #147, #148, and #149: their ADRs are merged, and the gate keeps finished
  decision issues closed.
- **Create one implementation issue per milestone**, M0–M9, each with its task checklist, the tasks'
  dependencies, and its release gate from §6, labelled `stage/2-data-security` and the relevant
  `type/*` and `area/*` labels, in the existing "Stage 2" repository milestone, and on the project
  board. Individual pull requests reference their milestone issue. This avoids about sixty
  near-duplicate issues.
- **Signage:** one issue in `Zayin/Signage` covering tasks 6 and 59, linked to #153.
- **#150:** Phase A is complete; Phase B is replaced by the milestone list, with links to the
  milestone issues and this plan.
- **Stage 2.5:** the §5 right-hand column becomes the Stage 2.5 gate's checklist when that gate is
  opened; since #303, split between the 2.5a and 2.5b gates by §5's last column (next bullet).
- **The interruption (#303):** Stage 2.5a gets its own gate issue, opened when it starts, whose
  checklist is the **2.5a** entries of §5. The **2.5b** entries become the Stage 2.5b gate's checklist
  once its first task starts (ADR 0160). Stage 2.6 is tracked by its own issue, outside this plan. A
  `stage/2.6` label, if wanted, needs an organization owner, because the automation account cannot create
  organization labels.
- **Roster's plan** ([roster-plan.md](roster-plan.md)) has one issue with its twenty steps, once its decisions are accepted.
  It is outside this plan's milestones, as Stage 2.6 is.
- **D7 and D8:** one decision issue each, for task 21a's design and ADR (#270) and for task 24a's
  policy and ADR (#271), in the style of A1–A8 (#142–#149), linked from #150's milestone list.
  Implementation of both is tracked under M4, as for every other task.

## 10. The first task

**Task 3, the permission metadata contracts.** It is on the critical path to the cutover, it is
inert (contracts and validation only, no runtime or database change), it can be reviewed alone, and
it starts the longest lead time in the plan: R1, then Signage's release, then R2a. Task 1 (the
upgrade-path harness) and task 7 (the shared reader) can proceed in parallel.

The revisions to D2 and D5 add no prerequisite to task 3. They add one documentation task that must
come early, task 49's ADR amendment, before tasks 9 and 25.

## 11. Changes to the product documents

**Authority** (the maintainer, review of #269, 2026-11-26). The product documents are
authoritative within their own domains:
- `PRINCIPLES.md`: the product principles;
- `DESIGN.md`: the product-wide design standards;
- `ROADMAP.md`: the product's direction and intended functionality.

Accepted ADRs govern architectural decisions. This plan governs implementation sequencing,
dependencies, and acceptance criteria. A product-document change never silently supersedes an
accepted ADR: a conflict between them needs an explicit, reviewed decision.

**Where they are kept.** Since 2026-12-04 (the maintainer's decision), the product documents are in
this repository, in [`docs/product/`](../product/README.md), and change through reviewed pull
requests like any other file. Before then they were kept outside every repository, in the parent
development directory, with no version history; that was a limitation of how they were kept, never a
reason to discount their authority.

**This table** lists each product-document change this plan depends on, beside the
version-controlled record of the decision behind it, so that the decision, its history, and its
cross-references are kept in the repository as well.

| Product document | Accepted change | Version-controlled record of the decision |
| --- | --- | --- |
| `PRINCIPLES.md` §17 | Nonpublic personal information is encrypted: contact details and other personal data even under ordinary internal permissions; sensitive and safeguarding data too, safeguarding without exception; encryption is not access control; named, risk-assessed identity exceptions; no claim that a leaked database reveals nothing personal, or that deletion is complete without evidence; operational data relies on storage encryption; public data is never encrypted | [ADR 0081 §1](../architecture/decisions/0081-encryption-keys-deletion-and-retention.md) (the decision) and [`security.md`](security.md#nonpublic-personal-information-is-encrypted) (the principle) |
| `ROADMAP.md` Stage 2, *Encryption and keying infrastructure* | Nonpublic personal information is encrypted by default, apart from the identity exceptions. Stage 2 builds the encryption, key, and deletion infrastructure; production activation waits for Stage 2.5. | ADR 0081 §1; this plan, §5 and [D5](#d5-encryption-dependent-workflows-and-production-activation) |
| `ROADMAP.md` Stage 2, *Implementation* (new) | The order of implementation is this plan, tracked by #150 | This plan |
| `ROADMAP.md` Stage 2.5, *First-run setup* | "Initial owner creation" becomes initial administrator enrollment, with no permanent owner. Any password it sets follows the password policy | [ADR 0077](../architecture/decisions/0077-administrative-authority-without-a-permanent-owner.md); this plan, §5 |
| `ROADMAP.md` Stage 2.5, *Keys, backups, and recovery* (new) | The root key and a recovery kit with two copies; the audit signing key and off-host anchors; a separate key-set backup; backup tooling with an inventory, restore, and drills; separate database roles; the storage-encryption check; one recorded activation step | This plan, §5, *Production activation prerequisites*; ADRs 0080 and 0081 |
| `ROADMAP.md` Stage 2.5, exit criteria | Initial administrator enrollment and setup through the supported flow; encryption activated only after key recovery, key-set backup, data backup, and restore are proven on the installation; every password the installer or first-run setup sets follows the password policy | This plan, §5 |
| `ROADMAP.md` Stage 2, *Governance & Recovery* (new) | Protected Accounts; two-person (2-of-N keyholder) authorization; passkeys and security keys; keyholder-assisted administrative recovery beside the host's; a secure administrative execution boundary; in-product Account lifecycle through it; safeguards in place before the owner model is retired. The sequence is accepted for planning; the architecture is task 21a's ADR, after independent review | [D7](#d7-governance-and-recovery), until task 21a's ADR records it |
| `ROADMAP.md` Stage 2, *Password security policy* (new) | A mandatory, offline-capable policy: common, predictable, and compromised passwords rejected on every path; no composition rules or rotation; existing Accounts unaffected. It is task 24a, before administrative recovery, and every later password-setting workflow uses it from its first implementation | [D8](#d8-password-security-policy), and ADR 0079's *Passwords* until task 24a's ADR amends it |
| `ROADMAP.md` Stage 2, exit criteria | Two added: governance operations protected by protected Accounts and 2-of-N authorization through a secure execution boundary, before the owner model is retired; one password policy on every path, offline, without disturbing existing Accounts | D7 and D8; task 58 checks them |
| `ROADMAP.md` Stage 2.5, *Bootstrap / installer CLI* | Development and test installations in isolated configurations that cannot weaken production governance or password policy | D7 |
| `ROADMAP.md` Stage 2.5, *First-run setup* | Governance establishment and keyholder enrollment; a bootstrap ceremony that keeps the first operator from silently establishing permanent unilateral control; isolated test configurations | This plan, §5 and D7 |
| `DESIGN.md` §2.9 (a core design principle; first recorded as part of §2.2) | *Concise by default, detail on demand*, for every Dashboard page and every module's interface: interfaces prioritize the information and actions the current task needs; headings, badges, and controls are not followed by redundant explanations; detailed consequences, operator instructions, and technical information use progressive disclosure; important contextual warnings stay immediately visible; security requirements stay understandable without turning the interface into documentation | The maintainer's decision in the review of #269 (2026-11-26); [ADR 0097's design document](../architecture/decisions/0097-settings-accounts-and-access-design.md), its presentation revision (task 19c, #268) |
| `ROADMAP.md` Stage 2, *Implementation* | The planned interruption after M3; task 24a moved forward; nothing removed | #303; this plan, §2 *The planned interruption after M3* |
| `ROADMAP.md` Stage 2.5 | Split into 2.5a and 2.5b, every requirement assigned; 2.5a uses the existing host bootstrap; separate exit criteria | #303; this plan, §5 |
| `ROADMAP.md` Stage 2.6 (new, section 7A) | Operational deployment, Settings → Devices, and the Production module, on the control server, privately; its scope, dependencies, deferrals, and exit criteria | #303 and #297 |
| `ROADMAP.md` §3.4, §5.4, §5.6, §22, §23, Stage 10A, Stage 11, *Public API and webhooks* | Production's ownership row and domain boundaries; Devices extended to computers and the node; managed-device updates distinguished from module updates; the current execution order; the livestream guardrail; Stage 11 partly brought forward; the public control API direction | #303 and #297 (decisions 3, 4, 7) |
| `DESIGN.md` §11.7a (new), §12.5 | Computers and the on-site node in Settings → Devices, with desired and applied settings; managed-device updates | #297 decision 4; #303 |

**Applied, 2026-11-29.** The rows for #303 above are in the workspace `ROADMAP.md` and `DESIGN.md`.

**Applied, 2026-11-26.** The governance, password-policy, and installer rows above are in the
workspace `ROADMAP.md`, and the design principle is in the workspace `DESIGN.md` as core principle
§2.9.

**For now, the product documents stay where they are** (the maintainer, review of #269). They are not
copied into Core, and no repository is created for them.
