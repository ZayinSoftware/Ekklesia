# 0176: An update brings the modules along, and never waits for one that stopped fitting

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decisions of 2026-12-30:
  - **13:01 UTC:** a module must not block an update of the platform, and modules stay compatible until
    0.3.0;
  - **13:10 UTC:** where one really doesn't fit, an owner can still update, with a clear warning; and
    there is one "update all", which updates the modules and then Core in one sweep;
  - **13:17 UTC:** all of this in release 0.2.15, from its pictures.
- Date: 2026-12-30
- Amends (each keeps its text and has a cross-reference to this ADR):
  - [0152](0152-the-platform-is-updated-from-the-dashboard.md) §3, "a release that a module stands in
    the way of is available, and never ready"; §14, which left updating modules along to a later
    decision; and §2 and §8, for one that was undone over a module: it is got ready again at once, without
    that module's version (§4);
  - [0143](0143-modules-are-installed-from-the-dashboard.md) §2, §4 and §8: a module's offer can be made
    for a release that isn't installed yet, and be a part of the platform's; a removal can be a part of an
    update;
  - [0028](0028-module-operational-lifecycle.md), *Required dependencies block; optional dependencies
    never do*: that holds for a version that doesn't fit, too, not only for a module that isn't there (§5).
- Leaves unchanged:
  - that Core never runs a module outside the range of versions it declares
    ([0006](0006-versioned-capabilities-and-compiled-module-runtime.md));
  - that no release is published that a released first-party module excludes
    ([0108](0108-github-native-releases-and-npm-staged-publishing.md) §12). For our own modules, §3 is a
    safety net;
  - each module's own update, install and removal (0143);
  - that nothing updates by itself, and what an owner approves is one exact offer (0152 §3).
- Beside: 0175, the promise that until 0.3.0 every released module keeps working, and its tests.

## Context

Until now an update of the platform left every module as it was. A module that the new version didn't
accept stood in the way of it, and the page sent the owner to update that module first.

> I don't like that a module can block an update. Modules should support multiple versions without needing
> to be updated every time core is. They should be separate. Ofc if say a module stops being compatible
> then i get it. But those should remain compatible until 0.3.0

> They could update but with warning. Basically hey don't do this. But we could also have an update all.
> Where it updates the modules and then updates core all in one sweep

Every module we have released admits every 0.2 version from 0.2.13 on, and 0175 has Core keep that. So
until 0.3.0 no module of ours stands in the way. From 0.3.0 on one can, and then separate updates can't
always work: a module's new version may fit only the new platform, and its old one only the old. Neither
can go first.

The version that is installed carries out an update. So this has to be out **before** the first release
that a module may not fit.

## Decision

### 1. "Update all" is one change

One notice, one backup, one absence, one trial and one decision (0152 §5 to §8). While everything is
stopped:

1. the copy on the server is made, as for every update. It has module storage, the record of the
   installed modules, and what is kept of their access, with the database;
2. **the modules change places:** each new package takes the place of the one before;
3. the new release migrates the database, for the platform and for every module, in one plan;
4. it starts all of it behind the closed door, and it is checked.

It is decided once. Undone, the image, the database, module storage and the records come back together,
from that one copy. There is no second undo, no second journal, and no state with some of them new. While
it runs, no module change begins, as before.

The installed release's installer changes the places, before the new one tries anything: only it knows how
its own records look.

### 2. What is offered

- **The new release decides what fits.** Its image inspects and checks each package, and its catalog says
  which modules there are. What was found for it is kept apart from the offers for the installed version.
- **For each installed module, its newest version that the new release accepts.** Where that is the one
  installed, it stays. A module that is turned off is updated like the others, and stays off.
- **No update pushes another module out.** Where two new versions don't go together, one stays as it is.
- **The offer** names the release, and for each module what becomes of it: it stays; it is updated, with
  what a module's own offer names (version, package, digest, migrations, and what it can do that it
  couldn't); or it goes. Its digest covers all of it.
- **What was approved is what happens, exactly.** The packages are kept with the approval. A version that
  comes out before tonight's update isn't part of it; it is offered afterwards.
- **"Only 0.2.16"** is offered beside it when the new release also accepts every module as it is. Then each
  module's own update is still there, under Installed.
- **A module that couldn't be asked about isn't one that has no version.** Without an answer from where the
  releases are, nothing says that a module doesn't fit.

### 3. A module that has no version that fits

The release is offered, with a warning that advises against it: "Better wait. Signage doesn't work with
0.3.0 yet." **Wait** is the main button, and **Update anyway** the other.

- **The warning names every module that would be off:** those that don't fit, and those that require one of
  them. It says until when, that screens stop showing one that has any, and that nothing in them is lost.
- **Going without it is 0143 §8's removal, inside the same change.** Its package and its pin go. Its data,
  files and settings stay, and which of its permissions were active is written down, right before.
- **It stays listed under Installed,** off, with "Waiting for its own update". Once a version fits, its
  update is there, and brings back its data and exactly those permissions. An owner can also let it go.
- **Nothing chooses this by itself.** At a terminal, `upgrade` refuses as before, and names
  `--with-modules`, which brings the modules along and says which ones would go before it asks.

### 4. A module that fits, and doesn't work with the new version

Its range says that it fits, and yet it doesn't start with the new release, or its migration fails there.
The trial finds that, and everything goes back.

- **The page names the module:** "Signage didn't work with 0.2.16. Everything saved is still there."
- **The same version of it isn't tried with the same release again.** What an owner is offered next has
  another version of it: the installed one, when the new one failed, or a newer one. Where there is none, it
  goes without the module, with §3's warning.
- **That next update is got ready at once.** It isn't the same one again, so 0152 §2's hour isn't waited for. Each
  version of a module can have the platform away once, and no more.
- A newer version of the module, or another release, is tried like any other.
- At a terminal, `upgrade` without `--with-modules` tries every module as it is once more.

Only a module that the new release names is known. One that never finishes starting is named by nobody: the
update is undone for the time it took, and the owner can remove a module and try again.

### 5. Two modules that no longer fit each other

- **One requires the other,** in a version it doesn't have: it is a module that doesn't fit (§3), and is
  named with the other one.
- **One uses the other only if it is there:** that link is off, and both run. `resolve()` returns
  `undefined`, as when the other isn't installed (0028). Until now this refused the whole set.

A package that is broken, changed, there twice, or part of a circle still refuses the set. So does one that
somebody puts into module storage by hand and that doesn't fit.

## Consequences

- An owner always has a way to the newest release. The worst it costs is a module that is off for a while,
  and they were told.
- An update with modules is away as long as one without, and a second or two for the packages.
- More can go wrong in one change. It costs nothing more: whichever part fails, all of it goes back.
- An installation can be asked to go without a module that a church needs on Sunday. That is why waiting is
  the main button.
- A module's author can rely on one thing less: that every module stays while the platform changes. What
  the module guide says of an optional link already covers it.

## Verification

- **What becomes of each module:** a newer version, one that only the new release runs, none, one that another
  requires, two that fit only each other, one the new catalog doesn't have, no answer, and one that failed
  before.
- **The change and its undo,** with the power cut at every step: everything old or everything new, never a mix.
- **What was approved:** a changed package, a changed module and a version that came out since.
- **From one real release to the next,** with two real modules along: the data and the permissions of each,
  one absence, and screens that keep playing. Then without one of them, and back with it.
- **At a real church's size,** how long all of it takes.

## Order of the work

After ADR 0152's four pull requests, in release 0.2.15:

| | What | Whose |
| --- | --- | --- |
| 1 | The modules that go with another release: looking, fitting, and changing places; and "Waiting for its own update" | The module installer's |
| 2 | "Update all", "Only", the warning, §4, §5 and the terminal | The platform update's |

## Alternatives considered

- **Update the modules first, then the platform, one after the other.** It fails exactly when it is needed:
  the new module doesn't run on the old platform. And each one is an absence and a backup of its own.
- **Leave a module that doesn't fit in its place, and only not start it.** Core checks the installed modules
  as one set, and what lies in module storage and doesn't fit refuses all of it, on purpose: nothing there is
  ever skipped silently (0048). Taking it out keeps that rule.
- **Try a failed module again each time.** An owner who is told "try again" would have the server away for
  nothing, as often as they try.
- **Have the newest version at the time of the update, whatever was approved.** Then an owner would approve
  what nobody has seen.

## Open

- What a screen shows while its module is off. Today it says "This display is unavailable." with a button to
  try again. The church's logo would be calmer
  ([issue 377](https://github.com/ZayinSoftware/Ekklesia/issues/377)).
