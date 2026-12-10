import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { S3Client } from "@aws-sdk/client-s3";
import { exportStorage, StorageExportError, s3StorageReader } from "../backup/storage-export.js";
import { createStorageProviderConfig, StorageConfigError } from "../storage/config.js";

/**
 * `node core/dist/cli/storage-export.js --to <directory>`: the backup job's copy of object storage
 * (ADR 0102 §11, item 2; core/src/backup/storage-export.ts). Run by the installer's backup job, never
 * by the API, in a container that reaches object storage and nothing else.
 *
 * It connects as the **backup's storage identity**, never the API's: its access key and secret key
 * are the two lines of the file `EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE` names, so neither is ever
 * an argument or an environment variable. Where storage is, and the installation's bucket prefix, come
 * from the API's own settings (`S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_BUCKET_PREFIX`),
 * checked by the same rules: production storage must be https. Its errors name no endpoint, key,
 * bucket or object.
 */

export const CREDENTIALS_FILE_VARIABLE = "EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE";
const USAGE = "Usage: storage-export --to <directory>";

class StorageExportUsageError extends Error {}

function parseArguments(argv: readonly string[]): string {
  if (argv.length !== 2 || argv[0] !== "--to" || argv[1] === undefined || argv[1] === "") {
    throw new StorageExportUsageError("--to <directory> is required, once, and nothing else.");
  }
  return resolve(argv[1]);
}

async function readCredentials(
  environment: NodeJS.ProcessEnv,
): Promise<{ accessKey: string; secretKey: string }> {
  const path = environment[CREDENTIALS_FILE_VARIABLE];
  if (path === undefined || path.trim() === "") {
    throw new StorageExportError(`${CREDENTIALS_FILE_VARIABLE} is not set.`);
  }
  let content: string;
  try {
    content = await fs.readFile(path, "utf8");
  } catch {
    throw new StorageExportError("The backup's storage credentials could not be read.");
  }
  const [accessKey = "", secretKey = "", ...rest] = content.split("\n");
  if (accessKey === "" || secretKey === "" || rest.some((line) => line !== "")) {
    throw new StorageExportError(
      "The backup's storage credentials file must hold its access key and secret key, one a line.",
    );
  }
  return { accessKey, secretKey };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let directory: string;
  try {
    directory = parseArguments(argv);
  } catch (error) {
    if (error instanceof StorageExportUsageError) {
      console.error(error.message);
      console.error(USAGE);
      return 64;
    }
    throw error;
  }
  let client: S3Client | undefined;
  try {
    const credentials = await readCredentials(environment);
    const config = createStorageProviderConfig({
      ...credentials,
      bucketPrefix: environment.S3_BUCKET_PREFIX,
      endpoint: environment.S3_ENDPOINT,
      forcePathStyle: environment.S3_FORCE_PATH_STYLE,
      region: environment.S3_REGION,
    });
    if (config === undefined) {
      throw new StorageExportError("This installation has no object storage (S3_ENDPOINT).");
    }
    client = new S3Client({
      credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      maxAttempts: 3,
      region: config.region,
      requestHandler: { connectionTimeout: 3_000, socketTimeout: 30_000 },
    });
    const summary = await exportStorage(s3StorageReader(client), config.bucketPrefix, directory);
    console.error(
      `Exported ${summary.objects} objects (${summary.bytes} bytes) from ${summary.buckets} buckets.`,
    );
    return 0;
  } catch (error) {
    console.error(
      error instanceof StorageExportError || error instanceof StorageConfigError
        ? error.message
        : "Object storage could not be read for the backup.",
    );
    return 1;
  } finally {
    client?.destroy();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}
