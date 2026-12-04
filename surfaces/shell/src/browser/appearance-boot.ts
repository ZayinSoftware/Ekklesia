import { APPEARANCE_CACHE_KEY, parseAppearanceCache } from "./appearance-cache.js";

/**
 * The Dashboard's pre-paint appearance script (ADR 0062), served at
 * `/assets/ekklesia-dashboard/appearance.js`.
 *
 * A classic, render-blocking, same-origin script in the page's `<head>` — never inline, so a strict
 * `script-src` needs no exception — that runs before the body is parsed. It reads this browser's
 * cached copy of the person's choice (`appearance-cache.ts`) and puts it on the document root, so
 * an explicit Light or Dark is in place before the first frame instead of after the API answers.
 *
 * It is deliberately tiny and does nothing else. The cache holds two words and nothing about the
 * account; the shell replaces it with what the account says on every load. When there is no cache —
 * a first visit, a new device, after sign-out, storage blocked — it does nothing, the page follows
 * the system, and the account's answer arrives moments later.
 *
 * Besides the two attributes the token stylesheet reads (ADR 0060), an explicit choice also narrows
 * `<meta name="color-scheme">`, because the stylesheet is installed by the main script after first
 * paint: until then the browser paints its own canvas in the scheme that element names.
 */
try {
  const choice = parseAppearanceCache(window.localStorage.getItem(APPEARANCE_CACHE_KEY));
  if (choice) {
    const root = document.documentElement;
    // The token stylesheet's own attribute names (`DESIGN_TOKEN_APPEARANCE_ATTRIBUTE`,
    // `DESIGN_TOKEN_MOTION_ATTRIBUTE`), spelled out to keep this script free of the token package;
    // the shell's tests hold them equal.
    root.setAttribute("data-ekklesia-appearance", choice.appearance);
    root.setAttribute("data-ekklesia-motion", choice.motion);
    if (choice.appearance !== "system") {
      document
        .querySelector('meta[name="color-scheme"]')
        ?.setAttribute("content", choice.appearance);
    }
  }
} catch {
  // Storage blocked or unavailable: follow the system until the account answers.
}
