# 0134: What the sidebar shows is chosen in Settings → Navigation

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decisions of 2026-12-24 and 2026-12-25 (UTC), made on pictures of the pages:
  - **2026-12-24 21:53 UTC:** the sidebar choice is a live picture of the sidebar beside its choices,
    with no note about sign-in.
  - **2026-12-25 00:16 UTC:** the sidebar choice leaves Branding for Settings → Navigation, "as
    that's what it affects. And branding is like church colors the name and actual branding."
  - **2026-12-25 00:17 UTC:** in 0.2.11, in the same pull request as the Branding page's redesign.
- Date: 2026-12-25
- §4 superseded in part, once it is built, by [0146](0146-one-navigation-drawn-three-ways.md): the button that collapses the
  sidebar is always at the account.
- **Amends [0129](0129-settings-general-joins-branding.md) §1** (Branding holds the church's name,
  its logo, and what the sidebar shows), **[0102](0102-stage-2-5a-installation-and-operational-setup.md)
  §9** (slice S4c: Settings → Branding offers the sidebar choices), and
  **[0067](0067-administrator-owned-navigation-groups.md)** (Settings → Navigation holds the groups
  editor).
- **Related:** [0046](0046-installation-owned-branding.md) (installation branding),
  [0077](0077-administrative-authority-without-a-permanent-owner.md) (each owner-only section's
  later permission), DESIGN.md §4.2 (sidebar branding) and §9 (Settings destinations); Core issues
  #296 and #297.

## Context

Since ADR 0129, Settings → Branding has held the church's name, its logo, and what the top of the
sidebar shows. The first two are the church's identity, used wherever the church is named: sign-in,
the browser tab, a display's pairing screen, and the sidebar. The third is only how the sidebar
presents that identity. It changes nothing else, and sign-in ignores it (ADR 0102 §9).

The maintainer's review of the redesigned Branding page found that the sidebar choice does not fit
there. Branding is to hold the church's own branding: its name, its logos, and later its colours
(#297). Settings → Navigation already arranges the sidebar's groups (ADR 0067), so it is where an
owner looks for how the sidebar looks.

## Decision

### 1. Where each setting is

- **Settings → Navigation begins with what the top of the sidebar shows:** a live picture of the
  sidebar as everyone will see it, with the church's own name and logo and the installation's first
  running modules, beside the choices. The groups follow, under their own heading, with New group
  beside it. The page's line in Settings is "The sidebar and its groups."
- **Settings → Branding holds the church's name and logo** (and, later, its colours). Its line in
  Settings is "Your church's name and logo." The name heads the page, on its own, and the logo
  follows.
- **The choices are the same four,** stored as they are: the name (`name`, the default), the logo
  (`logo`), both (`both`), or nothing (`hidden`). Their labels are "Name", "Logo", "Name and logo"
  and "Hidden".
- **No note about sign-in.** The choice says what the sidebar shows. Sign-in keeps its own rule
  (ADR 0102 §9: the name and the logo whenever they are set, whatever the sidebar shows), and the
  page does not repeat it.

### 2. Who can change it

- **The choice stays the platform owner's,** as it was on Branding. Its route
  (`PUT /api/v1/installation/settings/sidebar`), its revision, its audit record, the trusted `Origin`
  and the owner's gate are unchanged.
- Settings → Navigation is open to anyone with `core.dashboard.navigation.manage` (ADR 0067), which
  is wider than the owner. **Only an owner sees the sidebar choice there,** the owner being anyone
  whose Settings lists Branding. Anyone else sees the groups alone, and the page reads no
  installation settings for them.
- Moving the choice does not give it to `core.dashboard.navigation.manage`. When ADR 0077's
  per-section permissions come, the ADR that brings them decides which one the choice takes.

### 3. How it saves

Unchanged (issue #296, ADR 0129 §2). A pick saves for everyone as it is picked, with Saved and Undo
beside it and no Save button. Only the newest pick made while one is on its way is sent next. A
refusal keeps the pick with Retry. Someone else's change first, or an answer whose outcome isn't
known, reads the settings again before anything else can change. The name, the logo and the choice
keep their own revisions, so an answer about one never puts back an older value of another, across
the two pages as on one.

### 4. Nothing else changes, but Hidden's empty row

The sidebar, the collapsed rail and the phone drawer draw the choice as before, with one fix that the
maintainer's hands-on test of this change found. Hidden left a row at the top of the sidebar that
held only the collapse button, though Hidden "removes the whole branding card and the space it
takes" (DESIGN.md §4.2). Now, with Hidden, there is no such row: the collapse button moves to a row of
its own just above the account area, in the expanded and the collapsed sidebar. Every other choice
keeps the button where it was, and the phone drawer has its own close button, unchanged.

Sign-in, the tab title and the pairing screen are unchanged. No route, stored value, migration or
response changes. `/settings/branding` and `/settings/navigation` keep their addresses.

## Consequences

- An owner finds the sidebar choice beside the groups it sits above, and Branding is about the church
  alone, with room for its colours and a second logo.
- Someone who manages navigation but is not the owner sees no change to Settings → Navigation.
- The deploy smoke test picks the sidebar choice on Settings → Navigation and changes the name and
  the logo on Branding.
- Any later choice for the sidebar, such as more logos to choose between, goes in Settings →
  Navigation too.

## Alternatives considered

- **Keep the choice on Branding (ADR 0129).** Rejected by the maintainer: it is how the sidebar
  looks, not the church's branding.
- **A page of its own, such as Settings → Sidebar.** Rejected: Navigation is already the sidebar's
  page, and ADR 0129 removed a page that held one setting.
- **Let anyone who manages navigation change it.** Rejected for now: it would let someone who is
  not the owner change how the church is presented, which needs its own decision.
- **Keep a note that sign-in always shows the name and logo.** Rejected by the maintainer: the page
  needs no line about a screen it does not change.
