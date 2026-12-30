# 0146: One navigation, drawn three ways: a floating sidebar, a dock, and a phone's bottom bar

- Status: Accepted on the maintainer's approval of the pull request that adds it (#382, 2026-12-27). The
  maintainer approved this direction the same day, with one correction that section 3 records. When it is
  built is the maintainer's to decide; until then the navigation stays as the earlier decisions have it.
- Date: 2026-12-27
- **Supersedes in part [0068](0068-module-focused-dashboard-navigation.md)** (the two navigation contexts
  and the back arrow between them),
  **[0069](0069-module-landing-entry-and-single-page-modules.md)** (the module header with its back
  arrow, and the row of "Settings and the two ways in" that depends on it),
  **[0067](0067-administrator-owned-navigation-groups.md)** ("The collapsed rail: one icon per group, with
  a menu"), **[0058](0058-dashboard-shell-navigation-and-lucide-icons.md)** ("Phones: the same navigation
  in a drawer"), **[0064](0064-stage-1-shell-review-corrections.md)** ("Phones get a restrained sticky
  header"), and **[0134](0134-sidebar-choice-moves-to-settings-navigation.md) §4** (where the button that
  collapses the sidebar sits).
- **Amends [0062](0062-account-area-and-synced-appearance-preferences.md)** (one more stored preference)
  and **[0027](0027-dashboard-navigation-and-flat-modules.md)** (a question it left open: whether to list a
  module in which a person can do nothing). It carries
  **[0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md)**'s drawer behaviour over to the
  sheet. Section 8 says exactly what changes in each, and what does not.
- **Related:** [0028](0028-module-operational-lifecycle.md) (what the server lists),
  [0057](0057-dashboard-urls-are-host-owned-routes.md) (addresses),
  [0061](0061-settings-hierarchy-and-module-settings-routes.md) (Settings in the same list),
  [0063](0063-module-navigation-contract-manifest-v9.md) (a module's pages),
  [0145](0145-windowlight-materials-backgrounds-and-accessibility.md) (materials),
  [0147](0147-keeping-your-place-and-your-work.md) (keeping your place); DESIGN.md §4.

## Context

Since ADR 0068, opening a module replaces the list of modules with that module's own pages, and an
arrow brings the list back. It solved a real problem: the open module's pages were buried in a long list.

It also made the other modules one step further away at the moment someone needs them. Work in a
church crosses modules all the time: an event becomes an announcement, and the announcement goes on a
screen. The maintainer approved the opposite: **the open module expands where it is, and everything
else stays in sight.** ADR 0068 had considered that ("Keep other modules visible beneath a
collapsed section") and rejected it because the list became too long. This decision answers that
problem with folding groups instead of hiding modules.

Phones have the same distance problem: every change of place starts with a menu button in the corner
furthest from the thumb.

## Decision

### 1. One structure, three drawings

There is one navigation: Overview; the church's groups with their modules; modules in no group;
Settings; and the person's account. The server sends it, for this person, in the church's order
(ADR 0027, ADR 0028, ADR 0067). The shell draws it in one of three ways:

- **Expanded:** a floating sidebar with icons and names.
- **Collapsed:** the same sidebar as a dock of icons.
- **On a phone:** a bar at the bottom, and a sheet with everything.

All three read the same list and the same rules for what is current, folded, and in what order. None
has entries, an order, or a setting of its own. What one shows, the others can reach.

One more entry comes and goes: **Not saved yet,** while something in this tab has not been stored (ADR
0147 §4). The host draws it in all three, outside the groups and above the account. It is not part of the
church's arrangement, so nothing in that arrangement can hide it: not a module left out of the list, not
a folded group, and not a phone's bar that has no place for the module.

**A person's list holds the places they can use.** Settings already shows each person only the sections
they may open. Modules do not follow that yet: today every running module is listed for everyone who is
signed in, and ADR 0027 left open whether that is right. From now on, a module that declares
permissions is not listed for a person who holds none of them, in any scope. The server decides that
with the permission answers it already works out for each module in the same response, so there is no
second rule and no new query. The response still describes the module and marks it as not listed, so
that its address keeps answering as it does today.

**What is shown is never what is allowed.** Folding, order, side, leaving a module out, and the places in
a phone's bar change where something is drawn, never who can open it. Every address and every route is
checked as before.

### 2. The expanded sidebar

- It floats at the edge of the window on Thin glass (0145), with the page beside it, not beneath.
- **The church's branding stands above the list,** as the church chose in Settings → Navigation (ADR
  0134). This decision draws whatever that choice shows and adds no choice of its own. With *Hidden* there
  is nothing above the list and no room kept for it.
- **The button that collapses it is at the bottom,** at the end of the account's row. It is there whatever
  the church chose for its branding, so *Hidden* needs no extra row for it and the button never moves when
  that choice changes.
- **Overview and Settings stay in sight,** and so do the church's branding at the top, the account at
  the bottom, and **Not saved yet** when it is there. Only the church's groups between them scroll, with a
  soft edge that shows there is more.
- **A group folds and unfolds** from its name. Which groups are folded is this browser's own state, as
  ADR 0067 decided, and arriving at a page inside a folded group opens it.
- **The open module expands in place:** its pages appear beneath it, in the manifest's order, with the
  landing entry first and the module's own Settings last, as ADR 0069 names and orders them. The other
  modules stay where they are. Only one module is ever expanded, because only one is open.
- **A module with no pages** is one entry, as ADR 0069 decided.
- **Settings works the same way.** Its landing page (ADR 0061) is its first entry, "All settings".

```text
Overview
▾ Presentation
    Signage                 the open module: a label
      Playback              its first page
      Timelines             ← the open page
      Images
      Settings
    Announcements
    Bible
▸ People & Ministry
Media
──────────
Settings
```

### 3. Choosing where you already are

**Choosing the open module does nothing.** It does not go to its first page, reload it, scroll it, add
to the browser's history, close an inspector, or clear a selection.

- In the sidebar the open module's name is therefore **plain text that heads its pages**, not a link that
  seems to do something. The module's first page is an entry of its own beneath it, and going there is a
  choice someone makes on purpose.
- In the dock, the open module's icon opens the menu of its pages.
- On a phone, the bar's button for the open module does nothing, except to close the sheet if that is
  open.
- **An entry for a page is always an explicit choice.** On a detail beneath Timelines, choosing
  Timelines opens the list of timelines.

**Choosing another module** goes back to where the person last was in it, or to its first page if they
have not been there. ADR 0147 says how that place is kept and what wins over it. The link carries that
address, so that opening it in a new tab goes to the same place.

### 4. The dock

- Collapsed, an **open group shows its modules** as icons. A **folded group is one icon,** its own, that
  opens a menu of its modules. This is what makes the dock work with many modules: a church folds what it
  uses less.
- The open module's pages appear as icons beneath it when every one of them declares an icon. Otherwise
  its icon opens the menu of them, as ADR 0068 built it.
- At the top is the logo that the church's choice gives a collapsed sidebar, if it gives one, and otherwise
  nothing. The button that expands the dock again is beneath the account, in the same piece of glass.
- Overview, Settings, and the account stay in sight, and the groups scroll between them. So does **Not saved
  yet,** as an icon, while there is something to show.
- Every icon keeps its name in the document and shows it on hover and on keyboard focus (ADR 0058).
  Collapsed or expanded stays a preference of this browser. Until someone chooses, it is a dock in a
  window too narrow for a full page beside the sidebar.

### 5. Who sets what

| | Set by | Where | Until someone chooses |
| --- | --- | --- | --- |
| Groups, their names, icons, and order | The church | Settings → Navigation | As today (ADR 0067) |
| Which modules are in the list | The church | Settings → Navigation | Every running module |
| Whether the sidebar starts expanded or as a dock | The church | Settings → Navigation | Expanded |
| The places in a phone's bar, up to four | The church | Settings → Navigation | Overview and the first three modules |
| Expanded or a dock after that | Each browser | The button in the sidebar | What the church chose |
| Which groups are folded | Each browser | The group's name | All open |
| Left or right | Each person | Account → Appearance | Left |

- **The church's part is one arrangement,** the one ADR 0067 stores, with its one permission
  (`core.dashboard.navigation.manage`), its one route, and its one revision. The new choices join it.
- **Leaving a module out of the list is not turning it off, and takes no access away.** Its address, links to
  it, and its place in Settings work as before. While it is open, it shows at the end of the
  list, so that the navigation always says where you are. Turning a module off stays in Discover
  (ADR 0028).
- **The side is stored with the person's account** (ADR 0062), because it is about a hand and a habit and
  not about one computer. The keyboard order and the landmark do not change with it: the navigation
  still comes before the page.

### 6. Phones

- **A bar floats at the bottom** on Dense glass, clear of the home indicator: up to four places the
  church chose, and **All pages.** A place this person cannot open is left out, and the next module in the
  church's order that they can open takes its room.
- **When the open page is somewhere else,** All pages is the current button and carries that place's
  name, so the bar always says where you are.
- **The open module's pages** are a second row in the same bar, which scrolls sideways when they do not
  fit. The host draws it. A module still draws no tabs for its own pages (ADR 0063).
- **Not saved yet** is a row of its own on the bar, for as long as it is needed.
- **All pages opens a sheet** with the whole navigation, exactly as the sidebar draws it, with the
  church's name or logo at the top as the church chose (ADR 0134) and the account at the bottom.
  Targets are 48 px, and folding works in it.
- **The sheet is the drawer of ADR 0058 and ADR 0065 in another place,** with all of its behaviour: a named
  modal dialog, the page behind it inert, the focus trap, Escape, focus back to the button, the
  scroll lock, and Back and Forward closing it.
- **The sticky header with the menu button goes.** The page's own title says where you are.
- **Nothing hides behind the bar.** The page has room beneath its last line, and anything scrolled into
  view, such as a focused field, stops above it. While the on-screen keyboard is open, the bar steps
  out of the way.

### 7. Accessibility

- One `nav` landmark, and exactly one entry with `aria-current="page"`.
- Every entry that goes to a page is a real link. One that folds a group, or opens a menu or the sheet, is a
  real button with `aria-expanded`. That includes **Not saved yet** when there are several pieces.
- The open module's name heads the list of its pages and names it.
- The announcement "Showing Signage navigation" goes, because nothing is replaced any more. After a
  choice, focus goes to the page as ADR 0057 decided.
- Expanding, collapsing, and changing side or layout never remount the open module (ADR 0058).
- The sidebar, the dock, and the bar can be used with a keyboard alone, at 400 per cent zoom, and in a
  window 320 px wide.

### 8. What changes in earlier decisions

| Decision | Superseded | What stays |
| --- | --- | --- |
| 0058 | The drawer on phones, and its menu button above the page | The breakpoint, icons and tooltips, the browser's own collapsed mode, the account menu, that a change of layout never disturbs the page |
| 0064 | The phone's sticky header with the page's name | Safe areas, viewport height, a new page starting at its top, the collapsed geometry |
| 0065 | Nothing; the sheet takes over what it says about the drawer | The scroll lock, the focus trap, 16 px fields |
| 0067 | In the dock, an open group's modules show as icons. Only a folded group is one icon with a menu. The stored arrangement also says which modules are left out, how the sidebar starts, and the places in a phone's bar | Groups belong to the whole church; the editor, its permission, and its API; order; an empty group is not drawn; folding is this browser's own state; arrival opens the group |
| 0068 | The module context, the back arrow, the live region, and "a link to its landing view" when the open module is chosen again. Its rejected alternative "Keep other modules visible" is adopted, in the form above | The menu of a module's pages; the module's own Settings last, only when this person may open it |
| 0069 | The header with the back arrow, and what the *Back to …* table says about it | "The header identifies, the list navigates": the module's name is plain text. The landing entry first, its label and icon; pages in manifest order; a module with no pages is one entry. On a module's Settings opened from the module, no *Back to …* is drawn; reached any other way, it is |
| 0027 | Its open question about "permission-aware navigation visibility" is answered (section 1) | Modules are flat, the server resolves the list, and arranging it grants nothing |
| 0134 | §4: the collapse button beside the branding, or in a row of its own above the account with *Hidden*. It is now always at the account (section 2) | Where the choice is made, who may make it, how it saves, which choices there are, and that *Hidden* takes no room |
| 0062 | — (one more nullable column with a `CHECK`: the side; null means left) | One table, one route, each person only their own |

ADR 0028, 0057, 0061, and 0063 are not changed. The manifest is unchanged, and so is
`context.navigation`: a module does not learn how the navigation is drawn. ADR 0061 already has Settings
expand in place in the same list, with the same addresses.

## Alternatives

- **Keep the two contexts and add a way to switch modules.** Rejected: two lists and a switcher do what
  one list does.
- **Let every module be expanded at once.** Rejected: that is the long list ADR 0068 was right about.
- **Choosing the open module goes to its first page.** This was the proposal. Rejected by the
  maintainer: it throws away the place of someone who only meant to look.
- **Let each person choose their own places on a phone.** Wanted later, not now.
- **A separate arrangement for phones.** Rejected: two lists to keep in step. The church only picks which
  places of the one list are in the bar.
- **Let the church choose, for each role, which modules are listed.** Rejected: a second place that looks like
  it decides access. What a person can do already says what is useful to list.
- **Keep listing modules a person can do nothing in.** Rejected: with many modules, most volunteers would see
  mostly doors that do not open.
- **A bar at the bottom on desktop too.** Rejected: it costs height, which wide screens have least of.
- **Store collapsed or expanded with the account.** Rejected for the reason ADR 0058 gave: a laptop
  and a large screen want different answers.

## Consequences

- The shell's navigation is rebuilt on the shared parts (0145 §8).
- One Core migration adds the three choices to the arrangement, and one the preference column. The
  arrangement's API gains the same three, all optional, so that an arrangement saved before still reads.
- Someone without any permission in a module stops seeing it listed. Its address still answers as it does
  today, and says that they have no access.
- `data-nav-context` and the announcements go. The checks that press the back arrow are rewritten. No
  module reads them.
- Modules need no change and no release.
- Signage's first page is one press further for someone who used to press "Signage" to get back to it,
  and it is always in sight beneath the name.
- Churches with many modules depend on groups. Settings → Navigation already makes them, and the
  approved model was checked with 17 modules in four groups.

## Deferred

- Other navigation layouts, and a person's own shortcuts on a phone.
- Finding a page by typing its name.
- Pinning two modules side by side.
