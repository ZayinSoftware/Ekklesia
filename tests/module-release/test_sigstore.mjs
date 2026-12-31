// Tests only (`test_release.py`): signs release authorizations as `actions/attest` would, with this
// repository's test Sigstore instance (`tests/test-sigstore.ts`). Never product code, and never a real
// signature.
//
// The first line it writes is `{ "trustedRoot": ... }`, the root `gh attestation verify
// --custom-trusted-root` reads, and only the tests' copy of the verifier is given it. Then each line
// read, `{ "statement": ..., "run": ... }`, is answered with `{ "bundle": ... }`, signed for that
// workflow run, all by the one instance, so every bundle verifies against that one root.

import { createInterface } from "node:readline";
import { testSigstore } from "../test-sigstore.ts";

const sigstore = testSigstore();
process.stdout.write(`${JSON.stringify({ trustedRoot: sigstore.trustedRoot })}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue;
  const { statement, run, options } = JSON.parse(line);
  process.stdout.write(
    `${JSON.stringify({ bundle: sigstore.signStatement(statement, run, options ?? {}) })}\n`,
  );
}
