# 0144: The product's name and icon stand in for the church's in the Dashboard until it sets its own

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records two
  messages of the maintainer's of 2026-12-27, the first with a picture of the logo:
  - **00:41 UTC:** "This is the logo I was thinking for Ekklesia. I was thinking it could be on the
    readme and it would be built into the dashboard as a place holder for the icon and then Ekklesia
    being the church name".
  - **00:43 UTC:** "And the logo can change colors. It's not a black logo. So feel free to change the
    color when it makes sense".

  The rest is this pull request's reading of them, for the maintainer to approve with it: that each
  part is replaced on its own (§1), where the two show and where they never do (§2 and §3), and that a
  new installation's sidebar starts with *Name and icon* (§4).
- Date: 2026-12-27
- **Amends:**
  - **[0046](0046-installation-owned-branding.md)**, *How installations configure it*: "No product
    name is ever a default", "With no name configured, the wording is neutral", and "The platform
    ships no logo, favicon or icon". They no longer hold for the Dashboard, its sign-in pages and the
    browser tab until the church sets its own. The principle, that nothing of the product's is forced
    and all of it can be removed, stands.
  - **[0133](0133-full-and-compact-logos-and-five-sidebar-choices.md)** §2 (*Name* is the default) and
    §3 ("No fallback is ever the product's own name or mark").
  - **[0102](0102-stage-2-5a-installation-and-operational-setup.md)** §9 and
    **[0134](0134-sidebar-choice-moves-to-settings-navigation.md)** §1, where the sidebar's default is
    the name.
- **Related:** [0039](0039-shared-design-tokens-and-elements.md) (colours come from the design tokens);
  DESIGN.md §2.1 and §4.2; ROADMAP §3.1.

## Context

A new installation names nothing. Its sidebar starts with the first navigation row, its sign-in page
says only "Sign in", and Settings → Branding shows an empty field and two empty tiles. That was
deliberate: ADR 0046 made neutral wording the default, so that a church which never thought about
branding would not show the software's name to its people.

The product now has a logo, and the maintainer wants the Dashboard to start with it. A new
installation then looks finished rather than empty, and Settings → Branding shows an owner what goes
where. What ADR 0046 protects still matters: a congregation should see its church, not the software.

## Decision

### 1. The church's own always comes first

The product's name, "Ekklesia", and its icon, the logo, are stand-ins. Each gives way as soon as the
church has something of its own for that place:

| The church has set | Name shown | Icon shown |
| --- | --- | --- |
| Nothing | The product's | The product's |
| A name, and no logo of either kind | The church's | The product's, beside the church's name in the sidebar's *Name and icon* and nowhere else |
| A Logo or an Icon, and no name | None, as before | The church's |
| A name and a logo | The church's | The church's |

- **The product's name shows only while the church has set nothing at all,** so it never sits beside a
  church's own logo.
- **Either logo replaces the product's icon,** because each of the church's logos already stands in
  for the other (ADR 0133 §3).
- **Nothing is stored.** The church's name and logos stay unset in the database, the API and the audit.
  The stand-ins are drawn by the shell, so a church that removes its name and logos sees them again,
  and no church name rule, password rule or email reads "Ekklesia" as the church's name.

### 2. Where they show

- **The sidebar,** by its choice. *Name* shows the name. *Name and icon* shows the icon beside it.
  *Logo* and *Icon*, with nothing set, show the product's icon, with its name beside it for *Logo*;
  once the church has a name and no logo, both show that name, as before. The collapsed sidebar shows
  the icon wherever the expanded one does.
- **Sign-in, password recovery and email verification pages,** while the church has set nothing:
  "Sign in to Ekklesia" with the icon above it. Once the church has a name, the product's icon is gone
  from these pages, whether or not there is a logo.
- **The browser tab:** "Overview · Ekklesia" until there is a church name or logo.
- **Settings → Branding:** the empty name field shows "Ekklesia", greyed, and the Icon's tile shows the
  product's icon with an upload button only, since there is nothing to remove. The Logo's tile is empty
  as before.
- **The picture on Settings → Navigation,** which draws what the sidebar shows.

### 3. Where they never show

- **When the sidebar's choice is *Hidden*:** no name and no icon there, as before.
- **When the server hasn't said what the church set** (the read failed, or took too long): neutral
  wording and no icon. Otherwise a slow read would show the product's name to a church that has its own.
- **On displays:** pairing, offline and failure screens are on a wall the congregation reads.
- **In emails:** with no church name they use neutral wording.
- **In modules, and in any other wording:** the rest of ADR 0046 is unchanged. No other text in the
  product names it, and a test allows the name in one source file of the shell only
  (`surfaces/shell/src/browser/product-identity.tsx`).

### 4. A new installation's sidebar starts with *Name and icon*

With *Name*, the default until now, a new installation's sidebar would never show the icon. The default
becomes `both`.

Migration `0029_installation_sidebar_default` changes the column's default, and moves the stored choice
from `name` to `both` only where the church has no name and no logo and nobody has ever changed the
choice. That covers a new installation, whose row an earlier migration has just added. Every other
installation keeps its choice, including one that has a name and never touched the choice, and one that
picked *Name* itself.

Two sidebars change on an upgrade, then. One with nothing in it, which was empty at the top, shows the
product's name and icon until the church sets its own. One whose owner chose *Name and logo* (now *Name
and icon*), and set a name but never a logo, shows the product's icon beside that name.

### 5. The logo's colour

The icon is drawn in one colour, the theme's accent (`accent.strong`), so it follows light and dark mode
and, later, the church's own accent colour (#297). It is a vector drawing in the shell's code, never
fetched from anywhere.

The README shows the same drawing in the accent colour, with a lighter one for a dark page.

### 6. Not included

A favicon, an app icon and a web app manifest stay where ADR 0133 §6 left them: later, with their own
decision. So does the logo on a display.

## Consequences

- A church that installs Ekklesia and changes nothing shows the product's name and logo to whoever opens
  its Dashboard's sign-in page. ADR 0046 rejected that as forcing it by default. The maintainer now
  accepts it, for the Dashboard and until the church types its name: one field removes the product's
  name everywhere, and one upload removes its icon.
- "No screen names the product" can no longer be tested by rendering every screen of a new installation.
  The tests check instead that the name is written in one place, that only the rule in `branding.ts`
  uses it, that nothing on a display does, and what each screen shows for each combination of a name
  and logos.
- After a rollback, the earlier release shows neutral wording again. It knows `both`, so nothing in the
  database is unreadable to it.

## Alternatives considered

- **Show the stand-ins only on Settings → Branding, as examples.** It keeps ADR 0046 whole, but the
  Dashboard would still start empty, which is not what was asked.
- **Drop the product's icon as soon as the name is typed.** The sidebar's *Name and icon* would then
  show the name alone until an icon is uploaded, and an owner who set only the name would not see that
  an icon belongs there. The icon was asked for as a placeholder for the church's icon, so it stays
  until there is one.
- **Keep the product's icon on sign-in once the church has a name.** The people who sign in are the
  church's; a mark they don't know above their church's name looks like a mistake.
- **Store "Ekklesia" as the church's name on a new installation.** Then emails, displays and modules
  would read it as the church's own, and an owner would have to delete it.
- **Keep *Name* as the default.** The logo would not be in the sidebar until an owner changed a setting.
- **Move every installation that never changed its choice to *Name and icon*.** A church with a name would
  find the product's icon beside it after an upgrade it didn't ask for.
