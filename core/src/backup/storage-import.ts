import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import {
  CreateBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { isValidModuleStorageKey } from "@ekklesia/contracts";
import { isValidStorageBucketPrefix } from "../storage/binding.js";

/**
 * A restore's import of object storage (ADR 0102 §15, step 5): the objects a backup exported
 * (`storage-export.ts`) put back into the restored installation's own object storage, through its
 * own identity, which can write.
 *
 * It reads the directory the export wrote, as the backup's files part brings it back:
 *
 *   buckets.json     every bucket, under the installation's prefix;
 *   objects.jsonl    one line per object: its bucket, key, file, size, SHA-256, type and metadata;
 *   objects/<n>      each object's bytes.
 *
 * Nothing is written until every object in the directory is whole: each file is read first, and its
 * size and SHA-256 must be the ones its line records. Then every bucket is made, and every object is
 * put with its MD5, so object storage refuses bytes that changed on the way. Last, every bucket is
 * listed again, and must hold exactly the export's objects: each one's size and MD5, and, read from
 * the object itself, its type and metadata.
 *
 * Every key must be one Core itself would write (`isValidModuleStorageKey`). A listing is read whole
 * or not at all: a page that says it continues without saying where, or names a place already read,
 * stops the import.
 *
 * It never overwrites or removes anything. An object already there that is exactly the export's (its
 * size, MD5, type and metadata) is left as it is, so an import that was interrupted can run again;
 * anything else already under the prefix (another bucket, another object, or the same key with other
 * bytes, type or metadata) is refused before anything is written. Every object is created only where
 * no object has its key (If-None-Match: *, which the pinned object storage honours), so one that
 * appears after that check is never written over: unless it is exactly the export's, the import
 * stops there. A type is compared only where the export recorded one: object storage
 * gives an object put without a type a default of its own.
 */

export class StorageImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageImportError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** One object as a bucket listing names it: its key, size, and ETag as object storage reports it. */
export interface StorageStoredObject {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
}

export interface StorageObjectWrite {
  readonly body: Readable;
  readonly size: number;
  /** The object's MD5, base64, sent as Content-MD5: object storage refuses other bytes. */
  readonly md5: string;
  readonly contentType?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

/** One object as object storage describes it on its own: its size, ETag, type and metadata. */
export interface StorageObjectHead {
  readonly size: number;
  readonly etag: string;
  readonly contentType?: string | undefined;
  readonly metadata: Readonly<Record<string, string>>;
}

/**
 * What an import does to object storage: list, read an object's description, make a bucket, and
 * create an object. Nothing deletes or overwrites.
 */
export interface StorageWriter {
  listBuckets(): Promise<readonly string[]>;
  listObjects(
    bucket: string,
    continuation: string | undefined,
  ): Promise<{ readonly objects: readonly StorageStoredObject[]; readonly next?: string }>;
  headObject(bucket: string, key: string): Promise<StorageObjectHead>;
  ensureBucket(bucket: string): Promise<void>;
  /**
   * The object, created only if no object has its key: `created`, or `exists` when one already
   * does, which is left exactly as it is.
   */
  putObject(bucket: string, key: string, object: StorageObjectWrite): Promise<"created" | "exists">;
}

export interface StorageImportSummary {
  readonly buckets: number;
  readonly objects: number;
  readonly bytes: number;
  /** Objects already in place from an earlier, interrupted import, and left as they were. */
  readonly alreadyPresent: number;
}

interface ExportedObject {
  readonly bucket: string;
  readonly key: string;
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
  readonly contentType?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

const FILE_PATTERN = /^objects\/[0-9]{8}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
// S3's bucket names, as the binding makes them: lower-case letters, digits and hyphens.
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u;
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The ETag object storage gives a single-request put: the MD5 in hex, quoted. */
const etagOf = (md5: string) => `"${Buffer.from(md5, "base64").toString("hex")}"`;

function parseBuckets(content: string, prefix: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new StorageImportError("The export's bucket list could not be read.");
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every((bucket) => typeof bucket === "string" && BUCKET_PATTERN.test(bucket))
  ) {
    throw new StorageImportError("The export's bucket list could not be read.");
  }
  const buckets = parsed as string[];
  if (new Set(buckets).size !== buckets.length) {
    throw new StorageImportError("The export's bucket list names a bucket twice.");
  }
  if (!buckets.every((bucket) => bucket.startsWith(`${prefix}-`))) {
    throw new StorageImportError(
      "The export holds buckets outside this installation's bucket prefix (S3_BUCKET_PREFIX).",
    );
  }
  return Object.freeze([...buckets].sort());
}

function parseObject(line: string, buckets: ReadonlySet<string>): ExportedObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new StorageImportError("The export's object list could not be read.");
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.bucket !== "string" ||
    !buckets.has(parsed.bucket) ||
    typeof parsed.key !== "string" ||
    parsed.key === "" ||
    typeof parsed.file !== "string" ||
    !FILE_PATTERN.test(parsed.file) ||
    typeof parsed.size !== "number" ||
    !Number.isSafeInteger(parsed.size) ||
    parsed.size < 0 ||
    typeof parsed.sha256 !== "string" ||
    !SHA256_PATTERN.test(parsed.sha256) ||
    (parsed.contentType !== undefined && typeof parsed.contentType !== "string") ||
    (parsed.metadata !== undefined &&
      (!isRecord(parsed.metadata) ||
        !Object.values(parsed.metadata).every((value) => typeof value === "string")))
  ) {
    throw new StorageImportError("The export's object list could not be read.");
  }
  // A key Core would never write: the pinned object storage resolves `..` after checking the
  // request's signature, so such a key could put an object into another bucket.
  if (!isValidModuleStorageKey(parsed.key)) {
    throw new StorageImportError(
      "The export holds an object key object storage could resolve outside its bucket; nothing was imported.",
    );
  }
  return Object.freeze({
    bucket: parsed.bucket,
    key: parsed.key,
    file: parsed.file,
    size: parsed.size,
    sha256: parsed.sha256,
    ...(parsed.contentType === undefined ? {} : { contentType: parsed.contentType }),
    ...(parsed.metadata === undefined
      ? {}
      : { metadata: Object.freeze({ ...(parsed.metadata as Record<string, string>) }) }),
  });
}

async function readText(path: string, what: string): Promise<string> {
  try {
    const handle = await fs.open(path, READ_FLAGS);
    try {
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    throw new StorageImportError(`The export's ${what} could not be read.`);
  }
}

/** Reads one object's file whole: its size, SHA-256 and MD5 (base64). */
async function measure(path: string): Promise<{ size: number; sha256: string; md5: string }> {
  const sha256 = createHash("sha256");
  const md5 = createHash("md5");
  let size = 0;
  const handle = await fs.open(path, READ_FLAGS);
  try {
    if (!(await handle.stat()).isFile()) {
      throw new StorageImportError("An object in the export is not a file.");
    }
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer;
      sha256.update(bytes);
      md5.update(bytes);
      size += bytes.byteLength;
    }
  } finally {
    await handle.close();
  }
  return { size, sha256: sha256.digest("hex"), md5: md5.digest("base64") };
}

const INCOMPLETE_LISTING =
  "Object storage said a bucket's listing continues without saying where, so what the bucket holds could not be read whole; the import stopped.";

/** A bucket's whole listing: a page that names no new place to continue from is never its last. */
async function listAll(
  writer: StorageWriter,
  bucket: string,
): Promise<ReadonlyMap<string, StorageStoredObject>> {
  const found = new Map<string, StorageStoredObject>();
  const seen = new Set<string>();
  let continuation: string | undefined;
  do {
    const page = await writer.listObjects(bucket, continuation);
    for (const object of page.objects) {
      found.set(object.key, object);
    }
    if (page.next !== undefined) {
      if (page.next === "" || seen.has(page.next)) {
        throw new StorageImportError(INCOMPLETE_LISTING);
      }
      seen.add(page.next);
    }
    continuation = page.next;
  } while (continuation !== undefined);
  return found;
}

const sameMetadata = (
  found: Readonly<Record<string, string>>,
  wanted: Readonly<Record<string, string>>,
) => {
  const keys = Object.keys(wanted);
  return (
    Object.keys(found).length === keys.length &&
    keys.every((key) => Object.hasOwn(found, key) && found[key] === wanted[key])
  );
};

interface ReadExport {
  readonly buckets: readonly string[];
  readonly objects: readonly ExportedObject[];
  /** Each object's MD5 (base64), by its file. */
  readonly md5s: ReadonlyMap<string, string>;
  readonly bytes: number;
}

/** The export in `directory`, under `prefix`, with every object in it whole; otherwise a refusal. */
async function readExport(prefix: string, directory: string): Promise<ReadExport> {
  if (!isValidStorageBucketPrefix(prefix)) {
    throw new StorageImportError("The storage bucket prefix is not valid.");
  }
  const buckets = parseBuckets(
    await readText(join(directory, "buckets.json"), "bucket list"),
    prefix,
  );
  const bucketSet = new Set(buckets);
  const lines = (await readText(join(directory, "objects.jsonl"), "object list"))
    .split("\n")
    .filter((line) => line !== "");
  const objects = lines.map((line) => parseObject(line, bucketSet));
  const names = new Set<string>();
  const files = new Set<string>();
  for (const object of objects) {
    const name = `${object.bucket}\n${object.key}`;
    if (names.has(name) || files.has(object.file)) {
      throw new StorageImportError("The export's object list names an object or a file twice.");
    }
    names.add(name);
    files.add(object.file);
  }

  const md5s = new Map<string, string>();
  let bytes = 0;
  for (const object of objects) {
    let measured: { size: number; sha256: string; md5: string };
    try {
      measured = await measure(join(directory, object.file));
    } catch {
      throw new StorageImportError(
        "An object in the export could not be read; nothing was imported.",
      );
    }
    if (measured.size !== object.size || measured.sha256 !== object.sha256) {
      throw new StorageImportError(
        "An object in the export is not the one the backup recorded; nothing was imported.",
      );
    }
    md5s.set(object.file, measured.md5);
    bytes += measured.size;
  }
  return { buckets, objects, md5s, bytes };
}

/**
 * Whether the stored object is exactly the export's: its size and MD5, and, read from the object
 * itself, its type (where the export recorded one) and metadata.
 */
function exactly(
  writer: StorageWriter,
  exported: ReadExport,
): (object: ExportedObject) => Promise<boolean> {
  return async (object) => {
    const head = await writer.headObject(object.bucket, object.key);
    return (
      head.size === object.size &&
      head.etag === etagOf(exported.md5s.get(object.file) as string) &&
      (object.contentType === undefined || head.contentType === object.contentType) &&
      sameMetadata(head.metadata, object.metadata ?? {})
    );
  };
}

/**
 * Whether object storage holds exactly the export under `prefix`: every bucket of it and no other, each
 * listed whole and holding exactly its objects, each one exactly the export's.
 */
async function holdsExactly(
  writer: StorageWriter,
  prefix: string,
  exported: ReadExport,
): Promise<boolean> {
  const wantedBuckets = new Set(exported.buckets);
  const existing = (await writer.listBuckets()).filter((bucket) => bucket.startsWith(`${prefix}-`));
  if (
    new Set(existing).size !== wantedBuckets.size ||
    existing.some((bucket) => !wantedBuckets.has(bucket))
  ) {
    return false;
  }
  const exact = exactly(writer, exported);
  for (const bucket of exported.buckets) {
    const stored = await listAll(writer, bucket);
    const wanted = exported.objects.filter((object) => object.bucket === bucket);
    const listed =
      stored.size === wanted.length &&
      wanted.every((object) => {
        const found = stored.get(object.key);
        return (
          found !== undefined &&
          found.size === object.size &&
          found.etag === etagOf(exported.md5s.get(object.file) as string)
        );
      });
    if (!listed) {
      return false;
    }
    for (const object of wanted) {
      if (!(await exact(object))) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Imports the export in `directory` into the buckets under `prefix`. Refuses, writing nothing, when
 * any object in it is not whole, or when object storage already holds anything under the prefix that
 * the export does not hold exactly.
 */
export async function importStorage(
  writer: StorageWriter,
  prefix: string,
  directory: string,
): Promise<StorageImportSummary> {
  // Every object whole before anything is written.
  const exported = await readExport(prefix, directory);
  const { buckets, objects, md5s } = exported;
  const bucketSet = new Set(buckets);
  const exact = exactly(writer, exported);

  // What is already there: only what an earlier run of this import put, exactly.
  const present = new Set<string>();
  const existing = (await writer.listBuckets()).filter((bucket) => bucket.startsWith(`${prefix}-`));
  for (const bucket of existing) {
    if (!bucketSet.has(bucket)) {
      throw new StorageImportError(
        "Object storage already holds a bucket the backup does not; nothing was imported.",
      );
    }
    const wanted = new Map(
      objects.filter((object) => object.bucket === bucket).map((object) => [object.key, object]),
    );
    for (const [key, stored] of await listAll(writer, bucket)) {
      const object = wanted.get(key);
      if (
        object === undefined ||
        stored.size !== object.size ||
        stored.etag !== etagOf(md5s.get(object.file) as string) ||
        !(await exact(object))
      ) {
        throw new StorageImportError(
          "Object storage already holds objects the backup does not; nothing was imported.",
        );
      }
      present.add(`${bucket}\n${key}`);
    }
  }

  for (const bucket of buckets) {
    await writer.ensureBucket(bucket);
  }
  for (const object of objects) {
    if (present.has(`${object.bucket}\n${object.key}`)) {
      continue;
    }
    const handle = await fs.open(join(directory, object.file), READ_FLAGS);
    let result: "created" | "exists";
    try {
      result = await writer.putObject(object.bucket, object.key, {
        body: handle.createReadStream({ autoClose: false }),
        size: object.size,
        md5: md5s.get(object.file) as string,
        contentType: object.contentType,
        metadata: object.metadata,
      });
    } finally {
      await handle.close();
    }
    // An object with this key appeared after the check above (or this put was retried after it
    // had already landed): it is left as it is, and only the export's own object is let stand.
    if (result === "exists" && !(await exact(object))) {
      throw new StorageImportError(
        "An object the backup does not hold appeared in object storage while the import ran; it was left as it is, and the import stopped.",
      );
    }
  }

  // Exactly the export, read back from object storage.
  if (!(await holdsExactly(writer, prefix, exported))) {
    throw new StorageImportError(
      "Object storage does not hold exactly the backup's objects after the import.",
    );
  }
  return {
    buckets: buckets.length,
    objects: objects.length,
    bytes: exported.bytes,
    alreadyPresent: present.size,
  };
}

/**
 * Checks, writing nothing, that object storage holds exactly the export in `directory` under `prefix`:
 * how a restore's object step is verified again when the restore is continued. Refuses when any object
 * of the export is not whole, or when object storage lacks a bucket or an object of it, holds one that
 * is not exactly the export's (its size, MD5, type where recorded, and metadata), or holds anything
 * else under the prefix.
 */
export async function checkStorage(
  writer: StorageWriter,
  prefix: string,
  directory: string,
): Promise<StorageImportSummary> {
  const exported = await readExport(prefix, directory);
  if (!(await holdsExactly(writer, prefix, exported))) {
    throw new StorageImportError(
      "Object storage does not hold exactly the backup's objects: one is missing or is not the backup's, or something else is there.",
    );
  }
  return {
    buckets: exported.buckets.length,
    objects: exported.objects.length,
    bytes: exported.bytes,
    alreadyPresent: exported.objects.length,
  };
}

/** The writer over an S3 client: list, make a bucket, put an object. */
export function s3StorageWriter(client: S3Client): StorageWriter {
  return {
    async listBuckets() {
      const response = await client.send(new ListBucketsCommand({}));
      return (response.Buckets ?? []).flatMap((bucket) =>
        bucket.Name === undefined ? [] : [bucket.Name],
      );
    },
    async listObjects(bucket, continuation) {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          ...(continuation === undefined ? {} : { ContinuationToken: continuation }),
        }),
      );
      const objects = (response.Contents ?? []).flatMap((entry) =>
        entry.Key === undefined
          ? []
          : [{ key: entry.Key, size: entry.Size ?? -1, etag: entry.ETag ?? "" }],
      );
      if (response.IsTruncated !== true) {
        return { objects };
      }
      // A truncated page continues only through its token (ListObjectsV2): one without a usable
      // token is never read as the bucket's last page, as the export reads it.
      if (
        response.NextContinuationToken === undefined ||
        response.NextContinuationToken === "" ||
        response.NextContinuationToken === continuation
      ) {
        throw new StorageImportError(INCOMPLETE_LISTING);
      }
      return { objects, next: response.NextContinuationToken };
    },
    async headObject(bucket, key) {
      const response = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return {
        size: response.ContentLength ?? -1,
        etag: response.ETag ?? "",
        contentType: response.ContentType,
        metadata: { ...(response.Metadata ?? {}) },
      };
    },
    async ensureBucket(bucket) {
      try {
        await client.send(new CreateBucketCommand({ Bucket: bucket }));
      } catch (error) {
        // Both spellings of "it is already there" (core/src/storage/s3-provider.ts, ensureBucket).
        const name = isRecord(error) ? error.name : undefined;
        if (name === "BucketAlreadyOwnedByYou" || name === "BucketAlreadyExists") {
          return;
        }
        throw error;
      }
    },
    async putObject(bucket, key, object) {
      try {
        await client.send(
          new PutObjectCommand({
            Body: object.body,
            Bucket: bucket,
            ContentLength: object.size,
            ContentMD5: object.md5,
            // Created only where no object has the key: the pinned object storage answers 412.
            IfNoneMatch: "*",
            Key: key,
            ...(object.contentType === undefined ? {} : { ContentType: object.contentType }),
            ...(object.metadata === undefined ? {} : { Metadata: { ...object.metadata } }),
          }),
        );
        return "created";
      } catch (error) {
        const name = isRecord(error) ? error.name : undefined;
        const status =
          isRecord(error) && isRecord(error.$metadata) ? error.$metadata.httpStatusCode : undefined;
        if (name === "PreconditionFailed" || status === 412) {
          return "exists";
        }
        throw error;
      }
    },
  };
}
