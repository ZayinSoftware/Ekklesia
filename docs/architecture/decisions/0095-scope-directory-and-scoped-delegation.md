# 0095: Modules label their scopes and confirm containment through a scope directory; access is granted and delegated at scopes

- Status: Accepted
- Date: 2026-11-24 (one pull request; the management permissions' scope types decided in shared
  code, and only once reviewed; scoped delegates confined to their coverage, with attempts outside it,
  and on missing targets, recorded; label input; every role still listed; and inspectors' scoped
  explanations deferred, chosen by the maintainer; revised after independent review of #254: the
  restored management shown and recorded, listings from the delegate's coverage alone by
  `within`, a new permission's first approval held where it would restore management, owners checked
  for every permission, and gate refusals claiming no target, as the maintainer decided; and, after
  the re-review, every `within` candidate confirmed by `contains` before a listing may show it).
  Accepted by the maintainer on 2026-11-25 on the reviewed implementation at `570a160` (PR #254),
  with these limitations accepted as documented below:
  - **Directory completeness:** Core confirms each enumerated relationship before disclosing
    anything, but a `within` can still under-report. Detecting omitted scopes is the module's
    contract and its tests', never solved by enumerating the listed person's scopes (§1, §5).
  - **Coverage limits:** 15 candidate parents, 64 containment questions and 32 enumeration pages per
    request, 100 scopes per label call, and the shared 2-second deadline; `within` optional; the
    sanitized `503 SCOPE_COVERAGE_UNAVAILABLE`. A persistent coverage failure is accepted for this
    release, and a future Settings UI must explain it rather than retry. Batched containment is
    separate (#256).
  - **Concurrency:** the transaction-boundary limits of §9 for the delegator's own sources and the
    module's containment. These are checked when the change is decided, not transactionally
    enforced.
  - **Rollback:** an earlier release verifies and seals the new audit action, but rolling back
    removes the safeguards this decision adds. Audit compatibility is not authorization
    compatibility, and operators assess scoped authorization and the module inventory first.
- §3's restoration refined by: [0096](0096-relationship-grants-in-the-module-transaction.md) §7: no relationship grant of a Core management permission
  counts, since none can be approved, so `relationshipOnly` is always 0.
- §1 amended by [0169](0169-young-people-serve-by-name.md) (2026-12-30), once it is built: a module's directory can
  also list the places in which people serve.
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 5, part b (Stage 2
  implementation plan, task 18b), with what slice 4 left to task 18: §6's scope coverage and the
  delegable scoped management permissions, §8's scope labels, and §4's scoped direct grants over HTTP.
- **Amends:**
  - [0091](0091-authorization-administration-and-delegation-rules.md) §3: management is no longer
    unscoped only (§4, §5 below), and the grants API takes a scope (§6).
  - [0092](0092-effective-access-and-inspection.md) §5: an inspector sees a scope's label when the
    owning module shows it to them (§7). The scoped-explanation refusal stays.
  - [0090](0090-the-evaluator-decides-from-permission-records.md) §2: the two delegable management
    permissions accept the running modules' reviewed scope types, and no permission's source counts
    at a type no installed module owns (§3).
  - [0076](0076-roles-grants-and-effective-authorization.md) §11: a new permission is recorded
    `active`, but a scope type it would be the first to approve, while that would revive preserved
    management, is held as a pending expansion of it (§3). §2's "inert while the owner is missing" is
    implemented here.
  - [0093](0093-permission-review.md): each review item, and each host command's preview, shows the
    Core management its decision restores; a new action, `permission.management.restored`, records
    it (§3).
  - [0080](0080-security-audit.md) §5 and [0091](0091-authorization-administration-and-delegation-rules.md):
    a refusal at a management, inspector, or keep-dormant gate records no `targetId` for the id the
    caller named, which the gate has not established (§5).
- Builds on [0094](0094-module-runtime-authorization.md) (holdings, request-bound authorization, and
  the strict resource-scope rule). No manifest version, no Core migration, no stored data changes. One
  new audit action; no existing action, version, or field changes meaning.
- Leaves to task 18c: relationship grants in the Database ABI transaction. To a later decision:
  inspectors' explanations at a scope (§7).

## Context

0076 lets an administrator make someone a "Youth access manager": `core.authorization.roles.assign` or
`grants.manage` held at the Youth ministry, covering targets within it. Coverage needs the module that
owns a scope type to say what lies within what (§6's `contains`), because Core stores no hierarchy.
Explanations need the same module to say what a scope is called, and whether the viewer may know
(§8's labels). Task 17 shipped with management unscoped only (0091 §3), and inspectors seeing every
scope hidden (0092 §5), until this.

The maintainer chose:
- **One pull request**, so scoped delegation arrives with labels and `contains`.
- **The management permissions accept running modules' scope types** by a rule in the shared
  implication code, not by changing their records; and, by the maintainer's later requirement, only
  types already reviewed, so no module's return bypasses 0076 §11's review.
- **A scoped delegate is confined to their coverage**: listings show only what they cover, and a
  change outside it answers as missing, while the attempt is recorded as refused. Attempts on a
  target that does not exist are recorded too, without claiming it exists.
- **Every role definition stays visible** to anyone who may assign roles, with nothing about who
  holds them.
- **A label function gets the viewer and request-bound authorization** for that viewer.
- **Inspectors' scoped explanations wait.**

After independent review of #254, the maintainer decided:
- **Scope-type recovery:** one reviewed permission may approve its module's scope type, starting
  fresh included, provided the management it restores is reported and recorded.
  - **Reported:** to the reviewer (each review item) and to the host operator (each command's
    preview and dry run).
  - **Recorded:** as a new operation-level action, `permission.management.restored` (version 1).
    It is written once per successful host operation that newly approves scope types, in the
    operation's own transaction, and never by a dry run.
  - **Counted:** Accounts and sources, deduplicated across the whole selection, with delegable
    management, relationship-only holdings, and ineffective preserved sources told apart.
  - **Kept:** every existing recovery action and its version.
- **Listings:** the optional, bounded, paginated `within` directory method.
  - **No fallback:** never enumeration of the listed person's scopes. Hidden authorization never
    changes a delegate's visible listing.
  - **Coverage:** computed from the delegate's own authorized scopes alone. Flat directories keep
    exact-scope listings; hierarchical ones should implement both `contains` and `within`, which
    must agree.
  - **When it cannot be enumerated** within the limits, a sanitized coverage-unavailable response.
    It depends on the delegate's coverage and the directories' availability, never on what the
    person holds.
  - **Confirmed** (final review of #254): `within` only proposes candidates. Each enumerated
    relationship is confirmed by the owning directory's `contains` before it counts. A refusal, or
    a confirmation that cannot be had within the limits, makes the coverage unavailable, never
    partial.
  - **Approved:** the `503` status (it can be persistent: see §5), the 32-page bound beside the
    64 questions and the deadline, none raised to avoid unavailable answers, and `within` staying
    optional.
- **A new permission:** it stays active, but a previously unreviewed scope type of its own module is
  held as a pending expansion when approving it would restore preserved management that the module's
  return review guards.
  - **Not held:** a type another active record approves, and a genuinely new type that restores
    nothing.
  - **Robust:** independent of comparison order, across restarts, declaration changes, removal, and
    return.
  - **At acceptance:** accepting the expansion shows and records the restored management.
- **Cross-module scope types, ordinary permissions:** the installed-owner rule. The validated
  installed owner must still declare the type, and the dependent permission's record and approved
  declaration must still permit it.
  - **Removed owner:** dependent sources are inert, and nothing new is given at its types.
  - **Disabled owner:** nothing changes (ADR 0028).
  - **Returned owner:** previously reviewed access counts again at once.
  - **Management:** `roles.assign` and `grants.manage` keep the stronger rule, running and
    reviewed.
  - **Assumed:** scope identifiers stay stable across compatible returns.
- **Self-service scope identifiers:** an Account keeps seeing its own scope ids as stored, even when
  their labels are hidden or unavailable; an inspector never receives them, and inspector-supplied
  scopes stay refused.
- **Gate refusals:** recorded with no `targetId` for an id the caller named that the gate has not
  established. The inspector's and keep-dormant refusals still name the Account or permission the
  attempt was about; responses are unchanged.
- **Kept:** refusing relationship-only management and devices at the administration gate; the 15
  candidate parents, 64 questions, 100 scopes per label call, and the deadline; and the documented
  transaction-boundary limits for the delegator's own sources and module containment.

## Decision

### 1. The scope directory (a module declares it at `register`)

A version 10 module that declares scope types receives `context.scopes` during `register`, and nowhere
else. It provides one directory per scope type it declares:

```ts
register({ scopes }) {
  scopes?.directory("example.board", {
    labels: async ({ scopes, viewer, authorization, services }) => /* one per scope, in order */,
    contains: async ({ parent, child, services }) => /* true only when child lies within parent */,
    within: async ({ parent, after, limit, services }) => /* { scopes, more }: what lies within */,
  });
}
```

- **Its own types only**, each at most once. A type it does not declare, or a second directory for
  one, fails registration (`MODULE_SCOPE_DIRECTORY_*`). `contains` is optional: a flat scope type
  has none, and then only equal scopes cover each other.
- **`labels`** is asked once per scope type and per answer, about at most 100 scopes of that type
  (the rest stay hidden). It also receives:
  - the viewer's principal;
  - an `authorization` bound to that viewer: 0094's `check`, `require`, and `filter` on the module's
    own permissions;
  - the module's runtime services.

  It answers, in order, `{ label }` (exactly that key; plain text, 1 to 120 characters, not blank,
  with no control characters and no bidirectional overrides or isolates) or `{ hidden: true }`. The
  module decides from its own data whether the viewer may know the scope. Anything else is hidden,
  item by item, and a wrong number of answers, or an answer that cannot be read, hides them all.
- **`contains`** receives a parent and a child scope, and its runtime services. Only exactly `true`
  confirms.
- **`within`** (optional; review of #254, the maintainer's choice) lists, page by page, every scope
  of the directory's type that lies strictly within a parent.
  - **Its contract:** **exactly** the scopes, other than the parent, that `contains` confirms for
    it, each once. A hierarchical directory (one with `contains`) should provide it; `within`
    without `contains` fails registration, since it would list what every decision refuses.
  - **Its shape:** it receives the parent, the last scope of the previous page (`after`), a `limit`
    of at most 100, and its services. It answers exactly `{ scopes, more }`, in an order of the
    module's choosing that stays stable.
  - **How Core uses it:** only for listings (§5), never for a decision, and only as **candidate
    enumeration**: each relationship it proposes is confirmed by the same directory's `contains`
    before it counts (final review of #254). Bounded per request: at most 32 pages in all, the 64
    questions, and the same deadline.
  - **What makes coverage unavailable:** a page that is malformed (not exactly those keys, a scope
    of another type or malformed, the parent, a repeat on this or an earlier page of the same
    enumeration, more than `limit`, or `more` with no scope), a failure, or a timeout. Never part
    of it.
  - **The trusted-module boundary:** Core cannot know whether a module's hierarchy is true. What it
    enforces is that it never discloses a record the module's own `contains` refuses. That
    confirmation **detects over-reporting** by `within`. It cannot prove that `within` enumerated
    **every** contained scope: completeness stays the module's contract and its tests'. The
    template answers both from the same parent links, to the same depth, and its tests compare the
    two for every pair of boards. The registry keeps the functions as registered.

**Fail closed, bounded, contained.**
- **Bounded per request:** the directory calls one request needs run together, under **one 2-second
  deadline** for that request (from its first call), whether a delegation check, a listing, or the
  labels of an answer. A request asks at most **64 containment questions**, each once; more confirm
  nothing.
- **Fails closed:** a thrown error, a rejection, a timeout, or anything malformed is **hidden**
  (labels), **not contained** (`contains`, for a decision), or **not known** (for a listing, §5).
- **Logged sparingly:** with the module and scope type only, once per request and outcome, never a
  scope or a label.
- **Contained:** a module's rejection never reaches the process.
- **Not audited:** no label or scope from a directory enters an audit record.

### 2. Who may claim containment

`contains` is asked by the module that owns the **child's** scope type. Core accepts a confirmation only
when the **parent's** scope type is declared by that module, or by a module it depends on
(`dependencies.modules`, required or optional). Core checks this itself, so a module can never widen a
delegation into another module's scopes. A parent of a type the child's owner cannot claim is dropped
before the directory is asked. Containment is never chained across modules: one answer, from the
child's owner, decides. It is decided when the delegation is made, against the module's current
data. A later reorganisation does not widen anything already granted, which
stays an exact assignment or grant at an exact scope (0076 §6).

### 3. Which scope types count (amends 0090 §2; implements 0076 §2's missing owner)

**Ordinary scoped permissions: the installed owner** (review of #254, the maintainer's decision). A
permission's approved declaration may name another module's scope type (a dependency's, 0076 §2). A
source of it at such a type counts only while **all** of these hold:
- the type's owner is **installed**, a validated package discovered at this start, **enabled or
  not** (ADR 0028), and its manifest still **declares** the type;
- the dependent permission's record is `active`;
- its **approved** declaration names the type.

So:
- **Removed owner:** grants and assignments at its types are **inert**, as 0076 §2 requires, for
  every permission, and the stores give nothing new there: no grant, no role bound to the type, no
  assignment, no extension. Revoking and shortening still work.
- **Disabled owner:** nothing changes, exactly as ADR 0028 treats a disabled module's own
  permissions.
- **Returned owner:** what was preserved counts again at once, even while the owner's own
  permissions wait for review: it is another module's already-reviewed permission (the maintainer's
  choice).

The review's "scope type without owner" fact reads the same inventory. **This assumes a type's scope
identifiers stay stable across compatible releases of its owner:** a returned module whose
identifier now means something else would carry the old grants at it.

**The distinction.** For ordinary permissions, an installed owner is enough. The two management
permissions keep the stronger rule below: running **and** reviewed. A disabled or returned owner
therefore suspends delegated management at its types, but not ordinary access.

**The management permissions: running and reviewed.**

`core.authorization.roles.assign` and `core.authorization.grants.manage`, and no other permission,
accept a scope type when **both** hold:
- **it is declared by a running module**: a validated manifest of an eligible, started module;
- **it has been reviewed**: an `active` permission record **of the module that owns it** (its
  namespace, `<module>.<name>`) approves it. Approval is 0076 §11's review: a permission's approved
  declaration names the type.

That is 0076 §6's one exception. **Accepting a type confers nothing**: a delegator still needs a role
assignment or explicit grant of the management permission at a scope of it, and the rules of §4 for
everything they hand on.

**Through a module's life:**
- **Disabled or blocked:** not running, so not declared; scoped management at its types is inert.
  Re-enabling it restores them without review, exactly as 0076 §11 treats its own permissions.
- **Removed:** not declared, and its records go `dormant`. Inert.
- **Returned:** declared again, but its records wait for review (`pending_review`). **Inert until an
  administrator's review** (the host operator's reactivation, ADR 0089, or starting fresh, ADR 0093)
  makes a record approving the type `active` again. So a reinstall never revives management at its
  scopes without the review that 0076 §11 requires for its own permissions.
  - **Nothing new is given meanwhile**, as for a suspended permission (0091 §5): the stores refuse to
    assign a role holding a management permission at the type, to extend or revive such an
    assignment or a management grant at it, and to unarchive such a role. Shortening and revoking are
    never refused. So nothing made in the window takes effect at the review without showing in it.
  - **One reviewed permission reviews the type:** reactivating, or starting fresh, any one of the
    owning module's permissions that approves the type makes it accepted again, and with it every
    preserved scoped management source at it. Starting fresh discards that permission's own holders
    (0093), not management at the module's scopes.
- **An expansion that adds a scope type** to a permission is waiting for acceptance, so the new type
  is not yet approved, and not accepted.
- **A new permission does not approve a type by itself** (review of #254, the maintainer's
  decision). 0076 §11 records a new permission `active` at once, and so does this.
  - **When it holds:** the new permission would be the **first** active approval of its own
    module's scope type, while **preserved management** exists at it. Preserved management is an
    unrevoked, unexpired grant of either management permission, or an assignment of a role listing
    one; archived roles, deactivated Accounts, and relationship grants count, since unarchiving or
    reactivating would revive them. Approving the type would revive that management with no review
    item at all.
  - **What it does:** the startup comparison records the new permission `active`, with that type
    **held as a pending expansion** of it (`permission.registered`, then
    `permission.declaration.expanded`).
  - **How it is approved:** only by accepting the expansion, which shows the restored management
    (below) and records it.
  - **What it does not hold:** a type another active record of the module approves, and a type no
    preserved management sits at. The latter is genuinely new, even while a waiting record
    approves it: approving it restores nothing.
  - **Order and restarts:** it is decided against every existing record as the same comparison
    leaves it. Several new permissions are decided alike, whatever their order. A type whose only
    active approver narrows away from it, or goes dormant, in the same start is held (fail closed).
    That suspends management that worked before the start: a module that moves a type from one
    permission to a new one in one release leaves management at the type inert until the expansion
    is accepted.
  - **Later:** a held type stays pending on every later start, as any active record's expansion does
    (0076 §11). It stays pending after the module is removed and returned, so reactivating the
    returned permission restores nothing there. A later declaration change is an ordinary expansion
    or narrowing of the record.
  - **No other path:** an ordinary start never approves a pending type, so neither a new permission
    nor a startup restores management that needs the operator's review.
- **Ownership:** a scope type belongs to its namespace, and only that module may declare it (manifest
  validation refuses any other, `MANIFEST_SCOPE_TYPE_FOREIGN_NAMESPACE`), and only that module's
  records review it. A permission of another module that accepts
  it (a dependency's type, allowed by the manifest) does not review it.
- **Preserved authorization:** scoped management grants and assignments are never deleted. They are
  inert while their type is not accepted, and count again, unchanged, once it is. Each remains an
  exact source at an exact scope; its coverage is asked of the module afresh each time it is used.

**The restored management is shown, and recorded** (review of #254). One reviewed permission may
approve its module's type, starting fresh included (the maintainer's choice). Because that restores
Core management the permission's own impact does not count, the decision's consequence is computed
apart: the types the planned records newly make acceptable, against the records as they stand, and
the live management sources there (`management-restoration.ts`):
- **What is counted:** the types newly accepted; `roles.assign` and `grants.manage` sources by kind
  (explicit grants, role assignments); distinct Accounts that regain **delegable** management;
  relationship grants apart, with the Accounts that regain management **only** so (never delegable,
  0091 §4); and what stays ineffective (assignments of archived roles, deactivated Accounts). Ended
  sources (revoked, expired) are left out, as 0093 leaves them. Deduplicated across types,
  permissions, and every item one operation changes; a type another active record already approves
  adds nothing.
- **Judged with the installed modules' types,** enabled or not: management at a disabled module's
  types is counted, since it takes effect once the module is enabled, with no further review.
- **Shown** in 0093's review facts for each item (`managementRestored`, counts only: never an Account,
  a scope, or a type) and in each host command's preview and dry run, beside the permission's own
  holders. The host command says plainly that starting fresh does **not** discard this management.
- **Recorded** by a new action, `permission.management.restored` (action version 1), once per
  successful host operation that newly accepts a type, beside its per-permission records with the
  same correlation id: the operation and the counts above.
  - **In its transaction:** if the record cannot be written, the whole operation rolls back, its
    purge included (tested by injecting that one refusal).
  - **Never by a dry run.**
  - **Nothing else changes:** no existing action or field changes meaning, and no migration is
    needed. The database attributes those operations' record changes by their per-permission
    records, which are unchanged, and a held permission's insert by `permission.registered`.
  - **The release before reads it:** its protection check, sealer, and verifier accept the chain
    this release writes, the new action and held records included
    (`core/tests/earlier-release-management-restored.integration.ts`, run against its build).
- **Exact:** the host command computes it inside its own transaction, under the record table's lock,
  from the planned records. Starting fresh removes only the started permission's own roles and grants,
  never a management permission's, so what is planned is what the commit restores.

**One rule, everywhere.** It is decided in the shared implication code (`holders.ts`,
`managementScopeTypes`, and `acceptsScopeType`'s installed owners), from the running modules'
declared types and the installed modules' types (composed once at the API's start) and the reviewed
types (read with every decision):
- **the evaluator** (decisions, holdings, and 0092's explanations) reads the reviewed types in the same
  statement as the rest of a decision's facts, so a host recovery takes effect at once;
- **the grant store and the role store** check them in their own transaction, under the permission
  record table's lock that 0091 §5 already takes (`scope-types.ts`): creating a scoped role, adding
  a permission to one, changing a role's scope type, granting, and every change that gives (assigning,
  extending or reviving an assignment or a grant, and unarchiving);
- **0093's review counts** and **the host command's** expansion count judge them on the records as
  they stand. The host command counts with every **installed** module's declared types, enabled or
  not: it cannot know which will run, so its count is never smaller than the evaluator's;
- **delegation** (§4) reads only the evaluator's explanations.

Their records are unchanged, so installing a module that declares a scope type needs no review of
Core's permissions. Every other permission accepts only the scope types its approved declaration
names, as before. `roles.manage` and `access.inspect` stay unscoped only.

### 4. Coverage

A delegator's source at scope `P` covers a target at scope `S` when it is unscoped, when `P` equals
`S`, or when the directory of `S`'s type confirms `S` lies within `P` (§2). An unscoped target is
covered only by an unscoped source.

**One coverage definition** decides every use of coverage: the gate's admission, listings, a change by
id, granting, and revoking. Decisions confirm it scope by scope (`contains`). Listings, from the
delegate's side, enumerate candidates (`within`, §5) and confirm each the same way (`contains`), so
nothing is listed that a change by id would refuse. It is built on the evaluator's explanations, counting only **delegable**
sources (0091 §4): a relationship grant of a management permission is never authority to manage. The
delegator's **reach** with a management permission is read off one explanation at every scope their
sources carry (`explainEveryScopeMany`): everywhere from an unscoped delegable source, at these scopes
from scoped ones only, or nowhere.

**How a change is checked** (granting and revoking, 0076 §6):
1. **Read the candidates.** The delegator's sources of the management permission and of every
   permission the change yields are read at once. For each permission, the scopes of its own
   delegable sources other than `S` are its candidate parents, so management is judged exactly as
   the reach that admitted the delegator and filtered their listings.
2. **No directory for the plain answers.** An unscoped source, or a source at `S` itself, covers
   without the directory: only other scopes are ever asked about, and each question once per
   request.
3. **Confirm the parents.** Candidates of a type the child's owner cannot claim (§2) are dropped
   first. Up to 15 of the rest are asked together, under the request's deadline. With more than 15,
   none is asked for that permission, and it is decided by unscoped and equal sources alone: never
   more than they give, never less, and never depending on which 15 were chosen.
4. **Decide as before.** The evaluator explains each permission at `S` and its confirmed parents, and
   0076 §6's rules decide exactly as before:
   - **Management:** held from a delegable source, unscoped or at a covering scope.
   - **Every yielded permission:** held at a covering scope, lasting long enough.
   - **An administrative permission:** held unscoped only (`administrative-scoped`), so administrative
     authority is never handed on from a scoped source.
   - **Revoking administrative access:** needs that access unscoped (peer or higher).

`contains` runs before the store's own transaction: a reorganisation committing in between is decided
by what the module answered.

### 5. A scoped delegate sees and changes only what they cover

The grant and role-assignment routes admit anyone whose reach with the management permission is not
empty: held from a delegable source, unscoped or at a scope. Their gate decides it through
`requirePermission`'s `decide` hook (0094 §2), keeps the reach for the handler, and the rules above
then decide each change. 0094's `in-handler` guard is for module routes, and does not apply to these
routes.
- **Listings** of a person's grants or assignments show only those at a scope the delegate's
  management source covers. The covered scopes are resolved **before** the page is read, then the
  query filters by them, so a page, its size, and its cursor hold only covered rows (there are no
  totals). An unscoped holder sees everything, as before. A person with nothing the delegate covers
  looks exactly like a person with nothing.

  **Hidden authorization never changes what a delegate is shown** (review of #254, the maintainer's
  decision). The covered scopes are computed from the delegate's own authorized scopes and the
  directories alone, before anything about the person listed is read. Nothing is ever enumerated or
  confirmed from the person's holdings. They are:
  - **the delegate's own scopes:** exact coverage, which a flat type (no `contains`) is limited to;
  - **everything the hierarchical directories list strictly within them and confirm**, for each
    type whose owner may claim the delegate's types (§2):
    - **Enumerated** by §1's `within`. A type for which more than 15 of the delegate's scopes are
      claimable parents is not enumerated, exactly as a change by id asks no question then (§4).
    - **Confirmed** (final review of #254, the maintainer's decision): each enumerated relationship,
      a parent and a scope `within` listed under it, is asked of the **same directory's `contains`**
      before the scope counts.
      - **Budget:** under the request's one budget of 64 questions and its deadline, reusing any
        answer the request already has.
      - **No questions for:** a delegate's own scopes (covered exactly), and unscoped coverage.
      - **One question per pair:** a scope enumerated under two parents is two questions, so the
        limit is on questions, not distinct scopes.
      - **Only an explicit `true` confirms.**

    So a listing shows exactly what a change by id accepts: `within` proposes, `contains` decides.

  **Or coverage is unavailable.** It is unavailable, and the listing answers
  `503 {"code":"SCOPE_COVERAGE_UNAVAILABLE"}` (`Cache-Control: no-store`), never part of a page,
  when the coverage cannot all be known and confirmed:
  - a hierarchical directory that may claim the delegate's scopes provides no `within`;
  - it needs more than the 32 pages;
  - a page is malformed, fails, or times out;
  - `within` and `contains` disagree: `contains` refuses a relationship `within` listed;
  - a confirmation is malformed, fails, or times out;
  - confirming needs more questions than the budget allows (refused before any is asked).

  The answer depends only on the delegate's coverage and the directories' availability, so it is the
  same whoever is listed, an Account that does not exist included, with identical status, body, and
  headers. A listing refused this way is not recorded, as a refused listing never is.

  **It can be persistent.** A hierarchical directory without `within`, or a coverage past the page or
  question budget, answers `503` on every request until the module or the delegate's scopes change.
  A future Settings UI should explain that and what would change it, rather than retry
  indefinitely. The limits are not raised to avoid it. Confirming many relationships in one call (a
  batched containment contract) is a possible future improvement (#256), not part of this decision.
- **A change by id** to a grant or assignment outside their coverage (revoke, expiry) answers `404`,
  exactly as for one that does not exist: the same status, body, and headers. Coverage is decided
  **before** anything that could tell them apart, such as a suspended permission's `409` or a
  `not-peer` refusal naming a permission.
- **Both attempts are recorded as refused** (the maintainer's choice), on the boundary recorder's
  path, after the response, so neither changes what the delegate sees:
  - **outside coverage:** `not-permitted`, with the target's id and its Account, as for any refusal of
    that action (0091). Never its scope;
  - **no such target** (none with that id, revoked, or, for grants, a relationship grant):
    `target-not-found`, with **no** target, Account, or permission, so the record never claims that
    something exists. Every caller's, unscoped administrators' included, so repeated probing is
    visible to an auditor whoever probes.

  A record that cannot be taken never changes the response: the route answers the same `404`.
- **A refusal at a gate claims no target** (review of #254, the maintainer's choice). A refusal before
  the route has read anything (the grant, role, and assignment gates; the inspector's gate; the
  keep-dormant gate) is recorded without a `targetId`: whether the id the caller named exists is not
  established. The inspector's and keep-dormant refusals still name the Account or permission the
  attempt was about, as its subject or permission. A refusal after the route has read the target
  keeps its id. Responses are unchanged.
- **Every role definition stays visible** (the maintainer's choice). Listing and reading roles needs
  `roles.manage`, or `roles.assign` held anywhere from a delegable source, and shows every role:
  - Roles are authorization metadata (a name, a description, a scope type, permissions), not scoped
    resource data.
  - A role's response carries no assignment, Account, or count of either, so a scoped assigner learns
    nothing about who holds a role, in or out of their coverage.
  - Seeing a role is not being able to assign it: every assignment is still decided by §4, with its
    expiry, peer, and implication rules.
  - A later Settings page may filter or disable the roles a delegate cannot assign, for ease of use.
    That is presentation; the server's decision stays the only authority.
- **Creating, editing, archiving, and unarchiving roles** stay `roles.manage`, unscoped: a scoped
  source never edits a definition.

### 6. Scoped direct grants over HTTP (amends 0091 §3)

`POST /api/v1/grants` takes an optional `scope`, under 0094 §4's strict resource-scope rule: exactly a
valid scope, with a non-empty identifier, and at most **200 characters**, which is what a security
audit record holds (`400 INVALID_REQUEST` otherwise). The permission's approved declaration must
accept its type, or §3 applies. The grant store itself refuses one it does not
(`AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED`, answered `400`), whoever calls it, as the role store does
for roles. Equal grants are the same grant only at the same scope (0076 §4). Relationship grants
remain unreachable over HTTP.

`POST /api/v1/role-assignments` takes its `scope` under the same rule (`400
ROLE_ASSIGNMENT_SCOPE_INVALID`), and the role store refuses a scope longer than 200 characters too:
before this, one of 201 to 256 characters failed its audit record and answered `503`.

### 7. Labels in explanations (amends 0092 §5)

Effective access and explanations (0092) show each source's and near miss's scope:
- **to the Account itself**, as stored, with its label when the module shows one to them;
- **to an inspector**, `{ "label": "Youth" }` when the owning module shows it to the inspector, and
  `{ "hidden": true }` otherwise.

**Bound to the viewer.** Each label is asked with the viewer's principal and 0094's request-bound
`check`, `require`, and `filter` bound to the viewer, never to the Account being inspected.

**Four outcomes, one face.** The API tells apart, for each scope, internally only:
- `shown`: the owning module shows it to the viewer;
- `hidden`: the module answered that the viewer may not know it;
- `missing`: no running module provides a directory for its type;
- `unavailable`: the directory failed, timed out, answered malformed, or was not asked (past the 100
  per type).

Only `shown` leaves the API. Every other outcome reaches an inspector as `{ "hidden": true }`, never
as the scope's id, and the Account itself sees its own id as stored (0092), without a label. Labels
are never read by a decision: containment (§2) and labels are separate questions, asked separately.

Labels are asked once per scope type and per answer. For an inspector, they are resolved **after**
0092's record is written and before the answer is sent. A directory failure only hides a label: it
never fails the answer. **An inspector's explanation still takes no scope**
(`ACCESS_INSPECTION_SCOPE_NOT_ALLOWED`): an inspector never learns raw scope ids. Asking about an
arbitrary scope waits for a design that neither reveals nor confirms them (the maintainer's choice).
0093's review stays label-free.

### 8. The template's worked example

`templates/module` adds boards with a parent (module migration `0003_boards`) and a directory for
`example.board`:
- **Labels:** a board's name, shown when the viewer holds `example.notes.read` there or at a board
  above it, unscoped included.
- **Containment:** a board lies within every board above it, up to 16 levels.

### 9. Concurrency and transaction boundaries

A change is decided, then written, as 0091 already does: the evaluator's explanations and the
directory's answers are read **before** the store's transaction, and are not read again inside it.
- **What the store re-checks, in its transaction**, under the permission record table's lock (0091
  §5): that no permission the change gives is suspended, and that the permission accepts the scope's
  type, including §3's reviewed types for the management permissions. A concurrent startup
  comparison or host recovery is therefore ordered before or after the write, never interleaved.
- **What the host commands compute inside theirs:** the management a recovery restores (§3) is read in
  the operation's own transaction, under the same lock, from its planned records: exact.
- **What it does not re-check:**
  - **The delegator's own sources.** A revocation or expiry of the delegator's management, or of what
    they hand on, that commits between the decision and the write does not stop that write (as in
    0091).
  - **The module's containment.** A reorganisation in the module that commits between its answer and
    the write is decided by the answer it gave. Core cannot lock a module's data, and the module's
    transaction is not Core's.
  - **A listing's covered scopes** are resolved before its page is read: a grant written in between
    at a scope not yet judged is simply not on that page, and a reorganisation between `within`'s
    pages may show a scope on one side of it.
- **Consequence:** each of these windows is a single request wide, and none widens what the delegator
  held when the decision was made: the write is exactly what was decided. An administrator who
  revokes a delegator, or reorganises a module, sees the result from the next request on.
- **The record and the change commit together** (0080 §2) for every successful write. Refused
  attempts are best-effort boundary records, written after the response.

### 10. Compatibility

- **No manifest version, migration, or stored data.** `context.scopes` is optional, and present only
  for a module that declares scope types.
- **Rolling back to the release before** leaves any scoped grant or assignment in place:
  - That release's evaluator still decides them, since 0090 already matches scopes.
  - A scoped source of a management permission stops counting: that release's records accept no scope
    type for them.
  - Scoped delegates can no longer act. Nothing is widened.
- **Unscoped management, and every unscoped grant and assignment, behave as before.** One answer
  changes: someone who holds a management permission only through a relationship grant, or a device,
  is now refused at the gate (`403 AUTHORIZATION_DENIED`, recorded as a refused attempt) instead of by
  the rule after it (`403 AUTHORIZATION_DELEGATION_REFUSED`). Neither could ever change anything,
  but both could list a person's grants and assignments, which no rule checked; now they cannot.

## Consequences

- **An administrator can make someone a manager of one part of the church**, within a module's
  scopes, and that person can hand on only what they hold there, for no longer than they hold it, and
  never administrative authority.
- **Explanations say "Youth" instead of "a scope you can't view"** to someone the owning module lets
  see it.
- **A module's return waits for review for scoped management too:** reinstalling a module never
  revives management at its scopes until its permissions are reviewed.
- **Every decision reads the reviewed scope types** in its one facts statement: a small aggregate over
  the permission record table, which holds one row per permission.
- **Module code now runs inside authorization decisions** (containment) and explanations (labels),
  bounded, contained, and failing closed. A slow or broken directory refuses delegations at the scopes
  it owns, and hides their labels; it never grants.
- **Limits:**
  - Core cannot verify a module's containment or labels: that is the trusted-module boundary.
  - Containment is checked when the delegation is made, and not again; the windows of §9 are not
    closed by a transaction spanning Core and the module.
  - At most 15 candidate parents per change; beyond that, only equal and unscoped sources cover.
  - A listing enumerates at most 32 `within` pages, at least one for each of the delegate's scopes a
    hierarchical directory may claim (review of #254), and confirms at most 64 enumerated
    relationships, one question each. So a scoped delegate's listing reaches at most 64 enumerated
    (parent, scope) pairs below their own scopes. Past either, or for a hierarchical directory
    without `within`, the listing's coverage is unavailable (`503`), whoever is listed, and it stays
    so until the module or the delegate's scopes change.
  - Nothing is listed that the module's own `contains` refuses: a `within` that over-reports makes
    the listing unavailable (tested). Core cannot tell when `within` under-reports: a scope it
    omits is simply not listed, though a change by id there is still decided by `contains`.
    Completeness is the module's contract.
  - One module's hierarchical directory without `within` makes the listings of managers whose scopes
    it may claim unavailable, the managers of a module it depends on included. Refusing `contains`
    without `within` at registration would prevent that; it is left as the maintainer's choice
    (`within` stays optional).
  - **Rolling back is audit-compatible, not security-equivalent.** The release before this one reads
    the records this release wrote, and seals and verifies them
    (`core/tests/earlier-release-management-restored.integration.ts`), and its start leaves a held
    type pending. That proves the audit survives, not the authorization. It has neither the hold, nor
    the owner rule, nor confirmed listings, and never writes `permission.management.restored`. A
    permission it records first approves its declaration whole, a grant at an ownerless type
    counts again under it, and its listings are its own. Operators assess scoped authorization and
    the module inventory before rolling back (`deploy/README.md`).
  - A change by id outside coverage answers as a missing one, but the directory's round trip can
    make it slower than a missing one: a timing difference, not a different answer.
  - A directory call that times out is abandoned, not cancelled. It keeps running in the module, and
    may hold its database connection, until it ends.
  - Inspectors cannot yet ask about a scope.

## Alternatives

- **Write the management permissions' scope types into their records.** Rejected by the maintainer:
  every module install would wait for 0093's host-only expansion review.
- **Let a scoped delegate see everything, labelled, or list unscoped only.** Rejected by the
  maintainer for answering as missing outside coverage.
- **Give a label function only the viewer.** Rejected: the module would re-implement Core's decision
  to tell whether the viewer may know a scope.
- **Store a hierarchy in Core.** Rejected by 0076 §6: the owning module's data is the only truth.
