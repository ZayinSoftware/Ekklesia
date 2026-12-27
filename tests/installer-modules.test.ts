import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * Modules from the Dashboard (ADR 0143), the server's part: `ekklesia-install maintenance modules`, with
 * Docker, the image and GitHub stood in for by tests/fixtures/module-requests/host.sh:
 *
 * - what may be asked, and that nothing else is ever acted on;
 * - what a look offers, and what it tells, exactly as Core's reader is tested with
 *   (core/tests/fixtures/module-requests, core/tests/module-offer.test.ts);
 * - installing, removing and starting again: what is told, recorded, and left alone;
 * - a change that fails, or is cut off after any of its steps, finished or put back, with what every
 *   module had stored (the copy itself: core/tests/module-tables.integration.ts);
 * - what keeps modules from being changed, and what an interrupted change keeps from starting.
 *
 * The real thing, with real packages, is in scripts/test-installer.sh, part `releases`.
 */

afterAll(removeScratch);

const execFileAsync = promisify(execFile);
const HOST = path.join(repositoryRoot, "tests", "fixtures", "module-requests", "host.sh");
const REVISION = "5f1e0c4b7a6d5f1e0c4b7a6d5f1e0c4b7a6d5f1e";
const REQUESTS = "state/module-requests";
const JOURNAL = "state/module-change.journal";

const digest = (letter: string): string => letter.repeat(64);
const TOLD = path.join(repositoryRoot, "core", "tests", "fixtures", "module-requests");

/** What Core's module-offer.ts reads, as far as these tests look at it. */
interface Told {
  readonly verb: string;
  readonly module: string | null;
  readonly state: string;
  readonly step: string | null;
  readonly reason: string | null;
  readonly blockedBy: string | null;
}
interface Findings {
  readonly lookedAt: string;
  readonly completeAt: string | null;
  readonly modules: readonly {
    readonly state: string;
    readonly digest?: string;
    readonly offer?: { readonly module: { readonly id: string; readonly version: string } };
    readonly module?: { readonly id: string; readonly version: string };
  }[];
}

/** With what differs from run to run as the fixtures have it. */
const settledText = (text: string): string =>
  text
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/gu, "2026-12-27T03:10:00Z")
    .replaceAll(/"digest":"[0-9a-f]{64}"/gu, `"digest":"${digest("d")}"`)
    .replaceAll(/("repository":"[^"]+","sha256":)"[0-9a-f]{64}"/gu, `$1"${digest("5")}"`);

interface FakeModule {
  readonly id: string;
  readonly version?: string;
  readonly target?: string;
  readonly suits?: "no";
  readonly requires?: readonly string[];
  readonly migrations?: readonly string[];
  /** How it misbehaves (host.sh). */
  readonly flags?: readonly string[];
  /** How its release does: `prerelease`, `no-answer`, `unauthorized`, `unpublished`. */
  readonly release?: readonly string[];
}

const CALENDAR: FakeModule = {
  id: "calendar",
  migrations: [`calendar:0000_events@${digest("a")}`, `calendar:0001_places@${digest("b")}`],
};

async function moduleDirectory(directory: string, module: FakeModule): Promise<string> {
  const { id, version = "0.1.0", target = "any" } = module;
  await mkdir(directory, { recursive: true });
  const identity = `${id} ${version} ${target}\n`;
  await writeFile(path.join(directory, "ekklesia.package.json"), identity);
  await writeFile(
    path.join(directory, "description.json"),
    `${JSON.stringify({
      id,
      name: id,
      description: `What "${id}" is for, isn't it?`,
      version,
      ...(module.suits === "no"
        ? {}
        : { target, platform: ">=0.2.12 <0.3.0", access: [{ kind: "files" }] }),
    })}\n`,
  );
  for (const [file, lines] of [
    ["suits", module.suits === undefined ? undefined : [module.suits]],
    ["requires", module.requires],
    ["migrations", module.migrations],
  ] as const) {
    if (lines !== undefined) {
      await writeFile(path.join(directory, file), lines.map((line) => `${line}\n`).join(""));
    }
  }
  for (const flag of module.flags ?? []) {
    await writeFile(path.join(directory, flag), "");
  }
  return identity;
}

class ModuleHost {
  private requests = 0;
  private constructor(readonly installation: Installation) {}

  /** An installation with these modules, whose catalog lists them and these too. */
  static async create(
    installed: readonly FakeModule[],
    catalog: readonly string[] = ["signage", "calendar"],
  ): Promise<ModuleHost> {
    const host = new ModuleHost(await Installation.create());
    for (const directory of [
      `${REQUESTS}/asked`,
      `${REQUESTS}/told`,
      "state/logs",
      "state/modules",
      "state/steps",
      "etc/module-requests",
      "releases",
      "runner/deploy",
      "tables",
    ]) {
      await mkdir(host.path(directory), { recursive: true });
    }
    await host.write("etc/composition", `kind=release\nrevision=${REVISION}\n`);
    await host.write("etc/module-requests/revision", `revision=${REVISION}\n`);
    await host.write("runner/.tree", "");
    await host.write(
      "runner/deploy/module-catalog",
      `# <module id> <repository>\n${catalog
        .map((id) => `${id} https://github.com/example-org/${id}\n`)
        .join("")}`,
    );
    for (const marker of ["composition", "module-requests/revision"]) {
      expect(await host.read(`etc/${marker}`)).toContain(REVISION);
    }
    for (const file of ["etc", "state"]) {
      await host.write(
        `${file}/.ekklesia-install`,
        "instance=main\nid=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b\n",
      );
    }
    await host.write("state/steps/services", "inputs=sha256:none\n");
    await host.write("api", "running\n");
    await host.write("restarts", "0\n");
    await host.write("starts", "");
    let record = `selection=${installed.length}\n`;
    let applied = "core:0000_identity\n";
    const beside = installed
      .map(({ id, version = "0.1.0" }) => `${id}@${version}`)
      .sort()
      .join(" ");
    for (const module of installed) {
      const identity = await moduleDirectory(host.path(`state/modules/${module.id}`), module);
      const { stdout } = await execFileAsync("sha256sum", [
        host.path(`state/modules/${module.id}/ekklesia.package.json`),
      ]);
      record += `pin=${identity.trim()} https://github.com/example-org/${module.id} ${digest("e")}\n`;
      record += `package=${module.id} ${stdout.slice(0, 64)}\n`;
      applied += (module.migrations ?? []).map((line) => `${line}\n`).join("");
      if (module.migrations !== undefined) {
        await host.write(
          `tables/${module.id}`,
          [
            ...module.migrations.map((line) => `changed by ${line.split("@")[0]}`),
            `started with ${beside}`,
            `entered with ${beside}`,
          ]
            .map((line) => `${line}\n`)
            .join(""),
        );
      }
    }
    await host.write("etc/modules", record);
    await host.write("applied", applied);
    await host.write(
      "state/installation.json",
      '{\n  "steps": [\n    { "name": "modules", "state": "done", "inputs": "sha256:before" },\n    { "name": "services", "state": "done", "inputs": "sha256:none" }\n  ]\n}\n',
    );
    return host;
  }

  path(file: string): string {
    return path.join(this.installation.work, file);
  }

  async write(file: string, content: string): Promise<void> {
    await writeFile(this.path(file), content);
  }

  async read(file: string): Promise<string | undefined> {
    return this.installation.read(file);
  }

  async release(module: FakeModule, file?: string): Promise<void> {
    const { id, version = "0.1.0", target = "any" } = module;
    const directory = this.path(`releases/${id}/${version}`);
    const made = this.path(`made-${id}-${version}`);
    await mkdir(directory, { recursive: true });
    await moduleDirectory(made, module);
    await execFileAsync("tar", [
      "--sort=name",
      "--mtime=@0",
      "-cf",
      path.join(directory, file ?? `${id}-${version}-${target}.tar.gz`),
      "-C",
      made,
      ".",
    ]);
    await rm(made, { recursive: true });
    for (const flag of module.release ?? []) {
      await writeFile(path.join(directory, flag), "");
    }
  }

  async run(script: string): Promise<{ code: number | null; output: string }> {
    return this.installation.run(`source ${JSON.stringify(HOST)}\n${script}`, { answers: {} });
  }

  /** One run of what the units start, killed at a point of a change when one is named. */
  async serve(fault?: string): Promise<string> {
    const { code, output } = await this.run(
      `${fault === undefined ? "" : `export EKKLESIA_INSTALL_FAULT=module-change:${fault}\n`}command_maintenance_modules`,
    );
    expect(code, output).toBe(fault === undefined ? 0 : null);
    return output;
  }

  /** Asks as the API does, and answers with the request's id. */
  async ask(verb: string, module?: string, offer?: string): Promise<string> {
    this.requests += 1;
    const id = this.requests.toString(16).padStart(32, "0");
    await this.write(
      `${REQUESTS}/asked/${[id, verb, module, offer].filter((part) => part !== undefined).join(".")}`,
      "",
    );
    return id;
  }

  async told(id: string): Promise<Told> {
    const text = (await this.read(`${REQUESTS}/told/${id}`)) ?? "";
    const known = (await readFile(path.join(TOLD, "statuses.jsonl"), "utf8")).split("\n");
    // The same as one Core's reader is tested with, but for which module it is about.
    const like = settledText(text.trim()).replace(/"module":"[a-z-]+"/u, '"module":"calendar"');
    expect(
      known.map((line) => line.replace(/"verb":"[a-z]+"/u, "")),
      text,
    ).toContain(like.replace(/"verb":"[a-z]+"/u, ""));
    return JSON.parse(text) as Told;
  }

  async findings(): Promise<Findings> {
    return JSON.parse((await this.read(`${REQUESTS}/told/modules.json`)) ?? "") as Findings;
  }

  /** What is said of each module: `<id> <version> <state>`. */
  async found(): Promise<string[]> {
    return (await this.findings()).modules.map((finding) => {
      const module = finding.offer?.module ?? finding.module;
      return `${module?.id} ${module?.version} ${finding.state}`;
    });
  }

  async offer(id: string): Promise<string> {
    const finding = (await this.findings()).modules.find((each) => each.offer?.module.id === id);
    expect(finding, `an offer of ${id}`).toBeDefined();
    return finding?.digest ?? "";
  }

  /** The offer looked for, asked for as approved, and what became of it. */
  async install(id: string): Promise<Told> {
    await this.ask("look");
    await this.serve();
    const request = await this.ask("install", id, await this.offer(id));
    await this.serve();
    return this.told(request);
  }

  async installed(): Promise<string[]> {
    const { stdout } = await execFileAsync("ls", ["-A", this.path("state/modules")]);
    return stdout.split("\n").filter((line) => line !== "");
  }

  async pinned(): Promise<string[]> {
    return ((await this.read("etc/modules")) ?? "")
      .split("\n")
      .filter((line) => line.startsWith("pin="))
      .map((line) => line.slice(4).split(" ").slice(0, 2).join(" "));
  }

  async calls(): Promise<string[]> {
    return this.installation.lines("calls");
  }

  /** What every module has stored: `<module>: <what happened>`, in order. */
  async stored(): Promise<string[]> {
    const stored: string[] = [];
    for (const module of (await readdir(this.path("tables"))).sort()) {
      const lines = ((await this.read(`tables/${module}`)) ?? "").trimEnd().split("\n");
      stored.push(...lines.map((line) => `${module}: ${line}`));
    }
    return stored;
  }

  /** Whether the API answers anyone: it runs, and its door is open. */
  async answers(): Promise<boolean> {
    return (
      (await this.read("api")) === "running\n" &&
      !(await this.installation.exists(`${REQUESTS}/told/closed`))
    );
  }

  /** Nothing of a change is left: no journal, nothing it held, the API running and its door open. */
  async settled(): Promise<void> {
    expect(await this.read(JOURNAL)).toBeUndefined();
    expect(await this.installation.exists(`${REQUESTS}/told/closed`)).toBe(false);
    expect(await this.installation.exists("state/module-change")).toBe(false);
    expect(await this.read("api")).toBe("running\n");
  }
}

const SIGNAGE: FakeModule = {
  id: "signage",
  version: "0.4.0",
  migrations: [`signage:0000_channels@${digest("c")}`],
};
const failed = (reason: string, blockedBy: string | null = null) => ({
  state: "failed",
  step: null,
  reason,
  blockedBy,
});
const DONE = { state: "done", step: null, reason: null, blockedBy: null };

describe("what the Dashboard may ask", () => {
  it("acts on a name of the known shapes, and removes everything else unread", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const id = "0".repeat(31);
    for (const name of [
      "look",
      `${id}1.look.signage`,
      `${id}1.LOOK`,
      `${id}G.look`,
      `${id}1.install.calendar`,
      `${id}1.install.calendar.${digest("a").slice(1)}`,
      `${id}1.install.calendar.${digest("a")}.x`,
      `${id}1.remove.Signage`,
      `${id}1.remove.signage;id`,
      `${id}1.remove.-signage`,
      `${id}1.remove.signage\nx`,
      `${id}1.remove.$(id)`,
      `${id}1.update.signage`,
      `.${id}1.look`,
      `${id}1.remove.${"a".repeat(200)}`,
    ]) {
      await host.write(`${REQUESTS}/asked/${name}`, "remove everything\n");
    }
    await mkdir(host.path(`${REQUESTS}/asked/${id}2.a-directory`));
    await host.write(`${REQUESTS}/asked/${id}2.a-directory/file`, "");
    const output = await host.serve();
    expect(output.match(/something that is no request/gu)).toHaveLength(16);
    expect((await execFileAsync("ls", ["-A", host.path(`${REQUESTS}/asked`)])).stdout).toBe("");
    expect(await host.installed()).toEqual(["signage"]);
    expect((await host.calls()).filter((call) => call.startsWith("compose stop"))).toEqual([]);
    expect(
      (await execFileAsync("ls", ["-A", host.path(`${REQUESTS}/told`)])).stdout.split("\n"),
    ).toEqual(["modules.json", ""]);
  });

  it("never follows a link among them, nor reads what a request holds", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.write("outside", "kept\n");
    const id = await host.ask("look");
    await execFileAsync("ln", ["-s", host.path("outside"), host.path(`${REQUESTS}/asked/link`)]);
    await host.serve();
    expect(await host.read("outside")).toBe("kept\n");
    expect(await host.told(id)).toMatchObject({ verb: "look", module: null, ...DONE });
  });

  it("takes no more than 64 at once", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    for (let count = 0; count < 70; count += 1) {
      await host.ask("remove", "calendar");
    }
    const output = await host.serve();
    expect(output.match(/something that is no request/gu)).toHaveLength(6);
    expect(await host.told("1".padStart(32, "0"))).toMatchObject(failed("NOT_INSTALLED"));
  });
});

describe("what a look offers", () => {
  it("offers each module's newest release that suits, with exactly what installing it applies", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.release({ ...CALENDAR, version: "0.2.0" });
    await host.release({ ...CALENDAR, version: "0.10.0", release: ["prerelease"] });
    await host.release({ ...SIGNAGE });
    const request = await host.ask("look");
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    const { completeAt, lookedAt, modules } = await host.findings();
    expect(completeAt).toBe(lookedAt);
    expect(modules).toEqual([
      {
        state: "ready",
        digest: expect.stringMatching(/^[0-9a-f]{64}$/u),
        offer: {
          format: 1,
          module: {
            id: "calendar",
            name: "calendar",
            description: `What "calendar" is for, isn't it?`,
            version: "0.2.0",
            target: "any",
            platform: ">=0.2.12 <0.3.0",
            access: [{ kind: "files" }],
          },
          repository: "https://github.com/example-org/calendar",
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
          prerelease: false,
          replaces: null,
          migrations: [
            { id: "calendar:0000_events", sha256: digest("a") },
            { id: "calendar:0001_places", sha256: digest("b") },
          ],
        },
      },
    ]);
    const { stdout } = await execFileAsync("sha256sum", [
      host.path("state/module-offers/calendar/offer.json"),
    ]);
    expect(await host.offer("calendar")).toBe(stdout.slice(0, 64));
    // Looking stops nothing, and leaves nothing behind.
    await host.settled();
    expect((await host.calls()).some((call) => /^compose (stop|up)/u.test(call))).toBe(false);
  });

  it("offers a prerelease only where the platform itself is one", async () => {
    const host = await ModuleHost.create([]);
    await host.release({ ...CALENDAR, release: ["prerelease"] });
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual([]);
    await host.write(
      "etc/composition",
      `kind=release\nrevision=${REVISION}\ninstalled-as-prerelease=true\n`,
    );
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual(["calendar 0.1.0 ready"]);
  });

  it("offers a newer release of what is installed as replacing it, and never an older one", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release({ ...SIGNAGE, version: "0.3.0" });
    await host.release(SIGNAGE);
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual([]);
    await host.release({ ...SIGNAGE, version: "0.5.0" });
    await host.ask("look");
    await host.serve();
    expect((await host.findings()).modules).toMatchObject([
      { state: "ready", offer: { module: { version: "0.5.0" }, replaces: "0.4.0" } },
    ]);
  });

  it("says when the newest needs a newer platform, unless an earlier one suits", async () => {
    const host = await ModuleHost.create([]);
    await host.release({ ...CALENDAR, version: "0.3.0", suits: "no" });
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual(["calendar 0.3.0 needs-platform"]);
    await host.release({ ...CALENDAR, version: "0.2.0" });
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual(["calendar 0.2.0 ready"]);
  });

  it("goes past versions that were never published, and tries the newest five that were", async () => {
    const newer = (count: number, release: string) =>
      Array.from({ length: count }, (_, index) => ({
        ...CALENDAR,
        version: `0.${index + 2}.0`,
        release: [release],
      }));
    const host = await ModuleHost.create([]);
    for (const module of [CALENDAR, ...newer(9, "unpublished")]) {
      await host.release(module);
    }
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual(["calendar 0.1.0 ready"]);
    const other = await ModuleHost.create([]);
    for (const module of [CALENDAR, ...newer(5, "unauthorized")]) {
      await other.release(module);
    }
    await other.ask("look");
    expect((await other.serve()).match(/could not be verified; it is not offered/gu)).toHaveLength(
      5,
    );
    expect(await other.found()).toEqual([]);
  });

  it("says when a module needs another one, and offers it once that is installed", async () => {
    const host = await ModuleHost.create([], ["calendar", "countdown"]);
    await host.release(CALENDAR);
    await host.release({ id: "countdown", requires: ["calendar"] });
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual(["calendar 0.1.0 ready", "countdown 0.1.0 needs-module"]);
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    expect(await host.found()).toEqual(["countdown 0.1.0 ready"]);
  });

  it("offers nothing whose release, package or name isn't its own", async () => {
    const host = await ModuleHost.create([], ["calendar", "countdown", "people"]);
    await host.release({ ...CALENDAR, release: ["unauthorized"] });
    await host.release({ id: "countdown", version: "0.1.0" });
    await host.release({ id: "other" }, "x");
    await mkdir(host.path("releases/people/0.1.0"), { recursive: true });
    await execFileAsync("cp", [
      host.path("releases/countdown/0.1.0/countdown-0.1.0-any.tar.gz"),
      host.path("releases/people/0.1.0/people-0.1.0-any.tar.gz"),
    ]);
    await host.ask("look");
    const output = await host.serve();
    expect(await host.found()).toEqual(["countdown 0.1.0 ready"]);
    expect(output).toContain(
      "calendar 0.1.0's release authorization could not be verified; it is not offered",
    );
    expect(output).toContain("module people 0.1.0's release is another one (countdown 0.1.0 any)");
  });

  it("keeps what was found when GitHub can't be reached, and says since when", async () => {
    const host = await ModuleHost.create([]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const before = await host.findings();
    await host.write("offline", "");
    await host.write(
      "state/module-offers/looked",
      ((await host.read("state/module-offers/looked")) ?? "").replace(
        /^complete=.*$/mu,
        "complete=2026-12-01T03:00:00Z",
      ),
    );
    const request = await host.ask("look");
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    const after = await host.findings();
    expect(after.completeAt).toBe("2026-12-01T03:00:00Z");
    expect(after.modules).toEqual(before.modules);
  });

  it("asks about the others when one module's releases can't be read", async () => {
    const host = await ModuleHost.create([]);
    await host.release({ ...SIGNAGE, release: ["no-answer"] });
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual(["calendar 0.1.0 ready"]);
    expect((await host.findings()).completeAt).toBeNull();
  });

  it("looks by itself about once a day, sooner after a look that couldn't ask", async () => {
    const host = await ModuleHost.create([]);
    const looks = async () =>
      (await host.calls()).filter((call) => call.startsWith("listed")).length;
    const looked = async (at: string, complete: string) => {
      const ago = async (words: string) =>
        (await execFileAsync("date", ["-u", "-d", words, "+%Y-%m-%dT%H:%M:%SZ"])).stdout.trim();
      await host.write(
        "state/module-offers/looked",
        `at=${await ago(at)}\ncomplete=${complete === "" ? "" : await ago(complete)}\nplatform=${REVISION}\n`,
      );
      const before = await looks();
      await host.serve();
      return (await looks()) > before;
    };
    await host.serve();
    expect(await looks()).toBe(2);
    expect(await looked("2 hours ago", "2 hours ago")).toBe(false);
    expect(await looked("21 hours ago", "21 hours ago")).toBe(true);
    expect(await looked("10 minutes ago", "21 hours ago")).toBe(false);
    expect(await looked("1 hour ago", "21 hours ago")).toBe(true);
    expect(await looked("1 hour ago", "")).toBe(true);
  });

  it("forgets offers made for the platform's last version, and looks again", async () => {
    const host = await ModuleHost.create([]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const offer = await host.offer("calendar");
    const next = REVISION.replaceAll("5", "6");
    await host.write("etc/composition", `kind=release\nrevision=${next}\n`);
    await host.write("etc/module-requests/revision", `revision=${next}\n`);
    await rm(host.path("releases/calendar"), { recursive: true });
    const request = await host.ask("install", "calendar", offer);
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("OFFER_CHANGED"));
    expect(await host.found()).toEqual([]);
  });
});

/** What a change did, in order. */
const steps = async (host: ModuleHost): Promise<string[]> =>
  (await host.calls()).flatMap(
    (call) =>
      /^compose (stop|up)|^compose run .*(doctor|apply)|^tables (keep|put-back)/u
        .exec(call)
        ?.slice(1)
        .filter((step) => step !== undefined) ?? [],
  );

describe("installing what was offered", () => {
  it("installs it, applies its migrations and no others, and records it", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    expect(await host.install("calendar")).toMatchObject({
      verb: "install",
      module: "calendar",
      ...DONE,
    });
    await host.settled();
    expect(await host.installed()).toEqual(["calendar", "signage"]);
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.1.0"]);
    expect(await host.read("applied")).toContain(`calendar:0001_places@${digest("b")}`);
    expect(await host.read("rights")).toBe("calendar signage\n");
    // The record an install run reads names it, and nothing it says is wrong with it.
    const problem = await host.run('modules_record_problem; printf "%s" "end"');
    expect(problem.output).toBe("end");
    const inputs = /inputs=(\S+)/u.exec((await host.read("state/steps/modules")) ?? "")?.[1];
    expect(await host.read("state/installation.json")).toContain(
      `{ "name": "modules", "state": "done", "inputs": "${inputs}" },\n`,
    );
    // The API is stopped before the modules' tables are copied and the package is in place, and Doctor
    // asked before and after.
    expect(await steps(host)).toEqual(["doctor", "stop", "keep", "apply", "up", "doctor"]);
    // Nothing is offered that is installed already.
    expect(await host.found()).toEqual([]);
  });

  it("installs only the offer that was approved", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const offer = await host.offer("calendar");
    // The same release, but the database would now change differently.
    await host.write(
      "applied",
      `${await host.read("applied")}calendar:0000_events@${digest("a")}\n`,
    );
    const first = await host.ask("install", "calendar", offer);
    const other = await host.ask("install", "calendar", digest("0"));
    await host.serve();
    expect(await host.told(first)).toMatchObject(failed("OFFER_CHANGED"));
    expect(await host.told(other)).toMatchObject(failed("OFFER_CHANGED"));
    await host.settled();
    expect(await host.installed()).toEqual(["signage"]);
    // What is offered now is what would happen now.
    expect((await host.findings()).modules).toMatchObject([
      { offer: { migrations: [{ id: "calendar:0001_places" }] } },
    ]);
  });

  it("installs nothing it never offered, and nothing twice", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    expect(await host.install("calendar")).toMatchObject(DONE);
    const twice = await host.ask("install", "calendar", digest("0"));
    const never = await host.ask("install", "people", digest("0"));
    await host.serve();
    expect(await host.told(twice)).toMatchObject(failed("ALREADY_INSTALLED"));
    expect(await host.told(never)).toMatchObject(failed("OFFER_CHANGED"));
    await host.settled();
  });

  it.each<[string, FakeModule, string]>([
    [
      "the image's verifier refuses the package",
      { ...CALENDAR, flags: ["refused"] },
      "CHECK_FAILED",
    ],
    [
      "the platform refuses it beside the others",
      { ...CALENDAR, flags: ["clashes"] },
      "CHECK_FAILED",
    ],
  ])("changes nothing when %s", async (_label, module, reason) => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(module);
    expect(await host.install("calendar")).toMatchObject(failed(reason));
    await host.settled();
    expect(await host.installed()).toEqual(["signage"]);
    expect((await host.calls()).some((call) => call.startsWith("compose stop"))).toBe(false);
  });

  it("changes nothing when the kept package was changed since", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    await writeFile(
      host.path("state/module-offers/calendar/package/calendar-0.1.0-any.tar.gz"),
      "another\n",
    );
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("CHECK_FAILED"));
    await host.settled();
  });

  it.each([
    ["the database is not healthy", "unhealthy-postgres"],
    ["Doctor doesn't answer", "doctor-silent"],
    ["an upgrade is under way", "etc/upgrade"],
    ["the credentials are being replaced", "rotate"],
    ["the installation is fenced", "fenced"],
  ])("waits its turn when %s", async (_label, file) => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const offer = await host.offer("calendar");
    const names = await host.run(
      'printf "%s\\n" "$(upgrade_journal_file)" "$(rotate_journal)" "$(fenced_file)"',
    );
    const [upgrade = "", rotate = "", fenced = ""] = names.output.split("\n");
    const at = { "etc/upgrade": upgrade, fenced, rotate }[file] ?? host.path(file);
    await mkdir(path.dirname(at), { recursive: true });
    await writeFile(at, "from=0.2.12\nto=0.2.13\nstarted=2026-12-27T00:00:00Z\n");
    const request = await host.ask("install", "calendar", offer);
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("BUSY"));
    expect(await host.installed()).toEqual(["signage"]);
    expect(await host.read(JOURNAL)).toBeUndefined();
    expect((await host.calls()).some((call) => call.startsWith("compose stop"))).toBe(false);
  });
});

describe("removing a module", () => {
  it("takes it out and keeps its tables, and offers it again", async () => {
    const host = await ModuleHost.create([SIGNAGE, CALENDAR]);
    await host.release(CALENDAR);
    const applied = await host.read("applied");
    const request = await host.ask("remove", "calendar");
    await host.serve();
    expect(await host.told(request)).toMatchObject({
      verb: "remove",
      module: "calendar",
      ...DONE,
    });
    await host.settled();
    expect(await host.installed()).toEqual(["signage"]);
    expect(await host.pinned()).toEqual(["signage 0.4.0"]);
    expect(await host.read("applied")).toBe(applied);
    expect(await host.read("rights")).toBe("signage\n");
    expect((await host.findings()).modules).toMatchObject([
      { state: "ready", offer: { module: { id: "calendar" }, migrations: [] } },
    ]);
  });

  it("removes the last one", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const request = await host.ask("remove", "signage");
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    expect(await host.read("etc/modules")).toBe("selection=0\n");
    expect((await host.run('modules_record_problem; printf "%s" "end"')).output).toBe("end");
  });

  it("refuses while another installed module needs it, and says which", async () => {
    const host = await ModuleHost.create([CALENDAR, { id: "countdown", requires: ["calendar"] }]);
    const request = await host.ask("remove", "calendar");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("REQUIRED", "countdown"));
    expect(await host.installed()).toEqual(["calendar", "countdown"]);
    await host.settled();
  });

  it("refuses one that isn't installed", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const request = await host.ask("remove", "calendar");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("NOT_INSTALLED"));
  });
});

describe("starting again, after a module was turned on or off", () => {
  it("starts the API again and changes nothing else", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const record = await host.read("etc/modules");
    const request = await host.ask("restart", "signage");
    await host.serve();
    expect(await host.told(request)).toMatchObject({
      verb: "restart",
      module: "signage",
      ...DONE,
    });
    expect(await host.read("etc/modules")).toBe(record);
    // With the same way back as any other change: another module may write as it starts beside it.
    expect(await steps(host)).toEqual(["stop", "keep", "up"]);
    await host.settled();
  });

  it("turns the module off again when the API doesn't start with it", async () => {
    const host = await ModuleHost.create([SIGNAGE, { ...CALENDAR, flags: ["does-not-start"] }]);
    const stored = await host.stored();
    const request = await host.ask("restart", "calendar");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("NOT_STARTED"));
    expect(await host.read("turned-off")).toBe("calendar\n");
    expect(await steps(host)).toEqual(["stop", "keep", "up", "stop", "put-back", "up"]);
    expect(await host.stored()).toEqual(stored);
    await host.settled();
  });

  it("turns it off again, too, when the API ends right before the decision", async () => {
    const host = await ModuleHost.create([SIGNAGE, CALENDAR]);
    const stored = await host.stored();
    const request = await host.ask("restart", "calendar");
    const { code, output } = await host.run(`
      fault_point() { [[ "$2" != checked ]] || echo exited >"$WORK/api"; }
      command_maintenance_modules`);
    expect(code, output).toBe(0);
    expect(output).toContain("the API ended after it had started with the change");
    expect(await host.told(request)).toMatchObject(failed("NOT_STARTED"));
    expect(await host.read("turned-off")).toBe("calendar\n");
    expect(await host.stored()).toEqual(stored);
    await host.settled();
  });
});

describe("a change that fails, or is cut off", () => {
  it.each<[string, FakeModule, string]>([
    ["the API doesn't start with it", { ...CALENDAR, flags: ["does-not-start"] }, "NOT_STARTED"],
    ["Doctor finds something new", { ...CALENDAR, flags: ["makes-doctor-fail"] }, "NOT_STARTED"],
    // What the API said is still there, but it is not the one that said it.
    [
      "the API ends once it had started, while it is checked",
      { ...CALENDAR, flags: ["ends-while-checked"] },
      "NOT_STARTED",
    ],
    [
      "the API is started again while it is checked",
      { ...CALENDAR, flags: ["starts-again-while-checked"] },
      "NOT_STARTED",
    ],
    ["its migrations fail", { ...CALENDAR, flags: ["migration-fails"] }, "FAILED"],
    // It has nothing in the database itself, but the others start beside it.
    [
      "it has no tables, and the API doesn't start with it",
      { id: "calendar", flags: ["does-not-start"] },
      "NOT_STARTED",
    ],
  ])("puts everything back when %s", async (_label, module, reason) => {
    const host = await ModuleHost.create([SIGNAGE]);
    // What Doctor already failed before the change is no reason to undo it.
    await host.write("doctor", "mail.transport");
    await host.release(module);
    const record = await host.read("etc/modules");
    const [applied, stored] = [await host.read("applied"), await host.stored()];
    expect(await host.install("calendar")).toMatchObject(failed(reason));
    await host.settled();
    // What every module had stored, and nothing of the one that isn't there.
    expect(await host.stored()).toEqual(stored);
    expect(await host.read("applied")).toBe(applied);
    expect(await host.installed()).toEqual(["signage"]);
    expect(await host.read("etc/modules")).toBe(record);
    expect(await host.read("rights")).toBe("signage\n");
    // Nobody was answered with it.
    expect(await host.read("entered")).not.toContain("calendar");
  });

  // The plan is what is pending when it is applied, or nothing is (ADR 0143 §4). What undoes the change
  // goes by what was applied when it began, whatever the plan says.
  it.each([
    ["one of its migrations was applied before the tables were copied", "stopped", 1, true],
    ["all of its migrations were applied before the tables were copied", "stopped", 2, true],
    ["one of its migrations was applied after the tables were copied", "kept", 1, false],
    ["all of its migrations were applied after the tables were copied", "kept", 2, false],
  ])("applies nothing when %s", async (_label, point, count, stays) => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const [applied, stored] = [await host.read("applied"), await host.stored()];
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    const meanwhile = (CALENDAR.migrations ?? []).slice(0, count).map((line) => `${line}\n`);
    const { code, output } = await host.run(`
      fault_point() { [[ "$2" != ${point} ]] || printf '%s' '${meanwhile.join("")}' >>"$WORK/applied"; }
      command_maintenance_modules`);
    expect(code, output).toBe(0);
    expect(output).toContain("The approved migrations are not the pending ones");
    expect(await host.told(request)).toMatchObject(failed("FAILED"));
    await host.settled();
    expect(await host.read("applied")).toBe(`${applied}${stays ? meanwhile.join("") : ""}`);
    expect(await host.stored()).toEqual(stored);
  });

  it("goes on after a change that failed", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.write("doctor", "mail.transport");
    await host.release({ ...CALENDAR, flags: ["does-not-start"] });
    await host.ask("look");
    await host.serve();
    const failing = await host.ask("install", "calendar", await host.offer("calendar"));
    const removing = await host.ask("remove", "signage");
    await host.serve();
    expect(await host.told(failing)).toMatchObject(failed("NOT_STARTED"));
    expect(await host.told(removing)).toMatchObject(DONE);
    expect(await host.installed()).toEqual([]);
  });

  // Before the API was started with the change, it is put back; from there on it is finished. Nobody is
  // answered from the moment the API is stopped until the change is decided and nothing can undo it.
  const POINTS: readonly [string, "undone" | "finished", "answers" | "silent"][] = [
    ["opened", "undone", "answers"],
    ["stopped", "undone", "silent"],
    ["kept", "undone", "silent"],
    ["changed", "undone", "silent"],
    ["migrated", "undone", "silent"],
    ["started", "finished", "silent"],
    ["checked", "finished", "silent"],
    ["decided", "finished", "silent"],
    ["final", "finished", "silent"],
    ["answering", "finished", "answers"],
    ["recorded", "finished", "answers"],
  ];

  it.each(
    POINTS,
  )("an installation cut off once %s is %s by the next run, and the API %s", async (point, end, api) => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const [applied, stored] = [await host.read("applied"), await host.stored()];
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve(point);
    expect(await host.told(request)).toMatchObject({ state: "working" });
    expect(await host.read(JOURNAL)).toContain("module=calendar\n");
    expect(await host.answers()).toBe(api === "answers");
    // Whatever could put something back is gone before anyone is answered.
    if (point !== "opened" && api === "answers") {
      expect(await host.installation.exists("state/module-change")).toBe(false);
    }
    const between = await host.stored();
    await host.serve();
    expect(await host.told(request)).toMatchObject(end === "finished" ? DONE : failed("FAILED"));
    await host.settled();
    if (end === "undone") {
      expect(await host.stored()).toEqual(stored);
      expect(await host.read("applied")).toBe(applied);
    } else {
      expect(await host.stored()).toEqual(expect.arrayContaining(between));
      expect(await host.stored()).toContain("signage: entered with calendar@0.1.0 signage@0.4.0");
      expect(await host.stored()).toContain("calendar: changed by calendar:0001_places");
    }
    expect(await host.installed()).toEqual(
      end === "finished" ? ["calendar", "signage"] : ["signage"],
    );
    expect(await host.pinned()).toHaveLength(end === "finished" ? 2 : 1);
    // And it can be asked for again, as what is offered says.
    expect(await host.found()).toEqual(end === "finished" ? [] : ["calendar 0.1.0 ready"]);
    if (end === "undone") {
      const again = await host.ask("install", "calendar", await host.offer("calendar"));
      await host.serve();
      expect(await host.told(again)).toMatchObject(DONE);
    }
  });

  it.each(
    POINTS,
  )("a removal cut off once %s is %s by the next run, and the API %s", async (point, end, api) => {
    const host = await ModuleHost.create([SIGNAGE, CALENDAR]);
    await host.release(CALENDAR);
    const stored = await host.stored();
    const request = await host.ask("remove", "calendar");
    await host.serve(point);
    expect(await host.answers()).toBe(api === "answers");
    await host.serve();
    expect(await host.told(request)).toMatchObject(end === "finished" ? DONE : failed("FAILED"));
    await host.settled();
    // What it had stored is there either way; what signage wrote without it only when it is gone.
    expect(await host.stored()).toEqual(
      end === "undone"
        ? stored
        : [...stored, "signage: started with signage@0.4.0", "signage: entered with signage@0.4.0"],
    );
    expect(await host.installed()).toEqual(
      end === "finished" ? ["signage"] : ["calendar", "signage"],
    );
    expect(await host.found()).toEqual(end === "finished" ? ["calendar 0.1.0 ready"] : []);
  });

  it.each([
    ["undoing", "undoing"],
    ["put-back", "undone"],
    ["undone", "undone"],
  ])("an undoing cut off once %s is undone by the next run", async (point, step) => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release({ ...CALENDAR, flags: ["does-not-start"] });
    await host.ask("look");
    await host.serve();
    const stored = await host.stored();
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve(point);
    expect(await host.read(JOURNAL)).toContain(`step=${step}\n`);
    // Once somebody may be using what was put back, nothing is left that could put anything back again.
    expect(await host.answers()).toBe(point === "undone");
    expect(await host.installation.exists("state/module-change")).toBe(point === "undoing");
    const entered = (await host.answers()) ? ["signage: what somebody was quick to enter"] : [];
    if (entered.length > 0) {
      await host.write(
        "tables/signage",
        `${await host.read("tables/signage")}what somebody was quick to enter\n`,
      );
    }
    await host.serve();
    expect(await host.told(request)).toMatchObject({ state: "failed" });
    await host.settled();
    expect(await host.installed()).toEqual(["signage"]);
    expect(await host.stored()).toEqual([...stored, ...entered]);
  });

  it("changes nothing when what is stored can't be copied, or there is no room for it", async () => {
    const host = await ModuleHost.create([SIGNAGE, CALENDAR]);
    const stored = await host.stored();
    await host.write("tables-size-fails", "");
    const unread = await host.ask("remove", "calendar");
    await host.serve();
    expect(await host.told(unread)).toMatchObject(failed("BUSY"));
    await rm(host.path("tables-size-fails"));
    await host.write("tables-size", `${2 ** 50}\n`);
    const large = await host.ask("remove", "calendar");
    await host.serve();
    expect(await host.told(large)).toMatchObject(failed("NO_SPACE"));
    expect(await steps(host)).toEqual([]);
    await host.write("tables-size", "4096\n");
    await host.write("tables-keep-fails", "");
    const uncopied = await host.ask("remove", "calendar");
    await host.serve();
    expect(await host.told(uncopied)).toMatchObject(failed("FAILED"));
    await host.settled();
    expect(await steps(host)).not.toContain("put-back");
    expect(await host.installed()).toEqual(["calendar", "signage"]);
    expect(await host.stored()).toEqual(stored);
  });

  it("keeps the journal and the copy while the tables can't be put back, and tries again", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const stored = await host.stored();
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve("migrated");
    await host.write("tables-put-back-fails", "");
    const stuck = await host.run("command_maintenance_modules");
    expect(stuck.code, stuck.output).toBe(1);
    expect(await host.read(JOURNAL)).toContain("step=undoing\n");
    expect(await host.installation.exists("state/module-change/tables/copy")).toBe(true);
    expect(await host.read("api")).toBe("stopped\n");
    await rm(host.path("tables-put-back-fails"));
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("FAILED"));
    await host.settled();
    expect(await host.stored()).toEqual(stored);
  });

  it.each([
    "started",
    "checked",
  ])("undoes one cut off once %s that the installation isn't well with any more", async (point) => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve(point);
    const entered = await host.read("entered");
    await writeFile(host.path("state/modules/calendar/does-not-start"), "");
    // It says so again, if it is up.
    await rm(host.path(`${REQUESTS}/asked/started`), { force: true });
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("NOT_STARTED"));
    await host.settled();
    expect(await host.installed()).toEqual(["signage"]);
    // Nobody had used it with the module.
    expect((await host.read("entered"))?.slice(entered?.length ?? 0)).not.toContain("calendar");
  });

  it("never undoes a decided change, whatever happens to the API afterwards", async () => {
    for (const point of ["decided", "final", "answering", "recorded"]) {
      const host = await ModuleHost.create([SIGNAGE]);
      await host.release(CALENDAR);
      await host.ask("look");
      await host.serve();
      const request = await host.ask("install", "calendar", await host.offer("calendar"));
      await host.serve(point);
      await writeFile(host.path("state/modules/calendar/does-not-start"), "");
      const output = await host.serve();
      expect(await host.told(request), point).toMatchObject(DONE);
      expect(output, point).toContain("the API is not healthy after the change");
      expect(await host.installed(), point).toEqual(["calendar", "signage"]);
      await host.settled();
    }
  });

  it("keeps a decided change's journal while its record can't be written, and finishes it later", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    const stuck = await host.run(
      "write_modules_without() { return 1; }\ncommand_maintenance_modules",
    );
    expect(stuck.code, stuck.output).toBe(1);
    expect(stuck.output).toContain("stays, but could not be finished yet");
    expect(await host.read(JOURNAL)).toContain("step=decided\n");
    expect(await host.answers()).toBe(true);
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.1.0"]);
    await host.settled();
  });

  it("opens a door that was left closed without a change", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.write(`${REQUESTS}/told/closed`, "closed\n");
    await host.write(`${REQUESTS}/asked/started`, "");
    const output = await host.serve();
    expect(await host.answers()).toBe(true);
    // What the API answers the door with is no request, and nothing to wonder about.
    expect(output).not.toContain("something that is no request");
    expect(await host.installation.exists(`${REQUESTS}/asked/started`)).toBe(false);
  });

  it("keeps an unfinished change's journal while it can't be put back, and tries again", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve("changed");
    const later = await host.ask("remove", "signage");
    // Docker doesn't answer.
    const stuck = await host.run("writer_state() { return 1; }\ncommand_maintenance_modules");
    expect(stuck.code, stuck.output).toBe(1);
    expect(await host.read(JOURNAL)).toContain("step=undoing\n");
    expect(await host.told(request)).toMatchObject({ state: "working", step: "undoing" });
    expect(await host.told(later)).toMatchObject(failed("BUSY"));
    await host.serve();
    expect(await host.told(request)).toMatchObject({ state: "failed" });
    await host.settled();
  });

  it("says when the server isn't well with what was put back", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.ask("look");
    await host.serve();
    const request = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve("changed");
    await writeFile(host.path("state/modules/signage/does-not-start"), "");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("NOT_UNDONE"));
    expect(await host.read(JOURNAL)).toBeUndefined();
  });

  it("tells a request that a killed run had only begun to check as failed", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const id = await host.ask("remove", "signage");
    const killed = await host.run(
      "module_prepare_remove() { kill -KILL $$; }\ncommand_maintenance_modules",
    );
    expect(killed.code).toBeNull();
    expect(await host.told(id)).toMatchObject({ state: "working", step: "checking" });
    await host.serve();
    expect(await host.told(id)).toMatchObject(failed("FAILED"));
    expect(await host.installed()).toEqual(["signage"]);
  });

  it("forgets what it told a week ago", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const id = await host.ask("remove", "calendar");
    await host.serve();
    await execFileAsync("touch", ["-d", "9 days ago", host.path(`${REQUESTS}/told/${id}`)]);
    await host.serve();
    expect(await host.read(`${REQUESTS}/told/${id}`)).toBeUndefined();
  });
});

describe("what an interrupted change keeps from starting", () => {
  it("refuses every other command, and says how it ends", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.ask("remove", "signage");
    await host.serve("changed");
    const refused = await host.run("refuse_upgrading_instance");
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("instance main's modules are being changed");
    expect(refused.output).toContain("module signage being removed");
    expect(refused.output).toContain("maintenance modules --instance main");
    await host.serve();
    expect((await host.run("refuse_upgrading_instance")).code).toBe(0);
  });

  it("does nothing for another release than its own", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.write(
      "etc/composition",
      `kind=release\nrevision=${REVISION.replaceAll("5", "6")}\n`,
    );
    const id = await host.ask("remove", "signage");
    await host.serve();
    expect(await host.told(id)).toMatchObject(failed("BUSY"));
    expect(await host.installed()).toEqual(["signage"]);
  });
});

describe("what a quiesced backup that was cut off left stopped", () => {
  /** The API stopped, as such a backup records it, beside a request that waits. */
  async function stopped(): Promise<{ host: ModuleHost; id: string; quiesced: string }> {
    const host = await ModuleHost.create([SIGNAGE]);
    const quiesced = "run=20261206T023000Z-0badc0de\nstopped=api audit\n";
    await host.write("state/quiesced", quiesced);
    await host.write("api", "exited\n");
    return { host, id: await host.ask("remove", "signage"), quiesced };
  }

  it("starts again before what was asked is done", async () => {
    const { host, id } = await stopped();
    expect(await host.serve()).toContain("20261206T023000Z-0badc0de was interrupted");
    expect(await host.read("state/quiesced")).toBeUndefined();
    expect(await host.told(id)).toMatchObject(DONE);
    await host.settled();
  });

  // An upgrade's restore point leaves it stopped on purpose, so that nothing is written after it.
  it.each([
    ["an upgrade", "upgrade", "from=0.2.12\nto=0.2.13\nstep=restore-point\n"],
    ["a fence", "fenced", "state=fenced\nat=2026-12-06T02:31:00Z\n"],
    ["a move", "move", "state=releasing\nrun=20261206T023000Z-0badc0de\nat=2026-12-06T02:31:00Z\n"],
    ["a move's cancel", "move", "state=cancelling\nat=2026-12-06T02:31:00Z\n"],
  ])("stays stopped for %s that was cut off", async (_what, file, record) => {
    const { host, id, quiesced } = await stopped();
    await host.write(`state/${file}`, record);
    await host.serve();
    expect(await host.read("api")).toBe("exited\n");
    expect(await host.read("state/quiesced")).toBe(quiesced);
    expect((await host.calls()).filter((call) => call.startsWith("compose up"))).toEqual([]);
    expect(await host.told(id)).toMatchObject(failed("BUSY"));
    expect(await host.installed()).toEqual(["signage"]);
  });
});

describe("a server brought back that stopped in the middle of a change", () => {
  /** What `move --back` does before its install run (move_cancelled, tests/installer-move.test.ts). */
  const BACK = [
    "resolve_composition() { :; }; refuse_unintended_upgrade() { :; }",
    'boot_id_file="$WORK/boot"',
    'module_attempt move_finish_modules; echo "status $attempt_status"',
  ].join("\n");

  async function stopped(point: string): Promise<{ host: ModuleHost; id: string }> {
    const host = await ModuleHost.create([SIGNAGE]);
    const id = await host.ask("remove", "signage");
    await host.serve(point);
    await host.write("api", "exited\n");
    await host.write("boot", "1\n");
    await host.write("state/move", "state=cancelling\nat=2026-12-26T03:00:00Z\n");
    for (const service of ["postgres", "object-storage"]) {
      await host.write(`unhealthy-${service}`, "");
    }
    return { host, id };
  }

  it("undoes it, or finishes it, before anything else starts", async () => {
    for (const [point, became, installed] of [
      ["changed", failed("FAILED"), ["signage"]],
      ["decided", DONE, []],
    ] as const) {
      const { host, id } = await stopped(point);
      const before = (await host.calls()).length;
      const { output } = await host.run(BACK);
      expect(output, point).toContain("status 0");
      expect((await host.calls())[before], point).toBe(
        "compose up --detach --wait --wait-timeout 300 --no-deps postgres object-storage",
      );
      // The API doesn't wait for a look at the claims: this server is in charge.
      expect(await host.read("state/start/boot"), point).toBe("1\n");
      expect(await host.told(id), point).toMatchObject(became);
      expect(await host.installed(), point).toEqual(installed);
      expect(await host.read(JOURNAL), point).toBeUndefined();
      expect(await host.installation.exists(`${REQUESTS}/told/closed`), point).toBe(false);
    }
  });

  it("keeps the journal while the database can't start, and does it when run again", async () => {
    const { host } = await stopped("changed");
    const journal = await host.read(JOURNAL);
    await host.write("data-does-not-start", "");
    const cut = await host.run(
      `${BACK.replace("module_attempt", "without_lock() { :; }; module_attempt")}`,
    );
    expect(cut.output).toContain("the database and object storage did not start.");
    expect(cut.output).toContain("status 1");
    expect(await host.read(JOURNAL)).toBe(journal);
    expect(await host.read("api")).toBe("exited\n");
    await rm(host.path("data-does-not-start"));
    expect((await host.run(BACK)).output).toContain("status 0");
    await host.settled();
  });
});

describe("an install run after modules were changed in the Dashboard", () => {
  const pin = (version: string, letter: string) =>
    `signage ${version} linux-x64-glibc https://github.com/ZayinSoftware/Signage ${digest(letter)}`;
  const RESOLVE = [
    'source_revision="$(git -c safe.directory="$checkout" -C "$checkout" rev-parse HEAD)"',
    'resolve_modules; printf "PINS=%s\\n" "${module_pins[@]}"',
  ].join("\n");

  async function recorded(done: boolean): Promise<Installation> {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "state", "steps"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc", "modules"),
      `selection=1\npin=${pin("0.5.0", "b")}\npackage=signage ${digest("c")}\n`,
    );
    if (done) {
      await writeFile(path.join(installation.work, "state", "steps", "modules"), "inputs=x\n");
    }
    return installation;
  }

  it("keeps what is installed, whatever pins the first install's answers still hold", async () => {
    const installation = await recorded(true);
    const { code, output } = await installation.run(RESOLVE, {
      answers: { MODULE_1: pin("0.4.0", "a") },
    });
    expect(code, output).toBe(0);
    expect(output).toContain(`PINS=${pin("0.5.0", "b")}\n`);
    expect(output).toContain("are not the ones installed, and were ignored");
    const same = await installation.run(RESOLVE, { answers: { MODULE_1: pin("0.5.0", "b") } });
    expect(same.output).toBe(`PINS=${pin("0.5.0", "b")}\n`);
  });

  it("says that the record of the modules is gone, whatever pins it is given, and changes nothing", async () => {
    const installation = await recorded(true);
    const record = path.join(installation.work, "etc", "modules");
    await rm(record);
    for (const [given, answers] of [
      ["the installed", { MODULE_1: pin("0.5.0", "b") }],
      ["other", { MODULE_1: pin("0.4.0", "a") }],
      ["no", {}],
    ] as const) {
      const { code, output } = await installation.run(
        [
          'source_revision="$(git -c safe.directory="$checkout" -C "$checkout" rev-parse HEAD)"',
          // The step was done with the pin that is installed.
          `module_pins=('${pin("0.5.0", "b")}')`,
          'printf "inputs=%s\n" "$(inputs_modules)" >"$state_directory/steps/modules"',
          "resolve_modules; step_number=0; run_step modules again",
        ].join("\n"),
        { answers },
      );
      expect(code, given).toBe(1);
      expect(output, given).toContain(
        `the record of this installation's modules (${record}) is gone.`,
      );
      expect(output, given).toContain("never repairs, replaces or adopts module storage");
      expect(output, given).not.toContain("were ignored");
      expect(existsSync(record), given).toBe(false);
    }
  });

  it("still never resumes an interrupted first install with other packages", async () => {
    const installation = await recorded(false);
    const { code, output } = await installation.run(RESOLVE, {
      answers: { MODULE_1: pin("0.4.0", "a") },
    });
    expect(code).toBe(1);
    expect(output).toContain("a run never resumes with other packages");
  });

  it("keeps no pin among the answers an upgrade starts from", async () => {
    const installation = await Installation.create();
    const { code, output } = await installation.run(
      [
        "declare -gA given_answers=([MODULE_1]=1 [ORIGIN]=1)",
        "answers[MODULE_1]=pinned answers[ORIGIN]=https://church.example.org",
        'write_saved_answers; cat "$(saved_answers_file)"',
      ].join("\n"),
      { answers: {} },
    );
    expect(code, output).toBe(0);
    expect(output).toContain("ORIGIN=https://church.example.org");
    expect(output).not.toContain("MODULE_1");
  });
});

describe("which server is in charge (ADR 0136)", () => {
  /** The claims read so, for an installation that has them; `opens` is the wait after which they were. */
  const claims = (verdict: string, opens = 0) =>
    [
      'printf "1\n" >"$WORK/boot-id"; boot_id_file="$WORK/boot-id"; waits=0',
      "claims_expected() { :; }",
      `claims_check() { claims_verdict=${verdict}; claim=([state]=in-charge [name]=new-server [at]=2026-12-26T00:00:00Z); }`,
      'eval "host_$(declare -f sleep)"',
      'sleep() { waits=$((waits + 1)); echo "waited $1" >>"$WORK/calls"; ((waits != OPENS)) || claims_gate_open; host_sleep "$1"; }',
      opens === 0 ? "claims_gate_open; OPENS=0" : `OPENS=${opens}`,
      "command_maintenance_modules",
    ].join("\n");

  it("is asked before anything is started or changed, and another one leaves all as it is", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const first = await host.ask("remove", "signage");
    await host.serve("changed");
    const journal = await host.read(JOURNAL);
    await host.write("state/quiesced", "run=20261206T023000Z-0badc0de\nstopped=api audit\n");
    const id = await host.ask("remove", "signage");
    const before = await host.calls();
    const elsewhere = await host.run(claims("elsewhere"));
    expect(elsewhere.code, elsewhere.output).toBe(0);
    expect(elsewhere.output).toContain("server new-server has been in charge of instance main");
    expect(await host.told(id)).toMatchObject(failed("BUSY"));
    expect(await host.read(JOURNAL)).toBe(journal);
    expect(await host.read("state/quiesced")).toBeDefined();
    expect((await host.calls()).slice(before.length)).toEqual([]);
    // In charge itself, it finishes what was interrupted.
    const here = await host.run(claims("here"));
    expect(here.code, here.output).toBe(0);
    expect(await host.told(first)).toMatchObject({ verb: "remove" });
    await host.settled();
  });

  it("is waited for when the host has just started, five minutes at most", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    const waits = async (script: string) => {
      const before = (await host.calls()).length;
      const result = await host.run(script);
      expect(result.code, result.output).toBe(0);
      const calls = (await host.calls()).slice(before);
      const first = calls.findIndex((call) => call !== "waited 2" && call !== "slept 2");
      return calls
        .slice(0, first === -1 ? calls.length : first)
        .filter((call) => call === "waited 2").length;
    };
    await host.ask("remove", "signage");
    expect(await waits(claims("here", 3))).toBe(3);
    expect(await host.installed()).toEqual([]);
    expect(await waits(claims("here"))).toBe(0);
    await host.write("state/start/boot", "0\n");
    expect(await waits(claims("unread", 1000))).toBe(150);
    // One that has stopped here has nothing to wait for.
    await host.write("state/start/boot", "0\n");
    await host.write("state/fenced", "state=stopped\nat=2026-12-06T02:31:00Z\n");
    expect(await waits(claims("elsewhere", 1000))).toBe(0);
  });
});

describe("what answers the Dashboard: a path unit, a timer and their service", () => {
  const BASE = `ekklesia-main-${INSTALLATION.slice(0, 8)}-modules`;
  const UNITS = ["service", "path", "timer"].map((suffix) => `${BASE}.${suffix}`);
  /** systemctl: calls logged, a unit loaded while its file is there, enabled and active once told so. */
  const SYSTEMCTL = [
    "#!/usr/bin/env bash",
    'for unit; do :; done; [[ "$1" == show ]] || printf "%s\\n" "$*" >>"$WORK/systemctl-calls"',
    'case "$1" in',
    "daemon-reload | start) ;;",
    'enable) : >"$WORK/enabled-$unit" ;;',
    'disable) rm -f "$WORK/enabled-$unit" ;;',
    'is-enabled) [[ -e "$WORK/enabled-$unit" ]] && echo enabled ;;',
    'is-active) [[ -e "$WORK/enabled-$unit" ]] && echo active ;;',
    'show) case "$2" in',
    '  --property=FragmentPath) [[ ! -f "$WORK/systemd/$unit" ]] || echo "$WORK/systemd/$unit" ;;',
    '  --property=LoadState) [[ -f "$WORK/systemd/$unit" ]] && echo loaded || echo not-found ;;',
    '  --property=ActiveState) [[ -e "$WORK/enabled-$unit" ]] && echo active || echo inactive ;;',
    "  esac ;;",
    "*) exit 1 ;;",
    "esac",
    "",
  ].join("\n");
  const STEP = [
    'systemd_directory="$WORK/systemd"; runner_owner_uid="$(id -u)"',
    'source_revision="$(git -c safe.directory="$checkout" -C "$checkout" rev-parse HEAD)"',
    "act_module_requests && verify_module_requests && echo VERIFIED",
  ].join("\n");

  async function withSystemd(): Promise<Installation> {
    const installation = await Installation.create();
    for (const directory of ["systemd", `${REQUESTS}/asked`, `${REQUESTS}/told`]) {
      await mkdir(path.join(installation.work, directory), { recursive: true });
    }
    await writeFile(path.join(installation.work, "bin", "systemctl"), SYSTEMCTL);
    return installation;
  }

  it("are written, enabled and started, and only then are requests said to be answered", async () => {
    const installation = await withSystemd();
    const { code, output } = await installation.run(STEP);
    expect(code, output).toBe(0);
    expect(output).toContain("VERIFIED");
    const work = installation.work;
    expect(await installation.read(`systemd/${BASE}.path`)).toContain(
      `[Path]\nDirectoryNotEmpty=${work}/${REQUESTS}/asked\nUnit=${BASE}.service\n`,
    );
    const service = (await installation.read(`systemd/${BASE}.service`)) ?? "";
    expect(service).toContain(
      `ExecStart=${work}/etc/module-requests/runner/deploy/ekklesia-install maintenance modules --answers ${work}/etc/module-requests/answers\n`,
    );
    // It starts with the host too, so an interrupted change is dealt with first.
    expect(service).toContain("[Install]\nWantedBy=multi-user.target\n");
    expect(service).toContain("StartLimitIntervalSec=0\n");
    expect(await installation.read(`systemd/${BASE}.timer`)).toContain("OnCalendar=hourly\n");
    expect(await installation.read(`${REQUESTS}/told/ready`)).toBe("ready\n");
    // What the service runs is a copy of the installed revision's, never the checkout.
    expect(await installation.read("etc/module-requests/runner/deploy/module-catalog")).toBe(
      await readFile(path.join(repositoryRoot, "deploy", "module-catalog"), "utf8"),
    );
    expect(await installation.read("etc/module-requests/answers")).toMatch(
      /\nINSTANCE=main\nETC_ROOT=[^\n]+\nSTATE_ROOT=[^\n]+\n$/u,
    );
    expect(await installation.lines("systemctl-calls")).toEqual(
      expect.arrayContaining([
        `enable --quiet ${BASE}.service`,
        `enable --now --quiet ${BASE}.path`,
        `enable --now --quiet ${BASE}.timer`,
        `start --no-block ${BASE}.service`,
      ]),
    );
  });

  it("are written again when one was changed, and taken away whole", async () => {
    const installation = await withSystemd();
    expect((await installation.run(STEP)).code).toBe(0);
    await writeFile(
      path.join(installation.work, "systemd", `${BASE}.timer`),
      (await installation.read(`systemd/${BASE}.timer`))?.replace("hourly", "daily") ?? "",
    );
    const verify = STEP.replace("act_module_requests && ", "");
    expect((await installation.run(verify)).output).not.toContain("VERIFIED");
    expect((await installation.run(STEP)).output).toContain("VERIFIED");
    const removed = await installation.run(
      'systemd_directory="$WORK/systemd"\nremove_module_units && remove_module_units',
    );
    expect(removed.code, removed.output).toBe(0);
    // Each is disabled, or systemd would go on wanting a unit that isn't there.
    for (const unit of UNITS) {
      expect(await installation.exists(`enabled-${unit}`), unit).toBe(false);
    }
    for (const left of [
      ...UNITS.map((unit) => `systemd/${unit}`),
      "etc/module-requests",
      `${REQUESTS}/told/ready`,
    ]) {
      expect(await installation.exists(left), left).toBe(false);
    }
  });

  it("never replace a unit someone else wrote", async () => {
    for (const unit of UNITS) {
      const installation = await withSystemd();
      await writeFile(path.join(installation.work, "systemd", unit), "[Unit]\n");
      const { code, output } = await installation.run(STEP);
      expect(code, unit).toBe(1);
      expect(output, unit).toContain("that this installation did not write");
      expect(await installation.read(`systemd/${unit}`), unit).toBe("[Unit]\n");
      expect(await installation.exists(`${REQUESTS}/told/ready`), unit).toBe(false);
    }
  });

  it("don't exist on a host without systemd, where nothing is said to answer", async () => {
    const installation = await withSystemd();
    const { code, output } = await installation.run(
      `has_systemd() { return 1; }\n${STEP}\nmodule_requests_description`,
    );
    expect(code, output).toBe(0);
    expect(output).toContain("this host has no systemd, so modules are not added in the Dashboard");
    expect(await installation.exists(`${REQUESTS}/told/ready`)).toBe(false);
  });
});

describe("a command started while the host looks for modules", () => {
  // The support file stubs the lock: the real one, from the installer.
  const LOCK = [
    'lock_file="$WORK/lock"; etc_root="$WORK"',
    'eval "$(sed -n "/^take_lock() {/,/^}/p" "$WORK/installer.sh")"',
  ].join("\n");
  const holding = (who: string, seconds: string) =>
    `(exec 9>>"$WORK/lock"; flock 9; printf '%s' '${who}' >"$WORK/lock"; : >"$WORK/held"; command sleep ${seconds}) & until [[ -e "$WORK/held" ]]; do command sleep 0.05; done`;

  it("waits for it, and is refused at once by any other run", async () => {
    const waits = await Installation.create();
    const waited = await waits.run(
      `${LOCK}\n${holding("maintenance modules\n", "1.5")}\ntake_lock && echo TAKEN`,
    );
    expect(waited.code, waited.output).toBe(0);
    expect(waited.output).toContain(
      "Instance main's modules are being looked for or changed; waiting for that to end.",
    );
    expect(waited.output).toContain("TAKEN");
    // Its own run now holds it, and nobody waits for that.
    expect(await waits.read("lock")).toBe("");
    const refused = await (await Installation.create()).run(
      `${LOCK}\n${holding("", "1.5")}\ntake_lock && echo TAKEN`,
    );
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("another run of the installer holds instance main's lock.");
    expect(refused.output).not.toContain("waiting");
  });
});

describe("what is told, as Core reads it", () => {
  it("is what Core's reader is tested with: every kind of finding", async () => {
    const host = await ModuleHost.create([SIGNAGE], ["signage", "calendar", "countdown", "people"]);
    await host.release({ ...SIGNAGE, version: "0.5.0", release: ["prerelease"] });
    await host.write(
      "etc/composition",
      `kind=release\nrevision=${REVISION}\ninstalled-as-prerelease=true\n`,
    );
    await host.release(CALENDAR);
    await host.release({ id: "countdown", requires: ["people"] });
    await host.release({ id: "people", suits: "no" });
    await host.ask("look");
    await host.serve();
    expect(await host.found()).toEqual([
      "signage 0.5.0 ready",
      "calendar 0.1.0 ready",
      "countdown 0.1.0 needs-module",
      "people 0.1.0 needs-platform",
    ]);
    expect(settledText((await host.read(`${REQUESTS}/told/modules.json`)) ?? "")).toBe(
      await readFile(path.join(TOLD, "findings.jsonl"), "utf8"),
    );
  });

  it("gives no reason or step Core doesn't know", async () => {
    const installer = await readFile(
      path.join(repositoryRoot, "deploy", "ekklesia-install"),
      "utf8",
    );
    const known = await readFile(path.join(TOLD, "statuses.jsonl"), "utf8");
    const told = (pattern: RegExp) =>
      new Set([...installer.matchAll(pattern)].map((match) => match[1]));
    const reasons = told(/\bmodule_refuse ([A-Z_]+) /gu);
    expect(reasons.size).toBeGreaterThan(5);
    for (const reason of [...reasons, "BUSY", "FAILED", "NOT_STARTED", "NOT_UNDONE"]) {
      expect(known, reason).toContain(`"reason":"${reason}"`);
    }
    const steps = told(/\btell_module_request working ([a-z]+)$/gmu);
    expect(steps.size).toBeGreaterThan(3);
    for (const step of steps) {
      expect(known, step).toContain(`"step":"${step}"`);
    }
  });
});
