# 0120: The merge queue's run reuses a pull request run that passed on exactly the same files

- Status: **Accepted** (2026-12-13, by the maintainer, in the review of #206, the pull request that
  added it). It records the maintainer's request of 2026-12-12: keep the merge queue, but when the
  commit it tests has exactly the files a pull request's run already passed on, do not run the whole
  suite again. Reuse is switched on under §5 by the pull request that follows #206, on the evidence
  of 28 live queue verdicts from 2026-12-13 to 2026-12-15.
- Date: 2026-12-12; revised 2026-12-13 after independent review (§2, §5).
- Amends [0110](0110-merge-queue-for-main.md), from when reuse is switched on (§5):
  - §2, "a merge group runs every job a pull request runs": a merge group still runs every job, but
    each job runs its steps only when §1 below does not apply;
  - §3, the third point, how "the complete required CI suite passes on the resulting commit" of
    [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md) rule 5 is met: by the queue's
    own run, or by a pull request run on a commit whose files are byte for byte the resulting
    commit's (§1, §4).

  Every other part of 0110 stands, including §4's conditions for an agent, and 0106 rule 5's other
  points.
- Leaves unchanged: the `main` ruleset, its twelve required checks and the queue's settings (no
  repository setting changes); `main`'s push run, which still runs everything after every merge;
  [0108](0108-github-native-releases-and-npm-staged-publishing.md) §3 and
  [0071](0071-release-accepts-the-merged-pull-requests-ci.md), the release's CI evidence.
- Related: [0071](0071-release-accepts-the-merged-pull-requests-ci.md), which accepts a pull request
  run as a release's evidence when the files are byte-identical, on the same reasoning.

## Context

Since 0110 every merge runs CI three times: the pull request's own run, the queue's run on the commit
`main` would become, and `main`'s push run on that same commit. A run takes about 18 to 40 minutes.
When the pull request already contains the latest `main`, as most do once their overlaps have been
reviewed (0110 §3), the queue's commit has exactly the files the pull request's run tested, under
the same workflow file. The queue's run then tests nothing new, and the maintainer waits for a result
that is already known.

What a pull request's run tested is not its head. For a pull request, GitHub runs CI on its test
merge, `GITHUB_SHA`: the pull request's head merged into its base branch as that branch stood when the
event came, with the workflow file of that merge. Its head alone does not say which base that was: a
pull request retargeted from another branch, or two pull requests from the same branch, can have runs
on the same head that tested different files. GitHub's API does not report the test merge a run
checked out, and what a run says about itself is not evidence: it is written by the code being
judged.

## Decision

### 1. When the queue's run may reuse a pull request run

A merge queue's run of `.github/workflows/ci.yml` may reuse a pull request run only when all of these
hold, each read from GitHub's own records (`scripts/ci-already-passed.ts`):

1. **One pull request onto the queue's base.** The queue's commit has exactly two parents: the
   group's base (`merge_group.base_sha`), and the head of the pull request its queue branch
   (`gh-readonly-queue/main/pr-<number>-<base>`) names.
2. **The head already contains the base.** GitHub's comparison of the base with the head shows the
   head is not behind it, and the head's tree is the queue commit's tree.
3. **One pull request from that branch.** The pull request is from a branch of this repository into
   `main`, and its head is still this head. Every other pull request ever opened from that branch was
   closed before GitHub first received this head on it (the repository's activity record).
4. **Its runs merged into `main`.** The pull request was last retargeted (its `base_ref_changed`
   events) before GitHub first received this head on its branch.
5. **`main` only moved forward.** The repository's activity shows no force-push or deletion of `main`
   since GitHub first received this head.
6. **The newest run passed everything.** The newest pull request run of `ci.yml` on this head, from
   that branch, created before the queue's run, completed and succeeded; every job of its latest
   attempt succeeded (none skipped, cancelled or unfinished); and every check `main`'s rules require
   is one of those jobs, from the GitHub Actions app. A newer run that failed, is still running, or
   was cancelled is never passed over for an older one that succeeded.

Anything else, and anything that cannot be read, runs everything, exactly as a pull request's run
does. The decision never fails a run; it can only decline to reuse one. A pull request's run and
`main`'s push run never reuse anything.

### 2. Why those records are enough

The run of item 6 tested GitHub's test merge of the head into its base branch, as it stood when the
event came, and ran that merge's workflow file. A re-run tests the same commit as the first attempt
(GitHub: a re-run uses "the same `GITHUB_SHA` (commit SHA) and `GITHUB_REF`" as the original event).
Items 3 and 4 make that run this pull request's, merged into `main`: no other pull request from the
branch could have started a run on this head, and every event for this head came after the last
retarget, so after the base became `main`. `ci.yml` runs on `opened`, `synchronize` and `reopened`,
never on a retarget. Item 5 makes the `main` it merged with a commit `main` passed through, so it is
contained in the queue's base, which item 2 says the head contains. Merging into a head a commit it
already contains changes no file: the test merge has the head's tree, which is the queue commit's
tree, the workflow file included.

Nothing here comes from a run's own output. The facts are GitHub's: the commits, the comparison, the
pull request and its events, the activity record of the branch and of `main`, the run, its jobs, and
`main`'s rules.

### 3. How every required check is still reported

A `queue-reuse` job runs first in every run, and decides only in a merge queue's run, with read-only
access to Actions, contents and pull requests. Only Node's built-in modules and the release tooling's
GitHub transport (`scripts/release-github.ts`) run, from a sparse checkout of the queue's own commit,
so nothing is installed.

Every other job waits for `queue-reuse` and runs unless the run was cancelled (`!cancelled()`),
whatever `queue-reuse`'s result, so a failed decision runs everything. Every step of every job runs
unless the job's output `reuse` is `true`, and it is `true` only from a decision step that ran and
succeeded, with reuse switched on (§5). When it is `true`, each job runs one step, which prints the
run it reuses, and reports success under its own name. No job is skipped: a skipped required check
counts as passing on GitHub, and a skipped matrix job is not reported under its matrix name at all.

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
after the merge, and a release still counts that run (0108 §3).

### 5. Rollout: report first, then reuse

The decision step's `QUEUE_REUSE` setting, in `ci.yml`, says what the verdict does:

- `report` (how this decision starts): every job runs in full. The queue's run notes, on
  `queue-reuse`, which passing run it would have reused and why, or why it would run everything.
- `reuse`: the jobs reuse that run (§3).

Anything else is `report`. Switching to `reuse` is its own reviewed pull request, changing that line
and the test that pins it, and it carries the comparison: the verdicts the live queue noted, against
the queue's own full runs on the same commits. It is proposed once at least five queue runs have
noted a verdict, at least two of them a reuse, and every noted reuse names a run whose checkout
tested exactly the queue commit's files.

Before this decision, the same code was replayed against every completed queue run from 2026-12-05
22:44 to 2026-12-13 03:19 UTC (73 runs), reading GitHub's records as the job would. It would have
reused 25. For each of the 25, the reused run's own checkout log (`git log -1 --format=%H` in
`actions/checkout`) names its test merge, and that commit's tree is the queue commit's: 23 of those
queue runs then passed the full suite, and the other two failed on known flaky tests, not on their
files (#200, a time limit since raised, and #166). It declined the other 48, every one because the head did not contain the
queue's base; two of those had equal files anyway. It never said reuse for different files.

## Security

- The evidence must be a run of `ci.yml`, by workflow and path, for a `pull_request` event, from this
  repository's own branch, so only an account that can push a branch here can start one. Fork pull
  requests always run everything in the queue.
- What merges is unchanged: the queue's commit, built by GitHub from `main` and the approved head. The
  reused run tested the same files with the same workflow file, which the maintainer reviewed with
  the pull request.
- No run's own words are trusted (§2). What a run reports as its jobs' results is trusted, as it is
  for every required check today: an account with write access can already push a workflow that
  reports any check it likes, so review, not CI, stands between such an account and `main`, before
  and after this decision. The approval that lets a pull request into the queue is still the
  maintainer's alone (0110 §4).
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
- **Let each run state the commit it checked out, and read that back** (this decision's first draft).
  Rejected in review: the statement is written by the run being judged, so it binds nothing that run
  did not choose to say.
- **Have each run attest its commit with an OIDC-signed statement.** Rejected for now: it needs an
  identity token and a store for the statements in every pull request run, for a binding GitHub's
  records already give.
- **Drop the queue.** Rejected: it is what lets the maintainer approve and walk away, and it tests a
  pull request that is behind `main` on top of the latest `main` (0110).
- **Drop `main`'s push run instead.** Not decided here: 0108 §3 counts only that run. It also stays
  the check that nothing outside the files changed a result.

## Consequences

- While `QUEUE_REUSE` is `report`, nothing is saved: every queue run runs everything and notes its
  verdict, for the comparison of §5. Every run starts its jobs a few seconds later, after
  `queue-reuse`.
- Once it is `reuse`, a queue merge whose pull request already contains the latest `main` takes a
  minute or two instead of a full run: about a third of the queue's merges so far, and half since
  2026-12-10. A pull request that is behind `main`, or behind an entry ahead of it in the queue, runs
  everything in the queue, exactly as before.
- A pull request retargeted onto `main` (a stacked pull request whose base merged) is reused only
  after a push that follows the retarget, which bringing `main` in usually is. A branch with two pull
  requests open at once is never reused.
- A flaky test that passed on the pull request's run is not tried a second time before the merge; it
  is tried by `main`'s push run, and a failure there is handled like any CI failure on `main`.
