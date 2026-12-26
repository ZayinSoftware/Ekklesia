import { designToken } from "@ekklesia/design-tokens";

/**
 * Every Ekklesia element's presentation, expressed once as a stylesheet built entirely from the
 * global semantic tokens.
 *
 * ## Why a stylesheet string rather than a `.css` file
 *
 * These elements are mounted in two very different places: a document (the Dashboard shell, a
 * standalone host page) and an isolated shadow root (a module's own UI artifact, a contributed
 * renderer). A `.css` file would need a bundler on both sides and a served asset on one of them; a
 * string is installed into whichever root the caller actually has, with the identical bytes. It is
 * also what lets `:focus-visible`, `:hover`, and `:disabled` be real CSS rather than JavaScript
 * approximations of them — which is the difference between a focus treatment that works for a
 * keyboard user and one that only looks like it does.
 *
 * ## Every value here is a token reference
 *
 * There is no literal colour, font stack, radius, or shadow below: each is `var(--ekklesia-…)`
 * resolved from the registry a host installs. That is enforced by a test, not by review, so a
 * hardcoded brand colour cannot quietly enter the shared elements and make a future theme editor a
 * lie. Structural values that carry no theme meaning — a `0`, a `100%`, a `flex` — stay literal on
 * purpose: they are layout, not theme.
 */
export const EKKLESIA_UI_STYLESHEET = `
.ek-root {
  color: ${designToken("text.primary")};
  font-family: ${designToken("typography.family-sans")};
  font-size: ${designToken("typography.size-md")};
  line-height: ${designToken("typography.line-height-normal")};
}

/* Browsers give form controls their own system font instead of the page's. Every control in a root
   that installs these styles takes the interface typeface (ADR 0073), the shared elements' and a
   module's own plain ones alike; :where() keeps it at zero specificity, so any class still wins. */
:where(button, input, select, textarea, optgroup) {
  font-family: inherit;
}

.ek-stack {
  display: grid;
  gap: ${designToken("spacing.md")};
}

.ek-focusable:focus-visible {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}

.ek-button {
  align-items: center;
  border: ${designToken("border.width")} solid transparent;
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  cursor: pointer;
  display: inline-flex;
  font-family: inherit;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.sm")};
  height: ${designToken("control.height-md")};
  justify-content: center;
  line-height: ${designToken("typography.line-height-tight")};
  padding-inline: ${designToken("control.padding-inline")};
}

.ek-button--sm {
  font-size: ${designToken("typography.size-xs")};
  height: ${designToken("control.height-sm")};
}

.ek-button--lg {
  font-size: ${designToken("typography.size-md")};
  height: ${designToken("control.height-lg")};
}

.ek-button--primary {
  background: ${designToken("accent.base")};
  color: ${designToken("accent.foreground")};
}

.ek-button--primary:hover:not(:disabled) {
  background: ${designToken("accent.hover")};
}

.ek-button--primary:active:not(:disabled) {
  background: ${designToken("accent.active")};
}

.ek-button--secondary {
  background: ${designToken("background.surface")};
  border-color: ${designToken("border.base")};
  color: ${designToken("text.primary")};
}

.ek-button--secondary:hover:not(:disabled) {
  background: ${designToken("state.hover-background")};
}

.ek-button--secondary:active:not(:disabled) {
  background: ${designToken("state.pressed-background")};
}

.ek-button--quiet {
  background: transparent;
  color: ${designToken("text.secondary")};
}

.ek-button--quiet:hover:not(:disabled) {
  background: ${designToken("state.hover-background")};
  color: ${designToken("text.primary")};
}

.ek-button--quiet:active:not(:disabled) {
  background: ${designToken("state.pressed-background")};
}

.ek-button--danger {
  background: ${designToken("status.danger-background")};
  border-color: ${designToken("status.danger-border")};
  color: ${designToken("text.danger")};
}

.ek-button--danger:hover:not(:disabled) {
  border-color: ${designToken("text.danger")};
}

.ek-button[aria-pressed="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
}

.ek-button:disabled {
  cursor: not-allowed;
  opacity: ${designToken("state.disabled-opacity")};
}

.ek-icon-button {
  aspect-ratio: 1;
  padding-inline: 0;
  width: ${designToken("control.height-md")};
}

/* One column that never grows past its container: a control whose content is wider (a select's
   long option label) shortens with an ellipsis instead of pushing out of a narrow form. */
.ek-field {
  display: grid;
  gap: ${designToken("spacing.xs")};
  grid-template-columns: minmax(0, 1fr);
}

.ek-field__label {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-field__hint {
  color: ${designToken("text.muted")};
  font-size: ${designToken("typography.size-xs")};
}

.ek-field__error {
  color: ${designToken("text.danger")};
  font-size: ${designToken("typography.size-xs")};
}

.ek-field__error::before {
  content: ${designToken("status.danger-symbol")};
  margin-inline-end: ${designToken("spacing.xs")};
}

.ek-control {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.control")};
  border-radius: ${designToken("radius.md")};
  box-sizing: border-box;
  color: ${designToken("text.primary")};
  font-family: inherit;
  font-size: ${designToken("typography.size-sm")};
  height: ${designToken("control.height-md")};
  padding-inline: ${designToken("control.padding-inline")};
  width: 100%;
}

.ek-control:hover:not(:disabled) {
  border-color: ${designToken("border.strong")};
}

/* A text box of several lines: as tall as its rows, and taller when a person drags it. It never gets
   shorter than a one-line control, nor wider than its field. */
.ek-control--multiline {
  display: block;
  height: auto;
  line-height: ${designToken("typography.line-height-normal")};
  min-height: ${designToken("control.height-md")};
  padding-block: ${designToken("spacing.sm")};
  resize: vertical;
}

/*
 * Text a person types is never smaller than 16px on a phone or a touch screen. iOS Safari zooms the
 * whole page into any focused text field whose font is smaller than that, and leaves it zoomed after
 * the field closes, so the compact desktop size would turn every form on an iPhone into a zoomed-in
 * page (ADR 0065). The fix is the font, never the viewport: zoom stays available to everyone who
 * needs it. Desktop keeps its compact size.
 */
@media (max-width: 47.999em), (pointer: coarse) {
  .ek-control {
    font-size: max(${designToken("typography.size-md")}, 16px);
  }
}

/*
 * SelectMenu: a single choice drawn by Ekklesia, never the browser's own menu. The control is an
 * ek-control, so it shares the field's border, radius, height, and the 16px phone size; the chevron
 * sits inside its padding, and the list is a raised, themed surface below it.
 */
.ek-select-menu {
  position: relative;
  width: 100%;
}

.ek-select-menu__trigger {
  align-items: center;
  cursor: pointer;
  display: flex;
  gap: ${designToken("spacing.sm")};
  justify-content: space-between;
  text-align: start;
}

.ek-select-menu__trigger:hover:not(:disabled) {
  border-color: ${designToken("border.strong")};
}

.ek-select-menu__trigger:disabled {
  cursor: not-allowed;
  opacity: ${designToken("state.disabled-opacity")};
}

.ek-select-menu__value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ek-select-menu__chevron {
  border-bottom: calc(2 * ${designToken("border.width")}) solid ${designToken("text.secondary")};
  border-right: calc(2 * ${designToken("border.width")}) solid ${designToken("text.secondary")};
  box-sizing: border-box;
  flex: 0 0 auto;
  height: ${designToken("spacing.sm")};
  margin-inline: ${designToken("spacing.xs")} ${designToken("spacing.2xs")};
  transform: translateY(-25%) rotate(45deg);
  transition: transform ${designToken("motion.duration-short")} ease;
  width: ${designToken("spacing.sm")};
}

.ek-select-menu[data-open] .ek-select-menu__chevron {
  transform: translateY(25%) rotate(225deg);
}

.ek-select-menu__list {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  box-shadow: ${designToken("shadow.md")};
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.2xs")};
  inset-inline: 0;
  list-style: none;
  margin: ${designToken("spacing.2xs")} 0 0;
  max-height: 16rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: ${designToken("spacing.xs")};
  position: absolute;
  top: 100%;
  z-index: ${designToken("layer.popover")};
}

.ek-select-menu__list[hidden] {
  display: none;
}

.ek-select-menu__option {
  align-items: center;
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("text.primary")};
  cursor: pointer;
  display: flex;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.sm")};
  justify-content: space-between;
  min-height: ${designToken("control.height-md")};
  padding: 0 ${designToken("control.padding-inline")};
}

.ek-select-menu__option[data-active] {
  background: ${designToken("state.hover-background")};
}

.ek-select-menu__option[aria-selected="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
  font-weight: ${designToken("typography.weight-bold")};
}

/* The keyboard's active choice is outlined, so it reads apart from the selected one. */
.ek-select-menu__option[data-active][aria-selected="true"],
.ek-select-menu__option[data-active] {
  box-shadow: inset 0 0 0 ${designToken("state.focus-visible-width")} ${designToken("accent.focus")};
}

.ek-select-menu__check {
  border-bottom: calc(2 * ${designToken("border.width")}) solid currentColor;
  border-right: calc(2 * ${designToken("border.width")}) solid currentColor;
  box-sizing: border-box;
  flex: 0 0 auto;
  height: ${designToken("spacing.md")};
  transform: translateY(-15%) rotate(45deg);
  visibility: hidden;
  width: ${designToken("spacing.xs")};
}

.ek-select-menu__option[aria-selected="true"] .ek-select-menu__check {
  visibility: visible;
}

@media (forced-colors: active) {
  .ek-select-menu__option[data-active] {
    outline: ${designToken("state.focus-visible-width")} solid Highlight;
  }
}

.ek-control::placeholder {
  color: ${designToken("text.muted")};
}

.ek-control:disabled {
  cursor: not-allowed;
  opacity: ${designToken("state.disabled-opacity")};
}

.ek-control[aria-invalid="true"] {
  border-color: ${designToken("text.danger")};
}

.ek-checkbox {
  align-items: center;
  color: ${designToken("text.primary")};
  display: inline-flex;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.sm")};
}

/*
 * Choice indicators — a checkbox, and a radio (ek-radio__input, on a native radio input) — drawn
 * from tokens rather than the browser's own control tinted with accent-color. Given an accent, each
 * browser picks its own contrasting mark: on the light theme's pale teal that was a near-black dot
 * and ring, which matched neither theme (ADR 0064). Drawn here, a selected indicator is the strong
 * accent in both themes and every browser, and it is still a native input: its keyboard behaviour,
 * form association, and announcement stay the browser's. A larger control sets --ek-choice-size.
 */
.ek-checkbox__input,
.ek-radio__input {
  --ek-choice-size: ${designToken("spacing.lg")};
  appearance: none;
  background: ${designToken("background.surface")};
  border: calc(2 * ${designToken("border.width")}) solid ${designToken("border.control")};
  box-sizing: border-box;
  cursor: pointer;
  display: inline-grid;
  flex: 0 0 auto;
  height: var(--ek-choice-size);
  margin: 0;
  place-content: center;
  width: var(--ek-choice-size);
}

.ek-checkbox__input {
  border-radius: ${designToken("radius.sm")};
}

.ek-radio__input {
  border-radius: ${designToken("radius.pill")};
}

.ek-checkbox__input:hover:not(:disabled):not(:checked),
.ek-radio__input:hover:not(:disabled):not(:checked) {
  border-color: ${designToken("border.strong")};
}

/* A ring, a gap of the surface, and a dot, all in proportion to the control. */
.ek-radio__input:checked {
  background: ${designToken("accent.strong")};
  border-color: ${designToken("accent.strong")};
  box-shadow: inset 0 0 0 calc(var(--ek-choice-size) * 0.18) ${designToken("background.surface")};
}

.ek-checkbox__input:checked {
  background: ${designToken("accent.strong")};
  border-color: ${designToken("accent.strong")};
}

.ek-checkbox__input:checked::before {
  aspect-ratio: 1;
  background: ${designToken("background.surface")};
  clip-path: polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%);
  content: "";
  display: block;
  width: calc(var(--ek-choice-size) * 0.6);
}

.ek-checkbox__input:disabled,
.ek-radio__input:disabled {
  cursor: not-allowed;
  opacity: ${designToken("state.disabled-opacity")};
}

/* Forced colours drop backgrounds and shadows, so a checked indicator uses the system's own
   selection colours instead. */
@media (forced-colors: active) {
  .ek-checkbox__input:checked,
  .ek-radio__input:checked {
    background: Highlight;
    border-color: Highlight;
    forced-color-adjust: none;
  }

  .ek-radio__input:checked {
    box-shadow: inset 0 0 0 calc(var(--ek-choice-size) * 0.18) Canvas;
  }

  .ek-checkbox__input:checked::before {
    background: Canvas;
  }
}

.ek-panel {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.lg")};
  padding: ${designToken("spacing.xl")};
}

.ek-panel--raised {
  background: ${designToken("background.raised")};
  box-shadow: ${designToken("shadow.md")};
}

.ek-panel__header {
  align-items: flex-start;
  display: flex;
  gap: ${designToken("spacing.md")};
  justify-content: space-between;
}

.ek-panel__heading {
  display: grid;
  gap: ${designToken("spacing.xs")};
}

.ek-panel__title {
  font-size: ${designToken("typography.size-heading-3")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
}

.ek-panel__description {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
}

.ek-dialog {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.lg")};
  color: ${designToken("text.primary")};
  display: grid;
  gap: ${designToken("spacing.lg")};
  max-width: 32rem;
  padding: ${designToken("spacing.xl")};
  width: 100%;
}

.ek-dialog__scrim {
  align-items: center;
  background: ${designToken("background.overlay")};
  display: flex;
  inset: 0;
  justify-content: center;
  padding: ${designToken("spacing.lg")};
  position: fixed;
  z-index: ${designToken("layer.modal")};
}

.ek-dialog__title {
  font-size: ${designToken("typography.size-heading-2")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
}

.ek-dialog__actions {
  display: flex;
  gap: ${designToken("spacing.sm")};
  justify-content: flex-end;
}

.ek-tabs__list {
  border-bottom: ${designToken("border.width")} solid ${designToken("border.divider")};
  display: flex;
  gap: ${designToken("spacing.sm")};
}

.ek-tab {
  background: transparent;
  border: 0;
  border-bottom: ${designToken("state.focus-visible-width")} solid transparent;
  color: ${designToken("text.secondary")};
  cursor: pointer;
  font-family: inherit;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  border-radius: ${designToken("radius.md")} ${designToken("radius.md")} 0 0;
  padding: ${designToken("spacing.sm")} ${designToken("spacing.md")};
}

.ek-tab:hover {
  background: ${designToken("state.hover-background")};
  color: ${designToken("text.primary")};
}

.ek-tab[aria-selected="true"] {
  background: ${designToken("accent.subtle")};
  border-bottom-color: ${designToken("accent.base")};
  color: ${designToken("state.selected-foreground")};
}

.ek-tabs__panel {
  padding-block-start: ${designToken("spacing.lg")};
}

/* Forced colours draw every tab's transparent underline in the text colour, so the selected tab could
   not be told apart: only the selected one is underlined, in the system's selection colour. */
@media (forced-colors: active) {
  .ek-tab {
    background: Canvas;
    border-bottom-color: Canvas;
    color: CanvasText;
    forced-color-adjust: none;
  }

  .ek-tab:hover,
  .ek-tab[aria-selected="true"] {
    background: Canvas;
    color: CanvasText;
  }

  .ek-tab[aria-selected="true"] {
    border-bottom-color: Highlight;
  }
}

.ek-table {
  border-collapse: collapse;
  font-size: ${designToken("typography.size-sm")};
  width: 100%;
}

.ek-table th,
.ek-table td {
  border-bottom: ${designToken("border.width")} solid ${designToken("border.divider")};
  padding: ${designToken("spacing.sm")} ${designToken("spacing.md")};
  text-align: start;
}

.ek-table th {
  color: ${designToken("text.secondary")};
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-table tbody tr:hover {
  background: ${designToken("state.hover-background")};
}

.ek-table tbody tr[aria-selected="true"] {
  background: ${designToken("state.selected-background")};
  color: ${designToken("state.selected-foreground")};
}

.ek-list {
  display: grid;
  gap: ${designToken("spacing.xs")};
  list-style: none;
  margin: 0;
  padding: 0;
}

.ek-list__item {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.divider")};
  border-radius: ${designToken("radius.md")};
  padding: ${designToken("spacing.sm")} ${designToken("spacing.md")};
}

.ek-badge {
  align-items: center;
  border: ${designToken("border.width")} solid transparent;
  border-radius: ${designToken("radius.pill")};
  display: inline-flex;
  font-size: ${designToken("typography.size-xs")};
  font-weight: ${designToken("typography.weight-medium")};
  gap: ${designToken("spacing.xs")};
  padding: ${designToken("spacing.2xs")} ${designToken("spacing.sm")};
}

.ek-badge--neutral {
  background: ${designToken("background.inset")};
  border-color: ${designToken("border.base")};
  color: ${designToken("text.secondary")};
}

.ek-badge--info {
  background: ${designToken("status.info-background")};
  border-color: ${designToken("status.info-border")};
  color: ${designToken("accent.strong")};
}

.ek-badge--success {
  background: ${designToken("status.success-background")};
  border-color: ${designToken("status.success-border")};
  color: ${designToken("text.success")};
}

.ek-badge--warning {
  background: ${designToken("status.warning-background")};
  border-color: ${designToken("status.warning-border")};
  color: ${designToken("text.warning")};
}

.ek-badge--danger {
  background: ${designToken("status.danger-background")};
  border-color: ${designToken("status.danger-border")};
  color: ${designToken("text.danger")};
}

.ek-badge__symbol {
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-toast {
  background: ${designToken("background.raised")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-inline-start-width: ${designToken("spacing.xs")};
  border-radius: ${designToken("radius.md")};
  box-shadow: ${designToken("shadow.md")};
  display: grid;
  gap: ${designToken("spacing.2xs")};
  padding: ${designToken("spacing.md")};
}

.ek-toast--success {
  border-inline-start-color: ${designToken("status.success-border")};
}

.ek-toast--warning {
  border-inline-start-color: ${designToken("status.warning-border")};
}

.ek-toast--danger {
  border-inline-start-color: ${designToken("status.danger-border")};
}

.ek-toast--info {
  border-inline-start-color: ${designToken("status.info-border")};
}

.ek-toast__title {
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-toast__body {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

.ek-toast__stack {
  display: grid;
  gap: ${designToken("spacing.sm")};
}

.ek-message {
  background: ${designToken("background.canvas")};
  align-items: center;
  border: ${designToken("border.width")} dashed ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  display: grid;
  gap: ${designToken("spacing.sm")};
  justify-items: center;
  padding: ${designToken("spacing.xl")};
  text-align: center;
}

.ek-page-header {
  align-items: flex-end;
  display: flex;
  gap: ${designToken("spacing.xl")};
  justify-content: space-between;
}

.ek-page-header__copy {
  display: grid;
  gap: ${designToken("spacing.xs")};
  min-width: 0;
  /* A long email address or name in a page's heading must not widen the page. */
  overflow-wrap: anywhere;
}

.ek-page-header__eyebrow {
  color: ${designToken("accent.strong")};
  font-size: ${designToken("typography.size-xs")};
  font-weight: ${designToken("typography.weight-bold")};
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.ek-page-header__title {
  font-size: ${designToken("typography.size-heading-1")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
}

.ek-page-header__description {
  color: ${designToken("text.secondary")};
  margin: 0;
  max-width: 64ch;
}

.ek-page-header__actions,
.ek-action-bar {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")};
}

.ek-notice {
  align-items: flex-start;
  background: ${designToken("background.inset")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  color: ${designToken("text.secondary")};
  display: flex;
  font-size: ${designToken("typography.size-sm")};
  gap: ${designToken("spacing.sm")};
  padding: ${designToken("spacing.md")};
}

.ek-notice--info {
  background: ${designToken("status.info-background")};
  border-color: ${designToken("status.info-border")};
}

.ek-notice--success {
  background: ${designToken("status.success-background")};
  border-color: ${designToken("status.success-border")};
}

.ek-notice--warning {
  background: ${designToken("status.warning-background")};
  border-color: ${designToken("status.warning-border")};
}

.ek-notice--danger {
  background: ${designToken("status.danger-background")};
  border-color: ${designToken("status.danger-border")};
  color: ${designToken("text.danger")};
}

.ek-notice__symbol,
.ek-notice__title {
  color: ${designToken("text.primary")};
  font-weight: ${designToken("typography.weight-bold")};
}

.ek-notice__body {
  display: grid;
  gap: ${designToken("spacing.2xs")};
}

@media (max-width: 48rem) {
  .ek-page-header,
  .ek-panel__header {
    align-items: stretch;
    flex-direction: column;
  }
}

.ek-message__title {
  font-size: ${designToken("typography.size-lg")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
}

.ek-message__body {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
  max-width: 40ch;
}

.ek-message--error {
  border-color: ${designToken("status.danger-border")};
  border-style: solid;
}

.ek-message--error .ek-message__title {
  color: ${designToken("text.danger")};
}

.ek-message--error .ek-message__title::before {
  content: ${designToken("status.danger-symbol")};
  margin-inline-end: ${designToken("spacing.xs")};
}

.ek-message--loading {
  border-style: solid;
  border-color: ${designToken("border.divider")};
}

.ek-spinner {
  /* Spins at 0.625 of the ambient cycle (1s by default); not at all when motion is reduced. */
  animation: ek-spin calc(${designToken("motion.duration-ambient")} * 0.625) linear infinite;
  border: ${designToken("state.focus-visible-width")} solid ${designToken("border.base")};
  border-block-start-color: ${designToken("accent.base")};
  border-radius: ${designToken("radius.pill")};
  height: ${designToken("spacing.xl")};
  width: ${designToken("spacing.xl")};
}

.ek-visually-hidden {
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

.ek-dialog__description {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  margin: 0;
}

.ek-confirmation {
  display: grid;
  gap: ${designToken("spacing.lg")};
  margin: 0;
}

/* A destructive confirmation says so with a symbol and a heavier frame, never by colour alone. */
.ek-confirmation--destructive {
  border-color: ${designToken("status.danger-border")};
  border-width: calc(${designToken("border.width")} * 2);
}

.ek-confirmation__symbol::before {
  content: ${designToken("status.warning-symbol")};
  font-weight: ${designToken("typography.weight-bold")};
  margin-inline-end: ${designToken("spacing.xs")};
}

.ek-confirmation__phrase {
  font-family: ${designToken("typography.family-mono")};
  white-space: pre-wrap;
}

.ek-toast-region {
  box-sizing: border-box;
  display: grid;
  gap: ${designToken("spacing.sm")};
  left: 50%;
  max-width: calc(100vw - (${designToken("spacing.md")} * 2));
  pointer-events: none;
  position: fixed;
  top: ${designToken("spacing.lg")};
  transform: translateX(-50%);
  width: 28rem;
  z-index: ${designToken("layer.notification")};
}

.ek-toast-region__list {
  display: grid;
  gap: ${designToken("spacing.sm")};
}

.ek-toast-region .ek-toast {
  animation: ek-toast-enter ${designToken("motion.duration-short")} ease-out;
  pointer-events: auto;
}

.ek-toast {
  align-items: start;
  display: flex;
  gap: ${designToken("spacing.sm")};
}

.ek-toast__content {
  display: grid;
  flex: 1 1 auto;
  gap: ${designToken("spacing.2xs")};
  min-width: 0;
}

.ek-toast__dismiss {
  flex: 0 0 auto;
  min-width: ${designToken("control.height-sm")};
}

.ek-message__actions {
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.sm")};
  justify-content: center;
}

.ek-message__details {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-xs")};
  max-width: 100%;
  text-align: start;
  width: 100%;
}

.ek-message__details summary {
  cursor: pointer;
  min-height: ${designToken("control.height-sm")};
  padding-block: ${designToken("spacing.2xs")};
}

.ek-message__details-text {
  background: ${designToken("background.inset")};
  border-radius: ${designToken("radius.sm")};
  font-family: ${designToken("typography.family-mono")};
  margin: ${designToken("spacing.xs")} 0 0;
  max-height: 16rem;
  overflow: auto;
  padding: ${designToken("spacing.sm")};
  white-space: pre-wrap;
  word-break: break-word;
}

.ek-message__reference {
  margin: ${designToken("spacing.xs")} 0 0;
}

.ek-page-header__back {
  justify-self: start;
  margin-inline-start: calc(-1 * ${designToken("control.padding-inline")});
  text-decoration: none;
}

.ek-skeleton-group {
  display: grid;
  gap: ${designToken("spacing.sm")};
}

.ek-skeleton {
  animation: ek-skeleton-pulse ${designToken("motion.duration-ambient")} ease-in-out infinite;
  background: ${designToken("background.placeholder")};
  border-radius: ${designToken("radius.sm")};
  display: block;
}

.ek-skeleton--text {
  height: 1em;
  width: 100%;
}

.ek-skeleton--block {
  height: 6rem;
  width: 100%;
}

.ek-skeleton--circle {
  border-radius: ${designToken("radius.pill")};
  height: 2.5rem;
  width: 2.5rem;
}

/* CopyField: a value shown exactly, on the sunken surface in the monospace token, with a visible
   border in both schemes and in forced colours. It wraps anywhere, so a long identifier or command
   never pushes a phone sideways. */
.ek-copy-field {
  border: 0;
  display: grid;
  gap: ${designToken("spacing.2xs")};
  margin: 0;
  min-inline-size: 0;
  min-width: 0;
  padding: 0;
}

.ek-copy-field__label {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
}

.ek-copy-field__row {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: ${designToken("spacing.xs")};
}

.ek-copy-field__value {
  background: ${designToken("background.inset")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("text.primary")};
  flex: 1 1 12rem;
  font-family: ${designToken("typography.family-mono")};
  font-size: ${designToken("typography.size-sm")};
  min-width: 0;
  overflow-wrap: anywhere;
  padding: ${designToken("spacing.xs")} ${designToken("spacing.sm")};
  user-select: all;
  white-space: pre-wrap;
  word-break: break-all;
}

.ek-copy-field__status {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
  min-height: 0;
}

@media (forced-colors: active) {
  .ek-copy-field__value {
    border-color: CanvasText;
  }
}

@keyframes ek-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes ek-skeleton-pulse {
  50% {
    opacity: 0.55;
  }
}

@keyframes ek-toast-enter {
  from {
    opacity: 0;
    transform: translateY(-0.25rem);
  }
}

/* Every animation above takes its duration from a motion token, which is zero when motion is
   reduced — by the system, or by a person's own preference (ADR 0060) — so none of them needs a
   reduced-motion rule of its own, and nothing here depends on movement to be understood. */
`;

/** Marks a stylesheet this package installed, so installation is idempotent per root. */
export const EKKLESIA_UI_STYLE_ATTRIBUTE = "data-ekklesia-ui";

/** A document or a shadow root — the two places these elements are ever mounted. Structural rather
 * than nominal for the same reason the token installer's root type is. */
export interface EkklesiaUiStyleRoot {
  querySelector(selectors: string): Element | null;
  appendChild<Node_ extends Node>(node: Node_): Node_;
  readonly ownerDocument?: Document | null;
}

function documentFor(root: EkklesiaUiStyleRoot): Document | undefined {
  if (typeof (root as Partial<Document>).createElement === "function") {
    return root as Document;
  }
  return root.ownerDocument ?? undefined;
}

/**
 * Installs the element stylesheet into one root, once, and returns a remover for exactly what it
 * inserted.
 *
 * The React equivalent is `<EkklesiaUiStyles />`, which is what an artifact renders so its styles
 * land inside its own isolated root rather than in the host's document. This imperative form exists
 * for a host that owns a document directly.
 */
export function installEkklesiaUiStyles(root: EkklesiaUiStyleRoot): () => void {
  if (root.querySelector(`style[${EKKLESIA_UI_STYLE_ATTRIBUTE}]`)) {
    return () => undefined;
  }
  const ownerDocument = documentFor(root);
  if (!ownerDocument) {
    return () => undefined;
  }
  const style = ownerDocument.createElement("style");
  style.setAttribute(EKKLESIA_UI_STYLE_ATTRIBUTE, "");
  style.textContent = EKKLESIA_UI_STYLESHEET;
  const target =
    (ownerDocument === (root as unknown as Document) ? ownerDocument.head : undefined) ?? root;
  target.appendChild(style);

  let removed = false;
  return () => {
    if (removed) {
      return;
    }
    removed = true;
    style.remove();
  };
}
