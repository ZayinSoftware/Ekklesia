import {
  DEFAULT_STORAGE_BUCKET_PREFIX,
  isValidStorageBucketPrefix,
  STORAGE_BUCKET_PREFIX_MAX_LENGTH,
} from "./binding.js";

export type StorageConfigErrorCode =
  | "STORAGE_ACCESS_KEY_MISSING"
  | "STORAGE_BUCKET_PREFIX_INVALID"
  | "STORAGE_DELIVERY_ENDPOINT_INSECURE_IN_PRODUCTION"
  | "STORAGE_DELIVERY_ENDPOINT_INVALID"
  | "STORAGE_DELIVERY_ENDPOINT_WITH_CREDENTIALS"
  | "STORAGE_ENDPOINT_INSECURE_IN_PRODUCTION"
  | "STORAGE_ENDPOINT_INVALID"
  | "STORAGE_ENDPOINT_WITH_CREDENTIALS"
  | "STORAGE_REGION_INVALID"
  | "STORAGE_SECRET_KEY_MISSING";

const storageConfigMessages: Readonly<Record<StorageConfigErrorCode, string>> = Object.freeze({
  STORAGE_ACCESS_KEY_MISSING: "A storage access key is required when a storage endpoint is set.",
  STORAGE_BUCKET_PREFIX_INVALID: "The storage bucket prefix must be lowercase kebab-case.",
  STORAGE_DELIVERY_ENDPOINT_INSECURE_IN_PRODUCTION:
    "A production browser delivery endpoint must use https, or browsers will refuse to load from it.",
  STORAGE_DELIVERY_ENDPOINT_INVALID:
    "The browser delivery endpoint must be an absolute http or https URL.",
  STORAGE_DELIVERY_ENDPOINT_WITH_CREDENTIALS:
    "The browser delivery endpoint must not embed credentials.",
  STORAGE_ENDPOINT_INSECURE_IN_PRODUCTION:
    "A production storage endpoint must use https, exactly as the database transport must use TLS.",
  STORAGE_ENDPOINT_INVALID: "The storage endpoint must be an absolute http or https URL.",
  STORAGE_ENDPOINT_WITH_CREDENTIALS:
    "The storage endpoint must not embed credentials; supply them separately.",
  STORAGE_REGION_INVALID: "The storage region must be a short alphanumeric identifier.",
  STORAGE_SECRET_KEY_MISSING: "A storage secret key is required when a storage endpoint is set.",
});

/**
 * Never carries the endpoint, region, access key, secret key, or any other configured value — only a
 * fixed code and message. Matching `IdentityConfigError` and `DatabaseTransportError` exactly, and
 * for a sharper reason here: two of the values this validates are credentials.
 */
export class StorageConfigError extends Error {
  readonly code: StorageConfigErrorCode;

  constructor(code: StorageConfigErrorCode) {
    super(storageConfigMessages[code]);
    this.name = "StorageConfigError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export type StorageEnvironment = "development" | "production";

export interface StorageProviderConfigInput {
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly accessKey?: string | undefined;
  readonly secretKey?: string | undefined;
  readonly forcePathStyle?: string | boolean | undefined;
  readonly bucketPrefix?: string | undefined;
  /** The origin a **browser** reaches object storage on, when that differs from `endpoint`. */
  readonly deliveryEndpoint?: string | undefined;
}

/**
 * The validated host storage configuration.
 *
 * **Modules never see this.** It reaches Core's provider and nothing else; the module-facing
 * `ModuleStorage` contract has no accessor that could return an endpoint, a region, or a credential
 * (ADR 0030).
 */
export interface StorageProviderConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly accessKey: string;
  readonly secretKey: string;
  /** True for every S3-compatible service that is not AWS itself — SeaweedFS and MinIO both require
   * it — so it defaults on. Virtual-host addressing needs wildcard DNS the typical self-hosted
   * deployment does not have. */
  readonly forcePathStyle: boolean;
  readonly bucketPrefix: string;
  /**
   * The origin browser-facing read URLs are signed for.
   *
   * Equal to `endpoint` unless the deployment separates them, which is the common case once Core and
   * the storage service share a private network: Core reaches the service at something like
   * `http://object-storage:8333`, a name that means nothing in a browser, while the browser reaches
   * it through a public name.
   *
   * The two roles cannot be collapsed by rewriting a URL after the fact. An S3-compatible signature
   * covers the request's `Host` header, so a URL signed for one host and then re-pointed at another
   * fails verification — which is why this is a *signing* input rather than a post-processing step.
   * What the signature does **not** cover is the scheme, so terminating TLS at a reverse proxy and
   * forwarding plaintext to the storage service verifies correctly, provided the proxy passes the
   * original `Host` through unchanged.
   */
  readonly deliveryEndpoint: string;
}

interface EndpointErrorCodes {
  readonly invalid: StorageConfigErrorCode;
  readonly withCredentials: StorageConfigErrorCode;
  readonly insecure: StorageConfigErrorCode;
}

/** Applies one rule set to both endpoints, so the browser-facing origin can never be validated more
 * loosely than the one Core itself uses. */
function normalizeEndpoint(
  value: string,
  environment: StorageEnvironment,
  codes: EndpointErrorCodes,
): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new StorageConfigError(codes.invalid);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new StorageConfigError(codes.invalid);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new StorageConfigError(codes.withCredentials);
  }
  if (environment === "production" && parsed.protocol !== "https:") {
    throw new StorageConfigError(codes.insecure);
  }
  return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, ""));
}

const DEFAULT_REGION = "us-east-1";
const REGION_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/u;

function parseBoolean(value: string | boolean | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "boolean") {
    return value;
  }
  return value !== "false";
}

/**
 * Validates the host's storage configuration, or reports that storage is not configured at all.
 *
 * **Storage is optional.** An installation with no `endpoint` returns `undefined`, and that is a
 * complete, valid deployment: modules that declare no buckets run exactly as before. Only a module
 * that actually requires a bucket is affected, and it is reported blocked rather than crashing
 * anything (ADR 0030).
 *
 * Once an endpoint *is* set, credentials become required — a half-configured provider that silently
 * attempted anonymous access would be a worse failure than a loud one.
 *
 * Production requires `https`, on the same reasoning the database transport requires verified TLS:
 * object bytes for a church may include member photographs and pastoral material, and shipping them
 * over plaintext because it was convenient is not a tradeoff this platform makes. Development may
 * use `http`, which is what the repository's own SeaweedFS Compose service speaks.
 *
 * An endpoint carrying userinfo is rejected outright rather than stripped: credentials belong in
 * their own fields, where they are never logged, and a URL that embeds them tends to end up in
 * places a URL is printed.
 */
export function createStorageProviderConfig(
  input: StorageProviderConfigInput | undefined,
  options: { readonly environment?: StorageEnvironment } = {},
): StorageProviderConfig | undefined {
  const endpoint = input?.endpoint?.trim();
  if (endpoint === undefined || endpoint === "") {
    return undefined;
  }

  const environment = options.environment ?? "production";
  const normalizedEndpoint = normalizeEndpoint(endpoint, environment, {
    insecure: "STORAGE_ENDPOINT_INSECURE_IN_PRODUCTION",
    invalid: "STORAGE_ENDPOINT_INVALID",
    withCredentials: "STORAGE_ENDPOINT_WITH_CREDENTIALS",
  });

  // Unset means the one endpoint serves both roles, which is correct whenever Core and the browser
  // reach storage by the same name — the repository's own development stack publishes the service on
  // loopback, so the ordinary developer configures nothing here at all.
  const deliveryInput = input?.deliveryEndpoint?.trim();
  const deliveryEndpoint =
    deliveryInput === undefined || deliveryInput === ""
      ? normalizedEndpoint
      : normalizeEndpoint(deliveryInput, environment, {
          insecure: "STORAGE_DELIVERY_ENDPOINT_INSECURE_IN_PRODUCTION",
          invalid: "STORAGE_DELIVERY_ENDPOINT_INVALID",
          withCredentials: "STORAGE_DELIVERY_ENDPOINT_WITH_CREDENTIALS",
        });

  const region = input?.region?.trim() === "" ? undefined : input?.region?.trim();
  if (region !== undefined && !REGION_PATTERN.test(region)) {
    throw new StorageConfigError("STORAGE_REGION_INVALID");
  }

  const accessKey = input?.accessKey;
  if (typeof accessKey !== "string" || accessKey.trim() === "") {
    throw new StorageConfigError("STORAGE_ACCESS_KEY_MISSING");
  }
  const secretKey = input?.secretKey;
  if (typeof secretKey !== "string" || secretKey.trim() === "") {
    throw new StorageConfigError("STORAGE_SECRET_KEY_MISSING");
  }

  const bucketPrefix = input?.bucketPrefix?.trim();
  if (
    bucketPrefix !== undefined &&
    bucketPrefix !== "" &&
    !isValidStorageBucketPrefix(bucketPrefix)
  ) {
    throw new StorageConfigError("STORAGE_BUCKET_PREFIX_INVALID");
  }

  return Object.freeze({
    accessKey,
    bucketPrefix:
      bucketPrefix === undefined || bucketPrefix === ""
        ? DEFAULT_STORAGE_BUCKET_PREFIX
        : bucketPrefix,
    deliveryEndpoint,
    endpoint: normalizedEndpoint,
    forcePathStyle: parseBoolean(input?.forcePathStyle, true),
    region: region ?? DEFAULT_REGION,
    secretKey,
  });
}

/**
 * A one-line operator-facing description of the configured provider that is safe to print anywhere —
 * Doctor output, a log line, a support transcript.
 *
 * It names the endpoint's **origin only** (never a path, query, or userinfo), the region, the
 * addressing style, and the bucket prefix. It never includes the access key, the secret key, or any
 * value derived from them. `describeDatabaseTransport` sets the same precedent.
 */
export function describeStorageProvider(config: StorageProviderConfig): string {
  const origin = new URL(config.endpoint).origin;
  const deliveryOrigin = new URL(config.deliveryEndpoint).origin;
  // Named only when it differs, so the ordinary single-origin deployment reads exactly as it did
  // before this distinction existed. Both are host infrastructure names, never credentials.
  const delivery = deliveryOrigin === origin ? "" : ` · browser delivery ${deliveryOrigin}`;
  return `S3-compatible endpoint ${origin} · region ${config.region} · ${
    config.forcePathStyle ? "path-style" : "virtual-host-style"
  } · bucket prefix "${config.bucketPrefix}"${delivery}`;
}

export { STORAGE_BUCKET_PREFIX_MAX_LENGTH };
