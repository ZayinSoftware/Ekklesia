# 0133: A Logo and an Icon, and five sidebar choices

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records two
  requests of the maintainer's on 2026-12-21. The first (19:24 UTC) reads in part:
  - "Extend the existing Branding configuration to support two distinct logo assets."
  - "Existing installations with one configured logo must continue working without requiring
    administrators to upload another asset."
  - "This is an explicit expansion of the current single-logo branding scope. … Do not implement
    unrelated future branding integrations as part of this change."

  The second (20:11 UTC) refines it, and where the two differ the second stands:
  - "Rename "Primary logo" to "Full logo." … Full logo: The church's full logo or wordmark. Compact
    logo: A smaller emblem or icon suitable for constrained spaces. Neither logo should be
    considered inherently more important than the other."
  - "Replace the four existing options with five explicit choices: Name only. Compact logo only.
    Full logo only. Name and logo. Hidden."
  - "Hidden: Remove the entire branding region and its occupied space. … Hidden must remain hidden
    in both expanded and collapsed states."
  - "Existing installations using the previous Logo only preference should retain their effective
    appearance where possible."

  The maintainer then chose the page and the names from pictures of it, and these choices stand
  where they differ from the requests:
  - **2026-12-25 00:07 UTC:** no spelled-out labels such as "Replace", and no hints shown all the
    time: "Spelling things out makes the user feel dumb."
  - **2026-12-25 00:10 UTC:** the two are named **Logo** (the full logo) and **Icon** (the compact
    one), from Wide and Square, Logo and Emblem, and Wordmark and Symbol.
  - **2026-12-25 00:16 UTC:** the sidebar choice moves to Settings → Navigation
    ([0134](0134-sidebar-choice-moves-to-settings-navigation.md)).

  Amended by [0144](0144-product-name-and-icon-until-the-church-sets-its-own.md): §2's default is *Name
  and icon*, and §3's fallbacks may end with the product's own name and icon until the church sets its
  own.
- Date: 2026-12-21; the names and the page, 2026-12-25
- **Amends [0046](0046-installation-owned-branding.md)** (*Deferred*: "compact logos", "One logo
  comes with ADR 0102"), **[0102](0102-stage-2-5a-installation-and-operational-setup.md) §9** (one
  logo for 2.5a, "Later: a compact or icon logo"; and its update of 2026-12-04, four sidebar
  choices), and **[0080](0080-security-audit.md) §3** (`settings.identity.update`'s `field` gains
  `compact-logo`, within `actionVersion` 1, as [0086](0086-device-and-module-audit-coverage.md) §4
  added values to an enumeration).
- **Related:** [0129](0129-settings-general-joins-branding.md) (Branding holds the name and the
  logos), [0134](0134-sidebar-choice-moves-to-settings-navigation.md) (the sidebar choice is in
  Settings → Navigation); DESIGN.md §2.1 (an optional compact or icon logo), §3.4 (branding assets) and
  §4.2 (the sidebar, expanded and collapsed).

## Context

ADR 0102 §9 gave the church one logo, and listed a compact or icon logo for later. One file has to
serve every place a logo shows, and those places want different shapes:

- a church's full logo is usually a wordmark or a horizontal lockup, several times as wide as it is
  tall. It reads well across the top of the sidebar and above the sign-in heading;
- beside the name, in a row as tall as a control, a wordmark shrinks to a sliver, and it repeats the
  name it sits beside;
- the collapsed sidebar is a small square: a wordmark there is unreadable.

A church usually has both already: the full logo, and an emblem or icon cut from it. Which one the
sidebar shows is the church's choice, not a rule the platform guesses: some churches lead with the
wordmark, others with the emblem.

## Decision

### 1. Two logos, each its own field, neither ranked above the other

- **The full logo**, which people see named **Logo**, is the church's full logo or wordmark. It is
  the logo every installation already
  has: the stored `logo` field, its columns, its routes and its revision are unchanged. **Nothing is
  migrated:** an installation with one logo has it as its full logo.
- **The compact logo**, which people see named **Icon**, is a smaller emblem for constrained
  spaces. Core stores it beside the
  full logo, in the same branding row (migration `0028_installation_compact_logo`:
  `compact_logo_media_type`, `compact_logo_bytes`, `compact_logo_digest`, and
  `compact_logo_revision`, with the full logo's checks on type, size, and digest).
- **Both are optional, and the same rules apply to both** (ADR 0102 §9): PNG or SVG, at most
  256 KiB, a PNG at most 2048 × 2048, an SVG within the allowlist, checked at upload and again
  before it is shown or delivered, and only ever shown as an image.
- **Each has its own upload, replacement, removal, and revision.** A change to one never refuses or
  overwrites the other, nor the name or the sidebar choice. Each change writes one
  `settings.identity.update` record naming its field: `logo` or `compact-logo`, never the file.
- **The routes** follow the full logo's: `PUT /api/v1/installation/settings/compact-logo?revision=N`
  with the file as the body, and `DELETE` with `{revision}`, the platform owner's alone through the
  one owner gate. The public presentation and the owner's settings gain `compactLogo` (`{url,
  mediaType}` or `null`), and the settings `compactLogoRevision`.
- **One delivery route.** `GET /api/v1/installation/logo/<digest>` serves whichever current logo has
  that digest, with the same headers. A removed or replaced logo's address stops working, unless the
  other logo is the same file.
- **The stored field keeps its name.** `logo` is the full logo in the API, the database and the
  audit record, and the compact one is `compactLogo` (`compact-logo` in routes and records); only
  the words people read say "Logo" and "Icon".

### 2. Five sidebar choices

The sidebar's choice is one of five, offered at the top of Settings → Navigation (ADR 0134) in this
order, each stored as one value:

| Choice | Stored | Expanded sidebar | Collapsed sidebar |
| --- | --- | --- | --- |
| *Name* (the default) | `name` | The name. | Nothing, as before. |
| *Logo* | `logo` | The Logo, without the name, as wide as the sidebar allows. | The Icon. |
| *Icon* | `compact-logo` | The Icon, without the name. | The Icon. |
| *Name and icon* | `both` | The Icon beside the name. | The Icon. |
| *Hidden* | `hidden` | Nothing: no branding row and no space kept for it. | Nothing. |

- **`logo` keeps its stored value** and is still offered as *Logo*. An installation that chose it
  had one logo, which is its full logo, so it shows exactly what it showed. *Name*, *Hidden*, and
  `both` (*Name and logo* while there was one logo, now *Name and icon*) keep their values and
  their meaning too.
- **`compact-logo` is new.** Migration 0028 replaces the choice's check constraint with one that
  allows the five values; it changes no stored row. Core refuses any other value
  (`INSTALLATION_SIDEBAR_INVALID`), as before.
- **No second control picks the logo.** The choice itself says which logo the sidebar shows.
- **The full logo uses the sidebar's width.** It is not held in a square, icon-sized box: it keeps
  its own proportions and is as wide as the row allows, up to a height that keeps the row calm.
- **Every logo keeps its own aspect ratio**: never cropped, stretched, or enlarged past its own size.
- **Hidden removes the branding row itself**, as ADR 0134 §4 already has it for the four choices. The
  sidebar's collapse button, which shared that row, moves to a row of its own just above the
  account area, in the expanded and the collapsed sidebar, so Hidden leaves no empty band at the
  top in either. Every other choice keeps the button where it
  was. The phone drawer has its own close button and is unchanged.

### 3. When a logo is missing

A church never has to upload both. Each choice that asks for a logo uses the other one when only
that one is set, and the name when neither is, so the sidebar is never left blank unless *Hidden* is
chosen:

| Choice | Uses, in order |
| --- | --- |
| *Logo* | The Logo; else the Icon; else the name. |
| *Icon* | The Icon; else the Logo; else the name. |
| *Name and icon* | The Icon beside the name; else the Logo (above the name when it is a wordmark, as before); else the name. With no name, the logo alone. |
| Collapsed, any choice that shows a logo | The Icon; else the Logo, scaled to fit; else nothing. |
| Sign-in, password recovery, verification | The Logo, the church's whole identity above the heading; else the Icon; for every sidebar choice, as before. |
| A display's pairing screen, the browser tab | Unchanged: the name only. |

No fallback is ever the product's own name or mark (ADR 0046). The picture of the sidebar on
Settings → Navigation draws the choice picked by the same rules, from the settings the page shows,
so it shows what the sidebar will, and a short note beneath the choices says when a logo stands in
for another or the name for a missing logo ("No icon yet", "No logo yet").

### 4. Settings → Branding and Settings → Navigation

Settings → Branding holds the name and both logos, and Settings → Navigation the five choices
(ADR 0134):

- **The church's name heads Branding,** in a panel of its own with no title, with its own status.
- **A panel titled Logos follows,** with the two logos' tiles side by side: the Logo's twice as wide
  as it is tall, the Icon's a square as tall, each named beneath it ("Logo", "Icon") with how its
  latest change went. Where both don't fit, the Icon goes under the Logo. Each tile shows its logo
  whole, centred, in its own proportions.
- **Each tile has round upload and remove buttons in its corner,** floating over the logo and never
  moving it: with a mouse, while the pointer is on the tile or focus is in it; on a touch screen,
  always. They are named ("Upload icon", "Remove icon"), never spelled out. An empty tile is the
  upload icon alone, and a file can be dropped straight on a tile.
- **The upload dialog** ("Upload logo", "Upload icon") is the only place that says which files a logo
  takes ("PNG or SVG, up to 256 KB"). A file the server refuses is named in the dialog; a dropped
  file that can't be used is named beneath the logos.
- **Removing either asks first** and says what shows in its place: the other logo, or nothing.
- **The five choices** are pills beside the live picture of the sidebar on Settings → Navigation, two
  to a row, with *Hidden* across the last.

### 5. Compatibility

- **Existing installations** keep their one logo as the full logo and their sidebar choice, and need
  do nothing. With no compact logo, every place shows what it did.
- **Rolling back** across migration 0028: the earlier release's code reads and writes only the
  columns it knows, so it shows the full logo and ignores the compact one, and it reads a sidebar
  choice it doesn't know (`compact-logo`) as *Name only*, as it already did for any unknown value.
  Its `migrations:apply` refuses a migration it doesn't know, as after any rollback across a
  migration. This follows from the earlier code's explicit column lists, its existing fallback, and
  table-level privileges; no earlier-release test was added for it.
- **A Dashboard tab open across the upgrade** parses the presentation strictly, so it reads the new
  `compactLogo` key, or the new choice, as an answer it doesn't know and shows neutral wording until
  it is reloaded, as it does when the presentation can't be read. The shell and the API ship
  together, so a reload fixes it.
- **The audit enumeration** gains `compact-logo` within `actionVersion` 1. No existing value changes
  meaning, and every earlier record still validates. The sidebar's record already names the field
  `sidebar`, never the value.

### 6. Not included

Separate light and dark logos, a favicon or app icon, a web app manifest, a logo on a display's
pairing screen, email, website, and mobile-app branding, and theme colours stay where ADR 0102 §9 and
ADR 0046 put them: later, each with its own decision.

## Consequences

- A church shows the identity it chooses: its wordmark across the sidebar, its emblem alone, or its
  emblem beside its name, and its emblem in the collapsed sidebar either way.
- The branding row holds up to two files of at most 256 KiB each.
- The Logos panel is as tall with two logos as with one where there is room: the Icon sits beside
  the Logo, not beneath it.
- *Hidden* takes no room at the top of the sidebar; its collapse button sits above the account area.

## Alternatives considered

- **Keep four choices and pick the logo by the space** (the first request: *Logo only* prefers the
  full logo, *Name and logo* the compact one). Built first and replaced by the second request: a
  church that leads with its emblem had no way to show it alone in the expanded sidebar.
- **A separate control picking which logo *Logo only* uses.** Rejected by the request: five explicit
  choices say the same in one control.
- **Store *Full logo only* as a new value and migrate `logo` to it.** Rejected: an UPDATE of every
  row for a label alone, and an earlier release would read the new value as *Name only* after a
  rollback. Keeping `logo` keeps both.
- **Derive the compact logo from the full one** (crop or trace it). Rejected: a church's emblem is a
  design decision, not a crop, and an automatic one can't tell a mark from a word.
- **A list of logos, each tagged with a use.** Rejected: two named fields say what each is for,
  validate simply, and keep one revision each, as every other branding field has.
- **A second delivery route for the compact logo.** Rejected: the address is the content digest
  either way, with the same headers and checks; one route is one thing to secure.
- **Rename the stored logo to `fullLogo`.** Rejected: it would change a public contract and a
  migration's columns for a name alone; `logo` stays the full logo.
- **Name them Full logo and Compact logo** (the second request), or Wide and Square, Logo and
  Emblem, or Wordmark and Symbol. The maintainer chose Logo and Icon: an installation's one logo
  keeps the name it has, and Icon says what the second is for.
- **Keep Hidden's top row for the collapse button.** What #322 first did. Rejected by the request,
  and by the maintainer's hands-on test of #322 (ADR 0134 §4): it left a band at the top of a
  sidebar meant to show no branding region at all.
