// TEST-ONLY: makes the module template a newer version of itself, in a throwaway copy of the checkout,
// for the installer's tests of changing a module (scripts/test-installer.sh; ADR 0143 §6).
//
//   node scripts/lib/newer-example-module.mjs <version> [--with-migration] [--with-work] [--does-not-start] [--alone]
//     [--readable-by-<version>]
//
// `--with-migration` adds one more migration, which changes what the module has stored: a column added,
// and every record's value rewritten. The version before could not run with it.
//
// `--with-work` makes it write its own records as it starts, and begin what must wait until the change it
// came with is decided: it replaces one stored file, deletes another, tells an outside service, and adds
// a record by itself. `--does-not-start` lets all that have a moment, and then fails the start.
//
// `--alone` makes it look around when what it says of its tables is read, and refuse to say it where
// anything of an installation is in reach: its credentials, its files, or a network.
//
// `--readable-by-<version>` says that this earlier version can go on with whatever it stores
// (`dataReadableBy`, ADR 0143 §7).
//
// scripts/lib/build-module-package.Dockerfile runs it, once for each newer version it is asked for.

import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const module = path.resolve(import.meta.dirname, "../../templates/module");
const [version, ...flags] = process.argv.slice(2);
const FLAGS = ["--with-migration", "--with-work", "--does-not-start", "--alone"];
const READABLE_BY = /^--readable-by-(\d+\.\d+\.\d+)$/u;
if (
  !/^\d+\.\d+\.\d+$/u.test(version ?? "") ||
  flags.some((flag) => !FLAGS.includes(flag) && !READABLE_BY.test(flag))
) {
  throw new Error(
    `usage: newer-example-module.mjs <version> [${FLAGS.join("] [")}] [--readable-by-<version>]`,
  );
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

const dataReadableBy = flags.flatMap((flag) => READABLE_BY.exec(flag)?.[1] ?? []);
if (dataReadableBy.length > 0) {
  await writeJson("ekklesia.module.json", {
    ...(await readJson("ekklesia.module.json")),
    dataReadableBy,
  });
}

if (flags.includes("--with-work")) {
  const manifest = await readJson("ekklesia.module.json");
  await writeJson("ekklesia.module.json", {
    ...manifest,
    storage: { buckets: [{ id: "files", protection: "internal" }] },
  });
  const file = path.join(module, "src/server/index.ts");
  const parts = (await readFile(file, "utf8")).split("  register({ accounts,");
  if (parts.length !== 2) throw new Error("the module's register hook was not found");
  const fails = flags.includes("--does-not-start")
    ? `    await new Promise((resolve) => setTimeout(resolve, 2000));
    throw new Error("This version does not start.");\n`
    : "";
  await writeFile(
    file,
    parts.join(`  async start({ services, storage, whenOpen }) {
    const run = (text: string) => services.database.query({ text, values: [] });
    await run("UPDATE example_records SET value = value || ', started'");
    const files = storage.bucket("files");
    void files.put("picture", new TextEncoder().encode("new"), { contentType: "text/plain" });
    void files.delete("leaving");
    whenOpen?.(async () => {
      await fetch("http://outside.installer.test:8080/reminders", { method: "POST" });
      await run("INSERT INTO example_records (id, value) VALUES (gen_random_uuid(), 'by itself')");
    });
${fails}  },
  register({ accounts,`),
  );
}

if (flags.includes("--alone")) {
  const file = path.join(module, "src/schema/index.ts");
  await writeFile(
    file,
    `import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
${await readFile(file, "utf8")}
const around = [
  ...Object.keys(process.env).filter((name) => /DATABASE|S3_|AUTH|SECRET|KEY/u.test(name)),
  ...["tls", "audit", "mail"].flatMap((of) => ["/run/ekklesia/" + of, "/var/lib/ekklesia/" + of]).filter((of) => existsSync(of)),
  ...Object.keys(networkInterfaces()).filter((name) => name !== "lo"),
];
if (around.length > 0) throw new Error("In reach: " + around.join(", "));
`,
  );
}

if (flags.includes("--with-migration")) {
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
