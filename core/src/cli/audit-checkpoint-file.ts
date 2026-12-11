import { pathToFileURL } from "node:url";
import { readSecurityAuditAnchorFile } from "../audit/checkpoint-file.js";
import { verifySecurityAuditCheckpointSignature } from "../audit/checkpoint-format.js";

/**
 * The quiesced backup's check of the checkpoint file it copied (ADR 0102 §5 step 4; review of #143):
 *
 * ```
 * node core/dist/cli/audit-checkpoint-file.js <file>
 * ```
 *
 * `deploy/ekklesia-install` runs it in a throwaway container from the installation's own image, with
 * no network and a read-only root, on the copy it took once every writer had stopped. The copy is
 * read with `readSecurityAuditAnchorFile`, the reader the audit worker, Doctor and a restore's
 * verification (`audit-verify --anchors`) read every anchor file with: it opens the file without
 * following a link, takes only a regular file of at most 1 MiB, and parses it strictly. A file it
 * refuses is no evidence of the final checkpoint, however much of it still reads. The newest
 * checkpoint, when signed, must also carry a valid signature by a key the file itself holds.
 *
 * One line on standard output: `ok <installation id> <seq> <link hash>` for the newest checkpoint,
 * `empty <installation id>` for a file that holds none, or `refused <code>`. A code is the reader's or
 * this command's, never anything of the file's content. Exit status: 0 for the first two, 1 refused,
 * 64 usage. It reads that one file and nothing else: no database, no key, no environment.
 */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [file] = argv;
  if (argv.length !== 1 || file === undefined || file.startsWith("-")) {
    console.error("Usage: audit-checkpoint-file <file>");
    return 64;
  }
  const line = await checkpointFileLine(file);
  console.log(line);
  return line.startsWith("refused ") ? 1 : 0;
}

async function checkpointFileLine(file: string): Promise<string> {
  const read = await readSecurityAuditAnchorFile(file);
  if (read.status === "missing") {
    return "refused missing";
  }
  if (read.status === "unreadable") {
    return `refused ${read.code}`;
  }
  const { installationId, signingKeys, checkpoints } = read.file;
  const newest = checkpoints.at(-1);
  if (newest === undefined) {
    return `empty ${installationId}`;
  }
  if (newest.keyId !== null) {
    const key = signingKeys.find((entry) => entry.keyId === newest.keyId);
    if (key === undefined) {
      return "refused signing-key-missing";
    }
    const raw = Buffer.from(key.publicKey, "base64");
    if (!verifySecurityAuditCheckpointSignature(installationId, newest, raw)) {
      return "refused signature-invalid";
    }
  }
  return `ok ${installationId} ${newest.seq} ${newest.linkHash}`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.log("refused check-failed");
      process.exitCode = 1;
    },
  );
}
