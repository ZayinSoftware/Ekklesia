# 0073: Roboto is the interface typeface, and the Dashboard serves it itself

- Status: Accepted
- Date: 2026-10-24
- Refines: [0039](0039-shared-design-tokens-and-elements.md) (`typography.family-sans`)
- Fixes: issue #130 (a module's UI rendered in the browser's default serif)

## Context

`typography.family-sans` was `system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`, and no font was
loaded, so the interface looked different on every platform: San Francisco on Apple devices, Segoe UI
on Windows, and Roboto only where the system happened to provide it.

The page also set no font at all. The shell styled its own elements one by one, so the Dashboard looked
right, but its `body` was the browser default (Times New Roman). Everything that inherited instead of
naming a font — a module's root (ADR 0040), a module's toast region or dialog outside its `.ek-root`,
a plain `<button>` — was drawn in serif (issue #130).

DESIGN.md §3.5 fixes Core typography in the design system rather than leaving it to each installation.
The product owner chose Roboto as that typeface, loaded by Ekklesia itself, with no third-party font
CDN at run time.

## Decision

- **Roboto, bundled.** The shell's build copies Roboto's variable-weight (100–900) WOFF2 files for Latin
  and Latin Extended from the pinned `@fontsource-variable/roboto` package (SIL Open Font License 1.1).
  They go to `assets/ekklesia-dashboard/fonts/`, with the licence beside them as `OFL.txt`.
- **Served like every other Dashboard file.** `apps/api` reads the two files once at startup, from the
  exact URLs the shell exports, and serves them at fixed routes as `font/woff2`. They are revalidated
  (`no-cache`, strong `ETag`), never served from a directory, and the licence file is not served. A
  file that is not WOFF2 fails startup.
- **Declared before first paint.** The Dashboard page declares two `@font-face` rules for `"Roboto"`
  in `<head>`, split by `unicode-range` and using `font-display: swap`, and preloads the Latin file. The
  faces are document-level on purpose, because a face declared inside an isolated root is not used.
- **The page has a font.** The `body` takes `typography.family-sans`, `typography.size-md` and
  `typography.line-height-normal`. A module's isolated root inherits them from its host, so module
  text, toasts and dialogs get Roboto without any module change.
- **Roboto first.** `typography.family-sans` is
  `Roboto, system-ui, -apple-system, 'Segoe UI', sans-serif`. The platform's own interface font shows
  while Roboto loads, and for characters outside Latin and Latin Extended.
- **Form controls inherit.** The shared stylesheet makes plain `button`, `input`, `select`, `textarea`
  and `optgroup` inherit the page's font, through `:where()` so that any class still wins.

## Consequences

- The Dashboard and every module in it render in Roboto on every platform. That was verified in a
  browser by the computed style and by the face actually used, not only by the declarations.
- About 72 kB of fonts. The Latin file is preloaded; Latin Extended is fetched only when a page uses
  one of its characters.
- Scripts beyond Latin and Latin Extended (Greek, Cyrillic, Vietnamese, CJK) use the platform's font
  until their files are added.
- The display host page (`/display`) is not changed here. What a screen shows is a module's
  presentation, and its setup page is a separate asset set.
