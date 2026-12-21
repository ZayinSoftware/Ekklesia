import type { ReactElement } from "react";
import type { InstallationPresentation, SidebarChoice } from "../installation-protocol.js";
import { sidebarBrand } from "./branding.js";
import { ShellBrand } from "./ShellNavigation.js";

/**
 * A small picture of the sidebar with one sidebar choice, for Settings → Branding (ADR 0102 §9,
 * DESIGN.md §4.2): the church's identity card at the top, set off by a line, and the navigation as
 * plain rows beneath.
 *
 * The card is the sidebar's own (`ShellBrand`, which decides what shows through `sidebarBrand`), with
 * this church's name and logos, so the picture shows what the choice really does: Compact logo only
 * and Full logo only show that logo, Name and logo the compact one beside the name, each logo standing
 * in for the other when it is the only one (ADR 0133); a long name wraps and stops where it would, a
 * wordmark goes above the name, and with no logo yet the logo choices show the name, as the sidebar
 * does, never a stand-in logo. Hidden shows no card and keeps no room for one: the rows start at the
 * top.
 *
 * Decorative: the option's label names it, and the whole picture is hidden from assistive
 * technology by the card it sits in.
 */
export function SidebarPreview(props: {
  readonly presentation: InstallationPresentation;
  readonly choice: SidebarChoice;
}): ReactElement {
  const presentation: InstallationPresentation = { ...props.presentation, sidebar: props.choice };
  return (
    <span className="ek-shell-sidebar-preview" data-choice={props.choice}>
      {/* Empty when there is no card (Hidden, or nothing set yet), and then not drawn at all. */}
      <span className="ek-shell-sidebar-preview__brand">
        <ShellBrand collapsed={false} decorative presentation={presentation} />
      </span>
      <span className="ek-shell-sidebar-preview__nav">
        {[0, 1, 2].map((row) => (
          <span className="ek-shell-sidebar-preview__item" key={row}>
            <span className="ek-shell-sidebar-preview__icon" />
            <span className="ek-shell-sidebar-preview__bar" />
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * What a sidebar choice's card says beneath its label, only when the choice can't show what it names
 * yet: it is the same `sidebarBrand` the sidebar uses that decides, so the words match the picture.
 * The picture shows what stands in (the other logo, or the name until there is a logo), so the words
 * only say what is missing, in a few words that fit one line beneath a narrow card's label.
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
  /** The logo this choice names; `both` names the compact one, beside the name. */
  const wanted = choice === "logo" ? "full" : choice === "name" ? undefined : "compact";
  const missingName = wantsName && shown?.name === undefined;
  const missingLogo = wanted !== undefined && shown?.logo === undefined;
  if (missingName && missingLogo) {
    return "No name or logo yet";
  }
  if (missingName) {
    return "No name yet";
  }
  if (missingLogo) {
    return "No logo yet";
  }
  if (wanted !== undefined && shown?.logo !== wanted) {
    return wanted === "full" ? "No full logo yet" : "No compact logo yet";
  }
  return undefined;
}
