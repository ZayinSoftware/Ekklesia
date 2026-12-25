import type { EkklesiaHostConfig } from "../host-protocol.js";
import {
  type InstallationPresentation,
  type InstallationSettings,
  NEUTRAL_PRESENTATION,
  readInstallationPresentation,
  type SidebarChoice,
} from "../installation-protocol.js";

/**
 * Where the church's name and logo appear in the shell, and what shows when none is set (ADR 0102
 * §9, DESIGN.md §2.1, §4.2). The platform has no name or mark of its own to put in their place
 * (ADR 0046): with nothing set, every screen uses neutral wording and shows no logo.
 *
 * The sidebar choice applies to the sidebar alone. Sign-in, password recovery, verification, the
 * browser tab, and a display's pairing screen show the name and the logo whenever they are set, for
 * every choice, `name` and `hidden` included (the maintainer's decision, 2026-12-05).
 */

/** What the sidebar's identity card shows. Absent: no card at all, and no space kept for one. */
export interface SidebarBrand {
  readonly name?: string;
  readonly logoUrl?: string;
}

/**
 * The sidebar's identity card for this presentation.
 *
 * - `name`: the name. `logo`: the logo, or the name until there is a logo. `both`: whichever of the
 *   two are set. `hidden`: nothing.
 * - On the collapsed rail only a logo fits: the logo when the choice shows it, otherwise nothing.
 */
export function sidebarBrand(
  presentation: InstallationPresentation,
  collapsed: boolean,
): SidebarBrand | undefined {
  const { name, sidebar } = presentation;
  const logoUrl = presentation.logo?.url ?? null;
  const showsLogo = (sidebar === "logo" || sidebar === "both") && logoUrl !== null;
  if (collapsed) {
    return showsLogo ? { logoUrl } : undefined;
  }
  const showsName =
    name !== null &&
    (sidebar === "name" || sidebar === "both" || (sidebar === "logo" && !showsLogo));
  if (!showsLogo && !showsName) {
    return undefined;
  }
  return {
    ...(showsLogo ? { logoUrl } : {}),
    ...(showsName ? { name } : {}),
  };
}

/** The browser tab: "page · name", or the page alone when no name is set. */
export function titleWithName(title: string, presentation: InstallationPresentation): string {
  return presentation.name === null ? title : `${title} · ${presentation.name}`;
}

/** How each sidebar choice is named in Settings → Navigation (ADR 0134). */
export const SIDEBAR_CHOICE_LABEL: Readonly<Record<SidebarChoice, string>> = Object.freeze({
  both: "Name and logo",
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
  readonly sidebarRevision: number;
}

export function shellIdentity(presentation: InstallationPresentation): ShellIdentity {
  return { logoRevision: -1, nameRevision: -1, presentation, sidebarRevision: -1 };
}

/**
 * The identity once the shell has seen these settings, from any page's read or change. Each field
 * takes the settings' value only when its revision is at least the one shown. An answer that arrives
 * late, such as a save on a page the owner has since left, or a read that began before another
 * change, never puts back an older name, logo, or sidebar choice; a field it is newer for still shows.
 */
export function reconcileIdentity(
  shown: ShellIdentity,
  settings: InstallationSettings,
): ShellIdentity {
  const name = settings.nameRevision >= shown.nameRevision;
  const logo = settings.logoRevision >= shown.logoRevision;
  const sidebar = settings.sidebarRevision >= shown.sidebarRevision;
  return {
    logoRevision: logo ? settings.logoRevision : shown.logoRevision,
    nameRevision: name ? settings.nameRevision : shown.nameRevision,
    presentation: {
      logo: logo ? settings.logo : shown.presentation.logo,
      name: name ? settings.name : shown.presentation.name,
      sidebar: sidebar ? settings.sidebar : shown.presentation.sidebar,
    },
    sidebarRevision: sidebar ? settings.sidebarRevision : shown.sidebarRevision,
  };
}
