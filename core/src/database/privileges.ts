import {
  moduleIdOfTablePrefix,
  moduleLoginRoleMarker,
  moduleLoginRoleName,
  moduleTablesRoleSql,
  OVERLAPPING_MODULES_SQL,
} from "./module-roles.js";
import { DATABASE_ROLE_MARKER_PREFIX, dollarQuoteTag, sqlLiteral } from "./roles.js";

/**
 * Core's privilege manifest (ADR 0084 §2): exactly what the runtime role, the sealer role and each
 * module's login may do to each Core object. Migrations never name a role. Grants come from here, reconciled by
 * `pnpm migrations:apply` inside its own transaction and by provisioning, and compared exactly by
 * Doctor. Tests hold this manifest equal to a migrated database, so a new Core table or function
 * cannot ship without an entry.
 *
 * **ADR 0080 layer 3 in its strict form (P2), with the audit worker separated (P4).**
 *
 * - **The runtime role** (the API's own statements, Doctor, and the operator commands)
 *   holds `SELECT` only on every audit table. It appends records through the `SECURITY DEFINER`
 *   append function alone, which also sets the restore marker as the owner (migration 0016). It
 *   cannot insert or change a record, a link, a checkpoint, or the sealer's or the audit worker's
 *   state, and it cannot call the re-baseline or the worker's claim or checkpoint functions.
 * - **The sealer role** (the audit worker alone: the sealer and the checkpoint signer, ADR 0084 §6)
 *   holds exactly what those two need:
 *   - `INSERT` on links;
 *   - `UPDATE` on the sealer row's five reader columns (`SEALER_PROGRESS_COLUMNS`), never the
 *     restore marker;
 *   - `EXECUTE` on the re-baseline and on the worker's claim and checkpoint functions;
 *   - `EXECUTE` on the append function, to record `audit.restore.detected` for a host anchor the
 *     database does not reach, and `audit.gap.acknowledge` from the `audit` service;
 *   - `SELECT` on what it reads: records, links, its row, checkpoints, the worker's claim, the
 *     recorded digests, and the installation's identity.
 *
 *   It reads no identity, authorization, module, or event table, and it owns nothing.
 * - **A module's login** (ADR 0153 §1: the API, for that module's statements) holds `EXECUTE` on the
 *   functions through which Core takes part in its transaction, nothing on any Core table, and the
 *   module rule on its own objects.
 */

export type RuntimeTablePrivilege = "SELECT" | "INSERT" | "UPDATE" | "DELETE";

const TABLE_PRIVILEGE_ORDER: readonly RuntimeTablePrivilege[] = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
];

export interface CoreTableManifestEntry {
  /** What the runtime role holds on the whole table. Empty means nothing. */
  readonly runtime: readonly RuntimeTablePrivilege[];
  /** What the sealer role holds on the whole table (ADR 0084 P4). Empty means nothing. */
  readonly sealer: readonly RuntimeTablePrivilege[];
  /** `UPDATE` on these columns only, for the sealer role, beside `sealer` (column privileges). */
  readonly sealerUpdateColumns?: readonly string[];
  /** Why a restricted table holds what it does. */
  readonly note?: string;
}

export interface CoreFunctionManifestEntry {
  /** Whether the runtime role holds `EXECUTE`. Trigger functions never need it: PostgreSQL does not
   * check `EXECUTE` when it fires a trigger. */
  readonly runtimeExecute: boolean;
  /** Whether the sealer role holds `EXECUTE` (ADR 0084 P4). */
  readonly sealerExecute: boolean;
  /** Whether every module's login holds `EXECUTE` (ADR 0153 §4). */
  readonly moduleExecute: boolean;
  /** Whether the function is `SECURITY DEFINER`: the audit's append function (P2), the event log's
   * capture function (ADR 0085 §2), and every transition the runtime or the sealer role may call. */
  readonly securityDefiner: boolean;
}

/** A role the manifest grants to: the API's, or the audit worker's. */
export type ManifestRole = "runtime" | "sealer";

const dml: readonly RuntimeTablePrivilege[] = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
]);
const readOnly: readonly RuntimeTablePrivilege[] = Object.freeze(["SELECT"]);

const none: readonly RuntimeTablePrivilege[] = Object.freeze([]);
const readAndInsert: readonly RuntimeTablePrivilege[] = Object.freeze(["SELECT", "INSERT"]);
/** Rows a service creates and changes but never deletes (ADR 0087 §1). */
const noDelete: readonly RuntimeTablePrivilege[] = Object.freeze(["SELECT", "INSERT", "UPDATE"]);
/** A seeded row a service changes in place but never creates or deletes (ADR 0102 §9). */
const readAndUpdate: readonly RuntimeTablePrivilege[] = Object.freeze(["SELECT", "UPDATE"]);

/** An ordinary table: the runtime role's privileges, and none for the sealer role. */
function table(runtime: readonly RuntimeTablePrivilege[], note?: string): CoreTableManifestEntry {
  return Object.freeze({ runtime, sealer: none, ...(note === undefined ? {} : { note }) });
}

/** An audit table the sealer role also reads, and may write as listed (ADR 0084 P4). */
function auditTable(
  runtime: readonly RuntimeTablePrivilege[],
  sealer: readonly RuntimeTablePrivilege[],
  note: string,
  sealerUpdateColumns?: readonly string[],
): CoreTableManifestEntry {
  return Object.freeze({
    runtime,
    sealer,
    note,
    ...(sealerUpdateColumns === undefined
      ? {}
      : { sealerUpdateColumns: Object.freeze([...sealerUpdateColumns]) }),
  });
}

/**
 * The sealer row's columns the sealer itself writes (ADR 0084 §5): the shared reader's four and the
 * newest window target. From P4 only the sealer role may update them. `restore_detected_at` is not
 * among them: only the definer append function (restore check A) and the definer re-baseline set or
 * clear it.
 */
export const SEALER_PROGRESS_COLUMNS = Object.freeze([
  "done_snapshot",
  "target_snapshot",
  "window_key",
  "generation",
  "latest_snapshot",
] as const);

/** Every Core table, keyed by name, all in schema `public`. */
export const CORE_TABLE_MANIFEST: Readonly<Record<string, CoreTableManifestEntry>> = Object.freeze({
  ekklesia_core_account: table(dml),
  // Account status (migration 0019, ADR 0088 §3): the runtime role reads it to enforce and report
  // status, and never writes it. Only the host operator's command does, as the owner.
  ekklesia_core_account_status: table(
    readOnly,
    "Written only by the operator's command, as the owner (ADR 0088).",
  ),
  ekklesia_core_authorization_audit: table(readOnly, "Frozen by migration 0011."),
  ekklesia_core_dashboard_group: table(dml),
  ekklesia_core_dashboard_placement: table(dml),
  ekklesia_core_device: table(dml),
  ekklesia_core_device_pairing_request: table(dml),
  ekklesia_core_device_permission: table(dml),
  // What production needs before it may encrypt, and the activation record (ADR 0081; plan task 50):
  // the runtime role reads it, so nothing in the API process can activate encryption.
  ekklesia_core_encryption_setup: table(
    readOnly,
    "Written only by Stage 2.5b's activation command, as the owner (ADR 0081, plan D5).",
  ),
  // The event log (ADR 0085 §2.5): readable, as ADR 0075's privacy rules assume, and never written by
  // the runtime role. Only the capture trigger appends, and only task 11's fenced Core functions will
  // change delivery state.
  ekklesia_core_event: table(readOnly, "Appended only by the definer capture trigger (ADR 0085)."),
  ekklesia_core_event_consumer: table(
    readOnly,
    "Delivery state: changed only through Core's delivery functions (ADR 0085 §4, task 11).",
  ),
  ekklesia_core_event_deferred_stream: table(
    readOnly,
    "Delivery state: changed only through Core's delivery functions (ADR 0085 §4, task 11).",
  ),
  ekklesia_core_event_delivery: table(
    readOnly,
    "Restore marker set only by the capture trigger; the rest by the delivery functions (task 11).",
  ),
  ekklesia_core_event_retention_snapshot: table(
    readOnly,
    "Retention snapshots: written only by the delivery functions (ADR 0085 §4, task 11).",
  ),
  ekklesia_core_event_stream: table(
    readOnly,
    "Stream heads: advanced only by the definer capture trigger (ADR 0085).",
  ),
  ekklesia_core_grant: table(dml),
  ekklesia_core_installed_scope_type: table(dml),
  ekklesia_core_installation: auditTable(
    readOnly,
    readOnly,
    "Written once by migration 0011, then frozen. The sealer reads the installation's id for the chain's genesis.",
  ),
  // The church's name and the installation's branding (migration 0025, ADR 0102 §9): one row each,
  // seeded by the migration and changed in place by the owner's settings. Never inserted or deleted
  // at run time.
  ekklesia_core_installation_branding: table(
    readAndUpdate,
    "One row, seeded by migration 0025; changed in place, never inserted or deleted (ADR 0102 §9).",
  ),
  ekklesia_core_installation_identity: table(
    readAndUpdate,
    "One row, seeded by migration 0025; changed in place, never inserted or deleted (ADR 0102 §9).",
  ),
  // Platform encryption's keys, wrapped (ADR 0081 §3): created, retired, and their uses counted by
  // the runtime role, and never deleted. A lost row would make what it encrypted unreadable.
  ekklesia_core_key: table(noDelete, "Retired, never deleted (ADR 0081 §3)."),
  ekklesia_core_migrations: table(readOnly, "Written only by pnpm migrations:apply, as the owner."),
  ekklesia_core_module_configuration: table(dml),
  // The module inventory (migration 0017, ADR 0086 §3): written only by reconciliation, as the runtime.
  ekklesia_core_module_inventory: table(dml),
  ekklesia_core_module_state: table(dml),
  // Permission records (migration 0018, ADR 0087 §1–§3): written only by the startup comparison,
  // never deleted.
  ekklesia_core_permission_record: table(noDelete, "Never deleted (ADR 0087 §1)."),
  ekklesia_core_platform_owner: table(dml),
  ekklesia_core_platform_owner_bootstrap: table(dml),
  // Roles (migration 0018, ADR 0087 §1): a role is archived, never deleted; a permission leaves a
  // role by its row's deletion; an assignment is soft-revoked, and leaves only with its Account.
  ekklesia_core_role: table(noDelete, "Archived, never deleted (ADR 0076 §3, ADR 0087 §1)."),
  ekklesia_core_role_assignment: table(dml),
  ekklesia_core_role_permission: table(dml),
  // Rooms (migration 0032, ADR 0138 §2): archived, so their ids keep resolving, never deleted.
  ekklesia_core_room: table(noDelete, "Archived, never deleted (ADR 0138 §2)."),
  // The security audit (ADR 0080 §6, layer 3; ADR 0084 P2 and P4). The runtime role reads every
  // audit table and writes none: it appends only through the definer append function. The sealer
  // role, the audit worker's, writes links and its own progress, and nothing else directly.
  ekklesia_core_security_audit: auditTable(
    readOnly,
    readOnly,
    "Appended only through the definer append function (P2); never inserted into directly.",
  ),
  ekklesia_core_security_audit_checkpoint: auditTable(
    readOnly,
    readOnly,
    "Recorded only by ekklesia_core_security_audit_record_checkpoint, which only the sealer role may call (P4).",
  ),
  ekklesia_core_security_audit_checkpointer: auditTable(
    readOnly,
    readOnly,
    "The audit worker's claim: changed only by its definer claim function, which only the sealer role may call (P4).",
  ),
  ekklesia_core_security_audit_baseline: auditTable(
    readOnly,
    [],
    "The consistency baseline (ADR 0086 §5): written once by migration 0017; triggers refuse every change. The audit worker never reads it, so the sealer role holds nothing (P4).",
  ),
  ekklesia_core_security_audit_function: auditTable(
    readOnly,
    readOnly,
    "Recorded digests; written by migrations. The sealer reads them for the protection check.",
  ),
  ekklesia_core_security_audit_link: auditTable(
    readOnly,
    readAndInsert,
    "Links are inserted by the sealer role alone (P4). Changes and deletions are refused by triggers.",
  ),
  ekklesia_core_security_audit_sealer: auditTable(
    readOnly,
    readOnly,
    "UPDATE of the five progress columns is the sealer role's alone (P4). The restore marker is no role's: only the definer append function and re-baseline change it.",
    SEALER_PROGRESS_COLUMNS,
  ),
  ekklesia_core_session: table(dml),
  ekklesia_core_user: table(dml),
  ekklesia_core_user_preference: table(dml),
  ekklesia_core_verification: table(dml),
});

const noExecute = Object.freeze({
  moduleExecute: false,
  runtimeExecute: false,
  sealerExecute: false,
});

/**
 * Every Core function, keyed by `name(argument types)` exactly as PostgreSQL's
 * `oidvectortypes(proargtypes)` writes the argument list.
 */
export const CORE_FUNCTION_MANIFEST: Readonly<Record<string, CoreFunctionManifestEntry>> =
  Object.freeze({
    // The event log (ADR 0085 §2): no role but the owner may execute any of these. The capture
    // function is a definer and fires as a trigger, which PostgreSQL never checks EXECUTE for.
    "ekklesia_core_event_capture_user()": definer(),
    // Migration 0019 (ADR 0088 §5): the account-status table's capture, a definer like the user's.
    "ekklesia_core_event_capture_account_status()": definer(),
    // ADR 0088 §4: the session refusal, a definer trigger, so it never depends on the inserting
    // role's privileges.
    "ekklesia_core_account_refuse_deactivated_session()": definer(),
    // ADR 0088 §4: ends a deactivated Account's sessions however its status row was written.
    "ekklesia_core_account_end_sessions()": fn(false),
    // The dispatcher's delivery transitions (ADR 0085 §4.2; migration 0014): definers the runtime
    // role may call. They check valid transitions, not who calls (ADR 0085 §4.4).
    "ekklesia_core_event_acknowledge(integer, bigint, text, bigint, boolean)": transition(),
    "ekklesia_core_event_begin_reconciliation(integer, bigint)": transition(),
    "ekklesia_core_event_begin_stream_reconciliation(integer, bigint, text)": transition(),
    "ekklesia_core_event_begin_window(integer, bigint)": transition(),
    "ekklesia_core_event_claim(integer)": transition(),
    "ekklesia_core_event_complete_window(integer, bigint)": transition(),
    "ekklesia_core_event_defer(integer, bigint, text, bigint, text, timestamp with time zone)":
      transition(),
    "ekklesia_core_event_extend_deferral(integer, bigint, text, bigint)": transition(),
    "ekklesia_core_event_fence(integer, bigint)": transition(),
    "ekklesia_core_event_finish_reconciliation(integer, bigint)": transition(),
    "ekklesia_core_event_finish_stream_reconciliation(integer, bigint, text)": transition(),
    "ekklesia_core_event_operator_pause(integer, jsonb)": transition(),
    "ekklesia_core_event_operator_reconcile(integer, jsonb)": transition(),
    "ekklesia_core_event_operator_resume(integer, jsonb)": transition(),
    "ekklesia_core_event_operator_retry(integer, text, jsonb)": transition(),
    "ekklesia_core_event_operator_skip(integer, text, bigint, jsonb)": transition(),
    "ekklesia_core_event_prune(integer)": transition(),
    "ekklesia_core_event_rebaseline(text, jsonb)": transition(),
    "ekklesia_core_event_reconcile_failure(integer, bigint, text, timestamp with time zone)":
      transition(),
    "ekklesia_core_event_reconcile_fence(integer, bigint, integer, text, boolean)": transition(),
    "ekklesia_core_event_record_retention_snapshot()": transition(),
    "ekklesia_core_event_register_consumer(text, text)": transition(),
    "ekklesia_core_event_replay_acknowledge(integer, bigint, text, bigint)": transition(),
    "ekklesia_core_event_replay_failure(integer, bigint, text, bigint, text, timestamp with time zone)":
      transition(),
    "ekklesia_core_event_resume(integer, bigint, timestamp with time zone)": transition(),
    "ekklesia_core_event_stream_reconcile_failure(integer, bigint, text, text, timestamp with time zone)":
      transition(),
    // Their internal helpers: called by the transitions as the owner, never by the runtime role.
    "ekklesia_core_event_audit(jsonb, boolean, text, text, text, text, jsonb)": fn(false),
    "ekklesia_core_event_backoff(integer)": fn(false),
    "ekklesia_core_event_checked_snapshot()": fn(false),
    "ekklesia_core_event_convert(ekklesia_core_event_consumer, ekklesia_core_event_deferred_stream, text, bigint)":
      fn(false),
    "ekklesia_core_event_expect_next(ekklesia_core_event_consumer, text, bigint)": fn(false),
    "ekklesia_core_event_expired(pg_snapshot)": fn(false),
    "ekklesia_core_event_fail(text)": fn(false),
    "ekklesia_core_event_lock_consumer(integer, bigint)": fn(false),
    "ekklesia_core_event_lock_consumer_unfenced(integer)": fn(false),
    "ekklesia_core_event_may_replay(ekklesia_core_event_consumer)": fn(false),
    "ekklesia_core_event_next(ekklesia_core_event_consumer)": fn(false),
    "ekklesia_core_event_stream_account(text)": fn(false),
    "ekklesia_core_event_refuse_identifier_change()": fn(false),
    // Migration 0024 (ADR 0100 §3): the creation rule, a plain trigger function. No role executes it;
    // PostgreSQL fires it for every insert, whoever inserts.
    "ekklesia_core_account_identifier_creation_rule()": fn(false),
    "ekklesia_core_event_refuse_truncate()": fn(false),
    // Core's part of a module's transaction (ADR 0153 §4; migration 0030): only a module's login may
    // call it, and the module comes from the login that opened the session. The `_as` forms take the
    // module's id instead, for an installation with one role for everything (§7), which owns them. No
    // other role may call those.
    "ekklesia_core_module_account_status(text[])": moduleOnly(),
    "ekklesia_core_module_account_status_as(text, text[])": definer(),
    "ekklesia_core_module_event_acknowledge(integer, bigint, text, bigint)": moduleOnly(),
    "ekklesia_core_module_event_reconcile_fence(integer, bigint, integer, text, boolean)":
      moduleOnly(),
    "ekklesia_core_module_event_replay_acknowledge(integer, bigint, text, bigint)": moduleOnly(),
    "ekklesia_core_module_grant_create(text, text, text, text, integer)": moduleOnly(),
    "ekklesia_core_module_grant_create_as(text, text, text, text, text, integer)": definer(),
    "ekklesia_core_module_grant_revoke(text, text, integer)": moduleOnly(),
    "ekklesia_core_module_grant_revoke_as(text, text, text, integer)": definer(),
    // Their helpers, called by them as the owner only.
    "ekklesia_core_module_of_session()": fn(false),
    "ekklesia_core_module_own_consumer(integer)": fn(false),
    "ekklesia_core_module_grant_check(text, text, text, integer)": fn(false),
    "ekklesia_core_module_grant_record(text, text, uuid, text, text, text)": fn(false),
    "ekklesia_core_module_text_length(text)": fn(false),
    // The one append function: a definer from P2, so the runtime role appends without INSERT. The
    // sealer role calls it too, for `audit.restore.detected` and `audit.gap.acknowledge` (P4).
    "ekklesia_core_security_audit_append(jsonb)": shared(),
    "ekklesia_core_security_audit_attributed()": fn(true),
    "ekklesia_core_security_audit_capture_account()": fn(false),
    "ekklesia_core_security_audit_capture_account_status()": fn(false),
    "ekklesia_core_security_audit_capture_authorization()": fn(false),
    "ekklesia_core_security_audit_capture_platform()": fn(false),
    "ekklesia_core_security_audit_capture_session()": fn(false),
    "ekklesia_core_security_audit_capture_unattributed()": fn(false),
    "ekklesia_core_security_audit_capture_user()": fn(false),
    "ekklesia_core_security_audit_capture_verification()": fn(false),
    "ekklesia_core_security_audit_client_kind(text)": fn(true),
    "ekklesia_core_security_audit_client_network(text)": fn(true),
    "ekklesia_core_security_audit_described(text[], text, text)": fn(true),
    "ekklesia_core_security_audit_guard_insert()": fn(false),
    "ekklesia_core_security_audit_refuse()": fn(false),
    // Checkpoints and restore (migration 0015, task 12): definers only the sealer role may call (P4).
    // They check the audit worker's advisory lock and generation, or the sealer's, but not who calls,
    // so EXECUTE is the boundary: the runtime role holds none. The refusal helper and the records'
    // update refusal are the owner's alone.
    "ekklesia_core_security_audit_checkpointer_claim()": sealerOnly(),
    "ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea)":
      sealerOnly(),
    "ekklesia_core_security_audit_rebaseline(bigint)": sealerOnly(),
    "ekklesia_core_security_audit_fail(text)": fn(false),
    "ekklesia_core_security_audit_refuse_update()": fn(false),
  });

function fn(runtimeExecute: boolean): CoreFunctionManifestEntry {
  return Object.freeze({ ...noExecute, runtimeExecute, securityDefiner: false });
}

/** A Core `SECURITY DEFINER` function no role may execute: a trigger function, which never needs it,
 * or the form of a module's function that only the one role of an unconverted installation calls. */
function definer(): CoreFunctionManifestEntry {
  return Object.freeze({ ...noExecute, securityDefiner: true });
}

/** A `SECURITY DEFINER` function the runtime role may call: a delivery transition (ADR 0085 §4.2),
 * because the role holds `SELECT` only on the tables it changes. */
function transition(): CoreFunctionManifestEntry {
  return Object.freeze({ ...noExecute, runtimeExecute: true, securityDefiner: true });
}

/** The append function: a definer both the runtime role and the sealer role may call. */
function shared(): CoreFunctionManifestEntry {
  return Object.freeze({
    ...noExecute,
    runtimeExecute: true,
    sealerExecute: true,
    securityDefiner: true,
  });
}

/** A definer only the audit worker's sealer role may call (ADR 0084 P4). */
function sealerOnly(): CoreFunctionManifestEntry {
  return Object.freeze({ ...noExecute, sealerExecute: true, securityDefiner: true });
}

/** A definer only modules' own logins may call: Core's part of a module's transaction (ADR 0153 §4). */
function moduleOnly(): CoreFunctionManifestEntry {
  return Object.freeze({ ...noExecute, moduleExecute: true, securityDefiner: true });
}

/** Whether `role` may execute a Core function, per the manifest. */
export function manifestAllowsExecute(
  entry: CoreFunctionManifestEntry,
  role: ManifestRole | "module",
): boolean {
  switch (role) {
    case "runtime":
      return entry.runtimeExecute;
    case "sealer":
      return entry.sealerExecute;
    case "module":
      return entry.moduleExecute;
  }
}

/** Every Core trigger, as `table.trigger`. Doctor treats any other trigger on a Core table as a
 * change to Core it cannot vouch for. */
export const CORE_TRIGGER_MANIFEST: readonly string[] = Object.freeze([
  "ekklesia_core_account.ekklesia_core_account_audit_capture",
  "ekklesia_core_account_status.ekklesia_core_account_status_audit_capture",
  "ekklesia_core_account_status.ekklesia_core_account_status_end_sessions",
  "ekklesia_core_account_status.ekklesia_core_account_status_event_capture",
  "ekklesia_core_account_status.ekklesia_core_account_status_refuse_truncate",
  "ekklesia_core_authorization_audit.ekklesia_core_authorization_audit_refuse_change",
  "ekklesia_core_authorization_audit.ekklesia_core_authorization_audit_refuse_truncate",
  "ekklesia_core_device.ekklesia_core_device_audit_capture",
  "ekklesia_core_device.ekklesia_core_device_audit_capture_truncate",
  "ekklesia_core_device_pairing_request.ekklesia_core_device_pairing_request_audit_capture",
  "ekklesia_core_device_pairing_request.ekklesia_core_device_pairing_request_audit_capture_truncate",
  "ekklesia_core_device_permission.ekklesia_core_device_permission_audit_capture",
  "ekklesia_core_device_permission.ekklesia_core_device_permission_audit_capture_truncate",
  "ekklesia_core_event.ekklesia_core_event_refuse_truncate",
  "ekklesia_core_event_consumer.ekklesia_core_event_consumer_refuse_truncate",
  "ekklesia_core_event_deferred_stream.ekklesia_core_event_deferred_stream_refuse_truncate",
  "ekklesia_core_event_delivery.ekklesia_core_event_delivery_refuse_truncate",
  "ekklesia_core_event_retention_snapshot.ekklesia_core_event_retention_snapshot_refuse_truncate",
  "ekklesia_core_event_stream.ekklesia_core_event_stream_refuse_truncate",
  "ekklesia_core_grant.ekklesia_core_grant_audit_capture",
  "ekklesia_core_grant.ekklesia_core_grant_audit_capture_truncate",
  "ekklesia_core_installation.ekklesia_core_installation_refuse_change",
  "ekklesia_core_installation.ekklesia_core_installation_refuse_truncate",
  "ekklesia_core_module_configuration.ekklesia_core_module_configuration_audit_capture",
  "ekklesia_core_module_configuration.ekklesia_core_module_configuration_audit_capture_truncate",
  "ekklesia_core_module_inventory.ekklesia_core_module_inventory_audit_capture",
  "ekklesia_core_module_inventory.ekklesia_core_module_inventory_audit_capture_truncate",
  "ekklesia_core_module_state.ekklesia_core_module_state_audit_capture",
  "ekklesia_core_module_state.ekklesia_core_module_state_audit_capture_truncate",
  "ekklesia_core_permission_record.ekklesia_core_permission_record_audit_capture",
  "ekklesia_core_permission_record.ekklesia_core_permission_record_audit_capture_truncate",
  "ekklesia_core_platform_owner.ekklesia_core_platform_owner_audit_capture",
  "ekklesia_core_platform_owner.ekklesia_core_platform_owner_audit_capture_truncate",
  "ekklesia_core_platform_owner_bootstrap.ekklesia_core_platform_owner_bootstrap_audit_capture",
  "ekklesia_core_platform_owner_bootstrap.ekklesia_core_platform_owner_bootstrap_audit_capture_truncate",
  "ekklesia_core_role.ekklesia_core_role_audit_capture",
  "ekklesia_core_role.ekklesia_core_role_audit_capture_truncate",
  "ekklesia_core_role_assignment.ekklesia_core_role_assignment_audit_capture",
  "ekklesia_core_role_assignment.ekklesia_core_role_assignment_audit_capture_truncate",
  "ekklesia_core_role_permission.ekklesia_core_role_permission_audit_capture",
  "ekklesia_core_role_permission.ekklesia_core_role_permission_audit_capture_truncate",
  "ekklesia_core_room.ekklesia_core_room_audit_capture",
  "ekklesia_core_room.ekklesia_core_room_audit_capture_truncate",
  "ekklesia_core_security_audit.ekklesia_core_security_audit_guard_insert",
  "ekklesia_core_security_audit.ekklesia_core_security_audit_refuse_delete",
  "ekklesia_core_security_audit.ekklesia_core_security_audit_refuse_truncate",
  "ekklesia_core_security_audit.ekklesia_core_security_audit_refuse_update",
  "ekklesia_core_security_audit_checkpoint.ekklesia_core_security_audit_checkpoint_refuse_change",
  "ekklesia_core_security_audit_checkpoint.ekklesia_core_security_audit_checkpoint_refuse_truncate",
  "ekklesia_core_security_audit_checkpointer.ekklesia_core_security_audit_checkpointer_refuse_delete",
  "ekklesia_core_security_audit_checkpointer.ekklesia_core_security_audit_checkpointer_refuse_truncate",
  "ekklesia_core_security_audit_baseline.ekklesia_core_security_audit_baseline_refuse_change",
  "ekklesia_core_security_audit_baseline.ekklesia_core_security_audit_baseline_refuse_truncate",
  "ekklesia_core_security_audit_function.ekklesia_core_security_audit_function_refuse_change",
  "ekklesia_core_security_audit_function.ekklesia_core_security_audit_function_refuse_truncate",
  "ekklesia_core_security_audit_link.ekklesia_core_security_audit_link_refuse_change",
  "ekklesia_core_security_audit_link.ekklesia_core_security_audit_link_refuse_truncate",
  "ekklesia_core_security_audit_sealer.ekklesia_core_security_audit_sealer_refuse_delete",
  "ekklesia_core_security_audit_sealer.ekklesia_core_security_audit_sealer_refuse_truncate",
  "ekklesia_core_session.ekklesia_core_session_audit_capture",
  "ekklesia_core_session.ekklesia_core_session_refuse_deactivated",
  "ekklesia_core_user.ekklesia_core_user_audit_capture",
  "ekklesia_core_user.ekklesia_core_user_event_capture",
  "ekklesia_core_user.ekklesia_core_user_identifier_creation_rule",
  "ekklesia_core_user.ekklesia_core_user_refuse_identifier_change",
  "ekklesia_core_user.ekklesia_core_user_refuse_truncate",
  "ekklesia_core_verification.ekklesia_core_verification_audit_capture",
]);

/** Every Core object is named under this prefix, and no module object may be (ADR 0007). */
export const CORE_OBJECT_PREFIX = "ekklesia_core_";

/** Whether a name belongs to Core's namespace. A module whose prefix overlaps it (a module id of
 * `ekklesia`, for example) never gains grants on Core-named objects through the module rule. */
export function isCoreObjectName(name: string): boolean {
  return name.startsWith(CORE_OBJECT_PREFIX);
}

/** Module prefixes that can name module objects: Core's own and any prefix that would match a Core name
 * are removed, and duplicates collapse. Prefixes that overlap each other are kept, and refused where
 * they would decide something (`overlappingModules`). */
export function normalizeModulePrefixes(prefixes: readonly string[]): readonly string[] {
  const valid = prefixes.filter(
    (prefix) => /^[a-z][a-z0-9_]*_$/u.test(prefix) && !CORE_OBJECT_PREFIX.startsWith(prefix),
  );
  return Object.freeze([...new Set(valid)].sort());
}

/** The privileges, in grant order, a module's login holds on its own ordinary tables and
 * `security_invoker` views (ADR 0084 §2, ADR 0153 §1). */
export const MODULE_TABLE_PRIVILEGES: readonly RuntimeTablePrivilege[] = dml;

/** On a module sequence (a `serial` column's, for instance): `nextval` and `currval`, never `setval`. */
export const MODULE_SEQUENCE_PRIVILEGES: readonly string[] = Object.freeze(["USAGE", "SELECT"]);

export interface PrivilegeReconciliationPlan {
  /** The database, which names each installed module's login (ADR 0153 §1). The manifest's module
   * grants and the module rule go to those logins, and every one must exist. */
  readonly databaseName: string;
  /** The runtime role: the manifest's runtime grants go to it, and nothing on a module's objects. */
  readonly runtimeRole: string;
  /** The audit worker's role (ADR 0084 P4): the manifest's sealer grants go to it. It must exist:
   * reconciliation refuses rather than leave the audit with no role that can seal it. */
  readonly sealerRole: string;
  /** Installed modules' table prefixes (`moduleTablePrefix`), e.g. `signage_`. */
  readonly modulePrefixes: readonly string[];
}

function sortedPrivileges(privileges: readonly RuntimeTablePrivilege[]): string {
  return TABLE_PRIVILEGE_ORDER.filter((privilege) => privileges.includes(privilege)).join(", ");
}

/**
 * The SQL that brings every grant in schema `public` to exactly the manifest (ADR 0084 §2), for the
 * runtime role, the sealer role and each installed module's login. It runs as the owner role inside
 * `pnpm migrations:apply`'s transaction, after the migrations, and as the bootstrap superuser inside
 * provisioning's. It is idempotent: running it
 * twice leaves the same grants.
 *
 * 1. It revokes everything `PUBLIC`, superusers, and Ekklesia's own roles hold on schema `public` and
 *    every relation, column, and routine in it, including `PUBLIC`'s default `EXECUTE` on functions
 *    and any grant to another installation's role left by a restore or a copy. A grant to a role
 *    Ekklesia does not manage stops it, naming the role: it is never revoked silently.
 * 2. It grants `USAGE` on schema `public` to all of them, and Core's manifest for each, for objects
 *    that exist, column privileges included. It refuses when the sealer role (ADR 0084 P4) or an
 *    installed module's login (ADR 0153) does not exist: provisioning creates them.
 * 3. It applies the module rule: each module's login gets, on the objects with that module's prefix
 *    (never a Core-named one), `SELECT, INSERT, UPDATE, DELETE` on ordinary and partitioned tables, the
 *    same on a view only when it is `security_invoker`, `USAGE, SELECT` on sequences, and `EXECUTE` on
 *    functions and procedures only when they are `SECURITY INVOKER`. No other role gets anything on
 *    them, and nobody on the objects a removed module left behind.
 *
 * Before all of that, it refuses two modules whose table names can't be told apart, one of which is
 * installed (`overlappingModules`): so an object fits one module at most, and no installation, removal or
 * restore ever hands it to another one's login.
 *
 * Objects that run with the owner's privileges therefore never receive a grant. That alone does not
 * neutralize them (a definer trigger function fires with no `EXECUTE` check, and a rule fires for
 * anyone who writes its table), which is why Doctor also reports them (D10).
 *
 * Every value is embedded as a literal inside one `DO` block whose dollar-quote tag is chosen to be
 * absent from it; the privilege words come only from the constants above.
 */
export function createPrivilegeReconciliationSql(plan: PrivilegeReconciliationPlan): string {
  const roleLiteral = (role: ManifestRole) =>
    sqlLiteral(role === "runtime" ? plan.runtimeRole : plan.sealerRole);
  const tables = Object.entries(CORE_TABLE_MANIFEST).flatMap(([name, entry]) =>
    (["runtime", "sealer"] as const)
      .filter((role) => entry[role].length > 0)
      .map(
        (role) =>
          `(${sqlLiteral(name)}, ${roleLiteral(role)}, ${sqlLiteral(sortedPrivileges(entry[role]))})`,
      ),
  );
  const columnGrants = Object.entries(CORE_TABLE_MANIFEST).flatMap(([name, entry]) =>
    (entry.sealerUpdateColumns ?? []).map(
      (column) => `(${sqlLiteral(name)}, ${roleLiteral("sealer")}, ${sqlLiteral(column)})`,
    ),
  );
  const functions = Object.entries(CORE_FUNCTION_MANIFEST).flatMap(([signature, entry]) =>
    (["runtime", "sealer"] as const)
      .filter((role) => manifestAllowsExecute(entry, role))
      .map((role) => `(${sqlLiteral(signature)}, ${roleLiteral(role)})`),
  );
  const prefixes = normalizeModulePrefixes(plan.modulePrefixes);
  const moduleIds = prefixes.map(moduleIdOfTablePrefix);
  const moduleFunctions = Object.entries(CORE_FUNCTION_MANIFEST)
    .filter(([, entry]) => entry.moduleExecute)
    .map(([signature]) => sqlLiteral(signature));
  const coreNames = [
    ...Object.keys(CORE_TABLE_MANIFEST),
    ...Object.keys(CORE_FUNCTION_MANIFEST),
  ].map(sqlLiteral);

  const body = `
DECLARE
  runtime_role constant text := ${sqlLiteral(plan.runtimeRole)};
  sealer_role constant text := ${sqlLiteral(plan.sealerRole)};
  module_prefixes constant text[] := ARRAY[${prefixes.map(sqlLiteral).join(", ")}]::text[];
  module_logins constant text[] := ARRAY[${moduleIds.map((id) => sqlLiteral(moduleLoginRoleName(plan.databaseName, id))).join(", ")}]::text[];
  module_markers constant text[] := ARRAY[${moduleIds.map((id) => sqlLiteral(moduleLoginRoleMarker(plan.databaseName, id))).join(", ")}]::text[];
  module_functions constant text[] := ARRAY[${moduleFunctions.join(", ")}]::text[];
  outer_role constant text := pg_catalog.current_setting('role');
  ${KNOWN_MODULES_DECLARATIONS}
  tables_role text;
  core_names constant text[] := ARRAY[${coreNames.join(", ")}]::text[];
  retained_prefixes text[] := '{}'::text[];
  module_login text;
  signature text;
  object record;
  entry record;
  grantee text;
  unmanaged text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = runtime_role) THEN
    RAISE EXCEPTION 'ekklesia privileges: the runtime role does not exist';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = sealer_role) THEN
    RAISE EXCEPTION 'ekklesia privileges: the sealer role does not exist. Provision the database roles first (ADR 0084 P4), then run this again.';
  END IF;
  IF sealer_role = runtime_role THEN
    RAISE EXCEPTION 'ekklesia privileges: the sealer role and the runtime role must differ';
  END IF;
  SELECT string_agg(m.login, ', ' ORDER BY m.login) INTO unmanaged
    FROM unnest(module_logins, module_markers) AS m(login, marker)
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS r
                      WHERE r.rolname = m.login
                        AND pg_catalog.shobj_description(r.oid, 'pg_authid') = m.marker);
  IF unmanaged IS NOT NULL THEN
    RAISE EXCEPTION 'ekklesia privileges: installed modules have no database login of their own: %. Provision the database roles first (ADR 0153), then run this again.', unmanaged;
  END IF;

  -- A removed module keeps its tables (ADR 0048), and nobody's login reaches them. No other module may
  -- have a name they could belong to, so whose an object is never depends on what is installed.
  IF pg_catalog.to_regclass('public.ekklesia_core_migrations') IS NOT NULL THEN
    EXECUTE $retained$SELECT coalesce(array_agg(DISTINCT replace(module_id, '-', '_') || '_'), '{}'::text[])
      FROM public.ekklesia_core_migrations WHERE module_id <> 'core'$retained$ INTO retained_prefixes;
  END IF;
  ${OVERLAPPING_MODULES_SQL("module_prefixes", "retained_prefixes")} INTO unmanaged;
  IF unmanaged IS NOT NULL THEN
    RAISE EXCEPTION 'ekklesia privileges: modules whose tables'' names cannot be told apart: %. A removed module counts, because its tables stay. Take one of them out of module storage, then run this again.', unmanaged;
  END IF;
  ${readKnownModulesSql(plan.databaseName, moduleIds)}
  SELECT string_agg(m.role, ', ' ORDER BY m.role) INTO unmanaged
    FROM unnest(known_tables_roles, known_tables_markers) AS m(role, marker)
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS r
                      WHERE r.rolname = m.role
                        AND pg_catalog.shobj_description(r.oid, 'pg_authid') = m.marker);
  IF unmanaged IS NOT NULL THEN
    RAISE EXCEPTION 'ekklesia privileges: modules'' tables have no owner role of their own: %. Provision the database roles first (ADR 0153), then run this again.', unmanaged;
  END IF;

  -- Ekklesia revokes only what it manages: PUBLIC, superusers (whose grants change nothing), and
  -- roles carrying an Ekklesia database role marker, this installation's or another's left by a
  -- restore or a copy. A grant to any other role was made by someone else, so it is never revoked
  -- silently: reconciliation stops and names the role.
  SELECT string_agg(DISTINCT g.name, ', ' ORDER BY g.name) INTO unmanaged FROM (
    SELECT a.grantee, n.nspowner AS owner FROM pg_catalog.pg_namespace AS n, aclexplode(n.nspacl) AS a
     WHERE n.nspname = 'public'
    UNION ALL
    SELECT a.grantee, c.relowner FROM pg_catalog.pg_class AS c, aclexplode(c.relacl) AS a
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND ${EXTENSION_MEMBER_CONDITION("pg_catalog.pg_class", "c.oid")}
    UNION ALL
    SELECT a.grantee, c.relowner FROM pg_catalog.pg_attribute AS att
      JOIN pg_catalog.pg_class AS c ON c.oid = att.attrelid, aclexplode(att.attacl) AS a
     WHERE c.relnamespace = 'public'::regnamespace AND att.attacl IS NOT NULL
    UNION ALL
    SELECT a.grantee, p.proowner FROM pg_catalog.pg_proc AS p, aclexplode(p.proacl) AS a
     WHERE p.pronamespace = 'public'::regnamespace
       AND ${EXTENSION_MEMBER_CONDITION("pg_catalog.pg_proc", "p.oid")}
  ) AS acl
  CROSS JOIN LATERAL (SELECT pg_catalog.pg_get_userbyid(acl.grantee)::text AS name) AS g
  WHERE acl.grantee <> 0 AND acl.grantee <> acl.owner
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles AS r
       WHERE r.oid = acl.grantee
         AND (r.rolsuper OR r.rolname IN (runtime_role, sealer_role)
              OR coalesce(pg_catalog.shobj_description(r.oid, 'pg_authid'), '') LIKE ${sqlLiteral(`${DATABASE_ROLE_MARKER_PREFIX}%`)}));
  IF unmanaged IS NOT NULL THEN
    RAISE EXCEPTION 'ekklesia privileges: objects in schema public grant privileges to roles Ekklesia does not manage: %. Revoke those grants (a reporting role can be a member of pg_read_all_data instead), then run this again.', unmanaged;
  END IF;

  EXECUTE format('REVOKE ALL ON SCHEMA public FROM PUBLIC, %I, %I CASCADE', runtime_role, sealer_role);
  FOR grantee IN
    SELECT DISTINCT a.grantee::regrole::text FROM pg_catalog.pg_namespace AS n, aclexplode(n.nspacl) AS a
     WHERE n.nspname = 'public' AND a.grantee <> 0 AND a.grantee <> n.nspowner
  LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA public FROM %s CASCADE', grantee);
  END LOOP;
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I, %I', runtime_role, sealer_role);
  FOREACH module_login IN ARRAY module_logins LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', module_login);
  END LOOP;
  -- A foreign key is checked as the owner of its table, who has to reach the schema for it.
  FOREACH tables_role IN ARRAY known_tables_roles LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', tables_role);
  END LOOP;

  -- Only an object's owner may say who else uses it, so each is reconciled as its owner: Core's owner
  -- role for Core, and for a module's the role that owns that module's tables (ADR 0153 §1).
  FOR object IN
    SELECT c.oid, c.relkind, c.relowner FROM pg_catalog.pg_class AS c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND ${EXTENSION_MEMBER_CONDITION("pg_catalog.pg_class", "c.oid")}
  LOOP
    PERFORM pg_catalog.set_config('role', pg_catalog.pg_get_userbyid(object.relowner), true);
    IF object.relkind = 'S' THEN
      EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, %I, %I CASCADE', object.oid::regclass, runtime_role, sealer_role);
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, %I, %I CASCADE', object.oid::regclass, runtime_role, sealer_role);
    END IF;
    -- Any other grantee too: a grant to another installation's role survives a restore or a copy,
    -- and the manifest is exact.
    FOR grantee IN
      SELECT DISTINCT a.grantee::regrole::text FROM pg_catalog.pg_class AS c, aclexplode(c.relacl) AS a
       WHERE c.oid = object.oid AND a.grantee <> 0 AND a.grantee <> c.relowner
    LOOP
      EXECUTE format('REVOKE ALL ON %s %s FROM %s CASCADE',
        CASE WHEN object.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, object.oid::regclass, grantee);
    END LOOP;
    -- Column-level grants are revoked with the table's, except a grantee's columns where the table
    -- grant never existed; revoke those by name.
    FOR grantee IN
      SELECT DISTINCT a.grantee::regrole::text FROM pg_catalog.pg_attribute AS att, aclexplode(att.attacl) AS a
       WHERE att.attrelid = object.oid AND att.attacl IS NOT NULL AND a.grantee <> 0
         AND a.grantee <> (SELECT c.relowner FROM pg_catalog.pg_class AS c WHERE c.oid = object.oid)
    LOOP
      EXECUTE format('REVOKE ALL (%s) ON TABLE %s FROM %s CASCADE',
        (SELECT string_agg(quote_ident(att.attname), ', ') FROM pg_catalog.pg_attribute AS att
          WHERE att.attrelid = object.oid AND att.attnum > 0 AND NOT att.attisdropped),
        object.oid::regclass, grantee);
    END LOOP;
  END LOOP;

  FOR object IN
    SELECT p.oid, p.proowner FROM pg_catalog.pg_proc AS p
     WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p', 'a', 'w')
       AND ${EXTENSION_MEMBER_CONDITION("pg_catalog.pg_proc", "p.oid")}
  LOOP
    PERFORM pg_catalog.set_config('role', pg_catalog.pg_get_userbyid(object.proowner), true);
    EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC, %I, %I CASCADE', object.oid::regprocedure, runtime_role, sealer_role);
    FOR grantee IN
      SELECT DISTINCT a.grantee::regrole::text FROM pg_catalog.pg_proc AS p, aclexplode(p.proacl) AS a
       WHERE p.oid = object.oid AND a.grantee <> 0 AND a.grantee <> p.proowner
    LOOP
      EXECUTE format('REVOKE ALL ON ROUTINE %s FROM %s CASCADE', object.oid::regprocedure, grantee);
    END LOOP;
  END LOOP;
  PERFORM pg_catalog.set_config('role', outer_role, true);

  FOR entry IN SELECT * FROM (VALUES ${tables.join(", ")}) AS t(name, grantee, privileges) LOOP
    IF pg_catalog.to_regclass(format('public.%I', entry.name)) IS NOT NULL THEN
      EXECUTE format('GRANT %s ON TABLE public.%I TO %I', entry.privileges, entry.name, entry.grantee);
    END IF;
  END LOOP;

  -- Column privileges: UPDATE on exactly the listed columns (the sealer row's progress, the sealer
  -- role's alone from P4).
  FOR entry IN SELECT * FROM (VALUES ${columnGrants.length === 0 ? "(NULL::text, NULL::text, NULL::text)" : columnGrants.join(", ")}) AS t(name, grantee, column_name) LOOP
    IF entry.name IS NOT NULL AND pg_catalog.to_regclass(format('public.%I', entry.name)) IS NOT NULL THEN
      EXECUTE format('GRANT UPDATE (%I) ON TABLE public.%I TO %I', entry.column_name, entry.name, entry.grantee);
    END IF;
  END LOOP;

  FOR entry IN SELECT * FROM (VALUES ${functions.join(", ")}) AS t(signature, grantee) LOOP
    IF pg_catalog.to_regprocedure('public.' || entry.signature) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',
        pg_catalog.to_regprocedure('public.' || entry.signature), entry.grantee);
    END IF;
  END LOOP;

  FOREACH module_login IN ARRAY module_logins LOOP
    FOREACH signature IN ARRAY module_functions LOOP
      IF pg_catalog.to_regprocedure('public.' || signature) IS NOT NULL THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',
          pg_catalog.to_regprocedure('public.' || signature), module_login);
      END IF;
    END LOOP;
  END LOOP;

  -- The module rule. An object is the installed module's whose prefix its name has. No other known
  -- module's fits it: that was refused above.
  FOR object IN
    SELECT c.oid, c.relkind, c.reloptions, c.relowner, owning.login FROM pg_catalog.pg_class AS c
     CROSS JOIN LATERAL (${OWNING_MODULE_SQL("c.relname")}) AS owning
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'S')
       AND NOT starts_with(c.relname, ${sqlLiteral(CORE_OBJECT_PREFIX)})
       AND NOT (c.relname = ANY (core_names))
  LOOP
    PERFORM pg_catalog.set_config('role', pg_catalog.pg_get_userbyid(object.relowner), true);
    IF object.relkind = 'S' THEN
      EXECUTE format('GRANT ${MODULE_SEQUENCE_PRIVILEGES.join(", ")} ON SEQUENCE %s TO %I', object.oid::regclass, object.login);
    ELSIF object.relkind IN ('r', 'p')
       OR 'security_invoker=true' = ANY (coalesce(object.reloptions, '{}'::text[]))
       OR 'security_invoker=on' = ANY (coalesce(object.reloptions, '{}'::text[])) THEN
      EXECUTE format('GRANT ${sortedPrivileges(MODULE_TABLE_PRIVILEGES)} ON TABLE %s TO %I', object.oid::regclass, object.login);
    END IF;
  END LOOP;

  FOR object IN
    SELECT p.oid, p.proowner, owning.login FROM pg_catalog.pg_proc AS p
     CROSS JOIN LATERAL (${OWNING_MODULE_SQL("p.proname")}) AS owning
     WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
       AND NOT p.prosecdef
       AND NOT starts_with(p.proname, ${sqlLiteral(CORE_OBJECT_PREFIX)})
  LOOP
    PERFORM pg_catalog.set_config('role', pg_catalog.pg_get_userbyid(object.proowner), true);
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', object.oid::regprocedure, object.login);
  END LOOP;
  PERFORM pg_catalog.set_config('role', outer_role, true);
END
`;
  const tag = dollarQuoteTag(body, "ekklesia_privileges");
  // `SET LOCAL`: the search path reverts when the caller's transaction ends. With only `pg_catalog`
  // on it, every `regclass` and `regprocedure` the block formats is written schema-qualified.
  return ["SET LOCAL search_path = pg_catalog, pg_temp;", `DO ${tag}${body}${tag};`].join("\n");
}

/** What {@link readKnownModulesSql} fills, for the `DECLARE` part of the block that runs it. */
export const KNOWN_MODULES_DECLARATIONS = `known_modules text[];
  known_tables_roles text[];
  known_tables_markers text[];`;

/**
 * PL/pgSQL that fills the variables above with every module that has tables or may get them: the
 * installed ones, and those that were removed and left theirs (ADR 0048), with the role that owns each
 * one's tables and that role's marker (ADR 0153 §1).
 */
export const readKnownModulesSql = (
  databaseName: string,
  installedModuleIds: readonly string[],
): string => {
  const role = moduleTablesRoleSql(databaseName, "k.id");
  return `known_modules := ARRAY[${installedModuleIds.map(sqlLiteral).join(", ")}]::text[];
  IF pg_catalog.to_regclass('public.ekklesia_core_migrations') IS NOT NULL THEN
    EXECUTE $known$SELECT ARRAY(
        SELECT i.id FROM unnest($1) AS i(id)
        UNION
        SELECT h.module_id FROM public.ekklesia_core_migrations AS h
         WHERE h.module_id <> 'core' AND h.module_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
           AND NOT starts_with(${sqlLiteral(CORE_OBJECT_PREFIX)}, replace(h.module_id, '-', '_') || '_')
      )$known$ INTO known_modules USING known_modules;
  END IF;
  SELECT coalesce(array_agg(${role.name} ORDER BY k.n), '{}'::text[]),
         coalesce(array_agg(${role.marker} ORDER BY k.n), '{}'::text[])
    INTO known_tables_roles, known_tables_markers
    FROM unnest(known_modules) WITH ORDINALITY AS k(id, n);`;
};

/** After {@link readKnownModulesSql}: the role that owns `name`, by the only prefix that fits, or
 * `otherwise` for what is no module's. Two fit only when both modules are gone (the others are refused,
 * {@link OVERLAPPING_MODULES_SQL}); then it is nobody's. */
export const tablesRoleOfSql = (name: string, otherwise: string): string =>
  `coalesce((SELECT min(k.role) FROM unnest(known_modules, known_tables_roles) AS k(id, role)
              WHERE NOT starts_with(${name}, ${sqlLiteral(CORE_OBJECT_PREFIX)})
                AND starts_with(${name}, replace(k.id, '-', '_') || '_')
              HAVING count(*) = 1), ${otherwise})`;

/** Inside the reconciliation block: the login of the installed module that owns `name`, and no row when
 * it is a removed module's. */
const OWNING_MODULE_SQL = (name: string): string =>
  `SELECT i.login FROM unnest(module_prefixes, module_logins) AS i(prefix, login)
      WHERE starts_with(${name}, i.prefix)`;

/** The manifest's grant for a Core table, in canonical order, or the empty list. */
export function coreTableRuntimePrivileges(name: string): readonly RuntimeTablePrivilege[] {
  const entry = CORE_TABLE_MANIFEST[name];
  return entry === undefined ? [] : TABLE_PRIVILEGE_ORDER.filter((p) => entry.runtime.includes(p));
}

/** Objects an extension owns are excluded everywhere: a superuser installed them, and they are
 * neither Core's nor a module's to grant or report. */
export const EXTENSION_MEMBER_CONDITION = (classCatalog: string, objectId: string): string =>
  `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS ext WHERE ext.classid = '${classCatalog}'::regclass AND ext.objid = ${objectId} AND ext.deptype = 'e')`;
