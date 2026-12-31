import { createHash } from "node:crypto";

/**
 * How a module's logical bucket becomes a physical bucket on the host's storage service.
 *
 * This is **host implementation detail**. Nothing module-facing exposes the result: a module names
 * its logical bucket and the binding is resolved for it, so a module can neither observe nor choose
 * a physical bucket (ADR 0030).
 */

/**
 * The prefix every physical bucket this installation owns begins with.
 *
 * It exists so several Ekklesia-compatible deployments — or an Ekklesia installation and an
 * unrelated application — can share one S3-compatible service without colliding, which is exactly
 * the deployment shape the standalone story needs. Bounded and grammar-checked because it becomes
 * the leading characters of an S3 bucket name.
 */
export const DEFAULT_STORAGE_BUCKET_PREFIX = "ekklesia";
export const STORAGE_BUCKET_PREFIX_MAX_LENGTH = 16;
const BUCKET_PREFIX_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

export function isValidStorageBucketPrefix(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= STORAGE_BUCKET_PREFIX_MAX_LENGTH &&
    BUCKET_PREFIX_PATTERN.test(value)
  );
}

/**
 * S3's own bucket-name ceiling, which every S3-compatible provider shares. Verified against the
 * pinned SeaweedFS development image (4.28, and 4.53 since #45): a 63-character name is accepted.
 */
const PHYSICAL_BUCKET_MAX_LENGTH = 63;
/** Long enough that a collision is not a practical concern, short enough to leave the readable part
 * of the name legible. */
const DIGEST_LENGTH = 12;

/**
 * The unambiguous logical identity of one binding: a module and one of its declared buckets.
 *
 * `--` is the separator because it **cannot occur inside either identifier**. Both `moduleIdSchema`
 * and `logicalBucketIdSchema` require at least one `[a-z0-9]` after every hyphen, so a doubled
 * hyphen is unrepresentable in each half. A single hyphen would have been ambiguous in exactly the
 * way that matters: module `a-b` + bucket `c` and module `a` + bucket `b-c` would both render as
 * `a-b-c`, silently handing two unrelated modules the same physical namespace.
 */
function bindingIdentity(moduleId: string, logicalBucketId: string): string {
  return `${moduleId}--${logicalBucketId}`;
}

/**
 * Maps a module's logical bucket to the physical bucket name the host uses for it.
 *
 * ```text
 * announcements + announcement-assets
 *   → ekklesia-announcements--announcement-assets-3f0c1d9a6b21
 * ```
 *
 * Deterministic, so the same declaration always resolves to the same bucket across restarts,
 * deployments, and hosts — which is what makes the binding stable enough to hold data.
 *
 * Collision-safe on two independent grounds. The `--` separator makes the logical identity
 * unambiguous, and the appended digest is taken over that **full untruncated identity**, so even two
 * modules whose names truncate to the same readable prefix still receive different buckets. Two
 * different modules both declaring `assets` therefore always land in different physical namespaces —
 * which is the isolation property this whole scheme exists to provide.
 *
 * The readable middle is truncated only as far as S3's 63-character ceiling requires, and never at a
 * trailing hyphen, so the result always satisfies S3's naming rules: it begins with a letter, ends
 * with an alphanumeric, contains only lowercase letters, digits, and single hyphens, and can never
 * resemble an IP address.
 */
export function physicalBucketName(
  prefix: string,
  moduleId: string,
  logicalBucketId: string,
): string {
  const identity = bindingIdentity(moduleId, logicalBucketId);
  const digest = createHash("sha256")
    .update(identity, "utf8")
    .digest("hex")
    .slice(0, DIGEST_LENGTH);
  // prefix + "-" + readable + "-" + digest
  const budget = PHYSICAL_BUCKET_MAX_LENGTH - prefix.length - 1 - 1 - DIGEST_LENGTH;
  const readable = identity.slice(0, Math.max(1, budget)).replace(/-+$/u, "");
  return `${prefix}-${readable}-${digest}`;
}

/** One resolved binding: what the module calls it, and where the host actually keeps it. */
export interface ModuleStorageBinding {
  readonly moduleId: string;
  readonly logicalBucketId: string;
  /** Host detail. Never reachable from `ModuleStorage`; present here because Core's provider needs
   * it, and because diagnostics may name it for an operator. */
  readonly physicalBucket: string;
}

/** Resolves every binding one module's manifest declares, in declaration order. */
export function resolveModuleStorageBindings(
  prefix: string,
  moduleId: string,
  logicalBucketIds: readonly string[],
): readonly ModuleStorageBinding[] {
  return Object.freeze(
    logicalBucketIds.map((logicalBucketId) =>
      Object.freeze({
        logicalBucketId,
        moduleId,
        physicalBucket: physicalBucketName(prefix, moduleId, logicalBucketId),
      }),
    ),
  );
}
