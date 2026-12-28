# 0069: A module's landing view is an entry of its own, and a module with no pages needs no module navigation

- Status: Accepted
- Date: 2026-10-20
- The module header with its back arrow, and what the *Back to …* table says about it, superseded,
  once it is built, by: [0146](0146-one-navigation-drawn-three-ways.md)
- Supersedes, in part: [0068](0068-module-focused-dashboard-navigation.md) (the module's name in the
  header is a link and the landing view's only entry; a module that declares no pages has a focused
  root experience; the collapsed rail's single icon for such a module; "the manifest is unchanged";
  the deferral of a module-supplied landing label; "page icons: not added") and clarifies its Settings
  *Back to …* wording (Core issue #118)
- Supersedes, in part: [0063](0063-module-navigation-contract-manifest-v9.md) ("no page icons": a
  module may now declare an optional icon for its landing entry and each page)
- Extends: [0063](0063-module-navigation-contract-manifest-v9.md) (three optional manifest v9 fields),
  [0057](0057-dashboard-urls-are-host-owned-routes.md),
  [0058](0058-dashboard-shell-navigation-and-lucide-icons.md),
  [0059](0059-shared-interaction-primitives.md),
  [0060](0060-light-dark-system-theme-and-motion.md),
  [0061](0061-settings-hierarchy-and-module-settings-routes.md),
  [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md),
  [0067](0067-administrator-owned-navigation-groups.md)

## Context

ADR 0068 gave a module its own sidebar: a header (a back arrow and the module's name), the module's
declared pages, and its Settings. Real use of it, with released Signage 0.2.0 (a module that declares
four pages and whose landing view is Playback), showed two problems.

1. **The header did two jobs.** The module's name was both the heading of the module's navigation and
   the only way to reach the module's landing view. A heading that is also a link reads as an
   ordinary item, was drawn selected at the module root yet was not part of the list of destinations,
   and left a module whose landing view is a real working screen — Signage's Playback — with no
   entry of its own: the only way to its landing view was the module's name.
2. **A module with no pages was made to look like a module with some.** A manifest v8 module, or a v9
   module that declares no pages, was opened into a navigation holding a header and one entry: the
   same module name twice, a back arrow to undo the click that had just been made, and — for a
   person trying to reach a different module — one extra click. There was nothing to navigate
   between, so there was nothing to focus on.

Both are properties of how the platform draws any module, so they are fixed in the platform for all
modules, not in a module.

## Decision

### A module with pages: the header identifies, the list navigates

For a module the server lists for this person that declares **one or more** pages, the sidebar (and
the drawer, and the collapsed rail) is that module's navigation, as ADR 0068 decided, with these
changes:

```text
← Signage                 header: a back button and the module's name, as text

  Playback      /signage             the landing view, first
  Timelines     /signage/timelines   then the declared pages, in manifest order
  Images        /signage/images
  Displays      /signage/displays
  Providers     /signage/providers
─────────
⚙ Settings      /settings/signage    below the separator, where authorised
```

- **The module's name in the header is plain text.** It is not a link, a button, or a tab stop; it
  never has `aria-current`, a selected fill, or the ancestor look at any address. The back arrow
  beside it is the header's only interactive part and behaves exactly as ADR 0068 decided: a button,
  same address, nothing mounted or fetched, focus follows the control that went away.
- **The landing view is the first selectable entry.** It opens `/<module-id>` — the same address as
  always — and is the current item (`aria-current="page"`, the normal selected look) exactly when the
  module's root is open. No other route is created: for Signage, Playback is `/signage`, never
  `/signage/playback`, and `/signage/playback` is the host's *Page not found* unless Signage declares
  it. The landing entry and the pages are text, unless the module declares an icon for one (below).
- **Then the declared pages, in manifest order**, selected at their own routes and routes beneath them
  (ADR 0063's resolution), unchanged.
- **Settings stays below the separator**, only where the module has a Settings page this person may
  open, carrying `?return=` (ADR 0061, ADR 0063), selected on the Settings page. Its label stays
  "Settings": the header already says whose.
- **The collapsed rail** keeps its back-arrow icon and the module's one icon opening the menu of
  ADR 0068, whose first item is now the landing view, labelled as in the sidebar, followed by the
  pages. The icon is the rail's current item while any of them is open. A person who has only the
  rail can therefore reach the landing view, and can tell it from the module.
- **The phone drawer** is the same list at the large touch height; the back arrow does not close it;
  choosing the landing entry or a page does.
- **Focus.** After the person chooses a module that has pages from the global list, focus goes to the
  landing entry (the first item after the header), or in the collapsed rail to the module's icon. A
  later arrival by Back or Forward does not move focus into the sidebar: the shell's own
  focus-the-page behaviour applies, as for any page change.
- **The live region** says "Showing Signage navigation, 5 pages" — the landing view counts, being an
  entry of its own — and "Showing all modules" after the back arrow.

### The landing view's label and the entries' icons: optional manifest v9 fields

`navigation` gains two optional properties, and each page gains one:

```json
{
  "manifestVersion": 9,
  "navigation": {
    "icon": "monitor-play",
    "landingLabel": "Playback",
    "landingIcon": "play",
    "pages": [
      { "id": "timelines", "label": "Timelines", "icon": "calendar", "path": "timelines" }
    ]
  }
}
```

- **`landingLabel`** — what the sidebar, the rail menu, and the drawer call the landing view. A string,
  trimmed, 1–60 characters, no control or line-separator characters: exactly the grammar of a page's
  `label`, from one shared definition in `@ekklesia/contracts`.
- **No generic fallback.** Omitted — which every released v9 manifest, including Signage 0.2.0's,
  does — the landing entry is called by **the module's own display name** (the manifest `name`).
  Core hard-codes no "Home" or "Overview": a module that does not say what its landing view is
  is shown by what the module is. The name can be longer than a label (a manifest bounds it at 120
  characters), so the shell accepts up to that for this one value and the sidebar truncates it with an
  ellipsis like any long label.
- **`landingIcon`** and **`pages[].icon`** — an optional Lucide name drawn before the landing entry's
  or a page's label. They are validated by the **same curated registry and validator as the module's
  own `navigation.icon`** (`MODULE_NAVIGATION_ICONS`): no second icon system, and no SVG, markup, URL,
  or remote icon can be named. An unsupported or malformed name fails validation when the module is
  packaged or discovered, exactly as a bad `navigation.icon` does. Omitted, the entry is text only:
  the Dashboard draws **no placeholder** — not the generic module icon, not an empty box — so a
  module may icon some entries and not others. (A name that validates but that an older Dashboard
  cannot draw is likewise drawn as text.) The module's own `navigation.icon`, the global sidebar, and
  Settings are unchanged.
- **The registry grows by two names**, `play` and `plug`, so that a media module can say what its
  playback and integrations entries are. It stays one list: the contract, the Dashboard's drawable
  set, and the group icon picker are held equal by their existing parity tests.
- **Optional, and still manifest v9.** No new manifest version is needed because nothing about how an
  existing document is read changes: a document that omitted these fields is read exactly as
  before, and the fields are the only addition. A v8 document that names `navigation` is still
  refused.
- **They are labels and glyphs, not pages.** None has a path, an id, or a permission; the landing
  entry names the existing root. `moduleManifestNavigation` returns them as `landingLabel`,
  `landingIcon`, and `pages[].icon` (absent when not declared). Route validation, the page limit (12),
  and every page rule are unchanged.
- **Resolved by the server.** `GET /api/v1/dashboard/navigation` carries, on each entry's
  `navigation`, `landingLabel` (always a string: the module's label or its name), `landingIcon`
  (`null` for none), and on each page `icon` (`null` for none). The shell shows what it is sent and
  re-validates the names and labels by the same grammars. The wire fields are required in the shell's
  strict parser because the API and the shell ship together in the one image; they are not part of the
  public `@ekklesia/*` packages.
- **Everywhere the entries are drawn.** In the expanded sidebar, the collapsed rail's menu, and the
  phone drawer the icon is decorative (`aria-hidden`): the label is the entry's accessible name, the
  selected look, `aria-current`, keyboard behaviour (the rail menu's arrows, Home, End, Escape), and
  touch heights are exactly those of a text entry.
- **Inert when there are no pages.** A module with no pages has no module navigation to label, so a
  `landingLabel` or `landingIcon` on such a module is accepted and unused.
- **No SDK runtime change.** `@ekklesia/module-ui-sdk`'s navigation capability reports locations and
  paths, never labels or icons; the mount ABI stays at version 2; `ModuleUiHostContext` is unchanged.

**Naming conventions for module authors.** A module that declares pages should declare `landingLabel`:
name the landing view for what a person does or sees there ("Playback", "Directory", "Calendar"), not
for the module ("Signage") and not generically ("Home", "Overview", "Dashboard"). Labels are short
nouns, like the pages beside it. Give icons to all of a module's entries or none, so the labels line
up, and pick a subject for the entry rather than a decoration.

### A module with no pages is one page

A module that declares no pages — every manifest v8 module, and a v9 module that omits `pages` or
declares an empty list — **never has a module context**. The module-focused sidebar is not entered
for it at any address:

- Its link in the global navigation opens `/<module-id>` with one click; the Overview, the
  administrator's groups, every other module, and Settings stay in view, and the module is the
  selected item where the administrator placed it (its group opens on arrival, ADR 0067).
- There is no back arrow, no header naming only the module, and no list of one entry — in the
  expanded sidebar, the collapsed rail (the module stays its own icon or its group's menu item), and
  the phone drawer.
- The same holds on a direct load, a refresh, and Back and Forward: the navigation is a function of
  the address and the module's declaration, as ADR 0068 decided.
- **Having Settings does not make a module multi-page.** Its Settings stay in the platform's Settings
  hierarchy, reachable through global Settings, where they have always been. If the module opens
  `/settings/<module-id>?return=<its own route>` through its navigation capability, the global
  navigation shows (there is no module navigation to keep), and the Settings page shows its own
  *Back to …* link to that route.
- Unchanged: groups, placements, and addresses (ADR 0067), the mounted module's identity (a module is
  mounted by identity, not path; going to or from it never remounts any other module), authority (the
  entry is listed only when the server sent it for this person), the host's *Page not found* beneath
  its root, and all kiosk and display behaviour.

### Settings and the two ways in (clarifying ADR 0068, Core issue #118)

ADR 0068 and 0063 said that a module's Settings page returns "with its own *Back to …*" while the
module's navigation stays visible. The shipped behaviour (since #117) is the following, and is the
decision:

| Settings page reached | Navigation shown | The page's *Back to …* link |
| --- | --- | --- |
| from a module **with pages**, via the module's Settings entry or its navigation capability (valid `?return=` naming that module's route) | the module's, Settings selected | **not drawn**: the landing entry and the pages beside it are the way back; the header has the back arrow |
| the same, after the back arrow has shown the global navigation | global | drawn, to the exact `?return=` route |
| from global Settings, a bookmark with no return target, a return target for another module, or an invalid or unavailable one | global | drawn, to Settings (or the valid return route) |
| for a module **with no pages**, by any route | global | drawn, to the valid `?return=` route, else to Settings |

Return-target validation, authorisation, and the rule that the context follows the address (and so
survives a refresh, a new tab, Back, and Forward) are unchanged from ADR 0063 and 0068.

## Alternatives

- **Make the header a link but not selected.** Rejected: it keeps the header doing two jobs, and a link
  that is not an item in the list is the problem this removes.
- **A new route for the landing view** (`/signage/playback`, or `/signage/home`). Rejected by ADR 0063:
  no page has two addresses, and Core cannot know a module's landing view is a page its router owns.
- **A manifest v10, or a `landing` object with a path and a component.** Rejected: nothing about the
  parsing or meaning of an existing document changes, and a label is all the sidebar needs. Adding a
  major version would force every v9 module to re-declare to keep working.
- **Always show the module's name as the landing entry's label** (no new field). Rejected as the only
  behaviour: Signage's landing view is Playback, and the name above and below would otherwise be the
  same word. It is kept as the **fallback** when no label is declared.
- **A generic fallback ("Home", "Overview").** Rejected after review: it puts the same word in every
  module and says nothing about the module's own landing view. The module's name is the honest
  default, and a descriptive `landingLabel` is what authors are asked to provide.
- **Let the shell supply the fallback.** Rejected: the server already knows the module's name and
  resolves the label once, so the browser performs no joining of its own and the wire has one shape.
- **A separate icon system, or new fields for page icons** (an `iconSet`, an SVG, or a URL).
  Rejected: the curated Lucide registry and its validator already exist for the module's own icon
  and are reused unchanged.
- **A placeholder icon for an entry that declares none.** Rejected: a stand-in suggests the entry has
  an icon of its own and makes an older module look unfinished beside a newer one.
- **A one-entry module context** (header, back arrow, the module's name) for every module. Rejected
  here as in the Context: it is a click and a heading that add nothing.
- **Hide the back arrow for a module with pages when the person came from the module.** Rejected: the
  arrow is the one way to see every module without leaving the page (ADR 0068).

## Consequences

- **Core only.** `@ekklesia/contracts` (one optional schema property, one constant, and the label
  grammar shared with page labels), the module UI publication record, the Dashboard navigation
  response, and `@ekklesia/shell`. No Core table, route, permission, migration, or kiosk/display
  behaviour changes, and no module code changes.
- **Public packages.** `@ekklesia/contracts` and, through its re-exports, `@ekklesia/module-sdk` gain an
  optional type members and two registry names: backward-compatible for authors, and a feature release
  of those packages. A module that **declares** `landingLabel`, `landingIcon`, or a page `icon`
  needs a Core and SDK that know the fields: older Core (0.2.6 and earlier) validates `navigation`
  and each page strictly and **refuses** an unknown key (and an icon name it does not have), so a
  module adopting them sets its `compatibility.platform` and `compatibility.moduleSdk` to the Core
  release that ships this change. A module that declares none of them — Signage 0.2.0 — keeps working
  on every Core that supports v9, and on this one shows its landing entry as "Signage", in text.
- **Released modules.** Signage 0.2.0 needs no change; its landing view, Playback, appears as
  "Signage" until a later Signage release declares `landingLabel: "Playback"` and its icons. Manifest
  v8 modules keep opening directly, in the global navigation.
- **Superseded behaviour** (ADR 0068): the clickable module name and its ancestor styling; a focused
  root experience for modules with no pages; the single-icon rail for one; "the manifest is
  unchanged"; the landing-label deferral. Everything else in ADR 0068 stands, including the back
  arrow's semantics, the context being a function of the address, the live region and focus rules, the
  drawer and scroll-lock behaviour, and groups untouched.
- **Existing tests** that opened a module without pages and expected a back arrow now assert the
  global navigation, and the deploy smoke's module checks branch on whether the opened module
  declares pages.
- **Design documentation.** DESIGN.md §4.2–§4.4 and ROADMAP.md live outside this repository (moved into
  [`docs/product/`](../../product/README.md) by
  [#102](https://github.com/ZayinSoftware/Ekklesia/pull/102)); they need
  the changes listed in the pull request: the header is identification, the landing view is the
  first entry with an optional module-provided label (the module's name when none) and optional
  entry icons, and a module with no pages has no module navigation.

## Deferred

A module-contributed landing summary; per-locale landing labels (as for page labels);
and remembering that a person prefers the global list while working in a module. Each would need its
own decision.
