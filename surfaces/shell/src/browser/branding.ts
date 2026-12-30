import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  type InstallationPresentation,
  type InstallationSettings,
  NEUTRAL_PRESENTATION,
  readInstallationPresentation,
  type SidebarChoice,
} from "../installation-protocol.js";
import { PRODUCT_NAME } from "./product-identity.js";

/**
 * Where the church's name and logos appear in the shell, and what shows when none is set (ADR 0102
 * §9, ADR 0133, ADR 0144, DESIGN.md §2.1, §4.2).
 *
 * Until the church sets its own, the product's name and icon stand in for them in the Dashboard, on
 * its sign-in pages and in the browser tab (ADR 0144):
 *
 * - **Both**, while the church has set nothing: no name and no logo.
 * - **The icon alone, beside the church's name**, in the sidebar's *Name and icon*, until the church has
 *   a logo of either kind. Nowhere else does the product's icon sit with the church's name.
 *
 * Whatever the church sets always comes first. When the server hasn't said what the church set
 * (`unknown`), nothing stands in: every screen uses neutral wording and shows no logo.
 *
 * The church has up to two logos (ADR 0133), neither ranked above the other: its full logo or
 * wordmark, which the UI calls its Logo, and a compact one, a smaller emblem, which the UI calls its
 * Icon. The sidebar shows the one its choice names;
 * every place uses the other when only that one is set, so an installation with one logo shows it
 * everywhere it did before, and removing a logo never leaves a place blank that the name or the other
 * logo can fill.
 *
 * The sidebar choice applies to the sidebar alone. Sign-in, password recovery, verification, the
 * browser tab, and a display's pairing screen show the name and a logo whenever they are set, for
 * every choice, `name` and `hidden` included (the maintainer's decision, 2026-12-05).
 */

/** Which of the church's two logos (ADR 0133). */
export type LogoKind = "full" | "compact";

/** What the sidebar's identity card shows. Absent: no card at all, and no space kept for one. */
export interface SidebarBrand {
  readonly name?: string;
  readonly logoUrl?: string;
  /** Which of the two logos `logoUrl` is. */
  readonly logo?: LogoKind;
  /** The product's icon, standing in for the church's. Never with `logoUrl`. */
  readonly productIcon?: true;
}

function hasLogo(presentation: InstallationPresentation): boolean {
  return presentation.logo !== null || presentation.compactLogo !== null;
}

/** Whether the church has set nothing of its own, so the product's name and icon stand in for it. */
export function showsProduct(presentation: InstallationPresentation): boolean {
  return presentation.unknown !== true && presentation.name === null && !hasLogo(presentation);
}

/** Whether the product's icon stands in for the church's Icon on Settings → Branding: until there is a
 * logo of either kind, since either one shows wherever an icon does. */
export function showsProductIcon(presentation: InstallationPresentation): boolean {
  return presentation.unknown !== true && !hasLogo(presentation);
}

/** The name to show: the church's, or the product's while the church has set nothing. */
export function shownName(presentation: InstallationPresentation): string | null {
  return showsProduct(presentation) ? PRODUCT_NAME : presentation.name;
}

/** A logo, the one wanted first: its URL and which one it is, or `undefined` when neither is set. */
function preferred(
  presentation: InstallationPresentation,
  first: LogoKind,
): Pick<SidebarBrand, "logo" | "logoUrl"> | undefined {
  const full = presentation.logo?.url;
  const compact = presentation.compactLogo?.url;
  const order =
    first === "full"
      ? ([
          ["full", full],
          ["compact", compact],
        ] as const)
      : ([
          ["compact", compact],
          ["full", full],
        ] as const);
  for (const [logo, logoUrl] of order) {
    if (logoUrl !== undefined) {
      return { logo, logoUrl };
    }
  }
  return undefined;
}

/**
 * The sidebar's identity card for this presentation (ADR 0133 §3, ADR 0144 §2).
 *
 * Expanded:
 * - `name`: the name.
 * - `compact-logo` (Icon): the compact logo alone; the full logo when it is the only one; the name until
 *   there is a logo.
 * - `logo` (Logo): the full logo alone, with room to show in full; the compact logo when it
 *   is the only one; the name until there is a logo.
 * - `both` (Name and icon): the compact logo beside the name; the full logo when it is the only one; whichever of a
 *   logo and the name are set.
 * - `hidden`: nothing, and no space kept for it.
 *
 * Collapsed, only a small square fits: the compact logo, or the full logo when it is the only one,
 * for both logo choices and `both`. Nothing for `name` and `hidden`.
 *
 * The product's icon stands in for a logo in `both` until there is one, and in both logo choices
 * while the church has set nothing at all: once it has a name, that comes first there. `logo` with
 * nothing set shows the product's name beside its icon.
 */
export function sidebarBrand(
  presentation: InstallationPresentation,
  collapsed: boolean,
): SidebarBrand | undefined {
  const { sidebar } = presentation;
  const name = shownName(presentation);
  if (sidebar === "hidden") {
    return undefined;
  }
  if (sidebar === "name") {
    return collapsed || name === null ? undefined : { name };
  }
  const nothingSet = showsProduct(presentation);
  const productIcon =
    nothingSet || (sidebar === "both" && showsProductIcon(presentation))
      ? ({ productIcon: true } as const)
      : undefined;
  if (collapsed) {
    return preferred(presentation, "compact") ?? productIcon;
  }
  const logo = preferred(presentation, sidebar === "logo" ? "full" : "compact") ?? productIcon;
  const showsName =
    name !== null &&
    (sidebar === "both" || logo === undefined || (nothingSet && sidebar === "logo"));
  if (logo === undefined && !showsName) {
    return undefined;
  }
  return { ...logo, ...(showsName ? { name } : {}) };
}

/**
 * The logo on sign-in, password recovery and verification: the full logo, the church's whole
 * identity above the heading, or the compact logo when it is the only one (ADR 0133 §3).
 */
export function identityLogoUrl(presentation: InstallationPresentation): string | null {
  return preferred(presentation, "full")?.logoUrl ?? null;
}

/** The browser tab: "page · name", or the page alone when there is no name to show. */
export function titleWithName(title: string, presentation: InstallationPresentation): string {
  const name = shownName(presentation);
  return name === null ? title : `${title} · ${name}`;
}

/** How each sidebar choice is named in Settings → Navigation (ADR 0134). */
export const SIDEBAR_CHOICE_LABEL: Readonly<Record<SidebarChoice, string>> = Object.freeze({
  both: "Name and icon",
  "compact-logo": "Icon",
  hidden: "Hidden",
  logo: "Logo",
  name: "Name",
});

/**
 * How long the first screen waits for the church's name and logo once it knows who is signed in. Both
 * are asked for at once, so a healthy API adds no wait at all; a slow or stalled one delays sign-in by
 * at most this. Past it the read is abandoned, and this page load uses neutral wording, as when the
 * read fails: the identity is never a condition for signing in. Not shown late, so a sign-in form a
 * person is already typing in never moves.
 */
export const IDENTITY_WAIT_MS = 1000;

/**
 * Starts reading the presentation, and returns how to wait for it: `within()` settles with the
 * presentation, or with the neutral one if the read fails, or if it hasn't answered `IDENTITY_WAIT_MS`
 * after `within()` was called, abandoning the read then. Aborting `signal` abandons it too.
 */
export function startPresentationRead(
  config: EkklesiaHostConfig,
  signal: AbortSignal,
): { readonly within: () => Promise<InstallationPresentation> } {
  const controller = new AbortController();
  const abandon = (): void => controller.abort();
  signal.addEventListener("abort", abandon, { once: true });
  const read = readInstallationPresentation(config, controller.signal).catch(
    () => NEUTRAL_PRESENTATION,
  );
  return {
    within: () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<InstallationPresentation>((resolve) => {
        timer = setTimeout(() => {
          abandon();
          resolve(NEUTRAL_PRESENTATION);
        }, IDENTITY_WAIT_MS);
      });
      return Promise.race([read, late]).finally(() => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abandon);
      });
    },
  };
}

/**
 * The identity the shell shows, with the revision of each field in the settings it came from. The
 * public presentation carries no revisions, so what it gave counts as older than any settings.
 */
export interface ShellIdentity {
  readonly presentation: InstallationPresentation;
  readonly nameRevision: number;
  readonly logoRevision: number;
  readonly compactLogoRevision: number;
  readonly sidebarRevision: number;
}

export function shellIdentity(presentation: InstallationPresentation): ShellIdentity {
  return {
    compactLogoRevision: -1,
    logoRevision: -1,
    nameRevision: -1,
    presentation,
    sidebarRevision: -1,
  };
}

/**
 * The identity once the shell has seen these settings, from any page's read or change. Each field
 * takes the settings' value only when its revision is at least the one shown. An answer that arrives
 * late, such as a save on a page the owner has since left, or a read that began before another
 * change, never puts back an older name, logo, or sidebar choice; a field it is newer for still shows.
 * Each logo is a field of its own.
 */
export function reconcileIdentity(
  shown: ShellIdentity,
  settings: InstallationSettings,
): ShellIdentity {
  const name = settings.nameRevision >= shown.nameRevision;
  const logo = settings.logoRevision >= shown.logoRevision;
  const compactLogo = settings.compactLogoRevision >= shown.compactLogoRevision;
  const sidebar = settings.sidebarRevision >= shown.sidebarRevision;
  return {
    compactLogoRevision: compactLogo ? settings.compactLogoRevision : shown.compactLogoRevision,
    logoRevision: logo ? settings.logoRevision : shown.logoRevision,
    nameRevision: name ? settings.nameRevision : shown.nameRevision,
    presentation: {
      compactLogo: compactLogo ? settings.compactLogo : shown.presentation.compactLogo,
      logo: logo ? settings.logo : shown.presentation.logo,
      name: name ? settings.name : shown.presentation.name,
      sidebar: sidebar ? settings.sidebar : shown.presentation.sidebar,
    },
    sidebarRevision: sidebar ? settings.sidebarRevision : shown.sidebarRevision,
  };
}
