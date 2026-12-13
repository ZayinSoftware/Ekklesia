import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import {
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportStorage, s3StorageReader } from "../src/backup/storage-export.js";
import { checkStorage, importStorage, s3StorageWriter } from "../src/backup/storage-import.js";
import { physicalBucketName } from "../src/storage/binding.js";
import { createStorageProviderConfig, type StorageProviderConfig } from "../src/storage/config.js";

/**
 * A backup's export of object storage, and a restore's import of it, against the pinned object
 * storage image (ADR 0102 §11 item 2 and §15 step 5): the installation's buckets exported, emptied
 * and removed, as on a new machine, then imported, and every object read back with its bytes, type
 * and metadata. A second import changes nothing; the restore's check reads it whole, writing nothing,
 * and finds an object that went missing, which an import puts back; an import over an object the backup
 * does not hold,
 * or holds with other metadata, is refused, writing nothing; and the import's put creates an object
 * only where none has its key, which this object storage honours. The rules themselves are
 * `backup-storage-import.test.ts`.
 */
const endpointEnvironment = "EKKLESIA_TEST_STORAGE_ENDPOINT";
const accessKeyEnvironment = "EKKLESIA_TEST_STORAGE_ACCESS_KEY";
const secretKeyEnvironment = "EKKLESIA_TEST_STORAGE_SECRET_KEY";

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

function providerConfig(): StorageProviderConfig {
  const endpoint = process.env[endpointEnvironment];
  if (typeof endpoint !== "string" || endpoint.trim() === "") {
    throw new IntegrationHarnessError("The storage integration endpoint is not configured.");
  }
  const config = createStorageProviderConfig(
    {
      accessKey: process.env[accessKeyEnvironment],
      endpoint,
      secretKey: process.env[secretKeyEnvironment],
    },
    { environment: "development" },
  );
  if (!config) {
    throw new IntegrationHarnessError("The storage integration configuration is invalid.");
  }
  return config;
}

const prefix = `ekkrt${randomBytes(3).toString("hex")}`;
const assets = physicalBucketName(prefix, "announcements", "assets");
const empty = physicalBucketName(prefix, "safeguarding", "assets");
// Larger than one read of a file stream, so the body reaches object storage in many chunks.
const large = randomBytes(6 * 1024 * 1024 + 17);

interface Source {
  readonly body: Buffer;
  readonly contentType?: string;
  readonly metadata?: Record<string, string>;
}

const objects: Record<string, Source> = {
  "assets/one.png": { body: Buffer.from("first image"), contentType: "image/png" },
  "nested/dir/two.txt": {
    body: Buffer.from("second, with metadata"),
    contentType: "text/plain; charset=utf-8",
    metadata: { note: "kept" },
  },
  empty: { body: Buffer.alloc(0) },
  "large.bin": { body: large, contentType: "application/octet-stream" },
};

let client: S3Client;
const scratch: string[] = [];

async function listKeys(bucket: string): Promise<string[]> {
  const response = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
  return (response.Contents ?? []).flatMap((entry) => (entry.Key === undefined ? [] : [entry.Key]));
}

async function removeBucket(bucket: string): Promise<void> {
  for (const key of await listKeys(bucket).catch(() => [])) {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
  await client.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => undefined);
}

const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");

beforeAll(async () => {
  const config = providerConfig();
  client = new S3Client({
    credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    maxAttempts: 3,
    region: config.region,
  });
  const writer = s3StorageWriter(client);
  await writer.ensureBucket(assets);
  await writer.ensureBucket(empty);
  for (const [key, object] of Object.entries(objects)) {
    await client.send(
      new PutObjectCommand({
        Body: object.body,
        Bucket: assets,
        Key: key,
        ...(object.contentType === undefined ? {} : { ContentType: object.contentType }),
        ...(object.metadata === undefined ? {} : { Metadata: object.metadata }),
      }),
    );
  }
});

afterAll(async () => {
  if (client !== undefined) {
    await removeBucket(assets);
    await removeBucket(empty);
    client.destroy();
  }
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("object storage, exported by a backup and imported by a restore", () => {
  let directory: string;

  it("exports every bucket under the prefix, then imports it into storage that no longer has it", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "ekklesia-storage-roundtrip-"));
    scratch.push(directory);
    expect(await exportStorage(s3StorageReader(client), prefix, directory)).toEqual({
      buckets: 2,
      objects: 4,
      bytes: Object.values(objects).reduce((sum, object) => sum + object.body.byteLength, 0),
    });

    // As on a new machine: the installation's buckets are gone.
    await removeBucket(assets);
    await removeBucket(empty);

    const summary = await importStorage(s3StorageWriter(client), prefix, directory);
    expect(summary).toMatchObject({ buckets: 2, objects: 4, alreadyPresent: 0 });
    expect(await listKeys(empty)).toEqual([]);
    expect((await listKeys(assets)).sort()).toEqual(Object.keys(objects).sort());
    for (const [key, source] of Object.entries(objects)) {
      const read = await client.send(new GetObjectCommand({ Bucket: assets, Key: key }));
      const body = Buffer.from(await (read.Body?.transformToByteArray() ?? new Uint8Array()));
      expect(sha256(body), key).toBe(sha256(source.body));
      if (source.contentType !== undefined) {
        expect(read.ContentType, key).toBe(source.contentType);
      }
      expect(read.Metadata ?? {}, key).toEqual(source.metadata ?? {});
    }
  }, 120_000);

  it("changes nothing when it runs again", async () => {
    expect(await importStorage(s3StorageWriter(client), prefix, directory)).toMatchObject({
      objects: 4,
      alreadyPresent: 4,
    });
  }, 60_000);

  it("checks it whole, writing nothing, and finds an object that went missing, which an import puts back", async () => {
    expect(await checkStorage(s3StorageWriter(client), prefix, directory)).toMatchObject({
      buckets: 2,
      objects: 4,
    });
    await client.send(new DeleteObjectCommand({ Bucket: assets, Key: "empty" }));
    await expect(checkStorage(s3StorageWriter(client), prefix, directory)).rejects.toThrow(
      "Object storage does not hold exactly the backup's objects",
    );
    expect(await listKeys(assets)).not.toContain("empty");
    expect(await importStorage(s3StorageWriter(client), prefix, directory)).toMatchObject({
      objects: 4,
      alreadyPresent: 3,
    });
    expect(await checkStorage(s3StorageWriter(client), prefix, directory)).toMatchObject({
      objects: 4,
    });
  }, 60_000);

  it("creates an object only where none has its key: object storage refuses the put over one", async () => {
    const other = Buffer.from("other bytes");
    const result = await s3StorageWriter(client).putObject(assets, "assets/one.png", {
      body: Readable.from([other]),
      size: other.byteLength,
      md5: createHash("md5").update(other).digest("base64"),
      contentType: "text/plain",
    });
    expect(result).toBe("exists");
    const read = await client.send(new GetObjectCommand({ Bucket: assets, Key: "assets/one.png" }));
    const body = Buffer.from(await (read.Body?.transformToByteArray() ?? new Uint8Array()));
    expect(body.toString()).toBe("first image");
    expect(read.ContentType).toBe("image/png");
  }, 60_000);

  it("refuses an object with the backup's bytes but other metadata, writing nothing", async () => {
    const source = objects["nested/dir/two.txt"] as Source;
    const put = (metadata: Record<string, string>) =>
      client.send(
        new PutObjectCommand({
          Body: source.body,
          Bucket: assets,
          ContentType: source.contentType,
          Key: "nested/dir/two.txt",
          Metadata: metadata,
        }),
      );
    await put({ note: "changed" });
    await client.send(new DeleteObjectCommand({ Bucket: assets, Key: "empty" }));
    await expect(importStorage(s3StorageWriter(client), prefix, directory)).rejects.toThrow(
      "Object storage already holds objects the backup does not; nothing was imported.",
    );
    expect(await listKeys(assets)).not.toContain("empty");
    // As it was, for the next case: the backup's metadata back, and the missing object put back.
    await put(source.metadata ?? {});
    expect(await importStorage(s3StorageWriter(client), prefix, directory)).toMatchObject({
      objects: 4,
      alreadyPresent: 3,
    });
  }, 60_000);

  it("refuses storage holding an object the backup does not, writing nothing", async () => {
    await client.send(
      new PutObjectCommand({ Body: Buffer.from("not in the backup"), Bucket: empty, Key: "later" }),
    );
    await client.send(new DeleteObjectCommand({ Bucket: assets, Key: "empty" }));
    await expect(importStorage(s3StorageWriter(client), prefix, directory)).rejects.toThrow(
      "Object storage already holds objects the backup does not; nothing was imported.",
    );
    // The object it would have put back is still missing: nothing was written.
    expect(await listKeys(assets)).not.toContain("empty");
  }, 60_000);
});
