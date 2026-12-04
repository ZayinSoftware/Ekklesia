# 0105: GitHub is the development home

- Status: **Accepted** (2026-12-04), checked against the completed move. Proposed in this
  repository's first commit on GitHub. Accepting it does not mean the release infrastructure of §3
  exists: its preconditions are unmet, and publishing stays disabled.
- Date: 2026-12-04
- Related: [0053](0053-standalone-module-development-packages.md) and
  [0054](0054-public-package-reads-before-launch.md) (where the public packages are read),
  [0055](0055-corresponding-source-artifacts.md) (corresponding source),
  [0070](0070-one-workflow-releases.md) and [0082](0082-versions-come-from-releases-not-main.md) (releases).
- Detailed by: [0108](0108-github-native-releases-and-npm-staged-publishing.md) (§3: the
  GitHub-native publishing it requires; §4: the first release made on GitHub is 0.2.11). §5 is
  superseded by 0108: the tests use a fake GitHub and an npm staging registry instead of Gitea.

## Context

Ekklesia was developed on a self-hosted Gitea: its repositories, issues, CI runner, npm registry and
releases. The maintainer moved development to GitHub (the `ZayinSoftware` organization) as a change
of host, not of engineering practice. The Gitea instance becomes a private archive.

## Decision

1. **Repositories.** `ZayinSoftware/Ekklesia` (this one), `ZayinSoftware/Signage` and
   `ZayinSoftware/Ekklesia-Module-Template` are canonical. Each starts from a single commit holding
   the reviewed source of its Gitea `main`; earlier history, closed issues and releases stay in the
   archive. Open issues were moved: each GitHub issue names its archived number ("gitea
   Ekklesia#N"), and open security findings went to the private `ZayinSoftware/Ekklesia-Security`.
   `ZayinSoftware/Ekklesia-Test-Fixtures` (public) holds released files that CI downloads as test
   inputs, byte for byte with their corresponding source: the 0.2.8 upgrade scenario of
   `deploy-smoke` downloads the Signage 0.2.0 package from it (`scripts/smoke-deploy.sh`).
2. **CI.** The same workflow and the same eleven required checks run on GitHub-hosted runners. Every
   job has its own machine, so there is no shared Docker daemon and no stale-stack sweep; each job
   still removes its own stacks. No coverage, limit or timeout is lowered for the move.
3. **Publishing is disabled until GitHub-native publishing is ready.** `Release Ekklesia` refuses
   every run in its first step. None of the following exists yet; all of it is required before the
   next release:
   - the public `@ekklesia/*` packages are published to `https://registry.npmjs.org/` under the
     `@ekklesia` organization, through npm trusted publishing (no long-lived token);
   - releases are GitHub releases, immutable once published;
   - the release tooling reads GitHub's release API in place of Gitea's, and the installer
     (`deploy/ekklesia-install`) and module catalog read releases from GitHub;
   - every existing release gate stays.
4. **Versions continue from the releases made on Gitea.** Moving the host does not change the
   release line or any milestone: the 0.3.0 gates of the Stage 2 plan stay as they are. Releases made
   on Gitea are recorded in `.github/earlier-releases.txt`, because their tags are not in this
   repository. Today only the deploy smoke reads it, to decide the version its image is tested as; the
   release tooling does not read it yet (#6), and must before any release so that no version is made
   twice. Which version is the first release made on GitHub is decided separately, with
   GitHub-native publishing.
5. **Kept as technology.** The disposable Gitea that `release-automation`, `package-publication` and
   the installer tests start, and the Gitea release provider in code, stay until GitHub-native
   publishing replaces them.

## Consequences

- Until the first GitHub release, nothing new can be installed with the installer, and modules
  (Signage, the template) cannot resolve `@ekklesia/*` from npm, so their CI waits for that release.
- References to archived issue numbers in existing documentation are tracked in #3.
- `pnpm test:historical-compatibility` checks out commits that exist only in the archive; it runs
  from an archive clone.
