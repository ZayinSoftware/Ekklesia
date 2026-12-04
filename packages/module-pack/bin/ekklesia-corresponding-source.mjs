#!/usr/bin/env node
// Committed launcher, deliberately not generated: see ekklesia-pack-module.mjs for why. It defers to
// the compiled CLI at run time.
import { fileURLToPath } from "node:url";

const compiledCli = new URL("../dist/corresponding-source-cli.js", import.meta.url);

try {
  await import(compiledCli.href);
} catch (error) {
  if (error?.code === "ERR_MODULE_NOT_FOUND") {
    process.stderr.write(
      `@ekklesia/module-pack is not built yet (${fileURLToPath(compiledCli)}).\n` +
        "Run `pnpm build` from the repository root first.\n",
    );
    process.exitCode = 1;
  } else {
    throw error;
  }
}
