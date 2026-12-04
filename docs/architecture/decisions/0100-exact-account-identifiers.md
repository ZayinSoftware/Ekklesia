# 0100: Account identifiers are exact: one non-transforming contract, a canonical URL form, and a stricter rule for new identifiers

- Status: **Accepted** (#273).
  - **Approved** on independent review at `59d1b40`, and merged as `3cb1294` (PR #276, 2026-11-27).
  - Earlier reviews: approved in principle at `cd5f2c4`; clarified at `2aa3b1f`.
  - **The maintainer's final decisions on merge** are recorded here: decisions 5, 8, and 9, and the
    alternatives.
  - **Implementation:** 273a merged as `32585cc` (PR #278, 2026-11-27); 273b merged as `65971e0` (PR #281, 2026-11-27); 273c merged as `9d155ea` (PR #282, 2026-11-28); 273d merged as `586380d` (PR #283, 2026-11-28); 273e merged as `88ec4ae` (PR #286, 2026-11-28). **Implemented:** #273 is complete.
- Cross-reference (2026-11-28): [0099](0099-account-identifiers-in-the-security-audit.md)'s rule is
  implemented (#267, PR #290, merged as `c3ded5d`). The audit restrictions this ADR keeps "until
  #267" (its amendment of 0099, and a parked stream's retry and skip) no longer apply. This ADR's
  text is unchanged.
- Date: 2026-11-27
- Amends (the additional amendments approved on merge):
  - [0013](0013-core-authorization-and-owner-bootstrap.md): the bootstrap command's input, by an
    explicit encoded pair beside the literal one;
  - [0019](0019-durable-authorization-history-and-grant-management.md),
    [0091](0091-authorization-administration-and-delegation-rules.md) and
    [0092](0092-effective-access-and-inspection.md): their grant listing, role-assignment listing, and
    inspection routes gain encoded siblings, plain identifiers unchanged;
  - [0074](0074-account-and-person-boundary.md): the meaning of `EkklesiaUserId`'s validation;
  - [0099](0099-account-identifiers-in-the-security-audit.md): its Account-domain rule and length
    unit. Its existing restrictions stay in force until #267;
  - [0088](0088-account-status-and-account-information.md): the host status commands' input, by
    explicit literal and encoded options;
  - [0097](0097-settings-accounts-and-access.md): how its routes and Settings paths carry an
    identifier. §5's command-safety rule is unchanged, and the Dashboard offers no encoded command.
- Related:
  - [0080](0080-security-audit.md) and [0099](0099-account-identifiers-in-the-security-audit.md):
    attribution;
  - [0075](0075-account-contracts-for-modules.md), [0085](0085-account-event-trust-boundaries.md) and
    [0088](0088-account-status-and-account-information.md):
    - Account events, whose payloads carry the exact identifier through 0074's change;
    - the capture functions, whose identifier check 273e reconciles;
  - [0049](0049-module-package-v1.md), [0053](0053-standalone-module-development-packages.md) and
    [0070](0070-one-workflow-releases.md): module packages, the published contracts, and their
    release.
- Design: [0100-exact-account-identifiers-design.md](0100-exact-account-identifiers-design.md), not an
  ADR. Its "Review decisions" section maps each decision below to the maintainer's reviews.

## Context

The maintainer set the rule on #275: *Account identifiers are opaque and immutable, and must never be
silently transformed.* An identifier addresses exactly the Account supplied, or is rejected, at every
identity and authorization boundary, wherever it comes from.

Core doesn't keep that rule. `ekklesiaUserIdSchema` **trims** its input, a Zod transform, and Core's
boundaries use the trimmed value. Transport layers substitute or drop characters:
- query decoding turns an invalid UTF-8 byte into U+FFFD;
- the PostgreSQL driver sends a lone surrogate as U+FFFD;
- the URL standard removes `.` and `..` path segments, encoded or not;
- Node gives a host command an invalid byte in an argument as U+FFFD;
- the default UTF-8 decoder drops a leading U+FEFF;
- the API's router gives `:Lg` and `%3ALg` the same path parameter and query value.

Reproduced on a disposable installation (the design document, §3–§4):
- **A session of Account `[U+00A0]a` authenticates as Account `a`.**
  - It reads `a`'s profile and writes `a`'s preferences.
  - It uses `a`'s platform-owner authority, with audit records naming `a`.
  - It **keeps that authority after `a` is deactivated**, because the Account directory's gate checks
    the owner record and not the Account's status.
- **The bootstrap command, naming `[U+00A0]a`, makes `a` the platform owner.**
- **Role assignments, grants, details, and listings** for `[U+00A0]a` act on `a`.
- **A query value with an invalid byte reads a different Account,** `a[U+FFFD]b`.
- **No URL can address `.` or `..`.** The shell sends them to the Accounts directory and to Settings.
- **The rules disagree:**
  - the contract counts 128 UTF-16 units, and the database 128 code points;
  - **the database's whitespace rule (migrations 0013 and 0019) varies with how the cluster was
    initialized**;
  - the shell refuses control characters.

  So some existing Accounts can sign in but can't be addressed, deactivated, or revoked.

## Decision

1. **One exact identifier contract.** A value is an Account identifier exactly when it is a string,
   well-formed UTF-16 (no lone surrogate), with no U+0000, and 1 to 128 **code points**.
   - Nothing is trimmed, normalized, case-folded, or otherwise transformed.
   - `parseEkklesiaUserId` returns its input itself, or throws.
   - `ekklesiaUserIdSchema` becomes a refinement, not a transform, and one predicate,
     `isEkklesiaUserId`, replaces every local variant.
   - **A value the old contract trimmed is accepted unchanged, as itself:** `[U+00A0]a` names
     `[U+00A0]a`, never `a`.
   - Every identifier created since migration 0013 satisfies it, whatever the locale, and so does
     every identifier Better Auth ever made. A row inserted directly before that migration could fail
     it; Core refuses to address one, and Doctor reports it as a fault.
   - **Existing identifiers are immutable.** Migration 0013 already refuses any change of one.
2. **Exactness at every boundary:**
   - HTTP paths, queries, and bodies; CLI arguments;
   - module APIs; event payloads; sessions; stored rows; actors.

   Each uses the received identifier itself, or refuses it with a 4xx or a CLI error, before any
   database access. In particular:
   - **a session's principal is its own row's identifier,** or anonymous, never another Account's;
   - **a stored row's identifier is used exactly,** or the read fails; it is never reinterpreted;
   - **a lookup never answers `absent` for an existing Account,** which ADR 0085 treats as final;
   - **authority needs an active Account.** Every direct platform-owner check requires the owner to
     be active, as the evaluator already does. The requirement lives in the owner port, so no gate can
     leave it out.
3. **A stricter rule for new identifiers:** `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`. It applies wherever
   an identifier is created or imported, never to an existing one. Better Auth's identifiers already
   meet it, and the database enforces it (8).
4. **URLs: plain identifiers as today, every other identifier in a separate encoded namespace.** JSON
   bodies carry identifiers exactly.
   - **Plain:** an identifier matching `^[A-Za-z0-9_-]{1,128}$` keeps today's URLs. Every generated
     identifier is plain.
   - **Encoded:** every other identifier travels as its UTF-8 bytes in unpadded base64url, **only in
     positions of its own:**
     - its own API routes;
     - its own listing query parameter;
     - its own shell paths;
     - its own host-command option.

     For example, `.` is `Lg`, and the literal identifier `:Lg` is `Okxn`.
   - **The position fixes the meaning,** never a database lookup. A reference means the same thing
     whichever Accounts exist.
   - **A plain position accepts only plain text,** read from the raw request target. Anything else is
     refused (400), and never decoded. No older URL used an encoded position. So an older link either
     means the same Account as before, or is refused.
   - **The shell never reinterprets an older link automatically.** It shows, visibly, the identifier
     the link names, and opens that Account only when the person chooses to.
   - **Encoding validates first.** **Decoding is bounded and strict:**
     - at most 683 characters;
     - canonical unpadded base64url;
     - at most 512 bytes;
     - a fatal UTF-8 decoder that keeps a leading U+FEFF;
     - then the contract, and the result must not be plain, so that each identifier has one URL.

     Every valid identifier round-trips exactly.
   - **It is a representation only.** It is never stored, recorded, shown as the identifier, or treated
     as an alias.
   - **Proved before 273c merges,** through the real browser, the reference proxy, and the API's server
     and routing.
5. **Existing Accounts stay manageable.**
   - Every existing identifier that satisfies the contract is exactly addressable, through a plain or
     an encoded position. No identifier is rewritten and no reference migrated.
   - **A Doctor check reports counts, never identifiers,** and changes nothing: it never modifies,
     merges, or deactivates an Account. Its output separates informational legacy-compatibility
     findings from installation faults, and says what to do about each.
     - It counts identifiers outside the creation rule.
     - It counts confusable groups: identifiers equal after trimming, NFC normalization, or case
       folding.
     - It counts affected identifiers.
     - It counts identifiers that fail the contract, as a fault.
   - **273a ships two checks early** (decided on merge):
     - how many Accounts its strict handling refuses;
     - whether the database's encoding is UTF-8.

     Both are read-only.
   - ADR 0099's visible presentation shows the difference.
6. **ADR 0099 is reconciled.** Its Account-domain rule becomes this contract, and its length unit
   becomes 128 code points, within the audit tables' 200.
   - Unchanged: its fields, its other domains, and its presentation rule.
   - **Until #267 implements the reconciled rule,** the audit writer's existing restrictions stay
     exactly as they are.
7. **Host commands take explicit input modes.**
   - Every option naming an Account has a literal form (`--account`) and an encoded form
     (`--account-encoded`). Exactly one is given, and a value is never guessed to be either.
   - The literal form refuses U+FFFD, because Node substitutes it for an invalid byte.
   - ADR 0097 §5's copyable-command rule is unchanged, and the Dashboard offers no encoded command in
     #273.
8. **The database (273e), by one new migration.** No released migration is edited, and historical
   migration and upgrade paths keep working.
   - **The encoding:**
     - the migration refuses a database whose encoding isn't UTF-8;
     - **Core never converts a database's encoding automatically**;
     - Doctor reports a non-UTF-8 database from 273a.
   - **A creation rule:** an insert-only trigger with an explicit character list, the same whatever
     the locale.
     - Existing rows and references are untouched.
     - Updates to existing non-conforming Accounts proceed.
   - **The capture checks reconciled** (both approved on merge): the event-capture functions of
     migrations 0013 and 0019 are replaced, with only their locale-dependent identifier check changed,
     to this contract.
     - Everything else is preserved: their other behaviour, their privileges, their pinned digests
       (updated with them), immutability, and every historical event and audit record.
     - **A valid legacy identifier** becomes updatable, deletable, and deactivatable again.
     - **A genuinely invalid pre-0013 identifier** stays an installation fault. It needs its own
       reviewed recovery.
   - **Verified:**
     - on the three measured locale configurations;
     - with legacy Accounts created before the migration;
     - through the supported full backup and restore;
     - with the limitation reproduced first.
9. **Modules.** The published contracts change in the coordinated package train, with explicit
   compatibility notes.
   - **Core's guarantees** are exact delivery and exact module APIs.
   - **An installed module keeps the contract implementation it bundled until it is rebuilt. Upgrading
     Core doesn't correct it.** On an installation with no affected identifier, the difference never
     arises.
   - **Installations that hold affected identifiers use the existing module lifecycle** (decided on
     merge):
     - before upgrading to 273b, they turn off every module that is incompatible or not verified
       against it;
     - they turn each one back on once its compatibility is established.

     The design's §9 is the procedure.
   - **`compatibility.moduleSdk` gains no new enforcement.** Core doesn't decide delivery or access by
     it, and no packaging changes.
10. **Order,** each step its own independently reviewed pull request:
    1. **273a: strict identifier handling,** temporary:
       - anything that would be transformed is refused;
       - sessions are exact or anonymous;
       - authority only for active Accounts;
       - no `absent` for an existing Account;
       - Doctor's two early checks.

       This is the security release, with no contract change.
    2. **273b:** the exact contract, the final behaviour.
    3. **273c:** the URL form.
    4. **273d:** the diagnosis.
    5. **273e:** the database.

    Then #274, #267, and task 19d.

## Consequences

- **No operation can reach a different Account than the one named,** and a session is its own
  Account.
- **A deactivated Account holds no authority anywhere,** not only through the evaluator.
- **The published contract changes behaviour** (the coordinated package train, with compatibility
  notes):
  - **it accepts unchanged a value it used to trim,** which now names its own Account;
  - it refuses lone surrogates and U+0000;
  - it accepts identifiers of 65–128 astral characters.

  **Installed modules keep their bundled implementations** until they are rebuilt. On an
  installation holding affected identifiers, an incompatible or unverified module is turned off
  before 273b, and turned back on once it is compatible. Event payloads carry identifiers exactly.
- **URLs for plain identifiers, every generated one included, don't change.** Every other identifier
  moves to the encoded namespace.
  - An API client sending one in a plain position gets a 400. That cost is accepted, and the shell
    changes in the same slice.
  - Older links either keep their meaning or open nothing on their own.
  - No reference's meaning depends on which Accounts exist.
- **Every existing Account whose identifier satisfies the contract can be addressed, deactivated,
  and revoked** once #267 records it, and once 273e reconciles the capture checks where its cluster
  refused it.
- **Until 273b, 273a refuses Accounts like `[U+00A0]a`.** That is accepted, and temporary:
  - they sign in, but their sessions are anonymous;
  - their events to modules are deferred. Five in a row, for different such Accounts, can keep a
    module's whole consumer paused until an operator resumes it;
  - a parked stream for one can't be retried or skipped by an operator until #267, because its
    audit record names the Account.
- **After 273e,** a direct-SQL import of a non-conforming identifier is refused.

## Alternatives considered

- **A only, the strict existing contract.** Refuse anything the contract would transform, and stop
  there.
  - **For:** it stops every wrong-Account path.
  - **Against:** existing Accounts outside the contract stay unaddressable, and some can sign in but
    can't be deactivated or revoked. The maintainer ruled that out as a final design. It is kept as
    the first step, 273a.
- **Follow the database's rule.** Rejected: the whitespace rule of migrations 0013 and 0019 depends on
  each cluster's locale (three configurations gave three sets), so there is no single database rule to
  follow.
- **Normalize identifiers (NFC, case folding).** Rejected: identifiers are opaque, and normalizing
  would merge distinct existing Accounts.
- **Percent-encoding only, with no encoded form.** Rejected:
  - `.` and `..` can't be carried, even as `%2E`;
  - query decoding replaces invalid bytes, and reads `+` as a space;
  - proxies differ on `%2F`.

  An ASCII form avoids all of it.
- **The first proposal's softer compatibility options,** ruled on in review in favour of one small
  alphabet in paths and queries alike:
  - widen the plain alphabet;
  - accept the old percent-encoded form for a period;
  - keep query values percent-encoded.
- **Classify a reference after percent-decoding** (the first proposal). Rejected: the API's router
  gives `%3ALg` and `:Lg` the same value (measured), so an old link to the literal `:Lg` would open
  `.`.
- **A `:` marker in the same position as a plain identifier,** with a refusal whenever its raw text
  is an existing identifier (the first revision). Rejected on the second review: a reference's meaning
  would depend on which Accounts exist.
- **An explicit HTTP mode** (a request header declaring the encoded form). Not chosen:
  - links and browser navigation can't carry a header;
  - cross-origin deployments would need a CORS change.

  Separate positions make the mode explicit in the URL itself.
- **One host-command option accepting either form.** Rejected in review, for explicit modes.
- **The shell rewriting older links automatically.** Rejected in review: the person chooses.
- **A build record in module packages,** naming the contracts a module bundled. Not proposed: it
  changes packaging and the compatibility contract, which needs its own review.
- **Core withholding affected identifiers from module builds** whose `compatibility.moduleSdk` admits
  a train before 273b. Rejected on merge: it would give that field new enforcement semantics.
  - **Chosen instead:** the existing module lifecycle. A module is turned off until it is compatible
    (decision 9).
  - **Its cost:** a module is off for everyone while it waits, and the procedure rests on the
    operator.
- **Identifiers in query strings or bodies only.** Rejected: it changes every existing URL, and
  queries have their own decoding hazards.
- **A database constraint on every row.** Rejected: it would fail existing installations whose rows
  don't meet it, and a `CHECK` applies to every update of such a row. Creation-only enforcement is
  273e.
- **Rewrite non-conforming identifiers.** Rejected: identifiers are immutable, references outlive
  Accounts, and the maintainer forbids it.
