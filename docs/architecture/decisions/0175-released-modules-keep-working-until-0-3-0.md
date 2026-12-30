# 0175: Until 0.3.0, Core keeps every released module working

- Status: Proposed. Accepted on the maintainer's approval of the pull request that adds it. It records what he
  decided on 2026-12-30 (13:01 UTC): modules support several versions of Ekklesia, need no new release because
  Ekklesia got one, and stay compatible until 0.3.0.
- Date: 2026-12-30
- **Amends:**

  | Decision | What changes |
  | --- | --- |
  | [0063](0063-module-navigation-contract-manifest-v9.md), *Version 8 stays accepted beside version 9* | It left open how long version 8 is read. Until 0.3.0 at least (§1) |
  | [0108](0108-github-native-releases-and-npm-staged-publishing.md) §12 | The release gate reads what a module *says* it supports. Core's checks now also run the module (§3) |

- **Leaves unchanged:** which versions a module says it runs on (`compatibility`), who may release and install a
  module, and what happens to one that really doesn't fit, which is a decision of its own.

## Context

Ekklesia and its modules are released apart from each other. A church updates one without the other, and nobody
should have to wait for a module's next version before Ekklesia can be updated.

Two things already point that way. Every first-party module says `>=0.2.13 <0.3.0`, so no 0.2 release refuses it.
And since manifest version 9, a new version is read beside the older ones. But nothing says that this stays so,
and nothing notices when it stops:

- **A range is a promise about the future.** `<0.3.0` was written before the later 0.2 releases existed. The release
  gate compares numbers, so it passes a release that no longer runs the module.
- **The checks a pull request must pass run Core's example module,** built from the same commit. The only module
  in them that was really released is Signage 0.2.0, in the test that upgrades an old installation.

## Decision

### 1. What Core keeps

**A module that runs on one 0.2 release runs on every later one, with the same package, until 0.3.0.** For that Core keeps:

| What | Until 0.3.0 |
| --- | --- |
| Manifest versions | 8 and every later one a release has read, each read by its own rules |
| Module UI ABI | 2 |
| Module Database ABI | 1 |
| Node.js | 24 |
| What Core gives a module: `context`, `services`, capabilities, events, the browser's `context` | No member goes away or changes its meaning |
| What a module has stored | Its tables and their history, files, settings, and who may do what in it |
| The package format | A package that could be installed can be installed again |

- **New things are added beside these.** A new member is optional, so a module asks whether it is there. A manifest field that a
  module must have comes with a new manifest version, and only modules of that version need it.
- **It holds for every module, not only ours,** as far as the module uses what the
  [module development guide](../../module-development/README.md) describes. What Core never described, it may change.
- **Turning something down that was always forbidden is no break,** and neither is fixing a fault, as long as no
  released module depends on it.

### 2. When Core may break it anyway

Only when a hole in security can't be closed another way. Then all of this holds:

1. a decision of its own says what breaks, for which modules, and why nothing gentler works;
2. each first-party module it hits has a version out that runs before and after, **before** Ekklesia's release;
3. that release's notes name the modules and versions.

One such change was decided before this: [0153](0153-a-database-user-for-each-module.md) §7 removes the first form of database access.
It hits a module that has tables and doesn't declare `database: { "abi": 1 }`. No first-party module on GitHub is one.

**0.3.0 may end what §1 lists.** What ends is said in a 0.2 release before it, and the gate of 0108 §12 still wants a version
of every first-party module that runs on 0.3.0.

### 3. Core's checks run what was really released

- **A list in the repository names the newest release of each first-party module,** with its version and its package's SHA-256. The
  package comes from the module's own release page, byte for byte. It is never built again.
- **Every pull request runs them,** all together on one installation made from that commit: verified, installed, their tables made,
  started, something stored and read back, every page and display their packages declare opened in a real browser,
  each turned off and on, the server made again, and what they stored still there.
- **A failure blocks the pull request** like any other. The fix belongs in Core. Changing the list to get past it is not a fix.
- **The list moves by a reviewed change,** with the next pull request that prepares a release. When Ekklesia is released, its run says
  which module has a newer release than the one on the list. It doesn't stop for that: the module's own checks ran against
  Ekklesia before it was released.
- **A new module joins the list with its first release.** Until then it is named under `unreleased` ([0141](0141-new-first-party-modules-are-trusted-before-their-first-release.md)), and a test
  refuses a first-party module that is in neither place.

## Consequences

- A module needs a new version for its own reasons only: something new in it, or a new thing of Ekklesia's it wants to use.
- Core carries old forms along until 0.3.0. That is the price: every manifest version since 8, and more code that has to stay right.
- Each pull request's checks get about two minutes longer.
- **What the checks don't show:** that every function of a module still does the right thing. They show that it installs, starts,
  opens its pages and keeps its data. Each module's own checks do the rest, against the Ekklesia versions it names.

## Not chosen

- **Always fetching the newest release while checking.** The same commit would pass today and fail tomorrow, without a change in
  Core, and all of the machines that run the checks share GitHub's limit for reading release pages (#346).
- **Stopping Ekklesia's release until the list is current.** A module's release would then hold up Ekklesia's, which is the thing
  this decision is against.
- **Narrower ranges,** such as `<0.2.16`, moved up after a test. Each Ekklesia release would need a release of every module.
