import { designToken, ekklesiaDesignTokenStylesheet } from "@ekklesia/design-tokens";
import type { UndoStage, UpdateStage, WaitingState } from "./state.js";

/**
 * The page people see while this server is updated (ADR 0152 §9), made here as text: the server that
 * sends it has nothing else to do, and a browser needs one answer to show all of it.
 *
 * It isn't the Dashboard. Everyone who opens the church's address sees it, signed in or not, so it says
 * no version, name of a release, path or reason, and it asks for nothing. It looks like the church's own:
 * its name and logo, the shared design tokens, and light or dark as this browser last had it.
 *
 * `client.ts` keeps it up to date and leaves it once the server answers again. Without scripts, the page
 * loads itself again every few seconds.
 */

/** Where the page's server answers for itself. Below the platform's other assets, and never `/api`. */
export const WAITING_NOW_PATH = "/assets/ekklesia-waiting/now";
export const WAITING_LOGO_PATH = "/assets/ekklesia-waiting/logo";
/** The Dashboard's own addresses for the interface typeface (ADR 0073). */
export const WAITING_FONT_PATHS = Object.freeze({
  robotoLatin: "/assets/ekklesia-dashboard/fonts/roboto-latin.woff2",
  robotoLatinExt: "/assets/ekklesia-dashboard/fonts/roboto-latin-ext.woff2",
});

export interface WaitingLook {
  readonly name: string | null;
  readonly hasLogo: boolean;
}

export interface WaitingPageParts {
  readonly look: WaitingLook;
  /** The built `client.ts`. */
  readonly script: string;
  readonly state: WaitingState;
  readonly now: number;
}

const UPDATE_STEPS: readonly (readonly [UpdateStage, string])[] = [
  ["backup", "Making a backup"],
  ["installing", "Installing"],
  ["checking", "Checking"],
];
const UNDO_STEPS: readonly (readonly [UndoStage, string])[] = [
  ["stopping", "Stopping"],
  ["putting-back", "Putting back"],
  ["checking", "Checking"],
];

const LONGER = "This is taking longer than usual.";

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Lucide's `circle-check`, `loader-circle` and `circle`, as the Dashboard draws them.
const ICONS = {
  done: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  now: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  next: '<circle cx="12" cy="12" r="10"/>',
} as const;
const STEP_WORDS = { done: "Done", now: "Now", next: "Next" } as const;

function icon(name: keyof typeof ICONS): string {
  return `<svg aria-hidden="true" class="icon icon--${name}" fill="none" height="22" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24" width="22">${ICONS[name]}</svg>`;
}

/** The steps, `at` the one that runs now: one past the last when all are done. */
function steps(names: readonly (readonly [string, string])[], at: number): string {
  const items = names.map(([, name], index) => {
    const state = index < at ? "done" : index === at ? "now" : "next";
    const current = state === "now" ? ' aria-current="step"' : "";
    return `<li class="step step--${state}"${current}>${icon(state)}<span>${name}<span class="hidden">: ${STEP_WORDS[state]}</span></span></li>`;
  });
  return `<ol class="steps">${items.join("")}</ol>`;
}

/** How long it may still take, in words. Never below zero, and never a made-up percentage. */
function remaining(readyAt: number | null, now: number): string | undefined {
  if (readyAt === null) {
    return undefined;
  }
  if (now >= readyAt) {
    return LONGER;
  }
  const minutes = Math.ceil((readyAt - now) / 60_000);
  return minutes === 1 ? "Back in about a minute." : `Back in about ${minutes} minutes.`;
}

interface Card {
  readonly title: string;
  readonly body: string;
  /** What a screen reader is told when this replaces another. */
  readonly said: string;
}

function updating(stage: UpdateStage, readyAt: number | null, now: number): Card {
  const at = UPDATE_STEPS.findIndex(([name]) => name === stage);
  const time = remaining(readyAt, now);
  const words =
    time === LONGER
      ? LONGER
      : [time, "You can close this page."].filter((part) => part !== undefined).join(" ");
  return {
    body: `<p>${words}</p>${steps(UPDATE_STEPS, at)}`,
    said: `Updating. ${UPDATE_STEPS[at]?.[1] ?? ""}`,
    title: "Updating",
  };
}

function undoing(stage: UndoStage): Card {
  const at = UNDO_STEPS.findIndex(([name]) => name === stage);
  return {
    body: `<p>The update didn’t work. Everything saved is still there.</p>${steps(UNDO_STEPS, at)}`,
    said: `Putting the old version back. ${UNDO_STEPS[at]?.[1] ?? ""}`,
    title: "Putting the old version back",
  };
}

const STUCK: Card = {
  body: `<p>The update didn’t work, and the old version isn’t back yet. Your backup is safe.</p><p>The server keeps trying. If this page is still here in an hour, get your recovery kit.</p><details><summary class="button">What to do</summary><ol class="todo"><li>Leave the server on for an hour.</li><li>Turn it off, wait a minute, and turn it on again.</li><li>Still here? Set up the server again, choose <b>Restore a backup</b>, and use your recovery kit.</li></ol></details>`,
  said: "The server needs help.",
  title: "The server needs help",
};

function restarting(readyAt: number | null, now: number): Card {
  const late = readyAt !== null && now >= readyAt;
  return {
    body: `<p class="busy">${icon("now")}<span>${late ? LONGER : "The server is starting again."}</span></p>`,
    said: "Back in a moment.",
    title: "Back in a moment",
  };
}

// How an update ended, as the installer says it right before the server answers again, and then once it does: the
// templates, which `client.ts` puts in place only after the first.
function updated(words: string): Card {
  return {
    body: `<p>${words}</p>${steps(UPDATE_STEPS, UPDATE_STEPS.length)}`,
    said: `All done. ${words}`,
    title: "All done",
  };
}
const DONE = updated("Opening the Dashboard.");

function undone(rest: string): Card {
  return {
    body: `<p>The old version is back. Everything saved is still there.</p>${rest}`,
    said: "The update didn’t work. The old version is back.",
    title: "The update didn’t work",
  };
}
const UNDONE = undone('<button class="button" data-open type="button">Open the Dashboard</button>');

function card(content: Card, state: string): string {
  return `<section class="card" data-said="${escapeHtml(content.said)}" data-waiting="${state}"><h1>${content.title}</h1>${content.body}</section>`;
}

/** What stands on the page now: the part `client.ts` asks for again and again. */
export function waitingCard(state: WaitingState, now: number): string {
  switch (state.name) {
    case "updating":
      return card(updating(state.stage, state.readyAt, now), state.name);
    case "undoing":
      return card(undoing(state.stage), state.name);
    case "stuck":
      return card(STUCK, state.name);
    case "updated":
      return card(
        updated(state.readyAt !== null && now >= state.readyAt ? LONGER : "Back in a moment."),
        state.name,
      );
    case "undone":
      return card(undone(""), state.name);
    case "restarting":
      return card(restarting(state.readyAt, now), state.name);
  }
}

function brand(look: WaitingLook): string {
  if (look.name === null && !look.hasLogo) {
    return "";
  }
  const logo = look.hasLogo ? `<img alt="" class="brand__logo" src="${WAITING_LOGO_PATH}" />` : "";
  const name = look.name === null ? "" : `<span>${escapeHtml(look.name)}</span>`;
  return `<header class="brand">${logo}${name}</header>`;
}

/** The page's own styles: every colour, size and radius that a theme decides is a shared token. */
export const WAITING_STYLESHEET = `${ekklesiaDesignTokenStylesheet("root")}
@font-face {
  font-display: swap;
  font-family: "Roboto";
  font-style: normal;
  font-weight: 100 900;
  src: url("${WAITING_FONT_PATHS.robotoLatinExt}") format("woff2");
  unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF;
}
@font-face {
  font-display: swap;
  font-family: "Roboto";
  font-style: normal;
  font-weight: 100 900;
  src: url("${WAITING_FONT_PATHS.robotoLatin}") format("woff2");
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
}
* { box-sizing: border-box; }
html { height: 100%; }
body {
  align-content: center;
  background: ${designToken("background.page")};
  color: ${designToken("text.primary")};
  display: grid;
  font-family: ${designToken("typography.family-sans")};
  font-size: ${designToken("typography.size-md")};
  gap: ${designToken("spacing.lg")};
  justify-items: center;
  line-height: ${designToken("typography.line-height-normal")};
  margin: 0;
  min-height: 100%;
  overflow-wrap: anywhere;
  padding: max(1.25rem, env(safe-area-inset-top)) max(1.25rem, env(safe-area-inset-right)) max(1.25rem, env(safe-area-inset-bottom)) max(1.25rem, env(safe-area-inset-left));
}
h1, p, ol { margin: 0; }
main { display: contents; }
.brand {
  align-items: center;
  display: flex;
  font-weight: ${designToken("typography.weight-bold")};
  gap: 0.75rem;
  max-width: 27rem;
}
.brand__logo { height: 2.25rem; max-width: 9rem; object-fit: contain; }
.card {
  background: ${designToken("background.surface")};
  border: ${designToken("border.width")} solid ${designToken("border.base")};
  border-radius: ${designToken("radius.lg")};
  box-shadow: ${designToken("shadow.md")};
  display: grid;
  gap: 1rem;
  max-width: 27rem;
  padding: 1.75rem;
  width: 100%;
}
.card h1 {
  font-size: 1.5rem;
  font-weight: ${designToken("typography.weight-bold")};
  line-height: ${designToken("typography.line-height-tight")};
}
.card p { color: ${designToken("text.secondary")}; }
.steps { display: grid; gap: 0.875rem; list-style: none; margin-top: 0.25rem; padding: 0; }
.step, .busy { align-items: center; color: ${designToken("text.secondary")}; display: flex; gap: 0.75rem; }
.step--done { color: ${designToken("text.primary")}; }
.step--now { color: ${designToken("text.primary")}; font-weight: ${designToken("typography.weight-bold")}; }
.icon { flex: none; }
.icon--done { color: ${designToken("text.success")}; }
.icon--now { animation: turn 1.2s linear infinite; color: ${designToken("accent.strong")}; }
@keyframes turn { to { transform: rotate(1turn); } }
.button {
  align-items: center;
  background: ${designToken("accent.base")};
  border: 0;
  border-radius: ${designToken("radius.md")};
  color: ${designToken("accent.foreground")};
  cursor: pointer;
  display: flex;
  font: inherit;
  font-weight: ${designToken("typography.weight-medium")};
  justify-content: center;
  list-style: none;
  min-height: ${designToken("control.height-lg")};
  padding-inline: ${designToken("control.padding-inline")};
  width: 100%;
}
.button::-webkit-details-marker { display: none; }
.button:hover { background: ${designToken("accent.hover")}; }
.button:active { background: ${designToken("accent.active")}; }
.button:focus-visible {
  outline: ${designToken("state.focus-visible-width")} solid ${designToken("accent.focus")};
  outline-offset: ${designToken("state.focus-visible-offset")};
}
.todo { display: grid; gap: 0.5rem; margin-top: 1rem; padding-inline-start: 1.25rem; }
.hidden { block-size: 1px; clip-path: inset(50%); inline-size: 1px; overflow: hidden; position: absolute; white-space: nowrap; }
@media (prefers-reduced-motion: reduce) {
  :root:not([data-ekklesia-motion="allow"]) .icon--now { animation: none; }
}
:root[data-ekklesia-motion="reduce"] .icon--now { animation: none; }
`;

/** The whole page. */
export function waitingPage(parts: WaitingPageParts): string {
  const now = waitingCard(parts.state, parts.now);
  const title = /<h1>([^<]*)<\/h1>/u.exec(now)?.[1] ?? "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta content="width=device-width, initial-scale=1, viewport-fit=cover" name="viewport" />
<meta content="light dark" name="color-scheme" />
<meta content="noindex" name="robots" />
<noscript><meta content="10" http-equiv="refresh" /></noscript>
<title>${title}</title>
<style>${WAITING_STYLESHEET}</style>
</head>
<body>
${brand(parts.look)}
<main>${now}</main>
<p class="hidden" role="status"></p>
<template id="updated">${card(DONE, "done")}</template>
<template id="undone">${card(UNDONE, "undone")}</template>
<script>${parts.script}</script>
</body>
</html>
`;
}
