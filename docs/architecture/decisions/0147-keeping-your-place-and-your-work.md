# 0147: Keeping your place, and never losing work that is not saved yet

- Status: Proposed. The maintainer approved this direction on 2026-12-27, and asked for the part about
  unsaved work and lost connections to be designed before it is considered complete. This ADR is that
  design. It is accepted on their approval of the pull request that adds it. Nothing here is built
  before that.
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
  /** Tells the host about one piece of work for as long as it is open. Returns "stop telling". */
  track(work: ModuleUiTrackedWork): () => void;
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

### 3. The host never throws unsaved work away

Before the host unmounts a module **for any reason** (another module chosen, a changed setting that
needs a remount, a newer version), it looks at the tracked work:

1. **Everything is saved:** it unmounts, exactly as today. This is nearly always the case.
2. **Something is not:** the person moves on at once, without a question or a delay. The module stays
   mounted but **set aside**: not displayed, inert, out of the accessibility tree. The host calls
   `flush`, and again when the connection returns and when the tab comes back into view.
3. **When everything is saved,** the host unmounts it.
4. **If the person comes back first,** the same instance is shown again, with the words still in the
   fields. There is never a second copy of an editor.

- **Nothing stays mounted for any other reason.** Only a module with work that is not saved is set aside,
  once, and only until that work is saved. No module has to stay mounted for its place to be kept.
- **A module set aside cannot act on the page.** Its navigation calls are refused, its location stays
  what it was, and it cannot open a dialog or a toast. Its requests to its own server go through as
  usual.
- **A remount the host wants waits** until the work is saved.

### 4. What the person sees

- **In the editor,** near the change (DESIGN §7.6): **Saving**, **Saved**, **Not saved yet**, or **Not
  saved** with the reason and what to do. "Saved" is never shown early.
- **In the navigation,** a module with work that is not saved says "Not saved yet" beside its name, in the
  sidebar, the dock, and the phone's bar. It is words for a screen reader, not only a dot.
  Choosing it leads to that work.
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

- **Signing out** first calls `flush`, for a few seconds at most. If something is still not saved, an
  in-product dialog names it and offers **Stay** and **Sign out and lose it** (ADR 0059). After that
  everything is dropped before the sign-in page is drawn.
- **A session that ends by itself** (expired, or ended elsewhere) shows sign-in at once, and everything of the
  person's leaves the screen. Places are dropped. Modules with unsaved work stay set aside, **with
  their requests refused by the host and their live updates closed.** The sign-in page says only "Sign in
  again to keep what isn't saved", without a name or a title.
  - **The same account signs in:** its permissions are read again, the modules may send again, and the
    work is saved or says why it cannot be.
  - **Another account signs in,** or someone chooses to discard it, or an hour passes: it is dropped, and for
    another account that happens before anything of theirs is drawn.
- **No kept state ever crosses accounts.**

### 7. When access changes meanwhile

- The server decides on every save, as always. The host grants nothing by keeping something.
- If the module is no longer available to this person, or was turned off or removed, the host says that
  the named work could not be saved, and lets go of it once they have seen that.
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
| 0024 | A host that offers `unsaved` must not unmount while tracked work is not saved, except as section 6 says | `unmount()` is idempotent and final, the host owns the container, a failed mount leaves nothing |
| 0026 | Leaving a module no longer always unmounts it: it may be set aside | One module is displayed. A stale module never runs unseen without a reason: here the reason is named, visible, and ends |
| 0034 | At sign-out the host asks modules to save first. When a session ends, a module with unsaved work is set aside with its requests refused, instead of unmounted | The authenticated screen goes at once; the principal decides; login never shows anything of the last person; a failure is never a made-up logout |
| 0063 | While a module is set aside, its `navigation` stays where it was and refuses calls | Everything else about it |

ADR 0057, 0059, 0062, and 0097 are not changed. The manifest is unchanged. The church time zone's
remount (planned as 0142) follows section 3.

### 10. Modules without it

- **Both members are optional,** as `navigation` is. A module looks for them and works without them. A
  standalone host and the display host do not offer them.
- **A module that does not track its work behaves as today:** it is unmounted on leaving, and its last save
  goes out as it does now. Its last route and scroll position are kept all the same.
- **What a module does to take part:** tell the host about each open piece of work, keep trying while it is
  set aside, and use `workspace` for its view. Announcements' draft and Calendar's working copy already
  have the four states and the save this asks for.
- Core first and released, then each module against that release.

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
- **This is finished only when it is proven** in a real browser, with a real module: the connection
  drops while typing, the person changes module, comes back, closes the lid, signs out, signs in
  as someone else; and the connection returns at every one of those moments. Each check asserts both
  that nothing was lost and that nothing said "Saved" too early.
- A module set aside uses memory until its work is saved. That is at most one instance for each module with
  unsaved work.
- The checks that expect a module to be unmounted on leaving stay true for one with everything saved.

## Deferred

- One list of a person's unfinished work across modules (DESIGN §7.7). It needs its own contract and is
  not approved yet. The states here are about this tab only.
- Keeping unsaved words on the device, encrypted, for a module that needs to work offline.
- Opening the same draft on two devices at once, beyond the refusal of an older copy that modules already do.
