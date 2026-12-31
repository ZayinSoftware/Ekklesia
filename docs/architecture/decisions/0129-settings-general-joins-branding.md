# 0129: Settings → General joins Branding

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decisions of 2026-12-20:
  - **16:39 UTC:** "general setting being only used to change the name of the church is also dumb."
  - **16:41 UTC:** this goes into 0.2.11 ("small fixes in, big ones after").
  - **16:51 UTC:** the plan in #299 is built: General joins Branding, after Branding saves as it is
    picked (#296).
- §2 amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: with keyholders named, a new name becomes a request to
  them instead of saving when one leaves the field.
- Date: 2026-12-20
- §1 amended by [0145](0145-windowlight-materials-backgrounds-and-accessibility.md): once it is built, Settings → Branding also holds the background and the amount
  of glass.
- **Amends [0046](0046-installation-owned-branding.md)** ("How installations configure it":
  Settings → General held the name), **[0061](0061-settings-hierarchy-and-module-settings-routes.md)**
  (General as a section of its own, at `/settings/general`), and
  **[0102](0102-stage-2-5a-installation-and-operational-setup.md) §9** (slice S4c's Settings →
  General).
- **Related:** [0077](0077-administrative-authority-without-a-permanent-owner.md) (each owner-only
  section's later permission), [0097](0097-settings-accounts-and-access.md) §1 (the Settings
  response and reserved names), DESIGN.md §2.8 (save as you go) and §2.9 (concise by default);
  Core issues #299 and #296.

## Context

Settings → General held one thing: the church's name, in a field with a Save button. Settings →
Branding held the logo and what the top of the sidebar shows. Both are the platform owner's, read and
change the same settings (`/api/v1/installation/settings`), and show what people see of the church.

The maintainer's review of 2026-12-20 found a page for one field not worth having. Branding now saves
each choice as it is picked, with Saved and Undo beside it (#296, PR #303).

## Decision

### 1. One page: Branding

- **Branding holds the church's name, its logo, and what the sidebar shows,** in that order (and,
  later, the church's colour, #297). Its line in Settings says so in one short sentence: "Your
  church's name, logo and sidebar." The Settings landing page's Branding card shows the name, or that
  there is none yet, and whether there is a logo.
- **General is no longer a section.** The Settings response (`GET /api/v1/dashboard/settings`) no
  longer lists `general`, the navigation and the landing page don't show it, and the shell refuses a
  response that lists it, as it refuses any name it doesn't know.
- **`/settings/general` still works.** The shell reads it as Branding and respells it in place to
  `/settings/branding`, adding no history entry, as it does `/settings/discover/browse` (ADR 0064).
  Nothing links to it. Only that one address: anything beneath it is not found.
- **`general` stays a reserved name** in Core (`RESERVED_SETTINGS_NAMES`), so no module can take an
  address people already have. `apps/api` tests hold Core's reserved names to the shell's sections
  and its earlier sections' addresses together.
- **Nothing else changes.** The name keeps its own route (`PUT /api/v1/installation/settings/name`),
  its own revision, its audit record, its rules (ADR 0102 §9), and the platform owner's gate. Where
  the name shows is unchanged.

### 2. How the name saves

The name saves like the rest of Branding (DESIGN.md §2.8, §7.6), with no Save button, but only once
it is complete: **when the owner leaves the field or presses Enter**, never while they type. A name is
a change for everyone at once, and autosave never applies part of one (DESIGN.md §2.8).

- **Saving, then Saved with Undo,** show beside the field. Undo puts back the name from before, for
  everyone. An empty field is no name.
- **Escape** puts back what is stored, and nothing is sent.
- **A name that is too long** says so while it is typed, and is never sent.
- **A name the server refuses** (a character that can't be shown) stays in the field with the reason,
  and no Retry: the server would refuse it again, so the owner changes it. Any other failure follows
  Branding's existing rules: a refusal that changed nothing keeps the name with Retry; an unknown
  outcome or someone else's change first reads the settings again before anything else can change.
- **The name, the logo and the sidebar choice each keep their own revision,** so a name and a
  sidebar choice can be on their way at once: an answer about one never puts back an older value of
  the other.

### 3. Permissions, later

ADR 0077 plans a permission for each owner-only section, `core.settings.general.manage` among them.
With no General section, the name goes with Branding's permission when that work comes; there is no
separate permission for it.

## Consequences

- One fewer page in Settings, and the owner finds everything people see of the church in one place.
- A bookmark or link to `/settings/general` keeps working.
- The 0.2.8 upgrade test no longer expects `general` in the owner's Settings response; everything
  else 0.2.8 showed is unchanged.
- Typed text not yet complete is not kept when the page closes without the field being left (for
  example, closing the tab mid-word). How unsent input is protected when a page closes is still open
  design work (DESIGN.md §27).

## Alternatives considered

- **Keep General, with more on it.** Rejected: nothing else is ready to go there, and the maintainer
  asked for fewer, shorter pages.
- **Save the name on every keystroke.** Rejected: half a name would show on every screen and in every
  email while it was typed (DESIGN.md §2.8).
- **Keep a Save button for the name alone.** Rejected: Branding has none now, and one would be the
  only one on the page.
- **Keep `general` in the Settings response, with no page.** Rejected: the response would list a
  section that no longer exists, and the later per-section permissions would have to carry it.
