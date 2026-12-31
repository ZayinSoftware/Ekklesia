# 0107: Dashboard mail: one owner-held settings file, changed through a recorded transition, sent only when the records confirm it

- Status: **Accepted** (2026-12-06), at the maintainer's approval of the pull request that records
  ADR 0102 slice S5 as complete. Proposed on 2026-12-04 in the pull request for slice S5a (PR #82).
  - **Implemented** by ADR 0102's slice S5, complete on 2026-12-05, each part with `main`'s CI
    passing at its merge: S5a, Core (PR #82, merged as `c63f114`); S5b, the API (PR #83, merged
    as `63a0d51`); S5c, Settings → Email (PR #103, merged as `16e8f58`). 0102's status links the
    runs.
  - It records the maintainer's S5 decisions of 2026-12-04: D1, D2, D4, D5 and D6 as recommended,
    the transition protocol (D3) with the maintainer's corrections, D7 option A and D8 option A, each
    with the maintainer's implementation requirements, and the three-pull-request structure (S5a
    Core, S5b the API, S5c Settings → Email).
  - **Amended by [0165](0165-the-sign-in-is-asked-for-again-before-critical-changes.md)
    (2026-12-29), once it is built:** changing or removing the mail server asks for the sign-in again.
  - **Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built:** a
    sender's name that names another church counts as a new church name, and two keyholders agree to it.
- Date: 2026-12-04
- Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md) §10 (M1's hardening): the
  mail directory holds up to three named entries, not one (§2 below); an empty, uninitialized
  directory starts the API with Dashboard mail off (§2); and Compose may create that one directory
  (§2).
- Amends [0037](0037-host-provided-outbound-email.md): Dashboard-configured mail is held to outbound
  address rules and connects through a socket Core opens and checks (§4); every exchange, host or
  Dashboard, has one overall deadline that closes the connection (§4).
- Uses [0080](0080-security-audit.md) §3 and §5: two new administrative actions, appended with
  idempotency keys (§3).
- Leaves unchanged: 0102 §10's choice of M1, its redaction and transport rules, and its "one source per
  installation" rule; [0029](0029-module-configuration-and-secrets.md)'s rule that no secret is kept in
  PostgreSQL.

## Context

ADR 0102 §10 chose option M1: the owner sets mail up in Settings → Email, and the relay, port,
security mode, username, password, sender and greeting name live together in one file in a dedicated
host directory, never in PostgreSQL, so a database-only writer can't change where mail goes.

M1 needs a change to that file to be recorded in the security audit (`settings.mail.update`), and a
send to use only settings that were actually saved through Settings → Email. A file and a database
can't change in one transaction. A crash between them, a restore of one without the other, or a
replaced database must never leave a configuration usable that the records don't confirm, and must
never invent a record for something that didn't happen.

The relay is chosen by the owner, in a browser. The API process can reach the installation's own
database and object storage. Without rules, a relay name could point Core at them.

## Decision

### 1. Where mail is set up, and which settings win (D1, D4, D5)

- **Settings → Email** (D1): the page's id `email` is reserved; Settings orders General, Branding,
  Email. Owner only.
- **The server's settings win** (D4). When `EKKLESIA_SMTP_HOST` is set, mail is host-configured and
  Settings shows it as managed on the server, with no form. Otherwise, when the deployment names
  Dashboard mail's directory (`EKKLESIA_MAIL_DIR`), mail is Dashboard-configured. The two are never
  merged.
- **Host-configured mail stays supported,** with no deprecation (D5). It is the trusted,
  operator-controlled alternative: the operator chose the relay on the server, so §4's address rules
  don't apply to it.
- When the owner saves no sender name, a message goes with the installation's name, when that is a
  valid display name; otherwise, or when it can't be read, with the address alone. A name never fails
  a send.

### 2. The directory and its files (D2, D8)

`<state directory>/mail` on the host, mounted at `/var/lib/ekklesia/mail`: read-write into `api`,
read-only into `migrate` (Doctor), into nothing else. It is the API's one writable host path.

- The directory is owned by the image's user (uid 1000), mode 700. It may hold only:
  - `mail.json`: the settings and their **revision**, the random id of the change that wrote them;
  - `mail.json.pending`: one staged change (§3);
  - `.mail.json.next`: the temporary file of an atomic write.
- Each is a regular file owned by that user, mode 600, with one link, at most 16 KiB. Opened without
  following links and checked on the open descriptor before a byte is read. Parsed strictly: an
  unknown field or a value the mail validator refuses makes the file invalid. `plaintext` is refused
  in every environment.
- **Unsafe files are a fault.** A wrong owner or mode, an unexpected entry, a link, a non-regular file,
  more than one link, or an unreadable directory stops the API from starting, with a fixed line naming
  the fault's code and never the path or content. Doctor fails the same way, whichever source is in
  use.
- **Uninitialized** (D8): an *empty* directory that isn't yet owned by that user with mode 700 is
  not a fault. It is what Compose creates on an upgrade that skipped the installer. The API starts with
  Dashboard mail off, Doctor names the state as not set up, and host-configured mail is unaffected.
  The moment the directory holds anything, every owner and mode rule applies.
- **Compose** creates the host directory when it is missing (`create_host_path: true`), the one host
  directory it may create. Neither Compose nor the API ever changes an existing directory's owner or
  mode.
- **The installer** creates it, or gives that owner and mode to one that is empty. It refuses one
  that holds anything and has the wrong owner or mode, and never changes it: it may hold credentials.
  Nothing on the directory's path may be a symbolic link, and `EKKLESIA_MAIL_DIR` must be an
  absolute, normalized path.
- **Startup removes `.mail.json.next`** after its checks, and nothing else (D2): a write removes its
  own temporary file when it fails, so a leftover is this process's own, from a crash.

### 3. The transition protocol (D3)

**The gate.** A Dashboard configuration is usable only when all of these hold, checked afresh for
every message and every probe, with nothing cached:

1. no `mail.json.pending` exists;
2. `mail.json` exists and is valid;
3. the newest **applied** result in this database (`settings.mail.update.result`, outcome
   `succeeded`) names the change whose id is `mail.json`'s revision, and that change is not a clear;
4. that change's **intent** (`settings.mail.update`) is recorded.

Intent alone is never enough, and a change whose result is abandoned can never satisfy 3. A
replaced or restored database, or restored files, therefore authorize nothing their records don't
confirm. There is no cache to survive a restore or a transition. A partial index serves 3.

**A change,** under one lock in the API process:

1. **Check** the directory, that nothing is pending, and the revision the owner read.
2. **Stage** `mail.json.pending`: a new random change id, the revision it replaces, its kind
   (`configure`, `update`, `clear`, or `confirm`), and the complete target settings, or none for a
   clear. From here Dashboard mail is off.
3. **Intent.** In one transaction: append the intent, keyed by the change id; read the transaction's
   id and, when PostgreSQL reports it, the database's identity (system identifier, timeline, database
   oid); save both into the pending file; COMMIT.
4. **Settle.** A clean COMMIT settles it. Any other ending, including an error after COMMIT was sent,
   is settled by reconciliation from the records.
5. **Apply.** Write `mail.json` atomically at the target (the change id becomes its revision), or
   remove it for a clear.
6. **Result.** Append `settings.mail.update.result`, keyed by the change id, in its own transaction.
7. **Resolve.** Remove the pending file.

**Durable records.** Both transactions set `synchronous_commit` on, and a change is refused,
before anything is appended, when the database runs with `fsync` off.

**Reconciliation,** at startup, after any unclear ending, and on a backing-off retry while anything
waits. Every record is keyed by the change id, so the audit's unique idempotency index holds one
intent and one result per change. A second run, or one after an interrupted run, finds what the
first recorded and follows it: it can never write a contradictory result.

| The records and files | Reconciliation |
| --- | --- |
| A result is recorded | It is the outcome. The pending file is removed; the gate then judges `mail.json` as always |
| The intent is recorded; `mail.json` is at the revision it replaces | Apply, record the applied result, resolve |
| The intent is recorded; `mail.json` is at the target | Record the applied result, resolve |
| The intent is recorded; `mail.json` is at neither | **Unresolved** |
| No intent; no transaction id was saved | COMMIT was never sent: record it abandoned (`intent-not-committed`), resolve |
| No intent; the saved identity matches this database, and PostgreSQL reports the id aborted | Record it abandoned (`intent-not-committed`), resolve |
| No intent; PostgreSQL reports it in progress | Wait, and retry |
| No intent; anything else: committed without a visible record, no status (an old id), an id this database never issued, no identity saved, or another database's identity | **Unresolved** |
| No intent; `mail.json` is already at the target | **Unresolved** |
| The pending file can't be read | **Unresolved** |

- **Only the record proves a commit.** `pg_xact_status()` is supporting evidence: it is asked only when
  the identity saved with the id is this database's, and it can only prove an abort or ask for a wait.
  An elapsed timeout is never taken as an abort.
- **Unresolved** keeps Dashboard mail off. It never blocks the API, Settings, or the recovery control:
  the owner may **discard** the change, which records its result `failed` with reason `discarded`. A
  discarded change never authorizes anything. Whatever result is recorded first stands.
- **Faults and unresolved changes are different.** Unsafe files stop the API (§2). Everything else,
  a pending, waiting, unresolved, invalid or unconfirmed state included, starts the API with Dashboard
  mail off and Settings available.
- **An inconsistent restore.** When files and database are restored from different moments, or the
  database is replaced, `mail.json`'s revision doesn't match the newest applied change, and the
  settings are shown **unconfirmed**: kept, never used, until the owner reviews and saves them. That
  save is a change of kind `confirm`.
- **One API process.** The lock is in-process. More than one API process sharing the directory is
  unsupported for Dashboard mail in 2.5a, as the reference deployment runs one. A send waits up to 5
  seconds for this process's own transition, then fails closed.

**The records** carry the change id, the revision replaced, the kind, whether the password was set,
cleared or kept, and which fields changed. Never a host, port, address, username, password, or
anything derived from them. Recovery appends with the system as actor and the intent as cause.

**Retention.** The newest applied `settings.mail.update.result` and the intent it names are the
evidence that authorizes the active configuration. Audit retention (Stage 2's retention work) must
keep them for as long as they are the newest applied change, so pruning history can never turn
email off. Until retention exists, nothing is pruned.

### 4. Outbound restrictions for Dashboard mail (D7)

These are **application-level outbound restrictions, not network isolation**. They apply to
Dashboard-configured mail only.

- **Resolution.** Core resolves the relay's name itself, every address, with a 5-second bound.
- **Validation.** Every address is checked before any is used; if any is refused, the name is
  refused. IPv4, IPv6 and IPv4-mapped IPv6 are judged consistently: a mapped, NAT64 or 6to4 address by
  the IPv4 address inside it. Refused: unspecified, loopback, link-local, multicast, reserved (240/4,
  broadcast included), site-local `fec0::/10`, and the deprecated IPv4-compatible `::/96`.
- **The installation's internal networks are refused,** derived from trusted deployment configuration,
  not assumed Docker subnets: the database host (`DATABASE_URL`), the object-storage endpoint's host
  (`S3_ENDPOINT`), each resolved, and every subnet of this process's own interfaces that holds one of
  them. In the reference deployment that is the `data` and `storage` networks, and the proxy overlay's
  `edge` network, which object storage joins. A name that can't be resolved fails closed.
- **Allowed:** private LAN relays, `100.64.0.0/10`, the egress network's gateway, public addresses,
  and any port, so legitimate private relays and nonstandard ports keep working.
- **The exact address.** Core opens the socket to the checked address, confirms the peer is that
  address, and hands the connected socket to Nodemailer, which therefore never resolves the name
  again and has no fallback of its own. Core's own fallback to another resolved address is
  checked the same way. TLS still verifies the certificate against the configured name, sent as
  SNI, with TLS 1.2 at least.
- **The deadline.** One 45-second deadline for each exchange destroys the socket when it fires, so a
  timed-out send can't continue in the background. Host-configured mail gets the same deadline.
- **What the gateway reaches.** The egress network's gateway is the host itself, so anything on the
  host listening on all addresses or on that bridge is reachable from the API: the proxy's published
  ports, SSH, a host's own mail relay (a legitimate use), and the backup service if it is bound beyond
  loopback. The data and storage networks aren't. A relay that isn't SMTP fails the exchange, and the
  owner learns only the test message's result (§5), which still tells an open port from a closed one;
  the owner-only route and its limit of 3 an hour bound that. Operators who need more bind host
  services to loopback or firewall the bridge.

### 5. Test messages (D6; built in S5b)

- Owner only, to the owner's own verified address, with a fixed subject and body.
- At most 3 an hour, checked before any connection. The limit is per process and resets when the API
  restarts.
- An attempt and its result are two audit records linked by a random attempt id, each appended
  through the settings' own durable append (§3), so a test message is refused, with nothing sent,
  when PostgreSQL can't make its record durable. The result is `accepted` (the mail server took the
  message), `rejected`, `not-sent` (no connection was made) or `unknown` (connected, then failed or
  timed out). `accepted` is not delivery: the mail server can still bounce, filter or drop the
  message, so the API and the Dashboard say it was accepted and ask the owner to check the inbox,
  never that it arrived. An interrupted send stays an attempt with no result: an unknown outcome,
  never invented as a failure, and never retried.
- A Dashboard test is bound to the settings revision the gate authorized before the attempt was
  recorded; the attempt names it, and the send uses exactly that revision or nothing. If the
  settings changed in between, the result is `not-sent` with `MAIL_SETTINGS_CHANGED`.

### 6. Backups, restores and storage encryption

- **S6 (backups):** the backup allowlist names `mail/mail.json` only. `mail.json.pending` and
  `.mail.json.next` never enter it. A quiesced backup refuses, or waits for, an unsettled transition,
  so a backup never captures an unresolved configuration as a complete one.
- **S8 (restores):** a proof-mode restore can never send email. An inconsistent restore is handled by
  §3's gate: the settings are unconfirmed until the owner saves them.
- **S10 (storage encryption):** the inspection includes the mail directory and any mount nested in
  it.

### 7. Doctor

`outbound-email.configuration` reads Dashboard mail through the API's own store, read-only: it never
reconciles or removes anything. It names the source, the fault or the state (not set up, not
configured, pending, invalid, unconfirmed, or unchecked when the database can't be asked), a
temporary file in progress or left behind, and a refused relay address by its kind. Only usable
settings are probed, through the same transport and address rules a send uses, sending nothing.

## Consequences

- A database-only writer still can't change where mail goes. The records only allow or refuse the
  file's settings, which only Settings → Email writes: forged or deleted records can turn Dashboard
  mail off, or back on with settings the owner saved, never point it anywhere else.
- Every Dashboard mail message costs a directory inspection, one file read and one indexed query.
- Upgrading needs nothing from the operator: an upgrade that skipped the installer starts with the
  directory uninitialized and host-configured mail unchanged.
- An ambiguous transition needs the owner: Dashboard mail stays off until they discard it and save
  again. That is deliberate: no outcome is guessed.

## Alternatives considered

- **Trusting the file alone,** as M1's first description read: a restored or edited file would be
  sent with no record of the change. Rejected.
- **Trusting `pg_xact_status()` as the outcome:** it returns NULL for old ids, and ids are
  cluster-specific, so a restored or replaced database could confirm a change it never saw. It is
  evidence only.
- **Caching the authorization in the process:** it could survive a database replacement or a
  transition. Rejected; the gate is evaluated for every message.
- **Address rules by fixed Docker subnets:** they break on any deployment that chose other subnets,
  and miss networks the overlays add. Derived from the deployment's own settings instead.
