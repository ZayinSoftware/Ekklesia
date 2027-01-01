# 0046: Ekklesia's branding is never forced on an installation

- Status: **Accepted** (2026-11-30). Revised and approved with ADR 0102 (decision A1, #303, PR #319),
  on independent review and the maintainer's final approval. Its implementation is ADR 0102's slice
  S4, complete on 2026-12-06 (PRs #85, #86, #113 and #114; see 0102's status), which resolves #9
  (#101 on the former host).
  - **The principle is unchanged.**
  - **Revised:** *How installations configure it*. It first proposed a name read from configuration
    once, at startup, and rendered into the page. That conflicted with DESIGN.md's branding, which
    is edited in Settings at run time (#101). The section now gives the run-time model.
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: with keyholders named, two of them agree to a new church name. The
  first name, and any before that, saves as today.
- Date: 2026-10-03; revised 2026-11-30
- Amended by [0145](0145-windowlight-materials-backgrounds-and-accessibility.md): once it is built, a church's visual identity also has a background and an amount
  of glass. The principle is unchanged.
- Amended by [0170](0170-core-draws-the-churchs-emails.md) (2026-12-30), once it is built: *How installations
  configure it*: Settings → Branding also holds the look of the church's emails. The principle is unchanged.
- Related: [ADR 0021](0021-modules-as-hostable-products.md),
  [ADR 0034](0034-host-owned-browser-authentication.md),
  [ADR 0037](0037-host-provided-outbound-email.md),
  [ADR 0038](0038-email-verification-and-password-recovery.md),
  [ADR 0039](0039-shared-design-tokens-and-elements.md),
  [ADR 0043](0043-display-offline-code-fallback.md),
  [ADR 0045](0045-split-dashboard-and-api-origins.md),
  [ADR 0102](0102-stage-2-5a-installation-and-operational-setup.md)

## Context

Ekklesia is software a church runs for its own people. The people who use an installation (members,
visitors, volunteers running a screen) know the church, not the software behind it, and the church
decides how it presents itself to them. Today the platform names itself in places those people see:
the sign-in screen asks them to "Sign in to Ekklesia", the Dashboard's heading and page title read
"Ekklesia", emails ask them to verify "your Ekklesia email address", and an offline screen in the
sanctuary says it is "waiting for Ekklesia".

None of those were decided; they accumulated. This records the rule they should have followed, so
every later screen, message, and module is held to it.

## Decision

### The principle

**Ekklesia's branding is never forced on an installation.** Anything a member, visitor, or volunteer
can see is configurable by the installation and removable entirely. That includes, and is not
limited to:

- page titles, headings, and the name of the application in a browser tab, an installed web app, or
  a bookmark;
- sign-in, verification, recovery, and every other authentication screen;
- emails: the sender's display name, the subject, and the body;
- display screens, pairing screens, and offline and failure screens on a display;
- error pages and error messages a person reads;
- application names and icons, and any "powered by" or attribution text.

"Removable entirely" means an installation can show its own name, or no product name at all, and in
either case no screen or message a person sees names Ekklesia.

### What is exempt

Internal identifiers are not branding and stay as they are: package names, module ids, URL paths
(`/api/v1/…`, `/assets/ekklesia-dashboard/…`), HTTP header names, environment variable names, cookie
names, CSS custom property names, element ids and `data-` attributes, storage, cache, and database
names, and log field names. A person can find them only by opening developer tools or reading
configuration, and renaming them would break installations for no one's benefit.

Tooling an operator runs to administer the installation (the command-line tools, Doctor, server logs,
and startup messages) names the software being operated, as a package name does, and is exempt too.
So are messages written only for developers: thrown errors that reach a console and never a page, and
build-time diagnostics for module authors.

### How installations configure it

*Revised 2026-11-30 (ADR 0102, decision A1).*

- **The installation's name and branding are platform settings,** stored by Core and edited in the
  Dashboard:
  - Settings → General holds the name;
  - Settings → Branding holds the logo, and whether the name and the logo are shown.

  No product name is ever a default.
- **Pages read them at run time,** from one public endpoint, and never have them rendered in at
  startup. So the image stays generic, nothing is decided at build time, and the page's fixed bytes
  and `ETag` are unaffected. A change shows without a restart.
- **With no name configured, the wording is neutral** ("Sign in", "Verify your email address",
  "Waiting for the server") rather than falling back to "Ekklesia". The default installation therefore
  names nothing, which is what makes the principle checkable: a test can render every person-facing
  screen and message with no name configured, and fail on any occurrence of "Ekklesia".
- **Email** uses the installation's name in its subject and body. The sender's display name comes
  from the mail configuration (ADR 0102 §10), and falls back to the installation's name.
- **Visual identity follows the same rule.**
  - The platform ships no logo, favicon or icon.
  - An installation's own logo is shown only when it supplies one, and can be removed.
  - An uploaded SVG is untrusted, and is shown only as an image (ADR 0102 §9).
  - Colours and type are the installation's theme (ADR 0039), not a mark.

ADR 0102 §9 gives the first implementation: its storage, the endpoint, the logo's limits and safety,
and who may change it.

### It applies to modules

A module's user-visible text follows the same principle. A module that names its host ("Open the
Ekklesia Dashboard") also ties itself to one host, which ADR 0021 already asks modules not to do.
Modules refer to the host generically ("the Dashboard") or not at all.

## Consequences

- Every person-facing string that names the platform today becomes either the configured name or
  neutral wording. ADR 0102's slice S4 makes that change and adds the test that keeps it true.
- New screens, emails, and modules are reviewed against this rule; "Ekklesia" in a person-facing
  string is a defect.
- Internal identifiers, operator tooling, and developer diagnostics keep the name, so nothing
  operational is renamed.
- An installation that wants to credit Ekklesia can do so in its own words; the platform never
  inserts that credit.

## Alternatives

- **Keep "Ekklesia" as the default and let installations override it.** Rejected: an installation
  that never thought to configure it would show the software's name to its people, which is forcing
  it by default, and "no occurrence of Ekklesia" could not be tested in the default state.
- **Rename internal identifiers too.** Rejected: invisible to the people this protects, and costly
  to every installation and module.
- **A configurable "powered by" line, on by default.** Rejected for the same reason as the first
  alternative.
- **Per-string customization of every message.** Not needed for this principle: one installation
  name and neutral wording remove the product's name everywhere. Richer copy customization, if
  wanted, is separate work.

## Deferred

- Icons, favicons, a web app manifest, and separate light and dark or compact logos. One logo comes
  with ADR 0102.
- Translation and per-string copy customization.
