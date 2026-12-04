# 0105: GitHub is the development home

- Status: **Proposed** (2026-12-04), in this repository's first commit on GitHub.
- Date: 2026-12-04
- Related: [0053](0053-standalone-module-development-packages.md) and
  [0054](0054-public-package-reads-before-launch.md) (where the public packages are read),
  [0055](0055-corresponding-source-artifacts.md) (corresponding source),
  [0070](0070-one-workflow-releases.md) and [0082](0082-versions-come-from-releases-not-main.md) (releases).

## Context

Ekklesia was developed on a self-hosted Gitea: its repositories, issues, CI runner, npm registry and
releases. The maintainer moved development to GitHub (the `ZayinSoftware` organization) as a change
of host, not of engineering practice. The Gitea instance becomes a private archive.

## Decision

1. **Repositories.** `ZayinSoftware/Ekklesia` (this one), `ZayinSoftware/Signage` and
   `ZayinSoftware/Ekklesia-Module-Template` are canonical. Each starts from a single commit holding
   the reviewed source of its Gitea `main`; earlier history, issues and releases stay in the archive.
2. **CI.** The same workflow and the same eleven required checks run on GitHub-hosted runners. Every
   job has its own machine, so there is no shared Docker daemon and no stale-stack sweep; each job
   still removes its own stacks. No coverage, limit or timeout is lowered for the move.
3. **Publishing is disabled until GitHub-native publishing is ready.** `Release Ekklesia` refuses
   every run in its first step. Before the next release:
   - the public `@ekklesia/*` packages are published to `https://registry.npmjs.org/` under the
     `@ekklesia` organization, through npm trusted publishing (no long-lived token);
   - releases are GitHub releases, immutable once published;
   - the release tooling reads GitHub's release API in place of Gitea's, and the installer
     (`deploy/ekklesia-install`) and module catalog read releases from GitHub;
   - every existing release gate stays.
4. **Versions continue from the releases made on Gitea.** Moving the host does not change the
   release line or any milestone: the 0.3.0 gates of the Stage 2 plan stay as they are. Releases made
   on Gitea are recorded in `.github/earlier-releases.txt`, read beside the tags, so no version is made
   twice although their tags are not in this repository. Which version is the first release made on
   GitHub is decided separately, with GitHub-native publishing.
5. **Kept as technology.** The disposable Gitea that `release-automation`, `package-publication` and
   the installer tests start, and the Gitea release provider in code, stay until GitHub-native
   publishing replaces them.

## Consequences

- Until the first GitHub release, nothing new can be installed with the installer, and modules
  (Signage, the template) cannot resolve `@ekklesia/*` from npm, so their CI waits for that release.
- Accepted ADRs that link to the previous host keep those links (they are immutable); the links
  stop resolving publicly when the archive becomes private.
- `pnpm test:historical-compatibility` checks out commits that exist only in the archive; it runs
  from an archive clone.
