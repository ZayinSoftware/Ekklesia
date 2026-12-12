# 0120: The merge queue's run reuses a pull request run that passed on exactly the same files

- Status: **Proposed** (2026-12-12). It records the maintainer's request of 2026-12-12: keep the merge
  queue, but when the commit it tests has exactly the files a pull request's run already passed on,
  do not run the whole suite again. The maintainer accepts or rejects this text in the review of the
  pull request that adds it.
- Date: 2026-12-12
- Amends [0110](0110-merge-queue-for-main.md):
  - §2, "a merge group runs every job a pull request runs": a merge group still runs every job, but
    each job runs its steps only when §1 below does not apply;
  - §3, the third point, how "the complete required CI suite passes on the resulting commit" of
    [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md) rule 5 is met: by the queue's
    own run, or by a pull request run on a commit whose files are byte for byte the resulting
    commit's (§1).

  Every other part of 0110 stands, including §4's conditions for an agent, and 0106 rule 5's other
  points.
- Leaves unchanged: the `main` ruleset, its twelve required checks and the queue's settings (no
  repository setting changes); `main`'s push run, which still runs everything after every merge; [0108](0108-github-native-releases-and-npm-staged-publishing.md) §3 and
  [0071](0071-release-accepts-the-merged-pull-requests-ci.md), the release's CI evidence.
- Related: [0071](0071-release-accepts-the-merged-pull-requests-ci.md), which accepts a pull request
  run as a release's evidence when the files are byte-identical, on the same reasoning.

## Context

Since 0110 every merge runs CI three times: the pull request's own run, the queue's run on the commit
`main` would become, and `main`'s push run on that same commit. A run takes about 18 to 20 minutes.
When the pull request already contains the latest `main`, as most do once their overlaps have been
reviewed (0110 §3), the queue's commit has exactly the files the pull request's run tested, under
the same workflow file: 11 of the 21 queue merges from 2026-12-10 to 2026-12-12 were such merges.
The queue's run then tests nothing new, and the maintainer waits about 18 minutes for a result that
is already known.

What a pull request's run tested is not its head. For a pull request, GitHub runs CI on its test
merge, `GITHUB_SHA`: the pull request's head merged into its base as the base was when the run
started. Its head alone does not say which base that was: a pull request retargeted from another
branch, or two pull requests from the same branch, can have runs on the same head that tested
different files. GitHub's API does not report the test merge a run checked out.

## Decision

### 1. When the queue's run reuses a pull request run

A merge queue's run of `.github/workflows/ci.yml` reuses a pull request run only when all of these
hold:

1. the queue's commit has exactly two parents, the first the group's base (`merge_group.base_sha`)
   and the second the pull request's head: one pull request merged onto the queue's base;
2. the newest pull request run of `ci.yml` on that head, from a branch of this repository (never a
   fork), completed and succeeded;
3. every job of that run, in its latest attempt, succeeded (none skipped, cancelled or unfinished),
   and every check `main`'s rules require is one of those jobs, from the GitHub Actions app;
4. its `commit-under-test` job states exactly one commit it tested (§2), that commit is a merge of
   the pull request's head, and its tree is the queue commit's tree.

The newest run decides, as it does for the pull request's own required checks: a newer run that
failed, is still running, or was cancelled is never passed over for an older one that succeeded.

When all hold, the queue's run reports every required check as passed in a minute or two, each job
naming the run it reuses. Otherwise, and whenever anything cannot be read, it runs everything, exactly
as a pull request's run does. The decision never fails a run; it can only decline to reuse one.

A pull request's run and `main`'s push run never reuse anything.

### 2. Every run states the commit it tested

Every run of `ci.yml` begins with a `commit-under-test` job. It leaves one notice on its check, titled
*Commit under test*, whose message is the run's `GITHUB_SHA` and nothing else. A later queue run reads
that notice through the Checks API, reads the commit it names, and compares trees itself (§1 item 4):
the notice states only which commit was checked out, never which files it holds. A run made before
this decision states nothing and is never reused.

In a queue run the same job then decides (`scripts/ci-already-passed.ts`), with read-only access to
Actions, Checks and contents. Only Node's built-in modules and the release tooling's GitHub transport
(`scripts/release-github.ts`) run, from a sparse checkout of the queue's own commit, so nothing is
installed.

### 3. How every required check is still reported

Every other job waits for `commit-under-test` and runs unless the run was cancelled (`!cancelled()`),
whatever `commit-under-test`'s result, so a failed decision runs everything. Every step of every job
runs unless the decision said `true`, and the decision's output is `true` only from a decision step
that ran and succeeded. When it is `true`, each job runs one step, which prints the run it reuses, and
reports success under its own name. No job is skipped: a skipped required check counts as passing on
GitHub, and a skipped matrix job is not reported under its matrix name at all.

A run cancelled before its jobs start leaves them skipped. `installer` runs whatever happened
(`always()`) and passes only when every `installer-part` passed, so such a run never satisfies `main`'s
required checks.

### 4. How 0106 rule 5 is met

"The complete required CI suite passes on the resulting commit" is met when every required check
passed, under the same workflow file, on a commit with byte for byte the resulting commit's files.
The resulting commit differs from the commit that was tested only in its identity: its message, its
parents, its author and committer. No job's result depends on those. Jobs record the commit, as an
image label or a package's source revision, but none compares it with anything that differs between
the two.

0071 already counts the same evidence for a release. `main`'s push run still runs every job after the
merge (in a burst of merges, on the newest commit, 0110 *Consequences*), so a result that depended on
something outside the files, such as a runner image or an outside service, still shows on `main`
about 20 minutes later, and a release still counts that run (0108 §3).

## Security

- The evidence must be a run of `ci.yml`, by workflow and path, for a `pull_request` event, from this
  repository's own branch, so only an account that can push a branch here can start one. Fork pull
  requests always run everything in the queue.
- What merges is unchanged: the queue's commit, built by GitHub from `main` and the approved head. The
  reused run tested the same files with the same workflow file, which the maintainer reviewed with
  the pull request.
- The notice is written by the run it describes, from the workflow file of the commit that run
  tested. When that commit has the queue commit's files, it is the reviewed workflow, which states the
  true `GITHUB_SHA`. A run whose workflow file was not reviewed, such as one on another pull request
  into a branch written for it, could state another commit. Only an account with write access can make
  such a run, and that account can already report any check it likes: a workflow on a branch it
  pushes can ask for `checks: write` and create a check run of any name on any commit. Review, not CI,
  is what stands between such an account and `main`, before and after this decision. The approval
  that lets a pull request into the queue is still the maintainer's alone (0110 §4).
- The job's token can only read. It is sent only to the API host. Its messages name an API path and
  status, never a token or a response body, and its output is escaped so that nothing it prints can
  start a workflow command.

## Alternatives considered

- **Skip the queue's jobs by a job-level condition.** Rejected: a skipped required check counts as
  passing even when nothing was proved, and a skipped matrix job is not reported under its matrix
  name, so the queue would wait for `deploy-smoke (same-origin)` until it timed out.
- **Trust the pull request's head:** reuse any successful run on the head when the queue's commit has
  the head's files. Rejected: a run on that head may have tested a merge with another base (a
  retargeted pull request, or another pull request from the same branch), so its result may be for
  other files.
- **Let the pull request run state its tree, or upload it as an artifact.** Rejected: the commit is
  what GitHub set, and the queue's run can read its tree itself. An artifact also expires and needs a
  download.
- **Drop the queue.** Rejected: it is what lets the maintainer approve and walk away, and it tests a
  pull request that is behind `main` on top of the latest `main` (0110).
- **Drop `main`'s push run instead.** Not decided here: 0108 §3 counts only that run. It also stays
  the check that nothing outside the files changed a result.

## Consequences

- A queue merge whose pull request already contains the latest `main` takes a minute or two instead of
  about 18. A pull request that is behind `main`, or behind an entry ahead of it in the queue, runs
  everything in the queue, exactly as before.
- Every run starts its jobs a few seconds later, after `commit-under-test`.
- A pull request's run is reused only if it was made after this decision merged: until a pull request
  runs again, its queue run runs everything.
- A flaky test that passed on the pull request's run is not tried a second time before the merge; it
  is tried by `main`'s push run, and a failure there is handled like any CI failure on `main`.
