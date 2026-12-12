import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import {
  GetObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";
import { isValidStorageBucketPrefix } from "../storage/binding.js";

/**
 * A backup's copy of object storage (ADR 0102 §11, item 2): every bucket under the installation's
 * prefix, read through the S3 API by the **backup's own storage identity**, which object storage
 * gives `Read` and `List` and nothing else. It is fetched into the run's staging directory, which
 * restic then reads, and which the backup job removes when the run ends.
 *
 * What it writes, under the directory it is given (which must be empty):
 *
 *   objects/<n>          each object's bytes, numbered in the order read: a key never becomes a path,
 *                        so no key, however it is spelled, can name a file outside the directory;
 *   objects.jsonl        one line per object: its bucket, key, file, size, SHA-256, content type and
 *                        user metadata, which is everything a restore needs to put it back;
 *   buckets.json         every bucket under the prefix, empty ones too.
 *
 * Every file is created new (never over an existing one), mode 600. Nothing is ever written to
 * object storage: the reader has no verb that could.
 */

export class StorageExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageExportError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** One object as a bucket listing names it. */
export interface StorageListedObject {
  readonly key: string;
}

export interface StorageObjectRead {
  readonly body: AsyncIterable<Uint8Array>;
  readonly contentType?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

/** The three reads an export makes, and nothing that writes. */
export interface StorageReader {
  listBuckets(): Promise<readonly string[]>;
  listObjects(
    bucket: string,
    continuation: string | undefined,
  ): Promise<{ readonly objects: readonly StorageListedObject[]; readonly next?: string }>;
  getObject(bucket: string, key: string): Promise<StorageObjectRead>;
}

export interface StorageExportLine {
  readonly bucket: string;
  readonly key: string;
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
  readonly contentType?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface StorageExportSummary {
  readonly buckets: number;
  readonly objects: number;
  readonly bytes: number;
}

const FILE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

/** The reader over an S3 client: list buckets, list objects, get an object. */
export function s3StorageReader(client: S3Client): StorageReader {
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
        entry.Key === undefined ? [] : [{ key: entry.Key }],
      );
      if (response.IsTruncated !== true) {
        return { objects };
      }
      // A truncated page continues only through its token (ListObjectsV2): one without a usable
      // token is never read as the bucket's last page.
      if (
        response.NextContinuationToken === undefined ||
        response.NextContinuationToken === "" ||
        response.NextContinuationToken === continuation
      ) {
        throw new StorageExportError(
          "Object storage said a bucket's listing continues, without saying where; the export is incomplete.",
        );
      }
      return { objects, next: response.NextContinuationToken };
    },
    async getObject(bucket, key) {
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (response.Body === undefined) {
        throw new StorageExportError("Object storage returned an object without a body.");
      }
      return {
        body: response.Body as AsyncIterable<Uint8Array>,
        contentType: response.ContentType,
        metadata: response.Metadata,
      };
    },
  };
}

async function writeNew(path: string, content: string): Promise<void> {
  const handle = await fs.open(path, FILE_FLAGS, 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Copies one object's bytes into a new file, returning its size and SHA-256. */
async function copyObject(
  body: AsyncIterable<Uint8Array>,
  path: string,
): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  const handle = await fs.open(path, FILE_FLAGS, 0o600);
  try {
    for await (const chunk of body) {
      hash.update(chunk);
      size += chunk.byteLength;
      let written = 0;
      while (written < chunk.byteLength) {
        written += (await handle.write(chunk, written, chunk.byteLength - written)).bytesWritten;
      }
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { size, sha256: hash.digest("hex") };
}

/**
 * Exports every bucket under `prefix` into `directory`. The directory must exist and be empty. On a
 * failure, what was written stays for the caller, which removes the whole staging directory.
 */
export async function exportStorage(
  reader: StorageReader,
  prefix: string,
  directory: string,
): Promise<StorageExportSummary> {
  if (!isValidStorageBucketPrefix(prefix)) {
    throw new StorageExportError("The storage bucket prefix is not valid.");
  }
  const existing = await fs.readdir(directory).catch(() => undefined);
  if (existing === undefined) {
    throw new StorageExportError("The export directory does not exist.");
  }
  if (existing.length > 0) {
    throw new StorageExportError("The export directory is not empty.");
  }
  const objectsDirectory = join(directory, "objects");
  await fs.mkdir(objectsDirectory, { mode: 0o700 });

  const buckets = (await reader.listBuckets())
    .filter((bucket) => bucket.startsWith(`${prefix}-`))
    .sort();
  const lines: string[] = [];
  let objects = 0;
  let bytes = 0;
  for (const bucket of buckets) {
    let continuation: string | undefined;
    do {
      const page = await reader.listObjects(bucket, continuation);
      for (const listed of page.objects) {
        objects += 1;
        const file = `objects/${String(objects).padStart(8, "0")}`;
        const read = await reader.getObject(bucket, listed.key);
        const copied = await copyObject(read.body, join(directory, file));
        bytes += copied.size;
        const line: StorageExportLine = {
          bucket,
          key: listed.key,
          file,
          size: copied.size,
          sha256: copied.sha256,
          ...(read.contentType === undefined ? {} : { contentType: read.contentType }),
          ...(read.metadata === undefined || Object.keys(read.metadata).length === 0
            ? {}
            : { metadata: read.metadata }),
        };
        lines.push(JSON.stringify(line));
      }
      // A page that names the token it was asked with would list it again, for ever.
      if (page.next !== undefined && (page.next === "" || page.next === continuation)) {
        throw new StorageExportError(
          "Object storage said a bucket's listing continues, without saying where; the export is incomplete.",
        );
      }
      continuation = page.next;
    } while (continuation !== undefined);
  }
  await writeNew(join(directory, "objects.jsonl"), lines.map((line) => `${line}\n`).join(""));
  await writeNew(join(directory, "buckets.json"), `${JSON.stringify(buckets)}\n`);
  return { buckets: buckets.length, objects, bytes };
}
