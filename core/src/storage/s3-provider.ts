import { Readable } from "node:stream";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  isValidModuleStorageKey,
  type ModuleStorageBody,
  ModuleStorageError,
  type ModuleStorageListing,
  type ModuleStorageListOptions,
  type ModuleStorageObject,
  type ModuleStorageObjectMetadata,
  type ModuleStoragePutOptions,
  type ModuleStorageReadUrl,
} from "@ekklesia/contracts";
import type { StorageProviderConfig } from "./config.js";
import type { StorageProvider } from "./provider.js";

/**
 * The platform's first real `StorageProvider`, speaking the S3-compatible protocol.
 *
 * **It is not named after a product, and it must not become one.** SeaweedFS is what the
 * repository's development Compose stack runs and the likely deployment target (ADR 0004), but
 * nothing here depends on SeaweedFS: the same code addresses MinIO, AWS S3, Garage, or anything else
 * speaking the protocol, selected purely by host configuration (ADR 0030).
 *
 * Server-only, and structurally so: this module imports `node:stream` and the AWS SDK, so a browser
 * bundle importing it would fail to build. `@ekklesia/module-ui-sdk` and `surfaces/*` never reach it,
 * because a module never imports Core at all.
 */

/** Bounds a single listing page. S3-compatible providers cap this at 1000 regardless. */
const MAX_LIST_PAGE_SIZE = 1000;

interface S3LikeError {
  readonly name?: unknown;
  readonly $metadata?: { readonly httpStatusCode?: unknown };
}

function errorName(error: unknown): string {
  const candidate = error as S3LikeError | null;
  return typeof candidate?.name === "string" ? candidate.name : "";
}

function statusCode(error: unknown): number | undefined {
  const candidate = error as S3LikeError | null;
  const status = candidate?.$metadata?.httpStatusCode;
  return typeof status === "number" ? status : undefined;
}

/**
 * Reduces any provider failure to one of the contract's closed codes.
 *
 * **Nothing from the caught error survives this function** — not its message, not its request id,
 * not the XML body, not the endpoint it was talking to. Provider errors routinely carry the bucket
 * name, the host, and sometimes the full signed request, and a module is entitled to log whatever it
 * catches, so translation here is the only place that boundary can be held.
 *
 * The mapping is verified against the pinned SeaweedFS image (4.28, and 4.53 since #45) rather than
 * assumed from AWS documentation: a missing object reports `NoSuchKey`, a missing bucket
 * `NoSuchBucket`, and — the one that differed from AWS — creating an existing bucket reported
 * `BucketAlreadyExists` on 4.28, where AWS and 4.53 report `BucketAlreadyOwnedByYou`.
 */
function translateStorageError(error: unknown, key?: string): ModuleStorageError {
  // Already one of the contract's own errors — the object-path guard's refusal, for one — and so
  // already sanitized. Re-translating it would turn a precise code into a vague one.
  if (error instanceof ModuleStorageError) {
    return error;
  }
  const name = errorName(error);
  const status = statusCode(error);

  if (name === "NoSuchKey" || name === "NotFound" || (status === 404 && key !== undefined)) {
    return new ModuleStorageError("STORAGE_OBJECT_NOT_FOUND", key);
  }
  if (name === "NoSuchBucket" || status === 404) {
    return new ModuleStorageError("STORAGE_BUCKET_UNAVAILABLE");
  }
  if (
    name === "AccessDenied" ||
    name === "InvalidAccessKeyId" ||
    name === "SignatureDoesNotMatch"
  ) {
    return new ModuleStorageError("STORAGE_OPERATION_DENIED");
  }
  if (status === 403) {
    return new ModuleStorageError("STORAGE_OPERATION_DENIED");
  }
  // Connection-level failures surface as Node system errors or the SDK's own timeout types rather
  // than as an HTTP status, which is exactly the transient case a module is expected to retry.
  if (
    status === undefined &&
    (name.startsWith("Timeout") ||
      name === "TimeoutError" ||
      name === "AbortError" ||
      /ECONN|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ETIMEDOUT/u.test(
        `${name} ${String((error as { code?: unknown } | null)?.code ?? "")}`,
      ))
  ) {
    return new ModuleStorageError("STORAGE_PROVIDER_UNAVAILABLE");
  }
  if (status !== undefined && status >= 500) {
    return new ModuleStorageError("STORAGE_PROVIDER_UNAVAILABLE");
  }
  return new ModuleStorageError("STORAGE_OPERATION_FAILED", key);
}

function metadataFrom(
  key: string,
  source: {
    readonly ContentType?: string | undefined;
    readonly ContentLength?: number | undefined;
    readonly ETag?: string | undefined;
    readonly LastModified?: Date | undefined;
  },
): ModuleStorageObjectMetadata {
  return Object.freeze({
    key,
    // Providers quote the ETag; unquoting keeps the value usable as an HTTP validator without every
    // module learning to strip quotes.
    ...(source.ETag === undefined ? {} : { etag: source.ETag.replaceAll('"', "") }),
    ...(source.ContentLength === undefined ? {} : { contentLength: source.ContentLength }),
    ...(source.ContentType === undefined ? {} : { contentType: source.ContentType }),
    ...(source.LastModified === undefined ? {} : { lastModified: source.LastModified }),
  });
}

/** Converts the contract's accepted body shapes into something the SDK can send without this
 * process buffering a large object. A Web stream becomes a Node stream rather than an array of
 * bytes, which is the whole reason the contract accepts one. */
function toRequestBody(body: ModuleStorageBody): Uint8Array | string | Readable | Blob {
  if (body instanceof ReadableStream) {
    return Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
  }
  return body;
}

/**
 * How long a single exchange with the provider may take before it is abandoned.
 *
 * These exist because the SDK's own defaults are *no deadline at all*: `connectionTimeout` and
 * `socketTimeout` both default to `0`, so a provider that accepts a connection and then goes silent
 * holds the calling module's request handler open forever. That is not a hypothetical failure —
 * an S3-compatible server which has exhausted its storage budget can answer `PutObject` by retrying
 * allocation internally and never replying at all, which is exactly this shape.
 *
 * ADR 0030 promises that a provider failure reaches a module as the transient
 * `STORAGE_PROVIDER_UNAVAILABLE` it is expected to retry through. That promise is unkeepable
 * without a deadline: `translateStorageError` already maps the SDK's `TimeoutError` onto that code,
 * but the branch was unreachable while nothing ever timed out.
 *
 * The bound is deliberately on socket *idleness* rather than on total elapsed time. A module
 * streaming a large object must never be cut off for being big, only for going quiet — an idle
 * timer resets whenever bytes move, whereas a total-elapsed bound would truncate a healthy large
 * transfer. A healthy exchange settles in milliseconds against host-local storage and in well under
 * a second against a remote one, so five seconds without a single byte moving already means
 * something is wrong. Three attempts keep the SDK's resilience to a genuine blip while capping a
 * wholly unresponsive provider at roughly fifteen seconds — long enough never to fire spuriously,
 * short enough that a module's request handler still answers its caller.
 */
export interface S3TransportBounds {
  /** Milliseconds allowed to establish the connection before the attempt is abandoned. */
  readonly connectionTimeoutMs: number;
  /** Milliseconds the socket may sit idle mid-exchange; resets whenever bytes move. */
  readonly socketIdleTimeoutMs: number;
  /** Total attempts, including the first, for a failure the SDK classifies as retryable. */
  readonly maxAttempts: number;
}

const DEFAULT_TRANSPORT_BOUNDS: S3TransportBounds = Object.freeze({
  connectionTimeoutMs: 3_000,
  maxAttempts: 3,
  socketIdleTimeoutMs: 5_000,
});

/**
 * How coarsely a read URL's signing timestamp is rounded down, as a fraction of its lifetime.
 *
 * Signing is a pure function of the request and the clock, so signing the same object twice a second
 * apart yields two different URLs for the same bytes. That is worse than untidy. A browser caches by
 * URL, so a changed query string is a guaranteed cache miss, and UI frameworks routinely key list
 * items by URL — the reference consumer this was measured against renders `<img key={url}>`, so a
 * new URL for an unchanged image tears the element down and re-downloads it. A slideshow rebuilding
 * its state every few seconds would therefore re-fetch every slide continuously, having gained a
 * direct path to storage and lost the caching that made it worth having.
 *
 * Rounding the signing time down to a window makes repeated calls return a **byte-identical** URL
 * within that window, so caches hit and keyed elements stay mounted. Dividing by three, rather than
 * fixing a duration, keeps the guarantee proportional: whatever lifetime is asked for, at least
 * two-thirds of it always remains when a URL is handed out.
 */
const READ_URL_STABILITY_DIVISOR = 3;

interface ReadUrlWindow {
  readonly signedAt: Date;
  readonly expiresAt: Date;
  readonly guaranteedSeconds: number;
}

function readUrlWindow(nowMs: number, expiresInSeconds: number): ReadUrlWindow {
  const windowSeconds = Math.max(1, Math.floor(expiresInSeconds / READ_URL_STABILITY_DIVISOR));
  const windowMs = windowSeconds * 1000;
  const signedAtMs = Math.floor(nowMs / windowMs) * windowMs;
  return {
    expiresAt: new Date(signedAtMs + expiresInSeconds * 1000),
    // Deliberately derived from the window rather than from the current clock: anything that varies
    // second by second would end up in the signed query string and undo the stability above.
    guaranteedSeconds: expiresInSeconds - windowSeconds,
    signedAt: new Date(signedAtMs),
  };
}

/** The request fields the object-path guard reads. Structural, so this file needs no direct
 * dependency on the SDK's internal HTTP types. */
interface SerializedRequest {
  readonly hostname?: unknown;
  readonly path?: unknown;
}

function refuseKey(key: string): never {
  throw new ModuleStorageError("STORAGE_KEY_INVALID", key.length <= 256 ? key : undefined);
}

/**
 * Refuses an object request unless it addresses exactly `key`, inside exactly `bucket` (#201).
 *
 * The scoped facade has already refused any key the contract does not accept, so on the facade's
 * path this never fires. It exists for everything else: Core code that reaches the provider
 * directly, a future change to the SDK's serialization, or an endpoint shape nobody anticipated.
 * It checks the request the SDK has actually built — the bytes the server will receive — rather
 * than re-checking the input, so it fails closed on anything between the two.
 *
 * Two conditions, both required:
 *
 * - the key is one the contract accepts (no dot segment, no empty segment, no encoded separator);
 * - the serialized path is the endpoint's own path, then the bucket (path-style) or nothing
 *   (virtual-host-style, where the bucket is the hostname's first label), then segments that decode
 *   to the key's segments one for one. Decoding happens once, as the server's does, and only to
 *   compare: the request sent is never altered.
 *
 * The addressing style is read from the request, not from configuration, because the SDK chooses
 * it: with `forcePathStyle` off it still falls back to path-style for an IP-address endpoint.
 */
function assertRequestAddressesKey(
  request: SerializedRequest,
  basePath: string,
  bucket: string,
  key: string,
): void {
  if (!isValidModuleStorageKey(key) || typeof request.path !== "string") {
    refuseKey(key);
  }
  const virtualHosted =
    typeof request.hostname === "string" && request.hostname.startsWith(`${bucket}.`);
  const expected = virtualHosted ? `${basePath}/` : `${basePath}/${bucket}/`;
  if (!request.path.startsWith(expected)) {
    refuseKey(key);
  }
  const keyPath = request.path.slice(expected.length);
  const sent = keyPath.split("/");
  const named = key.split("/");
  if (sent.length !== named.length) {
    refuseKey(key);
  }
  for (const [index, segment] of sent.entries()) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      refuseKey(key);
    }
    if (decoded !== named[index]) {
      refuseKey(key);
    }
  }
}

/**
 * Installs the object-path guard on a client, in the `build` step: after the SDK has serialized the
 * request and before it is retried, signed, or sent. Presigning runs the same stack up to signing,
 * so a read URL is checked exactly like a request that is sent.
 */
function guardObjectRequests(client: S3Client, endpoint: string): void {
  const basePath = new URL(endpoint).pathname.replace(/\/+$/u, "");
  client.middlewareStack.add(
    (next) => async (args) => {
      const input = args.input as { readonly Bucket?: unknown; readonly Key?: unknown };
      if (input.Key !== undefined) {
        if (typeof input.Key !== "string" || typeof input.Bucket !== "string") {
          throw new ModuleStorageError("STORAGE_KEY_INVALID");
        }
        assertRequestAddressesKey(
          (args as { readonly request?: SerializedRequest }).request ?? {},
          basePath,
          input.Bucket,
          input.Key,
        );
      }
      return next(args);
    },
    { name: "ekklesiaObjectPathGuard", override: true, step: "build" },
  );
}

export function createS3StorageProvider(
  config: StorageProviderConfig,
  /** Tightened only by the live provider suite, so it can prove the deadline actually fires without
   * spending the production budget waiting for it. Hosts always take the defaults. */
  bounds: Partial<S3TransportBounds> = {},
): StorageProvider {
  const { connectionTimeoutMs, maxAttempts, socketIdleTimeoutMs } = {
    ...DEFAULT_TRANSPORT_BOUNDS,
    ...bounds,
  };
  const client = new S3Client({
    credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    maxAttempts,
    region: config.region,
    // Not `requestTimeout`: that bounds total elapsed request-and-response time, which would cap a
    // legitimately large upload or download by size rather than by health.
    requestHandler: {
      connectionTimeout: connectionTimeoutMs,
      socketTimeout: socketIdleTimeoutMs,
    },
  });

  /**
   * The client read URLs are signed with.
   *
   * An S3-compatible signature covers the request's `Host`, so a URL cannot be signed against the
   * endpoint Core talks to and then re-pointed at the origin a browser can reach — verification
   * fails. The delivery origin therefore has to be a *signing input*, which is what this second
   * client supplies. It never sends a request: presigning is a local computation, so this opens no
   * socket and is built only when the two origins actually differ.
   */
  const signingClient =
    config.deliveryEndpoint === config.endpoint
      ? client
      : new S3Client({
          credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
          endpoint: config.deliveryEndpoint,
          forcePathStyle: config.forcePathStyle,
          region: config.region,
        });
  guardObjectRequests(client, config.endpoint);
  if (signingClient !== client) {
    guardObjectRequests(signingClient, config.deliveryEndpoint);
  }

  return Object.freeze({
    async ensureBucket(physicalBucket: string): Promise<void> {
      try {
        await client.send(new CreateBucketCommand({ Bucket: physicalBucket }));
      } catch (error) {
        const name = errorName(error);
        // Idempotency, spelled out for both dialects. AWS reports `BucketAlreadyOwnedByYou`, and so
        // does SeaweedFS 4.53; SeaweedFS 4.28, pinned until #45, reports `BucketAlreadyExists` with
        // a 409 — verified directly, not assumed. Treating only the AWS spelling as success would
        // make every second boot fail against such a server.
        if (name === "BucketAlreadyOwnedByYou" || name === "BucketAlreadyExists") {
          return;
        }
        if (name === "AccessDenied" || statusCode(error) === 403) {
          // The host's credentials cannot create it. Surfaced as an unavailable bucket rather than
          // silently falling back to "maybe it exists": an operator needs to know their credentials
          // are insufficient, not discover it through a later confusing read failure.
          throw new ModuleStorageError("STORAGE_BUCKET_UNAVAILABLE");
        }
        throw translateStorageError(error);
      }
    },

    async list(
      physicalBucket: string,
      options: ModuleStorageListOptions,
    ): Promise<ModuleStorageListing> {
      try {
        const response = await client.send(
          new ListObjectsV2Command({
            Bucket: physicalBucket,
            ...(options.cursor === undefined ? {} : { ContinuationToken: options.cursor }),
            ...(options.limit === undefined
              ? {}
              : { MaxKeys: Math.max(1, Math.min(options.limit, MAX_LIST_PAGE_SIZE)) }),
            ...(options.prefix === undefined ? {} : { Prefix: options.prefix }),
          }),
        );
        const objects = (response.Contents ?? []).flatMap((entry) =>
          entry.Key === undefined
            ? []
            : [
                metadataFrom(entry.Key, {
                  ETag: entry.ETag,
                  ContentLength: entry.Size,
                  LastModified: entry.LastModified,
                }),
              ],
        );
        return Object.freeze({
          objects: Object.freeze(objects),
          // Only forwarded when the provider says the listing is truncated, so an absent cursor
          // always means "complete" rather than "the provider happened to omit a token".
          ...(response.IsTruncated === true && response.NextContinuationToken !== undefined
            ? { cursor: response.NextContinuationToken }
            : {}),
        });
      } catch (error) {
        throw translateStorageError(error);
      }
    },

    async head(physicalBucket: string, key: string): Promise<ModuleStorageObjectMetadata> {
      try {
        const response = await client.send(
          new HeadObjectCommand({ Bucket: physicalBucket, Key: key }),
        );
        return metadataFrom(key, response);
      } catch (error) {
        throw translateStorageError(error, key);
      }
    },

    async get(physicalBucket: string, key: string): Promise<ModuleStorageObject> {
      try {
        const response = await client.send(
          new GetObjectCommand({ Bucket: physicalBucket, Key: key }),
        );
        if (!response.Body) {
          throw new ModuleStorageError("STORAGE_OPERATION_FAILED", key);
        }
        // A Web stream, never a buffered body: a module hands this straight to a `Response`, so a
        // large object never passes through this process's memory in one piece.
        const body = response.Body.transformToWebStream() as ReadableStream<Uint8Array>;
        return Object.freeze({ ...metadataFrom(key, response), body });
      } catch (error) {
        throw translateStorageError(error, key);
      }
    },

    async put(
      physicalBucket: string,
      key: string,
      body: ModuleStorageBody,
      options: ModuleStoragePutOptions,
    ): Promise<ModuleStorageObjectMetadata> {
      try {
        const response = await client.send(
          new PutObjectCommand({
            Body: toRequestBody(body),
            Bucket: physicalBucket,
            Key: key,
            ...(options.contentLength === undefined
              ? {}
              : { ContentLength: options.contentLength }),
            ...(options.contentType === undefined ? {} : { ContentType: options.contentType }),
          }),
        );
        return metadataFrom(key, {
          ETag: response.ETag,
          ...(options.contentLength === undefined ? {} : { ContentLength: options.contentLength }),
          ...(options.contentType === undefined ? {} : { ContentType: options.contentType }),
        });
      } catch (error) {
        throw translateStorageError(error, key);
      }
    },

    async delete(physicalBucket: string, key: string): Promise<void> {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: physicalBucket, Key: key }));
      } catch (error) {
        throw translateStorageError(error, key);
      }
    },

    async createReadUrl(
      physicalBucket: string,
      key: string,
      options: {
        readonly expiresInSeconds: number;
        readonly downloadFilename?: string | undefined;
      },
    ): Promise<ModuleStorageReadUrl> {
      const window = readUrlWindow(Date.now(), options.expiresInSeconds);
      try {
        const url = await getSignedUrl(
          signingClient,
          new GetObjectCommand({
            Bucket: physicalBucket,
            Key: key,
            // The pinned SeaweedFS image returns no `Cache-Control` of its own, which leaves
            // browsers guessing how long an asset may be reused. Stating it turns the stable URL
            // above into an actual cache hit. It never outlives the URL itself.
            ResponseCacheControl: `private, max-age=${window.guaranteedSeconds}`,
            ...(options.downloadFilename === undefined
              ? {}
              : {
                  ResponseContentDisposition: `attachment; filename="${options.downloadFilename}"`,
                }),
          }),
          { expiresIn: options.expiresInSeconds, signingDate: window.signedAt },
        );
        return Object.freeze({ expiresAt: window.expiresAt, url });
      } catch (error) {
        // Signing is local, so a failure here is a malformed request rather than an outage — but it
        // is translated exactly like any other so no SDK exception can reach a module.
        throw translateStorageError(error, key);
      }
    },

    async probe(): Promise<void> {
      try {
        // The cheapest call that proves the endpoint is reachable and the credentials sign
        // correctly, without creating, reading, or writing anything.
        await client.send(new ListBucketsCommand({}));
      } catch (error) {
        throw translateStorageError(error);
      }
    },

    async close(): Promise<void> {
      client.destroy();
      if (signingClient !== client) {
        signingClient.destroy();
      }
    },
  });
}
