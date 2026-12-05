// Runs the fake GitHub out of process (TEST-ONLY): for a harness in another language or container.
//
//   node scripts/lib/fake-github/cli.ts [--tls-key <file> --tls-cert <file>]
//
// Prints one JSON line, `{"origins": {...}, "controlToken": "..."}`, once every host listens, then
// serves until SIGINT or SIGTERM. The harness drives it with `POST <api>/_fake/control/<method>`, a
// JSON array of the method's arguments, and `authorization: Bearer <controlToken>`.
import { readFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";
import { FakeGitHub } from "./server.ts";

const { values } = parseArgs({
  options: { "tls-key": { type: "string" }, "tls-cert": { type: "string" } },
  strict: true,
});
const key = values["tls-key"];
const cert = values["tls-cert"];
if ((key === undefined) !== (cert === undefined)) {
  process.stderr.write("fake-github: --tls-key and --tls-cert go together.\n");
  process.exit(2);
}

const github = new FakeGitHub(
  key === undefined || cert === undefined
    ? {}
    : { tls: { key: readFileSync(key), cert: readFileSync(cert) } },
);
const origins = await github.start();
process.stdout.write(`${JSON.stringify({ origins, controlToken: github.controlToken })}\n`);

const stop = () => {
  github.stop().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
