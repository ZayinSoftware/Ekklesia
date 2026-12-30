# 0097: Settings manages access through the existing authorization routes; the platform owner gets an administrative Account directory, managers and inspectors find one Account by its exact sign-in email, recorded and rate-limited, and Account status stays with the host operator

- Status: **Accepted.** Accepted by the maintainer on 2026-11-25, on the reviewed design at
  `e3e014d` (PR #262), with four clarifications now part of it:
  - **Approved and accepted scope types:** the catalog tells the scope types in a permission's
    approved declaration apart from those Core accepts now (§7);
  - **Staged availability:** a destination appears only once it is authorized **and** its page has
    shipped (§15);
  - **No unintended global access:** Everywhere is never substituted for a scope that cannot be
    chosen (§8);
  - **Option-safe host commands** (§12).
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  §2: reading the Account list also records which Accounts it returned.

  The design is accepted; nothing in it is built yet. Task 19 is complete only when 19a–19d are each
  reviewed and merged (§15).
- Cross-reference (2026-11-26): §5's deferred in-product Account status is taken up by the
  maintainer's Governance & Recovery decision (Stage 2 plan
  [D7](../../development/stage-2-implementation-plan.md#d7-governance-and-recovery), tasks 21a and
  26c). This ADR stands unchanged until that design's ADR is accepted.
- **Implemented** (2026-11-29): 19a merged as `f1d937f` (PR #264), 19b as `5ea0025` (PR #265), 19c
  as `71add77` (PR #268), and 19d as `3c9e405` (PR #293, reviewed at `21930f5`); #267 is complete (PR
  #290, `c3ded5d`). **Task 19 is complete.** The design's presentation revision and 19d's decisions,
  accepted in its review, are recorded in the design companion. This ADR's decisions are unchanged.
- Cross-reference (2026-11-27): [0100](0100-exact-account-identifiers.md) (Accepted, #273, merged as
  `3cb1294`) keeps plain Account identifiers in its routes and Settings paths as today, and carries
  every other one in a separate encoded namespace (step 273c; not implemented yet). §5's
  command-safety rule is unchanged, and the Dashboard offers no encoded command. This ADR's text is
  unchanged.
- Date: 2026-11-25. The maintainer decided every question, in two rounds of questions and three
  reviews of #262. The decisions are D1–D16 of the design's §15, recorded below:
  - **Directory:** Settings → Accounts is owner-only until task 21. It is an administrative Account
    directory, behind one swappable gate, and its reads are recorded and rate-limited (§2).
  - **Lookup:** managers **and inspectors** resolve one Account by its exact sign-in email. It is
    explicit and minimal, recorded before it is answered, and rate-limited (§3).
  - **Names:** display names come only through `core.accounts.display-names.read` (§4).
  - **Account status:** deactivation and reactivation stay host-only, with
    [0088](0088-account-status-and-account-information.md) §3 in full (§5). An earlier choice of
    owner-only HTTP deactivation was withdrawn: the runtime role gets no way to change status, even
    through a narrowly defined database function.
  - **Read routes approved for 19a:** a permission catalog (§7), operation-specific scope choices and
    scope labels in management lists (§8), Settings visibility by reach (§9), and the permission
    named in route-level denials (§10).
  - **Doctor and System:** Doctor reports the permission review as information (§11), and the System
    page gains only a review card (§11).
  - **Deferred:** listings by role or scope, role templates, and one-scope labels for deep links
    (§14).
- Design: [Settings → Accounts, Roles & Access, and Your access](0097-settings-accounts-and-access-design.md),
  this ADR's companion (not an ADR). It covers the pages, wireframes, journeys, layouts, the
  authorization and API matrix, privacy, and testing.
- Implements, as a design: [0076](0076-roles-grants-and-effective-authorization.md) slice 6, the
  Settings → Roles & Access UI. Also the work carried from task 17c (0093: Doctor's informational
  diagnostics, and navigation to the review), and from task 18b (0095: admission by reach, and
  actionable coverage failures).
- **Amends:**
  - **[0080](0080-security-audit.md) §3:** it defines `account.lookup` and `account.directory.read`
    (§2, §3).
  - **[0092](0092-effective-access-and-inspection.md) §8:** a route-level `403 AUTHORIZATION_DENIED`
    names its gate's permission (§10), as 0076 §8 intended. Delegation refusals are unchanged.
  - **[0095](0095-scope-directory-and-scoped-delegation.md) §5 and §7:** assignment and grant
    listings carry scope labels resolved for the viewer, and a scope-choice route reuses §5's
    coverage (§8).
  - **[0061](0061-settings-hierarchy-and-module-settings-routes.md)'s Settings response:** it lists
    the new sections, and the Roles & Access views, by effective authorization and reach (§9).
  - **The reserved names of [0057](0057-dashboard-urls-are-host-owned-routes.md) and 0061:**
    `accounts` and `access` become platform Settings sections (§1).
  - **[0062](0062-account-area-and-synced-appearance-preferences.md)'s personal pages:** Your access
    (`/account/access`).
- **Narrows, for Core's own Settings only,** [0075](0075-account-contracts-for-modules.md) §2's "not
  a directory". 0075 §2 is about what **modules** may read: module contracts, the Module SDK, and the
  Module Database ABI are unchanged.
- **Leaves [0088](0088-account-status-and-account-information.md) unchanged**, §3 included. No HTTP
  route, and no database function the runtime role can call, changes an Account's status.
- **Preserves:**
  - [0074](0074-account-and-person-boundary.md)'s Account and Person boundary;
  - 0089 and 0093's host-only recovery and expansion acceptance;
  - 0092 §5 and 0095 §7's deferral of an inspector's scoped explanations;
  - the transitional platform-owner bypass (0090 §3).
- Builds on [0091](0091-authorization-administration-and-delegation-rules.md),
  [0092](0092-effective-access-and-inspection.md), [0093](0093-permission-review.md), and
  [0095](0095-scope-directory-and-scoped-delegation.md). Everything in them stands.

## Context

Tasks 14 to 18 built the authorization model and its HTTP routes:
- roles and their assignments (0087, 0091);
- direct grants, unscoped or at a scope (0091, 0095);
- an Account's own effective access, and an inspector's view of anyone's (0092);
- the review of suspended and expanded permissions (0093);
- scoped delegation, with coverage confirmed by each module's scope directory (0095).

None of it has a page. Task 19 is the Settings UI for it: DESIGN.md §9's "Users / Accounts" and
"Roles & Access", and §10's human-readable access.

The routes need things they cannot give:
- **a way to choose an Account.** Every management and inspection route takes an Account identifier,
  and nothing gives one out. 0075 §2 deliberately built no directory;
- **a way to choose a permission and a scope** by name;
- **a way to know which pages to show.** The Settings response decides by unscoped permissions only.

The maintainer first chose owner-only HTTP deactivation. That conflicts with 0088 §3: the runtime
role, which modules share, holds `SELECT` only on the status table. A route runs as that role, so it
would need a write path the role can reach, even if only a narrow definer function. Then SQL as the
runtime role could deactivate Accounts. The maintainer kept 0088 §3 in full instead (§5).

## Decision

### 1. Settings uses the routes that exist, adds read routes, and adds three destinations

The pages call the existing role, assignment, grant, access, inspection, and review routes under
their existing rules, plus the read routes below. No authorization or delegation rule changes. The
server stays the only authority: the UI hides or disables only for ease of use, and every route
decides again.

**Destinations.** Accounts and Roles & Access sit after Branding, inside the host-owned Settings
navigation:

| Path | Page | Who sees it |
| --- | --- | --- |
| `/settings/accounts`, `/settings/accounts/<id>` | **Accounts**: the administrative directory, and one Account's details | the directory gate (§2): the platform owner until task 21 |
| `/settings/access`, and pages beneath it | **Roles & Access**: find an Account, its access, roles, and the permission review | as the Settings response says (§9) |
| `/account/access` | **Your access**, in the account area | every signed-in Account |

**Reserved names.** `accounts` and `access` join `RESERVED_SETTINGS_NAMES`.
- **This is breaking** for an installation with a module of either id: Core refuses that module at
  startup, as for any reserved id.
- **No known module uses either.** Signage is `signage`, and the template is `example`.
- **Notices:** the release notes and the upgrade notes must say it.
- `access` under `/account/` needs no reservation.

**New routes,** all read-only. None writes an Account, its status, or any authorization:

| Route | Section |
| --- | --- |
| `POST /api/v1/accounts/directory`, `GET /api/v1/accounts/:userId` | §2 |
| `POST /api/v1/accounts/lookup` | §3 |
| `POST /api/v1/accounts/display-names` | §4 |
| `GET /api/v1/permissions` | §7 |
| `GET /api/v1/scope-choices` | §8 |

**Existing responses that change, additively only:**
- the assignment and grant listings, which gain labels (§8);
- `GET /api/v1/dashboard/settings` (§9);
- route-level `403 AUTHORIZATION_DENIED` (§10).

### 2. The platform owner has an administrative Account directory

| Route | Answers |
| --- | --- |
| `POST /api/v1/accounts/directory` | one page of Accounts, optionally searched and filtered |
| `GET /api/v1/accounts/:userId` | one Account's details, or `404 ACCOUNT_NOT_FOUND` |

**Accounts, not people.** These are login identities (0074): an Account may belong to no Person, and a
Person may have no Account.
- **What it shows:** only 0074's Account data. No Person data at all: no legal name, phone, address,
  household, group, membership, or photo.
- **No Person link.**
- **Words:** the pages say "Accounts" and "sign in", never "members" or "people".

**Who may use it, and how that changes later.**
- **Now:** the platform owner only, through the bypass, the same as General, Branding, and System. No
  new permission.
- **Later:** task 21 brings the delegable Settings permissions (0077). The change is a gate swap:
  - **One constant in `apps/api`** names the directory's authority, today `"platform-owner"`. It
    has the same shape as `SECTION_ACCESS`. Task 21 replaces the value. Settings lists `accounts`
    (§9) by the same constant.
  - **The Account service** (`core/src/account/`) takes no authority: it reads, and the route
    decides who may ask.
  - **The pages never ask whether the viewer is an owner.** They show what the Settings response and
    the routes return, and their copy never names who may use them.
  - **The responses carry nothing about the viewer.** `platformOwner` is a fact about the Account
    listed.

**The request.**
- **The directory's body:** JSON, never a query string:
  - `query`: optional, 2 to 100 characters, trimmed. It matches anywhere in the display name or the
    sign-in email, ignoring case;
  - `status`: `all` (the default), `active`, or `deactivated`;
  - `cursor` and `limit`: `limit` is at most 100, and 50 by default. The cursor is opaque. There are
    no totals.
- **Searches are explicit:** the page asks when Search is pressed or Enter is typed, never while
  typing, because each request is recorded and limited.
- **This is the owner's tool, so its search is partial.** The managers' lookup is exact only (§3).

**Each Account** is returned as:
- `id`;
- `displayName`;
- `email`, its one sign-in email;
- `emailVerified`;
- `status`: `active` or `deactivated`;
- `platformOwner`;
- `createdAt`.

The single read adds `onlyActivePlatformOwner`. The order is display name, then identifier, both
ignoring case.

**Never returned:** sign-in methods, sessions, preferences, a Person, or any authorization data.

**The order of checks,** for both routes:
1. **Cross-site:** `403 CROSS_SITE_REQUEST_REFUSED`.
2. **For the `POST`:** the trusted `Origin`, then the body limit.
3. **An authenticated Account:** otherwise `403 AUTHORIZATION_DENIED`. No record, and not counted.
4. **The directory limit** (below). Over it: `429 ACCOUNT_DIRECTORY_RATE_LIMITED`, with
   `Retry-After`.
5. **The gate:** otherwise `403 AUTHORIZATION_DENIED`, recorded as refused `not-permitted`, with no
   target.
6. **The body:** a malformed one is `400 INVALID_REQUEST`. It reaches here, so it counts, but writes
   no record.
7. **The read:** if it fails, a sanitized `503 ACCOUNT_DIRECTORY_FAILED`, and no record.
8. **The record,** before any Account data or a `404` is returned. If it cannot be written:
   `503 ACCOUNT_DIRECTORY_NOT_RECORDED`, and nothing is returned.
9. **The answer,** `no-store`.

Steps 1 to 3 are neither recorded nor counted.

**The directory limit,** per acting Account, shared by all its sessions, and separate from the
lookup's:
- **120 admitted requests** in any rolling 10 minutes, and **1,000** in any rolling 24 hours;
- the list and detail routes share it;
- a limited request is not counted, and nothing is read for it;
- **at most one `rate-limited` record** per Account in any rolling hour.

**Audit writes per acting Account:** at most **121** in any 10 minutes, and **1,024** in any 24
hours.

**What the bounds promise.** They bound the records each request causes, counted when that request is
admitted or refused. They are not a promise about when each record's database write completes:
- **A success's record** is written before the answer.
- **A refusal's record** goes through the boundary recorder after the response (0095 §5), so a slow
  write can commit later. It still counts toward the request that caused it.

**The audit action `account.directory.read`.** Its category is `account`, its retention
`administrative`, and its `actionVersion` 1:

| Field | List succeeded | Detail succeeded | Refused at the gate | Refused by the limit |
| --- | --- | --- | --- | --- |
| actor | the acting Account | the acting Account | the acting Account | the acting Account |
| subject, target | none | the Account read, when found; none when not found | none | none |
| metadata | `operation: "list"`; `searched` (boolean); `statusFiltered` (boolean); `returned` (count) | `operation: "detail"`; `found` (boolean) | none | none |
| reason code | — | — | `not-permitted` | `rate-limited` |

- **Never recorded:** search text, email addresses, display names, or the Accounts a list returned.
- **The one identifier recorded** is the detail read's subject. The request names it by opaque id in
  its own path, so recording it reveals no address. It is what makes an owner's reading of an
  Account's email accountable. (Unlike the lookup's, §3: there, a found id would record which
  address was searched.)

### 3. Managers and inspectors resolve one Account by its exact sign-in email

`POST /api/v1/accounts/lookup`, with the body `{ "email": "..." }`.

**Who may use it:**
- an Account with **effective reach** with `core.authorization.roles.assign` or
  `core.authorization.grants.manage`: held from a delegable source, unscoped or at a scope, as 0095
  §5 admits to the listings. A relationship grant never counts;
- a holder of `core.authorization.access.inspect` (D8);
- the platform owner, through the bypass.

Everyone has the same record, limits, answer, name rule, and status disclosure. **A lookup never
inspects:** inspecting stays a separate, deliberate, recorded request (0092).

**Exactly one address, and nothing else:**
- **Matching:** identity's own normalization (trim, then lowercase, as `accountIdForEmail` and Better
  Auth do), then an exact comparison. One shared function, so the lookup and sign-in cannot drift
  apart.
- **No partial matching:** no substring, prefix, wildcard, or pattern. `%`, `_`, and `*` are ordinary
  characters.
- **One address:** the body is exactly `{ "email" }`, one string of at most 254 characters, shaped as
  identity accepts an address. No array, no second key, no batch.
- **An explicit submission:** the page asks only when Find is pressed. There is no search while typing,
  no autocomplete, and no suggestions.

**The minimum answer.** Always `200`, `no-store`:
- **no Account:** `{ "match": null }`;
- **found:** `{ "match": { "id", "status", "displayName"? } }`.
  - `status` is `active` or `deactivated`. A deactivated Account is found and marked.
  - `displayName` only when the viewer **independently** holds `core.accounts.display-names.read`.
  - Never the stored email, another address, a verification state, a creation date, a role, a
    grant, effective access, or anything else.

**The accepted privacy tradeoff (the maintainer's decision).** An authorized manager or inspector can
discover whether an exact address belongs to an Account, and whether that Account is deactivated.
- **Which addresses:** any, a scoped manager's included, inside or outside their scopes.
- **What limits it:** the address must be exact, the per-Account limits apply, and every lookup is
  recorded.
- **What it never discloses:** what the Account holds, or anything else about it.

**Finding is not authority.** A found Account is only an identifier for the existing routes:
- **every change** to it is still decided by 0091 and 0095 §4;
- **what the viewer sees** of it is still only what they cover (0095 §5), or what they deliberately
  inspect;
- **a deactivated Account** gives no authority to reactivate it, inspect it, or administer anything
  outside the viewer's coverage.

**The order of checks.** Each step runs only if the earlier ones pass:
1. **Cross-site:** `403 CROSS_SITE_REQUEST_REFUSED`.
2. **The trusted `Origin`, then the body limit.**
3. **An authenticated Account:** otherwise `403 AUTHORIZATION_DENIED`. This route writes no record for
   it, whatever other gates record, because there is no actor.

   Steps 1 to 3 are neither recorded nor counted.
4. **The lookup limit, before the gate and the lookup.** Within both windows, the request is admitted
   and counted **atomically**, before anything else happens. So every admitted request counts:
   found and not-found, a request then refused at the gate, and a malformed body.

   Over either window: `429 ACCOUNT_LOOKUP_RATE_LIMITED`, with `Retry-After`. The answer is
   identical whatever the address, nothing is looked up, and the request is not counted.
5. **The gate.** Admission as above, evaluated together with `core.accounts.display-names.read` for
   the viewer.

   A refusal is `403 AUTHORIZATION_DENIED`, recorded as refused `not-permitted`, with no target.
   It is bounded by step 4.
6. **The body:** exactly `{ "email" }`, valid as above.
   - **A body that fails here** is `400 INVALID_REQUEST`. It counts, because it was admitted, but
     writes **no** record.
   - **A request refused earlier at the gate** follows step 5's bounded recording instead.
7. **The lookup:** one indexed read of the Account and its status. If it fails, a sanitized
   `503 ACCOUNT_LOOKUP_FAILED`, and no record.
8. **The record,** before any result is disclosed. If it cannot be written:
   `503 ACCOUNT_LOOKUP_NOT_RECORDED`. The read may already have happened, but its result is
   withheld.
9. **The answer.**

**The lookup limit,** per acting Account, shared by all its sessions:
- **20 admitted requests** in any rolling 10 minutes, and **100** in any rolling 24 hours;
- **at most one `rate-limited` record** per Account in any rolling hour.

**Audit writes per acting Account:** at most **21** in any 10 minutes, and **124** in any 24 hours,
with the same meaning as §2's bound.

**The audit action `account.lookup`.** Its category is `account`, its retention `administrative`,
and its `actionVersion` 1:

| Field | Succeeded | Refused at the gate | Refused by the limit |
| --- | --- | --- | --- |
| actor | the acting Account | the acting Account | the acting Account |
| subject, target, permission | none | none | none |
| metadata | `found` (boolean) | none | none |
| reason code | — | `not-permitted` | `rate-limited` |

- **Recorded:** only the actor and `found`, with the established audit context fields. Those hold no
  address.
- **Never recorded:** the address, any part of it, a hash or other derivative of it, the found
  Account's identifier, or its display name (the maintainer's contract). Together with the time and
  the actor, a found identifier would record which address was searched.

**Both limits' counters** (`apps/api`) share one implementation, with separate state:
- **In the API process's memory**, keyed by Account identifier. Each holds admitted times and the
  time of its last `rate-limited` record. Never an address or a search text.
- **Atomic admission:** the check and the count happen in one synchronous step, with no `await`
  between them. Concurrent requests can therefore never be admitted past a limit.
- **Bounded storage:** at most the 24-hour limit's worth of times per Account, plus one, for the
  Accounts that used the route in the last 24 hours.
- **Cleanup:** expired times are dropped on every access. A periodic sweep, with a timer that never
  holds the process open, removes Accounts with nothing left.
- **Restarts and processes:** a restart resets the counters, and with them the limits and the write
  bounds. Several API processes would not share them. The reference deployment runs one: a single
  `api` service in `deploy/compose.yaml`, without replicas. Every admitted lookup and directory read
  is in the audit whatever the counters say.
- **No database migration, and no distributed counter,** in task 19.

**Logs.** API log lines and error reports never carry an address, a search text, or a request body.

### 4. Account identification

- **Display names:** another Account's display name is shown only to a viewer who holds
  `core.accounts.display-names.read`. Management reach and inspection do not, by themselves, confer
  it.
- **The route:** `POST /api/v1/accounts/display-names`, with `{ "ids": [...] }`, at most 100.
  - It reuses `core/src/account/display-names.ts`'s checks: an authenticated human only, and the
    permission evaluated for the viewer, deny by default.
  - Each known identifier gets its name, a deactivated Account's included. An unknown identifier
    gets `null`.
  - Never an email or a status.
  - Not recorded, as a module's name reads are not. A refusal is `403`, not recorded.
- **Without the permission:**
  - the neutral label "An Account", the identifier's first eight characters to tell Accounts
    apart, and the whole identifier under Technical details;
  - after a lookup, the address the viewer typed. It is kept only in the page's memory, never in
    the URL, history state, browser storage, telemetry, or a log, and a reload forgets it.
- **Emails appear only:**
  - in the directory (§2);
  - in the Account's own information (`/account`);
  - as the exact address a viewer typed into the lookup.
- **No enrichment.** The assignment, grant, and inspection responses gain no Account field: no name,
  email, or status. Their only addition is a scope label (§8), which is not Account information.

### 5. Account status stays with the host operator (0088 §3 in full)

**What is kept:**
- **No HTTP route** deactivates or reactivates an Account.
- **No database function the runtime role can call** does either, however narrow.
- **The runtime role** keeps `SELECT` only on the status table.
- **SQL as the runtime role,** a module's included, cannot change any Account's status.
- **The host command** is still the only way (0088 §1). It writes as the database owner role, and
  keeps:
  - session revocation;
  - sign-in refusal at every layer (0088 §4);
  - the lifecycle events (0088 §5);
  - its transactional audit records (0088 §6);
  - the last-active-platform-owner refusal, with its serialization (0088 §7).

**What the directory's Account page shows.** None of it is an executable Dashboard action:
- **the current status;**
- **what deactivation does:**
  - sign-in is refused, and every session ends at once;
  - its authorization records are **preserved but ineffective**, and it holds only `public`
    permissions;
  - modules are told (`core.account.deactivated`);
  - the last active platform owner cannot be deactivated;
- **what reactivation does:**
  - sign-in works again. The person signs in afresh: no session comes back;
  - it restores **only the authorization that is otherwise still valid**;
  - everything the evaluator treats as ineffective **stays ineffective**: expired and revoked
    sources, archived roles, dormant and pending-review permissions, relationship grants whose
    capability is not approved, and any other such source;
  - a grant or assignment made while it was deactivated counts if it is still valid;
  - modules are told (`core.account.reactivated`);
- **that a host operator must do it,** with the exact command (§12).

The plan's task 19 test "deactivation needs an in-product confirmation naming its consequence"
becomes: *the Account page explains deactivation and reactivation, and gives the host commands; it
has no control that performs them.*

**Account deletion** is not part of task 19.

**Deferred, to be evaluated with task 21's administrative permission model** (the maintainer's
direction). Both operations should eventually be available in the product.
- **What a future design must investigate:** a **separately privileged administrative execution
  boundary**. It must not expose Account lifecycle mutations to modules through their shared database
  role.
- **What does not establish that isolation:** creating another permission, or hiding a credential
  inside the same trusted process. Modules run in that process (0084: modules stay trusted code),
  so they could use either.

### 6. Deactivated Accounts in management

- **Viewing and removing:** a manager may view and remove a deactivated Account's preserved
  authorization only within their existing reach and coverage. Nothing about the Account widens
  either.
- **Adding:** today's contracts accept a new assignment or grant for a deactivated Account. No store,
  route, or delegation rule refuses one, and this ADR does not change that.
  - The page warns before the change: "This Account is deactivated. What you give now does nothing
    while it is deactivated. If it is reactivated, it counts then, if it is still valid."
- **Finding is not inspecting.** Finding a deactivated Account inspects nothing.

### 7. A permission catalog (D1)

`GET /api/v1/permissions`: authorization metadata, for the role editor and the grant dialog.

**Who may use it:** a holder of `core.authorization.roles.manage`, or an Account with effective reach
with `roles.assign` or `grants.manage`. The platform owner is admitted through the bypass.

**Each permission,** from the permission records and the running registry, carries:
- `id`;
- `approved`: **the approved declaration only**, as recorded: `description`, `baseline`,
  `scopeTypes`, and `implies`;
- `acceptedScopeTypes`: the scope types Core accepts for it **now**, under its existing rules (below).
  It can differ from `approved.scopeTypes` either way;
- `module`: `{ id, name }`, or `null` for Core. The name comes from the running registry's manifest,
  and is `null` when that module is not running;
- `state` (`active`, `dormant`, or `pending_review`), `registered`, and `awaitingReview` (true when
  pending review, or an expansion waits);
- `administrative`, under the current model: every `core.authorization.*` permission
  (`isAdministrativePermission`).

**Approved and accepted scope types are different facts** (ADR 0076 §2, ADR 0095 §3):
- **The rule is Core's existing one, reused:** `acceptsScopeType` (`permissions.ts`), over the same
  `ScopeTypeAcceptance` the evaluator and both stores receive.
  - **`management`:** `managementScopeTypes` of the running modules' declared types, and
    `reviewedScopeTypesOf` the records.
  - **`installed`:** the installed modules' declared types.
  - **Who computes it:** a pure function in `core/src/authorization/`, over the candidates
    `approved.scopeTypes` ∪ `management`. The API passes the sets `server.ts` already builds. Neither
    the API nor the Dashboard re-implements the rule, and nothing approves a type or changes the
    evaluator.
- **An ordinary permission** accepts a type when its approved declaration names it **and** an
  installed module owns it. A disabled or blocked module's types still count. A removed module's do
  not.
- **`roles.assign` and `grants.manage`** (`CORE_ANY_SCOPE_TYPE_PERMISSIONS`) also accept every type
  a **running** module declares, once that module's own active record has approved it (reviewed).
  These types are **never written into their approved declarations**, so `approved.scopeTypes` alone
  would understate them.
  - **Not accepted:** a disabled or blocked module's types, a removed module's types, and a returned
    module's types, until review makes its record active again.
- **Pending scope review:** a type that only a pending declaration or a waiting expansion adds is in
  neither list. `awaitingReview` says something waits.
- **The role editor and the grant dialog** use `acceptedScopeTypes`, never `approved.scopeTypes`.
  - **A role** can apply at a type every one of its permissions accepts now.
  - **A grant** can apply at a type its permission accepts now.
- **The stores still decide.** They check again in their own transaction, under the record table's
  lock (`storeAcceptsScopeType`). A type that stops counting in between answers
  `ROLE_PERMISSION_SCOPE_NOT_ACCEPTED` or `AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED`, as today.

**What it never gives:**
- **a pending declaration presented as approved.** The catalog never shows one at all: the review
  shows it (0093);
- **a holder, an Account, a count, or a scope.**

**The catalog is not authority.** Listing a permission, or a scope type it accepts, never means the
viewer may grant it there. Every change is decided by 0091's rules and 0095 §4's coverage.

**Its answers:** `no-store`, and not recorded. A refusal is `403`, and is not recorded either
(below).

### 8. Scope choices and scope labels (D2a, D2b)

**Scope choices.** `GET /api/v1/scope-choices?management=<permission>&type=<scope-type>`:
- **`management`** is exactly `core.authorization.roles.assign` or
  `core.authorization.grants.manage`, and the choices are for that operation only. One permission's
  reach never stands in for the other's.
- **`type`** is the scope type wanted: a role's scope type, or one the permission accepts now
  (`acceptedScopeTypes`, §7).
  - **Omitted:** the answer is `{ "everywhere": …, "scopes": [] }`, saying only whether the viewer's
    reach is unscoped. No coverage is computed, so this form never answers `503`. The pages use it
    for a role or permission with no scope type.
- **Who may use it:** effective reach with the named permission, from a delegable source, unscoped or
  at a scope.
- **The coverage** is 0095 §5's own computation, reused, never copied:
  - the viewer's own scopes, plus what the directories list within them;
  - each enumerated relationship confirmed by `contains`;
  - every bound unchanged: 15 parents, 32 pages, 64 questions, and the 2-second deadline;
  - **subject-independent:** the route takes no Account.

  Coverage that cannot all be known answers 0095's sanitized `503 SCOPE_COVERAGE_UNAVAILABLE`,
  identically.
- **Labels** are resolved for the viewer, after the coverage is known (0095 §7).
- **Only scopes with a shown label** are choices: `{ "everywhere": false, "scopes": [{ "scope",
  "label" }] }`.
  - **A scope whose label is hidden, missing, or unavailable** is omitted, never offered by raw
    identifier. There is no count of omitted scopes.
  - **A label failure only omits:** it never fails the answer, and never discloses anything.
- **Unscoped reach** (the platform owner's included) answers `{ "everywhere": true, "scopes": [] }`.
  The directory contract has no way to enumerate a scope type from the top.
  - **The accepted UI limitation:** an unscoped manager cannot choose a particular scope in Settings.
    The page says so plainly.
  - **Future scope discovery** for unscoped managers, such as an optional module-owned search, is
    tracked separately (#263). Task 19 adds no Module SDK contract.
- **`everywhere`** is true exactly when the viewer's reach with that management permission is
  unscoped. Only then may the pages offer Everywhere. A scoped manager is never offered it: 0095 §4
  covers an unscoped target only from an unscoped source.

**Everywhere is never a substitute** (the maintainer's requirement):
- **No broadening:** the pages never turn a wanted scope into unscoped access, by default or by
  fallback.
  - **No preselection:** no "Where" choice is preselected.
  - **When a scope cannot be chosen,** the pages say so: coverage unavailable, nothing to discover,
    or no name to show. They never offer Everywhere as the workaround.
- **Everywhere is offered only when independently available** under the existing rules: only when
  `everywhere` is true. That holds for a role or permission with a scope type, and for one with none,
  asked with `type` omitted. A scoped manager is never offered Everywhere, so they cannot assign a
  role, or give a permission, that has no scope type.
- **Choosing it is deliberate:**
  - its broader effect is stated beside it ("in every «type», not one");
  - the submit button names it ("Assign everywhere");
  - for a role or permission that has a scope type, a warning-tone notice repeats it before
    submission.
- **Every mutation is still decided on the server** (0091, 0095 §4).
- **The four situations stay distinct** in what the pages say:
  - coverage that cannot be determined (`503`);
  - scopes that cannot be discovered (unscoped reach);
  - scopes whose labels cannot be shown (omitted);
  - scopes where the viewer cannot delegate this role or permission (refused on submission).
- **A choice is not permission.** It means the viewer's management reaches there. Whether a role or
  permission can be given there is decided when the change is made (0091, 0095 §4).
- **Its answers:** `no-store`, and not recorded. A refusal is `403`, and is not recorded.

**Refusals that are not audited** (the maintainer's decision). Refusals of the permission catalog
(§7), the scope-choice route, and the display-names route (§4) are not audited:
- **Why:** these routes return metadata, choices, or names, and are not rate-limited. Recording their
  refusals would be an unbounded audit-write path.
- **What stays audited:** this removes **no** existing audit requirement. Every route that records
  its refusals today still records them, the role, assignment, grant, inspection, and review gates
  included (0091, 0092, 0095 §5).

**Scope labels in management lists.** Rows of `GET /api/v1/role-assignments` and
`GET /api/v1/grants` gain an optional `scopeLabel`.
- **When:** only for a scoped row whose owning module shows the label to the viewer.
- **After filtering:** labels are resolved after the covered rows are filtered and the page is cut,
  for that page's rows only, bound to the viewer.
- **A failure** only leaves `scopeLabel` out.
- **The rest of the row is unchanged,** `scope` included, as 0095 §5 returns it.
- **The pages never display a raw scope:** a row without a label reads "in an area whose name you
  can't see".

**Deferred (D2c):** resolving one scope's label for a module's deep link.

### 9. The Settings response decides by reach (D4)

`GET /api/v1/dashboard/settings` lists the sections as before, now with:
- `accounts`, when the directory gate (§2) admits the viewer;
- `access`, when any Roles & Access view applies;
- **an `access` object:** `findAccount`, `roles`, `editRoles`, `assignRoles`, `manageGrants`,
  `inspect`, and `review`, each a boolean. Each is decided by the same check as its route, reach
  included:
  - `findAccount`: §3's admission;
  - `roles`: the role reader;
  - `editRoles` and `review`: `roles.manage`;
  - `assignRoles`: `roles.assign` reach;
  - `manageGrants`: `grants.manage` reach;
  - `inspect`: `access.inspect`.

**The Dashboard consumes it.** It never rebuilds management authority from the viewer's own access
listing. The answer is presentation only, and every route still decides for itself.

**Authorization is not availability.** The response says what the viewer may use. The Dashboard
shows a destination only when the response authorizes it **and** the Dashboard build contains its
page (§15). A destination authorized but not yet shipped is simply absent. A typed URL to it shows the
Dashboard's ordinary not-found page, never "You don't have permission".

### 10. A denial names its gate's permission (D10; amends 0092 §8)

A route-level `403 AUTHORIZATION_DENIED` gains `permission` when:
- the route's gate is **one** established permission, a Core route's or a module route's declared
  one, and
- the refused principal is an authenticated Account.

**Unchanged:**
- **gates of more than one permission, or of the owner:** the role reader, the lookup, and the
  owner-only sections;
- **refusals inside a handler** (0094's `require`);
- **`404`s,** which stay identical for "missing" and "outside coverage";
- **`AUTHORIZATION_DELEGATION_REFUSED`,** which keeps its own `reason` and `permission`;
- **anonymous denials.**

**It never adds:** a resource's existence, a requested or resolved scope, a source, a permission
inferred from a protected target, or any policy or delegation detail.

**The Dashboard phrases it** with the viewer's own explanation of that permission
(`…/account/access/explain?permission=`, unrecorded), at most once per permission and page visit.
- **Fallback:** when the description cannot be resolved safely (the explanation fails or is
  refused, or the permission is unknown), the copy is generic.
- **No loops:** an explanation's own failure is never explained, and never retried by itself.

### 11. Doctor's review diagnostics, and the System card (D5, D6)

**Doctor's `permissions.review` check:**
- **It is information, not a warning:**
  - `pass`, whose details list each waiting item: its kind (`dormant`, `returned`, or
    `expansion`), its permission and module ids, and the first host action it allows;
  - Doctor's status contract and readiness are unchanged;
  - a module removed on purpose never makes an installation unhealthy.
- **Unreadable records** give a sanitized `skipped` result, never a `pass`.
- **Links:**
  - **with `EKKLESIA_DASHBOARD_ORIGIN` explicitly configured and valid** (ADR 0045's split-origin
    model), each line gives the absolute Settings link on that origin;
  - **otherwise,** the relative path `/settings/access/review/<permission>`. Doctor never assumes the
    identity or API origin hosts the Dashboard.
- **What it prints:** identifiers, kinds, and counts. Never a description, scope type, `implies`
  target, Account, or SQL.

**System:** only a card linking to the permission review, shown to viewers who can open System and
hold `roles.manage`, when something waits. Doctor-in-the-browser stays deferred.

### 12. Host commands are copyable text, built safely (D15)

**Where:** the directory's Account page (status) and the review (recovery) show host commands as
text, with a copy button. Nothing executes them.

**Which form:**
- **first, the reference deployment's,** as `deploy/README.md` gives it. For example:
  `docker compose run --rm migrations node core/dist/cli/account-status.js --deactivate --account
  <id>`;
- **then, under a disclosure,** a source checkout's `pnpm` form.

**Built from a fixed template** and identifiers only. An identifier must be safe both from the shell
and from being read as an option. Shell escaping alone does not stop a value beginning with `-` from
being read as a flag, by the command or by a tool in between:
- **Permission and module ids** are used only after they parse under their contract schemas. Those
  begin with a lowercase letter, and allow no shell metacharacters.
- **An Account identifier** is used only when it matches `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`: it
  begins with a letter or digit, so never with `-`, and holds no shell metacharacter.
  - **Anything else** gets no command. There is no escaped or quoted form. The page says: "Ask your
    host operator to find this Account by its sign-in email."
- **It always follows its option** in the template (`--account <id>`, `--permission <id>`), never in
  a position where a command takes options.

### 13. What the pages must never do

- **Put an email or a search text** in a URL, history state, browser storage, telemetry, or a log, or
  keep a search text after the page is left (D16). A non-sensitive status filter may stay in the URL.
- **Load an inspection automatically,** including after a lookup.
- **Retry by themselves:** `503 SCOPE_COVERAGE_UNAVAILABLE`, `…_NOT_RECORDED`, or a `429`. Each is
  explained, with a manual retry where it makes sense.
- **Show a raw scope** to an inspector, in a list, or as a choice.
- **Offer a control** that changes Account status.
- **Use a browser-native dialog** (DESIGN.md §8.1).

### 14. Deferred

- **Listings by role or scope:** holder counts, by-role Account lists, and cross-scope lists (D3).
  Management stays Account-centric, and each needs its own authorization and privacy design.
- **Role templates and any starter-role workflow** (D7), until the installer architecture is decided.
- **One-scope labels for module deep links** (D2c).
- **Scope discovery for unscoped managers** (#263).
- **In-product Account status,** behind a separately privileged boundary (§5).
- **Account deletion.**
- **A delegable directory permission,** and permission-gated General, Branding, and System (task
  21).
- **Inspectors' explanations at a scope** (0092 §5, 0095 §7).
- **Doctor-in-the-browser** and the wider System page.
- **Batched containment** for larger listings (#256).
- **Later administrative authority and permission classification (M4):**
  - classification in permission records (task 20);
  - administrative permissions and templates (task 21), and Settings gated by permission (task 22);
  - module-access authority (task 23), protected granting rules (task 24), and administrative
    recovery (task 25);
  - last-administrator safeguards (task 26);
  - the owner-path cutover (task 27).

  The protected levels of 0078 follow them.

### 15. Implementation, in four pull requests (D12)

Each is independently reviewed and merged by the maintainer before it is marked complete:
- **19a:** Core read routes and their contracts:
  - the directory, lookup, and display names, with their records and limits;
  - the catalog and scope choices;
  - listing labels;
  - the Settings response;
  - denial permissions;
  - the reserved names.
- **19b:** Your access, and Roles & Access.
- **19c:** Accounts.
- **19d:** the permission review, the System card, and Doctor.

**Every pull request leaves `main` usable and releasable** (the maintainer's requirement):

| After | Shown, when authorized | Not yet shown |
| --- | --- | --- |
| 19a | nothing new. Every existing Settings page works as before | Accounts, Roles & Access, Your access, the review, and the System card |
| 19b | Your access; Roles & Access with Find an Account, an Account's access, and roles | Accounts (and links to it); the review (and links to it: the landing count, the review card, "Open the review" in dialogs, and the catalog's and Your access's review links); the System card |
| 19c | Accounts, and the links to it ("Or browse every Account") | the review, its links, and the System card |
| 19d | the permission review, its links, the System card, and Doctor's `permissions.review` with its links | — |

- **19a is server contracts only.** It adds no page, route entry, or link. Its Settings response
  carries the new sections and flags, so 19a also updates the shell's strict response parser in the
  same pull request. That parser accepts known keys and section names only. The update accepts the
  new ones without showing anything.
- **Reserved names:** 19a reserves `accounts` and `access`. Until a page ships, the shell treats its
  path as not found.
- **Each later pull request** turns on exactly its own destinations, keyed on the server's flags. It
  never links to a page a later pull request ships.

### 16. Rolling back

- **No Core migration, and no new permission.**
- **An earlier release** has none of the routes, and its Dashboard none of the pages. The additive
  response fields simply disappear.
- **Earlier verifiers:** `account.lookup` and `account.directory.read` are service records. An
  earlier verifier checks them as part of the chain, as 0091's `grant.expiry.change` records showed.
  The implementation must show it with the earlier release's own code.
- **A module named `accounts` or `access`** that the reservation refused starts again under the
  earlier release.

## Consequences

- **Every authorization and delegation rule is unchanged.** Settings is a client of the existing
  routes, plus six read routes and three additive response changes.
- **The platform owner can see every Account's name, email, and status,** and every such read is
  recorded. Task 21 can delegate it by changing one gate.
- **A manager or inspector can confirm that an exact address has an Account, and whether it is
  deactivated.** Only with the exact address, only within the limits, and every time on the record.
- **Scoped managers choose their areas by name.** Unscoped managers cannot choose a particular scope
  in Settings until scope discovery exists (#263). The pages say so, and never substitute
  Everywhere.
- **Account status still changes only on the host.** No module, and no runtime-role SQL, can
  deactivate or reactivate anyone.
- **The audit grows by bounded amounts:** at most 21 lookup records and 121 directory records per
  Account in any 10 minutes.
- **Two names are reserved.** An installation with a module called `accounts` or `access` must
  rename or remove it before upgrading.

## Alternatives

- **In-product deactivation and reactivation for the owner.** Withdrawn by the maintainer. The route
  would run as the runtime role, which would need a write path, even as a narrow definer function.
  That gives up 0088 §3. Deferred to a separately privileged boundary (§5).
- **A directory for every manager.** Refused for now: it would show every Account's name and email
  to a scoped volunteer leader.
- **A prefix or "contains" search for managers.** Refused. It enumerates addresses a letter at a
  time.
- **Echoing the email in the lookup's answer.** Refused. The viewer typed it, and echoing it would
  put a stored address in another response.
- **Naming the found Account in the lookup's record.** Refused (the maintainer's contract). It would
  record which address was searched.
- **Counting only successful lookups, or limiting after the gate.** Refused. Misses would probe for
  free, and refused requests could write records without bound.
- **Offering hidden or unlabelled scopes by raw identifier.** Refused. It would show what a module
  hides.
- **Falling back to Everywhere** when a scope cannot be chosen, or preselecting it. Refused: it would
  silently broaden scoped access (§8).
- **Taking a permission's scope types from its approved declaration alone.** Refused. It would hide
  the management permissions' dynamic types (§7).
- **Quoting or escaping unusual identifiers into commands.** Refused. Escaping does not stop a
  leading `-` being read as an option (§12).
- **The Dashboard deciding visibility from its own access listing.** Replaced by §9: authority is
  decided on the server, once.
- **A new Doctor `info` status.** Refused. It would change Doctor's report contract for every
  consumer.
- **`GET` with the email or search text in the query string.** Refused. URLs reach history, logs,
  and `Referer`s.
