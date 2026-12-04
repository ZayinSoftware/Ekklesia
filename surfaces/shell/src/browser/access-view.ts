import type {
  HostCatalogPermission,
  HostEffectiveAccess,
  HostPermissionAccess,
} from "../access-protocol.js";
import {
  type CopyContext,
  endsText,
  nearMissText,
  outcomeText,
  scopePhrase,
  sourceText,
} from "./access-copy.js";

/**
 * How an effective-access listing is shown (ADR 0092, ADR 0097 design §1.5, §3.5, §3.13): the
 * evaluator's own answer, arranged for reading. Nothing here decides access: every line is a source
 * or a near miss the server sent, phrased, and the browser computes nothing about what an Account can
 * do (design §8 P6).
 *
 * **The §1.5 rule.** A listing names no scope, so a permission held only at a scope arrives as a near
 * miss with `why: "other-scope"`. One of kind `role`, `grant`, or `relationship-grant` is a **holding
 * at that scope**: shown among what the Account can do ("Only in «label»"), never as limited or
 * ended. Every other near miss, and a refused outcome, is limited or ended.
 */

export type AccessFilter = "can" | "limited" | "all";

export interface AccessLine {
  readonly text: string;
  /** The Account's own stored scope, for Technical details only (Your access, unlabelled). */
  readonly ownScope?: string;
}

export interface AccessEntry {
  readonly permission: string;
  readonly title: string;
  /** What the Account can do with it: its sources, and its holdings at a scope. */
  readonly can: readonly AccessLine[];
  /** What is limited or ended: refused outcomes and the other near misses. */
  readonly limited: readonly AccessLine[];
}

export interface AccessGroup {
  readonly key: string;
  readonly name: string;
  readonly entries: readonly AccessEntry[];
}

const HOLDING_KINDS: ReadonlySet<string> = new Set(["role", "grant", "relationship-grant"]);

/** Whether a near miss is a holding at a scope, under §1.5. */
export function isHolding(nearMiss: { readonly why: string; readonly kind: string }): boolean {
  return nearMiss.why === "other-scope" && HOLDING_KINDS.has(nearMiss.kind);
}

/** One line from its parts, joined by " · ", every part after the first starting in lower case: the
 * same line wherever a source or near miss is described. */
export function joined(parts: readonly (string | undefined)[]): string {
  const present = parts.filter((part): part is string => part !== undefined && part !== "");
  return present
    .map((part, index) => (index === 0 ? part : `${part[0]?.toLowerCase() ?? ""}${part.slice(1)}`))
    .join(" · ");
}

function ownScopeOf(scope: {
  readonly kind: string;
  readonly id?: string;
  readonly label?: string;
}) {
  return scope.kind === "own" && scope.label === undefined && scope.id !== undefined
    ? { ownScope: scope.id }
    : {};
}

/** One permission's lines, under §1.5. */
export function entryOf(
  access: HostPermissionAccess,
  context: CopyContext,
  title: string,
): AccessEntry {
  const can: AccessLine[] = [];
  const limited: AccessLine[] = [];
  for (const source of access.sources) {
    can.push({
      text: joined([
        scopePhrase(source.scope, context.voice),
        sourceText({ ...source, baseline: access.baseline }, context),
        endsText(source.expiresAt, context),
      ]),
      ...ownScopeOf(source.scope),
    });
  }
  for (const nearMiss of access.nearMisses) {
    if (isHolding(nearMiss)) {
      can.push({
        text: joined([
          scopePhrase(nearMiss.scope, context.voice) ?? "Only in another area",
          sourceText(nearMiss, context),
          endsText(nearMiss.expiresAt, context),
        ]),
        ...ownScopeOf(nearMiss.scope),
      });
    } else {
      limited.push({
        text: joined([nearMissText(nearMiss, context, "listing"), sourceText(nearMiss, context)]),
      });
    }
  }
  if (!access.allowed && can.length === 0 && access.outcome !== "no-source") {
    limited.unshift({ text: outcomeText(access.outcome, context.voice) });
  }
  if (!access.allowed && can.length === 0 && limited.length === 0) {
    limited.push({ text: outcomeText(access.outcome, context.voice) });
  }
  if (!access.registered) {
    limited.push({ text: "Its module isn't installed now" });
  }
  return Object.freeze({
    can: Object.freeze(can),
    limited: Object.freeze(limited),
    permission: access.permission,
    title,
  });
}

/** Where a permission belongs: its catalog module, or (without the catalog) the module id its own
 * id begins with. Core's are Platform. */
export interface ModuleNamer {
  readonly catalog?: ReadonlyMap<string, HostCatalogPermission>;
  /** Running modules' names from the navigation, by id. */
  readonly moduleName?: (moduleId: string) => string | undefined;
}

const PLATFORM = "Platform";

export function moduleOf(
  permissionId: string,
  namer: ModuleNamer,
): { readonly key: string; readonly name: string } {
  const entry = namer.catalog?.get(permissionId);
  if (entry !== undefined) {
    if (entry.module === null) {
      return { key: "", name: PLATFORM };
    }
    return {
      key: entry.module.id,
      name: entry.module.name ?? namer.moduleName?.(entry.module.id) ?? entry.module.id,
    };
  }
  const prefix = permissionId.split(".")[0] ?? permissionId;
  if (prefix === "core") {
    return { key: "", name: PLATFORM };
  }
  return { key: prefix, name: namer.moduleName?.(prefix) ?? prefix };
}

/** Whether an entry shows under a filter. */
export function shows(entry: AccessEntry, filter: AccessFilter): boolean {
  return filter === "all"
    ? entry.can.length + entry.limited.length > 0
    : filter === "can"
      ? entry.can.length > 0
      : entry.limited.length > 0;
}

/** The listing, grouped by module, the groups by name with Platform last, each group's entries by
 * title. */
export function groupedAccess(
  access: HostEffectiveAccess,
  context: CopyContext,
  namer: ModuleNamer,
  filter: AccessFilter,
): readonly AccessGroup[] {
  const groups = new Map<string, { name: string; entries: AccessEntry[] }>();
  for (const permission of access.permissions) {
    const title =
      permission.description ??
      namer.catalog?.get(permission.permission)?.description ??
      "A permission that isn't installed now";
    const entry = entryOf(permission, context, title);
    if (!shows(entry, filter)) {
      continue;
    }
    const module = moduleOf(permission.permission, namer);
    const group = groups.get(module.key) ?? { entries: [], name: module.name };
    group.entries.push(entry);
    groups.set(module.key, group);
  }
  return Object.freeze(
    [...groups.entries()]
      .sort(([aKey, a], [bKey, b]) =>
        aKey === "" ? 1 : bKey === "" ? -1 : a.name.localeCompare(b.name),
      )
      .map(([key, group]) =>
        Object.freeze({
          entries: Object.freeze([...group.entries].sort((a, b) => a.title.localeCompare(b.title))),
          key,
          name: group.name,
        }),
      ),
  );
}

/** Whether the platform owner's bypass is what this listing shows (design §3.13's first line). */
export function isOwnerListing(access: HostEffectiveAccess): boolean {
  return (
    access.permissions.length > 0 &&
    access.permissions.every((permission) =>
      permission.sources.some((source) => source.kind === "platform-owner"),
    )
  );
}

/** The labelled scopes where the viewer holds a management permission, for "You manage access in"
 * (design §3.12): display only, from their own listing, under §1.5. Unlabelled ones are left out. */
export function managedAreas(
  own: HostEffectiveAccess,
  management: readonly string[],
): readonly string[] {
  const labels = new Set<string>();
  for (const permission of own.permissions) {
    if (!management.includes(permission.permission)) {
      continue;
    }
    for (const line of [...permission.sources, ...permission.nearMisses.filter(isHolding)]) {
      if (line.scope.kind === "own" && line.scope.label !== undefined) {
        labels.add(line.scope.label);
      } else if (line.scope.kind === "labelled") {
        labels.add(line.scope.label);
      }
    }
  }
  return Object.freeze([...labels].sort((a, b) => a.localeCompare(b)));
}
