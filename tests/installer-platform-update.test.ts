import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeScratch, repositoryRoot } from "./backup-test-support.js";
import {
  CALENDAR,
  digest,
  type FakeModule,
  ModuleHost,
  REQUESTS,
  REVISION,
  SIGNAGE,
} from "./module-host-test-support.js";

/**
 * Updating the platform from the Dashboard (ADR 0152 §2, §3, §11), the server's part: `ekklesia-install
 * maintenance update-prepare` and `update-planned`, and what may be asked, with Docker, GitHub and systemd stood in
 * for by tests/fixtures/platform-update/host.sh:
 *
 * - which release is got ready, and what stands in the way of it;
 * - the offer, what is told of it, exactly as Core's reader is tested with
 *   (core/tests/fixtures/platform-update, core/tests/platform-update.test.ts);
 * - what an owner approves, that it can be cancelled until it begins, and that nothing else is ever begun;
 * - the plan: its timer, its two hours, and what became of it.
 *
 * What an update does once it has begun: tests/installer-update-trial.test.ts.
 */

afterAll(removeScratch);

const HOST = path.join(repositoryRoot, "tests", "fixtures", "platform-update", "host.sh");
const TOLD = path.join(repositoryRoot, "core", "tests", "fixtures", "platform-update");
const FROM = "0.2.15";
const TO = "0.2.16";
/** The image of the release that is got ready. */
const NEXT = "ekklesia-main:release-0f3c2a1b-upgrade";
const IMAGE = (name: string, letter: string) => `${name}@sha256:${digest(letter)}`;

interface Release {
  readonly facts?: readonly string[];
  readonly flags?: readonly string[];
  readonly migrations?: readonly string[];
}
interface Offer {
  readonly from: { readonly version: string };
  readonly to: { readonly version: string };
  readonly images: readonly string[];
  readonly modules: readonly {
    readonly id: string;
    readonly version: string;
    readonly change: string;
    readonly to: { readonly module: { readonly version: string } } | null;
  }[];
  readonly migrations: readonly { readonly id: string }[];
}
interface Offered {
  readonly digest: string;
  readonly offer: Offer;
}
interface State {
  readonly installed: string;
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  readonly state: string;
  readonly version: string | null;
  readonly blockedBy: readonly { readonly reason: string; readonly modules: readonly string[] }[];
  readonly offer: Offered | null;
  readonly only: Offered | null;
  readonly plan: { readonly id: string; readonly version: string; readonly at: string } | null;
  readonly running: { readonly version: string; readonly step: string } | null;
  readonly last: {
    readonly id: string | null;
    readonly version: string;
    readonly result: string;
    readonly reason: string | null;
    readonly modules: readonly string[];
  } | null;
  readonly ended: readonly {
    readonly id: string;
    readonly version: string | null;
    readonly result: string;
    readonly reason: string | null;
  }[];
}

/** With what differs from run to run as the fixtures have it. */
const settled = (text: string): string =>
  text
    .trim()
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/gu, "2026-12-30T09:00:00Z")
    .replaceAll(/"digest":"[0-9a-f]{64}"/gu, `"digest":"${digest("d")}"`)
    // A module's package is made anew here, so its digest says who made it, and with which tar.
    .replaceAll(/("repository":"[^"]+","sha256":)"[0-9a-f]{64}"/gu, `$1"${digest("5")}"`);

class PlatformHost {
  private asked = 0;
  private constructor(readonly modules: ModuleHost) {}

  static async create(installed: readonly FakeModule[] = [SIGNAGE]): Promise<PlatformHost> {
    const host = new PlatformHost(await ModuleHost.create(installed));
    const { modules } = host;
    for (const directory of ["platform", "units"]) await mkdir(modules.path(directory));
    await modules.write(
      "etc/composition",
      `kind=release\nversion=${FROM}\nrevision=${REVISION}\nmanifest-sha256=${digest("9")}\nrepository=https://github.com/example-org/platform\ninstalled-as-prerelease=false\n`,
    );
    await modules.write(
      "etc/answers",
      `INSTANCE=main\nETC_ROOT=${modules.installation.work}\nSTATE_ROOT=${modules.path("state-root")}\n`,
    );
    await modules.write("etc/module-requests/answers", "INSTANCE=main\n");
    await modules.write("state/backup-status", "result=succeeded\n");
    await modules.write(
      "compose.yaml",
      `services:\n  postgres:\n    image: ${IMAGE("postgres:18.4", "1")}\n  object-storage:\n    image: ${IMAGE("store:4", "2")}\n`,
    );
    await modules.write("Dockerfile", `FROM ${IMAGE("node:24", "3")} AS build\n`);
    await modules.write(`${REQUESTS}/told/ready`, "ready\n");
    await mkdir(modules.path("runner/deploy"), { recursive: true });
    await modules.write("runner/deploy/compose.yaml", (await modules.read("compose.yaml")) ?? "");
    const { code, output } = await host.run(
      'for step in "${STEPS[@]}"; do printf "inputs=x\\n" >"$(step_marker "$step")"; done; act_update_units',
    );
    expect(code, output).toBe(0);
    await rm(modules.path("calls"));
    return host;
  }

  async run(script: string): Promise<{ code: number | null; output: string }> {
    return this.modules.run(`source ${JSON.stringify(HOST)}\n${script}`);
  }

  private async command(script: string): Promise<string> {
    const { code, output } = await this.run(script);
    expect(code, output).toBe(0);
    return output;
  }
  readonly prepare = () => this.command("command_maintenance_update_prepare");
  readonly planned = () => this.command("command_maintenance_update_planned");
  readonly serve = () => this.command("command_maintenance_modules");

  async release(version: string, release: Release = {}): Promise<void> {
    const directory = this.modules.path(`platform/${version}`);
    await mkdir(directory, { recursive: true });
    const lines = (list: readonly string[]) => list.map((line) => `${line}\n`).join("");
    await writeFile(
      path.join(directory, "facts"),
      lines(["update=stated", ...(release.facts ?? [`update-from=${FROM}`])]),
    );
    for (const flag of release.flags ?? []) await writeFile(path.join(directory, flag), "");
    if (release.migrations !== undefined) {
      await writeFile(path.join(directory, "migrations"), lines(release.migrations));
    }
  }

  /** What is told, which Core's reader is tested with, but for what differs from run to run. */
  async state(): Promise<State> {
    await known("states", (await this.modules.read(`${REQUESTS}/told/update.json`)) ?? "");
    return this.stated();
  }
  private async stated(): Promise<State> {
    return JSON.parse((await this.modules.read(`${REQUESTS}/told/update.json`)) ?? "") as State;
  }
  async told(id: string): Promise<{ verb: string; state: string; reason: string | null }> {
    const text = (await this.modules.read(`${REQUESTS}/told/${id}`)) ?? "";
    await known("statuses", text);
    return JSON.parse(text) as { verb: string; state: string; reason: string | null };
  }

  /** Asks as the API does, and answers with the request's id. */
  async ask(...words: readonly string[]): Promise<string> {
    this.asked += 1;
    const id = this.asked.toString(16).padStart(32, "a");
    const name = `${REQUESTS}/asked/${[id, ...words].join(".")}`;
    await this.modules.write(name, "");
    // By this server's clock, which some tests put forward; each a moment after the one before.
    const now = (Date.now() + this.asked) / 1000 + Number((await this.modules.read("skew")) ?? 0);
    await utimes(this.modules.path(name), now, now);
    return id;
  }
  /** A release that is ready, and its offer. */
  async ready(release: Release = {}): Promise<string> {
    await this.release(TO, release);
    await this.prepare();
    return this.offered();
  }
  async offered(): Promise<string> {
    const state = await this.state();
    expect(state).toMatchObject({ state: "ready", version: TO, blockedBy: [] });
    return state.offer?.digest ?? "";
  }
  async plan(...words: readonly string[]): Promise<string> {
    const id = await this.ask(...words);
    await this.serve();
    expect(await this.told(id)).toMatchObject({ state: "done", reason: null });
    return id;
  }
  /** How each one ended that the audit isn't known to have yet: the plan's id, how, and why. */
  async ended(): Promise<readonly (readonly [string, string, string | null])[]> {
    return (await this.stated()).ended.map(({ id, reason, result }) => [id, result, reason]);
  }
  /** Answers, as the API does, that the audit has it. */
  async recorded(id: string): Promise<void> {
    await this.modules.write(`${REQUESTS}/asked/${id}.platform-recorded`, "");
  }
  /** Fewer at once than the installer's own number, so that a few are already more than one time takes. */
  async atOnce(limits: Readonly<Record<string, number>>): Promise<void> {
    let installer = (await this.modules.read("installer.sh")) ?? "";
    for (const [name, most] of Object.entries(limits)) {
      const own = new RegExp(`^readonly ${name}=64$`, "mu");
      expect(installer).toMatch(own);
      installer = installer.replace(own, `readonly ${name}=${String(most)}`);
    }
    await this.modules.write("installer.sh", installer);
  }
  async later(seconds: number): Promise<void> {
    const skew = Number((await this.modules.read("skew")) ?? 0);
    await this.modules.write("skew", `${skew + seconds}\n`);
  }
  async calls(): Promise<string[]> {
    return this.modules.calls();
  }
  async history(): Promise<string[]> {
    return this.modules.installation.lines("state/history");
  }
  async record(): Promise<unknown> {
    return JSON.parse((await this.modules.read("state/installation.json")) ?? "") as unknown;
  }
  async timer(): Promise<string> {
    return (await this.modules.read("units/ekklesia-main-0f3c2a1b-update.timer")) ?? "";
  }
}

/** The same as one that Core's reader is tested with, but for what differs from run to run. */
async function known(file: string, text: string): Promise<void> {
  const lines = (await readFile(path.join(TOLD, `${file}.jsonl`), "utf8")).split("\n");
  expect(lines, text).toContain(settled(text));
}

/** A moment as a part of a request's name. */
const moment = (inSeconds: number): string =>
  `${new Date(Date.now() + inSeconds * 1000).toISOString().slice(0, 19).replaceAll(/[-:]/gu, "")}Z`;

describe("getting a release ready", () => {
  it("verifies it, builds it, checks it, and offers exactly that", async () => {
    const host = await PlatformHost.create([SIGNAGE, CALENDAR]);
    const approved = await host.ready({ migrations: [`core:0043_more@${digest("7")}`] });
    const state = await host.state();
    expect(state).toMatchObject({ installed: FROM, plan: null, running: null, last: null });
    // Nothing becomes of the modules, so there is one way to do it.
    expect(state.only).toBeNull();
    expect(state.completeAt).toBe(state.lookedAt);
    expect(state.offer?.offer).toMatchObject({
      from: { version: FROM },
      to: { version: TO },
      modules: [
        { id: "calendar", version: "0.1.0", change: "keep", to: null },
        { id: "signage", version: "0.4.0", change: "keep", to: null },
      ],
      migrations: [{ id: "core:0043_more" }],
    });
    // The one that was built, by its id, and each that it names.
    expect(state.offer?.offer.images.map((image) => image.replace(/@?sha256:.*/u, ""))).toEqual([
      "",
      "node:24",
      "postgres:18.4",
      "store:4",
    ]);
    // What an owner approves is the SHA-256 of the offer's own bytes.
    const { output } = await host.run('sha256sum <"$(update_offer_file offer.json)"');
    expect(output.slice(0, 64)).toBe(approved);
    expect(await readdir(host.modules.path("."))).not.toContainEqual(
      expect.stringMatching(/^\.main\.prepare\./u),
    );
  });

  it("makes the same offer again as long as everything is the same, without building again", async () => {
    const host = await PlatformHost.create();
    const first = await host.ready();
    await host.prepare();
    expect(await host.offered()).toBe(first);
    expect((await host.calls()).filter((call) => call.startsWith("built"))).toEqual([
      `built ${TO}`,
    ]);
    // Another module is another offer.
    await host.modules.write(
      "etc/modules",
      ((await host.modules.read("etc/modules")) ?? "").replace("signage 0.4.0", "signage 0.4.1"),
    );
    await host.prepare();
    expect(await host.offered()).not.toBe(first);
  });

  it("goes on offering what is ready while it looks again", async () => {
    const host = await PlatformHost.create();
    const first = await host.ready();
    await rm(host.modules.path("image"));
    await host.modules.write("while-built", `cp -- "$(update_told_file)" "$WORK/told-meanwhile"\n`);
    await host.prepare();
    const meanwhile = JSON.parse((await host.modules.read("told-meanwhile")) ?? "") as State;
    expect(meanwhile).toMatchObject({ state: "ready", offer: { digest: first } });
  });

  it("says that it is at work on a new one", async () => {
    const host = await PlatformHost.create();
    await host.release(TO);
    await host.modules.write(
      "while-built",
      `cp -- "$(update_told_file)" "$WORK/told-meanwhile"\n(exec 9>>"$lock_file" && flock -n 9) && echo free >"$WORK/lock-meanwhile"\n`,
    );
    await host.prepare();
    const meanwhile = (await host.modules.read("told-meanwhile")) ?? "";
    await known("states", meanwhile);
    expect(JSON.parse(meanwhile)).toMatchObject({ state: "preparing", version: TO, offer: null });
    // Neither a backup nor a change of the modules waits for a build.
    expect(await host.modules.read("lock-meanwhile")).toBe("free\n");
  });

  it("finds nothing newer", async () => {
    const host = await PlatformHost.create();
    await host.release("0.2.14");
    await host.release(FROM);
    await host.prepare();
    expect(await host.state()).toMatchObject({ state: "current", version: null, offer: null });
  });

  it("takes the newest that can be reached from here", async () => {
    const host = await PlatformHost.create();
    await host.release("0.2.16");
    await host.release("0.2.17");
    await host.release("0.2.18", { facts: ["update-from=0.2.17"] });
    await host.release("0.2.19", { flags: ["unpublished"] });
    await host.release("0.2.20", { flags: ["unauthorized"] });
    await host.release("0.2.21-rc.1", { flags: ["prerelease"] });
    await host.release("0.3.0", {
      facts: [`update-from=${FROM}`, "update-attended=it needs another disk"],
    });
    await host.prepare();
    expect(await host.state()).toMatchObject({ state: "ready", version: "0.2.17" });
  });

  it("looks no further back than a few", async () => {
    const host = await PlatformHost.create();
    for (let patch = 16; patch < 26; patch += 1) {
      await host.release(`0.2.${patch}`, { facts: ["update-from=0.2.1"] });
    }
    await host.prepare();
    expect(await host.state()).toMatchObject({
      state: "blocked",
      version: "0.2.25",
      blockedBy: [{ reason: "ATTENDED", modules: [] }],
    });
    expect((await host.calls()).filter((call) => call.startsWith("asked about"))).toHaveLength(5);
  });

  it.each<[string, string, Release | string, { reason: string; modules: string[] }[]]>([
    [
      "it says itself that somebody has to be at the server",
      TO,
      { facts: [`update-from=${FROM}`, "update-attended=it needs another disk"] },
      [{ reason: "ATTENDED", modules: [] }],
    ],
    ["it doesn't say", TO, { facts: [] }, [{ reason: "ATTENDED", modules: [] }]],
    ["it can't be built", TO, { flags: ["does-not-build"] }, [{ reason: "FAILED", modules: [] }]],
    ["it is refused", TO, { flags: ["does-not-verify"] }, [{ reason: "FAILED", modules: [] }]],
    ["Doctor finds something", TO, "not-well", [{ reason: "NOT_WELL", modules: [] }]],
    ["backups aren't set up", TO, "no-backups", [{ reason: "NO_BACKUPS", modules: [] }]],
    ["the backup place is away", TO, "backup-away", [{ reason: "BACKUP", modules: [] }]],
    ["the disk is too full for the copy", TO, "no-room", [{ reason: "NO_SPACE", modules: [] }]],
    [
      "the disk is too full for the image",
      TO,
      "no-docker-room",
      [{ reason: "NO_SPACE", modules: [] }],
    ],
    ["another server is in charge", TO, "elsewhere", [{ reason: "ELSEWHERE", modules: [] }]],
  ])("says what is in the way when %s", async (_, version, how, blockedBy) => {
    const host = await PlatformHost.create([SIGNAGE, CALENDAR]);
    await host.release(version, typeof how === "string" ? {} : how);
    if (typeof how === "string") await host.modules.write(how, "");
    await host.prepare();
    expect(await host.state()).toMatchObject({ state: "blocked", version, blockedBy, offer: null });
    // Once it isn't there any more, the next look finds it ready.
    if (typeof how === "string") {
      await rm(host.modules.path(how));
      await host.prepare();
      await host.offered();
    }
  });

  it("says each thing that is in the way once", async () => {
    const host = await PlatformHost.create();
    await host.release(TO);
    await host.modules.write("not-well", "");
    await host.modules.write("backup-away", "");
    await host.modules.write("state/backup-status", "result=failed\n");
    await host.prepare();
    expect((await host.state()).blockedBy.map(({ reason }) => reason)).toEqual([
      "NOT_WELL",
      "BACKUP",
    ]);
  });

  it("keeps what it knows when nobody answers, and says since when", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const before = await host.state();
    await host.later(86_400);
    await host.modules.write("offline", "");
    const look = await host.ask("platform-look");
    await host.serve();
    await host.prepare();
    expect(await host.told(look)).toEqual(
      expect.objectContaining({ verb: "platform-look", state: "failed", reason: "FAILED" }),
    );
    const after = await host.state();
    expect(after.offer?.digest).toBe(offer);
    expect(after.completeAt).toBe(before.completeAt);
    expect(after.lookedAt).not.toBe(before.lookedAt);
  });

  it("doesn't take one release for another when one gives no answer", async () => {
    const host = await PlatformHost.create();
    await host.release("0.2.16");
    await host.release("0.2.17", { flags: ["no-answer"] });
    await host.prepare();
    expect(await host.state()).toMatchObject({ state: "current", version: null, completeAt: null });
  });

  it("takes nothing it finds for another installed release than this one", async () => {
    const host = await PlatformHost.create();
    await host.ready();
    await host.modules.write(
      "etc/composition",
      ((await host.modules.read("etc/composition")) ?? "")
        .replace(FROM, TO)
        .replace(REVISION, "8".repeat(40)),
    );
    await host.modules.write("etc/module-requests/revision", `revision=${"8".repeat(40)}\n`);
    await host.serve();
    expect(await host.state()).toMatchObject({ installed: TO, state: "current", offer: null });
  });

  it("isn't done for a development build, which is told nothing", async () => {
    const host = await PlatformHost.create();
    await host.release(TO);
    await host.modules.write("etc/composition", `kind=development\nrevision=${REVISION}\n`);
    await host.prepare();
    expect(await host.modules.read(`${REQUESTS}/told/update.json`)).toBeUndefined();
    expect(await host.calls()).toEqual([]);
    const id = await host.ask("platform-look");
    await host.serve();
    expect(await host.told(id)).toMatchObject({ state: "failed", reason: "FAILED" });
  });
});

describe("the modules, with an update (ADR 0176)", () => {
  const MORE = `calendar:0002_more@${digest("2")}`;
  const PLATFORM = `core:0043_more@${digest("7")}`;
  /** One that the new release doesn't run as it is. */
  const old = (module: FakeModule): FakeModule => ({ ...module, refusedBy: [NEXT] });
  /** Its next version, which says of itself what the new release's image understands. */
  const next = (module: FakeModule, version: string, more: Partial<FakeModule> = {}) => ({
    ...module,
    refusedBy: [],
    says: {
      access: [{ kind: "files" }, { kind: "module", module: "signage", required: false }],
      icon: "calendar",
      name: `The ${module.id}`,
    },
    version,
    ...more,
  });
  const NEWER = next(CALENDAR, "0.2.0", { migrations: [...(CALENDAR.migrations ?? []), MORE] });
  /** These modules, and these releases of modules. */
  const hostWith = async (
    installed: readonly FakeModule[],
    releases: readonly FakeModule[] = [],
  ): Promise<PlatformHost> => {
    const host = await PlatformHost.create(installed);
    for (const id of ["signage", "calendar"]) await mkdir(host.modules.path(`releases/${id}`));
    for (const module of releases) await host.modules.release(module);
    return host;
  };
  /** What becomes of each module: `<id> <change> <to which version>`. */
  const becomes = (offered: Offered | null | undefined) =>
    offered?.offer.modules.map(({ change, id, to }) =>
      [id, change, ...(to === null ? [] : [to.module.version])].join(" "),
    );
  const migrations = (offered: Offered | null | undefined) =>
    offered?.offer.migrations.map(({ id }) => id);
  const looks = async (host: PlatformHost) =>
    (await host.calls()).filter((call) => /^listed .*(?:calendar|signage)$/u.test(call)).length;

  it("brings along each one's newest version that suits it, and offers it with every module as it is, too", async () => {
    const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
    const offer = await host.ready({ migrations: [PLATFORM] });
    const state = await host.state();
    expect(becomes(state.offer)).toEqual(["calendar update 0.2.0", "signage keep"]);
    expect(migrations(state.offer)).toEqual(["core:0043_more", "calendar:0002_more"]);
    // As it is installed, and what takes its place.
    expect(state.offer?.offer.modules[0]).toMatchObject({
      version: "0.1.0",
      to: {
        migrations: [{ id: "calendar:0002_more" }],
        replaces: "0.1.0",
        repository: "https://github.com/example-org/calendar",
      },
    });
    expect(becomes(state.only)).toEqual(["calendar keep", "signage keep"]);
    expect(migrations(state.only)).toEqual(["core:0043_more"]);
    expect(state.only?.digest).not.toBe(offer);
    // The same again, as long as it is.
    await host.prepare();
    expect(await host.offered()).toBe(offer);
    expect((await host.state()).only).toEqual(state.only);
  });

  it("offers it only with them where it refuses one as it is", async () => {
    const host = await hostWith([SIGNAGE, old(CALENDAR)], [NEWER, next(SIGNAGE, "0.5.0")]);
    await host.ready();
    const state = await host.state();
    expect(becomes(state.offer)).toEqual(["calendar update 0.2.0", "signage update 0.5.0"]);
    expect(state.only).toBeNull();
  });

  it("isn't stopped by one that has no version for it: that one is left out, and what needs it", async () => {
    const host = await hostWith([old(SIGNAGE), { ...CALENDAR, requires: ["signage"] }]);
    await host.ready();
    const state = await host.state();
    expect(becomes(state.offer)).toEqual(["calendar without", "signage without"]);
    expect(state.only).toBeNull();
  });

  it("leaves out one that isn't in its catalog, also where it would accept it as it is", async () => {
    const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
    await host.modules.write(
      "runner/deploy/module-catalog",
      "calendar https://github.com/example-org/calendar\n",
    );
    await host.ready();
    const state = await host.state();
    expect(becomes(state.offer)).toEqual(["calendar update 0.2.0", "signage without"]);
    // It would refuse to start with it: that is no way to choose.
    expect(state.only).toBeNull();
  });

  it("says no module has no version for it when that couldn't be asked", async () => {
    const host = await hostWith([old(SIGNAGE), CALENDAR]);
    await host.release(TO);
    await host.modules.write("modules-offline", "");
    await host.prepare();
    expect(await host.state()).toMatchObject({
      state: "blocked",
      version: TO,
      blockedBy: [{ reason: "FAILED", modules: [] }],
    });
    await rm(host.modules.path("modules-offline"));
    await host.prepare();
    expect(becomes((await host.state()).offer)).toEqual(["calendar keep", "signage without"]);
  });

  it("needs no answer about the modules where they suit it as they are", async () => {
    const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
    await host.modules.write("modules-offline", "");
    await host.ready();
    expect(becomes((await host.state()).offer)).toEqual(["calendar keep", "signage keep"]);
  });

  it("goes on offering the version that it had found while GitHub doesn't answer about modules", async () => {
    const host = await hostWith([SIGNAGE, old(CALENDAR)], [NEWER]);
    const offer = await host.ready();
    await host.modules.write("modules-offline", "");
    await host.prepare();
    expect(await host.offered()).toBe(offer);
  });

  it("doesn't say what becomes of them when that can't be said", async () => {
    // It refuses them for a reason that names none.
    const host = await hostWith([SIGNAGE, { ...CALENDAR, flags: ["clashes"] }]);
    await host.release(TO);
    await host.prepare();
    expect(await host.state()).toMatchObject({
      state: "blocked",
      blockedBy: [{ reason: "FAILED", modules: [] }],
    });
  });

  it("leaves every module as it is when their updates don't go with it", async () => {
    const host = await hostWith(
      [SIGNAGE, CALENDAR],
      [next(CALENDAR, "0.2.0", { flags: ["plan-fails"] })],
    );
    await host.ready();
    const state = await host.state();
    expect(becomes(state.offer)).toEqual(["calendar keep", "signage keep"]);
    expect(state.only).toBeNull();
  });

  it("asks about none where none is installed", async () => {
    const host = await hostWith([], [NEWER]);
    await host.ready();
    const state = await host.state();
    expect(state.offer?.offer.modules).toEqual([]);
    expect(state.only).toBeNull();
    expect(await looks(host)).toBe(0);
  });

  /** The plan that was made with that offer, at its time. */
  const updated = async (host: PlatformHost, offer: string | undefined) => {
    const skew = Number((await host.modules.read("skew")) ?? 0);
    const id = await host.plan("platform-at", offer ?? "", moment(skew + 3600));
    await host.later(3600);
    return id;
  };

  it("changes them with it when that is what was approved, by what was kept: nothing is asked", async () => {
    const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
    const id = await updated(host, await host.ready());
    // One came out since, which nobody has approved.
    await host.modules.release(next(CALENDAR, "0.3.0"));
    const looked = await looks(host);
    await host.modules.write(
      "while-updated",
      'cp -- "$(upgrade_journal_file)" "$WORK/journal-then"; ls "$(update_offer_file modules)/incoming" >"$WORK/incoming-then"\n',
    );
    await host.modules.write("ends", "installed");
    await host.planned();
    expect(await looks(host)).toBe(looked);
    // Its package was verified once more before anything was stopped.
    const calls = await host.calls();
    const verified = calls.lastIndexOf("image verify-module-package");
    expect(verified).toBeGreaterThan(0);
    expect(verified).toBeLessThan(calls.indexOf(`BEGAN ${TO}, the lock is held`));
    expect(await host.modules.read("incoming-then")).toBe("calendar\n");
    const journal = (await host.modules.read("journal-then")) ?? "";
    expect(journal).toContain("\nmodules=along\n");
    expect(journal).toContain(`\nplan=${id}\n`);
    expect(await host.state()).toMatchObject({ installed: TO, offer: null, only: null });
    // What was kept for it is over with it.
    expect(await readdir(host.modules.path("state/update-offer"))).not.toContain("modules");
  });

  it("changes only the platform when that is what was approved", async () => {
    const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
    await host.ready();
    await updated(host, (await host.state()).only?.digest);
    await host.modules.write(
      "while-updated",
      'cp -- "$(upgrade_journal_file)" "$WORK/journal-then"\n',
    );
    await host.planned();
    expect(await host.modules.read("journal-then")).not.toContain("modules=");
    expect(await host.calls()).not.toContain("image verify-module-package");
  });

  it.each<[string, (host: PlatformHost) => Promise<void>, string]>([
    [
      "one of them was changed since",
      async (host) =>
        host.modules.write(
          "etc/modules",
          ((await host.modules.read("etc/modules")) ?? "").replace(
            "signage 0.4.0",
            "signage 0.4.1",
          ),
        ),
      "CHANGED",
    ],
    [
      "it can't be said any more what becomes of them",
      (host) => host.modules.write("state/modules/signage/clashes", ""),
      "FAILED",
    ],
    [
      "a package that was kept isn't what it was",
      (host) =>
        host.modules.write(
          "state/update-offer/modules/calendar/package/calendar-0.2.0-any.tar.gz",
          "something else",
        ),
      "FAILED",
    ],
  ])("doesn't begin, and stops nothing, when %s", async (_, change, reason) => {
    const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
    await updated(host, await host.ready());
    await change(host);
    await host.planned();
    const calls = (await host.calls()).join("\n");
    expect(calls).not.toContain("BEGAN");
    expect(calls).not.toMatch(/^compose stop/mu);
    expect(await host.state()).toMatchObject({
      installed: FROM,
      plan: null,
      last: { version: TO, result: "missed", reason },
    });
  });

  describe("after one was undone over a module (ADR 0176 §4)", () => {
    /** An update that was undone over them, `<module> <version>` each, and what is offered when an owner tries again. */
    const undoneOver = async (host: PlatformHost, ...unfit: readonly string[]) => {
      await host.modules.write("ends", "undone");
      await host.modules.write("unfit", unfit.map((line) => `${line}\n`).join(""));
      await updated(host, await host.ready());
      await host.planned();
      return again(host);
    };
    const again = async (host: PlatformHost) => {
      const { last } = await host.state();
      await host.later(3601);
      await host.ask("platform-look");
      await host.serve();
      await host.prepare();
      return { last, state: await host.state() };
    };

    it("says which one, and goes without it when it has no other version", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR]);
      const { last, state } = await undoneOver(host, "signage 0.4.0");
      expect(last).toMatchObject({ result: "undone", reason: "NOT_STARTED", modules: ["signage"] });
      expect(becomes(state.offer)).toEqual(["calendar keep", "signage without"]);
      // As it is, it would be undone again.
      expect(state.only).toBeNull();
      // A new version of it is another matter.
      await host.modules.release(next(SIGNAGE, "0.5.0"));
      await host.prepare();
      expect(becomes((await host.state()).offer)).toEqual([
        "calendar keep",
        "signage update 0.5.0",
      ]);
    });

    it("gets the next one ready at once, for each version of a module once", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
      const looks = async () =>
        (await host.calls()).filter(
          (call) => call === "systemctl start --no-block ekklesia-main-0f3c2a1b-prepare.service",
        ).length;
      await host.modules.write("ends", "undone");
      // Nobody asks, and no hour passes.
      const undone = async (offer: string, unfit: string) => {
        await host.modules.write("unfit", `${unfit}\n`);
        await updated(host, offer);
        await host.planned();
        await host.prepare();
        return becomes((await host.state()).offer);
      };
      expect(await undone(await host.ready(), "calendar 0.2.0")).toEqual([
        "calendar keep",
        "signage keep",
      ]);
      expect(await looks()).toBe(1);
      expect(await undone(await host.offered(), "calendar 0.1.0")).toEqual([
        "calendar without",
        "signage keep",
      ]);
      expect(await looks()).toBe(2);
      // One that is undone over nothing it can name waits for an owner, and for its hour.
      await rm(host.modules.path("unfit"));
      await updated(host, await host.offered());
      await host.planned();
      expect(await looks()).toBe(2);
      await host.prepare();
      expect(await host.state()).toMatchObject({ state: "available", offer: null });
      const look = await host.ask("platform-look");
      await host.serve();
      expect(await host.told(look)).toMatchObject({ state: "failed", reason: "TOO_SOON" });
    });

    it("leaves the version there is when it was the new one", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
      const { state } = await undoneOver(host, "calendar 0.2.0");
      expect(becomes(state.offer)).toEqual(["calendar keep", "signage keep"]);
      expect(state.only).toBeNull();
    });

    it("goes without it when neither works, and tries each with another release", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
      await undoneOver(host, "calendar 0.2.0");
      const { state } = await undoneOver(host, "calendar 0.1.0");
      expect(becomes(state.offer)).toEqual(["calendar without", "signage keep"]);
      await host.release("0.2.17");
      await host.prepare();
      expect(becomes((await host.state()).offer)).toEqual([
        "calendar update 0.2.0",
        "signage keep",
      ]);
    });

    it("offers an older version that isn't tried yet before it goes without", async () => {
      const host = await hostWith(
        [SIGNAGE, old(CALENDAR)],
        [next(CALENDAR, "0.1.5"), next(CALENDAR, "0.2.0")],
      );
      const { state } = await undoneOver(host, "calendar 0.2.0");
      expect(becomes(state.offer)).toEqual(["calendar update 0.1.5", "signage keep"]);
    });

    it("forgets nothing about a release while another one is tried, until the installation is past it", async () => {
      const LATER = "0.2.17";
      const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
      await undoneOver(host, "calendar 0.2.0");
      const offeredNow = async () => {
        await host.prepare();
        return becomes((await host.state()).offer);
      };
      // Another release, and what didn't work with that one.
      await host.release(LATER);
      expect(await offeredNow()).toEqual(["calendar update 0.2.0", "signage keep"]);
      await host.modules.write("unfit", "signage 0.4.0\n");
      await updated(host, (await host.state()).offer?.digest ?? "");
      await host.planned();
      expect(await offeredNow()).toEqual(["calendar update 0.2.0", "signage without"]);
      expect(await host.state()).toMatchObject({ last: { result: "undone" }, version: LATER });
      // It is withdrawn: the one before it is the newest again.
      await rename(host.modules.path(`platform/${LATER}`), host.modules.path("withdrawn"));
      expect(await offeredNow()).toEqual(["calendar keep", "signage keep"]);
      expect(await host.modules.installation.lines("state/update-offer/unfit")).toEqual([
        `${TO} calendar 0.2.0`,
        `${LATER} signage 0.4.0`,
      ]);
      // One that ends otherwise, over nothing that can be named, forgets nothing either.
      await rm(host.modules.path("unfit"));
      await updated(host, await host.offered());
      await host.planned();
      expect(await host.modules.installation.lines("state/update-offer/unfit")).toHaveLength(2);
      await rename(host.modules.path("withdrawn"), host.modules.path(`platform/${LATER}`));
      expect(await offeredNow()).toEqual(["calendar update 0.2.0", "signage without"]);
      // Installed, neither it nor an older one is updated to again. Newer ones are.
      await host.modules.write(
        "state/update-offer/unfit",
        `${TO} calendar 0.2.0\n${LATER} signage 0.4.0\n0.2.18 signage 0.4.0\n`,
      );
      const { code, output } = await host.run(
        `printf 'way=trial\\nto=${TO}\\nstep=decided\\n' >"$(upgrade_journal_file)"; update_over installed`,
      );
      expect(code, output).toBe(0);
      expect(await host.modules.installation.lines("state/update-offer/unfit")).toEqual([
        "0.2.17 signage 0.4.0",
        "0.2.18 signage 0.4.0",
      ]);
    });

    it("begins nothing by itself: the next one is another offer, which an owner approves", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
      await host.modules.write("ends", "undone");
      await host.modules.write("unfit", "calendar 0.2.0\n");
      const first = await host.ready();
      await updated(host, first);
      await host.planned();
      const began = async () =>
        (await host.calls()).filter((call) => call.startsWith("BEGAN")).length;
      expect(await began()).toBe(1);
      // Got ready at once, and neither planned nor made, whatever starts the planned one's unit.
      await host.prepare();
      expect(await host.state()).toMatchObject({ plan: null, state: "ready" });
      await host.planned();
      expect(await began()).toBe(1);
      // What was approved before doesn't approve this one, nor the first one again.
      expect(await host.offered()).not.toBe(first);
      const again = await host.ask("platform-now", first, "at-once");
      await host.serve();
      expect(await host.told(again)).toMatchObject({ reason: "OFFER_CHANGED", state: "failed" });
      await host.planned();
      expect(await began()).toBe(1);
      expect((await host.state()).plan).toBeNull();
    });

    it("tries every module as it is once more at a terminal, and says what --with-modules has instead", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR]);
      await undoneOver(host, "signage 0.4.0");
      const { output } = await host.run("upgrade_plan=1 upgrade_with_modules=1; command_upgrade");
      expect(output).toContain(`  ! Module signage has no version that works with release ${TO}.`);
      const asItIs = await host.run("upgrade_plan=1; command_upgrade");
      expect(asItIs.code, asItIs.output).toBe(0);
      expect(asItIs.output).toContain(`Release ${TO} accepts every installed module.`);
    });
  });

  describe("from the terminal", () => {
    const upgrade = (host: PlatformHost, script: string) =>
      host.run(
        `update_holding="" update_planned="" update_preparing=0; ${script}; command_upgrade`,
      );

    it("says that --with-modules is the way where it refuses one as it is, and what would then become of each", async () => {
      const host = await hostWith([old(SIGNAGE), old(CALENDAR)], [NEWER]);
      await host.release(TO, { migrations: [PLATFORM] });
      const without = await upgrade(host, "upgrade_plan=1");
      expect(without.code).toBe(1);
      expect(without.output).toContain(
        `  ✗ Release ${TO} refuses an installed module, and would not start with it. Give the upgrade --with-modules: it then brings each module's newest version along, and takes out one that has none for this release, whose data is kept. Its check said:\n`,
      );
      const planned = await upgrade(host, "upgrade_plan=1 upgrade_with_modules=1");
      expect(planned.code, planned.output).toBe(0);
      for (const line of [
        "  ✓ Module calendar 0.1.0 is updated to 0.2.0 with it.\n",
        `  ! Module signage has no version that works with release ${TO}.\n    It is taken out until it has one. Everything it keeps stays, and it is offered again in the Dashboard.\n`,
        "     Then it changes the modules, as said above.\n",
        "      - [pending] calendar:0002_more ",
      ]) {
        expect(planned.output).toContain(line);
      }
      expect(planned.output).toMatch(/ upgrade --instance main --with-modules$/mu);
      // A plan changes nothing, and what the Dashboard offers isn't its concern.
      expect(await host.calls()).not.toContainEqual(expect.stringMatching(/^BEGAN/u));
      expect((await host.modules.installed()).sort()).toEqual(["calendar", "signage"]);
      expect(await host.modules.read("state/update-offer/modules/fit")).toBeUndefined();
    });

    it("changes them with it once the instance is named, and only the platform without --with-modules", async () => {
      for (const [words, along] of [
        ["upgrade_with_modules=1", true],
        ["upgrade_with_modules=0", false],
      ] as const) {
        const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
        await host.release(TO);
        await host.modules.write(
          "while-updated",
          'cp -- "$(upgrade_journal_file)" "$WORK/journal-then"; ls "$(update_modules_directory)/incoming" >"$WORK/incoming-then" 2>/dev/null || true\n',
        );
        const { code, output } = await upgrade(host, `${words} confirm_name=main`);
        expect(code, output).toBe(0);
        expect((await host.modules.read("journal-then"))?.includes("\nmodules=along\n")).toBe(
          along,
        );
        expect(await host.modules.read("incoming-then")).toBe(along ? "calendar\n" : "");
      }
    });

    it("has no --with-modules where an update can't be undone by itself", async () => {
      const host = await hostWith([SIGNAGE, CALENDAR], [NEWER]);
      await host.release(TO, { facts: ["update-attended=it has to be watched"] });
      const { code, output } = await upgrade(host, "upgrade_plan=1 upgrade_with_modules=1");
      expect(code).toBe(1);
      expect(output).toContain(
        "--with-modules is only for an update that can be undone by itself, and this one can't (it has to be watched). Nothing was changed.",
      );
    });

    it("says nothing about them that isn't known", async () => {
      const host = await hostWith([old(SIGNAGE), CALENDAR], [NEWER]);
      await host.release(TO);
      await host.modules.write("modules-offline", "");
      const { code, output } = await upgrade(host, "upgrade_plan=1 upgrade_with_modules=1");
      expect(code).toBe(1);
      expect(output).not.toContain("has no version for release");
    });
  });
});

describe("what an owner may ask about the platform", () => {
  it("knows every request that the API makes", async () => {
    // Core's own test makes these names (core/tests/platform-update.test.ts).
    const names = (await readFile(path.join(TOLD, "asked.txt"), "utf8")).trim().split("\n");
    expect(names).toHaveLength(5);
    const host = await PlatformHost.create();
    for (const name of names) await host.modules.write(`${REQUESTS}/asked/${name}`, "");
    expect(await host.serve()).not.toContain("no request");
    for (const name of names) {
      const [id = "", verb] = name.split(".");
      expect(await host.told(id)).toMatchObject({ verb });
    }
  });

  it("acts on a name of the known shapes, and removes everything else unread", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const id = "0".repeat(31);
    for (const name of [
      "platform-look",
      `${id}1.platform-look.x`,
      `${id}1.platform-now`,
      `${id}1.platform-now.${offer}`,
      `${id}1.platform-now.${offer}.soon`,
      `${id}1.platform-now.${offer.slice(1)}.at-once`,
      `${id}1.platform-now.0.2.17.at-once`,
      `${id}1.platform-at.${offer}`,
      `${id}1.platform-at.${offer}.tonight`,
      `${id}1.platform-at.${offer}.20261231T090000Z;id`,
      `${id}1.platform-at.${offer}.20261231T090000Z\nx`,
      `${id}1.platform-cancel`,
      `${id}1.platform-cancel.${offer}`,
      `${id}1.platform-install.${offer}`,
      `${id}1.platform-recorded.${id}1`,
      `${id}.platform-recorded`,
    ]) {
      await host.modules.write(`${REQUESTS}/asked/${name}`, "install something else\n");
    }
    const output = await host.serve();
    expect(output.match(/something that is no request/gu)).toHaveLength(16);
    expect(await readdir(host.modules.path(`${REQUESTS}/asked`))).toEqual([]);
    expect(await host.state()).toMatchObject({ state: "ready", plan: null });
  });

  it("looks when asked, and answers once it has", async () => {
    const host = await PlatformHost.create();
    await host.release(TO);
    const look = await host.ask("platform-look");
    await host.serve();
    expect(await host.told(look)).toMatchObject({ verb: "platform-look", state: "working" });
    expect(await host.calls()).toContain(
      "systemctl start --no-block ekklesia-main-0f3c2a1b-prepare.service",
    );
    await host.prepare();
    expect(await host.told(look)).toMatchObject({ state: "done", reason: null });
    await host.offered();
  });

  it("looks once more for whoever asked while it looked", async () => {
    const host = await PlatformHost.create();
    await host.release(TO);
    const id = "b".repeat(32);
    await host.modules.write(
      "while-built",
      `: >"$(module_asked_directory)/${id}.platform-look"; mkdir -p "$(update_offer_file looks)"; update_take_requests\n`,
    );
    await host.prepare();
    expect(await host.told(id)).toMatchObject({ state: "done" });
    expect((await host.calls()).filter((call) => call.startsWith("runs upgrade"))).toHaveLength(2);
  });

  it("plans the moment that was approved, and sets the timer to it", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const at = moment(9 * 3600);
    const id = await host.plan("platform-at", offer, at);
    const state = await host.state();
    expect(state.plan).toMatchObject({ id, version: TO, digest: offer });
    expect(state.plan?.at.replaceAll(/[-:]/gu, "")).toBe(at);
    expect(state.state).toBe("ready");
    const said = (state.plan?.at ?? "").replace("T", " ").replace("Z", " UTC");
    const timer = await host.timer();
    expect(timer).toContain(`OnCalendar=${said}\n`);
    expect(timer.match(/^OnCalendar=/gmu)).toHaveLength(5);
    expect(await host.calls()).toContain("systemctl restart ekklesia-main-0f3c2a1b-update.timer");
    // Not before its time, whoever starts it.
    expect(await host.planned()).toContain("begins at");
    expect((await host.calls()).filter((call) => call.startsWith("runs upgrade"))).toHaveLength(1);
  });

  it.each([
    ["with notice", "notice", 120],
    ["at once", "at-once", 0],
  ])("plans it for now, %s", async (_, how, seconds) => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const before = Date.now();
    await host.plan("platform-now", offer, how);
    const at = Date.parse((await host.state()).plan?.at ?? "");
    expect(at - before).toBeGreaterThan(seconds * 1000 - 2000);
    expect(at - before).toBeLessThan(seconds * 1000 + 30_000);
    const started = (await host.calls()).includes(
      "systemctl start --no-block ekklesia-main-0f3c2a1b-update.service",
    );
    // Later ones are the timer's.
    expect(started).toBe(seconds === 0);
  });

  it.each([
    ["it has passed", -60],
    ["it is too far away", 49 * 3600],
  ])("refuses a moment when %s", async (_, seconds) => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const id = await host.ask("platform-at", offer, moment(seconds));
    await host.serve();
    expect(await host.told(id)).toMatchObject({ state: "failed", reason: "TIME" });
    expect((await host.state()).plan).toBeNull();
  });

  it("refuses a moment there is none of", async () => {
    const host = await PlatformHost.create();
    const id = await host.ask("platform-at", await host.ready(), "20261399T256199Z");
    await host.serve();
    expect(await host.told(id)).toMatchObject({ state: "failed", reason: "TIME" });
  });

  it("refuses any other offer than the one there is", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const other = await host.ask("platform-now", digest("0"), "at-once");
    await host.serve();
    expect(await host.told(other)).toMatchObject({ state: "failed", reason: "OFFER_CHANGED" });
    // Ready no more, it can't be approved any more.
    await host.modules.write("not-well", "");
    await host.prepare();
    const late = await host.ask("platform-now", offer, "at-once");
    await host.serve();
    expect(await host.told(late)).toMatchObject({ state: "failed", reason: "OFFER_CHANGED" });
    expect((await host.state()).plan).toBeNull();
  });

  it("plans nothing for now that was asked hours before this server heard of it", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const late = await host.ask("platform-now", offer, "at-once");
    await host.later(7201);
    await host.serve();
    expect(await host.told(late)).toMatchObject({ state: "failed", reason: "TIME" });
    expect(await host.state()).toMatchObject({ plan: null });
    // A little later is still now.
    const soon = await host.ask("platform-now", offer, "at-once");
    await host.later(600);
    await host.serve();
    expect(await host.told(soon)).toMatchObject({ state: "done" });
    expect(await host.state()).toMatchObject({ plan: { id: soon } });
  });

  it("plans one at a time, and cancels only that one", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const first = await host.plan("platform-at", offer, moment(3600));
    const second = await host.ask("platform-at", offer, moment(7200));
    const look = await host.ask("platform-look");
    const wrong = await host.ask("platform-cancel", "f".repeat(32));
    await host.serve();
    expect(await host.told(second)).toMatchObject({ state: "failed", reason: "PLANNED" });
    expect(await host.told(look)).toMatchObject({ state: "failed", reason: "PLANNED" });
    expect(await host.told(wrong)).toMatchObject({ state: "failed", reason: "NOT_PLANNED" });
    expect((await host.state()).plan).toMatchObject({ id: first });
    const cancel = await host.plan("platform-cancel", first);
    expect(await host.told(cancel)).toMatchObject({ verb: "platform-cancel" });
    expect(await host.state()).toMatchObject({ plan: null, last: null, state: "ready" });
    expect(await host.timer()).not.toContain("OnCalendar");
    const again = await host.ask("platform-cancel", first);
    await host.serve();
    expect(await host.told(again)).toMatchObject({ state: "failed", reason: "NOT_PLANNED" });
    expect((await host.calls()).join("\n")).not.toContain("BEGAN");
  });

  it("keeps the approved one while it is planned: nothing is looked for", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    await host.plan("platform-at", offer, moment(3600));
    await host.release("0.2.17");
    await host.prepare();
    expect(await host.state()).toMatchObject({ version: TO, offer: { digest: offer } });
  });

  it("cancels it also while a backup holds everything else up", async () => {
    const host = await PlatformHost.create();
    const id = await host.plan("platform-at", await host.ready(), moment(3600));
    // Somebody else has the lock until the second wait, and what is asked is taken before that.
    await host.modules.write(
      "sleeps",
      `: >"$(module_asked_directory)/${"c".repeat(32)}.platform-cancel.${id}"\nkill "$(cat "$WORK/holder")"; [[ ! -f "$(update_offer_file plan)" ]] && echo gone >"$WORK/plan-then"\n`,
    );
    const { code, output } = await host.run(
      `( exec 8>>"$lock_file"; flock 8; echo "$BASHPID" >"$WORK/holder"; exec sleep 600 ) >/dev/null 2>&1 &
until [[ -s "$WORK/holder" ]] && ! ( exec 8>>"$lock_file"; flock -n 8 ); do command sleep 0.05; done
command_maintenance_modules`,
    );
    expect(code, output).toBe(0);
    expect(await host.told("c".repeat(32))).toMatchObject({ state: "done" });
    expect(await host.modules.read("plan-then")).toBe("gone\n");
  });

  it("takes a request it was killed over once more, with the same end", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const id = await host.ask("platform-at", offer, moment(3600));
    const { code } = await host.run(
      "export EKKLESIA_INSTALL_FAULT=update-plan:written\ncommand_maintenance_modules",
    );
    expect(code).toBeNull();
    await host.serve();
    expect(await host.told(id)).toMatchObject({ state: "done", reason: null });
    expect((await host.state()).plan).toMatchObject({ id });
    expect(await host.timer()).toContain("OnCalendar");
  });

  it("plans nothing when the timer can't be set", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    await host.modules.write("systemd-refuses", "");
    const id = await host.ask("platform-at", offer, moment(3600));
    await host.serve();
    expect(await host.told(id)).toMatchObject({ state: "failed", reason: "FAILED" });
    expect((await host.state()).plan).toBeNull();
  });
});

describe("the planned update", () => {
  const planned = async (release: Release = {}): Promise<[PlatformHost, string]> => {
    const host = await PlatformHost.create();
    const id = await host.plan("platform-at", await host.ready(release), moment(3600));
    await host.later(3600);
    return [host, id];
  };
  const began = async (host: PlatformHost) =>
    (await host.calls()).filter((call) => call.startsWith("BEGAN"));

  it("is made at its time, by the installed release's installer, with the lock held throughout", async () => {
    const [host, id] = await planned();
    await host.modules.write("ends", "installed");
    await host.modules.write(
      "while-updated",
      `cp -- "$(update_told_file)" "$WORK/told-then"; upgrade_journal_set step trial; update_tell_step; cp -- "$(update_told_file)" "$WORK/told-trial"\n`,
    );
    await host.planned();
    expect(await began(host)).toEqual([`BEGAN ${TO}, the lock is held`]);
    expect((await host.calls()).find((call) => call.startsWith("runs upgrade --planned"))).toMatch(
      new RegExp(`^runs upgrade --planned ${id} --instance main --holding \\d+`, "u"),
    );
    const state = await host.state();
    expect(state).toMatchObject({
      installed: TO,
      state: "current",
      offer: null,
      plan: null,
      running: null,
      last: { id, version: TO, result: "installed", reason: null },
    });
    expect((await host.history())[0]).toMatch(new RegExp(`^upgrade .* ${FROM} ${TO} `, "u"));
    expect(await host.timer()).not.toContain("OnCalendar");
    const trial = (await host.modules.read("told-trial")) ?? "";
    await known("states", trial);
    // The one before is installed until the new one stays.
    expect(JSON.parse(trial)).toMatchObject({
      installed: FROM,
      plan: null,
      running: { version: TO, step: "trying" },
    });
    // Once is enough.
    await host.planned();
    expect(await began(host)).toHaveLength(1);
  });

  it("is over with its approval when it didn't work, and isn't got ready again by itself", async () => {
    const [host, id] = await planned();
    await host.modules.write("ends", "undone");
    await host.planned();
    const state = await host.state();
    expect(state).toMatchObject({
      installed: FROM,
      state: "available",
      version: TO,
      offer: null,
      plan: null,
      last: { id, result: "undone", reason: "NOT_STARTED" },
    });
    await host.later(86_400);
    await host.prepare();
    expect(await host.state()).toMatchObject({ state: "available", version: TO });
    const look = await host.ask("platform-look");
    await host.serve();
    await host.prepare();
    expect(await host.told(look)).toMatchObject({ state: "done" });
    await host.offered();
  });

  it("isn't got ready again within the hour, whoever asks", async () => {
    const [host] = await planned();
    await host.modules.write("ends", "undone");
    await host.planned();
    const soon = await host.ask("platform-look");
    await host.serve();
    expect(await host.told(soon)).toMatchObject({ state: "failed", reason: "TOO_SOON" });
    await host.later(3601);
    const later = await host.ask("platform-look");
    await host.serve();
    expect(await host.told(later)).toMatchObject({ state: "working" });
  });

  it("gets another release ready after one was undone, also by itself", async () => {
    const [host] = await planned();
    await host.modules.write("ends", "undone");
    await host.planned();
    await host.release("0.2.17");
    await host.prepare();
    expect(await host.state()).toMatchObject({ state: "ready", version: "0.2.17" });
  });

  it.each<[string, (host: PlatformHost) => Promise<void>, string]>([
    [
      "a module was changed since",
      async (host) =>
        host.modules.write(
          "etc/modules",
          ((await host.modules.read("etc/modules")) ?? "").replace(
            "signage 0.4.0",
            "signage 0.4.1",
          ),
        ),
      "CHANGED",
    ],
    ["Doctor finds something now", (host) => host.modules.write("not-well", ""), "NOT_WELL"],
    ["the backup place is away", (host) => host.modules.write("backup-away", ""), "BACKUP"],
    [
      "the last backup failed",
      (host) => host.modules.write("state/backup-status", "result=failed\n"),
      "BACKUP",
    ],
    ["the disk is full by now", (host) => host.modules.write("no-room", ""), "NO_SPACE"],
    ["another server is in charge", (host) => host.modules.write("elsewhere", ""), "ELSEWHERE"],
    [
      "a module doesn't suit it",
      (host) => host.modules.write("state/modules/signage/refused-by", `${NEXT}\n`),
      "MODULE",
    ],
    [
      "the release needs somebody at the server by now",
      (host) =>
        host.modules.write(
          `platform/${TO}/facts`,
          `update=stated\nupdate-from=${FROM}\nupdate-attended=it was withdrawn\n`,
        ),
      "ATTENDED",
    ],
    [
      "the release can't be verified any more",
      (host) => host.modules.write(`platform/${TO}/does-not-verify`, ""),
      "FAILED",
    ],
  ])("doesn't begin, and stops nothing, when %s", async (_, change, reason) => {
    const [host, id] = await planned();
    await host.modules.write("state/history", "install 2026-12-01T03:00:00Z\n");
    await host.modules.write(
      "state/installation.json",
      `{\n  "composition": {\n    "kind": "release",\n    "version": "${FROM}"\n  },\n  "history": [\n    { "action": "install", "at": "2026-12-01T03:00:00Z" }\n  ]\n}\n`,
    );
    await change(host);
    await host.planned();
    expect(await began(host)).toEqual([]);
    expect((await host.calls()).filter((call) => /^compose stop/u.test(call))).toEqual([]);
    expect(await host.state()).toMatchObject({
      installed: FROM,
      plan: null,
      last: { id, version: TO, result: "missed", reason },
    });
    expect(await host.history()).toEqual([
      "install 2026-12-01T03:00:00Z",
      expect.stringMatching(new RegExp(`^missed \\S+ ${FROM} ${TO} - ${reason}$`, "u")),
    ]);
    // The installation's record has it too, and everything else that it had: this run resolves none of that.
    expect(await host.record()).toEqual({
      composition: { kind: "release", version: FROM },
      history: [
        { action: "install", at: "2026-12-01T03:00:00Z" },
        { action: "missed", at: expect.any(String) as string, from: FROM, reason, to: TO },
      ],
    });
    // Not moved to another night.
    expect(await host.timer()).not.toContain("OnCalendar");
    const again = (await host.calls()).includes(
      "systemctl start --no-block ekklesia-main-0f3c2a1b-prepare.service",
    );
    expect(again).toBe(reason === "CHANGED");
  });

  /** Another run has the instance's lock until it is told to end. */
  const HELD = `( exec 8>>"$lock_file"; flock 8; echo "$BASHPID" >"$WORK/holder"; exec sleep 600 ) >/dev/null 2>&1 &
until [[ -s "$WORK/holder" ]] && ! ( exec 8>>"$lock_file"; flock -n 8 ); do command sleep 0.05; done
command_maintenance_update_planned; kill "$(cat "$WORK/holder")" 2>/dev/null || true`;

  it("waits for a backup to end, and then begins", async () => {
    const [host] = await planned();
    await host.modules.write(
      "sleeps",
      'echo waited >>"$WORK/calls"\nkill "$(cat "$WORK/holder")"\n',
    );
    const { code, output } = await host.run(HELD);
    expect(code, output).toBe(0);
    expect(output).toContain("waits for the other run");
    expect((await host.calls()).slice(-4)).toContain(`BEGAN ${TO}, the lock is held`);
  });

  it("waits for a look that gets the release ready once more, and only then begins", async () => {
    const host = await PlatformHost.create();
    const approved = await host.ready();
    await host.modules.write("ends", "installed");
    // The look is at work on the image that the update takes, and ends while the update waits.
    await rm(host.modules.path("image"));
    await host.modules.write(
      "while-built",
      `[[ -e "$WORK/looking" ]] || {\n: >"$WORK/looking"\nuntil [[ -e "$WORK/waited" ]]; do command sleep 0.05; done\necho looked >>"$WORK/calls"\n}\n`,
    );
    const look = host.prepare();
    await expect.poll(() => host.modules.read("looking"), { timeout: 30_000 }).toBeDefined();
    await host.plan("platform-now", approved, "at-once");
    await host.modules.write(
      "sleeps",
      `: >"$WORK/waited"; until grep -q "is ready: offer" "$WORK/look"; do command sleep 0.05; done\n`,
    );
    const update = host.planned().finally(() => host.modules.write("waited", ""));
    await host.modules.write("look", await look);
    await update;
    expect((await host.calls()).filter((call) => /^(?:looked|BEGAN)/u.test(call))).toEqual([
      "looked",
      `BEGAN ${TO}, the lock is held`,
    ]);
    // Nothing that the look found is said of the release that is installed by now.
    expect(await host.state()).toMatchObject({
      installed: TO,
      state: "current",
      version: null,
      blockedBy: [],
      last: { result: "installed" },
    });
  });

  it("isn't disturbed by a look that was begun just before it was approved", async () => {
    const [host] = await planned();
    const before = await host.calls();
    const { code, output } = await host.run(
      "bash the-installed-one upgrade --prepare --instance main",
    );
    expect(code, output).toBe(0);
    expect(output).toContain("nothing is looked for");
    expect((await host.calls()).slice(before.length)).toEqual([
      expect.stringMatching(/^runs upgrade --prepare /u),
    ]);
  });

  it("doesn't begin once its two hours are over", async () => {
    const [host] = await planned();
    await host.modules.write("sleeps", 'echo 10900 >"$WORK/skew"\n');
    const { code, output } = await host.run(HELD);
    expect(code, output).toBe(0);
    expect(await began(host)).toEqual([]);
    expect(await host.state()).toMatchObject({ last: { result: "missed", reason: "BUSY" } });
    // Written down by the next run that has the lock.
    expect(await host.history()).toEqual([]);
    await host.serve();
    await host.serve();
    expect(await host.history()).toEqual([expect.stringMatching(/^missed .* - BUSY$/u)]);
  });

  it("doesn't begin by day what the server slept through", async () => {
    const [host] = await planned();
    await host.later(7201);
    await host.planned();
    expect(await began(host)).toEqual([]);
    expect(await host.state()).toMatchObject({
      state: "ready",
      last: { result: "missed", reason: "OFF" },
    });
    expect(await host.history()).toEqual([expect.stringMatching(/^missed .* - OFF$/u)]);
  });

  it.each<[string, (host: PlatformHost) => Promise<string>]>([
    [
      "built again",
      async (host) => {
        await rm(host.modules.path("image"));
        await host.modules.write("while-built", 'echo 10801 >"$WORK/skew"\n');
        return "";
      },
    ],
    // The last thing before its journal is written.
    ["looked at once more", async () => 'module_doctor() { echo 10801 >"$WORK/skew"; }\n'],
  ])("doesn't begin when its two hours were over while it was %s", async (_, slow) => {
    const [host, id] = await planned();
    // Everything is as approved, and there was time when this began.
    await host.later(7100);
    const { code, output } = await host.run(
      `${await slow(host)}command_maintenance_update_planned`,
    );
    expect(code, output).toBe(0);
    expect(output).toContain("begins.");
    expect(output).toContain("was over before everything was ready for it");
    expect(await began(host)).toEqual([]);
    expect((await host.calls()).filter((call) => /^compose stop/u.test(call))).toEqual([]);
    expect(await host.modules.read("state/upgrade")).toBeUndefined();
    expect(await host.state()).toMatchObject({
      installed: FROM,
      state: "ready",
      plan: null,
      running: null,
      last: { id, result: "missed", reason: "BUSY" },
    });
    expect(await host.ended()).toEqual([[id, "missed", "BUSY"]]);
    expect(await host.history()).toEqual([expect.stringMatching(/^missed .* - BUSY$/u)]);
    expect(await host.timer()).not.toContain("OnCalendar");
    // Nor afterwards.
    await host.planned();
    expect(await began(host)).toEqual([]);
  });

  it("begins when it was looked at in time, however late it is", async () => {
    const [host] = await planned();
    await host.later(7100);
    const { code, output } = await host.run(
      `module_doctor() { echo 10790 >"$WORK/skew"; }\ncommand_maintenance_update_planned`,
    );
    expect(code, output).toBe(0);
    expect(await began(host)).toHaveLength(1);
  });

  it("begins late, but within its two hours, after the server was off", async () => {
    const [host] = await planned();
    await host.later(7000);
    await host.planned();
    expect(await began(host)).toHaveLength(1);
  });

  it("is cancelled until the moment it begins", async () => {
    const [host, id] = await planned();
    // Everything is checked and built again first: whoever cancels meanwhile is heard.
    await rm(host.modules.path("image"));
    await host.modules.write(
      "while-built",
      `: >"$(module_asked_directory)/${"c".repeat(32)}.platform-cancel.${id}"; update_take_requests\n`,
    );
    await host.planned();
    expect(await began(host)).toEqual([]);
    expect(await host.told("c".repeat(32))).toMatchObject({ state: "done" });
    expect(await host.state()).toMatchObject({ plan: null, last: null });
    expect(await host.history()).toEqual([]);
  });

  it("is told of as over when it was cut off after the plan was taken", async () => {
    const [host, id] = await planned();
    const { code } = await host.run(
      "export EKKLESIA_INSTALL_FAULT=update-plan:taken\ncommand_maintenance_update_planned",
    );
    expect(code).not.toBe(0);
    // What goes on with it is the journal's, which has the plan.
    expect(await host.modules.installation.lines("state/upgrade")).toContain(`plan=${id}`);
    const { output } = await host.run("command_maintenance_update_planned");
    expect(output).toContain("under way already");
    expect(await began(host)).toEqual([]);
  });

  it("can't be asked for beside one that is under way", async () => {
    const [host] = await planned();
    const offer = await host.offered();
    await host.planned();
    const id = await host.ask("platform-now", offer, "at-once");
    await host.run("update_take_requests");
    expect(await host.told(id)).toMatchObject({ state: "failed", reason: "BUSY" });
  });
});

describe("how each one that was asked for ended", () => {
  /** One that is planned for now, and missed: the server sleeps through its time. */
  const missed = async (host: PlatformHost, offer: string): Promise<string> => {
    const id = await host.plan("platform-now", offer, "notice");
    await host.later(7321);
    await host.planned();
    return id;
  };

  it("is told until the audit has it, each by itself, and is in the history", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const first = await missed(host, offer);
    const second = await missed(host, offer);
    // Nothing comes from the API while its audit can't be written: neither is forgotten for the other.
    await host.serve();
    expect(await host.ended()).toEqual([
      [first, "missed", "OFF"],
      [second, "missed", "OFF"],
    ]);
    await host.recorded(second);
    await host.recorded("f".repeat(32));
    await host.serve();
    expect(await host.ended()).toEqual([[first, "missed", "OFF"]]);
    await host.recorded(first);
    await host.serve();
    expect(await host.ended()).toEqual([]);
    // What people see of the last one stays, and what was answered is gone.
    expect(await host.state()).toMatchObject({ last: { id: second, result: "missed" } });
    expect(await readdir(host.modules.path(`${REQUESTS}/asked`))).toEqual([]);
    expect(await host.history()).toHaveLength(2);
  });

  it("is in the history also when two are missed before a run has the lock", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    // Somebody else has it all the time.
    const held = `( exec 8>>"$lock_file"; flock 8; echo "$BASHPID" >"$WORK/holder"; exec sleep 600 ) >/dev/null 2>&1 &
until [[ -s "$WORK/holder" ]] && ! ( exec 8>>"$lock_file"; flock -n 8 ); do command sleep 0.05; done\n`;
    for (const _ of [1, 2]) {
      await host.ask("platform-now", offer, "at-once");
      await rm(host.modules.path("holder"), { force: true });
      const { code, output } = await host.run(
        `${held}update_take_requests
echo $(($(cat "$WORK/skew" 2>/dev/null || echo 0) + 7201)) >"$WORK/skew"
command_maintenance_update_planned; kill "$(cat "$WORK/holder")"`,
      );
      expect(code, output).toBe(0);
    }
    expect(await host.history()).toEqual([]);
    expect((await host.ended()).map(([, ...how]) => how)).toEqual([
      ["missed", "OFF"],
      ["missed", "OFF"],
    ]);
    // The audit had them first: that takes nothing from the history.
    for (const [id] of await host.ended()) await host.recorded(id);
    await host.serve();
    await host.serve();
    expect(await host.history()).toHaveLength(2);
    expect(await host.ended()).toEqual([]);
  });

  it("is one for each: refused, cancelled, undone; and none of what plans nothing", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const refused = await host.ask("platform-now", digest("0"), "at-once");
    await host.ask("platform-look");
    await host.ask("platform-cancel", "f".repeat(32));
    await host.serve();
    const cancelled = await host.plan("platform-at", offer, moment(3600));
    await host.plan("platform-cancel", cancelled);
    await host.ask("platform-cancel", cancelled);
    await host.serve();
    // What is asked beside it is refused, and the one there is stays.
    const undone = await host.plan("platform-now", offer, "at-once");
    const beside = await host.ask("platform-now", offer, "at-once");
    await host.serve();
    await host.modules.write("ends", "undone");
    await host.planned();
    expect(await host.ended()).toEqual([
      [refused, "refused", "OFFER_CHANGED"],
      [cancelled, "cancelled", null],
      [beside, "refused", "PLANNED"],
      [undone, "undone", "NOT_STARTED"],
    ]);
  });

  it("is not that it was refused when it is under way after the run that planned it was killed", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const id = await host.ask("platform-now", offer, "at-once");
    await host.run(
      "export EKKLESIA_INSTALL_FAULT=update-plan:written\ncommand_maintenance_modules",
    );
    // What was asked is still there, and its plan is taken before anybody reads it again.
    expect(await readdir(host.modules.path(`${REQUESTS}/asked`))).toHaveLength(1);
    await host.planned();
    expect(await host.modules.installation.lines("state/upgrade")).toContain(`plan=${id}`);
    await host.run("update_take_requests");
    expect(await host.told(id)).toMatchObject({ state: "done", reason: null });
    expect(await host.ended()).toEqual([]);
  });

  it.each([
    ["missed", 'echo 7300 >"$WORK/skew"; command_maintenance_update_planned', "OFF"],
    ["cancelled", "command_maintenance_modules", null],
  ])("is %s once, when the run that wrote it down was killed over it", async (result, run, why) => {
    const host = await PlatformHost.create();
    const id = await host.plan("platform-at", await host.ready(), moment(1));
    await host.later(2);
    if (result === "cancelled") await host.ask("platform-cancel", id);
    const { code } = await host.run(`export EKKLESIA_INSTALL_FAULT=update-plan:ended\n${run}`);
    expect(code).toBeNull();
    expect(await host.modules.installation.lines("state/update-offer/plan")).toContain(`id=${id}`);
    // The API may read it, and answer, before anything goes on here.
    await host.recorded(id);
    await host.serve();
    expect(await host.state()).toMatchObject({ plan: null, ended: [] });
    await host.planned();
    await host.serve();
    expect(await host.state()).toMatchObject({
      ended: [],
      last: why === null ? null : { id, reason: why, result },
    });
    expect(await host.history()).toHaveLength(why === null ? 0 : 1);
    expect((await host.calls()).join("\n")).not.toContain("BEGAN");
  });

  it("is there for each of more than one pass takes, and more than is told at once", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    await host.atOnce({ UPDATE_REQUESTS_MOST: 6, UPDATE_ENDED_TOLD: 4 });
    const asked: string[] = [];
    for (let each = 0; each < 10; each += 1) {
      asked.push(await host.ask("platform-at", offer, moment(3600)));
    }
    const pass = async () => {
      const { code, output } = await host.run("update_take_requests");
      expect(code, output).toBe(0);
    };
    await pass();
    // What this one didn't take is still asked, for which systemd starts the next.
    const waiting = await readdir(host.modules.path(`${REQUESTS}/asked`));
    expect(waiting.map((name) => name.split(".")[0])).toEqual(asked.slice(6));
    expect(await host.modules.read(`${REQUESTS}/told/${asked[6]}`)).toBeUndefined();
    await pass();
    expect(await readdir(host.modules.path(`${REQUESTS}/asked`))).toEqual([]);
    // The first was planned, and doesn't begin; the others were refused.
    await host.later(3600 + 7201);
    await host.planned();
    const seen: (readonly [string, string, string | null])[] = [];
    for (let told = await host.ended(); told.length > 0; told = await host.ended()) {
      expect(told.length).toBeLessThanOrEqual(4);
      seen.push(...told);
      for (const [id] of told) await host.recorded(id);
      await pass();
    }
    expect(seen).toEqual([
      ...asked.slice(1).map((id) => [id, "refused", "PLANNED"]),
      [asked[0], "missed", "OFF"],
    ]);
  });

  it("is written down, and another is planned, however many wait for the audit", async () => {
    const host = await PlatformHost.create();
    const offer = await host.ready();
    const before = Array.from({ length: 200 }, (_, index) => index.toString(16).padStart(32, "0"));
    await host.modules.write(
      "state/update-offer/ended",
      before.map((id) => `${id} missed ${TO} OFF 2026-12-30T09:00:00Z\n`).join(""),
    );
    const refused = await host.ask("platform-now", digest("0"), "at-once");
    const planned = await host.plan("platform-at", offer, moment(3600));
    await host.plan("platform-cancel", planned);
    expect((await host.ended()).map(([id]) => id)).toEqual(before.slice(0, 64));
    const kept = await host.modules.installation.lines("state/update-offer/ended");
    expect(kept.slice(200).map((line) => line.split(" ").slice(0, 2))).toEqual([
      [refused, "refused"],
      [planned, "cancelled"],
    ]);
    // An answer to one that isn't told yet is as good.
    await host.recorded(planned);
    await host.recorded(before[0] ?? "");
    await host.serve();
    expect((await host.ended()).map(([id]) => id)).toEqual(before.slice(1, 65));
    expect(await host.modules.installation.lines("state/update-offer/ended")).toHaveLength(200);
  });
});

describe("what is said afterwards", () => {
  /** The report's section, which Core's reader is tested with, too (core/tests/platform-update-check.test.ts). */
  const reported = async (host: PlatformHost): Promise<string> => {
    const { code, output } = await host.run("update_report_content");
    expect(code, output).toBe(0);
    if (output !== "") await known("updates", output);
    return output;
  };
  const line = (what: string, at: string, more: string) =>
    `${what} 2026-12-${at}T03:00:00Z ${FROM} ${TO} ${more}\n`;

  it("is nothing before the first one, and the last ones then, each with how it ended", async () => {
    const host = await PlatformHost.create();
    expect(await reported(host)).toBe("");
    await host.modules.write(
      "state/history",
      [
        line("undone", "20", "20261220T025000Z-0a1b2c3d NOT_WELL"),
        line("missed", "21", "- BUSY"),
        line("upgrade", "22", "20261222T025000Z-0a1b2c3d"),
        line("rollback", "23", "20261222T025000Z-0a1b2c3d image"),
        "restore 2026-12-24T03:00:00Z something else\n",
      ].join(""),
    );
    const { history } = JSON.parse(await reported(host)) as {
      history: { result: string; reason: string | null }[];
    };
    expect(history.map(({ result, reason }) => [result, reason])).toEqual([
      ["undone", "NOT_WELL"],
      ["missed", "BUSY"],
      ["installed", null],
      ["undone", "STOPPED"],
    ]);
  });

  it("keeps to the last twenty", async () => {
    const host = await PlatformHost.create();
    await host.modules.write(
      "state/history",
      Array.from({ length: 30 }, (_, index) =>
        line("missed", String(index + 1).padStart(2, "0"), "- OFF"),
      ).join(""),
    );
    const { output } = await host.run("update_report_content");
    const { history } = JSON.parse(output) as { history: { at: string }[] };
    expect(history).toHaveLength(20);
    expect(history.at(-1)?.at).toContain("2026-12-30");
  });

  it("says that a copy is left when no update is under way", async () => {
    const host = await PlatformHost.create();
    await host.modules.write("volumes", "ekklesia-main_postgres-data-before-0a1b2c3d\n");
    expect(JSON.parse(await reported(host))).toMatchObject({ copyLeft: true, stuck: false });
    expect((await host.run("update_offer_status")).output).toContain("is still here");
    await host.modules.write(
      "state/upgrade",
      `way=trial\nfrom=${FROM}\nto=${TO}\nstep=trial\nundone=2026-12-30T09:00:00Z\nstuck=2026-12-30T09:10:00Z\nstarted=2026-12-30T08:00:00Z\n`,
    );
    expect(JSON.parse(await reported(host))).toMatchObject({ copyLeft: false, stuck: true });
    await host.run("update_tell");
    expect(await host.state()).toMatchObject({ running: { step: "stuck" } });
  });

  it("says that the proxy from before an update still runs", async () => {
    const host = await PlatformHost.create();
    expect((await host.run("update_offer_status")).output).not.toContain("the proxy is still");
    await mkdir(host.modules.path("state/upgrade-proxy"));
    await host.modules.write("state/upgrade-proxy/proxy.yaml", "name: ekklesia-main\n");
    expect(await reported(host)).toBe("");
    await host.modules.write("state/upgrade-proxy/old", "2026-12-30T09:00:00Z\n");
    expect(JSON.parse(await reported(host))).toMatchObject({ oldProxy: true, copyLeft: false });
    expect((await host.run("update_offer_status")).output).toContain(
      "the proxy is still the one from before the last update",
    );
  });

  it("isn't said to a release from before it could be read", async () => {
    const host = await PlatformHost.create();
    await host.modules.write("state/history", line("rollback", "23", "run image"));
    await host.modules.write(
      "etc/composition",
      ((await host.modules.read("etc/composition")) ?? "").replace(FROM, "0.2.14"),
    );
    expect(await reported(host)).toBe("");
  });

  it("is in the server's own status", async () => {
    const host = await PlatformHost.create();
    const status = async () => (await host.run("update_offer_status")).output;
    expect(await status()).toBe("");
    const offer = await host.ready();
    expect(await status()).toContain(`release ${TO} is ready`);
    await host.plan("platform-at", offer, moment(3600));
    expect(await status()).toContain(`release ${TO} is planned for `);
  });
});

describe("the units that get a release ready and make the planned update", () => {
  const PREPARE = "ekklesia-main-0f3c2a1b-prepare";
  const UPDATE = "ekklesia-main-0f3c2a1b-update";

  it("run this installer's own copy, the one gently and the other when it is planned", async () => {
    const host = await PlatformHost.create();
    expect((await readdir(host.modules.path("units"))).sort()).toEqual(
      [PREPARE, UPDATE].flatMap((unit) => [`${unit}.service`, `${unit}.timer`]),
    );
    const prepare = (await host.modules.read(`units/${PREPARE}.service`)) ?? "";
    expect(prepare).toMatch(
      /^ExecStart=\S+\/runner\/deploy\/ekklesia-install maintenance update-prepare --answers \S+$/mu,
    );
    expect(prepare).toContain("Nice=19\nIOSchedulingClass=idle\n");
    const update = (await host.modules.read(`units/${UPDATE}.service`)) ?? "";
    expect(update).toMatch(
      /^ExecStart=\S+\/runner\/deploy\/ekklesia-install maintenance update-planned --answers \S+$/mu,
    );
    expect(await host.modules.read(`units/${PREPARE}.timer`)).toContain("OnCalendar=daily\n");
    // With nothing planned it only looks once after the host starts.
    expect(await host.timer()).toContain("OnActiveSec=3min\n");
    expect(await host.timer()).not.toContain("OnCalendar");
  });

  it("are written once, keep the plan's moment, and go with the installation", async () => {
    const host = await PlatformHost.create();
    await host.plan("platform-at", await host.ready(), moment(3600));
    const timer = await host.timer();
    const { code, output } = await host.run(
      `systemctl() { case "$1" in is-enabled) echo enabled ;; is-active) echo active ;; show) [[ "$2" != *FragmentPath || ! -f "$WORK/units/\${*: -1}" ]] || echo "$WORK/units/\${*: -1}"; [[ "$2" != *LoadState ]] || echo not-found ;; esac; }
unit_stopped() { :; }
act_update_units && verify_update_units && echo VERIFIED
echo "# mine" >>"$WORK/units/${PREPARE}.service"; verify_update_units || echo CHANGED
act_update_units && verify_update_units && echo WRITTEN-AGAIN
remove_update_units && remove_update_units`,
    );
    expect(code, output).toBe(0);
    expect(output.trim().split("\n")).toEqual(["VERIFIED", "CHANGED", "WRITTEN-AGAIN"]);
    expect(timer).toContain("OnCalendar");
    expect(await readdir(host.modules.path("units"))).toEqual([]);
    expect(await host.modules.read(`${REQUESTS}/told/update.json`)).toBeUndefined();
  });

  it("aren't there for a development build", async () => {
    const host = await PlatformHost.create();
    const { code, output } = await host.run(
      "unit_stopped() { :; }; unit_property() { echo not-found; }\ncomposition_kind=development; act_update_units && verify_update_units",
    );
    expect(code, output).toBe(0);
    expect(await readdir(host.modules.path("units"))).toEqual([]);
  });

  it("are commands that the installer knows, and nothing from outside comes to an update", async () => {
    const host = await PlatformHost.create();
    const parsed = async (words: string) => {
      const { output } = await host.run(
        `usage() { echo USAGE; exit 2; }; resolve_paths() { :; }
command_upgrade() { echo "upgrade prepare=$update_preparing planned=$update_planned holding=$update_holding"; }
command_maintenance() { echo "maintenance $maintenance_task"; }
main ${words}`,
      );
      return output.trim().split("\n").at(-1);
    };
    expect(await parsed("upgrade --prepare --instance main")).toBe(
      "upgrade prepare=1 planned= holding=",
    );
    const id = "a".repeat(32);
    expect(await parsed(`upgrade --planned ${id} --instance main --holding 9`)).toBe(
      `upgrade prepare=0 planned=${id} holding=9`,
    );
    expect(await parsed("upgrade --planned $(id) --instance main")).toBe("USAGE");
    expect(await parsed("install --prepare --instance main")).toBe("USAGE");
  });
});
