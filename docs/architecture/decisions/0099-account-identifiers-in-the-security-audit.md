# 0099: An Account identifier in a security audit record follows the Account identifier contract, exactly

- Status: **Accepted** (#267).
  - The maintainer accepted it in principle at `f2812e7`, with the decisions recorded below.
  - It was approved on independent review at `74b4bad` and merged as `5ff5c1a` (PR #275,
    2026-11-27).
  - **Implemented** by PR #290, reviewed at `b4f33bf` and merged as `c3ded5d` (2026-11-28), after #273
    and #274 completed. It implements the rule as [0100](0100-exact-account-identifiers.md) decision 6
    reconciles it: the published contract's `isEkklesiaUserId`, 1 to 128 code points. #267 is
    complete.
- Cross-reference (2026-11-27): [0100](0100-exact-account-identifiers.md) (Accepted, #273, merged as
  `3cb1294`) reconciles this ADR's Account-domain rule with the exact identifier contract, counting
  128 code points. #267 implements the reconciled rule, and until then the audit writer's existing
  restrictions stay as they are. This ADR's text is unchanged.
- Cross-reference (2026-11-28): #267 implemented the reconciled rule (PR #290, merged as `c3ded5d`),
  so the "until then" above has ended. This ADR's text is unchanged.
- Date: 2026-11-26
- Amends: the audit writer's identifier validation under
  [0080](0080-security-audit.md) §2 and §4. ADR 0080's text is unchanged; it gains a dated
  cross-reference.
- Depends on:
  - **#273,** Account identifier integrity, the highest priority. If its accepted decision changes
    the Account identifier contract, this ADR is reconciled with it before #267 is implemented.
  - **#274,** audit export verification, implemented first.
- Related:
  - [0074](0074-account-and-person-boundary.md): `EkklesiaUserId` is the Account identifier;
  - [0076](0076-roles-grants-and-effective-authorization.md): Account identifiers stay opaque;
  - [0088](0088-account-status-and-account-information.md): the host's status commands;
  - [0097](0097-settings-accounts-and-access.md) §5: the shell-safe host-command rule, unchanged.
- Investigation: [0099-account-identifiers-in-the-security-audit-investigation.md](0099-account-identifiers-in-the-security-audit-investigation.md),
  not an ADR.

## Context

The audit writer (`core/src/audit/writer.ts`) validates every identifier field with one pattern,
`^[A-Za-z0-9._:@/-]{1,200}$`. That covers:
- the actor's id, the acting session, and the target;
- the subject Account and the permission;
- the idempotency key, and every metadata `identifier`.

The pattern arrived with the audit's first slice (Stage 2 task 8), with no recorded rationale. Its
evident purpose is ADR 0080 §4's rule that records hold identifiers, never free text. It suits the
identifiers Core mints and the keys Core builds.

An Account identifier is not one of those. Its owner is the `EkklesiaUserId` contract:
- `ekklesiaUserIdSchema` allows 1–128 UTF-16 units after trimming;
- migration 0013's rule allows 1–128 characters with no surrounding whitespace;
- Better Auth generates 32 alphanumerics, and a sign-up can't choose its own;
- an imported or hand-made Account may hold any character the contract allows.

The writer is the only part of the audit that refuses such identifiers. The tables bound identifiers
by length only, the one append function checks structure, and Core's own capture triggers record
Account identifiers as they are. The canonical form (RFC 8785) and the chain verify them: 46 sealed
lab records do. As the runtime role, one transaction appended a record naming such an Account, and
committed its change with exactly one service record.

The investigation separates four kinds of finding. Only the first is what this ADR corrects:
1. **Transactional failures (#267, fail closed).** Every audited read or change naming such an
   Account fails, because its record is refused. The change rolls back, and the read answers
   nothing. Such an Account:
   - can't be viewed, inspected, granted to, or assigned a role;
   - can't have its existing access revoked;
   - can't be deactivated or reactivated by the host operator;
   - can do nothing audited, if it administers.
2. **Best-effort records lost (#267, not fail closed).** A sign-out by such an Account succeeds,
   but its record is silently lost, and logged as a storage outage.
3. **Successful mutations on the wrong Account (#273, not fail closed).** The contract trims
   instead of refusing. A role assignment and a grant requested for an identifier ending in U+00A0
   were applied to another Account, with `201`.
4. **Valid evidence that can't be verified (#274).** An export holding U+2028 or U+2029 is intact,
   but its verifier splits lines there and refuses it.

## Decision

1. **Identifier fields are typed by domain.** The writer validates each field by the rule of the
   domain its value belongs to. The shared pattern is **not relaxed**.
2. **The Account identifier domain** applies **exclusively** to:
   - `actor.id` when `actor.kind` is `account`;
   - `subjectAccountId`;
   - `target.id` when the action's `targetKind` is `account`.
3. **The Account identifier rule.** A value is valid exactly when **the Account identifier contract
   accepts it unchanged** and it is **a well-formed, PostgreSQL-representable string**:
   - `safeParseEkklesiaUserId(value)` succeeds with `data === value`: 1 to 128 UTF-16 code units, and
     no surrounding whitespace by JavaScript's definition (the host's `assertAccountId` rule);
   - **no lone surrogate** (`value.isWellFormed()`). The current contract accepts one, but UTF-8, and
     so PostgreSQL text, can't encode it;
   - **no U+0000.** The current contract accepts it, but PostgreSQL text can't hold it.

   The value is never transformed: it is accepted exactly as given, or refused. Its tests assert the
   rule as stated, including these two conditions, and not as equivalence with the contract alone.
4. **Every other field keeps today's rule byte for byte:**
   - actor ids of other kinds;
   - `actorSessionId`, `permissionId`, `idempotencyKey`;
   - targets of other kinds;
   - every metadata `identifier`.
5. **Preserved:**
   - exact identifiers, never transformed;
   - historical records, which are not rewritten;
   - canonical serialization and verification;
   - action versions;
   - transaction boundaries: a record is written in its change's transaction, and a refused record
     still fails the change;
   - database privileges.
6. **Control and bidirectional-control characters are accepted** in otherwise valid Account
   identifiers.
   - Refusing to record them would prevent legitimate administration, deactivation and access
     revocation included.
   - The identifier itself is never changed.
7. **Presentation.** Wherever an Account identifier is shown, its non-printing and
   bidirectional-control characters are rendered **visibly**, never raw, so that nothing misleads
   the eye or acts on a terminal. That covers:
   - Account details and the Roles & Access account page;
   - the future audit interfaces;
   - terminal output and operational diagnostics.

   The escaped display is **never** the identifier used for an operation. Where copying is offered,
   it copies the exact identifier and says so. The investigation (§10) lists the surfaces that need
   focused changes.
8. **Host commands are unaffected.** An identifier valid in the identity system and the audit is not
   thereby safe to interpolate into a host command. ADR 0097 §5's command-safety rules stand. No
   newly accepted identifier is ever put into a command.
9. **Imported Account identifiers should be opaque and nonpersonal.** Security audit records outlive
   Accounts. An identifier that holds an email address, a name, or other personal information
   undermines the pseudonymization ADR 0080 relies on after deletion.
   - Future supported imports should prefer generated, URL-safe identifiers.
   - This guidance never invalidates an existing identifier.

## Sequence

The Stage 2 plan's task 19 block records it:
1. #275, this design;
2. #273, Account identifier integrity;
3. #274, audit export verification;
4. #267, this ADR's implementation;
5. task 19d.

All three defects are resolved before task 19 is marked complete.

## Consequences

- **Accounts become administrable** when the contract accepts their identifiers unchanged and every
  boundary addresses them exactly, once #273 holds. Every record about them is then written: their
  details, inspection, grants, roles, revocations, status changes, sign-outs, and their own
  administration.
- **This ADR alone does not make every existing Account administrable.** These are #273's:
  - identifiers the database holds but the contract changes or refuses;
  - identifiers no URL can address (`"."` and `".."`).
- **No migration, no contract change, no new privilege,** and no `actionVersion` change. Account
  identifiers are envelope fields, and `actionVersion` versions metadata.
- **Sizes stay within the existing checks.** 128 UTF-16 units is at most 128 code points, within the
  tables' 200.
- **The writer's free-text guard still covers everything caller-built.** Only fields naming an
  existing Account follow that Account's own contract.
- **Presentation changes are focused:** two shell fields, two terminal outputs, and the rule for
  the future audit interface. No redesign.

## Alternatives considered

- **Relax the shared rule globally.** Rejected: it would admit free text in every caller-built
  field, which ADR 0080 §4 forbids, to fix one domain.
- **A character rule of its own for Account identifiers**, such as "1–200 characters, no control
  characters" (#267's first suggestion). Rejected: it differs from the contract in both directions,
  admitting 129–200 units and refusing characters the contract allows. It would recreate the
  mismatch in a new place.
- **An encoded or surrogate identifier in records.** Rejected: there is no demonstrated need. The
  store already holds and verifies raw identifiers. An encoding would split "everything about
  Account X" across two forms. A surrogate needs a mapping that outlives the Account.
- **Narrow the Account identifier contract.** Rejected here: it is breaking.
  - Existing identifiers can never change (migration 0013).
  - The contract is published to modules.
  - Event log version 1 depends on it.

  Whether the contract or the database needs an amendment is #273's question, under independent
  review.
- **Follow the database's rule** (code points, its whitespace class) instead of the contract's.
  Rejected for now: no route or host command can name such an identifier exactly. #273 decides that
  boundary.
- **Refuse control and bidirectional-control characters in the Account domain.** Rejected by the
  maintainer: it would keep legitimate Accounts unadministrable. Safe presentation addresses the
  display risk instead.
