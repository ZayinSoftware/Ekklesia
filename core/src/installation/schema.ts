import { sql } from "drizzle-orm";
import { bigint, check, customType, pgTable, text, timestamp } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * The church's name (ADR 0102 §9, ADR 0046): one row, seeded by migration 0025 with no name, so
 * an installation has none until its owner sets one (what shows meanwhile: ADR 0144). A set name is the exact value
 * `parseInstallationName` returned, and `CHECK`s here hold the outer limits beneath that parser.
 *
 * `name_revision` counts changes to the name alone. A Settings tab sends the revision it read, and a
 * change made since is refused rather than overwritten (the S4 approval: one tab must not silently
 * overwrite another's change).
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
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("ekklesia_core_installation_identity_singleton_check", sql`${table.id} = 'singleton'`),
    check(
      "ekklesia_core_installation_identity_name_check",
      sql`${table.name} is null or (char_length(${table.name}) between 1 and 120 and ${table.name} = btrim(${table.name}))`,
    ),
    check("ekklesia_core_installation_identity_revision_check", sql`${table.nameRevision} >= 0`),
  ],
);

/**
 * The installation's logos and how the sidebar shows the church (ADR 0102 §9, ADR 0133): one row,
 * seeded by migration 0025 with no logo. The sidebar starts with the name and the icon (migration
 * 0029, ADR 0144); 0025 started it with the name alone.
 *
 * Two logos, each optional and neither ranked above the other: the full logo (`logo_*`, the church's
 * full logo or wordmark, and the one logo installations had before ADR 0133) and the compact logo
 * (`compact_logo_*`, a smaller emblem or icon, added by migration 0028). Each is its bytes, its media
 * type, and the SHA-256 of its bytes, all present or all absent; the digest names the logo in its URL
 * (`/api/v1/installation/logo/<digest>`), so a changed logo is a new URL and an unchanged one stays
 * cached. The database itself holds each digest to its bytes, and each size to ADR 0102's 256 KiB.
 * The bytes are checked again before every delivery, so a row written outside the API is never
 * served unchecked.
 *
 * Each logo and the sidebar choice have their own revision, so changing one never overwrites a
 * concurrent change to another.
 */
export const ekklesiaCoreInstallationBranding = pgTable(
  "ekklesia_core_installation_branding",
  {
    id: text("id").primaryKey().default("singleton"),
    logoMediaType: text("logo_media_type"),
    logoBytes: bytea("logo_bytes"),
    logoDigest: text("logo_digest"),
    logoRevision: bigint("logo_revision", { mode: "number" }).notNull().default(0),
    compactLogoMediaType: text("compact_logo_media_type"),
    compactLogoBytes: bytea("compact_logo_bytes"),
    compactLogoDigest: text("compact_logo_digest"),
    compactLogoRevision: bigint("compact_logo_revision", { mode: "number" }).notNull().default(0),
    sidebar: text("sidebar").notNull().default("both"),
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
      sql`${table.sidebar} in ('name', 'compact-logo', 'logo', 'both', 'hidden')`,
    ),
    check(
      "ekklesia_core_installation_branding_revision_check",
      sql`${table.logoRevision} >= 0 and ${table.sidebarRevision} >= 0`,
    ),
    check(
      "ekklesia_core_installation_branding_compact_logo_check",
      // As the full logo's check: each branch is written so it is never NULL.
      sql`(${table.compactLogoMediaType} is null and ${table.compactLogoBytes} is null and ${table.compactLogoDigest} is null) or (${table.compactLogoMediaType} is not null and ${table.compactLogoBytes} is not null and ${table.compactLogoDigest} is not null and ${table.compactLogoMediaType} in ('image/png', 'image/svg+xml') and octet_length(${table.compactLogoBytes}) between 1 and 262144 and ${table.compactLogoDigest} = encode(sha256(${table.compactLogoBytes}), 'hex'))`,
    ),
    check(
      "ekklesia_core_installation_branding_compact_logo_revision_check",
      sql`${table.compactLogoRevision} >= 0`,
    ),
  ],
);

/** Explicit map passed to Drizzle, mirroring `accountSchema`. */
export const installationSchema = {
  installationBranding: ekklesiaCoreInstallationBranding,
  installationIdentity: ekklesiaCoreInstallationIdentity,
} as const;
