# Ekklesia 1.0 Roadmap

**Status:** Active planning document  
**Target:** Ekklesia 1.0 / the pilot church's production cutover  
**Cutover constraint:** Subsplash may remain for Giving after Ekklesia 1.0.  
**Tracking model:** This file defines the durable roadmap and stage gates. Day-to-day work is tracked in GitHub issues and pull requests, organized as §2 describes.

---

## 1. How this roadmap is used

This document answers:

- What has to exist before Ekklesia 1.0.
- What order major work should happen in.
- What each stage is responsible for.
- What is explicitly deferred.
- What must be true before a stage is considered complete.
- Which architectural/product rules every module must follow.

The GitHub Project answers:

- What is being worked on right now.
- Which issue or PR owns each piece of work.
- What is blocked.
- What is ready next.
- What has been completed.

The roadmap should change only when the product direction changes. Individual implementation work belongs in GitHub issues and pull requests.

Issue and pull request numbers written before 2026-12-04, such as #297 and #303, are from the earlier Gitea tracker, not GitHub; [GitHub issue #3](https://github.com/ZayinSoftware/Ekklesia/issues/3) maps the issues that moved.

---

# 2. GitHub project structure

Create one **organization-level** GitHub Project:

> **Ekklesia 1.0**

This project should span the platform repository, Signage, and future first-party module repositories.

## Board columns

Use status for columns rather than roadmap stages:

1. **Inbox**
2. **Ready**
3. **In Progress**
4. **Review / PR**
5. **Blocked**
6. **Done**

## Stage labels

Use exactly one `stage/` label per issue, with the same label set in every first-party repository:

- `stage/0-signage`
- `stage/1-ux-platform`
- `stage/2-data-security`
- `stage/2.5-installer-bootstrap` (covers both 2.5a and 2.5b)
- `stage/2.6-operations-production` (proposed with #303)
- `stage/3-azure`
- `stage/4-people`
- `stage/5-scheduling`
- `stage/6-media-podcast`
- `stage/7-calendar-events`
- `stage/8-chat-groups`
- `stage/9-website-builder`
- `stage/10-mobile-notifications`
- `stage/10a-checkin-parent-call`
- `stage/11-media-infrastructure`
- `stage/11a-text-messaging`
- `stage/12-cutover`
- `stage/classroom`
- `stage/later`

Additional useful scoped labels:

### Type
- `type/bug`
- `type/feature`
- `type/design`
- `type/architecture`
- `type/security`
- `type/docs`
- `type/infrastructure`
- `type/testing`

### Area
- `area/dashboard`
- `area/settings`
- `area/module-system`
- `area/displays`
- `area/auth`
- `area/permissions`
- `area/storage`
- `area/api`
- `area/mobile`
- `area/website`
- `area/media`
- `area/classroom`
- `area/ci`

### Priority
- `priority/blocker`
- `priority/high`
- `priority/normal`
- `priority/low`

## Stage gate issues

Create one tracking issue for every roadmap stage. A stage gate issue contains:

- Stage goal.
- Required deliverables.
- Links to child issues/PRs.
- Exit checklist.
- Decisions made during the stage.
- Deferred follow-ups.

The stage gate issue closes only when the exit criteria in this roadmap are satisfied.

---

# 3. Product-wide rules

## 3.1 Branding

There must be no hard-coded Ekklesia branding in normal user-facing UI.

All visible product identity comes from instance branding configuration, including:

- Product/app name.
- Church name.
- Logos.
- Colors.
- Email presentation.
- Login/onboarding wording where branding is shown.
- Mobile application branding.
- Public website branding.

Internal package names, repository names, diagnostics, and developer tooling may use Ekklesia terminology.

Normal user-facing language should prefer neutral wording such as:

- **Settings**
- **Your account**
- **Notifications**
- **Platform services**
- **Displays**

rather than phrases such as “Ekklesia Settings” or “Ekklesia account.”

## 3.2 Responsive administration

The Dashboard is not desktop-only.

Every administrative screen must be designed for:

- Phone.
- Tablet.
- Desktop.

Responsive does not mean every device gets an identical layout. Complex workflows may be more efficient on desktop, but normal administration must remain usable on a phone.

Examples of workflows that should work well from a phone:

- Create or edit a calendar event.
- Change an announcement.
- Replace a volunteer assignment.
- Check a display's status.
- Approve or revoke access.
- Review a notification.
- Perform common module management tasks.

Repeatedly-used mobile Dashboard workflows may later become native staff actions in the member app. DESIGN §19.4 names the first ones, and Stage 10 builds them.

## 3.3 Shared resources belong to the platform

Modules must not independently recreate global resources.

| Shared resource | Owner |
|---|---|
| Displays/devices | Platform |
| Accounts/identity | Platform |
| Roles and authorization framework | Platform |
| Branding | Platform |
| Mail delivery | Platform |
| Push delivery | Platform |
| Text message delivery | Platform |
| Storage providers | Platform |
| Module installation/lifecycle | Platform |

Modules consume these resources.

Platform account records are intentionally minimal. Core owns the login identity and authentication/security state, including:

- Name.
- Email.
- Password/authentication and sessions.
- Email verification and account recovery.
- Roles/permissions and account preferences.

Phone numbers, addresses, multiple contact emails, households, relationships, imported directory data, and other real-world profile information belong to the People module rather than Core.

Examples:

- Signage assigns content to a platform-owned display.
- Scheduling references People records through approved public contracts rather than treating login accounts as volunteers.
- Modules request mail delivery through the platform instead of configuring SMTP themselves.
- Modules send text messages through the platform instead of connecting to a texting provider themselves.

### Delivery providers are modules

Decided by the maintainer on 2026-12-20. The platform owns each delivery channel's contract, such as `email.send` for email and `sms.send` for text messages. The channels share most of their shape, but each keeps its own contract. A feature module calls the contract, and the platform passes the message to the provider module the church installed, for example a Google SMTP relay module or a Twilio module. A church installs only the providers it uses. A provider module reaches its service as a **Direct external connection** (§3.5).

- When no provider is installed for a channel, the call fails with a clear error code.
- The platform keeps what must outlast a change of provider, such as who has opted out of texts.
- Core keeps its built-in plain SMTP for now, so sign-in, invitation and password-reset email keep working. Once an SMTP provider module exists, plain SMTP moves out of Core into it. *(2026-12-27: account email may not depend on a module, so whether it still moves is open; ADR 0148, proposed.)*
- Password resets must not depend on a provider. The owner can already reset their own password at the server's terminal (ADR 0117). For everyone else, the ADR adds a way that works with no email or text provider installed, for example a one-time reset that an administrator hands to the person.
- The contract gets an ADR, amending ADR 0037, before it is built.

### Communications belong to Ekklesia, delivery to a provider

Decided by the maintainer on 2026-12-27. What it means for the people who use it is in DESIGN §18A. How it would be built is proposed in ADRs [0148](../architecture/decisions/0148-messages-are-delivered-through-core-routes.md), [0149](../architecture/decisions/0149-a-module-secret-can-be-typed-in-settings.md), [0150](../architecture/decisions/0150-what-a-message-is-for-decides-how-it-may-be-sent.md), and [0151](../architecture/decisions/0151-people-checks-a-contact-number-and-it-is-never-a-sign-in.md), which are not accepted yet.

- Ekklesia owns how messages are written, designed, personalized, addressed, scheduled, sent, and followed up. Providers are replaceable delivery infrastructure.
- **Church-wide email is part of 1.0** (§24). It replaces what the pilot church uses Subsplash's communications for.
- **A first-party Communications module** is where staff write and send. Its first version is developed beside Roster, and the monthly schedule email is its first acceptance scenario (§10). Each is developed and released on its own: Roster doesn't wait for the email designer.
- **The platform owns** delivery routes, approved senders, the choice of provider, limits and spending, the storage of credentials, and whether a provider is ready. **A provider module owns** its own settings page, its guided connection, and what its service needs. Both are reached from Settings.
- **Providers.** Twilio SendGrid is the first email API to be connected. Plain SMTP and the guided Google connection ([#301](https://github.com/ZayinSoftware/Ekklesia/issues/301)) stay. No church has to subscribe to a provider to send email. A provider is built when a church needs it, not to complete a list (PRINCIPLES §18).
- **Account email** (verification, invitations, password resets) has a route of its own, which the church sets up and which depends on no module.
- Ekklesia sets no email allowance. Provider quotas, the limits an administrator sets, and abuse prevention still apply. No limit set for church email stops account email. Ekklesia can't promise that for a provider that both share, so account email has a fallback of its own, and recovery that needs no email stays (ADRs 0117 and 0148 §8). A message held back past its time is reported as not sent, never sent late.
- **Nothing is sent by itself** unless the church switched that on for that kind of message. Publishing a schedule prepares a draft.
- Texts stay in Stage 11A (§17A), and 1.0 doesn't require them.

This moves no stage, starts no work, and blocks no release before 1.0.

## 3.4 Module ownership

Modules own their domain data and domain behavior.

| Module | Owns |
|---|---|
| Signage | Channels, timelines, signage assignments, playback rules |
| People | Person records, contact/profile data, multiple emails/primary email, households, relationships, teams and who is on them, imports, account linking, duplicate/merge state |
| Scheduling | Positions, availability, assignments, roster presentation, for the teams that People keeps |
| Media | Sermons, episodes, metadata, audio/video media records |
| Calendar / Events | Events, recurrence, registrations |
| Groups | Groups, memberships, leadership |
| Chat | Conversations, encrypted message state, chat workflows |
| Check-In | Attendance/check-in sessions, labels, check-in/out state |
| Classroom | Classroom-specific workflows and classroom-agent integration; exact domain boundary remains to be re-confirmed |
| Production | Operational AV: video slots, uploads, and playback; audio routing, virtual sinks, and presets; projectors and room equipment; scenes and coordinated operations; later recording and livestream control (Stage 2.6, #303) |

A module may reference another module only through approved public capabilities/contracts. It must not directly import or reach into another module's internal data.

Production, Signage, and Media have deliberately separate domains: **Production** controls presentation and production equipment, **Signage** controls scheduled display content, and **Media** manages sermons, recordings, podcasts, and published media.

## 3.5 Module installation permissions

A module installation must clearly distinguish between:

### Uses platform services

Examples:

- Read basic people data.
- Send email.
- Send push notifications.
- Store files.
- Run scheduled jobs.
- Use displays.

### Direct external connections

This means the module itself connects directly to a service outside the installation.

Examples:

- YouTube API.
- Facebook/Meta API.
- Stripe API.
- Twilio.
- A vendor-specific API.

Do not call this “outbound networking” in normal UI.

The installation screen must explain requested access before activation. If the administrator declines, the staged installation is deleted and the module is not activated.

---

# 4. Stage 0 — Signage production

**Status:** Complete

## Goal

Finish the Signage pilot and prove the first real module in sustained production use.

## Required work

- Resolve known display/runtime reliability defects.
- Resolve display remount/reconnect behavior.
- Finish device lifecycle work.
- Complete offline behavior and offline lease design.
- Eliminate stale/test display records.
- Complete kiosk deployment documentation.
- Confirm unattended recovery after browser restart, machine restart, API restart, network outage, and temporary storage outage.
- Confirm pairing credentials persist correctly.
- Confirm revoked displays return to pairing.
- Confirm cached signage remains useful during connectivity failures.
- Remove obsolete/fallback workflows only after Signage is proven.

## Important limitation

The current Signage display-management UX is **not** the final platform pattern.

Pairing and global display identity will move to platform Settings in Stage 1.

## Exit criteria

- Signage is dependable for normal weekly use at the pilot church.
- No known blocker can strand the display without a documented recovery path.
- Kiosk setup can be reproduced from documentation.
- Known Stage 1 UX/design debt is documented rather than patched ad hoc.

---

# 5. Stage 1 — Dashboard, UX, Settings, and Platform Management Foundation

**Status:** Foundation implemented; remaining acceptance criteria pending (see *Exit criteria*).

## Goal

Design the system once so every later module follows the same interaction patterns instead of inventing its own UI and administration model.

## 5.1 Visual and interaction system

Define the canonical Dashboard design language:

- Typography.
- Spacing.
- Sizing.
- Color/token usage.
- Icons.
- Buttons.
- Form controls.
- Validation.
- Cards.
- Lists.
- Tables.
- Search.
- Filtering.
- Tabs.
- Breadcrumbs.
- Page headers.
- Primary/secondary actions.
- Modals.
- Drawers.
- Toasts.
- Confirmation flows.
- Destructive actions.
- Empty states.
- Loading states.
- Skeleton states.
- Error states.
- Offline states.
- Permission-denied states.
- Success states.
- Help/context presentation.

Create reusable components in the platform UI package rather than repeatedly recreating them in modules.

## 5.2 Responsive shell

Rework the Dashboard shell to behave intentionally across phone, tablet, and desktop.

Define:

- Desktop navigation.
- Mobile navigation.
- Tablet behavior.
- Module navigation.
- Settings navigation.
- Detail/edit flows on small screens.
- Responsive tables/list alternatives.
- Sticky/floating actions where appropriate.
- Touch targets.
- Keyboard navigation.
- Accessibility expectations.

A module that conforms to the UI system should receive good responsive behavior without creating its own independent design language.

## 5.3 Settings architecture

Create a first-class Settings area owned by the platform.

Initial settings categories should include room for:

- Branding.
- Users/accounts.
- Roles/permissions.
- Displays/devices.
- Discover for module lifecycle.
- Email.
- Notifications.
- Storage.
- Security.
- Instance/system information.

The canonical module-management structure is:

- `/settings/discover` — discover/install modules.
- `/settings/discover/installed` — inspect, manage and update installed modules.
- `/settings/<module-id>` — that module's own configuration.

There is no normal `/settings/modules` route. User-facing module lifecycle belongs under **Discover**. There is no separate Updates page: a module is updated where it is listed, and the platform's own update is in Settings → System ([ADR 0127](../architecture/decisions/0127-installed-modules-and-their-updates-are-one-page.md)).

Not every category needs full functionality immediately, but the navigation and ownership model should be established.

## 5.4 Global displays and devices

Move display identity and pairing out of Signage-specific administration.

### Desired ownership

The platform owns a display record such as:

- Stable display ID.
- User-visible name.
- Optional location/description.
- Pairing state.
- Credential state.
- Online/offline state.
- Last seen.
- Device/browser information where appropriate.
- Modules currently using the display.

A module must not invent a second name for the same physical display.

### Desired pairing flow

From Signage:

> No displays are available.  
> Set up a display before assigning signage content.  
> **Set up a display →**

The link opens:

> **Settings → Devices → Add device**

The administrator:

1. Gives the display its global name.
2. Enters the pairing code shown on the physical display.
3. Approves pairing.
4. Returns to Signage.
5. Selects the already-existing display.
6. Assigns Signage content to it.

Later modules that use displays follow the same flow and see the same display names.

*Extended by Stage 2.6 (#297, #303):* **Settings → Devices** extends this platform-owned device model to computers and the on-site node. Core owns device identity, pairing and approval, credentials and revocation, rooms and naming, health and reported capabilities, desired and applied settings, and, when implemented, software-update infrastructure. Modules own their domain role behaviour and settings, and reach devices only through an approved platform service. The design needs a new accepted ADR before implementation.

## 5.5 Repository-based module installer

The first module installer does **not** require a Marketplace.

*Updated 2026-12-26 ([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)):* the first version lists our own modules in Discover instead of taking a pasted address. The owner picks one. Installing from a pasted repository address comes when modules from other people are supported, and extends the same installer.

First version:

> **Settings → Discover → a module → Install**

Later:

> **Settings → Discover → Install from repository → Paste repository URL**

### Inspection phase

Before executing module code:

- Validate that the repository is a supported module source.
- Find supported release tags.
- Select a stable release rather than arbitrary `main`.
- Inspect module metadata/manifest.
- Validate module ID and version.
- Validate platform/SDK compatibility.
- Validate declared dependencies.
- Validate required artifacts.
- Inspect migrations.
- Inspect requested platform services.
- Inspect direct external connections.
- Verify package integrity/signature mechanism once defined.

The module remains staged and inactive.

### Approval phase

Show a human-readable installation summary.

Example:

> **Roster 0.3.1**
>
> **Uses platform services**
> - Read basic people and household information
> - Send email
> - Send push notifications
> - Run scheduled jobs
>
> **Direct external connections**
> - None
>
> **Database**
> - Adds 3 module migrations

Actions:

- Cancel.
- Install.

Declining/canceling removes the staged module.

### Activation phase

After approval:

- Stage migration plan.
- Apply migrations safely.
- Add the module to the installed-module set.
- Activate the new module version.
- Verify health.
- Expose the module in Dashboard navigation.
- Preserve rollback information.

The administrator should be able to use the module immediately after successful activation.

## 5.6 Module updates

**Settings → Discover → Installed** shows each installed module's update on its card, with its own **Update** action. The update's review shows:

- Installed version.
- Available version.
- Compatibility.
- Health/status.
- Requested service changes.
- New direct external connections.
- Migration count/summary.
- Release notes/source link.

Updates that request additional access must explicitly call out the new access before approval.

The platform's own update is shown in Settings → System, beside its version, and a managed device's on that device's own page ([ADR 0127](../architecture/decisions/0127-installed-modules-and-their-updates-are-one-page.md)).

*Updated 2026-12-28 ([ADR 0152](../architecture/decisions/0152-the-platform-is-updated-from-the-dashboard.md)):* the owner also starts the platform's own update there, **Now** or **Tonight**. The server prepares it while everyone keeps working, makes a backup first, and checks the new version before anyone can use it. An update that fails until then brings the old version back by itself; once it is decided, it only goes forward. While the Dashboard is away, a page at the same address says how far it is. The terminal keeps working, with the same steps.

*Updated 2026-12-30 ([ADR 0176](../architecture/decisions/0176-an-update-brings-the-modules-along.md)):* the platform's update brings the modules along, as one change: **Update all**. A module never blocks it. Where one has no version for the new release yet, the page advises to wait, and an owner can update without it until it has one.

Automatic updates are deferred until update/rollback behavior is proven.

This deferral covers **modules** and the **platform**: a planned update is one update the owner approved, not permission for the next. Software on **managed devices** (classroom computers, players, and other on-site agents) keeps a channel-based automatic update model (#297, decision 4), as Classroom already uses, subject to: independently signed releases, whose release-authoring signing key neither the on-site node nor Ekklesia holds; Preview and Stable channels; installation outside services and active device use; verified rollback; administrator approval of new access requirements; and no arbitrary remote command execution. These are requirements for a future implementation, not a scheduled task.

*Owner's addition, 2026-11-29 (#303):* administrators can adjust updates **per computer**: the update timing (days and times), still never during services or active use; the channel, **Stable or Preview** (release or pre-release); and **rollback** to the previously installed version, which stays installed for that purpose, as one deliberate action. Each computer shows its version, channel, update timing, and last result. Also, confirmed by the owner: room or group defaults; holding updates until a date, or pinning the current version; and an update history on each computer. **Switching back to Stable:** a computer that went onto Preview by mistake can be switched to Stable and return to Stable's version, even when that is older, but only behind a safeguard. Each release declares the oldest version a computer may safely return to from it: a small fix that leaves stored data and settings readable allows it; a release that changes too much, such as Classroom 0.3.0, does not. When a return is not safe, the computer stays where it is, says why, and waits for a Stable release that supersedes it (a fix forward). The same rule protects rollback. The exact safeguard is for the device-updates design.

*Updated 2026-12-31 ([ADR 0178](../architecture/decisions/0178-one-devices-install-for-every-managed-computer.md)):* that design is decided, and keeps everything above. **One install, Devices, goes on every managed computer,** whatever the computer does. Each release is checked on the computer before any of it runs, the first install included, with the same signed proof as Ekklesia's own releases. A new version goes to one room first, then to a few computers, then to the rest, and one failure stops it. Apps by others, such as Companion or Home Assistant, are tried and approved centrally, and each church decides whether and when it gets a version. A church can also let Devices update Docker containers it already runs, once somebody allows that on the computer itself.

## 5.7 No full API shutdown for normal module installation

Installing or updating a module must not require the administrator to manually stop the entire API.

The architecture must define safe activation semantics.

Candidate implementation direction:

- Stage the new module set.
- Validate it.
- Prepare migrations.
- Start a replacement API revision/process/container.
- Health-check it.
- Switch new traffic to the new revision.
- Drain the old revision.
- Stop the old revision after active work has completed/reconnected.

This is a desired behavior, not permission to ignore database compatibility. Migration strategy and rollback rules must be explicitly designed so an old and new API revision cannot corrupt data while overlapping.

A short reconnect of realtime clients may be acceptable. A manual full-service outage to install a normal module is not.

*Updated 2026-12-26 ([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)):* the first version restarts the API by itself, for a moment, and undoes a change that fails. Two API revisions can't run side by side yet, so switching traffic between them stays the direction for later.

## 5.8 Signage becomes the reference module

Refactor Signage to demonstrate the final module UX rules:

- Uses shared Dashboard components.
- Responsive.
- Uses platform-owned displays.
- Links into Settings instead of recreating global settings.
- Uses global display names.
- Has proper empty/loading/error/offline states.
- Installs through the module installer.
- Updates through the module manager.
- Does not require a manual API shutdown.

## Exit criteria

- A responsive Dashboard design system exists.
- Settings is a real platform surface.
- Displays are globally owned and paired in Settings.
- Signage consumes displays instead of owning pairing identity.
- A repository URL can be inspected and staged as a module.
- Requested access is understandable to a non-developer administrator.
- Approved modules can be installed without a manual full API shutdown.
- Signage follows the same UI/installation rules future modules will follow.
- User-facing product branding is configurable and not hard-coded.

### Progress against the exit criteria

*Recorded 2026-12-05.* The maintainer ruled that Stage 1 is not complete. This table records where
each criterion stands; it removes or changes no requirement above. Work already in Stage 2.5a stays
there, and nothing here interrupts it. **Owner** is the repository that implements the remaining work.

| Exit criterion | State | What remains | Owner | Intended stage |
| --- | --- | --- | --- | --- |
| A responsive Dashboard design system exists | Met | — | — | — |
| Settings is a real platform surface | Partly met: Settings, its hierarchy, Devices, Navigation, Accounts and Roles & Access exist ([ADR 0061](../architecture/decisions/0061-settings-hierarchy-and-module-settings-routes.md)), and so does Branding, with the church's name since General joined it (Stage 2.5a slice S4, [ADR 0102 §9](../architecture/decisions/0102-stage-2-5a-installation-and-operational-setup.md); [ADR 0129](../architecture/decisions/0129-settings-general-joins-branding.md)) and Email (slice S5, [ADR 0107](../architecture/decisions/0107-dashboard-mail-settings.md)); Settings → System shows the version, the modules, and whether backups and certificates are fine ([ADR 0130](../architecture/decisions/0130-settings-system-reads-the-installation-report.md)) | The rest of Settings → System, with the platform's own update ([ADR 0152](../architecture/decisions/0152-the-platform-is-updated-from-the-dashboard.md)), and Discover's Installed page with module updates ([ADR 0127](../architecture/decisions/0127-installed-modules-and-their-updates-are-one-page.md)) | Core | Stage 1 completion milestone, in Track A (below) |
| Displays are globally owned and paired in Settings | Met: Settings → Devices and `/display/setup` ([ADR 0065](../architecture/decisions/0065-display-setup-phone-forms-and-drawer-scroll-lock.md), [ADR 0138](../architecture/decisions/0138-devices-rooms-and-managed-computers.md)) | — | — | — |
| Signage consumes displays instead of owning pairing identity | Partly met: pairing is in Settings → Devices, but Signage keeps its own roster and labels | Modules can read a display's platform identity and name ([#12](https://github.com/ZayinSoftware/Ekklesia/issues/12)) | Core | A shared Core capability for Track B's Signage work, delivered in a Core release first (§23) |
| | | Signage selects existing platform displays and stops naming its own | Signage | Track B, Signage, once Core 0.2.12 is published (§23) |
| A repository URL can be inspected and staged as a module | Not met: modules install from a pinned first-party catalog through the installer, and the Dashboard installer is deferred ([ADR 0102 §8](../architecture/decisions/0102-stage-2-5a-installation-and-operational-setup.md)) | The installer's own inspection and staging come first, from a list of our modules (§5.5, [ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)); a pasted address later | Core | Stage 1 completion milestone, in Track A; the pasted address when modules from other people are supported |
| Requested access is understandable to a non-developer administrator | Not met: there is no approval step without the installer | The approval summary (§5.5) and update review (§5.6) | Core | Stage 1 completion milestone, in Track A |
| Approved modules can be installed without a manual full API shutdown | Not met: changing modules is a controlled restart ([ADR 0048](../architecture/decisions/0048-generic-image-and-installed-module-storage.md)) | Safe activation: a short restart that happens by itself (§5.7, [ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)) | Core | Stage 1 completion milestone, in Track A |
| Signage follows the same UI/installation rules future modules will follow | Partly met: Signage uses the shared UI packages and the module navigation contract, and is responsive | Platform displays (above); installing and updating through the Dashboard installer and module manager | Signage | Track B, Signage, for displays; acceptance against the installer is part of the Stage 1 completion milestone, in Track A, coordinated with Track B |
| User-facing product branding is configurable and not hard-coded | Met: no shell screen names the product, and the owner sets the church's name, logo and sidebar choice in Settings at run time, shown on sign-in, in the sidebar, the tab title and the pairing screen (Stage 2.5a slice S4; [ADR 0046](../architecture/decisions/0046-installation-owned-branding.md)) | — (colours and theme editing, and the mobile app's and public website's branding in §3.1, come with those features; [ADR 0102 §9](../architecture/decisions/0102-stage-2-5a-installation-and-operational-setup.md) keeps theme editing out of 2.5a) | — | — |

### Stage 1 completion milestone

*Decided by the maintainer, 2026-12-05; moved up on 2026-12-26 ([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)).*
The remaining Dashboard module installer work is one milestone of Stage 1, not a new numbered stage. It
runs **next in Track A, before Stage 2 resumes at M4** (§23). Its scope:

- Repository-based module discovery, inspection and staging (§5.5).
- Human-readable access approval and update review (§5.5, §5.6).
- Safe installation, activation, updates and rollback (§5.5–§5.7).
- Settings → Discover → Installed, with each module's update on its card ([ADR 0127](../architecture/decisions/0127-installed-modules-and-their-updates-are-one-page.md)).
- The rest of Settings → System, with the platform's own update beside its version. Its first,
  read-only page came before 0.2.11 (the maintainer's decision of 2026-12-20,
  [ADR 0130](../architecture/decisions/0130-settings-system-reads-the-installation-report.md)).
- Signage's acceptance against the completed module installation lifecycle, coordinated with Track B.

It reuses Core's verified release, artifact-validation and migration infrastructure. All existing
0.3.0 gates are unchanged. The platform's own update in Settings → System comes after the module
installer, in release 0.2.15 (the maintainer's decision of 2026-12-28,
[ADR 0152](../architecture/decisions/0152-the-platform-is-updated-from-the-dashboard.md)). A database user for each
module comes before it in the same release, and Windowlight follows in 0.2.16. Before 0.2.15 is
published, the owner updates between two test versions on a real server, with one update that is made to
fail.

---

# 6. Stage 2 — Data, Identity, Authorization, and Security Foundations

## Goal

Finish the platform-owned account, authorization, and security foundations before People and other modules begin storing real member data.

Stage 2 must **not** become a partial People implementation. Core owns login accounts and shared security infrastructure; the People module owns real-world person/profile data.

## Required architecture

### Minimal Core account model

A Core account is a login identity, not the church's full record of a human.

Core account data is intentionally limited to:

- Name.
- Email.
- Password/authentication state.
- Sessions.
- Email verification.
- Password/account recovery.
- Account status.
- Roles/permissions.
- Account preferences.

Phone numbers, addresses, multiple contact emails, households, relationships, directory imports, person matching, person merges, and other real-world profile data are explicitly deferred to the People module.

### Invitations

Build the invitation flow before opening normal public self-registration.

Invitations must support:

- Cryptographically strong, single-use invite tokens.
- Expiration.
- Revocation/replacement.
- Email delivery through platform mail.
- Existing-account handling without creating duplicates.
- Optional initial role/grant assignment.
- Audit of privileged invitation and acceptance actions.

An invitation may grant elevated access, but the recipient must still create or use their own account credentials. Administrators do not create and distribute another person's password.

### Public self-registration

Public self-registration is an intentional product requirement because the member-facing church app is public.

Core must support an email-first account-creation flow:

1. User supplies an email address.
2. Core verifies control of that email.
3. User completes the Core account setup and creates their own password.
4. A normal public account receives only the baseline public/authenticated permissions.
5. Elevated roles/permissions require an invitation or later administrative grant.

When the People module is installed, it may extend this flow after Core email verification so the verified account can safely claim or create a Person record. The detailed matching/profile workflow belongs to Stage 4 rather than Core.

Social sign-in must link to an existing account rather than silently creating duplicate identities.

### Roles and permissions

Add the role model needed by real church operations, including:

- Roles.
- Role expiry.
- Direct grants where needed.
- Scoped permissions.
- Module-defined permissions.
- Clear owner/admin distinction.
- Permission dependency handling.
- Effective-access calculation.
- Audit trail.

### Owner vs content access

Running the installation must not automatically mean an owner can read protected ministry content.

Define the distinction between:

- System administration.
- Content/data access.
- Explicit delegated ministry access.
- Emergency/break-glass access.

### Protection tiers

Classify data by protection requirements such as:

- Public.
- Normal internal.
- Sensitive.
- Highly sensitive/safeguarding.

Modules consume the shared classification/security contracts rather than inventing incompatible protection models.

### Encryption and keying infrastructure

Define the platform mechanisms modules can use for:

- Field-level encryption where required.
- Key ownership and rotation.
- Deletion-key/crypto-shredding patterns.
- Backup implications.
- Secrets handling.

Person-specific encryption/deletion behavior is implemented by People when Person records exist; Core should provide the secure primitives/contracts without owning Person data.

Nonpublic personal information is encrypted by default (ADR 0081), apart from a named, risk-assessed set of identity fields that sign-in must read in clear. Stage 2 builds and tests the encryption, key, and deletion infrastructure; it is not turned on in production until Stage 2.5 provides key recovery and backups.

### Deletion, retention, and legal-hold contracts

Define the shared distinction between:

- Archive/deactivation.
- User-requested deletion.
- Administrative deletion.
- Crypto-shredding.
- Legal hold.
- Later giving/tax retention requirements.

Domain-specific retention behavior remains with the module that owns the data.

### Audit

Security-sensitive platform actions must be audit logged, including authentication/security changes, invitations, role/grant changes, and break-glass access.

### Governance & Recovery

*Product decision, 2026-11-26.* The church owns its information and infrastructure, not its pastor, administrator, IT operator, or whoever installed Ekklesia. Single-operator administration is supported; unilateral control over protected governance operations is not.

*Approved, 2026-12-30* ([ADR 0162](../architecture/decisions/0162-governance-protects-the-church.md)): governance protects the church, and permissions let people serve it. Two keyholders agree to what changes who the church is, who controls it, or what protects it, and to destroying beyond a limit that grows with the church. Everyday work, people's contact details, rosters and ordinary permissions included, needs a permission and never a keyholder.

- **Protected Accounts**, such as senior pastors, executive leadership, and board members. Protection is independent of roles and permissions and grants no authority or content access. No ordinary administrator can alone deactivate, delete, strip the protected authority of, or remove the protection of one, directly or indirectly. Protection is not immunity: retirement, resignation, dismissal, and succession remain possible, and a person may relinquish their own authority within safeguards.
- **Two-person authorization:** 2-of-N independently designated keyholders (at least two; three or more recommended), two distinct people per protected operation, keyholder authority separate from administration. The protection system protects itself.
- **Governance credentials:** device passkeys and FIDO2/WebAuthn security keys, mixed, manufacturer-independent, with no required purchase or external service. Approvals are fresh, bound to the exact operation, time-limited, replay-proof, independently audited, and verified again at execution.
- **Administrative recovery** by two keyholders, never reaching protected content or keys; the host-level recovery of ADR 0077 remains for exceptional cases, never as an ordinary bypass.
- **Secure administrative execution:** an isolated privileged boundary; the shared runtime gains no unrestricted authority over Account status, governance, recovery, or approvals. Ordinary authorized deactivation and reactivation eventually happen in Settings through it.
- **Settings → Keyholders**, concise by default, shows whether the church could put a loss right today (*Ready*, *Needs attention*, *Not ready*), with notifications to keyholders.

These safeguards are in place before the transitional platform-owner model is retired. The sequence in the Stage 2 implementation plan (D7: the design and ADR in task 21a before administrative recovery, then tasks 26a–26c, and governance readiness in the cutover, 27a and 27b) is accepted for planning (2026-11-26). Its architecture is ADR 0162.

### Password security policy

*Product decision, 2026-11-26.* A mandatory Core policy, enforced on the server on every path that sets or changes a password:

- A bundled, versioned common-password blocklist that works fully offline.
- Rejection of installation-specific predictable passwords (the church's name, its domain, the Account's name and email).
- Privacy-preserving compromised-password checking (k-anonymity, or a local equivalent), never required for the policy to work.
- Longer passwords and passphrases (at least 15 characters for new password-only credentials, subject to the policy design), no composition rules or routine rotation, and full support for password managers.
- Existing Accounts keep working: no forced resets, deactivation, or session loss because of the policy or a list update.

*Sequenced 2026-11-26:* the policy is task 24a of the Stage 2 implementation plan, before administrative recovery (task 25), initial administrator enrollment, and the governance workflows, which would otherwise add password-setting paths under the old rule. Every later password-setting workflow (recovery, enrollment, invitations, registration, the installer and first-run setup) uses the shared policy from its first implementation. The policy's details are decided by its ADR (D8).

*Complete 2026-11-30:* task 24a is done. Its ADR (Core ADR 0101) and its three implementation pull requests are merged: the policy on every current password path, the bundled offline common-password list, and the optional compromised-password check, which is off unless the operator turns it on. The Stage 2.5a installer must ask the operator whether to turn that check on.

### Two-step sign-in

*Product decision, 2026-12-20 (#309; Core ADR 0131, accepted 2026-12-29).* Any Account can turn on two-step sign-in, with an authenticator-app code or a passkey, and one-time recovery codes for a lost device. It never uses email or text-message codes, so it works whether or not a church installs an email or text provider module (#301, #307).

- While an Account has two-step on, its password needs only 8 characters instead of 15. Every other password check still applies.
- A password shorter than 15 characters never protects an Account on its own: turning two-step off with one needs a new, longer password.
- No sign-in method, such as a later Google or Apple sign-in, skips the second step.
- *Added 2026-12-29 ([ADR 0161](../architecture/decisions/0161-when-the-dashboard-may-have-a-public-address.md), [ADR 0165](../architecture/decisions/0165-the-sign-in-is-asked-for-again-before-critical-changes.md)):* authenticator-app and recovery codes come first, in 0.2.16. The platform owner needs them before the Dashboard can have a public address. Before a module or the platform is installed or updated, and before other changes to who gets in, the person signed in is asked again: for the app's six digits, or for the password without two-step sign-in.
- Passkeys need the installation's domain name, so an address-only trial offers app codes only.

It is built in Stage 2, Track A, after 0.2.11 (task 26d of the Stage 2 implementation plan), before invitations and registration, and before People stores member data.

## Implementation

The architecture is decided in ADRs 0074–0081. The order of implementation, its milestones, and its release gates are in the [Stage 2 implementation plan](../development/stage-2-implementation-plan.md), tracked by the Stage 2 gate issue.

### Planned interruption after M3 (#303, approved 2026-11-29)

Milestones M0–M3 are complete. Stage 2 **pauses before task 20** while Stage 2.5a and Stage 2.6 bring Ekklesia into real operational use at the church, then **resumes at M4** and completes M4–M9. No Stage 2 requirement is removed, weakened, or abandoned. Task 24a (the password security policy) is the one Stage 2 task moved forward, into Stage 2.5a; it needed only tasks 8 and 9, and it is complete (2026-11-30), before task 25. The 0.3.0 foundation release remains gated on Stage 2, Stage 2.5 (both parts), and the Signage compatibility requirements.

*Updated 2026-12-01 (parallel tracks, §23):* once Stage 2.5a is complete and released, the rest of Stage 2 resumes at M4 as **Track A**, in parallel with **Track B**'s operational modules and supporting infrastructure, instead of waiting for Stage 2.6 to finish. *Updated 2026-12-25 (§23):* Track B starts earlier, once Core 0.2.11 is published. *Updated 2026-12-26 (§23):* 0.2.11 was never published, so that is 0.2.12, a pre-release, and Core's encryption tasks 50, 51 and 53 start with it, ahead of the rest of Track A. *Updated 2026-12-28 (§23, [ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)):* the rest of Track A no longer waits for Stage 2.5a. Which release carries which task, up to 0.3.0, is in the [Stage 2 implementation plan](../development/stage-2-implementation-plan.md#the-releases-up-to-030). The privacy work of [ADR 0154](../architecture/decisions/0154-privacy-is-a-property-of-the-platform.md) and the ADRs that follow it is part of Stage 2 too.

## Exit criteria

- Core accounts remain minimal and do not duplicate the future People profile model.
- Invitation-based account creation works and can grant approved elevated access.
- Public email-verified self-registration works with baseline permissions only.
- A stable extension/linking contract exists for People to participate in registration later.
- Roles/expiry/direct grants and effective authorization exist.
- Protected Accounts and two-person (2-of-N keyholder) authorization protect governance operations, through a secure administrative execution boundary, before the platform-owner model is retired.
- One server-side password security policy applies on every password path, offline, without disturbing existing Accounts.
- Two-step sign-in, with authenticator-app codes, passkeys, and recovery codes, is available to every Account, and no password shorter than 15 characters protects an Account on its own.
- Owner/content-access boundaries are defined.
- Protection/encryption/deletion infrastructure is accepted.
- Later modules have stable authorization/security contracts without depending on Core-owned Person data.

---

# 7. Stage 2.5 — Installer and Bootstrap

## Goal

Make a fresh Ekklesia installation reproducible and simple enough that normal setup does not require manually assembling environment variables, database commands, or one-off shell procedures.

This stage closes the gap between a developer-built platform and a supportable installation before production cloud deployment begins.

## Split into 2.5a and 2.5b (#303, approved 2026-11-29)

Stage 2.5 is carried out in two parts around the Stage 2 interruption:

- **Stage 2.5a — Installation and operational setup** runs **now**, after Stage 2's M3. It produces a supported, repeatable installation for a single-human operational instance (Stage 2.6).
- **Stage 2.5b — Governance establishment and protected-data activation** runs **as soon as the Stage 2 tasks it builds on are done** *(updated 2026-12-28, [ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md); before, after all of M9)*. It ends in the installation's own activation, and what waits for activation, such as invitations and public registration, comes after it.

Every requirement below is marked **[2.5a]**, **[2.5b]**, or **[both]** (basic operational form in 2.5a, protected-data or governance form in 2.5b). Nothing in the original Stage 2.5 is removed. The [Stage 2 implementation plan](../development/stage-2-implementation-plan.md) (§5) records the same assignment against each requirement and its prerequisites.

| Requirement | 2.5a | 2.5b |
| --- | --- | --- |
| Shared password security policy (task 24a, moved forward from Stage 2; **complete**, 2026-11-30) | ● | |
| Installation, dependency checks, directories, secret generation | ● | |
| PostgreSQL and object storage provisioning, keeping all existing TLS requirements | ● | |
| Separate database owner, runtime, and audit-sealer roles (and the backup role) | ● | Recorded as activation prerequisite 5 |
| Explicit, operator-invoked migration execution | ● | |
| Reverse-proxy and TLS configuration (existing Caddy, Cloudflare Tunnel, other) | ● | |
| Service start, health verification, actionable failures, safe re-runs | ● | |
| Initial owner through the **existing trusted host bootstrap** (no browser owner bootstrap) | ● | |
| Church identity, branding, and mail configured in the Dashboard after authentication | ● | |
| Basic operational backups and a verified restore procedure: encrypted, stored off the control server on separate storage that keeps an offsite copy, and restored onto a different machine | ● (operational) | ● (backup inventory, external-backup declarations, erasure verification, restore drills of protected data) |
| Browser administrator enrollment (depends on task 27a) | | ● |
| Governance and keyholder establishment, bootstrap ceremony | | ● |
| Administrative recovery ceremony and recovery codes in the kit | | ● |
| Root key, recovery kit with two recorded copies | | ● |
| Encryption activation, key-set backup, destroyed-key ledger replication | | ● |
| Off-host audit anchors, kept apart from data backups; the audit signing key backed up as its own item (decided 2026-11-30, Core ADR 0102) | ● | |
| Audit signing-key fingerprint in the kit | | ● |
| Storage-encryption check | ● (report) | ● (recorded for activation) |
| Production availability of enrollment and protected-data workflows | | ● |

## Scope

### Bootstrap / installer CLI [2.5a]

Provide a supported installation/bootstrap path that can:

- Check required dependencies and supported versions.
- Create the required directories/volumes.
- Generate secrets without printing or committing them.
- Configure PostgreSQL and required storage.
- Apply the supported migration flow.
- Start the platform services.
- Verify health and report actionable failures.
- Be safe to re-run where practical.
- Keep development and automated test installations in explicitly isolated configurations that cannot weaken production governance or password policy.
- Ask the operator whether to turn on the optional compromised-password check (Have I Been Pwned's range API, or a local range server), off unless the operator chooses it, and apply the password policy to every password it sets (task 24a, Core ADR 0101 §6).

*Progress, 2026-12-02 (Core ADR 0102):* the installer's first slice, **S1, is complete**. Both of its pull requests merged with `main`'s CI passing:
- S1a, the read-only database role backups run as (Core PR #334);
- S1b, the installer itself (Core PR #336).

`deploy/ekklesia-install` installs a named instance from a checkout, as a development build only, with:
- separate database roles, the backup role included, on a dedicated and isolated cluster;
- no network password for the superuser;
- resource limits on every service.

It re-runs safely, recovers from an interruption at any step, and refuses to discard an installation that has an owner. Its full acceptance suite runs on every pull request as a required check.

*Progress, 2026-12-03:* slice **S2a, release compositions, is complete** (Core PR #341, merged with `main`'s CI passing, run 920). The installer now installs a published release, its tag, release branch and package-train manifest verified against the release server before anything is made, or a development build. Both are built from exactly the commit in a builder with CPU and memory limits. Releases are not independently signed: trust ends at the release server and its TLS (#204). #337 is resolved (Core PR #340).

*Progress, 2026-12-03:* slice **S2b, first use, is complete** (Core PR #344, merged with `main`'s CI passing, run 929), and with it **slice S2, composition and first use**:
- **First modules** are optional. Each is pinned from a reviewed first-party catalog, its digest checked before anything opens it, verified by the image's own verifier, and installed before the first migration plan, with the exact inventory and every installed file verified on each run.
- **The breach-check question** is off by default, and changed only through an explicit `configure` operation.
- **The initial owner** is created after Doctor's required checks, its password from a terminal or standard input. With no password, the owner is pending and the run exits 3.

The interactive prompts are verified in the attended exit proof (S11). **Next is S3, proxy and TLS**, whose brief goes to the maintainer for architectural review first. It treats three Cloudflare capabilities as independent: connecting an existing tunnel, an API-managed dedicated tunnel, and DNS-01 certificates without a tunnel.

*Progress, 2026-12-15 (Core ADR 0102's status names each pull request):*
- **Complete:** slices **S4** (church identity and branding), **S5** (mail in the Dashboard), **S10** (storage encryption), **S6** (backups), **S7** (off-host anchors), **S8** (restore), **S9** (upgrade and rollback) and **S12** (recovery procedures: fencing, rotation, and planned, disaster and compromise recovery). Their real-host runs belong to S11.
- **S3, proxy and TLS, is in progress.** S3a, the networking foundation, is complete: no proxy, an existing proxy, another TLS-terminating proxy, an existing Cloudflare Tunnel, a proxy on another machine, host names of their own, same and split origins, and private mode. So is S3b's first part, the internal certificates' renewal. The managed Caddy proxy with HTTP-01, DNS-01 and a private certificate authority for browsers (Core ADR 0112) is in review, not merged. **S3c**, a dedicated tunnel provisioned through Cloudflare's API (Core ADR 0109), has its first part merged: the API client, its ledger and provisioning, which the installer does not call yet. The rest of S3c is not merged.
- **S11**, the attended exit proof on real machines, comes last.

*Progress, 2026-12-25:* **S11's attended test was run, and the exit proof is not complete.** The results are on #50. Installing, setting up in the Dashboard, backing up, restoring onto a second machine as a proof, and replacing every credential passed. The move to a new server works underneath, but a person following step-by-step help could not finish it (#328).

These checks are still open. Each is due **before the first real church installation goes into use** (Core ADR 0137), and Stage 2.5a is complete only once all of them are met and recorded:
- the move to a second server, carried through to that server's first backup;
- a tunnel the installer makes, against a real Cloudflare account (Core ADR 0123 §7);
- disk encryption confirmed on the server that installation runs on (Core ADR 0102, decision C1);
- backups to that installation's real storage, with each storage protection confirmed;
- an upgrade and a rollback between two published releases;
- recovery after a break-in, carried out by hand;
- a fresh installation of a verified release by someone who follows **only the documentation and the installer**, reaching Doctor's exact `READY` (Core ADR 0102, criterion 1). The test of 2026-12-25 does not count for this: the server, the settings files and most checks were prepared for the maintainer, and it was a development build. Reaching `READY` on an assisted installation doesn't meet it either.

A check that can only be done on that installation's own server is done there, before the church relies on it.

### Domain and reverse-proxy choices [2.5a]

Installation must not assume one networking stack.

Support clear paths for:

- Ekklesia-managed/default reverse-proxy configuration where supported.
- An administrator's existing Caddy setup.
- Cloudflare Tunnel.
- Other externally-managed reverse proxies/TLS termination.

The installer should collect the public origin/domain information Ekklesia needs without forcing a specific DNS or proxy provider.

The command-line installer is the supported installation path for 2.5a. Longer term, it becomes the installation engine behind a browser-based setup experience, for self-hosted and hosted installations alike: see Stage 3, "Future installation experience" (decided 2026-12-03). That is not 2.5a work, and it changes neither 2.5a's scope nor its acceptance criteria.

### First-run setup [both]

**In 2.5a**, the initial owner is created through the existing trusted host bootstrap (ADR 0035: `identity:create-initial-owner`, as the reference deployment documents), under the task 24a password policy, and the church's identity, branding, and mail are configured in the Dashboard after authentication. No browser-based owner bootstrap, temporary Account creation route, shared administrator password, development sign-up, or direct Account insertion is introduced. **In 2.5b**, the browser enrollment and governance items below follow, once their Stage 2 prerequisites exist.

After bootstrap, normal product configuration should move into a browser-based first-run/setup experience where practical, including:

- **[2.5b]** Initial administrator enrollment. There is no permanent owner: the first account receives revocable administrative roles only (ADR 0077). Any password it sets follows the Stage 2 password security policy.
- **[2.5b]** Governance establishment and keyholder enrollment (passkeys or security keys), through a bootstrap ceremony that keeps the first operator from silently establishing permanent unilateral control. A church may have only one technical administrator, but should establish independent governance keyholders.
- **[2.5a]** Church/instance identity and branding basics: the church's name, one logo, and whether either is shown, edited in Settings at run time (Core ADR 0102 §9; ADR 0046, revised).
- **[2.5a]** Mail configuration in the Dashboard, behind a boundary that gives the API no general access to host configuration or secrets, and that nothing writing only the database can redirect (Core ADR 0102 §10).
- **[2.5a]** Required platform service configuration.
- **[2.5a]** Initial module choices/installation where appropriate.

Secrets that should not live in the database may still be provisioned by the installer, but routine setup must not require editing hundreds of environment-variable lines.

### Keys, backups, and recovery [2.5b, with operational backups in 2.5a]

**In 2.5a:** basic operational backups of the database (under the roles, per the database trust-boundaries restore order) and of object storage, and a **verified restore procedure**, designed so 2.5b can add the backup inventory without replacing them. *Owner's direction, 2026-11-29 (#303):* the backups are **encrypted before they leave the machine**, with a key kept off the box; they are **stored off the control server**, on separate storage that keeps an offsite copy; and the restore is proven **onto a different machine** from the one backed up, so a lost control server can be rebuilt. *Designed in Core ADR 0102 (accepted 2026-11-30):* a restic REST backup service, run so the site node and fleet agents can take it over later; unattended backup credentials kept apart from recovery credentials held only off the host; the storage's own protections (deletion protection, redundancy, offsite retention, capacity and monitoring) kept by the installation operator, and reported by Doctor as verified, operator-confirmed, known absent or unverified, with a network-mounted destination reached only over an encrypted transport (Core ADR 0103, accepted 2026-12-01; existing network storage is sufficient for the interim deployment, and S0 gates no remaining slice); a consistent backup before every upgrade; and planned migration, disaster recovery and compromise recovery each defined. Each item below is tagged.

Stage 2 builds encryption, the security audit, and deletion, but leaves turning encryption on to this stage. Before encryption is activated in production, the installation must have:

- **[2.5b]** A generated root key and a printed recovery kit, with at least two separately stored copies recorded (ADR 0081).
- **[2.5a]** Audit checkpoints anchored off the host, kept apart from data backups, and the audit signing key backed up as its own item (ADR 0080; Core ADR 0102, decided 2026-11-30).

  *Progress, 2026-12-02:* slice **S8a**, restore classification, is complete (Core PR #329, merged with `main`'s CI passing). After a restore, an acknowledgement now excuses only the expected loss of the newest records; a restored history that disagrees with the anchors stays a failure, and every limit on what Doctor reads fails closed. Core issue #331, which lifts those limits, must be resolved before the restore slice (S8). *(Resolved 2026-12-07: it is #59 on GitHub, closed by Core PR #123.)*
- **[2.5b]** The audit signing key's fingerprint in the kit.
- **[2.5b]** An encrypted copy of the audit's **entries**, not only their anchors, in at least one place off this server that it can add to and not delete from. One in the building and one outside it are recommended, and a cloud is never required. After 72 hours in which no place has every entry, protected information isn't opened. And a restore drill that brought back entries the backup didn't have. *Added 2026-12-28 at the maintainer's direction; designed in ADR 0155 §11.*
- **[2.5b]** A key-set backup kept apart from data backups, including the destroyed-key ledger.
- **[both]** Backup tooling with an inventory of every backup, a supported restore procedure, and restore drills. 2.5a: operational backups and a verified restore; 2.5b: the inventory, drills, and protected-data restore.
- **[both]** Every change of the whole database reaches the backup storage within seconds, and files right after they are uploaded. "Backed up" is said only when that is proven. Ekklesia keeps working while the storage is away, and says what isn't backed up. *Added 2026-12-30 at the maintainer's direction; designed in ADR 0167.* 0.2.15 to 0.2.17: *Back up now*, the database, files. 2.5b: going back to an earlier moment, and what was taken back is taken back again after every restore.
- **[both]** Ekklesia says when the backup storage is in the same machine as the server, and asks where it can't tell. A copy outside the building can follow every few minutes, in the church's own cloud drive. It is optional, encrypted, and says up to when it goes. *Added 2026-12-31 at the maintainer's direction; designed in ADR 0179.* 0.2.16: the warning. After 0.2.17: the copy.
- **[both]** Separate database roles for the API, migrations, and the audit. 2.5a: the installer provisions them; 2.5b: activation records them.
- **[both]** A check that host storage is encrypted, reported honestly when it cannot be confirmed. 2.5a: reported; 2.5b: recorded for activation.

Activation is a single recorded step that refuses until all of these exist.

### Reproducibility and documentation [both]

- A clean machine can follow the documented supported path.
- Setup has a documented reset/recovery path.
- Production and self-hosted installs use the same supported software behavior rather than separate bespoke applications.

## Foundation version milestone

Stages 1, 2, and 2.5 remain on the **0.2.x** platform release line while their work is being completed.

After all three stages are complete, cut **0.3.0** as the foundation milestone containing the finished Dashboard/platform-management, identity/security, and installer/bootstrap work.

Stage 3 — Azure Production Foundation begins from **0.3.0** and continues on the **0.3.x** line.

## Exit criteria

**Stage 2.5a:**

- A fresh supported installation can be bootstrapped without reconstructing undocumented developer steps.
- Secrets are generated and handled safely.
- Database/storage/migrations are brought to a known-good state, under separate owner, runtime, and audit-sealer roles.
- The initial owner is created through the existing host bootstrap, and every password the installer sets follows the Stage 2 password security policy (task 24a). The installer asks whether to turn on the optional compromised-password check, which stays off unless the operator chooses it.
- Basic operational backup and restore are proven: encrypted backups stored off the control server (and copied offsite), restored onto a different machine.
- Existing Caddy/Cloudflare/custom reverse-proxy deployments are not forced into one networking model.
- Installation health can be verified with a clear supported diagnostic path.

**Stage 2.5b:**

- Initial administrator enrollment and setup can be completed through the supported flow, and every password first-run setup sets follows the Stage 2 password security policy.
- Encryption is activated only after key recovery, key-set backup, data backup, and restore have been proven on the installation.
- Stages 1, 2, and 2.5 (both parts) are complete and the platform is ready for the 0.3.0 foundation milestone.

---

# 7A. Stage 2.6 — Operational deployment, Devices and Production

*Added 2026-11-29 by an approved, intentional stage reorder (#303).* It runs after Stage 2.5a. *Updated 2026-12-01 (§23):* it no longer comes before Stage 2 resumes at M4. Its module and infrastructure work (the Site Node and Fleet Agent, and Production) is part of **Track B**, which starts once Core 0.2.12 is published *(updated 2026-12-25 and 2026-12-26, §23)* and runs in parallel with Stage 2's M4 onward in **Track A**. *Updated 2026-12-28 (§23, ADR 0160):* that work now comes after People, Roster and the other modules, and 0.3.0 doesn't wait for it. Installing Ekklesia for a church, and moving its displays there, still waits until Stage 2.5a is complete. Settings → Devices is a shared Core capability, coordinated between the tracks and delivered through Core's releases. Stage numbers no longer give the execution order strictly during this planned interruption; §23 gives the order.

## Goal

Bring Ekklesia into real operational use at the church now, instead of after the rest of Stage 2: a current, private installation hosting Signage and a first-party **Production** module for operational AV, with **Settings → Devices** for the computers and on-site node it controls. Production is built once as a real Ekklesia module (module SDK, shared design system), not a temporary standalone Dashboard.

## The interim installation

- **Location.** The church's existing control server, as an **independent Docker Compose deployment**: dedicated containers, networks, and persistent volumes; its own PostgreSQL and object storage; resource limits; and its own backup, update, and rollback procedures. No dedicated VM, extra server, or hardware purchase is required. Restarting or upgrading Ekklesia must not interrupt existing AV operations unnecessarily. Sharing one physical machine is an accepted interim limitation.
- **Private.** Reachable only on the church's local network and through a VPN. No public ingress or public Cloudflare Tunnel until the conditions for one are met on that installation: ADR 0160 §3 lists them, and ADR 0161 decides how they are checked *(updated 2026-12-28)*. A tunnel by itself meets none of them. Browser certificates are publicly trusted, through DNS validation. All existing PostgreSQL and object-storage TLS requirements stay. Private DNS and routing let Signage displays and other authorized building devices reach their endpoints. Local-only deployment limits exposure; it does not replace security controls.
- **Encrypted storage.** Every relevant local storage location is confirmed encrypted before the installation is used, whether the host detects it or it is independently verified at the storage layer or the hypervisor (Core ADR 0102, decision C1). This is this deployment's gate, not a rule in the installer for every installation.
- **Single human.** Nobody but the owner uses the Dashboard during this stage. The existing platform-owner model suffices temporarily. Multi-user enrollment, governance, and keyholder work do not move forward; administrative recovery and owner retirement stay in M4. *Updated 2026-12-28 (ADR 0160 §3):* once staff can have Accounts, and until the owner is retired, an installation has either those Accounts or a public Dashboard, not both. Volunteers keep using the existing AV controls. Managed devices keep their own independent credentials.
- **Data.** Operational AV and Signage data only, apart from the minimum identity information the existing authentication needs. No protected module permissions, protected personal-data workflows, public registration, or invitations are enabled. No child-related data enters it, and Parent Call's current behaviour does not change.
- **Modules.** Only reviewed first-party modules are installed, because modules remain trusted code. The migration runner's safety checks (database trust boundaries P3, complete 2026-12-01) refuse specific dangerous changes, but they are not isolation.
- **Upgrade path.** The installation will later upgrade through M4–M9 and Stage 2.5b with its owner Account, operational data, module settings, device records, and audit history intact. It is recorded as a supported upgrade-path fixture for the owner-retirement and activation work; discarding and recreating it is not the normal upgrade procedure.
- **The on-site node** remains a separate service from Ekklesia, even on the same machine. When Ekklesia moves to the cloud (Stage 3, unchanged), the node stays at the church.

## Scope

### A. Establish the new instance

- Install current Ekklesia with Stage 2.5a, and a compatible Signage release.
- Establish backups, restore procedures, and operational health checks: Stage 2.5a's encrypted backups off the control server, and a restore proven onto a different machine.
- Keep the existing instance and production display configuration available for rollback until the replacement is proven.

### B. Finish the initial video-control transition

The Player and Controller work summarized on #297 (its 2026-11-29 status comment) is built but not approved, merged, released, or deployed by this plan. Preserve its direct-link architecture: command replies, deadlines, heartbeat monitoring, loop support, and transitional MQTT compatibility. **A command whose reply is lost has an unconfirmed outcome, not necessarily a confirmed failure**; the Controller reconciles against the state the device reports.

### C. Settings → Devices

Extend Core's global device management (§5.4) to computers and the on-site node. Core owns device identity, pairing and approval, credentials and revocation, rooms and naming, health and reported capabilities, desired and applied settings, and software-update infrastructure when implemented. Modules own their domain role behaviour and settings. Production reaches devices through an approved platform service, never through unrestricted device-control authority. **A new accepted ADR is required before implementation:** Core ADR 0138. Uploads over 32 MiB, which Production needs, are Core ADR 0139.

*Updated 2026-12-31 ([ADR 0178](../architecture/decisions/0178-one-devices-install-for-every-managed-computer.md)):* a person installs **Devices** on a computer, scans its code, and chooses its room and what it does. A computer that dies is replaced by installing Devices on another one and choosing what to restore. It comes in four phases, each a release of its own and each started by the maintainer:

1. **Devices itself:** installing, the site node, adding and replacing computers, programs and their updates. Target: Core 0.2.25.
2. **Classroom,** with Ekklesia or on its own, and the move of today's classrooms.
3. **Production's programs:** the video player, the audio router and the booth's controls.
4. **Apps by others,** with their encrypted copies: Companion and Home Assistant first, then packages and containers a church already runs.

Phases 2 to 4 don't wait for each other. None of the four holds up People, Roster or 0.3.0.

### D. Production's first operational release

- Video slots and uploads; playback, looping, pause, and stop.
- Projector power and input control with confirmed state.
- The Audio Router's source-to-destination topology, Dashboard-managed virtual sinks, and saved routing presets.
- Basic scenes.
- Preflight and device-readiness information.

Audio routing keeps picture and sound synchronized: a service preset may deliberately route audio along the video path so the two stay in sync, and "play anywhere" needs a **separate** preset that routes Player audio directly to the mixer, with a per-preset audio delay. Adding a preset never replaces the synchronized service preset. Production's pages are organized around operator tasks, not individual hardware devices.

### E. Operational acceptance

Before Stage 2.6 is complete:

- The replacement installation is proven.
- AV operations are rehearsed outside service times.
- Command outcomes and failure reporting are verified, including unconfirmed outcomes.
- Recovery after service restarts and network interruptions is verified.
- Basic operational backup and restore are proven, including a restore onto a different machine.
- A practical rollback procedure exists.
- The existing Signage displays are moved over when ready.

Stage 2 does not wait for this, nor for Stage 2.5a's open checks *(updated 2026-12-28, §23)*.

## Dependencies on unfinished Stage 2 work

Recorded in the Stage 2 implementation plan; summarized here:

- **Permission classification (tasks 20 and 24) stays unfinished.** Production uses the existing manifest classification model and only `public`/`internal` capabilities. The Devices ADR must state how new device principals and control permissions are enforced without assuming M4's protections exist. Tasks 20 and 24 are not accelerated.
- **The module audit API is task 46 (M7).** Core-owned device pairing, revocation, role changes, and updates use Core's security audit. Whether Production needs the module audit API before Stage 2.6 completes is an open planning question; any acceleration needs approval.
- **Database trust boundaries (ADR 0084).** The separate roles and privilege protections stay. P3 (migration runner safety) is a stated prerequisite of P5 (the installer) in the trust-boundaries design, and is done in Stage 2.5a, before the installer (decided 2026-11-30, Core ADR 0102). It is complete (Core PR #321, merged 2026-12-01).
- **Offline authorization.** The node and Devices ADR must resolve the relationship with ADR 0043, distinguishing loss of internet, of Ekklesia, of the node, and of one device. Continuing an already-running operation is not accepting new commands on cached authority. The node's offline policy is not extended to Signage display authorization. *Decided in Core ADR 0138 §9: already approved controls keep working for up to 14 days without Ekklesia.*
- **Operational media.** Ownership, storage, backup, and synchronization of uploaded videos and device-local copies need a design. Playback never depends on an unnecessary internet connection, and device replacement distinguishes recoverable configuration from media that must be synchronized or restored. *Decided for the platform's part in Core ADRs 0138 §10 and 0139.*

## Explicitly deferred beyond Stage 2.6

Unless separately approved: the retirement of Classroom's own updater; Parent Call transport replacement; complete Recorder integration; broader building automation; and the complete public API and webhook ecosystem. The Classroom scope issue remains required.

*Updated 2026-12-31:* installing programs through the agent, restoring a computer onto new hardware and Classroom's move to the agent were on this list too. The maintainer approved their design, and [ADR 0178](../architecture/decisions/0178-one-devices-install-for-every-managed-computer.md) has it. They aren't part of Stage 2.6's exit criteria.

## Exit criteria

- The interim installation runs current Ekklesia, installed by Stage 2.5a, privately, with Signage and Production.
- Settings → Devices manages computers and the on-site node under an accepted ADR.
- Production's first operational release covers §D, with confirmed or honestly unconfirmed command outcomes.
- §E's operational acceptance is complete, including a backup restored onto a different machine and a rollback procedure.
- The Signage displays run from the new installation, or a dated plan to move them is recorded.
- The installation is recorded as the upgrade-path fixture for M4–M9 and Stage 2.5b.

---

# 8. Stage 3 — Azure Production Foundation

## Goal

Move the always-needed central platform into dependable cloud infrastructure before Chat, Website, and the public mobile app depend on it.

High-bandwidth video storage and the final media architecture remain deferred to Stage 11.

## Scope

Establish production-ready hosting for:

- Core/API.
- Identity.
- Primary database.
- Dashboard.
- Website-ready workloads.
- Chat-ready workloads.
- Notifications backend.
- Module execution that does not need to remain physically at the church.

Required operational work:

- Azure deployment architecture.
- Infrastructure as code.
- Secrets management.
- TLS/domains.
- Database backup.
- Restore drill.
- Monitoring.
- Alerting.
- Deployment/rollback.
- Zero-downtime or low-disruption releases.
- Production logging.
- Capacity/cost monitoring.
- Disaster recovery documentation.

Set up Cloudflare R2 for small public files/images/PDFs used by the church and future website, with:

- A church-controlled public file domain.
- A bucket/credential boundary separate from internal Ekklesia object storage.
- Simple upload → public-link behavior.
- No audio/video migration in this stage.

This provides the small public-file use case without carrying a full Nextcloud-style file platform into production and without forcing the final video-storage decision early.

## Future installation experience (decided 2026-12-03; not scheduled)

Future installation-experience work, associated with this stage and with hosted infrastructure. **Not implemented now:** it changes neither Stage 2.5a's scope nor its acceptance criteria. When it is scheduled is a later decision, and §22's deferral of hosted automatic church provisioning is unchanged.

- **The command-line installer** (`deploy/ekklesia-install`, Core ADR 0102) is the supported path for Stage 2.5a. Longer term, it is the **installation engine** behind a browser-based setup experience; it stays usable on its own.
- **Self-hosted installations:** an **initially private setup interface**, which securely establishes the first owner **before** networking, the proxy, DNS and the permanent domain are configured.
- **Hosted installations:** an **initial provider-managed address** (for example a subdomain of the hosting provider's domain) with an **authenticated setup flow**. The church may then connect a **custom domain**, or keep the hosted address.
- **Both reuse what exists:** the installer's mechanisms, state, verification and security boundaries. That means the same composition verification, steps, records, Doctor gate and first-use rules, not a second installation path.
- **Privilege boundary:** the ordinary Ekklesia API is **never** given root privileges or access to the Docker socket. Whatever drives the engine from a browser does so through its own, narrowly privileged boundary, to be designed when this is scheduled.

## Explicitly not part of this stage

- Final R2 video storage.
- Final livestream ingest.
- Video cutover from Subsplash.
- Full on-site media node.

## Exit criteria

- A church power outage does not take down central account/API services.
- Future Chat can remain reachable while the church is offline.
- The future public website can remain reachable while the church is offline.
- Backups and restore have been proven.
- Production deployment/rollback is documented and repeatable.

---

# 9. Stage 4 — People

## Goal

Create the canonical human/directory system used by Scheduling, Check-In, Groups, Chat, and other ministry modules without turning Core accounts into a second people database.

A **Person** is the church's real-world record of a human. An **Account** is only the platform login identity.

A Person may exist with no Account. This is normal for children, non-app users, volunteers who only receive email, imported directory records, and anyone else who does not need to sign in.

## Scope

### Person/profile data

People owns:

- Person records.
- First/last name and person-facing profile fields.
- Phone numbers.
- Addresses.
- Multiple email addresses.
- Primary-email selection.
- Verification state for contact methods where appropriate.
- Households.
- Relationships.
- Teams, and who is on them *(2026-12-31, [ADR 0169](../architecture/decisions/0169-young-people-serve-by-name.md) §8)*.
- Profile management.
- Archive/deletion workflow.
- Permissions and audit.
- Self-service person/profile access where appropriate.
- Export in open formats.

Core account data remains limited to the login identity/security model defined in Stage 2.

### Account ↔ Person linking

People owns the relationship between a Core Account and a Person.

Normal public registration with People installed should result in a Person being claimed or created, but People records do not require Accounts.

Administratively/private-created accounts may remain unlinked to a Person when intentionally appropriate, and may be linked later.

### Public registration integration

Core performs the first security step:

1. User enters an email address.
2. Core sends verification.
3. User proves control of that email.

After verification, People participates in the onboarding flow.

#### Existing Person match

If the verified email corresponds to an existing Person record:

1. Do **not** link solely because the email string matched.
2. Ask the user to verify known People information, such as phone/address or other appropriate profile facts.
3. Let the user create their password/Core Account.
4. Link the Account to the confirmed Person.
5. If People already contains multiple email addresses, ask whether the newly verified address should become the primary email or whether an existing address should remain primary.
6. Preserve additional email addresses unless the user/staff intentionally changes them.

If the match is ambiguous or the known information cannot be safely confirmed, do not guess; use a review/recovery path rather than attaching the wrong Person.

#### No existing Person match

If there is no existing Person:

1. Ask for first name.
2. Ask for last name.
3. Keep the already-verified email.
4. Offer phone number as optional.
5. Offer address as optional.
6. Create the Person in People.
7. Create the Core Account/password.
8. Link them.

This means a genuinely new public app user becomes part of the same People system rather than existing in a second account-only directory.

### Imports and matching

People owns:

- Import tooling.
- Subsplash import of the pilot church's records.
- Repeatable import mapping.
- Duplicate detection.
- Candidate matching.
- Reversible merges.
- Merge provenance/audit.

The pilot church's People import should be available before congregation-wide account onboarding so existing church records can be claimed and corrected rather than duplicated.

### Reversible merge model

Person merges must be non-destructive and reversible.

Merges must:

- Preserve stable external/module references.
- Avoid rewriting every module's identifiers.
- Retain enough provenance/audit information to reverse safely.
- Preserve relationship/contact history required for safe recovery.

## Exit criteria

- The pilot church's People directory can live in the system.
- The pilot church's Subsplash import is repeatable and tested.
- Existing People can safely claim/link accounts through the verified-email + profile-confirmation flow.
- New public registrants can create a Person profile and linked Account without staff intervention.
- Multiple emails and primary-email selection behave correctly.
- People without Accounts remain fully usable by downstream modules.
- Duplicate handling is safe.
- Later modules can reference Person IDs through supported contracts.
- Merge/reversal behavior is proven.

---

# 10. Stage 5 — Roster and Scheduling

## Goal

Replace the current manual roster-generation/distribution workflow.

## Scope

- Teams.
- Positions.
- Ministries.
- Volunteer membership.
- Availability/unavailability.
- Recurring assignments.
- One-off assignments.
- Conflict detection.
- Replacement workflow.
- Schedule views.
- Personal schedule.
- Printable roster.
- Main/nursery-style presentation needs.
- Email delivery directly from People contact information.
- The month's schedule email, prepared as a draft when the schedule is published (DESIGN §18A.9).
- Notification hooks for volunteers who have Accounts.
- Future mobile “You're serving” cards.
- Calendar integration contract.
- Export.
- Pre-publish contactability checks that identify the specific People who cannot receive assignments.

Scheduling is built on **People**, not Accounts.

A volunteer does not need a login account to be scheduled. If a Person has an email address, Scheduling can send that Person their assignments even when no Account exists. If one or more assigned People have no usable email/contact path, the publishing workflow must identify those People by name rather than reporting only an anonymous count.

*Decided 2026-12-27:* the first version of the Communications module (§3.3) is developed beside Roster, and its first complete workflow is the monthly schedule email. Roster's release doesn't wait for the email designer, and this stage's exit criteria are unchanged: without Communications, Roster can send a plain message through the platform itself.

*Decided 2026-12-30* ([ADR 0169](../architecture/decisions/0169-young-people-serve-by-name.md)): young people who serve can be on the roster by name once a guardian has agreed, and no roster, email, or page says who is young. This doesn't wait for the safeguarding design, and changes nothing else about children. A roster on the church's website and in its app has a decision of its own (ADR 0174, below), and people don't lose the one they have when Roster is first used. Teams, and who is on them, belong to People *(2026-12-31)*, so that other modules can use them too. Roster keeps the positions, the turns, and the months.

*Decided 2026-12-30* ([ADR 0170](../architecture/decisions/0170-core-draws-the-churchs-emails.md)): the platform draws the church's emails, with one look set in Branding. So Roster's first email looks like the church's and waits for no other module.

*Decided 2026-12-30* ([ADR 0171](../architecture/decisions/0171-links-in-emails-without-an-account.md)): volunteers see their dates and say that they can't come through a link in their email, without an Account. It signs nobody in, and every other module can use the same kind of link. Everybody who serves also chooses through one, the first time and later, where their name appears and how much of the roster they get by email, inside what the church allows. A guardian's answers for a young person are the one narrow exception that takes in sensitive information: Core has the link, People keeps the agreement, and Roster learns only what it needs to schedule.

*Decided 2026-12-30* ([ADR 0174](../architecture/decisions/0174-a-published-roster-can-have-a-public-page.md)): a published roster can also be a public page, in a box on the church's own website and in its app, with short names. Everybody is told before their name is there and can say no, and a young person is named only with a guardian's yes to exactly that. For some churches it is a bridge until people are signed in in Ekklesia's app (Stage 10). It stays an option for every church afterwards, and Roster doesn't wait for the app.

The order of the work, with its tests and what has to hold before real use, is in Core's [plan for Roster](../development/roster-plan.md).

## Exit criteria

- The current roster PDF → formatter → file distribution chain is no longer required.
- Staff can make a last-minute scheduling change from a phone.
- Volunteers can reliably receive/see what they are assigned to whether or not they have Accounts.
- Missing contact information is reported with the specific affected People so staff can correct it.
- Scheduling data is ready for later native app presentation.

---

# 11. Stage 6 — Media and Podcast Phase 1

## Goal

Move sermon metadata/audio/podcast workflows into the platform while leaving livestream and hosted video on Subsplash.

## Scope

- Sermon/media records.
- Series.
- Speakers.
- Scriptures/references.
- Metadata.
- Artwork/thumbnails.
- Local media ingest.
- Audio extraction.
- Audio encoding.
- Podcast episode generation.
- RSS feed.
- Stable GUID strategy.
- Chapters/markers where practical.
- Publish/unpublish.
- Download/export.
- Automation hooks.
- Local storage for podcast/media Phase 1.

## Explicitly deferred

- Replacing Subsplash livestream.
- Replacing Subsplash hosted sermon video.
- R2 video storage.
- Final cloud media delivery architecture.

## Exit criteria

- Podcast publishing can be handled by the Media module.
- Audio automation is dependable.
- Existing video/live behavior remains on Subsplash without blocking the rest of the roadmap.

---

# 12. Stage 7 — Calendar and Events

## Goal

Create the shared event/calendar system used by the website, mobile app, groups, scheduling, and notifications.

## Scope

- Events.
- Recurrence.
- Exceptions.
- Locations.
- Public/internal visibility.
- Registration.
- Household/family registration.
- Capacity.
- Waitlist if needed.
- Event reminders.
- Cancellation.
- Event changes.
- Calendar views.
- Embeddable/module presentation.
- Export/feed interfaces where appropriate.
- Scheduling integration.

## Exit criteria

- Church calendar management can move to the platform.
- Staff can create/edit normal events from phone or desktop.
- Website/mobile consumers can use the same event source.

---

# 13. Stage 8 — Chat and Groups

## Goal

Provide dependable group membership and safeguarded end-to-end encrypted communication on cloud infrastructure.

## Groups scope

- Group records.
- Membership.
- Leaders.
- Visibility.
- Join/request rules.
- Ministry grouping.
- Group events.
- Group permissions.

## Chat scope

- End-to-end encryption.
- MLS-based design.
- Direct conversations.
- Group conversations.
- Conversation membership lifecycle.
- Delivery/read state as appropriate.
- Attachments only when the security model is ready.
- Reporting.
- Notification integration.
- Device/key recovery model.

## Safeguarding requirements

- Leader-to-minor conversations require approved guardian/witness behavior.
- Care/escalation flows are explicit.
- Membership rules enforce safeguarding rather than hidden readers.
- Reporting/audit boundaries are documented.
- No implementation may defeat end-to-end encryption by silently adding hidden readers.

## Exit criteria

- Groups are usable for real ministries.
- Chat survives church-site power/internet outages because central services are cloud hosted.
- E2EE and safeguarding behaviors are tested, documented, and understandable to users.

---

# 14. Stage 9 — Website and Builder

## Goal

Allow office staff to build and maintain the public church website without code.

## Builder scope

Target a simple Wix/Squarespace-level experience rather than a developer page builder.

- Pages.
- Sections/blocks.
- Responsive layout.
- Navigation.
- Branding.
- Images/media.
- Links/buttons.
- Preview.
- Draft/publish.
- Reusable content.
- Module-provided blocks/content.
- Accessible output.
- SEO basics.
- Redirects.
- Custom domain deployment.

## Module integration

The website should consume native module data such as Events, Sermons/Media, Announcements, Groups where public, and Livestream later.

## Availability requirement

The public website must not disappear because the pilot church loses power.

## Exit criteria

- The existing public website can be replaced.
- Office staff can perform common edits without touching source code.
- The site remains available independently of church-site power.

---

# 15. Stage 10 — Notifications and Mobile App Beta

## Goal

Build and thoroughly test the native member experience without replacing the congregation's existing production app yet.

## Notification platform

- Push provider integration.
- Notification API for modules.
- User preferences.
- Categories.
- Deep links.
- Delivery status where practical.
- Email fallback rules where needed.
- Quiet/preferences behavior.
- Admin/system notifications.

## Mobile application

React Native / Expo.

Initial app should integrate:

- Account/login.
- Profile.
- Events.
- Groups.
- Chat.
- Scheduling/personal serving information.
- Notifications.
- Sermons/podcast/audio.
- Website/deep links where appropriate.
- Media/live hooks ready for Phase 2.

## Staff actions

The app's first native staff actions (DESIGN §19.4, #317):

- Create or edit a calendar event.
- Write and publish an announcement.
- Replace a volunteer in a schedule.

Modules declare them in their manifests, and the app draws them natively. The same roles and two-step sign-in as the Dashboard decide who sees them. The declaration contract needs an accepted ADR before it is built. Everything else stays in the responsive Dashboard, which the app links to.

## Beta distribution

### iOS

Use TestFlight.

A temporary beta app identity may be used during early development.

Before 1.0, test a release candidate against the actual production app identity/listing without publicly releasing it.

### Android

Use Google Play internal/closed testing.

Before 1.0, test a release candidate against the actual production app identity/listing without promoting it to production.

## Production app rule

The congregation does **not** receive the new production app during this stage.

The pilot church's existing store listings are retained. Public replacement is part of Stage 12.

## Exit criteria

- Staff/test group regularly use both iOS and Android builds.
- Push notifications work.
- Deep links work.
- Login/session behavior is stable.
- Core module workflows feel complete on mobile.
- Authorized staff can create or edit an event, publish an announcement, and replace a volunteer from the app, and nobody without the permission sees those actions.
- Production listing identities can accept/test the replacement build.
- No congregation-wide rollout has occurred.

---

# 16. Stage 10A — Check-In and Parent Call

## Goal

Complete the children's workflows after the member-facing communication and app foundations are available.

The pilot church can continue using Subsplash Check-In until this stage is ready.

A temporary responsive web/station experience may be used during development if it is genuinely useful, but it is not required to pull Check-In earlier in the roadmap.

## Why this stage is later

Check-In depends on People, but its best final experience also benefits from:

- Notifications.
- The member mobile app.
- Household/account linking.
- Chat/communication infrastructure.
- Stable cloud services.

Parent Call especially benefits from having the parent-facing app and notification paths already established.

## Check-In scope

- Household lookup.
- Child selection.
- Check-in sessions.
- Check-out.
- Security/claim identifiers.
- Brother Wi-Fi label printing.
- Station mode.
- Offline-capable operation.
- Attendance records.
- Guardian rules.
- Audit trail.
- Safe recovery after connectivity loss.

## Parent Call scope

- Classroom request.
- Parent notification.
- Local building fallback.
- Classroom/projector integration where applicable.
- Safeguarding-aware routing.
- Clear acknowledgement/state.
- Never on an output that feeds the livestream: every output the on-site node can drive is tagged, and Parent Call is refused on any output tagged as feeding the livestream (#297, decision 3).

## Exit criteria

- Children's check-in can operate during normal services.
- A temporary internet outage does not make check-in unsafe.
- Parent Call has a reliable cloud path and defined local fallback behavior.
- Parent Call reaches the member-facing app/notification system appropriately.

---

# 17. Stage 11 — R2, On-Site Node, Livestream, and Media Phase 2

## Goal

Build the final media architecture required before the congregation receives the production app.

## Cloud media/storage

- R2 or final selected object-storage delivery architecture.
- Video object lifecycle.
- Signed/public delivery decisions.
- Upload/resume behavior.
- Cost controls.
- CDN/cache behavior.
- Backup/retention policy.

## On-site node

Own building-local functions that should continue through WAN failure.

Potential responsibilities include:

- Local MediaMTX.
- Service recording.
- Recording markers.
- Resumable upload/outbox.
- Local API functions.
- Classroom agents.
- Parent Call local path.
- Companion/local automation actions.

Check-In must not become unnecessarily dependent on the on-site node.

*Partly brought forward by Stage 2.6 (#297, #303).* The on-site node's first piece (device links, Settings → Devices, and Production's device control) is built in Stage 2.6, which supersedes #297's original choice to leave Ekklesia-side node integration until Stage 11 only as far as Stage 2.6 needs. The broader node remains a long-term platform capability here; the items Stage 2.6 defers stay in this stage or later.

## Livestream

- RTMP/SRT ingest.
- Live session lifecycle.
- Recording.
- Markers.
- Playback.
- Transcoding/packaging as required.
- Simulated-live replay.
- Optional YouTube/Facebook restreaming.
- Stream metadata/thumbnail automation where practical.
- Failure/recovery behavior.

## Media Phase 2

- Hosted sermon video.
- Video processing.
- Cloud delivery.
- Automatic post-service workflow.
- Publish flow.
- App integration.
- Website integration.
- Storage lifecycle.

## Exit criteria

- Ekklesia can replace Subsplash live/video hosting.
- Beta mobile app contains the complete intended media experience.
- Media failure/recovery paths are tested.
- Local recording remains useful during internet outages.
- Final media costs are understood.
- Migration/cutover procedure from Subsplash is documented.

---

# 17A. Stage 11A — Text Messaging

Added 2026-12-20 by the maintainer ([#307](https://github.com/ZayinSoftware/Ekklesia/issues/307)) as one of the last stages before 1.0. It is planned before 1.0, but 1.0 does not require it (§24).

## Goal

Let a church send text messages, SMS and MMS, through its own Twilio account. Texting is a platform channel beside email and push, and Twilio connects through a provider module (§3.3).

## Scope

- **A Twilio provider module.** A feature module calls the platform's `sms.send`, and the platform passes the text to the installed provider (§3.3). Twilio's module is the first provider. With none installed, sending fails with a clear error code.
- **Needs first:** the delivery provider contract (§3.3) and modules' Direct external connections (§3.5).
- **The church's own account.** The church connects its Twilio account in the Twilio module's settings. Its credentials stay on its own installation, and no shared service sits between the church and Twilio.
- **Twilio first.** Other providers can follow later as their own modules.
- **Recipients come from People.** Phone numbers belong to People (§3.3), and texting keeps no phone list of its own.
- **Consent.** A text goes only to someone who agreed to it. People records what they agreed to, when, and how, and their preferences.
- **A way to collect consent** *(2026-12-27)*. The first release of texting includes at least one practical way that can be verified. The pilot church needs a public form to sign up for texts. Carriers look at that form before they let a church send, so it opens before the first text goes out. Consent given on paper can be recorded by staff.
- **Opting out.** Once a person replies STOP, no module texts them again. The platform keeps that record, so it survives a change of provider. HELP is answered too.
- **Checking a number.** People can check that a number is someone's by texting a code. That isn't consent, and it never becomes a way to sign in (proposed ADR 0151). Twilio Verify isn't needed.
- **Registration.** US carriers block texts from unregistered numbers. The Twilio module explains the church's Twilio registration in plain language, and shows how far it is.
- **Cost.** Staff see how many texts a message uses, and about what it costs, before sending.
- **Replies and delivery status.** Twilio sends these to a web address that has to stay reachable, which Stage 3's central services provide.
- **Deterministic.** A text goes out only when a person sends it, or when a rule the church set sends it (PRINCIPLES §17A).
- **Notifications.** Stage 10's notifications can then offer texts as a channel, under each person's preferences.
- **Also planned for** *(2026-12-27)*: replies, later in an inbox that staff share. RCS, WhatsApp, and other services are possible later, without a commitment.

## Exit criteria

- An administrator can install the Twilio module, connect the church's Twilio account and send a test text.
- A module can text a person in People through `sms.send`, with no Twilio code of its own.
- With no provider installed, sending fails with a clear error code.
- The church can collect and record consent, with a public sign-up form where it has a public address, and complete its registration with it.
- Every module honors consent and opt-outs.
- Failed, pending, and expired texts are shown honestly.

---

# 18. Stage 12 — Ekklesia 1.0 Cutover

## Goal

Replace the remaining required Subsplash functions, release the real mobile app update, and operate the pilot church on Ekklesia in production.

Giving may remain on Subsplash.

## Pre-cutover release gate

Before public cutover:

- All cutover-critical modules pass CI/harness requirements.
- Backup and restore drills pass.
- Upgrade and rollback procedures pass.
- Security review complete.
- Permission review complete.
- Accessibility review complete.
- Phone/tablet/desktop Dashboard workflows reviewed.
- Production iOS build tested through TestFlight using the real production identity.
- Production Android build tested through Play testing using the real production identity.
- Website production deployment tested.
- Media/live production path tested.
- Monitoring and alerts tested.
- Disaster recovery documentation current.
- Operator documentation current.
- No weekly workflow depends on the primary developer being physically present.

## Parallel run

Run Ekklesia alongside Subsplash long enough to validate real weekly operation before disabling the old paths.

Track:

- People.
- Scheduling.
- Events.
- Groups/chat.
- Website.
- Notifications.
- Church-wide email.
- Mobile.
- Media.
- Livestream.
- Check-In/Parent Call.
- Signage.

## Mobile cutover

The public app replacement happens here.

Desired user experience:

- The pilot church's existing app receives a normal store update.
- Existing users do not have to discover/install a separate permanent app.
- New binary is Ekklesia-based.
- Store listing identity remains controlled by the pilot church.
- iOS and Android releases are coordinated.

## Website cutover

- Publish final site.
- Change production DNS/routing.
- Verify redirects.
- Verify analytics/monitoring if used.
- Keep rollback available.

## Media cutover

- Stop relying on Subsplash for new livestream/video hosting.
- Verify Ekklesia livestream.
- Verify post-service processing.
- Verify sermon publishing.
- Verify app playback.
- Verify website playback.
- Preserve/migrate historical content as decided.

## Data cutover

- Final import/sync.
- Duplicate review.
- Account linking.
- Staff verification.
- Freeze old editing paths as appropriate.

## Subsplash after 1.0

Allowed remaining dependency:

- Giving, until the Giving module/payment architecture is ready.

## Exit criteria

Ekklesia 1.0 is reached when the pilot church can perform normal weekly operation without using paid Subsplash functionality other than intentionally-retained Giving.

---

# 19. Cross-cutting cutover items

## Announcements

Announcements remain a useful first-party module.

Likely work:

- Announcement records.
- Start/end scheduling.
- Reusable templates.
- Images.
- QR-code fields.
- Signage presentation/contribution.
- Website presentation.
- Mobile presentation.
- Draft/publish.
- Responsive management UI.

It may be implemented opportunistically after Stage 1 and before the Website/Mobile stages.

## Classroom

Classroom is a first-party module and must remain visible in roadmap planning.

Its exact roadmap placement is intentionally **not locked yet** because its current scope and dependencies need to be re-confirmed rather than inferred from older plans.

Design requirements already locked by the platform rules:

- Classroom must follow the shared responsive Dashboard/UI system for administration.
- Classroom-specific settings belong in the module; shared device/account/display settings belong in platform Settings.
- Classroom must use platform-owned identities and shared resources rather than creating duplicate device/person concepts.
- Classroom integrations with Parent Call, Check-In, local building services, displays/projectors, media playback, and the on-site node must use explicit public contracts.
- Classroom installation and updates must use the same repository-based module installer as every other first-party module. *Updated 2026-12-31 ([ADR 0178](../architecture/decisions/0178-one-devices-install-for-every-managed-computer.md)):* that is its part in Ekklesia. What runs in the classroom comes through Devices, with Ekklesia or on its own. Support for today's standalone Classroom doesn't end without a separate decision.
- Any classroom-facing appliance/kiosk experience should be designed for unattended recovery and simple non-technical operation.

Before assigning Classroom a numbered roadmap stage, create a dedicated scope issue that records the **current** intended Classroom responsibilities and dependencies.

## Public API and webhooks

Must exist before 1.0 where needed for automation/integration.

Initial priority:

- Bitfocus Companion.
- API authentication/scopes.
- Stable versioned API.
- Webhook signing.
- Retry behavior.
- Delivery logs.
- Revocation.
- Audit.

Do not expose internal module implementation details as the public integration contract.

**Direction approved on #297:** one public control API, which Bitfocus Companion (through a Companion connection module), n8n, Node-RED, and other clients all use. Each module declares the external actions, state, and events it exposes, and module installation review shows what external control a module accepts (beside its *Direct external connections*). MQTT remains a compatibility bridge until replacements are proven. Production's initial release does not wait for the whole public API: its minimum local control contract is designed to evolve into it without Production being rewritten.

---

# 20. Module release requirements

Every cutover-critical module follows the same lifecycle:

1. Architecture/design.
2. Public contracts.
3. Data model/migrations.
4. Backend.
5. Dashboard UI.
6. Responsive behavior.
7. Platform-service permissions.
8. Direct external-connection declaration.
9. Cross-module capabilities/contributions.
10. Error/offline behavior.
11. Module harness/CI.
12. Pilot church beta.
13. Documentation.
14. Stable release.

A module is not “done” merely because its happy-path UI works.

---

# 21. Module installer → Marketplace evolution

## Version 1 — repository installer

The owner picks one of our own modules from a list ([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)). Supplying a supported repository URL comes later, over the same installer.

The platform:

- discovers a stable release;
- validates it;
- stages it;
- explains requested access;
- receives approval;
- installs/activates it;
- manages updates.

## Later — Marketplace

The Marketplace is a discovery/catalog layer over the same installer.

It may add:

- Search.
- Categories.
- Screenshots.
- Publisher information.
- Verified publishers.
- Release notes.
- Compatibility presentation.
- One-click install.

The Marketplace must not require a second installation mechanism.

---

# 22. Explicitly deferred beyond 1.0

Unless a release-blocking requirement changes:

- Giving migration / Stripe implementation.
- Full public Marketplace/catalog.
- Hosted automatic church provisioning.
- Self-hosting auto-installer polish beyond what is required for supported installs.
- Advanced builder features.
- Nonessential social/community features.
- Advanced accounting.
- Automatic module updates. (Managed-device software updates are a separate model; see §5.6.)
- Large third-party module ecosystem.
- **Sign in with Ekklesia** (#312, maintainer decision 2026-12-20). An installation becomes the sign-in for other apps through OpenID Connect, for example the church's own Google Workspace, so staff sign in to church email with their Ekklesia account. Each installation is its own provider with its own signing key; nothing is shared between churches. It needs dependable hosting (Stage 3) and two-step sign-in first: while an installation is down nobody can sign in to the apps that rely on it, and one stolen sign-in would open all of them. Its own ADR decides the design before any code. Apps a church sets up itself come first; letting any platform register itself is a later decision. (Signing in *to* Ekklesia with Google or Apple is separate, #314, and comes right after Stage 2's public registration.)
- Features that do not contribute to the pilot church's successful cutover or platform stability.

---

# 23. Current canonical stage order

1. **Stage 0 — Signage production** — complete
2. **Stage 1 — Dashboard, UX, Settings, and Platform Management Foundation** — foundation implemented; remaining acceptance criteria pending (§5)
3. **Stage 2 — Data, Identity, Authorization, and Security Foundations** — in progress: M0–M3 complete; resumes at M4 *(updated 2026-12-28)*
4. **Stage 2.5 — Installer and Bootstrap** (carried out as 2.5a and 2.5b) — 2.5a in progress
   - **Stage 2.6 — Operational deployment, Devices and Production** (#303; its module work runs in Track B once Core 0.2.12 is published, in parallel with Stage 2's M4 onward; a church's own installation waits until 2.5a is complete)
5. **Stage 3 — Azure Production Foundation**
6. **Stage 4 — People**
7. **Stage 5 — Roster and Scheduling**
8. **Stage 6 — Media and Podcast Phase 1**
9. **Stage 7 — Calendar and Events**
10. **Stage 8 — Chat and Groups**
11. **Stage 9 — Website and Builder**
12. **Stage 10 — Notifications and Mobile App Beta**
13. **Stage 10A — Check-In and Parent Call**
14. **Stage 11 — R2, On-Site Node, Livestream, and Media Phase 2** (the on-site node's first piece is brought forward into Stage 2.6)
    - **Stage 11A — Text Messaging** (added 2026-12-20; one of the last stages, planned before 1.0 but not required; §17A)
15. **Stage 12 — Ekklesia 1.0 Cutover**

This order can be changed intentionally, but downstream dependencies must be reviewed whenever a stage moves.

### Current execution order (#303, approved 2026-11-29; parallel tracks decided 2026-12-01)

Stage numbers give **scope**; they no longer give **execution order**. Task numbers and milestone identifiers are unchanged. Work proceeds:

1. Stage 2, M0–M3 — complete.
2. Stage 2.5a — Installation and operational setup, including task 24a, moved forward (24a complete, 2026-11-30). It is **completed and released** before Track A begins, except Stage 2 tasks 50, 51 and 53, which begin once Core 0.2.12 is published, and the Dashboard module installer, which comes next *(updated 2026-12-26)*. *Updated 2026-12-28:* the rest of Track A doesn't wait for it either. Its open checks stay due before a church uses an installation. Track B begins once Core 0.2.12 is published *(updated 2026-12-25 and 2026-12-26)*. Its current status is in the [Stage 2 implementation plan](../development/stage-2-implementation-plan.md).
3. Two tracks, in parallel:
   - **Track A — Core.** First the Stage 1 completion milestone, the Dashboard module installer (§5; moved up 2026-12-26, [ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md)); after it, in the same milestone, the platform's own update from Settings → System in release 0.2.15 (added 2026-12-28, [ADR 0152](../architecture/decisions/0152-the-platform-is-updated-from-the-dashboard.md)); Stage 2 from M4 on, beside and after those two; Stage 2.5b (governance establishment and protected-data activation) as soon as the tasks it builds on are done, with what waits for activation after it *(updated 2026-12-28, [ADR 0160](../architecture/decisions/0160-people-and-roster-come-first-on-the-way-to-0-3-0.md))*; the existing 0.3.0 release gates; then Stage 3.
   - **Track B — operational modules and supporting infrastructure,** in this priority order *(changed 2026-12-28, ADR 0160: People and Roster come right after Signage)*:
     1. Signage
     2. People
     3. Roster
     4. Calendar
     5. Announcements
     6. Communications: its first version is developed beside Roster (§3.3, decided 2026-12-27), and neither's release waits for the other
     7. Site Node and Fleet Agent: the first phase of Devices (§7A.C, ADR 0178)
     8. Production
4. Stages not named in either track keep their place in the canonical order above, after Stage 3. When they start relative to Track B is decided later.

### Parallel development tracks (decided 2026-12-01)

Operational module development no longer waits for all of Stage 2 to finish.

- **When** *(updated 2026-12-25, Core ADR 0137, and 2026-12-26, Core ADR 0140)*:
  - **Module work, Track B, starts once Core 0.2.12 is published.** 0.2.11 was never published, and a pre-release counts. It does not wait for Stage 2.5a's open checks. Nothing here authorizes module implementation before that release.
  - **The open Stage 2.5a checks are due before the first real church installation goes into use.** §7 lists them. Until they are done, no installation holds a church's real data or runs its services, whatever modules are ready.
  - **Track A doesn't wait for Stage 2.5a's open checks** *(updated 2026-12-28, Core ADR 0160)*. The Dashboard module installer comes first *(updated 2026-12-26, Core ADR 0143)*. Core's encryption tasks, which People needs, stay dormant in production until activation.
- **What Track B builds against:**
  - the **latest published compatible Core release**, through the published `@ekklesia/*` SDK and capability contracts;
  - no divergent Core distribution, and no unpublished Core build in operational use;
  - no bypassing of release verification. Core releases come only from the release workflow and its package proofs.
- **Shared Core capabilities** that a Track B item needs are **coordinated between the tracks.** Settings → Devices, for the Site Node, Fleet Agent and Production, is one. Each is designed by its own accepted ADR in Core, delivered in a Core release, and then consumed by the module, never copied into it. Stage 2.6's requirement for an accepted Devices ADR before implementation stands.
- **Order within Track B:**
  - People must precede Roster: a Roster that builds on People is released after it.
  - The other items follow the priority order, and may overlap where capacity allows.
- **Protected data:** protected-data activation requirements are unchanged. Development and testing with synthetic data may precede Stage 2.5b's activation; protected operational use may not. People, Roster and any other module holding protected personal data run on real people's data only after activation, and only when every check that applies has passed on that installation: the installation's own, the module's, the workflow's, governance, privacy, and the independent security review *(2026-12-28, Core ADR 0160 §2)*. A published release never opens anything by itself. **Core 0.2.22 is the earliest release a church's staff could use with real people's information, and 0.2.23 the one to plan with, and the earliest for Roster (Core ADR 0169).**
- **Unchanged:** Stage 2.6's goal, operational acceptance and exit criteria, now met through Track B, with Settings → Devices from Core.

**Development concurrency, corrected 2026-12-04** (ADR 0106). The two tracks mean that Core and modules are developed concurrently after Stage 2.5a. They do not limit the project to two implementation pull requests at a time, and ADR 0102's cap of two open slices is withdrawn.

- Independent implementation tasks may run concurrently, in Stage 2.5a, within each track, and across the tracks.
- Dependencies determine implementation order, not an arbitrary limit on pull requests.
- Each implementation pull request has its own isolated Git worktree and branch. A thread may run several where its environment allows; two threads never share a worktree, branch or pull request.
- Changes to shared files, contracts, migrations, deployment infrastructure and CI workflows are coordinated between the threads that make them. Each shared change has one owning thread and each shared interface one implementation. Ownership sets the order of integration, not when independent work may begin.
- Parallel development is never unvalidated integration. Before any implementation pull request merges: current `main` is fetched and brought into the branch when it has advanced; overlapping changes are resolved and reviewed; the complete required CI suite passes on the resulting commit; an approval of a changed implementation no longer counts; and merges are coordinated so `main` does not advance unnoticed between the final validation and the merge. GitHub's "require branches to be up to date" setting stays off for now; this procedure applies instead.
- Concurrency reflects actual CI capacity, resource availability and review capacity.
- Modules remain independently developed, versioned and released components, built against published Core contracts.
- All existing security, architectural review, verification and release requirements remain in effect. Unrelated implementations are never bundled into one pull request.

This is not authorization to begin Stage 2.6 module implementation before Core 0.2.12 is published *(updated 2026-12-25, Core ADR 0137, and 2026-12-26, Core ADR 0140)*. The two tracks start separately:

- **Track A:** Core, with the Dashboard module installer (Core ADR 0143) and Stage 2 tasks 50, 51 and 53 since Core 0.2.12, and the rest of Stage 2 from M4 on since 2026-12-28 (Core ADR 0160).
- **Track B:** operational modules and their supporting infrastructure, beginning with Signage, once Core 0.2.12 is published.

---

# 24. Definition of Ekklesia 1.0

Ekklesia 1.0 does **not** mean every idea is implemented.

It means:

> The pilot church can operate its normal weekly digital ministry workflows on Ekklesia and can stop using paid Subsplash functionality except Giving, which is intentionally deferred.

At minimum, the production system includes:

- Stable platform/core.
- Responsive Dashboard.
- Configurable branding.
- Repository-based module installation and updates.
- Public email-verified account registration and invitations.
- People/households with Account ↔ Person linking.
- Check-In/Parent Call.
- Roster/Scheduling.
- Media/podcast.
- Calendar/Events.
- Groups.
- E2EE Chat.
- Website/Builder.
- Church-wide email (§3.3, DESIGN §18A; decided 2026-12-27).
- Notifications.
- iOS and Android member app, with its first staff actions (DESIGN §19.4).
- Cloud-hosted central services.
- On-site node.
- Ekklesia-hosted live/video media.
- Signage.
- Required public API/webhooks.
- Classroom module scope/placement explicitly resolved and any 1.0-critical Classroom workflows completed.
- Backup/restore.
- Monitoring.
- Upgrade/rollback documentation.

Giving is intentionally allowed to remain external after 1.0.

Text messaging, SMS and MMS (Stage 11A, §17A), is planned before 1.0, but 1.0 does not require it.
