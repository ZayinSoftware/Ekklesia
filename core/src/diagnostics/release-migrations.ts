import { CORE_MIGRATION_SOURCE_ID, type MigrationPlanResult } from "../migrations/index.js";

/**
 * What Doctor's own migration plan says about the database against this release (#44), for the
 * checks that compare the database's protections with this release's definitions. Those checks use
 * the release as the reference, never the database (#189), so a database that has not yet applied
 * this release's migrations differs from it exactly as a changed one would: a migration that replaces
 * a protected function, or adds a protected trigger, is seen as a changed or missing protection until
 * it is applied.
 */
export interface ReleaseMigrationState {
  /** This release's Core migrations that the database has not applied: pending, or awaiting approval. */
  readonly pendingCoreMigrations: number;
}

/**
 * Counts this release's Core migrations that the database has not applied. A module's pending
 * migrations do not count: protections are Core's objects, and nothing a module installs replaces
 * them.
 */
export function releaseMigrationState(plan: MigrationPlanResult): ReleaseMigrationState {
  return Object.freeze({
    pendingCoreMigrations: plan.entries.filter(
      (entry) =>
        entry.moduleId === CORE_MIGRATION_SOURCE_ID &&
        (entry.status === "pending" || entry.status === "approval-blocked"),
    ).length,
  });
}

/** True when the database has not applied every one of this release's Core migrations. */
export function databaseBehindRelease(release: ReleaseMigrationState | undefined): boolean {
  return release !== undefined && release.pendingCoreMigrations > 0;
}

/**
 * The sentence a protection check gives when the database is behind this release: why the release
 * cannot tell an upgrade from a change yet. The check keeps its failure, and keeps naming every
 * object, because a database behind its release may also have been changed.
 */
export function databaseBehindReleaseLine(release: ReleaseMigrationState): string {
  const count = release.pendingCoreMigrations;
  return `This database is behind this release: ${count} Core ${count === 1 ? "migration is" : "migrations are"} not applied yet (postgresql.plan). A release's migrations replace and add protections like these, so until they are applied this release cannot tell an upgrade from a change.`;
}

/**
 * When the difference is known to be the upgrade's: every object named is one the pending migrations
 * change, in a database the earlier release's Doctor found in place just before. Only then is applying
 * them first the way on.
 */
export const EXPECTED_UPGRADE_DIFFERENCE_LINE =
  "If every difference above is one the pending migrations make (this database is being upgraded, the earlier release's Doctor found its protections in place just before, and this release's notes name these objects), apply them, then run Doctor again.";

/**
 * Doctor passing once the migrations are applied shows that the protections now match this release.
 * It never shows that capture was complete while they differed.
 */
export const CLEAN_RECHECK_LIMIT =
  "Doctor passing after the migrations shows only that the protections now match this release, not that nothing went uncaptured while they differed.";
