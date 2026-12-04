/**
 * Rebuilds the bundled common-password list (ADR 0101 §4). Two steps, so a walk of the whole source
 * is done once and the size can be chosen afterwards:
 *
 *   node scripts/password-list.ts walk --work <dir> [--keep 2000000] [--parallel 48]
 *   node scripts/password-list.ts select --work <dir> --size <n> --out core/data/password-list
 *
 * `walk` fetches every one of Pwned Passwords' 1,048,576 SHA-1 ranges, validates each response, and
 * keeps the `--keep` most prevalent hashes with their counts in `<dir>`. It resumes at the first
 * chunk it hasn't finished. `--count-hashes <file>` also records the counts of the listed full
 * SHA-1 hashes, for the effectiveness measurement only; nothing from it reaches the list.
 *
 * `select` writes the list file and its manifest from a finished walk. The work directory holds
 * hashes and counts only, never a password, and is never committed.
 *
 * An update is a reviewed pull request that replaces the file and its manifest, and updates the
 * pinned digest in `core/src/password-list/password-list.ts`. It never touches an existing password.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  PasswordListBuildError,
  pwnedPasswordsSource,
  selectFromWork,
  walk,
} from "./lib/password-list-build.ts";

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      "count-hashes": { type: "string" },
      keep: { default: "2000000", type: "string" },
      out: { type: "string" },
      parallel: { default: "48", type: "string" },
      size: { type: "string" },
      work: { type: "string" },
    },
    strict: true,
  });
  if (values.work === undefined) {
    throw new PasswordListBuildError("--work <dir> is required.");
  }
  if (command === "walk") {
    mkdirSync(values.work, { recursive: true });
    const countHashes =
      values["count-hashes"] === undefined
        ? undefined
        : readFileSync(values["count-hashes"], "utf8")
            .split("\n")
            .map((line) => line.trim().toUpperCase())
            .filter((line) => /^[0-9A-F]{40}$/u.test(line));
    const summary = await walk({
      ...(countHashes === undefined ? {} : { countHashes }),
      keep: Number(values.keep),
      log: (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`),
      parallel: Number(values.parallel),
      prefixLength: 5,
      source: pwnedPasswordsSource(),
      workDirectory: values.work,
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  if (command === "select") {
    if (values.size === undefined || values.out === undefined) {
      throw new PasswordListBuildError("select needs --size <n> and --out <dir>.");
    }
    const manifest = selectFromWork(values.work, Number(values.size), values.out);
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }
  throw new PasswordListBuildError('The command is "walk" or "select".');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof PasswordListBuildError ? error.message : "The build failed."}\n`,
    );
    process.exitCode = 1;
  });
}
