# 0141: New first-party modules are trusted before their first release, and share one release tool

- Status: Accepted on the maintainer's approval of the pull request that adds it; Proposed until then.
  Amended by [0159](0159-a-module-release-asks-for-one-approval.md): a module has two release
  environments, `release` for the one approval and `release-app` for the App's key (§6).
- Date: 2026-12-26
- Amends [0108](0108-github-native-releases-and-npm-staged-publishing.md) §12 (the module-ranges
  gate) for one case it does not name: a listed module that has made no release yet.
- Leaves unchanged:
  - what an installer checks before it accepts a module's release
    ([0108](0108-github-native-releases-and-npm-staged-publishing.md) §18), and that nothing overrides
    the module-ranges gate (§12);
  - how Signage releases today (its own ADR 0016).
- Related: [0049](0049-ekklesia-module-package-v1.md) (the Module Package),
  [0137](0137-module-work-starts-once-0-2-11-is-published.md) and
  [0140](0140-module-work-and-encryption-tasks-start-once-0-2-12-is-published.md) (module work has started).

## Context

Announcements and Calendar are the first modules after Signage, and more follow. Two things about a new
module's first release were only ever decided for Signage.

**Trust.** An installer accepts a module's release only from a repository it already knows. The
repositories and their numeric IDs are part of each Ekklesia release (0108 §18), so a module's first
release can be installed only by an Ekklesia release made after the module was added. The same list
drives the module-ranges gate, which refuses to release Ekklesia while a listed module has no release
it can read. Adding a new module would therefore stop every Ekklesia release until the module had
released, and leaving it out would make the module wait for the Ekklesia release after its own.

**Tooling.** Signage's release tool and its tests are about 5,700 lines of Python. They hold a release
App's token and decide what is signed. Copied into every module, each fix would have to be made once
per repository, and a module that missed one would keep releasing with the old code.

## Decision

1. **A first-party module is added before its first release.** One reviewed pull request adds it to
   four places, which tests keep consistent: `.github/first-party-modules.txt`; the pinned signers in
   `deploy/scripts/release-authorization.mjs`, by its numeric repository and owner IDs; the installer's
   `deploy/module-catalog`; and `unreleased` in `.github/first-party-module-releases.json`.
2. **`unreleased` is a reviewed statement that the module has made no release**, and the gate relies on
   it only while GitHub's own records bear it out:
   - the repository is the one the verifier pins, by name and by numeric repository and owner IDs. A
     repository re-created under the name has no releases either, and is refused;
   - GitHub lists no published release of it, under any tag;
   - no release of it was ever begun: it has no `v*` tag, no `release/v*` branch and no
     `release-authorization/v*` branch. A module's release workflow creates the first two before it
     authorizes anything, and keeps the authorization on the third before it publishes. Rulesets stop
     everyone from deleting them, and the workflow publishes nothing until an administrator has verified
     those of the third. A release that disappears from GitHub's list is therefore still seen.

   No installation can then run a release of the module, so there is nothing to strand. From the first
   release on, the statement counts for nothing, whether or not its entry was removed: the gate reads
   and verifies the release as 0108 §12 says, and refuses what it cannot verify or read. A listed
   module with no release and no statement is refused, as today.
3. **An interrupted first release has a way forward.** While it is unfinished, Ekklesia is not released:
   the module's release is finished first, by running its workflow again. If it is given up before it was
   authorized, its tag and branch stay behind, and a reviewed pull request here names that version under
   the statement's `abandoned`, as the module's own `.github/unfinished-releases.txt` does. A kept
   authorization is never excused: installers would accept that release, so it is finished, or the
   module releases a later version.
4. **Every first-party module proves the same five things before its release is authorized**, the ones
   Signage's release proves: `release-commit`, `module-package`, `integration`, `corresponding-source`
   and `published-bytes`. They are written once in the verifier.
5. **This change adds Announcements and Calendar.** Being listed gives them nothing else. An installer
   still requires a published, immutable release, signed by the module's own `release.yml` on its
   protected `main`, and still installs only the module, version and SHA-256 the operator pinned.
   Neither repository has a release workflow yet, so neither can sign anything.
6. **First-party modules share one release tool, kept in this repository.** It is Signage's tool made
   independent of the module's name. A module's workflow fetches it from a released Ekklesia at a full
   commit, as Signage's already does for the verifier, and runs it from there. Each module has its own
   `release.yml`, because the signing identity is that repository's workflow, but its text is the tool's
   own copy, unchanged, and the tool refuses to release from any other. Each module also has its own
   release App, `release` environment and records. The tool is a separate change, with its tests, and
   passes a security review before any module uses it.
7. **Signage keeps its own copy until the maintainer decides to move it.** Its first GitHub release does
   not wait for this.

## Consequences

- An installation on the next Ekklesia release can install Announcements and Calendar as soon as each
  has released.
- A module's first release waits for the Ekklesia release that carries the shared tool. That is the same
  release its installers need, so nothing new is waited for.
- The next first-party module is one small pull request here, before its first release.
- A fix to the release tool reaches a module when it moves its pin, in a reviewed pull request there.
- The gate's one new answer, "no release yet", is limited to modules a reviewed file names. It rests on
  the pinned identity, and on refs nobody may delete, not on GitHub's list of releases alone. It ends
  with the module's first release.
- A first release that is begun and not finished stops Ekklesia's next release until it is finished or
  recorded as abandoned.

## Alternatives considered

- **Treat any listed module without a release as unreleased.** Not chosen: a module whose releases
  disappeared, or were listed wrongly, would pass unnoticed.
- **Rely on the list of releases alone.** Not chosen: an empty list says that nothing is published now,
  not that nothing ever was.
- **Add a module only after its first release.** Not chosen: nobody could install that release until the
  next Ekklesia release.
- **Trust every repository in the organization.** Not chosen: a new or renamed repository would be
  trusted without review.
- **Copy Signage's tool into each module, through the template.** Not chosen: security-sensitive code
  would drift between repositories.
- **Publish the tool as an npm package.** Not chosen for now: it would hold a release token, and the
  pinned Ekklesia release already reaches every module without another published package.
