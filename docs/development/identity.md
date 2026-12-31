# Identity

Phase 4A established Core's identity foundation: a Core-owned Better Auth database schema, a
first-class Core-owned migration source, minimal opaque-identity contracts, and an explicit Better
Auth construction boundary. Phase 4B built the HTTP transport on top of it — see
[API](api.md) and
[ADR 0011](../architecture/decisions/0011-identity-http-transport-and-public-enrollment.md) for
public registration, sign-in, and principal resolution over HTTP. This page covers the identity
foundation itself; see [ADR 0010](../architecture/decisions/0010-core-identity-and-better-auth-adoption.md)
for that architectural decision.

## Ownership

Authentication and identity are a Core platform concern (ADR 0001), not a feature module and not a
surface concern. Better Auth is an implementation detail contained entirely behind
`core/src/identity/`:

- **Modules never import `better-auth`, `@better-auth/*`, or `auth`, and never receive a Better
  Auth instance, session token, or raw database client.** This holds structurally today: modules
  cannot import `core` at all under `scripts/check-boundaries.ts`'s boundary matrix, regardless of
  what Core exposes.
- **Surfaces authenticate through Core-exposed HTTP/API contracts**, never by querying Better
  Auth's tables directly. `apps/api` (Phase 4B, see [API](api.md)) is that transport. The Dashboard
  now owns its browser login/logout UX and uses only `/api/auth/sign-in/email`,
  `/api/auth/sign-out`, and the narrow `/api/v1/principal` contract; modules receive none of those
  controls. Website and Mobile authentication do not exist yet.
- Better Auth's `user` row is an **Account**, a login identity, not the church's record of a person.
  Church membership, ministry roles, contact history, attendance, permissions, and other
  module-specific fields must never be added to the identity tables. Real-world person data belongs
  to the People module, which links a Person to an Account only through the opaque Account
  identifier — see [Accounts and People](#accounts-and-people).

## Accounts and People

[ADR 0074](../architecture/decisions/0074-account-and-person-boundary.md) is authoritative; this is
the working summary.

| | Account | Person |
| --- | --- | --- |
| What it is | A login identity: who is signed in | The church's record of a human |
| Owner | Core | The People module (Stage 4) |
| Identifier | `EkklesiaUserId` | Defined by People; opaque to Core |
| Holds | Display name, one sign-in email and its verification state, sign-in methods, sessions, recovery tokens, preferences, later an account status | Structured names, phone numbers, postal addresses, additional emails and the primary-email choice, households, relationships, photos, custom fields, imports, matching, merges |
| Exists without the other? | Yes: staff logins, installations without People, deliberately unlinked accounts | Yes: children, people who never sign in, imported records |

- **People owns the Account↔Person link.** It stores the `EkklesiaUserId` as plain text in its own
  table, with no foreign key (modules may not reference tables they do not own). Core stores no
  Person identifier, no link, and no "has a person" flag.
- **The Account can grow, but not into a Person.** Core-owned account and security state (account
  status first) may be added as later decisions require. It goes in Core tables keyed by the Account
  identifier, not as new columns on Better Auth's tables (ADR 0010). Data describing the human
  belongs to People and is never added. Exposing any Account field to modules is a separate contract
  decision. `core/tests/account-person-boundary.test.ts` checks three things: that the Account keeps
  its login-identity columns, that no Core table, column, or migration names person data, and that
  the principal given to modules carries no personal or identity data.
- **An Account carries no authority of its own.** Creation order and creation path (setup command,
  invitation, registration) confer nothing. Authority comes only from authorization records about
  the Account — see [Authorization](authorization.md).
- **Deleting an Account must never delete the church's data.** It never takes a Person, module
  data, shared content, another Account, or installation configuration with it. It does have
  effects:
  - the Account's own sessions, sign-in methods, preferences, and the authorization it holds are
    deleted;
  - Core records that outlive it (device approvals) lose their reference;
  - grants it issued to others keep its identifier and are not revoked as a side effect;
  - audit history keeps its identifier.

  References held by **modules** (a People link, a "created by") stop resolving. The owning module
  decides what that means, and Core's job is to tell it — including a module that was stopped at the
  time — through the later lifecycle contract. No deletion flow exists yet, and none ships before
  that contract.
- **What modules see** is still only the principal's `userId`. The contracts that will extend this
  are decided in [ADR 0075](../architecture/decisions/0075-account-contracts-for-modules.md) but
  **not implemented yet**:
  - permission-gated display names, resolved for the viewing principal;
  - an account-status lookup for reconciling the references a module holds;
  - durable account lifecycle events (`core.account.created`, `identity-changed`, `deactivated`,
    `reactivated`, `deleted`) carrying identifiers only, delivered at least once from a platform
    event log. Order is kept per Account, and a failing Account delays only itself. A module that
    was away longer than retention reconciles before it receives anything newer;
  - post-registration steps that never block Account creation. A module may still require its own
    step before exposing its own features.

  No Account deletion or deactivation flow ships before the event log does. The log's storage now
  exists (task 10, [event-log.md](event-log.md)): every committed Account change appends its event,
  identifiers only, and the dispatcher (task 11, [event-delivery.md](event-delivery.md)) delivers
  them to the modules that declare them. An event proves that a change committed, not that Core
  authorized it.

### Vocabulary

"Account" means the login identity (`ekklesia_core_user`). Better Auth's own `account` model —
`ekklesia_core_account` — is a **sign-in method** (a password credential today; a linked social
provider later), never "an account". A **principal** is who a request acts as (anonymous, an
Account, or a paired device), not a stored record. In user-facing UI the Account is "Your account".

## The four Core identity tables

| Better Auth model | Physical table | Ekklesia term |
| --- | --- | --- |
| `user` | `ekklesia_core_user` | Account |
| `session` | `ekklesia_core_session` | Session |
| `account` | `ekklesia_core_account` | Sign-in method (credential) |
| `verification` | `ekklesia_core_verification` | Verification and recovery token |

Declared once, by hand, at `core/src/identity/schema.ts`, and passed explicitly to Better Auth's
Drizzle adapter as `identityAdapterSchema`. Columns, defaults, uniqueness, foreign keys (cascading
delete from `session`/`account` to `user`), and indexes mirror the pinned
`better-auth@1.7.19` generator output exactly; only the table names differ, so ownership is
unambiguous inside the shared `public` PostgreSQL schema. No custom fields are added in this
slice.

## Ekklesia identity contracts

`@ekklesia/contracts` exports the only identity-shaped values available today:

- `EkklesiaUserId` — an opaque, exact string: an Account identifier (ADR 0100). Validate untrusted
  input with `isEkklesiaUserId`, or parse it with `parseEkklesiaUserId`/`safeParseEkklesiaUserId`,
  which return the input itself, unchanged, or refuse it.
- `EkklesiaPrincipal` — a frozen `{ kind: "anonymous" }` (the `ANONYMOUS_PRINCIPAL` singleton) or
  `{ kind: "authenticated", userId }` (built with `createAuthenticatedPrincipal`).

No roles, permissions, organization/campus IDs, group memberships, profile fields, email, session
tokens, or password data are exposed through this contract. Extending it requires a deliberate,
separately reviewed change.

### Imported Account identifiers

Better Auth generates an Account's identifier: 32 characters from `[A-Za-z0-9]`, which a sign-up
can't choose. An identifier never changes. Two cases differ:
- **A new Account**, however it is created (an import or a direct insert included), must meet the
  creation rule, `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`. The database refuses any other, for every role
  (migration 0024, below).
- **An existing Account** keeps its identifier, inside the rule or not, through upgrades and through
  the supported full backup and restore. That restore loads the data before it creates triggers, so
  the rule never sees it (`deploy/README.md`, *Backups*). A data-only restore into an existing schema
  isn't supported.

**Imported identifiers should be opaque and nonpersonal** (ADR 0099; #267):
- **Never** an email address, a name, or anything else that identifies a person.
- **Prefer generated, URL-safe identifiers** for any future supported import.
- **Why:** security audit records keep an Account's identifier after the Account is deleted
  ([ADR 0080](../architecture/decisions/0080-security-audit.md)). Its pseudonymization relies on
  that identifier meaning nothing without the live Account.

This guidance doesn't invalidate any existing identifier. How identifiers outside the current
contract are handled, and that no boundary may transform one, is ADR 0100's decision (#273), below.

### Account identifiers are exact (ADR 0100, steps 273a and 273b)

An Account identifier is opaque and immutable. It addresses exactly the Account supplied, or it is
refused: it is never trimmed, case-changed, normalized, given a replacement character, or swapped for
another ([ADR 0100](../architecture/decisions/0100-exact-account-identifiers.md)). A character is
written `U+XXXX` here, and `[U+00A0]a` is U+00A0 followed by `a`.

**The contract** (`@ekklesia/contracts`, step 273b). A value is an Account identifier exactly when it
is:
- a string;
- well-formed (no lone surrogate);
- free of U+0000;
- 1 to 128 **code points**, not UTF-16 units or UTF-8 bytes.

`isEkklesiaUserId(value)` is that predicate, and every boundary uses it. `ekklesiaUserIdSchema` is a
refinement by it, never a transform, so `parseEkklesiaUserId` and `safeParseEkklesiaUserId` give back
the input itself. Two identifiers are one Account only when they are the same string (`===`): `a`,
`[U+00A0]a`, `[U+FEFF]a`, `Ab` and `ab`, and the composed and decomposed forms of one name are all
different Accounts. This is exactly what PostgreSQL text can hold within the Account table's length,
whatever the cluster's locale.

**What changed in 273b,** against the contract published through 0.2.10
(`z.string().trim().min(1).max(128)`):
- **a value it trimmed is accepted unchanged, as its own identifier:** `[U+00A0]a` names
  `[U+00A0]a`, never `a`, and three spaces are an identifier, never an empty one;
- **a lone surrogate and U+0000 are refused,** which it accepted;
- **65 to 128 astral characters are accepted,** which it refused (they are over 128 UTF-16 units).

**What Core adds** (`core/src/identity/account-identifier.ts`):
- `requireExactAccountId(value)`: the identifier itself, or a sanitized
  `AccountIdentifierNotExactError` (`ACCOUNT_IDENTIFIER_NOT_EXACT`), for identifiers Core produced or
  stored, where anything outside the contract is a fault.
- **The creation rule** for new identifiers (decision 3): `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`, ASCII
  (`ACCOUNT_ID_CREATION_PATTERN`, `meetsAccountIdCreationRule`). It applies only where an identifier is
  created, never to an existing one.
  - **Sign-up:** Better Auth generates the identifier, 32 ASCII letters and digits, and a sign-up
    can't choose it (a client-supplied `id` is ignored; `api-http.integration.ts`). Both of Core's
    Better Auth instances, the runtime's and the bootstrap's, generate it the same way, so there is
    no hook of Core's in that path.
  - **The initial owner** (`pnpm identity:create-initial-owner`): an Account the command creates
    must meet the rule; an existing Account it adopts is held only to the contract.
  - **The database enforces it** (migration `core:0024_account_identifier_alignment`, 273e): a
    `BEFORE INSERT` row trigger on the Account table, `ekklesia_core_user_identifier_creation_rule`,
    `ENABLE ALWAYS`. Its function writes out every permitted character and compares in the "C"
    collation, so the rule is the same on every locale. It fires on insert only: an existing
    Account's updates and deletion are never checked against it, and migration 0013's identifier
    refusal keeps it from being dodged by renaming. It holds for every role and every import,
    direct SQL included; a refused insert is `ekklesia accounts: a new Account identifier must be a
    letter or digit, then up to 127 letters, digits, underscores, or hyphens`, and nothing commits.
    No role holds `EXECUTE` on it, and neither the runtime role nor a module's login can disable or
    replace it. The owner role can disable it, as it can any Core protection (a module's
    migration runs as the owner, but since ADR 0084 P3 the runner refuses a module migration that
    changes it): the integrity check then names it, sealing stops, and Doctor's `events.log` fails
    until it is restored.
- `olderModuleContractsMishandle(value)`: whether a module built **before 273b** trims or refuses a
  valid identifier, for Doctor and the module upgrade procedure (below).

**Three kinds of identifier, kept apart:**

| Kind | Example | What Core does | What Doctor says |
| --- | --- | --- | --- |
| **Outside the contract** | empty, or over 128 code points (only a row inserted directly before migration 0013) | refuses to address it | `accounts.identifiers`: a failure; recovery needs a reviewed procedure |
| **Valid, but older module builds mishandle it** | whitespace at an end (`[U+00A0]a`), 65 to 128 astral characters | handles it exactly | `accounts.identifiers`: a warning, for the module upgrade procedure |
| **Outside the creation rule** | `.`, `a/b`, `café`, a leading `-` | handles it exactly; a new identifier is never one | `accounts.identifiers`: an informational count |

**Where it applies:**
- **Sessions:** a session is its own Account, exactly: the principal and the deactivation check both
  use the session's own identifier, unchanged. A stored identifier outside the contract
  authenticates as nobody, before any status read, never as another Account.
- **HTTP** (`apps/api/src/account-identifiers.ts`):
  - path segments and query values are decoded exactly once, from the request's own URL, with a
    fatal UTF-8 decoder that keeps a leading U+FEFF;
  - an invalid byte or a malformed escape is refused, never read as U+FFFD or as literal text;
  - a path value must agree with the router's own;
  - a query parameter named twice is refused;
  - a JSON body that names an Account is read from its own bytes as strict UTF-8, then parsed,
    where `c.req.json()` would put U+FFFD in place of an invalid byte (`readJsonExactly`). These
    are grant creation, role assignment, and the Account directory's display names, listing (whose
    cursor encodes an identifier), and lookup. An invalid sequence anywhere in the body refuses the
    body; legitimately encoded text, U+FFFD included, is kept exactly, and one leading byte-order
    mark is dropped, as before.

  The decoded value then goes through `isEkklesiaUserId`, unchanged. A refusal is
  `400 INVALID_REQUEST`, before any database access. The origin check, body limit, and admission run
  first, as before. **A valid identifier is not thereby a safe URL segment.** Since 273c, a URL
  carries an identifier in one form, which its position decides: a plain one (`[A-Za-z0-9_-]`) as
  itself, read from the raw request target and never decoded; any other as canonical unpadded
  base64url, in the encoded namespace (`/api/v1/encoded-accounts/<encoded>`, `?encodedUserId=`). A
  non-plain value in a plain position is refused (`400 ACCOUNT_REFERENCE_NOT_PLAIN`), never
  reinterpreted. [Account references in a URL](api.md#account-references-in-a-url-adr-0100) has the
  routes and the decoding rules.
- **Host commands** (`pnpm authorization:bootstrap-owner`, `pnpm accounts:deactivate` and
  `:reactivate`, and the `pnpm events:*` commands, whose `--stream` names an Account): a byte
  sequence that isn't valid UTF-8 doesn't reach a command as itself. Node gives it as U+FFFD, and
  `pnpm`, `npm` and Docker pass it on as U+FFFD's own valid bytes, so it would name another Account.
  So each command first checks its own arguments (`core/src/cli/exact-arguments.ts`):
  - **an argument holding U+FFFD is refused** (ADR 0100 decision 7), however the command was
    started, on every system, and whether or not the raw command line can be read;
  - **where the raw bytes can be read** (`/proc/self/cmdline`, on Linux), each argument must also be
    exactly those bytes, decoded strictly. This doesn't depend on how the runtime decodes its
    command line; with today's Node it changes only which refusal a direct call reports.

  A substitution is caught when it arrives as U+FFFD, or when the raw bytes show it. The identifier
  then goes through the contract, unchanged. ADR 0097 §5's copyable-command rule is unchanged: the
  Dashboard offers a command only for an identifier that is safe in a shell, and never an encoded one.

  **The encoded options** (273c) name any Account with ASCII alone, a genuine U+FFFD included:
  `--account-encoded <encoded>` instead of `--account`; the pair `--user-id-encoded` and
  `--confirm-user-id-encoded` instead of `--user-id` and `--confirm-user-id`; and
  `--stream-account-encoded <encoded>` instead of `--stream account:<identifier>`. A literal value is
  never decoded, and an encoded one is decoded strictly. Exactly one form, each option once, or the
  command refuses before any database work; bootstrap's pairs are never mixed, and it refuses any
  other option. The encoded form is an Account's Dashboard address after `~/`, and `pnpm events:list
  -- --streams` shows it beside each stream whose Account isn't plain.
- **Stored rows:** a grant row's identifier is used exactly, or the read fails (`503`). It is never
  reported as another Account's.
- **Platform-owner authority** (`AuthorizationPlatformOwnerPort.isActivePlatformOwner`): an
  unrevoked owner record, for an Account that isn't deactivated. A record alone is history, not
  authority. The Account directory's gate and Settings' owner-only sections use it, as the evaluator
  already decides.
- **Module APIs:**
  - relationship grants take exactly the Account named, and refuse a value outside the contract;
  - the Account status lookup and display names match every value exactly, so they never answer
    `absent`, or no name, for an Account that exists;
  - a value outside the contract (a lone surrogate, U+0000, empty, or over 128 code points) is
    refused with a `TypeError`, never answered `absent`.
- **Events:** every Account event's `accountId` is delivered exactly as stored (the payload schemas
  use the contract). An event whose stored identifier is outside the contract, or names another
  Account than its stream, isn't delivered; it is deferred as `payload-invalid` (see
  [event-delivery.md](event-delivery.md)). A module's reconciler gets exactly its stream's Account.
- **Doctor** (read-only, and counts only; see [Doctor's Account identifier diagnosis](#doctors-account-identifier-diagnosis-adr-0100-7) below):
  - `postgresql.encoding` checks the database is UTF-8;
  - `accounts.identifiers` counts every kind of finding ADR 0100 §7 names.

  In a database that isn't UTF-8, the encoding is the failure, with its guidance, and no identifier
  is read: `accounts.identifiers` is skipped, because which identifiers Core handles exactly can't be
  established reliably there. (In a `SQL_ASCII` database, reading an identifier that isn't UTF-8 fails
  outright, which would otherwise have hidden the encoding fault behind an unreadable database.) Core
  never converts an encoding.

### Doctor's Account identifier diagnosis (ADR 0100 §7)

`pnpm doctor`'s `accounts.identifiers` check (`core/src/account/identifier-diagnosis.ts` reads,
`core/src/diagnostics/account-identifier-checks.ts` reports). **Counts only:** it never prints, logs,
returns, or stores an identifier, a name, an email, or anything derived from one. **Read-only:** one
`READ ONLY`, `REPEATABLE READ` transaction, rolled back, of `SELECT`s only, so every count comes from
one snapshot; it never modifies, merges, renames, deactivates, or deletes an Account, and suggests no
command that would.

It prints one line per finding that holds, with its count, and nothing for a count of zero, then how
many Accounts it checked. Its status is the most serious finding's, and every other finding stays
listed. **The findings overlap:** one Account can be outside the creation rule, confusable, and
mishandled by older modules at once, so no count is a share of another, and they are never added up.

| Finding | Status | What it counts | What to do |
| --- | --- | --- | --- |
| Outside the contract | `failure` | Accounts whose identifier is empty or over 128 code points: only a row inserted directly before migration 0013 | An installation fault. Core can't address them. Recovery needs an explicitly reviewed procedure; nothing is repaired automatically. They take part in no other finding |
| Refused by this database's capture checks | `warning` | Valid identifiers with a character **this database** classifies as whitespace (`[[:space:]]`) at an end, which migration 0013's and 0019's released capture functions refuse | Their name and email changes and deletion (0013), and their deactivation and reactivation (0019), stay refused until migration 0024 replaces those functions: apply this release's migrations. The finding then retires |
| Mishandled by modules built before 273b | `warning` | Valid identifiers with JavaScript whitespace at an end, or 65 to 128 astral characters | Keep every module not yet rebuilt or verified turned off ([the procedure](../module-development/account-identifiers.md#upgrading-an-installation-that-holds-affected-identifiers)). This persists after the upgrade: Core can't tell which contract each installed module bundled |
| Confusable groups | `pass`, with a line | Groups of distinct Accounts connected through the approved comparisons: identifiers equal after trimming, NFC, or lowercasing, directly or through another in the group (below) | They are separate Accounts, never treated as one. Before 273a, a request naming one could have reached another, so their access may be worth reviewing in Settings → Accounts. A group isn't evidence that anything was misattributed |
| Outside the creation rule | `pass`, with a line | Valid identifiers outside `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$` | No identifier changes are required: they remain valid. Those with a character other than a letter, digit, `_`, or `-` are named by their encoded form in URLs and host commands. Every audited operation records them exactly (#267) |
| Not established | `warning` | A capture function deployed that Core didn't release, or more Accounts than confusable grouping is bounded to | That finding says it wasn't established; it is never reported as a zero. Doctor's integrity checks report a changed function themselves |

**Example**, as this release's Doctor renders it for 16 synthetic Accounts, the counts 273d's lab
found on a disposable installation on the reference image's locale (libc `en_US.utf8`). Before
migration 0024:

```text
  ✓ Database encoding UTF-8
  ! 2 Account identifier warnings
    3 Accounts have valid identifiers that this database's capture checks refuse, because the database counts a character at an end as whitespace: their name and email changes, deletion, and deactivation or reactivation are refused while those checks are the released ones. Migration 0024 replaces them.
    5 Accounts have identifiers that a module built before 273b trims or refuses. Core handles them exactly; a module's own parsing is the contract it bundled until it is rebuilt.
    Keep every module not yet rebuilt against the current package train, or not verified against it, turned off, and turn each back on once it is (ADR 0100, decision 9).
    3 groups of distinct Accounts (7 Accounts), each connected through the approved comparisons: identifiers equal after trimming whitespace, NFC normalization, or lowercasing, directly or through another in the group. They are separate Accounts. Before 273a, a request naming one could have reached another, so their access may be worth reviewing in Settings → Accounts.
    13 Accounts have valid identifiers outside the rule for new identifiers. They remain valid. No identifier changes are required. One with a character other than a letter, digit, `_`, or `-` is named by its encoded form in URLs and host commands.
    16 Accounts checked.
```

After it, the capture finding has retired, and the rest is unchanged:

```text
  ✓ Database encoding UTF-8
  ! 5 Accounts that modules built before 273b mishandle
    5 Accounts have identifiers that a module built before 273b trims or refuses. Core handles them exactly; a module's own parsing is the contract it bundled until it is rebuilt.
    Keep every module not yet rebuilt against the current package train, or not verified against it, turned off, and turn each back on once it is (ADR 0100, decision 9).
    3 groups of distinct Accounts (7 Accounts), each connected through the approved comparisons: identifiers equal after trimming whitespace, NFC normalization, or lowercasing, directly or through another in the group. They are separate Accounts. Before 273a, a request naming one could have reached another, so their access may be worth reviewing in Settings → Accounts.
    13 Accounts have valid identifiers outside the rule for new identifiers. They remain valid. No identifier changes are required. One with a character other than a letter, digit, `_`, or `-` is named by its encoded form in URLs and host commands.
    16 Accounts checked.
```

**Confusable groups, precisely** (`core/src/account/confusable-groups.ts`):
- **Two identifiers are linked** when one of three operations, applied to each, makes them equal:
  JavaScript's `trim()`, `normalize("NFC")`, or `toLowerCase()`. Each operation compares only with
  itself, so `[U+0020]A` and `a` are not linked: trimming leaves `A`, and lowercasing leaves the
  space. Never compatibility normalization (`[U+FB01]` isn't `fi`), a locale-sensitive comparison, or a
  broader confusable-character table.
- **A group** is a connected component of links, with two or more members: ` a`, `a`, and `A` are one
  group of three, through `a`. Each Account is in at most one group, so a group linked by several
  operations at once (`[U+2000]a` and `[U+2002]a`, equal after trimming and after NFC) is counted
  once. The line gives the number of groups and the number of Accounts in them.
- **Only valid identifiers** take part; one outside the contract is a fault, reported as such.
- **Cost:** linear in the number of Accounts: three map lookups each, and a union-find with path
  halving and union by size. Memory holds three map entries per Account, keyed by the derived values
  (never output, dropped when the count is done). Measured at the bound (100,000 Accounts, Node 24):
  about 0.2 s and 38 MB for generated identifiers, and 0.5 s and 58 MB at the contract's longest.
  Past it the grouping stops, releases what it held, and the line says the groups weren't counted;
  every other count stays complete.

**The capture finding, precisely:**
- **The condition** is the one both released functions apply
  (`0013_event_log.sql:151-156`, `0019_account_status.sql:46-50`): 1 to 128 characters, and no
  `[[:space:]]` at either end. A valid identifier passes the length, so Doctor asks the database,
  beside each identifier it reads, whether `[[:space:]]` matches at an end, in the database's default
  collation, as the functions' identifier variable is. It is the one answer Doctor takes from the
  database's locale, by design: the finding is about what this database refuses. JavaScript's `trim()`
  answers differently (U+FEFF and U+202F are whitespace to it, U+0085 isn't), so it is never used for
  this count.
- **It differs by how the database was initialized** (measured, and asserted by the integration
  tests): libc `C` counts only U+0009–U+000D and U+0020; libc `en_US.utf8`, the reference image's,
  adds U+0085, U+2000–U+2006, U+2008–U+200A, U+2028, U+2029, U+205F, and U+3000; builtin `C.UTF-8`
  adds U+00A0, U+1680, U+2007, and U+202F as well.
- **It retires itself.** Doctor counts only while a deployed capture function still has the digest
  its released migration gave it (`LOCALE_DEPENDENT_CAPTURE_FUNCTIONS`, frozen apart from
  `EXPECTED_EVENT_LOG_FUNCTIONS`). Migration 0024 replaced both functions, and the release expects
  their new digests, so the finding stops once it is applied; no released migration is edited. On an
  installation not yet migrated it still counts, and with one function replaced and the other not, it
  names only the remaining one's operations. A function that is neither makes the finding "not
  established", never a zero; an absent one refuses nothing. Doctor's integrity checks report either.
- **Valid identifiers only:** an identifier outside the contract is refused by these functions too,
  and is reported as the fault it is.

**Modules keep the contract they bundled.** A module package bundles its own `@ekklesia/contracts`
(ADR 0049), so a module built before 273b still trims or refuses the identifiers in the second kind
when it parses one itself, until it is rebuilt. Upgrading Core doesn't change that. On an installation
holding such identifiers, incompatible or unverified modules are turned off before the upgrade and
back on once compatible: [The module upgrade procedure](../module-development/account-identifiers.md#upgrading-an-installation-that-holds-affected-identifiers).

**What 273b doesn't finish** (ADR 0100's order: 273a, 273b, 273c, 273d, 273e, then #274, #267, and
task 19d):
- **Audit records naming an Account whose identifier held a character outside the audit writer's
  `[A-Za-z0-9._:@/-]`** (every non-ASCII one, and ASCII ones such as `a b` or `~`) were refused by the
  writer until #267 (ADR 0099), so every operation on such an Account that must be recorded failed
  closed. #267 resolves it: [Account identifiers in the security audit](#account-identifiers-in-the-security-audit-adr-0099-267),
  below.
- **URLs kept their percent-encoded form until 273c,** which gives every identifier that isn't plain
  its encoded URL, in the API and the shell, and the encoded host-command options. A genuine U+FFFD
  still can't be named by a literal argument; its encoded option names it.
- **Doctor's diagnosis is complete with 273d;** the database's creation rule and the
  capture-function corrections are 273e's (migration 0024, below); audit export verification is
  #274's.

**What 273e changes in the database** (migration `core:0024_account_identifier_alignment`, ADR 0100
§8):
- **The creation rule,** above.
- **Both capture checks reconciled:** migration 0013's and 0019's event-capture functions are
  replaced with only their identifier condition changed, from "1 to 128 characters, no
  `[[:space:]]` at either end" to the contract's 1 to 128 code points. A valid legacy Account the
  database's locale refused can again have its name, email, and verification changed, be deleted,
  and be deactivated and reactivated, each with its exact event. Everything else in each function is
  as released: its events and payloads (schema version 1), streams, fences, identifier refusal,
  `SECURITY DEFINER`, search path, owner, and grants. Their pinned digests move with them.
- **Only for UTF-8:** a database whose encoding isn't UTF8 is refused before either change, and the
  migration run changes nothing. Core never converts an encoding.
- **Not repaired:** an identifier outside the contract (empty, or over 128 code points, which only a
  row from before migration 0013 can be) is still refused by the capture, and stays Doctor's fault.
  Its recovery needs its own reviewed procedure, which 273e doesn't design.
- **End to end with #267:** an audited operation on such an Account, a deactivation by
  `pnpm accounts:deactivate -- --account-encoded <encoded>` among them, now completes and is
  recorded exactly.

### Account identifiers in the security audit (ADR 0099, #267)

The audit writer (`core/src/audit/writer.ts`) validates each identifier field by the domain its
value belongs to:
- **An Account's identifier,** in exactly three fields, follows the Account identifier contract,
  `isEkklesiaUserId`: a string, well-formed, without U+0000, of 1 to 128 code points. The fields are
  `actor.id` when the actor's kind is `account`, `subjectAccountId`, and `target.id` when the action's
  registered target kind is `account`. The identifier is recorded exactly as given, whether or not
  the Account still exists: audit history outlives Accounts. It is never trimmed, normalized,
  case-folded, encoded, or replaced. It is not the creation rule, which applies only to new
  identifiers.
- **Every other identifier field** (other actors' ids, the acting session, the permission, the
  idempotency key, targets of other kinds, and every metadata identifier) keeps the writer's shared
  rule, `^[A-Za-z0-9._:@/-]{1,200}$`, unchanged: those are identifiers Core mints or keys it builds,
  never free text.

So every Account the contract accepts can be viewed, inspected, granted to, assigned roles, have its
access revoked, be deactivated and reactivated, sign out, and administer, each recorded exactly; and
an operator can retry or skip its parked event stream. A record that still can't be written fails
its change closed, as before; a best-effort record the writer refuses is logged as refused, never as
a database outage.

**Shown safely, never used as shown** (ADR 0099 decision 7): wherever Core shows an Account
identifier (Account details, Roles & Access, the bootstrap command's success line, and
`pnpm events:list -- --streams`), a character that prints nothing or controls layout is shown as its
code point. That display is never the identifier: links, requests, copies, and host commands use the
identifier itself, or its encoded form. A valid identifier is still not a safe host-command argument:
the Dashboard offers a copyable status command only for identifiers matching ADR 0097 §5's rule.

## Core-owned migrations coexist with module migrations

Identity's schema ships as a first-class Core-owned migration source at `core/drizzle/`, in the
exact Drizzle Kit / Ekklesia migration format ADR 0008 and ADR 0009 define — the same journal,
per-file SHA-256 checksum, and `_ekklesia.json` destructive-policy sidecar every module migration
uses. Core is not a module: it has no `ekklesia.module.json` manifest and is never passed through
module discovery. Instead, `core/src/migrations/core-source.ts` discovers `core/drizzle` directly
under the reserved source identifier `"core"`, and
`core/src/migrations/aggregate.ts`'s `discoverAllMigrations` merges it with the existing module
aggregate, **Core first**. An installed module manifest that ever declares `id: "core"` is rejected
at discovery time so Core and module migration identities can never collide.

The transactional runner, advisory lock, whole-batch SQL execution, and the fixed
`public.ekklesia_core_migrations` history table (ADR 0009) are unchanged: Core's migration honestly
populates the existing `module_id` column with the literal value `"core"`, exactly like a module
populates it with its own module ID. There is exactly one migration system and one executor.

## Validating and applying migrations

```bash
pnpm migrations:validate  # offline; Core's migration plus every module's, Core first
pnpm migrations:plan      # read-only comparison against PostgreSQL applied history
pnpm migrations:apply     # locked, transactional application of the pending batch
pnpm doctor               # includes Core's migration in its discovery/plan checks
```

Both `migrations:plan` and `migrations:apply` connect with fixed, finite defaults — a 10-second
connection deadline, a 10-second client query timeout, and a 10-second PostgreSQL
`statement_timeout` — applied at the one shared construction boundary so no command can omit them.
A `DATABASE_URL` that tries to set `statement_timeout`, `query_timeout`, `connectionTimeoutMillis`,
`connect_timeout`, or an `options` value naming `statement_timeout` is refused with a sanitized
configuration error. Only `statement_timeout` actually overrides the selected policy under the
pinned driver (measured: `?statement_timeout=0` made the server report `0`); the others are rejected
as unsupported configuration and defense in depth — `query_timeout` breaks the client rather than
loosening it, and `connectionTimeoutMillis` pollutes a driver field the pure-JS client never
consults. Unrelated parameters are untouched. This bounds each individual operation; it does **not**
promise that a migration completes within ten seconds across retries or cleanup. Migrations remain explicit operator work and never run at application
startup.

Each pending migration's SQL is sent to PostgreSQL as **one complete batch**, inside the existing
transaction, so the server does all SQL parsing — Drizzle's `--> statement-breakpoint` lines are
ordinary `--` comments to it. No SQL parser exists in this repository, and the marker's bytes keep
their ordinary meaning inside a string literal, dollar-quoted body, quoted identifier, or comment.

No new commands are required to include identity: it flows through the existing migration
commands automatically. A fresh database applies the Core identity migration through
`pnpm migrations:apply` like any other pending migration; a second application is a genuine no-op.
Doctor, planning, and importing any identity module never create the identity tables — only an
explicit `pnpm migrations:apply` mutates the database.

## Upgrading the Better Auth schema

Better Auth schema changes must never be applied to production directly. Follow this workflow
whenever the pinned Better Auth version changes:

1. Deliberately update the pinned `better-auth`, `auth`, and `drizzle-kit` versions in
   `core/package.json`.
2. Regenerate the canonical schema with the pinned local CLI:
   `pnpm --filter @ekklesia/core identity:schema:generate` (writes a local, gitignored
   `core/.identity-schema-reference.ts` — never committed).
3. Review the diff between that reference file and the checked-in
   `core/src/identity/schema.ts`, deliberately updating the latter (table names, relations, and
   any structural change) while preserving Core's explicit `ekklesia_core_*` naming.
4. Generate a new forward-only Core migration:
   `pnpm --filter @ekklesia/core identity:migration:generate` (drizzle-kit, writes into
   `core/drizzle/`). Add the matching entry to `core/drizzle/meta/_ekklesia.json`, declaring
   `{"mode":"none"}` or `{"mode":"approval-required","reason":"..."}` for any destructive change.
5. Validate and test it through Ekklesia's existing migration system:
   `pnpm migrations:validate`, `pnpm identity:schema:validate`, and
   `pnpm test:migrations:integration`.
6. Never edit an already-applied migration. Editing changes its checksum, and Core's runner
   refuses an applied migration whose packaged bytes no longer match its recorded history.

`pnpm identity:schema:validate` automates steps 2–3 as a read-only check: it regenerates Better
Auth's canonical schema into a temporary, package-local directory with the pinned local CLI,
structurally compares every core model's columns, types, nullability, defaults, foreign keys, and
indexes against the checked-in schema, and always removes the temporary output — no `DATABASE_URL`
required. It is part of `pnpm verify`.

**Why this matters more since Better Auth 1.7.3.** Better Auth now validates its database schema
when it starts, in every environment including production, and **refuses authentication requests**
while the schema mismatches (`advanced.database.validateSchema`, on by default). For the Drizzle
adapter it compares the schema object Ekklesia passes in (`identityAdapterSchema`) with what it
expects, without querying the database. A drift that `identity:schema:validate` would catch in CI
therefore becomes a sign-in outage in production if it ships. Never disable that validation to get
past a mismatch. Fix the schema.

### Upgrading the Better Auth package itself

Besides the schema workflow above, every Better Auth upgrade must keep what the previous release
wrote working:

- **Continuity tests.** `core/tests/identity-better-auth-continuity.test.ts` (in `pnpm verify`) and
  `apps/api/tests/identity-upgrade-compatibility.integration.ts` (in
  `pnpm test:migrations:integration`) prove that the installed release accepts password hashes,
  signed session cookies, cookie names and attributes, reset links, and verification links
  produced by an earlier release. Their fixture,
  `core/tests/fixtures/better-auth-1.6.23-artifacts.json`, was produced by 1.6.23's own functions.
  **Never regenerate it with a newer release:** its value is that it is old. When a later upgrade
  needs to prove continuity from the release being replaced, add a second fixture for that release
  beside it.
- **ADR 0079's premise.** `core/tests/identity-transaction-adapter.integration.ts` proves that a
  Better Auth sign-up through an adapter built on a Core-owned transaction rolls back and commits
  with it, on a single connection. It is a tripwire for the dependency, not ADR 0079's
  implementation-stage proof, which must still be done against the release installed when
  enrollment is built. The source facts ADR 0079 §1 relies on were re-read on 1.7.18 and again on
  1.7.19: the Drizzle adapter still defaults to `transaction: false`, `createAsIsTransaction` is
  unchanged, and the schema check that `runWithTransaction` now awaits first (1.7.3 and later)
  compares the schema object without issuing a query.
- **No raw database errors on the console.** The same integration file proves that when a session
  lookup's second query (Better Auth's "fallback join" for the user) fails, nothing printed
  through `console` contains SQL or bound values, only Ekklesia's sanitized identity message
  (#159; releases up to 1.7.18 also printed the raw Drizzle error). A release that brings the raw
  print back fails this test.
- **Telemetry stays off.** `core/tests/identity-telemetry.test.ts` fails if the installed release
  reports anything from Core's identity runtime. Its control fails if the release reports another way
  than the test watches; then read the release's telemetry source again, and check that both halves of
  `core/src/identity/telemetry.ts` still switch it off
  ([Security](security.md#the-sign-in-librarys-telemetry-stays-off)).
- **Release age.** pnpm refuses packages younger than its minimum release age. Adopting a release
  on its first day therefore needs exact-version entries under `minimumReleaseAgeExclude` in
  `pnpm-workspace.yaml`, with a comment saying why. Never exclude by package name or range.
- **Duplicate sign-in methods.** From 1.7, Better Auth refuses an account lookup that matches more
  than one row for the same `(provider_id, account_id)`. Before deploying an upgrade, run this
  read-only query, which must return no rows:
  `select provider_id, account_id, count(*) from ekklesia_core_account group by 1, 2 having count(*) > 1;`
  The upgrade-path harness runs the same query on the restored 0.2.8 fixture, in both its layers
  ([Testing](testing.md#the-upgrade-path)). That proves the query and the fixture, not a real
  installation: run it on the real database before deploying.
- **Advisories.** Review Better Auth's security advisories against Ekklesia's actual configuration,
  which has no plugins, no social providers, no secondary storage, no cookie cache, and in-memory
  rate limiting, and record the result in the upgrade pull request.

## Required identity configuration

`createIdentityConfig` (`core/src/identity/config.ts`) validates three explicit values before
`core/src/identity/runtime.ts`'s `createIdentityRuntime` constructs Better Auth. This document
intentionally contains no real values — configure them per environment, never commit them:

| Value | Requirement |
| --- | --- |
| Secret | At least 32 characters, high entropy (for example `openssl rand -base64 32`). No built-in default is ever provided; a missing or too-short secret is rejected explicitly. |
| Base URL | Exactly one canonical `http`/`https` **origin** — scheme, host, and non-default port only. In production, `https` is required and loopback/unspecified hosts are rejected. |
| Trusted origins | One or more canonical `http`/`https` origins. Wildcards are rejected in this slice. In production, `https` is required and loopback/unspecified hosts are rejected. |

**"Canonical origin" is literal**: the value must equal the WHATWG URL parser's own origin
serialization of itself. A path (`https://id.example.test/auth`), a bare trailing slash
(`https://id.example.test/`), a query, a fragment, embedded credentials, an explicitly written
default port (`https://id.example.test:443`), or non-canonical case is rejected with
`BASE_URL_INVALID`/`TRUSTED_ORIGIN_INVALID` rather than normalized behind your back — so the stored
value always matches what a browser actually sends in an `Origin` header.

Production rejects loopback and unspecified hosts by classifying the address, not by comparing it
against a short list: `localhost` and the whole reserved `.localhost` namespace (RFC 6761), all of
`127.0.0.0/8` (not just `127.0.0.1`), `0.0.0.0`, `::1` in both compressed and expanded spellings,
`::`, and IPv4-mapped forms such as `::ffff:127.0.0.1`. Local development origins (for example
`http://localhost:3000`) are only accepted when the caller explicitly passes
`environment: "development"` — never silently. Every configuration failure raises a sanitized
`IdentityConfigError` carrying only a stable code, never the offending value.

This is a guarantee about the *shape* of the configured value and nothing more. It does not resolve
DNS and does not prove reachability: a public hostname that resolves to a loopback or private
address passes this validation, and a firewall, network policy, or reverse proxy — not URL
parsing — is what actually determines who can reach a deployment.

Secret rotation (Better Auth's plural `secrets` list) and cross-subdomain cookies are deferred; see
ADR 0010. The Dashboard flow in ADR 0034 deliberately retains a host-only cookie: a future
deployment must not assume sibling subdomains share a session.

## The identity runtime (Core's Better Auth transport boundary)

`@ekklesia/core/identity` publicly exports `createIdentityRuntime({config, db})`
(`core/src/identity/runtime.ts`), which constructs Better Auth explicitly and returns a frozen
`EkklesiaIdentityRuntime` exposing exactly two Fetch-standard capabilities:
`handleAuthRequest(request): Promise<Response>` (delegates directly to Better Auth's handler; its
normal responses, including its own error responses, pass through unmodified) and
`resolvePrincipal(headers): Promise<EkklesiaPrincipal>` (never silently downgrades a database
outage to an anonymous result — see ADR 0011 and [session resolution](#how-a-principal-is-resolved)
below). Neither method, nor anything else
exported from `@ekklesia/core/identity`, exposes `auth.api`, Better Auth's session/user types, the
Drizzle adapter, the raw database, a session token, or Better Auth configuration. `apps/api` is the
only current consumer of this boundary; see [API](api.md).

Core still returns Better Auth's normal `Response` to that consumer. At the browser-facing API
composition boundary, [ADR 0034](../architecture/decisions/0034-host-owned-browser-authentication.md)
defines exactly two exceptions. First, any body-bearing successful `2xx` from
`POST /api/auth/sign-in/email` preserves Better Auth's status, headers, and HttpOnly `Set-Cookie`
but replaces its token/user JSON with fixed `{"ok":true}`. Second, only an allow list of Better
Auth endpoints is reachable (`apps/api/src/auth-endpoints.ts`, #193). Every other route, including
the token-bearing `get-session`, `list-sessions`, `update-session`, and `change-password` and the
password oracle `verify-password`, receives a sanitized `404` without reaching Better Auth. See
[Security § Only reviewed Better Auth endpoints are reachable](security.md#only-reviewed-better-auth-endpoints-are-reachable).

Failures and every other supported auth endpoint retain their native semantics. The Dashboard
ignores even the normalized sign-in body as identity and re-resolves `/api/v1/principal`, the only
supported browser session read; no session token is exposed to browser application JavaScript or
added to a module context.

Construction also explicitly configures four things the pinned release would otherwise leave on an
environment-sensitive or implicit default, all covered by [ADR 0012](../architecture/decisions/0012-identity-origin-csrf-protection-under-test.md)
and [API](api.md#logging):
`advanced.disableCSRFCheck`/`disableOriginCheck` are both pinned to `false` (the default silently
skips both under a test runner), Better Auth's `logger` is replaced with one that drops its message
and arguments and emits only a fixed, generic string for error-level events, `onAPIError: { throw:
true }` routes a genuinely unexpected failure out to `handleAuthRequest`'s own sanitized boundary
instead of letting Better Auth's `better-call` transport dependency log it raw through a path no
`logger` configuration can reach, and `emailAndPassword` takes the password policy's options
(below): the seam on `password.hash`, and Better Auth's own bounds pinned to 15 and 512 as outer
guards instead of left on its fallback default.

`createIdentityDrizzleDatabase` (`core/src/identity/database.ts`) also accepts an optional
`operationTimeoutMs`, applied as both `pg`'s `query_timeout` and `statement_timeout` — bounding a
hung or slow query, which `connectionTimeoutMs` alone cannot do since it only bounds establishing
the connection. `apps/api` sets both timeouts explicitly (see [API](api.md)); an invalid value is
rejected the same sanitized way an invalid connection string already is. It also accepts an optional
`transport` policy — the PostgreSQL TLS decision described in
[API § Database transport](api.md#database-transport-tls); every production executable passes one.

## How a principal is resolved

`resolvePrincipal(headers)` returns the anonymous principal for a missing, expired, revoked, or
malformed session, and throws a sanitized `PRINCIPAL_RESOLUTION_FAILED` for an infrastructure
failure. Telling those apart takes explicit work, because Better Auth's `getSession` swallows
internal failures and returns `null` for them exactly as it does for a genuinely absent session.

1. **No cookies, or only unrelated cookies → no identity database work at all.** `Cookie: x=y` is
   not evidence that Better Auth ever attempted to resolve an Ekklesia session, so its `null` is
   unambiguous and the anonymous principal is returned immediately. An unauthenticated caller
   cannot drive identity database load with a cookie header they chose themselves.
2. **The configured session cookie is present, and Better Auth returned `null` → the ambiguous
   case, and only then is the session store checked.** Detection is an exact, whole-name cookie
   comparison (RFC 6265 parsing; names are case-sensitive and never percent-decoded), so
   `better-auth.session_token_x` and `x_better-auth.session_token` are correctly *not* the session
   cookie. The name itself is derived from the same options object passed to Better Auth, via its
   own exported `getCookies` helper — including the `__Secure-` prefix an `https` base URL implies
   — so there is no second copy of it to drift.
3. **The check reads the real session relation**, not `select 1`: it plans a read of the exact
   columns the Better Auth adapter depends on under a `where false` predicate. PostgreSQL resolves
   the relation, every named column, and the caller's `SELECT` privilege while matching zero rows,
   so no session row, token, or user id can be read, logged, or enumerated by the check. It runs on
   the injected pool — never a second connection — under a bounded 3-second timeout.

A missing session table, a dropped or drifted column, a revoked `SELECT` privilege, an unreachable
database, and a query timeout therefore all produce a sanitized
`503 {"code":"PRINCIPAL_RESOLUTION_FAILED"}` — never a silent anonymous result. The response body,
logs, and error carry no relation name, column name, SQL, driver message, host, or stack. See
[ADR 0018](../architecture/decisions/0018-identity-session-resolution-and-database-transport.md).

### A session is its own Account (ADR 0100, steps 273a and 273b)

When Better Auth resolves a session, Core first checks its identifier with `isEkklesiaUserId`. One
outside the contract resolves as **anonymous**, with no status read, never as another Account. Then
the status read below, and the principal, use that same value, unchanged: a session of `[U+00A0]a`
is `[U+00A0]a`'s, never `a`'s.

### A deactivated Account authenticates as nobody (ADR 0088 §4)

When Better Auth resolves a session, Core then reads that Account's status (one indexed read of
`ekklesia_core_account_status`, under the same 3-second bound). A deactivated Account resolves as
**anonymous**, whatever session it presents. A status that cannot be read is
`PRINCIPAL_RESOLUTION_FAILED`, never an active Account. This is the guarantee; two more layers keep
sessions from existing at all:

- **Better Auth's session hook** refuses a deactivated Account's sign-in with
  `403 {"code":"ACCOUNT_DEACTIVATED"}`, after its password is checked, exactly as
  `EMAIL_NOT_VERIFIED` is. The shell says the account cannot sign in. The boundary records
  `auth.signin.failed`, reason `account-inactive`.
- **The session table refuses the insert** (`ekklesia_core_session_refuse_deactivated`, a definer
  trigger). It locks the Account's user row before reading status, and the status row's own trigger
  takes that row `FOR UPDATE`, so a sign-in racing a deactivation, by the command or by a direct
  insert, is either refused or committed first and then deleted by it. The refusal raises SQLSTATE
  `EKD01`, which the identity runtime answers with the same `403 ACCOUNT_DEACTIVATED` (recorded as
  `account-inactive`); every other failure stays a sanitized `500`. Both triggers refuse to run
  outside `READ COMMITTED`.
- **The status row ends every session** (`ekklesia_core_account_status_end_sessions`), however it
  was written. Better Auth's own allow-listed endpoints (`auth-endpoints.ts`), which read sessions
  without Core, therefore never find one for a deactivated Account.

Password reset revokes sessions and creates none, and verification never signs in, so neither
restores access. A device principal is a separate path and is unaffected.

### What a session keeps, and for how long (ADR 0081 §1)

- **Only the client's network and browser family.** Better Auth would store the address and the
  user-agent header of whoever signs in. The same session-creation hook replaces them before the row is
  written: `ip_address` holds the IPv4 `/24` or IPv6 `/56` network, and `user_agent` holds a short text
  such as "Firefox on Linux". They are the two values the security audit records, made by the same
  functions (`core/src/audit/client.ts`). Migration `core:0031_session_client_reduced` reduced the
  sessions already stored, because a session in use is extended and could otherwise have kept its full
  values indefinitely. An earlier release's API that still runs while the migration is applied, or runs
  again afterwards, stores full values once more: the hourly pass below reduces those the same way.
  Rate limiting is unaffected: it reads the address from the request.
- **Not after it has expired.** Better Auth refuses an expired session, and an expired verification or
  reset row, but deletes one only when it is presented again. The API deletes all of them when it has
  started and then every hour (`core/src/identity/expiry-sweep.ts`), over its own pool. This ends
  nobody's access and changes no response, so it records nothing in the security audit. A pass that
  fails writes one fixed line and the next one tries again. While no API runs, nothing is deleted; the
  next start does it.

A backup keeps what the database held when it was made, until the backup itself is deleted.

## Account status: deactivating and reactivating (ADR 0088)

```sh
pnpm accounts:deactivate -- --account <account-id>
pnpm accounts:reactivate -- --account <account-id>
# an identifier that isn't plain, by its encoded form (ADR 0100 §8):
pnpm accounts:deactivate -- --account-encoded <encoded>
# reference deployment:
docker compose run --rm migrations node core/dist/cli/account-status.js --deactivate --account <account-id>
```

- **The host operator only.** No HTTP route changes status, and no permission does yet: an
  administrator-facing path arrives with ADR 0077's permissions (tasks 17, 19, 21). The command runs
  as the database's **owner** role (`EKKLESIA_MIGRATION_DATABASE_URL`, or `DATABASE_URL` in
  single-role mode) and refuses the runtime role, because the runtime role, whose credential is in the
  process modules run in, holds only `SELECT` on the status table.
- **Deactivation** ends every session the Account holds and refuses new ones. It keeps the Account,
  its sign-in methods, preferences, grants, role assignments, and everything modules hold.
- **Reactivation** lets it sign in again. It restores no session and grants nothing.
- **Each change** writes `account.deactivated` (with `account.sessions.end` when sessions ended) or
  `account.reactivated` as the `operator`, and appends `core.account.deactivated` or
  `.reactivated` to the Account's stream, in one transaction. A repeated change writes nothing.
- **The last active platform owner cannot be deactivated** (`ACCOUNT_STATUS_LAST_ACTIVE_OWNER`) until
  task 26 replaces that rule. An active owner is an unrevoked owner row whose Account is not
  deactivated.
- **New requests and sign-ins are refused at once**, and the sessions are deleted in the same
  transaction. **An open realtime stream** is bounded eventual disconnection, not immediate
  revocation: it was authorized when it connected and may stay open up to five minutes from then.
  Traffic does not extend that, and its reconnect is refused (ADR 0088 §4).

## Compromise recovery: every session and every password (ADR 0102 §15)

```sh
pnpm accounts:end-every-session -- --reason recovery
pnpm accounts:invalidate-passwords -- --reason recovery
# reference deployment:
docker compose run --rm migrations node core/dist/cli/account-recovery.js --end-every-session --reason recovery
docker compose run --rm migrations node core/dist/cli/account-recovery.js --invalidate-passwords --reason recovery
```

- **For recovery from a compromise only,** run by the host operator with the API stopped or isolated,
  as the recovery procedure does. `--reason recovery` is required, once: nothing runs either command
  by default. Like `accounts:deactivate`, each runs as the database's **owner** role and refuses the
  runtime role.
- **`accounts:end-every-session`** deletes every session and every outstanding verification and
  password-reset token, in one transaction. Better Auth keeps sessions in the database and caches
  none in its cookie, so a running API refuses each ended session on its next request. Every Account,
  sign-in method, and password stays; everyone signs in again.
- **`accounts:invalidate-passwords`** also replaces each password with the hash of a random value
  that is never kept, a different one for each Account, so no password, old or guessed, signs in.
  The Account and its sign-in method stay, so each person sets a new password through the ordinary
  reset, under the password policy (ADR 0101). A reset link sent before the command no longer works.
  Only a password that is there is replaced: a credential row whose password is null or empty has no
  password sign-in, and is left as it is and not counted, so no Account gains one.
- **A sign-in in flight** either commits first, and its session is then ended, or waits for the
  command and is a sign-in after it: each takes every Account's user row `FOR UPDATE`, in identifier
  order, as deactivation takes one (ADR 0088 §4).
- **Replacing the identity secret** (`EKKLESIA_IDENTITY_SECRET`) is the installer's step, not these
  commands': `ekklesia-install rotate` (deploy/README.md, "Replacing credentials"). A cookie signed under the old secret is refused once the API starts with the new one,
  even while its session row still exists (`apps/api/tests/recovery-credentials.integration.ts`).
- **Each run is recorded** (see [the security audit](security-audit.md)). A failure changes nothing.

## Resetting a platform owner's password at the terminal (ADR 0117)

```sh
pnpm accounts:reset-owner-password -- --email owner@example.org --reason lost-access --operator "<name>"
# reference deployment, from deploy/:
docker compose run --rm -it migrate node core/dist/cli/reset-owner-password.js \
  --email owner@example.org --reason lost-access --operator "<name>"
```

For an owner who has lost their password when mail can't deliver a reset link, and for compromise
recovery after `accounts:invalidate-passwords` (`--reason compromise`). It needs only the database:
no mail, no running API.

- **A platform owner only.** An unrevoked owner, not deactivated, with a password sign-in: a password
  credential record that holds a password, never one without (that would add a sign-in). Any other
  Account is refused before a password is asked for, and again inside the transaction, with nothing
  changed. Other Accounts reset theirs with the emailed link.
- **The host operator only.** It runs on the server, with the `migrate` service's connection, the
  one `identity:create-initial-owner` uses. No route, API endpoint, or Dashboard action reaches it.
- **At a terminal only.** The new password is typed without echo, checked by the policy straight
  away (up to 3 attempts), and confirmed. It is never read from an argument (`--password` is refused),
  an environment variable, a file, or a pipe. Run it with `-it` on the reference deployment.
- **Better Auth's own reset, through the seam.** In one transaction, an in-process Better Auth
  instance requests a reset for the owner, keeping the token in the process instead of mailing it, and
  completes it. The policy runs on `/reset-password` as for any reset; a refused password changes
  nothing.
- **What it ends:** every session the owner holds and every outstanding password-reset token for them.
  Nobody is signed in: the owner signs in normally afterwards. Better Auth's reset also deletes every
  expired verification row, as each reset does.
- **What it records:** `auth.password.reset.request`, `auth.password.changed`, and
  `account.password.operator-reset` (with the counts and the reason), all as the `operator`, with the
  `--operator` label and the operating-system user. No record names the owner as the actor.
- **What it never changes:** another sign-in method, the Account, its address or verification state,
  roles, or grants. Ekklesia has no two-factor authentication; when it does, its ADR decides how this
  command treats a second factor.
- **In a compromise,** run it with the API stopped or before the installation is published: a sign-in
  already in progress can outlast the reset, as with an emailed reset.

## What is and is not operational

Email/password sign-in, principal resolution, sign-out, the Dashboard's host-owned browser flow,
email verification, and password recovery are operational — see [API](api.md), ADR 0034, and
ADR 0038. Public registration remains a future product policy, not a production capability: it is
disabled by default, may be explicitly enabled only for development/test, and production rejects it.
No invitation flow, social or OAuth provider, passkey, magic link, two-factor authentication,
email-change verification, or roles/groups/teams/tenants model exists.

> **Decided, not built:** [ADR 0079](../architecture/decisions/0079-invitations-and-email-first-registration.md)
> designs invitations and **email-first** public registration.
> - Both rest on Core-owned, hashed, single-use enrollment credentials. Accounts are created through
>   the ADR 0035 sign-up instance, already verified.
> - Registration is an installation setting, `off` by default. Production may enable it only with
>   working mail, a durable rate limiter, and an HTTPS origin.
> - Password-first `/sign-up/email` stays disabled in production.
>   Its password rules are now
>   [ADR 0101](../architecture/decisions/0101-password-security-policy.md)'s, below.

## The password policy (ADR 0101)

**Task 24a is complete** (2026-11-30): pull requests 1 (the policy and its paths, #308), 2 (the
bundled common-password list, #312), and 3 (the optional breach check, #316) are merged. The Stage
2.5a installer, not yet built, asks the operator whether to turn on the breach check.

[ADR 0101](../architecture/decisions/0101-password-security-policy.md) decides every newly set
password with one function, `evaluateNewPassword` (`core/src/identity/password-policy.ts`).

**Where it is enforced (§2).**
- **The seam:** `core/src/identity/password-enforcement.ts` sets Better Auth's documented
  `emailAndPassword.password.hash` on every Core instance (the runtime, and the host commands' sign-up
  instance).
- **Classification:** the seam classifies each call by Better Auth's own endpoint context.
  - **Evaluated:** `/sign-up/email`, `/reset-password`, `/change-password`.
  - **Passed through:** `/sign-in/email`, whose hash is only for timing.
  - **Refused with a `503 PASSWORD_CHECK_FAILED`:** anything else, including a call with no endpoint.
- **What a refusal leaves:** a refused password is never stored, a reset token stays unspent, and no
  session ends.
- **The guards:**
  - `tests/password-policy-builder.test.ts`: every instance takes the one options builder;
  - an upgrade test pins the pinned release's `password.hash(` call sites.

**The Account context (§2a).**
- **From its authoritative source:**
  - a reset: Better Auth's own token and Account lookups, repeated;
  - a change: the session's Account row, re-read;
  - a creation: the request body.
- **Any lookup failure fails closed** with the `503`. The installation's context is the configured
  origins and the church's name (ADR 0102 §9, migration 0025), read for each password, since the
  owner can change it at any time. No name set is "not configured"; a read that fails fails the
  check closed, with the same `503`. The initial-owner command reads it once, before asking for a
  password, and stops (`INSTALLATION_READ_FAILED`) if it can't.

**What it refuses (§3, §5).**
- **Length:** fewer than 15 or more than 128 code points of the NFKC form Better Auth hashes.
- **Predictable:** the sign-in address or its local part, and passwords made entirely of context
  words with a bounded decoration. Never a substring.
  - **The decoration:** at most 6 digits and 3 symbols at the two ends together, never removed only
    in part. A character at a context word's edge stays the word's, so `3kklesia2015` is refused.
  - **`@`** stands for `a` (`Gr@ceChurch2015!`), and still also reads as nothing, so an address's `@`
    between two context words still joins them (`PatSmith@GraceChurch`).
- **Expected constructions:** nothing but whitespace and separators, one unit repeated, or one run
  along the alphabet, the digits, or the keyboard's rows. These are refused as `PASSWORD_COMMON`.
- **Common passwords (§4):** a password on the bundled list, on the whole password, as received, as
  its NFKC form, or as that form lower-cased. Refused as `PASSWORD_COMMON`. The list is looked up
  after the rules above, so it only adds refusals.
- **Better Auth's own bounds** are outer guards: 15 and 512 UTF-16 code units.

**The common-password list (§4).**
- **What it is:** the most prevalent passwords in Pwned Passwords, as SHA-1 hashes truncated to 8
  bytes, in `core/data/password-list/`. How it was made, how to rebuild it, and how effective it
  measured are in [its own document](../../core/data/password-list/README.md).
- **Checked before use:** `core/src/password-list/password-list.ts` pins the file's SHA-256 and entry
  count. It is loaded once, kept in memory, and looked up with no network.
- **If it is missing, unreadable, or not the pinned list,** no password is checked against anything,
  and every attempt to set one fails closed:
  - **the seam** answers `503 PASSWORD_CHECK_FAILED`, and a reset token stays unspent;
  - **the host commands** stop at the first password entered, saying the list must be restored;
  - **the API** still starts, and logs one fixed line, `[PASSWORD_LIST_UNAVAILABLE] …`;
  - **Doctor** fails `identity.password-list`, so the installation reads as not ready;
  - **sign-in** is unaffected: its hash never reads the list.

  Restoring the release's own files, and restarting the API, ends it. A failure is kept for the
  life of the process.
- **In the image:** `deploy/Dockerfile` copies `core/data/` beside `dist/`, and
  `scripts/check-image.sh` loads the list inside the image, as its runtime user, with no network.
- **What it catches is measured, not promised.** In its measurement it refused 0.26% of a sample of
  long compromised passwords, and §5's rules 0.84%. That is empirical, about that sample. It doesn't
  establish the strength of the passwords that pass: a password no list holds may still be weak.
  The long tail is the optional breach check's (pull request 3).
- **These choices were approved on review of PR #312:**
  - 1,000,000 entries;
  - `PASSWORD_CHECK_FAILED` for a failed list;
  - a failure kept until restart;
  - Doctor's `failure`;
  - the loader outside `core/src/identity/`;
  - no further rule for separator-heavy passwords.

  ADR 0101's status and §4 record them.

**The optional breach check (§6).** `core/src/password-breach/`, off unless the operator sets
`EKKLESIA_PASSWORD_BREACH_CHECK` (deploy/README.md, "The password breach check").
- **When it runs:** only after every local check has passed. A password the local checks refuse
  never causes a request.
- **What it asks:** the 5-character SHA-1 prefix of the NFKC form, and of the form as received when
  that differs, with padding: at most two requests, sent together.
- **What it decides:**
  - **found** (count of at least 1, by either variant): refused as `PASSWORD_COMPROMISED`;
  - **not found:** accepted;
  - **degraded** (timeout, unavailable, an invalid answer, or `busy`): accepted on the local checks,
    and reported as `auth.password.check.degraded` with its cause.
- **It never throws.** A failure anywhere in it, a bug included, is a degraded outcome, so it can
  never make the seam answer `PASSWORD_CHECK_FAILED` or stop a reset.
- **One checker per process** (`createPasswordBreachChecker`), built by the API's composition root
  and by the host command from the setting:
  - 2 seconds per evaluation, shared by its requests and any wait for a slot;
  - 4 requests in flight. An evaluation's slots are released only after its outcome has reached the
    breaker;
  - at most 60 requests sent in any rolling 60 seconds, all or nothing for an evaluation's two
    requests. Capacity is reserved atomically when an evaluation begins, and returned if it sends
    nothing; a request counts from when it is sent, so one that waited for a slot is counted from
    then;
  - a breaker: after 3 consecutive degraded checks, 60 seconds of `unavailable` without a request,
    then one designated probe. An evaluation rechecks the breaker just before it sends. Only the
    probe's result closes the breaker or reopens it; while the probe is out, nothing else is sent;
    and a result from before the breaker last opened or closed changes nothing;
  - a direct HTTPS connection: proxy environment variables are ignored.
- **The handoff.** A host command checks the password early (`evaluateNewPasswordForHandoff`), then
  creates the Account inside `runWithPasswordHandoff`. The seam re-runs every local check, and reuses
  that check's breach outcome:
  - only once, for the identical candidate, within 5 minutes, and only from the async context;
  - so the range service is asked once, by the early check, never inside the creating transaction;
  - nothing in a request can create or supply one.
- **One measured answer, a sample:** the padded answer for prefix `00000` on 2026-11-30 was 105 KB,
  2,686 lines, more than ADR 0101 §6's estimate of 30 to 45 KB. It is not every answer's size: other
  ranges may be larger or smaller. The 1 MiB cap is about ten times that sample.
- **Doctor's `identity.breach-check`:**
  - **off:** passes;
  - **on:** probes a fixed prefix (`00000`), which no password chose. Reachable passes, and
    unreachable warns, since the check fails open;
  - **a malformed setting:** fails.

**Existing passwords (§9)** are never re-checked. Sign-in is unchanged, and an 8-character password
still signs in.

**Audit (§7).**
- **The record:** a refusal is reported by the seam through the runtime's `reportPasswordRefusal`
  hook, as one `auth.password.refused` boundary record with its reason class and correlation id,
  under ADR 0080's flood bounds.
- **Never from the response:** it is never derived from the response.
- **The outer guards write no record:** a password under 15 or over 512 code units is refused by
  Better Auth before the seam sees it, so it is not recorded (ADR 0101 §3, §7, approved on review of
  PR #308).

**Reset retries (§7):** at most 5 `POST /api/auth/reset-password` a minute for each trusted client
address, extending ADR 0038. The reset form answers a `429` with "Too many attempts. Wait a minute
and try again."

Core's authorization foundation (platform owners, explicit grants, and an immutable permission
registry) is covered separately in [Authorization](authorization.md). Its bootstrap command grants
an existing identity; it does not create one. Creating the *first* identity on a fresh installation
is what `pnpm identity:create-initial-owner` is for — see below.

## Three principal classes

Ekklesia recognizes **anonymous**, **authenticated** (a person), and **device** (a paired display)
([ADR 0036](../architecture/decisions/0036-managed-device-identity-and-pairing.md)).

A device is not a user: it has no row in the identity tables, no email, no password, and no human
session. `isAuthenticatedPrincipal` returns `false` for it, which is what keeps every "somebody is
signed in" route closed to a screen on a wall. Its credential is a separate HttpOnly cookie
(`ekklesia_device_session`), resolved after Better Auth has been asked first — a human session always
wins, so a browser holding both remains a person.

`/api/v1/principal` reports a device as `anonymous` on purpose. It is the endpoint the Dashboard uses
to decide whether a person is signed in, and a device is not one.

## Email verification and password recovery

A verified email address is a **precondition for holding a session**
([ADR 0038](../architecture/decisions/0038-email-verification-and-password-recovery.md)). Better Auth
enforces this after the password is checked and before any session exists, so an unverified sign-in
returns `403 EMAIL_NOT_VERIFIED` and sets no cookie.

That is why there is no "unverified principal": a correct password on an unverified address carries
exactly the same authority as no password at all, and `/api/v1/principal` still reports only
`anonymous`, an authenticated human, or a device.

### Who owns what

| concern | owner |
| --- | --- |
| token minting, expiry, consumption, password hashing, session revocation | Better Auth |
| the stored form of a reset token: its hash, given to Better Auth's own option ([ADR 0121](../architecture/decisions/0121-password-reset-tokens-stored-as-hashes.md)) | `core/src/identity/reset-token.ts` |
| recipient, subject, plaintext and HTML bodies, link construction | `core/src/identity/notifications.ts` |
| SMTP host, port, TLS, credentials, sender identity | the mail provider ([ADR 0037](../architecture/decisions/0037-host-provided-outbound-email.md)) |
| the browser screens a person actually sees | the shell (`surfaces/shell`) |

Ekklesia implements no token table and no expiry clock, and hashes one kind of token in one place:
ADR 0121's reset-token hash, which Better Auth applies through its own `verification.storeIdentifier`
option. Better Auth still makes, finds, consumes and deletes the token. A structural test asserts that
nothing else appears, and that every Better Auth instance in Core takes those options.

**What the messages call the church (ADR 0102 §9, ADR 0046).** Neither message names the product.
With no church name set, they say "Verify your email address" and "Reset your password", and their
bodies say "sign in" and "this account". Once the owner sets a name, the subjects and bodies name
the church: "Reset your password for Grace Fellowship". The name is read for each message
(`readChurchName`, which the API composes from `readInstallationName`). A read that fails uses the
neutral wording: a reset never waits on, or is lost to, the name. A name is free of control
characters (`parseInstallationName`), is escaped in the HTML body, and is left out of a subject it
would make longer than the mail validator allows.

### Token semantics, stated precisely

| | verification | password reset |
| --- | --- | --- |
| representation | signed JWT (not stored) | random value, stored in `ekklesia_core_verification` only as `reset-password-sha256:` and its SHA-256 (ADR 0121) |
| lifetime | 1 hour | 1 hour |
| single-use | **no** — valid until it expires | **yes** — consumed on use |
| replay | idempotent no-op, mints no session | refused with `INVALID_TOKEN` |

Verification is deliberately idempotent because mail scanners and prefetchers dereference links.
Following one never creates a session (`autoSignInAfterVerification: false`), so a link fetched by
something that is not the recipient hands out nothing.

### Links

Both links are rebuilt from validated configuration, taking **only the token** from Better Auth —
never the `url` it prebuilds from a caller-supplied `callbackURL`/`redirectTo`. No request parameter
can influence where a recipient lands.

They point at `IdentityConfig.dashboardOrigin` (`EKKLESIA_DASHBOARD_ORIGIN`), which defaults to the
identity base URL, must be a canonical origin, must be https and non-loopback in production, and must
be a trusted origin — checked at startup, so a misconfiguration fails once for the operator instead of
for every recipient. It is the authenticated Dashboard host, not the public church website.

**The `url` and `token` are credentials.** Nothing logs them, nothing puts them in an error, nothing
puts them in a diagnostic, and the browser strips the reset token from the address bar with
`history.replaceState` before rendering the form.

### Recovery is enumeration-safe

Every user-facing answer is identical for an address with an account, an address without one, an
already-verified address, and one whose message could not be delivered. The notification adapter
therefore **never throws** — Better Auth's `/send-verification-email` rethrows what its callback
throws, which would turn a broken relay into an account oracle. Failures are reported out of band:

```text
[identity] email-verification email was not delivered: MAIL_NOT_CONFIGURED
```

### Password reset and sessions

`revokeSessionsOnPasswordReset` is enabled: completing a reset deletes **every** session for that
person, including the browser that performed it, so the completion screen returns to sign-in.
Recovery is what someone uses when they think their credential is compromised, and leaving the
attacker signed in would make it cosmetic.

Managed device sessions are untouched — a device holds a separate credential digest, no email, and no
password.

### Resending

A sign-in attempt against an unverified account resends the message (`sendOnSignIn`). That path costs
nothing to secure because it already required the correct password.
`POST /api/auth/send-verification-email` is also available and is enumeration-safe on its own.

Better Auth rate-limits both mail-triggering paths at **3 requests per 60 seconds per IP**, and
sign-in at 3 per 10 seconds. That limiter is **in-memory and per process** — a real control for a
single deployment, and deliberately not claimed to be a distributed one.

### Without a configured relay

The platform starts, serves, and signs its bootstrap owner in. It configures the identical
verification policy and simply cannot deliver. Absent mail does **not** relax
`requireEmailVerification`, which is exactly why the initial owner is created already verified.

## Creating the first platform owner

> **Decided, not built:** [ADR 0077](../architecture/decisions/0077-administrative-authority-without-a-permanent-owner.md)
> replaces the platform owner. The first Account becomes an ordinary **Initial Administrator**,
> holding a revocable Administrator role. Enrollment refuses an already-established installation,
> and host-verified **recovery** re-establishes administration when none remains. Until the cutover
> release, this section describes current behaviour.

A fresh installation has a login page and nothing to log in to. Public registration is disabled by
default and production cannot enable it at all, so one explicit, operator-invoked command creates
the initial identity and grants it platform ownership
([ADR 0035](../architecture/decisions/0035-initial-platform-owner-bootstrap.md)):

```bash
pnpm migrations:apply   # the schema must already exist; this command never migrates
DATABASE_URL=postgresql://... pnpm identity:create-initial-owner -- --email owner@example.org
# Password: (typed invisibly; asked for only when the Account will be created)
# Confirm password:
# Initial platform owner created successfully.
# Email: owner@example.org
# You can now sign in to the Ekklesia dashboard.
```

`--name` is optional and defaults to the email address; the identity model requires a display name,
and asking for one that nobody can edit yet would be a question without a purpose.

### This one account is created already verified

Every other human account must confirm its address by email before it may hold a session. This one
cannot: it is created on a freshly provisioned server, by an operator who already holds the database
credentials, at a moment when SMTP may not be configured, may not be reachable, and may not yet have
a domain to send from. Requiring an email round trip here would produce a working installation whose
only administrator can never sign in to configure the mail service the requirement depends on
([ADR 0038](../architecture/decisions/0038-email-verification-and-password-recovery.md)).

**The command has no mail prerequisite of any kind.** It marks Better Auth's own `emailVerified`
column — so the row is indistinguishable from one that verified normally — before granting ownership;
if that write fails, the grant and the one-time sentinel roll back together and the command remains
available. An adopted identity is marked verified too, because the alternative is bootstrap
succeeding and producing an owner who cannot sign in.

The exception is narrow: exactly one address, exactly once per installation. Its authority is
possession of the database, not possession of a mailbox. An account created any other way is still
subject to the ordinary policy.

Existing installations are covered by migration `0007_verified_bootstrap_owners`, which marks
currently-granted platform owners verified so enabling this policy cannot lock an operator out of a
platform they already run. It touches no other account.

### How future human accounts will become verified

There is no user administration and no invitation flow yet, and this documentation does not claim
either exists. When one is built, the path is already in place: an account created by any trusted
server-side means starts unverified, its first sign-in attempt sends a verification message, and it
becomes ordinary once the address is confirmed. The bootstrap owner remains the only exception.

### The password never becomes an argument or a variable

It is prompted for twice, invisibly, when a terminal is attached. `--password` is **refused with an
explanation**, because a command-line argument is visible in shell history and to every process on
the machine through the process list. For automated deployment the password is read from standard
input:

```bash
printf '%s' "$PASSWORD" | pnpm identity:create-initial-owner -- --email owner@example.org
```

**No environment variable is read for it, and none belongs in `.env`.** A bootstrap password is used
once to create an account; it is not deployment configuration, and an environment variable is
precisely the thing that quietly becomes permanent. Nothing prints the password, its length, a hash,
a session token, or the database URL.

### Required environment

`DATABASE_URL`, and the same optional transport variables every other Core command honours
(`NODE_ENV`, `EKKLESIA_DATABASE_TLS_MODE`, `EKKLESIA_DATABASE_CA`). Deliberately **not** the identity
secret, trusted origins, or a public base URL: none is needed to create an account, so the first
owner can be created on a freshly provisioned server before TLS or DNS exist.

### Password and email rules are the identity system's own

The password policy (ADR 0101, below) and email validation are enforced through the same sign-up
path and seam a browser's reset uses, not by a separate CLI policy that could drift from it.
- **Bootstrap's state and the address come first.** The command reads both before it asks for a
  password, and asks for none on an installation whose bootstrap has completed, or when it will adopt
  an existing Account, whose password is never set, and so never judged.
- **On a terminal,** each entry is checked at once, re-asked with its reason (up to 3 times), then
  confirmed.
- **From a pipe,** a refused password stops the command with its reason and "No changes were made."
- **The installation's domains** come from whichever origins are configured in the environment, each
  validated as the API validates it. An invalid one stops the command before it asks for a password. The address is
normalized exactly as a browser sign-up normalizes it — stored lowercased — and the command reports
the stored address, so the one you are told to sign in with is the one that exists.

### It runs once

Ownership bootstrap is permanently single-use (see
[Authorization](authorization.md#bootstrap-is-permanently-single-use)). A second run is refused and:

- creates no second owner,
- changes no existing password,
- creates no stray identity, even when a different address is supplied.

### Rerun and recovery

| situation | behaviour |
| --- | --- |
| Bootstrap already completed | Refused. Nothing changes. |
| Identity exists, ownership was never granted | Ownership is granted to it and **its password is left unchanged**. Reported as an adoption, not a creation. |
| A `user` row exists with no password (cannot sign in) | Refused, and bootstrap stays available — granting ownership to an identity nobody can authenticate as would consume the single use and leave the installation unusable. |
| Identity created but the grant failed | Reported as incomplete. The identity is real and bootstrap is still available: run the identical command again with the same address to finish. |
| Database unmigrated or unreachable | Refused with a clear message. The command never migrates. |

Nothing is deleted automatically on failure: removing an account that was created successfully, on
the strength of a later error, would destroy something an operator may need.

### This is not signup

There is no `/signup`, `/register`, or `/setup` route, no unauthenticated bootstrap endpoint, no
temporary setup route, and no setup token. The login page stays login-only, and public registration
stays disabled in every environment — an integration test asserts that a freshly bootstrapped
deployment still refuses `POST /api/auth/sign-up/email`.

Creating additional users or owners is not this command's job. That belongs to user administration,
which does not exist yet.
