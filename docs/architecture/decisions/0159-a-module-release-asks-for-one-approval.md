# 0159: A module release asks the maintainer once, before anything is written

- Status: Accepted on the maintainer's approval of the pull request that adds it; Proposed until then.
- Date: 2026-12-28
- Amends:
  - [0108](0108-github-native-releases-and-npm-staged-publishing.md) §14 (D11), for the modules that use
    the shared release tool: what the `release` environment holds, and which jobs run in it; and §10, for
    the same modules: a draft prepared on GitHub no longer supplies a release's title and notes;
  - [0141](0141-new-first-party-modules-are-trusted-before-their-first-release.md) §6: a module has two
    release environments, not one.
- Leaves unchanged:
  - how Ekklesia itself is released (0108 §1, [0124](0124-npm-approval-wait-runs-in-its-own-job.md));
  - what an installer checks before it accepts a module's release (0108 §18), one authorization per
    version (§20), and that only `authorize` can sign and holds no App token (§19);
  - how Signage releases until it takes up the shared tool (its own ADR 0016).

## Context

Nothing like npm's attended approval stands between a module's release run and its immutable release, so
0108 §14 has the `release` environment ask the maintainer. The environment also holds the release App's
key, and three jobs of a release ran in it: `record`, `authorize` and `finalize`. GitHub asks for each job
that enters such an environment, so every release asked three times, minutes apart, and the second and third
answers decided nothing the first had not. After the first module's release run began, the maintainer asked
for one approval (2026-12-28).

The jobs cannot become one: the job that signs must not hold the App's token (0108 §19). The jobs before
and after it both need the App's key. So one approval means that the key no longer sits behind it.

## Decision

1. **A release asks once, in a job of its own.** `approve` runs in the `release` environment after `prepare`
   has proven the whole release, and before anything is written. `record`, `verify`, `authorize` and
   `finalize` all need it. A refused run leaves nothing behind: no draft, no branch, no tag, and it spends
   no version. A run that resumes a version says in its summary that an earlier run made its branch or tag.
2. **The approval holds nothing.** `approve` has no permission, secret or variable, and runs none of the
   module's code. `prepare`'s summary says what is approved: the version, its commit, its files, its title
   and its notes.
3. **What is published is what was shown.** Every later job takes the files, the title and the notes only by
   the SHA-256s `prepare` reported. `prepare` cannot read a draft, so it cannot show one's text: a draft with
   a title or notes of its own is refused before anything is written, unless the maintainer typed what
   replaces it. `finalize` publishes the approved title and notes. If the draft's were changed after the
   approval, it publishes nothing, leaves the draft as it is, and does not repeat the text in the run, which
   more people can read than a draft.
4. **The App's key has an environment of its own, `release-app`.** It admits only `main` and has no required
   reviewer. `record`, `finalize` and `abandon` run in it, and no other job may. `authorize` runs in no
   environment: it needs no secret.
5. **`plan` refuses to release unless the settings hold.** `release` must have a required reviewer, and both
   environments must admit only the branch `main`. GitHub makes an environment that a job names and nobody
   made, with no protection, so a missing one is refused too. A dry run needs no settings and only says what
   a release would refuse.
6. **`abandon` keeps an approval of its own,** in `approve-abandon`: it deletes a draft. `check-abandon` comes
   before it, with a token that can only read: it refuses a dry run, a version `main`'s record does not list,
   and settings that `plan` would refuse, so the approval it asks for is a real one.

## Consequences

- The maintainer starts a release, approves it once, and is not needed again.
- **The key loses its second lock.** Before, no job could use it until the maintainer had approved that job.
  Now reviewed code on `main` can, as with Ekklesia's own release App, whose environment has never had a
  reviewer (0108 §1). What guards it is that `main` changes only through a pull request the maintainer
  approves, that the environment admits nothing but `main`, and that each job checks who started the run
  before it uses the key. The guide gives a module's CI a check that no other workflow names
  `release-app`.
- A stolen key still reaches no installation. It can make release branches, tags and GitHub releases, and
  so use up versions, but it cannot sign, and no installer accepts a release without the authorization
  (0108 §18).
- The maintainer no longer sees the draft before the signature. `verify` compares it with what was approved,
  byte for byte, and stops the run on any difference.
- Notes prepared as a draft on GitHub are no longer used. They are typed into the run, or edited on the
  release once it is published, which changes no file and no tag.
- The maintainer makes one more environment in each module's repository, with a new private key of the
  same App. The guide has the order. A module that has not done so cannot release with the new tool.
- A module gets this when it moves its pin of the release tool. Until then its workflow asks three times.

## Alternatives considered

- **Ask at `authorize`, just before the signature.** Not chosen: `record` has made the tag by then, which
  nobody may delete, so a refusal would spend the version and need a reviewed record.
- **Ask at `finalize` only.** Not chosen: the release would be signed before anybody approved it.
- **Remove the reviewer from `release` and add a new environment for the approval.** It would not move the
  key. Not chosen: a module that missed the new environment would get one from GitHub without a reviewer,
  and would release without asking. This way round, it has no key and stops.
- **One job after the approval.** Not chosen: it would hold the App's token and sign.
- **Keep three approvals.** Not chosen by the maintainer: answering the same question three times teaches
  one to answer without reading.
