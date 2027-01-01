# 0102: Stage 2.5a: one supported installation path, installation settings in the Dashboard, encrypted off-host backups and anchors, and a proven restore

- Status: **Accepted** (#303, PR #319). **Complete so far,** each with `main`'s post-merge CI
  passing:
  - slice **S8a**, restore classification: PR #329, merged as `08ce9f2` (CI at `76fb4d1`, run 898);
  - slice **S1**, the fresh install, in two pull requests:
    - **S1a**, the read-only backup role: PR #334, merged as `76fb4d1` (run 898);
    - **S1b**, the installer, `deploy/ekklesia-install`: PR #336, merged as `639af65` (run 907). Its
      CI job, `installer`, runs the whole acceptance suite on every pull request and is a required
      check.
  - slice **S2a**, release compositions: PR #341, merged as `9de6f24` (run 920). The installer
    installs a published release, its tag, release branch and package-train manifest verified against
    the release server before anything is made, or a development build of a development line. Both
    are built from an archive of the commit, in a buildx builder that carries its CPU and memory
    limits and has a lock of its own. Releases are not independently signed: trust ends at the release
    server and its TLS (#204).
  - slice **S2b**, first use: PR #344, merged as `bb3b267` (run 929). Optional first modules,
    pinned and from a reviewed first-party catalog, with their digest checked before anything opens
    them, verified by the image's own verifier, and installed before the first migration plan; the
    exact module inventory and every installed file verified on each run. The breach-check question,
    off by default and changed only through `ekklesia-install configure`. The initial owner, after
    Doctor's required checks, with its password from a terminal or standard input and pending (exit
    status 3) when none is given. **Slice S2, composition and first use, is complete.**
  - slice **S10**, storage encryption (§16), in three pull requests, each with `main`'s CI passing at
    its merge:
    - **S10a**, the check, `deploy/scripts/storage-encryption.sh`, judged on a real kernel by the
      required check `storage-encryption`: PR #87, merged as `e027e25` ([run 116](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47432654246));
    - **S10b**, Doctor's check and the one installation report format: PR #88, merged as `b7ee4a0`
      ([run 106](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47429228887));
    - **S10c**, the installer: every install run inspects, only storage proved this host's is judged,
      and `confirm storage-encryption` records the operator's attestation, bound to the installation,
      the host and the storage and void for good once any of them changes: PR #98, merged as
      `a85c097` ([run 186](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47466884100)).
      **Slice S10, storage encryption, is complete.** It is reported, never required. The attended
      confirmation on a real host stays with S11, and S8 and S12 must void every attestation on a
      restore or a recovery (#101).
  - slice **S4**, church identity and branding (§9; ADR 0046 as revised), in four pull requests,
    each with CI passing on its merge commit:
    - **S4a**, the store: the church's name, one logo and the sidebar choice in Core, each with its
      own revision (migration `0025`), and the name used where Core already sends it: PR #85, merged
      as `6201f19` ([run 128](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47437880155));
    - **S4d**, neutral wording on every shell screen, with a guard against the product's name: PR
      #86, merged as `bc013bc` ([run 145](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47449038141));
    - **S4b**, the API: the public presentation and logo, and the owner's settings routes, each
      change checked against its revision and audited, and a logo checked at upload and at delivery
      and only ever served as an image: PR #113, merged as `0bd6363`
      ([run 230](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47535283654));
    - **S4c**, Settings → General and Branding, and the name and logo on sign-in, recovery and
      verification for every sidebar choice, in the sidebar as chosen, in the tab title and on the
      pairing screen, without a restart: PR #114, merged through the merge queue as `7ca3caf` (the
      queue's [run 260](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47585716766) on that
      commit; `main`'s push run was cancelled by the next merge, after a Docker Hub rate limit, #117).
      **Slice S4, church identity and branding, is complete.** Theme editing and the other Settings
      categories stay outside 2.5a (§9).
  - slice **S5**, mail in the Dashboard (§10, option M1, with its hardening as
    [0107](0107-dashboard-mail-settings.md) amends it), in three pull requests, each with `main`'s
    CI passing at its merge:
    - **S5a**, Core: the owner-held mail settings file, changed only through a recorded transition
      and used only when the records confirm it, the mail directory, and the outbound address rules
      for Dashboard mail: PR #82, merged as `c63f114` ([run 195](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47473979835));
    - **S5b**, the API: the owner's Settings → Email routes and the test message: PR #83, merged
      as `63a0d51` ([run 214](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47523445145));
    - **S5c**, Settings → Email, the owner's page, with `email` reserved as a module id: PR #103,
      merged as `16e8f58` ([run 228](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47533251176)).
      **Slice S5, mail in the Dashboard, is complete.** Host-configured mail stays supported (0107
      §1, D5); whether it is retired later is B9.
  - slice **S6**, backups (§11, §12, as [0103](0103-backup-responsibility-boundary.md) amends them),
    in eight pull requests, each merged through the merge queue with its run on that very commit
    passing:
    - **S6a**, the destination and its keys: the encrypted share, the operator's storage records and
      Doctor's `backup.storage` (PR #127, merged as `7cfa455`, [run 535](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48303482444));
      the backup service and its repositories (PR #131, `a8d3475`, [run 542](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48327246324));
      the recovery keys, the two recovery records and the keys repository (PR #134, `3ed7593`,
      [run 557](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48374040675));
    - **S6b**, the job: one online run closed by a manifest (PR #137, `3ce3925`,
      [run 568](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48420879084)); the nightly
      run and Doctor's `backup.recent` (PR #141, `4f89cc6`, [run 584](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48461632119));
    - **S6c**, the weekly check that the newest backup restores (PR #142, `54ae992`,
      [run 593](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48560894046)); the quiesced
      backup (PR #143, `b22f00e`, [run 637](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48794971627));
      attended pruning by whole runs (PR #146, `7cfe028`, [run 649](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48908360869)).

    **Slice S6, backups, is complete.** The real share is used at S11.
  - slice **S7**, off-host anchors (§14): each new checkpoint copied off the host every five minutes
    (S7-1, PR #147, `8b47998`, [run 660](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48972749975)),
    and a restored backup checked against the anchors repository (S7-2, PR #157, `6e3c2f5`,
    [run 664](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48980181902)). **Slice S7,
    anchors, is complete.**
  - slice **S8**, restore (§15, and §13's path), each pull request merged through the merge queue
    with its run on that very commit passing:
    - **S8-1**, a restore planned from the share alone (PR #159, `93ee2b2`,
      [run 670](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49013680185));
    - **S8-2**, a backup run rebuilt as a new instance: its object storage (PR #161, `e3a4980`,
      [run 680](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49027388835)) and restore steps
      1 to 6 (PR #162, `4674e13`, [run 687](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49047361480));
    - **S8-3**, a proof restore checked against every anchor and started isolated (PR #163, `ea86ad6`,
      [run 692](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49060926040));
    - **S8-4**, the signing key proved by its fingerprint (PR #164, `27c790d`,
      [run 698](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49106314656)), a takeover
      verified isolated (PR #165, `f868c02`, [run 710](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49125121437)),
      and its backups continuing in its run's repositories (PR #167, `37b1849`,
      [run 717](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49138941624));
    - **S8-5**, the in-place restore of a restore point (PR #234, `6c739fd`,
      [run 882](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49555129227));
    - and #240, an earlier restore's acknowledgement made again on a new host (PR #242, `d3cdbf0`,
      [run 846](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49450115413)).

    **Slice S8, restore, is complete.** The restore onto a second machine is proven at S11.
  - slice **S12**, recovery procedures (§15, decision C2), each pull request merged through the merge
    queue with its run on that very commit passing:
    - **S12-1**, ending every session and invalidating every password (PR #171, `7023adc`,
      [run 605](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48668097146)), and an
      owner's password reset at the terminal, as [0117](0117-owner-password-reset-at-the-terminal.md)
      amends §15 (PR #177, `cda4a47`, [run 622](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48697043197));
    - **S12-2**, ADR 0080 A8's marker of a suspect signing key (PR #174, `10a56f9`,
      [run 613](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48680307681));
    - **S12-3**, `fence` (PR #172, `a4a767e`, [run 727](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49157628842))
      and removing an old host's backup keys (PR #173, `1bef095`, [run 731](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49171937837));
    - **S12-4**, `rotate`: the generated credentials (PR #223, `50cadb6`,
      [run 835](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49430672336)) and the
      certificate authorities (PR #224, `fa8a586`, [run 873](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49534883180));
    - **S12-5**, compromise recovery: the restore (PR #227, `d7eb62e`,
      [run 861](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49462864195)), new credentials
      and a new CA (PR #243, `d93058e`, [run 872](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49534612245)),
      and the takeover at a terminal (PR #246, `6a3e79d`, [run 879](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49542072549)).

    **Slice S12, recovery procedures, is complete.** A restore and a recovery each void every
    storage-encryption attestation (#101). Running a recovery for real stays with S11.

  - slice **S9**, upgrade and rollback (§5), each pull request merged through the merge queue with
    its run on that very commit passing:
    - **S9-0**, Doctor naming a database that is behind its release instead of reading it as
      tampering (#44, the former host's #285: PR #160, `932ad1b`,
      [run 632](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48782148730));
    - **S9-1**, the upgrade's plan (PR #214, `be037e5`,
      [run 741](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49186774528), and PR #215, `90b850a`,
      [run 749](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49300540186));
    - **S9-2**, the upgrade from a quiesced restore point (PR #222, `6470faa`,
      [run 785](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49366656884)) and its proof on a
      host (PR #225, `9048bf6`, [run 798](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49386929109));
    - **S9-3**, rolling an upgrade back to the release it came from, by starting that release again
      or by the in-place restore of the restore point (PR #235, `8f63e51`,
      [run 937](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49622650174)).

    **Slice S9, upgrade and rollback, is complete.**

  **In progress:**
  - slice **S3**, proxy and TLS (§7, as [0104](0104-installer-networking-proxy-paths-and-exposure.md),
    [0112](0112-certificate-management-managed-proxy-and-dns-01.md),
    [0113](0113-existing-cloudflare-tunnel-c1.md) and [0114](0114-remote-proxy-source-check-and-verification.md)
    amend and detail it):
    - **S3a**, the networking foundation, is complete: part 1, `PROXY=none` and `PROXY=existing`,
      same and split origins, host names of their own and private mode (PR #359 on the former host);
      part 2a, the installation's routing service and `PROXY=other` (PR #99, `6145ed4`,
      [run 167](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47459739746)); part 2b, an
      existing tunnel (C1) behind 0109's exposure gate (PR #132, `4f22392`, the queue's
      [run 412](https://github.com/ZayinSoftware/Ekklesia/actions/runs/47933721040)); part 2c, a
      proxy on another machine (PR #140, `ff9eb79`, the queue's [run 502](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48059507918));
    - **S3b** part 1, the internal certificates renewed and the installation CA rotated (PR #135,
      `3aa1830`, [run 528](https://github.com/ZayinSoftware/Ekklesia/actions/runs/48227476368));
    - not merged: S3b's managed proxy with HTTP-01, DNS-01 and the site CA for browsers (in review);
    - **S3c**, the tunnel provisioned through Cloudflare's API ([0109](0109-api-managed-cloudflare-tunnel.md),
      as [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md) amends it),
      whose gate, guard and lease came with part 2b: part 1, the API client, the ledger and
      provisioning, which the installer does not call yet (PR #253, `8ee6e75`, the queue's
      [run 934](https://github.com/ZayinSoftware/Ekklesia/actions/runs/49622382350)); not merged: parts 2 to
      5, the installer's `TUNNEL=managed`, publication, removal and reprovisioning, and a backup's
      rebind after a takeover.

  #337 is resolved (PR #340, merged as `aa3410b`), and so is #59, the former host's #331, which S8
  needed (PR #123, merged as `e84124a`). Of the *Fixes* row, #289 (#45 on GitHub) is resolved by PR
  #221, merged as `08ea36b`. S11, the attended exit proof, was begun on
  2026-12-25 and is not complete (#50).
  - **Conditionally approved on independent review (2026-11-30),** with decisions **A1–A7**
    approved as recommended:
    - A1: ADR 0046 revised in place, and accepted with this ADR (this pull request revises it);
    - A2: the basic run-time branding of §9;
    - A3: mail option M1 (§10);
    - A4: pinned release compositions, as §4 reads them;
    - A5: per-role repositories, separate anchor credentials, and attended pruning (§11, §12);
    - A6: the host-side shell orchestrator (§3);
    - A7: the audit signing key kept through its own independently encrypted repository (§12, §15).
  - **Revised for the eight points that review raised,** each change marked *(review of #319)*:
    1. a consistent pre-upgrade backup, taken after every writer is quiesced and before provisioning
       or migrations, and the limits of routine online backups (§5, §11);
    2. planned migration, disaster recovery and compromise recovery told apart, with credential
       rotation, session invalidation, old-host fencing, and exposed signing keys and repository
       encryption material (§15);
    3. expected audit truncation told apart from corruption, invalid signatures and unexplained
       inconsistencies. An acknowledgement covers only the first, and a restore stays isolated until
       it is verified (§15, slice S8a);
    4. the existing encryption requirements kept, storage encryption reported per location, and
       plaintext backup staging protected and cleaned up (§11, §16);
    5. the signing key backed up attended, when it is created or rotated, in a repository separate
       from both data and anchors (§11, §12);
    6. M1's permissions, atomic updates, verified transport, redaction, and no other writable host
       path (§10);
    7. S9's acceptance criteria aligned with §5's provisioning rollback boundary;
    8. the NAS's snapshot and offsite version retention investigated early, without changing anything
       live (§13, slice S0).
  - **Approved at final review (2026-11-30):** the architecture, and ADR 0046 as revised. A1–A7
    remain approved. Also:
    - **C1:** confirmed encryption of every relevant local storage location is required for the
      maintainer's operational deployment. An independently verified equivalent, at the storage
      layer or the hypervisor, qualifies; dm-crypt is not mandated. It is that deployment's gate, not
      a restriction in the installer (§16);
    - **C2, option (a):** the necessary part of ADR 0080 A8 is implemented in S12 (§15).
  - **Four bounded clarifications from the final review,** each marked *(final review of #319)*, with
    no new slice:
    1. one logical backup run may hold several correlated restic snapshots, closed by a completion
       manifest; an incomplete run is never a restore source (§11, §15);
    2. classifying a signing-key compromise relies on independently retained evidence, never only on
       timestamps inside checkpoints signed by the suspect key (§15);
    3. fencing ends the old host's authenticated NAS connections, and stops it from serving or
       reaching any of the installation's resources (§15);
    4. compromise recovery deals with exposed Account password hashes and unauthorized Account
       changes, with credential resets and an Account review (§15).
  - **Accepted at the maintainer's final approval (2026-11-30),** and merged with PR #319.
    Implementation is not started. The proposed first work, after the merge and CI on `main` pass, is
    **P3** and **S0**, each only when the maintainer authorizes it.
  - **First work done (2026-12-01):** P3 is complete (PR #321), and S0 is complete for planning
    purposes ([0103](0103-backup-responsibility-boundary.md)).
  - **§15 amended by [0117](0117-owner-password-reset-at-the-terminal.md) (2026-12-11):** in
    recovery, the host operator can set a platform owner's new password at the server's terminal,
    without mail (slice S12-1b).
  - **§3, §7 and the S3 row amended by [0125](0125-address-only-trial-installations.md)
    (2026-12-19):** a trial reached by the server's address alone, a fifth way in beside the four
    paths and private mode, accepted by CI and one attended check at S11.
  - **§3, §5, §12, §15 and B3's decisions of 2026-12-06 amended by
    [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) (2026-12-25):** a setup
    page beside the terminal; one recovery kit with one code in place of two records with four keys,
    also downloaded or printed; a takeover's copy that never left isolation can be discarded; and a
    takeover may be given another host name.
  - **§5 and §15 amended by [0136](0136-one-installation-in-charge-move-cancel-and-return.md)
    (2026-12-25):** a server that is moved from is stopped with a way back, not fenced for good; a
    claim on the backup place decides which server is in charge, so a planned move, or a lost server,
    needs no new share password first; and the copy that stayed on the old server can be discarded once
    the installation is back there.
  - **§8 amended by [0143](0143-modules-are-installed-from-the-dashboard.md) (2026-12-26):** an
    installation's modules can change after its first install, from the Dashboard.
  - **§9 amended by [0145](0145-windowlight-materials-backgrounds-and-accessibility.md) (2026-12-27):**
    once it is built, branding also stores the background and the amount of glass.
  - **§3, §5, §11 and §14 amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md)
    (2026-12-28), once it is built:** the owner's approval in Settings → System confirms an upgrade,
    too; a failed one is undone from a local copy, without the recovery codes, until it is decided;
    and nothing is anchored before that. The off-host restore point before every upgrade stays.
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  §13 to §15: the audit's entries are copied to a place the server can't delete from, and a restore brings
  them back.
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) (2026-12-30), once it is built:
  - §3 and §11: beside the nightly run, a service copies the database's changes to the backup storage within
    seconds, and **that copy alone is thinned out without an operator;**
  - §12: its key is kept in the data repository; §15: a restore can begin with it.
- Amended by [0179](0179-a-copy-outside-the-building-follows-through-the-day.md) §11 (2026-12-31), once it is built: §15, a restore can
  first fetch the backups from a copy outside the building.
- Amended by [0178](0178-one-devices-install-for-every-managed-computer.md) (2026-12-31), once it is built: §11 to §13: the
  backup service also takes copies of apps from the church's computers, each in a repository of its own. Those
  are thinned out without an operator too. §17's rows about an agent on Ekklesia's own server aren't taken up.
- Date: 2026-11-30
- Implements:
  - the workspace ROADMAP's Stage 2.5a, and the Stage 2 implementation plan's 2.5a rows (§5);
  - the 2.5a part of [database trust boundaries](../database-trust-boundaries.md) P5 (§10.4), after
    P3;
  - ADR 0080 §6's off-host destination for checkpoint copies, moved into 2.5a;
  - ADR 0044's backups, made concrete.
- Amends (their own texts gain cross-references in a later documentation change; *Documents to
  update on acceptance*):
  - [0037](0037-host-provided-outbound-email.md): "the sender is host configuration", and "no route
    sends", which a test enforces (§10);
  - [0044](0044-self-hosted-reference-deployment.md) *Backups*: made concrete (§11), with the
    composition record of §4;
  - [0080](0080-security-audit.md) §3: actions for installation-settings changes (§9, §10);
  - [0080](0080-security-audit.md) §6: a restore-gap acknowledgement covers only an expected
    truncation (§15);
  - [0080](0080-security-audit.md)'s A8 (#149): it decides the part of the signing key's compromise
    response that S12 builds (decision C2). The rest of A8 stays open (§15).
- Revises: [0046](0046-installation-owned-branding.md), revised in this pull request (decision A1)
  and accepted with this ADR.
- Related: [0018](0018-identity-session-resolution-and-database-transport.md),
  [0029](0029-module-configuration-and-secrets.md), [0030](0030-host-provided-module-object-storage.md),
  [0035](0035-initial-platform-owner-bootstrap.md), [0043](0043-display-offline-code-fallback.md),
  [0045](0045-split-dashboard-and-api-origins.md), [0048](0048-generic-image-and-installed-module-storage.md),
  [0049](0049-module-package-v1.md), [0070](0070-one-workflow-releases.md),
  [0077](0077-administrative-authority-without-a-permanent-owner.md), [0081](0081-encryption-keys-deletion-and-retention.md),
  [0082](0082-versions-come-from-releases-not-main.md), [0084](0084-database-roles-migration-authority-and-module-trust.md),
  [0101](0101-password-security-policy.md).

> **Update — the backup responsibility boundary, decided in
> [0103](0103-backup-responsibility-boundary.md) (accepted 2026-12-01).** Ekklesia makes, verifies,
> carries and restores encrypted backups, and reports their health; a network-mounted destination is
> mounted with encryption required. The installation operator secures and keeps the storage: deletion
> protection, redundancy, offsite retention, capacity and monitoring. Doctor reports each protection
> as verified, operator-confirmed, known absent or unverified, and only Ekklesia's own findings fail.
> S0 is complete for planning purposes and gates no remaining slice. 0103 §7 lists the parts of §11,
> §13, §14, §15, §16, the S0, S6, S7 and S11 slices, acceptance criteria 1, 6 and 10, and decisions
> B2, B3, B4 and B8 that it amends.

> **Update — development concurrency, decided in
> [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md) (accepted 2026-12-04).**
> *Implementation slices*' cap, "At most two of these are open at once, for the CI runner," is
> withdrawn. Independent slices run concurrently, in the order their "Needs first" entries set, each
> pull request in its own worktree and branch, as CI, resource and review capacity allow, and each
> is revalidated against current `main` before it merges. Every "Needs first" entry, every review, verification and release requirement, and each
> slice's need for the maintainer's go-ahead are unchanged.

> **Update — Dashboard mail, decided in [0107](0107-dashboard-mail-settings.md) (accepted
> 2026-12-06).** It amends §10's hardening of option M1: the mail directory holds up to three named
> entries, not one; an empty, uninitialized directory starts the API with Dashboard mail off; and
> Compose may create that one directory (0107 §2). §10's choice of M1, its redaction and transport
> rules, and its "one source per installation" rule are unchanged.

## Context

**What exists.** ADR 0044's reference deployment runs on one host with Docker Compose, and its
`deploy/README.md` documents every step by hand:
- TLS material (`init-tls.sh`), secrets (`gen-secrets.sh`), one root-owned env file per service, and
  the audit signing key (`create-audit-key.sh`);
- the database roles, provisioned in one idempotent transaction (`provision-database.sh`, ADR 0084
  P1b, P2 and P4);
- explicit migrations (`migrations`), the initial owner (`create-initial-owner.js`, under ADR 0101's
  policy), installed modules verified by the image's own verifier (ADR 0049);
- upgrades, rollback rules, recovery mode, and a restore order verified against real restores
  (`database-trust-boundaries.md` §10.3);
- Doctor, and two deploy smokes in CI that exercise all of it.

What it lacks is the stage's goal: a fresh installation that doesn't need someone to assemble env
files, database commands and one-off shell steps. It also has no backup job, no off-host anchor, and
no restore that has been proven onto another machine.

**What Stage 2.5a must deliver** (ROADMAP, *Stage 2.5 — Installer and Bootstrap*, the parts tagged
2.5a):
- an installer: dependency checks, directories, secrets, PostgreSQL and object storage with their
  TLS requirements, the separate roles, explicit migrations, proxy and TLS choices, start, health,
  safe re-runs;
- the initial owner through the existing trusted host bootstrap, under task 24a's policy, with the
  installer asking whether to turn on the optional breach check (ADR 0101 §6);
- the church's identity, branding and mail configured in the Dashboard after authentication;
- operational backups, encrypted before they leave the machine, stored off the host, and a restore
  proven onto a different machine;
- the storage-encryption check, reported.

**The deployment it serves** (#303, approved 2026-11-29) is private and single-human: one owner, no
enrollment or governance, operational data only, reviewed first-party modules only. It shares a host
with other site services, and restarting or upgrading Ekklesia must not disturb them unnecessarily.
The installation is an upgrade-path fixture for M4–M9 and Stage 2.5b, never discarded and recreated.

**The maintainer's backup design** (#303, 2026-11-29) is the basis for §11–§13:
- a restic REST server on the site's control server, its storage on one dedicated NAS share that one
  NAS account can write, and no computer with a NAS login;
- one private, add-only repository per computer, so a compromised computer can't erase its history;
- encryption on the computer before anything leaves it, with the key kept off the box;
- pruning by the site node's own credentials, never a computer's;
- a fixed rebuild order after losing the control server: Ekklesia first, then the site node, then the
  other services.

**The maintainer's refinements for this design** (#303, 2026-11-30): P3 before installer
implementation; off-host anchors in 2.5a, independent of database backups; ADR 0046 reviewed, with
basic identity and branding included; Dashboard mail kept as an objective, with a secure boundary;
restic REST as the backup service, built for later site-node and fleet-agent management; unattended
credentials distinct from independently retained recovery credentials, with NAS-side deletion
protection and recovery from losing the control server addressed; pinned release compositions under
ADR 0044; re-runs, upgrades, rollback, interrupted installs and restoration designed explicitly; the
second-machine restore kept; and the private, single-human boundary and every 2.5b requirement kept.

**Facts checked in a disposable lab, not taken from memory** (2026-11-30; restic 0.20.0, rest-server
0.15.0, and the reference deployment's pinned SeaweedFS 4.28):

| Question | Result |
| --- | --- |
| Can a key that backs up also read? | **Yes.** A second key added to a repository restored what the first key wrote. restic has no write-only or restricted key. |
| What does `--append-only` refuse? | Removing a key, and forgetting a snapshot (`403`). Pruning removed nothing. The server's documentation and `--help` show it as **one flag for the whole server**, with no per-user or per-repository form. |
| What does it still allow? | Backups, and **adding a key**. |
| `--private-repos` | A user reaches only repositories under its own name, sub-repositories included. Another user's request is refused (`401`). |
| Repository names | A sub-repository named `data` was refused (`405`): the server read the path as a parent repository's own `data` folder. Only that name was tried; restic's other folder names (`keys`, `locks`, `snapshots`, `index`, `config`) are avoided too, on the same reasoning. |
| Reading without the server | restic reads the server's data directory directly, mounted read-only with `--no-lock`, and restores from it. That is the path after losing the server's host. |
| A read-only S3 identity | SeaweedFS 4.28's identity configuration gives an identity limited to `Read` and `List`: it lists and reads objects, and is refused writes and deletions. |

## Decision

### 1. Scope

| Area | 2.5a (this ADR) | Stays in 2.5b | Stays in 2.6 or later |
| --- | --- | --- | --- |
| Installer | Fresh install, re-runs, upgrades, rollback, restore, an interrupted install's recovery, a discard before first use | Activation, the root key and recovery kit, and their ceremonies | Agent-based installs and updates (the fleet agent) |
| Database roles | Owner, runtime, sealer and **backup** roles, provisioned before the first migration (P5's §10.4 scope), **after P3** | Activation prerequisite 5 recorded | Per-module roles (track M1) |
| Initial administrator | The existing owner through `identity:create-initial-owner` | Browser enrollment (task 27a), governance, keyholders | — |
| Installation settings | Church name, basic branding, and mail, in the Dashboard (§9, §10) | — | Theme editing, other Settings categories |
| Backups | Operational backups, encrypted, off-host, verified; recovery credentials kept apart | The backup inventory, external-backup declarations, erasure verification, the key-set backup | The fleet agent running role-declared backups on every computer |
| Anchors | Off-host anchors, independent of database backups (§14) | The signing key's fingerprint in the kit | Digest anchors by email (ADR 0080 §10, when mail exists) |
| Restore | Proven onto a different machine; planned migration, disaster recovery and compromise recovery; proof, takeover and in-place modes (§15) | Restore drills, protected-data restores with and without the kit | Rebuilding the control server by its fleet agent |
| Storage encryption | Checked and reported (§16) | Recorded for activation | — |

Nothing in 2.5b is removed, reworded or moved earlier, apart from the anchors the maintainer moved.

### 2. Four components, and the boundaries between them

| | **The installer** | **Core installation settings** | **The backup tooling** | **Future fleet infrastructure** |
| --- | --- | --- | --- | --- |
| What it is | One host command, run by an operator as root (§3) | Platform settings edited through the API from the Dashboard: identity and branding in PostgreSQL, and mail in one host file under M1 (§10) | A backup service (restic's REST server) and a backup job (§11) | The site node and fleet agents (#297, Stage 2.6 onward) |
| Owns | Host files and processes: env files and secrets, TLS material, Compose projects, the database roles, the installation record, the backup job's schedule and credentials | The church's name, its branding, its mail settings, and nothing about the host | Backup repositories, their credentials, retention and maintenance | Computers, their roles, and later the backup service and its credentials |
| Runs as | root on the host, never inside the API | The API's runtime role, under the owner's authority (§9, §10) | The backup service: its own Compose project. The job: containers the host's timer starts | Its own services |
| Reads | Everything it installs | Its own rows; mail reads its one host file (§10) | The data it backs up (§11), read-only | — |
| Writes | Host configuration, through its own steps only | Its own rows; mail writes its one host file | Repositories, by adding only | — |
| **Never** | Writes a Core setting's row; starts the API with a superuser; applies a migration without the operator confirming it | Reads any host env file beyond the API's own, which it reads at startup as today; writes any host env file; reaches TLS material, the audit key, backup credentials, Compose files, or another service's secret | Connects to the database as anything but the backup role; writes to Ekklesia's data; restores into a live installation by itself. It **reads** the env files as files, to back them up (§11) | Is needed by anything in 2.5a |

**Crossing rules.**
- **The installer never configures what the Dashboard configures.** It doesn't ask for the church's
  name, logo or mail, and doesn't write them. After the owner's first sign-in, they're set in
  Settings (DESIGN §22.1: setup continues in the Dashboard). It may *show* where to set them.
- **Core settings never reach host configuration.** The API gets no new access to the host, apart
  from mail's one file, under option M1 (§10).
- **The backup tooling never takes part in Ekklesia's operation.** If the backup service is down,
  Ekklesia runs on, and Doctor warns (§11).
- **Fleet infrastructure is a later owner, not a dependency.** §17 says what passes to it, and what
  2.5a keeps compatible for it.

### 3. The installer

**Form.** One command, `deploy/ekklesia-install`, in the platform's source at the release being
installed. It is a host-side orchestrator. Every action is either:
- one of the reference deployment's existing scripts (`init-tls.sh`, `gen-secrets.sh`,
  `create-audit-key.sh`, `provision-database.sh`);
- one of the image's own commands, run through Compose (Doctor, migrations, the module verifier,
  `create-initial-owner.js`);
- or a Compose operation on the reference deployment's files.

It adds **no second mechanism** for any of those. The deploy smokes become its tests: they run the
installer instead of the README's steps. The README's manual procedure stays documented as what the
installer does (decision A6, approved: a host-side shell orchestrator).

**Commands:** `install`, `status`, `upgrade`, `rollback`, `backup` (online, or `--quiesced`),
`restore`, `fence`, `rotate`, `keys backup` (attended), and `discard` (§5, §11, §12, §15).

**Runs as root, on the host,** never in the API's container. It needs Docker with Compose v2,
OpenSSL, and nothing else on the host. Its preflight checks for them, and for free disk, the ports
it will publish, the clock, and the directories (below).

**Questions, and an answers file.** Interactive by default. Every answer can also come from an
answers file, for repeatable and tested installs. Neither a question's answer nor the answers file
ever holds a secret, and no secret is ever a command-line argument. It asks for:
- the instance name;
- the hostnames;
- the proxy choice (§7);
- the release (§4);
- the modules to install;
- the owner's address;
- whether to turn on the breach check;
- the backup destination (§11).

**The installation record** is `<state dir>/installation.json`, root-owned and mode 600, written
atomically. It holds:
- the instance name and its paths;
- the composition (§4);
- each step's state and the digest of its inputs;
- the recovery credentials' identifiers, never their values (§12);
- the storage-encryption result (§16);
- the operator's confirmations (§13);
- a history of installs, upgrades, rollbacks and restores.

It never holds a secret. Doctor reads a copy the installer writes for it, without credentials.

**Coexistence on a shared host.** An instance name selects:
- its Compose project name;
- its directories: `/etc/ekklesia/<instance>` and `/var/lib/ekklesia/<instance>`, or as configured;
- its published ports and hostnames.

The installer refuses to use a directory, Compose project, volume or port it didn't create. It never
adopts an existing installation. Converting one stays the documented manual procedure, and is out
of scope (§18). It sets CPU and memory limits on every service (owner decision B5 for the values),
because the base `compose.yaml` sets none.

### 4. Pinned release compositions

ADR 0048 replaced ADR 0044's per-installation build (*Composition from pinned sources*). This ADR
reads a **release composition** as follows (decision A4, approved):

| Part | Pinned by | Verified how |
| --- | --- | --- |
| The platform | Its release tag `v<version>`, and the release commit | The tag, the `release/v<version>` branch, and the published release's `ekklesia-package-train.json` (`source.revision`) all name the same commit (`releases.md`, *Verifying a release*). The checkout must be clean. |
| The platform image | Built from that commit with `deploy/Dockerfile` (`VERSION`, `REVISION`, `SOURCE`), or loaded from a build of it (decision B1) | The image's labels name the commit, and its ID is recorded |
| Dependency images | The digests in that commit's `deploy/` Compose files (PostgreSQL, SeaweedFS, Caddy, `cloudflared`), and the backup tooling's (§11) | Pulled only by digest |
| Modules | Each Module Package's archive and its SHA-256 (ADR 0049) | The image's own verifier, as the README documents |

The record names every part. **Changing any part is an upgrade** (§5), never an edit. Two
installations with the same composition run the same code.

Trust ends at the release server and its TLS: a release is not independently signed today. #204
records the related risk to how releases are prepared.

### 5. Re-runs, interruption, upgrades, rollback, discard

**Every step is check, act, verify.**
- A step that is already done is **re-verified**, never skipped on the record's word alone. Examples:
  the env files hold their expected keys; Doctor's `database.roles` passes; the migration plan shows
  nothing pending.
- A lock on the state directory stops two runs at once.
- Every file is written to a temporary name, synced, then renamed.

| Step | If interrupted | Re-run does |
| --- | --- | --- |
| Generate secrets | Nothing written, or one whole file | **Never regenerates an existing secret** (that would lock the roles out); fills only what's missing |
| TLS material | As `init-tls.sh`: never overwrites a key | Completes it |
| Provision roles | One transaction: done or not | Runs it again (idempotent) |
| Migrations | Each applies in a transaction | Plans again, and asks again before applying |
| The initial owner | The command creates it or doesn't | Re-runs the command: an existing address gets ownership, and no password is asked for again (ADR 0035) |
| Recovery credentials | Generated but unconfirmed, or added | §12: a key is added only after the operator confirms it; a key found in the repository but not in the record is reported |
| Start and health | Services up or down | Starts, then waits for health |

**Upgrade** (`upgrade --to <version>`), conservative by default, so no release needs new metadata.
*(Order revised on review of #319.)*
1. **Resolve and verify the new composition** (§4).
2. **Build or load the new image.** Keep the old one.
3. **Check, with the new image:** every installed module (`validate-modules.js`), Doctor's
   `modules.compatibility`, that the backup service is reachable, and that there is room for a
   backup.
4. **Quiesce every writer,** in this order, so nothing changes while the restore point is taken.

   **The writers, from the Compose networks:**
   - **PostgreSQL** (`data`) is written by `api`, `audit`, and the one-shot `migrate`,
     `migrations` and `provision`.
   - **Object storage** (`storage`) is written only by `api` and `migrate`. Browsers reach it through
     the proxy's storage origin with signed URLs, but Core signs only reads (`GetObjectCommand`), and
     every write goes through the API's own client. S6 adds a test that an unsigned or forged write
     through the storage origin is refused.

   **The steps:**
   - **stop the API,** and with it every module, so no request, module or object upload writes.
     Displays fall back as ADR 0043 provides. This also covers release notes such as "stop the API
     before `core:0017_device_module_audit`";
   - **stop the audit worker,** after its orderly-shutdown checkpoint;
   - **run the anchors uploader once,** so the off-host anchors reach exactly that checkpoint;
   - **pause the backup timer,** and confirm that no `migrate`, `migrations` or other one-shot
     service is running.

   PostgreSQL and object storage stay up, with nothing writing to them.
5. **Take the consistent restore point** (§11): the database, every bucket, module storage and the
   host configuration, all from that quiesced state, tagged as this upgrade's restore point, and
   verified. **No verified restore point, no upgrade:** the installer restarts the old services and
   stops.
6. **Provision, with the new image's provisioning.** It is idempotent, and some releases need it
   before their migrations (README: upgrading to the audit worker's own role, ADR 0084 P4). The new
   backup role (§6) is itself a provisioning change.
7. **Plan the migrations, show the plan, and apply them only when the operator confirms.**
8. **Start and verify:** the audit worker, then the API; health, then Doctor.

**Rollback.**
- **The rollback boundary is step 6, the first change to the database.** Provisioning can change
  grants the old release relies on, and the previous image's own provisioning must never be run
  against a newer database (README *Rolling back*). Migrations are forward-only, and writable
  rollback past some of them is unsupported (`core:0011`, `core:0016`).
- **Before step 6,** rollback starts the old services on the old image. The database is unchanged.
- **From step 6 on,** going back restores this upgrade's restore point **in place** (§15), with the
  operator's confirmation, after saying what will be lost.
  - **The restore point was taken quiesced, with the anchors at its exact head.** So the restore
    verifies with no gap, unless the new release ran first.
  - **If it did,** the anchors reach further, and the range after the restore point is the expected
    truncation (§15).
- **An interrupted upgrade** resumes at its step. Before step 6, it can instead roll back.

**Discard.**
- `discard` removes what this installer created for an instance: its containers, volumes, directories
  and record. It is the ROADMAP's "reset" for a failed fresh install.
- It refuses once the instance has an owner Account or a backup. That installation is the upgrade
  fixture, and is never discarded.
- It asks for the instance name to be typed.

### 6. Database roles: P5's 2.5a part, after P3

- **P3 comes first** (the maintainer's refinement 1): migration-runner safety merges before the
  installer's first slice. Then the first migrations run under the runner's guards, and so do
  Production's in Stage 2.6.
- **The installer provisions the owner, runtime, sealer and backup roles before the first migration**
  (§10.4). A new installation never spends a day in single-role mode.
  - **The backup role is new:** `<database>_backup`, a member of `pg_read_all_data`, with no write.
  - **Provisioning is still the one idempotent transaction.** It gains the backup role.
- **The superuser's network password is removed after initialization.** It is reachable only through
  the container's socket, as §10.4 says. Recording this in the recovery kit is 2.5b's.
- **Doctor must pass** `database.roles`, `database.privileges`, `database.owner-rights`,
  `audit.privileges` and `audit.worker` before `install` reports success. #235 is fixed first, so
  `database.roles` sees roles that are members **of** an Ekklesia role.
- **Recording activation prerequisite 5 is 2.5b's.**

### 7. Proxy, TLS, and the private deployment

**The installer offers the reference deployment's four paths, unchanged:**
- **the managed Caddy proxy** (`compose.proxy.yaml`), with HTTP-01, or DNS-01 through a Caddy build
  with the DNS provider's module, built from a pinned Dockerfile and recorded in the composition;
- **an existing reverse proxy** (the base alone; the installer emits the routes from the Caddyfile
  examples for the operator's proxy);
- **Cloudflare Tunnel** (`compose.tunnel.yaml`);
- **another TLS-terminating proxy.**

Same-origin and split origins (ADR 0045) both work. DESIGN §22.2's "skip for later" is a choice too:
the API and its health checks run with no published proxy.

**Private mode,** one of those choices, as the first installation uses it:
- no public ingress and no tunnel;
- publicly trusted certificates through DNS-01;
- names resolved on the local network.

The installer refuses a tunnel or a public HTTP-01 setup in private mode. Database and storage TLS
are unchanged in every mode: `verify-full` and HTTPS.

**A hostname of its own.** Two installations sharing a hostname sign each other out (#138). The
installer refuses a hostname another installation it knows of already uses.

### 8. The initial owner, the breach-check question, and first modules

- **The initial owner:** after the first healthy start, the installer runs `create-initial-owner.js`
  for the address given. The password is entered at a hidden prompt, under ADR 0101's policy. Its
  check uses no church name yet (ADR 0101 §10, decision F).
- **The breach-check question** (ADR 0101 §6, decision D): asked, **off unless the operator chooses
  it**, before the owner's password is set. The answer is written to `EKKLESIA_PASSWORD_BREACH_CHECK`.
  The installer says what is sent and to whom, as `deploy/README.md` does.
- **First modules:** a chosen first-party Module Package is fetched by its pinned digest (§4), then
  verified and installed by the README's procedure, before the first migration plan. This is not
  DESIGN §12.2's module installer, which stays a Dashboard feature for later.

### 9. Church identity and branding (ADR 0046 reviewed)

**The review.**
- **ADR 0046's principle stands:** no forced product branding, and neutral wording when nothing is
  configured. It matches DESIGN §2.1.
- **Its mechanism does not.** "Taken from configuration, once," and rendered into the page at
  startup, conflicts with DESIGN §2.1, §3.4 and §9: there, the name, the logo, and showing or hiding
  either are edited in Settings at run time (#101).
- **The page's strong `ETag`** is computed from bytes rendered at startup
  (`apps/api/src/dashboard-host-assets.ts`), so runtime branding can't be rendered into it.
- **Decision A1, approved:** ADR 0046 is revised in place to the run-time model below, in this pull
  request, and accepted with this ADR. Branding keeps one ADR.

**The model**, either way:
- **Stored in Core:** one installation-identity row and one branding row in PostgreSQL. They are in
  database backups, as the rest of the installation's state is.
- **Edited in the Dashboard:**
  - Settings → General: the church's name;
  - Settings → Branding: one logo, and whether the sidebar shows the name, the logo, or both;
  - only the platform owner in 2.5a. Settings gating (task 22, M4) assigns permissions later;
  - every change writes a security audit record (ADR 0080 §3 gains `settings.identity.update`;
    ADR 0080 is amended on acceptance).
- **Delivered at run time, never rendered into the page.** One unauthenticated endpoint,
  `GET /api/v1/installation/presentation`, returns the name or nothing, the display choices, and the
  logo's URL by its content digest. The page's bytes and `ETag` don't change. It is public because
  sign-in shows the name. The Dashboard, the sign-in and recovery pages, and the display host's
  pairing screens read it.
- **An offline display shows neutral wording** (ADR 0043 caches code, not this).
- **The logo is SVG or PNG,** at most 256 KiB, stored with its digest:
  - an SVG must parse as XML with an `svg` root, and is refused if it contains script, event
    attributes, `foreignObject`, or external references;
  - it is served from `/api/v1/installation/logo/<digest>` with
    `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `nosniff`;
  - it is rendered only as an image, never inline.
- **Email** uses the name in subjects and bodies. The sender's display name is mail's (§10). If that
  is unset, it is the church's name.
- **The password policy** gains the church's name as a context source (ADR 0101 §10: *present* once
  stored). A failure to read it fails the evaluation closed, as that section requires.
- **ADR 0046's rewording slice** is part of this work: every person-facing string becomes the name
  or neutral wording, with the test that renders every person-facing screen with no name configured
  and fails on the product's name.

**Basic, for 2.5a** (decision A2, approved): the name, one logo, and the show or hide choices. **Later:** a
compact or icon logo, separate light and dark logos, an app icon or favicon, theme colours (DESIGN
§3.7), website identity, and email templates.

> **Update (2026-12-04) — a fourth sidebar choice, *hidden*: the maintainer's decision on PR #85,
> slice S4a.** Settings → Branding offers four choices for the sidebar: the name only (the default,
> as before), the logo only, the name and the logo, and *hidden*. *Hidden* removes the whole
> branding card and the space it takes, and puts no product branding in its place (ADR 0046). It is
> a sidebar preference only: the name and the logo stay stored and are still used wherever else they
> appear, such as sign-in, emails and the password policy. DESIGN §2.1 and its locked decision 6
> already let a church hide both. Migration 0025 stores the choice as `hidden`, beside `name`,
> `logo` and `both`.

### 10. Mail configured in the Dashboard: the boundary

**What stands in the way, precisely:**
- **ADR 0037:** "the sender is host configuration", and "no route sends at all", which a test
  enforces by asserting that no route file imports the mail module.
- **ADR 0029:** secrets are never persisted in PostgreSQL, because "there is no encryption at rest,
  and plaintext credentials in a database are not made acceptable by a column named `secret`." ADR
  0081's encryption is dormant until 2.5b's activation.
- **The read-only posture:** the API's container has no writable path but `/tmp`, and "anything that
  needs a writable path other than `/tmp` is a defect to report" (README *Process, signals, and the
  read-only posture*).
- **Modules run in the API's process,** with its credentials (ADR 0084 §3). Whatever the API can
  read or write, every installed module can too.
- **Doctor must reach the same conclusion as the API** (`host-configuration-parity.test.ts`). It
  runs in `migrate`, which loads module code too.
- **Where mail goes is security-relevant.** Password-reset messages carry reset tokens, and the relay
  receives the SMTP credentials. Today only host configuration decides it. An option that lets a
  **database-only writer** (a stolen runtime URL, an injection) change the relay would let them
  receive both.

**The options** (decision A3 chose M1). For each: what the API process reads and writes beyond today, and what
a database-only writer gains.

| Option | Where the settings live (relay, port, security mode, username, sender, HELO name) | Where the SMTP password lives | The API additionally reads | The API additionally writes | A database-only writer gains | Restart on change |
| --- | --- | --- | --- | --- | --- | --- |
| **M1** (approved, decision A3) | **One mail document, with the password, in a dedicated host directory.** Mounted read-write into `api`, and read-only into `migrate` for Doctor and the host commands. Written atomically through Settings → Email; the password is never returned. Never in PostgreSQL. | In the same document | That one file | That one file | **Nothing.** It can't change where mail goes | No |
| **M2** | A privileged host helper applies a change requested in the Dashboard, writing a mail env file | The same | Nothing new | A request row | A request the helper would apply, unless a person confirms each one on the host | Yes |
| **M3** | A Core row, edited in the Dashboard | In host env, set by an installer command | Nothing new | Its mail row | **The relay:** reset messages and the stored credentials go where it says | For the password only |
| **M4** | A Core row | Sealed in PostgreSQL by ADR 0081 | — | — | As M3 | Only after 2.5b's activation |

**Why M1.**
- The whole objective is met in 2.5a.
- **A database-only writer gains nothing:** the relay and its credentials stay together, outside
  PostgreSQL, as today. Binding the password to its relay would not be enough: an unauthenticated
  relay would still receive the reset messages.
- No new privileged host component reads input from the API, as M2's helper would.
- The password stays out of PostgreSQL, keeping ADR 0029's reason.
- The API gains exactly one writable host path, for one purpose. Doctor checks the directory's owner
  and mode, and that it holds nothing but the mail document.

**What M1 does not change.**
- The API's runtime role, other env files, TLS keys, the audit key, backup credentials and Compose
  files are no more reachable than today.
- Code in the API's or `migrate`'s process, modules included, can read the document. It can already
  read every secret in those processes' environments.
- M1 is the read-only posture's one deliberate exception, recorded here.

**M1's hardening** *(review of #319)*:
- **Absent means not configured.** With no mail document, mail is simply not configured (ADR 0037's
  `MAIL_NOT_CONFIGURED`), and the platform starts as it does today.
- **Strict permissions.** The directory is owned by the API's user, mode 700. The document is mode
  600, a regular file, not a symbolic link, with no other entry in the directory. The API refuses
  to start if any of that is wrong, and Doctor fails, naming the fault but never the content. The
  mount is read-only in `migrate`.
- **Atomic updates.** A new document is written to a temporary file in the same directory, synced,
  renamed over the old one, and the directory synced. A crash leaves the old document or the new
  one, never part of either. Every send reads one complete document.
- **Certificate-verified transport.** ADR 0037's rules hold: `starttls` or `implicit-tls`, plaintext
  refused in production, and no setting that turns certificate verification off. Settings → Email
  doesn't offer plaintext, and a document that names it is refused.
- **Redaction.** The password is never returned by any route, never logged, never put in an error,
  an audit record or Doctor's output, and never placed in the browser's state. A response says only
  whether a password is set. Tests assert each of these.
- **No other writable host path.** The API's writable mounts are exactly `/tmp` and this directory,
  and a test asserts that against the Compose files. Nothing else in this ADR adds a writable path to
  the API or `migrate`.

**One source per installation, never merged.**
- If `EKKLESIA_SMTP_HOST` is set in host env, mail is **host-configured** (today's installations), and
  Settings shows it read-only.
- Otherwise it is **Dashboard-configured.**
- The installer no longer writes mail into env for a new installation.
- Doctor's `outbound-email.configuration` names the source.
- Whether host-configured mail is later retired is decision B9.

**Amends ADR 0037, on acceptance:**
- **The sender** becomes installation configuration, from one of those two sources. It is still never
  chosen by a feature or module: the no-`from` rule stands.
- **One bounded route sends:** a test message from Settings → Email.
  - Owner only, with a fixed subject and body.
  - Sent only to the requesting Account's own verified address.
  - At most a few an hour, and audited.
  - The route test allow-lists exactly that file.

  DESIGN §22.3 asks setup to test email.
- **Changes are audited** (`settings.mail.update`; never the password, only whether it changed).

### 11. Backups

**The backup service** is restic's REST server, as the maintainer proposed:
- **Its own Compose project,** not Ekklesia's, so upgrading or restoring Ekklesia never touches it.
  Its image is pinned by digest.
- **Flags:** `--append-only`, `--private-repos`, `--tls` with a certificate from its own private CA,
  and a bcrypt htpasswd file. Its port is reachable only from the host in 2.5a.
- **Storage:** the dedicated NAS share, mounted by the host. The mount waits for the network at boot,
  to avoid the boot race already seen on another site machine.
- **One NAS account** writes the share. Its credential is in a root-only file on the host, and in the
  recovery record (§12).

**Three repositories,** each with its own REST user, encryption key and recovery copy (decisions
A5 and A7, approved):

| Repository | Holds | Written | By | Retention |
| --- | --- | --- | --- | --- |
| `/<computer>/ekklesia` | The data backups below | Nightly, on demand, and as each upgrade's restore point | The backup job, unattended | Pruned in attended maintenance |
| `/<computer>-anchors/ekklesia` | Copies of the checkpoint file (§14) | After each checkpoint | The anchors uploader, unattended | Never pruned |
| `/<computer>-keys/ekklesia` | The audit signing key, alone (§12) | When the key is created or rotated | **An operator, attended** | Never pruned |

Names never match restic's own folders (lab). The site node later adds other roles' repositories
under the same computer's path.

**One logical run, closed by a manifest** *(final review of #319)*.
- A run may hold **several correlated restic snapshots.** The streamed database dump is one
  (`--stdin-from-command` makes a snapshot of its own), and the files are another. Each is tagged
  with the run's identifier.
- **When every part has been written and checked,** the job writes the run's **completion manifest**
  last, as a small snapshot of its own, tagged with the run. It holds:
  - the run's identifier and kind (online, quiesced, or an upgrade's restore point);
  - each part's snapshot identifier, and what that part holds;
  - each part's checks;
  - the composition (§4), and the time it completed.
- **A run without a complete manifest is incomplete.** So is one whose manifest names a snapshot
  that is missing, or that doesn't match its part. **An incomplete run is never a restore source**
  (§15), and the next run reports it.

**What a data backup contains,** from an **allowlist**:
1. **The database:** `pg_dump` in custom format, as the **backup role**, over the database network's
   TLS. It is **streamed into restic** (`--stdin-from-command`, which restic 0.20.0's `--help`
   shows), so the dump is never written to disk in plaintext. It is checked by reading it back from
   the repository into `pg_restore --list`. Only the flag has been checked so far. Backing up,
   reading back, and restoring through pipes alone is to be proved in S6 and S8.
2. **Every bucket under the installation's prefix,** read through the S3 API by a **read-only storage
   identity** (lab: SeaweedFS's identity configuration). Today `object-storage.env` gives SeaweedFS
   one identity, the API's. The installer instead writes an identity file holding two: the API's,
   unchanged, and the backup's, limited to `Read` and `List`.
3. **Module storage,** read-only.
4. **Host configuration, named file by file** (the audit key's default directory sits inside the
   configuration directory, so a directory-wide rule would take it):
   - the instance's env files, including their secrets, encrypted with everything else;
   - `deploy/.env`, the proxy files, the TLS material, and the installation record;
   - under M1, the mail document (§10). A proof restore leaves it out (§15).

**So the data repository holds every installation secret:** the superuser's, the owner's and the
sealer's database credentials, the storage keys, the identity secret, and mail's. Key R and the share
together yield all of them, which is why R is kept off the host and printed twice (§12).

**Never included,** enforced by the allowlist and a test that fails if any could be:
- the audit directory and the audit signing key (ADR 0080, ADR 0081 §9: "never kept with database
  backups"). The key has its own repository;
- the directory reserved for 2.5b's keys.

**Plaintext on the way** *(review of #319)*. Objects are fetched into a staging directory, which
restic then reads:
- **Where:** created fresh for each run, inside the instance's data directory. Never under `/tmp`, a
  shared temporary directory, or the NAS mount. Owned by root, mode 700.
- **Protected like the live data:** its storage is reported by §16, as the live objects' storage is,
  so staging is never less protected than what it copies.
- **Removed** when the run ends, whether it succeeded or not. A directory a crashed run left is
  removed when the next run starts, and that run reports it.
- **The weekly check** keeps its disposable PostgreSQL's data in the same kind of directory, and
  removes it afterwards.
- **A restore** stages what it reads from the repository the same way, on the target machine: the
  dump is streamed into `pg_restore`, never written to disk, and objects pass through a staging
  directory there, which §16's report covers too.

**Consistency** *(review of #319)*:
- **Online backups** run while the installation serves: nightly, and on demand.
  - The dump is one consistent snapshot of the database.
  - The objects, module storage and configuration are copied after it, not at the same instant. An
    object deleted in between can be named by a restored row and be missing. One created in between
    can be present without its row.
  - Which rows refer to which objects is each module's own business, so Core cannot list such
    mismatches generically. A restore from an online backup says so.
- **A quiesced backup** stops every writer first, as §5's step 4 does, so every part comes from one
  state: `backup --quiesced`, and every upgrade's restore point. It costs a short outage, during
  which displays fall back (ADR 0043).

**When, and checked how:**
- nightly, from a host timer the installer installs, and before every upgrade (§5);
- after each run, `restic check` on the repository's structure;
- each week, the newest dump is restored into a disposable PostgreSQL in §10.3's order, and the
  migration plan against it must show nothing pending.

**Failure** never stops Ekklesia. The job writes its result to a status file. Doctor gains
`backup.recent`: a warning when no successful, checked backup is newer than its limit, or when a run
left a staging directory behind.

**Retention and pruning.** The server is append-only for every user (lab), so nothing that holds an
unattended credential can delete. **Pruning is an attended maintenance command** with the recovery
key (§12), against the repository directly on the share. That is the server-independent path the lab
proved for reading; whether it also prunes is to be proved in the backup slice. This departs from
"the site node prunes with its own credentials" only until the site node exists (§17).

### 12. Credentials: unattended, and independently retained

| Credential | Kind | Kept | Can | Cannot |
| --- | --- | --- | --- | --- |
| REST user `<computer>`, and its password | Unattended | A root-only file on the host | Add to `/<computer>/*` | Delete or change anything (append-only); reach another user's path |
| REST user `<computer>-anchors` | Unattended | A separate root-only file | Add to the anchors repository | As above |
| Data repository key **U** | Unattended | A root-only file | Write **and read** the data repository (lab: every key reads) | Delete, through the server |
| Anchors repository key **U′** | Unattended | A separate root-only file | Write and read the anchors repository | As above |
| Data repository key **R** | **Recovery** | Off the host only: the printed recovery record, two copies | Read and restore; attended maintenance | Is never written to the host |
| Anchors repository key **R′** | **Recovery** | As R | As R, for anchors | As R |
| NAS account | Unattended on the host (the mount); recovery copy in the record | Both | Read and write the share | — |
| Backup database role | Unattended | The backup job's env file | Read every table (`pg_read_all_data`) | Write |
| Read-only storage identity | Unattended | The backup job's env file | List and read objects | Write or delete (lab) |
| REST user `<computer>-keys` | **Attended only** | Never on the host: the recovery record | Add to the keys repository, when an operator types it | — |
| Keys repository key **K** | **Attended only** | The recovery record | Write and read the keys repository | Is never stored on the host |

**The signing key's backup is attended** *(review of #319)*. No recurring job and no unattended
credential are involved:
- **When the installer creates the signing key,** it also creates the keys repository, its REST user
  and K. It backs the key up once, and prints K in the recovery record.
- **When the key is rotated** (ADR 0080 A8, once implemented), **or replaced after a compromise**
  (§15), an operator backs up the new key the same way, typing the credential from the record.
- **It is separate from the data and anchors repositories:** its own path, REST user, encryption key
  and recovery copy.

**How a recovery key is made:**
1. The installer generates it in memory and shows it once.
2. The operator types back a checksum.
3. Only then is it added to the repository (`key add`, which the append-only server allows).
4. Its identifier, never its value, goes into the installation record.

Interrupted before step 3, it is thrown away and made again. A key in the repository that the record
doesn't name is reported, and removing it is attended maintenance.

**Rotation and re-keying** belong to compromise recovery (§15).

**A stated limit:** every key unlocks the repository's one master key. Someone who has already read
it keeps the ability to decrypt that repository. Full re-keying is a new repository, and the
procedure says so.

**The recovery record** is printed with **two copies kept apart**. It holds:
- the share's location, and the credential of the share's own account (never the NAS's
  administrator);
- the repository paths;
- R and R′;
- the keys repository's REST credential and K;
- the date.

**One record therefore unlocks everything:** the data with every installation secret, the anchors,
and the signing key. That is why it is printed twice and kept off the host. Splitting it into two
records kept apart, data and anchors in one and the keys repository in the other, is part of
decision B3.

It is separate from 2.5b's recovery kit (ADR 0081 §4), and may later share its envelope, as ADR 0081
allows its own items to. The site master key of the maintainer's design (§17) later wraps the
per-computer keys; R and R′ are its 2.5a stand-in.

### 13. Deletion protection, and losing the whole control server

**What append-only protects.** A client holding an unattended credential cannot delete or change
earlier backups through the service (lab).

**What it does not.** The host runs the server and mounts the share read-write, so **root on that
host can delete the share's contents directly.** Protection against that must come from the NAS:
- **NAS-side snapshots** of the share: taken and kept by the NAS on its own schedule, and not
  deletable with the share's account;
- **an offsite copy that keeps versions,** so a deletion on the share isn't simply copied over.

**What is known about the NAS** *(review of #319: investigated early, read-only, slice S0)*. So far,
this rests on **one third-party test** of the first installation's NAS family (2026). It was
published by a vendor of backup software, it doesn't state the model or software version
consistently, it shows no attempt to delete a snapshot, and **nothing in it is confirmed on the
actual unit.** S0 confirms the model and software version first, then each point below. The
specifics are recorded with the maintainer, not in this public repository. The test reported:
- **Snapshots** are taken per shared drive, only once enabled, on a schedule from hourly to monthly,
  with up to a few hundred kept.
- **The share's own account** could neither see nor reach them, though deleting one with it wasn't
  shown.
- **The lock is weak.** It is manual and per snapshot, and the NAS's administrator can remove it. It
  stops automatic expiry, not a malicious administrator.
- **Silent failure.** When the drive fills, snapshot creation can fail without an alert.
- **Whole-drive rollback.** Restoring a snapshot rolls back the whole drive.
- **The offsite copy is not established.** Whether it keeps versions, and what it does with a
  deletion, couldn't be found: the vendor's own pages refused automated reading. The rest of S0 is
  the maintainer's read-only look at the NAS's settings.

**So the design requires:**
- **snapshots enabled on the backup share,** with a schedule and retention (decision B4) longer than
  a deletion could go unnoticed;
- **the NAS's administrator credential** never on the host, and never in the recovery record, which
  holds only the share's account;
- **room to spare, or a quota, on the share,** so filling it can't quietly stop snapshots. Since an
  alert may not come, an operator also checks the newest snapshot's age;
- **a plan for whole-drive rollback.** Rolling back a snapshot takes the anchors repository back too.
  Anchors made since that snapshot are recovered from the offsite copy, if it keeps them, or counted
  as lost;
- **the offsite copy's version behaviour confirmed before S11** (decision B2).

The investigation changes no live share or setting. A deletion test, if wanted, runs only on a
dedicated scratch share, with the maintainer's authorization.

The installation record keeps the operator's confirmation of the NAS-side protection, and its date.
Doctor reports it as **reported, never verified**.

An alternative is a backup server on the NAS itself, if it can run one (decision B8). That would
make the share unreachable from the host.

**After losing the control server** (disaster recovery, §15):
1. Install a fresh machine's base (Docker), then `ekklesia-install restore` in **takeover** mode
   (§15).
2. Reach the repositories without the lost server: mount the share read-only with the NAS
   credential from the recovery record, and read with R and R′ directly, with `--no-lock` (lab).
3. Restore Ekklesia (§15).
4. Change the share account's password on the NAS, which fences the lost host (§15). Then set up a
   new backup service on the new host, with new unattended credentials, and keys added with R and
   R′.
5. Then, from Stage 2.6, the site node and the other services, in the maintainer's recorded order.

### 14. Off-host anchors, independent of database backups

The audit worker already writes a signed checkpoint file. An **anchors uploader**, a one-shot
container holding only the anchors credential, copies it to the anchors repository:
- the audit directory is mounted **read-only** into it;
- it runs within minutes of a new checkpoint (decision B4 for the interval);
- each copy is one snapshot, and nothing in the repository is ever pruned.

| | Data backups | Anchors | Shared or separate |
| --- | --- | --- | --- |
| Backup service, NAS share, host | The same | The same | **Shared** |
| Repository | `/<computer>/ekklesia` | `/<computer>-anchors/ekklesia` | Separate |
| REST user and unattended key | `<computer>`, U | `<computer>-anchors`, U′ | Separate |
| Recovery key | R | R′ | Separate |
| Schedule | Nightly, and before upgrades | After each checkpoint | Separate |
| Retention | Pruned in maintenance | Never pruned | Separate |
| On restore | Restored into the installation | **Never restored into the audit directory.** Read only as evidence, by `audit:verify --anchors` | Separate |

The signing key's repository is a third one, separate from both (§11, §12).

**Which ADR 0080 row this earns.**
- **"An off-host copy … kept apart from database backups":**
  - **Independent of the database:** yes. It is never in a database backup, and never restored with
    one.
  - **Independent of the host:** only "if the host cannot rewrite the destination", that is, only
    through §13's NAS-side protection.
- **Doctor's `audit.anchors`** reports off-host copies made through sequence *N* at time *T*, as
  reported by the uploader. It calls them independent of the host only when §13's confirmation is
  recorded, and even then says *reported*. Verification happens at restore and in drills.
- **Printed references** (`audit:checkpoint --print`) stay available.

### 15. Restore, and the three recovery scenarios

**Every restore starts isolated** *(review of #319)*.
- **The restored installation's services** first run as proof mode does (below): on internal
  networks with no outbound route, mail off, the backup and anchors credentials not enabled, and not
  on the live hostname. They leave isolation only when verification passes, and only in takeover or
  in-place mode.
- **The restore tool reads the repositories before any restored service starts.** On the target
  machine, the installer mounts the backup share **read-only** and reads with `--no-lock` (the lab's
  path), with the recovery keys from the record. It unmounts the share before the restored services
  start. The mount's credential is a read-only NAS account, if S0 finds the NAS offers one (decision
  B3). Otherwise it is the share's account, mounted read-only.

**The steps,** in `database-trust-boundaries.md` §10.3's order:
0. **choose a complete run:** its manifest is present, and every snapshot it names exists and
   matches. The installer refuses anything else as a source *(final review of #319)*;
1. provision the roles;
2. restore the dump as the owner role (`--no-owner --no-privileges`), into an empty UTF-8 database;
3. provision again;
4. restore the objects and module storage. In takeover and in-place modes, outside compromise
   recovery, restore the signing key from the keys repository (attended, decision A7). **Proof mode
   never starts a signer with the live key:** its audit worker runs in its documented no-key mode,
   writing unsigned checkpoints, and the keys repository's copy is proved only by computing its
   fingerprint and comparing it with the recorded `ekklesia-audit-key-v1` line;
5. start. After a restore onto another PostgreSQL cluster, the sealer re-baselines by itself. On the
   same cluster (in place), only the anchors show the restore (`security-audit.md`, *Restores*);
6. run `audit:verify` with **every anchor in the anchors repository**, read as evidence, and run
   Doctor;
7. classify the result (below);
8. **only for an expected truncation,** acknowledge it (`audit:acknowledge-gap --reason
   restored-from-backup`, in the `audit` service);
9. Doctor reports `READY`. Only then may the restore leave isolation.

**Expected truncation, and everything else** *(review of #319)*:

| Finding | What it means | What happens |
| --- | --- | --- |
| *Verified* through the restored head | The anchors reach no further than the backup | Proceed |
| *Truncated* after the restored head, where the anchors **agree with every link the database still has** | The restore lost what was written after the backup: expected | Acknowledge (step 8), then proceed |
| An *unanchored tail* | Links after the newest anchor | Reported; proceed |
| *Rewritten*: an anchor or the checkpoint file **disagrees** with the database at or before its head | The restored history isn't the history the anchors saw | **Stop.** It stays isolated |
| A signature that **fails against a trusted key** | Forged or damaged evidence | **Stop** |
| Any other `audit.integrity` failure, a changed protection, or a gap in the middle | Unexplained | **Stop** |
| Any other Doctor failure | — | **Stop** |

**A stopped restore** needs an investigation the installer can't do. The installer never offers an
acknowledgement for it and never promotes the restore. **The exits:**
- restore a different backup whose history agrees with the anchors;
- or, when the investigation can't resolve it, the maintainer decides what happens, outside the
  installer. The installation is then never reported `READY` while the finding stands.

**A Core change this needs** (slice S8a):
- **Today**, an acknowledged restore gap turns the `audit.checkpoints` findings it covers, **rewritten
  ones included**, from failures into warnings. It does the same for a checkpoint file that disagrees
  with the database (`core/src/diagnostics/security-audit-checks.ts`).
- **Two effects of an acknowledgement are separated:**
  - **The worker's resumption is unchanged.** ADR 0080 §6 has an operator acknowledge any restore
    finding, and the audit worker resumes checkpointing only once one exists. That stays, so new
    evidence is never lost.
  - **Doctor's verdict narrows.** An acknowledgement downgrades only an expected truncation, to a
    warning. A rewrite, a disagreement, an invalid signature or an integrity failure stays a
    **failure**, acknowledged or not, and Doctor shows it as acknowledged but unresolved.
- `audit:acknowledge-gap` refuses `--reason restored-from-backup` for a disagreement. It still accepts
  `investigated` or `other`, so the worker can resume.
- **Existing installations:** an acknowledged truncation stays a warning. An acknowledged
  disagreement turns back into a failure on upgrade, by design, and the release notes say so. The
  worker keeps running either way.
- ADR 0080 §6 is amended so, on acceptance.

**What step 6 normally finds.**
- **After an online backup:** anchors upload within minutes of each checkpoint, so they are almost
  always ahead of the restored database. That is the expected truncation.
- **After a quiesced restore point** (§5): the anchors stop at its head, so it normally verifies with
  no gap.

**Three modes:**
- **Proof mode** proves the second-machine requirement while the original stays live, so it must not
  act as the original:
  - no outbound network, and mail off: the mail document is not restored;
  - the restored backup and anchors credentials are **not** enabled, so the proof never uploads to
    the live repositories;
  - not on the live hostname, and no display is pointed at it;
  - the restored data is real, so the machine is wiped afterwards, and the record says when.
- **Takeover mode** makes a verified restore the live installation on another host, in a planned
  migration, disaster recovery or compromise recovery (below).
- **In-place mode** is an upgrade's rollback past its boundary (§5), on the same host:
  - the installation's data is replaced by the restore point. The current database is kept under
    another name until the restored one is verified, then removed, with the operator's confirmation;
  - its hostname and credentials stay, because nothing was compromised;
  - backups and anchors carry on.

**Three scenarios** *(review of #319)*:

| | **Planned migration** | **Disaster recovery** | **Compromise recovery** |
| --- | --- | --- | --- |
| When | Moving to another host. The old one is healthy and trusted | The host is lost or broken, with no sign of compromise | The host, or a credential on it, is suspected or known to be compromised, from a time *T* |
| The data restored | A **quiesced** backup taken at cutover, so nothing is lost | The newest backup that verifies | A backup from **before *T***, established by the NAS, not by restic (below) |
| The old host | Fenced before cutover | Fenced. Never back on the network until `fence` has run on it, off the network | Never back on the network. Reimaged, its disks kept as evidence if wanted |
| The backup service | Set up on the new host, with new REST credentials and unattended keys. The old host's keys are removed in maintenance | The same | The same, and **new repositories** (below) |
| Installation secrets | Kept, restored with the configuration | Kept | **All rotated** (below) |
| Sessions | Kept | As they were in the backup | **All revoked** (below) |
| Signing key | Restored from the keys repository | Restored from the keys repository | **Replaced** (below) |
| Audit | Normally verifies with no gap, the backup being quiesced | Expected truncation, acknowledged | Checkpoints and anchors after *T* are not trusted (below) |

**Fencing.** In 2.5a, the backup service runs on the same host as Ekklesia, and that host holds the
share account's credential. So removing REST users fences nothing; **the share is fenced on the
NAS.**
- **In every scenario,** the maintainer changes the share account's password on the NAS. The new host
  mounts the share with the new password.
- **A password change doesn't end a connection already open** *(final review of #319)*. So the
  maintainer also, on the NAS, **ends every authenticated connection the old host holds** to the
  share, for example by disconnecting its sessions or restarting the file service. Then the old host
  can no longer write the share, through its own backup service or directly.
- **It must not keep serving, or reaching, anything of the installation's.** Unless `fence` has shut
  it down (below), it is cut off from the network: its switch port or address is blocked. Any ingress
  it holds goes away or moves: the DNS name, a tunnel connector, and in compromise recovery its TLS
  certificate for the name, which is revoked.
- **If the old host is reachable,** `fence` stops every service of the instance, removes its timers,
  and marks its installation record *fenced*, so the installer refuses to start it again.
- **The hostname** moves to the new host.
- **A returning old host** can then neither reach the share nor serve on the name. Its own chain
  never reaches the anchors repository.
- **A fenced host's data** is wiped only by the operator, after the new installation is accepted.

**"Before *T*" comes from the NAS, not from restic.** A restic snapshot's time is set by the client,
and the compromised host held unattended keys that can add snapshots. So in compromise recovery:
- the share is rolled back to, or read from, the NAS's newest snapshot taken **before *T***;
- the offsite copy's versions from before *T* are used if the NAS's snapshot can't be read.

The NAS finding is that reading a snapshot rolls back the whole drive. That is acceptable here,
because everything after *T* is untrusted. S0 asks whether a snapshot can be read without a rollback.

**Compromise recovery adds these steps:**
- **Rotate every installation secret,** because the data repository holds them all (§11):
  - the identity secret;
  - the database passwords, re-provisioned;
  - the storage keys;
  - the mail credentials, at the relay;
  - module secrets, at their services;
  - the tunnel token;
  - the private CA and its certificates;
  - the backup service's passwords;
  - **the NAS share account's password,** on the NAS.
- **Invalidate every session.**
  - A host command deletes every session and every outstanding verification and reset token, and
    records that in the audit (slice S12). That alone ends every session.
  - The identity secret is Better Auth's signing secret, so rotating it should also invalidate every
    signed cookie. That, and what else depends on it, is to be proved in S12.
  - Everyone signs in again.
- **Make new repositories.**
  - Any unattended key on the host unlocks its repository's master key, and changing the key can't
    revoke that (§12).
  - So new data and anchors repositories are made, with new unattended and recovery keys, and a new
    recovery record is printed.
  - The old repositories are kept read-only for recovery until their retention ends, treated as
    readable by the attacker.
- **Replace the exposed signing key.**
  - A new key is created and backed up, attended.
  - The old key's suspected exposure from *T* is recorded, by an attended marker: **the necessary part
    of ADR 0080 A8, built in S12** (decision C2, option (a)). `audit:verify` and Doctor apply it.
  - Checkpoints and anchors after *T* that were signed on, or uploaded from, the compromised host are
    not trusted. ADR 0080 §6 already says completeness "cannot be established" after a suspected key
    compromise.
  - **What counts as before *T* rests on independently retained evidence** *(final review of #319)*.
    A checkpoint signed by the suspect key is trusted only where it matches an anchor whose
    existence before *T* is shown by something the key's holder couldn't write:
    - the NAS's snapshot from before *T*;
    - the offsite copy's version from before *T*;
    - a printed reference, or an export a reviewer kept.

    **The checkpoint's own timestamp never decides it.** Anyone holding the key can sign a
    checkpoint with any time in it.
  - **How the worker and Doctor behave** with a new key over the old key's checkpoints is
    established in S12.
- **Deal with exposed password hashes and unauthorized Account changes** *(final review of #319)*.
  - **Hashes:** the attacker could read the database, so every Account's password hash is treated as
    exposed, the backup from before *T* included. **Every password credential is invalidated,** by a
    host command in S12 that is recorded in the audit, and each Account sets a new password through
    reset. The policy applies (ADR 0101). The same reset ends any session that a cracked password
    could have opened.
  - **Account review:** restoring from before *T* undoes database changes made after it. The
    operator then reviews every Account, role assignment, grant and permission record against the
    audit, which is verified by the independent evidence above. Anything changed without
    authorization before *T* is undone, and each Account's sign-in methods are checked.
  - In the single-human operational deployment, that is the owner's own Account. The procedure is
    the same for any number of Accounts.
- **K and R** are kept off the host, so they are exposed only if they were typed on the host after
  *T*. If they were, the keys repository is made again too, and a new record printed.

### 16. Encryption requirements, and the storage-encryption check

**The existing encryption requirements stay** *(review of #319)*:
- browsers reach the proxy over publicly trusted TLS;
- the API reaches PostgreSQL with `verify-full`, and object storage over HTTPS (ADR 0018, ADR 0044);
- backups are encrypted by restic before they leave the host, and the backup service speaks TLS. The
  offsite copy only ever holds restic's ciphertext;
- mail goes over certificate-verified TLS (§10);
- ADR 0081's encryption stays dormant until 2.5b's activation.

This ADR relaxes none of them.

**The check, per location.** The installer runs it on the host, where block devices are visible (a
container can't see them). It reports each location on its own, never one verdict for the machine:

| Location | Why it matters |
| --- | --- |
| Docker's data root (the PostgreSQL and object-storage volumes) | The live database and objects |
| The instance's configuration directory | Every installation secret, and the TLS keys |
| The instance's data directory | Module storage, the audit directory, the mail document, and backup staging (§11) |
| The audit signing key's directory | The key |
| Swap | Anything in memory, plaintext included, can be written there |
| The backup share | Reported *cannot be confirmed from this host*. Its contents are restic's ciphertext either way |

**The results:**
- each location is:
  - **confirmed,** either **detected** (the host sees an encryption layer under it, such as dm-crypt)
    or **independently verified** (encryption at the storage layer or the hypervisor that the host
    can't see, verified outside the machine by the operator and recorded with how and by whom);
  - **not encrypted;**
  - or **cannot be confirmed:** neither of those, as with a network file system, or a virtual disk
    whose encryption hasn't been verified.

  Swap that is off counts as confirmed;
- **mixed configurations are reported as they are,** location by location, with the weakest local
  result as the summary;
- the results and their date go into the installation record, and Doctor's `storage.encryption` lists
  each location.

**It never fails the installation.** It reports, and the installer imposes no requirement.
**Decision C1 (approved):** the maintainer's operational deployment requires **confirmed** encryption
at every relevant local location, detected or independently verified, before it is used. No
particular technology is mandated. That is that deployment's gate, checked in S11, not a rule in the
installer for every installation. 2.5b records the results for activation.

### 17. What the future fleet infrastructure takes over

| In 2.5a | Later, under the Devices ADR (Stage 2.6 onward) |
| --- | --- |
| The backup service in its own Compose project, run by the host | A role on the control server's fleet agent, unchanged in format |
| REST users and keys made by the installer | Made by the site node at a computer's approval, sent over the agent's connection |
| R and R′ in a printed record | Wrapped by the site master key, kept off the box |
| The signing key's repository, written attended | Stays attended. The site master key may later wrap K |
| Pruning as attended maintenance | By the site node's own credential, through a path the computers can't use: a separate server instance without `--append-only`, or direct access |
| The host timer running the backup job | The Ekklesia role's declared backups, run by the fleet agent |
| `ekklesia-install upgrade` | The Ekklesia role's update, which may call the same steps |

**Kept compatible:** restic's repository format, the REST protocol, the `<computer>` path layout, the
allowlisted backup set, and the installation record.

**Not built in 2.5a:** any agent, any site-node API, Settings → Devices, any LAN-facing backup
endpoint, and any automatic rebuild.

### 18. Boundaries this ADR does not move

- **Private and single-human,** as #303 approved: no public ingress for the interim installation, no
  enrollment or governance, operational data only, reviewed first-party modules only.
- **Every Stage 2.5b requirement stays as written:**
  - the root key and recovery kit, with two recorded copies;
  - the audit signing key's fingerprint in the kit;
  - the key-set backup with the destroyed-key ledger;
  - the backup inventory, external-backup declarations, erasure verification and drills;
  - browser enrollment and governance;
  - activation, and its prerequisites.

  2.5a's tooling is built so 2.5b extends it.
- **Migrations stay explicit.** Nothing in Ekklesia writes module storage. The API never applies a
  migration and never holds the owner credential.
- **Converting or adopting an existing installation** stays the documented manual procedure.

## A first installation, described generically

The first installation the maintainer intends (#303) uses:
- private mode, behind the site's own name resolution, on a host shared with other site services;
- the site's NAS share for backups, which the NAS copies offsite;
- a second machine for the proof restore.

Its hostnames, addresses, NAS and machines are recorded with the maintainer, not in this public
repository.

## Implementation slices

Each is its own pull request, reviewed, with the stated test. None is started, and each needs the
maintainer's go-ahead.

| Slice | Delivers | Needs first | Accepted when | Tested by | Needs authorization to run for real |
| --- | --- | --- | --- | --- | --- |
| **S0** NAS investigation *(review of #319)* | §13's open questions | — | The answers are recorded with the maintainer. First, the model and software version. Then: the snapshot schedule and retention; whether the share's account can reach or delete snapshots; the lock; alerts; what happens when the drive fills; whether a snapshot can be read without rolling back the whole drive; whether a read-only account can be given the share; and the offsite copy's versions and deletions. Nothing live is changed. | The maintainer, reading the NAS's settings and documentation | Reading settings: the maintainer's. Any test: only on a scratch share, with authorization |
| **P3** | ADR 0084 P3, migration-runner safety | — | Its own acceptance (`database-trust-boundaries.md` §11) | Its own tests | — |
| **Fixes** | #235 (Doctor sees members of Ekklesia roles), #285 (pending migrations not read as tampering), #219 (a missing sealer row reported), #292 (API start failures name the module), #289 (SeaweedFS after a restart), #299 (CI's sweeper finds restore and TLS suites) | — | Each issue's own criteria | Each issue's tests | — |
| **S8a** Restore classification *(review of #319)* | §15's Core change | — | An acknowledgement covers only an expected truncation. Rewritten findings, a disagreeing checkpoint file, invalid signatures and integrity failures stay failures, acknowledged or not. `audit:acknowledge-gap` refuses a disagreement. | Unit and integration, with a restore fixture for each row of §15's table | — |
| **S1** Fresh install | §3, §5's install, re-run and discard, §6 | P3, #235, #292, #299 | From an empty machine, an answers file reaches Doctor `READY` with every role check passing. A re-run changes nothing. Killing it at each step and re-running converges. Discard refuses once an owner exists. | A CI job running the installer on a disposable Docker host, with fault injection | — |
| **S2** Composition and first use | §4, §8 | S1 | A tag that doesn't match its release branch or train manifest is refused. The composition is recorded. A module installs by digest. The owner is created, and the breach-check answer is written. | CI, against a disposable release server (as `test:release-automation` does) | — |
| **S3** Proxy and TLS | §7 | S1 | Each of the four paths, and private mode, reach `READY`. A public path is refused in private mode. A hostname another installation uses is refused. | The deploy smokes, run by the installer | DNS-01 against the real provider |
| **S4** Identity and branding | §9, and ADR 0046 as revised | — | Name and logo set in Settings appear without a restart. With no name, no person-facing screen names the product. A hostile SVG is refused. The password policy uses the name. Changes are audited. | Unit, integration, the shell's tests, a browser pass | — |
| **S5** Mail in the Dashboard | §10, M1 with its hardening | S1 (the mail directory) | Settings → Email configures, tests and changes mail without a restart. No database write can change where mail goes. Doctor and the API derive the same configuration. Host-configured mail shows read-only. The directory and document modes are enforced, and the API refuses to start otherwise. A crash mid-update leaves the old or the new document. Plaintext SMTP is refused. The password appears in no response, log, error, audit record or Doctor output. The API's writable mounts are exactly `/tmp` and the mail directory. | Unit and integration, with a stub relay, plus a test over the Compose files | — |
| **S6** Backups | §11, §12 | S1 (the backup role) | A run produces allowlisted, checked snapshots, closed by a completion manifest; a run killed before its manifest is reported incomplete. The dump never touches disk. Staging is created, protected and removed, including after a crash. Excluded paths can't be added. Recovery keys need confirmation. The keys repository is written attended only, when the key is created. Failures warn in Doctor. Attended pruning works against the share directly. A quiesced backup stops and restarts every writer. | CI: a stub backup service, the repositories, and a weekly-check run | The real NAS share |
| **S7** Anchors | §14 | S6 | Each new checkpoint reaches the anchors repository. After a restore, `audit:verify` with them reports the expected *truncated* range, and *Verified* when nothing was checkpointed after the backup. Doctor says *reported*, never more. | CI | — |
| **S8** Restore | §15's steps, modes and isolation, and §13's path | S6, S7, S8a, #219 | Only a complete run is accepted as a source. Restores start isolated, and leave isolation only after classification passes. Each row of §15's table is tested: *verified* and *expected truncation* proceed; *rewritten*, *invalid signature* and other integrity failures stop. Proof mode uploads and mails nothing. In-place restores the restore point. Reading works without the server. The signing key comes back from the keys repository. | CI, two disposable stacks | The second machine |
| **S9** Upgrade and rollback | §5 | S6, S8, #285 | An upgrade across real migrations succeeds. Its restore point is taken quiesced, after the final checkpoint's anchor, and before provisioning. **Rollback before step 6 (provisioning)** restarts the old image on an unchanged database. **From step 6 on,** rollback restores the restore point in place. A run interrupted at each step resumes, or rolls back, as §5 says. | CI, between two release builds | — |
| **S10** Storage encryption | §16 | S1 | Each location is reported on its own, with each of the three results. A mixed configuration is reported as mixed. | Unit, on fixtures, and a run on the CI host | — |
| **S12** Recovery procedures *(review of #319)* | §15's three scenarios: `fence`, `rotate`, the host command that revokes every session and token, the host command that invalidates every password credential, new repositories, the signing key's replacement, and ADR 0080 A8's necessary part (decision C2, approved) | S8 | Each scenario runs end to end on disposable stacks. A planned migration loses nothing. Disaster recovery acknowledges only an expected truncation. Compromise recovery leaves every session ended, every password credential invalidated, and new repositories, and each old credential is tested and fails. Fencing ends the old host's open share connections. A suspect key's checkpoints count only where independently retained evidence shows them before *T*; a forged early timestamp is tested and refused. The identity secret's rotation is shown to invalidate signed cookies. The worker's and Doctor's behaviour with a replaced key is established. | CI | Running one for real: yes |
| **S11** Exit proof | The criteria below, on real machines | S0–S10, S12; decision C1's gate | Every criterion below, recorded | The operator, with evidence on #303 | **Yes, all of it** |

**Order.**
- S0 starts first, alongside P3, #235 and #299. S8a can come at any time.
- S1, then S2.
- S3, S4 and S5 can run in parallel once S1 is in.
- S6, S7, S8, S9 and S12 follow in that order. S10 can come at any time after S1.
- S11 comes last.

At most two of these are open at once, for the CI runner. *(Withdrawn by
[0106](0106-dependencies-decide-order-not-a-pull-request-limit.md).)*

## Acceptance criteria for Stage 2.5a

Each maps to a ROADMAP exit criterion:
1. **A fresh installation** follows only the documentation and the installer, and reaches Doctor
   `READY`. Re-running it is safe. An interrupted run recovers.
2. **Secrets** are generated, never printed except the recovery record, and never in arguments, the
   answers file, logs or the installation record.
3. **The database, storage and migrations** reach a known-good state under separate owner, runtime,
   sealer and backup roles, with P3's guards in place.
4. **The initial owner** is created through the host bootstrap under task 24a's policy. The installer
   asks the breach-check question, off unless chosen.
5. **The church's name, basic branding and mail** are configured in the Dashboard after sign-in,
   within §9 and §10's boundaries.
6. **Encrypted backups** reach the off-host destination. Recovery credentials are kept off the host.
   NAS-side protection is investigated (S0), confirmed and recorded.
7. **Off-host anchors** exist, apart from database backups. A restore is checked against them. Only an
   expected truncation is acknowledged; anything else stops the restore, which stays isolated.
8. **A restore is proven onto a different machine,** in proof mode.
9. **Existing proxy and tunnel setups** are not forced into one model. Private mode works.
10. **Health is verifiable through one supported diagnostic path:** Doctor, with `backup.recent`,
    `audit.anchors` and `storage.encryption`.
11. **Every upgrade takes a quiesced, consistent restore point** before provisioning or migrations.
12. **Planned migration, disaster recovery and compromise recovery** are documented and tested.
    Compromise recovery leaves no old credential, session or key trusted.
13. **Storage encryption is reported location by location.** The maintainer's operational
    deployment meets decision C1: every relevant local location confirmed, detected or independently
    verified.

## Owner decisions

**Approved on independent review, 2026-11-30, and still approved:**
- **A1.** ADR 0046 revised in place, and accepted with this ADR.
- **A2.** 2.5a's branding: the name, one logo, and the show or hide choices.
- **A3.** Mail option M1, with §10's hardening.
- **A4.** "Pinned release composition" as §4 reads it.
- **A5.** Per-role repositories, separate anchor credentials, and attended pruning.
- **A6.** The host-side shell orchestrator.
- **A7.** The audit signing key kept through its own independently encrypted repository, backed up
  attended.

**Approved at final review, 2026-11-30:**
- **C1.** Confirmed encryption of every relevant local storage location is required for the
  maintainer's operational deployment. Independently verified storage-layer or hypervisor encryption
  qualifies, and dm-crypt is not mandated. It is the deployment's gate, not a universal installer
  restriction (§16).
- **C2, option (a).** The necessary part of ADR 0080 A8 is implemented in S12: the attended marker of
  a key's suspected exposure from *T*, applied by `audit:verify` and Doctor on independently retained
  evidence, and the worker's and Doctor's behaviour with a replaced key (§15).

**These can wait for their slice:**
- **B1** (S2): build the image on the shared host with limits, or elsewhere, then load it by digest.
- **B2** (S0, S11): the offsite copy's version and deletion behaviour, and whether the NAS's snapshot
  protection is enough.
- **B3** (S0, S6):
  - who keeps the share account's credential;
  - whether restores use a read-only NAS account, if the NAS offers one;
  - whether the recovery record is split into two, kept apart;
  - where the copies live.
- **B4** (S0, S6, S7): the snapshot, backup and retention schedules, and the anchor upload interval.
- **B5** (S1): CPU and memory limits on the shared host.
- **B6** (S1, S3): whether an existing installation shares the host, the hostnames, and the site's
  existing reverse proxy.
- **B7** (S11): which second machine.
- **B8** (S6): a backup server on the NAS itself, if it can run one.
- **B9** (S5): whether host-configured mail is retired later.

## Alternatives considered

- **Back up straight to the NAS share from the host, with no backup service.** Rejected: no
  append-only boundary, so any job could delete history, and no path the site node can take over.
- **A different backup tool** (Borg, or pgBackRest for the database only). Not chosen: the
  maintainer chose restic REST for the whole site. pgBackRest covers only the database.
- **The SMTP password in PostgreSQL before activation.** Rejected for ADR 0029's reason.
- **A host helper for every Dashboard setting (M2 generalised).** Not chosen for 2.5a: it is a
  privileged component taking input from the API, and the fleet agent's desired-settings model is the
  right place for that later.
- **Writing the installer now in the fleet agent's language.** Not chosen: a second toolchain before
  the agent exists. The steps it orchestrates move over unchanged (§17).
- **One repository and credential for data and anchors.** Rejected: §14's independence needs
  separate repositories, credentials, schedules and retention.
- **Including the audit directory in backups.** Rejected by ADR 0080 and ADR 0081 §9.
- **Rendering branding into the page.** Rejected: it breaks the page's fixed `ETag` model and DESIGN's
  run-time editing.
- **A recurring job backing up the signing key.** Rejected on review: the key changes only when it is
  created or rotated, and a job would need an unattended credential for the keys repository.
- **Letting an acknowledgement cover any restore finding.** Rejected on review: it would turn
  integrity failures into `READY`.
- **An online backup as an upgrade's restore point.** Rejected on review: its parts don't come from
  one state.

## Consequences

- An installation can be created, upgraded, rolled back, backed up and restored by one supported
  command. The reference deployment's manual steps remain its documented content and its CI tests.
- The API gains one writable host path, for mail's document, under M1. That is a recorded exception
  to the read-only posture.
- The church's name becomes a password-policy context source. A failure to read it fails password
  setting closed, as ADR 0101 §10 already requires.
- ADR 0080's off-host anchor exists for the first time. How independent of the host it is depends on
  the NAS, and every report says so.
- A compromised host can still read its own backups, and can delete them unless the NAS protects them.
  Both limits are stated, not hidden.
- An upgrade costs a short outage while every writer is quiesced for its restore point.
- Compromise recovery is heavy by design: every secret rotated, everyone signed out, new repositories,
  and a new signing key.
- Restores stay isolated until verified, and the installer can't promote a restore whose audit shows
  anything but an expected truncation.

## Documents to update on acceptance

- **The Stage 2 implementation plan:**
  - §5's audit row (anchors in 2.5a);
  - its database-roles row (P3 decided);
  - its identity row: "Settings General, Branding (owner-only today)" is inaccurate. Neither is
    built; `SettingsPages.tsx` shows placeholders;
  - §7's P3 and anchors risks, resolved.
- **The workspace ROADMAP:**
  - Stage 2.5's table and *Keys, backups, and recovery*, for anchors;
  - *First-run setup*, for mail's boundary.
- **`database-trust-boundaries.md` §11 P5:** split into its 2.5a and 2.5b parts.
- **ADR 0037, 0044 and 0080:** status and cross-references, as listed in this ADR's header, including
  ADR 0080 §6's narrower acknowledgement. ADR 0046 is revised in this pull request.
- **`deploy/README.md`** (the installer, backups, restore, recovery), **`security-audit.md`** (anchors,
  and what an acknowledgement covers),
  **`email.md`**, and **`identity.md`** (the church's name).

## Deferred

- Everything in Stage 2.5b.
- The fleet agent and site node, Settings → Devices, and LAN-facing backup endpoints.
- Publishing the platform image (ADR 0044, ADR 0048), and signed releases.
- Theme editing, logo variants, an app icon, and email templates.
- DESIGN §12.2's module installer in the Dashboard.
- Converting or adopting existing installations through the installer.
- Multi-host and high-availability deployment.
