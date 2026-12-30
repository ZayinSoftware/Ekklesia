# 0127: Installed modules and their updates are one page in Discover

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decisions of 2026-12-20:
  - **16:39 UTC:** Discover's Installed and Updates become one page, so a module is updated where
    it is listed.
  - **16:41 UTC:** it is built after 0.2.11; only the design and the product documents change now.
  - **16:43 UTC:** the platform's own update is shown in Settings → System, beside its version, not
    at the top of Installed.
- Amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md) (2026-12-28): §3 left open
  how a platform update is applied. 0152 decides it.
- Date: 2026-12-20
- Supersedes, in part: [0061](0061-settings-hierarchy-and-module-settings-routes.md)
  (`/settings/discover/updates` as a page), [0064](0064-stage-1-shell-review-corrections.md)
  (Installed and Updates as Discover's two children)
- Tracking: [#298](https://github.com/ZayinSoftware/Ekklesia/issues/298)

## Context

ADR 0061 gave module lifecycle three pages: Browse, Installed and Updates. ADR 0064 made Browse
Discover's own page, at `/settings/discover`, and left Installed and Updates as its two children in
the navigation. DESIGN §12.5 made Updates the one place for module, platform and managed-device
software updates.

None of these pages is built. Each shows "Not available yet", and the installer that fills them is the
Stage 1 completion milestone (ROADMAP §5), in Track A after Stage 2.5b.

Reviewing the Dashboard, the maintainer found that the split adds a step for nothing: a person sees
what is installed on one page and has to go to another to update it.

## Decision

### 1. Installed shows each module with its update

`/settings/discover/installed` lists the installed modules. A module with an update ready says so on
its card and has its own **Update** action there. Modules with an update ready are listed first, and
an update that asks for new access says so on the card.

**Update** opens the review DESIGN §12.5 and ROADMAP §5.6 already require (installed and available
version, compatibility, new access, new direct external connections, the migration summary, important
warnings, and any follow-up) and applies the update only once it is approved.

Automatic module updates, when they come (ROADMAP §5.6 defers them until update and rollback are
proven), are switched on and off on Installed. An update that asks for new access still waits for
approval.

### 2. There is no Updates page

Discover has one child in the navigation:

```text
/settings/discover             Discover: find and install modules
/settings/discover/installed   Installed: installed modules and their updates
```

`/settings/discover/updates` stays readable as an alias and is never linked. The shell respells it in
place to `/settings/discover/installed` (`replace`, keeping any `?return=`), exactly as ADR 0064 does
for `/settings/discover/browse`.

How the Dashboard shows that updates are ready from elsewhere, such as a count beside Installed or a
line on the Settings overview, is left to the milestone's design.

### 3. Other updates are shown with what they update

- **The platform's own update** is in Settings → System, beside the installed version: the available
  version and the same kind of review before it is applied. This decides where it is shown, not how a
  platform update is applied.
- **Managed-device software** (DESIGN §12.5, ROADMAP §5.6): each device's channel, version, last
  result and update settings are on that device's own page in Settings (Displays today, Devices when
  Stage 2.6 brings it). Room or group defaults sit with the room or group. The device-updates design
  is otherwise unchanged and still needs its own accepted ADR.

### 4. What does not change

- Discover's own page and its `/settings/discover/browse` alias (ADR 0064).
- `/settings/<module-id>` configures a module and is never lifecycle (ADR 0061).
- The installer's scope and its place in the plan: the Stage 1 completion milestone, in Track A after
  Stage 2.5b, and every 0.3.0 gate.
- Safe activation and rollback (ROADMAP §5.7).

### 5. When it is built

Nothing in the shell changes now. Its placeholder navigation keeps both children until the Stage 1
completion milestone builds Discover's pages, after 0.2.11. That work makes the navigation, route,
alias and wording changes above, with tests for each.

## Consequences

- A module is seen and updated in one place, and Discover loses a page and a navigation item.
- Updates are no longer gathered on one page: modules are updated on Installed, the platform in
  System, and a device on its own page. Each is updated where it is managed. DESIGN §12.5's rule that
  platform and module updates share one Updates experience is replaced.
- The product documents change in the same pull request: DESIGN §9.4, §12.1, §12.2 and §12.5 and
  decisions 98 and 99; ROADMAP §5.3, §5.5 and §5.6 and the Stage 1 exit criteria and milestone; and
  PRINCIPLES' paragraph on lifecycle routes. The same edits name `/settings/discover` as Discover's own
  page, as ADR 0064 asked ([#37](https://github.com/ZayinSoftware/Ekklesia/issues/37)).
