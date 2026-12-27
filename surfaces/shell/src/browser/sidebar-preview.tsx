import type { ReactElement } from "react";
import type { InstallationPresentation, SidebarChoice } from "../installation-protocol.js";
import { sidebarBrand } from "./branding.js";
import { ModuleIcon } from "./module-icon.js";
import { ShellBrand } from "./ShellNavigation.js";
import { ShellIcon } from "./shell-icons.js";

/** A module as the picture names it: its name and its icon, as the sidebar draws them. */
export interface SidebarPreviewModule {
  readonly id: string;
  readonly name: string;
  readonly icon: string | undefined;
}

/** How many modules the picture lists beneath Overview: enough to read as the sidebar. */
const PREVIEW_MODULES = 2;

/**
 * A picture of the top of the sidebar with one sidebar choice, for Settings → Navigation (ADR 0102
 * §9, ADR 0134, DESIGN.md §4.2): the church's identity card, and beneath it the first rows of the
 * navigation, Overview first and marked as the page shown, then the first modules.
 *
 * The card is the sidebar's own (`ShellBrand`, which decides what shows through `sidebarBrand`), with
 * this church's name and logos, so the picture shows what the choice really does: Logo and Icon show
 * that logo, Name and icon the icon beside the name, each logo standing in for the other when it is
 * the only one (ADR 0133); a long name wraps and stops where it would, a
 * wordmark goes above the name, and what stands in until there is a name or a logo is what the
 * sidebar shows (ADR 0144). Hidden shows no card and keeps no room for one: the rows start at the
 * top.
 *
 * Decorative: the choices beside it name what it shows, so the page hides the whole picture from
 * assistive technology.
 */
export function SidebarPreview(props: {
  readonly presentation: InstallationPresentation;
  readonly choice: SidebarChoice;
  /** The installation's modules, in the sidebar's order. Without them, Overview stands alone. */
  readonly modules?: readonly SidebarPreviewModule[];
}): ReactElement {
  const presentation: InstallationPresentation = { ...props.presentation, sidebar: props.choice };
  return (
    <span className="ek-shell-sidebar-preview" data-choice={props.choice}>
      {/* Empty when there is no card (Hidden, or nothing set yet), and then not drawn at all. */}
      <span className="ek-shell-sidebar-preview__brand">
        <ShellBrand collapsed={false} decorative presentation={presentation} />
      </span>
      <span className="ek-shell-sidebar-preview__nav">
        <span className="ek-shell-sidebar-preview__item" data-current="true">
          <ShellIcon name="overview" />
          <span className="ek-shell-sidebar-preview__label">Overview</span>
        </span>
        {(props.modules ?? []).slice(0, PREVIEW_MODULES).map((module) => (
          <span className="ek-shell-sidebar-preview__item" key={module.id}>
            <ModuleIcon icon={module.icon} />
            <span className="ek-shell-sidebar-preview__label">{module.name}</span>
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * What the sidebar choice says beneath the choices, only when the one picked can't show what it names
 * yet: it is the same `sidebarBrand` the sidebar uses that decides, so the words match the picture.
 * The picture shows what stands in (the other logo, or the name until there is a logo), so the words
 * only say what is missing, in a few words.
 */
export function sidebarChoiceNote(
  presentation: InstallationPresentation,
  choice: SidebarChoice,
): string | undefined {
  if (choice === "hidden") {
    return undefined;
  }
  const shown = sidebarBrand({ ...presentation, sidebar: choice }, false);
  const wantsName = choice === "name" || choice === "both";
  /** The logo this choice names; `both` names the compact one (the Icon), beside the name. */
  const wanted = choice === "logo" ? "full" : choice === "name" ? undefined : "compact";
  const word = wanted === "full" ? "logo" : "icon";
  // The product's name and icon may stand in (ADR 0144); neither is the church's.
  const missingName = wantsName && (presentation.name === null || shown?.name === undefined);
  const missingLogo = wanted !== undefined && shown?.logo !== wanted;
  if (missingName && missingLogo) {
    return `No name or ${word} yet`;
  }
  if (missingName) {
    return "No name yet";
  }
  if (missingLogo) {
    return `No ${word} yet`;
  }
  return undefined;
}
