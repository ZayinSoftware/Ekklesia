// Encrypts for one person again and again in a process of its own, for the encryption destruction suite
// (core/tests/encryption-destruction.integration.ts), which deletes that person meanwhile.
//
// node encryption-writing-child.mjs <runtime url> <key directory> <person>
//
// Prints `warm` once it holds the person's key and uses of it, and then, when it is refused, one line of
// JSON: when each call that was accepted began, when the refused one began, and every envelope.
import { createValidatedPostgresClient } from "../../dist/database/index.js";
import {
  createEncryptionService,
  createLocalKeyProvider,
  ledgerFileFor,
  moduleEncryptionDomain,
} from "../../dist/encryption/index.js";

const [url, directory, id] = process.argv.slice(2);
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
const domain = moduleEncryptionDomain("people", "person.contact", "personal");
const accepted = [];
const envelopes = [];
const until = Date.now() + 60_000;
while (Date.now() < until) {
  const began = Date.now();
  try {
    envelopes.push(
      await service.seal({
        domain,
        field: "text",
        recordId: id,
        scope: { kind: "subject", subject: { id, type: "person" } },
        value: "x",
      }),
    );
    accepted.push(began);
    if (accepted.length === 1) process.stdout.write("warm\n");
  } catch (error) {
    const refused = { at: began, code: error?.code ?? "unknown" };
    process.stdout.write(`${JSON.stringify({ accepted, envelopes, refused })}\n`);
    process.exit(0);
  }
}
process.stdout.write("never refused\n");
process.exit(1);
