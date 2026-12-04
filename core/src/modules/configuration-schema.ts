import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Core-owned storage for the ordinary, non-secret configuration an operator has set for an
 * installed module.
 *
 * **Secret material is never stored here, and there is nowhere to put it.** Ekklesia has no
 * encryption at rest and no key management, so a `secret` key's value is supplied by the deployment
 * environment and resolved into a module's snapshot without ever touching PostgreSQL (ADR 0029).
 * The store refuses to write a key a module declared as `secret`; this table has no column, flag, or
 * convention that would make a plaintext credential look acceptable.
 *
 * **One row per (module, key), not one JSON document per module.** A `jsonb` blob would put every
 * invariant in application code, make a single key impossible to address, and invite exactly the
 * arbitrary-settings-bag this pass exists to avoid — the same reasoning ADR 0027 used to reject a
 * generic settings framework in favour of purpose-built tables.
 *
 * Platform-global, like the Dashboard and lifecycle tables, because Ekklesia has no organization or
 * tenant model to scope it to. When one exists, this table gains a scope column.
 */

/**
 * One stored configuration value.
 *
 * `key` is **data, never an SQL identifier**. It is a value in a parameterized column, so a module
 * declaring an outlandish key can produce a strange row and nothing else — no column, no table, and
 * no dynamic SQL anywhere in this domain.
 *
 * `value` is `text` holding the unparsed literal. Every declared type has one canonical text form,
 * and keeping storage untyped is what makes "a persisted value is never silently trusted" a
 * structural property: nothing can read this as a number until `resolveModuleConfigurationFor` has
 * validated it against the module's own current declaration.
 *
 * `module_id` carries **no foreign key**, for the same reason the lifecycle and Dashboard tables do
 * not: modules are packages discovered on disk, not rows. A value for a module that is not currently
 * deployed is therefore normal and is retained, so redeploying restores an operator's settings
 * rather than resetting them.
 */
export const ekklesiaCoreModuleConfiguration = pgTable(
  "ekklesia_core_module_configuration",
  {
    moduleId: text("module_id").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.moduleId, table.key] }),
    index("ekklesia_core_module_configuration_module_idx").on(table.moduleId),
    // Defense in depth beneath the application-layer identifier contracts, which never produce
    // either: an empty module id or key would be an unaddressable, permanently inert row.
    check("ekklesia_core_module_configuration_module_check", sql`length(${table.moduleId}) > 0`),
    check("ekklesia_core_module_configuration_key_check", sql`length(${table.key}) > 0`),
    // The same 2048-character ceiling the contract and the store enforce, restated where the data
    // actually lives, so no caller — including a future one — can store a value the resolver would
    // then reject as invalid on every boot.
    check("ekklesia_core_module_configuration_value_check", sql`length(${table.value}) <= 2048`),
  ],
);

/** Explicit map passed to Drizzle, mirroring `authorizationSchema`, `dashboardSchema`, and
 * `moduleLifecycleSchema`. */
export const moduleConfigurationSchema = {
  moduleConfiguration: ekklesiaCoreModuleConfiguration,
} as const;
