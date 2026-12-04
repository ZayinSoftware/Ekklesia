# #267 investigation: Account identifiers and the security audit

- **Status:** the investigation behind [ADR 0099](0099-account-identifiers-in-the-security-audit.md)
  (Accepted: reviewed at `74b4bad`, merged as `5ff5c1a`). Not an ADR, and nothing here is
  implemented.
- **Source:** `main` at `5505194`. Every excerpt below is quoted from that commit.
- **Lab:** a disposable stack on 2026-11-26.
  - It was built from that commit, on the reference deployment's PostgreSQL image
    (`postgres:18.4-alpine3.24`, pinned in `deploy/compose.yaml`), behind Caddy.
  - Every Account in it is synthetic. No production data was used.
- **Tracking:** part of #267. Two separate defects found on the way are filed as #273 and #274.
- **Reviewed in principle:** the maintainer reviewed #275 at `f2812e7` and accepted the
  recommendation in principle. The decisions are recorded in *Decisions (review of #275)* below. ADR
  0099 was then accepted on independent review (merged as `5ff5c1a`).
- **Notation:** characters are written as `U+XXXX`, and identifiers as JSON strings (`"\u00a0a"`).
  No raw control, invisible, or line-separator character appears in this document.

## Summary

- **Root cause.** The audit writer applies one character pattern to every identifier field.
  - The pattern is `[A-Za-z0-9._:@/-]`, 1 to 200 characters.
  - Account identifiers are governed by a broader contract, and nothing else in the audit (the
    database's checks, its own capture triggers, the canonical form, the chain) restricts their
    characters.
  - So the writer refuses every record naming an Account whose identifier falls outside the
    pattern, as actor, subject, or target.
- **Four kinds of finding, kept apart:**
  1. **#267, transactional failures (fail closed).** Every audited read or change naming such an
     Account fails, because its record is refused. The change rolls back, and the read answers
     nothing. Such an Account:
     - **can sign in**, because sign-in is recorded by a database trigger;
     - **cannot be viewed, inspected, granted to, or assigned a role**;
     - **cannot have its existing grants or role assignments revoked**;
     - **cannot be deactivated or reactivated by the host operator**;
     - **cannot administer anything audited**, if it holds administration.
  2. **#267, best-effort records lost (not fail closed).** A sign-out succeeds, but its
     `auth.signout` record is silently lost. The API logs that as a storage outage. Other boundary
     records by such an actor are in the same class (source-inspected).
  3. **#273, successful mutations on the wrong Account (not fail closed).** A role assignment and a
     grant requested for `"\u00a0a"` were applied to Account `"a"`, and both answered `201`. The
     contract trims instead of refusing. This is the most serious finding, and it is outside the
     audit.
  4. **#274, valid evidence that can't be verified.** An export holding U+2028 or U+2029 is intact,
     but the verifier splits its lines there and refuses it.
- **Who has such ids.** Better Auth generates 32 characters from `[A-Za-z0-9]`, and a sign-up
  cannot choose its own id (tested). Such identifiers therefore come only from direct inserts and
  imports. The 0.2.8 upgrade fixture's identifiers are all in-pattern.
- **The database half already works.** As the runtime role, in one transaction, a `grant.create`
  record naming the #267 identifier was appended through the one append function. The grant
  committed with exactly one service record and no unattributed capture. In the lab, 46 sealed
  records already hold Account identifiers outside the pattern (written by Core's own triggers),
  and `audit:verify` passes over them.
- **Recommendation, accepted in principle.** Option B with one new domain: Account identifier
  fields follow the Account contract exactly, and every other field keeps today's rule unchanged.
  No migration, no contract change, and no `actionVersion` change. ADR 0099 records the decision.
- **Sequence** (the maintainer's, for the Stage 2 plan):
  1. #275, this design;
  2. #273, Account identifier integrity, the highest priority;
  3. #274, audit export verification;
  4. #267, the Account-specific audit validation;
  5. task 19d.

  All three defects are resolved before task 19 is marked complete.
- **What ADR 0099 alone does not fix:**
  - the contract and database differences (identifiers the database holds but the contract changes
    or refuses);
  - identifiers no URL can address (`"."` and `".."`).

  Both are #273's to resolve. ADR 0099 doesn't promise that every existing Account becomes
  administrable.

## 1. Confirmed root cause

The writer validates every identifier field with one pattern (`core/src/audit/writer.ts`):

```ts
// writer.ts:101
const identifierPattern = /^[A-Za-z0-9._:@/-]{1,200}$/u;
// writer.ts:107
function identifier(value: unknown): string {
  if (typeof value !== "string" || !identifierPattern.test(value)) {
    invalid();
  }
  return value;
}
// writer.ts:299, 301, 312-314, 324 (buildSecurityAuditEnvelope)
    actor: { kind: actor.kind, id: optionalIdentifier(actor.id) },
    actorSessionId: optionalIdentifier(input.actorSessionId),
        : { kind: definition.targetKind, id: optionalIdentifier(input.targetId) },
    subjectAccountId: optionalIdentifier(input.subjectAccountId),
    permissionId: optionalIdentifier(input.permissionId),
    idempotencyKey: optionalIdentifier(input.idempotencyKey),
```

Metadata fields of kind `identifier` use the same function (`writer.ts:157`).

The Account identifier is governed elsewhere. ADR 0074 says `EkklesiaUserId` "stays the Account
identifier in every contract, route, and table":

```ts
// packages/contracts/src/identity.ts:13
export const ekklesiaUserIdSchema = z.string().trim().min(1).max(128).brand<"EkklesiaUserId">();
```

The database's only rule is migration 0013's event trigger:

```sql
-- core/drizzle/0013_event_log.sql:153
  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128
     OR account_id ~ '^[[:space:]]' OR account_id ~ '[[:space:]]$' THEN
```

The audit tables bound identifiers by length only, never by character
(`core/drizzle/0011_security_audit.sql:47, 50, 51`). For example:

```sql
"actor_id" is null or length("actor_id") between 1 and 200
```

The current append function, from migration 0016, checks the envelope's structure and its
metadata's shape, with no character rule for identifiers. The capture triggers build records in
SQL and copy Account identifiers as they are. Here is the session trigger
(`core/drizzle/0012_security_audit_capture.sql:100, 103`):

```sql
    'actor', jsonb_build_object('kind', 'account', 'id', NEW.user_id),
    'subjectAccountId', NEW.user_id,
```

So the store holds Account identifiers the writer would refuse, and verifies them. The writer is the
only component that refuses them.

## 2. The original rationale

- **Not documented.** The pattern arrived with Stage 2 task 8 (`e9d2e7f`, "security audit store,
  writer, and sealing"), and the commit message doesn't mention it. Neither does any ADR. ADR 0080
  §2 and §4 describe fields as identifiers, never their characters.
- **Inferred purpose.** ADR 0080 §4 says records hold "identifiers, enumerations, counts, and
  booleans only" and allow no free text, and `docs/development/security-audit.md` repeats it. A
  token alphabet is a cheap way to stop a caller putting a sentence, a name, or an email address
  into a field meant for an identifier. Its alphabet also fits the identifiers Core mints and the
  keys it builds:
  - generated ids and UUIDs;
  - permission ids (`core.devices.manage`);
  - module ids;
  - colon-joined keys such as `audit.signing-key.register:<keyId>`;
  - ISO timestamps carried as metadata;
  - base64url digests.
- **What it does not protect.** It is not an integrity control: the canonical form is RFC 8785 JSON,
  which represents any string exactly (`core/src/audit/canonical.ts:55-56`), and the export is JSON
  Lines. It is not a privacy control either: it admits `.` and `@`, so an email address passes, and
  it refused `"-imported o'brien $id"` only for its space, quote, and `$`. It does keep identifiers
  printable and single-line in logs and terminals.
- **Why that doesn't fit Account identifiers.** An Account identifier is not caller-chosen text.
  Better Auth generates it, sign-up ignores a supplied `id` or `userId` (tested, §5), and only a host
  with database access can create another. The service paths name an Account that already exists:
  the authenticated principal, a parsed and looked-up subject, or a host command's argument.
- **Conclusion.** The rationale is sound for the domains it was written for, and it should stay
  there. Account identifiers are a domain with their own owner (ADR 0074) and their own rule.

**The other ADRs the investigation read, against the lab:**
- **ADR 0074:** `EkklesiaUserId` is the Account identifier in every contract, route, and table. A
  record naming an Account names it by that identifier.
- **ADR 0076:** Account identifiers stay opaque. Nothing here interprets one.
- **ADR 0084:**
  - **The runtime role can append and commit a record naming such an Account.** It did, in one
    transaction with its grant (§5, step 5). No privilege is missing, and none is needed.
  - **The audit worker never holds the owner's credential (§6):** it refused to start until given an
    environment holding only the sealer's. It then sealed every record, these included.
- **ADR 0088:** status changes are host-only, through `pnpm accounts:deactivate` and
  `accounts:reactivate`. The command validates strictly (`assertAccountId`), but its own audit
  record is refused, so for such an Account the only path to deactivation fails (§4).
- **ADR 0097:**
  - a detail read records its subject by opaque identifier (§2);
  - the shell's host-command rule is deliberately narrower, and stays separate (§5).

## 3. Exact validation boundaries

| Boundary | Rule | Unit | Where (`5505194`) |
| --- | --- | --- | --- |
| Better Auth, creation | 32 characters from `[a-zA-Z0-9]`; no override in Core; a client can't choose | — | `@better-auth/core` 1.7.19, `dist/utils/id.mjs:4`; tested |
| Contract | trims (a transform), then 1–128 | UTF-16 code units | `packages/contracts/src/identity.ts:13` |
| Database | 1–128; no `[[:space:]]` at either end | code points (`length()`) | `0013_event_log.sql:153` (INSERT, UPDATE, DELETE of `ekklesia_core_user`) |
| PostgreSQL `[[:space:]]` (measured) | U+0009–000D, U+0020, U+0085, U+2000–2006, U+2008–200A, U+2028, U+2029, U+205F, U+3000 | — | libc provider, `en_US.utf8`, full BMP scan |
| JavaScript `trim()` (measured) | the above without U+0085, plus U+00A0, U+1680, U+2007, U+202F, U+FEFF | — | Node 24 |
| HTTP routes | the contract (the trimmed value is used) | UTF-16 | 13 call sites, listed in #273 |
| Host status command | 1–128 and `trim()` must not change it (strict) | UTF-16 | `core/src/account/status.ts:69-76` |
| Audit writer | `[A-Za-z0-9._:@/-]{1,200}` | UTF-16 | `core/src/audit/writer.ts:101` |
| Audit tables | 1–200 | code points | `0011_security_audit.sql:47, 50, 51` |
| Append function | structure only; metadata strings at most 200 | code points | migration 0016 |
| Capture triggers | none: identifiers copied as they are | — | migrations 0012, 0017–0023 |
| Canonical form | RFC 8785, strings by `JSON.stringify` | UTF-8 bytes hashed | `core/src/audit/canonical.ts` |
| Export | JSON Lines by `JSON.stringify`. U+2028 and U+2029 stay raw, and the readers split on them (#274) | bytes | `export-format.ts:195`; `audit-verify-export.ts:72`; `supplied-evidence.ts:37, 58` |
| Event payload | at most 1,024 bytes | UTF-8 bytes | `0013_event_log.sql:15` |
| Host commands (19c) | `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, shell-safe, separate | — | ADR 0097 §5; `surfaces/shell/src/browser/account-commands.ts` |

**Results for 59 candidate identifiers** (contract, writer, database; full table in Appendix A):

- **Legitimate throughout the identity system, refused only by the writer:**
  - **punctuation:** inner space, `?`, `#`, `%`, `\`, `"`, `'`, `<`, `>`, `;`, `` ` ``, `|`, `&`,
    `+`, `=`, `,`, `*`, `$`;
  - **inner control or line characters:** inner U+000A, U+0009, U+0001, U+001B, U+007F; a leading
    U+0001 (it is not whitespace);
  - **text:** precomposed and decomposed accents, CJK, Arabic;
  - **astral and invisible characters:** an astral character; up to 64 astral characters
    (128 UTF-16 units); inner U+200B, U+200D, U+2028;
  - **long multibyte ids:** 128 × U+00E9 (256 UTF-8 bytes).

  These are what #267 is about.
- **Legitimate, and accepted by the writer:** generated ids, a leading hyphen, `/`, `:`, `@`, `.`,
  `..`, `--account`, and 128 ASCII characters. Of these, `.` and `..` can't be addressed by any URL
  (§4).
- **Only apparently legitimate**, because the layers disagree:
  - A leading or trailing **U+00A0, U+1680, U+2007, U+202F, or U+FEFF**. The database accepts it,
    but the contract **changes** it, to `"a"` in the lab, so requests reach a different Account.
    That is #273.
  - **65 to 128 astral characters.** The database counts 65–128 code points and accepts them, but
    the contract counts 130–256 UTF-16 units and **refuses** them. Such an Account can't be named
    by any route or by the status command.
- **Illegitimate everywhere:** empty, whitespace only, a leading or trailing PostgreSQL-class space,
  and more than 128 characters (ASCII).
- **Cannot exist at all:** U+0000, and lone surrogates. PostgreSQL text can't hold them.
- **Measured, not inserted:** U+1680 comes from the measured whitespace sets. No Account starting
  or ending with it was inserted. The contract trims it and the database's class lacks it, so it
  belongs with the #273 group.

**Size arithmetic:**

- **The contract's 128 UTF-16 units** are at most 128 code points. That is within the tables'
  200-character checks, and at most 384 UTF-8 bytes (128 BMP characters × 3), or 256 for 64 astral
  characters.
- **The database's own maximum** is 128 code points, up to 512 UTF-8 bytes. The event payload
  `{"accountId":"…"}` is then about 530 bytes, within its 1,024.
- **Account identifiers never appear in a record's 2,048-byte metadata,** except as the `key` of
  `database.change.unattributed`, which the trigger limits to 200 characters.

## 4. Impact across audited operations

**Labels:**
- **R:** reproduced in the lab.
- **S:** found by source inspection, in the same failure class as a reproduced row.
- **N:** not reproducible in the lab, with the reason given.

The #267 identifier used throughout is `"-imported o'brien $id"`. The "+ a" rows use `"\u00a0a"`,
with an Account `"a"` beside it (#273).

**The Account as subject or target**

| Operation | Class | Result | Mutation | Record | |
| --- | --- | --- | --- | --- | --- |
| Directory list | own-transaction read | works; a list names no Account | — | written | R |
| Account details (`GET /api/v1/accounts/:id`) | own-transaction read | fails closed: `503 ACCOUNT_DIRECTORY_NOT_RECORDED`, no data | — | not written | R |
| Exact-email lookup | own-transaction read | works (the record names no subject) | — | written | R |
| Access inspection (`GET /api/v1/accounts/:id/access`) | same-transaction read | fails closed: `503 ACCESS_INSPECTION_NOT_RECORDED` | — | not written | R |
| Role assignment, create | same-transaction mutation | `503 ROLE_ASSIGNMENT_CHANGE_FAILED`, a generic message | rolled back | not written | R |
| **Role assignment, revoke** | same-transaction mutation | `503 ROLE_ASSIGNMENT_CHANGE_FAILED`; **the assignment stays active** | rolled back | not written | R |
| Direct grant, create | same-transaction mutation | `503 AUTHORIZATION_GRANT_CREATE_FAILED` | rolled back | not written | R |
| **Direct grant, revoke** | same-transaction mutation | `503 AUTHORIZATION_GRANT_REVOKE_FAILED`; **the grant stays active** | rolled back | not written | R |
| Direct grant, expiry change (`PUT`) | same-transaction mutation | `503 AUTHORIZATION_GRANT_CHANGE_FAILED` | rolled back | not written | R |
| **Deactivate (host command)** | same-transaction, host | exit 1: "The account's status could not be changed; nothing was changed. Run pnpm doctor for the cause." Doctor has no cause to find. | rolled back | not written | R |
| **Reactivate (host command)** | same-transaction, host | exit 1, the same message; **stays deactivated** | rolled back | not written | R |
| Platform-owner bootstrap | same-transaction, host | single-use, already consumed in the lab. `core/src/authorization/bootstrap.ts:129` appends in the change's transaction, as status does. | — | — | N |
| Relationship grants (from a module) | same-transaction, module session | `core/src/authorization/relationship-grant-store.ts:287, 342` append in the module's transaction, so the module's call fails | — | — | S |
| Event operator retry or skip on an `account:<id>` stream | envelope built before the transition | `core/src/events/operations.ts:273-275` takes the subject from the stream. `404-416` and `437-449` build the envelope with it, which throws before the transition runs. The operator cannot unblock a parked consumer for that Account. | — | — | S |
| Permission-record operator recovery (purging a dormant permission) | same-transaction, host | `core/src/authorization/permission-recovery.ts:744-763` records `grant.revoke` with `subjectAccountId: row.user_id` for each holder's grant. **One holder with such an identifier fails the whole purge**, for every Account. | — | — | S |
| Account events (event log) | SQL trigger | inferred to work: each insert committed, and migration 0013's trigger appends its event in the same statement or raises. The event table was not queried. | — | — | S |
| Database capture: `account.created`, `account.signin-method.add`, `database.change.unattributed` | SQL triggers | works; the records hold the raw identifier and verify | — | written | R |
| + a: details, role assignment, grant | — | `200` and `201`, **on Account `"a"`** (#273) | applied to `"a"` | names `"a"` | R |
| + a: deactivate (host command) | — | exit 1, "The account identifier is not valid."; the strict check holds | none | — | R |
| 65 astral characters: details, and deactivate | — | `400 INVALID_REQUEST`, and "The account identifier is not valid." | none | — | R |
| 65 astral characters: every other route that names an Account | — | the same contract parse (the 13 call sites in #273), so `400` | none | — | S |
| `"."` and `".."`: details | — | `404 NOT_FOUND`, even fully percent-encoded (`%2E`); no URL addresses them | — | — | R |

**The Account as actor**

| Operation | Class | Result | Mutation | Record | |
| --- | --- | --- | --- | --- | --- |
| Sign-in | SQL trigger on the session insert | works; `auth.signin` recorded with the raw identifier | committed | written | R |
| Own access (`GET /api/v1/account/access`) | none | works | — | — | R |
| **Sign-out** | best-effort boundary record | succeeds, and the session ends. **`auth.signout` is not written.** The API logs "Security audit boundary records could not be written", which is the outage message (`core/src/audit/boundary.ts:117-130`). It is counted as lost. | — | **lost** | R |
| Session revoke, token refusals, refusals at route gates | best-effort boundary record | the same class as sign-out | — | lost | S |
| As platform owner (owner row inserted directly): directory list, another Account's details | own-transaction read | `503 ACCOUNT_DIRECTORY_NOT_RECORDED` | — | not written | R |
| As platform owner: create a role | same-transaction mutation | `503 ROLE_CHANGE_FAILED`; nothing created | rolled back | not written | R |
| As actor: devices, module lifecycle and configuration, permission review | same-transaction mutation | `core/src/devices/store.ts`, `core/src/modules/*.ts`, and `core/src/authorization/permission-review.ts` append with the account actor, so the same class | — | — | S |

**No inconsistent record was found in the reproduced rows.**
- **Where it was checked:** in each reproduced row, the database was read after the attempt.
- **What was found:** every refused record went with a rolled-back change, or with a read that
  answered nothing. No change committed under `database.change.unattributed` after its writer
  refused, because the writer refuses before marking the transaction attributed, and the
  transaction then fails.
- **Swallowed appends:** a source search, of every `appendSecurityAuditRecord` and
  `appendSecurityAuditRecordWith` call and the lines around it, found none whose failure is
  swallowed while its transaction commits. The exception is the boundary recorder
  (`core/src/audit/boundary.ts:125`), which is best-effort by design and has no change to commit.
- **The one exception to "nothing committed" is #273,** where the record is truthful about the
  Account actually changed.

## 5. Reproduction evidence

**Method:**
- **Stack:** PostgreSQL (the reference image), migrated by Core's own CLIs. The API ran as the
  runtime role behind Caddy (`tls internal`), and the audit worker as the sealer role.
- **Seeding:** the platform owner signed up over the API. Every other Account was inserted directly
  as the migration owner, as an import would do. Owner credentials were copied for sign-in tests.
- **Requests:** all went through Caddy with `curl --path-as-is`. Direct-to-API requests carried no
  session (the cookie is scoped to the proxy's origin), so they are excluded.
- **Limits:** the read limits (120 per 10 minutes) were not reached in any counted result.

**Steps and results:**
1. **Boundary matrix:** the real `safeParseEkklesiaUserId`, the real `buildSecurityAuditEnvelope`,
   and a database insert, for each of 59 identifiers. Results in §3 and Appendix A.
2. **Details over HTTP:** every in-pattern identifier answered `200` for its own Account. Every
   out-of-pattern one answered `503 ACCOUNT_DIRECTORY_NOT_RECORDED`, except as §4 notes.
3. **Mutations as the platform owner:** §4. The database was read after each step, for the rows
   and for the records naming the identifier.
4. **The Account as actor:** §4. Sign-out's lost record and its log line were counted.
5. **The database half, without the writer:** the result above, with one envelope built by the
   real writer for an in-pattern stand-in and the #267 identifier swapped in.
6. **Integrity:** the audit worker sealed 121 records.
   - `pnpm audit:verify` exits 0, every link checked.
   - Counted in JavaScript with the writer's own expression, **46 of those sealed records hold an
     identifier outside the pattern**: 42 `account.created`, 2 `auth.signin`, 1
     `account.signin-method.add`, and 1 `database.change.unattributed`, all written by Core's
     triggers. (A count of 45 made with a PostgreSQL range is superseded.)
   - `pnpm audit:export` succeeds. `pnpm audit:verify-export` fails, because of #274.
   - The same file, split only on U+000A, verifies with no findings.
7. **Can a sign-up choose its identifier?** No. An `id` or `userId` in the sign-up body is ignored,
   and a generated 32-character identifier is stored either way.
8. **Fixtures:** the 0.2.8 upgrade fixture's 8 Account identifiers are all in-pattern.

Appendix B holds the lab's result lines verbatim. The scripts are kept outside the repository, with
the lab, and can be supplied. They hold no credential.

## 6. Correction options evaluated

**A. Align Account-specific audit validation with the Account identifier contract.**
- **What:** fields that hold an Account identifier accept whatever the contract accepts.
- **For:** it fixes every R and S row of §4 for identifiers the contract accepts unchanged. It needs
  no migration, because the database already accepts these identifiers, and its own triggers
  already record them.
- **Against, as stated in #267:** "allow any 1–200 character string without control characters"
  would differ from the contract in both directions. It would allow 129–200 units, and refuse the
  inner control characters the contract allows. A must be stated as *the contract*, not a new
  approximation.

**B. Typed identifier domains instead of one shared character rule.**
- **What:** each identifier field is validated by its own domain's rule.
- **Today only one domain differs from the shared rule: Account identifiers.** Session row ids are
  generated like Account ids. Permission and module ids have contract schemas narrower than the
  shared rule. Idempotency keys and the metadata `identifier` kind are Core-built tokens.
- **So B, done minimally, is A implemented as a domain:** one new "Account identifier" domain on
  exactly the fields that hold one, with every other field keeping today's rule byte for byte.
- **A fuller B** (UUIDs for role and grant ids, permission ids by their schema) would tighten
  existing records' producers. It is not needed for #267 and is left for later.

**C. An encoded or surrogate representation.**
- **What:** record an encoding or a mapped stand-in instead of the identifier.
- **Against, on the evidence:** there is no demonstrated need.
  - The store, its checks, its canonical form, and its chain already hold the raw identifiers (46
    sealed records verify).
  - An encoding would make records from the writer and records from the triggers disagree about
    the same Account. "Everything about Account X" (ADR 0080 §2) would then need two forms.
  - A surrogate needs a mapping table that outlives the Account (ADR 0080's retention), which is
    new state to protect and back up.
- **Verdict:** rejected.

**D. Narrow the identity contract to the audit's alphabet.**
- **Against, it is breaking:**
  - Existing Accounts outside the alphabet would become invalid, and an Account's identifier can
    never change (0013's trigger refuses it), so they could not be migrated.
  - `ekklesiaUserIdSchema` is a published contract (`@ekklesia/contracts`, used by modules through
    `module-account.ts`), so modules would need a compatibility change.
  - Event log version 1's `accountId` is defined by it (ADR 0075).
  - It would also have to explain why imported identifiers are unwelcome, when ADR 0074 treats
    them as opaque.
- **Verdict:** rejected, and the maintainer's instruction already rules it out.

## 7. Recommendation

**Option B, with one new domain:**

- **The rule.** An Account identifier in a record is valid exactly when **the Account contract
  accepts it unchanged**, and it is also **a well-formed, PostgreSQL-representable string**:
  - `safeParseEkklesiaUserId(value)` succeeds with `data === value`: 1 to 128 UTF-16 code units, and
    no surrounding whitespace by JavaScript's definition. This is the rule `assertAccountId` already
    applies for the host's status commands (`status.ts:69-76`);
  - **well-formed:** `value.isWellFormed()`, so no lone surrogate. The current contract accepts
    one, but UTF-8, and so PostgreSQL text, can't encode it;
  - **no U+0000:** the current contract accepts it, but PostgreSQL text can't hold it.

  No stored Account identifier can have either. The two conditions keep a record from naming an
  identifier that couldn't exist. The value is never transformed: it is accepted exactly as given,
  or refused.
- **Where it applies, and only there:** `actor.id` when `actor.kind` is `account`;
  `subjectAccountId`; and `target.id` when the action's `targetKind` is `account`.
- **Unchanged:**
  - actor ids of every other kind;
  - `actorSessionId`, `permissionId`, `idempotencyKey`;
  - targets of every other kind;
  - every metadata `identifier` field.
- **Why "unchanged" rather than the database's rule:**
  - An identifier the contract changes or refuses can't be named by any route or by the status
    command, so accepting it in the audit would make nothing administrable. #273 owns that question.
  - It keeps the writer and the host's status commands in agreement. The audit then records exactly
    what the service paths act on.
- **Also in the same correction:**
  - the boundary recorder tells a refused record from an outage, in its log line and its counts, so
    that a future invalid record is diagnosable;
  - a test that the 19c shell-safe rule is unchanged.
- **Prerequisite:** #274. With A or B, more records may hold U+2028 or U+2029. Core's triggers can
  already write them today.

**Why not relax the shared rule** (the maintainer's constraint): the shared rule still guards
everything that is caller-built or free-form-adjacent. Only fields whose value is an existing
Account's identifier change, and only to that identifier's own contract.

## 8. Security and compatibility implications

| Requirement | Effect of the recommendation |
| --- | --- |
| Audit integrity, canonical serialization | Unchanged. RFC 8785 already canonicalizes these identifiers, and 46 sealed records verify. |
| Existing verification, historical records | Unchanged. No record is rewritten. Imported records (migration 0011) and trigger-written records keep their bytes. |
| Transactional mutation and audit | Unchanged. The record is still written in the change's transaction; a refused record still fails the change. |
| Fail-closed administrative reads | Kept. A read whose record can't be written still answers nothing. Reads for these Accounts now succeed because the record is written. |
| Existing Account compatibility | Improved for Accounts whose identifiers the contract accepts unchanged and that every boundary addresses exactly, once #273 holds. **Not every existing Account:** the contract and database differences, and the identifiers no URL addresses (`"."`, `".."`), are #273's. No identifier changes. |
| Actor, subject, target attribution | Corrected. Records name the real Account. Before, there was no record, or a lost one. |
| Structured records, no injection | Unchanged. Records are JSON parameters to one function, and identifiers are values, never SQL or keys. JSON escapes U+0000–U+001F, and #274 adds U+2028 and U+2029 to export lines. |
| Database privilege boundaries | Unchanged. No new privilege, function, or role. |
| Identifier and record sizes | Within limits (§3, *Size arithmetic*). The writer's 200-unit bound on other domains is unchanged. |
| Safe presentation and export | **Exports:** #274. **Presentation (decision 2):** wherever an Account identifier is shown, render non-printing and bidirectional-control characters visibly, never raw. The escaped display is never the identifier used for operations, and a copy, where offered, copies the exact identifier and says so. Surfaces needing focused changes: §10. |
| Host-command safety (19c) | Unchanged. An identifier being auditable doesn't make it shell-safe. The 19c rule keeps refusing every identifier outside its own pattern, including the #267 identifier, with no command. |
| Privacy after deletion | ADR 0080 relies on identifiers being "opaque and random". An imported identifier may not be; `"-imported o'brien $id"` contains a surname. The audit can't fix that. Guidance for imports should say to use opaque identifiers (decision 4). |

## 9. Required architecture amendments

- **An ADR is needed.** The maintainer required an independently reviewed decision before audit
  validation changes. ADR 0099 (Accepted) records the domain and its rule, and ADR 0080 gains one
  dated cross-reference line. Nothing in ADR 0080's text changes.
- **No migration:** the database and its triggers already accept and record these identifiers
  (§1, §5 step 5).
- **No contract change:** the writer follows `ekklesiaUserIdSchema` as it is.
- **No `actionVersion` change:** `actionVersion` versions an action's metadata (ADR 0080 §2).
  Account identifiers are envelope fields, not metadata.
- **What would need a migration:** following the database's length (code points) instead of the
  contract's would need a contract decision first (#273). The tables' 200-character checks would
  still hold.

## 10. Proposed implementation scope and verification plan

**Scope** (after review, in its own pull request; nothing here is implemented):

- **`core/src/audit/writer.ts`:** an `accountIdentifier()` validator, implementing §7's rule with
  the contract's own schema; applied to the three Account fields; the shared rule untouched for
  every other field.
- **`core/src/audit/boundary.ts`:** a refused record is logged and counted as refused, not as an
  outage.
- **Presentation, focused changes only.** A search at `5505194` found these surfaces showing an
  Account identifier raw:
  - **the shell:**
    - the "Account ID" field of Account details (`surfaces/shell/src/browser/AccountsPages.tsx:963`);
    - the "Account ID" field of the Roles & Access account page (`AccountAccessPage.tsx:1173`).

    Both show the identifier with hidden characters made visible, and copy the exact identifier,
    saying so. `CopyField` (`@ekklesia/ui`) shows and copies one value. A display that differs from
    what is copied needs either a shell-local composition or a reviewed addition to the public
    component; the implementation decides which.
  - **terminal output:**
    - the bootstrap command's success line (`core/src/cli/bootstrap-platform-owner.ts:86`);
    - the event-delivery report's stream lines (`core/src/cli/events-report.ts:50`), which name
      `account:<identifier>` streams.

    Both render hidden characters visibly, so that an ESC or bidirectional control can't act on the
    terminal.
  - **No change needed:**
    - the status commands print no identifier;
    - Doctor and the audit reports print none (searched);
    - the 19c host commands never interpolate an identifier outside their own rule.
  - **Later:** the audit reading interface (Stage 2 M7) applies the same rule from its first version.
- **Tests, below.**
- **Docs:**
  - `docs/development/security-audit.md`'s identifier rule;
  - ADR 0099 to Accepted, and the ADR index.
- **Order:** after #273 (which may change the contract, and then this rule is reconciled with it)
  and after #274, each in its own independently reviewed pull request.
- **Not in scope:**
  - #273 and #274 themselves;
  - 19c's command-safety rules, which are unchanged;
  - migrations, contract changes, and privileges;
  - any UI redesign beyond the presentation changes above.

**Tests:**

1. **The writer (unit):**
   - **Accepted by the Account domain:**
     - the #267 identifier;
     - every punctuation and Unicode case of Appendix A that the contract accepts unchanged;
     - inner U+000A, U+0009, other C0 characters, and bidirectional controls (decision 2);
     - 128 units, and 64 astral characters.
   - **Refused by it:**
     - empty, 129 units, 65 astral characters;
     - a lone surrogate, though the current contract accepts it;
     - U+0000, though the current contract accepts it;
     - a non-string;
     - leading or trailing whitespace from JavaScript's set (U+0020, U+00A0, U+FEFF, U+3000).
   - **Not refused:** `"\u0085a"`. U+0085 is not in JavaScript's set, so the contract and the rule
     accept it unchanged. The database refuses it, because it is PostgreSQL-class whitespace, so no
     such Account can exist. The test pins that agreement with the contract.
   - **Other domains unchanged:** each of the same inputs is still refused for `actorSessionId`,
     `permissionId`, `idempotencyKey`, a non-Account target, a non-Account actor, and a metadata
     `identifier`.
   - **A property test:** for any string, the Account rule accepts it exactly when the contract
     accepts it unchanged **and** it is well-formed **and** it holds no U+0000. It is not asserted
     equal to the contract alone, because the contract accepts lone surrogates and U+0000.
   - **Never transformed:** for every accepted input, the envelope holds exactly the input.
2. **The reported defect:** `GET /api/v1/accounts/:id` for `"-imported o'brien $id"` answers `200`,
   with one `account.directory.read` naming it.
3. **Attribution, per category** (PostgreSQL integration), each for an Account at the contract's
   edges, as subject and as actor:
   - details;
   - inspection;
   - role assignment create, revoke and expiry;
   - grant create, revoke and expiry;
   - a relationship grant from a module;
   - deactivate and reactivate by the host command;
   - the event operator's retry and skip on that Account's stream;
   - **the host's dormant-permission purge** (`permission-recovery.ts:744-763`) with such an
     Account among the grant holders. It was source-inspected in this investigation; the test is
     its first reproduction;
   - sign-in by trigger, and sign-out by boundary record (now written);
   - as platform owner: a directory read and a role change.
4. **Rollback:** a record refused for another reason still rolls its change back (the existing tests
   stay green).
5. **Chain and history:** seal, `audit:verify`, export, and `audit:verify-export` with these
   identifiers, U+2028 included once #274 lands. The 0.2.8 fixture's upgrade and its imported
   records verify unchanged.
6. **URL routing:** identifiers with `/`, `?`, `#`, and `%`, percent-encoded as the shell encodes
   them, reach their own Account through the proxy.
7. **Injection resistance:** the canonical bytes of each edge identifier equal `JSON.stringify`'s.
   A record holding `"$(id)"`, `"a;b"`, or `"a\nb"` round-trips exactly.
8. **Host-command safety:** `account-commands.ts` still gives no command for the #267 identifier,
   or for any identifier newly accepted by the audit. The existing 19c tests stay green, with one
   new case each.
9. **Presentation:**
   - **both shell fields:** hidden characters shown visibly, with the exact identifier copied (as
     a test of the copy, not only of the display);
   - **both terminal outputs:** no raw control or bidirectional character reaches the terminal;
   - **round trip:** the escaped display never reaches a request or a command.

## Decisions (review of #275)

The maintainer reviewed #275 at `f2812e7`:

1. **Option B is approved,** with the Account domain applying exclusively to the three fields of §7.
   - Every other identifier domain keeps its validation, and the shared pattern is not relaxed.
   - Exact identifiers, historical records, canonical serialization, action versions, transaction
     boundaries, and database privileges are preserved.
   - **The rule is stated precisely** (§7): the contract accepts the value unchanged, and it is a
     well-formed, PostgreSQL-representable string, with U+0000 and lone surrogates addressed
     explicitly. The property test reflects that.
2. **Control and bidirectional-control characters are accepted** in otherwise valid Account
   identifiers.
   - Refusing to record them would prevent legitimate administration, deactivation and revocation
     included.
   - The identifier itself is never changed. Presentation renders such characters visibly wherever
     identifiers are shown, and the display is never used as the identifier.
   - Host commands never interpolate a newly accepted identifier, and 19c's rules stand.
3. **#273 takes priority.** The foundational rule: *Account identifiers are opaque and must never be
   silently transformed.* At every identity and authorization boundary, an identifier either names
   exactly the Account supplied or is rejected. #273 also owns:
   - the contract and database differences;
   - the safe management of existing identifiers outside the current contract;
   - the `"."` and `".."` routing limitation.
4. **#274 is approved with both corrections** (LF-bounded streaming readers, and U+2028 and U+2029
   escaped on export), in its own pull request, before #267's correction.
5. **Import guidance is approved.** Imported identifiers should be opaque and nonpersonal, preferably
   generated and URL-safe. Existing identifiers are not invalidated. Recorded in ADR 0099 and
   `docs/development/identity.md`.
6. **Sequence:** #275, #273, #274, #267, then task 19d. All three defects are resolved before task 19
   is marked complete. If #273 changes the Account identifier contract, ADR 0099 is reconciled with
   that decision before #267 is implemented.

## Not looked at

- **Real installations' identifiers.** Only the lab and the fixtures were examined.
- **Module-side handling** of Account identifiers.
- **Device, session, and module identifier domains**, beyond confirming they are unaffected.
- **Bootstrap and permission-record recovery,** whose behaviour is inferred from source (§4, N and
  S rows).
- **The audit reading UI,** which doesn't exist yet.

## Appendix A: identifier results

Contract: `accepted` (unchanged), `changed` (to the value shown), or `refused`. Writer: the
`buildSecurityAuditEnvelope` result for `account.directory.read` with the identifier as subject and
target. Database: the insert into `ekklesia_core_user`.

| Identifier | UTF-16 / code points / UTF-8 bytes | Contract | Writer | Database |
| --- | --- | --- | --- | --- |
| a generated id (32 alphanumerics) | 32 / 32 / 32 | accepted | accepted | inserted |
| `"-legacy-import-7f3a"` | 19 / 19 / 19 | accepted | accepted | inserted |
| `"-imported o'brien $id"` | 21 / 21 / 21 | accepted | refused | inserted |
| `"a b"`, `"a?b"`, `"a#b"`, `"a%b"`, `"a%2Fb"`, `"a\\b"`, `"a\"b"`, `"a<b>"`, `"a;b"`, ``"a`b"``, `"a\|b"`, `"a&b"`, `"a+b"`, `"a=b"`, `"a,b"`, `"a*b"` | 3–5 each | accepted | refused | inserted |
| `"a/b"`, `"a.b@c"`, `"a:b"`, `"."`, `".."`, `"--account"` | 1–9 | accepted | accepted | inserted |
| `"caf\u00e9"`, `"cafe\u0301"` | 4 / 4 / 5; 5 / 5 / 6 | accepted | refused | inserted |
| `"\u7528\u6237"` (CJK), `"\u0645\u0633\u062a\u062e\u062f\u0645"` (Arabic) | 2 / 2 / 6; 6 / 6 / 12 | accepted | refused | inserted |
| `"\ud83d\udc64x"` (an astral character) | 3 / 2 / 5 | accepted | refused | inserted |
| `"a\u200db"`, `"a\u200bb"`, `"a\u2028b"` | 3 / 3 / 5 | accepted | refused | inserted |
| `" a"`, `"a "`, `"\ta"`, `"\u3000a"`, `"\u2000a"` | 2 | changed to `"a"` | refused | refused (0013) |
| `"a\nb"`, `"a\tb"` | 3 | accepted | refused | inserted |
| `"\u00a0a"`, `"a\u00a0"`, `"\u2007a"`, `"\u202fa"`, `"\ufeffa"` | 2 / 2 / 3–4 | **changed to `"a"`** | refused | **inserted** (#273) |
| `"a\u0001b"`, `"a\u001bb"`, `"a\u007fb"`, `"\u0001a"` | 2–3 | accepted | refused | inserted |
| `"$(id)"`, ``"`id`"`` | 5; 4 | accepted | refused | inserted |
| 128 × `x` | 128 / 128 / 128 | accepted | accepted | inserted |
| 129 × `x` | 129 / 129 / 129 | refused | accepted | refused (0013) |
| 64 × U+1F464 | 128 / 64 / 256 | accepted | refused | inserted |
| 65 × U+1F464 | 130 / 65 / 260 | **refused** | refused | **inserted** |
| 128 × U+1F464 | 256 / 128 / 512 | **refused** | refused | **inserted** |
| 128 × U+00E9 | 128 / 128 / 256 | accepted | refused | inserted |
| `""`, `"   "` | 0; 3 | refused | refused | refused (0013) |

## Appendix B: lab results, verbatim

Each line is one result as the lab's scripts printed it, re-serialized as JSON with every non-ASCII
character escaped. Account identifiers are synthetic. Long lines are not wrapped.

**Database locale and whitespace sets (`boundary.jsonl`, first lines)**

```json
{"locale":{"ctype":"en_US.utf8","collate":"en_US.utf8","provider":"c","builtin":null,"encoding":"UTF8","v":"PostgreSQL 18.4"}}
{"postgresSpaceClass":"9 a b c d 20 85 2000 2001 2002 2003 2004 2005 2006 2008 2009 200a 2028 2029 205f 3000"}
{"javascriptTrimSet":"9 a b c d 20 a0 1680 2000 2001 2002 2003 2004 2005 2006 2007 2008 2009 200a 2028 2029 202f 205f 3000 feff"}
```

**Details over HTTP, through Caddy (`http-details.jsonl`; the `direct` values carried no session and are excluded)**

```json
{"label":"plain a (control)","id":"\"a\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"generated (Better Auth shape)","id":"\"Qx7Rk2Lm9Pz4Wn8Ts1Vb6Yc3Hd5Jf0Ga\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"hyphen-led","id":"\"-legacy-import-7f3a\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"space, quote, dollar (#267)","id":"\"-imported o'brien $id\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"inner space","id":"\"a b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"slash","id":"\"a/b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"question mark","id":"\"a?b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"hash","id":"\"a#b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"percent","id":"\"a%b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"percent-encoded slash","id":"\"a%2Fb\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"backslash","id":"\"a\\\\b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"double quote","id":"\"a\\\"b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"angle brackets","id":"\"a<b>\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"semicolon","id":"\"a;b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"backtick","id":"\"a`b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"pipe","id":"\"a|b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"ampersand","id":"\"a&b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"plus","id":"\"a+b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"equals","id":"\"a=b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"comma","id":"\"a,b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"asterisk","id":"\"a*b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"at and dot (in pattern)","id":"\"a.b@c\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"colon (in pattern)","id":"\"a:b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"dot","id":"\".\"","direct":"404 NOT_FOUND","proxy":"404 NOT_FOUND","proxyFullyEncoded":"404 NOT_FOUND"}
{"label":"dot dot","id":"\"..\"","direct":"404 NOT_FOUND","proxy":"404 NOT_FOUND","proxyFullyEncoded":"404 NOT_FOUND"}
{"label":"accented (precomposed U+00E9)","id":"\"caf\u00e9\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"accented (decomposed e + U+0301)","id":"\"cafe\u0301\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"CJK","id":"\"\u7528\u6237\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"Arabic (RTL)","id":"\"\u0645\u0633\u062a\u062e\u062f\u0645\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"emoji (astral)","id":"\"\ud83d\udc64x\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"zero-width joiner inside","id":"\"a\u200db\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"zero-width space inside","id":"\"a\u200bb\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"line separator U+2028 inside","id":"\"a\u2028b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"inner newline","id":"\"a\\nb\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"inner tab","id":"\"a\\tb\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"leading no-break space U+00A0","id":"\"\u00a0a\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (ANOTHER Account: \"a\")"}
{"label":"trailing no-break space U+00A0","id":"\"a\u00a0\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (ANOTHER Account: \"a\")"}
{"label":"leading figure space U+2007","id":"\"\u2007a\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (ANOTHER Account: \"a\")"}
{"label":"leading narrow no-break space U+202F","id":"\"\u202fa\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (ANOTHER Account: \"a\")"}
{"label":"leading BOM U+FEFF","id":"\"\ufeffa\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (ANOTHER Account: \"a\")"}
{"label":"control U+0001 inside","id":"\"a\\u0001b\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"escape U+001B inside","id":"\"a\\u001bb\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"delete U+007F inside","id":"\"a\u007fb\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"leading control U+0001","id":"\"\\u0001a\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"shell substitution","id":"\"$(id)\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"shell backticks","id":"\"`id`\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"option-like","id":"\"--account\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"128 ASCII","id":"\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\"","direct":"403 AUTHORIZATION_DENIED","proxy":"200 (this Account)"}
{"label":"64 emoji (128 UTF-16 units)","id":"\"\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"label":"65 emoji (130 units, 65 code points)","id":"\"\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\"","direct":"403 AUTHORIZATION_DENIED","proxy":"400 INVALID_REQUEST"}
{"label":"128 emoji (256 units, 128 code points)","id":"\"\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\ud83d\udc64\"","direct":"403 AUTHORIZATION_DENIED","proxy":"400 INVALID_REQUEST"}
{"label":"128 x U+00E9 (128 units, 256 UTF-8 bytes)","id":"\"\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\"","direct":"403 AUTHORIZATION_DENIED","proxy":"503 ACCOUNT_DIRECTORY_NOT_RECORDED"}
```

**Subject and target mutations as the platform owner (`ops-subject.jsonl`)**

```json
{"ownerSignIn":"200"}
{"roleCreate":201,"roleId":"01a71c11-c335-4f02-a22c-6084d0b76dcf"}
{"label":"generated","id":"\"Qx7Rk2Lm9Pz4Wn8Ts1Vb6Yc3Hd5Jf0Ga\"","lookup":"200 ","inspect":"200 ","assign":"201 ","assignRows":{"forThisId":1,"forPlainA":0},"grant":"201 ","grantRows":{"forThisId":1,"forPlainA":0},"audit":{"assign":1,"grant":1,"inspect":1}}
{"label":"#267 id","id":"\"-imported o'brien $id\"","lookup":"200 ","inspect":"503 ACCESS_INSPECTION_NOT_RECORDED","assign":"503 ROLE_ASSIGNMENT_CHANGE_FAILED","assignRows":{"forThisId":0,"forPlainA":0},"grant":"503 AUTHORIZATION_GRANT_CREATE_FAILED","grantRows":{"forThisId":0,"forPlainA":0},"audit":{"assign":0,"grant":0,"inspect":0}}
{"label":"U+00A0 then a","id":"\"\u00a0a\"","lookup":"200 ","inspect":"200 ","assign":"201 ","assignRows":{"forThisId":0,"forPlainA":1},"grant":"201 ","grantRows":{"forThisId":0,"forPlainA":1},"audit":{"assign":0,"grant":0,"inspect":0}}
```

**Host commands (`ops-cli.jsonl`)**

```json
{"statusCli":"#267 id","exit":1,"out":"The account's status could not be changed; nothing was changed. Run pnpm doctor for the cause.","deactivatedBefore":[],"deactivatedAfter":[],"auditForThisId":0,"auditForPlainA":0}
{"statusCli":"U+00A0 then a","exit":1,"out":"The account identifier is not valid.","deactivatedBefore":[],"deactivatedAfter":[],"auditForThisId":0,"auditForPlainA":0}
{"bootstrapCli":"#267 id","exit":1,"out":"[PLATFORM_OWNER_BOOTSTRAP_ALREADY_CONSUMED] Platform-owner bootstrap has already been used and cannot be used again.","ownerRows":0}
```

**The Account as actor (`ops-actor.jsonl`)**

```json
{"step":"sign in","status":"200","sessions":1,"auditSignin":1}
{"step":"own access","status":200,"code":null}
{"step":"sign out","status":200,"sessionsLeft":0,"auditSignout":0,"apiLogOutageLines":1}
{"step":"owner row inserted directly","unattributedRecords":1}
{"step":"as owner: directory list","status":503,"code":"ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"step":"as owner: another Account's details","status":503,"code":"ACCOUNT_DIRECTORY_NOT_RECORDED"}
{"step":"as owner: assign a role (already held by OK, so expect a refusal or change)","status":409,"code":"ROLE_ASSIGNMENT_ALREADY_EXISTS","assignmentsBefore":2,"assignmentsAfter":2}
{"step":"as owner: create a role","status":503,"code":"ROLE_CHANGE_FAILED","roleRows":0}
{"step":"end","auditRowsWithThisActor":2,"byAction":[{"action":"auth.signin","outcome":"succeeded","n":"2"}],"apiLogOutageLines":1}
```

**The database half, without the writer (`db-half.jsonl`)**

```json
{"role":"ekk_runtime","appended":true,"grantRowCommitted":1,"serviceRecords":1,"unattributedForTheRow":0}
```

**Removal paths (`removal.jsonl`; the first expiry line used POST, the wrong method; the PUT line is the result)**

```json
{"step":"grant expiry change","status":404,"code":"NOT_FOUND","expiresAtSet":0}
{"step":"grant revoke","status":503,"code":"AUTHORIZATION_GRANT_REVOKE_FAILED","stillActive":1}
{"step":"role assignment revoke","status":503,"code":"ROLE_ASSIGNMENT_CHANGE_FAILED","stillActive":1}
{"step":"reactivate by CLI (deactivated by a direct row)","exit":1,"out":"The account's status could not be changed; nothing was changed. Run pnpm doctor for the cause.","stillDeactivated":1}
{"step":"deactivate by CLI, 65 astral characters (in the database, refused by the contract)","exit":1,"out":"The account identifier is not valid.","deactivated":0}
{"step":"grant expiry change (PUT)","status":503,"code":"AUTHORIZATION_GRANT_CHANGE_FAILED","expiresAtSet":0}
{"step":"grant expiry change (PATCH)","status":404,"code":"NOT_FOUND","expiresAtSet":0}
```

**A sign-up cannot choose its identifier (`choose-id.jsonl`)**

```json
{"label":"id in body","status":200,"storedId":"lmWSA675HyIUz6CIpoHm3QQbW5rZFc1b","chosen":false,"matchesGenerator":true}
{"label":"userId in body","status":200,"storedId":"kxD8Oe57zCAfrhKW4lk38EHiP33Lv8qq","chosen":false,"matchesGenerator":true}
```

**Sealed records outside the writer's pattern (`recount.json`)**

```json
{"records":133,"sealed":123,"outsideWriterPattern":49,"outsideAndSealed":46,"outsideInVerifiedExport_seq1to121":46,"byAction":{"account.created":42,"account.signin-method.add":1,"auth.signin":2,"database.change.unattributed":3,"grant.create":1}}
```

**Export verification, split only on U+000A (`audit-verify-export-split-on-newline.txt`)**

```json
{"head":"121","headLinkHash":"dc65c83b91e6574613ef8f3f408a60bc6e75088f995481bbbb5e4fbc23a93842","linksChecked":121,"counts":{"altered":0,"missing":0,"removed-or-reordered":0,"rewritten":0,"truncated":0},"findings":[],"checkpoints":{"total":0,"valid":0,"invalid":0,"untrustedKey":0,"unsigned":0,"newest":null,"signedThrough":null},"anchors":[],"trustedKeys":[],"assurance":{"state":"completeness-cannot-be-established","verifiedThrough":null,"stretches":[{"fromSeq":"1","throughSeq":"121","state":"completeness-cannot-be-established"}]},"header":{"type":"header","installationId":"74095800-338f-49cf-afb9-eea510f2e879","exportedAt":"2026-11-26T22:48:50.154Z","head":"121"},"exportProblems":[]}
```
