# 0103: Ekklesia makes, verifies, carries and restores encrypted backups; the installation operator secures and keeps the storage

- Status: **Accepted** (2026-12-01).
  - **Proposed** in PR #323, recording the maintainer's decisions of 2026-12-01.
  - **Architecture approved** on review the same day, with corrections now made:
    - S0 includes the maintainer's read-only inspection of the storage;
    - known absent protections are told apart from unverified ones (§3);
    - secure transport to network-mounted storage is kept, as encrypted SMB (§1, §4);
    - S0 is complete for planning purposes (§6).
  - **Corrected on final review:** the scheduled snapshots were confirmed on the storage's existing
    shared drives, not on the future backup share. Deletion protection against a compromised backup
    host stays unverified, and scheduled snapshots are not counted as deletion protection (§3, §6).
  - **Accepted** at the maintainer's approval.
  - **Amended by [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md)** (2026-12-25;
    §1, §3: the free space on the backup place, as the server's own mount reports it, is read when it is
    set up).
  - **Amended by [0179](0179-a-copy-outside-the-building-follows-through-the-day.md)** (2026-12-31), once it is
    built: Ekklesia can also keep a copy outside the building itself, and verifies that it is there (§1, §3). How long
    its provider keeps things stays the operator's to confirm.
- Date: 2026-12-01
- Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md):
  - §11's backup storage;
  - §13, its requirements of the NAS and its S0 findings;
  - §14's off-host anchors, and how their independence is reported;
  - §15's storage-side steps, which are the operator's;
  - §16's encryption requirements, which gain the network mount's transport;
  - the S0, S6, S7 and S11 slice rows;
  - acceptance criteria 1, 6 and 10;
  - owner decisions B2, B3, B4 and B8;
  - two lines of *Consequences*.

  §7 lists each change. Nothing in 0102 is implemented, so no code changes.
- Leaves unchanged: [0080](0080-security-audit.md)'s anchor table ("independent of the host … if the
  host cannot rewrite the destination"). This ADR says how that condition is reported.
- Related: [0044](0044-self-hosted-reference-deployment.md),
  [0081](0081-encryption-keys-deletion-and-retention.md), and #303.

## Context

ADR 0102 made Ekklesia responsible for things only the storage under its backups can do:
- **What §13 requires of the NAS:**
  - snapshots of the backup share, with a schedule and retention;
  - room to spare or a quota;
  - a versioned offsite copy, confirmed before the exit proof.
- **Who must look:** slice S0 investigates the first installation's NAS.
- **What exit needs:** acceptance criterion 6 says that protection is "investigated (S0), confirmed
  and recorded".

Ekklesia can see little of this. The backup host cannot inspect the storage's snapshots, retention,
redundancy, offsite copy or alerts. A requirement written around one storage product would tie the
installer to it.

S0 combined public research with the maintainer's read-only inspection of the storage's console
(§6). The maintainer judged the existing storage sufficient for the interim deployment to proceed with
development. That deployment's storage is temporary: the cloud deployment of Stage 3 replaces it.

## Decision

### 1. Who is responsible for what

| Ekklesia | The installation operator |
| --- | --- |
| **Encrypted backup creation:** restic encrypts every backup before it leaves the host; the allowlisted backup set; completion manifests; quiesced restore points (0102 §11) | **External storage security:** who and what can reach the storage, its administrator credential, and its physical security |
| **Integrity verification:** `restic check` after each run; the weekly restore of the newest dump; completion manifests; verification against anchors at restore; the proof restore (0102 §11, §15) | **Deletion protection:** that backups survive a deletion or rewrite made with anything the Ekklesia host holds |
| **Secure transport:** the backup service's TLS from its own CA; authenticated, append-only REST users; only ciphertext leaves the host; and a network-mounted destination mounted with encryption required by the client (in the first installation, SMB 3 with encryption) (0102 §11, §16) | **Redundancy:** that one failed disk or device doesn't lose the backups |
| **Recovery tooling:** restore, its modes, isolation and classification; reading repositories without the backup service; recovery and fencing procedures (0102 §15) | **Offsite retention:** a copy outside the building, keeping earlier versions long enough that a deletion is not simply copied over |
| **Reporting backup health:** Doctor's `backup.recent`, `audit.anchors`, `storage.encryption`, and `backup.storage` (§3) | **Capacity:** room for the backups, with headroom so the storage's own protections keep working |
| **Never holding the storage's administrator credential:** Ekklesia never asks for it, stores it, or puts it in the recovery record (0102 §12, §13) | **Infrastructure monitoring:** being told when the storage, its protections or its offsite copy fail |

**What is Ekklesia's, and what isn't:**
- **The backup service itself** (restic's REST server, in its own Compose project on the host) is
  Ekklesia's. The installer sets it up and keeps it append-only.
- **The host's mount of a network destination** is Ekklesia's too: the installer configures it, with
  the share account's credential in a root-only file (0102 §12).
- **The storage behind the mount,** and everything it does on its own, is the operator's.

### 2. Properties, never products

- **What Ekklesia states:** the properties an operator's storage should provide (§1's right column).
  It never states a vendor's settings, model or product. It never requires a quota, a redundancy
  level, a snapshot feature or a notification system.
- **What its tooling depends on:** neither the installer nor Doctor depends on a particular storage.
  The backup destination is a directory the operator provides off the host. In the first
  installation, that is a NAS share mounted over encrypted SMB.
- **Operator documentation** may give generic examples of meeting a property, such as "snapshots the
  backup's account cannot delete" or "an offsite copy that keeps versions". Neither the installer nor
  Doctor requires them.

### 3. Verified, operator-confirmed, known absent, unverified

Every protection Doctor reports carries one of four states. A state says **who established what**.
It is separate from Doctor's pass, warning or failure (§4).

| State | Meaning | Examples |
| --- | --- | --- |
| **Verified** | Ekklesia tested it itself | The repository decrypts and checks; the newest dump restores; a run's manifest matches its snapshots; the backup service's TLS and append-only configuration; the network mount's encryption, read from the live mount |
| **Operator-confirmed** | The operator recorded that it is in place. Ekklesia has not checked it, and says so | Disk redundancy, available capacity, an automated offsite copy |
| **Known absent** | The operator recorded that it is not in place | No quota on the backup's shared drive; notifications not set up for the storage |
| **Unverified** | Neither confirmed nor known absent | The offsite copy's version retention, until someone confirms it |

- **What can be verified:** only what Ekklesia can test from its own side. Every protection in §1's
  operator column is operator-confirmed, known absent or unverified, never verified. Ekklesia adds no
  probe into the storage.
- **What a record holds:** each operator record says which protection, by whom, when, and a note, such
  as a retention period or "exists, behaviour untested".
- **A record confirms only what it names, for the backup's own storage.**
  - Deletion protection is confirmed only when the operator records that the backups survive a
    deletion or rewrite made with anything the Ekklesia host holds.
  - Scheduled snapshots alone are not that: they may not cover the backup share, and their schedule
    says nothing about who can remove them.
- **Where records are kept:** in the installation record, with their dates. Doctor shows each date. A
  record doesn't expire; the operator replaces it when the storage changes.
- **`backup.storage` (new, in S6)** lists the network mount's transport and each of §1's operator
  protections, with its state.
- **`storage.encryption` (0102 §16) keeps its results, and maps them to these states:**
  - *detected* is verified;
  - *independently verified* is operator-confirmed;
  - *cannot be confirmed* is unverified;
  - *not encrypted* is a finding in its own right.

  Decision C1's gate is unchanged: every relevant local location detected or independently verified.

### 4. What warns, and what still blocks

**Classified by who observes the problem.** A gap in the operator's infrastructure, which Ekklesia
cannot observe, is a warning. A problem Ekklesia observes itself keeps the severity 0102 gave it.
Encryption stays mandatory.

| Finding | Severity |
| --- | --- |
| An operator protection is known absent, or unverified (`backup.storage`) | **Warning,** naming which of the two. Never a failure, and never a universal installation blocker |
| An operator protection is operator-confirmed | Pass, labelled *operator-confirmed* |
| A network-mounted destination without encryption required by the client | **Refused** by the installer, which configures no such mount. **A failure** in `backup.storage` if one is found. This is Ekklesia's own transport, not the operator's storage |
| No successful, checked backup is newer than its limit; a run left staging behind (`backup.recent`) | **Warning,** as 0102 §11 says. A failed check, an incomplete run or a failed weekly restore means the run is not a successful backup |
| An incomplete run, or one that doesn't match its manifest | **Never a restore source** (0102 §11, §15) |
| A restore whose audit shows anything but an expected truncation | **Stops the restore,** which stays isolated (0102 §15) |
| An audit integrity failure | **Failure,** as today |

**`READY` in 0102's acceptance criteria** is met by Doctor's `ready`, or by `ready-with-warnings` when
every warning is one this section classifies as the operator's.

**Preserved, unchanged:**
- **Mandatory encryption:** 0102 §16's list, which this ADR relaxes in nothing, and extends with the
  network mount's transport. A backup cannot be made unencrypted. The backup service speaks TLS. C1
  stays the maintainer's deployment gate.
- **Backup verification:** checks after every run, the weekly restore, manifests, and the proof
  restore onto a second machine.
- **Audit integrity:** anchors, restore classification, isolation, and 0080's verification.
- **Every 2.5b activation requirement:** the backup inventory, external-backup declarations, erasure
  verification and drills, as written. The record in §3 is what 2.5b's external-backup declarations
  extend. This ADR decides nothing about which records activation requires.

### 5. Anchors and recovery

- **Anchors are never reported as independent of the host.**
  - `audit.anchors` and `audit:verify` call an off-host copy independent of the database.
  - Its independence of the host is reported with the deletion protection's state: operator-confirmed
    (and its date), known absent, or unverified. It is never shown as "independent of the host"
    without that qualifier.
  - 0102 §14 said "reported, never verified". This is the same rule, in §3's terms.
- **"Before *T*" in compromise recovery still rests on independently retained evidence** (0102 §15,
  final clarification 2).
  - The storage's snapshot from before *T*, and the offsite copy's version from before *T*, are the
    operator's evidence. Ekklesia uses them when the operator provides them, and states their state.
  - Without them, only printed references (`audit:checkpoint --print`) and exports a reviewer kept
    remain.
  - Checkpoints after the newest such evidence are untrusted. That is stricter, never weaker.
- **Fencing's storage-side steps are the operator's** (0102 §15, final clarification 3), as they
  already were:
  - changing the share account's password;
  - ending the old host's open connections to the storage.

  Ekklesia's procedure lists them, and its `fence` command does the host side. The new installation's
  record notes the storage-side steps as operator-confirmed when the operator records them done. S12's
  acceptance, against a disposable share in CI, is unchanged.

### 6. S0: complete for planning purposes

**S0 is complete for planning purposes, and gates no remaining slice.** It combined public research
with the maintainer's read-only inspection of the storage's console. Nothing live was changed. The
specifics, including the products, are recorded with the maintainer, not in this public repository.

**Confirmed by the maintainer's inspection (operator-confirmed):**
- a view-only console role exists;
- scheduled snapshots exist on the storage's existing shared drives. The future backup share doesn't
  exist yet, so none is scheduled for it, and none of this is deletion protection for it;
- the storage has disk redundancy that survives one failed disk;
- capacity is available;
- an automated offsite copy to a cloud drive runs.

**Present, not yet tested:**
- read-only permissions for a share exist. How a read-only mount behaves over SMB has not been
  tested.

**Known absent:**
- quotas on shared drives. Only personal drives have them.

**Available, not set up:**
- notifications of the storage's own problems can be configured through its alarm system, and could
  be relayed through the site's home-automation service. No notification setting was changed.

**Unverified:**
- the offsite copy's version retention, and what it does with a deletion.

**From public research, consistent with the above and not tested on the unit:**
- the storage's snapshots aren't exposed through the file-sharing protocol, and the share's account
  cannot reach them;
- restoring one means rolling back the whole shared drive, or downloading single files through the
  storage's console;
- their lock is manual, and the storage's administrator can remove it;
- creating one can fail without an alert when the drive fills.

**The maintainer's decision (2026-12-01).** The existing storage is sufficient for the interim
operational deployment to proceed with development.

**Remaining limitations of the interim deployment,** each reported with its state, none blocking:

| Limitation | State in `backup.storage` | What follows |
| --- | --- | --- |
| Root on the backup host can delete the share's contents | Deletion protection against a compromised backup host: **unverified** | Until the operator confirms it for the backup share itself, a compromised backup host could delete the backups. Snapshots on other shared drives don't change that, and a snapshot's lock doesn't stop the storage's administrator |
| No quota on the backup's shared drive, so filling it can stop snapshots silently | Capacity: operator-confirmed; quota: known absent | The operator watches free space and the newest snapshot's age |
| Notifications aren't set up for the storage | Monitoring: known absent | As above, until the operator sets them up |
| Restoring a snapshot rolls back the whole shared drive | — | Anchors made since that snapshot come from the offsite copy if it keeps them, or are counted lost (0102 §13) |
| The offsite copy's versions, and its handling of deletions | Offsite retention: unverified | Until confirmed, it may simply copy a deletion |
| A read-only share permission exists, but its behaviour over SMB is untested | — | Restores mount the share read-only with the share's own account until a read-only account is tested (0102 §15) |

**No storage-specific engineering for the interim deployment.** No slice, probe or integration is
built for this storage, and none of its settings becomes an Ekklesia requirement. It will be replaced
by the cloud deployment of Stage 3. The restic repositories, their keys and the recovery record move
with it unchanged.

### 7. What changes in ADR 0102

| 0102 | Now |
| --- | --- |
| §11, *Storage: the dedicated NAS share* | The backup destination is a directory the operator provides off the host. In the first installation, a NAS share mounted over SMB 3 with encryption required by the client. The boot-ordering rule for its mount stays |
| §13, *So the design requires* | These become the operator's responsibilities (§1), documented as guidance. Ekklesia records their states and reports them (§3). The storage administrator's credential is still never on the host or in the recovery record: that rule is Ekklesia's own |
| §13, *What is known about the NAS* | Superseded by §6's findings |
| §13, *Doctor reports it as reported, never verified* | Reported by `backup.storage` with §3's states |
| §14, *independent of the host only through §13's NAS-side protection* | As §5: reported with its state, never as plain host independence |
| §15, *a read-only NAS account, if S0 finds the NAS offers one (decision B3)* | The operator's option. Restores mount read-only either way |
| §15's storage-side fencing and "before *T*" | The operator's steps and evidence (§5), unchanged in substance |
| §16, *The existing encryption requirements stay* | Also: a network-mounted backup destination is mounted with encryption required by the client (§1, §4) |
| Slice **S0** | Complete for planning purposes (§6). It gates no remaining slice |
| Slice **S6** | Also delivers `backup.storage`, the encrypted mount, and the operator's records (§3) |
| Slice **S7** | `audit.anchors` reports the host-independence state (§5) |
| Slice **S11** (exit proof) | Operator protections are recorded with their states. A known absent or unverified one is a warning and does not fail the exit proof |
| Acceptance criterion **1** | `READY` as §4 defines it |
| Acceptance criterion **6** | "Encrypted, verified backups reach the operator's off-host destination over an encrypted transport. Recovery credentials are kept off the host. The operator's storage protections are recorded, each with its state (§3), and reported by Doctor." |
| Acceptance criterion **10** | Doctor's checks include `backup.storage` |
| Decision **B2** | The operator's. For the interim deployment, decided: sufficient to proceed (§6), with offsite retention unverified until confirmed |
| Decision **B3** | Who keeps the share account's credential, a split recovery record, and where its copies live stay decisions. A read-only storage account is the operator's option, once its behaviour is tested |
| Decision **B4** | The storage's snapshot schedule is the operator's. The backup schedule, the retention of the data repository, and the anchor upload interval stay decisions |
| Decision **B8** | A backup server run on the storage itself is the operator's choice. No slice builds one |
| *Consequences:* "How independent of the host it is depends on the NAS, and every report says so" | "…depends on the operator's storage, and every report gives its state" |
| *Consequences:* "can delete them unless the NAS protects them" | "…unless the operator's storage protects them" |

### 8. Boundaries this ADR does not move

- 0102 §18 in full: the private, single-human deployment, and every Stage 2.5b requirement.
- The second-machine restore requirement, and the proof restore.
- Restic REST, its repositories, credentials, append-only service and attended pruning (0102 §11,
  §12, decisions A5 and A7).
- **Nothing is authorized by this ADR:** no implementation, release, deployment or slice. S1 is not
  started.

## Alternatives considered

- **Keep requiring the NAS's protections from Ekklesia (0102 §13 as written).** Rejected: Ekklesia
  cannot observe them, and the requirement ties the installer to one kind of storage.
- **Probe the storage from the host** (for example, try to delete a snapshot with the share's
  account). Rejected: it reaches into infrastructure Ekklesia does not own, and depends on vendor
  behaviour. Any such test stays the operator's, on a scratch share, with authorization (0102 §13).
- **Fail Doctor when an operator protection is known absent or unverified.** Rejected: it would block
  every installation whose storage Ekklesia cannot see. Failures stay reserved for what Ekklesia
  observes, its own encryption included, and for activation.
- **Treat an operator confirmation as verified.** Rejected: Doctor would then claim to verify
  protections outside Ekklesia's control.
- **One "unverified" state for everything not confirmed.** Rejected on review: an operator who knows
  a protection is missing should be able to say so, and Doctor should report it as missing, not as
  unknown.

## Consequences

- The installer and Doctor work with any storage the operator provides. Choosing and maintaining
  that storage's protections is plainly the operator's job. Doctor says, protection by protection,
  whether it is verified, confirmed, known to be missing, or unknown.
- An installation can reach `ready-with-warnings` with missing or unconfirmed storage protections. It
  is not blocked, and the warnings name what is missing or unknown.
- Encryption, backup verification, audit integrity and 2.5b's activation requirements are at least
  as strict as before. Network-mounted storage gains a required encrypted transport.
- The interim deployment proceeds on the existing storage, with its limitations recorded and
  reported. No effort goes into storage that Stage 3 replaces.
