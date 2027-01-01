# 0081: Encryption, keys, deletion, retention, and legal hold

- Status: Accepted
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: §5, two keyholders agree to storing information readable. §8,
  they agree to end a hold that nobody else can confirm, to a shorter period for what exists, and to deleting a module's data or more
  people than a limit that grows with the church. A person's own request never waits.
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  §5, §9, §10 and §12: opening a value names a task and a person and is recorded, a drill brings entries back,
  nobody disposes of `safeguarding` records alone, and Core itself may search a declared field.
- Amended by [0156](0156-modules-say-what-they-know-about-people.md) (2026-12-28), once it is built: §1, §3, §5, §6 and §8: a
  field names its kind of information, which has the class and the permission, a record class says whom its records and files are about, and a
  link that is `sensitive` or `safeguarding` by itself no longer stands readable.
- Amended by [0157](0157-a-person-asks-once-and-every-module-answers.md) (2026-12-31), once it is built: §8, whoever erases a person, Core asks every module, for a whole person
  the time to think again is always 30 days, and a record class with the basis `legal` or `safeguarding` states its period in days; §9, what was
  stored readable is erased again after a restore, and counts as erased on the same proof as a key; §10, the person has the passphrase of their own
  copy.
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) (2026-12-30), once it is built: §9, a
  copy of the database's files counts as free of a destroyed key only when the key tables were written anew before it; when the
  ledger inside a restored database counts; and a legal hold keeps a backup only if it names it.
- Amended by [0169](0169-young-people-serve-by-name.md) (2026-12-30), once it is built: §8: who the guardian of a
  young person who serves is stands sealed, under a key of its own record.
- Amended by [0172](0172-a-printout-can-be-saved-as-an-open-pdf.md) (2026-12-30), once it is built: §10 and §12: a
  printout with ordinary information can be saved as a PDF without a passphrase, and isn't kept. Every other export
  stays as it is.
- Amended by [0179](0179-a-copy-outside-the-building-follows-through-the-day.md) §8 (2026-12-31), once it is built: §9, a copy outside the building
  that Ekklesia makes itself is in the backup inventory, and ends with its provider's trash.
- Date: 2026-11-10
- Tracking: issue #149 (Stage 2, decision A8)
- Builds on:
  - [0074](0074-account-and-person-boundary.md): an Account is a login identity, and a Person
    belongs to People
  - [0075](0075-account-contracts-for-modules.md): Account deletion, the event log, and
    re-baselining
  - [0077](0077-administrative-authority-without-a-permanent-owner.md): recovery, the installation
    identifier, the recovery kit
  - [0078](0078-protected-content-and-emergency-access.md): protection levels, protected buckets,
    and §8's cryptographic boundaries
  - [0080](0080-security-audit.md): the audit store, its signing key, anchors, and retention classes
  - [0030](0030-host-provided-module-object-storage.md) and
    [0031](0031-direct-object-delivery.md): host-provided object storage and delivery
  - [0050](0050-module-database-abi-v1.md): the module database ABI
- Amends:
  - [0029](0029-module-configuration-and-secrets.md): "there is no encryption at rest, and no key
    management" stays true until this ADR's first slice ships. Its rule that module configuration
    never persists a secret **is unchanged**: platform encryption is for personal and protected data, not a
    secret store.
  - [0078](0078-protected-content-and-emergency-access.md) §7a: a `sensitive` bucket encrypted by
    the platform is delivered only through controlled delivery, because a signed URL would hand the
    browser ciphertext (§6). ADR 0078's four permission levels are **unchanged**. This ADR adds a
    separate, field-level **data classification** beside them (§1).
  - [0079](0079-invitations-and-email-first-registration.md): invitation and pending-registration
    addresses are stored encrypted, as `personal` data (§1). Their retention is unchanged.
  - [0080](0080-security-audit.md): it sets retention for `protected` audit records, encrypts
    justifications and protected metadata, and owns the signing-key and pseudonymization-key
    lifecycles it deferred (§10).
- Leaves to later decisions:
  - People's Person, household, and relationship behaviour (Stage 4), which applies the rules here;
  - Chat's MLS design and device-key recovery (Stage 8), which §11 bounds but does not design;
  - giving and tax retention rules (a later giving module), which the retention framework of §8
    expresses;
  - the Stage 2.5 installer, backup, and restore tooling that §9 requires (decided by
    [0102](0102-stage-2-5a-installation-and-operational-setup.md); its §16 reports whether the host's
    storage is encrypted, which is separate from this ADR's encryption);
  - a hosted Ekklesia service and bring-your-own-key.
- Implementation: **not started.** The slices are at the end.

> **Update — see [ADR 0083](0083-two-phase-key-destruction-and-rules-before-activation.md).** §9's
> *Ordering* is replaced: key destruction is two-phase. The deletion's transaction marks the key
> destruction pending under the hold check; after it commits, a worker re-checks holds, appends the
> ledger entry, and erases the key; reconciliation finishes pending destructions. Restore safety is
> unchanged. It also records what waits for activation.

## Context

**What exists** (`main` at `eb09479`):

- **No encryption at rest, and no key management** (ADR 0029). PostgreSQL holds Better Auth's
  password hashes and session tokens, Core's hashed device credentials, and otherwise plaintext.
- **Module configuration never stores a secret.** Secret values come from the deployment, and the
  write API refuses them (ADR 0029).
- **Object storage** is S3-compatible and host-provided (ADR 0030), with credentials from the
  environment. Browsers fetch objects directly through signed URLs (ADR 0031). ADR 0078 adds bucket
  protection levels: `sensitive` buckets may still use 1-minute signed URLs, and `safeguarding` buckets
  use controlled delivery only.
- **Module migrations are SQL files** generated by Drizzle Kit (ADR 0008). Modules reach PostgreSQL
  through the module database ABI, which runs arbitrary SQL (ADR 0050).
- **Every module shares the API's process and database role** (`security.md`). A module can read every
  table, and can call anything in the process.
- **Account deletion** does not exist yet. ADR 0074 and ADR 0075 §5 decide what it removes, what it
  nulls, and that modules learn of it through events. It never deletes a Person or church-owned data.
- **The audit** (ADR 0080, not implemented) needs a signing key, a pseudonymization key, encrypted
  justifications, a legal-hold hook, and retention for protected records. It deferred all of these
  to A8.
- **End-to-end encryption** for Chat is a settled direction (roadmap Stage 8: MLS, no hidden readers).
  ADR 0078 §8 already states that no platform permission, role, recovery, emergency access, or
  appointment yields an end-to-end key.

**Assumptions this ADR must change or bound:**

1. **"No encryption at rest" in ADR 0029, `security.md`, and the README.** It becomes true only until
   the first slice ships. The secret-configuration rule must **not** be relaxed as a side effect, so
   this ADR says explicitly that it is unchanged.
2. **Signed URLs for `sensitive` buckets (ADR 0078 §7a).** If Ekklesia encrypts an object itself, a
   signed URL delivers ciphertext. A bucket must either be platform-encrypted with controlled
   delivery, or provider-encrypted with signed URLs (§6).
3. **SQL-only migrations (ADR 0008).** SQL cannot decrypt or re-encrypt without the key passing
   through the database, where it would reach query logs and `pg_stat_statements`. Moving or
   transforming encrypted values therefore needs a code step (§7).
4. **The audit chain hashes stored bytes (ADR 0080).** Re-encrypting an audit record would break its
   chain. Audit encryption must rotate by re-wrapping keys, never by re-encrypting records (§10).
5. **"Delete" in product language** (DESIGN.md §7.5) distinguishes deleted from purged, and leaves the
   windows open. Retention, legal hold, and backups mean some deletions cannot be immediate or total.
   The product must say so (§8).
6. **Shared process, shared role.** Encryption here protects data **at rest**: in database dumps,
   backups, object storage, and the hands of someone holding only `DATABASE_URL`. It does **not**
   protect data from code running inside the API process, or from the host's administrator. No
   interface may suggest otherwise.
7. **"Nonpublic information should be encrypted."** This is Ekklesia's original privacy principle.
   ADR 0078's permission levels classify **who may be authorized**, not how data is stored. Reading
   `internal` as "need not be encrypted" would leave personal contact information in plaintext,
   because a member directory is `internal`. Better Auth must also read an Account's sign-in address
   and name in plaintext, inside its own SQL. This ADR therefore separates data classification from
   permission levels, and states the identity fields that cannot be encrypted as explicit,
   risk-assessed exceptions (§1).

## Decision

### 1. What platform encryption is for, and what it is not

**Four separate things.** Each answers a different question, and none implies another:

| Layer | Question it answers | Who sets it | What it protects against |
| --- | --- | --- | --- |
| **Data classification** (this ADR) | What is this field, record, or object? | Its owner, per field, in the manifest | Nothing by itself. It decides the defaults of the other layers. |
| **Permission protection level** (ADR 0078) | Who may be authorized to read it, and through which procedures? | Its owner, per permission | Wrongful access **through the product** |
| **Application-level encryption** (this ADR, "platform encryption") | Is it ciphertext before it reaches PostgreSQL or object storage? | Core, from the data class | A leaked dump, backup, or bucket, and anyone holding only `DATABASE_URL` |
| **Database, disk, and storage-provider encryption** | Is the storage medium encrypted? | The host (Stage 2.5) | A stolen disk or storage medium only. Anyone who connects reads plaintext. |

A permission level never encrypts anything, and encryption never authorizes anyone.

**Platform encryption** is Ekklesia encrypting data with keys **the installation holds**, so the
church can always recover it. It protects data at rest:

| Threat | Not platform-encrypted: `public`, `operational`, and registered exceptions | Platform-encrypted: `personal`, `sensitive`, `safeguarding` | End-to-end encrypted (Stage 8) |
| --- | --- | --- | --- |
| A stolen or leaked **database backup** | Exposed | **Protected**: its keys are not in the database | Protected |
| A leaked **bucket** or object-storage account | Exposed (provider encryption helps only against stolen disks) | **Protected** | Protected |
| Someone holding only **`DATABASE_URL`**, or SQL injection | Exposed | **Protected** | Protected |
| A database backup **and** the root key or its recovery kit | Exposed | **Exposed** | Protected |
| The **host's administrator**, or anyone running code on the host | Exposed | **Exposed**: keys or key access are on the running host | Protected content. Metadata exposed. |
| **Code inside the API process**, any module included | Exposed | **Exposed**: it can call Core's decryption, or read process memory | Protected content. Metadata exposed. |
| A future **hosting operator** | Exposed | Exposed while the service runs, even with an external key service | Protected |
| **An administrator using the product** | By permission | By permission (ADR 0076, 0078), with decryption gated (§5) | Never |

- **A database-only compromise still exposes personal information.** It exposes the registered
  plaintext exceptions below, including every Account's name and sign-in address, and the metadata of
  encrypted data. No document or interface may claim that a leaked database or backup reveals no
  personal information.
- Platform encryption is **not isolation**, and **not end-to-end encryption**. The interface may say
  "encrypted at rest; your church can recover it". It must never say "end-to-end encrypted",
  "private from administrators", or "isolated" about platform-encrypted data.

**Data classes.** Every field, record, and object an owner declares carries one data class. The class
sets the minimum permission level that may read it, and its encryption default:

| Data class | What it covers | Minimum reading permission (ADR 0078) | Platform encryption |
| --- | --- | --- | --- |
| `public` | Meant for anyone: published announcements, the public calendar, sermon audio | any | **Never** |
| `operational` | Nonpublic church operations that are not about an identifiable person: timelines, room bookings, service plans, device names | `internal` | Not by default. The host's storage encryption only. |
| `personal` | Nonpublic information about an identifiable person: contact details (email addresses, phone numbers, postal addresses), dates of birth, household membership, and names outside the exceptions below | `internal` | **Yes, by default**. An exception needs authorization (§5). |
| `sensitive` | As ADR 0078's level | `sensitive` | **Yes, by default**. An exception needs authorization (§5). |
| `safeguarding` | As ADR 0078's level | `safeguarding` | **Always.** No exception exists. |

- **`personal` is a data class, not a fifth permission level.** A member directory can stay `internal`
  in ADR 0078's sense, so volunteers can see it, while its phone numbers and addresses are stored
  encrypted.
- A field's reading permission must be at least its class's minimum. The manifest validator enforces
  it, as ADR 0078 enforces levels.
- **Uncertain classification defaults to protection.** An undeclared field that receives personal data
  is a review failure, as in §5.
- **Metadata stays visible** in every class. Encrypting a pastoral note's body does not hide that a
  note exists, whom it links to, or when it was written. A module that needs to hide relationships
  themselves must model them inside encrypted records, at the cost of queries.
- Identifiers, foreign keys, and timestamps that queries need are not encrypted.
- **Terms used below.** *Encrypted data* means platform-encrypted `personal`, `sensitive`, and
  `safeguarding` data. A *protected value* is any decrypted value of it. *Protected* on its own keeps
  ADR 0078's meaning: `sensitive` or `safeguarding`.

**The privacy principle, reconciled.** "Nonpublic information should be encrypted" becomes, exactly:

1. **Nonpublic personal, sensitive, and safeguarding information is encrypted by Ekklesia** before it
   reaches PostgreSQL or object storage, except for fields in the exception register. Every exception
   is listed, justified, risk-assessed, authorized, and shown in Settings → Data.
2. **Nonpublic operational data is encrypted at rest by the host's storage layer**, not by Ekklesia.
   Encrypting it would cost search, sorting, and recovery risk to protect data that is not about a
   person. Stage 2.5 makes storage encryption a checked step: the installer configures or confirms
   it, and `pnpm doctor` reports *confirmed* or *cannot be confirmed*. Ekklesia cannot verify a
   host's disks in every environment, and never reports *confirmed* when it cannot.
3. **`public` information is never encrypted by Ekklesia.** Encrypting it adds cost and recovery risk
   for no benefit.

**Plaintext identity exceptions.** Better Auth reads and writes these Core fields inside its own SQL.
Encrypting them would mean replacing Better Auth's queries, which ADR 0079's upgrade tripwire exists to
prevent. Each is a registered exception, approved by this ADR, and listed in Settings → Data as a
platform exception:

| Field | Why it stays plaintext | Exposed by a database-only compromise | How the risk is reduced | Revisit when |
| --- | --- | --- | --- | --- |
| `ekklesia_core_user.email` | Better Auth finds the Account by address, through a unique index, at every sign-in, verification, and reset | Every Account's sign-in address | Core holds no other contact data (ADR 0074). The audit keeps only keyed hashes (ADR 0080). Further addresses belong to People, encrypted. | A Better Auth release supports encrypted lookup fields, or Core replaces its adapter |
| `ekklesia_core_user.name` | Better Auth requires it and returns it in every session. ADR 0075's display-name contract reads it. | Every Account's display name | Display names are already visible to members under an `internal` permission. Core keeps no other profile data. | As above |
| `ekklesia_core_user.image` | Part of Better Auth's required schema | Nothing today. Ekklesia never writes it. | A doctor check reports any value. A future avatar is an object in a declared bucket, never a value here. | Avatars are designed |
| `ekklesia_core_session.ip_address`, `.user_agent` | Better Auth writes them when a session is created | Live sessions' client addresses and browsers | **Recommended:** reduce them at write time, through Better Auth's session-creation database hook, to ADR 0080's `/24` or `/56` network and client kind. Better Auth removes an expired session only when it next sees it, so a Core sweep deletes expired sessions within a day. | Session handling changes |
| `ekklesia_core_verification.identifier` | Better Auth keys verification and reset tokens by address | Addresses with a pending verification or reset | Tokens expire, and the same sweep deletes expired rows | As for `email` |
| `ekklesia_core_account.account_id` | Better Auth's provider key. For password sign-in it is the Account id. | Nothing personal today. A future external sign-in provider's subject id. | A provider that would store a personal value here needs its own review | An external sign-in provider is added |

- **Core-owned personal data outside Better Auth is encrypted**, under `core:identity` domains:
  invitation and pending-registration addresses (ADR 0079), with a lookup token for matching. Their
  retention is unchanged.
- **The register is closed.** A new plaintext personal field in Core needs an amendment to this ADR.
  A module's plaintext personal field needs an authorized exception (§5).

### 2. Cryptography

- **Algorithm.** AES-256-GCM, from Node's built-in `crypto`. Every encryption uses a fresh random
  96-bit nonce. No external cryptographic library is required.
- **Limits.** A data key encrypts at most 2³⁰ messages, and is then rotated automatically. This keeps
  random-nonce collision risk negligible. Subject and record keys (§3) rarely approach it.
- **Nonce uniqueness across processes and keys.**
  - A nonce must never repeat **under the same key**. Different keys never share nonce space. Every key
    is 256 random bits, generated for one purpose, and never reused (§3).
  - Nonces are 96 random bits from the operating system's generator, through Node's `crypto`, for every
    encryption and every key wrap. Nonces are never counters, so processes need no coordination to
    avoid repeating one.
  - **The message limit holds across processes.** Each data key's use count lives in PostgreSQL. A
    process reserves uses in blocks, by one atomic conditional update, and encrypts only within its
    reservation. Uses reserved by a process that stops are counted as spent. When the reserved total
    reaches the limit, no process can reserve more, and the next write rotates the key.
  - Restoring a memory snapshot of a **running** API, which could replay generator state, is
    unsupported. A restore restarts the API (§9).
  - With 2³⁰ random nonces, the chance of any repeat under one key is about 2⁻³⁷.
- **Authenticated, and bound to its place.** Additional authenticated data (AAD) binds each ciphertext
  to its owner (`core`, or `module:<id>`), its stable **field id**, its record id, the envelope
  version, and its key reference. The binding uses declared **logical** ids, never table or column
  names, so renaming a column does not break decryption (§7). A ciphertext copied to another row,
  field, or owner fails to decrypt, rather than revealing someone else's data.
- **The envelope.** A versioned, self-describing string `ekx1.<keyRef>.<nonce>.<ciphertext+tag>`,
  stored in a `text` column. The prefix lets tools, the module CI harness, and `pnpm doctor`
  recognize ciphertext without decrypting it.
- **Key wrapping** uses AES-256-GCM, with the wrapped key's id and purpose as AAD.
- **Never in SQL.** No key or plaintext of encrypted data is ever passed to PostgreSQL. That rules out
  `pgcrypto` with keys in queries. Keys passed that way would appear in statement logs,
  `pg_stat_statements`, and error messages.
- **Integrity failures are loud and safe.** A tag that fails to verify returns a typed
  `INTEGRITY_FAILURE`. It never returns partial plaintext and never falls back. Each failure is
  counted, and repeated failures raise an alert (§10).

### 3. The key hierarchy

```text
Root key (per installation, held outside PostgreSQL by a key provider)
 └─ Domain key-encryption keys (one per key domain and version; wrapped by the root, stored in PostgreSQL)
     ├─ Domain data keys      shared, church-owned data in that domain
     ├─ Subject keys          data about exactly one subject (a Person, a household, an Account)
     └─ Record and object keys  one record or one stored object, such as a case file or an attachment
         └─ ciphertext
```

- **Root key.** One per installation, held by a **key provider** (§4), and never stored in
  PostgreSQL. It wraps only domain key-encryption keys, which are few, so rotating it is cheap.
- **Key domains.** A domain is (`owner`, `domain id`, `data class`). Examples are
  `core:audit.justification` (sensitive), `core:identity.invitation` (personal),
  `module:pastoral:notes` (sensitive), and `module:people:person.contact` (personal).
  - A module may use only `module:<its id>:*` domains. Core binds the module id into the service it
    hands that module, so the module never names it.
  - `core:*` domains are reachable only by Core's code.
  - A domain's class is `personal`, `sensitive`, or `safeguarding`. No domain exists for `public` or
    `operational` data.
- **Domain key-encryption keys** are wrapped by the root and stored in Core's key table. Each has
  versions: a new version wraps new keys, and old versions stay until nothing references them (§9).
- **Domain data keys** encrypt church-owned data that belongs to no single person: a church's
  safeguarding policy document, or an incident log. They are rotated by count and by time (yearly).
- **Subject keys.** One per (domain, subject type, subject id), for data about **exactly one subject**.
  Destroying it crypto-shreds that subject's data in that domain (§8). Subject types are declared by
  the owner: People declares `person` and `household`, and Core declares `account`.
- **Record and object keys.** One per record or stored object. They are wrapped by a domain key, or by
  a subject key when the record belongs to exactly one subject. Destroying one shreds that record, or
  that object, everywhere it was copied, including object-storage backups, once no retained
  database backup still holds the wrapped key (§9).
- **Purposes never mix.** Encryption keys, HMAC lookup keys (§5), the pseudonymization key (§10), and
  the audit signing key (ADR 0080) are separate keys, with separate purposes in the key table.
  - The signing key is not derived from the root, and is not stored with the encryption keys (§10).
  - No key is ever used for two purposes.

**Core's key table** (`ekklesia_core_key`) holds, per key:

- its id, purpose, owner, domain, and version;
- the subject or record reference, as an opaque id;
- the wrapped material, and the id of the key that wraps it;
- the algorithm;
- its state: `active`, `retired` (decrypts but no longer encrypts), or `destroyed`;
- its use count and reservations (§2);
- its timestamps.

A destroyed key keeps its row as a **tombstone**, with its material **and its subject or record
reference** erased, so that ciphertext referring to it reads as *shredded*, not as *missing* or
*corrupt* (§9), and the tombstone does not say whose data it was. Modules never read this
table through any API. They see only envelopes.

**A key-check value per domain**, the encryption of a fixed canary, lets Core detect a wrong, missing,
or corrupt key at startup without decrypting data (§9).

### 4. Key providers: one interface, local by default

Core talks to the root key through one **provider interface**:

```text
describe()                          → provider kind, root key versions, fingerprints
wrap(rootVersion, key, aad)         → wrapped key
unwrap(rootVersion, wrapped, aad)   → key
createRootVersion()                 → new version  (host command only)
```

The root key never leaves the provider's control except, for the local provider, into API memory.
Unwrapped domain keys are cached in memory with a short lifetime. Data keys are cached in a bounded
LRU. Neither cache is ever written to disk or logged. JavaScript cannot guarantee that memory is
wiped, and the documentation says so.

| Provider | Root key lives | Fits | Notes |
| --- | --- | --- | --- |
| **Local** (default) | A 256-bit key file in a host directory **outside** PostgreSQL's data directory **and outside the database's backup set**, readable only by the API's user | A small self-hosting church | No external dependency. The file, plus its backup in the recovery kit (below), is the whole story. |
| **Vault-compatible transit** (HashiCorp Vault, OpenBao) | In the key service | A church or partner already running one | The root never enters the API. Each unwrap is logged by the service. |
| **Cloud KMS** (AWS KMS, Google Cloud KMS, Azure Key Vault) | In the cloud provider | Cloud and hosted deployments | The same benefits, plus the provider's audit log and access policy. Needs network access at startup. |
| **PKCS#11 hardware** (an HSM or a hardware security key) | In hardware | A technically confident church | The root cannot be copied off the device, so its backup is a second device or the provider's own backup scheme |

**Every provider is reached through the same interface**, so moving between them is a host command
that re-wraps the domain keys. It is recorded (§10). The first slice ships the local provider. External
providers follow as adapters, without a schema change.

**An external provider does not stop a compromised host.** The running API can still ask it to unwrap.
What it adds:

- the root key cannot be copied off the host;
- access can be revoked centrally, for example from a stolen server;
- every unwrap is logged outside Ekklesia.

**Startup without the key.** If the provider is unreachable or the root is wrong, encrypted domains
are **unavailable**. Their reads and writes fail with a typed error, and the interface says
"some private information is temporarily unavailable". Public and operational features, and the
plaintext identity fields of §1, keep working, so people can still sign in.
Ekklesia **never** generates a replacement key to get going: that would silently orphan every
existing ciphertext. `pnpm doctor` fails with a clear next step.

**The recovery kit.**

- The Stage 2.5 installer generates the root key and **prints a recovery kit**: the root key encoded
  for typing back, with a checksum.
- The kit is a separate item from ADR 0077's recovery code and ADR 0080's signing-key fingerprint.
  They may sit in the same envelope, but they are never derived from one another.
- The installer asks the operator to type the checksum back, proving the kit was printed and read,
  and records that.
- **At least two copies, stored separately, for every church**, including a church with one
  administrator: for example a safe-deposit box and a sealed envelope with a trusted elder.
  - The installer does not finish until the operator confirms two copies, and records a short
    description of where each is kept, never the kit itself.
  - `pnpm doctor` warns while fewer than two copies are recorded, and when a copy has not been
    checked in a drill (§9) for a year.
  - Fire, flood, or theft at one place must not destroy every copy. The guidance says so.
- Larger churches may instead split the root key's backup **2-of-3**, using Shamir's secret sharing:
  for example the pastor, a second administrator, and the church safe. Any two can recover it, and no
  one person holds it alone. This is optional, and it never reduces the number of places below
  three.
- **A rotated root needs new kits.** The old root's kit copies are still needed while any retained
  backup depends on that root version (§9), and are then destroyed and recorded.
- **The kit is as powerful as the root key.** With a database backup, it reads everything
  platform-encrypted. It is stored like the church's most important physical key, and **never** in
  the same place as the database backups.

### 5. How modules use it, without ever touching a key

**Fields and records.** The module SDK gains a protection service, bound by Core to the module:

```text
protection.seal({ field, recordId, subject?, value })   → envelope
protection.open({ field, recordId, envelope })          → Protected<value> | shredded
protection.lookupToken({ field, value })                → HMAC token for equality search
```

- **Fields are declared first.** A module declares each encrypted **field** in its manifest:
  - a stable id, its data class (§1), the permission that gates reading it (at least the class's
    minimum), and its key scope (`domain`, `subject:<type>`, or `record`);
  - its record class for retention (§8);
  - whether it needs equality lookup.

  The declaration needs the manifest version in which this API ships (ADR 0075 §7: manifest 10 if it
  has not yet shipped, otherwise the next).
- **The module writes envelopes into its own columns**, through its own SQL, as it writes anything
  else. Core never needs to know the module's tables.
- **Decryption is gated by permission.** `open` runs in the request's context, and requires that the
  principal hold the field's declared permission at a covering scope (ADR 0076), or that the call is
  in the module's own background context.
  - The background context is honest about its limit: a trusted module can always decrypt its own
    domains without a request, exactly as it can read its own tables.
  - The gate prevents **accidental** disclosure by cooperating code. It does not prevent a module from
    reading its own data (§1).
- **`Protected<T>`.** `open` returns a wrapper whose `toString`, `toJSON`, and inspection all print
  `[protected]`. A decrypted value therefore does not leak into a log, an error, or a JSON response by
  accident. The module calls `reveal()` where it deliberately puts the value into a response.
- **Equality lookup without plaintext.** `lookupToken` is an HMAC over the normalized value, under a
  per-field lookup key. A module stores it beside the envelope, to find "the Person with this phone
  number" without storing the number in clear.
  - It reveals equality: two rows with the same token have the same value.
  - It can be confirmed by guessing: anyone with the key can test candidate values.
  - It is therefore deleted with its row, and never kept after a subject's deletion (§8).
  - Range, prefix, and full-text search over encrypted fields are **not** offered.

**Objects.** For a bucket whose declaration says `encryption: platform` (§6), the storage facade
encrypts on `put` and decrypts on `get`, streaming, with one object key per object. The module passes
and receives plaintext streams, and never sees a key.

**Safe defaults for new modules and fields:**

| Data class | Field default | Bucket default | Exception |
| --- | --- | --- | --- |
| `safeguarding` | Encrypted, required | Platform-encrypted, controlled delivery only | **None.** No declaration, authorization, or setting can turn it off, for a module or for Core. |
| `sensitive` | Encrypted | Platform-encrypted, controlled delivery | Only an **authorized encryption exception** (below) |
| `personal` | Encrypted | Platform-encrypted, controlled delivery | Only an **authorized encryption exception** (below) |
| `operational`, `public` | Not encrypted | Not encrypted by the platform (provider encryption recommended) | — |

**Encryption exceptions: authorized, acknowledged, and audited.** A free-text reason is not enough.
An exception to the default for a `personal` or `sensitive` field or bucket takes effect only when all
of these hold:

1. **The owner declares it** in its manifest, for that one field or bucket:
   - why plaintext is needed, for example prefix search over names, or signed-URL delivery for large
     media;
   - a **risk statement** in plain language: what a leaked database, backup, or bucket would then
     reveal;
   - the compensating controls, and whether the exception is **required** (the module cannot work
     without it) or **optional** (the church may choose).

   The module CI harness refuses a declaration missing any of these.
2. **A church administrator authorizes it.**
   - Authorizing needs a new permission, `core.data.encryption.manage`: `internal`, administrative
     (ADR 0077), and in the Administrator template. It yields no content.
   - The administrator sees the risk statement and acknowledges it explicitly, by typing the field or
     bucket name. A default button is not enough.
   - A **required** exception is authorized as part of installing or upgrading the module. Until it is
     authorized, that module version is not activated, and the installation keeps the previous
     version, or none.
   - An **optional** exception is chosen in Settings → Data, and the field or bucket stays encrypted
     until it is.
3. **It is recorded**: the authorization, the acknowledged statement's version, who authorized it, and
   when, as an `administrative` audit record (§10).
4. **It is reviewed.** Every exception is shown in Settings → Data and in `pnpm doctor`, with its risk
   statement, and comes up for review **yearly**. A module upgrade that changes the reason or risk
   statement needs a fresh authorization.

**Revoking** an exception encrypts the existing plaintext through a data upgrade step (§7). A required
exception can be revoked only by removing or downgrading the module. Core's own identity exceptions
(§1) are authorized by this ADR, and are listed in Settings → Data as platform exceptions.

- An **undeclared** column receiving `personal`, `sensitive`, or `safeguarding` data is a review
  failure.
- The module CI harness checks, after a module's tests run, that every column declared for an
  encrypted field holds only `ekx1.` envelopes, and that no protected value appears in captured logs
  or temporary files (§12).

**What modules cannot do through the API:**

- name another module's domain, or a `core:*` domain;
- obtain a key, a wrapped key, or a key reference's material;
- decrypt an envelope bound to another owner or field, which fails AAD;
- destroy a key held under legal hold (§8).

A module that ignores the API and reads process memory or Core's tables is outside every guarantee
here (§1, §12).

### 6. Object storage

- **Bucket declarations** (ADR 0030, with ADR 0078's levels) gain a data class (§1) and an
  `encryption` field:
  - `platform`: Ekklesia encrypts each object with its own key. The default for `personal` and
    `sensitive`, and required for `safeguarding`;
  - `provider`: only the storage provider's encryption. For `personal` or `sensitive`, only as an
    authorized exception (§5);
  - `none`: for `public` and `operational` only.
- **Delivery follows the encryption:**
  - A `platform` bucket is delivered only by **controlled delivery** (ADR 0078 §7a). The API
    authorizes, decrypts as it streams, and sends `Cache-Control: no-store`. **Signed URLs are refused
    for it**, because they would deliver ciphertext. This amends ADR 0078 §7a for `sensitive` buckets
    that use platform encryption, and applies equally to `personal` buckets.
  - A `provider` or `none` bucket keeps ADR 0031's signed-URL delivery and ADR 0078's limits.
- **Object keys live in PostgreSQL, not in object metadata.** Deleting an object's key therefore makes
  every copy of the object unreadable: replicas, versioned copies, and object-storage backups, once
  no retained database backup still holds the wrapped key (§8, §9).
  An object without its key is reported as an orphan, and swept after a grace period (§9).
- **Signage, and every existing public or internal bucket, are unchanged.** No Signage release is
  needed (§13).

### 7. Upgrades and schema changes involving encrypted data

- **Renaming a table or column keeps working.** Ciphertext is bound to the field's declared **logical
  id**, not to the column, so a SQL migration that renames or copies a column as-is never needs to
  touch ciphertext.
- **Changing a field's id, merging fields, or transforming values** needs plaintext. SQL migrations
  cannot do that without the key reaching the database. Such a change is therefore a **data upgrade
  step**:
  - module code that Core runs after the module's SQL migrations;
  - resumable, idempotent by record, and bounded per batch;
  - using `protection.open` and `seal` on the module's own fields;
  - reporting progress in `pnpm doctor`, and recorded in the audit (§10).

  The module stays **blocked**, under ADR 0028's meaning, until the step completes. Ciphertext from
  the old field id stays readable through the old declaration until the step finishes.
- **Raising a field's class** (from `operational` to `personal`, say) encrypts existing plaintext
  through a data upgrade step. Lowering a class, like ADR 0078 §10's lowering of a level, is held for
  review. Moving a `personal` or `sensitive` field to plaintext is an encryption exception (§5), and
  its decrypting step runs only once authorized.
- **Removing a field's declaration** while envelopes remain fails validation. The module first ships
  a step that deletes or migrates them.
- **Key rotation never needs a module upgrade.** Root and domain-key rotation re-wraps keys, and
  data-key rotation affects only new writes. Re-encrypting old data after a compromise is a Core job
  over envelopes, driven through the module's declared fields (§9).

### 8. Deletion, crypto-shredding, retention, and legal hold

**Who deletes what. Ownership decides, and deleting one thing never cascades into another owner's data.**

| What | Owner | On deletion |
| --- | --- | --- |
| **Account** | Core (ADR 0074) | Core deletes sessions, sign-in methods, preferences, and live authorization. It nulls references, emits `core.account.deleted`, and writes the audit record, all in one transaction (ADR 0075 §5). It **never** deletes a Person, a household, or church-owned content. Audit records keep the Account's identifier (ADR 0019, 0080). Core holds no Account-specific encrypted data at this stage. If it later does, that data uses `account` subject keys, and they are destroyed in the same transaction. |
| **Person** | People (Stage 4) | People deletes the Person's profile, destroys the Person's **subject keys** in People's domains, and deletes their lookup tokens. It informs other modules through its own events. Other modules unlink or redact their own data under their own rules. A linked Account is **not** deleted. |
| **Household** | People | Deleting a household deletes the household record and its `household` subject keys. Members' Person records are untouched. **Removing one Person from a household** removes their membership, never the household or other members. |
| **Relationship** (parent, guardian, spouse) | People | A relationship is between two people, so it is deleted when either Person is deleted. It is never encrypted under either Person's subject key, so its deletion is a row deletion, not a shred. |
| **Module-owned personal information** | The module | Deleted, shredded, or pseudonymized under the module's declared record classes (below), on `core.account.deleted` or People's Person events |
| **Church-owned shared content** (schedules, sermons, slides, policies) | Its module | Unaffected by any Person or Account deletion. References to the deleted person read "Deleted person" or "Deleted account". |
| **Attachments** | The owning module, through Core storage | Deleted with their record. Platform-encrypted objects are also shredded by destroying their object keys. |

**When crypto-shredding is the right tool.** Destroying a key is irreversible. It makes every copy of
the ciphertext unreadable, including copies in backups, once the database backups that still hold
the wrapped key are gone (§9). It is right when **all** of these hold:

1. the data belongs to **exactly one** subject or record;
2. nothing legally or by safeguarding rule requires keeping it;
3. no legal hold covers it;
4. there are copies that row deletion cannot reach: backups, replicas, object versions.

**Separation, so that deleting one person never destroys another's information:**

- A **subject key** may encrypt only data about that subject alone. A pastoral note about a married
  couple, a household's shared giving envelope, or a safeguarding case involving several children is
  **never** under one person's subject key.
- **Multi-subject records** use a **record key** wrapped by the domain key. Deleting one of the people
  involved means the module **unlinks** them, and redacts their part where the module can. The record
  itself remains while it concerns anyone else, or while it must be kept.
- **Records that must outlive a deletion request** use domain or record keys, never subject keys.
  Examples are safeguarding case records, statutory giving records, and incident reports. A Person's
  deletion then pseudonymizes the link (for example, to an opaque donor reference) without destroying
  what the law or safeguarding requires to be kept.
- The **module CI harness and review** check declared key scopes against these rules. A field declared
  `subject:person` on a record class marked multi-subject or must-retain fails validation.

**Lifecycle states**, the same for every owner. Each module maps its records onto them:

| State | Meaning | Readable | Leaves when |
| --- | --- | --- | --- |
| **Active** | In use | As permissions allow | Archived, or scheduled for deletion |
| **Archived** | Kept, read-only, hidden from everyday views | By permission, from an archive view | Restored, or scheduled for deletion by policy |
| **Scheduled for deletion** (*deletion requested*) | Within a **recovery window**, after which it is deleted | Only to restore it | Restored, or the window ends |
| **Deleted** (*deletion committed*) | Removed from the live database in a committed transaction. Plaintext is gone from it, and subject, record, or object keys are destroyed and entered in the destroyed-key ledger where the data is shredded. Older backups, and copies Ekklesia does not know of, may still hold ciphertext with its wrapped keys, or plaintext for unencrypted data. | Not through the product | Erasure is verified (§9) |
| **Erased** (*erasure verified*; DESIGN.md's *purged*) | Ekklesia has evidence that no copy it knows of can still recover the data (§9). For crypto-shredded data this is *cryptographic erasure verified*. Permanent. | Never | — |
| **Legal hold** (an overlay) | Applies to any of the first three states, and **blocks** every transition toward Deleted, and every key destruction covering the held data | As in the underlying state | Released (below) |

**Three milestones, never merged into one.** Each is recorded with its time, as an audit record
(§10), and shown on the item's deletion record:

1. **Deletion requested.** Someone asked, or a retention rule fell due. Nothing is gone yet, and it can
   be undone.
2. **Deletion committed.** The owning module's deletion, Core's key destruction, and the ledger entry
   have committed. Ekklesia no longer serves the data. Copies outside the live database may remain.
3. **Erasure verified.** §9's check has found that every known copy able to recover the data is gone.
   If that cannot be established, the record says **erasure cannot be verified**, and why: for
   example "a backup destination has not confirmed deletion", or "backups are made outside Ekklesia
   with unknown retention". It never silently becomes *verified*.

- **"Deleted" is not "erased"** (DESIGN.md §7.5). The interface says what each step means:
  - "Deletion requested. It can be restored until 12 December."
  - "Deleted. Ekklesia no longer holds it. Backups that may still contain it are due to expire by
    15 January."
  - "Erased. No backup Ekklesia knows of still contains it."

  It never promises immediate, total erasure, and never states an erasure date as certain before it
  has been verified.
- **Recovery windows** are per record class. The default is **30 days**. A module may declare shorter
  windows (hours, for ordinary content) or longer ones.

**Retention is a framework, not a number.**

- Each module declares **record classes** in its manifest:
  - an id and a plain description;
  - a data class (§1) and a protection level;
  - a default retention, and a minimum and maximum;
  - the **basis**: `operational`, `consent`, `legal`, or `safeguarding`;
  - the deletion mode at the end: `delete`, `shred`, `pseudonymize`, or `archive`;
  - whether it is single-subject or multi-subject.
- Core keeps each church's chosen values within those bounds, shows them in **Settings → Data**,
  records every change (§10), and tells the owning module when items fall due.
- **The module performs the deletion.** Domain-specific behaviour stays with its owner (roadmap §6).
  Core supplies the key destruction, the hold check, and the audit.
- **Giving and tax records** are the typical `legal` class: kept for the statutory period even after
  a deletion request, then deleted. A later giving module declares them. Core hard-codes no
  jurisdiction's period.

**Permissions.** Core declares three new permissions, all `internal` and administrative (ADR 0077),
and all in the Administrator template:

- `core.data.retention.manage` sets record-class retention within its bounds;
- `core.data.holds.manage` places holds, and requests or approves their release;
- `core.data.encryption.manage` authorizes and revokes encryption exceptions (§5).

None yields any protected content.

**Legal hold.**

- Core keeps a **hold registry**. A hold names:
  - a reason;
  - who placed it;
  - a scope: a module and record class, a Person or Account id, specific records, or a date range;
  - the **release authority**: who determines that the obligation has ended, for example the church's
    legal adviser, an insurer, or the safeguarding lead. It may be someone without an Account;
  - a review date, and optionally an expected end.

  A hold's reason and basis texts are stored encrypted, under `core:data.holds` (`sensitive`), because
  they can describe a dispute or a safeguarding matter.
- **Placing** a hold needs `core.data.holds.manage`, and takes effect immediately. Preserving is the
  safe direction.
- **A hold never ends by itself.** An expected end, or a review date, only prompts a release review.
- **Releasing a hold needs a documented, verified basis** showing that the preservation obligation has
  ended. The release request records:
  - the basis: proceedings concluded, an investigation closed, an authority's or the release
    authority's written confirmation, the statutory period ended, or a hold placed in error;
  - who made that determination, and when. It must be the hold's release authority, or the requester
    must record why it could not be;
  - a reference to the evidence, such as a letter's date and sender, or a case reference. The evidence
    itself stays in the church's records, not in Ekklesia;
  - the requester's attestation that they verified the determination with whoever made it.

  A request with no basis, or a generic one, is refused.
- **Then the additional safeguards apply**, as well as the basis, never instead of it:
  - a second active administrator reviews the recorded basis and approves. They attest that they have
    reviewed it, not merely clicked approve. Where the hold covers `safeguarding` records and a
    safeguarding custodian (ADR 0078) other than the requester exists, that custodian is the approver;
  - where only one administrator exists, release takes effect after a **72-hour announced waiting
    period**, with the same notification and cancellation as ADR 0077.

  Destruction is the dangerous direction.
- **Enforcement:**
  - Core refuses to destroy any key whose data a hold covers. A module cannot get around this
    through the API.
  - Core's deletion signal skips held items. A module must check `holds.covers(ref)` before deleting.
    Cooperating modules do; the module CI harness tests it; and the shared-role limit applies (§12).
  - Audit pruning (ADR 0080 §8) skips held records.
- **A hold placed after data was deleted** cannot bring it back, except from backups that still hold
  it. The hold view says so, and lists the backups still inside their retention, from the backup
  inventory (§9).
- Placing, reviewing, requesting release, and releasing holds are recorded in the audit, as
  `administrative` records. The release record includes the basis, the determination, and the
  evidence reference.

**What deletion cannot reach.** Once plaintext has left Ekklesia, no deletion or shredding recalls
it. Examples:

- an export, a printout, or a screenshot;
- an email already sent, which the mail provider and recipients keep;
- a browser or mobile-app cache;
- a display that showed it;
- another person's device;
- a third-party service a module sent it to.

The deletion confirmation names these limits where they apply. Exports of encrypted data are
themselves encrypted and recorded (§10), so at least their existence is known.

### 9. Backups, restore, and disaster recovery

**What to back up, kept in separate places:**

| Set | Contains | Kept with | Never kept with |
| --- | --- | --- | --- |
| **Database** | All tables, including wrapped keys and key tombstones | The church's backup destination, encrypted by the backup tool (Stage 2.5) | The root key or the recovery kit |
| **Object storage** | Objects; platform-encrypted ones are ciphertext | Provider versioning or replication, or the backup destination | — |
| **Keys** | The root key (or the provider's configuration), the audit signing key (ADR 0080), the **destroyed-key ledger**, and the **backup inventory**. Never data keys or wrapped keys. | The recovery kit, offline, plus an encrypted key-set backup stored apart from data backups | Database backups |
| **Anchors** | ADR 0080's checkpoint copies | Off-host (ADR 0080 §6) | Database backups |

**The destroyed-key ledger** (the "shred register"). Every key destruction appends one entry:

- a sequence number, the key id, its purpose and domain, and the destruction time;
- the hash of the previous entry, so the entries form a SHA-256 chain;
- no subject or record reference, so the ledger says what was destroyed but not whose it was.

It must survive any database restore, so it is **held independently of the database**:

| Copy | Where | Restored with the database? |
| --- | --- | --- |
| **Primary** | An append-only file in the host's key directory, beside the root key | No |
| **Key-set backup** | Every new entry is copied to the key-set backup destination. Until it is, `pnpm doctor` warns, and that deletion's erasure cannot be verified. | No |
| **Audit** | Each `encryption.key.destroy` record carries the key id, the entry's sequence number, and the new chain head. ADR 0080 seals it, signs it into checkpoints, and anchors it **off-host**. | The records are. The anchors are not. |
| **Database copy** | A table in PostgreSQL, for queries | Yes. A convenience, never authoritative. |

**Ordering.** The hold check passes first. The entry is then appended to the primary file and flushed
to disk, and only then does the transaction destroying the key commit. A crash between the two leaves
an entry for a key the database still holds, and the next reconciliation destroys it: the failure
falls on the side of erasure, never of resurrection.

**Integrity and rollback protection.** Entries are only ever appended, and key ids are never reused,
so a longer ledger is always the safer one. On every startup and every restore, before anything reads
encrypted data, Core **reconciles** the ledger:

1. Each copy's chain must verify. A copy that does not is set aside, and reported.
2. Every verifying copy must be a **prefix** of the longest. If two copies disagree on an entry, the
   ledger has **forked**: that is an integrity failure (below).
3. The longest chain's head must reach at least the head recorded in the **newest anchored
   checkpoint** the operator holds (ADR 0080 §6). If it does not, the ledger has been **rolled back**,
   or a newer part is missing.
4. The result is written back to every copy Core can write. Any key in the database's key table that
   the ledger lists is destroyed again.

**If reconciliation fails, encrypted domains stay unavailable**, and public and operational features
keep working. Core raises a critical alert. It never serves encrypted data while it cannot know which
keys were destroyed, because doing so could resurrect shredded data.

- The fix is to supply a copy that covers the anchored head: the key-set backup, or a copy from another
  site.
- If no such copy exists, the operator may accept the gap by an explicit, recorded host command. Core
  then applies every entry it has. The restore report lists the missing sequence range, and the
  deletions that were committed in that period, as far as the surviving audit shows them, so they can
  be repeated.

**The backup inventory.** Ekklesia can only verify erasure for copies it knows of. Stage 2.5's backup
tooling records every backup it makes, in an inventory held **with the key set**, so that a database
restore cannot roll it back either. Each entry records:

- its id, its set (database, objects, or keys), and when it was taken;
- its destination, and the root-key versions it depends on;
- its planned expiry;
- **confirmation of deletion**, when the tool or the destination confirms it, not merely when it was
  due.

The operator also declares **backups Ekklesia does not make**: hypervisor or volume snapshots, a
provider's own backups, or manual dumps. Each is declared with its retention, or as *retention
unknown*. `pnpm doctor` asks about them, and reports while none has been declared.

**Establishing erasure.** A daily job checks every committed deletion that is not yet verified. Data
remains **recoverable** while any of these can still recover it:

| Copy | How the check establishes that it is gone |
| --- | --- |
| **The live key** | The key row is a tombstone, and the reconciled ledger lists it |
| **Wrapped copies of the key**, in database backups taken before the deletion was committed | Every such backup in the inventory has **confirmed deletion**, or every root-key version able to unwrap it has been destroyed, kit copies included, and recorded |
| **Unencrypted copies**, for data deleted but not shredded, in database and object backups | As above, for both the database and the object-storage backups |
| **Restore drills** taken from those backups | Each drill environment's teardown is recorded |
| **Protected exports** that included the data (§10) | Their server copies are gone. A bundle **already downloaded** cannot be recalled, and is reported. |
| **Backups Ekklesia does not make** | Declared retention has passed since the deletion was committed. *Retention unknown* means erasure cannot be verified. |

Key-set backups never block erasure, because they hold no data keys and no wrapped keys.

The outcome is recorded on the deletion record (§8) and in the audit:

- **verified**: every known copy is gone;
- **pending**, with the date of the latest planned expiry still outstanding;
- **verified in Ekklesia; exported copies remain**, naming the exports by date and exporter;
- **cannot be verified**, with the reason: an unconfirmed deletion, an undeclared or unknown backup
  source, or no inventory at all.

**35 days is an operational default, not a guarantee.** The recommended database-backup retention is
35 days, so in a church whose backups are all made and expired by Ekklesia's tooling, erasure is
usually verified within about five weeks. It is not certain on day 35:

- a destination may fail to delete, or keep versions, object locks, or its own backups for longer;
- a legal hold may require backups to be kept;
- someone may have copied a backup;
- a snapshot outside Ekklesia may be kept for longer.

The interface shows the **expected** date before verification, and the **verified** date only once
the check has passed. A church that needs faster erasure shortens backup retention. That trade-off is
shown in Settings → Data.

**Faster erasure, for an urgent case.** An operator can retire a root-key version early:

1. Re-wrap every domain key under a new root version.
2. Take and verify a fresh backup.
3. Destroy the old root version and every kit copy of it, and record that.

Every older backup then becomes unreadable for platform-encrypted data at once. It is a host command,
recorded, and rare, because it also gives up those backups as a recovery source for encrypted data.

**Restoring a database older than a deletion** brings back rows that were deleted but not shredded.
The ledger re-destroys shredded keys; it cannot re-delete plaintext rows. The restore report says so.
This is one reason `personal` data is encrypted by default (§1), and repeating such deletions after a
restore is part of Stage 2.5's restore design.

**Key versions outlive the backups that need them.** A root or domain key version is destroyed only
when no live data and no retained backup can reference it, except by the faster-erasure command
above. `pnpm doctor` compares key-version ages with the backup inventory, and refuses an ordinary root
destruction that would strand a retained backup.

**Rotation during a backup is safe by construction.** Wrapped keys and the data they protect live in the
same database, so a consistent dump always contains matching pairs. The root versions used by any
retained dump stay available, as above. Re-encryption jobs run in batches. A dump taken mid-job holds
some records under the old key and some under the new, and both are kept until the job's backups
expire.

**Backup consistency:**

- The database dump is one consistent snapshot (`pg_dump` in one transaction, or a physical backup).
- Object storage is backed up **after** the database snapshot, so every object the database refers to
  exists. Objects added later are orphans, swept after a grace period.
- Keys are backed up whenever a root version, provider, or signing key changes. The ledger and the
  inventory are copied on every change.

**Restore, in order.** The Stage 2.5 restore procedure automates and checks this:

1. Make the keys available: the root key, or provider access, the signing key, the ledger, and the
   inventory. Without the root, encrypted data stays ciphertext, and nothing tries to "fix" that.
2. Restore the database, then object storage.
3. **Reconcile and apply the destroyed-key ledger**, as above. This step completes before anything else
   reads data. A failure leaves encrypted domains unavailable.
4. **Check keys.** Each domain's key-check value must decrypt. A failure stops the restore with a clear
   message, and never regenerates a key.
5. **Verify the audit** against every anchor the operator holds (ADR 0080 §6). Report its assurance
   state.
6. **Check the event log** for a cluster change, and re-baseline if needed (ADR 0075). Re-baselining is
   unaffected by encryption, because it rewrites only transaction ids, never payloads or keys.
7. **Check references.** Objects the database refers to that are missing are reported, by record
   class. Objects without a key are reported as orphans.
8. **Record the restore** in the audit, with each step's result, before reopening.

The API always starts fresh after a restore. It never resumes from a memory snapshot (§2).

**Failure cases:**

| Case | What happens | What can be recovered |
| --- | --- | --- |
| Database lost or corrupt | Restore the latest good dump | Everything up to the dump. Later changes are lost, and audit gaps are reported (ADR 0080). |
| Object storage lost | Restore it from versioning or backup | Objects up to the backup. Missing ones are listed against their records. |
| **Root key lost, no kit** | Encrypted domains remain unreadable | **Nothing** platform-encrypted. Public and operational data is unaffected. This is the most serious outcome, and the reason for two kit copies. |
| Root key lost, kit available | Recover the root from the kit, check key-check values | Everything |
| A domain key's row corrupt | That domain fails its key check. Restore the database, or that row, from a backup. | Everything since the last good backup of that row. Key rows change rarely. |
| Partial restore: database older than objects | Newer objects have no keys, and are orphans | The database's state |
| Partial restore: objects older than database | Missing objects are reported per record | Records, without their newer attachments |
| Restored data holding a **formerly valid wrapped key**, since destroyed | Reconciliation destroys the key again before any read, and reads return *shredded* | Nothing, by design |
| **Ledger file lost or rolled back**, key-set backup intact | Reconciliation restores the missing entries from the key-set backup and the audit | Everything, with every shred re-applied |
| **Ledger behind the newest anchor**, and no copy covers it | Encrypted domains stay unavailable until a copy is found, or the gap is accepted by recorded command | After acceptance, everything the surviving copies cover. The report lists the gap. |
| **Ledger forked** | Integrity failure. Encrypted domains stay unavailable, and Core raises a critical alert. | Decided by the operator, from the copies, with the audit's records as evidence |
| Restore onto a new PostgreSQL cluster | Encryption has no transaction-id dependency. ADR 0075 re-baselines its log. ADR 0080's sealer re-baselines with it. | Everything |

**Drills.** A restore that has never been tested is a hope. Stage 2.5 provides a drill that restores
the latest backups into a disposable environment and runs steps 3–8, then discards it.

- The drill reads copies of the ledger and inventory, and never writes to the live ones.
- It checks that each recorded kit copy can still be read back: the operator types its checksum.
- It is recorded in the audit, with its teardown. `pnpm doctor` warns when no successful drill has
  been recorded in **6 months**. Quarterly is recommended.

### 10. The audit, and the keys ADR 0080 deferred

**Encrypting the audit's protected text.**

- Justifications, purposes, and module metadata on protected records (ADR 0080 §2, §9) are sealed
  under `core:audit.justification`. That is a **domain** key, never a subject key, because these
  records must outlive an Account's deletion.
- ADR 0080's chain hashes the **stored ciphertext**. Audit keys rotate by **re-wrapping only**: an audit
  record is never re-encrypted, so its hash never changes.
- After a suspected compromise of the audit domain, new records use a new key. Old ciphertext stays as
  it is, and the compromise is recorded.
- Only readers with full access (ADR 0080 §9) cause a justification to be decrypted. Redacted readers'
  queries never decrypt one.

**The pseudonymization key** (ADR 0080 §4, ADR 0079 §7) is a separate HMAC key, `core:pseudonym`, held
in the same hierarchy.

- Rotating it breaks correlation with older hashes, so it is rotated only after a compromise.
- Its versions are kept for as long as the records hashed with them.

**The audit signing key** (ADR 0080 §6) stays **separate from encryption**:

- an Ed25519 key, not derived from the root, held in its own host file, and backed up as its own item
  in the recovery kit;
- **rotated** every two years, when someone with host access leaves, or after a suspected compromise.
  Each rotation is signed by the outgoing key, per ADR 0080;
- **after a suspected compromise**, the operator records when it began. Checkpoints signed after that
  time are distrusted, and ADR 0080 reports that stretch as *completeness cannot be established*.
  Anchors received earlier stay valid;
- its **escrow** is the recovery kit and nothing else.

**Retention for `protected` audit records** (deferred by ADR 0080 §8):

| Record level | Default | Pruning |
| --- | --- | --- |
| `sensitive` | 7 years | Automatic after that, unless held |
| `safeguarding` | **Until a reviewed disposal decision** | Never automatic. Every 7 years, a custodian of `core.audit.protected.read` is asked to review: keep, or dispose of records older than a chosen date. The decision is itself recorded. |

**Anchors and exports.**

- Anchors are kept at least as long as the records they cover.
- Audit exports, and exports of encrypted data, are **encrypted by default**, with a passphrase the
  exporter chooses at export time. The passphrase is never stored.
- **Protected exports go only through Core's export service.** It is the only path that produces a
  file of protected plaintext, and it applies each field's reading permission (§5) to every value it
  includes. A module that writes protected plaintext to a file of its own is a review failure.

**Single-redemption delivery.** An export described as downloadable once **is** downloadable once:

- The bundle is stored platform-encrypted under its own object key, in a Core bucket with controlled
  delivery. **No signed URL is ever issued for it.**
- Downloading needs the exporter's own signed-in session, and re-checks their permission at that
  moment. A link alone, forwarded to someone else, opens nothing.
- **Redemption is atomic.** One conditional update moves the export from *ready* to *redeemed* before
  the first byte is sent. A second request, including a concurrent one, finds it already redeemed and
  is refused.
- The response is `Cache-Control: no-store`, sent as an attachment.
- When the transfer ends, or after **24 hours** if it is never redeemed, the bundle's object key is
  destroyed and the object deleted. Any copy left in object-storage backups is unreadable.
- **An interrupted download is not resumed.** The exporter creates a new export, which is recorded
  again. A retry window would make "downloadable once" untrue.
- The interface promises "one download" only where this mechanism is in force.

**New audit actions** (ADR 0080's taxonomy):

| Category | Actions |
| --- | --- |
| `platform` | `encryption.root.create`, `encryption.root.rotate`, `encryption.root.retire-early` (faster erasure, §9), `encryption.provider.change`, `encryption.key.create`, `encryption.key.rotate`, `encryption.key.destroy` (with the hold check, the ledger sequence, and the new chain head), `encryption.key.unavailable` (critical), `encryption.integrity.failure` (repeated failures, critical), `encryption.reencrypt.start`, `encryption.reencrypt.complete`, `encryption.ledger.reconcile`, `encryption.ledger.rollback` (critical), `encryption.ledger.fork` (critical), `encryption.ledger.gap-accepted` (critical), `encryption.signing-key.rotate`, `encryption.signing-key.compromise` |
| `administrative` | `data.encryption.exception.authorize`, `data.encryption.exception.revoke`, `data.encryption.exception.review` (each with the field or bucket, and the acknowledged risk statement's version) |
| `data` (new) | `data.retention.change`, `data.hold.place`, `data.hold.release.request` (with the basis, the determination, and the evidence reference), `data.hold.release`, `data.hold.review`, `data.deletion.request`, `data.deletion.cancel`, `data.deletion.commit` (counts by record class, never content), `data.erasure.verify` (the outcome, and the reason when it cannot be verified), `data.export.protected`, `data.export.redeem`, `data.backup.inventory.change`, `platform.restore.complete`, `platform.restore.drill` |

**Decryption is not audited one value at a time.** Doing so would flood the store, and would record the
same thing ADR 0080 already does. The audited unit is the **authorization decision**:

- every `safeguarding` decision;
- `sensitive` decisions from request or emergency sources;
- bulk operations: exports, re-encryption, and data upgrade steps.

### 11. End-to-end encryption: the boundary platform encryption never crosses

ADR 0078 §8's invariants stand, and this ADR adds nothing that weakens them.

**What the church can recover:**

- all `public` and `operational` data, and the plaintext identity fields, from backups;
- all platform-encrypted data, **as long as** it has the root key or the recovery kit, and the data
  has not been shredded.

**What the church cannot recover, by design:**

- **end-to-end encrypted content:** Chat messages and attachments in Stage 8, and any future
  end-to-end feature. The platform never holds the keys;
- anything crypto-shredded once the backups have expired;
- everything platform-encrypted, if the root key and every copy of the kit are lost.

**Why recovery and emergency access cannot reach end-to-end content.** ADR 0077's recovery and
ADR 0078's emergency access change **permissions**. A permission authorizes a request, and Core can
only serve what it can decrypt with keys it holds. End-to-end keys live on members' devices, so no
permission makes those messages readable, to anyone. **No escrow, compliance key, or hidden member
exists or will be added.** A procedure that would need one refuses, and says the content is not
recoverable (ADR 0078 §8).

**How MLS key management differs from platform encryption:**

| | Platform encryption (this ADR) | MLS Chat (Stage 8) |
| --- | --- | --- |
| Who holds the keys | The installation (root key, wrapped domain keys) | Each member's devices. Group secrets are derived per epoch from members' leaf keys. |
| What the server holds | Ciphertext and wrapped keys it can unwrap | Ciphertext, public key packages, and handshake messages. Never a group secret. |
| Who can add a reader | Anyone with the right permission, by policy | Only a **visible** membership change (a commit) that every member sees |
| Rotation | Re-wrapping by Core | A new epoch on every membership change. Removed members cannot read later messages. |
| Recovery | The church, with the root key | The member: other signed-in devices, or a member-held backup |
| Deletion | Row deletion, then crypto-shredding | Deleting server-side ciphertext and key packages. Copies already on other members' devices remain, and cannot be recalled. |

**Device loss, deletion, and user recovery** (bounds for Stage 8's design):

- Losing every device without a backup loses that member's history. The church cannot restore it.
- A **member-held backup** is allowed: an encrypted key backup the server stores but cannot open,
  because its passphrase or key never leaves the member's devices. It is not escrow.
- Deleting an Account removes the server's ciphertext, key packages, and memberships. It removes the
  member from groups by visible commits. It cannot remove copies on others' devices.
- Safeguarding uses **visible** structure: guardian or second-adult membership, and reporting by
  participants (roadmap Stage 8). It never uses a hidden reader.

### 12. Threat-model boundaries, plainly

| Actor | Platform encryption protects against it? | What protects instead |
| --- | --- | --- |
| Someone with a database dump, a backup, or `DATABASE_URL` only | **Yes**, for encrypted data. **No**, for the plaintext identity exceptions, operational data, and metadata (§1). | For the exceptions, nothing: only holding as little plaintext as possible (§1) |
| Someone with object-storage access only | **Yes**, for `platform` buckets | — |
| A malicious or careless **module** | **No.** It runs in the process, shares the role, can call Core's decryption, and can read memory. | Installing only reviewed modules (`security.md`), module review, the CI harness |
| A **privileged database operator** (owner or superuser) | **Yes**, for encrypted content: the keys are not in the database. **No**, for the plaintext exceptions, metadata, deletion, or disruption. | Separate database roles (Stage 2.5), ADR 0080's anchored audit |
| A **host administrator** | **No.** They can read the key file, or use the provider, and attach to the process. | Choosing who administers the host, an external provider to limit key copying and log use, and the audit |
| An administrator **in the product** | Encryption is irrelevant. Authorization decides (ADR 0076–0078). | Permissions, custodians, and the audit |
| Anyone, against **end-to-end** content | Yes. The platform holds no keys. | — |

`security.md` states this table, and no interface or document may claim more.

**Accidental disclosure.** No plaintext protected value may reach a log, a temporary file, or an
export without authorization:

- **Logs and errors.**
  - `Protected<T>` keeps decrypted values out of logs and errors (§5).
  - Errors carry codes, never plaintext or ciphertext (CLAUDE.md).
  - Core's logger replaces any `Protected` value, or `ekx1.` envelope, with `[protected]`.
  - The module CI harness fails a module whose captured logs contain a test's protected values.
- **Temporary files.**
  - Encryption and decryption stream in memory. Neither Core nor the storage facade ever writes
    protected plaintext to disk.
  - Where processing truly needs a file, such as making a thumbnail, the file is encrypted with an
    ephemeral key held only in memory, and deleted after use.
  - The API process runs with core dumps disabled, and without heap snapshots or diagnostic reports in
    production. Stage 2.5 recommends encrypted swap.
  - The module CI harness scans the temporary directory after a module's tests.
- **Exports.** Only through Core's export service, with each field's permission applied,
  passphrase-encrypted, delivered once, and recorded (§10).
- **Notifications.** An email, push message, or display never carries a protected value. It links to
  controlled delivery instead. Sending one is an export.
- **Responses and caches.**
  - Protected responses send `Cache-Control: no-store` (ADR 0078 §7a).
  - No server-side cache holds decrypted values. Only keys are cached (§4).
- **Indexes.** Lookup tokens replace plaintext indexes (§5).

### 13. Compatibility

- **Nothing changes until a module or Core feature declares an encrypted field or a `platform` bucket.**
  Existing data stays as it is.
- **Signage** and every existing manifest 8 or 9 module need **no release**. They declare no encrypted
  fields, and their buckets are `public` or `internal` (ADR 0078 §1). Their data has no data class.
  Diagnostics list it as *unclassified*, and nothing is encrypted retroactively.
- **ADR 0029's secret rule is unchanged.** Platform encryption does not turn module configuration
  into a secret store. That would be a separate ADR.
- **Better Auth's schema and queries** are unchanged. Account names, sign-in addresses, verification
  identifiers, and session data stay plaintext, as the registered exceptions of §1, with their risks
  stated there. The recommended reduction of session client data uses Better Auth's own
  session-creation hook, and the expired-row sweep is Core's. Neither changes Better Auth's schema.
- **Existing `sensitive` buckets** using signed URLs may keep them through an authorized `provider`
  exception (§5).
- **Dependencies:**
  - the module protection API needs manifest version 10's permission levels (ADR 0075, 0076, 0078);
  - audit encryption needs ADR 0080's first slice;
  - legal-hold release needs ADR 0077's active-administrator rule;
  - the recovery kit, the key directory, backup separation, restore, and drills need **Stage 2.5**.

## Alternatives

- **Transparent database encryption, or disk encryption, as the answer.** Rejected as sufficient. They
  protect against stolen disks, but not against dumps, backups, `DATABASE_URL`, or SQL injection,
  because the database decrypts for whoever connects. They remain recommended hygiene.
- **`pgcrypto` in SQL.** Rejected. Keys would pass through statements, and reach logs and
  `pg_stat_statements`.
- **Encrypting everything.** Rejected. It costs search and sign-in, multiplies key-loss risk, and
  protects public information that needs no protection.
- **One key for everything.** Rejected. It allows no shredding, no separation between Core and modules,
  and no limit on what one leaked key exposes.
- **A per-person key for everything about a person.** Rejected. Shared records would be destroyed with
  one participant, and records the law requires could be shredded by a request.
- **Storing object keys in object metadata.** Rejected. Shredding would need every copy of the object
  deleted, including backups.
- **Requiring an external key service.** Rejected as a requirement for small churches. It needs an
  account, network access, and skills many do not have. It is supported as an option.
- **Deriving the audit signing key, or the pseudonymization key, from the root.** Rejected. One
  compromise or loss would take all three with it, and their lifecycles differ.
- **Administrator escrow for end-to-end content.** Rejected without qualification (ADR 0078 §8,
  roadmap Stage 8).
- **XChaCha20-Poly1305, or AES-GCM-SIV.** Both are good. Neither is in Node's built-in `crypto`, and
  AES-256-GCM with random nonces and per-key limits is sufficient here. The envelope is versioned, so
  either can be added later.
- **Hard-coding retention periods.** Rejected. Obligations differ by jurisdiction and by data, and
  ownership belongs to modules.

## Consequences

- Encrypted data in a leaked dump, backup, or bucket is unreadable without the key set. The
  plaintext identity exceptions, operational data, and metadata are not. That is the
  realistic threat for a small church's server.
- The church holds a new responsibility: **the recovery kit**. Losing every copy of it and the server
  loses encrypted data permanently. The installer, `pnpm doctor`, and drills make that hard to miss.
- Deletion becomes honest. Requested, committed, and verified erasure are distinct, with dates, and
  held data is never destroyed. Shredding reaches backups once they are confirmed gone, and a restore
  cannot undo it. Where Ekklesia cannot see every copy, it says erasure cannot be verified.
- Personal contact information is encrypted by default. A small, named set of identity fields stays
  plaintext, with its risks stated, and a database leak still exposes them.
- Every plaintext exception to the encryption defaults is visible, authorized by a named person, and
  reviewed.
- Modules gain encryption without handling keys, at the price of declaring fields and record classes,
  running data upgrade steps for transforms, and accepting no range search over encrypted fields.
- Nothing here protects against trusted in-process code or the host administrator, and nothing claims
  to.

## Scenarios

**One person runs everything** (a pastor, a single administrator, local provider):

- The installer prints the kit, and does not finish until two copies are recorded: the pastor stores
  one in a safe-deposit box, and a sealed copy with a trusted elder. Database backups go to a
  separate destination, and the inventory records each one.
- Congregants' phone numbers and addresses in People are encrypted. Their sign-in addresses and names
  in Core are not, and Settings → Data says so.
- A pastoral note about one congregant is sealed under that Person's subject key. A note about a family
  uses a record key.
- A congregant asks to be deleted. People schedules the deletion for 30 days. Then:
  - their subject keys are destroyed and entered in the destroyed-key ledger;
  - their giving records, a legal class, are pseudonymized and kept until the statutory date;
  - a family note mentioning them is unlinked and kept.

  The record shows *deletion requested*, then *deletion committed*. It shows the expected erasure
  date, about five weeks later, and *erasure verified* only once the inventory confirms every older
  backup is gone.
- The pastor places a legal hold on a safeguarding matter, naming the church's insurer as the release
  authority. Months later the insurer confirms in writing that the claim is closed. The pastor records
  that basis and the letter's reference, and the release takes effect after 72 announced hours.
- The server's disk fails. The pastor restores from backup and types the root key from the kit. The
  restore reconciles the destroyed-key ledger against the key-set backup and the last anchor,
  re-destroys the keys of everyone deleted since that backup, checks every domain, and verifies the
  audit against the last digest email. A drill done three months earlier means the steps are
  familiar.
- The pastor cannot read anyone's end-to-end messages, now or ever.

**Several administrators:**

- The root key's backup is split 2-of-3, between the pastor, the operations administrator, and the
  church safe. The signing key is a separate item.
- Releasing a hold needs its recorded basis, and a second administrator who has reviewed it.
- People declares a required exception for Person names, for directory search. At installation the
  administrator reads its risk statement and authorizes it by typing the field's name.
- A volunteer with host access leaves. The signing key is rotated, and the root key optionally too.
  Both are recorded.
- The church later moves to an external key service. A host command re-wraps every domain key under the
  service's root. The old root is retired once its backups expire.

**A future hosted service** uses an external provider with one root per installation. The hosting
operator can still read data while the service runs (§1). That is stated in the service's terms, and
bring-your-own-key is a later decision.

## Decisions still open, with recommended defaults

| Decision | Recommended default |
| --- | --- |
| Key provider for self-hosting | **Local** key file, plus a printed recovery kit. External providers optional. |
| Recovery-kit form | **At least two separately stored copies for every church**, one administrator or many. 2-of-3 shares optional for larger installations. |
| Algorithm | AES-256-GCM, random 96-bit nonces, 2³⁰ messages per data key, counted across processes |
| `personal` data | A separate data class, encrypted by default, readable under `internal` permissions |
| `operational` data | Not encrypted by Ekklesia. Host storage encryption, checked by Stage 2.5. |
| Core identity fields | Plaintext, as the registered exceptions of §1. Session client data reduced to network and client kind at write. |
| Person names (People, Stage 4) | Expected as a required exception, for directory search. People's own design decides, through §5's process. |
| `sensitive` and `personal` fields and buckets | Encrypted by default. Any exception needs a declared reason and risk statement, an administrator's authorization with explicit acknowledgement, an audit record, and a yearly review. |
| `safeguarding` fields and buckets | Always platform-encrypted. No exception exists. |
| Default recovery window | 30 days, configurable per record class |
| Recommended database-backup retention | 35 days: the **expected** erasure horizon, not a guarantee. Erasure is reported verified only on evidence from the backup inventory. |
| Backups Ekklesia does not make | Declared with their retention. *Retention unknown* means erasure cannot be verified. |
| Releasing a legal hold | A recorded, verified basis that the obligation has ended, **and** a second administrator's reviewed approval, or with one administrator a 72-hour announced waiting period |
| `protected` audit retention | `sensitive`: 7 years. `safeguarding`: a reviewed disposal decision, prompted every 7 years. |
| Protected exports | Encrypted with an exporter-chosen passphrase. One atomic redemption by the exporter's session, within 24 hours. No resumption. |
| Restore drills | Quarterly recommended. `pnpm doctor` warns after 6 months without one. |
| Signing-key rotation | Every 2 years, and whenever someone with host access leaves |

## Implementation slices (each its own pull request, none started)

1. **Cryptographic core.**
   - *Scope:* envelope format, AES-256-GCM, AAD binding, the key table, the local provider,
     key-check values, `Protected<T>`, and the doctor checks `encryption.provider`,
     `encryption.keys`, and `encryption.kit`. No consumer yet. Its audit records need ADR 0080's
     first slice.
   - *Tests:*
     - round trips for empty, large, and Unicode values;
     - a tampered tag, nonce, or ciphertext fails with `INTEGRITY_FAILURE`;
     - an envelope moved to another record, field, or owner fails;
     - nonces never repeat across many encryptions;
     - a data key rotates at its limit, with several processes writing at once, and uses reserved by
       a process that stops are counted as spent;
     - Core's logger prints `[protected]` for a `Protected` value or an envelope;
     - `Protected<T>` never prints plaintext through `String`, JSON, `console`, or errors;
     - a missing or wrong root makes encrypted domains unavailable, and public features keep
       working;
     - no key is ever generated to replace a missing one;
     - no key or plaintext appears in any SQL statement, which is checked against the statement log.
2. **Hierarchy, rotation, and shredding.**
   - *Scope:* domain, subject, record, and object keys; root and domain rotation by re-wrapping;
     data-key rotation; re-encryption jobs; destruction with tombstones; the destroyed-key ledger, its
     chain, its copies, and reconciliation; a stub for the hold check; and audit records.
   - *Tests:*
     - rotation at every level loses no data, and needs no module change;
     - a re-encryption job interrupted at any point resumes, with no record lost or double-encrypted;
     - destroying one Person's subject key leaves another's data and every multi-subject record
       readable;
     - a destroyed key reads as *shredded*, not *corrupt*;
     - restoring a dump taken before a shred re-destroys the key before any read;
     - a tombstone keeps no subject or record reference;
     - a ledger copy that is shorter, edited, or forked is detected. A shorter one is repaired from
       the others. A ledger behind the newest anchor, with no copy covering it, leaves encrypted
       domains unavailable;
     - key separation: a module's service cannot reach `core:*` or another module's domain, and HMAC,
       pseudonymization, and signing keys are never used to encrypt.
3. **The audit.**
   - *Scope:* justification and protected-metadata encryption, the pseudonymization-key lifecycle,
     signing-key rotation and compromise marking, and protected retention.
   - *Tests:*
     - rotation never changes a sealed record's hash;
     - redacted queries never decrypt;
     - after a marked compromise, ADR 0080 reports the affected stretch as unprovable;
     - safeguarding audit records are never pruned automatically.
4. **The module protection API.**
   - *Scope:* SDK `seal`, `open`, and `lookupToken`; manifest data classes, field, and record-class
     declarations; the database ABI capability; the permission gate; data upgrade steps; encryption
     exceptions and their authorization; and CI harness checks.
   - *Tests:*
     - `open` refuses a principal without the field's permission;
     - the CI harness rejects an encrypted field's column holding plaintext;
     - a renamed column still decrypts;
     - a field-id change runs as a resumable upgrade step, and the module stays blocked until it
       completes;
     - removing a declaration while envelopes remain fails validation;
     - a subject-scoped field on a multi-subject class fails validation;
     - a field whose reading permission is below its data class's minimum fails validation;
     - an exception declaration without a reason, risk statement, or kind fails validation, and any
       exception on a `safeguarding` field or bucket fails;
     - an unauthorized exception leaves the field encrypted, and a required one keeps the module
       version from activating;
     - authorization without the typed acknowledgement, or without `core.data.encryption.manage`, is
       refused, and each authorization is audited with the statement's version;
     - a changed risk statement needs a fresh authorization;
     - revoking an exception encrypts the existing plaintext;
     - the harness finds a planted protected value in captured logs, or in the temporary directory.
5. **Encrypted buckets.**
   - *Scope:* per-object keys, streaming encryption and decryption, controlled delivery for `platform`
     buckets, signed-URL refusal, and orphan sweeping.
   - *Tests:*
     - a signed URL is refused for a `platform` bucket;
     - an object's copies are unreadable after its key is destroyed;
     - range requests re-authorize;
     - a thumbnail or other processing step leaves no plaintext file behind;
     - public and internal buckets, including Signage's, deliver exactly as today.
6. **Retention, deletion states, and legal hold.**
   - *Scope:* record classes and church settings within bounds, Settings → Data, due-item signals,
     the hold registry, release basis, approval and waiting period, the three deletion milestones, and
     deletion-confirmation wording.
   - *Tests:*
     - a held item is never deleted, and its keys are never destroyed, through the API;
     - releasing a hold without a recorded basis, determination, and evidence reference is refused,
       even with a second administrator's approval or after 72 hours;
     - with a basis, release still needs a second administrator's reviewed approval, or 72 hours with
       one; a safeguarding hold's approver is a custodian where one exists;
     - a hold's expected end never releases it;
     - a setting outside a class's bounds is refused;
     - deletion moves through requested, committed, and erased, each recorded with its time, and is
       never shown as erased before verification;
     - Account deletion never deletes a Person, a household, or church-owned content.
7. **Backup, restore, and drills** (with Stage 2.5).
   - *Scope:* key-set backup, the recovery kit with two recorded copies and its 2-of-3 option, the
     backup inventory and declared external backups, erasure verification, faster erasure, the
     restore procedure, and the drill command.
   - *Tests:*
     - a full restore from dumps, objects, and the kit reads everything;
     - a restore without the root reads public and operational data, and the identity exceptions, only,
       and reports clearly;
     - a corrupted key row fails its key check;
     - partial restores report missing objects and orphans;
     - a restore onto a new cluster re-baselines the event log and the audit sealer;
     - the audit verifies against retained anchors after a restore;
     - a rotation taken mid-backup restores correctly;
     - **restoring older backups that contain formerly valid wrapped keys**: for each of a dump taken
       before one shred, before many shreds, before a domain-key rotation, and during a re-encryption
       job, every since-destroyed key is destroyed again before the first read, every such read returns
       *shredded*, and every other record reads correctly;
     - the same restore, with the ledger file also rolled back to the dump's time, recovers the missing
       entries from the key-set backup or the audit, or stays unavailable;
     - a restore drill never changes the live ledger or inventory;
     - erasure stays *pending* while an older backup's deletion is unconfirmed, becomes *verified* only
       once it is confirmed, and reports *cannot be verified* for an undeclared or unknown-retention
       backup source;
     - faster erasure makes an older dump's encrypted data unreadable with the kit that remains;
     - the installer refuses to finish with fewer than two recorded kit copies.
8. **Protected exports.**
   - *Scope:* Core's export service, encrypted export bundles, single-redemption controlled delivery,
     and server-side destruction.
   - *Tests:*
     - an export cannot be opened without the passphrase;
     - a second download is refused, and of two concurrent requests exactly one succeeds;
     - a forwarded link opens nothing without the exporter's session, and a revoked permission blocks
       the download;
     - no signed URL can be issued for an export;
     - an interrupted download cannot be resumed;
     - the bundle's key is destroyed after redemption, or after 24 hours unredeemed;
     - a field the exporter may not read is never included;
     - each export and each redemption is recorded.
9. **External key providers.** One reference adapter (a Vault-compatible transit service), then others
   on demand.
   - *Tests:*
     - moving from the local provider to an external one re-wraps everything with no data change;
     - an unreachable provider makes encrypted domains unavailable, and nothing else.
10. **Core's personal data.**
   - *Scope:* encrypting invitation and pending-registration addresses (ADR 0079) with lookup tokens;
     reducing session client data through Better Auth's session-creation hook, after confirming the
     pinned release supports it; the expired-session and verification sweep; and the identity
     exception register in Settings → Data and `pnpm doctor`. Needs slices 1 and 2, and ADR 0079's
     implementation.
   - *Tests:*
     - invitation addresses are stored only as envelopes, and acceptance still matches by address;
     - a new session stores only the client network and client kind, and sign-in, rate limiting, and
       ADR 0079's upgrade tripwire still pass;
     - expired sessions and verification rows are gone within a day;
     - every plaintext personal column in Core's schema is in the register, so a new one fails the
       build;
     - a value in `ekklesia_core_user.image` is reported.

Chat's end-to-end encryption is designed in Stage 8. It adds only a test in slice 1 that no platform
key domain, permission, or procedure can be configured to hold Chat keys.
