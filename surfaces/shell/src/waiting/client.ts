import { APPEARANCE_CACHE_KEY, parseAppearanceCache } from "../browser/appearance-cache.js";
import { WAITING_NOW_HEADER } from "./state.js";

/**
 * The waiting page's only script (ADR 0152 §9). It puts this browser's light or dark in place, asks what
 * the server does now, and goes on to the Dashboard, or to whatever address this is, once the server
 * itself answers again.
 *
 * It never guesses how an update ended. That the server is back says nothing of it, and neither does the
 * last stage that was seen: what came after may have taken less time than there is between two looks. Only
 * the installer says it, in the same small file, and what it said is shown once the server answers. A page
 * that didn't see that goes on to the Dashboard, and shows what there is.
 */
const NOW_PATH = "/assets/ekklesia-waiting/now";
/** Public, and cheap: what the Dashboard asks, too, to know that the server is back. */
const BACK_PATH = "/api/v1/installation/presentation";
const ASK_MS = 2_000;
const ANSWER_MS = 8_000;
/** What was seen longer ago than this may be of another update: a phone was in a pocket meanwhile. */
const SEEN_MS = 15_000;
const DONE_MS = 1_500;
/** For whoever looks again later. */
const UNDONE_MS = 60_000;
/** A screen on a wall that had no page of its own stored: nobody there waits to read how it ended. */
const ON_A_SCREEN = window.location.pathname.startsWith("/display/");

function applyAppearance(): void {
  try {
    const choice = parseAppearanceCache(window.localStorage.getItem(APPEARANCE_CACHE_KEY));
    if (choice) {
      const root = document.documentElement;
      root.setAttribute("data-ekklesia-appearance", choice.appearance);
      root.setAttribute("data-ekklesia-motion", choice.motion);
      if (choice.appearance !== "system") {
        document
          .querySelector('meta[name="color-scheme"]')
          ?.setAttribute("content", choice.appearance);
      }
    }
  } catch {
    // Storage blocked: as the system has it.
  }
}

const main = document.querySelector("main");
const said = document.querySelector('[role="status"]');
let shown = main?.innerHTML ?? "";
let seenAt = Date.now();
let ended = false;

function show(content: string): void {
  if (main === null || content === shown) {
    return;
  }
  const before = main.querySelector<HTMLElement>("[data-waiting]")?.dataset.said;
  const open = main.querySelector("details")?.open ?? false;
  main.innerHTML = content;
  shown = content;
  const card = main.querySelector<HTMLElement>("[data-waiting]");
  const details = main.querySelector("details");
  if (details !== null) {
    details.open = open;
  }
  document.title = main.querySelector("h1")?.textContent ?? document.title;
  // Another stage is told; another number of minutes isn't.
  if (said !== null && card?.dataset.said !== before) {
    said.textContent = card?.dataset.said ?? "";
  }
}

function again(): void {
  window.location.reload();
}

/** The server itself answers. */
function back(): void {
  ended = true;
  if (ON_A_SCREEN) {
    again();
    return;
  }
  const last = main?.querySelector<HTMLElement>("[data-waiting]")?.dataset.waiting;
  const how = last === "updated" || last === "undone" ? last : undefined;
  const template = how && document.querySelector<HTMLTemplateElement>(`template#${how}`);
  if (!template || Date.now() - seenAt >= SEEN_MS) {
    again();
    return;
  }
  show(template.innerHTML);
  main?.querySelector("[data-open]")?.addEventListener("click", again);
  window.setTimeout(again, how === "updated" ? DONE_MS : UNDONE_MS);
}

async function ask(path: string): Promise<Response | undefined> {
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), ANSWER_MS);
  try {
    const response = await fetch(path, {
      cache: "no-store",
      redirect: "error",
      signal: stop.signal,
    });
    // Read whole within the same time: an answer that stops halfway is none.
    const body = await response.text();
    return new Response(body, { headers: response.headers, status: response.status });
  } catch {
    return undefined;
  } finally {
    window.clearTimeout(timer);
  }
}

async function look(): Promise<void> {
  const now = await ask(NOW_PATH);
  // The page's own server marks its answer. The API, a proxy or a tunnel answers without.
  if (now?.ok && now.headers.has(WAITING_NOW_HEADER)) {
    show(await now.text());
    seenAt = Date.now();
    return;
  }
  const presentation = await ask(BACK_PATH);
  if (
    presentation?.ok &&
    (presentation.headers.get("content-type") ?? "").includes("application/json")
  ) {
    back();
  }
}

let looking = false;
async function lookOnce(): Promise<void> {
  if (looking || ended) {
    return;
  }
  looking = true;
  await look().finally(() => {
    looking = false;
  });
}

applyAppearance();
window.setInterval(() => void lookOnce(), ASK_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    void lookOnce();
  }
});
