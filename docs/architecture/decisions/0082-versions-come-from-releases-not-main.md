# 0082: Released versions come from release tags and published releases; main states only its development line

- Status: Accepted
- Date: 2026-11-11
- Supersedes, in part: [0070](0070-one-workflow-releases.md): "`main` is not written to … its version
  fields stay at the base of the line, and lag the latest release", the consequence "`main`'s version
  fields lag releases", and its minor-release path ("main already carries the version, and Release
  Ekklesia releases that commit as it is"). Everything else in 0070 stands.
- Related: issues #170 (the smoke's version at a release tag) and #172 (main's version metadata)

## Context

ADR 0070 left `main`'s version files at whatever a reviewed pull request last set: after v0.2.10 was
released, `main` still said 0.2.6. A later correction set it to 0.2.10, and a proposal (closed
unmerged) would have opened a pull request after every release to keep it there. Both treat `main`'s
files as a record of the latest release, which they can never reliably be: the release commit is not in
`main`'s history, so `git describe` does not see release tags, and a release finishes before any
follow-up merges.

The version is also read by code: Core checks every module's `compatibility.platform` and
`compatibility.moduleSdk` against the platform's own version (ADR 0028, Stage 2 task 2), the doctor's
upgrade check reads it, and the packer checks a module's SDK range. A development build must keep doing
all of that without claiming to be a release.

## Decision

1. **Released versions come from release tags and published releases** (the tags `v<version>` with
   their `release/v<version>` branches, the Gitea releases, and the registry's package versions).
   The release workflow reads the latest release from them, never from `main`'s files and never with
   `git describe`. Nothing at run time contacts Gitea.
2. **`main` states its line's development version, `<major>.<minor>.0-development`** (today
   `0.2.0-development`), in every file a release edits: the root and platform packages, and the
   standalone fixture's train ranges and packer pin. It is valid SemVer, so `pnpm` and `workspace:`
   ranges work unchanged, and it names a line, never a release. It changes only in the reviewed pull
   request that starts a new minor line (`pnpm release:set-line 0.3`), never on a patch release, and
   never after a release.
3. **The release workflow injects the exact version.** One run validates the requested version (it must
   be in `main`'s line and the next release of that line after every tag and published version, or
   `<line>.0` for a line with none), writes it into the release commit (`main`'s tip plus the version
   edit, nothing else), builds and proves it, publishes the train, tags it, and publishes the release.
   It writes nothing to `main` and opens no pull request.
4. **A development build is checked as an explicit, validated compatibility target.** The contracts
   source declares `DEVELOPMENT_COMPATIBILITY_TARGET` (today `0.2.10`): the release whose capabilities
   a development build of this source is known to provide. Wherever a module's `compatibility.platform`
   or `compatibility.moduleSdk` is evaluated (`isVersionCompatible`: discovery, the doctor, the
   packer's SDK check), a development version is checked as that release, exactly. So
   `0.2.0-development` runs Signage (`>=0.2.10 <0.3.0`), the template (`>=0.2.10`), and Signage 0.2.0
   (`^0.2.6`), and refuses `>=0.2.99 <0.3.0`, `>=0.2.11`, and `^0.3.0`: a development build never
   assumes a future release's capabilities. The target must be a release of the development line,
   no lower than the first release that reads the newest manifest version the code reads (both are
   tested); without a valid target a development build meets no range (fail closed). It is raised only
   by a reviewed change that adds the capabilities, and `pnpm release:set-line` moves it to `<line>.0`
   with the line. It is never a release's identity: a release is checked as its own exact version.
5. **Build identity is explicit.** A running platform is a release (its exact version) or a development
   build (its development version plus its Git revision, `0.2.0-development+<revision>`). `pnpm doctor`
   reports it (`platform.build`), and warns when a production environment runs a development build. An
   image records its revision (`EKKLESIA_BUILD_REVISION` from the `REVISION` build argument).
6. **Where CI must test one exact release, it says which.** The release gate tests the release commit;
   the deploy smoke tests the next release of `main`'s line, read from the tags, and a release commit
   as itself (#170). Neither guesses: unreadable tags fail the smoke.

## Alternatives

- **Keep `main` at the latest release (a correction, or a pull request after each release).**
  Rejected: it is a second record of what tags already record, always one merge behind, and a
  release's follow-up waits on a person.
- **A version-free placeholder (`0.0.0-development`) on `main`.** Rejected for the platform: module
  ranges could not be checked against it at all, so every development build would refuse every module.
- **Accept any range that admits some release of the development line.** Rejected: a development
  build of 0.2 would run a module needing `>=0.2.99 <0.3.0` before those capabilities exist. The
  explicit target fails closed instead.
- **Derive the version at build time from tags (`git describe`).** Rejected: release tags are on
  release commits outside `main`'s history, and a build must not need the network.

## Consequences

- No version change follows a release; `main`'s files change only when a minor line starts.
- A development build reports itself as one, everywhere it reports a version.
- A development build is checked as its declared target, and refuses a module that needs a later
  release until a reviewed change raises the target; exact checks happen where an exact version is
  given (releases, the release gate, the deploy smoke).
- `deploy/README.md` no longer spells a version; the image takes it from the files of what is built.
- The release automation's "tree" mode (releasing a commit of `main` as it is) is gone: every release
  commit is a version edit.
