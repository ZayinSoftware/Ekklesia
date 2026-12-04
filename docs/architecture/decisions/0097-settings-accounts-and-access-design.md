# Settings → Accounts, Roles & Access, and Your access

- **Status:** **accepted** with [ADR 0097](0097-settings-accounts-and-access.md), on 2026-11-25, on
  the reviewed design at `e3e014d`, with the maintainer's clarifications:
  - approved and accepted scope types (§7.5);
  - staged availability (§2.5);
  - no unintended global access (§3.9);
  - option-safe host commands (§3.17).

  **Implemented:** 19a, 19b, 19c, and 19d are each built, independently reviewed, and merged (19d as
  `3c9e405`, PR #293), and #267 is resolved. **Task 19 is complete** (the Stage 2 plan, task 19).
- **Presentation revised** on 2026-11-26, at the maintainer's direction in the review of task 19c:
  Accounts uses **concise defaults with detail on demand** (§3.2, §3.3, §3.17, journeys J5 and J5b).
  - **What changed:** copy and interaction only. The Status panel says what the change does in one
    sentence, says that a host operator does it, and keeps every consequence and the command in
    expandable instructions. A warning that applies now stays in view. There is one link to an
    Account's access.
  - **What did not:** ADR 0097, the security requirements (§8), the lifecycle semantics, and the safe
    command rules. Every fact 0097 §5 lists is still on the page; the instructions hold most of
    them.
- **Presentation revised** on 2026-11-28, accepted by the maintainer in the independent review of
  task 19d (PR #293, merged as `3c9e405` on 2026-11-29). The permission review (§3.14) applies DESIGN.md §2.9, *concise by default,
  detail on demand*, which postdates the accepted wireframe. ADR 0097's and ADR 0093's
  architectural decisions are unchanged.
  - **Accepted:**
    - **Concise defaults, detail on demand:** What changed lists the differences first, each in
      words, and names what is unchanged in one line. The full comparison (Compare), both
      descriptions ("Show both"), and what is kept but not in effect are disclosures.
    - **Important warnings stay visible:** the warning tone, still only for a looser baseline and a
      newly automatic grant, is never behind a disclosure.
    - **Host commands behind disclosures:** each host action says its effect in one sentence. Its
      dry run and command are under a disclosure named for the action, as 19c's revision put the
      status commands; the source checkout's form is under a second one.
    - **One confirmation question:** Keep switched off asks one question naming the permission,
      with the consequences beneath it.
    - **No redundant link** on the Settings landing card: §3.1's count line has none of its own.
    - **The list explains each kind once:** each card keeps its description, its kind's badge, and
      its counts. A compact legend above the list explains each kind present in one line, and says
      what holds now: nothing for a switched-off permission, the approved version for an
      expansion. The item's own page keeps its fuller explanation.
    - **Doctor** prints both the first host action and the review link (§10).
    - **Malformed identifiers:** Doctor counts a record whose ids aren't the contract's without
      printing its values. The Dashboard refuses a review answer holding one, whole.
    - **An unavailable count** is never presented as zero.
    - **The review list is unpaginated,** for now.
  - **Copy corrected in the same review:**
    - **Switched off and Came back** no longer say a module was removed or returned. A permission is
      switched off when the installed software no longer declares it, whether its module was
      removed or an installed version stopped declaring it, and the review can't tell those apart:
      "The installed software no longer declares it." and "It's declared again, and waits for
      recovery." Doctor's lines read the same way ("module «id»: no longer declared"). An intended
      removal is still information, never a warning.
    - **Start fresh** "turns it back on without the access given before": it is removed from its
      roles (the assignments stay) and its grants end. Its disclosure says what it leaves alone
      (0093 §4): assignments, the platform owners' bypass, and a paired display's own permission.
    - **Said once:** a switched-off item's own sentence says the installed software no longer
      declares it, so What changed reads "Nothing to compare it with." and the unregistered note is
      not repeated. An item of another kind that isn't declared keeps both.
    - **Present and pending access:** a switched-off permission's roles and grants give nothing
      now. An expansion's approved version is in force now, and its counts are what the wider
      version would give if accepted.
- **Decision record:** [ADR 0097](0097-settings-accounts-and-access.md) (Accepted).
- **Date:** 2026-11-25, on `main` at `bcef819`.
- **Not an ADR.** This is ADR 0097's design companion. It sits beside the ADR so the documentation
  mirror carries both.
- **Implements, as a design:**
  - ADR 0076 slice 6, against DESIGN.md §9 and §10;
  - the work carried from task 17c: Doctor's informational diagnostics, and navigation to the
    review;
  - the work carried from task 18b: admission by reach, and actionable coverage failures.

**Every product decision is made.** The maintainer resolved D1–D16 (§15):
- **Directory:** Settings → Accounts is an administrative Account directory, not a church membership
  directory. It is owner-only until task 21, behind one swappable gate, and its reads are recorded
  and rate-limited.
- **Lookup:** managers and inspectors resolve one Account by its exact sign-in email. It is explicit
  and minimal, recorded before the result is shown, and rate-limited per acting Account.
- **Names:** display names only through `core.accounts.display-names.read`.
- **Account status:** deactivation and reactivation stay host-only, and ADR 0088 §3 stands in full.
  Settings explains both and gives the host commands, with no control that performs them.
- **Approved for 19a:** a permission catalog, operation-specific scope choices, scope labels in
  management lists, Settings visibility by reach, and the permission named in route-level denials.
- **Doctor and System:** Doctor reports the review as information, and System gains only a review
  card.
- **Deferred:** listings by role or scope, role templates, one-scope labels for deep links, and
  scope discovery for unscoped managers (#263).

**How elements are marked.** Every element of every page is marked:

| Mark | Meaning |
| --- | --- |
| **[today]** | Works with the routes on `main`. |
| **[0097]** | Needs a route or response change ADR 0097 approves. It is built in 19a. |

**Words.**
- **"Platform owner"** is the transitional bypass Account (ADR 0013, 0035). **"Database owner role"**
  is the PostgreSQL role that migrations and host commands use (ADR 0084). They are unrelated.
- **An "Account"** is a login (ADR 0074). A Person is People's record of a human. The pages say
  "Account" and "sign in", never "member".
- **In the product,** the Account is "your account" or "an Account", and access is "what they can
  do".

---

## 1. Existing implementation

### 1.1 The Dashboard shell

- **Settings sections:** General, Branding, Displays, Navigation, Discover (with Installed and
  Updates), and System, in that order (`SETTINGS_SECTIONS`, `surfaces/shell/src/dashboard-routes.ts`).
  - Each has one name and description in `SETTINGS_SECTION_COPY` (`settings-catalog.ts`).
  - Each name is a reserved module id (`RESERVED_SETTINGS_NAMES`, `core/src/modules/reserved-ids.ts`).
    Reserving one is breaking for an installation with a module of that id.
- **Who sees each section:** `GET /api/v1/dashboard/settings` decides, from `SECTION_ACCESS`.
  - General, Branding, and System are the platform owner's.
  - The others need one permission, checked **unscoped**. Nothing is decided by reach.
- **The account area** has `/account` (who you are signed in as) and `/account/appearance`
  (`AccountPages.tsx`). Personal pages live beneath `/account/` and need no reservation (ADR 0062).
- **System** is a placeholder. Doctor is a host command, and its report never reaches the browser.
- **The shared UI** (`packages/ui`) has:
  - `PageHeader`, `Panel`, `ActionBar`, `Tabs`, `List`, `ListItem`, and `Table`;
  - `Badge`, `InlineNotice`, `Toast` and `ToastStack`;
  - `EmptyState`, `ErrorState`, `LoadingState`, and `Skeleton`;
  - `Dialog`, and `ConfirmationDialog` with typed confirmation (`matchesRequiredPhrase`);
  - `Field`, `TextInput`, `Select`, `SelectMenu`, `Checkbox`, `Button`, and `IconButton`.

  It has **no** pagination control, date or time picker, combobox, or copy button. The design uses a
  "Show more" button, native date and time inputs, a filtered checkbox list, and one new small
  `CopyField` (§12).
- **The layout breakpoint:** below 48em (768 px at the default text size), the sidebar becomes a
  drawer (`HOST_COMPACT_MEDIA_QUERY`, ADR 0058). Tablets get the collapsible sidebar.
- **Browser dialogs:** a shell test already checks that none is used.

### 1.2 The API on `main`

| Route | Needs | Answers | Notes |
| --- | --- | --- | --- |
| `GET /api/v1/roles?includeArchived=` | `roles.manage`, or `roles.assign` with any reach | every role | Not paged. No assignment, Account, or count of either (0095 §5) |
| `GET /api/v1/roles/:roleId` | the same | one role | `{ id, name, description, scopeType, permissions, archivedAt, createdAt, updatedAt }` |
| `POST /api/v1/roles` | `roles.manage` | create | `{ name, description?, scopeType?, permissions? }` |
| `PATCH /api/v1/roles/:roleId` | `roles.manage` | name, description | |
| `POST /api/v1/roles/:roleId/permissions` | `roles.manage` | add one | the expanding rule (0091 §2) |
| `DELETE /api/v1/roles/:roleId/permissions/:permissionId` | `roles.manage` | remove one | the narrowing rule |
| `PUT /api/v1/roles/:roleId/scope-type` | `roles.manage` | change it | only while unassigned (`409 ROLE_SCOPE_TYPE_IN_USE`) |
| `POST /api/v1/roles/:roleId/archive`, `/unarchive` | `roles.manage` | | narrowing, or expanding everything |
| `GET /api/v1/role-assignments?userId=&limit=&cursor=` | `roles.assign` with any reach | one Account's assignments, **covered rows only** | `userId` required, newest first, ended ones included, no totals |
| `POST /api/v1/role-assignments` | `roles.assign` with any reach | assign | `{ userId, roleId, scope?, expiresAt? }`. A role with no scope type takes no scope; a role with one takes none, or one of its type |
| `POST /api/v1/role-assignments/:id/revoke` | the same | revoke | |
| `PUT /api/v1/role-assignments/:id/expiry` | the same | change the end | granting or revoking, by direction |
| `GET /api/v1/grants?userId=&limit=&cursor=` | `grants.manage` with any reach | one Account's direct grants, **covered rows only** | `{ id, permission, scope, expiresAt, revokedAt, createdAt, sourceKind, userId }` |
| `POST /api/v1/grants`, `/:id/revoke`, `PUT /:id/expiry` | `grants.manage` with any reach | | `scope` optional (0095 §6) |
| `GET /api/v1/account/access` | `core.account.self.manage` | your effective access | your scopes as stored, with labels where the module shows them (0095 §7). Not recorded |
| `GET /api/v1/account/access/explain?permission=&scope=` | the same | why you can or cannot | |
| `GET /api/v1/accounts/:userId/access` | `access.inspect` | anyone's effective access | **recorded before answered**. Scopes are a label or hidden. Cross-site refused |
| `GET /api/v1/accounts/:userId/access/explain?permission=` | `access.inspect` | why | No `scope` (`400 ACCESS_INSPECTION_SCOPE_NOT_ALLOWED`) |
| `GET /api/v1/permission-reviews`, `/:permissionId` | `roles.manage` | what waits: `dormant`, `returned`, `expansion` | facts, counts, `hostActions`. Never an Account id or a raw scope |
| `POST /api/v1/permission-reviews/:permissionId/keep-dormant` | `roles.manage` | record a decision | changes no access |
| `GET /api/v1/dashboard/settings` | signed in | the sections you may open | unscoped checks only |

**Refusals the pages must phrase** (0091 §7, 0092, 0093, 0095):
- `AUTHORIZATION_DELEGATION_REFUSED`, with a `reason` (`not-permitted`, `not-held`,
  `held-too-briefly`, `administrative-scoped`, or `not-peer`), and sometimes a `permission`;
- `AUTHORIZATION_GRANT_PERMISSION_SUSPENDED` and `ROLE_PERMISSION_NOT_ACTIVE` (`409`, naming the
  permission);
- `SCOPE_COVERAGE_UNAVAILABLE` (`503`);
- the `404`s, identical for "outside what you cover" and "does not exist";
- the role store's `400` and `409` codes;
- `ACCESS_INSPECTION_NOT_RECORDED` (`503`), `AUTHORIZATION_EVALUATION_FAILED` (`503`), and
  `CROSS_SITE_REQUEST_REFUSED` (`403`).

### 1.3 What task 19 adds

| Missing today | Why it matters | Task 19 (ADR 0097) |
| --- | --- | --- |
| Any way to list or find Accounts | every management route needs an Account id | G1: the owner's directory (§2); G2: the exact-email lookup (§3) |
| Account status over HTTP | deactivation is a host command (0088 §1, §3) | G3: **stays host-only**; Settings explains it and gives the command (§5) |
| Display names in Settings | an id is not a person | G4: through `core.accounts.display-names.read` (§4) |
| A permission catalog | names, modules, scope types, and `implies` for choosing permissions | G5: `GET /api/v1/permissions` (§7) |
| Scope choices, and labels in lists | choosing "Youth" instead of typing `example.board:7f3…` | G6: scope choices and listing labels (§8) |
| Listing by role or by scope | "who holds Media team?" | G7: **deferred** (§14) |
| Settings visibility by reach | a scoped manager cannot reach Roles & Access | G8: the Settings response decides by reach (§9) |
| Doctor's review diagnostics | ADR 0076 §11's "shown in diagnostics" | G9: `permissions.review` (§11) |
| A System page | DESIGN.md §9.5 | G10: only a review card (§11) |
| Installable role templates | Core records a module's templates and acts on none | G11: **deferred** |
| The permission a denial names | 0076 §8, deferred by 0092 §8 to task 19 | G12: route-level denials name it (§10) |

(Section numbers in this table are ADR 0097's.)

### 1.4 Rules the design keeps

- **The server is the only authority** (0091, 0095 §5). The UI hides or disables only for ease of
  use. The Dashboard never rebuilds authority itself: it reads the Settings response (§2.3).
- **A scoped delegate sees only what they cover.** "Outside" and "missing" look the same (0095 §5).
- **Coverage can be persistently unavailable,** and is never retried by itself (0095 §5).
- **Inspections:**
  - recorded **before** they are answered, failing closed (0092 §6);
  - an inspector never sees a raw scope, and never asks about one (0092 §5, 0095 §7);
  - a lookup never inspects.
- **The review shows counts, never Accounts or raw scopes.** Recovery, start fresh, and accepting an
  expansion are the host operator's (0089, 0093).
- **Account status is the host operator's.** The runtime role cannot write it (0088 §1, §3).
- **Accounts are not Persons** (0074).
- **No protected levels or purposes yet** (0078). Classification is task 20, and nothing here shows
  it.
- **DESIGN.md:**
  - §4.5 and §9.2: personal settings in the account area;
  - §4.6: the same hierarchy on every device;
  - §4.8: a back button with the page title;
  - §6.3: cards over tables;
  - §6.4: remembered filters, except search text (D16);
  - §7: states and errors;
  - §8: no browser dialogs, and typed confirmation for serious actions;
  - §10: human-readable permissions, sources explained, dependencies handled, and optional expiry
    presets.

### 1.5 Reading an access listing: holdings at a scope

An access **listing** names no scope (0092 §3–§4). So a permission held **only at a scope** appears
not as a source but as a **near miss** with `why: "other-scope"`. The evaluator's precedence (scope
type, then ending, then scope) means such a near miss has neither ended nor lost its scope type.

**The rule for displaying a listing:** a near miss with `other-scope`, of kind `role`, `grant`, or
`relationship-grant`, is a **holding at that scope**. It is shown as "Only in «label»", among what
the Account **can** do, never under "Limited or ended".

**Where it applies,** for display only:
- Your access, and an inspector's "What they can do" (§3.5, §3.13);
- "You manage access for" in the coverage panel (§3.12).

Navigation and scope choices never use it: the server decides those (§2.3, §3.9).

**In an explanation** at a scope, `other-scope` keeps its own meaning: held elsewhere, not where
asked.

---

## 2. Information architecture and navigation

### 2.1 The tree

```text
Sidebar
├── Overview
├── …modules…
├── Settings                                   /settings
│   ├── General                                /settings/general            platform owner
│   ├── Branding                               /settings/branding           platform owner
│   ├── Accounts                     NEW       /settings/accounts           the directory gate
│   ├── Roles & Access               NEW       /settings/access             the Settings response
│   │   ├── Roles                    NEW       /settings/access/roles
│   │   └── Permission review        NEW       /settings/access/review
│   ├── Displays                               /settings/displays
│   ├── Navigation                             /settings/navigation
│   ├── Discover  ├ Installed ├ Updates        /settings/discover/…
│   ├── System                                 /settings/system             platform owner
│   └── Modules: <module>                      /settings/<module-id>
└── Account area (sidebar foot)                /account
    ├── Appearance                             /account/appearance
    └── Your access                  NEW       /account/access              everyone signed in
```

The tree stays inside the host-owned Settings navigation (ADR 0061). Accounts and Roles & Access sit
after Branding (D11).

**Section copy,** in `SETTINGS_SECTION_COPY`'s style:
- **Accounts:** "Everyone who can sign in, and whether they can."
- **Roles & Access:** "Roles, and who can do what."

**Pages reached from other pages,** not listed in the sidebar:

| Path | Page | Reached from |
| --- | --- | --- |
| `/settings/accounts/<accountId>` | an Account's details | Accounts |
| `/settings/access/accounts/<accountId>` | an Account's access | Find an Account; an Account's details; a link |
| `/settings/access/roles/new` | a new role | Roles |
| `/settings/access/roles/<roleId>` | a role | Roles |
| `/settings/access/review/<permissionId>` | one review item | Permission review; Doctor's output; Roles & Access; System |

**URLs carry safe values only.** Paths hold opaque Account, role, and permission ids. Query strings
hold only non-personal filters:
- `?archived=1` on Roles;
- `?status=active|deactivated` on Accounts, and on an Account's details opened from a filtered list,
  so Back returns to the same filter (§2.4; added in the review of task 19c). The search text is
  never carried;
- `?tab=roles|direct|effective` on an Account's access.

An email, a name, or a search text never appears in a URL, history state, `sessionStorage`,
`localStorage`, telemetry, or a log (D16, §8 P1).

**Reserved names.** `accounts` and `access` become reserved Settings names. This is breaking for an
installation with a module of either id, and the release and upgrade notes say so (ADR 0097 §1).

### 2.2 Why two sections, and personal access apart

- **Accounts is about the login:** who can sign in, with which email, and their status. DESIGN.md
  §9's "Users / Accounts", but deliberately an **administrative Account directory**, not a
  membership directory. Owner-only until task 21.
- **Roles & Access is about authorization.** DESIGN.md §9's "Roles & Access". It opens to scoped
  leaders, assigners, and inspectors.

An Account's access lives under Roles & Access whoever opens it. The owner reaches it from an
Account's details page with one link, so nobody needs the directory to manage access.

**Your access** is personal (DESIGN.md §9.2), so it is in the account area, never in Settings.

### 2.3 Who sees what: the server decides

`GET /api/v1/dashboard/settings` **[0097]** lists the sections, and an `access` object of booleans
(ADR 0097 §9). The shell shows exactly what it lists, and never rebuilds authority from the viewer's
own access listing. Every route still decides for itself.

| Destination | Shown when | Decided by |
| --- | --- | --- |
| Accounts | `sections` lists `accounts` | the directory's one gate (the platform owner, until task 21) |
| Roles & Access | `sections` lists `access` | any of the booleans below |
| — Find an Account | `access.findAccount` | effective `roles.assign` or `grants.manage` reach, `access.inspect`, or the owner |
| — Roles | `access.roles` | the role reader: `roles.manage`, or `roles.assign` reach |
| — New role, editing | `access.editRoles` | `roles.manage` |
| — Permission review | `access.review` | `roles.manage` |
| An Account's access, Roles tab | `access.assignRoles` | `roles.assign` reach |
| — Direct access tab | `access.manageGrants` | `grants.manage` reach |
| — What they can do tab | `access.inspect` | `access.inspect` (the owner through the bypass) |
| Your access | always, when signed in | `core.account.self.manage` |

**"Reach"** means held from a delegable source, unscoped or at any scope. A relationship grant of a
management permission never counts (0095 §4).

### 2.4 Back, return, and phones

- **Every nested page has a back button and its title** (DESIGN.md §4.8):
  - an Account's access goes back to Roles & Access, or to the Account's details when opened from
    there;
  - an Account's details go back to Accounts with the status filter they were opened with. A
    return through Roles & Access drops it, because a return target is a path only (ADR 0063);
  - a review item goes back to where it was opened from (ADR 0063's validated return target), or to
    Permission review.
- **Doctor's lines give the review path** (§10).
- **On phones, the hierarchy is the same** (DESIGN.md §4.6). Roles and Permission review appear
  beneath Roles & Access in the drawer, as Discover's children do.


### 2.5 Staged availability

`main` stays usable and releasable after each of 19a–19d (ADR 0097 §15). The shell shows a
destination only when **both** hold:
- the server authorizes the viewer (the Settings response, §2.3);
- the destination's page has shipped in this build.

**Authorization is not availability:**
- **Destinations:** an authorized but unshipped destination is absent, and so is every link to it.
- **Typed URLs:** a typed URL to it shows the ordinary not-found page, never "You don't have
  permission".
- **Unauthorized but shipped:** the not-permitted page, as today.

**The shell keeps the shipped set itself:** one table of the Settings destinations and links its build
contains. It never infers availability from the server's response.

| Destination or link | Ships in | Until then |
| --- | --- | --- |
| Settings response: new sections and `access` flags; the shell's parser accepting them | 19a | (existing behaviour) |
| Your access, and its account-home card | 19b | absent |
| Roles & Access: overview, Find an Account, an Account's access, Roles, a role, new role, dialogs | 19b | absent |
| Accounts: directory, details, and "Or browse every Account" (§3.4) | 19c | absent; 19b never links to it |
| "Open in Roles & Access" from an Account's details | 19c | (needs both; 19b shipped first) |
| Permission review, a review item, and their links (§3.1's count, §3.4's card, the `409` "Open the review", Your access's "Waiting for review" link, the catalog's review links) | 19d | absent; 19b and 19c never link to it |
| System's review card (§3.15) | 19d | absent |
| Doctor's `permissions.review`, with its Settings links (§10) | 19d | Doctor unchanged |

- **19a adds no page and no link.** Its Settings response gains the new sections and flags. The
  shell's strict parser (`parseDashboardSettings`, exact keys and known section names) is updated in
  the same pull request to accept them without showing anything. Otherwise an unchanged shell would
  reject the response, and Settings would break.
- **19a reserves `accounts` and `access`.** Until a page ships, the shell's route table treats its path
  as not found. The existing test that holds the reserved names to the shell's sections still
  passes.
- **Each later pull request** enables exactly its own rows, keyed on the server's flags.
- **Every existing Settings page** works unchanged throughout.
---

## 3. Page-by-page designs

Wireframes are drawn at desktop width. §5 gives the phone and tablet differences. In the
wireframes:
- `[Button]` is a button;
- `( )` and `(•)` are radio choices;
- `[ … ▾]` is a select;
- `«…»` is a label from data.

### 3.1 Settings landing page

The landing page already lists the sections a viewer may open. It gains two cards, in navigation
order, when the Settings response lists them **[0097]**:
- **Accounts:** "Everyone who can sign in, and whether they can."
- **Roles & Access:** "Roles, and who can do what." When `access.review` holds and something waits,
  it adds "«2» permissions wait for review", from the review list's length **[today]**. This is
  shown once the review has shipped (19d, §2.5).

### 3.2 Accounts (the directory)

```text
← Settings
Accounts
Everyone who can sign in, and whether they can.

[ Search Accounts by name or sign-in email   ] [ Search ]   Status [ All ▾ ]
                                          ( "Deactivated ×" chip when filtered; "Clear" )
┌──────────────────────────────────────────────────────────────────┐
│ «Sam Rivera»                                          ● Active   │
│ «sam@example.org» · Platform owner                               │
├──────────────────────────────────────────────────────────────────┤
│ «Jo Chen»                                       ○ Deactivated    │
│ «jo@example.org» · Email not verified                            │
└──────────────────────────────────────────────────────────────────┘
                              [ Show more ]
Viewing Accounts is recorded and limited.
```

- **An administrative Account directory, not a membership directory** (ADR 0074):
  - **Rows:** each row is a login. It shows the display name, sign-in email, verification, status,
    and whether it is a platform owner.
  - **Never:** a Person's data, a Person link, or groups.
  - **Words:** "Accounts" and "sign in", never "members" or "people".
  - **Accounts and Persons are independent:** an Account need not belong to a Person, and a member
    may have no Account.
- **Data:** `POST /api/v1/accounts/directory` **[0097]**. Each row links to its details.
- **The page never checks for an owner.** It appears when the Settings response lists `accounts`,
  and its copy never names who may use it. Task 21 can change the gate with no change here.
- **Search is explicit:** Search, or Enter in the field.
  - Nothing is sent while typing: each request is recorded and limited.
  - It matches name or email, anywhere in either, ignoring case.
  - The text is forgotten when you leave the page, and never put in the URL, history state, browser
    storage, telemetry, or a log (D16).
- **The status filter** is remembered, in the URL. When it is set, a chip shows it, and Clear
  removes it (DESIGN.md §6.4).
- **States:**
  - *loading:* five skeleton rows;
  - *no match:* "No Account matches «text»." The chips already show the search and the filter, so
    the message does not repeat them;
  - *failed* (`503 ACCOUNT_DIRECTORY_FAILED`): "Couldn't load Accounts. Try again.", with Try again;
  - *not recorded* (`503 ACCOUNT_DIRECTORY_NOT_RECORDED`): "Accounts can't be shown because this
    view couldn't be recorded. Try again later." Its Details add "If this continues, ask your host
    operator to check the security audit.";
  - *limited* (`429 ACCOUNT_DIRECTORY_RATE_LIMITED`): "You've viewed a lot of Accounts in a short
    time. You can continue in «8» minutes." It uses `Retry-After`, with no automatic retry;
  - *not permitted* (a stale link): "You can't open the Accounts directory."
- **Paging:** "Show more" adds the next 50. Focus moves to the first new row, and a polite live
  region says "Showing 100 Accounts". No totals, no page numbers.
  - *a cursor the server no longer accepts:* "This list changed after it was opened.", with Start
    again (the same search and filter) and Details. Never shown as an empty last page.
- **How failures are announced** (added in the review of task 19c, #272). Each is announced once,
  by its own notice, and no live region sits inside another:
  - **a warning** (limited, an invalidated cursor, a missing Account) is written into a
    `role="status"` notice that is always present in its area, visually hidden while empty. Its
    words are then a change inside an existing live region, which screen readers announce, where a
    status region added together with its words is not announced by all of them;
  - **a danger** (not recorded, failed, not permitted, unreadable) is a `role="alert"` notice, which
    is announced as it appears;
  - the areas holding them are not live regions. The count ("Showing 100 Accounts") keeps its own
    polite region, and a countdown changes only inside an `aria-live="off"` span until it ends;
  - after a later page's denial withdraws the list, focus moves to the area holding the denial,
    which is then a group named by its sentence.
- **Concise by default** (the maintainer's presentation decision, 2026-11-26). A page says what the
  viewer needs now, and offers the rest on demand. It does not repeat what a heading, a badge, or a
  chip already says, and it does not teach the product in its default view.

### 3.3 An Account's details

```text
← Accounts
«Jo Chen»   ● Active                                          [Reload]
«jo@example.org»

┌ About this Account ───────────────────────────────────────────────┐
│ Sign-in email    Verified                                          │
│ Created          «12 March 2026»                                   │
│ Platform owner   No                                                │
│ Account ID       «0f3c9a12…»                              [Copy]   │
└───────────────────────────────────────────────────────────────────┘
┌ Access ───────────────────────────── [ Open in Roles & Access → ] ┐
│ Roles and access given to this Account.                            │
└───────────────────────────────────────────────────────────────────┘
┌ Status ───────────────────────────────────────────────────────────┐
│ Deactivating this Account signs them out and prevents sign-in.     │
│ Their existing access is preserved.                                │
│ Only your host operator can deactivate an Account.                 │
│ ▸ Deactivation instructions                                        │
└───────────────────────────────────────────────────────────────────┘
```

**Opened,** the instructions hold the consequences, then the command:

```text
│ ▾ Deactivation instructions                                        │
│   • Every session ends at once, and sign-in is refused.            │
│   • Roles and access are kept on record but give nothing: the      │
│     Account can do only what everyone can.                         │
│   • Modules are told the Account was deactivated.                  │
│   • Nothing is deleted.                                            │
│   • The only active platform owner can't be deactivated.           │
│   Ask your host operator to run:                                   │
│   ┌──────────────────────────────────────────────────────────────┐ │
│   │ docker compose run --rm migrations node                       │ │
│   │   core/dist/cli/account-status.js --deactivate                │ │
│   │   --account «0f3c9a12…»                                        │ │
│   └──────────────────────────────────────────────────────────────┘ │
│                                                  [Copy command]    │
│   ▸ From a source checkout                                         │
│   Operator guide: "Changing an Account's status".                  │
```

**A deactivated Account's Status panel** gives reactivation instead:

```text
┌ Status ───────────────────────────────────────────────────────────┐
│ This Account cannot sign in. Reactivating it restores sign-in and  │
│ any access that is still valid.                                    │
│ Only your host operator can reactivate an Account.                 │
│ ▸ Reactivation instructions                                        │
│     • They sign in again, with a new session.                      │
│     • Access that is still valid works again, including anything   │
│       given while the Account was deactivated.                     │
│     • Access that has ended or doesn't count stays off: expired or │
│       removed access, archived roles, and permissions that are     │
│       turned off or waiting for review.                            │
│     • Modules are told the Account was reactivated.                │
│     Consider reviewing their access first.                         │
│     Ask your host operator to run: … --reactivate …  [Copy command] │
└───────────────────────────────────────────────────────────────────┘
```

**The last active platform owner** (`onlyActivePlatformOwner`) keeps its warning in view, above the
instructions: "This is the only active platform owner. It can't be deactivated until another
platform owner is active." (0088 §7)

- **Concise by default:**
  - **Each fact once.** The heading names the Account (its email when it has no display name), its
    email (or "No display name"), and its status. About this Account holds the rest. The Status
    panel's title does not repeat the status.
  - **One sentence** says what the change does, and one says that a host operator does it.
  - **The instructions are closed by default.** They hold every consequence 0097 §5 lists, the
    command, the source checkout's form, and the operator guide's section.
  - **A warning that applies now is never behind the disclosure:** the last active platform owner's.
  - **One link to the Account's access,** in the Access panel. Reactivation's instructions suggest
    reviewing it, in words, with no second link.
- **Data:** `GET /api/v1/accounts/:userId` **[0097]**. It is recorded and limited as a directory
  read, with the same failed, not-recorded, and limited states as §3.2.
- **Host-only, by design** (ADR 0097 §5, ADR 0088 §3 in full):
  - **The only control is Copy command,** which copies text. No control performs either operation.
  - **The page says a host operator must do it.** Neither is a Dashboard action, so there is
    nothing to confirm.
  - **The host command keeps every 0088 safeguard:** sessions ended, sign-in refused at every layer,
    the lifecycle events, its transactional audit records, and the last-owner refusal with its
    serialization.
  - **After the operator runs it,** a reload shows the new status. The page never polls.
- **What reactivation restores:** only authorization that is otherwise still valid. Expired or
  revoked sources, archived roles, dormant or pending-review permissions, unapproved
  relationship-grant capabilities, and every other source the evaluator does not count stay
  ineffective.
- **Commands** are built safely (§3.17).
- **Account deletion** is not offered, and is not part of task 19.

### 3.4 Roles & Access

```text
← Settings
Roles & Access
Roles, and who can do what.

┌ Find an Account ──────────────────────────────────────────────────┐
│ Enter the exact email address the Account signs in with.           │
│ [ name@example.org                          ]  [ Find ]            │
│ Each search is recorded in the security log, and you can make a    │
│ limited number. Finding an Account doesn't let you change anything │
│ you couldn't already.                                              │
│                                                                    │
│ ┌──────────────────────────────────────────────────────────────┐  │
│ │ «Sam Rivera»   (or «sam@example.org», as you typed it) ● Active│  │
│ │                                      [ Open their access → ]   │  │
│ └──────────────────────────────────────────────────────────────┘  │
│ Or browse every Account in Settings → Accounts.                    │
└───────────────────────────────────────────────────────────────────┘
┌ Roles ────────────────────────┐  ┌ Permission review ─────────────┐
│ «12» roles                     │  │ «2» wait for a decision         │
│ [ Open roles → ]               │  │ [ Open the review → ]           │
└────────────────────────────────┘  └─────────────────────────────────┘
```

- **Find an Account** (`access.findAccount`) uses `POST /api/v1/accounts/lookup` **[0097]**.
  - **Explicit submission only:** it asks when Find is pressed, or Enter is pressed in the field.
    Nothing is sent while typing.
  - **No suggestions:** no autocomplete, "did you mean", recent searches, or list. The field is
    `type="email"`, `autocomplete="off"`, and `spellcheck="false"`, and holds one address.
  - **The address stays in the page's memory,** never in the URL, history state, or browser storage.
    It is cleared when the page closes.
- **Results show the minimum** the API returns:
  - **Found:** the display name when the viewer holds `core.accounts.display-names.read`, otherwise
    the address they typed. Then the status, and Open their access. Nothing else.
  - **Found, deactivated:** the Deactivated badge, and "This Account is deactivated. You can see and
    remove what you manage of its access. Only a host operator can reactivate it."
  - **Not found:** "No Account uses «address». Check the address: it must be exactly the one they
    sign in with." It never suggests anything close.
  - **Limited** (`429`): "You've searched for a lot of addresses in a short time. You can search
    again in «6» minutes." It uses `Retry-After`, Find is disabled until then, and nothing retries by
    itself.
  - **Not recorded** (`503 ACCOUNT_LOOKUP_NOT_RECORDED`): "The search result couldn't be shown because
    Ekklesia couldn't record the lookup. Lookups are always recorded. Try again later. If it keeps
    happening, ask your host operator to check the security audit."
  - **Failed** (`503 ACCOUNT_LOOKUP_FAILED`): "Couldn't search just now. Try again."
  - **Every result** is announced in a polite live region.
- **Finding is not inspecting, and not authority.** Open their access shows only the tabs the
  viewer may use (§3.5). The inspector's tab still waits for its own button. Every change is decided
  by the existing rules.
- **"Or browse every Account"** appears only when the Settings response lists `accounts` and
  Accounts has shipped (19c, §2.5).
- **The Roles card** (`access.roles`) counts `GET /api/v1/roles` **[today]**.
- **The Permission review card** (`access.review`) counts `GET /api/v1/permission-reviews`
  **[today]**. It is shown once the review has shipped (19d, §2.5).
- **Only the panels the viewer can use** are shown. With none but a link, the page says: "To open an
  Account's access, use a link to it, or ask an administrator."

### 3.5 An Account's access

```text
← Roles & Access
«Sam Rivera»                                        (● Active | ○ Deactivated)
  — or «sam@example.org», as typed in Find an Account, while this page stays open
  — or "An Account · «0f3c9a12»"

[ This Account is deactivated. It can't sign in, and its roles and access give nothing while it is
  deactivated. You can still remove what you manage. Anything you give now does nothing until a
  host operator reactivates it, and then only if it is still valid. ]   (warning, when deactivated)

  Roles | Direct access | What they can do                         (only the tabs the viewer can use)
```

**Name (ADR 0097 §4):**
- **With `core.accounts.display-names.read`:** the display name, from
  `POST /api/v1/accounts/display-names` **[0097]**.
- **Without it:** "An Account · «first 8 characters»", with the full identifier under Technical
  details. After a lookup, the address the viewer typed.
- **What does not confer a name:** management reach and inspection, by themselves.
- **No enrichment:** no name, email, or status comes from the assignment, grant, or inspection
  responses. They carry none.

**Status, which only some viewers see:**
- **after a lookup:** its `status` **[0097]**;
- **for the owner:** from the details read;
- **for an inspector:** from the effective access's existing `deactivated` flag, once shown
  **[today]**.

A manager who arrived by a link, and is none of these, sees no status. The page asks for none by
other means. A new assignment or grant to a deactivated Account is still accepted (ADR 0097 §6).

**Tabs** appear by the Settings response's `access` booleans (§2.3). With only one, there is no tab
bar.

#### Tab: Roles (`access.assignRoles`)

```text
                                                       [ Assign a role ]
┌──────────────────────────────────────────────────────────────────────┐
│ «Media team»                                                          │
│ Everywhere · Ends «Sun 30 Nov, 23:59»                [Change end] [⋯] │
├──────────────────────────────────────────────────────────────────────┤
│ «Youth leader»                                                        │
│ In «Youth» · No end date                             [Change end] [⋯] │
└──────────────────────────────────────────────────────────────────────┘
▸ Ended recently (2)        — revoked or expired rows, collapsed
                               [ Show more ]
```

- **Data:** `GET /api/v1/role-assignments?userId=` **[today]**, with `scopeLabel` **[0097]**. Role
  names come from `GET /api/v1/roles` **[today]**.
- **Scopes:**
  - **with a label:** "In «label»";
  - **without:** "In an area whose name you can't see". The page never shows the raw scope, though
    the API returns it as before.
- **The ⋯ menu:** Remove (§3.11).
- **Empty** (also what a scoped manager sees for someone with nothing they cover; 0095 §5):
  "«Sam» has no roles you manage. Assign one to give them a set of permissions together."
  [Assign a role]
- **`503 SCOPE_COVERAGE_UNAVAILABLE`:** see §3.12.

#### Tab: Direct access (`access.manageGrants`)

The same rows, of grants: the permission's description first, then where and until when.
- **Data:** `GET /api/v1/grants?userId=` **[today]**, with `scopeLabel` **[0097]**.
- **Descriptions and modules:** from the catalog (`GET /api/v1/permissions`) **[0097]**.
- **Copy:** "Access given directly, on top of roles. This is normal (DESIGN.md §10.2)." It is never
  styled as a warning.

#### Tab: What they can do (`access.inspect`)

```text
Viewing what «Sam» can do is recorded in the security log, with your name.
                                                   [ Show what they can do ]
— after the button —
Show: ( What they can do ) ( Limited or ended ) ( Everything )

Signage
  ✓ Edit signage content       From the role «Media team» · ends «30 Nov»
  ✓ View signage               Included because they can edit signage content
  — Publish to displays        Ended «20 Nov»: the role assignment expired
Platform
  ✓ Change their own account   Everyone who is signed in can
                                                   [ Check something specific ]
```

- **Data:** `GET /api/v1/accounts/:userId/access` **[today]**.
  - **Loaded only when the button is pressed,** never on page or tab open, and never because the
    page came from a lookup. A second load during the same visit needs the button again.
- **Copy:** from §3.13's table. Scopes show the label, or "a scope you can't view" (0092 §5).
- **Check something specific** opens a dialog: choose a permission from the listing, then
  `…/access/explain?permission=` **[today]**. It takes no scope (0092 §5). The dialog says: "To ask
  about one area, ask the person to check Your access."
- **Grouping by module:** by the catalog's module, with its name **[0097]**, and "Platform" for Core.
  A viewer without the catalog groups by module id.
- **`503 ACCESS_INSPECTION_NOT_RECORDED`:** "«Sam»'s access couldn't be shown because Ekklesia
  couldn't record that you viewed it. Viewing someone's access is always recorded. Try again later.
  If it keeps happening, ask your host operator to check the security audit." No automatic retry.

### 3.6 Roles (`access.roles`)

```text
← Roles & Access
Roles
Sets of permissions you give people together.
[ New role ]                                  [ ] Show archived
┌───────────────────────────────────────────────────────────────┐
│ «Media team»                                                   │
│ «Runs the livestream and signage.»                             │
│ «6» permissions · Everywhere                                   │
├───────────────────────────────────────────────────────────────┤
│ «Youth leader»                                    Archived     │
│ «4» permissions · In one «example.board» at a time             │
└───────────────────────────────────────────────────────────────┘
```

- **Data:** `GET /api/v1/roles?includeArchived=` **[today]**. Show archived is remembered in the URL.
- **New role** appears with `access.editRoles` **[0097]**.
- **Assigners without it** see the cards read-only, with the hint "To give someone a role, open their
  access from Roles & Access." Roles they cannot assign are not filtered out (0095 §5 allows it
  later). The assign dialog's refusal explains.
- **A role's scope type** shows its id until scope types have names (§14).
- **Empty:** "No roles yet. Create a role to give several permissions at once, such as Media team or
  Nursery worker." [New role]. There are no templates (D7).

### 3.7 A role

```text
← Roles
«Media team»                                                 (Archived)
«Runs the livestream and signage.»                [ Edit name and description ]

┌ Where it applies ─────────────────────────────────────────────────┐
│ Everywhere — or — In one «example.board» at a time                 │
│ [ Change ]  (only while nobody holds it)                            │
└───────────────────────────────────────────────────────────────────┘
┌ Permissions («6») ───────────────────────────── [ Add permissions ] ┐
│ Signage                                                             │
│   Edit signage content                                    [Remove]  │
│   Publish to displays                                     [Remove]  │
│ Livestream                                                          │
│   Schedule streams                                        [Remove]  │
│ Also included: View signage, because of Edit signage content        │
└────────────────────────────────────────────────────────────────────┘
┌ Archive ──────────────────────────────────────────────────────────┐
│ Archiving stops this role giving anything to anyone who has it.    │
│ Assignments are kept. Unarchiving makes the ones still valid       │
│ count again.                                                       │
│                                                 [ Archive role ]   │
└───────────────────────────────────────────────────────────────────┘
```

- **Data:** `GET /api/v1/roles/:roleId` **[today]**, and the catalog for descriptions, modules,
  scope types, and `implies` **[0097]**. Every control needs `access.editRoles`. Others see the page
  read-only.
- **Edit name and description:** a small dialog. `PATCH` **[today]**, with no typed confirmation: it
  changes no access (0091 §4).
- **Where it applies, Change:** `PUT …/scope-type` **[today]**.
  - **The choices** are the scope types every permission in the role accepts **now**: the
    intersection of their catalog `acceptedScopeTypes` (§7.5), never their `approved.scopeTypes`.
  - **A role holding `roles.assign` or `grants.manage`** therefore offers the running, reviewed
    types those accept, as long as its other permissions accept them too.
  - **A choice is informational.** The store checks again (`ROLE_PERMISSION_SCOPE_NOT_ACCEPTED`).
  - **`409 ROLE_SCOPE_TYPE_IN_USE`:** "Someone has this role, so where it applies can't change.
    Remove its assignments first, or create a new role."
- **Add permissions:** a dialog with a searchable, grouped checkbox list, from the catalog. The
  filter text stays in the browser.
  - **Each entry** shows its description, module, and what it includes.
  - **A permission awaiting review** is shown disabled: "Waiting for review".
  - **For a role with a scope type,** a permission whose `acceptedScopeTypes` lacks that type is shown
    disabled: "Can't apply in one «type»".
  - **The catalog is not authority** (ADR 0097 §7). The dialog says: "You can add a permission only
    if you have it everywhere, with no end date. Ekklesia checks when you add it."
  - **Requests:** each permission is its own `POST`, one record each, sent in turn. On a partial
    failure: "Added 2 of 3", with the refused one and its reason (§3.12).
- **Remove:** `DELETE` **[today]**, with a confirmation dialog and no typing. "Remove «Publish to
  displays» from «Media team»? Everyone with this role loses it at once, unless something else gives
  it to them." `not-peer` is phrased as in §3.12.
- **"Also included"** comes from the catalog's approved `implies`. Dependencies are handled
  automatically (DESIGN.md §10.4).
- **Archive:** a `ConfirmationDialog` that requires typing the role's name (DESIGN.md §8.2 names
  Roles).
  - "Archive «Media team»? Everyone who has it stops getting its permissions at once. Their
    assignments are kept. Unarchiving makes the ones still valid count again."
- **Unarchive:** a plain confirmation, because it is the expanding edit (0091 §2).
  - "Unarchive «Media team»? Assignments of it that are still valid give its permissions again at
    once. Expired or removed assignments, and permissions waiting for review, stay off."

### 3.8 A new role (`access.editRoles`)

The fields are Name\*, Description, and Where it applies.
- **The choices:** Everywhere, or a scope type that at least one catalog permission accepts now
  (`acceptedScopeTypes`). Nothing is preselected: Everywhere is chosen deliberately, like any other
  choice.
- **Create** opens the role's page, where permissions are added one at a time.
- **Permissions that don't accept the role's type** are disabled there (§3.7). It uses
`POST /api/v1/roles` **[today]**, without `permissions`, so each permission is added and recorded on
its own, and each refusal is explained.

### 3.9 Assign a role (dialog)

```text
Assign a role to «Sam Rivera»
Role *            [ «Media team» ▾ ]                (archived roles are not offered)
Where *           ( ) In one «example.board»: [ «Youth» ▾ ]   (only for a role with a scope type)
                      Only areas you manage access in, and whose names you can see, are listed.
                  ( ) Everywhere: in every «example.board», not one     (only when available)
                  (nothing is preselected)
Ends              (•) No end   ( ) In 24 hours   ( ) In 7 days   ( ) Through Sunday
                  ( ) On [ 2026-12-02 ] at [ 18:00 ]       (your time zone: «America/Chicago»)
This role can give «Sam»:  Edit signage content · Publish to displays · Schedule streams
                          (+ included: View signage)
                          What «Sam» can actually do also depends on their Account and on each
                          permission's state.
Ekklesia checks that you can give this role here when you assign it.
                                    [ Cancel ]   [ Assign role ]  (or [ Assign everywhere ])
```

- **Request:** `POST /api/v1/role-assignments` **[today]**.
- **Where.** Nothing is preselected (ADR 0097 §8: Everywhere is never a substitute).
  - **"In one area"** is offered for a role with a scope type. Its choices come from
    `GET /api/v1/scope-choices?management=core.authorization.roles.assign&type=«type»` **[0097]**:
    `roles.assign`'s choices, never `grants.manage`'s.
  - **"Everywhere"** is offered only when it is independently available: the same route answers
    `everywhere: true`, with `type` omitted for a role with no scope type. That means the viewer's
    `roles.assign` reach is unscoped. A scoped manager is never offered it.
  - **Choosing Everywhere is deliberate:**
    - its label states the broader effect;
    - the button becomes "Assign everywhere";
    - for a role with a scope type, a warning-tone notice above the buttons says: "This gives the
      role in every «example.board», not just one."
  - **A role with no scope type, for a scoped manager:** "This role applies everywhere, and you
    manage access only in some areas, so you can't assign it here." The Assign button is disabled.
- **The four limits on "Where"** are kept apart. None of them ever turns into Everywhere:
  - **Coverage can't be determined** (`503 SCOPE_COVERAGE_UNAVAILABLE`): "Ekklesia can't work out the
    areas you manage right now, so none can be chosen. Try again later." It offers one manual Try
    again. Nothing else is offered in its place.
  - **The area can't be discovered** (unscoped reach, `everywhere: true`, no scopes): "The area you
    want can't be chosen in Settings yet. Ekklesia can only list areas for people who manage access
    in particular areas." "In one area" is shown disabled. Everywhere stays available only as its own
    deliberate choice, never recommended as the way round. #263 tracks discovery.
  - **A name can't be shown:** such areas are simply not listed. The dialog always says "Only areas
    whose names you can see are listed", and never gives a count.
  - **You can't delegate it there:** a listed area means only that your management reaches it.
    Whether this role can be given there is decided on Assign, and a refusal is explained (§3.12).
- **Ends presets** (DESIGN.md §10.5):
  - "Through Sunday" is the end of the coming Sunday, 23:59:59 in the viewer's time zone. On a
    Sunday, it is the end of that day;
  - the time zone is shown;
  - "No end" is the default.
- **The summary** says what the role **can contribute**: its permissions by description, with what
  they include, from the catalog. It is not a promise of the person's effective access. That also
  depends on:
  - the Account (deactivated, for example);
  - each permission's state (waiting for review, for example);
  - the scope type being accepted.

  The person's effective access is shown only by a deliberate inspection, or in their own Your
  access.
- **A deactivated Account** (when the page knows): a warning above the buttons, before anything is
  sent. "«Sam»'s Account is deactivated. This role does nothing until a host operator reactivates it,
  and then only if it is still valid." Assigning is still allowed (ADR 0097 §6).
- **A refusal** keeps the dialog open, with an inline notice (§3.12).
- **On success,** the dialog closes and the row appears, with no toast (DESIGN.md §7.4).

### 3.10 Give access directly (dialog)

The layout is the same as §3.9, with one permission, chosen from the catalog, instead of a role.
- **Request:** `POST /api/v1/grants` **[today]**.
- **Where.** Nothing is preselected, as in §3.9:
  - **"In one area":** first the kind of area, from the permission's `acceptedScopeTypes` (§7.5),
    then the area, from
    `GET /api/v1/scope-choices?management=core.authorization.grants.manage&type=«type»` **[0097]**.
    These are `grants.manage`'s choices, never `roles.assign`'s.
  - **"Everywhere":** only when that route answers `everywhere: true`. Choosing it is deliberate, as
    in §3.9, with the button "Give everywhere".
  - **A permission that accepts no scope type, for a scoped manager:** "This permission applies
    everywhere, and you manage access only in some areas, so you can't give it here."
  - **The same four limits** apply as in §3.9, and none turns into Everywhere.
- **The summary** says what the grant can contribute: the permission, and what it includes. It is not
  a promise of effective access, as in §3.9.
- **A deactivated Account:** the same warning as §3.9, naming the permission.
- **`409 AUTHORIZATION_GRANT_PERMISSION_SUSPENDED`:** "«Edit boards» is waiting for review, so it
  can't be given now." With `access.review`, a link: Open the review.

### 3.11 Change the end, and remove

- **Change end:** a dialog with the §3.9 presets, the current end, and "No end".
  - Request: `PUT …/expiry` **[today]**.
  - When it moves later or is removed: "Giving it for longer counts as giving it again, so your own
    access must last at least as long."
- **Remove a role assignment:** a `ConfirmationDialog`. "Remove «Media team» from «Sam»? They lose
  what it gives here at once. You can assign it again later."
  - **Typing the role's name** is also required when the role includes any `core.authorization.*`
    permission (administrative, 0091 §1): "This role includes managing access. Type «Media team» to
    confirm."
  - Request: `POST …/revoke` **[today]**.
- **Remove direct access:** the same, naming the permission. Typing is required for an
  administrative permission.
- **After removing,** the row moves under "Ended recently".

### 3.12 Refusals, coverage, and failures, in plain words

These are inline notices, in the dialog or panel where they happened. Each says what failed, what
to do, and whether to retry (DESIGN.md §7.3). The technical code is under "Details", for
administrators.

| Answer | Message |
| --- | --- |
| `not-permitted` | "You can't manage this here. It's outside what you manage." |
| `not-held` (with `permission`) | "You can only give access you have yourself. You don't have «Publish to displays» here." |
| `held-too-briefly` | "Your own access to «Publish to displays» ends sooner than this. Choose an earlier end, or ask someone whose access lasts longer." |
| `administrative-scoped` | "Managing access can only be given by someone who has it everywhere, not only in one area." |
| `not-peer` | "This includes managing access you don't have everywhere, so you can't remove it. Ask an administrator who does." |
| `404` (any change by id) | "This no longer exists, or it's outside what you manage." The list reloads. One message for both, because the server answers both alike (0095 §5) |
| `409` suspended | "«Edit boards» is waiting for review, so it can't be given now." Link: Open the review (`access.review` only) |
| `ROLE_ASSIGNMENT_ALREADY_EXISTS` | "«Sam» already has this role here." |
| `ROLE_PERMISSION_SCOPE_NOT_ACCEPTED` | "«Edit boards» can't apply in one «example.board», so it can't be in this role." |
| `ROLE_ARCHIVED` | "This role is archived. Unarchive it first." |
| `AUTHORIZATION_EVALUATION_FAILED`, `PRINCIPAL_RESOLUTION_FAILED` | "Couldn't check access just now. Nothing was changed. Try again." |
| `CROSS_SITE_REQUEST_REFUSED` | "This page must be opened from «church name» itself. Open Settings and try again." |
| `403 AUTHORIZATION_DENIED` | With a `permission` whose description resolves: "You don't have permission to «edit roles»." Otherwise: "You don't have permission to do this." (§3.16) |

**Delegation refusals keep their own messages.** A gate's generic denial never stands in for one.

**`503 SCOPE_COVERAGE_UNAVAILABLE`** in a listing (0095 §5). It answers the same for whoever is
listed, and may persist. The panel replaces the list:

```text
┌ We can't show this list right now ────────────────────────────────┐
│ Ekklesia can't confirm everything you manage at the moment, so it  │
│ shows nothing rather than an incomplete list.                       │
│                                                                    │
│ You manage access in: «Youth» · «Kids»                              │
│                                                                    │
│ You can still assign roles and give access in «Youth» and «Kids»   │
│ themselves. Areas within them may be refused until this is fixed.  │
│                                                        [ Try again ]│
└───────────────────────────────────────────────────────────────────┘
— after a second failure in this visit, Try again becomes a link, and the panel adds —
│ This can last until the module that organizes these areas is       │
│ updated, or your access changes. Ask someone who manages access     │
│ everywhere, or your host operator, if you need the list now.        │
```

- **"You manage access in"** is display only, from the viewer's own access listing (§1.5): the
  labelled scopes of their management holdings. Unlabelled ones are left out. The `503` names no
  module and no cause, by design.
- **What still works:**
  - **at the viewer's own scopes:** assigning and giving, which need no directory question (0095 §4,
    step 2);
  - **at a scope within them:** the change still needs `contains`. If the directory is what failed,
    the change is refused (`not-permitted`), because coverage fails closed;
  - **removing:** it needs an id, which only the list gives. So removal waits.
- **Retrying is manual,** never automatic, and never on a timer.

**The four scope limitations are told apart** wherever scopes appear:

| Situation | Where | What the page says |
| --- | --- | --- |
| Coverage can't be determined | listings, scope choices (`503`) | the panel above, or §3.9's notice |
| Areas can't be discovered | scope choices, for unscoped reach | "The area you want can't be chosen in Settings yet." Everywhere is never suggested instead |
| A name can't be shown | choices omit it; lists say "an area whose name you can't see" | "Only areas whose names you can see are listed." |
| You can't delegate it there | on submit (`not-held`, `administrative-scoped`, `held-too-briefly`) | the refusal's own message. A listed area is never described as proof |

### 3.13 Your access

```text
← Account
Your access
What you can do in «church name», and why.

Show: ( What you can do ) ( Limited or ended )
Signage
  Edit signage content       From your role «Media team» · ends «30 Nov»
  View signage               Included because you can edit signage content
Groups
  Manage group members       Only in «Youth» · from your role «Youth leader»
Platform
  Change your own account    Everyone who is signed in can

┌ Can I…? ─────────────────────────────────────────────────────────┐
│ [ Choose something you want to do ▾ ]   Where [ Anywhere ▾ ]      │
│                                                      [ Check ]    │
│ → "Yes. Your role «Media team» lets you, until «30 Nov»."         │
└──────────────────────────────────────────────────────────────────┘
```

- **Data:** `GET /api/v1/account/access`, and `…/explain?permission=&scope=` **[today]**. Neither is
  recorded.
- **Choices:**
  - **"Choose":** the permissions in the listing;
  - **"Where":** Anywhere, or one of the viewer's own scopes that has a label.
- **A holding with no label** shows in the listing as "Only in one «type» area", with the viewer's
  own stored id under Technical details (0092, 0095 §7). It is not offered under "Where".
- **The platform owner** sees one line first: "You're a platform owner, so you can do everything."
  The listing follows, every permission "As a platform owner" (0092 §3).
- **A deactivated Account** never sees this page, because it cannot sign in.
- **The account home page** gains a card: "Your access: what you can do, and why."

**Plain-language copy.** The same copy is used for Your access and an inspector's view (with "they"
for "you").

| Evaluator value | Copy |
| --- | --- |
| source `role` | "From your role «name»" |
| source `grant` | "Given to you directly" |
| source `relationship-grant` | "Given to you automatically by a module" (0092 §3 names no module yet) |
| `includedBy` | "Included because you can «description of the including permission»" |
| `baseline` `authenticated` / `public` | "Everyone who is signed in can" / "Everyone can" |
| source `platform-owner` | "As a platform owner" |
| a scope | "Only in «label»". To an inspector: "Only in a scope you can't view" |
| `expiresAt` | "ends «date»", with the time when it is today or tomorrow |
| outcome `no-source` | "Nothing gives you this." Hint: "Ask someone who manages access." |
| outcome `dormant` | "Switched off: the module it belongs to was removed." |
| outcome `pending-review` | "Waiting for review: its module came back, and an administrator hasn't decided yet." |
| outcome `deactivated` | "This Account is deactivated, so it can do only what everyone can." |
| outcome `no-record` | "This isn't something Ekklesia recognizes." |
| near miss `expired` | "Ended «date»: it was given only until then" |
| near miss `revoked` | "Removed recently" (the listing carries no removal date) |
| near miss `role-archived` | "The role «name» is archived" |
| near miss `other-scope`, in a **listing** | A holding (§1.5): "Only in «label»", among what you can do |
| near miss `other-scope`, in an **explanation** at a scope | "You have it only in «label», not here" |
| near miss `scope-type-not-accepted` | "No longer applies: it can't be limited to that kind of area any more" |
| near miss `relationship-not-approved` | "Waiting for an administrator to approve automatic access from its module" |
| near miss `permission-suspended` | "Would apply again if the permission is restored" |

**Permission names** are their descriptions. The id is shown only under "Technical details"
(DESIGN.md §10.1).

### 3.14 Permission review (`access.review`)

```text
← Roles & Access
Permission review
Permissions that changed when a module was removed, came back, or was updated. Nothing waiting
here gives anyone access until it is decided.

Example boards («example»)
┌──────────────────────────────────────────────────────────────────┐
│ «Edit boards»                                     Came back       │
│ Its module returned. Access given before is kept, and stays off   │
│ until your host operator turns it back on.                        │
│ «3» Accounts · «2» roles · «1» direct grant                       │
└──────────────────────────────────────────────────────────────────┘
Platform
┌──────────────────────────────────────────────────────────────────┐
│ «Inspect access»                             Switched off         │
│ …                                                                 │
└──────────────────────────────────────────────────────────────────┘
```

- **Data:** `GET /api/v1/permission-reviews` **[today]**, grouped by `moduleId`, with `null` as
  Platform.
- **Each kind** has its own badge and one sentence:
  - **`dormant`, "Switched off":** "Its module was removed. Access given before is kept on record,
    and gives nothing. If you removed the module on purpose, nothing needs doing." It uses the
    neutral tone, never warning or danger: an intended removal is not a fault (task 17c).
  - **`returned`, "Came back":** as in the wireframe.
  - **`expansion`, "Asks for more":** "An update would let it include more, apply in more places,
    apply to more people, or be given automatically by its module. What was approved before stays
    in force until the wider version is accepted."
- **Empty:** "Nothing to review. When a module is removed, comes back, or asks for wider access, it
  appears here."

**A review item:**

```text
← Permission review
«Edit boards»                                              Came back
Technical name: example.boards.edit · from «example» «1.2.0» → «1.3.0»
(when not registered: "The installed software no longer declares it.")

┌ What changed ─────────────────────────────────────────────────────┐
│ Who has it by default   Only people given it   (unchanged)         │
│ Where it can apply      + «example.board»     (added)              │
│ What it includes        + View boards          (added)             │
│ Given automatically     Its module could now give it automatically │
│                         to people it relates (added)               │
│ Description             changed  ▸ show both                       │
│ ▸ Compare: approved · waiting · installed now                      │
└───────────────────────────────────────────────────────────────────┘
┌ Who it affects (counts only) ─────────────────────────────────────┐
│ «3» Accounts directly: «2» role assignments, «1» direct grant,      │
│   «0» automatic grants · listed in «2» roles                        │
│ «1» more through permissions that include it («1» role)             │
│ By default: only people given it                                    │
│ Kept but not in effect: «1» archived role's assignment,             │
│   «1» deactivated Account, «0» at a kind of area it no longer       │
│   accepts, «0» only through a switched-off permission,              │
│   «0» automatic grants not approved                                 │
│ «1» at an area with no recognizable kind                            │
│ Areas no installed module provides: «example.room»                  │
│ Included by: «Manage boards» (so it can't start fresh)              │
└───────────────────────────────────────────────────────────────────┘
┌ Access management it would restore ───────── (only when non-zero) ─┐
│ Deciding this also lets «2» people manage roles or access in «1»    │
│ more kind of area: «2» role assignments and «0» grants of assigning │
│ roles, «1» grant of giving access. «1» automatic grant holds        │
│ management but never hands it on. Kept but not restored: «0»       │
│ archived, «0» deactivated.                                          │
└───────────────────────────────────────────────────────────────────┘
┌ What can be done ─────────────────────────────────────────────────┐
│ Keep it switched off                          [ Keep switched off ] │
│   Records your decision. Changes nobody's access.                   │
│                                                                     │
│ Your host operator decides the rest on the server:                  │
│  • Turn it back on: makes the access given before count again,      │
│    where it is still valid.                                         │
│    docker compose run --rm migrations node                          │
│      core/dist/cli/permission-records.js --reactivate               │
│      --permission «id»                                     [Copy]  │
│  • Start fresh: removes it from «2» roles and ends «1» grant and     │
│    «0» automatic grants.                                            │
│    … permission-records.js --start-fresh --permission «id»  [Copy]  │
│  Add --dry-run to check a command first, without changing anything. │
│  ▸ From a source checkout: pnpm permissions:reactivate -- …         │
│  In the operator guide: "Recovering suspended permission records".  │
└───────────────────────────────────────────────────────────────────┘
```

- **Data:** `GET /api/v1/permission-reviews/:permissionId` **[today]**. Only the host actions the
  item lists are offered.
- **Every field the item carries** is shown or deliberately left out:

  | Field | Shown as |
  | --- | --- |
  | `permission` | the technical name, beneath the description |
  | `moduleId` | the group, and "from «module»"; `null` is Platform |
  | `kind` | the badge and its sentence |
  | `state` | not shown: `kind` already says it (`dormant`; `pending_review` as "Came back"; `active` as "Asks for more") |
  | `registered` | "The installed software no longer declares it", when false |
  | `approved`, `pending`, `current` | What changed compares `approved` with `pending`, or else `current`. Compare shows all three, each **labelled**: approved, waiting, installed now. A waiting declaration is never shown as approved |
  | `changes.baseline` | Who has it by default. `looser` uses the warning tone |
  | `changes.relationshipGrantable` | Given automatically. `added` uses the warning tone (ADR 0096 §7). `removed`: "Its module could no longer give it automatically" |
  | `changes.scopeTypesAdded`, `…Removed` | Where it can apply, with + and − |
  | `changes.impliesAdded`, `…Removed` | What it includes, with + and −, described from the catalog |
  | `changes.descriptionChanged` | Description: changed, with both under a disclosure |
  | `changes = null` | "Nothing to compare it with: the installed software doesn't declare it." |
  | `affects.accounts`, `direct`, `indirect` | Who it affects, as counted |
  | `affects.roles` | "listed in «n» roles", and "«n» role" for indirect |
  | `affects.baseline` | By default |
  | `affects.ineffective.*` | Kept but not in effect, each of its five counts, zero counts hidden |
  | `affects.references` | in Start fresh: what it would remove |
  | `affects.untypedScopes` | "«n» at an area with no recognizable kind", when non-zero |
  | `managementRestored` | its own panel, only when any count is non-zero (0095 §3) |
  | `impliedBy` | Included by, and why Start fresh is absent (0093 §4) |
  | `scopeTypesWithoutOwner` | Areas no installed module provides |
  | `hostActions` | the host commands, in order |

- **The warning tone** is used for exactly two differences: a looser baseline, and being newly given
  automatically. Each widens who holds the permission without an administrator's own grant.
- **Keep switched off** is a plain confirmation dialog, because it changes no access: "Keep «Edit
  boards» switched off? This records your decision. Nobody's access changes, and your host operator
  can still turn it back on." It uses `POST …/keep-dormant` **[today]**, offered only for `dormant`
  and `returned`.
- **Reactivation's wording:** "makes the access given before count again, where it is still valid".
  0089's intersection, and the evaluator, decide what counts.
- **Commands** are 0093 §2's, built safely (§3.17).

### 3.15 Settings → System

System is still a placeholder. It gains one card, for viewers who can open System and hold
`roles.manage` (`access.review`), when something waits: "«2» permissions wait for review", with a
link to Permission review **[today]**. Doctor-in-the-browser stays deferred.

### 3.16 Denials elsewhere in the Dashboard

A route-level `403 AUTHORIZATION_DENIED` may carry `permission`: its gate's one permission, for a
signed-in Account **[0097]**, ADR 0097 §10.
- **With `permission`:** the shell asks the viewer's own explanation
  (`…/account/access/explain?permission=`, unrecorded) **[today]**, at most once per permission and
  page visit. With the description: "You don't have permission to «edit roles». Ask someone who
  manages access." A link goes to Your access.
- **Generic copy, "You don't have permission to do this.":**
  - when there is no `permission`;
  - when the explanation fails, is refused, or names no description;
  - for a permission the shell already failed to explain during the visit.
- **No loops:** an explanation request's own failure is never explained, never retried by itself,
  and never sends another request.

### 3.17 Host commands

Host commands are copyable text only (D15), inside the Status panel's instructions, which are closed
by default (§3.3):
- **the reference deployment's form first,** as `deploy/README.md` gives it;
- **the source checkout's `pnpm` form** under a disclosure;
- **the operator guide's section** named by its title. The Dashboard does not host the guide.

**Built from a fixed template and identifiers:**
An identifier must be safe both from the shell and from being read as an option. Escaping alone does
not stop a value that begins with `-` from being read as a flag, by the command or by a tool in
between (ADR 0097 §12).
- **Permission and module ids** are used only after they parse under their contract schemas. Those
  begin with a lowercase letter and allow no shell metacharacters.
- **An Account identifier** is used only when it matches `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`: it
  begins with a letter or digit, never `-`.
  - **Anything else** gets no command, and no quoted or escaped form. The instructions say: "This
    Account's ID can't be used safely in a command. Ask your host operator to find this Account by
    its sign-in email."
- **Every identifier follows its option** (`--account «id»`, `--permission «id»`), never where the
  command reads options.
- **Nothing is executed:** Copy writes text to the clipboard on the user's click.

---

## 4. User journeys

**J1. The platform owner gives a volunteer a role for a week.**
1. Settings → Accounts. Search "jo", then press Search. Open Jo Chen.
2. Open in Roles & Access. On the Roles tab, choose Assign a role.
3. Choose Media team (a role with no scope type), then choose Everywhere deliberately: nothing is
   preselected. Then In 7 days. The summary lists what the role can give Jo.
4. Assign role. The row appears: "Ends «2 Dec»."

**J2. A youth leader with `roles.assign` in Youth adds a helper.**
1. The sidebar shows Roles & Access, because the Settings response lists it.
2. Find an Account: they type the helper's address and press Find. It is found, shown by the typed
   address, because they cannot read names.
3. Open their access. The Roles tab shows only rows in Youth.
4. Assign a role: Youth helper, in one group, Youth (from `roles.assign`'s scope choices), Through
   Sunday.
5. If their listing is unavailable, the §3.12 panel says they can still assign in Youth itself. Step
   4 works.

**J3. An inspector answers "Why can't Sam publish to displays?"**
1. Roles & Access → Find an Account. Press Find, then Open their access. Nothing is inspected yet.
2. What they can do: the page says the view is recorded. Show what they can do.
3. "Publish to displays: Ended 20 Nov: it was given only until then."
4. Check something specific → Publish to displays: "No. Nothing gives Sam this now. The role Media
   team ended on 20 Nov."

**J4. A member checks whether they can schedule streams.**
1. Account → Your access → Can I…? → Schedule streams → Check.
2. "No. Nothing gives you this. Ask someone who manages access."

**J5. A volunteer leaves. The owner wants their Account switched off.**
1. Settings → Accounts → the volunteer → Status.
2. The panel says, in one sentence, what deactivation does and that a host operator does it. Open
   Deactivation instructions for the consequences and the command with the Account's id. Copy it,
   and send it to the host operator.
3. After it runs, a reload shows Deactivated.
4. Optionally, Open in Roles & Access and remove their roles. The banner says removal still works.

**J5b. The volunteer comes back.**
1. Settings → Accounts → the volunteer. The Status panel says reactivation restores sign-in and any
   access that is still valid; Reactivation instructions say what stays off.
2. Open in Roles & Access first, and remove anything they should no longer have.
3. Copy the reactivate command for the host operator. After it runs, a reload shows Active.

**J6. A module returns after a reinstall.**
1. Doctor says "Permission review: 2 waiting (information only)", with each item's Settings link or
   path (§10).
2. An administrator opens the item, reads What changed and Who it affects, and decides.
3. To restore: copy the reactivate command, with `--dry-run` first, for the host operator. To end it:
   keep it switched off, or ask for start fresh.

**J7. An editor adds a permission they don't hold everywhere.**
1. On a role's page, Add permissions. The catalog lists it, with the note that Ekklesia checks on
   adding.
2. They add it: "You can only give access you have yourself…". Nothing changes.

**J7a. A scoped manager finds a deactivated Account.**
1. Find an Account: the result is marked Deactivated. "Only a host operator can reactivate it."
2. Open their access. Only rows in the manager's coverage appear, as for anyone.
3. Assign a role: the dialog warns that it does nothing until reactivation, and then only if still
   valid.

**J8. A scoped manager's listing is persistently unavailable.**
1. The Roles tab shows the §3.12 panel. Try again fails again.
2. The panel explains it may last, and that assigning in their own areas still works. Nothing
   retries by itself.

**J9. The platform owner wants to assign at one scope.**
1. Assign a role with a scope type. "In one area" is shown disabled: "The area you want can't be
   chosen in Settings yet." Nothing is preselected.
2. Settings does not suggest Everywhere instead. If the owner nonetheless means every area, they
   choose Everywhere deliberately, read "This gives the role in every «example.board», not just one",
   and press "Assign everywhere".
3. Otherwise they cancel, and ask a manager of that area. #263 tracks discovery.

---

## 5. Responsive layouts

The navigation breakpoint is ADR 0058's: 48em. Pages adapt to their content width:

| | Phone (< 48em) | Tablet (48em to 80em) | Desktop (≥ 80em) |
| --- | --- | --- | --- |
| Navigation | drawer, same hierarchy | collapsible sidebar | sidebar |
| Lists | full-width cards, actions in a ⋯ menu | cards, primary action visible | cards, at most ~64rem wide for reading |
| Account access tabs | a scrollable segmented control | `Tabs` | `Tabs` |
| Dialogs | full-height sheets, with the action bar fixed at the bottom | centred, ~32rem | centred, ~36rem |
| Role page | one column: where, permissions, archive | one column | two columns: permissions (main); where and archive (side) |
| Review item | stacked panels; command blocks wrap | stacked | What changed and Who it affects side by side |
| Search and Find | input full width, button below | in a row | in a row |
| Status panels and commands | commands wrap at any character, Copy beneath | Copy beside | Copy beside |

- **Touch targets** are at least the `control.height-md` token on coarse pointers, as `packages/ui`
  sizes them.
- **No horizontal scrolling** on any page at 320 px (DESIGN.md §6.3).

---

## 6. Light and dark appearance, and accessibility

- **Colours** come only from `@ekklesia/design-tokens` (ADR 0039). There are no new colours. Badges
  use the existing tones:
  - positive: Active;
  - neutral: Deactivated, Archived, and Switched off;
  - informational: Came back, and Asks for more;
  - warning: a looser baseline, or newly given automatically.
- **Status is never colour alone.** Every badge has text, and a dot or icon with a text equivalent.
- **Command blocks** use the sunken surface and monospace tokens, with a visible border in both
  themes and in forced colours.
- **Contrast:** WCAG AA in light, dark, and system modes, for every new combination.
  `packages/ui`'s `forced-colors` rules apply.
- **Reduced motion:** dialogs and sheets follow the tokens' reduced-motion values.
- **Keyboard and screen readers:**
  - every page works by keyboard: Enter submits Find and Search, Escape closes a dialog, and focus
    returns to the opener;
  - tabs, dialogs, and live regions have their roles;
  - buttons are named with their object ("Remove Media team from Sam Rivera");
  - a typed confirmation's label says exactly what to type;
  - text zoom works to 200%.

---

## 7. Authorization and API matrix

| UI element | Route | Needs | Recorded | Status |
| --- | --- | --- | --- | --- |
| Sections and views in the navigation | `GET /api/v1/dashboard/settings` | signed in; each entry by its route's own check | no | [0097] |
| Directory, search | `POST /api/v1/accounts/directory` | the directory gate (owner now; task 21 swaps it) | **yes**, `account.directory.read`, before answering; limited first | [0097] |
| An Account's details | `GET /api/v1/accounts/:userId` | the same gate | **yes**, the same | [0097] |
| Account status: deactivate, reactivate | **none**: host command only, shown as copyable text | host access, as the database owner role | by the command | today (host) |
| Find an Account | `POST /api/v1/accounts/lookup` | `roles.assign` or `grants.manage` reach; `access.inspect`; owner | **yes**, `account.lookup`, before answering; limited first | [0097] |
| Names | `POST /api/v1/accounts/display-names` | `core.accounts.display-names.read` | no | [0097] |
| Permission catalog | `GET /api/v1/permissions` | `roles.manage`; `roles.assign` or `grants.manage` reach | no | [0097] |
| Scope choices | `GET /api/v1/scope-choices?management=&type=` | reach with **that** management permission | no | [0097] |
| Roles list, role page | `GET /api/v1/roles[/:id]` | `roles.manage`, or `roles.assign` reach | no | today |
| New, edit, scope type, add, remove, archive, unarchive | the role routes | `roles.manage`, with 0091's rules | yes, by the store | today |
| Roles tab | `GET /api/v1/role-assignments?userId=` (+ `scopeLabel`) | `roles.assign` reach | no | today, [0097] labels |
| Assign, change end, remove | the assignment routes | `roles.assign` reach, then 0091 and 0095 §4 | yes | today |
| Direct access tab | `GET /api/v1/grants?userId=` (+ `scopeLabel`) | `grants.manage` reach | no | today, [0097] labels |
| Give, change end, remove | the grant routes | `grants.manage` reach, then the rules | yes | today |
| What they can do | `GET /api/v1/accounts/:id/access` | `access.inspect` (owner by bypass) | **yes**, before answering | today |
| Check something specific | `…/access/explain?permission=` | the same, no scope | **yes** | today |
| Your access, Can I…? | `GET /api/v1/account/access[/explain]` | `core.account.self.manage` | no | today |
| Permission review | `GET /api/v1/permission-reviews[/:id]` | `roles.manage` | no | today |
| Keep switched off | `POST …/keep-dormant` | `roles.manage` | yes | today |
| Recovery, start fresh, accept | none: host commands | host access | by the command | today (host) |
| A denial's permission | `403 AUTHORIZATION_DENIED` gains `permission` | each route's own gate | as each route | [0097] |
| Doctor's review lines | `pnpm doctor` (`permissions.review`) | host | no | [0097], in 19d |

### 7.1 The new routes in detail

| | Directory | One Account | Lookup | Display names | Catalog | Scope choices |
| --- | --- | --- | --- | --- | --- | --- |
| Request | `POST`, `{ query?, status?, cursor?, limit? }` | `GET`, the path's id | `POST`, exactly `{ email }` | `POST`, `{ ids }` (≤ 100) | `GET` | `GET`, `?management=&type=`; `type` may be omitted |
| Refused first | cross-site; `Origin`; body limit | cross-site | cross-site; `Origin`; body limit | cross-site; `Origin`; body limit | — | — |
| Limited (before the gate) | directory limit | directory limit | lookup limit | — | — | — |
| Gate | directory gate | directory gate | reach, `access.inspect`, or owner | `display-names.read` | `roles.manage` or reach | reach with `management` |
| Recorded | `account.directory.read` (§7.3) | the same | `account.lookup` (§7.2) | no | no | no |
| Fails closed | `503 ACCOUNT_DIRECTORY_NOT_RECORDED` | the same | `503 ACCOUNT_LOOKUP_NOT_RECORDED` | — | — | — |
| Answers | Accounts, `nextCursor` | one Account, `onlyActivePlatformOwner` | `{ match: null }` or `{ match: { id, status, displayName? } }` | `{ names: { id: name or null } }` | per permission: `approved` (recorded declaration), `acceptedScopeTypes` (now, §7.5), module, state, flags | `{ everywhere, scopes: [{ scope, label }] }`; without `type`, `scopes` is empty and no coverage is computed |
| Never | Person data, sessions, sign-in methods, authorization | the same | stored email, other addresses, Account details, roles, grants, access | email, status | pending declarations as approved; holders; counts; scopes | hidden or unlabelled scopes; counts of them |
| Errors | `400`, `403`, `429`, `503` | `403`, `404 ACCOUNT_NOT_FOUND`, `429`, `503` | `400`, `403`, `429`, `503` | `400`, `403`, `503` | `403`, `503` | `400`, `403`, `503 SCOPE_COVERAGE_UNAVAILABLE` |
| Cache | `no-store` | `no-store` | `no-store` | `no-store` | `no-store` | `no-store` |

**Additive changes to existing responses:**
- **`scopeLabel` on assignment and grant rows:** resolved after filtering and paging, for the viewer.
  A failure omits it.
- **The Settings response's** `accounts` and `access` sections, and its `access` object.
- **`permission`** on route-level `AUTHORIZATION_DENIED`.

Assignment, grant, and inspection responses gain **no Account field** (ADR 0097 §4).

**Refusals that are not audited** (the maintainer's decision). Refusals of the catalog, scope-choice,
and display-names routes are not audited:
- **Why:** they return metadata, choices, or names, and are not rate-limited, so recording their
  refusals would be an unbounded audit-write path.
- **What stays audited:** this removes no existing audit requirement. Every route that records its
  refusals today still does (ADR 0097 §8).

### 7.2 The exact-email lookup's contract

**Order of checks.** Each runs only if the earlier ones pass:

| # | Step | Refused with | Recorded | Counted |
| --- | --- | --- | --- | --- |
| 1 | Cross-site (`Sec-Fetch-Site: cross-site`) | `403 CROSS_SITE_REQUEST_REFUSED` | no | no |
| 2 | Trusted `Origin`, then the body limit | the existing answers | no | no |
| 3 | An authenticated Account | `403 AUTHORIZATION_DENIED` | **no**: there is no actor | no |
| 4 | The lookup limit, both windows, admitted and counted atomically | `429 ACCOUNT_LOOKUP_RATE_LIMITED`, `Retry-After` | at most one `rate-limited` record per Account in any rolling hour | admitted requests only |
| 5 | Gate: `roles.assign` or `grants.manage` reach (delegable), `access.inspect`, or owner; also whether the viewer holds `core.accounts.display-names.read` | `403 AUTHORIZATION_DENIED` | `refused`, `not-permitted`, no target | yes (at step 4) |
| 6 | Body: exactly `{ email }`, one string ≤ 254 characters, shaped as identity accepts | `400 INVALID_REQUEST` | **no** | yes |
| 7 | Lookup: identity's normalization (trim, lowercase), exact comparison, the Account and its status | `503 ACCOUNT_LOOKUP_FAILED` | no | yes |
| 8 | Record `account.lookup` | `503 ACCOUNT_LOOKUP_NOT_RECORDED`. The read happened, and its result is withheld | the record | yes |
| 9 | Answer `{ match }` | — | — | — |

**The malformed-request rule.** A request that reaches step 6 and fails writes no record. A request
refused earlier, at the gate, follows step 5's recording, which step 4 bounds.

**The limit:**
- **20 admitted requests** in any rolling 10 minutes, and **100** in any rolling 24 hours, per acting
  Account. The key is the Account, so all its sessions share it.
- **A limited request** is not counted, and nothing is looked up.
- **One answer past either window:** `429`, `{ "code": "ACCOUNT_LOOKUP_RATE_LIMITED" }`, and
  `Retry-After`, whatever the address and whether it exists.

**The audit action `account.lookup`** (category `account`, `administrative`, `actionVersion` 1):

| Field | Succeeded | Refused at the gate | Refused by the limit |
| --- | --- | --- | --- |
| actor | the acting Account | the acting Account | the acting Account |
| subject, target, permission | none | none | none |
| metadata | `found` (boolean) | none | none |
| reason code | — | `not-permitted` | `rate-limited` |

- **The established audit context fields** are kept. None of them holds an address.
- **Never recorded:** the address, any part or hash of it, the found Account's identifier, or its
  display name.

**Audit writes per acting Account:** at most **21** in any 10 minutes, and **124** in any 24 hours.
Steps 1, 2, 3, 6, and 7 never write.

**What the bounds promise.** They count the records each request causes, at the moment that request
is admitted or refused. They do not promise when each record's database write completes:
- **A success's record** is written before the answer.
- **A refusal's boundary record** is written after the response (0095 §5), so a slow write can commit
  later.

### 7.3 The directory's contract

**Order of checks,** for the list and the detail read: the same as §7.2, with:
- **step 4:** the directory limit;
- **step 5:** the directory gate;
- **step 6:** the directory's body, for the `POST`;
- **step 7:** the read (`503 ACCOUNT_DIRECTORY_FAILED`);
- **step 8:** `account.directory.read`. If it cannot be written: `503 ACCOUNT_DIRECTORY_NOT_RECORDED`,
  and no Account data or `404` is returned.

**The limit,** separate from the lookup's:
- **120 admitted requests** in any rolling 10 minutes, and **1,000** in any rolling 24 hours, per
  acting Account, across its sessions;
- the list and detail reads share it;
- `429 ACCOUNT_DIRECTORY_RATE_LIMITED`, with `Retry-After`;
- **at most one `rate-limited` record** per Account in any rolling hour.

**The audit action `account.directory.read`** (category `account`, `administrative`, `actionVersion`
1):

| Field | List succeeded | Detail succeeded | Refused at the gate | Refused by the limit |
| --- | --- | --- | --- | --- |
| actor | the acting Account | the acting Account | the acting Account | the acting Account |
| subject, target | none | the Account read, when found | none | none |
| metadata | `operation: "list"`, `searched`, `statusFiltered`, `returned` (count) | `operation: "detail"`, `found` | none | none |
| reason code | — | — | `not-permitted` | `rate-limited` |

- **Never recorded:** search text, email addresses, display names, or the Accounts a list returned.
- **The detail read's subject** is the opaque id from its own path, so it reveals no address. It
  makes an owner's reading of one Account's email accountable.

**Audit writes per acting Account:** at most **121** in any 10 minutes, and **1,024** in any 24
hours, with the same meaning as §7.2's bounds.

### 7.4 The counters

Both limits share one implementation in `apps/api`, with separate state:
- **Keyed by Account identifier.** Each entry holds admitted times and the time of its last
  `rate-limited` record. Never an address or a search text.
- **Atomic admission:** the check and the count are one synchronous step, with no `await` between
  them, so concurrent requests can never be admitted past a limit.
- **Bounded storage:** at most the 24-hour limit's worth of times per Account, plus one, for Accounts
  that used the route in the last 24 hours.
- **Cleanup:** expired times are dropped on each access. A periodic sweep, with a timer that never
  holds the process open, removes empty entries.
- **Process-local:**
  - a restart resets the counters, the limits, and the write bounds;
  - several API processes would not share them;
  - the reference deployment runs one: `deploy/compose.yaml`'s single `api` service, with no
    replicas.
- **Not in task 19:** a database migration, or a distributed counter.


### 7.5 Scope types: approved and accepted

The catalog gives two facts per permission (ADR 0097 §7), and the pages never confuse them:

| Field | What it is | Used for |
| --- | --- | --- |
| `approved.scopeTypes` | the scope types the **approved declaration** records | showing the declaration as approved; the review's comparisons |
| `acceptedScopeTypes` | the scope types Core **accepts now** under its existing rules | the role editor's "Where it applies", "Add permissions" (enabling), and the grant dialog's kinds of area |

**How `acceptedScopeTypes` is computed.** By Core's shared rule, never a copy of it:
- **The predicate:** `acceptsScopeType`, over the same `ScopeTypeAcceptance` the evaluator and the
  stores receive:
  - `management`: `managementScopeTypes(declared by running modules, reviewedScopeTypesOf(records))`;
  - `installed`: every installed module's declared types.
- **The candidates:** `approved.scopeTypes` ∪ `management`.
- **Where:** one pure function in `core/src/authorization/`. The API passes the sets `server.ts`
  already builds. Nothing approves a type, and the evaluator is unchanged.

**What that gives:**

| Situation | An ordinary permission | `roles.assign`, `grants.manage` |
| --- | --- | --- |
| A running module declares type T, and its own active record approves T | accepted if its approved declaration names T | **accepted**, though T is not in their approved declarations |
| T's module is installed but disabled or blocked | accepted if its approved declaration names T | **not accepted** (not declared by a running module) |
| T's module is removed | not accepted (no installed owner) | not accepted |
| T's module returned, its records waiting for review | the scope rule still accepts T if the approved declaration names it. But the permission's own record is `pending_review`, so it is disabled ("Waiting for review") and gives nothing until reviewed | not accepted until review makes the owner's record active (T is not reviewed) |
| T is only in a pending declaration or a waiting expansion | not accepted; `awaitingReview` is true | not accepted |

**`acceptedScopeTypes` answers only the scope question.** Whether a permission can be added or
given at all is its `state` and `awaitingReview`. The pages read both.

**The stores still decide.** They check in their own transaction (`storeAcceptsScopeType`), so a
change in between is refused, and §3.12 phrases the refusal. The catalog is informational, and
confers no authority.
---

## 8. Privacy and security requirements

- **P1. No personal data in URLs, history, storage, telemetry, or logs.**
  - Emails, names, and search text are sent only in request bodies;
  - they are never written to the URL, history state, `localStorage`, `sessionStorage`, telemetry,
    or a log;
  - a lookup's typed address and a directory search text live in component memory only, and are
    forgotten when the page closes.
- **P2. No caching.** Every new route answers `Cache-Control: no-store`. The shell keeps no Account
  data after its page closes.
- **P3. Same-origin protections.** Cross-site requests are refused on the directory, detail, lookup,
  and names routes before their gates. Every new `POST` also needs the trusted `Origin` and the body
  limit before any authorization work.
- **P4. Recorded before answered.** The lookup, the directory, and the detail read are recorded
  first, and fail closed. Inspections stay as 0092 §6 says.
  - **Never recorded:** an email, a search text, a hash of either, a display name, a returned list,
    or the lookup's found Account.
  - **API logs and error reports** never carry them. No request body is logged.
- **P5. Inspections are deliberate.** What they can do loads only on its button, never after a
  lookup.
- **P6. Never more than the server gives.** The UI computes nothing about another Account's access,
  and decides no visibility itself. It renders the Settings response and each route's answer, and
  hiding is presentation only.
- **P7. Scoped delegates get nothing extra.** The page infers nothing from absence ("none" and
  "outside" read the same). After a `404`, a change by id reloads the list, and never retries with
  another id.
- **P8. No raw scopes.** No scope id is shown to an inspector, in a management list, or as a choice.
  A viewer's own unlabelled holding appears only in Your access's Technical details.
- **P9. Descriptions are text.** Permission descriptions, role names, labels, and display names come
  from modules and people. They are rendered as text, never HTML, with bidirectional controls
  isolated (`<bdi>` / `dir="auto"`).
- **P10. In-product confirmations.** No browser-native dialog. Archiving a role, and removing
  administrative access, need typed confirmation (§3.7, §3.11).
- **P11. Host commands.** They are built from a fixed template and validated identifiers that can
  never be read as options: they begin with a letter or digit, and have no escaped form (§3.17).
  They are copied only on the user's click, never executed, and never include a name or an email.
- **P12. No automatic retries** of `SCOPE_COVERAGE_UNAVAILABLE`, any `…_NOT_RECORDED`, or a `429`.
- **P13. Sanitized errors.** Messages are from §3.12. "Details" shows the code and the request id,
  and no other body field beyond `reason` and `permission`.
- **P14. Branding.** Copy uses the installation's name (ADR 0046), never "Ekklesia". The quoted copy
  writes "Ekklesia" only where the brand name goes.
- **P15. The lookup's abuse controls:**
  - exact matching, and one address per request;
  - the per-Account limits, counted before the gate and the lookup;
  - the record;
  - in the UI, no suggestions, recent searches, or autocomplete.
- **P16. Bounded audit writes:** the lookup (§7.2) and the directory (§7.3) have fixed write bounds.
  Rejected and malformed requests stay within them.
- **P17. One Account service.**
  - **Where:** the directory, the lookup, and display names read through `core/src/account/`.
  - **Matching:** the lookup uses identity's own email normalization, one shared function.
  - **Names:** display names use the existing resolver's checks.
- **P18. No enrichment.** Assignment, grant, and inspection responses carry no Account information.
  Names need `core.accounts.display-names.read`. Emails appear only in the directory, the Account's
  own information, and the address a viewer typed.
- **P19. No status changes from the browser.** No route, control, or confirmation performs
  deactivation or reactivation. The host command keeps all of 0088's safeguards.
- **P20. Denials disclose nothing new.** A denial's `permission` is its gate's established one, for a
  signed-in Account. Never a scope, a source, a resource's existence, or an inferred permission.

### 8.1 Accepted tradeoffs (the maintainer's decisions)

- **Account existence:** an authorized manager or inspector can learn whether an exact address
  belongs to an Account, inside or outside what they cover.
  - **What limits it:** the address must be exact, the per-Account limits apply, and every lookup is
    in the audit, with its actor and `found`.
- **Status:** they also learn whether that Account is deactivated. This limited further disclosure
  lets them understand why access they give would not work.
- **Nothing else:** not the name (without `core.accounts.display-names.read`), the stored email, what
  it holds, or anything beyond their coverage.
- **The owner sees every Account's name, email, and status,** and each such read is recorded.
- **Account status stays on the host** until a separately privileged boundary is designed (§14).
  That keeps 0088 §3's guarantee.
- **Unscoped managers cannot choose a scope in Settings** (#263).
- **The counters are process-local:** a restart resets them, and several processes would not share
  them.

---

## 9. Permission-review workflows

**Who does what.** Holders of `roles.manage` review in Settings. The host operator acts, on the
server (0093 §2). Settings never runs a host command.

```text
module removed ─► dormant ("Switched off")
                   ├─ intended: nothing to do, or record "Keep switched off" (in Settings)
                   └─ reinstalled ─► returned ("Came back")
                                      ├─ restore: host `permission-records.js --reactivate`
                                      ├─ end it: host `--start-fresh` (named ids only)
                                      └─ decide later: "Keep switched off" records it
update declares more ─► expansion ("Asks for more")
                          ├─ accept: host `--accept-expansion` (named ids only)
                          └─ not now: nothing changes; the approved declaration stays in force
```

- **The commands** are those the item's `hostActions` lists, each with `--dry-run` first.
- **After the operator acts,** a reload shows the item gone, or changed. A command can still refuse
  when the facts changed in between (0093 §1), so the page says: "The command checks everything
  again when it runs."
- **Suspended permissions elsewhere** link here, for `access.review` holders only:
  - the assign and give dialogs' `409` (§3.12);
  - "Waiting for review" in Your access;
  - the catalog's disabled entries;
  - inspections.
- **Counts only.** The item never lists Accounts (0093 §1). To see who is affected, an inspector
  inspects people one at a time, each inspection recorded.

---

## 10. Doctor's diagnostics (D5)

Doctor runs on the host and reads the permission records as the runtime role. It gains one check:

```text
permissions.review   pass   Permission review: 3 waiting (information only)
  dormant    example.boards.edit   module example removed — https://dash.example.org/settings/access/review/example.boards.edit
  returned   signage.publish       module signage returned — host: permission-records.js --reactivate --permission signage.publish
  expansion  example.boards.view   wider declaration pending — host: permission-records.js --accept-expansion --permission example.boards.view
```

- **`pass`** whenever the records can be read. Doctor's status contract and readiness are unchanged.
  A removed module's dormant permissions never make an installation unhealthy (task 17c).
- **Unreadable records:** a sanitized `skipped`, as Doctor's other database checks give. Never a
  `pass` that would claim nothing waits.
- **The three kinds** come from the review's own classification (`permission-review.ts`), so Doctor
  and Settings cannot disagree. The host command shown is the first of the item's `hostActions`.
- **Links:**
  - **with `EKKLESIA_DASHBOARD_ORIGIN` explicitly configured and valid** (ADR 0045's split
    origins), each line gives the absolute Settings link on that origin;
  - **otherwise,** it gives the relative path `/settings/access/review/<permission>`. Doctor never
    assumes the identity or API origin serves the Dashboard.
- **Commands are named by script,** as `deploy/README.md`'s prose does. Doctor cannot know whether it
  runs in the reference deployment or a source checkout.
- **What it prints:** permission ids, module ids, kinds, and counts. Never a description, scope type,
  `implies` target, Account, or SQL (0093 §2's sanitizing).
- **As built in 19d** (`core/src/diagnostics/permission-review-check.ts`):
  - **Every line** gives the kind, the permission id, what happened to its module, the first host
    command when the item lists one, and the link. The examples above give one or the other; both
    are printed, because the operator acts on the command and the administrator decides at the link.
    A dormant permission with no host action gives only its link.
  - **What happened** reads "«module»: no longer declared", "«module»: declared again, waiting for
    recovery", or "«module»: wider declaration pending" (or "platform: …"), never "removed" or
    "returned": the example above predates the correction in the review of #293.
  - **The review's input** is the API's own: Core's and every discovered module's declarations, the
    installed modules' scope types, and the running modules' scope types. A live test proves Doctor
    and the route agree on each item's kind, module, and first host action.
  - **An explicit origin is valid** when the identity configuration the API would start with accepts
    it (`createIdentityConfig`, the check `identity.configuration` reports). An origin the API would
    refuse, or a configuration that fails for another reason, gives relative links.
  - **Skipped, sanitized,** without a PostgreSQL connection or module discovery (the PostgreSQL checks
    need discovery too), and when the records can't be read.
  - **Only valid ids are printed.** The records are written by the runtime role, which modules share,
    and nothing in the database holds their ids to the grammar. A record whose permission or module
    id doesn't parse is counted, with no line, command, or link. The Dashboard's strict parser
    refuses such an answer whole, and says the review couldn't be read.

---

## 11. API gaps, decided

| # | Gap | Decision |
| --- | --- | --- |
| G1 | Account directory | **Approved:** owner only, behind one gate task 21 can swap. Recorded and limited (D9) |
| G2 | Finding an Account without a directory | **Approved:** exact sign-in email, explicit, minimal, recorded, and limited; inspectors included (D8, D13, D14) |
| G3 | Account status over HTTP | **Rejected:** both operations stay host commands, and 0088 §3 stands in full. Deferred to a separately privileged boundary, with task 21 |
| G4 | Names in management views | **Approved:** `core.accounts.display-names.read` |
| G5 | Permission catalog | **Approved** (D1) |
| G6 | Scope choices, and labels in lists | **Approved** (D2a, D2b). D2c deferred. Unscoped discovery tracked in #263 |
| G7 | Listing by role or by scope | **Deferred** (D3) |
| G8 | Settings visibility by reach | **Approved** (D4) |
| G9 | Doctor's review diagnostics | **Approved** (D5) |
| G10 | The System page | **Approved:** only the review card (D6) |
| G11 | Role templates | **Deferred** (D7) |
| G12 | The permission a denial names | **Approved, with safeguards** (D10) |

---

## 12. Implementation sequence (D12)

Four pull requests. Each is independently reviewed and merged by the maintainer before it is marked
complete. The API comes first.

1. **19a, Core read routes and their contracts.** All are read-only, and none writes an Account, its
   status, or authorization. It adds no page or link. Its shell change is the strict Settings parser
   accepting the new fields (§2.5).
   - **The routes:** the directory and detail read, with `account.directory.read` and their limit;
     the lookup, with `account.lookup` and its limit; display names; the permission catalog; and
     scope choices.
   - **Response changes:** listing labels, the Settings response, and denial permissions.
   - **Also:** `accounts` and `access` reserved, and the counters.
   - **Tests:**
     - route unit tests;
     - live PostgreSQL integration for record-before-answer and its failure;
     - the earlier-release verifier reading both new actions;
     - everything in §13's API list.
2. **19b, Your access, and Roles & Access.**
   - **Pages:** Your access; the overview with Find an Account; an Account's access, with its tabs
     and dialogs; roles, and a role.
   - **Phrasing:** the §3.12 messages, the coverage panel, and the denial phrasing.
   - **Shared UI:** `CopyField` in `packages/ui`.
3. **19c, Accounts.** The directory and an Account's details, with the explanations and the host
   commands for both operations. No status control.
4. **19d, Permission review, the System card, and Doctor's `permissions.review`.**

Each of 19b–19d enables only its own destinations and links (§2.5).

### 12.1 Implementation boundaries

Each piece has one owner, within the layers `pnpm boundaries` enforces (`repository-boundaries.md`):

| Layer | Owns | Never |
| --- | --- | --- |
| `core/` | **The Account read service** in `core/src/account/`: directory, one Account, lookup, and display names. The lookup shares identity's email normalization with `accountIdForEmail`; display names reuse `display-names.ts`. The service takes no authority, so task 21 changes no query. **Also:** the catalog's read of the permission records and registry, and its `acceptedScopeTypes` through the shared `acceptsScopeType`, `managementScopeTypes`, and `reviewedScopeTypesOf` (§7.5); `account.lookup` and `account.directory.read` in the audit catalog; and Doctor's `permissions.review`, reusing `permission-review.ts` | an HTTP concern; any status write, or a function that could do one; a migration |
| `apps/api/` | **The routes:** the six read routes and their gates, with the directory gate as one constant (`"platform-owner"` now, shaped like `SECTION_ACCESS`). Reach goes through `requirePermission`'s `decide` hook, as 0095 §5's does. Scope choices reuse 0095 §5's coverage and §7's labeler. **The guards:** the cross-site, `Origin`, and body-limit guards, and `no-store`. **The rest:** the counters (§7.4), the record-before-answer order, listing labels, the Settings response's sections and `access` object, and denial permissions | presentation or copy; a status-changing route |
| `packages/contracts/` | The response shapes the shell reads | logic |
| `packages/ui/` | `CopyField`, the only new shared element | page-specific copy |
| `surfaces/shell/` | The shipped-destinations table (§2.5), the strict Settings parser accepting 19a's fields, the routes in `dashboard-routes.ts`, `SETTINGS_SECTION_COPY`, `ACCOUNT_SECTIONS`, the pages, the copy tables, the safe command templates (§3.17), and the §1.5 display rule. It reaches the API only through `host-protocol.ts` | an authorization decision; importing `core/`; keeping Account data after a page closes |
| `core/src/modules/reserved-ids.ts` | `accounts` and `access` in `RESERVED_SETTINGS_NAMES`, held to the shell's list by the existing `apps/api` tests | — |

**Not touched:**
- every module, the Module SDKs, and manifests: no new SDK contract;
- `templates/module`;
- the Database ABI;
- the evaluator;
- the delegation rules;
- the host commands and their boundaries;
- the database: no migration.

---

## 13. Acceptance criteria and testing

**Acceptance (each page):**
- **Elements:** every element marked [today] works against the routes on `main`, and every [0097]
  element against its 19a route.
- **Navigation:** each destination, view, and tab appears exactly as the Settings response says.
  The shell never derives visibility from an access listing. A direct URL to a page the viewer may
  not use shows a calm "You don't have permission" page.
- **No browser dialogs:** the existing shell test extends to every new page.
- **Typed confirmation** for archiving a role, and for removing a role or grant with administrative
  permissions. A plain confirmation for every other removal, unarchive, and keep-dormant.
- **Account status:**
  - **Explained:** the Account page explains deactivation and reactivation, saying reactivation
    restores only still-valid access. It shows the exact host command for each, says a host operator
    must run it, and builds the command safely.
  - **Concise:** one sentence for the change and one for who does it, visible by default. The
    consequences and the command are in instructions closed by default, and a warning that applies
    now is outside them. There is one link to the Account's access.
  - **Not performed:** no request from the page changes status.
  - **The plan's test:** this replaces its "in-product confirmation" test.
- **Account, not Person:** the directory and details show only ADR 0074's Account data, and say
  "Account" and "sign in", never "member".
- **Plain language:** effective access uses §3.13's copy, never raw codes outside Technical details.
- **Coverage and scope limits:** each of §3.12's four situations shows its own message. There is no
  automatic retry. After a second coverage failure, the persistent explanation shows.
- **Inspection:** What they can do makes no request until its button, including after a lookup. A
  recorder failure shows §3.5's message and no access data.
- **Lookup:**
  - **States:** found, not found, deactivated, limited, failed, and not recorded each show their §3.4
    state, with the corrected not-recorded wording.
  - **One request per Find:** none while typing, and no suggestions.
  - **No email** in the URL, history state, storage, or a query string.
  - **The name** only with `core.accounts.display-names.read`.
- **Directory:**
  - **States:** searched explicitly, with limited, failed, and not-recorded states.
  - **Search text** forgotten on leaving.
  - **The status filter** remembered.
- **Denials:** permission-specific copy only when the description resolves. Generic otherwise, and
  never a loop.
- **Staged availability (§2.5):** after each of 19a–19d, exactly that row's destinations and links
  appear, and only for authorized viewers.
  - An authorized but unshipped destination is absent, and its typed URL is not found, never a
    permission denial.
  - Every existing Settings page works unchanged, and 19a's shell accepts the new Settings response.
- **No unintended global access (§3.9, §3.10):**
  - nothing in "Where" is preselected;
  - Everywhere appears only when the scope-choice route answers `everywhere: true`, with its broader
    effect stated, and a button that names it;
  - no failure, omission, or undiscoverable scope ever selects or suggests Everywhere;
  - the four limits each show their own message.
- **Summaries:** role and grant summaries say what a source **can contribute**, never what the
  person will certainly be able to do.
- **Scope types (§7.5):** the role editor and grant dialog use `acceptedScopeTypes`, never
  `approved.scopeTypes`.

**Tests:**
- **Component tests** (Vitest and Testing Library, `surfaces/shell/tests`): every state of every
  page, including loading, empty, error, partial (Show more), each §3.12 row, coverage-unavailable,
  deactivated, owner, scoped delegate, unscoped manager, and inspector. Each uses a fake host
  protocol answering the real response shapes.
- **Copy tables:** one test per §3.13 value and per §3.12 code, so a new evaluator value without copy
  fails.
- **Viewport and appearance:**
  - the in-memory `HostViewport`, at 360, 820, and 1440 px, for each page, in both themes;
  - visual checks with the documented headless-browser recipe, at 360 × 800, 820 × 1180, and
    1440 × 900, light and dark. These are review evidence, not committed snapshots.
- **Accessibility:** §6's keyboard paths, roles and names, forced colours, and 200% zoom.
- **Privacy:**
  - no request URL contains `@` or a search text;
  - storage and history state hold no email or search text after a lookup or a directory search;
  - captured logs hold neither.
- **Commands:**
  - an identifier matching the safe pattern is shown, after its option;
  - one beginning with `-`, or with `'`, a space, `$`, a control character, or a newline, shows no
    command and no quoted form, only the guidance;
  - permission and module ids that fail their schema show no command.
- **Staged navigation:** a test per pull request:
  - the shipped-destinations table matches the pages present;
  - no link targets an unshipped page;
  - an unshipped reserved path renders not-found, not not-permitted.
- **Where:** with a fake scope-choice route:
  - `everywhere: false` never offers Everywhere;
  - `everywhere: true` with no scopes disables "In one area" and suggests nothing;
  - `503` offers neither, only Try again;
  - Everywhere needs its own selection, and the button reads "Assign everywhere" or "Give
    everywhere".
- **API (19a):**
  - **Directory gate:** it is a single constant. A test swaps it for a test-only stand-in
    permission, registered only in the test, and checks that the service and responses are
    unchanged. It is not task 21's permission, and none is introduced.
  - **Admission:**
    - the lookup admits scoped, unscoped, inspector, and owner, and refuses relationship-only
      reach;
    - the catalog admits `roles.manage` and reach;
    - scope choices admit only reach with the named management permission. `roles.assign` never
      answers for `grants.manage`, or the reverse.
  - **Matching:** exact, with identity's normalization (the same function as `accountIdForEmail`).
    `%`, `_`, `*`, a prefix, or a substring matches nothing. An array, a second key, or more than 254
    characters is `400`.
  - **Answers:**
    - found and not-found share status and headers;
    - deactivated is found and marked;
    - the name only with the permission;
    - never another field.
  - **Limits, for both counters:**
    - both windows, per Account, **shared by two sessions** of the same Account;
    - found, not-found, gate-refused, and malformed requests all count;
    - limited requests do not count, run no query, and get identical answers for an existing and a
      missing address;
    - **concurrency:** N parallel requests admit exactly the remaining allowance (**atomic
      admission**);
    - **bounded storage and cleanup:** with a fake clock, expired times are dropped and empty entries
      swept. Storage never exceeds the bound;
    - **write bounds:** a loop of refused and limited requests writes at most 21 and 124 (lookup), or
      121 and 1,024 (directory) records.
  - **Malformed rule:** a body failing validation writes no record. A gate refusal writes one, within
    the bound.
  - **Fail closed:** when the record fails, `503 …_NOT_RECORDED` and no data. For the lookup, even
    though the read ran.
  - **Order:** the counter runs before the gate, and the gate before the read. Cross-site, Origin,
    body-limit, and unauthenticated requests are neither counted nor recorded.
  - **Records:**
    - `account.lookup` holds only the actor and `found`;
    - `account.directory.read` holds only §7.3's fields;
    - no record or captured log holds an address, a hash, a search text, a display name, or a
      returned list.
  - **Catalog:**
    - `approved` holds only the recorded approved declaration, never a pending one;
    - **`acceptedScopeTypes`** is computed through `acceptsScopeType`, with the evaluator's own
      sets. It agrees with the stores' `storeAcceptsScopeType` for every candidate type, in each
      case:
      - **dynamic Core management types:** `roles.assign` and `grants.manage` list a running module's
        reviewed type that is not in their approved declarations;
      - **removed module types:** no permission lists them;
      - **returned module types:** the management permissions do not list them until review makes
        the owner's record active. The module's own permissions are `pending_review`;
      - **pending scope review:** a type only a pending declaration or a waiting expansion adds is
        not listed, and `awaitingReview` is true;
      - **disabled or blocked scope owners:** ordinary permissions still list their approved types,
        and the management permissions do not;
      - **scoped roles with management permissions:** a role of `roles.assign` at a running,
        reviewed type is offered that type, and its creation and type change succeed. Once the
        owner is disabled, it is not offered, and the store refuses with
        `ROLE_PERMISSION_SCOPE_NOT_ACCEPTED`;
    - `awaitingReview` set for pending review and expansions;
    - `administrative` true exactly for `core.authorization.*`;
    - no holders or counts.
  - **Scope choices:**
    - the same coverage as 0095 §5's listing for the same viewer, budgets included, and the same
      `503`;
    - only labelled scopes, with no count of the rest;
    - a label failure omits, and never fails the answer;
    - unscoped reach gives `everywhere: true` with no scopes;
    - the answer is subject-independent.
  - **Listing labels:** resolved only for the page's rows, after filtering. A label failure leaves
    the row exactly as today.
  - **Settings response:** each boolean agrees with its route's own decision, by reach included, for
    scoped, unscoped, inspector, and owner viewers.
  - **Denials:**
    - `permission` only at single-permission gates, for signed-in Accounts;
    - none for multi-permission or owner gates, in-handler refusals, or anonymous requests;
    - `404`s and `AUTHORIZATION_DELEGATION_REFUSED` byte-for-byte unchanged.
  - **No enrichment:** assignment, grant, and inspection responses are unchanged except
    `scopeLabel`.
  - **No status route:** nothing under `/api/v1/accounts` accepts a status change. The runtime
    role's privileges on the status table are unchanged, and Doctor's privilege checks pass.
  - **Rollback:** the earlier release's verifier finds the chain intact with both new actions.
- **Doctor (19d):**
  - the three kinds;
  - an intended removal: `pass`, readiness unchanged;
  - unreadable records: `skipped`, sanitized;
  - links: absolute only with an explicit, valid `EKKLESIA_DASHBOARD_ORIGIN`, otherwise relative,
    including split-origin configurations;
  - no description, scope type, or `implies` target in the output.

---

## 14. Deferred work

- **Deactivation and reactivation in the product** (the maintainer wants both eventually), to be
  evaluated with task 21's administrative permission model:
  - **What the design must find:** a **separately privileged administrative execution boundary**,
    one that never exposes Account lifecycle mutations to modules through their shared database
    role.
  - **What does not isolate it:** another permission, or a credential hidden in the same trusted
    process.
  - **What it must keep:** 0088's guarantees. Until it exists, both stay host commands.
- **Account deletion.**
- **A delegable Account-directory permission,** and permission-gated General, Branding, and System:
  task 21 (0077). The directory's single gate is where it plugs in.
- **Scope discovery for unscoped managers** (#263), possibly an optional module-owned search. It needs
  its own ADR and an SDK change, so it is not in task 19.
- **One-scope labels for module deep links** (D2c).
- **Names for scope types** ("group" instead of `example.board`): a manifest declaration, with a
  module SDK change.
- **Listings by role or scope** (D3): holder counts, by-role Account lists, and cross-scope lists,
  each with its own authorization and privacy design. Filtering roles an assigner cannot assign is
  also deferred (0095 §5).
- **Inspectors' explanations at a scope** (0092 §5, 0095 §7).
- **Batched containment** for larger listings (#256).
- **Role templates** (D7), and DESIGN.md §10.3's starter set, until the installer architecture is
  decided.
- **Protected levels, purposes, access requests, and emergency access:** tasks 20, 27b, and 37–39
  (0078).
- **Doctor in the browser,** and the wider System page (DESIGN.md §9.5).
- **Shared or durable counters,** for deployments with several API processes.
- **The owner bypass's replacement** (the cutover, task 27, A4). The "As a platform owner" copy then changes.
- **Later administrative authority and permission classification (M4):** classification in
  permission records (task 20), administrative permissions and templates (task 21), Settings gated by
  permission (task 22), module-access authority (task 23), protected granting rules (task 24),
  administrative recovery (task 25), and last-administrator safeguards (task 26).

---

## 15. Product decisions (all resolved by the maintainer, 2026-11-25; accepted with ADR 0097)

| # | Decision | Resolution |
| --- | --- | --- |
| **D1** | Permission catalog | **Approved.** `GET /api/v1/permissions`, for `roles.manage` and management reach. It gives the approved declaration as recorded, and `acceptedScopeTypes` by Core's shared rule (clarification A, §7.5). Not authority (ADR 0097 §7) |
| **D2** | Scope choices and labels | **Approved with safeguards:** D2a and D2b. They reuse 0095 §5, are subject-independent, confirm through `contains`, keep the bounds, and keep the sanitized `503`. Labels are resolved for the viewer, after filtering for lists. Hidden scopes are never offered, and choices are operation-specific. D2c deferred. The unscoped limitation is documented, and tracked in #263. Everywhere is never substituted for a scope that cannot be chosen, and is offered only when `everywhere` is true (clarification C, ADR 0097 §8) |
| **D3** | Listing by role or scope | **Deferred.** Management stays Account-centric |
| **D4** | Settings visibility by reach | **Approved.** The Settings response lists sections, views, and tabs by effective authorization and reach. The Dashboard consumes it (ADR 0097 §9). A destination also needs its page shipped (clarification B, §2.5) |
| **D5** | Doctor | **Approved.** `permissions.review`, `pass` with information, the three kinds told apart, and unreadable records `skipped`. Links use an explicit Dashboard origin, otherwise relative paths (ADR 0097 §11) |
| **D6** | System page | **Approved.** Only the review card. The rest deferred |
| **D7** | Role templates | **Deferred** until the installer architecture is decided |
| **D8** | Lookup for inspectors | **Approved,** under the same rules. A lookup never inspects |
| **D9** | Record directory reads | **Approved.** `account.directory.read`, for lists and detail reads, recorded before answering. It carries operation metadata only, and has its own limit (ADR 0097 §2) |
| **D10** | Permission-specific denials | **Approved with safeguards.** Only the route gate's established permission, never anything else, with generic copy as fallback and no loops (ADR 0097 §10) |
| **D11** | Section names and order | **Approved.** Accounts and Roles & Access, after Branding. The reserved-name change is documented |
| **D12** | Implementation sequence | **Approved.** 19a–19d, each independently reviewed and merged by the maintainer (§12). Each leaves `main` usable, with staged availability (§2.5) |
| **D13** | Lookup limits | **Approved.** 20 per 10 minutes and 100 per 24 hours per acting Account, counted before the gate and the lookup. At most one limit record per hour. The counters are process-local, with their caveats documented (§7.2, §7.4) |
| **D14** | Lookup audit subject | **Confirmed.** The actor and `found` only |
| **D15** | Host commands | **Approved.** Reference deployment first, `pnpm` under a disclosure, copyable text, and identifiers validated so they can never be read as options, with no escaped form (§3.17) |
| **D16** | Search text | **Approved.** Never remembered after leaving, never in URLs, history, storage, telemetry, or logs. The status filter may stay |

**Kept, not reopened:**
- the owner-only directory until task 21;
- both Account lifecycle operations host-only, and 0088 §3 unchanged;
- the Account and Person separation;
- display names governed by `core.accounts.display-names.read`;
- exact-email lookup only;
- deactivated Accounts found and marked;
- the existing authorization and delegation semantics;
- host-only recovery and expansion acceptance;
- deferred scoped inspector explanations;
- the transitional platform owner;
- no Account deletion.
