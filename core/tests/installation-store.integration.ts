import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  createInstallationDrizzleView,
  createInstallationStore,
  type InstallationSettings,
  type InstallationStore,
  InstallationStoreError,
  installationLogoDigest,
  readInstallationName,
} from "../src/installation/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * The church's name and branding against real PostgreSQL (ADR 0102 §9, migration 0025): what only a
 * database can prove. The migration seeds one row each; the runtime role changes them in place and
 * can neither add nor remove one; the database refuses a logo whose digest is not its bytes'; each
 * field's revision stops a stale change without blocking another field's; concurrent changes from
 * the same revision commit one; each change and its audit record commit together and never carry a
 * value; and a row written outside the store is checked before it is shown or delivered. The compact
 * logo (ADR 0133, migration 0028) sits beside the full one with its own revision and record. A new
 * installation's sidebar starts with the name and the icon, and an upgrade never changes what a church
 * chose or set (ADR 0144, migration 0029).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures", "installation-logo");
const tracked = new Set<string>();
const actor = { id: "user-owner", kind: "account" } as const;

/** Every migration, or, with `through`, those up to and including that one. */
async function migrate(database: RestrictedDatabase, through?: string): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-installation-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory: path.join(here, "..", "drizzle"),
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    // The store's tables come with 0025; later migrations (0026, Dashboard mail's audit index) apply too.
    expect(aggregate.migrations.map((migration) => migration.identity)).toContain(
      "core:0025_installation_identity_branding",
    );
    const end =
      through === undefined
        ? aggregate.migrations.length
        : aggregate.migrations.findIndex((migration) => migration.identity === through) + 1;
    expect(end, through).toBeGreaterThan(0);
    await applyModuleMigrations({
      aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, end) },
      database: createPostgresMigrationDatabase(database.ownerUrl),
      privileges: migrationPrivileges(database),
    });
    await assertRestrictedRuntime(database.runtimeUrl);
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The statement's outcome: `ok`, or the SQLSTATE it was refused with. */
async function attempt(url: string, text: string, values: unknown[] = []): Promise<string> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query(text, values);
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function identityRecords(url: string) {
  return query<{ metadata: Record<string, unknown>; actor_id: string; target_kind: string }>(
    url,
    `SELECT metadata, actor_id, target_kind FROM ekklesia_core_security_audit
      WHERE action = 'settings.identity.update' ORDER BY position`,
  );
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "accepted";
  } catch (error) {
    if (error instanceof InstallationStoreError) {
      return error.refusal === undefined ? error.code : `${error.code} ${error.refusal}`;
    }
    throw error;
  }
}

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

describe.sequential("live installation store", () => {
  let database: RestrictedDatabase;
  let close: () => Promise<void>;
  let store: InstallationStore;
  let newStore: () => InstallationStore;
  let readName: () => ReturnType<typeof readInstallationName>;
  let settings: InstallationSettings;
  const png = () => readFile(path.join(fixtures, "rgba.png"));
  const svg = () => readFile(path.join(fixtures, "plain-export.svg"));

  it("seeds one row each, which the runtime role may change but not add to or remove", async () => {
    const name = `ekk_inst_${process.pid}_${randomBytes(4).toString("hex")}`;
    tracked.add(name);
    database = await createRestrictedDatabase(name);
    await migrate(database);
    const handle = createValidatedPostgresPool(database.runtimeUrl);
    close = handle.close;
    const db = createInstallationDrizzleView(handle.pool);
    newStore = () => createInstallationStore(db);
    store = newStore();
    readName = () => readInstallationName(db);

    expect(
      await query(database.runtimeUrl, "SELECT id, name FROM ekklesia_core_installation_identity"),
    ).toEqual([{ id: "singleton", name: null }]);
    expect(
      await query(
        database.runtimeUrl,
        "SELECT id, logo_media_type, logo_digest, sidebar FROM ekklesia_core_installation_branding",
      ),
    ).toEqual([{ id: "singleton", logo_digest: null, logo_media_type: null, sidebar: "both" }]);
    const runtime = database.runtimeUrl;
    expect(
      await attempt(runtime, "INSERT INTO ekklesia_core_installation_identity (id) VALUES ('x')"),
    ).toBe("42501");
    expect(await attempt(runtime, "DELETE FROM ekklesia_core_installation_identity")).toBe("42501");
    expect(await attempt(runtime, "DELETE FROM ekklesia_core_installation_branding")).toBe("42501");
    expect(await attempt(runtime, "TRUNCATE ekklesia_core_installation_branding")).toBe("42501");
  });

  it("starts with no name, no logo, and the name and icon in the sidebar (ADR 0144)", async () => {
    settings = await store.readSettings();
    expect(settings).toEqual({
      compactLogo: null,
      compactLogoRevision: 0,
      logo: null,
      logoRevision: 0,
      name: null,
      nameRevision: 0,
      sidebar: "both",
      sidebarRevision: 0,
    });
    expect(await store.readPresentation()).toEqual({
      compactLogo: null,
      logo: null,
      name: null,
      sidebar: "both",
    });
    expect(await readName()).toEqual({ state: "not-configured" });
  });

  it("sets the name, records which field changed and never the name, and reads it back", async () => {
    settings = await store.setName({ actor, expectedRevision: 0, name: "  Église Saint-Jean  " });
    expect(settings).toMatchObject({ name: "Église Saint-Jean", nameRevision: 1 });
    expect(await readName()).toEqual({ state: "present", value: "Église Saint-Jean" });
    const records = await identityRecords(database.runtimeUrl);
    expect(records).toEqual([
      {
        actor_id: "user-owner",
        metadata: { change: "set", field: "name" },
        target_kind: "installation",
      },
    ]);
    expect(JSON.stringify(records)).not.toContain("Jean");
  });

  it("records nothing for saving what is already stored, even from a stale view", async () => {
    settings = await store.setName({ actor, expectedRevision: 0, name: "Église Saint-Jean" });
    expect(settings.nameRevision).toBe(1);
    expect(await identityRecords(database.runtimeUrl)).toHaveLength(1);
  });

  it("refuses a change made from a stale view, and changes nothing", async () => {
    expect(
      await refusal(store.setName({ actor, expectedRevision: 0, name: "Another Church" })),
    ).toBe("INSTALLATION_CHANGED");
    expect((await store.readSettings()).name).toBe("Église Saint-Jean");
    expect(await identityRecords(database.runtimeUrl)).toHaveLength(1);
  });

  it("keeps each field's revision its own: a name change never blocks a sidebar or logo change", async () => {
    settings = await store.setSidebar({ actor, expectedRevision: 0, sidebar: "logo" });
    expect(settings).toMatchObject({ nameRevision: 1, sidebar: "logo", sidebarRevision: 1 });
    const bytes = await png();
    settings = await store.setLogo({ actor, bytes, expectedRevision: 0, mediaType: "image/png" });
    expect(settings).toMatchObject({
      logo: { digest: installationLogoDigest(bytes), mediaType: "image/png" },
      logoRevision: 1,
      name: "Église Saint-Jean",
      sidebar: "logo",
    });
    expect((await identityRecords(database.runtimeUrl)).map((record) => record.metadata)).toEqual([
      { change: "set", field: "name" },
      { change: "set", field: "sidebar" },
      { change: "set", field: "logo" },
    ]);
  });

  it("delivers the current logo by its digest, and an old digest stops working", async () => {
    const first = await png();
    const firstDigest = installationLogoDigest(first);
    const delivered = await store.readLogo(firstDigest);
    expect(delivered?.mediaType).toBe("image/png");
    expect(delivered?.bytes.equals(first)).toBe(true);

    const second = await svg();
    settings = await store.setLogo({
      actor,
      bytes: second,
      expectedRevision: 1,
      mediaType: "image/svg+xml",
    });
    expect(settings.logo?.digest).toBe(installationLogoDigest(second));
    expect(await store.readLogo(firstDigest)).toBeUndefined();
    expect((await store.readLogo(installationLogoDigest(second)))?.bytes.equals(second)).toBe(true);
    expect(await store.readLogo("not-a-digest")).toBeUndefined();
  });

  it("keeps the compact logo its own: its own revision and record, delivered by its own digest", async () => {
    const full = await svg();
    const compact = await png();
    const recorded = (await identityRecords(database.runtimeUrl)).length;
    // The full logo's revision is 2 by now; the compact logo's own is still 0.
    expect(
      await refusal(
        store.setCompactLogo({
          actor,
          bytes: compact,
          expectedRevision: 2,
          mediaType: "image/png",
        }),
      ),
    ).toBe("INSTALLATION_CHANGED");
    settings = await store.setCompactLogo({
      actor,
      bytes: compact,
      expectedRevision: 0,
      mediaType: "image/png",
    });
    expect(settings).toMatchObject({
      compactLogo: { digest: installationLogoDigest(compact), mediaType: "image/png" },
      compactLogoRevision: 1,
      logo: { digest: installationLogoDigest(full), mediaType: "image/svg+xml" },
      logoRevision: 2,
    });
    expect(await newStore().readPresentation()).toMatchObject({
      compactLogo: settings.compactLogo,
      logo: settings.logo,
    });
    expect((await store.readLogo(installationLogoDigest(compact)))?.bytes.equals(compact)).toBe(
      true,
    );
    expect((await store.readLogo(installationLogoDigest(full)))?.bytes.equals(full)).toBe(true);
    // Saving the same file again records nothing; the record names the field, never the file.
    settings = await store.setCompactLogo({
      actor,
      bytes: compact,
      expectedRevision: 0,
      mediaType: "image/png",
    });
    expect(settings.compactLogoRevision).toBe(1);
    expect(
      (await identityRecords(database.runtimeUrl)).slice(recorded).map((record) => record.metadata),
    ).toEqual([{ change: "set", field: "compact-logo" }]);
    expect(
      await refusal(
        store.setCompactLogo({
          actor,
          bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'),
          expectedRevision: 1,
          mediaType: "image/svg+xml",
        }),
      ),
    ).toBe("INSTALLATION_LOGO_INVALID INSTALLATION_LOGO_UNSAFE");
  });

  it("hides the sidebar's branding, and keeps the name and logo for everything else", async () => {
    const before = await store.readSettings();
    expect(before.sidebar).toBe("logo");
    const logo = before.logo;
    expect(logo).not.toBeNull();
    const recorded = (await identityRecords(database.runtimeUrl)).length;

    settings = await store.setSidebar({
      actor,
      expectedRevision: before.sidebarRevision,
      sidebar: "hidden",
    });
    // Only the sidebar's choice and its revision change.
    expect(settings).toEqual({
      ...before,
      sidebar: "hidden",
      sidebarRevision: before.sidebarRevision + 1,
    });
    // Stored: another store reads it from the database, and so does the runtime role.
    expect(await newStore().readPresentation()).toEqual({
      compactLogo: before.compactLogo,
      logo,
      name: before.name,
      sidebar: "hidden",
    });
    expect(
      await query(database.runtimeUrl, "SELECT sidebar FROM ekklesia_core_installation_branding"),
    ).toEqual([{ sidebar: "hidden" }]);
    // The name and the logo are still there for sign-in, mail and the password policy.
    expect(await readName()).toEqual({ state: "present", value: before.name });
    expect((await store.readLogo(logo?.digest ?? ""))?.mediaType).toBe(logo?.mediaType);
    // Recorded as a change to the sidebar's field, never the choice.
    const records = await identityRecords(database.runtimeUrl);
    expect(records.slice(recorded).map((record) => record.metadata)).toEqual([
      { change: "set", field: "sidebar" },
    ]);
    expect(JSON.stringify(records)).not.toContain("hidden");

    // Saving it again records nothing, even from a stale view; changing it from one is refused.
    settings = await store.setSidebar({
      actor,
      expectedRevision: before.sidebarRevision,
      sidebar: "hidden",
    });
    expect(settings.sidebarRevision).toBe(before.sidebarRevision + 1);
    expect(
      await refusal(
        store.setSidebar({ actor, expectedRevision: before.sidebarRevision, sidebar: "name" }),
      ),
    ).toBe("INSTALLATION_CHANGED");
    expect((await store.readSettings()).sidebar).toBe("hidden");
    expect(await identityRecords(database.runtimeUrl)).toHaveLength(recorded + 1);

    // Back to the name and the logo, from the current revision.
    settings = await store.setSidebar({
      actor,
      expectedRevision: before.sidebarRevision + 1,
      sidebar: "both",
    });
    expect(settings).toMatchObject({
      sidebar: "both",
      sidebarRevision: before.sidebarRevision + 2,
    });
  });

  it("takes each of the five sidebar choices (ADR 0133): the compact logo alone among them", async () => {
    const before = await store.readSettings();
    let revision = before.sidebarRevision;
    for (const sidebar of ["compact-logo", "logo", "name", "hidden", "both"] as const) {
      const settings = await store.setSidebar({ actor, expectedRevision: revision, sidebar });
      expect(settings).toMatchObject({ sidebar, sidebarRevision: revision + 1 });
      expect((await store.readPresentation()).sidebar).toBe(sidebar);
      revision += 1;
    }
    // Stored as it is written, which the database's own check now allows.
    expect(
      await query<{ sidebar: string }>(
        database.runtimeUrl,
        "SELECT sidebar FROM ekklesia_core_installation_branding",
      ),
    ).toEqual([{ sidebar: "both" }]);
    await store.setSidebar({ actor, expectedRevision: revision, sidebar: before.sidebar });
  });

  it("refuses a sidebar choice other than the five, in the store and in the database", async () => {
    const current = await store.readSettings();
    for (const sidebar of ["neither", "none", "Hidden", "compact", "full-logo", "", null]) {
      expect(
        await refusal(
          store.setSidebar({
            actor,
            expectedRevision: current.sidebarRevision,
            sidebar: sidebar as never,
          }),
        ),
      ).toBe("INSTALLATION_SIDEBAR_INVALID");
    }
    for (const sidebar of ["none", "Hidden", "compact", "full-logo"]) {
      expect(
        await attempt(
          database.runtimeUrl,
          "UPDATE ekklesia_core_installation_branding SET sidebar = $1",
          [sidebar],
        ),
      ).toBe("23514");
    }
    expect(await store.readSettings()).toEqual(current);
  });

  it("refuses a name or logo the checks refuse, with the refusal's code", async () => {
    expect(await refusal(store.setName({ actor, expectedRevision: 1, name: "A\nBcc: x" }))).toBe(
      "INSTALLATION_NAME_INVALID INSTALLATION_NAME_INVALID_CHARACTER",
    );
    expect(
      await refusal(
        store.setLogo({
          actor,
          bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'),
          expectedRevision: 2,
          mediaType: "image/svg+xml",
        }),
      ),
    ).toBe("INSTALLATION_LOGO_INVALID INSTALLATION_LOGO_UNSAFE");
    expect(
      await refusal(
        store.setLogo({
          actor,
          bytes: await png(),
          expectedRevision: 2,
          mediaType: "image/svg+xml",
        }),
      ),
    ).toBe("INSTALLATION_LOGO_INVALID INSTALLATION_LOGO_INVALID");
    expect(await refusal(store.setSidebar({ actor, expectedRevision: 1, sidebar: "banner" }))).toBe(
      "INSTALLATION_SIDEBAR_INVALID",
    );
    expect(await refusal(store.setSidebar({ actor, expectedRevision: -1, sidebar: "logo" }))).toBe(
      "INSTALLATION_REVISION_INVALID",
    );
  });

  it("commits exactly one of two concurrent changes made from the same revision", async () => {
    const current = await store.readSettings();
    const outcomes = await Promise.all([
      refusal(store.setName({ actor, expectedRevision: current.nameRevision, name: "First" })),
      refusal(
        newStore().setName({ actor, expectedRevision: current.nameRevision, name: "Second" }),
      ),
    ]);
    expect(outcomes.sort()).toEqual(["INSTALLATION_CHANGED", "accepted"]);
    expect((await store.readSettings()).nameRevision).toBe(current.nameRevision + 1);
  });

  it("removes each logo on its own and clears the name, recording each as cleared", async () => {
    const current = await store.readSettings();
    const compact = current.compactLogo;
    expect(compact).not.toBeNull();
    settings = await store.removeLogo({ actor, expectedRevision: current.logoRevision });
    expect(settings.logo).toBeNull();
    // The compact logo stays, and is still delivered.
    expect(settings.compactLogo).toEqual(compact);
    expect((await store.readLogo(compact?.digest ?? ""))?.mediaType).toBe("image/png");
    settings = await store.removeCompactLogo({
      actor,
      expectedRevision: current.compactLogoRevision,
    });
    expect(settings.compactLogo).toBeNull();
    expect(await store.readLogo(compact?.digest ?? "")).toBeUndefined();
    settings = await store.setName({ actor, expectedRevision: current.nameRevision, name: null });
    expect(settings.name).toBeNull();
    expect(await readName()).toEqual({ state: "not-configured" });
    expect(
      (await identityRecords(database.runtimeUrl)).slice(-3).map((record) => record.metadata),
    ).toEqual([
      { change: "cleared", field: "logo" },
      { change: "cleared", field: "compact-logo" },
      { change: "cleared", field: "name" },
    ]);
  });

  it("holds the logo's bytes, type, digest and size in the database itself", async () => {
    const runtime = database.runtimeUrl;
    const bytes = await png();
    for (const prefix of ["logo", "compact_logo"]) {
      const update = (mediaType: string | null, value: Buffer | null, digest: string | null) =>
        attempt(
          runtime,
          `UPDATE ekklesia_core_installation_branding
              SET ${prefix}_media_type = $1, ${prefix}_bytes = $2, ${prefix}_digest = $3`,
          [mediaType, value, digest],
        );
      expect(await update("image/png", bytes, "0".repeat(64)), prefix).toBe("23514");
      expect(await update("image/gif", bytes, installationLogoDigest(bytes)), prefix).toBe("23514");
      expect(await update(null, bytes, installationLogoDigest(bytes)), prefix).toBe("23514");
      expect(await update("image/png", null, null), prefix).toBe("23514");
      const large = Buffer.alloc(256 * 1024 + 1);
      expect(await update("image/png", large, installationLogoDigest(large)), prefix).toBe("23514");
      expect(
        await attempt(
          runtime,
          `UPDATE ekklesia_core_installation_branding SET ${prefix}_revision = -1`,
        ),
        prefix,
      ).toBe("23514");
    }
    expect(
      await attempt(runtime, "UPDATE ekklesia_core_installation_identity SET name = ' padded '"),
    ).toBe("23514");
    expect(
      await attempt(runtime, "UPDATE ekklesia_core_installation_identity SET name = $1", [
        "x".repeat(121),
      ]),
    ).toBe("23514");
    expect(
      await attempt(runtime, "UPDATE ekklesia_core_installation_branding SET sidebar = 'banner'"),
    ).toBe("23514");
  });

  it("checks a row written outside the store before showing or delivering it", async () => {
    const unsafe = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect onload="alert(1)"/></svg>',
    );
    const digest = installationLogoDigest(unsafe);
    // The database's own checks pass: they hold the digest and the size, not what an SVG contains.
    expect(
      await attempt(
        database.ownerUrl,
        `UPDATE ekklesia_core_installation_branding
            SET logo_media_type = 'image/svg+xml', logo_bytes = $1, logo_digest = $2,
                compact_logo_media_type = 'image/svg+xml', compact_logo_bytes = $1,
                compact_logo_digest = $2`,
        [unsafe, digest],
      ),
    ).toBe("ok");
    expect(
      await attempt(database.ownerUrl, "UPDATE ekklesia_core_installation_identity SET name = $1", [
        "Grace‮evil",
      ]),
    ).toBe("ok");
    for (const reader of [store, newStore()]) {
      expect(await reader.readPresentation()).toEqual({
        compactLogo: null,
        logo: null,
        name: null,
        sidebar: "both",
      });
      expect(await reader.readLogo(digest)).toBeUndefined();
    }
    expect(await readName()).toEqual({ state: "not-configured" });
  });

  it("fails closed when it can't tell what the name is", async () => {
    await query(database.ownerUrl, "DELETE FROM ekklesia_core_installation_identity");
    try {
      expect(await refusal(readName())).toBe("INSTALLATION_READ_FAILED");
      expect(await refusal(store.readPresentation())).toBe("INSTALLATION_READ_FAILED");
    } finally {
      await query(
        database.ownerUrl,
        "INSERT INTO ekklesia_core_installation_identity (id) VALUES ('singleton')",
      );
      await close();
    }
  });
});

/** Each installation as it was before migration 0029, and the sidebar it has after it. */
const SIDEBAR_UPGRADES = [
  { after: "both", change: undefined, was: "nothing set and nothing chosen" },
  {
    after: "name",
    change:
      "UPDATE ekklesia_core_installation_identity SET name = 'Grace Church', name_revision = 1",
    was: "a name, and the sidebar never chosen",
  },
  {
    after: "name",
    change: `UPDATE ekklesia_core_installation_branding
                SET logo_media_type = 'image/png', logo_bytes = '\\x01',
                    logo_digest = encode(sha256('\\x01'), 'hex'), logo_revision = 1`,
    was: "a logo, and the sidebar never chosen",
  },
  {
    after: "name",
    change: `UPDATE ekklesia_core_installation_branding
                SET compact_logo_media_type = 'image/png', compact_logo_bytes = '\\x01',
                    compact_logo_digest = encode(sha256('\\x01'), 'hex'), compact_logo_revision = 1`,
    was: "an icon, and the sidebar never chosen",
  },
  {
    after: "name",
    change: "UPDATE ekklesia_core_installation_branding SET sidebar_revision = 2",
    was: "nothing set, and Name chosen",
  },
  {
    after: "hidden",
    change:
      "UPDATE ekklesia_core_installation_branding SET sidebar = 'hidden', sidebar_revision = 1",
    was: "nothing set, and Hidden chosen",
  },
] as const;

describe("migration 0029 on an installation that already runs (ADR 0144)", () => {
  it.each(SIDEBAR_UPGRADES)("$was: the sidebar shows $after", async ({ after, change }) => {
    const name = `ekk_inst29_${process.pid}_${randomBytes(4).toString("hex")}`;
    tracked.add(name);
    const upgraded = await createRestrictedDatabase(name);
    await migrate(upgraded, "core:0028_installation_compact_logo");
    if (change !== undefined) {
      await query(upgraded.runtimeUrl, change);
    }
    const row = () =>
      query<Record<string, unknown>>(
        upgraded.runtimeUrl,
        "SELECT to_jsonb(b) - 'sidebar' AS rest, sidebar FROM ekklesia_core_installation_branding AS b",
      );
    const [before] = await row();

    await migrate(upgraded);

    // The choice alone may change: never its revision, a logo, or anything else in the row.
    expect(await row()).toEqual([{ rest: before?.rest, sidebar: after }]);
  });
});
