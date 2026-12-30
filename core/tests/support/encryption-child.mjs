// Seals values in a process of its own, for the encryption integration suite
// (core/tests/encryption-keys.integration.ts): several of these encrypt in one domain at once, and
// one is killed while it still holds reserved uses.
//
// node encryption-child.mjs <runtime url> <key directory> <record prefix> <count> <limits json> [hold]
//
// Prints one line, the envelopes as JSON. With `hold` it then waits to be killed.
import { createValidatedPostgresClient } from "../../dist/database/index.js";
import {
  coreEncryptionDomain,
  createEncryptionService,
  createLocalKeyProvider,
  ledgerFileFor,
} from "../../dist/encryption/index.js";

const [url, directory, prefix, count, limitsJson, hold] = process.argv.slice(2);
const service = createEncryptionService({
  connect: async () => {
    const client = createValidatedPostgresClient(url);
    await client.connect();
    return client;
  },
  environment: "development",
  ledger: ledgerFileFor(directory),
  limits: JSON.parse(limitsJson),
  provider: createLocalKeyProvider(directory),
});
const domain = coreEncryptionDomain("rotation", "sensitive");
try {
  const sealed = await Promise.all(
    Array.from({ length: Number(count) }, async (_, index) => {
      const recordId = `${prefix}-${index}`;
      return [
        recordId,
        await service.seal({ domain, field: "note", recordId, value: `value ${recordId}` }),
      ];
    }),
  );
  process.stdout.write(`${JSON.stringify(sealed)}\n`);
} catch (error) {
  process.stdout.write(`failed:${error?.code ?? "unknown"}:${error?.reason ?? ""}\n`);
  process.exit(1);
}
if (hold === "hold") {
  await new Promise(() => setInterval(() => undefined, 1_000));
}
