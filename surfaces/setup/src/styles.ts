import { designToken, ekklesiaDesignTokenStylesheet } from "@ekklesia/design-tokens";
import { EKKLESIA_UI_STYLESHEET } from "@ekklesia/ui";

/**
 * The page's whole stylesheet: the shared tokens and elements, and the few rules of its own. It is
 * written to one file by the build, because the page's policy allows no inline style.
 */
const PAGE = `
@font-face {
  font-display: swap;
  font-family: "Roboto";
  font-style: normal;
  font-weight: 100 900;
  src: url("./fonts/roboto-latin-ext.woff2") format("woff2");
  unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308,
    U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113,
    U+2C60-2C7F, U+A720-A7FF;
}
@font-face {
  font-display: swap;
  font-family: "Roboto";
  font-style: normal;
  font-weight: 100 900;
  src: url("./fonts/roboto-latin.woff2") format("woff2");
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304,
    U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
}

*, *::before, *::after {
  box-sizing: border-box;
}

body {
  background: ${designToken("background.page")};
  margin: 0;
  min-width: 0;
}

/* A phone: the page itself, from the top, so the field and its button stay above the keyboard. */
.setup-page {
  display: flex;
  justify-content: center;
  min-height: 100dvh;
  padding: calc(3rem + env(safe-area-inset-top)) calc(1.25rem + env(safe-area-inset-right))
    calc(1.25rem + env(safe-area-inset-bottom)) calc(1.25rem + env(safe-area-inset-left));
}

.setup-card,
.setup-form {
  align-content: start;
  display: grid;
  gap: 1.375rem;
  grid-template-columns: minmax(0, 1fr);
  width: 100%;
}

.setup-card {
  max-width: 27.5rem;
}

/* A window with room for it: one card in the middle. */
@media (min-width: 40rem) and (min-height: 30rem) {
  .setup-page {
    align-items: center;
    padding: 1.5rem;
  }

  .setup-card {
    background: ${designToken("background.raised")};
    border: ${designToken("border.width")} solid ${designToken("border.base")};
    border-radius: ${designToken("radius.lg")};
    box-shadow: ${designToken("shadow.md")};
    padding: 1.75rem;
  }
}

.setup-page h1,
.setup-steps h1 {
  font-size: ${designToken("typography.size-heading-1")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
  outline: none;
}

.setup-page p,
.setup-steps p {
  color: ${designToken("text.secondary")};
  margin: 0;
}

.setup-page p:empty,
.setup-steps p:empty {
  display: none;
}

.setup-page .ek-button--lg,
.setup-steps .ek-button--lg {
  font-weight: ${designToken("typography.weight-bold")};
  height: 3rem;
  text-decoration: none;
  width: 100%;
}

.setup-page .ek-button--secondary {
  font-weight: ${designToken("typography.weight-medium")};
}

.setup-card .setup-code {
  font-family: ${designToken("typography.family-mono")};
  font-size: 1.5rem;
  height: 3.75rem;
  letter-spacing: 0.12em;
  text-align: center;
}

.setup-page .ek-field__error,
.setup-page .ek-field__hint,
.setup-steps .ek-field__error,
.setup-steps .ek-field__hint {
  font-size: ${designToken("typography.size-sm")};
}

.setup-page .ek-field,
.setup-steps .ek-field {
  gap: 0.375rem;
}

.setup-page .ek-control,
.setup-steps .ek-control {
  font-size: ${designToken("typography.size-md")};
  height: 3rem;
}

.setup-connecting {
  align-items: center;
  display: flex;
  gap: ${designToken("spacing.md")};
}

.setup-card .setup-address {
  color: ${designToken("text.primary")};
  font-weight: ${designToken("typography.weight-medium")};
  overflow-wrap: anywhere;
}

/* A step on a phone: a bar in as many parts as there are steps, then the page, with what goes on at the
   bottom of the screen. */
.setup-steps {
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
  padding: calc(1rem + env(safe-area-inset-top)) calc(1.25rem + env(safe-area-inset-right))
    calc(1.25rem + env(safe-area-inset-bottom)) calc(1.25rem + env(safe-area-inset-left));
}

.setup-rail {
  display: flex;
  gap: 0.375rem;
  list-style: none;
  margin: 0;
  padding: 0;
}

.setup-rail li {
  background: ${designToken("background.placeholder")};
  border-radius: ${designToken("radius.pill")};
  flex: 1;
  height: 0.3125rem;
}

.setup-rail li[data-done],
.setup-rail li[aria-current] {
  background: ${designToken("accent.strong")};
}

.setup-rail__number,
.setup-rail__name {
  border: 0;
  clip-path: inset(50%);
  height: 1px;
  overflow: hidden;
  position: absolute;
  width: 1px;
}

.setup-steps .setup-count {
  color: ${designToken("text.muted")};
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  margin-block-start: 0.625rem;
}

.setup-main,
.setup-column,
.setup-column > .setup-form {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.setup-column {
  gap: 1.375rem;
  padding-block-start: 0.75rem;
}

.setup-actions {
  display: grid;
  gap: ${designToken("spacing.sm")};
  margin-block-start: auto;
}

/* A window with room for them: the steps beside the page. */
@media (min-width: 52rem) {
  .setup-steps {
    flex-direction: row;
    padding: 0;
  }

  .setup-steps nav {
    background: ${designToken("background.canvas")};
    border-inline-end: ${designToken("border.width")} solid ${designToken("border.base")};
    flex: 0 0 17rem;
    padding: 2.5rem 1.5rem;
  }

  .setup-rail {
    flex-direction: column;
  }

  .setup-rail li {
    align-items: center;
    background: none;
    border-radius: ${designToken("radius.md")};
    color: ${designToken("text.muted")};
    display: flex;
    flex: none;
    font-size: 0.9375rem;
    font-weight: ${designToken("typography.weight-medium")};
    gap: ${designToken("spacing.md")};
    height: 2.75rem;
    padding-inline: ${designToken("spacing.md")};
  }

  .setup-rail li[data-done] {
    background: none;
    color: ${designToken("text.primary")};
  }

  .setup-rail li[aria-current] {
    background: ${designToken("state.selected-background")};
    color: ${designToken("state.selected-foreground")};
  }

  .setup-rail__number,
  .setup-rail__name {
    clip-path: none;
    height: auto;
    overflow: visible;
    position: static;
    width: auto;
  }

  .setup-rail__number {
    align-items: center;
    border: 1.5px solid ${designToken("border.control")};
    border-radius: ${designToken("radius.pill")};
    display: flex;
    flex: 0 0 auto;
    font-size: 0.8125rem;
    height: 1.625rem;
    justify-content: center;
    width: 1.625rem;
  }

  .setup-rail li[data-done] .setup-rail__number {
    background: ${designToken("status.success-background")};
    border-color: ${designToken("status.success-border")};
    color: ${designToken("text.success")};
  }

  .setup-rail li[aria-current] .setup-rail__number {
    background: ${designToken("accent.base")};
    border-color: ${designToken("accent.base")};
    color: ${designToken("accent.foreground")};
  }

  .setup-steps .setup-count {
    display: none;
  }

  .setup-main {
    align-items: center;
    padding: 3.5rem 2.5rem;
  }

  .setup-column {
    flex: none;
    gap: 1.5rem;
    max-width: 32.5rem;
    padding: 0;
    width: 100%;
  }

  .setup-actions {
    margin-block-start: 0;
  }
}

.setup-column > .setup-form {
  gap: 1.375rem;
}

.setup-icon {
  flex: 0 0 auto;
}

.setup-icon--busy {
  animation: ek-spin calc(${designToken("motion.duration-ambient")} * 0.625) linear infinite;
}

.setup-choices {
  border: 0;
  display: grid;
  gap: 0.75rem;
  margin: 0;
  min-width: 0;
  padding: 0;
}

.setup-choice,
.setup-panel {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.sm")};
}

.setup-choice {
  align-items: center;
  cursor: pointer;
  display: flex;
  gap: 1rem;
  min-height: 4.75rem;
  padding: 1rem 1.125rem;
}

/* The second pixel is a shadow, so that nothing moves when it is chosen. */
.setup-choice:has(input:checked) {
  background: ${designToken("accent.subtle")};
  border-color: ${designToken("accent.strong")};
  box-shadow: inset 0 0 0 ${designToken("border.width")} ${designToken("accent.strong")};
}

.setup-choice > .setup-icon {
  color: ${designToken("accent.strong")};
}

/* One that comes later: it stays readable, and doesn't look like something to press. */
.setup-choice:has(input:disabled) {
  background: none;
  box-shadow: none;
  color: ${designToken("text.secondary")};
  cursor: default;
}

.setup-choice:has(input:disabled) > .setup-icon {
  color: inherit;
}

.setup-choice__words {
  display: grid;
  flex: 1;
  min-width: 0;
}

.setup-choice__title {
  font-weight: ${designToken("typography.weight-bold")};
}

.setup-choice__hint {
  color: ${designToken("text.secondary")};
  font-size: ${designToken("typography.size-sm")};
}

.setup-choice--door {
  color: ${designToken("text.primary")};
  font: inherit;
  text-align: start;
  width: 100%;
}

.setup-choice--door > .setup-icon--goes {
  color: ${designToken("text.secondary")};
}

.setup-thing {
  align-items: center;
  display: flex;
  gap: 1rem;
  overflow-wrap: anywhere;
  padding: 1rem 1.125rem;
}

.setup-thing > .setup-icon {
  color: ${designToken("accent.strong")};
}

.setup-steps .setup-thing > .ek-button {
  color: ${designToken("accent.strong")};
}

/* A computer has a file to drop, and a phone only one to choose. */
.setup-file {
  align-items: center;
  background: ${designToken("background.surface")};
  border: 1.5px dashed ${designToken("border.control")};
  border-radius: ${designToken("radius.lg")};
  color: ${designToken("text.primary")};
  cursor: pointer;
  display: flex;
  flex-direction: column;
  font-weight: ${designToken("typography.weight-bold")};
  gap: 0.75rem;
  height: 14rem;
  justify-content: center;
}

.setup-file:has(input:focus-visible) {
  outline: 2px solid ${designToken("accent.focus")};
  outline-offset: 2px;
}

.setup-file[data-over] {
  background: ${designToken("accent.subtle")};
  border-color: ${designToken("accent.strong")};
}

.setup-file .setup-icon {
  color: ${designToken("accent.strong")};
}

.setup-file__drop {
  display: none;
}

@media (min-width: 52rem) and (pointer: fine) {
  .setup-file__choose {
    display: none;
  }

  .setup-file__drop {
    display: inline;
  }
}

.setup-groups {
  border: 0;
  display: grid;
  gap: 0.75rem;
  grid-template-columns: 1fr 1fr;
  margin: 0;
  min-width: 0;
  padding: 0;
}

.setup-groups .ek-control {
  height: 3.25rem;
  text-align: center;
}

.setup-groups .ek-control[data-right] {
  border-color: ${designToken("status.success-border")};
}

@media (min-width: 52rem) {
  .setup-groups {
    grid-template-columns: repeat(4, 1fr);
  }
}

.setup-choice .ek-radio__input {
  --ek-choice-size: 1.375rem;
}

.setup-notes,
.setup-parts,
.setup-trust {
  list-style: none;
  margin: 0;
  padding: 0.625rem 1.25rem;
}

.setup-notes li,
.setup-parts li {
  align-items: center;
  display: flex;
  gap: 0.75rem;
  min-height: 2.75rem;
}

.setup-notes .setup-icon {
  color: ${designToken("text.secondary")};
}

.setup-parts li[aria-current] {
  font-weight: ${designToken("typography.weight-bold")};
}

.setup-parts li[data-later] {
  color: ${designToken("text.muted")};
}

.setup-parts .setup-icon--done {
  color: ${designToken("text.success")};
}

.setup-parts .setup-icon--busy,
.setup-waiting .setup-icon {
  color: ${designToken("accent.strong")};
}

.setup-parts__later {
  background: ${designToken("border.control")};
  border-radius: ${designToken("radius.pill")};
  height: 0.5rem;
  margin: 0.375rem;
  width: 0.5rem;
}

/* The bar's length is a shape's, because the page's policy allows no style of an element's own. */
.setup-track {
  background: ${designToken("background.placeholder")};
  border-radius: ${designToken("radius.pill")};
  height: 0.5rem;
  overflow: hidden;
}

.setup-track svg {
  display: block;
  fill: ${designToken("accent.strong")};
  height: 100%;
  width: 100%;
}

.setup-waiting {
  align-items: center;
  display: flex;
  gap: 0.75rem;
}

.setup-page .setup-refused:has(.setup-icon),
.setup-steps .setup-refused:has(.setup-icon) {
  align-items: center;
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: 0.375rem;
}

.setup-problem {
  border-color: ${designToken("text.danger")};
  display: grid;
  gap: 0.75rem;
  padding: 1.25rem;
}

.setup-page .setup-problem__title,
.setup-steps .setup-problem__title,
.setup-page .setup-refused,
.setup-steps .setup-refused {
  color: ${designToken("text.danger")};
}

.setup-page .setup-problem__title,
.setup-steps .setup-problem__title {
  align-items: center;
  display: flex;
  font-weight: ${designToken("typography.weight-bold")};
  gap: 0.5rem;
}

.setup-problem summary {
  color: ${designToken("text.secondary")};
  cursor: pointer;
  font-size: ${designToken("typography.size-sm")};
  font-weight: ${designToken("typography.weight-medium")};
  padding-block: 0.375rem;
}

.setup-page .setup-problem__details,
.setup-steps .setup-problem__details {
  background: ${designToken("background.inset")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  font-family: ${designToken("typography.family-mono")};
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
  padding: 0.75rem 0.875rem;
}

.setup-seal {
  align-items: center;
  background: ${designToken("status.success-background")};
  border-radius: 50%;
  color: ${designToken("text.success")};
  display: flex;
  height: 3.25rem;
  justify-content: center;
  width: 3.25rem;
}

.setup-page .setup-line {
  background: ${designToken("background.inset")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.md")};
  color: ${designToken("text.primary")};
  font-family: ${designToken("typography.family-mono")};
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
  padding: 0.875rem;
}

.setup-password {
  display: grid;
}

.setup-password > * {
  grid-area: 1 / 1;
}

.setup-password .ek-control {
  padding-inline-end: 3rem;
}

.setup-password .ek-icon-button {
  align-self: center;
  background: none;
  justify-self: end;
  margin-inline-end: 0.375rem;
}

.setup-password .ek-icon-button[aria-pressed="true"] {
  color: ${designToken("text.primary")};
}

.setup-name {
  align-items: center;
  color: ${designToken("text.primary")};
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: 0.5rem;
}

.setup-name .ek-control {
  inline-size: 9.375rem;
}

/* A web address is longer than a name at church. */
.setup-name--short {
  overflow-wrap: anywhere;
}

.setup-name--short input.ek-control {
  flex: none;
  inline-size: 6rem;
}

.setup-pair {
  display: grid;
  gap: 1.375rem 0.875rem;
}

@media (min-width: 52rem) {
  .setup-pair {
    align-items: start;
    grid-template-columns: 1fr 1fr;
  }
}

.setup-key {
  display: flex;
  flex-direction: column-reverse;
  gap: 0.625rem;
}

@media (min-width: 52rem) {
  .setup-key {
    flex-direction: row;
  }

  .setup-key > .ek-control {
    flex: 1;
    min-width: 0;
  }

  .setup-steps .setup-key > .ek-button {
    flex: none;
    width: auto;
  }
}

/* A link in a sentence, as in the Dashboard's own text. */
.setup-link {
  border-radius: ${designToken("radius.sm")};
  color: ${designToken("accent.strong")};
  font-weight: ${designToken("typography.weight-medium")};
  text-underline-offset: 0.15em;
}
.setup-checking {
  align-items: center;
  color: ${designToken("accent.strong")};
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: 0.375rem;
}

.setup-add {
  padding: 1rem 1.25rem;
}

.setup-add h2 {
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0 0 0.5rem;
}

.setup-add ul {
  list-style: none;
  margin: 0;
  padding: 0;
}

.setup-add ul + h2 {
  margin-top: 0.875rem;
}

.setup-add li {
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
  color: ${designToken("text.secondary")};
  display: flex;
  flex-wrap: wrap;
  font-family: ${designToken("typography.family-mono")};
  font-size: ${designToken("typography.size-sm")};
  gap: 0.125rem 0.75rem;
  padding: 0.5625rem 0;
}

.setup-add__name {
  color: ${designToken("text.primary")};
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.setup-add__label {
  flex-basis: 100%;
  font-family: ${designToken("typography.family-sans")};
}

.setup-add li p {
  flex-basis: 100%;
  font-family: ${designToken("typography.family-sans")};
  margin: 0;
}

.setup-part {
  align-items: center;
  column-gap: 0.75rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  overflow: hidden;
}

.setup-part h2 {
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-bold")};
  margin: 0;
  padding: 0.625rem 0 0.625rem 1.25rem;
}

.setup-part > .ek-button {
  margin-inline-end: 0.5rem;
}

/* Lines of a file keep their shape: a long one scrolls sideways inside its panel. */
.setup-part pre {
  background: ${designToken("background.inset")};
  border-top: ${designToken("border.width")} solid ${designToken("border.divider")};
  color: ${designToken("text.primary")};
  font-family: ${designToken("typography.family-mono")};
  font-size: ${designToken("typography.size-sm")};
  grid-column: 1 / -1;
  line-height: ${designToken("typography.line-height-normal")};
  margin: 0;
  max-height: 16rem;
  overflow: auto;
  padding: 0.75rem 1.25rem;
}

.setup-kit {
  display: grid;
  gap: 1rem;
  padding: 1.25rem;
}

.setup-kit__words {
  align-items: center;
  display: flex;
  gap: 0.875rem;
}

.setup-kit__page {
  align-items: center;
  background: ${designToken("accent.subtle")};
  border-radius: ${designToken("radius.md")};
  color: ${designToken("accent.strong")};
  display: flex;
  flex: 0 0 auto;
  height: 3.75rem;
  justify-content: center;
  width: 3rem;
}

.setup-kit__copies {
  display: grid;
  gap: 0.625rem;
  grid-template-columns: 1fr 1fr;
}

.setup-steps .setup-code {
  font-family: ${designToken("typography.family-mono")};
  letter-spacing: 0.1em;
}

.setup-kit__last {
  font-size: 1.125rem;
  inline-size: 8.75rem;
}

.setup-good {
  align-items: center;
  color: ${designToken("text.success")};
  display: flex;
  font-weight: ${designToken("typography.weight-medium")};
  gap: 0.375rem;
}

.setup-trust {
  counter-reset: step;
}

.setup-trust li {
  color: ${designToken("text.secondary")};
  counter-increment: step;
  display: grid;
  font-size: 0.9375rem;
  gap: 0.1875rem;
  grid-template-columns: 1.625rem minmax(0, 1fr);
  padding-block: 0.75rem;
}

.setup-trust li::before {
  color: ${designToken("accent.strong")};
  content: counter(step);
  font-weight: ${designToken("typography.weight-bold")};
}

.setup-trust li > * {
  grid-column: 2;
}

.setup-trust__title {
  color: ${designToken("text.primary")};
  font-size: ${designToken("typography.size-md")};
  font-weight: ${designToken("typography.weight-bold")};
}
`;

export const SETUP_STYLESHEET = `${ekklesiaDesignTokenStylesheet()}\n${EKKLESIA_UI_STYLESHEET}\n${PAGE}`;
