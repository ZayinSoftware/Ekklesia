# 0111: The merge queue updates `main` itself, so `main` keeps no push list, and Write can queue an approved pull request

- Status: **Accepted** (2026-12-05). It records the maintainer's decision of 2026-12-05, 23:27 UTC,
  made after the queue's first merge was refused.
- Date: 2026-12-05
- Amends [0110](0110-merge-queue-for-main.md):
  - its status, which made the automation account's place on `main`'s push list a condition for agents
    to start queueing;
  - §4's last paragraph, which kept a push list on `main` and added the automation account to it;
  - §5's "a place on the push list".

  Every other part of 0110 stands, including §4's six conditions for an agent.
- Related: [0108](0108-github-native-releases-and-npm-staged-publishing.md) §17 (what GitHub's Write
  role allows), and the automation account's setup of 2026-12-04 (a classic branch rule that let only
  the maintainer push to `main`).

## Context

On 2026-12-04 a classic branch rule restricted pushes to `main` to the maintainer. It was the only
thing that stopped the automation account, which holds Write, from merging a pull request that met the
`main` ruleset. 0110 §4 kept that rule, and added the automation account to it so that it could add
pull requests to the queue.

On 2026-12-05 the first pull request through the queue, #105, was removed from the queue. The queue's
own update of `main`, made by GitHub's merge-queue app, was refused by that push list. Adding the app
to the list through GitHub's API did not take effect.

With *Require merge queue* active, the push list guards nothing the ruleset does not:

- the queue rule refuses a direct merge from every account;
- the `main` ruleset refuses a direct push, a force push and deletion;
- neither has a bypass actor.

## Decision

1. **`main` has no push list.** The classic rule's push restriction is removed. The `main` ruleset
   (code-owner review, stale-approval dismissal, last-push approval, the twelve required checks and
   the merge queue) is unchanged, and so are the force-push and deletion blocks.
2. **Any account with Write may add a pull request to the queue.** GitHub accepts one only with the
   maintainer's code-owner approval on its latest commit and every required check passed. The queue
   merges it only when the checks pass again on the commit `main` becomes. Today Write is held by the
   maintainer and the automation account only. The review account has Read (0110 §5).
3. **What limits agents is 0110 §4's rule, unchanged.** Agents queue only a pull request that meets all
   six conditions. They never merge, never move a pull request to the front of the queue, and never
   use a bypass. The push list never enforced conditions 3 to 6, and it no longer decides who may queue.
4. **Write now includes queueing an approved pull request.** Granting Write to another account or app
   is the maintainer's decision, weighed with 0108 §17. The review account never gets Write (0110 §5).
5. **A repository switches its queue on before it removes its push list, never the other way round.**
   Removing the list first would leave a gap in which any Write account could merge an approved pull
   request directly. The order is:
   1. *Require merge queue* is active, and the bypass list is empty, verified;
   2. nobody adds a pull request to the queue yet: with the list still in place, a queued merge would
      be refused;
   3. the push list is removed;
   4. the result is verified (*Verification*, below).

   Where the queue cannot be switched on before the list goes, merges are frozen until it is: nothing
   is queued or merged in between. Core followed this order: the queue was active and verified at
   22:22 UTC on 2026-12-05, and the list was removed at 23:27 UTC. Signage follows it when its queue
   is switched on, after its CI can pass.

## Verification

For Core, on 2026-12-05:

- **No bypass.** The `main` ruleset's active rules are the merge queue, the pull-request rule and the
  twelve required checks, and its bypass list is empty, read through GitHub's API at 22:22 UTC.
- **A direct push to `main` is refused.** GitHub refused one from the automation account with GH013
  (#81, enforcement test 3). The same pull-request rule is still in force.
- **A direct merge is refused.** With the queue rule active, GitHub offers only *Merge when ready* on
  an approved pull request. Agents never try a merge, not even as a test (the maintainer's rule of
  2026-12-04), so the maintainer checks this on an approved pull request's merge box.
- **A queued merge succeeds without a bypass.** #105 merged through the queue at 23:47 UTC as
  `0d1b4bd`. GitHub records the account that queued it, the automation account, as the one that
  merged it.

## Alternatives considered

- **Keep the push list, with the merge-queue app on it.** Adding the app did not take effect through
  the API. Had it worked, the app on the list would add nothing over the queue rule: the queue only
  merges what the ruleset allows.
- **Switch the queue off.** Rejected: it gives up 0110's purpose, approved pull requests merging
  without anyone watching CI.

## Consequences

- 0108 §17's list of what Write allows gains one entry. Write can add a pull request the maintainer
  approved, with every required check passed, to the queue, and the queue then merges it. The defenses
  are the queue rule, the code-owner review on the latest commit, the dismissal of stale approvals,
  and, by agreement, the `hold` label (0110 §4).
- The `hold` label stays a working rule, as before. GitHub does not enforce it.
- The click-by-click guide's Part 4 no longer adds the automation account to a push list.
