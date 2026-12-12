import { pathToFileURL } from "node:url";
import { readSecurityAuditAnchorFile } from "../audit/checkpoint-file.js";
import { verifySecurityAuditCheckpointSignature } from "../audit/checkpoint-format.js";
import { loadSecurityAuditPublicKey } from "../audit/signing-key.js";

/**
 * The quiesced backup's check of the checkpoint file it copied (ADR 0102 §5 step 4; review of #143),
 * and the off-host anchors uploader's of each copy it makes (ADR 0102 §14; slice S7):
 *
 * ```
 * node core/dist/cli/audit-checkpoint-file.js <file> [--key <public key file>]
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
 * With `--key`, the installation's own public key (the half `create-audit-key.sh` wrote beside its
 * signing key, PEM): the newest checkpoint must be signed by exactly that key, and its signature, which
 * covers the file's installation id, must hold under it (`refused unsigned`, `refused
 * signing-key-other`). A file another installation's key signed is then no copy of this
 * installation's audit, however valid it is. A file with no checkpoint has nothing signed to bind.
 *
 * One line on standard output: `ok <installation id> <seq> <link hash>` for the newest checkpoint,
 * `empty <installation id>` for a file that holds none, or `refused <code>`. A code is the reader's or
 * this command's, never anything of the file's content. Exit status: 0 for the first two, 1 refused,
 * 64 usage. It reads that file, and the key when given, and nothing else: no database, no
 * environment.
 */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [file, option, keyFile] = argv;
  const usable =
    file !== undefined &&
    !file.startsWith("-") &&
    (argv.length === 1 ||
      (argv.length === 3 &&
        option === "--key" &&
        keyFile !== undefined &&
        !keyFile.startsWith("-")));
  if (!usable) {
    console.error("Usage: audit-checkpoint-file <file> [--key <public key file>]");
    return 64;
  }
  const line = await checkpointFileLine(file, argv.length === 3 ? keyFile : undefined);
  console.log(line);
  return line.startsWith("refused ") ? 1 : 0;
}

async function checkpointFileLine(file: string, keyFile: string | undefined): Promise<string> {
  let own: Buffer | undefined;
  let ownKeyId: string | undefined;
  if (keyFile !== undefined) {
    try {
      const loaded = await loadSecurityAuditPublicKey(keyFile);
      own = loaded.rawPublicKey;
      ownKeyId = loaded.keyId;
    } catch {
      return "refused key-unreadable";
    }
  }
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
  if (own !== undefined) {
    if (newest.keyId === null) {
      return "refused unsigned";
    }
    if (newest.keyId !== ownKeyId) {
      return "refused signing-key-other";
    }
    if (!verifySecurityAuditCheckpointSignature(installationId, newest, own)) {
      return "refused signature-invalid";
    }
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
