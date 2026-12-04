import type {
  CreateDashboardGroupInput,
  DashboardConfiguration,
  DashboardGroupRecord,
  DashboardLayoutInput,
  DashboardPlacementRecord,
  DashboardStore,
  SetDashboardPlacementInput,
  UpdateDashboardGroupInput,
  UpsertDashboardGroupInput,
} from "@ekklesia/core/dashboard";
import { DashboardStoreError, dashboardGroupLabelKey } from "@ekklesia/core/dashboard";

/** A seed group may omit its icon, which then has none. */
type SeedGroup = Omit<DashboardGroupRecord, "icon"> & { readonly icon?: string | null };

/**
 * An in-memory `DashboardStore` for tests that exercise **routing and resolution**, not persistence.
 *
 * It reproduces only the behaviours those tests depend on — a placement may not name a group that
 * does not exist, deleting a group ungroups its modules after the ones already ungrouped, two groups
 * may not share a name as the sidebar would show it, and an arrangement must name exactly the groups
 * that exist — and deliberately reproduces nothing else. Everything the real store owns that this
 * double would only be guessing at (identifier grammar, label rules and bounds, icon validation,
 * ordering bounds, transactional behaviour, and the actual `on delete set null` constraint) is proven
 * against real PostgreSQL in `core/tests/dashboard-store.integration.ts` instead, so this double can
 * never quietly stand in for a persistence guarantee nobody checked.
 */
export function createInMemoryDashboardStore(
  seed: {
    readonly groups?: readonly SeedGroup[];
    readonly placements?: readonly DashboardPlacementRecord[];
  } = {},
): DashboardStore & { readonly writes: () => number } {
  const groups = new Map<string, DashboardGroupRecord>(
    (seed.groups ?? []).map((group) => [group.id, { icon: null, ...group }] as const),
  );
  const placements = new Map<string, DashboardPlacementRecord>(
    (seed.placements ?? []).map((placement) => [placement.moduleId, { ...placement }] as const),
  );
  let writes = 0;
  let created = 0;

  const sorted = <Record extends { readonly sortOrder: number }>(
    records: readonly Record[],
    key: (record: Record) => string,
  ): readonly Record[] =>
    Object.freeze(
      [...records].sort(
        (left, right) =>
          left.sortOrder - right.sortOrder ||
          (key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0),
      ),
    );

  const assertLabelFree = (label: string, except: string | undefined): void => {
    const key = dashboardGroupLabelKey(label);
    for (const group of groups.values()) {
      if (group.id !== except && dashboardGroupLabelKey(group.label) === key) {
        throw new DashboardStoreError("DASHBOARD_GROUP_LABEL_TAKEN");
      }
    }
  };

  return Object.freeze({
    async arrangeLayout(input: DashboardLayoutInput): Promise<void> {
      const named = new Set(input.groups.map((group) => group.id));
      if (named.size !== groups.size || [...groups.keys()].some((id) => !named.has(id))) {
        throw new DashboardStoreError("DASHBOARD_LAYOUT_STALE");
      }
      writes += 1;
      for (const [index, group] of input.groups.entries()) {
        const record = groups.get(group.id);
        if (record) {
          groups.set(group.id, { ...record, sortOrder: index });
        }
        for (const [position, moduleId] of group.modules.entries()) {
          placements.set(moduleId, { groupId: group.id, moduleId, sortOrder: position });
        }
      }
      for (const [position, moduleId] of input.ungrouped.entries()) {
        placements.set(moduleId, { groupId: null, moduleId, sortOrder: position });
      }
    },

    async createGroup(input: CreateDashboardGroupInput): Promise<DashboardGroupRecord> {
      const label = input.label.trim();
      assertLabelFree(label, undefined);
      writes += 1;
      created += 1;
      const record: DashboardGroupRecord = Object.freeze({
        icon: input.icon,
        id: `group-test-${created}`,
        label,
        sortOrder: Math.max(-1, ...[...groups.values()].map((group) => group.sortOrder)) + 1,
      });
      groups.set(record.id, record);
      return record;
    },

    async deleteGroup(groupId: string): Promise<void> {
      if (!groups.delete(groupId)) {
        throw new DashboardStoreError("DASHBOARD_GROUP_NOT_FOUND");
      }
      writes += 1;
      const start =
        Math.max(
          -1,
          ...[...placements.values()]
            .filter((placement) => placement.groupId === null)
            .map((placement) => placement.sortOrder),
        ) + 1;
      const members = sorted(
        [...placements.values()].filter((placement) => placement.groupId === groupId),
        (placement) => placement.moduleId,
      );
      for (const [index, placement] of members.entries()) {
        placements.set(placement.moduleId, {
          ...placement,
          groupId: null,
          sortOrder: start + index,
        });
      }
    },

    async readConfiguration(): Promise<DashboardConfiguration> {
      return Object.freeze({
        groups: sorted([...groups.values()], (group) => group.id),
        placements: sorted([...placements.values()], (placement) => placement.moduleId),
      });
    },

    async setPlacement(input: SetDashboardPlacementInput): Promise<DashboardPlacementRecord> {
      if (input.groupId !== null && !groups.has(input.groupId)) {
        throw new DashboardStoreError("DASHBOARD_GROUP_NOT_FOUND");
      }
      writes += 1;
      const record: DashboardPlacementRecord = Object.freeze({
        groupId: input.groupId,
        moduleId: input.moduleId,
        sortOrder: input.sortOrder,
      });
      placements.set(input.moduleId, record);
      return record;
    },

    async updateGroup(
      groupId: string,
      input: UpdateDashboardGroupInput,
    ): Promise<DashboardGroupRecord> {
      const existing = groups.get(groupId);
      if (!existing) {
        throw new DashboardStoreError("DASHBOARD_GROUP_NOT_FOUND");
      }
      if (input.label !== undefined) {
        assertLabelFree(input.label, groupId);
      }
      writes += 1;
      const record: DashboardGroupRecord = Object.freeze({
        ...existing,
        ...(input.label === undefined ? {} : { label: input.label.trim() }),
        ...(input.icon === undefined ? {} : { icon: input.icon }),
      });
      groups.set(groupId, record);
      return record;
    },

    async upsertGroup(input: UpsertDashboardGroupInput): Promise<DashboardGroupRecord> {
      assertLabelFree(input.label, input.id);
      writes += 1;
      const record: DashboardGroupRecord = Object.freeze({
        icon: input.icon === undefined ? (groups.get(input.id)?.icon ?? null) : input.icon,
        id: input.id,
        label: input.label.trim(),
        sortOrder: input.sortOrder,
      });
      groups.set(input.id, record);
      return record;
    },

    writes: () => writes,
  });
}
