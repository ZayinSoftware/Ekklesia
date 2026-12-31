// The backup's storage identity against real object storage, for scripts/test-backup-share-host.sh
// (section 7). Runs in the Ekklesia image, on the installation's storage network, with the API's
// settings (ekklesia.env) in its environment and the backup identity's credentials file mounted:
//
//   node backup-storage-proof.mjs seed     as the API's identity: objects in buckets under the
//                                          installation's prefix (one with more objects than a
//                                          listing returns at once, one empty) and a bucket outside
//                                          it; prints what it wrote, one JSON line an object
//   node backup-storage-proof.mjs refuse   as the backup identity: every write object storage has a
//                                          verb for is refused and changes nothing; every read the
//                                          export makes is allowed
//
// It prints no credential. It exits non-zero, saying which call, on anything else.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const mode = process.argv[2];
const prefix = process.env.S3_BUCKET_PREFIX;
if ((mode !== "seed" && mode !== "refuse") || !prefix) {
  console.error("Usage: backup-storage-proof.mjs seed|refuse, with S3_BUCKET_PREFIX set.");
  process.exit(64);
}

function client(accessKeyId, secretAccessKey) {
  return new S3Client({
    credentials: { accessKeyId, secretAccessKey },
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
    maxAttempts: 1,
    region: process.env.S3_REGION || "us-east-1",
  });
}

const api = client(process.env.S3_ACCESS_KEY, process.env.S3_SECRET_KEY);
const [backupKey = "", backupSecret = ""] = readFileSync(
  process.env.EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE,
  "utf8",
).split("\n");
const backup = client(backupKey, backupSecret);

const buckets = {
  documents: `${prefix}-proof-documents`,
  many: `${prefix}-proof-many`,
  empty: `${prefix}-proof-empty`,
  outside: "elsewhere-proof",
};
const MANY = 1001;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function put(bucket, key, body, extra = {}) {
  await api.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ...extra }));
  console.log(JSON.stringify({ bucket, key, size: body.length, sha256: sha256(body) }));
}

async function seed() {
  for (const bucket of Object.values(buckets)) {
    await api.send(new CreateBucketCommand({ Bucket: bucket }));
  }
  await put(
    buckets.documents,
    "minutes/2026/annual-meeting.txt",
    Buffer.from("Minutes of the meeting.\n"),
    {
      ContentType: "text/plain; charset=utf-8",
      Metadata: { "uploaded-by": "proof" },
    },
  );
  // Larger than one chunk of the response stream.
  await put(buckets.documents, "media/recording.bin", randomBytes(3 * 1024 * 1024), {
    ContentType: "application/octet-stream",
  });
  await put(buckets.outside, "not-this-installation.txt", Buffer.from("Not under the prefix.\n"));
  const keys = Array.from({ length: MANY }, (_, n) => `item-${String(n).padStart(4, "0")}.txt`);
  for (let start = 0; start < keys.length; start += 50) {
    await Promise.all(
      keys.slice(start, start + 50).map((key) => put(buckets.many, key, Buffer.from(`${key}\n`))),
    );
  }
}

/** The call must be refused (403), and change nothing. */
async function refused(name, command) {
  try {
    await backup.send(command);
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 403) {
      console.error(`refused: ${name}`);
      return;
    }
    throw new Error(`${name}: failed, but not as refused (${error?.name ?? "unknown"}).`);
  }
  throw new Error(`${name}: the backup identity was allowed to write.`);
}

/**
 * A batch delete must be refused, as a whole (403, as SeaweedFS 4.28 answers) or key by key (a 200
 * whose every key reports AccessDenied and none is deleted, as AWS and SeaweedFS from 4.45 answer).
 */
async function refusedEachKey(name, command) {
  let output;
  try {
    output = await backup.send(command);
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 403) {
      console.error(`refused: ${name}`);
      return;
    }
    throw new Error(`${name}: failed, but not as refused (${error?.name ?? "unknown"}).`);
  }
  const asked = command.input.Delete.Objects.map((object) => object.Key).sort();
  const denied = (output.Errors ?? [])
    .filter((error) => error.Code === "AccessDenied")
    .map((error) => error.Key)
    .sort();
  if ((output.Deleted ?? []).length === 0 && JSON.stringify(denied) === JSON.stringify(asked)) {
    console.error(`refused: ${name}`);
    return;
  }
  throw new Error(`${name}: the backup identity was allowed to write.`);
}

async function refuse() {
  const key = "minutes/2026/annual-meeting.txt";
  await refused(
    "PutObject",
    new PutObjectCommand({ Bucket: buckets.documents, Key: "written-by-backup.txt", Body: "x" }),
  );
  await refused(
    "PutObject over an existing object",
    new PutObjectCommand({ Bucket: buckets.documents, Key: key, Body: "replaced" }),
  );
  await refused(
    "CopyObject",
    new CopyObjectCommand({
      Bucket: buckets.documents,
      Key: "copied-by-backup.txt",
      CopySource: `${buckets.documents}/${key}`,
    }),
  );
  await refused("DeleteObject", new DeleteObjectCommand({ Bucket: buckets.documents, Key: key }));
  await refusedEachKey(
    "DeleteObjects",
    new DeleteObjectsCommand({ Bucket: buckets.documents, Delete: { Objects: [{ Key: key }] } }),
  );
  await refused("CreateBucket", new CreateBucketCommand({ Bucket: `${prefix}-proof-new` }));
  await refused("DeleteBucket", new DeleteBucketCommand({ Bucket: buckets.empty }));
  await refused(
    "PutBucketPolicy",
    new PutBucketPolicyCommand({
      Bucket: buckets.documents,
      Policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: "*" }],
      }),
    }),
  );

  // Nothing changed: as the API's identity, the object is still there as written, the empty bucket
  // still exists, and neither the new bucket nor the new objects do.
  const object = await api.send(new GetObjectCommand({ Bucket: buckets.documents, Key: key }));
  if ((await object.Body.transformToString()) !== "Minutes of the meeting.\n") {
    throw new Error("A refused write changed an object.");
  }
  await api.send(new HeadBucketCommand({ Bucket: buckets.empty }));
  for (const absent of ["written-by-backup.txt", "copied-by-backup.txt"]) {
    try {
      await api.send(new HeadObjectCommand({ Bucket: buckets.documents, Key: absent }));
      throw new Error(`A refused write left ${absent}.`);
    } catch (error) {
      if (error?.$metadata?.httpStatusCode !== 404) throw error;
    }
  }
  const all = await api.send(new ListBucketsCommand({}));
  if ((all.Buckets ?? []).some((bucket) => bucket.Name === `${prefix}-proof-new`)) {
    throw new Error("A refused CreateBucket made a bucket.");
  }

  // The reads the export makes are allowed.
  const listed = await backup.send(new ListBucketsCommand({}));
  for (const bucket of [buckets.documents, buckets.many, buckets.empty]) {
    if (!(listed.Buckets ?? []).some((entry) => entry.Name === bucket)) {
      throw new Error(`ListBuckets, as the backup identity, does not list ${bucket}.`);
    }
  }
  const page = await backup.send(new ListObjectsV2Command({ Bucket: buckets.many }));
  if (page.IsTruncated !== true || page.NextContinuationToken === undefined) {
    throw new Error(
      `ListObjectsV2 returned all ${MANY} objects at once; the proof needs a second page.`,
    );
  }
  const read = await backup.send(new GetObjectCommand({ Bucket: buckets.documents, Key: key }));
  if ((await read.Body.transformToString()) !== "Minutes of the meeting.\n") {
    throw new Error("GetObject, as the backup identity, did not read the object.");
  }
  console.error("allowed: ListBuckets, ListObjectsV2 (paged), GetObject");
}

try {
  await (mode === "seed" ? seed() : refuse());
} catch (error) {
  console.error(error instanceof Error ? error.message : "The proof failed.");
  process.exit(1);
}
