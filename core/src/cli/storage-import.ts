import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { S3Client } from "@aws-sdk/client-s3";
import { importStorage, StorageImportError, s3StorageWriter } from "../backup/storage-import.js";
import { createStorageProviderConfig, StorageConfigError } from "../storage/config.js";

/**
 * `node core/dist/cli/storage-import.js --from <directory>`: a restore's import of object storage
 * (ADR 0102 §15, step 5; core/src/backup/storage-import.ts), from the directory a backup's export
 * wrote, as the backup's files part brings it back. Run by the installer's restore, never by the API,
 * in a container that reaches object storage and nothing else, with the directory mounted read-only.
 *
 * It connects as the **restored installation's own storage identity**, the one the API uses, which
 * can write: its access key and secret key are the two lines of the file
 * `EKKLESIA_STORAGE_IMPORT_CREDENTIALS_FILE` names, so neither is ever an argument or an environment
 * variable. Where storage is, and the installation's bucket prefix, come from the API's own settings
 * (`S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_BUCKET_PREFIX`), checked by the same rules.
 * It never overwrites or removes an object. Its errors name no endpoint, key, bucket or object.
 */

export const CREDENTIALS_FILE_VARIABLE = "EKKLESIA_STORAGE_IMPORT_CREDENTIALS_FILE";
const USAGE = "Usage: storage-import --from <directory>";

class StorageImportUsageError extends Error {}

function parseArguments(argv: readonly string[]): string {
  if (argv.length !== 2 || argv[0] !== "--from" || argv[1] === undefined || argv[1] === "") {
    throw new StorageImportUsageError("--from <directory> is required, once, and nothing else.");
  }
  return resolve(argv[1]);
}

async function readCredentials(
  environment: NodeJS.ProcessEnv,
): Promise<{ accessKey: string; secretKey: string }> {
  const path = environment[CREDENTIALS_FILE_VARIABLE];
  if (path === undefined || path.trim() === "") {
    throw new StorageImportError(`${CREDENTIALS_FILE_VARIABLE} is not set.`);
  }
  let content: string;
  try {
    content = await fs.readFile(path, "utf8");
  } catch {
    throw new StorageImportError("The installation's storage credentials could not be read.");
  }
  const [accessKey = "", secretKey = "", ...rest] = content.split("\n");
  if (accessKey === "" || secretKey === "" || rest.some((line) => line !== "")) {
    throw new StorageImportError(
      "The installation's storage credentials file must hold its access key and secret key, one a line.",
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
    if (error instanceof StorageImportUsageError) {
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
      throw new StorageImportError("This installation has no object storage (S3_ENDPOINT).");
    }
    client = new S3Client({
      credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      maxAttempts: 3,
      region: config.region,
      requestHandler: { connectionTimeout: 3_000, socketTimeout: 30_000 },
    });
    const summary = await importStorage(s3StorageWriter(client), config.bucketPrefix, directory);
    console.error(
      `Imported ${summary.objects} objects (${summary.bytes} bytes) into ${summary.buckets} buckets${summary.alreadyPresent > 0 ? `; ${summary.alreadyPresent} were already in place from an earlier run` : ""}.`,
    );
    return 0;
  } catch (error) {
    console.error(
      error instanceof StorageImportError || error instanceof StorageConfigError
        ? error.message
        : "Object storage could not be written for the restore; nothing in it was overwritten or removed.",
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
