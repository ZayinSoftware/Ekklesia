import type {
  NavigationLayout,
  NavigationLayoutGroup,
  NavigationLayoutModule,
} from "../host-protocol.js";

/**
 * Pure moves over the arrangement Settings → Navigation edits (ADR 0067). Every way of moving
 * something — the Move menu, the keyboard, a drag with a mouse or a finger — ends in one of these,
 * so they behave identically, and the page sends the result once, when the move is finished.
 *
 * A module moves whole: its pages are part of it and are never placed on their own.
 */

/** Where a module can be: one group, by id, or the modules in no group. */
export type ArrangementContainer = { readonly groupId: string } | "ungrouped";

export function sameContainer(left: ArrangementContainer, right: ArrangementContainer): boolean {
  return left === "ungrouped" || right === "ungrouped"
    ? left === right
    : left.groupId === right.groupId;
}

export function containerKey(container: ArrangementContainer): string {
  return container === "ungrouped" ? "ungrouped" : `group:${container.groupId}`;
}

function modulesIn(
  layout: NavigationLayout,
  container: ArrangementContainer,
): readonly NavigationLayoutModule[] | undefined {
  return container === "ungrouped"
    ? layout.ungrouped
    : layout.groups.find((group) => group.id === container.groupId)?.modules;
}

/** Where a module is now: its container and its position there. */
export function locateModule(
  layout: NavigationLayout,
  moduleId: string,
): { readonly container: ArrangementContainer; readonly index: number } | undefined {
  for (const group of layout.groups) {
    const index = group.modules.findIndex((module) => module.id === moduleId);
    if (index >= 0) {
      return { container: { groupId: group.id }, index };
    }
  }
  const index = layout.ungrouped.findIndex((module) => module.id === moduleId);
  return index >= 0 ? { container: "ungrouped", index } : undefined;
}

/**
 * The arrangement with one module moved to `index` in `to` — an index in the destination as it is
 * *after* the module has left where it was, clamped to the destination's length. Returns the same
 * arrangement when nothing would change, so a drop back where it started sends nothing.
 */
export function moveModule(
  layout: NavigationLayout,
  moduleId: string,
  to: ArrangementContainer,
  index: number,
): NavigationLayout {
  const from = locateModule(layout, moduleId);
  const destination = modulesIn(layout, to);
  if (from === undefined || destination === undefined) {
    return layout;
  }
  const moving = modulesIn(layout, from.container)?.[from.index];
  if (moving === undefined) {
    return layout;
  }
  const without = (modules: readonly NavigationLayoutModule[]) =>
    modules.filter((module) => module.id !== moduleId);
  const target = sameContainer(from.container, to) ? without(destination) : destination;
  const at = Math.max(0, Math.min(index, target.length));
  if (sameContainer(from.container, to) && at === from.index) {
    return layout;
  }
  const placed = [...target.slice(0, at), moving, ...target.slice(at)];
  const rebuild = (container: ArrangementContainer, modules: readonly NavigationLayoutModule[]) =>
    sameContainer(container, to)
      ? placed
      : sameContainer(container, from.container)
        ? without(modules)
        : modules;
  return Object.freeze({
    groups: Object.freeze(
      layout.groups.map(
        (group): NavigationLayoutGroup =>
          Object.freeze({
            ...group,
            modules: Object.freeze(rebuild({ groupId: group.id }, group.modules)),
          }),
      ),
    ),
    ungrouped: Object.freeze(rebuild("ungrouped", layout.ungrouped)),
  });
}

/** The arrangement with one group moved by `delta` places, clamped; unchanged when it cannot move. */
export function moveGroup(
  layout: NavigationLayout,
  groupId: string,
  delta: number,
): NavigationLayout {
  const from = layout.groups.findIndex((group) => group.id === groupId);
  const to = Math.max(0, Math.min(from + delta, layout.groups.length - 1));
  const moving = layout.groups[from];
  if (from < 0 || moving === undefined || to === from) {
    return layout;
  }
  const groups = layout.groups.filter((group) => group.id !== groupId);
  groups.splice(to, 0, moving);
  return Object.freeze({ groups: Object.freeze(groups), ungrouped: layout.ungrouped });
}

/** What a container is called to a person: a group's name, or "Ungrouped". */
export function containerName(layout: NavigationLayout, container: ArrangementContainer): string {
  return container === "ungrouped"
    ? "Ungrouped"
    : (layout.groups.find((group) => group.id === container.groupId)?.label ?? "a group");
}

/** What just happened to a module, for the page to announce: where it is now, and its position. */
export function describeModulePlace(layout: NavigationLayout, moduleId: string): string {
  const place = locateModule(layout, moduleId);
  const modules = place === undefined ? undefined : modulesIn(layout, place.container);
  const module = modules?.find((candidate) => candidate.id === moduleId);
  if (place === undefined || modules === undefined || module === undefined) {
    return "";
  }
  return `${module.name} is in ${containerName(layout, place.container)}, ${place.index + 1} of ${modules.length}.`;
}

/** What just happened to a group, for the page to announce. */
export function describeGroupPlace(layout: NavigationLayout, groupId: string): string {
  const index = layout.groups.findIndex((group) => group.id === groupId);
  const group = layout.groups[index];
  return group === undefined
    ? ""
    : `${group.label} is group ${index + 1} of ${layout.groups.length}.`;
}
