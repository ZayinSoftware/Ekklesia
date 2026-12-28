# 0145: Windowlight: glass materials, the church's background, and staying readable

- Status: Accepted on the maintainer's approval of the pull request that adds it (#382, 2026-12-27). The
  maintainer approved Windowlight as the artistic direction the same day, with refinements that this ADR
  records. When it is built is the maintainer's to decide; until then the amended decisions stand as they
  are.
- Date: 2026-12-27
- **Amends [0039](0039-shared-design-tokens-and-elements.md)** (what the token registry holds; "This is
  deliberately not a large catalogue"; the deferred documentation site),
  **[0046](0046-installation-owned-branding.md)** ("How installations configure it": what a church's
  visual identity is made of), **[0060](0060-light-dark-system-theme-and-motion.md)** (which personal
  choices the stylesheet resolves, and what the contrast tests cover),
  **[0062](0062-account-area-and-synced-appearance-preferences.md)** (the stored preferences),
  **[0102](0102-stage-2-5a-installation-and-operational-setup.md) §9** (the stored branding and the public
  presentation), and **[0129](0129-settings-general-joins-branding.md) §1** (what Settings → Branding
  holds). Section 9 says exactly what changes in each, and what does not.
- **Related:** [0040](0040-module-stylesheets-and-artifact-isolation.md) (isolated roots),
  [0053](0053-standalone-module-development-packages.md) (published packages),
  [0059](0059-shared-interaction-primitives.md) (dialogs, toasts, one focus trap),
  [0066](0066-default-purple-accent.md) (the accent),
  [0146](0146-one-navigation-drawn-three-ways.md) (navigation),
  [0147](0147-keeping-your-place-and-your-work.md) (keeping your place);
  DESIGN.md §2, §3 and Part 1; Core issues #297 (the church's colour) and #377 (branding for modules).

## Context

The product's pages are flat, opaque, and mostly white. The maintainer asked for something else: a
calm, premium, immersive workspace in which each church recognises itself, without the glossy glass of
twenty years ago. The proposal, Windowlight, was reviewed as a working model with three made-up
churches, and approved.

Three things about it cannot be settled by a stylesheet alone:

- **Glass lets a background through, and the church chooses the background.** Words set on glass are
  only as readable as the worst place behind them. The contrast tests of ADR 0060 compare one token with
  another, so they say nothing about a photograph.
- **Glass costs something.** Blurring what is behind a pane is work for the graphics processor, on
  every frame that changes behind it. Office computers and older phones pay for it.
- **Modules draw their own pages** and are released on their own. The day the shell changes, the
  modules in a church have not.

## Decision

### 1. What Windowlight is

The identity comes from materials, composition, layering, navigation, atmosphere, and interaction
together. **It never depends on one picture.** The light of a window falling across the background is
one ready-made background among several, never a requirement. A church with a plain, neutral background
gets an interface that is just as deliberately designed.

### 2. Four materials

A surface names what it is, and the design system decides how that looks. There are four materials:

| Material | Used for | What shows through |
| --- | --- | --- |
| **Thin** | Navigation, the frame around a page, toolbars | The most |
| **Medium** | Cards, folders, Overview widgets | Some |
| **Dense** | Lists, tables, forms, editors, any longer reading; the phone's dock | Little |
| **Elevated** | Menus, sheets, inspectors that float, dialogs, toasts | Almost nothing |

- **They are semantic tokens** in `@ekklesia/design-tokens` (`material.*`): a fill, an edge, and a blur
  for each, in light and dark. A component never sets its own opacity or blur, and a module never
  defines one (ADR 0039).
- **They are bounded.** Every value has a floor below which no setting, church, or module can take it.
- **The starting values** are the approved model's, as the fill's opacity at the four amounts of glass
  (section 4):

  | | Solid | Subtle | Balanced | Full |
  | --- | --- | --- | --- | --- |
  | Thin | 1 | .86 | .62 | .42 |
  | Medium | 1 | .90 | .72 | .54 |
  | Dense | 1 | .94 | .84 | .72 |
  | Elevated | 1 | .985 | .965 | .94 |

  **They are a place to start, not constants.** The implementation measures them in real browsers with
  the checks of section 7, and changes them where a check says so. A changed value needs no new ADR as
  long as the four materials keep their order and every check passes.
- **Glass is not put on glass.** A pane inside a pane is a plain tint of it. This is partly calm and
  partly how browsers work: an element with a backdrop filter is where a nested one stops looking, so
  the inner one would blur nothing.
- **Repeated items never blur.** A row, a tile, or a slide has no backdrop filter of its own. The
  number of blurred panes on a page is then small, and does not grow with the data. The one exception
  is the front of a folder, over the few pictures inside it, and only folders on screen are drawn.

### 3. Elevated surfaces are clearly in front

What is behind a menu, a sheet, a floating inspector, or a dialog must not compete with it.

- Elevated has the strongest fill, a deeper blur than the other three, and an edge that is visible in
  light and in dark.
- **A sheet and a dialog also dim what is behind them.** A menu or a dropdown does not: it is small, and
  the page behind it stays in use.
- An inspector that is part of the page's layout is an ordinary pane. It is Elevated only where it
  floats over the page.
- Elevated surfaces are drawn in the browser's top layer, so that they blur the page itself and no
  container cuts them off.
- The focus trap, Escape, focus return, scroll lock, and the three severities of confirmation are
  ADR 0059's and ADR 0065's, unchanged.

### 4. How much glass: the church's choice, and each person's own

- The amounts are **Solid, Subtle, Balanced, and Full.** The church chooses one in Settings →
  Branding; the default is Balanced.
- **Each person can choose less for themselves,** in Account → Appearance: **System** (the default), or an
  amount up to the church's. It is stored with their account (ADR 0062). If the church later chooses
  less than that, the church's amount applies: a person always sees the less transparent of the two.
- **System means the church's amount, or Solid when the device asks for less transparency**
  (`prefers-reduced-transparency`). Someone who chose an amount themselves gets that one, as an explicit
  motion choice already wins over the device (ADR 0060). Safari and Firefox do not report that setting
  today, so the personal choice is what serves most people. It is never presented as a workaround.
- **Solid has no transparency and no blur at all.** It is a complete design with the same layers, edges,
  and shadows, not a broken Full.
- The amount changes only materials. It never moves, hides, or resizes anything.

### 5. The church's background

- **Settings → Branding offers ready-made backgrounds, a plain one, and the church's own picture.** The
  ready-made ones are drawn from the church's colour and a second one for the light in them, so that
  they fit whatever the church chose. The plain one has no picture.
- **Starting points** set the colours and the background together, for a church that does not want to
  begin from nothing. Each is only a set of the same choices, shown as a picture of the result, and
  choosing one can be undone.
- **A ready-made background may move:** still (the default), slowly, or following the time of day.
- **The background has no authority over light and dark.** Each person still chooses that (ADR 0060). The
  church's choice has a light and a dark rendering, and its own picture is lifted in light and dimmed
  in dark.
- **It never carries information,** is hidden from assistive technology, and is behind everything.
- **Motion** stops when motion is reduced, when the page is not visible, and at Solid. It never blocks or
  delays the page.
- **Not on a display.** The display host and the kiosk stay as they are: their stage is content.

**The church's own picture:**

- The owner's browser prepares it: at most 2,560 pixels on the long side, and a smaller copy for phones,
  both as JPEG. Preparing it again from its pixels also drops what a camera writes into a file, such as
  the place it was taken.
- The API accepts only the prepared pair. It checks the type from the bytes, the dimensions, and the
  size (at most 1 MiB for the pair), and refuses a file that still carries camera details. SVG is
  refused: unlike a logo, a background has no need for it.
- It is stored in PostgreSQL beside the logo (ADR 0102 §9), so backups already hold it. It is served by
  its content digest, with the logo's headers.
- **It is public, as the logo is,** because sign-in shows it. The page where it is chosen says so.
- **Core gains no image library and decodes no picture.** A parser for untrusted pictures inside the
  API's process would be a new risk for a decoration.

### 6. Staying readable on any picture

- **A church's picture is not shown until this browser has checked it.** Every page starts on the plain
  background, which is readable by design, so nothing waits. When the picture has arrived, the browser
  measures the very copy it is about to show, large or small, out of sight and off the main thread. It
  looks for the darkest and the lightest places, in squares no larger than a letter, and not for an
  average. From them the design system works out how far to lift the picture (light) or dim it (dark),
  and the least opacity each material needs on it. Only then does the picture appear.
- **Nobody's numbers are trusted.** A measurement is never uploaded, stored, or sent with the picture, and
  the API refuses an upload that carries one. Core cannot tell a wrong number from a right one without
  decoding the picture, and a number that is within bounds can still be wrong. The page where the
  owner chooses a picture uses the same measurement, only to show the result.
- **Where it cannot be measured, the safe strength is used, by itself.** This is one fixed lift and one fixed
  dim, kept with the tokens. With it, everything that sits straight on the background is readable over
  any pixel there can be, pure black and pure white included, and so is every material. It is calculated
  from the token values, never from a picture, and a test holds it to that for every church colour. In
  the approved model it lets about a fifth of the picture through: still the church's own, only quieter.
- **It is used whenever there is doubt:** the browser has no canvas, refuses to read one back, gives back
  altered pixels (some do, against fingerprinting), fails, or takes too long. Before each measurement
  the browser reads back a small known pattern, and does not believe itself if the pattern is wrong.
- **It covers everything drawn straight on the background:** titles, quiet text, links, icons, the outlines of
  controls, and the focus ring; and the text and controls on every material above it.
- **A material uses whichever is more opaque:** the chosen amount of glass, or what the picture needs.
  "Full" on a very busy photograph is therefore less transparent than "Full" on a calm one. Neither a
  measurement nor a setting takes anything below the floors of section 2.
- **Ready-made backgrounds** are drawn within fixed limits from the church's colours. They need no
  measurement, and the tests cover the whole range of colours.
- **The church's colour** never sets text or an outline directly. The variants are derived for contrast,
  as ADR 0066 asks and #297 will build.
- **The focus ring has two tones,** one light and one dark, so that one of them stands out on anything.
- **Status is never colour alone** (ADR 0039), and secondary buttons are neutral, so that a church
  whose colour is red has no ordinary button that looks like Delete.

### 7. Opaque fallbacks

| When | What happens |
| --- | --- |
| The browser has no backdrop filter | Every material is Solid's fill |
| Solid is chosen, or the device asks for less transparency | No transparency and no blur |
| High-contrast mode (`forced-colors`) | The system's colours and real borders; no background, blur, or shadow |
| The background has not arrived, or cannot be loaded | The plain background; every page is readable at once, never after the picture |
| A picture cannot be measured in this browser | The safe strength (section 6), without asking anyone to change a setting |
| Printing | White paper, no background, no panes |

There is no automatic guess that a computer is slow. A guess would change how the product looks without
anyone asking, and browsers do not report enough to make it well. The starting values must instead be
fast enough on the slowest computer the product supports, and Solid is there for the rest.

**The implementation is not finished until these are shown to hold,** in real browsers and on the real
components. The approved model's own numbers are encouraging and prove nothing about the product:

- awkward church pictures: very dark, very bright, busy, striped, saturated, and half-and-half;
- light and dark, all four amounts of glass, neutral and strong brand colours;
- both copies of a picture, each in light and in dark, with a measurement that is refused, altered but
  plausible, late, or fails; a picture that is replaced while a page is open; and an upload that carries
  numbers of its own, which is refused;
- the safe strength, over pure black, pure white, and every saturated colour;
- text at WCAG 2.2 AA (4.5:1, and 3:1 for large text), and 3:1 for control outlines, icons that carry
  meaning, and the focus ring;
- every interaction state: rest, hover, focus, pressed, selected, disabled, busy, error;
- reduced motion, reduced transparency, `forced-colors`;
- phones, tablets, desktop windows, and zoom to 400 per cent;
- scrolling and opening a sheet on a lower-powered computer and an older phone, without dropped frames
  that a person notices.

What can be checked by a machine runs in CI. The rest is recorded with the devices it was done on.

### 8. One set of shared parts, and a gallery of them

- **The shared parts carry the look.** Panes, page headers, toolbars, lists, menus, choices, sheets,
  inspectors, saving status, and the rest of DESIGN.md P12 belong to `@ekklesia/ui`. The shell and the
  modules use those, and nobody builds a second one. ADR 0039 waited for two independent consumers
  before it admitted an element. The shell and three first-party modules now exist, and DESIGN.md P12
  is the list that has been shown to be needed.
- **A gallery shows the real components,** every one in every state, in light and dark, at each amount of
  glass, on several backgrounds. It is made of the published components themselves, never drawings
  of them. **It is the canonical visual reference** for Core and for modules: where a picture in a
  document disagrees with it, the gallery wins.
- The gallery is a private workspace package that imports only the public packages. It is not published to npm,
  and is not in the installation's image. The checks of section 7 run against it. Its place in the
  repository, and the boundary rule for it, come with the pull request that adds it.

### 9. What changes in earlier decisions

| Decision | What changes | What stays |
| --- | --- | --- |
| 0039, "the semantic token registry" | The registry gains `material.*`, `atmosphere.*`, and one larger corner for panes. The heading sizes get new values | One registry, semantic names, inheritance into isolated roots; modules never define a global token |
| 0039, "the foundational elements" | Admission: the list in DESIGN.md P12 replaces "two independent consumers" as the test | Thin and accessible over the real HTML element; status never by colour alone |
| 0039, Deferred | A documentation site is no longer deferred: it is the gallery | A theme editor and density modes stay deferred |
| 0046, "How installations configure it" | A church's visual identity also has a background and an amount of glass | The principle: product branding is never forced, and with nothing configured the wording is neutral. With no choice made, the background is a neutral ready-made one that names nothing |
| 0060, "A token may vary…" | A token may also vary by the amount of glass, resolved in CSS from one root attribute, as appearance and motion are | Light, dark, System, reduced motion, the pre-paint step, radius |
| 0060, "Contrast is tested" | Pairs are also tested over backgrounds (section 7) | The existing pairs |
| 0062, the preferences | One more nullable column for the person's amount of glass, with a `CHECK`; null means System | One table, one route, each person only their own, and the cache |
| 0102 §9 | Branding also stores the background and the amount of glass, each with its own revision; the public presentation returns them | The owner's gate, the trusted `Origin`, an audit record for each change, the logo's rules, and that the page's bytes and `ETag` do not change |
| 0129 §1 | Settings → Branding also holds the background and the amount of glass | The name's and the logo's behaviour; the sidebar's branding choice stays in Settings → Navigation (0134) |

ADR 0040, 0059, 0066, and 0134 are not changed. The colour of #297 keeps its own decision, and the
second logo (0133) and the default logo (0144) are separate and unaffected.

### 10. Modules that have not moved yet

Every module built today must stay readable and usable in a Windowlight shell, with no new release.

- **The host puts one Dense pane behind it,** the size of the page area. The module draws on it exactly
  as it draws on the page today.
- **The tokens it already uses keep their names and their meaning.** `background.*`, `text.*`,
  `border.*`, and `accent.*` stay opaque values that are readable on that pane, in light and dark.
- **A module that draws its own panes says so in its manifest,** in one optional field of the first
  manifest version written after this decision is accepted. The host knows it before it mounts
  anything, so nothing flashes. It is never guessed from a version number or from the page.
  Manifest version 11 is not changed for it.
- This is a public contract change: Core first and released, then each module against that release.

## Alternatives

- **Make the window light part of every page.** Rejected by the maintainer: a church with another
  background, or none, would have a lesser product.
- **One transparency setting that everything multiplies.** Rejected: it cannot keep a form readable
  and a navigation airy at the same time.
- **Freeze the opacities in this ADR.** Rejected by the maintainer: they need to be seen in real
  rendering first.
- **Restrict churches to pictures we supply.** Rejected: recognising your own church is the point.
- **Measure the picture on the server.** Rejected: it would need an image decoder in the API's process.
- **Measure once, when the picture is chosen, and store the numbers.** This was the first draft. Rejected in
  review: Core cannot check them, and numbers that are wrong but within bounds would make a church's
  pages hard to read, with Solid as the only way out and only for those who know of it.
- **Use the safe strength for every picture.** Rejected: most pictures need much less, and would lose what
  the church chose them for.
- **Turn glass off by itself on slow computers.** Rejected for the reasons in section 7.
- **A separate look for each module.** Rejected: one product.

## Consequences

- The tokens and shared parts change first, then the gallery, then the shell's navigation, Branding,
  and Settings, then keeping your place (0147), then each module. DESIGN.md P13 has the order.
- **One Core migration** adds the preference column, and one adds the background and the amount of glass.
  Their numbers are given when they are built.
- `@ekklesia/ui` and `@ekklesia/design-tokens` grow, in new minor versions. Nothing is removed or renamed.
- Sign-in loads one more public file. It is at most 1 MiB, cached by digest, and never waited for. Each page
  load measures it once. The result is kept in memory, never stored.
- Two audit actions are added to the one registry: the background, and the amount of glass.
- Visual checks become part of CI. They need a browser there, which the integration jobs already have.

## Deferred

- Backgrounds that follow the season or the church year.
- A background per module or per page, or one a person chooses for themselves.
- Giving modules the church's name and logo (#377), and drawing them on displays.
- Windowlight on displays and in the member app.
- Desktop clients.
