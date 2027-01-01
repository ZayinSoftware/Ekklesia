import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { Installation, repositoryRoot } from "./backup-test-support.js";

/**
 * An installation whose modules the Dashboard changes (ADR 0143), for the tests of `ekklesia-install
 * maintenance modules`: Docker, the image and GitHub stood in for by tests/fixtures/module-requests/host.sh.
 */

export const execFileAsync = promisify(execFile);
const HOST = path.join(repositoryRoot, "tests", "fixtures", "module-requests", "host.sh");
export const REVISION = "5f1e0c4b7a6d5f1e0c4b7a6d5f1e0c4b7a6d5f1e";
export const REQUESTS = "state/module-requests";
export const JOURNAL = "state/module-change.journal";

export const digest = (letter: string): string => letter.repeat(64);
export const TOLD = path.join(repositoryRoot, "core", "tests", "fixtures", "module-requests");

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
    readonly offer?: {
      readonly module: { readonly id: string; readonly version: string };
      readonly returns: readonly string[];
      readonly back?: true;
    };
    readonly module?: { readonly id: string; readonly version: string };
  }[];
  readonly back: readonly {
    readonly digest: string;
    readonly offer: {
      readonly module: string;
      readonly version: string;
      readonly replaces: string;
      readonly returns: readonly string[];
    };
  }[];
  readonly left: readonly { readonly id: string; readonly version: string }[];
}

/** With what differs from run to run as the fixtures have it. */
export const settledText = (text: string): string =>
  text
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/gu, "2026-12-27T03:10:00Z")
    .replaceAll(/"digest":"[0-9a-f]{64}"/gu, `"digest":"${digest("d")}"`)
    .replaceAll(/("repository":"[^"]+","sha256":)"[0-9a-f]{64}"/gu, `$1"${digest("5")}"`);

export interface FakeModule {
  readonly id: string;
  readonly version?: string;
  readonly target?: string;
  /** It is made for another platform: a newer one, or older ones. */
  readonly needs?: "newer" | "older";
  /** The images that don't run it: another release of the platform's. */
  readonly refusedBy?: readonly string[];
  readonly requires?: readonly string[];
  readonly migrations?: readonly string[];
  /** The earlier versions that can work with whatever it stores. */
  readonly readableBy?: readonly string[];
  /** What else it says of itself, or instead (Core's `describeModule`). */
  readonly says?: Readonly<Record<string, unknown>>;
  /** How it misbehaves (host.sh). */
  readonly flags?: readonly string[];
  /** How its release does: `prerelease`, `no-answer`, `unauthorized`, `unpublished`. */
  readonly release?: readonly string[];
}

export const CALENDAR: FakeModule = {
  id: "calendar",
  migrations: [`calendar:0000_events@${digest("a")}`, `calendar:0001_places@${digest("b")}`],
};

/** The one permission each of them declares, as Core's `describe-module-package` says it. */
export const readPermission = (id: string) => ({
  id: `${id}.read`,
  baseline: "restricted",
  description: "Read it.",
  scopes: [],
  implies: [],
  relationshipGrantable: false,
});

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
      target,
      platform: ">=0.2.12 <0.3.0",
      access: [{ kind: "files" }],
      permissions: [readPermission(id)],
      ...module.says,
    })}\n`,
  );
  for (const [file, lines] of [
    ["needs", module.needs === undefined ? undefined : [module.needs]],
    ["refused-by", module.refusedBy],
    ["requires", module.requires],
    ["migrations", module.migrations],
    ["readable-by", module.readableBy === undefined ? undefined : [module.readableBy.join(" ")]],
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

export class ModuleHost {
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
      "logins",
      `${installed
        .map(({ id }) => id)
        .sort()
        .join(" ")}\n`,
    );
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
    await mkdir(path.dirname(this.path(file)), { recursive: true });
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
    // The same as one Core's reader is tested with, but for what was asked and of which modules.
    const like = (line: string) =>
      settledText(line.trim())
        .replace(/"verb":"[a-z]+"/u, '"verb":""')
        .replaceAll(/"(module|blockedBy)":"[a-z-]+"/gu, '"$1":""');
    expect(known.map(like), text).toContain(like(text));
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

  /** Going back to the version before, asked for as approved. */
  async askToGoBack(id: string): Promise<string> {
    const back = (await this.findings()).back.find(({ offer }) => offer.module === id);
    expect(back, `an offer to go back to ${id}'s version before`).toBeDefined();
    return this.ask("back", id, back?.digest);
  }

  /** The offer looked for, asked for as approved, and what became of it. */
  async install(id: string, verb: "install" | "update" = "install"): Promise<Told> {
    const request = await this.askForOffered(verb, id);
    await this.serve();
    return this.told(request);
  }

  /** The same, but only asked. */
  async askForOffered(verb: "install" | "update", id: string): Promise<string> {
    await this.ask("look");
    await this.serve();
    return this.ask(verb, id, await this.offer(id));
  }

  /** One request, and what became of it. */
  async change(verb: "remove" | "restart", id: string): Promise<Told> {
    const request = await this.ask(verb, id);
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

  /** Nothing of a change is left: no journal, nothing it held, the API running and its door open, and a
   * database login for each installed module and no other. */
  async settled(): Promise<void> {
    expect(await this.read("logins")).toBe(`${(await this.installed()).join(" ")}\n`);
    expect(await this.read(JOURNAL)).toBeUndefined();
    expect(await this.installation.exists(`${REQUESTS}/told/closed`)).toBe(false);
    expect(await this.installation.exists("state/module-change")).toBe(false);
    expect(await this.read("api")).toBe("running\n");
  }
}

export const SIGNAGE: FakeModule = {
  id: "signage",
  version: "0.4.0",
  migrations: [`signage:0000_channels@${digest("c")}`],
};
export const failed = (reason: string, blockedBy: string | null = null) => ({
  state: "failed",
  step: null,
  reason,
  blockedBy,
});
export const DONE = { state: "done", step: null, reason: null, blockedBy: null };
