# 0130: Settings → System reads the installation report

- Status: **Accepted** (2026-12-20, 19:37 UTC, when the maintainer accepted this ADR). Proposed
  2026-12-20 in the pull request that builds it (#306). It records the maintainer's decisions of
  2026-12-20:
  - **16:41 UTC:** basic System information goes into 0.2.11 ("system does nothing. for the first
    github release it should have some basic information").
  - **16:51 UTC:** of the plan's two options, System also shows the last backup and the certificate
    dates (option B), which needs the installer's report in the API, not version and modules alone.
  - **Amended by [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) (2026-12-25):** the
    Backups card and the route's `state` have six states in place of the first three (§1, §3).
  - **Amended by [0152](0152-the-platform-is-updated-from-the-dashboard.md) (2026-12-28), once it
    is built:** System also updates the platform, and shows the update's state and a history (§1, §3).
  - **Amended by [0161](0161-when-the-dashboard-may-have-a-public-address.md)
    (2026-12-29), once it is built:** System also says where the installation is reached, and whether its
    public address is open (§3).
- Date: 2026-12-20
- **Amends [0102](0102-stage-2-5a-installation-and-operational-setup.md) §3** ("Doctor reads a copy
  the installer writes for it": the API reads it too) **and §16** (where slice S10c mounted that copy:
  into `migrate` alone).
- **Amends [0097](0097-settings-accounts-and-access.md) §11** (decision D6: System showed only
  permission review's card). The card stays, above what this ADR adds.
- **Related:** DESIGN.md §9.5 (About this instance) and §2.9 (concise by default); ROADMAP's Stage 1
  completion milestone, which keeps the rest of Settings → System (below); Core issue #299.

## Context

Settings → System is a placeholder: "Details aren't shown here yet", with permission review's card
above it when something waits. The maintainer's review of 2026-12-20 asked for basic information on
it before the first GitHub release.

The API already knows the build (its version, ADR 0082) and each installed module's version and
whether this process started it. It does not know whether backups run or when certificates expire:
only the installer does, and it writes that to the installation report (`<STATE>/report/`,
`installation-report.ts`), which is mounted read-only into `migrate` alone, where Doctor reads it.
The report holds no path, device name, storage identifier, address or credential, by its own rule.

## Decision

### 1. What System shows

One read-only page, four cards, each one short line (DESIGN.md §2.9). It changes nothing.

| Card | Shows |
| --- | --- |
| Version | A release's version, or "Development build" with its version and revision (ADR 0082) |
| Backups | "Backed up" and when, "Needs attention", "Not set up", or "Not reported" |
| Certificates | "Valid" until the earliest expiry, "Needs attention", or "Not reported" |
| Modules | Each installed module's name, version, and "On", "Off" or "Can't start"; "Restart needed" when a change waits for one |

- A card that needs attention says where the reason is ("The server's status shows why."). It
  never names a check, a path, a run, or any other implementation term.
- The Settings landing page's System line is the version, and names only what needs attention.
- Permission review's card stays on top (0097 §11).

### 2. Who sees it

The platform owner alone, as Settings already decides for System: through the one owner gate
(`platform-owner-gate.ts`). Anyone else is refused (`403`), and a cross-site request too.

### 3. The route

`GET /api/v1/installation/system`, answered `no-store`, with exactly:
`{ version, channel, modules: [{ id, name, version, state, restartRequired }], backups: { state,
lastSuccessAt? }, certificates: { state, validUntil? } }`.

- **The same verdict as Doctor.** One Core function, `installationSystemSummary`, turns the report
  into these states with Doctor's own checks (`backup.recent`, `certificates.internal` and
  `certificates.public`). Only a passing check is shown as fine. System says less than Doctor,
  never something else.
- **Read on each request.** The report is small (at most 64 KiB) and replaced whole, so the API reads
  it afresh each time; nothing restarts when it changes.
- **Never the report itself.** The answer carries states, one backup time and one expiry date. An
  unreadable report is "Needs attention", never "fine". No report at all, as in a manual deployment,
  is "Not reported". A failure to read the module records is a sanitized `503`.

### 4. The mount

The installer mounts `<STATE>/report` read-only into `api` exactly as into `migrate`: the same
variable (`EKKLESIA_INSTALLATION_REPORT_FILE`), the same target, the same read-only bind that Compose
never creates. No other service gets it.

Modules run in the API's process (ADR 0084 §3), so every installed module can now read the report, as
module code in `migrate` already could. The report's rule that it holds nothing sensitive is what
makes that acceptable, and every future section of the report must keep it, because the API sees
them all.

### 5. Existing installations

The next install run rewrites `resources.yaml` and recreates `api` once, to add the mount; every
other container keeps running. The installer suite proves this, and that `api` and `migrate` each see
the report, read-only, and nothing else does. An older release's installer, as a rollback runs it,
writes `resources.yaml` without the mount, and that release's API does not read the report.

## Consequences

- DESIGN.md §9.5 is met in part: the platform version, the installed modules and their versions, and
  two health facts. Doctor in the browser, storage encryption, operating-system details and the
  platform's own update are not on System yet; they stay with ROADMAP's Stage 1 completion milestone
  (the update beside the version, as [0127](0127-installed-modules-and-their-updates-are-one-page.md)
  decides).
- A church's owner sees a backup or certificate problem in the Dashboard, not only at the terminal.
- The report reaches one more process. Its no-secrets rule, already tested on every installer run,
  now protects the API as well.

## Verification

- Core: `installationSystemSummary` for every backups and certificates state, an unreadable report,
  and no report.
- API: owner-only, cross-site refused, `no-store`, the version for a release and a development build,
  modules sorted by name, the real report file read afresh, an unreadable one shown as attention with
  nothing of it leaked, and a `503` for a failed module read; and the real composition against
  PostgreSQL (`installation-http.integration.ts`).
- Shell: each state's words, the refused and failed pages with Retry, the landing line, and a strict
  parser that refuses any other shape.
- Installer suite (CI `installer`): `api` and `migrate` each see exactly the report, read-only, where
  the variable says; `audit`, `postgres` and `object-storage` are not given it; an installation from
  before the report gains it with only `api` recreated.
