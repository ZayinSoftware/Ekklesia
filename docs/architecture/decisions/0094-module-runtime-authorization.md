# 0094: Module routes and handlers decide scoped access through Core's evaluator: scope-aware gates, request-bound check, require, and filter, held scopes for module UI, and a fail-closed guard for in-handler routes

- Status: Accepted
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built: a
  second guard asks whom an answer names, and refuses one that no saved entry covers.
- Amended by [0156](0156-modules-say-what-they-know-about-people.md) (2026-12-28), once it is built: a route, a capability and
  a file also state which kinds of information they give out.
- Date: 2026-11-24 (the split of task 18, and a runtime guard with the CI-harness check deferred,
  chosen by the maintainer). Corrected the same day after independent review of #252: the guard
  counts completed, valid operations only, detached calls are contained, and arguments are strict
  (§4, §5). Accepted by the maintainer on 2026-11-24 on the reviewed implementation at `2e215ae`,
  with three decisions approved as written:
  - a production `filter` with a mistaken item excludes it and does not count toward the guard (§4);
  - the guard detects an operation unfinished at response time, and does not prove every call was
    awaited (§5);
  - the guard is a response-time misuse detector, not a transactional authorization boundary (§5).
- Implements [0076](0076-roles-grants-and-effective-authorization.md) slice 5, part a (Stage 2
  implementation plan, task 18a): §7's route scopes, `in-handler` gate, `check`, `require`,
  `filter`, and `permissions.scopes`, with the template's worked example.
- **Amends** 0076 §7: the CI-harness check on `in-handler` routes is replaced, until the harness
  exists, by a runtime guard (§5). The check itself is deferred to [0047](0047-module-ci-harness.md)'s
  implementation.
- **Extends** [0090](0090-the-evaluator-decides-from-permission-records.md): the evaluator answers
  where a principal holds a permission (§3), by the same procedure as a decision. Devices are decided
  exactly as 0090 §4 says.
- Builds on 0076 §1–§2 (scope types and `scopes`, manifest version 10), 0087 and 0090 (the permission
  records and the evaluator), and [0053](0053-standalone-module-development-packages.md) (the SDK surface). No manifest
  version, migration, or stored data changes.
- Leaves to task 18b: the scope directory (labels and `contains`), scoped grants over HTTP, scoped
  delegation, and labels in 0092's explanations. To task 18c: relationship grants in the Database
  ABI transaction.

## Context

ADR 0076 §7 lets a module's permission accept scope types (`people.ministry`), so an administrator
can give someone a permission for one ministry and not the others. Task 16's evaluator already decides
a check with candidate scopes: a source counts if it is unscoped or held at one of them, along a path
whose permissions each accept the scope type (0090 §2). Since task 17a an administrator can assign a
role at a scope.

Nothing let a module use that yet. Every module route admitted only unscoped holders, a handler could
not ask whether the principal may act on a particular resource, and a module UI could not tell a
holder at some scopes from someone who holds nothing. The contracts for route scopes existed
(`checkModuleRouteScopeDeclaration`), but `http.route` refused them.

The maintainer split task 18 into 18a (this), 18b, and 18c, and chose, for the CI-harness check that
0076 §7 asks for, a runtime guard now and the harness check when 0047 is built.

## Decision

### 1. A route declares its scope (`http.route`)

A route definition gains an optional `scope`, exactly 0076 §7's table. Omitted, nothing changes: only
unscoped holders pass, as for every route written before.

| `scope` | The gate lets in |
| --- | --- |
| omitted | unscoped holders only |
| `{ param: "boardId", type: "example.board" }` | holders at `example.board:<boardId>`, and unscoped holders |
| `"in-handler"` | holders anywhere (unscoped or at any scope); the handler **must** narrow access (§4, §5) |

**Checked at registration** against the module's own manifest declaration of the permission, by
`checkModuleRouteScopeDeclaration`. The module fails registration, publishing none of its routes,
with a stable code:
- `MODULE_ROUTE_SCOPE_INVALID`: not one of the two forms;
- `MODULE_ROUTE_SCOPE_PERMISSION_UNSCOPED`: the permission accepts no scope type. Every version 8 or
  9 permission is unscoped, so their routes stay exactly as they were;
- `MODULE_ROUTE_SCOPE_PARAMETER_MISSING`: `param` is not a parameter of the route's path;
- `MODULE_ROUTE_SCOPE_TYPE_NOT_ACCEPTED`: `type` is not one the permission declares.

The manifest declaration is the module's request. The evaluator decides by the **approved**
declaration in the permission record (0090), so a scope type still pending review never counts.

### 2. The gates

Every gate is `requirePermission`, as for every route: the principal is resolved, a failure to decide
is a sanitized `503`, and a denial is the same `403 AUTHORIZATION_DENIED` whatever the reason, so it
never reveals whether a resource exists.
- **`param`.** The candidate is `<type>:<value of :param>`, **exactly**: a value that is missing, or
  does not make exactly a valid scope (too long, or changed by the scope grammar, such as surrounding
  whitespace), gives no candidate and the gate denies without asking. It never falls back to an
  unscoped check. The handler must select its data by that same parameter, so the scope checked is the
  scope served.
- **`in-handler`.** Allowed when the principal's holding (§3) is anything but none.

### 3. Holdings: where a principal holds a permission

The evaluator gains `holdingsMany(principal, requests)`. It answers, for each permission:
- `all`: every check allows, unscoped or at any scope (an unscoped source, a non-`restricted`
  baseline, the owner bypass);
- `unscoped`: an unscoped check allows and a scoped one never does. That is a device's own
  **`restricted`** permission, which 0090 §4 makes unscoped only. Devices are unchanged:
  - a display passes an unscoped or `in-handler` gate of a restricted permission it holds;
  - it never passes a `param` gate of one, and a scoped `check` of one never allows it;
  - a `public` baseline allows a device exactly as it allows anyone, at any scope (holding `all`);
- `scopes`: only scoped sources give it, at exactly these scopes, sorted;
- `none`.

**One procedure.** It runs the decision itself, with every scope the principal's sources carry as the
candidates, and reads the explanation's sources. So, for any candidate scopes, `authorize` allows
exactly when the holding is `all`, or `unscoped` with no candidates, or `scopes` sharing one of them.
A property test checks that over 600 generated cases, beside 0090's. It is one read of the facts for
every permission asked.

### 4. `check`, `require`, and `filter`

Every module route's handler context gains `authorization`, built for that request and bound to its
principal. A module passes permissions and scopes, never a principal.
- **`check(permission, { scopes })`** answers `true` or `false`, by `authorize` with the candidates.
- **`require(permission, { scopes })`** throws `ModuleAuthorizationDeniedError`. Core answers it with
  the gate's own `403`, unless the handler catches it. To keep existence private, a handler uses
  `check`, or catches it, and answers as it does for a missing resource (normally `404`).
- **`filter(permission, items, scopesOf)`** keeps the items the principal may act on, in order, from
  **one** holdings read for the whole list. It takes at most 500 items, and 16 scopes per item.

**What counts as valid** (tightened after review of #252):
- **The permission:** one the module's own manifest declares and the registry holds.
- **`check` and `require`'s options:** absent, or exactly `{ scopes? }`. `null`, an array, a
  misspelt or extra key, or a `scopes` that is not a list is malformed, never an unscoped question.
  An absent `scopes` and an explicitly empty list both ask about the permission unscoped.
- **Each scope:** exactly a valid scope, of a type that permission's declaration accepts, with a
  **non-empty identifier** after the first colon (`calendar.event:` is refused), at most 16 at once.
  The identifier is otherwise opaque: spaces and further colons are kept. This is the module-facing
  check only: the stored scope grammar, and existing grants and assignments, are unchanged.
- **`filter`'s callback** must return a list of such scopes for every item. `undefined`, `null`, or
  anything else is a mistake, never an unscoped item. `filter` also needs a list of at most 500 items.

Anything else is a usage mistake:
- `check` answers `false`;
- `require` and `filter` throw `ModuleAuthorizationUsageError` on a development installation
  (`NODE_ENV=development`, the host configuration's environment), and deny on a production one.
  `require` throws the denial; `filter` excludes an item whose scopes are wrong, and keeps nothing
  when the call itself is wrong (the permission, the list, the callback, or the limit).

A usage mistake never counts toward the guard (§5). That includes a production `filter` that
excluded a mistaken item: it still answers with the items it decided, but it does not count.

**Freshness.** Every call reads the facts afresh. An evaluation failure propagates, and the route
answers `503 AUTHORIZATION_EVALUATION_FAILED`.

**Detached calls are contained.** Every promise these methods return already has a handler attached.
A call a module starts and never awaits can therefore never become an unhandled rejection in the API
process, whether it later denies or fails. A module that awaits it still receives the rejection.

**Candidate scopes come from the module's own stored record of the resource**, never from the
request (0076 §7). Core cannot check that; the template shows how.

**`instanceof` holds across copies.** An installed module bundles its own `@ekklesia/contracts`
(0049), so both error classes recognise any copy by name and code (issue #250).

### 5. The guard on `in-handler` routes (the maintainer's choice)

0076 §7 asks the module CI harness to flag an `in-handler` route whose handler never calls the
authorization service. 0047's harness is not built: it is Proposed, and must be revised against 0048
first. Until it is, Core enforces it at request time, fail closed.

**What counts: a completed, valid operation** (corrected after review of #252, which found that a
call merely started satisfied the guard). Each request has its own record, so concurrent requests
never share one. An operation counts when:
- its arguments are valid (§4); and
- the evaluator has **answered** it, before the handler returns its response.

So:
- **These count:** a valid `check` that answered `false`, a valid `require` that denied, a valid
  `filter` that kept nothing, and a valid `filter` over an empty list (which reads nothing).
- **These never count:**
  - a call still pending when the handler answers, such as a missing `await`;
  - a usage mistake;
  - a call whose evaluation failed, even when the handler catches the failure.

**When Core refuses.** A handler of an `in-handler` route answers with a status below `400` before
any operation counts. Core reads this when the handler answers, and does not wait for anything still
pending. It then:
- cancels that response's body and answers `500 MODULE_ROUTE_AUTHORIZATION_UNCHECKED` instead;
- logs one sanitized line naming the module, the method, and the route's declared path, never a
  parameter, a principal, or a body.

An error response (a `404` for a missing resource, say) passes, as long as it gives nothing away.

**What the guard is, and is not.** It is a response-time misuse detector and a defence in depth. It
catches a missing `await` and a malformed call; it does not sandbox trusted module code:
- **It is not a transaction.** Refusing a success does not roll back database writes the handler
  already committed. It does not undo a realtime publication, a storage change, or any other effect.
  A handler that changes anything must complete its authorization **before** the change.
- **It does not judge the answer's use.** A completed operation is not proof that the handler used
  the decision correctly, chose the right resource, or passed the resource's true scopes. That stays
  the trusted-module boundary (0076 §7), for review and the future harness.
- **It does not check error responses.** An error response is the module's own, and must not
  disclose a protected resource: a resource the viewer may not see answers as a missing one.
- **It catches a call still pending when the handler answers, not every missing `await`.** A
  detached call that happens to complete while the handler awaits something else (a slow query, say)
  counts. Awaiting every call is the module's rule. The guard catches the common case: a handler that
  answers straight after starting the call.

**For a module's own tests**, the SDK exports `createModuleAuthorizationRecorder`, a stand-in for
`context.authorization`.
- **The same rules as Core:** it validates as Core does, and decides only after the current task, so
  a missing `await` leaves its operation incomplete.
- **The same question as the guard:** its `qualified()` answers what the guard asks, read straight
  after the handler answers.

The template's tests use it.

**The CI-harness check is deferred** to 0047's implementation, which should add it.

### 6. `permissions.scopes` in module UI

`ModuleUiPermissions` gains an optional `scopes(id)`, so adding it broke no host. It answers:
- `"all"` when the viewer holds it unscoped, exactly when `has(id)` is true;
- otherwise the viewer's own scopes, at most 100;
- otherwise an empty list.

The module UI inventory adds `permissionScopes`, with the scoped holdings of the module's own
permissions, from the same single holdings read as `permissions`. It is **absent when empty**, so a
Dashboard page loaded before an upgrade, whose parser refuses unknown keys, keeps working for everyone
who holds nothing at a scope; such a viewer reloads. The shell parses it strictly, and accepts its
absence as none. A display's descriptor carries none: its device holds
nothing at a scope. Like `has`, it is a hint for showing controls, never a decision about a resource.

### 7. The template's worked example

`templates/module` adds a scope type, `example.board`, and a permission, `example.notes.read`, that
accepts it, with a table of notes on boards (module migration `0002_board_notes`). It has three
routes:
- `GET /boards/:boardId/notes`, a `param` route that selects by the parameter it was checked at;
- `GET /notes`, an `in-handler` list that uses `filter`, with each row's scope taken from the row;
- `GET /notes/:noteId`, an `in-handler` item that uses `check`, and answers a note the viewer may not
  read exactly as a missing one.

Its tests use the recorder, and `apps/api/tests/module-scoped-routes.integration.ts` runs the built
template through Core's gates and evaluator on real PostgreSQL.

### 8. Compatibility

- **No manifest version, migration, or stored data.** Rolling back to the release before leaves
  nothing behind. A module that declares a route `scope` cannot register on that release: the
  route definition refuses the field. That release's Core is outside the module's range anyway.
- **Versions 8 and 9, and every route without `scope`, behave exactly as before.** Realtime channels
  stay unscoped. `has(id)` keeps its meaning.
- **A type-level change for module tests.** `ModuleRouteHandlerContext.authorization` is required, so
  a module's test that builds a handler context by hand adds it (`createModuleAuthorizationRecorder`).
  Runtime code needs nothing new.
- **A module that uses `context.authorization`** raises `compatibility.platform` to the first release
  that provides it, as with account events.
- **The template's range** still admits the released 0.2.10, which refuses a route's `scope` and so
  the whole template. Development builds are checked as 0.2.10, and ADR 0082 lets that target name only
  a released version, so the floor cannot rise before the release that ships this does. The template
  is private and never published. Raising its `platform` and `moduleSdk` floors then is tracked in
  issue #225 (the maintainer's choice).

## Consequences

- **A module can enforce access per resource.** It does so in the route, through a path parameter,
  or in the handler, with the platform's one evaluator, and an administrator's scoped role or grant
  takes effect at once.
- **A module UI can show a holder at some scopes the controls they can use.**
- **The `in-handler` promise is enforced** on every installation now, not only in modules that run a
  harness. A module that forgets to narrow access fails closed and loudly, instead of serving
  everything to a holder at one scope.
- **Limits:**
  - Core cannot verify that a module's candidate scopes are the resource's real scopes (0076 §7, the
    trusted-module boundary). The guard proves that a valid operation completed, not that the
    handler asked the right question or used the answer.
  - A handler that answers a success after a `check` that returned `false` passes the guard.
  - The guard is not a transaction: a refused success does not undo what the handler already did.
  - The guard catches a call still pending when the handler answers, not a detached call that
    completed while the handler awaited something else.
  - `filter` judges at most 500 items per call. A longer list pages.
  - The UI hint lists at most 100 scopes per permission, the first in sort order.
  - Scope labels are not shown anywhere yet: that is 18b.

## Alternatives

- **Treat a device's own permission as unscoped everywhere**, matching any candidate scope as an
  Account's unscoped source does. Rejected: 0090 §4 decided, and tests, that a device satisfies no
  scoped check. Holdings model it as `unscoped` instead.
- **Answer `filter` with one `authorize` per item.** Rejected: one read per row, and the 16-candidate
  limit per call.
- **Make `authorization` optional on the handler context.** Rejected: every module would have to
  feature-detect a service Core always provides from this release.
- **Leave the `in-handler` check to the harness alone.** That was the maintainer's alternative; the
  harness does not exist.
