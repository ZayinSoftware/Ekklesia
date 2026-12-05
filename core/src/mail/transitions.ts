import {
  appendSecurityAuditRecordWith,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { MailProviderConfig } from "./config.js";
import {
  type MailChangeKind,
  type MailDatabaseIdentity,
  type MailDocument,
  MailDocumentError,
  type MailPendingChange,
  type MailSettings,
  mailSettingsConfig,
  newMailRevision,
  parseMailDocument,
  parseMailPendingChange,
  serializeMailDocument,
  serializeMailPendingChange,
  validateMailSettings,
} from "./document.js";
import {
  inspectMailDirectory,
  MAIL_DOCUMENT_FILE,
  MAIL_NEXT_FILE,
  MAIL_PENDING_FILE,
  type MailDirectoryFaultCode,
  MailDirectoryError,
  readMailFile,
  removeMailFile,
  syncMailDirectory,
  writeMailFile,
} from "./directory.js";

/**
 * Dashboard mail's transition protocol (ADR 0107, D3): the one way a Dashboard mail configuration is
 * changed, cleared, recovered, and judged fit to send.
 *
 * A configuration is usable only when its change has a committed intent record, a committed
 * "applied" result, and nothing is pending. The database can only allow or refuse that use: the
 * relay, port, credentials and sender come from the file alone, so no database write can choose them.
 *
 * A change, under one exclusive lock in this process (the API is the only writer; several API
 * processes sharing the directory are unsupported for mail, ADR 0107):
 *
 * 1. check the revision; 2. stage `mail.json.pending`; 3. append the intent, save its transaction id
 * and the database's identity into the pending file, then COMMIT; 4. settle: a clean COMMIT, or
 * reconciliation; 5. apply the document (or remove it, for a clear); 6. append the result; 7. remove
 * the pending file.
 *
 * Only the audit record proves a commit. `pg_xact_status()` is supporting evidence: it may prove an
 * abort or ask for a wait, and is asked only when the database's identity still matches the one the
 * pending file saved. An outcome that stays ambiguous leaves Dashboard mail off until the owner
 * discards the change. Every record is keyed by the change's id, so running reconciliation twice, or
 * after an interrupted run, never writes a second or contradictory result.
 */

/** The database, as the store needs it: a pool it can take a dedicated client from. */
export interface MailTransitionClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  release(destroy?: boolean | Error): void;
}

export interface MailTransitionPool {
  connect(): Promise<MailTransitionClient>;
}

/** The boundaries a test may stop at, to prove a crash at each is recovered. */
export type MailTransitionStep =
  | "staged"
  | "intent-inserted"
  | "intent-xid-saved"
  | "intent-committed"
  | "applied"
  | "result-inserted"
  | "result-committed"
  | "resolving";

export interface MailTransitionHooks {
  /** Called at each boundary. A throw there is treated like the failure that step can have. */
  readonly at?: (step: MailTransitionStep) => void | Promise<void>;
}

export type DashboardMailStoreErrorCode =
  | "MAIL_DIRECTORY_NOT_READY"
  | "MAIL_CHANGE_PENDING"
  | "MAIL_REVISION_STALE"
  | "MAIL_NOTHING_TO_CLEAR"
  | "MAIL_PASSWORD_MISSING"
  | "MAIL_CHANGE_UNRESOLVED"
  | "MAIL_CHANGE_NOT_FOUND"
  | "MAIL_AUDIT_UNAVAILABLE"
  | "MAIL_AUDIT_NOT_DURABLE"
  | "MAIL_WRITE_FAILED";

const storeMessages: Readonly<Record<DashboardMailStoreErrorCode, string>> = Object.freeze({
  MAIL_AUDIT_NOT_DURABLE:
    "The database does not make commits durable (fsync is off), so mail settings can't be changed or tested.",
  MAIL_AUDIT_UNAVAILABLE: "The change could not be recorded, so nothing was changed.",
  MAIL_CHANGE_NOT_FOUND: "There is no such pending mail change.",
  MAIL_CHANGE_PENDING: "Another mail change is still pending.",
  MAIL_CHANGE_UNRESOLVED:
    "The mail change could not be confirmed, so Dashboard mail is off until it is resolved.",
  MAIL_DIRECTORY_NOT_READY: "The mail directory is not set up.",
  MAIL_NOTHING_TO_CLEAR: "There are no mail settings to remove.",
  MAIL_PASSWORD_MISSING: "There is no saved password to keep.",
  MAIL_REVISION_STALE: "The mail settings changed since they were read.",
  MAIL_WRITE_FAILED: "The mail settings could not be saved, so nothing was changed.",
});

/** A fixed code and message. Never a value from the settings, a path, or a database error. */
export class DashboardMailStoreError extends Error {
  readonly code: DashboardMailStoreErrorCode;

  constructor(code: DashboardMailStoreErrorCode) {
    super(storeMessages[code]);
    this.name = "DashboardMailStoreError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** Why Dashboard mail can't send right now. */
export type DashboardMailBlock =
  | "not-set-up"
  | "fault"
  | "not-configured"
  | "pending"
  | "invalid"
  | "unconfirmed"
  | "database-unavailable";

export type DashboardMailAuthorization =
  | { readonly usable: true; readonly revision: string; readonly config: MailProviderConfig }
  | {
      readonly usable: false;
      readonly reason: DashboardMailBlock;
      readonly fault?: MailDirectoryFaultCode;
    };

/** What Settings and Doctor show: never the password, only whether one is set. */
export interface DashboardMailSettingsView {
  readonly host: string;
  readonly port: number;
  readonly security: MailSettings["security"];
  readonly username?: string;
  readonly passwordSet: boolean;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly heloName?: string;
}

export type DashboardMailPendingState =
  /** This process is carrying it through right now. */
  | "in-progress"
  /** Reconciliation is waiting on PostgreSQL or the database. */
  | "waiting"
  /** The outcome is ambiguous, or the files disagree with the records: the owner may discard it. */
  | "unresolved"
  /** This process hasn't examined it: a reader such as Doctor, beside the API that carries it. */
  | "unexamined"
  /** The pending file itself can't be read. */
  | "unreadable";

export interface DashboardMailState {
  readonly status: DashboardMailBlock | "ready";
  /** The document's revision, or `null` when there is none (or it can't be read). */
  readonly revision: string | null;
  readonly settings?: DashboardMailSettingsView;
  readonly fault?: MailDirectoryFaultCode;
  readonly pending?: {
    readonly changeId: string | null;
    readonly state: DashboardMailPendingState;
  };
  /** When `.mail.json.next` was last written, if it exists: a write in progress, or a leftover the
   * API removes at its next start (D2). */
  readonly temporaryFileModifiedAtMs?: number;
}

export interface MailChangeActor {
  /** The owner's Account id. */
  readonly accountId: string;
  readonly context?: SecurityAuditRequestContext;
}

/** A requested change. `settings: null` clears the configuration. */
export interface MailChangeRequest {
  /** The revision the caller read, or `null` when it read none. */
  readonly expectedRevision: string | null;
  readonly settings: Omit<MailSettings, "password"> | null;
  /** Keep the saved password, set a new one, or clear it. Ignored for a clear. */
  readonly password: { readonly keep: true } | { readonly set: string } | { readonly clear: true };
  readonly actor: MailChangeActor;
}

export type MailChangeResult =
  | { readonly status: "applied"; readonly revision: string | null }
  /** Recorded as never having happened: nothing changed. */
  | { readonly status: "abandoned" };

export interface DashboardMailStore {
  /** The state, for Settings and Doctor. Reads only. */
  describe(): Promise<DashboardMailState>;
  /** The send gate: the configuration to send with, or why there is none. Reads only, caches nothing. */
  authorize(): Promise<DashboardMailAuthorization>;
  /** Steps 1 to 7. Throws `DashboardMailStoreError` with nothing changed, or when the outcome is
   * unresolved (`MAIL_CHANGE_UNRESOLVED`), in which case Dashboard mail stays off. */
  change(request: MailChangeRequest): Promise<MailChangeResult>;
  /** The owner's recovery control for an unresolved change. */
  discard(input: {
    readonly changeId: string | null;
    readonly actor: MailChangeActor;
  }): Promise<void>;
  /** Startup: refuses unsafe files, removes this process's own leftover temporary file (D2), and
   * reconciles anything pending. Throws only `MailDirectoryError`, for an unsafe directory. */
  start(): Promise<DashboardMailState>;
  /** Runs reconciliation now. Never throws. */
  reconcile(): Promise<DashboardMailState>;
  /** Stops the retry timer. */
  stop(): void;
}

export interface DashboardMailStoreOptions {
  readonly directory: string;
  readonly pool: MailTransitionPool;
  readonly uid?: number;
  readonly hooks?: MailTransitionHooks;
  /** How long a send waits for this process's own transition before failing closed (default 5 s). */
  readonly transitionWaitMs?: number;
  /** First retry delay while something is pending (default 5 s), doubling to `retryMaxMs`. */
  readonly retryInitialMs?: number;
  readonly retryMaxMs?: number;
}

// ---------------------------------------------------------------------------------------------
// The lock
// ---------------------------------------------------------------------------------------------

function createLock() {
  let tail: Promise<void> = Promise.resolve();
  let holders = 0;
  const idleWaiters = new Set<() => void>();
  return {
    get busy() {
      return holders > 0;
    },
    async run<T>(work: () => Promise<T>): Promise<T> {
      holders += 1;
      const previous = tail;
      let release: () => void = () => undefined;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        await previous;
        return await work();
      } finally {
        holders -= 1;
        release();
        if (holders === 0) {
          for (const waiter of idleWaiters) {
            waiter();
          }
          idleWaiters.clear();
        }
      }
    },
    /** Resolves `true` once nothing holds the lock, or `false` after `timeoutMs`. */
    waitIdle(timeoutMs: number): Promise<boolean> {
      if (holders === 0) {
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          idleWaiters.delete(done);
          resolve(false);
        }, timeoutMs);
        idleWaiters.add(done);
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The records
// ---------------------------------------------------------------------------------------------

const INTENT = "settings.mail.update";
const RESULT = "settings.mail.update.result";
const intentKey = (changeId: string) => `${INTENT}:${changeId}`;
const resultKey = (changeId: string) => `${RESULT}:${changeId}`;

interface RecordedResult {
  readonly id: string;
  readonly applied: boolean;
}

interface Recorded {
  readonly intent?: { readonly id: string; readonly kind: string };
  readonly result?: RecordedResult;
}

/** One change's records, by their idempotency keys, through the audit's unique index. */
async function lookupRecords(client: MailTransitionClient, changeId: string): Promise<Recorded> {
  const { rows } = await client.query(
    `SELECT id::text AS id, action, outcome, metadata ->> 'kind' AS kind
       FROM ekklesia_core_security_audit
      WHERE source = 'core' AND coalesce(module_id, '') = ''
        AND idempotency_key = ANY($1::text[])`,
    [[intentKey(changeId), resultKey(changeId)]],
  );
  let intent: Recorded["intent"];
  let result: Recorded["result"];
  for (const row of rows) {
    if (row.action === INTENT && typeof row.id === "string") {
      intent = { id: row.id, kind: String(row.kind) };
    } else if (row.action === RESULT && typeof row.id === "string") {
      result = { applied: row.outcome === "succeeded", id: row.id };
    }
  }
  return {
    ...(intent === undefined ? {} : { intent }),
    ...(result === undefined ? {} : { result }),
  };
}

/** The newest applied change in this database, and whether its intent exists: the gate's evidence. */
async function newestAppliedChange(
  client: MailTransitionClient,
): Promise<{ readonly changeId: string; readonly kind: string } | undefined> {
  const { rows } = await client.query(
    `SELECT r.metadata ->> 'changeId' AS change_id, r.metadata ->> 'kind' AS kind,
            EXISTS (
              SELECT 1 FROM ekklesia_core_security_audit AS i
               WHERE i.source = 'core' AND coalesce(i.module_id, '') = ''
                 AND i.idempotency_key = 'settings.mail.update:' || (r.metadata ->> 'changeId')
                 AND i.action = 'settings.mail.update'
                 AND i.metadata ->> 'changeId' = r.metadata ->> 'changeId'
            ) AS intended
       FROM ekklesia_core_security_audit AS r
      WHERE r.source = 'core' AND r.action = 'settings.mail.update.result'
        AND r.outcome = 'succeeded'
      ORDER BY r.position DESC
      LIMIT 1`,
  );
  const row = rows[0];
  if (row === undefined || row.intended !== true || typeof row.change_id !== "string") {
    return undefined;
  }
  return { changeId: row.change_id, kind: String(row.kind) };
}

const IDENTITY_SQL = `SELECT (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
        (SELECT timeline_id FROM pg_control_checkpoint()) AS timeline,
        (SELECT oid FROM pg_database WHERE datname = current_database())::bigint AS database_oid`;

function identityFrom(row: Record<string, unknown> | undefined): MailDatabaseIdentity | undefined {
  if (row === undefined) {
    return undefined;
  }
  const systemIdentifier = row.system_identifier;
  const timeline = Number(row.timeline);
  const databaseOid = Number(row.database_oid);
  if (
    typeof systemIdentifier !== "string" ||
    !Number.isSafeInteger(timeline) ||
    !Number.isSafeInteger(databaseOid)
  ) {
    return undefined;
  }
  return { databaseOid, systemIdentifier, timeline };
}

function sameIdentity(left: MailDatabaseIdentity, right: MailDatabaseIdentity): boolean {
  return (
    left.systemIdentifier === right.systemIdentifier &&
    left.timeline === right.timeline &&
    left.databaseOid === right.databaseOid
  );
}

// ---------------------------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------------------------

function view(settings: MailSettings): DashboardMailSettingsView {
  return Object.freeze({
    fromAddress: settings.fromAddress,
    host: settings.host,
    passwordSet: settings.password !== undefined,
    port: settings.port,
    security: settings.security,
    ...(settings.username === undefined ? {} : { username: settings.username }),
    ...(settings.fromName === undefined ? {} : { fromName: settings.fromName }),
    ...(settings.heloName === undefined ? {} : { heloName: settings.heloName }),
  });
}

type DocumentRead =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | { readonly kind: "present"; readonly document: MailDocument };

type PendingRead =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | { readonly kind: "present"; readonly change: MailPendingChange };

/**
 * Appends one mail record in its own durable transaction (ADR 0107 §3): the one mechanism every mail
 * record uses, the settings' intents and results and the test message's attempt and result alike.
 *
 * - The commit is synchronous whatever the session's default (`SET LOCAL synchronous_commit TO on`).
 * - PostgreSQL with `fsync` off can't make any commit durable, so it is refused before anything is
 *   appended: `DashboardMailStoreError("MAIL_AUDIT_NOT_DURABLE")`.
 * - `beforeCommit` runs after the append and before COMMIT is sent, inside the transaction. Any
 *   failure at or after COMMIT is unclear; the caller settles it from the records.
 */
export async function appendMailRecordDurably(
  pool: MailTransitionPool,
  input: Parameters<typeof appendSecurityAuditRecordWith>[1],
  hooks: {
    readonly afterInsert?: () => void | Promise<void>;
    readonly beforeCommit?: (client: MailTransitionClient) => Promise<void>;
    readonly afterCommit?: () => void | Promise<void>;
  } = {},
): Promise<string> {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL synchronous_commit TO on");
    const { rows } = await client.query("SELECT current_setting('fsync') AS fsync");
    if (rows[0]?.fsync !== "on") {
      throw new DashboardMailStoreError("MAIL_AUDIT_NOT_DURABLE");
    }
    const id = await appendSecurityAuditRecordWith(client, input);
    await hooks.afterInsert?.();
    await hooks.beforeCommit?.(client);
    await client.query("COMMIT");
    await hooks.afterCommit?.();
    return id;
  } catch (error) {
    destroy = true;
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release(destroy);
  }
}

/** Where reconciliation left a pending change. */
type Settlement = "resolved" | "applied" | "abandoned" | "waiting" | "unresolved" | "unreadable";

export function createDashboardMailStore(options: DashboardMailStoreOptions): DashboardMailStore {
  const { directory, pool } = options;
  const uidOption = options.uid === undefined ? {} : { uid: options.uid };
  const lock = createLock();
  const at = async (step: MailTransitionStep) => {
    await options.hooks?.at?.(step);
  };
  const retryInitialMs = options.retryInitialMs ?? 5_000;
  const retryMaxMs = options.retryMaxMs ?? 300_000;
  let retryTimer: NodeJS.Timeout | undefined;
  let retryDelay = retryInitialMs;
  let stopped = false;
  /** The pending change reconciliation last left unresolved, so `describe()` can say so. */
  let unresolvedChangeId: string | undefined;

  async function readDocument(): Promise<DocumentRead> {
    const text = await readMailFile(directory, MAIL_DOCUMENT_FILE, uidOption);
    if (text === undefined) {
      return { kind: "absent" };
    }
    try {
      return { document: parseMailDocument(text), kind: "present" };
    } catch (error) {
      if (error instanceof MailDocumentError) {
        return { kind: "invalid" };
      }
      throw error;
    }
  }

  async function readPending(): Promise<PendingRead> {
    const text = await readMailFile(directory, MAIL_PENDING_FILE, uidOption);
    if (text === undefined) {
      return { kind: "absent" };
    }
    try {
      return { change: parseMailPendingChange(text), kind: "present" };
    } catch (error) {
      if (error instanceof MailDocumentError) {
        return { kind: "invalid" };
      }
      throw error;
    }
  }

  async function withClient<T>(work: (client: MailTransitionClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let broken = false;
    try {
      return await work(client);
    } catch (error) {
      broken = true;
      throw error;
    } finally {
      client.release(broken);
    }
  }

  /** One of this store's records, through the shared durable append, with the crash-test steps. */
  async function appendDurably(
    input: Parameters<typeof appendSecurityAuditRecordWith>[1],
    steps: {
      readonly afterInsert: MailTransitionStep;
      readonly afterCommit: MailTransitionStep;
      readonly beforeCommit?: (client: MailTransitionClient) => Promise<void>;
    },
  ): Promise<string> {
    return await appendMailRecordDurably(pool, input, {
      afterCommit: () => at(steps.afterCommit),
      afterInsert: () => at(steps.afterInsert),
      ...(steps.beforeCommit === undefined ? {} : { beforeCommit: steps.beforeCommit }),
    });
  }

  function intentRecord(
    change: MailPendingChange,
    previous: MailSettings | undefined,
    password: "set" | "cleared" | "unchanged",
    actor: MailChangeActor,
  ) {
    const target = change.target;
    const differs = <K extends keyof MailSettings>(key: K) =>
      target === null ? previous?.[key] !== undefined : previous?.[key] !== target[key];
    return {
      action: "settings.mail.update" as const,
      actor: { id: actor.accountId, kind: "account" as const },
      idempotencyKey: intentKey(change.changeId),
      metadata: {
        changeId: change.changeId,
        fromRevision: change.fromRevision ?? "none",
        greetingChanged: differs("heloName"),
        kind: change.kind,
        password,
        portChanged: differs("port"),
        relayChanged: differs("host"),
        securityChanged: differs("security"),
        senderChanged: differs("fromAddress"),
        senderNameChanged: differs("fromName"),
        usernameChanged: differs("username"),
      },
      ...securityAuditContextFields(actor.context),
    };
  }

  /** Appends the change's result, or finds the one already recorded, and returns what stands. */
  async function recordResult(
    change: MailPendingChange,
    outcome: { readonly applied: true } | { readonly applied: false; readonly reason: string },
    actor: MailChangeActor | undefined,
    causedBy: string | undefined,
  ): Promise<RecordedResult> {
    try {
      await appendDurably(
        {
          action: "settings.mail.update.result",
          actor:
            actor === undefined
              ? { kind: "system" }
              : { id: actor.accountId, kind: "account" as const },
          idempotencyKey: resultKey(change.changeId),
          metadata: { changeId: change.changeId, kind: change.kind },
          ...(outcome.applied ? {} : { outcome: "failed" as const, reasonCode: outcome.reason }),
          ...(causedBy === undefined ? {} : { causedBy }),
          ...securityAuditContextFields(actor?.context),
        },
        { afterCommit: "result-committed", afterInsert: "result-inserted" },
      );
    } catch {
      // Unclear or failed: the records decide, below.
    }
    // The key holds one result per change: whatever is recorded now is the outcome, even if it isn't
    // the one just attempted.
    const recorded = await withClient((client) => lookupRecords(client, change.changeId));
    if (recorded.result === undefined) {
      throw new DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE");
    }
    return recorded.result;
  }

  async function resolvePending(): Promise<void> {
    await at("resolving");
    await removeMailFile(directory, MAIL_PENDING_FILE, uidOption);
  }

  async function applyTarget(change: MailPendingChange): Promise<void> {
    if (change.target === null) {
      await removeMailFile(directory, MAIL_DOCUMENT_FILE, uidOption);
    } else {
      await writeMailFile(
        directory,
        MAIL_DOCUMENT_FILE,
        serializeMailDocument({ revision: change.changeId, settings: change.target }),
      );
    }
    await syncMailDirectory(directory);
    await at("applied");
  }

  /** Whether the document stands at the change's target, or at the revision it replaces. */
  function position(change: MailPendingChange, document: DocumentRead): "old" | "target" | "other" {
    const revision = document.kind === "present" ? document.document.revision : null;
    const atTarget =
      change.kind === "clear" ? document.kind === "absent" : revision === change.changeId;
    if (atTarget) {
      return "target";
    }
    const atOld =
      change.fromRevision === null
        ? document.kind === "absent" || document.kind === "invalid"
        : revision === change.fromRevision;
    return atOld ? "old" : "other";
  }

  /**
   * Reconciliation of the pending change, under the lock. Returns where it left it. Every write it
   * makes is keyed by the change's id, so a second run, or one after an interrupted run, finds what
   * the first recorded and follows it.
   */
  async function settle(actor?: MailChangeActor): Promise<Settlement> {
    const outcome = await examine(actor);
    if (outcome === "unresolved") {
      const pending = await readPending().catch(() => undefined);
      unresolvedChangeId = pending?.kind === "present" ? pending.change.changeId : undefined;
    }
    return outcome;
  }

  async function examine(actor?: MailChangeActor): Promise<Settlement> {
    const pending = await readPending();
    if (pending.kind === "absent") {
      return "resolved";
    }
    if (pending.kind === "invalid") {
      return "unreadable";
    }
    const change = pending.change;
    let recorded: Recorded;
    try {
      recorded = await withClient((client) => lookupRecords(client, change.changeId));
    } catch {
      return "waiting";
    }

    // A result is recorded: it is the outcome, and the pending file's work is done. The gate then
    // judges mail.json against the newest applied change, as always.
    if (recorded.result !== undefined) {
      await resolvePending();
      return recorded.result.applied ? "applied" : "abandoned";
    }

    const document = await readDocument();
    const where = position(change, document);

    if (recorded.intent !== undefined) {
      if (where === "other") {
        return "unresolved";
      }
      if (where === "old") {
        await applyTarget(change);
      }
      const result = await recordResult(change, { applied: true }, actor, recorded.intent.id);
      await resolvePending();
      return result.applied ? "applied" : "abandoned";
    }

    // No intent is recorded. Abandon only on proof it can never commit.
    if (where === "target") {
      return "unresolved";
    }
    let provenNotCommitted = change.intentXid === undefined;
    if (!provenNotCommitted) {
      let status: string | null | undefined;
      try {
        status = await withClient(async (client) => {
          const current = identityFrom((await client.query(IDENTITY_SQL)).rows[0]);
          if (
            change.database === undefined ||
            current === undefined ||
            !sameIdentity(change.database, current)
          ) {
            return undefined;
          }
          try {
            const { rows } = await client.query("SELECT pg_xact_status($1::xid8) AS status", [
              change.intentXid,
            ]);
            return (rows[0]?.status as string | null | undefined) ?? null;
          } catch {
            // "In the future": this cluster never issued that id, so it says nothing either way.
            return undefined;
          }
        });
      } catch {
        return "waiting";
      }
      if (status === "in progress") {
        return "waiting";
      }
      if (status === "committed") {
        // Committed per PostgreSQL, so the record should be visible now. Only the record proves it.
        const again = await withClient((client) => lookupRecords(client, change.changeId)).catch(
          () => undefined,
        );
        if (again?.intent !== undefined) {
          return examine(actor);
        }
        return "unresolved";
      }
      provenNotCommitted = status === "aborted";
    }
    if (!provenNotCommitted) {
      return "unresolved";
    }
    try {
      await recordResult(
        change,
        { applied: false, reason: "intent-not-committed" },
        actor,
        undefined,
      );
    } catch {
      return "waiting";
    }
    await resolvePending();
    return "abandoned";
  }

  function scheduleRetry(): void {
    if (stopped || retryTimer !== undefined) {
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void reconcileNow();
    }, retryDelay);
    retryTimer.unref?.();
    retryDelay = Math.min(retryDelay * 2, retryMaxMs);
  }

  async function reconcileNow(): Promise<DashboardMailState> {
    try {
      const outcome = await lock.run(() => settle());
      if (outcome === "waiting") {
        scheduleRetry();
      } else if (outcome !== "unresolved" && outcome !== "unreadable") {
        retryDelay = retryInitialMs;
      }
    } catch {
      scheduleRetry();
    }
    return describe();
  }

  async function describe(): Promise<DashboardMailState> {
    const inspection = await inspectMailDirectory(directory, uidOption);
    if (inspection.kind === "uninitialized") {
      return { revision: null, status: "not-set-up" };
    }
    if (inspection.kind === "fault") {
      return { fault: inspection.code, revision: null, status: "fault" };
    }
    let document: DocumentRead;
    let pending: PendingRead;
    try {
      document = await readDocument();
      pending = await readPending();
    } catch (error) {
      if (error instanceof MailDirectoryError) {
        return { fault: error.code, revision: null, status: "fault" };
      }
      throw error;
    }
    const revision = document.kind === "present" ? document.document.revision : null;
    const settings = document.kind === "present" ? view(document.document.settings) : undefined;
    const base = {
      revision,
      ...(settings === undefined ? {} : { settings }),
      ...(inspection.nextModifiedAtMs === undefined
        ? {}
        : { temporaryFileModifiedAtMs: inspection.nextModifiedAtMs }),
    };
    if (pending.kind !== "absent") {
      const state: DashboardMailPendingState =
        pending.kind === "invalid"
          ? "unreadable"
          : lock.busy
            ? "in-progress"
            : retryTimer !== undefined
              ? "waiting"
              : unresolvedChangeId === pending.change.changeId
                ? "unresolved"
                : "unexamined";
      return {
        ...base,
        pending: {
          changeId: pending.kind === "present" ? pending.change.changeId : null,
          state,
        },
        status: "pending",
      };
    }
    if (document.kind === "absent") {
      return { ...base, status: "not-configured" };
    }
    if (document.kind === "invalid") {
      return { ...base, status: "invalid" };
    }
    let newest: Awaited<ReturnType<typeof newestAppliedChange>>;
    try {
      newest = await withClient(newestAppliedChange);
    } catch {
      return { ...base, status: "database-unavailable" };
    }
    const confirmed =
      newest !== undefined && newest.kind !== "clear" && newest.changeId === revision;
    return { ...base, status: confirmed ? "ready" : "unconfirmed" };
  }

  async function authorize(): Promise<DashboardMailAuthorization> {
    // A send waits briefly for this process's own transition, then fails closed.
    if (!(await lock.waitIdle(options.transitionWaitMs ?? 5_000))) {
      return { reason: "pending", usable: false };
    }
    const inspection = await inspectMailDirectory(directory, uidOption);
    if (inspection.kind === "uninitialized") {
      return { reason: "not-set-up", usable: false };
    }
    if (inspection.kind === "fault") {
      return { fault: inspection.code, reason: "fault", usable: false };
    }
    if (inspection.entries[MAIL_PENDING_FILE]) {
      return { reason: "pending", usable: false };
    }
    let document: DocumentRead;
    try {
      document = await readDocument();
    } catch (error) {
      if (error instanceof MailDirectoryError) {
        return { fault: error.code, reason: "fault", usable: false };
      }
      throw error;
    }
    if (document.kind === "absent") {
      return { reason: "not-configured", usable: false };
    }
    if (document.kind === "invalid") {
      return { reason: "invalid", usable: false };
    }
    let newest: Awaited<ReturnType<typeof newestAppliedChange>>;
    try {
      newest = await withClient(newestAppliedChange);
    } catch {
      return { reason: "database-unavailable", usable: false };
    }
    if (
      newest === undefined ||
      newest.kind === "clear" ||
      newest.changeId !== document.document.revision
    ) {
      return { reason: "unconfirmed", usable: false };
    }
    // A change may have been staged, or even completed, while the database answered: look once
    // more. A completed change rewrote or removed the document, so its revision must still match.
    const after = await inspectMailDirectory(directory, uidOption);
    if (after.kind !== "ready" || after.entries[MAIL_PENDING_FILE]) {
      return { reason: "pending", usable: false };
    }
    const reread = await readDocument().catch(() => undefined);
    if (reread?.kind !== "present" || reread.document.revision !== document.document.revision) {
      return { reason: "pending", usable: false };
    }
    return {
      config: mailSettingsConfig(document.document.settings),
      revision: document.document.revision,
      usable: true,
    };
  }

  async function change(request: MailChangeRequest): Promise<MailChangeResult> {
    return lock.run(async () => {
      const inspection = await inspectMailDirectory(directory, uidOption);
      if (inspection.kind === "fault") {
        throw new MailDirectoryError(inspection.code);
      }
      if (inspection.kind === "uninitialized") {
        throw new DashboardMailStoreError("MAIL_DIRECTORY_NOT_READY");
      }
      if (inspection.entries[MAIL_PENDING_FILE]) {
        throw new DashboardMailStoreError("MAIL_CHANGE_PENDING");
      }
      // A leftover temporary file can only be this process's own, from a failed write: the lock
      // holds every writer, and a write removes its own on failure. Removed after its checks (D2).
      if (inspection.entries[MAIL_NEXT_FILE]) {
        await removeMailFile(directory, MAIL_NEXT_FILE, uidOption);
      }
      const document = await readDocument();
      const current = document.kind === "present" ? document.document : undefined;
      if (request.expectedRevision !== (current?.revision ?? null)) {
        throw new DashboardMailStoreError("MAIL_REVISION_STALE");
      }

      let target: MailSettings | null;
      let password: "set" | "cleared" | "unchanged";
      if (request.settings === null) {
        if (document.kind === "absent") {
          throw new DashboardMailStoreError("MAIL_NOTHING_TO_CLEAR");
        }
        target = null;
        password = current?.settings.password === undefined ? "unchanged" : "cleared";
      } else {
        let nextPassword: string | undefined;
        if ("keep" in request.password) {
          nextPassword = current?.settings.password;
          password = "unchanged";
        } else if ("set" in request.password) {
          nextPassword = request.password.set;
          password = "set";
        } else {
          nextPassword = undefined;
          password = current?.settings.password === undefined ? "unchanged" : "cleared";
        }
        target = validateMailSettings({
          ...request.settings,
          password: nextPassword,
        });
        if (target.username !== undefined && target.password === undefined) {
          throw new DashboardMailStoreError("MAIL_PASSWORD_MISSING");
        }
      }

      let kind: MailChangeKind;
      if (target === null) {
        kind = "clear";
      } else if (current === undefined) {
        kind = "configure";
      } else {
        // A document that isn't the newest applied change is saved as a confirmation of it.
        const newest = await withClient(newestAppliedChange).catch(() => {
          throw new DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE");
        });
        kind =
          newest !== undefined && newest.kind !== "clear" && newest.changeId === current.revision
            ? "update"
            : "confirm";
      }

      let staged: MailPendingChange = {
        changeId: newMailRevision(),
        fromRevision: current?.revision ?? null,
        kind,
        target,
      };

      // 2. Stage. From here Dashboard mail is off.
      try {
        await writeMailFile(directory, MAIL_PENDING_FILE, serializeMailPendingChange(staged));
      } catch {
        // If the rename landed before the failure, the staged change has no intent and no
        // transaction id: reconciliation records it abandoned.
        await settle(request.actor).catch(() => scheduleRetry());
        throw new DashboardMailStoreError("MAIL_WRITE_FAILED");
      }
      await at("staged");

      // 3. Intent: appended, its transaction id and the database's identity saved, then COMMIT.
      let intentId: string | undefined;
      try {
        intentId = await appendDurably(
          intentRecord(staged, current?.settings, password, request.actor),
          {
            afterCommit: "intent-committed",
            afterInsert: "intent-inserted",
            beforeCommit: async (client) => {
              const { rows } = await client.query("SELECT pg_current_xact_id()::text AS xid");
              const xid = rows[0]?.xid;
              let identity: MailDatabaseIdentity | undefined;
              await client.query("SAVEPOINT ekklesia_mail_identity");
              try {
                identity = identityFrom((await client.query(IDENTITY_SQL)).rows[0]);
                await client.query("RELEASE SAVEPOINT ekklesia_mail_identity");
              } catch {
                await client.query("ROLLBACK TO SAVEPOINT ekklesia_mail_identity");
              }
              if (typeof xid !== "string") {
                throw new DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE");
              }
              staged = {
                ...staged,
                intentXid: xid,
                ...(identity === undefined ? {} : { database: identity }),
              };
              await writeMailFile(directory, MAIL_PENDING_FILE, serializeMailPendingChange(staged));
              await at("intent-xid-saved");
            },
          },
        );
      } catch (error) {
        if (error instanceof DashboardMailStoreError && error.code === "MAIL_AUDIT_NOT_DURABLE") {
          // Refused before anything was appended or any transaction id saved: provably nothing
          // happened, and nothing durable could record that, so the staged file is simply removed.
          await resolvePending().catch(() => scheduleRetry());
          throw error;
        }
      }
      const committedCleanly = intentId !== undefined;

      // 4. Settle. A clean COMMIT settles it; anything else, reconciliation decides.
      if (committedCleanly) {
        try {
          await applyTarget(staged);
          const result = await recordResult(staged, { applied: true }, request.actor, intentId);
          await resolvePending();
          retryDelay = retryInitialMs;
          if (!result.applied) {
            return { status: "abandoned" };
          }
          return { revision: staged.target === null ? null : staged.changeId, status: "applied" };
        } catch {
          // Fall through to reconciliation, which finishes whatever is provable.
        }
      }
      let outcome: Settlement;
      try {
        outcome = await settle(request.actor);
      } catch {
        outcome = "waiting";
      }
      if (outcome === "applied") {
        return { revision: staged.target === null ? null : staged.changeId, status: "applied" };
      }
      if (outcome === "abandoned" || outcome === "resolved") {
        if (!committedCleanly) {
          throw new DashboardMailStoreError("MAIL_AUDIT_UNAVAILABLE");
        }
        return { status: "abandoned" };
      }
      if (outcome === "waiting") {
        scheduleRetry();
      }
      throw new DashboardMailStoreError("MAIL_CHANGE_UNRESOLVED");
    });
  }

  async function discard(input: {
    readonly changeId: string | null;
    readonly actor: MailChangeActor;
  }): Promise<void> {
    await lock.run(async () => {
      const pending = await readPending();
      if (pending.kind === "absent") {
        throw new DashboardMailStoreError("MAIL_CHANGE_NOT_FOUND");
      }
      if (pending.kind === "invalid") {
        if (input.changeId !== null) {
          throw new DashboardMailStoreError("MAIL_CHANGE_NOT_FOUND");
        }
        // Nothing in it can be named or authorized. Removing it lets the gate judge mail.json.
        await resolvePending();
        return;
      }
      if (pending.change.changeId !== input.changeId) {
        throw new DashboardMailStoreError("MAIL_CHANGE_NOT_FOUND");
      }
      // Whatever is recorded first stands. A discarded change can never authorize anything, and an
      // applied one already did: either way the pending file's work is over.
      await recordResult(
        pending.change,
        { applied: false, reason: "discarded" },
        input.actor,
        undefined,
      );
      await resolvePending();
    });
  }

  async function start(): Promise<DashboardMailState> {
    const inspection = await inspectMailDirectory(directory, uidOption);
    if (inspection.kind === "fault") {
      throw new MailDirectoryError(inspection.code);
    }
    if (inspection.kind === "ready") {
      // D2: this process's own leftover temporary file, after its checks, and nothing else.
      if (inspection.entries[MAIL_NEXT_FILE]) {
        await removeMailFile(directory, MAIL_NEXT_FILE, uidOption);
      }
      if (inspection.entries[MAIL_PENDING_FILE]) {
        return reconcileNow();
      }
    }
    return describe();
  }

  function stop(): void {
    stopped = true;
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  return Object.freeze({
    authorize,
    change,
    describe,
    discard,
    reconcile: reconcileNow,
    start,
    stop,
  });
}
