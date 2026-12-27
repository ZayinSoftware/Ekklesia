// TEST-ONLY: makes the module template a newer version of itself, in a throwaway copy of the checkout,
// for the installer's tests of updating a module (scripts/test-installer.sh; ADR 0143 §6, §7).
//
//   node scripts/lib/newer-example-module.mjs <version> [--with-migration]
//
// `--with-migration` adds one more migration, which changes what the module has stored: a column added,
// and every record's value rewritten. The version before could not run with it.
//
// scripts/lib/build-module-package.Dockerfile runs it, once for each newer version it is asked for.

import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const module = path.resolve(import.meta.dirname, "../../templates/module");
const [version, ...flags] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/u.test(version ?? "") || flags.some((flag) => flag !== "--with-migration")) {
  throw new Error("usage: newer-example-module.mjs <version> [--with-migration]");
}

const readJson = async (file) => JSON.parse(await readFile(path.join(module, file), "utf8"));
const writeJson = (file, value) =>
  writeFile(path.join(module, file), `${JSON.stringify(value, null, 2)}\n`);

const before = (await readJson("package.json")).version;
for (const file of [
  "ekklesia.module.json",
  "package.json",
  "src/server/index.ts",
  "src/ui/index.tsx",
  "src/display/index.tsx",
]) {
  const text = await readFile(path.join(module, file), "utf8");
  const parts = text.split(`"${before}"`);
  if (parts.length !== 2) throw new Error(`${file} does not state version ${before} exactly once`);
  await writeFile(path.join(module, file), parts.join(`"${version}"`));
}

if (flags.length > 0) {
  const journal = await readJson("drizzle/meta/_journal.json");
  const policy = await readJson("drizzle/meta/_ekklesia.json");
  const last = journal.entries.at(-1);
  const idx = last.idx + 1;
  const number = (of) => String(of).padStart(4, "0");
  const tag = `${number(idx)}_rewritten`;
  journal.entries.push({ ...last, idx, tag, when: last.when + 1 });
  policy.entries.push({ destructive: { mode: "none" }, tag });
  await writeFile(
    path.join(module, "drizzle", `${tag}.sql`),
    `ALTER TABLE "example_records" ADD COLUMN "mark" text;--> statement-breakpoint
UPDATE "example_records" SET "value" = "value" || ', rewritten';\n`,
  );
  const snapshot = await readJson(`drizzle/meta/${number(last.idx)}_snapshot.json`);
  snapshot.tables["public.example_records"].columns.mark = {
    name: "mark",
    type: "text",
    primaryKey: false,
    notNull: false,
  };
  await writeJson(`drizzle/meta/${number(idx)}_snapshot.json`, {
    ...snapshot,
    id: randomUUID(),
    prevId: snapshot.id,
  });
  await writeJson("drizzle/meta/_journal.json", journal);
  await writeJson("drizzle/meta/_ekklesia.json", policy);
}
