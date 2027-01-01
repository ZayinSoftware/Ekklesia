import {
  capabilityIdSchema,
  EMPTY_MODULE_SECRET_SOURCE,
  isClassifiedManifest,
  isVersionCompatible,
  logicalBucketIdSchema,
  type ModuleSecretSource,
  manifestPlatformRangePrecedesManifestVersion,
  moduleConfigurationKeySchema,
  moduleIdSchema,
  moduleTablePrefix,
  nextMinorVersion,
  permissionIdSchema,
  semanticVersionRangeSchema,
  semanticVersionSchema,
} from "@ekklesia/contracts";
import { getTableName } from "drizzle-orm";
import {
  type AccountIdentifierDiagnosis,
  readAccountIdentifierDiagnosis,
} from "../account/identifier-diagnosis.js";
import { readSecurityAuditDiagnosis, type SecurityAuditDiagnosis } from "../audit/diagnosis.js";
import { readSecurityAuditHostEvidence } from "../audit/host-evidence.js";
import {
  createAuthorizationDrizzleDatabase,
  createPermissionReview,
  type ObservedPermission,
  type PermissionRegistry,
  PermissionRegistryError,
  type PermissionReviewItem,
  PROTECTED_LEVEL_REFUSAL_MESSAGES,
  protectedLevelRefusal,
} from "../authorization/index.js";
import { type ModuleDatabaseAccess, moduleDatabaseAccess } from "../database/module-roles.js";
import { checkModuleSignIns } from "../database/module-sign-in.js";
import { createValidatedPostgresPool, type PostgresPoolOptions } from "../database/pool.js";
import {
  type DatabaseRoleDiagnosis,
  readDatabaseRoleDiagnosis,
} from "../database/role-diagnosis.js";
import { DatabaseRoleError } from "../database/roles.js";
import {
  assertProductionDatabaseTransport,
  createDatabaseTransportPolicy,
  type DatabaseTransportEnvironment,
  DatabaseTransportError,
  type DatabaseTransportPolicyInput,
  describeDatabaseTransport,
} from "../database/transport.js";
import { diagnoseEncryption, type EncryptionDiagnosis } from "../encryption/diagnosis.js";
import { localKeyProviderFor } from "../encryption/local-provider.js";
import { type EventLogDiagnosis, readEventLogDiagnosis } from "../events/log.js";
import type { HostAuditEvidenceInput } from "../host/index.js";
import {
  ClientAddressConfigError,
  type ClientAddressConfigInput,
  createClientAddressConfig,
  TRUSTED_CLIENT_ADDRESS_HEADER,
} from "../identity/client-address.js";
import {
  type CreateIdentityConfigOptions,
  createIdentityConfig,
  IdentityConfigError,
} from "../identity/config.js";
import { identityAdapterSchema } from "../identity/schema.js";
import {
  createDashboardMailAddressRules,
  createDashboardMailStore,
  createMailProviderConfig,
  createSmtpMailProvider,
  type DashboardMailState,
  describeMailProvider,
  MailConfigError,
  MailDirectoryError,
  type MailProviderConfig,
  type MailProviderConfigInput,
  mailFailureRefusal,
  mailInternalHosts,
  resolveMailDirectorySetting,
} from "../mail/index.js";
import {
  createPostgresMigrationDatabase,
  type DiscoverAllMigrationsOptions,
  discoverAllMigrations,
  type MigrationDatabase,
  type MigrationPlanResult,
  MigrationRunnerError,
  PostgresMigrationDatabaseError,
  type PostgresMigrationDatabaseOptions,
  planModuleMigrations,
} from "../migrations/index.js";
import {
  type ClassifiedPermission,
  composeObservedPermissions,
  composePlatformPermissionClassification,
  composePlatformPermissionRegistry,
  createModuleConfigurationDatabase,
  createModuleConfigurationStore,
  createModuleInventoryView,
  createModuleLifecycleDatabase,
  createModuleLifecycleStore,
  createModuleUiPublicationRegistry,
  type DiscoveredModule,
  discoverModuleSchemas,
  discoverModules,
  isConfigurationBlockedDetail,
  isStorageBlockedDetail,
  type ModuleConfigurationSettings,
  ModuleDiscoveryError,
  type ModuleDiscoveryOptions,
  type ModuleEligibility,
  type ModuleLifecycleConfiguration,
  type ModuleMigrationAggregate,
  ModulePermissionCompositionError,
  type ModuleSchemaAggregate,
  observedModuleState,
  readModuleInventory,
  resolveModuleEligibility,
} from "../modules/index.js";
import {
  describePasswordBreachCheckService,
  type PasswordBreachCheckSetting,
  PasswordBreachCheckSettingError,
  parsePasswordBreachCheckSetting,
  probePasswordBreachCheck,
} from "../password-breach/index.js";
import type { PasswordBreachProbeResult } from "../password-breach/probe.js";
import {
  describePasswordListFailure,
  PASSWORD_LIST_PIN,
  type PasswordListStatus,
  passwordListStatus,
} from "../password-list/index.js";
import {
  createS3StorageProvider,
  createStorageProviderConfig,
  describeStorageProvider,
  physicalBucketName,
  StorageConfigError,
  type StorageProviderConfig,
  type StorageProviderConfigInput,
} from "../storage/index.js";
import {
  type AccountIdentifierCheckId,
  accountIdentifierChecks,
  skippedAccountIdentifierChecks,
  unavailableAccountIdentifierChecks,
} from "./account-identifier-checks.js";
import {
  type BackupRecentCheckId,
  backupRecentCheck,
  unreadableBackupRecentCheck,
} from "./backup-recent-check.js";
import {
  type BackupStorageCheckId,
  backupStorageCheck,
  unreadableBackupStorageCheck,
} from "./backup-storage-check.js";
import { type BuildIdentity, describeBuildIdentity } from "./build-identity.js";
import {
  type CertificatesCheckId,
  certificatesCheck,
  unreadableCertificatesCheck,
} from "./certificates-check.js";
import {
  type DatabaseRoleCheckId,
  databaseRoleChecks,
  type ModuleSignIns,
  skippedDatabaseRoleChecks,
  unavailableDatabaseRoleChecks,
} from "./database-role-checks.js";
import {
  type EncryptionCheck,
  type EncryptionCheckId,
  type EncryptionReading,
  encryptionChecks,
} from "./encryption-checks.js";
import {
  type EventLogCheckId,
  eventLogChecks,
  skippedEventLogChecks,
  unavailableEventLogChecks,
} from "./event-log-checks.js";
import {
  type InstallationReportReading,
  readInstallationReportFile,
} from "./installation-report.js";
import { dashboardMailStateCheck, mailRefusalWords } from "./mail-checks.js";
import {
  type ManagedProxyCheckId,
  managedProxyCheck,
  publicCertificatesCheck,
  unreadableManagedProxyChecks,
} from "./managed-proxy-check.js";
import {
  type PermissionReviewCheckId,
  permissionReviewCheck,
  permissionReviewLinkOrigin,
  skippedPermissionReviewCheck,
  unreadablePermissionReviewCheck,
} from "./permission-review-check.js";
import {
  type PlatformUpdateCheckId,
  platformUpdateCheck,
  unreadablePlatformUpdateCheck,
} from "./platform-update-check.js";
import { type ReleaseMigrationState, releaseMigrationState } from "./release-migrations.js";
import { type RemoteProxyCheckId, remoteProxyCheck } from "./remote-proxy-check.js";
import {
  moduleInventoryCheck,
  type SecurityAuditCheckId,
  securityAuditChecks,
  securityAuditOffHostAnchors,
  skippedSecurityAuditChecks,
  unavailableSecurityAuditChecks,
} from "./security-audit-checks.js";
import {
  type StorageEncryptionCheckId,
  storageEncryptionCheck,
  unreadableStorageEncryptionCheck,
} from "./storage-encryption-check.js";

export type DoctorCheckId =
  | "database.transport"
  | DatabaseRoleCheckId
  | "platform.build"
  | "platform.runtime"
  | PlatformUpdateCheckId
  | "modules.discovery"
  | "modules.dependencies"
  | "modules.compatibility"
  | "modules.permissions"
  | "modules.lifecycle"
  | "modules.configuration"
  | "schemas.discovery"
  | "migrations.discovery"
  | "postgresql.connection"
  | "postgresql.plan"
  | "identity.configuration"
  | "identity.client-address"
  | "identity.password-list"
  | "identity.breach-check"
  | "object-storage.integration"
  | "object-storage.bindings"
  | "outbound-email.configuration"
  | EncryptionCheckId
  | StorageEncryptionCheckId
  | BackupStorageCheckId
  | BackupRecentCheckId
  | RemoteProxyCheckId
  | ManagedProxyCheckId
  | CertificatesCheckId
  | SecurityAuditCheckId
  | EventLogCheckId
  | AccountIdentifierCheckId
  | PermissionReviewCheckId;

export type DoctorCheckStatus = "failure" | "pass" | "skipped" | "warning";
export type DoctorResult = "not-ready" | "ready" | "ready-with-warnings";

export interface DoctorCheck {
  readonly details: readonly string[];
  readonly id: DoctorCheckId;
  readonly status: DoctorCheckStatus;
  readonly summary: string;
}

export interface DoctorReport {
  readonly checks: readonly DoctorCheck[];
  readonly result: DoctorResult;
}

export interface DoctorIdentityConfigurationOptions {
  readonly baseUrl?: string | undefined;
  readonly dashboardOrigin?: string | undefined;
  readonly environment?: CreateIdentityConfigOptions["environment"];
  readonly publicSignupEnabled?: string | undefined;
  readonly secret?: string | undefined;
  readonly trustedOrigins?: readonly string[] | undefined;
}

export interface DoctorOptions {
  readonly clientAddress?: ClientAddressConfigInput | undefined;
  /** `EKKLESIA_PASSWORD_BREACH_CHECK`, raw (ADR 0101 §6): validated and probed here. Unset is off. */
  readonly passwordBreachCheck?: string | undefined;
  /** Core's own migrations, where the platform is installed. Never derived from the modules
   * directory: installed modules live in installation-owned storage, anywhere at all (ADR 0048). */
  readonly coreMigrationsDirectory: string;
  /** The environment the executable resolved, used only for transport policy evaluation; identity
   * configuration keeps its own `identityConfiguration.environment` for the same purpose. */
  readonly databaseEnvironment?: DatabaseTransportEnvironment | undefined;
  readonly databaseTransport?: DatabaseTransportPolicyInput | undefined;
  readonly databaseUrl?: string | undefined;
  readonly identityConfiguration?: DoctorIdentityConfigurationOptions | undefined;
  readonly moduleDiscovery: ModuleDiscoveryOptions;
  /** Where deployment-supplied module secrets come from, so Doctor's answer about a required secret
   * matches what `startApi` would resolve. Omitted supplies nothing — Doctor then reports every
   * required secret as missing, which is only the honest answer for a deployment that has actually
   * set none, so an executable must pass the same source it would give the runtime. */
  readonly moduleSecrets?: ModuleSecretSource;
  /**
   * The host's object-storage settings as the executable read them, validated here.
   *
   * **Raw input**, for the same reason `mailConfiguration` below is raw: a half-configured provider
   * is precisely the thing an operator runs Doctor to find, so Doctor has to be the one that
   * validates it and reports the sanitized code. A pre-validated option meant a bad value threw
   * before a report existed, and — because the executable then had to validate it itself — meant
   * `pnpm doctor` simply never passed one at all, reporting configured storage as absent.
   */
  readonly storageConfiguration?: StorageProviderConfigInput | undefined;
  /**
   * The host's outbound mail settings as the executable read them, validated here.
   *
   * Deliberately **raw input**, exactly like `identityConfiguration` and `storageConfiguration`: a
   * malformed SMTP setting is precisely the thing an operator runs Doctor to find, so Doctor has to
   * be the one that validates it and reports the sanitized code. A pre-validated option would mean
   * a bad value crashed the command instead of appearing in its report.
   */
  readonly mailConfiguration?: MailProviderConfigInput | undefined;
  /** `EKKLESIA_MAIL_DIR`, raw (ADR 0107): where Dashboard mail's settings live. Validated here. */
  readonly mailDirectory?: string | undefined;
  readonly runtimeRange: string;
  readonly runtimeVersion: string;
  /** What this platform is: a release, or a development build of a line (ADR 0082). Omitted by
   * callers that have no build to describe; the check is then skipped. */
  readonly build?: BuildIdentity | undefined;
  /** Whether `EKKLESIA_MIGRATION_DATABASE_URL`, the owner role's credential, is in this process's
   * environment. Doctor loads module code, so it must not hold it (ADR 0084 §6). */
  readonly migrationCredentialInEnvironment?: boolean | undefined;
  /** Whether `EKKLESIA_SEALER_DATABASE_URL`, the audit worker's credential, is in this process's
   * environment. Doctor loads module code, so it must not hold it either (ADR 0084 P4). */
  readonly sealerCredentialInEnvironment?: boolean | undefined;
  /** Whether `EKKLESIA_BACKUP_DATABASE_URL`, the backup role's credential, is in this process's
   * environment. Doctor loads module code, so it must not hold it either (ADR 0102 §6). */
  readonly backupCredentialInEnvironment?: boolean | undefined;
  /** `EKKLESIA_MODULE_DATABASE_SECRET`, raw (ADR 0153 §2): Doctor signs in as each module with it,
   * exactly as the API does before it starts them. */
  readonly moduleDatabaseSecret?: string | undefined;
  /** Where the security audit's public evidence lies on this host (`loadHostConfiguration`'s
   * `audit`): the checkpoint file's directory and the signing key's public key file. Never the
   * private key, which only the audit worker reads (ADR 0084 §6, #197). */
  readonly auditEvidence?: HostAuditEvidenceInput | undefined;
  /** `EKKLESIA_ENCRYPTION_KEY_DIR`, raw (ADR 0081 §4): the directory that holds the root key file.
   * Unset on an installation that has no root key. The file is read only when a key is recorded. */
  readonly encryptionKeyDirectory?: string | undefined;
  /** `EKKLESIA_INSTALLATION_REPORT_FILE`, raw: the installer's report on this host (ADR 0102 §3),
   * which `storage.encryption` reads. Unset or blank in a manual deployment, which skips the check. */
  readonly installationReportFile?: string | undefined;
}

export interface DoctorDependencies {
  /** Synchronous, matching the real implementation: pure in-memory composition over an
   * already-discovered module list, never re-discovering modules itself. */
  readonly composePermissions: (modules: readonly DiscoveredModule[]) => PermissionRegistry;
  readonly createMigrationDatabase: (
    connectionString: string,
    options: PostgresMigrationDatabaseOptions,
  ) => MigrationDatabase;
  readonly discoverMigrations: (
    options: DiscoverAllMigrationsOptions,
  ) => Promise<ModuleMigrationAggregate>;
  readonly discoverModules: (
    options: ModuleDiscoveryOptions,
  ) => Promise<readonly DiscoveredModule[]>;
  readonly discoverSchemas: (options: ModuleDiscoveryOptions) => Promise<ModuleSchemaAggregate>;
  /** Reads the stored module enablement configuration read-only. Separated behind the dependency
   * boundary like every other I/O Doctor performs, so the whole report stays exercisable without a
   * database. */
  readonly readModuleLifecycle: (
    connectionString: string,
    options: PostgresPoolOptions,
  ) => Promise<ModuleLifecycleConfiguration>;
  /** Reads the stored module configuration read-only, behind the same dependency boundary as every
   * other I/O Doctor performs. */
  readonly readModuleConfiguration: (
    connectionString: string,
    options: PostgresPoolOptions,
  ) => Promise<ModuleConfigurationSettings>;
  /** Reads the recorded module inventory read-only, or `undefined` before migration 0017. */
  readonly readModuleInventory: (
    connectionString: string,
    options: PostgresPoolOptions,
  ) => Promise<
    | readonly {
        readonly moduleId: string;
        readonly version: string;
        readonly blockedReason: string | null;
      }[]
    | undefined
  >;
  /** Reads the security audit's state read-only (ADR 0080 slice 1), behind the same dependency
   * boundary as every other I/O Doctor performs. Never writes a record. */
  readonly readSecurityAudit: (
    connectionString: string,
    options: PostgresPoolOptions,
    evidence?: HostAuditEvidenceInput,
  ) => Promise<SecurityAuditDiagnosis>;
  /** Reads the event log's state read-only (ADR 0075 slice 2, ADR 0085 §2.6), behind the same
   * dependency boundary as every other I/O Doctor performs. Never reads an event's payload. */
  readonly readEventLog: (
    connectionString: string,
    options: PostgresPoolOptions,
  ) => Promise<EventLogDiagnosis>;
  /** Reads the database's encoding and counts the Accounts strict identifier handling refuses,
   * read-only (ADR 0100, step 273a), behind the same dependency boundary as every other I/O Doctor
   * performs. Counts only: never an identifier. */
  readonly readAccountIdentifiers: (
    connectionString: string,
    options: PostgresPoolOptions,
  ) => Promise<AccountIdentifierDiagnosis>;
  /** Reads platform encryption's state read-only, and checks each stored key against the root key in
   * `keyDirectory` (ADR 0081 §3 and §4), or `undefined` before migration 0028. Decrypts nobody's
   * data. Behind the same dependency boundary as every other I/O Doctor performs. */
  readonly readEncryption: (
    connectionString: string,
    options: PostgresPoolOptions,
    keyDirectory: string | undefined,
  ) => Promise<EncryptionDiagnosis | undefined>;
  /**
   * What waits for an administrator's review, read-only (ADR 0093, ADR 0097 §11; task 19d): the
   * review's own items (`createPermissionReview`), from the permission records, read as the runtime
   * role, against what the installed software declares. Behind the same dependency boundary as every
   * other I/O Doctor performs. Never writes, and never records anything.
   */
  readonly readPermissionReview: (
    connectionString: string,
    options: PostgresPoolOptions,
    input: PermissionReviewInput,
  ) => Promise<readonly PermissionReviewItem[]>;
  /** Reads roles, ownership, and grants from the catalogs, read-only (ADR 0084, P1a), behind the
   * same dependency boundary as every other I/O Doctor performs. */
  readonly readDatabaseRoles: (
    connectionString: string,
    options: PostgresPoolOptions,
  ) => Promise<DatabaseRoleDiagnosis>;
  /** Signs in once as each module, and says which were refused (ADR 0153 §7). */
  readonly checkModuleSignIns: typeof checkModuleSignIns;
  readonly planMigrations: (options: {
    readonly aggregate: ModuleMigrationAggregate;
    readonly database: MigrationDatabase;
  }) => Promise<MigrationPlanResult>;
  readonly runtimeSatisfies: (version: string, range: string) => boolean;
  /** Reads the bundled common-password list's status (ADR 0101 §4): the file, checked against its
   * pin, offline. Optional, defaulting to the bundled list, so a test can give a damaged one. */
  readonly readPasswordList?: () => PasswordListStatus;
  /** Probes the breach check's service with a fixed prefix (ADR 0101 §7). Optional, defaulting to
   * the real probe, behind the dependency boundary so the report is exercisable with no network. */
  readonly probePasswordBreachCheck?: (
    setting: PasswordBreachCheckSetting & { readonly mode: "on" },
  ) => Promise<PasswordBreachProbeResult>;
  /** Probes the configured storage provider for reachability. Behind the dependency boundary like
   * every other I/O Doctor performs, so the whole report stays exercisable without a network. */
  readonly probeStorage: (config: StorageProviderConfig) => Promise<void>;
  /** Opens an SMTP connection, authenticates when credentials are configured, and closes —
   * **sending nothing**. Behind the dependency boundary like every other I/O Doctor performs. */
  readonly probeMail: (
    config: MailProviderConfig,
    options?: {
      /** Dashboard-configured mail only: probe it held to the same outbound address rules a send
       * is, through the same transport (ADR 0107, D7). */
      readonly internalHosts?: readonly string[];
    },
  ) => Promise<void>;
  /**
   * Reads Dashboard mail's state read-only, and the settings to probe when its gate allows them.
   * Never reconciles, removes, or writes anything. Optional: absent means the runtime's reader.
   */
  readonly readDashboardMail?: (input: {
    readonly directory: string;
    readonly database:
      | { readonly connectionString: string; readonly options: PostgresPoolOptions }
      | undefined;
  }) => Promise<{ readonly state: DashboardMailState; readonly config?: MailProviderConfig }>;
  /** Reads and validates the installation report (ADR 0102 §3). Optional, defaulting to the file
   * named by `installationReportFile`, so a test can hand over any reading without a file. */
  readonly readInstallationReport?: (
    file: string | undefined,
  ) => Promise<InstallationReportReading>;
}

const doctorPostgresTimeoutMs = 10_000;
const checksumPattern = /^[a-f0-9]{64}$/u;
const migrationIdentityPattern =
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*:\d{4,}_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;

/** Opens its own short-lived connection, reads, and always closes it — Doctor never leaves a pool
 * behind, and never shares one with the migration planner's, whose lifetime it does not control. */
async function readModuleLifecycleForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
): Promise<ModuleLifecycleConfiguration> {
  const { close, db } = createModuleLifecycleDatabase(connectionString, options);
  try {
    return await createModuleLifecycleStore(db).readConfiguration();
  } finally {
    await close().catch(() => undefined);
  }
}

/** The recorded module inventory, or `undefined` when its table does not exist yet (migration 0017
 * not applied). Its own short-lived pool, always closed. */
async function readModuleInventoryForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
): Promise<
  | readonly {
      readonly moduleId: string;
      readonly version: string;
      readonly blockedReason: string | null;
    }[]
  | undefined
> {
  const { close, pool } = createValidatedPostgresPool(connectionString, options);
  try {
    const exists = await pool.query<{ present: boolean }>(
      "SELECT to_regclass('public.ekklesia_core_module_inventory') IS NOT NULL AS present",
    );
    if (exists.rows[0]?.present !== true) {
      return undefined;
    }
    return await readModuleInventory(createModuleInventoryView(pool));
  } finally {
    await close().catch(() => undefined);
  }
}

/** Opens its own short-lived connection, reads, and always closes it — the same discipline
 * `readModuleLifecycleForRuntime` follows. */
async function readModuleConfigurationForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
): Promise<ModuleConfigurationSettings> {
  const { close, db } = createModuleConfigurationDatabase(connectionString, options);
  try {
    return await createModuleConfigurationStore(db).readSettings();
  } finally {
    await close().catch(() => undefined);
  }
}

/** Opens its own short-lived pool, reads, and always closes it, like the readers above. */
async function readSecurityAuditForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
  evidence: HostAuditEvidenceInput = { directory: undefined, publicKeyFile: undefined },
): Promise<SecurityAuditDiagnosis> {
  const { close, pool } = createValidatedPostgresPool(connectionString, options);
  try {
    return await readSecurityAuditDiagnosis(pool, {
      hostEvidence: await readSecurityAuditHostEvidence(evidence),
    });
  } finally {
    await close().catch(() => undefined);
  }
}

/** Opens its own short-lived pool, reads, and always closes it, like the readers above. */
async function readEventLogForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
): Promise<EventLogDiagnosis> {
  const { close, pool } = createValidatedPostgresPool(connectionString, options);
  try {
    return await readEventLogDiagnosis(pool);
  } finally {
    await close().catch(() => undefined);
  }
}

/** What the review is computed against: exactly what `startApi` gives it (`apps/api/src/server.ts`). */
export interface PermissionReviewInput {
  /** The installed software's declarations: Core's and every discovered module's. */
  readonly observed: readonly ObservedPermission[];
  /** Every installed module, enabled or not. */
  readonly installedModules: ReadonlySet<string>;
  /** Scope types every installed module declares, enabled or not. */
  readonly scopeTypeOwners: ReadonlySet<string>;
  /** Scope types the running (eligible) modules declare. */
  readonly declaredScopeTypes: ReadonlySet<string>;
}

/** The review's items, over its own short-lived pool, always closed. Read-only: `list()` never
 * writes, and never records. */
async function readPermissionReviewForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
  input: PermissionReviewInput,
): Promise<readonly PermissionReviewItem[]> {
  const { close, db } = createAuthorizationDrizzleDatabase(connectionString, options);
  try {
    return await createPermissionReview({ db, ...input }).list();
  } finally {
    await close().catch(() => undefined);
  }
}

/** The scope types a set of modules declares (manifest version 10 and later), as `apps/api`'s
 * `declaredScopeTypesOf(scopeDirectoryModules(...))` reads them. */
function scopeTypesDeclaredBy(modules: readonly DiscoveredModule[]): ReadonlySet<string> {
  return new Set(
    modules.flatMap((module) =>
      isClassifiedManifest(module.manifest)
        ? (module.manifest.scopeTypes as readonly { readonly id: string }[]).map((type) => type.id)
        : [],
    ),
  );
}

/** Opens its own short-lived pool, reads, and always closes it, like the readers above. */
async function readAccountIdentifiersForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
): Promise<AccountIdentifierDiagnosis> {
  const { close, pool } = createValidatedPostgresPool(connectionString, options);
  try {
    return await readAccountIdentifierDiagnosis(pool);
  } finally {
    await close().catch(() => undefined);
  }
}

/** Opens its own short-lived pool, reads, and always closes it, like the readers above. */
async function readEncryptionForRuntime(
  connectionString: string,
  options: PostgresPoolOptions,
  keyDirectory: string | undefined,
): Promise<EncryptionDiagnosis | undefined> {
  const { close, pool } = createValidatedPostgresPool(connectionString, options);
  try {
    const { rows } = await pool.query(
      "SELECT to_regclass('public.ekklesia_core_key') IS NOT NULL AS installed",
    );
    if (rows[0]?.installed !== true) return undefined;
    return await diagnoseEncryption(pool, localKeyProviderFor(keyDirectory));
  } finally {
    await close().catch(() => undefined);
  }
}

/** Opens a provider client, probes, and always closes it — Doctor never leaves a connection behind. */
async function probeStorageForRuntime(config: StorageProviderConfig): Promise<void> {
  const provider = createS3StorageProvider(config);
  try {
    await provider.probe();
  } finally {
    await provider.close().catch(() => undefined);
  }
}

/**
 * Opens a transport, verifies, and always closes it — Doctor never leaves a connection behind.
 *
 * `verify()` performs the SMTP handshake and, where credentials are configured, an authentication
 * exchange, then disconnects. It **never sends a message**: a diagnostic that emailed somebody every
 * time an operator ran it would be its own incident.
 */
async function probeMailForRuntime(
  config: MailProviderConfig,
  options: { readonly internalHosts?: readonly string[] } = {},
): Promise<void> {
  const provider = createSmtpMailProvider(
    config,
    {},
    options.internalHosts === undefined
      ? {}
      : { addressRules: createDashboardMailAddressRules({ internalHosts: options.internalHosts }) },
  );
  try {
    await provider.verify();
  } finally {
    await provider.close().catch(() => undefined);
  }
}

/**
 * Dashboard mail's state through the same store the API uses, read-only: `describe()` and the send
 * gate's `authorize()`, never `start()` or reconciliation. Its own short-lived pool, always closed.
 * Without a database the store reports it could not check the records.
 */
async function readDashboardMailForRuntime(input: {
  readonly directory: string;
  readonly database:
    | { readonly connectionString: string; readonly options: PostgresPoolOptions }
    | undefined;
}): Promise<{ readonly state: DashboardMailState; readonly config?: MailProviderConfig }> {
  const created =
    input.database === undefined
      ? undefined
      : createValidatedPostgresPool(input.database.connectionString, input.database.options);
  const pool = created?.pool ?? {
    connect: async () => {
      throw new Error("No database is configured.");
    },
  };
  try {
    const store = createDashboardMailStore({
      directory: input.directory,
      pool,
      transitionWaitMs: 0,
    });
    const state = await store.describe();
    if (state.status !== "ready") {
      return { state };
    }
    const authorization = await store.authorize();
    return authorization.usable ? { config: authorization.config, state } : { state };
  } finally {
    await created?.close().catch(() => undefined);
  }
}

const productionDependencies: DoctorDependencies = Object.freeze({
  composePermissions: composePlatformPermissionRegistry,
  createMigrationDatabase: createPostgresMigrationDatabase,
  discoverMigrations: discoverAllMigrations,
  discoverModules,
  discoverSchemas: discoverModuleSchemas,
  planMigrations: planModuleMigrations,
  probeMail: probeMailForRuntime,
  probeStorage: probeStorageForRuntime,
  readModuleConfiguration: readModuleConfigurationForRuntime,
  readDatabaseRoles: readDatabaseRoleDiagnosis,
  checkModuleSignIns,
  readModuleLifecycle: readModuleLifecycleForRuntime,
  readModuleInventory: readModuleInventoryForRuntime,
  readSecurityAudit: readSecurityAuditForRuntime,
  readEventLog: readEventLogForRuntime,
  readAccountIdentifiers: readAccountIdentifiersForRuntime,
  readEncryption: readEncryptionForRuntime,
  readPermissionReview: readPermissionReviewForRuntime,
  runtimeSatisfies: isVersionCompatible,
});

function plural(count: number, singular: string): string {
  return count === 1 ? singular : `${singular}s`;
}

/**
 * What this platform is. A release passes with its version. A development build passes in
 * development, and is a warning in a production environment: it is not a release, and its line, not
 * one exact version, is what module ranges are checked against.
 */
function platformBuildCheck(
  build: BuildIdentity | undefined,
  environment: DatabaseTransportEnvironment | undefined,
): DoctorCheck {
  if (build === undefined) {
    return freezeCheck("platform.build", "skipped", "Build identity not provided", [
      "No platform build was described to Doctor.",
    ]);
  }
  if (build.channel === "release") {
    return freezeCheck("platform.build", "pass", `Release ${build.version}`, [
      `Platform version ${build.version}${build.revision === undefined ? "" : `, revision ${build.revision.slice(0, 12)}`}.`,
    ]);
  }
  return freezeCheck(
    "platform.build",
    environment === "development" ? "pass" : "warning",
    "Development build, not a release",
    [
      `Version ${describeBuildIdentity(build)}: a development build of the ${build.line} line.`,
      build.compatibleAs === undefined
        ? "It has no valid compatibility target, so no module range is met. A production installation should run a release."
        : `Module ranges are checked as ${build.compatibleAs}, the release whose capabilities it declares. A production installation should run a release.`,
    ],
  );
}

function freezeCheck(
  id: DoctorCheckId,
  status: DoctorCheckStatus,
  summary: string,
  details: readonly string[] = [],
): DoctorCheck {
  return Object.freeze({
    details: Object.freeze([...details]),
    id,
    status,
    summary,
  });
}

export function deriveDoctorResult(checks: readonly DoctorCheck[]): DoctorResult {
  if (checks.some((check) => check.status === "failure")) {
    return "not-ready";
  }
  if (checks.some((check) => check.status === "warning" || check.status === "skipped")) {
    return "ready-with-warnings";
  }
  return "ready";
}

function publishReport(checks: readonly DoctorCheck[]): DoctorReport {
  const frozenChecks = Object.freeze([...checks]);
  return Object.freeze({ checks: frozenChecks, result: deriveDoctorResult(frozenChecks) });
}

/**
 * One line per installed module, plus — for a module that declares browser contributions (ADR 0041)
 * — how many of them have a compatible provider among the installed set.
 *
 * Worth reporting because the failure it names is otherwise silent: a contribution whose target
 * capability nobody provides, or whose provider moved outside its declared range, is simply not
 * published, and an operator sees a screen that renders nothing with no error anywhere. The counts
 * are derived from the same publication registry the API serves from, so this can never disagree
 * with what the running platform would actually publish.
 *
 * And whatever a module uses only if it is there, and doesn't fit in the version that is: it runs as if that weren't
 * installed (ADR 0176 §5), which nobody would see otherwise.
 *
 * Static only, like every other Doctor check: it reports what the *manifests* support and never
 * claims a module is running. Enablement and dependency blocking are the lifecycle check's job.
 */
function safeModuleDetails(modules: readonly DiscoveredModule[]): readonly string[] {
  const publication = createModuleUiPublicationRegistry(modules);
  const compatible = new Set(
    publication
      .listContributions()
      .map((contribution) => `${contribution.moduleId}\u0000${contribution.contributionId}`),
  );
  return modules.map((module) => {
    const id = module.manifest.id;
    const version = module.manifest.version;
    if (
      !moduleIdSchema.safeParse(id).success ||
      !semanticVersionSchema.safeParse(version).success
    ) {
      throw new TypeError("Unsafe module diagnostic value.");
    }
    const off = (module.linksOff ?? []).map((link) => {
      if (
        !(link.kind === "module" ? moduleIdSchema : capabilityIdSchema).safeParse(link.id)
          .success ||
        !semanticVersionSchema.safeParse(link.version).success ||
        !semanticVersionRangeSchema.safeParse(link.range).success
      ) {
        throw new TypeError("Unsafe module diagnostic value.");
      }
      return ` · runs without ${link.id} ${link.version}, which isn't ${link.range}`;
    });
    const name = `${id} ${version}${off.join("")}`;
    const declared = module.contributions.length;
    if (declared === 0) {
      return name;
    }
    const resolved = module.contributions.filter((contribution) =>
      compatible.has(`${id}\u0000${contribution.id}`),
    ).length;
    return `${name} · ${declared} browser contribution${
      declared === 1 ? "" : "s"
    } (${resolved} with a compatible provider)`;
  });
}

function safeMigrationReference(identity: string, checksum: string): string {
  if (!migrationIdentityPattern.test(identity) || !checksumPattern.test(checksum)) {
    throw new TypeError("Unsafe migration diagnostic value.");
  }
  return `${identity} · ${checksum.slice(0, 12)}`;
}

function safeModuleId(value: string): string {
  if (!moduleIdSchema.safeParse(value).success) {
    throw new TypeError("Unsafe module diagnostic value.");
  }
  return value;
}

function safePermissionId(value: string): string {
  if (!permissionIdSchema.safeParse(value).success) {
    throw new TypeError("Unsafe permission diagnostic value.");
  }
  return value;
}

/** Distinguishes the two composition-error families rather than describing a reserved `core.*`
 * declaration as a generic duplicate. Never includes a module directory, manifest path, caught
 * cause, or stack — only the module id and permission id the structured errors already carry,
 * each re-validated before being interpolated (defense in depth against a future drift bug,
 * matching `safeModuleDetails`/`safeMigrationReference` elsewhere in this file); if that
 * re-validation itself fails, this falls back to a fixed generic detail rather than throwing. */
function permissionCompositionFailure(error: unknown): DoctorCheck {
  if (error instanceof ModulePermissionCompositionError) {
    try {
      const moduleId = safeModuleId(error.moduleId);
      const permissionId = safePermissionId(error.permissionId);
      return freezeCheck("modules.permissions", "failure", "Permission composition failed", [
        `Module "${moduleId}" declared permission "${permissionId}" in the reserved core.* namespace.`,
      ]);
    } catch {
      return freezeCheck("modules.permissions", "failure", "Permission composition failed", [
        "A module declared a permission in the reserved core.* namespace.",
      ]);
    }
  }
  if (error instanceof PermissionRegistryError) {
    try {
      const permissionId = safePermissionId(error.permissionId);
      return freezeCheck("modules.permissions", "failure", "Permission composition failed", [
        `Permission "${permissionId}" is declared more than once.`,
      ]);
    } catch {
      return freezeCheck("modules.permissions", "failure", "Permission composition failed", [
        "A permission is declared more than once.",
      ]);
    }
  }
  return freezeCheck("modules.permissions", "failure", "Permission composition failed", [
    "The installed permission declarations could not be composed safely.",
  ]);
}

/**
 * Renders one module's operational state in a form that is safe by construction: only a module id, a
 * semantic version, a fixed state word, a fixed reason code from a closed set, and — for a
 * capability edge — a capability id. Identity values are re-validated before interpolation, exactly
 * like `safeModuleDetails` and `safeMigrationReference` do, so a future drift bug cannot turn this
 * into a disclosure channel. No filesystem path, package name, manifest path, or caught error can
 * reach this line, because none of them is on the record it reads.
 */
function safeLifecycleDetail(entry: ModuleEligibility): string {
  if (
    !moduleIdSchema.safeParse(entry.moduleId).success ||
    !semanticVersionSchema.safeParse(entry.version).success
  ) {
    throw new TypeError("Unsafe module lifecycle diagnostic value.");
  }
  const identity = `${entry.moduleId} ${entry.version}`;
  if (!entry.configured.enabled) {
    return `${identity} · disabled${entry.configured.explicit ? "" : " (default)"}`;
  }
  if (!entry.blocked) {
    return `${identity} · enabled`;
  }
  if (isStorageBlockedDetail(entry.blocked)) {
    // A storage block names the **logical** bucket the module declared — never an endpoint, a
    // credential, or the physical bucket the host maps it to. Re-validated against the same grammar
    // the manifest accepted it under, for the same defense-in-depth reason as every other
    // interpolation here.
    if (!logicalBucketIdSchema.safeParse(entry.blocked.storageBucketId).success) {
      throw new TypeError("Unsafe module lifecycle diagnostic value.");
    }
    return `${identity} · blocked · ${entry.blocked.reason} · ${entry.blocked.storageBucketId}`;
  }
  if (isConfigurationBlockedDetail(entry.blocked)) {
    // A configuration block names the offending **key** and never its value: a key is declared in a
    // public manifest, while a value may be a credential or arbitrary operator-entered text. The key
    // is re-validated against the same grammar the manifest accepted it under, for the same
    // defense-in-depth reason every other interpolation here is.
    if (!moduleConfigurationKeySchema.safeParse(entry.blocked.configurationKey).success) {
      throw new TypeError("Unsafe module lifecycle diagnostic value.");
    }
    return `${identity} · blocked · ${entry.blocked.reason} · ${entry.blocked.configurationKey}`;
  }
  const dependency = entry.blocked.dependency;
  if (!moduleIdSchema.safeParse(dependency.moduleId).success) {
    throw new TypeError("Unsafe module lifecycle diagnostic value.");
  }
  const target =
    dependency.kind === "capability" &&
    dependency.capabilityId !== undefined &&
    capabilityIdSchema.safeParse(dependency.capabilityId).success
      ? `${dependency.capabilityId} (${dependency.moduleId})`
      : dependency.moduleId;
  return `${identity} · blocked · ${entry.blocked.reason} · ${target}`;
}

/**
 * Reports what an operator most wants to know before anything else: which installed modules this
 * deployment would actually run, and why any of them would not.
 *
 * Configuration lives in PostgreSQL, so this check is honestly skipped when `DATABASE_URL` is not
 * configured rather than reporting a default that might not be what is stored. A **disabled** module
 * is a `pass` with a detail line: it is a decision somebody made, not a problem. A **blocked** module
 * is a `warning`: an enabled module that cannot run is an anomaly worth surfacing, and it is exactly
 * the question "why is this module unavailable?" that would otherwise send an operator to the logs.
 */
function moduleLifecycleCheck(entries: readonly ModuleEligibility[]): DoctorCheck {
  const disabled = entries.filter((entry) => !entry.configured.enabled).length;
  const blocked = entries.filter((entry) => entry.blocked !== undefined).length;
  const eligible = entries.filter((entry) => entry.eligible).length;
  const details = [
    `${eligible} eligible · ${disabled} disabled · ${blocked} blocked`,
    ...entries.map(safeLifecycleDetail),
  ];
  if (blocked > 0) {
    return freezeCheck(
      "modules.lifecycle",
      "warning",
      blocked === 1 ? "1 enabled module cannot run" : `${blocked} enabled modules cannot run`,
      details,
    );
  }
  return freezeCheck("modules.lifecycle", "pass", "Module lifecycle resolved", details);
}

/**
 * Reports whether each installed module's configuration would actually let it run — and
 * deliberately reports **nothing about the values themselves**.
 *
 * Not one configuration value is printed, secret or otherwise. A value is operator-entered text that
 * may be an endpoint, a bucket name, or a credential that ended up in the wrong field; a *key* is
 * declared in a public manifest and is safe. So a healthy module renders as a count, and an unhealthy
 * one names the reason and the offending key. That is everything an operator needs to act, and
 * nothing that turns `pnpm doctor` output — which people paste into chat — into a disclosure channel.
 */
function safeConfigurationDetail(entry: ModuleEligibility, declaredCount: number): string {
  if (
    !moduleIdSchema.safeParse(entry.moduleId).success ||
    !semanticVersionSchema.safeParse(entry.version).success
  ) {
    throw new TypeError("Unsafe module configuration diagnostic value.");
  }
  const identity = `${entry.moduleId} ${entry.version}`;
  if (declaredCount === 0) {
    return `${identity} · no configuration declared`;
  }
  const declared = `${declaredCount} ${plural(declaredCount, "key")} declared`;
  if (entry.blocked && isConfigurationBlockedDetail(entry.blocked)) {
    if (!moduleConfigurationKeySchema.safeParse(entry.blocked.configurationKey).success) {
      throw new TypeError("Unsafe module configuration diagnostic value.");
    }
    return `${identity} · ${declared} · ${entry.blocked.reason} · ${entry.blocked.configurationKey}`;
  }
  if (!entry.configured.enabled) {
    // Not evaluated: a disabled module's configuration is not resolved at all, and claiming it is
    // valid would be asserting something nothing checked.
    return `${identity} · ${declared} · not evaluated (disabled)`;
  }
  return `${identity} · ${declared} · valid`;
}

/**
 * The configuration counterpart to `modules.lifecycle`: which installed modules could not run
 * because of their own configuration, and which key is at fault.
 *
 * A module whose configuration is fine, or which declares none, is a `pass` line. A module blocked
 * by configuration is a `warning`, for the same reason a dependency-blocked module is: an enabled
 * module that cannot run is an anomaly an operator should see without reading logs.
 */
function moduleConfigurationCheck(
  entries: readonly ModuleEligibility[],
  declaredCounts: ReadonlyMap<string, number>,
): DoctorCheck {
  const blockedByConfiguration = entries.filter(
    (entry) => entry.blocked !== undefined && !("dependency" in entry.blocked),
  ).length;
  const declaringModules = entries.filter(
    (entry) => (declaredCounts.get(entry.moduleId) ?? 0) > 0,
  ).length;
  const details = [
    `${declaringModules} ${plural(declaringModules, "module")} declaring configuration · ${blockedByConfiguration} blocked`,
    ...entries.map((entry) =>
      safeConfigurationDetail(entry, declaredCounts.get(entry.moduleId) ?? 0),
    ),
  ];
  if (blockedByConfiguration > 0) {
    return freezeCheck(
      "modules.configuration",
      "warning",
      blockedByConfiguration === 1
        ? "1 module cannot run with its current configuration"
        : `${blockedByConfiguration} modules cannot run with their current configuration`,
      details,
    );
  }
  return freezeCheck("modules.configuration", "pass", "Module configuration valid", details);
}

/**
 * Reports which installed modules require object storage, and where the host keeps each binding.
 *
 * Names the module, the **logical** bucket it declared, and the physical bucket the host maps it to
 * — the last of which is safe and useful here precisely because Doctor is an operator tool: someone
 * debugging a permissions problem needs to know which bucket to look at. It is still never reachable
 * from module-facing code (ADR 0030). No endpoint, access key, or secret key appears in any form.
 */
function storageBindingsCheck(
  modules: readonly DiscoveredModule[],
  entries: readonly ModuleEligibility[],
  config: StorageProviderConfig | undefined,
): DoctorCheck {
  const requiring = modules.filter((module) => module.manifest.storage.buckets.length > 0);
  if (requiring.length === 0) {
    // An installation whose modules need no object storage is not unhealthy for lacking a provider.
    return freezeCheck("object-storage.bindings", "pass", "No module requires object storage", [
      "0 modules declare a logical storage bucket.",
    ]);
  }

  const blocked = entries.filter(
    (entry) => entry.blocked !== undefined && isStorageBlockedDetail(entry.blocked),
  );
  const details = requiring.flatMap((module) => {
    const moduleId = module.manifest.id;
    if (!moduleIdSchema.safeParse(moduleId).success) {
      throw new TypeError("Unsafe module storage diagnostic value.");
    }
    return module.manifest.storage.buckets.map((bucket) => {
      if (!logicalBucketIdSchema.safeParse(bucket.id).success) {
        throw new TypeError("Unsafe module storage diagnostic value.");
      }
      return config === undefined
        ? `${moduleId} · ${bucket.id} · unbound (no storage provider configured)`
        : `${moduleId} · ${bucket.id} → ${physicalBucketName(config.bucketPrefix, moduleId, bucket.id)}`;
    });
  });

  if (config === undefined) {
    return freezeCheck(
      "object-storage.bindings",
      "failure",
      blocked.length === 1
        ? "1 module requires object storage that is not configured"
        : `${blocked.length} modules require object storage that is not configured`,
      [
        "Configure an S3-compatible Ekklesia storage provider (S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY).",
        ...details,
      ],
    );
  }
  return freezeCheck(
    "object-storage.bindings",
    "pass",
    `${details.length} ${plural(details.length, "storage binding")} resolved`,
    details,
  );
}
function moduleDiscoveryFailureDetail(error: unknown): string {
  if (!(error instanceof ModuleDiscoveryError)) {
    return "Static module discovery could not be completed.";
  }
  // The modules directory itself, rather than anything in it (ADR 0048). Fixed wording, never the
  // configured value: a path is machine detail.
  if (error.issues.some((issue) => issue.code === "MODULES_DIRECTORY_INVALID")) {
    return "The configured modules directory is not usable.";
  }
  if (error.issues.some((issue) => issue.code === "MODULES_DIRECTORY_UNREADABLE")) {
    return "The configured modules directory could not be read.";
  }
  if (
    error.issues.some(
      (issue) =>
        issue.code === "MODULE_PLATFORM_INCOMPATIBLE" || issue.code === "MODULE_SDK_INCOMPATIBLE",
    )
  ) {
    return "An installed module does not support this platform version, so the platform cannot start. Run pnpm modules:validate to see which and what it requires, then install a compatible release of it or remove it from module storage (its data is kept). Disabling it does not help.";
  }
  if (error.issues.some((issue) => issue.code === "MODULE_PROTECTION_LEVEL_UNAVAILABLE")) {
    return "An installed module declares a protected level (sensitive or safeguarding), which this platform cannot use yet. Run pnpm modules:validate to see which.";
  }
  return "The installed module inventory is invalid.";
}

/**
 * How every registered permission is classified (ADR 0078 §1), one line per owner, plus one line per
 * unclassified display permission, which ADR 0078 says diagnostics must list. Every value is a
 * validated id; nothing else from a manifest is printed.
 */
function permissionClassificationDetails(
  classified: readonly ClassifiedPermission[],
): readonly string[] {
  const byOwner = new Map<string, ClassifiedPermission[]>();
  for (const entry of classified) {
    if (entry.owner !== "core" && !moduleIdSchema.safeParse(entry.owner).success) {
      throw new TypeError("Unsafe permission diagnostic value.");
    }
    byOwner.set(entry.owner, [...(byOwner.get(entry.owner) ?? []), entry]);
  }
  const lines: string[] = [];
  for (const [owner, entries] of byOwner) {
    const levels = new Map<string, number>();
    let unclassified = 0;
    for (const { classification } of entries) {
      if (classification.kind === "unclassified") unclassified += 1;
      else levels.set(classification.level, (levels.get(classification.level) ?? 0) + 1);
    }
    const name = owner === "core" ? "Core" : owner;
    if (unclassified > 0) {
      lines.push(
        `${name}: ${unclassified} unclassified ${plural(unclassified, "permission")} (manifest version 8 or 9), treated as sensitive wherever access would widen`,
      );
    }
    if (levels.size > 0) {
      const count = [...levels.values()].reduce((total, value) => total + value, 0);
      const summary = [...levels].map(([level, value]) => `${value} ${level}`).join(", ");
      lines.push(`${name}: ${count} classified ${plural(count, "permission")} (${summary})`);
    }
  }
  for (const entry of classified) {
    if (entry.classification.kind === "unclassified" && entry.classification.display) {
      lines.push(`${entry.id}: unclassified display permission`);
    }
  }
  return lines;
}

/** Whether modules may declare protected permissions, for `security.encryption`. */
function protectedLevelsLine(
  environment: DatabaseTransportEnvironment,
  encryptionActive: boolean,
): string {
  const refusal = protectedLevelRefusal(environment, encryptionActive);
  return refusal === undefined
    ? "Protected levels (sensitive, safeguarding) may be used."
    : `${PROTECTED_LEVEL_REFUSAL_MESSAGES[refusal]} Modules that declare one are refused.`;
}

/**
 * Whether each installed module admits the next minor release (Stage 2 plan task 2, #153). Before 1.0
 * a new minor is a breaking release, and a range written for this line (`^0.2.6`) excludes it, so an
 * installation running that module would not start after upgrading. Named here so an operator knows
 * before upgrading; the release tooling refuses to release such a version for a first-party module.
 *
 * It also names a range that claims a platform older than its manifest version can run on (versions
 * 8 and 9 only: version 10 refuses one outright). Both are advice about the future, not a fault in
 * this installation, so the check passes and the details say what to do.
 */
function moduleCompatibilityCheck(
  modules: readonly DiscoveredModule[],
  platformVersion: string,
): DoctorCheck {
  const nextMinor = nextMinorVersion(platformVersion);
  if (nextMinor === undefined) {
    return freezeCheck("modules.compatibility", "skipped", "Next-release compatibility skipped", [
      "The platform version is not a strict version.",
    ]);
  }
  const details: string[] = [];
  let excluding = 0;
  for (const module of modules) {
    const { id, version, compatibility } = module.manifest;
    if (!moduleIdSchema.safeParse(id).success) {
      throw new TypeError("Unsafe module compatibility diagnostic value.");
    }
    if (!isVersionCompatible(nextMinor, compatibility.platform)) {
      excluding += 1;
      details.push(
        `${id} ${version} requires platform ${compatibility.platform}, which excludes ${nextMinor}: install a release of ${id} that supports ${nextMinor} before upgrading to it`,
      );
    }
    const precedes = manifestPlatformRangePrecedesManifestVersion(module.manifest);
    if (precedes !== undefined) {
      details.push(
        `${id} ${version} declares platform ${compatibility.platform}, but manifest version ${module.manifest.manifestVersion} is read only from ${precedes.firstPlatform}`,
      );
    }
  }
  if (modules.length === 0) {
    return freezeCheck(
      "modules.compatibility",
      "pass",
      `No installed module limits an upgrade to ${nextMinor}`,
      ["0 modules installed."],
    );
  }
  return freezeCheck(
    "modules.compatibility",
    "pass",
    excluding === 0
      ? `Every installed module supports ${nextMinor}`
      : `${excluding} ${plural(excluding, "installed module")} ${excluding === 1 ? "does" : "do"} not support ${nextMinor}`,
    details.length === 0
      ? [
          `${modules.length} ${plural(modules.length, "module")} ${modules.length === 1 ? "admits" : "admit"} ${nextMinor}.`,
        ]
      : details,
  );
}

function moduleDiscoveryFailure(error: unknown): DoctorCheck {
  const details = [moduleDiscoveryFailureDetail(error)];
  return freezeCheck("modules.discovery", "failure", "Module discovery failed", details);
}

function schemaDiscoveryFailure(): DoctorCheck {
  return freezeCheck("schemas.discovery", "failure", "Schema validation failed", [
    "Installed module schemas could not be validated.",
  ]);
}

function migrationDiscoveryFailure(): DoctorCheck {
  return freezeCheck("migrations.discovery", "failure", "Migration validation failed", [
    "Installed module migrations could not be validated.",
  ]);
}

/** Whether each installed module can sign in as itself. `undefined` where one database role does
 * everything, so modules have no login. */
async function moduleSignIns(
  check: DoctorDependencies["checkModuleSignIns"],
  databaseUrl: string,
  secret: string | undefined,
  moduleIds: readonly string[],
  connection: PostgresPoolOptions,
): Promise<ModuleSignIns | undefined> {
  let access: ModuleDatabaseAccess;
  try {
    access = moduleDatabaseAccess(databaseUrl, secret);
  } catch (error) {
    return error instanceof DatabaseRoleError && error.code === "DATABASE_ROLE_SECRET_MISSING"
      ? { kind: "secret-missing" }
      : { kind: "secret-invalid" };
  }
  return access.kind === "shared"
    ? undefined
    : { kind: "tried", refused: await check(access, moduleIds, connection) };
}

function configuredDatabaseFailure(error: unknown): readonly [DoctorCheck, DoctorCheck] {
  if (error instanceof MigrationRunnerError) {
    if (error.code === "MIGRATION_CONNECTION_FAILED") {
      return [
        freezeCheck("postgresql.connection", "failure", "Connection failed", [
          "The configured PostgreSQL database could not be reached.",
        ]),
        freezeCheck("postgresql.plan", "skipped", "Migration plan skipped", [
          "A successful PostgreSQL connection is required.",
        ]),
      ];
    }

    return [
      freezeCheck("postgresql.connection", "pass", "Connection established"),
      freezeCheck("postgresql.plan", "failure", "Migration history validation failed", [
        migrationPlanFailureDetail(error.code),
      ]),
    ];
  }

  if (error instanceof PostgresMigrationDatabaseError) {
    return [
      freezeCheck("postgresql.connection", "failure", "PostgreSQL configuration invalid", [
        "The configured database connection could not be prepared safely.",
      ]),
      freezeCheck("postgresql.plan", "skipped", "Migration plan skipped", [
        "A valid PostgreSQL configuration is required.",
      ]),
    ];
  }

  return [
    freezeCheck("postgresql.connection", "failure", "PostgreSQL diagnostic failed", [
      "The configured database could not be inspected safely.",
    ]),
    freezeCheck("postgresql.plan", "skipped", "Migration plan skipped", [
      "PostgreSQL connectivity could not be confirmed.",
    ]),
  ];
}

function migrationPlanFailureDetail(code: MigrationRunnerError["code"]): string {
  switch (code) {
    case "MIGRATION_CHECKSUM_MISMATCH":
      return "An applied migration checksum disagrees with packaged inventory.";
    case "MIGRATION_HISTORY_INVALID":
      return "Applied migration history is invalid.";
    case "MIGRATION_HISTORY_READ_FAILED":
      return "Applied migration history could not be read safely.";
    case "MIGRATION_MODULE_IDS_OVERLAP":
      return "Two modules have names from which their tables' names could not be told apart. Take one of them out of module storage.";
    case "MIGRATION_UNKNOWN_APPLIED":
      return "Applied migration history contains an unknown identity.";
    case "MIGRATION_CLEANUP_FAILED":
      return "The read-only PostgreSQL session did not close cleanly.";
    default:
      return "The read-only migration plan could not be completed safely.";
  }
}

function migrationPlanCheck(plan: MigrationPlanResult): DoctorCheck {
  const pendingCount = plan.entries.filter((entry) => entry.status === "pending").length;
  const blockedCount = plan.entries.filter((entry) => entry.status === "approval-blocked").length;
  const appliedCount = plan.entries.filter((entry) => entry.status === "applied").length;

  if (
    appliedCount !== plan.appliedCount ||
    pendingCount + blockedCount !== plan.pendingCount ||
    blockedCount !== plan.approvalRequiredCount
  ) {
    throw new TypeError("Inconsistent migration plan diagnostic value.");
  }

  const details = [
    `${appliedCount} applied · ${pendingCount} pending · ${blockedCount} approval-blocked`,
    ...plan.entries.map((entry) => {
      if (!(["applied", "approval-blocked", "pending"] as const).includes(entry.status)) {
        throw new TypeError("Unsafe migration plan diagnostic value.");
      }
      return `${entry.status} · ${safeMigrationReference(entry.identity, entry.checksum)}`;
    }),
    // An absent module's applied history (ADR 0048) is information, never attention: removing a
    // module's code keeps its data, and nothing here is pending.
    ...plan.retained.map((module) => {
      if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(module.moduleId)) {
        throw new TypeError("Unsafe migration plan diagnostic value.");
      }
      return `retained · ${module.moduleId} · ${module.appliedCount} applied ${plural(module.appliedCount, "migration")} kept; the module is not installed`;
    }),
  ];

  if (pendingCount + blockedCount === 0) {
    return freezeCheck("postgresql.plan", "pass", "Migration history current", details);
  }

  const attentionCount = pendingCount + blockedCount;
  return freezeCheck(
    "postgresql.plan",
    "warning",
    attentionCount === 1
      ? "1 migration requires attention"
      : `${attentionCount} migrations require attention`,
    details,
  );
}

function identitySchemaSummary(): string {
  const tableNames = Object.values(identityAdapterSchema)
    .map((table) => getTableName(table))
    .sort();
  return `Core identity schema defines ${tableNames.length} ${plural(tableNames.length, "table")} (${tableNames.join(", ")}).`;
}

/**
 * A heuristic for "same site" between two canonical origins, for a warning only (ADR 0045).
 *
 * The same hostname on another port is the same site. Otherwise the two hostnames must be siblings:
 * identical after their first label, with that parent itself holding at least one dot
 * (`dash.example.org` and `api.example.org`). Without the Public Suffix List this can be wrong in
 * both directions for unusual names, which is why its result is a warning and never a failure.
 */
function plausiblySameSite(dashboardOrigin: string, apiOrigin: string): boolean {
  const dashboard = new URL(dashboardOrigin).hostname;
  const api = new URL(apiOrigin).hostname;
  if (dashboard === api) {
    return true;
  }
  // An IP address is a site of its own; two different ones never share one.
  const isIpAddress = (hostname: string): boolean =>
    hostname.startsWith("[") || /^[0-9]+(\.[0-9]+){3}$/u.test(hostname);
  if (isIpAddress(dashboard) || isIpAddress(api)) {
    return false;
  }
  const parent = (hostname: string): string => hostname.slice(hostname.indexOf(".") + 1);
  return (
    dashboard.includes(".") &&
    api.includes(".") &&
    parent(dashboard) === parent(api) &&
    parent(dashboard).includes(".")
  );
}

/**
 * Pure configuration validation only: never constructs Better Auth, never opens a database
 * connection, and never prints the configured secret, base URL, or trusted origins. Missing
 * configuration is a skip, not a failure — Doctor does not require identity to be configured yet.
 */
function identityConfigurationCheck(
  input: DoctorIdentityConfigurationOptions | undefined,
): DoctorCheck {
  const schemaDetail = identitySchemaSummary();
  const hasAnyValue =
    input?.secret !== undefined ||
    input?.baseUrl !== undefined ||
    (input?.dashboardOrigin ?? "") !== "" ||
    input?.publicSignupEnabled !== undefined ||
    (input?.trustedOrigins?.length ?? 0) > 0;

  if (!hasAnyValue) {
    return freezeCheck("identity.configuration", "skipped", "Identity configuration skipped", [
      schemaDetail,
      "Identity runtime configuration (signing key, base URL, trusted origins) is not set.",
    ]);
  }

  try {
    const config = createIdentityConfig(
      {
        baseUrl: input?.baseUrl,
        // Validated exactly as the API validates it at startup, so a Dashboard origin the API would
        // refuse (untrusted, insecure, malformed) fails here first.
        dashboardOrigin: input?.dashboardOrigin,
        publicSignupEnabled: input?.publicSignupEnabled,
        secret: input?.secret,
        trustedOrigins: input?.trustedOrigins,
      },
      { environment: input?.environment ?? "production" },
    );
    const signupDetail = config.publicSignupEnabled
      ? "Public signup is explicitly ENABLED."
      : "Public signup is disabled (safe default).";
    if (config.dashboardOrigin === config.baseUrl) {
      return freezeCheck("identity.configuration", "pass", "Identity configuration valid", [
        schemaDetail,
        signupDetail,
        "Topology: same-origin (the Dashboard is served from the API's origin).",
      ]);
    }
    const topologyDetail = "Topology: split (the Dashboard and the API are on separate origins).";
    if (!plausiblySameSite(config.dashboardOrigin, config.baseUrl)) {
      return freezeCheck(
        "identity.configuration",
        "warning",
        "Identity configuration valid; split origins may not share a site",
        [
          schemaDetail,
          signupDetail,
          topologyDetail,
          "The Dashboard and API hostnames are not siblings under one parent domain. Browsers send the session cookie across split origins only within one registrable domain (ADR 0045); Doctor cannot check the Public Suffix List, so confirm it.",
        ],
      );
    }
    return freezeCheck("identity.configuration", "pass", "Identity configuration valid", [
      schemaDetail,
      signupDetail,
      topologyDetail,
    ]);
  } catch (error) {
    const code =
      error instanceof IdentityConfigError ? error.code : "IDENTITY_CONFIGURATION_INVALID";
    return freezeCheck("identity.configuration", "failure", "Identity configuration invalid", [
      schemaDetail,
      `[${code}] Configured identity values failed validation.`,
    ]);
  }
}

/**
 * The bundled common-password list (ADR 0101 §4): present, readable, and exactly the list this
 * release pins. A failure means every attempt to set or reset a password is refused, so the
 * installation is not ready, while sign-in keeps working. Never names a path.
 */
function passwordListCheck(read: () => PasswordListStatus): DoctorCheck {
  let status: PasswordListStatus;
  try {
    status = read();
  } catch {
    status = { failure: "unreadable", state: "failed" };
  }
  if (status.state === "ready") {
    return freezeCheck("identity.password-list", "pass", "Common-password list intact", [
      `${status.entries.toLocaleString("en-US")} entries, exactly the list this release pins (${PASSWORD_LIST_PIN.source}, walked ${PASSWORD_LIST_PIN.walkedOn}).`,
      "Checked offline: nothing is fetched to check a password against it.",
    ]);
  }
  return freezeCheck("identity.password-list", "failure", "Common-password list unavailable", [
    `[PASSWORD_LIST_UNAVAILABLE] ${describePasswordListFailure(status.failure)}`,
    "Setting or resetting a password is refused until it is restored; sign-in is unaffected.",
    "Restore the release's own files (redeploy or reinstall this release), then restart the API.",
  ]);
}

/**
 * The optional breach check (ADR 0101 §6, §7). Off, the default, is a pass: nothing about a password
 * leaves the installation, and the local policy always applies. When on, one request for a fixed
 * prefix, derived from no password, shows whether the service answers. Unreachable is a warning,
 * not a failure: the check fails open, so passwords are still set, checked by the local policy
 * alone, and each such check is recorded as degraded. A malformed setting is a failure: the API
 * won't start with it. Never shows the service's address.
 */
async function breachCheckCheck(
  raw: string | undefined,
  probe: NonNullable<DoctorDependencies["probePasswordBreachCheck"]>,
): Promise<DoctorCheck> {
  let setting: PasswordBreachCheckSetting;
  try {
    setting = parsePasswordBreachCheckSetting(raw);
  } catch (error) {
    const code =
      error instanceof PasswordBreachCheckSettingError
        ? error.code
        : "PASSWORD_BREACH_CHECK_INVALID";
    return freezeCheck("identity.breach-check", "failure", "Breach check setting invalid", [
      `[${code}] ${new PasswordBreachCheckSettingError().message}`,
      "The API refuses to start with it. Correct it in ekklesia.env and run Doctor again.",
    ]);
  }
  if (setting.mode === "off") {
    return freezeCheck("identity.breach-check", "pass", "Breach check off", [
      "The default: nothing about a password leaves this installation (ADR 0101 §6). The local policy always applies.",
    ]);
  }
  const service = describePasswordBreachCheckService(setting);
  let result: PasswordBreachProbeResult;
  try {
    result = await probe(setting);
  } catch {
    result = "unavailable";
  }
  if (result === "reachable") {
    return freezeCheck("identity.breach-check", "pass", "Breach check reachable", [
      `${service} answered a range request. Only a fixed prefix was sent, derived from no password.`,
    ]);
  }
  return freezeCheck("identity.breach-check", "warning", "Breach check unreachable", [
    `${service} didn't answer a range request (${result}).`,
    "Passwords are still checked by the local policy, and each such check is recorded as degraded (auth.password.check.degraded).",
  ]);
}

/**
 * Pure configuration validation only, mirroring `identityConfigurationCheck`: never resolves a real
 * peer address or reads a real request. Omitted configuration is a `pass`, not a skip — direct mode
 * (trusting only the actual immediate socket peer) is itself a complete, safe default, unlike
 * identity configuration, which has no meaningful default at all. An explicitly configured
 * trusted-proxy mode reports its header name and trusted-proxy count; an invalid or contradictory
 * combination is a `failure`, distinguishing the three states this pass's audit specifically calls
 * for: safe direct mode, explicitly configured proxy mode, and an invalid configuration.
 */
/**
 * Pure configuration validation only: never opens a connection, and never prints the database URL,
 * host, port, database name, credentials, certificate, or CA material. An unsafe production
 * transport is a blocking `failure`, not a warning — a production deployment that would reach
 * PostgreSQL without certificate-verified TLS is not "ready with warnings".
 */
function databaseTransportCheck(
  input: DatabaseTransportPolicyInput | undefined,
  databaseUrl: string | undefined,
  environment: DatabaseTransportEnvironment | undefined,
): DoctorCheck {
  const effectiveEnvironment = environment ?? "production";
  try {
    const policy = createDatabaseTransportPolicy(input, { environment: effectiveEnvironment });
    if (typeof databaseUrl === "string" && databaseUrl.trim() !== "") {
      // Also rejects a URL carrying TLS parameters that could override the policy.
      assertProductionDatabaseTransport(databaseUrl, policy, effectiveEnvironment);
    }
    return freezeCheck(
      "database.transport",
      "pass",
      policy.mode === "verify-full"
        ? "Database TLS verified"
        : "Database TLS disabled (development)",
      [describeDatabaseTransport(policy)],
    );
  } catch (error) {
    const code =
      error instanceof DatabaseTransportError ? error.code : "DATABASE_TRANSPORT_INVALID";
    return freezeCheck("database.transport", "failure", "Database transport unsafe", [
      `[${code}] The configured database transport is not permitted.`,
    ]);
  }
}

/** Doctor reads only its own process's environment, so it says so: run as the reference
 * deployment's `migrate`, it is given the API's values by the proxy overlay, but run any other way
 * it may be checking a configuration the API is not running. */
const CLIENT_ADDRESS_SCOPE =
  "Checked: the environment Doctor runs with. In the reference deployment `migrate` is given the API's client-address values; a running API's own value is shown by `docker compose exec api printenv EKKLESIA_CLIENT_ADDRESS_MODE`.";

function clientAddressCheck(input: ClientAddressConfigInput | undefined): DoctorCheck {
  try {
    const config = createClientAddressConfig(input, TRUSTED_CLIENT_ADDRESS_HEADER);
    if (config.mode === "direct") {
      return freezeCheck("identity.client-address", "pass", "Direct client-address mode", [
        "Trusts only the actual immediate socket peer for rate limiting; no forwarded header is trusted.",
        CLIENT_ADDRESS_SCOPE,
      ]);
    }
    return freezeCheck("identity.client-address", "pass", "Trusted-proxy client-address mode", [
      `Trusts header "${config.header}" only from a request whose immediate socket peer matches one of ${config.trustedProxies.length} configured trusted ${plural(config.trustedProxies.length, "proxy")}.`,
      "The reverse proxy must overwrite (never append to) this header, and the origin must not be reachable except through it.",
      CLIENT_ADDRESS_SCOPE,
    ]);
  } catch (error) {
    const code =
      error instanceof ClientAddressConfigError
        ? error.code
        : "CLIENT_ADDRESS_CONFIGURATION_INVALID";
    return freezeCheck(
      "identity.client-address",
      "failure",
      "Client-address configuration invalid",
      [`[${code}] Configured client-address values failed validation.`, CLIENT_ADDRESS_SCOPE],
    );
  }
}

function skippedPostgresChecks(detail: string): readonly [DoctorCheck, DoctorCheck] {
  return [
    freezeCheck("postgresql.connection", "skipped", "Connection check skipped", [detail]),
    freezeCheck("postgresql.plan", "skipped", "Migration plan skipped", [
      "A validated migration inventory and configured PostgreSQL connection are required.",
    ]),
  ];
}

export function doctorExitCode(report: DoctorReport): 0 | 1 {
  return report.result === "not-ready" ? 1 : 0;
}

export async function diagnoseEkklesia(
  options: DoctorOptions,
  dependencies: DoctorDependencies = productionDependencies,
): Promise<DoctorReport> {
  // Resolved first, before module eligibility is decided: whether a provider is configured is an
  // input to whether a module that declares a bucket can run, so validating it later would mean
  // deciding eligibility against a question that had not been answered yet.
  const hostEnvironment =
    options.databaseEnvironment === "development" ? "development" : "production";
  let storageConfig: StorageProviderConfig | undefined;
  let storageConfigurationError: string | undefined;
  try {
    storageConfig = createStorageProviderConfig(options.storageConfiguration, {
      environment: hostEnvironment,
    });
  } catch (error) {
    // The sanitized code only — never the endpoint, the access key, or the secret key.
    storageConfigurationError =
      error instanceof StorageConfigError ? error.code : "STORAGE_CONFIGURATION_INVALID";
  }

  const buildCheck = platformBuildCheck(options.build, options.databaseEnvironment);
  let runtimeCheck: DoctorCheck;
  try {
    runtimeCheck = dependencies.runtimeSatisfies(options.runtimeVersion, options.runtimeRange)
      ? freezeCheck("platform.runtime", "pass", "Runtime version supported", [
          "Active Node.js satisfies the declared supported range.",
        ])
      : freezeCheck("platform.runtime", "failure", "Runtime version unsupported", [
          "Install a Node.js version supported by this repository.",
        ]);
  } catch {
    runtimeCheck = freezeCheck("platform.runtime", "failure", "Runtime validation failed", [
      "The active Node.js runtime could not be validated safely.",
    ]);
  }

  let discoveredModules: readonly DiscoveredModule[] | undefined;
  let moduleCheck: DoctorCheck;
  let dependencyCheck: DoctorCheck;
  let compatibilityCheck: DoctorCheck;
  try {
    discoveredModules = await dependencies.discoverModules(options.moduleDiscovery);
    const moduleDetails = safeModuleDetails(discoveredModules);
    moduleCheck = freezeCheck(
      "modules.discovery",
      "pass",
      "Module discovery complete",
      discoveredModules.length === 0 ? ["0 modules installed"] : moduleDetails,
    );
    dependencyCheck = freezeCheck("modules.dependencies", "pass", "Dependency graph valid", [
      discoveredModules.length === 0
        ? "Dependency order is empty."
        : `Order: ${discoveredModules.map((module) => module.manifest.id).join(" → ")}`,
    ]);
    compatibilityCheck = moduleCompatibilityCheck(
      discoveredModules,
      options.moduleDiscovery.platformVersion,
    );
  } catch (error) {
    moduleCheck = moduleDiscoveryFailure(error);
    dependencyCheck = freezeCheck("modules.dependencies", "skipped", "Dependency check skipped", [
      "Complete module discovery is required.",
    ]);
    compatibilityCheck = freezeCheck(
      "modules.compatibility",
      "skipped",
      "Next-release compatibility skipped",
      ["Complete module discovery is required."],
    );
  }

  // Reuses the already-discovered module list above — never re-discovers modules solely for
  // permission composition. Independent of the schema/migration checks below: a permission
  // composition failure here (a reserved-namespace or duplicate declaration) does not skip those,
  // since neither depends on the permission registry, only on discovery having succeeded.
  let permissionsCheck: DoctorCheck;
  if (!discoveredModules) {
    permissionsCheck = freezeCheck(
      "modules.permissions",
      "skipped",
      "Permission composition skipped",
      ["Complete module discovery is required."],
    );
  } else {
    try {
      const registry = dependencies.composePermissions(discoveredModules);
      const count = registry.declarations.length;
      permissionsCheck = freezeCheck(
        "modules.permissions",
        "pass",
        "Permission registry composed",
        [
          `${count} ${plural(count, "permission")} registered`,
          ...permissionClassificationDetails(
            composePlatformPermissionClassification(discoveredModules),
          ),
        ],
      );
    } catch (error) {
      permissionsCheck = permissionCompositionFailure(error);
    }
  }

  // Deliberately independent of permission composition, schema, and migration discovery: an
  // operator asking "is this module running?" must still get an answer when an unrelated check
  // failed. It needs only a successful discovery and a configured database.
  let lifecycleCheck: DoctorCheck;
  let configurationCheck: DoctorCheck;
  // Hoisted so the storage-bindings check below reports the same eligibility this pass resolved,
  // rather than resolving a second time and risking a different answer.
  let eligibilityEntries: readonly ModuleEligibility[] = [];
  const skippedConfiguration = (detail: string): DoctorCheck =>
    freezeCheck("modules.configuration", "skipped", "Module configuration skipped", [detail]);
  if (!discoveredModules) {
    lifecycleCheck = freezeCheck("modules.lifecycle", "skipped", "Module lifecycle skipped", [
      "Complete module discovery is required.",
    ]);
    configurationCheck = skippedConfiguration("Complete module discovery is required.");
  } else if (typeof options.databaseUrl !== "string" || options.databaseUrl.trim() === "") {
    lifecycleCheck = freezeCheck("modules.lifecycle", "skipped", "Module lifecycle skipped", [
      "DATABASE_URL is not configured.",
    ]);
    configurationCheck = skippedConfiguration("DATABASE_URL is not configured.");
  } else {
    try {
      const lifecycleTransport = createDatabaseTransportPolicy(options.databaseTransport, {
        environment: options.databaseEnvironment ?? "production",
      });
      const poolOptions = {
        connectionTimeoutMs: doctorPostgresTimeoutMs,
        operationTimeoutMs: doctorPostgresTimeoutMs,
        transport: lifecycleTransport,
      };
      // Both axes read and resolved in the one pass the platform itself uses, so Doctor can never
      // report a module as runnable that startup would block, or the reverse.
      // Sequential for the same reason `startApi` reads them sequentially: a deterministic failure
      // beats two tiny queries racing.
      const configuration = await dependencies.readModuleLifecycle(
        options.databaseUrl,
        poolOptions,
      );
      const settings = await dependencies.readModuleConfiguration(options.databaseUrl, poolOptions);
      const resolution = resolveModuleEligibility(
        discoveredModules,
        configuration,
        { secrets: options.moduleSecrets ?? EMPTY_MODULE_SECRET_SOURCE, settings },
        { providerConfigured: storageConfig !== undefined },
      );
      eligibilityEntries = resolution.entries;
      lifecycleCheck = moduleLifecycleCheck(resolution.entries);
      configurationCheck = moduleConfigurationCheck(
        resolution.entries,
        new Map(
          discoveredModules.map(
            (module) => [module.manifest.id, module.manifest.configuration.length] as const,
          ),
        ),
      );
    } catch {
      lifecycleCheck = freezeCheck("modules.lifecycle", "failure", "Module lifecycle unavailable", [
        "The stored module enablement configuration could not be read safely.",
      ]);
      configurationCheck = freezeCheck(
        "modules.configuration",
        "failure",
        "Module configuration unavailable",
        ["The stored module configuration could not be read safely."],
      );
    }
  }

  let schemaCheck: DoctorCheck;
  let migrationCheck: DoctorCheck;
  let migrations: ModuleMigrationAggregate | undefined;

  if (!discoveredModules) {
    schemaCheck = freezeCheck("schemas.discovery", "skipped", "Schema validation skipped", [
      "Complete module discovery is required.",
    ]);
    migrationCheck = freezeCheck(
      "migrations.discovery",
      "skipped",
      "Migration validation skipped",
      ["Complete module discovery is required."],
    );
  } else {
    try {
      const schemas = await dependencies.discoverSchemas(options.moduleDiscovery);
      schemaCheck = freezeCheck("schemas.discovery", "pass", "Schemas validated", [
        `${schemas.discoveredModules.length} ${plural(schemas.discoveredModules.length, "module")} · ${schemas.tables.length} ${plural(schemas.tables.length, "table")}`,
      ]);
    } catch {
      schemaCheck = schemaDiscoveryFailure();
    }

    try {
      migrations = await dependencies.discoverMigrations({
        coreMigrationsDirectory: options.coreMigrationsDirectory,
        moduleDiscovery: options.moduleDiscovery,
      });
      const inventory = migrations.migrations.map((migration) =>
        safeMigrationReference(migration.identity, migration.checksum),
      );
      migrationCheck = freezeCheck("migrations.discovery", "pass", "Migrations validated", [
        `${migrations.migrations.length} ${plural(migrations.migrations.length, "migration")} · checksums valid`,
        ...inventory,
      ]);
    } catch {
      migrations = undefined;
      migrationCheck = migrationDiscoveryFailure();
    }
  }

  let postgresConnectionCheck: DoctorCheck;
  let postgresPlanCheck: DoctorCheck;
  // What the plan says about the database against this release, for the protection checks (#44).
  let releaseMigrations: ReleaseMigrationState | undefined;
  const databaseUrl = options.databaseUrl;
  const databaseConfigured = typeof databaseUrl === "string" && databaseUrl.trim() !== "";

  if (!migrations) {
    [postgresConnectionCheck, postgresPlanCheck] = skippedPostgresChecks(
      "Complete migration discovery is required.",
    );
  } else if (!databaseConfigured) {
    [postgresConnectionCheck, postgresPlanCheck] = skippedPostgresChecks(
      "DATABASE_URL is not configured.",
    );
  } else {
    try {
      // Doctor's own read-only connection uses the exact same validated transport policy every
      // other executable does, so a Doctor "connection established" can never mean something
      // weaker than what `pnpm api:start` or `pnpm migrations:apply` would use.
      const doctorTransport = createDatabaseTransportPolicy(options.databaseTransport, {
        environment: options.databaseEnvironment ?? "production",
      });
      const database = dependencies.createMigrationDatabase(databaseUrl, {
        connectionTimeoutMs: doctorPostgresTimeoutMs,
        operationTimeoutMs: doctorPostgresTimeoutMs,
        transport: doctorTransport,
      });
      const plan = await dependencies.planMigrations({ aggregate: migrations, database });
      releaseMigrations = releaseMigrationState(plan);
      postgresConnectionCheck = freezeCheck(
        "postgresql.connection",
        "pass",
        "Connection established",
      );
      postgresPlanCheck = migrationPlanCheck(plan);
    } catch (error) {
      [postgresConnectionCheck, postgresPlanCheck] = configuredDatabaseFailure(error);
    }
  }

  // The database's roles, ownership, and grants (ADR 0084, P1a), only once PostgreSQL answered: its
  // own read-only pool, with the same validated transport as every other connection Doctor makes.
  let databaseRoleCheckResults: readonly DoctorCheck[];
  if (!databaseConfigured || postgresConnectionCheck.status !== "pass") {
    databaseRoleCheckResults = skippedDatabaseRoleChecks(
      "A successful PostgreSQL connection is required.",
    );
  } else if (!discoveredModules) {
    databaseRoleCheckResults = skippedDatabaseRoleChecks(
      "Complete module discovery is required: grants depend on which modules are installed.",
    );
  } else {
    try {
      const rolesTransport = createDatabaseTransportPolicy(options.databaseTransport, {
        environment: options.databaseEnvironment ?? "production",
      });
      const rolesConnection = {
        connectionTimeoutMs: doctorPostgresTimeoutMs,
        operationTimeoutMs: doctorPostgresTimeoutMs,
        transport: rolesTransport,
      };
      databaseRoleCheckResults = databaseRoleChecks(
        await dependencies.readDatabaseRoles(databaseUrl as string, rolesConnection),
        {
          moduleSignIns: await moduleSignIns(
            dependencies.checkModuleSignIns,
            databaseUrl as string,
            options.moduleDatabaseSecret,
            discoveredModules.map((module) => module.manifest.id),
            rolesConnection,
          ),
          migrationCredentialInEnvironment: options.migrationCredentialInEnvironment === true,
          sealerCredentialInEnvironment: options.sealerCredentialInEnvironment === true,
          backupCredentialInEnvironment: options.backupCredentialInEnvironment === true,
          modulePrefixes: discoveredModules.map((module) => moduleTablePrefix(module.manifest.id)),
        },
      );
    } catch {
      databaseRoleCheckResults = unavailableDatabaseRoleChecks();
    }
  }

  // The installer's report (ADR 0102 §11, §14, §16; ADR 0103 §3), read once for every check that
  // uses it: the audit's off-host anchors below, and the host's storage, backups, certificates and
  // remote-proxy listener further on.
  let installationReport: InstallationReportReading | undefined;
  try {
    installationReport = await (dependencies.readInstallationReport ?? readInstallationReportFile)(
      options.installationReportFile,
    );
  } catch {
    installationReport = undefined;
  }

  // The security audit (ADR 0080 slice 1), only once PostgreSQL answered: its own read-only pool,
  // with the same validated transport as every other connection Doctor makes.
  let auditChecks: readonly DoctorCheck[];
  if (!databaseConfigured || postgresConnectionCheck.status !== "pass") {
    auditChecks = skippedSecurityAuditChecks("A successful PostgreSQL connection is required.");
  } else {
    try {
      const auditTransport = createDatabaseTransportPolicy(options.databaseTransport, {
        environment: options.databaseEnvironment ?? "production",
      });
      auditChecks = securityAuditChecks(
        await dependencies.readSecurityAudit(
          databaseUrl as string,
          {
            connectionTimeoutMs: doctorPostgresTimeoutMs,
            operationTimeoutMs: doctorPostgresTimeoutMs * 6,
            transport: auditTransport,
          },
          options.auditEvidence,
        ),
        releaseMigrations,
        securityAuditOffHostAnchors(installationReport),
      );
    } catch {
      auditChecks = unavailableSecurityAuditChecks();
    }
  }

  // The module inventory against what is installed now (ADR 0086 §3): presence and version only.
  let inventoryCheck: DoctorCheck;
  if (!databaseConfigured || postgresConnectionCheck.status !== "pass") {
    inventoryCheck = moduleInventoryCheck({
      detail: "A successful PostgreSQL connection is required.",
      kind: "skipped",
    });
  } else if (discoveredModules === undefined) {
    inventoryCheck = moduleInventoryCheck({
      detail: "Module discovery did not succeed.",
      kind: "skipped",
    });
  } else {
    try {
      const recorded = await dependencies.readModuleInventory(databaseUrl as string, {
        connectionTimeoutMs: doctorPostgresTimeoutMs,
        operationTimeoutMs: doctorPostgresTimeoutMs,
        transport: createDatabaseTransportPolicy(options.databaseTransport, {
          environment: options.databaseEnvironment ?? "production",
        }),
      });
      inventoryCheck =
        recorded === undefined
          ? moduleInventoryCheck({
              detail:
                "The module inventory does not exist yet: migration core:0017_device_module_audit is not applied.",
              kind: "skipped",
            })
          : moduleInventoryCheck({
              installed: discoveredModules.map((module) => {
                // Doctor's own resolution, when it succeeded: the check decides where it can judge it.
                const entry = eligibilityEntries.find(
                  (candidate) => candidate.moduleId === module.manifest.id,
                );
                return {
                  moduleId: module.manifest.id,
                  ...(entry === undefined ? {} : { state: observedModuleState(entry) }),
                  version: module.manifest.version,
                };
              }),
              kind: "compared",
              recorded,
            });
    } catch {
      inventoryCheck = freezeCheck("audit.inventory", "failure", "Module inventory unavailable", [
        "The recorded module inventory could not be read safely.",
      ]);
    }
  }

  // The event log (ADR 0075 slice 2), only once PostgreSQL answered, like the audit above.
  let eventChecks: readonly DoctorCheck[];
  if (!databaseConfigured || postgresConnectionCheck.status !== "pass") {
    eventChecks = skippedEventLogChecks("A successful PostgreSQL connection is required.");
  } else {
    try {
      eventChecks = eventLogChecks(
        await dependencies.readEventLog(databaseUrl as string, {
          connectionTimeoutMs: doctorPostgresTimeoutMs,
          operationTimeoutMs: doctorPostgresTimeoutMs * 6,
          transport: createDatabaseTransportPolicy(options.databaseTransport, {
            environment: options.databaseEnvironment ?? "production",
          }),
        }),
        releaseMigrations,
      );
    } catch {
      eventChecks = unavailableEventLogChecks();
    }
  }

  // The early identifier checks (ADR 0100, step 273a), only once PostgreSQL answered, like the event
  // log above. Read-only, and counts only.
  let identifierChecks: readonly DoctorCheck[];
  if (!databaseConfigured || postgresConnectionCheck.status !== "pass") {
    identifierChecks = skippedAccountIdentifierChecks(
      "A successful PostgreSQL connection is required.",
    );
  } else {
    try {
      identifierChecks = accountIdentifierChecks(
        await dependencies.readAccountIdentifiers(databaseUrl as string, {
          connectionTimeoutMs: doctorPostgresTimeoutMs,
          operationTimeoutMs: doctorPostgresTimeoutMs * 6,
          transport: createDatabaseTransportPolicy(options.databaseTransport, {
            environment: options.databaseEnvironment ?? "production",
          }),
        }),
      );
    } catch {
      identifierChecks = unavailableAccountIdentifierChecks();
    }
  }
  // What waits for review (task 19d), only once PostgreSQL answered and the modules were
  // discovered, like the inventory above. Its input is the API's own (`apps/api/src/server.ts`):
  // Core's and every discovered module's declarations, the installed modules' scope types, and the
  // running modules' scope types.
  let permissionReview: DoctorCheck;
  if (!databaseConfigured || postgresConnectionCheck.status !== "pass") {
    permissionReview = skippedPermissionReviewCheck(
      "A successful PostgreSQL connection is required.",
    );
  } else if (discoveredModules === undefined) {
    permissionReview = skippedPermissionReviewCheck("Module discovery did not succeed.");
  } else {
    const modules = discoveredModules;
    const eligible = new Set(
      eligibilityEntries.filter((entry) => entry.eligible).map((entry) => entry.moduleId),
    );
    try {
      const items = await dependencies.readPermissionReview(
        databaseUrl as string,
        {
          connectionTimeoutMs: doctorPostgresTimeoutMs,
          operationTimeoutMs: doctorPostgresTimeoutMs * 6,
          transport: createDatabaseTransportPolicy(options.databaseTransport, {
            environment: options.databaseEnvironment ?? "production",
          }),
        },
        {
          declaredScopeTypes: scopeTypesDeclaredBy(
            modules.filter((module) => eligible.has(module.manifest.id)),
          ),
          installedModules: new Set(modules.map((module) => module.manifest.id)),
          observed: composeObservedPermissions(modules),
          scopeTypeOwners: scopeTypesDeclaredBy(modules),
        },
      );
      permissionReview = permissionReviewCheck(items, {
        origin: permissionReviewLinkOrigin(options.identityConfiguration),
      });
    } catch {
      permissionReview = unreadablePermissionReviewCheck();
    }
  }

  // Platform encryption (ADR 0081; plan task 50), only once PostgreSQL answered. Read-only.
  let encryption: EncryptionReading = { kind: "not-read" };
  if (databaseConfigured && postgresConnectionCheck.status === "pass") {
    try {
      const diagnosis = await dependencies.readEncryption(
        databaseUrl as string,
        {
          connectionTimeoutMs: doctorPostgresTimeoutMs,
          operationTimeoutMs: doctorPostgresTimeoutMs * 6,
          transport: createDatabaseTransportPolicy(options.databaseTransport, {
            environment: options.databaseEnvironment ?? "production",
          }),
        },
        options.encryptionKeyDirectory,
      );
      encryption =
        diagnosis === undefined ? { kind: "not-installed" } : { diagnosis, kind: "read" };
    } catch {
      encryption = { kind: "unreadable" };
    }
  }
  const [activationCheck, ...encryptionKeyChecks] = encryptionChecks(encryption, {
    environment: options.databaseEnvironment ?? "production",
    protectedLevels: protectedLevelsLine(
      options.databaseEnvironment ?? "production",
      encryption.kind === "read" && encryption.diagnosis.setup.activated,
    ),
  }) as readonly [EncryptionCheck, ...EncryptionCheck[]];

  const encodingCheck = identifierChecks.filter((check) => check.id === "postgresql.encoding");
  const accountIdentifierCheck = identifierChecks.filter(
    (check) => check.id === "accounts.identifiers",
  );

  const identityCheck = identityConfigurationCheck(options.identityConfiguration);
  const clientAddressDoctorCheck = clientAddressCheck(options.clientAddress);
  const passwordListDoctorCheck = passwordListCheck(
    dependencies.readPasswordList ?? (() => passwordListStatus()),
  );
  const breachCheckDoctorCheck = await breachCheckCheck(
    options.passwordBreachCheck,
    dependencies.probePasswordBreachCheck ?? ((setting) => probePasswordBreachCheck(setting)),
  );
  const transportCheck = databaseTransportCheck(
    options.databaseTransport,
    options.databaseUrl,
    options.databaseEnvironment,
  );

  // Two separate questions, deliberately. "Is a provider configured and reachable?" is
  // infrastructure diagnostics; "can every module's declared bucket be bound?" is what decides
  // whether modules run. Conflating them would let a momentary network blip read as a module
  // problem (ADR 0030).
  let storageCheck: DoctorCheck;
  if (storageConfigurationError !== undefined) {
    // A failure, unlike an unreachable provider: this is not a network condition an operator can
    // wait out. `startApi` refuses to start on exactly this input, so a deployment carrying it is
    // genuinely not ready, and saying so is what stops the operator from discovering it at boot.
    storageCheck = freezeCheck(
      "object-storage.integration",
      "failure",
      "Object storage configuration invalid",
      [
        `The object-storage settings were rejected: ${storageConfigurationError}.`,
        "Nothing was connected to and no credential is shown. Correct the S3_* values and run Doctor again.",
      ],
    );
  } else if (!storageConfig) {
    storageCheck = freezeCheck(
      "object-storage.integration",
      "skipped",
      "Object storage not configured",
      ["No S3_ENDPOINT is set. This is a complete deployment unless a module requires storage."],
    );
  } else {
    try {
      await dependencies.probeStorage(storageConfig);
      storageCheck = freezeCheck("object-storage.integration", "pass", "Object storage reachable", [
        describeStorageProvider(storageConfig),
        // Said plainly rather than implied: this probe used the endpoint Core talks to, and a
        // separate browser-facing origin is by definition something a browser reaches and this
        // process may not. Reporting "reachable" without that caveat would let an operator conclude
        // direct delivery works when only half of it was tested.
        ...(storageConfig.deliveryEndpoint === storageConfig.endpoint
          ? []
          : [
              "The browser delivery origin is configured separately and was not probed; verify it from a browser. Any reverse proxy in front of it must pass the original Host header through unchanged, or signed read URLs will be rejected.",
            ]),
      ]);
    } catch {
      // A warning, never a failure: the provider is configured, and a module that is already
      // running keeps running through a transient outage. Reporting this as `not-ready` would make
      // the platform look broken because a network hiccup happened while Doctor ran.
      storageCheck = freezeCheck(
        "object-storage.integration",
        "warning",
        "Object storage unreachable",
        [
          describeStorageProvider(storageConfig),
          "The configured storage service did not respond. Modules already running are unaffected.",
        ],
      );
    }
  }

  const storageBindings = discoveredModules
    ? storageBindingsCheck(discoveredModules, eligibilityEntries, storageConfig)
    : freezeCheck("object-storage.bindings", "skipped", "Storage bindings skipped", [
        "Complete module discovery is required.",
      ]);

  // Outbound email, reported the same way storage is: configured-and-reachable, configured-but-not
  // answering, or simply absent. Absent is deliberately `skipped` rather than a warning — nothing in
  // the platform sends email yet, so an installation without SMTP is complete rather than degraded
  // (ADR 0037).
  let mailCheck: DoctorCheck;
  let mailConfig: MailProviderConfig | undefined;
  let mailConfigurationError: string | undefined;
  try {
    mailConfig = createMailProviderConfig(options.mailConfiguration, {
      environment: hostEnvironment,
    });
  } catch (error) {
    // The sanitized code only — never the host, the username, or the password.
    mailConfigurationError =
      error instanceof MailConfigError ? error.code : "MAIL_CONFIGURATION_INVALID";
  }

  // Dashboard mail (ADR 0107): read through the API's own store, read-only. Its directory is checked
  // whichever source is in use, because the API refuses to start on unsafe files either way.
  let mailDirectory: string | undefined;
  let mailDirectoryError: string | undefined;
  try {
    mailDirectory = resolveMailDirectorySetting(options.mailDirectory);
  } catch (error) {
    mailDirectoryError =
      error instanceof MailDirectoryError ? error.code : "MAIL_DIRECTORY_PATH_INVALID";
  }
  let dashboardMail:
    | { readonly state: DashboardMailState; readonly config?: MailProviderConfig }
    | undefined;
  if (mailDirectory !== undefined) {
    let database:
      | { readonly connectionString: string; readonly options: PostgresPoolOptions }
      | undefined;
    if (databaseConfigured && postgresConnectionCheck.status === "pass") {
      try {
        database = {
          connectionString: databaseUrl as string,
          options: {
            connectionTimeoutMs: doctorPostgresTimeoutMs,
            operationTimeoutMs: doctorPostgresTimeoutMs,
            transport: createDatabaseTransportPolicy(options.databaseTransport, {
              environment: options.databaseEnvironment ?? "production",
            }),
          },
        };
      } catch {
        database = undefined;
      }
    }
    try {
      dashboardMail = await (dependencies.readDashboardMail ?? readDashboardMailForRuntime)({
        database,
        directory: mailDirectory,
      });
    } catch {
      dashboardMail = {
        state: { fault: "MAIL_DIRECTORY_UNREADABLE", revision: null, status: "fault" },
      };
    }
  }
  const dashboardState =
    dashboardMail === undefined
      ? undefined
      : dashboardMailStateCheck(dashboardMail.state, Date.now());

  if (mailDirectoryError !== undefined) {
    mailCheck = freezeCheck(
      "outbound-email.configuration",
      "failure",
      "Dashboard mail directory setting invalid",
      [
        `EKKLESIA_MAIL_DIR was rejected: ${mailDirectoryError}.`,
        "The API will not start with it. Nothing was read.",
      ],
    );
  } else if (dashboardState?.status === "failure") {
    mailCheck = freezeCheck(
      "outbound-email.configuration",
      "failure",
      dashboardState.summary,
      dashboardState.details,
    );
  } else if (mailConfigurationError !== undefined) {
    mailCheck = freezeCheck(
      "outbound-email.configuration",
      "failure",
      "Outbound email configuration invalid",
      [
        `The SMTP settings were rejected: ${mailConfigurationError}.`,
        "Nothing was connected to and no credential is shown. Correct the EKKLESIA_SMTP_* values and run Doctor again.",
      ],
    );
  } else if (mailConfig) {
    // Host configuration always wins (ADR 0107, D4).
    const source =
      mailDirectory === undefined
        ? []
        : [
            "Source: the server's EKKLESIA_SMTP_* settings, which take precedence over Settings → Email.",
          ];
    try {
      await dependencies.probeMail(mailConfig);
      mailCheck = freezeCheck("outbound-email.configuration", "pass", "Outbound email reachable", [
        describeMailProvider(mailConfig),
        ...source,
        // Said plainly: this connected and, where credentials are set, authenticated. It did not
        // send anything, so it proves the relay accepts this deployment — not that a message would
        // reach an inbox, which depends on SPF, DKIM, DMARC, and the relay's own authorization
        // policy and cannot be established from here.
        "Connected without sending a message. Deliverability still depends on the relay's authorization policy and this domain's SPF/DKIM/DMARC records.",
      ]);
    } catch {
      // A warning, never a failure, exactly as for storage: the configuration is valid and nothing
      // in the platform depends on mail yet, so a relay that is briefly unreachable — or one that
      // declines a bare connectivity check — must not make the deployment read as broken.
      mailCheck = freezeCheck(
        "outbound-email.configuration",
        "warning",
        "Outbound email unreachable",
        [
          describeMailProvider(mailConfig),
          ...source,
          "The configured SMTP service did not accept a connection. Some relays also refuse a connection that sends no message, so verify with a real send before treating this as an outage.",
        ],
      );
    }
  } else if (dashboardMail === undefined) {
    mailCheck = freezeCheck(
      "outbound-email.configuration",
      "skipped",
      "Outbound email not configured",
      [
        "No EKKLESIA_SMTP_HOST is set. The platform runs and the bootstrap owner can sign in, but email verification and account recovery cannot deliver.",
      ],
    );
  } else if (dashboardState !== undefined) {
    mailCheck = freezeCheck(
      "outbound-email.configuration",
      dashboardState.status,
      dashboardState.summary,
      dashboardState.details,
    );
  } else if (dashboardMail.config === undefined) {
    mailCheck = freezeCheck(
      "outbound-email.configuration",
      "warning",
      "Dashboard mail settings changed",
      ["The Dashboard mail settings changed while Doctor read them. Run Doctor again."],
    );
  } else {
    const dashboardConfig = dashboardMail.config;
    // The same transport and the same outbound address rules a Dashboard send uses (D7).
    const internalHosts = mailInternalHosts({
      databaseUrl: typeof options.databaseUrl === "string" ? options.databaseUrl : undefined,
      // The raw setting, so a storage endpoint Doctor rejected above is still kept out of reach.
      storageEndpoint: storageConfig?.endpoint ?? options.storageConfiguration?.endpoint,
    });
    try {
      await dependencies.probeMail(dashboardConfig, { internalHosts });
      mailCheck = freezeCheck("outbound-email.configuration", "pass", "Outbound email reachable", [
        describeMailProvider(dashboardConfig),
        "Source: Settings → Email.",
        "Connected without sending a message. Deliverability still depends on the relay's authorization policy and this domain's SPF/DKIM/DMARC records.",
      ]);
    } catch (error) {
      const refusal = mailFailureRefusal(error);
      mailCheck = freezeCheck(
        "outbound-email.configuration",
        "warning",
        refusal === undefined ? "Outbound email unreachable" : "Outbound email relay refused",
        [
          describeMailProvider(dashboardConfig),
          "Source: Settings → Email.",
          refusal === undefined
            ? "The configured SMTP service did not accept a connection. Some relays also refuse a connection that sends no message, so verify with a real send before treating this as an outage."
            : `The relay's address is ${mailRefusalWords(refusal)}, which Dashboard mail never connects to. Nothing was connected to. Choose another relay in Settings → Email, or configure mail on the server instead.`,
        ],
      );
    }
  }

  // The installer's last recorded inspection of the host's storage (ADR 0102 §16), of the backup
  // destination (ADR 0103 §3) and its runs (ADR 0102 §11), and of the installation's own certificates
  // (ADR 0112 §8): read from its report (above), never measured here, since this process can't see the
  // host's block devices, mounts or TLS directory. The listener for proxies on other machines (ADR 0114
  // §3) comes from the same report: the installer's last comparison, never made here.
  let storageEncryption: DoctorCheck;
  let backupStorage: DoctorCheck;
  let backupRecent: DoctorCheck;
  let remoteProxy: DoctorCheck;
  let certificates: DoctorCheck;
  let managedProxy: DoctorCheck;
  let publicCertificates: DoctorCheck;
  let platformUpdate: DoctorCheck;
  if (installationReport === undefined) {
    storageEncryption = unreadableStorageEncryptionCheck();
    backupStorage = unreadableBackupStorageCheck();
    backupRecent = unreadableBackupRecentCheck();
    remoteProxy = remoteProxyCheck({ kind: "unreadable", problem: "unreadable" });
    certificates = unreadableCertificatesCheck();
    [publicCertificates, managedProxy] = unreadableManagedProxyChecks();
    platformUpdate = unreadablePlatformUpdateCheck();
  } else {
    storageEncryption = storageEncryptionCheck(installationReport);
    backupStorage = backupStorageCheck(installationReport);
    backupRecent = backupRecentCheck(installationReport, Date.now());
    remoteProxy = remoteProxyCheck(installationReport);
    certificates = certificatesCheck(installationReport);
    publicCertificates = publicCertificatesCheck(installationReport, Date.now());
    managedProxy = managedProxyCheck(installationReport);
    platformUpdate = platformUpdateCheck(installationReport);
  }

  return publishReport([
    buildCheck,
    runtimeCheck,
    platformUpdate,
    moduleCheck,
    dependencyCheck,
    compatibilityCheck,
    permissionsCheck,
    lifecycleCheck,
    configurationCheck,
    schemaCheck,
    migrationCheck,
    transportCheck,
    postgresConnectionCheck,
    postgresPlanCheck,
    ...encodingCheck,
    ...databaseRoleCheckResults,
    identityCheck,
    clientAddressDoctorCheck,
    passwordListDoctorCheck,
    breachCheckDoctorCheck,
    ...accountIdentifierCheck,
    storageCheck,
    storageBindings,
    mailCheck,
    activationCheck,
    ...encryptionKeyChecks,
    storageEncryption,
    backupStorage,
    backupRecent,
    remoteProxy,
    managedProxy,
    certificates,
    publicCertificates,
    ...auditChecks,
    inventoryCheck,
    ...eventChecks,
    permissionReview,
  ]);
}
