// Runs one Dashboard mail change in a process of its own and stops at the named step, where the
// integration suite (core/tests/mail-transitions.integration.ts) kills it with SIGKILL: a crash at
// exactly that boundary, with the database connection dropped as the kernel closes it.
//
// node mail-transition-child.mjs <directory> <runtime url> <step> <request json>
import { createValidatedPostgresPool } from "../../dist/database/index.js";
import { createDashboardMailStore } from "../../dist/mail/index.js";

const [directory, url, stopAt, requestJson] = process.argv.slice(2);
const { pool } = createValidatedPostgresPool(url);
const store = createDashboardMailStore({
  directory,
  hooks: {
    at: async (step) => {
      if (step === stopAt) {
        process.stdout.write(`at:${step}\n`);
        // Held here until the suite kills this process.
        await new Promise(() => undefined);
      }
    },
  },
  pool,
});
try {
  await store.change(JSON.parse(requestJson));
  process.stdout.write("done\n");
  process.exit(0);
} catch (error) {
  process.stdout.write(`failed:${error?.code ?? "unknown"}\n`);
  process.exit(1);
}
