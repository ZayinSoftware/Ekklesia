import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Core's blocked reasons (`MODULE_BLOCKED_REASONS` in `@ekklesia/contracts`), written out because
 * drizzle-kit cannot load that package. A test holds the two equal.
 */
export const MODULE_INVENTORY_BLOCKED_REASONS = Object.freeze([
  "required_dependency_disabled",
  "required_dependency_blocked",
  "configuration_missing",
  "configuration_invalid",
  "secret_missing",
  "storage_unavailable",
] as const);

/**
 * The modules Core last observed, and nothing else (ADR 0086 §3): what the security audit's module
 * records are compared against. Reconciliation (`reconcileModuleInventory`) is the only writer, and
 * every change it makes is described by its own record (`module.discovered`, `module.removed`,
 * `module.version.changed`, `module.blocked`, `module.unblocked`).
 *
 * This is **not** the enablement decision (`ekklesia_core_module_state`, ADR 0028), and not an
 * installation registry either: it records what was observed, not where a module came from or how it
 * got there. A module no longer observed has its row deleted, so a module that returns is discovered
 * again. Like the other module tables, `module_id` names a package on disk, not a row, so it has no
 * foreign key.
 */
export const ekklesiaCoreModuleInventory = pgTable(
  "ekklesia_core_module_inventory",
  {
    moduleId: text("module_id").primaryKey(),
    /** The module's manifest version as observed, build metadata included. */
    version: text("version").notNull(),
    /** Why an enabled module could not run when last observed, or null when it could (or is disabled). */
    blockedReason: text("blocked_reason"),
    observedAt: timestamp("observed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("ekklesia_core_module_inventory_module_check", sql`length(${table.moduleId}) > 0`),
    check("ekklesia_core_module_inventory_version_check", sql`length(${table.version}) > 0`),
    check(
      "ekklesia_core_module_inventory_blocked_reason_check",
      sql.raw(
        `"blocked_reason" is null or "blocked_reason" in (${MODULE_INVENTORY_BLOCKED_REASONS.map((reason) => `'${reason}'`).join(", ")})`,
      ),
    ),
  ],
);

/** Explicit map passed to Drizzle, mirroring the other module schemas. */
export const moduleInventorySchema = {
  moduleInventory: ekklesiaCoreModuleInventory,
} as const;
