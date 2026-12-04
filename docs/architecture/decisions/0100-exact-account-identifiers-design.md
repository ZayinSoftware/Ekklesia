# #273 design: Account identifier integrity

- **Status:** the investigation and design behind
  [ADR 0100](0100-exact-account-identifiers.md), now **Accepted**. Not an ADR.
  - **Approved** on independent review at `59d1b40`, and merged as `3cb1294` (PR #276).
  - **Earlier reviews:** approved in principle at `cd5f2c4`; clarified at `2aa3b1f`.
  - **The maintainer's final decisions on merge** are recorded in "Review decisions" below.
  - **Implementation:** 273a merged as `32585cc` (PR #278), 273b as `65971e0` (PR #281), and 273c as
    `9d155ea` (PR #282); 273d is in review.
  - **The decisions on 273b's and 273c's reviews** are recorded in "Review decisions" below.
- **Source:** `main` at `5ff5c1a`. Every excerpt below is quoted from that commit.
- **Lab:** a disposable stack on 2026-11-27.
  - It was built from that commit, on the reference deployment's PostgreSQL image
    (`postgres:18.4-alpine3.24`, pinned in `deploy/compose.yaml`).
  - The API ran behind Caddy, and a real browser (headless Chromium) drove the shell.
  - Every Account is synthetic.
  - It builds on the #267 lab and its evidence
    ([the #267 investigation](0099-account-identifiers-in-the-security-audit-investigation.md)),
    re-measuring only what #273 needs.
- **Tracking:** part of #273. #267 depends on it.
- **Notation:** a character is written `U+XXXX`, and an identifier that contains one is written in
  brackets, for example `[U+00A0]a` for U+00A0 followed by `a`. No raw invisible or control
  character appears here.

**The rule this design enforces** (the maintainer, on #275): *Account identifiers are opaque and
immutable, and must never be silently transformed.* At every identity and authorization boundary, an
identifier addresses exactly the Account supplied, or is rejected. That holds wherever it comes from:
HTTP, a CLI, a module, an event, a session, or a database row. No boundary may silently:
- trim it, or change its case;
- normalize its Unicode, or replace malformed Unicode;
- decode it more than intended;
- substitute another identifier.

## Summary

- **Reproduced, and the most serious: the wrong Account's identity and authority.** These involve
  an Account `[U+00A0]a` beside an Account `a`, in each case with a success answer:
  - **Sessions:** a session of `[U+00A0]a` authenticates as `a`.
    - It reads `a`'s profile, and writes `a`'s preferences.
    - It uses `a`'s platform-owner authority, and its audit records name `a` as the actor.
    - It keeps using that authority **after `a` is deactivated**.
  - **Bootstrap:** the host's bootstrap command, naming `[U+00A0]a`, makes `a` the platform owner.
  - **Administration:** a role assignment and a grant requested for `[U+00A0]a` land on `a`, and
    details and grant listings for it return `a` (#273's original report).
- **Reproduced, substitution by decoding:**
  - **An invalid UTF-8 byte in a query value** (`?userId=a%FFb`) is decoded to U+FFFD, and the
    request **reads Account `a[U+FFFD]b`**.
  - **The PostgreSQL driver sends a lone surrogate as U+FFFD,** so a query naming `a[U+D800]b`
    matches `a[U+FFFD]b`.
- **Reproduced, misrouting:** no URL path can carry `.` or `..`, even percent-encoded. The WHATWG URL
  standard removes them, in the browser and in Node alike. In the shell, the link to Account `.` opens
  the Accounts directory, and `..` opens Settings.
- **Inconsistent rules:**
  - the contract counts 128 UTF-16 units, and the database 128 code points;
  - the database's whitespace rule **depends on how the cluster was initialized**: three locale
    configurations gave three different sets;
  - the shell refuses identifiers holding a control character.

  So some existing Accounts can sign in but can't be addressed at all.
- **Exact today:** case pairs, composed and decomposed forms, a space against `+` when encoded,
  `/` against a literal `%2F`, control and bidirectional characters, U+FFFD, relationship grants, and
  display names.
- **Root cause:** Core treats an Account identifier as text to clean. The contract trims (a Zod
  transform), boundaries use the cleaned value instead of refusing, and three transport layers
  substitute or drop characters (query decoding, the database driver, URL dot segments).
- **Recommendation** (ADR 0100):
  - **B + C + D.** One **exact, non-transforming** identifier contract for every identifier an
    installation can hold. A **stricter rule for new identifiers.** A **separate, reversible encoded
    namespace** for identifiers a URL can't carry as themselves.
  - **First, a small safety release (273a):** it refuses anything that would be transformed, so no
    operation can reach the wrong Account. Then the rest makes every existing Account exactly
    addressable and manageable.

## Review decisions (2026-11-27)

The maintainer reviewed this design at `cd5f2c4` and approved its direction in principle. Their
decisions, and where each is recorded:

| # | Decision | Recorded in |
| --- | --- | --- |
| 1 | All five subdivisions, each independently reviewable: 273a, strict handling; 273b, the exact contract; 273c, the URL form; 273d, Doctor; 273e, the database's creation rule | §12 |
| 2 | 273a adds the active-Account requirement to the Account directory's gate. The other direct platform-owner checks are reviewed, and findings documented | §3, §12 |
| 3 | The exact contract, as proposed. 273a's temporary refusals are accepted, and 273b onward restore exact use. The audit's existing restrictions stay until #267 | §6, §7, §11 |
| 4 | The coordinated package release, with explicit compatibility notes. Installed modules keep their bundled contracts until rebuilt, and upgrading Core doesn't correct them. A module upgrade and verification plan, event payloads included | §9 |
| 5 | The small plain alphabet and the `:` form, in API paths and query values, with the compatibility cost accepted and the shell in the same slice. The three ambiguities are resolved before implementation, with explicit CLI modes, and no automatic reinterpretation of older links. Exact UTF-8, a leading U+FEFF included; bounded, canonical, strict decoding; proof through the real browser, proxy, and HTTP stack (the `:` marker and its existence check were replaced on the second review, clarification 2) | §8 |
| 6 | 273e as part of #273, by its own migration: creation only; independent of locale; existing identifiers and references preserved; updates permitted; history and upgrades preserved; legacy Accounts created before the migration in its tests; no released migration edited | §10 |
| 7 | Doctor: counts only; never modifies, merges, or deactivates; concise and actionable; informational findings distinct from faults | §7 |
| 8 | 19c's copyable-command rule kept, and no encoded command in the Dashboard in this task. Host-side explicit encoded input is acceptable | §8 |
| 9 | ADR 0100, this document, and the plan revised; ADR 0099 reconciled; accepted ADRs and historical records intact | §11 |

**New in this revision:**
- **Measured, at function level** (Appendix B):
  - Hono gives `:Lg`, `%3ALg`, and `%3aLg` the same parameter and query value;
  - `TextDecoder` drops a leading U+FEFF by default;
  - `TextEncoder` turns a lone surrogate into U+FFFD;
  - non-canonical base64url (`Lh`) decodes like `Lg`;
  - Node's `process.argv` turns an invalid byte into U+FFFD.
- **The owner-check review** (§3): one more direct check, Settings' section list, which runs behind
  the evaluator.
- **The module status lookup answers `absent` for an existing Account** it skips (§3, source-read).
  273a fixes it (§9).
- **One question for the maintainer** (§10): migration 0013's capture check. Decided on the second
  review: 273e reconciles it.

**The second review (2026-11-27), at `2aa3b1f`,** kept those decisions, and clarified:

| # | Clarification | Recorded in |
| --- | --- | --- |
| 1 | 273e also replaces the locale-dependent identifier check in the event capture with the contract. It does so in its new migration, never editing 0013, and preserves everything else: other capture behaviour, historical events and audit records, immutability, and privilege boundaries. It is verified on the measured locales, with legacy Accounts before and after, and the supported full backup and restore. It reproduces the limitation first, then shows the fix. Valid legacy identifiers are kept apart from genuinely invalid pre-0013 ones, which stay a fault needing a reviewed recovery | §10 |
| 2 | No existence-dependent refusal: a reference means the same whichever Accounts exist. Encoded identifiers get an explicitly distinguishable namespace. Ordinary identifiers keep their URLs. Older links never select a different Account, and every contract-valid Account stays administrable. Strict encoding, decoding, lengths, and host commands are kept | §8 |
| 3 | The two-fixture plan accepted. Core's guarantees kept apart from older modules'. A safe upgrade procedure for installations holding affected identifiers. Handling of unverified builds evaluated. No packaging or compatibility-contract change without review | §9 |
| 4 | The exact contract accepts previously trimmed identifiers unchanged, rather than rejecting them. 273a's temporary strict behaviour is kept distinct from 273b's final one | §7, §9 |
| 5 | The sequence unchanged; focused documentation corrections only | §12 |

**New in this revision:**
- **Migration 0019's account-status capture has the same locale-dependent check,** so deactivation
  and reactivation are affected too. 273e corrects it with 0013's, called out for confirmation (§10).
- **The pinned digests:** both functions are pinned by the audit integrity check's release constants,
  and recorded in `ekklesia_core_security_audit_function`. 273e updates both, as migration 0015 did
  for the function it replaced (§10).
- **One Doctor count in 273a,** so that the upgrade procedure can run before 273b (§7, §9).
- **ADRs 0019, 0091, and 0092** specify the routes that gain encoded siblings, so they join the
  Amends list (§11).
- **The database encoding:** 273e's condition assumes UTF8. The migration refuses otherwise, and
  Doctor reports it, called out for confirmation (§10).
- **A recommendation for unverified module builds:** Core withholds affected identifiers from them.
  It gives `compatibility.moduleSdk` a new consequence, so it is for review (§9).

**The final decisions, on merge (2026-11-27):**

| # | Decision | Recorded in |
| --- | --- | --- |
| 1 | Both capture-function corrections, migration 0013's and 0019's, are approved for 273e | §10 |
| 2 | Incompatible or unverified modules are handled with the existing module lifecycle. `compatibility.moduleSdk` gets no new enforcement semantics, so the withholding recommendation is not taken | §9 |
| 3 | Installations holding affected identifiers turn off incompatible or unverified modules before upgrading to 273b, and turn them back on once compatibility is established | §9 |
| 4 | The early Doctor identifier count is approved for 273a | §7 |
| 5 | Doctor also checks the database's UTF-8 encoding, in 273a | §7, §10 |
| 6 | The non-UTF-8 refusal stays required in 273e's migration. **A database's encoding is never converted automatically** | §10 |
| 7 | The additional ADR amendments are approved: 0013, 0019, 0091, 0092 | §11 |

The "called out for confirmation" points above are all settled by these decisions.

**The decisions on 273b's review (2026-11-27),** when PR #281 merged:

| # | Decision | Recorded in |
| --- | --- | --- |
| 1 | The release that carries the unified contract begins the **0.3 minor line**. The line changes through its own reviewed release-preparation pull request (ADR 0082); no version changes before it | §9, the plan |
| 2 | #273, #274, and #267 are all complete before that release | §12, the plan |
| 3 | **Doctor's old-contract warning persists after the upgrade.** It counts the Accounts that modules built before 273b mishandle, and those identifiers remain. §9's upgrade procedure said the warning "clears"; it is corrected | §9 |
| 4 | The module guide no longer implies that Core already shows every identifier's hidden characters visibly. ADR 0099 decision 7 is applied surface by surface: 273c where it newly shows such identifiers, and #267 for the rest | `docs/module-development/account-identifiers.md` |
| 5 | #280, the shell's response decoders, is part of 273c. #279 stays separate | §12 |

**The decisions on 273c's review (2026-11-28),** when PR #282 merged:

| # | Decision | Recorded in |
| --- | --- | --- |
| 1 | The public helper names are accepted: `ekklesiaUserIdReference`, `encodeEkklesiaUserId`, `decodeEkklesiaUserId`, and `isPlainEkklesiaUserId`, from `@ekklesia/contracts`, `@ekklesia/module-sdk`, and `@ekklesia/module-ui-sdk`, which also exports `isEkklesiaUserId` | §8 |
| 2 | The host options are accepted: `--account-encoded`, `--user-id-encoded` with `--confirm-user-id-encoded`, and `--stream-account-encoded` | §8 |
| 3 | The fixed refusal `400 ACCOUNT_REFERENCE_NOT_PLAIN` is accepted: the API names the encoded form generally, and never computes one from an older reference | §8 |
| 4 | The bootstrap command's stricter argument parsing is accepted: one pair, never mixed, each flag once, and no other option | §8 |
| 5 | One codec implementation, held byte for byte by `@ekklesia/contracts` and `@ekklesia/module-ui-sdk`, is accepted. **Its parity test stays permanently** | §8 |

**The decisions on 273d's review (2026-11-28),** when PR #283 merged:

| # | Decision | Recorded in |
| --- | --- | --- |
| 1 | Confusable identifiers are grouped by connected components: a group is every Account connected through the approved comparisons (trimming, NFC, lowercasing), counted once | §7 |
| 2 | Grouping is bounded to 100,000 Accounts; past it, confusable groups are said to be uncounted, never zero | §7 |
| 3 | A finding that is incomplete or couldn't be established is a warning, said as such | §7 |
| 4 | The capture count covers valid identifiers only | §7 |
| 5 | Whether the capture restriction applies is detected by the deployed functions' digests | §7, §10 |
| 6 | No separate count of identifiers named by their encoded form | §7 |
| 7 | Every complete result states how many Accounts were checked | §7 |
| 8 | Wording, applied in 273e: the passing summary stays "Account identifiers handled exactly"; "nothing needs doing" becomes "No identifier changes are required."; a concise caveat that audited operations stay restricted until #267; confusable groups are said to be connected through the approved comparisons | §7 |

**The decisions on 273e's review (2026-11-28),** when PR #286 merged. They were approved as proposed
in the pull request, without comment:

| # | Decision | Recorded in |
| --- | --- | --- |
| 1 | Migration 0013's comment above the identifier condition, part of the function's text, is kept byte for byte, though it still says "no surrounding whitespace": nothing but the condition changes | §10 |
| 2 | A non-UTF-8 database's refusal reaches the operator as the sanitized migration name; Doctor's `postgresql.encoding` and the database server's log give the reason. The runner is not changed to surface it | §10 |
| 3 | The creation rule is listed with the event log's protections, beside the identifier-change refusal, so a problem with it fails Doctor's `events.log` | §10 |
| 4 | A missing capture function reads as not applicable for the identifier finding, as 273d decided; the integrity check reports it missing | §7, §10 |
| 5 | The capture warning names migration 0024 rather than 273e | §7 |
| 6 | Tests hold an Account created before 0024 by lifting the creation rule for one owner transaction (`core/tests/support/legacy-accounts.ts`); a fixture only, with no production exception | §10 |
| 7 | 273d's capture tests run on a database migrated through 0023, where the released functions are | §7 |
| 8 | `account-directory`'s two padded-identifier cases are dropped from its "the database refuses it" test: after 0024 they are valid identifiers the capture accepts, and new ones are the creation rule's | §10 |
| 9 | #285, Doctor's wording for a database behind its release, stays separate | — |

## 1. Confirmed root cause

**The contract transforms instead of refusing** (`packages/contracts/src/identity.ts`):

```ts
// identity.ts:13
export const ekklesiaUserIdSchema = z.string().trim().min(1).max(128).brand<"EkklesiaUserId">();
// identity.ts:81-85
export function createAuthenticatedPrincipal(userId: unknown): EkklesiaAuthenticatedPrincipal {
  return Object.freeze({
    kind: "authenticated",
    userId: parseEkklesiaUserId(userId),
  });
}
```

**Consumers use the transformed value, not the input.** The session path
(`core/src/identity/runtime.ts:544-555`) checks deactivation on the exact id, then builds the
principal from the trimmed one:

```ts
      const userId = session?.user?.id;
      if (typeof userId === "string") {
        ...
          deactivated = await isAccountDeactivated(options.db, userId);
        ...
        return deactivated ? ANONYMOUS_PRINCIPAL : createAuthenticatedPrincipal(userId);
```

The same pattern, where the parsed value replaces the input:
- **HTTP routes:** `account-directory-routes.ts:312`; `access-routes.ts:124, 204, 229`;
  `role-routes.ts:689, 747`; `grants-routes.ts:194, 314`;
- **host and bootstrap:** `core/src/cli/bootstrap-platform-owner.ts:60` and
  `core/src/authorization/initial-owner.ts:272`;
- **stored rows:** `core/src/authorization/store.ts:265`, `userId: parseEkklesiaUserId(row.userId)`;
- **actors:** `packages/contracts/src/authorization.ts:226`, `createUserActor`;
- **events:** the dispatcher (`core/src/events/dispatcher.ts:225-244`) delivers the schemas'
  parsed payload (`packages/contracts/src/module-account.ts:61-75`).

**Some boundaries already refuse,** each with its own rule:
- `core/src/account/status.ts:69-76`, `assertAccountId`;
- `core/src/authorization/relationship-grants.ts:88-92`, `accountOf`;
- `core/src/account/display-names.ts:45-47`, `couldBeAccount`;
- `core/src/events/account-status.ts:29-31`, a second `couldBeAccount`, for the module status
  lookup;
- `surfaces/shell/src/dashboard-routes.ts:315-325`, `isAccountIdSegment`, which also refuses C0
  controls and DEL.

**Transport layers substitute or drop characters:**
- the query decoder turns invalid UTF-8 into U+FFFD, and `+` into a space;
- the `pg` driver encodes a lone surrogate as U+FFFD;
- the URL standard removes `.` and `..` path segments, encoded or not;
- Node gives a host command an invalid byte in an argument as U+FFFD;
- `TextDecoder`, with its default options, drops a leading U+FEFF.

**The rules disagree** on length unit and whitespace, and the database's whitespace rule varies by
installation (§2).

## 2. The identifier validation and representation matrix

| Boundary | Length | Whitespace | Well-formed / U+0000 | Transforms? | Where |
| --- | --- | --- | --- | --- | --- |
| Better Auth (creation) | 32 | none | n/a | generates `[A-Za-z0-9]{32}`; a client can't choose | `@better-auth/core` 1.7.19 `utils/id.mjs:4`; tested in #267 |
| PostgreSQL text | any | any | no U+0000; valid UTF-8 only | no | — |
| Migrations 0013 and 0019, the capture functions (INSERT, UPDATE, DELETE of the Account and of its status) | 1–128 **code points** | no `[[:space:]]` at either end, **locale-dependent** | inherits text | no (refuses) | `0013_event_log.sql:153`, `0019_account_status.sql:48-49` |
| Zod contract | 1–128 **UTF-16 units** | **trimmed** (JavaScript's set) | accepts both | **yes** | `identity.ts:13` |
| `assertAccountId` (host status) | 1–128 UTF-16 | must equal its trim | accepts both | no (refuses) | `status.ts:69-76` |
| `accountOf` (relationship grants) | as the contract | parsed must equal input | accepts both | no (refuses) | `relationship-grants.ts:88-92` |
| `couldBeAccount` (display names) | 1–128 UTF-16 | must equal its trim | accepts both | no (skips) | `display-names.ts:45-47` |
| `couldBeAccount` (module status lookup) | 1–128 UTF-16 | must equal its trim | accepts both | no, but **answers `absent`** for a value it skips | `events/account-status.ts:29-31` |
| Shell `isAccountIdSegment` | 1–128 UTF-16 | must equal its trim | refuses C0 and DEL | no (refuses) | `dashboard-routes.ts:315-325` |
| Shell URL building | — | — | `encodeURIComponent` throws on a lone surrogate | percent-encodes | `dashboard-routes.ts:390-393` |
| URL path (WHATWG, browser and Node) | — | — | — | **removes `.` and `..` segments, including `%2E` forms** | measured |
| API path parameter (Hono) | — | — | no substitution observed: a path with an invalid byte found no Account (404); the mechanism is inferred | decodes once, so `:Lg`, `%3ALg` and `%3aLg` give the same parameter (in-process) | measured |
| API query value (Hono) | — | `+` becomes a space | **an invalid byte becomes U+FFFD** | decodes once, so `%3ALg` and `:Lg` are the same value | measured |
| Host command arguments (Node `process.argv`) | — | — | **an invalid byte becomes U+FFFD**; a leading U+FEFF is kept | **yes** | measured |
| UTF-8 decoding (`TextDecoder`) | — | — | **the default drops a leading U+FEFF**; `fatal` refuses invalid bytes | **yes**, unless `ignoreBOM` is set | measured |
| JSON request body | — | — | can carry a lone surrogate or U+0000 | no | — |
| `pg` driver (to PostgreSQL) | — | — | **a lone surrogate becomes U+FFFD**; U+0000 errors | **yes** | measured |
| Database equality | — | — | — | no: deterministic `default` collation; `Ab`≠`ab`, NFC≠NFD | measured |
| Event payload schemas | as the contract | **trimmed** | as the contract | **yes** | `module-account.ts:61-75` |
| Audit writer (until #267) | ≤200 UTF-16 | — | — | no (refuses the pattern) | ADR 0099 |
| Host commands (19c) | ≤128 | — | — | no (offers no command) | ADR 0097 §5 |

**Whitespace, measured** (`[[:space:]]` over the BMP, PostgreSQL 18.4):

| Cluster | Provider and locale | Set (hex) |
| --- | --- | --- |
| reference image's default | libc, `en_US.utf8` | 9–d, 20, 85, 2000–2006, 2008–200a, 2028, 2029, 205f, 3000 |
| `--locale=C --encoding=UTF8` | libc, `C` | 9–d, 20 |
| `--locale-provider=builtin --builtin-locale=C.UTF-8` | builtin, `C.UTF-8` | 9–d, 20, 85, a0, 1680, 2000–200a, 2028, 2029, 202f, 205f, 3000 |
| JavaScript `trim()` | Node 24 | 9–d, 20, a0, 1680, 2000–200a, 2028, 2029, 202f, 205f, 3000, feff |

So **migration 0013's rule is not one rule:** which identifiers an installation can hold depends on
how its cluster was initialized. No single contract can "follow the database".

**Units:**
- **128 code points** is up to 256 UTF-16 units and 512 UTF-8 bytes.
- **The contract's 128 UTF-16 units** is at most 128 code points.
- **Identifiers of 65 to 128 astral characters** fit the database but not the contract (#267's lab).

**Representable:** an identifier created since migration 0013:
- is valid UTF-8, so it has no lone surrogate;
- has no U+0000;
- has 1 to 128 code points.

That is true whatever the locale.
- **Before migration 0013,** the column was plain `text` with no length rule
  (`0000_identity_core_tables.sql`). So a row inserted directly before then could be empty or longer
  than 128 code points.
- Better Auth never made one; its identifiers are 32 characters. Doctor reports any such row as a
  fault (§7).
- Migration 0013 checks rows as they change, not the rows it found.

## 3. Every affected boundary

**Labels:**
- **R:** reproduced in this lab, or in #267's where stated.
- **S:** source-inspected.
- **Blocked by #267:** the read or change reached the right Account, but its audit record was refused
  (ADR 0099 isn't implemented yet).

| Boundary | Identifier from | Behaviour today | |
| --- | --- | --- | --- |
| **Session to principal** (`runtime.ts:544-555`) | session row | **wrong Account:** `[U+00A0]a`'s session acts as `a`, with `a`'s authority, **even after `a` is deactivated** | R |
| Actor construction (`createUserActor`) | principal | trims (inherits the principal) | S |
| Account details (`GET /api/v1/accounts/:userId`) | path | **wrong Account** for `[U+00A0]a`; `.` and `..` give 404; an invalid byte gives 404 (not found, no substitution) | R |
| Grant listing (`GET /api/v1/grants?userId=`) | query | **wrong Account** for `[U+00A0]a`; **`a%FFb` reads `a[U+FFFD]b`**; a raw `+` reads `a b`; U+0000 gives 503 | R |
| Role-assignment listing (`GET /api/v1/role-assignments?userId=`) | query | parsed by the same contract (`role-routes.ts:689`) | S |
| Role assignment and grant creation | JSON body | **wrong Account** for `[U+00A0]a`, with `201` (#267's lab) | R |
| Access inspection (`/api/v1/accounts/:userId/access`) | path | trims, then builds a principal from it (`inspection.ts:327, 361`) | S |
| **Account status lookup for modules** (`core/src/events/account-status.ts:33-70`, `couldBeAccount`), also the dispatcher's reconciler | module call | **answers `absent` for an existing Account** whose identifier `trim()` would change, or that is over 128 UTF-16 units. ADR 0085 treats `absent` as final (remove or unlink). Every other value is matched exactly, with results keyed by the stored row | S |
| Display names (`POST /api/v1/accounts/display-names`) | JSON body | exact; a lone surrogate gives `null` (results keyed by the row's id); U+0000 gives 503 | R |
| Exact-email lookup | JSON body (email) | names no Account by id | — |
| Relationship grants (module API) | module call | **exact:** refuses a value the contract changes | S |
| Effective authorization (evaluator) | principal | evaluates the principal's id exactly, so it inherits the session confusion | R |
| **Stored grant rows** (`store.ts:265`) | database | parses each row's `user_id` with the trimming contract: a row of `[U+00A0]a` is reported as `a`'s | S |
| Host status commands (`status.ts:69-76`) | argv | **strict:** refuses `[U+00A0]a` and 65 astral characters (#267's lab). So they can't be deactivated at all | R |
| **Bootstrap command** | argv | **wrong Account:** makes `a` the platform owner | R |
| Initial owner (`initial-owner.ts:272`) | database row | uses the parsed value of a stored id | S |
| **Event delivery to modules** | event payload | **delivers `a` for a stored `[U+00A0]a`** (the built schemas, run on the payload); the dispatcher delivers the parsed payload (`dispatcher.ts:225-244`) | R (function level) + S |
| Event streams (`account:<id>`) | trigger | exact; `accountOf(stream)` slices exactly (`events/operations.ts:273`) | S |
| **Account row and status changes** (the capture functions of migrations 0013 and 0019: `0013_event_log.sql:151-156`, `0019_account_status.sql:46-50`) | database row | checks the identifier with the cluster's `[[:space:]]` on creation, on a change of name, email, or verification, on deletion, and on deactivation and reactivation. So an Account whose identifier fails the current cluster's class can't change those, be deleted, or be deactivated (§10) | S, with the locale measurement; 273e reproduces it first |
| Shell routing | URL | strict: `[U+00A0]a` and control-character Accounts give "Page not found"; the browser sends **`.` to the directory and `..` to Settings**; everything else is exact | R |
| Case, NFC/NFD, `+`/space, `/`/`%2F`, bidi, U+FFFD | all | exact; non-ASCII reads are blocked by #267 | R |

**Stored authorization records:**
- **Evaluated for the wrong Account (R).** `a`'s grants are evaluated for the `[U+00A0]a` session,
  because its principal is `a` (§4, step 2). `[U+00A0]a`'s own rows are never evaluated for it.
- **Revoked by id (R):** revoking `[U+00A0]a`'s grant by its id fails closed: `503`, the row
  unchanged, and no record.
  - The cause: the revoke records the row's exact `user_id` (`store.ts`, `subjectAccountId:
    row.userId`), which #267's writer refuses. That is blocked by #267, not misattributed.
- **Reported as the wrong Account (S, and not reachable today):**
  - `toGrantRecord` (`store.ts:265`) parses each row's `user_id` with the trimming contract, so a
    row of `[U+00A0]a` would be reported as `a`'s wherever grant records are returned.
  - Through the API today, no request returns such a row: the grant listing trims its query first,
    and the listing for `[U+00A0]a` returned `a`'s own row.
  - **273a must change both together.** Fixing the route alone would expose the mislabelling.

**Direct platform-owner checks.** Reviewed for the maintainer's decision 2, reading the source at
`5ff5c1a`:
- **The search:** every file in `apps`, `core`, `surfaces`, and `packages` (TypeScript and the
  migrations' SQL, tests and builds excluded) naming the owner table, its schema object, or the
  owner check.
- **The result:** 24 files, every one classified below.

| Reader | Kind | Requires an active Account? |
| --- | --- | --- |
| The evaluator's bypass (`evaluator.ts:505-520`) | authority | **yes:** a deactivated Account is denied before the bypass |
| Delegation (`delegation.ts`) | authority | yes, through the evaluator's explanations |
| **The Account directory's gate** (`account-directory-gate.ts:39-40`): the directory, the detail read, and Settings' `accounts` section | authority | **no** (R, through the session confusion, §4) |
| **Settings' section list** (`dashboard-settings-routes.ts:154-158`, `isOwner`): whether General, Branding, and System are listed | presentation of authority | **no**, but a deactivated Account never reaches it. It runs after `requireRead`, which goes through the evaluator (`core.modules.ui.read`, baseline `authenticated`). No API route sits behind those three sections yet (none in `apps/api/src`). Source-read |
| The directory's `platformOwner` and only-active-owner flags (`directory.ts:196, 266`) | bookkeeping | shown, not authority; the only-active count already leaves deactivated owners out |
| The last-active-owner protection (`status.ts:129-134`) | bookkeeping | it is itself a status check |
| The evaluator's facts (`facts.ts:160-190`) | authority, through the evaluator | reads the owner and deactivated flags in one query; the evaluator checks deactivation first |
| Granting, revoking, bootstrap, initial owner (`store.ts`, `bootstrap.ts`, `initial-owner.ts`; migrations 0002 and 0007) | writes, and the bootstrap marker | — |
| Audit capture and verification (migrations 0012, 0021, 0023; `core/src/audit/actions.ts`, `integrity.ts`, `verify.ts`) | bookkeeping | records changes to the table; no decision |
| The shell (`access-protocol.ts:839-943`) | presentation | shows the directory's flags |
| Wiring and definitions (`app.ts`, `account-directory-routes.ts`, `ports.ts`, `schema.ts`, `privileges.ts`, migration 0001) | — | — |

**What 273a changes:**
- **The owner port answers whether an Account is an active platform owner.** `isPlatformOwner` also
  requires that no status row deactivates the Account.
- **So both direct checks require an active Account,** and no later gate can leave it out.
- **No other direct gate was found.**

## 4. Evidence

**Method:**
- **Stack:** the API ran as the runtime role behind Caddy, and the host commands as the migration
  owner.
- **Seeding:** a seed Account signed up over the API, and its credential was copied to the
  synthetic Accounts. Every identifier was built from code points, and logged as hex.
- **Requests:** through Caddy, `curl --path-as-is`, and a real browser over CDP. Direct API requests
  carried the session cookie explicitly.

**Results** (verbatim lines in Appendix B):
1. **Bootstrap** (fresh database), naming `[U+00A0]a`: exit 0, "complete for user `a`", and the
   active owner is `a`.
2. **Session of `[U+00A0]a`:**
   - its session row and `auth.signin` name `[U+00A0]a`;
   - `GET /api/v1/account` returns `a`'s name and email;
   - `PATCH /api/v1/account/preferences` writes `a`'s row;
   - the platform-owner directory read succeeds, and its record's actor is `a`;
   - after `a` is deactivated, its profile gives 403, but the directory read still succeeds. Traced
     in source:
     - the profile route goes through the evaluator, which denies a deactivated Account everything
       (`evaluator.ts:505-512`);
     - the directory's platform-owner gate checks only the owner row
       (`apps/api/src/account-directory-gate.ts:40`, `isPlatformOwner`), not the Account's status.

     Normally a deactivated Account never reaches a gate, because its sessions authenticate as
     nobody. The confusion is what exposes the difference, and 273a removes the confusion.
     **Decided on review:** 273a requires an active Account in every direct platform-owner check
     (§3).
3. **Exact-target probes:** 15 Accounts, each holding one distinct grant (§3, Appendix B).
4. **Dot segments:** `.`, `..`, `%2E`, `%2E%2E` and `.%2E` all give 404, both direct to the API and
   through Caddy. Node's `URL` removes them from the pathname too.
5. **Mechanisms, at function level:**
   - the `pg` driver echoes a lone surrogate back as U+FFFD, and matches `a[U+FFFD]b`;
   - the built event schemas deliver `a` for `[U+00A0]a`.
6. **Locale:** three clusters, three whitespace sets (§2).
7. **Browser:** 11 Accounts' detail pages, as the shell links them (§3).
8. **Equality:** the `default` collation is deterministic, and case and NFC/NFD pairs are distinct
   rows.

## 5. Exact-target security guarantees

After the correction, for every operation:
1. **One identifier, one Account.** An operation names exactly one identifier, taken exactly as
   received. It either acts on the Account with exactly that identifier, or is refused. It never
   acts on another.
2. **No silent change.**
   - No boundary trims, case-folds, normalizes, replaces malformed Unicode, decodes twice, or
     substitutes. A value that would need any of these is refused, with a 4xx code or a CLI error,
     before any database access.
   - A URL reference is classified on its raw text.
3. **A session is its own Account.**
   - A session's principal is its own row's identifier, exactly.
   - An identifier that can't be represented gives an anonymous principal, never another Account's.
   - The deactivation check and the principal use the same identifier.
4. **Authority needs an active Account.** Every check that grants authority refuses a deactivated
   Account: the evaluator's, and every direct platform-owner check.
5. **Stored rows keep their owner.** A stored identifier is used exactly. A row whose identifier
   fails the contract is an error, never reinterpreted.
6. **Events name their Account.** An event's `accountId` is delivered exactly as stored. Core can't
   vouch for a module's own parsing (§9).
7. **URLs are canonical and unambiguous.**
   - Each identifier has exactly one URL, and encoding and decoding are inverse functions.
   - A reference's meaning is fixed by its position, plain or encoded, never by which Accounts exist.
   - An older link either means what it meant, or is refused.
8. **A refusal changes nothing.** A refused operation commits nothing, and no other Account is
   affected.
9. **Host commands are explicit.**
   - A value is literal or encoded by the option that carries it, never by a guess.
   - 19c's command-safety rule is unchanged.

## 6. The proposed unified identifier contract

**One predicate, used everywhere: `isEkklesiaUserId(value)`.** A value is an Account identifier
exactly when:
- it is a string;
- it is well-formed UTF-16 (`value.isWellFormed()`, no lone surrogate);
- it holds no U+0000;
- it has 1 to 128 code points (`[...value].length`).

**What it doesn't do:** no trimming, whitespace rule, normalization, or case rule. These are opaque
bytes, not text.

**Why this definition:**
- It is exactly the set of strings PostgreSQL can hold, within migration 0013's length, whatever
  the locale. **Every identifier created since migration 0013 satisfies it,** and so does every
  identifier Better Auth ever made.
- A row inserted directly before migration 0013 could be empty or over 128 code points (§2). Core
  refuses to address one, and Doctor reports it as a fault (§7).
- An identifier with whitespace at an end that a particular database would have refused simply
  doesn't exist there, so it is not found.

**`parseEkklesiaUserId` returns its input itself, or throws.** `ekklesiaUserIdSchema` becomes a
refinement, not a transform. Every local variant is replaced by the predicate:
- `assertAccountId`;
- `accountOf`;
- both `couldBeAccount`s (display names, and the module status lookup);
- `isAccountIdSegment`;
- the event schemas.

**The creation rule, for new identifiers only:** `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`, ASCII.
- **What it guarantees:** a new identifier is safe in a URL path segment, in a shell argument (it
  never starts with `-`), and as a filename, and is never `.` or `..`.
- **Who already meets it:** Better Auth's generated identifiers, and the UUID mode.
- **It applies where an identifier is created:** sign-up, enrollment, the initial-owner path, and
  any future supported import (ADR 0099's import guidance). It never applies to an existing
  identifier.
- **The database enforces it from 273e** (§10).

**Immutable.** Migration 0013's `BEFORE UPDATE` trigger refuses any change of an identifier, and
nothing here changes that.

## 7. Compatibility policy for existing Accounts

- **Every existing Account stays exactly addressable and manageable,** whenever its identifier
  satisfies the contract (§6). Only a row inserted directly before migration 0013 can fail it (§2).
  It can be named exactly:
  - in a JSON body;
  - in a URL: plain identifiers as today, others in the encoded namespace (§8);
  - in a host command, by the literal or the encoded option (§8).
- **What that unlocks:**
  - it can be **deactivated and its access revoked**, with #267 recording it, and with 273e where
    the cluster's whitespace class refused it (§10);
  - its session is **its own**;
  - nothing it does is attributed to another Account.
- **No identifier is rewritten,** and no reference is migrated.
- **What each kind of existing identifier gets:**

  | Existing identifier | Today | After |
  | --- | --- | --- |
  | JavaScript-only whitespace at an end (`[U+00A0]a`) | confused with `a`, or unaddressable | exact; encoded namespace |
  | 65–128 astral characters | refused everywhere | exact; encoded namespace |
  | Control or bidirectional characters | refused by the shell; blocked by #267 | exact; encoded namespace; visible presentation (ADR 0099) |
  | `.` or `..` | no URL path; the shell misroutes; exact as a query value | exact; encoded namespace |
  | `/`, `%`, `?`, `#`, space, `+` | exact as a query value, and in a path if well encoded; a raw `+` in a query is a space; the detail read is refused by #267, except for `a/b` | exact; encoded namespace |
  | Beginning with `:` | exact, percent-encoded | exact; encoded namespace (`:Lg` is `Okxn`) |
  | Empty, or over 128 code points (inserted before migration 0013) | unaddressable | still unaddressable: an installation fault, recovered only by a reviewed procedure |
- **The temporary strict behaviour (273a), accepted on review.** Before the contract changes,
  everything that would transform is refused.
  - **Its cost,** for an Account like `[U+00A0]a`:
    - it can still sign in, but its session is anonymous (never `a`);
    - administration refuses it;
    - its Account events aren't delivered to modules: that Account's stream is deferred, and five in
      a row can keep a module's whole consumer paused until an operator resumes it (§9).
  - **It is temporary.** 273b's final behaviour accepts the identifier unchanged, as itself; 273c,
    273d, and #267 complete it.
  - **Two Doctor checks ship with 273a** (decided on merge), read-only:
    - **how many Accounts the strict handling refuses,** as a count. The upgrade procedure needs it
      before 273b (§9);
    - **whether the database's encoding is UTF-8.** A database that isn't is a fault (§10).

**Diagnosis (273d), decided on review.** One Doctor check, `accounts.identifiers`:
- **Counts only.** It never prints, logs, or stores an identifier. Module ids may be named.
- **Read-only.** It never modifies, merges, or deactivates an Account, and suggests no command that
  would.
- **Independent of locale.**
  - Trimming, NFC, and case folding are computed in Doctor's own process, with JavaScript's `trim()`,
    `normalize("NFC")`, and `toLowerCase()`.
  - It reads the identifiers in pages.
  - **One exception:** the migration-0013 finding asks the database itself, with its `[[:space:]]`,
    because it is about what this cluster's check refuses.
- **Concise:** one line per finding, with its count, and nothing for a count of zero.
- **Informational findings are kept separate from faults:**

  | Finding | Kind | Status | What Doctor says to do |
  | --- | --- | --- | --- |
  | Identifiers outside the creation rule | legacy compatibility | `pass`, with a detail line | nothing: they stay fully supported |
  | Confusable groups (equal after trimming, NFC, or case folding) | legacy compatibility | `pass`, with a detail line | they are distinct Accounts. Before 273a, a request naming one could have reached another, so review their access in Settings → Accounts |
  | Affected identifiers (§9), from 273a | legacy compatibility, with an effect | `warning` | before upgrading to 273b, turn off every module not yet compatible with it, and turn it back on once it is (§9) |
  | The database's encoding isn't UTF-8, from 273a | fault | `failure` | move the data into a UTF-8 database with a reviewed backup and restore. Core never converts it |
  | Identifiers that migration 0013's or 0019's check refuses on this cluster, until 273e | legacy compatibility, with an effect | `warning` | their name and email changes, deletion, and deactivation are refused until 273e's migration is applied |
  | Identifiers outside the exact contract (empty, or over 128 code points, from before migration 0013) | fault | `failure` | Core can't address them. Recovery needs an explicitly reviewed procedure. Nothing is repaired automatically |
  | 273e's trigger, or a replaced capture function, missing or changed | fault | `failure`, from the existing trigger and integrity checks (§10) | restore them by migration |

## 8. HTTP and browser transport

**Decided on review:**
- **First review:** one small plain alphabet; the compatibility cost accepted; the shell changed in
  the same slice (273c).
- **Second review:**
  - a reference's meaning must not depend on which other Accounts exist;
  - encoded identifiers get an explicitly distinguishable namespace;
  - ordinary identifiers keep their URLs;
  - older links never select a different Account.

  This replaces the first revision's `:` marker and its existence check.

**The form:**
- **JSON bodies** carry an identifier as a JSON string, exactly, with no encoding.
- **Plain identifiers keep today's URLs.** An identifier matching `^[A-Za-z0-9_-]{1,128}$` travels as
  itself, where it travels today. Every generated identifier is plain.
- **Every other identifier travels in the encoded namespace,** as its UTF-8 bytes in unpadded
  base64url. For example:
  - `.` is `Lg`, and `..` is `Li4`;
  - `a/b` is `YS9i`;
  - `[U+00A0]a` is `wqBh`, and `[U+FEFF]a` is `77u_YQ`;
  - the literal identifier `:Lg` is `Okxn`.

**Where each one travels.** The names are indicative; 273c's review settles them.

| Plain identifiers, as today | Every other identifier: the encoded namespace |
| --- | --- |
| `GET /api/v1/accounts/<id>` | `GET /api/v1/encoded-accounts/<encoded>` |
| `GET /api/v1/accounts/<id>/access` | `GET /api/v1/encoded-accounts/<encoded>/access` |
| `GET /api/v1/accounts/<id>/access/explain` | `GET /api/v1/encoded-accounts/<encoded>/access/explain` |
| `GET /api/v1/grants?userId=<id>` | `GET /api/v1/grants?encodedUserId=<encoded>` |
| `GET /api/v1/role-assignments?userId=<id>` | `GET /api/v1/role-assignments?encodedUserId=<encoded>` |
| the shell's `/settings/accounts/<id>` | `/settings/accounts/~/<encoded>` |
| the shell's `/settings/access/accounts/<id>` | `/settings/access/accounts/~/<encoded>` |
| host commands: `--account <id>` | `--account-encoded <encoded>` |

- **Return targets** are shell paths, and follow the same rows. A return target arrives as a query
  value. Once that value is decoded, the path's own segments are read raw, by the same rules.
- **Listings:** a listing takes `userId` or `encodedUserId`, exactly one. The grant listing already
  refuses unknown query keys. The role-assignment listing ignores them today, so 273c makes it refuse a
  request with both or neither.
- **Why two shapes:**
  - **the API's encoded routes are a sibling prefix,** beside `/api/v1/modules/`, as the device routes
    are. So no module route, and no route under `/api/v1/accounts/`, can collide with them;
  - **the shell can't add a top-level Settings path.** `/settings/<name>` is a module's settings,
    with only section names reserved (`dashboard-routes.ts:262-308`). So the encoded paths sit under
    the existing prefixes, behind a `~` segment. The shell answers every deeper path there with "not
    found" today (`dashboard-routes.ts:280-285, 335-341`). `~` isn't plain, so a later sub-page
    `/settings/accounts/<id>/<page>` can't collide with it either.

**The inventory behind it,** at `5ff5c1a`:
- every API route with a path parameter, and every query key read, in `apps/api/src`;
- the shell's router (`dashboard-routes.ts`), its API client (`access-protocol.ts`), and every
  `encodeURIComponent` call in `surfaces/shell/src`.

Only these five API positions and two shell paths carry an Account identifier. Every other path
parameter names a role, grant, assignment, permission, device, group, or module.

**Why the meaning is stable and unambiguous:**
- **The position fixes the meaning.**
  - A plain position holds a plain identifier, as itself.
  - An encoded position holds an encoded identifier.
  - No database lookup decides which, so a reference means the same thing whichever Accounts
    exist.
- **No older URL used an encoded position.** The encoded routes, query parameter, shell paths, and
  option are all new (the inventory above). So no older link or client can land in one.
- **A plain position accepts only plain text.**
  - Its raw value must match `[A-Za-z0-9_-]{1,128}`, or it is refused (400) and never decoded.
  - The value is read from the raw request target, never from a decoded parameter. Hono gives `:Lg`,
    `%3ALg` and `%3aLg` the same parameter (measured, Appendix B), so reading after decoding would blur
    them.
- **So an older link never selects a different Account:**
  - an older link to a plain identifier means the same Account as before;
  - every other older link is refused, whether percent-encoded or raw with any other character, and
    the shell offers a deliberate resolution (below).
- **Each identifier has exactly one URL.** A plain identifier is refused in the encoded namespace.
- **The three ambiguities the first review named are resolved:**
  1. **A literal identifier that begins with `:`** isn't plain, so it travels only in the encoded
     namespace: `:Lg` as `Okxn`. No character has a special meaning any more.
  2. **An older link that looks like a new one** can't exist: the new forms live where no older link
     did.
  3. **A host-command value** is literal or encoded by its option, never by its text (below).

**Encoding and decoding exactly** (each hazard measured, Appendix B):
- **Encoding validates first.** Only a value that satisfies the contract is encoded. `TextEncoder`
  silently turns a lone surrogate into U+FFFD, so it must never see one.
- **Decoding is bounded and strict.** It runs these checks in order, refusing at the first failure,
  before any database access:
  1. **at most 683 characters.** 128 code points of 4 bytes are 512 bytes, which is 683 base64url
     characters;
  2. **canonical unpadded base64url:**
     - only its own alphabet, with no padding;
     - no length one more than a multiple of 4;
     - re-encoding gives the same text. Without this check, `Lh` would also decode to `.`;
  3. **at most 512 bytes;**
  4. **a fatal UTF-8 decoder that keeps a leading U+FEFF** (`TextDecoder` with `fatal: true` and
     `ignoreBOM: true`):
     - by default, `TextDecoder` drops a leading U+FEFF, so `77u_YQ` would decode to `a`, another
       Account;
     - `Buffer#toString` replaces invalid bytes, so it is never used;
  5. **the contract;**
  6. **not plain,** so that no identifier has two forms.
- **Round trip:** every identifier that satisfies the contract encodes and decodes to itself, and
  every accepted encoded value is the encoding of what it decodes to.

**Host commands take explicit options,** never a guess:
- **`--account <identifier>`:** the literal identifier, exactly as given, never decoded;
- **`--account-encoded <encoded>`:** the encoded form, decoded as above;
- **exactly one of them,** or the command refuses with a usage error and changes nothing;
- **bootstrap's pair, likewise:** `--user-id` with `--confirm-user-id`, or `--user-id-encoded` with
  `--confirm-user-id-encoded`. The two are never mixed, and must name the same identifier;
- **the literal option refuses U+FFFD:**
  - Node replaces an invalid byte in an argument with U+FFFD (measured, Appendix B), so a literal
    U+FFFD can't be told from a substitution;
  - such an identifier is named with the encoded option.

**Older browser links get a deliberate, safe resolution.** The shell reads its own path's raw
segment:
- **A plain value in a plain position, or a valid value in an encoded position:** the page opens.
  A lone `~` in a plain position is not plain, so it is handled as below.
- **Anything else in a plain position** (an older, percent-encoded link, or raw non-plain text):
  **the shell opens no Account.**
  - It says the link uses an older format.
  - It shows the identifier that link named: one percent-decoding, then the contract, displayed with
    ADR 0099's visible presentation.
  - It offers that Account's current link, which the person may choose to follow.
  - A link that can't be decoded, or names no valid identifier, says so.
- **An invalid value in an encoded position:** the shell says the link isn't valid.

**Every contract-valid existing Account stays administrable:**

| Identifier | Dashboard and API URLs | Host commands | JSON bodies |
| --- | --- | --- | --- |
| Plain, which every generated identifier is | today's URLs | `--account` | exact |
| Any other identifier that satisfies the contract | the encoded namespace | `--account-encoded`, or `--account` where the shell can pass it and it holds no U+FFFD | exact |

A genuinely invalid identifier, from before migration 0013, is the exception. Core can't address
it, and it stays an installation fault (§7, §10).

**Why it solves the measured problems:** every URL carries only `[A-Za-z0-9_-]`. So it never meets
dot segments, `+` as a space, invalid-UTF-8 replacement, double-decoding, or `%`.

**Proof through the real stack, before 273c merges.** Run in Chromium, through Caddy as deployed, and
directly against the API's Node server:
- **reaching the right Account:**
  - `/api/v1/encoded-accounts/Lg` and `/settings/accounts/~/Lg` reach `.`;
  - `Okxn` reaches the literal `:Lg`;
  - `77u_YQ` reaches `[U+FEFF]a`;
- **plain positions:** `%3ALg`, `:Lg`, `a%2Fb`, and `%61` are refused (400), and resolve to nothing;
- **listings:**
  - `?encodedUserId=Lg` lists `.`'s grants;
  - `userId` and `encodedUserId` together are refused;
- **one URL each:** a plain identifier in the encoded namespace is refused;
- **bounds and canonical form:**
  - 683 characters are decoded, and 684 are refused before decoding;
  - non-canonical (`Lh`), padded, and standard-alphabet values are refused;
- **unchanged:** plain identifiers' URLs;
- **the shell:** its links, and the older-link page, as above.

**What is measured so far:** Hono in-process, and Node's `URL` (Appendix B).

**Three alphabets, each for its own purpose:**
- **plain (URL), `[A-Za-z0-9_-]`:** what travels in a plain position. The encoded form uses the same
  characters, in its own positions;
- **creation, `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`:** the plain alphabet without a leading `-` or `_`,
  so that a new identifier is also safe as a shell argument;
- **19c's host commands, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`:** a shell-safe rule that also admits
  `.` and `:` for existing identifiers. It is unchanged (ADR 0097 §5).

**It is a representation, not an identifier.**
- It is never stored, never recorded, and never shown as the identifier.
- It is never offered as an alias.
- Records, events, and bodies carry the identifier itself.

**Compatibility, accepted on review:**
- **unchanged:** plain identifiers' URLs, links, bookmarks, and API calls;
- **changed:** a non-plain identifier moves to the encoded namespace. An API client sending one in a
  plain position gets a 400 that names the encoded form;
- **what works today, the cost accepted** (Appendix B, and #267's lab):
  - **as query values** (`?userId=` on the grant listing, measured, and on the role-assignment
    listing, from source): nearly every well-formed identifier works, sent percent-encoded. That
    includes `.` and `..`, `a/b`, a literal `a%2Fb`, `a b`, `a+b`, both forms of `café`, controls,
    bidirectional characters, and `a[U+FFFD]b`;
  - **in paths:** `a/b`, `a.b@c`, and `a:b`;
- **the shell** changes in the same slice. Its older links open nothing on their own;
- **the new routes share the existing handlers.** Only the reading of the reference differs. No new
  header is needed, so cross-origin deployments need no CORS change;
- **modules** don't call these routes.

**Host-command presentation, decided on review:**
- 19c's copyable-command rule is unchanged.
- The Dashboard offers no encoded command in #273.
- Operators get the encoded option on the host.

## 9. Module and published-contract compatibility

**Decided on review:**
- **First review:** the coordinated package release, with explicit compatibility notes; installed
  modules keep their bundled contracts until rebuilt.
- **Second review:**
  - the two-fixture-module verification is accepted;
  - Core's guarantees are to be kept apart from older modules';
  - installations holding affected identifiers need a safe upgrade procedure;
  - how unverified module builds are handled there needs evaluating;
  - no unnecessary change to module packaging or compatibility contracts without review.

**What changes in the published contracts (273b,** in the coordinated package train, ADRs 0053 and
0070):
- **`ekklesiaUserIdSchema` and `parseEkklesiaUserId`:**
  - **accept, unchanged, a value they used to trim:** `[U+00A0]a` now names `[U+00A0]a`, where it
    used to name `a`;
  - **refuse** a lone surrogate and U+0000, which they used to accept;
  - **accept** identifiers of 65–128 astral characters, which they used to refuse.
- `isEkklesiaUserId` is new: the predicate itself.
- The Account event payload schemas (`module-account.ts`) use the exact contract. Event version 1's
  stored payloads are unchanged.
- 273c publishes the encoded form's encoder and decoder, for modules that carry an identifier in their
  own URLs.
- The type and its brand are unchanged, and no module API changes shape. A module test that expects
  trimming sees the value unchanged instead.
- **Not to be confused with 273a,** which publishes nothing. There, Core's own boundaries refuse a
  value the still-trimming contract would change, until 273b.

**Affected identifiers.** These are the identifiers the old contract changes (trims) or refuses (over
128 UTF-16 units). They are the only ones that old and new builds handle differently.
- None is expected on any installation.
- From 273a, Doctor counts them (§7).

**Core's guarantees:**
- **From 273b:** every Account event's `accountId` is delivered exactly as stored. The module APIs
  match exactly, and refuse nothing valid: relationship grants, display names, and Account status.
- **From 273a:**
  - **the Account status lookup never answers `absent` for an existing Account.** Today it does, for
    an identifier it skips (§3). ADR 0085 treats `absent` as final, so a module, or the dispatcher's
    reconciler, would remove or unlink that Account's data.
    - **The fix:** the lookup matches every well-formed value exactly. Its query is already exact,
      keyed by the stored row; only the skip changes.
    - **Display names** skip the same way, but answer only "no name", which is harmless. They are
      matched exactly in the same change.
  - **An event naming an affected identifier isn't delivered.** It fails as `payload-invalid`, which
    defers only that Account's stream, for that module (`dispatcher.ts:40-75`, read in source):
    - the stream retries, then parks for an operator (`pnpm events:list`);
    - other Accounts' events keep flowing, with two limits from migration 0014's `defer`
      (measured on 273a's implementation):
      - a deferral counts as a handler failure, so **five in a row, with no delivery between them,
        pause the module's whole consumer** (`failing`);
      - **that pause doesn't end on its own.** It keeps the fifth event at the head of the window,
        so when the backoff ends the event fails again, and the consumer pauses again. Every other
        Account's events for that module wait behind it, **until an operator's
        `pnpm events:resume`**, which resets the count;
      - a module with 100 deferred streams pauses until fewer remain (`deferred-limit`);
    - **a parked stream for such an Account can't be retried or skipped until #267:**
      `pnpm events:retry` and `events:skip` record the stream's Account as their subject, which the
      audit writer refuses for a non-ASCII identifier (ADR 0099). The stream stays parked, and its
      obligation stays owed;
    - after 273b, the automatic retries deliver a stream that isn't parked yet, exactly. A parked one
      waits for #267.

**An older module build's guarantees are its bundled contract's, and no more:**
- A module package is self-contained (ADR 0049). So its own `ekklesiaUserIdSchema` stays the old one
  until the module is rebuilt. **Upgrading Core doesn't change it,** and the release notes say so.
- If it parses an Account identifier itself, it trims an affected one to another identifier, or
  refuses it. It could then file one Account's data under another's identifier.
- **On an installation with no affected identifier,** an older build behaves exactly like a rebuilt
  one.
- **Core can't see which contracts a module bundled.**
  - Its manifest's `compatibility.moduleSdk` is a declared range, not a record of the build: Signage
    declares `^0.2.8`.
  - Signage parses no Account identifier, and handles no Account event (its `main` at `224f89a`).

**Handling incompatible or unverified builds, decided on merge: the existing module lifecycle.**
- On an installation holding affected identifiers, a module that is incompatible with 273b, or not
  verified against it, is **turned off** before the upgrade to 273b. It is turned back on once its
  compatibility is established.
- **`compatibility.moduleSdk` gets no new enforcement semantics.** Core doesn't decide delivery or
  access by it, and nothing changes in module packaging.
- **Considered and not taken:**
  - **Core withholding affected identifiers from unverified builds.** It would have given that field
    new enforcement semantics.
  - **A build record in module packages,** naming the contracts a module bundled. It would change
    packaging and the compatibility contract.
- **The cost:** a module that waits is off for everyone, and the procedure rests on the operator. On
  an installation with no affected identifier, nothing changes, and no module needs turning off.

**The safe upgrade procedure, for installations holding affected identifiers.** The release notes
carry it:
1. **Find out, before upgrading to 273b.** From 273a, `pnpm doctor` reports how many Accounts its
   strict handling refuses: exactly the affected identifiers. With none, upgrade normally.
2. **Prepare the modules.** Obtain a build of every module that receives Account identifiers: Account
   events, module routes, realtime channels, or the Account APIs.
   - Each must be built against 273b's train, and declare it as `compatibility.moduleSdk`'s lowest
     version.
   - Verify each with the fixtures below where possible.
3. **Turn off, with the module lifecycle, every module that is incompatible or not verified,** before
   upgrading.
4. **Upgrade Core to 273b,** and install the rebuilt modules.
5. **Turn each module back on** once its compatibility is established.
6. **Afterwards:**
   - `pnpm events:list` shows what is deferred;
   - once each module is back on and rebuilt, the retries deliver it exactly;
   - Doctor's warning stays (§7): it counts the Accounts that modules built before 273b mishandle,
     and those identifiers remain. It is a reminder to keep every module not yet rebuilt or verified
     turned off, not a fault (corrected on 273b's review, decision 3).
7. **Review past effects.** Before 273a, a request naming an affected Account could have reached
   another Account (§3).
   - Core's records attribute it to the Account that was changed.
   - A module may have filed data under the trimmed identifier.
   - Core can't tell these apart automatically. So review the access of each confusable group in
     Settings → Accounts (Doctor counts them), and ask each module's owner about its data.

**What a module author does.** The release notes and the module-development guide say this:
1. **Rebuild** against the package train that carries 273b. Declare that train's lowest version in
   `compatibility.moduleSdk`.
2. **Never transform an Account identifier:**
   - no trimming, case change, or normalization;
   - validate with `isEkklesiaUserId`, and compare with `===`.
3. **Store it exactly:**
   - in a `text` column, with the database's deterministic default collation;
   - with no `citext`, no nondeterministic collation, and no `lower()` index on it.
4. **Event handlers:**
   - use `event.payload.accountId` as delivered;
   - don't re-parse it with a schema that could change it;
   - key the module's data by that exact value.
5. **The module's own URLs:** carry an Account identifier in a JSON body, as a plain identifier, or in
   the encoded form using the published helpers. Never use percent-encoding alone.
6. **Verify** with the fixture identifiers below.

**Verification (273b), on one disposable installation** (accepted on review):
- **Two fixture modules,** each bundling its own build of the contracts:
  - one built against the train before 273b, and one against the new train;
  - each subscribes to every Account event, and records each `accountId` it receives;
  - each calls relationship grants, display names, and Account status;
  - each parses identifiers in one of its own routes.
- **Identifiers:**
  - `a`, `[U+00A0]a`, and `[U+FEFF]a`;
  - `Ab` and `ab`;
  - the composed and decomposed forms of one name;
  - an identifier of 128 astral characters;
  - `.`.
- **Events, for each identifier:** created, identity changed, deactivated, reactivated, and deleted.
- **The assertions:**
  - **the new build** receives and records every `accountId` exactly, and Core's APIs answer for
    exactly the named Account;
  - **the old build** is turned off before the upgrade, as the procedure says. Turned on deliberately
    in the test, it receives every payload exactly, and its own parsing shows why it must stay off;
  - **the old build's own parsing,** exercised directly, is recorded as it is: it trims `[U+00A0]a`,
    and refuses the 128-astral identifier. The release notes then describe it accurately;
  - **Core** delivers the same exact payload to every module it delivers to;
  - **after the old module is rebuilt,** its deferred events are delivered exactly;
  - **on the 273a build,** with the same fixtures:
    - the events for `[U+00A0]a` and the 128-astral identifier are deferred, for both modules;
    - other Accounts' events are delivered;
    - Account status answers exactly, never `absent`, for existing Accounts.

## 10. Database and migration implications

- **273a–273d need no migration.** The exact contract accepts every stored identifier that satisfies
  it.
- **273e is one new, reviewed migration** (the next free number), decided on review. It does two
  things: the creation rule, and the capture checks reconciled.

**1. The creation rule.**
- **Creation only.**
  - A new `BEFORE INSERT` row trigger on the Account table, with its own function, refuses an
    identifier outside the creation rule.
  - Nothing fires on `UPDATE` or `DELETE`, so updates to existing non-conforming Accounts proceed.
  - Migration 0013's `BEFORE UPDATE` trigger already refuses an identifier change. So the rule can't be
    dodged by inserting one identifier and changing it to another.
- **Independent of locale.**
  - It uses an explicit character list, written out one character at a time: `A`–`Z`, `a`–`z`,
    `0`–`9`, `_`, and `-`.
  - It compares in the `"C"` collation, with no character class and no range.
- **Existing identifiers and references are untouched.** No row is checked, rewritten, or migrated.
- **Listed with Core's triggers.**
  - `CORE_TRIGGER_MANIFEST` (`core/src/database/privileges.ts`) gains the trigger, so Doctor's existing
    check covers it.
  - Its function has no `EXECUTE` grant.
- **Why:** it makes "new identifiers are URL-safe and shell-safe" a property of the installation, not
  of each creation path.
- **The cost:** a direct-SQL import of a non-conforming identifier is refused, as intended.

**2. The capture checks, reconciled** (decided on the second review).
- **The finding.**
  - The capture function of migration 0013 (`0013_event_log.sql:151-156`) checks an Account's
    identifier with the locale-dependent `[[:space:]]` class. **So does its twin for account status,
    in migration 0019** (`0019_account_status.sql:46-50`).
  - Together they check it on every change they capture:
    - creation;
    - a change of name, email, or email verification;
    - deletion;
    - deactivation and reactivation.
  - **The consequence:** an existing Account whose identifier fails the cluster's current class can't
    have its name or email changed, can't be deleted, and **can't be deactivated or reactivated.**
    That happens to an Account created:
    - before migration 0013;
    - or on a cluster with a different locale, then restored. §2's libc `en_US.utf8` admits U+00A0 at
      an end, but builtin `C.UTF-8` doesn't.
- **Evidence:** source, and the locale measurement.
  - **273e first reproduces it,** on a disposable installation: an update, a deletion, and a
    deactivation of such an Account, each refused.
  - **Then it shows the migration resolves it,** with each of those succeeding.
- **0019's function is new to this finding.** The review approved the correction for "the
  event-capture function". 273e applies the same correction to 0019's twin, because without it the
  Accounts it resolves still couldn't be deactivated. **Approved on merge.**
- **The change:**
  - the new migration replaces both functions (`ekklesia_core_event_capture_user` and
    `ekklesia_core_event_capture_account_status`) by `CREATE OR REPLACE FUNCTION`;
  - it changes only their identifier condition: from "1 to 128 characters, with no `[[:space:]]` at
    either end" to the contract, 1 to 128 code points;
  - in a UTF-8 database, `length()` counts code points, and text holds no lone surrogate and no
    U+0000. So the condition needs nothing more;
  - **the encoding is assumed, not checked today:**
    - the reference image initializes UTF8 (`deploy/compose.yaml` sets no other);
    - a SQL_ASCII database would count bytes, and hold any bytes. §2's `--locale=C` cluster defaulted
      to SQL_ASCII until UTF8 was given;
    - so 273e's migration refuses, with a clear message, to replace the condition in a database whose
      encoding isn't UTF8;
    - Doctor reports such a database as a fault, from 273a;
    - **Core never converts a database's encoding automatically** (decided on merge);
    - none is expected.
- **Everything else is preserved:**
  - **the rest of each function, byte for byte.** A test compares each body with the one its
    migration created, apart from that condition;
  - **their fences and definer state:** `SECURITY DEFINER`, their fixed search path, their owner, and
    no `EXECUTE` for any role. `CREATE OR REPLACE` keeps owner and grants, and Doctor's privilege
    checks (`database.privileges`, `database.owner-rights`) still apply;
  - **their pinned digests:**
    - the migration updates the digests recorded in `ekklesia_core_security_audit_function`. It lifts
      that table's refusal for those statements only, as migration 0015 does for the function it
      replaces;
    - the release constants (`EXPECTED_EVENT_LOG_FUNCTIONS`, `core/src/audit/integrity.ts`) move with
      them;
    - so `pnpm audit:verify` and Doctor's integrity checks keep holding;
  - **identifier immutability:** each function's own refusal of an identifier change, and migration
    0013's `BEFORE UPDATE` trigger, are unchanged;
  - **history:**
    - no event, stream, delivery state, or audit record is touched or rewritten;
    - events appended before the migration keep their payloads, and the event schemas' version stays
      1;
  - **migrations 0013 and 0019 themselves are never edited.**
- **What it resolves:** a **valid legacy identifier** that the cluster's class refused can again
  change its name or email, be deleted, and be deactivated or reactivated. A valid legacy identifier
  is one that satisfies the contract.
- **What it doesn't resolve:** a **genuinely invalid pre-0013 identifier**, empty or over 128 code
  points, still fails the contract. So the capture still refuses its changes.
  - **It stays an installation fault** (Doctor `failure`, §7).
  - Its recovery needs its own explicitly reviewed procedure. Nothing here designs that recovery, or
    repairs such a row.

**As implemented in 273e: migration `core:0024_account_identifier_alignment`.**
- **The encoding first:** its first statement refuses a database whose encoding isn't UTF8, before
  either change. The migration command runs every pending migration in one transaction, so nothing is
  applied; it reports the failed migration by name, sanitized, and Doctor's `postgresql.encoding` says
  why.
- **The creation rule:** `ekklesia_core_account_identifier_creation_rule()`, a plain (not definer)
  trigger function with the fixed search path `pg_catalog, pg_temp`, fired by
  `ekklesia_core_user_identifier_creation_rule`, `BEFORE INSERT … FOR EACH ROW`, `ENABLE ALWAYS`. It
  is listed in `CORE_TRIGGER_MANIFEST` and `CORE_FUNCTION_MANIFEST` (no `EXECUTE` for any role), and
  with the event log's identifier refusal in the integrity check's release constants, so a missing,
  disabled, or changed one stops sealing and fails Doctor's `events.log`.
- **The two replacements:** each restates its released header and body, byte for byte, but for the
  identifier condition (`core/tests/account-identifier-alignment.test.ts` compares the text, and the
  integration suite `prosrc`). Migration 0013's comment above the condition, part of the function's
  text, still says "no surrounding whitespace": kept, because nothing else may change.
- **The digests:** one inserted, two updated, in `ekklesia_core_security_audit_function`, with that
  table's refusal lifted for those statements only; `EXPECTED_EVENT_LOG_FUNCTIONS` moves with them.
  Doctor keeps the released digests frozen (`LOCALE_DEPENDENT_CAPTURE_FUNCTIONS`), so it still counts
  the restriction on an installation that hasn't applied 0024.

**Upgrades, history, and restore, for the whole migration:**
- **No released migration is edited.**
- **Upgrades:** the migration plans and applies after every existing one, on a fresh database and on
  an upgraded one. The historical-compatibility runner and the reference deployment's upgrade path
  keep passing.
- **Restore:** the documented procedure restores schema and data, and creates triggers after loading
  (`docs/architecture/database-trust-boundaries.md` §10.3). So a restore of an installation that holds
  legacy identifiers loads them. A data-only restore into an existing schema would fire the triggers,
  and is not a supported procedure.

**Tests for 273e** (decided on review):
- **Legacy Accounts before and after.** Each legacy Account is created **before** the migration is
  applied, on a database migrated to the release before 273e:
  - valid legacy identifiers outside the creation rule: `-legacy`, `a.b@c`, `[U+00A0]a`, `.`;
  - an identifier the cluster's class refuses, made by restoring onto a cluster with another locale;
  - genuinely invalid ones: empty, and 129 code points, inserted with Core's triggers absent, as
    before migration 0013.
- **Before the migration:** the reproduction above.
- **After it:**
  - every valid legacy Account stays addressable, and can be updated, deactivated, reactivated, and
    deleted;
  - every genuinely invalid one is still refused, and reported as a fault.
- **New inserts:** a non-conforming identifier is refused, and a conforming one succeeds.
- **On each locale configuration** measured in §2, every one with UTF8 encoding: libc `C`, libc
  `en_US.utf8`, and builtin `C.UTF-8`.
- **The supported full backup and restore**, with legacy Accounts present, through
  `docs/architecture/database-trust-boundaries.md` §10.3, onto each configuration. Then `pnpm
  audit:verify` passes, and the tests above hold.
- **Privileges and integrity:**
  - Doctor's privilege and integrity checks pass;
  - the function bodies differ from their released ones only in the identifier condition;
  - no event or audit record changes, by counts and digests before and after.

## 11. Changes to accepted ADRs

ADR 0100 records these. Each amended ADR keeps its text, and gets a dated cross-reference line:
- **ADR 0074:** `EkklesiaUserId` stays the Account identifier, now defined as exact and
  non-transforming (§6).
- **ADRs 0019, 0091, and 0092:** their routes keep plain identifiers as today. Each gains its encoded
  sibling (§8):
  - 0019's grant listing gains `encodedUserId`;
  - 0091's role-assignment listing gains `encodedUserId`;
  - 0092's inspection routes gain `/api/v1/encoded-accounts/<encoded>/access[/explain]`.
- **ADR 0099:**
  - its Account identifier rule (its decision 3: the contract accepts the value unchanged, with no
    lone surrogate and no U+0000) becomes the contract (§6), counting 128 code points within the
    audit tables' 200;
  - its fields, its other domains, and its presentation are unchanged;
  - **until #267 implements the rule, the audit writer's existing restrictions stay exactly as they
    are,** and no test weakens them.
- **ADR 0013:** its bootstrap command, `--user-id <id> --confirm-user-id <same-id>`, also takes an
  explicit encoded pair, and its literal pair refuses U+FFFD (§8). ADR 0077 supersedes that command
  at its cutover.
- **ADR 0088:** the host status commands validate with the predicate, and take an explicit literal or
  encoded option (§8).
- **ADR 0097:**
  - its routes and Settings paths carry a plain identifier as today, and every other identifier in
    the encoded namespace (§8);
  - its §5 copyable-command rule is unchanged;
  - the Dashboard offers no encoded command in #273.
- **Unchanged:**
  - **ADRs 0075 and 0085** carry `EkklesiaUserId`. So, through ADR 0074's change, their events carry
    the exact identifier, with no amendment;
  - **ADR 0049's self-contained packages** are why modules need rebuilding (§9).

## 12. Implementation subdivisions and verification plan

**Approved on review:** all five subdivisions, each its own independently reviewed pull request, in
this order:

273a → 273b → 273c → 273d → 273e → #274 → #267 → task 19d (the Stage 2 plan's task 19 block).

| | Scope | Needs |
| --- | --- | --- |
| **273a, strict identifier handling** (the security release; temporary) | At every boundary in §3, use the exact value or refuse, with no contract change. **A session's principal is its own identifier, or anonymous.** Bootstrap and the initial owner are exact. Stored rows are exact or an error, with `toGrantRecord` changed together with the grant routes. Events naming an affected identifier are deferred (§9). A lone surrogate or U+0000 is refused before any query. **The Account status lookup never answers `absent` for an existing Account** (§9). **Every direct platform-owner check requires an active Account,** through the owner port (§3). Two read-only Doctor checks: a count of the Accounts the strict handling refuses, and the database's UTF-8 encoding (§7). | — |
| **273b, the exact contract** (final) | §6's contract, and its predicate everywhere. The event schemas. The coordinated package release with compatibility notes, the upgrade procedure, and the module guide's steps. The upgrade procedure, with incompatible or unverified modules turned off through the existing lifecycle (§9). The two-fixture-module verification. Accounts like `[U+00A0]a` are usable again, as themselves. | 273a |
| **273c, the URL form** | §8: plain positions read as raw text; the encoded namespace in the API, its query parameter (both listings refusing both or neither), and the shell; strict, bounded decoding; the shell's links, query strings, and older-link page; return targets; the host commands' explicit options; the published encoder and decoder. It merges only after the real-stack proof. | 273b |
| **273d, diagnosis** | The rest of §7's Doctor check, beyond 273a's two: counts only, informational findings separate from faults, and never changing an Account. | 273b |
| **273e, the database** | §10's one migration: the creation rule, and the capture checks of migrations 0013 and 0019 reconciled with the contract. It reproduces the limitation first. | 273b |

**Verification**, on disposable installations with synthetic identifiers:
1. **Pairs differing only by:**
   - leading or trailing whitespace (U+0020 where the locale allows it, U+00A0, U+FEFF, U+3000);
   - case (`Ab` against `ab`);
   - composed against decomposed;
   - URL-sensitive characters (`a/b` against literal `a%2Fb`, `a b` against `a+b`);
   - literal against encoded-looking (`a%41` against `aA`; the literal `:Lg` against `.`; the plain
     `Lg` against `.`, whose encoded form is `Lg`);
   - invisible characters (U+200B, U+2060).

   For each, check:
   - details, inspection, and listings;
   - grant and role creation, revocation, and expiry;
   - a session's own reads and writes;
   - the platform-owner action;
   - the event delivered.

   **Only the named Account is affected,** checked in the database rows and in the audit
   attribution.
2. **Boundary cases:**
   - `.` and `..`;
   - `/`, `%`, `?`, `#`;
   - 128 code points ASCII, and 128 astral (allowed); 129 code points (refused);
   - U+0000 and lone surrogates (refused before any query, 400; no row touched);
   - control and bidirectional characters (allowed; shown visibly);
   - invalid UTF-8 bytes and CESU-8 surrogates in paths and queries (400);
   - encoded values of 683 characters (decoded) and 684 (refused before decoding);
   - non-canonical, padded, and standard-alphabet encoded values (400).
3. **Through every route:**
   - browser navigation;
   - the reference reverse proxy;
   - direct authenticated HTTP to the API's Node server, not only in-process;
   - CLI operations, with each option;
   - module APIs (relationship grants, display names, Account status);
   - stored-row decoding;
   - effective authorization (sessions);
   - database mutations, with their audit attribution.
4. **Refusals:** every refused operation leaves every Account's rows and records unchanged. Assert
   it with row counts before and after, in one transaction where possible.
5. **Sessions and authority:**
   - a session of `[U+00A0]a` carries exactly `[U+00A0]a`, and never `a`'s authority, including after
     either is deactivated;
   - a deactivated platform owner passes no direct owner check.
6. **URL form:**
   - round trips over generated plain identifiers and random well-formed identifiers, a leading
     U+FEFF included;
   - one URL each: a plain identifier is refused in the encoded namespace;
   - a stable meaning: the same reference resolves the same way whichever other Accounts exist,
     asserted with and without the Accounts each encoded value could be confused with;
   - older links: `%3ALg`, `:Lg`, and `a%2Fb` in a plain position are refused, never resolved. The
     shell opens nothing until the person chooses;
   - the real-stack proof (§8).
7. **Host commands:**
   - giving both options, or neither, is refused with no effect;
   - the literal option keeps `:` as is, and refuses U+FFFD;
   - the encoded option decodes strictly;
   - bootstrap's two pairs are never mixed;
   - 19c's copyable-command rule is unchanged, and keeps refusing every non-conforming identifier.
8. **#267 dependency.** Audited operations on non-ASCII identifiers stay refused by the audit writer
   until #267.
   - 273a–273c demonstrate exact targeting through unaudited reads, the database rows, and the
     runtime-role transaction technique from #267's lab.
   - The audit is never weakened to make a test pass.
9. **273e:** §10's tests:
   - the reproduction first;
   - legacy Accounts before and after;
   - valid against genuinely invalid identifiers;
   - the three locale configurations;
   - the supported full backup and restore;
   - privileges, integrity, and history unchanged.
10. **Modules:** §9's two fixture modules, and the upgrade procedure, rehearsed on an installation
    holding affected identifiers.
11. **Doctor**, on a seeded installation:
    - each finding (§7);
    - the output holds no identifier, asserted;
    - it changes nothing, by row counts before and after.

## Not looked at

- **Real installations' identifiers.**
- **Third-party modules' own handling.**
- **Reverse proxies other than Caddy.**
- **Every route that takes no Account identifier.**
- **The encoded namespace through the Node server adapter, Caddy, and the browser.** Only Hono
  in-process and Node's `URL` are measured. This is 273c's merge gate.
- **The capture-check limitation, end to end** (§10). 273e reproduces it first.
- **The recovery of a genuinely invalid pre-0013 identifier.** It needs its own reviewed procedure.

## Appendix A: the lab

`~/core-273-lab` on the workspace host holds the scripts (`driver/`), the raw output (`evidence/`),
and a provenance file. The stack is shut down, and its credentials are deleted.

**The function-level probes** (`driver/probe-functions.mjs` and `driver/probe-argv.mjs`, output
`evidence/functions.jsonl`) ran on 2026-11-27, with Node 24.15.0 and Hono 4.12.31 from the worktree.
They need no stack.

## Appendix B: lab results, verbatim

Each line is one result as the lab's scripts printed it, re-serialized with every non-ASCII
character escaped. Every Account is synthetic. Long lines are not wrapped.

**Bootstrap on a fresh database (`bootstrap.jsonl`)**

```json
{"inserted":[{"email":"plain-a@core273.test","idHex":"0061"},{"email":"nbsp-a@core273.test","idHex":"00a0 0061"}]}
{"bootstrapNamed":"00a0 0061","exit":0,"outputHex":"Platform-owner bootstrap complete for user \"a\".","activeOwnersHex":["0061"]}
```

**The session of `[U+00A0]a` (`session.jsonl`). The `platformOwner` field is a heuristic that didn't match the response's shape; ignore it**

```json
{"step":"sign in as nbsp-a@","status":"200","newestSessionUserHex":"00a0 0061","authSigninActorHex":"00a0 0061"}
{"step":"GET /api/v1/account (own profile)","status":200,"name":"Plain A","email":"plain-a@core273.test","idHex":null}
{"step":"PATCH own preferences {appearance: dark}","status":200,"rowsBefore":[],"rowsAfter":[["0061","dark"]]}
{"step":"GET /api/v1/account/access (own access)","status":200,"bodyKeys":["access"],"platformOwner":false}
{"step":"POST /api/v1/accounts/directory (platform owner only)","status":200,"code":null,"returned":3,"recordActorHex":"0061","recordOutcome":"succeeded"}
{"step":"host: deactivate \"a\"","exit":0,"out":"Deactivated the account; 0 sessions ended. It cannot sign in until it is reactivated.","deactivatedHex":["0061"]}
{"step":"the NBSP session after \"a\" is deactivated","profileStatus":403,"profileName":null,"directoryStatus":200,"directoryCode":null,"returned":3}
```

**Exact-target probes (`exact.jsonl`)**

```json
{"requestedHex":"0041 0062","grantsList":{"status":200,"code":null,"permissions":["core.devices.manage"],"labelledHex":["0041 0062"],"expectedPermission":"core.devices.manage"},"details":"200","detailsIdHex":"0041 0062","roleAssignmentsList":200}
{"requestedHex":"0061 0062","grantsList":{"status":200,"code":null,"permissions":["core.modules.ui.read"],"labelledHex":["0061 0062"],"expectedPermission":"core.modules.ui.read"},"details":"200","detailsIdHex":"0061 0062","roleAssignmentsList":200}
{"requestedHex":"0063 0061 0066 00e9","grantsList":{"status":200,"code":null,"permissions":["core.dashboard.navigation.manage"],"labelledHex":["0063 0061 0066 00e9"],"expectedPermission":"core.dashboard.navigation.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0063 0061 0066 0065 0301","grantsList":{"status":200,"code":null,"permissions":["core.modules.lifecycle.manage"],"labelledHex":["0063 0061 0066 0065 0301"],"expectedPermission":"core.modules.lifecycle.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0061 0020 0062","grantsList":{"status":200,"code":null,"permissions":["core.modules.configuration.manage"],"labelledHex":["0061 0020 0062"],"expectedPermission":"core.modules.configuration.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0061 002b 0062","grantsList":{"status":200,"code":null,"permissions":["core.authorization.access.inspect"],"labelledHex":["0061 002b 0062"],"expectedPermission":"core.authorization.access.inspect"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0061 002f 0062","grantsList":{"status":200,"code":null,"permissions":["core.accounts.display-names.read"],"labelledHex":["0061 002f 0062"],"expectedPermission":"core.accounts.display-names.read"},"details":"200","detailsIdHex":"0061 002f 0062","roleAssignmentsList":200}
{"requestedHex":"0061 0025 0032 0046 0062","grantsList":{"status":200,"code":null,"permissions":["core.authorization.roles.manage"],"labelledHex":["0061 0025 0032 0046 0062"],"expectedPermission":"core.authorization.roles.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0061","grantsList":{"status":200,"code":null,"permissions":["core.authorization.roles.assign"],"labelledHex":["0061"],"expectedPermission":"core.authorization.roles.assign"},"details":"200","detailsIdHex":"0061","roleAssignmentsList":200}
{"requestedHex":"00a0 0061","grantsList":{"status":200,"code":null,"permissions":["core.authorization.roles.assign"],"labelledHex":["0061"],"expectedPermission":"core.authorization.grants.manage"},"details":"200","detailsIdHex":"0061","roleAssignmentsList":200}
{"requestedHex":"0061 fffd 0062","grantsList":{"status":200,"code":null,"permissions":["core.devices.manage"],"labelledHex":["0061 fffd 0062"],"expectedPermission":"core.devices.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"002e","grantsList":{"status":200,"code":null,"permissions":["core.modules.ui.read"],"labelledHex":["002e"],"expectedPermission":"core.modules.ui.read"},"details":"404 NOT_FOUND","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"002e 002e","grantsList":{"status":200,"code":null,"permissions":["core.dashboard.navigation.manage"],"labelledHex":["002e 002e"],"expectedPermission":"core.dashboard.navigation.manage"},"details":"404 NOT_FOUND","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0061 0001 0062","grantsList":{"status":200,"code":null,"permissions":["core.modules.lifecycle.manage"],"labelledHex":["0061 0001 0062"],"expectedPermission":"core.modules.lifecycle.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"requestedHex":"0061 202e 0062","grantsList":{"status":200,"code":null,"permissions":["core.modules.configuration.manage"],"labelledHex":["0061 202e 0062"],"expectedPermission":"core.modules.configuration.manage"},"details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","detailsIdHex":null,"roleAssignmentsList":200}
{"special":"raw plus in the query","query":"userId=a+b","status":200,"code":null,"permissions":["core.modules.configuration.manage"],"labelledHex":["0061 0020 0062"]}
{"special":"double-encoded percent: literal a%2Fb","query":"userId=a%252Fb","status":200,"code":null,"permissions":["core.authorization.roles.manage"],"labelledHex":["0061 0025 0032 0046 0062"]}
{"special":"once-encoded slash: a/b","query":"userId=a%2Fb","status":200,"code":null,"permissions":["core.accounts.display-names.read"],"labelledHex":["0061 002f 0062"]}
{"special":"U+FFFD encoded properly","query":"userId=a%EF%BF%BDb","status":200,"code":null,"permissions":["core.devices.manage"],"labelledHex":["0061 fffd 0062"]}
{"special":"a lone surrogate as CESU-8 bytes","query":"userId=a%ED%A0%80b","status":200,"code":null,"permissions":[],"labelledHex":[]}
{"special":"an invalid UTF-8 byte","query":"userId=a%FFb","status":200,"code":null,"permissions":["core.devices.manage"],"labelledHex":["0061 fffd 0062"]}
{"special":"U+0000","query":"userId=a%00b","status":503,"code":"AUTHORIZATION_GRANT_LIST_FAILED","permissions":[],"labelledHex":[]}
{"special":"path: invalid UTF-8 byte","path":"a%FFb","details":"404 ACCOUNT_NOT_FOUND","note":"503 NOT_RECORDED means the lookup found an Account (its record is refused, #267); 404 means none; 400 means refused before lookup"}
{"special":"path: lone surrogate as CESU-8","path":"a%ED%A0%80b","details":"404 ACCOUNT_NOT_FOUND","note":"503 NOT_RECORDED means the lookup found an Account (its record is refused, #267); 404 means none; 400 means refused before lookup"}
{"special":"path: U+FFFD encoded properly","path":"a%EF%BF%BDb","details":"503 ACCOUNT_DIRECTORY_NOT_RECORDED","note":"503 NOT_RECORDED means the lookup found an Account (its record is refused, #267); 404 means none; 400 means refused before lookup"}
{"special":"path: U+0000","path":"a%00b","details":"503 ACCOUNT_DIRECTORY_FAILED","note":"503 NOT_RECORDED means the lookup found an Account (its record is refused, #267); 404 means none; 400 means refused before lookup"}
{"special":"display-names body: lone surrogate","bodyIdUnits":["61","d800","62"],"status":200,"code":null,"result":{"a\ud800b":null}}
{"special":"display-names body: U+0000","bodyIdUnits":["61","0","62"],"status":503,"code":"ACCOUNT_READ_FAILED","result":{"code":"ACCOUNT_READ_FAILED"}}
{"special":"assign a role to \"ab\" (case pair with \"Ab\")","status":201,"assignedToHex":["0061 0062"]}
```

**Dot segments (`dots.jsonl`)**

```json
{"segment":".","directApi":"404 NOT_FOUND","viaCaddy":"404 NOT_FOUND"}
{"segment":"..","directApi":"404 NOT_FOUND","viaCaddy":"404 NOT_FOUND"}
{"segment":"%2E","directApi":"404 NOT_FOUND","viaCaddy":"404 NOT_FOUND"}
{"segment":"%2E%2E","directApi":"404 NOT_FOUND","viaCaddy":"404 NOT_FOUND"}
{"segment":"%2e%2E","directApi":"404 NOT_FOUND","viaCaddy":"404 NOT_FOUND"}
{"segment":".%2E","directApi":"404 NOT_FOUND","viaCaddy":"404 NOT_FOUND"}
{"segment":"a%2Fb","directApi":"200 account \"a/b\"","viaCaddy":"200 account \"a/b\""}
{"segment":"a","directApi":"200 account \"a\"","viaCaddy":"200 account \"a\""}
{"whatwgUrl":"https://x.test/api/v1/accounts/.","parsedPathname":"/api/v1/accounts/"}
{"whatwgUrl":"https://x.test/api/v1/accounts/..","parsedPathname":"/api/v1/"}
{"whatwgUrl":"https://x.test/api/v1/accounts/%2E","parsedPathname":"/api/v1/accounts/"}
{"whatwgUrl":"https://x.test/api/v1/accounts/%2E%2E","parsedPathname":"/api/v1/"}
{"whatwgUrl":"https://x.test/api/v1/accounts/a%2Fb","parsedPathname":"/api/v1/accounts/a%2Fb"}
```

**Mechanisms at function level (`mechanisms.jsonl`)**

```json
{"check":"pg driver, parameter with a lone surrogate","sentUnits":["61","d800","62"],"echoedByPostgresHex":"0061 fffd 0062","matchedAccountsHex":["0061 fffd 0062"]}
{"check":"event schema core.account.created","storedAccountIdHex":"00a0 0061","deliveredAccountIdHex":"0061"}
{"check":"event schema core.account.deactivated","storedAccountIdHex":"00a0 0061","deliveredAccountIdHex":"0061"}
{"check":"event schema core.account.deleted","storedAccountIdHex":"00a0 0061","deliveredAccountIdHex":"0061"}
```

**The shell in a real browser (`browser.jsonl`)**

```json
{"signIn":200}
{"label":"a/b","idHex":"0061 002f 0062","shellHref":"/settings/accounts/a%2Fb","landedPath":"/settings/accounts/a%2Fb","heading":"Pair 7","failure":null,"notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0061 002f 0062"]}
{"label":"literal a%2Fb","idHex":"0061 0025 0032 0046 0062","shellHref":"/settings/accounts/a%252Fb","landedPath":"/settings/accounts/a%252Fb","heading":null,"failure":"account-details-failure","notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0061 0025 0032 0046 0062"]}
{"label":"Ab","idHex":"0041 0062","shellHref":"/settings/accounts/Ab","landedPath":"/settings/accounts/Ab","heading":"Pair 1","failure":null,"notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0041 0062"]}
{"label":"ab","idHex":"0061 0062","shellHref":"/settings/accounts/ab","landedPath":"/settings/accounts/ab","heading":"Pair 2","failure":null,"notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0061 0062"]}
{"label":"decomposed","idHex":"0063 0061 0066 0065 0301","shellHref":"/settings/accounts/cafe%CC%81","landedPath":"/settings/accounts/cafe%CC%81","heading":null,"failure":"account-details-failure","notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0063 0061 0066 0065 0301"]}
{"label":"NBSP then a","idHex":"00a0 0061","shellHref":"/settings/accounts/%C2%A0a","landedPath":"/settings/accounts/%C2%A0a","heading":null,"failure":null,"notFoundPage":true,"title":"Page not found","apiAccountRequestsHex":[]}
{"label":"control U+0001","idHex":"0061 0001 0062","shellHref":"/settings/accounts/a%01b","landedPath":"/settings/accounts/a%01b","heading":null,"failure":null,"notFoundPage":true,"title":"Page not found","apiAccountRequestsHex":[]}
{"label":"bidi U+202E","idHex":"0061 202e 0062","shellHref":"/settings/accounts/a%E2%80%AEb","landedPath":"/settings/accounts/a%E2%80%AEb","heading":null,"failure":"account-details-failure","notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0061 202e 0062"]}
{"label":".","idHex":"002e","shellHref":"/settings/accounts/.","landedPath":"/settings/accounts","heading":null,"failure":null,"notFoundPage":false,"title":"Accounts settings","apiAccountRequestsHex":[]}
{"label":"..","idHex":"002e 002e","shellHref":"/settings/accounts/..","landedPath":"/settings","heading":null,"failure":null,"notFoundPage":false,"title":"Settings","apiAccountRequestsHex":[]}
{"label":"U+FFFD","idHex":"0061 fffd 0062","shellHref":"/settings/accounts/a%EF%BF%BDb","landedPath":"/settings/accounts/a%EF%BF%BDb","heading":null,"failure":"account-details-failure","notFoundPage":false,"title":"Account details","apiAccountRequestsHex":["0061 fffd 0062"]}
```

**Function-level probes (`functions.jsonl`): Hono's decoding, UTF-8, base64url, and `process.argv`**

These ran before the second review, so the encoded values carry the first revision's `:` marker. The encoded namespace (§8) drops the marker, and the base64url values themselves are the same.

```json
{"target":"/a/:Lg","param":":Lg","paramHex":"003a 004c 0067","path":"/a/:Lg","rawPath":"/a/:Lg","query":null,"rawSearch":""}
{"target":"/a/%3ALg","param":":Lg","paramHex":"003a 004c 0067","path":"/a/%3ALg","rawPath":"/a/%3ALg","query":null,"rawSearch":""}
{"target":"/a/%3aLg","param":":Lg","paramHex":"003a 004c 0067","path":"/a/%3aLg","rawPath":"/a/%3aLg","query":null,"rawSearch":""}
{"target":"/a/x?u=:Lg","param":"x","paramHex":"0078","path":"/a/x","rawPath":"/a/x","query":":Lg","rawSearch":"?u=:Lg"}
{"target":"/a/x?u=%3ALg","param":"x","paramHex":"0078","path":"/a/x","rawPath":"/a/x","query":":Lg","rawSearch":"?u=%3ALg"}
{"target":"/a/x?u=%3aLg","param":"x","paramHex":"0078","path":"/a/x","rawPath":"/a/x","query":":Lg","rawSearch":"?u=%3aLg"}
{"target":"/a/x?u=a+b","param":"x","paramHex":"0078","path":"/a/x","rawPath":"/a/x","query":"a b","rawSearch":"?u=a+b"}
{"target":"/a/%EF%BB%BFa","param":"\ufeffa","paramHex":"feff 0061","path":"/a/\ufeffa","rawPath":"/a/%EF%BB%BFa","query":null,"rawSearch":""}
{"input":"feff 0061","bytes":"ef bb bf 61","defaultDecoder":"0061","ignoreBOMTrue":"feff 0061","bufferToString":"feff 0061"}
{"label":"CESU-8 surrogate","fatalDecoder":"refused: TypeError","bufferToString":"0061 fffd fffd fffd 0062"}
{"label":"overlong slash","fatalDecoder":"refused: TypeError","bufferToString":"fffd fffd"}
{"label":"truncated","fatalDecoder":"refused: TypeError","bufferToString":"fffd"}
{"loneSurrogateTextEncoder":"61 ef bf bd 62","isWellFormed":false}
{"literalColonLg":":Okxn","dot":":Lg","feffA":":77u_YQ","nbspA":":wqBh","nonCanonical":{"Lh":"2e","Lg":"2e"},"max":":683"}
{"encodeURIComponentColon":"%3ALg","urlSearchParams":"userId=%3ALg"}
{"argHex":"0061 fffd 0062","wellFormed":true}
{"argHex":"0061 fffd fffd fffd 0062","wellFormed":true}
{"argHex":"feff 0061","wellFormed":true}
{"argHex":"003a 004c 0067","wellFormed":true}
```

**Stored grant rows, and Node's URL with the proposed form (`stored.jsonl`, a rebuilt lab)**

The proposed form here is the first revision's `:` marker, since replaced by the encoded namespace (§8).

```json
{"bootstrapExit":0,"revokeOfNbspGrant":{"status":503,"code":"AUTHORIZATION_GRANT_REVOKE_FAILED","responseUserHex":null},"rowsBefore":[{"grant":"a's grant","userHex":"0061","revoked":false},{"grant":"NBSP's grant","userHex":"00a0 0061","revoked":false}],"rowsAfter":[{"grant":"a's grant","userHex":"0061","revoked":false},{"grant":"NBSP's grant","userHex":"00a0 0061","revoked":false}],"auditRecord":null}
{"proposedForm":"/settings/accounts/:Lg","nodeUrlPathname":"/settings/accounts/:Lg"}
{"proposedForm":"/settings/accounts/%3ALg","nodeUrlPathname":"/settings/accounts/%3ALg"}
{"proposedForm":"/api/v1/accounts/:Li4","nodeUrlPathname":"/api/v1/accounts/:Li4"}
{"proposedForm":"/api/v1/accounts/:wqBh","nodeUrlPathname":"/api/v1/accounts/:wqBh"}
```

**PostgreSQL whitespace class by cluster (`locale.txt`)**

```text
initdb --locale=C --encoding=UTF8 -> c|C|UTF8|9 a b c d 20
initdb --locale-provider=builtin --builtin-locale=C.UTF-8 -> b|en_US.utf8|C.UTF-8|9 a b c d 20 85 a0 1680 2000 2001 2002 2003 2004 2005 2006 2007 2008 2009 200a 2028 2029 202f 205f 3000
reference image (libc en_US.utf8; measured in #267's lab) -> 9 a b c d 20 85 2000 2001 2002 2003 2004 2005 2006 2008 2009 200a 2028 2029 205f 3000
```
