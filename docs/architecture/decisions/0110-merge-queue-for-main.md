# 0110: `main` merges through a merge queue, and an agent may queue only a pull request the maintainer approved

- Status: **Accepted** (2026-12-05). It records the maintainer's request of 2026-12-05: approved pull
  requests merge one after another, each tested on top of the last, without anyone watching CI.
  - **The maintainer accepted the wording of §4 on 2026-12-05,** which lets an agent add a pull
    request the maintainer approved to the queue.
  - **Agents start queueing only once the settings are in place:** *Require merge queue* is active on
    `main` (§1), and the automation account is on `main`'s push list (§4). Until then only the
    maintainer adds pull requests to the queue.
  - **Amended by [0111](0111-merge-queue-main-has-no-push-list.md) (2026-12-05):** `main` keeps no
    push list, because it refused the queue's own update of `main`. The push-list condition in the
    bullet above, §4's last paragraph and §5's "a place on the push list" no longer apply; §4's six
    conditions are unchanged.
  - **Amended by [0120](0120-merge-queue-reuses-a-passing-run-on-identical-files.md) (2026-12-12):**
    a queue run whose commit has exactly the files a pull request run of CI passed every job on, as
    GitHub's own records show it, may reuse that run once 0120 §5 switches reuse on, each job
    reporting success without running its steps again (§2, and §3's third point). Otherwise it runs
    everything, as §2 says.
- Date: 2026-12-05
- Amends [0106](0106-dependencies-decide-order-not-a-pull-request-limit.md) rule 5 and its
  *Consequences*: how the pre-merge procedure is carried out (§3). Every guarantee of rule 5 stays.
- Narrows the working rule that agents never merge (`CLAUDE.md`, *Working conventions*): agents still
  never merge; they may add a pull request the maintainer approved to the queue, and GitHub merges it
  (§4).
- Leaves unchanged: the `main` ruleset's code-owner review, its dismissal of stale approvals and its
  last-push approval, the twelve required checks, its empty bypass list, and
  [0108](0108-github-native-releases-and-npm-staged-publishing.md) §3, which counts `main`'s own push
  run as a release's CI evidence.
- Related: [0105](0105-github-is-the-development-home.md) §2 (CI on hosted runners),
  [0108](0108-github-native-releases-and-npm-staged-publishing.md) §17 (what GitHub's Write role
  allows).

## Context

The maintainer reviews and approves pull requests, mostly in GitHub's mobile app. A merge then waits
for someone to be present: CI takes about fifteen minutes, and ADR 0106 rule 5 requires that, before
a pull request merges, `main` is brought into it when `main` has advanced, its overlaps are reviewed,
and the complete required CI suite passes on the resulting commit. Each merge advances `main`, so in
a batch of approved pull requests every one after the first is brought up to date and run again, and
merged by hand when that run finishes. On 2026-12-05 a pull request was approved and ready, and it
waited because nobody could watch its CI.

GitHub's merge queue does that sequencing itself. A pull request added to the queue is tested on a
temporary branch (`gh-readonly-queue/main/…`) holding current `main`, every pull request ahead of it,
and itself, through the `merge_group` event. It merges only when every required check passes on that
commit, and `main` then moves to exactly that commit. When an entry fails or leaves, the entries
behind it are rebuilt without it and tested again. GitHub offers merge queues in public repositories
owned by an organization, which this repository is. GitHub accepts a pull request into the queue
only when it already meets the branch's rules: here, the maintainer's code-owner approval on its
latest commit, and every required check passed on that commit.

## Decision

### 1. `main` requires the merge queue

The `main` ruleset gains GitHub's *Require merge queue* rule, with:

- merge method **Merge commit**, as `main` is merged today;
- **build concurrency 2**: two queue entries are tested at once (rule 6 of 0106: a CI run uses about
  twelve hosted jobs at once after `verify`, and pull requests' own runs share the same capacity);
- minimum and maximum **group size 1**: each pull request is its own entry, tested on top of the
  entries ahead of it, with its own result;
- **require all queue entries to pass required checks** on;
- **status check timeout 90 minutes**: the longest path through CI is about fifty minutes of job
  limits (`verify`, an `installer-part`, then `installer`), and a run can wait for runners.

The queue requires the same twelve checks `main` already requires. No actor bypasses it.

### 2. CI runs for the queue exactly what it runs for a pull request

`.github/workflows/ci.yml` runs on `merge_group` (`checks_requested`) as well as on `pull_request` and
on pushes to `main`. No job or step decides by event, so a merge group runs every job a pull request
runs, and every required check is reported for it. Each merge group's ref is new, so its run never
cancels another's. `tests/ci-split-smoke.test.ts` holds both. `main`'s push run stays, because a
release counts it (0108 §3); see *Consequences*.

### 3. How rule 5 of 0106 is met

Each part of rule 5 still holds:

- **`main` is fetched, and brought into the branch when it has advanced.** The queue builds the
  integration itself: every entry is current `main` plus the entries ahead of it plus this pull
  request. The branch is brought up to date by hand only when the queue cannot build that commit (a
  textual conflict, which removes the pull request from the queue), or when the overlap review below
  needs it.
- **Every overlap with what merged in the meantime is resolved and reviewed.** This review now
  happens *before* a pull request enters the queue. It covers everything merged since the branch last
  took `main`, and every pull request ahead of it in the queue, for the overlaps rule 4 lists: shared
  files, contracts, migrations, deployment infrastructure, CI and the release tooling. Where they
  overlap, the pull request does not enter the queue while the other is ahead of it: it waits for
  that one to merge, `main` is brought into its branch, the overlap is resolved and reviewed, and the
  new push voids the maintainer's approval, so the maintainer reviews it again. A merge conflict is
  never the only test of overlap (0106, *Alternatives considered*).
- **The complete required CI suite passes on the resulting commit.** The queue's run is on the very
  commit `main` becomes. This is stronger than before, when the last run could be on a commit `main`
  had since moved past.
- **An approval given before the reviewed implementation changed no longer counts.** Unchanged: the
  ruleset dismisses stale approvals and requires approval of the last push. The queue never changes a
  pull request's own commits.
- **Merges are coordinated, so `main` does not advance unnoticed between validation and merge.**
  `main` advances only through the queue, and each entry is validated on top of everything that will
  be merged before it.

GitHub's *require branches to be up to date before merging* stays off: the queue makes it
unnecessary.

### 4. Who adds a pull request to the queue

**The maintainer**, at any time, with *Merge when ready* on GitHub's website, or in the mobile app
where it offers that.

**An agent**, through the shared automation account, only when all of these hold:

1. the maintainer's approving review is on the pull request's latest commit (GitHub enforces this);
2. every required check has passed on that commit (GitHub enforces this);
3. the maintainer has not asked to hold it: no `hold` label on the pull request, and no request to
   hold it in the pull request or the project;
4. the overlap review of §3 has found nothing unresolved;
5. its base is `main`, and every pull request it depends on has merged;
6. the independent reviewer (§5) has no "Changes requested" review outstanding on that commit, unless
   the maintainer has answered it.

Where the maintainer has set an order, agents queue in that order. An agent may take a pull request
it queued out of the queue when one of these stops holding, and says so. An agent never merges a pull
request, never calls a merge endpoint, never pushes to `main`, never moves a pull request to the front
of the queue, and never uses or asks for a bypass. The queue, not the agent, merges.

The maintainer's approval is therefore the authorization to merge, and the `hold` label is how to
approve without merging yet. Every merge is still authorized by the maintainer alone (0106 rule 8).

GitHub accepts a pull request into the queue only from an account allowed to push to `main`. The
automation account is added to `main`'s push list only after *Require merge queue* is active: with
that rule active, a direct merge is refused for every account, and the `main` ruleset already refuses
a direct push. The account can then add a pull request that meets the rules to the queue, and do
nothing else to `main` that it could not do before.

### 5. An independent reviewer account

A second agent may review pull requests through its own GitHub account, separate from the automation
account, because GitHub does not let a pull request's author review it. That account has **Read**
access and nothing more. GitHub counts approvals only from accounts with write access, so its
approval never satisfies the code-owner review. Its "Changes requested" is not relied on to block a
merge on GitHub; §4 item 6 makes agents stop for it instead, and the maintainer decides. It never gets
Write, a place on the push list, or a bypass.

## Alternatives considered

- **Require branches to be up to date** instead. Rejected: every merge would make every other approved
  pull request out of date, and each update is a push that voids the maintainer's approval, so a
  batch would need a review per merge.
- **Let agents merge directly once approved.** Rejected: it needs push access without the queue, and
  `main` could advance between the last validation and the merge.
- **Only the maintainer queues.** Always allowed, and the only way until §4's settings are in place. It
  still needs the maintainer present once per pull request, on the website if the app does not offer
  *Merge when ready*.
- **Larger merge groups** to save runs. Rejected for now: a failing group must be split to find the
  cause, and each pull request's own merge would not have a result of its own. Revisited under 0106
  rule 6 if CI capacity demands it.
- **Drop `main`'s push run**, which repeats the queue's run on the identical commit. Not decided here:
  0108 §3 counts only the push run. A later change to the release evidence may count the queue's run
  under the same identity rule.

## Consequences

- A merged pull request runs CI three times: its own run, the queue's run, and `main`'s push run
  (before, two). Hosted runners cost no minutes on a public repository; concurrent jobs are the limit,
  which build concurrency 2 respects.
- A burst of queue merges advances `main` quickly. `main`'s push runs share one concurrency group and
  cancel one another, so only the newest commit of a burst gets a complete push run. A release is
  made from a commit whose push run completed (0108 §3).
- When a queue run fails, its pull request leaves the queue and the entries behind it are tested again
  without it. The failure is handled like any CI failure; a flaky test gets an issue.
- The maintainer approves a batch whenever convenient, and the queue merges them in order without
  anyone watching.
- The settings in §1 and §4, and the reviewer account in §5, are applied by the maintainer; agents
  change no repository settings.
