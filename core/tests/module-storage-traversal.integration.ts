import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ModuleStorageBucket } from "@ekklesia/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { physicalBucketName } from "../src/storage/binding.js";
import { createStorageProviderConfig, type StorageProviderConfig } from "../src/storage/config.js";
import { createModuleStorage } from "../src/storage/module-storage.js";
import type { StorageProvider } from "../src/storage/provider.js";
import { createS3StorageProvider } from "../src/storage/s3-provider.js";

/**
 * An object key can never leave the bucket its binding names (#201).
 *
 * SeaweedFS 4.28, pinned until #45, resolved `.` and `..` path segments **after** it had checked the
 * request's signature, and every bucket on it shares one credential. With path-style addressing a
 * key is just the rest of the path after `/<bucket>/`, so a key of `../<other bucket>/<object>`
 * named an object in a different bucket, and the server served it. SeaweedFS 4.53 refuses such a
 * request itself, but another provider, a proxy, or a later release need not, and Core does not
 * rely on it. This suite proves, against the pinned server and the SDK options Core actually uses,
 * that:
 *
 * - the pinned server does not serve another bucket's object for such a key, sent or signed (4.28
 *   did: this is a real threat, not a hypothetical one);
 * - Core refuses every such key, for every keyed operation, through the module facade **and**
 *   directly at the provider;
 * - forms the server treats literally (percent-encoded dots, look-alike characters) stay inside the
 *   bucket they were written through, under exactly the key given;
 * - ordinary keys, including the ones Signage writes and objects written by an earlier release,
 *   keep working.
 *
 * Two buckets are provisioned on purpose: bucket identity is the thing under test (see the note on
 * frugal buckets in `module-storage.integration.ts`).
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

/** A client built exactly as `createS3StorageProvider` builds its own, minus Core's checks — the
 * stand-in for "what the server does with whatever reaches it". */
function rawClient(config: StorageProviderConfig): S3Client {
  return new S3Client({
    credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    maxAttempts: 1,
    region: config.region,
  });
}

/** Fetches a URL byte-for-byte as given, the way `curl --path-as-is` does. A browser's `fetch`
 * would collapse `..` first; a non-browser client need not. */
function fetchPathAsIs(url: string): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  const pathAndQuery = url.slice(url.indexOf("/", `${parsed.protocol}//`.length));
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: parsed.hostname, method: "GET", path: pathAndQuery, port: parsed.port },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve({ body, status: response.statusCode ?? 0 }));
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function text(object: { readonly body: ReadableStream<Uint8Array> }): Promise<string> {
  return new Response(object.body).text();
}

const prefix = `ekktest${randomBytes(3).toString("hex")}`;
let config: StorageProviderConfig;
let provider: StorageProvider;
let raw: S3Client;
/** Module A's handle: every attack below is made through it. */
let bucketA: ModuleStorageBucket;
/** Module B's handle: holds the objects the attacks aim at. */
let bucketB: ModuleStorageBucket;
let physicalA: string;
let physicalB: string;

const secrets = {
  "dir/secret.txt": "B-NESTED",
  "secret.txt": "B-SECRET",
  "victim.txt": "B-VICTIM",
} as const;

beforeAll(async () => {
  config = providerConfig();
  provider = createS3StorageProvider(config);
  raw = rawClient(config);
  const storageA = createModuleStorage({
    bucketPrefix: prefix,
    logicalBucketIds: ["assets"],
    moduleId: "announcements",
    provider,
  });
  const storageB = createModuleStorage({
    bucketPrefix: prefix,
    logicalBucketIds: ["assets"],
    moduleId: "safeguarding",
    provider,
  });
  bucketA = storageA.bucket("assets");
  bucketB = storageB.bucket("assets");
  physicalA = physicalBucketName(prefix, "announcements", "assets");
  physicalB = physicalBucketName(prefix, "safeguarding", "assets");
  for (const [key, value] of Object.entries(secrets)) {
    await bucketB.put(key, value, { contentType: "text/plain" });
  }
  // Ensures A exists, so a refused request is refused by Core rather than failing on a missing
  // bucket.
  await bucketA.put("own/own.txt", "A-OWN", { contentType: "text/plain" });
});

afterAll(async () => {
  raw?.destroy();
  await provider?.close().catch(() => undefined);
});

/** B's whole state: every key and every secret's bytes. Compared before and after each attack. */
async function stateOfB(): Promise<Record<string, string>> {
  const listing = await bucketB.list();
  const state: Record<string, string> = {};
  for (const object of listing.objects) {
    state[object.key] = await text(await bucketB.get(object.key));
  }
  return state;
}

/** Keys that leave A's bucket, or that name one of A's objects by more than one spelling, on the
 * pinned server. The first four were each observed to reach B's object directly. */
function traversalKeys(): readonly string[] {
  const b = physicalB;
  return [
    `../${b}/secret.txt`,
    `x/../../${b}/secret.txt`,
    `./../${b}/secret.txt`,
    `x//../../${b}/secret.txt`,
    `x/./../../${b}/secret.txt`,
    `../${b}/dir/../secret.txt`,
    `../${b}/dir/secret.txt`,
    `../${b}`,
    `../${b}/`,
    "..",
    ".",
    "x/..",
    "x/.",
    "own/./own.txt",
    "own//own.txt",
    "own/own.txt/",
  ];
}

/** What a URL parser would read as a dot segment or a separator. The pinned server decodes a key
 * exactly once, so these are literal names there; they are refused anyway, because a provider or a
 * proxy that put the key into a URL without encoding it would see `..` or `/`. */
function encodedTraversalKeys(): readonly string[] {
  const b = physicalB;
  return [
    `%2e%2e/${b}/secret.txt`,
    `%2E%2E/${b}/secret.txt`,
    `.%2e/${b}/secret.txt`,
    `%2e./${b}/secret.txt`,
    `..%2f${b}%2fsecret.txt`,
    `x/..%2F..%2F${b}/secret.txt`,
    `..%5c${b}%5csecret.txt`,
  ];
}

describe.sequential("an object key cannot leave its bucket (#201)", () => {
  it("is refused by the pinned server too, which 4.28 resolved after checking the signature (#45)", async () => {
    // Without Core in the way, a request that names bucket A read bucket B's object on 4.28. 4.53
    // answers it as an invalid request. Core's own refusal, below, does not depend on that.
    await expect(
      raw.send(new GetObjectCommand({ Bucket: physicalA, Key: `../${physicalB}/secret.txt` })),
    ).rejects.toMatchObject({ name: "InvalidRequest", $metadata: { httpStatusCode: 400 } });

    // Nor does a presigned URL for bucket A reach bucket B from a client that does not normalise.
    const signed = await getSignedUrl(
      raw,
      new GetObjectCommand({ Bucket: physicalA, Key: `../${physicalB}/secret.txt` }),
      { expiresIn: 120 },
    );
    const fetched = await fetchPathAsIs(signed);
    expect(fetched.status).toBe(400);
    expect(fetched.body).not.toContain("B-SECRET");
  });

  it("refuses every traversal key for get, head, put, delete, and read URLs, and B is untouched", async () => {
    const before = await stateOfB();
    expect(before).toEqual(secrets);

    for (const key of [...traversalKeys(), ...encodedTraversalKeys()]) {
      const refused = { code: "STORAGE_KEY_INVALID", key };
      await expect(bucketA.get(key), key).rejects.toMatchObject(refused);
      await expect(bucketA.head(key), key).rejects.toMatchObject(refused);
      await expect(bucketA.put(key, "PLANTED"), key).rejects.toMatchObject(refused);
      await expect(bucketA.delete(key), key).rejects.toMatchObject(refused);
      await expect(bucketA.createReadUrl(key), key).rejects.toMatchObject(refused);
    }

    // Nothing planted, nothing deleted, nothing overwritten — in B or in A.
    expect(await stateOfB()).toEqual(before);
    expect((await bucketA.list()).objects.map((object) => object.key)).toEqual(["own/own.txt"]);
    expect(await text(await bucketA.get("own/own.txt"))).toBe("A-OWN");
  });

  it("refuses them at the provider too, so code that skips the facade cannot cross buckets", async () => {
    const before = await stateOfB();
    for (const key of traversalKeys()) {
      const refused = { code: "STORAGE_KEY_INVALID", key };
      await expect(provider.get(physicalA, key), key).rejects.toMatchObject(refused);
      await expect(provider.head(physicalA, key), key).rejects.toMatchObject(refused);
      await expect(provider.put(physicalA, key, "PLANTED", {}), key).rejects.toMatchObject(refused);
      await expect(provider.delete(physicalA, key), key).rejects.toMatchObject(refused);
      await expect(
        provider.createReadUrl(physicalA, key, { expiresInSeconds: 120 }),
        key,
      ).rejects.toMatchObject(refused);
    }
    expect(await stateOfB()).toEqual(before);
  });

  it("does not let a listing prefix reach another bucket", async () => {
    // A prefix travels as a query parameter, never as a path, so it cannot be resolved as one.
    const listing = await bucketA.list({ prefix: `../${physicalB}/` });
    expect(listing.objects).toEqual([]);
  });

  it("keeps look-alike characters inside the bucket they were written through, unrewritten", async () => {
    const before = await stateOfB();
    // Fullwidth full stops, a two-dot leader, small full stops, and a fullwidth solidus. The pinned
    // server stores each literally, and Core neither refuses nor rewrites them.
    const lookAlikes = [
      `．．/${physicalB}/secret.txt`,
      `‥/${physicalB}/secret.txt`,
      `﹒﹒/${physicalB}/secret.txt`,
      `..／${physicalB}／secret.txt`,
    ];
    for (const key of lookAlikes) {
      await bucketA.put(key, `A-LITERAL ${key}`);
      expect(await text(await bucketA.get(key))).toBe(`A-LITERAL ${key}`);
      expect((await bucketA.head(key)).key).toBe(key);
    }
    expect((await bucketA.list()).objects.map((object) => object.key).sort()).toEqual(
      ["own/own.txt", ...lookAlikes].sort(),
    );
    expect(await stateOfB()).toEqual(before);
    for (const key of lookAlikes) {
      await bucketA.delete(key);
    }
    expect(await stateOfB()).toEqual(before);
  });

  it("keeps ordinary, nested, dotted, and Signage-shaped keys working end to end", async () => {
    const assetId = randomUUID();
    const keys = [
      `assets/${assetId}/original.png`,
      `assets/${assetId}/thumbnail.webp`,
      "2026/easter/slides/welcome.png",
      "notes.v1.2..final.txt",
      ".well-known/manifest.json",
      ".../three-dots-is-a-name.txt",
      "100%25 sure.txt",
    ];
    for (const key of keys) {
      await bucketA.put(key, `body of ${key}`, { contentType: "text/plain" });
      expect(await text(await bucketA.get(key))).toBe(`body of ${key}`);
      expect((await bucketA.head(key)).contentType).toBe("text/plain");
      const { url } = await bucketA.createReadUrl(key);
      // A real browser-style fetch, which normalises the path: an ordinary key survives it intact.
      const delivered = await fetch(url);
      expect(delivered.status, key).toBe(200);
      expect(await delivered.text()).toBe(`body of ${key}`);
    }
    expect(
      (await bucketA.list({ prefix: `assets/${assetId}/` })).objects.map((object) => object.key),
    ).toEqual([`assets/${assetId}/original.png`, `assets/${assetId}/thumbnail.webp`]);
    for (const key of keys) {
      await bucketA.delete(key);
      await expect(bucketA.head(key)).rejects.toMatchObject({ code: "STORAGE_OBJECT_NOT_FOUND" });
    }
  });

  it("still reads, signs, and deletes an object an earlier release wrote", async () => {
    // Written straight to the physical bucket, as Core did before this change, with the key shape
    // Signage uses: nothing about the binding or the key changes on upgrade.
    const key = `assets/${randomUUID()}/display.webp`;
    await raw.send(
      new PutObjectCommand({
        Body: "EARLIER",
        Bucket: physicalA,
        ContentType: "image/webp",
        Key: key,
      }),
    );
    expect(await text(await bucketA.get(key))).toBe("EARLIER");
    const { url } = await bucketA.createReadUrl(key);
    expect(await (await fetch(url)).text()).toBe("EARLIER");
    await bucketA.delete(key);
    await expect(bucketA.get(key)).rejects.toMatchObject({ code: "STORAGE_OBJECT_NOT_FOUND" });
  });
});
