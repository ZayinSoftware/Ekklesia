# 0128: Roles as a Read and Write permission matrix, with roles given on the account page

- Status: Accepted on the maintainer's approval of the pull request that adds it; Proposed until then. It
  records the maintainer's decisions:
  - **2026-12-20, 16:39 UTC** (feedback from using the Dashboard): permission names are too long and
    unclear; a role should be a matrix of areas with Read and Write boxes, where Write includes
    Read; and Accounts is not useful while it can neither create an account nor give anyone access.
  - **2026-12-20, 16:41 UTC:** this work comes **after 0.2.11**.
  - **2026-12-20, 17:00 UTC:** the design in issue #300 is approved, with a Read box on every row
    that the design had left with Write only (Roles, Displays, Modules, Module settings and
    Navigation).
- One more row, for restarting computers and their programs, added by:
  [0178](0178-one-devices-install-for-every-managed-computer.md) §14, once it is built
- Date: 2026-12-20
- Tracking issue: #300.
- **Amends:**
  - **[0076](0076-roles-grants-and-effective-authorization.md) §2:** a permission declaration gains
    a short `label` and an `access` level, in manifest version 11 and in Core's own declarations
    (§2 below). `implies` is unchanged; this ADR adds one rule about where it is required.
  - **[0097](0097-settings-accounts-and-access.md) §1 and §9:** Settings shows **Accounts** and
    **Roles** in place of Roles & Access, and an Account's roles are given on its page (§5 below).
  - **DESIGN.md §10.1**, in the same pull request as this ADR, through the product documents' review.
- §1 and §5 amended by [0162](0162-governance-protects-the-church.md) (2026-12-31), once it is built: with keyholders
  named, a tick that would give or end authority over the church becomes a request to them, and the box shows that it waits.
- **Leaves unchanged:** every authorization and delegation rule
  ([0090](0090-the-evaluator-decides-from-permission-records.md),
  [0091](0091-authorization-administration-and-delegation-rules.md),
  [0095](0095-scope-directory-and-scoped-delegation.md)); the review of expansions
  ([0076](0076-roles-grants-and-effective-authorization.md) §11,
  [0093](0093-permission-review.md)); the directory's gate and the exact-email lookup (0097 §2 and
  §3); invitations as [0079](0079-invitations-and-email-first-registration.md) decides them.

## Context

A role page lists each permission as its description, a sentence written for operators and the
audit: "Read your own account and read and change your own preferences." Nobody reading a role can
tell at a glance what it lets someone do. Some entries do nothing in a role at all: that one is held
by every signed-in Account through its baseline.

The maintainer's original idea for roles was a matrix: one row per area, a Read box and a Write box,
where Write needs Read and so includes it. DESIGN.md §10.1 already asks for grouped, plain action
language and allows combined levels such as "View" and "View and edit", provided no distinct risk
boundary is merged.

Settings → Accounts is the owner's directory (0097 §2). It shows an Account and links to Roles &
Access, where roles are given. It cannot create an Account: in production the only Account is the
owner created by the host command, because public sign-up is refused (0011, 0017) and invitations
(0079, Stage 2 tasks 29–33) are not built.

Today, one permission usually covers both reading and changing an area. `core.devices.manage` lists
paired displays and revokes them; its comment calls a separate reader "ceremony". The maintainer has
now asked for a reader on every row, so the matrix can give view-only access.

## Decision

### 1. A role is edited as a matrix

- **Rows** are areas. They are grouped under **Platform**, then under each module by its name, in
  the order the registry composes them.
- **Columns** are **Read** and **Write**. A row whose area has only one level shows one box and a
  dash in the other column.
- **Write includes Read.** Ticking Write also ticks Read: the role gets both permissions, and Read
  shows as included while Write is ticked. Unticking Write leaves Read. Unticking Read unticks
  Write. The included Read is also guaranteed by the declaration (§2), so a role holding Write alone,
  however it came to, still gives Read.
- **Each tick saves at once.** There is no Save button and no dialog. Unticking offers **Undo**
  (DESIGN §7.5). Each tick is one call to the existing role routes (two when Write adds Read), under
  their existing rules: the server decides every change (0091), and a box the viewer may not change
  is disabled, its reason shown on tap.
- **Not shown:** permissions whose baseline is `public` or `authenticated`, which every principal or
  every signed-in Account already holds.
- **A scoped role** shows only the boxes whose permissions accept its scope type (0076 §3).
- **Every permission keeps its own box.** Rows only group them, so no risk boundary is merged.
- **A row's description** is the permission's description, shown only when asked for (a tap on the
  row name). Page headers stay short.
- **One Account's extra access** (direct grants, 0076 §4) uses the same rows and boxes on the
  Account's page (§5).

### 2. Where a permission sits: `label` and `access`

A permission declaration gains two fields. They are presentation only: like `description`,
authorization never reads them, so changing them never changes what a permission allows.

| Field | Values | Meaning |
| --- | --- | --- |
| `label` | 1 to 24 characters, trimmed | The row's short name, in plain language, such as "Timelines" |
| `access` | `read` or `write` | The box it fills |

**The row rule,** checked by manifest validation for modules and by Core's tests for Core:
- Within one module (or Core), the permissions with the same `label` form one row. A row has at most
  one `read` and at most one `write`.
- **When a row has both, the write implies the read** directly, in `implies` (0076 §2). The existing
  checks on `implies` then also hold: the read accepts every scope type the write does, and is no
  more protected (0078 §1).
- New codes: `MANIFEST_PERMISSION_ROW_DUPLICATED` (a second read or write in one row) and
  `MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ`.

**Manifest version 11** carries them, and requires both on every permission. It is the next manifest
version; its first platform version is the first Core release that reads it. Other decisions may add
their own fields to version 11 until that release is out, and not after it. Versions 8 to 10 stay
accepted and load as before. **A permission without a row** (a module still on an older version)
appears under its module, below that module's rows, as one box with its description, until the
module adopts version 11.

**Permission records** (0087) keep `label` and `access` beside the description, so a dormant
permission still shows in its row. As for a description, a change to them alone is recorded as a
refresh, never an expansion, and needs no review.

**Each module chooses its own rows and names** in its own repository: Signage, and the template's
example. Core decides only its own.

### 3. Core's rows, and five new read permissions

| Row | Read | Write |
| --- | --- | --- |
| Accounts | `core.authorization.access.inspect`: see anyone's roles and access | `core.authorization.roles.assign`: give and take roles |
| Roles | **new** `core.authorization.roles.read`: see roles and what is in them | `core.authorization.roles.manage`: create and edit roles |
| Extra access | – | `core.authorization.grants.manage`: give one permission to one Account |
| Displays | **new** `core.devices.read`: see paired displays | `core.devices.manage`: pair and remove displays |
| Modules | **new** `core.modules.lifecycle.read`: see installed modules and whether each is on | `core.modules.lifecycle.manage`: turn modules on and off |
| Module settings | **new** `core.modules.configuration.read`: see a module's settings | `core.modules.configuration.manage`: change a module's settings |
| Navigation | **new** `core.dashboard.navigation.read`: see how the sidebar is arranged | `core.dashboard.navigation.manage`: arrange the sidebar |
| Names | `core.accounts.display-names.read`: see people's names in modules | – |

The labels are the row names above; the cell text becomes each permission's description, one short
sentence. `core.modules.ui.read` and `core.account.self.manage` keep their `authenticated` baseline
and are not shown (§1).

**The five new readers** are `restricted`, unscoped, and gate only the reads their writer gated
before:
- `roles.read`: listing and reading roles, and the permission catalog. The existing readers
  (`roles.manage`, and `roles.assign` or `grants.manage` from their reach, 0097 §7) keep reading.
- `devices.read`: the paired-display list, never a credential (none is stored, 0036).
- `modules.lifecycle.read`: the lifecycle view, disabled and blocked modules included (0028).
- `modules.configuration.read`: a module's stored values, never a secret (0029).
- `dashboard.navigation.read`: the Navigation settings page as it stands. Everyone still sees the
  sidebar itself.

Each read route is then gated by its reader alone, and each writer **implies** its reader.
`roles.assign` also implies `access.inspect`. Two rows keep one box: **Extra access** has no reader
of its own (seeing someone's extra access is the Accounts row's Read), and **Names** has no writer
(only its owner changes a name).

**Scope.** `roles.assign` and `grants.manage` accept management scope types (0095 §3);
`access.inspect` accepts none. 0076 §2 carries an implication at the holder's scope, so only an
**unscoped** holder of `roles.assign` gets `access.inspect` through it. A scoped role therefore shows
the Accounts row's Write box alone. This matches 0092 §5 and 0095 §7, which keep an inspector's
scoped explanations deferred.

**Upgrading** (0076 §11). The five readers are new, so they are recorded `active` at once. The six
new `implies` widen the approved declarations of existing permissions, so each is an **expansion**
and waits, as 0076 §11 requires, until the host operator accepts it
(`pnpm permissions:accept-expansion`, 0093). Until then a non-owner who holds only a writer cannot
use its newly gated read, and Doctor reports the pending review. The owner is unaffected (0090 §3's
bypass). A production installation has no way to create another Account before invitations
(Context; the initial-owner command refuses a second run), so the gap affects no real holder there.
The release and upgrade notes name the command.

### 4. Roles

- Settings shows **Roles** where it showed Roles & Access. Its page lists the roles; opening one shows
  its matrix (§1). The paths stay under `/settings/access/roles`, so no reserved name changes.
- **The permission review** (0093) is reached from Roles, as a short notice when something waits for
  a decision. Its path stays.

### 5. Accounts

- **Settings → Accounts** is where Accounts are found and given access:
  - the directory, behind its gate (0097 §2: the platform owner until task 21);
  - for anyone else who may assign roles or inspect, the exact-email search (0097 §3), on the same
    page. That moves here from Roles & Access.
- **An Account's page** shows its **roles as ticks**: tick to give a role, untick to take it away,
  each saved at once, with Undo. An optional end date stays (0076 §4). Below, collapsed:
  - **Extra access**, its direct grants as rows and boxes (§1);
  - **why** it has each permission, the inspection view (0092), for those who may inspect.
- **The page that showed one Account's access** under Roles & Access joins the Account's page. Its
  old paths keep working and open the Account's page.
- **Invite** (0079). Accounts gets an Invite button: an email address and the roles to offer. The
  person sets their own password; nobody creates a password for someone else (ROADMAP §6). This is
  the Stage 2 plan's task 33 ("Settings → Invitations"), placed here: an Invite button and a list of
  invitations waiting. It is built with tasks 29–33, which the plan makes usable in production only
  after encryption activation (Stage 2.5b), because an invited address is stored sealed.
- **Settings response** (0097 §9): `access` stops being a section of its own. `accounts` is listed
  when the directory gate admits the viewer **or** the `access` object allows `findAccount`; `roles`
  when the role reader does. The `access` object is unchanged.

### 6. What this does not do

- It changes no authorization or delegation rule. Every tick is a call to an existing route.
- It does not make the directory available beyond its gate; that is task 21.
- It does not build invitations, and does not let production create Accounts before 2.5b.
- It does not merge any two permissions, or split any existing one.

### 7. Pull requests

After 0.2.11, each its own pull request:
1. This ADR and DESIGN.md §10.1, with the contracts: `label` and `access`, manifest version 11 and its
   validation. Until the next step, Core loads a version 11 module as it loads a version 10 one.
2. Core: the five readers, the six `implies`, labels and short descriptions on Core's permissions,
   records keeping `label` and `access`, the catalog returning them, and the read routes' gates.
3. Shell: the role matrix.
4. Shell: Accounts with roles on the Account's page; Roles in place of Roles & Access.
5. The template and each module adopt version 11, each in its own repository, once Core's release is
   out.

## Consequences

- A role reads as a short grid that a church volunteer can follow, and view-only access exists for
  every Core area.
- Modules must give every permission a short name and a level to move to version 11, and must pair
  each writer with a reader they imply.
- Upgrading needs the host operator to accept six expansions once; until then Doctor reports them.
- The page that gives roles is the page that shows the Account, so access is given where people look
  for it.
- Two more API calls happen when Write also adds Read; a partial failure leaves Write alone, which
  still gives Read through `implies`.

## Alternatives

- **Shorter descriptions only.** Rejected: the role page would still be a long list, and the
  maintainer asked for the matrix.
- **One box per row where no reader exists** (the design's recommended option). Not chosen: the
  maintainer asked for Read on every row.
- **Read routes accepting the reader or the writer, instead of `implies`.** Rejected: it would be a
  second way to say that Write includes Read, beside the one 0076 §2 designed for it.
- **Adding the reader to every role that holds the writer, by migration.** Rejected: Core never
  changes a role after creating it (0076 §3).
- **Core holding short names for modules' permissions.** Rejected: a module owns its permissions and
  their words.
- **Letting an owner create an Account with a password.** Rejected by the roadmap (§6, Invitations):
  administrators do not create or hand out another person's password.
