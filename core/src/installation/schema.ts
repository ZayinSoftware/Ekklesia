import { sql } from "drizzle-orm";
import { bigint, check, customType, pgTable, text, timestamp } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * The church's name and time zone (ADR 0102 §9, ADR 0046, ADR 0142): one row, seeded by migration
 * 0025 with no name, so an installation shows neutral wording until its owner sets one. A set name is
 * the exact value `parseInstallationName` returned, and `CHECK`s here hold the outer limits beneath
 * that parser.
 *
 * `name_revision` counts changes to the name alone. A Settings tab sends the revision it read, and a
 * change made since is refused rather than overwritten (the S4 approval: one tab must not silently
 * overwrite another's change).
 *
 * `time_zone` is where the church is, as an IANA name (ADR 0142, migration 0029), or null until the
 * owner chooses one: nothing guesses it. It has a revision of its own, for the same reason.
 *
 * This is not `ekklesia_core_installation`, which holds the installation's identifier for the
 * security audit's chain and is frozen by migration 0011.
 */
export const ekklesiaCoreInstallationIdentity = pgTable(
  "ekklesia_core_installation_identity",
  {
    id: text("id").primaryKey().default("singleton"),
    name: text("name"),
    nameRevision: bigint("name_revision", { mode: "number" }).notNull().default(0),
    timeZone: text("time_zone"),
    timeZoneRevision: bigint("time_zone_revision", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("ekklesia_core_installation_identity_singleton_check", sql`${table.id} = 'singleton'`),
    check(
      "ekklesia_core_installation_identity_name_check",
      sql`${table.name} is null or (char_length(${table.name}) between 1 and 120 and ${table.name} = btrim(${table.name}))`,
    ),
    check("ekklesia_core_installation_identity_revision_check", sql`${table.nameRevision} >= 0`),
    // The outer limits only: which names are time zones changes with the server's own data, so the
    // store decides that (`isInstallationTimeZone`), when one is set and again when it is read.
    check(
      "ekklesia_core_installation_identity_time_zone_check",
      sql`${table.timeZone} is null or char_length(${table.timeZone}) between 1 and 64`,
    ),
    check(
      "ekklesia_core_installation_identity_time_zone_revision_check",
      sql`${table.timeZoneRevision} >= 0`,
    ),
  ],
);

/**
 * The installation's logo and how the sidebar shows the church (ADR 0102 §9): one row, seeded by
 * migration 0025 with no logo and the name in the sidebar.
 *
 * The logo is its bytes, its media type, and the SHA-256 of its bytes, all present or all absent;
 * the digest names the logo in its URL (`/api/v1/installation/logo/<digest>`), so a changed logo is a
 * new URL and an unchanged one stays cached. The database itself holds the digest to its bytes, and
 * the size to ADR 0102's 256 KiB. The bytes are checked again before every delivery, so a row
 * written outside the API is never served unchecked.
 *
 * The logo and the sidebar choice each have their own revision, so changing one never overwrites a
 * concurrent change to the other.
 */
export const ekklesiaCoreInstallationBranding = pgTable(
  "ekklesia_core_installation_branding",
  {
    id: text("id").primaryKey().default("singleton"),
    logoMediaType: text("logo_media_type"),
    logoBytes: bytea("logo_bytes"),
    logoDigest: text("logo_digest"),
    logoRevision: bigint("logo_revision", { mode: "number" }).notNull().default(0),
    sidebar: text("sidebar").notNull().default("name"),
    sidebarRevision: bigint("sidebar_revision", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("ekklesia_core_installation_branding_singleton_check", sql`${table.id} = 'singleton'`),
    check(
      "ekklesia_core_installation_branding_logo_check",
      // Each branch is written so it is never NULL: a CHECK that evaluates to NULL passes.
      sql`(${table.logoMediaType} is null and ${table.logoBytes} is null and ${table.logoDigest} is null) or (${table.logoMediaType} is not null and ${table.logoBytes} is not null and ${table.logoDigest} is not null and ${table.logoMediaType} in ('image/png', 'image/svg+xml') and octet_length(${table.logoBytes}) between 1 and 262144 and ${table.logoDigest} = encode(sha256(${table.logoBytes}), 'hex'))`,
    ),
    check(
      "ekklesia_core_installation_branding_sidebar_check",
      sql`${table.sidebar} in ('name', 'logo', 'both', 'hidden')`,
    ),
    check(
      "ekklesia_core_installation_branding_revision_check",
      sql`${table.logoRevision} >= 0 and ${table.sidebarRevision} >= 0`,
    ),
  ],
);

/** Explicit map passed to Drizzle, mirroring `accountSchema`. */
export const installationSchema = {
  installationBranding: ekklesiaCoreInstallationBranding,
  installationIdentity: ekklesiaCoreInstallationIdentity,
} as const;
