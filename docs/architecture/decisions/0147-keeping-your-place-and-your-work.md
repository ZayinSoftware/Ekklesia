# 0147: Keeping your place, and never losing work that is not saved yet

- Status: Accepted on the maintainer's approval of the pull request that adds it (#382, 2026-12-27). The
  maintainer approved this direction the same day, and asked for the part about unsaved work and lost
  connections to be designed before it is considered complete. This ADR is that design. When it is built is
  the maintainer's to decide; until then the amended decisions stand as they are.
- Date: 2026-12-27
- **Amends [0022](0022-module-ui-authoring-and-host-contract.md)** (the host context gains two optional
  members), **[0024](0024-browser-safe-ui-sdk-and-host-loader.md)** ("Lifecycle: idempotent unmount": when
  a host may unmount), **[0026](0026-minimal-ekklesia-module-ui-host.md)** (a module's UI is unmounted when
  another is chosen), **[0034](0034-host-owned-browser-authentication.md)** (what happens to a mounted
  module at sign-out and when a session ends), and
  **[0063](0063-module-navigation-contract-manifest-v9.md)** ("The module's navigation capability": what it
  does while the module is not on screen). Section 9 says exactly what changes in each, and what does
  not.
- **Related:** [0057](0057-dashboard-urls-are-host-owned-routes.md) (addresses),
  [0059](0059-shared-interaction-primitives.md) (dialogs; no native dialogs),
  [0062](0062-account-area-and-synced-appearance-preferences.md) (preferences),
  [0097](0097-settings-accounts-and-access.md) (searches for people are never kept),
  [0146](0146-one-navigation-drawn-three-ways.md) (navigation); DESIGN.md §2.7, §2.8, §7.6, §7.7,
  PRINCIPLES.md §12 and §13; Core issue #190.

## Context

DESIGN.md §2.8 already says that leaving never discards work and never asks about it. Today the
product does not fully keep that promise.

- **Choosing another module unmounts the open one.** What it was showing goes with it: the scroll
  position, the selection, the open inspector, the filter. Coming back starts at its first page.
- **Words typed in the last moment can be lost.** Announcements and Calendar save a moment after the last
  keystroke, try again when a save fails, and send a last save when they are closed. But until a save is
  confirmed, those words exist only in the memory of the module being closed. If the connection is
  down at that moment, they are gone, and nobody is told.
- **The host has no way to know.** Nothing in the module contract lets a module say "this is not
  stored yet".
- **The same happens when the host unmounts for its own reasons,** such as a changed church time zone, and
  when a session ends.
- **Platform pages have it too:** what someone types in Settings is lost on leaving (#190).

A general store in the shell where modules put unsaved work would be the easy answer, and the wrong one.
It would hold names, prayers, and notes about people outside the modules that protect them, on
computers that several people share.

## Decision

**Navigation is not cancellation.** Choosing another place never discards anything, never asks about it,
and never waits. This ADR separates three kinds of state, and gives each one owner.

| Kind | For example | Kept where | For how long |
| --- | --- | --- | --- |
| **Your place** | Scroll, selection, open inspector, filters, unfolded rows | The memory of this browser tab, by the host | Until the tab closes or reloads, or the session ends |
| **Your preferences** | Side of the navigation, amount of glass, list or grid | The person's account (0062), or the module's own server data | Until changed |
| **Your work** | Anything typed, arranged, or uploaded | The module's own server data, as a draft (DESIGN §2.8) | By the module's own rules |

**The host never stores work,** in any form. Not in browser storage, not on the server, not in a log.

### 1. Your place: `context.workspace`

```ts
interface ModuleUiWorkspace {
  /** What this module last kept for this route, when the person has come back to it. */
  recall(path: string): ModuleUiWorkspaceValue | undefined;
  /** Replaces what is kept for this route. Small, plain data. Never work, never a secret. */
  remember(path: string, value: ModuleUiWorkspaceValue): void;
}
```

- **The host keeps it in memory,** separately for each module and route, with a limit on its size (16 KiB for
  a module). A value over the limit is refused, and the module simply starts fresh.
- **It is never written** to `localStorage`, `sessionStorage`, IndexedDB, the address, the history entry, the
  server, telemetry, or a log. It ends with the tab, the session, a reload, and a module that is
  turned off or replaced by another version.
- **It holds positions and choices, never content.** An item's id, a filter, the words in the search of a
  collection such as Images, "the inspector is open". Not what someone wrote, and not a record.
- **What should survive a reload** belongs in the address, or in a preference the module saves on its
  own server.
- **A search for people is never kept,** in any module, as ADR 0097 decided for Accounts.
- **The host keeps each module's last route,** and the scroll position of each route, by itself. A module does
  nothing for those.

**What the host opens, in this order:**

1. **An address that was asked for:** a link to something, a bookmark, a notification, a return
   destination, Back and Forward. It opens exactly what it names. For a link, `recall` returns nothing,
   so that a remembered filter can never hide the item the link was for. For Back and Forward it
   returns what was kept for that route.
2. **The module chosen in the navigation:** where the person last was in it, as they left it.
3. **Otherwise** its first page.

Everything is checked again on return. The address is resolved, the module's server decides
what this person may see now, and a kept id that no longer exists or is no longer allowed is dropped. If
the kept place cannot be opened, its first page opens instead, without an error.

**Accounts keeps less.** The place kept for Settings → Accounts is the list itself, never one person's
page, and never the search text. The status filter may stay, as ADR 0097 allows. The other platform pages
follow the same rules as a module.

### 2. Unsaved work: `context.unsaved`

```ts
interface ModuleUiUnsaved {
  /** Tells the host about one piece of work, from its first change until it is settled. */
  track(work: ModuleUiTrackedWork): ModuleUiTracking;
  /** The same person signed in again after the session ended: forget everything read before, and
   *  read again what the open work needs. Section 6. Returns "stop listening". */
  onResume(handler: (options: { readonly signal: AbortSignal }) => Promise<void>): () => void;
}

interface ModuleUiTracking {
  /** Ends it. "saved" is refused, and the work stays tracked, unless its state is "saved".
   *  "discarded" is only for work the person themselves chose to throw away. */
  settle(outcome: "saved" | "discarded"): boolean;
}

interface ModuleUiTrackedWork {
  /** Where the person finishes it: one of the module's own routes. */
  readonly path: string;
  /** What the person calls it, for a message in this tab only. */
  label(): string;
  state(): "saved" | "saving" | "waiting" | "needs-you";
  subscribe(listener: () => void): () => void;
  /** Store it now. True only once the server has confirmed everything. */
  flush(options: { readonly signal: AbortSignal }): Promise<boolean>;
}
```

- **`saved` has one meaning:** the module's server has confirmed everything the person put in. A request
  that was sent and not yet answered is `saving`.
- **`waiting`:** it could not be stored, and the module is trying again by itself.
- **`needs-you`:** trying again will not help. Someone else changed it, it was refused, or the person may
  no longer save it.
- The module owns the work, the saving, the retries, and the conflicts. The host learns only these four
  words, a label, and a route. **It never receives the work.** The label is shown and never logged or kept.

**Work belongs to the module, not to the page that shows it.** ADR 0063 keeps a module mounted while a
person moves between its pages, so its editors come and go while the module stays.

- **Work is tracked until it is settled,** not for as long as its editor is open. Closing an editor, showing
  another page, or removing a component never ends it and never means that it was saved.
- **The module holds its working copies in its mounted instance,** outside its pages, one for each item. The
  SDK brings a small helper for that, so that no module invents its own.
- **A page for an item with a working copy shows that copy** and its state. It never puts the server's older
  version over it.
- **There can be several at once,** on one route or on many. Each has its own state, label, and route, and
  one that fails does not hold up the others.

### 3. The host never throws unsaved work away

**Moving within a module.** The route changes at once and the module shows the page that was asked for,
as today. Nothing is asked. The work left behind stays tracked and goes on being saved from its
working copy.

**Leaving a module.** Before the host unmounts a module **for any reason** (another module chosen, a
changed setting that needs a remount, a newer version), it looks at all of its tracked work:

1. **Everything is saved:** it unmounts, exactly as today. This is nearly always the case.
2. **Something is not:** the person moves on at once, without a question or a delay. The module stays
   mounted but **set aside**: not displayed, inert, out of the accessibility tree. The host calls
   `flush`, and again when the connection returns and when the tab comes back into view.
3. **When everything is saved,** the host unmounts it.
4. **If the person comes back first,** the same instance is shown again. There is never a second copy of
   an editor.

**Coming back by an address.** A link, a bookmark, Back, or Forward may name another route of a module that
is set aside. The same instance is shown and is given that route, as in any move between its pages. It
opens exactly what was asked for (section 1), and its other work stays tracked and in reach (section 4).

- **Nothing stays mounted for any other reason.** Only a module with work that is not saved is set aside,
  once, and only until that work is saved. No module has to stay mounted for its place to be kept.
- **A module set aside cannot act on the page.** Its navigation calls are refused, its location stays
  what it was, and it cannot open a dialog or a toast. Its live updates are closed, and begin again with
  a fresh snapshot when it is shown (ADR 0032). Its requests to its own server go through as usual.
- **A remount the host wants waits** until the work is saved.

### 4. What the person sees

- **In the editor,** near the change (DESIGN §7.6): **Saving**, **Saved**, **Not saved yet**, or **Not
  saved** with the reason and what to do. "Saved" is never shown early.
- **In the navigation, one entry of its own: Not saved yet.** The host draws it above the account in the
  sidebar and in the dock, and as a row of its own on the phone's bar. It is there as long as any work
  in this tab is `waiting` or `needs-you`, or is still `saving` a moment after the person left its page.
  - **It does not depend on how the navigation is arranged.** It is there when the module was left out of
    the list, is in a folded group, or has no place in the phone's bar (ADR 0146).
  - **It leads to the work.** With one piece, choosing it opens that piece's route. With several, it opens
    a menu with each one's label, its module, and its state, also when they belong to one module or to
    the shell's own pages.
  - **It is made from the tracked work in this tab and this session, and from nothing else.** It needs no
    request, stores nothing, and gives no access: the route it opens is checked like any other.
  - It is words, and a number when there are several pieces, not only a dot. It is announced once, politely,
    when it appears.
- **An action that needs the work to be stored,** such as Publish, is not available meanwhile, and says why.
- When the connection returns, all of it goes away by itself.

### 5. Closing or reloading the page

- When the page is hidden, the host calls `flush` on everything that is not saved. That is the last moment
  a phone reliably gives.
- **While something is not saved, and only then, the browser asks before the page closes or reloads**
  (`beforeunload`). The browser writes and draws that question. The product cannot style it, change its
  words, or offer anything better at that moment, and without it the work would be gone. It is not an
  exception to the ban on `alert`, `confirm`, and `prompt` (DESIGN §8.1, ADR 0059): those stay
  prohibited everywhere. The listener belongs to the host. A module never adds one.
- **What this does not cover, said plainly:** if a phone ends the tab, or a computer loses power, while
  there is no connection, the words typed since the last confirmed save are lost. The person has seen
  "Not saved yet" the whole time. Keeping such words on the device would mean storing church data in
  the browser, and that needs a decision of its own (see Deferred).

### 6. Signing out, and a session that ends

**Everything a module was given belongs to one signed-in period.** The shell already numbers these for its
own sign-in and sign-out (ADR 0034). From now on the API, live updates, navigation, `workspace`, and
`unsaved` that an instance holds carry the number of the period in which they were made. A period ends
just before the request to sign out is sent, when the server says that nobody is signed in, and when it
names another person.

- **At that moment** the instance's open requests are cancelled, its live updates are closed, and nothing more
  leaves it, retries included.
- **An answer that arrives later is dropped.** It reaches neither the module nor the host, and it can neither
  start nor overwrite a sign-in, as ADR 0034 already says for a module that was unmounted.
- **A save that was cut off is not saved.** The module keeps it as `waiting`, though the server may have stored
  it. A repeated save must therefore be harmless: it carries the same id as the first, and the
  module's server answers it as it answered the first, not as a conflict.
- **A request can never go out as somebody else.** All tabs share one session cookie, so another tab may
  sign in as another person while this one is still trying. The host therefore names, on every module
  request, the account it was made for, in a header the module cannot set. The API compares it with the
  session before the module's route runs, and refuses a difference with one fixed code. The host treats
  that as the end of the period. This comes on top of authorization, never in its place.

**Signing out** first calls `flush`, for a few seconds at most. If something is still not saved, an
in-product dialog names it and offers **Stay** and **Sign out and lose it** (ADR 0059). After that every
instance is unmounted and every place dropped, **before** the request to sign out is sent. If signing out
then fails, nothing comes back by itself (ADR 0034).

**A session that ends by itself** (expired, or ended elsewhere) shows sign-in at once. Places are dropped, and
modules with everything saved are unmounted. A module with unsaved work is **suspended**: its container is
taken out of the document, and as its period is over, it can neither send nor receive. The sign-in page
says only "Sign in again to keep what isn't saved", without a name or a title.

**Signing in again resumes nothing by itself.** The host goes in this order:

1. **Who is it?** It reads the principal. If that is another account, every suspended instance is dropped before
   anything else is asked for or drawn. If it cannot be read, everything stays suspended, and the person
   can try again.
2. **What may they do now?** It reads the navigation again, with each module's permissions and scopes for this
   person.
3. **Is that still what the instance was given?** For each suspended module:

| Compared with before | What happens |
| --- | --- |
| Every permission it had, in every scope, is still there | It may send again, and the host calls `flush`. When everything is saved it is unmounted, and the next visit gets a new instance with a new context. Otherwise the instance keeps its old context, which claims no more than the person has now, and the host calls its `onResume` handler, and **only after that has succeeded** can the instance be shown, with the person's words still in the fields |
| Some are gone | **It is never shown again.** It may send its save once more, and the server decides that with today's permissions. Then it is unmounted |
| All are gone, or the module is turned off or removed | It sends nothing, and is unmounted |

- **A module without `onResume`, or whose handler fails, is treated like the second row.** What was read before
  a session ended is never shown on trust.
- **Work that could not be saved this way is not passed over in silence.** The person is told that their access
  to that module changed and that something in it could not be saved. The message names the module and
  not the item, which may be something they may no longer see.
- After an hour, or when someone at the sign-in page chooses to discard it, it is dropped.
- **No kept state ever crosses accounts.**

### 7. When access changes while signed in

- The server decides on every save, as always. The host grants nothing by keeping something.
- **Showing an instance that was set aside** is preceded by the same comparison: the host reads this person's
  permissions for the module again, and follows the table above. If the server cannot be reached, which
  is the usual reason for work not being saved, the instance is shown as a page that stayed open would
  be: the same person, the same session, and nothing new read.
- A save that is refused for lack of permission is `needs-you`, and leads to ADR 0034's check of the
  session.
- If someone else changed the same thing, the module offers the choice between the two versions, as
  Announcements does. Nothing is overwritten because it waited.

### 8. Platform pages

The same rules hold for the shell's own pages, with the same machinery and no second one:

- What someone typed into a Settings form and has not applied is kept in the tab while they are
  elsewhere, and shown again as not applied (#190).
- **A password, key, code, or other secret is never kept,** and neither is a search for people. They are
  simply gone on leaving, as DESIGN §2.8 says.

### 9. What changes in earlier decisions

| Decision | What changes | What stays |
| --- | --- | --- |
| 0022, 0063 | `ModuleUiHostContext` gains `workspace?` and `unsaved?`, both optional | One small context, nothing in it an Ekklesia implementation; the mount ABI stays at version 2 |
| 0024 | A host that offers `unsaved` must not unmount while tracked work is not saved, except as sections 6 and 7 say | `unmount()` is idempotent and final, the host owns the container, a failed mount leaves nothing |
| 0026 | Leaving a module no longer always unmounts it: it may be set aside. Permission answers are read again before such an instance is shown, and an instance that was given more than the person now has is never shown | One module is displayed. A stale module never runs unseen without a reason: here the reason is named, visible, and ends. Permission answers stay hints; the server decides |
| 0034 | At sign-out the host asks modules to save first. When a session ends, a module with unsaved work is suspended instead of unmounted. Module requests name the account they are for, and the API refuses a difference (one more allowed request header where the browser and the API have separate origins) | The authenticated screen goes at once; the principal decides; login never shows anything of the last person; a failure is never a made-up logout |
| 0063 | While a module is set aside, its `navigation` stays where it was and refuses calls | Moving between a module's pages never remounts it, and everything else about it |

ADR 0032, 0057, 0059, 0062, and 0097 are not changed. The manifest is unchanged. The church time zone's
remount (planned as 0142) follows section 3.

### 10. Modules without it

- **Both members are optional,** as `navigation` is. A module looks for them and works without them. A
  standalone host and the display host do not offer them.
- **A module that does not track its work behaves as today:** it is unmounted on leaving, and its last save
  goes out as it does now. Its last route and scroll position are kept all the same.
- **What a module does to take part:** hold its working copies outside its pages, tell the host about each
  one until it is settled, keep trying while it is set aside, give each save an id that makes repeating
  it harmless, handle `onResume`, and use `workspace` for its view. Announcements' draft and Calendar's
  working copy already save, retry, and report conflicts.
- Core first and released, then each module against that release.

### 11. What has to be shown to work

This is finished only when it is proven in a real browser, with a real module and a real server. Every
case asserts three things: nothing the person typed was lost without a word, nothing said "Saved" too
early, and nothing of one person reached another.

| Where | Cases, each with the connection cut and with a save that is refused |
| --- | --- |
| Within one module | Another of its pages while an editor is unsaved, by the navigation, a link inside the module, Back, and Forward; two unsaved items on two routes, and two on one; one of them failing while the other is saved; returning to an item, whose page shows the working copy |
| Between modules | Leaving and coming back before and after the save; a link to another route of a module that is set aside, which opens that route and keeps the first item; a remount the host wants meanwhile |
| Finding it again | **Not saved yet** for a module that was left out of the list, one in a folded group, and one without a place in the phone's bar, in the sidebar, the dock, and on a phone; one piece and several; a Settings page; after the save, it is gone |
| The page | Hidden, closed, and reloaded, with and without unsaved work |
| The session | It expires while a save is under way, with the answer arriving before, during, and after the next sign-in; the save had in fact been stored; signing out with unsaved work, and a sign-out that fails |
| Another account | It signs in here: nothing of the first is requested or drawn, and its instances are gone. It signs in in another tab while this one retries: the API refuses the request, and nothing is written |
| Permissions | The same person returns with all of them, some, a smaller scope, and none; the module was turned off; a module without `onResume`, and one whose handler fails. In every case but the first, records read before are never shown |

## Alternatives

- **A store for unsaved work in the shell,** in the browser or on the server. Rejected by the maintainer: it
  would hold sensitive data outside the module that protects it, with none of its permissions,
  deletion, or audit.
- **Keep every visited module mounted.** Rejected by the maintainer: memory, timers, and live connections
  would grow with every visit.
- **Wait for the save before moving on.** Rejected: with the connection down, the person could not move.
- **Ask "Leave without saving?"** Rejected: DESIGN §2.8. People answer it without reading, and lose work.
- **Let the module hand its words to the host on unmount.** Rejected: the same store with a shorter life.
- **Keep the place in `sessionStorage`,** so that it survives a reload. Rejected: it would write filters and
  ids of sensitive things to disk. The address already survives a reload.
- **A manifest field that says "I keep work safe".** Not needed: tracking work is the statement, and it is true
  at the moment it matters.

## Consequences

- `@ekklesia/module-ui-sdk` and `@ekklesia/module-ui-host` gain a minor version. The module template and the
  development guide show both members, with a test kit that takes the connection away.
- The API's module routes gain one check before authorization, for the account a request names. A request
  that names none, from a client other than the Dashboard, is handled as today.
- A module set aside or suspended uses memory until its work is saved or dropped. That is at most one
  instance for each module with unsaved work.
- The checks that expect a module to be unmounted on leaving stay true for one with everything saved.

## Deferred

- One list of a person's unfinished work across modules (DESIGN §7.7). It needs its own contract and is
  not approved yet. The entry in section 4 is not that list: it shows only
  what this tab has not yet stored, and is empty in normal use.
- Keeping unsaved words on the device, encrypted, for a module that needs to work offline.
- Opening the same draft on two devices at once, beyond the refusal of an older copy that modules already do.
