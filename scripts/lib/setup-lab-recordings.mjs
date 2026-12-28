// Recordings in an installation's object storage, for scripts/test-setup-servers.sh (`upgrade`). Runs in
// the installation's own image, on its storage network, with the API's settings (ekklesia.env):
//
//   node setup-lab-recordings.mjs write <how many>   that many, 3 MiB each, none like another
//   node setup-lab-recordings.mjs read               says each one's name, size and SHA-256, one a line
//
// It prints no credential.

import { createHash, randomBytes } from "node:crypto";
import {
  CreateBucketCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const [job, many] = process.argv.slice(2);
const {
  S3_ACCESS_KEY: accessKeyId,
  S3_BUCKET_PREFIX: prefix,
  S3_SECRET_KEY: secretAccessKey,
} = process.env;
if (!["read", "write"].includes(job) || !prefix) {
  console.error(
    "Usage: setup-lab-recordings.mjs write <how many> | read, with S3_BUCKET_PREFIX set.",
  );
  process.exit(64);
}
const storage = new S3Client({
  credentials: { accessKeyId, secretAccessKey },
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
  region: process.env.S3_REGION || "us-east-1",
});
const Bucket = `${prefix}-lab-recordings`;

if (job === "write") {
  await storage.send(new CreateBucketCommand({ Bucket }));
  for (let n = 1; n <= Number(many); n += 1) {
    const Key = `services/2026/sunday-${String(n).padStart(3, "0")}.bin`;
    await storage.send(new PutObjectCommand({ Body: randomBytes(3 * 1024 * 1024), Bucket, Key }));
  }
} else {
  const { Contents = [], IsTruncated } = await storage.send(new ListObjectsV2Command({ Bucket }));
  if (IsTruncated) {
    throw new Error("There are more recordings than one answer lists.");
  }
  for (const { Key } of Contents) {
    const { Body } = await storage.send(new GetObjectCommand({ Bucket, Key }));
    const bytes = await Body.transformToByteArray();
    console.log(`${Key} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`);
  }
}
