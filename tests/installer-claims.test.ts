import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
  SHARE,
} from "./backup-test-support.js";

/**
 * Who is in charge (ADR 0136 §1, §2, §4): the claims two servers of one installation write on one
 * backup share, here one directory that both have at their mount point. What a claim is and which
 * counts; that two servers that claim at once never both succeed; what the minute's tick does while
 * this server is in charge, while another is, and while the share is away; the gate `api` and `audit`
 * wait at; and a takeover, which claims before it leaves isolation. The share's own rules, on a real
 * SMB server, are scripts/test-backup-share-host.sh's.
 */

const execFileAsync = promisify(execFile);
const shares: string[] = [];
afterAll(async () => {
  await removeScratch();
  await Promise.all(shares.map((share) => rm(share, { recursive: true, force: true })));
});

const CLAIMS = `ekklesia-claims/${INSTALLATION}`;
const BOOT = "5d0f1c6e-0000-4000-8000-000000000001";

/** Two servers, each with its own machine and state, and one share. */
async function servers(): Promise<{ old: Server; new: Server; share: string }> {
  const share = await mkdtemp(path.join(tmpdir(), "ekklesia-share-"));
  shares.push(share);
  return { old: await Server.on(share, "old"), new: await Server.on(share, "new"), share };
}

class Server {
  private constructor(
    readonly installation: Installation,
    readonly name: string,
    readonly share: string,
  ) {}

  static async on(share: string, name: string): Promise<Server> {
    const installation = await Installation.create();
    await installation.recordDestination();
    const point = path.join(installation.work, "state-root", ".backup", "main");
    await rm(point, { recursive: true });
    await symlink(share, point);
    await writeFile(path.join(installation.work, "boot-id"), `${BOOT}\n`);
    await writeFile(path.join(installation.work, "uptime"), "20.00 10.00\n");
    return new Server(installation, name, share);
  }

  run(script: string, answers?: Record<string, string>) {
    return this.installation.run(
      [
        `host_identity() { printf 'sha256:%s' ${this.name}; }; uname() { echo ${this.name}-server; }`,
        'boot_id_file="$WORK/boot-id"; uptime_file="$WORK/uptime"',
        "without_lock() { :; }",
        script,
      ].join("\n"),
      answers === undefined ? {} : { answers },
    );
  }

  /** The first claim, or the next one, whatever there is. */
  async claim(state = "in-charge", reason = "backups", at?: string): Promise<void> {
    const result = await this.run(
      `${at ? `now_moment() { echo ${at}; }; ` : ""}claims_root="$(backup_mount_point)"; claims_read; claims_make ${state} ${reason} && claims_alive`,
    );
    expect(result.code, result.output).toBe(0);
  }

  /** The other server's key, as a restore brings it. */
  async keyFrom(other: Server): Promise<void> {
    await writeFile(
      path.join(this.installation.work, "etc", "claims.key"),
      (await other.installation.read("etc/claims.key")) ?? "",
    );
  }

  async state(key: string): Promise<string | undefined> {
    return new RegExp(`^${key}=(.*)$`, "mu").exec(
      (await this.installation.read("state/claims")) ?? "",
    )?.[1];
  }

  async id(): Promise<string> {
    return (await this.run("claims_server")).output.trim();
  }
}

async function claimFiles(share: string): Promise<string[]> {
  return (await readdir(path.join(share, CLAIMS)).catch(() => [])).filter((name) =>
    name.endsWith(".claim"),
  );
}

function field(content: string, key: string): string | undefined {
  return new RegExp(`^${key}=(.*)$`, "mu").exec(content)?.[1];
}

/** An old server in charge, and a new one with its key. */
async function moved(): Promise<{ old: Server; new: Server; share: string }> {
  const both = await servers();
  const first = await both.old.run("claims_first");
  expect(first.code, first.output).toBe(0);
  await both.new.keyFrom(both.old);
  return both;
}

describe("a claim", () => {
  it("is made once with the installation's key, says who and since when, and is authenticated", async () => {
    const { old, share } = await servers();
    const first = await old.run("claims_first");
    expect(first.code, first.output).toBe(0);
    expect(await old.installation.mode("etc/claims.key")).toBe("600");
    expect(await old.installation.read("etc/claims.key")).toMatch(/^[0-9a-f]{64}\n$/u);
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
    const claim = await readFile(path.join(share, CLAIMS, "00000001.claim"), "utf8");
    expect(claim).toMatch(
      new RegExp(
        `^format=ekklesia-claim-1\\ninstallation=${INSTALLATION}\\nnumber=1\\nstate=in-charge\\nserver=[0-9a-f]{32}\\nname=old-server\\nat=\\S+Z\\nreason=backups\\nrun=-\\nprevious=-\\nmac=[0-9a-f]{64}\\n$`,
        "u",
      ),
    );
    expect(field(claim, "server")).toBe(await old.id());
    // No secret on the share: neither the key nor this server's own number.
    expect(claim).not.toContain(((await old.installation.read("etc/claims.key")) ?? "x").trim());
    expect(claim).not.toContain(
      ((await old.installation.read("state/claims-server")) ?? "x").trim(),
    );
    // A later run changes nothing, and its sign of life is there.
    expect((await old.run("claims_first")).code).toBe(0);
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
    expect(await readdir(path.join(share, CLAIMS))).toContain(`${await old.id()}.alive`);
    expect(await old.state("result")).toBe("here");
  });

  it("follows the one before by its digest, and the highest counts", async () => {
    const { old, new: next, share } = await moved();
    await next.claim("in-charge", "restore");
    const [first, second] = await Promise.all(
      ["00000001.claim", "00000002.claim"].map((name) =>
        execFileAsync("sha256sum", [path.join(share, CLAIMS, name)]).then(async ({ stdout }) => ({
          digest: stdout.slice(0, 64),
          content: await readFile(path.join(share, CLAIMS, name), "utf8"),
        })),
      ),
    );
    expect(field(second?.content ?? "", "previous")).toBe(`sha256:${first?.digest}`);
    const read = await old.run(
      'answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict ${claim[number]} ${claim[name]}"',
    );
    expect(read.output).toBe("elsewhere 2 new-server\n");
  });

  it("counts only when it is this installation's, whole and under its own number", async () => {
    const { old, new: next, share } = await moved();
    const verdict = async () =>
      (
        await old.run(
          'answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict ${claim[number]} $claim_highest $claim_unchecked"',
        )
      ).output.trim();
    // Another key's: a server that never had this installation's.
    await writeFile(path.join(next.installation.work, "etc", "claims.key"), `${"ab".repeat(32)}\n`);
    const foreign = await next.run(
      'claims_root="$(backup_mount_point)"; claims_read; claim_highest=1; claims_make in-charge restore || true',
    );
    expect(foreign.code, foreign.output).toBe(0);
    expect(await claimFiles(share)).toContain("00000002.claim");
    expect(await verdict()).toBe("here 1 2 1");
    expect((await old.run("status_claims")).output).toContain(
      "a newer claim on the backup share can't be read, so another server may be in charge. When none is, run the installer again with --old-server-off",
    );
    // A copy of a genuine one under a higher number, one changed, an empty one, and one cut short; one
    // whose claim is gone; and one that was given up, whatever it says.
    const genuine = await readFile(path.join(share, CLAIMS, "00000001.claim"), "utf8");
    const counts = async (name: string, content: string) => {
      await writeFile(path.join(share, CLAIMS, `${name}.claim`), content);
      await writeFile(path.join(share, CLAIMS, `${name}.outcome`), "");
    };
    await counts("00000003", genuine);
    await counts(
      "00000004",
      genuine.replace("state=in-charge", "state=released").replace("number=1", "number=4"),
    );
    await counts("00000005", "");
    await counts("00000006", genuine.slice(0, 120));
    await counts("7", genuine);
    await writeFile(path.join(share, CLAIMS, "00000007.outcome"), "");
    await writeFile(path.join(share, CLAIMS, "00000008.claim"), genuine);
    await mkdir(path.join(share, CLAIMS, "00000008.outcome"));
    expect(await verdict()).toBe("here 1 8 6");
    // It goes on by the one it has, and makes one above them only when a person knows that no other runs.
    expect((await old.run("claims_first")).code).toBe(0);
    expect(await verdict()).toBe("here 1 8 6");
    expect((await old.run("claims_old_off=1; claims_first")).code).toBe(0);
    expect(await verdict()).toBe("here 9 9 0");
  });

  it("leaves a server in charge that ran all along when its own can't be read any more", async () => {
    const { old, new: next, share } = await moved();
    // It moved away and back: the claim before this server's own is another one's.
    await next.claim("in-charge", "restore");
    await old.claim("in-charge", "move-back");
    expect((await old.run(TICK)).code).toBe(0);
    expect(await old.state("claim-number")).toBe("3");
    const own = path.join(share, CLAIMS, "00000003.claim");
    const whole = await readFile(own, "utf8");
    await writeFile(own, whole.slice(0, 120));
    const verdict = `answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict \${claim[name]-}"`;
    for (let look = 0; look < 2; look += 1) {
      const tick = await old.run(TICK);
      expect(tick.code, tick.output).toBe(0);
      expect(await old.installation.lines("calls")).toEqual([]);
      expect(await old.installation.exists("etc/fenced")).toBe(false);
      expect((await old.run(verdict)).output).toBe("damaged old-server\n");
      expect(await old.state("claim-number")).toBe("3");
    }
    // Also after a time in which the share was away.
    const away = 'timeout() { [[ "$*" != *"find ."* ]] || return 124; command timeout "$@"; }; ';
    expect((await old.run(`${away}${verdict}`)).output).toContain("unread");
    expect((await old.run(verdict)).output).toBe("damaged old-server\n");
    const status = (await old.run("status_claims")).output;
    expect(status).toMatch(/^In charge: {5}this server, since \S+Z$/mu);
    expect(status).toContain("a newer claim on the backup share can't be read");
    // It goes on, an installer's run too, and nothing starts or lets go by a claim that nobody can read.
    expect((await old.run('refuse_claimed_elsewhere "x"; claims_first')).code).toBe(0);
    expect((await claimFiles(share)).length).toBe(3);
    expect(
      (await old.run('claims_root="$(backup_mount_point)"; claims_read; claims_held')).code,
    ).toBe(1);
    // A person who knows that no other one runs has it claim above, unless one still shows that it does.
    const wrong = await old.run("claims_old_off=1; claims_first");
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain("another server still gives signs of life on the backup share");
    expect((await claimFiles(share)).length).toBe(3);
    const past = new Date(Date.now() - 200_000);
    await utimes(path.join(share, CLAIMS, `${await next.id()}.alive`), past, past);
    // Nor when the share doesn't say it, at once or in the middle, or takes nothing: that isn't "none".
    const scan = '[[ "$*" == *"*.alive"* ]]';
    const failing = async (program: string, when: string) => {
      const file = path.join(old.installation.work, "bin", program);
      await writeFile(
        file,
        `#!/bin/bash\n[[ "$*" != ${when} ]] || exit 1\nexec /usr/bin/${program} "$@"\n`,
      );
      await chmod(file, 0o755);
      return file;
    };
    const unsaid = async (fault = "") => {
      const result = await old.run(`${fault}\nclaims_old_off=1; claims_first`);
      expect(result.code, `${fault}\n${result.output}`).toBe(1);
      expect(result.output).toContain(
        "the backup share did not say whether another server still gives signs of life",
      );
      expect((await claimFiles(share)).length).toBe(3);
    };
    await unsaid(`timeout() { ! ${scan} || return 124; command timeout "$@"; }`);
    await unsaid(
      `timeout() { ! ${scan} || { command timeout "$@" | sed -n 1p; return 0; }; command timeout "$@"; }`,
    );
    for (const [program, when] of [
      ["find", '*"*.alive"*'],
      ["mkdir", '*"/.clock-"*'],
    ] as const) {
      const file = await failing(program, when);
      await unsaid();
      await rm(file);
    }
    const sure = await old.run("claims_old_off=1; claims_first");
    expect(sure.code, sure.output).toBe(0);
    expect((await old.run(verdict)).output).toBe("here old-server\n");
    expect(await old.state("claim-number")).toBe("4");
  });

  it("leaves it in charge too when its newest claim is gone from the share, and stops for one from after it", async () => {
    const { old, new: next, share } = await moved();
    await next.claim("in-charge", "restore");
    await old.claim("in-charge", "move-back");
    expect((await old.run(TICK)).code).toBe(0);
    for (const file of ["claim", "outcome"]) {
      await rm(path.join(share, CLAIMS, `00000003.${file}`));
    }
    const verdict = `answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict \${claim[number]} \${claim[name]}"`;
    // What is left is the other's, from before. It ended, and gives no sign of life.
    const past = new Date(Date.now() - 200_000);
    const alive = path.join(share, CLAIMS, `${await next.id()}.alive`);
    await utimes(alive, past, past);
    for (let look = 0; look < 2; look += 1) {
      const tick = await old.run(TICK);
      expect(tick.code, tick.output).toBe(0);
      expect(await old.installation.lines("calls")).toEqual([]);
      expect(await old.installation.exists("etc/fenced")).toBe(false);
      expect((await old.run(verdict)).output).toBe("damaged 3 old-server\n");
    }
    const status = (await old.run("status_claims")).output;
    expect(status).toMatch(/^In charge: {5}this server, since \S+Z$/mu);
    expect(status).toContain("claims are missing on the backup share");
    // Nothing new begins by it, until a person knows that no other one runs. That claim is above the lost one.
    const held = 'claims_root="$(backup_mount_point)"; claims_read; claims_held';
    expect((await old.run(held)).code).toBe(1);
    expect((await old.run("claims_first")).code).toBe(0);
    expect((await claimFiles(share)).length).toBe(2);
    expect((await old.run(`${held} || claims_old_off=1 claims_first`)).code).toBe(0);
    expect((await old.run(verdict)).output).toBe("here 4 old-server\n");
    expect(await claimFiles(share)).toContain("00000004.claim");
    // With all of them gone it is the same.
    const claims = path.join(share, CLAIMS);
    await rename(claims, `${claims}-kept`);
    expect((await old.run(verdict)).output).toBe("damaged 4 old-server\n");
    await rm(claims, { force: true, recursive: true });
    await rename(`${claims}-kept`, claims);
    expect((await old.run(verdict)).output).toBe("here 4 old-server\n");

    // Another server that took over since, from a share that had lost it, has the lower number. What it wrote
    // wasn't there beside this server's, so it is the later one, whatever its clock says: never two.
    const lose = async (number: number) => {
      for (const file of ["claim", "outcome"])
        await rm(path.join(share, CLAIMS, `0000000${number}.${file}`), { force: true });
    };
    await lose(4);
    expect((await old.run(verdict)).output).toBe("damaged 4 old-server\n");
    const kept = (await old.installation.read("state/claims")) ?? "";
    for (const [lost, number, at] of [
      [[], 3, "2020-01-01T00:00:00Z"],
      [[3], 3, "2099-01-01T00:00:00Z"],
      // In the place of one that was there: the share lost that one too.
      [[3, 2], 2, "2020-01-01T00:00:00Z"],
      [[2, 1], 1, "2020-01-01T00:00:00Z"],
    ] as const) {
      for (const one of lost) await lose(one);
      // It is a new one, which remembers nothing, and it has given no sign of life lately.
      await rm(path.join(next.installation.work, "state/claims"));
      await next.claim("in-charge", "restore", at);
      await utimes(alive, past, past);
      expect((await old.run(verdict)).output).toBe(`elsewhere ${number} new-server\n`);
      expect((await old.run(verdict)).output).toBe(`elsewhere ${number} new-server\n`);
      await writeFile(path.join(old.installation.work, "state/claims"), kept);
    }
  });

  it("gives way to no server from before it, whose claim is the newest that is left", async () => {
    const { old: first, new: running, share } = await moved();
    const verdict = `answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict \${claim[number]} \${claim[name]}"`;
    const alive = path.join(share, CLAIMS, `${await first.id()}.alive`);
    // That one's clock is years ahead. It was told, and stopped, a moment ago.
    await first.claim("in-charge", "backups", "2099-01-01T00:00:00Z");
    const signed = await readFile(alive, "utf8");
    await running.claim("in-charge", "restore");
    expect((await running.run(TICK)).code).toBe(0);
    expect((await first.run(TICK)).code).toBe(0);
    expect(await readFile(path.join(share, CLAIMS, `${await first.id()}.stopped`), "utf8")).toMatch(
      /^claim=3$/mu,
    );
    const goesOn = async (number = 3) => {
      const tick = await running.run(TICK);
      expect(tick.code, tick.output).toBe(0);
      expect((await running.run(verdict)).output).toBe(`damaged ${number} new-server\n`);
      expect(await running.installation.lines("calls")).toEqual([]);
      expect(await running.installation.exists("etc/fenced")).toBe(false);
    };
    for (const file of ["claim", "outcome"]) await rm(path.join(share, CLAIMS, `00000003.${file}`));
    // Its last sign of life is still young, or it even gives new ones.
    await writeFile(alive, signed);
    await goesOn();
    await writeFile(alive, "2099-01-01T00:05:00Z\n");
    await goesOn();
    // The same for one from longer ago.
    for (const file of ["claim", "outcome"]) await rm(path.join(share, CLAIMS, `00000002.${file}`));
    await goesOn();
    // A person has to say that no other one runs, and that is believed only once the share shows none.
    const sure = "claims_old_off=1; claims_first";
    expect((await running.run(sure)).output).toContain(
      "another server still gives signs of life on the backup share",
    );
    const past = new Date(Date.now() - 200_000);
    await utimes(alive, past, past);
    const again = await running.run(sure);
    expect(again.code, again.output).toBe(0);
    expect((await running.run(verdict)).output).toBe("here 4 new-server\n");
  });

  /** Both files of a claim, away from the share, or there again. */
  const pairs = (share: string) => {
    const there = path.join(share, CLAIMS);
    const move = async (from: string, to: string, numbers: number[]) => {
      await mkdir(to, { recursive: true });
      for (const number of numbers)
        for (const one of ["claim", "outcome"])
          await rename(
            path.join(from, `0000000${number}.${one}`),
            path.join(to, `0000000${number}.${one}`),
          );
    };
    return {
      lose: (...numbers: number[]) => move(there, `${there}-lost`, numbers),
      back: (...numbers: number[]) => move(`${there}-lost`, there, numbers),
    };
  };
  const VERDICT = `answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict \${claim[number]} \${claim[name]}"`;

  it("gives way to no claim that was gone already when it made its own, and is there again", async () => {
    const { old, new: next, share } = await moved();
    await old.claim("in-charge", "backups");
    await old.claim("in-charge", "backups");
    const { lose, back } = pairs(share);
    // The share had lost the second one. What took over since knows only that a number is missing.
    await lose(2);
    await next.claim("in-charge", "restore");
    expect((await next.run(VERDICT)).output).toBe("here 4 new-server\n");
    expect(await next.state("known")).toMatch(
      /^4:1-sha256:[0-9a-f]{64},3-sha256:[0-9a-f]{64},4-sha256:[0-9a-f]{64}$/u,
    );
    // An older copy of the share is put back, which had it.
    await lose(3, 4);
    await back(2);
    for (let look = 0; look < 2; look += 1) {
      const tick = await next.run(TICK);
      expect(tick.code, tick.output).toBe(0);
      expect(await next.installation.lines("calls")).toEqual([]);
      expect(await next.installation.exists("etc/fenced")).toBe(false);
      expect((await next.run(VERDICT)).output).toBe("damaged 4 new-server\n");
    }
    expect((await next.run("status_claims")).output).toContain(
      "claims are missing on the backup share",
    );
    // Nor can it tell of one that was made since: a person has to say who runs.
    await lose(2);
    await rm(path.join(old.installation.work, "state/claims"));
    await old.claim("in-charge", "restore");
    expect((await next.run(VERDICT)).output).toBe("damaged 4 new-server\n");

    // Beside its own claim it was there before, so then nothing is missing any more.
    await rm(path.join(share, CLAIMS, "00000002.claim"));
    await rm(path.join(share, CLAIMS, "00000002.outcome"));
    await back(2, 3, 4);
    expect((await next.run(VERDICT)).output).toBe("here 4 new-server\n");
    expect(await next.state("known")).toMatch(
      /^4:1-sha256:.{64},2-sha256:.{64},3-sha256:.{64},4-/u,
    );
    await lose(3, 4);
    expect((await next.run(VERDICT)).output).toBe("damaged 4 new-server\n");
    await lose(2);
    await rm(path.join(old.installation.work, "state/claims"));
    await old.claim("in-charge", "restore");
    expect((await next.run(VERDICT)).output).toBe("elsewhere 2 old-server\n");
  });

  it("knows a claim that it can't read or check now as little as one that is gone", async () => {
    const { old, new: next, share } = await moved();
    await old.claim("in-charge", "backups");
    const second = path.join(share, CLAIMS, "00000002.claim");
    const whole = await readFile(second);
    await writeFile(second, "half of it");
    await next.run(
      'claims_root="$(backup_mount_point)"; claims_read; claims_make in-charge restore',
    );
    expect((await next.run(VERDICT)).output).toBe("here 3 new-server\n");
    expect(await next.state("known")).toMatch(/^3:1-sha256:.{64},3-sha256:.{64}$/u);
    const { lose } = pairs(share);
    await lose(3);
    await writeFile(second, whole);
    expect((await next.run(VERDICT)).output).toBe("damaged 3 new-server\n");
  });

  it("still knows what the share lost before it claimed once more, and what was given up", async () => {
    const { old, new: next, share } = await moved();
    // Given up, before the next one was taken.
    await writeFile(path.join(share, CLAIMS, "00000002.claim"), "");
    await mkdir(path.join(share, CLAIMS, "00000002.outcome"));
    await old.claim("in-charge", "backups");
    await next.claim("in-charge", "restore");
    expect((await next.run(VERDICT)).output).toBe("here 4 new-server\n");
    const { lose, back } = pairs(share);
    await lose(3, 4);
    const past = new Date(Date.now() - 200_000);
    await utimes(path.join(share, CLAIMS, `${await old.id()}.alive`), past, past);
    const sure = await next.run("claims_old_off=1; claims_first");
    expect(sure.code, sure.output).toBe(0);
    expect((await next.run(VERDICT)).output).toBe("here 5 new-server\n");
    expect(await next.state("known")).toMatch(
      /^5:1-sha256:.{64},2-void,3-sha256:.{64},4-sha256:.{64},5-sha256:.{64}$/u,
    );
    // The one before its own, from the copy that had it.
    await lose(5);
    await back(3);
    expect((await next.run(VERDICT)).output).toBe("damaged 5 new-server\n");
    // Another one under that number is later.
    await lose(3);
    await rm(path.join(old.installation.work, "state/claims"));
    await old.claim("in-charge", "restore");
    expect((await next.run(VERDICT)).output).toBe("elsewhere 3 old-server\n");
  });

  it("asks the share again for what it didn't say of the claims there", async () => {
    const { old, new: next, share } = await moved();
    await next.claim("in-charge", "restore");
    const file = path.join(next.installation.work, "state/claims");
    const forget = async () =>
      writeFile(file, (await readFile(file, "utf8")).replace(/^known=.*\n/mu, ""));
    await forget();
    // The first one's content doesn't come.
    await next.run(
      `timeout() { [[ "$*" != *head*00000001.claim ]] || return 124; command timeout "$@"; }; ${VERDICT}`,
    );
    expect(await next.state("known")).toBeUndefined();
    expect((await next.run(VERDICT)).output).toBe("here 2 new-server\n");
    expect(await next.state("known")).toMatch(/^2:1-sha256:[0-9a-f]{64},2-sha256:[0-9a-f]{64}$/u);
    await forget();
    await pairs(share).lose(1, 2);
    await rm(path.join(old.installation.work, "state/claims"));
    await old.claim("in-charge", "restore", "2099-01-01T00:00:00Z");
    // That one is later. But nothing here shows it, so a person has to say who runs.
    expect((await next.run(VERDICT)).output).toBe("damaged 2 new-server\n");
    expect(await next.state("known")).toBeUndefined();
  });

  it("takes no earlier claim in the place of one that it has read and that can't be read any more", async () => {
    const { old, new: next, share } = await moved();
    await next.claim("in-charge", "restore");
    const verdict = `answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict \${claim[number]} \${claim[name]}"`;
    expect((await old.run(verdict)).output).toBe("elsewhere 2 new-server\n");
    await writeFile(path.join(share, CLAIMS, "00000002.claim"), "damaged");
    expect((await old.run(verdict)).output).toBe("elsewhere 2 new-server\n");
    expect((await old.run("claims_first")).code).toBe(1);
    // Nor its own from before it let go.
    await old.claim("released", "move");
    await writeFile(path.join(share, CLAIMS, "00000003.claim"), "damaged");
    expect((await old.run(verdict)).output).toBe("elsewhere 3 old-server\n");
  });

  it("stops a server that another one took over from, whatever can't be read after that", async () => {
    const { old, new: next, share } = await moved();
    expect((await old.run(TICK)).code).toBe(0);
    await next.claim("in-charge", "restore");
    await writeFile(path.join(share, CLAIMS, "00000003.claim"), "damaged");
    await writeFile(path.join(share, CLAIMS, "00000003.outcome"), "");
    const refused = await old.run('refuse_claimed_elsewhere "Nothing was changed."');
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(
      /server new-server took over instance main on \S+Z, and newer notes of who is in charge of it cannot be read, so it does not run here\. Nothing was changed\./u,
    );
  });

  it("counts once its outcome is there, and not when that is that it was given up", async () => {
    const { old, new: next, share } = await moved();
    const verdict = async () =>
      (
        await old.run(
          'answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict ${claim[number]} $claim_highest $claim_outcome"',
        )
      ).output.trim();
    await next.claim("in-charge", "restore");
    expect(await verdict()).toBe("elsewhere 2 2 f");
    const outcome = path.join(share, CLAIMS, "00000002.outcome");
    const state = path.join(old.installation.work, "state/claims");
    // As a server finds it that never saw it count.
    await rm(outcome);
    await rm(state);
    expect(await verdict()).toBe("here 1 2");
    await mkdir(outcome);
    expect(await verdict()).toBe("here 1 2 d");
  });

  it("is still what counts when its number is there again, taken but not decided, or given up", async () => {
    const { old, new: next, share } = await moved();
    await next.claim("in-charge", "restore");
    const verdict = `answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict \${claim[number]} \${claim[name]}"`;
    expect((await next.run(verdict)).output).toBe("here 2 new-server\n");
    // The share lost it. Somebody else took the number since, and was cut off before its claim counted.
    const number = path.join(share, CLAIMS, "00000002");
    await rm(`${number}.outcome`);
    await writeFile(`${number}.claim`, "");
    expect((await next.run(verdict)).output).toBe("damaged 2 new-server\n");
    await mkdir(`${number}.outcome`);
    expect((await next.run(verdict)).output).toBe("damaged 2 new-server\n");
    expect((await next.run(TICK)).code).toBe(0);
    expect(await next.installation.exists("etc/fenced")).toBe(false);
    // Once another one counts, it does.
    await rm(path.join(old.installation.work, "state/claims"));
    await old.claim("in-charge", "restore");
    expect((await next.run(verdict)).output).toBe("elsewhere 3 old-server\n");
  });

  it("is never taken for missing when the share cannot be read, and one that is gone is reported", async () => {
    const { old, share } = await moved();
    await old.claim();
    expect(await old.state("highest")).toBe("2");
    const away = await old.run(
      'answers[BACKUP_SHARE]="$(recorded_backup share)"; timeout() { [[ "$*" != *"find ."* ]] || return 124; command timeout "$@"; }; claims_check; echo "$claims_verdict"',
    );
    expect(away.output).toBe("unread\n");
    expect(await old.state("result")).toBe("unread");
    expect(await old.state("claim-number")).toBe("2");
    expect((await old.run("status_claims")).output).toContain(
      "the backup share has not been readable since",
    );
    await rm(path.join(share, CLAIMS, "00000002.claim"));
    await rm(path.join(share, CLAIMS, "00000002.outcome"));
    const gone = await old.run(
      'answers[BACKUP_SHARE]="$(recorded_backup share)"; claims_check; echo "$claims_verdict"; status_claims',
    );
    expect(gone.output).toContain("damaged\n");
    expect(gone.output).toContain("claims are missing on the backup share");
    expect(await old.state("highest")).toBe("2");
  });
});

describe("a server that was fenced", () => {
  const FENCE = `${STOPS}\nadd_isolation_overlay() { :; }; release_anchors_lock() { :; }; compose() { :; }
    fence_stop_project() { :; }; remove_backup_mount() { ls "$claims_root/ekklesia-claims/$install_id" >"$WORK/left"; }
    confirm_name=main; command_fence`;
  const LOOK = 'claims_root="$(backup_mount_point)"; claims_read; claims_old_server';

  it("gives no sign of life any more, so another need not wait to take over", async () => {
    const { old, new: next, share } = await moved();
    expect((await next.run(LOOK)).output).toBe("running");
    const fenced = await old.run(FENCE);
    expect(fenced.code, fenced.output).toBe(0);
    expect(fenced.output).toContain("No backup on it was changed.");
    expect(await old.installation.lines("left")).toEqual(["00000001.claim", "00000001.outcome"]);
    expect((await next.run(LOOK)).output).toBe("off");
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
  });

  it("is fenced all the same when the share takes nothing", async () => {
    const { old } = await moved();
    const fenced = await old.run(
      `timeout() { [[ "$*" != *.alive ]] || return 124; command timeout "$@"; }\n${FENCE}`,
    );
    expect(fenced.code, fenced.output).toBe(0);
    expect(await old.installation.read("state/fenced")).toMatch(/^state=fenced\n/u);
  });
});

describe("an upgrade from a release that knows no claims", () => {
  it("makes the first one only once it can't be rolled back any more", async () => {
    const { old, share } = await servers();
    const during = await old.run(
      "rollback_possible() { :; }; claims_first; claims_begun || claims_too_early && echo waits",
    );
    expect(during.output).toBe("waits\n");
    expect(await claimFiles(share)).toEqual([]);
    expect(await old.installation.read("etc/claims.key")).toBeUndefined();
    // Nothing waits for a claim meanwhile, also not after a restart.
    expect((await old.run(TICK)).code).toBe(0);
    expect(await old.installation.read("state/start/boot")).toBe(`${BOOT}\n`);
    const after = await old.run("claims_first; claims_begun && echo begun");
    expect(after.output).toBe("begun\n");
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
    // One from a release that has them goes on with them all the while.
    expect((await old.run("rollback_possible() { :; }; claims_too_early")).code).toBe(1);
  });

  it("stops when another server, a copy of this one, made one with a key of its own before", async () => {
    const { old, new: copy, share } = await servers();
    expect((await old.run("claims_first")).code).toBe(0);
    for (const _ of [1, 2]) {
      const stopped = await copy.run("claims_first");
      expect(stopped.code).toBe(1);
      expect(stopped.output).toContain(
        "holds notes of who is in charge of this installation that can't be read here, so another server may run it. Make sure that none does, then run this again with --old-server-off.",
      );
      expect((await copy.run("claims_begun")).code).toBe(1);
    }
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
    const wrong = await copy.run("claims_old_off=1; claims_first");
    expect(wrong.output).toContain("another server still gives signs of life on the backup share");
    const past = new Date(Date.now() - 200_000);
    await utimes(path.join(share, CLAIMS, `${await old.id()}.alive`), past, past);
    const sure = await copy.run("claims_old_off=1; claims_first && claims_begun && echo begun");
    expect(sure.output).toBe("begun\n");
    expect(await claimFiles(share)).toEqual(["00000001.claim", "00000002.claim"]);
  });
});

describe("two servers that claim at once", () => {
  it("never both succeed, and one always does", async () => {
    const { old, new: next, share } = await moved();
    await old.claim("released", "move");
    for (let round = 0; round < 12; round += 1) {
      const before = (await claimFiles(share)).length;
      const contend = (server: Server) =>
        server.run(
          [
            'claims_root="$(backup_mount_point)"; claims_read',
            // Both have read before either writes.
            `: >"$claims_root/ready-${round}-${server.name}"`,
            `until [[ -e "$claims_root/ready-${round}-old" && -e "$claims_root/ready-${round}-new" ]]; do :; done`,
            // Whoever has the number is let finish.
            "without_lock() { sleep 0.2; }",
            `status=0; claims_make in-charge cancel || status=$?; echo "$status"`,
          ].join("\n"),
        );
      const results = await Promise.all([contend(old), contend(next)]);
      expect(results.map(({ output }) => output.trim()).sort(), `round ${round}`).toEqual([
        "0",
        "3",
      ]);
      expect((await claimFiles(share)).length).toBe(before + 1);
    }
  });

  it("pass over a number that was taken but never written, once its taker had its time", async () => {
    const { old, share } = await moved();
    await writeFile(path.join(share, CLAIMS, "00000002.claim"), "");
    const result = await old.run(
      'without_lock() { echo "$*" >>"$WORK/waits"; }; claims_root="$(backup_mount_point)"; claims_read; claim_highest=1 claim_known=1 claim_outcome=f; claims_make in-charge cancel && echo "${claim[number]}"',
    );
    expect(result.output, result.output).toBe("3\n");
    expect((await old.installation.lines("waits")).length).toBe(12);
    // For good, and it says who did.
    expect(await readdir(path.join(share, CLAIMS, "00000002.outcome"))).toEqual([await old.id()]);
  });

  /** A claim that waits at one of its steps until it is let go, or is cut off there. */
  const MAKE = `claims_root="$(backup_mount_point)"; claims_read; status=0; claims_make in-charge cancel || status=$?; echo "$status \${claim[number]}"`;
  const held = (step: string) => `fault_point() {
      [[ "$1 $2" == "claim ${step}" && ! -e "$claims_root/go" ]] || return 0
      : >"$claims_root/held"; until [[ -e "$claims_root/go" ]]; do sleep 0.02; done
    }`;

  /**
   * Every number, by what is on the share: who claimed it, or that it was given up. Every server that
   * looks reads the same highest claim from it, after a restart as before, and each claim names the one
   * that counted before it.
   */
  async function history(share: string, readers: Record<string, Server>): Promise<string[]> {
    const names = await readdir(path.join(share, CLAIMS), { withFileTypes: true });
    const ids = new Map<string, string>();
    for (const [name, server] of Object.entries(readers)) ids.set(await server.id(), name);
    const said: string[] = [];
    let highest = "- - - -";
    let before = "-";
    for (const name of names.map((entry) => entry.name).sort()) {
      if (!name.endsWith(".claim")) continue;
      const number = Number(name.slice(0, 8));
      const outcome = names.find((entry) => entry.name === `${name.slice(0, 8)}.outcome`);
      if (outcome === undefined || outcome.isDirectory()) {
        said.push(`${number} ${outcome === undefined ? "open" : "given up"}`);
        continue;
      }
      const content = await readFile(path.join(share, CLAIMS, name), "utf8");
      const server = field(content, "server") ?? "";
      const state = field(content, "state");
      expect(field(content, "previous"), content).toBe(before);
      before = `sha256:${createHash("sha256").update(content).digest("hex")}`;
      highest = `${number} ${server} ${state} ${before}`;
      said.push(`${number} ${ids.get(server)} ${state}`);
    }
    const read =
      'claims_root="$(backup_mount_point)"; claims_read; echo "${claim[number]:--} ${claim[server]:--} ${claim[state]:--} ${claim_digest:--}"; echo "$claim_unchecked"';
    for (const [name, server] of Object.entries(readers)) {
      expect((await server.run(read)).output, name).toBe(`${highest}\n0\n`);
    }
    return said;
  }

  /** One that has the key and took no part, as one that is only being restored. */
  async function witness(share: string, old: Server): Promise<Server> {
    const third = await Server.on(share, "third");
    await third.keyFrom(old);
    return third;
  }

  it.each([
    ["number", "3 given up"],
    ["written", "3 given up"],
    ["decided", "3 old in-charge"],
  ])("leave one in charge however late a claim goes on after its %s", async (step, third) => {
    const { old, new: next, share } = await moved();
    const readers = { new: next, old, witness: await witness(share, old) };
    await old.claim("released", "move");
    const slow = old.run(`${held(step)}\n${MAKE}`);
    await expect.poll(() => readdir(share)).toContain("held");
    const until = ["1 old in-charge", "2 old released"];
    expect(await history(share, readers)).toEqual([
      ...until,
      step === "decided" ? third : "3 open",
    ]);
    expect((await next.run(MAKE)).output).toBe("0 4\n");
    const all = [...until, third, "4 new in-charge"];
    expect(await history(share, readers)).toEqual(all);
    await writeFile(path.join(share, "go"), "");
    // The late one finds out, and what everybody reads stays as it was.
    expect((await slow).output).toBe("3 4\n");
    expect(await history(share, readers)).toEqual(all);
    const holds = async (server: Server) =>
      (await server.run('claims_root="$(backup_mount_point)"; claims_read; claims_held')).code;
    expect([await holds(old), await holds(next)]).toEqual([1, 0]);
  });

  it.each([
    ["number", "3 given up", "0 4"],
    ["written", "3 given up", "0 4"],
    ["decided", "3 old in-charge", "0 3"],
  ])("know what became of one that was cut off for good after its %s", async (step, third, again) => {
    const { old, new: next, share } = await moved();
    const readers = { new: next, old, witness: await witness(share, old) };
    await old.claim("released", "move");
    const cut = await old.run(`EKKLESIA_INSTALL_FAULT=claim:${step}\n${MAKE}`);
    expect(cut.output).toContain(`fault injected at claim:${step}`);
    const until = ["1 old in-charge", "2 old released"];
    await history(share, readers);
    // Its own server goes on from it when it counts, and claims again when it does not.
    const GO_ON = `claims_root="$(backup_mount_point)"; claims_read; claims_held || claims_make in-charge cancel; echo "$? \${claim[number]}"`;
    expect((await old.run(GO_ON)).output).toBe(`${again}\n`);
    const own = [...until, third, ...(step === "decided" ? [] : ["4 old in-charge"])];
    expect(await history(share, readers)).toEqual(own);
    expect((await next.run(MAKE)).output).toBe(`0 ${own.length + 1}\n`);
    expect(await history(share, readers)).toEqual([...own, `${own.length + 1} new in-charge`]);
  });

  it("tell which it was when the share gave no answer", async () => {
    // It was made, and the answer got lost; or it was not, and the number stays open.
    const lost = (then: string) =>
      `timeout() { [[ "$*" != *"conv=excl"*.outcome* && "$*" != *.outcome*"conv=excl"* ]] || { ${then}; return 1; }; command timeout "$@"; }\n${MAKE}`;
    const { old, new: next, share } = await moved();
    const readers = { new: next, old };
    expect((await old.run(lost('command timeout "$@"'))).output).toBe("0 2\n");
    expect(await history(share, readers)).toEqual(["1 old in-charge", "2 old in-charge"]);
    expect((await old.run(lost(":"))).output).toBe("1 2\n");
    expect((await next.run(MAKE)).output).toMatch(/^0 \d+\n$/u);
    const said = await history(share, readers);
    expect(said.at(-1)).toMatch(/new in-charge$/u);
    expect(said.slice(2, -1).every((one) => one.endsWith("given up"))).toBe(true);
  });

  it("never give the same number both outcomes", async () => {
    const { old, new: next, share } = await moved();
    const both = `claims_root="$(backup_mount_point)"
      race() { : >"$claims_root/at-$1-$2"; until [[ -e "$claims_root/at-$1-$3" ]]; do :; done; }`;
    const rounds = "for number in {10..29}";
    await Promise.all([
      old.run(
        `${both}\n${rounds}; do race "$number" old new; claims_create "$(claims_number_file "$number" outcome)" || true; done`,
      ),
      next.run(
        `${both}\n${rounds}; do race "$number" new old; claims_give_up "$number" || true; done`,
      ),
    ]);
    for (let number = 10; number < 30; number += 1) {
      const outcome = await stat(path.join(share, CLAIMS, `000000${number}.outcome`));
      expect(outcome.isFile() !== outcome.isDirectory()).toBe(true);
    }
  });

  it("make none when the share takes nothing", async () => {
    const { old, share } = await moved();
    const result = await old.run(
      'timeout() { [[ "$*" != *"conv=excl"* ]] || return 1; command timeout "$@"; }; claims_root="$(backup_mount_point)"; claims_read; status=0; claims_make in-charge cancel || status=$?; echo "$status"',
    );
    expect(result.output).toBe("1\n");
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
  });
});

/** The tick, with what it stops standing in for itself: each logs its name. */
const STOPS = [
  'calls() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; refuse_foreign_resources() { :; }",
  'fence_stop_project() { calls "stop $1 $(recorded_fence state)"; }',
  "take_anchors_lock() { calls anchors-lock; }; close_tunnel() { calls tunnel; }",
  'recorded_network() { [[ "$1" != proxy ]] || cat "$WORK/proxy" 2>/dev/null || true; }',
  'remove_backup_mount() { calls "unmount $(recorded_fence state)"; }',
  'remove_module_units() { calls "module units $(recorded_fence state)"; }',
  'remove_maintenance_units() { calls "timers $(recorded_fence state)"; }',
  'lock_file="$WORK/instance.lock"; state_present() { :; }',
].join("\n");
const TICK = `${STOPS}\ncommand_maintenance_claims`;

describe("the minute's look at the claims", () => {
  it("leaves a sign of life and opens the gate while this server is in charge", async () => {
    const { old, share } = await moved();
    const alive = path.join(share, CLAIMS, `${await old.id()}.alive`);
    await rm(alive);
    const result = await old.run(TICK);
    expect(result.code, result.output).toBe(0);
    // Nothing to say, every minute of the year.
    expect(result.output).toBe("");
    expect(await readFile(alive, "utf8")).toMatch(/^\S+Z\n$/u);
    expect(await old.installation.read("state/start/boot")).toBe(`${BOOT}\n`);
    expect(await old.installation.lines("calls")).toEqual([]);
  });

  it("stops this server once another is in charge: services first, then all else, word left, timers last", async () => {
    const { old, new: next, share } = await moved();
    await old.run(TICK);
    await writeFile(path.join(old.installation.work, "proxy"), "tunnel\n");
    await next.claim("in-charge", "restore");
    const result = await old.run(TICK);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(
      /^server new-server has been in charge of instance main since \S+Z, so it does not run here\. It is stopping\. Nothing is deleted\.$/mu,
    );
    expect(await old.installation.lines("calls")).toEqual([
      "stop ekklesia-main stopping",
      "stop ekklesia-main_backup stopping",
      "anchors-lock",
      "tunnel",
      "stop ekklesia-main stopping",
      "stop ekklesia-main_backup stopping",
      "unmount stopping",
      "module units stopped",
      "timers stopped",
    ]);
    // Nothing that starts again by itself passes the gate.
    expect(await old.installation.exists("state/start/boot")).toBe(false);
    expect(await readFile(path.join(share, CLAIMS, `${await old.id()}.stopped`), "utf8")).toMatch(
      /^claim=2\nat=\S+Z\n$/u,
    );
    const record = (await old.installation.read("state/fenced")) ?? "";
    expect(record).toMatch(
      /^state=stopped\nat=\S+\nclaim=2\nserver=[0-9a-f]{32}\nname=new-server\nsince=\S+\nmoved=no\ncompleted=\S+\n$/u,
    );
    // From then on every command that would start or change it says why.
    const refused = await old.run("refuse_fenced_instance");
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(
      /instance main stopped here on \S+, because server new-server has been in charge of it since \S+\. This command would start or change it; nothing was changed\./u,
    );
  });

  it("is finished by the next one, wherever it was interrupted", async () => {
    for (const fault of ["containers", "locked", "noted", "recorded"]) {
      const { old, new: next } = await moved();
      await next.claim("in-charge", "restore");
      const cut = await old.run(`EKKLESIA_INSTALL_FAULT=claims-stop:${fault}\n${TICK}`);
      expect(cut.code, fault).not.toBe(0);
      expect(await old.installation.lines("calls"), fault).not.toContain("timers stopped");
      const again = await old.run(TICK);
      expect(again.code, again.output).toBe(0);
      expect((await old.installation.lines("calls")).at(-1), fault).toBe("timers stopped");
      expect(await old.installation.read("state/fenced"), fault).toMatch(/^state=stopped\n/u);
    }
  });

  it("stops nothing while the share is away, and lets a start go on after five minutes", async () => {
    const { old } = await moved();
    await writeFile(path.join(old.installation.work, "mountinfo"), "");
    const early = await old.run(TICK);
    expect(early.code, early.output).toBe(0);
    expect(await old.installation.exists("state/start/boot")).toBe(false);
    await writeFile(path.join(old.installation.work, "uptime"), "300.41 10.00\n");
    expect((await old.run(TICK)).code).toBe(0);
    expect(await old.installation.read("state/start/boot")).toBe(`${BOOT}\n`);
    expect(await old.installation.lines("calls")).toEqual([]);
    // Back with another server's claim: it stops, however long it ran.
    const back = await old.run(
      `claims_share_mounted() { :; }; claims_read() { claim=([number]=2 [state]=in-charge [server]=${"0".repeat(32)} [name]=new-server [at]=2026-12-26T00:00:00Z); claim_highest=2; }\n${TICK}`,
    );
    expect(back.code, back.output).toBe(0);
    expect(await old.installation.lines("calls")).toContain("timers stopped");
  });

  it("mounts the share again, through this installation's own unit alone, when it was away at the start", async () => {
    const { old } = await moved();
    const mounted = (await old.installation.read("mountinfo")) ?? "";
    await writeFile(path.join(old.installation.work, "mountinfo"), "");
    await writeFile(path.join(old.installation.work, "mounted"), mounted);
    const systemd = path.join(old.installation.work, "bin", "systemctl");
    await writeFile(
      systemd,
      '#!/bin/sh\necho "$*" >>"$WORK/systemctl-calls"\n[ "$1" = start ] && cp "$WORK/mounted" "$WORK/mountinfo"\n',
    );
    await chmod(systemd, 0o755);
    const unit = "state\\x2droot-.backup-main.mount";
    const foreign = await old.run(
      `backup_unit_state() { echo foreign; }; backup_unit_loaded() { :; }\n${TICK}`,
    );
    expect(foreign.code, foreign.output).toBe(0);
    expect(await old.installation.lines("systemctl-calls")).toEqual([]);
    const ours = await old.run(
      `backup_unit_state() { echo ours; }; backup_unit_loaded() { :; }\n${TICK}`,
    );
    expect(ours.code, ours.output).toBe(0);
    expect(await old.installation.lines("systemctl-calls")).toEqual([`start ${unit}`]);
    expect(await old.state("result")).toBe("here");
  });

  it("does nothing for an installation without claims, a fenced one, or while another look is under way", async () => {
    const { old } = await servers();
    expect((await old.run(TICK)).code).toBe(0);
    expect(await old.installation.exists("state/claims")).toBe(false);
    const { old: fenced, new: next } = await moved();
    await next.claim();
    await writeFile(path.join(fenced.installation.work, "state", "fenced"), "state=fenced\n");
    expect((await fenced.run(TICK)).code).toBe(0);
    expect(await fenced.installation.lines("calls")).toEqual([]);
    await rm(path.join(fenced.installation.work, "state", "fenced"));
    const busy = await fenced.run(
      `exec {held}>>"$(claims_lock_file)"; flock -n "$held"\n( ${TICK} )`,
    );
    expect(busy.code, busy.output).toBe(0);
    expect(await fenced.installation.lines("calls")).toEqual([]);
  });

  it("is looked at before anything is added to the backups or started", async () => {
    const { old, new: next } = await moved();
    const allowed = await old.run('refuse_claimed_elsewhere "Nothing was backed up." && echo ON');
    expect(allowed.output).toBe("ON\n");
    await next.claim("in-charge", "restore");
    const refused = await old.run('refuse_claimed_elsewhere "Nothing was backed up."');
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(
      /server new-server has been in charge of instance main since \S+Z, so it does not run here\. Nothing was backed up\./u,
    );
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const body = (name: string) => {
      const start = source.indexOf(`\n${name}() {`);
      expect(start, name).toBeGreaterThan(0);
      return source.slice(start, source.indexOf("\n}\n", start));
    };
    const before: Array<[string, string]> = [
      ["backup_ready", "backup_compose up"],
      ["command_maintenance_anchors", "    anchors_upload"],
      ["install_run", "verify_composition"],
      ["refuse_module_command", "refuse_foreign_resources"],
    ];
    for (const [name, act] of before) {
      const text = body(name);
      expect(text.indexOf("refuse_claimed_elsewhere"), name).toBeGreaterThan(0);
      expect(text.indexOf("refuse_claimed_elsewhere"), name).toBeLessThan(text.indexOf(act));
    }
  });
});

describe("the gate api and audit wait at", () => {
  it("changes their start alone: the same commands the image and compose.yaml give", async () => {
    const { old } = await servers();
    const overlay = (await old.run("claims_gate_overlay")).output;
    const dockerfile = await readFile(path.join(repositoryRoot, "deploy", "Dockerfile"), "utf8");
    const compose = await readFile(path.join(repositoryRoot, "deploy", "compose.yaml"), "utf8");
    const image = /^CMD (\[.*\])$/mu.exec(dockerfile)?.[1];
    expect(overlay).toContain(`  api:\n`);
    expect(overlay).toContain(`    command: ${image}\n`);
    const audit = /\n {2}audit:\n[\s\S]*?\n {4}command: (\[.*\])\n/u.exec(compose)?.[1];
    expect(audit).toContain("audit-worker.js");
    expect(overlay.slice(overlay.indexOf("  audit:\n"))).toContain(`    command: ${audit}\n`);
  });

  /** The gate as Compose gives it to the container, with its two files and its clock given here. */
  async function gate(server: Server): Promise<string> {
    const overlay = (await server.run("claims_gate_overlay")).output;
    const script = /- \|\n([\s\S]*?)\n {6}- start\n/u.exec(overlay)?.[1] ?? "";
    expect(script).toContain('exec "$$@"');
    return script
      .replaceAll("$$", "$")
      .replaceAll("/run/ekklesia/start", path.join(server.installation.work, "state/start"))
      .replaceAll("/proc/sys/kernel/random/boot_id", path.join(server.installation.work, "boot-id"))
      .replaceAll("sleep 2", ":");
  }

  it("opens once the claims were read since the host started, and by itself after five minutes", async () => {
    const { old } = await servers();
    const script = await gate(old);
    const start = () =>
      execFileAsync("/bin/sh", [
        "-euc",
        `${script.replace("waited=0", "waited=0; count() { :; }")}`,
        "start",
        "sh",
        "-c",
        "echo STARTED",
      ]);
    // Never read: five minutes, then it starts all the same.
    const closed = await execFileAsync("/bin/sh", [
      "-euc",
      script.replace('exec "$@"', 'echo "after $waited"'),
      "start",
    ]);
    expect(closed.stdout).toBe("after 300\n");
    expect((await old.run("claims_gate_open")).code).toBe(0);
    expect((await start()).stdout).toBe("STARTED\n");
    const open = await execFileAsync("/bin/sh", [
      "-euc",
      script.replace('exec "$@"', 'echo "after $waited"'),
      "start",
    ]);
    expect(open.stdout).toBe("after 0\n");
    // A host that started again since has another boot: what was read before does not count.
    await writeFile(path.join(old.installation.work, "boot-id"), "another\n");
    const again = await execFileAsync("/bin/sh", [
      "-euc",
      script.replace('exec "$@"', 'echo "after $waited"'),
      "start",
    ]);
    expect(again.stdout).toBe("after 300\n");
  });
});

describe("whether the old server still runs", () => {
  const LOOK =
    'claims_root="$(backup_mount_point)"; claims_read; claims_old_server; echo; claims_age "${claim[server]-}"';

  it("is told by the share's own clock", async () => {
    const { old, new: next, share } = await moved();
    const alive = path.join(share, CLAIMS, `${await old.id()}.alive`);
    expect((await next.run(LOOK)).output).toMatch(/^running\n[0-9]$/u);
    const ago = async (seconds: number) => {
      const moment = new Date(Date.now() - seconds * 1000);
      await utimes(alive, moment, moment);
    };
    await ago(170);
    expect((await next.run(LOOK)).output).toMatch(/^running\n17[0-9]$/u);
    await ago(200);
    expect((await next.run(LOOK)).output).toMatch(/^off\n20[0-9]$/u);
    // A clock that was set back since: alive, never off.
    await ago(-4000);
    expect((await next.run(LOOK)).output).toBe("running\n0");
    await rm(alive);
    expect((await next.run(LOOK)).output).toBe("off\n");
    // Nothing is left of the look.
    expect(
      (await readdir(path.join(share, CLAIMS))).filter((name) => name.startsWith(".")),
    ).toEqual([]);
  });

  it("is watched for three minutes by an account that may not write", async () => {
    const { old, new: next, share } = await moved();
    const alive = path.join(share, CLAIMS, `${await old.id()}.alive`);
    const readOnly = 'claims_age() { return 1; }; without_lock() { echo "$*" >>"$WORK/waits"; }';
    const still = await next.run(`${readOnly}\n${LOOK.split("; echo;")[0]}`);
    expect(still.output).toBe("off");
    expect((await next.installation.lines("waits")).length).toBe(12);
    const signs = await next.run(
      `claims_age() { return 1; }; without_lock() { echo again >${JSON.stringify(alive)}; }\n${LOOK.split("; echo;")[0]}`,
    );
    expect(signs.output).toBe("running");
  });

  it("is nothing to ask of an installation that let go, or never claimed", async () => {
    const { old, new: next } = await moved();
    await old.claim("released", "move");
    expect((await next.run(LOOK)).output).toMatch(/^released\n/u);
    const { new: fresh } = await servers();
    expect((await fresh.run(`${LOOK.split("; echo;")[0]}`)).output).toBe("none");
  });

  it("is not known while a newer claim can't be read, unless the last one known still runs", async () => {
    const { old, new: next, share } = await moved();
    await old.claim("released", "move");
    await writeFile(path.join(share, CLAIMS, "00000003.claim"), "damaged");
    await writeFile(path.join(share, CLAIMS, "00000003.outcome"), "");
    const look = 'claims_root="$(backup_mount_point)"; claims_read; claims_old_server';
    expect((await next.run(look)).output).toBe("unknown");
    // Nothing starts by the claim before it either.
    expect((await old.run(`${look} >/dev/null; claims_held released`)).code).toBe(1);
    const { old: running, new: other, share: second } = await moved();
    await writeFile(path.join(second, CLAIMS, "00000002.outcome"), "");
    expect((await other.run(look)).output).toBe("running");
    // One that is in charge and runs is not stopped by it: anybody who can write there could.
    expect((await running.run(TICK)).code).toBe(0);
    expect(await running.installation.lines("calls")).toEqual([]);
    expect(await running.state("unchecked")).toBe("1");
  });

  it("is what a restore finds, with the run's own key, before anything is made", async () => {
    const { old, new: next } = await moved();
    const key = ((await old.installation.read("etc/claims.key")) ?? "").trim();
    await rm(path.join(next.installation.work, "etc", "claims.key"));
    const look = (script: string) =>
      next.run(
        [
          `restore_chosen_file() { [[ "$1" == etc/claims.key ]] && printf '%s\\n' ${key}; }`,
          `restore_chosen[installation]=${INSTALLATION}; restore_chosen[run]=20261226T000000Z-0a0b0c0d; restore_chosen[completed]=2026-12-26T00:00:00Z`,
          `answers[RESTORE_SHARE]=${SHARE}; answers[RESTORE_SHARE_CREDENTIALS]=/unused; install_id=other`,
          script,
        ].join("\n"),
      );
    expect((await look("claims_look")).output).toMatch(/^1 running old-server \S+Z -\n$/u);
    // Without the key, as in a run made before there were claims, only that there are some.
    expect((await look("restore_chosen_file() { return 1; }; claims_look")).output).toBe(
      "0 unknown\n",
    );
    const refused = await look("restore_claims_check");
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(
      /server old-server, in charge of this installation since \S+Z, is still running\. What was added there since run 20261226T000000Z-0a0b0c0d \(2026-12-26T00:00:00Z\) would be lost\./u,
    );
    const anyway = await look(
      'restore_even_if_running=1; restore_claims_check; echo "$restore_claim"',
    );
    expect(anyway.code, anyway.output).toBe(0);
    expect(anyway.output).toMatch(/\n1 running old-server \S+Z -\n$/u);
  });
});

describe("the backup that a restore brings back after a move", () => {
  const AHEAD = "20270101T000000Z-0a0b0c0d";
  const LAST = "20261226T100000Z-1b1c1d1e";
  /** A restore whose newest run, by its name, a server with a clock ahead of the others' made. */
  async function restore(next: Server, key: string, ...script: string[]) {
    return await next.run(
      [
        `restore_chosen_file() { [[ "$1" == etc/claims.key ]] && printf '%s\\n' ${key}; }`,
        `restore_mount_point() { backup_mount_point; }`,
        `restore_examine() { [[ "$1" != "\${BROKEN-}" ]] || { restore_problem="its dump is damaged"; return 1; }; restore_chosen=([run]="$1" [installation]=${INSTALLATION}); }`,
        `restore_mode=takeover; restore_found=([${AHEAD}]=1 [${LAST}]=1); restore_examine ${AHEAD}; install_id=other`,
        ...script,
        'restore_moved_run; echo "${restore_chosen[run]} ${restore_passed_over[*]}"',
      ].join("\n"),
    );
  }

  it("is the one that the move ended with, whatever the servers' clocks said", async () => {
    const { old, new: next, share } = await moved();
    const key = ((await old.installation.read("etc/claims.key")) ?? "").trim();
    const chosen = async (...script: string[]) => (await restore(next, key, ...script)).output;
    // While a server is in charge, there is no last one.
    expect(await chosen()).toBe(`${AHEAD} \n`);
    const released = await old.run(
      `claims_root="$(backup_mount_point)"; claims_read; claims_make released move ${LAST}`,
    );
    expect(released.code, released.output).toBe(0);
    expect(await chosen()).toBe(`${LAST} \n`);
    // Not for a run that was asked for, a proof, or a run from before the claims.
    expect(await chosen(`restore_run=${AHEAD}`)).toBe(`${AHEAD} \n`);
    expect(await chosen("restore_mode=proof")).toBe(`${AHEAD} \n`);
    expect(await chosen("restore_chosen_file() { return 1; }")).toBe(`${AHEAD} \n`);
    // One that isn't whole there any more is passed over.
    expect(await chosen(`BROKEN=${LAST}`)).toBe(`${AHEAD} ${LAST}: its dump is damaged\n`);
    expect(await chosen(`unset 'restore_found[${LAST}]'`)).toBe(`${AHEAD} \n`);
    // Nor by a claim that a newer one, which can't be read, may have followed.
    await writeFile(path.join(share, CLAIMS, "00000003.claim"), "damaged");
    await writeFile(path.join(share, CLAIMS, "00000003.outcome"), "");
    expect(await chosen()).toBe(`${AHEAD} \n`);
  });
});

describe("a takeover claims before it leaves isolation", () => {
  const RUN = "20261226T000000Z-0a0b0c0d";
  const TAKE = "claims_take_over && echo IN-CHARGE";
  const restored = (server: Server, claim: string) =>
    writeFile(
      path.join(server.installation.work, "state", "restore"),
      `mode=takeover\nrun=${RUN}\n${claim === "" ? "" : `claim=${claim}\n`}result=verified\n`,
    );

  it("after a server that let go, or gives no sign of life", async () => {
    for (const how of ["released", "off"] as const) {
      const { old, new: next, share } = await moved();
      let number = 1;
      if (how === "released") {
        await old.claim("released", "move");
        number = 2;
      } else {
        await rm(path.join(share, CLAIMS, `${await old.id()}.alive`));
      }
      await restored(next, `${number} ${how} old-server`);
      const result = await next.run(TAKE);
      expect(result.code, result.output).toBe(0);
      expect(result.output).toBe("IN-CHARGE\n");
      const claim = await readFile(path.join(share, CLAIMS, `0000000${number + 1}.claim`), "utf8");
      expect(field(claim, "state")).toBe("in-charge");
      expect(field(claim, "reason")).toBe("restore");
      expect(field(claim, "run")).toBe(RUN);
      expect(field(claim, "server")).toBe(await next.id());
      // Run again, as after an interruption: it is in charge already.
      expect((await next.run(TAKE)).output).toBe("IN-CHARGE\n");
      expect((await claimFiles(share)).length).toBe(number + 1);
    }
  });

  it("only once there is room for its claim, and says so when the share is full", async () => {
    const { old, new: next, share } = await moved();
    await old.claim("released", "move");
    await restored(next, "2 released old-server");
    // Files can be made there, and nothing written into them.
    const dd = path.join(next.installation.work, "bin", "dd");
    const writes = (problem: string) =>
      writeFile(
        dd,
        `#!/bin/bash\n[[ "$1" != if=/dev/null ]] || exec /usr/bin/dd "$@"\necho "dd: ${problem}" >&2\nexit 1\n`,
        { mode: 0o755 },
      );
    await writes("fsync failed: No space left on device");
    const waiting = await next.run(TAKE);
    expect(waiting.code).not.toBe(0);
    expect(waiting.output).toContain(
      "the backup share is full, so this server could not note there that it is now in charge. What was restored is kept, and the instance is still isolated. Free some room on the share, then run the installer again: it goes on from here.",
    );
    expect(waiting.output).not.toContain("IN-CHARGE");
    // Any other failure to write is not called a full share.
    await writes("failed to open: Permission denied");
    const refused = await next.run(TAKE);
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain("Check the share and its account's right to write");
    // With room again it takes the next number: what the two left never counts.
    await rm(dd);
    expect((await next.run(TAKE)).output).toBe("IN-CHARGE\n");
    const files = await claimFiles(share);
    const claim = await readFile(path.join(share, CLAIMS, files.at(-1) ?? ""), "utf8");
    expect(field(claim, "state")).toBe("in-charge");
    expect(field(claim, "server")).toBe(await next.id());
    expect((await readdir(share)).filter((name) => name.startsWith(".ekklesia"))).toEqual([]);
  });

  it("waits for a server that still ran, until it says that it has stopped", async () => {
    const { old, new: next, share } = await moved();
    await restored(next, "1 running old-server");
    const stopped = path.join(share, CLAIMS, `${await old.id()}.stopped`);
    const result = await next.run(
      [
        // The old server notices at its third look.
        `without_lock() { echo "$*" >>"$WORK/waits"; (($(wc -l <"$WORK/waits") < 3)) || printf 'claim=2\\nat=now\\n' >${JSON.stringify(stopped)}; }`,
        TAKE,
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Waiting for old-server to stop:");
    expect(result.output).toContain("    old-server is off.\nIN-CHARGE\n");
    expect(await next.installation.lines("waits")).toEqual(["sleep 10", "sleep 10", "sleep 10"]);
    expect(await next.installation.exists("state/claims-waiting")).toBe(false);
  });

  it("stays isolated when another one took charge while it waited", async () => {
    for (const how of ["other", "damaged", "away"] as const) {
      const { old, new: next, share } = await moved();
      const third = await Server.on(share, "third");
      await third.keyFrom(old);
      await third.claim("in-charge", "restore");
      const directory = path.join(share, CLAIMS);
      const [claim, outcome] = ["00000002.claim", "00000002.outcome"].map((name) =>
        path.join(directory, name),
      ) as [string, string];
      const kept = await readFile(claim, "utf8");
      await rm(claim);
      await rm(outcome);
      await restored(next, "1 running old-server");
      const stopped = path.join(directory, `${await old.id()}.stopped`);
      // While it waits, the third one claims after it, and the old one stops for that claim.
      const later = {
        away: `touch "$WORK/away"`,
        damaged: `printf damaged >${JSON.stringify(path.join(directory, "00000003.claim"))}; : >${JSON.stringify(path.join(directory, "00000003.outcome"))}`,
        other: `body="$(sed -e '/^mac=/d' -e s/^number=2$/number=3/ ${JSON.stringify(`${third.installation.work}/kept`)})"; printf '%s\nmac=%s\n' "$body" "$(printf '%s\n' "$body" | hmac_sha256 "$(claims_key)")" >${JSON.stringify(path.join(directory, "00000003.claim"))}; : >${JSON.stringify(path.join(directory, "00000003.outcome"))}`,
      }[how];
      await writeFile(path.join(third.installation.work, "kept"), kept);
      const result = await next.run(
        [
          `timeout() { [[ ! -f "$WORK/away" || "$*" != *"find ."* ]] || return 124; command timeout "$@"; }`,
          `without_lock() { ${later}; printf 'claim=3\nat=now\n' >${JSON.stringify(stopped)}; }`,
          TAKE,
        ].join("\n"),
      );
      expect(result.code, result.output).toBe(1);
      expect(result.output).not.toContain("IN-CHARGE");
      expect(result.output).toContain(
        {
          away: "the backup share could not be read to see whether this server is still in charge.",
          damaged: "the notes on the backup share no longer show that this server is in charge.",
          other: "server third-server took charge of this installation on ",
        }[how],
      );
      expect(await next.installation.exists("state/claims-waiting")).toBe(true);
    }
  });

  it("stays isolated when that server falls silent instead, until a person says that it is off", async () => {
    const { old, new: next, share } = await moved();
    await restored(next, "1 running old-server");
    const cut = await next.run(`EKKLESIA_INSTALL_FAULT=claims:taken\n${TAKE}`);
    expect(cut.code).not.toBe(0);
    expect(await next.installation.read("state/claims-waiting")).toMatch(
      /^[0-9a-f]{32} old-server\n$/u,
    );
    const alive = path.join(share, CLAIMS, `${await old.id()}.alive`);
    const NO_WORD =
      "old-server gave no word that it has stopped, and may only be cut off from the backup share.";
    // One that goes on giving signs of life is not off, whatever a person says.
    const running = await next.run(
      `without_lock() { echo "$*" >>"$WORK/running"; touch ${JSON.stringify(alive)}; }; claims_old_off=1\n${TAKE}`,
    );
    expect(running.code).toBe(1);
    expect(running.output).toContain(NO_WORD);
    expect((await next.installation.lines("running")).length).toBe(60);
    // The power went on the old one, or its way to the share: its last sign grows older.
    const silent = `without_lock() { echo "$*" >>"$WORK/waits"; touch -d "$((100 * $(wc -l <"$WORK/waits"))) seconds ago" ${JSON.stringify(alive)}; }`;
    const again = await next.run(`${silent}\n${TAKE}`);
    expect(again.code).toBe(1);
    expect(again.output).toContain(NO_WORD);
    expect(again.output).not.toContain("IN-CHARGE");
    expect((await next.installation.lines("waits")).length).toBe(3);
    const off = await next.run(`claims_old_off=1\n${TAKE}`);
    expect(off.code, off.output).toBe(0);
    expect(off.output).toContain("IN-CHARGE");
    expect(await next.installation.exists("state/claims-waiting")).toBe(false);
    expect((await claimFiles(share)).length).toBe(2);
  });

  it("changes nothing when the old server came back, or another took charge since", async () => {
    const { old, new: next, share } = await moved();
    await restored(next, "1 off old-server");
    const back = await next.run(TAKE);
    expect(back.code).toBe(1);
    expect(back.output).toContain(
      "server old-server, in charge of this installation, is running again. This one stays isolated, and nothing was changed.",
    );
    // A move that was cancelled there: the number is its own again.
    await old.claim("released", "move");
    await restored(next, "2 released old-server");
    await old.claim("in-charge", "cancel");
    const cancelled = await next.run(TAKE);
    expect(cancelled.code).toBe(1);
    expect(cancelled.output).toMatch(
      /server old-server has been in charge of this installation since \S+Z, after this restore was made\. This one stays isolated, and nothing was changed\./u,
    );
    expect((await claimFiles(share)).length).toBe(3);
    // Lost in the same moment.
    await restored(next, "3 running old-server");
    const lost = await next.run(`claims_make() { claim[name]=old-server; return 3; }\n${TAKE}`);
    expect(lost.code).toBe(1);
    expect(lost.output).toContain("server old-server took charge of this installation just now.");
  });

  it("claims for an installation that never did, and says what no share, or another key, leaves unseen", async () => {
    const { new: next, share } = await servers();
    await restored(next, "0 none");
    expect((await next.run(TAKE)).output).toBe("IN-CHARGE\n");
    expect(await claimFiles(share)).toEqual(["00000001.claim"]);
    expect(await next.installation.mode("etc/claims.key")).toBe("600");
    // A run from before there were claims, on a share where the old server has made some since.
    const { old, new: other, share: second } = await servers();
    expect((await old.run("claims_first")).code).toBe(0);
    await restored(other, "0 none");
    const newer = await other.run(TAKE);
    expect(newer.code).toBe(1);
    expect(newer.output).toContain("a newer note of who is in charge than this restore saw");
    // The restore saw that there are some, and whoever asked for it says that the old server is off. While
    // it gives signs of life, it is not.
    await restored(other, "0 unknown");
    const alive = path.join(second, CLAIMS, `${await old.id()}.alive`);
    const wrong = await other.run(TAKE);
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain("another server still gives signs of life on the backup share");
    expect(await claimFiles(second)).toEqual(["00000001.claim"]);
    const past = new Date(Date.now() - 200_000);
    await utimes(alive, past, past);
    const unseen = await other.run(TAKE);
    expect(unseen.code, unseen.output).toBe(0);
    expect(unseen.output).toContain("claims that this installation's key does not open");
    expect((await claimFiles(second)).length).toBe(2);
    // A compromise recovery saw them, but its key is new, so that whoever had the old one can't claim.
    const { old: broken, new: recovered, share: third } = await servers();
    expect((await broken.run("claims_first")).code).toBe(0);
    await restored(recovered, "1 off old-server\ncompromised-from=2026-12-01T09:30:00Z");
    const recovery = await recovered.run(TAKE);
    expect(recovery.code, recovery.output).toBe(0);
    expect(recovery.output).toContain("claims that this installation's key does not open");
    expect(await claimFiles(third)).toEqual(["00000001.claim", "00000002.claim"]);
    const later = await other.run(TAKE, { BACKUP_SHARE: "later" });
    expect(later.code, later.output).toBe(0);
    expect(later.output).toContain("no backup share is set up");
  });

  it("is made after every check that can refuse the run, and before anything stops", async () => {
    const source = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    const install = source.slice(
      source.indexOf("\ninstall_run() {"),
      source.indexOf("\n}\n", source.indexOf("\ninstall_run() {")),
    );
    const taking = install.indexOf("    claims_take_over\n");
    expect(taking).toBeGreaterThan(install.indexOf("    plan_hostname_claim\n"));
    // The other server's names are free only once it has stopped, which this waits for.
    const names = install.indexOf("      refuse_taken_names ");
    expect(names).toBeGreaterThan(taking);
    expect(names).toBeLessThan(install.indexOf('    write_network "${claimed_subnets[@]}"\n'));
    expect(taking).toBeLessThan(install.indexOf('    write_network "${claimed_subnets[@]}"\n'));
    expect(taking).toBeLessThan(install.indexOf("    restore_leave_isolation\n"));
  });
});
