import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch, repositoryRoot } from "./backup-test-support.js";

/**
 * The secret that the passwords of modules' database logins are derived from (ADR 0153 §2 and §6), as
 * `ekklesia-install` keeps it: made with every other credential, and made for an installation that has
 * none, which every other lost credential is refused for. What a change of modules does with the logins
 * is in tests/installer-modules.test.ts, what `rotate` does with the secret in
 * tests/installer-rotate.test.ts, and what provisioning makes of it in
 * core/tests/module-logins.integration.ts.
 */

const execFileAsync = promisify(execFile);
afterAll(removeScratch);

const NONE = { answers: {} };
const SECRET = /^EKKLESIA_MODULE_DATABASE_SECRET=([0-9a-f]{64})$/mu;
const ACT = 'scripts_directory="$checkout/deploy/scripts"\nact_secrets';

/** An installation whose credentials were committed before there was such a secret. */
async function committed(): Promise<Installation> {
  const installation = await Installation.create();
  const at = (file: string): string => path.join(installation.work, file);
  await mkdir(at("etc/env"), { recursive: true });
  await mkdir(at("state/steps"), { recursive: true });
  for (const file of ["ekklesia", "audit", "backup", "migrations", "postgres", "object-storage"]) {
    await writeFile(at(`etc/env/${file}.env`), `# ${file}.env, as the install wrote it\n`);
  }
  for (const step of ["secrets", "provision", "migrations"]) {
    await writeFile(at(`state/steps/${step}`), "inputs=sha256:before\n");
  }
  await writeFile(at("state/steps/secrets.committed"), "staging=sha256:before\n");
  return installation;
}

async function files(installation: Installation, directory: string): Promise<Map<string, string>> {
  const read = new Map<string, string>();
  for (const file of (await readdir(path.join(installation.work, directory))).sort()) {
    read.set(file, (await installation.read(`${directory}/${file}`)) ?? "");
  }
  return read;
}

describe("the secret of modules' database logins", () => {
  it("is one of the secrets gen-secrets.sh makes, new each time, for a file of its own", async () => {
    const script = path.join(repositoryRoot, "deploy", "scripts", "gen-secrets.sh");
    const [first = "", second = ""] = (
      await Promise.all([execFileAsync("sh", [script]), execFileAsync("sh", [script])])
    ).map(({ stdout }) => stdout);
    const made = SECRET.exec(first)?.[1];
    expect(made).toBeDefined();
    expect(SECRET.exec(second)?.[1]).not.toBe(made);
    // The nearest file named above the line.
    const above = first.slice(0, first.indexOf("EKKLESIA_MODULE_DATABASE_SECRET="));
    expect([...above.matchAll(/^# ([a-z-]+\.env)/gmu)].at(-1)?.[1]).toBe("module-database.env");
    // No other value holds it.
    expect(first.split(made ?? "")).toHaveLength(2);
  });

  it("is made for an installation from before it, and provisioning then runs again", async () => {
    const installation = await committed();
    const before = await files(installation, "etc/env");
    const result = await installation.run(ACT, NONE);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("The secret for modules' database logins is made");
    const after = await files(installation, "etc/env");
    const made = after.get("module-database.env") ?? "";
    expect(made).toMatch(SECRET);
    expect(result.output).not.toContain(SECRET.exec(made)?.[1]);
    // The rest of the file is the example's, and no other credential is touched.
    expect(made.replace(SECRET, "EKKLESIA_MODULE_DATABASE_SECRET=")).toBe(
      await readFile(
        path.join(repositoryRoot, "deploy", "env", "module-database.env.example"),
        "utf8",
      ),
    );
    const mode = (await stat(path.join(installation.work, "etc/env/module-database.env"))).mode;
    expect(mode & 0o777).toBe(0o600);
    after.delete("module-database.env");
    expect(after).toEqual(before);
    // Only provisioning is no longer done.
    expect([...(await files(installation, "state/steps")).keys()]).toEqual([
      "migrations",
      "secrets",
      "secrets.committed",
    ]);

    // Made once.
    await writeFile(path.join(installation.work, "state/steps/provision"), "inputs=sha256:x\n");
    const again = await installation.run(ACT, NONE);
    expect(again.code, again.output).toBe(0);
    expect(again.output).toBe("");
    expect(await installation.read("etc/env/module-database.env")).toBe(made);
    expect(await installation.exists("state/steps/provision")).toBe(true);
  });

  it("is made again when the file holds none, and is missed until then", async () => {
    const installation = await committed();
    const verify = 'stat() { printf "root 700"; }\nverify_secrets';
    for (const content of [undefined, "", "EKKLESIA_MODULE_DATABASE_SECRET=\n"]) {
      const file = path.join(installation.work, "etc/env/module-database.env");
      await rm(file, { force: true });
      if (content !== undefined) await writeFile(file, content);
      const missed = await installation.run(verify, NONE);
      expect(missed.code, missed.output).toBe(1);
      expect(missed.output).toContain("module-database.env is missing, or holds no secret");
      expect(missed.output).toContain("It is made again");
      const made = await installation.run(ACT, NONE);
      expect(made.code, made.output).toBe(0);
      expect(await installation.read("etc/env/module-database.env")).toMatch(SECRET);
      // What is missed next is another file, whose loss is final.
      expect((await installation.run(verify, NONE)).output).toContain(
        "It is not generated again: restore it",
      );
    }
  });

  it("has provisioning run again even when the run is killed before the file is there", async () => {
    const installation = await committed();
    const killed = await installation.run(
      `write_file() { [[ "$1" != */module-database.env ]] || kill -KILL $$; }\n${ACT}`,
      NONE,
    );
    expect(killed.code).toBeNull();
    expect(await installation.exists("etc/env/module-database.env")).toBe(false);
    expect(await installation.exists("state/steps/provision")).toBe(false);
    const finished = await installation.run(ACT, NONE);
    expect(finished.code, finished.output).toBe(0);
    expect(await installation.read("etc/env/module-database.env")).toMatch(SECRET);
  });

  it("is never made for credentials that are gone", async () => {
    const installation = await committed();
    await rm(path.join(installation.work, "etc/env"), { recursive: true });
    const result = await installation.run(ACT, NONE);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("Committed credentials are never generated again");
    expect(await installation.exists("etc/env")).toBe(false);
  });
});
