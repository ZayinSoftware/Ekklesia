import { designToken } from "@ekklesia/design-tokens";
import { SHELL_ICON_SIZE } from "./shell-icons.js";

/** A logo tile's height in Settings → Branding; the tile is twice as wide, for a wordmark. */
const LOGO_TILE_HEIGHT = "7.75rem";

/** A logo's height in the sidebar's picture (SidebarPreview) on Settings → Navigation. */
const PREVIEW_LOGO_HEIGHT = "2.25rem";

/** A save status line's height (SaveStatus): one line of small text, and a text-sized button. */
const SAVE_STATUS_HEIGHT = "1.5rem";

/** The phone header's own height: one large control plus a little room above and below it. */
const MOBILE_BAR_HEIGHT = `calc(${designToken("control.height-lg")} + 2 * ${designToken("spacing.xs")})`;

/**
 * The Dashboard shell's own stylesheet (ADR 0058): what inline styles cannot express — hover and
 * `:focus-visible` — for the shell's navigation, account menu, tooltip, and drawer. Durations are
 * motion tokens, so reduced motion needs no rule here (ADR 0060).
 *
 * Every value is a design token (ADR 0039), never a literal colour. Every class is `ek-shell-`
 * prefixed, so nothing here can collide with `@ekklesia/ui`'s `ek-` elements, and it is installed
 * into the shell's own document only: each module artifact still mounts in its own isolated root
 * (ADR 0040), which this stylesheet cannot reach.
 */
export const SHELL_STYLESHEET = `
.ek-shell-visually-hidden {
  border: 0;
  clip-path: inset(50%);
  height: 1px;
  margin: -1px;
  overflow: hidden;
  padding: 0;
  position: absolute;
  white-space: nowrap;
  width: 1px;
}

/* The authenticated shell's frame. dvh where the browser has it, so a phone's collapsing browser
   chrome never leaves the page a toolbar's height too tall. */
.ek-shell-root {
  min-height: 100vh;
  min-height: 100dvh;
}

/* The page's own region. A phone gets a slimmer margin than a desktop, and on a device with a notch
   or a home indicator the page's edges keep clear of them. */
.ek-shell-main {
  padding: ${designToken("spacing.xl")};
  padding-bottom: calc(${designToken("spacing.xl")} + env(safe-area-inset-bottom, 0px));
  padding-right: calc(${designToken("spacing.xl")} + env(safe-area-inset-right, 0px));
}

.ek-shell-root[data-layout="compact"] .ek-shell-main {
  padding: ${designToken("spacing.lg")};
  padding-bottom: calc(${designToken("spacing.lg")} + env(safe-area-inset-bottom, 0px));
  padding-left: calc(${designToken("spacing.lg")} + env(safe-area-inset-left, 0px));
  padding-right: calc(${designToken("spacing.lg")} + env(safe-area-inset-right, 0px));
}

.ek-shell-sidebar {
  background: ${designToken("background.canvas")};
  border-right: ${designToken("border.width")} solid ${designToken("border.divider")};
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: ${designToken("spacing.md")};
  height: 100vh;
  height: 100dvh;
  padding: ${designToken("spacing.md")};
  /* A landscape phone wide enough for the sidebar puts its left edge beside the notch, and its
     account area above the home indicator. */
  padding-bottom: calc(${designToken("spacing.md")} + env(safe-area-inset-bottom, 0px));
  padding-left: calc(${designToken("spacing.md")} + env(safe-area-inset-left, 0px));
  position: sticky;
  top: 0;
  /* Sticky makes the sidebar a stacking context: its flyouts, tooltips and menus rise above page
     content only as far as the sidebar does, so the sidebar itself is on the navigation layer
     (ADR 0072). */
  z-index: ${designToken("layer.navigation")};
}

.ek-shell-sidebar__top {
  align-items: center;
  display: flex;
  gap: ${designToken("spacing.sm")};
  justify-content: space-between;
  min-height: ${designToken("control.height-md")};
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-sidebar__top {
  flex-direction: column;
}

.ek-shell-sidebar__scroll {
  display: grid;
  flex: 1 1 auto;
  align-content: start;
  gap: ${designToken("spacing.xl")};
  min-height: 0;
  overflow-y: auto;
}

/* The rail is exactly as wide as its items. A scrollbar would take its width from one side and push
   every icon off centre, so the rail scrolls without one (wheel, touch, and keyboard focus still
   scroll it). */
.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-sidebar__scroll {
  scrollbar-width: none;
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-sidebar__scroll::-webkit-scrollbar {
  display: none;
}

.ek-shell-sidebar__bottom {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
  padding-top: ${designToken("spacing.sm")};
  position: relative;
}

/* With the church's branding hidden there is no identity row: the toggle sits just above the account
   area instead, at the row's end, or centred on the rail. */
.ek-shell-sidebar__toggle-row {
  display: flex;
  justify-content: flex-end;
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-sidebar__toggle-row {
  justify-content: center;
}

/* The church's identity card (ADR 0102 §9). When there is none — hidden, or nothing set — it isn't
   rendered at all, and the toggle or close button keeps its place at the end of the row. */
.ek-shell-sidebar__control {
  margin-inline-start: auto;
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-sidebar__control {
  margin-inline-start: 0;
}

.ek-shell-brand {
  align-items: center;
  color: ${designToken("text.primary")};
  display: flex;
  flex: 1 1 auto;
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-bold")};
  gap: ${designToken("spacing.sm")};
  line-height: ${designToken("typography.line-height-tight")};
  min-width: 0;
}

/* Only ever an image (ADR 0102 §9): as tall as a control, as wide as its own shape needs, and never
   wider than the card. */
.ek-shell-brand__logo {
  display: block;
  flex: 0 1 auto;
  height: ${designToken("control.height-md")};
  max-width: 100%;
  min-width: 0;
  object-fit: contain;
  object-position: left center;
  width: auto;
}

.ek-shell-brand[data-brand="both"] .ek-shell-brand__logo {
  max-width: 40%;
}

/* A long name wraps onto a second line and stops there; the whole name is its tooltip. */
.ek-shell-brand__name {
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  display: -webkit-box;
  line-clamp: 2;
  min-width: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
}

/* A wordmark (WIDE_LOGO_RATIO) beside the name would shrink to a sliver: it goes above the name
   instead, as wide as the card allows, and the row's button stays level with its top. */
.ek-shell-brand[data-stacked="true"] {
  align-items: flex-start;
  flex-direction: column;
  gap: ${designToken("spacing.xs")};
}

.ek-shell-brand[data-stacked="true"] .ek-shell-brand__logo {
  height: ${designToken("control.height-sm")};
  max-width: 100%;
}

.ek-shell-sidebar__top:has(> .ek-shell-brand[data-stacked="true"]) {
  align-items: flex-start;
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-brand {
  flex: 0 0 auto;
  justify-content: center;
  width: 100%;
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-brand__logo {
  object-position: center;
}

.ek-shell-nav,
.ek-shell-nav__group {
  display: grid;
  gap: ${designToken("spacing.2xs")};
}

.ek-shell-nav {
  gap: ${designToken("spacing.md")};
}

/* A heading over part of Settings (Platform, Modules): a quiet caption, smaller and lighter than the
   items beneath it, so the destinations lead and the heading only sorts them. */
.ek-shell-nav__group-label {
  color: ${designToken("text.muted")};
  font-size: ${designToken("typography.size-xs")};
  font-weight: ${designToken("typography.weight-medium")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: ${designToken("spacing.sm")} 0 ${designToken("spacing.xs")};
  padding-inline: ${designToken("control.padding-inline")};
}

.ek-shell-nav__group-label:first-child {
  margin-top: ${designToken("spacing.xs")};
}

.ek-shell-nav__nested {
  border-inline-start: ${designToken("border.width")} solid ${designToken("border.divider")};
  display: grid;
  gap: ${designToken("spacing.xs")};
  margin-block-start: ${designToken("spacing.xs")};
  margin-inline-start: ${designToken("spacing.lg")};
  padding-inline-start: ${designToken("spacing.xs")};
}

/* A parent's children — a module's pages, Discover's Installed (ADR 0127). The guide
   line runs down from beneath the parent's icon, and the children's text starts past the parent's
   label, so the relationship reads at a glance. */
.ek-shell-nav__children {
  border-inline-start: ${designToken("border.width")} solid ${designToken("border.divider")};
  display: grid;
  gap: ${designToken("spacing.2xs")};
  margin: ${designToken("spacing.2xs")} 0 ${designToken("spacing.xs")}
    calc(${designToken("control.padding-inline")} + ${SHELL_ICON_SIZE / 2}px);
  padding: 0 0 0 ${designToken("spacing.lg")};
}

/* An administrator's navigation group (ADR 0067), level 1 of three: a folder that opens in place.
   Its name is quieter than a module's — medium weight in the secondary colour — so the folder reads
   as a container and the modules in it as the destinations. */
.ek-shell-nav-group {
  color: ${designToken("text.secondary")};
  font-weight: ${designToken("typography.weight-medium")};
  justify-content: flex-start;
  width: 100%;
}

.ek-shell-nav-group > svg {
  color: ${designToken("text.secondary")};
}

/* The open page is somewhere inside this open group: the group's icon takes the accent and its name
   the primary colour, with no fill and no extra weight — the module beneath it is bold, and the page
   beneath that is filled, so the three levels never look alike. */
.ek-shell-nav-group[data-nav-group-state="ancestor"] {
  color: ${designToken("text.primary")};
}

.ek-shell-nav-group[data-nav-group-state="ancestor"] > svg {
  color: ${designToken("accent.strong")};
}

/* Folded shut — or a rail icon — while the open page is inside it: the group is the only visible sign
   of where the person is, so it carries the open page's look. */
.ek-shell-nav-group[data-nav-group-state="contains-current"],
.ek-shell-nav-group[data-nav-group-state="contains-current"]:hover:not(:disabled) {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-shell-nav-group[data-nav-group-state="contains-current"] > svg {
  color: ${designToken("state.selected-foreground")};
}

/* Level 2: the modules in a group. The guide line runs down from beneath the group's icon, and each
   module keeps its own icon, so it reads as inside the folder. */
.ek-shell-nav__members {
  border-inline-start: ${designToken("border.width")} solid ${designToken("border.divider")};
  margin: ${designToken("spacing.2xs")} 0 ${designToken("spacing.xs")}
    calc(${designToken("control.padding-inline")} + ${SHELL_ICON_SIZE / 2}px);
  padding: 0 0 0 ${designToken("spacing.xs")};
}

.ek-shell-nav__members[hidden] {
  display: none;
}

/* Collapsed, a group is one icon in the rail; the small corner mark says it opens a menu rather than
   a page. It is positioned, so the icon itself stays exactly centred. */
.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-nav-group {
  position: relative;
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-nav-group::after {
  border-bottom: 0.3125rem solid currentColor;
  border-left: 0.3125rem solid transparent;
  bottom: ${designToken("spacing.xs")};
  content: "";
  opacity: 0.6;
  position: absolute;
  right: ${designToken("spacing.xs")};
}

/* The collapsed rail's group menu: the group's modules, beside the rail. */
.ek-shell-flyout {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-shadow: ${designToken("shadow.md")};
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.2xs")};
  max-width: min(18rem, calc(100vw - 6rem));
  min-width: 12rem;
  overflow-y: auto;
  padding: ${designToken("spacing.xs")};
  position: fixed;
  z-index: 30;
}

.ek-shell-flyout__caption {
  color: ${designToken("text.muted")};
  font-size: ${designToken("typography.size-xs")};
  font-weight: ${designToken("typography.weight-medium")};
  letter-spacing: 0.05em;
  margin: 0;
  padding: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
  text-transform: uppercase;
}

.ek-shell-flyout .ek-shell-menu__item {
  gap: ${designToken("spacing.sm")};
}

.ek-shell-menu__item[aria-current="page"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-shell-nav__divider {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
  margin: 0 ${designToken("spacing.xs")};
}

/* A navigation link (DashboardLink). Its layout and open-page look live here, never inline, so
   the collapsed rail below can override them (ADR 0064). */
.ek-shell-link {
  justify-content: flex-start;
  text-decoration: none;
  width: 100%;
}

.ek-shell-link[aria-current="page"],
.ek-shell-link[aria-current="page"]:hover:not(:disabled) {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
  font-weight: ${designToken("typography.weight-bold")};
}

/* The parent of the open page: named in the primary colour, its icon in the accent, and no fill —
   the fill belongs to the open page alone. */
.ek-shell-link[data-nav-ancestor] {
  color: ${designToken("text.primary")};
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-shell-link[data-nav-ancestor] > svg {
  color: ${designToken("accent.strong")};
}

.ek-shell-nav-item {
  box-sizing: border-box;
  gap: ${designToken("spacing.sm")};
  height: auto;
  justify-content: flex-start;
  text-align: start;
}

.ek-shell-nav-item svg {
  flex: 0 0 auto;
}

.ek-shell-nav-item[data-nav-level="child"]:not([aria-current="page"]) {
  font-weight: ${designToken("typography.weight-regular")};
}

/* "All modules", the way out of a module's own navigation (ADR 0068): quieter than the module it
   leaves, so the module is the heading of what follows. */
.ek-shell-nav-back {
  color: ${designToken("text.secondary")};
}

/* The module's header — the back arrow and the module's name as one unit. The arrow is a square icon
   button, and the name fills the rest of the row. */
.ek-shell-nav-header {
  align-items: center;
  display: flex;
  gap: ${designToken("spacing.2xs")};
}

.ek-shell-nav-header .ek-shell-nav-back {
  flex: 0 0 auto;
  width: ${designToken("control.height-md")};
  padding: 0;
  justify-content: center;
}

/* The module's name is identification, not navigation (ADR 0069): plain text beside the arrow. It is not
   a link, takes no focus, and is never selected, hovered, or filled — whichever page is open. */
.ek-shell-nav-title {
  align-items: center;
  box-sizing: border-box;
  color: ${designToken("text.primary")};
  cursor: default;
  display: flex;
  flex: 1 1 auto;
  font-weight: ${designToken("typography.weight-bold")};
  min-width: 0;
  padding-inline: ${designToken("spacing.sm")};
}

/* The module's pages beneath its header, indented with a guide line under the arrow. */
.ek-shell-nav__pages {
  border-inline-start: ${designToken("border.width")} solid ${designToken("border.divider")};
  margin: ${designToken("spacing.2xs")} 0 ${designToken("spacing.xs")}
    calc(${designToken("control.height-md")} / 2);
  padding: 0 0 0 ${designToken("spacing.sm")};
}

.ek-shell-nav-back > svg {
  color: ${designToken("text.secondary")};
}

.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-nav-header {
  justify-content: center;
}

.ek-shell-nav-item__label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ek-shell-nav-item__count {
  background: ${designToken("accent.base")};
  border-radius: ${designToken("radius.pill")};
  box-sizing: border-box;
  color: ${designToken("accent.foreground")};
  flex: 0 0 auto;
  font-size: ${designToken("typography.size-xs")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: 1.25rem;
  min-width: 1.25rem;
  padding: 0 ${designToken("spacing.xs")};
  text-align: center;
}

.ek-shell-nav-item__disclosure {
  color: ${designToken("text.muted")};
  display: inline-flex;
  flex: 0 0 auto;
  transition: transform ${designToken("motion.duration-short")} ease;
}

.ek-shell-nav-item__disclosure[data-open="true"] {
  transform: rotate(90deg);
}

/* Collapsed, every item is the same square, centred on the rail, with its glyph centred in it —
   whatever its level, and whatever the expanded layout's padding, gap, or alignment would say. */
.ek-shell-sidebar[data-sidebar="collapsed"] .ek-shell-nav-item {
  /* A block-level flex box, so the auto margins centre it on the rail. */
  display: flex;
  gap: 0;
  height: ${designToken("control.height-md")};
  justify-content: center;
  margin-inline: auto;
  padding: 0;
  width: ${designToken("control.height-md")};
}

.ek-shell-settings-link {
  align-items: center;
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  color: ${designToken("text.primary")};
  display: flex;
  gap: ${designToken("spacing.md")};
  padding: ${designToken("spacing.sm")} ${designToken("spacing.md")};
  text-decoration: none;
}

.ek-shell-settings-link:hover {
  background: ${designToken("state.hover-background")};
}

.ek-shell-settings-link:focus-visible {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-shell-settings-link svg {
  color: ${designToken("text.secondary")};
  flex: 0 0 auto;
}

/* A settings link is as tall as its words: a button's fixed height would let a wrapped description
   run into the next link on a narrow screen. Its inline min-height keeps short ones a full target. */
.ek-shell-settings-link.ek-button {
  height: auto;
}

.ek-shell-settings-link__copy {
  display: grid;
  gap: ${designToken("spacing.2xs")};
  min-width: 0;
}

.ek-shell-settings-link__label {
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-shell-settings-link__description {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

/* A menu of actions on one item (Settings → Navigation's Move menus). The list is an overlay, fixed
   against the window and placed by ActionMenu beside its trigger, so it can never make the page any
   larger; when the window has no room for all of it, it scrolls itself and never the page. */
.ek-shell-action-menu {
  flex: 0 0 auto;
  position: relative;
}

.ek-shell-action-menu__trigger {
  min-height: ${designToken("control.height-md")};
  min-width: ${designToken("control.height-md")};
}

.ek-shell-root[data-layout="compact"] .ek-shell-action-menu__trigger {
  min-height: ${designToken("control.height-lg")};
  min-width: ${designToken("control.height-lg")};
}

.ek-shell-action-menu__list {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-shadow: ${designToken("shadow.md")};
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.2xs")};
  left: 0;
  max-width: calc(100vw - 2 * ${designToken("spacing.lg")});
  min-width: 14rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: ${designToken("spacing.xs")};
  position: fixed;
  top: 0;
  width: max-content;
  z-index: ${designToken("layer.popover")};
}

.ek-shell-action-menu__list .ek-shell-menu__item {
  gap: ${designToken("spacing.sm")};
  min-height: ${designToken("control.height-md")};
  text-align: start;
}

.ek-shell-root[data-layout="compact"] .ek-shell-action-menu__list .ek-shell-menu__item {
  min-height: ${designToken("control.height-lg")};
}

/* Shown, so the menu's shape never changes under a keyboard user, but plainly unavailable. */
.ek-shell-action-menu__list .ek-shell-menu__item[aria-disabled="true"],
.ek-shell-action-menu__list .ek-shell-menu__item[aria-disabled="true"]:hover {
  background: transparent;
  color: ${designToken("text.muted")};
  cursor: not-allowed;
  opacity: 0.6;
}

.ek-shell-action-menu__list [data-separator-before] {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  margin-top: ${designToken("spacing.xs")};
}

/* Settings → Navigation (ADR 0067): each group a card, its modules nested beneath it on a guide
   line, as the sidebar nests them. Bounded in width, so a row's handle, name, and Move menu stay
   within one glance on a wide screen. */
.ek-shell-arrange-page {
  display: grid;
  gap: ${designToken("spacing.xl")};
  max-width: 60rem;
}

.ek-shell-arrange {
  display: grid;
  gap: ${designToken("spacing.lg")};
}

.ek-shell-arrange__toolbar {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.md")};
  justify-content: flex-end;
}

.ek-shell-arrange__status {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

.ek-shell-arrange__status:empty {
  display: none;
}

/* Modules in no group are top-level items in the sidebar, so here they hang from nothing — on a
   phone as well. */
.ek-shell-arrange-group--ungrouped .ek-shell-arrange__list,
.ek-shell-root[data-layout="compact"] .ek-shell-arrange-group--ungrouped .ek-shell-arrange__list {
  border-inline-start: 0;
  margin-inline-start: 0;
  padding-inline-start: 0;
}

.ek-shell-arrange-group {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.sm")};
  min-width: 0;
  padding: ${designToken("spacing.md")};
}

.ek-shell-arrange-group--ungrouped {
  background: ${designToken("background.canvas")};
  border-style: dashed;
  box-shadow: none;
}

.ek-shell-arrange-group__header {
  align-items: center;
  display: flex;
  gap: ${designToken("spacing.sm")};
  min-width: 0;
}

.ek-shell-arrange-group__name {
  color: ${designToken("text.primary")};
  flex: 1 1 auto;
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ek-shell-arrange-group__count,
.ek-shell-arrange-group__hint {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
}

.ek-shell-arrange-group__count {
  flex: 0 0 auto;
}

.ek-shell-arrange__list {
  border-inline-start: ${designToken("border.width")} solid ${designToken("border.divider")};
  display: grid;
  gap: ${designToken("spacing.xs")};
  list-style: none;
  margin: 0 0 0 calc(${designToken("control.height-md")} / 2);
  padding: 0 0 0 ${designToken("spacing.md")};
}

.ek-shell-root[data-layout="compact"] .ek-shell-arrange__list {
  margin-inline-start: ${designToken("spacing.xs")};
  padding-inline-start: ${designToken("spacing.sm")};
}

.ek-shell-arrange__row {
  align-items: center;
  background: ${designToken("background.canvas")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  display: flex;
  gap: ${designToken("spacing.sm")};
  min-height: ${designToken("control.height-lg")};
  min-width: 0;
  padding: ${designToken("spacing.2xs")} ${designToken("spacing.2xs")} ${designToken("spacing.2xs")} 0;
}

.ek-shell-arrange__row[data-dragging="true"] {
  border-color: ${designToken("accent.base")};
  box-shadow: ${designToken("shadow.md")};
  opacity: 0.6;
}

.ek-shell-arrange__handle {
  align-items: center;
  align-self: stretch;
  color: ${designToken("text.muted")};
  cursor: grab;
  display: inline-flex;
  flex: 0 0 auto;
  justify-content: center;
  min-width: ${designToken("control.height-md")};
  /* The handle owns the gesture: a drag here moves the module, never the page. */
  touch-action: none;
  user-select: none;
}

.ek-shell-root[data-layout="compact"] .ek-shell-arrange__handle {
  min-width: ${designToken("control.height-lg")};
}

.ek-shell-arrange__handle:hover {
  color: ${designToken("text.primary")};
}

.ek-shell-arrange__handle[data-disabled="true"] {
  cursor: progress;
}

.ek-shell-arrange[data-dragging="true"],
.ek-shell-arrange[data-dragging="true"] .ek-shell-arrange__handle {
  cursor: grabbing;
  user-select: none;
}

.ek-shell-arrange__icon,
.ek-shell-row__icon {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: inline-flex;
  flex: 0 0 auto;
}

.ek-shell-arrange__icon--group,
.ek-shell-row__icon {
  background: ${designToken("background.inset")};
  border-radius: ${designToken("radius.md")};
  height: ${designToken("control.height-md")};
  justify-content: center;
  width: ${designToken("control.height-md")};
}

.ek-shell-arrange__copy,
.ek-shell-row__copy {
  display: grid;
  flex: 1 1 auto;
  gap: ${designToken("spacing.2xs")};
  min-width: 0;
}

.ek-shell-arrange__title {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")};
  min-width: 0;
}

.ek-shell-arrange__name,
.ek-shell-row__name {
  color: ${designToken("text.primary")};
  font-weight: ${designToken("typography.weight-medium")};
  overflow-wrap: anywhere;
}

.ek-shell-arrange__pages,
.ek-shell-row__details {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  overflow-wrap: anywhere;
}

.ek-shell-arrange__empty {
  border: ${designToken("border.width")} dashed ${designToken("border.control")};
  border-radius: ${designToken("radius.md")};
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  padding: ${designToken("spacing.md")};
}

/* Where a dragged module would land. */
.ek-shell-arrange__indicator {
  border-top: 0.1875rem solid ${designToken("accent.base")};
  border-radius: ${designToken("radius.pill")};
  list-style: none;
  margin: calc(-1 * ${designToken("spacing.2xs")}) 0;
}

/* Choosing a group's icon: a grid of named choices from the platform's own set. */
.ek-shell-icon-picker {
  border: 0;
  display: grid;
  gap: ${designToken("spacing.xs")};
  margin: 0;
  min-width: 0;
  padding: 0;
}

.ek-shell-icon-picker__grid {
  display: grid;
  gap: ${designToken("spacing.xs")};
  grid-template-columns: repeat(auto-fill, minmax(${designToken("control.height-lg")}, 1fr));
  max-height: 13rem;
  overflow-y: auto;
  padding: ${designToken("spacing.2xs")};
}

.ek-shell-icon-choice {
  align-items: center;
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  color: ${designToken("text.secondary")};
  cursor: pointer;
  display: flex;
  height: ${designToken("control.height-lg")};
  justify-content: center;
}

.ek-shell-icon-choice:hover {
  background: ${designToken("state.hover-background")};
  color: ${designToken("text.primary")};
}

.ek-shell-icon-choice:has(input:focus-visible) {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-shell-icon-choice[data-checked="true"] {
  background: ${designToken("state.selected-background")};
  border-color: ${designToken("accent.base")};
  color: ${designToken("state.selected-foreground")};
}

/* A list in one pane, one line between its rows (DESIGN.md P4). A row is its parts in that order; its
   name, icon, and details share the rules of Settings → Navigation's rows, above. */
.ek-shell-rows {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-sizing: border-box;
  list-style: none;
  margin: 0;
  min-width: 0;
  padding: 0;
}

.ek-shell-rows > li + li:not(.ek-shell-rows__drop) {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
}

/* Where a dragged row would land: over the line between two rows, taking no room of its own. */
.ek-shell-rows__drop {
  border-radius: ${designToken("radius.pill")};
  border-top: 0.1875rem solid ${designToken("accent.base")};
  margin-bottom: -0.1875rem;
  position: relative;
}

.ek-shell-rows[data-dragging="true"],
.ek-shell-rows[data-dragging="true"] .ek-shell-arrange__handle {
  cursor: grabbing;
  user-select: none;
}

.ek-shell-row {
  align-items: center;
  box-sizing: border-box;
  display: flex;
  gap: ${designToken("spacing.md")};
  min-width: 0;
  padding: ${designToken("spacing.md")};
  position: relative;
}

.ek-shell-row > .ek-badge,
.ek-shell-row__open {
  flex: 0 0 auto;
}

.ek-shell-row__open {
  color: ${designToken("text.muted")};
  display: inline-flex;
}

/* A row its name opens: the link covers the row, so anywhere in it opens it, and the focus ring goes
   around what the link covers. */
.ek-shell-row__link::after {
  border-radius: ${designToken("radius.lg")};
  content: "";
  inset: 0;
  position: absolute;
}

.ek-shell-row:has(> .ek-shell-row__copy > .ek-shell-row__link):hover {
  background: ${designToken("state.hover-background")};
  border-radius: ${designToken("radius.lg")};
}

.ek-shell-row__link.ek-focusable:focus-visible {
  outline: none;
}

.ek-shell-row__link:focus-visible::after {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

/* A row that starts with a drag handle and ends with a menu, which bring their own space. */
.ek-shell-row--movable {
  gap: ${designToken("spacing.sm")};
  min-height: ${designToken("control.height-lg")};
  padding: ${designToken("spacing.xs")} ${designToken("spacing.2xs")} ${designToken("spacing.xs")} 0;
}

.ek-shell-row--movable[data-dragging="true"] {
  opacity: 0.6;
}

/* Settings → Devices: a room's name being typed, in its row or under the list, wrapping on a phone. */
.ek-shell-room-form {
  align-items: center;
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")};
  min-width: 0;
}

.ek-shell-row > .ek-shell-room-form {
  padding: ${designToken("spacing.2xs")} ${designToken("spacing.sm")} ${designToken("spacing.2xs")} ${designToken("spacing.md")};
}

.ek-shell-room-form__field {
  flex: 1 1 10rem;
  min-width: 0;
  width: auto;
}

.ek-shell-room-form__error {
  flex: 1 0 100%;
}

/* The setup address and steps in Add device (ADR 0065). The address wraps anywhere, so a long hostname
   never pushes a phone sideways, and selects whole for copying by hand. The step-by-step version is
   folded away until someone asks for it. */
.ek-shell-setup__more > summary {
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("accent.strong")};
  cursor: pointer;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  width: fit-content;
}

.ek-shell-setup-steps {
  color: ${designToken("text.secondary")};
  display: grid;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.xs")};
  margin: ${designToken("spacing.sm")} 0 0;
  padding-inline-start: ${designToken("spacing.xl")};
}

.ek-shell-setup-steps > li {
  padding-inline-start: ${designToken("spacing.2xs")};
}

.ek-shell-setup-link {
  display: grid;
  gap: ${designToken("spacing.2xs")};
}

.ek-shell-setup-link__row {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")};
}

.ek-shell-setup-link__url {
  background: ${designToken("background.inset")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.sm")};
  font-family: ${designToken("typography.family-mono")};
  font-size: ${designToken("typography.size-sm")};
  min-width: 0;
  overflow-wrap: anywhere;
  padding: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
  user-select: all;
}

.ek-shell-setup-link__status {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

/* The Settings overview (ADR 0064): what state the installation is in, a card per area. */
.ek-shell-overview {
  display: grid;
  gap: ${designToken("spacing.md")};
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
}

.ek-shell-overview--compact {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
}

.ek-shell-summary {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.sm")};
  grid-template-rows: auto 1fr auto;
  min-width: 0;
  /* A card says names people chose, and one long word must not widen the page. */
  overflow-wrap: anywhere;
  padding: ${designToken("spacing.lg")};
}

.ek-shell-summary__heading {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: flex;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.sm")};
  margin: 0;
}

.ek-shell-summary__status {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-lg")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
}

.ek-shell-summary--compact .ek-shell-summary__status {
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-medium")};
}

/* A detail line with nothing to say (the review count while it is unknown, or zero) takes no room. */
.ek-shell-summary__detail:empty {
  display: none;
}

.ek-shell-summary__detail {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
}

/* The Overview, while setup has something left or the backups need a look (ADR 0135 §9). */
.ek-shell-notice,
.ek-shell-finish {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
  box-sizing: border-box;
  max-width: 40rem;
  padding: ${designToken("spacing.lg")};
}

.ek-shell-notice {
  border-color: ${designToken("text.danger")};
  color: ${designToken("text.danger")};
  display: flex;
  gap: ${designToken("spacing.md")};
}

.ek-shell-notice svg {
  flex: none;
}

.ek-shell-notice__words {
  display: grid;
  gap: ${designToken("spacing.2xs")};
  justify-items: start;
  min-width: 0;
}

.ek-shell-notice__action {
  background: none;
  border: 0;
  cursor: pointer;
  font-family: inherit;
  padding: 0;
}

/* "Back up now", and what became of it (ADR 0167 §13). */
.ek-shell-backup-now {
  display: grid;
  justify-items: start;
}

.ek-shell-notice .ek-shell-backup-now {
  margin-block: ${designToken("spacing.xs")};
}

.ek-shell-backup-now__words {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: flex;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.xs")};
  margin: 0;
  outline: none;
}

.ek-button + .ek-shell-backup-now__words:not(:empty) {
  margin-block-start: ${designToken("spacing.sm")};
}

/* In the button's place, as high as the button, so nothing on the page moves. */
.ek-shell-backup-now__words:only-child {
  min-height: ${designToken("control.height-md")};
}

.ek-shell-backup-now__words svg {
  color: ${designToken("accent.strong")};
  flex: none;
}

.ek-shell-setup__open {
  text-decoration: none;
}

.ek-shell-setup__text {
  color: ${designToken("text.secondary")};
  margin: 0;
}

.ek-shell-setup__line {
  background: ${designToken("background.inset")};
  border-radius: ${designToken("radius.sm")};
  display: block;
  font-size: ${designToken("typography.size-sm")};
  margin-block-start: ${designToken("spacing.sm")};
  overflow-wrap: anywhere;
  padding: ${designToken("spacing.sm")} ${designToken("spacing.md")};
  user-select: all;
}

.ek-shell-notice__title {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
}

.ek-shell-notice__text,
.ek-shell-finish__note {
  color: ${designToken("text.secondary")};
  margin: 0;
}

.ek-shell-finish {
  display: grid;
  gap: ${designToken("spacing.md")};
}

.ek-shell-finish__title {
  font-size: ${designToken("typography.size-lg")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
}

.ek-shell-finish__done,
.ek-shell-finish__left {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-shell-finish__done {
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")} ${designToken("spacing.lg")};
}

.ek-shell-finish__done li {
  align-items: center;
  color: ${designToken("text.success")};
  display: flex;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.xs")};
}

.ek-shell-finish__done li[data-running] {
  color: ${designToken("accent.strong")};
}

.ek-shell-finish__left li {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
}

.ek-shell-finish__link {
  align-items: center;
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("text.primary")};
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.md")};
  min-height: 3.5rem;
  text-decoration: none;
}

.ek-shell-finish__link span {
  flex: 1;
}

.ek-shell-finish__link svg:first-child {
  color: ${designToken("accent.strong")};
}

/* Settings → System's modules (ADR 0130): one row each, its name, version and state. */
.ek-shell-system-modules {
  display: grid;
  gap: ${designToken("spacing.xs")};
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-shell-system-modules > li {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
}

.ek-shell-system-modules__name {
  font-weight: ${designToken("typography.weight-medium")};
  overflow-wrap: anywhere;
}

.ek-shell-system-modules__version {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  font-variant-numeric: tabular-nums;
}

/* Finding the church's time zone (ADR 0142): a search field over a list that scrolls on its own, so
   the field and Cancel stay where they are. Each choice is one button: the place over what its time is
   called, and what a clock there says at the end of the row. */
.ek-dialog.ek-shell-time-zones {
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  height: min(36rem, 100%);
}

.ek-shell-time-zones__list {
  display: grid;
  align-content: start;
  gap: ${designToken("spacing.2xs")};
  list-style: none;
  margin: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: ${designToken("spacing.2xs")};
}

.ek-shell-time-zones__choice {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: ${designToken("radius.md")};
  color: inherit;
  column-gap: ${designToken("spacing.md")};
  cursor: pointer;
  display: grid;
  font: inherit;
  grid-template-areas: "place time" "name time";
  grid-template-columns: minmax(0, 1fr) auto;
  min-height: ${designToken("control.height-lg")};
  padding: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
  text-align: start;
  width: 100%;
}

.ek-shell-time-zones__choice:hover {
  background: ${designToken("state.hover-background")};
}

.ek-shell-time-zones__choice[aria-current="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
}

.ek-shell-time-zones__place {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
  grid-area: place;
}

.ek-shell-time-zones__name,
.ek-shell-time-zones__none {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

.ek-shell-time-zones__name {
  grid-area: name;
}

.ek-shell-time-zones__none {
  margin: 0;
}

.ek-shell-time-zones__time {
  font-variant-numeric: tabular-nums;
  grid-area: time;
}

.ek-shell-summary__links {
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")} ${designToken("spacing.md")};
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-shell-summary__link {
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("accent.strong")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  text-decoration: none;
}

.ek-shell-summary__link:hover {
  text-decoration: underline;
}

.ek-shell-summary__link:focus-visible {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-shell-tooltip {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.sm")};
  box-shadow: ${designToken("shadow.md")};
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-xs")};
  font-weight: ${designToken("typography.weight-medium")};
  padding: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
  position: fixed;
  transform: translateY(-50%);
  white-space: nowrap;
  z-index: 30;
}

.ek-shell-menu {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-shadow: ${designToken("shadow.md")};
  bottom: calc(100% + ${designToken("spacing.xs")});
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.2xs")};
  left: 0;
  margin: 0;
  max-width: min(20rem, calc(100vw - 2 * ${designToken("spacing.md")}));
  min-width: 12rem;
  padding: ${designToken("spacing.xs")};
  position: absolute;
  /* As wide as a name and email need, within the cap, rather than the width of the sidebar. */
  width: max-content;
  z-index: 20;
}

.ek-shell-menu__caption {
  color: ${designToken("text.muted")};
  font-size: ${designToken("typography.size-xs")};
  margin: 0;
  padding: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
}

.ek-shell-menu__item {
  justify-content: flex-start;
  width: 100%;
}

.ek-shell-menu__items {
  display: grid;
  gap: ${designToken("spacing.2xs")};
}

.ek-shell-menu__identity {
  border-bottom: ${designToken("border.width")} solid ${designToken("border.divider")};
  display: grid;
  gap: ${designToken("spacing.2xs")};
  min-width: 0;
  padding: ${designToken("spacing.xs")} ${designToken("spacing.sm")} ${designToken("spacing.sm")};
}

.ek-shell-menu__identity-name {
  color: ${designToken("text.primary")};
  font-weight: ${designToken("typography.weight-medium")};
  overflow-wrap: anywhere;
}

.ek-shell-menu__identity-email {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  overflow-wrap: anywhere;
}

.ek-shell-account-trigger__copy {
  display: grid;
  min-width: 0;
  text-align: start;
}

.ek-shell-choice-group {
  border: 0;
  margin: 0;
  min-width: 0;
  padding: 0;
}

.ek-shell-choice-group__legend {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-heading-3")};
  font-weight: ${designToken("typography.weight-bold")};
  padding: 0;
}

.ek-shell-choice-group__description {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: ${designToken("spacing.2xs")} 0 ${designToken("spacing.md")};
}

.ek-shell-choice-group__options {
  display: grid;
  gap: ${designToken("spacing.xs")};
}

/* One option of a radio group: the whole row is the label, so the whole row is the touch target.
   The chosen option is marked by the radio itself and by weight as well as by its background. */
.ek-shell-choice {
  align-items: flex-start;
  border: ${designToken("border.width")} solid ${designToken("border.control")};
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  color: ${designToken("text.primary")};
  cursor: pointer;
  display: flex;
  gap: ${designToken("spacing.md")};
  padding: ${designToken("spacing.sm")} ${designToken("spacing.md")};
}

.ek-shell-choice:hover {
  background: ${designToken("state.hover-background")};
}

.ek-shell-choice:has(.ek-shell-choice__input:focus-visible) {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-shell-choice[data-checked="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
}

/* The radio itself is @ekklesia/ui's shared indicator (ek-radio__input), larger here because the
   whole row is the target and the radio is its one visual anchor. */
.ek-shell-choice .ek-shell-choice__input {
  --ek-choice-size: 1.25rem;
  margin: 0.125rem 0 0;
}

/* The whole row carries the focus ring (above), so the radio inside it draws none of its own. */
.ek-shell-choice .ek-shell-choice__input:focus-visible {
  outline: none;
}

.ek-shell-choice__copy {
  display: grid;
  gap: ${designToken("spacing.2xs")};
  min-width: 0;
}

.ek-shell-choice__label {
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-shell-choice[data-checked="true"] .ek-shell-choice__label {
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-shell-choice__description {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

.ek-shell-choice[data-checked="true"] .ek-shell-choice__description {
  color: ${designToken("state.selected-foreground")};
}

.ek-shell-account-trigger__email {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-xs")};
}

/* The phone header (ADR 0064): the menu trigger and the open page's name, kept at the top while the
   page scrolls, below the status bar or notch (viewport-fit=cover). Not a desktop top bar: it
   holds nothing else. */
.ek-shell-mobile-bar {
  align-items: center;
  background: ${designToken("background.canvas")};
  border-bottom: ${designToken("border.width")} solid ${designToken("border.divider")};
  box-sizing: border-box;
  display: flex;
  gap: ${designToken("spacing.sm")};
  min-height: calc(${MOBILE_BAR_HEIGHT} + env(safe-area-inset-top, 0px));
  padding: calc(${designToken("spacing.xs")} + env(safe-area-inset-top, 0px))
    calc(${designToken("spacing.sm")} + env(safe-area-inset-right, 0px))
    ${designToken("spacing.xs")}
    calc(${designToken("spacing.sm")} + env(safe-area-inset-left, 0px));
  position: sticky;
  top: 0;
  z-index: ${designToken("layer.navigation")};
}

.ek-shell-mobile-bar__title {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-medium")};
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Something scrolled into view — a focused field, a fragment — lands below the header, not under it. */
html:has(.ek-shell-mobile-bar) {
  scroll-padding-top: calc(${MOBILE_BAR_HEIGHT} + env(safe-area-inset-top, 0px) + ${designToken("spacing.sm")});
}

.ek-shell-drawer-backdrop {
  background: ${designToken("background.overlay")};
  inset: 0;
  position: fixed;
  /* A drag on the backdrop moves nothing behind it; a pinch still zooms (ADR 0065). */
  touch-action: pinch-zoom;
  z-index: ${designToken("layer.modal")};
}

.ek-shell-drawer {
  background: ${designToken("background.canvas")};
  box-shadow: ${designToken("shadow.lg")};
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: ${designToken("spacing.md")};
  inset: 0 auto 0 0;
  max-width: 85vw;
  outline: none;
  padding: ${designToken("spacing.md")};
  padding-bottom: calc(${designToken("spacing.md")} + env(safe-area-inset-bottom, 0px));
  padding-left: calc(${designToken("spacing.md")} + env(safe-area-inset-left, 0px));
  padding-top: calc(${designToken("spacing.md")} + env(safe-area-inset-top, 0px));
  overscroll-behavior: contain;
  position: fixed;
  width: 20rem;
  z-index: calc(${designToken("layer.modal")} + 1);
}

/* The drawer's list scrolls by itself when it is taller than the screen, and reaching its end never
   scrolls, bounces, or refreshes the page behind it. */
.ek-shell-drawer .ek-shell-sidebar__scroll {
  overscroll-behavior: contain;
}


/* Roles & Access, an Account's access, roles, and Your access (ADR 0097 design §3–§6). Cards over
   tables (DESIGN.md §6.3); every long name, description, and label wraps rather than pushing a phone
   sideways; nothing is coloured that is not also said in words. */
.ek-shell-access-page {
  display: grid;
  gap: ${designToken("spacing.xl")};
  max-width: 64rem;
  min-width: 0;
}

.ek-shell-access-note {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-access-heading {
  align-items: center;
  display: inline-flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")};
  overflow-wrap: anywhere;
}

.ek-shell-access-details > summary {
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("accent.strong")};
  cursor: pointer;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  width: fit-content;
}

.ek-shell-access-details[open] > summary {
  margin-bottom: ${designToken("spacing.xs")};
}

.ek-shell-access-details__text {
  color: ${designToken("text.secondary")};
  font-family: ${designToken("typography.family-mono")};
  font-size: ${designToken("typography.size-xs")};
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.ek-shell-access-form {
  display: grid;
  gap: ${designToken("spacing.lg")};
  min-width: 0;
}

.ek-shell-access-form--page {
  max-width: 36rem;
}

.ek-shell-access-form--row {
  align-items: end;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto;
}

.ek-shell-access-find {
  align-items: end;
  display: grid;
  gap: ${designToken("spacing.sm")};
  grid-template-columns: minmax(0, 1fr) auto;
}

/* A group of choices in an access form is labelled like the form's other fields, not as a heading. */
.ek-shell-access-legend {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  margin-bottom: ${designToken("spacing.xs")};
  padding: 0;
}

/* A live region and what it follows, as one block: the region is always there to announce, and
   takes no space until it has something to say. */
.ek-shell-access-stack {
  display: grid;
}

.ek-shell-access-find__result {
  display: grid;
  gap: ${designToken("spacing.sm")};
}

.ek-shell-access-find__result:not(:empty) {
  margin-top: ${designToken("spacing.md")};
}

.ek-shell-access-where,
.ek-shell-access-ends,
.ek-shell-access-filter,
.ek-shell-access-picker__group {
  border: 0;
  display: grid;
  gap: ${designToken("spacing.sm")};
  margin: 0;
  min-width: 0;
  padding: 0;
}

.ek-shell-access-ends__options {
  display: grid;
  gap: ${designToken("spacing.xs")};
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
}

.ek-shell-access-ends__custom {
  display: grid;
  gap: ${designToken("spacing.sm")};
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
}

.ek-shell-access-filter {
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")};
}

.ek-shell-access-filter__legend {
  color: ${designToken("text.secondary")};
  float: left;
  font-size: ${designToken("typography.size-sm")};
  margin-inline-end: ${designToken("spacing.sm")};
  padding: ${designToken("spacing.xs")} 0;
}

.ek-shell-access-filter__option {
  align-items: center;
  border: ${designToken("border.width")} solid ${designToken("border.control")};
  border-radius: ${designToken("radius.pill")};
  cursor: pointer;
  display: inline-flex;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.xs")};
  min-height: ${designToken("control.height-sm")};
  padding: 0 ${designToken("spacing.md")};
}

.ek-shell-access-filter__option[data-checked="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-shell-access-filter__option:has(input:focus-visible) {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-shell-access-filter__option input:focus-visible {
  outline: none;
}

.ek-shell-access-cards,
.ek-shell-access-entries {
  display: grid;
  gap: ${designToken("spacing.sm")};
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-shell-access-card {
  align-items: center;
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")} ${designToken("spacing.md")};
  outline: none;
  padding: ${designToken("spacing.md")};
}

.ek-shell-access-card:focus-visible {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-shell-access-card--ended {
  border-style: dashed;
}

.ek-shell-access-card__copy {
  display: grid;
  flex: 1 1 14rem;
  gap: ${designToken("spacing.2xs")};
  min-width: 0;
}

/* Links in the access pages' own text: the accent colour, underlined, as in the rest of Settings. */
.ek-shell-access-link {
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("accent.strong")};
  font-weight: ${designToken("typography.weight-medium")};
  text-underline-offset: 0.15em;
}

/* A role's name, as its card's title: the title's own colour, underlined on hover. */
.ek-shell-access-card__link {
  border-radius: ${designToken("radius.sm")};
  color: inherit;
  text-decoration: none;
}

.ek-shell-access-card__link:hover {
  color: ${designToken("accent.strong")};
}

.ek-shell-access-card__title {
  align-items: center;
  color: ${designToken("text.primary")};
  display: flex;
  flex-wrap: wrap;
  font-weight: ${designToken("typography.weight-bold")};
  gap: ${designToken("spacing.sm")};
  overflow-wrap: anywhere;
}

.ek-shell-access-card__detail {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  overflow-wrap: anywhere;
}

.ek-shell-access-card__actions,
.ek-shell-access-tab__actions,
/* A filter and its option, side by side from the start of the row; the option sits level with the
   filter's input, not its label. */
.ek-shell-access-toolbar {
  align-items: end;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")} ${designToken("spacing.lg")};
}

.ek-shell-access-toolbar > :first-child {
  flex: 0 1 20rem;
}

.ek-shell-access-toolbar__option {
  align-items: center;
  display: flex;
  min-height: ${designToken("control.height-md")};
}

.ek-shell-access-tab,
.ek-shell-access-list,
.ek-shell-access-single,
.ek-shell-access-listing {
  display: grid;
  gap: ${designToken("spacing.md")};
  min-width: 0;
}

.ek-shell-access-single__title,
.ek-shell-access-coverage__title {
  font-size: ${designToken("typography.size-heading-3")};
  margin: 0;
}

.ek-shell-access-tabs .ek-tabs__list {
  overflow-x: auto;
  scrollbar-width: none;
}

.ek-shell-access-tabs .ek-tabs__panel {
  padding-top: ${designToken("spacing.lg")};
}

.ek-shell-access-ended > summary,
.ek-shell-access-ended[open] > summary {
  color: ${designToken("text.secondary")};
  cursor: pointer;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  margin-bottom: ${designToken("spacing.sm")};
}

.ek-shell-access-coverage {
  background: ${designToken("status.warning-background")};
  border: ${designToken("border.width")} solid ${designToken("status.warning-border")};
  border-radius: ${designToken("radius.md")};
  color: ${designToken("text.primary")};
  display: grid;
  gap: ${designToken("spacing.sm")};
  padding: ${designToken("spacing.lg")};
}

.ek-shell-access-coverage p {
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-access-owner {
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
}

.ek-shell-access-group {
  display: grid;
  gap: ${designToken("spacing.sm")};
}

.ek-shell-access-group__name,
.ek-shell-access-picker__module {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
  overflow-wrap: anywhere;
  padding: 0;
  text-transform: none;
}

.ek-shell-access-entry {
  border-bottom: ${designToken("border.width")} solid ${designToken("border.base")};
  display: grid;
  gap: ${designToken("spacing.2xs")};
  padding-bottom: ${designToken("spacing.sm")};
}

.ek-shell-access-entry__title {
  color: ${designToken("text.primary")};
  font-weight: ${designToken("typography.weight-medium")};
  overflow-wrap: anywhere;
}

.ek-shell-access-entry__lines {
  color: ${designToken("text.secondary")};
  display: grid;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.2xs")};
  list-style: none;
  margin: 0;
  overflow-wrap: anywhere;
  padding: 0;
}

.ek-shell-access-answer {
  display: grid;
  gap: ${designToken("spacing.xs")};
}

.ek-shell-access-answer:not(:empty) {
  margin-top: ${designToken("spacing.md")};
}

.ek-shell-access-answer__verdict {
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
}

.ek-shell-access-summary {
  background: ${designToken("background.inset")};
  border-radius: ${designToken("radius.md")};
  display: grid;
  gap: ${designToken("spacing.xs")};
  padding: ${designToken("spacing.md")};
}

.ek-shell-access-summary__line {
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-access-picker {
  display: grid;
  gap: ${designToken("spacing.sm")};
  min-width: 0;
}

.ek-shell-access-picker__list {
  display: grid;
  gap: ${designToken("spacing.md")};
  max-height: 22rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.ek-shell-access-empty {
  display: grid;
  gap: ${designToken("spacing.sm")};
  justify-items: start;
}

.ek-shell-access-empty p {
  color: ${designToken("text.secondary")};
  margin: 0;
}

.ek-shell-access-role {
  display: grid;
  gap: ${designToken("spacing.lg")};
}

.ek-shell-access-role__main,
.ek-shell-access-role__side {
  display: grid;
  gap: ${designToken("spacing.lg")};
  min-width: 0;
}

/* Long dialogs scroll inside themselves, never past the screen. */
/* As tall as its content, within the window, scrolling inside when it must: on a phone too. */
.ek-shell-access-dialog {
  align-content: start;
  max-height: calc(100dvh - 2 * ${designToken("spacing.lg")});
  max-width: 36rem;
  overflow-y: auto;
}

/* Desktop: a role's permissions beside where it applies and archiving. */
@media (min-width: 80em) {
  .ek-shell-access-role {
    align-items: start;
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  }
}

/* Accounts (ADR 0097 design §3.2, §3.3): the search beside the status filter, wrapping on phones. */
.ek-shell-accounts-toolbar {
  align-items: end;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")} ${designToken("spacing.lg")};
}

.ek-shell-accounts-toolbar > form {
  flex: 1 1 22rem;
  min-width: 0;
}

.ek-shell-accounts-toolbar > :last-child {
  flex: 0 1 12rem;
  min-width: 10rem;
}

/* A status area with nothing to show takes no row of the page's grid, so it leaves no gap. It still
   holds its empty, visually hidden status notice, so a warning written there later is announced
   (#272). */
.ek-shell-accounts-live--idle {
  position: absolute;
}

/* What the list shows: the submitted search and the status filter, each removable, and Clear. */
.ek-shell-accounts-filters {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
}

.ek-shell-accounts-chip {
  align-items: center;
  background: ${designToken("state.selected-background")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.pill")};
  color: ${designToken("state.selected-foreground")};
  display: inline-flex;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.2xs")};
  max-width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  padding-inline: ${designToken("spacing.sm")} ${designToken("spacing.2xs")};
}

.ek-shell-accounts-chip > span {
  min-width: 0;
}

.ek-shell-accounts-action {
  margin-top: ${designToken("spacing.sm")};
}

/* An Account identifier shown safely (ADR 0099 decision 7): left to right and isolated, each hidden
   character as its code point in a marked box. What is shown is never copied by hand: Copy copies
   the exact identifier. */
.ek-shell-visible-id {
  direction: ltr;
  unicode-bidi: isolate;
}

.ek-shell-hidden-character {
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-xs")};
  margin-inline: 1px;
  padding-inline: 2px;
  white-space: nowrap;
}

.ek-shell-account-id-value {
  display: inline-block;
  user-select: none;
}

.ek-shell-account-link-actions {
  margin-top: ${designToken("spacing.md")};
}

@media (forced-colors: active) {
  .ek-shell-hidden-character {
    border-color: CanvasText;
  }
}

/* About this Account: a label beside each fact, stacked on phones. */
.ek-shell-account-facts {
  display: grid;
  gap: ${designToken("spacing.sm")};
  margin: 0 0 ${designToken("spacing.md")};
}

.ek-shell-account-facts > div {
  display: grid;
  gap: ${designToken("spacing.2xs")} ${designToken("spacing.md")};
  grid-template-columns: minmax(8rem, 12rem) minmax(0, 1fr);
}

.ek-shell-account-facts dt {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

.ek-shell-account-facts dd {
  color: ${designToken("text.primary")};
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-accounts-status,
.ek-shell-accounts-command {
  display: grid;
  gap: ${designToken("spacing.sm")};
  min-width: 0;
}

.ek-shell-accounts-status p,
.ek-shell-accounts-command p {
  margin: 0;
  overflow-wrap: anywhere;
}

/* The instructions behind the Status panel's disclosure (design §3.3): consequences, then the
   command, opened on demand. */
.ek-shell-accounts-instructions__body {
  display: grid;
  gap: ${designToken("spacing.sm")};
  margin-top: ${designToken("spacing.sm")};
  min-width: 0;
}

.ek-shell-accounts-status__list {
  display: grid;
  gap: ${designToken("spacing.xs")};
  margin: 0;
  padding-inline-start: ${designToken("spacing.lg")};
}

/* "Open the review" beside a catalog entry that waits for review, for a viewer who may review it;
   empty, and taking no room, for anyone else. */
.ek-shell-choice__review {
  margin: 0;
  padding-inline-start: ${designToken("spacing.xl")};
}

.ek-shell-choice__review:empty {
  display: none;
}

/* Permission review (ADR 0097 design §3.14, task 19d). A change, a declaration's fields, and the
   counts are label-and-value rows that stack on a phone; nothing is told apart by colour alone. */
.ek-shell-review-changes {
  display: grid;
  gap: ${designToken("spacing.xs")};
  margin: 0;
  min-width: 0;
}

.ek-shell-review-change {
  display: grid;
  gap: ${designToken("spacing.2xs")} ${designToken("spacing.md")};
  grid-template-columns: minmax(8rem, 12rem) minmax(0, 1fr);
  min-width: 0;
}

.ek-shell-review-change dt {
  color: ${designToken("text.secondary")};
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-shell-review-change dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* A comparison inside a value (both descriptions, under "Show both") stacks its label above its
   text, so a narrow value column never squeezes the text into one word per line. */
.ek-shell-review-change dd .ek-shell-review-change,
.ek-shell-review-changes--notice .ek-shell-review-change {
  grid-template-columns: minmax(0, 1fr);
}

/* The review list's one explanation of each kind present: a badge and a line, compact. */
.ek-shell-review-legend {
  color: ${designToken("text.secondary")};
  display: grid;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.xs")};
  margin: 0;
}

.ek-shell-review-legend__row {
  align-items: baseline;
  display: grid;
  gap: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
  grid-template-columns: max-content minmax(0, 1fr);
}

.ek-shell-review-legend__row dt,
.ek-shell-review-legend__row dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

@media (max-width: 47.999em) {
  .ek-shell-review-legend__row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ek-shell-review-list,
.ek-shell-review-actions {
  display: grid;
  gap: ${designToken("spacing.xs")};
  margin: 0;
  overflow-wrap: anywhere;
  padding-inline-start: ${designToken("spacing.lg")};
}

.ek-shell-review-actions {
  gap: ${designToken("spacing.md")};
}

.ek-shell-review-action {
  display: grid;
  gap: ${designToken("spacing.xs")};
  min-width: 0;
}

.ek-shell-review-action p {
  margin: 0;
}

.ek-shell-review-compare {
  display: grid;
  gap: ${designToken("spacing.lg")};
  margin-top: ${designToken("spacing.sm")};
  min-width: 0;
}

.ek-shell-review-declaration {
  display: grid;
  gap: ${designToken("spacing.xs")};
  min-width: 0;
}

@media (max-width: 47.999em) {
  .ek-shell-review-change {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* A page's content and how far it reaches (ShellPage). Aligned to the start of the page region at
   every width, so a page's title is where the last page's was. */
.ek-shell-page {
  align-content: start;
  display: grid;
  gap: ${designToken("spacing.xl")};
  min-width: 0;
}

.ek-shell-page[data-page-width="form"] {
  max-width: 56rem;
}

/* How a change that saves itself went (SaveStatus), beneath it, like a field's hint. The line keeps
   its height when it is empty, so nothing below it moves as its words come and go, and its buttons
   are text-sized to fit it: 24px, the pointer target WCAG 2.2 asks for, and the small control's
   height wherever the pointer is a finger. */
.ek-shell-save-status {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: flex;
  flex-wrap: wrap;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
  min-height: ${SAVE_STATUS_HEIGHT};
}

/* Undo, Retry and Remove are words in the line, the same size as the words beside them. */
.ek-shell-save-status .ek-button {
  font-size: inherit;
  height: ${SAVE_STATUS_HEIGHT};
  padding-inline: ${designToken("spacing.xs")};
}

.ek-shell-save-status .ek-button:first-child {
  margin-inline-start: calc(-1 * ${designToken("spacing.xs")});
}

/* A finger gets the small control's height; the line itself stays as it is, so it doesn't grow on a
   touch screen, and the button reaches past it into the space around it. */
@media (pointer: coarse) {
  .ek-shell-save-status .ek-button {
    height: ${designToken("control.height-sm")};
    margin-block: calc((${SAVE_STATUS_HEIGHT} - ${designToken("control.height-sm")}) / 2);
  }
}

.ek-shell-save-status__saved {
  align-items: center;
  display: inline-flex;
  gap: ${designToken("spacing.xs")};
}

.ek-shell-save-status__saved > svg {
  color: ${designToken("text.success")};
}

.ek-shell-save-status__failed {
  color: ${designToken("text.danger")};
}

.ek-shell-save-status__failed strong {
  font-weight: ${designToken("typography.weight-bold")};
}

/* Settings → Branding (ADR 0102 §9, ADR 0129, ADR 0134): a panel for the name, which heads the
   page's settings, and a panel for the logo, a little rounder than a plain panel. */
.ek-shell-branding-panel {
  border-color: ${designToken("border.divider")};
  border-radius: calc(${designToken("radius.lg")} * 1.5);
  min-width: 0;
}

.ek-shell-root[data-layout="compact"] .ek-shell-branding-panel {
  padding: ${designToken("spacing.lg")};
}

/* The name's status keeps its line beside the name; where it wraps beneath it, that line is most
   of the panel's lower edge, so the panel adds only a little to it. */
.ek-shell-branding-name {
  container-type: inline-size;
  padding-block: ${designToken("spacing.lg")};
}

@container (max-width: 30rem) {
  .ek-shell-name-form {
    margin-bottom: calc(-1 * ${designToken("spacing.sm")});
  }
}

/* The name: its status beside it where there is room, beneath it where there isn't. */
.ek-shell-name-form {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.2xs")} ${designToken("spacing.md")};
  min-width: 0;
}

.ek-shell-name-field {
  flex: 0 1 auto;
  min-width: 0;
}

/* Edited, the name's field keeps one width: the row's, beside the status where there is room. It
   never grows key by key, so the browser never scrolls the words out of view as they are typed. */
.ek-shell-name-field:focus-within {
  flex: 1 1 min(100%, 20rem);
}

.ek-shell-name-field .ek-field__label {
  block-size: 1px;
  clip-path: inset(50%);
  inline-size: 1px;
  overflow: hidden;
  position: absolute;
  white-space: nowrap;
}

/* The name in large type, edited where it is shown: no box until the pointer is on it (a faint
   one) or it has focus (the accent ring). A sizer holds the same words unseen, so the field is as
   wide as its name and the pencil follows it. */
.ek-shell-name-edit {
  align-items: center;
  border: ${designToken("border.width")} solid transparent;
  border-radius: ${designToken("radius.lg")};
  box-sizing: border-box;
  cursor: text;
  display: inline-grid;
  font-size: ${designToken("typography.size-heading-1")};
  font-weight: ${designToken("typography.weight-bold")};
  gap: ${designToken("spacing.sm")};
  grid-template-columns: minmax(0, auto) auto;
  line-height: ${designToken("typography.line-height-tight")};
  margin-inline-start: calc(-1 * ${designToken("spacing.md")});
  max-width: calc(100% + ${designToken("spacing.md")});
  padding: ${designToken("spacing.xs")} ${designToken("spacing.md")};
  transition:
    background-color ${designToken("motion.duration-short")} ease,
    border-color ${designToken("motion.duration-short")} ease;
}

.ek-shell-name-edit::after {
  content: attr(data-value);
  grid-column: 1;
  grid-row: 1;
  overflow: hidden;
  visibility: hidden;
  white-space: pre;
}

.ek-shell-name-edit:hover {
  background: ${designToken("state.hover-background")};
}

.ek-shell-name-edit:focus-within {
  background: ${designToken("background.canvas")};
  border-color: ${designToken("accent.strong")};
  box-shadow: 0 0 0 3px ${designToken("accent.subtle")};
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  width: calc(100% + ${designToken("spacing.md")});
}

.ek-shell-name-edit:focus-within::after {
  content: none;
}

.ek-shell-name-edit .ek-shell-name-edit__input {
  background: transparent;
  border: 0;
  border-radius: ${designToken("radius.none")};
  box-shadow: none;
  color: inherit;
  font: inherit;
  grid-column: 1;
  grid-row: 1;
  height: auto;
  min-width: 1ch;
  outline: none;
  padding: 0;
  text-overflow: ellipsis;
  width: 100%;
}

.ek-shell-name-edit__input::placeholder {
  color: ${designToken("text.muted")};
}

.ek-shell-name-edit__pencil {
  color: ${designToken("text.muted")};
  display: flex;
  grid-column: 2;
  grid-row: 1;
}

.ek-shell-name-edit:focus-within .ek-shell-name-edit__pencil {
  display: none;
}

.ek-shell-root[data-layout="compact"] .ek-shell-name-edit {
  font-size: ${designToken("typography.size-heading-2")};
}

/* The logo: a raised tile with the logo centred in it, and the tile's status beneath. */
.ek-shell-logos {
  display: grid;
  gap: ${designToken("spacing.sm")};
  justify-items: start;
  min-width: 0;
}

.ek-shell-logos .ek-inline-notice {
  justify-self: stretch;
}

/* The logo's status line is the panel's lower edge, so the panel adds only a little to it. */
.ek-shell-logos > .ek-shell-save-status:last-child {
  margin-bottom: calc(-1 * ${designToken("spacing.sm")});
}

.ek-shell-logo-tile {
  align-items: center;
  background: ${designToken("background.canvas")};
  border: 2px solid transparent;
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.md")};
  box-sizing: border-box;
  display: flex;
  height: ${LOGO_TILE_HEIGHT};
  justify-content: center;
  max-width: 100%;
  padding: ${designToken("spacing.lg")};
  position: relative;
  transition:
    background-color ${designToken("motion.duration-short")} ease,
    border-color ${designToken("motion.duration-short")} ease;
  width: calc(${LOGO_TILE_HEIGHT} * 2);
}

.ek-shell-logo-tile[data-dragging="true"] {
  background: ${designToken("state.selected-background")};
  border-color: ${designToken("accent.strong")};
  border-style: dashed;
}

.ek-shell-logo-tile__image {
  display: block;
  max-height: 100%;
  max-width: 100%;
  object-fit: contain;
}

.ek-shell-logo-tile[data-dragging="true"] .ek-shell-logo-tile__image,
.ek-shell-logo-tile[data-busy="true"] .ek-shell-logo-tile__image {
  opacity: ${designToken("state.disabled-opacity")};
}

/* An empty tile is one button: the whole tile, an add-image glyph at its centre. */
.ek-shell-logo-tile:not([data-has-logo]) {
  background: transparent;
  border: 1.5px dashed ${designToken("border.control")};
  box-shadow: none;
  padding: 0;
}

.ek-shell-logo-tile:not([data-has-logo])[data-dragging="true"] {
  background: ${designToken("state.selected-background")};
  border: 2px dashed ${designToken("accent.strong")};
}

.ek-shell-logo-tile__empty {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: inherit;
  color: ${designToken("text.muted")};
  cursor: pointer;
  display: flex;
  height: 100%;
  justify-content: center;
  width: 100%;
}

.ek-shell-logo-tile__empty:hover {
  background: ${designToken("state.hover-background")};
  color: ${designToken("text.secondary")};
}

.ek-shell-logo-tile[data-dragging="true"] .ek-shell-logo-tile__empty {
  color: ${designToken("accent.strong")};
}

.ek-shell-logo-tile__empty[aria-disabled="true"] {
  cursor: default;
  opacity: ${designToken("state.disabled-opacity")};
}

/* Upload and remove float in the tile's corner, over the logo, which never moves for them. With a
   mouse they show while the pointer is on the tile or focus is in it; without hover, always. */
.ek-shell-logo-tile__actions {
  display: flex;
  gap: ${designToken("spacing.xs")};
  inset-block-start: ${designToken("spacing.xs")};
  inset-inline-end: ${designToken("spacing.xs")};
  opacity: 0;
  position: absolute;
  transition: opacity ${designToken("motion.duration-short")} ease;
}

.ek-shell-logo-tile:hover .ek-shell-logo-tile__actions,
.ek-shell-logo-tile:focus-within .ek-shell-logo-tile__actions {
  opacity: 1;
}

@media (hover: none) {
  .ek-shell-logo-tile__actions {
    opacity: 1;
  }
}

.ek-shell-logo-tile[data-dragging="true"] .ek-shell-logo-tile__actions {
  opacity: 0;
}

.ek-shell-logo-tile__action.ek-button {
  background: ${designToken("background.surface")};
  border-color: ${designToken("border.base")};
  border-radius: ${designToken("radius.pill")};
  box-shadow: ${designToken("shadow.sm")};
  color: ${designToken("text.secondary")};
}

.ek-shell-logo-tile__action[data-tone="danger"] {
  color: ${designToken("text.danger")};
}

.ek-shell-logo-tile__action[aria-disabled="true"] {
  cursor: default;
  opacity: ${designToken("state.disabled-opacity")};
}

/* The upload dialog (UploadDialog): its title, a close button in the corner, and one place to drop
   a file or choose one, with which files it takes in small type at the end. */
.ek-shell-upload-dialog {
  max-width: 26rem;
  position: relative;
}

.ek-shell-module-dialog:has(> .ek-shell-module-dialog__close) .ek-dialog__title,
.ek-shell-upload-dialog .ek-dialog__title {
  padding-inline-end: ${designToken("control.height-md")};
}

.ek-shell-module-dialog__close,
.ek-shell-upload-dialog__close {
  inset-block-start: ${designToken("spacing.lg")};
  inset-inline-end: ${designToken("spacing.lg")};
  position: absolute;
}

.ek-shell-upload-dialog__drop {
  align-items: center;
  background: ${designToken("background.inset")};
  border: 1.5px dashed ${designToken("border.control")};
  border-radius: ${designToken("radius.lg")};
  color: ${designToken("text.muted")};
  display: flex;
  flex-direction: column;
  gap: ${designToken("spacing.sm")};
  padding: ${designToken("spacing.xl")} ${designToken("spacing.lg")};
  text-align: center;
  transition:
    background-color ${designToken("motion.duration-short")} ease,
    border-color ${designToken("motion.duration-short")} ease;
}

.ek-shell-upload-dialog__drop[data-dragging="true"] {
  background: ${designToken("state.selected-background")};
  border: 2px dashed ${designToken("accent.strong")};
  color: ${designToken("accent.strong")};
}

.ek-shell-upload-dialog__lead {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-shell-upload-dialog__or,
.ek-shell-upload-dialog__rules {
  font-size: ${designToken("typography.size-xs")};
}

.ek-shell-upload-dialog__rules {
  margin-top: ${designToken("spacing.xs")};
}

/* Nothing to drag with on a touch screen: the dialog offers only the button. */
@media (hover: none) {
  .ek-shell-upload-dialog__pointer {
    display: none;
  }
}

/* Discover and Installed (ADR 0143): a card for each module there is to add, a row for each that is
   there, and the window a change goes through. */
.ek-shell-modules {
  /* As wide as the page, never as wide as the cards could be. */
  grid-template-columns: minmax(0, 1fr);
}

.ek-shell-modules:focus {
  outline: none;
}

.ek-shell-module-grid,
.ek-shell-module-list {
  list-style: none;
  margin: 0;
  max-width: 60rem;
  padding: 0;
}

.ek-shell-module-grid {
  display: grid;
  gap: ${designToken("spacing.lg")};
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
}

.ek-shell-module-card,
.ek-shell-module-list {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
  box-sizing: border-box;
}

.ek-shell-module-card {
  display: grid;
  gap: ${designToken("spacing.lg")};
  grid-template-rows: auto 1fr auto;
  min-width: 0;
  padding: ${designToken("spacing.lg")};
}

.ek-shell-module-card h2,
.ek-shell-module-row h2 {
  font-size: ${designToken("typography.size-lg")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-module-card p {
  color: ${designToken("text.secondary")};
  margin: ${designToken("spacing.xs")} 0 0;
  overflow-wrap: anywhere;
}

.ek-shell-module-card__copy {
  min-width: 0;
}

.ek-shell-module-card__end {
  align-items: center;
  display: flex;
  min-height: ${designToken("control.height-lg")};
}

.ek-shell-module-tile {
  background: ${designToken("accent.subtle")};
  border-radius: ${designToken("radius.lg")};
  color: ${designToken("accent.strong")};
  display: grid;
  flex: none;
  height: ${designToken("control.height-lg")};
  place-items: center;
  width: ${designToken("control.height-lg")};
}

.ek-shell-module-state {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: inline-flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.sm")};
}

.ek-shell-module-state[data-state="saved"] svg {
  color: ${designToken("text.success")};
}

.ek-shell-module-state[data-state="busy"] svg,
.ek-shell-away__line[data-kind="away"] > svg {
  /* Turns as the loading sign does; not at all when motion is reduced. */
  animation: ek-spin calc(${designToken("motion.duration-ambient")} * 0.625) linear infinite;
  color: ${designToken("accent.strong")};
}

.ek-shell-module-row {
  align-items: center;
  display: flex;
  gap: ${designToken("spacing.lg")};
  padding: ${designToken("spacing.md")} ${designToken("spacing.lg")};
}

.ek-shell-module-row + .ek-shell-module-row {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
}

.ek-shell-module-row h2 {
  font-size: ${designToken("typography.size-md")};
}

.ek-shell-module-row__copy {
  align-items: center;
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")} ${designToken("spacing.md")};
  min-width: 0;
}

.ek-shell-module-look {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: flex;
  flex-wrap: wrap;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
  margin: 0;
}

.ek-shell-root[data-layout="compact"] .ek-shell-module-card {
  gap: ${designToken("spacing.md")} ${designToken("spacing.lg")};
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: auto;
}

/* Room for a whole name beside Update. */
.ek-shell-root[data-layout="compact"] .ek-shell-module-row {
  gap: ${designToken("spacing.sm")};
  padding-inline: ${designToken("spacing.md")};
}

.ek-shell-root[data-layout="compact"] .ek-shell-module-row__copy {
  padding-left: ${designToken("spacing.xs")};
}

.ek-shell-root[data-layout="compact"] .ek-shell-module-card__end {
  grid-column: 2;
  min-height: 0;
}

.ek-shell-root[data-layout="compact"] .ek-shell-module-card__end .ek-button,
.ek-shell-root[data-layout="compact"] .ek-shell-module-dialog .ek-dialog__actions .ek-button {
  height: ${designToken("control.height-lg")};
}

.ek-shell-action-menu__list .ek-shell-menu__item[data-danger] {
  color: ${designToken("text.danger")};
}

.ek-shell-module-dialog {
  max-width: 29rem;
  position: relative;
}

.ek-shell-module-dialog .ek-dialog__description {
  font-size: inherit;
}

.ek-shell-module-dialog .ek-dialog__actions {
  flex-wrap: wrap;
}

.ek-shell-module-news {
  align-items: center;
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("accent.strong")};
  display: inline-flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.xs")};
  text-decoration: none;
  width: fit-content;
}

.ek-shell-module-news:hover {
  text-decoration: underline;
}

.ek-shell-module-can h3 {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  margin: 0 0 ${designToken("spacing.sm")};
}

.ek-shell-module-can ul {
  display: grid;
  gap: ${designToken("spacing.md")};
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-shell-module-can li,
.ek-shell-module-note {
  align-items: flex-start;
  display: flex;
  gap: ${designToken("spacing.md")};
}

.ek-shell-module-can li {
  font-weight: ${designToken("typography.weight-medium")};
}

/* What a service outside is for, beneath its name. */
.ek-shell-module-can small {
  color: ${designToken("text.secondary")};
  display: block;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-regular")};
}

.ek-shell-module-can svg {
  color: ${designToken("accent.strong")};
  flex: none;
}

.ek-shell-module-note {
  color: ${designToken("text.secondary")};
  gap: ${designToken("spacing.sm")};
  margin: 0;
}

.ek-shell-module-note svg {
  flex: none;
  margin-top: ${designToken("spacing.2xs")};
}

.ek-shell-module-details {
  color: ${designToken("text.secondary")};
}

.ek-shell-module-details > summary {
  align-items: center;
  border-radius: ${designToken("radius.sm")};
  cursor: pointer;
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.xs")};
  list-style: none;
  width: fit-content;
}

.ek-shell-module-details > summary::-webkit-details-marker {
  display: none;
}

.ek-shell-module-details[open] > summary svg {
  transform: rotate(90deg);
}

.ek-shell-module-details dl {
  display: grid;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.sm")};
  margin: ${designToken("spacing.sm")} 0 0;
}

.ek-shell-module-details dd {
  color: ${designToken("text.primary")};
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-module-progress {
  background: ${designToken("accent.subtle")};
  border-radius: ${designToken("radius.pill")};
  height: ${designToken("spacing.sm")};
  overflow: hidden;
}

.ek-shell-module-progress > span {
  background: ${designToken("accent.strong")};
  border-radius: inherit;
  display: block;
  height: 100%;
  transform-origin: left;
  transition: transform ${designToken("motion.duration-ambient")} ease;
}

.ek-shell-module-step {
  color: ${designToken("text.secondary")};
  margin: 0;
}

/* The newer version of the platform there is (ADR 0152): one card across Settings → System. */
.ek-shell-update {
  align-items: center;
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
  box-sizing: border-box;
  display: flex;
  gap: ${designToken("spacing.lg")};
  padding: ${designToken("spacing.lg")};
}

.ek-shell-update__copy {
  flex: 1;
  min-width: 0;
}

.ek-shell-update h2 {
  font-size: ${designToken("typography.size-lg")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-update p {
  color: ${designToken("text.secondary")};
  margin: ${designToken("spacing.2xs")} 0 0;
}

.ek-shell-update p:empty {
  margin: 0;
}

.ek-shell-update[data-attention] .ek-shell-module-tile {
  background: ${designToken("status.warning-background")};
  color: ${designToken("text.warning")};
}

/* On a phone the button goes beneath, as wide as the card. */
.ek-shell-root[data-layout="compact"] .ek-shell-update {
  flex-wrap: wrap;
}

.ek-shell-root[data-layout="compact"] .ek-shell-update__copy {
  flex-basis: calc(100% - ${designToken("control.height-lg")} - ${designToken("spacing.lg")});
}

.ek-shell-root[data-layout="compact"] .ek-shell-update > .ek-button {
  height: ${designToken("control.height-lg")};
  width: 100%;
}

.ek-shell-update-zone {
  display: grid;
  gap: ${designToken("spacing.xs")};
}

.ek-shell-update-zone > span {
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-shell-update-zone__pick {
  align-items: center;
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.control")};
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  color: ${designToken("text.primary")};
  cursor: pointer;
  display: flex;
  font: inherit;
  justify-content: space-between;
  min-height: ${designToken("control.height-lg")};
  padding: 0 ${designToken("spacing.md")};
  text-align: start;
  width: 100%;
}

.ek-shell-update-zone__pick svg {
  transform: rotate(90deg);
}

.ek-shell-update-all {
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  list-style: none;
  margin: 0;
  padding: 0 ${designToken("spacing.md")};
}

.ek-shell-update-all li {
  align-items: center;
  display: grid;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.md")};
  grid-template-columns: 1.5rem minmax(0, 1fr) auto;
  padding-block: ${designToken("spacing.md")};
}

.ek-shell-update-all li + li {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
}

.ek-shell-update-all svg {
  color: ${designToken("accent.strong")};
}

.ek-shell-update-all small {
  align-items: center;
  display: flex;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-regular")};
  gap: ${designToken("spacing.sm")};
  grid-column: 2 / -1;
  margin-top: calc(-1 * ${designToken("spacing.xs")});
}

.ek-shell-update-only {
  margin-inline-end: auto;
}

.ek-shell-update-history {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-shell-update-history li {
  align-items: center;
  display: grid;
  gap: ${designToken("spacing.md")};
  grid-template-columns: 3.5rem minmax(0, 1fr) auto;
  padding-block: ${designToken("spacing.md")};
}

.ek-shell-update-history li + li {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
}

.ek-shell-update-history strong {
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-shell-update-history small {
  color: ${designToken("text.secondary")};
  display: block;
  font-size: ${designToken("typography.size-sm")};
}

.ek-shell-update-foot {
  align-items: center;
  color: ${designToken("text.secondary")};
  display: flex;
  flex-wrap: wrap;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
}

.ek-shell-update-foot p {
  margin: 0;
}

/* Links in how they look: no more than a word each. */
.ek-shell-update-foot .ek-button:not(:disabled) {
  color: ${designToken("accent.strong")};
}

.ek-shell-update-foot__history {
  /* Its word ends where the cards above it do. */
  margin-inline: auto calc(-1 * ${designToken("spacing.md")});
}

/* The server is starting again: a strip at the foot of the window, over the page and under any
   window that is open. */
.ek-shell-away {
  bottom: calc(${designToken("spacing.lg")} + env(safe-area-inset-bottom, 0px));
  display: flex;
  font-family: ${designToken("typography.family-sans")};
  justify-content: center;
  left: ${designToken("spacing.lg")};
  pointer-events: none;
  position: fixed;
  right: ${designToken("spacing.lg")};
  z-index: ${designToken("layer.popover")};
}

.ek-shell-away__line {
  align-items: center;
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.lg")};
  color: ${designToken("text.primary")};
  display: flex;
  gap: ${designToken("spacing.md")};
  max-width: 28rem;
  padding: ${designToken("spacing.md")} ${designToken("spacing.lg")};
  pointer-events: auto;
}

.ek-shell-away__line > svg {
  color: ${designToken("accent.strong")};
  flex: none;
}

.ek-shell-away__line > p {
  flex: 1;
  font-weight: ${designToken("typography.weight-medium")};
  margin: 0;
  text-wrap: balance;
}

.ek-shell-away__line small {
  color: ${designToken("text.secondary")};
  display: block;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-regular")};
  margin-top: ${designToken("spacing.2xs")};
}

.ek-shell-root[data-layout="compact"] ~ .ek-shell-away > .ek-shell-away__line {
  flex: 1;
}

/* What stands at the foot of a page can still be scrolled clear of the line above it. */
.ek-shell-root:has(~ .ek-shell-away > .ek-shell-away__line) .ek-shell-main {
  padding-bottom: calc(6rem + env(safe-area-inset-bottom, 0px));
}

/* What the top of the sidebar shows (SidebarChoiceSection, ADR 0134): one picture of the sidebar on
   an accent stage, with the choices beside it. The picture rises from the stage's lower edge, as the
   sidebar rises from the bottom of the window. Where the stage is narrow, the choices go beneath it,
   off the stage. The stage is a grid: its backdrop is one more item in it, spanning the picture and,
   where there is room, the choices too. */
.ek-shell-sidebar-choice {
  display: grid;
  gap: ${designToken("spacing.lg")};
  min-width: 0;
  container-type: inline-size;
}

.ek-shell-sidebar-stage {
  display: grid;
  grid-template-areas:
    ". . . . ."
    ". picture . choices .";
  grid-template-columns:
    ${designToken("spacing.lg")} minmax(0, 18.75rem) ${designToken("spacing.xl")} minmax(0, 1fr)
    ${designToken("spacing.xl")};
  grid-template-rows: ${designToken("spacing.xl")} auto;
  min-width: 0;
}

.ek-shell-sidebar-stage__backdrop {
  background: ${designToken("state.selected-background")};
  border-radius: calc(${designToken("radius.lg")} * 1.5);
  grid-column: 1 / -1;
  grid-row: 1 / -1;
}

.ek-shell-sidebar-stage__picture {
  align-self: end;
  background: ${designToken("background.canvas")};
  border-radius: ${designToken("radius.lg")} ${designToken("radius.lg")} 0 0;
  box-shadow: ${designToken("shadow.md")};
  display: flex;
  grid-area: picture;
  min-width: 0;
}

.ek-shell-sidebar-stage__choices {
  align-self: center;
  display: grid;
  gap: ${designToken("spacing.sm")};
  grid-area: choices;
  min-width: 0;
  padding-block: ${designToken("spacing.md")} ${designToken("spacing.xl")};
}

.ek-shell-sidebar-stage__note {
  color: ${designToken("text.muted")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
}

@container (max-width: 36rem) {
  .ek-shell-sidebar-stage {
    grid-template-areas:
      ". . ."
      ". picture ."
      ". . ."
      "choices choices choices";
    grid-template-columns: ${designToken("spacing.lg")} minmax(0, 1fr) ${designToken("spacing.lg")};
    grid-template-rows: ${designToken("spacing.lg")} auto ${designToken("spacing.lg")} auto;
  }

  .ek-shell-sidebar-stage__backdrop {
    grid-row: 1 / 3;
  }

  .ek-shell-sidebar-stage__choices {
    padding-block: 0;
  }
}

/* The choices as pills (PillChoiceGroup), two to a row; an odd last one takes the whole row. */
.ek-shell-pill-choices__options {
  display: grid;
  gap: ${designToken("spacing.sm")};
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.ek-shell-pill-choice {
  align-items: center;
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.pill")};
  box-sizing: border-box;
  color: ${designToken("text.primary")};
  cursor: pointer;
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.xs")};
  justify-content: center;
  min-height: ${designToken("control.height-lg")};
  min-width: 0;
  padding-inline: ${designToken("spacing.md")};
  text-align: center;
  transition:
    background-color ${designToken("motion.duration-short")} ease,
    border-color ${designToken("motion.duration-short")} ease;
}

.ek-shell-pill-choice:last-child:nth-child(odd) {
  grid-column: 1 / -1;
}

.ek-shell-pill-choice:hover {
  border-color: ${designToken("border.strong")};
}

.ek-shell-pill-choice[data-checked="true"] {
  background: ${designToken("accent.strong")};
  border-color: ${designToken("accent.strong")};
  color: ${designToken("accent.foreground")};
}

.ek-shell-pill-choice:has(.ek-shell-pill-choice__input:focus-visible) {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

/* Two of them as one control, in a window. */
.ek-shell-pill-choices--segments .ek-shell-pill-choices__options {
  background: ${designToken("background.inset")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  gap: 0;
  padding: ${designToken("spacing.2xs")};
}

.ek-shell-pill-choices--segments .ek-shell-pill-choice {
  background: transparent;
  border: 1.5px solid transparent;
  border-radius: ${designToken("radius.md")};
  color: ${designToken("text.secondary")};
}

.ek-shell-pill-choices--segments .ek-shell-pill-choice[data-checked="true"] {
  background: ${designToken("state.selected-background")};
  border-color: ${designToken("accent.strong")};
  color: ${designToken("accent.strong")};
}

.ek-shell-choice-group:disabled .ek-shell-pill-choice {
  cursor: default;
  opacity: ${designToken("state.disabled-opacity")};
}

.ek-shell-pill-choice__label {
  min-width: 0;
  overflow-wrap: anywhere;
}

@media (forced-colors: active) {
  .ek-shell-pill-choice[data-checked="true"] {
    outline: 2px solid Highlight;
  }
}

/* The sidebar's picture (SidebarPreview): the identity card, and the navigation's first rows as
   the sidebar draws them, Overview marked as the page shown. Hidden has no card, and no room is kept
   for one: the rows start at the top. */
.ek-shell-sidebar-preview {
  box-sizing: border-box;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: ${designToken("spacing.md")};
  min-width: 0;
  padding: ${designToken("spacing.md")} ${designToken("spacing.md")} ${designToken("spacing.sm")};
}

.ek-shell-sidebar-preview__brand {
  display: flex;
  min-width: 0;
  padding: ${designToken("spacing.2xs")} 0;
}

.ek-shell-sidebar-preview__brand:empty {
  display: none;
}

.ek-shell-sidebar-preview .ek-shell-brand__logo {
  height: ${PREVIEW_LOGO_HEIGHT};
}

.ek-shell-sidebar-preview .ek-shell-brand[data-stacked="true"] .ek-shell-brand__logo {
  height: calc(${PREVIEW_LOGO_HEIGHT} * 0.75);
}

.ek-shell-sidebar-preview__nav {
  display: grid;
  gap: ${designToken("spacing.2xs")};
}

.ek-shell-sidebar-preview__item {
  align-items: center;
  border-radius: ${designToken("radius.md")};
  color: ${designToken("text.secondary")};
  display: flex;
  gap: ${designToken("spacing.sm")};
  min-height: ${designToken("control.height-md")};
  min-width: 0;
  padding-inline: ${designToken("spacing.sm")};
}

.ek-shell-sidebar-preview__item[data-current="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-shell-sidebar-preview__item > svg {
  flex: 0 0 auto;
}

.ek-shell-sidebar-preview__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Settings → Navigation's groups, under a heading of their own, with New group beside it. */
.ek-shell-arrange-heading {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")} ${designToken("spacing.md")};
  justify-content: space-between;
}

.ek-shell-arrange-heading__title {
  font-size: ${designToken("typography.size-heading-3")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
}

/* Settings → Email (ADR 0107): one column of fields, with security and port side by side where
   there is room, and the saved settings as a list of facts. */
.ek-shell-mail-page {
  display: grid;
  gap: ${designToken("spacing.xl")};
  min-width: 0;
}

.ek-shell-mail-form {
  display: grid;
  gap: ${designToken("spacing.lg")};
  max-width: 36rem;
  min-width: 0;
}

.ek-shell-mail-form__pair {
  display: grid;
  gap: ${designToken("spacing.lg")};
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
}

.ek-shell-mail-section,
.ek-shell-mail-actions {
  display: grid;
  gap: ${designToken("spacing.md")};
  min-width: 0;
}

.ek-shell-mail-section p {
  margin: 0;
  overflow-wrap: anywhere;
}

.ek-shell-mail-actions {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
}

@media (max-width: 47.999em) {
  .ek-shell-mail-form__pair {
    grid-template-columns: minmax(0, 1fr);
  }

  .ek-shell-mail-actions > button {
    flex: 1 1 100%;
  }
}

/* Phones: Find's button and the Can I…? fields stack, and a dialog is a full-height sheet. */
@media (max-width: 47.999em) {
  .ek-shell-access-find,
  .ek-shell-access-form--row {
    grid-template-columns: minmax(0, 1fr);
  }

  .ek-shell-access-find > button,
  .ek-shell-access-form__submit > button {
    width: 100%;
  }

  .ek-shell-accounts-toolbar > :last-child {
    flex: 1 1 100%;
  }

  .ek-shell-account-facts > div {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (forced-colors: active) {
  .ek-shell-accounts-chip,
  .ek-shell-access-card,
  .ek-shell-access-filter__option,
  .ek-shell-access-coverage {
    border-color: CanvasText;
  }
  /* Forced colours draw the ×'s border: room all round keeps it inside the pill's curve, with its
     focus ring still inside the chip. */
  .ek-shell-accounts-chip {
    padding-block: ${designToken("spacing.xs")};
    padding-inline-end: ${designToken("spacing.xs")};
  }
}
/* The sidebar changes width at once, with no slide (ShellLayout's Sidebar). */
`;
