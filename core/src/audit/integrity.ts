import { MODULE_LOGIN_MARKER_PREFIX } from "../database/module-roles.js";
import {
  CORE_FUNCTION_MANIFEST,
  type CoreFunctionManifestEntry,
  manifestAllowsExecute,
} from "../database/privileges.js";
import { DATABASE_ROLE_MARKER_PREFIX } from "../database/roles.js";
import type { SecurityAuditQueryable } from "./writer.js";

/**
 * ADR 0080 §6, layer 2: the triggers that protect the audit, and the functions they and the append
 * path run. A table owner can disable, drop, or redefine a trigger, replace a function, or add an
 * object that undoes either, and no row trigger sees that DDL. So `pnpm doctor`, `pnpm audit:verify`,
 * and the sealer on every pass run this one check, and the sealer stops on any problem.
 *
 * **The reference is this release, not the database (#189).** Every expectation below is a constant
 * of the Core release, checked by tests against the migrations that create the objects:
 *
 * - **Each expected trigger** exists on its table, is `ENABLE ALWAYS`, and has exactly its released
 *   definition: timing, level, events, constraint trigger and deferral, no `WHEN` other than its own,
 *   no column list, arguments, or transition tables. It runs **the** audit function: the one in the
 *   audit's own schema, compared by identity, never by a name that another schema could also hold.
 * - **Each audit function** has its released digest (`SECURITY_AUDIT_FUNCTION_DIGEST_SQL`) and
 *   properties (a plain function, not `STRICT`, its released volatility). The name the function
 *   bodies call resolves, on the search path, to that same function, and no other function anywhere
 *   has its name. The digest its migration recorded in `ekklesia_core_security_audit_function` must
 *   still be the released one; that table is checked, never trusted.
 * - **Nothing else acts on a protected table:** no other trigger, no rule, and no row security, on
 *   the audit's tables or on any table it captures. Each of those can drop, hide, or forge a record
 *   while every expected trigger stays as released.
 * - **No persistent attribution:** the transaction-local flags the writer sets (attribution, the
 *   described list, the append flag) have no database, role, server, or connection default. A
 *   default would silence capture for whatever it names, in every session.
 *
 * **Ownership, security mode, and `EXECUTE` (ADR 0084 §5, P2).** Each function must also be owned
 * by the audit table's owner, be `SECURITY DEFINER` exactly when the release's privilege manifest says
 * (`CORE_FUNCTION_MANIFEST`), and, if it is a definer, grant `EXECUTE` to no `PUBLIC` and to no role
 * but its owner and exactly the roles the manifest names for it (ADR 0084 P4): this installation's
 * runtime role, its sealer role, its modules' logins (ADR 0153 §4), or none. A role is recognised by
 * the marker provisioning records on it, naming the purpose and this database, which the role itself
 * cannot change. So the
 * runtime role granted a sealer-only function, the sealer role granted a runtime-only one, a role
 * without the marker, and another installation's role are each `function-execute-unexpected`. A
 * definer callable by anyone runs with the owner's privileges for them; a changed owner changes whose
 * privileges those are. A missing grant is not this check's concern: Doctor's `database.privileges`
 * compares every grant exactly.
 *
 * What this cannot do, stated plainly: it notices a change only **afterwards**, and only while the
 * change is still in place; writes made while a protection was changed are not reconstructed. It
 * runs inside the database it checks, as a role that can change what it checks (#196), so it detects
 * the changes it knows how to look for; a superuser can subvert it, and only the independent anchors
 * of plan task 12 can show what such a person removed. A clean result is therefore never evidence
 * that the history is complete. The capture triggers on Better Auth's tables and the authorization
 * tables (plan task 9) are here; those on the device and module tables (task 13) join the list, with
 * their tables, as they are built.
 *
 * **The event log's protections are checked here too** (ADR 0085 §2.6; plan task 10): its definer
 * capture trigger and identifier refusal on `ekklesia_core_user`, the creation rule beside them
 * (migration 0024, ADR 0100 §3), and the `TRUNCATE` refusals on that table and on every event-log
 * table. They are listed separately (`EXPECTED_EVENT_LOG_TRIGGERS`,
 * `EXPECTED_EVENT_LOG_FUNCTIONS`) and checked as one set with the audit's, because they share
 * `ekklesia_core_user`: each list's triggers would otherwise be the other's "unexpected" ones. A missing,
 * disabled, or changed event protection is therefore a problem of this check, and so stops sealing as
 * any other does, and Doctor's `events.log` reports it.
 */

type TriggerEvent = "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";

export interface ExpectedSecurityAuditTrigger {
  readonly table: string;
  readonly name: string;
  /** The audit function it runs, by name; every audit trigger function takes no argument. */
  readonly functionName: string;
  readonly timing: "BEFORE" | "AFTER";
  readonly level: "ROW" | "STATEMENT";
  readonly events: readonly TriggerEvent[];
  /** A `CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED`: the capture triggers of migration 0012. */
  readonly deferred: boolean;
  /** Its `WHEN` condition exactly as `pg_get_triggerdef` renders it, or null for none. */
  readonly when: string | null;
}

export interface ExpectedSecurityAuditFunction {
  /** `name(argument types)`, as `regprocedure` prints it. */
  readonly signature: string;
  /** `SECURITY_AUDIT_FUNCTION_DIGEST_SQL` over the function as its migration created it. */
  readonly sha256: string;
  /** `pg_proc.provolatile`: volatile, stable, or immutable. */
  readonly volatility: "v" | "s" | "i";
}

const refuse = "ekklesia_core_security_audit_refuse";
const capture = "ekklesia_core_security_audit_capture_";
const unattributed = `${capture}unattributed`;

const refuseChange = (
  table: string,
  name: string,
  events: readonly TriggerEvent[],
): ExpectedSecurityAuditTrigger => ({
  table,
  name,
  functionName: refuse,
  timing: "BEFORE",
  level: "ROW",
  events,
  deferred: false,
  when: null,
});

const refuseTruncate = (table: string, name: string): ExpectedSecurityAuditTrigger => ({
  table,
  name,
  functionName: refuse,
  timing: "BEFORE",
  level: "STATEMENT",
  events: ["TRUNCATE"],
  deferred: false,
  when: null,
});

const captureRows = (
  table: string,
  name: string,
  functionName: string,
  events: readonly TriggerEvent[],
  when: string | null = null,
): ExpectedSecurityAuditTrigger => ({
  table,
  name,
  functionName,
  timing: "AFTER",
  level: "ROW",
  events,
  deferred: true,
  when,
});

const captureTruncate = (
  table: string,
  name: string,
  functionName: string = unattributed,
): ExpectedSecurityAuditTrigger => ({
  table,
  name,
  functionName,
  timing: "AFTER",
  level: "STATEMENT",
  events: ["TRUNCATE"],
  deferred: false,
  when: null,
});

const changes: readonly TriggerEvent[] = ["INSERT", "UPDATE", "DELETE"];

/** Every audit and capture trigger, as migrations 0011, 0012, 0015, and 0017 leave them. */
export const EXPECTED_SECURITY_AUDIT_TRIGGERS: readonly ExpectedSecurityAuditTrigger[] =
  Object.freeze(
    [
      {
        table: "ekklesia_core_security_audit",
        name: "ekklesia_core_security_audit_guard_insert",
        functionName: "ekklesia_core_security_audit_guard_insert",
        timing: "BEFORE",
        level: "ROW",
        events: ["INSERT"],
        deferred: false,
        when: null,
      } satisfies ExpectedSecurityAuditTrigger,
      // Migration 0015 split the records' refusal: deletes are refused outright, and an update
      // only through the re-baseline's one narrow rule (`…_refuse_update`).
      refuseChange("ekklesia_core_security_audit", "ekklesia_core_security_audit_refuse_delete", [
        "DELETE",
      ]),
      {
        table: "ekklesia_core_security_audit",
        name: "ekklesia_core_security_audit_refuse_update",
        functionName: "ekklesia_core_security_audit_refuse_update",
        timing: "BEFORE",
        level: "ROW",
        events: ["UPDATE"],
        deferred: false,
        when: null,
      } satisfies ExpectedSecurityAuditTrigger,
      refuseTruncate(
        "ekklesia_core_security_audit",
        "ekklesia_core_security_audit_refuse_truncate",
      ),
      refuseChange(
        "ekklesia_core_security_audit_link",
        "ekklesia_core_security_audit_link_refuse_change",
        ["UPDATE", "DELETE"],
      ),
      refuseTruncate(
        "ekklesia_core_security_audit_link",
        "ekklesia_core_security_audit_link_refuse_truncate",
      ),
      refuseChange(
        "ekklesia_core_security_audit_function",
        "ekklesia_core_security_audit_function_refuse_change",
        changes,
      ),
      refuseTruncate(
        "ekklesia_core_security_audit_function",
        "ekklesia_core_security_audit_function_refuse_truncate",
      ),
      refuseChange(
        "ekklesia_core_installation",
        "ekklesia_core_installation_refuse_change",
        changes,
      ),
      refuseTruncate("ekklesia_core_installation", "ekklesia_core_installation_refuse_truncate"),
      refuseChange(
        "ekklesia_core_authorization_audit",
        "ekklesia_core_authorization_audit_refuse_change",
        changes,
      ),
      refuseTruncate(
        "ekklesia_core_authorization_audit",
        "ekklesia_core_authorization_audit_refuse_truncate",
      ),
      // Checkpoints, and the sealer's and the audit worker's single rows (migration 0015; #219).
      refuseChange(
        "ekklesia_core_security_audit_checkpoint",
        "ekklesia_core_security_audit_checkpoint_refuse_change",
        ["UPDATE", "DELETE"],
      ),
      refuseTruncate(
        "ekklesia_core_security_audit_checkpoint",
        "ekklesia_core_security_audit_checkpoint_refuse_truncate",
      ),
      refuseChange(
        "ekklesia_core_security_audit_sealer",
        "ekklesia_core_security_audit_sealer_refuse_delete",
        ["DELETE"],
      ),
      refuseTruncate(
        "ekklesia_core_security_audit_sealer",
        "ekklesia_core_security_audit_sealer_refuse_truncate",
      ),
      refuseChange(
        "ekklesia_core_security_audit_checkpointer",
        "ekklesia_core_security_audit_checkpointer_refuse_delete",
        ["DELETE"],
      ),
      refuseTruncate(
        "ekklesia_core_security_audit_checkpointer",
        "ekklesia_core_security_audit_checkpointer_refuse_truncate",
      ),
      // Capture triggers (migration 0012, ADR 0080 slice 2): Better Auth's tables and the
      // authorization tables.
      captureRows(
        "ekklesia_core_session",
        "ekklesia_core_session_audit_capture",
        `${capture}session`,
        ["INSERT"],
      ),
      captureRows(
        "ekklesia_core_account",
        "ekklesia_core_account_audit_capture",
        `${capture}account`,
        changes,
      ),
      captureRows(
        "ekklesia_core_user",
        "ekklesia_core_user_audit_capture",
        `${capture}user`,
        changes,
      ),
      captureRows(
        "ekklesia_core_verification",
        "ekklesia_core_verification_audit_capture",
        `${capture}verification`,
        ["INSERT"],
        "((new.identifier ~~ 'reset-password:%'::text) OR (new.identifier ~~ 'reset-password-sha256:%'::text))",
      ),
      captureRows(
        "ekklesia_core_grant",
        "ekklesia_core_grant_audit_capture",
        unattributed,
        changes,
      ),
      captureTruncate("ekklesia_core_grant", "ekklesia_core_grant_audit_capture_truncate"),
      captureRows(
        "ekklesia_core_platform_owner",
        "ekklesia_core_platform_owner_audit_capture",
        unattributed,
        changes,
      ),
      captureTruncate(
        "ekklesia_core_platform_owner",
        "ekklesia_core_platform_owner_audit_capture_truncate",
      ),
      captureRows(
        "ekklesia_core_platform_owner_bootstrap",
        "ekklesia_core_platform_owner_bootstrap_audit_capture",
        unattributed,
        changes,
      ),
      captureTruncate(
        "ekklesia_core_platform_owner_bootstrap",
        "ekklesia_core_platform_owner_bootstrap_audit_capture_truncate",
      ),
      // Migration 0017 (ADR 0086 §5): the consistency baseline refuses every change.
      refuseChange(
        "ekklesia_core_security_audit_baseline",
        "ekklesia_core_security_audit_baseline_refuse_change",
        changes,
      ),
      refuseTruncate(
        "ekklesia_core_security_audit_baseline",
        "ekklesia_core_security_audit_baseline_refuse_truncate",
      ),
      // Migration 0017 (ADR 0080 slice 7, ADR 0086 §4): the device and module tables, and the
      // module inventory. Migration 0032 (ADR 0138 §12): rooms.
      ...[
        "ekklesia_core_device",
        "ekklesia_core_device_permission",
        "ekklesia_core_device_pairing_request",
        "ekklesia_core_room",
        "ekklesia_core_module_state",
        "ekklesia_core_module_configuration",
        "ekklesia_core_module_inventory",
      ].flatMap((table) => [
        captureRows(table, `${table}_audit_capture`, `${capture}platform`, changes),
        captureTruncate(table, `${table}_audit_capture_truncate`, `${capture}platform`),
      ]),
      // Migration 0018 (ADR 0076 slice 2, ADR 0087 §4): roles, role permissions, role assignments,
      // and permission records.
      ...[
        "ekklesia_core_role",
        "ekklesia_core_role_permission",
        "ekklesia_core_role_assignment",
        "ekklesia_core_permission_record",
      ].flatMap((table) => [
        captureRows(table, `${table}_audit_capture`, `${capture}authorization`, changes),
        captureTruncate(table, `${table}_audit_capture_truncate`, `${capture}authorization`),
      ]),
      // Migration 0019 (ADR 0088 §4 and §6): account status's capture, and the session refusal on
      // Better Auth's session table. Account status refuses TRUNCATE (the event log's trigger), so it
      // has no TRUNCATE capture.
      captureRows(
        "ekklesia_core_account_status",
        "ekklesia_core_account_status_audit_capture",
        `${capture}account_status`,
        changes,
      ),
      {
        table: "ekklesia_core_account_status",
        name: "ekklesia_core_account_status_end_sessions",
        functionName: "ekklesia_core_account_end_sessions",
        timing: "AFTER",
        level: "ROW",
        events: ["INSERT"],
        deferred: false,
        when: null,
      } satisfies ExpectedSecurityAuditTrigger,
      {
        table: "ekklesia_core_session",
        name: "ekklesia_core_session_refuse_deactivated",
        functionName: "ekklesia_core_account_refuse_deactivated_session",
        timing: "BEFORE",
        level: "ROW",
        events: ["INSERT"],
        deferred: false,
        when: null,
      } satisfies ExpectedSecurityAuditTrigger,
    ].map((trigger) => Object.freeze({ ...trigger, events: Object.freeze([...trigger.events]) })),
  );

const eventRefuseTruncate = "ekklesia_core_event_refuse_truncate";

const eventRefuseTruncateTrigger = (table: string): ExpectedSecurityAuditTrigger => ({
  table,
  name: `${table}_refuse_truncate`,
  functionName: eventRefuseTruncate,
  timing: "BEFORE",
  level: "STATEMENT",
  events: ["TRUNCATE"],
  deferred: false,
  when: null,
});

/** The event log's tables (migrations 0013 and 0014), each of which refuses `TRUNCATE` (ADR 0085
 * §3). */
export const EVENT_LOG_TABLES: readonly string[] = Object.freeze([
  "ekklesia_core_event",
  "ekklesia_core_event_stream",
  "ekklesia_core_event_consumer",
  "ekklesia_core_event_deferred_stream",
  "ekklesia_core_event_delivery",
  "ekklesia_core_event_retention_snapshot",
]);

/**
 * Every event-log trigger, as migration 0013 creates it (ADR 0085 §2 and §3): the capture trigger,
 * an `AFTER` row trigger that is not deferred, so a stream head is locked from the statement on; the
 * identifier refusal, a plain `BEFORE UPDATE` row trigger that refuses any change of the value; and a
 * `BEFORE TRUNCATE` refusal on the Account table and on every event-log table. Beside the identifier
 * refusal, migration 0024's creation rule (ADR 0100 §3 and §8): a plain `BEFORE INSERT` row trigger
 * that refuses a new identifier outside the rule, and never fires for an existing Account.
 */
export const EXPECTED_EVENT_LOG_TRIGGERS: readonly ExpectedSecurityAuditTrigger[] = Object.freeze(
  [
    {
      table: "ekklesia_core_user",
      name: "ekklesia_core_user_event_capture",
      functionName: "ekklesia_core_event_capture_user",
      timing: "AFTER",
      level: "ROW",
      events: changes,
      deferred: false,
      when: null,
    } satisfies ExpectedSecurityAuditTrigger,
    {
      table: "ekklesia_core_user",
      name: "ekklesia_core_user_refuse_identifier_change",
      functionName: "ekklesia_core_event_refuse_identifier_change",
      timing: "BEFORE",
      level: "ROW",
      events: ["UPDATE"],
      deferred: false,
      when: null,
    } satisfies ExpectedSecurityAuditTrigger,
    // Migration 0024 (ADR 0100 §3 and §8): the creation rule for new Account identifiers.
    {
      table: "ekklesia_core_user",
      name: "ekklesia_core_user_identifier_creation_rule",
      functionName: "ekklesia_core_account_identifier_creation_rule",
      timing: "BEFORE",
      level: "ROW",
      events: ["INSERT"],
      deferred: false,
      when: null,
    } satisfies ExpectedSecurityAuditTrigger,
    eventRefuseTruncateTrigger("ekklesia_core_user"),
    // Migration 0019 (ADR 0088 §5): the account-status table, Core's second Account table.
    {
      table: "ekklesia_core_account_status",
      name: "ekklesia_core_account_status_event_capture",
      functionName: "ekklesia_core_event_capture_account_status",
      timing: "AFTER",
      level: "ROW",
      events: changes,
      deferred: false,
      when: null,
    } satisfies ExpectedSecurityAuditTrigger,
    eventRefuseTruncateTrigger("ekklesia_core_account_status"),
    ...EVENT_LOG_TABLES.map(eventRefuseTruncateTrigger),
  ].map((trigger) => Object.freeze({ ...trigger, events: Object.freeze([...trigger.events]) })),
);

/**
 * The event log's functions, with the digest and volatility each has as its migration left it.
 * The capture function's digest covers its `SECURITY DEFINER` state and its fixed search path, so a
 * replacement without either is a change. Its owner and its `EXECUTE` grants are Doctor's exact
 * privilege check (`database.privileges`, `database.owner-rights`).
 *
 * Migration 0024 (ADR 0100 §8) replaced both capture functions, changing only their identifier
 * condition, and these are their new digests. The released ones stay frozen in
 * `LOCALE_DEPENDENT_CAPTURE_FUNCTIONS` (`core/src/account/identifier-diagnosis.ts`), so that Doctor
 * can still recognise an installation that hasn't applied 0024.
 */
export const EXPECTED_EVENT_LOG_FUNCTIONS: readonly ExpectedSecurityAuditFunction[] = Object.freeze(
  (
    [
      // Migration 0013's capture, replaced by migration 0024 with the contract's identifier condition.
      [
        "ekklesia_core_event_capture_user()",
        "b27268a3cf40a81d799e6c4fb8f249605df8f472c4f05f15ee166fba339462f0",
        "v",
      ],
      [
        "ekklesia_core_event_refuse_truncate()",
        "7bf250f6215244ce46697803d14a0dc4ed6a44fed65ac7007d1b8ae26268d643",
        "v",
      ],
      [
        "ekklesia_core_event_refuse_identifier_change()",
        "339db79df68cf8f6188384b2214f6a8e47aeeee13f720bc09aab52099d9f63d5",
        "v",
      ],
      // Migration 0019 (task 15): the account-status table's capture, replaced by migration 0024 with
      // the contract's identifier condition.
      [
        "ekklesia_core_event_capture_account_status()",
        "168cfbd14c51fc92f7e1b9dc8f4a349d4c6b623cf12896577e3e0d7819dbb386",
        "v",
      ],
      // Migration 0024 (ADR 0100 §3): the creation rule for new Account identifiers.
      [
        "ekklesia_core_account_identifier_creation_rule()",
        "2bfff92fee5734ba1420e9a09465cb2c538af5d5a2b72bafd14b00cbf23ef9d1",
        "v",
      ],
    ] as const
  ).map(([signature, sha256, volatility]) => Object.freeze({ signature, sha256, volatility })),
);

/**
 * The dispatcher's delivery functions, as migration 0014 created them (ADR 0085 §4; plan task 11):
 * the transitions the runtime role may call, and the internal helpers they call as the owner. They are
 * checked with the event log's protections, because a replaced transition could skip without its
 * audit record or defer past its bound; Doctor's `events.log` fails on any change.
 */
export const EXPECTED_EVENT_DELIVERY_FUNCTIONS: readonly ExpectedSecurityAuditFunction[] =
  Object.freeze(
    (
      [
        [
          "ekklesia_core_event_acknowledge(integer,bigint,text,bigint,boolean)",
          "05d53f20f2e48f61c92f9721cb2bd9920a6edacba56e3142bb68aef006d72a8d",
          "v",
        ],
        [
          "ekklesia_core_event_audit(jsonb,boolean,text,text,text,text,jsonb)",
          "ca835f0e6ed980a48df3a8fcc2e0781897ed7afc9f7d3a73670d0a9c16cf2c13",
          "v",
        ],
        [
          "ekklesia_core_event_backoff(integer)",
          "8f4bbb9c9b8b0bba1d10dc1f19734351b278fc309509552f5f5e492d690cd92a",
          "v",
        ],
        [
          "ekklesia_core_event_begin_reconciliation(integer,bigint)",
          "110e7fe06872cec58bf2716f5af0128dce9b7052b5d992e3715e15b58dbce446",
          "v",
        ],
        [
          "ekklesia_core_event_begin_stream_reconciliation(integer,bigint,text)",
          "b8c46242472caf147baa34636867e77e1444bc8bb77b8a00b6f0dae77c896868",
          "v",
        ],
        [
          "ekklesia_core_event_begin_window(integer,bigint)",
          "2ba5a747acf86fd5d6d24a29d2de996ad2d7ae4bb9ee25f07184fde12381d272",
          "v",
        ],
        [
          "ekklesia_core_event_checked_snapshot()",
          "1e742df6cdedaac12ae860d6d27d194ad40b44b8b6919ad0a45381766dfe2084",
          "v",
        ],
        [
          "ekklesia_core_event_claim(integer)",
          "bb2f961f7579bcf49045c14d37c6513d0a9ae1d8c646f8e6a22c09385d111b43",
          "v",
        ],
        [
          "ekklesia_core_event_complete_window(integer,bigint)",
          "d295563ba8f2f3ecacc7a5523090ad05f9b9117e5d0ed4c255f0d9b741d7f1e5",
          "v",
        ],
        [
          "ekklesia_core_event_convert(ekklesia_core_event_consumer,ekklesia_core_event_deferred_stream,text,bigint)",
          "d214d01d3f88dadc624bd39f62536f1b92cfaba4f680ac7699c92a9b8345c228",
          "v",
        ],
        [
          "ekklesia_core_event_defer(integer,bigint,text,bigint,text,timestamp with time zone)",
          "f22e63692bede8266cd9b6931f491d8a3a0fa6f1c8d3d27d473f1fcd1d30e1c0",
          "v",
        ],
        [
          "ekklesia_core_event_expect_next(ekklesia_core_event_consumer,text,bigint)",
          "d9a575566cfb412a61e8de23d797ccae91327837da973264e010cd929ad67f3c",
          "v",
        ],
        [
          "ekklesia_core_event_expired(pg_snapshot)",
          "6fcb0b6688f917b522ea1630cf5b4c93619320311b4e0a1dd74a099f5ff9d3e9",
          "s",
        ],
        [
          "ekklesia_core_event_extend_deferral(integer,bigint,text,bigint)",
          "468b9757a3dbec9e27b88965238b4863713293feee474b1eb7027a9cadeb7087",
          "v",
        ],
        [
          "ekklesia_core_event_fail(text)",
          "ab2a721e186c078e0c466610ba4ef9e766975f730129dfce5c0e1cfe69425d74",
          "v",
        ],
        [
          "ekklesia_core_event_fence(integer,bigint)",
          "27af17086d80bb75aceeaff41e980021f6f16786dc36ee2acf95822c0fc4f9bd",
          "v",
        ],
        [
          "ekklesia_core_event_finish_reconciliation(integer,bigint)",
          "07c335e83fad4676fa83566a4529e9a1cfe00407e210db6272089b39df1c1b8f",
          "v",
        ],
        [
          "ekklesia_core_event_finish_stream_reconciliation(integer,bigint,text)",
          "4db80c5c68521d711de78c5b11a7b7ac2277756cae5f5fc3dc0dfb2cf40702d0",
          "v",
        ],
        [
          "ekklesia_core_event_lock_consumer(integer,bigint)",
          "ad399a42fbec395d0e0edea89486d12f60ec5c58f78cf55652f6a152a765fc6b",
          "v",
        ],
        [
          "ekklesia_core_event_lock_consumer_unfenced(integer)",
          "b865a09ee1b79938862c2eb687660975f4ebf8fbed1b34aad933ffe8b743d974",
          "v",
        ],
        [
          "ekklesia_core_event_may_replay(ekklesia_core_event_consumer)",
          "dd2a15ac2eb3f43ca9ab0ff17e48f09fe24ebd888541b6c59bfe8feb6793b340",
          "i",
        ],
        [
          "ekklesia_core_event_next(ekklesia_core_event_consumer)",
          "68244f59df590372cdb3b0d6ae3095de433b66fceb353add454a633c1d9c28a9",
          "s",
        ],
        [
          "ekklesia_core_event_operator_pause(integer,jsonb)",
          "6417301214dc32cccc46325caf1da7a4c00d952ba6148a083ef6ec48cdc0be4d",
          "v",
        ],
        [
          "ekklesia_core_event_operator_reconcile(integer,jsonb)",
          "fa6e9a7fbaf17241ca0e7a41dbb46b51027139a45d5170d51f949914e380bd58",
          "v",
        ],
        [
          "ekklesia_core_event_operator_resume(integer,jsonb)",
          "d27c2b49c148069a7d3bcae7098993a614c51d93b3c90b3fa6eee8ec9c41884e",
          "v",
        ],
        [
          "ekklesia_core_event_operator_retry(integer,text,jsonb)",
          "a6e89d16b4d9e9d2a4a196e05d47ae90a3c424d4ff444c1515d45fa43cbc1e24",
          "v",
        ],
        [
          "ekklesia_core_event_operator_skip(integer,text,bigint,jsonb)",
          "6deaf1258b12dd458e898d3d4341ba5e18c44c7dbaac69cf191d81b76ae46820",
          "v",
        ],
        [
          "ekklesia_core_event_prune(integer)",
          "41417c3869ce66c2760e65e352886d501f72ec4d04509cf6a552c37630de0353",
          "v",
        ],
        [
          "ekklesia_core_event_rebaseline(text,jsonb)",
          "b1e3022bdf058d77d55524821ae8a089cc75411744ef16b70ad166eb7c740724",
          "v",
        ],
        [
          "ekklesia_core_event_reconcile_failure(integer,bigint,text,timestamp with time zone)",
          "c468145b732e4450dc95adaf890ad8106eed121c2dd2b18dbfb6187954d81484",
          "v",
        ],
        [
          "ekklesia_core_event_reconcile_fence(integer,bigint,integer,text,boolean)",
          "fae160353823692c967cd158081031f709d76550529a6c065f6f795cde0a3e66",
          "v",
        ],
        [
          "ekklesia_core_event_record_retention_snapshot()",
          "a13b453650c1e4fd6c1c5b7aeaef1295f8b4ca9ec98d413353ed82bf4706779a",
          "v",
        ],
        [
          "ekklesia_core_event_register_consumer(text,text)",
          "a822abf604de5db5183d368b9c77274a727d75c0b6d06bde546a9473d4bd51d1",
          "v",
        ],
        [
          "ekklesia_core_event_replay_acknowledge(integer,bigint,text,bigint)",
          "e7c02c5ce1c4a7d7a0c1bf2b4ecd800a8867c955532b4cbf93a7950bf8a45d85",
          "v",
        ],
        [
          "ekklesia_core_event_replay_failure(integer,bigint,text,bigint,text,timestamp with time zone)",
          "3d04aa8f4a8bab5fc7910794a3b9f093e491657434cb135826394ed98e872aea",
          "v",
        ],
        [
          "ekklesia_core_event_resume(integer,bigint,timestamp with time zone)",
          "fe1682fe3df5271dea096f6f6fdc93795503c64fb7ddcd0c02c77f473fad3b86",
          "v",
        ],
        [
          "ekklesia_core_event_stream_account(text)",
          "11d23bd9e94440f43acc4af1fdf812849bb5f49dc052ff1b579ccec20f3bae43",
          "i",
        ],
        [
          "ekklesia_core_event_stream_reconcile_failure(integer,bigint,text,text,timestamp with time zone)",
          "ace9dbb771851fdff37c7e451cd7e4c1aa715de32dde036cfd9c67e0a2a57503",
          "v",
        ],
      ] as const
    ).map(([signature, sha256, volatility]) => Object.freeze({ signature, sha256, volatility })),
  );

/**
 * Core's part of a module's transaction, as migration 0030 created its functions (ADR 0153 §4), and the
 * helpers they call as the owner. A replaced one could give a permission nobody approved, or change one
 * without its record.
 */
export const EXPECTED_MODULE_FUNCTIONS: readonly ExpectedSecurityAuditFunction[] = Object.freeze(
  (
    [
      [
        "ekklesia_core_module_account_status(text[])",
        "24fe5cf3fbcecf83354b9dc71e77fd65fdf7c72f9fd445639878d076b46b63d7",
        "s",
      ],
      [
        "ekklesia_core_module_account_status_as(text,text[])",
        "38e96a6c3d89f536b40aa0e7f2e6fbdaeab2a7b04d08404a1a60daf7e5ae9e84",
        "s",
      ],
      [
        "ekklesia_core_module_event_acknowledge(integer,bigint,text,bigint)",
        "4491c3759dd8e08e1d1b33a46621303d0e0787d1f41efd9ead7df38eedb0abc1",
        "v",
      ],
      [
        "ekklesia_core_module_event_reconcile_fence(integer,bigint,integer,text,boolean)",
        "2ae0e7c8627f66c848fc545235fa2b5aca2b6d16de8d9817f84b29eb5a2d24ed",
        "v",
      ],
      [
        "ekklesia_core_module_event_replay_acknowledge(integer,bigint,text,bigint)",
        "0fb91f49f2c1ba05cdf60144acb999e7668392fb5d55ce5f6d759bc7b397cfaf",
        "v",
      ],
      [
        "ekklesia_core_module_grant_check(text,text,text,integer)",
        "4ce26a71e61bc4b974089482efa38edcaa0227f7509122d3c7d0967a974bf4f5",
        "v",
      ],
      [
        "ekklesia_core_module_grant_create(text,text,text,text,integer)",
        "c60152cd674e8a3459a29eea2d930bbeeca6437923b9057fb00613d8ab883c86",
        "v",
      ],
      [
        "ekklesia_core_module_grant_create_as(text,text,text,text,text,integer)",
        "bccd3a2ad3fd9b16a35eecb5f8a57db0ecdc9094e5561690b90d6b22f84db1f3",
        "v",
      ],
      [
        "ekklesia_core_module_grant_record(text,text,uuid,text,text,text)",
        "ee1a0634b8bdf0685164a06b86f94a446e7861cd7abb0a71dce310fe2b5a5a5a",
        "v",
      ],
      [
        "ekklesia_core_module_grant_revoke(text,text,integer)",
        "1c058c16d3dacc5f55260fdbcb8864a35a83284c77e407c5f4de5d82f4b0e553",
        "v",
      ],
      [
        "ekklesia_core_module_grant_revoke_as(text,text,text,integer)",
        "d723ddc2588b1b6cc5cb9161134f08405fe32296f2b8da03e7840b89418ca68a",
        "v",
      ],
      [
        "ekklesia_core_module_of_session()",
        "c6507aafeac9fb51ebe00de8de182e168f72b202860f66e879f33f61b24c2bcb",
        "s",
      ],
      [
        "ekklesia_core_module_own_consumer(integer)",
        "294fbc9f08771bdb3cd2ffeca3d8a08289a855b732922692872cbb2cee78d383",
        "s",
      ],
      [
        "ekklesia_core_module_text_length(text)",
        "b5086026e5880e48cd57bfc4bf6849bb004373b163bde17e9c2fe5330a95b99f",
        "i",
      ],
    ] as const
  ).map(([signature, sha256, volatility]) => Object.freeze({ signature, sha256, volatility })),
);

/** The event log's function signatures, capture and refusals first, then delivery. */
export const EVENT_LOG_FUNCTIONS: readonly string[] = Object.freeze(
  [...EXPECTED_EVENT_LOG_FUNCTIONS, ...EXPECTED_EVENT_DELIVERY_FUNCTIONS].map(
    (expected) => expected.signature,
  ),
);

/** Whether a problem names one of the event log's protections, for Doctor's `events.log`. */
export function isEventLogIntegrityProblem(problem: SecurityAuditIntegrityProblem): boolean {
  switch (problem.kind) {
    case "trigger-unexpected":
    case "rule-unexpected":
    case "row-security-enabled":
      return EVENT_LOG_TABLES.includes(problem.table);
    case "setting-default":
      return false;
    default:
      return "trigger" in problem
        ? EXPECTED_EVENT_LOG_TRIGGERS.some((trigger) => trigger.name === problem.trigger)
        : EVENT_LOG_FUNCTIONS.includes(problem.function);
  }
}

/**
 * The audit functions, with the digest and volatility each has as its migration created it. A
 * migration that replaces one changes its entry here in the same pull request, and records the new
 * digest as migration 0012 records its own; the tests fail until both agree.
 */
export const EXPECTED_SECURITY_AUDIT_FUNCTIONS: readonly ExpectedSecurityAuditFunction[] =
  Object.freeze(
    (
      [
        [
          "ekklesia_core_security_audit_append(jsonb)",
          "2d4aab49c8c66351e6063243a0446fcb88fa808aeff11b692d70fb87812ab39f",
          "v",
        ],
        [
          "ekklesia_core_security_audit_refuse()",
          "ecfd4542761792771231593e86aeff72f3e05175a7c6dc1fb491e50755d0f630",
          "v",
        ],
        [
          "ekklesia_core_security_audit_guard_insert()",
          "74ed23c5d41701c7c5b980db2504dd033053f824d2e21c2e945eb577b765323a",
          "v",
        ],
        [
          "ekklesia_core_security_audit_attributed()",
          "5f7c76eacb8aa0bf9ca21c57aeeed34c28719d52f08248117b0d1e56adb84f4c",
          "s",
        ],
        [
          "ekklesia_core_security_audit_described(text[],text,text)",
          "90ee3f9ee236abc776fcc1536c4bbfb3d86b8d542448131ab84548e8713d81c7",
          "s",
        ],
        [
          "ekklesia_core_security_audit_client_network(text)",
          "59b3e9ef6f335fb53251263c4d254213a8ca005fe59772088a4b62a527491ce6",
          "i",
        ],
        [
          "ekklesia_core_security_audit_client_kind(text)",
          "d45d7cb2c487e84f3a4163004922c9719d1ea35348a420dbf456b9932a7c39fe",
          "i",
        ],
        [
          "ekklesia_core_security_audit_capture_session()",
          "d94f1cddb62c81b5d438a34014b3f36c640925e5de9b241a3d3ee66da0a8e393",
          "v",
        ],
        [
          "ekklesia_core_security_audit_capture_account()",
          "687afda0439a7b1085ca10f504950086c86e793c567d83cbcd736ba36c3b828d",
          "v",
        ],
        [
          "ekklesia_core_security_audit_capture_user()",
          "27d559188f6368b3923220b67fb6e124e50ba43ae236fbf1bb25752498eb66bf",
          "v",
        ],
        [
          "ekklesia_core_security_audit_capture_verification()",
          "cff0e51fe8ee302615203b8b2073ce6f711b8fb4867e6c10c63091ef3ca84eb0",
          "v",
        ],
        // Migration 0012's, replaced by migration 0021 (task 17a) to accept `grant.expiry.change` for
        // an update of the expiry alone, and by migration 0023 (task 18c) to describe a relationship
        // grant only by its owning module's `grant.relationship.*` records.
        [
          "ekklesia_core_security_audit_capture_unattributed()",
          "73a918e81f017b6c962ac9788fcc1c99cc79cbf2665bf2d5c85e656cc1bc31b1",
          "v",
        ],
        // Migration 0017 (task 13): the device and module tables' capture, replaced by migration 0032
        // (ADR 0138 §12) to cover rooms and to describe a device's change by what changed.
        [
          "ekklesia_core_security_audit_capture_platform()",
          "30b25a7498653f9be495fd882314ff4c6a18f904ded3574fbaff80dbe846e091",
          "v",
        ],
        // Migration 0019 (task 15): account status's capture, and the session refusal.
        [
          "ekklesia_core_security_audit_capture_account_status()",
          "cd9231f0b266e63e084c21a39e5cbbc6e9156bfeef4ce2f2aa5f04a063512115",
          "v",
        ],
        [
          "ekklesia_core_account_end_sessions()",
          "57cdc4894a27ba5931be97ef37bdf868d7f5cdea4f7279ccae4967a2fbc7a9e6",
          "v",
        ],
        [
          "ekklesia_core_account_refuse_deactivated_session()",
          "88e9e2e49a9b3025a774ee3b332d9f3d63bc811adad93d44462f4f6c47bf4391",
          "v",
        ],
        // Migration 0018 (task 14): roles, assignments, and permission records' capture, replaced by
        // migration 0020 (task 15a) to accept the operator's `permission.reactivate`, and by
        // migration 0022 (task 17c) to accept the operator's `permission.declaration.accept`, and by
        // migration 0023 (task 18c) to cover the relationship-grant flag of a permission record.
        [
          "ekklesia_core_security_audit_capture_authorization()",
          "55fdb4cde26b77fe1c50fb16e428b218d802b307f0b87c3f2388373d043f08d3",
          "v",
        ],
        // Migration 0015 (task 12): checkpoints, the audit worker's claim, and the re-baseline.
        [
          "ekklesia_core_security_audit_fail(text)",
          "71091a693bae3ec12a285e4c12448a7d06d83b06cd5ebc6f0ddf316f5b8709d5",
          "v",
        ],
        [
          "ekklesia_core_security_audit_checkpointer_claim()",
          "6d248ea1ac3537e2f5a861f8a294df4cbfa446048c43ebf8d57a90d2e0765e78",
          "v",
        ],
        [
          "ekklesia_core_security_audit_record_checkpoint(bigint,bigint,bytea,timestamp with time zone,text,bytea)",
          "7a7b5f55a35a4d7ee965b83fd19ffce41cd8050b39495326ce47945afffcea0d",
          "v",
        ],
        [
          "ekklesia_core_security_audit_refuse_update()",
          "be44da0d4d7424f52490b6a8a6487658f7c9bef96d1dd491bbd036832e12dfa7",
          "v",
        ],
        [
          "ekklesia_core_security_audit_rebaseline(bigint)",
          "ad6b7392f8015200713c57719d2772899c295aa79b224cdc2e894e51a11b44cb",
          "v",
        ],
      ] as const
    ).map(([signature, sha256, volatility]) => Object.freeze({ signature, sha256, volatility })),
  );

/** The audit functions' signatures, in the order above. */
export const SECURITY_AUDIT_FUNCTIONS: readonly string[] = Object.freeze(
  EXPECTED_SECURITY_AUDIT_FUNCTIONS.map((expected) => expected.signature),
);

/**
 * The tables nothing but the expected triggers may act on: every table an expected trigger is on,
 * and the sealer's progress row.
 */
export const SECURITY_AUDIT_PROTECTED_TABLES: readonly string[] = Object.freeze([
  ...new Set([
    ...EXPECTED_SECURITY_AUDIT_TRIGGERS.map((trigger) => trigger.table),
    ...EXPECTED_EVENT_LOG_TRIGGERS.map((trigger) => trigger.table),
    "ekklesia_core_security_audit_sealer",
  ]),
]);

/**
 * The transaction-local settings the writer and the append function use (ADR 0080 §5). Each is set
 * only inside one transaction, so at the start of a transaction each reads as empty unless a
 * database, role, server, or connection default supplies it.
 */
export const SECURITY_AUDIT_TRANSACTION_SETTINGS: readonly string[] = Object.freeze([
  "ekklesia.audit_attributed",
  "ekklesia.audit_described",
  "ekklesia.security_audit_append",
  "ekklesia.security_audit_rebaseline",
]);

/**
 * A function's digest, over its name and argument types, result type, language, security mode,
 * configuration, and source text, as `p` (`pg_proc`) joined to `l` (`pg_language`). The migrations
 * that record the digests use this exact expression (a test checks). `prosrc` is the body as
 * written, so the digest survives a dump and restore.
 */
export const SECURITY_AUDIT_FUNCTION_DIGEST_SQL =
  "encode(sha256(convert_to(concat_ws(E'\\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')";

export type SecurityAuditIntegrityProblem =
  | {
      readonly kind:
        | "trigger-missing"
        | "trigger-not-always"
        | "trigger-function-changed"
        | "trigger-definition-changed";
      readonly trigger: string;
    }
  | { readonly kind: "trigger-unexpected"; readonly trigger: string; readonly table: string }
  | { readonly kind: "rule-unexpected"; readonly rule: string; readonly table: string }
  | { readonly kind: "row-security-enabled"; readonly table: string }
  | {
      readonly kind:
        | "function-missing"
        | "function-changed"
        | "function-shadowed"
        | "function-owner-changed"
        | "function-security-changed"
        | "function-public-execute"
        | "function-execute-unexpected"
        | "digest-missing"
        | "digest-changed";
      readonly function: string;
    }
  | { readonly kind: "setting-default"; readonly setting: string };

export interface SecurityAuditIntegrity {
  readonly ok: boolean;
  readonly triggersChecked: number;
  readonly functionsChecked: number;
  /** Tables checked for triggers, rules, and row security beyond the expected ones. */
  readonly tablesChecked: number;
  readonly problems: readonly SecurityAuditIntegrityProblem[];
}

/** What the check compares against. Always the release's own constants outside tests. */
export interface SecurityAuditIntegrityExpectations {
  readonly triggers: readonly ExpectedSecurityAuditTrigger[];
  readonly functions: readonly ExpectedSecurityAuditFunction[];
}

/** The release's protections, checked as one set: the audit's, the event log's, and those of what Core
 * does in a module's transaction. */
export const SECURITY_AUDIT_INTEGRITY_EXPECTATIONS: SecurityAuditIntegrityExpectations =
  Object.freeze({
    triggers: Object.freeze([...EXPECTED_SECURITY_AUDIT_TRIGGERS, ...EXPECTED_EVENT_LOG_TRIGGERS]),
    functions: Object.freeze([
      ...EXPECTED_SECURITY_AUDIT_FUNCTIONS,
      ...EXPECTED_EVENT_LOG_FUNCTIONS,
      ...EXPECTED_EVENT_DELIVERY_FUNCTIONS,
      ...EXPECTED_MODULE_FUNCTIONS,
    ]),
  });

const TRIGGER_TYPE = Object.freeze({
  ROW: 1,
  BEFORE: 2,
  INSERT: 4,
  DELETE: 8,
  UPDATE: 16,
  TRUNCATE: 32,
  INSTEAD: 64,
});

/** `pg_trigger.tgtype` for a definition (PostgreSQL's `TRIGGER_TYPE_*` bits). */
export function securityAuditTriggerType(trigger: ExpectedSecurityAuditTrigger): number {
  return (
    (trigger.level === "ROW" ? TRIGGER_TYPE.ROW : 0) +
    (trigger.timing === "BEFORE" ? TRIGGER_TYPE.BEFORE : 0) +
    trigger.events.reduce((bits, event) => bits + TRIGGER_TYPE[event], 0)
  );
}

/**
 * A name read from the catalog, for a log line or Doctor: an identifier is at most 63 bytes, but its
 * characters are whoever created it's choice, so anything outside a plain identifier is replaced.
 */
function catalogName(value: unknown): string {
  return String(value)
    .slice(0, 63)
    .replace(/[^A-Za-z0-9_$.-]/gu, "?");
}

/** One plain sentence for a problem, shared by Doctor, `pnpm audit:verify`, and the sealer's log. */
export function describeSecurityAuditIntegrityProblem(
  problem: SecurityAuditIntegrityProblem,
): string {
  switch (problem.kind) {
    case "trigger-missing":
      return `Trigger ${problem.trigger} is missing.`;
    case "trigger-not-always":
      return `Trigger ${problem.trigger} is disabled or no longer ENABLE ALWAYS.`;
    case "trigger-function-changed":
      return `Trigger ${problem.trigger} now runs a different function.`;
    case "trigger-definition-changed":
      return `Trigger ${problem.trigger} no longer fires as installed (timing, events, level, condition, or deferral changed).`;
    case "trigger-unexpected":
      return `Table ${problem.table} has a trigger the release does not install: ${problem.trigger}.`;
    case "rule-unexpected":
      return `Table ${problem.table} has a rule the release does not install: ${problem.rule}.`;
    case "row-security-enabled":
      return `Table ${problem.table} has row security enabled, which can hide or refuse records.`;
    case "function-missing":
      return `Function ${problem.function} is missing.`;
    case "function-changed":
      return `Function ${problem.function} no longer matches this release's definition.`;
    case "function-shadowed":
      return `Function ${problem.function} has another function of the same name, in another schema or with other arguments.`;
    case "function-owner-changed":
      return `Function ${problem.function} is not owned by the audit's owner role.`;
    case "function-security-changed":
      return `Function ${problem.function} is no longer SECURITY DEFINER or INVOKER as this release defines it.`;
    case "function-public-execute":
      return `Function ${problem.function} runs with its owner's privileges and can be executed by PUBLIC.`;
    case "function-execute-unexpected":
      return `Function ${problem.function} runs with its owner's privileges and grants EXECUTE to a role this release does not.`;
    case "digest-missing":
      return `Function ${problem.function} has no recorded digest.`;
    case "digest-changed":
      return `The recorded digest of function ${problem.function} was changed.`;
    case "setting-default":
      return `Setting ${problem.setting} has a database, role, server, or connection default, which can silence capture.`;
  }
}

/** A short form for the sealer's log line: the kind and the object named. */
export function summarizeSecurityAuditIntegrityProblem(
  problem: SecurityAuditIntegrityProblem,
): string {
  switch (problem.kind) {
    case "trigger-unexpected":
      return `${problem.kind} ${problem.table}.${problem.trigger}`;
    case "rule-unexpected":
      return `${problem.kind} ${problem.table}.${problem.rule}`;
    case "row-security-enabled":
      return `${problem.kind} ${problem.table}`;
    case "setting-default":
      return `${problem.kind} ${problem.setting}`;
    default:
      return `${problem.kind} ${"trigger" in problem ? problem.trigger : problem.function}`;
  }
}

const isTrue = (value: unknown) => value === true || value === "t";

/** The manifest's entry for a signature as the check writes it (`name(a,b)`, no spaces). */
function manifestEntryFor(signature: string): CoreFunctionManifestEntry | undefined {
  const normalized = signature.replaceAll(", ", ",");
  for (const [key, entry] of Object.entries(CORE_FUNCTION_MANIFEST)) {
    if (key.replaceAll(", ", ",") === normalized) {
      return entry;
    }
  }
  return undefined;
}

/**
 * Checks every protection, read-only, on the caller's session, against the release's constants.
 * Names come from the constants or are sanitized catalog identifiers: never a definition, a value,
 * or a setting's content.
 */
export async function checkSecurityAuditIntegrity(
  session: SecurityAuditQueryable,
  expectations: SecurityAuditIntegrityExpectations = SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
  options: {
    /**
     * False inside a transaction that has already written audit records, as the migration runner's
     * does before commit (database trust boundaries P3): the writer sets its settings locally there,
     * so only database and role defaults can be told apart from the writer's own values.
     */
    readonly sessionSettings?: boolean;
  } = {},
): Promise<SecurityAuditIntegrity> {
  const problems: SecurityAuditIntegrityProblem[] = [];
  const protectedTables = [
    ...new Set([
      ...expectations.triggers.map((trigger) => trigger.table),
      ...SECURITY_AUDIT_PROTECTED_TABLES,
    ]),
  ];

  // The tables, as the application resolves their names, and the audit's own schema: the schema of
  // the audit table. Every audit function is looked up in that schema by name and argument types.
  const tables = await session.query(
    `SELECT e.table_name, c.oid::text AS relid, c.relrowsecurity, c.relforcerowsecurity,
            (SELECT n.nspname FROM pg_catalog.pg_namespace n
               JOIN pg_catalog.pg_class a ON a.relnamespace = n.oid
              WHERE a.oid = to_regclass('ekklesia_core_security_audit')) AS audit_schema
       FROM unnest($1::text[]) AS e(table_name)
       LEFT JOIN pg_catalog.pg_class c ON c.oid = to_regclass(quote_ident(e.table_name))`,
    [protectedTables],
  );
  const auditSchema = (tables.rows[0]?.audit_schema as string | null | undefined) ?? null;
  const relids = tables.rows
    .map((row) => row.relid as string | null)
    .filter((relid): relid is string => relid !== null);
  for (const row of tables.rows) {
    if (isTrue(row.relrowsecurity) || isTrue(row.relforcerowsecurity)) {
      problems.push({ kind: "row-security-enabled", table: String(row.table_name) });
    }
  }

  const functions = await session.query(
    `SELECT f.signature, q.oid::text AS qualified, to_regprocedure(f.signature)::oid::text AS resolved,
            p.prokind::text AS kind, p.proisstrict AS strict, p.provolatile::text AS volatility,
            (SELECT ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL}
               FROM pg_catalog.pg_language l WHERE l.oid = p.prolang) AS current,
            (SELECT count(*) FROM pg_catalog.pg_proc o
              WHERE o.proname = split_part(f.signature, '(', 1)
                AND o.oid IS DISTINCT FROM q.oid)::int AS others,
            r.definition_sha256 AS recorded,
            p.prosecdef AS definer,
            p.proowner = (SELECT a.relowner FROM pg_catalog.pg_class a
                           WHERE a.oid = to_regclass('ekklesia_core_security_audit')) AS owned,
            -- A NULL ACL is the default, which gives PUBLIC EXECUTE.
            (p.oid IS NOT NULL AND (p.proacl IS NULL OR EXISTS (
               SELECT 1 FROM aclexplode(p.proacl) AS g
                WHERE g.grantee = 0 AND g.privilege_type = 'EXECUTE'))) AS public_execute,
            -- Every role but the owner and PUBLIC that may execute it, named by the purpose its
            -- provisioning marker records for this database (ADR 0084 D2, ADR 0153 §1): 'runtime',
            -- 'sealer', 'module', or 'other' for any role without this installation's marker, another installation's
            -- included. A role cannot change its own marker (COMMENT ON ROLE needs CREATEROLE).
            (SELECT coalesce(array_agg(DISTINCT CASE
                      WHEN pg_catalog.shobj_description(g.grantee, 'pg_authid')
                           = $3::text || 'purpose=runtime; database=' || current_database() THEN 'runtime'
                      WHEN pg_catalog.shobj_description(g.grantee, 'pg_authid')
                           = $3::text || 'purpose=sealer; database=' || current_database() THEN 'sealer'
                      WHEN starts_with(pg_catalog.shobj_description(g.grantee, 'pg_authid'), $4::text)
                           AND split_part(pg_catalog.shobj_description(g.grantee, 'pg_authid'), '; database=', 2)
                               = current_database() THEN 'module'
                      ELSE 'other' END), '{}'::text[])
               FROM aclexplode(coalesce(p.proacl, '{}'::aclitem[])) AS g
              WHERE p.oid IS NOT NULL AND g.grantee NOT IN (0, p.proowner)
                AND g.privilege_type = 'EXECUTE') AS executors
       FROM unnest($1::text[]) AS f(signature)
       CROSS JOIN LATERAL (SELECT to_regprocedure(quote_ident($2::text) || '.' || f.signature)::oid AS oid) AS q
       LEFT JOIN pg_catalog.pg_proc p ON p.oid = q.oid
       LEFT JOIN "ekklesia_core_security_audit_function" r ON r.name = f.signature`,
    [
      expectations.functions.map((expected) => expected.signature),
      auditSchema,
      DATABASE_ROLE_MARKER_PREFIX,
      MODULE_LOGIN_MARKER_PREFIX,
    ],
  );
  const functionOids = new Map<string, string>();
  const functionRows = new Map(functions.rows.map((row) => [String(row.signature), row]));
  for (const expected of expectations.functions) {
    const row = functionRows.get(expected.signature);
    const name = expected.signature;
    if (row === undefined || row.qualified === null || row.qualified === undefined) {
      problems.push({ kind: "function-missing", function: name });
      continue;
    }
    functionOids.set(name, String(row.qualified));
    if (
      row.current !== expected.sha256 ||
      row.kind !== "f" ||
      isTrue(row.strict) ||
      row.volatility !== expected.volatility
    ) {
      problems.push({ kind: "function-changed", function: name });
    }
    if (row.resolved !== row.qualified || Number(row.others) > 0) {
      problems.push({ kind: "function-shadowed", function: name });
    }
    const manifest = manifestEntryFor(name);
    if (!isTrue(row.owned)) {
      problems.push({ kind: "function-owner-changed", function: name });
    }
    if (manifest === undefined || isTrue(row.definer) !== manifest.securityDefiner) {
      problems.push({ kind: "function-security-changed", function: name });
    }
    if (isTrue(row.definer)) {
      if (isTrue(row.public_execute)) {
        problems.push({ kind: "function-public-execute", function: name });
      }
      const executors: readonly string[] = Array.isArray(row.executors)
        ? row.executors.map(String)
        : [];
      if (
        executors.some(
          (purpose) =>
            !(purpose === "runtime" || purpose === "sealer" || purpose === "module") ||
            manifest === undefined ||
            !manifestAllowsExecute(manifest, purpose),
        )
      ) {
        problems.push({ kind: "function-execute-unexpected", function: name });
      }
    }
    if (row.recorded === null || row.recorded === undefined) {
      problems.push({ kind: "digest-missing", function: name });
    } else if (row.recorded !== expected.sha256) {
      problems.push({ kind: "digest-changed", function: name });
    }
  }

  const triggers = await session.query(
    `SELECT c.relname AS table_name, t.tgname AS name, t.tgenabled::text AS enabled,
            t.tgfoid::text AS function_oid, t.tgtype::int AS type,
            t.tgconstraint <> 0 AS is_constraint, t.tgdeferrable AS deferrable,
            t.tginitdeferred AS initially_deferred,
            (t.tgnargs = 0 AND t.tgattr::text = '' AND t.tgconstrrelid = 0
              AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL) AS plain,
            CASE WHEN t.tgqual IS NULL THEN NULL
                 ELSE substring(pg_catalog.pg_get_triggerdef(t.oid) FROM ' WHEN \\((.*)\\) EXECUTE FUNCTION ')
            END AS when_clause
       FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      WHERE t.tgrelid = ANY($1::oid[]) AND NOT t.tgisinternal`,
    [relids],
  );
  const found = new Map(
    triggers.rows.map((row) => [`${String(row.table_name)}\u0000${String(row.name)}`, row]),
  );
  const expectedKeys = new Set<string>();
  for (const expected of expectations.triggers) {
    const key = `${expected.table}\u0000${expected.name}`;
    expectedKeys.add(key);
    const trigger = found.get(key);
    const functionOid = functionOids.get(`${expected.functionName}()`);
    if (trigger === undefined) {
      problems.push({ kind: "trigger-missing", trigger: expected.name });
    } else if (functionOid === undefined || trigger.function_oid !== functionOid) {
      problems.push({ kind: "trigger-function-changed", trigger: expected.name });
    } else if (
      Number(trigger.type) !== securityAuditTriggerType(expected) ||
      isTrue(trigger.is_constraint) !== expected.deferred ||
      isTrue(trigger.deferrable) !== expected.deferred ||
      isTrue(trigger.initially_deferred) !== expected.deferred ||
      !isTrue(trigger.plain) ||
      (trigger.when_clause ?? null) !== expected.when
    ) {
      problems.push({ kind: "trigger-definition-changed", trigger: expected.name });
    } else if (trigger.enabled !== "A") {
      problems.push({ kind: "trigger-not-always", trigger: expected.name });
    }
  }
  for (const [key, row] of [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!expectedKeys.has(key)) {
      problems.push({
        kind: "trigger-unexpected",
        table: String(row.table_name),
        trigger: catalogName(row.name),
      });
    }
  }

  const rules = await session.query(
    `SELECT c.relname AS table_name, r.rulename AS name
       FROM pg_catalog.pg_rewrite r
       JOIN pg_catalog.pg_class c ON c.oid = r.ev_class
      WHERE r.ev_class = ANY($1::oid[])
      ORDER BY c.relname, r.rulename`,
    [relids],
  );
  for (const row of rules.rows) {
    problems.push({
      kind: "rule-unexpected",
      table: String(row.table_name),
      rule: catalogName(row.name),
    });
  }

  // A value here at the start of a transaction can only be a default: the writer sets each locally.
  // Inside a transaction that has written records, only database and role defaults are told apart.
  const settings = await session.query(
    `SELECT s.name
       FROM unnest($1::text[]) AS s(name)
      WHERE ($2::boolean AND coalesce(current_setting(s.name, true), '') NOT IN ('', 'off', '[]'))
         OR EXISTS (
              SELECT 1 FROM pg_catalog.pg_db_role_setting d, unnest(d.setconfig) AS c(entry)
               WHERE d.setdatabase IN (0, (SELECT oid FROM pg_catalog.pg_database
                                            WHERE datname = current_database()))
                 AND split_part(c.entry, '=', 1) = s.name)
      ORDER BY s.name`,
    [[...SECURITY_AUDIT_TRANSACTION_SETTINGS], options.sessionSettings !== false],
  );
  for (const row of settings.rows) {
    problems.push({ kind: "setting-default", setting: String(row.name) });
  }

  return Object.freeze({
    ok: problems.length === 0,
    triggersChecked: expectations.triggers.length,
    functionsChecked: expectations.functions.length,
    tablesChecked: protectedTables.length,
    problems: Object.freeze(problems),
  });
}
