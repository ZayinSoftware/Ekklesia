# Ekklesia Product & Interface Design Contract

**Status:** Active design contract

**Applies to:** Platform shell, Settings, first-party modules, Dashboard UI, member app, website/builder, display experiences, Classroom administration, and future first-party surfaces

**Relationship to roadmap:** [`ROADMAP.md`](ROADMAP.md) defines **what and when**. This file defines **how the product should behave and feel**.

---

# 1. Purpose

This document is the product-wide design contract for Ekklesia.

It exists so every screen, module, surface, and future contributor does not redesign the product from scratch. It records the intended user experience, shared interaction patterns, platform/module ownership boundaries, and the decisions that should remain consistent across the product.

The goal is not merely to make Ekklesia functional. The product should feel modern, coherent, predictable, and pleasant to use.

A useful design test is:

> **This is modern and feels good to use.**
>
> A normal user should not be thinking:
> - Where is this setting?
> - Why can’t I do this?
> - Why does it look like that?

This is a **normative contract**. First-party work should follow it unless an explicit later design decision supersedes it.

---

# How to use this guide

Building or changing a page? Start with Part 1. It is short and practical. The other parts hold the reasons, the platform's own areas, and decisions about particular modules.

| Part | What it holds | Sections |
| --- | --- | --- |
| 1. Building a page | The look (Windowlight), the page frame, lists, controls, feedback, shared components, changing a page safely, and layers | P1 to P14 |
| 2. Product-wide behavior | Principles, theme, navigation, states, deletion, accessibility, and what every module must do | §2 to §8, §24, §25 |
| 3. The platform's own areas | Settings, access, displays and devices, module management, first setup, diagnostics | §9 to §12, §22, §23 |
| 4. Modules and other surfaces | Decisions already made about each module and the member app, many of which are not built yet | §13 to §21 |
| 5. Decisions and review | Locked decisions, open work, the review checklist | §26 to §29 |

**Section and decision numbers never change.** ADRs, code, and pull requests cite them. A section keeps its number when it moves, so the numbers here are not in order. New page rules continue the P numbers.

## Four kinds of rule

| Label | What it means | To do something else |
| --- | --- | --- |
| **Required** | Every screen does this. | Change this guide first, in a reviewed pull request. |
| **Default** | Start here. It is right for most screens. | Choose what serves the task better, and say why in the pull request. |
| **Exception** | A departure this guide already accepts, with its reason. | Stay within the case it names. |
| **Open** | Nobody has decided yet. | Don't settle it inside a page. Ask, then record the answer here. §27 lists these. |

Part 1 uses the labels. Parts 2 to 5 were written before them and read this way: a locked decision (§26) and words such as *must*, *never*, and *prohibited* are Required; *prefer*, *should*, and *normally* are Defaults. [PRINCIPLES](PRINCIPLES.md) uses **Must**, **Should**, and **May** the same way.

A mockup shows direction. It never gives permission to remove information, a safeguard, or something people can do. Where a picture and these words differ, the words win.

The aim is not that every page looks identical. It is that every page feels like part of the same intentionally designed product.

---

# Part 1. Building a page

*Adopted 2026-12-27 by the maintainer's decision on the look of the product: **Windowlight**, a calm workspace of glass panes over the church's own background. It replaces an earlier proposal of the same day, "open by default". The rules that proposal gathered about lists, controls, saving, and deletion stand.*

*The technical side is in three decisions: [ADR 0145](../architecture/decisions/0145-windowlight-materials-backgrounds-and-accessibility.md) (glass, backgrounds, and readability), [ADR 0146](../architecture/decisions/0146-one-navigation-drawn-three-ways.md) (navigation), and [ADR 0147](../architecture/decisions/0147-keeping-your-place-and-your-work.md) (keeping your place).*

## P1. Windowlight

Panes of glass rest over the church's background, and people work on them. The look comes from materials, composition, layers, navigation, atmosphere, and how things respond, all together. It never depends on one picture: a church with a plain background gets a page that is just as deliberately designed. Window light is one ready-made background, not a rule.

**Panes**

- **Required. Every surface is one of four materials,** and says which. The shared parts (P12) already do.

| Material | Use it for |
| --- | --- |
| Thin | Navigation, a page's frame, toolbars |
| Medium | Cards, folders, Overview widgets |
| Dense | Lists, tables, forms, editors, anything read for longer; the phone's bar |
| Elevated | Menus, sheets, floating inspectors, dialogs, toasts (P14) |

- **Required.** A page or a module never sets its own opacity, blur, shadow, or color. All of them come from the shared tokens (§3), so that light, dark, the church's colors, and each person's amount of glass keep working everywhere.
- **Default. Open.** The title and the page's actions sit straight on the background. A list is one pane with a line between its rows. Nothing needs a pane only to have one.
- **Default. One level of pane.** Inside a pane, use rows, a heading, space, or a plain tint. Never glass on glass.
- **Required.** Rows, pictures, and slides never have glass of their own (ADR 0145).

**Composition**

- **Default. The task decides the layout, not a grid of equal cards.** Pages share materials, parts, and behavior. They need not share a shape. These are the examples to learn from:

| Page | What carries it |
| --- | --- |
| Overview | Widgets of different sizes, one of them allowed to be large (§5) |
| Images | Folders as stacks of their own pictures; the pictures themselves, edge to edge |
| Timeline | One large preview, the slides in a row beneath it, and an inspector beside it |
| Calendar | One continuous month that fills the page |
| Accounts | A quiet list, and the person's details beside it |
| Branding | The controls beside a live picture of the result |

- **Default. An inspector shows the details of what is selected,** beside the work and without leaving it. On a phone it is a sheet.
- **Required.** The layout holds with real content: long names, hundreds of pictures, many modules, nothing at all, and a church's own colors and background.

**Buttons and color**

- **Required.** Buttons are flat. The main one is solid in the church's color. The others are neutral glass or plain. No gloss, glow, or gradient on a control.
- **Required.** The church's color marks the main action, the selection, and focus. It never means danger, and danger never borrows it, so a church whose color is red has no ordinary button that looks like **Delete**.

**What people make is not the interface**

- **Required.** A slide and its preview, what a screen shows, uploaded pictures and video, and colors that mean something in a chart keep their own look. Light or dark, the theme, the background, the amount of glass, and the corner setting never change them. The controls around them, such as an editor's, still use the tokens.

## P2. The page frame

The navigation floats at the side, and the page sits beside it (§4.2).

```text
← Back to Signage                    only when P3 says so
Page title                           [ Second ]  [ + Main ]
One short sentence, or nothing

[ Search ]  ( All ) ( Drafts )                 [ Newest v ]
+---------------------------------------------------------+
| Row                                           status  : |
| Row                                           status  : |
+---------------------------------------------------------+

+---------------------------------------------------------+
| Section heading                                         |
| A section with its own heading                          |
+---------------------------------------------------------+
```

- **Required.** One page title, always at the top left of the page. Only a back link may sit above it: no module name or other label.
- **Required.** The page's actions sit at the end of the title's line, the main one last (P5).
- **Required.** Say a name once. A section heading never repeats the page title, and a page with one section needs no section heading. A phone has no bar at the top: the title says where you are (ADR 0146).
- **Default. Two widths.** Both start at the same edge, next to the navigation.

| Width | Use it for | Size |
| --- | --- | --- |
| Standard | Lists, forms, settings, reading | Up to 60rem (960 px) |
| Full | The Overview, calendars, picture libraries, schedules and other matrices, editors, builders | The whole page region |

- **Exception.** A workspace that needs more, such as an editor with a side panel or a live control screen, lays itself out inside the full width. Never squeeze a task to fit the standard width.
- **Required. Sizes come from these tokens.** The pixel values are Windowlight's starting values, here for reading only. The component gallery (P12) settles them.

| Part | Token | Default |
| --- | --- | --- |
| Page title | `typography.size-heading-1` | 34 px; 28 px on a phone |
| Section heading, on the page or in a pane | `typography.size-heading-3` | 18 px |
| Dialog or sheet title | `typography.size-heading-2` | 22 px |
| A row's name, body text | `typography.size-md` | 16 px |
| Buttons, fields, descriptions, details | `typography.size-sm` | 14 px; 16 px in fields on a phone |
| Edge of the page, and between sections | `spacing.xl`; `spacing.lg` at the edge on a phone | 24 px; 16 px |
| Between a heading and what it heads | `spacing.md` | 12 px |
| Between controls side by side | `spacing.sm` | 8 px |
| Corners of panes | a new, larger step | 22 px |
| Corners of pictures and of what lies inside a pane | `radius.lg` | 14 px |
| Corners of buttons and fields | `radius.md` | 10 px |

- **Required. Phones do the same work.** The order stays the same and the main action stays beside the title, or drops below it when the words don't fit. Anything that doesn't fit moves into the overflow menu, a sheet, or its own line. It is never dropped.
- **Exception.** A long editor may keep its main action in reach at the bottom of a phone's screen, above the navigation bar.

## P3. Back, and what navigation offers

- **Required. Back follows how the person got there** (§2.7, §4.8). A page opened from another page or workflow leads back to exactly that place and names it: "Back to Signage". This holds even when that place, or this page, is also in the sidebar.
- **Default.** A page opened straight from the sidebar has nowhere to go back to and shows no back link.
- **Required.** A back link is removed only when every way into the page has been checked. Deep links, refresh, and the browser's own Back and Forward keep working.
- **Default.** A page that does nothing yet is not offered in the navigation.
- **Required.** Hiding a page never removes a valid address. Its route still opens and says plainly what it is.

*Today's Settings pages follow ADR 0061 and ADR 0127: each has a "Back to Settings" link, and pages that are not built yet are in the navigation. That stays until the change that alters it records so in an ADR.*

## P4. Lists

- **Default.** A list is one Dense pane, one line between rows. A row holds only the parts its task needs, in this order:

| Part | For example |
| --- | --- |
| Drag handle, or checkbox | Reordering; choosing several |
| Icon, avatar, or thumbnail | A display, a person, a picture |
| Name | Always there |
| Description and details | Email address, date, room, number of slides |
| Status | P8 |
| One visible action | P5 |
| Overflow menu, chevron, or both | More actions; opening the item |

- Lists need not have the same rows. The order, spacing, and behavior are what they share.
- **Required. The chevron opens the item. The overflow menu holds more actions for it.** Neither stands in for the other.
- **Required. The item's name is the control that opens it, and it matches what happens.** It is a real link when it goes to another page, and a button when it opens something in place, such as a dialog with an event's details. A checkbox, a menu, or another button in the row stays separate and works on its own by keyboard and touch. No control ever sits inside another.
- **Default.** Selecting anywhere else in the row opens the item too, as long as that never gets in the way of the row's other controls or of selecting text.
- **Required.** Choosing several shows how many are chosen, the actions for them, and a way to clear the choice (PRINCIPLES §7). Dragging always has another way to do the same thing (PRINCIPLES §4).
- **Default.** Selecting an item to look at its details opens them in an inspector beside the list (P1), and the list stays where it was. An item that is a place of its own, such as a folder or a timeline, opens as a page.
- **Default.** Use something other than a list when the task calls for it: a picture grid (P10), a table for comparing values (§6.3), or separate panes when each item holds its own form or preview.

## P5. Actions

- **Default.** One main button for a page or a dialog, with a plus when it makes or adds something. **New** is for something the person makes: "New event". **Add** is for something that already exists: "Add display", "Add images".
- **Default.** Rows show few buttons, usually one or none. Actions used now and then go in the overflow menu.
- **Exception.** An action people use all the time stays in sight when that makes the work faster, even if a row then has two. Activating a timeline is one.
- **Required.** What is in an overflow menu can be reached by touch and keyboard. A right-click menu offers the same actions and is never the only way (PRINCIPLES §8).
- **Default.** An action that destroys something comes last in the menu, set apart, by its full name. Danger red appears in the confirmation (§8), not on every row.
- **Required.** Labels say what happens. **Remove** takes something out of a place and **Delete** ends it (PRINCIPLES §14).

**Buttons with only an icon**

- **Default.** These icons may stand alone where their meaning is clear: overflow menu, close, back, copy, drag handle, upload, previous and next, and delete when what it deletes and what follows are plain.
- **Required.** Each one has an accessible name, visible focus, a touch target of at least 44 px on a touch screen, and a tooltip unless its place already explains it.
- **Required.** None of them waits for hover to appear. What a mouse shows on hover is also visible at rest, or reachable from something that is.
- **Required.** A main action, or one people don't know yet, keeps its words. Saving space is not a reason to drop them.

The icon itself stays decorative (decision 94, ADR 0058): the button's name carries the meaning, whether or not it is drawn.

## P6. Choosing

These controls look like one family. Each keeps its own meaning, so pick by what the person is doing, not by looks.

| Control | Use it for | Example |
| --- | --- | --- |
| Segmented control | One of two to four short choices | Month or List; Public or Internal |
| Radio cards | One of a few, when words or a picture help people choose | System, Light, or Dark; what the sidebar shows; a background |
| Dropdown | One of many | Time zone, sort order |
| Filter chips | Narrowing a collection to what matches | Drafts, Scheduled |
| Checkbox | Any number of things, or yes or no inside a form | Rooms an event uses |
| Switch | Turning one thing on or off, at once | Automatic updates |

- **Required.** One selected color and one focus ring across the family. A check, a dot, or a position marks the choice as well, never color alone.
- **Required.** Assistive technology hears what the control is: a choice of one is a radio group, a chip is pressed or not, a switch is on or off.
- **Required.** *Selected* for an action and *turned on* never look the same (PRINCIPLES §7).
- **Default.** The main button's solid color is kept for the main button. A chosen option uses the lighter selected color, so the two don't compete.

## P7. Search, filters, and sorting

- **Default.** One toolbar above the collection: search, then filters, then sorting at the end of the line. Search has a magnifier, says what it looks through ("Name or email"), can be cleared, and narrows the list as the person types.
- **Default.** The label may be left off the screen where the purpose is clear.
- **Required.** Every field still has an accessible name.
- **Required.** It stays plain what is narrowing the list, and one step clears it (§6.4). On a phone, search takes the full width, sorting stays within reach, and the filters in use stay visible. "No matches" reads differently from "Nothing here yet".
- **Exception. Accounts** (ADR 0097). It may look like other lists, but it keeps its own rules, including who may look at all. Search runs only when the person presses **Search** or Enter. People who aren't owners find one account by its exact sign-in email. Every view and lookup is recorded and limited. The searched text never reaches the page's address, a log, or the browser's storage. The shared search field must support this way of working; live search never replaces it.
- **Required. Other directories of people decide their own rules.** People, for example, sets who may look, what is recorded and limited, how a search is started, and what it matches in its own reviewed decision, before its search is built. The rule about exact sign-in emails is for Accounts only: a Person may have no account and no email (PRINCIPLES §16). Until that decision, no directory of people uses live search.

## P8. Status, dates, and words

- **Default.** Show a status when it tells people something they wouldn't assume. Skip the badge that would be on every row, such as "Active" on every account.
- **Required.** Never hide an exception that matters: an unverified email, a deactivated or restricted account, something offline, a failure, changes not published yet.
- **Required.** A status says only what the system knows. *Active* means a timeline is chosen for a group of screens. *Playing* means a screen has reported it. Neither is used for the other.
- **Default.** Dates are short: "Thu, Dec 24", with the year only when it isn't this year, and "5 PM" or "5:30 PM".
- **Default.** The same words everywhere: "Try again" when something failed, "account" in lower case inside a sentence, "New" and "Add" as in P5, "Remove" and "Delete" as in P5.

## P9. Saving and feedback

Feedback appears where the change was made. §2.8 and §7 give the full rules.

| What happened | Where it shows |
| --- | --- |
| One field or control saved | Beside that control |
| A whole draft saved, as in an editor | Beside the page title |
| Work that could not be stored yet | There, and in the navigation: **Not saved yet**, which leads back to it (§7.6) |
| Something left the view and can truly be brought back | A toast with **Undo** |
| Something failed | Where it failed. It stays until resolved, and keeps what the person typed |
| The page can't load | In place of the content, with "Try again" |
| The result is already plain to see | Nowhere. Say it to assistive technology |

- **Required.** "Saved" appears only after the change is stored (§7.6). One change is reported in one place, except work that is not saved yet, which also shows in the navigation because the person may have moved on.
- **Required.** One shared toast system (§7.4). A toast is never the only sign of an error that needs action.
- **Required.** **Undo** is offered only when the system can really restore what was there.

## P10. Making things, and pictures

- **Default.** Ask in a dialog when a name or one choice is enough. Open a draft page when there is more to fill in (§2.8).
- **Exception.** Something that takes effect the moment it exists, such as a role, is made on a page with its own button rather than as a draft.
- **Default.** Pictures are the interface: a grid of previews on the page, each with its name and an overflow menu, opened by selecting the picture.
- **Required. Folders are places** (PRINCIPLES §6). They appear on the page with the pictures, as a stack of what is in them. Opening one gives it a heading, an address, and a way back. Chips may help to filter, but are never the only sign that a folder exists.
- **Required.** Making a folder, moving pictures, sorting, and the other controls work on a phone too.

## P11. Deleting

- **Required.** §8 and decisions 32 and 33 apply as they stand. No page simplifies its confirmation while restyling.
- **Required.** An event that has been published is cancelled, never deleted (§15.5).
- **Exception.** An event that was never published is deleted at once, with **Undo**, because the server can restore it exactly. This stands until the deletion policy is decided.
- **Open.** A clearer deletion policy is being prepared as its own decision (§27).

## P12. Shared components

- **Required.** Pages are built from `@ekklesia/ui` and the shared tokens. There is one component system. A page never makes its own version of something the package has.
- **Required.** When a shared component falls short, improve it there. The table below is the set the product needs. Anything beyond it joins the package when a second place needs it (ADR 0039, ADR 0145), and the copies it replaces are removed.
- **Required.** Modules use the published packages, never the shell's own code. A component change ships in an Ekklesia release first; a module takes it when it next updates its packages.
- **Default.** A module still owns its own screens (§2.6): a month grid, a slide editor, or a schedule matrix stays in the module, built from shared parts and tokens.
- **Required.** A shared component works by keyboard and touch, in light and dark, at every amount of glass and with none, at phone width, with reduced motion, and inside a module's isolated page (ADR 0040).

The right-hand column is the state on 2026-12-27. A part still to be added may get another name when it is built.

| For | Use | State |
| --- | --- | --- |
| Title, back link, page actions | `PageHeader` | To improve: the look |
| Page width and edges | `Page` | To add, from the shell's own |
| A pane, in one of the four materials | `Pane` | To add |
| A section with its heading | `Panel` | To improve: it becomes a pane |
| Search, filters, and sorting in one line | `Toolbar` | To add |
| Details beside the work, a sheet on a phone | `Inspector` | To add |
| A sheet | `Sheet` | To add, from the shell's drawer |
| List and its rows | `List`, `ListItem` | To improve: the parts in P4 |
| Table | `Table` | Ready |
| Button, icon button | `Button`, `IconButton` | To improve: tooltip and touch size |
| Overflow and right-click menu | `Menu` | To add ([#16](https://github.com/ZayinSoftware/Ekklesia/issues/16)) |
| Text fields | `Field`, `TextInput`, `TextArea` | Ready |
| Search | `SearchField` | To add, with a mode that waits for Search or Enter (P7) |
| Segmented control, radio cards | `SegmentedControl`, `RadioCards` | To add, from the shell's own |
| Filter chips | `FilterChips` | To add |
| Dropdown | `SelectMenu` | To improve ([#15](https://github.com/ZayinSoftware/Ekklesia/issues/15)) |
| Checkbox | `Checkbox` | Ready |
| Switch | `Switch` | To add |
| Status | `Badge` | Ready |
| Dialog, confirmation | `Dialog`, `ConfirmationDialog` | To improve: elevated ([#13](https://github.com/ZayinSoftware/Ekklesia/issues/13)) |
| Saving, Saved, Not saved yet, Not saved | `SaveStatus` | To add, from the shell's own |
| Toast | `ToastProvider` | To improve: Undo and placement ([#15](https://github.com/ZayinSoftware/Ekklesia/issues/15), [#18](https://github.com/ZayinSoftware/Ekklesia/issues/18)) |
| Nothing here, can't load, loading | `EmptyState`, `ErrorState`, `Skeleton` | Ready |
| Notice inside a page | `InlineNotice` | Ready |
| Text to copy | `CopyField` | Ready |
| **Advanced** and other details | `Disclosure` | To add ([#21](https://github.com/ZayinSoftware/Ekklesia/issues/21)) |
| Choosing a file | `UploadDialog` | To add, from the shell's own |
| A folder or album as a stack of its pictures | `Stack` | To add |
| Icons | Lucide (decision 94) | Ready for the shell; modules in [#17](https://github.com/ZayinSoftware/Ekklesia/issues/17) |

**The component gallery** shows every shared component in each of its states, in light and dark, at each amount of glass, on several backgrounds, on desktop and phone. It is made of the real components from the real package, never drawings of them.

- **Required.** Once it exists, **the gallery is the visual reference** for Core and for every module, and it replaces the State column above. Where a picture in a document disagrees with the gallery, the gallery wins. Where the gallery disagrees with a Required rule here, the gallery is wrong and gets fixed.
- **Required.** A new or changed shared component is in the gallery, in every state, in the same pull request.
- It is for contributors, and is not part of what churches install (ADR 0145).

## P13. Changing a page that exists

- **Required.** A page keeps everything it could do and everything it told people. List both before changing it, and check the list after. Moving something is fine: an overflow menu, a details view, or **Advanced**. Losing it needs its own decision.
- **Required.** These pages keep what is named here:

| Page | What stays |
| --- | --- |
| Devices, which was Displays | The pairing instructions and every step of pairing; connection state, when a screen was last seen, and its management actions |
| Accounts | Unverified email, deactivated or restricted, and every other exception; the rules in P7 |
| Signage: Timelines | Activation for a channel group, playback, and scheduling as they work today; *Active* and *Playing* stay different (P8) |
| Signage: Images | Seeing all images at once, or only those not in a folder; making folders, moving images, sorting, and every other control, on a phone too; folders as places (P10) |

- **Required. Nothing moves to Windowlight before the maintainer has approved this guide and its three decisions.** After that, in this order:

  1. The materials, the background, and the shared components, in Core.
  2. The component gallery.
  3. The shell's navigation, Branding, and the rest of Settings.
  4. Keeping your place and unsaved work (ADR 0147).
  5. Each module, in its own repository, against the Ekklesia release that has all of this.

  This says what comes first. It starts nothing by itself: ROADMAP's stages, and each repository's own releases, still decide when.
- **Required. A module that has not moved yet keeps working and stays readable.** The host puts one Dense pane behind it, and the tokens it uses keep their names and meaning (ADR 0145 §10). Nobody has to release a module because the shell changed.
- **Required.** A page moves as a whole. No page is half old and half new.

## P14. Layers

Some things lie in front of the page for a moment. What is behind them must never compete with them.

| Layer | Behind it | Closes with |
| --- | --- | --- |
| Menu, dropdown, tooltip | The page stays as it is | Escape, or a press anywhere else |
| Floating inspector | The page stays in use | Its close button, or Escape |
| Sheet, on a phone | Dimmed and out of reach | A swipe down, its close button, Escape, or a press outside |
| Dialog | Dimmed and out of reach | Its own buttons, or Escape for Cancel |

- **Required.** Every layer is Elevated: the most solid material, the strongest blur, and a clear edge. Text and pictures behind it are not readable through it.
- **Required.** One layer at a time, with one exception: a menu, or a confirmation, may open from a sheet or a dialog.
- **Required.** Focus moves into a sheet or a dialog, stays there, and goes back to where it came from (ADR 0059).
- **Default.** Prefer the lightest one that fits. A choice is a menu. Details are an inspector. A decision with consequences is a dialog. Work that takes a while is a page.

---

# Part 2. Product-wide behavior

These sections apply to every screen, whoever owns it.

# 2. Core design principles

## 2.1 The church's identity is the product identity

Normal users should experience the church's product, not the underlying platform brand.

There must be no hard-coded **Ekklesia** branding in normal user-facing UI.

Visible identity comes from instance configuration:

- Church/product name.
- Church logo.
- Optional compact/icon logo.
- Theme colors.
- A background for the Dashboard, and how much glass it uses (§3.8).
- Website identity.
- Email presentation.
- Login/onboarding presentation.
- Mobile-app presentation.
- Favicons/app icons where configurable.

Internal repositories, packages, diagnostics, logs, source code, and advanced system information may use Ekklesia terminology.

Church branding in the Dashboard shell is optional. A church may show its logo/name or hide either/both.

### Preferred user-facing language

Prefer neutral labels such as:

- Settings
- Your account
- Notifications
- Displays
- Modules
- Platform services
- Security
- Storage
- Email

Avoid unnecessary platform branding such as:

- Ekklesia Settings
- Ekklesia account
- Powered by Ekklesia

---

## 2.2 Minimal by default

The visual language should be **simple, minimal, calm, and deliberate**.

Prefer:

- Clear hierarchy.
- Strong typography.
- Generous but purposeful spacing.
- Few competing primary actions.
- Contextual controls.
- Progressive disclosure.
- Card/list interfaces over dense control panels.
- Subtle motion that explains where something came from or went.
- Consistent patterns across modules.

Avoid:

- Dense screens full of unrelated information.
- Large clusters of equally prominent buttons.
- Decoration that competes with the work: gloss, glow, neon, heavy borders, or effects for their own sake. The church's background and the glass over it (P1) stay calm and behind the work.
- Technical details in ordinary workflows.
- Filling space merely because it exists.
- Module-specific visual languages that make the product feel fragmented.

Relevant information may be dense when it belongs together. Density should reflect task context, not an arbitrary “everything must be spacious” rule.

The product should feel premium, immersive, and quiet. Minimal is not the same as plain: Windowlight (P1) gives it a character of its own, and the church's colors and background make it the church's. Visual inspiration may borrow from the clarity and restraint of modern Apple applications and the friendliness of the YouVersion Bible app, without copying either product.

### Concise by default, detail on demand

Minimal applies to words as much as to visuals. The general principle is §2.9, *Concise by default, detail on demand*.

---

## 2.3 Simple does not mean limited

The system may support advanced workflows while keeping the normal path obvious.

Complexity should be progressively disclosed.

A normal user should not need to understand:

- Repository structure.
- Database terminology.
- API vocabulary.
- Container topology.
- Internal permission identifiers.
- Module manifests.
- Networking jargon.

Advanced/technical views may expose those details when useful.

---

## 2.4 Church-configured, not Ekklesia-prescribed

Ekklesia should provide strong defaults while allowing churches to organize the product around how they actually operate.

Church-level configuration may include:

- Navigation groups/folders.
- Navigation ordering.
- Group icons.
- Overview/dashboard widgets.
- Roles and permission templates.
- Rooms/locations.
- App navigation and enabled features.
- Notification behavior.
- Module auto-update preferences.
- Website structure and content.
- Safeguarding rules, where lowering a protection takes two people (§20A.1).

Do not assume all churches organize ministries, staff, rooms, or workflows the same way.

For now, Dashboard layout/navigation configuration is global for the church rather than personalized per user. This deliberately reduces complexity. What a person chooses for themselves is comfort, never arrangement: light or dark, motion, amount of glass, and the side the navigation is on (§3, §4.2).

---

## 2.5 Shared things should look and behave shared

If multiple modules need the same real-world resource, it should not be recreated separately inside each module.

Examples:

- One person has one canonical person identity.
- One household has one canonical household identity.
- One display has one global display identity.
- One room/location is reusable across modules.
- One account has one account identity.
- Shared providers such as email/storage are configured once.

Modules own relationships to shared resources, not duplicate versions of the resources themselves.

---

## 2.6 Modules own domains, not the platform

Modules own domain-specific data, workflows, and UI.

The platform owns shared administration and shared physical/system resources.

### Platform-owned

- Accounts/identity.
- Authorization framework.
- Shared navigation shell.
- Settings shell.
- Displays/devices.
- Rooms/locations.
- Branding/theme configuration.
- Mail delivery.
- Push delivery.
- Text message delivery.
- Storage-provider configuration.
- Module installation/update/lifecycle.
- Global security/system configuration.
- Diagnostics and instance information.

### Module-owned

- Signage timelines/content.
- Scheduling assignments.
- Sermons/media records.
- Calendar events/registrations.
- Chat conversations.
- Check-In sessions/workflows.
- Classroom-specific workflows.

Modules should not rebuild platform Settings inside themselves.

---

## 2.7 URLs represent real application state

The browser URL must represent the current place in the product.

Requirements:

- Refreshing a module subpage returns to that subpage.
- Tabs/subsections that represent meaningful pages receive routes.
- Deep links are supported.
- Browser Back/Forward behaves predictably.
- A module must not reset to its home page simply because the browser refreshed.
- Platform deep links preserve a useful return destination.

If Signage sends the user to **Settings → Devices → Add device**, returning should take the user back to the Signage workflow that sent them there.

Back navigation should reflect actual history/context rather than forcing a link to an unrelated app/home page.

**Navigation is not cancellation.** *(Added 2026-12-27; ADR 0147.)*

- Going to another module or page never discards anything, asks anything, or waits.
- Choosing a module again returns the person to where they were in it: the same page, item, filter, and scroll position.
- Choosing the module that is already open changes nothing. Its first page is an entry of its own, chosen on purpose.
- An address that was asked for always wins: a link, a bookmark, a notification, Back, and Forward open exactly what they name.
- What a person may see is checked again every time. A remembered place gives no access.
- A search for people is never remembered (P7).

---

## 2.8 Save as you go, publish deliberately

*Updated 2026-12-09 by the maintainer's decision on saving. PRINCIPLES §13 gives the reasons.*

Work saves itself while people make it, as in a shared online document. Nobody has to remember to save, and nobody loses work by leaving. Publishing stays a deliberate act.

Saving:

1. Edits save automatically as the person works, and the UI shows that they are saved (§7.6).
2. Leaving a task never discards work and never asks about unsaved changes. A person can stop midway, do something else first, and come back to find the work as they left it (§7.7).
3. A new item becomes a draft as soon as the person enters anything. A half-made event is a draft event, not lost work and not an error. A new item that is opened and left untouched leaves nothing behind.
4. Drafts are saved with the church's data rather than in one browser, so work started on a phone can be continued on a computer.

Publishing:

5. Nothing is published automatically. Content becomes public, or reaches the people it is for, only when a person publishes it or deliberately schedules its publication.
6. Editing something already published creates a draft of the change. The published version stays exactly as it is until the person publishes again.
7. A scheduled publication publishes the version the person scheduled. Edits made after scheduling stay a draft, and the editor shows that they are not in the scheduled version until the person publishes or schedules them.
8. Publishing, scheduling, submitting for approval, and sending (for example, a schedule sent to volunteers) are actions the person takes. Autosave never performs them, and an action labelled **Save** never publishes.

Drafts:

- A draft is never public. Until it is published it is visible only to people who may edit that content, it follows that content's permissions, and personal information in it is protected as it would be in the published item (PRINCIPLES §17).
- A draft never keeps a password, sign-in code, or other secret. The person enters it again when they return.
- Drafts do not clutter published views. Where an item normally lives, its draft is marked as a draft.
- Discarding a draft is the person's choice and follows §8 in proportion to the work it removes, with Undo where practical. Discarding the draft of a published item returns to the published version; it never unpublishes the item.

This model applies where appropriate to:

- Events.
- Website pages.
- Announcements.
- Media metadata.
- Schedules before they are published or sent.
- Other publishable content.

Work with no separate published state, such as a person's record, a folder's organization, or a renamed image, saves each change as it is made, with its result shown near the change (§7.6).

A change whose effect is immediate and church-wide, live, or security-relevant, such as church settings, access and roles, a display assignment, a live control, or a Signage operation, follows its domain contract and does not gain a Publish step (PRINCIPLES §13). Autosave never applies part of such a change. A change that only works complete, such as a mail server's connection details, takes effect when the person applies it, with its effect clear before they do. Leaving midway still asks nothing and keeps the person's unfinished input for them to continue, apart from any secret.

Saving as you go is for people working in Ekklesia. A form that someone sends to the church, such as a guest's event registration, is stored only when they submit it.

---

## 2.9 Concise by default, detail on demand

*A general Ekklesia design principle, adopted by the maintainer on 2026-11-26 (first applied in the review of Settings → Accounts, Stage 2 task 19c).*

Ekklesia should be intuitive, not instructional. This principle applies to every Dashboard page and every module's interface, in all future Ekklesia design.

- **Interfaces prioritize the task.** A default view shows the information and actions needed for the current task, explained in one or two short sentences where explanation is needed at all.
- **No redundant explanations.** Headings, status badges, chips, labels, and controls are not followed by text that repeats what they already say.
- **Detail on demand.** Detailed consequences, operator instructions, commands, and technical information use progressive disclosure, such as instructions, **Details**, or **Advanced**.
- **Warnings stay visible.** An important warning that applies now remains immediately visible, never behind a disclosure.
- **Security stays understandable.** A security requirement is stated briefly where it applies (for example, "This password is commonly used. Choose another."), without turning the interface into documentation. The reasons and the full rules are available on demand.

In practice:

- Detail on demand stays complete and accurate. Progressive disclosure changes prominence, never meaning, safeguards, or security boundaries.
- The same link or action appears on a page once.
- A page's sub-header is one short sentence that fits on one line on a phone, or nothing. Most pages need none, because the title already says what the page is. *(The maintainer's wording review, 2026-12-20.)*
- The Dashboard is not a manual: no repeated explanations, and no instructional copy for what the controls already make clear.
- Modules follow the principle through the shared components and patterns (§2.5), so a module's pages read like the platform's own.

---

# 3. Theme, branding, and visual system

## 3.1 Shared semantic design tokens

All normal UI color comes from shared semantic design tokens.

First-party modules must not hard-code their own normal UI palettes.

The Settings UI presents friendly concepts rather than raw CSS variable names.

Examples:

- Primary/accent.
- Background.
- Surface.
- Primary text.
- Secondary text.
- Border/divider.
- Success.
- Warning.
- Error/destructive.
- Information.
- Focus.
- Selection.

Modules should reuse existing shared tokens wherever possible.

If a module genuinely needs a semantic color concept the platform does not provide, that module may define an appropriate module-level setting/token rather than inventing an arbitrary hard-coded color.

An advanced theme view may expose lower-level token control.

The four materials (P1) are tokens too. Their values start from the approved model and are settled by measuring real rendering, not by taste in one page (ADR 0145).

## 3.2 Light/dark/system

Every normal first-party interface must support:

- Light.
- Dark.
- System.

Default user preference is **System**.

Each user may override the mode for themselves. That preference should sync across their devices.

Church administrators do not force the default to something other than System as the normal model.

Modules consume semantic tokens and must not assume a white background, black text, or one specific brand color.

The church's background never decides light or dark. It has a rendering for each, and the person's choice picks it.

## 3.3 Reduced motion

Reduced-motion behavior should default to the operating-system preference.

A user may override it in personal settings.

Animations should remain subtle even when motion is enabled.

## 3.4 Branding assets

Dashboard branding should support:

- Church name.
- SVG logo.
- Optional separate light/dark logo treatment if needed.
- Optional app/favicon override.

Prefer SVG for church logos in the platform branding workflow to simplify scaling and theme integration.

## 3.5 Typography

Core product typography remains fixed by the design system rather than being freely church-configurable.

This preserves consistency and prevents theme configuration from breaking readability.

The interface typeface is **Roboto**. Ekklesia loads and serves Roboto itself (licensed font files shipped with the platform, never fetched from a third-party font service at run time), and every part of the interface uses it: the Dashboard shell, module UI, dialogs, menus, notifications and form controls. The platform's own interface font is the fallback while Roboto loads and for scripts the bundled files do not cover. Ordinary interface text never falls back to a serif.

## 3.6 Shape/radius

Corner radius/roundness may be configurable through the theme system.

This should remain bounded by safe design-system ranges rather than allowing arbitrary CSS.

## 3.7 Theme editing

Settings → Branding is one place for the church's name, logo, colors, background, and amount of glass, beside a live picture of the result: the Dashboard, sign-in, and a phone, in light and dark. Ready-made starting points set several of these at once, and can be undone.

Theme editing should provide:

- Friendly controls.
- Live preview.
- Reset to defaults.
- Advanced token controls when needed.

Do not require administrators to edit CSS variables directly.

## 3.8 Backgrounds and glass

*Added 2026-12-27 (ADR 0145).*

- The church chooses a background: a ready-made one drawn from its colors, a plain one, or its own picture. Each has to look intended, the plain one as much as any.
- A background may move very slowly. It stops for reduced motion, and never delays the page.
- A background never carries information, and nothing depends on seeing it.
- Text, outlines, icons, and focus stay readable on any picture a church chooses, at its worst point and not on average. The product makes sure of that by itself: a picture appears only once the browser showing it has checked it, and where it can't be checked, it is lifted or dimmed far enough for any picture there could be. It never tells an administrator that their picture has too little contrast and leaves it there.
- The church chooses how much glass: **Solid**, **Subtle**, **Balanced** (the default), or **Full**.
- Each person may choose less for themselves in their appearance settings. **System** uses the church's choice, or Solid when their device asks for less transparency.
- Solid is a complete design, not a fallback. Where a browser cannot draw glass, or draws it badly, people get Solid.
- Displays and kiosks don't use the church's background. What they show is content.

---

# 4. Dashboard shell and navigation

## 4.1 Shell responsibilities

The Dashboard shell owns:

- Global navigation.
- Responsive page framing.
- User/account controls.
- Settings entry points.
- Church-configured navigation groups.
- Module navigation placement.
- Routing/deep links.
- The entry point for resuming unfinished work (§7.7).
- Theme delivery.
- Shared error boundary.
- Shared loading behavior.
- Accessibility baseline.

Modules should not implement competing global shells.

## 4.2 Desktop sidebar

There is one navigation, drawn in three ways: expanded, as a dock, and on a phone (§4.6). All three show the same structure in the same order (ADR 0146).

**Expanded** is a floating sidebar:

- The church's branding, as the church chose it (below).
- Overview.
- The church's groups, with their modules' icons and names.
- The open module's own pages, beneath it (§4.4).
- Settings.
- The user/account area at the bottom, with the button that collapses the sidebar.

**Collapsed** is a dock of icons:

- A logo at the top when the church's choice shows one, and nothing otherwise.
- An open group shows its modules' icons. A folded group is one icon that opens a menu.
- Every icon has an accessible name, and a tooltip on hover and on keyboard focus.

In both:

- The church's branding, Overview, Settings, and the account stay in sight. Only the groups scroll. The design has to work for a church with many modules, long names, and a small window.
- The church chooses how the sidebar starts. After that, collapsed or expanded is remembered by each browser. The side, left or right, is each person's own choice and follows their account.
- **Not saved yet** appears above the account while something in this tab has not been stored (§7.6). No arrangement hides it.
- The button that collapses or expands it is always at the account, whatever the church chose for its branding.
- Choosing where you already are changes nothing (§2.7).
- A person sees the modules and Settings pages they can use. What the navigation shows is never what decides access: every page and every request is checked by itself.

Sidebar branding has four settings: the church's name only (the default), logo only, name and logo, or hidden. Hidden removes the whole branding card and the space it takes, and never substitutes product branding. It is a sidebar presentation preference only: the configured church name and logo stay stored and available for their other uses. Decided by the maintainer on 2026-12-04 (Stage 2.5a slice S4; ADR 0102 §9). The owner chooses it at the top of Settings → Navigation, beside a live picture of the sidebar, not in Branding (ADR 0134).

No persistent top navigation bar is required for ordinary application navigation.

The shell should avoid duplicating navigation between a top bar and sidebar.

## 4.3 Navigation groups/folders

Administrators can create navigation groups/folders and place modules within them.

Requirements:

- Groups are church-global, not per-user.
- Groups have user-selected icons.
- Use a permissively licensed/free icon library: Lucide (see locked decision 94).
- Administrators can reorder groups.
- Administrators can drag modules into/out of groups.
- Navigation changes update the Dashboard immediately.
- Administrators can leave a module out of the navigation. That takes no access away: its address and links to it still work. Turning a module off is something else, and happens in Discover.
- Ungrouped modules still have a clear location.
- Anyone can fold a group for themselves, in their own browser. Folding changes nothing for others.

A group is organizational UI, not a security boundary.

Do not assume a specific ministry taxonomy. A church may group Signage with Roster, Media with Calendar, or organize everything differently.

## 4.4 Module sub-navigation belongs in the global sidebar

Modules with multiple meaningful pages/tabs should contribute that navigation to the global sidebar rather than rendering a second unrelated tab strip inside the module area.

The open module expands where it is, and the other modules stay in sight, one choice away:

```text
Overview
▾ Presentation
    Signage            its name heads its pages; it is not a link
      Playback         its first page
      Timelines
      Images
      Settings
    Announcements
▸ People & Ministry
Settings
```

The selected subpage must also be reflected in the route/URL.

Module-local tabs are still appropriate for tightly scoped detail views where the tabs are part of one resource rather than primary module navigation.

## 4.5 User/account area

The current user appears at the bottom of the sidebar.

Selecting the account area opens product-owned UI containing items such as:

- Profile/account information.
- Personal preferences.
- Appearance settings: light or dark, motion, amount of glass, and the side of the navigation.
- Notification preferences.
- Sign out.

Personal settings live here, not mixed into church-wide Settings.

## 4.6 Mobile navigation

A phone has a **floating bar at the bottom**, within reach of a thumb:

- Up to four places the church chose, and **All pages**. Until the church chooses, they are Overview and the first three modules in its order.
- When the open page is somewhere else, All pages shows that place's name.
- The open module's own pages are a second row in the same bar.
- **Not saved yet** is a row of its own on the bar, while it is needed.
- **All pages** opens a sheet with the whole navigation: the same groups, modules, and pages, in the same order as on a desktop.

Do not invent a completely different information architecture on mobile.

If a path is:

`Settings → Devices → Add device`

that conceptual path should remain the same on desktop and mobile.

The bar never covers the end of a page, a focused field, or an open keyboard.

Individual screens may simplify their layout for smaller displays, but the navigation model should remain familiar.

## 4.7 Tablet

Tablets use the sidebar, and it starts as a dock where there is no room for both it and a full page. The hierarchy and the routes are the same.

## 4.8 Back behavior and breadcrumbs

Back button + page title is the preferred baseline for nested screens.

Breadcrumbs may be supported as an optional user/church preference and should be **off by default** until proven useful.

Deep-linked Settings flows must preserve return-to-origin behavior.

P3 says when a page shows a back link.

---

# 5. Dashboard home/overview

## 5.1 Configurable widget surface

The Dashboard landing page is an **Overview** composed of cards/widgets.

Modules may contribute widget definitions to the Dashboard, for example:

- Upcoming serving assignments.
- Current livestream status.
- Recent media performance.
- Unread chats.
- Upcoming events.
- Display health.

The church chooses which widgets appear, how they are arranged, and which one deserves more room. A widget may offer more than one size.

For now:

- Layout is global for the church.
- Personal pinning/favorites are not required.
- Personal rearrangement is not required.

This keeps behavior predictable and reduces complexity.

## 5.2 Module-contributed widgets

A module may advertise one or more overview widgets through a supported platform contract.

The module does **not** automatically force those widgets onto the Overview.

The administrator chooses which contributions to enable.

**No widget is a fixture.** The next event in large type is a widget like any other: a church may make it large, small, or leave it out. The Overview a new church starts with makes no assumption about how that church works. It does not presume services, livestreams, screens, or any other activity, and shows nothing for a module that is not there.

## 5.3 Overview design

Overview should remain useful rather than becoming a wall of metrics.

Cards should answer real operational questions, not exist merely because a module can expose a number.

Widgets differ in size and shape with what they show. The arrangement adapts to the window without leaving holes, and on a phone it becomes one column in the church's order.

Someone who may change the Overview arranges it on the page itself: move, resize, remove with **Undo**, and add. Dragging always has another way to do the same thing.

A widget for a person's unfinished work (§7.7) waits until modules can report it through a contract. It is not part of this direction's first version.

---

# 6. Search, create actions, lists, and filters

## 6.1 Global search

Global search is desirable if it is genuinely useful and accurate.

It is not a Stage 1 blocker.

When implemented:

- Results are grouped by domain/module.
- Results support direct navigation.
- Quick actions may be offered where appropriate.
- Modules may still provide specialized local search where their domain needs it.

A command palette (`Ctrl/Cmd+K`) remains an open future option rather than a locked requirement.

## 6.2 Global Create

A global Create action is optional and remains unresolved.

If implemented, modules must explicitly contribute supported creation actions rather than the shell guessing what can be created.

The action should only exist if it improves workflows without cluttering the shell.

## 6.3 Cards over dense tables by default

For normal management lists, prefer card/list presentation over traditional dense tables unless a true matrix/table better fits the task.

On phones, desktop tables should generally transform into cards or focused lists rather than forcing horizontal scrolling.

Exceptions include workflows where a matrix itself is the core interaction, such as scheduling.

## 6.4 Filters and sorting

List screens should remember meaningful filters/sorts when the user returns.

Requirements:

- The filtered state must be obvious.
- Clearing filters must be easy and visible.
- Saved filters may be supported.
- Refreshing should not unexpectedly reset the current view. What should survive a refresh belongs in the page's address, or in a preference the module saves. Everything else a person set is kept while the tab is open (§2.7).
- A search for people is never remembered (P7).

---

# 7. States, feedback, and forms

## 7.1 Loading

Prefer skeleton placeholders and local loading states.

Avoid blanking an entire page when already-loaded context can remain visible.

When a task genuinely takes time and useful progress is available, show that progress.

## 7.2 Empty states

An empty state is what appears when a list/resource has no content yet.

It should answer:

- What is missing?
- Why does it matter?
- What should the user do next?

Use concise text and a clear action.

Illustrations are not required.

Example:

> **No displays yet**
> Pair a display before assigning Signage content.
> **Add display**

## 7.3 Errors

Errors should be clear and concise, and may be technical when that helps explain the actual problem.

Avoid useless output such as only showing an opaque error code.

Good error presentation explains:

- What failed.
- What the user can do.
- Whether retry is appropriate.

Administrators may expand an error for:

- More technical detail.
- Likely causes.
- Possible resolutions.
- Diagnostic IDs/log references where safe.

## 7.4 Toasts

Use toast notifications only when they add useful confirmation beyond the UI state itself.

Default placement: **top center**.

Default minimum duration: approximately **3 seconds**, with longer display time for longer messages.

Users may eventually configure notification duration/behavior.

Critical/breaking errors remain persistent until acknowledged or resolved.

Routine conflict/validation errors may disappear normally.

## 7.5 Undo/recovery

Where practical, reversible actions should support Undo.

Destructive deletion should also support a short recovery window where the underlying model allows it, potentially measured in hours rather than seconds.

“Deleted” and “purged permanently” need not always be the same operation.

## 7.6 Forms and autosave

Forms should validate progressively while the user works when the validation can be understood immediately.

Examples:

- Password requirements update while typing.
- Invalid dates become clear as they are entered.

Required fields use `*`.

Additional guidance may be available through concise help text or hover/tap help where appropriate.

Advanced/rarely used options belong behind an **Advanced** disclosure.

Forms save as the person works (§2.8). A form does not need a Save button to keep work. Each change shows its state near where it was made (PRINCIPLES §12):

| Shown | Means |
| --- | --- |
| **Saving** | On its way. Nobody has confirmed it yet |
| **Saved** | The server has confirmed it |
| **Not saved yet** | It could not be stored, and is being tried again without the person doing anything |
| **Not saved**, with the reason | Trying again will not help. The person has to choose or change something |

**"Saved" is never shown before the change is stored.** A save that failed keeps the person's input on screen.

Leaving a form never asks about unsaved changes. When the connection is down (ADR 0147):

- The person can go on working and move anywhere. Their words stay as they typed them, and are there when they come back.
- The navigation shows **Not saved yet** on every page until it is stored, and choosing that leads back to it. It is there even when the module itself is folded away, left out of the navigation, or not in a phone's bar.
- The same holds inside one module: opening another of its pages is not the end of what was being written.
- Anything that needs the work to be stored, such as **Publish**, waits and says why.
- Signing out tries once more, and then says what would be lost.
- Only while something is not saved, the browser itself asks before the tab is closed or reloaded.
- Nobody's unsaved words are written to the device or kept by the shell. They are never shown to another person who signs in, and never sent in that person's name.
- When a session ends, the same person signs in again to go on. What they may see is checked before anything of the page comes back.

## 7.7 Resuming unfinished work

*Added 2026-12-09 with the maintainer's decision on saving (§2.8). One list across modules is a later capability: it needs its own contract and approval, and nothing in Windowlight builds it. Keeping a person's place while they work (§2.7) comes first.*

People are interrupted: a phone call, a question at the door, a task that has to happen first. Coming back to what they were doing should take one step.

- A person can see their own unfinished work in one place, most recent first: drafts they started, and published items with changes they have not published yet.
- That place is reachable in one step from anywhere in the Dashboard, on phone, tablet, and desktop.
- Choosing an item returns the person to where they left off: the same item, page, and step, with their place kept (§2.7).
- Each item is recognizable: its name or preview, what kind of item it is, and when it was last changed. An unnamed draft gets a useful label, such as "Untitled event, started Tuesday".
- Unfinished work also appears where it normally lives, marked as a draft. A half-made event can be found in Calendar as well.
- The list is personal and shows only what the person may still open (PRINCIPLES §17). Its content is personal; it does not add personal layout customization (§5.1).
- Nothing interrupts the person to remind them of a draft.
- A draft can be discarded from the list, following §2.8.

The shell owns this entry point. Modules list their own unfinished work through a supported platform contract, as they contribute widgets (§5.2), and the shell presents it.

---

# 8. Destructive actions and confirmations

## 8.1 Native browser dialogs are prohibited

Normal product UI must never use:

- `window.alert()`
- `window.confirm()`
- `window.prompt()`

Use product-owned dialogs/sheets/popovers instead.

The browser's own question before a tab closes with unsaved work (§7.6) is not one of these. Only the shell turns it on, and only while something is not saved.

## 8.2 Meaningful deletion requires deliberate confirmation

The previous two-click `DELETE → ARE YOU SURE?` pattern is **not** the preferred design for meaningful deletion.

For records/resources whose deletion matters, use a proper product-owned confirmation dialog.

Examples include:

- People.
- Media.
- Events.
- Modules.
- Displays.
- Roles.
- Website pages.
- Signage content where accidental removal would matter.

The dialog should:

- Name the resource.
- Explain the consequence.
- Explain recoverability.
- Require deliberate typed confirmation such as `DELETE` or the resource name when appropriate.
- Provide an obvious safe Cancel action.

Small, readily reversible UI changes do not need typed confirmation.

For especially serious transfers/deletions, requiring the exact resource name is preferred.

---

# 24. Accessibility and interaction baseline

Target **WCAG AA** as a firm product requirement.

At minimum:

- Keyboard-operable controls.
- Visible focus.
- Semantic labels.
- Sufficient contrast.
- Screen-reader-friendly status updates.
- Errors connected to their fields.
- No meaning conveyed by color alone.
- Reduced-motion support.
- Reduced transparency, and high-contrast mode with the system's own colors.
- Everything usable at 400% zoom and in a window 320 px wide.
- Touch targets appropriate to the context.

Large kiosk-sized touch targets are required where the workflow is kiosk/touch-first.

Do not unnecessarily inflate all desktop controls merely to satisfy kiosk ergonomics.

Keyboard shortcuts may be added for power users where discoverable and safe.

## 24.1 How glass is proven readable

*Added 2026-12-27 (ADR 0145).* A pair of colors that passes on a white page says nothing about glass over a photograph. Shared components and shell pages are checked in real browsers, on:

- Awkward pictures: very dark, very bright, busy, striped, strongly colored, half dark and half light. And no picture.
- A picture that arrives late, can't be checked, or is checked wrongly.
- Light and dark, and all four amounts of glass.
- Neutral and strong church colors.
- Every state: rest, hover, focus, pressed, selected, disabled, busy, error.
- Text at 4.5:1 (3:1 when large). Outlines of controls, icons that carry meaning, and the focus ring at 3:1.
- Reduced motion, reduced transparency, and high-contrast mode.
- Phones, tablets, desktop windows, and zoom.
- A slower office computer and an older phone.

What a machine can check runs with every change. The rest is recorded with the devices it was done on. The numbers from the approved model are encouraging. They are not evidence about the product.

---

# 25. Module UX contract

Every first-party module must:

- Use instance branding rather than hard-coded platform branding.
- Follow the simple/minimal visual direction.
- Work intentionally on phone, tablet, and desktop where the module is an administrative surface.
- Support light/dark/system, every amount of glass, and any church background.
- Build its pages from the shared components and follow Part 1.
- Use shared semantic tokens/components where appropriate.
- Put primary module navigation into the global shell/sidebar.
- Give meaningful module pages real routes/deep links.
- Respect shared resource ownership.
- Use centralized Settings for global/module configuration.
- Provide useful empty states.
- Preserve context while loading.
- Keep the person's place, and tell the shell about work that is not saved yet (§2.7, §7.6).
- Handle error/permission/offline states.
- Avoid browser-native dialogs.
- Use deliberate typed confirmation for meaningful deletion.
- Expose technical detail progressively.
- Respect accessibility requirements.
- Use public contracts for cross-module interaction.
- Avoid hidden dependencies on another module's implementation.
- Avoid horizontal-scroll-only administration as the sole mobile experience.

Installing a first-party module should produce a coherent working UI, not a backend-only puzzle.

---

# Part 3. The platform's own areas

What Core owns and every church has, whatever modules are installed.

# 9. Settings architecture

Settings is the canonical home for shared/global administration.

The current platform Settings destinations are:

- Branding: the church's name and logo (General joined it, ADR 0129). Its colors, background, and amount of glass join them (§3.7, §3.8).
- Navigation: what the top of the sidebar shows, then the sidebar's groups (ADR 0067, ADR 0134).
- Displays.
- Discover.
- System.

As additional platform administration lands, Settings may add first-class destinations for domains such as:

- Users / Accounts.
- Roles & Access.
- Rooms / Locations.
- Email.
- Notifications.
- Storage.
- Security.
- Safeguarding (§20A.1).

Module configuration appears as first-class entries in a separate Modules group within Settings rather than being nested under Discover.

Exact grouping may evolve visually, but the ownership model and route separation are locked.

## 9.1 Navigation consistency

Settings uses the same navigation language on desktop and mobile.

Do not move the same feature to an unrelated place merely because the screen size changed.

The Settings landing page is a real destination rather than an automatic redirect. It may summarize the platform and module settings the current user is allowed to open.

## 9.2 Personal versus church settings

Church-wide configuration lives in the normal Settings navigation.

Personal configuration lives under the user/profile card.

Users without management permission should not see church administration controls they cannot administer.

Having permission to use a module does not imply permission to change where that module sits in navigation or alter church-wide configuration.

## 9.3 Module settings

All module settings are reachable through centralized Settings.

Normal module configuration uses the module's stable id directly under Settings:

`/settings/<module-id>`

Example:

`Settings → Modules group → Signage`

with the route:

`/settings/signage`

A module may offer a convenient **Settings** link/button that deep-links there and preserves a validated return destination to the workflow that sent the user.

Do not maintain a second independent settings system inside each module.

Discover is not the module's configuration area. It owns module discovery, installation, lifecycle management, and module updates.

## 9.4 Discover and module lifecycle

Discover is the centralized module lifecycle area.

Its canonical destinations are:

- `/settings/discover` — Discover's own page: find and install modules.
- `/settings/discover/installed` — installed modules and their updates.

`/settings/discover/browse` and `/settings/discover/updates` are earlier addresses, kept as aliases that open Discover and Installed and are respelled in place. Nothing links to them (ADR 0064, ADR 0127).

The user-facing term remains **Modules** inside Discover. Examples include:

- Discover modules.
- Installed modules.

There is no normal `/settings/modules` destination. Module settings remain at `/settings/<module-id>`, separate from lifecycle management.

## 9.5 About this instance

Settings should include an instance/system area displaying useful information such as:

- Platform version.
- Instance version.
- Operating-system/deployment information where meaningful.
- Installed modules/versions.
- Diagnostics/service health.
- The platform's own update, and a short **History** of earlier ones (ADR 0152).

Technical details may be progressively disclosed.

---

# 10. Permissions, roles, and access

## 10.1 Human-readable permissions

Internal permission IDs remain implementation details.

The UI uses clear action language such as:

- View.
- Create.
- Edit.
- Delete.
- Manage.

Permissions are grouped by module/domain and capability.

A role is edited as a matrix: one row per area, with a short name, and a **Read** and a **Write** box. Write includes Read, so ticking Write ticks Read, and unticking Read unticks Write. Each permission keeps its own box. Each tick takes effect at once, with Undo. A permission's longer description shows only when asked for.

The exact simplification into combined levels (for example View vs View & Edit) may vary by domain, but the system must not collapse distinct risk boundaries merely for visual simplicity.

Example: a church may need someone who can create/edit livestream schedules but cannot delete media.

## 10.2 Roles plus additional grants

Roles are the preferred baseline.

A user may also receive additional direct capabilities on top of the base role.

This is legitimate and should not be visually discouraged as an error.

The UI should clearly explain where effective access comes from:

- Role.
- Additional direct grant.
- Dependency/inheritance.
- Temporary grant.

## 10.3 Role templates

Ekklesia may ship starter templates such as:

- Owner.
- Administrator.
- Staff.
- Volunteer.
- Media Team.
- Nursery Worker.
- Small Group Leader.

These are starting points, not sacred built-in roles.

Churches may edit, duplicate, rename, or remove them as appropriate.

## 10.4 Permission dependencies

If a capability inherently requires another capability, the UI handles that dependency automatically.

Administrators should not need to discover hidden prerequisites.

## 10.5 Temporary access

Role/grant assignment may optionally expire.

Support convenient durations such as:

- 24 hours.
- 7 days.
- Through Sunday.
- Custom date/time.

Expiry is optional, never required by default.

## 10.6 Visibility of access

A person/profile may show a readable summary of their effective access to users authorized to inspect/manage that person's permissions.

---

# 11. Displays, devices, rooms, and locations

## 11.1 Shared rooms/locations

Room/location is a reusable platform concept.

It may be associated with:

- Displays.
- Classroom computers.
- Check-in stations.
- Other devices.
- Events/rooms where useful.

Users should be able to browse/sort devices by room/location.

## 11.2 Global display identity

Each physical display has one platform-owned identity.

Core attributes include:

- Stable internal ID.
- Globally unique user-visible name.
- Room/location.
- Pairing status.
- Online/offline state.
- Last seen.
- Device/browser information.
- Active module assignment.
- Current logical content description.
- Pair/revoke/history information.

If a user creates a conflicting display name, the UI should explain the conflict and may suggest names such as `Foyer-1` and `Foyer-2`.

A future **Find display** action is desirable for locating similarly named physical screens.

## 11.3 Display presentation

The Devices page should adapt to screen size.

At-a-glance content may include:

- Name.
- Room/location.
- Online/offline.
- Active module.
- Logical content, e.g. `Signage timeline: Sunday Service`.
- Last seen.

Do not require an actual screenshot of the physical display. A visual display/icon representation with logical status is enough by default.

## 11.4 Pairing flow

Canonical flow:

1. Screen shows pairing code.
2. Administrator opens **Settings → Devices → Add device**.
3. Administrator enters/approves pairing code.
4. Administrator gives the display a globally unique name.
5. Pairing completes.
6. The new display appears in the UI **without requiring a page refresh**.
7. Modules may then assign behavior/content.

The pairing screen should be focused and uncluttered.

## 11.5 Pairing/session lifetime

Credential/session lifetime may be configurable per display/device policy.

Use cases range from:

- Short-lived temporary screens.
- Permanent unattended displays.

Revocation remains explicit and immediate.

## 11.6 Multi-module display usage

A physical display may potentially serve more than one module over time.

The platform should support explicit priority/arbitration rules rather than letting modules fight for the screen.

Manual platform-level override may be available.

A module may only control its own active display behavior. For example, Signage cannot issue a blackout override while Parent Call owns the display.

## 11.7 Display/device history

Authorized administrators should be able to inspect history such as:

- Pairing date.
- Last seen.
- Assignment changes.
- Revocations.
- Relevant lifecycle events.

## 11.7a Computers and the on-site node (#297, #303)

*Settings → Devices* extends the platform's device model beyond displays to managed computers and the on-site node (ROADMAP Stage 2.6). They follow this section's rules: one platform identity and globally unique name per device, rooms, explicit pairing and approval, immediate revocation, and history.

A device's page shows, concisely by default (§2.9):

- Name, room, and online/offline state with when it was last seen.
- The role or roles the device has, and what it reported it can do.
- Its **desired** settings and the settings it has **applied**, shown honestly: a change is *Pending* until the device confirms it, then *Applied* or *Failed* with the device's reason.
- Software version and its update settings, once device updates exist: channel (Stable or Preview), update window, any hold or pinned version, the last result and update history, and a **Roll back** action to the previously installed version.

Modules do not manage devices. A module's pages are organized around its operator tasks and refer to devices by their platform names, as Signage assigns content to displays without managing them. An offline device is never shown as still doing what it last reported.

*Updated 2026-12-31 ([ADR 0178](../architecture/decisions/0178-one-devices-install-for-every-managed-computer.md)):* one program, **Devices**, is installed on every managed computer. Its pages follow these rules:

- **Adding a computer** starts with a scan, or a typed code of 8 characters. Then the person confirms who they are, chooses a new computer or one to restore, and gives it a name, a room and its programs.
- **An ordinary page shows a name, a room, what runs there and whether it is well.** Words such as Linux, certificate or network rule are under **Details**, or appear when somebody has to act on them.
- **Online is not the same as well.** Online means that the computer answers. Each program has its own state beside it.
- **Three things stay apart:** what was chosen, what the computer has taken over, and the newest copy that was checked. A failed copy says *Failed*, shows the last good one, and never counts as saved.
- **Restoring** shows first which point everything comes back to, and at the end what could not be restored. Equipment that the old computer can still reach is listed, and waits until somebody has dealt with it.
- **Maintenance** holds automatic work and routine messages for a computer or a room, and ends by itself. It never hides anything on the page. Something important that stopped, a copy that failed or is overdue, a failed update and security warnings always come through.
- **Before a change to sound or picture that is in use,** the page shows Now and After, and it goes back by itself unless somebody keeps it.
- **What Devices can't know, the page says.** It doesn't call an app's add-ons checked, or a container well when it only knows that it runs.

On a computer without Ekklesia, the same program has a setup page of its own, for that one room. It is called Devices there too.

## 11.8 Future wayfinding

The room/display model should not prevent future wayfinding features.

Example future concept: a parent receives a Parent Call and nearby displays can direct them toward the correct room.

This is not a 1.0 requirement, but the data model should not make it impossible.

---

# 12. Module management

## 12.1 Discover

Discover is the canonical user-facing home for module discovery and lifecycle management.

It has two views:

- **Discover**, its own page — find and install modules.
- **Installed** — inspect installed modules, manage their lifecycle state, and update each one where it is listed.

Both use a card/library presentation rather than a dense package-manager table.

Version numbers do not need to dominate normal UI; they belong in details/diagnostics.

## 12.2 Repository-based installer

The first install flow:

`Settings → Discover → a module → Install`

Discover lists our own modules (ADR 0143). Installing from a repository URL comes later, as a second way into the same flow.

Discover's own page is the discovery layer over the same installer rather than a separate installation system. A future richer catalog/Marketplace experience should extend this flow rather than creating a second installation mechanism.

## 12.3 Inspect before execution

Before activation, inspect and validate:

- Module identity.
- Version/release.
- Platform compatibility.
- SDK compatibility.
- Dependencies.
- Required artifacts.
- Migrations.
- Requested platform services.
- Direct external connections.
- Integrity/signature mechanism when defined.

## 12.4 Human approval

Explain requested access in ordinary language.

### Uses platform services

Examples:

- Read people information.
- Read household relationships.
- Send email.
- Send push notifications.
- Store files.
- Use displays.
- Run scheduled jobs.

### Direct external connections

Examples:

- YouTube.
- Facebook/Meta.
- Stripe.
- Twilio.
- Other vendor APIs.

### Personal information

How the module uses personal information, from its data declaration (§20A.11): what it holds, why, how long it is kept, and who else receives it. A module that stores children's information shows that prominently.

Technical details such as version, manifest version, checksums, and migrations are under **Details**.

## 12.5 Updates

Each update is shown with what it updates (ADR 0127):

- **A module's update** is on its card in `Settings → Discover → Installed`, with its own **Update** action. Modules with an update ready are listed first.
- **The platform's own update** is in `Settings → System`, beside the installed version. It has one line for its state, one button at most, and a quiet **History** (ADR 0152).
- **A managed device's software** is on that device's own page in Settings.

There is no separate Updates page.

Churches may choose automatic module updates, switched on and off on Installed.

Auto-update is configurable/toggleable.

If an update requests **new permissions/platform capabilities/direct external connections**, automatic update pauses and requires explicit administrator approval.

Software on managed devices (classroom computers, players, and other on-site agents) is not a module update (#297, decision 4). It follows the device's release channel (Preview or Stable) automatically, outside services and active device use, with verified rollback. Only independently signed releases are installed, and neither the on-site node nor Ekklesia holds the release-authoring signing key. Each device's page shows its channel, version, and last result rather than asking for approval of each release. A device update that would need new access pauses for approval, as a module update does. There is no arbitrary remote command execution.

Updates can be adjusted per computer, with room or group defaults: the update window, the channel (Stable or Preview), a hold until a date or a pinned version, and rolling back to the previously installed version. Rollback is a deliberate action with a confirmation that names the version it returns to. Switching a computer from Preview to Stable returns it to Stable's version only when the version it is on declares that safe; otherwise the page says the computer stays until a newer Stable release replaces it. (#303)

*Updated 2026-12-31 ([ADR 0178](../architecture/decisions/0178-one-devices-install-for-every-managed-computer.md)):* apps by others, and Docker containers that a church lets Devices manage, are on the computer's page too, each with **Automatic**, **Ask me** or **Leave alone**. Containers start on **Ask me**, and what limits their update, such as storage that can't be copied, is shown before anybody agrees. A version approved centrally is only available. Whether and when it is installed stays the church's choice.

An update's review shows, where relevant:

- Component/module name.
- Current version.
- Available version.
- Compatibility.
- Release/source details.
- New access requests.
- Migration summary.
- Important warnings.
- Whether a restart or other follow-up action is required.

Platform-update details may differ from module-update details, but both use the same kind of review, each beside what it updates.

**The platform's own update** (ADR 0152) uses the same words everywhere:

- **Available:** there is a newer version. **Getting ready:** the server prepares it, and everyone keeps working. **Ready:** it was checked on this server with the installed modules, and can start. **Scheduled:** it starts tonight, and can be cancelled. **Blocked:** something has to happen first, and the button leads there, such as to Backups.
- A version is called ready only when nothing stands in its way.
- **It brings the modules along** (ADR 0176): the button says *Update all* when it does, and the page names each module and what it can newly do. *Only* the platform's version is offered beside it where every module also works as it is.
- **A module never blocks it.** When one doesn't work with the new version yet, the page advises against updating: *Better wait*, with **Wait** as the main button and **Update anyway** beside it. It names every module that would be off, says until when, and that nothing in it is lost. A module left out stays on Installed, *Waiting for its own update*.
- The owner chooses **Now** or **Tonight**. Tonight is 3 AM in the church's time zone. A night on which it couldn't run isn't repeated by itself.
- People who are working get notice first. An open page is never reloaded for them.
- An update that didn't work is said in one sentence, with what is true now. *The old version is back, and everything saved is still there* is said only once that was checked. Until then the page says that the old version is being put back, or that the server needs help.
- An update that was decided is never said to be undone, even when nobody has used it yet. If a last step is still open, it says *Installed, not finished yet* and what is missing.
- **History** uses the same words, one for each update: *Installed*, *Installed, not finished yet*, *Didn't work, the old version came back*, *Needs help*, or *Didn't run*.

## 12.6 Availability

Disabled modules disappear from normal navigation and their routes should no longer behave as normal active module routes.

Re-enabling restores them.

Uninstalled modules are gone from the active product and must be reinstalled to return.

Historical metadata may be retained where needed for safe reinstall/migrations.

## 12.7 Installation/update continuity

Normal install/update should not require manually stopping the whole API.

The product expectation is safe staging, validation, activation, health-checking, and switchover with only minimal reconnect disruption. For now that is a short restart that happens by itself (ADR 0143): the review says so before, the Dashboard says "Back in a moment" during it, and a change that fails is undone.

The platform's own update takes minutes, not seconds (ADR 0152). Until it is over, a **waiting page** stands at the church's address, in the church's name, logo and colours, and works after a reload and on any device:

- It shows the stage the update is really in, and an estimate that is called one. It never shows a made-up percentage.
- It says it plainly when the old version is being put back, and when the server needs help.
- Everyone who opens the address sees it, so it shows no version, path, log or reason. Those are in `Settings → System` for the owner.
- An open Dashboard stays as it is, with everything typed, and says when the server is back. A save that got no answer is never called saved, and is sent again by itself only when repeating it can't do it twice and the same person is still signed in. The Dashboard's own pages never do: they keep what was typed, show what is there now, and the person decides.

Displays stay paired and come back by themselves. No page says that they keep playing meanwhile until that is proven with the module that plays.

---

# 22. Onboarding and initial setup

## 22.1 Linear first-run setup

Initial deployment uses a guided setup flow.

Preferred high-level sequence:

1. Domain/deployment choice.
2. Owner account creation.
3. Continue remaining setup in the web Dashboard.

## 22.2 Domain/deployment

Domain/proxy guidance is a normal part of setup, but must remain flexible.

Support guided common options such as Cloudflare/Caddy while allowing:

- Skip for later.
- Use my own/reverse proxy choice.
- Other deployment arrangements.

Do not assume every church uses Cloudflare.

## 22.3 Email and optional services

Setup should test email configuration when provided.

Email configuration may be skipped and completed later.

Other optional services may also be skipped.

## 22.4 Completion

After initial setup, take the owner to the Dashboard.

A dismissible setup checklist may remain until important configuration is complete, such as:

- Email.
- Users.
- Displays.
- Modules.
- Other instance essentials.

---

# 23. Diagnostics, help, and technical detail

## 23.1 Contextual help

Help/tooltips should appear throughout the Dashboard where useful.

Help language is written for ordinary church volunteers/staff first.

## 23.2 Technical details

Advanced administrators can access technical details such as:

- IDs.
- Versions.
- API-related information.
- Diagnostic information.
- Likely resolutions.

Do not expose this by default to every ordinary user.

## 23.3 Diagnostics screen

Provide a central diagnostics/system-health experience.

Default view:

- Simple health indicators.
- Green/yellow/red or equivalent accessible status semantics.

Detailed view:

- Service health.
- Storage.
- Database.
- Module health.
- Notifications/email status.
- Other meaningful metrics.

Color must never be the only indication of state.

---

# Part 4. Modules and other surfaces

Decisions about particular modules and the member app. Many describe work that has not started: they are kept so it starts from what was already decided. [`ROADMAP.md`](ROADMAP.md) says what is built and when the rest comes.

# 13. People and households

## 13.1 People list

The People experience emphasizes:

- Name.
- Photo/avatar.

Profile photos may be visually prominent when present. If absent, use a simple/subtle silhouette placeholder rather than making the placeholder dominant.

## 13.2 Households are first-class

Households have their own identity/page and are also visible through linked people.

A household page may show:

- Members.
- Relationships.
- Shared address/contact details.
- Household head/administrative relationship where appropriate.

Do not assume all adults belong to separate households.

The data model must support examples such as:

- Adult child living with parents.
- Grandparents living in the same home.
- Multiple unrelated adults sharing one household.
- Parent/child relationships independent of household membership.

Household membership and personal relationship are separate concepts.

## 13.3 Relationships

Support relational linking such as:

- Parent.
- Child.
- Adult child.
- Grandparent.
- Spouse.
- Guardian.
- Other relevant relationship types.

The model should not infer authority/guardianship merely because people share an address.

Guardianship is recorded explicitly, and only by office staff (§20A.4).

## 13.4 Person profile

A profile may use sections/tabs such as:

- Overview.
- Contact.
- Household.
- Attendance.
- Giving.
- Groups/Chat membership.
- Notes.
- Permissions.

Sensitive sections disappear entirely for unauthorized users.

## 13.5 Custom fields

Administrators can define church-wide person fields, for example:

- Baptism date.
- Membership date.
- Ministry-specific custom information.

These fields should remain manageable rather than turning the profile into an uncontrolled schema editor.

## 13.6 Duplicate detection

Duplicate detection occurs during creation but must not rely on name alone.

Support legitimate suffixes and naming distinctions such as Jr./Sr./III.

Behavior depends on confidence:

- Low confidence: subtle warning.
- Higher confidence: stronger warning/review.
- Very high confidence: may require explicit acknowledgment before creating a second record.

## 13.7 Reversible merges

Person merges should be reversible where feasible.

Merge history is visible to authorized administrators, not ordinary users.

---

# 14. Scheduling / Roster

## 14.1 Primary view

The primary scheduling interface is a **people/positions matrix** rather than only a calendar.

A service/event should be able to show all teams/ministries together on one screen.

## 14.2 Drag and drop

Drag-and-drop is a first-class scheduling interaction where it improves speed.

Accessible non-drag alternatives must also exist.

## 14.3 Volunteer visibility

Once a schedule is published/sent, volunteers may see:

- Their own assignments prominently.
- The rest of the team/schedule so they know who they are serving with.

Do not restrict the ordinary volunteer view to “only me” by default.

## 14.4 Acceptance

Assignment acceptance behavior is configurable per church.

Examples:

- Auto-accept.
- Require volunteer acceptance/decline.

## 14.5 Context-aware conflicts

Scheduling conflicts must understand ministry context.

Examples:

- Sound booth + usher at the same time may be impossible.
- Greeter + later offering message may be perfectly valid.

Conflict rules should therefore be configurable by ministry/position/time overlap rather than using a simplistic global “already scheduled” check.

Over-scheduling warnings should use the same contextual model.

## 14.6 Templates

Recurring service templates may define standard positions for repeated events.

Positions may optionally be marked required/optional.

---

# 15. Calendar and Events

## 15.1 Calendar view

Default to Month view.

The user's selected view should persist across refresh/navigation rather than resetting unexpectedly.

## 15.2 One event model

Registration is a feature of an event, not a separate kind of unrelated record.

Recurring events are created/edited in the same event workflow.

Do not require a special unrelated page merely to make an event recurring.

## 15.3 Recurring editing

Support the familiar choices:

- This event.
- This and following events.
- Entire series.

## 15.4 Registration

Registration forms may support conditional questions.

Public registration pages inherit church branding.

Guest registration must be possible without creating an account.

A one-time guest registration also does **not** need to create a permanent People record.

If that person later creates an account or becomes a real contact/person record, Ekklesia may attempt a careful match/link rather than duplicating them.

## 15.5 Cancelling and deleting

Once an event has been published, it can only be cancelled. It stays on the calendar, marked as cancelled, so people who planned on it can see what happened. This holds for Public and Internal events, and also if the event is later taken back to a draft. The server refuses to delete it, so this never depends on a hidden button.

The same goes for one date, or this and following dates, of a published repeating event. Changing when the repeat ends is an ordinary edit: the later dates are left off the calendar, not shown as cancelled.

An event that was never published can be deleted. So can a draft of changes to a published event, which leaves the published event as it is.

---

# 16. Media and livestreaming

## 16.1 Media home

Media should emphasize recent content visually, especially sermons, rather than defaulting to a dense archival table.

## 16.2 Series and speakers

Sermon series are first-class entities with artwork/metadata.

Speakers/preachers should link directly to People records where possible rather than existing only as free-text duplicate names.

Scripture references should be prominent on sermon/media pages.

## 16.3 Creation workflow

Support multiple entry paths:

- Drag a media file onto the Media page and begin record creation.
- Create a media/sermon record first and attach media.
- Use the API for automated workflows.

## 16.4 Processing

Primary UI may simply show **Processing**.

An expandable detail view should reveal stages such as:

- Uploading.
- Extracting audio.
- Generating derivatives.
- Publishing podcast/RSS.
- Creating thumbnails.
- Other pipeline stages.

## 16.5 Thumbnails

Explicitly uploaded artwork wins.

Automatically generated thumbnails are used only when no deliberate image was provided, and admins can override generated artwork later.

## 16.6 Livestream scheduling

Livestream publishing is integrated into scheduling a livestream/event rather than living as an unrelated publishing utility.

Also support spontaneous/unscheduled livestreams.

Admins can configure defaults for spontaneous streams such as:

- Destination(s).
- Title/naming template.
- Visibility.
- Other provider-specific defaults.

Do not autoplay livestream video in the member app merely because it is live.

---

# 17. Website and Builder

## 17.1 Visual canvas

The Website Builder should be a true drag-and-drop visual canvas, conceptually similar to GrapesJS.

Users edit a visual representation of the page.

## 17.2 Themes and blocks

Themes control the website's visual language/colors.

Modules may contribute content blocks/components that can be dragged into pages.

Theme values should flow into those blocks so module-contributed website content feels native to the site.

## 17.3 Expert freedom

Do not permanently prevent advanced users from custom layout/CSS capabilities.

Instead:

- Keep advanced customization behind an expert/advanced mode.
- Warn when a change can break responsiveness/accessibility.
- Preserve safe defaults for ordinary users.

## 17.4 Preview

Desktop/mobile preview is required, but the previews do not need to be shown simultaneously.

## 17.5 Draft, publish, approval, history

Website supports:

- Drafts.
- Explicit publish.
- Optional approval workflows.
- Revision history.
- Scheduled future publication.

Scheduled publishing is a first-class requirement.

## 17.6 Multiple websites

One Ekklesia instance may manage multiple independent websites.

Each site may have its own pages/domain/theme configuration while still consuming shared instance/module data.

This allows a church to manage, for example, a primary church site and a ministry/center site from the same Dashboard.

---

# 18. Chat, groups, messaging safety, and notifications

## 18.1 Chat is primary

Chat is the primary communication concept.

Groups are primarily chat groups rather than an abstract container that happens to have chat attached.

A group without any communication experience is not currently a priority.

## 18.2 Conventional chat UX

Chat should use familiar patterns:

- Conversation/channel name.
- Message stream.
- Composer.
- Reactions.
- Attachments.
- Mentions.
- Replies.

Replies should remain inline/contextual rather than forcing every reply into a detached thread experience.

Features should be implemented well rather than rushed merely to check a 1.0 box. Incomplete features may ship later.

## 18.3 Announcement-style conversations

Church-wide announcement communication may allow replies without exposing every reply to the entire audience.

Selected leaders/moderators may receive responses.

A reply containing personal information should be movable into a new/private conversation with only the appropriate participants.

## 18.4 Direct messages and minors

Adult-to-adult direct messaging is allowed normally.

Messaging involving minors requires structural safeguards.

Examples:

- An adult initiating a conversation with a minor must include an appropriate additional adult/guardian according to policy.
- For ordinary ministry logistics, that may be a parent/guardian or another authorized ministry adult.
- If a minor reaches out for help involving a parent/guardian, the parent does not automatically have to be included.
- Sensitive support conversations should include at least two appropriate adults.

§20A.6 gives the detailed rules. The product enforces them structurally rather than relying only on warning text.

## 18.5 Notification inbox

The app includes an in-app notification inbox.

A reasonable default may show the most recent ~25 items, with configuration available later.

## 18.6 Notification preferences

Users control notification preferences per module/channel and per delivery method:

- Push.
- Email.
- In-app.

Administrators should not normally force arbitrary notification types to be mandatory.

## 18.7 Notification aggregation

Avoid spamming users for repetitive scheduling events.

Example: if someone is scheduled multiple times in November, prefer a summarized notification such as:

> You're serving in November — tap to see when.

rather than sending one independent noisy notification per assignment when aggregation is appropriate.

---

# 18A. Communications

The maintainer set this direction on 27 December 2026 and refined it the same day. It says what the product must do for its users. How it is built is proposed in ADRs [0148](../architecture/decisions/0148-messages-are-delivered-through-core-routes.md) to [0151](../architecture/decisions/0151-people-checks-a-contact-number-and-it-is-never-a-sign-in.md), which are not accepted yet (§18A.10). This section authorizes no implementation and moves no roadmap stage.

## 18A.1 Ekklesia owns the experience

Staff write, design, personalize, address, schedule, approve, send, and follow up on a message inside Ekklesia. An outside provider only delivers it, and can be replaced. Staff never have to design or manage a message in a provider's own product.

The product must not repeat what makes other church email tools frustrating:

- A footer that cannot be changed.
- Branding of the vendor that cannot be removed.
- Too little control over layout and header width.
- Personal details, such as a name or a date, that cannot be filled in automatically.
- A monthly email allowance set by the product.
- The same manual work every month.

## 18A.2 Email designer

The email designer is part of Ekklesia, made from its own components (§2). It offers:

- Drag-and-drop blocks: text, images, buttons, dividers, columns, and spacers.
- Full-width and contained sections.
- Control of background, spacing, alignment, and typography.
- Headers and footers the church designs itself.
- Reusable templates and sections.
- Drafts that save by themselves and can be recovered, duplication, and scheduled sending (§2.8).
- Desktop and mobile preview, and test emails.
- Output that email programs display correctly, always with a plain-text version.

Email and web pages are produced separately. The designer is built for email. An editing component is shared with the Website Builder (§17) once both really use it, not before: there is no general page-builder framework to build first.

## 18A.3 Branding in email

Email uses the church's central branding: its logo variants, colors, and identity (§3). A template or a single email can override a value, without a second branding system. No email has to carry the branding of Ekklesia or of a provider.

A church's freedom of design does not remove what an email has to have: the required sender details, a way to unsubscribe where it applies, and accessible content.

## 18A.4 Personal details and module content

Modules supply the details a message can use. There is no fixed list in the product. Examples:

| From | Details |
| --- | --- |
| People | First, preferred, and last name; household name |
| Calendar | Event name, dates, location, registration |
| Roster | Schedule month, upcoming assignments, service times, positions, schedule links |
| Media | Sermon title, speaker, livestream links |
| Platform | Current month, next month, current year |

- Modules offer them through approved, versioned public contracts. A module never gets open access to another module's data by offering or using one.
- A module can also offer a ready-made section, such as a volunteer's own upcoming assignments.
- A template can define variables of its own, each with a type.
- A variable is offered only where it has a meaning. Its value is validated and formatted, and the template says what happens when it is missing.
- Permissions are enforced for every value a message uses.
- Staff can preview a message as representative recipients would receive it.

## 18A.5 Sending and results

- The church chooses its providers. Account email, such as a password reset, and church email may use different ones (ROADMAP §3.3). No limit, pause, or opt-out that the church sets for church email stops account email. When both go through the same provider, that provider can still block both. The product says so where the provider is chosen, uses the church's own mail server instead where one is set up, and keeps a way to recover an account that needs no email.
- The product sets no email allowance. It respects the provider's limits and those an administrator sets for sending or spending, and it prevents abuse.
- **Undo works for a short time after Send, before the message leaves.** The product never suggests that it can take back a message that has gone out.
- **Results say what is known, and no more:** Waiting, Sent, Delivered, Not delivered, Not sent with the reason, or We can't tell. *Sent* means that the provider took the message. It is not called delivered.
- **Every message has a time after which it must not go out,** and staff see it when they approve: "Not after Sunday, 9:00". A message that was held for too long, by a limit or an outage, is shown as *Not sent: its time had passed*. It is never sent late, and never disappears without a word. Mail that has left can still arrive later, so a message that is only true for a day names the day.
- Before sending, staff see when a limit would hold messages back, how many, and until when.
- **Opens and clicks are not tracked,** by the product or by a provider for it. Church email goes out only through a service that was checked for this.
- **An email says how to answer, or says that nobody reads replies.** The church sets one contact for its email: a phone number, an email address, or both, confirmed before an email names it. The address an email was sent from never counts as one. An email that offers no way to answer warns staff before they send it.
- *We can't tell* stays until there is evidence. Ekklesia does not send such a message again by itself. A person can, after reading that some recipients may get it twice.

## 18A.6 Approval and scheduled messages

Approving a message means approving **what people will receive**. Nothing that changes afterwards may make it say something else without anyone noticing.

An approval keeps, and the message's history shows:

- the message itself, and the version of the template it came from;
- the record it is about, such as the April schedule, and the version of it;
- who it goes to (below);
- the finished message with everything in it: its images and attachments as they were, the church's branding as it was used, the sections modules supplied, the layout, and the sender;
- the details filled in when it was approved, and those left to be filled in when it is sent.

**Who it goes to is one of two things, and staff see which:**

- **These people:** "These 42 people". The list itself is approved. Someone can drop out of it. Nobody is added, and nobody takes another's place, without a new approval.
- **A rule:** "Everyone who serves in April, when it is sent". Staff approve the rule in words, see who it covers now, and choose how many **new** people it may add until it is sent.

**People are compared, never numbers.** Forty-two people can become forty-two others. Before sending, the rule is worked out again and compared with the people staff saw: who is new, and who is gone. A new approval is needed when more people are new than staff allowed, when the rule or the group behind it was changed, or when a new person lacks a detail that the message needs. Staff see the names, not only a count. Someone who is gone needs no new approval.

**Details have two moments,** shown apart in the editor and the preview:

- **Fixed at approval,** which is the normal case: the month, dates, places, assignments.
- **Filled in when it is sent,** only for what is meant to be current then, such as the recipient's preferred name, or for what nobody else may see before, such as a link that is only for them.

**People who share an address get one email,** with a part for each of them, each as it was approved. The preview shows one person's part at a time and says so. It never shows who shares an address, because that can tell who a young person's guardian is.

**What was approved is what goes out.** The finished message is kept as it was approved, so a later change of a picture, a file, the logo, a template, or a section can't slip into it. What happens with such a change depends on what it means:

- **The message would now be wrong.** The record it is about has changed, or a section's facts have. The approval ends, and the message is not sent.
- **The message is still right, only older,** such as after a new logo or a replaced picture. It goes out as approved. Staff are told before, and can take over the new version, which needs a new approval.
- **A part can no longer be sent as approved,** such as a deleted attachment or a sender that was taken away. The approval ends.
- **Staff edited it.** Any edit ends the approval, also of only an image, a color, or the layout.

Staff see what changed, and approve it again with one action. Only the details marked as filled in when it is sent may differ from what was approved.

**Just before sending** the product checks two things again: that the approval still holds, so that nothing it is about has changed in the meantime, and who may receive the message: consent, preferences, permissions, safeguarding, and opt-outs. When the first can't be established, the message is not sent. That check only takes someone out or stops the message. It never adds anyone, and never changes the text.

**Sending without a person** happens only where the church switched it on, for that one kind of message, such as "Send the schedule when it is published". It is off at first, and the product never switches it on or suggests that it did. Switching it on is the deliberate act that §2.8 asks for. The switch shows who turned it on, and the message still gets the checks above.

## 18A.7 Preferences, consent, and contact details

- Each person's preferences and consent are respected on every channel (§18.6), by every module, whether it sends through Communications or by itself.
- A message about signing in, such as a password reset, is the only one that preferences do not stop, and only the platform can send one.
- **Texts need the person's agreement.** Ekklesia records what they agreed to, when, and how: on a web form, on paper, in conversation, or by text. Having a number is not agreement.
- **Texting comes with a way to agree to it.** Its first release has at least one practical way to collect consent that can be shown to others, such as a public form to sign up for texts (ROADMAP §17A).
- STOP and HELP are answered, and an opt-out stays when the church changes its provider.
- Someone who unsubscribes from a newsletter still gets what they take part in, such as their schedule, and unsubscribing never stops a password reset.
- **Private content does not follow a changed address by itself.** When someone's address or number changes after a message was approved, and they have not confirmed the new one, a message with personal details is not sent there. Staff see it, and decide.
- **Checking that a number belongs to someone** is about contact details, nothing else. It does not turn on signing in by phone, a code by text at sign-in, or another way to recover an account, and it is not agreement to be texted.
- Staff can see before sending how many people will not get a message and why, within what they are allowed to know. A safeguarding reason is only ever shown as "may not be contacted".

## 18A.8 One update, several channels

Email is one channel beside texts, push notifications, the website, the calendar, and displays. Staff should be able to say something once and use it in all of them.

Example: a weekly ministry is closed because of the weather. Staff change the event's status, notify the people it concerns by email, text, and push, and update the website, the calendar, and the screens, without entering the same information again.

- Each module keeps its own data, permissions, and publication rules. No single module takes over the others' work.
- Safeguarding rules apply to every channel (§18.4).
- Chat stays private. Email and texts are never a silent fallback for an encrypted conversation.

## 18A.9 Acceptance scenario: the monthly schedule

This is the first workflow to be complete. It solves a real problem of the pilot church.

1. Staff prepare a month's schedule in Roster and publish it.
2. A draft of its email is ready.
3. Its subject and text take the month from the schedule itself, not from the date it is sent.
4. Each recipient gets their own assignments. The message can also include the complete schedule and calendar links.
5. Staff preview, edit, schedule, or approve it, as the church has set up.
6. Ekklesia shows the results.

Nobody copies and pastes the same information each month. Publishing a schedule sends nothing, unless the church switched that on (§18A.6).

It does not need the complete email designer. Roster can be finished, released, and used without Communications.

## 18A.10 Not decided yet

- ADRs 0148 to 0151 are proposals: delivery through the platform, a provider's key, what a message is for and what is recorded, and checking a contact number. Each lists what the maintainer approved and what is still open. Two more are to come: the blocks and the look of an email, and links that work without an Account.
- How the designer produces email. MJML is a candidate to be evaluated, not a choice.
- The contracts between modules for personal details and ready-made sections, and pictures in email.
- The scope and the date of the first version of Communications.
- Two-way texting with a shared staff inbox, RCS, and WhatsApp. The contracts leave room for them. Nothing is built without a church that needs it.

---

# 19. Mobile app

## 19.1 Audience

The app serves both members and leadership/staff.

It is not simply the entire desktop Dashboard squeezed into a phone.

## 19.2 Member home

The home screen prioritizes contextually useful content such as:

- Announcements.
- Quick links.
- Active livestream card when live.
- Serving assignment card when the user is scheduled.
- Other church-configured content.

Livestream cards do **not** autoplay video.

## 19.3 Church-configurable navigation

Churches can configure which modules/features appear in the app and how member-facing navigation is organized.

A future app canvas/builder is desirable but is not yet a locked 1.0 requirement.

## 19.4 Staff/admin actions

Only administrative actions that make sense on a phone should be surfaced natively.

Examples:

- Add/edit an event.
- Handle common scheduling changes.
- Perform appropriate lightweight ministry actions.

Contextual controls should appear naturally. Example: an authorized admin looking at Calendar in the app may get a floating `+` action to create an event rather than navigating to a separate “admin section.”

The responsive web Dashboard may also be embedded/linked as an admin surface later if that creates a coherent experience, but it should not become a lazy substitute for native mobile workflows.

*Updated 2026-12-20 by the maintainer's decision on staff actions in the app (#317).*

**The first staff actions** in the app are:

- Create or edit a calendar event.
- Write and publish an announcement.
- Replace a volunteer in a schedule.

More follow one at a time, when a module proposes one and it passes design review.

**What stays in the Dashboard:** Settings (accounts, roles, branding, email, devices, modules, backups); the large editors and bulk work, such as building schedules, the website builder, Signage timelines, imports and reports; and deleting anything other than the person's own draft. The app links to the responsive Dashboard for these, with the same sign-in.

**Who sees them.** The app has no permissions of its own:

- Members and staff use one account and one sign-in. A staff action appears only when the person's roles grant the permission the action declares (normally its module's Write, §10.1), within that permission's scope. The server checks the permission again on every request.
- Staff actions need the same two-step sign-in as the Dashboard (#309).
- A person without the permission sees no staff action and no sign that one exists.

**Saving** follows §2.8. Whatever a person starts in the app is a draft saved with the church's data, so they can finish it on a computer. Publishing and sending are always a deliberate tap.

**How modules offer them.** A module declares its app actions in its manifest: the label, the permission it needs, and its fields, from a fixed set of kinds the app can draw. The app draws them with its own native screens. A module never ships code into the app, because app stores do not let an app download code that changes it, and declared actions look and behave the same in every module. This contract needs an accepted ADR before Stage 10 builds it.

---

# 20. Check-In and Parent Call

## 20.1 Check-In surfaces

Check-In uses multiple surfaces over the same shared system:

- iPad kiosk mode.
- Parent's own phone/app.
- Teacher/staff phone/app.

A normal mobile app may be placed into check-in kiosk mode on an iPad.

## 20.2 Kiosk

Kiosk mode is intentionally minimal and touch-first.

It hides normal application chrome and focuses only on check-in.

## 20.3 Staff/teacher view

Teachers/staff can see on their phones who is checked in/out for their room/group.

## 20.4 Parent phone check-in

Parents may check children in from their own phone while still triggering label printing through the check-in station/system.

Guardianship, pickup restrictions, custody questions, and check-out follow §20A.4 and §20A.9.

## 20.5 Parent Call escalation

Parent Call should escalate through progressively broader channels rather than immediately taking over a large display.

Preferred conceptual sequence:

1. Message parent/guardian through chat/push.
2. Notify appropriate serving staff such as an usher when useful.
3. Use an in-house display/projector only as a final fallback.

Example display message:

> The parent/guardian of Sam T. please go to the nursery.

Do not show Parent Call messages on livestream outputs.

Automatic disappearance/acknowledgment behavior requires dedicated workflow design later.

---

# 20A. Safeguarding, children, and privacy

*Added 2026-12-11 from the maintainer's safeguarding and privacy planning. This is the dedicated safety and privacy design that §18.4 and PRINCIPLES §17 called for. Nothing in it is implemented, and it schedules nothing: §20A.12 says where each part belongs.*

Safeguarding in Ekklesia is safety by design. The product makes unsafe interactions structurally difficult or impossible through its own workflows, rather than relying on policy documents, warning messages, or trust that every administrator and volunteer behaves well. It does this without taking away a child's ability to ask for help, or their legitimate privacy.

The church decides how its safeguarding works. Ekklesia ships safe defaults, and a church that wants something different can have it, through a change that is deliberate, shared, and on the record.

## 20A.1 Safe by default, configurable by the church, never silently

Every safeguarding rule in this section is a setting that starts at its protective value. A church may change any of them, apart from the things below that are not settings at all.

One setting is the church's ordinary choice rather than a protection: whether minors may message each other (§20A.6). It starts on, and one person with authority over safeguarding settings can change it either way.

A change is judged by its direction:

- **Raising a protection** takes one person with authority over the church's safeguarding settings (§20A.10). It takes effect at once and is recorded.
- **Lowering a protection** takes two people. Who the second person may be is still open (§27), and until that is decided and built, no protection can be lowered. One person requests the change and a second, different person approves it before it takes effect. The approver is never the requester's spouse or a member of the requester's household, so that one household cannot act as both people. The approval is bound to that exact change, fresh, and time-limited.
- **Every lowering is announced** when it is requested and again when it takes effect, to everyone on the safeguarding team and to the church's governance keyholders.
- **Settings → Safeguarding keeps a visible timeline** of every change: what changed, who requested it, who approved it, and when it took effect. Turning a protection back on does not remove the record that it was off. A lowering may be given an end date, after which the protection returns by itself; no failure, including the security record being unavailable, extends it (ADR 0119 §2). Restoring it sooner is a raise, and takes one person.

This exists for the case nobody wants to imagine: a trusted person, even the lead of the safeguarding team, who quietly turns a rule off to be alone with a child and turns it back on afterwards. With two people and a visible timeline, that cannot happen quietly.

Whatever a church chooses, the product enforces it. A setting changes what is enforced; it never turns enforcement into a warning someone can click past. Modules still enforce these rules themselves, as ADR 0078 §6 requires; ADR 0119 amends §6 so that the rules they enforce are the church's settings, starting at these defaults. The church's privacy policy describes its actual settings (§20A.11).

**Not settings.** These are architecture rather than policy, and nobody can change them:

1. **Chat is end-to-end encrypted, with no hidden readers.** No administrator, safeguarding lead, emergency procedure, or setting can read a conversation they are not visibly part of. Everyone in a conversation can see who else is in it. Reporting is done by a participant, from their own device (§20A.6).
2. **Safeguarding records are always encrypted.** ADR 0081 allows no exception for safeguarding information, for a module or for Core.
3. **Accounts belong to the real people they claim to be.** Safeguarding counts people, not Accounts (§20A.3). A church chooses how it verifies people, but no setting makes an unverified Account verified, counts one person twice, starts a minor's messaging without the minor activating it, or gives a guardian a product feature that lets them act as the child.
4. **A recorded contact restriction is always enforced** (§20A.4). No setting, role, membership, or guardian authority overrides one while it is active.

The church's settings also do not reach decisions made elsewhere: ADR 0078's rules for reaching safeguarding information (no emergency access, a recorded purpose, and requested access lasting 24 hours by default and seven days at most), the security audit (ADR 0080), and Parent Call never appearing on a livestream output (§20.5). Changing any of those needs its own explicit decision.

Ekklesia makes no legal determinations. The church is responsible for the law where it is, including any duty to report abuse. The product shows the church's own procedures at the moments they matter. Before a church uses a module for safeguarding information or for children, somebody who knows the law of its place looks first, and the church confirms it (ADR 0166 §3).

## 20A.2 Children and minor accounts

A Person without an Account remains normal for children (ROADMAP Stage 4). Most children never need to sign in.

Some minors do: teenagers in youth ministry, and young people who serve, such as a preteen on the tech booth team, who need their schedule and their team's conversations. Ekklesia supports accounts for them, with these defaults:

| Band | Age | Account |
| --- | --- | --- |
| Child | Under 13 | Created or approved by a guardian. |
| Teen | 13 to 17 | The teen may ask for one; a guardian approves it. |
| Adult | 18 and over | An ordinary Account. |

- **Age comes from the date of birth** on the Person record, as verified (§20A.3). A minor's account without a date of birth is treated as a child's. An unknown or unverified age never makes an Account eligible to message minors.
- **Every minor account needs recorded guardian consent**: which guardian consented, when, and to what. Consent lets the account exist. It does not start the minor's messaging, which the minor activates in person (§20A.3).
- **A guardian can end the account's ordinary use, never its way to ask for help.** Withdrawing consent ends the schedule, teams, groups, and everyday conversations. The minor can still sign in to continue a conversation asking for help (§20A.6), or to start one with the safeguarding team, and nothing reveals those conversations to anyone outside them. The consent screen tells the guardian this before they consent, so nothing is hidden from them. If consent is withdrawn while such a conversation is open, the adults in it are told, so they can follow the church's procedures.
- **Minor accounts are not released until that way to ask for help is in place.**
- **A minor's account is limited to what they take part in**: their own schedule, the rosters and conversations of the teams they serve on, and the groups they belong to. They reach people only through those teams and groups, their recorded relationships, and connections the church has approved. Minors cannot browse or search the church's directory.
- **A young person who serves needs no Account to be on a roster by name.** Once a guardian has agreed, ADR 0169 allows that before this section is built, and nothing else about children.
- **At 18 the account becomes an adult's automatically**, and the person is told. Guardian links stay as relationships but stop carrying authority: a parent can no longer see or manage the account, and consent is no longer needed. The adult messaging rules apply from then on.
- **The age thresholds are settings**, because the age at which a young person may agree to an online service differs between countries. Lowering a threshold lowers a protection (§20A.1).

## 20A.3 Identity and account control

The rules in this section count people: two adults in a conversation with a minor, two people to lower a protection, and only minors in a minors-only conversation. A count means something only if each Account belongs to the person it claims to be, and one person cannot appear as two. Guardian consent does not establish that. A stranger can claim to be a child, a family can be registered falsely, and a real parent can ask for an Account for their real child and then use it themselves.

So Ekklesia keeps apart who the Person is, which Account is theirs, and what that Account may do:

- **A new Account starts unverified.** It can use public features and whatever the church opens to everyone, but it cannot find minors, appear to them, or take part in ordinary conversations with them. Unknown age is a restricted state: it never makes an Account eligible for a minors-only conversation, and never counts as an adult for the two-adult rule.
- **A person verifies, in the church's own way.** An authorized church representative confirms that the Account belongs to the Person, and the Person's age band, for example in person at the church. The verifier is independent: never the person being verified, the guardian who asked for the Account, or anyone in their household. Ekklesia records who verified, when, how, and the age band, and records an activation the same way. It keeps no copies of identity documents.
- **A minor activates their own messaging.** Guardian consent (§20A.2) and verification come first, but neither turns messaging on. The minor activates it with a church representative and sets up their own way of signing in. A guardian can ask for the Account and consent to it, but cannot activate the minor's messaging, hold the minor's sign-in, or sign in as the minor through any product feature.
- **Adults are checked separately.** A verified adult may message minors only where a ministry role allows it, with a current clearance where the role requires one (§20A.7). Verification alone grants neither.
- **Self-service never changes these facts.** The link between an Account and a Person, the verified age band, the verification state, and messaging eligibility are security facts. Editing a date of birth or a profile, by the person or by a guardian, does not change them. Only an authorized, independent representative can, and every change is recorded.
- **One person counts once.** An unverified Account, or a second Account of the same Person, never counts as another person: not for the two-adult rule, and not for the two-person approval that lowers a protection (§20A.1). Other governance approvals apply the same check.
- **Recovery never hands a guardian the child's identity.** Recovering a minor's Account, or adding a sign-in method or a device to it, goes through the church's in-person procedure, never through a guardian's email address or device.
- **A disputed Account is paused, not handed over.** When there is a reasonable concern that someone other than its owner is using an Account, its ordinary messaging is suspended until it is verified again, independently. It receives no new messages in its conversations; what was already delivered to a device cannot be recalled. Whoever holds it cannot open the minor's existing help conversations. The church keeps a confidential way for the minor to reach its safeguarding team that does not depend on that Account, such as in person or through an adult the minor trusts (§20A.6).
- **Kept proportional.** A staff-assisted activation in person, a few clear states, recorded changes, Core's existing sign-in methods, and the one shared authorization decision (ADR 0076) are enough. Ekklesia adds no automated identity checks, outside identity providers, risk scoring, or scheduled re-verification unless churches' real needs call for them, and never biometrics, behaviour monitoring, hidden readers, or weaker end-to-end encryption.

No software can prove who is holding a signed-in device. Shared devices, coercion, and stolen credentials remain risks. Confidential reporting, secure recovery, ending other sessions, and the church's own safeguarding procedures are how they are met.

## 20A.4 Guardianship, custody, and contact restrictions

Household membership never implies guardianship (§13.2, §13.3). A grandparent, an older sibling, or another adult in the same home has no authority over a child unless the church records it.

A recorded relationship, such as parent or grandparent, says who someone is to the child and grants nothing by itself. Each authority is recorded separately: consenting to the child's Account, picking the child up, receiving Parent Call, seeing the child's information, managing the child's Account, and contacting the child. A parent may hold some of these and not others.

- **Guardianship is recorded explicitly, and only by office staff** who hold People's guardianship permission. A guardian normally holds the authorities above; staff record any that a particular guardian does not hold.
- **A guardian can never change another guardian's authority, or extend their own.** A guardian may ask for a change; staff check it under the church's own process and make it. A parent who has lost custody therefore cannot tell the system they have full custody and then collect the child.
- **Staff record pickup restrictions**, such as a person who may not collect a child.
- **A custody question stops self-service check-out.** When anyone raises a custody question about a child, whether a guardian, a teacher, or staff, checking that child out needs a staff member in person, who verifies it as §20A.9 describes, until staff resolve the question. Kiosk and phone check-out are unavailable for that child until then. Check-in staff see that staff check-out is required, not why.
- **Every change is on the child's record**: guardianship, authorities, restrictions, and custody questions, with who made each change and when, visible to the staff who manage them.

**Contact restrictions.** A pickup restriction is not the only kind. A parent with a legitimate recorded relationship may be barred from contacting a child while keeping some other authority, and someone who is not family may be barred too.

- **Staff record a contact restriction** between a person and a child, under the church's own authorized process. They record what they have been told to enforce, such as a court order, and make no legal determination.
- **Its scope fits the case**: direct conversations, group conversations, and, where appropriate, the child's whereabouts, such as check-in status and room, schedules, rosters, notifications, and the child's information.
- **A restriction overrides everything ordinary**: permissions, team and group membership, a guardian's authority, and a guardian's usual place in the product, such as being offered as the second adult or added with one tap. No setting lowers it (§20A.1).
- **It applies to what already exists**, not only to what comes next. Recording one promptly ends the access it covers. The restricted person is removed from conversations they share with the child, through the same visible membership change as anyone who leaves (§20A.6). That moves the conversation to new keys, so they cannot read what follows (ADR 0081 §11). They also lose access to the information the restriction covers. What was already delivered cannot be recalled.
- **Its details stay protected**, as sensitive or safeguarding information (§20A.5). The restricted person sees an ordinary "not available"; other people see at most that a membership changed, never why.
- **Its limits are stated plainly.** Ekklesia cannot stop contact outside Ekklesia, or every indirect way information travels.

## 20A.5 Children's information

Children's information is held in tiers, which map to ADR 0078's protection levels and are encrypted under ADR 0081:

| Tier | Examples | Who sees it |
| --- | --- | --- |
| Basic | Name, age or grade, household, guardians, classroom | The staff and volunteers who work with that child's group |
| Sensitive | Medical notes, allergies, additional needs, custody details | People given access for a purpose; every view is recorded |
| Photos | A photo of the child | Kept only if a guardian opts in for that child; then seen as Basic |

- **Safety information is never hidden from the people caring for the child.** Allergies, medical alerts, pickup restrictions, and "staff check-out required" are shown to the check-in staff for the child's room while the child is checked in, even though the full record stays restricted. They see what keeps the child safe, not the whole file.
- **Guardians can see, correct, and ask to delete** their child's information, as far as their recorded authority goes (§20A.4), through the one request every module answers (ADR 0157). Deletion follows ADR 0081 and ADR 0157, so a record the church must keep, such as an incident, is kept under its own retention.
- **Children's information expires.** The church sets how long it is kept after a child stops attending. After that it is deleted, unless something requires it to be kept (ADR 0081's retention and legal hold).
- **A module that stores children's information says so** in its data declaration (§20A.11), and the installer shows that prominently when an administrator approves the module (§12.4).

## 20A.6 Messaging with minors

This extends §18.4. *Adult* and *minor* follow §20A.2.

| Conversation | Default rule |
| --- | --- |
| Adults only | An ordinary conversation. |
| Minors only | The church decides. On unless the church turns it off, and one person can change it either way (§20A.1). When it is on, no adult is added, and any participant can report the conversation. Only verified minors whose messaging is active take part (§20A.3). |
| A minor and an adult, for everyday ministry | Always at least two adults. A minor adds one or both guardians with one tap, unless a contact restriction covers that guardian (§20A.4). An adult starting the conversation includes a guardian or another authorized ministry adult. |
| A minor asking for help | Always at least two adults, chosen with the minor, and never necessarily a guardian. |

The default rule underneath: **a conversation that includes a minor and an adult always includes at least two adults.** It holds for group and team conversations as well as direct ones. Only verified adults who are different people count (§20A.3). Lowering it is a two-person change (§20A.1, ADR 0119).

**Everyday ministry.** A teen who serves needs to tell their team leader they can't make Sunday. Starting that conversation offers their guardians as the second adult; one tap adds one or both, and the message goes. Nothing more is asked of anyone.

**Asking for help.** A minor who needs help may need it because of a guardian. The flow:

1. **The minor chooses who to talk to.** Ekklesia offers trusted adults based on where the minor serves and attends, such as their youth leader. The minor may also choose another adult they know through their teams and groups.
2. **Before the first message is sent, the minor chooses a second adult.** Ekklesia suggests some. The minor may pick one, choose someone else, or tap **Choose for me, not my parents**, which adds a member of the church's safeguarding team in one tap.
3. **The second adult is never the first adult's spouse, or anyone in the first adult's household.** **Choose for me, not my parents** never picks the minor's guardians or anyone in the minor's household. Nobody a contact restriction covers is ever offered (§20A.4).
4. **Nothing a guardian sees reveals the conversation**: no notification, unread count, activity, or listing.
5. **The adults see the church's own reporting steps and contacts**, and either of them can open an incident from the conversation (§20A.8).

**The rule holds after a conversation starts.** If an adult leaves, so that only one adult remains with a minor, the conversation pauses until another adult joins. The same check runs on existing conversations when someone loses verification or eligibility, or a contact restriction is recorded, not only when a conversation starts. Adding or removing someone is always a change every participant sees, as Chat's encryption requires.

**Reporting.** Any participant can report a conversation. The report sends the most recent messages, up to a number the church sets, from the reporter's own device to a reporting team the church chooses (§20A.10). End-to-end encryption holds, because only someone who could already read the messages sends them. The person reported is not told who reported them.

## 20A.7 Background checks

Background checks are done by a provider the church chooses, and most churches already have one. Ekklesia does not run them.

- **Ekklesia records only the outcome**: clear, pending, or not clear, the expiry date, and the provider's name, as sensitive information. It never stores the report.
- **A role can require a current clearance.** A person without one cannot be given that role. When a clearance expires, the role's work with minors pauses until it is renewed: the person is not offered as a trusted adult and cannot be scheduled into children's ministry. Reminders go out before it expires.
- **Connections to particular providers** may come later as modules.

## 20A.8 Incidents

Safeguarding incidents are part of the People module.

- **An incident is safeguarding information** (ADR 0078): only the church's safeguarding team can see it, and every view is recorded.
- **Anyone the church allows can file one.** Filing an incident does not let someone read other incidents.
- **An incident links to the people involved** and may hold notes, documents, and photos under the same protection. It is kept for the period in days that its record class states. At the end of it, the people who oversee safeguarding records decide whether to delete it or keep it to a later date, with the reason. It is never deleted automatically, and never kept "for ever" (ADR 0157). The period is open (§27).
- **An adult in a conversation can open an incident from it.** What goes into the incident is what that adult chooses to include from their own device. The conversation is never copied in automatically.
- **Camera footage (optional).** An integration module for the church's video security system, such as UniFi Protect, could attach footage from an incident's time and place to the incident. Footage receives the incident's protection and retention. Whether a particular system's interface allows this is checked when the module is designed.

**Reporting to the authorities.** Ekklesia never sends a report to the police or a child protection agency itself. There is no common electronic channel to them, a report sent automatically cannot be taken back, and in many places the duty to report belongs to the person who learned of the abuse, not to the church. Ekklesia helps that person report quickly, and keeps a careful record:

- **The right contacts at the right moment.** The church enters its reporting contacts once, such as the emergency number for immediate danger, its child abuse hotline, and local police. They appear in a conversation asking for help (§20A.6), when someone files an incident, and on the incident itself. For immediate danger, calling the emergency number comes first.
- **The report is recorded on the incident**: who reported, to which agency, when, how, and any case number the agency gave. If an incident has no report recorded within a time the church sets, the safeguarding team is reminded. The reminder never decides whether a report is required.
- **Nothing is deleted while the matter is open.** Recording a report places the incident, and the records linked to it, under a legal hold (ADR 0081 §8). Releasing the hold needs ADR 0081's documented basis, such as the agency's confirmation that its case is closed.
- **Investigators get what they need, deliberately.** A member of the safeguarding team can export an incident, with its notes, timeline, the people involved, linked check-in records, and attachments such as footage, only through Core's protected export (ADR 0081 §10). That is the only path that produces a file of protected information. Core checks the exporter's own current permission, and recorded purpose, to read each field, linked record, and attachment, and includes only what they may read. Being on the team, or a second approval, never replaces that check. The file is encrypted with a passphrase the exporter chooses, which is never stored, and can be downloaded once, by the exporter's own signed-in session, within 24 hours. Every export is recorded and announced to the safeguarding team, and a church can require a second team member to approve each one. The record and the announcement name the incident and who exported it, never its contents.
- **Chat stays end-to-end encrypted.** The church cannot hand over messages it cannot read. A participant can share messages from their own device, as reporting does (§20A.6).

## 20A.9 Check-In and check-out

This adds to §20.

- **A child is checked out only to someone with pickup authority**, a guardian who holds it or an authorized pickup person (§20A.4). How that person is recognised, such as with a code issued at check-in, is the church's choice. Check-In's own design sets out the ways a church can choose from (§20).
- **Pickup restrictions and custody questions are enforced everywhere a child can be checked out**: kiosk, phone, and staff.
- **Losing the internet never weakens these rules.** Check-In keeps on site what it needs to enforce them.
- **Staff verify; they never override.** When Check-In cannot confirm a check-out itself, because it is offline, a custody question is open, or its on-site copy is missing or out of date, a staff member confirms both that the person collecting the child is authorized and what the child's current restrictions are. They use Check-In's on-site copy or the church's own authorized fallback, such as a printed list that is still valid (ADR 0177 §7). If either is still uncertain, the child is not checked out: they stay in the church's care while staff follow the church's procedure, such as reaching a guardian on record. No one can release a child past a restriction.
- **After any restore, no list or station copy from before lets anyone collect a child.** Every one has ended, and new ones are made from what counts then (ADR 0177 §7). What counts depends on how much the restore brought back, which Core works out and nobody chooses (ADR 0177 §5). When everything that was confirmed is back, guardians and pickup authority count as they were last confirmed. When the restore is partial or uncertain, a guardian's authority and every pickup authority count for nothing until both the guardian's own answer and the office's confirmation are in. Neither alone is enough, and a staff member's ordinary fallback never stands in for them. Who hands a child over while no list counts is the church's own safeguarding rule, which Check-In's design asks for before the first service.
- **Every check-in and check-out is recorded**, including who verified it and how.

## 20A.10 The safeguarding team

The church decides who is on its safeguarding team, by giving people its safeguarding role. Under ADR 0078 they hold the safeguarding permissions with a recorded purpose. The team receives safeguarding announcements (§20A.1), sees incidents (§20A.8), and is who **Choose for me, not my parents** picks from (§20A.6). The reporting team for conversations may be the same people or others the church chooses.

Being an administrator does not put someone on either team.

## 20A.11 Privacy policy and terms of service

Ekklesia gives each church plain-language templates for a privacy policy and terms of service. They belong to the church, and the church is responsible for them. They are a starting point, not legal advice, and a church may want its own adviser to review them.

**The privacy policy is assembled from what is actually installed.**

- **Core and every module declare their use of personal information** in their manifests: what they hold, why, how long it is kept, which third parties receive it (their **Direct external connections**, §12.4), and whether it includes children's information. The declarations build on ADR 0081's data classes, and their contract is ADR 0156.
- **The policy combines those declarations** with the church's details (its name and contact information, from Settings) and its actual safeguarding settings, such as whether minors may message each other.
- **The same declarations appear on the installer's approval screen**, so an administrator sees how a module will use personal information before approving it (§12.4).
- **A change prepares a draft, never a publication.** When installing, updating, or removing a module, or changing a setting, alters how personal information is used, Ekklesia prepares a draft of the updated policy for an administrator to review and publish. It is never published automatically (§2.8). The published policy shows when it was last updated, and earlier versions are kept.
- **Members can read the published policy** on the church's website and in the app.

**The terms of service are a template** the church edits and publishes like other content. Modules do not change them.

## 20A.12 Where each part belongs

This section schedules nothing. No part of it starts before Stage 2.5a is complete and released. Each part belongs with the work that owns it:

| Part | Belongs with |
| --- | --- |
| Data declarations, the approval screen, and the privacy policy draft | The Dashboard module installer (ROADMAP §5, the Stage 1 completion milestone). Adding them to that milestone is a roadmap decision. |
| The link between an Account and a Person, identity verification, the verified age band, guardian authorities, and contact restrictions | People (Stage 4), which owns the link and Person data under ADR 0074 |
| Sign-in methods, recovery, sessions, and the one shared authorization decision | Core (ADR 0074, ADR 0076, ADR 0088) |
| Two-person lowering of a protection | Governance (ADR 0162) or authorization, as §27 decides, under ADR 0119 |
| Minor accounts, guardianship, children's information, background-check status, and incidents | People (Stage 4) |
| Messaging rules and reporting | Chat and Groups (Stage 8) |
| Check-out rules | Check-In and Parent Call (Stage 10A) |
| Camera footage | An optional integration module, once incidents exist |

A part that needs a platform contract gets its ADR before it is implemented. An example is how Core and modules learn an Account's verification, age band, messaging eligibility, and contact restrictions from People without Core storing Person data (ADR 0074). Every module enforces those decisions on the server, at the operation itself: membership changes, sends, reads, recovery, and anything that shows a child's whereabouts or information indirectly. The design reuses ADRs 0074 to 0081, the privacy decisions from ADR 0154 on, and governance (ADR 0162) rather than adding new mechanisms.

When identity checks and contact restrictions are built, they are done only when: guardian consent alone cannot give an unverified or impersonated minor's Account messaging with other minors; a verified guardian cannot activate or recover a minor's messaging identity; an unknown or self-edited age cannot make an Account eligible as a minor; an active contact restriction overrides an otherwise allowed shared conversation or access to information; existing conversations are checked again when someone loses eligibility; a second Account of the same person never counts as another person; and a child can still reach confidential help without gaining access to other minors or exposing their existing help conversations to a guardian or a suspected impersonator.

When check-out is built, it is done only when: after a partial or uncertain restore, a guardian or pickup person confirmed only by the guardian's answer, only by the office, or only by a staff member's fallback is refused on every route; after a restore that brought back everything confirmed, check-out follows the last confirmed authority, from lists made anew; a list or on-station copy from before any restore lets nobody collect a child; a printed list past its event, or twelve hours after it was printed, lets nobody collect a child; and the way a church recognises the person collecting never stands in for their pickup authority.

---

# 21. Classroom

Classroom remains a first-party module.

The current Classroom UX is considered a good baseline and should not be unnecessarily redesigned.

## 21.1 Classroom computer experience

The classroom system may run on Debian KDE and does not need to pretend the underlying OS does not exist, but the normal classroom app should remain appliance-like and simple.

Current integrated media/DVD behavior should be preserved unless testing proves it inadequate.

## 21.2 Administration

Classroom computers/devices are centrally managed and named through platform device management.

Administrators should be able to see:

- Online/offline state.
- Software/module version.
- Relevant health/state.

Remote restart of the Classroom app/computer is a desired future administrative capability.

## 21.3 Media

Teachers primarily browse a curated church media library.

USB/local files remain possible as an advanced option.

DVD playback remains integrated into the Classroom experience rather than exposing normal VLC chrome.

## 21.4 User-facing errors

Normal classroom users should receive simple recovery actions such as **Retry**.

Technical detail remains available to administrators/maintenance views.

## 21.5 Existing maintenance escape route

The current maintenance/admin escape route is considered established and does not need to be reinvented merely for visual consistency.

---

# Part 5. Decisions and review

What is settled, what is not, and how a finished screen is checked.

# 26. Locked decisions

The following are considered locked unless intentionally revisited:

1. Normal user-facing UI does not hard-code Ekklesia branding.
2. The design language is simple, minimal, modern, and calm.
3. Dashboard administration is responsive.
4. Desktop navigation is a collapsible sidebar, on the left unless the person chooses the right (decision 110).
5. Collapsed navigation uses icons; expanded navigation uses icons + labels.
6. Church branding in the sidebar is configurable and may be hidden.
7. Ordinary navigation does not require a persistent top bar.
8. Mobile uses a floating bar at the bottom and a sheet with everything, with the same conceptual navigation hierarchy (decision 110; it was a hamburger/drawer until 2026-12-27).
9. Navigation groups/folders are globally church-configured.
10. Navigation groups have administrator-selected icons from a free/licensed icon set.
11. Modules with multiple primary pages contribute their sub-navigation to the global sidebar.
12. Meaningful module pages use real routes so refresh/deep links work.
13. Back/deep-link behavior should return users to the workflow they came from.
14. Dashboard home is a configurable global widget/card overview.
15. Modules may contribute optional dashboard widgets.
16. Modules own domain UI/workflows; the platform owns shared administration/resources.
17. Settings is centralized; module Settings links deep-link into it.
18. Personal settings live under the user/profile area.
19. Shared rooms/locations are a platform concept.
20. Displays are platform-owned shared devices with globally unique names.
21. Newly paired displays appear without manual page refresh.
22. Displays may support configurable lifetime/pairing policy.
23. Multi-module display use requires explicit priority/ownership rules.
24. Normal UI colors use shared semantic design tokens.
25. Light/dark/system are required; user preference syncs across devices.
26. System is the default appearance preference.
27. Reduced motion follows system by default and may be overridden.
28. SVG is the preferred platform logo format.
29. Core typography is fixed by the design system.
30. Theme editor uses friendly names, live preview, and reset-to-defaults.
31. Browser-native alert/confirm/prompt dialogs are prohibited.
32. Meaningful deletions use product-owned dialogs and deliberate typed confirmation.
33. Recoverable deletion/Undo should be used where practical.
34. Draft autosave does not equal publish.
35. Permissions are human-readable and grouped by domain/capability.
36. Roles are the baseline and direct additional grants are supported.
37. Starter roles/templates may be edited/removed by churches.
38. Temporary access is supported but optional.
39. The first module installer lists our own modules; installing from a repository link comes later (ADR 0143).
40. Installation inspects/stages before activation.
41. New access requested by an update always requires approval.
42. Automatic module updates may be enabled by the church.
43. Disabled modules disappear from normal navigation; uninstalled modules are removed from active use.
44. Normal module install/update never needs anyone to shut the API down; a short automatic restart is fine for now (ADR 0143).
45. People and households are separate first-class concepts.
46. Household membership does not imply dependency/guardianship.
47. Relationship links are modeled explicitly.
48. Church-wide custom person fields are supported.
49. Duplicate detection does not rely on name alone.
50. Person merges should be reversible where feasible.
51. Scheduling's primary admin view is a people/positions matrix.
52. Scheduling supports drag-and-drop plus accessible alternatives.
53. Volunteers may see the broader published schedule, not only their own assignments.
54. Schedule acceptance is configurable per church.
55. Scheduling conflicts are contextual by ministry/position/time.
56. Calendar defaults to Month and remembers the user's chosen view.
57. Registration and recurrence are features of the same event model.
58. Recurring editing supports this event / this and following / whole series.
59. Guest event registration does not require an account or permanent People record.
60. Media emphasizes recent content.
61. Sermon series are first-class.
62. Speakers link to People records where possible.
63. Media creation supports drag/drop, manual record creation, and API automation.
64. Media processing has a simple surface state with expandable technical stages.
65. Uploaded artwork overrides generated artwork.
66. Livestreaming integrates with scheduling and supports spontaneous streams.
67. Website Builder is a visual drag-and-drop canvas.
68. Website themes govern module-contributed blocks.
69. Expert website customization may exist behind warnings/advanced mode.
70. Website supports drafts, approval, revisions, and scheduled publishing.
71. One instance may manage multiple websites.
72. Chat is the primary communication concept; groups are primarily chat groups.
73. Chat should use familiar replies/reactions/attachments/mentions without forcing awkward detached threads.
74. Messaging involving minors requires structural safeguards.
75. Notifications support push/email/in-app preferences per user/module.
76. Repetitive notifications should aggregate where appropriate.
77. Mobile app serves members and selected staff workflows.
78. Mobile home prioritizes announcements, relevant serving info, quick links, and livestream status.
79. Livestream does not autoplay in the app.
80. App navigation/features are church-configurable.
81. Check-In supports iPad kiosk, parent phone, and staff/teacher phone surfaces.
82. Parent Call escalates from direct parent communication to broader in-house notification as needed.
83. Parent Call is never shown on livestream output.
84. Classroom remains a first-party module and its current appliance-style implementation is the baseline.
85. Classroom devices are centrally managed and report state/version.
86. Classroom favors curated media, with local/USB files as an advanced option.
87. Initial setup is guided, starts with domain/deployment, then owner, then web configuration.
88. Setup supports guided infrastructure but also skip/use-my-own paths.
89. Setup checklist is dismissible.
90. Diagnostics provides both simple and detailed views.
91. Help language targets ordinary church users first.
92. Accessibility targets WCAG AA.
93. Color is never the only state indicator.
94. Lucide is the icon library for first-party UI; icons are decorative and never carry meaning alone (ADR 0058).
95. Modules remains the user-facing term for installable Ekklesia modules.

<!-- Decision numbers are stable identifiers; there is no decision 96. -->

97. Normal module configuration lives at `/settings/<module-id>`; module lifecycle management does not.
98. Discover is the canonical module lifecycle area: Discover's own page at `/settings/discover`, and Installed at `/settings/discover/installed`.
99. Each update is made where its subject is managed: a module's on Installed, the platform's in Settings → System (Now or Tonight, ADR 0152), and a device's on its own page.
100. Work saves as people make it; leaving a task never discards work or asks about unsaved changes.
101. Nothing is published automatically except a publication a person deliberately scheduled; edits to published content stay a draft until it is published again.
102. The look of the product is Windowlight: a calm workspace of glass panes over the church's own background. It comes from materials, composition, layers, navigation, atmosphere, and interaction together, and never depends on one background (P1, ADR 0145).
103. There is one shared component system. The platform and its modules build from it and make no parallel versions (P12).
104. Controls for choosing look like one family and keep their distinct meanings (P6).
105. A familiar icon may be a button's only visible content when the button has an accessible name, visible focus, and a usable touch target, and does not wait for hover to appear (P5). The icon itself stays decorative, as decision 94 says.
106. Undo is offered only where the system can really restore what was there (P9).
107. A published event is cancelled, never deleted. Only an event that was never published can be deleted (§15.5).
108. Every surface is one of four materials: thin, medium, dense, or elevated. What lies in front is clearly separate from what is behind it (P1, P14, ADR 0145).
109. The church chooses a background and an amount of glass. Each person may choose less for themselves. Text and controls stay readable on any background, and people who cannot or do not want to see through things get a complete opaque design (§3.8, ADR 0145).
110. There is one navigation structure, drawn as a sidebar, a dock, or a phone's bar and sheet. The open module expands in place and the others stay in sight. What is shown is never what is allowed (§4, ADR 0146).
111. Navigation is not cancellation. Moving around never discards work, choosing the open module changes nothing, and returning to a module returns to the person's place in it (§2.7, ADR 0147).
112. Work is called saved only when the server has confirmed it. Work that is not saved is kept until it is saved or the person lets go of it, and the shell never stores it (§7.6, ADR 0147).
113. The component gallery, made of the real shared components, is the visual reference for the platform and its modules (P12, ADR 0145).
114. No Overview widget is a fixture, and the Overview assumes nothing about how a church works (§5).
115. Safeguarding rules are safe defaults the church may change; lowering a protection takes two people and stays on a visible record.
116. Chat's end-to-end encryption without hidden readers, the encryption of safeguarding records, Accounts bound to the real people they claim to be, and recorded contact restrictions are not settings.
117. A conversation that includes a minor and an adult includes at least two adults by default; a minor asking for help never has to include a guardian.
118. Guardianship and custody are recorded only by office staff; a guardian cannot change another guardian's authority.
119. The privacy policy is assembled from declared use of personal information, and changes to it are drafts a person publishes.
120. Ekklesia never sends a report to the authorities itself; it shows the church's reporting contacts, records the report, holds the records, and exports an incident only deliberately and on the record.
121. Safeguarding counts verified people, not Accounts; guardian consent never activates a minor's messaging, and no product feature lets a guardian act as the child.
122. A recorded contact restriction overrides ordinary permissions, membership, and guardian authority, in existing conversations as well as new ones.

---

# 27. Open design work

These items remain intentionally unresolved and should be settled through prototypes/implementation rather than guessed:

- The deletion policy: how to tell apart reversible changes, recoverable deletion, permanent deletion, and operations that affect other people, shared resources, permissions, or dependent content. Until it is decided, §8 and decisions 32 and 33 apply unchanged.
- The spacing and states inside each shared component, settled in the component gallery (P12).
- How dates, times, and numbers are written for churches outside the United States (P8 gives today's style).
- Exact semantic token inventory.
- Exact configurable radius options.
- Whether spacing/density is user-configurable at all.
- Whether breadcrumbs should remain optional long-term.
- Exact desktop-table-to-mobile-card conversion rules.
- Whether a global Create action earns a permanent place in the shell.
- Whether `Ctrl/Cmd+K` becomes a command palette.
- Exact permission simplification/grouping for domains that do not need full CRUD separation.
- Exact Devices page card/list composition at each breakpoint.
- Exact display priority/preemption model between modules.
- Exact “Find display” mechanism.
- Exact wayfinding design.
- Exact chat/group behavior for rare non-chat group use cases.
- Who may be the second person who approves lowering a safeguarding protection: another member of the safeguarding team, a governance keyholder, or either (§20A.1). ADR 0162 decided governance but does not list this among its protected changes, so a decision either adds it there, where two keyholders agree (ADR 0162 §2, §4), or keeps it with authorization, where a keyholder is offered only when a church has nobody else (ADR 0162 §3a).
- Whether a conversation between a minor and only their own guardians needs another adult (§20A.6).
- The default number of messages a report sends, and how the reporting team receives them under end-to-end encryption (§20A.6).
- Which fields fall into the basic and sensitive tiers of children's information, and how long it is kept by default (§20A.5).
- Which church roles may verify identity and activate a minor's messaging, and the minimum in-person procedure (§20A.3).
- How a team or group that both a child and a restricted person belong to keeps working, such as its rosters and schedules, once the restricted person is removed from its conversations (§20A.4).
- How long safeguarding records such as incidents are kept: a period in days, never "for ever", at whose end the people who oversee them decide (ADR 0157; §20A.8).
- How a young person asks for their own information to be copied, corrected, or deleted, and who may see the history of who opened a child's information. ADRs 0155 and 0157 leave both to this design. Until it decides, a child's history is shown only to those who may read the audit (§20A.5).
- Exact app home canvas/builder model.
- Parent Call acknowledgment/timeout behavior.
- Exact approval workflow for website publishing.
- Exact recovery/purge windows for soft-deleted resources.
- Exact placement of the entry point for resuming unfinished work (§7.7): shell, user/account area, an Overview widget, or a combination.
- Whether a draft of shared content can be seen and continued by other editors before it is published, and how two people's edits to the same item are combined (PRINCIPLES §11).
- Whether long-untouched drafts are ever cleaned up, and how the person is told before anything is removed.
- Whether a module may keep words that are not saved yet on the device, protected, so that they survive a closed tab while the connection is down. ADR 0147 protects them while the tab is open, and says plainly what it does not cover.
- The exact values of the materials, sizes, and corners of Windowlight, settled in the component gallery by measuring (P2, P12, ADR 0145).
- What is still open about Communications (§18A.10).

When these are decided, update this file instead of relying on conversation history.

**Later, and only if approved by themselves:** desktop clients; backgrounds that follow the season; other navigation layouts; a person's own shortcuts on a phone; and one place for unfinished work across modules (§7.7).

---

# 28. Design review checklist

Before a first-party module/surface is considered UI-complete:

- [ ] Follows Part 1, or the pull request names the Default it leaves and why.
- [ ] Built from the shared components (P12), with no private copy of one, and looks like the gallery.
- [ ] Sets no opacity, blur, shadow, or color of its own (P1).
- [ ] Holds up with real content: long names, large collections, nothing at all, and another church's colors and background.
- [ ] What opens in front is clearly separate from what is behind it (P14).
- [ ] Every button with only an icon has a name, focus, and a touch target, and does not wait for hover.
- [ ] Uses church/instance branding; no forced platform branding.
- [ ] Feels simple, modern, and visually coherent with the rest of the product.
- [ ] Uses shared semantic tokens/components where appropriate.
- [ ] Works in light, dark, and system appearance, at every amount of glass and with none, and in high-contrast mode.
- [ ] Works intentionally on required phone/tablet/desktop surfaces.
- [ ] Primary navigation is in the global shell, not duplicated inside the module.
- [ ] Meaningful pages have real routes/deep links.
- [ ] Browser refresh preserves page context.
- [ ] Going to another module and back returns to the same place, and a link still opens exactly what it names.
- [ ] Back/return behavior is predictable.
- [ ] Loading preserves context where possible.
- [ ] Empty state explains what to do next.
- [ ] Errors explain what failed and what can be done.
- [ ] Permission-denied state is human-readable.
- [ ] Offline/degraded behavior is considered where relevant.
- [ ] No browser-native alert/confirm/prompt is used.
- [ ] Meaningful destructive actions require deliberate confirmation.
- [ ] Undo/recovery is provided where practical.
- [ ] Draft/publish distinction is correct where applicable.
- [ ] Work saves as the user goes; leaving midway loses nothing and asks nothing.
- [ ] With the connection cut while typing, nothing is lost and nothing says **Saved** too early.
- [ ] Unfinished work can be resumed from where it was left.
- [ ] Shared resources are not recreated as module-local duplicates.
- [ ] Settings are centralized.
- [ ] Permissions are described in human terms.
- [ ] Accessibility meets the product baseline.
- [ ] Color is not the only state indicator.
- [ ] Technical detail is progressively disclosed.
- [ ] Cross-module interaction uses supported contracts.
- [ ] Module install/update access declarations are accurate.
- [ ] Personal-information declarations are accurate, including children's information (§20A.11).
- [ ] Safeguarding rules are enforced rather than warned about, and lowering one takes two people (§20A.1).
- [ ] Safeguarding counts verified people, not Accounts, and recorded contact restrictions are enforced (§20A.3, §20A.4).
- [ ] Visual/browser regression coverage exists for important workflows.

---

# 29. Relationship to implementation

This document describes product behavior and interaction design, not exact framework code.

Implementation should preserve these behaviors even if internal architecture changes.

When implementation conflicts with this contract:

1. Determine whether the implementation is wrong or the product decision has changed.
2. If the product decision changed, update this document deliberately.
3. Do not silently ship a different UX merely because it was easier to code.

ADRs remain authoritative for implementation architecture. This file is authoritative for product/interface behavior unless a newer explicit product decision supersedes it.
