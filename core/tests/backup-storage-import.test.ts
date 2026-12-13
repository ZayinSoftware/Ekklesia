import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import {
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { afterAll, describe, expect, it, vi } from "vitest";
import { exportStorage, type StorageReader } from "../src/backup/storage-export.js";
import {
  checkStorage,
  importStorage,
  StorageImportError,
  type StorageWriter,
  s3StorageWriter,
} from "../src/backup/storage-import.js";
import { CREDENTIALS_FILE_VARIABLE, main } from "../src/cli/storage-import.js";

/**
 * A restore's import of object storage (ADR 0102 §15, step 5): what the backup's export wrote, put
 * back whole or not at all, never over anything, and read back exactly. That it works against the
 * pinned object storage image, through the export's real reader and the import's real writer, is
 * `backup-storage-roundtrip.integration.ts`.
 */

const scratch: string[] = [];
afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function emptyDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-storage-import-"));
  scratch.push(directory);
  return directory;
}

interface FakeObject {
  readonly body: string;
  readonly contentType?: string;
  readonly metadata?: Record<string, string>;
}

const PREFIX = "ekklesia";
const ASSETS = "ekklesia-announcements--assets-3f0c1d9a6b21";
const EMPTY = "ekklesia-empty--bucket-000000000000";

const SOURCE: Record<string, Record<string, FakeObject>> = {
  [ASSETS]: {
    "a/one.png": { body: "first image", contentType: "image/png" },
    "c/a key, not a path": { body: "a key that is not a path" },
    "b/two": { body: "", metadata: { note: "kept" } },
  },
  [EMPTY]: {},
};

function reader(buckets: Record<string, Record<string, FakeObject>>): StorageReader {
  return {
    async listBuckets() {
      return Object.keys(buckets);
    },
    async listObjects(bucket) {
      return { objects: Object.keys(buckets[bucket] ?? {}).map((key) => ({ key })) };
    },
    async getObject(bucket, key) {
      const object = buckets[bucket]?.[key] as FakeObject;
      const bytes = new TextEncoder().encode(object.body);
      return {
        body: (async function* () {
          yield bytes;
        })(),
        contentType: object.contentType,
        metadata: object.metadata,
      };
    },
  };
}

/** What the source's export wrote, as a restore finds it. */
async function exported(
  buckets: Record<string, Record<string, FakeObject>> = SOURCE,
): Promise<string> {
  const directory = await emptyDirectory();
  await exportStorage(reader(buckets), PREFIX, directory);
  return directory;
}

interface Stored {
  body: string;
  etag: string;
  contentType?: string | undefined;
  metadata?: Record<string, string> | undefined;
}

const md5Hex = (value: string | Buffer) => createHash("md5").update(value).digest("hex");

const stored = (object: string | FakeObject): Stored => {
  const value = typeof object === "string" ? { body: object } : object;
  return {
    body: value.body,
    etag: `"${md5Hex(value.body)}"`,
    contentType: value.contentType,
    metadata: value.metadata,
  };
};

/**
 * Object storage in memory, two objects a page. Like the real server, it refuses a body whose MD5 is
 * not the Content-MD5 sent with it, reports a single put's ETag as its MD5, quoted, and creates an
 * object only where none has its key (If-None-Match: *), leaving one that does as it is.
 */
function fakeStorage(initial: Record<string, Record<string, string | FakeObject>> = {}) {
  const buckets = new Map<string, Map<string, Stored>>();
  for (const [bucket, objects] of Object.entries(initial)) {
    buckets.set(
      bucket,
      new Map(Object.entries(objects).map(([key, object]) => [key, stored(object)])),
    );
  }
  const calls: string[] = [];
  const writer: StorageWriter & {
    failPutAfter?: number | undefined;
    dropPuts?: boolean;
    /** Stored without its metadata, as storage that loses it would. */
    dropMetadata?: boolean;
    /** Put in place by someone else just before the import's first put. */
    appears?: { bucket: string; key: string; object: string | FakeObject } | undefined;
  } = {
    async listBuckets() {
      calls.push("listBuckets");
      return [...buckets.keys()];
    },
    async listObjects(bucket, continuation) {
      calls.push(`listObjects ${bucket}`);
      const keys = [...(buckets.get(bucket)?.keys() ?? [])].sort();
      const start = continuation === undefined ? 0 : Number(continuation);
      const objects = keys.slice(start, start + 2).map((key) => {
        const stored = buckets.get(bucket)?.get(key) as Stored;
        return { key, size: Buffer.byteLength(stored.body), etag: stored.etag };
      });
      return start + 2 < keys.length ? { objects, next: String(start + 2) } : { objects };
    },
    async headObject(bucket, key) {
      calls.push(`headObject ${bucket} ${key}`);
      const found = buckets.get(bucket)?.get(key);
      if (found === undefined) {
        throw new Error("NotFound");
      }
      return {
        size: Buffer.byteLength(found.body),
        etag: found.etag,
        contentType: found.contentType,
        metadata: { ...(found.metadata ?? {}) },
      };
    },
    async ensureBucket(bucket) {
      calls.push(`ensureBucket ${bucket}`);
      if (!buckets.has(bucket)) {
        buckets.set(bucket, new Map());
      }
    },
    async putObject(bucket, key, object) {
      calls.push(`putObject ${bucket} ${key}`);
      if (writer.appears !== undefined) {
        buckets.get(writer.appears.bucket)?.set(writer.appears.key, stored(writer.appears.object));
        writer.appears = undefined;
      }
      if (writer.failPutAfter !== undefined && writer.failPutAfter-- <= 0) {
        throw new Error("connection reset by arn:secret-detail");
      }
      const chunks: Buffer[] = [];
      for await (const chunk of object.body) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks);
      if (Buffer.from(object.md5, "base64").toString("hex") !== md5Hex(body)) {
        throw new Error("BadDigest");
      }
      expect(body.byteLength).toBe(object.size);
      if (buckets.get(bucket)?.has(key)) {
        return "exists";
      }
      if (writer.dropPuts) {
        return "created";
      }
      buckets.get(bucket)?.set(key, {
        body: body.toString(),
        etag: `"${md5Hex(body)}"`,
        contentType: object.contentType,
        metadata:
          object.metadata === undefined || writer.dropMetadata ? undefined : { ...object.metadata },
      });
      return "created";
    },
  };
  return { buckets, calls, writer };
}

const writes = (calls: readonly string[]) =>
  calls.filter((call) => call.startsWith("putObject") || call.startsWith("ensureBucket"));

describe("importStorage", () => {
  it("puts back every bucket and object the export holds, with its type and metadata, and reads them back", async () => {
    const directory = await exported();
    const storage = fakeStorage({ "another-app-bucket": { secret: "never touched" } });
    const summary = await importStorage(storage.writer, PREFIX, directory);
    expect(summary).toEqual({ buckets: 2, objects: 3, bytes: 35, alreadyPresent: 0 });
    expect(storage.buckets.get(EMPTY)?.size).toBe(0);
    const assets = storage.buckets.get(ASSETS);
    expect(assets?.get("a/one.png")).toMatchObject({
      body: "first image",
      contentType: "image/png",
    });
    // A key is a key: it never became a path, on the way out or back.
    expect(assets?.get("c/a key, not a path")?.body).toBe("a key that is not a path");
    expect(assets?.get("b/two")).toMatchObject({ body: "", metadata: { note: "kept" } });
    // Nothing outside the prefix is listed or written.
    expect(storage.calls.filter((call) => call.includes("another-app"))).toEqual([]);
    expect(storage.buckets.get("another-app-bucket")?.get("secret")?.body).toBe("never touched");
  });

  it("writes nothing unless every object is the one the backup recorded", async () => {
    const changes: readonly [string, (directory: string) => Promise<void>][] = [
      ["changed bytes", (d) => writeFile(path.join(d, "objects", "00000002"), "FIRST IMAGE")],
      ["a missing file", (d) => unlink(path.join(d, "objects", "00000003"))],
      [
        "a link in place of a file",
        async (d) => {
          await unlink(path.join(d, "objects", "00000001"));
          await symlink("/etc/hostname", path.join(d, "objects", "00000001"));
        },
      ],
    ];
    for (const [label, change] of changes) {
      const directory = await exported();
      await change(directory);
      const storage = fakeStorage();
      await expect(importStorage(storage.writer, PREFIX, directory), label).rejects.toThrow(
        /nothing was imported/u,
      );
      expect(writes(storage.calls), label).toEqual([]);
    }
  });

  it("refuses an index it cannot trust, before reading anything from object storage", async () => {
    const cases: readonly [string, string, string, RegExp][] = [
      ["buckets.json", '["other-app-bucket"]\n', "", /outside this installation's bucket prefix/u],
      ["buckets.json", `["${ASSETS}","${ASSETS}"]\n`, "", /names a bucket twice/u],
      ["buckets.json", "{}\n", "", /bucket list could not be read/u],
      [
        "objects.jsonl",
        "",
        `{"bucket":"${EMPTY}-x","key":"k","file":"objects/00000001","size":0,"sha256":"${"0".repeat(64)}"}\n`,
        /object list could not be read/u,
      ],
      [
        "objects.jsonl",
        "",
        `{"bucket":"${ASSETS}","key":"k","file":"../../etc/hostname","size":0,"sha256":"${"0".repeat(64)}"}\n`,
        /object list could not be read/u,
      ],
      [
        "objects.jsonl",
        "",
        `{"bucket":"${ASSETS}","key":"../${EMPTY}/k","file":"objects/00000001","size":0,"sha256":"${"0".repeat(64)}"}\n`,
        /could resolve outside its bucket; nothing was imported/u,
      ],
    ];
    for (const [file, buckets, objects, expected] of cases) {
      const directory = await exported();
      await writeFile(path.join(directory, file), file === "buckets.json" ? buckets : objects);
      const storage = fakeStorage();
      await expect(importStorage(storage.writer, PREFIX, directory), file).rejects.toThrow(
        expected,
      );
      expect(storage.calls, file).toEqual([]);
    }
    const twice = await exported();
    const line = `{"bucket":"${ASSETS}","key":"k","file":"objects/00000001","size":24,"sha256":"${createHash("sha256").update("a key that is not a path").digest("hex")}"}\n`;
    await writeFile(path.join(twice, "objects.jsonl"), line + line);
    await expect(importStorage(fakeStorage().writer, PREFIX, twice)).rejects.toThrow(
      /names an object or a file twice/u,
    );
    await expect(importStorage(fakeStorage().writer, "Not Valid", twice)).rejects.toThrow(
      StorageImportError,
    );
  });

  it("never writes over anything already under the prefix that the backup does not hold exactly", async () => {
    const cases: readonly [string, Record<string, Record<string, string>>][] = [
      ["another bucket", { "ekklesia-other--bucket-111111111111": {} }],
      ["another object", { [ASSETS]: { "c/three": "not in the backup" } }],
      ["the same key with other bytes", { [ASSETS]: { "a/one.png": "a newer image" } }],
    ];
    for (const [label, initial] of cases) {
      const directory = await exported();
      const storage = fakeStorage(initial);
      await expect(importStorage(storage.writer, PREFIX, directory), label).rejects.toThrow(
        /already holds .* the backup does not; nothing was imported/u,
      );
      expect(writes(storage.calls), label).toEqual([]);
    }
  });

  it("takes an object already there for the backup's only with its type and metadata too", async () => {
    // As a retry finds them: the backup's bytes, under the backup's key, described otherwise.
    const cases: readonly [string, Record<string, Record<string, FakeObject>>][] = [
      [
        "another type",
        { [ASSETS]: { "a/one.png": { body: "first image", contentType: "image/jpeg" } } },
      ],
      ["other metadata", { [ASSETS]: { "b/two": { body: "", metadata: { note: "changed" } } } }],
      ["metadata lost", { [ASSETS]: { "b/two": { body: "" } } }],
      [
        "metadata added",
        {
          [ASSETS]: {
            "a/one.png": { body: "first image", contentType: "image/png", metadata: { x: "y" } },
          },
        },
      ],
    ];
    for (const [label, initial] of cases) {
      const directory = await exported();
      const storage = fakeStorage(initial);
      await expect(importStorage(storage.writer, PREFIX, directory), label).rejects.toThrow(
        "Object storage already holds objects the backup does not; nothing was imported.",
      );
      expect(writes(storage.calls), label).toEqual([]);
    }
  });

  it("never writes over an object that appears after its check, and stops unless it is the backup's own", async () => {
    let directory = await exported();
    let storage = fakeStorage();
    storage.writer.appears = {
      bucket: ASSETS,
      key: "c/a key, not a path",
      object: "someone else's",
    };
    await expect(importStorage(storage.writer, PREFIX, directory)).rejects.toThrow(
      "An object the backup does not hold appeared in object storage while the import ran; it was left as it is, and the import stopped.",
    );
    expect(storage.buckets.get(ASSETS)?.get("c/a key, not a path")?.body).toBe("someone else's");

    // Exactly the backup's (a put that landed, then was sent again): it stands, and the import ends.
    directory = await exported();
    storage = fakeStorage();
    storage.writer.appears = {
      bucket: ASSETS,
      key: "a/one.png",
      object: { body: "first image", contentType: "image/png" },
    };
    expect(await importStorage(storage.writer, PREFIX, directory)).toMatchObject({ objects: 3 });
  });

  it("reads a listing whole or not at all: a page that continues to nowhere, or back, stops it before any write", async () => {
    for (const pages of [[""], ["a", "b", "a"]]) {
      const directory = await exported();
      const storage = fakeStorage({ [ASSETS]: {} });
      let page = 0;
      storage.writer.listObjects = async () => {
        const next = pages[page];
        page += 1;
        return next === undefined ? { objects: [] } : { objects: [], next };
      };
      await expect(
        importStorage(storage.writer, PREFIX, directory),
        JSON.stringify(pages),
      ).rejects.toThrow(
        "Object storage said a bucket's listing continues without saying where, so what the bucket holds could not be read whole; the import stopped.",
      );
      expect(writes(storage.calls)).toEqual([]);
    }
    // Through the S3 writer: a truncated page whose token is missing, empty, or the one asked with.
    const truncated: Record<string, unknown>[] = [
      { IsTruncated: true, Contents: [] },
      { IsTruncated: true, Contents: [], NextContinuationToken: "" },
    ];
    for (const response of truncated) {
      const sent: unknown[] = [];
      const client = {
        send: vi.fn(async (command: unknown) => {
          sent.push(command);
          if (command instanceof ListBucketsCommand) {
            return { Buckets: [{ Name: ASSETS }] };
          }
          if (command instanceof ListObjectsV2Command) {
            return response;
          }
          throw new Error("not expected");
        }),
      } as unknown as S3Client;
      await expect(
        importStorage(s3StorageWriter(client), PREFIX, await exported()),
        JSON.stringify(response),
      ).rejects.toThrow("listing continues without saying where");
      expect(
        sent.filter(
          (command) =>
            !(command instanceof ListBucketsCommand || command instanceof ListObjectsV2Command),
        ),
      ).toEqual([]);
    }
    const again = {
      send: vi.fn(async () => ({ IsTruncated: true, Contents: [], NextContinuationToken: "t" })),
    } as unknown as S3Client;
    await expect(s3StorageWriter(again).listObjects(ASSETS, "t")).rejects.toThrow(
      "listing continues without saying where",
    );
  });

  it("creates through the S3 writer only where no object has the key, and reads an object's own type and metadata", async () => {
    const sent: unknown[] = [];
    let refuse = false;
    const client = {
      send: vi.fn(async (command: unknown) => {
        sent.push(command);
        if (command instanceof PutObjectCommand && refuse) {
          throw Object.assign(
            new Error("At least one of the pre-conditions you specified did not hold"),
            {
              name: "PreconditionFailed",
              $metadata: { httpStatusCode: 412 },
            },
          );
        }
        if (command instanceof HeadObjectCommand) {
          return {
            ContentLength: 3,
            ETag: '"e"',
            ContentType: "text/plain",
            Metadata: { note: "kept" },
          };
        }
        return {};
      }),
    } as unknown as S3Client;
    const writer = s3StorageWriter(client);
    const object = {
      body: Readable.from([Buffer.from("abc")]),
      size: 3,
      md5: "kAFQmDzST7DWlj99KOF/cg==",
    };
    expect(await writer.putObject(ASSETS, "k", object)).toBe("created");
    expect((sent.at(-1) as PutObjectCommand).input.IfNoneMatch).toBe("*");
    refuse = true;
    expect(await writer.putObject(ASSETS, "k", object)).toBe("exists");
    expect(await writer.headObject(ASSETS, "k")).toEqual({
      size: 3,
      etag: '"e"',
      contentType: "text/plain",
      metadata: { note: "kept" },
    });
  });

  it("finishes an import that was interrupted, leaving what it already put", async () => {
    const directory = await exported();
    const storage = fakeStorage();
    storage.writer.failPutAfter = 1;
    await expect(importStorage(storage.writer, PREFIX, directory)).rejects.toThrow(
      "connection reset",
    );
    expect(storage.buckets.get(ASSETS)?.size).toBe(1);
    storage.writer.failPutAfter = undefined;
    storage.calls.length = 0;
    expect(await importStorage(storage.writer, PREFIX, directory)).toEqual({
      buckets: 2,
      objects: 3,
      bytes: 35,
      alreadyPresent: 1,
    });
    expect(storage.calls.filter((call) => call.startsWith("putObject"))).toHaveLength(2);
    expect(storage.buckets.get(ASSETS)?.size).toBe(3);
  });

  it("fails when object storage does not hold exactly the backup's objects afterwards", async () => {
    for (const loss of ["dropPuts", "dropMetadata"] as const) {
      const directory = await exported();
      const storage = fakeStorage();
      storage.writer[loss] = true;
      await expect(importStorage(storage.writer, PREFIX, directory), loss).rejects.toThrow(
        "Object storage does not hold exactly the backup's objects after the import.",
      );
    }
  });

  it("imports an export with no object at all", async () => {
    const directory = await exported({ [EMPTY]: {} });
    const storage = fakeStorage();
    expect(await importStorage(storage.writer, PREFIX, directory)).toEqual({
      buckets: 1,
      objects: 0,
      bytes: 0,
      alreadyPresent: 0,
    });
    expect([...storage.buckets.keys()]).toEqual([EMPTY]);
  });
});

describe("checkStorage", () => {
  it("passes object storage that holds exactly the backup's objects, and writes nothing", async () => {
    const directory = await exported();
    const storage = fakeStorage();
    await importStorage(storage.writer, PREFIX, directory);
    storage.calls.length = 0;
    expect(await checkStorage(storage.writer, PREFIX, directory)).toEqual({
      buckets: 2,
      objects: 3,
      bytes: 35,
      alreadyPresent: 3,
    });
    expect(writes(storage.calls)).toEqual([]);
    expect(storage.calls.filter((call) => call.startsWith("headObject"))).toHaveLength(3);
  });

  it("fails, writing nothing, when an object is missing or is not the backup's, or something else is there", async () => {
    const directory = await exported();
    const cases: [string, (buckets: Map<string, Map<string, Stored>>) => void][] = [
      ["an object missing", (buckets) => buckets.get(ASSETS)?.delete("b/two")],
      ["a bucket missing", (buckets) => buckets.delete(EMPTY)],
      ["other bytes", (buckets) => buckets.get(ASSETS)?.set("b/two", stored("changed"))],
      [
        "other metadata",
        (buckets) =>
          buckets.get(ASSETS)?.set("b/two", stored({ body: "", metadata: { note: "other" } })),
      ],
      [
        "another type",
        (buckets) =>
          buckets
            .get(ASSETS)
            ?.set("a/one.png", stored({ body: "first image", contentType: "image/jpeg" })),
      ],
      ["another object", (buckets) => buckets.get(EMPTY)?.set("extra", stored("extra"))],
      [
        "another bucket",
        (buckets) => buckets.set("ekklesia-other--bucket-111111111111", new Map()),
      ],
    ];
    for (const [what, change] of cases) {
      const storage = fakeStorage();
      await importStorage(storage.writer, PREFIX, directory);
      change(storage.buckets);
      storage.calls.length = 0;
      await expect(checkStorage(storage.writer, PREFIX, directory), what).rejects.toThrow(
        "Object storage does not hold exactly the backup's objects: one is missing or is not the backup's, or something else is there.",
      );
      expect(writes(storage.calls), what).toEqual([]);
    }
  });

  it("refuses an export that is not whole, as the import does", async () => {
    const directory = await exported();
    const storage = fakeStorage();
    await importStorage(storage.writer, PREFIX, directory);
    await writeFile(path.join(directory, "objects", "00000001"), "tampered");
    await expect(checkStorage(storage.writer, PREFIX, directory)).rejects.toBeInstanceOf(
      StorageImportError,
    );
  });
});

describe("the storage-import command", () => {
  it("takes --from once, and --check after it, and nothing else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const argv of [
        [],
        ["--from"],
        ["--from", "a", "--from", "b"],
        ["--to", "a"],
        ["--check"],
        ["--from", "--check"],
        ["--check", "--from", "a"],
        ["--from", "a", "--check", "--check"],
        ["--from", "a", "--verify"],
      ]) {
        expect(await main(argv, {})).toBe(64);
      }
    } finally {
      error.mockRestore();
    }
  });

  it("reads the installation's credentials from their file alone, and names no secret, endpoint or path when it fails", {
    timeout: 30_000,
  }, async () => {
    const directory = await exported();
    const before = (await readdir(directory)).sort();
    const messages: string[] = [];
    const error = vi
      .spyOn(console, "error")
      .mockImplementation((message: unknown) => messages.push(String(message)));
    try {
      expect(await main(["--from", directory], {})).toBe(1);
      expect(messages.at(-1)).toBe(`${CREDENTIALS_FILE_VARIABLE} is not set.`);

      const credentials = path.join(directory, "..", `${path.basename(directory)}.credentials`);
      scratch.push(credentials);
      await writeFile(credentials, "only-one-line\n", { mode: 0o600 });
      expect(await main(["--from", directory], { [CREDENTIALS_FILE_VARIABLE]: credentials })).toBe(
        1,
      );
      expect(messages.at(-1)).toContain("must hold its access key and secret key, one a line");

      await writeFile(credentials, "apiaccesskey\napi-secret-value\n", { mode: 0o600 });
      expect(
        await main(["--from", directory], {
          [CREDENTIALS_FILE_VARIABLE]: credentials,
          S3_ENDPOINT: "http://object-storage:8333",
        }),
      ).toBe(1);
      expect(
        await main(["--from", directory], {
          [CREDENTIALS_FILE_VARIABLE]: credentials,
          S3_ENDPOINT: "https://127.0.0.1:9",
          S3_BUCKET_PREFIX: PREFIX,
        }),
      ).toBe(1);
      expect(messages.at(-1)).toBe(
        "Object storage could not be written for the restore; nothing in it was overwritten or removed.",
      );
      for (const message of messages) {
        expect(message).not.toMatch(/api-secret-value|apiaccesskey|127\.0\.0\.1|object-storage:/u);
        expect(message).not.toContain(directory);
      }
      // The export is only read.
      expect((await readdir(directory)).sort()).toEqual(before);
    } finally {
      error.mockRestore();
    }
  });
});
