# 0133: A full logo, a compact logo, and five sidebar choices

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
- Date: 2026-12-21
- **Amends [0046](0046-installation-owned-branding.md)** (*Deferred*: "compact logos", "One logo
  comes with ADR 0102"), **[0102](0102-stage-2-5a-installation-and-operational-setup.md) §9** (one
  logo for 2.5a, "Later: a compact or icon logo"; and its update of 2026-12-04, four sidebar
  choices), and **[0080](0080-security-audit.md) §3** (`settings.identity.update`'s `field` gains
  `compact-logo`, within `actionVersion` 1, as [0086](0086-device-and-module-audit-coverage.md) §4
  added values to an enumeration).
- **Related:** [0129](0129-settings-general-joins-branding.md) (Branding holds the name, the logos and
  the sidebar choice); DESIGN.md §2.1 (an optional compact or icon logo), §3.4 (branding assets) and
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

- **The full logo** is the church's full logo or wordmark. It is the logo every installation already
  has: the stored `logo` field, its columns, its routes and its revision are unchanged. **Nothing is
  migrated:** an installation with one logo has it as its full logo.
- **The compact logo** is a smaller emblem or icon for constrained spaces. Core stores it beside the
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
  audit record; only the words people read say "Full logo".

### 2. Five sidebar choices

The sidebar's choice is one of five, offered in this order, each stored as one value:

| Choice | Stored | Expanded sidebar | Collapsed sidebar |
| --- | --- | --- | --- |
| *Name only* (the default) | `name` | The name. | Nothing, as before. |
| *Compact logo only* | `compact-logo` | The compact logo, without the name. | The compact logo. |
| *Full logo only* | `logo` | The full logo, without the name, as wide as the sidebar allows. | The compact logo. |
| *Name and logo* | `both` | The compact logo beside the name. | The compact logo. |
| *Hidden* | `hidden` | Nothing: no branding row and no space kept for it. | Nothing. |

- **`logo` keeps its stored value** and is now offered as *Full logo only*. An installation that
  chose *Logo only* had one logo, which is its full logo, so it shows exactly what it showed.
  *Name only*, *Name and logo* and *Hidden* keep their values and their meaning too.
- **`compact-logo` is new.** Migration 0028 replaces the choice's check constraint with one that
  allows the five values; it changes no stored row. Core refuses any other value
  (`INSTALLATION_SIDEBAR_INVALID`), as before.
- **No second control picks the logo.** The choice itself says which logo the sidebar shows.
- **The full logo uses the sidebar's width.** It is not held in a square, icon-sized box: it keeps
  its own proportions and is as wide as the row allows, up to a height that keeps the row calm.
- **Every logo keeps its own aspect ratio**: never cropped, stretched, or enlarged past its own size.
- **Hidden removes the branding row itself.** The sidebar's collapse button, which shared that row,
  moves to a row of its own just above the account area, in the expanded and the collapsed sidebar,
  so Hidden leaves no empty band at the top in either. Every other choice keeps the button where it
  was. The phone drawer has its own close button and is unchanged.

### 3. When a logo is missing

A church never has to upload both. Each choice that asks for a logo uses the other one when only
that one is set, and the name when neither is, so the sidebar is never left blank unless *Hidden* is
chosen:

| Choice | Uses, in order |
| --- | --- |
| *Compact logo only* | The compact logo; else the full logo; else the name. |
| *Full logo only* | The full logo; else the compact logo; else the name. |
| *Name and logo* | The compact logo beside the name; else the full logo (above the name when it is a wordmark, as before); else the name. With no name, the logo alone. |
| Collapsed, any choice that shows a logo | The compact logo; else the full logo, scaled to fit; else nothing. |
| Sign-in, password recovery, verification | The full logo, the church's whole identity above the heading; else the compact logo; for every sidebar choice, as before. |
| A display's pairing screen, the browser tab | Unchanged: the name only. |

No fallback is ever the product's own name or mark (ADR 0046). Each picture on Settings → Branding
draws its choice by the same rules, from the settings the page shows, so it shows what the sidebar
will, and says in a short note when a logo stands in for another or the name for a missing logo
("No compact logo yet", "No logo yet").

### 4. Settings → Branding

The **Church identity** section holds the name and both logos, and no card is added:

- **The church's name comes first**, with its own status line.
- **The two logos sit side by side beneath it** on a wide enough screen: the full logo's box takes
  about two thirds of the row and the compact logo's one third, and both boxes are the same height.
  On a narrow screen they keep that order and adapt. Each box shows its logo whole, in its own
  proportions.
- **Each logo has its own Replace and Remove buttons** (Upload while it is empty), always shown,
  never waiting for a pointer to hover. Each box also takes a file dropped on it or chosen through it.
- **One line says which files they take**, for both ("PNG or SVG, up to 256 KB each"), and one
  status line beneath them says which logo was saved, removed, or is on its way. A refused file is
  named on its own logo.
- **Removing either asks first** and says what shows in its place: the other logo, or nothing.
- **The sidebar's five choices** are picture cards, as before, in a grid that shows all five in one
  row only when each card still has room to be read, and otherwise wraps.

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
- Settings → Branding's identity section is about as tall as it was: the second logo sits beside the
  first, not beneath it.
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
- **Keep Hidden's top row for the collapse button.** What #322 did. Rejected by the request: it
  left a band at the top of a sidebar meant to show no branding region at all.
