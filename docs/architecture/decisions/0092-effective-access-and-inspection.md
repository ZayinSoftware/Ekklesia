# 0092: An Account sees its own effective access, an inspector sees anyone's with scopes hidden, and every inspection of another Account is recorded before it is answered

- Status: Accepted
- §5 amended by: [0095](0095-scope-directory-and-scoped-delegation.md) §7: an inspector
  sees a scope's label when the owning module shows it to them, asked after the record; the Account
  itself sees the id with its label. An inspector's explanation still takes no scope.
- Date: 2026-11-23 (what to do when the record cannot be written, what the listing holds, how a
  suspended permission shows, and deferring denial messages, chosen by the maintainer; §4 revised
  after review of #247; accepted by the maintainer on 2026-11-24 on the reviewed implementation at
  `b1b2c54`)
- Cross-reference (2026-11-27): [0100](0100-exact-account-identifiers.md) (Accepted, #273, merged as
  `3cb1294`) gives its inspection routes encoded siblings under `/api/v1/encoded-accounts/`, for
  identifiers that aren't plain (step 273c; not implemented yet). Plain identifiers keep today's
  form, and this ADR's text is unchanged.
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 4, part b (Stage 2
  implementation plan, task 17b): §8's effective access and explanations, and §9's `access.inspect`.
- **Amends** [0090](0090-the-evaluator-decides-from-permission-records.md) §5: an explanation of a
  suspended permission lists the Account's preserved sources as near misses (§4 below). The
  decision is unchanged.
- **Defines** [0080](0080-security-audit.md) §3's `access.inspect` action.
- Builds on [0091](0091-authorization-administration-and-delegation-rules.md) (task 17a).
  Everything else in 0076, 0080, and 0090 stands.

## Context

ADR 0076 §8 says how access is explained:
- **Same procedure as the decision.** Explanations come from the evaluator's own procedure, and
  carry authorization metadata only.
- **Scopes shown for the viewer.** A scope the viewer may not see appears as *a scope you can't
  view*.
- **Who sees what.** Everyone sees their own access. Holders of `core.authorization.access.inspect`
  see anyone's, and each inspection of another Account is recorded. ADR 0090 built the evaluator's
  explain mode, and no route exposed it.

The maintainer split task 17 (0091), so this is 17b. Scoped delegation and scope labels are task
18's, so until then an inspector is shown every scope as hidden, and the Account itself sees its
scopes as stored (the maintainer's choice for task 17).

Building it raised these questions:

1. **The record cannot be written.** What should an inspection do then?
2. **What the listing holds.** Which permissions does an Account's effective access list?
3. **Suspended permissions.** How does a permission show that is suspended but would otherwise be
   held? ADR 0090's explanation of a dormant permission carries no sources.
4. **Route denials.** 0076 §8 says an ordinary route denial names the permission it needed. Does
   17b change every route's `403`?

## Decision

### 1. One more Core permission

`core.authorization.access.inspect`: `restricted`, `internal`, and administrative, like every
`core.authorization.*` permission (0091 §1). It is unscoped only (0076 §6).

### 2. Two views, four routes

| Route | Needs | Whose access | Scopes | Recorded |
| --- | --- | --- | --- | --- |
| `GET /api/v1/account/access` | `core.account.self.manage` | the session's own | as stored | no |
| `GET /api/v1/account/access/explain?permission=&scope=` | `core.account.self.manage` | the session's own | as stored | no |
| `GET /api/v1/accounts/:userId/access` | `core.authorization.access.inspect` | anyone's | hidden | yes |
| `GET /api/v1/accounts/:userId/access/explain?permission=` | `core.authorization.access.inspect` | anyone's | hidden; no `scope` | yes |

- **Own routes.** They never take an Account from the request (ADR 0062), so they cannot read
  anyone else's access, whatever permission the caller holds.
- **Inspecting yourself** through the inspector routes is your own view: unredacted and unrecorded.
- **Responses.** Every response is `no-store`. The routes are GET only, and strict about their query:
  unknown, repeated, or malformed keys are a `400`.
- **Cross-site requests are refused** on the inspector routes. An inspection writes a record, and
  the session cookie is `SameSite=Lax`, so a top-level navigation from another site would carry it.
  A request the browser marks `Sec-Fetch-Site: cross-site` is answered
  `403 CROSS_SITE_REQUEST_REFUSED` before the permission gate, so nothing is recorded, not even a
  refusal.
  - **Not affected:** same-origin requests, same-site ones (the split topology, ADR 0045), and
    clients that send no fetch metadata.
  - **Why not `Origin`:** it cannot be required, because the same-origin Dashboard's GETs send none.
  - **Limit:** a browser that sends no fetch metadata is not protected by this guard.

`core/src/authorization/inspection.ts` produces both views from the evaluator's `explainMany` over
the Account's facts, read in one statement, so the decisions shown cannot disagree with what is
decided. A second read, of the permission records, finds what to list. A permission's
`description` and `registered` come from that read and the registry, not from the decisions'
snapshot.

### 3. The listing holds everything usable (question 2, the maintainer's choice)

An Account's effective access lists every permission the Account can use, each with its sources:
- a role (its name and assignment);
- a direct grant;
- a relationship grant (its id, never its source reference). The owning module that 0076 §8 names
  is not shown yet; nothing can create a relationship grant until task 18;
- "included by X";
- a baseline;
- the owner bypass.

It also lists every permission the Account holds a source of that does not count now:
- held only at a scope;
- ended within the last 30 days (expired, revoked, or the role archived);
- suspended (§4).

The permissions are the running registry's **and** the permission records'. A dormant permission's
module is usually gone from the registry, and its preserved sources are what an inspector needs. A
permission no longer registered shows its last approved description, and says it is not registered.

Two things show less than an inspector might expect:
- **An owner's listing** shows every permission through the bypass, and nothing else, until task 27b.
  That includes dormant permissions of removed modules: the bypass holds whatever a record says
  (0090 §3).
- **A deactivated Account's listing** is marked deactivated, and shows only `public` permissions
  (ADR 0088).

### 4. A suspended permission shows its preserved sources (question 3, the maintainer's choice)

ADR 0090 §5 explains a dormant or pending permission with its outcome and nothing else. It now
**also** lists, as near misses, every grant and assignment the Account holds of it, and of any
active permission that implies it.

**Judged as a decision would judge them.** Each source is judged exactly as a decision for the same
request would judge it if the permission were active under its **approved** declaration. It goes
through the same classification (`classifySources` in the evaluator), with only the permission's
own state set aside:

- **`permission-suspended`:** the source would count for this request once the permission is
  recovered as approved.
- **`scope-type-not-accepted`:** the approved declaration of the permission, or of a permission on
  the implication path, no longer accepts the source's scope type. Recovery would not restore it.
- **`expired`, `revoked`, `role-archived`:** the source has ended.
- **`other-scope`:** the source is held at a scope the request does not name. A listing names no
  scope, so a scoped source shows here, as it would for an active permission. An Account asking
  about its own access at that scope sees `permission-suspended`.
- **Precedence** is the decision's: scope type first, then ending, then scope.
- **Pending declarations never count.** Only approved scope types and `implies` are used, so a
  pending declaration that would widen either never counts.
- **The decision is unchanged:** a near miss never authorizes, `authorize` reads the same facts,
  and the owner still passes through the bypass.

**Preserved is not the same as effective after recovery.** `permission-suspended` says what the
approved declaration would restore. The operator's recovery (ADR 0089) applies the intersection of
the approved declaration and the running registry's, which can be narrower. An explanation cannot
know which registry the operator will recover under, so a source it calls `permission-suspended` can
still fail if recovery narrows the declaration further. Every source it gives another reason stays
invalid after any recovery.

This shows who would hold the permission again at recovery. It is the same rule 0091 §5 applies,
where an active permission that implies a suspended one counts as that one. (Revised after review
of #247: the first version listed scoped sources as `permission-suspended` without checking the
approved scope types.)

### 5. Scopes, until task 18

- **The Account itself** sees each scope as stored.
- **An inspector** sees every scope as `{ "hidden": true }`. No scope type has a label lookup yet,
  so no scope can be shown to anyone but its holder (0076 §8).
- **An inspector's explanation takes no scope** (`400 ACCESS_INSPECTION_SCOPE_NOT_ALLOWED`). Asking
  "allowed at scope S?" while every scope is hidden would let an inspector confirm a scope id by
  guessing it. Task 18 brings labels and scoped explanations together.

### 6. Every inspection of another Account is recorded before it is answered (question 1, the maintainer's choice)

`access.inspect` is defined in category `account`. It names the inspector as actor and the
inspected Account as subject and target, with `view` (`effective-access` or `explanation`). An
explanation also names the permission.

- **Fail closed.** The record is a service record, appended in its own transaction after the access
  is read and **before** the answer is sent. If it cannot be written, nothing is answered:
  `503 ACCESS_INSPECTION_NOT_RECORDED`, with no access data. An Account's own view is never
  recorded, so it still works during an audit outage.
- **A refused attempt** (no `access.inspect`) is recorded as a `refused` boundary record
  (`not-permitted`).
- **An Account that does not exist** answers `404 ACCESS_INSPECTION_ACCOUNT_NOT_FOUND`, and nothing
  is recorded, because there is no subject.
- **Read failures** answer a sanitized `503 AUTHORIZATION_EVALUATION_FAILED`. A failure is never an
  empty listing.

### 7. What is never shown

- resource contents, or another module's data;
- a relationship grant's source reference (the evaluator never reads one);
- a scope to anyone but its holder (§5).

Protected levels cannot exist until task 27b and encryption activation (ADR 0078), so purposes and
protected sources are not shown yet.

### 8. Route denials are unchanged (question 4, the maintainer's choice)

Every route still answers `403 AUTHORIZATION_DENIED`. The permission id that 0076 §8 adds to a
denial, and the Dashboard's "You don't have permission to…", come with the Settings and access UI
(task 19).

### 9. Rolling back

17b adds no migration. An earlier image's start does not declare `core.authorization.access.inspect`,
so it makes it `dormant`, as any permission that disappeared (0087 §3). Rolling forward holds it for
review, and `pnpm permissions:reactivate --core` returns it (0089). Until then, only owners can
inspect.

## Consequences

- **An Account can see why it can or cannot do something**, including access held only at a scope,
  recently ended, or suspended.
- **Delegated inspection works without the owner**, and every inspection of another Account is in
  the audit. Inspections stop during an audit outage; an Account's own view does not.
- **An explanation of a suspended permission is longer**: it carries the preserved sources. A
  caller that took "no sources" to mean "held by nobody" must read `outcome`, which already said
  `dormant` or `pending-review`.
- **A listing reads every permission** the registry and the records name, in one statement, for each
  request.

## Alternatives

- **Record the inspection after the response, as a boundary record.** Rejected by the maintainer:
  during an audit outage an inspection would go unrecorded.
- **List only roles and grants.** Rejected by the maintainer: baseline access would vanish from the
  only place that explains access.
- **Show a suspended permission's state only.** Rejected by the maintainer: an inspector could not
  see who is affected until task 17c's review.
- **Add the permission id to every route denial now.** Deferred by the maintainer to task 19. It
  touches every route's `403`, module routes included.
- **Let an inspector name a scope.** With every scope hidden, that is a way to confirm a guessed
  scope id.
- **Read the inspected Account through the account store.** That store is reachable only from the
  session's own account (ADR 0062). The inspection checks that the Account exists itself.
