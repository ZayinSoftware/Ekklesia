import type { ReactElement } from "react";
import type { InstallationPresentation, SidebarChoice } from "../installation-protocol.js";
import { sidebarBrand } from "./branding.js";
import { ShellBrand } from "./ShellNavigation.js";
import { ShellIcon } from "./shell-icons.js";

/**
 * A miniature of the top of the sidebar as it would be with one sidebar choice, for Settings →
 * Branding (ADR 0102 §9, DESIGN.md §4.2).
 *
 * It is drawn by the sidebar's own parts at the sidebar's own width, then shrunk by the stylesheet:
 * the same identity card (`ShellBrand`, which decides what shows through `sidebarBrand`), the same top
 * row with the collapse button at its end, and the navigation as plain bars beneath. So a long name
 * wraps where it would wrap, a logo keeps the shape and size it would have, and a choice that would
 * show nothing shows nothing: with no logo yet, the logo choices show the name, as the sidebar does,
 * never a stand-in logo. Hidden leaves the collapse button alone in its row, as the sidebar does.
 *
 * Decorative: the option's label names it, and the whole miniature is hidden from assistive
 * technology by the card it sits in.
 */
export function SidebarPreview(props: {
  readonly presentation: InstallationPresentation;
  readonly choice: SidebarChoice;
}): ReactElement {
  const presentation: InstallationPresentation = { ...props.presentation, sidebar: props.choice };
  return (
    <span className="ek-shell-sidebar-preview" data-choice={props.choice}>
      <span className="ek-shell-sidebar-preview__frame">
        <span className="ek-shell-sidebar__top">
          <ShellBrand collapsed={false} decorative presentation={presentation} />
          <span className="ek-shell-sidebar__control ek-shell-sidebar-preview__toggle">
            <ShellIcon name="collapseSidebar" />
          </span>
        </span>
        <span className="ek-shell-sidebar-preview__nav">
          {[0, 1, 2, 3].map((row) => (
            <span
              className="ek-shell-sidebar-preview__item"
              data-current={row === 0 ? "true" : undefined}
              key={row}
            >
              <span className="ek-shell-sidebar-preview__icon" />
              <span className="ek-shell-sidebar-preview__bar" />
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

/**
 * What a sidebar choice's card says beneath its label, only when the choice can't show what it names
 * yet: it is the same `sidebarBrand` the sidebar uses that decides, so the words match the picture.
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
  const wantsLogo = choice === "logo" || choice === "both";
  const missingName = wantsName && shown?.name === undefined;
  const missingLogo = wantsLogo && shown?.logoUrl === undefined;
  if (choice === "logo" && missingLogo) {
    return shown?.name === undefined ? "No logo yet" : "Shows the name until there's a logo";
  }
  if (missingName && missingLogo) {
    return "No name or logo yet";
  }
  if (missingLogo) {
    return "No logo yet";
  }
  if (missingName) {
    return "No name yet";
  }
  return undefined;
}
