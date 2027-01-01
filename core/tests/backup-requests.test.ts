import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBackupRequests } from "../src/backup/index.js";

/**
 * The API's side of "Back up now" (ADR 0167 §13): it leaves an empty file, and reads what it was told. The
 * server's side is `deploy/ekklesia-install`'s, in tests/installer-backup-now.test.ts.
 */

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-backup-now-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
});
afterEach(() => rm(directory, { force: true, recursive: true }));

const AT = "2027-06-03T09:00:00Z";
const tell = (told: unknown) =>
  writeFile(
    path.join(directory, "told", "request"),
    typeof told === "string" ? told : `${JSON.stringify(told)}\n`,
  );

describe("asking this server for a backup now", () => {
  it("leaves a request with nothing in it, and more than one if it is asked again", async () => {
    const requests = createBackupRequests(directory);
    await requests.ask();
    await requests.ask();
    const names = await readdir(path.join(directory, "asked"));
    expect(names).toHaveLength(2);
    for (const name of names) {
      expect(name).toMatch(/^[0-9a-f]{32}$/u);
      const file = path.join(directory, "asked", name);
      expect(await readFile(file, "utf8")).toBe("");
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
  });

  it("knows whether the server listens", async () => {
    expect(await createBackupRequests(undefined).listens()).toBe(false);
    expect(await createBackupRequests("requests").listens()).toBe(false);
    const requests = createBackupRequests(directory);
    expect(await requests.listens()).toBe(false);
    await writeFile(path.join(directory, "told", "ready"), "yes\n");
    expect(await requests.listens()).toBe(true);
  });

  it("waits from the oldest request on until the server has taken it, whatever was told before", async () => {
    const requests = createBackupRequests(directory);
    expect(await requests.state()).toEqual({ state: "none" });
    await tell({ at: AT, format: 1, reason: "no-kit", state: "refused" });
    await requests.ask();
    await requests.ask();
    const [first = ""] = await readdir(path.join(directory, "asked"));
    const moment = new Date("2027-06-03T10:00:00.750Z");
    await utimes(path.join(directory, "asked", first), moment, moment);
    // The other one is of the test's own time, which is earlier or later than that.
    const now = await stat(path.join(directory, "asked", first));
    expect(now.mtime).toEqual(moment);
    for (const name of await readdir(path.join(directory, "asked"))) {
      const later = new Date("2027-06-03T11:00:00Z");
      if (name !== first) await utimes(path.join(directory, "asked", name), later, later);
    }
    expect(await requests.state()).toEqual({ since: "2027-06-03T10:00:00Z", state: "waiting" });
  });

  it("reads what the server told of it, and takes nothing else for it", async () => {
    const requests = createBackupRequests(directory);
    await tell({ at: AT, format: 1, reason: null, state: "waiting" });
    expect(await requests.state()).toEqual({ since: AT, state: "waiting" });
    for (const reason of ["elsewhere", "unfinished", "no-kit"]) {
      await tell({ at: AT, format: 1, reason, state: "refused" });
      expect(await requests.state()).toEqual({ reason, state: "refused" });
    }
    for (const told of [
      "",
      "{",
      "null",
      "[]",
      "7",
      { at: AT, format: 2, reason: null, state: "waiting" },
      { at: "just now", format: 1, reason: null, state: "waiting" },
      { at: AT, format: 1, reason: "/var/lib/ekklesia", state: "refused" },
      { at: AT, format: 1, reason: null, state: "refused" },
      { at: AT, format: 1, reason: null, state: "done" },
    ]) {
      await tell(told);
      expect(await requests.state(), JSON.stringify(told)).toEqual({ state: "none" });
    }
  });

  it("is not held up by a request that is gone the moment it looks", async () => {
    await symlink("nowhere", path.join(directory, "asked", "0".repeat(32)));
    expect(await createBackupRequests(directory).state()).toEqual({ state: "none" });
  });

  it("says nothing without a directory, and fails when it can't ask", async () => {
    expect(await createBackupRequests(undefined).state()).toEqual({ state: "none" });
    await expect(createBackupRequests(undefined).ask()).rejects.toThrow();
    await rm(path.join(directory, "asked"), { recursive: true });
    const requests = createBackupRequests(directory);
    expect(await requests.state()).toEqual({ state: "none" });
    await expect(requests.ask()).rejects.toThrow();
  });

  it("reads what the installer writes (deploy/ekklesia-install)", async () => {
    const installer = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../deploy/ekklesia-install",
    );
    const lines = (await readFile(installer, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(directory, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    const written = (words: string) =>
      execFileSync(
        "bash",
        [
          "-c",
          [
            'source "$1/installer.sh"',
            // Only root can give it to the API.
            'write_file() { cat >"$1"; }',
            'backup_request_file() { printf "%s/told/request" "$directory"; }',
            'directory="$1"',
            `tell_backup_request ${words}`,
          ].join("\n"),
          "bash",
          directory,
        ],
        { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
      );
    const requests = createBackupRequests(directory);
    written("waiting");
    expect(await requests.state()).toEqual({
      since: expect.stringMatching(/^\d{4}-.*Z$/u),
      state: "waiting",
    });
    // Every reason the installer gives is one that the Dashboard has words for.
    const given = [...lines.join("\n").matchAll(/tell_backup_request refused ([a-z-]+)/gu)];
    const reasons = [...new Set(given.map(([, reason]) => reason))].sort();
    expect(reasons).toEqual(["elsewhere", "no-kit", "unfinished"]);
    for (const reason of reasons) {
      written(`refused ${reason}`);
      expect(await requests.state()).toEqual({ reason, state: "refused" });
    }
  });
});
