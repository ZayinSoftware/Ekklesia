// Files in an installation's object storage, for scripts/test-setup-servers.sh. Runs in the installation's
// own image, on its storage network, with the API's settings (ekklesia.env):
//
//   node setup-lab-recordings.mjs write <word> <how many>   recordings: that many, 3 MiB each, named after
//                                                           the word, and none like another
//   node setup-lab-recordings.mjs read                      says the bucket, name, size and SHA-256 of
//                                                           everything the installation keeps, one a line
//
// It prints no credential.

import { createHash, randomBytes } from "node:crypto";
import {
  CreateBucketCommand,
  GetObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const [job, word, many] = process.argv.slice(2);
const {
  S3_ACCESS_KEY: accessKeyId,
  S3_BUCKET_PREFIX: prefix,
  S3_SECRET_KEY: secretAccessKey,
} = process.env;
if (!["read", "write"].includes(job) || !prefix) {
  console.error(
    "Usage: setup-lab-recordings.mjs write <word> <how many> | read, with S3_BUCKET_PREFIX set.",
  );
  process.exit(64);
}
const storage = new S3Client({
  credentials: { accessKeyId, secretAccessKey },
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
  region: process.env.S3_REGION || "us-east-1",
});

if (job === "write") {
  const Bucket = `${prefix}-lab-recordings`;
  await storage.send(new CreateBucketCommand({ Bucket })).catch((error) => {
    // Its own, from an earlier word.
    if (error.name !== "BucketAlreadyOwnedByYou" && error.name !== "BucketAlreadyExists") {
      throw error;
    }
  });
  for (let n = 1; n <= Number(many); n += 1) {
    const Key = `services/2026/${word}-${String(n).padStart(3, "0")}.bin`;
    await storage.send(new PutObjectCommand({ Body: randomBytes(3 * 1024 * 1024), Bucket, Key }));
  }
} else {
  const { Buckets = [] } = await storage.send(new ListBucketsCommand({}));
  const own = Buckets.map(({ Name }) => Name).filter((name) => name.startsWith(`${prefix}-`));
  for (const Bucket of own.sort()) {
    const { Contents = [], IsTruncated } = await storage.send(new ListObjectsV2Command({ Bucket }));
    if (IsTruncated) {
      throw new Error("There are more files than one answer lists.");
    }
    for (const { Key } of Contents) {
      const { Body } = await storage.send(new GetObjectCommand({ Bucket, Key }));
      const bytes = await Body.transformToByteArray();
      const digest = createHash("sha256").update(bytes).digest("hex");
      console.log(`${Bucket.slice(prefix.length + 1)} ${Key} ${bytes.length} ${digest}`);
    }
  }
}
