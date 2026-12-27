# Ekklesia Product & Interface Design Contract

**Status:** Active design contract

**Applies to:** Platform shell, Settings, first-party modules, Dashboard UI, member app, website/builder, display experiences, Classroom administration, and future first-party surfaces

**Relationship to roadmap:** [`ROADMAP.md`](ROADMAP.md) defines **what and when**. This file defines **how the product should behave and feel**.

---

# 1. Purpose

This document is the product-wide design contract for Ekklesia.

It exists so every screen, module, surface, and future contributor does not redesign the product from scratch. It records the intended user experience, shared interaction patterns, platform/module ownership boundaries, and the decisions that should remain consistent across the product.

The goal is not merely to make Ekklesia functional. The product should feel modern, coherent, predictable, and pleasant to use.

A useful design test is:

> **This is modern and feels good to use.**
>
> A normal user should not be thinking:
> - Where is this setting?
> - Why can’t I do this?
> - Why does it look like that?

This is a **normative contract**. First-party work should follow it unless an explicit later design decision supersedes it.

---

# 2. Core design principles

## 2.1 The church's identity is the product identity

Normal users should experience the church's product, not the underlying platform brand.

There must be no hard-coded **Ekklesia** branding in normal user-facing UI.

Visible identity comes from instance configuration:

- Church/product name.
- Logo: the church's full logo or wordmark.
- Icon: an optional smaller emblem for constrained spaces (ADR 0133). Neither logo ranks above the other, and a church may set either, both, or neither.
- Theme colors.
- Website identity.
- Email presentation.
- Login/onboarding presentation.
- Mobile-app presentation.
- Favicons/app icons where configurable.

Internal repositories, packages, diagnostics, logs, source code, and advanced system information may use Ekklesia terminology.

Church branding in the Dashboard shell is optional. A church may show its logo/name or hide either/both.

Until a church sets its own, the product's name and icon stand in for them in the Dashboard: in the sidebar, on the sign-in pages, in the browser tab, and in Settings → Branding. The church's own always comes first and replaces each part as it is set. They never show on a display, in an email, or in a module (ADR 0144).

### Preferred user-facing language

Prefer neutral labels such as:

- Settings
- Your account
- Notifications
- Displays
- Modules
- Platform services
- Security
- Storage
- Email

Avoid unnecessary platform branding such as:

- Ekklesia Settings
- Ekklesia account
- Powered by Ekklesia

---

## 2.2 Minimal by default

The visual language should be **simple, minimal, calm, and deliberate**.

Prefer:

- Clear hierarchy.
- Strong typography.
- Generous but purposeful spacing.
- Few competing primary actions.
- Contextual controls.
- Progressive disclosure.
- Card/list interfaces over dense control panels.
- Subtle motion.
- Consistent patterns across modules.

Avoid:

- Dense screens full of unrelated information.
- Large clusters of equally prominent buttons.
- Excessive borders, decoration, gradients, or visual noise.
- Technical details in ordinary workflows.
- Filling space merely because it exists.
- Module-specific visual languages that make the product feel fragmented.

Relevant information may be dense when it belongs together. Density should reflect task context, not an arbitrary “everything must be spacious” rule.

Visual inspiration may borrow from the clarity and restraint of modern Apple applications and the card-based friendliness of the YouVersion Bible app, without copying either product.

### Concise by default, detail on demand

Minimal applies to words as much as to visuals. The general principle is §2.9, *Concise by default, detail on demand*.

---

## 2.3 Simple does not mean limited

The system may support advanced workflows while keeping the normal path obvious.

Complexity should be progressively disclosed.

A normal user should not need to understand:

- Repository structure.
- Database terminology.
- API vocabulary.
- Container topology.
- Internal permission identifiers.
- Module manifests.
- Networking jargon.

Advanced/technical views may expose those details when useful.

---

## 2.4 Church-configured, not Ekklesia-prescribed

Ekklesia should provide strong defaults while allowing churches to organize the product around how they actually operate.

Church-level configuration may include:

- Navigation groups/folders.
- Navigation ordering.
- Group icons.
- Overview/dashboard widgets.
- Roles and permission templates.
- Rooms/locations.
- App navigation and enabled features.
- Notification behavior.
- Module auto-update preferences.
- Website structure and content.

Do not assume all churches organize ministries, staff, rooms, or workflows the same way.

For now, Dashboard layout/navigation configuration is global for the church rather than personalized per user. This deliberately reduces complexity.

---

## 2.5 Shared things should look and behave shared

If multiple modules need the same real-world resource, it should not be recreated separately inside each module.

Examples:

- One person has one canonical person identity.
- One household has one canonical household identity.
- One display has one global display identity.
- One room/location is reusable across modules.
- One account has one account identity.
- Shared providers such as email/storage are configured once.

Modules own relationships to shared resources, not duplicate versions of the resources themselves.

---

## 2.6 Modules own domains, not the platform

Modules own domain-specific data, workflows, and UI.

The platform owns shared administration and shared physical/system resources.

### Platform-owned

- Accounts/identity.
- Authorization framework.
- Shared navigation shell.
- Settings shell.
- Displays/devices.
- Rooms/locations.
- Branding/theme configuration.
- Mail delivery.
- Push delivery.
- Text message delivery.
- Storage-provider configuration.
- Module installation/update/lifecycle.
- Global security/system configuration.
- Diagnostics and instance information.

### Module-owned

- Signage timelines/content.
- Scheduling assignments.
- Sermons/media records.
- Calendar events/registrations.
- Chat conversations.
- Check-In sessions/workflows.
- Classroom-specific workflows.

Modules should not rebuild platform Settings inside themselves.

---

## 2.7 URLs represent real application state

The browser URL must represent the current place in the product.

Requirements:

- Refreshing a module subpage returns to that subpage.
- Tabs/subsections that represent meaningful pages receive routes.
- Deep links are supported.
- Browser Back/Forward behaves predictably.
- A module must not reset to its home page simply because the browser refreshed.
- Platform deep links preserve a useful return destination.

If Signage sends the user to **Settings → Displays → Add display**, returning should take the user back to the Signage workflow that sent them there.

Back navigation should reflect actual history/context rather than forcing a link to an unrelated app/home page.

---

## 2.8 Save as you go, publish deliberately

*Updated 2026-12-09 by the maintainer's decision on saving. PRINCIPLES §13 gives the reasons.*

Work saves itself while people make it, as in a shared online document. Nobody has to remember to save, and nobody loses work by leaving. Publishing stays a deliberate act.

Saving:

1. Edits save automatically as the person works, and the UI shows that they are saved (§7.6).
2. Leaving a task never discards work and never asks about unsaved changes. A person can stop midway, do something else first, and come back to find the work as they left it (§7.7).
3. A new item becomes a draft as soon as the person enters anything. A half-made event is a draft event, not lost work and not an error. A new item that is opened and left untouched leaves nothing behind.
4. Drafts are saved with the church's data rather than in one browser, so work started on a phone can be continued on a computer.

Publishing:

5. Nothing is published automatically. Content becomes public, or reaches the people it is for, only when a person publishes it or deliberately schedules its publication.
6. Editing something already published creates a draft of the change. The published version stays exactly as it is until the person publishes again.
7. A scheduled publication publishes the version the person scheduled. Edits made after scheduling stay a draft, and the editor shows that they are not in the scheduled version until the person publishes or schedules them.
8. Publishing, scheduling, submitting for approval, and sending (for example, a schedule sent to volunteers) are actions the person takes. Autosave never performs them, and an action labelled **Save** never publishes.

Drafts:

- A draft is never public. Until it is published it is visible only to people who may edit that content, it follows that content's permissions, and personal information in it is protected as it would be in the published item (PRINCIPLES §17).
- A draft never keeps a password, sign-in code, or other secret. The person enters it again when they return.
- Drafts do not clutter published views. Where an item normally lives, its draft is marked as a draft.
- Discarding a draft is the person's choice and follows §8 in proportion to the work it removes, with Undo where practical. Discarding the draft of a published item returns to the published version; it never unpublishes the item.

This model applies where appropriate to:

- Events.
- Website pages.
- Announcements.
- Media metadata.
- Schedules before they are published or sent.
- Other publishable content.

Work with no separate published state, such as a person's record, a folder's organization, or a renamed image, saves each change as it is made, with its result shown near the change (§7.6).

A change whose effect is immediate and church-wide, live, or security-relevant, such as church settings, access and roles, a display assignment, a live control, or a Signage operation, follows its domain contract and does not gain a Publish step (PRINCIPLES §13). Autosave never applies part of such a change. A change that only works complete, such as a mail server's connection details, takes effect when the person applies it, with its effect clear before they do. Leaving midway still asks nothing and keeps the person's unfinished input for them to continue, apart from any secret.

Saving as you go is for people working in Ekklesia. A form that someone sends to the church, such as a guest's event registration, is stored only when they submit it.

---

## 2.9 Concise by default, detail on demand

*A general Ekklesia design principle, adopted by the maintainer on 2026-11-26 (first applied in the review of Settings → Accounts, Stage 2 task 19c).*

Ekklesia should be intuitive, not instructional. This principle applies to every Dashboard page and every module's interface, in all future Ekklesia design.

- **Interfaces prioritize the task.** A default view shows the information and actions needed for the current task, explained in one or two short sentences where explanation is needed at all.
- **No redundant explanations.** Headings, status badges, chips, labels, and controls are not followed by text that repeats what they already say.
- **Detail on demand.** Detailed consequences, operator instructions, commands, and technical information use progressive disclosure, such as instructions, **Details**, or **Advanced**.
- **Warnings stay visible.** An important warning that applies now remains immediately visible, never behind a disclosure.
- **Security stays understandable.** A security requirement is stated briefly where it applies (for example, "This password is commonly used. Choose another."), without turning the interface into documentation. The reasons and the full rules are available on demand.

In practice:

- Detail on demand stays complete and accurate. Progressive disclosure changes prominence, never meaning, safeguards, or security boundaries.
- The same link or action appears on a page once.
- A page's sub-header is one short sentence that fits on one line on a phone, or nothing. Most pages need none, because the title already says what the page is. *(The maintainer's wording review, 2026-12-20.)*
- The Dashboard is not a manual: no repeated explanations, and no instructional copy for what the controls already make clear.
- Modules follow the principle through the shared components and patterns (§2.5), so a module's pages read like the platform's own.

---

# 3. Theme, branding, and visual system

## 3.1 Shared semantic design tokens

All normal UI color comes from shared semantic design tokens.

First-party modules must not hard-code their own normal UI palettes.

The Settings UI presents friendly concepts rather than raw CSS variable names.

Examples:

- Primary/accent.
- Background.
- Surface.
- Primary text.
- Secondary text.
- Border/divider.
- Success.
- Warning.
- Error/destructive.
- Information.
- Focus.
- Selection.

Modules should reuse existing shared tokens wherever possible.

If a module genuinely needs a semantic color concept the platform does not provide, that module may define an appropriate module-level setting/token rather than inventing an arbitrary hard-coded color.

An advanced theme view may expose lower-level token control.

## 3.2 Light/dark/system

Every normal first-party interface must support:

- Light.
- Dark.
- System.

Default user preference is **System**.

Each user may override the mode for themselves. That preference should sync across their devices.

Church administrators do not force the default to something other than System as the normal model.

Modules consume semantic tokens and must not assume a white background, black text, or one specific brand color.

## 3.3 Reduced motion

Reduced-motion behavior should default to the operating-system preference.

A user may override it in personal settings.

Animations should remain subtle even when motion is enabled.

## 3.4 Branding assets

Dashboard branding should support:

- Church name.
- SVG logo.
- A Logo, the church's full logo or wordmark, and an Icon, a smaller emblem for constrained spaces, both optional. A place that asks for one uses the other when it is the only one, so a church that sets one logo sees it everywhere a logo shows (ADR 0133).
- Optional separate light/dark logo treatment if needed.
- Optional app/favicon override.

Prefer SVG for church logos in the platform branding workflow to simplify scaling and theme integration.

## 3.5 Typography

Core product typography remains fixed by the design system rather than being freely church-configurable.

This preserves consistency and prevents theme configuration from breaking readability.

The interface typeface is **Roboto**. Ekklesia loads and serves Roboto itself (licensed font files shipped with the platform, never fetched from a third-party font service at run time), and every part of the interface uses it: the Dashboard shell, module UI, dialogs, menus, notifications and form controls. The platform's own interface font is the fallback while Roboto loads and for scripts the bundled files do not cover. Ordinary interface text never falls back to a serif.

## 3.6 Shape/radius

Corner radius/roundness may be configurable through the theme system.

This should remain bounded by safe design-system ranges rather than allowing arbitrary CSS.

## 3.7 Theme editing

Theme editing should provide:

- Friendly controls.
- Live preview.
- Reset to defaults.
- Advanced token controls when needed.

Do not require administrators to edit CSS variables directly.

---

# 4. Dashboard shell and navigation

## 4.1 Shell responsibilities

The Dashboard shell owns:

- Global navigation.
- Responsive page framing.
- User/account controls.
- Settings entry points.
- Church-configured navigation groups.
- Module navigation placement.
- Routing/deep links.
- The entry point for resuming unfinished work (§7.7).
- Theme delivery.
- Shared error boundary.
- Shared loading behavior.
- Accessibility baseline.

Modules should not implement competing global shells.

## 4.2 Desktop sidebar

Desktop uses a **collapsible left sidebar**.

Expanded state:

- Church branding as the church chooses: its name, its Logo (as wide as the sidebar allows), its Icon, or its Icon beside its name.
- Group/folder hierarchy.
- Module icons + labels.
- Module sub-navigation.
- Settings where appropriate.
- User/account area fixed near the bottom.

Collapsed state:

- A logo only, when the chosen branding shows one: the Icon, or the Logo when it is the only one.
- Navigation icons only.
- Clear accessible tooltips/labels for icon-only controls.

Sidebar branding has five settings, chosen at the top of Settings → Navigation beside a live picture of the sidebar (ADR 0134): Name, Logo, Icon, Name and icon (the default, ADR 0144), or Hidden. Hidden removes the whole branding region and the space it takes, expanded and collapsed, and never substitutes product branding; the sidebar's collapse button then sits above the account area. It is a sidebar presentation preference only: the configured church name and logos stay stored and available for their other uses. Hidden was decided by the maintainer on 2026-12-04 (Stage 2.5a slice S4; ADR 0102 §9), the five settings on 2026-12-21 (ADR 0133), and the names Logo and Icon on 2026-12-25.

Each setting names the logo it shows, so no second control picks one: Logo shows the church's Logo, its full logo or wordmark; Icon shows its Icon, a smaller emblem; and Name and icon shows the Icon beside the name. The collapsed sidebar shows the Icon for every setting that shows a logo. A setting whose logo isn't set uses the other logo, then the name, so the sidebar is never blank unless Hidden is chosen. Until there is a logo of either kind, Name and icon shows the product's icon beside the name (ADR 0144). A logo always keeps its own shape: never cropped, stretched, or held in a square when it is a wordmark.

No persistent top navigation bar is required for ordinary application navigation.

The shell should avoid duplicating navigation between a top bar and sidebar.

## 4.3 Navigation groups/folders

Administrators can create navigation groups/folders and place modules within them.

Requirements:

- Groups are church-global, not per-user.
- Groups have user-selected icons.
- Use a permissively licensed/free icon library: Lucide (see locked decision 94).
- Administrators can reorder groups.
- Administrators can drag modules into/out of groups.
- Navigation changes update the Dashboard immediately.
- Ungrouped modules still have a clear location.

A group is organizational UI, not a security boundary.

Do not assume a specific ministry taxonomy. A church may group Signage with Roster, Media with Calendar, or organize everything differently.

## 4.4 Module sub-navigation belongs in the global sidebar

Modules with multiple meaningful pages/tabs should contribute that navigation to the global sidebar rather than rendering a second unrelated tab strip inside the module area.

Example:

```text

Signage

&#x20; Playback

&#x20; Timelines

&#x20; Media

&#x20; Displays

```

The selected subpage must also be reflected in the route/URL.

Module-local tabs are still appropriate for tightly scoped detail views where the tabs are part of one resource rather than primary module navigation.

## 4.5 User/account area

The current user appears at the bottom of the sidebar.

Selecting the account area opens product-owned UI containing items such as:

- Profile/account information.
- Personal preferences.
- Appearance settings.
- Notification preferences.
- Sign out.

Personal settings live here, not mixed into church-wide Settings.

## 4.6 Mobile navigation

Mobile uses a **hamburger/drawer** model that preserves the same navigation hierarchy as desktop.

Do not invent a completely different information architecture on mobile.

If a path is:

`Settings → Displays → Add display`

that conceptual path should remain the same on desktop and mobile.

Individual screens may simplify their layout for smaller displays, but the navigation model should remain familiar.

## 4.7 Tablet

Tablet behavior may use either expanded/collapsed sidebar patterns depending on available width, but should preserve the same hierarchy and routes.

## 4.8 Back behavior and breadcrumbs

Back button + page title is the preferred baseline for nested screens.

Breadcrumbs may be supported as an optional user/church preference and should be **off by default** until proven useful.

Deep-linked Settings flows must preserve return-to-origin behavior.

---

# 5. Dashboard home/overview

## 5.1 Configurable widget surface

The Dashboard landing page is an **Overview** composed of cards/widgets.

Modules may contribute widget definitions to the Dashboard, for example:

- Upcoming serving assignments.
- Current livestream status.
- Recent media performance.
- Unread chats.
- Upcoming events.
- Display health.

The church chooses which widgets appear and how they are arranged.

For now:

- Layout is global for the church.
- Personal pinning/favorites are not required.
- Personal rearrangement is not required.

This keeps behavior predictable and reduces complexity.

## 5.2 Module-contributed widgets

A module may advertise one or more overview widgets through a supported platform contract.

The module does **not** automatically force those widgets onto the Overview.

The administrator chooses which contributions to enable.

## 5.3 Overview design

Overview should remain useful rather than becoming a wall of metrics.

Cards should answer real operational questions, not exist merely because a module can expose a number.

---

# 6. Search, create actions, lists, and filters

## 6.1 Global search

Global search is desirable if it is genuinely useful and accurate.

It is not a Stage 1 blocker.

When implemented:

- Results are grouped by domain/module.
- Results support direct navigation.
- Quick actions may be offered where appropriate.
- Modules may still provide specialized local search where their domain needs it.

A command palette (`Ctrl/Cmd+K`) remains an open future option rather than a locked requirement.

## 6.2 Global Create

A global Create action is optional and remains unresolved.

If implemented, modules must explicitly contribute supported creation actions rather than the shell guessing what can be created.

The action should only exist if it improves workflows without cluttering the shell.

## 6.3 Cards over dense tables by default

For normal management lists, prefer card/list presentation over traditional dense tables unless a true matrix/table better fits the task.

On phones, desktop tables should generally transform into cards or focused lists rather than forcing horizontal scrolling.

Exceptions include workflows where a matrix itself is the core interaction, such as scheduling.

## 6.4 Filters and sorting

List screens should remember meaningful filters/sorts when the user returns.

Requirements:

- The filtered state must be obvious.
- Clearing filters must be easy and visible.
- Saved filters may be supported.
- Refreshing should not unexpectedly reset the current view.

---

# 7. States, feedback, and forms

## 7.1 Loading

Prefer skeleton placeholders and local loading states.

Avoid blanking an entire page when already-loaded context can remain visible.

When a task genuinely takes time and useful progress is available, show that progress.

## 7.2 Empty states

An empty state is what appears when a list/resource has no content yet.

It should answer:

- What is missing?
- Why does it matter?
- What should the user do next?

Use concise text and a clear action.

Illustrations are not required.

Example:

> **No displays yet**
> Pair a display before assigning Signage content.
> **Add display**

## 7.3 Errors

Errors should be clear and concise, and may be technical when that helps explain the actual problem.

Avoid useless output such as only showing an opaque error code.

Good error presentation explains:

- What failed.
- What the user can do.
- Whether retry is appropriate.

Administrators may expand an error for:

- More technical detail.
- Likely causes.
- Possible resolutions.
- Diagnostic IDs/log references where safe.

## 7.4 Toasts

Use toast notifications only when they add useful confirmation beyond the UI state itself.

Default placement: **top center**.

Default minimum duration: approximately **3 seconds**, with longer display time for longer messages.

Users may eventually configure notification duration/behavior.

Critical/breaking errors remain persistent until acknowledged or resolved.

Routine conflict/validation errors may disappear normally.

## 7.5 Undo/recovery

Where practical, reversible actions should support Undo.

Destructive deletion should also support a short recovery window where the underlying model allows it, potentially measured in hours rather than seconds.

“Deleted” and “purged permanently” need not always be the same operation.

## 7.6 Forms and autosave

Forms should validate progressively while the user works when the validation can be understood immediately.

Examples:

- Password requirements update while typing.
- Invalid dates become clear as they are entered.

Required fields use `*`.

Additional guidance may be available through concise help text or hover/tap help where appropriate.

Advanced/rarely used options belong behind an **Advanced** disclosure.

Forms save as the person works (§2.8). A form does not need a Save button to keep work. Each change shows its state near where it was made: **Saving**, **Saved**, **Failed to save**, or **Pending sync** (PRINCIPLES §12). Success is never shown before the change is stored, and a failed save keeps the person's input on screen with a way to retry.

In normal use, leaving a form never asks about unsaved changes. Work that has not reached the server yet, because the connection dropped or a save failed, is never lost silently; how it is protected when the page closes is open design work (§27).

## 7.7 Resuming unfinished work

*Added 2026-12-09 with the maintainer's decision on saving (§2.8).*

People are interrupted: a phone call, a question at the door, a task that has to happen first. Coming back to what they were doing should take one step.

- A person can see their own unfinished work in one place, most recent first: drafts they started, and published items with changes they have not published yet.
- That place is reachable in one step from anywhere in the Dashboard, on phone, tablet, and desktop.
- Choosing an item returns the person to where they left off: the same item, page, and step, with their place kept (§2.7).
- Each item is recognizable: its name or preview, what kind of item it is, and when it was last changed. An unnamed draft gets a useful label, such as "Untitled event, started Tuesday".
- Unfinished work also appears where it normally lives, marked as a draft. A half-made event can be found in Calendar as well.
- The list is personal and shows only what the person may still open (PRINCIPLES §17). Its content is personal; it does not add personal layout customization (§5.1).
- Nothing interrupts the person to remind them of a draft.
- A draft can be discarded from the list, following §2.8.

The shell owns this entry point. Modules list their own unfinished work through a supported platform contract, as they contribute widgets (§5.2), and the shell presents it.

---

# 8. Destructive actions and confirmations

## 8.1 Native browser dialogs are prohibited

Normal product UI must never use:

- `window.alert()`
- `window.confirm()`
- `window.prompt()`

Use product-owned dialogs/sheets/popovers instead.

## 8.2 Meaningful deletion requires deliberate confirmation

The previous two-click `DELETE → ARE YOU SURE?` pattern is **not** the preferred design for meaningful deletion.

For records/resources whose deletion matters, use a proper product-owned confirmation dialog.

Examples include:

- People.
- Media.
- Events.
- Modules.
- Displays.
- Roles.
- Website pages.
- Signage content where accidental removal would matter.

The dialog should:

- Name the resource.
- Explain the consequence.
- Explain recoverability.
- Require deliberate typed confirmation such as `DELETE` or the resource name when appropriate.
- Provide an obvious safe Cancel action.

Small, readily reversible UI changes do not need typed confirmation.

For especially serious transfers/deletions, requiring the exact resource name is preferred.

---

# 9. Settings architecture

Settings is the canonical home for shared/global administration.

The current platform Settings destinations are:

- Branding: the church's name and logos (General joined it, ADR 0129; two logos, ADR 0133).
- Navigation: what the top of the sidebar shows, then the sidebar's groups (ADR 0067, ADR 0134).
- Displays.
- Discover.
- System.

As additional platform administration lands, Settings may add first-class destinations for domains such as:

- Users / Accounts.
- Roles & Access.
- Rooms / Locations.
- Email.
- Notifications.
- Storage.
- Security.

Module configuration appears as first-class entries in a separate Modules group within Settings rather than being nested under Discover.

Exact grouping may evolve visually, but the ownership model and route separation are locked.

## 9.1 Navigation consistency

Settings uses the same navigation language on desktop and mobile.

Do not move the same feature to an unrelated place merely because the screen size changed.

The Settings landing page is a real destination rather than an automatic redirect. It may summarize the platform and module settings the current user is allowed to open.

## 9.2 Personal versus church settings

Church-wide configuration lives in the normal Settings navigation.

Personal configuration lives under the user/profile card.

Users without management permission should not see church administration controls they cannot administer.

Having permission to use a module does not imply permission to change where that module sits in navigation or alter church-wide configuration.

## 9.3 Module settings

All module settings are reachable through centralized Settings.

Normal module configuration uses the module's stable id directly under Settings:

`/settings/<module-id>`

Example:

`Settings → Modules group → Signage`

with the route:

`/settings/signage`

A module may offer a convenient **Settings** link/button that deep-links there and preserves a validated return destination to the workflow that sent the user.

Do not maintain a second independent settings system inside each module.

Discover is not the module's configuration area. It owns module discovery, installation, lifecycle management, and module updates.

## 9.4 Discover and module lifecycle

Discover is the centralized module lifecycle area.

Its canonical destinations are:

- `/settings/discover` — Discover's own page: find and install modules.
- `/settings/discover/installed` — installed modules and their updates.

`/settings/discover/browse` and `/settings/discover/updates` are earlier addresses, kept as aliases that open Discover and Installed and are respelled in place. Nothing links to them (ADR 0064, ADR 0127).

The user-facing term remains **Modules** inside Discover. Examples include:

- Discover modules.
- Installed modules.

There is no normal `/settings/modules` destination. Module settings remain at `/settings/<module-id>`, separate from lifecycle management.

## 9.5 About this instance

Settings should include an instance/system area displaying useful information such as:

- Platform version.
- Instance version.
- Operating-system/deployment information where meaningful.
- Installed modules/versions.
- Diagnostics/service health.

Technical details may be progressively disclosed.

---

# 10. Permissions, roles, and access

## 10.1 Human-readable permissions

Internal permission IDs remain implementation details.

The UI uses clear action language such as:

- View.
- Create.
- Edit.
- Delete.
- Manage.

Permissions are grouped by module/domain and capability.

The exact simplification into combined levels (for example View vs View & Edit) may vary by domain, but the system must not collapse distinct risk boundaries merely for visual simplicity.

Example: a church may need someone who can create/edit livestream schedules but cannot delete media.

## 10.2 Roles plus additional grants

Roles are the preferred baseline.

A user may also receive additional direct capabilities on top of the base role.

This is legitimate and should not be visually discouraged as an error.

The UI should clearly explain where effective access comes from:

- Role.
- Additional direct grant.
- Dependency/inheritance.
- Temporary grant.

## 10.3 Role templates

Ekklesia may ship starter templates such as:

- Owner.
- Administrator.
- Staff.
- Volunteer.
- Media Team.
- Nursery Worker.
- Small Group Leader.

These are starting points, not sacred built-in roles.

Churches may edit, duplicate, rename, or remove them as appropriate.

## 10.4 Permission dependencies

If a capability inherently requires another capability, the UI handles that dependency automatically.

Administrators should not need to discover hidden prerequisites.

## 10.5 Temporary access

Role/grant assignment may optionally expire.

Support convenient durations such as:

- 24 hours.
- 7 days.
- Through Sunday.
- Custom date/time.

Expiry is optional, never required by default.

## 10.6 Visibility of access

A person/profile may show a readable summary of their effective access to users authorized to inspect/manage that person's permissions.

---

# 11. Displays, devices, rooms, and locations

## 11.1 Shared rooms/locations

Room/location is a reusable platform concept.

It may be associated with:

- Displays.
- Classroom computers.
- Check-in stations.
- Other devices.
- Events/rooms where useful.

Users should be able to browse/sort devices by room/location.

## 11.2 Global display identity

Each physical display has one platform-owned identity.

Core attributes include:

- Stable internal ID.
- Globally unique user-visible name.
- Room/location.
- Pairing status.
- Online/offline state.
- Last seen.
- Device/browser information.
- Active module assignment.
- Current logical content description.
- Pair/revoke/history information.

If a user creates a conflicting display name, the UI should explain the conflict and may suggest names such as `Foyer-1` and `Foyer-2`.

A future **Find display** action is desirable for locating similarly named physical screens.

## 11.3 Display presentation

The main Displays page should adapt to screen size.

At-a-glance content may include:

- Name.
- Room/location.
- Online/offline.
- Active module.
- Logical content, e.g. `Signage timeline: Sunday Service`.
- Last seen.

Do not require an actual screenshot of the physical display. A visual display/icon representation with logical status is enough by default.

## 11.4 Pairing flow

Canonical flow:

1. Screen shows pairing code.
2. Administrator opens **Settings → Displays → Add display**.
3. Administrator enters/approves pairing code.
4. Administrator gives the display a globally unique name.
5. Pairing completes.
6. The new display appears in the UI **without requiring a page refresh**.
7. Modules may then assign behavior/content.

The pairing screen should be focused and uncluttered.

## 11.5 Pairing/session lifetime

Credential/session lifetime may be configurable per display/device policy.

Use cases range from:

- Short-lived temporary screens.
- Permanent unattended displays.

Revocation remains explicit and immediate.

## 11.6 Multi-module display usage

A physical display may potentially serve more than one module over time.

The platform should support explicit priority/arbitration rules rather than letting modules fight for the screen.

Manual platform-level override may be available.

A module may only control its own active display behavior. For example, Signage cannot issue a blackout override while Parent Call owns the display.

## 11.7 Display/device history

Authorized administrators should be able to inspect history such as:

- Pairing date.
- Last seen.
- Assignment changes.
- Revocations.
- Relevant lifecycle events.

## 11.7a Computers and the on-site node (#297, #303)

*Settings → Devices* extends the platform's device model beyond displays to managed computers and the on-site node (ROADMAP Stage 2.6). They follow this section's rules: one platform identity and globally unique name per device, rooms, explicit pairing and approval, immediate revocation, and history.

A device's page shows, concisely by default (§2.9):

- Name, room, and online/offline state with when it was last seen.
- The role or roles the device has, and what it reported it can do.
- Its **desired** settings and the settings it has **applied**, shown honestly: a change is *Pending* until the device confirms it, then *Applied* or *Failed* with the device's reason.
- Software version and its update settings, once device updates exist: channel (Stable or Preview), update window, any hold or pinned version, the last result and update history, and a **Roll back** action to the previously installed version.

Modules do not manage devices. A module's pages are organized around its operator tasks and refer to devices by their platform names, as Signage assigns content to displays without managing them. An offline device is never shown as still doing what it last reported.

## 11.8 Future wayfinding

The room/display model should not prevent future wayfinding features.

Example future concept: a parent receives a Parent Call and nearby displays can direct them toward the correct room.

This is not a 1.0 requirement, but the data model should not make it impossible.

---

# 12. Module management

## 12.1 Discover

Discover is the canonical user-facing home for module discovery and lifecycle management.

It has two views:

- **Discover**, its own page — find and install modules.
- **Installed** — inspect installed modules, manage their lifecycle state, and update each one where it is listed.

Both use a card/library presentation rather than a dense package-manager table.

Version numbers do not need to dominate normal UI; they belong in details/diagnostics.

## 12.2 Repository-based installer

The first install flow:

`Settings → Discover → a module → Install`

Discover lists our own modules (ADR 0143). Installing from a repository URL comes later, as a second way into the same flow.

Discover's own page is the discovery layer over the same installer rather than a separate installation system. A future richer catalog/Marketplace experience should extend this flow rather than creating a second installation mechanism.

## 12.3 Inspect before execution

Before activation, inspect and validate:

- Module identity.
- Version/release.
- Platform compatibility.
- SDK compatibility.
- Dependencies.
- Required artifacts.
- Migrations.
- Requested platform services.
- Direct external connections.
- Integrity/signature mechanism when defined.

## 12.4 Human approval

Explain requested access in ordinary language.

### Uses platform services

Examples:

- Read people information.
- Read household relationships.
- Send email.
- Send push notifications.
- Store files.
- Use displays.
- Run scheduled jobs.

### Direct external connections

Examples:

- YouTube.
- Facebook/Meta.
- Stripe.
- Twilio.
- Other vendor APIs.

Technical details such as version, manifest version, checksums, and migrations are under **Details**.

## 12.5 Updates

Each update is shown with what it updates (ADR 0127):

- **A module's update** is on its card in `Settings → Discover → Installed`, with its own **Update** action. Modules with an update ready are listed first.
- **The platform's own update** is in `Settings → System`, beside the installed version.
- **A managed device's software** is on that device's own page in Settings.

There is no separate Updates page.

Churches may choose automatic module updates, switched on and off on Installed.

Auto-update is configurable/toggleable.

If an update requests **new permissions/platform capabilities/direct external connections**, automatic update pauses and requires explicit administrator approval.

Software on managed devices (classroom computers, players, and other on-site agents) is not a module update (#297, decision 4). It follows the device's release channel (Preview or Stable) automatically, outside services and active device use, with verified rollback. Only independently signed releases are installed, and neither the on-site node nor Ekklesia holds the release-authoring signing key. Each device's page shows its channel, version, and last result rather than asking for approval of each release. A device update that would need new access pauses for approval, as a module update does. There is no arbitrary remote command execution.

Updates can be adjusted per computer, with room or group defaults: the update window, the channel (Stable or Preview), a hold until a date or a pinned version, and rolling back to the previously installed version. Rollback is a deliberate action with a confirmation that names the version it returns to. Switching a computer from Preview to Stable returns it to Stable's version only when the version it is on declares that safe; otherwise the page says the computer stays until a newer Stable release replaces it. (#303)

An update's review shows, where relevant:

- Component/module name.
- Current version.
- Available version.
- Compatibility.
- Release/source details.
- New access requests.
- Migration summary.
- Important warnings.
- Whether a restart or other follow-up action is required.

Platform-update details may differ from module-update details, but both use the same kind of review, each beside what it updates.

## 12.6 Availability

Disabled modules disappear from normal navigation and their routes should no longer behave as normal active module routes.

Re-enabling restores them.

Uninstalled modules are gone from the active product and must be reinstalled to return.

Historical metadata may be retained where needed for safe reinstall/migrations.

## 12.7 Installation/update continuity

Normal install/update should not require manually stopping the whole API.

The product expectation is safe staging, validation, activation, health-checking, and switchover with only minimal reconnect disruption. For now that is a short restart that happens by itself (ADR 0143): the review says so before, the Dashboard says "Back in a moment" during it, and a change that fails is undone.

---

# 13. People and households

## 13.1 People list

The People experience emphasizes:

- Name.
- Photo/avatar.

Profile photos may be visually prominent when present. If absent, use a simple/subtle silhouette placeholder rather than making the placeholder dominant.

## 13.2 Households are first-class

Households have their own identity/page and are also visible through linked people.

A household page may show:

- Members.
- Relationships.
- Shared address/contact details.
- Household head/administrative relationship where appropriate.

Do not assume all adults belong to separate households.

The data model must support examples such as:

- Adult child living with parents.
- Grandparents living in the same home.
- Multiple unrelated adults sharing one household.
- Parent/child relationships independent of household membership.

Household membership and personal relationship are separate concepts.

## 13.3 Relationships

Support relational linking such as:

- Parent.
- Child.
- Adult child.
- Grandparent.
- Spouse.
- Guardian.
- Other relevant relationship types.

The model should not infer authority/guardianship merely because people share an address.

## 13.4 Person profile

A profile may use sections/tabs such as:

- Overview.
- Contact.
- Household.
- Attendance.
- Giving.
- Groups/Chat membership.
- Notes.
- Permissions.

Sensitive sections disappear entirely for unauthorized users.

## 13.5 Custom fields

Administrators can define church-wide person fields, for example:

- Baptism date.
- Membership date.
- Ministry-specific custom information.

These fields should remain manageable rather than turning the profile into an uncontrolled schema editor.

## 13.6 Duplicate detection

Duplicate detection occurs during creation but must not rely on name alone.

Support legitimate suffixes and naming distinctions such as Jr./Sr./III.

Behavior depends on confidence:

- Low confidence: subtle warning.
- Higher confidence: stronger warning/review.
- Very high confidence: may require explicit acknowledgment before creating a second record.

## 13.7 Reversible merges

Person merges should be reversible where feasible.

Merge history is visible to authorized administrators, not ordinary users.

---

# 14. Scheduling / Roster

## 14.1 Primary view

The primary scheduling interface is a **people/positions matrix** rather than only a calendar.

A service/event should be able to show all teams/ministries together on one screen.

## 14.2 Drag and drop

Drag-and-drop is a first-class scheduling interaction where it improves speed.

Accessible non-drag alternatives must also exist.

## 14.3 Volunteer visibility

Once a schedule is published/sent, volunteers may see:

- Their own assignments prominently.
- The rest of the team/schedule so they know who they are serving with.

Do not restrict the ordinary volunteer view to “only me” by default.

## 14.4 Acceptance

Assignment acceptance behavior is configurable per church.

Examples:

- Auto-accept.
- Require volunteer acceptance/decline.

## 14.5 Context-aware conflicts

Scheduling conflicts must understand ministry context.

Examples:

- Sound booth + usher at the same time may be impossible.
- Greeter + later offering message may be perfectly valid.

Conflict rules should therefore be configurable by ministry/position/time overlap rather than using a simplistic global “already scheduled” check.

Over-scheduling warnings should use the same contextual model.

## 14.6 Templates

Recurring service templates may define standard positions for repeated events.

Positions may optionally be marked required/optional.

---

# 15. Calendar and Events

## 15.1 Calendar view

Default to Month view.

The user's selected view should persist across refresh/navigation rather than resetting unexpectedly.

## 15.2 One event model

Registration is a feature of an event, not a separate kind of unrelated record.

Recurring events are created/edited in the same event workflow.

Do not require a special unrelated page merely to make an event recurring.

## 15.3 Recurring editing

Support the familiar choices:

- This event.
- This and following events.
- Entire series.

## 15.4 Registration

Registration forms may support conditional questions.

Public registration pages inherit church branding.

Guest registration must be possible without creating an account.

A one-time guest registration also does **not** need to create a permanent People record.

If that person later creates an account or becomes a real contact/person record, Ekklesia may attempt a careful match/link rather than duplicating them.

---

# 16. Media and livestreaming

## 16.1 Media home

Media should emphasize recent content visually, especially sermons, rather than defaulting to a dense archival table.

## 16.2 Series and speakers

Sermon series are first-class entities with artwork/metadata.

Speakers/preachers should link directly to People records where possible rather than existing only as free-text duplicate names.

Scripture references should be prominent on sermon/media pages.

## 16.3 Creation workflow

Support multiple entry paths:

- Drag a media file onto the Media page and begin record creation.
- Create a media/sermon record first and attach media.
- Use the API for automated workflows.

## 16.4 Processing

Primary UI may simply show **Processing**.

An expandable detail view should reveal stages such as:

- Uploading.
- Extracting audio.
- Generating derivatives.
- Publishing podcast/RSS.
- Creating thumbnails.
- Other pipeline stages.

## 16.5 Thumbnails

Explicitly uploaded artwork wins.

Automatically generated thumbnails are used only when no deliberate image was provided, and admins can override generated artwork later.

## 16.6 Livestream scheduling

Livestream publishing is integrated into scheduling a livestream/event rather than living as an unrelated publishing utility.

Also support spontaneous/unscheduled livestreams.

Admins can configure defaults for spontaneous streams such as:

- Destination(s).
- Title/naming template.
- Visibility.
- Other provider-specific defaults.

Do not autoplay livestream video in the member app merely because it is live.

---

# 17. Website and Builder

## 17.1 Visual canvas

The Website Builder should be a true drag-and-drop visual canvas, conceptually similar to GrapesJS.

Users edit a visual representation of the page.

## 17.2 Themes and blocks

Themes control the website's visual language/colors.

Modules may contribute content blocks/components that can be dragged into pages.

Theme values should flow into those blocks so module-contributed website content feels native to the site.

## 17.3 Expert freedom

Do not permanently prevent advanced users from custom layout/CSS capabilities.

Instead:

- Keep advanced customization behind an expert/advanced mode.
- Warn when a change can break responsiveness/accessibility.
- Preserve safe defaults for ordinary users.

## 17.4 Preview

Desktop/mobile preview is required, but the previews do not need to be shown simultaneously.

## 17.5 Draft, publish, approval, history

Website supports:

- Drafts.
- Explicit publish.
- Optional approval workflows.
- Revision history.
- Scheduled future publication.

Scheduled publishing is a first-class requirement.

## 17.6 Multiple websites

One Ekklesia instance may manage multiple independent websites.

Each site may have its own pages/domain/theme configuration while still consuming shared instance/module data.

This allows a church to manage, for example, a primary church site and a ministry/center site from the same Dashboard.

---

# 18. Chat, groups, messaging safety, and notifications

## 18.1 Chat is primary

Chat is the primary communication concept.

Groups are primarily chat groups rather than an abstract container that happens to have chat attached.

A group without any communication experience is not currently a priority.

## 18.2 Conventional chat UX

Chat should use familiar patterns:

- Conversation/channel name.
- Message stream.
- Composer.
- Reactions.
- Attachments.
- Mentions.
- Replies.

Replies should remain inline/contextual rather than forcing every reply into a detached thread experience.

Features should be implemented well rather than rushed merely to check a 1.0 box. Incomplete features may ship later.

## 18.3 Announcement-style conversations

Church-wide announcement communication may allow replies without exposing every reply to the entire audience.

Selected leaders/moderators may receive responses.

A reply containing personal information should be movable into a new/private conversation with only the appropriate participants.

## 18.4 Direct messages and minors

Adult-to-adult direct messaging is allowed normally.

Messaging involving minors requires structural safeguards.

Examples:

- An adult initiating a conversation with a minor must include an appropriate additional adult/guardian according to policy.
- For ordinary ministry logistics, that may be a parent/guardian or another authorized ministry adult.
- If a minor reaches out for help involving a parent/guardian, the parent does not automatically have to be included.
- Sensitive support conversations should include at least two appropriate adults.

The exact policy engine requires dedicated safety/privacy design, but the product must enforce safeguards structurally rather than relying only on warning text.

## 18.5 Notification inbox

The app includes an in-app notification inbox.

A reasonable default may show the most recent ~25 items, with configuration available later.

## 18.6 Notification preferences

Users control notification preferences per module/channel and per delivery method:

- Push.
- Email.
- In-app.

Administrators should not normally force arbitrary notification types to be mandatory.

## 18.7 Notification aggregation

Avoid spamming users for repetitive scheduling events.

Example: if someone is scheduled multiple times in November, prefer a summarized notification such as:

> You're serving in November — tap to see when.

rather than sending one independent noisy notification per assignment when aggregation is appropriate.

---

# 19. Mobile app

## 19.1 Audience

The app serves both members and leadership/staff.

It is not simply the entire desktop Dashboard squeezed into a phone.

## 19.2 Member home

The home screen prioritizes contextually useful content such as:

- Announcements.
- Quick links.
- Active livestream card when live.
- Serving assignment card when the user is scheduled.
- Other church-configured content.

Livestream cards do **not** autoplay video.

## 19.3 Church-configurable navigation

Churches can configure which modules/features appear in the app and how member-facing navigation is organized.

A future app canvas/builder is desirable but is not yet a locked 1.0 requirement.

## 19.4 Staff/admin actions

Only administrative actions that make sense on a phone should be surfaced natively.

Examples:

- Add/edit an event.
- Handle common scheduling changes.
- Perform appropriate lightweight ministry actions.

Contextual controls should appear naturally. Example: an authorized admin looking at Calendar in the app may get a floating `+` action to create an event rather than navigating to a separate “admin section.”

The responsive web Dashboard may also be embedded/linked as an admin surface later if that creates a coherent experience, but it should not become a lazy substitute for native mobile workflows.

*Updated 2026-12-20 by the maintainer's decision on staff actions in the app (#317).*

**The first staff actions** in the app are:

- Create or edit a calendar event.
- Write and publish an announcement.
- Replace a volunteer in a schedule.

More follow one at a time, when a module proposes one and it passes design review.

**What stays in the Dashboard:** Settings (accounts, roles, branding, email, devices, modules, backups); the large editors and bulk work, such as building schedules, the website builder, Signage timelines, imports and reports; and deleting anything other than the person's own draft. The app links to the responsive Dashboard for these, with the same sign-in.

**Who sees them.** The app has no permissions of its own:

- Members and staff use one account and one sign-in. A staff action appears only when the person's roles grant the permission the action declares (normally its module's Write, §10.1), within that permission's scope. The server checks the permission again on every request.
- Staff actions need the same two-step sign-in as the Dashboard (#309).
- A person without the permission sees no staff action and no sign that one exists.

**Saving** follows §2.8. Whatever a person starts in the app is a draft saved with the church's data, so they can finish it on a computer. Publishing and sending are always a deliberate tap.

**How modules offer them.** A module declares its app actions in its manifest: the label, the permission it needs, and its fields, from a fixed set of kinds the app can draw. The app draws them with its own native screens. A module never ships code into the app, because app stores do not let an app download code that changes it, and declared actions look and behave the same in every module. This contract needs an accepted ADR before Stage 10 builds it.

---

# 20. Check-In and Parent Call

## 20.1 Check-In surfaces

Check-In uses multiple surfaces over the same shared system:

- iPad kiosk mode.
- Parent's own phone/app.
- Teacher/staff phone/app.

A normal mobile app may be placed into check-in kiosk mode on an iPad.

## 20.2 Kiosk

Kiosk mode is intentionally minimal and touch-first.

It hides normal application chrome and focuses only on check-in.

## 20.3 Staff/teacher view

Teachers/staff can see on their phones who is checked in/out for their room/group.

## 20.4 Parent phone check-in

Parents may check children in from their own phone while still triggering label printing through the check-in station/system.

## 20.5 Parent Call escalation

Parent Call should escalate through progressively broader channels rather than immediately taking over a large display.

Preferred conceptual sequence:

1. Message parent/guardian through chat/push.
2. Notify appropriate serving staff such as an usher when useful.
3. Use an in-house display/projector only as a final fallback.

Example display message:

> The parent/guardian of Sam T. please go to the nursery.

Do not show Parent Call messages on livestream outputs.

Automatic disappearance/acknowledgment behavior requires dedicated workflow design later.

---

# 21. Classroom

Classroom remains a first-party module.

The current Classroom UX is considered a good baseline and should not be unnecessarily redesigned.

## 21.1 Classroom computer experience

The classroom system may run on Debian KDE and does not need to pretend the underlying OS does not exist, but the normal classroom app should remain appliance-like and simple.

Current integrated media/DVD behavior should be preserved unless testing proves it inadequate.

## 21.2 Administration

Classroom computers/devices are centrally managed and named through platform device management.

Administrators should be able to see:

- Online/offline state.
- Software/module version.
- Relevant health/state.

Remote restart of the Classroom app/computer is a desired future administrative capability.

## 21.3 Media

Teachers primarily browse a curated church media library.

USB/local files remain possible as an advanced option.

DVD playback remains integrated into the Classroom experience rather than exposing normal VLC chrome.

## 21.4 User-facing errors

Normal classroom users should receive simple recovery actions such as **Retry**.

Technical detail remains available to administrators/maintenance views.

## 21.5 Existing maintenance escape route

The current maintenance/admin escape route is considered established and does not need to be reinvented merely for visual consistency.

---

# 22. Onboarding and initial setup

## 22.1 Linear first-run setup

Initial deployment uses a guided setup flow.

Preferred high-level sequence:

1. Domain/deployment choice.
2. Owner account creation.
3. Continue remaining setup in the web Dashboard.

## 22.2 Domain/deployment

Domain/proxy guidance is a normal part of setup, but must remain flexible.

Support guided common options such as Cloudflare/Caddy while allowing:

- Skip for later.
- Use my own/reverse proxy choice.
- Other deployment arrangements.

Do not assume every church uses Cloudflare.

## 22.3 Email and optional services

Setup should test email configuration when provided.

Email configuration may be skipped and completed later.

Other optional services may also be skipped.

## 22.4 Completion

After initial setup, take the owner to the Dashboard.

A dismissible setup checklist may remain until important configuration is complete, such as:

- Email.
- Users.
- Displays.
- Modules.
- Other instance essentials.

---

# 23. Diagnostics, help, and technical detail

## 23.1 Contextual help

Help/tooltips should appear throughout the Dashboard where useful.

Help language is written for ordinary church volunteers/staff first.

## 23.2 Technical details

Advanced administrators can access technical details such as:

- IDs.
- Versions.
- API-related information.
- Diagnostic information.
- Likely resolutions.

Do not expose this by default to every ordinary user.

## 23.3 Diagnostics screen

Provide a central diagnostics/system-health experience.

Default view:

- Simple health indicators.
- Green/yellow/red or equivalent accessible status semantics.

Detailed view:

- Service health.
- Storage.
- Database.
- Module health.
- Notifications/email status.
- Other meaningful metrics.

Color must never be the only indication of state.

---

# 24. Accessibility and interaction baseline

Target **WCAG AA** as a firm product requirement.

At minimum:

- Keyboard-operable controls.
- Visible focus.
- Semantic labels.
- Sufficient contrast.
- Screen-reader-friendly status updates.
- Errors connected to their fields.
- No meaning conveyed by color alone.
- Reduced-motion support.
- Touch targets appropriate to the context.

Large kiosk-sized touch targets are required where the workflow is kiosk/touch-first.

Do not unnecessarily inflate all desktop controls merely to satisfy kiosk ergonomics.

Keyboard shortcuts may be added for power users where discoverable and safe.

---

# 25. Module UX contract

Every first-party module must:

- Use instance branding rather than hard-coded platform branding.
- Follow the simple/minimal visual direction.
- Work intentionally on phone, tablet, and desktop where the module is an administrative surface.
- Support light/dark/system.
- Use shared semantic tokens/components where appropriate.
- Put primary module navigation into the global shell/sidebar.
- Give meaningful module pages real routes/deep links.
- Respect shared resource ownership.
- Use centralized Settings for global/module configuration.
- Provide useful empty states.
- Preserve context while loading.
- Handle error/permission/offline states.
- Avoid browser-native dialogs.
- Use deliberate typed confirmation for meaningful deletion.
- Expose technical detail progressively.
- Respect accessibility requirements.
- Use public contracts for cross-module interaction.
- Avoid hidden dependencies on another module's implementation.
- Avoid horizontal-scroll-only administration as the sole mobile experience.

Installing a first-party module should produce a coherent working UI, not a backend-only puzzle.

---

# 26. Locked decisions

The following are considered locked unless intentionally revisited:

1. Normal user-facing UI does not hard-code Ekklesia branding; the product's name and icon only stand in, in the Dashboard, until the church sets its own (ADR 0144).
2. The design language is simple, minimal, modern, and calm.
3. Dashboard administration is responsive.
4. Desktop navigation is a collapsible left sidebar.
5. Collapsed navigation uses icons; expanded navigation uses icons + labels.
6. Church branding in the sidebar is configurable and may be hidden.
7. Ordinary navigation does not require a persistent top bar.
8. Mobile uses a hamburger/drawer with the same conceptual navigation hierarchy.
9. Navigation groups/folders are globally church-configured.
10. Navigation groups have administrator-selected icons from a free/licensed icon set.
11. Modules with multiple primary pages contribute their sub-navigation to the global sidebar.
12. Meaningful module pages use real routes so refresh/deep links work.
13. Back/deep-link behavior should return users to the workflow they came from.
14. Dashboard home is a configurable global widget/card overview.
15. Modules may contribute optional dashboard widgets.
16. Modules own domain UI/workflows; the platform owns shared administration/resources.
17. Settings is centralized; module Settings links deep-link into it.
18. Personal settings live under the user/profile area.
19. Shared rooms/locations are a platform concept.
20. Displays are platform-owned shared devices with globally unique names.
21. Newly paired displays appear without manual page refresh.
22. Displays may support configurable lifetime/pairing policy.
23. Multi-module display use requires explicit priority/ownership rules.
24. Normal UI colors use shared semantic design tokens.
25. Light/dark/system are required; user preference syncs across devices.
26. System is the default appearance preference.
27. Reduced motion follows system by default and may be overridden.
28. SVG is the preferred platform logo format.
29. Core typography is fixed by the design system.
30. Theme editor uses friendly names, live preview, and reset-to-defaults.
31. Browser-native alert/confirm/prompt dialogs are prohibited.
32. Meaningful deletions use product-owned dialogs and deliberate typed confirmation.
33. Recoverable deletion/Undo should be used where practical.
34. Draft autosave does not equal publish.
35. Permissions are human-readable and grouped by domain/capability.
36. Roles are the baseline and direct additional grants are supported.
37. Starter roles/templates may be edited/removed by churches.
38. Temporary access is supported but optional.
39. The first module installer lists our own modules; installing from a repository link comes later (ADR 0143).
40. Installation inspects/stages before activation.
41. New access requested by an update always requires approval.
42. Automatic module updates may be enabled by the church.
43. Disabled modules disappear from normal navigation; uninstalled modules are removed from active use.
44. Normal module install/update never needs anyone to shut the API down; a short automatic restart is fine for now (ADR 0143).
45. People and households are separate first-class concepts.
46. Household membership does not imply dependency/guardianship.
47. Relationship links are modeled explicitly.
48. Church-wide custom person fields are supported.
49. Duplicate detection does not rely on name alone.
50. Person merges should be reversible where feasible.
51. Scheduling's primary admin view is a people/positions matrix.
52. Scheduling supports drag-and-drop plus accessible alternatives.
53. Volunteers may see the broader published schedule, not only their own assignments.
54. Schedule acceptance is configurable per church.
55. Scheduling conflicts are contextual by ministry/position/time.
56. Calendar defaults to Month and remembers the user's chosen view.
57. Registration and recurrence are features of the same event model.
58. Recurring editing supports this event / this and following / whole series.
59. Guest event registration does not require an account or permanent People record.
60. Media emphasizes recent content.
61. Sermon series are first-class.
62. Speakers link to People records where possible.
63. Media creation supports drag/drop, manual record creation, and API automation.
64. Media processing has a simple surface state with expandable technical stages.
65. Uploaded artwork overrides generated artwork.
66. Livestreaming integrates with scheduling and supports spontaneous streams.
67. Website Builder is a visual drag-and-drop canvas.
68. Website themes govern module-contributed blocks.
69. Expert website customization may exist behind warnings/advanced mode.
70. Website supports drafts, approval, revisions, and scheduled publishing.
71. One instance may manage multiple websites.
72. Chat is the primary communication concept; groups are primarily chat groups.
73. Chat should use familiar replies/reactions/attachments/mentions without forcing awkward detached threads.
74. Messaging involving minors requires structural safeguards.
75. Notifications support push/email/in-app preferences per user/module.
76. Repetitive notifications should aggregate where appropriate.
77. Mobile app serves members and selected staff workflows.
78. Mobile home prioritizes announcements, relevant serving info, quick links, and livestream status.
79. Livestream does not autoplay in the app.
80. App navigation/features are church-configurable.
81. Check-In supports iPad kiosk, parent phone, and staff/teacher phone surfaces.
82. Parent Call escalates from direct parent communication to broader in-house notification as needed.
83. Parent Call is never shown on livestream output.
84. Classroom remains a first-party module and its current appliance-style implementation is the baseline.
85. Classroom devices are centrally managed and report state/version.
86. Classroom favors curated media, with local/USB files as an advanced option.
87. Initial setup is guided, starts with domain/deployment, then owner, then web configuration.
88. Setup supports guided infrastructure but also skip/use-my-own paths.
89. Setup checklist is dismissible.
90. Diagnostics provides both simple and detailed views.
91. Help language targets ordinary church users first.
92. Accessibility targets WCAG AA.
93. Color is never the only state indicator.
94. Lucide is the icon library for first-party UI; icons are decorative and never carry meaning alone (ADR 0058).
95. Modules remains the user-facing term for installable Ekklesia modules.

<!-- Decision numbers are stable identifiers; there is no decision 96. -->

97. Normal module configuration lives at `/settings/<module-id>`; module lifecycle management does not.
98. Discover is the canonical module lifecycle area: Discover's own page at `/settings/discover`, and Installed at `/settings/discover/installed`.
99. Each update is made where its subject is managed: a module's on Installed, the platform's in Settings → System, and a device's on its own page.
100. Work saves as people make it; leaving a task never discards work or asks about unsaved changes.
101. Nothing is published automatically except a publication a person deliberately scheduled; edits to published content stay a draft until it is published again.

---

# 27. Open design work

These items remain intentionally unresolved and should be settled through prototypes/implementation rather than guessed:

- Exact Stage 1 visual styling/component dimensions.
- Exact semantic token inventory.
- Exact configurable radius options.
- Whether spacing/density is user-configurable at all.
- Whether breadcrumbs should remain optional long-term.
- Exact desktop-table-to-mobile-card conversion rules.
- Whether a global Create action earns a permanent place in the shell.
- Whether `Ctrl/Cmd+K` becomes a command palette.
- Exact permission simplification/grouping for domains that do not need full CRUD separation.
- Exact Displays page card/list composition at each breakpoint.
- Exact display priority/preemption model between modules.
- Exact “Find display” mechanism.
- Exact wayfinding design.
- Exact chat/group behavior for rare non-chat group use cases.
- Detailed minor-messaging policy rules and audit requirements.
- Exact app home canvas/builder model.
- Parent Call acknowledgment/timeout behavior.
- Exact approval workflow for website publishing.
- Exact recovery/purge windows for soft-deleted resources.
- Exact placement of the entry point for resuming unfinished work (§7.7): shell, user/account area, an Overview widget, or a combination.
- Whether a draft of shared content can be seen and continued by other editors before it is published, and how two people's edits to the same item are combined (PRINCIPLES §11).
- Whether long-untouched drafts are ever cleaned up, and how the person is told before anything is removed.
- How an edit that has not reached the server is protected when the page closes or the connection drops (for example, kept on the device until it can be sent, and how it is protected there), without browser-native dialogs (§8.1).

When these are decided, update this file instead of relying on conversation history.

---

# 28. Design review checklist

Before a first-party module/surface is considered UI-complete:

- [ ] Uses church/instance branding; no forced platform branding.
- [ ] Feels simple, modern, and visually coherent with the rest of the product.
- [ ] Uses shared semantic tokens/components where appropriate.
- [ ] Works in light, dark, and system appearance.
- [ ] Works intentionally on required phone/tablet/desktop surfaces.
- [ ] Primary navigation is in the global shell, not duplicated inside the module.
- [ ] Meaningful pages have real routes/deep links.
- [ ] Browser refresh preserves page context.
- [ ] Back/return behavior is predictable.
- [ ] Loading preserves context where possible.
- [ ] Empty state explains what to do next.
- [ ] Errors explain what failed and what can be done.
- [ ] Permission-denied state is human-readable.
- [ ] Offline/degraded behavior is considered where relevant.
- [ ] No browser-native alert/confirm/prompt is used.
- [ ] Meaningful destructive actions require deliberate confirmation.
- [ ] Undo/recovery is provided where practical.
- [ ] Draft/publish distinction is correct where applicable.
- [ ] Work saves as the user goes; leaving midway loses nothing and asks nothing.
- [ ] Unfinished work can be resumed from where it was left.
- [ ] Shared resources are not recreated as module-local duplicates.
- [ ] Settings are centralized.
- [ ] Permissions are described in human terms.
- [ ] Accessibility meets the product baseline.
- [ ] Color is not the only state indicator.
- [ ] Technical detail is progressively disclosed.
- [ ] Cross-module interaction uses supported contracts.
- [ ] Module install/update access declarations are accurate.
- [ ] Visual/browser regression coverage exists for important workflows.

---

# 29. Relationship to implementation

This document describes product behavior and interaction design, not exact framework code.

Implementation should preserve these behaviors even if internal architecture changes.

When implementation conflicts with this contract:

1. Determine whether the implementation is wrong or the product decision has changed.
2. If the product decision changed, update this document deliberately.
3. Do not silently ship a different UX merely because it was easier to code.

ADRs remain authoritative for implementation architecture. This file is authoritative for product/interface behavior unless a newer explicit product decision supersedes it.
