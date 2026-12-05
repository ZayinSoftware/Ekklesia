import type { InstallationPresentation, SidebarChoice } from "../installation-protocol.js";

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

/** How each sidebar choice is named in Settings → Branding. */
export const SIDEBAR_CHOICE_LABEL: Readonly<Record<SidebarChoice, string>> = Object.freeze({
  both: "Name and logo",
  hidden: "Hidden",
  logo: "Logo only",
  name: "Name only",
});
