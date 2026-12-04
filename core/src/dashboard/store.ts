import { randomUUID } from "node:crypto";
import { MODULE_NAVIGATION_ICONS } from "@ekklesia/contracts";
import { asc, eq, isNull, sql } from "drizzle-orm";
import type { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  dashboardSchema,
  ekklesiaCoreDashboardGroup,
  ekklesiaCoreDashboardPlacement,
} from "./schema.js";

export type DashboardDrizzleDatabase = NodePgDatabase<typeof dashboardSchema>;

/**
 * A typed Drizzle view over an externally owned pool, exactly like `createAuthorizationDrizzleView`:
 * it never constructs, registers an error listener on, or closes a pool. The caller owns the pool
 * once, however many typed views it creates over it.
 */
export function createDashboardDrizzleView(pool: Pool): DashboardDrizzleDatabase {
  return drizzle(pool, { schema: dashboardSchema });
}

/** Bounds every stored ordering value. Wide enough that an administrator never runs out of room
 * between two entries, small enough that a client cannot store a value that surprises a later
 * integer column. Enforced identically by the store and by the HTTP surface, so there is one bound
 * rather than two that could drift. */
export const DASHBOARD_SORT_ORDER_MIN = 0;
export const DASHBOARD_SORT_ORDER_MAX = 1_000_000;

/** The longest group name, in characters (ADR 0067). A group name is a sidebar heading, so it is
 * bounded like a module's own page labels (manifest v9) rather than like a product name. */
export const DASHBOARD_GROUP_LABEL_MAX_LENGTH = 60;

/** The most groups an installation may have, and the most modules one arrangement may name. Both
 * far beyond any church's sidebar; they bound the work one request can ask for, and keep a whole
 * arrangement of the longest identifiers inside the platform's 16 KiB Core mutation body. */
export const DASHBOARD_GROUPS_MAX = 50;
export const DASHBOARD_LAYOUT_MODULES_MAX = 150;

/**
 * The icons a group may be drawn with (ADR 0067): the platform's curated Lucide set, the same one a
 * module's own icon comes from (`MODULE_NAVIGATION_ICONS`, ADR 0063). A bounded, platform-owned set
 * of names — never an SVG, a URL, or a component — so an icon can be nothing the Dashboard cannot
 * draw. A group without one is drawn with the generic folder.
 */
export const DASHBOARD_GROUP_ICONS: readonly string[] = MODULE_NAVIGATION_ICONS;

const groupIcons: ReadonlySet<string> = new Set(DASHBOARD_GROUP_ICONS);

export function isDashboardGroupIcon(value: unknown): value is string {
  return typeof value === "string" && groupIcons.has(value);
}

/** Lowercase kebab-case, matching `moduleIdSchema`'s grammar so the platform has one identifier
 * shape rather than two. Opaque: never displayed, never parsed for meaning, never re-derived from a
 * label. */
const GROUP_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const GROUP_ID_MAX_LENGTH = 64;

/** The one identifier grammar for both a group id and a placement's module id, exported so the HTTP
 * boundary rejects malformed input with a request error *before* reaching the store rather than
 * relying on mapping a store failure back to a status code — and so there is one grammar rather
 * than two that could drift. */
export function isValidDashboardIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= GROUP_ID_MAX_LENGTH && GROUP_ID_PATTERN.test(value)
  );
}

/**
 * Characters a group name may never contain: control characters, line and paragraph separators,
 * and the bidirectional overrides and isolates that can make a name read as something else. A name
 * is one line of plain text in a sidebar.
 */
const FORBIDDEN_LABEL_CHARACTERS = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

/** The one label rule, exported for the same reason as the identifier grammar. Returns the value the
 * store would persist — Unicode-composed (NFC) and trimmed — or `undefined` when the label is empty,
 * whitespace-only, too long, or contains a forbidden character. */
export function normalizeDashboardGroupLabel(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.normalize("NFC").trim();
  return trimmed.length === 0 ||
    [...trimmed].length > DASHBOARD_GROUP_LABEL_MAX_LENGTH ||
    FORBIDDEN_LABEL_CHARACTERS.test(trimmed)
    ? undefined
    : trimmed;
}

/**
 * What two group names are compared by when deciding whether they would look the same in the
 * sidebar: compatibility-composed (so a full-width "Ｍｅｄｉａ" is "Media"), lower-cased, and with
 * runs of whitespace treated as one space. "Media", "media", and "MEDIA  " are one name.
 */
export function dashboardGroupLabelKey(label: string): string {
  return label.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

export type DashboardStoreErrorCode =
  | "DASHBOARD_GROUP_ID_INVALID"
  | "DASHBOARD_GROUP_LABEL_INVALID"
  | "DASHBOARD_GROUP_LABEL_TAKEN"
  | "DASHBOARD_GROUP_ICON_INVALID"
  | "DASHBOARD_GROUP_LIMIT_REACHED"
  | "DASHBOARD_GROUP_NOT_FOUND"
  | "DASHBOARD_LAYOUT_INVALID"
  | "DASHBOARD_LAYOUT_STALE"
  | "DASHBOARD_MODULE_ID_INVALID"
  | "DASHBOARD_SORT_ORDER_INVALID"
  | "DASHBOARD_READ_FAILED"
  | "DASHBOARD_WRITE_FAILED";

const storeErrorMessages: Readonly<Record<DashboardStoreErrorCode, string>> = Object.freeze({
  DASHBOARD_GROUP_ICON_INVALID: "A Dashboard group icon must be one of the platform's icons.",
  DASHBOARD_GROUP_ID_INVALID: "A Dashboard group identifier must be lowercase kebab-case.",
  DASHBOARD_GROUP_LABEL_INVALID: "A Dashboard group label must be non-empty and bounded.",
  DASHBOARD_GROUP_LABEL_TAKEN: "Another Dashboard group already has that name.",
  DASHBOARD_GROUP_LIMIT_REACHED: "No more Dashboard groups can be created.",
  DASHBOARD_GROUP_NOT_FOUND: "The Dashboard group was not found.",
  DASHBOARD_LAYOUT_INVALID: "The Dashboard arrangement is invalid.",
  DASHBOARD_LAYOUT_STALE: "The Dashboard groups have changed since the arrangement was read.",
  DASHBOARD_MODULE_ID_INVALID: "A Dashboard placement module identifier is invalid.",
  DASHBOARD_READ_FAILED: "The Dashboard navigation configuration could not be read.",
  DASHBOARD_SORT_ORDER_INVALID: "A Dashboard ordering value is out of range.",
  DASHBOARD_WRITE_FAILED: "The Dashboard navigation configuration could not be saved.",
});

/** Never carries the underlying database error, SQL text, host, or stack — matching
 * `AuthorizationStoreError` exactly. */
export class DashboardStoreError extends Error {
  readonly code: DashboardStoreErrorCode;

  constructor(code: DashboardStoreErrorCode) {
    super(storeErrorMessages[code]);
    this.name = "DashboardStoreError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** A stored group. `label` is what an administrator sees; `id` is the stable key placements point
 * at, and a rename never touches it. `icon` is a platform icon name, or `null` for the generic
 * folder. */
export interface DashboardGroupRecord {
  readonly id: string;
  readonly label: string;
  readonly icon: string | null;
  readonly sortOrder: number;
}

/** Where one module sits. `groupId: null` is a real, chosen state — deliberately ungrouped — and is
 * distinct from having no record at all, which means never configured. */
export interface DashboardPlacementRecord {
  readonly moduleId: string;
  readonly groupId: string | null;
  readonly sortOrder: number;
}

/** The complete stored arrangement. Contains no module facts whatsoever: resolving it against the
 * modules that actually exist is `resolveDashboardNavigation`'s job, not the store's. */
export interface DashboardConfiguration {
  readonly groups: readonly DashboardGroupRecord[];
  readonly placements: readonly DashboardPlacementRecord[];
}

export interface UpsertDashboardGroupInput {
  readonly id: string;
  readonly label: string;
  readonly sortOrder: number;
  /** Omitted: an existing group keeps its icon, and a new one has none. */
  readonly icon?: string | null;
}

export interface CreateDashboardGroupInput {
  readonly label: string;
  readonly icon: string | null;
}

export interface UpdateDashboardGroupInput {
  readonly label?: string;
  readonly icon?: string | null;
}

export interface SetDashboardPlacementInput {
  readonly moduleId: string;
  /** `null` places the module in the ungrouped area deliberately. A group id that does not exist is
   * rejected rather than stored, so a placement can never point at a group that was never created. */
  readonly groupId: string | null;
  readonly sortOrder: number;
}

/**
 * One whole arrangement, as an administrator leaves it after a move (ADR 0067): every group, in
 * order, each with its modules in order, and the ungrouped modules in order.
 *
 * It is a statement about **order and membership only**. It cannot create, rename, or delete a
 * group — `groups` must name exactly the groups that exist — and a module it does not name keeps
 * whatever placement it has, so an arrangement read before a module was installed cannot disturb it.
 */
export interface DashboardLayoutInput {
  readonly groups: readonly { readonly id: string; readonly modules: readonly string[] }[];
  readonly ungrouped: readonly string[];
}

export interface DashboardStore {
  /** The whole stored arrangement, in deterministic order. Small by nature — one row per group and
   * at most one per module — so it is read whole rather than paginated. */
  readConfiguration(): Promise<DashboardConfiguration>;
  /** Creates a group with a new opaque id, after every existing group. Refuses a name that would
   * look the same as another group's in the sidebar. */
  createGroup(input: CreateDashboardGroupInput): Promise<DashboardGroupRecord>;
  /** Renames a group or changes its icon. Its id, order, and every placement are untouched. */
  updateGroup(groupId: string, input: UpdateDashboardGroupInput): Promise<DashboardGroupRecord>;
  /** Creates the group or replaces its label and order. Idempotent: the same input twice leaves the
   * same single row, and placements pointing at it are untouched either way. */
  upsertGroup(input: UpsertDashboardGroupInput): Promise<DashboardGroupRecord>;
  /** Deletes a group. Its modules become ungrouped — after the modules already ungrouped, in the
   * group's order — and no module is lost, disabled, or uninstalled. */
  deleteGroup(groupId: string): Promise<void>;
  /** Creates or replaces one module's placement. */
  setPlacement(input: SetDashboardPlacementInput): Promise<DashboardPlacementRecord>;
  /** Applies one whole arrangement atomically: either every group order and every named module's
   * placement changes, or nothing does. */
  arrangeLayout(input: DashboardLayoutInput): Promise<void>;
}

function assertValidGroupId(value: string): void {
  if (!isValidDashboardIdentifier(value)) {
    throw new DashboardStoreError("DASHBOARD_GROUP_ID_INVALID");
  }
}

function assertValidModuleId(value: string): void {
  if (!isValidDashboardIdentifier(value)) {
    throw new DashboardStoreError("DASHBOARD_MODULE_ID_INVALID");
  }
}

function normalizedLabel(value: string): string {
  const trimmed = normalizeDashboardGroupLabel(value);
  if (trimmed === undefined) {
    throw new DashboardStoreError("DASHBOARD_GROUP_LABEL_INVALID");
  }
  return trimmed;
}

function assertValidIcon(value: string | null): void {
  if (value !== null && !isDashboardGroupIcon(value)) {
    throw new DashboardStoreError("DASHBOARD_GROUP_ICON_INVALID");
  }
}

function assertValidSortOrder(value: number): void {
  if (
    !Number.isSafeInteger(value) ||
    value < DASHBOARD_SORT_ORDER_MIN ||
    value > DASHBOARD_SORT_ORDER_MAX
  ) {
    throw new DashboardStoreError("DASHBOARD_SORT_ORDER_INVALID");
  }
}

/**
 * The whole-arrangement rules that need no database: valid identifiers, no group or module named
 * twice, and bounded sizes. Exported so the HTTP boundary applies the identical rules before
 * authorization work reaches the store.
 */
export function isValidDashboardLayout(input: DashboardLayoutInput): boolean {
  if (input.groups.length > DASHBOARD_GROUPS_MAX) {
    return false;
  }
  const groupIds = new Set<string>();
  const moduleIds = new Set<string>();
  const modules = [...input.groups.flatMap((group) => group.modules), ...input.ungrouped];
  if (modules.length > DASHBOARD_LAYOUT_MODULES_MAX) {
    return false;
  }
  for (const group of input.groups) {
    if (!isValidDashboardIdentifier(group.id) || groupIds.has(group.id)) {
      return false;
    }
    groupIds.add(group.id);
  }
  for (const moduleId of modules) {
    if (!isValidDashboardIdentifier(moduleId) || moduleIds.has(moduleId)) {
      return false;
    }
    moduleIds.add(moduleId);
  }
  return true;
}

function rethrowAsStoreError(error: unknown, code: DashboardStoreErrorCode): never {
  if (error instanceof DashboardStoreError) {
    throw error;
  }
  throw new DashboardStoreError(code);
}

const groupColumns = {
  icon: ekklesiaCoreDashboardGroup.icon,
  id: ekklesiaCoreDashboardGroup.id,
  label: ekklesiaCoreDashboardGroup.label,
  sortOrder: ekklesiaCoreDashboardGroup.sortOrder,
} as const;

type DashboardTransaction = Parameters<Parameters<DashboardDrizzleDatabase["transaction"]>[0]>[0];

/**
 * Serializes every writer of Dashboard navigation for the length of one transaction. `SHARE ROW
 * EXCLUSIVE` conflicts with itself and with every row write, and not with plain reads, so two
 * administrators' changes apply one after the other — a duplicate-name check and the insert it
 * guards cannot interleave, and two arrangements cannot leave positions half from each — while the
 * Dashboard keeps reading navigation throughout.
 */
async function lockNavigation(tx: DashboardTransaction): Promise<void> {
  await tx.execute(
    sql`lock table ${ekklesiaCoreDashboardGroup}, ${ekklesiaCoreDashboardPlacement} in share row exclusive mode`,
  );
}

async function assertLabelAvailable(
  tx: DashboardTransaction,
  label: string,
  exceptGroupId: string | undefined,
): Promise<void> {
  const key = dashboardGroupLabelKey(label);
  const rows = await tx
    .select({ id: ekklesiaCoreDashboardGroup.id, label: ekklesiaCoreDashboardGroup.label })
    .from(ekklesiaCoreDashboardGroup);
  if (rows.some((row) => row.id !== exceptGroupId && dashboardGroupLabelKey(row.label) === key)) {
    throw new DashboardStoreError("DASHBOARD_GROUP_LABEL_TAKEN");
  }
}

/**
 * Core's persistence for Dashboard navigation configuration.
 *
 * Validation lives here rather than only at the HTTP boundary, so the invariants hold for any
 * caller: identifiers are checked against one grammar, labels are composed, trimmed, bounded, free of
 * control characters, and unique as they would read in the sidebar, icons come from the platform's
 * set, ordering is a bounded safe integer, and a placement may only name a group that exists. Nothing
 * here reads, imports, or reasons about a module — a placement is a `module_id` string and no more —
 * which is what keeps grouping structurally incapable of influencing discovery, dependency
 * resolution, or startup order.
 */
export function createDashboardStore(db: DashboardDrizzleDatabase): DashboardStore {
  return Object.freeze({
    async readConfiguration(): Promise<DashboardConfiguration> {
      try {
        const [groups, placements] = await Promise.all([
          db
            .select(groupColumns)
            .from(ekklesiaCoreDashboardGroup)
            .orderBy(asc(ekklesiaCoreDashboardGroup.sortOrder), asc(ekklesiaCoreDashboardGroup.id)),
          db
            .select({
              groupId: ekklesiaCoreDashboardPlacement.groupId,
              moduleId: ekklesiaCoreDashboardPlacement.moduleId,
              sortOrder: ekklesiaCoreDashboardPlacement.sortOrder,
            })
            .from(ekklesiaCoreDashboardPlacement)
            .orderBy(
              asc(ekklesiaCoreDashboardPlacement.sortOrder),
              asc(ekklesiaCoreDashboardPlacement.moduleId),
            ),
        ]);
        return Object.freeze({
          groups: Object.freeze(groups.map((group) => Object.freeze({ ...group }))),
          placements: Object.freeze(placements.map((placement) => Object.freeze({ ...placement }))),
        });
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_READ_FAILED");
      }
    },

    async createGroup(input: CreateDashboardGroupInput): Promise<DashboardGroupRecord> {
      const label = normalizedLabel(input.label);
      assertValidIcon(input.icon);
      try {
        return await db.transaction(async (tx) => {
          await lockNavigation(tx);
          await assertLabelAvailable(tx, label, undefined);
          const [stats] = await tx
            .select({
              count: sql<number>`count(*)::int`,
              last: sql<number | null>`max(${ekklesiaCoreDashboardGroup.sortOrder})`,
            })
            .from(ekklesiaCoreDashboardGroup);
          if ((stats?.count ?? 0) >= DASHBOARD_GROUPS_MAX) {
            throw new DashboardStoreError("DASHBOARD_GROUP_LIMIT_REACHED");
          }
          const sortOrder = Math.min((stats?.last ?? -1) + 1, DASHBOARD_SORT_ORDER_MAX);
          // Opaque and never derived from the name, so a rename can never re-key the group. The
          // `group-` prefix keeps it inside the one identifier grammar whatever the UUID starts with.
          const [row] = await tx
            .insert(ekklesiaCoreDashboardGroup)
            .values({ icon: input.icon, id: `group-${randomUUID()}`, label, sortOrder })
            .returning(groupColumns);
          if (!row) {
            throw new DashboardStoreError("DASHBOARD_WRITE_FAILED");
          }
          return Object.freeze(row);
        });
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_WRITE_FAILED");
      }
    },

    async updateGroup(
      groupId: string,
      input: UpdateDashboardGroupInput,
    ): Promise<DashboardGroupRecord> {
      assertValidGroupId(groupId);
      const label = input.label === undefined ? undefined : normalizedLabel(input.label);
      if (input.icon !== undefined) {
        assertValidIcon(input.icon);
      }
      try {
        return await db.transaction(async (tx) => {
          await lockNavigation(tx);
          if (label !== undefined) {
            await assertLabelAvailable(tx, label, groupId);
          }
          const [row] = await tx
            .update(ekklesiaCoreDashboardGroup)
            .set({
              ...(label === undefined ? {} : { label }),
              ...(input.icon === undefined ? {} : { icon: input.icon }),
              updatedAt: new Date(),
            })
            .where(eq(ekklesiaCoreDashboardGroup.id, groupId))
            .returning(groupColumns);
          if (!row) {
            throw new DashboardStoreError("DASHBOARD_GROUP_NOT_FOUND");
          }
          return Object.freeze(row);
        });
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_WRITE_FAILED");
      }
    },

    async upsertGroup(input: UpsertDashboardGroupInput): Promise<DashboardGroupRecord> {
      assertValidGroupId(input.id);
      const label = normalizedLabel(input.label);
      assertValidSortOrder(input.sortOrder);
      if (input.icon !== undefined) {
        assertValidIcon(input.icon);
      }
      try {
        return await db.transaction(async (tx) => {
          await lockNavigation(tx);
          await assertLabelAvailable(tx, label, input.id);
          // A rename updates `label` and `sort_order` (and `icon` when given) only. `id` is the
          // conflict target, so it is never rewritten and every placement pointing at this group
          // keeps pointing at it.
          const [row] = await tx
            .insert(ekklesiaCoreDashboardGroup)
            .values({ icon: input.icon ?? null, id: input.id, label, sortOrder: input.sortOrder })
            .onConflictDoUpdate({
              set: {
                label,
                sortOrder: input.sortOrder,
                updatedAt: new Date(),
                ...(input.icon === undefined ? {} : { icon: input.icon }),
              },
              target: ekklesiaCoreDashboardGroup.id,
            })
            .returning(groupColumns);
          if (!row) {
            throw new DashboardStoreError("DASHBOARD_WRITE_FAILED");
          }
          return Object.freeze(row);
        });
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_WRITE_FAILED");
      }
    },

    async deleteGroup(groupId: string): Promise<void> {
      assertValidGroupId(groupId);
      try {
        await db.transaction(async (tx) => {
          await lockNavigation(tx);
          // The group's modules join the ungrouped ones *after* those already there, in the
          // group's own order, so deleting a group never shuffles a list someone arranged. The
          // schema's `on delete set null` below remains the authority that no placement is left
          // dangling, whatever this step did.
          const [last] = await tx
            .select({ value: sql<number | null>`max(${ekklesiaCoreDashboardPlacement.sortOrder})` })
            .from(ekklesiaCoreDashboardPlacement)
            .where(isNull(ekklesiaCoreDashboardPlacement.groupId));
          const members = await tx
            .select({ moduleId: ekklesiaCoreDashboardPlacement.moduleId })
            .from(ekklesiaCoreDashboardPlacement)
            .where(eq(ekklesiaCoreDashboardPlacement.groupId, groupId))
            .orderBy(
              asc(ekklesiaCoreDashboardPlacement.sortOrder),
              asc(ekklesiaCoreDashboardPlacement.moduleId),
            );
          const start = (last?.value ?? -1) + 1;
          for (const [index, member] of members.entries()) {
            await tx
              .update(ekklesiaCoreDashboardPlacement)
              .set({
                groupId: null,
                sortOrder: Math.min(start + index, DASHBOARD_SORT_ORDER_MAX),
                updatedAt: new Date(),
              })
              .where(eq(ekklesiaCoreDashboardPlacement.moduleId, member.moduleId));
          }
          const deleted = await tx
            .delete(ekklesiaCoreDashboardGroup)
            .where(eq(ekklesiaCoreDashboardGroup.id, groupId))
            .returning({ id: ekklesiaCoreDashboardGroup.id });
          if (deleted.length === 0) {
            throw new DashboardStoreError("DASHBOARD_GROUP_NOT_FOUND");
          }
        });
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_WRITE_FAILED");
      }
    },

    async setPlacement(input: SetDashboardPlacementInput): Promise<DashboardPlacementRecord> {
      assertValidModuleId(input.moduleId);
      assertValidSortOrder(input.sortOrder);
      if (input.groupId !== null) {
        assertValidGroupId(input.groupId);
      }
      try {
        // Checked in the application rather than left to the foreign key so the caller gets
        // `DASHBOARD_GROUP_NOT_FOUND` instead of a driver error. The foreign key remains the
        // authority: a group deleted concurrently still fails the insert rather than storing a
        // dangling reference.
        if (input.groupId !== null) {
          const existing = await db
            .select({ id: ekklesiaCoreDashboardGroup.id })
            .from(ekklesiaCoreDashboardGroup)
            .where(eq(ekklesiaCoreDashboardGroup.id, input.groupId))
            .limit(1);
          if (existing.length === 0) {
            throw new DashboardStoreError("DASHBOARD_GROUP_NOT_FOUND");
          }
        }
        const [row] = await db
          .insert(ekklesiaCoreDashboardPlacement)
          .values({
            groupId: input.groupId,
            moduleId: input.moduleId,
            sortOrder: input.sortOrder,
          })
          .onConflictDoUpdate({
            set: { groupId: input.groupId, sortOrder: input.sortOrder, updatedAt: new Date() },
            target: ekklesiaCoreDashboardPlacement.moduleId,
          })
          .returning({
            groupId: ekklesiaCoreDashboardPlacement.groupId,
            moduleId: ekklesiaCoreDashboardPlacement.moduleId,
            sortOrder: ekklesiaCoreDashboardPlacement.sortOrder,
          });
        if (!row) {
          throw new DashboardStoreError("DASHBOARD_WRITE_FAILED");
        }
        return Object.freeze(row);
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_WRITE_FAILED");
      }
    },

    async arrangeLayout(input: DashboardLayoutInput): Promise<void> {
      if (!isValidDashboardLayout(input)) {
        throw new DashboardStoreError("DASHBOARD_LAYOUT_INVALID");
      }
      try {
        await db.transaction(async (tx) => {
          await lockNavigation(tx);
          const existing = await tx
            .select({ id: ekklesiaCoreDashboardGroup.id })
            .from(ekklesiaCoreDashboardGroup);
          const named = new Set(input.groups.map((group) => group.id));
          // An arrangement orders the groups that exist; it never creates or deletes one. A group
          // created or deleted since the arrangement was read makes it stale, and the caller reads
          // again rather than silently dropping someone else's group.
          if (existing.length !== named.size || existing.some((group) => !named.has(group.id))) {
            throw new DashboardStoreError("DASHBOARD_LAYOUT_STALE");
          }
          for (const [index, group] of input.groups.entries()) {
            await tx
              .update(ekklesiaCoreDashboardGroup)
              .set({ sortOrder: index, updatedAt: new Date() })
              .where(eq(ekklesiaCoreDashboardGroup.id, group.id));
          }
          const placements = [
            ...input.groups.flatMap((group) =>
              group.modules.map((moduleId, index) => ({
                groupId: group.id as string | null,
                moduleId,
                sortOrder: index,
              })),
            ),
            ...input.ungrouped.map((moduleId, index) => ({
              groupId: null,
              moduleId,
              sortOrder: index,
            })),
          ];
          if (placements.length > 0) {
            // One statement for every named module, so a module can only ever be in the one place
            // this arrangement says; the primary key makes two placements for one module impossible.
            await tx
              .insert(ekklesiaCoreDashboardPlacement)
              .values(placements)
              .onConflictDoUpdate({
                set: {
                  groupId: sql`excluded.group_id`,
                  sortOrder: sql`excluded.sort_order`,
                  updatedAt: sql`now()`,
                },
                target: ekklesiaCoreDashboardPlacement.moduleId,
              });
          }
        });
      } catch (error) {
        rethrowAsStoreError(error, "DASHBOARD_WRITE_FAILED");
      }
    },
  });
}
