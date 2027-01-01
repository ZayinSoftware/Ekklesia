import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  createDashboardDrizzleView,
  createDashboardStore,
  type DashboardStore,
  DashboardStoreError,
  resolveDashboardNavigation,
} from "../src/dashboard/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * The Dashboard navigation store against real PostgreSQL.
 *
 * The unit suites prove the resolution rules; this proves the things only a database can: that the
 * migration really creates these tables, that configuration survives a completely new connection,
 * that `on delete set null` really ungroups a deleted group's modules, and that a placement can
 * never point at a group that does not exist. The in-memory double used by the API route tests
 * deliberately reproduces only two of those behaviours, so this file is where they are actually
 * established rather than assumed.
 */
const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

function harnessError(message: string): IntegrationHarnessError {
  return new IntegrationHarnessError(message);
}

function makeDatabaseName(label: string): string {
  const safeLabel = label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")
    .slice(0, 14);
  databaseCounter += 1;
  return `ekk_dash_${process.pid}_${databaseCounter}_${safeLabel || "scenario"}_${randomBytes(4).toString("hex")}`;
}

async function openAdministrativeClient(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString });
  client.on("error", () => undefined);
  try {
    await client.connect();
    return client;
  } catch {
    try {
      await client.end();
    } catch {
      // The public harness failure stays static when connection cleanup also fails.
    }
    throw harnessError("The Dashboard integration database connection failed.");
  }
}

async function safeQuery<Row extends QueryResultRow>(
  client: Client,
  text: string,
  values: unknown[] = [],
): Promise<readonly Row[]> {
  try {
    const result = await client.query<Row>(text, values);
    return result.rows;
  } catch {
    throw harnessError("An integration database administration operation failed.");
  }
}

async function safeEnd(client: Client): Promise<void> {
  try {
    await client.end();
  } catch {
    throw harnessError("An integration database connection could not be closed.");
  }
}

async function dropDatabase(databaseName: string): Promise<void> {
  await dropRestrictedDatabase(databaseName);
  trackedDatabases.delete(databaseName);
}

async function createDisposableDatabase(label: string): Promise<{ name: string; url: string }> {
  const name = makeDatabaseName(label);
  trackedDatabases.add(name);
  const database = await createRestrictedDatabase(name);
  return { name, url: database.runtimeUrl };
}

async function applyCoreMigrations(url: string, upTo?: number): Promise<void> {
  const emptyModulesDirectory = await mkdtemp(path.join(tmpdir(), "ekklesia-dash-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: emptyModulesDirectory,
        platformVersion: "0.1.0",
      },
    });
    expect(aggregate.migrations.map((entry) => entry.identity)).toEqual([
      "core:0000_identity_core_tables",
      "core:0001_authorization_core_tables",
      "core:0002_authorization_integrity",
      "core:0003_dashboard_navigation_tables",
      "core:0004_module_lifecycle_state",
      "core:0005_module_configuration",
      "core:0006_device_identity",
      "core:0007_verified_bootstrap_owners",
      "core:0008_user_preferences",
      "core:0009_platform_display_pairing",
      "core:0010_dashboard_group_icon",
      "core:0011_security_audit",
      "core:0012_security_audit_capture",
      "core:0013_event_log",
      "core:0014_event_delivery",

      "core:0015_security_audit_checkpoints",
      "core:0016_security_audit_strict_privileges",
      "core:0017_device_module_audit",
      "core:0018_roles_permission_records",
      "core:0019_account_status",
      "core:0020_permission_reactivation",
      "core:0021_grant_expiry_change",
      "core:0022_permission_declaration_accept",
      "core:0023_relationship_grants",
      "core:0024_account_identifier_alignment",
      "core:0025_installation_identity_branding",
      "core:0026_security_audit_mail_applied",
      "core:0027_password_reset_stored_hashed",
      "core:0028_encryption_keys",
      "core:0029_installation_time_zone",
      "core:0030_module_transaction_functions",
      "core:0031_session_client_reduced",
      "core:0032_rooms_and_device_names",
    ]);
    await applyModuleMigrations({
      aggregate:
        upTo === undefined
          ? aggregate
          : { ...aggregate, migrations: aggregate.migrations.slice(0, upTo) },
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
    await assertRestrictedRuntime(url);
  } finally {
    await rm(emptyModulesDirectory, { force: true, recursive: true });
  }
}

afterAll(async () => {
  for (const databaseName of [...trackedDatabases]) {
    await dropDatabase(databaseName).catch(() => undefined);
  }
}, 120_000);

describe.sequential("live Core Dashboard navigation store", () => {
  let database: { name: string; url: string };
  let admin: Client;
  let store: DashboardStore;
  let close: () => Promise<void>;

  it("creates exactly the two Dashboard tables, with their constraints", async () => {
    database = await createDisposableDatabase("fresh");
    await applyCoreMigrations(database.url);
    admin = await openAdministrativeClient(database.url);

    const tables = await safeQuery<{ table_name: string }>(
      admin,
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_name like 'ekklesia_core_dashboard%'
        order by table_name`,
    );
    const constraints = await safeQuery<{ constraint_name: string; delete_rule: string }>(
      admin,
      `select rc.constraint_name, rc.delete_rule
         from information_schema.referential_constraints rc
         join information_schema.table_constraints tc
           on tc.constraint_name = rc.constraint_name
        where tc.table_name = 'ekklesia_core_dashboard_placement'`,
    );

    expect(tables.map((table) => table.table_name)).toEqual([
      "ekklesia_core_dashboard_group",
      "ekklesia_core_dashboard_placement",
    ]);
    // The database, not the application, is what guarantees a deleted group leaves no dangling
    // reference.
    expect(constraints.map((constraint) => constraint.delete_rule)).toEqual(["SET NULL"]);

    const handle = createValidatedPostgresPool(database.url);
    close = handle.close;
    store = createDashboardStore(createDashboardDrizzleView(handle.pool));
  });

  it("starts empty, so an installation with no configuration is a normal state", async () => {
    expect(await store.readConfiguration()).toEqual({ groups: [], placements: [] });
  });

  it("persists groups and placements, and reads them back in deterministic order", async () => {
    await store.upsertGroup({ id: "planning", label: "Planning", sortOrder: 20 });
    await store.upsertGroup({ id: "media", label: "Media", sortOrder: 10 });
    await store.setPlacement({ groupId: "media", moduleId: "livestream", sortOrder: 20 });
    await store.setPlacement({ groupId: "media", moduleId: "video", sortOrder: 10 });
    await store.setPlacement({ groupId: "planning", moduleId: "calendar", sortOrder: 10 });

    const configuration = await store.readConfiguration();

    expect(configuration.groups.map((group) => group.id)).toEqual(["media", "planning"]);
    expect(configuration.placements.map((placement) => placement.moduleId)).toEqual([
      "calendar",
      "video",
      "livestream",
    ]);
  });

  it("survives a completely new connection, so a church configures its Dashboard once", async () => {
    // A different pool, as a restarted process would use — nothing is cached in the old one.
    const reopened = createValidatedPostgresPool(database.url);
    try {
      const configuration = await createDashboardStore(
        createDashboardDrizzleView(reopened.pool),
      ).readConfiguration();
      const view = resolveDashboardNavigation(configuration, [
        { id: "livestream", name: "Livestream" },
        { id: "video", name: "Video" },
        { id: "calendar", name: "Calendar" },
      ]);

      expect(
        view.groups.map((group) => [group.label, group.modules.map((entry) => entry.name)]),
      ).toEqual([
        ["Media", ["Video", "Livestream"]],
        ["Planning", ["Calendar"]],
      ]);
    } finally {
      await reopened.close();
    }
  });

  it("renames a group without disturbing a single placement", async () => {
    const before = await store.readConfiguration();

    await store.upsertGroup({ id: "media", label: "Media & Streaming", sortOrder: 10 });
    const after = await store.readConfiguration();

    expect(after.groups.find((group) => group.id === "media")?.label).toBe("Media & Streaming");
    // The stable id is what placements point at, so a rename can never re-organize the Dashboard.
    expect(after.placements).toEqual(before.placements);
  });

  it("re-orders a group and a module in place, without creating duplicates", async () => {
    await store.upsertGroup({ id: "media", label: "Media & Streaming", sortOrder: 30 });
    await store.setPlacement({ groupId: "media", moduleId: "video", sortOrder: 99 });

    const configuration = await store.readConfiguration();

    expect(configuration.groups).toHaveLength(2);
    expect(configuration.groups.map((group) => group.id)).toEqual(["planning", "media"]);
    expect(configuration.placements.filter((entry) => entry.moduleId === "video")).toHaveLength(1);
    expect(configuration.placements.find((entry) => entry.moduleId === "video")?.sortOrder).toBe(
      99,
    );
  });

  it("moves a module between groups by changing exactly one row", async () => {
    await store.upsertGroup({ id: "sunday-production", label: "Sunday Production", sortOrder: 5 });
    await store.setPlacement({
      groupId: "sunday-production",
      moduleId: "livestream",
      sortOrder: 10,
    });

    const configuration = await store.readConfiguration();

    expect(configuration.placements.find((entry) => entry.moduleId === "livestream")?.groupId).toBe(
      "sunday-production",
    );
    // Video did not move.
    expect(configuration.placements.find((entry) => entry.moduleId === "video")?.groupId).toBe(
      "media",
    );
  });

  it("ungroups a module deliberately, which is distinct from having no record", async () => {
    await store.setPlacement({ groupId: null, moduleId: "calendar", sortOrder: 7 });

    const configuration = await store.readConfiguration();
    const calendar = configuration.placements.find((entry) => entry.moduleId === "calendar");

    expect(calendar).toEqual({ groupId: null, moduleId: "calendar", sortOrder: 7 });
  });

  it("ungroups a deleted group's modules instead of leaving a dangling reference", async () => {
    await store.deleteGroup("sunday-production");

    const configuration = await store.readConfiguration();
    const groupIds = new Set(configuration.groups.map((group) => group.id));

    expect(groupIds.has("sunday-production")).toBe(false);
    expect(
      configuration.placements.find((entry) => entry.moduleId === "livestream")?.groupId,
    ).toBeNull();
    // No placement anywhere names a group that no longer exists.
    for (const placement of configuration.placements) {
      if (placement.groupId !== null) {
        expect(groupIds.has(placement.groupId)).toBe(true);
      }
    }
  });

  it("refuses a placement naming a group that was never created", async () => {
    await expect(
      store.setPlacement({ groupId: "not-a-group", moduleId: "video", sortOrder: 10 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_GROUP_NOT_FOUND" });
  });

  it("refuses to delete a group that does not exist", async () => {
    await expect(store.deleteGroup("not-a-group")).rejects.toMatchObject({
      code: "DASHBOARD_GROUP_NOT_FOUND",
    });
  });

  it("stores a placement for a module that is not installed, and renders nothing for it", async () => {
    await store.upsertGroup({ id: "media", label: "Media & Streaming", sortOrder: 30 });
    await store.setPlacement({ groupId: "media", moduleId: "uninstalled", sortOrder: 1 });

    const configuration = await store.readConfiguration();
    const view = resolveDashboardNavigation(configuration, [{ id: "video", name: "Video" }]);

    // Retained, so a reinstall restores the position...
    expect(configuration.placements.map((entry) => entry.moduleId)).toContain("uninstalled");
    // ...and never rendered while the module is absent.
    expect(
      [...view.groups.flatMap((group) => group.modules), ...view.ungrouped].map(
        (entry) => entry.id,
      ),
    ).toEqual(["video"]);
  });

  it("rejects malformed input before it reaches the database", async () => {
    await expect(
      store.upsertGroup({ id: "Not Kebab Case", label: "Nope", sortOrder: 0 }),
    ).rejects.toBeInstanceOf(DashboardStoreError);
    await expect(
      store.upsertGroup({ id: "media", label: "   ", sortOrder: 0 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_GROUP_LABEL_INVALID" });
    await expect(
      store.upsertGroup({ id: "media", label: "x".repeat(121), sortOrder: 0 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_GROUP_LABEL_INVALID" });
    await expect(
      store.upsertGroup({ id: "media", label: "Media", sortOrder: -1 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_SORT_ORDER_INVALID" });
    await expect(
      store.setPlacement({ groupId: null, moduleId: "Not Valid", sortOrder: 0 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_MODULE_ID_INVALID" });
    await expect(
      store.setPlacement({ groupId: null, moduleId: "video", sortOrder: 1.5 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_SORT_ORDER_INVALID" });
  });

  it("trims a stored label rather than persisting surrounding whitespace", async () => {
    await store.upsertGroup({ id: "planning", label: "  Planning  ", sortOrder: 20 });

    const configuration = await store.readConfiguration();

    expect(configuration.groups.find((group) => group.id === "planning")?.label).toBe("Planning");
  });

  it("gives a group an optional icon that only a platform icon name can fill", async () => {
    const columns = await safeQuery<{ column_name: string; is_nullable: string }>(
      admin,
      `select column_name, is_nullable from information_schema.columns
        where table_name = 'ekklesia_core_dashboard_group' and column_name = 'icon'`,
    );
    expect(columns).toEqual([{ column_name: "icon", is_nullable: "YES" }]);
    // Defense in depth beneath the application's icon set: the database itself refuses anything
    // that is not even shaped like an icon name.
    await expect(
      admin.query(
        `insert into ekklesia_core_dashboard_group (id, label, icon) values ('bad', 'Bad', '<svg/>')`,
      ),
    ).rejects.toBeDefined();
  });

  it("creates a group with an opaque id, after every other group, with or without an icon", async () => {
    const before = await store.readConfiguration();
    const last = Math.max(...before.groups.map((group) => group.sortOrder));

    const presentation = await store.createGroup({ icon: "monitor-play", label: " Presentation " });
    const people = await store.createGroup({ icon: null, label: "People & Ministry" });

    expect(presentation).toMatchObject({ icon: "monitor-play", label: "Presentation" });
    expect(presentation.id).toMatch(/^group-[0-9a-f-]{36}$/u);
    expect(presentation.sortOrder).toBe(last + 1);
    expect(people.sortOrder).toBe(last + 2);
    expect(people.icon).toBeNull();
    const after = await store.readConfiguration();
    expect(after.groups.slice(-2).map((group) => group.label)).toEqual([
      "Presentation",
      "People & Ministry",
    ]);
  });

  it("refuses a group name that would look the same as another's, whoever writes it", async () => {
    for (const label of ["presentation", "PRESENTATION", "Ｐｒｅｓｅｎｔａｔｉｏｎ"]) {
      await expect(store.createGroup({ icon: null, label })).rejects.toMatchObject({
        code: "DASHBOARD_GROUP_LABEL_TAKEN",
      });
    }
    await expect(
      store.upsertGroup({ id: "another", label: "presentation", sortOrder: 0 }),
    ).rejects.toMatchObject({ code: "DASHBOARD_GROUP_LABEL_TAKEN" });
  });

  it("serializes concurrent creates, so two administrators cannot both take one name", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => store.createGroup({ icon: null, label: "Outreach" })),
    );

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(
      results
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => (result.reason as DashboardStoreError).code),
    ).toEqual(Array(4).fill("DASHBOARD_GROUP_LABEL_TAKEN"));
  });

  it("renames a group and changes or clears its icon, touching nothing else", async () => {
    const configuration = await store.readConfiguration();
    const group = configuration.groups.find((entry) => entry.label === "Presentation");
    if (!group) {
      throw harnessError("The Presentation group is missing.");
    }
    await store.setPlacement({ groupId: group.id, moduleId: "signage", sortOrder: 0 });
    const before = await store.readConfiguration();

    const renamed = await store.updateGroup(group.id, { label: "Worship" });
    const iconed = await store.updateGroup(group.id, { icon: "music" });
    const cleared = await store.updateGroup(group.id, { icon: null });
    const after = await store.readConfiguration();

    expect(renamed).toMatchObject({ icon: "monitor-play", id: group.id, label: "Worship" });
    expect(iconed).toMatchObject({ icon: "music", label: "Worship" });
    expect(cleared).toMatchObject({ icon: null, label: "Worship", sortOrder: group.sortOrder });
    expect(after.placements).toEqual(before.placements);
    await expect(store.updateGroup(group.id, { label: "OUTREACH" })).rejects.toMatchObject({
      code: "DASHBOARD_GROUP_LABEL_TAKEN",
    });
    await expect(store.updateGroup(group.id, { icon: "not-an-icon" })).rejects.toMatchObject({
      code: "DASHBOARD_GROUP_ICON_INVALID",
    });
    await expect(store.updateGroup("no-such-group", { label: "X" })).rejects.toMatchObject({
      code: "DASHBOARD_GROUP_NOT_FOUND",
    });
  });

  it("refuses an unsafe name or icon before it reaches the database", async () => {
    for (const label of ["", "x".repeat(61), "Line\nbreak", "Spoof\u202eevil"]) {
      await expect(store.createGroup({ icon: null, label })).rejects.toMatchObject({
        code: "DASHBOARD_GROUP_LABEL_INVALID",
      });
    }
    await expect(store.createGroup({ icon: "<svg/>", label: "Fine" })).rejects.toMatchObject({
      code: "DASHBOARD_GROUP_ICON_INVALID",
    });
  });

  it("applies a whole arrangement atomically: group order, members, and module order", async () => {
    const before = await store.readConfiguration();
    const ids = before.groups.map((group) => group.id);
    const [first, second, ...rest] = ids;
    if (first === undefined || second === undefined) {
      throw harnessError("Expected at least two groups.");
    }

    await store.arrangeLayout({
      groups: [
        { id: second, modules: ["signage", "video"] },
        { id: first, modules: [] },
        ...rest.map((id) => ({ id, modules: [] })),
      ],
      ungrouped: ["calendar", "livestream"],
    });
    const after = await store.readConfiguration();

    expect(after.groups.map((group) => group.id)).toEqual([second, first, ...rest]);
    expect(after.groups.map((group) => group.sortOrder)).toEqual(ids.map((_, index) => index));
    const placement = (moduleId: string) =>
      after.placements.find((entry) => entry.moduleId === moduleId);
    expect(placement("signage")).toEqual({ groupId: second, moduleId: "signage", sortOrder: 0 });
    expect(placement("video")).toEqual({ groupId: second, moduleId: "video", sortOrder: 1 });
    expect(placement("calendar")).toEqual({ groupId: null, moduleId: "calendar", sortOrder: 0 });
    expect(placement("livestream")).toEqual({
      groupId: null,
      moduleId: "livestream",
      sortOrder: 1,
    });
    // A module the arrangement does not name — not installed here — keeps its placement.
    expect(placement("uninstalled")).toEqual(
      before.placements.find((entry) => entry.moduleId === "uninstalled"),
    );
    // One row per module, whatever moved: a module can never be in two groups.
    expect(new Set(after.placements.map((entry) => entry.moduleId)).size).toBe(
      after.placements.length,
    );
  });

  it("refuses a stale or invalid arrangement and changes nothing", async () => {
    const before = await store.readConfiguration();
    const ids = before.groups.map((group) => group.id);

    await expect(
      store.arrangeLayout({
        groups: ids.slice(1).map((id) => ({ id, modules: [] })),
        ungrouped: ["signage"],
      }),
    ).rejects.toMatchObject({ code: "DASHBOARD_LAYOUT_STALE" });
    await expect(
      store.arrangeLayout({
        groups: [...ids.map((id) => ({ id, modules: [] })), { id: "invented", modules: [] }],
        ungrouped: [],
      }),
    ).rejects.toMatchObject({ code: "DASHBOARD_LAYOUT_STALE" });
    await expect(
      store.arrangeLayout({
        groups: ids.map((id, index) => ({ id, modules: index === 0 ? ["video"] : [] })),
        ungrouped: ["video"],
      }),
    ).rejects.toMatchObject({ code: "DASHBOARD_LAYOUT_INVALID" });

    expect(await store.readConfiguration()).toEqual(before);
  });

  it("serializes concurrent arrangements, so positions are never half from each", async () => {
    const ids = (await store.readConfiguration()).groups.map((group) => group.id);
    const [first] = ids;
    if (first === undefined) {
      throw harnessError("Expected a group.");
    }
    const layout = (modules: string[]) => ({
      groups: ids.map((id) => ({ id, modules: id === first ? modules : [] })),
      ungrouped: [],
    });

    await Promise.all([
      store.arrangeLayout(layout(["video", "signage", "calendar"])),
      store.arrangeLayout(layout(["calendar", "signage", "video"])),
      store.arrangeLayout(layout(["signage", "calendar", "video"])),
    ]);
    const after = await store.readConfiguration();
    // Only the modules these arrangements name: `uninstalled` keeps its own placement throughout.
    const members = after.placements
      .filter((entry) => entry.groupId === first && entry.moduleId !== "uninstalled")
      .sort((left, right) => left.sortOrder - right.sortOrder);

    // Whichever arrangement applied last, it applied whole: three distinct positions, 0 to 2.
    expect(members.map((entry) => entry.sortOrder)).toEqual([0, 1, 2]);
    expect(
      [
        ["video", "signage", "calendar"],
        ["calendar", "signage", "video"],
        ["signage", "calendar", "video"],
      ].map((order) => order.join()),
    ).toContain(members.map((entry) => entry.moduleId).join());
  });

  it("returns a deleted group's modules to Ungrouped after those already there, in its order", async () => {
    const ids = (await store.readConfiguration()).groups.map((group) => group.id);
    const [first] = ids;
    if (first === undefined) {
      throw harnessError("Expected a group.");
    }
    await store.arrangeLayout({
      groups: ids.map((id) => ({ id, modules: id === first ? ["video", "signage"] : [] })),
      ungrouped: ["calendar", "livestream"],
    });

    await store.deleteGroup(first);
    const after = await store.readConfiguration();
    const view = resolveDashboardNavigation(after, [
      { id: "calendar", name: "Calendar" },
      { id: "livestream", name: "Livestream" },
      { id: "signage", name: "Signage" },
      { id: "video", name: "Video" },
    ]);

    expect(view.ungrouped.map((entry) => entry.id)).toEqual([
      "calendar",
      "livestream",
      "video",
      "signage",
    ]);
    expect(after.groups.map((group) => group.id)).not.toContain(first);
  });

  it("leaks no database detail in a sanitized failure", async () => {
    await close();

    const error = await store.readConfiguration().catch((caught: unknown) => caught);
    const text = `${String(error)}\n${(error as Error).stack ?? ""}`;

    expect(error).toMatchObject({ code: "DASHBOARD_READ_FAILED" });
    expect(text).not.toContain(database.name);
    expect(text).not.toContain("select");
    expect(text).not.toContain("ekklesia_core_dashboard");
    await safeEnd(admin);
    await dropDatabase(database.name);
  });
});

describe.sequential("live Core migration 0010 — a group's icon", () => {
  it("applies to an installation already arranged under ADR 0027, keeping every group and placement", async () => {
    const upgraded = await createDisposableDatabase("upgrade-0010");
    // Through 0009: the installation as it stands before this change.
    await applyCoreMigrations(upgraded.url, 10);
    const client = await openAdministrativeClient(upgraded.url);
    try {
      expect(
        await safeQuery(
          client,
          `select column_name from information_schema.columns
            where table_name = 'ekklesia_core_dashboard_group' and column_name = 'icon'`,
        ),
      ).toEqual([]);
      await safeQuery(
        client,
        `insert into ekklesia_core_dashboard_group (id, label, sort_order)
           values ('media', 'Media', 10), ('planning', 'Planning', 20)`,
      );
      await safeQuery(
        client,
        `insert into ekklesia_core_dashboard_placement (module_id, group_id, sort_order)
           values ('video', 'media', 10), ('calendar', 'planning', 10), ('roster', null, 3)`,
      );
      const groupsBefore = await safeQuery(
        client,
        `select id, label, sort_order, created_at from ekklesia_core_dashboard_group order by id`,
      );
      const placementsBefore = await safeQuery(
        client,
        `select module_id, group_id, sort_order, updated_at from ekklesia_core_dashboard_placement
          order by module_id`,
      );

      await applyCoreMigrations(upgraded.url);

      expect(
        await safeQuery(
          client,
          `select id, label, sort_order, created_at from ekklesia_core_dashboard_group order by id`,
        ),
      ).toEqual(groupsBefore);
      expect(
        await safeQuery(
          client,
          `select module_id, group_id, sort_order, updated_at
             from ekklesia_core_dashboard_placement order by module_id`,
        ),
      ).toEqual(placementsBefore);
      expect(
        await safeQuery<{ icon: string | null }>(
          client,
          `select icon from ekklesia_core_dashboard_group order by id`,
        ),
      ).toEqual([{ icon: null }, { icon: null }]);

      const handle = createValidatedPostgresPool(upgraded.url);
      try {
        const configuration = await createDashboardStore(
          createDashboardDrizzleView(handle.pool),
        ).readConfiguration();
        expect(configuration.groups).toEqual([
          { icon: null, id: "media", label: "Media", sortOrder: 10 },
          { icon: null, id: "planning", label: "Planning", sortOrder: 20 },
        ]);
      } finally {
        await handle.close();
      }
    } finally {
      await safeEnd(client);
      await dropDatabase(upgraded.name);
    }
  });
});
