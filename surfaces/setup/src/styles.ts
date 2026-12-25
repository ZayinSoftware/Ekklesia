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

.setup-card h1 {
  font-size: ${designToken("typography.size-heading-1")};
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
  margin: 0;
  outline: none;
}

.setup-card p {
  color: ${designToken("text.secondary")};
  margin: 0;
}

.setup-card p:empty {
  display: none;
}

.setup-card .ek-button {
  font-weight: ${designToken("typography.weight-bold")};
  width: 100%;
}

.setup-card .setup-code {
  font-family: ${designToken("typography.family-mono")};
  font-size: 1.5rem;
  height: 3.75rem;
  letter-spacing: 0.12em;
  text-align: center;
}

.setup-card .ek-field__error {
  font-size: ${designToken("typography.size-sm")};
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
`;

export const SETUP_STYLESHEET = `${ekklesiaDesignTokenStylesheet()}\n${EKKLESIA_UI_STYLESHEET}\n${PAGE}`;
