# 0072: Layer tokens fix the order of everything drawn over a page

- Status: Accepted
- Date: 2026-10-24
- Extends: [0039](0039-shared-design-tokens-and-elements.md) (adds the `layer` token category),
  [0060](0060-light-dark-system-theme-and-motion.md) (the last category added)

## Context

The Dashboard, the shared elements and module UI each picked their own `z-index`: the collapsed rail's
flyout 30, the phone header 10, the drawer 40/41, the select list 30, the toast region 50, and modules
whatever they liked (Signage 100). Nothing related those numbers to one another.

`z-index` also only orders elements inside the same stacking context. The sidebar is
`position: sticky`, which always makes a stacking context, and it had no `z-index` of its own. Its
collapsed-rail flyout's 30 therefore counted only inside the sidebar, while the sidebar as a whole
painted at level 0, before the page. Any positioned element of a module's page — Signage's live
preview, an ordinary `position: relative` card — painted over the open flyout. This was reproduced in
Chromium 151 at 1280×800 with Signage's Timelines page: the preview covered the lower half of the
Signage flyout.

The shared `Dialog` backdrop had no `z-index` at all, and covered the sidebar only because it comes
later in the document than the sidebar does.

## Decision

A new `layer` token category orders everything drawn over a page, as `z-index` values:

| Token | Value | What it holds |
| --- | --- | --- |
| `layer.content` | 0 | Ordinary page content, including a module's own positioned elements |
| `layer.navigation` | 100 | The sidebar (and so its flyouts, tooltips and account menu), the phone header |
| `layer.popover` | 200 | Menus, lists and popovers opened from a control |
| `layer.modal` | 300 | Modal dialogs and their backdrop; the phone drawer and its backdrop |
| `layer.notification` | 400 | Notifications that report a result |

Each layer is drawn above every layer before it.

- **The shell** puts the sidebar and the phone header on `layer.navigation`, the drawer backdrop on
  `layer.modal` (the drawer one above it), and the page-header action menu on `layer.popover`. Menus
  and tooltips that live inside the sidebar keep small numbers: they only order things inside it.
- **Shared elements** put the select list on `layer.popover`, the dialog backdrop on `layer.modal`, and
  the toast region on `layer.notification`.
- **Modules** keep ordinary content below `layer.navigation`: they need no `z-index` above
  `layer.content` for it. A module's own overlays use the layer they are: a menu
  `var(--ekklesia-layer-popover)`, a modal dialog `var(--ekklesia-layer-modal)`, a notification
  `var(--ekklesia-layer-notification)`.

## Consequences

- An open flyout is above any module content that stays in the content layer, whatever positioned
  elements that content has.
- Modal dialogs and their backdrops cover the navigation on purpose, as they did before by accident.
- The order is a convention for module content, not a wall. A module that gives its content a
  `z-index` at or above `layer.navigation` can still paint over the sidebar. Enforcing it would mean
  isolating the module host, which would also trap modules' own dialogs under the navigation unless
  they moved to the browser's top layer (`<dialog>.showModal()`, the Popover API). That is a larger,
  separate change.
- The values are tokens like any other, so modules use them through `var(--ekklesia-layer-…)` or
  `designToken("layer.…")`, and a module built against an older package can write
  `var(--ekklesia-layer-popover, 200)`.
