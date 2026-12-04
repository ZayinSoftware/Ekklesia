# 0071: A release accepts the merged pull request's CI when the merge is byte-identical to what it tested

- Status: Accepted
- Date: 2026-10-21
- Refines: [0070](0070-one-workflow-releases.md) (the guard that the commit being released has passed
  every check `main` requires)

## Context

ADR 0070 requires every check `main` requires to have passed on the commit being released, read as the
push run on that commit. A change therefore waited twice: for its pull request's run, which is what
gates the merge, and again for a second full run of the same pipeline on `main` before a release could
start. When the pull request was already up to date with `main`, the merge commit's files are exactly
the pull request head's files, and the second run tests nothing the first did not.

## Decision

The release accepts, as evidence that CI passed on the commit it releases, in this order:

1. every required check's **push** run on that commit (the existing rule); or
2. every required check's **pull request** run on a commit whose **tree is byte-identical** to the
   commit being released: the commit itself (a fast-forward) or a parent that was merged into it.

The second is used only when the push run is missing or still running. A push run that has
**failed or errored** is never overridden: the same files passing in one run and failing in another is
a contradiction (a flaky check, or a real difference between the runs) that a person must look at. If
the merge differs from every merged head (the pull request was behind `main`), or any required check
did not pass on the head, the push run is required exactly as before.

The checks are read from `main`'s own required-check list, so the rule follows the branch protection.
The plan prints which evidence was used.

## Consequences

- A release can start as soon as a change that was up to date with `main` is merged; it no longer waits
  for the post-merge run.
- Nothing unverified can be released: identical files with every required check green on the pull
  request, and no failing push run, is what was tested.
- The post-merge CI run still happens (and still decides when the pull request was behind `main`); this
  ADR does not skip it, it only stops a release from waiting for it.
