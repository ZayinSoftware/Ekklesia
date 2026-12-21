# 0133: A compact logo beside the primary logo

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's request of 2026-12-21 (19:24 UTC), which reads in part:
  - "Extend the existing Branding configuration to support two distinct logo assets: Primary logo:
    The church's full logo, wordmark, or horizontal branding. Compact logo: An optional square or
    icon-oriented representation of the church's identity."
  - "In Logo only mode, prefer the primary logo when expanded. In Name and logo mode, prefer the
    compact logo alongside the church name. In collapsed mode, prefer the compact logo."
  - "Existing installations with one configured logo must continue working without requiring
    administrators to upload another asset."
  - "This is an explicit expansion of the current single-logo branding scope. … Do not implement
    unrelated future branding integrations as part of this change."
- Date: 2026-12-21
- **Amends [0046](0046-installation-owned-branding.md)** (*Deferred*: "compact logos", "One logo
  comes with ADR 0102"), **[0102](0102-stage-2-5a-installation-and-operational-setup.md) §9** (one
  logo for 2.5a; "Later: a compact or icon logo"), and **[0080](0080-security-audit.md) §3**
  (`settings.identity.update`'s `field` gains `compact-logo`, within `actionVersion` 1, as
  [0086](0086-device-and-module-audit-coverage.md) §4 added values to an enumeration).
- **Related:** [0129](0129-settings-general-joins-branding.md) (Branding holds the name, the logo and
  the sidebar choice); DESIGN.md §2.1 (an optional compact or icon logo), §3.4 (branding assets) and
  §4.2 (the sidebar, expanded and collapsed).

## Context

ADR 0102 §9 gave the church one logo, and listed a compact or icon logo for later. One file has to
serve every place a logo shows, and those places want different shapes:

- a church's full logo is usually a wordmark or a horizontal lockup, several times as wide as it is
  tall. It reads well alone at the top of the sidebar and above the sign-in heading;
- beside the name, in a row as tall as a control, a wordmark shrinks to a sliver (the sidebar stacks
  one above the name for that reason, `WIDE_LOGO_RATIO`), and it repeats the name it sits beside;
- the collapsed sidebar is a small square: a wordmark there is unreadable.

A church usually has both shapes already: the full logo, and a mark or icon cut from it.

## Decision

### 1. Two logos, each its own field

- **The primary logo** is the church's full logo, wordmark or horizontal branding. It is the logo
  every installation already has: the stored `logo` field, its columns, its routes and its revision
  are unchanged. **Nothing is migrated:** an installation with one logo has it as its primary logo.
- **The compact logo** is optional: a square or icon-like mark. Core stores it beside the primary
  logo, in the same branding row (migration `0028_installation_compact_logo`: `compact_logo_media_type`,
  `compact_logo_bytes`, `compact_logo_digest`, and `compact_logo_revision`, with the primary logo's
  checks on type, size, and digest).
- **The same rules for both** (ADR 0102 §9): PNG or SVG, at most 256 KiB, a PNG at most 2048 × 2048,
  an SVG within the allowlist, checked at upload and again before it is shown or delivered, and only
  ever shown as an image.
- **Each has its own upload, replacement, removal, and revision.** A change to one never refuses or
  overwrites the other, nor the name or the sidebar choice. Each change writes one
  `settings.identity.update` record naming its field: `logo` or `compact-logo`, never the file.
- **The routes** follow the primary logo's: `PUT /api/v1/installation/settings/compact-logo?revision=N`
  with the file as the body, and `DELETE` with `{revision}`, the platform owner's alone through the
  one owner gate. The public presentation and the owner's settings gain `compactLogo` (`{url,
  mediaType}` or `null`), and the settings `compactLogoRevision`.
- **One delivery route.** `GET /api/v1/installation/logo/<digest>` serves whichever current logo has
  that digest, with the same headers. A removed or replaced logo's address stops working, unless the
  other logo is the same file.

### 2. Where each shows, and what stands in

Each place prefers the logo that fits its shape, and uses the other when only that one is set. So a
church that sets one logo, either one, sees it everywhere a logo shows, and an installation from
before this decision shows exactly what it showed.

| Place | Shows |
| --- | --- |
| Sidebar, *Name only* | The name. No logo, as before. |
| Sidebar, *Logo only* | The primary logo; else the compact logo; else the name, until there is a logo. |
| Sidebar, *Name and logo* | The compact logo beside the name; else the primary logo (above the name when it is a wordmark, as now); else the name alone. With no name, the logo alone, compact first. |
| Sidebar, *Hidden* | Nothing, and no space kept for it. |
| Collapsed sidebar, *Logo only* or *Name and logo* | The compact logo; else the primary logo, scaled to fit; else nothing. |
| Collapsed sidebar, *Name only* or *Hidden* | Nothing, as before. |
| Phone drawer | As the expanded sidebar. |
| Sign-in, password recovery, verification | The primary logo, the church's full identity above the heading; else the compact logo. For every sidebar choice, as before. |
| A display's pairing screen, the browser tab | Unchanged: the name only. |

Every logo keeps its own aspect ratio: never cropped or stretched.

### 3. Settings → Branding

Both upload controls are in the **Church identity** section; no card is added.

- **The compact logo** takes the square box beside the church's name, where the one logo was. Its
  line beneath the name names it ("Compact logo · PNG or SVG"), with Remove; the name and the
  compact logo share one status line, as the name and the logo did.
- **The primary logo** has a wide box beneath them, as wide as the identity, so a wordmark shows whole
  at a size that can be read, with its own line ("Full logo or wordmark · PNG or SVG, up to 256 KB"),
  Remove, and its own status line beneath it.
- Each box takes a file dropped on it or chosen through it, and names a refused file on itself.
  Removing either asks first, and says what shows in its place: the other logo, or nothing.
- **The sidebar's pictures** draw each choice with the logo it would use, from the settings the page
  shows, so a change to either logo shows in them at once.

### 4. Compatibility

- **Existing installations** keep their one logo as the primary logo and need do nothing. With no
  compact logo, every place shows what it did (§2).
- **Rolling back** across migration 0028: the earlier release's code reads and writes only the
  columns it knows, so it shows the primary logo and ignores the compact one; its `migrations:apply`
  refuses a migration it doesn't know, as after any rollback across a migration. This follows from
  the earlier code's explicit column lists and table-level privileges; no earlier-release test was
  added for it.
- **A Dashboard tab open across the upgrade** parses the presentation strictly, so it reads the new
  `compactLogo` key as an answer it doesn't know and shows neutral wording until it is reloaded, as
  it does when the presentation can't be read. The shell and the API ship together, so a reload
  fixes it.
- **The audit enumeration** gains `compact-logo` within `actionVersion` 1. No existing value changes
  meaning, and every earlier record still validates.

### 5. Not included

Separate light and dark logos, a favicon or app icon, a web app manifest, a logo on a display's
pairing screen, email, website, and mobile-app branding, and theme colours stay where ADR 0102 §9 and
ADR 0046 put them: later, each with its own decision.

## Consequences

- A church can show its full wordmark where there is room, and its mark where there isn't, without
  either looking wrong.
- The branding row holds up to two files of at most 256 KiB each.
- Settings → Branding's identity section is taller by one box and its line.

## Alternatives considered

- **Derive the compact logo from the primary one** (crop or trace it). Rejected: a church's mark is a
  design decision, not a crop, and an automatic one can't tell a mark from a word.
- **One logo, shown smaller in small places.** What exists. Rejected by the maintainer's request: a
  wordmark is unreadable in the collapsed sidebar and a sliver beside the name.
- **A list of logos, each tagged with a use.** Rejected: two named fields say what each is for,
  validate simply, and keep one revision each, as every other branding field has.
- **A second delivery route for the compact logo.** Rejected: the address is the content digest
  either way, with the same headers and checks; one route is one thing to secure.
- **Rename the stored logo to `primaryLogo`.** Rejected: it would change a public contract and a
  migration's columns for a name alone; `logo` stays the primary logo.
