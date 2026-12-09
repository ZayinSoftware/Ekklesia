import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ListBucketsCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  exportStorage,
  StorageExportError,
  type StorageReader,
  s3StorageReader,
} from "../src/backup/storage-export.js";
import { CREDENTIALS_FILE_VARIABLE, main } from "../src/cli/storage-export.js";

/**
 * The backup's copy of object storage (ADR 0102 §11, item 2): every bucket under the installation's
 * prefix, each object into a numbered file with its key, size, SHA-256, type and metadata indexed, so
 * no key can become a path, and nothing ever written back. That the backup's identity can only read is
 * proved against the pinned object storage image by the installer's suite.
 */

const scratch: string[] = [];
afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function emptyDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-storage-export-"));
  scratch.push(directory);
  return directory;
}

interface FakeObject {
  readonly body: string;
  readonly contentType?: string;
  readonly metadata?: Record<string, string>;
}

/** A reader over buckets held in memory, paging two objects at a time, recording every call. */
function fakeReader(buckets: Record<string, Record<string, FakeObject>>): StorageReader & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async listBuckets() {
      calls.push("listBuckets");
      return Object.keys(buckets);
    },
    async listObjects(bucket, continuation) {
      calls.push(`listObjects ${bucket} ${continuation ?? "-"}`);
      const keys = Object.keys(buckets[bucket] ?? {}).sort();
      const start = continuation === undefined ? 0 : Number(continuation);
      const page = keys.slice(start, start + 2).map((key) => ({ key }));
      return start + 2 < keys.length
        ? { objects: page, next: String(start + 2) }
        : { objects: page };
    },
    async getObject(bucket, key) {
      calls.push(`getObject ${bucket} ${key}`);
      const object = buckets[bucket]?.[key];
      if (object === undefined) {
        throw new Error("no such object");
      }
      const bytes = new TextEncoder().encode(object.body);
      return {
        body: (async function* () {
          yield bytes.subarray(0, 3);
          yield bytes.subarray(3);
        })(),
        contentType: object.contentType,
        metadata: object.metadata,
      };
    },
  };
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("exportStorage", () => {
  it("copies every bucket under the prefix, objects by number, indexed with what a restore needs", async () => {
    const directory = await emptyDirectory();
    const reader = fakeReader({
      "ekklesia-announcements--assets-3f0c1d9a6b21": {
        "a/one.png": { body: "first image", contentType: "image/png" },
        "../../etc/passwd": { body: "a key that is not a path" },
        "b/two": { body: "", metadata: { note: "kept" } },
      },
      "ekklesia-empty--bucket-000000000000": {},
      "another-app-bucket": { secret: { body: "never read" } },
      "ekklesiax-near-miss": { secret: { body: "never read" } },
    });
    const summary = await exportStorage(reader, "ekklesia", directory);
    expect(summary).toEqual({ buckets: 2, objects: 3, bytes: 35 });

    expect((await readdir(directory)).sort()).toEqual(["buckets.json", "objects", "objects.jsonl"]);
    expect(JSON.parse(await readFile(path.join(directory, "buckets.json"), "utf8"))).toEqual([
      "ekklesia-announcements--assets-3f0c1d9a6b21",
      "ekklesia-empty--bucket-000000000000",
    ]);
    const lines = (await readFile(path.join(directory, "objects.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      {
        bucket: "ekklesia-announcements--assets-3f0c1d9a6b21",
        key: "../../etc/passwd",
        file: "objects/00000001",
        size: 24,
        sha256: sha256("a key that is not a path"),
      },
      {
        bucket: "ekklesia-announcements--assets-3f0c1d9a6b21",
        key: "a/one.png",
        file: "objects/00000002",
        size: 11,
        sha256: sha256("first image"),
        contentType: "image/png",
      },
      {
        bucket: "ekklesia-announcements--assets-3f0c1d9a6b21",
        key: "b/two",
        file: "objects/00000003",
        size: 0,
        sha256: sha256(""),
        metadata: { note: "kept" },
      },
    ]);
    expect(await readFile(path.join(directory, "objects", "00000002"), "utf8")).toBe("first image");
    expect((await readdir(path.join(directory, "objects"))).sort()).toEqual([
      "00000001",
      "00000002",
      "00000003",
    ]);
    for (const file of ["objects.jsonl", "buckets.json", "objects/00000001"]) {
      expect((await stat(path.join(directory, file))).mode & 0o777).toBe(0o600);
    }
    expect((await stat(path.join(directory, "objects"))).mode & 0o777).toBe(0o700);
    // Nothing outside the prefix is even listed, let alone read.
    expect(reader.calls.filter((call) => /another-app|near-miss/u.test(call))).toEqual([]);
    expect(reader.calls).toContain("listObjects ekklesia-announcements--assets-3f0c1d9a6b21 2");
  });

  it("refuses a directory that is missing or not empty, and an invalid prefix", async () => {
    const reader = fakeReader({});
    const used = await emptyDirectory();
    await writeFile(path.join(used, "left-over"), "");
    await expect(exportStorage(reader, "ekklesia", used)).rejects.toThrow(
      "The export directory is not empty.",
    );
    await expect(exportStorage(reader, "ekklesia", path.join(used, "absent"))).rejects.toThrow(
      "The export directory does not exist.",
    );
    await expect(exportStorage(reader, "Not Valid", await emptyDirectory())).rejects.toThrow(
      StorageExportError,
    );
    expect(reader.calls).toEqual([]);
  });

  it("refuses a truncated listing without a usable continuation token, never reading it as the last page", async () => {
    const pages: Record<string, unknown>[] = [
      { IsTruncated: true, Contents: [{ Key: "one" }] },
      { IsTruncated: true, Contents: [{ Key: "one" }], NextContinuationToken: "" },
    ];
    for (const page of pages) {
      const client = {
        send: vi.fn(async (command: unknown) => {
          if (command instanceof ListBucketsCommand) {
            return { Buckets: [{ Name: "ekklesia-a--b-000000000000" }] };
          }
          if (command instanceof ListObjectsV2Command) {
            return page;
          }
          return { Body: (async function* () {})() };
        }),
      } as unknown as S3Client;
      const directory = await emptyDirectory();
      await expect(
        exportStorage(s3StorageReader(client), "ekklesia", directory),
        JSON.stringify(page),
      ).rejects.toThrow("listing continues, without saying where; the export is incomplete");
      expect(await readdir(directory)).toEqual(["objects"]);
    }
    // A token that repeats the one it was asked with.
    const directory = await emptyDirectory();
    const reader = fakeReader({ "ekklesia-a--b-000000000000": { one: { body: "x" } } });
    reader.listObjects = async (_bucket, continuation) => ({
      objects: [],
      next: continuation ?? "same",
    });
    await expect(exportStorage(reader, "ekklesia", directory)).rejects.toThrow(
      "the export is incomplete",
    );
    expect(await readdir(directory)).toEqual(["objects"]);
  });

  it("stops on a failed read, leaving the staging directory to its caller", async () => {
    const directory = await emptyDirectory();
    const reader = fakeReader({ "ekklesia-a--b-000000000000": { one: { body: "x" } } });
    reader.getObject = async () => {
      throw new Error("Access Denied for arn:secret-detail");
    };
    await expect(exportStorage(reader, "ekklesia", directory)).rejects.toThrow("Access Denied");
    expect(await readdir(directory)).toEqual(["objects"]);
  });
});

describe("the storage-export command", () => {
  it("takes --to once and nothing else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const argv of [[], ["--to"], ["--to", "a", "--to", "b"], ["--out", "a"]]) {
        expect(await main(argv, {})).toBe(64);
      }
    } finally {
      error.mockRestore();
    }
  });

  it("reads the backup's credentials from their file alone, and names no secret, endpoint or path when it fails", {
    timeout: 30_000,
  }, async () => {
    const directory = await emptyDirectory();
    const messages: string[] = [];
    const error = vi
      .spyOn(console, "error")
      .mockImplementation((message: unknown) => messages.push(String(message)));
    try {
      expect(await main(["--to", directory], {})).toBe(1);
      expect(messages.at(-1)).toBe(`${CREDENTIALS_FILE_VARIABLE} is not set.`);

      const credentials = path.join(directory, "..", `${path.basename(directory)}.credentials`);
      scratch.push(credentials);
      await writeFile(credentials, "only-one-line\n", { mode: 0o600 });
      expect(await main(["--to", directory], { [CREDENTIALS_FILE_VARIABLE]: credentials })).toBe(1);
      expect(messages.at(-1)).toContain("must hold its access key and secret key, one a line");

      await writeFile(credentials, "backupaccesskey\nbackup-secret-value\n", { mode: 0o600 });
      const insecure = {
        [CREDENTIALS_FILE_VARIABLE]: credentials,
        S3_ENDPOINT: "http://object-storage:8333",
      };
      expect(await main(["--to", directory], insecure)).toBe(1);
      // Unreachable storage, over https: a sanitized message, and the staging directory as it was.
      const unreachable = {
        [CREDENTIALS_FILE_VARIABLE]: credentials,
        S3_ENDPOINT: "https://127.0.0.1:9",
        S3_BUCKET_PREFIX: "ekklesia",
      };
      expect(await main(["--to", directory], unreachable)).toBe(1);
      expect(messages.at(-1)).toBe("Object storage could not be read for the backup.");
      for (const message of messages) {
        expect(message).not.toMatch(
          /backup-secret-value|backupaccesskey|127\.0\.0\.1|object-storage:/u,
        );
        expect(message).not.toContain(directory);
      }
      expect(await readdir(directory)).toEqual(["objects"]);
    } finally {
      error.mockRestore();
    }
  });
});

describe("the export directory", () => {
  it("is never created by the export", async () => {
    const parent = await emptyDirectory();
    await mkdir(path.join(parent, "kept"));
    await expect(
      exportStorage(fakeReader({}), "ekklesia", path.join(parent, "missing")),
    ).rejects.toThrow("does not exist");
    expect(await readdir(parent)).toEqual(["kept"]);
  });
});
