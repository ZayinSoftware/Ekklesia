import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  EMPTY_MODULE_SECRET_SOURCE,
  isClassifiedManifest,
  type ModuleSecretSource,
  moduleIdSchema,
} from "@ekklesia/contracts";
import { createAccountDirectory, createAccountStore } from "@ekklesia/core/account";
import {
  appendSecurityAuditRecord,
  type SecurityAuditBoundaryRecorder,
  type SecurityAuditRecordInput,
} from "@ekklesia/core/audit";
import {
  createAccessInspection,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createDelegationAuthority,
  createModuleRelationshipGrants,
  createPermissionCatalog,
  createPermissionReview,
  createRelationshipGrantWriter,
  createRoleStore,
  startPermissionRecordReconciliation,
} from "@ekklesia/core/authorization";
import { createBackupRequests } from "@ekklesia/core/backup";
import { createDashboardStore } from "@ekklesia/core/dashboard";
import { createDeviceStore, createRoomStore, type RoomStore } from "@ekklesia/core/devices";
import { DatabaseRoleError } from "@ekklesia/core/database";
import { buildIdentity, readInstallationReportFile } from "@ekklesia/core/diagnostics";
import { guardLogStream } from "@ekklesia/core/encryption";
import {
  BACKUP_CREDENTIAL_IN_API_MESSAGE,
  type HostEnvironment,
  loadHostConfiguration,
  MIGRATION_CREDENTIAL_IN_API_MESSAGE,
  SEALER_CREDENTIAL_IN_API_MESSAGE,
} from "@ekklesia/core/host";
import {
  createIdentityNotifications,
  createIdentityRuntime,
  createPasswordBreachChecker,
  describePasswordBreachCheckService,
  describePasswordListFailure,
  type IdentityNotificationReporter,
  type IdentityRateLimitOverride,
  isPasswordOf,
  PASSWORD_BREACH_CHECK_OFF,
  type PasswordBreachChecker,
  PasswordBreachCheckSettingError,
  passwordListStatus,
  startIdentityExpirySweep,
  switchOffIdentityTelemetry,
} from "@ekklesia/core/identity";
import { createInstallationStore, readInstallationName } from "@ekklesia/core/installation";
import {
  createDashboardMailStore,
  type DashboardMailStore,
  MailDirectoryError,
  type MailProvider,
  type MailSource,
  mailInternalHosts,
  type ResolvedMailSource,
  resolveMailSource,
} from "@ekklesia/core/mail";
import {
  composeObservedPermissions,
  createModuleConfigurationStore,
  createModuleDoor,
  createModuleHold,
  createModuleLifecycleStore,
  createModuleRequestResults,
  createModuleRequests,
  createModuleUiPublicationRegistry,
  type DiscoveredModule,
  type ModuleConfigurationSettings,
  type ModuleEligibilityResolution,
  ModuleRuntimeError,
  observedModuleState,
  resolveModuleEligibility,
  type StartedModuleRuntime,
  startDiscoveredModuleRuntime,
  startModuleInventoryReconciliation,
} from "@ekklesia/core/modules";
import {
  createPlatformUpdateRequests,
  createPlatformUpdateResults,
  readOpenPlatformUpdates,
} from "@ekklesia/core/platform-update";
import { createSetupOpener } from "@ekklesia/core/setup";
import {
  createModuleStorageLookup,
  createS3StorageProvider,
  type StorageProvider,
} from "@ekklesia/core/storage";
import { type ServerType, serve } from "@hono/node-server";
import type { Hono } from "hono";
import { createApiApp } from "./app.js";
import { passwordCheckDegradedRecord, passwordRefusalRecord } from "./auth-audit.js";
import {
  type ClientAddressResolver,
  createClientAddressResolver,
  wrapFetchWithClientAddress,
} from "./client-address.js";
import { type ApiRuntimeConfig, apiTrustedOrigins, createApiRuntimeConfig } from "./config.js";
import { loadDashboardHostAssets } from "./dashboard-host-assets.js";
import { type ApiDatabaseHandle, createApiDatabase } from "./database.js";
import { withDevicePrincipals } from "./device-principal.js";
import { loadDisplayHostAssets } from "./display-host-assets.js";
import { composeEncryption, encryptionStatusLine } from "./encryption.js";
import { READINESS_DATABASE_TIMEOUT_MS } from "./health-routes.js";
import { drainHttpServer } from "./http-drain.js";
import {
  createModuleRequestAuthorization,
  modulePermissionScopeTypes,
} from "./module-request-authorization.js";
import { composeModuleServices, createModuleInstallation } from "./module-services.js";
import { prepareStartupModuleInventory, readPlatformVersion } from "./platform-permissions.js";
import {
  createScopeDirectoryAccess,
  declaredScopeTypesOf,
  scopeDirectoryModules,
} from "./scope-directory-access.js";

const connectionTimeoutMs = 10_000;
const operationTimeoutMs = 10_000;

export interface NodeServerTimeouts {
  readonly headersTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly keepAliveTimeoutMs: number;
  /**
   * How often Node re-scans open connections for a header/request timeout violation
   * (`http.Server`'s `connectionsCheckingInterval`). This is not merely a performance knob: Node
   * enforces `headersTimeout`/`requestTimeout` only when this periodic check runs, and its own
   * default (30s) is verified (`node --version` 24.15.0, direct `http.createServer` reproduction)
   * to let a violating connection sit for up to a full additional interval past its actual
   * timeout before Node ever closes it — so leaving this at Node's default would silently widen
   * both timeouts above by up to 30s in the worst case. Kept small relative to `headersTimeoutMs`
   * so a violation is detected promptly after it actually elapses.
   */
  readonly connectionsCheckingIntervalMs: number;
}

/**
 * Finite Node HTTP server timeouts for this JSON-only API. Node's own defaults
 * (`headersTimeout`: 60s, `requestTimeout`: 300s) are generous enough to let a slow-header or
 * slow-body connection hold a socket for minutes with no reverse proxy in front; these values bound
 * that exposure while remaining comfortable for the small JSON payloads this API ever accepts (see
 * `./body-limits.js`). `headersTimeoutMs` must not exceed `requestTimeoutMs` — Node validates this
 * relationship itself at server construction — so headers alone may take up to 20s, and the
 * complete request (headers plus body) up to 30s, before Node itself responds `408` and closes the
 * connection without ever invoking a handler (subject to `connectionsCheckingIntervalMs`'s own
 * detection latency, above). `keepAliveTimeoutMs` matches Node's own default (5s) made explicit and
 * typed rather than left implicit; it bounds only the idle window between requests on a reused
 * connection, never an in-flight one.
 */
const PRODUCTION_NODE_SERVER_TIMEOUTS: NodeServerTimeouts = Object.freeze({
  connectionsCheckingIntervalMs: 5_000,
  headersTimeoutMs: 20_000,
  keepAliveTimeoutMs: 5_000,
  requestTimeoutMs: 30_000,
});

/**
 * The two fixed operational lines a transport-level client failure may produce. Neither ever
 * carries the remote address, request path, query, headers, cookies, body, forwarding chain, the
 * caught error's own message, or the malformed bytes that caused it — an attacker controls all of
 * those, and a parse failure's message in particular is derived directly from the rejected input.
 */
const NODE_SERVER_TIMEOUT_LOG_MESSAGE =
  "[server] A connection was closed for exceeding a configured header/request timeout.";
const NODE_SERVER_CLIENT_ERROR_LOG_MESSAGE =
  "[server] A connection was closed after a malformed or oversized client request.";

/**
 * Node's own documented default `clientError` responses, reproduced byte-for-byte (verified
 * directly against the pinned Node 24 runtime by driving each case through a real socket with no
 * listener attached). Registering *any* `clientError` listener suppresses that default entirely —
 * `_http_server.js` only falls back when `server.emit("clientError", ...)` returns `false` — so a
 * listener that merely observes would silently turn every 408/400/431 into a bare connection reset.
 * Reproducing the exact bytes is what lets the platform log the event without changing what a
 * caller actually receives.
 */
const NODE_CLIENT_ERROR_RESPONSES: Readonly<Record<string, string>> = Object.freeze({
  ERR_HTTP_REQUEST_TIMEOUT: "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n",
  HPE_HEADER_OVERFLOW: "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n",
});
const NODE_CLIENT_ERROR_DEFAULT_RESPONSE = "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";

/**
 * Mirrors Node's own `socketOnError` fallback exactly: write the code-appropriate response only
 * when the socket is still writable *and* no response has already begun for the in-flight request,
 * then destroy the socket. The `_httpMessage` guard is what prevents a second, corrupting status
 * line when a handler already responded and only the (unread) request body subsequently timed out.
 */
function writeNodeClientErrorResponse(error: NodeJS.ErrnoException, socket: Socket): void {
  const inFlightResponse = (socket as Socket & { _httpMessage?: { headersSent?: boolean } })
    ._httpMessage;
  const alreadyResponding = inFlightResponse?.headersSent === true;
  if (socket.writable && !alreadyResponding) {
    const code = typeof error.code === "string" ? error.code : "";
    socket.write(NODE_CLIENT_ERROR_RESPONSES[code] ?? NODE_CLIENT_ERROR_DEFAULT_RESPONSE);
  }
  socket.destroy();
}

export interface RunningApi {
  readonly app: Hono;
  readonly server: ServerType;
  shutdown(): Promise<void>;
}

export interface StartApiOptions {
  /**
   * The installation's name, read when a Dashboard mail message is sent and the owner set no sender
   * name. Used only when it is a valid display name; a failure to read it never fails a send.
   * Defaults to the church's name from Core's installation store (`readInstallationName`).
   */
  readonly mailSenderName?: () => Promise<string | undefined>;
  /** Test-only escape hatch: never set by the executable entry point. See
   * `IdentityRateLimitOverride` for why production must leave this unset. */
  readonly rateLimitOverride?: IdentityRateLimitOverride;
  /**
   * Test-only: where the common-password list is read from (ADR 0101 §4). Never set by the
   * executable entry point. Always held to the pinned digest, so it can't weaken the policy.
   */
  readonly passwordListLocation?: URL;
  /**
   * Test-only: the breach checker to use instead of the one built from the configuration's setting
   * (ADR 0101 §6). Never set by the executable entry point.
   */
  readonly breachChecker?: PasswordBreachChecker;
  /**
   * Where a verification or reset message that could not be delivered is reported.
   *
   * Production composition leaves this unset and one fixed sanitized line is written. It exists as a
   * seam because the *only* externally observable difference between "the relay is down" and "there
   * is no such account" must be this report — every HTTP response is deliberately identical — so a
   * test needs somewhere to observe the operational failure the user is never shown.
   */
  readonly reportNotificationFailure?: IdentityNotificationReporter;
  /** The deployment's raw `EKKLESIA_MODULES_DIR` (ADR 0048), a production input the executable
   * entry point always passes from host configuration. See `prepareStartupModuleInventory`. */
  readonly configuredModulesDirectory?: string | undefined;
  /** Test-only escape hatch: overrides the directory module discovery scans, taking precedence
   * over `configuredModulesDirectory`. Never set by the executable entry point. See
   * `prepareStartupModuleInventory`. */
  readonly modulesDirectoryOverride?: string;
  /** Test-only escape hatch: supplies an already-discovered module list directly, skipping
   * filesystem discovery entirely — this exact list drives both permission composition and module
   * runtime startup. Never set by the executable entry point. See
   * `prepareStartupModuleInventory`. */
  readonly discoveredModulesOverride?: readonly DiscoveredModule[];
  /** Test-only escape hatch: narrows the Node header/request/keep-alive timeouts so a transport
   * test can prove real timeout behavior deterministically without waiting out the production
   * values. Never set by the executable entry point. */
  readonly nodeServerTimeoutOverride?: Partial<NodeServerTimeouts>;
  /** Test-only escape hatch: narrows the graceful HTTP drain deadline
   * (`HTTP_DRAIN_TIMEOUT_MS`) so a forced close can be proven in milliseconds. Never set by the
   * executable entry point. */
  readonly drainTimeoutMsOverride?: number;
  /** Test-only escape hatch: narrows the per-module stop/rollback hook deadline
   * (`MODULE_STOP_HOOK_TIMEOUT_MS`). Never set by the executable entry point. */
  readonly moduleHookTimeoutMsOverride?: number;
  /**
   * Where deployment-supplied module secrets come from (ADR 0029) — the one *production* dependency
   * in this options object rather than a test-only escape hatch.
   *
   * It is a dependency rather than a field on `ApiRuntimeConfig` because it is a lookup, not a
   * validated value, and because the set of secrets depends on which modules are discovered — which
   * is not known when configuration is validated. The executable entry point supplies an
   * environment-backed source; omitting it supplies nothing, so a module declaring a required secret
   * is reported `secret_missing` rather than silently starting without it.
   */
  readonly moduleSecrets?: ModuleSecretSource;
  /**
   * The deployment's raw `EKKLESIA_INSTALLATION_REPORT_FILE`: the installer's report, which Settings →
   * System reads on each request (ADR 0130). Unset reads as no report, as in a manual deployment.
   */
  readonly installationReportFile?: string | undefined;
  /**
   * The deployment's raw `EKKLESIA_ENCRYPTION_KEY_DIR`: the directory that holds the root key's file
   * (ADR 0081 §4). Unset on an installation that has none. A missing or wrong key never stops the
   * API: encrypted data is then unavailable, and everything else works.
   */
  readonly encryptionKeyDirectory?: string | undefined;
  /** The deployment's raw `EKKLESIA_SETUP_DIR`: how an owner has this server open the guided setup (ADR
   * 0135 §8). Unset, the Dashboard doesn't offer it. */
  readonly setupDirectory?: string | undefined;
  /** The deployment's raw `EKKLESIA_MODULE_REQUESTS_DIR`: how this server is asked to install and
   * remove modules, and how it has the API wait while it does (ADR 0143). Unset, nothing on this server
   * changes them, and Discover says so. */
  readonly moduleRequestsDirectory?: string | undefined;
  /** The deployment's raw `EKKLESIA_BACKUP_REQUESTS_DIR`: how an owner asks this server for a backup now
   * (ADR 0167 §13). Unset, the Dashboard doesn't offer it. */
  readonly backupRequestsDirectory?: string | undefined;
  /** The image's own revision (`EKKLESIA_BUILD_REVISION`, ADR 0082), named beside a development
   * build's version in Settings → System. */
  readonly buildRevision?: string | undefined;
}

async function safeCloseDatabase(handle: ApiDatabaseHandle): Promise<void> {
  try {
    await handle.close();
  } catch {
    // Cleanup failures are swallowed here deliberately: they must never mask a startup failure
    // that is already propagating, and there is no raw driver detail safe to surface.
  }
}

/** The provider, whose `close()` also stops the Dashboard mail store's reconciliation timer. */
function withMailStoreStop(
  provider: MailProvider | undefined,
  store: DashboardMailStore | undefined,
): MailProvider | undefined {
  if (provider === undefined || store === undefined) {
    return provider;
  }
  return Object.freeze({
    close: async () => {
      store.stop();
      await provider.close();
    },
    send: (message: Parameters<MailProvider["send"]>[0]) => provider.send(message),
    verify: () => provider.verify(),
  });
}

/** Same swallow-on-cleanup-path rule as `safeCloseDatabase`, for the mail provider's transport. */
async function safeCloseMail(provider: MailProvider | undefined): Promise<void> {
  if (!provider) {
    return;
  }
  try {
    await provider.close();
  } catch {
    // See safeCloseDatabase: never mask a failure that is already propagating.
  }
}

/** Same swallow-on-cleanup-path rule as `safeCloseDatabase`, for the storage provider's own
 * connection pool. */
async function safeCloseStorage(provider: StorageProvider | undefined): Promise<void> {
  if (!provider) {
    return;
  }
  try {
    await provider.close();
  } catch {
    // See safeCloseDatabase: never mask a failure that is already propagating.
  }
}

/** Same swallow-on-cleanup-path rule as `safeCloseDatabase`, used only while unwinding a startup
 * failure that already occurred after the module runtime started — never during normal shutdown,
 * where a module stop failure remains an observable result instead (see `startApi`'s `shutdown`). */
async function safeStopModuleRuntime(moduleRuntime: StartedModuleRuntime): Promise<void> {
  try {
    await moduleRuntime.stop();
  } catch {
    // See safeCloseDatabase: never mask the startup failure already propagating.
  }
}

/**
 * The platform's fixed graceful-drain deadline. In-flight HTTP work has this long to finish after
 * the listener stops accepting new connections; after it, connections are closed so process
 * shutdown stays bounded. Not configurable in this slice.
 */
export const HTTP_DRAIN_TIMEOUT_MS = 30_000;

/**
 * A shutdown that did not complete cleanly. Carries only fixed booleans and the already-sanitized
 * module-runtime error — never a request, socket, URL, credential, SQL, or stack detail — so an
 * operator can see *which* stages failed without any of it becoming a disclosure channel.
 */
export class ApiShutdownError extends Error {
  readonly drainTimedOut: boolean;
  readonly moduleStopFailed: boolean;
  readonly moduleStopError: unknown;

  constructor(drainTimedOut: boolean, moduleStopError: unknown) {
    super("The API did not shut down cleanly.");
    this.name = "ApiShutdownError";
    this.drainTimedOut = drainTimedOut;
    this.moduleStopFailed = moduleStopError !== undefined;
    this.moduleStopError = moduleStopError;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/**
 * Binds the Node HTTP server. Two platform-owned transport concerns are applied at this exact
 * boundary, below Hono entirely: `wrapFetchWithClientAddress` resolves and sanitizes the caller's
 * address from the real socket peer before any route (including Better Auth's own rate limiter)
 * ever sees the request (see `./client-address.js`), and `serverOptions` gives Node finite
 * header/request/keep-alive timeouts so a slow-header or slow-body connection cannot hold a socket
 * indefinitely. A connection Node itself closes for exceeding one of these timeouts never reaches
 * `app.fetch` and never receives a second response — both are Node's own documented behavior for
 * `headersTimeout`/`requestTimeout`, not something this function re-implements.
 */
function bindServer(
  app: Hono,
  host: string,
  port: number,
  clientAddressResolver: ClientAddressResolver,
  timeouts: NodeServerTimeouts,
): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const server = serve(
      {
        fetch: wrapFetchWithClientAddress(app.fetch, clientAddressResolver),
        hostname: host,
        port,
        serverOptions: {
          connectionsCheckingInterval: timeouts.connectionsCheckingIntervalMs,
          headersTimeout: timeouts.headersTimeoutMs,
          keepAliveTimeout: timeouts.keepAliveTimeoutMs,
          requestTimeout: timeouts.requestTimeoutMs,
        },
      },
      () => {
        if (!settled) {
          settled = true;
          resolve(server);
        }
      },
    );
    // `headersTimeout`/`requestTimeout` do NOT surface as the server's general `'timeout'` event —
    // that event only fires for `server.setTimeout()`'s idle-socket timer, which this server never
    // arms. Verified directly against the pinned Node 24 runtime by driving a real slow-header and
    // slow-body connection through a real socket: the only server-level event either produces is
    // `'clientError'`, carrying `err.code === "ERR_HTTP_REQUEST_TIMEOUT"`. Observing the failure
    // therefore has to happen here, and — because registering a listener suppresses Node's own
    // default response — this handler must reproduce that default itself.
    server.on("clientError", (error: NodeJS.ErrnoException, socket: Socket) => {
      console.error(
        error.code === "ERR_HTTP_REQUEST_TIMEOUT"
          ? NODE_SERVER_TIMEOUT_LOG_MESSAGE
          : NODE_SERVER_CLIENT_ERROR_LOG_MESSAGE,
      );
      writeNodeClientErrorResponse(error, socket);
    });
    server.once("error", () => {
      if (!settled) {
        settled = true;
        reject(new Error("The API server failed to start listening."));
      }
    });
  });
}

/**
 * Explicit runtime composition, in a fixed order:
 *
 * 1. Discover every installed module's manifest exactly once and compose the one immutable
 *    platform permission registry from Core's own declarations plus every module's
 *    (`prepareStartupModuleInventory`, `./platform-permissions.js`).
 * 2. Construct Core's PostgreSQL pool (identity and authorization each get a typed Drizzle view over
 *    it). Each module gets an executor over a small pool of its own — see `./database.js`.
 * 3. Construct the Core identity runtime, authorization store, and evaluator from that pool.
 * 4. Read the stored module enablement configuration and resolve, from that exact same discovered
 *    inventory, which modules are eligible to run (`resolveModuleEligibility`).
 * 5. Sign in to the database once as each of those modules (ADR 0153 §7); if one is refused, stop here.
 *    Then start the module runtime from the eligible subset (`startDiscoveredModuleRuntime`) — never
 *    rediscovering modules a second time — passing the manifest-selected service map.
 * 6. Create the Hono application, mounting the started module runtime's published routes, publishing
 *    UI for that same eligible set, and passing the same per-module service map to HTTP handlers.
 * 7. While this server's installer changes a module, wait for it to decide (`createModuleDoor`).
 * 8. Bind the Node HTTP server.
 *
 * Discovery and permission composition happen before any pool, Better Auth instance, module
 * entrypoint import, or HTTP server exists, so a discovery or composition failure — an invalid
 * manifest, a dependency-graph problem, a module claiming the reserved `core.*` permission
 * namespace, or a duplicate permission declaration — leaves nothing to close: it propagates
 * directly, and startup never falls back to a Core-only registry. Core infrastructure (the pool,
 * identity, authorization) exists before any executable module lifecycle
 * code runs, and every module route is published only after the entire module runtime has
 * registered and started successfully, so no request can ever reach a module before every module
 * has started. A module that is disabled, or blocked by a disabled required dependency, is never
 * imported at all: no entrypoint evaluation, no lifecycle hook, no route, no capability, and no
 * published UI artifact — there is no per-request "is this module enabled?" check anywhere, because
 * there is nothing mounted to check.
 *
 * Step 4 makes startup depend on a reachable, migrated database. If the enablement configuration
 * cannot be read, startup fails closed with Core's sanitized `MODULE_LIFECYCLE_READ_FAILED` rather
 * than starting every discovered module: the platform cannot know what an administrator decided, and
 * starting a module they disabled is worse than not starting at all.
 *
 * Returns a handle with an idempotent `shutdown()` so both the executable entry point and tests can
 * stop the server, the module runtime, and the shared pool deterministically. Never applies
 * migrations, generates schema, or issues a module database query merely because modules were
 * discovered — the database must already be migrated through `pnpm migrations:apply`.
 */
export async function startApi(
  config: ApiRuntimeConfig,
  options: StartApiOptions = {},
): Promise<RunningApi> {
  // Settings → System's version (ADR 0130), read once, beside the inventory.
  const platformVersion = await readPlatformVersion();
  const inventory = await prepareStartupModuleInventory({
    configuredModulesDirectory: options.configuredModulesDirectory,
    ...(options.modulesDirectoryOverride === undefined
      ? {}
      : { modulesDirectoryOverride: options.modulesDirectoryOverride }),
    ...(options.discoveredModulesOverride === undefined
      ? {}
      : { discoveredModulesOverride: options.discoveredModulesOverride }),
  });

  const databaseHandle = createApiDatabase(config.databaseUrl, config.moduleDatabase, {
    connectionTimeoutMs,
    operationTimeoutMs,
    // The one validated transport policy, for Core's pool and every module's.
    transport: config.databaseTransport,
  });

  // Both host providers are constructed from validated configuration **before** anything that uses
  // them, and neither touches the network while being built: an S3 client opens no connection and a
  // Nodemailer transport opens no socket, so an unreachable relay or storage service can never stop
  // the platform from booting (ADR 0030, ADR 0037). An installation with neither configured gets
  // `undefined` for both, which is a complete, valid deployment.
  const storageProvider = config.storage ? createS3StorageProvider(config.storage) : undefined;

  // Dashboard mail (ADR 0107): offered whenever the deployment names its directory. The directory is
  // inspected before anything is served: unsafe files stop startup with a fixed line; an empty,
  // uninitialized directory or an unresolved change only leaves Dashboard mail off, and Settings
  // still opens. A pending change is reconciled here, before the first request.
  let mailStore: DashboardMailStore | undefined;
  let mail: { readonly source: MailSource; readonly provider: MailProvider | undefined };
  // The source as resolved, unwrapped: Settings → Email's test message sends through it.
  let resolvedMail: ResolvedMailSource;
  try {
    mailStore =
      config.mailDirectory === undefined
        ? undefined
        : createDashboardMailStore({
            directory: config.mailDirectory,
            pool: databaseHandle.mailTransitions,
          });
    await mailStore?.start();
    const resolved = resolveMailSource({
      dashboard:
        mailStore === undefined
          ? undefined
          : {
              internalHosts: mailInternalHosts({
                databaseUrl: config.databaseUrl,
                storageEndpoint: config.storage?.endpoint,
              }),
              store: mailStore,
              // The church's name (ADR 0102 §9) when the owner set no sender name, read for each
              // message as the identity emails read it. The provider uses it only when it is a valid
              // display name; no name, or a failure to read one, sends with the address alone.
              senderName:
                options.mailSenderName ??
                (async () => {
                  const name = await readInstallationName(databaseHandle.identity);
                  return name.state === "present" ? name.value : undefined;
                }),
            },
      host: config.mail,
    });
    resolvedMail = resolved;
    mail = { provider: withMailStoreStop(resolved.provider, mailStore), source: resolved.source };
  } catch (error) {
    mailStore?.stop();
    await safeCloseStorage(storageProvider);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }
  const mailProvider = mail.provider;

  // The password policy's refusals reach the boundary recorder through this hook (ADR 0101 §7). The
  // recorder is created further down, over the same pool; until then there is nothing to report to,
  // and no request is served before it exists.
  let passwordRefusalRecorder: SecurityAuditBoundaryRecorder | undefined;
  const breachChecker =
    options.breachChecker ??
    createPasswordBreachChecker(config.passwordBreachCheck ?? PASSWORD_BREACH_CHECK_OFF);
  let runtime: ReturnType<typeof createIdentityRuntime>;
  let deviceStore: ReturnType<typeof createDeviceStore>;
  let roomStore: RoomStore;
  try {
    runtime = createIdentityRuntime({
      config: config.identity,
      db: databaseHandle.identity,
      // Identity's two outbound messages, composed here — the one place that knows both the
      // validated identity configuration and the host's mail provider. Core's identity code learns
      // a recipient, a subject, and two bodies and nothing whatsoever about SMTP (ADR 0038).
      notifications: createIdentityNotifications({
        authBaseUrl: config.identity.baseUrl,
        dashboardOrigin: config.identity.dashboardOrigin,
        mail: mailProvider,
        // The church's name for each message, or neutral wording (ADR 0102 §9, ADR 0046).
        readChurchName: () => readInstallationName(databaseHandle.identity),
        ...(options.reportNotificationFailure ? { report: options.reportNotificationFailure } : {}),
      }),
      ...(options.rateLimitOverride ? { rateLimitOverride: options.rateLimitOverride } : {}),
      reportPasswordRefusal: (event) => {
        passwordRefusalRecorder?.record({ input: passwordRefusalRecord(event) });
      },
      ...(options.passwordListLocation
        ? { passwordListLocation: options.passwordListLocation }
        : {}),
      // One checker for the process (ADR 0101 §6): its in-flight limit, budget, and breaker are
      // per process. Absent when the operator left the check off, the default.
      ...(breachChecker === undefined ? {} : { breachChecker }),
      reportPasswordCheckDegraded: (event) => {
        passwordRefusalRecorder?.record({ input: passwordCheckDegradedRecord(event) });
      },
    });
    deviceStore = createDeviceStore(databaseHandle.devices);
    roomStore = createRoomStore(databaseHandle.devices);
  } catch (error) {
    await safeCloseStorage(storageProvider);
    await safeCloseMail(mailProvider);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }

  // Read the administrator's enablement decisions and resolve which discovered modules may actually
  // start, before a single module entrypoint is imported. A failure here fails startup rather than
  // falling back to "start everything": the platform cannot know what it was told, and starting a
  // module an administrator disabled is worse than not starting at all.
  const moduleLifecycleStore = createModuleLifecycleStore(databaseHandle.moduleLifecycle);
  const moduleConfigurationStore = createModuleConfigurationStore(
    databaseHandle.moduleConfiguration,
  );
  const moduleSecrets = options.moduleSecrets ?? EMPTY_MODULE_SECRET_SOURCE;
  let eligibility: ModuleEligibilityResolution;
  let moduleConfigurationSettings: ModuleConfigurationSettings;
  try {
    // Both axes are read before a single module entrypoint is imported, and resolved together in
    // one pass (ADR 0029): a module is eligible only if an administrator enabled it, its own
    // required configuration is satisfiable, and every module it requires is eligible too. The pass
    // also produces each eligible module's frozen configuration snapshot, so the configuration that
    // made a module eligible is the identical object it later receives.
    // Read sequentially rather than concurrently, deliberately: these are two tiny queries, and
    // racing them would make the reported failure depend on which rejected first. An operator
    // debugging a broken deployment must get the same error code every time.
    const lifecycleConfiguration = await moduleLifecycleStore.readConfiguration();
    const settings = await moduleConfigurationStore.readSettings();
    moduleConfigurationSettings = settings;
    eligibility = resolveModuleEligibility(
      inventory.modules,
      lifecycleConfiguration,
      { secrets: moduleSecrets, settings },
      { providerConfigured: storageProvider !== undefined },
    );
  } catch (error) {
    await safeCloseStorage(storageProvider);
    await safeCloseMail(mailProvider);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }

  // The scope types the running (eligible) modules declare (ADR 0095 §3): the two management
  // permissions accept each of them, decided by one shared rule that the evaluator, both stores, and
  // the review all receive from this one set. A disabled or blocked module's types are not declared,
  // so a scoped management source at them goes inert until the module runs again.
  const runningScopeModules = scopeDirectoryModules(eligibility.eligibleModules);
  const declaredScopeTypes = declaredScopeTypesOf(runningScopeModules);
  // The scope types every installed module declares, enabled or not (ADR 0028): a grant or
  // assignment at a type no installed module owns is inert (ADR 0076 §2), and nothing new is given
  // at it. The review's "no owner" fact reads the same inventory.
  const installedScopeTypes = declaredScopeTypesOf(scopeDirectoryModules(inventory.modules));
  const authorizationStore = createAuthorizationStore(databaseHandle.authorization, {
    declaredScopeTypes,
    installedScopeTypes,
  });
  const evaluator = createAuthorizationEvaluator({
    declaredScopeTypes,
    installedScopeTypes,
    // Device authority reaches the one evaluator here. There is no second decision point: a device
    // is allowed or denied by the same function, with the same deny-by-default, as a person.
    devices: deviceStore,
    // The permission records and the Account's sources, status, and owner row, read in one
    // statement per decision (ADR 0090): records decide from this release on.
    facts: createAuthorizationFactsReader(databaseHandle.authorization),
  });
  // Each running module's own permissions and the scope types each accepts (ADR 0094).
  const permissionScopeTypes = modulePermissionScopeTypes(eligibility.eligibleModules);
  const environment = config.environment ?? "production";

  // What changed since the last recorded inventory (ADR 0080 §3, ADR 0086 §3): each module that
  // appeared, disappeared, changed version, or became blocked or runnable again. If it cannot be
  // recorded, the start continues, the failure is logged, and this instance retries with the same
  // observation until it is recorded or another instance records a newer one. A state observed only
  // by instances that never recorded it is lost to the audit; Doctor's `audit.inventory` reports an
  // inventory that is not current. Best effort, never complete history.
  const startupCorrelationId = `startup-${randomUUID()}`;
  const moduleInventoryReconciliation = await startModuleInventoryReconciliation({
    db: databaseHandle.moduleInventory,
    input: {
      actor: { kind: "system" },
      audit: { correlationId: startupCorrelationId },
      observed: eligibility.entries.map((entry) => ({
        moduleId: entry.moduleId,
        state: observedModuleState(entry),
        version: entry.version,
      })),
    },
    log: (line) => console.error(line),
  });

  // The registry against the permission records (ADR 0076 §11, ADR 0087 §2–§3): each permission
  // that is new, went missing, returned, or changed its declaration, from the same discovered modules
  // the registry is composed from, with this start's correlation id, which the module records above
  // share. Best effort, like the inventory. Only what is new here: the rest is compared once every
  // module has started and stays (below), so a change that is undone takes nobody's access away
  // (ADR 0143 §6).
  const permissionRecordOptions = {
    db: databaseHandle.authorization,
    input: {
      actor: { kind: "system" },
      audit: { correlationId: startupCorrelationId },
      // The database checks a module's relationship grants itself (ADR 0153 §4).
      installedScopeTypes,
      observed: composeObservedPermissions(inventory.modules),
    },
    log: (line: string) => console.error(line),
  } as const;
  const newPermissionRecords = await startPermissionRecordReconciliation({
    ...permissionRecordOptions,
    input: { ...permissionRecordOptions.input, onlyNew: true },
    // The whole comparison writes what this could not, and says so.
    log: () => undefined,
  });

  // Changes of modules, made on this server (ADR 0143): while one is not decided, what a module does
  // beyond its own tables waits (§6), for undoing the change could not take it back.
  const moduleDoor = createModuleDoor(options.moduleRequestsDirectory);
  const moduleHold = createModuleHold({
    held: await moduleDoor.isClosed(),
    log: (line) => console.error(line),
  });

  // Relationship grants (ADR 0096): one writer, bound per module, for modules on the Database ABI,
  // whose transactions Core's work joins. A module without a database has none.
  const relationshipGrantWriter = createRelationshipGrantWriter({
    access: config.moduleDatabase.kind,
  });
  // The church's name, branding and time zone (ADR 0102 §9, ADR 0142), read and changed at run time:
  // one store, for the platform's own routes and for the time zone every module can read.
  const installationStore = createInstallationStore(databaseHandle.installation);
  const services = composeModuleServices(eligibility.eligibleModules, {
    installation: createModuleInstallation(installationStore),
    moduleExecutor: (moduleId) => databaseHandle.moduleExecutor(moduleId),
    relationshipGrants: (moduleId) =>
      createModuleRelationshipGrants({
        moduleId,
        untilChangeable: () => moduleHold.untilOpen(moduleId),
        writer: relationshipGrantWriter,
      }),
  });

  // One scoped facade per eligible module, over the exact buckets that module's own manifest
  // declares. Built from the eligible set so a blocked module never receives storage at all.
  const moduleStorages = createModuleStorageLookup(
    storageProvider,
    config.storage?.bucketPrefix ?? "",
    eligibility.eligibleModules.map((module) => ({
      logicalBucketIds: module.manifest.storage.buckets.map((bucket) => bucket.id),
      moduleId: module.manifest.id,
    })),
    (moduleId) => moduleHold.untilOpen(moduleId),
  );

  // This snapshot is inert metadata only: construction reads no artifact and executes no module.
  // It lets the API prove that a display host build is available *before* importing any eligible
  // module code. The snapshot is not exposed anywhere unless the complete runtime subsequently
  // starts and application composition succeeds.
  const moduleUi = createModuleUiPublicationRegistry(eligibility.eligibleModules);
  let displayHostAssets: Awaited<ReturnType<typeof loadDisplayHostAssets>> | undefined;
  let dashboardHostAssets: Awaited<ReturnType<typeof loadDashboardHostAssets>>;
  try {
    // Unconditional: every installation can pair a screen at `/display/setup`, whatever modules are
    // installed (ADR 0065), so a missing display host build fails here too.
    displayHostAssets = await loadDisplayHostAssets();
    // Unconditional, unlike the display host: every installation serves its Dashboard (ADR 0044),
    // so a missing shell build fails here, before any module code is imported.
    // The page learns its API origin from the API that serves it, so one build serves either
    // topology (ADR 0045).
    dashboardHostAssets = await loadDashboardHostAssets(config.identity.baseUrl);
  } catch (error) {
    await safeCloseStorage(storageProvider);
    await safeCloseMail(mailProvider);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }

  // Module load/register/start failures use Core's own existing rollback (already-started
  // modules are stopped, in reverse order, before this rejects) — there is no separate runtime
  // handle to stop here, only the pool this failure leaves open.
  //
  // Only eligible modules are started, and startup remains all-or-nothing across *that* set: an
  // ineligible module is never imported, so its `register`/`start` hooks never run, it publishes no
  // routes and no capabilities, and it cannot take startup down. Eligibility filtering preserves
  // discovery's topological order, so a started module's required dependencies still precede it.
  //
  // Before that, one sign-in as each of them (ADR 0153 §7): a module whose login the database refuses
  // must stop the API here, by name, instead of failing at that module's first statement.
  let moduleRuntime: StartedModuleRuntime;
  try {
    const refused = await databaseHandle.refusedModuleSignIns(
      eligibility.eligibleModules.map((module) => module.manifest.id),
    );
    if (refused.length > 0) {
      throw new ModuleSignInError(refused);
    }
    moduleRuntime = await startDiscoveredModuleRuntime(eligibility.eligibleModules, services, {
      // The status lookup for every module that declares account events (ADR 0075 §2).
      accountStatus: databaseHandle.accountStatus,
      configurations: eligibility.configurations,
      hold: moduleHold,
      storages: moduleStorages,
      ...(options.moduleHookTimeoutMsOverride === undefined
        ? {}
        : { hookTimeoutMs: options.moduleHookTimeoutMsOverride }),
    });
  } catch (error) {
    await safeCloseStorage(storageProvider);
    await safeCloseMail(mailProvider);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }

  // Set by the first `shutdown()` call, before anything is drained or stopped, so readiness turns
  // `503` while the instance still finishes in-flight requests.
  let shuttingDown = false;

  // The security audit's boundary records (ADR 0080 §5): best effort, after each response, over the
  // same pool. Stopped during shutdown after the HTTP drain and before the pool closes.
  const securityAuditRecorder = databaseHandle.createSecurityAuditBoundaryRecorder();
  passwordRefusalRecorder = securityAuditRecorder;

  // Platform encryption (ADR 0081; plan task 50). Nothing uses it yet: its first users come with
  // plan tasks 51 to 53. Its keys are checked once below, so that one that should be here and is not,
  // or is damaged, is recorded and logged at startup, not when someone first needs it.
  const encryption = composeEncryption({
    connect: databaseHandle.connectEncryptionKeys,
    environment,
    keyDirectory: options.encryptionKeyDirectory,
    recorder: securityAuditRecorder,
  });

  // The running modules' scope directories (ADR 0095): containment for scoped delegation, and
  // labels in explanations, one bounded session per request. A label function gets 0094's
  // request-bound authorization for its own module's permissions, bound to the viewer.
  const scopes = createScopeDirectoryAccess({
    authorizationFor: (moduleId, viewer) =>
      createModuleRequestAuthorization({
        environment,
        evaluator,
        permissions: permissionScopeTypes.get(moduleId) ?? new Map(),
        principal: viewer,
        registry: inventory.permissionRegistry,
        use: { completed: false },
      }),
    directories: moduleRuntime.scopeDirectories,
    log: (line) => console.error(line),
    modules: runningScopeModules,
    services,
  });

  // Changes of modules, asked of this server (ADR 0143): it stops the API for each, so this start may
  // be the one that hears how the last ended.
  const moduleRequests = createModuleRequests(options.moduleRequestsDirectory);
  const recordAudit = (record: SecurityAuditRecordInput) =>
    appendSecurityAuditRecord(databaseHandle.identity, record);
  const moduleRequestResults = createModuleRequestResults({
    record: recordAudit,
    requests: moduleRequests,
  });
  // The same of the platform itself (ADR 0152): an update stops the API that was asked for it, always.
  const platformUpdateRequests = createPlatformUpdateRequests(options.moduleRequestsDirectory);
  const platformUpdateResults = createPlatformUpdateResults({
    // Without a server to ask, none was asked for.
    open: async () =>
      options.moduleRequestsDirectory === undefined
        ? []
        : readOpenPlatformUpdates(databaseHandle.identity),
    record: recordAudit,
    requests: platformUpdateRequests,
  });

  let app: Hono;
  try {
    app = createApiApp({
      audit: { recorder: securityAuditRecorder },
      authorization: {
        // ADR 0076 §6 (ADR 0091): the evaluator's own explanations, and the permission records'
        // approved `implies`, decide who may hand on or take away access.
        delegation: createDelegationAuthority({
          evaluator,
          facts: createAuthorizationFactsReader(databaseHandle.authorization),
          registry: inventory.permissionRegistry,
        }),
        evaluator,
        registry: inventory.permissionRegistry,
        inspection: createAccessInspection({
          db: databaseHandle.authorization,
          evaluator,
          registry: inventory.permissionRegistry,
        }),
        review: createPermissionReview({
          db: databaseHandle.authorization,
          observed: composeObservedPermissions(inventory.modules),
          installedModules: new Set(inventory.modules.map((module) => module.manifest.id)),
          // Scope types the installed modules declare (manifest version 10), for the review's
          // "no owner" fact.
          scopeTypeOwners: installedScopeTypes,
          declaredScopeTypes,
        }),
        roles: createRoleStore(databaseHandle.authorization, {
          declaredScopeTypes,
          installedScopeTypes,
          registry: inventory.permissionRegistry,
        }),
        scopes,
        store: authorizationStore,
        // The permission catalog (ADR 0097 §7): approved declarations, and the scope types Core
        // accepts now, from the same sets the evaluator and the stores receive.
        catalog: createPermissionCatalog({
          db: databaseHandle.authorization,
          declaredScopeTypes,
          installedScopeTypes,
          registry: inventory.permissionRegistry,
          runningModuleNames: new Map(
            eligibility.eligibleModules.map((module) => [module.manifest.id, module.manifest.name]),
          ),
        }),
      },
      // The administrative Account reads (ADR 0097 §2–§4), over this process's one pool: read as
      // the runtime role, which holds only `SELECT` on Account status (ADR 0088 §3).
      accountDirectory: {
        auditPool: databaseHandle.accountReadAudit,
        directory: createAccountDirectory({ queryable: databaseHandle.accountNames }),
        displayNames: databaseHandle.accountNames,
      },
      moduleRoutes: moduleRuntime.routes,
      moduleRealtime: moduleRuntime.realtime,
      moduleServices: services,
      // Display names only for running modules that declare them (ADR 0075 §2, ADR 0088 §8).
      // ADR 0094: each running module's own permissions and the scope types each accepts.
      moduleAuthorization: {
        environment,
        log: (line) => console.error(line),
        permissionScopeTypes,
      },
      moduleAccountDisplayNames: {
        declaredBy: new Set(
          eligibility.eligibleModules
            .filter(
              (module) =>
                isClassifiedManifest(module.manifest) && module.manifest.account.displayNames,
            )
            .map((module) => module.manifest.id),
        ),
        queryable: databaseHandle.accountNames,
      },
      // Built from the exact **eligible** set the runtime just started, never the raw discovered
      // inventory, and exposed only after startup succeeded — so the published set is the running
      // set. A disabled or dependency-blocked module therefore publishes no artifact, appears in no
      // browser inventory, and appears in no resolved Dashboard navigation, by construction rather
      // than by a filter somewhere downstream. Modules declaring no UI role are simply absent.
      moduleUi,
      ...(displayHostAssets === undefined ? {} : { displayHostAssets }),
      moduleLifecycle: {
        // The boot snapshot: what this process discovered, what it resolved, and what the runtime
        // reports it actually started — read from the runtime rather than assumed equal to the
        // eligible set.
        snapshot: Object.freeze({
          discoveredModules: inventory.modules,
          eligibility: eligibility.entries,
          startedModuleIds: Object.freeze(moduleRuntime.modules.map((module) => module.id)),
        }),
        store: moduleLifecycleStore,
      },
      moduleConfiguration: {
        // The settings this process actually resolved from, so `restartRequired` is a comparison
        // against what is running rather than a guess.
        bootSettings: moduleConfigurationSettings,
        discoveredModules: inventory.modules,
        secrets: moduleSecrets,
        snapshots: eligibility.configurations,
        store: moduleConfigurationStore,
      },
      moduleStorage: {
        providerConfigured: storageProvider !== undefined,
        snapshots: moduleStorages,
      },
      // A typed view over the same single pool as identity and authorization.
      dashboard: createDashboardStore(databaseHandle.dashboard),
      // The same pool again: a person's own account summary and preferences (ADR 0062).
      account: createAccountStore(databaseHandle.account),
      installation: installationStore,
      // Settings → System (ADR 0130): this build, and the installer's report read afresh each time.
      system: {
        build: buildIdentity(platformVersion, options.buildRevision),
        readInstallationReport: () => readInstallationReportFile(options.installationReportFile),
        setup: createSetupOpener(options.setupDirectory),
        backupRequests: createBackupRequests(options.backupRequestsDirectory),
      },
      // "Back up now" (ADR 0167 §13): asking this server for a backup.
      backup: {
        readInstallationReport: () => readInstallationReportFile(options.installationReportFile),
        record: recordAudit,
        requests: createBackupRequests(options.backupRequestsDirectory),
      },
      // Opening the guided setup from the Dashboard (ADR 0135 §8), for an owner who gives the password.
      setup: {
        isPasswordOf: (accountId, password) =>
          isPasswordOf(databaseHandle.identity, accountId, password),
        opener: createSetupOpener(options.setupDirectory),
        record: recordAudit,
      },
      moduleInstaller: {
        record: recordAudit,
        requests: moduleRequests,
        results: moduleRequestResults,
      },
      platformUpdate: {
        readInstallationReport: () => readInstallationReportFile(options.installationReportFile),
        record: recordAudit,
        requests: platformUpdateRequests,
        results: platformUpdateResults,
      },
      // Settings → Email (ADR 0107): the source this process resolved, the server's settings to show
      // read-only, Dashboard mail's store, and the provider for the owner's test message.
      installationMail: {
        ...resolvedMail,
        host: config.mail,
        pool: databaseHandle.mailTransitions,
        store: mailStore,
      },
      dashboardHostAssets,
      // The app is only composed after `startDiscoveredModuleRuntime` resolved, so module startup
      // has completed whenever it can answer; it stops counting as complete once shutdown begins.
      health: {
        checkDatabase: () => databaseHandle.ping(READINESS_DATABASE_TIMEOUT_MS),
        isModuleStartupComplete: () => !shuttingDown,
      },
      devices: {
        rooms: roomStore,
        // `Secure` follows the deployment's own scheme, read from the already-validated identity
        // base URL rather than from any request. Production is https by configuration policy, so a
        // real deployment always gets a Secure device cookie; a plaintext development origin would
        // silently drop one.
        secureCookies: config.identity.baseUrl.startsWith("https://"),
        store: deviceStore,
      },
      // Principal resolution, extended with managed devices. A human session still wins, and this
      // is the only place a device credential ever becomes a principal.
      runtime: withDevicePrincipals({
        audit: { recorder: securityAuditRecorder },
        devices: deviceStore,
        runtime,
      }),
      // The configured origins plus the API's own (ADR 0045).
      trustedOrigins: apiTrustedOrigins(config.identity),
    });
  } catch (error) {
    await safeStopModuleRuntime(moduleRuntime);
    await safeCloseStorage(storageProvider);
    await safeCloseMail(mailProvider);
    await securityAuditRecorder.stop().catch(() => undefined);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }

  const clientAddressResolver = createClientAddressResolver(config.clientAddress);
  const timeouts: NodeServerTimeouts = {
    ...PRODUCTION_NODE_SERVER_TIMEOUTS,
    ...options.nodeServerTimeoutOverride,
  };

  // Every module has started, and nobody has been answered. When this start is part of a change of
  // modules, the installer decides now whether the change stays (ADR 0143 §5).
  await moduleDoor.untilOpen(() =>
    console.error(
      "Every module has started. Nobody is answered until the installer has decided that the change of modules stays (ADR 0143).",
    ),
  );
  // Whatever is installed now stays: modules go on with what was held, and with their own work.
  moduleHold.open();
  // And so the whole comparison.
  await newPermissionRecords.stop();
  const permissionRecordReconciliation =
    await startPermissionRecordReconciliation(permissionRecordOptions);

  let server: ServerType;
  try {
    server = await bindServer(app, config.host, config.port, clientAddressResolver, timeouts);
  } catch (error) {
    await safeStopModuleRuntime(moduleRuntime);
    await safeCloseStorage(storageProvider);
    await safeCloseMail(mailProvider);
    await securityAuditRecorder.stop().catch(() => undefined);
    await permissionRecordReconciliation.stop().catch(() => undefined);
    await safeCloseDatabase(databaseHandle);
    throw error;
  }

  // The security audit sealer (ADR 0080 §6). In a converted installation it runs in the audit worker,
  // as the sealer role, and never here: the runtime role holds no privilege sealing needs (ADR 0084
  // P4). Only in single-role mode, where this process's role owns the audit, does the API still seal
  // in its own process, as before, while holding the claim; an audit worker connected with the same
  // role takes turns through the same claim. It never blocks a request, and its failures are logged
  // as fixed lines: the actions it seals never depend on it.
  const sealsInProcess = await databaseHandle.ownsSecurityAudit();
  const securityAuditSealer = sealsInProcess
    ? databaseHandle.startSecurityAuditSealer()
    : undefined;
  // The common-password list (ADR 0101 §4), loaded and checked once now. A missing or damaged list
  // doesn't stop the API: sign-in still works, and every attempt to set a password is refused until
  // the list is restored. One fixed line says which, never a path.
  // The breach check (ADR 0101 §6): one fixed line, naming the service but never its address.
  const breachCheckSetting = config.passwordBreachCheck ?? PASSWORD_BREACH_CHECK_OFF;
  console.error(
    breachCheckSetting.mode === "off"
      ? "The password breach check is off (ADR 0101 §6)."
      : `The password breach check is on: ${describePasswordBreachCheckService(breachCheckSetting)} (ADR 0101 §6).`,
  );
  const passwordList = passwordListStatus(options.passwordListLocation);
  console.error(
    passwordList.state === "ready"
      ? `The common-password list is loaded: ${passwordList.entries.toLocaleString("en-US")} entries (ADR 0101).`
      : `[PASSWORD_LIST_UNAVAILABLE] ${describePasswordListFailure(passwordList.failure)} Setting or resetting a password is refused until it is restored; sign-in is unaffected. Run Doctor.`,
  );
  console.error(
    sealsInProcess
      ? "Security audit sealing runs in this process: single-role mode, so the API's database role owns the audit (ADR 0084)."
      : "Security audit sealing runs in the audit worker, as its own database role (ADR 0084 P4); this process does not seal.",
  );

  console.error(encryptionStatusLine(await encryption.checkKeys()));

  // Account event delivery (ADR 0075 §3; plan task 11): only to modules running in this process,
  // and only once startup has completed. Any other API process delivers to a consumer only when this
  // one does not hold it. Its failures are logged as fixed lines; a failing module never makes the
  // platform not ready and never slows Account changes.
  const accountEventDispatcher = databaseHandle.startAccountEventDispatcher({
    subscriptions: moduleRuntime.accountEventSubscriptions,
  });

  // Now and then hourly, expired sessions and verification rows are deleted, and what an earlier
  // release stored about a client is reduced (ADR 0081 §1). No request depends on it: an expired row
  // is refused whether or not it is still stored.
  const identityExpirySweep = startIdentityExpirySweep({ db: databaseHandle.identity });

  // Memoizes one shared promise rather than a boolean flag: a boolean only prevents a *second*
  // cleanup from starting, but a caller that arrives while the first cleanup is still in flight
  // would previously get an already-resolved `undefined` immediately, before the listener had
  // actually drained or the pool had actually closed. Storing the promise itself means every
  // caller — concurrent or sequential — awaits the exact same drain-then-close operation and
  // observes it complete (or fail) exactly once. Realtime subscriptions are closed *before* HTTP
  // drain begins: they are intentionally long-lived HTTP responses and would otherwise keep every
  // clean shutdown open until the forced-drain deadline. Order matters, and is now additionally
  // load-bearing for modules' databases: the HTTP listener is drained and closed first so
  // no new or in-flight request can reach a module handler while the module runtime is stopping;
  // then the module runtime stops — its stop hooks may still use `services.database`, which is
  // safe because the pool is not yet closed; only then does the shared pool close, so no module
  // code can run against it afterward. Unlike the startup-cleanup paths above, a module-stop
  // failure here is not swallowed — it is a genuine shutdown result a caller should observe — but
  // database cleanup still always runs first, so a stop failure never leaves the pool open.
  const drainTimeoutMs = options.drainTimeoutMsOverride ?? HTTP_DRAIN_TIMEOUT_MS;
  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    if (!shutdownPromise) {
      shuttingDown = true;
      shutdownPromise = (async () => {
        // Close long-lived streams so HTTP can drain, but leave publishers active until the drain
        // completes: an in-flight module command may still commit and publish its resulting state.
        // `moduleRuntime.stop()` deactivates publishers immediately before stop hooks run.
        moduleRuntime.realtime.closeSubscriptions();
        const drainOutcome = await drainHttpServer(server, drainTimeoutMs);
        // Delivery stops before any module's `stop` hook runs (ADR 0075 §3): an in-flight handler
        // finishes or reaches its deadline, and every claim is released.
        await accountEventDispatcher.stop().catch(() => undefined);
        let moduleStopError: unknown;
        try {
          await moduleRuntime.stop();
        } catch (error) {
          moduleStopError = error;
        }
        // After the module runtime has stopped, so a `stop` hook may still use its storage
        // facade, and before the pool closes, matching the existing ordering discipline exactly.
        await safeCloseStorage(storageProvider);
        await safeCloseMail(mailProvider);
        // Its in-flight pass finishes (or rolls back) and its claim is released before the pool
        // closes. A sealer that cannot stop cleanly must never keep the pool open.
        // Every request has been answered, so every boundary record has been handed over: write
        // them and the last suppression summaries, then let the sealer seal them.
        await securityAuditRecorder.stop().catch(() => undefined);
        // A retry of the module inventory must not run against a closing pool.
        await moduleInventoryReconciliation.stop().catch(() => undefined);
        await moduleRequestResults.stop();
        await platformUpdateResults.stop();
        await permissionRecordReconciliation.stop().catch(() => undefined);
        await identityExpirySweep.stop();
        await securityAuditSealer?.stop().catch(() => undefined);
        await safeCloseDatabase(databaseHandle);
        // Every stage above ran regardless of what the earlier ones did, so a drain timeout or a
        // module-stop failure can never leave the pool open. Both failures are reported together,
        // as fixed metadata: a forced drain is a genuine shutdown failure, not a success.
        if (drainOutcome === "forced" || moduleStopError) {
          throw new ApiShutdownError(
            drainOutcome === "forced",
            moduleStopError === undefined ? undefined : moduleStopError,
          );
        }
      })();
    }
    return shutdownPromise;
  };

  moduleRequestResults.follow();
  platformUpdateResults.follow();

  return Object.freeze({ app, server, shutdown });
}

/**
 * Wires `SIGINT`/`SIGTERM` to `running.shutdown()` and only then exits — extracted from `main()`
 * so it can be exercised directly in tests with a fake `running`/`exit`, without sending a real
 * process signal or invoking the real `process.exit` (which would terminate the test runner
 * itself). Production composition (`main()`, below) calls this with real `process.exit`.
 */
export function installShutdownSignalHandlers(
  running: Pick<RunningApi, "shutdown">,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  let signalReceived = false;
  const handleSignal = (): void => {
    if (signalReceived) {
      return;
    }
    signalReceived = true;
    running
      .shutdown()
      .then(() => exit(0))
      .catch(() => exit(1));
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);
}

/**
 * Turns one deployment environment into this process's startup inputs.
 *
 * Every host infrastructure value comes from `loadHostConfiguration` — the same function
 * `pnpm doctor` calls with the same environment — so the runtime and the diagnostic that reports on
 * it can never disagree about what this deployment is configured to use. Only the two values that
 * describe *this listener* rather than the host's infrastructure are read here.
 */
/**
 * The API refuses to start with the owner role's credential in its environment (ADR 0084 §6): it
 * loads module code, and nothing that loads module code may hold the credential that can alter the
 * schema and the audit's protections. Only the migration commands read it.
 */
export class ApiEnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiEnvironmentError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** The database refused the logins of modules the API was about to start (ADR 0153 §7). Carries only
 * the ids of modules discovery has already validated. */
export class ModuleSignInError extends Error {
  readonly moduleIds: readonly string[];

  constructor(moduleIds: readonly string[]) {
    super("The database refused a module's own login.");
    this.name = "ModuleSignInError";
    this.moduleIds = Object.freeze([...moduleIds]);
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function readConfigFromEnvironment(processEnvironment: HostEnvironment): {
  readonly input: Parameters<typeof createApiRuntimeConfig>[0];
  readonly environment: "development" | "production";
  readonly moduleSecrets: ModuleSecretSource;
  readonly modulesDirectory: string | undefined;
  readonly installationReportFile: string | undefined;
  readonly encryptionKeyDirectory: string | undefined;
  readonly setupDirectory: string | undefined;
  readonly moduleRequestsDirectory: string | undefined;
  readonly backupRequestsDirectory: string | undefined;
  readonly buildRevision: string | undefined;
} {
  const host = loadHostConfiguration(processEnvironment);
  if (host.migrationCredentialPresent) {
    throw new ApiEnvironmentError(MIGRATION_CREDENTIAL_IN_API_MESSAGE);
  }
  if (host.sealerCredentialPresent) {
    throw new ApiEnvironmentError(SEALER_CREDENTIAL_IN_API_MESSAGE);
  }
  if (host.backupCredentialPresent) {
    throw new ApiEnvironmentError(BACKUP_CREDENTIAL_IN_API_MESSAGE);
  }
  return {
    environment: host.environment,
    input: {
      clientAddress: host.clientAddress,
      databaseTransport: host.databaseTransport,
      databaseUrl: host.databaseUrl,
      host: processEnvironment.EKKLESIA_API_HOST,
      identity: host.identity,
      mail: host.mail,
      mailDirectory: host.mailDirectory,
      moduleDatabaseSecret: host.moduleDatabaseSecret,
      passwordBreachCheck: host.passwordBreachCheck,
      port: processEnvironment.EKKLESIA_API_PORT,
      storage: host.storage,
    },
    moduleSecrets: host.moduleSecrets,
    modulesDirectory: host.modulesDirectory,
    installationReportFile: host.installationReportFile,
    encryptionKeyDirectory: host.encryptionKeyDirectory,
    setupDirectory: host.setupDirectory,
    moduleRequestsDirectory: host.moduleRequestsDirectory,
    backupRequestsDirectory: host.backupRequestsDirectory,
    buildRevision: processEnvironment.EKKLESIA_BUILD_REVISION,
  };
}

export async function main(): Promise<void> {
  switchOffIdentityTelemetry(process.env);
  // Before anything is written: no line of the API's log, whoever writes it, carries an encrypted
  // value (ADR 0081 §12).
  guardLogStream(process.stdout);
  guardLogStream(process.stderr);
  const {
    environment,
    input,
    moduleSecrets,
    modulesDirectory,
    installationReportFile,
    encryptionKeyDirectory,
    setupDirectory,
    moduleRequestsDirectory,
    backupRequestsDirectory,
    buildRevision,
  } = readConfigFromEnvironment(process.env);
  const config = createApiRuntimeConfig(input, { environment });
  const running = await startApi(config, {
    backupRequestsDirectory,
    buildRevision,
    configuredModulesDirectory: modulesDirectory,
    encryptionKeyDirectory,
    installationReportFile,
    moduleRequestsDirectory,
    moduleSecrets,
    setupDirectory,
  });

  const address = running.server.address();
  const boundPort = address && typeof address === "object" ? address.port : config.port;
  console.log(`Ekklesia API listening on ${config.host}:${boundPort}`);

  installShutdownSignalHandlers(running);
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

/** How many of a module start failure's issues are printed; the rest are counted. */
const START_FAILURE_ISSUES_SHOWN = 20;

/**
 * What the API prints when it cannot start, one line each. Every line is fixed text chosen by code,
 * or a value it has validated: it names a variable, never its value, and never prints an error's
 * cause, stack, or free text.
 *
 * - **The environment** (`ApiEnvironmentError`): its message, which names a variable.
 * - **The breach-check setting:** its code and fixed message.
 * - **Modules' database logins** (ADR 0153): a missing or malformed secret, as its code and fixed
 *   message, or the ids of the modules the database refused.
 * - **A module that could not be loaded, registered, or started** (`ModuleRuntimeError`, #292):
 *   - each issue's module id, code, and phase;
 *   - the id is printed only if it is a valid module id, and the code and phase are fixed values;
 *   - the issue's message is never printed: it can echo module-supplied values, such as the id
 *     or version its runtime declared. Doctor never loads module code, so this is where an
 *     operator learns which module stopped the API, and why. So does an update of the platform, which
 *     reads exactly these lines (`update_modules_not_started` in deploy/ekklesia-install).
 * - **Anything else:** one fixed line.
 */
export function startFailureLines(error: unknown): readonly string[] {
  if (error instanceof ApiEnvironmentError) {
    return Object.freeze([error.message]);
  }
  if (error instanceof PasswordBreachCheckSettingError) {
    return Object.freeze([`[${error.code}] ${error.message}`]);
  }
  if (error instanceof MailDirectoryError) {
    return Object.freeze([
      `Ekklesia API failed to start: [${error.code}] ${error.message}`,
      "Dashboard mail's directory holds files the API will not trust. Run pnpm doctor for the check, and see deploy/README.md for how the directory is prepared.",
    ]);
  }
  if (error instanceof DatabaseRoleError) {
    return Object.freeze([`Ekklesia API failed to start: [${error.code}] ${error.message}`]);
  }
  if (error instanceof ModuleSignInError) {
    return Object.freeze([
      `Ekklesia API failed to start: the database refused the login of ${error.moduleIds.length === 1 ? "module" : "modules"} ${error.moduleIds.join(", ")}.`,
      "Provision the database roles again (in development, pnpm database:provision), then start the API again. A module is never started on another role instead (ADR 0153).",
    ]);
  }
  if (error instanceof ModuleRuntimeError) {
    const shown = error.issues.slice(0, START_FAILURE_ISSUES_SHOWN);
    return Object.freeze([
      "Ekklesia API failed to start: an installed module could not be loaded, registered, or started.",
      ...shown.map(
        (issue) =>
          `Module ${moduleIdSchema.safeParse(issue.moduleId).success ? issue.moduleId : "(invalid id)"}: ${issue.code} (${issue.phase}).`,
      ),
      ...(error.issues.length > shown.length
        ? [`… and ${error.issues.length - shown.length} more.`]
        : []),
      "Update or remove that module's package, then start the API again. pnpm doctor does not load module code, so it cannot show this.",
    ]);
  }
  return Object.freeze(["Ekklesia API failed to start."]);
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    for (const line of startFailureLines(error)) {
      console.error(line);
    }
    process.exitCode = 1;
  });
}
