/**
 * What a module may read about the installation it runs in (ADR 0142): today, the church's time zone.
 *
 * Present as `services.installation` in `start`, `stop`, and every handler when the running Core
 * provides it; absent on an earlier Core, so a module detects it rather than assuming it.
 */
export interface ModuleInstallation {
  /**
   * The church's time zone: an IANA name of a place (`America/Denver`), one this process can calculate
   * with, or `null` while the owner hasn't chosen one.
   *
   * **Ask each time you need it, and don't keep the answer.** The owner can change it while your
   * module runs, and the next call gives the new one. This is not configuration, which stays fixed
   * until a restart (ADR 0029). Nothing tells your module that it changed, so anything it calculated
   * from the time zone is calculated when it is asked for, or again when it is next used.
   *
   * **`null` is an answer.** Nobody has said where the church is, and Core never guesses. Say that the
   * time zone isn't set where a person can act on it; never show a guessed time as the church's.
   *
   * Core reads it from the database on each call, outside any transaction of yours. A read that fails
   * rejects with the error your own failed query does: `MODULE_DATABASE_QUERY_FAILED`
   * (`isModuleDatabaseError`).
   */
  timeZone(): Promise<string | null>;
}
