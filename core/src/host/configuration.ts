import type { ModuleSecretSource } from "@ekklesia/contracts";
import type { DatabaseTransportPolicyInput } from "../database/index.js";
import type { ClientAddressConfigInput } from "../identity/index.js";
import type { MailProviderConfigInput } from "../mail/index.js";
import { createEnvironmentModuleSecretSource } from "../modules/configuration.js";
import type { StorageProviderConfigInput } from "../storage/index.js";

/**
 * A deployment's environment, passed **as an argument**.
 *
 * `process.env` satisfies this, but nothing here reads it: the repository rule that only
 * executables touch the process environment is preserved exactly as
 * `createEnvironmentModuleSecretSource` preserves it, and it is what makes every variable this
 * module understands testable without mutating global state.
 */
export type HostEnvironment = Readonly<Record<string, string | undefined>>;

export type HostEnvironmentName = "development" | "production";

/**
 * The identity settings as they appear in the environment — strings, unvalidated.
 *
 * Typed as `string | undefined` rather than `unknown` so this one object can be handed to both
 * `createIdentityConfig` (which validates it) and Doctor's `identityConfiguration` (which validates
 * it and reports the sanitized code) without either side re-deriving it.
 */
export interface HostIdentityEnvironmentInput {
  readonly baseUrl: string | undefined;
  /** Where an emailed verification or reset link sends a browser. Unset means the Dashboard is
   * served from `baseUrl`, which is the ordinary same-origin production shape (ADR 0038). */
  readonly dashboardOrigin: string | undefined;
  readonly publicSignupEnabled: string | undefined;
  readonly secret: string | undefined;
  readonly trustedOrigins: readonly string[] | undefined;
}

/**
 * Every host infrastructure input an Ekklesia executable resolves from its environment.
 *
 * Deliberately **unvalidated**: each consumer runs the same Core validator over these values, but
 * they do so at different moments and want different failure behaviour. `startApi` wants a
 * malformed value to abort startup; Doctor wants it reported as a sanitized code in a check. If this
 * type were pre-validated, Doctor could never report a configuration error — the load would have
 * thrown before a report existed.
 *
 * The API listener's own `host`/`port` are deliberately absent: they describe the API process, not
 * the host infrastructure a diagnostic evaluates, and Doctor has no use for them.
 */
/**
 * Where the security audit's **public** evidence lies on this host (ADR 0080 §6; plan task 12):
 * the audit data directory, holding the checkpoint file, and the signing key's public key file. Both
 * raw and unvalidated, `undefined` when unset. The private key's location is deliberately not here:
 * this configuration is loaded by the API, and only the audit worker ever reads that path (#197).
 */
export interface HostAuditEvidenceInput {
  readonly directory: string | undefined;
  readonly publicKeyFile: string | undefined;
}

export interface HostConfiguration {
  /** `EKKLESIA_AUDIT_DIR` and `EKKLESIA_AUDIT_PUBLIC_KEY_FILE`. */
  readonly audit: HostAuditEvidenceInput;
  /** `"development"` only when `NODE_ENV` is exactly that string, so an unset or misspelled value
   * validates as production and never silently relaxes a security rule. */
  readonly environment: HostEnvironmentName;
  /** `undefined` when no mode is set at all, which selects direct mode. */
  readonly clientAddress: ClientAddressConfigInput | undefined;
  readonly databaseTransport: DatabaseTransportPolicyInput;
  readonly databaseUrl: string | undefined;
  readonly identity: HostIdentityEnvironmentInput;
  /**
   * `EKKLESIA_ENCRYPTION_KEY_DIR`, raw and unvalidated: the host directory that holds the root key
   * file (ADR 0081 §4). `undefined` when unset, as on every installation that has no root key. The
   * path only: nothing that reads the environment reads the key.
   */
  readonly encryptionKeyDirectory: string | undefined;
  /**
   * `EKKLESIA_INSTALLATION_REPORT_FILE`, raw and unvalidated: the installer's credential-free report
   * on this host (ADR 0102 §3), mounted read-only where Doctor runs and into the API, where Settings →
   * System reads it (ADR 0130). `undefined` when unset, as in a manual deployment.
   */
  readonly installationReportFile: string | undefined;
  readonly mail: MailProviderConfigInput;
  /**
   * `EKKLESIA_MAIL_DIR`, raw and unvalidated: where Dashboard mail's settings live (ADR 0107).
   * `undefined` when unset, which means Dashboard mail is not offered. Every executable passes it to
   * `resolveMailDirectorySetting`, the one place it is interpreted.
   */
  readonly mailDirectory: string | undefined;
  /**
   * `EKKLESIA_SETUP_DIR`, raw: where the API asks this server to open the guided setup (ADR 0135 §8).
   * `undefined` in a manual deployment, which has none.
   */
  readonly setupDirectory: string | undefined;
  /**
   * `EKKLESIA_MODULE_REQUESTS_DIR`, raw: where the API asks this server to install and remove modules
   * (ADR 0143 §3). `undefined` in a manual deployment, which has nothing that listens.
   */
  readonly moduleRequestsDirectory: string | undefined;
  /**
   * `EKKLESIA_BACKUP_REQUESTS_DIR`, raw: where the API asks this server for a backup now (ADR 0167 §13).
   * `undefined` in a manual deployment, which has nothing that listens.
   */
  readonly backupRequestsDirectory: string | undefined;
  /**
   * Whether `EKKLESIA_MIGRATION_DATABASE_URL`, the owner role's credential, is set (ADR 0084 §6).
   * Only whether: the value is never carried here. The API refuses to start with it, and Doctor
   * fails, because both load module code and nothing that does may hold the owner's credential.
   */
  readonly migrationCredentialPresent: boolean;
  /**
   * Whether `EKKLESIA_SEALER_DATABASE_URL`, the audit worker's sealer credential, is set (ADR 0084
   * P4). Only whether. The API refuses to start with it: code in the API process must have no route
   * to the chain's links or the sealer's progress.
   */
  readonly sealerCredentialPresent: boolean;
  /**
   * Whether `EKKLESIA_BACKUP_DATABASE_URL`, the read-only backup role's credential, is set (ADR 0102
   * §6). Only whether. The API refuses to start with it, and Doctor fails while it holds it: neither
   * the API nor any module it loads may hold another role's credential, and this one reads every
   * table.
   */
  readonly backupCredentialPresent: boolean;
  /**
   * `EKKLESIA_MODULE_DATABASE_SECRET`, raw and unvalidated: what each module's database password is
   * derived from (ADR 0153 §2). `moduleDatabaseAccess` interprets it, and needs it only where the
   * database has separate roles.
   */
  readonly moduleDatabaseSecret: string | undefined;
  /** The deployment's module secrets, resolvable only under names Core derives from a module's own
   * declared keys — there is no arbitrary variable lookup. */
  readonly moduleSecrets: ModuleSecretSource;
  /** `EKKLESIA_MODULES_DIR`, raw and unvalidated: `undefined` only when the variable is unset. Every
   * executable passes it to `resolveModulesDirectory`, the one place it is interpreted (ADR 0048),
   * so a relative or blank value is refused there rather than repaired here. */
  readonly modulesDirectory: string | undefined;
  /**
   * `EKKLESIA_PASSWORD_BREACH_CHECK`, raw and unvalidated (ADR 0101 §6): off, `haveibeenpwned`, or a
   * local range server's https:// address. Unset is off, the default. The API and the host commands
   * read it from the same env file and validate it with `parsePasswordBreachCheckSetting`.
   */
  readonly passwordBreachCheck: string | undefined;
  readonly storage: StorageProviderConfigInput;
}

function splitList(value: string | undefined): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** Omitted entirely when no mode is set: reading `header`/`trustedProxies` only when `mode` is
 * actually present keeps an operator from half-configuring proxy mode by setting one of three
 * variables. */
function readClientAddress(environment: HostEnvironment): ClientAddressConfigInput | undefined {
  const mode = environment.EKKLESIA_CLIENT_ADDRESS_MODE;
  if (mode === undefined) {
    return undefined;
  }
  return {
    header: environment.EKKLESIA_CLIENT_ADDRESS_HEADER,
    mode,
    trustedProxies: splitList(environment.EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES),
  };
}

/**
 * The one place any Ekklesia executable turns a deployment environment into host infrastructure
 * configuration.
 *
 * It exists because the alternative was demonstrably wrong: `apps/api` and `pnpm doctor` each read
 * their own subset of the same variables, and the subsets drifted. Doctor never read `S3_*` at all,
 * so a correctly configured installation was told its object storage was "not configured" and every
 * module requiring a bucket was reported blocked — while `startApi`, from the identical environment,
 * bound those buckets and ran the modules. A diagnostic that disagrees with the runtime it
 * diagnoses is worse than no diagnostic.
 *
 * So there is now exactly one mapping from variable names to typed inputs, and both executables call
 * it. Validation stays where it already lives — `createIdentityConfig`,
 * `createDatabaseTransportPolicy`, `createStorageProviderConfig`, `createMailProviderConfig` — and
 * is deliberately *not* performed here, so each caller keeps its own failure behaviour.
 *
 * Nothing is read from `process.env`, and nothing here logs, prints, or serializes: the returned
 * object carries the identity secret, both storage credentials, and the SMTP password.
 */
/** What the API reports when it refuses to start with the owner role's credential (ADR 0084 §6). It
 * names the variable, never its value. */
export const MIGRATION_CREDENTIAL_IN_API_MESSAGE =
  "EKKLESIA_MIGRATION_DATABASE_URL is set in the API's environment. Only the migration commands may hold the owner role's credential: keep it in .env.migrations, never in .env or ekklesia.env (ADR 0084).";

/** What the API reports when it refuses to start with the sealer role's credential (ADR 0084 P4). */
export const SEALER_CREDENTIAL_IN_API_MESSAGE =
  "EKKLESIA_SEALER_DATABASE_URL is set in the API's environment. Only the audit worker may hold the sealer role's credential: keep it in .env.audit or audit.env, never in .env or ekklesia.env (ADR 0084 P4).";

/** What the API reports when it refuses to start with the backup role's credential (ADR 0102 §6). */
export const BACKUP_CREDENTIAL_IN_API_MESSAGE =
  "EKKLESIA_BACKUP_DATABASE_URL is set in the API's environment. Only provisioning and the backups may hold the backup role's credential: keep it in .env.backup or backup.env, never in .env or ekklesia.env (ADR 0102 §6).";

export function loadHostConfiguration(environment: HostEnvironment): HostConfiguration {
  return Object.freeze({
    audit: Object.freeze({
      directory: environment.EKKLESIA_AUDIT_DIR,
      publicKeyFile: environment.EKKLESIA_AUDIT_PUBLIC_KEY_FILE,
    }),
    clientAddress: readClientAddress(environment),
    databaseTransport: {
      ...(environment.EKKLESIA_DATABASE_CA === undefined
        ? {}
        : { certificateAuthority: environment.EKKLESIA_DATABASE_CA }),
      ...(environment.EKKLESIA_DATABASE_TLS_MODE === undefined
        ? {}
        : { mode: environment.EKKLESIA_DATABASE_TLS_MODE }),
    },
    databaseUrl: environment.DATABASE_URL,
    environment: environment.NODE_ENV === "development" ? "development" : "production",
    migrationCredentialPresent: (environment.EKKLESIA_MIGRATION_DATABASE_URL ?? "").trim() !== "",
    sealerCredentialPresent: (environment.EKKLESIA_SEALER_DATABASE_URL ?? "").trim() !== "",
    backupCredentialPresent: (environment.EKKLESIA_BACKUP_DATABASE_URL ?? "").trim() !== "",
    identity: {
      baseUrl: environment.EKKLESIA_IDENTITY_BASE_URL,
      dashboardOrigin: environment.EKKLESIA_DASHBOARD_ORIGIN,
      publicSignupEnabled: environment.EKKLESIA_PUBLIC_SIGNUP_ENABLED,
      secret: environment.EKKLESIA_IDENTITY_SECRET,
      trustedOrigins: splitList(environment.EKKLESIA_IDENTITY_TRUSTED_ORIGINS),
    },
    encryptionKeyDirectory: environment.EKKLESIA_ENCRYPTION_KEY_DIR,
    installationReportFile: environment.EKKLESIA_INSTALLATION_REPORT_FILE,
    moduleDatabaseSecret: environment.EKKLESIA_MODULE_DATABASE_SECRET,
    // Names follow the platform's own `EKKLESIA_<DOMAIN>_<FIELD>` convention rather than a
    // provider's. Absent host means this installation sends no outbound email, which is a complete
    // deployment (ADR 0037); username and password are optional as a pair, because a relay
    // authorized by source IP has neither.
    mail: {
      fromAddress: environment.EKKLESIA_SMTP_FROM_ADDRESS,
      fromName: environment.EKKLESIA_SMTP_FROM_NAME,
      // The name this client announces in `EHLO`. Optional, and unset is the ordinary case: it
      // matters only where the machine's own hostname is not a fully qualified name the relay will
      // accept.
      heloName: environment.EKKLESIA_SMTP_HELO_NAME,
      host: environment.EKKLESIA_SMTP_HOST,
      password: environment.EKKLESIA_SMTP_PASSWORD,
      port: environment.EKKLESIA_SMTP_PORT,
      security: environment.EKKLESIA_SMTP_SECURITY,
      username: environment.EKKLESIA_SMTP_USERNAME,
    },
    mailDirectory: environment.EKKLESIA_MAIL_DIR,
    setupDirectory: environment.EKKLESIA_SETUP_DIR,
    moduleRequestsDirectory: environment.EKKLESIA_MODULE_REQUESTS_DIR,
    backupRequestsDirectory: environment.EKKLESIA_BACKUP_REQUESTS_DIR,
    moduleSecrets: createEnvironmentModuleSecretSource(environment),
    modulesDirectory: environment.EKKLESIA_MODULES_DIR,
    passwordBreachCheck: environment.EKKLESIA_PASSWORD_BREACH_CHECK,
    // The `S3_*` names ADR 0004 already established for this repository's Compose stack. Absent
    // endpoint means this installation has no object storage, which is a complete deployment
    // (ADR 0030).
    storage: {
      accessKey: environment.S3_ACCESS_KEY,
      bucketPrefix: environment.S3_BUCKET_PREFIX,
      // Optional, and unset is the ordinary case: it matters only where the name Core reaches
      // storage by is not a name a browser could resolve.
      deliveryEndpoint: environment.S3_DELIVERY_ENDPOINT,
      endpoint: environment.S3_ENDPOINT,
      forcePathStyle: environment.S3_FORCE_PATH_STYLE,
      region: environment.S3_REGION,
      secretKey: environment.S3_SECRET_KEY,
    },
  });
}
