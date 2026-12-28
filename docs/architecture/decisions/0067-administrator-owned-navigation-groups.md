# 0067: Administrators organize the Dashboard into navigation groups, edited in Settings → Navigation

- Status: Accepted
- Date: 2026-10-16
- *The collapsed rail: one icon per group, with a menu* superseded, once it is built, by:
  [0146](0146-one-navigation-drawn-three-ways.md), whose arrangement also says which modules are left out, how
  the sidebar starts, and which places a phone's bar holds
- The three-level expanded sidebar and drawer (a module's pages beneath it inside its group) superseded by: [0068](0068-module-focused-dashboard-navigation.md); groups, the editor, the API, persistence, and the collapsed rail's group menus stand
- Supersedes, in part: [0027](0027-dashboard-navigation-and-flat-modules.md) (empty groups are no
  longer drawn in the everyday navigation; a group gains an optional icon; whole-arrangement
  saves, server-generated group ids, and the editor are added),
  [0058](0058-dashboard-shell-navigation-and-lucide-icons.md) (groups are no longer drawn as
  headings, or as dividers in the collapsed rail)
- Extends: [0021](0021-modules-as-hostable-products.md),
  [0057](0057-dashboard-urls-are-host-owned-routes.md),
  [0059](0059-shared-interaction-primitives.md),
  [0061](0061-settings-hierarchy-and-module-settings-routes.md),
  [0063](0063-module-navigation-contract-manifest-v9.md),
  [0064](0064-stage-1-shell-review-corrections.md),
  [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md)

## Context

ADR 0027 decided that Dashboard groups are presentation configuration an administrator owns, never
module structure. It built the persistence for that — two Core tables, a restricted platform
permission, `core.dashboard.navigation.manage`, and a small mutation API — and deferred everything
an administrator would actually touch: the editor, drag and drop, icons, and nested folders.

Since then the shell was rebuilt around the same model. ADR 0058 drew each group as a small
uppercase heading with its modules beneath it, and as a divider in the collapsed rail. ADR 0063 gave
a module its own icon and primary pages beneath it in the sidebar. ADR 0064 made parents and children
read as a hierarchy. None of that gave an administrator a way to create a group, so the feature
existed only as an API with no screen. An installation could not put Signage, Announcements, and
Bible under "Presentation" without a hand-written HTTP request.

Two hierarchies now meet in the sidebar, and they must stay distinct:

1. **Platform-owned navigation groups** — "Presentation", "People & Ministry" — which an
   administrator creates, and which exist only to organize the Dashboard.
2. **Module-owned pages** — Signage's Channels, Timelines, and Playback — which a module declares in
   its manifest (version 9) and which always live beneath that module.

## Decision

### What a group is, and is not

A navigation group is **platform configuration that organizes the Dashboard**. It is not an
authorization boundary, a permission, a dependency, a namespace, a URL prefix, or a module id, and
nothing that decides what a module is, may do, or when it starts ever reads it. ADR 0027's flatness
invariant holds unchanged, and its executable proof (`core/tests/dashboard-flat-modules.test.ts`)
still runs.

- **Groups are the platform's.** A module cannot create a group, require one, or choose its own. No
  manifest field names a group. A future "suggested category" may only ever be a default, which an
  administrator's choice overrides.
- **Dependencies and capabilities never decide placement.** Announcements contributing to Signage
  (ADR 0041) or Games using Signage does not put either under Signage or under a shared group.
- **One level.** Group → module → the module's own pages. A group never contains a group.
- **A module is in at most one group, or in none.** The placement table's primary key makes two
  impossible.
- **A module moves whole.** Its pages are part of it, are never placed on their own, and appear
  beneath it wherever it is.
- **Groups never change an address.** Signage is `/signage` and Timelines `/signage/timelines`
  whether Signage is in Presentation, in Media, or in no group. Moving it never breaks a bookmark, a
  return target (ADR 0063), a refresh, or browser history.
- **One arrangement for the installation.** Groups, their names and icons, which modules they hold,
  and every order are global. There is no per-person layout.

### Persistence: ADR 0027's tables, plus an icon

There is no second store. The `ekklesia_core_dashboard_group` and `ekklesia_core_dashboard_placement`
tables of migration `0003_dashboard_navigation_tables` remain the one persistence, and migration
**`0010_dashboard_group_icon`** adds one nullable column:

```sql
ALTER TABLE "ekklesia_core_dashboard_group" ADD COLUMN "icon" text;
ALTER TABLE "ekklesia_core_dashboard_group" ADD CONSTRAINT "ekklesia_core_dashboard_group_icon_check"
  CHECK ("icon" is null or "icon" ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$');
```

It is additive and destroys nothing: every existing group keeps its id, label, order, timestamps,
and modules, and has no icon. Like every migration it is applied only by an operator's explicit
`pnpm migrations:apply`, never on startup. The check pins only the grammar; the icon set itself is
validated by the application, so growing the set needs no migration. No module table holds any of
this, and no migration knows any module.

ADR 0027's rules about placements stand:

- A module with no placement is ungrouped, so a newly installed module appears with no write.
- A placement for a module that is not installed is kept and never drawn, so a reinstall restores it.
- Deleting a group never deletes, disables, or uninstalls a module.

### Group names and icons

- **Name.** Unicode-composed (NFC), trimmed, 1–60 characters. It may not contain a control
  character, a line or paragraph separator, or a bidirectional override or isolate. A name is one
  line of plain text.
- **No two names that look the same.** Names are compared compatibility-composed (NFKC),
  lower-cased, and with runs of whitespace as one space, so "Media", "media", "MEDIA ", and a
  full-width "Ｍｅｄｉａ" are one name. The check and the write happen in one transaction that
  holds a `SHARE ROW EXCLUSIVE` lock on both tables, so two administrators cannot both take a name.
- **Icon.** A name from the platform's curated Lucide set — the same `MODULE_NAVIGATION_ICONS` a
  module's own icon comes from (ADR 0063) — or none. It is never an upload, an SVG, a URL, or a
  component. A group with no icon is drawn with the generic folder (Lucide `Folder`). A well-formed
  name the Dashboard cannot draw is drawn as the folder, never refused — ADR 0063's rule for module
  icons.
- **Id.** Opaque and chosen by the server (`group-<uuid>`) when a group is created, never derived
  from its name, so a rename never re-keys a group. ADR 0027's client-chosen `PUT` still works.
- **Limits.** At most 50 groups. One arrangement names at most 150 modules, which keeps a whole
  arrangement within the platform's 16 KiB Core mutation body.

### The API

Everything is beneath `/api/v1/dashboard/navigation`. Every mutation requires an exact trusted
`Origin`, a bounded body, and `core.dashboard.navigation.manage`, in that order, as every Core
mutation does. Bodies are closed: an unexpected key fails the whole request. Errors are the
sanitized `{ code }` vocabulary.

| Method and path | Who | What |
| --- | --- | --- |
| `GET /api/v1/dashboard/navigation` | `core.modules.ui.read` | Everyday navigation. Each group now has `icon`, and a group with no module in this list is left out. |
| `GET …/navigation/layout` | manage | The editor's view: every group, empty or not, and every installed module with a Dashboard UI exactly once, with its name, icon, page labels, and `state` (`running`, `disabled`, `blocked`). |
| `PUT …/navigation/layout` | manage | One whole arrangement: `{ groups: [{ id, modules: [moduleId…] }…], ungrouped: [moduleId…] }`. The answer is the arrangement as it now stands. |
| `POST …/navigation/groups` | manage | `{ label, icon? }`. Creates a group after every other one, with an id chosen by the server. `201`. |
| `PATCH …/navigation/groups/:id` | manage | `{ label?, icon? }`, at least one. Renames a group or changes its icon. |
| `DELETE …/navigation/groups/:id` | manage | Deletes a group. Its modules join Ungrouped after the modules already there, in the group's order. `204`. |
| `PUT …/navigation/groups/:id` | manage | ADR 0027's idempotent upsert, now with an optional `icon` and held to the name rules above. |
| `PUT …/navigation/placements/:moduleId` | manage | ADR 0027's single placement, unchanged. |

**An arrangement is checked whole, and applied atomically.** It may name only installed modules with
a Dashboard UI, each at most once, and must name exactly the groups that exist. A group created or
deleted elsewhere makes it `409 DASHBOARD_LAYOUT_STALE`, and the editor reloads. It is one
transaction under the same lock, so a module cannot end up in two places, and positions are never
half from one save and half from another. A module it does not name — one installed since the
editor loaded — keeps whatever placement it has. Labels, icons, and permissions are never taken from
the client; the server resolves every name it returns from the installed module itself.

ADR 0027 rejected a "save the whole configuration" blob because a blob has no invariants. This is not
that blob: it carries only identifiers and order, it cannot create, rename, or delete anything, and
every invariant above is checked before anything is written.

A name conflict and the group limit are `409` (`DASHBOARD_GROUP_LABEL_TAKEN`,
`DASHBOARD_GROUP_LIMIT_REACHED`). A group that is gone is `404`.

**Authority.** Reading the everyday navigation stays `core.modules.ui.read`, and it lists exactly
the modules it always did. Grouping cannot make a module visible to anyone. Organizing requires
`core.dashboard.navigation.manage`, the permission ADR 0027 created for exactly this, rather than a
new one. Reading the editor's view requires it too, because that view lists modules that are turned
off, which the everyday navigation does not. Being able to open a module never grants it.

**No audit row.** Core's audit table records authorization grants, and lifecycle, configuration,
and device changes are not audited either. A navigation change alters where a module is drawn and
nothing about who may do what, so it follows that precedent. If a platform audit log for
administrative configuration is built, these mutations should be in it.

### Settings → Navigation

`navigation` is a platform Settings section at **`/settings/navigation`**, listed under **Platform**
between Displays and Discover. It is shown to whoever holds `core.dashboard.navigation.manage`
(ADR 0061's server-evaluated hints). It is also a reserved module id, with the other Settings section
names, so no module can take the address. Look-alikes such as `navigation-tools` stay valid.

The page is a real editor:

- **New group** opens a dialog with a name field and an icon picker: a radio group of named icons
  from the platform's set, with the folder first as the default. A name another group already has
  is refused in the field. **Rename or change icon** reuses the same dialog.
- **Each group is a card**, with its icon, its name, how many modules it holds, and a menu: Rename or
  change icon, Move group up, Move group down, Delete group. Its modules are listed on a guide line
  beneath it, as the sidebar nests them. Each module shows its own page labels ("Channels ·
  Timelines · Playback"), which move with it and are never listed on their own. A module that is
  turned off or blocked keeps its place and is badged *Turned off* or *Can't start*.
- **Ungrouped** comes last: the modules in no group, which is where a newly installed module
  appears. "Ungrouped" is the editor's word only. The sidebar never shows it.
- **Deleting a group** asks first, with an in-product confirmation (ADR 0059): "Delete Presentation?
  4 modules move to Ungrouped. No module is removed or turned off, and no address changes."
- **Empty states.** With no groups yet, the page explains grouping and lists every module under
  Ungrouped. A group with nothing in it says so, and is a place to drop a module. With no module
  that has a Dashboard page, the page says so, and a group can still be created.
- **The sidebar follows at once.** After every saved change the shell reads the navigation again.

The `/settings` overview gains a **Navigation** card: how many groups there are, how many modules are
in one and how many are on their own, and **Organize navigation**.

### Moving things: a Move menu for everyone, and a drag handle for pointers

Every way of moving something ends in one small set of pure moves
(`browser/navigation-arrangement.ts`), and each finished move is **one** `PUT …/layout` — never a
request per pointer movement.

- **The Move menu** is on every module and every group. It follows the WAI-ARIA menu button pattern,
  as the account menu does. It offers *Move up* and *Move down* (marked unavailable at either end),
  *Move to <group>* for each other group, and *Move to Ungrouped*. It works the same from a keyboard,
  a screen reader, a mouse, and a touch screen. After a move, focus stays on the moved item's own
  Move button, wherever the item now is, so a keyboard user can press *Move down* again. A polite
  live region announces the result: "Signage is in Presentation, 2 of 4."
- **The drag handle** is for pointers. It uses Pointer Events rather than HTML5 drag and drop,
  which phones do not support, so it works with a mouse, a pen, and a finger alike. The handle
  captures the pointer and owns the gesture (`touch-action: none`), so dragging it never scrolls or
  refreshes the page. A line shows where the module will land, and the page scrolls when the pointer
  nears the top or bottom of the window. Releasing over a place it can go saves the move. Releasing
  where it started, a cancelled touch, or Escape saves nothing. The handle is `aria-hidden` and not
  focusable: the Move menu beside it does everything a drag can, so assistive technology meets one
  clear control instead of two.
- **No dependency.** Neither needs a library, so none is added.

While a save is in flight, the Move controls are `aria-disabled` rather than disabled, so focus is
never dropped. A save that fails is undone, and the page says so. A stale arrangement is reloaded,
and the page says that too.

### The expanded sidebar and the phone drawer: three levels

```text
Overview
▾ Presentation                ← group: icon, name, disclosure
    ▾ Signage                 ← module: its own icon, its name, a disclosure if it has pages
        Channels              ← the module's page: text only
        Timelines
      Announcements
▸ People & Ministry
Media                         ← a module in no group: an ordinary item, no heading
Settings
```

- **A group is a disclosure button** (`aria-expanded`, `aria-controls`), never a link: it has no
  page and no address. Its name is medium weight in the secondary colour, so it reads as a container
  and its modules as the destinations.
- **Its modules hang from a guide line** beneath the group's icon, each with its own icon. A module's
  pages hang beneath the module from a second line, as ADR 0063 and ADR 0064 defined, so all three
  levels read at a glance.
- **Active states are hierarchy-aware.** At `/signage/timelines`, Timelines is the one item with
  `aria-current="page"` and the selected fill. Signage is its parent: primary colour, bold, with an
  accent icon. Presentation is the ancestor: an accent icon and the primary colour, with no fill and
  no added weight. No two levels look selected.
- **Modules in no group** follow the groups as ordinary top-level items, with no heading. An
  installation with no groups therefore looks exactly as it did before: Overview, the modules,
  Settings.
- **A group with no module in this person's navigation is not drawn**, whether it is empty or its
  modules are turned off or not installed. The server leaves it out, and the shell would not draw one
  if it arrived. This supersedes ADR 0027's "empty groups are kept", which now applies to the editor
  only.
- **The phone drawer** shows the identical hierarchy from the identical arrangement, with large touch
  targets, inside ADR 0065's scroll-locked, focus-trapped, scroll-restoring drawer. There is no
  separate mobile configuration.

### Whether a group is open is this browser's own state

Which groups are open is personal and per browser. It is stored, like the sidebar's expanded or
collapsed mode (ADR 0058), in `localStorage` under `ekklesia.dashboard.navigation-groups`, as a
bounded JSON array of the ids of the **collapsed** groups. A new group therefore starts open. Only
well-formed ids are read, storage that is missing or throws only loses persistence, and nothing about
it is ever sent to the server or affects anyone else. The sidebar and the drawer share it.

**The open page is never hidden.** Arriving at a module that is inside a collapsed group — a deep
link, a refresh, Back, or any link — opens that group. That happens only on arrival, so an
administrator who then folds the group keeps it folded. A folded group that holds the open page takes
the open page's look, and its accessible name ends ", contains the current page".

A module's own pages still follow the route, as ADR 0063 decided: they show beneath a module while it
is open. That is UI state derived from the address, not configuration, and it is never written
anywhere. A separate per-module disclosure is not added.

Reduced motion needs no rule of its own: the disclosure chevrons turn for a motion-token duration,
which is zero when motion is reduced (ADR 0060).

### The collapsed rail: one icon per group, with a menu

Collapsed, the rail shows **one centred icon per group** (its own icon or the folder), each module in
no group as its own icon, and Overview and Settings as before. Grouped modules are not drawn as loose
icons, so a group stays meaningful while collapsed.

- **Its tooltip names it**, on hover and on keyboard focus (ADR 0058).
- **A small corner mark** shows that it opens a menu rather than a page. The mark is positioned, so it
  never moves the icon off centre, and ADR 0064's centring holds.
- **Activating it opens a small menu beside the rail** listing the group's modules, each with its icon,
  as real links. It follows the menu button pattern: focus moves to the first module (the last from
  ArrowUp); the arrows, Home, and End move; Escape closes it and returns focus to the group; Tab, a
  press outside, or the window resizing closes it.
- **The rail stays collapsed.** Choosing a module opens it and closes the menu, and the sidebar's
  mode does not change. Expanding the sidebar on every group interaction was rejected: it would
  undo a choice the person made, and the menu reaches every module in one step.
- **The current place stays visible.** While the open page is inside a group, that group's rail icon
  takes the open page's look and says it contains the current page, and the open module is marked
  `aria-current` in the menu.

The menu is fixed-positioned beside its trigger, so a scrolling rail cannot clip it. Like the tooltip,
the account menu, and the drawer, it stays shell-local until a second consumer needs it (ADR 0039).

## Alternatives

- **New tables, or a module-owned table.** Rejected. ADR 0027's tables are the one store. A second
  would be a second mechanism, and module tables belong to modules.
- **A new `core.navigation.manage` permission.** Rejected: `core.dashboard.navigation.manage` already
  exists for exactly this, and renaming it would break every grant.
- **Groups chosen by the module, or derived from dependencies and capabilities.** Rejected, as in ADR
  0027: placement is the administrator's decision.
- **Nested groups, or per-person layouts.** Out of scope. One level, and one arrangement for the
  installation.
- **A request per item, or per pointer movement.** Rejected: positions could be left half-saved,
  and it is wasteful. One atomic arrangement per finished move.
- **HTML5 drag and drop, or a drag-and-drop library.** HTML5 drag and drop does not work on phones
  or from a keyboard. A library would be a dependency for what Pointer Events and a menu already do.
  A keyboard "pick up and move" mode on the handle was not added, because the Move menu covers it
  more plainly.
- **Showing "Ungrouped" as a heading in the sidebar.** Rejected: it would change every installation
  that has no groups. The modules sit at the top level instead.
- **Keeping empty groups in the sidebar** (ADR 0027). Rejected for the everyday navigation: a heading
  with nothing beneath it leads nowhere. The editor keeps them.
- **Storing open and closed groups on the server.** Rejected: that is personal UI state, not the
  installation's configuration.
- **Expanding the sidebar when a rail group is used, or drawing grouped modules as loose rail
  icons.** Rejected; see above.
- **Uploaded or arbitrary icons.** Rejected: the platform draws only names from its own set.
- **Uniqueness enforced by a unique index on the normalized name.** Not chosen. An installation that
  already has two such names through ADR 0027's API would fail the migration. The check runs under a
  table lock instead.

## Consequences

- An administrator can organize the Dashboard from Settings → Navigation on a desktop or a phone. The
  sidebar, the collapsed rail, and the drawer all draw the same administrator-owned arrangement.
- Migration `core:0010_dashboard_group_icon` must be applied, as an explicit operator step, before
  this version serves the navigation, because every read now selects `icon`. It is additive.
- **A module may not be called `navigation`.** No known module is; one that was would now fail
  discovery with `MODULE_ID_RESERVED` and must be renamed.
- The everyday navigation response gains `icon` on each group and no longer contains empty groups.
  The shell is the only consumer.
- ADR 0027's group label limit falls from 120 to 60 characters, matching a module page's label.
  Existing longer labels still display, and must be shortened only when next renamed.
- `@ekklesia/shell` gains the editor, the group rendering, and the expansion preference. No public
  `@ekklesia/*` package changes, and no dependency is added. The manifest is unchanged: there is no
  group or category field, and version 9 is exactly as ADR 0063 defined it.

## Deferred

A module-suggested default category (an optional default, never authoritative); nested groups;
per-person layouts; an audit log for administrative configuration; a scope column once an
organization or tenant model exists (ADR 0027); and promoting the menu, flyout, and drag handle to
`@ekklesia/ui` when a module needs them.
