// Finishes pending key destructions in a process of its own, for the encryption destruction suite
// (core/tests/encryption-destruction.integration.ts), which kills it at chosen moments.
//
// node encryption-destruction-child.mjs <runtime url> <key directory>
//
// Prints one line: how many keys it destroyed, or why it could not.
import { createValidatedPostgresClient } from "../../dist/database/index.js";
import {
  createEncryptionService,
  createLocalKeyProvider,
  ledgerFileFor,
} from "../../dist/encryption/index.js";

const [url, directory] = process.argv.slice(2);
const service = createEncryptionService({
  connect: async () => {
    const client = createValidatedPostgresClient(url);
    await client.connect();
    return client;
  },
  environment: "development",
  ledger: ledgerFileFor(directory),
  provider: createLocalKeyProvider(directory),
});
try {
  // The first use of any key finishes what is pending, before anything is read (ADR 0081 §9).
  await service.completeDestructions();
  process.stdout.write("completed\n");
} catch (error) {
  process.stdout.write(`failed:${error?.code ?? "unknown"}:${error?.reason ?? ""}\n`);
  process.exit(1);
}
