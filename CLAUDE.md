# CLAUDE.md

Guidance for Claude Code (and other coding agents) working in this repository. This file is
intentionally short and durable — it points at authoritative sources instead of restating their
contents, because restated details drift.

## What this repository is

Ekklesia is a modular, self-hosted church platform. **This repository is the platform** — Core, the
API, the Dashboard and display shell, and the public `@ekklesia/*` module-development packages — built
as a strictly layered pnpm/TypeScript monorepo:

- **Core** (`core/`) owns platform infrastructure: identity, database connectivity, migration
  execution, module discovery/lifecycle, devices, and other feature-agnostic services. Core never
  imports a feature module, a surface, or an app.
- **Modules** are independently versioned product packages. First-party modules live in **their own
  repositories** (Signage is `ZayinSoftware/Signage`), build against the published `@ekklesia/*` packages
  (ADR 0053), and reach an installation as a Module Package (ADR 0049) installed into module storage
  outside the image (ADR 0048). No module source lives in this repository; `templates/module` is the
  example, and `modules/` is only an optional, ignored local installed-modules directory. A module owns
  its data, migrations, and **its own domain UI** (ADR 0021), declares capabilities/permissions through
  `@ekklesia/contracts` and `@ekklesia/module-sdk`, and never imports Core, another module, or a
  surface. Manifest v8 permits independently optional primary and full-viewport display artifacts,
  authored in React against the role-neutral `@ekklesia/module-ui-sdk` ABI; database access is the
  Module Database ABI v1 (ADR 0050).
- **Surfaces** (`surfaces/*`) own the containing application shell, navigation, and every
  presentation concern a module does not. The shell **hosts** module UI through the generic loader;
  it never rebuilds a module's domain screens. Surfaces consume public API/client contracts only.

These boundaries are enforced by `pnpm boundaries` (`scripts/check-boundaries.ts`), not just
documented. Read `docs/architecture/repository-boundaries.md` and
`docs/architecture/platform-architecture.md` before proposing any change that crosses a layer.

## Product direction lives in `docs/product/`

The product documents are in `docs/product/`: `PRINCIPLES.md` (the product principles), `DESIGN.md`
(the product-wide design and interface standards), and `ROADMAP.md` (the product's direction, stages,
and intended functionality). Each is authoritative within its domain: read the relevant stages and
sections before designing a change. If this repository's other documentation disagrees with them,
flag the conflict, correct the repository-local documentation where appropriate, and never silently
follow the stale text. Architectural decisions still change only through ADRs (below), and a
product-document change never silently supersedes an accepted ADR. They change only in reviewed pull
requests. A citation such as `DESIGN.md §4` or `ROADMAP §23`, in an ADR or in code, means these files.

Rules from those documents that every change here must respect:

- **Ownership.** Modules own their domain data, behaviour, and UI. Shared resources — displays and
  devices, accounts and identity, roles and authorization, branding, mail, push, storage providers,
  and module installation/lifecycle — belong to the platform, and modules consume them.
- **Privacy.** A change that touches people's information gets a privacy review: `PRINCIPLES.md` §17B says
  which changes those are and which five questions the pull request answers. Convenience is not a reason
  to weaken a promise there.
- **Branding.** Normal user-facing UI never hard-codes "Ekklesia"; product identity comes from
  installation branding (ADR 0046). The one exception is ADR 0144's stand-ins, the name and icon the
  Dashboard shows until the church sets its own, which live in `product-identity.tsx` alone. Package
  names, diagnostics, logs, and developer tooling may name it.
  Existing hard-coded shell strings are known debt for Stage 1, not a pattern to copy.
- **Visual direction.** Simple, minimal, and calm; responsive for phone, tablet, and desktop; light,
  dark, and system modes. Normal UI colours come only from the shared design tokens
  (`@ekklesia/design-tokens`, ADR 0039) — never a hard-coded colour. The look is Windowlight
  (`DESIGN.md` P1, ADRs 0145 to 0147): it is decided and not built. No page moves to it until the
  maintainer starts that work, and then in the order `DESIGN.md` P13 gives.
- **Pages.** Before you build or change a page, read `DESIGN.md` Part 1 (P1 to P14): the page frame,
  lists, controls, feedback, and which shared component to use. Improve a shared component rather than
  copy it.
- **No browser-native dialogs.** `window.alert`, `window.confirm`, and `window.prompt` are prohibited
  in product UI. Destructive actions use in-product confirmation proportional to their impact.
- **Displays are platform-owned.** A screen starts at the platform's own `/display/setup`, whatever
  modules are installed, and is paired in **Settings → Displays** (ADR 0064, ADR 0065); the sidebar
  is navigation only. Signage's own display roster is still a transitional implementation
  that Stage 1 replaces with the platform's displays. Keep existing paired displays working across
  any change, and do not build a theme editor or display features beyond what a task asks for early.

## ADRs are authoritative

`docs/architecture/decisions/` records durable architectural decisions. **Accepted ADRs are
immutable except for status and cross-reference corrections** — do not edit their content to fit a
new change. A changed decision gets a new ADR that supersedes the old one. Read the full ADR index
(`docs/architecture/decisions/README.md`) and every ADR relevant to the area you are touching
before designing a change; do not assume this file's summary of any decision is complete or
current.

## Read before you design

At minimum, read the current versions of:

- `docs/architecture/decisions/README.md` and every ADR relevant to your change
- `docs/architecture/platform-architecture.md` and `docs/architecture/repository-boundaries.md`
- `README.md` (what Ekklesia is and does today) and `docs/development/progress.md` (what has been
  built, in detail; add what your change lands there, not to the README)
- `docs/product/ROADMAP.md`, `docs/product/DESIGN.md`, and `docs/product/PRINCIPLES.md` (current
  product direction; see above)
- `docs/development/repository-workflow.md` and `docs/development/testing.md`
- `CONTRIBUTING.md`

These files change as the platform evolves. **Inspect the actual current repository state
(source, tests, package.json scripts, CI workflow) before relying on anything in this file or in
your own memory of a prior session** — treat stale assumptions as a bug to catch, not a shortcut.

## Working conventions

- The canonical repositories are on GitHub under the `ZayinSoftware` organization:
  `https://github.com/ZayinSoftware/Ekklesia.git` (this one), `ZayinSoftware/Signage`, and
  `ZayinSoftware/Ekklesia-Module-Template` (ADR 0105). A local clone may be behind the server:
  `git fetch --prune --tags` and branch from `origin/main`, never from whatever is checked out.
  Publishing happens only through the `Release Ekklesia` workflow, started by a listed maintainer
  (ADR 0108).
- One branch per PR, off an up-to-date `origin/main`. Never commit or push directly to `main`, never
  merge a PR, and never change branch-protection settings. `main` merges only through its merge
  queue (ADR 0110). Add a PR to the queue only as ADR 0110 §4 allows: the maintainer has approved its
  latest commit, every required check passed on it, nobody asked to hold it, and its overlap review is
  done. GitHub performs the merge. Never use a bypass and never move a PR to the front of the queue.
- Independent tasks may run concurrently; dependencies decide the order, not a limit on open PRs
  (ADR 0106). Work each PR in **its own Git worktree and branch**, never one another thread is
  using. Before changing shared files, contracts, migrations, deployment infrastructure, or CI
  workflows, coordinate with any other thread that changes them; a shared interface has one owner
  and one implementation. Before a PR enters the merge queue, fetch `main` and review its
  overlaps with everything merged since the branch last took `main` and with every PR ahead of it in
  the queue; where they overlap, wait for the other to merge, bring `main` into the branch, and
  resolve and review them. The queue then runs the complete required CI suite on the resulting
  commit, or reuses a pull request run that passed it on exactly the same files (ADR 0106 rule 5, as
  ADR 0110 §3 and ADR 0120 meet it). How many tasks run at once follows CI, resource,
  and review capacity. This governs scheduling only: it authorizes no work (Stage 2.6's module
  implementation, and Stage 2 tasks 50, 51 and 53, start once Core 0.2.12 is published, pre-release
  as it is; the Dashboard module installer comes next in Core; the rest of Track A no longer waits
  for Stage 2.5a, but a church's use of an installation does; ADR 0137, ADR 0140, ADR 0143, ADR 0160),
  and every security, review, verification, and release requirement here still applies.
- Never create or push a release tag, and never start the `Release Ekklesia` workflow. A release is
  made only by that workflow, started by hand by a maintainer listed in
  `.github/release-maintainers.txt` (ADR 0070): there is no version-bump pull request and no manual
  tagging. `main` states its line's development version (`0.2.0-development`, ADR 0082); released
  versions come only from release tags and published releases. Never write a release version into
  `main`, and change the line (`pnpm release:set-line`) only in a reviewed pull request that starts a
  new minor line.
- A change that needs both a platform contract change and a module change is two PRs: Core first, on
  its own branch, with the compatibility boundary stated explicitly; then the module. Do not copy
  platform logic into a module to avoid making the correct Core change.
- Keep PRs focused on one bounded slice. Record major architectural changes in an ADR rather than
  burying them in an implementation.
- Add or update tests when you change a contract or architectural rule. New behavior needs new
  test coverage, not just a passing existing suite.
- Errors that reach a user, log, CLI, or `pnpm doctor` output must be sanitized: never expose
  secrets, connection strings, raw SQL, raw driver/exception messages, stack traces, causes, or
  machine-specific paths. Match the sanitization pattern already used by
  `core/src/migrations/runner.ts` and `core/src/diagnostics/doctor.ts` rather than inventing a new
  one.
- Never run a database migration automatically (on import, on startup, in a test that isn't
  explicitly a migration test, or as a side effect of an unrelated command). Migrations are always
  an explicit, operator-invoked action.
- Report what you find. A defect, flaky test, documentation/ADR conflict, or CI problem outside the
  task at hand gets an issue in the repository it belongs to, as soon as you find it. Search for an
  existing issue first; something fixed in the same PR goes in that PR's description instead. Be
  descriptive: what you saw, the evidence (run and job links, commit, file and line), how to
  reproduce it, the impact, and options, and never a secret. Label it with the organization label
  for the agent that found it, `found-by/claude` or `found-by/codex` (an agent that cannot apply
  labels ends the body with a line saying so), leave it unassigned, and list what you filed when you
  report back.

## Canonical verification commands

Run from the repository root; `package.json` is the source of truth if this list and the file
ever disagree:

- `pnpm verify` — the full code-only gate (format, lint, boundaries, typecheck, tests, module and
  migration validation, identity schema drift check, build). Docker-free; never touches a live
  database.
- `pnpm test:migrations:integration` — live, disposable-PostgreSQL evidence: migration discovery,
  planning, and execution, plus the `apps/api` HTTP transport (signup, sign-in, principal
  resolution, sign-out). Requires Docker. Run this for any change touching either area.
- `pnpm test:package-release` — builds the public `@ekklesia/*` package train, proves it
  reproducible, and proves a standalone module consumes exactly those tarballs. Publishes nothing.
  Run it for any change to the public packages or their release tooling.
- `pnpm test:package-publication` — stages, approves, verifies and promotes release trains with the
  real npm through a disposable npm staging registry (Docker) and proves the publication tool. Never
  the real registry. The real publication is the `Release Ekklesia` workflow only; never run
  `scripts/publish-package-train.ts` or `scripts/release.ts` against the real registry or repository
  without the user's explicit intent.
- `pnpm test:release-automation` — runs every phase of the release automation against a fake GitHub
  with the real rulesets and the npm staging registry (Docker). Run it for any change to
  `scripts/release*.ts`, `.github/workflows/release.yml`, or the version files they edit. It includes
  `pnpm test:module-release`, the proof of the release tool first-party modules run
  (`scripts/module-release/`, ADR 0141), which needs Python and no Docker.
- `pnpm doctor` — read-only local readiness report. Never treat it as a substitute for `pnpm
  verify` or the integration suite.
- `pnpm migrations:plan` / `pnpm migrations:apply` — read-only planning vs. mutating execution
  against `DATABASE_URL`. Never run `migrations:apply` without the user's explicit intent.
- `pnpm api:start` — starts the identity HTTP transport against an already-migrated `DATABASE_URL`.
  It never applies migrations itself. Never run it without the user's explicit intent.

## When you're unsure

If a task would require weakening an existing ADR's guarantee, introducing a second mechanism
where one already exists (a second migration runner, a second discovery path, a second config
system), or exposing something the boundary checker currently blocks, stop and surface the
conflict instead of working around it.
