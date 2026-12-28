# 0068: Inside a module, the Dashboard sidebar is that module's own navigation

- Status: Accepted
- Date: 2026-10-19
- The module context, its back arrow, and what choosing the open module does superseded, once it is
  built, by: [0146](0146-one-navigation-drawn-three-ways.md)
- The clickable module name in the header, a focused root experience for a module with no pages, the single-icon rail for one, "the manifest is unchanged", the landing-label deferral, and "no page icons" superseded by: [0069](0069-module-landing-entry-and-single-page-modules.md), which also states the final Settings *Back to …* behaviour (Core issue #118)
- Supersedes, in part: [0067](0067-administrator-owned-navigation-groups.md) (the three-level
  expanded sidebar and drawer — group → module → page — are now two separate navigations, and the
  collapsed rail's group menus apply to the global one only),
  [0063](0063-module-navigation-contract-manifest-v9.md) (a module's pages no longer expand beneath
  it in the global sidebar, and the collapsed rail shows a module's pages)
- Extends: [0057](0057-dashboard-urls-are-host-owned-routes.md),
  [0058](0058-dashboard-shell-navigation-and-lucide-icons.md),
  [0059](0059-shared-interaction-primitives.md),
  [0060](0060-light-dark-system-theme-and-motion.md),
  [0061](0061-settings-hierarchy-and-module-settings-routes.md),
  [0064](0064-stage-1-shell-review-corrections.md),
  [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md)

## Context

ADR 0063 put a module's declared pages beneath the module in the one global sidebar, and ADR 0067
put the module itself beneath an administrator's group. Opened to a page, the sidebar therefore read
as three nested levels — Presentation → Signage → Timelines — beside every other group, every other
module, Overview, and Settings.

That is two different jobs in one list:

1. **Choosing a module** — the administrator's arrangement of every module (ADR 0067).
2. **Working inside a module** — moving between that module's own pages.

With both at once, the list grows with every module that declares pages, the module being worked in
is one row among dozens, and its pages sit at the deepest indentation, hardest to read and smallest
to hit — worst on a phone. The pages are the thing the person is using.

Two decisions are kept exactly as they were: a module's pages are declared in its manifest and drawn
by Core (ADR 0063, DESIGN.md §4.4), and groups are the administrator's, global to the installation,
and never part of an address (ADR 0067).

## Decision

### Two navigations, one sidebar

The Dashboard sidebar — and the phone drawer, which is the same navigation (DESIGN.md §4.6) — is in
one of two **contexts**:

- **Global**: Overview, the administrator's groups with their modules, modules in no group, then
  Settings. Exactly ADR 0067's arrangement, except that a module's pages are no longer listed
  beneath it.
- **Module**: a header — a back arrow and the module's name, `← Signage` — then the module's declared
  pages, then the module's own Settings when it has any.

```text
Global                          Module — inside Signage

Overview                        ← Signage
▾ Presentation                    Channels
    Signage                       Timelines
    Announcements                 Playback
    Bible                       ─────────
▸ People & Ministry             ⚙ Settings
Settings
```

Which one is showing is derived from the address:

- **A route a module owns shows that module's navigation.** That is its root `/<module-id>`, a
  declared page, or any route beneath one (ADR 0063's resolution), for a module the person's
  navigation lists — the server lists only running modules the viewer may open (ADR 0028).
- **So does that module's own Settings page, when it was opened from the module.** `/settings/<module-id>`
  carries `?return=` naming one of the module's own routes (ADR 0063). That validated return target is
  the one existing signal that the person came from the module, so it needs no new state, route, or
  router, and it survives a refresh, a new tab, Back, and Forward.
- **Every other route shows the global navigation.** The Overview; Settings, Account, and Discover
  pages — including a module's own Settings page when it was reached any other way (global Settings,
  a link or bookmark with no return target, a return target naming another module, an invalid or
  unavailable one), which is a platform page; the host's *Page not found* (including an undeclared path beneath a module); and a module
  that is turned off, not installed, or not offered to this person. Their access behaviour (ADR
  0057, ADR 0063) is unchanged: they open the same pages as before, and nothing is mounted for
  them.

There is no stored "current module" and no second router. The context is a function of the route the
host already owns, plus one piece of presentation state below.

### The back arrow is a button, and does not navigate

The arrow in the module header is a **button**, not a link: it opens no page and has no address. Its
tooltip is "Back" and its accessible name "Back to modules". It shows no visible text.

- It shows the global navigation **at the same address**. No history entry is added, nothing is
  fetched, nothing is written, the open module stays mounted, and the page does not reload.
- While the global navigation is shown on a module's address, the module is the current item in it
  (`aria-current="page"`), inside its group, and the group is open (ADR 0067's arrival reveal).
- **It lasts only as long as that page is open.** The shell remembers the address at which it was
  chosen. Any other page — a link, Back, Forward — clears it, so returning to a module's address later
  enters the module's navigation again. Choosing the *same* module again from the global list shows
  its navigation again and, being a link to its landing view, opens that.
- It is not stored in `localStorage` or anywhere else, and is not the person's configuration. A
  refresh of a module's address always shows the module's navigation.
- **Focus follows the control that went away.** After the back arrow, focus lands on the open
  module's item in the global list (or, in the collapsed rail, on the icon of the group holding it).
  After a module is chosen from the global list, the module's landing link takes it. When the page
  changes too, the shell's existing focus-the-page behaviour applies afterward, as for any page
  change.
- **A polite live region announces the change** — "Showing all modules" or "Showing Signage
  navigation, 3 pages" — because the control the person used has just been replaced.

### What the module context contains

- **The header: the back arrow and the module's name, as one unit.** The name is a real link to the
  module's landing view, `/<module-id>`, and is the current item at the root (and the parent while a
  page or its Settings is open), in bold. It is the only place the name appears: the landing view is
  never drawn a second time beneath it. `/<module-id>` is the canonical landing view and is never a
  declared page (ADR 0063), so Core invents no page named "Overview" for it.
- **Its declared pages beneath the header, in declared order**, exactly the manifest's
  `navigation.pages` and nothing else — text only, with no page icons (ADR 0063). Exactly one item is
  `aria-current="page"`: the open page (a route beneath a page marks that page), the name at the root,
  or Settings on the module's Settings page.
- **No duplicate internal tabs.** The pages are drawn once, by Core, here (DESIGN.md §4.4).
- **The module's own Settings, last**, after a divider — and only when the module has a Settings page
  this person may open (it declares configuration and is running; ADR 0061), so there is never a dead
  link. It opens the existing `/settings/<module-id>` page — there is no second implementation —
  carrying the module page it was opened from as `?return=`, so the page's own *Back to …* returns to
  exactly that page, and the module's navigation stays visible, with Settings selected, meanwhile. The
  platform's own Settings hierarchy is not shown here; it is one step away through the back arrow.
- **Account** stays where it always was, the fixed area at the bottom of the sidebar and the drawer
  (ADR 0062). It is shell chrome, not navigation, and is identical in both contexts.
- **The Overview** is not repeated in module context. It is one step away through the back arrow.

### Manifest v8 modules

A module that declares no pages — every manifest v8 module, and a v9 module that omits them — has a
focused root experience that invents no child route: just the header (current at the root), and its
Settings if it has any. The module's own UI fills the page, exactly as before. Released Signage
0.1.5 is such a module and needs no change.

### The collapsed rail

Collapsed, module context is icons only, like everything in the rail (ADR 0058):

- The back arrow is an icon named "Back" by its tooltip, on hover and on keyboard focus.
- A module with **no pages** is one icon, the current item, named by its tooltip.
- A module **with pages** is one icon — the module's own — that opens a menu beside the rail, the same
  menu ADR 0067 built for groups (now one shared component): its landing link first, then each
  declared page, as real links, following the WAI-ARIA menu button pattern (Arrow keys, Home, End,
  Escape returning focus to the icon, Tab or an outside press closing it). The rail stays collapsed
  when a page is chosen. The icon is the rail's current item and says it contains the current page.
- The module's own Settings, when it has any, is a gear icon after a divider, named "Settings" by its
  tooltip, and the current item on the module's Settings page.
- A small corner mark shows that an icon opens a menu rather than a page (ADR 0067), on this icon
  as on a group's.

This supersedes ADR 0063's "Collapsed sidebar … the pages stay hidden": inside a module the pages are
now reachable from the rail. In global context the rail is ADR 0067's, unchanged: one icon per group
with a menu of its modules, and each ungrouped module as its own icon.

### The phone drawer

The identical navigation in the identical drawer: the header, the module's pages, and its Settings, at
the large touch height (ADR 0058). All of ADR 0065's behaviour is untouched — the sticky header, the
background scroll lock, the safe areas, the focus trap, and focus returning to the trigger on dismissal.
Choosing a page closes the drawer, as before. The back arrow does **not** close it: it only replaces the
list within it. Switching between the phone layout and the desktop one never remounts the open module,
and the sidebar then shows the same context the drawer had.

### Nothing else moves

- **Groups.** They are unchanged in every respect: the arrangement, the editor, the API, the
  persistence, the expansion preference, and the rail menus. Module context does not read a group or
  change one, and The back arrow shows the same arrangement the server last sent.
- **Addresses.** Nothing about a route changes. `/signage`, `/signage/timelines`, and
  `/signage/media/sermons/123` are the same whether Signage is in Presentation, in no group, or open
  in module context. A group is not a namespace or a prefix, and neither is the module context.
- **The module.** The mounted module is keyed by identity, not path (ADR 0063). Switching context or
  page never remounts it, and a module cannot observe the context. No SDK or `ModuleUiHostContext`
  member changes, the mount ABI stays at version 2, and **the manifest is unchanged** — version 9 is
  exactly as ADR 0063 defined it.
- **Return targets.** `?return=` on a module's Settings page, and Back to the exact page, work as
  ADR 0063 decided; the module's navigation follows the address it returns to.
- **Authority.** The navigation lists what it always listed. The module context is drawn only from
  an entry the server sent for this person, so it can reveal no page they could not already open.

### Accessibility and appearance

- The landmark is still the one `nav` named "Dashboard"; its `data-nav-context` is presentation only. The
  module's pages are a list named for the module, as before.
- All items are real links or buttons in the tab order; the back arrow is a native button. Visible
  focus, the contrast of the selected and ancestor states, and the colour-independent bold of the
  current item are the existing tokens (ADR 0058, ADR 0060). The back arrow is drawn in the secondary
  text colour so the module reads as the heading of what follows.
- No new motion is introduced. The only transition in the navigation remains the disclosure chevron,
  whose duration is zero when motion is reduced (ADR 0060). Switching context is an immediate
  re-render, not an animation.
- No colour is hard-coded; everything comes from the shared tokens, so Light, Dark, and the purple
  accent (ADR 0066) apply as for the rest of the shell.

## Alternatives

- **Keep the nested global list (ADR 0063/0067).** Rejected: it buries the module being used and
  grows without bound.
- **Make the context a route.** For instance `/modules/signage/…`, or a URL flag. Rejected: it
  would add a second address for each page, break ADR 0063's "no page has two addresses", and make
  a group-like prefix of the context. The context is derived from the address that already exists.
- **Persist the person's choice of context.** Rejected: a stored "global" would make a refresh of
  `/signage/timelines` show the wrong navigation and break deep links; a stored "module" has no
  meaning without an address. The only state is the in-memory release above, scoped to one address.
- **Make the back arrow a link to the Overview.** Rejected: the request is to see the arrangement
  *without changing the active page*. A link would unmount the module and lose the person's place.
- **Invent an "Overview" page for a module in Core.** Rejected: the root is the module's own landing
  view, which may be Playback or anything else (ADR 0063). The module's name is the honest label.
- **Keep other modules visible beneath a collapsed section.** Rejected: that is the problem.
- **Show the platform's Settings hierarchy inside the module context.** Rejected: it would crowd the
  module's navigation and make the back arrow ambiguous. The module's *own* Settings is offered
  instead, and keeps the module's navigation (above).
- **Expand the rail when a module is chosen.** Rejected for the reason ADR 0067 gave: it would undo the
  person's own choice of a collapsed sidebar.
- **Page icons.** Not added: a page remains text beneath its module, and the rail's menu lists them
  by name.

## Consequences

- **Shell only.** `@ekklesia/shell` changes: the sidebar and drawer list, the rail menu (extracted from the
  group menu so both use it), one stylesheet block, and the Dashboard layout's one piece of
  presentation state. No Core table, route, API, public `@ekklesia/*` package, manifest field, or
  dependency changes, and no migration is needed.
- **Superseded behaviour.** In global context a module no longer expands its pages, and the module
  item has no disclosure chevron. ADR 0067's three-level sidebar example and its "A module's own
  pages still follow the route" paragraph are superseded by this ADR; its group, editor, API, and
  persistence decisions all stand.
- **Existing tests** that assumed the global list while a module was open now press the back arrow
  first, or assert the module context.
- **Compatibility for module authors.** A module needs nothing to benefit. A module that adopts
  manifest v9 gets its pages in the module context with no code. Authors should expect that the
  sidebar shows only that module's pages while it is open, that its landing view is the module's
  name, and that the landing view should remain a useful page of its own — it is the only
  navigation a v8 module has.
- **Design documentation.** DESIGN.md §4.2, §4.3, and §4.4 describe the pages beneath the module in
  one sidebar; they need a follow-up in the product documents (outside this repository; moved into
  [`docs/product/`](../../product/README.md) by
  [#102](https://github.com/ZayinSoftware/Ekklesia/pull/102)) recording
  the two contexts.

## Deferred

A module-supplied label for its landing view; a module-contributed landing summary; page icons; and
remembering that a person prefers the global list while working in a module. Each would need its own
decision.
